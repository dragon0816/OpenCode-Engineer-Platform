# OEP sandbox Python (oep_python)

`oep_python` runs Python 3.12 in this project's sandbox:

- No network, no child processes, one process, CPU, memory and time limits set by the owner (default 1 GiB memory).
  One call from chat stops after 75 seconds. Split long work into steps, each writing results you reuse with `ref`.
- Inputs are copies under `input/`: session attachments (`{"attachment": "<id>", "name": "logs/run.log"}`), earlier results
  (`{"output": "<run>/<path>"}`) or synthetic text (`{"name": "sample.csv", "content": "..."}`).
- Write results under `output/` (folders allowed, up to 4 levels). They stay in the project workspace; the owner can
  download them from the tool card. Use the returned `ref` to pass a result into the next run.
- Packages: the standard library, `oep_logkit`, the owner's imported wheels for this project, and the bundled data pack
  (pandas, numpy, python-dateutil, tzdata, openpyxl) when this OEP includes it. There is no pip.
- Printed text is returned (up to 64,000 characters). Print short summaries, not whole files.

`oep_logkit` (import oep_logkit as lk):

| Function | Use |
| --- | --- |
| `lk.profile(path)` | Size, encoding, line count, level counts, timestamp style, head and tail. Run first. |
| `lk.grep(path, pattern, limit=)` / `lk.count(path, pattern)` | Matching lines or a count, streamed. |
| `lk.extract(path, pattern, limit=)` | Rows from a regex with named groups or a `"{time} [{level}] {msg}"` template. |
| `lk.iter_extract(path, pattern)` | The same as a generator, for very large logs. |
| `lk.read_csv`, `lk.read_json`, `lk.read_jsonl` | Rows from CSV/TSV (delimiter sniffed), JSON or JSON Lines, flattened. |
| `lk.normalize(rows)`, `lk.where`, `lk.merge` | Flatten, convert numbers ("1,234.5", "12%"), filter, combine tables. |
| `lk.aggregate(rows, by=, sum=, mean=, min=, max=)` | Group totals without keeping every row. |
| `lk.pass_fail(rows, field, by=)` | Pass, fail and other counts with a pass rate. |
| `lk.write_csv`, `lk.write_json`, `lk.write_xlsx`, `lk.write_text` | Write under `output/`. `write_xlsx` takes rows or `{"sheet": rows}`. |
| `lk.to_dataframe(rows)` | A pandas DataFrame when the data pack is available. |

Check counts against the profile (rows extracted vs. lines that should match) before reporting numbers.
