// 思思後台專屬 — 俊俊扭蛋機獎池、思思加碼送幣 & 「必中秘密驚喜蛋」管理 API（需 ADMIN_PASSWORD）
const { getSupabase } = require("./_supabase");
const { checkPassword } = require("./_notices");
const { _internals } = require("./gacha-api");

const ALLOWED_RARITIES = new Set(["common", "rare", "epic", "legendary"]);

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
  const [state, secretRes] = await Promise.all([
    _internals.fetchFullState(sb, new Date(), { includePrizes: true }),
    sb
      .from("hr_gacha_secret_eggs")
      .select("*")
      .order("consumed_at", { ascending: true, nullsFirst: true })
      .order("created_at", { ascending: true })
      .limit(50),
  ]);
  if (secretRes.error) throw secretRes.error;
  return {
    ok: true,
    coins: state.coins,
    unusedVoucherCount: state.unusedVoucherCount,
    fuseLegendaryPct: state.fuseLegendaryPct ?? 5,
    rateUp: state.rateUp,
    prizes: state.prizes,
    vouchers: state.vouchers.slice(0, 30),
    ledger: state.ledger.slice(0, 20),
    brush: state.brush,
    secretEggs: secretRes.data || [],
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

    // 1. 思思偷塞一粒「必中秘密驚喜蛋」（俊俊下一次扭蛋自動抽出，佢唔會見到任何設定）
    if (op === "queueSecretEgg") {
      const title = String(body.title || "").trim().slice(0, 80);
      if (!title) return json(400, { error: "請填寫驚喜蛋名稱" });
      const emoji = String(body.emoji || "💝").trim().slice(0, 16) || "💝";
      const rarity = ALLOWED_RARITIES.has(body.rarity) ? body.rarity : "legendary";
      const description = String(body.description || "").trim().slice(0, 200);
      const note = String(body.note || "").trim().slice(0, 140);
      const prizeId = body.prizeId ? Number(body.prizeId) : null;

      const { error } = await sb.from("hr_gacha_secret_eggs").insert({
        prize_id: Number.isFinite(prizeId) ? prizeId : null,
        title,
        emoji,
        rarity,
        description,
        note,
      });
      if (error) throw error;
      return json(200, await listAdminGacha(sb));
    }

    // 2. 取消尚未抽出嘅秘密驚喜蛋
    if (op === "deleteSecretEgg") {
      const id = Number(body.id);
      if (!Number.isFinite(id)) return json(400, { error: "無效編號" });
      const { error } = await sb
        .from("hr_gacha_secret_eggs")
        .delete()
        .eq("id", id)
        .is("consumed_at", null);
      if (error) throw error;
      return json(200, await listAdminGacha(sb));
    }

    // 3. 思思愛心送扭蛋幣（＋自動推播俾俊俊）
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

    // 4. 獎池管理（新增／修改／開關／刪除）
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

    // 4B. 獎池排序（同步更新前台圖鑑 No.001.. 順序）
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

    // 5. 自訂刷牙計時器總秒數（自動除 4 俾左上／右上／左下／右下，存於 hr_app_settings）
    if (op === "saveBrushTimer") {
      const seconds = clampInt(body.seconds, 20, 600, 120);
      const { error } = await sb.from("hr_app_settings").upsert(
        {
          key: "brush_timer_sec",
          value: String(seconds),
          updated_at: new Date().toISOString(),
        },
        { onConflict: "key" }
      );
      if (error) throw error;
      return json(200, await listAdminGacha(sb));
    }

    // 6. 返還／加贈本月保護盾
    if (op === "grantShield") {
      const person = _internals.normalizePerson(body.person);
      const delta = clampInt(body.delta, -5, 5, 1);
      const effDate = _internals.resolveBrushTarget({ slotRaw: "auto" }).dateStr;
      const monthKey = `${person}:${effDate.slice(0, 7)}`;

      const { data: curRow } = await sb
        .from("hr_app_settings")
        .select("value")
        .eq("key", "brush_bonus_shields")
        .maybeSingle();
      let map = {};
      try {
        const parsed = JSON.parse((curRow && curRow.value) || "{}");
        if (parsed && typeof parsed === "object") map = parsed;
      } catch (_) {}

      const nextVal = Math.max(0, Math.min(10, (Number(map[monthKey]) || 0) + delta));
      map[monthKey] = nextVal;

      const { error } = await sb.from("hr_app_settings").upsert(
        {
          key: "brush_bonus_shields",
          value: JSON.stringify(map),
          updated_at: new Date().toISOString(),
        },
        { onConflict: "key" }
      );
      if (error) throw error;
      return json(200, await listAdminGacha(sb));
    }

    // 7. 清除某人本月已標記嘅保護盾日期
    if (op === "clearMonthShields") {
      const person = _internals.normalizePerson(body.person);
      const effDate = _internals.resolveBrushTarget({ slotRaw: "auto" }).dateStr;
      const monthPrefix = effDate.slice(0, 7);
      const { error } = await sb
        .from("brush_logs")
        .update({ shielded_at: null, updated_at: new Date().toISOString() })
        .eq("person", person)
        .gte("brush_date", `${monthPrefix}-01`)
        .lte("brush_date", `${monthPrefix}-31`);
      if (error) throw error;
      return json(200, await listAdminGacha(sb));
    }

    // 8. 修改「3 合 1 進化合成」暴擊跳級機率
    if (op === "saveFuseRate") {
      const pct = clampInt(body.legendaryPct, 0, 100, 5);
      const { error } = await sb.from("hr_app_settings").upsert(
        {
          key: "gacha_fuse_legendary_pct",
          value: String(pct),
          updated_at: new Date().toISOString(),
        },
        { onConflict: "key" }
      );
      if (error) throw error;
      return json(200, await listAdminGacha(sb));
    }

    // 9. 修改「刷牙月結 3 級稱號」門檻 % 與稱號名
    if (op === "saveBrushTiers") {
      const tiers = _internals.normalizeBrushTiers(body.tiers);
      const { error } = await sb.from("hr_app_settings").upsert(
        {
          key: "brush_tiers",
          value: JSON.stringify(tiers),
          updated_at: new Date().toISOString(),
        },
        { onConflict: "key" }
      );
      if (error) throw error;
      return json(200, await listAdminGacha(sb));
    }

    // 10. 開關／設定限時「紫金雙倍 UP 活動卡池」
    if (op === "saveRateUp") {
      const active = Boolean(body.active);
      const title = String(body.title || "").trim().slice(0, 60) || "🔥 俊俊開工加油・限時紫金雙倍 UP！";
      const description = String(body.description || "").trim().slice(0, 120);
      const multRaw = Number(body.multiplier);
      const multiplier = Number.isFinite(multRaw) ? Math.max(1, Math.min(5, Math.round(multRaw * 10) / 10)) : 2;
      const endsAt = /^\d{4}-\d{2}-\d{2}$/.test(String(body.endsAt || "").trim()) ? String(body.endsAt).trim() : "";
      const { error } = await sb.from("hr_app_settings").upsert(
        {
          key: "gacha_rate_up",
          value: JSON.stringify({ active, title, description, multiplier, endsAt }),
          updated_at: new Date().toISOString(),
        },
        { onConflict: "key" }
      );
      if (error) throw error;
      return json(200, await listAdminGacha(sb));
    }

    return json(400, { error: `未知操作：${op}` });
  } catch (err) {
    console.error("gacha-admin error:", err);
    return json(500, { error: err.message || "伺服器錯誤" });
  }
};
