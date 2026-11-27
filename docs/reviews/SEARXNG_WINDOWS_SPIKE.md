# SearXNG on Windows without Docker: feasibility spike

Date: 2026-11-28. Research only; no product code changed. The spike folder was deleted afterwards.

## Verdict

Technically feasible. SearXNG ran as a background process on the same embeddable Python that OEP bundles. It needed no Docker, no admin rights and no compiler. It used about 80 MB of memory.

The weak point is search quality. Upstream now ships every scraped web engine disabled. In this test only Bing answered consistently. DuckDuckGo returned CAPTCHAs, Google denied access, and Brave rate-limited after about 10 queries and stayed blocked for more than 5 minutes. Company-wide use from one shared office internet address would make this worse.

## Setup

- Python: the python.org embeddable `python-3.12.10-embed-amd64.zip`. Its SHA-256 matched `config/runtime.pin.json`. `Lib\site-packages` was appended to `python312._pth`, as `scripts/release/bundled.mjs` does. The installed OEP 1.0.14 reports Python 3.12.10.
- SearXNG: `github.com/searxng/searxng` at commit `b5605b8f2fa2591108ab8e3f4fc16e88f7d66fe4` (2026-11-26).
- Dependencies: the 36 wheels from `requirements.txt` for cp312 win_amd64. They were downloaded with `--only-binary=:all:` and unzipped into `site-packages` under the `bundled.mjs` layout rules. None was rejected, and none contains a `.data` directory.
- Settings: `use_default_settings` with `keep_only` engines. Bound to 127.0.0.1 on a random free port. Random 64-hex-character `secret_key`. `formats: [html, json]`, `limiter: false`, `valkey.url: false`, `image_proxy: false`. Bing, Brave and Google were set to `disabled: false`, because upstream disables them.
- Run: `python.exe launcher.py`. The launcher puts a shim folder and the SearXNG source on `sys.path`, then runs `runpy.run_module("searx.webapp")`. A launcher is needed because `._pth` ignores `PYTHONPATH`. `TEMP`/`TMP` were pointed at a private folder, because SearXNG writes its SQLite caches to `tempfile.gettempdir()`.

## Windows problems and workarounds

| Problem | Workaround |
| --- | --- |
| `git clone` checkout fails: `utils/templates/.../searxng.conf:socket` is not a valid Windows filename. | Restore only `searx/`, `requirements*.txt`, `LICENSE` and `setup.py`. For releases, pull a tarball or wheel instead of a working tree. |
| `searx/valkeydb.py` has a top-level `import pwd`, which is Unix-only. Startup crashes with `ModuleNotFoundError`. | A 6-line `pwd.py` shim on `sys.path`. It is used only in an error log path when Valkey is unreachable. An upstream fix would be a one-line change: a lazy or guarded import. |
| Wikipedia refuses to load without `general.contact_url`, which goes into its User-Agent. | Set `contact_url`. OEP needs a real company contact for this; Wikimedia policy requires it. |
| A watchdog thread that blocks reading stdin deadlocks startup. SearXNG spawns `git` at import time, and on Windows a pending pipe read blocks handle inheritance. | Watch the parent process handle instead (`OpenProcess(SYNCHRONIZE)` + `WaitForSingleObject`). It was tested: the server exited 0.01 s after its parent was killed. |
| `CTRL_BREAK_EVENT` does not reach a child started with `CREATE_NO_WINDOW`. | Stop with TerminateProcess (`proc.kill()` / `taskkill /F`). The port closed immediately. The SQLite WAL caches tolerate this. |
| Startup noise: a git version error (only when running from a git clone), a `CurlCffiWarning` about the Proactor event loop, a missing `limiter.toml`, and an `X-Forwarded-For` message logged once. | None of these is harmful. Ship a frozen version file and an empty `limiter.toml` to silence them. |

## Measurements

- Startup to `/healthz` 200: 6.1 s cold (first run compiles `.pyc` files), 1.1 s warm.
- Memory (working set / private): 65–74 / 50–57 MB idle; 78 / 59 MB after 7 searches; 79 / 60 MB after 27 searches. No growth trend was seen.
- Robustness: 20 sequential queries at 1 per second all returned HTTP 200, with a median latency of 0.83 s and a maximum of 1.54 s. 18 of the 20 had results; the other two came back empty. The process never crashed. It ran as a standard (non-elevated) user.

## Query results

Pass 1 used no language hint, with Bing, Brave, DDG, Google (disabled upstream, so not loaded) and Wikipedia.

| Query | Results | Latency | Top 3 hosts | Engines answering | Errors |
| --- | --- | --- | --- | --- | --- |
| 台北市 今天 天氣 | 29 | 1.38 s | tianqi.com, cwa.gov.tw, accuweather.com | bing 10, brave 19 | DDG CAPTCHA |
| 台股 加權指數 | 35 | 0.83 s | tw.stock.yahoo.com, (no URL), hk.finance.yahoo.com | bing 10, brave 25 | DDG CAPTCHA |
| Taipei weather today | 39 | 0.92 s | github.com, accuweather.com, github.com | bing, ddg, brave | none |
| TypeScript 5 features | 44 | 0.79 s | typescriptlang.org, (no URL), typescriptlang.org | bing, brave, ddg | none |
| 中央氣象署 | 30 | 1.18 s | cwa.gov.tw, cwa.gov.tw, (no URL) | bing 10, brave 20 | DDG CAPTCHA |
| Python 3.12 release notes | 36 | 0.94 s | python.org, pcschool.com.tw, (no URL) | bing, brave | DDG CAPTCHA |
| 台積電 股價 | 35 | 1.11 s | tw.stock.yahoo.com, (no URL), pchome.megatime.com.tw | bing, brave | DDG CAPTCHA |

In the 20 sequential queries that followed, DDG returned a CAPTCHA 20 times out of 20. Brave returned HTTP 429 once and was then suspended for the rest of the run, so Bing alone supplied 10 results per query. "(no URL)" entries are answer or infobox-style results that have no link.

Pass 2 enabled Google and Wikidata and passed `language`. It ran about 5 minutes after pass 1.

| Query (language) | Results | Latency | Top 3 hosts | Engines answering | Errors |
| --- | --- | --- | --- | --- | --- |
| 台北市 今天 天氣 (zh-TW) | 10 | 3.02 s | tianqi.com, cwa.gov.tw, accuweather.com | bing | brave 429, DDG CAPTCHA, google access denied |
| 台股 加權指數 (zh-TW) | 10 | 0.82 s | tw.stock.yahoo.com, hk.finance.yahoo.com, twse.com.tw | bing | + wikidata HTTP error |
| Taipei weather today (en) | 0 | 0.32 s | none | none | all others suspended; Bing returned nothing |
| TypeScript 5 features (en) | 10 | 0.35 s | typescriptlang.org, explainthis.io, runoob.com | bing | same |
| 中央氣象署 (zh-TW) | 10 + infobox | 3.03 s | cwa.gov.tw, cwa.gov.tw, facebook.com | bing, wikipedia infobox | wikidata timeout |
| Taiwan (en) | 9 + infobox | 0.25 s | taiwan.gov.tw, en.wikipedia.org, taiwan.net.tw | bing, wikipedia infobox | same |

Startpage and Mojeek are marked `inactive` upstream because they use a proof-of-work CAPTCHA. With the current defaults, upstream enables only Wikipedia and Wikidata for general search.

## Size

- SearXNG `searx/` package: 22 MB. It contains 11 MB of data, 6 MB of translations and 4 MB of static files.
- Dependencies: 23 MB as wheels and 71 MB unpacked, excluding `__pycache__`. The largest are babel (32 MB of locale data), lxml (9 MB), pydantic_core (6 MB), pygments (5 MB) and the curl_cffi native libcurl-impersonate DLL (4 MB).
- The embeddable Python (22 MB) already ships with OEP. In total SearXNG adds about 95 MB unpacked, or roughly 30–35 MB compressed in the installer (an estimate).
- No package needs build tools. All native code (lxml, curl_cffi, cffi, msgspec, markupsafe, pyyaml, pydantic_core) comes as prebuilt cp312/abi3 win_amd64 wheels. granian, upstream's production server, also has a cp312 win_amd64 wheel; it was not tested.

## Licenses

- SearXNG: AGPL-3.0. It is strong copyleft, and section 13 covers network use. OEP runs it locally for a single user on 127.0.0.1. The main obligations are to ship the license and offer the corresponding source of the exact version shipped, including any patches such as the `pwd` shim. Keep it a separate process and do not link it into OEP code. Have legal confirm before company-wide distribution.
- MPL-2.0 (weak, file-level copyleft): certifi. It is used unmodified, so this is fine.
- Apache-2.0: tzdata, plus dual BSD/Apache for python-dateutil. PSF-2.0: typing_extensions. MIT-0: cffi. ISC: shellingham.
- MIT / BSD: annotated-doc, annotated-types, babel, blinker, click, colorama, curl_cffi, flask, flask-babel, isodate, itsdangerous, jinja2, lxml, markdown-it-py, markupsafe, mdurl, msgspec, pycparser, pydantic, pydantic_core, pygments, pytz, pyyaml, rich, six, typer, typing-inspection, valkey, werkzeug, whitenoise.
- Bundled native code: the curl_cffi wheel includes libcurl-impersonate, which builds on curl, BoringSSL, nghttp2, brotli and zstd. Those are under curl/MIT, OpenSSL/ISC-style and BSD licenses. Their notices must go into OEP's third-party notices; they are not in the wheel's METADATA.

## Risks

1. **Search quality and blocking.** This is the deciding risk. With one IP and light use, only Bing was dependable. Company PCs probably share one public address through the office network, so N employees running N SearXNG instances look like one heavy scraper. CAPTCHAs and 429s would likely be common. This is an inference and was not tested at company scale.
2. **Terms of service.** Scraping Bing, Google and Brave HTML is against their terms. Upstream ships these engines disabled for that reason and for reliability. Doing this company-wide carries policy exposure that personal use does not.
3. **Upstream churn.** Engine scrapers break often, and a single week can change defaults. OEP would need to update SearXNG regularly.
4. **AGPL obligations**, covered above.
5. **The Flask development server.** `searx.webapp.run()` uses Werkzeug's threaded server, which upstream calls non-production. It is acceptable for one local user, and granian is the fallback.

## Recommended integration design (if pursued)

- **Packaging:** pin SearXNG to an exact commit and pin the 36 wheels with SHA-256 in `config/runtime.pin.json`, next to Python. Reuse `bundled.mjs`: wheels go into `vendor/python/Lib/site-packages`. Put SearXNG source from a tarball (not a git checkout) in `vendor/searxng/`, along with a frozen version file, the `pwd` shim and a small launcher. Ship the AGPL text and a source offer.
- **Start:** OEP starts it on demand, the first time a web search is needed, or optionally at login. It runs `vendor\python\python.exe vendor\searxng\launcher.py` with `CREATE_NO_WINDOW` and stdin set to DEVNULL. Its env sets `SEARXNG_SETTINGS_PATH` to a per-user settings file, sets `TEMP`/`TMP` to a cache folder under OEP's data root, and sets `SXNG_PARENT_PID` to OEP's PID. Do not use a stdin-based watchdog.
- **Port:** pick a free port by binding 127.0.0.1 to port 0. Write it to the generated settings file and keep it in memory. Bind only to 127.0.0.1.
- **Secret:** generate a random 32-byte `server.secret_key` on first run. Store it in the per-user settings file with user-only ACLs, or pass it as `SEARXNG_SECRET`. It only signs SearXNG's cookies, so a per-install random value is enough. Do not hard-code it.
- **Health check:** poll `GET /healthz` every 200 ms during startup with a 20 s timeout to cover a cold first run. After startup, check `/healthz` before each search batch. Restart with backoff when the process has exited or the check fails. Read `/stats/errors` or the `unresponsive_engines` field to show which engines are failing.
- **Stop:** TerminateProcess on OEP exit (`child.kill()` in Node). The parent-PID watchdog covers OEP crashes. Optionally stop it after N idle minutes to free about 80 MB.
- **Engines:** start with Bing (enabled explicitly), Wikipedia and Wikidata, and always pass `language`. Treat Brave, DDG and Google as best-effort extras; expect 429 errors, CAPTCHAs and denials. Leave Startpage and Mojeek off. Keep a fallback path in OEP, such as the existing Edge-based reading or a paid search API, for when SearXNG returns 0 results.
- **Updates:** ship SearXNG updates inside OEP releases, as a new pinned commit plus wheels. Regenerate the settings from OEP's template on every start, so upstream default changes cannot silently re-enable engines. Run a smoke query test in CI on each bump.
