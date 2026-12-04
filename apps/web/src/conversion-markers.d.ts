export function markdownLines(markdown: string): IterableIterator<{
  lines: string[]; index: number; line: string; offset: number; fenced: boolean; openingFence?: string; closingFence: boolean;
}>;
export function conversionMarkers(markdown: string): IterableIterator<{ locator: string; start: number; end: number }>;
export function escapeSourceMarkers(markdown: string, closeFence: boolean): string;
export function stripConversionMarkers(markdown: string): string;
