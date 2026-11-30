// A synthetic loopback CRM for the browser-operate and sales orders tests. Every name and value is invented.
// It has an SSO-style redirect through a second loopback origin, a date filter in an overlay, generated element IDs,
// a search that loads through fetch, and a paginated table whose key cells update after the other cells.
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export type FakeOrder = { iso: string; cells: Record<string, string> };
export const fakeColumns = ['ID', 'ERP Order ID', 'Description', 'Account', 'Primary Contact', 'Document Date', 'Document Type',
  'Discount (%)', 'Net Value', 'Owner', 'Sales Office'];
const loopback = [127, 0, 0, 1].join('.');

function listen(handler: (request: IncomingMessage, response: ServerResponse) => void) {
  const server = createServer(handler);
  return new Promise<{ server: Server; origin: string }>(resolve => server.listen(0, loopback, () =>
    resolve({ server, origin: `http://${loopback}:${(server.address() as AddressInfo).port}` })));
}

const html = (response: ServerResponse, body: string, status = 200) => {
  response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  response.end(`<!doctype html><html><head><meta charset="utf-8"><title>Synthetic CRM</title></head><body>${body}</body></html>`);
};

const isoFromFilter = (value: string | null) => {
  if (value && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(value ?? '');
  return match ? `${match[3]}-${match[2]}-${match[1]}` : undefined;
};

const app = String.raw`
<style>
  body { font: 14px sans-serif; margin: 0; }
  nav.menu { padding: 8px; background: #eef; }
  .menu-items[hidden], #orders[hidden], #overlay[hidden] { display: none; }
  #overlay { position: fixed; top: 80px; left: 200px; width: 420px; padding: 16px; background: white; border: 1px solid #888; }
  table { border-collapse: collapse; } td, th { border: 1px solid #ccc; padding: 2px 6px; }
</style>
<header><h1>Dashboard</h1><p>Accounts · Orders · Reports</p></header>
<nav class="menu"><button class="menu-toggle" aria-expanded="false">Menu</button>
  <div class="menu-items" hidden><a href="#orders" id="orders-link">Order list</a></div></nav>
<main id="orders" hidden>
  <h2>Order list</h2>
  ALL_ORDERS_CHOICE
  <button id="filters">Filters</button> <button id="search">Search</button>
  <p class="filter-echo"></p>
  <div id="list"></div>
  <div id="pager"></div>
</main>
<div id="overlay" hidden>
  <p>Created on</p><label>From <input type="text" id="FROMID"></label> <label>To <input type="text" id="TOID"></label>
  <button id="apply">Apply</button>
</div>
<script>
  const prefix = 'gen' + Math.random().toString(36).slice(2, 8);
  document.getElementById('FROMID').id = prefix + '-from-input';
  document.getElementById('TOID').id = prefix + '-to-input';
  const columns = COLUMNS;
  const toggle = document.querySelector('.menu-toggle');
  toggle.addEventListener('click', () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    setTimeout(() => {
      toggle.setAttribute('aria-expanded', String(open));
      document.querySelector('.menu-items').hidden = !open;
    }, 150);
  });
  document.getElementById('orders-link').addEventListener('click', event => {
    event.preventDefault();
    setTimeout(() => { document.getElementById('orders').hidden = false; render([], 1, 1); }, 100);
  });
  document.getElementById('filters').addEventListener('click', () => { document.getElementById('overlay').hidden = false; });
  let filter = {};
  document.getElementById('apply').addEventListener('click', () => {
    filter = { from: document.getElementById(prefix + '-from-input').value, to: document.getElementById(prefix + '-to-input').value };
    document.getElementById('overlay').hidden = true;
  });
  let total = 1;
  let page = 1;
  function render(rows, current, pages, lagKeys) {
    const tableId = 'list' + prefix;
    const head = '<table id="' + tableId + '-listUl"><thead><tr>' + columns.map(c => '<th>' + c + '</th>').join('') + '</tr></thead></table>';
    const old = document.getElementById(tableId + '-listUl-body');
    const body = '<table id="' + tableId + '-listUl-body"><tbody>' + rows.map((row, index) => '<tr>' + columns.map(c =>
      '<td>' + (lagKeys && c === 'ID' && old?.rows[index] ? old.rows[index].cells[0].textContent : row[c]) + '</td>').join('') + '</tr>').join('') +
      '</tbody></table>';
    document.getElementById('list').innerHTML = head + body;
    document.getElementById('pager').innerHTML = '<input id="pg' + prefix + '-pageInput-inner" value="' + current + '"> ' +
      '<bdi id="pg' + prefix + '-pageInfo-bdi">/ ' + pages + '</bdi> <button id="pg' + prefix + '-nextPage" title="Next page">Next</button>';
    document.getElementById('pg' + prefix + '-nextPage').addEventListener('click', next);
    if (lagKeys) setTimeout(() => render(rows, current, pages, false), 250);
  }
  async function load(target, lag) {
    const query = new URLSearchParams({ from: filter.from || '', to: filter.to || '', page: String(target),
      all: String(document.getElementById('all-orders')?.getAttribute('aria-pressed') === 'true') });
    const response = await fetch('/api/orders?' + query);
    const data = await response.json();
    total = data.total;
    page = data.page;
    render(data.rows, page, total, lag);
    document.querySelector('.filter-echo').textContent = 'Created on: ' + filter.from + ' - ' + filter.to;
  }
  function next() { if (page < total) void load(page + 1, true); }
  document.getElementById('search').addEventListener('click', () => void load(1, false));
</script>`;

/** Starts the synthetic CRM, identity provider and an unrelated origin. */
export async function startFakeCrm(orders: FakeOrder[], options: { rowsPerPage?: number; duplicatePage?: number;
  previewOrders?: FakeOrder[]; allOrdersChoice?: boolean } = {}) {
  const rowsPerPage = options.rowsPerPage ?? 10;
  const tickets = new Set<string>();
  const counts = { sso: 0, app: 0, api: 0, previews: 0 };
  const queries: { from?: string; to?: string }[] = [];
  let sso = '';
  let other = '';
  const crm = await listen((request, response) => {
    const url = new URL(request.url ?? '/', 'http://synthetic');
    const signedIn = /(?:^|;\s*)crm_session=ok(?:;|$)/.test(request.headers.cookie ?? '');
    if (url.pathname === '/acs' && url.searchParams.has('ticket') && tickets.delete(url.searchParams.get('ticket')!)) {
      // A persistent cookie, so the dedicated profile keeps the sign-in after Browser.close.
      response.writeHead(302, { location: '/app', 'set-cookie': 'crm_session=ok; Max-Age=3600; Path=/; HttpOnly; SameSite=Lax' });
      return response.end();
    }
    if (url.pathname === '/private') {
      response.writeHead(302, { location: sso + '/stuck' });
      return response.end();
    }
    if (!signedIn && (url.pathname === '/app' || url.pathname.startsWith('/api/'))) {
      response.writeHead(302, { location: sso + '/sso' });
      return response.end();
    }
    if (url.pathname === '/app') {
      counts.app++;
      const choice = options.allOrdersChoice ? '<button id="all-orders" aria-pressed="false" ' +
        'onclick="this.setAttribute(\'aria-pressed\', \'true\')">All</button> <span>My Orders</span>' : '';
      return html(response, app.replace('COLUMNS', JSON.stringify(fakeColumns)).replace('ALL_ORDERS_CHOICE', choice));
    }
    if (url.pathname === '/sample' && options.previewOrders) {
      counts.previews++;
      const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
      return html(response, '<table id="sample"><thead><tr>' + fakeColumns.map(column => '<th>' + column + '</th>').join('') +
        '</tr></thead><tbody>' + options.previewOrders.map(order =>
          '<tr>' + fakeColumns.map(column => '<td>' + escape(order.cells[column]) + '</td>').join('') + '</tr>').join('') + '</tbody></table>');
    }
    if (url.pathname === '/api/orders') {
      counts.api++;
      const from = isoFromFilter(url.searchParams.get('from'));
      const to = isoFromFilter(url.searchParams.get('to'));
      queries.push({ from, to });
      const visible = options.allOrdersChoice && url.searchParams.get('all') !== 'true' ? orders.slice(0, 1) : orders;
      const selected = visible.filter(order => (!from || order.iso >= from) && (!to || order.iso <= to));
      const total = Math.max(1, Math.ceil(selected.length / rowsPerPage));
      const page = Math.min(total, Math.max(1, Number(url.searchParams.get('page')) || 1));
      let rows = selected.slice((page - 1) * rowsPerPage, page * rowsPerPage).map(order => order.cells);
      if (options.duplicatePage === page && rows.length > 1) rows = [rows[0], ...rows.slice(0, -1)];
      setTimeout(() => {
        response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        response.end(JSON.stringify({ page, total, rows }));
      }, 120);
      return;
    }
    if (url.pathname === '/trap') {
      return html(response, `<h1>Trap</h1><button id="alert" onclick="setTimeout(() => alert('synthetic'), 50)">Alert</button>
        <button id="popup" onclick="window.open('/trap')">Popup</button>
        <button id="leave" onclick="location.href = '${other}/elsewhere'">Leave</button>
        <table id="dup"><thead><tr><th>ID</th><th>Name</th></tr></thead><tbody><tr><td>1</td><td>A</td></tr><tr><td>1</td><td>B</td></tr></tbody></table>`);
    }
    response.writeHead(404).end();
  });
  const identity = await listen((request, response) => {
    const url = new URL(request.url ?? '/', 'http://synthetic');
    if (url.pathname === '/sso') {
      counts.sso++;
      const ticket = randomUUID();
      tickets.add(ticket);
      // The identity page is a real document on the second origin before it returns to the CRM.
      return html(response, `<p>Signing in…</p><script>setTimeout(() => location.replace(${JSON.stringify(crm.origin + '/acs?ticket=' + ticket)}), 300);</script>`);
    }
    if (url.pathname === '/stuck') return html(response, '<p>Enter your password</p><input type="password">');
    response.writeHead(404).end();
  });
  const unrelated = await listen((_request, response) => html(response, '<p>Unrelated site</p>'));
  sso = identity.origin;
  other = unrelated.origin;
  return {
    crm: crm.origin, sso: identity.origin, other: unrelated.origin, counts, queries,
    close: () => Promise.all([crm, identity, unrelated].map(({ server }) => new Promise<void>(resolve => {
      server.closeAllConnections();
      server.close(() => resolve());
    }))),
  };
}

/** The synthetic browser script for the fake CRM. It mirrors the action kinds of a real report, not its pages. */
export function fakeCrmScript(crm: string, sso: string, overrides: { maxPages?: number } = {}) {
  return {
    allowedOrigins: [crm], identityOrigins: [sso], headless: true, actionTimeoutSeconds: 15,
    actions: [
      { do: 'open', url: crm + '/app' },
      { do: 'reload' },
      { do: 'wait_for', target: { css: 'body' }, value: '(?s).*Dashboard.*Accounts.*Orders.*' },
      { do: 'ensure_visible', target: { css: "nav.menu button[aria-expanded='true']" }, trigger: { css: 'nav.menu button.menu-toggle' } },
      { do: 'click', target: { label: 'Order list', kind: 'link' } },
      { do: 'wait_for', target: { css: 'main#orders' }, value: '(?s).*Order list.*ID.*' },
      { do: 'click', target: { label: 'Filters', kind: 'button' } },
      { do: 'wait_for', target: { css: '#overlay' }, value: '(?s).*Created on.*From.*To.*Apply.*' },
      { do: 'fill', target: { css: "#overlay input[id$='-from-input']" }, value: '{from}' },
      { do: 'fill', target: { css: "#overlay input[id$='-to-input']" }, value: '{to}' },
      { do: 'click', target: { label: 'Apply', kind: 'button' } },
      { do: 'click_wait_network', target: { label: 'Search', kind: 'button' } },
      { do: 'wait_for', target: { css: '.filter-echo' }, value: 'Created on: {from} - {to}' },
      { do: 'read_table', table: "table[id$='-listUl-body']", header_table: "table[id$='-listUl']", key_column: 'ID',
        max_pages: overrides.maxPages ?? 26, save_as: 'sales_orders_all_pages',
        pagination: { current: { css: "input[id$='-pageInput-inner']" }, total: { css: "bdi[id$='-pageInfo-bdi']" },
          next: { css: "button[id$='-nextPage']" } } },
    ],
  };
}

const owners = ['Avery Stone', 'Blake Rivers', 'Casey Moreno', 'Drew Lin'];
const nets = ['1,234.56 EUR', '2.000,40 EUR', '980.10 USD', '12,345 TWD', '15.5 USD', '700 EUR'];
const dates = (index: number) => {
  const month = 7 + index % 6;
  const year = month > 12 ? 2027 : 2026;
  const day = 1 + index % 27;
  const iso = `${year}-${String((month - 1) % 12 + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const [y, m, d] = iso.split('-');
  const shown = index % 3 === 0 ? `${d}.${m}.${y}` : index % 3 === 1 ? `${Number(m)}/${Number(d)}/${y}` : iso;
  return { iso, shown };
};

/** Synthetic orders covering reversed names, blank and unmatched owners, unsupported currency and bad values. */
export function fakeOrders(count = 27): FakeOrder[] {
  const result: FakeOrder[] = [];
  for (let index = 0; index < count; index++) {
    const { iso, shown } = dates(index);
    const owner = index === 3 ? '' : index === 5 ? 'Riley Unknown' : index === 7 ? 'Rivers Blake' : owners[index % owners.length];
    const net = index === 9 ? '5,000 JPY' : index === 11 ? 'n/a' : nets[index % nets.length];
    result.push({ iso, cells: {
      ID: String(1000 + index), 'ERP Order ID': 'E' + (5000 + index), Description: 'Synthetic order ' + index,
      Account: 'Example Account ' + (index % 5), 'Primary Contact': 'Contact ' + (index % 4), 'Document Date': index === 13 ? 'soon' : shown,
      'Document Type': 'Standard', 'Discount (%)': String(index % 3 * 5), 'Net Value': net, Owner: owner, 'Sales Office': 'Office ' + (index % 2),
    } });
  }
  // One order outside the configured year proves the date filter reached the server.
  result.push({ iso: '2025-12-31', cells: { ...result[0].cells, ID: '9999', 'Document Date': '31.12.2025' } });
  return result;
}
