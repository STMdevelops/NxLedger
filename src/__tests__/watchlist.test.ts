import {
  buildWatchlist,
  fetchWatchlistPrices,
  mergeWatchlist,
  removalKeys,
  watchlistKey,
} from '../watchlist';
import type { WatchedAsset } from '../watchlist';
import type { SourceSnapshot } from '../types';

const RIO_CONTRACT = '0x5e64c9049455b3bb6e9fbdc33565fa313bae9b53';
const TEST_TOKEN = '0x3333333333333333333333333333333333333333';

function snapshot(
  source: 'trading212' | 'revolutx' | 'base',
  holdings: SourceSnapshot['holdings'],
  transactions: SourceSnapshot['transactions'],
): SourceSnapshot {
  return {
    source,
    totalGbp: null,
    cashGbp: null,
    holdings,
    transactions,
    error: null,
    fetchedAt: '2026-12-01T00:00:00.000Z',
  };
}

describe('buildWatchlist', () => {
  it('collects holdings and transactions, deduping a symbol across sources', () => {
    const list = buildWatchlist([
      snapshot(
        'revolutx',
        [
          { source: 'revolutx', symbol: 'BTC', name: 'BTC', quantity: 0.5, priceGbp: 45000, valueGbp: 22500, costGbp: null },
          { source: 'revolutx', symbol: 'AAVE', name: 'AAVE', quantity: 2, priceGbp: 75, valueGbp: 150, costGbp: null },
        ],
        [
          { source: 'revolutx', id: 'order-1', date: '2026-01-01T00:00:00.000Z', kind: 'buy', symbol: 'BTC/USD', quantity: 0.1, valueGbp: null, feeGbp: null, detail: 'Bought 0.1 BTC/USD' },
        ],
      ),
      snapshot(
        'base',
        [
          { source: 'base', symbol: 'ETH', name: 'Ethereum', quantity: 1, priceGbp: 1000, valueGbp: 1000, costGbp: null },
        ],
        [],
      ),
    ]);
    expect(list.map((a) => a.symbol)).toEqual(['AAVE', 'BTC', 'ETH']);
    const btc = list.find((a) => a.symbol === 'BTC');
    expect(btc?.sources).toEqual(['revolutx']);
    expect(btc?.coinGeckoId).toBe('bitcoin');
    expect(list.find((a) => a.symbol === 'AAVE')?.coinGeckoId).toBe('aave');
  });

  it('adds assets seen only in transactions, normalising pair symbols', () => {
    const list = buildWatchlist([
      snapshot('revolutx', [], [
        { source: 'revolutx', id: 'o1', date: '2026-01-01T00:00:00.000Z', kind: 'sell', symbol: 'SOL/USD', quantity: 5, valueGbp: null, feeGbp: null, detail: 'Sold 5 SOL/USD' },
      ]),
    ]);
    expect(list).toHaveLength(1);
    expect(list[0].symbol).toBe('SOL');
    expect(list[0].coinGeckoId).toBe('solana');
  });

  it('keys Base tokens by contract and resolves RIO to CoinGecko', () => {
    const list = buildWatchlist([
      snapshot(
        'base',
        [
          { source: 'base', symbol: 'RIO', name: 'Realio Network Token', quantity: 100, priceGbp: 0.025, valueGbp: 2.5, costGbp: null, contractAddress: RIO_CONTRACT.toLowerCase() },
        ],
        [
          { source: 'base', id: '0xabc', date: '2026-01-01T00:00:00.000Z', kind: 'transfer-in', symbol: 'RIO', quantity: 100, valueGbp: null, feeGbp: null, detail: 'Received RIO' },
        ],
      ),
    ]);
    expect(list).toHaveLength(1);
    expect(list[0].symbol).toBe('RIO');
    expect(list[0].contractAddress).toBe(RIO_CONTRACT.toLowerCase());
    expect(list[0].coinGeckoId).toBe('realio-network');
    expect(watchlistKey(list[0])).toBe(`contract:${RIO_CONTRACT.toLowerCase()}`);
  });

  it('merges sources when the same token appears in holdings and transactions', () => {
    const list = buildWatchlist([
      snapshot(
        'base',
        [
          { source: 'base', symbol: 'TEST', name: 'Test', quantity: 5, priceGbp: 2, valueGbp: 10, costGbp: null, contractAddress: TEST_TOKEN.toLowerCase() },
        ],
        [
          { source: 'base', id: '0xt1', date: '2026-01-01T00:00:00.000Z', kind: 'transfer-in', symbol: 'TEST', quantity: 5, valueGbp: null, feeGbp: null, detail: 'Received TEST' },
        ],
      ),
    ]);
    expect(list).toHaveLength(1);
    expect(list[0].sources).toEqual(['base']);
  });
});

describe('mergeWatchlist', () => {
  const stored: WatchedAsset[] = [
    { symbol: 'BTC', name: 'BTC', sources: ['revolutx'], coinGeckoId: 'bitcoin' },
  ];

  it('unions newly seen assets into the stored list', () => {
    const merged = mergeWatchlist(stored, [
      { symbol: 'BTC', name: 'BTC', sources: ['base'], coinGeckoId: 'bitcoin' },
      { symbol: 'ETH', name: 'Ethereum', sources: ['base'] },
    ], []);
    expect(merged).toHaveLength(2);
    expect(merged.find((a) => a.symbol === 'BTC')?.sources).toEqual(['base', 'revolutx']);
  });

  it('never re-adds a removed asset', () => {
    const merged = mergeWatchlist(stored, [
      { symbol: 'BTC', name: 'BTC', sources: ['revolutx'], coinGeckoId: 'bitcoin' },
    ], ['symbol:BTC']);
    expect(merged).toHaveLength(0);
  });

  it('never re-adds a removed contract token seen only in transactions', () => {
    const rio: WatchedAsset = {
      symbol: 'RIO',
      name: 'Realio Network Token',
      sources: ['base'],
      contractAddress: RIO_CONTRACT.toLowerCase(),
      coinGeckoId: 'realio-network',
    };
    const removed = removalKeys(rio);
    expect(removed).toContain(`contract:${RIO_CONTRACT.toLowerCase()}`);
    expect(removed).toContain('symbol:RIO');
    // The token has left holdings, so the next refresh only sees it in a
    // transfer, which carries no contract address.
    const merged = mergeWatchlist([], [
      { symbol: 'RIO', name: 'RIO', sources: ['base'] },
    ], removed);
    expect(merged).toHaveLength(0);
  });
});

describe('fetchWatchlistPrices', () => {
  afterEach(() => jest.restoreAllMocks());

  it('prices CoinGecko majors, Dexscreener tokens and returns null when unknown', async () => {
    const mock = jest.fn();
    mock
      .mockResolvedValueOnce({
        ok: true, status: 200,
        json: async () => ({
          bitcoin: { gbp: 45000 },
          aave: { gbp: 75 },
          'realio-network': { gbp: 0.025 },
        }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true, status: 200,
        json: async () => ({ tether: { gbp: 0.8 } }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true, status: 200,
        json: async () => ({
          pairs: [
            { baseToken: { address: TEST_TOKEN, symbol: 'TEST', name: 'Test' }, priceUsd: '2', liquidity: { usd: 5000 } },
          ],
        }),
      } as Response);
    global.fetch = mock;
    const prices = await fetchWatchlistPrices([
      { symbol: 'BTC', name: 'BTC', sources: ['revolutx'], coinGeckoId: 'bitcoin' },
      { symbol: 'AAVE', name: 'AAVE', sources: ['revolutx'], coinGeckoId: 'aave' },
      { symbol: 'RIO', name: 'Realio Network Token', sources: ['base'], contractAddress: RIO_CONTRACT.toLowerCase(), coinGeckoId: 'realio-network' },
      { symbol: 'TEST', name: 'Test', sources: ['base'], contractAddress: TEST_TOKEN.toLowerCase() },
      { symbol: 'XYZ', name: 'XYZ', sources: ['trading212'] },
    ]);
    expect(prices.get('symbol:BTC')).toBe(45000);
    expect(prices.get('symbol:AAVE')).toBe(75);
    expect(prices.get(`contract:${RIO_CONTRACT.toLowerCase()}`)).toBe(0.025);
    expect(prices.get(`contract:${TEST_TOKEN.toLowerCase()}`)).toBeCloseTo(1.6);
    expect(prices.get('symbol:XYZ')).toBeNull();
  });
});
