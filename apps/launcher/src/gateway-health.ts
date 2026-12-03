/** Keep model probes independent: a healthy model must not reset another model's retry window. */
export class GatewayHealth {
  private entries = new Map<string, { healthy: boolean; failures: number; retryAt: number; rejected: boolean }>();
  private readonly clock: () => number;

  constructor(clock = Date.now) { this.clock = clock; }

  reset() { this.entries.clear(); }

  healthy(name: string) { return this.entries.get(name)?.healthy ?? false; }

  rejected(name: string) {
    const entry = this.entries.get(name);
    if (entry?.rejected) return false;
    this.entries.set(name, { healthy: false, failures: entry?.failures ?? 0, retryAt: entry?.retryAt ?? 0, rejected: true });
    return true;
  }

  due(names: readonly string[]) {
    const now = this.clock();
    return names.filter(name => {
      const entry = this.entries.get(name);
      return !entry || !entry.healthy && now >= entry.retryAt;
    });
  }

  async probe(name: string, ping: (name: string) => Promise<boolean>) {
    const healthy = await ping(name);
    const previous = this.entries.get(name);
    const failures = healthy ? 0 : (previous?.failures ?? 0) + 1;
    const delay = healthy ? 30_000 : Math.min(120_000, 2_000 * 2 ** Math.min(failures - 1, 6));
    this.entries.set(name, { healthy, failures, retryAt: this.clock() + delay, rejected: !healthy && Boolean(previous?.rejected) });
    return healthy;
  }
}
