# 凡人降神倖存者（Mythic Vessel Survivors）

免安裝、純靜態、資料驅動（仿 D2 MPQ）的 HTML5 Canvas 類暗黑倖存者網頁遊戲，支援手機 Chrome 與桌機瀏覽器。

- **線上試玩（GitHub Pages）**：https://cashkg.github.io/mythic-vessel-survivors/

## 核心特色

- **純資料驅動架構（`data/*.json`）**：所有角色基礎值、神系、技能、底材、詞條、神話裝、共鳴、掉落表、重鑄規則與關卡波次皆由 JSON 驅動，引擎不寫死數值。
- **凡人導體與多神系技能**：
  - 主角固定為人類導體（無種族設定），Canvas 即時繪製主角與多層神力（`orbit inner / mid / outer`、`burst`、`channel`）。
  - 首發開放**北歐神系**與**東方神系**（各 3 招技能、共 6 招）、6 件裝備底材、2 件神話裝與 2 組共鳴效果，並預留希臘與埃及神系欄位。
- **完整狀態機與存檔**：`TITLE` → `PLAYING` → `LEVEL_UP` → `STAGE_CLEAR` / `GAME_OVER` → `TOWN`，支援 `localStorage` 自動存讀檔與 JSON 匯出／匯入。
- **刷寶、過濾與重鑄**：
  - D2 風格遞迴 Treasure Class 掉落白／藍／黃／神話裝。
  - 過濾器支援藍裝自動拆解、黃裝依詞條／神系技能白名單保留與神話裝強制保留。
  - `clean` 與 `hellforge` 重鑄皆具備 5 秒時間窗二次確認與 `try / finally` 防死鎖機制。
- **原生掛機與全螢幕浮動開關**：自動走位、門檻喝水、升級選技、通關接關、死亡重開（不覆寫 `requestAnimationFrame` 與 `performance.now`），搭配支援 `fullscreenElement` 且記憶座標的可拖曳浮動掛機開關。

## 操作方式

- **桌機**：`WASD` / 方向鍵移動、`Q` 或 `Space` 喝水、滑鼠點擊管理抽屜（神力槽/技能、裝備、過濾、重鑄）。
- **手機 Chrome**：直接在畫布上拖曳觸控虛擬搖桿移動、點擊右下角可拖曳浮動「掛機」開關一鍵切換自動戰鬥與自動接關。

## 本機啟動

> 因使用 ES Modules 與 `fetch('./data/*.json')`，請勿直接以 `file://` 開啟。

```bash
python3 -m http.server 8080
# 或
npx serve .
```

接著開啟瀏覽器前往 `http://localhost:8080/`。
