import { ed25519 } from '@noble/curves/ed25519';
import {
  buildAuthHeaders,
  coinGeckoIdFor,
  fetchRevolutX,
  fillToTransaction,
  parseBalances,
  parseFills,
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

  it('rejects keys that are not 32 bytes', () => {
    expect(() => parsePrivateKey('abcd')).toThrow('32 bytes');
    expect(() => parsePrivateKey('zz'.repeat(32))).toThrow();
  });
});

describe('buildAuthHeaders', () => {
  it('produces a signature that verifies against the derived public key', () => {
    const timestamp = '1700000000000';
    const headers = buildAuthHeaders(
      'GET',
      '/1.0/account/balances',
      '',
      '',
      CREDENTIALS,
      timestamp,
    );
    expect(headers['X-Revx-API-Key']).toBe('test-key');
    expect(headers['X-Revx-Timestamp']).toBe(timestamp);
    const privateKey = parsePrivateKey(TEST_PRIVATE_HEX);
    const publicKey = ed25519.getPublicKey(privateKey);
    const message = new TextEncoder().encode(`${timestamp}GET/1.0/account/balances`);
    const signature = new Uint8Array(
      (headers['X-Revx-Signature'].match(/.{1,2}/g) ?? []).map((h) => parseInt(h, 16)),
    );
    expect(ed25519.verify(signature, message, publicKey)).toBe(true);
  });

  it('signs a different message for a different path', () => {
    const timestamp = '1700000000000';
    const a = buildAuthHeaders('GET', '/1.0/account/balances', '', '', CREDENTIALS, timestamp);
    const b = buildAuthHeaders('GET', '/1.0/fills', '', '', CREDENTIALS, timestamp);
    expect(a['X-Revx-Signature']).not.toBe(b['X-Revx-Signature']);
  });
});

describe('parseBalances / parseFills', () => {
  it('unwraps a data envelope and drops malformed entries', () => {
    const balances = parseBalances({
      data: [
        { currency: 'BTC', available: 0.5, balance: 0.5 },
        { currency: 'ETH' },
        { balance: 1 },
      ],
    });
    expect(balances).toHaveLength(1);
    expect(balances[0].currency).toBe('BTC');
  });

  it('accepts a bare array', () => {
    const fills = parseFills([
      { id: 'f1', symbol: 'BTC-USD', side: 'BUY', quantity: 0.1, price: 90000, timestamp: '2024-01-01T00:00:00Z' },
      { symbol: 'ETH-USD' },
    ]);
    expect(fills).toHaveLength(1);
  });
});

describe('coinGeckoIdFor', () => {
  it('maps common currencies and returns null for unknown ones', () => {
    expect(coinGeckoIdFor('BTC')).toBe('bitcoin');
    expect(coinGeckoIdFor('eth')).toBe('ethereum');
    expect(coinGeckoIdFor('PEPE')).toBeNull();
  });
});

describe('fillToTransaction', () => {
  it('maps a buy fill to a buy transaction', () => {
    const tx = fillToTransaction({
      id: 'f1', symbol: 'BTC-USD', side: 'BUY', quantity: 0.1, price: 90000,
      timestamp: '2024-01-01T00:00:00Z',
    });
    expect(tx.kind).toBe('buy');
    expect(tx.symbol).toBe('BTC-USD');
    expect(tx.source).toBe('revolutx');
  });
});

describe('fetchRevolutX', () => {
  afterEach(() => jest.restoreAllMocks());

  it('builds holdings priced in GBP from balances', async () => {
    const mock = jest.fn();
    mock
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ data: [{ currency: 'BTC', available: 0.5, balance: 0.5 }] }) } as Response)
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ data: [] }) } as Response)
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ bitcoin: { gbp: 45000 } }) } as Response);
    global.fetch = mock;
    const snapshot = await fetchRevolutX(CREDENTIALS);
    expect(snapshot.error).toBeNull();
    expect(snapshot.holdings).toHaveLength(1);
    expect(snapshot.holdings[0].valueGbp).toBe(22500);
    expect(snapshot.totalGbp).toBe(22500);
    const authHeader = (mock.mock.calls[0][1] as { headers: Record<string, string> }).headers;
    expect(authHeader['X-Revx-API-Key']).toBe('test-key');
    expect(authHeader['X-Revx-Signature']).toMatch(/^[0-9a-f]{128}$/);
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
