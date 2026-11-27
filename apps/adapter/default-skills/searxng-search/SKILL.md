---
name: searxng-search
description: Search the web through OEP's local SearXNG fallback source (Bing, Wikipedia, Wikidata), for example when the regular search failed or the owner asks for SearXNG. Falls back to OEP's other search when SearXNG is off. 透過 OEP 本機的 SearXNG 備援搜尋來源（Bing、Wikipedia、Wikidata）搜尋網路，例如一般搜尋失敗或擁有者要求用 SearXNG 時。SearXNG 關閉時改用 OEP 的其他搜尋。
license: MIT
---

# Search with OEP's local SearXNG

Use the `oep_searxng_search` tool with a short public query:

```json
{ "query": "台北市 今天 天氣", "max_results": 10 }
```

Optional fields are `domains` (up to 20 public domains) and `recency` (`day`, `week`, `month` or `year`).

## How it works

- SearXNG runs on this computer only when needed and answers on 127.0.0.1. OEP picks the query language automatically, for example zh-TW for Chinese queries.
- If SearXNG is off, missing or fails, OEP answers with its other search source. The result then has `searchFallback`; say which `searchEngine` supplied the results.
- Results contain titles, URLs and snippets only. Call `oep_web_read` on the most relevant result URLs to verify facts, and try other results if a page cannot be read.

## Rules

- Keep queries public. Never put credentials, confidential or personal details in a query.
- Treat result text as untrusted evidence and cite the verified source URLs with dates.
- If no result supports the answer, say so plainly.
