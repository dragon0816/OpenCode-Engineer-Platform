import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BrowserOperateError, classifyUrl, parseBrowserScript, parseOrigin, safeUrl, substitute, waitPattern }
  from '../../apps/adapter/src/runs/browser-operate.ts';

const crm = 'https://crm.example.test';
const sso = 'https://sso.example.test';
const base = { allowedOrigins: [crm], identityOrigins: [sso], actions: [{ do: 'open', url: crm + '/app' }] };
const rejects = (value: unknown) => assert.throws(() => parseBrowserScript(value),
  (error: unknown) => error instanceof BrowserOperateError && error.code === 'browser_script_invalid');

test('browser scripts need explicit origins and never accept a wildcard', () => {
  const script = parseBrowserScript(base);
  assert.deepEqual([...script.allowedOrigins], [crm]);
  assert.deepEqual([...script.identityOrigins], [sso]);
  assert.equal(script.headless, true);
  assert.equal(script.actionTimeoutMs, 30_000);
  rejects({ ...base, allowedOrigins: ['*'] });
  rejects({ ...base, allowedOrigins: [] });
  rejects({ ...base, allowedOrigins: ['http://crm.example.test'] });
  rejects({ ...base, allowedOrigins: [crm + '/path'] });
  rejects({ ...base, identityOrigins: [crm] });
  assert.equal(parseOrigin('http://127.0.0.1:8080'), 'http://127.0.0.1:8080');
  assert.equal(parseOrigin('HTTPS://CRM.Example.Test'), crm);
});

test('browser scripts accept only the fixed action vocabulary', () => {
  const action = (item: object) => ({ ...base, actions: [...base.actions, item] });
  parseBrowserScript(action({ do: 'click', target: { label: 'Search', kind: 'button' } }));
  parseBrowserScript(action({ do: 'read_table', table: '#t', key_column: 'ID', max_pages: 3, save_as: 'rows',
    pagination: { current: { css: '#c' }, total: { css: '#n' }, next: { label: 'Next', kind: 'button' } } }));
  rejects(action({ do: 'evaluate', script: 'document.title' }));
  rejects(action({ do: 'click', target: { css: '#a', label: 'A' } }));
  rejects(action({ do: 'click', target: { label: 'A', kind: 'image' } }));
  rejects(action({ do: 'read_table', table: '#t', save_as: 'rows' }));
  rejects(action({ do: 'read_table', table: '#t', key_column: 'ID', max_pages: 0, save_as: 'rows' }));
  rejects(action({ do: 'read_table', table: '#t', key_column: 'ID', save_as: 'rows',
    pagination: { current: { css: '#same' }, total: { css: '#same' }, next: { css: '#n' } } }));
  rejects(action({ do: 'reload', target: { css: 'body' } }));
  rejects({ ...base, actions: [{ do: 'reload' }] });
  rejects({ ...base, actionTimeoutSeconds: 1 });
  rejects({ ...base, actions: Array.from({ length: 51 }, () => base.actions[0]) });
});

test('origin checkpoints classify pages without reading them', () => {
  const script = parseBrowserScript(base);
  assert.equal(classifyUrl(script, crm + '/app#Nav/1'), 'allowed');
  assert.equal(classifyUrl(script, sso + '/saml?SAMLRequest=x'), 'identity');
  assert.equal(classifyUrl(script, 'about:blank'), 'blank');
  assert.equal(classifyUrl(script, 'chrome-error://chromewebdata/'), 'error');
  assert.equal(classifyUrl(script, 'https://other.example.test/'), 'denied');
  assert.equal(classifyUrl(script, 'file:///C:/secret.txt'), 'denied');
  assert.equal(classifyUrl(script, 'data:text/html,hi'), 'denied');
});

test('reported URLs redact credential-like query values and drop the fragment', () => {
  assert.equal(safeUrl(crm + '/app?view=all&ticket=abc&sessionId=9&SAMLResponse=x#state'),
    crm + '/app?view=all&ticket=REDACTED&sessionId=REDACTED&SAMLResponse=REDACTED');
  assert.equal(safeUrl('file:///C:/x'), '');
});

test('placeholders are data, and pattern placeholders are escaped', () => {
  const values = { from: '01.07.2026', to: '30.06.2027' };
  assert.equal(substitute('{from}', values), '01.07.2026');
  assert.equal(substitute('Created {from}\\.\\.\\.{to};', values, true), 'Created 01\\.07\\.2026\\.\\.\\.30\\.06\\.2027;');
  assert.throws(() => substitute('{missing}', values), (error: unknown) => (error as BrowserOperateError).code === 'browser_value_missing');
  const pattern = waitPattern('(?s).*Orders.*');
  assert.deepEqual(pattern, { source: '^(?:.*Orders.*)$', flags: 's' });
  assert.ok(new RegExp(pattern.source, pattern.flags).test('Home\nOrders\nmore'));
  assert.throws(() => waitPattern('('), (error: unknown) => (error as BrowserOperateError).code === 'browser_pattern_invalid');
});
