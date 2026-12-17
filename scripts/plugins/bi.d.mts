import type { packPlugin } from './package.mjs';

type Packed = ReturnType<typeof packPlugin>;
export declare const biArtifact: string;
export declare const kbSourcesArtifact: string;
export declare const biLegacyArtifact: string;
export declare const kbSourcesLegacyArtifact: string;
export declare function packBiPlugin(options?: { legacy?: boolean }): Promise<Packed>;
export declare function packKbSourcesPlugin(options?: { legacy?: boolean }): Promise<Packed>;
export declare function writeBiPlugin(output: string, bytes: Uint8Array, artifact?: string): string;
export declare const frozenBi: { id: string; version: string; file: string; size: number; sha256: string; builtFrom: string;
  upstreamEntries: Record<string, string> };
export declare function frozenBiPlugin(): Packed;
