# Hello Application for OEP

This example declares a bilingual page, a Python worker and a normal event that notifies the owner. It uses a fixed
synthetic result and requests only `worker.run`. The OEP page shows the job status, and the greeting appears in the
event mailbox.

The Application SDK ships inside OEP (1.0.57 and later). In a project folder, from the 終端機 tab or through an agent's
`oep_terminal` command with `cwd: "folder"`, run:

```powershell
oep-app new hello my-app
oep-app validate my-app
oep-app pack my-app
```

`pack` writes `dist/example.hello-1.0.0-unsigned-dev.oepapp` in the project folder and never overwrites an existing
file. Open **能力 → 應用程式 → 從檔案安裝** (Capabilities → Applications → Install from file), choose the file, review
the worker permission and the greeting event, then install. Open **Hello Application** under **Main features**, select
**Run greeting** and wait for the completed status. In **Event mailbox**, open the greeting data and select
**Mark as handled**. The Python worker runs under the Windows AppContainer and Job isolation that OEP supplies.

To start your own Application, give it your publisher namespace (`id`) and update the component IDs, event types and
references together. Keep payload paths relative to `payload/`; the packer writes the `files` list. Raise `version`
before each new package.
