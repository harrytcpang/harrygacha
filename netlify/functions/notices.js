const { getSupabase } = require("./_supabase");
const { withTags } = require("./_notices");

// GET /api/notices → 公告板：未封存、未過期；置頂先，之後新到舊
// （封存咗嘅只會喺 admin 頁見到，經 /api/notice-admin 拎）
exports.handler = async (event) => {
  if (event.httpMethod !== "GET") {
    return { statusCode: 405, body: "Method Not Allowed" };
  }

  try {
    const supabase = getSupabase();
    const { data, error } = await supabase
      .from("hr_notices")
      .select("*")
      .eq("archived", false)
      .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`)
      .order("pinned", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) throw error;

    return {
      statusCode: 200,
      headers: { "Cache-Control": "no-cache" },
      body: JSON.stringify({ notices: await withTags(supabase, data || []) }),
    };
  } catch (e) {
    console.error(e);
    return { statusCode: 500, body: JSON.stringify({ error: e.message }) };
  }
};
