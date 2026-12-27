const { getSupabase } = require("./_supabase");

// 由瀏覽器嘅 User-Agent 估係咩裝置，俾 admin 頁「已訂閱裝置」顯示
function deviceLabel(ua = "") {
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android"
    : /Macintosh/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : "其他裝置";
  const browser = /Edg\//.test(ua) ? "Edge" : /CriOS|Chrome\//.test(ua) ? "Chrome" : /FxiOS|Firefox\//.test(ua) ? "Firefox"
    : /Safari\//.test(ua) ? "Safari" : "";
  return browser ? `${os} · ${browser}` : os;
}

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

  const { name, subscription } = payload;
  if (!name || !subscription || !subscription.endpoint) {
    return { statusCode: 400, body: JSON.stringify({ error: "missing name or subscription" }) };
  }

  try {
    const supabase = getSupabase();
    const { error } = await supabase
      .from("hr_push_subscriptions")
      .upsert(
        {
          name,
          endpoint: subscription.endpoint,
          subscription,
          device: deviceLabel((event.headers || {})["user-agent"]),
          updated_at: new Date().toISOString(),
        },
        { onConflict: "endpoint" }
      );
    if (error) throw error;

    return { statusCode: 200, body: JSON.stringify({ ok: true }) };
  } catch (e) {
    console.error(e);
    return { statusCode: 500, body: JSON.stringify({ error: e.message }) };
  }
};
