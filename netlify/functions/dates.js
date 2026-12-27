const { getSupabase } = require("./_supabase");
const { hkToday } = require("./_food");

const FALLBACK_CATEGORIES = [
  { id: 1, name: "思思", emoji: "🌸", color: "#db2777", sort: 10 },
  { id: 2, name: "俊俊", emoji: "🦁", color: "#2563eb", sort: 20 },
  { id: 3, name: "思思+俊俊", emoji: "💑", color: "#d97706", sort: 30 },
  { id: 4, name: "Bills", emoji: "💳", color: "#4f46e5", sort: 40 },
  { id: 5, name: "Anniversary", emoji: "💍", color: "#e11d48", sort: 50 },
  { id: 6, name: "證件到期", emoji: "🪪", color: "#0d9488", sort: 60 },
];

const DEFAULT_FREQUENCIES = [
  { code: "none", label: "單次" },
  { code: "every_7d", label: "每週（每 7 日）" },
  { code: "every_14d", label: "每 2 週（每 14 日）" },
  { code: "monthly", label: "每月" },
  { code: "every_2m", label: "每 2 個月（電費/煤氣）" },
  { code: "every_3m", label: "每季 / 每 3 個月（差餉）" },
  { code: "every_4m", label: "每 4 個月（水費）" },
  { code: "every_6m", label: "每半年（每 6 個月）" },
  { code: "yearly", label: "每年" },
];

function isValidRepeat(code) {
  const c = String(code || "").trim();
  if (c === "none" || c === "monthly" || c === "yearly") return true;
  const m = /^every_(\d+)([dmy])$/.exec(c);
  if (!m) return false;
  const n = Number(m[1]);
  return Number.isInteger(n) && n >= 1 && n <= 365;
}

function parseRepeatRule(code) {
  const c = String(code || "none").trim();
  if (c === "none") return null;
  if (c === "monthly") return { unit: "m", n: 1 };
  if (c === "yearly") return { unit: "y", n: 1 };
  const m = /^every_(\d+)([dmy])$/.exec(c);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isInteger(n) || n < 1 || n > 365) return null;
  return { unit: m[2], n };
}

function daysInMonth(year, month1Based) {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

function fmtYmd(y, m, d) {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function advanceByRule(baseYmd, code, anchorDay) {
  const rule = parseRepeatRule(code);
  if (!rule) return baseYmd;
  const [y, m, d] = baseYmd.split("-").map(Number);
  const keepDay = anchorDay || d;

  if (rule.unit === "d") {
    const dt = new Date(Date.UTC(y, m - 1, d) + rule.n * 86400000);
    return fmtYmd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  }
  if (rule.unit === "m") {
    const totalM = (y * 12 + (m - 1)) + rule.n;
    const ny = Math.floor(totalM / 12);
    const nm = (totalM % 12) + 1;
    return fmtYmd(ny, nm, Math.min(keepDay, daysInMonth(ny, nm)));
  }
  // rule.unit === "y"
  const ny = y + rule.n;
  return fmtYmd(ny, m, Math.min(keepDay, daysInMonth(ny, m)));
}

function nextOccurrence(targetYmd, repeat, todayYmd) {
  const rule = parseRepeatRule(repeat);
  if (!rule) return targetYmd;
  if (targetYmd >= todayYmd) return targetYmd;
  const anchorDay = Number(targetYmd.split("-")[2]);
  let cand = targetYmd;
  for (let i = 0; i < 600 && cand < todayYmd; i++) {
    cand = advanceByRule(cand, repeat, anchorDay);
  }
  return cand;
}

function diffDays(aYmd, bYmd) {
  const a = Date.parse(aYmd + "T00:00:00Z");
  const b = Date.parse(bYmd + "T00:00:00Z");
  return Math.round((a - b) / 86400000);
}

async function listDateCategories(sb) {
  try {
    const { data, error } = await sb.from("date_categories").select("*").order("sort").order("id");
    if (!error && data && data.length > 0) return data;
  } catch (e) {}
  return FALLBACK_CATEGORIES;
}

async function listDateFrequencies(sb) {
  try {
    const { data, error } = await sb.from("app_settings").select("value").eq("key", "date_frequencies").maybeSingle();
    if (!error && data && data.value) {
      const parsed = JSON.parse(data.value);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.filter((x) => x && isValidRepeat(x.code) && String(x.label || "").trim());
      }
    }
  } catch (e) {}
  return DEFAULT_FREQUENCIES;
}

async function listActiveDates(sb, todayYmd) {
  const { data, error } = await sb.from("important_dates").select("*").eq("archived", false);
  if (error) throw error;
  return (data || [])
    .map((r) => {
      const next_date = nextOccurrence(r.target_date, r.repeat || "none", todayYmd);
      const days_left = diffDays(next_date, todayYmd);
      return { ...r, next_date, days_left };
    })
    .sort((a, b) => a.days_left - b.days_left || a.id - b.id);
}

function formatDbError(e) {
  if (e && e.code === "23514" && String(e.message || "").includes("repeat")) {
    return "資料庫仲鎖住舊版重複規則！請去 Supabase SQL Editor Run 一次：alter table important_dates drop constraint if exists important_dates_repeat_check;";
  }
  return (e && e.message) || String(e);
}

exports.DEFAULT_FREQUENCIES = DEFAULT_FREQUENCIES;
exports.isValidRepeat = isValidRepeat;
exports.parseRepeatRule = parseRepeatRule;
exports.advanceByRule = advanceByRule;
exports.listActiveDates = listActiveDates;
exports.listDateCategories = listDateCategories;
exports.listDateFrequencies = listDateFrequencies;

exports.handler = async (event) => {
  try {
    const sb = getSupabase();
    const today = hkToday();

    if (event.httpMethod === "GET") {
      const [categories, frequencies, items] = await Promise.all([
        listDateCategories(sb),
        listDateFrequencies(sb),
        listActiveDates(sb, today),
      ]);
      return {
        statusCode: 200,
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify({ today, categories, frequencies, items }),
      };
    }

    if (event.httpMethod === "POST") {
      const body = JSON.parse(event.body || "{}");
      const op = body.op || "add";

      if (op === "add") {
        const title = String(body.title || "").trim();
        const category = String(body.category || "思思+俊俊").trim();
        const target_date = String(body.target_date || "").trim();
        const repeat = isValidRepeat(body.repeat) ? String(body.repeat).trim() : "none";
        const lead_days = Array.isArray(body.lead_days) && body.lead_days.length
          ? body.lead_days.map((n) => parseInt(n, 10)).filter((n) => !isNaN(n) && n >= 0)
          : [7, 3, 1, 0];
        if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(target_date)) {
          return { statusCode: 400, body: JSON.stringify({ error: "請填寫名稱同日期" }) };
        }
        const { error } = await sb.from("important_dates").insert({
          title,
          category,
          target_date,
          repeat,
          lead_days,
          note: String(body.note || "").trim(),
          created_by: String(body.by || "").trim(),
        });
        if (error) throw error;
      } else if (op === "done" && body.id) {
        // 標記已完成：單次項目封存；任何重複週期自動順延至下一期（Anniversary 唔支援）
        const { data: cur, error: cErr } = await sb.from("important_dates").select("*").eq("id", body.id).maybeSingle();
        if (cErr || !cur) return { statusCode: 404, body: JSON.stringify({ error: "搵唔到項目" }) };
        if (cur.category === "Anniversary") {
          return { statusCode: 400, body: JSON.stringify({ error: "Anniversary 唔支援標記完成" }) };
        }
        const rule = parseRepeatRule(cur.repeat);
        if (rule) {
          const baseYmd = nextOccurrence(cur.target_date, cur.repeat, today);
          const anchorDay = Number(cur.target_date.split("-")[2]);
          const nextYmd = advanceByRule(baseYmd, cur.repeat, anchorDay);
          const { error } = await sb.from("important_dates").update({ target_date: nextYmd, updated_at: new Date().toISOString() }).eq("id", body.id);
          if (error) throw error;
        } else {
          const { error } = await sb.from("important_dates").update({ archived: true, updated_at: new Date().toISOString() }).eq("id", body.id);
          if (error) throw error;
        }
      } else if (op === "next_year" && body.id) {
        const { data: cur, error: cErr } = await sb.from("important_dates").select("*").eq("id", body.id).maybeSingle();
        if (cErr || !cur) return { statusCode: 404, body: JSON.stringify({ error: "搵唔到項目" }) };
        if (cur.category === "Anniversary") {
          return { statusCode: 400, body: JSON.stringify({ error: "Anniversary 已自動每年重複" }) };
        }
        const [y, m, d] = cur.target_date.split("-").map(Number);
        const ny = Math.max(y + 1, Number(today.slice(0, 4)) + (cur.target_date.slice(5) <= today.slice(5) ? 1 : 0));
        const nextYmd = fmtYmd(ny, m, Math.min(d, daysInMonth(ny, m)));
        const { error } = await sb.from("important_dates").update({ target_date: nextYmd, updated_at: new Date().toISOString() }).eq("id", body.id);
        if (error) throw error;
      } else if (op === "delete" && body.id) {
        const { error } = await sb.from("important_dates").update({ archived: true, updated_at: new Date().toISOString() }).eq("id", body.id);
        if (error) throw error;
      } else {
        return { statusCode: 400, body: JSON.stringify({ error: "未知操作" }) };
      }

      const [categories, frequencies, items] = await Promise.all([
        listDateCategories(sb),
        listDateFrequencies(sb),
        listActiveDates(sb, today),
      ]);
      return {
        statusCode: 200,
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify({ ok: true, today, categories, frequencies, items }),
      };
    }

    return { statusCode: 405, body: "Method Not Allowed" };
  } catch (e) {
    console.error(e);
    return { statusCode: 500, body: JSON.stringify({ error: formatDbError(e) }) };
  }
};
