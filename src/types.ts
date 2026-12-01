export type SourceId = 'trading212' | 'revolutx' | 'base';

export interface Holding {
  /** Which source this holding came from. */
  source: SourceId;
  /** Ticker or token symbol, e.g. "AAPL" or "WETH". */
  symbol: string;
  /** Human-readable name where the API supplies one. */
  name: string;
  /** Amount held. */
  quantity: number;
  /** Current price in GBP per unit, when known. */
  priceGbp: number | null;
  /** Current value in GBP, when known. */
  valueGbp: number | null;
  /** What was paid, in GBP, when the source supplies a cost basis. */
  costGbp: number | null;
  /** Token contract address (lowercase), for on-chain tokens. */
  contractAddress?: string;
}

export type TransactionKind =
  | 'buy'
  | 'sell'
  | 'dividend'
  | 'transfer-in'
  | 'transfer-out'
  | 'other';

export interface Transaction {
  source: SourceId;
  id: string;
  date: string;
  kind: TransactionKind;
  symbol: string;
  /** Amount of the asset moved, when the source supplies it. */
  quantity: number | null;
  /** Value in GBP at the time, when known. */
  valueGbp: number | null;
  /** Network fee paid for this transaction, in GBP, when known. */
  feeGbp: number | null;
  detail: string;
}

export interface SourceSnapshot {
  source: SourceId;
  /** Total value in GBP, when the source supplies enough data to compute it. */
  totalGbp: number | null;
  /** Cash balance in GBP, when the source supplies it. */
  cashGbp: number | null;
  holdings: Holding[];
  transactions: Transaction[];
  /** Human-readable note when this source could not be refreshed. */
  error: string | null;
  fetchedAt: string;
}

export interface PortfolioSummary {
  totalGbp: number | null;
  perSource: { source: SourceId; totalGbp: number | null; error: string | null }[];
  holdings: Holding[];
  transactions: Transaction[];
  /** True when at least one source failed on the latest refresh. */
  partial: boolean;
}

export interface Settings {
  baseWallets: string[];
  /** Free Etherscan API key used for Base chain reads (optional, improves rate limits). */
  basescanApiKey: string;
  trading212Environment: 'live' | 'demo';
}

export interface Secrets {
  trading212ApiKey: string;
  trading212ApiSecret: string;
  revolutxApiKey: string;
  /** Ed25519 private key for Revolut X request signing, hex or base64, 32 bytes. */
  revolutxPrivateKey: string;
}

export const EMPTY_SETTINGS: Settings = {
  baseWallets: [],
  basescanApiKey: '',
  trading212Environment: 'live',
};

export const EMPTY_SECRETS: Secrets = {
  trading212ApiKey: '',
  trading212ApiSecret: '',
  revolutxApiKey: '',
  revolutxPrivateKey: '',
};

export function gbp(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  return value.toLocaleString('en-GB', {
    style: 'currency',
    currency: 'GBP',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}
