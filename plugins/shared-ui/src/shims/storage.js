// Injected by the build for every bare `localStorage` in the builder modules: opaque frames have no storage, so the page
// keeps its choices in viewer.* (per Application, design §2.4). Reads come from the copy loaded at start; writes go to
// OEP in the background through the sink main.js connects. The language preference stays local: the host sends it.
// This module imports nothing, because i18n.js reads localStorage while the bundle starts.
let sink;

class ViewerStorage {
  #values = new Map();
  #local = new Map();
  connect(next, entries) {
    sink = next;
    for (const [key, value] of Object.entries(entries ?? {})) this.#values.set(key, String(value));
  }
  get length() { return this.#values.size + this.#local.size; }
  key(index) { return [...this.#values.keys(), ...this.#local.keys()][index] ?? null; }
  getItem(key) { return this.#local.get(key) ?? this.#values.get(key) ?? null; }
  setItem(key, value) {
    const text = String(value);
    if (key === 'oep.locale') { this.#local.set(key, text); return; }
    if (this.#values.get(key) === text) return;
    this.#values.set(key, text);
    if (key.length <= 128 && text.length <= 4096) sink?.('viewer.set', { key, value: text });
  }
  removeItem(key) {
    this.#local.delete(key);
    if (this.#values.delete(key)) sink?.('viewer.delete', { key });
  }
  clear() { for (const key of [...this.#values.keys()]) this.removeItem(key); this.#local.clear(); }
}

export const localStorage = new ViewerStorage();
