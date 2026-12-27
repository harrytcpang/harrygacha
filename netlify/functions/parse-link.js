// 純 Script 連結元資料解析 API（ZERO AI！）
// 用途：幫前端解決瀏覽器 CORS 限制，展開 Google Maps 短連結、讀取 OpenRice / Tabelog / Netflix / YouTube / 展覽網頁嘅 og:title & og:description，自動填入表單欄位。

function isBlockedHost(hostname) {
  const h = String(hostname || "").toLowerCase();
  if (!h || h === "localhost" || h === "127.0.0.1" || h === "::1" || h.endsWith(".local")) return true;
  if (/^(10\.|127\.|169\.254\.|192\.168\.|0\.)/.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  return false;
}

function decodeHtml(str) {
  if (!str) return "";
  return String(str)
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\s+/g, " ")
    .trim();
}

function pickMeta(html, keys) {
  for (const key of keys) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const r1 = new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`, "i");
    const m1 = html.match(r1);
    if (m1 && m1[1]) return decodeHtml(m1[1]);
    const r2 = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`, "i");
    const m2 = html.match(r2);
    if (m2 && m2[1]) return decodeHtml(m2[1]);
  }
  return "";
}

function extractMapsPlaceFromUrl(u) {
  try {
    const parsed = new URL(u);
    const m = parsed.pathname.match(/\/maps\/place\/([^/]+)/i);
    if (m && m[1]) {
      return decodeURIComponent(m[1].replace(/\+/g, " ")).trim();
    }
    const q = parsed.searchParams.get("q") || parsed.searchParams.get("query");
    if (q && !/^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/.test(q.trim())) return q.trim();
  } catch (e) {}
  return "";
}

async function fetchWithTimeout(url, opts = {}, ms = 6500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchLinkMeta(targetUrl) {
  targetUrl = String(targetUrl || "").trim();
  if (!targetUrl) return { ok: false, error: "Missing url" };

  // Strip noisy Google Maps iOS share tracking params (e.g. ?g_st=com.apple.shortcuts.Run-Workflow.(null))
  targetUrl = targetUrl.replace(/^(https?:\/\/maps\.app\.goo\.gl\/[A-Za-z0-9_-]+)\?.*$/i, "$1");

  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch (e) {
    return { ok: false, error: "Invalid URL" };
  }
  if (!["http:", "https:"].includes(parsed.protocol) || isBlockedHost(parsed.hostname)) {
    return { ok: false, error: "Disallowed URL" };
  }

  let finalUrl = targetUrl;
  let title = "";
  let description = "";
  let siteName = "";

  if (/(^|\.)(youtube\.com|youtu\.be)$/i.test(parsed.hostname)) {
    try {
      const oe = await fetchWithTimeout(`https://www.youtube.com/oembed?url=${encodeURIComponent(targetUrl)}&format=json`, {}, 4500);
      if (oe.ok) {
        const j = await oe.json();
        title = j.title || "";
        description = j.author_name ? `YouTube 頻道：${j.author_name}` : "";
        siteName = "YouTube";
      }
    } catch (e) {}
  }

  if (!title) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      const res = await fetch(targetUrl, {
        redirect: "follow",
        signal: ctrl.signal,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
          "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "zh-HK,zh-TW;q=0.9,zh;q=0.8,en;q=0.7",
        },
      });

      finalUrl = res.url || targetUrl;
      const finalHost = new URL(finalUrl).hostname;
      if (isBlockedHost(finalHost)) {
        return { ok: false, error: "Disallowed redirect" };
      }

      const ct = (res.headers.get("content-type") || "").toLowerCase();
      if (ct.includes("text/html") || ct.includes("application/xhtml")) {
        const text = (await res.text()).slice(0, 120000);
        const ogTitle = pickMeta(text, ["og:title", "twitter:title"]);
        const htmlTitleMatch = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        const htmlTitle = htmlTitleMatch ? decodeHtml(htmlTitleMatch[1]) : "";
        title = ogTitle || htmlTitle;
        description = pickMeta(text, ["og:description", "description", "twitter:description"]);
        siteName = pickMeta(text, ["og:site_name"]);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  const mapPlace = extractMapsPlaceFromUrl(finalUrl);
  if (mapPlace && (!title || /^google\s*(maps|地圖)$/i.test(title.trim()))) {
    title = mapPlace;
  }

  // Drop generic Google Maps boilerplate description
  if (/find local businesses, view maps|在\s*google\s*地圖.*尋找/i.test(description)) {
    description = "";
  }

  return { ok: true, finalUrl, title, description, siteName, mapPlace };
}

exports.fetchLinkMeta = fetchLinkMeta;

exports.handler = async (event) => {
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Content-Type": "application/json; charset=utf-8",
  };
  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers: cors };

  try {
    let targetUrl = "";
    if (event.httpMethod === "GET") {
      targetUrl = (event.queryStringParameters && event.queryStringParameters.url) || "";
    } else if (event.httpMethod === "POST" && event.body) {
      const raw = event.isBase64Encoded ? Buffer.from(event.body, "base64").toString("utf8") : event.body;
      const body = JSON.parse(raw);
      targetUrl = body.url || "";
    }

    const out = await fetchLinkMeta(targetUrl);
    return { statusCode: out.ok || out.error === "讀取逾時" ? 200 : 400, headers: cors, body: JSON.stringify(out) };
  } catch (e) {
    return {
      statusCode: 200,
      headers: cors,
      body: JSON.stringify({ ok: false, error: e.name === "AbortError" ? "讀取逾時" : (e.message || String(e)) }),
    };
  }
};
