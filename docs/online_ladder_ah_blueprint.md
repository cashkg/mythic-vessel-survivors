# 線上天梯與拍賣場架構藍圖（Online Ladder & Auction House Blueprint）

> 本文件定義《凡人降神倖存者》（*Mythic Vessel Survivors*）從「純單機靜態版」演進至「**天梯排行榜（優先）→ 拍賣場（擴充）**」的正式技術架構、關鍵節點雲端存檔（Transactional Checkpoints）、防作弊／防複製（Anti-Dupe）機制、PostgreSQL 核心資料表與分階段路線圖。
>
> 相關參考：現有裝備與存檔實作 [loot.js](file:///home/antigravity/cashkg/mythic-vessel-survivors/js/loot.js)、[forge.js](file:///home/antigravity/cashkg/mythic-vessel-survivors/js/forge.js)、[storage.js](file:///home/antigravity/cashkg/mythic-vessel-survivors/js/storage.js)、[state.js](file:///home/antigravity/cashkg/mythic-vessel-survivors/js/state.js)、[main.js](file:///home/antigravity/cashkg/mythic-vessel-survivors/js/main.js)、[forge_rules.json](file:///home/antigravity/cashkg/mythic-vessel-survivors/data/forge_rules.json) 以及首領考據表 [boss_mythology_codex.md](file:///home/antigravity/cashkg/mythic-vessel-survivors/docs/boss_mythology_codex.md)。

---

## 一、設計定位與核心原則（單機離線 vs 賽季連線分家）

為同時保住「暗黑刷怪 60fps 零延遲手感」與「天梯公平性／拍賣場經濟安全」，採用《暗黑破壞神 2 重製版》／《最後紀元（Last Epoch）》同款**雙軌隔離＋混合權威架構（Hybrid Authoritative）**：

1. **離線單機模式（Offline）**
   - 沿用現有 `localStorage`（[storage.js](file:///home/antigravity/cashkg/mythic-vessel-survivors/js/storage.js) 內的 `mvs_save_v2`）與 `exportSaveJson` / `importSaveJson` 匯出匯入，完全免登入、零伺服器費用。
   - **永久隔離**：離線角色與裝備標記 `mode: "offline"`，永遠不可上傳天梯、不可轉入賽季服、不可上架拍賣場。
2. **賽季連線模式（Online Season / Eternal）**
   - 雲端 PostgreSQL 資料庫為**唯一正本（Single Source of Truth）**。
   - **嚴禁前端整包上傳覆蓋存檔**：前端僅負責送出「動作指令」與「關卡結算摘要」，所有金流、掉裝擲骰、鍛造重鑄與拍賣交易皆由後端 API 以 ACID 交易落盤後回傳。
   - 賽季分兩種子模式：`season_trade`（可交易賽季服，共用拍賣場）與 `season_ssf`（獨狼自力更生，禁用拍賣場但享獨立天梯榜）；賽季結束後自動歸併至 `eternal`（永恆服）。

```mermaid
flowchart LR
  Client["前端 Canvas 客戶端 (60fps 本地刷怪)"] -->|"HTTPS + Auth JWT"| GW["API Gateway (驗證身分與冪等鍵)"]
  GW --> RunSvc["關卡驗算服務 (Run Verifier)"]
  GW --> RngSvc["伺服器擲骰服務 (Loot / Forge / Gamble)"]
  GW --> LbSvc["天梯排行榜服務 (Leaderboard)"]
  GW --> AhSvc["拍賣託管引擎 (Auction Escrow)"]
  RunSvc --> DB["PostgreSQL 關聯式資料庫 (唯一正本 / ACID)"]
  RngSvc --> DB
  LbSvc --> DB
  AhSvc --> DB
  LbSvc --> Cache["排行榜快取 (前 100 名熱點查詢)"]
```

---

## 二、關鍵節點雲端存檔與防作弊機制（Transactional Checkpoints）

### 為何不能「先存檔 → 前端擲骰 → 再上傳覆蓋」？

| 錯誤流程 | 必然出現的致命漏洞 |
| :--- | :--- |
| 淬煉／賭博「前」先存檔，接著在前端骰詞綴再上傳 | **SL 斷網凹神裝**：沒骰出頂屬直接關分頁或斷網，重開讀雲端舊檔無限重骰。 |
| 進關前將前端整包 JSON 上傳當成雲端存檔 | **本機改裝洗白**：進關前開 F12 修改裝備詞綴或通貨數量，再觸發進關同步即可直接洗進雲端。 |

### 正確設計：前端送指令，雲端原子結算（Commit Before Animate）

| 遊戲節點 | 對應現行程式鉤點 | API 端點 | 誰決定結果？ | 雲端動作與防作弊效果 |
| :--- | :--- | :--- | :--- | :--- |
| **營地整理**<br>（100 格背包／400 格倉庫搬移、穿脫裝、自動排序、點天賦、洗點、修傭兵） | [state.js](file:///home/antigravity/cashkg/mythic-vessel-survivors/js/state.js)（`characterBagCapacity: 100`、`sharedStashCapacity: 400`） | `POST /api/v1/camp/sync-actions` | 伺服器驗證所有權 | 進關前一次批次驗證並提交動作指令列（操作目標必須是帳號名下且未託管鎖定的 `itemUid`），極大幅減少資料庫寫入次數，並擋掉憑空生出的裝備。 |
| **進關** | [`startRun`](file:///home/antigravity/cashkg/mythic-vessel-survivors/js/main.js#L206-L253) | `POST /api/v1/runs/start` | 伺服器 | 鎖定本場入場裝備快照（10 格紙娃娃、主動技能列、咒符匣、傭兵狀態），核發唯一 `runId`、確定性亂數 `seed`、`startedAt` 與 HMAC 簽章憑證。 |
| **刷怪戰鬥中** | 60fps 本地運算（每波 300 隻怪） | **無請求** | 前端本地 | **零雲端讀寫**，確保零延遲刷怪手感並省下 95% 以上伺服器成本。本地僅輕量累計 `RunTelemetry`（各波次時間戳、8 隻小首領／副王／關底大王擊殺時間、擊殺數、掉落觸發數、`botUsed` 旗標、峰值 DPS 樣本）。 |
| **出關結算／陣亡** | [`finishStageClear`](file:///home/antigravity/cashkg/mythic-vessel-survivors/js/main.js#L255-L291) / [`finishGameOver`](file:///home/antigravity/cashkg/mythic-vessel-survivors/js/main.js#L293-L297) | `POST /api/v1/runs/{runId}/finish` | **伺服器驗算＋擲骰** | 以 `runId` 作為冪等鍵（結算瞬間斷線可安全重送補領，絕不重複發裝也不會白打）。伺服器比對耗時、波次血量下限與鎖定裝備理論 DPS 上限後，**統一在伺服器端擲骰發放通關／首領裝備（附唯一 `itemUid`）**、寫入經驗進度並登錄天梯。與現有 `identified: false` 未鑑定掉落機制完美契合！ |
| **神諭鑑定、重鑄方塊（10 配方）與未來賭博 NPC** | [`createForgeController`](file:///home/antigravity/cashkg/mythic-vessel-survivors/js/forge.js#L37) 全數配方：`clean`、`hellforge`、`rune_upgrade`、`socket_base`、`clear_sockets`、`upgrade_base`、`craft_orange`、`reroll_charm`、`socket_punch`、`upgrade_sunder` | `POST /api/v1/forge/execute`<br>`POST /api/v1/gamble/roll` | **伺服器直接擲骰** | 攜帶 `Idempotency-Key`，單筆 ACID 交易完成「扣 `gold` / `essence` / `chaosOrb` / `hellfireShard` / 符文 → 伺服器擲骰更新詞綴或 `corrupted` 鎖定 → 落盤寫入 → 回傳結果給前端播動畫」。**100% 封殺神火淬鍊（`hellforge`）與賭博斷網 SL 凹裝。** |

```mermaid
sequenceDiagram
  autonumber
  participant C as "前端客戶端 (Canvas)"
  participant API as "權威後端 API"
  participant DB as "PostgreSQL"

  Note over C,DB: "一、刷關生命週期（戰鬥中零雲端讀寫）"
  C->>API: "POST /camp/sync-actions（進關前打包整理指令）"
  API->>DB: "驗證 itemUid 所有權並批次更新"
  DB-->>API: "OK"
  C->>API: "POST /runs/start"
  API->>DB: "鎖定裝備快照、寫入 runId / seed / startedAt"
  API-->>C: "回傳 runId + seed + runToken"
  Note over C: "60fps 本地刷怪 5-10 分鐘，僅累計 RunTelemetry"
  C->>API: "POST /runs/{runId}/finish（冪等重送安全）"
  API->>DB: "驗算耗時與理論 DPS → 伺服器擲骰掉裝 → 更新天梯"
  API-->>C: "回傳未鑑定戰利品 (含 itemUid)、經驗與榜單名次"

  Note over C,DB: "二、淬煉 / 賭博原子交易（防斷網 SL）"
  C->>API: "POST /forge/execute（Idempotency-Key）"
  API->>DB: "單筆交易：扣材料/金幣 → 擲骰結果寫死落盤"
  DB-->>API: "COMMIT 成功"
  API-->>C: "回傳最終詞綴與動畫資訊（前端再播特效）"
```

---

## 三、裝備身分證與資料結構擴充（向前相容 `js/loot.js`）

現有 [`sanitizeItem`](file:///home/antigravity/cashkg/mythic-vessel-survivors/js/loot.js#L844-L880) 已具備完整裝備屬性：`id`、`baseId`、`baseName`、`baseTier`、`tierLabel`、`mythicTier`、`mythicTierLabel`、`perfectionPct`、`isPerfectRoll`、`name`、`slot`、`icon`、`sprite`、`rarity`、`ilvl`、`reqLevel`、`ethereal`、`sockets`、`maxSockets`、`socketedRunes`、`canSocketCube`、`identified`、`implicit`、`affixes`、`corrupted`、`corruption`、`mythicId`、`setId`、`setPieceId`、`setName`、`runewordId`、`runewordMode`、`craftedStyle`、`pantheon`、`uniqueEffect`、`flavor`、`powerScore`。

為同時相容離線存檔與未來拍賣場，保留既有欄位並預留以下 **10 個身分與血統欄位**：

| 新增欄位 | 型別 | 預設／離線值 | 用途說明 |
| :--- | :--- | :--- | :--- |
| `itemUid` | `string` (UUIDv7 / ULID) | 離線沿用 `id` | 伺服器核發的全域唯一裝備編號，確保全世界同時只存在唯一一份。 |
| `seasonId` | `string` | `"offline"` | 所屬賽季（例如 `"s1_2027q1"`、`"eternal"`），防止跨季流通。 |
| `mode` | `enum` | `"offline"` | `"offline"` \| `"season_trade"` \| `"season_ssf"` \| `"eternal"`。 |
| `origin` | `enum` | `"drop"` | `"drop"` \| `"forge"` \| `"gamble"` \| `"quest"` \| `"trade"`。 |
| `originRunId` | `string \| null` | `null` | 追蹤掉落來源關卡場次，異常查核時可整批溯源。 |
| `tradeCount` | `integer` | `0` | 已在拍賣場成交的次數。 |
| `maxTrades` | `integer \| null` | `null` | 最大可交易次數（**已拍板自由市場：預設 `null` 不限轉手次數**；保留欄位供未來活動限定綁定物使用）。 |
| `boundAccountId` | `string \| null` | `null` | 一般可交易裝為 `null`；僅未來特殊任務或活動限定綁定物非空並拒絕上架拍賣場。 |
| `escrowListingId` | `string \| null` | `null` | 非空時代表正在拍賣託管中，鎖定穿戴、分解、重鑄與二次上架。 |
| `version` | `integer` | `1` | 樂觀鎖版本號，併發修改或重複請求時自動攔截。 |

---

## 四、Phase 1 優先目標：天梯排行榜系統（Leaderboard）

對齊現有遊戲進度（難度 `mortal` 凡塵／`eclipse` 蝕月／`judgment` 神譴、`fearRealm` 恐懼領域 `T1~T∞` 與八大神系 `norse`／`eastern`／`greek`／`egyptian`／`angelic`／`japanese`／`indian`／`goetia`），**已拍板聚焦單一核心「天梯層數通關榜」**（不額外拆設掛機農夫榜）：

1. **主榜：恐懼領域（`fearRealm`）天梯層數通關榜**：排序規則 `fearTier DESC, clearTimeMs ASC, achievedAt ASC`。
2. **內建多維篩選頁籤**（共用同一套榜單結構）：
   - **總榜**：全神系競逐最高通關層數與最快耗時。
   - **八大神系職業分榜**：北歐、東方仙道、希臘、埃及、天界天使、日本、印度、七十二柱神各自前 100 名，避免單一強勢神系洗榜。
   - **獨狼自力更生（SSF）篩選**：限定 `mode = "season_ssf"`（完全停用拍賣場）。

### 榜單檢視與異常審查管線
- **可檢視配裝快照（Build Snapshot）**：點擊榜上任意名次，可查看該場**進關時凍結的真實配裝**（10 格紙娃娃、主動技能、神格樹配點、咒符匣與神系核心），增加社群研究流派的黏著度。
- **軟標記（Soft-Flag）vs 硬拒絕（Hard-Reject）雙層審查**：
  - **硬拒絕**：`runId` 重複／逾期、裝備 `itemUid` 不存在或已託管、詞綴數值超出 `data/affixes.json` 或 `data/mythics.json` 合法範圍、通關時間短於「理論最低波次刷新／移動下限」、或 **`botUsed === true`**。
  - **軟標記（送人工稽核佇列，避免誤封正常歐皇）**：通關時間介於物理下限與 `理論最高 DPS × 安全係數 (例 1.8x)` 邊界帶，或單日異常高頻重開。
- **內建掛機按鈕停用規範（已拍板）**：正式版與賽季連線模式**對玩家完全隱藏並停用內建掛機鈕（`shared.bot`）**，該模組僅保留供內部開發／QA 自動測試使用；後端同步硬性拒收任何 `botUsed === true` 的結算場次。

---

## 五、Phase 2 擴充目標：拍賣場與防通膨經濟系統（Auction House）

```mermaid
stateDiagram-v2
  [*] --> ACTIVE: "上架並託管鎖定 itemUid (扣 2% 保證金)"
  ACTIVE --> SOLD: "直購或結標成交 (扣 10%-15% 交易稅)"
  ACTIVE --> EXPIRED: "逾期無人得標 (不退保證金)"
  ACTIVE --> CANCELLED: "賣家主動下架 (無出價時)"
  SOLD --> CLAIMED: "買家領裝 / 賣家領幣 (信箱領取)"
  EXPIRED --> CLAIMED: "退回裝備至賣家信箱"
  CANCELLED --> CLAIMED: "退回裝備至賣家信箱"
  CLAIMED --> [*]
```

### 1. 五層防複製架構（Anti-Dupe）
1. **全域唯一 `itemUid`**：全庫對 `items.item_uid` 建主鍵約束，同件裝備絕不可能存在兩筆紀錄。
2. **PostgreSQL 行級鎖（`SELECT ... FOR UPDATE`）**：成交、取消、領取時強制鎖定 `auction_listings`、`items` 與買賣雙方 `currency_wallets` 列，避免併發競態條件雙花或雙領。
3. **託管鎖定（Escrow）**：上架當下寫入 `escrow_listing_id` 並將位置移至 `escrow`，營地穿戴、分解、鍛造 API 一律拒絕操作託管中物品。
4. **HTTP `Idempotency-Key`**：所有上架、競標、直購、領信請求必填冪等鍵，網路連點或逾時重送只會生效一次。
5. **唯增帳本（Append-Only `economy_ledger`）**：每一筆金幣增減與裝備擁有權轉移永久記帳，異常可隨時反查。

### 2. 防通膨與自由市場護欄（已拍板規則）
- **自由市場（不限轉手次數，`maxTrades = null`）**：取消買後綁定限制，允許玩家自由買賣、轉手流通高階神裝與底材，維持市場流動性。
- **高階梯交易稅（10%～15%，建議預設 12%）＋不可退回保證金（2%）**：以較高成交稅率與上架保證金抑制無成本黃牛炒作，並作為全服核心金幣回收（Gold Sink）。
- **純金幣（`gold`）單一計價**：拍賣場全數統一以 `gold` 標價與結算，簡化搜尋比價並確保單一稅制精準控管通膨。
- **90 天賽季重開**：每 90 天開啟新賽季、經濟與拍賣場歸零重開，舊角色與裝備移入永恆服（`eternal`），防止舊神裝永久飽和。

### 3. 可交易 vs 靈魂綁定矩陣（已拍板）

| 物品類型 | 可上架拍賣場？ | 備註 |
| :--- | :---: | :--- |
| 灰裝多孔／虛質底材、藍／黃／手工橙裝 | 是（自由轉手） | 促進底材經濟與詞綴配裝流動 |
| 綠裝套裝、暗金神話、符文之語 | 是（自由轉手） | 取消買後綁定，適用 10%～15% 交易稅 |
| `corrupted: true` 神火淬鍊侵蝕裝 | **是（已拍板允許）** | 拉高終盤賭出神裝後的交易高潮與市場熱度 |
| 符文、一般咒符／破免咒符 | 是（自由轉手） | 可依種類／等階（`sunderTier`）篩選 |
| 任務獎勵（`socketPunches` 打孔鑿、免費洗點） | 否（綁定） | 綁定角色進度 |
| 未來活動限定綁定物（`boundAccountId` 非空或達 `maxTrades`） | 否（綁定） | 預留例外保護欄位 |

### 4. 多詞綴搜尋索引設計
主體存 `JSONB` 保持彈性的同時，額外維護反正規化索引表 `item_affix_index(item_uid, stat_key, stat_value)`，支援玩家像《流亡黯道 PoE》一樣進行複合區間篩選（例：`slot = 'ring' AND rarity = 'mythic' AND perfectionPct >= 85 AND sockets >= 2` 搭配詞綴 `critChance >= 0.08` 並依價格由低到高排序）。

---

## 六、PostgreSQL 關聯式資料庫核心 Schema 草案（12 張核心資料表）

| 資料表 | 主鍵 | 關鍵欄位 | 關鍵索引與併發鎖註記 |
| :--- | :--- | :--- | :--- |
| `accounts` | `account_id` | `auth_uid` (Unique), `display_name`, `role`, `status`, `created_at` | 對應 Firebase Auth / 外部 JWT 身分。 |
| `seasons` | `season_id` | `name`, `mode`, `starts_at`, `ends_at`, `is_active` | 控制 90 天賽季開放與自動歸併永恆服。 |
| `characters` | `char_id` | `account_id`, `season_id`, `mode`, `name`, `bloodline_id`, `pantheon_id`, `level`, `xp`, `tree_ranks_json`, `equipped_json`, `progress_json`, `socket_punches`, `version` | `UNIQUE(account_id, season_id, name)`；更新時檢查 `version`。 |
| `items` | `item_uid` | `season_id`, `owner_account_id`, `location` (`bag`\|`stash`\|`equipped`\|`escrow`\|`mail`), `char_id`, `slot`, `rarity`, `base_id`, `ilvl`, `sockets`, `ethereal`, `corrupted`, `mythic_id`, `perfection_pct`, `origin`, `origin_run_id`, `trade_count`, `max_trades`, `bound_account_id`, `escrow_listing_id`, `schema_version`, `payload_jsonb`, `version` | `(owner_account_id, season_id, location)`；高風險異動必加 `FOR UPDATE`；`max_trades` 預設 `NULL`（自由轉手）；`schema_version` 用於舊裝相容遷移。 |
| `item_affix_index` | `(item_uid, stat_key)` | `stat_value` (`double precision`), `is_implicit`, `is_corruption` | `(stat_key, stat_value DESC)`；加速拍賣場多詞綴範圍查詢。 |
| `currency_wallets` | `(account_id, season_id, currency_id)` | `balance` (`bigint CHECK >= 0`), `version` | `currency_id` 對應 `gold`、`essence`、`chaosOrb`、`hellfireShard` 與各符文；原子扣款防負數。 |
| `runs` | `run_id` | `account_id`, `char_id`, `season_id`, `mode`, `stage_id`, `difficulty_id`, `fear_tier`, `seed`, `rules_version`, `build_snapshot_jsonb`, `telemetry_jsonb`, `bot_used`, `status` (`STARTED`\|`CLEARED`\|`FAILED`\|`REJECTED`\|`FLAGGED`), `clear_time_ms`, `started_at`, `finished_at` | `run_id` 兼任結算冪等鍵；開局鎖定 `rules_version` 防止跨版熱修誤判；`bot_used = true` 直接拒收；`FLAGGED` 進入稽核佇列。 |
| `leaderboard_entries` | `(season_id, board_key, char_id)` | `run_id`, `account_id`, `pantheon_id`, `fear_tier`, `clear_time_ms`, `achieved_at`, `build_snapshot_jsonb` | `(season_id, board_key, fear_tier DESC, clear_time_ms ASC, achieved_at ASC)`。 |
| `auction_listings` | `listing_id` | `season_id`, `item_uid` (Unique while active), `seller_account_id`, `currency_id`, `start_price`, `buyout_price`, `current_bid`, `high_bidder_account_id`, `deposit_fee`, `status`, `expires_at`, `frozen_duration_sec`, `version` | Partial Unique Index `WHERE status = 'ACTIVE'` 鎖定單件唯一上架；`currency_id` 預設 `'gold'`（純金幣計價）；搜尋複合索引 `(season_id, status, expires_at)`；停機維護期間累計 `frozen_duration_sec` 並同步順延 `expires_at`。 |
| `auction_bids` | `bid_id` | `listing_id`, `bidder_account_id`, `amount`, `created_at` | `(listing_id, amount DESC)`；追蹤競標退幣紀錄。 |
| `mail_deliveries` | `mail_id` | `account_id`, `season_id`, `kind` (`AH_PAYOUT`\|`AH_ITEM`\|`AH_REFUND`), `item_uid`, `currency_id`, `amount`, `claimed_at`, `idempotency_key` | `(account_id, claimed_at)`；未領信箱查詢。 |
| `economy_ledger` | `ledger_id` | `season_id`, `idempotency_key` (Unique), `actor_account_id`, `event_type`, `item_uid`, `currency_id`, `delta`, `ref_id`, `created_at` | Append-Only 帳本，嚴禁 `UPDATE`/`DELETE`。 |

---

## 七、雲端後端技術選型比較與三階段實作路線

### 後端技術選型比較（皆可搭配現有 GitHub Pages 純靜態前端）

| 評估項目 | 方案 A：Cloud Run (Node.js/TS)＋PostgreSQL＋Firebase Auth **【已拍板採用】** | 方案 B：Cloudflare Workers (Hono)＋Hyperdrive＋PostgreSQL（備選紀錄） |
| :--- | :--- | :--- |
| **驗證與開發效率** | 內建 Google Sign-In 整合順暢、與現有遊戲 JS 邏輯（`loot.js` / `forge.js`）可同用 Node.js 共用模組 | Workers 邊緣延遲極低，但需額外處理相容性與連線池設定 |
| **資料庫 ACID 與篩選** | 原生 PostgreSQL，交易鎖與複合索引最成熟；**A-Lite 起步路徑**：開發與初期接免費層級託管 Postgres（如 Neon / Supabase，**\$0 起步**），未來規模成長時只需切換 `DATABASE_URL` 無痛遷入 Google Cloud SQL，**程式碼零重寫** | 接 Postgres（Hyperdrive）同樣具備完整 ACID；若改用 D1（SQLite）在高併發拍賣寫入與複雜鎖定上較吃力 |
| **冷啟動與成本** | 流量小時可縮容至 0（無固定運算費，每月前 200 萬次請求免費），初期冷啟動約 1～2 秒 | Workers 幾乎無冷啟動且免費額度大，量增後約 \$5/月＋託管 Postgres 費用 |
| **決策狀態** | **已拍板採用**：與本專案 JS 邏輯共用度最高，重用 `loot.js` / `forge.js` 驗算公式成本最低 | 不採用（保留對照紀錄） |

*(註：實際部署與費用估算將於啟動 Phase 1 時執行，目前 Phase 0 維持零雲端費用。)*

### 三階段演進路線

- **Phase 0 — 純前端預埋地基（零伺服器費）**
  - 在 [`loot.js`](file:///home/antigravity/cashkg/mythic-vessel-survivors/js/loot.js) 與 [`storage.js`](file:///home/antigravity/cashkg/mythic-vessel-survivors/js/storage.js) 向下相容新增 `itemUid` / `seasonId` / `mode` / `origin` / `tradeCount` / `maxTrades`（預設 `null`）/ `boundAccountId` / `escrowListingId` / `version` 欄位（舊存檔無痛自動補齊）。
  - 在戰鬥結算處新增輕量 `RunTelemetry` 收集器（波次時間、首領擊殺、峰值 DPS、`botUsed` 旗標），並預留正式版隱藏掛機鈕（`shared.bot`）的環境開關。
  - 選配：為離線存檔加入 Level 1 雜湊校驗與讀檔詞綴上限消毒，防誤改壞檔。
- **Phase 1 — 線上天梯 MVP（核心優先）**
  - 串接 Firebase Auth（Google Sign-In）與「離線單機 / 賽季連線」模式切換；正式版隱藏並停用內建掛機按鈕。
  - 上線 Cloud Run API（`/camp/sync-actions`、`/runs/start`、`/runs/{runId}/finish` 伺服器驗算＋掉裝擲骰，以及原子 `/forge/execute`、`/gamble/roll`），初期採 A-Lite 免費託管 PostgreSQL。
  - 實作「天梯層數通關榜」UI（含八大神系／SSF 篩選頁籤）與點擊查看 `buildSnapshot` 裝備快照視窗。
- **Phase 2 — 拍賣場正式掛載**
  - 上線託管上架、競標／直購、取消下架、信箱領取 API 與 `item_affix_index` 多詞綴複合搜尋面板。
  - 啟用上架保證金（2%）、交易稅（10%～15%，建議預設 12%）、自由市場轉手、純金幣（`gold`）計價、`corrupted` 裝上架與 90 天賽季自動歸併永恆服排程。

---

## 八、遊戲維護、安全熱修與版本演進規範（Live-Ops & Maintenance SOP）

上線後**嚴禁直接覆蓋熱修（Direct Hotfix）**，以避免以下 4 類致命營運事故：

1. **前後端版本不同步**：玩家瀏覽器未重整仍跑舊公式，後端卻已切換新數值，導致正常通關結算遭驗算誤殺。
2. **交易／結算半途硬切斷**：停機或重啟瞬間切斷神火淬鍊、直購結算或拍賣倒數，造成超時白打或停機撿漏。
3. **賽季中亂改數值毀掉天梯**：賽季半途削弱神系或強化怪物，造成前半季頂榜紀錄永遠無法超越。
4. **舊裝備欄位爆裂**：直接刪除或更名資料庫／詞綴欄位，導致既有玩家舊裝解析失敗、帳號卡死。

### 三級更新策略矩陣

| 更新層級 | 適用情境 | 是否停機 | 執行標準 |
| :--- | :--- | :---: | :--- |
| **1. 安全熱修（Safe Hotfix）** | 明確 Bug、漏洞修補、首領新圖／UI 修正、僅新增欄位 | **免停機** | 採滾動部署（舊連線處理完再下線舊實例）；資料庫遵循 **Expand & Contract**（先只加新欄、不直接刪改舊欄）；透過 API 回傳 `minClientVersion`，**僅在玩家回營地準備開新局前温和提示重整**，絕不強踢戰鬥中玩家。 |
| **2. 預告停機維護（Maintenance）** | 資料庫大改表、拍賣核心規則異動、大型功能上線 | **15–60 分鐘** | 嚴格執行下方「零掉裝五步維護 SOP」。 |
| **3. 換季大改版（Season Rollover）** | 八大神系平衡調整、掉率／難度公式重算、經濟重整 | **換季維護** | 賽季中原則上凍結平衡數值（毀滅性漏洞除外）；大改動集中換季一次釋出，舊角色與舊裝備透過 `schema_version` 標記為 Legacy 歸併進永恆服（`eternal`）。 |

### 零掉裝五步停機維護 SOP

```mermaid
flowchart LR
  T30["T-30 全服預告 (頂部跑馬燈)"] --> T15["T-15 排空模式 (禁開新局與出價 / 拍賣凍時)"]
  T15 --> T0["T-0 維護鎖定 (HTTP 503 + DB 快照備份)"]
  T0 --> Stage["Staging 預演 (先跑遷移腳本驗證)"]
  Stage --> Prod["正式更新 + 開機冒煙測試 (全綠才開放)"]
  Prod -.->|"若驗證異常"| Rollback["立即回滾舊映像與 DB 快照"]
```

1. **T-30 分鐘（全服預告）**：遊戲內頂部跑馬燈提醒預計維護時段，提醒玩家勿再開長局。
2. **T-15 分鐘（排空模式 Drain）**：關閉開新關（`/runs/start`）與拍賣場新上架／出價，並自動凍結進行中拍賣倒數；**已進關玩家仍可正常打完並透過 `/runs/{runId}/finish` 領完戰利品與寫入天梯**，零白打。
3. **T-0（鎖定寫入＋資料庫快照）**：對外回傳維護公告（HTTP `503`），先行製作 PostgreSQL 完整快照備份，確保任何異常可在數分鐘內回滾復原。
4. **Staging 測試服預演**：所有後端映像與資料庫遷移腳本必先在獨立 Staging 環境實跑驗證，嚴禁直接對正式服試刀。
5. **開機冒煙檢查（Smoke Test）**：以內部測試帳號實跑一輪「進關 → 結算 → 重鑄 → 拍賣查詢」，全數通過並依 `frozen_duration_sec` 順延拍賣 `expires_at` 後才正式開門。

### 四項零事故護欄

- **開局規則釘選（`rules_version` Pinning）**：每筆 `runs` 開局即寫入當下 `rules_version`，結算時依該場版本規則驗算，確保跨版熱修不誤傷進行中場次。
- **無干擾前端更新提示**：新版靜態檔上線後不強制自動重整頁面；偵測到 `minClientVersion` 落後時，僅於營地畫面與開新局前提示更新。
- **拍賣場停機自動凍時（Timer Freeze）**：排空與停機總時長自動累加至進行中拍賣的 `frozen_duration_sec` 並順延 `expires_at`，徹底杜絕停機撿漏爭議。
- **Staging / Production 雙環境＋即時回滾**：任何重大異動皆須先於 Staging 通過驗證，並保留上一版後端映像與 DB 快照供秒級退版。

---

## 九、已拍板決策總覽（Locked Decisions）

以下 5 項關鍵規則已於 `2026-12-30` 全數拍板定案，作為後續 Phase 0 / Phase 1 / Phase 2 實作之唯一依據：

| 編號 | 決策項目 | 已拍板結論 | 狀態 |
| :---: | :--- | :--- | :---: |
| **1** | **天梯與內建掛機（`shared.bot`）** | 只做**天梯層數通關榜**（恐懼領域為主榜，支援八大神系／SSF 篩選，不拆掛機農夫榜）；正式版與賽季模式**隱藏並停用玩家端掛機按鈕**（僅保留供內部開發／QA 使用，後端拒收 `botUsed === true`）。 | ✅ 已定案 |
| **2** | **拍賣場轉手限制** | **自由市場，不限轉手次數**（`maxTrades = null`，停用買後綁定）；搭配**交易稅 10%～15%（建議預設 12%）＋不可退回上架保證金 2%** 防炒作並回收金幣。 | ✅ 已定案 |
| **3** | **拍賣場交易主貨幣** | **純金幣（`gold`）**單一計價，維持稅制與通膨調控單純直覺。 | ✅ 已定案 |
| **4** | **神火侵蝕裝（`corrupted: true`）上架** | **允許上架拍賣場**，拉高終盤淬鍊與賭裝市場熱度。 | ✅ 已定案 |
| **5** | **賽季週期與雲端後端架構** | **90 天／季**（季末歸併永恆服）；採 **方案 A（Cloud Run ＋ PostgreSQL ＋ Firebase Auth）**，初期以 **A-Lite**（免費託管 Postgres **\$0 起步**）上線，規模成長後切換 `DATABASE_URL` 無痛遷入 Google Cloud SQL。 | ✅ 已定案 |
