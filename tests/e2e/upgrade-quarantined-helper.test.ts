import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { maintenanceFixture } from './maintenance-fixture.ts';

// Field shape: endpoint protection quarantined or changed OEP's packaged helper executables right after extraction.
// A changed helper stops the upgrade before the installed version is touched; a missing one is skipped.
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
      assert.ok(files[jobHelper] && files[proxyHelper], 'the release ships both helpers');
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

      const altered = release('altered', v2, payload => { payload[proxyHelper] = strToU8('changed by security software'); });
      fixture.run('Upgrade-OEP', ['-Source', altered],
        /【vendor\/oep\/oep-system-proxy\.exe】檔案大小或 SHA-256 不符，安全軟體可能已修改或隔離此檔案[\s\S]*security software may have changed/);
      assert.equal(readFileSync(pointer, 'utf8'), before, 'the previous version stays selected');
      assert.ok(!existsSync(join(fixture.install, v2)) && !existsSync(join(fixture.install, 'upgrade.active')));
      assert.ok(!existsSync(join(fixture.install, 'upgrade.journal.json')), 'no upgrade started');
      assert.equal(sha256(readFileSync(join(oldRoot, proxyHelper))), sha256(files[proxyHelper]));
      // The previous version still passes its own inventory check, so it can start.
      fixture.run('Upgrade-OEP', ['-Source', original, '-Repair', '-WhatIf']);

      const quarantined = release('quarantined', v2, payload => { delete payload[jobHelper]; });
      const output = fixture.run('Upgrade-OEP', ['-Source', quarantined]);
      assert.match(output, /helper-missing-after-extract \(possibly quarantined by security software\): vendor\/oep\/oep-job-helper\.exe/);
      assert.equal(JSON.parse(readFileSync(pointer, 'utf8')).version, v2);
      assert.ok(!existsSync(join(fixture.install, v2, jobHelper)) && existsSync(join(fixture.install, v2, proxyHelper)));
    } finally { fixture.cleanup(); }
  });
