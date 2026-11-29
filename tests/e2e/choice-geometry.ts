import assert from 'node:assert/strict';
import type { chromium } from './chromium.ts';

export async function assertChoiceGeometry(page: Awaited<ReturnType<typeof chromium>>, scope: string, minimum = 1) {
  const original = await page.evaluate<{ width: number; height: number; locale: string }>(
    '({ width: innerWidth, height: innerHeight, locale: document.documentElement.lang })');
  const locale = (value: string) => page.evaluate(`import('/i18n.js').then(({ setLocale }) => setLocale(${JSON.stringify(value)}))`);
  const viewport = (width: number) => page.command('Emulation.setDeviceMetricsOverride', {
    width, height: original.height, deviceScaleFactor: 1, mobile: false,
  });
  try {
    for (const language of ['zh-TW', 'en']) {
      await locale(language);
      for (const width of [390, 1440]) {
        await viewport(width);
        const result = await page.evaluate<{ count: number; problems: string[] }>(`(() => {
          const scope = document.querySelector(${JSON.stringify(scope)});
          const choices = [...scope.querySelectorAll('input:is([type=checkbox], [type=radio])')]
            .filter(input => input.checkVisibility());
          const problems = [];
          for (const input of choices) {
            const label = input.labels[0];
            if (!label) { problems.push('Unlabeled: ' + (input.id || input.name)); continue; }
            const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
            let first, lineHeight;
            while (walker.nextNode()) {
              const text = walker.currentNode;
              if (!text.data.trim()) continue;
              const range = document.createRange();
              range.selectNodeContents(text);
              first = [...range.getClientRects()].find(rect => rect.width && rect.height);
              if (first) { lineHeight = parseFloat(getComputedStyle(text.parentElement).lineHeight); break; }
            }
            const box = input.getBoundingClientRect();
            const linePadding = first ? (lineHeight - first.height) / 2 + 1.5 : 0;
            const gap = first ? first.left - box.right : -1;
            if (!first || gap < 2 || gap > 16 || box.top < first.top - linePadding ||
                box.bottom > first.bottom + linePadding) {
              problems.push(JSON.stringify({ label: label.textContent.trim(), box, first, gap, lineHeight }));
            }
          }
          return { count: choices.length, problems };
        })()`);
        assert.ok(result.count >= minimum, `${scope}, ${language}, ${width}px: found ${result.count} choices`);
        assert.deepEqual(result.problems, [], `${scope}, ${language}, ${width}px`);
      }
    }
  } finally {
    await locale(original.locale);
    await viewport(original.width);
  }
}
