import { kst, matchesAny } from '../lib/util.mjs';

export function isDealAlertable(deal, config) {
  if (deal.arbitrage?.isProfitable) return true;
  if (deal.kind === 'tcg') {
    return Boolean(deal.best) || (Number.isFinite(deal.discountRate) && deal.discountRate >= 20);
  }
  if (deal.kind === 'fashion') {
    const minRate = config.fashionDeals?.minDiscountRate ?? 50;
    return (Number.isFinite(deal.discountRate) && deal.discountRate >= minRate) || Boolean(deal.best);
  }
  const { dealOnBest, dealMinRecommend } = config.notify;
  return (dealOnBest && deal.best)
    || deal.recommend >= dealMinRecommend
    || matchesAny(deal.title, config.watchKeywords);
}

export function isReleaseAlertable(release, config, now) {
  const { date, time } = kst(now);
  if (release.date < date) return false;
  if (release.date === date && release.time && release.time < time) return false;
  return config.notify.releases === 'all' || matchesAny(release.title, config.watchKeywords);
}
