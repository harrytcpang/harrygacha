const { getSupabase } = require("./_supabase");
const { deliver, withTags, checkPassword } = require("./_notices");
const { listDateFrequencies, isValidRepeat } = require("./dates");

// Admin 後台（全部要 ADMIN_PASSWORD）：{ password, op, ... }
//   list                                   → 所有公告（連封存、過期）+ 標籤 + 模板 + 有冇自訂 icon
//   update { id, title, body, url, expiresAt, pinned, tagId, resend }
//   pin { id, pinned } · archive { id, archived } · delete { id }
//   saveTag { tag:{id?,name,color,auto_archive} } · deleteTag { id }
//   saveTemplate { template:{id?,name,title,body,url,tag_id} } · deleteTemplate { id }
//   setIcon { icons:{ "180": b64, "192": b64, "512": b64 } } · resetIcon
//   deleteSub { id }                       → 刪走一部已訂閱裝置（佢唔會再收到通知）

class BadInput extends Error {}

const ok = (obj = {}) => ({ statusCode: 200, body: JSON.stringify({ ok: true, ...obj }) });

function must(cond, msg) {
  if (!cond) throw new BadInput(msg);
}

function dbErr(e) {
  if (e && e.code === "23505") return new BadInput("已經有同名嘅項目");
  return e;
}

const ICON_SIZES = ["180", "192", "512"];

function pushService(endpoint = "") {
  try {
    const host = new URL(endpoint).host;
    if (host.endsWith("push.apple.com")) return "Apple";
    if (host.endsWith("googleapis.com")) return "Google";
    if (host.endsWith("mozilla.com")) return "Mozilla";
    if (host.endsWith("windows.com")) return "Microsoft";
    return host;
  } catch (e) {
    return "?";
  }
}

const ops = {
  async list(sb) {
    const [n, t, tp, icon, subs, dc, idates, freqs] = await Promise.all([
      sb.from("hr_notices").select("*").order("created_at", { ascending: false }).limit(500),
      sb.from("hr_notice_tags").select("*").order("sort").order("id"),
      sb.from("hr_notice_templates").select("*").order("sort").order("id"),
      sb.from("hr_app_settings").select("key, updated_at").eq("key", "icon_192"),
      sb.from("hr_push_subscriptions").select("id, name, device, endpoint, created_at, updated_at").order("updated_at", { ascending: false }),
      sb.from("date_categories").select("*").order("sort").order("id"),
      sb.from("important_dates").select("*").eq("archived", false).order("target_date", { ascending: true }).limit(300),
      listDateFrequencies(sb),
    ]);
    for (const r of [n, t, tp, icon, subs]) if (r.error) throw r.error;
    return ok({
      notices: await withTags(sb, n.data || []),
      tags: t.data || [],
      templates: tp.data || [],
      dateCategories: dc.error ? [] : (dc.data || []),
      dateFrequencies: freqs || [],
      importantDates: idates.error ? [] : (idates.data || []),
      iconUpdatedAt: icon.data && icon.data[0] ? icon.data[0].updated_at : null,
      // 唔俾成條 endpoint（入面有推送用嘅 token），淨係話係邊間推送服務
      subs: (subs.data || []).map((s) => ({
        id: s.id,
        name: s.name,
        device: s.device,
        created_at: s.created_at,
        updated_at: s.updated_at,
        service: pushService(s.endpoint),
      })),
    });
  },

  async update(sb, p) {
    must(p.id, "missing id");
    must(p.title && p.body, "標題同內容唔可以留空");
    must(!p.expiresAt || !isNaN(Date.parse(p.expiresAt)), "有效期唔啱");
    const { data: cur, error: cErr } = await sb.from("hr_notices").select("*").eq("id", p.id).single();
    must(!cErr && cur, "搵唔到呢條公告");

    const row = {
      title: p.title,
      body: p.body,
      url: p.url || null,
      expires_at: p.expiresAt || null,
      pinned: !!p.pinned,
      tag_id: p.tagId || null,
      updated_at: new Date().toISOString(),
    };
    const { error } = await sb.from("hr_notices").update(row).eq("id", p.id);
    if (error) throw error;

    let push = null;
    if (p.resend) push = await deliver(sb, { ...cur, ...row, id: cur.id });
    return ok({ push });
  },

  async pin(sb, p) {
    const { error } = await sb.from("hr_notices").update({ pinned: !!p.pinned }).eq("id", p.id);
    if (error) throw error;
    return ok();
  },

  async archive(sb, p) {
    const row = p.archived
      ? { archived: true, archived_at: new Date().toISOString(), pinned: false }
      : { archived: false, archived_at: null };
    const { error } = await sb.from("hr_notices").update(row).eq("id", p.id);
    if (error) throw error;
    return ok();
  },

  async delete(sb, p) {
    const { error } = await sb.from("hr_notices").delete().eq("id", p.id);
    if (error) throw error;
    return ok();
  },

  async saveTag(sb, p) {
    const t = p.tag || {};
    const name = String(t.name || "").trim();
    must(name && [...name].length <= 20, "標籤名要 1–20 個字");
    must(/^#[0-9a-fA-F]{6}$/.test(t.color || ""), "顏色唔啱");
    const row = { name, color: t.color, auto_archive: !!t.auto_archive };
    const q = t.id ? sb.from("hr_notice_tags").update(row).eq("id", t.id) : sb.from("hr_notice_tags").insert(row);
    const { error } = await q;
    if (error) throw dbErr(error);
    return ok();
  },

  async deleteTag(sb, p) {
    // 公告同模板嘅 tag_id 會自動變 null（on delete set null）
    const { error } = await sb.from("hr_notice_tags").delete().eq("id", p.id);
    if (error) throw error;
    return ok();
  },

  async saveDateCategory(sb, p) {
    const c = p.category || {};
    const name = String(c.name || "").trim();
    const emoji = String(c.emoji || "📌").trim() || "📌";
    const color = /^#[0-9a-fA-F]{6}$/.test(c.color || "") ? c.color : "#2563eb";
    must(name && [...name].length <= 20, "分類名要 1–20 個字");
    const row = { name, emoji, color };
    const q = c.id ? sb.from("date_categories").update(row).eq("id", c.id) : sb.from("date_categories").insert(row);
    const { error } = await q;
    if (error) throw dbErr(error);
    return ok();
  },

  async deleteDateCategory(sb, p) {
    must(p.id, "missing id");
    const { error } = await sb.from("date_categories").delete().eq("id", p.id);
    if (error) throw error;
    return ok();
  },

  async saveDateFrequencies(sb, p) {
    const list = Array.isArray(p.frequencies) ? p.frequencies : [];
    const cleaned = [];
    const seen = new Set();
    for (const item of list) {
      const code = String((item && item.code) || "").trim();
      const label = String((item && item.label) || "").trim();
      must(isValidRepeat(code), `週期格式唔啱：${code}`);
      must(label && [...label].length <= 30, "週期名稱要 1–30 個字");
      if (!seen.has(code)) {
        seen.add(code);
        cleaned.push({ code, label });
      }
    }
    must(cleaned.length > 0, "至少保留 1 個週期選項");
    const { error } = await sb.from("app_settings").upsert(
      { key: "date_frequencies", value: JSON.stringify(cleaned), updated_at: new Date().toISOString() },
      { onConflict: "key" }
    );
    if (error) throw error;
    return ok({ dateFrequencies: cleaned });
  },

  async saveImportantDate(sb, p) {
    const d = p.item || {};
    const title = String(d.title || "").trim();
    const category = String(d.category || "Bills").trim();
    const target_date = String(d.target_date || "").trim();
    const repeat = String(d.repeat || "none").trim();
    must(title && [...title].length <= 60, "名稱要 1–60 個字");
    must(/^\d{4}-\d{2}-\d{2}$/.test(target_date), "日期格式要 YYYY-MM-DD");
    must(isValidRepeat(repeat), `無效週期：${repeat}`);
    const leadRaw = Array.isArray(d.lead_days)
      ? d.lead_days
      : String(d.lead_days || "7,3,1,0").split(",");
    const lead_days = leadRaw.map((x) => parseInt(String(x).trim(), 10)).filter((n) => !isNaN(n) && n >= 0);
    const row = {
      title,
      category,
      target_date,
      repeat,
      lead_days: lead_days.length ? lead_days : [7, 3, 1, 0],
      note: String(d.note || "").trim(),
      updated_at: new Date().toISOString(),
    };
    const q = d.id
      ? sb.from("important_dates").update(row).eq("id", Number(d.id))
      : sb.from("important_dates").insert({ ...row, created_by: "Admin" });
    const { error } = await q;
    if (error) {
      if (error.code === "23514" && String(error.message || "").includes("repeat")) {
        throw new BadInput("資料庫仲鎖住舊版 repeat 限制！請去 Supabase Run：alter table important_dates drop constraint if exists important_dates_repeat_check;");
      }
      throw dbErr(error);
    }
    return ok();
  },

  async deleteImportantDate(sb, p) {
    must(p.id, "missing id");
    const { error } = await sb.from("important_dates").update({ archived: true, updated_at: new Date().toISOString() }).eq("id", Number(p.id));
    if (error) throw error;
    return ok();
  },

  async saveTemplate(sb, p) {
    const t = p.template || {};
    const name = String(t.name || "").trim();
    must(name && [...name].length <= 30, "模板名要 1–30 個字");
    const row = {
      name,
      title: String(t.title || ""),
      body: String(t.body || ""),
      url: t.url || null,
      tag_id: t.tag_id || null,
    };
    const q = t.id ? sb.from("hr_notice_templates").update(row).eq("id", t.id) : sb.from("hr_notice_templates").insert(row);
    const { error } = await q;
    if (error) throw dbErr(error);
    return ok();
  },

  async deleteTemplate(sb, p) {
    const { error } = await sb.from("hr_notice_templates").delete().eq("id", p.id);
    if (error) throw error;
    return ok();
  },

  async deleteSub(sb, p) {
    must(p.id, "missing id");
    const { error } = await sb.from("hr_push_subscriptions").delete().eq("id", p.id);
    if (error) throw error;
    return ok();
  },

  async setIcon(sb, p) {
    const icons = p.icons || {};
    for (const s of ICON_SIZES) {
      must(typeof icons[s] === "string" && /^[A-Za-z0-9+/=]+$/.test(icons[s]), "icon 資料唔齊");
      must(icons[s].length < 1500000, "icon 太大");
    }
    const now = new Date().toISOString();
    const rows = ICON_SIZES.map((s) => ({ key: "icon_" + s, value: icons[s], updated_at: now }));
    const { error } = await sb.from("hr_app_settings").upsert(rows, { onConflict: "key" });
    if (error) throw error;
    return ok();
  },

  async resetIcon(sb) {
    const { error } = await sb.from("hr_app_settings").delete().in("key", ICON_SIZES.map((s) => "icon_" + s));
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
