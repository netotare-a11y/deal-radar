import { safeUrl } from './lib/util.mjs';
import { brandOf } from './sourcing.mjs';

const API_29CM = 'https://search-api.29cm.co.kr/api/v4/products';
const IMG_29CM = 'https://img.29cm.co.kr';

const IGNORE_CODES = new Set(['29CM', '100ML', '200ML', '300ML', '500ML', '100MM', '200MM', '24FW', '24SS', '25FW', '25SS', '26FW', '26SS', '27FW', '27SS']);
const GENERIC_WORDS = new Set([
  '남성', '여성', '공용', '유니섹스', '키즈', '정품', '국내', '해외', '직구', '무료배송', '할인', '특가', '1+1',
  '베이직', '집업', '플리스', '퍼플리스', '후리스', '하이브리드', '클라우드', '리사이클', '스탠다드', '에센셜',
  '레귤러', '오버핏', '루즈핏', '슬림핏', '세미오버', 'basic', 'zip', 'zipup', 'fleece', 'hybrid', 'cloud',
  'recycle', 'standard', 'essential', 'regular', 'oversized',
  '블랙', '화이트', '그레이', '네이비', '베이지', '브라운', '카키', '크림', '아이보리', '실버', '그린', '블루', '레드', '핑크',
  'black', 'white', 'grey', 'gray', 'navy', 'beige', 'brown', 'khaki', 'cream', 'ivory', 'silver', 'green', 'blue', 'red', 'pink',
  'mens', 'womens', 'unisex', 'kids', 'the', 'and', 'with', 'for', 'edition', 'version',
  '자켓', '재킷', '패딩', '다운', '후드', '후디', '맨투맨', '니트', '코트', '팬츠', '바지', '셔츠', '티셔츠', '운동화', '스니커즈',
  'jacket', 'hoodie', 'shirt', 'tee', 'pants', 'coat', 'shoes', 'sneakers', 'cap', 'bag',
]);

/** 상품명에서 품번/모델코드 후보를 뽑는다. 예: NJ1DR31A, JH8836, DD1391-100, U990GL6 */
export function extractModelCodes(text) {
  const matches = String(text ?? '').toUpperCase().match(/\b[A-Z0-9]{2,8}(?:-[A-Z0-9]{2,6})?\b/g) ?? [];
  const codes = [];
  for (const raw of matches) {
    const clean = raw.replace(/-/g, '');
    if (clean.length < 5 || clean.length > 14) continue;
    if (!/[A-Z]/.test(clean) || !/\d/.test(clean)) continue;
    if (IGNORE_CODES.has(clean)) continue;
    if (/^\d{2,3}(MM|CM|ML|KG|OZ|FW|SS)$/.test(clean)) continue;
    if (!codes.includes(raw)) codes.push(raw);
  }
  return codes;
}

const meaningfulTokens = (text) => String(text ?? '').toLowerCase()
  .replace(/[()[\]{}·,/&'"!?:+]/g, ' ')
  .split(/\s+/)
  .filter((w) => w.length >= 2 && !GENERIC_WORDS.has(w));

/** "183,200원" 같은 가격 문자열에서 원화 숫자를 뽑는다. */
export function parseKrwPrice(price) {
  if (Number.isFinite(price) && price > 0) return Math.round(price);
  const s = String(price ?? '');
  if (!s || /\$|달러|불/.test(s)) return null;
  const m = s.match(/(\d{1,3}(?:,\d{3})+|\d{4,})/);
  return m ? Number(m[1].replaceAll(',', '')) : null;
}

/** 딜 상품과 크림 인기 목록(hot)에서 품번 우선 → 브랜드+핵심 단어 순으로 매칭한다. */
export function matchKreamItem(deal, hot = []) {
  const dealText = `${deal.brand ?? ''} ${deal.name ?? ''} ${deal.title ?? ''}`;
  const dealCodes = extractModelCodes(dealText);
  const candidates = (hot ?? []).filter((h) => h && Number.isFinite(h.price) && h.price > 0 && h.name);

  if (dealCodes.length) {
    for (const h of candidates) {
      const hCodes = extractModelCodes(h.name);
      const hit = dealCodes.find((c) => hCodes.some((hc) => hc === c || hc.replace(/-/g, '') === c.replace(/-/g, '')));
      if (hit) return { ...h, matchType: 'code', matchedCode: hit };
    }
  }

  const dealBrand = brandOf(dealText);
  const dealToks = meaningfulTokens(dealText).filter((t) => !dealBrand || !t.includes(dealBrand));
  if (!dealBrand || dealToks.length < 2) return null;

  let best = null;
  let bestScore = 0;
  for (const h of candidates) {
    const hText = `${h.brand ?? ''} ${h.name}`;
    if (brandOf(hText) !== dealBrand) continue;
    const hToks = new Set(meaningfulTokens(hText));
    const shared = dealToks.filter((t) => hToks.has(t)).length;
    if (shared >= 2 && shared > bestScore) {
      bestScore = shared;
      best = { ...h, matchType: 'name', matchedTokens: shared };
    }
  }
  return best;
}

/** 내 실제 체감 매입가(등급·쿠폰·적립금 추가 할인)와 크림 수수료/배송비를 반영한 예상 순수익 계산. */
export function calcArbitrage(deal, kreamItem, cfg = {}) {
  if (!kreamItem || !Number.isFinite(kreamItem.price) || kreamItem.price <= 0) return null;
  const listedPrice = parseKrwPrice(deal.sellPrice ?? deal.price);
  if (!listedPrice || listedPrice <= 0) return null;

  const extraMap = cfg.extraDiscountByStore ?? {};
  const extraDiscountPct = Number(extraMap[deal.store] ?? extraMap.default ?? 0);
  const kreamFeePct = Number(cfg.kreamFeePct ?? 3.0);
  const kreamShipping = Number(cfg.kreamShipping ?? 3000);
  const minProfit = Number(cfg.minProfit ?? 20000);
  const minMarginPct = Number(cfg.minMarginPct ?? 15);

  const effectiveBuyPrice = Math.round(listedPrice * (1 - extraDiscountPct / 100));
  const kreamPrice = Math.round(kreamItem.price);
  const matchType = kreamItem.matchType ?? 'name';
  // 이름 매칭에서 크림가가 매입가의 2.5배를 넘으면 다른 모델(협업 등) 오매칭으로 보고 버린다.
  if (matchType !== 'code' && kreamPrice > listedPrice * 2.5) return null;

  const kreamFee = Math.round(kreamPrice * (kreamFeePct / 100));
  const netProceeds = kreamPrice - kreamFee - kreamShipping;
  const expectedProfit = netProceeds - effectiveBuyPrice;
  const marginPct = effectiveBuyPrice > 0 ? Math.round((expectedProfit / effectiveBuyPrice) * 100) : 0;
  // 품번이 완전히 일치한 경우에만 순수익 알림·배지 대상(isProfitable)으로 인정한다.
  const isProfitable = matchType === 'code' && expectedProfit >= minProfit && marginPct >= minMarginPct;

  return {
    kreamId: String(kreamItem.id),
    kreamName: kreamItem.name,
    kreamUrl: `https://kream.co.kr/products/${kreamItem.id}`,
    kreamPrice,
    matchType,
    matchedCode: kreamItem.matchedCode ?? null,
    listedPrice,
    extraDiscountPct,
    effectiveBuyPrice,
    kreamFee,
    kreamShipping,
    expectedProfit,
    marginPct,
    isProfitable,
  };
}

/** 수집된 의류·TCG 딜 목록에 크림 시세·순수익 정보를 붙인다. */
export function attachArbitrage(deals, hot, cfg = {}) {
  return (deals ?? []).map((deal) => {
    if ((deal.kind !== 'fashion' && deal.kind !== 'tcg') || deal.arbitrage) return deal;
    const match = matchKreamItem(deal, hot);
    if (!match) return deal;
    const arb = calcArbitrage(deal, match, cfg);
    if (!arb) return deal;
    return {
      ...deal,
      best: deal.best || arb.isProfitable,
      arbitrage: arb,
    };
  });
}

/** 크림 인기 상품에서 29CM 역검색용 쿼리를 만든다. (품번 우선, 없으면 브랜드+핵심 단어) */
export function reverseSearchQuery(item) {
  const codes = extractModelCodes(item.name);
  if (codes.length) return codes[0];
  const toks = meaningfulTokens(`${item.brand ?? ''} ${item.name}`).slice(0, 3);
  return toks.join(' ').trim();
}

/** 역방향 소싱 레이더: 크림 인기/급등 상품이 29CM에 시세 대비 싸게 남아있는지 역추적한다. */
export async function collectReverseSourcing(hot = [], config = {}, now = new Date(), { fetchImpl = fetch } = {}) {
  const arbCfg = config.arbitrage ?? {};
  const limit = Number(arbCfg.reverseLimit ?? 15);
  const targets = (hot ?? [])
    .filter((h) => Number.isFinite(h.price) && h.price >= 50000)
    .filter((h) => (h.kreamRank && h.kreamRank <= 30) || (h.freshRank && h.freshRank <= 20) || (h.wishDelta && h.wishDelta > 0) || (Number.isFinite(h.premium) && h.premium >= 10))
    .slice(0, limit);

  const byId = new Map();
  const results = await Promise.allSettled(targets.map(async (kreamItem) => {
    const query = reverseSearchQuery(kreamItem);
    if (!query || query.length < 3) return [];
    const url = `${API_29CM}?keyword=${encodeURIComponent(query)}&limit=10&offset=0`;
    const res = await fetchImpl(url, {
      headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) return [];
    const json = await res.json();
    const hits = [];
    for (const raw of json?.data ?? []) {
      if (!raw || raw.isSoldOut || !raw.itemNo || !raw.itemName) continue;
      const sale = raw.saleInfoV2 ?? {};
      const sellPrice = Number(sale.totalSellPrice ?? raw.lastSalePrice ?? 0);
      const consumerPrice = Number(sale.consumerPrice ?? raw.consumerPrice ?? 0);
      const discountRate = Number(sale.totalSaleRate ?? raw.lastSalePercent ?? 0);
      if (!sellPrice) continue;

      const brand = String(raw.frontBrandNameKor || raw.frontBrandNameEng || '').trim();
      const dealDraft = {
        store: '29CM',
        brand,
        name: `[${brand}] ${raw.itemName.trim()}`,
        title: `[29CM] [${brand}] ${raw.itemName.trim()}`,
        sellPrice,
      };
      // 역검색 결과가 실제 해당 크림 상품과 품번 또는 브랜드+핵심 단어로 일치하는지 재검증
      const verified = matchKreamItem(dealDraft, [kreamItem]);
      if (!verified) continue;
      const arb = calcArbitrage(dealDraft, verified, arbCfg);
      if (!arb?.isProfitable) continue;

      const priceText = `${sellPrice.toLocaleString('en-US')}원`;
      const image = raw.imageUrl
        ? safeUrl(raw.imageUrl.startsWith('http') ? raw.imageUrl : `${IMG_29CM}${raw.imageUrl}`)
        : null;

      hits.push({
        id: `reverse:29cm:${raw.itemNo}`,
        kind: 'fashion',
        reverse: true,
        store: '29CM',
        brand,
        name: `[${brand}] ${raw.itemName.trim()}`,
        title: `[역추적 29CM] [${brand}] ${raw.itemName.trim()} (${priceText} · 예상 순수익 +${arb.expectedProfit.toLocaleString('ko-KR')}원)`,
        price: priceText,
        originalPrice: consumerPrice || null,
        discountRate: discountRate > 0 ? discountRate : null,
        url: `https://product.29cm.co.kr/catalog/${raw.itemNo}`,
        image,
        category: '의류/패션',
        best: true,
        recommend: Number(raw.heartCount ?? 0),
        hits: 0,
        replies: Number(raw.reviewCount ?? 0),
        postedAt: now.toISOString(),
        arbitrage: arb,
      });
    }
    return hits;
  }));

  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    for (const deal of r.value) {
      const prev = byId.get(deal.id);
      if (!prev || deal.arbitrage.expectedProfit > prev.arbitrage.expectedProfit) byId.set(deal.id, deal);
    }
  }
  return [...byId.values()].sort((a, b) => b.arbitrage.expectedProfit - a.arbitrage.expectedProfit);
}
