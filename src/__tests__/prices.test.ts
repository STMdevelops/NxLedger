import { getCoinGeckoPricesGbp, getDexscreenerPriceUsd, getGbpPerUsd } from '../prices';

function mockFetch(body: unknown, ok = true, status = 200): void {
  global.fetch = jest.fn().mockResolvedValue({
    ok,
    status,
    json: async () => body,
  } as Response);
}

describe('getCoinGeckoPricesGbp', () => {
  afterEach(() => jest.restoreAllMocks());

  it('parses GBP prices keyed by CoinGecko id', async () => {
    mockFetch({ bitcoin: { gbp: 45252 }, ethereum: { gbp: 1268.21 } });
    const prices = await getCoinGeckoPricesGbp(['bitcoin', 'ethereum']);
    expect(prices.get('bitcoin')).toBe(45252);
    expect(prices.get('ethereum')).toBe(1268.21);
  });

  it('skips ids missing from the response', async () => {
    mockFetch({ bitcoin: { gbp: 45252 } });
    const prices = await getCoinGeckoPricesGbp(['bitcoin', 'nosuchcoin']);
    expect(prices.has('bitcoin')).toBe(true);
    expect(prices.has('nosuchcoin')).toBe(false);
  });

  it('returns an empty map for an empty id list without fetching', async () => {
    const spy = jest.fn();
    global.fetch = spy;
    const prices = await getCoinGeckoPricesGbp([]);
    expect(prices.size).toBe(0);
    expect(spy).not.toHaveBeenCalled();
  });

  it('throws on a failed response', async () => {
    mockFetch({}, false, 429);
    await expect(getCoinGeckoPricesGbp(['bitcoin'])).rejects.toThrow('HTTP 429');
  });
});

describe('getDexscreenerPriceUsd', () => {
  afterEach(() => jest.restoreAllMocks());

  const token = '0x4200000000000000000000000000000000000006';

  it('picks the most liquid pair for the token', async () => {
    mockFetch({
      pairs: [
        { baseToken: { address: token, symbol: 'WETH' }, priceUsd: '1500', liquidity: { usd: 100 } },
        { baseToken: { address: token, symbol: 'WETH' }, priceUsd: '1501', liquidity: { usd: 9000 } },
        { baseToken: { address: '0x0000000000000000000000000000000000000001', symbol: 'OTHER' }, priceUsd: '1', liquidity: { usd: 99999 } },
      ],
    });
    const quote = await getDexscreenerPriceUsd(token);
    expect(quote?.priceUsd).toBe(1501);
    expect(quote?.symbol).toBe('WETH');
  });

  it('returns null when there are no pairs', async () => {
    mockFetch({ pairs: [] });
    await expect(getDexscreenerPriceUsd(token)).resolves.toBeNull();
  });

  it('returns null when the token address does not match any pair', async () => {
    mockFetch({
      pairs: [{ baseToken: { address: '0x0000000000000000000000000000000000000001' }, priceUsd: '1' }],
    });
    await expect(getDexscreenerPriceUsd(token)).resolves.toBeNull();
  });
});

describe('getGbpPerUsd', () => {
  afterEach(() => jest.restoreAllMocks());

  it('derives GBP per USD from the USDT price', async () => {
    mockFetch({ tether: { gbp: 0.74 } });
    await expect(getGbpPerUsd()).resolves.toBe(0.74);
  });

  it('returns null when the price lookup fails', async () => {
    mockFetch({}, false, 500);
    await expect(getGbpPerUsd()).resolves.toBeNull();
  });
});
