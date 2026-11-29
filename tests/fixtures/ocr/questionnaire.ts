// A synthetic questionnaire for OCR tests. Every name and value is invented. The e-mail line is deliberately not an
// address ("at" instead of "@"), so field extraction must ask a person to confirm it.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pdf } from '../knowledge/pdf.ts';

export const questionnaireLines = ['Customer Survey', 'Respondent: Alice Example', 'Department: Quality', 'Date: 2026-11-30',
  'Satisfaction: 4', 'Email: alice at example.test', 'Comments: Faster delivery please'];

export function questionnaireImages(root: string) {
  const content = 'BT /F1 18 Tf 60 720 Td ' + questionnaireLines.map((line, index) =>
    (index ? '0 -36 Td ' : '') + '(' + line + ') Tj').join(' ') + ' ET';
  writeFileSync(join(root, 'questionnaire-source.pdf'), pdf([content]));
  execFileSync(process.env.OEP_PYTHON || 'python', ['-I', '-B', 'tests/fixtures/ocr/questionnaire.py', root], { windowsHide: true });
  return { png: join(root, 'questionnaire.png'), scanned: join(root, 'questionnaire-scanned.pdf'), text: join(root, 'questionnaire-source.pdf') };
}
