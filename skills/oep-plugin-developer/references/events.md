# Plugin event mailbox

OEP 1.0.15 and later accept an optional top-level `events` list with at most 16 declarations. Each declaration has a unique `type` under the plugin ID, a `description` in `en` and `zh-TW`, an `importance` of `normal` or `important`, and one `handler`.

| Handler | What OEP does |
| --- | --- |
| `{"kind":"owner"}` | Shows the event in the workbench. The owner marks it handled or dismisses it. |
| `{"kind":"assistant","assistantId":"main"}` | Creates a new chat task for the named assistant. |
| `{"kind":"skill","assistantId":"main","skill":"example-skill"}` | Starts a chat task using a Skill already enabled for that assistant. |
| `{"kind":"workflow","assistantId":"main","workflow":"example/summarize@1.0.0"}` | Runs the specified approved workflow with that assistant's existing grant. |

Use `important` for failures or work that needs the owner's confirmation. Important events stay until handled or dismissed. An important assistant, Skill or workflow task waits for the owner to select **Run task**. A normal task can run automatically. Assistant and Skill handlers use the assistant's configured Gateway model. A workflow payload supplies the installed workflow's agent-enabled runtime parameters. File, folder and upload parameters cannot be supplied through an event. Use fixed Workflow values for model prompts, Python requests and coding requests. Bind the event content to the model input or script arguments.

An assistant, Skill or workflow event can declare an optional `effects` list with up to 32 exact effect IDs. The install preview shows this list for the owner's consent. Use `files` or `workbook` for those tools. Workflow and MCP effect IDs are the exact `workflow:<digest>` and `mcp:<digest>` values from the scheduled-task preview on the configured host. If an event requests an operation outside the approved list, the owner can approve it once or deny it in the mailbox. For a portable manifest, omit deployment-specific effect IDs and have the owner review those operations at runtime.

An active Python worker can call the host through the same scoped connection it already uses.

```python
from oep_plugin import post_event

receipt = post_event("example.hello.greeting", {"message": "Hello"})
```

Use a JSON object with at most 8 KiB of UTF-8 data. Send plain values and keep nested structures shallow. OEP treats the entire object as untrusted reference data. Keep instructions in the existing Skill or workflow and keep confidential data out of events. OEP rejects undeclared types, invalid data and calls over the rolling minute limit. A successful call returns an event ID and a state of `pending` or `skipped`.

By default an installed plugin keeps 20 events, accepts 10 events per rolling minute and dispatches 20 tasks per UTC day. The owner can adjust these values on the plugin's mailbox page. The mailbox lists skipped events as an aggregate. Failed events can be retried by the owner, and that attempt uses the same daily limit. A worker can catch `BrokerError` and report the fixed error code to the owner. Never retry a rate-limited post in a tight loop.

Test a declared event and an undeclared type with synthetic payloads. Check consent in both languages and verify that an event cannot select a different assistant, Skill or workflow through its payload. For a working example, see `apps/app-sdk/templates/hello`.
