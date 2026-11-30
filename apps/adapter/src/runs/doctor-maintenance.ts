import { closeSync, fstatSync, lstatSync, opendirSync, openSync, readSync, statfsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Doctor } from './doctor.ts';

export function plainPath(path: string) {
  for (let entry = resolve(path); ; entry = dirname(entry)) {
    if (lstatSync(entry).isSymbolicLink()) throw new Error('doctor-reparse-path');
    if (dirname(entry) === entry) return;
  }
}

function readKnown(path: string, max: number, tail = false) {
  try {
    plainPath(path);
    const original = lstatSync(path);
    if (!original.isFile() || !tail && original.size > max) return;
    const descriptor = openSync(path, 'r');
    try {
      const current = fstatSync(descriptor);
      if (!current.isFile() || current.ino !== original.ino || current.dev !== original.dev || current.size !== original.size) return;
      const bytes = Buffer.alloc(Math.min(current.size, max));
      const offset = current.size - bytes.length;
      const count = readSync(descriptor, bytes, 0, bytes.length, offset);
      return { text: bytes.subarray(0, count).toString('utf8'), at: Math.trunc(current.mtimeMs) };
    } finally { closeSync(descriptor); }
  } catch { /* Missing or inaccessible maintenance files are unknown. */ }
}

function space(path: string | undefined) {
  if (!path) return;
  try {
    plainPath(path);
    const volume = statfsSync(path, { bigint: true });
    const gib = volume.bavail * volume.bsize / 1073741824n;
    return gib < 1 ? 'under-1GiB' : gib < 10 ? '1-10GiB' : gib < 50 ? '10-50GiB' : 'over-50GiB';
  } catch { /* Unavailable volume. */ }
}

const knownFailures: readonly [RegExp, string][] = [
  [/另一項.*維護|維護作業鎖|執行的 OEP|其他 OpenCode/, 'service-lock'],
  [/SHA-256|發行清單|ZIP/, 'release-verification'],
  [/空間|磁碟/, 'disk'], [/備份/, 'backup'], [/遷移/, 'migration'],
  [/比對|核對/, 'reconciliation'], [/啟用|捷徑/, 'activation'], [/回退|回復/, 'rollback'], [/路徑|權限/, 'path-permission'],
];
const maintenanceLine = /^(\d{4}-\d\d-\d\dT[0-9:.]+Z) (.*)$/u;
function eventsFrom(path: string) {
  return readKnown(path, 128 * 1024, true)?.text.split(/\r?\n/).slice(-200).flatMap(line => {
    const match = maintenanceLine.exec(line);
    if (!match) return [];
    const at = Date.parse(match[1]);
    if (!Number.isFinite(at)) return [];
    const success = /^(INSTALL|UPGRADE|ROLLBACK|BACKUP|RESTORE|UNINSTALL) OK\b/.exec(match[2]);
    const code = success ? success[1].toLowerCase() + '-ok' : knownFailures.find(([pattern]) => pattern.test(match[2]))?.[1] ?? 'unknown';
    return [{ at, code }];
  }) ?? [];
}

function backupManifest(root: string) {
  plainPath(root);
  const directory = opendirSync(root);
  let latest: string | undefined;
  let scanned = 0;
  try {
    for (let entry = directory.readSync(); entry; entry = directory.readSync()) {
      if (++scanned > 512) return;
      if (entry.isDirectory() && /^OEP-backup-\d{8}T\d{13}Z-[a-f0-9]{32}$/.test(entry.name) && (!latest || entry.name > latest)) {
        latest = entry.name;
      }
    }
  } finally { directory.closeSync(); }
  if (!latest) return { found: false };
  const manifest = readKnown(join(root, latest, 'backup.manifest.json'), 4096, true);
  if (manifest) return { found: true, at: manifest.at };
}

export function maintenanceReaders(doctor: Doctor, dataRoot: string, installRoot?: string, backupRoot?: string) {
  const events = () => [
    ...eventsFrom(join(dataRoot, 'maintenance.log')),
    ...installRoot ? eventsFrom(join(installRoot, 'maintenance.log')) : [],
  ].sort((a, b) => b.at - a.at);
  doctor.maintenanceEvents(events);
  doctor.readFrom('maintenance', () => {
    const last = events()[0];
    const journal = installRoot ? readKnown(join(installRoot, 'upgrade.journal.json'), 128 * 1024) : undefined;
    const startup = readKnown(join(dataRoot, 'web', 'startup-failed'), 1024);
    let change;
    let startupStage: unknown;
    try { if (journal) change = JSON.parse(journal.text); } catch { /* No reliable journal. */ }
    try { if (startup) startupStage = JSON.parse(startup.text)?.stage; } catch { /* Older or unreadable marker. */ }
    const successful = last?.code.endsWith('-ok');
    const reason = successful ? undefined : last?.code;
    const phase = change?.state ?? change?.phase;
    return { status: reason && reason !== 'unknown' ? 'degraded' :
      successful || phase === 'committed' || phase === 'rolledBack' ? 'ok' : 'unknown', reason,
    at: last?.at ?? journal?.at ?? null,
    values: { phase, rolledBack: phase ? phase === 'rolledBack' : undefined,
      from: change?.previous?.version, to: change?.next?.version, startupStage } };
  });
  doctor.readFrom('backups', () => {
    const dataSpace = space(dataRoot);
    const installSpace = space(installRoot);
    const backupSpace = space(backupRoot);
    const reason = [dataSpace, installSpace, backupSpace].includes('under-1GiB') ? 'disk' : undefined;
    let manifest: ReturnType<typeof backupManifest>;
    try { if (backupRoot) manifest = backupManifest(backupRoot); } catch { /* Missing or inaccessible destination. */ }
    // A recent log event and the manifest are independent evidence. Neither proves a particular backup was verified.
    return { status: reason ? 'degraded' : 'unknown', reason, at: manifest?.at,
      values: { dataSpace, installSpace, backupSpace, manifestFound: manifest?.found } };
  });
}
