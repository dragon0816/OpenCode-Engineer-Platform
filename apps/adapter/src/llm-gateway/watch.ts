export type GatewayWatchState = 'ready' | 'checking-models' | 'starting' | 'sign-in' | 'stopped';

export function gatewayWatchSchedule(clock = Date.now) {
  let state: GatewayWatchState | undefined;
  let attempts = 0;
  let retryAt = 0;
  return {
    due: () => clock() >= retryAt,
    wake() { state = undefined; attempts = 0; retryAt = 0; },
    settled(next: GatewayWatchState) {
      if (state !== next) attempts = 0;
      state = next;
      const delay = next === 'ready' ? 16_000 : Math.min(120_000, 2_000 * 2 ** Math.min(attempts++, 6));
      retryAt = clock() + delay;
    },
  };
}
