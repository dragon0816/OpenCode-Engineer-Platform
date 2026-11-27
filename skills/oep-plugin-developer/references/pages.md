# Declarative pages and panels

The host mounts enabled plugin pages in **Main features** and renders strings as text. The manifest binds a view's entry, title key, and locale files. Both locale JSON objects must contain exactly the referenced keys for that view. Use separate catalogs when two views refer to different key sets. Use lowercase keys separated by dots or hyphens. The host accepts at most 16 paragraph keys and 8 actions per page.

```json
{
  "format": "oep.plugin.page/v1",
  "paragraphs": ["page.instructions"],
  "actions": [{ "worker": "example.hello.greet", "labelKey": "action.run" }]
}
```

With the manifest title key `page.title`, each catalog has `page.title`, `page.instructions` and `action.run`. A page action may reference a declared `panel` and `reviewType` by ID. A panel uses the same schema with no actions and opens in the host panel. A source grant adds a single file selector. A review type adds a draft-title field and can surface a review link for a successful proposal. A plain action starts the worker with empty input and no selected sources. The generic page displays state, progress and cancellation. Worker result JSON is available in job updates and is not rendered as custom output by the page.

Write clear action names and short instructions in `zh-TW` and `en`. Verify keyboard navigation, visible focus, button and field names, status announcements, and readability at narrow widths. Use host components for dialog, status and navigation behavior. Raw HTML, plugin JavaScript, CSS, arbitrary forms, custom review screens and arbitrary network calls are outside the release contract.
