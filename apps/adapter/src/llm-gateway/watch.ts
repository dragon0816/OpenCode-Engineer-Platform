export type GatewayWatchState = 'ready' | 'checking-models' | 'starting' | 'connecting' | 'sign-in' | 'stopped';
const fastWindowMs = 90_000;
const connecting = (state?: GatewayWatchState) => state === 'starting' || state === 'connecting';
const unavailable = (state?: GatewayWatchState) => connecting(state) || state === 'stopped' || state === 'sign-in';

export function gatewayWatchSchedule(clock = Date.now) {
  let state: GatewayWatchState | undefined;
  let attempts = 0;
  let retryAt = 0;
  let fastUntil = clock() + fastWindowMs;
  return {
    due: () => clock() >= retryAt,
    wake() { state = undefined; attempts = 0; retryAt = 0; fastUntil = clock() + fastWindowMs; },
    settled(next: GatewayWatchState) {
      if (state !== next && !(unavailable(state) && unavailable(next))) attempts = 0;
      state = next;
      const now = clock();
      const limit = connecting(next) && now < fastUntil ? 8_000 : 120_000;
      const delay = next === 'ready' ? 16_000 : Math.min(limit, 2_000 * 2 ** Math.min(attempts++, 6));
      retryAt = now + delay;
    },
  };
}
