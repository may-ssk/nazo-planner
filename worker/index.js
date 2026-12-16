const ALLOWED = new Set(["tumbleweed.jp", "escape.id", "st.riddler.co.jp", "realdgame.jp", "mysterycircus.jp"]);
const HOLIDAYS_URL = "https://holidays-jp.github.io/api/v1/date.json";

export default {
  async fetch(request) {
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
    };
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    if (request.method !== "POST") return json({ error: "POSTでURLを送ってください。" }, 405, cors);

    try {
      const body = await request.json();
      if (body.action === "sessions") {
        if (!/^20\d{2}-\d{2}-\d{2}$/.test(body.date || "") || !Array.isArray(body.events) || body.events.length > 20) {
          return json({ error: "開催日または公演候補を確認してください。" }, 400, cors);
        }
        const results = await Promise.all(body.events.map(async (item) => {
          try {
            const source = new URL(item.url);
            if (source.protocol !== "https:" || !ALLOWED.has(source.hostname) || !allowedPath(source)) throw new Error("未対応の公演URLです。");
            const sessions = await fetchScrapSessions(source, body.date, item.productId);
            return { url: source.toString(), sessions };
          } catch (error) {
            return { url: item.url, sessions: [], error: error.message || "開催枠を取得できませんでした。" };
          }
        }));
        return json({ results }, 200, cors);
      }
      const url = new URL(body.url);
      if (url.protocol !== "https:" || !ALLOWED.has(url.hostname) || !allowedPath(url)) {
        return json({ error: "対応している公演ページのURLを指定してください。" }, 400, cors);
      }

      let sourceUrl = url;
      let { html, response } = await fetchPage(sourceUrl);
      const landingHtml = html;
      const landingResponse = response;
      if (url.hostname === "escape.id") {
        const official = findOfficialRiddlerPage(html, url);
        if (official) {
          sourceUrl = official;
          ({ html, response } = await fetchPage(sourceUrl));
        }
      }
      if (url.hostname === "realdgame.jp" && !isShopEventPage(url) && !isSpecialSitePage(url)) {
        const special = findMysteryCircusPage(html, url);
        if (special) {
          sourceUrl = special;
          ({ html, response } = await fetchPage(sourceUrl));
        }
      }
      if (!response.ok && url.hostname === "escape.id") {
        sourceUrl = url;
        html = landingHtml;
        response = landingResponse;
      }
      if (!response.ok) return json({ error: `公演ページを取得できませんでした（HTTP ${response.status}）。` }, 502, cors);
      const ticketPanel = extractElementById(html, "event-pane-ticket");
      const pageText = htmlToText(html);
      const panelText = ticketPanel ? htmlToText(ticketPanel) : "";
      const text = panelText ? `${panelText}\n${pageText}` : pageText;
      let event;
      try {
        event = extractEvent(sourceUrl, html, text);
      } catch (error) {
        if (url.hostname !== "escape.id" || sourceUrl.toString() === url.toString()) throw error;
        sourceUrl = url;
        html = landingHtml;
        event = extractEvent(url, html, htmlToText(html));
      }
      if (sourceUrl.hostname === "mysterycircus.jp" || (isSpecialSitePage(sourceUrl) && /^\d+$/.test(event.productId || ""))) event.scheduleProvider = "tmc-ticket";
      event.sourceUrl = url.toString();
      if (sourceUrl.toString() !== url.toString()) event.detailsUrl = sourceUrl.toString();
      const holidaySet = await loadHolidays();
      event.sessions = expandSessions(event.from, event.to, event.rules, holidaySet);
      delete event.rules;
      return json(event, 200, cors);
    } catch (error) {
      return json({ error: error?.name === "TimeoutError" ? "取得がタイムアウトしました。" : (error?.message || "URLを読み取れませんでした。") }, 400, cors);
    }
  },
};

async function fetchPage(url) {
  const response = await fetch(url.toString(), {
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", "Accept-Language": "ja,en;q=0.8" },
    signal: AbortSignal.timeout(12000),
  });
  return { response, html: response.ok ? await response.text() : "" };
}

async function fetchScrapSessions(sourceUrl, date, productId) {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(date)) throw new Error("開催日を確認できません。");
  if (!/^\d+$/.test(String(productId || ""))) {
    let { html, response } = await fetchPage(sourceUrl);
    if (!response.ok) throw new Error(`公演ページを取得できません（HTTP ${response.status}）。`);
    if (sourceUrl.hostname === "realdgame.jp") {
      const special = findMysteryCircusPage(html, sourceUrl);
      if (special) ({ html, response } = await fetchPage(special));
    }
    const scheduler = html.match(/<div\b(?=[^>]*\bid=["']_scheduler["'])[^>]*>/i)?.[0] || "";
    productId = scheduler.match(/\bdata-product-id=["'](\d+)["']/i)?.[1]
      || html.match(/\bdata-product-id=["'](\d+)["']/i)?.[1];
  }
  if (!/^\d+$/.test(String(productId || ""))) throw new Error("公式ページから開催枠IDを取得できませんでした。");

  const day = Math.floor(Date.parse(`${date}T00:00:00+09:00`) / 1000);
  const ticketUrl = new URL("https://ticket.mysterycircus.jp/index.php");
  ticketUrl.search = new URLSearchParams({
    dispatch: "products.link_day",
    day: String(day),
    time_key: "false",
    key: "false",
    filter: "false",
    product_id: String(productId),
  }).toString();
  const response = await fetch(ticketUrl, {
    headers: {
      "User-Agent": "NazoPlanner/1.0 (+event schedule lookup)",
      "Accept": "application/json, text/javascript, */*; q=0.01",
      "X-Requested-With": "XMLHttpRequest",
      "Referer": sourceUrl.toString(),
    },
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error(`SCRAPの開催枠を取得できません（HTTP ${response.status}）。`);
  const payload = await response.text();
  let scheduleHtml = payload;
  try {
    const data = JSON.parse(payload);
    scheduleHtml = data.html || data.data?.html || data.content?.html || "";
  } catch (_) { /* The ticket service may return the schedule fragment as HTML. */ }
  const text = htmlToText(scheduleHtml);
  const times = [...new Set([...text.matchAll(/(?:[01]?\d|2[0-3]):[0-5]\d/g)].map(match => match[0]))];
  if (!times.length) throw new Error("この日の開始時刻がSCRAPチケットカレンダーにありません。");
  return times.map(time => ({ date, time }));
}

function findOfficialRiddlerPage(html, sourceUrl) {
  for (const match of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const label = htmlToText(match[2]);
    if (!/公式サイト/.test(label)) continue;
    const candidate = new URL(match[1], sourceUrl);
    if (candidate.protocol === "https:" && candidate.hostname === "st.riddler.co.jp" && allowedPath(candidate)) return candidate;
  }
  return null;
}

function findMysteryCircusPage(html, sourceUrl) {
  for (const match of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    if (!/特設サイト/.test(htmlToText(match[2]))) continue;
    const candidate = new URL(match[1], sourceUrl);
    if (candidate.protocol === "https:" && candidate.hostname === "mysterycircus.jp" && allowedPath(candidate)) return candidate;
  }
  return null;
}

function json(data, status, cors) {
  return new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8" } });
}

function allowedPath(url) {
  if (url.hostname === "tumbleweed.jp") return /^\/event\/[a-z0-9-]+\/?$/i.test(url.pathname);
  if (url.hostname === "realdgame.jp") return /^\/event\/[a-z0-9-]+\/?$/i.test(url.pathname) || isShopEventPage(url) || isSpecialSitePage(url);
  if (url.hostname === "escape.id") return /^\/[a-z0-9-]+\/e-[a-z0-9-]+\/?$/i.test(url.pathname);
  if (url.hostname === "mysterycircus.jp") return /^\/s\/[a-z0-9_-]+\/?$/i.test(url.pathname);
  return /^\/[a-z0-9_-]+\/?$/i.test(url.pathname);
}

function isShopEventPage(url) {
  return url.hostname === "realdgame.jp" && /^\/shop\/[a-z0-9-]+\/events\/[a-z0-9_-]+\/?$/i.test(url.pathname);
}

function isSpecialSitePage(url) {
  return url.hostname === "realdgame.jp" && /^\/s\/[a-z0-9_-]+\/?$/i.test(url.pathname);
}

function htmlToText(html) {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "\n")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, "\n")
    .replace(/<!--([\s\S]*?)-->/g, "\n")
    .replace(/<img\b[^>]*\balt=["']([^"']*)["'][^>]*>/gi, " $1 ")
    .replace(/<\/(?:br|p|div|li|h[1-6]|section|article|tr|td|th|dl|dt|dd|table|main|header|footer)[^>]*>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .split("\n").map(line => line.replace(/[\t \u3000]+/g, " ").trim()).filter(Boolean).join("\n");
}

function extractElementById(html, id) {
  const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const opening = new RegExp(`<([a-z][a-z0-9:-]*)\\b(?=[^>]*\\bid=[\"']${escapedId}[\"'])[^>]*>`, "i").exec(html);
  if (!opening) return "";
  const tag = opening[1];
  const tags = new RegExp(`<\\/?${tag}\\b[^>]*>`, "gi");
  tags.lastIndex = opening.index + opening[0].length;
  let depth = 1, match;
  while ((match = tags.exec(html))) {
    if (/^<\//.test(match[0])) depth--;
    else if (!/\/>$/.test(match[0])) depth++;
    if (depth === 0) return html.slice(opening.index, tags.lastIndex);
  }
  return html.slice(opening.index);
}

function extractEvent(url, html, text) {
  const h1 = html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1]||"";
  const ogTitle=html.match(/<meta\s+property=["']og:title["']\s+content=["']([^"']+)/i)?.[1]||"";
  const pageTitle=html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]||"";
  const title = isShopEventPage(url)
    ? cleanShopEventTitle(htmlToText(pageTitle) || htmlToText(ogTitle) || htmlToText(h1))
    : cleanTitle(htmlToText(h1))||cleanTitle(htmlToText(ogTitle))||cleanTitle(htmlToText(pageTitle));
  const isScrapPage = ["realdgame.jp", "mysterycircus.jp"].includes(url.hostname);
  const specialSite = isSpecialSitePage(url);
  const ticketHeadings = specialSite ? [...text.matchAll(/(?:^|\n)チケット購入(?:\n|$)/g)] : [];
  const ticketHeading = ticketHeadings[ticketHeadings.length - 1];
  const ticketSection = specialSite ? text.slice(ticketHeading?.index ?? text.lastIndexOf("チケット購入")) : "";
  const periodLabels = [...text.matchAll(/(?:公演期間|開催期間|開催日程)/g)];
  const periodLabel = isShopEventPage(url)
    ? periodLabels[periodLabels.length - 1]
    : periodLabels[0];
  const period = periodLabel ? text.slice(periodLabel.index, periodLabel.index + 240) : "";
  const rangePattern = /(20\d{2})\s*[./年]\s*(\d{1,2})\s*[./月]\s*(\d{1,2})\s*日?[^\n~〜～－-]{0,8}[~〜～－-]\s*(?:(20\d{2})\s*[./年]\s*)?(\d{1,2})\s*[./月]\s*(\d{1,2})\s*日?/;
  const range = period.match(rangePattern) || (!isScrapPage ? text.match(rangePattern) : null);
  let from, to='';
  if(range){
    from=`${range[1]}-${String(+range[2]).padStart(2,'0')}-${String(+range[3]).padStart(2,'0')}`;
    to=`${range[4]||range[1]}-${String(+range[5]).padStart(2,'0')}-${String(+range[6]).padStart(2,'0')}`;
    if(to<from)throw new Error('開催期間を正しく読み取れませんでした。');
  }else{
    const start=(specialSite ? ticketSection.match(/(20\d{2})\s*[./年]\s*(\d{1,2})\s*[./月]\s*(\d{1,2})\s*日?(?:\s*[（(][^）)]+[）)])?\s*[~〜～]/) : null)
      || period.match(/(20\d{2})\s*[./年]\s*(\d{1,2})\s*[./月]\s*(\d{1,2})\s*日?/);
    if(!start)throw new Error('開催開始日をページから読み取れませんでした。');
    from=`${start[1]}-${String(+start[2]).padStart(2,'0')}-${String(+start[3]).padStart(2,'0')}`;
  }

  let duration = 120;
  const durationMatch = text.match(/所要時間[\s\S]{0,50}?(\d{2,3})\s*[～〜~\-－]?\s*(\d{2,3})?\s*分/);
  if (durationMatch) duration = +(durationMatch[2] || durationMatch[1]);

  let rules=[];
  const tmcDynamicSchedule = url.hostname === "escape.id" || url.hostname === "mysterycircus.jp" || (url.hostname === "realdgame.jp" && !isShopEventPage(url));
  try{rules=parseRules(scheduleSection(text,url))}catch(_){/* Some official event pages omit their session timetable. */}
  if (!rules.length && !tmcDynamicSchedule) throw new Error("曜日ごとの開始時刻を読み取れませんでした。");

  const venue = isShopEventPage(url)
    ? (text.match(/リアル脱出ゲーム[^\n]{0,24}店/)?.[0] || "リアル脱出ゲーム")
    : specialSite
    ? (ticketSection.match(/リアル脱出ゲーム[^\n]{0,24}店/)?.[0]?.trim() || "")
    : ["realdgame.jp","mysterycircus.jp"].includes(url.hostname)
    ? (text.match(/開催場所\s*\n+([^\n]+)/)?.[1]?.trim() || text.match(/東京ミステリーサーカス\s*4F/)?.[0] || "")
    : url.hostname === "tumbleweed.jp"
      ? (text.match(/スイッチ下北沢|タンブルウィード[^\n]{0,12}/)?.[0] || "")
      : "リドラの謎解きスタジオ";
  const address = text.match(/〒?\s*\d{3}-\d{4}\s*[^\n]{4,100}/)?.[0]?.trim()
    || text.match(/東京都[^\n]{5,100}(?:\d|階)[^\n]*/)?.[0]?.trim() || "";
  if (!venue) throw new Error("会場名をページから読み取れませんでした。");
  const event = { title, venue, address, from, to, duration, sourceUrl: url.toString(), rules };
  if (["realdgame.jp", "mysterycircus.jp"].includes(url.hostname)) {
    const scheduler = html.match(/<div\b(?=[^>]*\bid=["']_scheduler["'])[^>]*>/i)?.[0] || "";
    event.productId = scheduler.match(/\bdata-product-id=["'](\d+)["']/i)?.[1]
      || html.match(/\bdata-product-id=["'](\d+)["']/i)?.[1]
      || "";
  }
  return event;
}

function cleanTitle(value) {
  return value.replace(/^〖公式〗/,"").replace(/^リアル脱出ゲーム(?:×マジック)?[『「]/,"").replace(/[』」].*$/,'').replace(/\s*\|\s*(Tumbleweed|RIDDLER).*$/i, "").replace(/\s+/g, " ").trim();
}

function cleanShopEventTitle(value) {
  return value.split(/\s*[|｜]\s*/)[0].trim().replace(/^〖([^〗]+)〗/, "【$1】").replace(/\s+/g, " ");
}

function scheduleSection(text, url) {
  const host = url.hostname;
  if(host === "mysterycircus.jp" || (host === "realdgame.jp" && !isShopEventPage(url)))throw new Error("公演ページに開始時刻がありません。");
  const start = host === "tumbleweed.jp" ? text.search(/SCHEDULE|開催日程/i) : isShopEventPage(url) ? text.lastIndexOf("開催期間") : text.search(/スケジュール/);
  if (start < 0) throw new Error("公演スケジュール欄が見つかりませんでした。");
  const tail = text.slice(start);
  const end = host === "tumbleweed.jp" ? tail.search(/TICKET|チケット情報/i) : isShopEventPage(url) ? tail.search(/よくある質問/) : tail.search(/公演概要|アクセス/);
  return tail.slice(0, end > 0 ? end : 5000);
}

function parseRules(section) {
  const markers = [
    { re: /土日祝/g, days: [0, 6], holiday: true },
    { re: /平日/g, days: [1, 2, 3, 4, 5], holiday: false },
    { re: /日曜日\s*[・･、/]\s*祝日|日曜祝日/g, days: [0], holiday: true },
    { re: /日曜日/g, days: [0], holiday: false },
    { re: /土曜日/g, days: [6], holiday: false },
    { re: /金曜日/g, days: [5], holiday: false },
    { re: /月曜日/g, days: [1], holiday: false },
    { re: /火曜日/g, days: [2], holiday: false },
    { re: /水曜日/g, days: [3], holiday: false },
    { re: /木曜日/g, days: [4], holiday: false },
  ];
  const found = [];
  for (const marker of markers) for (const m of section.matchAll(marker.re)) found.push({ at: m.index, len: m[0].length, ...marker });
  found.sort((a, b) => a.at - b.at);
  const rules = [];
  for (let i = 0; i < found.length; i++) {
    const item = found[i], end = found[i + 1]?.at ?? Math.min(section.length, item.at + 180);
    const times = [...section.slice(item.at + item.len, end).matchAll(/(?:[01]?\d|2[0-3]):[0-5]\d/g)].map(x => x[0]);
    if (times.length) rules.push({ days: item.days, holidays: item.holiday, times: [...new Set(times)] });
  }
  for (const match of section.matchAll(/(\d{1,2})月(\d{1,2})日(?:\s*[（(][日月火水木金土][）)])?\s*[：:]\s*([^\n]+)/g)) {
    const times = [...new Set([...match[3].matchAll(/(?:[01]?\d|2[0-3]):[0-5]\d/g)].map(item => item[0]))];
    if (times.length) rules.push({ month: +match[1], day: +match[2], times });
  }
  return rules;
}

async function loadHolidays() {
  try {
    const cache = caches.default;
    const request = new Request(HOLIDAYS_URL);
    let response = await cache.match(request);
    if (!response) {
      response = await fetch(request, { signal: AbortSignal.timeout(5000) });
      if (response.ok) await cache.put(request, response.clone());
    }
    if (response?.ok) return new Set(Object.keys(await response.json()));
  } catch (_) { /* Weekend schedules remain usable if the holiday feed is unavailable. */ }
  return new Set();
}

function expandSessions(from, to, rules, holidays) {
  const sessions = [];
  const end=to||addDays(from,730);
  for (let date = from; date <= end; date = addDay(date)) {
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    const isHoliday = holidays.has(date);
    const dateOverride = rules.find(rule => rule.month === +date.slice(5, 7) && rule.day === +date.slice(8, 10));
    const weeklyRules = rules.filter(rule => rule.days);
    const holidayRules = weeklyRules.filter(rule => rule.holidays);
    const applicable = isHoliday && holidayRules.length
      ? holidayRules
      : weeklyRules.filter(rule => rule.days.includes(weekday));
    const times = dateOverride ? dateOverride.times : [...new Set(applicable.flatMap(rule => rule.times))];
    for (const time of times) sessions.push({ date, time });
  }
  return sessions;
}

function addDays(iso,count){let date=iso;for(let i=0;i<count;i++)date=addDay(date);return date}

function addDay(iso) {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}
