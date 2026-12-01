/**
 * On-device storage.
 *
 * Settings (wallet addresses, environment choices, the optional Basescan key)
 * live in AsyncStorage. Secrets (Trading 212 key/secret, Revolut X key and
 * Ed25519 private key) live in expo-secure-store on iOS and Android, where
 * they are held in the device keychain/keystore. On web SecureStore is not
 * available, so secrets fall back to AsyncStorage with a warning shown in
 * the Settings screen; nothing is ever written to the repository or sent
 * to any server other than the source API itself.
 *
 * SecureStore is loaded lazily so this module also works in the Jest
 * node environment, where the native module is absent.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Secrets, Settings } from './types';
import { EMPTY_SECRETS, EMPTY_SETTINGS } from './types';
import type { WatchedAsset } from './watchlist';

const SETTINGS_KEY = 'nxledger:settings:v1';
const SECRETS_PREFIX = 'nxledger:secret:';
const WATCHLIST_KEY = 'nxledger:watchlist:v1';
const WATCHLIST_REMOVED_KEY = 'nxledger:watchlist-removed:v1';

type SecureStoreModule = {
  getItemAsync: (key: string) => Promise<string | null>;
  setItemAsync: (key: string, value: string) => Promise<void>;
  deleteItemAsync: (key: string) => Promise<void>;
};

function loadSecureStore(): SecureStoreModule | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('expo-secure-store') as SecureStoreModule;
    if (mod && typeof mod.getItemAsync === 'function') return mod;
    return null;
  } catch {
    return null;
  }
}

function isWeb(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof (window as unknown as { document?: unknown }).document !== 'undefined'
  );
}

async function readSecret(key: string): Promise<string> {
  const store = isWeb() ? null : loadSecureStore();
  if (store) {
    try {
      return (await store.getItemAsync(SECRETS_PREFIX + key)) ?? '';
    } catch {
      // fall through to AsyncStorage
    }
  }
  return (await AsyncStorage.getItem(SECRETS_PREFIX + key)) ?? '';
}

async function writeSecret(key: string, value: string): Promise<void> {
  const store = isWeb() ? null : loadSecureStore();
  if (store) {
    try {
      if (value) await store.setItemAsync(SECRETS_PREFIX + key, value);
      else await store.deleteItemAsync(SECRETS_PREFIX + key);
      return;
    } catch {
      // fall through to AsyncStorage
    }
  }
  if (value) await AsyncStorage.setItem(SECRETS_PREFIX + key, value);
  else await AsyncStorage.removeItem(SECRETS_PREFIX + key);
}

function parseSettings(raw: string | null): Settings {
  if (!raw) return { ...EMPTY_SETTINGS };
  try {
    const parsed = JSON.parse(raw) as Partial<Settings>;
    return {
      baseWallets: Array.isArray(parsed.baseWallets)
        ? parsed.baseWallets.filter((w) => typeof w === 'string')
        : [],
      basescanApiKey:
        typeof parsed.basescanApiKey === 'string' ? parsed.basescanApiKey : '',
      trading212Environment:
        parsed.trading212Environment === 'demo' ? 'demo' : 'live',
    };
  } catch {
    return { ...EMPTY_SETTINGS };
  }
}

export async function loadSettings(): Promise<Settings> {
  return parseSettings(await AsyncStorage.getItem(SETTINGS_KEY));
}

export async function saveSettings(settings: Settings): Promise<void> {
  await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export async function loadSecrets(): Promise<Secrets> {
  const [trading212ApiKey, trading212ApiSecret, revolutxApiKey, revolutxPrivateKey] =
    await Promise.all([
      readSecret('trading212ApiKey'),
      readSecret('trading212ApiSecret'),
      readSecret('revolutxApiKey'),
      readSecret('revolutxPrivateKey'),
    ]);
  return { trading212ApiKey, trading212ApiSecret, revolutxApiKey, revolutxPrivateKey };
}

export async function saveSecrets(secrets: Secrets): Promise<void> {
  await Promise.all([
    writeSecret('trading212ApiKey', secrets.trading212ApiKey),
    writeSecret('trading212ApiSecret', secrets.trading212ApiSecret),
    writeSecret('revolutxApiKey', secrets.revolutxApiKey),
    writeSecret('revolutxPrivateKey', secrets.revolutxPrivateKey),
  ]);
}

function parseWatchlist(raw: string | null): WatchedAsset[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is WatchedAsset =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as WatchedAsset).symbol === 'string' &&
        Array.isArray((item as WatchedAsset).sources),
    );
  } catch {
    return [];
  }
}

function parseRemovedKeys(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}

export async function loadWatchlist(): Promise<WatchedAsset[]> {
  return parseWatchlist(await AsyncStorage.getItem(WATCHLIST_KEY));
}

export async function saveWatchlist(list: WatchedAsset[]): Promise<void> {
  await AsyncStorage.setItem(WATCHLIST_KEY, JSON.stringify(list));
}

export async function loadRemovedWatchlistKeys(): Promise<string[]> {
  return parseRemovedKeys(await AsyncStorage.getItem(WATCHLIST_REMOVED_KEY));
}

export async function saveRemovedWatchlistKeys(keys: string[]): Promise<void> {
  await AsyncStorage.setItem(WATCHLIST_REMOVED_KEY, JSON.stringify(keys));
}

export { EMPTY_SECRETS, EMPTY_SETTINGS };
