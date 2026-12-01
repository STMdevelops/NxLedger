/**
 * Trading 212 public REST API (beta, free, docs.trading212.com).
 *
 * Covers Invest and ISA accounts only, not CFD or SIPP. Authentication is
 * HTTP Basic with the API key as the username and the API secret as the
 * password, both generated in the Trading 212 app under Settings, API.
 *
 * READ ENDPOINTS ONLY. This module never calls any order-placement endpoint,
 * even though the same key is able to place orders on a live account.
 */

import type { Holding, SourceSnapshot, Transaction } from './types';

export const TRADING212_LIVE_BASE = 'https://live.trading212.com/api/v0';
export const TRADING212_DEMO_BASE = 'https://demo.trading212.com/api/v0';

export interface Trading212Credentials {
  apiKey: string;
  apiSecret: string;
  environment: 'live' | 'demo';
}

function baseUrl(environment: 'live' | 'demo'): string {
  return environment === 'live' ? TRADING212_LIVE_BASE : TRADING212_DEMO_BASE;
}

function authHeader(credentials: Trading212Credentials): string {
  const encoded =
    typeof btoa === 'function'
      ? btoa(`${credentials.apiKey}:${credentials.apiSecret}`)
      : Buffer.from(`${credentials.apiKey}:${credentials.apiSecret}`).toString('base64');
  return `Basic ${encoded}`;
}

async function trading212Fetch<T>(
  path: string,
  credentials: Trading212Credentials,
): Promise<T> {
  const res = await fetch(`${baseUrl(credentials.environment)}${path}`, {
    headers: { Accept: 'application/json', Authorization: authHeader(credentials) },
  });
  if (!res.ok) {
    throw new Error(`Trading 212 request failed with HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

interface CashResponse {
  free?: number;
  total?: number;
  currency?: string;
}

interface PositionResponse {
  ticker: string;
  quantity: number;
  averagePrice: number;
  currentPrice: number;
  ppl: number;
  fxPpl: number;
  initialFillDate: string;
}

interface OrderHistoryItem {
  id: number;
  ticker: string;
  quantity: number;
  filledQuantity: number;
  filledValue: number;
  dateCreated: string;
  dateExecuted: string;
  type: string;
}

interface DividendItem {
  ticker: string;
  amount: number;
  amountInEuro: number;
  paidOn: string;
}

export function parsePositions(raw: unknown): PositionResponse[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is PositionResponse =>
      typeof item === 'object' &&
      item !== null &&
      typeof (item as PositionResponse).ticker === 'string' &&
      typeof (item as PositionResponse).quantity === 'number',
  );
}

export function parseOrders(raw: unknown): OrderHistoryItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is OrderHistoryItem =>
      typeof item === 'object' &&
      item !== null &&
      typeof (item as OrderHistoryItem).ticker === 'string' &&
      typeof (item as OrderHistoryItem).dateExecuted === 'string',
  );
}

export function parseDividends(raw: unknown): DividendItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is DividendItem =>
      typeof item === 'object' &&
      item !== null &&
      typeof (item as DividendItem).ticker === 'string' &&
      typeof (item as DividendItem).amount === 'number',
  );
}

export function orderToTransaction(item: OrderHistoryItem): Transaction {
  const isBuy = item.type.toUpperCase() === 'BUY' || item.type.toUpperCase() === 'MARKET_BUY';
  return {
    source: 'trading212',
    id: `order-${item.id}`,
    date: item.dateExecuted,
    kind: isBuy ? 'buy' : 'sell',
    symbol: item.ticker,
    quantity: item.filledQuantity,
    valueGbp: item.filledValue,
    feeGbp: null,
    detail: `${isBuy ? 'Bought' : 'Sold'} ${item.filledQuantity} ${item.ticker}`,
  };
}

export function dividendToTransaction(item: DividendItem): Transaction {
  return {
    source: 'trading212',
    id: `dividend-${item.ticker}-${item.paidOn}`,
    date: item.paidOn,
    kind: 'dividend',
    symbol: item.ticker,
    quantity: null,
    valueGbp: item.amount,
    feeGbp: null,
    detail: `Dividend from ${item.ticker}`,
  };
}

export async function fetchTrading212(
  credentials: Trading212Credentials,
): Promise<SourceSnapshot> {
  const fetchedAt = new Date().toISOString();
  try {
    if (!credentials.apiKey || !credentials.apiSecret) {
      throw new Error('Trading 212 API key and secret are not set');
    }
    const [cashRaw, positionsRaw, ordersRaw, dividendsRaw] = await Promise.all([
      trading212Fetch<CashResponse>('/equity/account/cash', credentials),
      trading212Fetch<unknown>('/equity/portfolio', credentials),
      trading212Fetch<unknown>('/equity/history/orders?limit=50', credentials),
      trading212Fetch<unknown>('/equity/history/dividends?limit=50', credentials),
    ]);
    const positions = parsePositions(positionsRaw);
    const orders = parseOrders(ordersRaw);
    const dividends = parseDividends(dividendsRaw);

    const holdings: Holding[] = positions.map((position) => ({
      source: 'trading212',
      symbol: position.ticker,
      name: position.ticker,
      quantity: position.quantity,
      priceGbp: position.currentPrice,
      valueGbp: position.quantity * position.currentPrice,
      costGbp: position.quantity * position.averagePrice,
    }));
    const holdingsTotal = holdings.reduce((sum, h) => sum + (h.valueGbp ?? 0), 0);
    const cashGbp = typeof cashRaw.free === 'number' ? cashRaw.free : null;
    const totalGbp = holdingsTotal + (cashGbp ?? 0);

    const transactions: Transaction[] = [
      ...orders.map(orderToTransaction),
      ...dividends.map(dividendToTransaction),
    ];
    transactions.sort((a, b) => (a.date < b.date ? 1 : -1));

    return {
      source: 'trading212',
      totalGbp,
      cashGbp,
      holdings,
      transactions,
      error: null,
      fetchedAt,
    };
  } catch (error) {
    return {
      source: 'trading212',
      totalGbp: null,
      cashGbp: null,
      holdings: [],
      transactions: [],
      error: error instanceof Error ? error.message : 'Trading 212 refresh failed',
      fetchedAt,
    };
  }
}
