import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { HttpError } from '../http/errors.ts';
import { projectRootDirectory } from './assistant-project-folders.ts';
import { projectRepoName } from './project-repository.ts';

const folderNameLimit = 80;
const windowsDevice = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$) *(?:\.|$)/i;
const trimName = (text: string) => text.replace(/^[ .]+|[ .]+$/g, '');
const limitName = (text: string, limit: number) => text.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '');

function folderName(text: string) {
  const name = trimName(limitName(trimName(text.normalize('NFC').replace(/[<>:"/\\|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '')),
    folderNameLimit));
  return windowsDevice.test(name) ? '' : name;
}

export type ProjectLocale = 'en' | 'zh-TW';
export const defaultProjectsRoot = () => join(homedir(), 'Documents', 'OEP Projects');

function datedProjectName(locale: ProjectLocale) {
  const date = new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  return `${locale === 'zh-TW' ? '新專案' : 'New project'} ${date}`;
}

export function automaticProjectPath(dataRoot: string, configuredRoot: string | null, locale: ProjectLocale,
  projectName: string, assistantName: string, repositoryUrl?: string) {
  const root = projectRootDirectory(configuredRoot ?? defaultProjectsRoot(), dataRoot, configuredRoot === null);
  const source = repositoryUrl ? projectRepoName(repositoryUrl) : projectName || assistantName;
  const name = folderName(source) || datedProjectName(locale);
  let existing: string[];
  try { existing = root.exists ? readdirSync(root.path) : []; }
  catch { throw new HttpError(400, 'projects-root-invalid'); }
  const taken = new Set(existing.map(entry => entry.normalize('NFC').toLowerCase()));
  let candidate = name;
  for (let index = 2; taken.has(candidate.toLowerCase()); index++) {
    const suffix = ` ${index}`;
    candidate = trimName(limitName(name, folderNameLimit - suffix.length)) + suffix;
  }
  return { path: join(root.path, candidate), root };
}

export function defaultProjectAssistant(locale: ProjectLocale, projectName: string, path: string, names: readonly string[], repositoryUrl?: string) {
  const base = limitName(projectName || (repositoryUrl ? projectRepoName(repositoryUrl) : basename(path).replace(/\.git$/i, '')), 60).trim();
  const name = locale === 'zh-TW' ? (base ? `${base} Coding 智能體` : '專案 Coding 智能體') : (base ? `${base} Coding Assistant` : 'Project Coding Assistant');
  const taken = new Set(names.map(entry => entry.trim().toLowerCase()));
  let candidate = name;
  for (let index = 2; taken.has(candidate.toLowerCase()); index++) candidate = `${name} ${index}`;
  return candidate;
}
