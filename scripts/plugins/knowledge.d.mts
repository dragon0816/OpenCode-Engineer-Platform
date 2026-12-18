import type { packPlugin } from './package.mjs';

export declare const knowledgeArtifact: string;
export declare function packKnowledgePlugin(): ReturnType<typeof packPlugin>;
export declare function testKnowledgePlugin(): void;
/** Copies pdf.js from node_modules into the page's ui/vendor/pdfjs folder; returns that folder. */
export declare function vendorPdfjs(): string;
/** pdfjs-dist's build files the page carries, by vendored name (pdf.min.mjs, pdf.worker.min.mjs). */
export declare function pdfjsBuildFiles(): Record<string, Buffer>;
/** Copies pdfjs-dist's LICENSE into payload/licenses/pdfjs-LICENSE.md; returns that path. */
export declare function licensePdfjs(): string;
export declare const knowledgeUi: { entry: string; bridge: string; minHeight: number };
export declare function withUi(manifest: Record<string, unknown>, hasUi?: boolean): Record<string, unknown>;
