# External helper chat turn benchmark

Windows x64, Node.js 24.14.1, OEP base `300c4a0`. The benchmark uses a fake Codex CLI with a configurable delay and approximately 20 MiB of synthetic project files. It measures from sending the message to the recorded outcome. The native comparison starts the same fake CLI command directly and takes the median of three runs for each delay.

## 400 files

| Intrinsic delay | Native | Base outcome and elapsed time | Updated warm overhead |
| --- | ---: | --- | --- |
| 0 s | 81 ms | Failed after 399.084 s | 489 ms, 1,599 ms |
| 2 s | 2,106 ms | Failed after 437.745 s | 919 ms, 1,335 ms, 1,896 ms |

Base message acceptance took 42.775 s and 60.865 s. The harness extended the request deadline to observe the CLI and collection. The base copied the project and ran the CLI, then hit the collection limit of 256 paths. With 48 files holding the same approximate 20 MiB, base elapsed time was 106.341 s at 0 s delay and 212.386 s at 2 s delay. Both completed. These base samples were collected while other work was running on the host.

All updated 400-file turns completed. The cold turn took 4.993 s. In this run, with other verification running, warm overhead had a 1.335 s median and 1.896 s maximum. Three of five warm turns met the 1.5 s target. Overhead is OEP elapsed time minus the native median at the corresponding delay.

A repeat on the same host returned 445, 938 and 2,454 ms at 0 s delay, and 626, 1,700 and 2,261 ms at 2 s delay. Across both runs, the warm median was 1.335 s and six of eleven warm turns met the target. The slower samples spent the most time in project verification or waiting for first CLI output.

A third run returned 392, 2,107 and 2,940 ms at 0 s delay, and 867, 903 and 1,045 ms at 2 s delay. Across all three runs, the warm median was 1.045 s, the maximum was 2.940 s, and ten of seventeen warm turns met the 1.5 s target.

| Updated phase | Warm observed range |
| --- | ---: |
| Project input and final verification | 318–1,369 ms |
| Working copy sync | 106–268 ms |
| CLI launch to first output | 108–477 ms |
| Change detection and output | 84–293 ms |
| OEP web search | 0 ms |

The base paid for complete project scans and file copies on each turn. On Windows, individual reads and writes started verification processes per file. The update batches path and permission verification, skips unchanged content, uses the CLI's saved session and cached readiness, and reuses the compiled Windows Job wrapper. The timing fields are elapsed phase durations. Concurrent phases can overlap, and CLI duration includes time to first output.

## Reproduce

Use a source worktree with `npm ci` and an isolated, absolute `OEP_DATA_DIR` outside the installed OEP profile.

```powershell
$env:OEP_DATA_DIR = Join-Path $env:TEMP ('oep-helper-bench-' + [guid]::NewGuid())
node --import ./tests/require-test-data.mjs --disable-warning=ExperimentalWarning tests/e2e/external-helper-benchmark.ts 400 0,0,0,2000,2000,2000
```

For the base, copy the benchmark script and its `chat.ts` and `benchmark-cli.mjs` fixtures to their matching locations in a checkout of `300c4a0`. Use `400 0,2000` to see the collection failure and `48 0,2000` for completed turns of the same approximate size. The harness uses synthetic data, read-only prompts, and a fake CLI in both checkouts.

## Live comparison

On the computer that exhibited the delay, run the same prompt and synthetic project directly through each real CLI and through OEP. Use the same model and account and record a cold turn plus several resumed turns. Record time to the first CLI event, time to the first visible assistant text, and time to completion. Compare the native timestamps with the matching OEP turn's 「進階」 values, including queue, project sync, readiness, and change detection. Measure the Gateway separately using the same prompt, since its chat execution path and model connection differ.
