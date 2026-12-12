# Page UI example for OEP

This example is an Application with its own page code (OEP 1.0.60 and later). The page lives in `payload/ui/` and OEP
shows it in an isolated frame. The frame has no network access, no cookies and no access to the OEP window.
Everything the page needs from OEP goes through the page bridge in `ui/app-bridge.js`:

```js
import { connect } from './app-bridge.js';
const oep = await connect();                 // oep.host: locale, theme, permissions, methods
const { value } = await oep.call('viewer.get', { key: 'name' });
const job = await oep.call('jobs.start', { worker: 'example.pageui.greet', input: { name: 'Ada' } });
oep.on('job.update', update => { /* state, percent, result */ });
await oep.call('jobs.watch', { id: job.id });
await oep.ready();                           // OEP hides its fallback page
```

OEP sends `locale.changed` and `host.theme` when the person changes the language or the theme. `app-bridge.js` applies
the theme for you. Re-render your text on `locale.changed`. Strings are kept in `ui/messages.js`, a JavaScript module,
because the page cannot fetch JSON files. `oep-tokens.css` and `oep-base.css` give the page OEP's colours, spacing and
controls in light and dark. Add your own styles in `app.css`.

The page rules (OEP and `oep-app validate` check them):

- Only these file types go in `ui/`: html, js, mjs, css, json, svg, png, webp, woff2 and wasm. The files in `ui/` may
  be 8 MiB at most.
- Do not use inline `<script>` or `<style>` blocks, `style=` or `on…=` attributes, `javascript:` URLs, `<base>`, or
  remote files. `eval` and `new Function` are blocked.
- Bundle every library into `ui/`. A page can call only the bridge methods its manifest permissions allow, and OEP
  refuses every other method.

Try the page without OEP:

```powershell
oep-app preview my-page
```

The preview serves the page on `http://127.0.0.1` inside a fake OEP host. It applies OEP's page rules and the manifest's
permission checks, and it has language and theme switches and a log of bridge calls. A runtime method is answered from
`preview/fixtures/<method>.json` (here `jobs.start.json`); without a fixture the call fails with `preview-no-fixture`.
Reload the browser page after each change. The `preview/` folder is not part of the package.

Then validate, pack and install:

```powershell
oep-app validate my-page
oep-app pack my-page
```

Open **能力 → 應用程式 → 從檔案安裝** (Capabilities → Applications → Install from file), choose
`dist/example.pageui-1.0.0-unsigned-dev.oepapp`, review the permissions and install. Open **Page UI Example** under
**Applications**, enter a name and select **Run greeting**; the Python worker answers in the page. OEP shows the simple
page from `page.json` if the page code cannot start.

To start your own Application, give it your publisher namespace (`id`), update the component IDs and the worker ID in
`ui/main.js`, and raise `version` before each new package. Update `app-bridge.js`, `oep-tokens.css` and `oep-base.css`
from the SDK's `lib` folder when you move to a newer OEP.
