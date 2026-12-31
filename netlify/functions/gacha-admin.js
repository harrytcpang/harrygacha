// 思思後台專屬 — 俊俊扭蛋獎池、送扭蛋、保護盾、特別懸賞、刮刮卡內容庫 & 雙人做 Gym 管理 API（需 ADMIN_PASSWORD）
const { getSupabase } = require("./_supabase");
const { checkPassword } = require("./_notices");
const { _internals } = require("./gacha-api");

const ALLOWED_RARITIES = new Set(["common", "rare", "epic", "legendary"]);
const ALLOWED_SCRATCH_TYPES = new Set(["egg", "buff_rare_plus", "buff_pity_2", "voucher", "note", "mystery_high"]);

function json(statusCode, payload) {
  return {
    statusCode,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    body: JSON.stringify(payload),
  };
}

function clampInt(val, min, max, fallback) {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

async function listAdminGacha(sb) {
  const state = await _internals.fetchFullState(sb, new Date(), { includePrizes: true, includeScratchPool: true });
  return {
    ok: true,
    coins: state.coins,
    unusedVoucherCount: state.unusedVoucherCount,
    prizes: state.prizes,
    brush: state.brush,
    quests: state.quests,
    scratch: state.scratch,
    scratchPool: state.scratchPool || [],
    gym: state.gym,
  };
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });

  let body;
  try {
    body = JSON.parse(event.body || "{}");
  } catch (_) {
    return json(400, { error: "無效 JSON" });
  }

  const denied = checkPassword(body.password);
  if (denied) return denied;

  try {
    const sb = getSupabase();
    const op = String(body.op || "list").trim();

    if (op === "list") {
      return json(200, await listAdminGacha(sb));
    }

    // 1. 思思愛心送扭蛋（＋自動推播俾俊俊）
    if (op === "giftCoins") {
      const delta = clampInt(body.delta, 1, 20, 1);
      const reason = String(body.reason || "").trim().slice(0, 140) || "🌸 思思愛心加碼送扭蛋俾俊俊～";
      const { error } = await sb.from("hr_gacha_coin_ledger").insert({
        delta,
        reason,
        source_type: "bonus",
        actor: "思思",
      });
      if (error) throw error;

      const data = await listAdminGacha(sb);
      await _internals.sendGentlePush(
        sb,
        "🥚 思思送咗扭蛋俾你呀！",
        `${reason}（+${delta} 粒，而家共有 ${data.coins} 粒可以扭！）`,
        "/gacha.html?tab=gacha",
        "Harry"
      );
      return json(200, data);
    }

    // 2. 獎池管理（新增／修改／開關／刪除／排序）
    if (op === "savePrize") {
      const id = body.id ? Number(body.id) : null;
      const title = String(body.title || "").trim().slice(0, 80);
      if (!title) return json(400, { error: "請填寫獎品名稱" });
      const emoji = String(body.emoji || "🎁").trim().slice(0, 16) || "🎁";
      const rarity = ALLOWED_RARITIES.has(body.rarity) ? body.rarity : "common";
      const defaultWeight = rarity === "legendary" ? 3 : rarity === "epic" ? 6 : rarity === "rare" ? 10 : 16;
      const weight = clampInt(body.weight, 1, 100, defaultWeight);
      const description = String(body.description || "").trim().slice(0, 200);

      if (id && Number.isFinite(id)) {
        const { error } = await sb
          .from("hr_gacha_prizes")
          .update({ title, emoji, rarity, weight, description })
          .eq("id", id);
        if (error) throw error;
      } else {
        const { error } = await sb
          .from("hr_gacha_prizes")
          .insert({ title, emoji, rarity, weight, description, active: true });
        if (error) throw error;
      }
      return json(200, await listAdminGacha(sb));
    }

    if (op === "togglePrize") {
      const id = Number(body.id);
      const { error } = await sb.from("hr_gacha_prizes").update({ active: Boolean(body.active) }).eq("id", id);
      if (error) throw error;
      return json(200, await listAdminGacha(sb));
    }

    if (op === "deletePrize") {
      const id = Number(body.id);
      const { error } = await sb.from("hr_gacha_prizes").delete().eq("id", id);
      if (error) throw error;
      return json(200, await listAdminGacha(sb));
    }

    if (op === "reorderPrizes") {
      const orderedIds = Array.isArray(body.orderedIds)
        ? body.orderedIds.map(Number).filter(Number.isFinite)
        : [];
      if (!orderedIds.length) return json(400, { error: "無效排序名單" });
      for (let i = 0; i < orderedIds.length; i++) {
        const { error } = await sb
          .from("hr_gacha_prizes")
          .update({ sort_order: i + 1 })
          .eq("id", orderedIds[i]);
        if (error) throw error;
      }
      return json(200, await listAdminGacha(sb));
    }

    // 3. 返還／加贈俊俊本月保護盾
    if (op === "grantShield") {
      const person = _internals.normalizePerson(body.person);
      const delta = clampInt(body.delta, -5, 5, 1);
      const effDate = _internals.resolveBrushTarget({ slotRaw: "auto" }).dateStr;
      const monthKey = `${person}:${effDate.slice(0, 7)}`;

      const { data: curRow, error: curErr } = await sb
        .from("hr_app_settings")
        .select("value")
        .eq("key", "brush_bonus_shields")
        .maybeSingle();
      if (curErr) throw curErr;
      let map = {};
      try {
        const parsed = JSON.parse((curRow && curRow.value) || "{}");
        if (parsed && typeof parsed === "object") map = parsed;
      } catch (_) {}

      map[monthKey] = Math.max(0, Math.min(10, (Number(map[monthKey]) || 0) + delta));
      await _internals.upsertSetting(sb, "brush_bonus_shields", map);
      return json(200, await listAdminGacha(sb));
    }

    if (op === "clearMonthShields") {
      const person = _internals.normalizePerson(body.person);
      const effDate = _internals.resolveBrushTarget({ slotRaw: "auto" }).dateStr;
      const monthPrefix = effDate.slice(0, 7);
      const { error } = await sb
        .from("brush_logs")
        .update({ shielded_at: null, updated_at: new Date().toISOString() })
        .eq("person", person)
        .gte("brush_date", `${monthPrefix}-01`)
        .lt("brush_date", _internals.nextMonthStart(monthPrefix));
      if (error) throw error;
      return json(200, await listAdminGacha(sb));
    }

    // 4. 思思特別懸賞管理（發布／驗收通過或駁回／設定獎勵方式／刪除）
    if (op === "createQuest") {
      const title = String(body.title || "").trim().slice(0, 100);
      if (!title) return json(400, { error: "請填寫特別懸賞標題" });
      const emoji = String(body.emoji || "🌟").trim().slice(0, 16) || "🌟";
      const description = String(body.description || "").trim().slice(0, 380);
      const limitHours = clampInt(body.limitHours, 0, 720, 0);
      const expiresAt = limitHours > 0 ? new Date(Date.now() + limitHours * 3600 * 1000).toISOString() : null;

      if (body.rewardMode && ["choice", "egg", "scratch"].includes(body.rewardMode)) {
        const { data: qmRow, error: qmErr } = await sb.from("hr_app_settings").select("value").eq("key", "gacha_quest_meta").maybeSingle();
        if (qmErr) throw qmErr;
        const meta = _internals.parseQuestMeta(qmRow?.value);
        meta.rewardMode = body.rewardMode;
        await _internals.upsertSetting(sb, "gacha_quest_meta", meta);
      }

      const { error } = await sb.from("hr_gacha_quests").insert({
        emoji,
        title,
        description,
        expires_at: expiresAt,
        status: "open",
      });
      if (error) throw error;

      await _internals.sendGentlePush(
        sb,
        "🌟 思思發布咗特別懸賞突襲！",
        `${emoji} ${title}${limitHours > 0 ? `（限時 ${limitHours} 小時！）` : ""}`,
        "/gacha.html?tab=gacha",
        "Harry"
      );
      return json(200, await listAdminGacha(sb));
    }

    if (op === "reviewQuest") {
      const id = Number(body.id);
      if (!Number.isFinite(id)) return json(400, { error: "無效懸賞編號" });
      const decision = String(body.decision || "").trim().toLowerCase();
      if (!["approve", "reject"].includes(decision)) return json(400, { error: "無效驗收動作" });
      const reviewNote = String(body.reviewNote || "").trim().slice(0, 220);

      const { data: q, error: qErr } = await sb.from("hr_gacha_quests").select("*").eq("id", id).maybeSingle();
      if (qErr) throw qErr;
      if (!q) return json(404, { error: "搵唔到呢個懸賞" });
      if (q.status !== "submitted") return json(400, { error: "呢個懸賞目前唔係待驗收狀態" });

      const nextStatus = decision === "approve" ? "approved" : "rejected";
      const finalNote = reviewNote || (decision === "approve" ? "思思認證通過 ⭐ 好叻仔！" : "未夠標準喎，補做再交多次啦 😜");
      // Atomic status transition guard prevents double-click approving the same quest twice!
      const { data: updatedQ, error: uErr } = await sb
        .from("hr_gacha_quests")
        .update({
          status: nextStatus,
          review_note: finalNote,
          reviewed_at: new Date().toISOString(),
        })
        .eq("id", id)
        .eq("status", "submitted")
        .select("id")
        .maybeSingle();
      if (uErr) throw uErr;
      if (!updatedQ) return json(409, { error: "呢個懸賞剛剛已經審批過啦，請重新整理！" });

      let nextStamps = 0;
      if (decision === "approve") {
        const { data: qmRow, error: qmErr } = await sb.from("hr_app_settings").select("value").eq("key", "gacha_quest_meta").maybeSingle();
        if (qmErr) throw qmErr;
        const meta = _internals.parseQuestMeta(qmRow?.value);
        meta.stamps += 1;
        meta.totalApproved += 1;
        nextStamps = meta.stamps;
        await _internals.upsertSetting(sb, "gacha_quest_meta", meta);

        await _internals.sendGentlePush(
          sb,
          "✅ 思思驗收通過特別懸賞！",
          `「${q.emoji} ${q.title}」：${finalNote}（目前集點 ${Math.min(3, nextStamps)}/3${nextStamps >= 3 ? "，快去領獎！" : ""}）`,
          "/gacha.html?tab=gacha",
          "Harry"
        );
      } else {
        await _internals.sendGentlePush(
          sb,
          "😜 特別懸賞被思思退回啦",
          `「${q.emoji} ${q.title}」— 思思話：${finalNote}`,
          "/gacha.html?tab=gacha",
          "Harry"
        );
      }

      return json(200, await listAdminGacha(sb));
    }

    if (op === "saveQuestRewardMode") {
      const rewardMode = ["choice", "egg", "scratch"].includes(body.rewardMode) ? body.rewardMode : "choice";
      const { data: qmRow, error: qmErr } = await sb.from("hr_app_settings").select("value").eq("key", "gacha_quest_meta").maybeSingle();
      if (qmErr) throw qmErr;
      const meta = _internals.parseQuestMeta(qmRow?.value);
      meta.rewardMode = rewardMode;
      await _internals.upsertSetting(sb, "gacha_quest_meta", meta);
      return json(200, await listAdminGacha(sb));
    }

    if (op === "deleteQuest") {
      const id = Number(body.id);
      if (!Number.isFinite(id)) return json(400, { error: "無效懸賞編號" });
      const { error } = await sb.from("hr_gacha_quests").delete().eq("id", id);
      if (error) throw error;
      return json(200, await listAdminGacha(sb));
    }

    // 5. 思思幸運刮刮卡管理（贈送刮刮卡／增刪改內容庫）
    if (op === "giftScratchCard") {
      const delta = clampInt(body.delta, 1, 10, 1);
      const reason = String(body.reason || "").trim().slice(0, 120) || "🌸 思思送你幸運刮刮卡！";
      const { data: sbRow, error: sbErr } = await sb.from("hr_app_settings").select("value").eq("key", "gacha_scratch_balance").maybeSingle();
      if (sbErr) throw sbErr;
      const bal = _internals.parseScratchBalance(sbRow?.value);
      bal.cards += delta;
      await _internals.upsertSetting(sb, "gacha_scratch_balance", bal);

      await _internals.sendGentlePush(
        sb,
        "🃏 思思送咗幸運刮刮卡俾你！",
        `${reason}（+${delta} 張，現有 ${bal.cards} 張等你開刮 ✨）`,
        "/gacha.html?tab=gacha",
        "Harry"
      );
      return json(200, await listAdminGacha(sb));
    }

    if (op === "saveScratchItem") {
      const id = body.id ? Number(body.id) : null;
      const title = String(body.title || "").trim().slice(0, 80);
      if (!title) return json(400, { error: "請填寫刮出名稱" });
      const emoji = String(body.emoji || "🎁").trim().slice(0, 16) || "🎁";
      const description = String(body.description || "").trim().slice(0, 220);
      const rewardType = ALLOWED_SCRATCH_TYPES.has(body.rewardType) ? body.rewardType : "voucher";
      const defaultVal = rewardType === "buff_pity_2" ? 2 : rewardType === "note" ? 0 : 1;
      const rewardValue = clampInt(body.rewardValue, 0, 10, defaultVal);
      const weight = clampInt(body.weight, 1, 100, 12);

      if (id && Number.isFinite(id)) {
        const { error } = await sb
          .from("hr_gacha_scratch_pool")
          .update({ emoji, title, description, reward_type: rewardType, reward_value: rewardValue, weight })
          .eq("id", id);
        if (error) throw error;
      } else {
        const { error } = await sb
          .from("hr_gacha_scratch_pool")
          .insert({ emoji, title, description, reward_type: rewardType, reward_value: rewardValue, weight, active: true });
        if (error) throw error;
      }
      return json(200, await listAdminGacha(sb));
    }

    if (op === "toggleScratchItem") {
      const id = Number(body.id);
      const { error } = await sb.from("hr_gacha_scratch_pool").update({ active: Boolean(body.active) }).eq("id", id);
      if (error) throw error;
      return json(200, await listAdminGacha(sb));
    }

    if (op === "deleteScratchItem") {
      const id = Number(body.id);
      const { error } = await sb.from("hr_gacha_scratch_pool").delete().eq("id", id);
      if (error) throw error;
      return json(200, await listAdminGacha(sb));
    }

    // 6. 雙人做 Gym 挑戰設定（改大獎名／目標次數／匯合模式／開新一輪）
    if (op === "saveGymConfig") {
      const { data: gRow, error: gErr } = await sb.from("hr_app_settings").select("value").eq("key", "gacha_gym_state").maybeSingle();
      if (gErr) throw gErr;
      const gymCfg = _internals.parseGymState(gRow?.value);
      const prizeTitle = String(body.prizeTitle || "").trim().slice(0, 80);
      if (prizeTitle) gymCfg.prizeTitle = prizeTitle;
      const rawTotal = clampInt(body.totalTarget, 4, 30, gymCfg.totalTarget);
      gymCfg.totalTarget = rawTotal % 2 === 0 ? rawTotal : rawTotal + 1;
      gymCfg.mode = body.mode === "carry" ? "carry" : "split";
      await _internals.upsertSetting(sb, "gacha_gym_state", gymCfg);
      return json(200, await listAdminGacha(sb));
    }

    if (op === "startNewGymRound") {
      const { data: gRow, error: gErr } = await sb.from("hr_app_settings").select("value").eq("key", "gacha_gym_state").maybeSingle();
      if (gErr) throw gErr;
      const gymCfg = _internals.parseGymState(gRow?.value);
      gymCfg.round += 1;
      const prizeTitle = String(body.prizeTitle || "").trim().slice(0, 80);
      if (prizeTitle) gymCfg.prizeTitle = prizeTitle;
      await _internals.upsertSetting(sb, "gacha_gym_state", gymCfg);

      await _internals.sendGentlePush(
        sb,
        `🏋️ 第 ${gymCfg.round} 輪雙人做 Gym 挑戰開始！`,
        `今輪特別大獎：「${gymCfg.prizeTitle}」（目標 ${gymCfg.totalTarget} 次），一齊向中間進發 💪`,
        "/gacha.html?tab=gym"
      );
      return json(200, await listAdminGacha(sb));
    }

    return json(400, { error: `未知操作：${op}` });
  } catch (err) {
    console.error("gacha-admin error:", err);
    return json(500, { error: err.message || "伺服器錯誤" });
  }
};
