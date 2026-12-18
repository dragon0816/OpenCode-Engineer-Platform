export declare const upstreamBlockingHits: string[];
export declare const pdfVendorNames: readonly ('pdf.mjs' | 'pdf-worker.js')[];
export declare function upstreamReleaseText(path: string, bytes?: Uint8Array, pdfDigests?: Record<string, string>): boolean;
export declare function upstreamPackageEntry(path: string, bytes?: Uint8Array, pdfDigests?: Record<string, string>): boolean;
export declare const pdfjsBuildNames: readonly ('pdf.min.mjs' | 'pdf.worker.min.mjs')[];
export declare function scanReleaseEntry(path: string, bytes: Uint8Array, options?: { secrets?: string[]; pdfDigests?: Record<string, string>; packages?: string[] }): void;
