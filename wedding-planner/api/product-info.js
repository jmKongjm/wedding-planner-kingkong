// 상품 링크를 받아 제품명, 가격, 판매처를 찾아 돌려줘요 (혼수 후보 비교용)
// 1) 페이지를 직접 열어 메타 태그, 구조화 데이터(JSON-LD), 가격 정보를 읽어요
// 2) 쇼핑몰이 막거나 정보가 부족하면 Claude 웹 검색으로 한 번 더 찾아요
import { DEFAULT_MODEL } from "./_claude.js";

export const config = { maxDuration: 60 };

const STORES = [
  ["coupang.com", "쿠팡"], ["smartstore.naver.com", "네이버 스마트스토어"], ["brand.naver.com", "네이버 브랜드스토어"],
  ["shopping.naver.com", "네이버쇼핑"], ["11st.co.kr", "11번가"], ["gmarket.co.kr", "G마켓"], ["auction.co.kr", "옥션"],
  ["ssg.com", "SSG.COM"], ["lotteon.com", "롯데ON"], ["e-himart.co.kr", "롯데하이마트"], ["samsung.com", "삼성닷컴"],
  ["lge.co.kr", "LG전자"], ["ohou.se", "오늘의집"], ["danawa.com", "다나와"], ["ikea.com", "이케아"],
  ["hmall.com", "현대Hmall"], ["thehyundai.com", "더현대닷컴"], ["shinsegae.com", "신세계몰"], ["kurly.com", "컬리"],
  ["emart.ssg.com", "이마트몰"], ["interpark.com", "인터파크"], ["wemakeprice.com", "위메프"], ["tmon.co.kr", "티몬"],
  ["musinsa.com", "무신사"], ["29cm.co.kr", "29CM"], ["kakao.com", "카카오톡 선물하기"], ["aliexpress.com", "알리익스프레스"],
  ["cj.net", "CJ온스타일"], ["cjonstyle.com", "CJ온스타일"], ["gsshop.com", "GS SHOP"], ["lotteimall.com", "롯데홈쇼핑"],
  ["hanssem.com", "한샘"], ["iloom.com", "일룸"], ["livart.co.kr", "리바트"], ["jakomo.co.kr", "자코모"],
];

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function storeOf(host) {
  const h = host.replace(/^www\.|^m\./, "");
  const hit = STORES.find(([d]) => h === d || h.endsWith("." + d));
  return hit ? hit[1] : "";
}

// 내부망 주소로 요청을 보내지 않게 막아요
function blockedHost(host) {
  const h = host.toLowerCase();
  if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || h === "metadata.google.internal") return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) {
    const [a, b] = h.split(".").map(Number);
    if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return true;
  }
  if (h.includes(":")) return true; // IPv6 직접 입력은 받지 않아요
  return false;
}

const decodeEntities = (s) =>
  String(s || "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/\s+/g, " ").trim();

function meta(html, key) {
  const re1 = new RegExp(`<meta[^>]+(?:property|name|itemprop)=["']${key}["'][^>]*content=["']([^"']*)["']`, "i");
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name|itemprop)=["']${key}["']`, "i");
  const m = html.match(re1) || html.match(re2);
  return m ? decodeEntities(m[1]) : "";
}

const toPrice = (v) => {
  if (v === null || v === undefined) return 0;
  const n = Math.round(Number(String(v).replace(/[^\d.]/g, "")));
  return Number.isFinite(n) && n >= 100 && n < 2e9 ? n : 0;
};

function fromJsonLd(html) {
  const out = { name: "", price: 0, brand: "" };
  const blocks = html.match(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi) || [];
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(visit);
    const t = [].concat(node["@type"] || []).map(String);
    if (t.some((x) => /Product/i.test(x))) {
      if (!out.name && node.name) out.name = decodeEntities(node.name);
      const offers = [].concat(node.offers || []);
      for (const o of offers) {
        const p = toPrice(o?.price ?? o?.lowPrice ?? o?.priceSpecification?.price);
        if (p && !out.price) out.price = p;
      }
      if (!out.brand && node.brand) out.brand = decodeEntities(node.brand.name || node.brand);
    }
    if (node["@graph"]) visit(node["@graph"]);
  };
  for (const b of blocks) {
    const body = b.replace(/^<script[^>]*>/i, "").replace(/<\/script>$/i, "").trim();
    try { visit(JSON.parse(body)); } catch { /* 깨진 JSON-LD는 건너뛰어요 */ }
  }
  return out;
}

// 쇼핑몰 내부 데이터에 흔히 들어 있는 가격 키 (할인가를 먼저 봐요)
function fromScripts(html) {
  for (const k of ["discountedSalePrice", "finalPrice", "salePrice", "sellPrice", "lowPrice", "dcPrice", "price"]) {
    const m = html.match(new RegExp(`["']${k}["']\\s*:\\s*["']?(\\d{3,10})`));
    if (m) { const p = toPrice(m[1]); if (p) return p; }
  }
  return 0;
}

function cleanName(name, store) {
  let n = decodeEntities(name)
    .replace(/^\[[^\]]{1,20}\]\s*/, "")
    .replace(/\s*[-|:]\s*(쿠팡!?|11번가|G마켓|옥션|SSG\.COM|롯데ON|네이버.*|오늘의집.*|다나와.*)$/i, "");
  if (store) n = n.replace(new RegExp(`\\s*[-|:]\\s*${store.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*$`), "");
  n = n.replace(/\s*:\s*[^:]{1,30}$/, (m) => (n.length - m.length > 8 ? "" : m));
  return n.trim().slice(0, 120);
}

async function readPage(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    const r = await fetch(url, {
      redirect: "follow",
      signal: ctrl.signal,
      headers: { "User-Agent": UA, "Accept": "text/html,application/xhtml+xml", "Accept-Language": "ko-KR,ko;q=0.9" },
    });
    const finalUrl = r.url || url;
    if (!r.ok) return { finalUrl, status: r.status, html: "" };
    const buf = Buffer.from(await r.arrayBuffer()).subarray(0, 2_500_000);
    const ct = r.headers.get("content-type") || "";
    let cs = (ct.match(/charset=([\w-]+)/i) || [])[1] || "";
    if (!cs) cs = (buf.subarray(0, 4000).toString("latin1").match(/<meta[^>]+charset=["']?([\w-]+)/i) || [])[1] || "utf-8";
    let html;
    try { html = new TextDecoder(cs.toLowerCase() === "ks_c_5601-1987" ? "euc-kr" : cs).decode(buf); } catch { html = buf.toString("utf8"); }
    return { finalUrl, status: r.status, html };
  } catch (e) {
    return { finalUrl: url, status: 0, html: "", err: e?.name === "AbortError" ? "timeout" : String(e?.message || e) };
  } finally {
    clearTimeout(timer);
  }
}

async function askClaude(url, partial) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  const model = (process.env.ANTHROPIC_MODEL || DEFAULT_MODEL).trim();
  const hint = partial.name ? `\n참고: 페이지 제목은 "${partial.name}"이에요.` : "";
  const body = {
    model,
    max_tokens: 800,
    system:
      "쇼핑몰 상품 링크의 제품명, 현재 판매가, 판매처를 찾아요. 웹 검색으로 확인한 내용만 쓰고, 찾지 못한 값은 비워요. 가격은 원 단위 숫자만, 할인가가 있으면 할인가로 씁니다. 최종 답변은 JSON 하나만 출력합니다. 형식: {\"name\":\"브랜드와 모델명을 포함한 제품명\",\"price\":숫자 또는 0,\"store\":\"판매처\"}",
    messages: [{ role: "user", content: `상품 링크: ${url}${hint}` }],
    tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 3, user_location: { type: "approximate", country: "KR", timezone: "Asia/Seoul" } }],
  };
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify(body),
    });
    if (!r.ok) return null;
    const d = await r.json();
    const txt = (d.content || []).filter((b) => b.type === "text").map((b) => b.text || "").join("");
    const i = txt.lastIndexOf("{"), j = txt.lastIndexOf("}");
    if (i < 0 || j < i) return null;
    const o = JSON.parse(txt.slice(i, j + 1));
    return { name: cleanName(String(o.name || ""), ""), price: toPrice(o.price), store: String(o.store || "").slice(0, 40) };
  } catch {
    return null;
  }
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  let url;
  try {
    url = new URL(String((req.body || {}).url || "").trim());
  } catch {
    return res.status(400).json({ error: "올바른 링크가 아니에요" });
  }
  if (!/^https?:$/.test(url.protocol) || blockedHost(url.hostname)) return res.status(400).json({ error: "이 주소는 열 수 없어요" });

  const page = await readPage(url.href);
  let host = url.hostname;
  try { host = new URL(page.finalUrl).hostname; } catch { /* 원래 주소 유지 */ }
  const store0 = storeOf(host) || storeOf(url.hostname);

  let name = "", price = 0, brand = "", image = "", siteName = "";
  if (page.html) {
    const h = page.html;
    const ld = fromJsonLd(h);
    siteName = meta(h, "og:site_name");
    name = ld.name || meta(h, "og:title") || meta(h, "twitter:title") || decodeEntities((h.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "");
    price = ld.price || toPrice(meta(h, "product:sale_price:amount")) || toPrice(meta(h, "product:price:amount")) || toPrice(meta(h, "og:price:amount")) || toPrice(meta(h, "price")) || fromScripts(h);
    brand = ld.brand;
    image = meta(h, "og:image");
  }
  let store = store0 || siteName;
  name = cleanName(name, store);
  if (/^(access denied|just a moment|attention required|보안|로봇|잠시만)/i.test(name)) name = "";

  let via = "page";
  if (!name || !price) {
    const ai = await askClaude(page.finalUrl || url.href, { name });
    if (ai) {
      if (!name && ai.name) name = ai.name;
      if (!price && ai.price) price = ai.price;
      if (!store && ai.store) store = ai.store;
      if (ai.name || ai.price) via = name && page.html ? "page+ai" : "ai";
    }
  }
  if (brand && name && !name.includes(brand)) name = `${brand} ${name}`;

  if (!name && !price) {
    return res.status(200).json({ ok: false, store, finalUrl: page.finalUrl, reason: page.status ? `쇼핑몰이 응답하지 않았어요 (${page.status})` : "쇼핑몰에 연결하지 못했어요" });
  }
  return res.status(200).json({ ok: true, name, price, store, image, via, finalUrl: page.finalUrl });
}
