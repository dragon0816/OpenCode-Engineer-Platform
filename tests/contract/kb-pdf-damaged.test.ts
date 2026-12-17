import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const kbPayload = resolve('plugins/kb-sources/payload');

// TP401555 field test of KB 1.2.17: a file of random bytes named broken.pdf said "save the source as UTF-8". pypdf
// fails on a header that is not a PDF's with a UnicodeDecodeError while it words its own error, and the worker read
// any UnicodeError as an encoding problem. The stand-in pypdf fails the same ways, as pypdf is not installed here.
const stand = [
  'class PdfReadError(Exception):',
  '    pass',
  'class PdfReader:',
  '    def __init__(self, stream, strict=False):',
  '        header = stream.read(5)',
  '        if header != b"%PDF-":',
  '            header.decode("utf8")',
  '            raise PdfReadError("PDF starts with " + header.decode("utf8"))',
  '        raise PdfReadError("EOF marker not found")',
].join('\n');

function convert(bytes: Buffer, operation: string) {
  const root = mkdtempSync(join(process.env.OEP_DATA_DIR ?? tmpdir(), 'kb-pdf-'));
  try {
    mkdirSync(join(root, 'pypdf'));
    writeFileSync(join(root, 'pypdf', '__init__.py'), stand);
    writeFileSync(join(root, 'source.pdf'), bytes);
    const script = 'import json, sys\nsys.path[:0] = [sys.argv[1], sys.argv[2]]\nfrom document import process\n' +
      'data = open(sys.argv[3], "rb").read()\nprint(json.dumps(process(sys.argv[4], ["pdf", "", "keep-clutter"], data, None)))';
    return JSON.parse(execFileSync(process.env.OEP_PYTHON || 'python', ['-I', '-B', '-c', script, root, kbPayload,
      join(root, 'source.pdf'), operation], { encoding: 'utf8', windowsHide: true }));
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('a damaged PDF, or a file that is not a PDF, is said to be one, never an encoding problem', () => {
  const random = Buffer.from([0x8f, 0xad, 0x13, 0xf7, 0x02, 0x9c, 0x44, 0xe1, 0x00, 0xbb, 0x7a, 0xc3]);
  for (const operation of ['convert', 'convert-bundle']) {
    assert.deepEqual(convert(random, operation), { error: 'pdf-invalid' }, operation);
    assert.deepEqual(convert(Buffer.from('%PDF-1.7\nsynthetic truncated file'), operation), { error: 'pdf-invalid' }, operation);
  }
});
