// The example Skill 「下載範例 Skill」 saves (item C of Knowledge 1.0.1): a valid, commented SKILL.md for a synthetic
// domain (product datasheets). kbapp tests check that it follows the Skill contract exactly.
// 1.0.6 (field test): it was used as is on research notes and the AI rightly made no card at all. The file name and
// its first lines now say that it is only for product datasheets and should be adapted first.
export const exampleSkillName = '範例Skill-產品規格書專用-請先改寫.md';

export const exampleSkill = `---
# 這是「產品規格書（datasheet）」專用的範例 Skill，只適合整理產品規格書。
# 要用在其他資料（例如研究筆記、會議紀錄、操作手冊），請先依照你的資料改寫下面的設定和說明；
# 不確定怎麼寫時，建立知識庫時不要選 Skill，系統會使用內建的通用 Skill。
# 這一段夾在兩行 --- 之間，是給程式看的設定；以 # 開頭的行是說明，不影響處理。
name: 產品規格書（範例）
description: 把產品規格書整理成卡片，每張卡片回答一個產品的一個主題。
card-format: oep.card/1
# 標籤：卡片可以用來篩選的欄位。required: true 表示每張卡片都要有；
# multiple: false 表示只能有一個值；values 列出可以用的值（不寫就是任何值都可以）。
tags:
  product:
    required: true
  topic:
    multiple: false
    values: [規格, 介面, 安全, 保養, 訂購]
# 關聯：卡片之間可以互相連結的種類。
relations: [part-of, see-also]
# 段落：除了「摘要」和「依據」以外，卡片還可以有的段落。required: true 表示一定要有。
sections:
  - name: 規格表
---
以下是給 AI 的處理說明，用一般文字寫就可以。

請閱讀產品規格書，為每個產品的每個主題各做一張卡片：

- product：產品型號，照規格書上的寫法，例如 X100。
- topic：從「規格、介面、安全、保養、訂購」選一個最符合的主題。
- 標題寫成「型號 + 主題」，例如「X100 電源規格」。
- 摘要用兩到五句話說明重點，數字和單位照原文。
- 依據逐字引用原文，並寫出頁碼。
- 有表格的規格，整理到「規格表」段落，用 Markdown 表格。
- 同一個產品的不同主題卡片，用 see-also 互相連結。

規格書裡沒有寫的內容不要自己補。
`;
