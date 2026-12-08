// New items in the desktop shell: the taskbar overlay count, the tray tooltip and Windows
// notifications for new important items. Kept free of Electron imports so it runs under plain Node.
import type { Text } from './text.ts';

type Localized = string | Readonly<Record<string, string>>;
export type AttentionTarget =
  | { view: 'review' }
  | { view: 'capabilities'; tab: 'workflows'; workflow?: string }
  | { view: 'session'; session: string; assistant: string; workspace: string }
  | { view: 'plugin'; plugin: string };
export type AttentionAlert =
  | { kind: 'plugin'; plugin: string; name: Localized; important: number; failed: number; target: AttentionTarget }
  | { kind: 'approval'; count: number; target: AttentionTarget };
export type AttentionUpdate = { badges: boolean; total: number; important: number; alerts: AttentionAlert[] };

export type AttentionDeps = {
  text: Text;
  locale: string;
  // A count of 0 removes the overlay.
  setOverlay: (count: number, description: string) => void;
  setTooltip: (text: string) => void;
  // Shows a Windows notification with a title only; onClick opens the item.
  notify: (title: string, onClick: () => void) => void;
  locked: () => boolean;
  // The owner is looking at the OEP window already, where the 新訊息 button shows the items.
  focused: () => boolean;
  openItem: (fragment: string) => void;
};

const count = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 1_000_000;
const text = (value: unknown, max = 200) => typeof value === 'string' && value.length > 0 && value.length <= max;
const exact = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).sort().join() === [...keys].sort().join();
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function target(value: unknown): AttentionTarget | undefined {
  if (!record(value)) return;
  if (value.view === 'review' && exact(value, ['view'])) return { view: 'review' };
  if (value.view === 'plugin' && exact(value, ['view', 'plugin']) && text(value.plugin, 120)) return { view: 'plugin', plugin: value.plugin as string };
  // The Applications rename (DECISIONS 2026-12-08): a newer service may name the target an Application. For one
  // release both shapes open the same page, because the shell and the service can briefly differ during an update.
  if (value.view === 'application' && exact(value, ['view', 'application']) && text(value.application, 120)) {
    return { view: 'plugin', plugin: value.application as string };
  }
  if (value.view === 'capabilities' && value.tab === 'workflows' && (exact(value, ['view', 'tab']) ||
      exact(value, ['view', 'tab', 'workflow']) && text(value.workflow))) {
    return value.workflow ? { view: 'capabilities', tab: 'workflows', workflow: value.workflow as string } : { view: 'capabilities', tab: 'workflows' };
  }
  if (value.view === 'session' && exact(value, ['view', 'session', 'assistant', 'workspace']) &&
      text(value.session, 80) && text(value.assistant, 80) && text(value.workspace, 80)) {
    return { view: 'session', session: value.session as string, assistant: value.assistant as string, workspace: value.workspace as string };
  }
}

function localized(value: unknown): Localized | undefined {
  if (text(value)) return value as string;
  if (!record(value) || !Object.values(value).length || !Object.values(value).every(entry => text(entry))) return;
  return value as Record<string, string>;
}

// The service is trusted, but the shell still accepts only the expected shape.
export function attentionUpdate(value: unknown): AttentionUpdate | undefined {
  if (!record(value) || !exact(value, ['badges', 'total', 'important', 'alerts']) || typeof value.badges !== 'boolean' ||
      !count(value.total) || !count(value.important) || !Array.isArray(value.alerts) || value.alerts.length > 20) return;
  const alerts: AttentionAlert[] = [];
  for (const alert of value.alerts) {
    if (!record(alert)) return;
    const destination = target(alert.target);
    if (!destination) return;
    if (alert.kind === 'plugin' && exact(alert, ['kind', 'plugin', 'name', 'important', 'failed', 'target']) && text(alert.plugin, 120) &&
        localized(alert.name) && count(alert.important) && count(alert.failed)) {
      alerts.push({ kind: 'plugin', plugin: alert.plugin as string, name: localized(alert.name)!, important: alert.important as number,
        failed: alert.failed as number, target: destination });
    } else if (alert.kind === 'approval' && exact(alert, ['kind', 'count', 'target']) && count(alert.count)) {
      alerts.push({ kind: 'approval', count: alert.count as number, target: destination });
    } else return;
  }
  return { badges: value.badges, total: value.total as number, important: value.important as number, alerts };
}

// The workbench opens #attention=<target> without reloading (see apps/web/src/attention.js).
export const attentionFragment = (destination: AttentionTarget) => 'attention=' + encodeURIComponent(JSON.stringify(destination));

const format = (template: string, values: Record<string, string | number>) =>
  template.replace(/\{(\w+)\}/g, (match, name: string) => Object.hasOwn(values, name) ? String(values[name]) : match);

export class DesktopAttention {
  #deps: AttentionDeps;
  #held: { title: string; fragment: string }[] = [];

  constructor(deps: AttentionDeps) {
    this.#deps = deps;
  }

  #name(value: Localized) {
    if (typeof value === 'string') return value;
    const zh = /^zh/i.test(this.#deps.locale);
    return (zh ? value['zh-TW'] : value.en) ?? Object.values(value)[0];
  }

  // Titles name the source and a count only, never document text or event data.
  #notices(alert: AttentionAlert) {
    const { text } = this.#deps;
    const fragment = attentionFragment(alert.target);
    if (alert.kind === 'approval') return [{ title: format(text.attentionApprovals, { count: alert.count }), fragment }];
    const name = this.#name(alert.name);
    return [
      ...alert.important ? [{ title: format(text.attentionImportant, { name, count: alert.important }), fragment }] : [],
      ...alert.failed ? [{ title: format(text.attentionFailed, { name, count: alert.failed }), fragment }] : [],
    ];
  }

  #show(notice: { title: string; fragment: string }) {
    if (this.#deps.focused()) return;
    // Nothing appears on the lock screen; notices wait until the owner unlocks the computer.
    if (this.#deps.locked()) {
      if (!this.#held.some(held => held.title === notice.title)) this.#held = [...this.#held, notice].slice(-5);
      return;
    }
    this.#deps.notify(notice.title, () => this.#deps.openItem(notice.fragment));
  }

  update(value: unknown) {
    const update = attentionUpdate(value);
    if (!update) return;
    const shown = update.badges ? update.total : 0;
    const label = shown ? format(this.#deps.text.attentionCount, { count: shown }) : this.#deps.text.tooltip;
    this.#deps.setOverlay(shown, label);
    this.#deps.setTooltip(label);
    for (const alert of update.alerts) for (const notice of this.#notices(alert)) this.#show(notice);
  }

  unlocked() {
    const held = this.#held;
    this.#held = [];
    for (const notice of held) this.#show(notice);
  }
}
