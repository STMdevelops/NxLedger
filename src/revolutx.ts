/**
 * Revolut X Crypto Exchange REST API (revx.revolut.com/api).
 *
 * Authenticated endpoints return balances, sub-accounts, orders, fills and
 * trades for the provided API key. The key is created in the Revolut X web
 * app and can be scoped read-only, which is the only scope this app needs.
 * Every authenticated request carries X-Revx-API-Key, X-Revx-Timestamp and
 * X-Revx-Signature headers; the signature is Ed25519 over the timestamp,
 * HTTP method, request path, query string and body joined with no separator.
 *
 * READ ENDPOINTS ONLY. This module never calls any order-placement,
 * cancellation or withdrawal endpoint.
 */

import { ed25519 } from '@noble/curves/ed25519';
import type { Holding, SourceSnapshot, Transaction } from './types';
import { getCoinGeckoPricesGbp } from './prices';

export const REVOLUTX_BASE = 'https://revx.revolut.com/api';

export interface RevolutXCredentials {
  apiKey: string;
  /** Ed25519 private key, 32 bytes, as hex or base64. */
  privateKey: string;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().replace(/^0x/, '');
  if (!/^[0-9a-fA-F]+$/.test(clean) || clean.length % 2 !== 0) {
    throw new Error('Revolut X private key is not valid hex');
  }
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function base64ToBytes(value: string): Uint8Array {
  const clean = value.trim();
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(clean, 'base64'));
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Accept a 32-byte Ed25519 private key as hex or base64. */
export function parsePrivateKey(value: string): Uint8Array {
  const trimmed = value.trim();
  const bytes = /^[0-9a-fA-F]+$/.test(trimmed) ? hexToBytes(trimmed) : base64ToBytes(trimmed);
  if (bytes.length !== 32) {
    throw new Error('Revolut X private key must be 32 bytes');
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Build the Revolut X authentication headers for one request. Exported for
 * testing: the signature must verify against the public key derived from
 * the private key.
 */
export function buildAuthHeaders(
  method: string,
  path: string,
  query: string,
  body: string,
  credentials: RevolutXCredentials,
  timestamp: string,
): Record<string, string> {
  const privateKey = parsePrivateKey(credentials.privateKey);
  const message = new TextEncoder().encode(`${timestamp}${method}${path}${query}${body}`);
  const signature = ed25519.sign(message, privateKey);
  return {
    'X-Revx-API-Key': credentials.apiKey,
    'X-Revx-Timestamp': timestamp,
    'X-Revx-Signature': bytesToHex(signature),
  };
}

async function revolutxFetch<T>(
  path: string,
  credentials: RevolutXCredentials,
): Promise<T> {
  const timestamp = String(Date.now());
  const headers = buildAuthHeaders('GET', path, '', '', credentials, timestamp);
  const res = await fetch(`${REVOLUTX_BASE}${path}`, {
    headers: { Accept: 'application/json', ...headers },
  });
  if (!res.ok) {
    throw new Error(`Revolut X request failed with HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

interface BalanceEntry {
  currency?: string;
  available?: number;
  reserved?: number;
  balance?: number;
}

interface FillEntry {
  id?: string;
  symbol?: string;
  side?: string;
  quantity?: number;
  price?: number;
  timestamp?: string;
  createdAt?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function parseBalances(raw: unknown): BalanceEntry[] {
  const data = isRecord(raw) && Array.isArray(raw.data) ? raw.data : raw;
  if (!Array.isArray(data)) return [];
  return data.filter(
    (item): item is BalanceEntry =>
      isRecord(item) && typeof item.currency === 'string' && typeof item.balance === 'number',
  );
}

export function parseFills(raw: unknown): FillEntry[] {
  const data = isRecord(raw) && Array.isArray(raw.data) ? raw.data : raw;
  if (!Array.isArray(data)) return [];
  return data.filter(
    (item): item is FillEntry =>
      isRecord(item) && typeof item.symbol === 'string' && typeof item.quantity === 'number',
  );
}

/** Map a Revolut X currency code to a CoinGecko id for GBP pricing. */
export function coinGeckoIdFor(currency: string): string | null {
  const map: Record<string, string> = {
    BTC: 'bitcoin',
    ETH: 'ethereum',
    SOL: 'solana',
    XRP: 'ripple',
    DOGE: 'dogecoin',
    ADA: 'cardano',
    LTC: 'litecoin',
    LINK: 'chainlink',
    DOT: 'polkadot',
    AVAX: 'avalanche-2',
    USDC: 'usd-coin',
    USDT: 'tether',
    AAVE: 'aave',
  };
  return map[currency.toUpperCase()] ?? null;
}

export function fillToTransaction(fill: FillEntry): Transaction {
  const date = fill.timestamp ?? fill.createdAt ?? '';
  const side = (fill.side ?? '').toUpperCase();
  return {
    source: 'revolutx',
    id: `fill-${fill.id ?? `${fill.symbol}-${date}`}`,
    date,
    kind: side === 'BUY' ? 'buy' : side === 'SELL' ? 'sell' : 'other',
    symbol: fill.symbol ?? '',
    quantity: fill.quantity ?? null,
    valueGbp: null,
    feeGbp: null,
    detail: `${side === 'BUY' ? 'Bought' : side === 'SELL' ? 'Sold' : 'Traded'} ${fill.quantity ?? ''} ${fill.symbol ?? ''}`.trim(),
  };
}

export async function fetchRevolutX(
  credentials: RevolutXCredentials,
): Promise<SourceSnapshot> {
  const fetchedAt = new Date().toISOString();
  try {
    if (!credentials.apiKey || !credentials.privateKey) {
      throw new Error('Revolut X API key and private key are not set');
    }
    const [balancesRaw, fillsRaw] = await Promise.all([
      revolutxFetch<unknown>('/1.0/account/balances', credentials),
      revolutxFetch<unknown>('/1.0/fills', credentials),
    ]);
    const balances = parseBalances(balancesRaw);
    const fills = parseFills(fillsRaw);

    const coinIds = balances
      .map((b) => coinGeckoIdFor(b.currency ?? ''))
      .filter((id): id is string => id !== null);
    const prices = await getCoinGeckoPricesGbp(coinIds);

    const holdings: Holding[] = balances
      .filter((b) => (b.balance ?? 0) > 0)
      .map((b) => {
        const currency = b.currency ?? '';
        const priceGbp = prices.get(coinGeckoIdFor(currency) ?? '') ?? null;
        const quantity = b.balance ?? 0;
        return {
          source: 'revolutx',
          symbol: currency,
          name: currency,
          quantity,
          priceGbp,
          valueGbp: priceGbp === null ? null : quantity * priceGbp,
          costGbp: null,
        };
      });
    const totalGbp = holdings.reduce<number | null>((sum, h) => {
      if (h.valueGbp === null) return sum;
      return (sum ?? 0) + h.valueGbp;
    }, 0);

    const transactions = fills.map(fillToTransaction);
    transactions.sort((a, b) => (a.date < b.date ? 1 : -1));

    return {
      source: 'revolutx',
      totalGbp,
      cashGbp: null,
      holdings,
      transactions,
      error: null,
      fetchedAt,
    };
  } catch (error) {
    return {
      source: 'revolutx',
      totalGbp: null,
      cashGbp: null,
      holdings: [],
      transactions: [],
      error: error instanceof Error ? error.message : 'Revolut X refresh failed',
      fetchedAt,
    };
  }
}
