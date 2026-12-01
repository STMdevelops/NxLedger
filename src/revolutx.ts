/**
 * Revolut X Crypto Exchange REST API (revx.revolut.com/api).
 *
 * Authenticated endpoints return balances, sub-accounts, orders, fills and
 * trades for the provided API key. The key is created in the Revolut X web
 * app and can be scoped read-only, which is the only scope this app needs.
 * Every authenticated request carries X-Revx-API-Key, X-Revx-Timestamp and
 * X-Revx-Signature headers. The signature is Ed25519 over the message
 * string timestamp + method + path + query + body with no separators, where
 * the path starts from /api (e.g. /api/1.0/balances), and the signature is
 * Base64-encoded. All monetary and quantity values in responses are
 * strings, and response symbols use slash format (e.g. BTC/USD).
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
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 !== 0) {
    throw new Error('Revolut X private key is not valid base64');
  }
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(clean, 'base64'));
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

/**
 * Accept a 32-byte Ed25519 private key as hex, base64, or a PEM block
 * (-----BEGIN PRIVATE KEY----- ... -----END PRIVATE KEY-----). A value of
 * exactly 64 hex characters is read as hex; anything else is read as
 * base64 after the PEM armor and whitespace are stripped.
 */
export function parsePrivateKey(value: string): Uint8Array {
  const cleaned = value
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '');
  const bytes = /^[0-9a-fA-F]{64}$/.test(cleaned)
    ? hexToBytes(cleaned)
    : base64ToBytes(cleaned);
  if (bytes.length !== 32) {
    throw new Error('Revolut X private key must be 32 bytes');
  }
  return bytes;
}

/**
 * Build the Revolut X authentication headers for one request. Exported for
 * testing: the signature must verify against the public key derived from
 * the private key. `path` is the path as it appears in the signed message,
 * starting from /api (e.g. /api/1.0/balances); `query` is the URL query
 * string without the leading '?'.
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
    'X-Revx-Signature': bytesToBase64(signature),
  };
}

/**
 * One authenticated GET. `path` is the API path below /api (e.g.
 * /1.0/balances); the signed message uses /api + path, and the fetch URL
 * is https://revx.revolut.com/api + path. `query` is the URL query string
 * without '?', and is included in both the request URL and the signed
 * message exactly as given.
 */
async function revolutxFetch<T>(
  path: string,
  query: string,
  credentials: RevolutXCredentials,
): Promise<T> {
  const timestamp = String(Date.now());
  const headers = buildAuthHeaders('GET', `/api${path}`, query, '', credentials, timestamp);
  const url = `${REVOLUTX_BASE}${path}${query ? `?${query}` : ''}`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json', ...headers },
  });
  if (!res.ok) {
    throw new Error(`Revolut X request failed with HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

/** Parse a decimal that the API returns as a string (or, defensively, a number). */
function parseDecimalString(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

interface BalanceEntry {
  currency: string;
  available: number;
  reserved: number;
  /** Total balance (available + reserved + staked where reported). */
  total: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * GET /1.0/balances returns a bare array of {currency, available,
 * reserved, total, staked?} with all amounts as strings. A {data: [...]}
 * envelope is also accepted defensively. Entries whose total does not
 * parse are dropped.
 */
export function parseBalances(raw: unknown): BalanceEntry[] {
  const data = isRecord(raw) && Array.isArray(raw.data) ? raw.data : raw;
  if (!Array.isArray(data)) return [];
  const out: BalanceEntry[] = [];
  for (const item of data) {
    if (!isRecord(item) || typeof item.currency !== 'string') continue;
    const total = parseDecimalString(item.total);
    if (total === null) continue;
    out.push({
      currency: item.currency,
      available: parseDecimalString(item.available) ?? 0,
      reserved: parseDecimalString(item.reserved) ?? 0,
      total,
    });
  }
  return out;
}

interface OrderEntry {
  id: string;
  symbol: string;
  side: 'buy' | 'sell';
  /** Base-currency amount actually filled, as a number. */
  filledQuantity: number;
  /** Creation time, Unix epoch milliseconds. */
  createdDate: number;
  status: string;
}

/**
 * Parse one page of GET /1.0/orders/historical, which returns
 * {data: [Order], metadata: {timestamp, next_cursor?}}. Order fields are
 * strings; only orders with a filled quantity above zero are kept.
 */
export function parseOrders(raw: unknown): OrderEntry[] {
  const data = isRecord(raw) && Array.isArray(raw.data) ? raw.data : raw;
  if (!Array.isArray(data)) return [];
  const out: OrderEntry[] = [];
  for (const item of data) {
    if (!isRecord(item)) continue;
    if (typeof item.id !== 'string' || typeof item.symbol !== 'string') continue;
    const side = typeof item.side === 'string' ? item.side.toLowerCase() : '';
    if (side !== 'buy' && side !== 'sell') continue;
    const filledQuantity = parseDecimalString(item.filled_quantity);
    if (filledQuantity === null || filledQuantity <= 0) continue;
    const createdDate = parseDecimalString(item.created_date);
    if (createdDate === null) continue;
    out.push({
      id: item.id,
      symbol: item.symbol,
      side,
      filledQuantity,
      createdDate,
      status: typeof item.status === 'string' ? item.status : '',
    });
  }
  return out;
}

function nextCursor(raw: unknown): string | null {
  if (!isRecord(raw) || !isRecord(raw.metadata)) return null;
  return typeof raw.metadata.next_cursor === 'string' ? raw.metadata.next_cursor : null;
}

/**
 * Fetch historical orders, following cursor pagination (limit 100, at most
 * 3 pages). The API defaults the date range to the last week, so older
 * history is not returned by this call.
 */
export async function fetchHistoricalOrders(
  credentials: RevolutXCredentials,
): Promise<OrderEntry[]> {
  const all: OrderEntry[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 3; page += 1) {
    const params = new URLSearchParams({ limit: '100' });
    if (cursor) params.set('cursor', cursor);
    const raw = await revolutxFetch<unknown>(
      '/1.0/orders/historical',
      params.toString(),
      credentials,
    );
    all.push(...parseOrders(raw));
    const next = nextCursor(raw);
    if (!next) break;
    cursor = next;
  }
  return all;
}

export function orderToTransaction(order: OrderEntry): Transaction {
  const verb = order.side === 'buy' ? 'Bought' : 'Sold';
  return {
    source: 'revolutx',
    id: `order-${order.id}`,
    date: new Date(order.createdDate).toISOString(),
    kind: order.side,
    symbol: order.symbol,
    quantity: order.filledQuantity,
    valueGbp: null,
    feeGbp: null,
    detail: `${verb} ${order.filledQuantity} ${order.symbol}`,
  };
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

export async function fetchRevolutX(
  credentials: RevolutXCredentials,
): Promise<SourceSnapshot> {
  const fetchedAt = new Date().toISOString();
  try {
    if (!credentials.apiKey || !credentials.privateKey) {
      throw new Error('Revolut X API key and private key are not set');
    }
    const balancesRaw = await revolutxFetch<unknown>('/1.0/balances', '', credentials);
    const orders = await fetchHistoricalOrders(credentials);
    const balances = parseBalances(balancesRaw);

    const coinIds = balances
      .map((b) => coinGeckoIdFor(b.currency))
      .filter((id): id is string => id !== null);
    const prices = await getCoinGeckoPricesGbp(coinIds);

    const holdings: Holding[] = balances
      .filter((b) => b.total > 0)
      .map((b) => {
        const priceGbp = prices.get(coinGeckoIdFor(b.currency) ?? '') ?? null;
        const quantity = b.total;
        return {
          source: 'revolutx',
          symbol: b.currency,
          name: b.currency,
          quantity,
          priceGbp,
          valueGbp: priceGbp === null ? null : quantity * priceGbp,
          costGbp: null,
        };
      });
    const valued = holdings.filter((h) => h.valueGbp !== null);
    const totalGbp =
      valued.length > 0
        ? valued.reduce((sum, h) => sum + (h.valueGbp ?? 0), 0)
        : null;

    const transactions = orders.map(orderToTransaction);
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
