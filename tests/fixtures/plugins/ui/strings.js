// The page's own catalog. Strings live in the Application, not in OEP (docs/design/APPLICATION_SELF_CONTAINED_UI.md §2.4).
export const strings = {
  en: { heading: 'Synthetic page code', locale: 'Language: English', light: 'Light theme', dark: 'Dark theme',
    stages: ['Sources', 'Convert', 'Review'], note: 'Note', remember: 'Remember', remembered: 'Remembered: {value}', run: 'Run worker',
    job: 'Job {state}' },
  'zh-TW': { heading: '合成頁面程式', locale: '語言：繁體中文', light: '淺色主題', dark: '深色主題',
    stages: ['來源', '轉檔', '審核'], note: '備註', remember: '記住', remembered: '已記住：{value}', run: '執行工作',
    job: '工作 {state}' },
};
