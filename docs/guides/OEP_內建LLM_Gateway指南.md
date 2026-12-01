# OEP 內建 LLM Gateway 指南

OEP 1.0.22 起，桌面版安裝程式可以在這台電腦上安裝一個「內建 LLM Gateway」。它在這台電腦上替 OEP 和其他 AI 工具轉接公司的聊天服務。同一台電腦可直接使用。開放區域網路後，其他電腦用 Gateway 金鑰連線。

本指南說明怎麼安裝、怎麼讓同一區域網路的其他電腦使用，以及常見問題的處理方式。

## 安裝

內建 Gateway 隨 OEP 桌面版安裝程式提供，安裝時不需要連到外部網站下載元件。安裝程式會先找這台電腦上已有的 Gateway，找不到才安裝內建 Gateway。

### 安裝程式會先找現成的 Gateway

執行 OEP 安裝程式時，會依下列順序尋找這台電腦上已有的 Gateway，找到就直接使用，不會重複安裝：

1. 其他 Gateway 安裝程式留下的交接檔（`%LOCALAPPDATA%\oep-gateway\handoff.json`）。
2. AEP 內建的 Gateway（`%LOCALAPPDATA%\AgenticEngineeringPlatform\gateway`）。
3. OEP 內建的 Gateway（`%LOCALAPPDATA%\oep-gateway`）。
4. 這台電腦的 4000 連接埠上已經在運作的 Gateway。

OEP 驗證 Gateway 後會儲存連線位址。內建 Gateway 的本機連線不需要金鑰。使用其他 Gateway 時，金鑰為選填。若測試回傳 401，OEP 會請你輸入金鑰並重新測試。

### 都找不到時，安裝內建 Gateway

1. 向 IT 或管理員索取 `oep-gateway.json`（公司聊天服務的網址與模型清單，裡面沒有密碼），放在 OEP 安裝程式**同一個資料夾**。
2. 執行 OEP 安裝程式。
3. 安裝程式會問：「要讓同一個區域網路的其他電腦也能使用這台電腦的 LLM Gateway 嗎？」不確定就選「否」（建議）。之後可以在設定中更改。
4. 安裝程式會建立 Gateway 自己的 Python 環境，設定「登入 Windows 時自動啟動」，用公司網域登入取得第一次的登入憑證，然後啟動 Gateway。開放區域網路時會產生 LAN 金鑰。
5. OEP 開啟後，到「設定 → 模型提供者 → 內建 LLM Gateway」確認狀態是「運作中」。

沒有 `oep-gateway.json` 也可以安裝。安裝完成後，「內建 LLM Gateway」卡片會請你輸入一次上游服務網址與模型名稱（以逗號分隔），儲存後按「重新取得登入憑證」，再按「啟動」。

`oep-gateway.json` 範例（網址與模型名稱請換成 IT 提供的內容）：

```json
{
  "formatVersion": 1,
  "upstreamUrl": "https://llm.example.com/api",
  "models": ["model-a", { "name": "model-b", "upstream": "model-b-upstream-id" }],
  "defaultModel": "model-a",
  "authentication": "windows-integrated",
  "port": 4000,
  "allowLan": false
}
```

- 只接受上表的欄位；網址必須是 `https://`，不能含帳號、密碼、`?` 或 `#`。格式不對時，安裝程式仍會安裝 Gateway，但會請你在設定中輸入網址。
- `allowLan` 只在「靜默安裝」時使用：靜默安裝不會跳出問題，直接照這個值決定是否開放區域網路（預設 `false`）。

### 設定卡片上的按鈕

- **啟動**／**停止**：只能停止由 OEP 啟動的 Gateway。如果顯示「運作中，但不是由 OEP 啟動」，OEP 只會檢查與測試它，不會停止它。
- **測試**：確認 Gateway 能回應模型清單與一句測試訊息。
- **重新取得登入憑證**：用這台電腦的 Windows 網域登入，向公司聊天服務取得新的登入憑證，成功後自動重新啟動 Gateway。卡片只顯示「還有幾天到期」，不會顯示憑證內容。
- 開放區域網路時，按 **複製金鑰給其他電腦** 可將 LAN 金鑰複製到剪貼簿，再貼到另一台電腦的 OEP 設定。

## 讓區域網路的其他電腦使用

預設只有這台電腦可以使用 Gateway（只聽 127.0.0.1）。開放後：

- Gateway 改為接受所有網路介面的連線。
- OEP 加入**一條** Windows 防火牆規則：TCP 連接埠（預設 4000）、只限「網域」與「私人」網路、只限同一子網路的電腦。**永遠不會**開放「公用」網路。
- 加規則需要系統管理員權限，Windows 會跳出一次權限確認（UAC）。選「否」時，Gateway 仍只供這台電腦使用，卡片會說明。
- 其他電腦呼叫模型時要帶這台 Gateway 的金鑰。這台電腦透過 `127.0.0.1` 連線時可直接使用。

開啟或關閉：「設定 → 模型提供者 → 內建 LLM Gateway → 允許同一區域網路的其他電腦使用」。關閉時會移除防火牆規則（同樣需要一次權限確認）；即使規則移除失敗，Gateway 也會先停止對區域網路開放。

另一台電腦的設定：在那台電腦的 OEP「Gateway 連線」輸入 `http://<這台電腦的位址>:4000/v1`，金鑰貼上剛才複製的內容。

「OEP 診斷」（設定 → 關於 → OEP 診斷）的 Gateway 區會顯示：內建 Gateway 狀態、是否對區域網路開放、防火牆規則是否存在、登入憑證剩餘天數，以及安裝結果。

## 疑難排解

先到「設定 → 模型提供者 → 內建 LLM Gateway」看狀態與登入憑證剩餘天數，再依下列情況處理。

### 「重新取得登入憑證」說沒有公司網域登入

登入憑證是用 Windows 的網域登入自動取得的，不需要輸入密碼，但必須：

- 這台電腦已加入公司網域，並用網域帳號登入 Windows；
- 人在公司網路上，或已連上公司 VPN。

在家沒有 VPN、或用本機帳號登入時會失敗。連上公司網路後再按一次「重新取得登入憑證」。如果顯示「公司登入服務拒絕了這台電腦的 Windows 登入」，請登出再登入 Windows；仍失敗時請 IT 確認公司聊天服務的網址在瀏覽器的「近端內部網路」清單中。

### 公司的網路代理（Proxy）

- Gateway 啟動時不會連到網際網路下載資料（已設定離線模式），所以公司代理不會拖慢啟動。
- 內建 Gateway 需要的元件都放在 OEP 安裝程式裡，安裝時不需要連到外部網站下載。
- 如果公司聊天服務本身要經過會攔截 HTTPS 的代理，Gateway 連上游時可能出現憑證錯誤；請 IT 提供公司根憑證的設定方式，或確認上游網址不經過代理。

### 4000 連接埠被占用

- 卡片顯示「運作中，但不是由 OEP 啟動」：這台電腦已有其他 Gateway（例如 AEP 或自己架的）在用 4000。OEP 會直接使用它，不需要再裝一個。
- 如果占用 4000 的不是 Gateway：請 IT 協助改用其他連接埠。在 `oep-gateway.json` 設定 `"port"`（1024–65535）後重新安裝；OEP 的「Gateway 連線」位址也要改成同一個連接埠。

### 一直顯示「啟動中」

第一次啟動或電腦剛開機時，Gateway 可能需要一分鐘左右才會運作。這段時間對話會顯示「本機 Gateway 還在啟動中」。超過幾分鐘仍未運作時：

1. 按「重新取得登入憑證」，確認憑證還有效。
2. 按「停止」再按「啟動」。
3. 仍不行時，Gateway 的紀錄在 `%LOCALAPPDATA%\oep-gateway\logs\gateway.log`（不含金鑰與憑證內容），可以附在問題回報中。

### 對話顯示「本機 Gateway 沒有在執行」

到「設定 → 模型提供者 → 內建 LLM Gateway」按「啟動」。如果每次開機都要手動啟動，請確認 Windows「工作排程器」裡有「OEP LLM Gateway」這個工作；重新安裝 OEP 會重新建立它。

## 檔案位置

全部在你自己的使用者資料夾 `%LOCALAPPDATA%\oep-gateway`（可用環境變數 `OEP_GATEWAY_HOME` 改位置）：

- `gateway.json`：連接埠、上游網址、模型、是否開放區域網路。
- `litellm-config.yaml`：由 `gateway.json` 產生，不含任何密碼或金鑰。
- `gateway.env`：登入憑證與已產生的區域網路金鑰。**不要分享這個檔案。**
- `state.json`：最近一次啟動、登入憑證更新與測試的結果（不含金鑰）。
- `logs\gateway.log`：Gateway 的紀錄。
- `runtime\`：Gateway 自己的 Python 環境。

重新安裝或升級 OEP 時會保留 `gateway.json`。維持 LAN 模式時，其他電腦可繼續使用原金鑰。關閉後重新啟用 LAN 分享時，請重新複製最新金鑰。
