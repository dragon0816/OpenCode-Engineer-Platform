// The programs and libraries a Windows release may contain (docs/DECISIONS.md, 2026-12-04 "No programs or libraries of
// OEP's own"). Company antivirus quarantines an unsigned program it has never seen and flags code compiled at run time,
// and OEP has no code-signing certificate. So OEP builds no executable code of its own: everything it runs natively is
// a third party's file from a pinned download, and OEP's own logic stays in scripts those programs run.
//
// The release build calls checkReleaseBinaries on the finished archive and fails on any program or library that is not
// listed here. A new entry needs a pinned source and a line in DECISIONS; "OEP compiled it" is never a reason.

/** Extensions Windows loads as code. Python's .pyd files are libraries too. */
const binaryExtension = /\.(?:exe|dll|node|pyd|sys|ocx|scr|com|cpl|drv|efi|msi|msp)$/i;

/** A Windows program or library by its content: the "MZ" header and the "PE\0\0" signature it points to. */
export function isPortableExecutable(bytes) {
  if (!bytes || bytes.byteLength < 0x40 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) return false;
  const at = bytes[0x3c] | bytes[0x3d] << 8 | bytes[0x3e] << 16 | bytes[0x3f] << 24;
  return at > 0 && at + 4 <= bytes.byteLength && bytes[at] === 0x50 && bytes[at + 1] === 0x45 && bytes[at + 2] === 0 && bytes[at + 3] === 0;
}

/**
 * Where a binary may come from. `match` takes the path inside the release. Each entry names a third party's file that
 * the build downloads with a pinned SHA-256 (config/opencode.pin.json, config/runtime.pin.json, package-lock.json).
 */
export function binaryAllowlist({ ptyBinary = 'node_modules/node-pty/prebuilds/win32-x64/conpty.node' } = {}) {
  return [
    { name: 'OpenCode', match: path => path === 'vendor/opencode/opencode.exe' },
    // The embeddable CPython distribution from python.org, signed by the Python Software Foundation, and the wheels
    // unpacked into its site-packages. OEP's Windows helpers run on this python.exe (scripts/windows/oep_job.py).
    { name: 'Python', match: path => /^vendor\/python\/[^/]+\.(?:exe|dll|pyd)$/i.test(path) },
    { name: 'Python wheels', match: path => /^vendor\/(?:python\/Lib\/site-packages|python-data\/site-packages|searxng\/site-packages)\/.+\.(?:pyd|dll|exe)$/i.test(path) },
    { name: 'Node.js', match: path => path === 'vendor/node/node.exe' },
    { name: 'node-pty', match: path => path === ptyBinary },
    // Electron as OEP.exe, with OEP's name, version and fuses written into Electron's own file by the build. That
    // rewrite removes Electron's signature, so this one file is unsigned until OEP has a certificate (see DECISIONS).
    { name: 'Electron', match: path => /^(?:OEP\.exe|d3dcompiler_47\.dll|electron_wer\.dll|ffmpeg\.dll|vk_swiftshader\.dll|vulkan-1\.dll)$/.test(path) },
  ];
}

/**
 * Lists every program and library in `files` (path -> bytes) and throws for the first that is not allowed. A file
 * counts by its extension or by its content, so a renamed program is found as well. Returns the count per source.
 */
export function checkReleaseBinaries(files, options) {
  const allowlist = binaryAllowlist(options);
  const counts = new Map();
  const listed = [];
  for (const path of Object.keys(files).sort()) {
    if (!binaryExtension.test(path) && !isPortableExecutable(files[path])) continue;
    const source = allowlist.find(entry => entry.match(path));
    // The message starts in Chinese because the build prints only its own messages (see build-release.mjs).
    if (!source) throw new Error('發行檔案含有不在允許清單內的執行檔或程式庫：' + path);
    counts.set(source.name, (counts.get(source.name) ?? 0) + 1);
    listed.push({ path, source: source.name });
  }
  return { total: listed.length, listed,
    summary: [...counts].map(([name, count]) => name + ' ' + count).join(', ') };
}
