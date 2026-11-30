import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { WebStore } from '../../apps/adapter/src/runs/web-store.ts';

function database(t: TestContext) {
  const scratch = resolve('.phase0/tmp');
  mkdirSync(scratch, { recursive: true });
  const directory = mkdtempSync(join(scratch, 'pr-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, 'web.sqlite');
}

test('a fresh install shows external helpers and Workflows by default', (t) => {
  const store = new WebStore(database(t));
  try { assert.deepEqual(store.previewSettings(), ['externalAgents', 'workflows']); }
  finally { store.close(); }
});

test('an existing install with no saved preview choice picks up the new defaults', (t) => {
  const file = database(t);
  const old = new WebStore(file);
  try { old.saveWorkbenchSetting({ name: 'sidebarExpanded', value: false }); }
  finally { old.close(); }
  const upgraded = new WebStore(file);
  try {
    assert.equal(upgraded.workbenchSettings().sidebarExpanded, false);
    assert.deepEqual(upgraded.previewSettings(), ['externalAgents', 'workflows']);
  } finally { upgraded.close(); }
});

test('an upgrade keeps the other saved previews and always turns external helpers on', (t) => {
  const file = database(t);
  for (const saved of [['workflows'], []]) {
    const old = new WebStore(file);
    try { old.savePreviewSettings(saved); }
    finally { old.close(); }
    const upgraded = new WebStore(file);
    // External helpers are no longer a preview toggle, so an older saved opt-out does not hide them.
    try { assert.deepEqual(upgraded.previewSettings(), ['externalAgents', ...saved]); }
    finally { upgraded.close(); }
  }
});
