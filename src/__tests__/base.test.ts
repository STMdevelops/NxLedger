import {
  fetchBaseWallet,
  gasFeeEth,
  isValidAddress,
  netBalancesFromTransfers,
  parseNativeTxs,
  parseTokenTransfers,
} from '../base';

const WALLET = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';
const TOKEN = '0x3333333333333333333333333333333333333333';

describe('isValidAddress', () => {
  it('accepts a 40-hex-char 0x address', () => {
    expect(isValidAddress(WALLET)).toBe(true);
  });

  it('rejects short, missing-prefix and non-hex addresses', () => {
    expect(isValidAddress('0x1234')).toBe(false);
    expect(isValidAddress('1111111111111111111111111111111111111111')).toBe(false);
    expect(isValidAddress('0xZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ')).toBe(false);
  });
});

describe('parseTokenTransfers / parseNativeTxs', () => {
  it('drops malformed entries and non-arrays', () => {
    expect(parseTokenTransfers([{ value: '1' }, null, 'x'])).toEqual([]);
    expect(parseTokenTransfers({})).toEqual([]);
    expect(parseNativeTxs([{ hash: '0xabc', value: '1' }, { value: '2' }])).toHaveLength(1);
  });
});

describe('netBalancesFromTransfers', () => {
  it('nets received minus sent per token and drops zero balances', () => {
    const transfers = parseTokenTransfers([
      { hash: 'a', timeStamp: '1', from: OTHER, to: WALLET, contractAddress: TOKEN, tokenName: 'Test', tokenSymbol: 'TEST', tokenDecimal: '18', value: '3000000000000000000' },
      { hash: 'b', timeStamp: '2', from: WALLET, to: OTHER, contractAddress: TOKEN, tokenName: 'Test', tokenSymbol: 'TEST', tokenDecimal: '18', value: '1000000000000000000' },
      { hash: 'c', timeStamp: '3', from: OTHER, to: WALLET, contractAddress: TOKEN, tokenName: 'Test', tokenSymbol: 'TEST', tokenDecimal: '6', value: '5000000' },
    ]);
    const balances = netBalancesFromTransfers(WALLET, transfers);
    // 3 received, 1 sent, then 5 received (6-decimal entry): 3 - 1 + 5 = 7.
    expect(balances.get(TOKEN.toLowerCase())?.quantity).toBeCloseTo(7);
  });

  it('returns an empty map when nothing was received', () => {
    const transfers = parseTokenTransfers([
      { hash: 'a', timeStamp: '1', from: WALLET, to: OTHER, contractAddress: TOKEN, tokenName: 'T', tokenSymbol: 'T', tokenDecimal: '18', value: '1000000000000000000' },
    ]);
    expect(netBalancesFromTransfers(WALLET, transfers).size).toBe(0);
  });
});

describe('gasFeeEth', () => {
  it('computes gas used times gas price in ETH', () => {
    expect(gasFeeEth({ hash: 'x', timeStamp: '1', from: WALLET, to: OTHER, value: '0', gasUsed: '21000', gasPrice: '1000000000', isError: '0' })).toBeCloseTo(0.000021);
  });

  it('returns 0 for malformed gas fields', () => {
    expect(gasFeeEth({ hash: 'x', timeStamp: '1', from: WALLET, to: OTHER, value: '0', gasUsed: 'abc', gasPrice: '1', isError: '0' })).toBe(0);
  });
});

describe('fetchBaseWallet', () => {
  afterEach(() => jest.restoreAllMocks());

  function mockFetchSequence(responses: unknown[]): void {
    const mock = jest.fn();
    responses.forEach((body) => {
      mock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => body } as Response);
    });
    global.fetch = mock;
  }

  it('builds holdings and transactions from Basescan data, with gas fees', async () => {
    mockFetchSequence([
      { status: '1', message: 'OK', result: '2000000000000000000' },
      {
        status: '1',
        message: 'OK',
        result: [
          { hash: '0xt1', timeStamp: '1700000000', from: OTHER, to: WALLET, contractAddress: TOKEN, tokenName: 'Test', tokenSymbol: 'TEST', tokenDecimal: '18', value: '5000000000000000000' },
        ],
      },
      {
        status: '1',
        message: 'OK',
        result: [
          { hash: '0xn1', timeStamp: '1700000100', from: WALLET, to: OTHER, value: '100000000000000000', gasUsed: '21000', gasPrice: '1000000000', isError: '0' },
        ],
      },
      { ethereum: { gbp: 1000 } },
      { tether: { gbp: 0.8 } },
      { pairs: [{ baseToken: { address: TOKEN, symbol: 'TEST', name: 'Test' }, priceUsd: '2', liquidity: { usd: 5000 } }] },
    ]);
    const snapshot = await fetchBaseWallet(WALLET, 'testkey');
    expect(snapshot.error).toBeNull();
    const eth = snapshot.holdings.find((h) => h.symbol === 'ETH');
    expect(eth?.quantity).toBe(2);
    expect(eth?.valueGbp).toBe(2000);
    const test = snapshot.holdings.find((h) => h.symbol === 'TEST');
    expect(test?.quantity).toBe(5);
    expect(test?.valueGbp).toBeCloseTo(8);
    expect(test?.costGbp).toBeNull();
    const nativeTx = snapshot.transactions.find((t) => t.id === '0xn1');
    expect(nativeTx?.feeGbp).toBeCloseTo(0.021);
    expect(nativeTx?.kind).toBe('transfer-out');
    expect(snapshot.totalGbp).toBeCloseTo(2008);
  });

  it('prices $RIO via the CoinGecko fallback when Dexscreener has no pairs', async () => {
    const RIO = '0x5e64c9049455b3bB6E9fbDC33565fa313BAe9B53';
    mockFetchSequence([
      { status: '1', message: 'OK', result: '0' },
      {
        status: '1',
        message: 'OK',
        result: [
          { hash: '0xr1', timeStamp: '1700000000', from: OTHER, to: WALLET, contractAddress: RIO, tokenName: 'Realio Network Token', tokenSymbol: 'RIO', tokenDecimal: '18', value: '100000000000000000000' },
        ],
      },
      { status: '1', message: 'OK', result: [] },
      { ethereum: { gbp: 1000 } },
      { tether: { gbp: 0.8 } },
      { pairs: [] },
      { 'realio-network': { gbp: 0.025 } },
    ]);
    const snapshot = await fetchBaseWallet(WALLET, 'testkey');
    expect(snapshot.error).toBeNull();
    const rio = snapshot.holdings.find((h) => h.symbol === 'RIO');
    expect(rio?.quantity).toBe(100);
    expect(rio?.priceGbp).toBeCloseTo(0.025);
    expect(rio?.valueGbp).toBeCloseTo(2.5);
    expect(snapshot.totalGbp).toBeCloseTo(2.5);
  });

  it('leaves an unknown token unpriced when Dexscreener has no pairs', async () => {
    mockFetchSequence([
      { status: '1', message: 'OK', result: '0' },
      {
        status: '1',
        message: 'OK',
        result: [
          { hash: '0xu1', timeStamp: '1700000000', from: OTHER, to: WALLET, contractAddress: TOKEN, tokenName: 'Unknown', tokenSymbol: 'UNK', tokenDecimal: '18', value: '1000000000000000000' },
        ],
      },
      { status: '1', message: 'OK', result: [] },
      { ethereum: { gbp: 1000 } },
      { tether: { gbp: 0.8 } },
      { pairs: [] },
    ]);
    const snapshot = await fetchBaseWallet(WALLET, 'testkey');
    expect(snapshot.error).toBeNull();
    const unk = snapshot.holdings.find((h) => h.symbol === 'UNK');
    expect(unk?.priceGbp).toBeNull();
    expect(unk?.valueGbp).toBeNull();
    expect(snapshot.totalGbp).toBeNull();
  });

  it('returns an error snapshot for an invalid address without fetching', async () => {
    const spy = jest.fn();
    global.fetch = spy;
    const snapshot = await fetchBaseWallet('not-an-address', '');
    expect(snapshot.error).toMatch('not a valid Base wallet address');
    expect(snapshot.holdings).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });

  it('returns an error snapshot when Basescan rejects the request', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        status: '0',
        message: 'NOTOK',
        result: 'Free API access is not supported for this chain.',
      }),
    } as Response);
    const snapshot = await fetchBaseWallet(WALLET, '');
    expect(snapshot.error).toMatch('Free API access is not supported');
    expect(snapshot.totalGbp).toBeNull();
  });
});
