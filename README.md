# hyperliquid-bridge-cli

![hyperliquid-bridge-cli terminal demo](https://raw.githubusercontent.com/harbourlark/hyperliquid-bridge-cli/main/assets/demo.gif)

TypeScript CLI and library for Hyperliquid Arbitrum bridge deposits and withdrawals, spot-perp USDC transfers, HyperEVM asset bridging, pre-transfer destination checks, multi-wallet bridge flow audits, and non-funding ledger exports in CSV, JSON, and JSONL. Built with [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api), the leading community maintained open-source SDK for Hyperliquid.

Read-only commands (`balances`, `history`, `audit`, `check`) require zero API keys and work on both Hyperliquid mainnet and testnet. Every capital movement command (`spot-perp`, `send-usd`, `send-asset`, `to-evm`, `withdraw`) runs in dry-run mode by default and requires both `--live` and `HL_PRIVATE_KEY` before signing or broadcasting.

## Documentation and SDK

- [Hyperliquid TypeScript SDK Documentation](https://docs.siebly.com/hyperliquid/)
- [Siebly Exchange SDKs](https://siebly.io/) and [Siebly Developer Hub](https://siebly.com/)
- [`@siebly/hyperliquid-api` on npm](https://www.npmjs.com/package/@siebly/hyperliquid-api)

## Installation

Requires Node.js 20 or newer.

From npm, with Node.js 20 or newer:

```bash
# Run without installing
npx --yes hyperliquid-bridge-cli --help

# Or install globally, which adds the hl-bridge command
npm install -g hyperliquid-bridge-cli
hl-bridge --help
```

Or from a clone of this repository:

```bash
git clone https://github.com/harbourlark/hyperliquid-bridge-cli.git
cd hyperliquid-bridge-cli
npm ci
npm run build
```

Run commands with `node dist/cli.js <command>` or link the binary globally with `npm link` to use `hl-bridge`.

## Quick start

### 1. Inspect perp withdrawable margin, abstraction mode, and spot balances

```bash
node dist/cli.js balances 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303
```

Example output:

```text
Hyperliquid Balances (mainnet) - 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303
Account abstraction : default
Perp account value  : $2,332,766.35
Perp margin used    : $477.87
Perp withdrawable   : $2,332,288.49

Spot balances: none
```

Pass `--testnet` to inspect Hyperliquid testnet balances or `--json` for machine-readable output.

### 2. Inspect Arbitrum bridge deposits, withdrawals, and L1 transfers

```bash
node dist/cli.js history 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --days 30 --limit 8
```

Filter by category (`deposit`, `withdraw`, `transfer`, `spot-perp`, `staking`, `vault`) or export directly to CSV for accounting and treasury reconciliation:

```bash
node dist/cli.js history 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --days 90 --csv > bridge-ledger.csv
```

### 3. Reconcile bridge flows for one wallet or several wallets with `audit`

`audit` reads non-funding ledger updates through `RestClient.getUserNonFundingLedgerUpdates()` and groups them into Arbitrum bridge deposits, bridge withdrawals and the bridge fees paid on them, transfers between Hyperliquid accounts (USDC `internalTransfer`, `spotTransfer`, `subAccountTransfer`, and `send`), moves within the same wallet, and HyperEVM transfers. Net bridge flow is deposits minus withdrawals. Busy wallets are paged past the 2000 update response limit so the full window is covered.

```bash
node dist/cli.js audit 0xf5d81a135f756ca16544e53c20fc20643ec3ad53 --days 30
```

Example output:

```text
Hyperliquid Bridge Flow Audit (mainnet) - last 30d, 1 wallet
Window: 2026-11-22 10:55:01Z to 2026-12-22 10:55:01Z

Wallet 0xf5d81a135f756ca16544e53c20fc20643ec3ad53
  Ledger events        : 54
  Bridge deposits      : 5 ($1,761,000.00)
  Bridge withdrawals   : 5 ($10,005,316.00), fees paid $5.00
  Net bridge flow      : -$8,244,316.00
  Transfers in         : 12 ($23,251,225.01): spot 8 ($8,750,215.00), send 4 ($14,501,010.01)
  Transfers out        : 11 ($15,550,575.00): spot 7 ($7,750,565.00), send 4 ($7,800,010.00)
  Net transfer flow    : $7,700,650.01
  Self moves           : 11 ($13,151,600.00) (spot, perp, and DEX moves within the wallet)
  Staking moves        : 3 (excluded from transfer totals)
  Largest movement     : $10,001,000.00 send in on 2026-12-12 10:07:14Z
```

Audit several wallets with `--addresses` and add `--events` to list every classified ledger event under each wallet:

```bash
node dist/cli.js audit --addresses 0xf5d81a135f756ca16544e53c20fc20643ec3ad53,0xf58b673c1633ccef0ac58263cdc95ed80f817fc7,0xfc667adba8d4837586078f4fdcdc29804337ca06 --days 30
```

Example output:

```text
Hyperliquid Bridge Flow Audit (mainnet) - last 30d, 3 wallets
Window: 2026-11-22 10:55:02Z to 2026-12-22 10:55:02Z

Wallet 0xf5d81a135f756ca16544e53c20fc20643ec3ad53
  Ledger events        : 54
  Bridge deposits      : 5 ($1,761,000.00)
  Bridge withdrawals   : 5 ($10,005,316.00), fees paid $5.00
  Net bridge flow      : -$8,244,316.00
  Transfers in         : 12 ($23,251,225.01): spot 8 ($8,750,215.00), send 4 ($14,501,010.01)
  Transfers out        : 11 ($15,550,575.00): spot 7 ($7,750,565.00), send 4 ($7,800,010.00)
  Net transfer flow    : $7,700,650.01
  Self moves           : 11 ($13,151,600.00) (spot, perp, and DEX moves within the wallet)
  Staking moves        : 3 (excluded from transfer totals)
  Largest movement     : $10,001,000.00 send in on 2026-12-12 10:07:14Z

Wallet 0xf58b673c1633ccef0ac58263cdc95ed80f817fc7
  Ledger events        : 217
  Bridge deposits      : 11 ($2,650,010.20)
  Bridge withdrawals   : 12 ($1,850,038.00), fees paid $12.00
  Net bridge flow      : $799,972.20
  Transfers in         : 85 ($8,751,947.02): send 85 ($8,751,947.02)
  Transfers out        : 103 ($9,205,000.00): send 103 ($9,205,000.00)
  Net transfer flow    : -$453,052.98
  Largest movement     : $649,999.80 deposit in on 2026-12-09 14:58:39Z

Wallet 0xfc667adba8d4837586078f4fdcdc29804337ca06
  Ledger events        : 46
  Bridge deposits      : 7 ($47,299,999.00)
  Bridge withdrawals   : 1 ($9,999,999.00), fees paid $1.00
  Net bridge flow      : $37,300,000.00
  Transfers in         : 0 ($0.00): none
  Transfers out        : 0 ($0.00): none
  Net transfer flow    : $0.00
  Self moves           : 31 ($92,700,000.00) (spot, perp, and DEX moves within the wallet)
  HyperEVM transfers   : in 0 ($0.00), out 7 ($56,999,998.00)
  Largest movement     : $12,499,999.00 deposit in on 2026-11-22 23:19:48Z

Combined (3 wallets)
  Ledger events        : 317 (3 ledger requests)
  Bridge deposits      : 23 ($51,711,009.20)
  Bridge withdrawals   : 18 ($21,855,353.00), fees paid $18.00
  Net bridge flow      : $29,855,656.20
  Transfers in         : 97 ($32,003,172.03): spot 8 ($8,750,215.00), send 89 ($23,252,957.03)
  Transfers out        : 114 ($24,755,575.00): spot 7 ($7,750,565.00), send 107 ($17,005,010.00)
  Net transfer flow    : $7,247,597.03
  Self moves           : 42 ($105,851,600.00) (spot, perp, and DEX moves within the wallet)
  HyperEVM transfers   : in 0 ($0.00), out 7 ($56,999,998.00)
  Staking moves        : 3 (excluded from transfer totals)
  Largest movement     : $12,499,999.00 deposit in on 2026-11-22 23:19:48Z (0xfc66...ca06)
```

### 4. Export bridge history and audits to CSV, JSON, or JSONL

`--out <file>` writes `history` and `audit` results to a file. The format follows `--format csv|json|jsonl`, or the file extension when `--format` is omitted. Without `--limit`, a `history` export includes every matching event in the window.

```bash
node dist/cli.js audit --addresses 0xf5d81a135f756ca16544e53c20fc20643ec3ad53,0xf58b673c1633ccef0ac58263cdc95ed80f817fc7,0xfc667adba8d4837586078f4fdcdc29804337ca06 --days 30 --out bridge-audit.csv
node dist/cli.js audit 0xf5d81a135f756ca16544e53c20fc20643ec3ad53 --days 30 --events --out bridge-audit-events.jsonl
node dist/cli.js history 0xf5d81a135f756ca16544e53c20fc20643ec3ad53 --days 30 --type deposit --out bridge-deposits.json
```

Example `bridge-audit.csv` (later columns trimmed):

```text
scope,address,ledger_events,deposit_count,deposit_total_usdc,withdrawal_count,withdrawal_total_usdc,withdrawal_fees_usdc,net_bridge_flow_usdc,transfers_in_count,transfers_in_usdc,transfers_out_count,transfers_out_usdc,net_transfer_flow_usdc,internal_transfer_in_usdc,internal_transfer_out_usdc,spot_transfer_in_usdc,spot_transfer_out_usdc,subaccount_transfer_in_usdc,subaccount_transfer_out_usdc,send_in_usdc,send_out_usdc,self_move_count,self_move_usdc,hyperevm_in_count,hyperevm_in_usdc,hyperevm_out_count,hyperevm_out_usdc,staking_move_count,largest_kind,largest_direction,largest_usdc_value,largest_time_utc,largest_hash,complete
wallet,0xf5d81a135f756ca16544e53c20fc20643ec3ad53,54,5,1761000,5,10005316,5,-8244316,...
wallet,0xf58b673c1633ccef0ac58263cdc95ed80f817fc7,217,11,2650010.197803,12,1850038,12,799972.197803,...
wallet,0xfc667adba8d4837586078f4fdcdc29804337ca06,46,7,47299999,1,9999999,1,37300000,...
combined,3 wallets,317,23,51711009.197803,18,21855353,18,29855656.197803,...
```

A JSONL audit export writes one summary row per wallet, plus a combined row for several wallets. With `--events`, it also writes one row per ledger event, and each row carries a `record` field of `summary` or `event`. A CSV audit export with `--events` writes the event rows instead. Example `bridge-audit-events.jsonl` (first summary row and two events):

```text
{"record":"summary","scope":"wallet","address":"0xf5d81a135f756ca16544e53c20fc20643ec3ad53","ledger_events":54,"deposit_count":5,"deposit_total_usdc":1761000,"withdrawal_count":5,"withdrawal_total_usdc":10005316,"withdrawal_fees_usdc":5,"net_bridge_flow_usdc":-8244316,"transfers_in_count":12,"transfers_in_usdc":23251225.0061,"transfers_out_count":11,"transfers_out_usdc":15550575,"net_transfer_flow_usdc":7700650.0061,"internal_transfer_in_usdc":0,"internal_transfer_out_usdc":0,"spot_transfer_in_usdc":8750215,"spot_transfer_out_usdc":7750565,"subaccount_transfer_in_usdc":0,"subaccount_transfer_out_usdc":0,"send_in_usdc":14501010.0061,"send_out_usdc":7800010,"self_move_count":11,"self_move_usdc":13151600,"hyperevm_in_count":0,"hyperevm_in_usdc":0,"hyperevm_out_count":0,"hyperevm_out_usdc":0,"staking_move_count":3,"largest_kind":"send","largest_direction":"in","largest_usdc_value":10001000,"largest_time_utc":"2026-12-12T10:07:14.015Z","largest_hash":"0x0961854f1e7620ca0adb044acb2a670201140034b9793f9cad2a30a1dd79fab4","complete":true}
{"record":"event","time_utc":"2026-12-18T18:40:58.784Z","address":"0xf5d81a135f756ca16544e53c20fc20643ec3ad53","kind":"deposit","raw_type":"deposit","direction":"in","token":"USDC","amount":1250000,"usdc_value":1250000,"fee_usdc":0,"counterparty":"Arbitrum bridge","hash":"0xa8454513d078b3bf62f8cbc4ae318086ef110243c1885d3732df72db31a158fb","detail":"Arbitrum bridge deposit"}
{"record":"event","time_utc":"2026-12-12T10:33:59.666Z","address":"0xf5d81a135f756ca16544e53c20fc20643ec3ad53","kind":"withdraw","raw_type":"withdraw","direction":"out","token":"USDC","amount":9999999,"usdc_value":9999999,"fee_usdc":1,"counterparty":"Arbitrum bridge","hash":"0xb4fa21d394eb538e3c8caaed04761fedf2502c0ef7533a993bcb1ec8591602e2","detail":"Arbitrum bridge withdrawal"}
```

### 5. Run a pre-transfer destination check before moving funds

```bash
node dist/cli.js check 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303
```

Example output:

```text
Hyperliquid Pre-Transfer Check (mainnet)
Destination      : 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303
Source           : 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303
User exists      : true
User sent tx     : true
Activation fee   : 0.0 USDC
Sanctioned       : false
Transfer ready   : YES
```

### 6. Move USDC between Spot and Perp, bridge to HyperEVM, or withdraw to Arbitrum

All action commands preview the exact SDK request payload in dry-run mode unless `--live` is passed alongside `HL_PRIVATE_KEY`.

```bash
# Move 250 USDC from Spot to Perp margin (dry-run)
node dist/cli.js spot-perp --amount 250 --to perp

# Send 100 USDC on Hyperliquid L1 with automatic pre-transfer check (dry-run)
node dist/cli.js send-usd --to 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --amount 100

# Bridge 50 USDC from HyperCore spot to HyperEVM chain 999 (dry-run)
node dist/cli.js to-evm --to 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --token USDC --amount 50 --chain-id 999

# Prepare an Arbitrum USDC bridge withdrawal (dry-run)
node dist/cli.js withdraw --to 0xdfc24b077bc1425ad1dea75bcb6f8158e10df303 --amount 500
```

To broadcast a signed action on mainnet or testnet:

```bash
export HL_PRIVATE_KEY="0x..."
node dist/cli.js spot-perp --amount 250 --to perp --testnet --live
```

## CLI reference

| Command | SDK method (`@siebly/hyperliquid-api`) | Auth required |
|---|---|---|
| `balances <0xAddress>` | `getBalances`, `getUserAbstraction` | None |
| `history <0xAddress>` | `getUserNonFundingLedgerUpdates` | None |
| `audit <0xAddress>` or `audit --addresses <0x..,0x..>` | `getUserNonFundingLedgerUpdates` | None |
| `check <0xDestination>` | `getPreTransferCheck` | None |
| `spot-perp --amount <n> --to <perp\|spot>` | `transferUsdBetweenSpotAndPerp` | `HL_PRIVATE_KEY` with `--live` |
| `send-usd --to <0x> --amount <n>` | `getPreTransferCheck`, `sendUsd` | `HL_PRIVATE_KEY` with `--live` |
| `send-asset --to <0x> --token <t> --amount <n>` | `sendSpotAsset`, `sendAsset` | `HL_PRIVATE_KEY` with `--live` |
| `to-evm --to <0x> --token <t> --amount <n>` | `sendToEvmWithData` | `HL_PRIVATE_KEY` with `--live` |
| `withdraw --to <0x> --amount <n>` | `withdrawUsd` | `HL_PRIVATE_KEY` with `--live` |

Export flags for `history` and `audit`: `--out <file>`, `--format <csv|json|jsonl>`.

Global flags: `--testnet`, `--json`, `--live`, `--help`.

## Library usage

Import the helper functions directly in TypeScript bots and treasury scripts:

```ts
import {
  createBridgeClient,
  fetchBridgeBalances,
  fetchBridgeHistory,
  runBridgeAudit,
  runPreTransferCheck,
} from 'hyperliquid-bridge-cli';

const client = createBridgeClient({ testnet: false });
const balances = await fetchBridgeBalances(
  client,
  '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303',
);
const history = await fetchBridgeHistory(
  client,
  '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303',
  { days: 30, limit: 20 },
);
const audit = await runBridgeAudit(
  client,
  ['0xf5d81a135f756ca16544e53c20fc20643ec3ad53'],
  { days: 30 },
);
const check = await runPreTransferCheck(
  client,
  '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303',
  '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303',
);

console.log({
  withdrawableUsdc: balances.perpWithdrawableUsdc,
  netBridgeFlowUsdc: history.summary.netBridgeFlowUsdc,
  auditedNetBridgeFlowUsdc: audit.combined.netBridgeFlowUsdc,
  bridgeFeesUsdc: audit.combined.withdrawals.feesUsdc,
  transferReady: check.ready,
});
```

## Frequently raised questions

### Does `withdraw` require Arbitrum ETH for gas?

No. Hyperliquid validators process Arbitrum bridge withdrawals using the signed L1 action and deduct a flat 1 USDC bridge fee from the withdrawal amount. Withdrawals must exceed 1 USDC.

### What chain ID does `to-evm` default to?

`to-evm` defaults to chain ID `999` on Hyperliquid mainnet and `998` on testnet. Override it with `--chain-id` when targeting another chain or custom route.

### Why does `send-usd` run `getPreTransferCheck` automatically?

Checking the destination address beforehand shows whether the recipient already has an activated Hyperliquid account, whether a 1 USDC activation fee applies, and whether the address is cleared to receive funds.

### How does `audit` treat transfers to HyperEVM and staking?

Transfers to or from a HyperCore system address (`0x20` followed by the token index) move assets between HyperCore and HyperEVM, so `audit` reports them separately as HyperEVM transfers in and out. Moves to or from the staking system address are counted as staking moves and left out of the transfer totals.

### Why are some `send` events shown as self moves?

A `send` where the sender and destination are the same address moves funds between that wallet's own spot balance, perp balance, or HIP-3 DEX balances. `audit` counts these as self moves so they do not inflate transfers in or out.

## Licence

MIT
