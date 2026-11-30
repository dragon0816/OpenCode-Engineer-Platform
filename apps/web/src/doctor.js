import { errorText, request } from './api.js';
import { getLocale, message, setText } from './i18n.js';

const areas = {
  gateway: ['Company Gateway', '公司 Gateway', 'Verify credentials, test the connection, then refresh and select an approved model.',
    '核對憑證並測試連線，再重新整理並選取已核准的模型。'],
  search: ['Search', '搜尋', 'Check the selected source and fallback. Use the existing search test to check availability.',
    '核對搜尋來源與備援，並使用原有的搜尋測試確認可用性。'],
  'web-reading': ['Web reading', '網頁讀取', 'Check for Edge, finish any browser handoff, then retry a public page.',
    '確認 Edge，完成瀏覽器接手後再重試讀取公開頁面。'],
  settings: ['Settings', '設定', 'Check the settings scope and apply changes in the existing form.',
    '核對設定的適用範圍，並在原表單套用變更。'],
  helpers: ['External helpers', '外部幫手', 'Verify the local setup, recheck the affected helper, then sign in and enable it.',
    '核對本機設定，重新檢查該幫手，再登入並啟用。'],
  marketplace: ['Marketplace', '市集', 'Check connectivity and sign-in. Verify certificate changes with the publisher before trusting them.',
    '確認連線及登入，憑證變更時先向發行者核對，再更新信任。'],
  plugins: ['Plugins and mailbox', '外掛與信箱', 'Review compatibility, permissions and pending mailbox events.',
    '核對相容性、權限與待處理的信箱事件。'],
  mcp: ['MCP', 'MCP', 'Test the server, check trust and grants, and apply settings. Manually retry after the runtime is ready.',
    '測試伺服器，核對信任與授權並套用設定。執行環境就緒後手動重試。'],
  maintenance: ['Install and upgrade', '安裝與升級', 'Follow the bundled maintenance guide for release verification and rollback.',
    '參照隨附的維護手冊，核對發行包及回退方式。'],
  backups: ['Disk and backups', '磁碟與備份', 'Check space, stop OEP before backing up, and verify the backup in the maintenance workflow.',
    '確認空間，備份前停止 OEP，並在維護流程驗證備份。'],
  versions: ['Versions', '版本', 'Compare the OEP and documentation versions. Review the installed release if they differ.',
    '比對程式與文件版本。如果不同，核對目前的安裝版本。'],
};
const local = (area, offset = 0) => () => areas[area][offset + Number(getLocale() === 'zh-TW')];
const statusText = { ok: message('doctor.ok'), degraded: message('doctor.degraded'),
  unavailable: message('doctor.unavailable'), unknown: message('doctor.unknown') };
const helperStates = {
  ready_in_settings: message('doctor.ready_in_settings'), pin_unavailable: message('doctor.pin_unavailable'),
  missing_source: message('doctor.missing_source'),
};
const advice = {
  setup: ['Verify the original local CLI files, then prepare and run the setup command.', '核對原始 CLI 檔案，再準備並執行安裝命令。'],
  busy: ['Wait for the current helper operation to finish, then retest the affected row.', '等待幫手目前的工作完成，再重測有問題的一列。'],
  mismatch: ['Check the data directory and recompute the pins from the correct local files.', '核對資料目錄，再從正確的本機檔案重新計算 pin。'],
  probe: ['Repair the helper isolation using this release’s setup script, then recheck.', '使用本版設定腳本修復幫手隔離，再重新檢查。'],
  timeout: ['Wait for active operations to finish and try one manual check.', '等待其他工作完成，再手動檢查一次。'],
  'rate-limit': ['Wait before retrying or select an existing fallback source in Settings.', '等候後再試，或在設定選擇現有備援來源。'],
  'profile-busy': ['Close the OEP dedicated Edge window if it is holding the profile.', '如果 OEP 專用 Edge 視窗占用設定檔，請關閉該視窗。'],
  'startup-not-ready': ['Wait for the runtime and broker to be ready, then retry manually.', '等待執行環境與 broker 就緒後，再手動重試。'],
  'first-turn-unclassified': ['The first turn ended before a model call. Review the recorded stage and retest manually.', '首回合在呼叫模型前結束。請核對已記錄的階段，再手動重測。'],
};

export function bindDoctor(navigate, openDocs) {
  const find = id => document.getElementById(id);
  const panel = find('doctor-panel');
  const helper = find('doctor-helper-panel');
  document.body.append(panel, helper);
  const form = find('doctor-helper-form');
  const command = find('doctor-helper-command');
  const copy = find('doctor-helper-copy');
  const helperStatus = find('doctor-helper-status');
  const status = find('doctor-status');
  const previewButton = find('doctor-preview');
  const downloadButton = find('doctor-download');
  const preview = find('doctor-report-preview');
  const route = '/api/doctor/v1/';
  const rows = new Map();
  const selected = new Map();
  let reportId;
  let generation = 0;
  const make = (tag, label) => {
    const node = document.createElement(tag);
    if (label) setText(node, label);
    return node;
  };
  const button = (label, action) => {
    const node = make('button', label);
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
  };
  function clearPreview() {
    generation++;
    reportId = undefined;
    downloadButton.disabled = true;
    preview.replaceChildren();
  }
  for (const area of Object.keys(areas)) {
    const details = make('details');
    details.dataset.doctorArea = area;
    const summary = make('summary', local(area));
    const evidence = make('div');
    rows.set(area, { summary, evidence, details });
    const target = button(area === 'gateway' || area === 'search' || area === 'mcp' || area === 'helpers' ?
      message('doctor.test') : message('doctor.settings'), () => {
      panel.close();
      navigate(area);
    });
    details.append(summary, make('p', local(area, 2)), evidence, target);
    if (area === 'helpers') details.append(button(message('doctor.helper'), () => { panel.close(); helper.showModal(); }));
    if (area === 'maintenance' || area === 'backups') {
      details.append(button(message('productDocs.title'), () => { panel.close(); openDocs(); }));
    }
    find('doctor-areas').append(details);
    const check = make('input');
    check.type = 'checkbox';
    check.checked = true;
    check.addEventListener('change', clearPreview);
    const label = make('label');
    label.append(check, ' ', make('span', local(area)));
    find('doctor-report-areas').append(label, ' ');
    selected.set(area, check);
  }
  function observation(result) {
    const item = make('div');
    const state = statusText[result.status] ?? statusText.unknown;
    const time = result.observedAt ? new Date(result.observedAt).toLocaleString(getLocale()) : '';
    item.append(make('p', () => [state(), time, result.freshness === 'stale' && message('doctor.stale')()].filter(Boolean).join(' · ')));
    if (result.reasonCodes?.length) {
      item.append(make('p', result.reasonCodes.join(', ')));
      for (const reason of result.reasonCodes) {
        if (advice[reason]) item.append(make('p', () => advice[reason][Number(getLocale() === 'zh-TW')]));
      }
    }
    const list = make('dl');
    for (const [name, value] of Object.entries(result.values ?? {})) {
      list.append(make('dt', name === 'startupStage' ? message('doctor.startup-stage') : name), make('dd', String(value)));
    }
    item.append(list);
    return item;
  }
  async function open() {
    setText(status, message('ui.loading'));
    if (!panel.open) panel.showModal();
    await Promise.all([...rows].map(async ([area, { evidence }]) => {
      try {
        const result = await request(route + 'status', { data: { area } });
        const main = observation(result);
        evidence.replaceChildren(main);
        const refs = result.itemRefs ?? [];
        if (refs.length) {
          const list = make('details');
          list.append(make('summary', message('doctor.details')));
          list.addEventListener('toggle', async () => {
            if (!list.open || list.dataset.loaded) return;
            list.dataset.loaded = 'true';
            try {
              const entries = await Promise.all(refs.map(ref => request(route + 'status', { data: { area, itemRef: ref } })));
              list.append(...entries.map(observation));
            } catch (error) { list.append(make('p', errorText(error))); }
          });
          evidence.append(list);
        }
      } catch (error) { evidence.replaceChildren(make('p', errorText(error))); }
    }));
    setText(status, '');
  }
  find('open-doctor').addEventListener('click', () => void open());
  previewButton.addEventListener('click', async () => {
    clearPreview();
    const active = generation;
    previewButton.disabled = true;
    try {
      const result = await request(route + 'report', { data: { areas: [...selected].filter(([, box]) => box.checked).map(([area]) => area) } });
      if (active !== generation) return;
      reportId = result.reportId;
      for (const [name, contents] of Object.entries(result.files)) {
        const details = make('details');
        details.open = name === 'diagnostics.json';
        details.append(make('summary', name), make('pre', contents));
        preview.append(details);
      }
      downloadButton.disabled = false;
    } catch (error) { setText(status, errorText(error)); }
    finally { previewButton.disabled = false; }
  });
  downloadButton.addEventListener('click', async () => {
    if (!reportId) return;
    downloadButton.disabled = true;
    try {
      const { name, blob } = await request(route + 'report', { data: { reportId }, download: true });
      const url = URL.createObjectURL(blob);
      const link = make('a');
      link.href = url;
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { setText(status, errorText(error)); }
  });
  function clearCommand() {
    command.value = '';
    command.hidden = copy.hidden = true;
    setText(helperStatus, '');
  }
  form.addEventListener('change', clearCommand);
  helper.addEventListener('close', clearCommand);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!event.isTrusted) return;
    clearCommand();
    const data = new FormData(form);
    const submit = form.querySelector('button[type=submit]');
    submit.disabled = true;
    try {
      const result = await request(route + 'helper-command', { data: { provider: data.get('provider'),
        version: data.get('version').trim(), locale: getLocale(), confirmed: data.has('confirmed') } });
      if (!helper.open) return;
      setText(helperStatus, helperStates[result.state] ?? helperStates.pin_unavailable);
      if (result.command) {
        command.value = result.command;
        command.hidden = copy.hidden = false;
      }
    } catch (error) { setText(helperStatus, errorText(error)); }
    finally { submit.disabled = false; }
  });
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(command.value); setText(helperStatus, message('doctor.copied')); }
    catch { command.select(); }
  });
  return hash => {
    const match = /^#doctor=([a-z-]+)$/.exec(hash);
    if (!match || !Object.hasOwn(areas, match[1])) return;
    if (match[1] === 'helpers') { if (!helper.open) helper.showModal(); return; }
    navigate(match[1]);
  };
}
