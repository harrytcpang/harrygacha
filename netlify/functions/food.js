const { getSupabase } = require("./_supabase");
const { hkToday, activeItems, recentLogs } = require("./_food");

const DEFAULT_SHOP_BUNDLES = [
  { id: "hotpot", emoji: "🍲", name: "打邊爐懶人包", items: ["肥牛", "豬肉片", "響鈴", "芝士腸", "魚蛋", "金針菇", "娃娃菜", "生菜", "烏冬", "湯底"] },
  { id: "bbq", emoji: "🥩", name: "燒肉懶人包", items: ["牛五花", "豚肉片", "雞翼", "杏鮑菇", "翠玉瓜", "生菜", "蒜頭", "燒肉醬"] },
  { id: "breakfast", emoji: "🍳", name: "早餐補貨包", items: ["鮮奶", "雞蛋", "方包", "火腿", "芝士", "香蕉", "乳酪"] },
  { id: "daily", emoji: "🧻", name: "日用品補貨包", items: ["廁紙", "盒裝紙巾", "廚房紙", "洗潔精", "垃圾袋"] },
  { id: "soup", emoji: "🍐", name: "思思潤喉湯水包", items: ["蘋果", "雪梨", "紅蘿蔔", "粟米", "瘦肉", "南北杏"] },
];

async function getShopBundles(sb) {
  try {
    const { data, error } = await sb.from("app_settings").select("value").eq("key", "shop_bundles").maybeSingle();
    if (!error && data && data.value) {
      const parsed = JSON.parse(data.value);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch (_) {}
  return DEFAULT_SHOP_BUNDLES;
}

// GET /api/food → 買餸＋雪櫃頁：現存食物 + 最近紀錄 + 糧食資料庫 + 跨機同步買餸清單 + 自訂懶人包
exports.handler = async (event) => {
  if (event.httpMethod !== "GET") {
    return { statusCode: 405, body: "Method Not Allowed" };
  }
  try {
    const sb = getSupabase();
    const today = hkToday();
    const [items, logs, catRes, shopRes, bundles] = await Promise.all([
      activeItems(sb, today),
      recentLogs(sb, 40),
      sb.from("food_catalog").select("*").order("sort").order("id"),
      sb.from("shopping_list").select("*").order("done", { ascending: true }).order("created_at", { ascending: false }).limit(200),
      getShopBundles(sb),
    ]);
    if (catRes.error) throw catRes.error;
    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-cache" },
      body: JSON.stringify({
        today,
        items,
        logs,
        catalog: catRes.data || [],
        shop: shopRes.error ? [] : (shopRes.data || []),
        shopSynced: !shopRes.error,
        bundles,
      }),
    };
  } catch (e) {
    console.error(e);
    return { statusCode: 500, body: JSON.stringify({ error: e.message }) };
  }
};

exports.DEFAULT_SHOP_BUNDLES = DEFAULT_SHOP_BUNDLES;
exports.getShopBundles = getShopBundles;
