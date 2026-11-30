// The built-in LLM gateway's wheels (DECISIONS 2026-11-30 "Ship the built-in gateway's wheels inside the desktop
// release"). Hash-pinned in config/runtime.pin.json `llmGateway`, shipped unmodified in vendor/llm-gateway/wheels
// with a wheels.json list that setup verifies before unpacking them into the gateway runtime. No package code runs
// at build time. Components already listed for another bundled set (same name and version) are listed once.
import { readFileSync } from 'node:fs';
import { unzipSync } from 'fflate';
import { noticeText } from './python-data.mjs';

const pypi = 'https://files.pythonhosted.org/packages/';
export const gatewayWheelPrefix = 'vendor/llm-gateway/wheels/';
export const gatewayWheelList = 'vendor/llm-gateway/wheels.json';
/** PEP 503 name normalization for package URLs. */
export const pypiName = (name) => name.toLowerCase().replace(/[-_.]+/g, '-');

function licenseText(name, bytes) {
  const archive = unzipSync(bytes, { filter: ({ name: path }) => path.includes('.dist-info/') });
  try { return noticeText(name, archive); }
  catch {
    // Wheels without a license file carry a reviewed copy in scripts/release/licenses.
    return readFileSync(new URL('./licenses/' + pypiName(name) + '.license', import.meta.url), 'utf8');
  }
}

export function gatewayWheelFiles(pin, wheels, listed = []) {
  if (!pin?.wheels?.length || wheels.length !== pin.wheels.length) throw new Error('LLM gateway wheel pin mismatch');
  const files = {};
  const components = [];
  const known = new Set(listed.map((component) => component.purl));
  const list = pin.wheels.map((wheel, index) => {
    const filename = wheel.file.split('/').pop();
    if (!/^[\w.+-]+\.whl$/.test(filename)) throw new Error('Unsupported LLM gateway wheel name: ' + wheel.name);
    files[gatewayWheelPrefix + filename] = wheels[index];
    const purl = 'pkg:pypi/' + pypiName(wheel.name) + '@' + wheel.version;
    if (!known.has(purl)) {
      known.add(purl);
      components.push({ name: wheel.name, version: wheel.version, type: 'library', license: wheel.license, purl,
        source: pypi + wheel.file, sha256: wheel.sha256, text: licenseText(wheel.name, wheels[index]) });
    }
    return { name: wheel.name, version: wheel.version, filename, sha256: wheel.sha256, license: wheel.license };
  });
  files[gatewayWheelList] = Buffer.from(JSON.stringify({ format: 1, litellm: pin.litellm, wheels: list }, null, 2) + '\n');
  return { files, components };
}

export async function bundleLlmGateway(files, pin, download, listed = []) {
  if (!pin?.wheels?.length) return [];
  const wheels = await Promise.all(pin.wheels.map((wheel) => download(pypi + wheel.file, wheel.sha256)));
  const bundle = gatewayWheelFiles(pin, wheels, listed);
  for (const path of Object.keys(bundle.files)) if (path in files) throw new Error('Duplicate LLM gateway file');
  Object.assign(files, bundle.files);
  return bundle.components;
}
