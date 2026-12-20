import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertPositiveAmount,
  assertValidAddress,
  classifyLedgerUpdate,
  createBridgeClient,
  executeSendAsset,
  executeSendToEvm,
  executeSpotPerpTransfer,
  executeWithdrawUsd,
  isValidAddress,
  summariseLedgerFlows,
} from '../src/bridge.js';
import { escapeCsvCell, toCsv } from '../src/format.js';
import { parseArgs } from '../src/cli.js';

const SAMPLE_ADDR = '0x0000000000000000000000000000000000000001';
const DEST_ADDR = '0x1111111111111111111111111111111111111111';

test('validates 0x addresses and positive amounts', () => {
  assert.equal(isValidAddress(SAMPLE_ADDR), true);
  assert.equal(isValidAddress('0x123'), false);
  assert.equal(assertValidAddress(`  ${SAMPLE_ADDR}  `), SAMPLE_ADDR);
  assert.throws(() => assertValidAddress('not-an-address'));
  assert.equal(assertPositiveAmount('25.5'), '25.5');
  assert.throws(() => assertPositiveAmount('0'));
  assert.throws(() => assertPositiveAmount('-5'));
});

test('classifies ledger updates and computes net bridge flows', () => {
  const events = [
    classifyLedgerUpdate(
      { time: 1_700_000_001_000, hash: '0x1', delta: { type: 'deposit', usdc: '5000.0' } },
      SAMPLE_ADDR,
    ),
    classifyLedgerUpdate(
      { time: 1_700_000_002_000, hash: '0x2', delta: { type: 'withdraw', usdc: '1200.5', fee: '1.0' } },
      SAMPLE_ADDR,
    ),
    classifyLedgerUpdate(
      { time: 1_700_000_003_000, hash: '0x3', delta: { type: 'accountClassTransfer', usdc: '400', toPerp: true } },
      SAMPLE_ADDR,
    ),
    classifyLedgerUpdate(
      {
        time: 1_700_000_004_000,
        hash: '0x4',
        delta: { type: 'internalTransfer', usdc: '100', user: SAMPLE_ADDR, destination: DEST_ADDR },
      },
      SAMPLE_ADDR,
    ),
  ];

  assert.equal(events[0].category, 'deposit');
  assert.equal(events[1].category, 'withdraw');
  assert.equal(events[2].category, 'spot-perp');
  assert.equal(events[2].detail, 'Spot -> Perp');
  assert.equal(events[3].direction, 'out');

  const summary = summariseLedgerFlows(events);
  assert.equal(summary.depositCount, 1);
  assert.equal(summary.withdrawCount, 1);
  assert.equal(summary.spotPerpCount, 1);
  assert.equal(summary.transferCount, 1);
  assert.equal(summary.totalDepositedUsdc, 5000);
  assert.equal(summary.totalWithdrawnUsdc, 1200.5);
  assert.equal(summary.netBridgeFlowUsdc, 3799.5);
});

test('dry-run builders validate inputs without broadcasting', async () => {
  const client = createBridgeClient({ testnet: true });

  const sp = await executeSpotPerpTransfer(
    client,
    { amount: '250', toPerp: true },
    { live: false, testnet: true },
  );
  assert.equal(sp.mode, 'dry-run');
  assert.equal(sp.action, 'transferUsdBetweenSpotAndPerp');
  assert.equal(sp.payload.toPerp, true);

  const asset = await executeSendAsset(
    client,
    { destination: DEST_ADDR, token: 'HYPE:0x0d01bab1dc831a5f5b1a0c0e0e0e0e0e', amount: '10' },
    { live: false, testnet: true, crossDex: false },
  );
  assert.equal(asset.mode, 'dry-run');
  assert.equal(asset.action, 'sendSpotAsset');

  const evm = await executeSendToEvm(
    client,
    {
      destinationRecipient: DEST_ADDR,
      token: 'USDC',
      amount: '50',
      sourceDex: 'spot',
      destinationChainId: 998,
      addressEncoding: 'hex',
      gasLimit: 200_000,
      data: '0x',
    },
    { live: false, testnet: true },
  );
  assert.equal(evm.mode, 'dry-run');
  assert.equal(evm.action, 'sendToEvmWithData');
  assert.equal(evm.payload.destinationChainId, 998);

  const wd = await executeWithdrawUsd(
    client,
    { destination: DEST_ADDR, amount: '50' },
    { live: false, testnet: true },
  );
  assert.equal(wd.mode, 'dry-run');
  assert.equal(wd.action, 'withdrawUsd');

  await assert.rejects(() =>
    executeWithdrawUsd(client, { destination: DEST_ADDR, amount: '1' }, { live: false, testnet: true }),
  );
});

test('parses CLI arguments and escapes CSV cells', () => {
  const parsed = parseArgs(['history', SAMPLE_ADDR, '--days', '14', '--csv', '--testnet']);
  assert.equal(parsed.command, 'history');
  assert.deepEqual(parsed.positionals, [SAMPLE_ADDR]);
  assert.equal(parsed.flags.days, '14');
  assert.equal(parsed.flags.csv, true);
  assert.equal(parsed.flags.testnet, true);

  assert.equal(escapeCsvCell('a,b"c'), '"a,b""c"');
  const csv = toCsv(['col1', 'col2'], [['plain', 'has,comma']]);
  assert.equal(csv, 'col1,col2\nplain,"has,comma"');
});
