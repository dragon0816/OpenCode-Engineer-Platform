import type { HelperTurnTiming } from '../../../../packages/contracts/src/run.ts';

export class ExternalTiming {
  readonly values: HelperTurnTiming = { totalMs: 0, queueMs: 0, projectMs: 0, pendingMs: 0, attachmentsMs: 0,
    copyMs: 0, preflightMs: 0, webSearchMs: 0, collectMs: 0, proposalMs: 0 };

  add(key: keyof HelperTurnTiming, milliseconds: number) {
    this.values[key] = (this.values[key] ?? 0) + milliseconds;
  }

  async measure<T>(key: keyof HelperTurnTiming, operation: () => T | Promise<T>) {
    const started = performance.now();
    try { return await operation(); }
    finally { this.add(key, performance.now() - started); }
  }

  report() {
    return Object.fromEntries(Object.entries(this.values).map(([key, value]) =>
      [key, Math.round(Math.max(0, value))])) as HelperTurnTiming;
  }
}
