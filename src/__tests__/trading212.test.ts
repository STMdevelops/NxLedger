import {
  dividendToTransaction,
  fetchTrading212,
  orderToTransaction,
  parseDividends,
  parseOrders,
  parsePositions,
} from '../trading212';

describe('parsePositions', () => {
  it('keeps well-formed positions and drops malformed ones', () => {
    const positions = parsePositions([
      { ticker: 'AAPL_US_EQ', quantity: 10, averagePrice: 150, currentPrice: 180, ppl: 300, fxPpl: 0, initialFillDate: '2024-01-01' },
      { ticker: 'TSLA_US_EQ' },
      null,
    ]);
    expect(positions).toHaveLength(1);
    expect(positions[0].ticker).toBe('AAPL_US_EQ');
  });

  it('returns an empty array for a non-array response', () => {
    expect(parsePositions({})).toEqual([]);
  });
});

describe('parseOrders / parseDividends', () => {
  it('drops orders missing ticker or execution date', () => {
    const orders = parseOrders([
      { id: 1, ticker: 'AAPL_US_EQ', quantity: 5, filledQuantity: 5, filledValue: 900, dateCreated: '2024-01-01', dateExecuted: '2024-01-02', type: 'BUY' },
      { id: 2, quantity: 5 },
    ]);
    expect(orders).toHaveLength(1);
  });

  it('drops dividends missing amount', () => {
    const dividends = parseDividends([
      { ticker: 'AAPL_US_EQ', amount: 12.5, amountInEuro: 11, paidOn: '2024-02-01' },
      { ticker: 'MSFT_US_EQ', paidOn: '2024-02-01' },
    ]);
    expect(dividends).toHaveLength(1);
  });
});

describe('orderToTransaction / dividendToTransaction', () => {
  it('maps a buy order to a buy transaction', () => {
    const tx = orderToTransaction({
      id: 42, ticker: 'AAPL_US_EQ', quantity: 5, filledQuantity: 5, filledValue: 900,
      dateCreated: '2024-01-01', dateExecuted: '2024-01-02', type: 'BUY',
    });
    expect(tx.kind).toBe('buy');
    expect(tx.valueGbp).toBe(900);
    expect(tx.source).toBe('trading212');
  });

  it('maps a dividend to a dividend transaction', () => {
    const tx = dividendToTransaction({
      ticker: 'AAPL_US_EQ', amount: 12.5, amountInEuro: 11, paidOn: '2024-02-01',
    });
    expect(tx.kind).toBe('dividend');
    expect(tx.valueGbp).toBe(12.5);
  });
});

describe('fetchTrading212', () => {
  afterEach(() => jest.restoreAllMocks());

  const credentials = { apiKey: 'key', apiSecret: 'secret', environment: 'live' as const };

  it('builds holdings, cash and transactions from the API', async () => {
    const mock = jest.fn();
    mock
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ free: 250, total: 250 }) } as Response)
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => [{ ticker: 'AAPL_US_EQ', quantity: 10, averagePrice: 150, currentPrice: 180, ppl: 300, fxPpl: 0, initialFillDate: '2024-01-01' }] } as Response)
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => [{ id: 1, ticker: 'AAPL_US_EQ', quantity: 10, filledQuantity: 10, filledValue: 1500, dateCreated: '2024-01-01', dateExecuted: '2024-01-02', type: 'BUY' }] } as Response)
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => [{ ticker: 'AAPL_US_EQ', amount: 5, amountInEuro: 4.5, paidOn: '2024-03-01' }] } as Response);
    global.fetch = mock;
    const snapshot = await fetchTrading212(credentials);
    expect(snapshot.error).toBeNull();
    expect(snapshot.cashGbp).toBe(250);
    expect(snapshot.holdings).toHaveLength(1);
    expect(snapshot.holdings[0].valueGbp).toBe(1800);
    expect(snapshot.holdings[0].costGbp).toBe(1500);
    expect(snapshot.totalGbp).toBe(2050);
    expect(snapshot.transactions).toHaveLength(2);
    expect(snapshot.transactions[0].kind).toBe('dividend');
  });

  it('sends Basic auth with the key and secret', async () => {
    const mock = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) } as Response);
    global.fetch = mock;
    await fetchTrading212(credentials);
    const auth = (mock.mock.calls[0][1] as { headers: Record<string, string> }).headers.Authorization;
    expect(auth).toBe(`Basic ${Buffer.from('key:secret').toString('base64')}`);
    expect(mock.mock.calls[0][0] as string).toContain('live.trading212.com');
  });

  it('returns an error snapshot when credentials are missing, without fetching', async () => {
    const spy = jest.fn();
    global.fetch = spy;
    const snapshot = await fetchTrading212({ apiKey: '', apiSecret: '', environment: 'live' });
    expect(snapshot.error).toMatch('not set');
    expect(spy).not.toHaveBeenCalled();
  });

  it('returns an error snapshot on an HTTP failure', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 401, json: async () => ({}) } as Response);
    const snapshot = await fetchTrading212(credentials);
    expect(snapshot.error).toMatch('HTTP 401');
    expect(snapshot.totalGbp).toBeNull();
  });
});
