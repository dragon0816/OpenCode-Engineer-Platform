import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { valid, validRange } from 'semver';
import en from '../../apps/web/src/i18n/en.js';
import zhTW from '../../apps/web/src/i18n/zh-TW.js';
import { helpCategories, helpId, helpLanguages, helpPath, helpTerms } from '../../apps/adapter/src/help/format.ts';

const dictionaries = { en, 'zh-TW': zhTW };
export const publicHelp = fileURLToPath(new URL('../../docs/help', import.meta.url));
const webRoot = fileURLToPath(new URL('../../apps/web', import.meta.url));
const byId = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

function webLabels() {
  const keys = new Set();
  const files = [join(webRoot, 'index.html'), ...readdirSync(join(webRoot, 'src'), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && /\.(?:js|html)$/.test(entry.name) && entry.parentPath !== join(webRoot, 'src', 'i18n'))
    .map(entry => join(entry.parentPath, entry.name))];
  for (const file of files) {
    for (const match of readFileSync(file, 'utf8').matchAll(/(["'\x60])([\w-]+(?:\.[\w-]+)+)\1/g)) keys.add(match[2]);
  }
  return keys;
}

function directory(path) {
  if (!lstatSync(path).isDirectory()) throw new Error('Expected a plain help directory.');
}

function compileTopic(source, category, edition, usedInWeb) {
  const sections = /^---\n([\s\S]+?)\n---\n+## en\n([\s\S]+?)\n## zh-TW\n([\s\S]+)$/u.exec(source.replace(/\r\n/g, '\n'));
  if (!sections) throw new Error('Expected front matter followed by en and zh-TW sections.');
  const matter = parse(sections[1], { maxAliasCount: 0 });
  if (!matter || Object.keys(matter).filter(key => key !== 'ui-anchors').sort().join(' ') !== 'applies-to id tags title ui-paths') {
    throw new Error('Invalid front matter fields.');
  }
  const { id, title, tags, 'applies-to': appliesTo, 'ui-paths': paths, 'ui-anchors': anchors } = matter;
  if (anchors !== undefined && (!Array.isArray(anchors) || new Set(anchors).size !== anchors.length ||
      anchors.some(anchor => typeof anchor !== 'string' || !/^ui:[a-z0-9]+(?:-[a-z0-9]+)*$/.test(anchor)))) {
    throw new Error('Invalid GUI anchors.');
  }
  const shortText = value => typeof value === 'string' && value.trim() && value.length <= 160;
  if (typeof id !== 'string' || id.length > 64 || !helpId.test(id) ||
      !title || Object.keys(title).length !== 2 || !helpLanguages.every(lang => shortText(title[lang])) ||
      !Array.isArray(tags) || !tags.length || tags.length > 40 || !tags.every(shortText) ||
      typeof appliesTo !== 'string' || !appliesTo.trim() || !validRange(appliesTo) ||
      !Array.isArray(paths) || paths.length > 40 || paths.some(path => !Array.isArray(path) || !path.length ||
        path.length > 8 || path.some(key => typeof key !== 'string'))) throw new Error('Invalid help metadata.');
  const localizedPaths = {};
  const body = {};
  const terms = {};
  for (const [index, lang] of helpLanguages.entries()) {
    localizedPaths[lang] = paths.map(path => path.map(key => {
      const label = Object.hasOwn(dictionaries[lang], key) && dictionaries[lang][key];
      if (typeof label !== 'string' || !label.trim() || /\{[^}]+\}/.test(label)) {
        throw new Error('Unknown or parameterized ' + lang + ' UI label: ' + key);
      }
      if (!usedInWeb.has(key)) throw new Error('UI label is not used in apps/web: ' + key);
      return label;
    }).join(' → '));
    const used = new Set();
    body[lang] = sections[index + 2].trim().replace(/\{\{path:(\d+)\}\}/g, (_, n) => {
      const path = localizedPaths[lang][Number(n) - 1];
      if (!path) throw new Error('Unknown UI path reference.');
      used.add(path);
      return path;
    });
    if (!body[lang] || used.size !== paths.length) throw new Error('Every UI path needs a reference in each translation.');
    const weights = new Map();
    for (const [value, weight] of [[body[lang], 1], [localizedPaths[lang].join(' '), 2], [tags.join(' '), 4], [title[lang], 6]]) {
      for (const term of helpTerms(value)) weights.set(term, (weights.get(term) ?? 0) + weight);
    }
    terms[lang] = [...weights].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  }
  return { id, title, tags, appliesTo, category, edition, paths: localizedPaths, body, terms, ...(anchors && { anchors }) };
}

export function readHelpTopics(folder, edition) {
  directory(folder);
  const usedInWeb = webLabels();
  const topics = [];
  for (const category of readdirSync(folder).sort()) {
    if (!helpCategories.includes(category)) throw new Error('Help directories must be usage, design or troubleshooting.');
    const group = join(folder, category);
    directory(group);
    for (const name of readdirSync(group).sort()) {
      const path = join(group, name);
      const file = lstatSync(path);
      if (!name.endsWith('.md') || !file.isFile() || file.nlink !== 1 || file.size > 32_768 || topics.length >= 256) {
        throw new Error('Help topics must be plain, bounded Markdown files.');
      }
      let topic;
      try { topic = compileTopic(readFileSync(path, 'utf8'), category, edition, usedInWeb); }
      catch (error) {
        if (edition === 'company') throw new Error('Invalid company help topic.');
        throw new Error(name + ': ' + error.message);
      }
      if (name !== topic.id + '.md') throw new Error('A help filename must match its topic ID.');
      topics.push(topic);
    }
  }
  if (!topics.length) throw new Error('The help directory has no topics.');
  return topics;
}

export function buildHelp(release, publicFolder = publicHelp) {
  if (!valid(release)) throw new Error('Invalid help release version.');
  return mergeHelp({ format: 1, release, edition: 'public', topics: readHelpTopics(publicFolder, 'public') });
}

export function mergeHelp(bundle, companyTopics = []) {
  if (bundle.edition !== 'public' || !bundle.topics.every(topic => topic.edition === 'public') ||
      !companyTopics.every(topic => topic.edition === 'company')) throw new Error('Invalid help edition.');
  const topics = [...bundle.topics, ...companyTopics].sort(byId);
  if (new Set(topics.map(topic => topic.id)).size !== topics.length) throw new Error('Duplicate help topic ID.');
  return { ...bundle, edition: companyTopics.length ? 'company' : 'public', topics };
}

if (import.meta.main) {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const output = join(root, '.phase0', helpPath);
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(buildHelp(version)) + '\n');
}
