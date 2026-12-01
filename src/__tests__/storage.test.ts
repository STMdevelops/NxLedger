jest.mock('@react-native-async-storage/async-storage', () => {
  const store = new Map<string, string>();
  return {
    __esModule: true,
    default: {
      getItem: jest.fn(async (key: string) => store.get(key) ?? null),
      setItem: jest.fn(async (key: string, value: string) => {
        store.set(key, value);
      }),
      removeItem: jest.fn(async (key: string) => {
        store.delete(key);
      }),
      __store: store,
    },
  };
});

import AsyncStorage from '@react-native-async-storage/async-storage';
import { loadRemovedWatchlistKeys, loadSecrets, loadSettings, loadWatchlist, saveRemovedWatchlistKeys, saveSecrets, saveSettings, saveWatchlist } from '../storage';

const mockStore = (
  AsyncStorage as unknown as { __store: Map<string, string> }
).__store;

beforeEach(() => {
  mockStore.clear();
  jest.clearAllMocks();
});

describe('settings storage', () => {
  it('round-trips settings', async () => {
    await saveSettings({
      baseWallets: ['0x1111111111111111111111111111111111111111'],
      basescanApiKey: 'abc',
      trading212Environment: 'demo',
    });
    const loaded = await loadSettings();
    expect(loaded.baseWallets).toEqual(['0x1111111111111111111111111111111111111111']);
    expect(loaded.basescanApiKey).toBe('abc');
    expect(loaded.trading212Environment).toBe('demo');
  });

  it('falls back to defaults on corrupt stored data', async () => {
    await AsyncStorage.setItem('nxledger:settings:v1', '{not json');
    const loaded = await loadSettings();
    expect(loaded.baseWallets).toEqual([]);
    expect(loaded.trading212Environment).toBe('live');
  });

  it('repairs partial stored data field by field', async () => {
    await AsyncStorage.setItem(
      'nxledger:settings:v1',
      JSON.stringify({ baseWallets: ['0xabc'], unknownField: true }),
    );
    const loaded = await loadSettings();
    expect(loaded.baseWallets).toEqual(['0xabc']);
    expect(loaded.basescanApiKey).toBe('');
    expect(loaded.trading212Environment).toBe('live');
  });
});

describe('secrets storage', () => {
  it('round-trips secrets through the AsyncStorage fallback', async () => {
    await saveSecrets({
      trading212ApiKey: 'key',
      trading212ApiSecret: 'secret',
      revolutxApiKey: 'revx',
      revolutxPrivateKey: '00'.repeat(32),
    });
    const loaded = await loadSecrets();
    expect(loaded.trading212ApiKey).toBe('key');
    expect(loaded.trading212ApiSecret).toBe('secret');
    expect(loaded.revolutxApiKey).toBe('revx');
    expect(loaded.revolutxPrivateKey).toBe('00'.repeat(32));
  });

  it('returns empty secrets when nothing is stored', async () => {
    const loaded = await loadSecrets();
    expect(loaded.trading212ApiKey).toBe('');
    expect(loaded.revolutxPrivateKey).toBe('');
  });
});

describe('watchlist storage', () => {
  it('round-trips the watchlist and the removed set', async () => {
    await saveWatchlist([
      { symbol: 'BTC', name: 'BTC', sources: ['revolutx'], coinGeckoId: 'bitcoin' },
      { symbol: 'RIO', name: 'Realio Network Token', sources: ['base'], contractAddress: '0x5e64c9049455b3bb6e9fbdc33565fa313bae9b53', coinGeckoId: 'realio-network' },
    ]);
    await saveRemovedWatchlistKeys(['symbol:ETH']);
    expect(await loadWatchlist()).toHaveLength(2);
    expect(await loadRemovedWatchlistKeys()).toEqual(['symbol:ETH']);
  });

  it('falls back to empty lists on corrupt stored data', async () => {
    await AsyncStorage.setItem('nxledger:watchlist:v1', '{not json');
    await AsyncStorage.setItem('nxledger:watchlist-removed:v1', '[1, 2]');
    expect(await loadWatchlist()).toEqual([]);
    expect(await loadRemovedWatchlistKeys()).toEqual([]);
  });

  it('drops malformed watchlist entries', async () => {
    await AsyncStorage.setItem(
      'nxledger:watchlist:v1',
      JSON.stringify([{ symbol: 'BTC', sources: ['revolutx'] }, { nope: true }, 'x']),
    );
    const loaded = await loadWatchlist();
    expect(loaded).toHaveLength(1);
    expect(loaded[0].symbol).toBe('BTC');
  });
});
