import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function privatePath(path, isType) {
  const stat = lstatSync(path);
  return isType(stat) && (process.platform === 'win32' || (stat.uid === process.getuid() && !(stat.mode & 0o077)));
}

export function refScanReceipt(commonDir, tree, scannerHash, rules, known) {
  const keyPath = join(commonDir, 'phase0-ref-scan.key');
  const directory = join(commonDir, 'phase0-ref-scan');
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (!privatePath(directory, stat => stat.isDirectory())) return;
    try { writeFileSync(keyPath, randomBytes(32), { flag: 'wx', mode: 0o600 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (!privatePath(keyPath, stat => stat.isFile() && stat.size === 32)) return;
    const key = readFileSync(keyPath);
    if (key.length !== 32) return;

    const mac = (domain, parts) => createHmac('sha256', key).update(JSON.stringify([domain, ...parts])).digest();
    // Include runtime values without retaining their contents or a public hash of them.
    const rulesHash = mac('rules', [process.versions.node, rules, known]).toString('hex');
    const identity = [tree, scannerHash, rulesHash];
    const path = join(directory, identity.join('-'));
    const receipt = mac('clean-tree', identity);
    return {
      hit() {
        try {
          const stat = lstatSync(path);
          return stat.isFile() && stat.size === receipt.length && timingSafeEqual(readFileSync(path), receipt);
        } catch { return false; }
      },
      markClean() {
        const temporary = join(directory, 'pending-' + randomBytes(16).toString('hex'));
        try {
          writeFileSync(temporary, receipt, { flag: 'wx', mode: 0o600 });
          renameSync(temporary, path);
        } catch { /* A cache write failure leaves the full scan result authoritative. */ }
        finally { try { rmSync(temporary, { force: true }); } catch { /* Best-effort cleanup. */ } }
      },
    };
  } catch { return undefined; }
}
