const webpush = require("web-push");

const DEFAULT_DATE_CATS = ["思思", "俊俊", "思思+俊俊", "Bills", "Anniversary", "證件到期"];

function normalizePrefs(raw) {
  const p = raw && typeof raw === "object" ? raw : {};
  const d = p.dates && typeof p.dates === "object" ? p.dates : {};
  const dates = {};
  for (const c of DEFAULT_DATE_CATS) dates[c] = d[c] !== false;
  // Preserve ANY dynamically added categories from Admin!
  for (const [k, v] of Object.entries(d)) {
    dates[k] = v !== false;
  }
  const legacyBrush = p.brush !== false;
  return {
    food: p.food !== false,
    brush_am: p.brush_am !== undefined ? p.brush_am !== false : legacyBrush,
    brush_pm: p.brush_pm !== undefined ? p.brush_pm !== false : legacyBrush,
    dates,
  };
}

function initWebPush() {
  const vapidPublic = process.env.VAPID_PUBLIC_KEY;
  const vapidPrivate = process.env.VAPID_PRIVATE_KEY;
  if (!vapidPublic || !vapidPrivate) throw new Error("VAPID key 未設定");
  webpush.setVapidDetails("mailto:harrytcpang@gmail.com", vapidPublic, vapidPrivate);
}

async function pushAll(supabase, payloadOrFn) {
  initWebPush();

  const { data: subs, error } = await supabase.from("hr_push_subscriptions").select("*");
  if (error) throw error;

  let sent = 0;
  let failed = 0;
  let skipped = 0;
  const deadEndpoints = [];

  await Promise.all(
    (subs || []).map(async (row) => {
      const prefs = normalizePrefs(row.notify_prefs);
      const payload = typeof payloadOrFn === "function" ? payloadOrFn(row, prefs) : payloadOrFn;
      if (!payload) {
        skipped += 1;
        return;
      }
      try {
        await webpush.sendNotification(row.subscription, JSON.stringify(payload));
        sent += 1;
      } catch (err) {
        failed += 1;
        if (err.statusCode === 404 || err.statusCode === 410) {
          deadEndpoints.push(row.endpoint);
        } else {
          console.error("push failed for", row.name, err.statusCode, err.body);
        }
      }
    })
  );

  if (deadEndpoints.length > 0) {
    await supabase.from("hr_push_subscriptions").delete().in("endpoint", deadEndpoints);
  }
  return { sent, failed, skipped };
}

module.exports = { pushAll, DEFAULT_DATE_CATS, normalizePrefs };
