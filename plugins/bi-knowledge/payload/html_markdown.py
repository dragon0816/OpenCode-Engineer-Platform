# Ported from dragon0816/agentic-engineering-platform feature_plugins/bi_knowledge/python/aep_bi/cards/html_markdown.py @ 861d0c0ca0813073f3944d4aff88818980beff2a, used with the rights holder's permission
"""Read article content as Markdown while retaining explicit citation anchors."""

import json
import re
from html.parser import HTMLParser
from urllib.parse import quote

from html_media import MAX_INLINE_BYTES, MAX_ROWS, StaticSvg, Table, chart_table, inline_image

_SKIP = frozenset({
    "script", "style", "noscript", "template", "head", "nav", "footer",
    "form", "button", "iframe", "select", "textarea", "object", "dialog", "aside",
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
_CHART = re.compile(r"chart|graph|plot|diagram|圖表|曲線|趨勢圖", re.IGNORECASE)


def _srcset(value):
    return re.findall(r"(?:^|,)\s*(data:[^\s]+|[^\s,]+)(?:\s+[^,]*)?", value)


class _Reader(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.title_parts = []
        self.meta_title = ""
        self.blocks = []
        self.images = []
        self.stack = []
        self._line = []
        self._in_title = False
        self._regions = 0
        self.table = None
        self.graph = None
        self.chart_json = {}

    def _emit(self, text, tag=None, anchor=None):
        if not text or _ANCHOR_TEXT.fullmatch(text):
            return
        frames = [frame for frame in self.stack if frame["tag"] in _HEADINGS or frame["tag"] in _BLOCKS]
        block = frames[-1] if frames else {}
        tag = tag or block.get("tag")
        article = next((frame["region"] for frame in self.stack if frame["article"]), 0)
        main = next((frame["region"] for frame in self.stack if frame["main"]), 0)
        row = (article, main, _HEADINGS.get(tag, 0), tag == "li", block.get("anchor", "") if anchor is None else anchor, text)
        if not self.blocks or self.blocks[-1] != row:
            self.blocks.append(row)
        if tag == "figcaption" and _CHART.search(text):
            figure = next((frame for frame in reversed(self.stack) if frame["tag"] == "figure"), None)
            if figure:
                for image in figure["images"]:
                    image["chart"] = True

    def _flush(self):
        text = re.sub(r"\s+", " ", "".join(self._line)).strip()
        self._line.clear()
        if self.table:
            if text:
                self.table.text(text)
        else:
            self._emit(text)

    def handle_starttag(self, tag, attrs):
        values = {key.lower(): value or "" for key, value in attrs}
        if self.graph:
            self._graph_start(tag, values)
            return
        role = values.get("role", "").lower()
        if tag == "meta" and (values.get("property") or values.get("name", "")).lower() in ("og:title", "twitter:title"):
            self.meta_title = self.meta_title or values.get("content", "")
        if tag == "title":
            self._in_title = True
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
        hidden = hidden or bool(self.stack and self.stack[-1]["hidden"])
        if not hidden and tag in ("svg", "canvas"):
            self._flush()
            self.graph = {"root": tag, "attrs": values, "svg": StaticSvg() if tag == "svg" else None,
                          "capture": None, "datasets": [], "rows": [], "fallback": None}
            self._graph_start(tag, values)
            return
        if tag in _VOID:
            if not hidden and tag in ("br", "hr"):
                self._flush()
            if not hidden and tag in ("img", "source"):
                self._image(tag, values)
            return
        if tag in _HEADINGS or tag in _BLOCKS or article or main:
            self._flush()
        if article or main:
            self._regions += 1
        self.stack.append({
            "tag": tag, "hidden": hidden,
            "article": article, "main": main, "region": self._regions,
            "anchor": anchor if len(anchor) <= 120 and tag in {*_HEADINGS, "p", "li", "blockquote", "table", "pre"} else "",
        })
        if tag == "script" and values.get("type", "").lower() == "application/json" and len(self.chart_json) < 100:
            key = values.get("id") or values.get("data-chart-for") or values.get("data-for")
            if key and len(key) <= 120:
                self.stack[-1]["chart_json"] = {"key": key, "data": [], "size": 0}
        if tag == "table" and not hidden and self.table is None:
            self.table = Table()
            self.stack[-1]["table_root"] = True
        elif self.table and not hidden:
            if tag in ("td", "th", "tr", "table"):
                self._flush()
            self.table.start(tag, values)
        if tag == "picture":
            self.stack[-1]["sources"] = []
        if tag == "figure":
            self.stack[-1]["images"] = []

    def _image(self, tag, attrs):
        picture = next((frame for frame in reversed(self.stack) if frame["tag"] == "picture"), None)
        responsive = _srcset(attrs.get("data-srcset", "")) + _srcset(attrs.get("srcset", ""))
        if tag == "source":
            if picture:
                picture["sources"].extend(responsive[:8 - len(picture["sources"])])
            return
        alt = re.sub(r"\s+", " ", attrs.get("alt", "") or attrs.get("title", "")).strip()[:300]
        urls = [attrs.get(name, "") for name in ("data-src", "data-original", "data-lazy-src")]
        urls += picture["sources"] if picture else []
        urls += responsive + [attrs.get("src", "")]
        self._record_image(alt, urls, attrs)

    def _record_image(self, alt, urls, attrs, embedded=None, datasets=(), chart=False):
        if len(self.images) >= 100:
            return
        if not embedded:
            embedded = next((image for url in urls if url.lower().startswith("data:") and (image := inline_image(url))), None)
        urls = list(dict.fromkeys(url for url in urls if url and len(url) <= 2048 and not url.lower().startswith("data:")))[:8]
        self._flush()
        asset = f"image:{len(self.images) + 1}"
        image = {"asset": asset, "urls": urls, "chart": chart or bool(_CHART.search(" ".join([alt, attrs.get("class", ""), *urls])))}
        image["embedded"] = embedded
        image["datasets"] = [attrs.get("data-chart-data"), attrs.get("data-chart"), *datasets]
        image["data_id"] = attrs.get("data-chart-source") or attrs.get("data-chart", "").removeprefix("#") or attrs.get("id", "")
        self.images.append(image)
        figure = next((frame for frame in reversed(self.stack) if frame["tag"] == "figure"), None)
        if figure:
            figure["images"].append(image)
        self._line.append("![" + alt.replace("\\", "\\\\").replace("[", "\\[").replace("]", "\\]") + f"](bi-asset:{asset})")
        self._flush()

    def _graph_start(self, tag, attrs):
        graph = self.graph
        if not graph["capture"] and len(graph["datasets"]) < 8 and (
            tag in ("metadata", "desc") or tag == "script" and attrs.get("type", "").lower() == "application/json"
        ):
            graph["capture"] = {"key": tag, "data": [], "size": 0}
        if graph["svg"]:
            graph["svg"].start(tag, attrs)
            if "data-label" in attrs and "data-value" in attrs and len(graph["rows"]) < MAX_ROWS:
                graph["rows"].append([attrs["data-label"], attrs["data-value"]])
        elif tag == "img" and graph["fallback"] is None:
            graph["fallback"] = attrs

    def _graph_end(self, tag):
        graph = self.graph
        if graph["svg"]:
            graph["svg"].end(tag)
        if graph["capture"] and tag == graph["capture"]["key"]:
            graph["datasets"].append("".join(graph["capture"]["data"]))
            graph["capture"] = None
        if tag != graph["root"] or graph["svg"] and graph["svg"].stack:
            return
        self.graph = None
        attrs, fallback = graph["attrs"], graph["fallback"] or {}
        urls = [attrs.get(name, "") for name in ("data-image", "data-src", "poster")]
        urls.extend(fallback.get(name, "") for name in ("data-src", "data-original", "data-lazy-src", "src"))
        alt = attrs.get("aria-label") or attrs.get("title") or fallback.get("alt") or tag.upper()
        if graph["rows"]:
            graph["datasets"].append(json.dumps({"columns": ["Label", "Value"], "rows": graph["rows"]}, ensure_ascii=False))
        self._record_image(" ".join(alt.split())[:300], urls, attrs, graph["svg"].image() if graph["svg"] else None,
                           graph["datasets"], chart=True)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in _VOID:
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        if self.graph:
            self._graph_end(tag)
            return
        if tag == "title":
            self._in_title = False
        for index in range(len(self.stack) - 1, -1, -1):
            frame = self.stack[index]
            if frame["tag"] != tag:
                continue
            if "chart_json" in frame:
                payload = frame["chart_json"]
                self.chart_json.setdefault(payload["key"], "".join(payload["data"]))
            if self.table and not frame["hidden"] and tag in ("td", "th", "tr", "table", "thead", "tbody", "tfoot"):
                self._flush()
                self.table.end(tag)
                if frame.get("table_root"):
                    table = self.table
                    self.table = None
                    self._emit(table.markdown(), "table", frame["anchor"])
            if not frame["hidden"] and (tag in _HEADINGS or tag in _BLOCKS or frame["article"] or frame["main"]):
                self._flush()
            del self.stack[index:]
            break

    def handle_data(self, data):
        payload = self.graph["capture"] if self.graph else self.stack[-1].get("chart_json") if self.stack else None
        if payload is not None and payload["size"] <= 48_000:
            payload["size"] += len(data)
            if payload["size"] <= 48_000:
                payload["data"].append(data)
            else:
                payload["data"].clear()
        if self.graph:
            if self.graph["svg"]:
                self.graph["svg"].text(data)
        elif self._in_title:
            self.title_parts.append(data)
        elif not self.stack or not self.stack[-1]["hidden"]:
            self._line.append(data)

    def close(self):
        super().close()
        if self.graph:
            self._graph_end(self.graph["root"])
        self._flush()
        if self.table:
            self.table.end("table")
            self._emit(self.table.markdown(), "table")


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
    assets = []
    embedded_limit = 4 * (MAX_INLINE_BYTES // 3 + 1)
    images = {image["asset"]: image for image in reader.images}
    for level, bullet, anchor, text in kept:
        tables = []
        for asset in dict.fromkeys(re.findall(r"\]\(bi-asset:(image:\d{1,3})\)", text)):
            if asset not in images:
                continue
            image = images.pop(asset)
            datasets, data_id = image.pop("datasets"), image.pop("data_id")
            table = next((table for raw in [*datasets, reader.chart_json.get(data_id)] if (table := chart_table(raw))), "")
            if table:
                tables.append(table)
                image["chart"] = False
            embedded = image.pop("embedded")
            if len(assets) < 12:
                if embedded and len(embedded["base64"]) <= embedded_limit:
                    embedded_limit -= len(embedded["base64"])
                    image["embedded"] = embedded
                assets.append(image)
        if tables:
            text += "\n\n" + "\n\n".join(tables)
        if level:
            section = text
        markdown = ("#" * level + " " if level else "- " if bullet else "") + text
        previous = segments[-1] if segments else None
        if previous and not level and not anchor and previous["title"] == section[:300] and len(previous["text"]) + len(markdown) < 1400:
            previous["text"] += "\n\n" + markdown
        else:
            locator = f"#{quote(anchor, safe='')}" if anchor else f"paragraph:{len(segments) + 1}"
            segments.append({"locator": locator, "title": section[:300], "text": markdown})
    return title[:300], segments, assets
