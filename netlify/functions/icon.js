const { getSupabase } = require("./_supabase");

// GET /api/icon?s=180|192|512 → admin 上載咗自訂 icon 就俾嗰張，冇就轉去預設 icon
const FALLBACK = {
  180: "/icons/apple-touch-icon.png",
  192: "/icons/icon-192.png",
  512: "/icons/icon-512.png",
};

exports.handler = async (event) => {
  const s = String((event.queryStringParameters || {}).s || "192");
  if (!FALLBACK[s]) return { statusCode: 400, body: "bad size" };

  try {
    const { data } = await getSupabase().from("hr_app_settings").select("value").eq("key", "icon_" + s);
    const b64 = data && data[0] && data[0].value;
    if (b64) {
      return {
        statusCode: 200,
        headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=3600" },
        body: b64,
        isBase64Encoded: true,
      };
    }
  } catch (e) {
    console.error(e);
  }
  return { statusCode: 302, headers: { Location: FALLBACK[s], "Cache-Control": "no-cache" }, body: "" };
};
