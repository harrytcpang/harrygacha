const { pushAll } = require("./_push");

// 發出一條公告：推送 → 標籤設咗自動封存，就封存同標籤嘅舊公告
async function deliver(supabase, notice) {
  const push = await pushAll(supabase, {
    title: notice.title,
    body: notice.body,
    url: notice.url || undefined,
  });

  const now = new Date().toISOString();
  let archived = 0;
  if (notice.tag_id) {
    const { data: tag } = await supabase.from("hr_notice_tags").select("*").eq("id", notice.tag_id).single();
    if (tag && tag.auto_archive) {
      const { data: olds, error: oErr } = await supabase
        .from("hr_notices")
        .select("id")
        .eq("tag_id", notice.tag_id)
        .eq("archived", false)
        .neq("id", notice.id);
      if (oErr) throw oErr;
      const ids = (olds || []).map((o) => o.id);
      if (ids.length > 0) {
        const { error: aErr } = await supabase
          .from("hr_notices")
          .update({ archived: true, archived_at: now, pinned: false })
          .in("id", ids);
        if (aErr) throw aErr;
        archived = ids.length;
      }
    }
  }
  return { ...push, archived };
}

// 公告加返標籤名同顏色，俾頁面直接用
async function withTags(supabase, notices) {
  const { data: tags, error } = await supabase.from("hr_notice_tags").select("*");
  if (error) throw error;
  const byId = Object.fromEntries((tags || []).map((t) => [t.id, t]));
  return notices.map((n) => {
    const t = byId[n.tag_id];
    return { ...n, tag_name: t ? t.name : null, tag_color: t ? t.color : null };
  });
}

function checkPassword(password) {
  if (!process.env.ADMIN_PASSWORD) return { statusCode: 500, body: JSON.stringify({ error: "ADMIN_PASSWORD 未設定" }) };
  if (password !== process.env.ADMIN_PASSWORD) return { statusCode: 401, body: JSON.stringify({ error: "密碼錯誤" }) };
  return null;
}

module.exports = { deliver, withTags, checkPassword };
