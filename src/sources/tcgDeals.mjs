import { parseRss, toIso } from '../lib/rss.mjs';
import { decodeEntities, fetchText, safeUrl, sleep, stripTags } from '../lib/util.mjs';
import { parseDealTitle } from './ruliweb.mjs';
import { extractDiscountRate } from './fashionDeals.mjs';

const HUB = 'https://naverapihub.apigw.ntruss.com/search/v1';
const PPOMPPU_FEEDS = [
  { board: 'ppomppu', label: '뽐뿌', url: 'https://www.ppomppu.co.kr/rss.php?id=ppomppu' },
  { board: 'ppomppu4', label: '해외뽐뿌', url: 'https://www.ppomppu.co.kr/rss.php?id=ppomppu4' },
];

// 단독으로 나와도 TCG로 확신할 수 있는 키워드
const DIRECT_TCG_RE = /포켓몬\s*카드|포켓몬\s*tcg|pokemon\s*tcg|원피스\s*카드|원피스\s*tcg|one\s*piece\s*tcg|리프트바운드|riftbound|롤\s*tcg|로카나|lorcana|유희왕|디지몬\s*카드|매직\s*더\s*개더링|건담\s*카드게임|쿠키런\s*브레이버스|홀로라이브\s*카드|부스터\s*박스|부스터\s*팩|\btcg\b/i;

// 의류 원피스·신용카드 등 오탐 방지용 제외 키워드
const TCG_NOISE_RE = /신용카드|체크카드|할인카드|카드사|카드할인|기프트카드|상품권|교통카드|유심|요금제|블라우스|스커트|롱원피스|미니원피스|니트원피스|쉬폰|하객룩/;

// 박스/실드 제품 감시 시 단품·용품 제외
const ACCESSORY_OR_SINGLE_RE = /낱팩|1팩|단품|싱글|슬리브|프로텍터|탑로더|마그네틱|케이스|바인더|덱박스|플레이매트|매트|빈박스|빈통|중고|개봉|가챠|키링|스티커/;

export function isTcgText(text) {
  const s = String(text ?? '').trim();
  if (!s || TCG_NOISE_RE.test(s)) return false;
  return DIRECT_TCG_RE.test(s);
}

export function detectTcgSeries(text) {
  const s = String(text ?? '');
  if (/리프트바운드|riftbound|롤\s*tcg/i.test(s)) return '리프트바운드';
  if (/포켓몬|pokemon/i.test(s)) return '포켓몬 TCG';
  if (/원피스|one\s*piece/i.test(s)) return '원피스 TCG';
  if (/로카나|lorcana/i.test(s)) return '로카나';
  if (/유희왕/i.test(s)) return '유희왕';
  if (/디지몬/i.test(s)) return '디지몬 TCG';
  if (/매직\s*더\s*개더링|\bmtg\b/i.test(s)) return 'MTG';
  if (/건담/i.test(s)) return '건담 TCG';
  return 'TCG';
}

export function parsePpomppuTcgRss(xml, { board, label }, now = new Date()) {
  const items = parseRss(xml);
  const out = [];
  for (const item of items) {
    const title = decodeEntities(item.title ?? '').trim();
    const desc = stripTags(decodeEntities(item.description ?? ''));
    if (!isTcgText(title)) continue;

    const no = item.link?.match(/no=(\d+)/)?.[1] ?? encodeURIComponent(title).slice(0, 24);
    const parsed = parseDealTitle(title);
    const discountRate = extractDiscountRate(`${title} ${desc}`);
    const series = detectTcgSeries(title);

    out.push({
      id: `tcg:ppomppu:${board}:${no}`,
      kind: 'tcg',
      store: parsed.store || label,
      brand: series,
      name: `[${series}] ${parsed.name || title}`,
      title,
      price: parsed.price,
      originalPrice: null,
      discountRate,
      url: safeUrl(item.link?.replace(/^http:\/\//, 'https://')) ?? item.link,
      image: null,
      category: 'TCG 카드',
      best: /박스|box|정가|재입고|예약|특가|리프트바운드|151/i.test(title) || (discountRate ?? 0) >= 30,
      recommend: 0,
      hits: 0,
      replies: 0,
      postedAt: toIso(item.pubDate) ?? now.toISOString(),
    });
  }
  return out;
}

export function parseNaverTcgItems(rawItems, target, now = new Date()) {
  const minPrice = Number(target.minPrice ?? 20000);
  const maxPrice = Number(target.maxPrice ?? 150000);
  const mustInclude = (target.mustInclude ?? []).map((w) => w.toLowerCase());
  const out = [];

  for (const raw of rawItems ?? []) {
    const title = stripTags(decodeEntities(raw.title ?? '')).trim();
    if (!title || ACCESSORY_OR_SINGLE_RE.test(title) || TCG_NOISE_RE.test(title)) continue;
    const low = title.toLowerCase();
    if (mustInclude.length && !mustInclude.every((w) => low.includes(w))) continue;

    const lprice = Number(raw.lprice ?? 0);
    if (!Number.isFinite(lprice) || lprice < minPrice || lprice > maxPrice) continue;

    const pid = String(raw.productId ?? encodeURIComponent(title).slice(0, 24));
    const store = String(raw.mallName ?? '네이버쇼핑').trim() || '네이버쇼핑';
    const series = target.series || detectTcgSeries(title);
    const priceText = `${lprice.toLocaleString('en-US')}원`;

    out.push({
      id: `tcg:naver:${pid}`,
      kind: 'tcg',
      store,
      brand: series,
      name: `[${series}] ${title}`,
      title: `[TCG ${store}] ${title} (${priceText})`,
      price: priceText,
      sellPrice: lprice,
      originalPrice: target.retailPrice ?? null,
      discountRate: target.retailPrice && lprice < target.retailPrice
        ? Math.round(((target.retailPrice - lprice) / target.retailPrice) * 100)
        : null,
      url: safeUrl(raw.link) ?? raw.link,
      image: safeUrl(raw.image),
      category: 'TCG 카드',
      best: true,
      recommend: 0,
      hits: 0,
      replies: 0,
      postedAt: now.toISOString(),
    });
  }
  return out.sort((a, b) => (a.sellPrice ?? 0) - (b.sellPrice ?? 0)).slice(0, target.limit ?? 3);
}

export async function collectNaverTcgShop(watchBoxes = [], creds = null, now = new Date(), { fetchImpl = fetch } = {}) {
  if (!creds?.id || !creds?.secret || !watchBoxes.length) return [];
  const byId = new Map();
  for (const target of watchBoxes) {
    const params = new URLSearchParams({ query: target.query, display: '20', sort: 'asc', format: 'json' });
    const res = await fetchImpl(`${HUB}/shop?${params}`, {
      headers: { 'X-NCP-APIGW-API-KEY-ID': creds.id, 'X-NCP-APIGW-API-KEY': creds.secret },
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 401 || res.status === 403) break;
    if (!res.ok) continue;
    const json = await res.json();
    for (const deal of parseNaverTcgItems(json?.items ?? [], target, now)) {
      if (!byId.has(deal.id)) byId.set(deal.id, deal);
    }
    await sleep(150);
  }
  return [...byId.values()];
}

export async function collectTcgDeals(config = {}, { naverCreds = null, now = new Date(), fetchImpl = fetch } = {}) {
  const cfg = config.tcgDeals ?? {};
  const watchBoxes = cfg.watchBoxes ?? [];
  const [ppomppuRes, naverRes] = await Promise.allSettled([
    Promise.allSettled(PPOMPPU_FEEDS.map(async (feed) => parsePpomppuTcgRss(await fetchText(feed.url), feed, now))),
    collectNaverTcgShop(watchBoxes, naverCreds, now, { fetchImpl }),
  ]);

  const byId = new Map();
  if (ppomppuRes.status === 'fulfilled') {
    for (const r of ppomppuRes.value) {
      if (r.status === 'fulfilled') for (const d of r.value) byId.set(d.id, d);
    }
  }
  if (naverRes.status === 'fulfilled') {
    for (const d of naverRes.value) byId.set(d.id, d);
  }
  return [...byId.values()].sort((a, b) => String(b.postedAt).localeCompare(String(a.postedAt)));
}
