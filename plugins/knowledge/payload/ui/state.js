// Shared page state. main.js fills in core and the navigation functions; list.js and kb.js read and change the rest.
export const app = {
  core: null,
  screen: 'loading',
  git: 'found',
  /** repo.list rows: { id, title, about, created, head: { id, time, kind } | null, remote: { repositoryId } | null } */
  repos: [],
  /** Per knowledge base, what the page last learned from its index: { head, cards, raw }. */
  summaries: new Map(),
  /** Per knowledge base, the last run's summary (kept with viewer.* so it survives a reload). */
  lastRuns: new Map(),
  /** Knowledge bases with a run or index rebuild going on: id → 'run' | 'index'. */
  busy: new Map(),
  current: null,
  showList: async () => {},
  showKb: async () => {},
  refreshRepos: async () => [],
  restart: async () => {},
};

// viewer.* keeps 64 text values of at most 4 KiB (UTF-8) for each person (APPLICATION_SELF_CONTAINED_UI §2.5); a long
// list of rejected files is cut to what fits, and the page says how many more there were.
const viewerLimit = 4000;
const size = value => new TextEncoder().encode(JSON.stringify(value)).length;
const parse = text => { try { return typeof text === 'string' ? JSON.parse(text) : null; } catch { return null; } };

export async function rememberSummaries() {
  const value = Object.fromEntries([...app.summaries].filter(([id]) => app.repos.some(repo => repo.id === id)));
  while (size(value) > viewerLimit && Object.keys(value).length) delete value[Object.keys(value)[0]];
  await app.core.call('viewer.set', { key: 'summaries', value: JSON.stringify(value) }).catch(() => {});
}

export async function rememberLast(id, summary) {
  const fitted = { ...summary, rejected: [...(summary.rejected ?? [])], removed: [...(summary.removed ?? [])] };
  fitted.rejectedTotal = summary.rejectedTotal ?? fitted.rejected.length;
  fitted.removedTotal = summary.removedTotal ?? fitted.removed.length;
  // Links in picked folders core did not follow (input/staging.json): a few names are enough to find them.
  const skipped = Array.isArray(summary.skipped) ? summary.skipped.map(String) : [];
  fitted.skippedTotal = summary.skippedTotal ?? skipped.length;
  fitted.skipped = skipped.slice(0, 10);
  delete fitted.index;
  while (size(fitted) > viewerLimit && (fitted.rejected.length || fitted.removed.length)) {
    if (fitted.rejected.length >= fitted.removed.length) fitted.rejected.pop();
    else fitted.removed.pop();
  }
  app.lastRuns.set(id, fitted);
  await app.core.call('viewer.set', { key: 'last:' + id, value: JSON.stringify(fitted) }).catch(() => {});
}

// Per knowledge base, what the person chose for it on this computer (1.0.1): { processor, autoPush, lastPush }. One
// viewer value for every knowledge base ('settings'), so 64 values are never used up by many knowledge bases.
const settings = {};

export function kbSettings(id) {
  return settings[id] ?? {};
}

export async function rememberSettings(id, change) {
  settings[id] = { ...settings[id], ...change };
  for (const key of Object.keys(settings)) if (app.repos.length && !app.repos.some(repo => repo.id === key)) delete settings[key];
  const value = { ...settings };
  while (size(value) > viewerLimit && Object.keys(value).length > 1) delete value[Object.keys(value).find(key => key !== id)];
  await app.core.call('viewer.set', { key: 'settings', value: JSON.stringify(value) }).catch(() => {});
}

export async function forgetLast(id) {
  app.lastRuns.delete(id);
  await app.core.call('viewer.delete', { key: 'last:' + id }).catch(() => {});
}

export async function recall() {
  try {
    const { values } = await app.core.call('viewer.list');
    for (const [key, text] of Object.entries(values ?? {})) {
      const value = parse(text);
      if (!value || typeof value !== 'object') continue;
      if (key === 'summaries') for (const [id, summary] of Object.entries(value)) app.summaries.set(id, summary);
      else if (key.startsWith('last:')) app.lastRuns.set(key.slice(5), value);
      else if (key === 'settings') for (const [id, chosen] of Object.entries(value)) if (chosen && typeof chosen === 'object') settings[id] = chosen;
    }
  } catch { /* A first visit has none. */ }
}
