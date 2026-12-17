import type { packPlugin } from './package.mjs';

export declare const knowledgeArtifact: string;
export declare function packKnowledgePlugin(): ReturnType<typeof packPlugin>;
export declare function testKnowledgePlugin(): void;
export declare const knowledgeUi: { entry: string; bridge: string; minHeight: number };
export declare function withUi(manifest: Record<string, unknown>, hasUi?: boolean): Record<string, unknown>;
