import assert from 'node:assert/strict';
import test from 'node:test';
import { extractDiscountRate, isFashionText, parse29cmItems, parsePpomppuRss } from '../src/sources/fashionDeals.mjs';
import { isDealAlertable } from '../src/notify/rules.mjs';
import { isQuietNow, pickNewFashionAlerts, resolveNtfyUrl, sendNtfyFashionAlerts } from '../src/notify/ntfy.mjs';

test('29CM 상품 중 품절·저할인·타브랜드를 거르고 50% 이상만 남긴다', () => {
  const raw = [
    {
      itemNo: 101,
      itemName: '눕시 다운 자켓',
      frontBrandNameKor: '노스페이스',
      frontBrandNameEng: 'THE NORTH FACE',
      consumerPrice: 300000,
      imageUrl: '/item/101.jpg',
      heartCount: 42,
      reviewCount: 5,
      isSoldOut: false,
      saleInfoV2: { consumerPrice: 300000, totalSellPrice: 120000, totalSaleRate: 60 },
    },
    {
      itemNo: 102,
      itemName: '일반 반팔티',
      frontBrandNameKor: '노스페이스',
      consumerPrice: 50000,
      isSoldOut: false,
      saleInfoV2: { consumerPrice: 50000, totalSellPrice: 35000, totalSaleRate: 30 },
    },
    {
      itemNo: 103,
      itemName: '품절 패딩',
      frontBrandNameKor: '노스페이스',
      consumerPrice: 300000,
      isSoldOut: true,
      saleInfoV2: { consumerPrice: 300000, totalSellPrice: 90000, totalSaleRate: 70 },
    },
  ];
  const res = parse29cmItems(raw, '노스페이스', { minDiscountRate: 50, now: new Date('2026-12-03T03:00:00Z') });
  assert.equal(res.length, 1);
  assert.equal(res[0].id, '29cm:101');
  assert.equal(res[0].discountRate, 60);
  assert.equal(res[0].best, true);
  assert.equal(res[0].category, '의류/패션');
  assert.equal(res[0].image, 'https://img.29cm.co.kr/item/101.jpg');
});

test('뽐뿌 RSS 에서 식품·요금제는 거르고 의류 핫딜만 뽑는다', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
  <rss version="2.0"><channel>
    <item>
      <title>[네이버] 비비고 만두 10팩 (15,900/무료)</title>
      <link>http://www.ppomppu.co.kr/zboard/view.php?id=ppomppu&amp;no=1</link>
      <description>맛있는 만두</description>
      <pubDate>Wed, 02 Dec 2026 16:57:44 GMT</pubDate>
    </item>
    <item>
      <title>[무신사] 노스페이스 플리스 자켓 55% 할인 (69,000원/무료)</title>
      <link>http://www.ppomppu.co.kr/zboard/view.php?id=ppomppu&amp;no=2</link>
      <description>역대가 특가</description>
      <pubDate>Wed, 02 Dec 2026 16:58:44 GMT</pubDate>
    </item>
  </channel></rss>`;

  const res = parsePpomppuRss(xml, { board: 'ppomppu', label: '뽐뿌' }, ['노스페이스']);
  assert.equal(res.length, 1);
  assert.equal(res[0].id, 'ppomppu:ppomppu:2');
  assert.equal(res[0].store, '무신사');
  assert.equal(res[0].discountRate, 55);
  assert.equal(res[0].best, true);
});

test('의류 딜 알림 규칙과 할인율 파싱을 검증한다', () => {
  assert.equal(extractDiscountRate('나이키 자켓 반값 특가'), 50);
  assert.equal(isFashionText('[모빙] 통화 200분 요금제', ['나이키']), false);
  const cfg = { fashionDeals: { minDiscountRate: 50 }, notify: { dealOnBest: true, dealMinRecommend: 10 }, watchKeywords: [] };
  assert.equal(isDealAlertable({ kind: 'fashion', discountRate: 55, best: false }, cfg), true);
  assert.equal(isDealAlertable({ kind: 'fashion', discountRate: 30, best: false }, cfg), false);
});

test('ntfy 알림은 중복 제거·조용한 시간대·UTF-8 제목 인코딩을 처리한다', async () => {
  assert.equal(resolveNtfyUrl('my-deal-topic'), 'https://ntfy.sh/my-deal-topic');
  assert.equal(isQuietNow({ start: 0, end: 8 }, new Date('2026-12-02T17:00:00Z')), true); // KST 02:00
  assert.equal(isQuietNow({ start: 0, end: 8 }, new Date('2026-12-03T03:00:00Z')), false); // KST 12:00

  const current = [
    { id: '29cm:1', kind: 'fashion', store: '29CM', name: '[노스페이스] 자켓', price: '100,000원', originalPrice: 250000, discountRate: 60, url: 'https://product.29cm.co.kr/catalog/1', alert: true },
    { id: '29cm:2', kind: 'fashion', store: '29CM', name: '[아디다스] 후드', price: '50,000원', originalPrice: 100000, discountRate: 50, url: 'https://product.29cm.co.kr/catalog/2', alert: true },
  ];
  const fresh = pickNewFashionAlerts(current, [{ id: '29cm:2' }]);
  assert.deepEqual(fresh.map((d) => d.id), ['29cm:1']);

  const calls = [];
  const res = await sendNtfyFashionAlerts(fresh, {
    topicOrUrl: 'test-topic',
    quietHours: { start: 0, end: 8 },
    now: new Date('2026-12-03T03:00:00Z'),
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 200 };
    },
  });
  assert.equal(res.sent, 1);
  assert.equal(calls[0].url, 'https://ntfy.sh/');
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.topic, 'test-topic');
  assert.equal(body.priority, 4);
  assert.equal(body.click, 'https://product.29cm.co.kr/catalog/1');
  assert.equal(body.actions[0].label, '상품 열기');
  assert.equal(body.actions[0].url, 'https://product.29cm.co.kr/catalog/1');
});
