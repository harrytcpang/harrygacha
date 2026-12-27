const { getSupabase } = require("./_supabase");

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

  const { endpoint } = payload;
  if (!endpoint) {
    return { statusCode: 400, body: JSON.stringify({ error: "missing endpoint" }) };
  }

  try {
    const supabase = getSupabase();
    const { error } = await supabase.from("hr_push_subscriptions").delete().eq("endpoint", endpoint);
    if (error) throw error;
    return { statusCode: 200, body: JSON.stringify({ ok: true }) };
  } catch (e) {
    console.error(e);
    return { statusCode: 500, body: JSON.stringify({ error: e.message }) };
  }
};
