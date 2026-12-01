/**
 * Automatic watchlist.
 *
 * Every asset seen in holdings or transactions is watched automatically:
 * buildWatchlist collects the unique assets from per-source snapshots,
 * App.tsx unions them into the stored watchlist on every refresh, and the
 * Watchlist tab shows each one with its current GBP price where one is
 * known. Prices are never invented: an asset without a price source shows
 * "price unknown".
 *
 * A user can remove an asset from the Watchlist tab. Removals are kept in
 * a persisted removed set, so the next refresh does not re-add them. There
 * is currently no UI to restore a removed asset.
 */

import { KNOWN_TOKEN_COINGECKO } from './base';
import { getBaseTokenPriceGbp, getCoinGeckoPricesGbp, getGbpPerUsd } from './prices';
import { coinGeckoIdFor } from './revolutx';
import type { SourceSnapshot } from './types';

export interface WatchedAsset {
  /** Ticker or token symbol, e.g. "BTC" or "RIO". */
  symbol: string;
  /** Human-readable name where a source supplies one. */
  name: string;
  /** Sources this asset was seen on, e.g. ["base", "revolutx"]. */
  sources: string[];
  /** Token contract address (lowercase), for on-chain tokens. */
  contractAddress?: string;
  /** CoinGecko id for GBP pricing, where one is known. */
  coinGeckoId?: string | null;
}

/**
 * Stable key for one watched asset. Base tokens key by contract address;
 * everything else keys by uppercase symbol. Two entries with the same key
 * are the same asset.
 */
export function watchlistKey(asset: {
  symbol: string;
  contractAddress?: string;
}): string {
  if (asset.contractAddress) return `contract:${asset.contractAddress.toLowerCase()}`;
  return `symbol:${asset.symbol.toUpperCase()}`;
}

/**
 * Keys to record when the user removes an asset. The entry's own key, plus
 * its symbol key when the entry is contract-keyed: a sold token may show
 * up later only in transactions, which carry no contract address, so the
 * symbol key is what stops the next refresh re-adding it. A different
 * token sharing the symbol is not blocked, because its own contract key
 * is what it is looked up by.
 */
export function removalKeys(asset: WatchedAsset): string[] {
  const key = watchlistKey(asset);
  const symbolKey = `symbol:${asset.symbol}`;
  return key === symbolKey ? [key] : [key, symbolKey];
}

/** Base asset symbol from a source symbol: "BTC/USD" -> "BTC". */
function baseSymbol(symbol: string): string {
  const slash = symbol.indexOf('/');
  return (slash >= 0 ? symbol.slice(0, slash) : symbol).toUpperCase();
}

function coinGeckoIdForAsset(
  source: string,
  symbol: string,
  contractAddress?: string,
): string | null {
  if (contractAddress) {
    const known = KNOWN_TOKEN_COINGECKO[contractAddress.toLowerCase()];
    if (known) return known;
  }
  if (source === 'revolutx') return coinGeckoIdFor(symbol);
  return null;
}

/**
 * Insert or merge one asset into a keyed map. Exact-key matches merge.
 * When there is no exact match, a candidate merges into the single
 * same-symbol entry if at least one side has no contract address (a
 * transaction carries no contract, so it must still join the holding it
 * belongs to). Two entries that both carry different contracts are
 * different tokens even when they share a symbol, so they never merge.
 * When a merge attaches a contract address to a symbol-keyed entry, the
 * entry is re-keyed under its contract.
 */
function upsert(byKey: Map<string, WatchedAsset>, candidate: WatchedAsset): void {
  const key = watchlistKey(candidate);
  let existing = byKey.get(key);
  let existingKey = key;
  if (!existing) {
    const sameSymbol = [...byKey.entries()].filter(
      ([, entry]) => entry.symbol === candidate.symbol,
    );
    if (sameSymbol.length === 1) {
      const [k, entry] = sameSymbol[0];
      if (!candidate.contractAddress || !entry.contractAddress) {
        existing = entry;
        existingKey = k;
      }
    }
  }
  if (!existing) {
    byKey.set(key, { ...candidate, sources: [...candidate.sources] });
    return;
  }
  for (const source of candidate.sources) {
    if (!existing.sources.includes(source)) existing.sources.push(source);
  }
  existing.sources.sort();
  if (!existing.name && candidate.name) existing.name = candidate.name;
  if (!existing.coinGeckoId && candidate.coinGeckoId) {
    existing.coinGeckoId = candidate.coinGeckoId;
  }
  if (!existing.contractAddress && candidate.contractAddress) {
    existing.contractAddress = candidate.contractAddress;
    byKey.delete(existingKey);
    byKey.set(watchlistKey(existing), existing);
  }
}

/**
 * Collect the unique assets seen in holdings and transactions across the
 * given snapshots. Pure function: no storage, no network.
 */
export function buildWatchlist(snapshots: SourceSnapshot[]): WatchedAsset[] {
  const byKey = new Map<string, WatchedAsset>();
  for (const snapshot of snapshots) {
    for (const holding of snapshot.holdings) {
      upsert(byKey, {
        symbol: holding.symbol.toUpperCase(),
        name: holding.name,
        sources: [snapshot.source],
        contractAddress: holding.contractAddress,
        coinGeckoId: coinGeckoIdForAsset(
          snapshot.source,
          holding.symbol,
          holding.contractAddress,
        ),
      });
    }
    for (const tx of snapshot.transactions) {
      const symbol = baseSymbol(tx.symbol);
      if (!symbol) continue;
      upsert(byKey, {
        symbol,
        name: symbol,
        sources: [snapshot.source],
        coinGeckoId: coinGeckoIdForAsset(snapshot.source, symbol),
      });
    }
  }
  return [...byKey.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
}

/**
 * Union newly seen assets into the stored watchlist, skipping anything in
 * the removed set. The stored list keeps its existing entries first, then
 * new ones in symbol order.
 */
export function mergeWatchlist(
  stored: WatchedAsset[],
  seen: WatchedAsset[],
  removedKeys: string[],
): WatchedAsset[] {
  const removed = new Set(removedKeys);
  const merged = new Map<string, WatchedAsset>();
  for (const asset of stored) {
    if (!removed.has(watchlistKey(asset))) upsert(merged, asset);
  }
  for (const asset of seen) {
    if (!removed.has(watchlistKey(asset))) upsert(merged, asset);
  }
  return [...merged.values()];
}

/**
 * Current GBP price per watched asset, keyed by watchlistKey. CoinGecko
 * for known majors, Dexscreener (via the Base token price helper) for
 * contract tokens without a CoinGecko id. A null price means unknown, not
 * zero. A price-source failure for one asset never fails the rest.
 */
export async function fetchWatchlistPrices(
  list: WatchedAsset[],
): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  const coinIds = [
    ...new Set(
      list
        .map((a) => a.coinGeckoId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ];
  let coinPrices = new Map<string, number>();
  try {
    coinPrices = await getCoinGeckoPricesGbp(coinIds);
  } catch {
    coinPrices = new Map<string, number>();
  }
  const needsDex = list.some((a) => !a.coinGeckoId && a.contractAddress);
  let gbpPerUsd: number | null = null;
  if (needsDex) {
    try {
      gbpPerUsd = await getGbpPerUsd();
    } catch {
      gbpPerUsd = null;
    }
  }
  for (const asset of list) {
    const key = watchlistKey(asset);
    if (asset.coinGeckoId) {
      out.set(key, coinPrices.get(asset.coinGeckoId) ?? null);
      continue;
    }
    if (asset.contractAddress) {
      try {
        const quote = await getBaseTokenPriceGbp(asset.contractAddress, gbpPerUsd);
        out.set(key, quote ? quote.priceGbp : null);
      } catch {
        out.set(key, null);
      }
      continue;
    }
    out.set(key, null);
  }
  return out;
}
