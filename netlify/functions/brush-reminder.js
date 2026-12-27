// 每日香港時間 07:30（23:30 UTC）及 22:30（14:30 UTC）俊俊刷牙仔雙時段溫柔提醒（俊俊獎勵站專屬）
// 註：思思嘅刷牙提醒由原本獅子仔 (lionnoti) 發送，呢度只提醒俊俊，避免重複通知！

const { getSupabase } = require("./_supabase");
const { pushAll } = require("./_push");
const { _internals } = require("./gacha-api");

exports.handler = async () => {
  try {
    const sb = getSupabase();
    const hk = _internals.getHkNow();
    const isMorningRun = hk.hour < 15;
    const slotKey = isMorningRun ? "morning" : "night";
    const prefKey = isMorningRun ? "brush_am" : "brush_pm";

    const since = _internals.addDays(hk.dateStr, -90);
    const { data: logs, error } = await sb
      .from("brush_logs")
      .select("*")
      .gte("brush_date", since);
    if (error) throw error;

    const byPerson = { "俊俊": [], "思思": [] };
    for (const r of logs || []) {
      const p = _internals.normalizePerson(r.person);
      byPerson[p].push(r);
    }

    function buildPayloadFor(person) {
      const rows = byPerson[person] || [];
      const todayRow = rows.find((r) => String(r.brush_date).slice(0, 10) === hk.dateStr);
      if (isMorningRun && todayRow && todayRow.morning_at) return null;
      if (!isMorningRun && todayRow && todayRow.night_at) return null;

      const stats = _internals.computeBrushStats(rows, hk.dateStr);
      const isHarry = person === "俊俊";

      if (isMorningRun) {
        const title = isHarry
          ? "☀️ 早安俊俊！07:30 刷牙仔時間～"
          : "☀️ 早安思思！07:30 刷牙仔時間～";
        const body = isHarry
          ? (stats.currentStreak > 0
              ? `目前連續全勤 ${stats.currentStreak} 日（${stats.cycleProgress}/5），今朝刷完記得打卡保持連勝拎扭蛋 🥚✨`
              : "朝早刷完牙仔記得打個卡，連續 5 日早晚全勤就有思思獎勵 +1 粒扭蛋 🥚！")
          : (stats.currentStreak > 0
              ? `你連續全勤 ${stats.currentStreak} 日啦，刷完記得打卡繼續同俊俊比拼 💪`
              : "朝早刷完牙仔記得打卡，陪俊俊一齊儲連勝！");
        return { title, body, url: "/gacha.html?tab=brush", tag: "hr-brush-reminder-am" };
      }

      const didMorning = Boolean(todayRow && todayRow.morning_at);
      if (isHarry) {
        let title = "🌙 俊俊 22:30 乖乖刷牙仔時間～";
        let body = "刷完牙仔記得用捷徑打個卡，儲夠連續 5 日早晚全勤就多 1 粒思思獎勵扭蛋 🥚！";
        if (didMorning && stats.cycleProgress === 4) {
          title = "🌙 俊俊！今晚刷埋即刻多 1 粒扭蛋 🥚";
          body = `你已經連續 ${stats.currentStreak} 日全勤＋今朝刷咗牙啦！今晚刷完打卡即刻拎獎 ✨`;
        } else if (didMorning && stats.currentStreak > 0) {
          const nextStep = (stats.cycleProgress % 5) + 1;
          title = "🌙 俊俊記得今晚刷牙仔呀～";
          body = `今朝已經刷咗啦，今晚刷埋就連續 ${stats.currentStreak + 1} 日全勤（進度 ${nextStep}/5），唔好斷連勝呀 ✨`;
        } else if (stats.currentStreak > 0) {
          title = `🌙 俊俊記得刷牙仔保住 ${stats.currentStreak} 日連勝！`;
          body = `已經連續全勤 ${stats.currentStreak} 日啦，刷完記得用捷徑 mark 一下先瞓覺～`;
        } else if (didMorning) {
          title = "🌙 俊俊今朝刷咗牙，差今晚一次就全勤！";
          body = "今晚刷完牙記得打個卡，開展你嘅連續 5 日拎扭蛋之旅 🥚✨";
        }
        return { title, body, url: "/gacha.html?tab=brush", tag: "hr-brush-reminder-pm" };
      }

      const title = "🌙 思思 22:30 刷牙仔提醒～";
      const body = didMorning
        ? `今朝已經刷咗，今晚刷埋就連續 ${stats.currentStreak + 1} 日全勤啦 💪`
        : "臨瞓前刷完牙記得打個卡，同俊俊一齊保持全勤！";
      return { title, body, url: "/gacha.html?tab=brush", tag: "hr-brush-reminder-pm" };
    }

    const harryPayload = buildPayloadFor("俊俊");

    const result = await pushAll(sb, (row, prefs) => {
      if (prefs[prefKey] === false) return null;
      if (row.name !== "Harry") return null; // 思思提醒由原本獅子仔發送，避免重複推播
      return harryPayload || null;
    });

    console.log("hr brush-reminder", JSON.stringify({ today: hk.dateStr, slotKey, result }));
    return { statusCode: 200, body: JSON.stringify({ ok: true, today: hk.dateStr, slotKey, result }) };
  } catch (err) {
    console.error("hr brush-reminder error:", err);
    return { statusCode: 500, body: JSON.stringify({ error: err.message }) };
  }
};
