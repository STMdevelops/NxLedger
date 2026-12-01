/**
 * Price lookups from free public APIs. No API keys are used here.
 *
 * - CoinGecko public API for major coins, priced directly in GBP.
 * - Dexscreener public API for Base low-cap tokens, priced in USD and
 *   converted to GBP using the GBP price of USDT from CoinGecko.
 */

export interface TokenPrice {
  priceGbp: number;
  source: 'coingecko' | 'dexscreener';
}

const COINGECKO_BASE = 'https://api.coingecko.com/api/v3';
const DEXSCREENER_BASE = 'https://api.dexscreener.com/latest/dex';

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  return res.json();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** GBP price per unit for major coins, keyed by CoinGecko id. */
export async function getCoinGeckoPricesGbp(
  ids: string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (ids.length === 0) return out;
  const url =
    `${COINGECKO_BASE}/simple/price?ids=${encodeURIComponent(ids.join(','))}` +
    '&vs_currencies=gbp';
  const data = await fetchJson(url);
  if (!isRecord(data)) return out;
  for (const id of ids) {
    const entry = data[id];
    if (isRecord(entry) && typeof entry.gbp === 'number') out.set(id, entry.gbp);
  }
  return out;
}

/**
 * GBP per USD, derived from the GBP price of USDT. Used only to convert
 * Dexscreener USD prices; it is an approximation, not a forex rate.
 */
export async function getGbpPerUsd(): Promise<number | null> {
  try {
    const prices = await getCoinGeckoPricesGbp(['tether']);
    const usdtGbp = prices.get('tether');
    return typeof usdtGbp === 'number' && usdtGbp > 0 ? usdtGbp : null;
  } catch {
    return null;
  }
}

interface DexscreenerPair {
  baseToken?: { address?: string; symbol?: string; name?: string };
  priceUsd?: string;
  liquidity?: { usd?: number };
}

/** Best USD price for a token contract address across Base pairs. */
export async function getDexscreenerPriceUsd(
  tokenAddress: string,
): Promise<{ priceUsd: number; symbol: string; name: string } | null> {
  const data = await fetchJson(
    `${DEXSCREENER_BASE}/tokens/${encodeURIComponent(tokenAddress)}`,
  );
  if (!isRecord(data) || !Array.isArray(data.pairs)) return null;
  let best: DexscreenerPair | null = null;
  let bestLiquidity = -1;
  for (const pair of data.pairs as DexscreenerPair[]) {
    if (pair.baseToken?.address?.toLowerCase() !== tokenAddress.toLowerCase()) continue;
    if (typeof pair.priceUsd !== 'string') continue;
    const liquidity = pair.liquidity?.usd ?? 0;
    if (liquidity > bestLiquidity) {
      bestLiquidity = liquidity;
      best = pair;
    }
  }
  if (!best || typeof best.priceUsd !== 'string') return null;
  const priceUsd = Number(best.priceUsd);
  if (!Number.isFinite(priceUsd)) return null;
  return {
    priceUsd,
    symbol: best.baseToken?.symbol ?? '',
    name: best.baseToken?.name ?? '',
  };
}

/** GBP price for a Base token contract address, via Dexscreener. */
export async function getBaseTokenPriceGbp(
  tokenAddress: string,
  gbpPerUsd: number | null,
): Promise<TokenPrice | null> {
  if (gbpPerUsd === null) return null;
  const quote = await getDexscreenerPriceUsd(tokenAddress);
  if (!quote) return null;
  return { priceGbp: quote.priceUsd * gbpPerUsd, source: 'dexscreener' };
}
