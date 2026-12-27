// 俊俊 & 思思 獎勵扭蛋機（思思出獎 → 俊俊抽獎）＋ 雙人刷牙仔（月曆／保護盾／5 日全勤自動獎扭蛋）API
// 支援網頁跨機同步 + iPhone 捷徑 (Shortcuts) 一鍵刷牙打卡（format=text 回傳可直接顯示通知）
// 註：獎池修改、思思加碼送幣與「必中秘密驚喜蛋」均由需密碼嘅 gacha-admin.js (admin.html) 專屬管理！

const crypto = require("crypto");
const { getSupabase } = require("./_supabase");

let pushAll = null;
try {
  ({ pushAll } = require("./_push"));
} catch (_) {
  pushAll = null;
}

const HK_OFFSET_MS = 8 * 60 * 60 * 1000;
const PEOPLE = ["思思", "俊俊"];
const DEFAULT_BRUSH_TIERS = [
  { minPct: 100, emoji: "👑", title: "滿分牙仔之神" },
  { minPct: 90, emoji: "✨", title: "閃亮牙仔大師" },
  { minPct: 80, emoji: "🦷", title: "乖乖護齒達人" },
];

function normalizeBrushTiers(raw) {
  if (!Array.isArray(raw) || raw.length !== 3) return DEFAULT_BRUSH_TIERS;
  const cleaned = raw.map((t, i) => ({
    minPct: clampInt(t?.minPct, 1, 100, DEFAULT_BRUSH_TIERS[i].minPct),
    emoji: String(t?.emoji || DEFAULT_BRUSH_TIERS[i].emoji).trim().slice(0, 8) || DEFAULT_BRUSH_TIERS[i].emoji,
    title: String(t?.title || DEFAULT_BRUSH_TIERS[i].title).trim().slice(0, 24) || DEFAULT_BRUSH_TIERS[i].title,
  }));
  cleaned.sort((a, b) => b.minPct - a.minPct);
  return cleaned;
}

function getBrushTierForPct(pct, tiers = DEFAULT_BRUSH_TIERS) {
  const sorted = normalizeBrushTiers(tiers);
  for (let i = 0; i < sorted.length; i++) {
    if (pct >= sorted[i].minPct) return { rank: i + 1, ...sorted[i] };
  }
  return { rank: 4, minPct: 0, emoji: "🌱", title: "努力護齒見習生" };
}

const JSON_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, X-Shortcut-Key",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};

const TEXT_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Content-Type": "text/plain; charset=utf-8",
  "Cache-Control": "no-store",
};

function jsonRes(statusCode, payload) {
  return { statusCode, headers: JSON_HEADERS, body: JSON.stringify(payload) };
}

function textRes(statusCode, text) {
  return { statusCode, headers: TEXT_HEADERS, body: String(text || "") };
}

function parseBody(event) {
  if (!event.body) return {};
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body, "base64").toString("utf8")
    : event.body;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (_) {
    const params = new URLSearchParams(raw);
    const out = {};
    for (const [k, v] of params.entries()) out[k] = v;
    return out;
  }
}

function pickCI(obj, keys) {
  if (!obj || typeof obj !== "object") return undefined;
  const map = {};
  for (const [k, v] of Object.entries(obj)) map[String(k).trim().toLowerCase()] = v;
  for (const k of keys) {
    const val = map[k.toLowerCase()];
    if (val !== undefined && val !== "") return val;
  }
  return undefined;
}

function normalizePerson(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "思思" || s === "luna" || s === "sisi" || s === "girl") return "思思";
  return "俊俊";
}

function getHkNow(now = new Date()) {
  const shifted = new Date(now.getTime() + HK_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const d = String(shifted.getUTCDate()).padStart(2, "0");
  return {
    dateStr: `${y}-${m}-${d}`,
    monthStr: `${y}-${m}`,
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    iso: now.toISOString(),
  };
}

function addDays(dateStr, delta) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function diffDays(dateA, dateB) {
  const a = Date.parse(`${dateA}T00:00:00Z`);
  const b = Date.parse(`${dateB}T00:00:00Z`);
  return Math.round((b - a) / 86400000);
}

function isValidDateStr(s) {
  return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
}

/**
 * 依香港時間自動判斷「早刷 / 晚刷」所屬日期與時段：
 * - 00:00–04:59：凌晨瞓前刷牙 → 自動歸入尋日「晚刷 (night)」（夜貓子 3–4 點刷都準確計入尋晚！）
 * - 05:00–15:59：今日「早刷 (morning)」
 * - 16:00–23:59：今日「晚刷 (night)」
 */
function resolveBrushTarget({ slotRaw, dateRaw, now = new Date() }) {
  const hk = getHkNow(now);
  const cleanSlot = String(slotRaw || "auto").trim().toLowerCase();

  if (cleanSlot === "morning" || cleanSlot === "am" || cleanSlot === "早") {
    return {
      dateStr: isValidDateStr(dateRaw) ? dateRaw : hk.dateStr,
      slot: "morning",
      isLateNightRollover: false,
      hk,
    };
  }
  if (cleanSlot === "night" || cleanSlot === "pm" || cleanSlot === "晚") {
    const defaultDate = hk.hour < 5 ? addDays(hk.dateStr, -1) : hk.dateStr;
    return {
      dateStr: isValidDateStr(dateRaw) ? dateRaw : defaultDate,
      slot: "night",
      isLateNightRollover: !isValidDateStr(dateRaw) && hk.hour < 5,
      hk,
    };
  }

  if (hk.hour < 5) {
    return {
      dateStr: addDays(hk.dateStr, -1),
      slot: "night",
      isLateNightRollover: true,
      hk,
    };
  }
  if (hk.hour < 16) {
    return {
      dateStr: hk.dateStr,
      slot: "morning",
      isLateNightRollover: false,
      hk,
    };
  }
  return {
    dateStr: hk.dateStr,
    slot: "night",
    isLateNightRollover: false,
    hk,
  };
}

/**
 * 計算單一成員嘅刷牙全勤（早晚皆有刷）連續天數、保護盾使用狀況，以及「連續 5 日實刷全勤」里程碑。
 * - 保護盾 (shielded_at != null) 可以銜接 1 日斷層保住連勝唔清零，但唔會憑空加 1 日全勤；
 *   要儲滿 5 日實際早晚齊刷先派 +1 粒扭蛋，既溫柔又公平！
 */
function computeBrushStats(logs, todayHk, bonusShieldsForMonth = 0) {
  const byDate = new Map();
  for (const row of logs || []) {
    if (!row || !row.brush_date) continue;
    const dStr = String(row.brush_date).slice(0, 10);
    const isFull = Boolean(row.morning_at && row.night_at);
    const isShielded = Boolean(row.shielded_at);
    if (isFull || isShielded) {
      byDate.set(dStr, { dStr, isFull, isShielded });
    }
  }

  const bridgedDates = Array.from(byDate.keys()).sort();
  const runs = [];
  let curRun = [];

  for (const d of bridgedDates) {
    if (curRun.length === 0) {
      curRun = [byDate.get(d)];
    } else if (addDays(curRun[curRun.length - 1].dStr, 1) === d) {
      curRun.push(byDate.get(d));
    } else {
      runs.push(curRun);
      curRun = [byDate.get(d)];
    }
  }
  if (curRun.length > 0) runs.push(curRun);

  let bestStreak = 0;
  let totalFullDays = 0;
  const milestoneDates = [];

  for (const run of runs) {
    const fullDaysInRun = run.filter((x) => x.isFull);
    totalFullDays += fullDaysInRun.length;
    if (fullDaysInRun.length > bestStreak) bestStreak = fullDaysInRun.length;

    for (let i = 4; i < fullDaysInRun.length; i += 5) {
      milestoneDates.push({
        endDate: fullDaysInRun[i].dStr,
        startDate: fullDaysInRun[i - 4].dStr,
        streakDay: i + 1,
      });
    }
  }

  const yesterdayHk = addDays(todayHk, -1);
  let currentStreak = 0;
  let activeRunFullDates = [];

  for (const run of runs) {
    const last = run[run.length - 1].dStr;
    if (last === todayHk || last === yesterdayHk) {
      const fullOnly = run.filter((x) => x.isFull);
      currentStreak = fullOnly.length;
      activeRunFullDates = fullOnly.map((x) => x.dStr);
    }
  }

  const todayEntry = byDate.get(todayHk);
  const todayComplete = Boolean(todayEntry && todayEntry.isFull);
  const remainder = currentStreak % 5;
  const justCompletedBlock = currentStreak > 0 && remainder === 0 && todayComplete;
  const cycleProgress = justCompletedBlock ? 5 : remainder;
  const daysToNextEgg = justCompletedBlock ? 5 : 5 - remainder;

  const currentMonth = todayHk.slice(0, 7);
  const shieldedDatesThisMonth = (logs || [])
    .filter((r) => r && r.shielded_at && String(r.brush_date).slice(0, 7) === currentMonth)
    .map((r) => String(r.brush_date).slice(0, 10))
    .sort();
  const shieldsUsedThisMonth = shieldedDatesThisMonth.length;
  const monthlyShieldQuota = Math.max(1, 1 + Math.max(0, Number(bonusShieldsForMonth) || 0));

  return {
    todayHk,
    yesterdayHk,
    currentMonth,
    todayComplete,
    currentStreak,
    bestStreak,
    totalFullDays,
    cycleProgress,
    daysToNextEgg,
    justCompletedBlock,
    milestoneDates,
    activeRunDates: activeRunFullDates,
    shieldedDatesThisMonth,
    shieldsUsedThisMonth,
    monthlyShieldQuota,
    shieldsRemainingThisMonth: Math.max(0, monthlyShieldQuota - shieldsUsedThisMonth),
  };
}

function pickWeightedPrize(prizes, rateUp = null) {
  const active = (prizes || []).filter((p) => p.active);
  if (active.length === 0) return null;
  const mult = rateUp && rateUp.active ? Math.max(1, Number(rateUp.multiplier) || 2) : 1;
  const effWeight = (p) => {
    const base = Math.max(1, Number(p.weight) || 1);
    if (mult > 1 && (p.rarity === "epic" || p.rarity === "legendary")) {
      return Math.max(1, Math.round(base * mult));
    }
    return base;
  };
  const totalWeight = active.reduce((sum, p) => sum + effWeight(p), 0);
  let roll = crypto.randomInt(0, totalWeight);
  for (const p of active) {
    roll -= effWeight(p);
    if (roll < 0) return p;
  }
  return active[active.length - 1];
}

function parseRateUp(raw, todayHk) {
  const def = {
    active: false,
    enabled: false,
    title: "🔥 俊俊返工加油・紫金雙倍 UP！",
    description: "返工做嘢辛苦晒！限時紫金大獎機率加倍，放工即刻扭蛋慶祝 ✨",
    multiplier: 2,
    endsAt: "",
  };
  if (!raw) return def;
  try {
    const o = JSON.parse(raw);
    const enabled = Boolean(o.active);
    const endsAt = isValidDateStr(o.endsAt) ? o.endsAt : "";
    const expired = Boolean(endsAt && todayHk > endsAt);
    const multNum = Number(o.multiplier);
    const multiplier = Number.isFinite(multNum) ? Math.max(1, Math.min(5, Math.round(multNum * 10) / 10)) : 2;
    return {
      active: enabled && !expired,
      enabled,
      expired,
      title: String(o.title || def.title).trim().slice(0, 60) || def.title,
      description: String(o.description || "").trim().slice(0, 120),
      multiplier,
      endsAt,
      daysLeft: endsAt && !expired ? diffDays(todayHk, endsAt) : null,
    };
  } catch (_) {
    return def;
  }
}

function parseDailyFortune(raw, todayHk) {
  const def = { lastDate: "", streak: 0, history: [], drawnToday: false, todayEntry: null };
  if (!raw) return def;
  try {
    const o = JSON.parse(raw);
    const history = Array.isArray(o.history) ? o.history.slice(0, 30) : [];
    const lastDate = String(o.lastDate || "");
    const yesterday = addDays(todayHk, -1);
    const alive = lastDate === todayHk || lastDate === yesterday;
    const streak = alive ? Math.max(0, Number(o.streak) || 0) : 0;
    const todayEntry = history.find((h) => h && h.date === todayHk) || null;
    return { lastDate, streak, history, drawnToday: Boolean(todayEntry), todayEntry };
  } catch (_) {
    return def;
  }
}

function makeVoucherCode(hkDateStr) {
  const mmdd = hkDateStr.slice(5, 7) + hkDateStr.slice(8, 10);
  const rand = crypto.randomBytes(2).toString("hex").toUpperCase();
  return `HR-${mmdd}-${rand}`;
}

async function sendGentlePush(sb, title, body, url = "/gacha.html", targetName = null) {
  if (!pushAll) return;
  try {
    await pushAll(sb, (row) => {
      if (targetName && row.name && row.name !== targetName) return null;
      return { title, body, url, tag: "harry-gacha" };
    });
  } catch (err) {
    console.warn("gacha push skipped:", err.message);
  }
}

async function syncBrushMilestones(sb, stats) {
  if (!stats.milestoneDates || stats.milestoneDates.length === 0) {
    return [];
  }

  const { data: existingRows, error: fetchErr } = await sb
    .from("hr_gacha_coin_ledger")
    .select("source_ref")
    .eq("source_type", "brush_streak");
  if (fetchErr) throw fetchErr;

  const awardedSet = new Set((existingRows || []).map((r) => r.source_ref));
  const newlyAwarded = [];

  for (const m of stats.milestoneDates) {
    if (awardedSet.has(m.endDate)) continue;
    const { data, error } = await sb
      .from("hr_gacha_coin_ledger")
      .insert({
        delta: 1,
        reason: `🪥 連續 5 日早晚刷牙全勤獎勵（${m.startDate.slice(5)} 至 ${m.endDate.slice(5)}）`,
        source_type: "brush_streak",
        source_ref: m.endDate,
        actor: "系統自動",
      })
      .select("*")
      .single();

    if (error) {
      if (error.code === "23505") continue;
      throw error;
    }
    newlyAwarded.push({ ...m, ledgerRow: data });
  }

  return newlyAwarded;
}

async function fetchFullState(sb, now = new Date(), { includePrizes = false } = {}) {
  const hk = getHkNow(now);
  const sinceBrush = addDays(hk.dateStr, -180);

  const [prizesRes, ledgerRes, vouchersRes, brushRes, settingsRes] = await Promise.all([
    sb
      .from("hr_gacha_prizes")
      .select("*")
      .order("active", { ascending: false })
      .order("id", { ascending: true }),
    sb
      .from("hr_gacha_coin_ledger")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(200),
    sb
      .from("hr_gacha_vouchers")
      .select("*")
      .order("drawn_at", { ascending: false })
      .limit(120),
    sb
      .from("brush_logs")
      .select("*")
      .gte("brush_date", sinceBrush)
      .order("brush_date", { ascending: false })
      .limit(400),
    sb
      .from("hr_app_settings")
      .select("key, value")
      .in("key", ["brush_timer_sec", "brush_bonus_shields", "gacha_fuse_legendary_pct", "brush_tiers", "gacha_rate_up", "gacha_daily_fortune"]),
  ]);

  if (prizesRes.error) throw prizesRes.error;
  if (ledgerRes.error) throw ledgerRes.error;
  if (vouchersRes.error) throw vouchersRes.error;
  if (brushRes.error) throw brushRes.error;

  const settingsMap = {};
  for (const row of (!settingsRes.error && settingsRes.data) || []) settingsMap[row.key] = row.value;
  const timerRaw = settingsMap.brush_timer_sec ? Number(settingsMap.brush_timer_sec) : 120;
  const timerSec = Number.isFinite(timerRaw) ? Math.max(20, Math.min(600, Math.round(timerRaw))) : 120;
  const fuseRaw = settingsMap.gacha_fuse_legendary_pct !== undefined ? Number(settingsMap.gacha_fuse_legendary_pct) : 5;
  const fuseLegendaryPct = Number.isFinite(fuseRaw) ? Math.max(0, Math.min(100, Math.round(fuseRaw))) : 5;
  let brushTiers = DEFAULT_BRUSH_TIERS;
  try {
    if (settingsMap.brush_tiers) brushTiers = normalizeBrushTiers(JSON.parse(settingsMap.brush_tiers));
  } catch (_) {}
  let bonusShieldsMap = {};
  try {
    const parsed = JSON.parse(settingsMap.brush_bonus_shields || "{}");
    if (parsed && typeof parsed === "object") bonusShieldsMap = parsed;
  } catch (_) {}

  const ledgerAll = ledgerRes.data || [];
  let coins = ledgerAll.reduce((sum, r) => sum + (Number(r.delta) || 0), 0);
  if (ledgerAll.length >= 200) {
    const { data: sumRows, error: sumErr } = await sb.from("hr_gacha_coin_ledger").select("delta");
    if (!sumErr && sumRows) {
      coins = sumRows.reduce((sum, r) => sum + (Number(r.delta) || 0), 0);
    }
  }

  const allBrushLogs = brushRes.data || [];
  const logsByPerson = { "思思": [], "俊俊": [] };
  for (const r of allBrushLogs) {
    const p = normalizePerson(r.person);
    logsByPerson[p].push(r);
  }

  const activeTarget = resolveBrushTarget({ slotRaw: "auto", now });
  const effectiveTodayHk = activeTarget.dateStr;
  const effMonth = effectiveTodayHk.slice(0, 7);
  const lunaStats = computeBrushStats(logsByPerson["思思"], effectiveTodayHk, bonusShieldsMap[`思思:${effMonth}`] || 0);
  const harryStats = computeBrushStats(logsByPerson["俊俊"], effectiveTodayHk, bonusShieldsMap[`俊俊:${effMonth}`] || 0);

  const vouchers = vouchersRes.data || [];
  const unusedVoucherCount = vouchers.filter((v) => !v.redeemed_at).length;
  const allPrizes = [...(prizesRes.data || [])].sort((a, b) => {
    if (Boolean(a.active) !== Boolean(b.active)) return a.active ? -1 : 1;
    const sa = Number(a.sort_order) || 0;
    const sb2 = Number(b.sort_order) || 0;
    if (sa !== sb2) return sa - sb2;
    return a.id - b.id;
  });
  const activePrizes = allPrizes.filter((p) => p.active);
  const activePrizeCount = activePrizes.length;

  const rateUp = parseRateUp(settingsMap.gacha_rate_up, hk.dateStr);
  const dailyFortune = parseDailyFortune(settingsMap.gacha_daily_fortune, hk.dateStr);

  // ℹ️ 不劇透機率表：只按啟用中獎品嘅權重計算各稀有度百分比（如有雙倍 UP 活動會即時反映！）
  const effW = (p) => {
    const base = Math.max(1, Number(p.weight) || 1);
    if (rateUp.active && (p.rarity === "epic" || p.rarity === "legendary")) {
      return Math.max(1, Math.round(base * rateUp.multiplier));
    }
    return base;
  };
  const totalWeight = activePrizes.reduce((s, p) => s + effW(p), 0);
  const wByR = { common: 0, rare: 0, epic: 0, legendary: 0 };
  const cByR = { common: 0, rare: 0, epic: 0, legendary: 0 };
  for (const p of activePrizes) {
    const r = wByR[p.rarity] !== undefined ? p.rarity : "common";
    wByR[r] += effW(p);
    cByR[r] += 1;
  }
  const rarityOdds = ["legendary", "epic", "rare", "common"].map((r) => ({
    rarity: r,
    count: cByR[r],
    pct: totalWeight > 0 ? Math.round((wByR[r] / totalWeight) * 1000) / 10 : 0,
  }));

  // Build spoiler-free Pokémon-style Pokédex (locked entries NEVER expose title/emoji/description)
  const vouchersByPrizeId = new Map();
  const vouchersByTitle = new Map();
  for (const v of vouchers) {
    if (v.prize_id != null) {
      const list = vouchersByPrizeId.get(v.prize_id) || [];
      list.push(v);
      vouchersByPrizeId.set(v.prize_id, list);
    }
    if (v.title) {
      const tlist = vouchersByTitle.get(v.title) || [];
      tlist.push(v);
      vouchersByTitle.set(v.title, tlist);
    }
  }

  const matchedVoucherIds = new Set();
  const pokedex = activePrizes.map((p, idx) => {
    const byId = vouchersByPrizeId.get(p.id) || [];
    const byTitle = vouchersByTitle.get(p.title) || [];
    const mergedMap = new Map();
    for (const v of [...byId, ...byTitle]) mergedMap.set(v.id, v);
    const hits = Array.from(mergedMap.values()).sort(
      (a, b) => Date.parse(a.drawn_at) - Date.parse(b.drawn_at)
    );
    for (const h of hits) matchedVoucherIds.add(h.id);
    const dexNo = `No.${String(idx + 1).padStart(3, "0")}`;

    if (hits.length > 0) {
      return {
        dexNo,
        unlocked: true,
        isSecret: false,
        emoji: p.emoji || "🎁",
        title: p.title,
        rarity: p.rarity || "common",
        description: p.description || "",
        drawCount: hits.length,
        firstDrawnAt: hits[0].drawn_at,
      };
    }
    return {
      dexNo,
      unlocked: false,
      isSecret: false,
      rarity: p.rarity || "common",
      drawCount: 0,
    };
  });

  // Mythical / Secret entries (e.g. custom one-off admin secret eggs) appear ONLY after drawn!
  const secretMap = new Map();
  for (const v of vouchers) {
    if (matchedVoucherIds.has(v.id)) continue;
    if (String(v.code || "").startsWith("MYST-")) continue; // 神秘盲盒外殼唔計入圖鑑
    const key = v.title;
    const prev = secretMap.get(key);
    if (!prev) {
      secretMap.set(key, {
        emoji: v.emoji || "💝",
        title: v.title,
        rarity: v.rarity || "legendary",
        description: v.description || "",
        drawCount: 1,
        firstDrawnAt: v.drawn_at,
      });
    } else {
      prev.drawCount += 1;
      if (Date.parse(v.drawn_at) < Date.parse(prev.firstDrawnAt)) prev.firstDrawnAt = v.drawn_at;
    }
  }
  let spIdx = 0;
  for (const s of secretMap.values()) {
    spIdx += 1;
    pokedex.push({
      dexNo: `SP.${String(spIdx).padStart(2, "0")}`,
      unlocked: true,
      isSecret: true,
      ...s,
    });
  }

  const unlockedBaseCount = pokedex.filter((x) => !x.isSecret && x.unlocked).length;
  const pokedexStats = {
    unlockedCount: unlockedBaseCount,
    totalBaseCount: activePrizeCount,
    secretUnlockedCount: spIdx,
  };

  // 🎯 10 抽保底進度：計算距離上次抽中「🟣 史詩 / 👑 傳說」已連續抽咗幾多次（不計 3 合 1 合成及神秘盲盒）
  const PITY_TARGET = 10;
  let pityCount = 0;
  for (const v of vouchers) {
    if (String(v.code || "").startsWith("MYST-")) continue;
    if (String(v.note || "").startsWith("♻️ 3 張")) continue;
    if (String(v.note || "").startsWith("🎁 吉吉吉吉")) continue;
    if (v.rarity === "epic" || v.rarity === "legendary") break;
    pityCount += 1;
    if (pityCount >= PITY_TARGET - 1) break;
  }
  const pity = {
    count: pityCount,
    target: PITY_TARGET,
    remaining: Math.max(1, PITY_TARGET - pityCount),
    isGuaranteedNext: pityCount >= PITY_TARGET - 1,
  };

  // 🏅 思思抽卡戰績統計（只計真實獎品，不計神秘盲盒外殼）
  const statVouchers = vouchers.filter((v) => !String(v.code || "").startsWith("MYST-"));
  const spinOnlyVouchers = statVouchers.filter(
    (v) => !String(v.note || "").startsWith("♻️ 3 張") && !String(v.note || "").startsWith("🎁 吉吉吉吉")
  );
  const sByR = { legendary: 0, epic: 0, rare: 0, common: 0 };
  const titleHits = new Map();
  for (const v of spinOnlyVouchers) {
    const r = sByR[v.rarity] !== undefined ? v.rarity : "common";
    sByR[r] += 1;
    const prev = titleHits.get(v.title) || { title: v.title, emoji: v.emoji || "🎁", count: 0 };
    prev.count += 1;
    titleHits.set(v.title, prev);
  }
  let topPrize = null;
  for (const it of titleHits.values()) {
    if (!topPrize || it.count > topPrize.count) topPrize = it;
  }
  const totalSpins = spinOnlyVouchers.length;
  const epicPlus = sByR.epic + sByR.legendary;
  const gachaStats = {
    totalSpins,
    totalVouchers: statVouchers.length,
    byRarity: sByR,
    avgPerGold: sByR.legendary > 0 ? Math.round((totalSpins / sByR.legendary) * 10) / 10 : null,
    avgPerEpicPlus: epicPlus > 0 ? Math.round((totalSpins / epicPlus) * 10) / 10 : null,
    topPrize,
  };

  const out = {
    ok: true,
    coins,
    unusedVoucherCount,
    activePrizeCount,
    fuseLegendaryPct,
    rateUp,
    dailyFortune: {
      drawnToday: dailyFortune.drawnToday,
      streak: dailyFortune.streak,
      todayEntry: dailyFortune.todayEntry,
      recent: dailyFortune.history.slice(0, 7),
    },
    gachaStats,
    rarityOdds,
    pity,
    pokedex,
    pokedexStats,
    vouchers,
    ledger: ledgerAll.slice(0, 40),
    brush: {
      todayHk: hk.dateStr,
      effectiveTodayHk,
      yesterdayHk: harryStats.yesterdayHk,
      activeTarget: {
        dateStr: activeTarget.dateStr,
        slot: activeTarget.slot,
        isLateNightRollover: activeTarget.isLateNightRollover,
      },
      timerSec,
      tiers: brushTiers,
      // Backward-compatible top-level shortcut for 俊俊 + full dual-person structure
      logs: logsByPerson["俊俊"],
      stats: harryStats,
      byPerson: {
        "思思": { logs: logsByPerson["思思"], stats: lunaStats },
        "俊俊": { logs: logsByPerson["俊俊"], stats: harryStats },
      },
    },
    serverTime: hk.iso,
  };
  if (includePrizes) out.prizes = allPrizes;
  return out;
}

function clampInt(val, min, max, fallback) {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers: JSON_HEADERS };

  const requiredKey = (process.env.GACHA_SHORTCUT_KEY || "").trim();
  const qs = event.queryStringParameters || {};
  const body = event.httpMethod === "POST" ? parseBody(event) : {};
  const headers = event.headers || {};

  if (requiredKey) {
    const providedKey = String(
      headers["x-shortcut-key"] ||
        headers["X-Shortcut-Key"] ||
        pickCI(body, ["key", "token"]) ||
        qs.key ||
        ""
    ).trim();
    if (providedKey !== requiredKey) {
      return jsonRes(401, { ok: false, error: "Shortcut 金鑰不正確" });
    }
  }

  let sb;
  try {
    sb = getSupabase();
  } catch (err) {
    return jsonRes(503, { ok: false, error: err.message });
  }

  try {
    if (event.httpMethod === "GET") {
      const state = await fetchFullState(sb);
      return jsonRes(200, state);
    }

    if (event.httpMethod !== "POST") {
      return jsonRes(405, { ok: false, error: "Method not allowed" });
    }

    const action = String(pickCI(body, ["action", "op"]) || qs.action || "").trim().toLowerCase();
    const wantText = String(pickCI(body, ["format"]) || qs.format || "").trim().toLowerCase() === "text";
    const now = new Date();

    // -------------------------------------------------------------------------
    // 1. 雙人刷牙仔打卡（Web UI & iPhone 捷徑共用，預設 person='俊俊'）
    // -------------------------------------------------------------------------
    if (action === "brush" || action === "brush_mark" || action === "brush_toggle") {
      const person = normalizePerson(pickCI(body, ["person", "who", "user"]) || qs.person || "俊俊");
      const slotRaw = pickCI(body, ["slot", "period", "time"]) || qs.slot || "auto";
      const dateRaw = pickCI(body, ["date", "brush_date", "brushDate"]) || qs.date || "";
      const sourceRaw = String(pickCI(body, ["source"]) || qs.source || (wantText ? "shortcut" : "web")).toLowerCase();
      const source = sourceRaw === "shortcut" ? "shortcut" : "web";
      const rawValue = pickCI(body, ["value", "checked"]);
      const desiredChecked =
        rawValue === undefined ? true : !(rawValue === false || rawValue === "false" || rawValue === "0" || rawValue === 0);

      const target = resolveBrushTarget({ slotRaw, dateRaw, now });
      const { dateStr, slot, isLateNightRollover } = target;

      const { data: existingRow, error: getErr } = await sb
        .from("brush_logs")
        .select("*")
        .eq("person", person)
        .eq("brush_date", dateStr)
        .maybeSingle();
      if (getErr) throw getErr;

      const slotCol = slot === "morning" ? "morning_at" : "night_at";
      const srcCol = slot === "morning" ? "morning_source" : "night_source";
      const slotLabel = slot === "morning" ? "朝早 ☀️" : "夜晚 🌙";

      const alreadyMarked = Boolean(existingRow && existingRow[slotCol]);
      let changed = false;

      if (desiredChecked && !alreadyMarked) {
        const nextRow = {
          person,
          brush_date: dateStr,
          morning_at: existingRow ? existingRow.morning_at : null,
          night_at: existingRow ? existingRow.night_at : null,
          morning_source: existingRow ? existingRow.morning_source : null,
          night_source: existingRow ? existingRow.night_source : null,
          shielded_at: existingRow ? existingRow.shielded_at : null,
          note: existingRow ? existingRow.note || "" : "",
          updated_at: now.toISOString(),
        };
        nextRow[slotCol] = now.toISOString();
        nextRow[srcCol] = source;
        // If both slots are now full, release any shield on this date automatically!
        if (nextRow.morning_at && nextRow.night_at && nextRow.shielded_at) {
          nextRow.shielded_at = null;
        }

        const { error: upsertErr } = await sb
          .from("brush_logs")
          .upsert(nextRow, { onConflict: "person,brush_date" });
        if (upsertErr) throw upsertErr;
        changed = true;
      } else if (!desiredChecked && alreadyMarked) {
        const updatePatch = { updated_at: now.toISOString() };
        updatePatch[slotCol] = null;
        updatePatch[srcCol] = null;
        const { error: updErr } = await sb
          .from("brush_logs")
          .update(updatePatch)
          .eq("person", person)
          .eq("brush_date", dateStr);
        if (updErr) throw updErr;
        changed = true;
      }

      // Only 俊俊 earns gacha eggs from 5-day brush streaks in harrygacha
      let newlyAwarded = [];
      if (person === "俊俊" && desiredChecked) {
        const effectiveToday = target.hk.hour < 5 ? addDays(target.hk.dateStr, -1) : target.hk.dateStr;
        const sinceAll = addDays(effectiveToday, -180);
        const { data: recentLogs, error: logsErr } = await sb
          .from("brush_logs")
          .select("*")
          .eq("person", "俊俊")
          .gte("brush_date", sinceAll);
        if (logsErr) throw logsErr;
        const statsBefore = computeBrushStats(recentLogs || [], effectiveToday);
        newlyAwarded = await syncBrushMilestones(sb, statsBefore);
      }

      const state = await fetchFullState(sb, now);
      const pData = state.brush.byPerson[person];
      const st = pData.stats;
      const updatedDay = (pData.logs || []).find((r) => String(r.brush_date).slice(0, 10) === dateStr);
      const dayCompleteNow = Boolean(updatedDay && updatedDay.morning_at && updatedDay.night_at);

      let message = "";
      if (newlyAwarded.length > 0) {
        message = `🎉 嘩！！俊俊連續 5 日早晚都刷晒牙仔！自動獎勵 +${newlyAwarded.length} 粒扭蛋 🥚（而家共有 ${state.coins} 粒可以扭！）`;
        await sendGentlePush(
          sb,
          "🪥 俊俊連續 5 日刷牙仔全勤！",
          `早晚都乖乖刷牙滿 5 日，自動獲得 +${newlyAwarded.length} 粒扭蛋 🥚！`,
          "/gacha.html?tab=gacha"
        );
      } else if (!desiredChecked) {
        message = `已取消 ${person} ${dateStr.slice(5)} ${slotLabel} 刷牙紀錄`;
      } else if (alreadyMarked) {
        message = `✅ ${person}${isLateNightRollover ? "今晚（凌晨）" : "今日"}${slotLabel}已經打過刷牙卡啦～（目前連續全勤 ${st.currentStreak} 日）`;
      } else if (dayCompleteNow) {
        if (person === "俊俊") {
          const remainText = st.daysToNextEgg === 1 ? "聽日再齊刷就多 1 粒扭蛋 🥚！" : `仲差 ${st.daysToNextEgg} 日就有多 1 粒扭蛋 🥚～`;
          message = `🪥 俊俊${isLateNightRollover ? "今晚" : "今日"}早晚都刷晒牙仔啦 ✨！連續全勤 ${st.currentStreak} 日（${st.cycleProgress}/5），${remainText}`;
        } else {
          message = `🪥 思思${isLateNightRollover ? "今晚" : "今日"}早晚齊刷完成 💪！連續全勤 ${st.currentStreak} 日（俊俊目前 ${state.brush.byPerson["俊俊"].stats.currentStreak} 日）`;
        }
      } else {
        message = `🪥 ${person}${slotLabel}刷牙打卡成功！今日完成 1/2，記得${slot === "morning" ? "今晚" : "朝早"}都要刷呀～（目前連續全勤 ${st.currentStreak} 日）`;
      }

      if (wantText) return textRes(200, message);
      return jsonRes(200, {
        ok: true,
        person,
        changed,
        alreadyMarked,
        targetDate: dateStr,
        slot,
        awardedCoins: newlyAwarded.length,
        message,
        state,
      });
    }

    // -------------------------------------------------------------------------
    // 2. 連續全勤保護盾（每月 1 次補救機會，保住連勝唔清零）
    // -------------------------------------------------------------------------
    if (action === "use_shield" || action === "remove_shield") {
      const person = normalizePerson(pickCI(body, ["person"]) || "俊俊");
      const dateStr = String(pickCI(body, ["date", "brush_date"]) || "").trim();
      const hk = getHkNow(now);
      if (!isValidDateStr(dateStr)) return jsonRes(400, { ok: false, error: "日期格式唔啱" });

      const ageDays = diffDays(dateStr, hk.dateStr);
      if (action === "use_shield") {
        if (ageDays < 0 || ageDays > 7) {
          return jsonRes(400, { ok: false, error: "保護盾只可以用喺最近 7 日內漏刷嘅日子呀！" });
        }
        const monthPrefix = dateStr.slice(0, 7);
        const [{ data: monthRows, error: mErr }, bonusRes] = await Promise.all([
          sb
            .from("brush_logs")
            .select("brush_date, morning_at, night_at, shielded_at")
            .eq("person", person)
            .gte("brush_date", `${monthPrefix}-01`)
            .lte("brush_date", `${monthPrefix}-31`),
          sb
            .from("hr_app_settings")
            .select("value")
            .eq("key", "brush_bonus_shields")
            .maybeSingle(),
        ]);
        if (mErr) throw mErr;

        let bonusCount = 0;
        try {
          const bm = JSON.parse((!bonusRes.error && bonusRes.data && bonusRes.data.value) || "{}");
          bonusCount = Math.max(0, Number(bm[`${person}:${monthPrefix}`]) || 0);
        } catch (_) {}
        const quota = 1 + bonusCount;
        const usedCount = (monthRows || []).filter((r) => r.shielded_at && String(r.brush_date).slice(0, 10) !== dateStr).length;
        if (usedCount >= quota) {
          return jsonRes(400, { ok: false, error: `${person} ${monthPrefix} 本月保護盾（${quota} 個）已經用晒啦，下個月會自動補返！` });
        }

        const existing = (monthRows || []).find((r) => String(r.brush_date).slice(0, 10) === dateStr);
        if (existing && existing.morning_at && existing.night_at) {
          return jsonRes(400, { ok: false, error: "呢日已經早晚全勤，唔使浪費保護盾呀 ✨" });
        }

        const { error: upErr } = await sb
          .from("brush_logs")
          .upsert(
            {
              person,
              brush_date: dateStr,
              morning_at: existing ? existing.morning_at : null,
              night_at: existing ? existing.night_at : null,
              shielded_at: now.toISOString(),
              updated_at: now.toISOString(),
            },
            { onConflict: "person,brush_date" }
          );
        if (upErr) throw upErr;

        // If bridging reconnects 5 real full days for 俊俊, auto-award milestone!
        let awarded = [];
        if (person === "俊俊") {
          const sinceAll = addDays(hk.dateStr, -180);
          const { data: recentLogs } = await sb.from("brush_logs").select("*").eq("person", "俊俊").gte("brush_date", sinceAll);
          awarded = await syncBrushMilestones(sb, computeBrushStats(recentLogs || [], hk.dateStr));
        }

        const state = await fetchFullState(sb, now);
        const msg = awarded.length > 0
          ? `🛡️ 已啟動保護盾保住連勝，並順便解鎖 +${awarded.length} 粒 5 日全勤扭蛋 🥚！`
          : `🛡️ 已為 ${person} 喺 ${dateStr.slice(5)} 啟動本月保護盾！連勝紀錄安全保住 ✨`;
        return jsonRes(200, { ok: true, awardedCoins: awarded.length, message: msg, state });
      } else {
        const { error: rmErr } = await sb
          .from("brush_logs")
          .update({ shielded_at: null, updated_at: now.toISOString() })
          .eq("person", person)
          .eq("brush_date", dateStr);
        if (rmErr) throw rmErr;
        const state = await fetchFullState(sb, now);
        return jsonRes(200, { ok: true, message: "已收回呢日嘅保護盾", state });
      }
    }

    // -------------------------------------------------------------------------
    // 3. 俊俊完成目標加幣（思思由主頁送慶祝蛋時亦會溫柔推播俾俊俊！）
    // -------------------------------------------------------------------------
    if (action === "add_coins") {
      const delta = clampInt(pickCI(body, ["delta", "amount", "coins"]), 1, 3, 1);
      const actor = String(pickCI(body, ["actor"]) || "俊俊").trim().slice(0, 24) || "俊俊";
      const reasonRaw = String(pickCI(body, ["reason"]) || "").trim().slice(0, 140);
      const reason = reasonRaw || "💼 俊俊完成一個目標，獎勵扭蛋！";

      const { error } = await sb.from("hr_gacha_coin_ledger").insert({
        delta,
        reason,
        source_type: "study",
        actor,
      });
      if (error) throw error;

      const state = await fetchFullState(sb, now);
      if (actor === "思思") {
        await sendGentlePush(
          sb,
          "🎉 思思送咗慶祝扭蛋俾你！",
          `${reason}（+${delta} 粒，而家共有 ${state.coins} 粒可以扭 🥚！）`,
          "/gacha.html?tab=gacha",
          "Harry"
        );
      }
      return jsonRes(200, {
        ok: true,
        message: `✨ 已增加 +${delta} 粒扭蛋（目前共有 ${state.coins} 粒）`,
        state,
      });
    }

    // -------------------------------------------------------------------------
    // 3B. 兌換券「4 級階梯 3 合 1 進化合成」：
    //     3 綠 → 藍（crit% 跳紫）｜ 3 藍 → 紫（crit% 跳金）｜ 3 紫 → 100% 必出傳說金！
    // -------------------------------------------------------------------------
    if (action === "fuse_vouchers") {
      const rawIds = Array.isArray(body.ids) ? body.ids : [];
      const ids = Array.from(new Set(rawIds.map(Number).filter(Number.isFinite)));
      if (ids.length !== 3) {
        return jsonRes(400, { ok: false, error: "要揀啱啱好 3 張同級未使用兌換券先可以合成呀！" });
      }
      const actor = String(pickCI(body, ["actor"]) || "俊俊").trim().slice(0, 24) || "俊俊";

      const { data: picked, error: pErr } = await sb
        .from("hr_gacha_vouchers")
        .select("*")
        .in("id", ids)
        .is("redeemed_at", null);
      if (pErr) throw pErr;
      if (!picked || picked.length !== 3) {
        return jsonRes(400, { ok: false, error: "有啲券已經用咗或搵唔到，請重新整理再揀 3 張！" });
      }
      const srcRarity = picked[0].rarity;
      if (!["common", "rare", "epic"].includes(srcRarity)) {
        return jsonRes(400, { ok: false, error: "傳說大獎已經係最高級啦，唔使再合成呀 👑" });
      }
      if (picked.some((v) => v.rarity !== srcRarity)) {
        return jsonRes(400, { ok: false, error: "3 張券必須係同一稀有度（例如 3 張綠 / 3 張藍 / 3 張紫）先可以合成！" });
      }

      const preState = await fetchFullState(sb, now, { includePrizes: true });
      const activePrizes = (preState.prizes || []).filter((p) => p.active);
      const byTier = {
        rare: activePrizes.filter((p) => p.rarity === "rare"),
        epic: activePrizes.filter((p) => p.rarity === "epic"),
        legendary: activePrizes.filter((p) => p.rarity === "legendary"),
      };

      const critPct = clampInt(preState.fuseLegendaryPct, 0, 100, 5);
      const isCrit = crypto.randomInt(0, 100) < critPct;
      let targetOrder = [];
      if (srcRarity === "common") {
        targetOrder = isCrit ? ["epic", "rare", "legendary"] : ["rare", "epic", "legendary"];
      } else if (srcRarity === "rare") {
        targetOrder = isCrit ? ["legendary", "epic"] : ["epic", "legendary"];
      } else {
        targetOrder = ["legendary"];
      }

      let targetPool = [];
      for (const t of targetOrder) {
        if (byTier[t] && byTier[t].length > 0) {
          targetPool = byTier[t];
          break;
        }
      }
      if (!targetPool.length) {
        return jsonRes(400, { ok: false, error: "獎池暫時冇對應高一級嘅啟用中獎品，先請思思喺後台啟用！" });
      }

      const chosen = pickWeightedPrize(targetPool);
      const code = makeVoucherCode(preState.brush.todayHk);
      const srcLabel = { common: "普通綠", rare: "稀有藍", epic: "史詩紫" }[srcRarity];
      const critHit = (srcRarity === "common" && chosen.rarity === "epic") || (srcRarity === "rare" && chosen.rarity === "legendary");

      // Mark the 3 source vouchers as consumed by fusion
      const { error: consumeErr } = await sb
        .from("hr_gacha_vouchers")
        .update({
          redeemed_at: now.toISOString(),
          redeemed_by: "♻️ 3合1進化合成",
        })
        .in("id", ids)
        .is("redeemed_at", null);
      if (consumeErr) throw consumeErr;

      const { data: voucher, error: vErr } = await sb
        .from("hr_gacha_vouchers")
        .insert({
          code,
          prize_id: chosen.id,
          title: chosen.title,
          emoji: chosen.emoji || "🌟",
          rarity: chosen.rarity || "rare",
          description: chosen.description || "",
          note: `♻️ 3 張${srcLabel}券進化合成獲得${critHit ? "（⚡ 暴擊跳級！）" : "！"}`,
          drawn_by: actor,
        })
        .select("*")
        .single();
      if (vErr) throw vErr;

      const tierTag = { legendary: "【👑 傳說大獎！】", epic: "【🟣 史詩驚喜！】", rare: "【🔵 稀有驚喜】" }[voucher.rarity] || "";
      await sendGentlePush(
        sb,
        `♻️ ${actor} 3 合 1 合成成功${critHit ? "（⚡ 暴擊跳級！）" : "！"}`,
        `3 張${srcLabel}券進化出${tierTag}${voucher.emoji} ${voucher.title}`,
        "/gacha.html?tab=vouchers",
        "思思"
      );

      const state = await fetchFullState(sb, now);
      const dexMatch = (state.pokedex || []).find((d) => d.unlocked && d.title === voucher.title);
      const isNewPokedexEntry = Boolean(dexMatch && dexMatch.drawCount === 1);
      return jsonRes(200, {
        ok: true,
        fused: true,
        critHit,
        voucher,
        isNewPokedexEntry,
        dexNo: dexMatch?.dexNo || null,
        state,
      });
    }

    // -------------------------------------------------------------------------
    // 4. 扭蛋抽獎（優先檢查思思喺 admin.html 偷塞嘅「必中秘密驚喜蛋」！）
    // -------------------------------------------------------------------------
    if (action === "spin") {
      const actor = String(pickCI(body, ["actor"]) || "俊俊").trim().slice(0, 24) || "俊俊";
      const userNote = String(pickCI(body, ["note"]) || "").trim().slice(0, 140);

      const preState = await fetchFullState(sb, now, { includePrizes: true });
      if (preState.coins < 1) {
        return jsonRes(400, {
          ok: false,
          error: "扭蛋幣未夠 1 粒呀～完成目標或者連續刷牙 5 日就可以儲到新扭蛋！",
        });
      }

      // Check if Luna queued a secret guaranteed egg in Admin!
      const { data: secretEgg } = await sb
        .from("hr_gacha_secret_eggs")
        .select("*")
        .is("consumed_at", null)
        .order("created_at", { ascending: true })
        .limit(1)
        .maybeSingle();

      let chosen = null;
      let combinedNote = userNote;
      let pityTriggered = false;

      if (secretEgg) {
        chosen = {
          id: secretEgg.prize_id || null,
          title: secretEgg.title,
          emoji: secretEgg.emoji || "💝",
          rarity: secretEgg.rarity || "legendary",
          description: secretEgg.description || "",
        };
        if (secretEgg.note) {
          combinedNote = userNote ? `${userNote}｜💌 ${secretEgg.note}` : `💌 ${secretEgg.note}`;
        }
      } else {
        const highPool = (preState.prizes || []).filter(
          (p) => p.active && (p.rarity === "epic" || p.rarity === "legendary")
        );
        if (preState.pity && preState.pity.isGuaranteedNext && highPool.length > 0) {
          chosen = pickWeightedPrize(highPool, preState.rateUp);
          pityTriggered = true;
        } else {
          chosen = pickWeightedPrize(preState.prizes, preState.rateUp);
        }
      }

      if (!chosen) {
        return jsonRes(400, { ok: false, error: "獎池暫時冇啟用中嘅獎品，先聯絡思思喺後台加獎呀！" });
      }

      const code = makeVoucherCode(preState.brush.todayHk);

      const { error: coinErr } = await sb.from("hr_gacha_coin_ledger").insert({
        delta: -1,
        reason: `🥚 扭蛋抽中「${chosen.emoji} ${chosen.title}」`,
        source_type: "spin",
        source_ref: code,
        actor,
      });
      if (coinErr) throw coinErr;

      const { data: voucher, error: vErr } = await sb
        .from("hr_gacha_vouchers")
        .insert({
          code,
          prize_id: chosen.id,
          title: chosen.title,
          emoji: chosen.emoji || "🎁",
          rarity: chosen.rarity || "common",
          description: chosen.description || "",
          note: combinedNote,
          drawn_by: actor,
        })
        .select("*")
        .single();
      if (vErr) throw vErr;

      if (secretEgg) {
        await sb
          .from("hr_gacha_secret_eggs")
          .update({ consumed_at: now.toISOString(), voucher_id: voucher.id })
          .eq("id", secretEgg.id);
      }

      await sendGentlePush(
        sb,
        `🥚 ${actor} 扭蛋抽中${secretEgg ? "你安排嘅驚喜蛋" : "獎勵"}！`,
        `${voucher.emoji} ${voucher.title}${voucher.rarity === "legendary" ? "（👑 傳說大獎！）" : voucher.rarity === "epic" ? "（🟣 史詩驚喜！）" : ""}`,
        "/gacha.html?tab=vouchers",
        "思思"
      );

      const state = await fetchFullState(sb, now);
      const dexMatch = (state.pokedex || []).find((d) => d.unlocked && d.title === voucher.title);
      const isNewPokedexEntry = Boolean(dexMatch && dexMatch.drawCount === 1);
      return jsonRes(200, { ok: true, voucher, isNewPokedexEntry, dexNo: dexMatch?.dexNo || null, pityTriggered, state });
    }

    // -------------------------------------------------------------------------
    // 4B. 十連抽（9 粒扭蛋幣抽 10 次！必計保底，自動優先消耗排隊中嘅秘密驚喜蛋）
    // -------------------------------------------------------------------------
    if (action === "spin_10") {
      const actor = String(pickCI(body, ["actor"]) || "俊俊").trim().slice(0, 24) || "俊俊";
      const userNote = String(pickCI(body, ["note"]) || "").trim().slice(0, 140);

      const preState = await fetchFullState(sb, now, { includePrizes: true });
      if (preState.coins < 9) {
        return jsonRes(400, {
          ok: false,
          error: `十連抽需要 9 粒扭蛋幣（目前得 ${preState.coins} 粒），再儲多 ${9 - preState.coins} 粒就抽得啦！`,
        });
      }

      const activePrizes = (preState.prizes || []).filter((p) => p.active);
      if (activePrizes.length === 0) {
        return jsonRes(400, { ok: false, error: "獎池暫時冇啟用中嘅獎品，先聯絡思思喺後台加獎呀！" });
      }
      const highPool = activePrizes.filter((p) => p.rarity === "epic" || p.rarity === "legendary");

      // Fetch any queued secret eggs (up to 10)
      const { data: queuedSecrets } = await sb
        .from("hr_gacha_secret_eggs")
        .select("*")
        .is("consumed_at", null)
        .order("created_at", { ascending: true })
        .limit(10);
      const secretQueue = [...(queuedSecrets || [])];

      // Track pre-existing titles so we know which ones are brand-new Pokédex discoveries!
      const knownTitles = new Set((preState.vouchers || []).map((v) => v.title));
      let runningPity = preState.pity ? preState.pity.count : 0;

      const batchCode = makeVoucherCode(preState.brush.todayHk);
      const planned = [];

      for (let i = 0; i < 10; i++) {
        const secretEgg = secretQueue.length > 0 ? secretQueue.shift() : null;
        let chosen = null;
        let combinedNote = userNote;
        let pityTriggered = false;

        if (secretEgg) {
          chosen = {
            id: secretEgg.prize_id || null,
            title: secretEgg.title,
            emoji: secretEgg.emoji || "💝",
            rarity: secretEgg.rarity || "legendary",
            description: secretEgg.description || "",
          };
          if (secretEgg.note) {
            combinedNote = userNote ? `${userNote}｜💌 ${secretEgg.note}` : `💌 ${secretEgg.note}`;
          }
        } else if (runningPity >= 9 && highPool.length > 0) {
          chosen = pickWeightedPrize(highPool, preState.rateUp);
          pityTriggered = true;
        } else {
          chosen = pickWeightedPrize(activePrizes, preState.rateUp);
        }

        if (chosen.rarity === "epic" || chosen.rarity === "legendary") runningPity = 0;
        else runningPity += 1;

        const isNewDex = !knownTitles.has(chosen.title);
        knownTitles.add(chosen.title);

        planned.push({
          code: makeVoucherCode(preState.brush.todayHk),
          prize_id: chosen.id,
          title: chosen.title,
          emoji: chosen.emoji || "🎁",
          rarity: chosen.rarity || "common",
          description: chosen.description || "",
          note: combinedNote,
          drawn_by: actor,
          _secretId: secretEgg ? secretEgg.id : null,
          _pityTriggered: pityTriggered,
          _isNewDex: isNewDex,
        });
      }

      const legCnt = planned.filter((x) => x.rarity === "legendary").length;
      const epicCnt = planned.filter((x) => x.rarity === "epic").length;
      const rareCnt = planned.filter((x) => x.rarity === "rare").length;
      const summaryParts = [];
      if (legCnt) summaryParts.push(`👑×${legCnt}`);
      if (epicCnt) summaryParts.push(`🟣×${epicCnt}`);
      if (rareCnt) summaryParts.push(`🔵×${rareCnt}`);
      const summaryStr = summaryParts.length ? summaryParts.join(" ") : "全綠色小確幸";

      const { error: coinErr } = await sb.from("hr_gacha_coin_ledger").insert({
        delta: -9,
        reason: `🎰 十連抽（9 粒抽 10 次：${summaryStr}）`,
        source_type: "spin",
        source_ref: `TEN-${batchCode}`,
        actor,
      });
      if (coinErr) throw coinErr;

      const insertRows = planned.map(({ _secretId, _pityTriggered, _isNewDex, ...row }) => row);
      const { data: insertedVouchers, error: vErr } = await sb
        .from("hr_gacha_vouchers")
        .insert(insertRows)
        .select("*");
      if (vErr) throw vErr;

      // Mark any consumed secret eggs
      for (let i = 0; i < planned.length; i++) {
        if (planned[i]._secretId && insertedVouchers[i]) {
          await sb
            .from("hr_gacha_secret_eggs")
            .update({ consumed_at: now.toISOString(), voucher_id: insertedVouchers[i].id })
            .eq("id", planned[i]._secretId);
        }
      }

      await sendGentlePush(
        sb,
        `🎰 ${actor} 完成十連扭蛋！`,
        `用 9 粒幣抽咗 10 張兌換券（${summaryStr}），快啲去睇戰利品！`,
        "/gacha.html?tab=vouchers",
        "思思"
      );

      const state = await fetchFullState(sb, now);
      const results = (insertedVouchers || []).map((v, i) => ({
        voucher: v,
        isNewPokedexEntry: Boolean(planned[i]?._isNewDex),
        pityTriggered: Boolean(planned[i]?._pityTriggered),
      }));

      return jsonRes(200, { ok: true, multi: true, results, state });
    }

    // -------------------------------------------------------------------------
    // 4C. 每日免費「歐氣簽到」（小吉 50% / 中吉 35% / 大吉 14% / 吉吉吉吉 1%！）
    //     - 大吉即送 +1 粒扭蛋幣
    //     - 吉吉吉吉 (1%) 送「🎁 神秘驚喜盲盒券」，兌換時自動開 90% 紫 / 10% 金！
    //     - 連續簽到滿 7 日自動送 +1 粒扭蛋幣
    // -------------------------------------------------------------------------
    if (action === "daily_fortune") {
      const actor = String(pickCI(body, ["actor"]) || "俊俊").trim().slice(0, 24) || "俊俊";
      const hk = getHkNow(now);
      const { data: fRow } = await sb
        .from("hr_app_settings")
        .select("value")
        .eq("key", "gacha_daily_fortune")
        .maybeSingle();
      const parsed = parseDailyFortune(fRow?.value, hk.dateStr);
      if (parsed.drawnToday) {
        const state = await fetchFullState(sb, now);
        return jsonRes(200, { ok: true, alreadyDrawn: true, entry: parsed.todayEntry, state });
      }

      const roll = crypto.randomInt(0, 1000);
      let tier = "small";
      let label = "🍀 小吉";
      let emoji = "🍀";
      let quote = "";
      let rewardText = "累積 7 日連簽即送 +1 粒扭蛋幣！";
      let bonusCoins = 0;
      let mysteryVoucher = null;

      const smallQuotes = [
        "慢慢嚟唔使急，俊俊今日每做好一件事都已經好叻！",
        "飲啖水伸下懶腰，今日會有件令你開心嘅小事發生 ✨",
        "平淡都係好運氣，思思今日一樣全力為你打氣！",
      ];
      const midQuotes = [
        "今日頭腦特別清醒，做嘢同決策效率 +20%！💼",
        "好運慢慢升溫中～今日做咩都會順順利利！",
        "中吉護體！今日適合食啲鍾意嘅嘢獎勵下自己 🧋",
      ];
      const bigQuotes = [
        "大吉降臨！俊俊今日歐氣爆棚，送你 +1 粒免費扭蛋幣試試手氣！",
        "今日係幸運日！返工、抽蛋定拍拖都特別順心 ✨",
      ];

      if (roll < 10) {
        // 1% 吉吉吉吉！！（隱藏 90% 紫 / 10% 金規則，保留神秘驚喜）
        tier = "super";
        label = "👑 吉吉吉吉";
        emoji = "🌟";
        quote = "超級歐氣大爆發！！送上神秘驚喜盲盒券一張，快去「🎟️ 兌換券包」拆開睇下！";
        rewardText = "🎁 獲得「神秘驚喜盲盒券」×1";
        const mCode = "MYST-" + hk.dateStr.slice(5).replace("-", "") + "-" + crypto.randomBytes(2).toString("hex").toUpperCase();
        const { data: mv, error: mvErr } = await sb
          .from("hr_gacha_vouchers")
          .insert({
            code: mCode,
            prize_id: null,
            title: "🎁 吉吉吉吉・神秘驚喜盲盒券",
            emoji: "🎁",
            rarity: "legendary",
            description: "超級歐氣限定！快去拆開睇下裡面藏住咩神秘驚喜！✨",
            note: "🍀 吉吉吉吉簽到獲得！",
            drawn_by: actor,
          })
          .select("*")
          .single();
        if (mvErr) throw mvErr;
        mysteryVoucher = mv;
        await sendGentlePush(
          sb,
          "👑 奇蹟！俊俊簽到抽中「吉吉吉吉」！！",
          "歐氣大爆發！已自動送出「🎁 神秘驚喜盲盒券」去兌換券包！",
          "/gacha.html?tab=vouchers",
          "思思"
        );
      } else if (roll < 150) {
        // 14% 大吉
        tier = "big";
        label = "🌟 大吉";
        emoji = "🌟";
        quote = bigQuotes[crypto.randomInt(0, bigQuotes.length)];
        bonusCoins += 1;
        rewardText = "🥚 大吉即時獎勵：+1 粒扭蛋幣！";
        await sb.from("hr_gacha_coin_ledger").insert({
          delta: 1,
          reason: `🌟 每日歐氣簽到抽中「大吉」獎勵（${hk.dateStr.slice(5)}）`,
          source_type: "bonus",
          source_ref: `fortune_big_${hk.dateStr}`,
          actor,
        });
      } else if (roll < 500) {
        // 35% 中吉
        tier = "mid";
        label = "💙 中吉";
        emoji = "💙";
        quote = midQuotes[crypto.randomInt(0, midQuotes.length)];
      } else {
        // 50% 小吉
        tier = "small";
        label = "🍀 小吉";
        emoji = "🍀";
        quote = smallQuotes[crypto.randomInt(0, smallQuotes.length)];
      }

      const nextStreak = parsed.streak + 1;
      let streakBonus = false;
      if (nextStreak % 7 === 0) {
        streakBonus = true;
        bonusCoins += 1;
        await sb.from("hr_gacha_coin_ledger").insert({
          delta: 1,
          reason: `🍀 每日歐氣連續簽到滿 ${nextStreak} 日獎勵！`,
          source_type: "bonus",
          source_ref: `fortune_streak_${hk.dateStr}`,
          actor,
        });
        rewardText = bonusCoins > 1
          ? "🎉 大吉＋連簽 7 日雙重獎勵：共 +2 粒扭蛋幣！"
          : `🎉 連續簽到滿 ${nextStreak} 日！自動獎勵 +1 粒扭蛋幣！`;
      }

      const entry = {
        date: hk.dateStr,
        tier,
        label,
        emoji,
        quote,
        rewardText,
        bonusCoins,
        streak: nextStreak,
        streakBonus,
        hasMysteryVoucher: Boolean(mysteryVoucher),
        drawnBy: actor,
      };
      const nextHistory = [entry, ...parsed.history.filter((h) => h.date !== hk.dateStr)].slice(0, 30);
      await sb.from("hr_app_settings").upsert(
        {
          key: "gacha_daily_fortune",
          value: JSON.stringify({ lastDate: hk.dateStr, streak: nextStreak, history: nextHistory }),
          updated_at: now.toISOString(),
        },
        { onConflict: "key" }
      );

      const state = await fetchFullState(sb, now);
      return jsonRes(200, { ok: true, entry, mysteryVoucher, state });
    }

    // -------------------------------------------------------------------------
    // 4D. 拆開「🎁 吉吉吉吉・神秘驚喜盲盒券」：自動抽只有 🟣 史詩 (90%) / 👑 傳說 (10%) 嘅獎池！
    // -------------------------------------------------------------------------
    if (action === "open_mystery_voucher") {
      const id = Number(pickCI(body, ["id", "voucherId", "voucher_id"]));
      if (!Number.isFinite(id)) return jsonRes(400, { ok: false, error: "無效盲盒券編號" });
      const actor = String(pickCI(body, ["actor"]) || "俊俊").trim().slice(0, 24) || "俊俊";

      const { data: mVoucher, error: mErr } = await sb
        .from("hr_gacha_vouchers")
        .select("*")
        .eq("id", id)
        .is("redeemed_at", null)
        .maybeSingle();
      if (mErr) throw mErr;
      if (!mVoucher || !String(mVoucher.code || "").startsWith("MYST-")) {
        return jsonRes(400, { ok: false, error: "呢張神秘盲盒券已經拆開過或者唔存在啦！" });
      }

      const preState = await fetchFullState(sb, now, { includePrizes: true });
      const activePrizes = (preState.prizes || []).filter((p) => p.active);
      const epicPool = activePrizes.filter((p) => p.rarity === "epic");
      const legPool = activePrizes.filter((p) => p.rarity === "legendary");

      // 90% 🟣 史詩 / 10% 👑 傳說（如某一池暫時冇啟用獎品則自動退去另一高階池）
      const hitGold = crypto.randomInt(0, 100) < 10;
      let targetPool = hitGold ? legPool : epicPool;
      if (!targetPool.length) targetPool = hitGold ? epicPool : legPool;
      if (!targetPool.length) {
        return jsonRes(400, { ok: false, error: "獎池暫時冇啟用中嘅史詩／傳說獎品，先請思思喺後台加返！" });
      }

      const chosen = pickWeightedPrize(targetPool);
      const code = makeVoucherCode(preState.brush.todayHk);

      // Mark mystery ticket opened
      const { error: uErr } = await sb
        .from("hr_gacha_vouchers")
        .update({
          redeemed_at: now.toISOString(),
          redeemed_by: "🎁 已拆開神秘盲盒",
        })
        .eq("id", id)
        .is("redeemed_at", null);
      if (uErr) throw uErr;

      const { data: voucher, error: vErr } = await sb
        .from("hr_gacha_vouchers")
        .insert({
          code,
          prize_id: chosen.id,
          title: chosen.title,
          emoji: chosen.emoji || "🎁",
          rarity: chosen.rarity || "epic",
          description: chosen.description || "",
          note: "🎁 吉吉吉吉神秘盲盒開出！",
          drawn_by: actor,
        })
        .select("*")
        .single();
      if (vErr) throw vErr;

      await sendGentlePush(
        sb,
        `🎁 ${actor} 拆開咗吉吉吉吉神秘盲盒！`,
        `開出${voucher.rarity === "legendary" ? "【10% 👑 傳說大獎！】" : "【🟣 史詩驚喜！】"}${voucher.emoji} ${voucher.title}`,
        "/gacha.html?tab=vouchers",
        "思思"
      );

      const state = await fetchFullState(sb, now);
      const dexMatch = (state.pokedex || []).find((d) => d.unlocked && d.title === voucher.title);
      const isNewPokedexEntry = Boolean(dexMatch && dexMatch.drawCount === 1);
      return jsonRes(200, {
        ok: true,
        voucher,
        isNewPokedexEntry,
        dexNo: dexMatch?.dexNo || null,
        state,
      });
    }

    // -------------------------------------------------------------------------
    // 5. 兌換／復原電子兌換券（獨立記錄每一張券當次選用嘅印章樣式 stamp_style！）
    // -------------------------------------------------------------------------
    if (action === "redeem_voucher" || action === "unredeem_voucher") {
      const id = Number(pickCI(body, ["id", "voucherId", "voucher_id"]));
      if (!Number.isFinite(id)) return jsonRes(400, { ok: false, error: "無效兌換券編號" });
      const actor = String(pickCI(body, ["actor"]) || "俊俊").trim().slice(0, 24) || "俊俊";
      const rawStyle = String(pickCI(body, ["stampStyle", "stamp_style"]) || "round").trim().toLowerCase();
      const stampStyle = ["round", "rect", "lion"].includes(rawStyle) ? rawStyle : "round";
      const redeemNote = String(pickCI(body, ["redeemNote", "redeem_note"]) || "").trim().slice(0, 120);

      const isRedeem = action === "redeem_voucher";
      const patch = {
        redeemed_at: isRedeem ? now.toISOString() : null,
        redeemed_by: isRedeem ? actor : null,
        stamp_style: isRedeem ? stampStyle : null,
      };
      if (isRedeem && redeemNote) {
        const { data: existingV } = await sb.from("hr_gacha_vouchers").select("note").eq("id", id).maybeSingle();
        const prevNote = String(existingV?.note || "").trim();
        patch.note = prevNote ? `${prevNote}｜💌 兌換要求：${redeemNote}` : `💌 兌換要求：${redeemNote}`;
      }
      let { data: voucher, error } = await sb
        .from("hr_gacha_vouchers")
        .update(patch)
        .eq("id", id)
        .select("*")
        .single();
      // Graceful fallback if stamp_style column hasn't been migrated yet
      if (error && String(error.message || "").includes("stamp_style")) {
        delete patch.stamp_style;
        ({ data: voucher, error } = await sb
          .from("hr_gacha_vouchers")
          .update(patch)
          .eq("id", id)
          .select("*")
          .single());
      }
      if (error) throw error;

      if (isRedeem && voucher) {
        await sendGentlePush(
          sb,
          `🎟️ ${actor} 使用咗兌換券！`,
          `「${voucher.emoji} ${voucher.title}」(${voucher.code})${redeemNote ? `｜💌 ${redeemNote}` : ""} — 思思準備出動啦！`,
          "/gacha.html?tab=vouchers",
          "思思"
        );
      }

      const state = await fetchFullState(sb, now);
      return jsonRes(200, {
        ok: true,
        voucher,
        message: isRedeem ? `🎟️ 已蓋章兌換「${voucher.title}」！` : "已復原為未使用狀態",
        state,
      });
    }

    return jsonRes(400, { ok: false, error: `未知操作：${action || "(空)"}` });
  } catch (err) {
    console.error("gacha-api error:", err);
    const msg = err && err.message ? err.message : "伺服器發生錯誤";
    if (String((body && body.format) || qs.format || "").toLowerCase() === "text") {
      return textRes(500, `⚠️ 刷牙打卡暫時失敗：${msg}`);
    }
    return jsonRes(500, { ok: false, error: msg });
  }
};

exports._internals = {
  getHkNow,
  addDays,
  diffDays,
  normalizePerson,
  resolveBrushTarget,
  computeBrushStats,
  pickWeightedPrize,
  fetchFullState,
  sendGentlePush,
  DEFAULT_BRUSH_TIERS,
  normalizeBrushTiers,
  getBrushTierForPct,
};
