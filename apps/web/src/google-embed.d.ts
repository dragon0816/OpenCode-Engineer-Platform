export type GoogleEmbed = { kind: 'slides' | 'document' | 'spreadsheet' | 'drive'; id: string; published: boolean; embed: string; open: string };
export function googleEmbed(value: string): GoogleEmbed | undefined;
