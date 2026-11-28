// Adapted from AEP src/common/checkpoints.py, src/workflow/checkpoints.py and checkpoints_sqlite.py.
// Source: dragon0816/agentic-engineering-platform@861d0c0ca0813073f3944d4aff88818980beff2a
import { createHash } from 'node:crypto';
import type { Parameter } from './workflow-definition.ts';
import type { LocalReference } from './reference-ledger.ts';

export type WorkflowLimits = { timeoutMs: number; steps: number; models: number; bytes: number };
export type WorkflowPrompt = { id: string; step: number; title: string; fields: Parameter[]; proposal?: string; summary?: Record<string, unknown> };
export type WorkflowSource = { grant: LocalReference; write: boolean };
export type WorkflowContinuation = {
  version: 1; prompt: WorkflowPrompt; manifest: string; arguments: Record<string, unknown>;
  results: [number, unknown][]; limits: WorkflowLimits; models: number; bytes: number;
  model: string; gateway?: boolean; channel?: string; sources?: WorkflowSource[]; skills?: readonly string[];
};

export const checkpointHash = (value: string) => createHash('sha256').update(value).digest('hex');
