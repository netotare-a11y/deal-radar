import assert from 'node:assert/strict';
import test from 'node:test';
import {
  attachArbitrage, calcArbitrage, collectReverseSourcing, extractModelCodes, matchKreamItem,
} from '../src/arbitrage.mjs';
import { sendNtfyFashionAlerts } from '../src/notify/ntfy.mjs';
import { isDealAlertable } from '../src/notify/rules.mjs';

test('품번 추출: 실제 모델코드는 뽑고 29CM·시즌·용량 표기는 거른다', () => {
  const codes = extractModelCodes('[노스페이스] NJ1DR31A 24FW 100ML 29CM 특가 / 아디다스 JH8836 / DD1391-100');
  assert.deepEqual(codes, ['NJ1DR31A', 'JH8836', 'DD1391-100']);
});

test('품번 우선 매칭 및 체감 매입가·예상 순수익 계산', () => {
  const hot = [
    { id: '9001', name: 'Adidas Samba OG Core Black JH8836', brand: 'Adidas', price: 150000, kreamRank: 5 },
    { id: '9002', name: 'The North Face 1996 Eco Nuptse Jacket Black', brand: 'The North Face', price: 320000, kreamRank: 3 },
  ];
  const deal = {
    id: '29cm:1', kind: 'fashion', store: '무신사', brand: '아디다스',
    name: '[아디다스] 삼바 OG JH8836', price: '100,000원', discountRate: 30,
  };
  const matched = matchKreamItem(deal, hot);
  assert.equal(matched?.id, '9001');
  assert.equal(matched?.matchType, 'code');

  const cfg = { kreamFeePct: 3, kreamShipping: 3000, extraDiscountByStore: { 무신사: 12, '29CM': 5, default: 0 }, minProfit: 20000, minMarginPct: 15 };
  const arb = calcArbitrage(deal, matched, cfg);
  // 표시가 100,000 -> 무신사 -12% 체감 88,000 / 크림 150,000 - 수수료 4,500 - 배송비 3,000 = 142,500 -> 순수익 +54,500 (+62%)
  assert.equal(arb.effectiveBuyPrice, 88000);
  assert.equal(arb.expectedProfit, 54500);
  assert.equal(arb.marginPct, 62);
  assert.equal(arb.isProfitable, true);

  const enriched = attachArbitrage([deal], hot, cfg);
  assert.equal(enriched[0].best, true);
  assert.equal(isDealAlertable(enriched[0], { fashionDeals: { minDiscountRate: 50 }, notify: { dealOnBest: false, dealMinRecommend: 99 }, watchKeywords: [] }), true);
});

test('역방향 소싱 레이더: 크림 인기 상품이 29CM에 시세보다 싸게 남아있으면 잡아낸다', async () => {
  const hot = [
    { id: '7777', name: 'Adidas Samba OG JH8836', brand: 'Adidas', price: 170000, kreamRank: 4 },
  ];
  const fakeFetch = async () => ({
    ok: true,
    json: async () => ({
      data: [
        {
          itemNo: 555, itemName: '삼바 OG JH8836', frontBrandNameKor: '아디다스', frontBrandNameEng: 'ADIDAS',
          consumerPrice: 139000, imageUrl: '/item/555.jpg', heartCount: 80, reviewCount: 12, isSoldOut: false,
          saleInfoV2: { consumerPrice: 139000, totalSellPrice: 110000, totalSaleRate: 21 },
        },
      ],
    }),
  });
  const cfg = { arbitrage: { kreamFeePct: 3, kreamShipping: 3000, extraDiscountByStore: { '29CM': 5 }, minProfit: 20000, minMarginPct: 15, reverseLimit: 5 } };
  const hits = await collectReverseSourcing(hot, cfg, new Date('2026-12-03T03:00:00Z'), { fetchImpl: fakeFetch });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].reverse, true);
  assert.equal(hits[0].id, 'reverse:29cm:555');
  assert.equal(hits[0].arbitrage.isProfitable, true);
  assert.ok(hits[0].arbitrage.expectedProfit > 50000);

  const calls = [];
  await sendNtfyFashionAlerts([{ ...hits[0], alert: true }], {
    topicOrUrl: 'test-topic',
    now: new Date('2026-12-03T03:00:00Z'),
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 200 };
    },
  });
  assert.equal(calls.length, 1);
  const body = JSON.parse(calls[0].init.body);
  assert.deepEqual(body.tags, ['moneybag', 'fire']);
  assert.match(body.message, /예상 순수익/);
  assert.match(body.message, /체감/);
  assert.equal(body.actions.length, 2);
  assert.equal(body.actions[0].label, '상품 열기');
  assert.equal(body.actions[1].label, '크림 시세');
});

test('오매칭 방지: 일반 단어만 겹치는 스파오 플리스는 고가 협업 상품과 매칭되지 않는다', () => {
  const hot = [
    { id: '8888', name: 'Spao x Collab Basic Fleece Zip Up', brand: 'Spao', price: 200000, kreamRank: 10 },
  ];
  const deal = {
    id: 'ppomppu:1', kind: 'fashion', store: '네이버', brand: '스파오',
    name: '[1+1][리사이클] 스파오 베이직 퍼플리스 집업', price: '43,050원',
  };
  assert.equal(matchKreamItem(deal, hot), null);
  const nameOnlyArb = calcArbitrage(deal, { ...hot[0], matchType: 'name' }, { minProfit: 20000, minMarginPct: 15 });
  assert.equal(nameOnlyArb, null);
});
