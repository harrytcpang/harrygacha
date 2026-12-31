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
  const state = await _internals.fetchFullState(sb, new Date(), {
    includePrizes: true,
    includeScratchPool: true,
    includeAdmin: true,
  });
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
    wishes: state.wishes || [],
    secretNotes: state.secretNotes || { lastIdx: -1, notes: [] },
    festival: state.festival || { active: false, label: "🎂 生日限定", theme: "rose" },
    stampGate: state.stampGate || { active: true, rate: 50, challenges: [] },
    mood: state.mood || null,
    rigNext: state.rigNext || { gachaPrizeId: null, scratchPoolId: null },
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
        `今輪「🎁 神秘大獎」已就緒（目標 ${gymCfg.totalTarget} 次），達標即揭曉 💪`,
        "/gacha.html?tab=gym"
      );
      return json(200, await listAdminGacha(sb));
    }

    // 7. 思思秘密打氣紙條句子庫 CRUD（獨立儲存，完全唔影響刮刮卡抽獎機率）
    if (op === "saveSecretNotes") {
      const incoming = Array.isArray(body.notes) ? body.notes : [];
      const clean = incoming.map((x) => String(x || "").trim().slice(0, 140)).filter(Boolean).slice(0, 60);
      if (!clean.length) return json(400, { error: "句子庫最少要保留 1 句打氣說話呀～" });
      const { data: nRow, error: nErr } = await sb.from("hr_app_settings").select("value").eq("key", "gacha_secret_notes").maybeSingle();
      if (nErr) throw nErr;
      const cur = _internals.parseSecretNotes(nRow?.value);
      const nextLast = cur.lastIdx >= clean.length ? -1 : cur.lastIdx;
      await _internals.upsertSetting(sb, "gacha_secret_notes", { lastIdx: nextLast, notes: clean });
      return json(200, await listAdminGacha(sb));
    }

    // 8. 節日限定主題設定（方案 B：全站換裝＋只有活動期間新抽嘅券永久蓋上獨立限定卡面）
    if (op === "saveFestivalTheme") {
      const active = Boolean(body.active);
      const theme = ["rose", "gold", "ice", "xmas"].includes(body.theme) ? body.theme : "rose";
      const label = String(body.label || "🎂 生日限定").trim().slice(0, 24) || "🎂 生日限定";
      await _internals.upsertSetting(sb, "gacha_festival_theme", { active, label, theme });
      return json(200, await listAdminGacha(sb));
    }

    // 9. 蓋章兌換・思思隨機搞怪通關設定
    if (op === "saveStampGate") {
      const active = Boolean(body.active);
      const rate = clampInt(body.rate, 0, 100, 50);
      const rawList = Array.isArray(body.challenges) ? body.challenges : [];
      const challenges = rawList.map((x) => String(x || "").trim().slice(0, 120)).filter(Boolean).slice(0, 40);
      await _internals.upsertSetting(sb, "gacha_stamp_gate", { active, rate, challenges });
      return json(200, await listAdminGacha(sb));
    }

    // 10. 悄悄指定下次必中（🥚 扭蛋 / 🃏 刮刮卡，中完一次即自動清除）
    if (op === "setRigNext") {
      const target = String(body.target || "").trim();
      if (!["gacha", "scratch"].includes(target)) return json(400, { error: "無效指定目標" });
      const rawId = body.id == null || body.id === "" ? null : Number(body.id);
      const cleanId = rawId && Number.isFinite(rawId) && rawId > 0 ? Math.round(rawId) : null;

      const { data: rRow, error: rErr } = await sb.from("hr_app_settings").select("value").eq("key", "gacha_rig_next").maybeSingle();
      if (rErr) throw rErr;
      const cur = _internals.parseRigNext(rRow?.value);
      if (target === "gacha") cur.gachaPrizeId = cleanId;
      else cur.scratchPoolId = cleanId;
      await _internals.upsertSetting(sb, "gacha_rig_next", cur);
      return json(200, await listAdminGacha(sb));
    }

    // 11. 偷睇俊俊心願許願箱（轉換成 Gym 大獎／扭蛋池／刮刮卡／直接送券 ＋ 標記實現／刪除）
    if (op === "toggleWishDone") {
      const id = Number(body.id);
      if (!Number.isFinite(id)) return json(400, { error: "無效心願編號" });
      const { error } = await sb.from("hr_gacha_wishes").update({ done: Boolean(body.done) }).eq("id", id);
      if (error) throw error;
      return json(200, await listAdminGacha(sb));
    }

    if (op === "deleteWish") {
      const id = Number(body.id);
      if (!Number.isFinite(id)) return json(400, { error: "無效心願編號" });
      const { error } = await sb.from("hr_gacha_wishes").delete().eq("id", id);
      if (error) throw error;
      return json(200, await listAdminGacha(sb));
    }

    if (op === "convertWish") {
      const id = Number(body.id);
      const mode = String(body.mode || "").trim();
      const force = Boolean(body.force);
      if (!Number.isFinite(id) || !["gym", "gacha", "scratch", "voucher"].includes(mode)) {
        return json(400, { error: "無效心願轉換參數" });
      }
      const { data: wish, error: wErr } = await sb.from("hr_gacha_wishes").select("*").eq("id", id).maybeSingle();
      if (wErr) throw wErr;
      if (!wish) return json(404, { error: "搵唔到呢個心願" });

      const targets = Array.isArray(wish.adopted_targets) ? [...wish.adopted_targets] : [];
      if (targets.includes(mode) && !force) {
        return json(409, { error: "呢個心願已經轉過落呢個獎勵啦，避免重複新增！" });
      }

      const rawText = String(wish.text || "").trim();
      const emojiMatch = rawText.match(/^\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*/u);
      const emoji = emojiMatch ? emojiMatch[0] : "🎁";
      const stripped = emojiMatch ? rawText.slice(emojiMatch[0].length).trim() : rawText;
      const safeSlice = (s, n) => Array.from(String(s || "")).slice(0, n).join("");
      const cleanTitle = safeSlice(stripped || rawText, 80);

      // Optimistic concurrency check on adopted_targets before performing side-effect inserts!
      const nextTargets = targets.includes(mode) ? [...targets] : [...targets, mode];
      const previewLabelMap = {
        gym: "已悄悄設為本輪 Gym 神秘大獎",
        gacha: "已悄悄加入扭蛋池（🟣 史詩）",
        scratch: "已悄悄加入刮刮卡池（權重 10）",
        voucher: "已直接送出心願兌換券",
      };
      const noteLabel = previewLabelMap[mode];
      const nextNote = safeSlice(wish.adopted_note ? `${wish.adopted_note}；${noteLabel}` : noteLabel, 120);
      const patch = { adopted_note: nextNote, adopted_targets: nextTargets };
      if (mode === "voucher") patch.done = true;

      let claimQuery = sb.from("hr_gacha_wishes").update(patch).eq("id", id);
      if (!force) {
        claimQuery = claimQuery.eq("adopted_note", wish.adopted_note || "");
      }
      const { data: claimedWish, error: claimErr } = await claimQuery.select("id").maybeSingle();
      if (claimErr) throw claimErr;
      if (!claimedWish) {
        return json(409, { error: "呢個心願剛剛已經處理咗，請重新整理再試！" });
      }

      if (mode === "gym") {
        const { data: gRow, error: gErr } = await sb.from("hr_app_settings").select("value").eq("key", "gacha_gym_state").maybeSingle();
        if (gErr) throw gErr;
        const gymCfg = _internals.parseGymState(gRow?.value);
        gymCfg.prizeTitle = safeSlice(rawText, 80);
        await _internals.upsertSetting(sb, "gacha_gym_state", gymCfg);
      } else if (mode === "gacha") {
        const { error: pErr } = await sb.from("hr_gacha_prizes").insert({
          title: cleanTitle,
          emoji,
          rarity: "epic",
          weight: 8,
          description: "思思悄悄將你嘅心願放咗入扭蛋池 ✨",
          active: true,
        });
        if (pErr) throw pErr;
      } else if (mode === "scratch") {
        const { error: sErr } = await sb.from("hr_gacha_scratch_pool").insert({
          emoji,
          title: cleanTitle,
          description: "思思悄悄實現心願嘅刮刮卡驚喜 💛",
          reward_type: "voucher",
          reward_value: 1,
          weight: 10,
          active: true,
        });
        if (sErr) throw sErr;
      } else if (mode === "voucher") {
        const hk = _internals.getHkNow(new Date());
        const code = _internals.makeVoucherCode(hk.dateStr, "WSH");
        const { data: fRow } = await sb.from("hr_app_settings").select("value").eq("key", "gacha_festival_theme").maybeSingle();
        const fest = _internals.parseFestivalTheme(fRow?.value);
        const { error: vErr } = await sb.from("hr_gacha_vouchers").insert({
          code,
          prize_id: null,
          title: cleanTitle,
          emoji,
          rarity: "epic",
          description: "思思偷偷睇到你許願箱直接送出嘅驚喜心願券 💛",
          note: "🔮 思思心願贈券",
          drawn_by: "思思",
          fest_tag: fest.active ? fest.label : "",
          fest_theme: fest.active ? fest.theme : "",
        });
        if (vErr) throw vErr;
        await _internals.sendGentlePush(
          sb,
          "🔮 思思悄悄實現咗你一個心願！",
          `已直接送出「${emoji} ${cleanTitle}」兌換券入你錢包，快去睇下 💛`,
          "/gacha.html?tab=vouchers",
          "Harry"
        );
      }

      return json(200, await listAdminGacha(sb));
    }

    return json(400, { error: `未知操作：${op}` });
  } catch (err) {
    console.error("gacha-admin error:", err);
    return json(500, { error: err.message || "伺服器錯誤" });
  }
};
