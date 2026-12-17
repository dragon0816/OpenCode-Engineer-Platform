// The page's own strings (design §0: the Application owns its UI strings). One catalogue per OEP language, as
// JavaScript modules: the page's CSP (connect-src 'none') does not let it fetch JSON, while modules load as scripts.
import en from './i18n/en.js';
import zhTW from './i18n/zh-TW.js';

const catalogs = { en, 'zh-TW': zhTW };
let current = 'zh-TW';

export function setLocale(locale) { current = Object.hasOwn(catalogs, locale) ? locale : 'en'; }
export const locale = () => current;

/** t('key', { name }) with the same {name} placeholders as OEP's own catalogues; English is the fallback. */
export function t(key, values = {}) {
  const text = catalogs[current]?.[key] ?? catalogs.en[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (match, name) => Object.hasOwn(values, name) ? String(values[name]) : match);
}

/** A text with one element in it: slot('raw.using', 'processor', select) → ['用 ', select, ' 處理']. */
export function slot(key, name, element) {
  const marker = '\u0000';
  return t(key, { [name]: marker }).split(marker).flatMap((part, index) => index ? [element, part] : [part]).filter(part => part !== '');
}
