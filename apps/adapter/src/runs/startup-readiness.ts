import { randomUUID } from 'node:crypto';

type Phase = 'profile' | 'skills' | 'permissions' | 'workspace' | 'broker' | 'prompt' | 'model' | 'tools' | 'finished';
type Outcome = 'verified' | 'failed' | 'indeterminate' | 'cancelled';
type Failure = 'peer-ownership-timeout' | 'deadline' | 'broker-unavailable' | 'invalid-profile' | 'other';

export class StartupReadiness {
  readonly generation = randomUUID();
  private runtimeReady = false;
  private brokerListening = false;
  private first?: { phase: Phase; outcome: 'pending' | Outcome; attempted?: boolean; brokerReady: boolean; failure?: Failure };
  private recovered?: boolean;

  runtime() { this.runtimeReady = true; }
  broker() { this.brokerListening = true; }

  begin() {
    if (this.first) return {
      phase: (_phase: Phase) => {},
      finish: (outcome: Outcome, _attempted: boolean, _failure?: Failure) => {
        if (this.recovered === undefined && this.first?.outcome !== 'pending' && this.first?.outcome !== 'verified') {
          this.recovered = outcome === 'verified';
        }
      },
    };
    const first = this.first = { phase: 'profile', outcome: 'pending', brokerReady: false } as NonNullable<StartupReadiness['first']>;
    return {
      phase: (phase: Phase) => {
        first.phase = phase;
        if (phase === 'prompt') first.brokerReady = this.brokerListening;
      },
      finish: (outcome: Outcome, attempted: boolean, failure?: Failure) => {
        first.outcome = outcome; first.attempted = attempted; first.failure = failure;
      },
    };
  }

  status() {
    const first = this.first;
    const reason = first && first.outcome !== 'verified' && first.outcome !== 'pending' && !first.attempted ?
      !this.runtimeReady || first.phase === 'broker' && !first.brokerReady ? 'startup-not-ready' : 'first-turn-unclassified' : undefined;
    return { reason, values: { runtimeReady: this.runtimeReady, brokerListening: this.brokerListening, brokerReady: first?.brokerReady,
      firstTurn: first?.outcome, firstTurnPhase: first?.phase, gatewayAttempted: first?.attempted, recovered: this.recovered,
      firstTurnFailure: first?.failure } };
  }
}
