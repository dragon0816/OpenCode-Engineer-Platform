export const defaultDocumentRoot = '.oep';
export const docsHistoryRoot = 'docs/history';
export const projectDocumentNames = ['HANDOFF', 'TASKS', 'DECISIONS', 'PLAN', 'ARCHITECTURE', 'REQUIREMENTS'] as const;
export type ProjectDocumentName = (typeof projectDocumentNames)[number];
export const validDocumentRoot = (root: unknown): root is string => root === defaultDocumentRoot || root === 'docs';

export function reservedDocumentPath(path: string, roots: readonly string[] = [defaultDocumentRoot]) {
  const normalized = path.replaceAll('\\', '/').toLowerCase();
  if (/(?:^|\/)\.oep(?:\/|$)/.test(normalized)) return true;
  return roots.some(root => {
    if (root === docsHistoryRoot) return normalized === root || normalized.startsWith(root + '/');
    if (!normalized.startsWith(root + '/')) return false;
    const tail = normalized.slice(root.length + 1);
    return /^(?:history(?:\/|$)|staging-[a-f\d]+\.tmp$)/.test(tail) ||
      projectDocumentNames.some(name => tail === name.toLowerCase() + '.md');
  });
}
