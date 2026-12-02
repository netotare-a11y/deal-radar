import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { matchesAny } from './lib/util.mjs';
import { isDealAlertable, isReleaseAlertable } from './notify/rules.mjs';
import { pickNewFashionAlerts, sendNtfyFashionAlerts } from './notify/ntfy.mjs';
import { collectRuliweb } from './sources/ruliweb.mjs';
import { collectFashionDeals } from './sources/fashionDeals.mjs';
import { collectTcgDeals, isTcgText } from './sources/tcgDeals.mjs';
import { attachArbitrage, collectReverseSourcing } from './arbitrage.mjs';
import { collectSibna } from './sources/sibna.mjs';
import { collectSibnaKream } from './sources/sibnaKream.mjs';
import { attachNaverRestock } from './sources/naverRestock.mjs';
import { collectSibnaNews, pickNews } from './sources/sibnaNews.mjs';
import { collectShopRestock, kreamVerdict, shopAlerts } from './sources/shopRestock.mjs';
import { collabInfo } from './collabs.mjs';
import { kreamAlerts, loadTrends } from './trends.mjs';
import {
  attachRestock, attachStoreLinks, hotProducts, recommendBudget, recommendCollabs, recommendProducts, recommendReleases,
} from './sourcing.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist');

function resolveSiteUrl() {
  if (process.env.SITE_URL) return process.env.SITE_URL;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) return '';
  const [owner, name] = repo.split('/');
  return `https://${owner}.github.io/${name}/`;
}

/** 소스가 일시 실패해도 화면이 비지 않도록 직전 배포본을 받아둔다. */
async function loadPreviousFeed(siteUrl) {
  if (!siteUrl) return null;
  try {
    const res = await fetch(new URL('data/feed.json', siteUrl), { signal: AbortSignal.timeout(15000) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

async function runSource(id, name, task) {
  try {
    return { status: { id, name, ok: true }, data: await task() };
  } catch (error) {
    console.error(`[${id}] ${error.message}`);
    return { status: { id, name, ok: false, error: error.message }, data: null };
  }
}

function buildSite(feed) {
  rmSync(DIST, { recursive: true, force: true });
  cpSync(join(ROOT, 'site'), DIST, { recursive: true });
  mkdirSync(join(DIST, 'data'), { recursive: true });
  writeFileSync(join(DIST, 'data', 'feed.json'), JSON.stringify(feed));
}

async function main() {
  const config = JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8'));
  const siteUrl = resolveSiteUrl();
  const now = new Date();

  // 윈도우 PowerShell로 넣은 비밀값은 앞에 BOM(﻿)이 붙어 있을 수 있어 떼어 낸다.
  const envKey = (name) => (process.env[name] ?? '').replace(/^﻿/, '').trim();
  const naverCreds = envKey('NAVER_SEARCH_ID') && envKey('NAVER_SEARCH_SECRET')
    ? { id: envKey('NAVER_SEARCH_ID'), secret: envKey('NAVER_SEARCH_SECRET') } : null;

  const previous = await loadPreviousFeed(siteUrl);
  const [ruliweb, fashion, tcg, sibna, sibnaKream, sibnaNews, shop] = await Promise.all([
    runSource('ruliweb', '루리웹 핫딜', () => collectRuliweb(now)),
    runSource('fashionDeals', '의류 파격 세일', () => collectFashionDeals(config, now)),
    runSource('tcgDeals', 'TCG 카드(포켓몬·원피스·리프트바운드)', () => collectTcgDeals(config, { naverCreds, now })),
    runSource('sibna', 'today 발매정보', () => collectSibna(config, now)),
    runSource('sibnaKream', 'today 크림 랭킹', () => collectSibnaKream(previous?.sibnaKream, now)),
    runSource('sibnaNews', 'today 발매뉴스', () => collectSibnaNews(previous?.sibnaNews, now)),
    runSource('shopRestock', '공홈 재입고', () => collectShopRestock(config.shopRestock?.stores ?? [], previous?.shopRestock, now)),
  ]);

  if (!sibna.data && !ruliweb.data && !fashion.data && !tcg.data && !previous) {
    throw new Error('모든 소스 수집에 실패했고 직전 데이터도 없습니다.');
  }

  const watched = (item) => matchesAny(item.title, config.watchKeywords);
  const releases = sibna.data?.releases ?? previous?.releases ?? [];
  const rawRuliwebDeals = ruliweb.data ?? previous?.deals?.filter((item) => !item.kind) ?? [];
  const ruliwebDeals = rawRuliwebDeals.map((item) => (
    isTcgText(item.title) ? { ...item, kind: 'tcg', category: 'TCG 카드' } : item
  ));
  const rawFashionDeals = fashion.data?.deals ?? previous?.deals?.filter((item) => item.kind === 'fashion' && !item.reverse) ?? [];
  const rawTcgDeals = tcg.data ?? previous?.deals?.filter((item) => item.kind === 'tcg' && !String(item.id).startsWith('ruliweb:')) ?? [];
  if (fashion.data?.errors?.length) fashion.status.error = `일부 실패: ${fashion.data.errors.join(', ')}`;
  // 날짜별 기록을 이어 가려면 실패해도 직전 기록을 유지해야 한다.
  const sibnaKreamData = sibnaKream.data ?? previous?.sibnaKream ?? null;
  const trends = loadTrends(join(ROOT, 'trend'), { sibna: sibnaKreamData, now });
  const releasesOut = releases.map((item) => ({ ...item, watched: watched(item), alert: isReleaseAlertable(item, config, now) }));

  const hot = hotProducts(trends);
  // 품번·브랜드로 크림 시세 매칭 후 체감 매입가 기준 예상 순수익 계산 + 역방향 소싱 레이더
  const reverse = await runSource('reverseSourcing', '역방향 소싱(크림→29CM)', () => collectReverseSourcing(hot, config, now));
  const reverseDeals = reverse.data ?? previous?.deals?.filter((item) => item.reverse) ?? [];
  const fashionWithArb = attachArbitrage([...rawTcgDeals, ...rawFashionDeals], hot, config.arbitrage);
  const seenReverseUrl = new Set(reverseDeals.map((d) => d.url));
  const deals = [...reverseDeals, ...fashionWithArb.filter((d) => !seenReverseUrl.has(d.url)), ...ruliwebDeals];
  const sourcing = {
    releases: recommendReleases(releasesOut, hot, now),
    products: attachRestock(recommendProducts(hot, now), releasesOut),
    budget: attachRestock(recommendBudget(hot, config.sourcing), releasesOut),
    collabs: recommendCollabs(hot, releasesOut),
  };
  // sibna 발매뉴스에서 꼭 살 만한 것. 기사는 3시간마다 받고, 고르기는 매번 최신 크림 흐름으로 다시 한다.
  const sibnaNewsData = sibnaNews.data ?? previous?.sibnaNews ?? null;
  sourcing.news = sibnaNewsData
    ? pickNews(sibnaNewsData.items, { hot, releases: releasesOut, watchKeywords: config.watchKeywords, url: sibnaNewsData.url })
    : [];
  sourcing.newsDate = sibnaNewsData?.date ?? null;
  sourcing.newsUrl = sibnaNewsData?.url ?? null;
  // 협업 상품이면 협업 상대 소개와 지금 시장 근거를 붙인다.
  for (const list of [sourcing.news, sourcing.releases, sourcing.products, sourcing.budget]) {
    for (const item of list) item.collab = collabInfo(item.name, hot);
  }
  const storeLinks = await attachStoreLinks(
    [...sourcing.releases, ...sourcing.news.filter((pick) => pick.postUrl)],
    { ...previous?.storeLinks },
  );

  // 이미 발매된 추천 상품의 재입고 소식(네이버 블로그·카페). 키가 없으면 건너뛴다.
  const restockTargets = [...new Map([...sourcing.products, ...sourcing.budget].map((item) => [item.id, item])).values()];
  const naver = naverCreds
    ? await runSource('naverRestock', '네이버 재입고 소식', () => attachNaverRestock(restockTargets, { ...previous?.restockNews }, naverCreds, { now }))
    : { status: { id: 'naverRestock', name: '네이버 재입고 소식', ok: false, error: '키 없음' }, data: null };
  // 실패하면 직전 결과라도 붙인다.
  const restockNews = naver.data ?? previous?.restockNews ?? {};
  if (!naver.data) for (const item of restockTargets) item.naverRestock = restockNews[item.id]?.posts ?? [];
  for (const items of [sourcing.products, sourcing.budget]) {
    for (const item of items) item.naverRestock = restockTargets.find((t) => t.id === item.id)?.naverRestock ?? [];
  }
  // 공홈 재입고는 매번 최신 크림 인기 목록으로 다시 판단한다. 실패하면 직전 재고·이벤트를 그대로 둔다.
  const shopData = shop.data ?? previous?.shopRestock ?? { stock: {}, events: [] };
  for (const event of shopData.events) event.verdict = kreamVerdict(event, hot, config.shopRestock?.fx);
  if (shop.data?.errors?.length) shop.status.error = `일부 실패: ${shop.data.errors.join(', ')}`;
  sourcing.shop = shopData.events;
  sourcing.shopStores = shopData.stores ?? [];
  trends.sourcing = sourcing;

  const dealsOut = [
    ...deals.map((item) => ({ ...item, watched: watched(item), alert: isDealAlertable(item, config) })),
    ...kreamAlerts(trends.kream, config.kreamAlerts),
    ...shopAlerts(shopData.events, now),
  ];

  // 새 의류 파격 세일이 있으면 ntfy 로 푸시 알림을 보낸다. (NTFY_TOPIC 이 없으면 건너뜀)
  const ntfyTopic = envKey('NTFY_TOPIC');
  if (ntfyTopic) {
    try {
      const newFashionAlerts = pickNewFashionAlerts(dealsOut, previous?.deals ?? []);
      const res = await sendNtfyFashionAlerts(newFashionAlerts, {
        topicOrUrl: ntfyTopic,
        quietHours: config.notify.quietHours,
        maxIndividual: config.notify.maxIndividualAlerts,
        ignoreQuiet: envKey('NTFY_IGNORE_QUIET') === '1',
        now,
      });
      console.log(`[ntfy] 새 의류 파격 세일 ${newFashionAlerts.length}건 · 전송 ${res.sent}건${res.skipped ? ` (${res.skipped})` : ''}`);
    } catch (error) {
      console.error(`[ntfy] 전송 실패: ${error.message}`);
    }
  }

  buildSite({
    siteName: config.siteName,
    generatedAt: now.toISOString(),
    repo: process.env.GITHUB_REPOSITORY ?? '',
    sources: [ruliweb.status, fashion.status, tcg.status, reverse.status, sibna.status, sibnaKream.status, sibnaNews.status, shop.status, ...(naverCreds ? [naver.status] : [])],
    // alert 는 안드로이드 앱이 알림을 띄울지 판단하는 값이다.
    releases: releasesOut,
    // KREAM 소싱 알림은 앱이 이미 읽는 deals 에 실어 보내고, 사이트 핫딜 목록에서는 뺀다.
    deals: dealsOut,
    news: sibna.data?.news ?? previous?.news ?? [],
    trends,
    // 다음 실행이 날짜별 기록을 이어 가도록 원본을 남긴다.
    sibnaKream: sibnaKreamData,
    sibnaNews: sibnaNewsData,
    // 발매 글에서 읽은 발매처 링크. 다음 실행 때 같은 글을 다시 요청하지 않게 남긴다.
    storeLinks,
    restockNews,
    // 공홈별 직전 재고. 다음 실행이 재입고를 찾으려면 꼭 남겨야 한다.
    shopRestock: { stock: shopData.stock, events: shopData.events, stores: shopData.stores ?? [] },
    shortcuts: config.shortcuts,
    alertPolicy: {
      quietStartHour: config.notify.quietHours.start,
      quietEndHour: config.notify.quietHours.end,
      morningDigest: config.notify.morningDigest,
      maxIndividualAlerts: config.notify.maxIndividualAlerts,
    },
  });

  console.log(`발매 ${releases.length} · 핫딜 ${deals.length}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
