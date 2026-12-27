const { getSupabase } = require("./_supabase");
const { parseSharedText, normName } = require("./_spot_parser");

function parseBody(event) {
  if (!event.body) return {};
  const raw = event.isBase64Encoded ? Buffer.from(event.body, "base64").toString("utf8") : event.body;
  try {
    return JSON.parse(raw);
  } catch (e) {
    const params = new URLSearchParams(raw);
    const out = {};
    for (const [k, v] of params.entries()) out[k] = v;
    return out;
  }
}

function pickCI(obj, keys) {
  if (!obj || typeof obj !== "object") return undefined;
  const map = {};
  for (const [k, v] of Object.entries(obj)) map[k.toLowerCase()] = v;
  for (const k of keys) {
    if (map[k.toLowerCase()] !== undefined && map[k.toLowerCase()] !== "") return map[k.toLowerCase()];
  }
  return undefined;
}

const KIND_LABELS = { food: "🍽️ 搵食", movie: "🎬 睇戲", outing: "🗺️ 出街", overseas: "✈️ 外國庫" };
const STATUS_LABELS = { want: "📌 想試/想睇", love: "❤️ 超正必推", ok: "👍 OK", avoid: "💣 避雷" };

function formatPreviewLine(p) {
  const kLbl = KIND_LABELS[p.kind] || KIND_LABELS[p.scope] || "📌 收藏";
  if (p.scope === "overseas") {
    const meta = [p.area, ...(p.tags || []).map((t) => "#" + t)].filter(Boolean).join(" · ");
    return `${kLbl}｜${p.name}${meta ? `\n🌍 ${meta}` : ""}${p.addr ? `\n📍 ${p.addr}` : ""}`;
  }
  const meta = [p.area && p.area !== "—" ? p.area : "", p.category && p.category !== "其他" ? p.category : "", p.budget].filter(Boolean).join(" · ");
  return `${kLbl}｜${p.name}${meta ? `\n📍 ${meta}` : ""}`;
}

// 跨機同步：外國美食／景點收藏庫 (scope='overseas') ＋ 本地搵食/睇戲/出街轉盤 (scope='local')
// 同時支援 iPhone 捷徑背景快存：op='preview_share'（只預覽）與 op='quick_save'（直接寫入）
exports.handler = async (event) => {
  const jsonHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Content-Type": "application/json; charset=utf-8",
  };
  const textHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Content-Type": "text/plain; charset=utf-8",
  };
  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers: jsonHeaders };

  try {
    const sb = getSupabase();

    if (event.httpMethod === "GET") {
      const scope = (event.queryStringParameters || {}).scope || "all";
      let q = sb.from("couple_spots").select("*").order("updated_at", { ascending: false }).limit(500);
      if (scope === "overseas" || scope === "local") q = q.eq("scope", scope);
      const { data, error } = await q;
      if (error) throw error;
      return { statusCode: 200, headers: jsonHeaders, body: JSON.stringify({ ok: true, items: data || [] }) };
    }

    if (event.httpMethod === "POST") {
      const body = parseBody(event);
      const op = String(pickCI(body, ["op"]) || "upsert").trim();
      const rawScope = pickCI(body, ["scope"]) || (body.item && body.item.scope) || (event.queryStringParameters && event.queryStringParameters.scope) || "local";
      const scope = String(rawScope).toLowerCase() === "overseas" ? "overseas" : "local";
      const wantText = String(pickCI(body, ["format"]) || "").toLowerCase() === "text";

      // iPhone Shortcut Mode: preview_share (read-only) & quick_save (parse + dedupe + insert)
      if (op === "preview_share" || op === "quick_save") {
        const rawText = String(pickCI(body, ["raw", "text", "share", "url", "input"]) || "").trim();
        if (!rawText) {
          const msg = "⚠️ 收唔到連結或文字，請先複製或由分享選單傳入！";
          return wantText
            ? { statusCode: 200, headers: textHeaders, body: msg }
            : { statusCode: 400, headers: jsonHeaders, body: JSON.stringify({ ok: false, message: msg }) };
        }

        const parsed = await parseSharedText(rawText, scope);
        const { data: existing } = await sb.from("couple_spots").select("id, name, area, status, note").eq("scope", scope).limit(500);
        const nv = normName(parsed.name);
        const dup = (existing || []).find((x) => {
          const nx = normName(x.name);
          return nx && nv && (nx === nv || (nv.length >= 3 && (nx.includes(nv) || nv.includes(nx))));
        }) || null;

        if (op === "preview_share") {
          const summary = formatPreviewLine(parsed);
          const msg = dup
            ? `⚠️ 已有類似收藏：「${dup.name}」（${STATUS_LABELS[dup.status] || dup.status}${dup.area && dup.area !== "—" ? "・" + dup.area : ""}）\n\n今次解析：\n${summary}\n\n撳「取消」略過～`
            : `${summary}\n\n撳「好」即刻存入並同步思思！`;
          return wantText
            ? { statusCode: 200, headers: textHeaders, body: msg }
            : { statusCode: 200, headers: jsonHeaders, body: JSON.stringify({ ok: true, parsed, duplicate: dup, message: msg }) };
        }

        // op === "quick_save"
        const force = String(pickCI(body, ["force"]) || "").toLowerCase() === "true";
        if (dup && !force) {
          const msg = `⚠️ 已經收藏過「${dup.name}」（${STATUS_LABELS[dup.status] || dup.status}），冇重複儲存～`;
          return wantText
            ? { statusCode: 200, headers: textHeaders, body: msg }
            : { statusCode: 200, headers: jsonHeaders, body: JSON.stringify({ ok: true, skipped: true, duplicate: dup, message: msg }) };
        }

        const row = { ...parsed, visits: 0, updated_at: new Date().toISOString() };
        const { data: ins, error: insErr } = await sb.from("couple_spots").insert(row).select("*").single();
        if (insErr) throw insErr;
        const msg = `✅ 已存入並同步：\n${formatPreviewLine(parsed)}`;
        return wantText
          ? { statusCode: 200, headers: textHeaders, body: msg }
          : { statusCode: 200, headers: jsonHeaders, body: JSON.stringify({ ok: true, item: ins, message: msg }) };
      }

      let savedItem = null;
      if (op === "upsert" && body.item) {
        const it = body.item;
        const name = String(it.name || "").trim();
        if (!name) return { statusCode: 400, headers: jsonHeaders, body: JSON.stringify({ ok: false, error: "名稱唔可以留空" }) };
        const row = {
          scope,
          kind: scope === "local" ? (["food", "movie", "outing"].includes(it.kind) ? it.kind : "food") : "overseas",
          name,
          area: String(it.city || it.district || it.area || "").trim(),
          category: String(it.cuisine || it.category || "").trim(),
          tags: Array.isArray(it.tags) ? it.tags : [],
          budget: String(it.budget || "$$"),
          status: String(it.status || "want"),
          addr: String(it.addr || "").trim(),
          phone: String(it.phone || "").trim(),
          links: Array.isArray(it.links) ? it.links : (it.url ? [it.url] : []),
          note: String(it.note || "").trim(),
          visits: Number(it.visits) || 0,
          updated_at: new Date().toISOString(),
        };
        if (it.id && Number.isInteger(Number(it.id)) && Number(it.id) < 2000000000) {
          const { data: u, error } = await sb.from("couple_spots").update(row).eq("id", Number(it.id)).select("*").single();
          if (error) throw error;
          savedItem = u;
        } else {
          const { data: u, error } = await sb.from("couple_spots").insert(row).select("*").single();
          if (error) throw error;
          savedItem = u;
        }
      } else if (op === "visit" && body.id) {
        const { data: cur } = await sb.from("couple_spots").select("visits, status").eq("id", Number(body.id)).maybeSingle();
        const nextVisits = ((cur && cur.visits) || 0) + 1;
        const nextStatus = cur && cur.status === "want" ? "ok" : (cur ? cur.status : "ok");
        const { error } = await sb.from("couple_spots").update({ visits: nextVisits, status: nextStatus, updated_at: new Date().toISOString() }).eq("id", Number(body.id));
        if (error) throw error;
      } else if (op === "delete" && body.id) {
        const { error } = await sb.from("couple_spots").delete().eq("id", Number(body.id));
        if (error) throw error;
      } else {
        return { statusCode: 400, headers: jsonHeaders, body: JSON.stringify({ ok: false, error: "未知操作" }) };
      }

      const { data, error } = await sb.from("couple_spots").select("*").eq("scope", scope).order("updated_at", { ascending: false }).limit(500);
      if (error) throw error;
      return { statusCode: 200, headers: jsonHeaders, body: JSON.stringify({ ok: true, item: savedItem, items: data || [] }) };
    }

    return { statusCode: 405, headers: jsonHeaders, body: JSON.stringify({ ok: false, error: "Method Not Allowed" }) };
  } catch (e) {
    console.error("spots api error:", e);
    return { statusCode: 500, headers: jsonHeaders, body: JSON.stringify({ ok: false, error: e.message }) };
  }
};
