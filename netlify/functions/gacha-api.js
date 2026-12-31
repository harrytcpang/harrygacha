// 俊俊 & 思思 獎勵扭蛋機（思思出獎 → 俊俊抽獎）＋ 雙人刷牙仔（月曆／保護盾／5 日全勤自動獎扭蛋）API
// 支援網頁跨機同步 + iPhone 捷徑 (Shortcuts) 一鍵刷牙打卡（format=text 回傳可直接顯示通知）
// 註：獎池管理、思思送幣與俊俊保護盾由需密碼嘅 gacha-admin.js (admin.html) 專屬管理！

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

function nextMonthStart(monthPrefix) {
  const [y, m] = String(monthPrefix).split("-").map(Number);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return `${ny}-${String(nm).padStart(2, "0")}-01`;
}

function isValidDateStr(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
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

function pickWeightedPrize(prizes) {
  const active = (prizes || []).filter((p) => p.active);
  if (active.length === 0) return null;
  const effWeight = (p) => Math.max(1, Number(p.weight) || 1);
  const totalWeight = active.reduce((sum, p) => sum + effWeight(p), 0);
  let roll = crypto.randomInt(0, totalWeight);
  for (const p of active) {
    roll -= effWeight(p);
    if (roll < 0) return p;
  }
  return active[active.length - 1];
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

function parseQuestMeta(raw) {
  const def = { stamps: 0, rewardMode: "choice", totalApproved: 0 };
  if (!raw) return def;
  try {
    const o = JSON.parse(raw);
    return {
      stamps: Math.max(0, Math.min(99, Math.round(Number(o.stamps) || 0))),
      rewardMode: ["choice", "egg", "scratch"].includes(o.rewardMode) ? o.rewardMode : "choice",
      totalApproved: Math.max(0, Math.round(Number(o.totalApproved) || 0)),
    };
  } catch (_) {
    return def;
  }
}

function parseScratchBalance(raw) {
  const def = { cards: 0, buffs: [], pityBonus: 0 };
  if (!raw) return def;
  try {
    const o = JSON.parse(raw);
    return {
      cards: Math.max(0, Math.min(999, Math.round(Number(o.cards) || 0))),
      buffs: Array.isArray(o.buffs) ? o.buffs.filter((x) => typeof x === "string").slice(0, 20) : [],
      pityBonus: Math.max(0, Math.min(9, Math.round(Number(o.pityBonus) || 0))),
    };
  } catch (_) {
    return def;
  }
}

function parseGymState(raw) {
  const def = {
    round: 1,
    prizeTitle: "🥩 雙人慶功燒肉大餐",
    totalTarget: 10,
    mode: "split",
    claimedRound: 0,
    hall: [],
  };
  if (!raw) return def;
  try {
    const o = JSON.parse(raw);
    const totalRaw = Math.max(4, Math.min(30, Math.round(Number(o.totalTarget) || 10)));
    const totalTarget = totalRaw % 2 === 0 ? totalRaw : totalRaw + 1;
    return {
      round: Math.max(1, Math.round(Number(o.round) || 1)),
      prizeTitle: String(o.prizeTitle || def.prizeTitle).trim().slice(0, 80) || def.prizeTitle,
      totalTarget,
      mode: o.mode === "carry" ? "carry" : "split",
      claimedRound: Math.max(0, Math.round(Number(o.claimedRound) || 0)),
      hall: Array.isArray(o.hall) ? o.hall.slice(0, 30) : [],
    };
  } catch (_) {
    return def;
  }
}

const DEFAULT_SECRET_NOTES = [
  "俊俊今日都好努力呀，思思永遠覺得你係滿分男朋友 💛",
  "返工畫圖計數辛苦晒！見到你咁拼命，思思好為你驕傲 ✨",
  "無論今日順唔順利，返到嚟都有思思做你嘅專屬充電站 🔋",
  "偷偷話你知：俊俊做完 Gym 嘅時候特別靚仔 💪😜",
  "記得飲啖水伸下懶腰呀，唔好成日對住個芒唔郁 💧",
  "就算刮中紙條都唔算蝕㗎——因為呢張係思思親筆認證「最錫俊俊」證書 💌",
  "今日准你喺思思面前撒嬌 5 分鐘，唔准客氣！🦁",
  "唔使乜都自己硬撐，攰嗰陣隨時搵思思傾偈同攬攬 🫂",
  "俊俊係世界上最可靠嘅大獅子，思思有你喺身邊好安心 🌸",
  "特別彩蛋：見到呢句記得即刻同思思講「我愛你」，會有神秘微笑回饋 😊",
];

const DEFAULT_STAMP_CHALLENGES = [
  "望住思思深情對望 3 秒，再講一聲「多謝思思最錫我」😜",
  "用撒嬌語氣讚思思 2 個優點先俾蓋章 💛",
  "即刻送俾思思一個 10 秒充電大抱抱 🫂",
  "擺一個最自信嘅 Gym 肌肉 Pose 俾思思認證 💪",
];

function parseSecretNotes(raw) {
  const def = { lastIdx: -1, notes: [...DEFAULT_SECRET_NOTES] };
  if (!raw) return def;
  try {
    const o = JSON.parse(raw);
    const notes = Array.isArray(o.notes)
      ? o.notes.map((x) => String(x || "").trim().slice(0, 140)).filter(Boolean).slice(0, 60)
      : [...DEFAULT_SECRET_NOTES];
    return {
      lastIdx: Number.isFinite(Number(o.lastIdx)) ? Math.round(Number(o.lastIdx)) : -1,
      notes,
    };
  } catch (_) {
    return def;
  }
}

function pickSecretNote(notesObj) {
  const list = Array.isArray(notesObj?.notes) && notesObj.notes.length ? notesObj.notes : DEFAULT_SECRET_NOTES;
  const lastIdx = Number.isFinite(Number(notesObj?.lastIdx)) ? Number(notesObj.lastIdx) : -1;
  if (list.length === 1) {
    return { text: list[0], nextState: { lastIdx: 0, notes: [...list] } };
  }
  const candidates = list.map((text, idx) => ({ text, idx })).filter((x) => x.idx !== lastIdx);
  const chosen = candidates[crypto.randomInt(0, candidates.length)];
  return {
    text: chosen.text,
    nextState: { lastIdx: chosen.idx, notes: [...list] },
  };
}

function parseFestivalTheme(raw) {
  const def = { active: false, label: "🎂 生日限定", theme: "rose" };
  if (!raw) return def;
  try {
    const o = JSON.parse(raw);
    const theme = ["rose", "gold", "ice", "xmas"].includes(o.theme) ? o.theme : "rose";
    const label = String(o.label || def.label).trim().slice(0, 24) || def.label;
    return { active: Boolean(o.active), label, theme };
  } catch (_) {
    return def;
  }
}

function parseStampGate(raw) {
  const def = { active: true, rate: 50, challenges: [...DEFAULT_STAMP_CHALLENGES] };
  if (!raw) return def;
  try {
    const o = JSON.parse(raw);
    const rate = Math.max(0, Math.min(100, Math.round(Number(o.rate ?? 50) || 0)));
    const challenges = Array.isArray(o.challenges)
      ? o.challenges.map((x) => String(x || "").trim().slice(0, 120)).filter(Boolean).slice(0, 40)
      : [...DEFAULT_STAMP_CHALLENGES];
    return { active: Boolean(o.active), rate, challenges };
  } catch (_) {
    return def;
  }
}

function parseCoupleMood(raw) {
  const def = {
    harry: { mood: "✨ 能量滿滿", updatedAt: "" },
    luna: { mood: "🥺 掛住俊俊", updatedAt: "" },
    hugCount: 0,
    lastHugBy: "",
    lastHugAt: "",
  };
  if (!raw) return def;
  try {
    const o = JSON.parse(raw);
    return {
      harry: {
        mood: String(o.harry?.mood || def.harry.mood).trim().slice(0, 32) || def.harry.mood,
        updatedAt: String(o.harry?.updatedAt || ""),
      },
      luna: {
        mood: String(o.luna?.mood || def.luna.mood).trim().slice(0, 32) || def.luna.mood,
        updatedAt: String(o.luna?.updatedAt || ""),
      },
      hugCount: Math.max(0, Math.round(Number(o.hugCount) || 0)),
      lastHugBy: String(o.lastHugBy || "").slice(0, 20),
      lastHugAt: String(o.lastHugAt || ""),
    };
  } catch (_) {
    return def;
  }
}

function parseRigNext(raw) {
  const def = { gachaPrizeId: null, scratchPoolId: null };
  if (!raw) return def;
  try {
    const o = JSON.parse(raw);
    const gp = Number(o.gachaPrizeId);
    const sp = Number(o.scratchPoolId);
    return {
      gachaPrizeId: Number.isFinite(gp) && gp > 0 ? Math.round(gp) : null,
      scratchPoolId: Number.isFinite(sp) && sp > 0 ? Math.round(sp) : null,
    };
  } catch (_) {
    return def;
  }
}

async function upsertSetting(sb, key, obj) {
  const { error } = await sb.from("hr_app_settings").upsert(
    {
      key,
      value: JSON.stringify(obj),
      updated_at: new Date().toISOString(),
    },
    { onConflict: "key" }
  );
  if (error) throw error;
}

function makeVoucherCode(hkDateStr, prefix = "HR") {
  const mmdd = hkDateStr.slice(5, 7) + hkDateStr.slice(8, 10);
  const rand = crypto.randomBytes(2).toString("hex").toUpperCase();
  return `${prefix}-${mmdd}-${rand}`;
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

async function fetchFullState(sb, now = new Date(), { includePrizes = false, includeScratchPool = false, includeAdmin = false } = {}) {
  const hk = getHkNow(now);
  const sinceBrush = addDays(hk.dateStr, -180);

  const queries = [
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
      .in("key", [
        "brush_bonus_shields",
        "gacha_daily_fortune",
        "gacha_quest_meta",
        "gacha_scratch_balance",
        "gacha_gym_state",
        "gacha_secret_notes",
        "gacha_festival_theme",
        "gacha_stamp_gate",
        "gacha_couple_mood",
        "gacha_rig_next",
      ]),
    sb
      .from("hr_gacha_quests")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(40),
    sb
      .from("hr_gacha_scratch_logs")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(25),
    sb
      .from("hr_gym_logs")
      .select("*")
      .gte("gym_date", sinceBrush)
      .order("gym_date", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(300),
    sb
      .from("hr_gacha_wishes")
      .select("*")
      .order("done", { ascending: true })
      .order("created_at", { ascending: false })
      .limit(100),
  ];
  if (includeScratchPool) {
    queries.push(
      sb
        .from("hr_gacha_scratch_pool")
        .select("*")
        .order("active", { ascending: false })
        .order("id", { ascending: true })
    );
  }

  const results = await Promise.all(queries);
  const [prizesRes, ledgerRes, vouchersRes, brushRes, settingsRes, questsRes, scratchLogsRes, gymLogsRes, wishesRes, scratchPoolRes] = results;

  if (prizesRes.error) throw prizesRes.error;
  if (ledgerRes.error) throw ledgerRes.error;
  if (vouchersRes.error) throw vouchersRes.error;
  if (brushRes.error) throw brushRes.error;
  if (settingsRes.error) throw settingsRes.error;
  if (questsRes.error) throw questsRes.error;
  if (scratchLogsRes.error) throw scratchLogsRes.error;
  if (gymLogsRes.error) throw gymLogsRes.error;
  if (wishesRes.error && !String(wishesRes.error.message || "").includes("hr_gacha_wishes")) throw wishesRes.error;
  if (includeScratchPool && scratchPoolRes?.error) throw scratchPoolRes.error;

  const settingsMap = {};
  for (const row of (!settingsRes.error && settingsRes.data) || []) settingsMap[row.key] = row.value;
  const questMeta = parseQuestMeta(settingsMap.gacha_quest_meta);
  const scratchBal = parseScratchBalance(settingsMap.gacha_scratch_balance);
  const gymCfg = parseGymState(settingsMap.gacha_gym_state);
  const secretNotesCfg = parseSecretNotes(settingsMap.gacha_secret_notes);
  const festivalCfg = parseFestivalTheme(settingsMap.gacha_festival_theme);
  const stampGateCfg = parseStampGate(settingsMap.gacha_stamp_gate);
  const moodCfg = parseCoupleMood(settingsMap.gacha_couple_mood);
  const rigNextCfg = parseRigNext(settingsMap.gacha_rig_next);
  const timerSec = 120;
  const fuseLegendaryPct = 5;
  const brushTiers = DEFAULT_BRUSH_TIERS;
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

  const dailyFortune = parseDailyFortune(settingsMap.gacha_daily_fortune, hk.dateStr);

  // ℹ️ 不劇透機率表：只按啟用中獎品嘅權重計算各稀有度百分比
  const effW = (p) => Math.max(1, Number(p.weight) || 1);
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

  // Mythical / Secret entries (exclude GYM-, SCR- and WSH- non-gacha vouchers so Pokédex stays pure!)
  const isNonGachaVoucher = (v) => {
    const c = String(v.code || "");
    return c.startsWith("GYM-") || c.startsWith("SCR-") || c.startsWith("WSH-");
  };
  const secretMap = new Map();
  for (const v of vouchers) {
    if (matchedVoucherIds.has(v.id) || isNonGachaVoucher(v)) continue;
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

  // 🎯 10 抽保底進度：計算距離上次抽中「🟣 史詩 / 👑 傳說」已連續抽咗幾多次（不計 3 合 1 合成及非扭蛋券），再計埋刮刮卡保底加速 Buff！
  const PITY_TARGET = 10;
  let rawPityCount = 0;
  for (const v of vouchers) {
    if (String(v.note || "").startsWith("♻️ 3 張") || isNonGachaVoucher(v)) continue;
    if (v.rarity === "epic" || v.rarity === "legendary") break;
    rawPityCount += 1;
    if (rawPityCount >= PITY_TARGET - 1) break;
  }
  const pityCount = Math.min(PITY_TARGET - 1, rawPityCount + (scratchBal.pityBonus || 0));
  const pity = {
    count: pityCount,
    target: PITY_TARGET,
    remaining: Math.max(1, PITY_TARGET - pityCount),
    isGuaranteedNext: pityCount >= PITY_TARGET - 1,
    pityBonus: scratchBal.pityBonus || 0,
  };

  // 🏅 抽卡戰績統計
  const statVouchers = vouchers;
  const spinOnlyVouchers = statVouchers.filter(
    (v) => !String(v.note || "").startsWith("♻️ 3 張") && !isNonGachaVoucher(v)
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

  // Build Quests, Scratch & Dual Gym state slices
  const nowMs = now.getTime();
  const questItems = ((!questsRes.error && questsRes.data) || []).map((q) => {
    const expired = q.status === "open" && q.expires_at && Date.parse(q.expires_at) <= nowMs;
    return { ...q, status: expired ? "expired" : q.status };
  });

  const scratchLogs = (!scratchLogsRes.error && scratchLogsRes.data) || [];
  const unrevealedScratch = scratchLogs.find((l) => !l.revealed_at) || null;

  const allGymLogs = (!gymLogsRes.error && gymLogsRes.data) || [];
  const roundGymLogs = allGymLogs.filter((l) => Number(l.round_no) === gymCfg.round);
  const gymHarryCount = roundGymLogs.filter((l) => l.person === "俊俊").length;
  const gymLunaCount = roundGymLogs.filter((l) => l.person === "思思").length;
  const gymHalf = Math.max(1, Math.floor(gymCfg.totalTarget / 2));
  const gymTotalDone = gymHarryCount + gymLunaCount;
  const gymUnlocked = gymCfg.mode === "split"
    ? (gymHarryCount >= gymHalf && gymLunaCount >= gymHalf)
    : (gymTotalDone >= gymCfg.totalTarget);

  const gymClaimedThisRound = gymCfg.claimedRound >= gymCfg.round;
  const gymPrizeHidden = !includeAdmin && !gymClaimedThisRound;
  const rawWishes = (!wishesRes.error && wishesRes.data) || [];
  const publicWishes = rawWishes.map((w) => ({
    id: w.id,
    text: w.text,
    done: Boolean(w.done),
    created_at: w.created_at,
  }));

  const out = {
    ok: true,
    coins,
    unusedVoucherCount,
    activePrizeCount,
    fuseLegendaryPct,
    festival: festivalCfg,
    stampGate: stampGateCfg,
    mood: moodCfg,
    wishes: includeAdmin ? rawWishes : publicWishes,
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
    quests: {
      stamps: questMeta.stamps,
      rewardMode: questMeta.rewardMode,
      totalApproved: questMeta.totalApproved,
      items: questItems,
    },
    scratch: {
      cards: scratchBal.cards,
      buffs: scratchBal.buffs,
      pityBonus: scratchBal.pityBonus,
      unrevealed: unrevealedScratch,
      history: scratchLogs.filter((l) => Boolean(l.revealed_at)).slice(0, 12),
    },
    gym: {
      round: gymCfg.round,
      prizeTitle: gymPrizeHidden ? "🎁 神秘大獎" : gymCfg.prizeTitle,
      prizeHidden: gymPrizeHidden,
      totalTarget: gymCfg.totalTarget,
      mode: gymCfg.mode,
      claimedRound: gymCfg.claimedRound,
      claimedThisRound: gymClaimedThisRound,
      hall: gymCfg.hall,
      harryCount: gymHarryCount,
      lunaCount: gymLunaCount,
      totalDone: gymTotalDone,
      unlocked: gymUnlocked,
      logs: allGymLogs,
    },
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
  if (includeScratchPool) out.scratchPool = (!scratchPoolRes?.error && scratchPoolRes?.data) || [];
  if (includeAdmin) {
    out.secretNotes = secretNotesCfg;
    out.rigNext = rigNextCfg;
  }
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
            .lt("brush_date", nextMonthStart(monthPrefix)),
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
      if (picked.some((v) => String(v.code || "").startsWith("GYM-") || String(v.code || "").startsWith("SCR-") || String(v.code || "").startsWith("WSH-"))) {
        return jsonRes(400, { ok: false, error: "雙人做 Gym 大獎、刮刮卡專屬券同心願贈券受保護，唔可以攞去 3 合 1 合成呀 💞" });
      }
      if (picked.some((v) => String(v.fest_tag || "").trim() !== "")) {
        return jsonRes(400, { ok: false, error: "節日限定特別收藏券受保護，唔可以攞去 3 合 1 合成呀 ✨" });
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

      // Mark the 3 source vouchers as consumed by fusion (atomic guard: must update all 3 rows!)
      const { data: consumedRows, error: consumeErr } = await sb
        .from("hr_gacha_vouchers")
        .update({
          redeemed_at: now.toISOString(),
          redeemed_by: "♻️ 3合1進化合成",
        })
        .in("id", ids)
        .is("redeemed_at", null)
        .select("id");
      if (consumeErr) throw consumeErr;
      if (!consumedRows || consumedRows.length !== 3) {
        return jsonRes(409, { ok: false, error: "有券剛剛已經被使用或合成咗，請重新整理再試！" });
      }

      const festStamp = preState.festival && preState.festival.active
        ? { fest_tag: preState.festival.label, fest_theme: preState.festival.theme }
        : { fest_tag: "", fest_theme: "" };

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
          ...festStamp,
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
    // 4. 扭蛋抽獎（單抽，含 10 抽保底）
    // -------------------------------------------------------------------------
    if (action === "spin") {
      const actor = String(pickCI(body, ["actor"]) || "俊俊").trim().slice(0, 24) || "俊俊";
      const userNote = String(pickCI(body, ["note"]) || "").trim().slice(0, 140);

      const preState = await fetchFullState(sb, now, { includePrizes: true, includeAdmin: true });
      if (preState.coins < 1) {
        return jsonRes(400, {
          ok: false,
          error: "扭蛋幣未夠 1 粒呀～完成目標或者連續刷牙 5 日就可以儲到新扭蛋！",
        });
      }

      const highPool = (preState.prizes || []).filter(
        (p) => p.active && (p.rarity === "epic" || p.rarity === "legendary")
      );
      const rarePlusPool = (preState.prizes || []).filter(
        (p) => p.active && p.rarity !== "common"
      );
      const curScratchBal = {
        cards: preState.scratch?.cards || 0,
        buffs: [...(preState.scratch?.buffs || [])],
        pityBonus: preState.scratch?.pityBonus || 0,
      };
      const curRig = { ...(preState.rigNext || { gachaPrizeId: null, scratchPoolId: null }) };
      let chosen = null;
      let pityTriggered = false;
      let buffTriggered = false;
      let balChanged = false;
      let rigChanged = false;

      if (curRig.gachaPrizeId) {
        const riggedMatch = (preState.prizes || []).find((p) => p.active && Number(p.id) === Number(curRig.gachaPrizeId));
        curRig.gachaPrizeId = null;
        rigChanged = true;
        if (riggedMatch) chosen = riggedMatch;
      }

      if (!chosen) {
        if (preState.pity && preState.pity.isGuaranteedNext && highPool.length > 0) {
          chosen = pickWeightedPrize(highPool);
          pityTriggered = true;
        } else if (curScratchBal.buffs.includes("rare_plus") && rarePlusPool.length > 0) {
          const bIdx = curScratchBal.buffs.indexOf("rare_plus");
          curScratchBal.buffs.splice(bIdx, 1);
          balChanged = true;
          buffTriggered = true;
          chosen = pickWeightedPrize(rarePlusPool);
        } else {
          chosen = pickWeightedPrize(preState.prizes);
        }
      }

      if (!chosen) {
        return jsonRes(400, { ok: false, error: "獎池暫時冇啟用中嘅獎品，先聯絡思思喺後台加獎呀！" });
      }
      if ((chosen.rarity === "epic" || chosen.rarity === "legendary") && curScratchBal.pityBonus > 0) {
        curScratchBal.pityBonus = 0;
        balChanged = true;
      }

      const code = makeVoucherCode(preState.brush.todayHk);
      const finalNote = buffTriggered
        ? (userNote ? `${userNote}｜⚡ 觸發刮刮卡升級 Buff！` : "⚡ 觸發刮刮卡升級 Buff！")
        : userNote;
      const festStamp = preState.festival && preState.festival.active
        ? { fest_tag: preState.festival.label, fest_theme: preState.festival.theme }
        : { fest_tag: "", fest_theme: "" };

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
          note: finalNote,
          drawn_by: actor,
          ...festStamp,
        })
        .select("*")
        .single();
      if (vErr) throw vErr;

      // Commit buff & rig clear ONLY AFTER coin deduction & voucher insert succeed, re-reading rig to avoid clobbering scratchPoolId!
      if (balChanged) {
        await upsertSetting(sb, "gacha_scratch_balance", curScratchBal);
      }
      if (rigChanged) {
        const { data: freshRigRow } = await sb.from("hr_app_settings").select("value").eq("key", "gacha_rig_next").maybeSingle();
        const freshRig = parseRigNext(freshRigRow?.value);
        freshRig.gachaPrizeId = null;
        await upsertSetting(sb, "gacha_rig_next", freshRig);
      }

      await sendGentlePush(
        sb,
        `🥚 ${actor} 扭蛋抽中獎勵！`,
        `${voucher.emoji} ${voucher.title}${voucher.rarity === "legendary" ? "（👑 傳說大獎！）" : voucher.rarity === "epic" ? "（🟣 史詩驚喜！）" : ""}`,
        "/gacha.html?tab=vouchers",
        "思思"
      );

      const state = await fetchFullState(sb, now);
      const dexMatch = (state.pokedex || []).find((d) => d.unlocked && d.title === voucher.title);
      const isNewPokedexEntry = Boolean(dexMatch && dexMatch.drawCount === 1);
      return jsonRes(200, { ok: true, voucher, isNewPokedexEntry, dexNo: dexMatch?.dexNo || null, pityTriggered, buffTriggered, state });
    }

    // -------------------------------------------------------------------------
    // 4B. 十連抽（9 粒扭蛋幣抽 10 次！必計保底）
    // -------------------------------------------------------------------------
    if (action === "spin_10") {
      const actor = String(pickCI(body, ["actor"]) || "俊俊").trim().slice(0, 24) || "俊俊";
      const userNote = String(pickCI(body, ["note"]) || "").trim().slice(0, 140);

      const preState = await fetchFullState(sb, now, { includePrizes: true, includeAdmin: true });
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
      const rarePlusPool = activePrizes.filter((p) => p.rarity !== "common");
      const curScratchBal = {
        cards: preState.scratch?.cards || 0,
        buffs: [...(preState.scratch?.buffs || [])],
        pityBonus: preState.scratch?.pityBonus || 0,
      };
      const curRig = { ...(preState.rigNext || { gachaPrizeId: null, scratchPoolId: null }) };
      let balChanged = false;
      let rigChanged = false;

      // Track pre-existing titles so we know which ones are brand-new Pokédex discoveries!
      const knownTitles = new Set((preState.vouchers || []).map((v) => v.title));
      let runningPity = preState.pity ? preState.pity.count : 0;
      const festStamp = preState.festival && preState.festival.active
        ? { fest_tag: preState.festival.label, fest_theme: preState.festival.theme }
        : { fest_tag: "", fest_theme: "" };

      const batchCode = makeVoucherCode(preState.brush.todayHk);
      const planned = [];

      for (let i = 0; i < 10; i++) {
        let chosen = null;
        let pityTriggered = false;
        let buffTriggered = false;

        if (i === 0 && curRig.gachaPrizeId) {
          const riggedMatch = activePrizes.find((p) => Number(p.id) === Number(curRig.gachaPrizeId));
          curRig.gachaPrizeId = null;
          rigChanged = true;
          if (riggedMatch) chosen = riggedMatch;
        }

        if (!chosen) {
          if (runningPity >= 9 && highPool.length > 0) {
            chosen = pickWeightedPrize(highPool);
            pityTriggered = true;
          } else if (curScratchBal.buffs.includes("rare_plus") && rarePlusPool.length > 0) {
            const bIdx = curScratchBal.buffs.indexOf("rare_plus");
            curScratchBal.buffs.splice(bIdx, 1);
            balChanged = true;
            buffTriggered = true;
            chosen = pickWeightedPrize(rarePlusPool);
          } else {
            chosen = pickWeightedPrize(activePrizes);
          }
        }

        if (chosen.rarity === "epic" || chosen.rarity === "legendary") {
          runningPity = 0;
          if (curScratchBal.pityBonus > 0) {
            curScratchBal.pityBonus = 0;
            balChanged = true;
          }
        } else {
          runningPity += 1;
        }

        const isNewDex = !knownTitles.has(chosen.title);
        knownTitles.add(chosen.title);

        planned.push({
          code: makeVoucherCode(preState.brush.todayHk),
          prize_id: chosen.id,
          title: chosen.title,
          emoji: chosen.emoji || "🎁",
          rarity: chosen.rarity || "common",
          description: chosen.description || "",
          note: buffTriggered
            ? (userNote ? `${userNote}｜⚡ 觸發刮刮卡升級 Buff！` : "⚡ 觸發刮刮卡升級 Buff！")
            : userNote,
          drawn_by: actor,
          ...festStamp,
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

      const insertRows = planned.map(({ _pityTriggered, _isNewDex, ...row }) => row);
      const { data: insertedVouchers, error: vErr } = await sb
        .from("hr_gacha_vouchers")
        .insert(insertRows)
        .select("*");
      if (vErr) throw vErr;

      if (balChanged) {
        await upsertSetting(sb, "gacha_scratch_balance", curScratchBal);
      }
      if (rigChanged) {
        const { data: freshRigRow } = await sb.from("hr_app_settings").select("value").eq("key", "gacha_rig_next").maybeSingle();
        const freshRig = parseRigNext(freshRigRow?.value);
        freshRig.gachaPrizeId = null;
        await upsertSetting(sb, "gacha_rig_next", freshRig);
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
    // 4C. 每日免費「歐氣簽到」（小吉 50% / 中吉 35% / 大吉 15%）
    //     - 大吉即送 +1 粒扭蛋幣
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

      if (roll < 150) {
        // 15% 大吉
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
      return jsonRes(200, { ok: true, entry, state });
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
      const { data: existingV, error: exErr } = await sb
        .from("hr_gacha_vouchers")
        .select("id, note, redeemed_at, redeemed_by")
        .eq("id", id)
        .maybeSingle();
      if (exErr) throw exErr;
      if (!existingV) return jsonRes(404, { ok: false, error: "搵唔到呢張兌換券" });
      if (!isRedeem && existingV.redeemed_by === "♻️ 3合1進化合成") {
        return jsonRes(400, { ok: false, error: "已用於 3 合 1 進化合成嘅券唔可以復原呀！" });
      }
      if (isRedeem && existingV.redeemed_at) {
        const state = await fetchFullState(sb, now);
        return jsonRes(200, { ok: true, voucher: existingV, message: "呢張兌換券已經蓋過章啦 ✓", state });
      }
      const patch = {
        redeemed_at: isRedeem ? now.toISOString() : null,
        redeemed_by: isRedeem ? actor : null,
        stamp_style: isRedeem ? stampStyle : null,
      };
      if (isRedeem && redeemNote) {
        const prevNote = String(existingV.note || "").trim();
        patch.note = prevNote ? `${prevNote}｜💌 兌換要求：${redeemNote}` : `💌 兌換要求：${redeemNote}`;
      }
      let qUpd = sb.from("hr_gacha_vouchers").update(patch).eq("id", id);
      if (isRedeem) qUpd = qUpd.is("redeemed_at", null);
      let { data: voucher, error } = await qUpd.select("*").maybeSingle();
      // Graceful fallback if stamp_style column hasn't been migrated yet
      if (error && String(error.message || "").includes("stamp_style")) {
        delete patch.stamp_style;
        let qUpd2 = sb.from("hr_gacha_vouchers").update(patch).eq("id", id);
        if (isRedeem) qUpd2 = qUpd2.is("redeemed_at", null);
        ({ data: voucher, error } = await qUpd2.select("*").maybeSingle());
      }
      if (error) throw error;
      if (isRedeem && !voucher) {
        return jsonRes(409, { ok: false, error: "呢張券剛剛已經兌換咗啦，請重新整理！" });
      }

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

    // -------------------------------------------------------------------------
    // 6. 思思特別懸賞：俊俊交功課 & 集滿 3 印領取獎勵（🥚 扭蛋 或 🃏 刮刮卡）
    // -------------------------------------------------------------------------
    if (action === "submit_quest") {
      const id = Number(pickCI(body, ["id", "questId"]));
      if (!Number.isFinite(id)) return jsonRes(400, { ok: false, error: "無效懸賞編號" });
      const actor = String(pickCI(body, ["actor"]) || "俊俊").trim().slice(0, 24) || "俊俊";
      const note = String(pickCI(body, ["note", "submissionNote"]) || "").trim().slice(0, 220);

      const { data: q, error: qErr } = await sb.from("hr_gacha_quests").select("*").eq("id", id).maybeSingle();
      if (qErr) throw qErr;
      if (!q) return jsonRes(404, { ok: false, error: "搵唔到呢個特別懸賞" });
      if (!["open", "rejected"].includes(q.status)) {
        return jsonRes(400, { ok: false, error: "呢個懸賞目前唔係待完成狀態呀！" });
      }
      if (q.expires_at && Date.parse(q.expires_at) <= now.getTime()) {
        await sb.from("hr_gacha_quests").update({ status: "expired" }).eq("id", id);
        return jsonRes(400, { ok: false, error: "呢個限時懸賞已經過咗截止時間啦 ⏳" });
      }

      const { error: uErr } = await sb
        .from("hr_gacha_quests")
        .update({
          status: "submitted",
          submission_note: note || "已完成任務，請思思驗收！",
          submitted_at: now.toISOString(),
        })
        .eq("id", id);
      if (uErr) throw uErr;

      await sendGentlePush(
        sb,
        `🎯 ${actor} 交咗特別懸賞功課！`,
        `「${q.emoji} ${q.title}」— ${note || "快去思思後台驗收啦！"}`,
        "/admin.html",
        "思思"
      );

      const state = await fetchFullState(sb, now);
      return jsonRes(200, { ok: true, message: "📨 已交功課並推播通知思思驗收！", state });
    }

    if (action === "claim_quest_reward") {
      const actor = String(pickCI(body, ["actor"]) || "俊俊").trim().slice(0, 24) || "俊俊";
      const reqChoice = String(pickCI(body, ["choice"]) || "egg").trim().toLowerCase();
      const { data: qmRow, error: qmErr } = await sb.from("hr_app_settings").select("value").eq("key", "gacha_quest_meta").maybeSingle();
      if (qmErr) throw qmErr;
      const meta = parseQuestMeta(qmRow?.value);
      if (meta.stamps < 3) {
        return jsonRes(400, { ok: false, error: `目前集咗 ${meta.stamps}/3 個懸賞印章，仲差 ${3 - meta.stamps} 個先可以領獎呀！` });
      }

      const finalChoice = meta.rewardMode === "egg"
        ? "egg"
        : meta.rewardMode === "scratch"
        ? "scratch"
        : (reqChoice === "scratch" ? "scratch" : "egg");

      meta.stamps = Math.max(0, meta.stamps - 3);
      await upsertSetting(sb, "gacha_quest_meta", meta);

      let msg = "";
      if (finalChoice === "scratch") {
        const { data: sbRow, error: sbErr } = await sb.from("hr_app_settings").select("value").eq("key", "gacha_scratch_balance").maybeSingle();
        if (sbErr) throw sbErr;
        const bal = parseScratchBalance(sbRow?.value);
        bal.cards += 1;
        await upsertSetting(sb, "gacha_scratch_balance", bal);
        msg = "🃏 集滿 3 個懸賞！已領取 +1 張幸運刮刮卡！";
      } else {
        const { error: cErr } = await sb.from("hr_gacha_coin_ledger").insert({
          delta: 1,
          reason: "🎯 集滿 3 個思思特別懸賞獎勵！",
          source_type: "bonus",
          source_ref: `quest_3_${now.getTime()}`,
          actor,
        });
        if (cErr) throw cErr;
        msg = "🥚 集滿 3 個懸賞！已領取 +1 粒扭蛋！";
      }

      await sendGentlePush(
        sb,
        `🎁 ${actor} 集滿 3 個特別懸賞領獎啦！`,
        msg,
        "/gacha.html?tab=gacha",
        "思思"
      );

      const state = await fetchFullState(sb, now);
      return jsonRes(200, { ok: true, choice: finalChoice, message: msg, state });
    }

    // -------------------------------------------------------------------------
    // 7. 思思幸運刮刮卡：抽卡防吞卡（先落庫再刮）& 揭曉完成
    // -------------------------------------------------------------------------
    if (action === "draw_scratch") {
      const actor = String(pickCI(body, ["actor"]) || "俊俊").trim().slice(0, 24) || "俊俊";

      // Anti-card-loss: if an unrevealed scratch card exists, resume it without charging again!
      const { data: existingUnrev } = await sb
        .from("hr_gacha_scratch_logs")
        .select("*")
        .is("revealed_at", null)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (existingUnrev) {
        const state = await fetchFullState(sb, now);
        return jsonRes(200, { ok: true, resumed: true, log: existingUnrev, state });
      }

      const preState = await fetchFullState(sb, now, { includePrizes: true, includeScratchPool: true, includeAdmin: true });
      const bal = {
        cards: preState.scratch?.cards || 0,
        buffs: [...(preState.scratch?.buffs || [])],
        pityBonus: preState.scratch?.pityBonus || 0,
      };
      if (bal.cards < 1) {
        return jsonRes(400, { ok: false, error: "目前未有刮刮卡呀～完成 3 個思思特別懸賞就可以換取！" });
      }

      const activeGachaHigh = (preState.prizes || []).filter((p) => p.active && (p.rarity === "epic" || p.rarity === "legendary"));
      let activePool = (preState.scratchPool || []).filter((p) => p.active);
      if (!activeGachaHigh.length) {
        activePool = activePool.filter((p) => p.reward_type !== "mystery_high");
      }
      if (!activePool.length) {
        return jsonRes(400, { ok: false, error: "刮刮卡內容庫暫時未有啟用獎項，先聯絡思思喺後台加返！" });
      }

      const curRig = { ...(preState.rigNext || { gachaPrizeId: null, scratchPoolId: null }) };
      let chosen = null;
      let rigChanged = false;
      if (curRig.scratchPoolId) {
        const riggedMatch = activePool.find((p) => Number(p.id) === Number(curRig.scratchPoolId));
        curRig.scratchPoolId = null;
        rigChanged = true;
        if (riggedMatch) chosen = riggedMatch;
      }
      if (!chosen) chosen = pickWeightedPrize(activePool);

      let rewardTitle = String(chosen.title || "神秘驚喜").slice(0, 80);
      let rewardEmoji = chosen.emoji || "🎁";
      let rewardDesc = chosen.description || "";
      let effectiveType = chosen.reward_type;
      let effectiveVal = Number(chosen.reward_value) || 0;
      let pickedHighPrize = null;
      let nextSecretNotes = null;

      if (effectiveType === "note") {
        const pickedNote = pickSecretNote(preState.secretNotes);
        rewardDesc = `「${pickedNote.text}」`;
        nextSecretNotes = pickedNote.nextState;
      } else if (effectiveType === "mystery_high") {
        const epicPool = activeGachaHigh.filter((p) => p.rarity === "epic");
        const legPool = activeGachaHigh.filter((p) => p.rarity === "legendary");
        const hitGold = crypto.randomInt(0, 100) < 15;
        let tPool = hitGold ? legPool : epicPool;
        if (!tPool.length) tPool = hitGold ? epicPool : legPool;
        pickedHighPrize = tPool.length ? pickWeightedPrize(tPool) : null;
        if (pickedHighPrize) {
          rewardTitle = `${pickedHighPrize.rarity === "legendary" ? "👑 " : "🟣 "}${pickedHighPrize.title}`.slice(0, 80);
          rewardEmoji = pickedHighPrize.emoji || "👑";
          rewardDesc = "神秘高階盲盒開出！已放入 🎟️ 兌換券包！";
        } else {
          effectiveType = "egg";
          effectiveVal = 2;
          rewardTitle = "幸運補發 +2 粒 🥚 扭蛋";
          rewardEmoji = "🥚";
          rewardDesc = "神秘盲盒化作 +2 粒扭蛋直接入帳！";
        }
      }

      // Acquire atomic single-unrevealed lock FIRST via partial unique index (prevents double-click race!)
      const { data: logRow, error: lErr } = await sb
        .from("hr_gacha_scratch_logs")
        .insert({
          pool_id: chosen.id,
          emoji: rewardEmoji,
          title: rewardTitle,
          description: rewardDesc,
          reward_type: effectiveType,
          reward_value: effectiveVal,
          voucher_id: null,
          revealed_at: null,
          actor,
        })
        .select("*")
        .single();
      if (lErr) {
        if (lErr.code === "23505") {
          const { data: concurrentUnrev } = await sb
            .from("hr_gacha_scratch_logs")
            .select("*")
            .is("revealed_at", null)
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          const state = await fetchFullState(sb, now);
          return jsonRes(200, { ok: true, resumed: true, log: concurrentUnrev, state });
        }
        throw lErr;
      }

      bal.cards -= 1;
      let createdVoucherId = null;
      const festStamp = preState.festival && preState.festival.active
        ? { fest_tag: preState.festival.label, fest_theme: preState.festival.theme }
        : { fest_tag: "", fest_theme: "" };

      if (effectiveType === "buff_rare_plus") {
        bal.buffs.push("rare_plus");
      } else if (effectiveType === "buff_pity_2") {
        bal.pityBonus = Math.min(9, bal.pityBonus + Math.max(1, effectiveVal || 2));
      } else if (effectiveType === "voucher") {
        const code = makeVoucherCode(preState.brush.todayHk, "SCR");
        const { data: vRow, error: vErr } = await sb
          .from("hr_gacha_vouchers")
          .insert({
            code,
            prize_id: null,
            title: rewardTitle,
            emoji: rewardEmoji,
            rarity: "rare",
            description: rewardDesc || "思思幸運刮刮卡專屬小券！",
            note: "🃏 思思幸運刮刮卡刮中！",
            drawn_by: actor,
            ...festStamp,
          })
          .select("*")
          .single();
        if (vErr) throw vErr;
        createdVoucherId = vRow.id;
      } else if (effectiveType === "mystery_high" && pickedHighPrize) {
        const code = makeVoucherCode(preState.brush.todayHk, "SCR");
        const { data: vRow, error: vErr } = await sb
          .from("hr_gacha_vouchers")
          .insert({
            code,
            prize_id: pickedHighPrize.id,
            title: pickedHighPrize.title,
            emoji: pickedHighPrize.emoji || "👑",
            rarity: pickedHighPrize.rarity || "epic",
            description: pickedHighPrize.description || "",
            note: "👑 刮刮卡神秘高階盲盒開出！",
            drawn_by: actor,
            ...festStamp,
          })
          .select("*")
          .single();
        if (vErr) throw vErr;
        createdVoucherId = vRow.id;
      } else if (effectiveType === "egg") {
        const addEggs = clampInt(effectiveVal, 1, 10, 1);
        const { error: cErr } = await sb.from("hr_gacha_coin_ledger").insert({
          delta: addEggs,
          reason: `🃏 刮刮卡刮中「${rewardEmoji} ${rewardTitle}」`,
          source_type: "bonus",
          source_ref: `scratch_${logRow.id}`,
          actor,
        });
        if (cErr) throw cErr;
      }

      if (createdVoucherId) {
        await sb.from("hr_gacha_scratch_logs").update({ voucher_id: createdVoucherId }).eq("id", logRow.id);
        logRow.voucher_id = createdVoucherId;
      }

      await upsertSetting(sb, "gacha_scratch_balance", bal);
      if (rigChanged) {
        const { data: freshRigRow } = await sb.from("hr_app_settings").select("value").eq("key", "gacha_rig_next").maybeSingle();
        const freshRig = parseRigNext(freshRigRow?.value);
        freshRig.scratchPoolId = null;
        await upsertSetting(sb, "gacha_rig_next", freshRig);
      }
      if (nextSecretNotes) {
        await upsertSetting(sb, "gacha_secret_notes", nextSecretNotes);
      }

      const state = await fetchFullState(sb, now);
      return jsonRes(200, { ok: true, resumed: false, log: logRow, state });
    }

    if (action === "reveal_scratch") {
      const id = Number(pickCI(body, ["id", "logId"]));
      if (!Number.isFinite(id)) return jsonRes(400, { ok: false, error: "無效刮刮卡紀錄編號" });
      const actor = String(pickCI(body, ["actor"]) || "俊俊").trim().slice(0, 24) || "俊俊";

      const { data: updated, error: uErr } = await sb
        .from("hr_gacha_scratch_logs")
        .update({ revealed_at: now.toISOString() })
        .eq("id", id)
        .is("revealed_at", null)
        .select("*")
        .maybeSingle();
      if (uErr) throw uErr;

      if (updated) {
        await sendGentlePush(
          sb,
          `🃏 ${actor} 刮開咗幸運刮刮卡！`,
          `刮中「${updated.emoji} ${updated.title}」！`,
          "/gacha.html?tab=gacha",
          "思思"
        );
      }

      const state = await fetchFullState(sb, now);
      return jsonRes(200, { ok: true, log: updated, state });
    }

    // -------------------------------------------------------------------------
    // 8. 雙人做 Gym 打卡（支援補打過去日期＋雙向互相鼓勵推播＋撤銷＋領取特別大獎）
    // -------------------------------------------------------------------------
    if (action === "gym_checkin") {
      const person = normalizePerson(pickCI(body, ["person", "who"]) || "俊俊");
      const hk = getHkNow(now);
      const rawDate = String(pickCI(body, ["date", "gymDate", "gym_date"]) || "").trim();
      const gymDate = isValidDateStr(rawDate) ? rawDate : hk.dateStr;
      if (diffDays(gymDate, hk.dateStr) < 0) {
        return jsonRes(400, { ok: false, error: "唔可以預先打未來日子嘅 Gym 卡呀 😜" });
      }
      const workout = String(pickCI(body, ["workout"]) || "🏋️ 重訓").trim().slice(0, 40) || "🏋️ 重訓";
      const note = String(pickCI(body, ["note"]) || "").trim().slice(0, 140);

      const { data: gRow } = await sb.from("hr_app_settings").select("value").eq("key", "gacha_gym_state").maybeSingle();
      const gymCfg = parseGymState(gRow?.value);

      const { error: insErr } = await sb.from("hr_gym_logs").insert({
        round_no: gymCfg.round,
        person,
        gym_date: gymDate,
        workout,
        note,
      });
      if (insErr) throw insErr;

      const state = await fetchFullState(sb, now);
      const g = state.gym;
      const half = Math.max(1, Math.floor(g.totalTarget / 2));
      const partner = person === "俊俊" ? "思思" : "俊俊";
      const pushTarget = person === "俊俊" ? "思思" : "Harry";
      const myCnt = person === "俊俊" ? g.harryCount : g.lunaCount;

      if (g.unlocked && !g.claimedThisRound) {
        await sendGentlePush(
          sb,
          "🏆 雙人做Gym成功特別大獎已解鎖！！",
          `${person} 補上最後一格（合共 ${g.totalDone}/${g.totalTarget} 次）！快去領取並揭曉「🎁 神秘大獎」！`,
          "/gacha.html?tab=gym"
        );
      } else {
        await sendGentlePush(
          sb,
          `🏋️ ${person} 今日做咗 Gym 啦！`,
          `${workout}${note ? "（" + note + "）" : ""} — ${person} 已達 ${myCnt}/${half} 次，${partner} 一齊向「🎁 神秘大獎」進發 💪`,
          "/gacha.html?tab=gym",
          pushTarget
        );
      }

      return jsonRes(200, {
        ok: true,
        message: g.unlocked && !g.claimedThisRound
          ? "🎊 達標！雙人做Gym成功特別大獎已解鎖，快撳領獎揭曉神秘大獎！"
          : `🏋️ ${person} ${gymDate === hk.dateStr ? "今日" : gymDate.slice(5)}做 Gym +1！`,
        state,
      });
    }

    if (action === "gym_undo") {
      const id = Number(pickCI(body, ["id"]));
      if (!Number.isFinite(id)) return jsonRes(400, { ok: false, error: "無效紀錄編號" });
      const [{ data: logRow, error: lrErr }, { data: gRow, error: grErr }] = await Promise.all([
        sb.from("hr_gym_logs").select("id, round_no").eq("id", id).maybeSingle(),
        sb.from("hr_app_settings").select("value").eq("key", "gacha_gym_state").maybeSingle(),
      ]);
      if (lrErr) throw lrErr;
      if (grErr) throw grErr;
      if (!logRow) return jsonRes(404, { ok: false, error: "搵唔到呢筆做 Gym 紀錄" });
      const gymCfg = parseGymState(gRow?.value);
      if (Number(logRow.round_no) <= gymCfg.claimedRound) {
        return jsonRes(400, { ok: false, error: "呢一輪已經領取咗大獎，歷史做 Gym 紀錄唔可以撤銷呀！" });
      }
      const { error: delErr } = await sb.from("hr_gym_logs").delete().eq("id", id);
      if (delErr) throw delErr;
      const state = await fetchFullState(sb, now);
      return jsonRes(200, { ok: true, message: "已撤銷該次做 Gym 紀錄", state });
    }

    if (action === "gym_claim_prize") {
      const actor = String(pickCI(body, ["actor"]) || "俊俊").trim().slice(0, 24) || "俊俊";
      const preState = await fetchFullState(sb, now, { includeAdmin: true });
      const g = preState.gym;
      if (!g.unlocked) {
        return jsonRes(400, { ok: false, error: "仲未推到中間 🏆 大獎呀，一齊加把勁做 Gym！" });
      }
      if (g.claimedThisRound) {
        return jsonRes(400, { ok: false, error: "今輪嘅雙人做Gym成功特別大獎已經領取咗啦！" });
      }

      // Deterministic unique code per round prevents concurrent double-claiming via DB unique constraint!
      const code = `GYM-R${g.round}`;
      const { data: voucher, error: vErr } = await sb
        .from("hr_gacha_vouchers")
        .insert({
          code,
          prize_id: null,
          title: g.prizeTitle,
          emoji: "🏆",
          rarity: "legendary",
          description: "💞 雙人做Gym成功特別大獎！兩個人一齊努力達成目標！",
          note: `🏋️ 第 ${g.round} 輪雙人做Gym成功特別大獎（俊俊 ${g.harryCount} 次 × 思思 ${g.lunaCount} 次）`,
          drawn_by: actor,
        })
        .select("*")
        .single();
      if (vErr) {
        if (vErr.code === "23505") {
          return jsonRes(409, { ok: false, error: "今輪嘅雙人做Gym成功特別大獎已經領取咗啦！" });
        }
        throw vErr;
      }

      // Mirror the special Gym voucher to 思思獎勵站 (gacha_vouchers) so both wallets show it!
      try {
        await sb.from("gacha_vouchers").insert({
          code,
          prize_id: null,
          title: g.prizeTitle,
          emoji: "🏆",
          rarity: "legendary",
          description: "💞 雙人做Gym成功特別大獎！兩個人一齊努力達成目標！",
          note: `🏋️ 第 ${g.round} 輪雙人做Gym成功特別大獎（俊俊 ${g.harryCount} 次 × 思思 ${g.lunaCount} 次）`,
          drawn_by: actor,
        });
      } catch (_) {}

      const { data: gRow, error: gErr } = await sb.from("hr_app_settings").select("value").eq("key", "gacha_gym_state").maybeSingle();
      if (gErr) throw gErr;
      const gymCfg = parseGymState(gRow?.value);
      gymCfg.claimedRound = gymCfg.round;
      gymCfg.hall = [
        {
          round: gymCfg.round,
          prizeTitle: gymCfg.prizeTitle,
          harryCount: g.harryCount,
          lunaCount: g.lunaCount,
          claimedAt: preState.brush.todayHk,
          voucherCode: code,
        },
        ...(gymCfg.hall || []),
      ].slice(0, 30);
      await upsertSetting(sb, "gacha_gym_state", gymCfg);

      await sendGentlePush(
        sb,
        "🏆 已領取雙人做Gym成功特別大獎！",
        `「${g.prizeTitle}」(${code}) 已放入電子兌換券包！慶功啦 🎉`,
        "/gacha.html?tab=vouchers"
      );

      const state = await fetchFullState(sb, now);
      return jsonRes(200, { ok: true, voucher, message: `🏆 神秘大獎揭曉：「${g.prizeTitle}」！已放入 🎟️ 兌換券包！`, state });
    }

    // -------------------------------------------------------------------------
    // 9. 俊俊秘密心願許願箱（不限數量，自由新增／刪除）
    // -------------------------------------------------------------------------
    if (action === "add_wish") {
      const text = String(pickCI(body, ["text", "wish"]) || "").trim().slice(0, 100);
      if (!text) return jsonRes(400, { ok: false, error: "寫低一個小願望先呀～" });
      const { error: insErr } = await sb.from("hr_gacha_wishes").insert({ text, done: false });
      if (insErr) throw insErr;

      await sendGentlePush(
        sb,
        "🔮 俊俊投入咗新心願落許願箱！",
        `「${text}」— 快啲去思思後台偷睇下啦 ✨`,
        "/admin.html",
        "思思"
      );
      const state = await fetchFullState(sb, now);
      return jsonRes(200, { ok: true, message: "🔮 已投入心願許願箱 ✨", state });
    }

    if (action === "delete_wish") {
      const id = Number(pickCI(body, ["id"]));
      if (!Number.isFinite(id)) return jsonRes(400, { ok: false, error: "無效心願編號" });
      const { error: delErr } = await sb.from("hr_gacha_wishes").delete().eq("id", id);
      if (delErr) throw delErr;
      const state = await fetchFullState(sb, now);
      return jsonRes(200, { ok: true, message: "已移除該心願", state });
    }

    // -------------------------------------------------------------------------
    // 10. 情侶今日電量狀態 ＋ 遠端回傳抱抱
    // -------------------------------------------------------------------------
    if (action === "set_mood") {
      const person = normalizePerson(pickCI(body, ["person", "who"]) || "俊俊");
      const moodText = String(pickCI(body, ["mood"]) || "").trim().slice(0, 32);
      if (!moodText) return jsonRes(400, { ok: false, error: "請選擇狀態" });
      const { data: mRow, error: mErr } = await sb.from("hr_app_settings").select("value").eq("key", "gacha_couple_mood").maybeSingle();
      if (mErr) throw mErr;
      const cur = parseCoupleMood(mRow?.value);
      const key = person === "思思" ? "luna" : "harry";
      cur[key] = { mood: moodText, updatedAt: now.toISOString() };
      await upsertSetting(sb, "gacha_couple_mood", cur);

      const pushTarget = person === "思思" ? "Harry" : "思思";
      await sendGentlePush(
        sb,
        `🔋 ${person} 更新咗今日電量！`,
        `${person} 剛剛話：「${moodText}」`,
        "/gacha.html",
        pushTarget
      );
      const state = await fetchFullState(sb, now);
      return jsonRes(200, { ok: true, message: `📡 已更新狀態並通知對方：「${moodText}」`, state });
    }

    if (action === "send_hug") {
      const person = normalizePerson(pickCI(body, ["person", "who"]) || "俊俊");
      const { data: mRow, error: mErr } = await sb.from("hr_app_settings").select("value").eq("key", "gacha_couple_mood").maybeSingle();
      if (mErr) throw mErr;
      const cur = parseCoupleMood(mRow?.value);
      cur.hugCount = (cur.hugCount || 0) + 1;
      cur.lastHugBy = person;
      cur.lastHugAt = now.toISOString();
      await upsertSetting(sb, "gacha_couple_mood", cur);

      const pushTarget = person === "思思" ? "Harry" : "思思";
      await sendGentlePush(
        sb,
        `🫂 ${person} 回傳咗一個暖笠笠遠端抱抱俾你！`,
        `已經累積互抱 ×${cur.hugCount} 次 💛`,
        "/gacha.html",
        pushTarget
      );
      const state = await fetchFullState(sb, now);
      return jsonRes(200, { ok: true, message: "🫂 已回傳一個暖笠笠遠端抱抱！", state });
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
  nextMonthStart,
  normalizePerson,
  resolveBrushTarget,
  computeBrushStats,
  pickWeightedPrize,
  fetchFullState,
  sendGentlePush,
  parseQuestMeta,
  parseScratchBalance,
  parseGymState,
  parseSecretNotes,
  pickSecretNote,
  parseFestivalTheme,
  parseStampGate,
  parseCoupleMood,
  parseRigNext,
  makeVoucherCode,
  upsertSetting,
  DEFAULT_BRUSH_TIERS,
  normalizeBrushTiers,
  getBrushTierForPct,
};
