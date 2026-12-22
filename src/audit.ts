import type { RestClient } from '@siebly/hyperliquid-api';
import { assertValidAddress } from './bridge.js';

export const LEDGER_PAGE_CAP = 2000;
export const MAX_LEDGER_PAGES = 50;
const DAY_MS = 24 * 60 * 60 * 1000;

export type RawLedgerUpdate = {
  time: number;
  hash: string;
  delta: Record<string, unknown>;
};

export type TransferKind = 'internalTransfer' | 'spotTransfer' | 'subAccountTransfer' | 'send';

export type AuditEventKind =
  | 'deposit'
  | 'withdraw'
  | TransferKind
  | 'self'
  | 'hyperevm'
  | 'staking'
  | 'other';

/** HyperCore system addresses for HyperEVM token transfers start with 0x20 followed by the token index. */
const HYPEREVM_SYSTEM_RE = /^0x20[0-9a-f]{38}$/;
/** The staking system address receives and returns HYPE for native staking. */
export const STAKING_SYSTEM_ADDRESS = '0x2222222222222222222222222222222222222222';

export function isHyperEvmSystemAddress(address: string): boolean {
  return HYPEREVM_SYSTEM_RE.test(address.toLowerCase());
}

export interface AuditEvent {
  time: number;
  hash: string;
  address: string;
  rawType: string;
  kind: AuditEventKind;
  direction: 'in' | 'out' | 'self' | 'none';
  token: string;
  amount: number;
  usdcValue: number;
  feeUsdc: number;
  counterparty: string;
  detail: string;
}

export interface CountTotal {
  count: number;
  totalUsdc: number;
}

export interface TransferBreakdown {
  internalTransfer: CountTotal;
  spotTransfer: CountTotal;
  subAccountTransfer: CountTotal;
  send: CountTotal;
  total: CountTotal;
}

export interface LargestMovement {
  time: number;
  timeUtc: string;
  hash: string;
  address: string;
  kind: AuditEventKind;
  direction: 'in' | 'out';
  usdcValue: number;
  counterparty: string;
}

export interface WalletBridgeAudit {
  address: string;
  ledgerEvents: number;
  ledgerPages: number;
  complete: boolean;
  deposits: CountTotal;
  withdrawals: CountTotal & { feesUsdc: number };
  transfersIn: TransferBreakdown;
  transfersOut: TransferBreakdown;
  selfMoves: CountTotal;
  hyperEvmIn: CountTotal;
  hyperEvmOut: CountTotal;
  stakingMoves: CountTotal;
  netBridgeFlowUsdc: number;
  netTransferFlowUsdc: number;
  largestMovement: LargestMovement | null;
  events: AuditEvent[];
}

export interface BridgeAuditReport {
  network: 'mainnet' | 'testnet';
  days: number;
  windowStartUtc: string;
  windowEndUtc: string;
  generatedAtUtc: string;
  wallets: WalletBridgeAudit[];
  combined: Omit<WalletBridgeAudit, 'address' | 'events'> & { walletCount: number };
}

function num(v: unknown): number {
  const n = Number.parseFloat(String(v ?? '0'));
  return Number.isFinite(n) ? n : 0;
}

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

function emptyCount(): CountTotal {
  return { count: 0, totalUsdc: 0 };
}

function emptyBreakdown(): TransferBreakdown {
  return {
    internalTransfer: emptyCount(),
    spotTransfer: emptyCount(),
    subAccountTransfer: emptyCount(),
    send: emptyCount(),
    total: emptyCount(),
  };
}

/** Returns the USDC part of a fee when the fee is charged in USDC (or no fee token is named). */
function feeInUsdc(delta: Record<string, unknown>): number {
  const feeToken = String(delta.feeToken ?? '').toUpperCase();
  if (feeToken && feeToken !== 'USDC') return 0;
  return num(delta.fee);
}

/**
 * Classifies one ledger update from the perspective of the audited wallet.
 * Deposits and withdrawals are Arbitrum bridge movements. Transfers between
 * Hyperliquid accounts (internalTransfer, spotTransfer, subAccountTransfer, send)
 * are split by direction, and moves where the wallet sends to itself (for
 * example spot to perp DEX moves) are recorded as self moves.
 */
export function classifyAuditEvent(raw: RawLedgerUpdate, ownerAddress: string): AuditEvent {
  const delta = raw.delta ?? {};
  const rawType = String(delta.type ?? 'unknown');
  const owner = ownerAddress.toLowerCase();
  const base = {
    time: raw.time,
    hash: raw.hash,
    address: owner,
    rawType,
  };

  if (rawType === 'deposit') {
    const usdc = num(delta.usdc);
    return {
      ...base,
      kind: 'deposit',
      direction: 'in',
      token: 'USDC',
      amount: usdc,
      usdcValue: usdc,
      feeUsdc: 0,
      counterparty: 'Arbitrum bridge',
      detail: 'Arbitrum bridge deposit',
    };
  }

  if (rawType === 'withdraw') {
    const usdc = num(delta.usdc);
    const fee = num(delta.fee);
    return {
      ...base,
      kind: 'withdraw',
      direction: 'out',
      token: 'USDC',
      amount: usdc,
      usdcValue: usdc,
      feeUsdc: fee,
      counterparty: 'Arbitrum bridge',
      detail: 'Arbitrum bridge withdrawal',
    };
  }

  if (
    rawType === 'internalTransfer' ||
    rawType === 'spotTransfer' ||
    rawType === 'subAccountTransfer' ||
    rawType === 'send'
  ) {
    const user = String(delta.user ?? '').toLowerCase();
    const destination = String(delta.destination ?? '').toLowerCase();
    const token = rawType === 'internalTransfer' || rawType === 'subAccountTransfer'
      ? 'USDC'
      : String(delta.token ?? 'USDC');
    const amount = rawType === 'internalTransfer' || rawType === 'subAccountTransfer'
      ? num(delta.usdc)
      : num(delta.amount ?? delta.usdc);
    const usdcValue = token.toUpperCase() === 'USDC' ? amount : num(delta.usdcValue);
    const isSender = user === owner;
    const isReceiver = destination === owner;
    const counterpartyAddr = isSender ? destination : user;

    if (isHyperEvmSystemAddress(counterpartyAddr) && !(isSender && isReceiver)) {
      const toEvm = isSender;
      return {
        ...base,
        kind: 'hyperevm',
        direction: toEvm ? 'out' : 'in',
        token,
        amount,
        usdcValue,
        feeUsdc: toEvm ? feeInUsdc(delta) : 0,
        counterparty: counterpartyAddr,
        detail: toEvm ? 'HyperCore to HyperEVM transfer' : 'HyperEVM to HyperCore transfer',
      };
    }

    if (counterpartyAddr === STAKING_SYSTEM_ADDRESS) {
      return {
        ...base,
        kind: 'staking',
        direction: 'none',
        token,
        amount,
        usdcValue,
        feeUsdc: 0,
        counterparty: counterpartyAddr,
        detail: isSender ? 'Staking transfer to system address' : 'Staking transfer from system address',
      };
    }
    let direction: AuditEvent['direction'];
    if (isSender && isReceiver) direction = 'self';
    else if (isSender) direction = 'out';
    else if (isReceiver) direction = 'in';
    else direction = 'none';

    const dexSuffix =
      rawType === 'send'
        ? ` (${String(delta.sourceDex ?? '') || 'perp'} to ${String(delta.destinationDex ?? '') || 'perp'})`
        : '';
    const label =
      rawType === 'internalTransfer'
        ? 'USDC transfer'
        : rawType === 'spotTransfer'
          ? 'Spot transfer'
          : rawType === 'subAccountTransfer'
            ? 'Subaccount transfer'
            : 'Send';

    return {
      ...base,
      kind: direction === 'self' ? 'self' : (rawType as TransferKind),
      direction,
      token,
      amount,
      usdcValue,
      feeUsdc: direction === 'out' ? feeInUsdc(delta) : 0,
      counterparty: direction === 'out' ? destination : direction === 'in' ? user : direction === 'self' ? owner : '',
      detail: `${label}${dexSuffix}`,
    };
  }

  return {
    ...base,
    kind: 'other',
    direction: 'none',
    token: String(delta.token ?? 'USDC'),
    amount: num(delta.amount ?? delta.usdc),
    usdcValue: num(delta.usdcValue ?? delta.usdc),
    feeUsdc: 0,
    counterparty: '',
    detail: rawType,
  };
}

function add(bucket: CountTotal, value: number): void {
  bucket.count += 1;
  bucket.totalUsdc = round6(bucket.totalUsdc + value);
}

export function summariseWalletAudit(
  address: string,
  events: AuditEvent[],
  ledgerPages = 1,
  complete = true,
): WalletBridgeAudit {
  const owner = address.toLowerCase();
  const deposits = emptyCount();
  const withdrawals = { ...emptyCount(), feesUsdc: 0 };
  const transfersIn = emptyBreakdown();
  const transfersOut = emptyBreakdown();
  const selfMoves = emptyCount();
  const hyperEvmIn = emptyCount();
  const hyperEvmOut = emptyCount();
  const stakingMoves = emptyCount();
  let largest: LargestMovement | null = null;

  for (const ev of events) {
    if (ev.kind === 'deposit') {
      add(deposits, ev.usdcValue);
    } else if (ev.kind === 'withdraw') {
      add(withdrawals, ev.usdcValue);
      withdrawals.feesUsdc = round6(withdrawals.feesUsdc + ev.feeUsdc);
    } else if (ev.kind === 'self') {
      add(selfMoves, ev.usdcValue);
      continue;
    } else if (ev.kind === 'hyperevm') {
      add(ev.direction === 'in' ? hyperEvmIn : hyperEvmOut, ev.usdcValue);
    } else if (ev.kind === 'staking') {
      add(stakingMoves, ev.usdcValue);
      continue;
    } else if (ev.kind !== 'other' && (ev.direction === 'in' || ev.direction === 'out')) {
      const side = ev.direction === 'in' ? transfersIn : transfersOut;
      add(side[ev.kind], ev.usdcValue);
      add(side.total, ev.usdcValue);
    } else {
      continue;
    }

    if (ev.direction === 'in' || ev.direction === 'out') {
      if (!largest || ev.usdcValue > largest.usdcValue) {
        largest = {
          time: ev.time,
          timeUtc: new Date(ev.time).toISOString(),
          hash: ev.hash,
          address: owner,
          kind: ev.kind,
          direction: ev.direction,
          usdcValue: ev.usdcValue,
          counterparty: ev.counterparty,
        };
      }
    }
  }

  return {
    address: owner,
    ledgerEvents: events.length,
    ledgerPages,
    complete,
    deposits,
    withdrawals,
    transfersIn,
    transfersOut,
    selfMoves,
    hyperEvmIn,
    hyperEvmOut,
    stakingMoves,
    netBridgeFlowUsdc: round6(deposits.totalUsdc - withdrawals.totalUsdc),
    netTransferFlowUsdc: round6(transfersIn.total.totalUsdc - transfersOut.total.totalUsdc),
    largestMovement: largest,
    events: [...events].sort((a, b) => b.time - a.time),
  };
}

/**
 * Loads every non-funding ledger update in [startTime, endTime]. The Hyperliquid
 * info API returns at most 2000 updates per request, starting from the oldest,
 * so busy wallets are paged forward from the latest timestamp seen.
 */
export async function fetchLedgerWindow(
  client: RestClient,
  address: string,
  startTime: number,
  endTime: number,
): Promise<{ updates: RawLedgerUpdate[]; pages: number; complete: boolean }> {
  const seen = new Set<string>();
  const updates: RawLedgerUpdate[] = [];
  let cursor = startTime;
  let pages = 0;
  let complete = true;

  while (pages < MAX_LEDGER_PAGES) {
    const page = (await client.getUserNonFundingLedgerUpdates({
      user: address,
      startTime: cursor,
      endTime,
    })) as unknown as RawLedgerUpdate[];
    pages += 1;
    let added = 0;
    let latest = cursor;
    for (const u of page) {
      const key = `${u.time}|${u.hash}|${JSON.stringify(u.delta)}`;
      if (u.time > latest) latest = u.time;
      if (seen.has(key)) continue;
      seen.add(key);
      added += 1;
      if (u.time >= startTime && u.time <= endTime) updates.push(u);
    }
    if (page.length < LEDGER_PAGE_CAP) break;
    if (added === 0 || latest <= cursor) {
      complete = false;
      break;
    }
    cursor = latest;
    if (pages === MAX_LEDGER_PAGES) complete = false;
  }

  updates.sort((a, b) => a.time - b.time);
  return { updates, pages, complete };
}

export function parseAddressList(values: Array<string | undefined>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    if (!value) continue;
    for (const part of value.split(/[,\s]+/)) {
      if (!part.trim()) continue;
      const addr = assertValidAddress(part, 'address').toLowerCase();
      if (!seen.has(addr)) {
        seen.add(addr);
        out.push(addr);
      }
    }
  }
  return out;
}

export function assertPositiveDays(days: number): number {
  if (!Number.isFinite(days) || days <= 0) {
    throw new Error(`Invalid --days value: expected a positive number of days, got "${days}"`);
  }
  return days;
}

function combineWallets(wallets: WalletBridgeAudit[]): BridgeAuditReport['combined'] {
  const deposits = emptyCount();
  const withdrawals = { ...emptyCount(), feesUsdc: 0 };
  const transfersIn = emptyBreakdown();
  const transfersOut = emptyBreakdown();
  const selfMoves = emptyCount();
  const hyperEvmIn = emptyCount();
  const hyperEvmOut = emptyCount();
  const stakingMoves = emptyCount();
  let largest: LargestMovement | null = null;
  let ledgerEvents = 0;
  let ledgerPages = 0;
  let complete = true;

  const mergeBreakdown = (target: TransferBreakdown, src: TransferBreakdown) => {
    for (const key of ['internalTransfer', 'spotTransfer', 'subAccountTransfer', 'send', 'total'] as const) {
      target[key].count += src[key].count;
      target[key].totalUsdc = round6(target[key].totalUsdc + src[key].totalUsdc);
    }
  };

  for (const w of wallets) {
    ledgerEvents += w.ledgerEvents;
    ledgerPages += w.ledgerPages;
    complete = complete && w.complete;
    deposits.count += w.deposits.count;
    deposits.totalUsdc = round6(deposits.totalUsdc + w.deposits.totalUsdc);
    withdrawals.count += w.withdrawals.count;
    withdrawals.totalUsdc = round6(withdrawals.totalUsdc + w.withdrawals.totalUsdc);
    withdrawals.feesUsdc = round6(withdrawals.feesUsdc + w.withdrawals.feesUsdc);
    selfMoves.count += w.selfMoves.count;
    selfMoves.totalUsdc = round6(selfMoves.totalUsdc + w.selfMoves.totalUsdc);
    hyperEvmIn.count += w.hyperEvmIn.count;
    hyperEvmIn.totalUsdc = round6(hyperEvmIn.totalUsdc + w.hyperEvmIn.totalUsdc);
    hyperEvmOut.count += w.hyperEvmOut.count;
    hyperEvmOut.totalUsdc = round6(hyperEvmOut.totalUsdc + w.hyperEvmOut.totalUsdc);
    stakingMoves.count += w.stakingMoves.count;
    stakingMoves.totalUsdc = round6(stakingMoves.totalUsdc + w.stakingMoves.totalUsdc);
    mergeBreakdown(transfersIn, w.transfersIn);
    mergeBreakdown(transfersOut, w.transfersOut);
    if (w.largestMovement && (!largest || w.largestMovement.usdcValue > largest.usdcValue)) {
      largest = w.largestMovement;
    }
  }

  return {
    walletCount: wallets.length,
    ledgerEvents,
    ledgerPages,
    complete,
    deposits,
    withdrawals,
    transfersIn,
    transfersOut,
    selfMoves,
    hyperEvmIn,
    hyperEvmOut,
    stakingMoves,
    netBridgeFlowUsdc: round6(deposits.totalUsdc - withdrawals.totalUsdc),
    netTransferFlowUsdc: round6(transfersIn.total.totalUsdc - transfersOut.total.totalUsdc),
    largestMovement: largest,
  };
}

export async function runBridgeAudit(
  client: RestClient,
  addresses: string[],
  options: { days?: number; testnet?: boolean; now?: number } = {},
): Promise<BridgeAuditReport> {
  if (addresses.length === 0) {
    throw new Error('Usage: hl-bridge audit <0xAddress> | --addresses 0x...,0x... [--days 30]');
  }
  const days = assertPositiveDays(options.days ?? 30);
  const endTime = options.now ?? Date.now();
  const startTime = endTime - days * DAY_MS;

  const wallets: WalletBridgeAudit[] = [];
  for (const address of addresses) {
    const { updates, pages, complete } = await fetchLedgerWindow(client, address, startTime, endTime);
    const events = updates.map((u) => classifyAuditEvent(u, address));
    wallets.push(summariseWalletAudit(address, events, pages, complete));
  }

  return {
    network: options.testnet ? 'testnet' : 'mainnet',
    days,
    windowStartUtc: new Date(startTime).toISOString(),
    windowEndUtc: new Date(endTime).toISOString(),
    generatedAtUtc: new Date(endTime).toISOString(),
    wallets,
    combined: combineWallets(wallets),
  };
}

export const AUDIT_SUMMARY_COLUMNS = [
  'scope',
  'address',
  'ledger_events',
  'deposit_count',
  'deposit_total_usdc',
  'withdrawal_count',
  'withdrawal_total_usdc',
  'withdrawal_fees_usdc',
  'net_bridge_flow_usdc',
  'transfers_in_count',
  'transfers_in_usdc',
  'transfers_out_count',
  'transfers_out_usdc',
  'net_transfer_flow_usdc',
  'internal_transfer_in_usdc',
  'internal_transfer_out_usdc',
  'spot_transfer_in_usdc',
  'spot_transfer_out_usdc',
  'subaccount_transfer_in_usdc',
  'subaccount_transfer_out_usdc',
  'send_in_usdc',
  'send_out_usdc',
  'self_move_count',
  'self_move_usdc',
  'hyperevm_in_count',
  'hyperevm_in_usdc',
  'hyperevm_out_count',
  'hyperevm_out_usdc',
  'staking_move_count',
  'largest_kind',
  'largest_direction',
  'largest_usdc_value',
  'largest_time_utc',
  'largest_hash',
  'complete',
];

function summaryRow(
  scope: string,
  address: string,
  w: Omit<WalletBridgeAudit, 'address' | 'events'>,
): Record<string, unknown> {
  return {
    scope,
    address,
    ledger_events: w.ledgerEvents,
    deposit_count: w.deposits.count,
    deposit_total_usdc: w.deposits.totalUsdc,
    withdrawal_count: w.withdrawals.count,
    withdrawal_total_usdc: w.withdrawals.totalUsdc,
    withdrawal_fees_usdc: w.withdrawals.feesUsdc,
    net_bridge_flow_usdc: w.netBridgeFlowUsdc,
    transfers_in_count: w.transfersIn.total.count,
    transfers_in_usdc: w.transfersIn.total.totalUsdc,
    transfers_out_count: w.transfersOut.total.count,
    transfers_out_usdc: w.transfersOut.total.totalUsdc,
    net_transfer_flow_usdc: w.netTransferFlowUsdc,
    internal_transfer_in_usdc: w.transfersIn.internalTransfer.totalUsdc,
    internal_transfer_out_usdc: w.transfersOut.internalTransfer.totalUsdc,
    spot_transfer_in_usdc: w.transfersIn.spotTransfer.totalUsdc,
    spot_transfer_out_usdc: w.transfersOut.spotTransfer.totalUsdc,
    subaccount_transfer_in_usdc: w.transfersIn.subAccountTransfer.totalUsdc,
    subaccount_transfer_out_usdc: w.transfersOut.subAccountTransfer.totalUsdc,
    send_in_usdc: w.transfersIn.send.totalUsdc,
    send_out_usdc: w.transfersOut.send.totalUsdc,
    self_move_count: w.selfMoves.count,
    self_move_usdc: w.selfMoves.totalUsdc,
    hyperevm_in_count: w.hyperEvmIn.count,
    hyperevm_in_usdc: w.hyperEvmIn.totalUsdc,
    hyperevm_out_count: w.hyperEvmOut.count,
    hyperevm_out_usdc: w.hyperEvmOut.totalUsdc,
    staking_move_count: w.stakingMoves.count,
    largest_kind: w.largestMovement?.kind ?? '',
    largest_direction: w.largestMovement?.direction ?? '',
    largest_usdc_value: w.largestMovement?.usdcValue ?? '',
    largest_time_utc: w.largestMovement?.timeUtc ?? '',
    largest_hash: w.largestMovement?.hash ?? '',
    complete: w.complete,
  };
}

/** One reconciliation row per wallet, plus a combined row when more than one wallet is audited. */
export function auditSummaryRows(report: BridgeAuditReport): Record<string, unknown>[] {
  const rows = report.wallets.map((w) => summaryRow('wallet', w.address, w));
  if (report.wallets.length > 1) {
    rows.push(summaryRow('combined', `${report.combined.walletCount} wallets`, report.combined));
  }
  return rows;
}

export const LEDGER_EVENT_COLUMNS = [
  'time_utc',
  'address',
  'kind',
  'raw_type',
  'direction',
  'token',
  'amount',
  'usdc_value',
  'fee_usdc',
  'counterparty',
  'hash',
  'detail',
];

export function auditEventRows(report: BridgeAuditReport): Record<string, unknown>[] {
  return report.wallets
    .flatMap((w) => w.events)
    .sort((a, b) => b.time - a.time)
    .map((e) => ({
      time_utc: new Date(e.time).toISOString(),
      address: e.address,
      kind: e.kind,
      raw_type: e.rawType,
      direction: e.direction,
      token: e.token,
      amount: e.amount,
      usdc_value: e.usdcValue,
      fee_usdc: e.feeUsdc,
      counterparty: e.counterparty,
      hash: e.hash,
      detail: e.detail,
    }));
}
