import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { BrowserOperateError, operateBrowser, parseBrowserScript } from '../../apps/adapter/src/runs/browser-operate.ts';
import { edgeExecutable } from '../../apps/launcher/src/edge-cdp.ts';
import { fakeCrmScript, fakeOrders, startFakeCrm } from '../fixtures/workflows/fake-crm.ts';
import { dataDirectory } from './test-data.ts';

const binary = edgeExecutable();
const values = { from: '01.07.2026', to: '30.06.2027' };

async function failure(promise: Promise<unknown>) {
  try { await promise; }
  catch (error) { return error; }
  assert.fail('The browser script succeeded unexpectedly');
}

test('browser-operate drives Edge through the synthetic CRM', { skip: !binary && 'Microsoft Edge is unavailable', timeout: 240_000 }, async context => {
  const root = mkdtempSync(join(dataDirectory(), 'browser-operate-'));
  const profile = join(root, 'browser-operate', 'profile');
  const orders = fakeOrders();
  const site = await startFakeCrm(orders);
  const run = (script: unknown, signal = AbortSignal.timeout(120_000)) =>
    operateBrowser({ binary: binary!, profile, script: parseBrowserScript(script), values, signal });
  try {
    await context.test('reads every page through the SSO hop and keeps the sign-in', async () => {
      const result = await run(fakeCrmScript(site.crm, site.sso));
      const rows = result.tables.sales_orders_all_pages;
      assert.equal(result.pages.sales_orders_all_pages, 3);
      assert.equal(rows.length, 27);
      assert.deepEqual(rows.map(row => row.ID), orders.slice(0, 27).map(order => order.cells.ID));
      assert.equal(rows[7].Owner, 'Rivers Blake');
      assert.equal(rows[3].Owner, '');
      assert.deepEqual(site.queries.at(-1), { from: '2026-07-01', to: '2027-06-30' });
      assert.equal(site.counts.sso, 1);
      assert.equal(result.finalUrl, site.crm + '/app');
      // Browser.close flushed the persistent cookie, so a second run needs no identity-provider hop.
      assert.equal(existsSync(join(profile, 'lockfile')), false);
      const again = await run(fakeCrmScript(site.crm, site.sso));
      assert.equal(again.tables.sales_orders_all_pages.length, 27);
      assert.equal(site.counts.sso, 1);
    });

    const trap = (step: object) => ({ allowedOrigins: [site.crm], identityOrigins: [site.sso], actionTimeoutSeconds: 5,
      actions: [{ do: 'open', url: site.crm + '/trap' }, step] });
    const expectCode = async (script: unknown, code: string, action: number) => {
      const error = await failure(run(script));
      assert.ok(error instanceof BrowserOperateError, String(error));
      assert.equal(error.code, code);
      assert.equal(error.action, action);
      // Errors carry codes only. Page text never appears in them.
      assert.doesNotMatch(error.message, /synthetic|Trap|password/i);
    };
    await context.test('fails fast on a JavaScript dialog', () =>
      expectCode(trap({ do: 'click', target: { label: 'Alert', kind: 'button' } }), 'browser_dialog_opened', 1));
    await context.test('fails fast on a popup', () =>
      expectCode(trap({ do: 'click', target: { label: 'Popup', kind: 'button' } }), 'browser_popup_opened', 1));
    await context.test('stops on an origin outside the allowlist', () =>
      expectCode(trap({ do: 'click', target: { label: 'Leave', kind: 'button' } }), 'browser_origin_not_allowed', 1));
    await context.test('refuses to open an identity-provider or unlisted origin', async () => {
      await expectCode({ ...trap({ do: 'reload' }), actions: [{ do: 'open', url: site.sso + '/sso' }] }, 'browser_origin_not_allowed', 0);
      await expectCode({ ...trap({ do: 'reload' }), actions: [{ do: 'open', url: site.other + '/' }] }, 'browser_origin_not_allowed', 0);
    });
    await context.test('reports a sign-in that never returns from the identity provider', () =>
      expectCode({ ...trap({ do: 'reload' }), actions: [{ do: 'open', url: site.crm + '/private' }] }, 'browser_sign_in_required', 0));
    await context.test('fails on duplicate keys instead of dropping rows', () =>
      expectCode(trap({ do: 'read_table', table: '#dup', key_column: 'ID', save_as: 'rows' }), 'browser_duplicate_keys', 1));
    await context.test('fails when a key column is missing', () =>
      expectCode(trap({ do: 'read_table', table: '#dup', key_column: 'Order', save_as: 'rows' }), 'browser_column_missing', 1));
    await context.test('fails before reading more pages than allowed', () =>
      expectCode(fakeCrmScript(site.crm, site.sso, { maxPages: 2 }), 'browser_pagination_limit_exceeded', 13));
    await context.test('rejects a selector that is not valid CSS with its own code', () =>
      expectCode(trap({ do: 'click', target: { css: 'button[' } }), 'browser_selector_invalid', 1));

    await context.test('a step deadline closes the browser', async () => {
      const controller = new AbortController();
      const started = performance.now();
      const pending = run({ ...trap({ do: 'wait_for', target: { css: 'body' }, value: 'never' }), actionTimeoutSeconds: 120 },
        controller.signal);
      setTimeout(() => controller.abort(new Error('synthetic deadline')), 3_000);
      const error = await failure(pending);
      assert.equal((error as Error).message, 'synthetic deadline');
      assert.ok(performance.now() - started < 15_000);
      assert.equal(existsSync(join(profile, 'lockfile')), false);
    });
  } finally {
    await site.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
});

test('browser-operate rejects duplicate keys within a later page', { skip: !binary && 'Microsoft Edge is unavailable', timeout: 120_000 }, async () => {
  const root = mkdtempSync(join(dataDirectory(), 'browser-operate-'));
  const site = await startFakeCrm(fakeOrders(), { duplicatePage: 2 });
  try {
    const error = await failure(operateBrowser({ binary: binary!, profile: join(root, 'profile'),
      script: parseBrowserScript(fakeCrmScript(site.crm, site.sso)), values, signal: AbortSignal.timeout(90_000) }));
    assert.ok(error instanceof BrowserOperateError);
    assert.equal(error.code, 'browser_duplicate_keys');
    assert.equal(error.action, 13);
  } finally {
    await site.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
  }
});
