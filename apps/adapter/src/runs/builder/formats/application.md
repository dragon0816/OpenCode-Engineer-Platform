# OEP Application build format

An Application build mirrors the Application source folder used by `npm run plugin:validate`: `manifest.json` (without
the generated `files` field) and `payload/...`. Use `"format": "oep.app/v1"` with `oep.app.page/v1` pages and
`oep.app.intake/v1` intake rules; workers import `oep_app`. See docs/guides/OEP_應用程式開發指南.md and the Hello template.

Rules:

- The manifest `id` ends with the build name (hyphens may become underscores). Declare only the permissions you need.
- Python workers run in the Application AppContainer with no network. Do not include native binaries, wheels or `.pth` files.
- Tests: `tests/test_<name>.py` run in the sandbox during `oep_build_trial`. The payload folder is on `sys.path`, so
  tests can import the worker module and call its functions with synthetic input.
- `oep_build_check` packs the folder with the OEP Application package parser and runs the Python static checks.

`oep_build_submit` packs the build and opens the existing Application install consent screen for the owner, showing the
version, digest, publisher, permissions and compatibility. Only the owner can install it.
