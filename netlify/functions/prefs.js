const { getSupabase } = require("./_supabase");
const { normalizePrefs } = require("./_push");

// 讀取或更新每部訂閱裝置嘅獨立通知開關（嘢食到期 ＋ 重要日子 5 個分類）
exports.handler = async (event) => {
  try {
    const sb = getSupabase();
    if (event.httpMethod === "GET") {
      const endpoint = (event.queryStringParameters || {}).endpoint;
      if (!endpoint) return { statusCode: 400, body: JSON.stringify({ error: "missing endpoint" }) };
      const { data, error } = await sb.from("hr_push_subscriptions").select("notify_prefs").eq("endpoint", endpoint).maybeSingle();
      if (error) throw error;
      return {
        statusCode: 200,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ok: true, prefs: normalizePrefs(data && data.notify_prefs) }),
      };
    }

    if (event.httpMethod === "POST") {
      const body = JSON.parse(event.body || "{}");
      if (!body.endpoint) return { statusCode: 400, body: JSON.stringify({ error: "missing endpoint" }) };
      const prefs = normalizePrefs(body.prefs);
      const { error } = await sb
        .from("hr_push_subscriptions")
        .update({ notify_prefs: prefs, updated_at: new Date().toISOString() })
        .eq("endpoint", body.endpoint);
      if (error) throw error;
      return {
        statusCode: 200,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ok: true, prefs }),
      };
    }

    return { statusCode: 405, body: "Method Not Allowed" };
  } catch (e) {
    console.error(e);
    return { statusCode: 500, body: JSON.stringify({ error: e.message }) };
  }
};
