#!/usr/bin/env node
import {
  createBridgeClient,
  executeSendAsset,
  executeSendToEvm,
  executeSendUsd,
  executeSpotPerpTransfer,
  executeWithdrawUsd,
  fetchBridgeBalances,
  fetchBridgeHistory,
  runPreTransferCheck,
  type LedgerCategory,
} from './bridge.js';
import {
  formatAmount,
  formatTimestamp,
  formatUsd,
  renderTable,
  shortenAddress,
  toCsv,
} from './format.js';

export interface ParsedArgs {
  command: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else if (arg === '-h') {
      flags.help = true;
    } else {
      positionals.push(arg);
    }
    i += 1;
  }
  const [command = 'help', ...rest] = positionals;
  return { command, positionals: rest, flags };
}

function flagString(flags: Record<string, string | boolean>, key: string): string | undefined {
  const v = flags[key];
  return typeof v === 'string' ? v : undefined;
}

function flagNumber(flags: Record<string, string | boolean>, key: string, fallback: number): number {
  const raw = flagString(flags, key);
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    throw new Error(`Invalid numeric value for --${key}: "${raw}"`);
  }
  return n;
}

function printHelp(): void {
  console.log(`hl-bridge - Hyperliquid Arbitrum bridge, transfers & HyperEVM CLI (@siebly/hyperliquid-api)

Usage:
  hl-bridge <command> [options]

Read-only commands (zero API key required):
  balances <0xAddress>                Show perp withdrawable margin, abstraction mode, and spot balances
  history <0xAddress>                 Show Arbitrum bridge deposits, withdrawals, and L1 transfers
    --days <n>                        Lookback window in days (default: 30)
    --type <all|deposit|withdraw|transfer|spot-perp|staking|vault>
    --limit <n>                       Max rows to display (default: 30)
    --csv                             Output ledger rows as CSV
  check <0xDestination>               Run Hyperliquid pre-transfer check (activation fee, sanction status)
    --source <0xAddress>              Optional sender address (defaults to HL_USER_ADDRESS or destination)

Action commands (dry-run by default; pass --live with HL_PRIVATE_KEY to broadcast):
  spot-perp --amount <n> --to <perp|spot>
                                      Move USDC between Hyperliquid Spot and Perp accounts
  send-usd --to <0xAddress> --amount <n>
                                      Send USDC on Hyperliquid L1 with automatic pre-transfer check
  send-asset --to <0xAddress> --token <token> --amount <n> [--source-dex <dex>] [--dest-dex <dex>]
                                      Transfer spot tokens or cross-dex assets on Hyperliquid L1
  to-evm --to <0xAddress> --token <token> --amount <n> [--chain-id 999] [--gas-limit 200000] [--data 0x]
                                      Bridge assets from HyperCore to HyperEVM (sendToEvmWithData)
  withdraw --to <0xAddress> --amount <n>
                                      Withdraw USDC from Hyperliquid L1 to Arbitrum

Global flags:
  --testnet                           Use Hyperliquid testnet (default: mainnet)
  --json                              Output machine-readable JSON
  --live                              Broadcast signed action (requires HL_PRIVATE_KEY)
  --help, -h                          Show this help message
`);
}

function printActionPreview(preview: {
  mode: string;
  network: string;
  action: string;
  payload: unknown;
  notes: string[];
  response?: unknown;
}): void {
  console.log(`[${preview.mode.toUpperCase()}] ${preview.action} (${preview.network})`);
  console.log(JSON.stringify(preview.payload, null, 2));
  for (const note of preview.notes) {
    console.log(`  - ${note}`);
  }
  if (preview.response !== undefined) {
    console.log('Exchange response:');
    console.log(JSON.stringify(preview.response, null, 2));
  }
}

async function main(): Promise<void> {
  const { command, positionals, flags } = parseArgs(process.argv.slice(2));
  if (flags.help || command === 'help') {
    printHelp();
    return;
  }

  const testnet = Boolean(flags.testnet);
  const asJson = Boolean(flags.json);
  const live = Boolean(flags.live);
  const privateKey = process.env.HL_PRIVATE_KEY?.trim() || undefined;

  if (live && !privateKey) {
    throw new Error('HL_PRIVATE_KEY environment variable is required when --live is set.');
  }

  const client = createBridgeClient({
    testnet,
    privateKey: live ? privateKey : undefined,
  });

  switch (command) {
    case 'balances': {
      const address = positionals[0] || process.env.HL_USER_ADDRESS;
      if (!address) throw new Error('Usage: hl-bridge balances <0xAddress>');
      const summary = await fetchBridgeBalances(client, address, testnet);
      if (asJson) {
        console.log(JSON.stringify(summary, null, 2));
        return;
      }
      console.log(`Hyperliquid Balances (${summary.network}) - ${summary.address}`);
      console.log(`Account abstraction : ${summary.abstraction}`);
      console.log(`Perp account value  : ${formatUsd(summary.perpAccountValueUsdc)}`);
      console.log(`Perp margin used    : ${formatUsd(summary.perpMarginUsedUsdc)}`);
      console.log(`Perp withdrawable   : ${formatUsd(summary.perpWithdrawableUsdc)}`);
      console.log('');
      if (summary.spotBalances.length === 0) {
        console.log('Spot balances: none');
      } else {
        const rows = summary.spotBalances.map((b) => [
          b.coin,
          String(b.token),
          formatAmount(b.total, 6),
          formatAmount(b.hold, 6),
          formatAmount(b.available, 6),
        ]);
        console.log(renderTable(['Token', 'ID', 'Total', 'Hold', 'Available'], rows));
      }
      return;
    }

    case 'history': {
      const address = positionals[0] || process.env.HL_USER_ADDRESS;
      if (!address) throw new Error('Usage: hl-bridge history <0xAddress> [--days 30] [--type all]');
      const days = flagNumber(flags, 'days', 30);
      const limit = flagNumber(flags, 'limit', 30);
      const type = (flagString(flags, 'type') || 'all') as LedgerCategory | 'all';
      const result = await fetchBridgeHistory(client, address, { days, type, limit });

      if (asJson) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      if (flags.csv) {
        const headers = ['time_utc', 'category', 'raw_type', 'direction', 'token', 'amount', 'usdc_value', 'counterparty', 'hash', 'detail'];
        const rows = result.events.map((e) => [
          formatTimestamp(e.time),
          e.category,
          e.rawType,
          e.direction,
          e.token,
          e.amount,
          e.usdcValue,
          e.counterparty ?? '',
          e.hash,
          e.detail,
        ]);
        console.log(toCsv(headers, rows));
        return;
      }

      console.log(`Hyperliquid Bridge & Ledger History (${testnet ? 'testnet' : 'mainnet'}) - ${result.address} (last ${days}d)`);
      console.log(
        `Summary: ${result.summary.totalEvents} events | Deposits: ${result.summary.depositCount} (${formatUsd(result.summary.totalDepositedUsdc)}) | Withdrawals: ${result.summary.withdrawCount} (${formatUsd(result.summary.totalWithdrawnUsdc)}) | Net bridge flow: ${formatUsd(result.summary.netBridgeFlowUsdc)}`,
      );
      console.log('');
      if (result.events.length === 0) {
        console.log('No ledger events matched this filter window.');
        return;
      }
      const rows = result.events.map((e) => [
        formatTimestamp(e.time),
        e.category,
        e.direction,
        `${formatAmount(e.amount, 4)} ${e.token}`,
        e.counterparty ? shortenAddress(e.counterparty) : '-',
        e.detail,
      ]);
      console.log(renderTable(['Time (UTC)', 'Category', 'Dir', 'Amount', 'Counterparty', 'Detail'], rows));
      return;
    }

    case 'check': {
      const dest = positionals[0];
      if (!dest) throw new Error('Usage: hl-bridge check <0xDestination> [--source <0xAddress>]');
      const source = flagString(flags, 'source') || process.env.HL_USER_ADDRESS || dest;
      const res = await runPreTransferCheck(client, dest, source);
      if (asJson) {
        console.log(JSON.stringify(res, null, 2));
        return;
      }
      console.log(`Hyperliquid Pre-Transfer Check (${testnet ? 'testnet' : 'mainnet'})`);
      console.log(`Destination      : ${res.destination}`);
      console.log(`Source           : ${res.source}`);
      console.log(`User exists      : ${res.check.userExists}`);
      console.log(`User sent tx     : ${res.check.userHasSentTx}`);
      console.log(`Activation fee   : ${res.check.fee} USDC`);
      console.log(`Sanctioned       : ${res.check.isSanctioned}`);
      console.log(`Transfer ready   : ${res.ready ? 'YES' : 'NO'}`);
      return;
    }

    case 'spot-perp': {
      const amount = flagString(flags, 'amount');
      const to = flagString(flags, 'to');
      if (!amount || (to !== 'perp' && to !== 'spot')) {
        throw new Error('Usage: hl-bridge spot-perp --amount <usdc> --to <perp|spot> [--live]');
      }
      const preview = await executeSpotPerpTransfer(
        client,
        { amount, toPerp: to === 'perp' },
        { live, testnet },
      );
      if (asJson) {
        console.log(JSON.stringify(preview, null, 2));
        return;
      }
      printActionPreview(preview);
      return;
    }

    case 'send-usd': {
      const destination = flagString(flags, 'to');
      const amount = flagString(flags, 'amount');
      if (!destination || !amount) {
        throw new Error('Usage: hl-bridge send-usd --to <0xAddress> --amount <usdc> [--live]');
      }
      const preview = await executeSendUsd(
        client,
        { destination, amount },
        { live, testnet, source: process.env.HL_USER_ADDRESS },
      );
      if (asJson) {
        console.log(JSON.stringify(preview, null, 2));
        return;
      }
      printActionPreview(preview);
      return;
    }

    case 'send-asset': {
      const destination = flagString(flags, 'to');
      const token = flagString(flags, 'token');
      const amount = flagString(flags, 'amount');
      const sourceDex = flagString(flags, 'source-dex');
      const destinationDex = flagString(flags, 'dest-dex');
      if (!destination || !token || !amount) {
        throw new Error('Usage: hl-bridge send-asset --to <0xAddress> --token <token> --amount <n> [--source-dex ""] [--dest-dex ""] [--live]');
      }
      const crossDex = sourceDex !== undefined || destinationDex !== undefined;
      const preview = await executeSendAsset(
        client,
        crossDex
          ? {
              destination,
              token,
              amount,
              sourceDex: sourceDex ?? '',
              destinationDex: destinationDex ?? '',
            }
          : { destination, token, amount },
        { live, testnet, crossDex },
      );
      if (asJson) {
        console.log(JSON.stringify(preview, null, 2));
        return;
      }
      printActionPreview(preview);
      return;
    }

    case 'to-evm': {
      const destinationRecipient = flagString(flags, 'to');
      const token = flagString(flags, 'token');
      const amount = flagString(flags, 'amount');
      if (!destinationRecipient || !token || !amount) {
        throw new Error('Usage: hl-bridge to-evm --to <0xAddress> --token <token> --amount <n> [--chain-id 999] [--gas-limit 200000] [--data 0x] [--live]');
      }
      const destinationChainId = flagNumber(flags, 'chain-id', testnet ? 998 : 999);
      const gasLimit = flagNumber(flags, 'gas-limit', 200_000);
      const data = flagString(flags, 'data') || '0x';
      const sourceDex = flagString(flags, 'source-dex') || 'spot';
      const preview = await executeSendToEvm(
        client,
        {
          destinationRecipient,
          token,
          amount,
          sourceDex,
          destinationChainId,
          addressEncoding: 'hex',
          gasLimit,
          data,
        },
        { live, testnet },
      );
      if (asJson) {
        console.log(JSON.stringify(preview, null, 2));
        return;
      }
      printActionPreview(preview);
      return;
    }

    case 'withdraw': {
      const destination = flagString(flags, 'to');
      const amount = flagString(flags, 'amount');
      if (!destination || !amount) {
        throw new Error('Usage: hl-bridge withdraw --to <0xAddress> --amount <usdc> [--live]');
      }
      const preview = await executeWithdrawUsd(
        client,
        { destination, amount },
        { live, testnet },
      );
      if (asJson) {
        console.log(JSON.stringify(preview, null, 2));
        return;
      }
      printActionPreview(preview);
      return;
    }

    default:
      throw new Error(`Unknown command "${command}". Run "hl-bridge --help" for usage.`);
  }
}

const isDirectRun =
  process.argv[1]?.endsWith('cli.js') || process.argv[1]?.endsWith('hl-bridge');

if (isDirectRun) {
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Error: ${message}`);
    process.exit(1);
  });
}
