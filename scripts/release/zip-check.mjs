// Release ZIPs must extract with Windows tar.exe on any system code page. tar converts each entry name to the active
// code page, so a name it cannot represent is skipped with "Archive entry has empty or unreadable filename" and setup
// falls back to the much slower .NET extraction. Entry names are therefore printable ASCII without folder entries.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** The entry names that would not extract with tar on every code page. */
export function tarUnfriendlyNames(names) {
  return names.filter((name) => !/^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(name) || name.endsWith('/') ||
    name.split('/').some((part) => !part || part === '.' || part === '..'));
}

/**
 * Lists `zipPath` with Windows tar the way setup extracts it. Returns undefined when tar.exe is not available, and
 * otherwise whether it listed exactly `names` without errors.
 */
export function windowsTarLists(zipPath, names, systemRoot = process.env.SystemRoot) {
  const tar = systemRoot && join(systemRoot, 'System32', 'tar.exe');
  if (process.platform !== 'win32' || !tar || !existsSync(tar)) return undefined;
  const result = spawnSync(tar, ['--options', 'zip:hdrcharset=UTF-8', '-tf', zipPath],
    { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  const listed = (result.stdout ?? '').split(/\r?\n/).filter(Boolean);
  const expected = [...names].sort();
  return result.status === 0 && !(result.stderr ?? '').trim() && listed.length === expected.length &&
    [...listed].sort().every((name, i) => name === expected[i]);
}

/** Throws a Chinese error (shown by the release build) when an entry name is not tar-friendly. */
export function assertTarFriendlyNames(names) {
  const unfriendly = tarUnfriendlyNames(names);
  if (unfriendly.length) throw new Error('發行 ZIP 的檔名必須是可列印的 ASCII，Windows tar 才能在所有地區設定解開：' + unfriendly.slice(0, 5).join(', '));
}

/** Throws a Chinese error unless `zipPath` has tar-friendly names and, where tar.exe exists, lists cleanly with it. */
export function assertTarFriendly(zipPath, names) {
  assertTarFriendlyNames(names);
  if (windowsTarLists(zipPath, names) === false) throw new Error('Windows tar.exe 無法完整列出發行 ZIP。');
}
