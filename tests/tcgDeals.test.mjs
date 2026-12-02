import assert from 'node:assert/strict';
import test from 'node:test';
import { detectTcgSeries, isTcgText, parseNaverTcgItems, parsePpomppuTcgRss } from '../src/sources/tcgDeals.mjs';
import { isDealAlertable } from '../src/notify/rules.mjs';
import { pickNewFashionAlerts, sendNtfyFashionAlerts } from '../src/notify/ntfy.mjs';

test('TCG 키워드 판별: 포켓몬·원피스·리프트바운드는 잡고 의류 원피스·신용카드는 거른다', () => {
  assert.equal(isTcgText('[아마존] 리프트바운드 부스터 박스 정가 재입고'), true);
  assert.equal(isTcgText('[네이버] 원피스 카드게임 OP-10 부스터 박스'), true);
  assert.equal(isTcgText('[지마켓] 포켓몬 카드 151 부스터박스 39,000원'), true);
  assert.equal(isTcgText('[무신사] 여성 롱원피스 하객룩 50% 할인'), false);
  assert.equal(isTcgText('[국민] 신용카드 할인 이벤트 10%'), false);

  assert.equal(detectTcgSeries('리프트바운드 부스터박스'), '리프트바운드');
  assert.equal(detectTcgSeries('원피스 카드게임 OP-11'), '원피스 TCG');
  assert.equal(detectTcgSeries('포켓몬카드 테라스탈'), '포켓몬 TCG');
});

test('뽐뿌 RSS에서 TCG 글만 뽑아 TCG 카드 카테고리로 분류한다', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
  <rss version="2.0"><channel>
    <item>
      <title>[아마존] Riftbound 리프트바운드 부스터 박스 ($119/직배)</title>
      <link>http://www.ppomppu.co.kr/zboard/view.php?id=ppomppu4&amp;no=101</link>
      <description>정가 재입고</description>
      <pubDate>Wed, 02 Dec 2026 16:58:44 GMT</pubDate>
    </item>
    <item>
      <title>[지마켓] 쉬폰 롱원피스 19,900원</title>
      <link>http://www.ppomppu.co.kr/zboard/view.php?id=ppomppu4&amp;no=102</link>
      <description>의류</description>
      <pubDate>Wed, 02 Dec 2026 16:59:44 GMT</pubDate>
    </item>
  </channel></rss>`;

  const res = parsePpomppuTcgRss(xml, { board: 'ppomppu4', label: '해외뽐뿌' });
  assert.equal(res.length, 1);
  assert.equal(res[0].kind, 'tcg');
  assert.equal(res[0].category, 'TCG 카드');
  assert.equal(res[0].brand, '리프트바운드');
  assert.equal(res[0].best, true);
});

test('네이버 쇼핑 TCG 박스 감시: 슬리브·낱팩·고가 프리미엄은 거르고 정가 이하 박스만 잡는다', () => {
  const raw = [
    { productId: '1', title: '<b>포켓몬 카드</b> 스칼렛 바이올렛 부스터 <b>박스</b> 1통', lprice: '39500', mallName: '포켓몬스토어', link: 'https://smartstore.naver.com/1', image: 'https://img.example/1.jpg' },
    { productId: '2', title: '<b>포켓몬 카드</b> 낱팩 1팩 단품', lprice: '1500', mallName: '카드샵', link: 'https://smartstore.naver.com/2' },
    { productId: '3', title: '<b>포켓몬 카드</b> 부스터 박스 탑로더 슬리브 세트', lprice: '35000', mallName: '용품샵', link: 'https://smartstore.naver.com/3' },
    { productId: '4', title: '<b>포켓몬 카드</b> 151 부스터 박스', lprice: '89000', mallName: '리셀샵', link: 'https://smartstore.naver.com/4' },
  ];
  const target = { series: '포켓몬 TCG', mustInclude: ['포켓몬', '박스'], minPrice: 25000, maxPrice: 45000, retailPrice: 45000 };
  const hits = parseNaverTcgItems(raw, target);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, 'tcg:naver:1');
  assert.equal(hits[0].discountRate, 12);
  assert.equal(isDealAlertable(hits[0], { notify: {} }), true);
});

test('TCG 알림도 NTFY 푸시 대상으로 포함돼 black_joker 태그로 전송된다', async () => {
  const deal = {
    id: 'tcg:naver:1', kind: 'tcg', store: '포켓몬스토어', name: '[포켓몬 TCG] 151 부스터 박스',
    price: '39,500원', discountRate: 12, url: 'https://smartstore.naver.com/1', best: true, alert: true,
  };
  const fresh = pickNewFashionAlerts([deal], []);
  assert.equal(fresh.length, 1);

  const calls = [];
  await sendNtfyFashionAlerts(fresh, {
    topicOrUrl: 'test-topic',
    now: new Date('2026-12-03T03:00:00Z'),
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 200 };
    },
  });
  assert.equal(calls.length, 1);
  const body = JSON.parse(calls[0].init.body);
  assert.deepEqual(body.tags, ['black_joker', 'fire']);
  assert.equal(body.actions[0].label, '상품 열기');
});
