const { getSupabase } = require("./_supabase");
const { hkToday, diffDays, isYmd, activeItems, recentLogs } = require("./_food");
const { getShopBundles } = require("./food");

// 用戶頁「🍱 雪櫃糧食 ＋ 🛒 買餸清單 ＋ 懶人包」跨機同步 API：
//   { op: "eaten" | "discarded", id, by }   → 數量減 1；如減到 0，自動加返去跨機買餸清單！
//   { op: "undo", logId, autoShopId? }      → 撳錯咗，還原食物數量（並撤回自動加嘅買餸項）
//   { op: "save_item", item:{...} }         → 直接喺用戶頁入貨或修改現存食物
//   { op: "bulk_add", items:[...], shopIds:[...] } → 買餸單已買項目一鍵入雪櫃並清走已買項
//   { op: "delete_item", id }               → 刪除入錯嘅食物
//   { op: "shop_add", name / names, by, note } → 跨機新增買餸項（或一鍵加懶人包）
//   { op: "shop_toggle", id, done }         → 跨機剔／取消剔買餸項
//   { op: "shop_delete", id }               → 跨機刪除買餸項
//   { op: "shop_clear_done" }               → 跨機清除所有已買項
//   { op: "save_bundles", bundles:[...] }   → 跨機儲存自訂買餸懶人包（app_settings）
async function state(sb) {
  const today = hkToday();
  const [items, logs, catRes, shopRes, bundles] = await Promise.all([
    activeItems(sb, today),
    recentLogs(sb, 40),
    sb.from("food_catalog").select("*").order("sort").order("id"),
    sb.from("shopping_list").select("*").order("done", { ascending: true }).order("created_at", { ascending: false }).limit(200),
    getShopBundles(sb),
  ]);
  return {
    today,
    items,
    logs,
    catalog: catRes.data || [],
    shop: shopRes.error ? [] : (shopRes.data || []),
    shopSynced: !shopRes.error,
    bundles,
  };
}

const reply = (code, obj) => ({
  statusCode: code,
  headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  body: JSON.stringify(obj),
});

function sanitizeItem(it, today) {
  const name = String(it?.name || "").trim().slice(0, 40);
  if (!name) throw new Error("食物名唔可以留空");
  const emoji = String(it?.emoji || "🍽️").trim().slice(0, 8) || "🍽️";
  const category = String(it?.category || "其他").trim().slice(0, 20) || "其他";
  const storage = String(it?.storage || "雪櫃").trim().slice(0, 10) || "雪櫃";
  const qty = Math.round(Number(it?.qty ?? 1));
  if (!Number.isFinite(qty) || qty < 0 || qty > 999) throw new Error("數量要係 0–999");
  const bought_on = isYmd(it?.bought_on) ? it.bought_on : today;
  if (!isYmd(it?.expires_on)) throw new Error("請揀過期日");
  if (it.expires_on < bought_on) throw new Error("過期日唔可以早過買嘅日子");
  return {
    name,
    emoji,
    category,
    storage,
    catalog_id: it?.catalog_id ? Number(it.catalog_id) : null,
    qty,
    bought_on,
    expires_on: it.expires_on,
    note: String(it?.note || "").trim().slice(0, 100) || null,
  };
}

const ALLOWED_STORES = new Set(["超市", "街市", "Donki", "網購"]);
function inferStore(name, given) {
  if (given && ALLOWED_STORES.has(String(given).trim())) return String(given).trim();
  const s = String(name || "").toLowerCase();
  if (["肥牛","牛五花","豚肉","響鈴","烏冬","燒肉醬","湯底","三文魚","刺生","壽司","芝士腸"].some((k) => s.includes(k))) return "Donki";
  if (["廁紙","紙巾","廚房紙","洗潔精","洗衣","垃圾袋","沐浴露","洗頭水"].some((k) => s.includes(k))) return "網購";
  if (["菜心","白菜","生菜","娃娃菜","排骨","瘦肉","豬肉","雞件","魚","蝦","蜆","番茄","蕃茄","蘋果","雪梨","蔥","芫荽"].some((k) => s.includes(k))) return "街市";
  return "超市";
}

async function addShopItemIfNotExists(sb, { name, store = "", addedBy = "", note = "" }) {
  const cleanName = String(name || "").trim().slice(0, 80);
  if (!cleanName) return { added: false, row: null };
  const { data: dup, error: dErr } = await sb
    .from("shopping_list")
    .select("id")
    .eq("done", false)
    .ilike("name", cleanName)
    .limit(1);
  if (dErr) return { added: false, row: null, err: dErr };
  if (dup && dup.length > 0) return { added: false, row: dup[0], duplicate: true };
  const rowPayload = {
    name: cleanName,
    done: false,
    store: inferStore(cleanName, store),
    added_by: String(addedBy || "").trim().slice(0, 24),
    note: String(note || "").trim().slice(0, 100),
  };
  let { data: inserted, error: iErr } = await sb.from("shopping_list").insert(rowPayload).select("*").single();
  if (iErr && String(iErr.message || "").includes("store")) {
    delete rowPayload.store;
    ({ data: inserted, error: iErr } = await sb.from("shopping_list").insert(rowPayload).select("*").single());
  }
  if (iErr) return { added: false, row: null, err: iErr };
  return { added: true, row: inserted };
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: "Method Not Allowed" };
  }

  let p;
  try {
    p = JSON.parse(event.body || "{}");
  } catch (_) {
    return reply(400, { error: "invalid json" });
  }

  try {
    const sb = getSupabase();
    const today = hkToday();

    // ==================== 跨機同步買餸清單操作 ====================
    if (p.op === "shop_add") {
      const names = Array.isArray(p.names) ? p.names : [p.name];
      let addedCount = 0;
      for (const n of names.slice(0, 30)) {
        const res = await addShopItemIfNotExists(sb, { name: n, store: p.store || "", addedBy: p.by || "", note: p.note || "" });
        if (res.err) throw res.err;
        if (res.added) addedCount += 1;
      }
      return reply(200, { ok: true, added: addedCount, state: await state(sb) });
    }

    if (p.op === "shop_set_store") {
      if (!p.id) return reply(400, { error: "missing id" });
      const store = ALLOWED_STORES.has(String(p.store || "").trim()) ? String(p.store).trim() : "超市";
      const { error } = await sb
        .from("shopping_list")
        .update({ store, updated_at: new Date().toISOString() })
        .eq("id", Number(p.id));
      if (error) throw error;
      return reply(200, { ok: true, state: await state(sb) });
    }

    if (p.op === "shop_toggle") {
      if (!p.id) return reply(400, { error: "missing id" });
      const { error } = await sb
        .from("shopping_list")
        .update({ done: Boolean(p.done), updated_at: new Date().toISOString() })
        .eq("id", Number(p.id));
      if (error) throw error;
      return reply(200, { ok: true, state: await state(sb) });
    }

    if (p.op === "shop_delete") {
      if (!p.id) return reply(400, { error: "missing id" });
      const { error } = await sb.from("shopping_list").delete().eq("id", Number(p.id));
      if (error) throw error;
      return reply(200, { ok: true, state: await state(sb) });
    }

    if (p.op === "shop_clear_done") {
      const { error } = await sb.from("shopping_list").delete().eq("done", true);
      if (error) throw error;
      return reply(200, { ok: true, state: await state(sb) });
    }

    if (p.op === "save_bundles") {
      const raw = Array.isArray(p.bundles) ? p.bundles : [];
      const cleaned = raw
        .slice(0, 20)
        .map((b, idx) => {
          const name = String(b?.name || "").trim().slice(0, 32);
          const emoji = String(b?.emoji || "🛒").trim().slice(0, 8) || "🛒";
          const items = (Array.isArray(b?.items) ? b.items : String(b?.items || "").split(/[\n,，、]+/))
            .map((x) => String(x || "").trim().slice(0, 40))
            .filter(Boolean)
            .slice(0, 30);
          if (!name || !items.length) return null;
          return {
            id: String(b?.id || `b_${Date.now()}_${idx}`).slice(0, 32),
            emoji,
            name,
            items,
          };
        })
        .filter(Boolean);
      if (!cleaned.length) return reply(400, { error: "最少要保留 1 個懶人包呀！" });
      const { error } = await sb.from("app_settings").upsert(
        { key: "shop_bundles", value: JSON.stringify(cleaned), updated_at: new Date().toISOString() },
        { onConflict: "key" }
      );
      if (error) throw error;
      return reply(200, { ok: true, state: await state(sb) });
    }

    // ==================== 雪櫃糧食入貨與編輯 ====================
    if (p.op === "save_item") {
      const it = p.item || {};
      const row = sanitizeItem(it, today);
      if (it.id) {
        const { data: cur, error: cErr } = await sb.from("food_items").select("*").eq("id", Number(it.id)).single();
        if (cErr || !cur) return reply(404, { error: "搵唔到呢樣食物" });
        row.qty_initial = Math.max(cur.qty_initial || 1, row.qty, 1);
        row.updated_at = new Date().toISOString();
        row.status = row.qty > 0 ? "active" : "done";
        row.done_at = row.qty > 0 ? null : new Date().toISOString();
        const { error } = await sb.from("food_items").update(row).eq("id", Number(it.id));
        if (error) throw error;
      } else {
        if (row.qty < 1) return reply(400, { error: "入貨數量最少要 1" });
        const { error } = await sb.from("food_items").insert({ ...row, qty_initial: row.qty, status: "active" });
        if (error) throw error;
      }
      return reply(200, { ok: true, state: await state(sb) });
    }

    if (p.op === "bulk_add") {
      const rawList = Array.isArray(p.items) ? p.items : [];
      if (!rawList.length) return reply(400, { error: "未揀要入雪櫃嘅食物" });
      const rows = rawList.slice(0, 30).map((it) => {
        const r = sanitizeItem(it, today);
        return { ...r, qty: Math.max(1, r.qty), qty_initial: Math.max(1, r.qty), status: "active" };
      });
      const { error } = await sb.from("food_items").insert(rows);
      if (error) throw error;
      // Clear moved shopping list items from DB too!
      const shopIds = Array.isArray(p.shopIds) ? p.shopIds.map(Number).filter(Number.isFinite) : [];
      if (shopIds.length > 0) {
        await sb.from("shopping_list").delete().in("id", shopIds);
      }
      return reply(200, { ok: true, added: rows.length, state: await state(sb) });
    }

    if (p.op === "delete_item") {
      if (!p.id) return reply(400, { error: "missing id" });
      const { error } = await sb.from("food_items").delete().eq("id", Number(p.id));
      if (error) throw error;
      return reply(200, { ok: true, state: await state(sb) });
    }

    // ==================== 復原 & 消耗（用晒自動加買餸清單！） ====================
    if (p.op === "undo") {
      if (!p.logId) return reply(400, { error: "missing logId" });
      const { data: log, error } = await sb.from("food_log").select("*").eq("id", p.logId).single();
      if (error || !log) return reply(404, { error: "搵唔到呢個紀錄" });

      if (log.item_id) {
        const { data: it } = await sb.from("food_items").select("*").eq("id", log.item_id).single();
        if (it) {
          const { error: uErr } = await sb
            .from("food_items")
            .update({ qty: it.qty + log.qty, status: it.status === "done" ? "active" : it.status, done_at: null })
            .eq("id", it.id);
          if (uErr) throw uErr;
        }
      }
      if (p.autoShopId) {
        await sb.from("shopping_list").delete().eq("id", Number(p.autoShopId));
      }
      const { error: dErr } = await sb.from("food_log").delete().eq("id", log.id);
      if (dErr) throw dErr;
      return reply(200, { ok: true, state: await state(sb) });
    }

    if (p.op !== "eaten" && p.op !== "discarded") return reply(400, { error: "unknown op" });
    if (!p.id) return reply(400, { error: "missing id" });

    const { data: it, error } = await sb.from("food_items").select("*").eq("id", p.id).single();
    if (error || !it) return reply(404, { error: "搵唔到呢樣食物" });
    if (it.status !== "active" || it.qty <= 0) return reply(400, { error: "呢樣已經冇晒" });

    const left = it.qty - 1;
    const { error: uErr } = await sb
      .from("food_items")
      .update(left > 0 ? { qty: left } : { qty: 0, status: "done", done_at: new Date().toISOString() })
      .eq("id", it.id);
    if (uErr) throw uErr;

    const { data: log, error: lErr } = await sb
      .from("food_log")
      .insert({
        item_id: it.id,
        name: it.name,
        emoji: it.emoji,
        action: p.op,
        qty: 1,
        by_name: p.by || null,
        on_date: today,
        expires_on: it.expires_on,
        days_over: diffDays(today, it.expires_on),
      })
      .select("*")
      .single();
    if (lErr) throw lErr;

    // 最後一件用晒（食晒／棄晒）→ 自動幫手加入跨機買餸清單，唔使自己手動再加！
    let autoAddedShop = false;
    let autoShopId = null;
    if (left === 0) {
      const shopAddRes = await addShopItemIfNotExists(sb, {
        name: it.name,
        addedBy: p.by || "自動補貨",
        note: p.op === "eaten" ? "雪櫃剛食晒" : "雪櫃剛棄晒",
      });
      if (shopAddRes.added && shopAddRes.row) {
        autoAddedShop = true;
        autoShopId = shopAddRes.row.id;
      }
    }

    return reply(200, { ok: true, log, left, autoAddedShop, autoShopId, state: await state(sb) });
  } catch (e) {
    console.error(e);
    return reply(500, { error: e.message });
  }
};
