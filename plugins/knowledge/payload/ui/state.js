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
  /** Knowledge bases with a run or index rebuild going on: id → 'create' (1.0.6) | 'run' | 'index'. */
  busy: new Map(),
  /** 1.0.6: why the last 新增知識庫 did not create a knowledge base (shown on the list). */
  listError: null,
  current: null,
  showList: async () => {},
  showKb: async () => {},
  refreshRepos: async () => [],
  restart: async () => {},
  /** 1.0.5: opens a raw file a card cites in 1 原始資料's preview (kb.js sets it): (kbId, { sha256, path, name }). */
  showRaw: null,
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
  // 1.0.6: the per-file outcomes of a ② run; the counts stay whole when the list is cut.
  if (Array.isArray(summary.files)) {
    fitted.filesTotal = summary.filesTotal ?? summary.files.length;
    fitted.emptyTotal = summary.emptyTotal ?? summary.files.filter(item => item?.outcome === 'empty').length;
    fitted.files = summary.files.slice(0, 20);
  }
  while (size(fitted) > viewerLimit && (fitted.rejected.length || fitted.removed.length || fitted.files?.length)) {
    if (fitted.files?.length > 5) fitted.files.pop();
    else if (fitted.rejected.length >= fitted.removed.length && fitted.rejected.length) fitted.rejected.pop();
    else if (fitted.removed.length) fitted.removed.pop();
    else fitted.files.pop();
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

// Stage 5 測試: per knowledge base, the scores of the last runs ({ at, total, matched, failed, processor }), newest
// first. One viewer value for every knowledge base ('bench'), cut to fit; the questions themselves are in the repository.
const benchRuns = {};
const benchKept = 10;

export function benchHistory(id) {
  return Array.isArray(benchRuns[id]) ? benchRuns[id] : [];
}

export async function rememberBench(id, entry) {
  benchRuns[id] = [entry, ...benchHistory(id)].slice(0, benchKept);
  for (const key of Object.keys(benchRuns)) if (app.repos.length && !app.repos.some(repo => repo.id === key)) delete benchRuns[key];
  const value = { ...benchRuns };
  while (size(value) > viewerLimit) {
    const longest = Object.keys(value).sort((a, b) => value[b].length - value[a].length)[0];
    if (!longest || value[longest].length <= 1) { delete value[Object.keys(value).find(key => key !== id) ?? longest]; continue; }
    value[longest] = value[longest].slice(0, -1);
  }
  await app.core.call('viewer.set', { key: 'bench', value: JSON.stringify(value) }).catch(() => {});
}

/** Forgets a knowledge base's 測試 scores (1.0.5): a new knowledge base with the same id starts with no history. */
export async function forgetBench(id) {
  if (!Object.hasOwn(benchRuns, id)) return;
  delete benchRuns[id];
  const value = { ...benchRuns };
  await app.core.call('viewer.set', { key: 'bench', value: JSON.stringify(value) }).catch(() => {});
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
      else if (key === 'bench') for (const [id, runs] of Object.entries(value)) if (Array.isArray(runs)) benchRuns[id] = runs.filter(run => run && typeof run === 'object');
    }
  } catch { /* A first visit has none. */ }
}
