import { ed25519 } from '@noble/curves/ed25519';
import {
  buildAuthHeaders,
  coinGeckoIdFor,
  fetchHistoricalOrders,
  fetchRevolutX,
  orderToTransaction,
  parseBalances,
  parseOrders,
  parsePrivateKey,
} from '../revolutx';

// Fixed 32-byte test private key (hex). Never a real key.
const TEST_PRIVATE_HEX = '0707070707070707070707070707070707070707070707070707070707070707';
const CREDENTIALS = { apiKey: 'test-key', privateKey: TEST_PRIVATE_HEX };

describe('parsePrivateKey', () => {
  it('accepts a 64-char hex key', () => {
    const bytes = parsePrivateKey(TEST_PRIVATE_HEX);
    expect(bytes.length).toBe(32);
    expect(bytes[0]).toBe(7);
  });

  it('accepts a base64 key', () => {
    const base64 = Buffer.from(TEST_PRIVATE_HEX, 'hex').toString('base64');
    const bytes = parsePrivateKey(base64);
    expect(bytes.length).toBe(32);
  });

  it('accepts a PEM block', () => {
    const base64 = Buffer.from(TEST_PRIVATE_HEX, 'hex').toString('base64');
    const pem = `-----BEGIN PRIVATE KEY-----\n${base64}\n-----END PRIVATE KEY-----`;
    const bytes = parsePrivateKey(pem);
    expect(bytes.length).toBe(32);
    expect(bytes[0]).toBe(7);
  });

  it('rejects keys that are not 32 bytes', () => {
    expect(() => parsePrivateKey('abcd')).toThrow('32 bytes');
    expect(() => parsePrivateKey('zz'.repeat(32))).toThrow();
  });
});

describe('buildAuthHeaders', () => {
  it('produces a base64 signature that verifies for the /api-prefixed message', () => {
    const timestamp = '1700000000000';
    const headers = buildAuthHeaders(
      'GET',
      '/api/1.0/balances',
      '',
      '',
      CREDENTIALS,
      timestamp,
    );
    expect(headers['X-Revx-API-Key']).toBe('test-key');
    expect(headers['X-Revx-Timestamp']).toBe(timestamp);
    // 64-byte Ed25519 signature, base64-encoded: 88 chars, not hex.
    expect(headers['X-Revx-Signature']).toMatch(/^[A-Za-z0-9+/]{86}==$/);
    const privateKey = parsePrivateKey(TEST_PRIVATE_HEX);
    const publicKey = ed25519.getPublicKey(privateKey);
    const message = new TextEncoder().encode(`${timestamp}GET/api/1.0/balances`);
    const signature = new Uint8Array(
      Buffer.from(headers['X-Revx-Signature'], 'base64'),
    );
    expect(ed25519.verify(signature, message, publicKey)).toBe(true);
  });

  it('signs a different message for a different path', () => {
    const timestamp = '1700000000000';
    const a = buildAuthHeaders('GET', '/api/1.0/balances', '', '', CREDENTIALS, timestamp);
    const b = buildAuthHeaders(
      'GET',
      '/api/1.0/orders/historical',
      'limit=100',
      '',
      CREDENTIALS,
      timestamp,
    );
    expect(a['X-Revx-Signature']).not.toBe(b['X-Revx-Signature']);
  });
});

describe('parseBalances', () => {
  it('parses string totals from a bare array', () => {
    const balances = parseBalances([
      { currency: 'BTC', available: '0.50000000', reserved: '0.10000000', total: '0.60000000' },
      { currency: 'ETH', available: '10.00000000', reserved: '0.00000000', total: '10.00000000' },
      { currency: 'USD', available: '5400.50', reserved: '100.00', total: '5500.50' },
    ]);
    expect(balances).toHaveLength(3);
    expect(balances[0]).toEqual({
      currency: 'BTC',
      available: 0.5,
      reserved: 0.1,
      total: 0.6,
    });
  });

  it('accepts a data envelope and drops entries with unparseable totals', () => {
    const balances = parseBalances({
      data: [
        { currency: 'BTC', available: '0.5', reserved: '0', total: '0.5' },
        { currency: 'ETH', available: '1', reserved: '0', total: 'not-a-number' },
        { currency: 'XRP' },
        { available: '1', total: '1' },
      ],
    });
    expect(balances).toHaveLength(1);
    expect(balances[0].currency).toBe('BTC');
  });

  it('returns an empty list for non-arrays', () => {
    expect(parseBalances({})).toEqual([]);
    expect(parseBalances('nope')).toEqual([]);
  });
});

describe('parseOrders / orderToTransaction', () => {
  const page = {
    data: [
      {
        id: 'order-1', client_order_id: 'c1', symbol: 'BTC/USD', side: 'buy',
        type: 'limit', quantity: '0.002', filled_quantity: '0.002',
        leaves_quantity: '0', price: '98745', status: 'filled',
        created_date: 1700000000000, updated_date: 1700000001000,
      },
      {
        id: 'order-2', client_order_id: 'c2', symbol: 'ETH/USD', side: 'sell',
        type: 'market', quantity: '1', filled_quantity: '0.5',
        leaves_quantity: '0.5', price: '3000', average_fill_price: '2990',
        status: 'partially_filled', created_date: 1700000002000,
        updated_date: 1700000003000,
      },
      {
        id: 'order-3', client_order_id: 'c3', symbol: 'SOL/USD', side: 'buy',
        type: 'limit', quantity: '1', filled_quantity: '0',
        leaves_quantity: '1', price: '100', status: 'cancelled',
        created_date: 1700000004000, updated_date: 1700000005000,
      },
    ],
    metadata: { timestamp: 1700000006000 },
  };

  it('keeps only orders with a filled quantity above zero', () => {
    const orders = parseOrders(page);
    expect(orders).toHaveLength(2);
    expect(orders[0].id).toBe('order-1');
    expect(orders[0].filledQuantity).toBe(0.002);
    expect(orders[1].side).toBe('sell');
  });

  it('maps a filled order to a buy transaction', () => {
    const orders = parseOrders(page);
    const tx = orderToTransaction(orders[0]);
    expect(tx.kind).toBe('buy');
    expect(tx.symbol).toBe('BTC/USD');
    expect(tx.quantity).toBe(0.002);
    expect(tx.id).toBe('order-order-1');
    expect(tx.date).toBe(new Date(1700000000000).toISOString());
    expect(tx.valueGbp).toBeNull();
  });
});

describe('coinGeckoIdFor', () => {
  it('maps common currencies and returns null for unknown ones', () => {
    expect(coinGeckoIdFor('BTC')).toBe('bitcoin');
    expect(coinGeckoIdFor('eth')).toBe('ethereum');
    expect(coinGeckoIdFor('AAVE')).toBe('aave');
    expect(coinGeckoIdFor('PEPE')).toBeNull();
  });
});

describe('fetchHistoricalOrders', () => {
  afterEach(() => jest.restoreAllMocks());

  it('follows next_cursor across pages, up to 3 pages', async () => {
    const mock = jest.fn();
    mock
      .mockResolvedValueOnce({
        ok: true, status: 200,
        json: async () => ({
          data: [{ id: 'o1', symbol: 'BTC/USD', side: 'buy', filled_quantity: '0.1', created_date: 1700000000000, status: 'filled' }],
          metadata: { next_cursor: 'cursor-2' },
        }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true, status: 200,
        json: async () => ({
          data: [{ id: 'o2', symbol: 'ETH/USD', side: 'sell', filled_quantity: '1', created_date: 1700000001000, status: 'filled' }],
          metadata: {},
        }),
      } as Response);
    global.fetch = mock;
    const orders = await fetchHistoricalOrders(CREDENTIALS);
    expect(orders).toHaveLength(2);
    expect(orders[1].id).toBe('o2');
    expect(mock).toHaveBeenCalledTimes(2);
    const secondUrl = mock.mock.calls[1][0] as string;
    expect(secondUrl).toContain('cursor=cursor-2');
    // The signed message for a paginated call includes the query string.
    const secondHeaders = mock.mock.calls[1][1] as { headers: Record<string, string> };
    const timestamp = secondHeaders.headers['X-Revx-Timestamp'];
    const signature = new Uint8Array(
      Buffer.from(secondHeaders.headers['X-Revx-Signature'], 'base64'),
    );
    const publicKey = ed25519.getPublicKey(parsePrivateKey(TEST_PRIVATE_HEX));
    // The signed message is timestamp + method + /api path + query string,
    // with no separators and no '?' before the query.
    const message = new TextEncoder().encode(
      `${timestamp}GET/api/1.0/orders/historical` + 'limit=100&cursor=cursor-2',
    );
    expect(ed25519.verify(signature, message, publicKey)).toBe(true);
  });
});

describe('fetchRevolutX', () => {
  afterEach(() => jest.restoreAllMocks());

  it('builds holdings from string totals and transactions from orders', async () => {
    const mock = jest.fn();
    mock
      .mockResolvedValueOnce({
        ok: true, status: 200,
        json: async () => [
          { currency: 'BTC', available: '0.50000000', reserved: '0', total: '0.50000000' },
          { currency: 'AAVE', available: '2', reserved: '0', total: '2' },
        ],
      } as Response)
      .mockResolvedValueOnce({
        ok: true, status: 200,
        json: async () => ({
          data: [
            { id: 'o1', symbol: 'BTC/USD', side: 'buy', filled_quantity: '0.1', created_date: 1700000000000, status: 'filled' },
          ],
          metadata: {},
        }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true, status: 200,
        json: async () => ({ bitcoin: { gbp: 45000 }, aave: { gbp: 75 } }),
      } as Response);
    global.fetch = mock;
    const snapshot = await fetchRevolutX(CREDENTIALS);
    expect(snapshot.error).toBeNull();
    expect(snapshot.holdings).toHaveLength(2);
    const btc = snapshot.holdings.find((h) => h.symbol === 'BTC');
    expect(btc?.quantity).toBe(0.5);
    expect(btc?.valueGbp).toBe(22500);
    const aave = snapshot.holdings.find((h) => h.symbol === 'AAVE');
    expect(aave?.valueGbp).toBe(150);
    expect(snapshot.totalGbp).toBe(22650);
    expect(snapshot.transactions).toHaveLength(1);
    expect(snapshot.transactions[0].kind).toBe('buy');
    // Balances go to /1.0/balances, signed with the /api prefix.
    expect((mock.mock.calls[0][0] as string)).toBe(
      'https://revx.revolut.com/api/1.0/balances',
    );
    const authHeader = (mock.mock.calls[0][1] as { headers: Record<string, string> }).headers;
    expect(authHeader['X-Revx-API-Key']).toBe('test-key');
    const timestamp = authHeader['X-Revx-Timestamp'];
    const signature = new Uint8Array(
      Buffer.from(authHeader['X-Revx-Signature'], 'base64'),
    );
    const publicKey = ed25519.getPublicKey(parsePrivateKey(TEST_PRIVATE_HEX));
    const message = new TextEncoder().encode(`${timestamp}GET/api/1.0/balances`);
    expect(ed25519.verify(signature, message, publicKey)).toBe(true);
  });

  it('returns a null total when nothing is priced', async () => {
    const mock = jest.fn();
    mock
      .mockResolvedValueOnce({
        ok: true, status: 200,
        json: async () => [
          { currency: 'PEPE', available: '1000', reserved: '0', total: '1000' },
        ],
      } as Response)
      .mockResolvedValueOnce({
        ok: true, status: 200,
        json: async () => ({ data: [], metadata: {} }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true, status: 200,
        json: async () => ({}),
      } as Response);
    global.fetch = mock;
    const snapshot = await fetchRevolutX(CREDENTIALS);
    expect(snapshot.error).toBeNull();
    expect(snapshot.holdings).toHaveLength(1);
    expect(snapshot.holdings[0].valueGbp).toBeNull();
    expect(snapshot.totalGbp).toBeNull();
  });

  it('returns an error snapshot when credentials are missing, without fetching', async () => {
    const spy = jest.fn();
    global.fetch = spy;
    const snapshot = await fetchRevolutX({ apiKey: '', privateKey: '' });
    expect(snapshot.error).toMatch('not set');
    expect(spy).not.toHaveBeenCalled();
  });

  it('returns an error snapshot on an HTTP failure', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 401, json: async () => ({}) } as Response);
    const snapshot = await fetchRevolutX(CREDENTIALS);
    expect(snapshot.error).toMatch('HTTP 401');
    expect(snapshot.totalGbp).toBeNull();
  });
});
