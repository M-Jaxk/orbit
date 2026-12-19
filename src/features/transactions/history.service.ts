import { AppError } from '../../errors/app-error.ts';
import type { SwapToken } from '../swap/onchain-swap.service.ts';
import type { Address, Hash } from 'viem';

export type SwapHistoryStatus = 'pending' | 'confirmed' | 'failed';

export interface SwapHistoryEntry {
  hash: Hash;
  account: Address;
  recipient: Address;
  paySymbol: SwapToken;
  receiveSymbol: SwapToken;
  amountIn: string;
  amountOutEstimate: string;
  actualAmountOut?: string;
  status: SwapHistoryStatus;
  submittedAt: number;
  confirmedAt?: number;
}

const STORAGE_PREFIX = 'orbit-sepolia-swap-history-v1';
const ADDRESS_PATTERN = /^0x[0-9a-f]{40}$/i;
const HASH_PATTERN = /^0x[0-9a-f]{64}$/i;
const AMOUNT_PATTERN = /^\d+$/;

function getStorageKey(account: Address): string {
  return `${STORAGE_PREFIX}:${account.toLowerCase()}`;
}

function isHistoryEntry(value: unknown): value is SwapHistoryEntry {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.hash === 'string'
    && HASH_PATTERN.test(entry.hash)
    && typeof entry.account === 'string'
    && ADDRESS_PATTERN.test(entry.account)
    && typeof entry.recipient === 'string'
    && ADDRESS_PATTERN.test(entry.recipient)
    && (entry.paySymbol === 'ETH' || entry.paySymbol === 'USDC')
    && (entry.receiveSymbol === 'ETH' || entry.receiveSymbol === 'USDC')
    && entry.paySymbol !== entry.receiveSymbol
    && typeof entry.amountIn === 'string'
    && AMOUNT_PATTERN.test(entry.amountIn)
    && typeof entry.amountOutEstimate === 'string'
    && AMOUNT_PATTERN.test(entry.amountOutEstimate)
    && (entry.actualAmountOut === undefined
      || (typeof entry.actualAmountOut === 'string' && AMOUNT_PATTERN.test(entry.actualAmountOut)))
    && (entry.status === 'pending' || entry.status === 'confirmed' || entry.status === 'failed')
    && typeof entry.submittedAt === 'number'
    && Number.isFinite(entry.submittedAt)
    && (entry.confirmedAt === undefined
      || (typeof entry.confirmedAt === 'number' && Number.isFinite(entry.confirmedAt)));
}

function readEntries(account: Address): SwapHistoryEntry[] {
  let serialized: string | null;
  try {
    serialized = localStorage.getItem(getStorageKey(account));
  } catch {
    throw new AppError('Transaction history is unavailable because this browser blocked local storage.');
  }
  if (!serialized) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized);
  } catch {
    throw new AppError('Saved transaction history could not be read. The stored data was left unchanged.');
  }
  if (!Array.isArray(parsed) || !parsed.every(isHistoryEntry)) {
    throw new AppError('Saved transaction history has an invalid format. The stored data was left unchanged.');
  }
  return parsed.filter((entry) => entry.account.toLowerCase() === account.toLowerCase());
}

function writeEntries(account: Address, entries: SwapHistoryEntry[]): void {
  try {
    localStorage.setItem(getStorageKey(account), JSON.stringify(entries));
  } catch {
    throw new AppError('Could not save this transaction in browser storage. Keep its Sepolia explorer link.');
  }
}

export function getSwapHistory(account: Address): SwapHistoryEntry[] {
  return readEntries(account).sort((a, b) => b.submittedAt - a.submittedAt);
}

export function saveSwapHistory(entry: SwapHistoryEntry): void {
  const entries = readEntries(entry.account);
  const existingIndex = entries.findIndex((item) => item.hash.toLowerCase() === entry.hash.toLowerCase());
  if (existingIndex === -1) entries.push(entry);
  else entries[existingIndex] = { ...entries[existingIndex], ...entry };
  writeEntries(entry.account, entries);
}

export function updateSwapHistory(
  account: Address,
  hash: Hash,
  updates: Partial<Pick<SwapHistoryEntry, 'actualAmountOut' | 'status' | 'confirmedAt'>>,
): boolean {
  const entries = readEntries(account);
  const entry = entries.find((item) => item.hash.toLowerCase() === hash.toLowerCase());
  if (!entry) return false;
  Object.assign(entry, updates);
  writeEntries(account, entries);
  return true;
}
