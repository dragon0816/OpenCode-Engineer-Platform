"""Readable reasons for every refusal, in English and Traditional Chinese.

A reason is a small dict: ``code`` (stable, for the page and tests), ``params`` (the values in the text), ``en`` and
``zh-TW``. The page shows the text for its locale; tests assert on ``code``.
"""

CATALOG = {
    # Header subset (design §2.1).
    "header-missing": ("The file must start with a header between two lines of ---.",
                       "檔案開頭必須是夾在兩行 --- 之間的標頭。"),
    "header-unclosed": ("The header has no closing --- line.", "標頭缺少結尾的 --- 行。"),
    "header-tab": ("Line {line}: tabs are not allowed in the header; indent with spaces.",
                   "第 {line} 行：標頭不可使用 Tab，請用空格縮排。"),
    "header-indent": ("Line {line}: indent by two spaces per level.", "第 {line} 行：每一層請縮排兩個空格。"),
    "header-syntax": ("Line {line}: {detail}.", "第 {line} 行：{detail}。"),
    "header-duplicate": ("Line {line}: the key {key} appears twice.", "第 {line} 行：鍵 {key} 重複出現。"),
    "header-unsupported": ("Line {line}: {construct} is not part of the header format.",
                           "第 {line} 行：標頭格式不支援 {construct}。"),
    "header-no-value": ("Line {line}: {key} has no value.", "第 {line} 行：{key} 沒有值。"),
    "header-encoding": ("The file is not UTF-8 text.", "檔案不是 UTF-8 文字。"),
    # Card format oep.card/1 (design §2.2).
    "card-format": ("format must be oep.card/1.", "format 必須是 oep.card/1。"),
    "card-unknown-key": ("The header key {key} is not part of oep.card/1.", "標頭鍵 {key} 不屬於 oep.card/1 格式。"),
    "card-id": ("id {id} is not valid: use 1–80 lowercase letters, digits and single hyphens.",
                "id {id} 不合規定：只能用 1–80 個小寫英文字母、數字與單一連字號。"),
    "card-id-reserved": ("id {id} is a reserved Windows name.", "id {id} 是 Windows 保留名稱。"),
    "card-id-file": ("id {id} must equal the file name ({file}).", "id {id} 必須和檔名（{file}）相同。"),
    "card-id-duplicate": ("Another card in this run already has id {id}.", "這次已有另一張卡片使用 id {id}。"),
    "card-id-imported": ("id {id} belongs to an imported card that stays.", "id {id} 已由保留的匯入卡片使用。"),
    "card-title": ("title must be one line of 1–200 characters.", "title 必須是一行、1–200 個字元。"),
    "card-tags-map": ("tags must be a map of tag names to lists of values.", "tags 必須是「標籤名稱：值的清單」。"),
    "card-tag-undeclared": ("The tag {tag} is not declared by the Skill.", "標籤 {tag} 不在 Skill 宣告的標籤中。"),
    "card-tag-list": ("The tag {tag} must have a list of values.", "標籤 {tag} 的值必須是清單。"),
    "card-tag-value": ("A value of the tag {tag} must be one line of 1–100 characters.",
                       "標籤 {tag} 的值必須是一行、1–100 個字元。"),
    "card-tag-repeated": ("The tag {tag} repeats the value {value}.", "標籤 {tag} 重複了值 {value}。"),
    "card-tag-required": ("Missing required tag {tag}.", "缺少必填標籤 {tag}。"),
    "card-tag-single": ("The tag {tag} takes at most one value.", "標籤 {tag} 最多只能有一個值。"),
    "card-tag-closed": ("The tag {tag} does not allow the value {value}.", "標籤 {tag} 不接受值 {value}。"),
    "card-relations": ("relations must be a list of entries with type and card.",
                       "relations 必須是含 type 與 card 的清單。"),
    "card-relation-type": ("The relation type {type} is not declared by the Skill.",
                           "關聯類型 {type} 不在 Skill 宣告的類型中。"),
    "card-relation-card": ("A relation must name another card's id (got {card}).",
                           "關聯必須指向另一張卡片的 id（目前是 {card}）。"),
    "card-relation-duplicate": ("The relation {type} → {card} is listed twice.", "關聯 {type} → {card} 重複列出。"),
    "card-raw": ("raw must list 1 or more entries with sha256.", "raw 必須列出至少一筆含 sha256 的項目。"),
    "card-raw-sha": ("raw {n}: sha256 must be 64 lowercase hexadecimal characters.",
                     "raw 第 {n} 筆：sha256 必須是 64 個小寫十六進位字元。"),
    "card-raw-missing": ("The cited raw file (SHA-256 {short}…) is not in the KB or in this run's files.",
                         "引用的原始資料（SHA-256 {short}…）不在知識庫，也不在這次的檔案裡。"),
    "card-raw-locator": ("raw {n}: locator must be one line of at most 100 characters.",
                         "raw 第 {n} 筆：locator 必須是一行、最多 100 個字元。"),
    "card-raw-key": ("raw {n}: the key {key} is not allowed.", "raw 第 {n} 筆：不允許鍵 {key}。"),
    "card-before-sections": ("Text before ## Summary is not allowed.", "## Summary 之前不可有其他文字。"),
    "card-section-missing": ("Missing required section ## {name}.", "缺少必要段落 ## {name}。"),
    "card-section-undeclared": ("The section ## {name} is not declared by the Skill.",
                                "段落 ## {name} 不在 Skill 宣告的段落中。"),
    "card-section-repeated": ("The section ## {name} appears more than once.", "段落 ## {name} 出現不只一次。"),
    "card-section-order": ("The section ## {name} is out of order: Summary, Evidence, then the Skill's order.",
                           "段落 ## {name} 順序不對：先 Summary、Evidence，再依 Skill 的順序。"),
    "card-summary": ("## Summary must have 1–2,000 characters.", "## Summary 必須有 1–2,000 個字元。"),
    "card-evidence-empty": ("## Evidence needs at least one quote block.", "## Evidence 至少需要一段引用（> 開頭）。"),
    "card-evidence-text": ("## Evidence may only hold quote blocks (lines starting with >) separated by blank lines.",
                           "## Evidence 只能有以空行分隔的引用段落（以 > 開頭的行）。"),
    "card-evidence-cite": ("Quote block {block} in ## Evidence must end with [raw n] or [raw n, locator].",
                           "## Evidence 第 {block} 段引用的最後一行必須以 [raw n] 或 [raw n, 位置] 結尾。"),
    "card-evidence-range": ("Quote block {block} cites [raw {n}], but the card lists {count} raw file(s).",
                            "## Evidence 第 {block} 段引用 [raw {n}]，但卡片只列出 {count} 筆原始資料。"),
    "card-not-md": ("Card files must be .md files.", "卡片檔必須是 .md 檔。"),
    "card-skill-failed": ("The card no longer conforms to the new Skill: {detail}",
                          "這張卡片不符合新的 Skill：{detail}"),
    # Skill contract (design §2.3).
    "skill-name": ("The Skill needs a name of one line (1–100 characters).", "Skill 需要一行的 name（1–100 個字元）。"),
    "skill-description": ("description must be one line.", "description 必須是一行。"),
    "skill-card-format": ("card-format must be oep.card/1.", "card-format 必須是 oep.card/1。"),
    "skill-unknown-key": ("The Skill header key {key} is not known.", "Skill 標頭鍵 {key} 無法辨識。"),
    "skill-tag-name": ("The tag name {tag} is not valid: a lowercase letter, then up to 39 letters, digits or hyphens.",
                       "標籤名稱 {tag} 不合規定：小寫字母開頭，之後最多 39 個小寫字母、數字或連字號。"),
    "skill-tag-option": ("The tag {tag} has an unknown option {option}.", "標籤 {tag} 有無法辨識的設定 {option}。"),
    "skill-tag-boolean": ("The tag option {tag}.{option} must be true or false.",
                          "標籤設定 {tag}.{option} 必須是 true 或 false。"),
    "skill-tag-values": ("The values of the tag {tag} must be a list of distinct one-line values (1–100 characters).",
                         "標籤 {tag} 的 values 必須是不重複、一行、1–100 個字元的清單。"),
    "skill-tags": ("tags must be a map of tag names to options.", "tags 必須是「標籤名稱：設定」的對照。"),
    "skill-relation": ("The relation type {type} is not valid or repeated.", "關聯類型 {type} 不合規定或重複。"),
    "skill-relations": ("relations must be a list of relation type names.", "relations 必須是關聯類型名稱的清單。"),
    "skill-sections": ("sections must be a list of entries with name.", "sections 必須是含 name 的清單。"),
    "skill-section": ("The section name {name} is not valid, reserved or repeated.",
                      "段落名稱 {name} 不合規定、是保留名稱或重複。"),
    "skill-section-option": ("The section {name} has an unknown option {option}.", "段落 {name} 有無法辨識的設定 {option}。"),
    # Raw files and conversion (design §2.4, §3.2).
    "raw-image-format": ("Please convert the image to PNG or JPEG first.", "請先把圖片轉成 PNG 或 JPEG"),
    "raw-no-text": ("This file has no readable text.{warning}", "這個檔案沒有可讀的文字{warning}"),
    "raw-unsupported": ("The file type {ext} cannot be read.", "無法讀取 {ext} 類型的檔案。"),
    "raw-unreadable": ("The file could not be read: {detail}.", "無法讀取這個檔案：{detail}。"),
    "raw-image-size": ("The image is larger than 10 MB, which text recognition cannot take.",
                       "圖片超過 10 MB，無法做文字辨識。"),
    "raw-unused": ("No accepted card cites this file, so it was not stored.", "沒有被接受的卡片引用這個檔案，因此未存入。"),
    "raw-paragraph": ("A paragraph is too long for the model even on its own.", "有一個段落太長，模型無法單獨處理。"),
    "raw-model": ("The model could not process this file: {detail}.", "模型無法處理這個檔案：{detail}。"),
    "raw-skipped-link": ("Skipped a link or junction: {name}.", "已略過連結或目錄連接：{name}。"),
    # Index and tools (design §4, §5).
    "index-unavailable": ("The index is not available: {detail}.", "索引無法使用：{detail}。"),
    "tool-args": ("The arguments are not valid: {detail}.", "參數不正確：{detail}。"),
    "tool-cursor": ("The cursor is not valid or belongs to an older index; ask again without it.",
                    "cursor 無效或屬於舊的索引，請不帶 cursor 重新查詢。"),
    "card-not-found": ("No card with id {id}.", "找不到 id 為 {id} 的卡片。"),
    "raw-not-found": ("No raw file {ref} in this KB.", "這個知識庫沒有原始資料 {ref}。"),
    "text-unavailable": ("The raw file has no text rendition yet; open the KB page to rebuild the index.",
                         "這份原始資料還沒有文字版本，請開啟知識庫頁面重建索引。"),
    "run-invalid": ("The run request is not valid: {detail}.", "執行要求不正確：{detail}。"),
}


def reason(code, **params):
    """Return a reason dict for ``code`` with its English and Traditional Chinese text."""
    en, zh = CATALOG[code]
    values = {key: str(value) for key, value in params.items()}
    return {"code": code, "params": values, "en": en.format(**values), "zh-TW": zh.format(**values)}


class Refusal(Exception):
    """A refusal that carries one reason dict."""

    def __init__(self, code, **params):
        self.reason = reason(code, **params)
        super().__init__(self.reason["en"])
