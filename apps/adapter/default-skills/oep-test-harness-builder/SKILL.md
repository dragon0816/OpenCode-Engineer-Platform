---
name: oep-test-harness-builder
description: Build a synthetic test harness for an OEP Workflow before submitting it - invented fixtures, expected outputs, edge cases and trial runs. Use when building or changing a Workflow, Skill or sandbox script, when a Workflow reads images, forms, logs or websites, or when asked how a capability was tested.
license: MIT
---

# Build a test harness before you submit

A harness is the set of synthetic inputs, expected results and trial runs that shows a Workflow does what it claims. The
owner sees your trials in the review panel. Build the harness while you build the Workflow, not afterwards.

## 1. Plan the cases

Write a short table before you write fixtures: case name, input, expected result.

- **Normal case:** a typical input that should pass.
- **Edge cases:** empty input, a missing value, the largest size you support, an unusual encoding (UTF-8 with and without a
  BOM, Big5), dates in another format, extra whitespace.
- **Failure cases:** a wrong file type, a value of the wrong type, a field that is not on the page, a site that is not on
  the allowlist. The expected result is a clear failure, not a wrong answer.
- **Uncertain cases** for OCR and field extraction: a field whose text does not look like its type (for example an e-mail
  with "at" instead of "@") must go to the confirmation form.

## 2. Make synthetic fixtures

- Invent every name, company, address, number and value. Use `example.test`, `example.com` or `example.org` for e-mail
  addresses and websites, and documentation addresses such as `192.0.2.10`. Never copy real people, customers, business
  cards, questionnaires or company data into a fixture, even when the person shows you one. Describe its layout instead.
- Create fixtures with `oep_python` in the sandbox and keep them small:
  - text, CSV and JSON with the standard library or `oep_logkit`;
  - spreadsheets with `openpyxl` (bundled data pack);
  - images for OCR: draw clear printed text on a white background (for example render a one-page PDF, or write PNG
    pixels), one label and value per line, such as `Respondent: Alice Example`.
- Check an image fixture with `oep_ocr.recognize(...)` in the sandbox before you rely on it: OCR must read your labels.

## 3. Write the expected outputs

- For text or CSV outputs, write the exact expected text (a golden file) or the key values that must appear.
- For numbers, state the rule (row count, sum, pass/fail count) and compute it independently in the trial script.
- For field extraction, list each field's expected value and whether it should need confirmation.
- Use `expect` in `oep_build_trial` for text that must appear in the outputs.

## 4. Run the trials

1. `oep_build_check` until it passes.
2. `oep_build_trial` once per case with its `parameters` and `case` name. Writes and website submissions are only planned
   in a trial, and a trial never counts as the owner's preview.
3. Files chosen at run time (`upload` parameters) cannot be attached to your trial. Test the processing in `oep_python` with
   your synthetic files, and ask the owner to run the preview with a synthetic file you describe or produce.
4. Website steps reach only the declared origins. Without a test site you can only check the definition; list the real
   site run under `notCovered`.
5. When a trial fails, fix the cause, not the expectation. Never weaken an expected result to make a trial pass.

## 5. Report

In `oep_build_submit`, summarize the cases and their results, and list in `notCovered` what you could not test: real
documents, real sites and sign-ins, other OCR languages, Gateway image recognition, very large inputs.

This OEP Skill follows the test plan in OEP's capability builder design (proof bundle and synthetic data rules).
