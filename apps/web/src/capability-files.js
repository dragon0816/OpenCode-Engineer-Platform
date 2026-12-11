// 匯出成檔案 for Skills, Workflows, MCP servers and Applications (owner request 2026-12-11). The file is the same package
// the Marketplace carries; a colleague imports it with 從檔案匯入 on the same page. Agent plugins use their own 匯出.
import { errorText, request } from './api.js';
import { message, setText } from './i18n.js';

/** Downloads the export of one item and reports the file name in `status`. Returns the name, or undefined on failure. */
export async function exportCapability(kind, data, status) {
  setText(status, message('capabilityFiles.exporting'));
  try {
    const { name, blob } = await request(`/api/capabilities/files/${kind}/export`, { data, download: true });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    status.dataset.exported = name;
    setText(status, message('capabilityFiles.exported', { file: name }));
    return name;
  } catch (error) {
    setText(status, errorText(error));
  }
}

/** Wires a 從檔案匯入 button to its hidden file input; `send(file)` runs with the chosen file. */
export function bindFileImport(button, input, send) {
  button.addEventListener('click', () => {
    input.value = '';
    input.click();
  });
  input.addEventListener('change', () => {
    const file = input.files[0];
    if (file) void send(file);
  });
}
