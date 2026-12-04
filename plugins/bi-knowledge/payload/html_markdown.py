# Ported from dragon0816/agentic-engineering-platform feature_plugins/bi_knowledge/python/aep_bi/cards/html_markdown.py @ 861d0c0ca0813073f3944d4aff88818980beff2a, used with the rights holder's permission
"""Read article content as Markdown while retaining explicit citation anchors."""

import json
import re
from html.parser import HTMLParser
from urllib.parse import quote

from html_media import MAX_INLINE_BYTES, MAX_ROWS, StaticSvg, Table, chart_table, inline_image

_SKIP = frozenset({
    "script", "style", "noscript", "template", "head",
    "form", "button", "iframe", "select", "textarea", "object", "dialog",
})
_VOID = frozenset({
    "br", "hr", "img", "meta", "link", "input", "source", "area", "base", "col", "wbr", "track",
})
_BLOCKS = frozenset({
    "p", "div", "section", "article", "main", "header", "blockquote", "ul", "ol", "li",
    "table", "tr", "pre", "figure", "figcaption", "dl", "dt", "dd", "address", "body", "nav", "footer", "aside",
})
_HEADINGS = {f"h{n}": n for n in range(1, 7)}
_LANDMARKS = frozenset({"navigation", "banner", "complementary", "contentinfo"})
_CHROME = re.compile(
    r"(?:^|[\s_-])(?:site-header|site-footer|site-nav|navbar|breadcrumb[s]?|"
    r"translate(?:-btn|-button)?|edlink|skip-link|permalink|post-navigation|"
    r"article-actions|pagination|comments|sidebar)(?:$|[\s_-])",
    re.IGNORECASE,
)
_AD_TOKENS = frozenset({
    "ad", "ads", "adslot", "adsbygoogle", "advert", "advertisement", "advertising",
    "sponsor", "sponsored", "sponsorship", "promo", "promotion", "promotional", "outbrain", "taboola",
})
_UI_TOKENS = frozenset({
    "banner", "cookie", "cookies", "consent", "newsletter", "subscribe", "share", "sharing",
    "social", "related", "recommend", "recommended", "recommendation", "recommendations",
})
_CLUTTER_TOKENS = _AD_TOKENS | _UI_TOKENS
_MEDIA = frozenset({"table", "figure", "figcaption", "img", "picture", "svg", "canvas"})
_MEDIA_DATA = frozenset({"data-src", "data-original", "data-lazy-src", "data-srcset", "data-image",
                         "data-label", "data-value", "data-for"})
_TOKEN = re.compile(r"[a-z0-9]+")
_CHARSET_RE = re.compile(rb"<meta[^>]+charset=[\"']?([A-Za-z0-9_-]+)", re.IGNORECASE)
_ANCHOR_TEXT = re.compile(r"^(?:#[\w.:%-]*|[¶§]+)$", re.UNICODE)
_CHART = re.compile(r"chart|graph|plot|diagram|圖表|曲線|趨勢圖", re.IGNORECASE)
_ASSET_REF = re.compile(r"\]\(bi-asset:(image:\d+)\)")


def _srcset(value):
    return re.findall(r"(?:^|,)\s*(data:[^\s]+|[^\s,]+)(?:\s+[^,]*)?", value)


def _clutter(tag, attrs, role, inside, media):
    if (tag == "iframe" or role in {"menu", "toolbar", "button"} or
            not inside and (tag in {"header", "nav", "footer", "aside"} or role in _LANDMARKS)):
        return True
    identity = attrs.get("id", "") + " " + attrs.get("class", "")
    if _CHROME.search(identity) or "sponsored" in attrs.get("rel", "").lower().split():
        return True
    tokens = set(_TOKEN.findall(identity.lower()))
    # Figure labels and chart data describe the evidence (for example, "Share price").
    if not media:
        tokens.update(_TOKEN.findall(attrs.get("aria-label", "").lower()))
    for name, value in attrs.items():
        if name.startswith("data-") and name not in _MEDIA_DATA and not name.startswith("data-chart"):
            if value.strip().lower() in {"false", "0", "no"}:
                continue
            tokens.update(_TOKEN.findall(name[5:]))
            if not media:
                tokens.update(_TOKEN.findall(value.lower()))
    return bool(tokens & (_AD_TOKENS if media else _CLUTTER_TOKENS))


class _Reader(HTMLParser):
    def __init__(self, remove_clutter, rich):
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
        self.remove_clutter = remove_clutter
        self.removed_blocks = 0
        self.region_images = {}
        self.rich = rich

    def _scope(self):
        frame = self.stack[-1] if self.stack else {}
        return frame.get("article_id", 0), frame.get("main_id", 0)

    def _emit(self, text, tag=None, anchor=None):
        if not text or _ANCHOR_TEXT.fullmatch(text):
            return
        frames = [frame for frame in self.stack if frame["tag"] in _HEADINGS or frame["tag"] in _BLOCKS]
        block = frames[-1] if frames else {}
        tag = tag or block.get("tag")
        article, main = self._scope()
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
        parent = self.stack[-1] if self.stack else {}
        inside = article or main or parent.get("inside")
        media = tag in _MEDIA or parent.get("media")
        if self.rich and not parent.get("hidden") and "hidden" not in values:
            video = tag == "video" or tag == "source" and parent.get("tag") == "video"
            embed = tag == "iframe" and re.search(r"youtube(?:-nocookie)?\.com/|youtu\.be/|vimeo\.com/|\.mp4(?:\?|$)", values.get("src", ""), re.I)
            if (video or embed) and values.get("src"):
                from convert_media import link
                self._flush()
                self._emit(link(values.get("title") or "Video", values["src"], relative=True))
        clutter = not parent.get("hidden") and self.remove_clutter and _clutter(tag, values, role, inside, media)
        if clutter:
            self.removed_blocks += 1
        hidden = parent.get("hidden") or clutter or tag in _SKIP or "hidden" in values or values.get("aria-hidden", "").lower() == "true"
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
        if not hidden and (tag in _HEADINGS or tag in _BLOCKS or article or main):
            self._flush()
        if article or main:
            self._regions += 1
        self.stack.append({
            "tag": tag, "hidden": hidden,
            "inside": inside, "media": media,
            "article": article, "main": main,
            "article_id": parent.get("article_id", 0) or (self._regions if article else 0),
            "main_id": parent.get("main_id", 0) or (self._regions if main else 0),
            "anchor": anchor if len(anchor) <= 120 and tag in {*_HEADINGS, "p", "li", "blockquote", "table", "pre"} else "",
        })
        if (tag == "script" and not parent.get("hidden") and not clutter and
                values.get("type", "").lower() == "application/json" and len(self.chart_json) < 100):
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
        if self.rich and tag == "a" and not hidden and values.get("href"):
            self.stack[-1]["link"] = (len(self._line), values["href"])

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
        scope = self._scope()
        count = self.region_images.get(scope, 0)
        if count >= 100:
            return
        self.region_images[scope] = count + 1
        inline = [url for url in urls if url.lower().startswith("data:")]
        urls = list(dict.fromkeys(url for url in urls if url and len(url) <= 2048 and not url.lower().startswith("data:")))[:8]
        self._flush()
        asset = f"image:{len(self.images) + 1}"
        image = {"asset": asset, "urls": urls, "chart": chart or bool(_CHART.search(" ".join([alt, attrs.get("class", ""), *urls])))}
        image["embedded"] = embedded
        image["inline"] = inline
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
            if "link" in frame:
                from convert_media import link
                start, address = frame["link"]
                label = "".join(self._line[start:]).strip()
                if label and not _ANCHOR_TEXT.fullmatch(label):
                    self._line[start:] = [link(label, address, relative=True)]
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


def read(data, declared="", remove_clutter=True, rich=False):
    reader = _Reader(remove_clutter, rich)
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
    chosen = max((key for key in articles if articles[key][-1]), key=articles.get, default=0) if remove_clutter else 0
    use_main = remove_clutter and any(main for _, main, *_ in reader.blocks)
    kept = [row[2:] for row in reader.blocks if (row[0] == chosen if chosen else row[1] or not use_main)]
    title = next((text for level, _, _, text in kept if level == 1), page_title)
    section = title
    segments = []
    assets = []
    image_limit = (8 * MAX_INLINE_BYTES) if rich else MAX_INLINE_BYTES
    embedded_limit = 32 * MAX_INLINE_BYTES if rich else MAX_INLINE_BYTES
    embedded_images = set()
    images = {image["asset"]: image for image in reader.images}
    asset_ids = {}
    for level, bullet, anchor, text in kept:
        tables = []
        for asset in dict.fromkeys(_ASSET_REF.findall(text)):
            if asset not in images:
                continue
            image = images.pop(asset)
            datasets, data_id = image.pop("datasets"), image.pop("data_id")
            table = next((table for raw in [*datasets, reader.chart_json.get(data_id)] if (table := chart_table(raw))), "")
            if table:
                tables.append(table)
                image["chart"] = False
            embedded = image.pop("embedded")
            inline = image.pop("inline")
            replacement = asset_ids.setdefault(asset, f"image:{min(len(asset_ids) + 1, 999)}")
            if len(assets) < (100 if rich else 12):
                if not embedded:
                    embedded = next((decoded for url in inline if (decoded := inline_image(url, image_limit))), None)
                if embedded:
                    encoded = embedded["base64"]
                    size = len(encoded) * 3 // 4 - len(encoded) + len(encoded.rstrip("="))
                    if encoded in embedded_images or size <= embedded_limit:
                        if encoded not in embedded_images:
                            embedded_limit -= size
                            embedded_images.add(encoded)
                        image["embedded"] = embedded
                assets.append({**image, "asset": replacement})
        text = _ASSET_REF.sub(lambda match: f"](bi-asset:{asset_ids.get(match[1], match[1])})", text)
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
    return title[:300], segments, assets, reader.removed_blocks + len(reader.blocks) - len(kept)
