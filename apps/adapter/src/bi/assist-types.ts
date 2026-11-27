import type { Classification } from '../runs/delegation-ledger.ts';
import type { Provider } from '../runs/external-ledger.ts';
import type { Analysis, Skill } from './domain-packs.ts';
import type { PipelineSettings } from './pipeline-settings.ts';

export type AssistStage = 'ingest' | 'testing' | 'dashboard';
export type AssistProvider = 'gateway' | Provider;
export type AssistDraft =
  | { stage: 'ingest'; settings: PipelineSettings['ingest']; skill: Skill | null }
  | { stage: 'testing'; settings: PipelineSettings['testing'] }
  | { stage: 'dashboard'; views: PipelineSettings['dashboard']; analyses: string[]; definitions: Analysis[] };
export type AssistScope = { stage: AssistStage; vault: string; domain: string; schema: string };
export type AssistAction = 'proposed' | 'refined' | 'invalid' | 'failed' | 'blocked' | 'rejected' | 'accepted' | 'reverted' | 'applied';
export type AssistRevision = { revision: number; action: 'baseline' | 'accepted' | 'reverted'; at: number; draft: AssistDraft };
export type AssistMessage = { conversation: string; instruction: string; reply: string; proposal?: string;
  before?: unknown; after?: unknown };
export type AssistAudit = { action: AssistAction; at: number; provider?: AssistProvider; revision?: number; issue?: string;
  message?: AssistMessage };
export type AssistClassification = { label: Classification; revision: number };
