import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RestClient } from '@siebly/hyperliquid-api';
import {
  LEDGER_PAGE_CAP,
  auditEventRows,
  auditSummaryRows,
  classifyAuditEvent,
  fetchLedgerWindow,
  isHyperEvmSystemAddress,
  parseAddressList,
  runBridgeAudit,
  summariseWalletAudit,
  type RawLedgerUpdate,
} from '../src/audit.js';
import {
  parseExportFormat,
  resolveExportFormat,
  rowsToCsv,
  rowsToJsonl,
  writeExport,
} from '../src/export.js';
import { parseArgs } from '../src/cli.js';

const W1 = '0x0000000000000000000000000000000000000001';
const W2 = '0x0000000000000000000000000000000000000002';
const OTHER = '0x00000000000000000000000000000000000000aa';
const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

function ev(time: number, delta: Record<string, unknown>, hash = '0x' + time.toString(16)): RawLedgerUpdate {
  return { time, hash, delta };
}

test('classifies deposits, withdrawals, and their bridge fees', () => {
  const dep = classifyAuditEvent(ev(NOW - 1, { type: 'deposit', usdc: '5000.0' }), W1);
  assert.equal(dep.kind, 'deposit');
  assert.equal(dep.direction, 'in');
  assert.equal(dep.usdcValue, 5000);

  const wd = classifyAuditEvent(ev(NOW - 2, { type: 'withdraw', usdc: '1200.5', fee: '1.0' }), W1);
  assert.equal(wd.kind, 'withdraw');
  assert.equal(wd.direction, 'out');
  assert.equal(wd.feeUsdc, 1);
});

test('classifies internalTransfer, subAccountTransfer, spotTransfer, and send by direction', () => {
  const internalOut = classifyAuditEvent(
    ev(NOW - 1, { type: 'internalTransfer', usdc: '100', user: W1.toUpperCase().replace('0X', '0x'), destination: OTHER, fee: '1.0' }),
    W1,
  );
  assert.equal(internalOut.kind, 'internalTransfer');
  assert.equal(internalOut.direction, 'out');
  assert.equal(internalOut.counterparty, OTHER);
  assert.equal(internalOut.feeUsdc, 1);

  const internalIn = classifyAuditEvent(
    ev(NOW - 2, { type: 'internalTransfer', usdc: '40', user: OTHER, destination: W1, fee: '0.0' }),
    W1,
  );
  assert.equal(internalIn.direction, 'in');
  assert.equal(internalIn.counterparty, OTHER);

  const subIn = classifyAuditEvent(
    ev(NOW - 3, { type: 'subAccountTransfer', usdc: '250', user: OTHER, destination: W1 }),
    W1,
  );
  assert.equal(subIn.kind, 'subAccountTransfer');
  assert.equal(subIn.direction, 'in');

  const spotOut = classifyAuditEvent(
    ev(4, { type: 'spotTransfer', token: 'HYPE', amount: '10', usdcValue: '650.5', user: W1, destination: OTHER }),
    W1,
  );
  assert.equal(spotOut.kind, 'spotTransfer');
  assert.equal(spotOut.direction, 'out');
  assert.equal(spotOut.token, 'HYPE');
  assert.equal(spotOut.usdcValue, 650.5);

  const sendSelf = classifyAuditEvent(
    ev(5, { type: 'send', token: 'USDC', amount: '900', usdcValue: '900', user: W1, destination: W1, sourceDex: 'spot', destinationDex: '' }),
    W1,
  );
  assert.equal(sendSelf.kind, 'self');
  assert.equal(sendSelf.direction, 'self');

  const sendIn = classifyAuditEvent(
    ev(6, { type: 'send', token: 'USDC', amount: '75', usdcValue: '75', user: OTHER, destination: W1, sourceDex: 'spot', destinationDex: 'spot' }),
    W1,
  );
  assert.equal(sendIn.kind, 'send');
  assert.equal(sendIn.direction, 'in');
});

test('separates HyperEVM system transfers and staking system moves', () => {
  assert.equal(isHyperEvmSystemAddress('0x2000000000000000000000000000000000000000'), true);
  assert.equal(isHyperEvmSystemAddress('0x20000000000000000000000000000000000000dd'), true);
  assert.equal(isHyperEvmSystemAddress(OTHER), false);

  const toEvm = classifyAuditEvent(
    ev(NOW - 1, { type: 'send', token: 'USDC', amount: '1000', usdcValue: '1000', user: W1, destination: '0x2000000000000000000000000000000000000000', sourceDex: '', destinationDex: 'spot' }),
    W1,
  );
  assert.equal(toEvm.kind, 'hyperevm');
  assert.equal(toEvm.direction, 'out');

  const fromEvm = classifyAuditEvent(
    ev(NOW - 2, { type: 'spotTransfer', token: 'USDC', amount: '300', usdcValue: '300', user: '0x2000000000000000000000000000000000000000', destination: W1 }),
    W1,
  );
  assert.equal(fromEvm.kind, 'hyperevm');
  assert.equal(fromEvm.direction, 'in');

  const stake = classifyAuditEvent(
    ev(NOW - 3, { type: 'spotTransfer', token: 'HYPE', amount: '5', usdcValue: '300', user: W1, destination: '0x2222222222222222222222222222222222222222' }),
    W1,
  );
  assert.equal(stake.kind, 'staking');
});

function walletOneEvents(): RawLedgerUpdate[] {
  return [
    ev(NOW - 90, { type: 'deposit', usdc: '5000' }),
    ev(NOW - 89, { type: 'deposit', usdc: '2500' }),
    ev(NOW - 88, { type: 'withdraw', usdc: '1200.5', fee: '1.0' }),
    ev(NOW - 87, { type: 'withdraw', usdc: '800', fee: '1.0' }),
    ev(NOW - 86, { type: 'internalTransfer', usdc: '100', user: W1, destination: OTHER, fee: '1.0' }),
    ev(NOW - 85, { type: 'internalTransfer', usdc: '60', user: OTHER, destination: W1, fee: '0.0' }),
    ev(NOW - 84, { type: 'subAccountTransfer', usdc: '250', user: OTHER, destination: W1 }),
    ev(NOW - 83, { type: 'spotTransfer', token: 'USDC', amount: '30', usdcValue: '30', user: W1, destination: OTHER }),
    ev(NOW - 82, { type: 'send', token: 'USDC', amount: '900', user: W1, destination: W1, sourceDex: 'spot', destinationDex: '' }),
    ev(NOW - 81, { type: 'accountClassTransfer', usdc: '400', toPerp: true }),
  ];
}

test('computes net bridge flow, fees, transfer totals, and largest movement', () => {
  const events = walletOneEvents().map((u) => classifyAuditEvent(u, W1));
  const s = summariseWalletAudit(W1, events);
  assert.equal(s.deposits.count, 2);
  assert.equal(s.deposits.totalUsdc, 7500);
  assert.equal(s.withdrawals.count, 2);
  assert.equal(s.withdrawals.totalUsdc, 2000.5);
  assert.equal(s.withdrawals.feesUsdc, 2);
  assert.equal(s.netBridgeFlowUsdc, 5499.5);
  assert.equal(s.transfersIn.internalTransfer.totalUsdc, 60);
  assert.equal(s.transfersIn.subAccountTransfer.totalUsdc, 250);
  assert.equal(s.transfersIn.total.count, 2);
  assert.equal(s.transfersIn.total.totalUsdc, 310);
  assert.equal(s.transfersOut.internalTransfer.totalUsdc, 100);
  assert.equal(s.transfersOut.spotTransfer.totalUsdc, 30);
  assert.equal(s.transfersOut.total.totalUsdc, 130);
  assert.equal(s.netTransferFlowUsdc, 180);
  assert.equal(s.selfMoves.count, 1);
  assert.equal(s.selfMoves.totalUsdc, 900);
  assert.equal(s.largestMovement?.usdcValue, 5000);
  assert.equal(s.largestMovement?.kind, 'deposit');
  assert.equal(s.events[0].time, NOW - 81);
});

function mockClient(pages: Record<string, RawLedgerUpdate[]>, calls: Array<{ user: string; startTime?: number; endTime?: number }> = []): RestClient {
  return {
    async getUserNonFundingLedgerUpdates(params: { user: string; startTime?: number; endTime?: number }) {
      calls.push({ ...params });
      const all = pages[params.user.toLowerCase()] ?? [];
      return all
        .filter((u) => u.time >= (params.startTime ?? 0) && (params.endTime === undefined || u.time <= params.endTime))
        .sort((a, b) => a.time - b.time)
        .slice(0, LEDGER_PAGE_CAP);
    },
  } as unknown as RestClient;
}

test('aggregates several wallets into a combined reconciliation', async () => {
  const w2 = [
    ev(NOW - 80, { type: 'deposit', usdc: '10000' }),
    ev(NOW - 79, { type: 'withdraw', usdc: '4000', fee: '1.0' }),
    ev(NOW - 78, { type: 'send', token: 'USDC', amount: '20000', usdcValue: '20000', user: OTHER, destination: W2 }),
  ];
  const client = mockClient({ [W1]: walletOneEvents(), [W2]: w2 });
  const report = await runBridgeAudit(client, [W1, W2], { days: 30, now: NOW });
  assert.equal(report.wallets.length, 2);
  assert.equal(report.combined.walletCount, 2);
  assert.equal(report.combined.deposits.count, 3);
  assert.equal(report.combined.deposits.totalUsdc, 17500);
  assert.equal(report.combined.withdrawals.count, 3);
  assert.equal(report.combined.withdrawals.totalUsdc, 6000.5);
  assert.equal(report.combined.withdrawals.feesUsdc, 3);
  assert.equal(report.combined.netBridgeFlowUsdc, 11499.5);
  assert.equal(report.combined.transfersIn.send.totalUsdc, 20000);
  assert.equal(report.combined.largestMovement?.usdcValue, 20000);
  assert.equal(report.combined.largestMovement?.address, W2);

  const rows = auditSummaryRows(report);
  assert.equal(rows.length, 3);
  assert.equal(rows[2].scope, 'combined');
  assert.equal(rows[2].net_bridge_flow_usdc, 11499.5);
  assert.equal(auditEventRows(report).length, 13);
});

test('applies the --days window and pages past the 2000 update cap', async () => {
  const busy: RawLedgerUpdate[] = [];
  for (let i = 0; i < 2500; i += 1) {
    busy.push(ev(NOW - 20 * DAY + i * 60_000, { type: 'deposit', usdc: '1' }, '0x' + i.toString(16)));
  }
  busy.push(ev(NOW - 45 * DAY, { type: 'deposit', usdc: '999' }, '0xold'));
  const calls: Array<{ user: string; startTime?: number; endTime?: number }> = [];
  const client = mockClient({ [W1]: busy }, calls);

  const thirty = await runBridgeAudit(client, [W1], { days: 30, now: NOW });
  assert.equal(thirty.wallets[0].deposits.count, 2500);
  assert.equal(thirty.wallets[0].ledgerPages, 2);
  assert.equal(thirty.wallets[0].complete, true);
  assert.equal(calls[0].startTime, NOW - 30 * DAY);

  const sixty = await runBridgeAudit(client, [W1], { days: 60, now: NOW });
  assert.equal(sixty.wallets[0].deposits.count, 2501);
  assert.equal(sixty.wallets[0].deposits.totalUsdc, 3499);

  const paged = await fetchLedgerWindow(client, W1, 0, NOW);
  assert.equal(paged.updates.length, 2501);
});

test('parses address lists, removes duplicates, and rejects bad input', () => {
  assert.deepEqual(parseAddressList([W1, `${W2}, ${W1.toUpperCase().replace('0X', '0x')}`]), [W1, W2]);
  assert.throws(() => parseAddressList(['0x123']));
  assert.throws(() => parseAddressList([W1, 'nope']));
});

test('resolves export formats and serialises CSV, JSON, and JSONL', () => {
  assert.equal(parseExportFormat('CSV'), 'csv');
  assert.equal(parseExportFormat('ndjson'), 'jsonl');
  assert.equal(parseExportFormat(undefined), undefined);
  assert.throws(() => parseExportFormat('xml'));
  assert.equal(resolveExportFormat('a.csv'), 'csv');
  assert.equal(resolveExportFormat('a.jsonl'), 'jsonl');
  assert.equal(resolveExportFormat('a.out'), 'json');
  assert.equal(resolveExportFormat('a.csv', 'json'), 'json');

  const rows = [{ a: 1, b: 'x,y' }, { a: 2, b: 'say "hi"' }];
  assert.equal(rowsToCsv(rows, ['a', 'b']), 'a,b\n1,"x,y"\n2,"say ""hi"""\n');
  assert.equal(rowsToJsonl(rows), JSON.stringify(rows[0]) + '\n' + JSON.stringify(rows[1]) + '\n');

  const dir = mkdtempSync(join(tmpdir(), 'hl-bridge-export-'));
  const status = writeExport(join(dir, 'nested', 'audit.jsonl'), { rows, columns: ['a', 'b'] });
  assert.match(status, /Exported 2 rows as JSONL/);
  assert.equal(readFileSync(join(dir, 'nested', 'audit.jsonl'), 'utf8'), rowsToJsonl(rows));
  writeExport(join(dir, 'audit.txt'), { rows, columns: ['a', 'b'], document: { rows } }, 'json');
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'audit.txt'), 'utf8')), { rows });
  writeExport(join(dir, 'audit.csv'), { rows, columns: ['a', 'b'] });
  assert.equal(readFileSync(join(dir, 'audit.csv'), 'utf8'), rowsToCsv(rows, ['a', 'b']));
});

test('parses audit flags', () => {
  const parsed = parseArgs(['audit', '--addresses', `${W1},${W2}`, '--days', '7', '--out', 'a.csv', '--format', 'csv', '--events']);
  assert.equal(parsed.command, 'audit');
  assert.equal(parsed.flags.addresses, `${W1},${W2}`);
  assert.equal(parsed.flags.days, '7');
  assert.equal(parsed.flags.out, 'a.csv');
  assert.equal(parsed.flags.events, true);
});
