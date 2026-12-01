import type { PortfolioSummary, SourceSnapshot } from './types';

/** Combine per-source snapshots into one portfolio view. */
export function combineSnapshots(snapshots: SourceSnapshot[]): PortfolioSummary {
  const perSource = snapshots.map((s) => ({
    source: s.source,
    totalGbp: s.totalGbp,
    error: s.error,
  }));
  const partial = snapshots.some((s) => s.error !== null);
  const totals = snapshots
    .map((s) => s.totalGbp)
    .filter((t): t is number => t !== null);
  // Null when no source could produce a total at all; otherwise the sum of
  // the sources that did, with `partial` flagging the gap.
  const totalGbp = totals.length > 0 ? totals.reduce((sum, t) => sum + t, 0) : null;
  const holdings = snapshots.flatMap((s) => s.holdings);
  const transactions = snapshots
    .flatMap((s) => s.transactions)
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  return { totalGbp, perSource, holdings, transactions, partial };
}

export function sourceLabel(source: string): string {
  if (source === 'trading212') return 'Trading 212';
  if (source === 'revolutx') return 'Revolut X';
  if (source === 'base') return 'Base wallets';
  return source;
}
