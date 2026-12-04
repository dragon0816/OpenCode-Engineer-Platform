// User-facing text of the desktop shell. The web workbench keeps its own translations.
import type { PickerPurpose } from '../../adapter/src/runs/reference-picker.ts';

const folderTitles = {
  en: { 'bi-export': 'Select a BI export folder', 'bi-schema': 'Select the BI export root or its schemas folder',
    'bi-sources': 'Choose a folder to convert (subfolders included)', reference: 'Choose a folder' },
  'zh-TW': { 'bi-export': '選擇 BI 匯出資料夾', 'bi-schema': '選擇 BI 匯出根目錄或 schemas 資料夾',
    'bi-sources': '選擇要轉檔的資料夾（含子資料夾）', reference: '選擇資料夾' },
};

export const folderDialogTitle = (locale: 'en' | 'zh-TW', purpose?: PickerPurpose) =>
  folderTitles[locale][purpose ?? 'reference'];

const zh = {
  open: '開啟 OEP',
  stopAndQuit: '結束 OEP',
  tooltip: 'OEP',
  stopping: 'OEP 正在停止…',
  starting: '正在啟動 OEP…',
  closeNoticeTitle: 'OEP 仍在背景執行',
  closeNotice: '關閉視窗不會停止 OEP，排程、Telegram 和進行中的工作會繼續執行。\n\n' +
    '要重新開啟，請按工作列右下角系統匣的 OEP 圖示。要完全結束，請在圖示上按右鍵，選「結束 OEP」。',
  ok: '知道了',
  busyTitle: 'OEP 已在執行',
  busy: 'OEP 已經以瀏覽器版本執行，已請它重新開啟瀏覽器分頁。\n\n若要改用桌面版，請先在瀏覽器版的「設定 → 執行環境」停止服務，再開啟桌面版。',
  failedTitle: 'OEP 無法啟動',
  failed: 'OEP 無法啟動或停止。請確認 OEP 資料資料夾，並參考同事安裝與使用指南的疑難排解。',
  failedStage: '啟動階段代碼：{stage}',
  failedSecurityBlocked: '公司防毒軟體阻擋了 OEP 的背景工作。請聯絡 IT 確認阻擋原因，或更新至新版 OEP。',
  failedExecutionPolicy: 'Windows PowerShell 執行原則阻擋了 OEP 的腳本',
  exitedTitle: 'OEP 已停止',
  exited: 'OEP 服務意外停止。請重新開啟 OEP；若持續發生，請參考同事安裝與使用指南的疑難排解。',
  attentionCount: 'OEP · {count} 則新訊息',
  attentionImportant: '{name}有 {count} 則重要訊息',
  attentionFailed: '{name}有 {count} 則處理失敗',
  attentionApprovals: '有 {count} 項工作等待您核准',
} as const;

const en: Record<keyof typeof zh, string> = {
  open: 'Open OEP',
  stopAndQuit: 'Quit OEP',
  tooltip: 'OEP',
  stopping: 'OEP is stopping…',
  starting: 'Starting OEP…',
  closeNoticeTitle: 'OEP keeps running',
  closeNotice: 'Closing the window does not stop OEP. Schedules, Telegram and running work continue.\n\n' +
    'To reopen it, select the OEP icon in the notification area. To quit completely, right-click the icon and choose "Quit OEP".',
  ok: 'OK',
  busyTitle: 'OEP is already running',
  busy: 'OEP is already running in the browser. It was asked to reopen its browser tab.\n\n' +
    'To use the desktop app instead, stop the service under Settings → Runtime in the browser first.',
  failedTitle: 'OEP could not start',
  failed: 'OEP could not start or stop. Check the OEP data folder and the troubleshooting section of the colleague guide.',
  failedStage: 'Startup stage code: {stage}',
  failedSecurityBlocked: 'Security software blocked an OEP background task. Ask your IT team to review the block or update OEP.',
  failedExecutionPolicy: 'Windows PowerShell execution policy blocked an OEP script',
  exitedTitle: 'OEP stopped',
  exited: 'The OEP service stopped unexpectedly. Open OEP again; if this keeps happening, see the colleague guide.',
  attentionCount: 'OEP · {count} new items',
  attentionImportant: '{name}: important messages ({count})',
  attentionFailed: '{name}: failed events ({count})',
  attentionApprovals: 'Waiting for your approval ({count})',
};

export type Text = Record<keyof typeof zh, string>;

export function desktopText(locale: string): Text {
  return /^zh/i.test(locale) ? zh : en;
}
