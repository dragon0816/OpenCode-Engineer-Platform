# Ported from dragon0816/agentic-engineering-platform feature_plugins/bi_knowledge/python/aep_bi/cards/html_markdown.py @ 861d0c0ca0813073f3944d4aff88818980beff2a, used with the rights holder's permission
"""Read article content as Markdown while retaining explicit citation anchors."""

import re
from html.parser import HTMLParser
from urllib.parse import quote

_SKIP = frozenset({
    "script", "style", "noscript", "svg", "template", "head", "nav", "footer",
    "form", "button", "iframe", "select", "textarea", "canvas", "object", "dialog", "aside",
})
_VOID = frozenset({
    "br", "hr", "img", "meta", "link", "input", "source", "area", "base", "col", "wbr", "track",
})
_BLOCKS = frozenset({
    "p", "div", "section", "article", "main", "header", "blockquote", "ul", "ol", "li",
    "table", "tr", "pre", "figure", "figcaption", "dl", "dt", "dd", "address", "body",
})
_HEADINGS = {f"h{n}": n for n in range(1, 7)}
_ROLES = frozenset({"navigation", "banner", "complementary", "contentinfo", "menu", "toolbar", "button"})
_CHROME = re.compile(
    r"(?:^|[\s_-])(?:site-header|site-footer|site-nav|navbar|breadcrumb[s]?|"
    r"share(?:-buttons|-links|-bar)?|sharing|social(?:-links|-icons)?|"
    r"translate(?:-btn|-button)?|edlink|skip-link|permalink|post-navigation|"
    r"article-actions|related(?:-posts|-articles|-content)?|"
    r"recommended(?:-posts|-articles)?|pagination|cookie-banner|comments|sidebar)(?:$|[\s_-])",
    re.IGNORECASE,
)
_PROMOTION = re.compile(
    r"(?:\b(?:ads|adslot|adsbygoogle|advert|advertisement|advertising|"
    r"advertorial|sponsor|sponsored|sponsorship|promo|promotion|promotional)(?:$|[\s_-])"
    r"|(?:^|\s)ad(?:$|\s|[-_](?:banner|block|card|container|label|placement|slot|unit|wrapper)\b))",
    re.IGNORECASE,
)
_CHARSET_RE = re.compile(rb"<meta[^>]+charset=[\"']?([A-Za-z0-9_-]+)", re.IGNORECASE)
_ANCHOR_TEXT = re.compile(r"^(?:#[\w.:%-]*|[¶§]+)$", re.UNICODE)


class _Reader(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.title_parts = []
        self.meta_title = ""
        self.blocks = []
        self.stack = []
        self._line = []
        self._in_title = False
        self._regions = 0

    def _flush(self):
        text = re.sub(r"\s+", " ", "".join(self._line)).strip()
        if text and not _ANCHOR_TEXT.fullmatch(text):
            frames = [frame for frame in self.stack if frame["tag"] in _HEADINGS or frame["tag"] in _BLOCKS]
            block = frames[-1] if frames else {}
            tag = block.get("tag")
            article = next((frame["region"] for frame in self.stack if frame["article"]), 0)
            main = next((frame["region"] for frame in self.stack if frame["main"]), 0)
            row = (article, main, _HEADINGS.get(tag, 0), tag == "li", block.get("anchor", ""), text)
            if not self.blocks or self.blocks[-1] != row:
                self.blocks.append(row)
        self._line.clear()

    def handle_starttag(self, tag, attrs):
        values = {key.lower(): value or "" for key, value in attrs}
        role = values.get("role", "").lower()
        if tag == "meta" and (values.get("property") or values.get("name", "")).lower() in ("og:title", "twitter:title"):
            self.meta_title = self.meta_title or values.get("content", "")
        if tag == "title":
            self._in_title = True
        if tag in _VOID:
            if tag in ("br", "hr"):
                self._flush()
            return

        article = tag == "article" or role == "article"
        main = tag == "main" or role == "main"
        anchor = values.get("id", "")
        hidden = (
            tag in _SKIP or role in _ROLES or values.get("aria-hidden", "").lower() == "true"
            or "hidden" in values or bool(_CHROME.search(anchor + " " + values.get("class", "")))
            or any(values.get(key, "false").strip().lower() not in ("false", "0", "no")
                   for key in ("data-ad", "data-ad-slot", "data-sponsored", "data-promo"))
            or bool(_PROMOTION.search(" ".join(values.get(key, "") for key in ("id", "class", "aria-label"))))
            or "sponsored" in values.get("rel", "").lower().split()
            or (tag == "header" and not any(frame["article"] or frame["main"] for frame in self.stack))
        )
        if tag in _HEADINGS or tag in _BLOCKS or article or main:
            self._flush()
        if article or main:
            self._regions += 1
        self.stack.append({
            "tag": tag, "hidden": hidden or bool(self.stack and self.stack[-1]["hidden"]),
            "article": article, "main": main, "region": self._regions,
            "anchor": anchor if len(anchor) <= 120 and tag in {*_HEADINGS, "p", "li", "blockquote", "tr", "pre"} else "",
        })
        if tag in ("td", "th") and self._line:
            self._line.append(" | ")

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in _VOID:
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        if tag == "title":
            self._in_title = False
        for index in range(len(self.stack) - 1, -1, -1):
            frame = self.stack[index]
            if frame["tag"] != tag:
                continue
            if not frame["hidden"] and (tag in _HEADINGS or tag in _BLOCKS or frame["article"] or frame["main"]):
                self._flush()
            del self.stack[index:]
            break

    def handle_data(self, data):
        if self._in_title:
            self.title_parts.append(data)
        elif not self.stack or not self.stack[-1]["hidden"]:
            self._line.append(data)

    def close(self):
        super().close()
        self._flush()


def decode(data, declared=""):
    named = _CHARSET_RE.search(data[:4096])
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        return data.decode("utf-16")
    for candidate in ("utf-8-sig" if data.startswith(b"\xef\xbb\xbf") else "",
                      named.group(1).decode("ascii") if named else "", declared, "utf-8"):
        if candidate:
            try:
                return data.decode(candidate)
            except (LookupError, UnicodeError):
                continue
    raise UnicodeError("HTML encoding")


def read(data, declared=""):
    reader = _Reader()
    reader.feed(decode(data, declared))
    reader.close()
    page_title = re.sub(r"\s+", " ", reader.meta_title or "".join(reader.title_parts)).strip()
    articles = {}
    for article, main, level, _, _, text in reader.blocks:
        if not article:
            continue
        inside, heading, length = articles.get(article, (False, False, 0))
        articles[article] = (inside or bool(main), heading or (level == 1 and bool(page_title) and text in page_title),
                             length + (len(text) if not level else 0))
    # A heading in the page title is a strong signal. Body length breaks ties between articles.
    chosen = max(articles, key=articles.get, default=0)
    if chosen and not articles[chosen][-1]:
        chosen = 0
    use_main = any(main for _, main, *_ in reader.blocks)
    kept = [row[2:] for row in reader.blocks if (row[0] == chosen if chosen else row[1] or not use_main)]
    title = next((text for level, _, _, text in kept if level == 1), page_title)
    section = title
    segments = []
    for level, bullet, anchor, text in kept:
        if level:
            section = text
        markdown = ("#" * level + " " if level else "- " if bullet else "") + text
        previous = segments[-1] if segments else None
        if previous and not level and not anchor and previous["title"] == section[:300] and len(previous["text"]) + len(markdown) < 1400:
            previous["text"] += "\n\n" + markdown
        else:
            locator = f"#{quote(anchor, safe='')}" if anchor else f"paragraph:{len(segments) + 1}"
            segments.append({"locator": locator, "title": section[:300], "text": markdown})
    return title[:300], segments
