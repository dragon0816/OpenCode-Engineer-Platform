# Card format oep.card/1

A card is one UTF-8 Markdown file: a header between `---` lines, then sections.

```markdown
---
format: oep.card/1
id: x100-calibration-interval
title: X100 calibration interval
tags:
  product: [X100]
  topic: [calibration]
relations:
  - type: part-of
    card: x100-overview
raw:
  - sha256: <the raw file's SHA-256>
    locator: p. 12
---

## Summary
The X100 is calibrated every 18 months.

## Evidence
> Recommended calibration interval: 18 months. [raw 1, p. 12]
```

Header rules (a strict YAML subset):

- `key: value` and lists, indented by two spaces; inline lists `[a, b]`; no `{ }`, anchors, `|` or `>` blocks, tabs.
- Put a value in double quotes when it starts with one of `- ? : , [ ] { } # & * ! | > ' " % @` or a backquote,
  contains `: ` or ` #`, has leading or trailing spaces, or is `yes`, `no`, `on`, `off`, `true`, `false`, `null` or `~`.
- `format`: exactly `oep.card/1`. `id`: `^[a-z0-9]+(-[a-z0-9]+)*$`, 1–80 characters. `title`: one line, 1–200
  characters.
- `tags`: each key is a tag the Skill declares; each value is a list of distinct one-line values (1–100 characters).
  A required tag has at least one value; a single-value tag at most one; a closed tag only its declared values.
- `relations` (optional): `type` declared by the Skill, `card` another card's id.
- `raw`: one or more entries with `sha256` (64 lowercase hex characters) and an optional one-line `locator` (at most
  100 characters).

Sections: a line `## <name>` at the start of a line outside code fences. The order is fixed, always:

1. `## Summary` (1–2,000 characters).
2. `## Evidence`: only `>` quote blocks separated by blank lines; each block's last line ends with `[raw n]` or
   `[raw n, <locator>]`, where `n` is the number of the raw file in the header's `raw` list (1 for the first).
3. the Skill's sections, in the Skill's order.

No other `##` sections; `###` is content. `## Evidence` never comes after a Skill section.
