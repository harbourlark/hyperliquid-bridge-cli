# hyperliquid-bridge-cli

![hyperliquid-bridge-cli terminal demo](https://raw.githubusercontent.com/harbourlark/hyperliquid-bridge-cli/main/assets/demo.gif)

TypeScript CLI and library for Hyperliquid Arbitrum bridge deposits and withdrawals, spot-perp USDC transfers, HyperEVM asset bridging, pre-transfer destination checks, and non-funding ledger CSV export. Built with [`@siebly/hyperliquid-api`](https://www.npmjs.com/package/@siebly/hyperliquid-api), the leading community maintained open-source SDK for Hyperliquid.

Read-only commands (`balances`, `history`, `check`) require zero API keys and work on both Hyperliquid mainnet and testnet. Every capital movement command (`spot-perp`, `send-usd`, `send-asset`, `to-evm`, `withdraw`) runs in dry-run mode by default and requires both `--live` and `HL_PRIVATE_KEY` before signing or broadcasting.

## Documentation and SDK

- [Hyperliquid TypeScript SDK Documentation](https://docs.siebly.com/hyperliquid/)
- [Siebly Exchange SDKs](https://siebly.io/) and [Siebly Developer Hub](https://siebly.com/)
- [`@siebly/hyperliquid-api` on npm](https://www.npmjs.com/package/@siebly/hyperliquid-api)

## Installation

Requires Node.js 20 or newer.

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

### 3. Run a pre-transfer destination check before moving funds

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

### 4. Move USDC between Spot and Perp, bridge to HyperEVM, or withdraw to Arbitrum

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
| `check <0xDestination>` | `getPreTransferCheck` | None |
| `spot-perp --amount <n> --to <perp\|spot>` | `transferUsdBetweenSpotAndPerp` | `HL_PRIVATE_KEY` with `--live` |
| `send-usd --to <0x> --amount <n>` | `getPreTransferCheck`, `sendUsd` | `HL_PRIVATE_KEY` with `--live` |
| `send-asset --to <0x> --token <t> --amount <n>` | `sendSpotAsset`, `sendAsset` | `HL_PRIVATE_KEY` with `--live` |
| `to-evm --to <0x> --token <t> --amount <n>` | `sendToEvmWithData` | `HL_PRIVATE_KEY` with `--live` |
| `withdraw --to <0x> --amount <n>` | `withdrawUsd` | `HL_PRIVATE_KEY` with `--live` |

Global flags: `--testnet`, `--json`, `--live`, `--help`.

## Library usage

Import the helper functions directly in TypeScript bots and treasury scripts:

```ts
import {
  createBridgeClient,
  fetchBridgeBalances,
  fetchBridgeHistory,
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
const check = await runPreTransferCheck(
  client,
  '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303',
  '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303',
);

console.log({
  withdrawableUsdc: balances.perpWithdrawableUsdc,
  netBridgeFlowUsdc: history.summary.netBridgeFlowUsdc,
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

## Licence

MIT
