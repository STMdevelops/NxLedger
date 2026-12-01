import { combineSnapshots, sourceLabel } from '../portfolio';
import type { SourceSnapshot } from '../types';

function snapshot(
  source: 'trading212' | 'revolutx' | 'base',
  totalGbp: number | null,
  error: string | null = null,
): SourceSnapshot {
  return {
    source,
    totalGbp,
    cashGbp: null,
    holdings: [],
    transactions: [
      {
        source,
        id: `${source}-tx`,
        date: '2024-02-01T00:00:00Z',
        kind: 'buy',
        symbol: 'X',
        quantity: 1,
        valueGbp: 10,
        feeGbp: null,
        detail: 'test',
      },
    ],
    error,
    fetchedAt: '2024-02-01T00:00:00Z',
  };
}

describe('combineSnapshots', () => {
  it('sums totals across sources when all succeed', () => {
    const summary = combineSnapshots([
      snapshot('trading212', 1000),
      snapshot('revolutx', 500),
      snapshot('base', 250),
    ]);
    expect(summary.totalGbp).toBe(1750);
    expect(summary.partial).toBe(false);
    expect(summary.perSource).toHaveLength(3);
    expect(summary.transactions).toHaveLength(3);
  });

  it('still totals the working sources when one fails, and flags partial', () => {
    const summary = combineSnapshots([
      snapshot('trading212', 1000),
      snapshot('revolutx', null, 'Revolut X request failed with HTTP 401'),
      snapshot('base', 250),
    ]);
    expect(summary.totalGbp).toBe(1250);
    expect(summary.partial).toBe(true);
    expect(summary.perSource.find((s) => s.source === 'revolutx')?.error).toMatch('401');
  });

  it('sorts transactions newest first', () => {
    const a = snapshot('trading212', 100);
    const b = snapshot('base', 100);
    b.transactions[0].date = '2024-03-01T00:00:00Z';
    const summary = combineSnapshots([a, b]);
    expect(summary.transactions[0].source).toBe('base');
  });
});

describe('sourceLabel', () => {
  it('labels each source for display', () => {
    expect(sourceLabel('trading212')).toBe('Trading 212');
    expect(sourceLabel('revolutx')).toBe('Revolut X');
    expect(sourceLabel('base')).toBe('Base wallets');
  });
});
