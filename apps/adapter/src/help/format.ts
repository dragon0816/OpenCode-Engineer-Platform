export const helpPath = 'help/v1.json';
export const helpLanguages = ['en', 'zh-TW'] as const;
export const helpCategories = ['usage', 'design', 'troubleshooting'] as const;
export const helpId = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type HelpLanguage = typeof helpLanguages[number];
export type HelpText = Record<HelpLanguage, string>;
export type HelpTopic = {
  id: string;
  title: HelpText;
  tags: string[];
  appliesTo: string;
  category: typeof helpCategories[number];
  edition: 'public' | 'company';
  paths: Record<HelpLanguage, string[]>;
  anchors?: string[];
  body: HelpText;
  terms: Record<HelpLanguage, [string, number][]>;
};
export type HelpBundle = { format: 1; release: string; edition: HelpTopic['edition']; topics: HelpTopic[] };

export function helpTerms(text: string) {
  const terms: string[] = [];
  for (const match of text.normalize('NFKC').toLowerCase().matchAll(/\p{Script=Han}+|[a-z0-9]+/gu)) {
    const word = match[0];
    if (/^\p{Script=Han}/u.test(word)) {
      const chars = Array.from(word);
      if (chars.length === 1) terms.push(word);
      for (let i = 1; i < chars.length; i++) terms.push(chars[i - 1] + chars[i]);
    } else if (!/^(?:a|an|the|i|oep|how|do|to|and|with|for|in|of|it|is|can|my|on)$/.test(word)) {
      terms.push(word);
    }
  }
  return new Set(terms);
}
