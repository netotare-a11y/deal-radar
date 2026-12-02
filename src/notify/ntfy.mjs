import { kst } from '../lib/util.mjs';

/** 현재 KST 시각이 조용한 시간대(quietHours)인지 확인한다. */
export function isQuietNow(quietHours, now = new Date()) {
  if (!quietHours) return false;
  const hour = Number(kst(now).time.slice(0, 2));
  const { start, end } = quietHours;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
  return start < end ? (hour >= start && hour < end) : (hour >= start || hour < end);
}

/** ntfy 토픽 문자열을 전체 URL 로 정규화한다. */
export function resolveNtfyUrl(topicOrUrl) {
  const raw = String(topicOrUrl ?? '').replace(/^﻿/, '').trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;
  return `https://ntfy.sh/${encodeURIComponent(raw)}`;
}

/** 직전 피드에 없던 새 파격 세일·차익·TCG 알림 대상만 고른다. (순수익 높은 순 → 할인율 높은 순) */
export function pickNewFashionAlerts(deals, previousDeals = []) {
  const seen = new Set((previousDeals ?? []).map((d) => d.id));
  return (deals ?? [])
    .filter((d) => (d.kind === 'fashion' || d.kind === 'tcg') && d.alert && !seen.has(d.id))
    .sort((a, b) => (b.arbitrage?.expectedProfit ?? -Infinity) - (a.arbitrage?.expectedProfit ?? -Infinity)
      || (b.discountRate ?? 0) - (a.discountRate ?? 0));
}

function formatDealMessage(deal) {
  const arb = deal.arbitrage;
  const tag = deal.reverse ? '역추적 줍줍' : deal.store;
  if (arb?.isProfitable) {
    const profitText = `+${arb.expectedProfit.toLocaleString('ko-KR')}원 (+${arb.marginPct}%)`;
    const extraText = arb.extraDiscountPct > 0 ? ` → 체감 ${arb.effectiveBuyPrice.toLocaleString('ko-KR')}원 (-${arb.extraDiscountPct}%)` : '';
    const codeText = arb.matchedCode ? ` [품번 ${arb.matchedCode}]` : '';
    return {
      title: `[딜레이더 순수익 ${profitText}] ${tag}`,
      body: `${deal.name}${codeText}\n매입가: ${arb.listedPrice.toLocaleString('ko-KR')}원${extraText}\n크림 시세: ${arb.kreamPrice.toLocaleString('ko-KR')}원 → 예상 순수익 ${profitText}\n구매: ${deal.url}\n크림: ${arb.kreamUrl}`,
      priority: 'high',
      tags: 'moneybag,fire',
      click: deal.url,
    };
  }
  if (deal.kind === 'tcg') {
    const rate = deal.discountRate ? ` -${deal.discountRate}%` : '';
    return {
      title: `[딜레이더 TCG] ${deal.store}${rate}`,
      body: `${deal.name}\n가격: ${deal.price || '상세 확인'}\n${deal.url}`,
      priority: deal.best ? 'high' : 'default',
      tags: 'black_joker,fire',
      click: deal.url,
    };
  }
  const rate = deal.discountRate ? `${deal.discountRate}% 할인` : '파격 세일';
  const orig = deal.originalPrice ? ` (정가 ${deal.originalPrice.toLocaleString('ko-KR')}원)` : '';
  return {
    title: `[딜레이더] ${deal.store} ${rate}`,
    body: `${deal.name}\n가격: ${deal.price || '상세 확인'}${orig}\n${deal.url}`,
    priority: (deal.discountRate ?? 0) >= 60 ? 'high' : 'default',
    tags: (deal.discountRate ?? 0) >= 60 ? 'fire,shopping_bags' : 'shopping_bags',
    click: deal.url,
  };
}

/** ntfy.sh 로 파격 의류 세일·차익 푸시 알림을 보낸다. */
export async function sendNtfyFashionAlerts(alerts, { topicOrUrl, quietHours, maxIndividual = 3, ignoreQuiet = false, now = new Date(), fetchImpl = fetch } = {}) {
  const endpoint = resolveNtfyUrl(topicOrUrl);
  if (!endpoint || !alerts?.length) return { sent: 0, skipped: !endpoint ? 'no-topic' : 'no-alerts' };
  if (!ignoreQuiet && isQuietNow(quietHours, now)) return { sent: 0, skipped: 'quiet-hours' };

  const encodeHeader = (text) => `=?UTF-8?B?${Buffer.from(String(text), 'utf8').toString('base64')}?=`;

  const post = async ({ title, body, priority = 'default', tags = 'shopping_bags', click = '' }) => {
    const headers = {
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Title': encodeHeader(title),
      'X-Priority': priority,
      'X-Tags': tags,
    };
    if (click) headers['X-Click'] = click;
    const res = await fetchImpl(endpoint, { method: 'POST', headers, body, signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`ntfy ${res.status}`);
  };

  if (alerts.length <= maxIndividual) {
    let sent = 0;
    for (const deal of alerts) {
      await post(formatDealMessage(deal));
      sent += 1;
    }
    return { sent };
  }

  const top = alerts.slice(0, 6);
  const lines = top.map((d) => {
    const p = d.arbitrage?.isProfitable ? ` 순수익 +${d.arbitrage.expectedProfit.toLocaleString('ko-KR')}원` : '';
    const r = d.discountRate ? ` -${d.discountRate}%` : '';
    return `• [${d.reverse ? '역추적 ' : ''}${d.store}${r}${p}] ${d.name} (${d.price || '확인'})`;
  });
  if (alerts.length > top.length) lines.push(`외 ${alerts.length - top.length}건 더 있음`);
  await post({
    title: `[딜레이더] 의류 파격·차익 세일 ${alerts.length}건`,
    body: lines.join('\n'),
    priority: 'high',
    tags: 'moneybag,fire',
    click: top[0]?.url ?? '',
  });
  return { sent: 1, bundled: alerts.length };
}
