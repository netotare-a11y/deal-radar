import { parseRss, toIso } from '../lib/rss.mjs';
import { decodeEntities, fetchText, safeUrl, stripTags } from '../lib/util.mjs';
import { parseDealTitle } from './ruliweb.mjs';

const API_29CM = 'https://search-api.29cm.co.kr/api/v4/products';
const IMG_29CM = 'https://img.29cm.co.kr';
const PPOMPPU_FEEDS = [
  { board: 'ppomppu', label: '뽐뿌', url: 'https://www.ppomppu.co.kr/rss.php?id=ppomppu' },
  { board: 'ppomppu4', label: '해외뽐뿌', url: 'https://www.ppomppu.co.kr/rss.php?id=ppomppu4' },
];

const FASHION_KEYWORDS = [
  '자켓', '재킷', '패딩', '다운', '플리스', '후드', '후디', '맨투맨', '스웨트', '니트', '가디건',
  '코트', '점퍼', '바람막이', '아노락', '셔츠', '티셔츠', '반팔', '긴팔', '팬츠', '바지', '데님',
  '청바지', '슬랙스', '트레이닝', '조거', '반바지', '스커트', '원피스', '운동화', '스니커즈',
  '부츠', '로퍼', '샌들', '슬리퍼', '모자', '볼캡', '비니', '백팩', '크로스백', '무신사', '29cm',
  'ssense', '엔드클로딩', '파페치', '미스터포터', '아울렛', '의류',
];

const NON_FASHION_KEYWORDS = [
  '만두', '햇반', '라면', '짜파게티', '닭다리', '유정란', '상추', '호두과자', '요금제', '통신',
  '기프티콘', '상품권', '세제', '휴지', '물티슈', '기저귀', '사료', '모래', '치킨', '피자',
  '커피', '생수', '음료', '우유', '삼겹살', '한우', '돼지', '사과', '귤', '김치', '참치',
  'ssd', 'ram', '그래픽카드', '모니터', '키보드', '마우스', '공유기', '충전기', '보조배터리',
];

const norm = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, '');

export function extractDiscountRate(text) {
  const s = String(text ?? '');
  const m = s.match(/(\d{2})\s*%/);
  if (m) {
    const n = Number(m[1]);
    if (n >= 10 && n <= 95) return n;
  }
  if (/반값/.test(s)) return 50;
  return null;
}

export function isFashionText(text, brands = []) {
  const low = String(text ?? '').toLowerCase();
  if (!low) return false;
  if (NON_FASHION_KEYWORDS.some((kw) => low.includes(kw))) return false;
  if (brands.some((b) => b && low.includes(b.toLowerCase()))) return true;
  return FASHION_KEYWORDS.some((kw) => low.includes(kw));
}

export function parse29cmItems(rawList, brandQuery, { minDiscountRate = 50, minConsumerPrice = 30000, now = new Date() } = {}) {
  const qNorm = norm(brandQuery);
  const out = [];
  for (const item of rawList ?? []) {
    if (!item || item.isSoldOut) continue;
    const sale = item.saleInfoV2 ?? {};
    const discountRate = Number(sale.totalSaleRate ?? item.lastSalePercent ?? 0);
    const sellPrice = Number(sale.totalSellPrice ?? item.lastSalePrice ?? 0);
    const consumerPrice = Number(sale.consumerPrice ?? item.consumerPrice ?? 0);
    if (!Number.isFinite(discountRate) || discountRate < minDiscountRate) continue;
    if (consumerPrice > 0 && consumerPrice < minConsumerPrice) continue;

    const brandKor = String(item.frontBrandNameKor ?? '').trim();
    const brandEng = String(item.frontBrandNameEng ?? '').trim();
    const brand = brandKor || brandEng || brandQuery;
    const hay = norm(`${brandKor} ${brandEng} ${item.itemName ?? ''}`);
    if (qNorm && !hay.includes(qNorm)) continue;

    const itemName = String(item.itemName ?? '').trim();
    if (!item.itemNo || !itemName) continue;
    const priceText = sellPrice > 0 ? `${sellPrice.toLocaleString('en-US')}원` : '';
    const image = item.imageUrl
      ? safeUrl(item.imageUrl.startsWith('http') ? item.imageUrl : `${IMG_29CM}${item.imageUrl}`)
      : null;

    out.push({
      id: `29cm:${item.itemNo}`,
      kind: 'fashion',
      store: '29CM',
      brand,
      name: `[${brand}] ${itemName}`,
      title: `[29CM] [${brand}] ${itemName} (${discountRate}% 할인 · ${priceText})`,
      price: priceText,
      originalPrice: consumerPrice || null,
      discountRate,
      url: `https://product.29cm.co.kr/catalog/${item.itemNo}`,
      image,
      category: '의류/패션',
      best: discountRate >= 60,
      recommend: Number(item.heartCount ?? 0),
      hits: 0,
      replies: Number(item.reviewCount ?? 0),
      postedAt: now.toISOString(),
    });
  }
  return out;
}

export async function collect29cm(brands, { minDiscountRate = 50, minConsumerPrice = 30000, now = new Date() } = {}) {
  const byId = new Map();
  const uniqueBrands = [...new Set((brands ?? []).map((b) => String(b).trim()).filter(Boolean))];
  const results = await Promise.allSettled(uniqueBrands.map(async (brand) => {
    const url = `${API_29CM}?keyword=${encodeURIComponent(brand)}&limit=50&offset=0`;
    const res = await fetch(url, {
      headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`29CM ${brand} ${res.status}`);
    const json = await res.json();
    return parse29cmItems(json?.data ?? [], brand, { minDiscountRate, minConsumerPrice, now });
  }));

  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    for (const deal of r.value) {
      const prev = byId.get(deal.id);
      if (!prev || deal.discountRate > prev.discountRate) byId.set(deal.id, deal);
    }
  }
  return [...byId.values()].sort((a, b) => b.discountRate - a.discountRate || b.recommend - a.recommend);
}

export function parsePpomppuRss(xml, { board, label }, brands = [], now = new Date()) {
  const items = parseRss(xml);
  const out = [];
  for (const item of items) {
    const title = decodeEntities(item.title ?? '').trim();
    const desc = stripTags(decodeEntities(item.description ?? ''));
    if (!title) continue;
    if (!isFashionText(title, brands)) continue;

    const no = item.link?.match(/no=(\d+)/)?.[1] ?? encodeURIComponent(title).slice(0, 24);
    const parsed = parseDealTitle(title);
    const discountRate = extractDiscountRate(`${title} ${desc}`);
    const matchedBrand = brands.find((b) => b && title.toLowerCase().includes(b.toLowerCase())) ?? '';

    out.push({
      id: `ppomppu:${board}:${no}`,
      kind: 'fashion',
      store: parsed.store || label,
      brand: matchedBrand,
      name: parsed.name || title,
      title,
      price: parsed.price,
      originalPrice: null,
      discountRate,
      url: safeUrl(item.link?.replace(/^http:\/\//, 'https://')) ?? item.link,
      image: null,
      category: '의류/패션',
      best: (discountRate ?? 0) >= 50 || /역대가|초특가|대란/.test(title),
      recommend: 0,
      hits: 0,
      replies: 0,
      postedAt: toIso(item.pubDate) ?? now.toISOString(),
    });
  }
  return out;
}

export async function collectPpomppuFashion(brands = [], now = new Date()) {
  const byId = new Map();
  const results = await Promise.allSettled(PPOMPPU_FEEDS.map(async (feed) => {
    const xml = await fetchText(feed.url);
    return parsePpomppuRss(xml, feed, brands, now);
  }));
  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    for (const deal of r.value) byId.set(deal.id, deal);
  }
  return [...byId.values()].sort((a, b) => String(b.postedAt).localeCompare(String(a.postedAt)));
}

export async function collectFashionDeals(config = {}, now = new Date()) {
  const cfg = config.fashionDeals ?? {};
  const brands = cfg.brands ?? config.watchKeywords ?? [];
  const minDiscountRate = cfg.minDiscountRate ?? 50;
  const minConsumerPrice = cfg.minConsumerPrice ?? 30000;

  const [from29cm, fromPpomppu] = await Promise.allSettled([
    collect29cm(brands, { minDiscountRate, minConsumerPrice, now }),
    collectPpomppuFashion(brands, now),
  ]);

  const list = [
    ...(from29cm.status === 'fulfilled' ? from29cm.value : []),
    ...(fromPpomppu.status === 'fulfilled' ? fromPpomppu.value : []),
  ];
  const errors = [];
  if (from29cm.status === 'rejected') errors.push(`29CM: ${from29cm.reason?.message}`);
  if (fromPpomppu.status === 'rejected') errors.push(`뽐뿌: ${fromPpomppu.reason?.message}`);
  if (!list.length && errors.length === 2) throw new Error(errors.join(' / '));

  return { deals: list, errors };
}
