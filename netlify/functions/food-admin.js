const { getSupabase } = require("./_supabase");
const { checkPassword } = require("./_notices");
const { hkToday, diffDays, isYmd } = require("./_food");

// Admin「🍱 糧食」（全部要 ADMIN_PASSWORD）：{ password, op, ... }
//   list                                         → 所有食物（現存、食晒、封存）+ 紀錄 + 糧食資料庫
//   saveItem { item:{id?, name, emoji, category, storage, catalog_id, qty, bought_on, expires_on, note} }
//   archiveItem { id, archived } · deleteItem { id } · deleteLog { id }
//   saveCatalog { entry:{id?, name, emoji, category, storage, default_days} } · deleteCatalog { id }

class BadInput extends Error {}
const ok = (obj = {}) => ({ statusCode: 200, body: JSON.stringify({ ok: true, ...obj }) });
function must(cond, msg) {
  if (!cond) throw new BadInput(msg);
}
function dbErr(e) {
  if (e && e.code === "23505") return new BadInput("已經有同名嘅項目");
  return e;
}
function text(v, label, max, required = true) {
  const s = String(v == null ? "" : v).trim();
  if (required) must(s, `${label}唔可以留空`);
  must([...s].length <= max, `${label}太長（最多 ${max} 個字）`);
  return s || null;
}

const ops = {
  async list(sb) {
    const [items, logs, catalog] = await Promise.all([
      sb.from("food_items").select("*").order("expires_on", { ascending: true }).limit(500),
      sb.from("food_log").select("*").order("created_at", { ascending: false }).limit(500),
      sb.from("food_catalog").select("*").order("sort").order("id"),
    ]);
    for (const r of [items, logs, catalog]) if (r.error) throw r.error;
    const today = hkToday();
    return ok({
      today,
      items: (items.data || []).map((it) => ({ ...it, days_left: diffDays(it.expires_on, today) })),
      logs: logs.data || [],
      catalog: catalog.data || [],
    });
  },

  async saveItem(sb, p) {
    const it = p.item || {};
    const qty = Number(it.qty);
    must(Number.isInteger(qty) && qty >= 0 && qty <= 999, "數量要係 0–999 嘅整數");
    must(isYmd(it.bought_on), "買咗日期唔啱");
    must(isYmd(it.expires_on), "過期日唔啱");
    must(it.expires_on >= it.bought_on, "過期日唔可以早過買嘅日子");

    const row = {
      name: text(it.name, "食物名", 40),
      emoji: text(it.emoji || "🍽️", "Emoji", 8),
      category: text(it.category, "分類", 20, false),
      storage: text(it.storage, "放邊度", 10, false),
      catalog_id: it.catalog_id || null,
      qty,
      bought_on: it.bought_on,
      expires_on: it.expires_on,
      note: text(it.note, "備註", 100, false),
    };

    if (it.id) {
      const { data: cur, error: cErr } = await sb.from("food_items").select("*").eq("id", it.id).single();
      must(!cErr && cur, "搵唔到呢樣食物");
      row.qty_initial = Math.max(cur.qty_initial, qty, 1);
      row.updated_at = new Date().toISOString();
      // 數量改返做 0 以上而之前已經食晒，就放返入現存；改做 0 就當食晒
      if (cur.status !== "archived") {
        row.status = qty > 0 ? "active" : "done";
        row.done_at = qty > 0 ? null : cur.done_at || new Date().toISOString();
      }
      const { error } = await sb.from("food_items").update(row).eq("id", it.id);
      if (error) throw dbErr(error);
    } else {
      must(qty >= 1, "數量最少要 1");
      const { error } = await sb.from("food_items").insert({ ...row, qty_initial: qty, status: "active" });
      if (error) throw dbErr(error);
    }
    return ok();
  },

  async archiveItem(sb, p) {
    must(p.id, "missing id");
    const { data: cur, error: cErr } = await sb.from("food_items").select("*").eq("id", p.id).single();
    must(!cErr && cur, "搵唔到呢樣食物");
    const row = p.archived
      ? { status: "archived", archived_at: new Date().toISOString() }
      : { status: cur.qty > 0 ? "active" : "done", archived_at: null };
    const { error } = await sb.from("food_items").update(row).eq("id", p.id);
    if (error) throw error;
    return ok();
  },

  async deleteItem(sb, p) {
    must(p.id, "missing id");
    // 紀錄會留低（item_id 變 null）
    const { error } = await sb.from("food_items").delete().eq("id", p.id);
    if (error) throw error;
    return ok();
  },

  async deleteLog(sb, p) {
    must(p.id, "missing id");
    const { error } = await sb.from("food_log").delete().eq("id", p.id);
    if (error) throw error;
    return ok();
  },

  async saveCatalog(sb, p) {
    const e = p.entry || {};
    const days = e.default_days === "" || e.default_days == null ? null : Number(e.default_days);
    must(days === null || (Number.isInteger(days) && days >= 1 && days <= 3650), "預設日數要係 1–3650，或者留空（跟包裝日期）");
    const row = {
      name: text(e.name, "食物名", 40),
      emoji: text(e.emoji || "🍽️", "Emoji", 8),
      category: text(e.category, "分類", 20),
      storage: text(e.storage || "雪櫃", "放邊度", 10),
      default_days: days,
    };
    const q = e.id
      ? sb.from("food_catalog").update(row).eq("id", e.id)
      : sb.from("food_catalog").insert({ ...row, sort: 1000 });
    const { error } = await q;
    if (error) throw dbErr(error);
    return ok();
  },

  async deleteCatalog(sb, p) {
    must(p.id, "missing id");
    // 用過呢個資料嘅食物唔會受影響（catalog_id 變 null）
    const { error } = await sb.from("food_catalog").delete().eq("id", p.id);
    if (error) throw error;
    return ok();
  },
};

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: "Method Not Allowed" };
  }

  let payload;
  try {
    payload = JSON.parse(event.body || "{}");
  } catch (e) {
    return { statusCode: 400, body: JSON.stringify({ error: "invalid json" }) };
  }

  const denied = checkPassword(payload.password);
  if (denied) return denied;

  const fn = ops[payload.op];
  if (!fn) return { statusCode: 400, body: JSON.stringify({ error: "unknown op" }) };

  try {
    return await fn(getSupabase(), payload);
  } catch (e) {
    if (e instanceof BadInput) return { statusCode: 400, body: JSON.stringify({ error: e.message }) };
    console.error(e);
    return { statusCode: 500, body: JSON.stringify({ error: e.message }) };
  }
};
