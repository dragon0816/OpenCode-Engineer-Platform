import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { maintenanceFixture } from './maintenance-fixture.ts';

// Field shape: endpoint protection quarantined or changed packaged executables right after extraction.
// A changed binary stops the upgrade before the installed version is touched. Since 1.0.46 OEP ships none of its own
// helpers, so a missing one is only exercised when a release still contains them.
const manifestName = 'config/release.manifest.json';
const jobHelper = 'vendor/oep/oep-job-helper.exe';
const proxyHelper = 'vendor/oep/oep-system-proxy.exe';
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

test('a changed helper fails the upgrade and keeps the installed version; a missing helper is skipped',
  { skip: process.platform !== 'win32', timeout: 600_000 }, () => {
    const fixture = maintenanceFixture();
    try {
      const files = unzipSync(readFileSync(resolve(process.env.OEP_TEST_RELEASE ?? 'dist/OEP-0.0.0-windows-x64.zip')));
      const manifest = JSON.parse(strFromU8(files[manifestName]));
      const shipsHelpers = Boolean(files[jobHelper] && files[proxyHelper]);
      // Any packaged third-party binary is covered by the same inventory check.
      const binary = shipsHelpers ? proxyHelper : Object.keys(files).filter(name => name.endsWith('.exe')).sort()[0];
      assert.ok(binary, 'the release ships at least one executable');
      const [major, minor, patch] = manifest.version.split('.').map(Number);
      // Each ZIP keeps the release manifest's sizes and hashes; only its payload differs, as after a scanner acted.
      const release = (folder: string, version: string, change: (payload: Record<string, Uint8Array>) => void) => {
        const payload = { ...files };
        change(payload);
        const name = `OEP-${version}-windows-x64.zip`;
        const zip = zipSync({ ...payload, [manifestName]: strToU8(JSON.stringify({ ...manifest, version })) }, { level: 0 });
        mkdirSync(join(fixture.root, folder));
        writeFileSync(join(fixture.root, folder, name), zip);
        writeFileSync(join(fixture.root, folder, 'SHA256SUMS'), sha256(zip) + '  ' + name + '\n');
        return join(fixture.root, folder, name);
      };
      const v1 = [major, minor, patch].join('.');
      const v2 = [major, minor, patch + 1].join('.');
      const original = release('original', v1, () => {});
      fixture.run('Install-OEP', ['-Source', original]);
      const pointer = join(fixture.install, 'current.json');
      const before = readFileSync(pointer, 'utf8');
      const oldRoot = join(fixture.install, v1);

      const altered = release('altered', v2, payload => { payload[binary] = strToU8('changed by security software'); });
      const escaped = binary.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
      fixture.run('Upgrade-OEP', ['-Source', altered],
        new RegExp(`【${escaped}】檔案大小或 SHA-256 不符，安全軟體可能已修改或隔離此檔案[\\s\\S]*security software may have changed`));
      assert.equal(readFileSync(pointer, 'utf8'), before, 'the previous version stays selected');
      assert.ok(!existsSync(join(fixture.install, v2)) && !existsSync(join(fixture.install, 'upgrade.active')));
      assert.ok(!existsSync(join(fixture.install, 'upgrade.journal.json')), 'no upgrade started');
      assert.equal(sha256(readFileSync(join(oldRoot, binary))), sha256(files[binary]));
      // The previous version still passes its own inventory check, so it can start.
      fixture.run('Upgrade-OEP', ['-Source', original, '-Repair', '-WhatIf']);

      if (!shipsHelpers) return;
      const quarantined = release('quarantined', v2, payload => { delete payload[jobHelper]; });
      const output = fixture.run('Upgrade-OEP', ['-Source', quarantined]);
      assert.match(output, /helper-missing-after-extract \(possibly quarantined by security software\): vendor\/oep\/oep-job-helper\.exe/);
      assert.equal(JSON.parse(readFileSync(pointer, 'utf8')).version, v2);
      assert.ok(!existsSync(join(fixture.install, v2, jobHelper)) && existsSync(join(fixture.install, v2, proxyHelper)));
    } finally { fixture.cleanup(); }
  });
