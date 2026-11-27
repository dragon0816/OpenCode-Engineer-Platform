# OEP 1.0.12 permissions and RPC

The manifest requires all five fields below. The host checks the current owner page grant, package digest, enabled generation, applicable job, and per-method policy. A declaration grants only the implemented operation. The user's permission prompt is part of local install and update.

| Field | Allowed values | Actual scope |
| --- | --- | --- |
| `operations` | Unique subset of `data.read`, `data.write`, `worker.run`, `review.submit`, `publish.request`, `progress.emit` | `worker.run` accompanies the declared worker grant. `review.submit` is required for review types, and collections require both data operations. |
| `dataScope` | `none`, `plugin-workspace` | Data operations require `plugin-workspace`. Current file access is scoped by plugin ID, with no separate project or assistant sub-scope. |
| `workers` | Array of declared Python worker IDs | List every declared worker once, with `worker.run` iff the array is nonempty. |
| `modelBroker` | `none`, `approved-gateway` | A permitted job can request a bounded model completion through the configured host Gateway. Selected confidential sources block this call. |
| `sourceBroker` | `none`, `approved-sources` | Owner-selected uploads and host-approved references or links. Runtime source IDs are scoped to the grant and selected into a job. |

Use only the implemented methods below. Code against the checked-out host and tests when building a grant-bearing integration. A declarative page can use only the actions OEP supplies.

| Callers | Methods |
| --- | --- |
| Page host or worker | `sources.list`, `sources.read` with source grant and scoped IDs. `data.read`, `data.write` with their operations and scoped relative paths. `drafts.create`, `reviews.status` with `review.submit` and plugin ownership. |
| Page host | `components.list`, `jobs.start`, `jobs.status`, `jobs.cancel`, `sources.reference`, `sources.url`, `publish.request`. The host owns the panel and event-stream endpoints. `publish.request` checks review status and returns the review route for the owner. |
| Worker only | `progress.emit` with its operation, `models.complete` with approved Gateway, `reviews.propose` with `review.submit`, an owned draft and a selected source. |

`bi.*` methods belong to the bundled BI plugin and its exact page and worker. The BI OCR callback is also internal. Unknown methods fail. There are no generic collection mutations, arbitrary route or network access, secret retrieval, direct DB access, automatic publishing, or plugin workflow and skill dispatch. A worker can write its sandbox output during a run; generic result delivery is the bounded JSON returned by `run`.

Default to `none` for all brokers and data scope. Ask for only the permissions a visible user action needs. Keep secrets out of prompts, payloads and fixtures. Send selected data to a broker only for an approved purpose, and keep sensitive data local. Use scoped IDs and broker calls instead of user paths or direct sockets. Let the host perform publication after the owner reviews the evidence.
