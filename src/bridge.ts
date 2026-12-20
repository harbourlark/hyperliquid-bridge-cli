import {
  RestClient,
  type AccountBalancesResponse,
  type ExchangeResponse,
  type PreTransferCheck,
  type SendAssetRequest,
  type SendSpotAssetRequest,
  type SendToEvmWithDataRequest,
  type SendUsdRequest,
  type TransferUsdBetweenSpotAndPerpRequest,
  type UserAbstraction,
  type WithdrawUsdRequest,
} from '@siebly/hyperliquid-api';

export type LedgerCategory =
  | 'deposit'
  | 'withdraw'
  | 'spot-perp'
  | 'transfer'
  | 'staking'
  | 'vault'
  | 'other';

export interface ParsedLedgerEvent {
  time: number;
  hash: string;
  rawType: string;
  category: LedgerCategory;
  token: string;
  amount: number;
  usdcValue: number;
  direction: 'in' | 'out' | 'internal';
  counterparty?: string;
  fee?: string;
  detail: string;
}

export interface LedgerFlowSummary {
  totalEvents: number;
  depositCount: number;
  withdrawCount: number;
  transferCount: number;
  spotPerpCount: number;
  totalDepositedUsdc: number;
  totalWithdrawnUsdc: number;
  netBridgeFlowUsdc: number;
}

export interface BridgeBalancesSummary {
  address: string;
  network: 'mainnet' | 'testnet';
  abstraction: UserAbstraction;
  perpAccountValueUsdc: number;
  perpMarginUsedUsdc: number;
  perpWithdrawableUsdc: number;
  spotBalances: Array<{
    coin: string;
    token: number;
    total: number;
    hold: number;
    available: number;
  }>;
  raw: AccountBalancesResponse;
}

export interface BridgeClientOptions {
  testnet?: boolean;
  privateKey?: string;
}

const ETH_ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;

export function isValidAddress(value: string): boolean {
  return ETH_ADDRESS_RE.test(value.trim());
}

export function assertValidAddress(value: string, label = 'address'): string {
  const trimmed = value.trim();
  if (!isValidAddress(trimmed)) {
    throw new Error(`Invalid ${label}: expected a 42-character 0x hex address, got "${value}"`);
  }
  return trimmed;
}

export function assertPositiveAmount(value: string, label = 'amount'): string {
  const trimmed = value.trim();
  const num = Number(trimmed);
  if (!trimmed || !Number.isFinite(num) || num <= 0) {
    throw new Error(`Invalid ${label}: expected a positive number, got "${value}"`);
  }
  return trimmed;
}

export function createBridgeClient(options: BridgeClientOptions = {}): RestClient {
  return new RestClient({
    testnet: Boolean(options.testnet),
    privateKey: options.privateKey,
  });
}

export async function fetchBridgeBalances(
  client: RestClient,
  address: string,
  testnet = false,
): Promise<BridgeBalancesSummary> {
  const user = assertValidAddress(address);
  const [balances, abstraction] = await Promise.all([
    client.getBalances({ user }),
    client.getUserAbstraction({ user }),
  ]);

  const spotBalances = (balances.spot?.balances ?? [])
    .map((b) => {
      const total = Number.parseFloat(b.total || '0');
      const hold = Number.parseFloat(b.hold || '0');
      return {
        coin: b.coin,
        token: b.token,
        total,
        hold,
        available: Math.max(0, total - hold),
      };
    })
    .filter((b) => b.total > 0 || b.hold > 0)
    .sort((a, b) => b.total - a.total);

  return {
    address: user,
    network: testnet ? 'testnet' : 'mainnet',
    abstraction,
    perpAccountValueUsdc: Number.parseFloat(balances.perp?.marginSummary?.accountValue || '0'),
    perpMarginUsedUsdc: Number.parseFloat(balances.perp?.marginSummary?.totalMarginUsed || '0'),
    perpWithdrawableUsdc: Number.parseFloat(balances.perp?.withdrawable || '0'),
    spotBalances,
    raw: balances,
  };
}

export function classifyLedgerUpdate(
  raw: {
    time: number;
    hash: string;
    delta: Record<string, unknown>;
  },
  ownerAddress: string,
): ParsedLedgerEvent {
  const delta = raw.delta ?? {};
  const rawType = String(delta.type ?? 'unknown');
  const owner = ownerAddress.toLowerCase();

  const parseNum = (v: unknown): number => {
    const n = Number.parseFloat(String(v ?? '0'));
    return Number.isFinite(n) ? n : 0;
  };

  const usdc = parseNum(delta.usdc ?? delta.usdcValue);
  const fee = delta.fee !== undefined ? String(delta.fee) : undefined;

  if (rawType === 'deposit') {
    return {
      time: raw.time,
      hash: raw.hash,
      rawType,
      category: 'deposit',
      token: 'USDC',
      amount: usdc,
      usdcValue: usdc,
      direction: 'in',
      detail: 'Arbitrum bridge deposit',
    };
  }

  if (rawType === 'withdraw') {
    return {
      time: raw.time,
      hash: raw.hash,
      rawType,
      category: 'withdraw',
      token: 'USDC',
      amount: usdc,
      usdcValue: usdc,
      direction: 'out',
      fee,
      detail: fee ? `Arbitrum bridge withdraw (fee $${fee})` : 'Arbitrum bridge withdraw',
    };
  }

  if (rawType === 'accountClassTransfer') {
    const toPerp = Boolean(delta.toPerp);
    return {
      time: raw.time,
      hash: raw.hash,
      rawType,
      category: 'spot-perp',
      token: 'USDC',
      amount: usdc,
      usdcValue: usdc,
      direction: 'internal',
      detail: toPerp ? 'Spot -> Perp' : 'Perp -> Spot',
    };
  }

  if (rawType === 'internalTransfer' || rawType === 'spotTransfer' || rawType === 'send') {
    const user = String(delta.user ?? '').toLowerCase();
    const destination = String(delta.destination ?? '');
    const isOutgoing = user === owner;
    const token = String(delta.token ?? 'USDC');
    const amount = rawType === 'internalTransfer' ? usdc : parseNum(delta.amount ?? delta.usdc);
    const usdcVal = token === 'USDC' ? amount : parseNum(delta.usdcValue ?? 0);
    const sourceDex = delta.sourceDex ? String(delta.sourceDex) : '';
    const destDex = delta.destinationDex ? String(delta.destinationDex) : '';
    const dexSuffix = sourceDex || destDex ? ` (${sourceDex || 'spot'} -> ${destDex || 'spot'})` : '';
    return {
      time: raw.time,
      hash: raw.hash,
      rawType,
      category: 'transfer',
      token,
      amount,
      usdcValue: usdcVal,
      direction: isOutgoing ? 'out' : 'in',
      counterparty: isOutgoing ? destination : String(delta.user ?? ''),
      fee,
      detail: `${rawType}${dexSuffix}`,
    };
  }

  if (rawType === 'subAccountTransfer') {
    const dest = String(delta.destination ?? '');
    const isOutgoing = String(delta.user ?? '').toLowerCase() === owner;
    return {
      time: raw.time,
      hash: raw.hash,
      rawType,
      category: 'transfer',
      token: 'USDC',
      amount: usdc,
      usdcValue: usdc,
      direction: isOutgoing ? 'out' : 'in',
      counterparty: isOutgoing ? dest : String(delta.user ?? ''),
      detail: 'Subaccount USDC transfer',
    };
  }

  if (rawType === 'cDeposit' || rawType === 'cWithdrawal' || rawType === 'cStakingTransfer') {
    const amount = parseNum(delta.amount ?? delta.wei);
    return {
      time: raw.time,
      hash: raw.hash,
      rawType,
      category: 'staking',
      token: 'HYPE',
      amount,
      usdcValue: usdc,
      direction: rawType === 'cDeposit' ? 'out' : 'in',
      detail: rawType,
    };
  }

  if (rawType.toLowerCase().includes('vault')) {
    const amount = parseNum(delta.usdc ?? delta.netWithdrawnUsd);
    return {
      time: raw.time,
      hash: raw.hash,
      rawType,
      category: 'vault',
      token: 'USDC',
      amount,
      usdcValue: amount,
      direction: rawType.toLowerCase().includes('withdraw') ? 'in' : 'out',
      counterparty: delta.vault ? String(delta.vault) : undefined,
      detail: rawType,
    };
  }

  return {
    time: raw.time,
    hash: raw.hash,
    rawType,
    category: 'other',
    token: String(delta.token ?? 'USDC'),
    amount: parseNum(delta.amount ?? delta.usdc),
    usdcValue: usdc,
    direction: 'internal',
    detail: rawType,
  };
}

export function summariseLedgerFlows(events: ParsedLedgerEvent[]): LedgerFlowSummary {
  let depositCount = 0;
  let withdrawCount = 0;
  let transferCount = 0;
  let spotPerpCount = 0;
  let totalDepositedUsdc = 0;
  let totalWithdrawnUsdc = 0;

  for (const ev of events) {
    if (ev.category === 'deposit') {
      depositCount += 1;
      totalDepositedUsdc += ev.usdcValue;
    } else if (ev.category === 'withdraw') {
      withdrawCount += 1;
      totalWithdrawnUsdc += ev.usdcValue;
    } else if (ev.category === 'transfer') {
      transferCount += 1;
    } else if (ev.category === 'spot-perp') {
      spotPerpCount += 1;
    }
  }

  return {
    totalEvents: events.length,
    depositCount,
    withdrawCount,
    transferCount,
    spotPerpCount,
    totalDepositedUsdc,
    totalWithdrawnUsdc,
    netBridgeFlowUsdc: totalDepositedUsdc - totalWithdrawnUsdc,
  };
}

export async function fetchBridgeHistory(
  client: RestClient,
  address: string,
  options: { days?: number; type?: LedgerCategory | 'all'; limit?: number } = {},
): Promise<{
  address: string;
  days: number;
  events: ParsedLedgerEvent[];
  summary: LedgerFlowSummary;
}> {
  const user = assertValidAddress(address);
  const days = options.days ?? 30;
  const startTime = Date.now() - days * 24 * 60 * 60 * 1000;
  const rawUpdates = await client.getUserNonFundingLedgerUpdates({
    user,
    startTime,
  });

  const allParsed = rawUpdates
    .map((u) =>
      classifyLedgerUpdate(
        {
          time: u.time,
          hash: u.hash,
          delta: u.delta as unknown as Record<string, unknown>,
        },
        user,
      ),
    )
    .sort((a, b) => b.time - a.time);

  const filtered =
    options.type && options.type !== 'all'
      ? allParsed.filter((e) => e.category === options.type)
      : allParsed;

  const limit = options.limit ?? 30;
  const summary = summariseLedgerFlows(allParsed);

  return {
    address: user,
    days,
    events: filtered.slice(0, limit),
    summary,
  };
}

export async function runPreTransferCheck(
  client: RestClient,
  destination: string,
  source: string,
): Promise<{
  destination: string;
  source: string;
  check: PreTransferCheck;
  ready: boolean;
}> {
  const dest = assertValidAddress(destination, 'destination');
  const src = assertValidAddress(source, 'source');
  const check = await client.getPreTransferCheck({
    user: dest,
    source: src,
  });

  return {
    destination: dest,
    source: src,
    check,
    ready: !check.isSanctioned,
  };
}

export interface ActionPreview<TPayload> {
  mode: 'dry-run' | 'live';
  network: 'mainnet' | 'testnet';
  action: string;
  payload: TPayload;
  notes: string[];
  preTransferCheck?: PreTransferCheck;
  response?: ExchangeResponse;
}

export async function executeSpotPerpTransfer(
  client: RestClient,
  payload: TransferUsdBetweenSpotAndPerpRequest,
  options: { live: boolean; testnet: boolean },
): Promise<ActionPreview<TransferUsdBetweenSpotAndPerpRequest>> {
  const validated: TransferUsdBetweenSpotAndPerpRequest = {
    amount: assertPositiveAmount(payload.amount),
    toPerp: payload.toPerp,
  };

  const notes = [
    validated.toPerp
      ? `Moves ${validated.amount} USDC from Spot to Perp margin.`
      : `Moves ${validated.amount} USDC from Perp withdrawable margin to Spot.`,
    'Internal Hyperliquid L1 transfer (zero gas, instant settlement).',
  ];

  if (!options.live) {
    notes.push('Dry-run only. Pass --live with HL_PRIVATE_KEY to broadcast.');
    return {
      mode: 'dry-run',
      network: options.testnet ? 'testnet' : 'mainnet',
      action: 'transferUsdBetweenSpotAndPerp',
      payload: validated,
      notes,
    };
  }

  const response = await client.transferUsdBetweenSpotAndPerp(validated);
  return {
    mode: 'live',
    network: options.testnet ? 'testnet' : 'mainnet',
    action: 'transferUsdBetweenSpotAndPerp',
    payload: validated,
    notes,
    response,
  };
}

export async function executeSendUsd(
  client: RestClient,
  payload: SendUsdRequest,
  options: { live: boolean; testnet: boolean; source?: string },
): Promise<ActionPreview<SendUsdRequest>> {
  const validated: SendUsdRequest = {
    destination: assertValidAddress(payload.destination, 'destination'),
    amount: assertPositiveAmount(payload.amount),
  };

  let preCheck: PreTransferCheck | undefined;
  const source = options.source && isValidAddress(options.source) ? options.source : validated.destination;
  try {
    preCheck = await client.getPreTransferCheck({
      user: validated.destination,
      source,
    });
  } catch {
    // Non-fatal in dry-run if offline or unsupported
  }

  const notes = [
    `Sends ${validated.amount} USDC on Hyperliquid L1 to ${validated.destination}.`,
  ];
  if (preCheck) {
    notes.push(
      `Pre-transfer check: userExists=${preCheck.userExists}, activationFee=${preCheck.fee} USDC, sanctioned=${preCheck.isSanctioned}.`,
    );
  }

  if (!options.live) {
    notes.push('Dry-run only. Pass --live with HL_PRIVATE_KEY to broadcast.');
    return {
      mode: 'dry-run',
      network: options.testnet ? 'testnet' : 'mainnet',
      action: 'sendUsd',
      payload: validated,
      notes,
      preTransferCheck: preCheck,
    };
  }

  if (preCheck?.isSanctioned) {
    throw new Error(`Destination ${validated.destination} failed Hyperliquid pre-transfer check (isSanctioned=true).`);
  }

  const response = await client.sendUsd(validated);
  return {
    mode: 'live',
    network: options.testnet ? 'testnet' : 'mainnet',
    action: 'sendUsd',
    payload: validated,
    notes,
    preTransferCheck: preCheck,
    response,
  };
}

export async function executeSendAsset(
  client: RestClient,
  payload: SendAssetRequest | SendSpotAssetRequest,
  options: { live: boolean; testnet: boolean; crossDex: boolean },
): Promise<ActionPreview<SendAssetRequest | SendSpotAssetRequest>> {
  const destination = assertValidAddress(payload.destination, 'destination');
  const amount = assertPositiveAmount(payload.amount);
  const token = payload.token.trim();
  if (!token) {
    throw new Error('Missing --token (for example "USDC" or "HYPE:0x...").');
  }

  if (options.crossDex) {
    const req: SendAssetRequest = {
      destination,
      token,
      amount,
      sourceDex: 'sourceDex' in payload ? payload.sourceDex : '',
      destinationDex: 'destinationDex' in payload ? payload.destinationDex : '',
      ...('fromSubAccount' in payload && payload.fromSubAccount
        ? { fromSubAccount: payload.fromSubAccount }
        : {}),
    };
    const notes = [
      `Transfers ${amount} ${token} to ${destination} (sourceDex="${req.sourceDex || 'spot'}", destinationDex="${req.destinationDex || 'spot'}"). `,
    ];
    if (!options.live) {
      notes.push('Dry-run only. Pass --live with HL_PRIVATE_KEY to broadcast.');
      return {
        mode: 'dry-run',
        network: options.testnet ? 'testnet' : 'mainnet',
        action: 'sendAsset',
        payload: req,
        notes,
      };
    }
    const response = await client.sendAsset(req);
    return {
      mode: 'live',
      network: options.testnet ? 'testnet' : 'mainnet',
      action: 'sendAsset',
      payload: req,
      notes,
      response,
    };
  }

  const req: SendSpotAssetRequest = { destination, token, amount };
  const notes = [`Sends ${amount} ${token} on Hyperliquid Spot L1 to ${destination}.`];
  if (!options.live) {
    notes.push('Dry-run only. Pass --live with HL_PRIVATE_KEY to broadcast.');
    return {
      mode: 'dry-run',
      network: options.testnet ? 'testnet' : 'mainnet',
      action: 'sendSpotAsset',
      payload: req,
      notes,
    };
  }

  const response = await client.sendSpotAsset(req);
  return {
    mode: 'live',
    network: options.testnet ? 'testnet' : 'mainnet',
    action: 'sendSpotAsset',
    payload: req,
    notes,
    response,
  };
}

export async function executeSendToEvm(
  client: RestClient,
  payload: SendToEvmWithDataRequest,
  options: { live: boolean; testnet: boolean },
): Promise<ActionPreview<SendToEvmWithDataRequest>> {
  const validated: SendToEvmWithDataRequest = {
    destinationRecipient: assertValidAddress(payload.destinationRecipient, 'destinationRecipient'),
    token: payload.token.trim(),
    amount: assertPositiveAmount(payload.amount),
    sourceDex: payload.sourceDex,
    destinationChainId: payload.destinationChainId,
    addressEncoding: payload.addressEncoding,
    gasLimit: payload.gasLimit,
    data: payload.data,
  };

  if (!validated.token) {
    throw new Error('Missing --token for HyperEVM transfer.');
  }
  if (!Number.isInteger(validated.destinationChainId) || validated.destinationChainId <= 0) {
    throw new Error(`Invalid --chain-id: ${validated.destinationChainId}`);
  }
  if (!Number.isInteger(validated.gasLimit) || validated.gasLimit <= 0) {
    throw new Error(`Invalid --gas-limit: ${validated.gasLimit}`);
  }

  const notes = [
    `Bridges ${validated.amount} ${validated.token} to HyperEVM chain ${validated.destinationChainId} recipient ${validated.destinationRecipient}.`,
    `Gas limit: ${validated.gasLimit}, calldata: ${validated.data}.`,
  ];

  if (!options.live) {
    notes.push('Dry-run only. Pass --live with HL_PRIVATE_KEY to broadcast.');
    return {
      mode: 'dry-run',
      network: options.testnet ? 'testnet' : 'mainnet',
      action: 'sendToEvmWithData',
      payload: validated,
      notes,
    };
  }

  const response = await client.sendToEvmWithData(validated);
  return {
    mode: 'live',
    network: options.testnet ? 'testnet' : 'mainnet',
    action: 'sendToEvmWithData',
    payload: validated,
    notes,
    response,
  };
}

export async function executeWithdrawUsd(
  client: RestClient,
  payload: WithdrawUsdRequest,
  options: { live: boolean; testnet: boolean },
): Promise<ActionPreview<WithdrawUsdRequest>> {
  const validated: WithdrawUsdRequest = {
    destination: assertValidAddress(payload.destination, 'destination'),
    amount: assertPositiveAmount(payload.amount),
  };

  const amountNum = Number(validated.amount);
  if (amountNum <= 1) {
    throw new Error('Arbitrum bridge withdrawal amount must exceed the 1 USDC Hyperliquid bridge fee.');
  }

  const notes = [
    `Initiates an Arbitrum bridge withdrawal of ${validated.amount} USDC to ${validated.destination}.`,
    'Hyperliquid deducts a 1 USDC validator bridge fee; settlement to Arbitrum typically completes in under 5 minutes.',
  ];

  if (!options.live) {
    notes.push('Dry-run only. Pass --live with HL_PRIVATE_KEY to broadcast.');
    return {
      mode: 'dry-run',
      network: options.testnet ? 'testnet' : 'mainnet',
      action: 'withdrawUsd',
      payload: validated,
      notes,
    };
  }

  const response = await client.withdrawUsd(validated);
  return {
    mode: 'live',
    network: options.testnet ? 'testnet' : 'mainnet',
    action: 'withdrawUsd',
    payload: validated,
    notes,
    response,
  };
}
