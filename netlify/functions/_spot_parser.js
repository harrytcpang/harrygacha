// 純 Script 分享解析模組（ZERO AI！）— 供 /api/spots preview_share 與 quick_save 共用
const { fetchLinkMeta } = require("./parse-link");

const HK_DISTRICTS = [
  ["大埔",["大埔","tai po"]], ["沙田",["沙田","sha tin","shatin"]], ["大圍",["大圍","tai wai"]], ["馬鞍山",["馬鞍山","ma on shan"]],
  ["粉嶺",["粉嶺","fanling"]], ["上水",["上水","sheung shui"]], ["旺角",["旺角","mong kok","mongkok"]], ["太子",["太子","prince edward"]],
  ["油麻地",["油麻地","yau ma tei"]], ["尖沙咀",["尖沙咀","tsim sha tsui","tst"]], ["佐敦",["佐敦","jordan"]], ["紅磡",["紅磡","hung hom"]],
  ["九龍城",["九龍城","kowloon city"]], ["啟德",["啟德","kai tak"]], ["九龍灣",["九龍灣","kowloon bay"]], ["觀塘",["觀塘","kwun tong"]],
  ["深水埗",["深水埗","sham shui po"]], ["長沙灣",["長沙灣","cheung sha wan"]], ["荔枝角",["荔枝角","lai chi kok"]],
  ["荃灣",["荃灣","tsuen wan"]], ["葵芳",["葵芳","kwai fong"]], ["青衣",["青衣","tsing yi"]],
  ["屯門",["屯門","tuen mun"]], ["元朗",["元朗","yuen long"]], ["天水圍",["天水圍","tin shui wai"]],
  ["將軍澳",["將軍澳","tseung kwan o","坑口","康城"]], ["西貢",["西貢","sai kung"]],
  ["中環",["中環","central"]], ["上環",["上環","sheung wan"]], ["西環",["西環","堅尼地城","kennedy town","sai ying pun","西營盤"]],
  ["金鐘",["金鐘","admiralty"]], ["灣仔",["灣仔","wan chai","wanchai"]], ["銅鑼灣",["銅鑼灣","causeway bay","cwb"]],
  ["天后",["天后","tin hau"]], ["北角",["北角","north point"]], ["鰂魚涌",["鰂魚涌","太古","quarry bay","taikoo"]],
  ["赤柱",["赤柱","stanley"]], ["西九",["西九","west kowloon","故宮","m+"]], ["長洲",["長洲","cheung chau"]],
  ["南丫島",["南丫島","lamma"]], ["大嶼山",["大嶼山","東涌","梅窩","愉景灣","lantau","tung chung","discovery bay"]]
];

const FOOD_TYPES = [
  ["燒肉/烤肉",["燒肉","焼肉","烤肉","韓燒","和牛","牛舌","yakiniku","bbq"]],
  ["拉麵/烏冬",["拉麵","拉面","烏冬","沾麵","蕎麥","ramen","udon","soba"]],
  ["壽司/日本菜",["壽司","刺身","omakase","日本菜","日料","魚生","海鮮丼","鰻魚","天婦羅","居酒屋","串燒","sushi","japanese"]],
  ["打邊爐/火鍋",["打邊爐","火鍋","雞煲","壽喜燒","涮涮鍋","hotpot","shabu"]],
  ["Cafe/甜品",["cafe","coffee","咖啡","甜品","蛋糕","雪糕","pancake","鬆餅","bakery","麵包","糖水","抹茶","brunch"]],
  ["點心/酒樓",["點心","飲茶","酒樓","茶樓","粵菜","燒味","dim sum"]],
  ["茶餐廳/冰室",["茶餐廳","冰室","茶記","大排檔","大牌檔","港式"]],
  ["粉麵/米線",["米線","譚仔","車仔麵","雲吞麵","牛腩","粉麵"]],
  ["韓國菜",["韓國菜","韓式","炸雞","泡菜","部隊鍋","korean"]],
  ["泰國菜",["泰國菜","泰式","船麵","冬蔭功","thai"]],
  ["越南菜",["越南","越式","河粉","pho","banh mi"]],
  ["台灣菜",["台灣","台式","滷肉飯","牛肉麵","台飲"]],
  ["西餐/意粉",["西餐","意粉","意大利","牛扒","漢堡","pizza","pasta","steak","burger","bistro","法國菜","french","italian"]],
  ["川菜/中菜",["川菜","酸菜魚","片皮鴨","上海菜","京菜","中菜"]],
  ["放題/自助餐",["放題","自助餐","buffet","任食"]]
];

const MOVIE_TYPES = [
  ["韓劇",["韓劇","k-drama","korean drama","韓國"]], ["日劇",["日劇","j-drama"]], ["美劇",["美劇","series","season","影集"]],
  ["動畫/動漫",["動畫","動漫","anime","番","吉卜力","pixar"]], ["綜藝",["綜藝","真人騷","reality","黑白大廚"]],
  ["紀錄片",["紀錄片","documentary"]], ["愛情",["愛情","浪漫","romance"]], ["懸疑/驚悚",["懸疑","驚悚","犯罪","恐怖","thriller","mystery","horror"]],
  ["喜劇",["喜劇","搞笑","comedy"]], ["動作/科幻",["動作","科幻","英雄","action","sci-fi"]]
];

const OUTING_TYPES = [
  ["行山/郊遊",["行山","郊遊","遠足","行山徑","hike","hiking","trail","郊野公園"]],
  ["展覽/博物館",["展覽","博物館","美術館","故宮","m+","exhibition","museum","gallery"]],
  ["離島",["離島","長洲","南丫島","坪洲","梅窩","東平洲","橋咀"]],
  ["工作坊",["工作坊","陶瓷","整蛋糕","tufting","workshop","diy","畫畫"]],
  ["海灘/睇日落",["海灘","沙灘","日落","海濱","beach","sunset","promenade"]],
  ["主題樂園",["迪士尼","海洋公園","水上樂園","disneyland","ocean park"]],
  ["市集/打卡",["市集","打卡","公園","market","park"]],
  ["室內玩樂",["唱k","保齡","溜冰","密室","board game","夾公仔","按摩","spa"]],
  ["露營/Staycation",["露營","glamping","camping","staycation","酒店"]]
];

const OVERSEAS_CITIES = [
  ["東京", ["東京","tokyo","渋谷","新宿","銀座","池袋","上野","浅草","淺草","原宿","表参道","六本木","文京","品川","築地","秋葉原","中目黒","下北沢"]],
  ["大阪", ["大阪","osaka","難波","心斎橋","心齋橋","梅田","道頓堀","天王寺","黒門","黑門","新世界"]],
  ["京都", ["京都","kyoto","祇園","河原町","嵐山","清水寺","錦市場"]],
  ["福岡", ["福岡","fukuoka","博多","天神"]],
  ["北海道", ["北海道","札幌","sapporo","小樽","函館","富良野"]],
  ["沖繩", ["沖縄","沖繩","okinawa","那覇","那霸"]],
  ["台北", ["台北","臺北","taipei","信義","西門","中山","大安","士林"]],
  ["台中/台南/高雄", ["台中","臺中","台南","臺南","高雄","taichung","tainan","kaohsiung"]],
  ["首爾", ["首爾","首尔","seoul","서울","弘大","明洞","聖水","江南","梨泰院"]],
  ["釜山", ["釜山","busan","부산","海雲台"]],
  ["曼谷", ["曼谷","bangkok","siam","thonglor","asok"]],
  ["倫敦/歐洲", ["london","paris","rome","milan","zurich","倫敦","巴黎","米蘭","羅馬"]]
];

const OVERSEAS_TAGS = [
  ["燒肉", ["燒肉","焼肉","yakiniku","和牛","wagyu","牛舌","烤肉","韓燒","ホルモン","bbq"]],
  ["拉麵", ["拉麵","拉面","ラーメン","ramen","沾麵","つけ麺","烏冬","うどん","udon","蕎麥","そば","soba"]],
  ["壽司", ["壽司","寿司","sushi","omakase","刺身","海鮮丼","魚生","鮪","鰻魚","うなぎ"]],
  ["甜品", ["cafe","coffee","咖啡","珈琲","甜品","蛋糕","pancake","鬆餅","布丁","雪糕","gelato","bakery","麵包","パン","matcha","抹茶"]],
  ["居酒屋", ["居酒屋","串燒","焼鳥","焼き鳥","yakitori","天婦羅","天ぷら","炸豬扒","とんかつ","壽喜燒","すき焼き","鍋","shabu","おでん"]],
  ["景點", ["神社","寺","公園","美術館","博物館","展望台","outlet","商場","mall","市場","溫泉","温泉","樂園","disney","usj"]]
];

function cleanSiteTitle(rawTitle) {
  if (!rawTitle) return "";
  let t = String(rawTitle)
    .replace(/\s*[-–—|·•]\s*(Google\s*(Maps|地圖)|OpenRice.*|香港開飯喇.*|YouTube|Netflix.*|Disney\+.*|IMDb.*|Klook.*|KKday.*|Instagram.*|Threads.*|Tabelog.*|食べログ.*|HKMovie6.*|WMOOV.*)$/i, "")
    .replace(/^(Watch\s+|觀看\s*)/i, "")
    .replace(/\s*\|\s*Netflix\s*Official\s*Site$/i, "")
    .trim();
  if (/ - /.test(t) && t.split(" - ")[0].length >= 2) t = t.split(" - ")[0].trim();
  return t;
}

function detectBudget(text) {
  if (/免費|free|\$50以下|50以下/i.test(text)) return "$";
  const m = text.match(/(?:HK\$|\$|人均\s*\$?)\s*(\d{2,4})(?:\s*[-–~]\s*\$?(\d{2,4}))?/i);
  if (m) {
    const v = m[2] ? (Number(m[1]) + Number(m[2])) / 2 : Number(m[1]);
    if (v <= 80) return "$";
    if (v <= 200) return "$$";
    if (v <= 450) return "$$$";
    return "$$$$";
  }
  if (/omakase|米芝蓮|michelin|fine dining|staycation/i.test(text)) return "$$$$";
  return "$$";
}

function normName(s) {
  return String(s || "").toLowerCase().replace(/[\s\-_·•()（）\[\]【】,，.。'"!！?？]/g, "");
}

function extractCleanUrls(raw) {
  const matches = raw.match(/https?:\/\/[^\s"'<>）]+/gi) || [];
  return [...new Set(matches.map((u) => {
    let s = u.replace(/[.,;，。]+$/, "");
    // Trim unbalanced trailing ')' only (preserve balanced parens like ?g_st=...(null))
    while (s.endsWith(")") && (s.match(/\)/g) || []).length > (s.match(/\(/g) || []).length) {
      s = s.slice(0, -1);
    }
    // Clean Google Maps shortlink noisy ?g_st=... suffix
    s = s.replace(/^(https?:\/\/maps\.app\.goo\.gl\/[A-Za-z0-9_-]+)\?.*$/i, "$1");
    return s;
  }))];
}

function stripUrlsFromText(raw) {
  return raw.replace(/https?:\/\/[^\s"'<>）]+/gi, "");
}

function isMeaningfulLine(s) {
  const t = String(s || "").trim();
  return t.length >= 2 && /[a-zA-Z0-9\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(t);
}

// Split Google Maps "1樓 Red Mountain Thai Kitchen, 93號 眾安街荃灣新界" -> { name, addr }
function splitMapPlace(placeStr) {
  if (!placeStr) return { name: "", addr: "" };
  const parts = String(placeStr).split(/[,，]/).map((x) => x.trim()).filter(Boolean);
  let head = parts[0] || "";
  const rest = parts.slice(1).join(", ");
  // Strip leading floor/unit prefix like "1樓 ", "地下 ", "G/F ", "Shop 2 "
  const floorMatch = head.match(/^((?:\d+樓|地下|地庫|閣樓|[BG]\d?\/F|\d+\/F|Shop\s*[A-Za-z0-9-]+|舖\s*[A-Za-z0-9-]+)\s+)(.+)$/i);
  let floorPrefix = "";
  if (floorMatch && floorMatch[2].length >= 2) {
    floorPrefix = floorMatch[1].trim();
    head = floorMatch[2].trim();
  }
  const addr = rest ? (floorPrefix ? `${floorPrefix}, ${rest}` : rest) : "";
  return { name: head, addr };
}

async function parseSharedText(rawInput, scope = "local") {
  const raw = String(rawInput || "").trim();
  const urls = extractCleanUrls(raw);
  const cleanLines = stripUrlsFromText(raw).split(/\r?\n/).map((l) => l.trim()).filter(isMeaningfulLine);

  let meta = null;
  if (urls.length) {
    try {
      const m = await fetchLinkMeta(urls[0]);
      if (m && m.ok) meta = m;
    } catch (e) {}
  }

  const finalUrl = (meta && meta.finalUrl) || urls[0] || "";
  const fetchedTitle = (meta && meta.title) || "";
  const fetchedDesc = (meta && meta.description) || "";
  const combined = [raw, finalUrl, fetchedTitle, fetchedDesc, (meta && meta.mapPlace) || ""].join(" ");
  const lower = combined.toLowerCase();

  if (scope === "overseas") {
    const lines = [...cleanLines];
    const mapSplit = splitMapPlace((meta && meta.mapPlace) || "");
    if (!lines.length) {
      if (mapSplit.name) lines.push(mapSplit.name);
      else if (fetchedTitle) lines.push(cleanSiteTitle(fetchedTitle));
    }
    if (mapSplit.addr) lines.push("地址: " + mapSplit.addr);
    if (fetchedDesc) {
      fetchedDesc.split(/[·•|/\n]/).map((x) => x.trim()).filter((x) => x.length > 3).forEach((p) => lines.push(p));
    }

    const phoneRegex = /(?:\+?\d{1,3}[\s-]?)?(?:\(0?\d{1,4}\)|0\d{1,4})[\s-]?\d{3,4}[\s-]?\d{3,4}/;
    const addrHint = /(〒\d{3}-?\d{4}|[都道府県]|丁目|番地|市.+[区區]|號|樓|Floor|Street|St\.|Road|Rd\.|Ave|Chome|Ward|Ku,|Shinjuku|Shibuya|Ginza|Namba|Umeda|Seoul|Taipei|Bangkok)/i;
    const skipNameHint = /^(電話|tel|phone|地址|address|營業時間|hours|open|網址|url|link)[:：\s]/i;

    let phone = "", addr = "", name = "";
    const notes = [];
    for (const line of lines) {
      const pm = line.match(phoneRegex);
      if (!phone && pm && pm[0].replace(/\D/g, "").length >= 8) { phone = pm[0].trim(); continue; }
      if (!addr && (addrHint.test(line) || /^(地址|address)[:：\s]/i.test(line))) { addr = line.replace(/^(地址|address)[:：\s]*/i, "").trim(); continue; }
      if (!name && !skipNameHint.test(line) && line.length <= 60) { name = line.replace(/^(店名|餐廳|名稱)[:：\s]*/i, "").trim(); continue; }
      if (line !== name && notes.length < 3) notes.push(line);
    }
    if (!name && urls.length) {
      try { name = decodeURIComponent(new URL(urls[0]).hostname.replace(/^www\./, "")); } catch (e) { name = "未命名收藏"; }
    }
    let city = "";
    for (const [c, keys] of OVERSEAS_CITIES) {
      if (keys.some((k) => lower.includes(k.toLowerCase()))) { city = c; break; }
    }
    const tags = [];
    for (const [t, keys] of OVERSEAS_TAGS) {
      if (keys.some((k) => lower.includes(k.toLowerCase()))) tags.push(t);
    }
    return {
      scope: "overseas", kind: "overseas", name: name || "未命名收藏", area: city, category: tags[0] || "",
      tags, budget: "$$", status: "want", addr, phone, links: urls, note: notes.join(" / "),
    };
  }

  // Local 3-in-1 (food / movie / outing)
  const movieDomains = /(netflix\.com|disneyplus\.com|imdb\.com|hkmovie6|wmoov|mclcinema|cinema\.com\.hk|emperorcinemas|goldenscene|viu\.tv|hbomax|max\.com|tv\.apple\.com)/i;
  const foodDomains = /(openrice\.com|tabelog\.com|deliveroo|foodpanda|inline\.app|tablecheck|chope\.co)/i;
  const outingDomains = /(westkowloon\.hk|mplus\.org\.hk|hkpm\.org\.hk|oceanpark\.com\.hk|hongkongdisneyland|klook\.com|kkday\.com|timable|eventbrite)/i;

  const movieKeys = ["netflix","disney+","disney","hbo","imdb","mcl","broadway","戲院","電影","劇集","韓劇","日劇","美劇","動畫","動漫","番","綜藝","紀錄片","season","movie","film","series","上映","影評"];
  const outingKeys = ["行山","郊遊","離島","長洲","南丫島","西貢","赤柱","西九","故宮","m+","展覽","博物館","美術館","公園","海灘","沙灘","露營","camping","glamping","陶瓷","工作坊","workshop","唱k","保齡","溜冰","海洋公園","迪士尼","單車","市集","staycation","打卡點","景點"];
  const foodKeys = ["openrice","tabelog","餐廳","食肆","燒肉","拉麵","烏冬","壽司","打邊爐","火鍋","烤肉","茶餐廳","冰室","點心","酒樓","cafe","coffee","咖啡","甜品","米線","串燒","泰國菜","日本菜","韓國菜","西餐","飯","麵","魚生","放題","bakery","restaurant","bistro","ramen","sushi","izakaya"];

  let kind = "food";
  if (movieDomains.test(finalUrl)) kind = "movie";
  else if (foodDomains.test(finalUrl)) kind = "food";
  else if (outingDomains.test(finalUrl)) kind = "outing";
  else if (movieKeys.some((k) => lower.includes(k))) kind = "movie";
  else if (outingKeys.some((k) => lower.includes(k))) kind = "outing";
  else if (foodKeys.some((k) => lower.includes(k))) kind = "food";
  else if (/youtube\.com|youtu\.be/i.test(finalUrl)) kind = "movie";

  const mapSplit = splitMapPlace((meta && meta.mapPlace) || "");
  let name = "";
  if (cleanLines.length && cleanLines[0].length <= 60) name = cleanLines[0].split(/[,，]/)[0].trim();
  if (!name && mapSplit.name) name = mapSplit.name;
  if (!name && fetchedTitle) name = cleanSiteTitle(fetchedTitle);
  if (!name && urls.length) {
    try { name = decodeURIComponent(new URL(urls[0]).hostname.replace(/^www\./, "")); } catch (e) { name = "未命名收藏"; }
  }

  let area = "";
  if (kind === "movie") {
    if (lower.includes("netflix")) area = "Netflix";
    else if (lower.includes("disney")) area = "Disney+";
    else if (lower.includes("youtube") || lower.includes("youtu.be")) area = "YouTube";
    else if (lower.includes("apple tv") || lower.includes("tv.apple")) area = "Apple TV+";
    else if (lower.includes("hbo") || lower.includes("max.com")) area = "HBO Max";
    else if (lower.includes("viu")) area = "Viu";
    else if (lower.includes("mcl")) area = "MCL 戲院";
    else if (lower.includes("broadway") || lower.includes("百老匯")) area = "百老匯戲院";
    else if (lower.includes("emperor") || lower.includes("英皇")) area = "英皇戲院";
    else if (lower.includes("戲院") || lower.includes("cinema") || lower.includes("hkmovie6") || lower.includes("wmoov")) area = "戲院";
  } else {
    for (const [dName, keys] of HK_DISTRICTS) {
      if (keys.some((k) => lower.includes(k))) { area = dName; break; }
    }
  }

  const typeTable = kind === "movie" ? MOVIE_TYPES : kind === "outing" ? OUTING_TYPES : FOOD_TYPES;
  let category = "";
  for (const [tName, keys] of typeTable) {
    if (keys.some((k) => lower.includes(k))) { category = tName; break; }
  }

  const noteParts = [];
  if (cleanLines.length > 1) noteParts.push(cleanLines.slice(1).join(" / "));
  if (mapSplit.addr) noteParts.push(`📍 ${mapSplit.addr}`);
  if (fetchedDesc && fetchedDesc !== name && fetchedDesc.length > 4) {
    noteParts.push(fetchedDesc.length > 140 ? fetchedDesc.slice(0, 140) + "…" : fetchedDesc);
  }

  return {
    scope: "local", kind, name: name || "未命名收藏",
    area: area || "—", category: category || "其他",
    tags: [], budget: detectBudget(combined), status: "want",
    addr: "", phone: "", links: urls, note: noteParts.join("\n"),
  };
}

module.exports = { parseSharedText, normName };
