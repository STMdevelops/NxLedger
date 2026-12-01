/**
 * Base chain reads via the Etherscan API v2 (chain 8453).
 *
 * Verified 30 November 2026: the v2 endpoint without an API key answers
 * "Free API access is not supported for this chain", and the legacy
 * api.basescan.org v1 endpoint answers that it is deprecated. A free
 * Etherscan API key therefore has to be supplied by the user in Settings;
 * without one every Base request fails gracefully and the app reports it
 * instead of showing stale or invented data.
 *
 * Read endpoints only. No key is ever sent anywhere except to Etherscan.
 */

import type { Holding, SourceSnapshot, Transaction } from './types';
import { getBaseTokenPriceGbp, getCoinGeckoPricesGbp, getGbpPerUsd } from './prices';

const ETHERSCAN_V2 = 'https://api.etherscan.io/v2/api';
const BASE_CHAIN_ID = 8453;
const WETH_ADDRESS = '0x4200000000000000000000000000000000000006';
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

/**
 * Tokens Dexscreener cannot price because it lists no pairs for them,
 * keyed by lowercase contract address, valued via CoinGecko instead.
 * Realio Network $RIO on Base (0x5e64c9049455b3bB6E9fbDC33565fa313BAe9B53,
 * CoinGecko id 'realio-network') returned 0 pairs from Dexscreener on
 * 1 December 2026, so it is priced here rather than shown as unknown.
 */
export const KNOWN_TOKEN_COINGECKO: Record<string, string> = {
  '0x5e64c9049455b3bb6e9fbdc33565fa313bae9b53': 'realio-network',
};

export function isValidAddress(address: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(address.trim());
}

interface EtherscanResponse {
  status: string;
  message: string;
  result: unknown;
}

async function etherscan(
  params: Record<string, string>,
  apiKey: string,
): Promise<unknown> {
  const query = new URLSearchParams({ chainid: String(BASE_CHAIN_ID), ...params });
  if (apiKey) query.set('apikey', apiKey);
  const res = await fetch(`${ETHERSCAN_V2}?${query.toString()}`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`Basescan request failed with HTTP ${res.status}`);
  const data = (await res.json()) as EtherscanResponse;
  if (data.status !== '1') {
    if (typeof data.result === 'string' && data.result === 'No transactions found') {
      return [];
    }
    throw new Error(
      typeof data.result === 'string' && data.result
        ? `Basescan: ${data.result}`
        : 'Basescan returned an error',
    );
  }
  return data.result;
}

interface TokenTransfer {
  hash: string;
  timeStamp: string;
  from: string;
  to: string;
  contractAddress: string;
  tokenName: string;
  tokenSymbol: string;
  tokenDecimal: string;
  value: string;
  gasUsed?: string;
  gasPrice?: string;
}

interface NativeTx {
  hash: string;
  timeStamp: string;
  from: string;
  to: string;
  value: string;
  gasUsed: string;
  gasPrice: string;
  isError: string;
}

function parseDecimal(raw: string, decimals: number): number {
  const value = Number(raw);
  if (!Number.isFinite(value)) return 0;
  return value / 10 ** decimals;
}

export function parseTokenTransfers(raw: unknown): TokenTransfer[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is TokenTransfer =>
      typeof item === 'object' &&
      item !== null &&
      typeof (item as TokenTransfer).contractAddress === 'string' &&
      typeof (item as TokenTransfer).value === 'string',
  );
}

export function parseNativeTxs(raw: unknown): NativeTx[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is NativeTx =>
      typeof item === 'object' &&
      item !== null &&
      typeof (item as NativeTx).hash === 'string' &&
      typeof (item as NativeTx).value === 'string',
  );
}

/**
 * Net token balance for one wallet from its transfer history: tokens received
 * minus tokens sent. A token only appears here if the wallet has transferred
 * it at least once, which is the correct behaviour for a low-cap wallet
 * where holdings arrive through swaps and transfers.
 */
export function netBalancesFromTransfers(
  wallet: string,
  transfers: TokenTransfer[],
): Map<string, { symbol: string; name: string; decimals: number; quantity: number }> {
  const out = new Map<
    string,
    { symbol: string; name: string; decimals: number; quantity: number }
  >();
  const lower = wallet.toLowerCase();
  for (const tx of transfers) {
    const decimals = Number(tx.tokenDecimal);
    if (!Number.isFinite(decimals)) continue;
    const amount = parseDecimal(tx.value, decimals);
    const key = tx.contractAddress.toLowerCase();
    const entry = out.get(key) ?? {
      symbol: tx.tokenSymbol,
      name: tx.tokenName,
      decimals,
      quantity: 0,
    };
    if (tx.to.toLowerCase() === lower) entry.quantity += amount;
    if (tx.from.toLowerCase() === lower) entry.quantity -= amount;
    out.set(key, entry);
  }
  for (const [key, entry] of out) {
    if (entry.quantity <= 0) out.delete(key);
  }
  return out;
}

/** Gas fee in ETH for one native transaction. */
export function gasFeeEth(tx: NativeTx): number {
  const gasUsed = Number(tx.gasUsed);
  const gasPrice = Number(tx.gasPrice);
  if (!Number.isFinite(gasUsed) || !Number.isFinite(gasPrice)) return 0;
  return (gasUsed * gasPrice) / 1e18;
}

export interface BaseFetchOptions {
  apiKey: string;
  wallets: string[];
}

/** Fetch one wallet: ETH balance, token holdings and transfers with gas. */
export async function fetchBaseWallet(
  wallet: string,
  apiKey: string,
): Promise<SourceSnapshot> {
  const fetchedAt = new Date().toISOString();
  try {
    if (!isValidAddress(wallet)) {
      throw new Error(`"${wallet}" is not a valid Base wallet address`);
    }
    const [ethBalanceRaw, transfersRaw, txsRaw] = await Promise.all([
      etherscan({ module: 'account', action: 'balance', address: wallet, tag: 'latest' }, apiKey),
      etherscan(
        { module: 'account', action: 'tokentx', address: wallet, sort: 'desc', page: '1', offset: '100' },
        apiKey,
      ),
      etherscan(
        { module: 'account', action: 'txlist', address: wallet, sort: 'desc', page: '1', offset: '100' },
        apiKey,
      ),
    ]);
    const ethBalance = parseDecimal(String(ethBalanceRaw), 18);
    const transfers = parseTokenTransfers(transfersRaw);
    const txs = parseNativeTxs(txsRaw);

    const prices = await getCoinGeckoPricesGbp(['ethereum']);
    const ethGbp = prices.get('ethereum') ?? null;
    const gbpPerUsd = await getGbpPerUsd();

    const holdings: Holding[] = [];
    if (ethBalance > 0) {
      holdings.push({
        source: 'base',
        symbol: 'ETH',
        name: 'Ethereum',
        quantity: ethBalance,
        priceGbp: ethGbp,
        valueGbp: ethGbp === null ? null : ethBalance * ethGbp,
        costGbp: null,
      });
    }
    const tokenBalances = netBalancesFromTransfers(wallet, transfers);
    for (const [contract, entry] of tokenBalances) {
      let priceGbp: number | null = null;
      let symbol = entry.symbol;
      let name = entry.name;
      if (contract === WETH_ADDRESS.toLowerCase()) {
        priceGbp = ethGbp;
        symbol = 'WETH';
      } else {
        const quote = await getBaseTokenPriceGbp(contract, gbpPerUsd);
        if (quote) {
          priceGbp = quote.priceGbp;
        } else {
          // Dexscreener has no pair for this token: fall back to CoinGecko
          // for tokens known by contract address (e.g. $RIO).
          const knownId = KNOWN_TOKEN_COINGECKO[contract];
          if (knownId) {
            const known = await getCoinGeckoPricesGbp([knownId]);
            const p = known.get(knownId);
            if (typeof p === 'number') priceGbp = p;
          }
        }
      }
      holdings.push({
        source: 'base',
        symbol,
        name,
        quantity: entry.quantity,
        priceGbp,
        valueGbp: priceGbp === null ? null : entry.quantity * priceGbp,
        costGbp: null,
        contractAddress: contract,
      });
    }

    const transactions: Transaction[] = [];
    const lower = wallet.toLowerCase();
    for (const tx of txs) {
      const isOut = tx.from.toLowerCase() === lower;
      const valueEth = parseDecimal(tx.value, 18);
      const feeEth = gasFeeEth(tx);
      transactions.push({
        source: 'base',
        id: tx.hash,
        date: new Date(Number(tx.timeStamp) * 1000).toISOString(),
        kind: isOut ? 'transfer-out' : 'transfer-in',
        symbol: 'ETH',
        quantity: valueEth,
        valueGbp: ethGbp === null ? null : valueEth * ethGbp,
        feeGbp: ethGbp === null ? null : feeEth * ethGbp,
        detail: isOut ? 'Sent ETH' : 'Received ETH',
      });
    }
    for (const tx of transfers) {
      const isOut = tx.from.toLowerCase() === lower;
      const decimals = Number(tx.tokenDecimal);
      const amount = Number.isFinite(decimals) ? parseDecimal(tx.value, decimals) : 0;
      transactions.push({
        source: 'base',
        id: `${tx.hash}:${tx.contractAddress}`,
        date: new Date(Number(tx.timeStamp) * 1000).toISOString(),
        kind: isOut ? 'transfer-out' : 'transfer-in',
        symbol: tx.tokenSymbol,
        quantity: amount,
        valueGbp: null,
        feeGbp: null,
        detail: isOut
          ? `Sent ${tx.tokenSymbol} to ${tx.to.slice(0, 10)}…`
          : `Received ${tx.tokenSymbol} from ${tx.from.slice(0, 10)}…`,
      });
    }
    transactions.sort((a, b) => (a.date < b.date ? 1 : -1));

    const totalGbp = holdings.reduce<number | null>((sum, h) => {
      if (h.valueGbp === null) return sum;
      return (sum ?? 0) + h.valueGbp;
    }, null);
    return {
      source: 'base',
      totalGbp,
      cashGbp: null,
      holdings,
      transactions,
      error: null,
      fetchedAt,
    };
  } catch (error) {
    return {
      source: 'base',
      totalGbp: null,
      cashGbp: null,
      holdings: [],
      transactions: [],
      error: error instanceof Error ? error.message : 'Base refresh failed',
      fetchedAt,
    };
  }
}

export { ZERO_ADDRESS };
