import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Button,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { fetchBaseWallet, isValidAddress } from './src/base';
import { combineSnapshots, sourceLabel } from './src/portfolio';
import { fetchRevolutX } from './src/revolutx';
import {
  loadRemovedWatchlistKeys,
  loadSecrets,
  loadSettings,
  loadWatchlist,
  saveRemovedWatchlistKeys,
  saveSecrets,
  saveSettings,
  saveWatchlist,
} from './src/storage';
import { fetchTrading212 } from './src/trading212';
import type { PortfolioSummary, Secrets, Settings, SourceSnapshot } from './src/types';
import { EMPTY_SECRETS, EMPTY_SETTINGS, gbp } from './src/types';
import {
  buildWatchlist,
  fetchWatchlistPrices,
  mergeWatchlist,
  removalKeys,
  watchlistKey,
} from './src/watchlist';
import type { WatchedAsset } from './src/watchlist';

type Tab = 'dashboard' | 'transactions' | 'watchlist' | 'settings';

const SOURCE_ORDER = ['trading212', 'revolutx', 'base'] as const;

export default function App() {
  const [tab, setTab] = useState<Tab>('dashboard');
  const [settings, setSettings] = useState<Settings>(EMPTY_SETTINGS);
  const [secrets, setSecrets] = useState<Secrets>(EMPTY_SECRETS);
  const [summary, setSummary] = useState<PortfolioSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState('');
  const [watchlist, setWatchlist] = useState<WatchedAsset[]>([]);
  const [removedKeys, setRemovedKeys] = useState<string[]>([]);
  const [watchlistPrices, setWatchlistPrices] = useState<Map<string, number | null>>(
    new Map(),
  );

  const refresh = useCallback(
    async (currentSettings: Settings, currentSecrets: Secrets) => {
      setLoading(true);
      setRefreshError(null);
      try {
        const snapshots: SourceSnapshot[] = [];
        const t212Configured = Boolean(
          currentSecrets.trading212ApiKey && currentSecrets.trading212ApiSecret,
        );
        const revxConfigured = Boolean(
          currentSecrets.revolutxApiKey && currentSecrets.revolutxPrivateKey,
        );
        const jobs: Promise<SourceSnapshot>[] = [];
        if (t212Configured) {
          jobs.push(
            fetchTrading212({
              apiKey: currentSecrets.trading212ApiKey,
              apiSecret: currentSecrets.trading212ApiSecret,
              environment: currentSettings.trading212Environment,
            }),
          );
        }
        if (revxConfigured) {
          jobs.push(
            fetchRevolutX({
              apiKey: currentSecrets.revolutxApiKey,
              privateKey: currentSecrets.revolutxPrivateKey,
            }),
          );
        }
        const baseJobs = currentSettings.baseWallets
          .filter((w) => isValidAddress(w))
          .map((w) => fetchBaseWallet(w, currentSettings.basescanApiKey));
        const results = await Promise.all([...jobs, ...baseJobs]);
        const bySource = new Map<string, SourceSnapshot>();
        for (const snapshot of results) {
          const existing = bySource.get(snapshot.source);
          if (!existing) {
            bySource.set(snapshot.source, snapshot);
            continue;
          }
          bySource.set(snapshot.source, {
            ...existing,
            totalGbp:
              existing.totalGbp !== null && snapshot.totalGbp !== null
                ? existing.totalGbp + snapshot.totalGbp
                : existing.totalGbp ?? snapshot.totalGbp,
            holdings: [...existing.holdings, ...snapshot.holdings],
            transactions: [...existing.transactions, ...snapshot.transactions],
            error: existing.error ?? snapshot.error,
          });
        }
        snapshots.push(
          ...SOURCE_ORDER.map((s) => bySource.get(s)).filter(
            (s): s is SourceSnapshot => s !== undefined,
          ),
        );
        setSummary(combineSnapshots(snapshots));
        // Automatic watchlist: union newly seen assets into the stored
        // list, skipping anything the user removed. Best effort: a
        // watchlist failure never fails the portfolio refresh itself.
        try {
          const seen = buildWatchlist(snapshots);
          const [stored, removed] = await Promise.all([
            loadWatchlist(),
            loadRemovedWatchlistKeys(),
          ]);
          const merged = mergeWatchlist(stored, seen, removed);
          await saveWatchlist(merged);
          setWatchlist(merged);
          setRemovedKeys(removed);
          setWatchlistPrices(await fetchWatchlistPrices(merged));
        } catch {
          // Watchlist stays as it was; the portfolio data above still stands.
        }
      } catch (error) {
        setRefreshError(
          error instanceof Error ? error.message : 'Refresh failed. Check your connection and try again.',
        );
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    (async () => {
      const [loadedSettings, loadedSecrets] = await Promise.all([
        loadSettings(),
        loadSecrets(),
      ]);
      setSettings(loadedSettings);
      setSecrets(loadedSecrets);
      setLoaded(true);
      await refresh(loadedSettings, loadedSecrets);
    })();
  }, [refresh]);

  const saveAll = useCallback(async () => {
    await saveSettings(settings);
    await saveSecrets(secrets);
    setSavedNote('Saved on this device.');
    await refresh(settings, secrets);
  }, [settings, secrets, refresh]);

  const removeWatched = useCallback(
    async (asset: WatchedAsset) => {
      const keys = removalKeys(asset);
      const nextRemoved = [...removedKeys];
      for (const key of keys) {
        if (!nextRemoved.includes(key)) nextRemoved.push(key);
      }
      const nextList = watchlist.filter((a) => watchlistKey(a) !== watchlistKey(asset));
      setRemovedKeys(nextRemoved);
      setWatchlist(nextList);
      await saveRemovedWatchlistKeys(nextRemoved);
      await saveWatchlist(nextList);
    },
    [removedKeys, watchlist],
  );

  const configured =
    settings.baseWallets.length > 0 ||
    Boolean(secrets.trading212ApiKey) ||
    Boolean(secrets.revolutxApiKey);

  return (
    <View style={styles.container}>
      <StatusBar style="auto" />
      <View style={styles.header}>
        <Text style={styles.title}>NxLedger</Text>
        <Text style={styles.subtitle}>Your portfolio, on your device</Text>
      </View>

      <View style={styles.tabs}>
        <Button title="Dashboard" onPress={() => setTab('dashboard')} color={tab === 'dashboard' ? '#122855' : '#888'} />
        <Button title="Transactions" onPress={() => setTab('transactions')} color={tab === 'transactions' ? '#122855' : '#888'} />
        <Button title="Watchlist" onPress={() => setTab('watchlist')} color={tab === 'watchlist' ? '#122855' : '#888'} />
        <Button title="Settings" onPress={() => setTab('settings')} color={tab === 'settings' ? '#122855' : '#888'} />
      </View>

      <ScrollView
        style={styles.body}
        refreshControl={
          <RefreshControl
            refreshing={loading}
            onRefresh={() => refresh(settings, secrets)}
          />
        }
      >
        {tab === 'dashboard' && (
          <Dashboard
            summary={summary}
            loaded={loaded}
            loading={loading}
            refreshError={refreshError}
            configured={configured}
            onOpenSettings={() => setTab('settings')}
          />
        )}
        {tab === 'transactions' && (
          <Transactions summary={summary} loaded={loaded} configured={configured} />
        )}
        {tab === 'watchlist' && (
          <WatchlistScreen
            watchlist={watchlist}
            prices={watchlistPrices}
            loaded={loaded}
            onRemove={removeWatched}
          />
        )}
        {tab === 'settings' && (
          <SettingsScreen
            settings={settings}
            secrets={secrets}
            onSettingsChange={setSettings}
            onSecretsChange={setSecrets}
            onSave={saveAll}
            savedNote={savedNote}
          />
        )}
      </ScrollView>
    </View>
  );
}

function Dashboard(props: {
  summary: PortfolioSummary | null;
  loaded: boolean;
  loading: boolean;
  refreshError: string | null;
  configured: boolean;
  onOpenSettings: () => void;
}) {
  const { summary, loaded, loading, refreshError, configured, onOpenSettings } = props;
  if (!loaded || (loading && !summary)) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" />
        <Text style={styles.muted}>Loading your portfolio…</Text>
      </View>
    );
  }
  if (!configured) {
    return (
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Nothing connected yet</Text>
        <Text style={styles.bodyText}>
          Add a Base wallet address, your Trading 212 API key, or your Revolut X
          read-only API key in Settings. Keys stay on this device and are never
          sent anywhere except to the source API itself.
        </Text>
        <Button title="Open Settings" onPress={onOpenSettings} />
      </View>
    );
  }
  return (
    <View>
      {refreshError && (
        <View style={styles.warning}>
          <Text style={styles.warningText}>{refreshError}</Text>
        </View>
      )}
      {summary?.partial && (
        <View style={styles.warning}>
          <Text style={styles.warningText}>
            Some sources failed to refresh. Showing the last loaded data for
            those sources.
          </Text>
        </View>
      )}
      <View style={styles.card}>
        <Text style={styles.muted}>Total portfolio value</Text>
        <Text style={styles.total}>{gbp(summary?.totalGbp ?? null)}</Text>
        {summary?.totalGbp === null && (
          <Text style={styles.muted}>No source returned a value yet.</Text>
        )}
      </View>
      {summary?.perSource.map((entry) => (
        <View key={entry.source} style={styles.row}>
          <Text style={styles.rowLabel}>{sourceLabel(entry.source)}</Text>
          <Text style={styles.rowValue}>{gbp(entry.totalGbp)}</Text>
          {entry.error && <Text style={styles.errorText}>{entry.error}</Text>}
        </View>
      ))}
      <Text style={styles.sectionTitle}>Holdings</Text>
      {(summary?.holdings.length ?? 0) === 0 && (
        <Text style={styles.muted}>No holdings returned.</Text>
      )}
      {summary?.holdings.map((holding, index) => {
        const gain =
          holding.valueGbp !== null && holding.costGbp !== null
            ? holding.valueGbp - holding.costGbp
            : null;
        return (
          <View key={`${holding.source}-${holding.symbol}-${index}`} style={styles.row}>
            <Text style={styles.rowLabel}>
              {holding.symbol} · {sourceLabel(holding.source)}
            </Text>
            <Text style={styles.rowValue}>
              {holding.quantity.toLocaleString('en-GB', { maximumFractionDigits: 6 })} ×{' '}
              {gbp(holding.priceGbp)} = {gbp(holding.valueGbp)}
            </Text>
            {gain !== null && (
              <Text style={gain >= 0 ? styles.gain : styles.loss}>
                {gain >= 0 ? '+' : ''}
                {gbp(gain)} vs cost
              </Text>
            )}
          </View>
        );
      })}
    </View>
  );
}

function Transactions(props: {
  summary: PortfolioSummary | null;
  loaded: boolean;
  configured: boolean;
}) {
  const { summary, loaded, configured } = props;
  if (!loaded) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" />
      </View>
    );
  }
  if (!configured) {
    return <Text style={styles.muted}>Add a source in Settings first.</Text>;
  }
  const transactions = summary?.transactions ?? [];
  if (transactions.length === 0) {
    return <Text style={styles.muted}>No transactions returned yet.</Text>;
  }
  return (
    <View>
      {transactions.map((tx) => (
        <View key={tx.id} style={styles.row}>
          <Text style={styles.rowLabel}>
            {tx.kind} · {tx.symbol} · {sourceLabel(tx.source)}
          </Text>
          <Text style={styles.rowValue}>
            {tx.date ? new Date(tx.date).toLocaleDateString('en-GB') : ''} ·{' '}
            {tx.valueGbp !== null ? gbp(tx.valueGbp) : tx.detail}
          </Text>
          {tx.feeGbp !== null && tx.feeGbp > 0 && (
            <Text style={styles.muted}>Gas fee: {gbp(tx.feeGbp)}</Text>
          )}
          <Text style={styles.muted}>{tx.detail}</Text>
        </View>
      ))}
    </View>
  );
}

function WatchlistScreen(props: {
  watchlist: WatchedAsset[];
  prices: Map<string, number | null>;
  loaded: boolean;
  onRemove: (asset: WatchedAsset) => void;
}) {
  const { watchlist, prices, loaded, onRemove } = props;
  if (!loaded) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" />
      </View>
    );
  }
  return (
    <View>
      <Text style={styles.muted}>
        Every asset found in your holdings or transactions is added here
        automatically. Remove one and it stays removed, even on the next
        refresh.
      </Text>
      {watchlist.length === 0 && (
        <Text style={styles.muted}>Nothing watched yet.</Text>
      )}
      {watchlist.map((asset) => {
        const price = prices.get(watchlistKey(asset)) ?? null;
        return (
          <View key={watchlistKey(asset)} style={styles.row}>
            <Text style={styles.rowLabel}>
              {asset.symbol} · {asset.name}
            </Text>
            <Text style={styles.rowValue}>
              {price !== null ? gbp(price) : 'Price unknown'}
            </Text>
            <Text style={styles.muted}>
              Seen on {asset.sources.map((s) => sourceLabel(s)).join(', ')}
            </Text>
            <Button title="Remove" onPress={() => onRemove(asset)} color="#b00020" />
          </View>
        );
      })}
    </View>
  );
}

function SettingsScreen(props: {
  settings: Settings;
  secrets: Secrets;
  onSettingsChange: (settings: Settings) => void;
  onSecretsChange: (secrets: Secrets) => void;
  onSave: () => void;
  savedNote: string;
}) {
  const { settings, secrets, onSettingsChange, onSecretsChange, onSave, savedNote } = props;
  const [walletsText, setWalletsText] = useState(settings.baseWallets.join('\n'));
  return (
    <View>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>How your keys are stored</Text>
        <Text style={styles.bodyText}>
          Everything on this screen stays on this device. On iPhone and Android
          the keys are held in the device keychain or keystore. Nothing is
          written to the repository, and the app only ever calls read endpoints:
          it cannot place orders, trade or withdraw.
        </Text>
      </View>

      <Text style={styles.sectionTitle}>Base wallets</Text>
      <Text style={styles.muted}>
        One wallet address per line. Balances, transfers and gas fees are read
        from the Base chain. A free Etherscan API key is needed for Base reads.
      </Text>
      <TextInput
        style={styles.input}
        multiline
        autoCapitalize="none"
        autoCorrect={false}
        placeholder="0x…"
        value={walletsText}
        onChangeText={(text) => {
          setWalletsText(text);
          onSettingsChange({
            ...settings,
            baseWallets: text
              .split('\n')
              .map((line) => line.trim())
              .filter(Boolean),
          });
        }}
      />
      <Text style={styles.label}>Etherscan API key (free, for Base reads)</Text>
      <TextInput
        style={styles.input}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder="Your free Etherscan API key"
        value={settings.basescanApiKey}
        onChangeText={(text) => onSettingsChange({ ...settings, basescanApiKey: text.trim() })}
      />

      <Text style={styles.sectionTitle}>Trading 212</Text>
      <Text style={styles.muted}>
        Create a key and secret in the Trading 212 app under Settings, API. The
        API covers Invest and ISA accounts only, not CFD or SIPP.
      </Text>
      <View style={styles.envRow}>
        <Button
          title="Live"
          onPress={() => onSettingsChange({ ...settings, trading212Environment: 'live' })}
          color={settings.trading212Environment === 'live' ? '#122855' : '#888'}
        />
        <Button
          title="Demo"
          onPress={() => onSettingsChange({ ...settings, trading212Environment: 'demo' })}
          color={settings.trading212Environment === 'demo' ? '#122855' : '#888'}
        />
      </View>
      <Text style={styles.label}>API key</Text>
      <TextInput
        style={styles.input}
        autoCapitalize="none"
        autoCorrect={false}
        value={secrets.trading212ApiKey}
        onChangeText={(text) =>
          onSecretsChange({ ...secrets, trading212ApiKey: text.trim() })
        }
      />
      <Text style={styles.label}>API secret</Text>
      <TextInput
        style={styles.input}
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry
        value={secrets.trading212ApiSecret}
        onChangeText={(text) =>
          onSecretsChange({ ...secrets, trading212ApiSecret: text.trim() })
        }
      />

      <Text style={styles.sectionTitle}>Revolut X</Text>
      <Text style={styles.muted}>
        Create an API key in the Revolut X web app and scope it read-only.
        Paste the Ed25519 private key for that key as hex or base64 (32 bytes).
        The app signs read requests with it and never places orders.
      </Text>
      <Text style={styles.label}>API key</Text>
      <TextInput
        style={styles.input}
        autoCapitalize="none"
        autoCorrect={false}
        value={secrets.revolutxApiKey}
        onChangeText={(text) => onSecretsChange({ ...secrets, revolutxApiKey: text.trim() })}
      />
      <Text style={styles.label}>Ed25519 private key (hex or base64)</Text>
      <TextInput
        style={styles.input}
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry
        value={secrets.revolutxPrivateKey}
        onChangeText={(text) =>
          onSecretsChange({ ...secrets, revolutxPrivateKey: text.trim() })
        }
      />

      <View style={styles.saveButton}>
        <Button title="Save and refresh" onPress={onSave} />
      </View>
      {savedNote ? <Text style={styles.muted}>{savedNote}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { flex: 1, padding: 16 },
  bodyText: { fontSize: 15, lineHeight: 21, marginBottom: 12 },
  card: { backgroundColor: '#f2f4f8', borderRadius: 8, marginBottom: 12, padding: 16 },
  cardTitle: { fontSize: 17, fontWeight: '600', marginBottom: 8 },
  center: { alignItems: 'center', marginTop: 48 },
  container: { backgroundColor: '#fff', flex: 1, paddingTop: 56 },
  envRow: { flexDirection: 'row', gap: 12, marginBottom: 8 },
  errorText: { color: '#b00020', fontSize: 13, marginTop: 4 },
  gain: { color: '#137333', fontSize: 14, marginTop: 2 },
  header: { paddingHorizontal: 16, paddingBottom: 8 },
  input: {
    borderColor: '#ccc',
    borderRadius: 6,
    borderWidth: 1,
    marginBottom: 12,
    padding: 10,
  },
  label: { fontSize: 14, fontWeight: '600', marginBottom: 4 },
  loss: { color: '#b00020', fontSize: 14, marginTop: 2 },
  muted: { color: '#555', fontSize: 14, lineHeight: 20, marginBottom: 8 },
  row: { borderBottomColor: '#e5e5e5', borderBottomWidth: 1, paddingVertical: 10 },
  rowLabel: { fontSize: 15, fontWeight: '600' },
  rowValue: { fontSize: 15, marginTop: 2 },
  saveButton: { marginTop: 8, marginBottom: 8 },
  sectionTitle: { fontSize: 17, fontWeight: '700', marginBottom: 8, marginTop: 16 },
  subtitle: { color: '#555', fontSize: 14 },
  tabs: { flexDirection: 'row', gap: 4, justifyContent: 'space-around', paddingHorizontal: 8 },
  title: { fontSize: 26, fontWeight: '700' },
  total: { fontSize: 34, fontWeight: '700', marginTop: 4 },
  warning: { backgroundColor: '#fff3cd', borderRadius: 6, marginBottom: 12, padding: 12 },
  warningText: { color: '#664d03', fontSize: 14, lineHeight: 20 },
});
