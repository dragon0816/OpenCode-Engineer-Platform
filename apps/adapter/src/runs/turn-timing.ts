import type { ModelCall, TurnTiming } from '../../../../packages/contracts/src/run.ts';
import { repeatNote } from './tool-repeats.ts';

/**
 * Phase timings of one chat turn: how long each step before, between and after the model calls took. Only names,
 * counts and durations are kept, never prompt, reply or tool content.
 */
export class TurnClock {
  private last = performance.now();
  private readonly started = this.last;
  private readonly startedAt = Date.now();
  private readonly phases: Record<string, number> = {};
  private readonly tools: TurnTiming['tools'] = [];
  private readonly queueMs: number;

  constructor(acceptedAt: number) {
    this.queueMs = Math.max(0, this.startedAt - acceptedAt);
  }

  /** Ends the current phase under this name (repeated names add up). */
  mark(phase: string) {
    const now = performance.now();
    this.phases[phase] = (this.phases[phase] ?? 0) + now - this.last;
    this.last = now;
  }

  /** Wraps a tool runner so each call records its name, duration and outcome. */
  time<A extends unknown[], R>(run: (name: string, ...args: A) => R | Promise<R>) {
    return async (name: string, ...args: A) => {
      const started = performance.now();
      let outcome: TurnTiming['tools'][number]['outcome'] = 'error';
      try {
        const result = await run(name, ...args);
        const record = result && typeof result === 'object' ? result as Record<string, unknown> : undefined;
        outcome = record?.repeated === repeatNote ? 'repeated' : record?.isError === true || record?.state === 'error' ? 'error' : 'ok';
        return result;
      } finally {
        if (this.tools.length < 200) this.tools.push({ name: name.slice(0, 120), ms: Math.round(performance.now() - started), outcome });
      }
    };
  }

  hasToolFailure() { return this.tools.some(tool => tool.outcome === 'error'); }

  summary(calls: readonly ModelCall[]): TurnTiming {
    const totalMs = Math.round(this.queueMs + performance.now() - this.started);
    const modelMs = calls.reduce((sum, call) => sum + call.elapsedMs, 0);
    const toolMs = this.tools.reduce((sum, tool) => sum + tool.ms, 0);
    const phases = Object.fromEntries(Object.entries(this.phases).map(([name, ms]) => [name, Math.round(ms)]));
    // Time inside the model loop that was neither a model call nor an OEP tool: OpenCode's own work between calls.
    const loopMs = phases.loop ?? 0;
    return {
      totalMs, queueMs: this.queueMs, phases, modelMs, modelCalls: calls.length, toolMs, toolCalls: this.tools.length,
      firstTokenMs: calls.find(call => call.firstByteMs !== undefined)?.firstByteMs,
      overheadMs: Math.max(0, totalMs - modelMs - toolMs),
      loopOverheadMs: Math.max(0, loopMs - modelMs - toolMs),
      prompt: calls[0]?.prompt, tools: this.tools,
    };
  }
}
