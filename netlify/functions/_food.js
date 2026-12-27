// 糧食共用：香港日期計算 + 讀現存食物
const TZ = "Asia/Hong_Kong";

function hkToday(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

function addDays(ymd, n) {
  const d = new Date(ymd + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// a − b（日數）
function diffDays(a, b) {
  return Math.round((Date.parse(a + "T00:00:00Z") - Date.parse(b + "T00:00:00Z")) / 86400000);
}

function isYmd(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(s || "")) && !isNaN(Date.parse(s));
}

// 現存食物（status = active），加 days_left：0 = 今日到期，負數 = 過咗期
async function activeItems(sb, today = hkToday()) {
  const { data, error } = await sb
    .from("food_items")
    .select("*")
    .eq("status", "active")
    .order("expires_on", { ascending: true })
    .order("id", { ascending: true });
  if (error) throw error;
  return (data || []).map((it) => ({ ...it, days_left: diffDays(it.expires_on, today) }));
}

async function recentLogs(sb, limit = 15) {
  const { data, error } = await sb.from("food_log").select("*").order("created_at", { ascending: false }).limit(limit);
  if (error) throw error;
  return data || [];
}

module.exports = { hkToday, addDays, diffDays, isYmd, activeItems, recentLogs };
