// 俊俊私人手機持倉 <-> 電腦 Antigravity 股票報告同步 API
// Netlify 環境變數：STOCK_REPORT_TOKEN

const { getSupabase } = require("./_supabase");

function parseBody(event) {
  if (!event.body) return {};
  const raw = event.isBase64Encoded ? Buffer.from(event.body, "base64").toString("utf8") : event.body;
  return JSON.parse(raw);
}

exports.handler = async (event) => {
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, X-Stock-Token",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Content-Type": "application/json; charset=utf-8",
  };
  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers: cors };

  try {
    const body = event.httpMethod === "POST" ? parseBody(event) : {};
    const headers = event.headers || {};
    const token = String(headers["x-stock-token"] || headers["X-Stock-Token"] || body.token || "").trim();
    if (!process.env.STOCK_REPORT_TOKEN || token !== process.env.STOCK_REPORT_TOKEN.trim()) {
      return { statusCode: 401, headers: cors, body: JSON.stringify({ ok: false, error: "Unauthorized token" }) };
    }

    const sb = getSupabase();

    if (event.httpMethod === "GET") {
      const [{ data: hRows, error: hErr }, { data: rRows, error: rErr }] = await Promise.all([
        sb.from("stock_holdings").select("*").order("updated_at", { ascending: false }),
        sb.from("stock_reports").select("*").order("updated_at", { ascending: false }),
      ]);
      if (hErr) throw hErr;
      if (rErr) throw rErr;
      const holdings = (hRows || []).map((x) => ({
        ticker: x.ticker,
        ccy: x.ccy,
        shares: Number(x.shares),
        avgCost: Number(x.avg_cost),
        note: x.note,
        wantReport: Boolean(x.want_report),
        updatedAt: (x.updated_at || "").slice(0, 10),
      }));
      const reports = (rRows || []).map((x) => x.payload);
      return { statusCode: 200, headers: cors, body: JSON.stringify({ ok: true, holdings, reports }) };
    }

    if (event.httpMethod === "POST") {
      if (body.op === "upsert_holding" && body.holding && body.holding.ticker) {
        const h = body.holding;
        const row = {
          ticker: String(h.ticker).trim().toUpperCase(),
          ccy: h.ccy === "HKD" ? "HKD" : "USD",
          shares: Number(h.shares) || 0,
          avg_cost: Number(h.avgCost) || 0,
          note: String(h.note || ""),
          want_report: Boolean(h.wantReport),
          updated_at: new Date().toISOString(),
        };
        const { error } = await sb.from("stock_holdings").upsert(row, { onConflict: "ticker" });
        if (error) throw error;
        return { statusCode: 200, headers: cors, body: JSON.stringify({ ok: true }) };
      }

      if (body.op === "delete_holding" && body.ticker) {
        const tk = String(body.ticker).trim().toUpperCase();
        const { error } = await sb.from("stock_holdings").delete().eq("ticker", tk);
        if (error) throw error;
        return { statusCode: 200, headers: cors, body: JSON.stringify({ ok: true }) };
      }

      if (body.op === "publish_report" && body.report && body.report.ticker) {
        const tk = String(body.report.ticker).trim().toUpperCase();
        const payload = { ...body.report, ticker: tk, updatedAt: body.report.updatedAt || new Date().toISOString().slice(0, 10) };
        const { error } = await sb
          .from("stock_reports")
          .upsert({ ticker: tk, payload, updated_at: new Date().toISOString() }, { onConflict: "ticker" });
        if (error) throw error;
        await sb.from("stock_holdings").update({ want_report: false }).eq("ticker", tk);
        return { statusCode: 200, headers: cors, body: JSON.stringify({ ok: true, ticker: tk }) };
      }

      return { statusCode: 400, headers: cors, body: JSON.stringify({ ok: false, error: "Unknown op" }) };
    }

    return { statusCode: 405, headers: cors, body: JSON.stringify({ ok: false, error: "Method Not Allowed" }) };
  } catch (e) {
    console.error("stock-api error:", e);
    return { statusCode: 500, headers: cors, body: JSON.stringify({ ok: false, error: e.message || String(e) }) };
  }
};
