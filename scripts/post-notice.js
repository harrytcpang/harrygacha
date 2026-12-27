// 由 terminal 發公告：node scripts/post-notice.js notices/<檔名>.json
// 密碼唔會寫入任何檔：讀環境變數 ADMIN_PASSWORD，冇就喺 terminal 問你（打字唔會顯示）。
// 網址讀環境變數 NOTICE_SITE（例如 https://xxx.netlify.app），冇就問你一次。
const fs = require("fs");
const readline = require("readline");

function ask(question, hidden) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      rl._writeToOutput = (s) => { if (s.includes(question)) rl.output.write(s); };
    }
    rl.question(question, (ans) => { rl.close(); if (hidden) process.stdout.write("\n"); resolve(ans.trim()); });
  });
}

async function main() {
  const file = process.argv[2];
  if (!file) { console.error("用法：node scripts/post-notice.js notices/<檔名>.json"); process.exit(1); }
  const notice = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!notice.title || !notice.body) { console.error("公告檔要有 title 同 body"); process.exit(1); }

  console.log("\n標題：" + notice.title + "\n\n" + notice.body + "\n\n連結：" + (notice.url || "（冇）") + "\n到期：" + (notice.expiresAt || "（冇）") + "\n");
  const site = (process.env.NOTICE_SITE || await ask("App 網址（例如 https://xxx.netlify.app）：")).replace(/\/+$/, "");
  const password = process.env.ADMIN_PASSWORD || await ask("Admin 密碼：", true);
  const ok = await ask("確認發送俾所有人？(y/n) ");
  if (ok.toLowerCase() !== "y") { console.log("冇發送。"); return; }

  const res = await fetch(site + "/api/send", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(Object.assign({}, notice, { password })),
  });
  const text = await res.text();
  console.log(res.ok ? "✅ 已發送：" + text : "❌ 發送失敗（" + res.status + "）：" + text);
}

main().catch((e) => { console.error(e); process.exit(1); });
