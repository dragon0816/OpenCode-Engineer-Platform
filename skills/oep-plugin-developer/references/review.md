# Pre-submission checklist

- [ ] The package identifies a stable publisher namespace, component IDs and SemVer versions, tested OEP range, and bilingual name and UI text.
- [ ] All components have a runtime path in the target release. Standalone Skill and Workflow imports have instructions. No integration depends on BI-only methods or proposed host APIs.
- [ ] Each requested permission has a user-visible purpose. Tests cover relevant allowed and denied calls. Data stays within plugin ownership. There are no secrets or real data, direct network requests, subprocesses, or uncatalogued dependencies.
- [ ] Windows Python 3.12 worker runs in OEP isolation using synthetic data. Keyboard, focus, locale, progress, cancellation and error states have been exercised as applicable.
- [ ] Supported upgrades and rollback work with representative prior synthetic state. Data contracts, export or recovery expectations, and incompatible changes are documented. No plugin-provided host SQL or migrations are required by the package.
- [ ] Validation and packing succeeded. The handoff includes the source revision, archive SHA-256, permissions and data handling, exact test results, and known limits. The package is labelled unsigned development unless an authorized release process has signed and verified it.
