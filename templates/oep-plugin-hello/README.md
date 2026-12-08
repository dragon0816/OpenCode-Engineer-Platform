> **Moved:** plugin authoring now lives in [OEP-plugin](https://github.com/dragon0816/OEP-plugin) (SDK, templates, developer Skill and docs). This copy is kept for reference; OEP-plugin is authoritative.

# Hello Plugin for OEP

This example declares a bilingual page, a Python worker and a normal event that notifies the owner. It uses a fixed synthetic result and requests only `worker.run`. The OEP page displays job status, and the greeting appears in the event mailbox.

From the OEP checkout, with Node.js 24, the repository dependencies and Python 3.12 available, run:

```powershell
npm ci
npm run plugin:validate -- templates/oep-plugin-hello
npm run plugin:pack -- templates/oep-plugin-hello
```

The default output is `dist/plugins/example.hello-1.0.0-unsigned-dev.oepplugin`. The packer refuses to overwrite an existing package. In a disposable Windows OEP 1.0.14 test profile, open **Capabilities → Plugins**, choose the file, inspect the worker permission and the greeting event, then confirm local trust. Open **Hello Plugin** under **Main features**, select **Run greeting** and wait for the completed status. In **Event mailbox**, open the greeting data and select **Mark as handled**. The Python worker requires Windows AppContainer and Job isolation supplied by OEP.

Copy the folder to start a plugin. Assign your own publisher namespace and update the component IDs and references together. Keep payload paths relative to `payload/` and leave the generated `files` list to the packer. Use **Capabilities → Skill** for any companion Skill and **Capabilities → Workflows** for a companion Workflow. See the [authoring Skill](../../skills/oep-plugin-developer/SKILL.md) and [Traditional Chinese guide](../../docs/guides/OEP_應用程式開發指南.md).
