# 🌸 俊俊獎勵站 (`harrygacha.netlify.app`)

專為 **思思出獎勵 → 俊俊抽扭蛋** 而設嘅獨立版本（與原 `lion-noti` 共用同一個 Supabase Project）：
- **獨立隔離表 (`hr_*`)**：扭蛋獎池、扭蛋幣、兌換券、思思秘密驚喜蛋、公告板、推播訂閱、網站設定。
- **自動雙向互通表**：刷牙打卡 (`brush_logs`)、雪櫃糧食、買餸清單、懶人包、搵食/睇戲/出街轉盤、重要日子。

## 部署到第二個 Netlify Account（用同一個 GitHub Account）

1. **建立新 GitHub Repo**：喺你原本個 GitHub account (`harrytcpang`) 開一個新 Private Repo 叫 `harrygacha`，將本資料夾 push 上去。
2. **用第二個 Netlify Account 連接**：
   - 登入第二個 Netlify account → **Add new site → Import an existing project → GitHub**
   - 揀 `harrytcpang/harrygacha` → Deploy（`netlify.toml` 已寫好 `public` 同 `netlify/functions`）
   - 去 **Site configuration → Change site name** 改做 **`harrygacha`** → 網址即變成 `https://harrygacha.netlify.app`！
3. **設定 5 個 Environment Variables**（Site configuration → Environment variables）：
   - `SUPABASE_URL`：同舊站一樣
   - `SUPABASE_SERVICE_ROLE_KEY`：同舊站一樣
   - `ADMIN_PASSWORD`：**設一條思思專屬後台密碼**（俾思思登入 `https://harrygacha.netlify.app/admin.html` 管理獎池、偷塞秘密驚喜蛋、送扭蛋幣、發公告！）
   - `VAPID_PUBLIC_KEY`：`BNqW3z5ObHOWPfN-FaRsCsVuGkhxkQMbugIiyFZW_zQNczWFDzPAZNIZxJ_C58sWFxzoT0n8HdIJ22AapTKrrHc`
   - `VAPID_PRIVATE_KEY`：`AhWVHWu1P7r8EQCDOCeh_2UDE2TG9ch-9zzB-yb9vN4`
4. 儲存環境變數後撳一次 **Deploys → Trigger deploy → Deploy site** 生效！
