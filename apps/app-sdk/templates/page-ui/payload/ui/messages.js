// The page's own strings, one catalogue per OEP language. They are JavaScript modules, not JSON files: the page's CSP
// (connect-src 'none') does not let it fetch files, while modules load as scripts.
export const catalogs = {
  en: {
    title: 'Page UI Example',
    intro: 'This page runs in its own frame and talks to OEP only through the page bridge.',
    nameLabel: 'Your name',
    run: 'Run greeting',
    running: 'Running…',
    remembered: 'OEP remembers the last name for you: {name}',
    failed: 'The greeting did not run: {message}',
  },
  'zh-TW': {
    title: '自訂頁面範例',
    intro: '這個頁面在自己的隔離框中執行，只透過頁面橋接與 OEP 溝通。',
    nameLabel: '你的名字',
    run: '執行問候',
    running: '執行中…',
    remembered: 'OEP 會為你記住上次的名字：{name}',
    failed: '問候沒有執行：{message}',
  },
};

/** message(locale, key, { name }) with the same {name} placeholders as OEP's own catalogues; English is the fallback. */
export function message(locale, key, values = {}) {
  const text = catalogs[locale]?.[key] ?? catalogs.en[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (match, name) => Object.hasOwn(values, name) ? String(values[name]) : match);
}
