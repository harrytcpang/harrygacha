const { getSupabase } = require("./_supabase");
const { hkToday } = require("./_food");
const { pushAll } = require("./_push");
const { _internals: gachaInternals } = require("./gacha-api");

// 每月 1 號香港 09:00（01:00 UTC，排程喺 netlify.toml）：
// 只負責發送俊俊嘅上月「🪥 刷牙仔月結成績表 & 稱號頒獎」推播！
// 每日 09:00 嘅雪櫃食物到期與重要日子提醒已統一留喺原獅子仔 App，避免同一部手機收到兩次重複通知。
exports.handler = async () => {
  try {
    const sb = getSupabase();
    const today = hkToday();

    if (!today.endsWith("-01")) {
      return { statusCode: 200, body: JSON.stringify({ today, skipped: "not_first_of_month" }) };
    }

    const y = Number(today.slice(0, 4));
    const m = Number(today.slice(5, 7));
    const prevY = m === 1 ? y - 1 : y;
    const prevM = m === 1 ? 12 : m - 1;
    const prevYm = `${prevY}-${String(prevM).padStart(2, "0")}`;
    const daysInPrev = new Date(Date.UTC(prevY, prevM, 0)).getUTCDate();
    const prevStart = `${prevYm}-01`;
    const prevEnd = `${prevYm}-${String(daysInPrev).padStart(2, "0")}`;

    const [{ data: bLogs }, { data: tierRow }] = await Promise.all([
      sb.from("brush_logs").select("person, brush_date, morning_at, night_at").gte("brush_date", prevStart).lte("brush_date", prevEnd),
      sb.from("hr_app_settings").select("value").eq("key", "brush_tiers").maybeSingle(),
    ]);

    let tiers = gachaInternals.DEFAULT_BRUSH_TIERS;
    try {
      if (tierRow && tierRow.value) tiers = gachaInternals.normalizeBrushTiers(JSON.parse(tierRow.value));
    } catch (_) {}

    const calcPerson = (person) => {
      const full = (bLogs || []).filter((r) => gachaInternals.normalizePerson(r.person) === person && r.morning_at && r.night_at).length;
      const pct = Math.round((full / daysInPrev) * 100);
      const tier = gachaInternals.getBrushTierForPct(pct, tiers);
      return { person, full, pct, tier };
    };

    const harry = calcPerson("俊俊");
    const luna = calcPerson("思思");
    const winnerLine = harry.full > luna.full
      ? "🏆 上月冠軍：🦁 俊俊！"
      : luna.full > harry.full
      ? "🏆 上月冠軍：🌸 思思！"
      : "🤝 上月雙雙打成平手！";

    const reviewPayload = {
      title: `🏆 ${prevM} 月刷牙仔成績表出爐！`,
      body: [
        `🦁 俊俊：${harry.full}/${daysInPrev}日 (${harry.pct}%) → ${harry.tier.emoji} ${harry.tier.title}`,
        `🌸 思思：${luna.full}/${daysInPrev}日 (${luna.pct}%) → ${luna.tier.emoji} ${luna.tier.title}`,
        winnerLine,
      ].join("\n"),
      url: `/gacha.html?tab=brush&month=${prevYm}`,
      tag: "hr-brush-monthly-review",
    };

    const brushReviewResult = {
      month: prevYm,
      ...(await pushAll(sb, (row) => (row.name === "Harry" ? reviewPayload : null))),
    };

    console.log("hr monthly brush review", JSON.stringify({ today, brushReviewResult }));
    return { statusCode: 200, body: JSON.stringify({ today, brushReviewResult }) };
  } catch (e) {
    console.error(e);
    return { statusCode: 500, body: JSON.stringify({ error: e.message }) };
  }
};
