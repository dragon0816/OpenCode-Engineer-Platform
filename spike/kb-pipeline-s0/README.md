# S0 spike: Knowledge pipeline (throwaway)

Measurement code for step S0 of `docs/design/KNOWLEDGE_PIPELINE_APP.md` §9. Results and decision: `docs/DECISIONS.md`
2026-12-17 "Knowledge pipeline S0 spike". Synthetic data and temporary folders only; never point these at a real OEP
data folder, knowledge server or Credential Manager. Not part of the product, not in `npm test`; delete with the spike.

- `tool-job.ts`: start-to-first-RPC of a minimal Python tool job under `runPythonJob` (AppContainer + Job,
  `stagePython`), optionally with staged files or a staged `index.sqlite` and one query.
- `breakdown.ts`: the interpreter inspection and standard-library copy of `stagePython` on their own, and disk-to-disk
  staging speed for N files of M bytes.
- `make-index.py`: a synthetic `index.sqlite` with the §4 schema.
- `repo-push.ts`: a local test knowledge server (pinned Gitea, synthetic Marketplace); `kind: "repo"` today, a root
  commit against a legacy KB, and a simulated empty `repo` repository with push, clone, fast-forward and diverged cases.

```text
set OEP_DATA_DIR=%TEMP%\oep-s0            (any folder under %TEMP%)
node spike/kb-pipeline-s0/tool-job.ts %OEP_DATA_DIR% 11
python -I spike/kb-pipeline-s0/make-index.py %TEMP%\index.sqlite 5000
set S0_INDEX=%TEMP%\index.sqlite & node spike/kb-pipeline-s0/tool-job.ts %OEP_DATA_DIR% 6 --index
node spike/kb-pipeline-s0/breakdown.ts %TEMP%\s0copy copy 1000 10485760
node spike/kb-pipeline-s0/repo-push.ts     (S0_RAW_FILES, S0_RAW_BYTES set the raw data size)
```
