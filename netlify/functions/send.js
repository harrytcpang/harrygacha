const { getSupabase } = require("./_supabase");
const { deliver, checkPassword } = require("./_notices");

// 發公告：存入公告板，即刻推送。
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

  const { password, title, body, url, expiresAt, pinned, tagId } = payload;

  const denied = checkPassword(password);
  if (denied) return denied;
  if (!title || !body) {
    return { statusCode: 400, body: JSON.stringify({ error: "missing title or body" }) };
  }
  if (expiresAt && isNaN(Date.parse(expiresAt))) {
    return { statusCode: 400, body: JSON.stringify({ error: "invalid expiresAt" }) };
  }
  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) {
    return { statusCode: 500, body: JSON.stringify({ error: "VAPID key 未設定" }) };
  }

  try {
    const supabase = getSupabase();
    const { data: notice, error } = await supabase
      .from("hr_notices")
      .insert({
        title,
        body,
        url: url || null,
        expires_at: expiresAt || null,
        pinned: !!pinned,
        tag_id: tagId || null,
      })
      .select("*")
      .single();
    if (error) throw error;

    const result = await deliver(supabase, notice);
    return { statusCode: 200, body: JSON.stringify({ ok: true, ...result }) };
  } catch (e) {
    console.error(e);
    return { statusCode: 500, body: JSON.stringify({ error: e.message }) };
  }
};
