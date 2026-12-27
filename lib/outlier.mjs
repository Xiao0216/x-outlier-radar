#!/usr/bin/env node
/**
 * Low-Follower Viral & Profile Spike Outlier Engine (Zero-login FxTwitter v2)
 *
 * First Principles:
 * 1. Low-follower viral: <= 3,000 followers & >= 30,000 views (>= 300,000 super viral);
 *    soft tier: <= 10,000 followers & >= 30,000 views & views/followers >= 10x.
 * 2. Profile baseline spike: post views / author median baseline views >= 10x & views >= 10,000
 *    (high priority when views >= 30,000 or >= 30x).
 *
 * Original-post filter:
 * Automatically excludes replies, `RT @` retweets, AND cross-author retweets returned
 * by FxTwitter v2 without an `RT @` prefix (where status.author.screenName !== expectedHandle).
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  fetchProfileArticlesV2,
  fetchProfileMediaV2,
  fetchProfileStatusesV2,
  fetchProfileV2,
  fetchStatusV2,
  parseXUrl,
} from './fxtwitter.mjs';

export const OUTLIER_DEFAULTS = {
  maxFollowers: 3000,
  minViews: 30000,
  superViews: 300000,
  softMaxFollowers: 10000,
  minFollowerMultiple: 10,
  minSpikeMultiple: 10,
  minSpikeViews: 10000,
  superSpikeMultiple: 30,
};

const RESERVED_X_PATHS = new Set([
  'i',
  'home',
  'explore',
  'search',
  'notifications',
  'messages',
  'settings',
  'compose',
  'intent',
  'hashtag',
  'login',
  'signup',
  'tos',
  'privacy',
  'share',
  'status',
  'statuses',
  'article',
]);

export function safeUrl(value) {
  if (!value || typeof value !== 'string') return '';
  try {
    const url = new URL(value);
    if (/^https?:$/.test(url.protocol) && !url.username && !url.password) return url.href;
  } catch {}
  return '';
}

export function iso(value) {
  if (!value || value === '0') return null;
  const date = new Date(
    /^\d{9,10}$/.test(String(value)) ? Number(value) * 1000 : /^\d{13}$/.test(String(value)) ? Number(value) : value,
  );
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export function clean(value) {
  return String(value ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#x[\da-f]+|#\d+);/gi, (_, entity) => {
      const lower = entity.toLowerCase();
      const map = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
      if (map[lower]) return map[lower];
      const n = Number(entity.slice(1).replace(/^x/i, '0x'));
      return n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    })
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function toNonNegNum(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function sanitizeOutlierConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const num = (key, min, max) => {
    const v = Number(src[key]);
    if (!Number.isFinite(v) || v < min) return OUTLIER_DEFAULTS[key];
    return Math.min(max, Math.round(v));
  };
  return {
    maxFollowers: num('maxFollowers', 100, 500000),
    minViews: num('minViews', 1000, 100000000),
    superViews: num('superViews', 10000, 500000000),
    softMaxFollowers: num('softMaxFollowers', 500, 1000000),
    minFollowerMultiple: num('minFollowerMultiple', 2, 1000),
    minSpikeMultiple: num('minSpikeMultiple', 2, 500),
    minSpikeViews: num('minSpikeViews', 1000, 100000000),
    superSpikeMultiple: num('superSpikeMultiple', 5, 1000),
  };
}

export function formatZhCount(n) {
  const num = toNonNegNum(n);
  if (num <= 0) return '0';
  if (num >= 100000000) return (num / 100000000).toFixed(1).replace(/\.0$/, '') + '亿';
  if (num >= 10000) return (num / 10000).toFixed(1).replace(/\.0$/, '') + '万';
  return Math.round(num).toLocaleString('en-US');
}

function formatCompactFollowers(n) {
  const num = toNonNegNum(n);
  if (num <= 0) return '0';
  if (num >= 10000) return (num / 10000).toFixed(1).replace(/\.0$/, '') + '万';
  if (num >= 1000) return (num / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
  return String(Math.round(num));
}

function formatMultipleLabel(m) {
  const num = toNonNegNum(m);
  if (num <= 0) return '0';
  if (num >= 20) return String(Math.round(num));
  return num.toFixed(1).replace(/\.0$/, '');
}

export function formatOutlierMetricLabel(outlier) {
  if (!outlier || !outlier.hit) return '';
  if (outlier.kind === 'profile-spike') {
    const baseStr = formatZhCount(outlier.baselineViews);
    const viewsStr = formatZhCount(outlier.views);
    return `平时${baseStr}→${viewsStr}播 · ${formatMultipleLabel(outlier.spikeMultiple)}x`;
  }
  const parts = [];
  if (outlier.followers > 0) parts.push(`${formatCompactFollowers(outlier.followers)}粉`);
  if (outlier.views > 0) parts.push(`${formatZhCount(outlier.views)}播`);
  if (outlier.followerMultiple > 0) parts.push(`${formatMultipleLabel(outlier.followerMultiple)}x`);
  else if (outlier.spikeMultiple > 0) parts.push(`${formatMultipleLabel(outlier.spikeMultiple)}x`);
  return parts.join(' · ');
}

export function buildOutlierPlainMessage(outlier, saved = false) {
  const suffix = saved ? '，已收进选题池' : '';
  if (!outlier || typeof outlier !== 'object') {
    return saved ? '已收进选题池（暂未拿到公开曝光数据）' : '暂未拿到公开曝光数据';
  }

  const followersStr = outlier.followers > 0 ? `${formatZhCount(outlier.followers)}粉` : '粉丝未知';
  const viewsStr = `${formatZhCount(outlier.views)}播`;
  const baseStr = `${formatZhCount(outlier.baselineViews)}播`;
  const fMult = outlier.followerMultiple > 0 ? `${formatMultipleLabel(outlier.followerMultiple)}x` : '';
  const sMult = outlier.spikeMultiple > 0 ? `${formatMultipleLabel(outlier.spikeMultiple)}x` : '';

  if (outlier.hit) {
    if (outlier.kind === 'both') {
      const fPart = fMult ? `（${fMult}）` : '';
      const sPart = outlier.baselineViews > 0 && sMult ? `，平时仅 ${baseStr}（${sMult} 起爆）` : '';
      return `🔥 命中低粉爆赞！${followersStr} → ${viewsStr}${fPart}${sPart}${suffix}`;
    }
    if (outlier.kind === 'low-follower-viral') {
      const fPart = fMult ? `（${fMult}）` : '';
      return `🔥 命中低粉爆赞！${followersStr} → ${viewsStr}${fPart}${suffix}`;
    }
    if (outlier.kind === 'profile-spike') {
      const sPart = sMult ? `（${sMult}）` : '';
      return `🚀 命中主页异常起爆！平时 ${baseStr} → 这条 ${viewsStr}${sPart}${suffix}`;
    }
    const line = String(outlier.summaryLine || '').trim();
    return line ? `${line}${suffix}` : `🔥 命中低粉爆赞！${viewsStr}${suffix}`;
  }

  const parts = [];
  if (outlier.followers > 0) parts.push(followersStr);
  if (outlier.views > 0) parts.push(`曝光 ${viewsStr}`);
  if (outlier.baselineViews > 0) parts.push(`平时 ${baseStr}`);
  const statText = parts.length ? `（${parts.join(' · ')}）` : '';
  return saved ? `未达低粉爆赞线${statText}，已按普通选题收进候选池` : `未达低粉爆赞线${statText}`;
}

export function parseHandleOrUrl(handleOrUrl) {
  const raw = String(handleOrUrl || '').trim();
  if (!raw) return '';

  const direct = raw.replace(/^@+/, '');
  if (/^[A-Za-z0-9_]{1,30}$/.test(direct)) {
    return RESERVED_X_PATHS.has(direct.toLowerCase()) ? '' : direct;
  }

  const parsedStatus = parseXUrl(raw);
  if (parsedStatus?.handle && !RESERVED_X_PATHS.has(parsedStatus.handle.toLowerCase())) {
    return parsedStatus.handle;
  }

  try {
    const withProto = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    const u = new URL(withProto);
    const host = u.hostname.toLowerCase();
    if (/^(?:www\.|mobile\.)?(?:x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com|fixupx\.com)$/.test(host)) {
      const firstSeg = u.pathname.split('/').filter(Boolean)[0] || '';
      const cleaned = firstSeg.replace(/^@+/, '');
      if (/^[A-Za-z0-9_]{1,30}$/.test(cleaned) && !RESERVED_X_PATHS.has(cleaned.toLowerCase())) {
        return cleaned;
      }
    }
  } catch {
    // Ignore invalid URL
  }

  return '';
}

export function isOriginalStatus(status, expectedHandle = '') {
  if (!status || typeof status !== 'object') return false;
  if (status.replyingTo || status.replying_to) return false;
  const rawText = String(status.text || status.rawText || '').trim();
  if (!status.isArticle && /^RT\s+@/i.test(rawText)) return false;
  const expected = String(expectedHandle || '').trim().replace(/^@+/, '').toLowerCase();
  if (expected) {
    const authorHandle = String(status.author?.screenName || status.author?.screen_name || '')
      .trim()
      .replace(/^@+/, '')
      .toLowerCase();
    if (authorHandle && authorHandle !== expected) return false;
  }
  return true;
}

/**
 * Compute robust median baseline views for an author's original posts.
 * Excludes replies, `RT @` retweets, cross-author retweets (where author !== expectedHandle),
 * 0-view items, and excludeId itself.
 */
export function computeBaselineViews(statuses, excludeId = '', expectedHandle = '') {
  const exclude = String(excludeId || '').trim();
  const viewsList = [];

  for (const s of Array.isArray(statuses) ? statuses : []) {
    if (!isOriginalStatus(s, expectedHandle)) continue;
    if (exclude && String(s.id || '') === exclude) continue;
    const views = toNonNegNum(s.views);
    if (views <= 0) continue;
    viewsList.push(views);
  }

  const sampleCount = viewsList.length;
  if (sampleCount === 0) {
    return { baselineViews: 0, avgViews: 0, sampleCount: 0 };
  }

  viewsList.sort((a, b) => a - b);
  const mid = Math.floor(sampleCount / 2);
  const baselineViews =
    sampleCount % 2 === 1
      ? Math.round(viewsList[mid])
      : Math.round((viewsList[mid - 1] + viewsList[mid]) / 2);
  const avgViews = Math.round(viewsList.reduce((acc, v) => acc + v, 0) / sampleCount);

  return { baselineViews, avgViews, sampleCount };
}

/**
 * Evaluate whether a post qualifies as a Low-Follower Viral hit or Profile Spike hit.
 */
export function evaluateOutlier({
  followers = 0,
  views = 0,
  likes = 0,
  bookmarks = 0,
  baselineViews = 0,
  config = {},
} = {}) {
  const cfg = { ...OUTLIER_DEFAULTS, ...(config || {}) };
  const f = toNonNegNum(followers);
  const v = toNonNegNum(views);
  const l = toNonNegNum(likes);
  const b = toNonNegNum(bookmarks);
  const base = toNonNegNum(baselineViews);

  const followerMultiple = f > 0 ? Number((v / f).toFixed(1)) : 0;
  const spikeMultiple = base > 0 ? Number((v / base).toFixed(1)) : 0;

  const lowFollowerHit = f > 0 && f <= cfg.maxFollowers && v >= cfg.minViews;
  const softLowFollowerHit =
    f > 0 && f <= cfg.softMaxFollowers && v >= cfg.minViews && followerMultiple >= cfg.minFollowerMultiple;
  const profileSpikeHit = base > 0 && v >= cfg.minSpikeViews && spikeMultiple >= cfg.minSpikeMultiple;

  const anyLowFollower = lowFollowerHit || softLowFollowerHit;
  const hit = anyLowFollower || profileSpikeHit;

  const kind =
    anyLowFollower && profileSpikeHit
      ? 'both'
      : anyLowFollower
        ? 'low-follower-viral'
        : profileSpikeHit
          ? 'profile-spike'
          : 'none';

  let tier = null;
  if (hit) {
    const isSuperLowFollower = f > 0 && f <= cfg.maxFollowers && v >= cfg.superViews;
    const isSuperSpike = profileSpikeHit && v >= 100000 && spikeMultiple >= cfg.superSpikeMultiple;
    if (isSuperLowFollower || (lowFollowerHit && profileSpikeHit) || isSuperSpike) {
      tier = 'S';
    } else if (lowFollowerHit || (profileSpikeHit && (v >= cfg.minViews || spikeMultiple >= 20))) {
      tier = 'A';
    } else if (softLowFollowerHit || profileSpikeHit) {
      tier = 'B';
    }
  }

  let outlierScore = 0;
  if (hit) {
    const tierBase = tier === 'S' ? 86 : tier === 'A' ? 70 : 52;
    const [minScore, maxScore] = tier === 'S' ? [88, 100] : tier === 'A' ? [70, 87] : [50, 69];
    const multBonus = Math.min(7, Math.log10(1 + followerMultiple) * 3);
    const spikeBonus = Math.min(7, Math.log10(1 + spikeMultiple) * 3);
    const viewsBonus = Math.min(5, Math.log10(1 + v / 10000) * 3);
    const bothBonus = kind === 'both' ? 4 : 0;
    const bookmarkBonus = b > 0 && l > 0 && b / l >= 0.8 ? 2 : 0;
    const raw = Math.round(
      tierBase + multBonus * 0.55 + spikeBonus * 0.55 + viewsBonus * 0.5 + bothBonus + bookmarkBonus,
    );
    outlierScore = Math.max(minScore, Math.min(maxScore, raw));
  } else if (v > 0) {
    const proximity = Math.max(
      f > 0 && f <= cfg.softMaxFollowers ? (v / cfg.minViews) * 20 : 0,
      base > 0 ? (spikeMultiple / cfg.minSpikeMultiple) * 25 : 0,
    );
    outlierScore = Math.max(0, Math.min(35, Math.round(proximity)));
  }

  let badge = '';
  if (tier === 'S') {
    badge = kind === 'both' ? '🔥 S级双料爆款' : kind === 'profile-spike' ? '🚀 S级超级起爆' : '🔥 S级低粉超级爆款';
  } else if (tier === 'A') {
    badge = kind === 'both' ? '🔥 A级低粉起爆' : kind === 'profile-spike' ? '🚀 A级主页起爆' : '🔥 A级低粉爆赞';
  } else if (tier === 'B') {
    badge = kind === 'both' ? '⚡ B级小号起爆' : kind === 'profile-spike' ? '⚡ 主页起爆' : '⚡ 小号高倍爆赞';
  }

  const summaryParts = [];
  if (f > 0 && v > 0) {
    if (anyLowFollower) {
      summaryParts.push(`${formatZhCount(f)}粉 爆 ${formatZhCount(v)}播（${formatMultipleLabel(followerMultiple)}x）`);
    } else if (profileSpikeHit) {
      summaryParts.push(`${formatZhCount(f)}粉 · ${formatZhCount(v)}播`);
    } else {
      summaryParts.push(`${formatZhCount(f)}粉 · ${formatZhCount(v)}播（${formatMultipleLabel(followerMultiple)}x）`);
    }
  } else if (v > 0) {
    summaryParts.push(`${formatZhCount(v)}播`);
  }
  if (base > 0 && v > 0) {
    if (profileSpikeHit) {
      summaryParts.push(`平时仅 ${formatZhCount(base)}播（${formatMultipleLabel(spikeMultiple)}x 起爆）`);
    } else {
      summaryParts.push(`平时约 ${formatZhCount(base)}播（${formatMultipleLabel(spikeMultiple)}x）`);
    }
  }

  const prefix = hit ? (kind === 'profile-spike' ? '🚀 ' : '🔥 ') : '';
  const summaryLine = summaryParts.length ? `${prefix}${summaryParts.join('｜')}` : '暂无足够曝光或粉丝数据';

  const reasons = [];
  if (f > 0 && f <= cfg.maxFollowers && v >= cfg.superViews) {
    reasons.push(
      `${formatZhCount(f)}粉小号单帖冲出 ${formatZhCount(v)} 超级曝光（粉丝数的 ${formatMultipleLabel(followerMultiple)} 倍）`,
    );
  } else if (lowFollowerHit) {
    reasons.push(
      `${formatZhCount(f)}粉（≤${formatZhCount(cfg.maxFollowers)}粉）单帖曝光达 ${formatZhCount(v)}（粉丝数的 ${formatMultipleLabel(followerMultiple)} 倍）`,
    );
  } else if (softLowFollowerHit) {
    reasons.push(
      `${formatZhCount(f)}粉小号单帖曝光达 ${formatZhCount(v)}（达到粉丝数 ${formatMultipleLabel(followerMultiple)} 倍）`,
    );
  }
  if (profileSpikeHit) {
    reasons.push(
      `平时发帖中位数仅 ${formatZhCount(base)} 曝光，本帖突然飙升至 ${formatZhCount(v)}（${formatMultipleLabel(spikeMultiple)} 倍起爆）`,
    );
  }
  if (!hit) {
    if (v <= 0) {
      reasons.push('未获取到有效曝光量，暂无法判定是否低粉爆赞');
    } else {
      reasons.push(
        `暂未触发低粉爆赞（≤${formatZhCount(cfg.maxFollowers)}粉且≥${formatZhCount(cfg.minViews)}播）或主页异常起爆（≥${cfg.minSpikeMultiple}倍平时曝光且≥${formatZhCount(cfg.minSpikeViews)}播）`,
      );
    }
  }

  return {
    hit,
    kind,
    tier,
    followers: f,
    views: v,
    likes: l,
    bookmarks: b,
    baselineViews: base,
    followerMultiple,
    spikeMultiple,
    outlierScore,
    badge,
    summaryLine,
    reasons,
  };
}

function extractPostTitle(status, fallbackHandle = '') {
  if (status?.isArticle && status.articleTitle) {
    return clean(status.articleTitle).slice(0, 200);
  }
  const raw = String(status?.text || '').trim();
  const lines = raw
    .split(/\r?\n+/)
    .map((line) => clean(line.replace(/https?:\/\/t\.co\/\S+/gi, '')))
    .filter(Boolean);
  const first = lines[0] || clean(raw.replace(/https?:\/\/t\.co\/\S+/gi, '')) || clean(raw);
  if (!first) return fallbackHandle ? `@${fallbackHandle} 的帖子` : 'X 帖子';
  return first.length > 140 ? first.slice(0, 139) + '…' : first;
}

function mergePostCandidate(existing, next) {
  if (!existing) return next;
  const existingRich =
    (existing.isArticle ? 2 : 0) + (existing.articleTitle ? 1 : 0) + (existing.articleText?.length || 0) / 10000;
  const nextRich = (next.isArticle ? 2 : 0) + (next.articleTitle ? 1 : 0) + (next.articleText?.length || 0) / 10000;
  const primary = nextRich > existingRich ? next : existing;
  const secondary = primary === next ? existing : next;
  return {
    ...secondary,
    ...primary,
    views: Math.max(toNonNegNum(existing.views), toNonNegNum(next.views)),
    likes: Math.max(toNonNegNum(existing.likes), toNonNegNum(next.likes)),
    bookmarks: Math.max(toNonNegNum(existing.bookmarks), toNonNegNum(next.bookmarks)),
    replies: Math.max(toNonNegNum(existing.replies), toNonNegNum(next.replies)),
    reposts: Math.max(toNonNegNum(existing.reposts), toNonNegNum(next.reposts)),
    author: {
      ...(secondary.author || {}),
      ...(primary.author || {}),
      followers: Math.max(toNonNegNum(existing.author?.followers), toNonNegNum(next.author?.followers)),
    },
  };
}

export function formatFriendlyFxError(rawError, handle = '') {
  const err = String(rawError || '').trim();
  const who = handle ? `@${String(handle).replace(/^@+/, '')}` : '该博主';
  if (/404|user not found|not[_\s-]*found/i.test(err)) {
    return `FxTwitter 公开接口暂未返回 ${who} 的主页（常见原因：上游接口短暂波动、账号近期改名或设为私密），请过 10–30 秒重试，或直接点「检测当前页推文」走单帖接口。`;
  }
  if (/429|rate.?limit/i.test(err)) {
    return `FxTwitter 公开接口当前限流，请过几秒后再试。`;
  }
  if (/500|502|503|504/.test(err)) {
    return `FxTwitter 公开主页接口短暂波动（上游服务异常），请过几秒后重试，或直接测单条推文链接。`;
  }
  if (/timed? out|abort|network|fetch failed|ECONN/i.test(err)) {
    return `请求 FxTwitter 超时或网络波动，请稍后重试。`;
  }
  return err || `暂时无法读取 ${who} 的公开主页，请稍后重试`;
}

/**
 * Scan an author's X profile via FxTwitter v2 to detect low-follower viral posts
 * and abnormal baseline spikes.
 * Includes resilient fallback:
 *  - retries + v1 profile fallback (inside fxtwitter.mjs)
 *  - /media timeline fallback when /statuses hits upstream 500/404 or returns 0 original posts
 *  - single-status fallback when input is a tweet URL or opts.fallbackStatusUrl is provided
 */
export async function scanProfileOutliers(handleOrUrl, opts = {}) {
  const parsedInputTweet = parseXUrl(handleOrUrl);
  const handle = parseHandleOrUrl(handleOrUrl);
  const fallbackStatusId =
    parsedInputTweet?.statusId ||
    parseXUrl(opts?.fallbackStatusUrl || '')?.statusId ||
    (/^\d+$/.test(String(opts?.fallbackStatusId || '').trim()) ? String(opts.fallbackStatusId).trim() : '');

  if (!handle && !fallbackStatusId) {
    return {
      ok: false,
      handle: '',
      profile: null,
      baselineViews: 0,
      avgViews: 0,
      sampleCount: 0,
      totalScanned: 0,
      filteredNonOriginal: 0,
      hitCount: 0,
      hits: [],
      recentPosts: [],
      error: '无法识别 X 博主用户名，请输入 @用户名 或 X 主页链接',
    };
  }

  const {
    limit = 20,
    articleLimit = 5,
    config = {},
    fetchImpl,
    noDiskCache = false,
    force = false,
    timeoutMs = 8000,
    minIntervalMs,
    retries,
    retryBaseDelayMs,
  } = opts || {};

  const fxOpts = {
    noDiskCache,
    force,
    timeoutMs,
    ...(minIntervalMs !== undefined ? { minIntervalMs } : {}),
    ...(fetchImpl ? { fetchImpl } : {}),
    ...(retries !== undefined ? { retries } : {}),
    ...(retryBaseDelayMs !== undefined ? { retryBaseDelayMs } : {}),
  };

  let targetHandle = handle;
  let fallbackStatusObj = null;

  if (!targetHandle && fallbackStatusId) {
    const stRes = await fetchStatusV2(fallbackStatusId, fxOpts).catch(() => null);
    if (stRes?.ok && stRes.status) {
      fallbackStatusObj = stRes.status;
      targetHandle = String(stRes.status.author?.screenName || '').replace(/^@+/, '');
    }
  }

  const [profileRes, statusesRes, articlesRes] = targetHandle
    ? await Promise.all([
        fetchProfileV2(targetHandle, fxOpts).catch((err) => ({ ok: false, user: null, error: err?.message || String(err) })),
        fetchProfileStatusesV2(targetHandle, { ...fxOpts, limit }).catch((err) => ({
          ok: false,
          results: [],
          error: err?.message || String(err),
        })),
        fetchProfileArticlesV2(targetHandle, { ...fxOpts, limit: articleLimit }).catch((err) => ({
          ok: false,
          results: [],
          error: err?.message || String(err),
        })),
      ])
    : [
        { ok: false, user: null, error: '无法识别用户名' },
        { ok: false, results: [], error: '无法识别用户名' },
        { ok: false, results: [], error: '无法识别用户名' },
      ];

  const expectedHandle = profileRes?.user?.screenName || targetHandle;
  const byId = new Map();
  let filteredNonOriginal = 0;

  for (const s of statusesRes?.results || []) {
    if (!s?.id) continue;
    if (!isOriginalStatus(s, expectedHandle)) {
      filteredNonOriginal += 1;
      continue;
    }
    byId.set(String(s.id), mergePostCandidate(byId.get(String(s.id)), s));
  }
  for (const s of articlesRes?.results || []) {
    if (!s?.id) continue;
    if (!isOriginalStatus(s, expectedHandle)) {
      filteredNonOriginal += 1;
      continue;
    }
    byId.set(String(s.id), mergePostCandidate(byId.get(String(s.id)), { ...s, isArticle: true }));
  }

  let degraded = false;
  let degradedSource = '';
  let warning = '';

  // Fallback 1: If /statuses failed or returned 0 original posts, try /2/profile/:handle/media
  if (targetHandle && (!statusesRes?.ok || byId.size === 0)) {
    const mediaRes = await fetchProfileMediaV2(targetHandle, { ...fxOpts, limit }).catch(() => null);
    if (mediaRes?.ok && Array.isArray(mediaRes.results) && mediaRes.results.length > 0) {
      let addedFromMedia = 0;
      for (const s of mediaRes.results) {
        if (!s?.id) continue;
        if (!isOriginalStatus(s, expectedHandle)) {
          filteredNonOriginal += 1;
          continue;
        }
        byId.set(String(s.id), mergePostCandidate(byId.get(String(s.id)), s));
        addedFromMedia += 1;
      }
      if (addedFromMedia > 0 && !statusesRes?.ok) {
        degraded = true;
        degradedSource = 'profile-media';
        warning = `FxTwitter 常规时间线接口短暂波动，已自动切换媒体时间线拿到 ${addedFromMedia} 条原帖测算基线，稍后可重试完整扫描。`;
      }
    }
  }

  // Fallback 2: If fallbackStatusId is present and profile/statuses failed or returned 0 posts,
  // use /2/status/:id to evaluate the current tweet with real author followers & views
  if (fallbackStatusId && (byId.size === 0 || !statusesRes?.ok || !profileRes?.ok)) {
    if (!fallbackStatusObj) {
      const stRes = await fetchStatusV2(fallbackStatusId, fxOpts).catch(() => null);
      if (stRes?.ok && stRes.status) {
        fallbackStatusObj = stRes.status;
      }
    }
    if (fallbackStatusObj?.id) {
      const stHandle = String(fallbackStatusObj.author?.screenName || '').replace(/^@+/, '');
      if (!expectedHandle || !stHandle || stHandle.toLowerCase() === expectedHandle.toLowerCase()) {
        const hadTimelinePosts = byId.size > 0;
        byId.set(String(fallbackStatusObj.id), mergePostCandidate(byId.get(String(fallbackStatusObj.id)), fallbackStatusObj));
        if (!hadTimelinePosts) {
          degraded = true;
          degradedSource = 'single-status';
          const fStr = toNonNegNum(fallbackStatusObj.author?.followers) > 0
            ? `${formatZhCount(fallbackStatusObj.author.followers)}粉`
            : '粉丝数据';
          warning = `FxTwitter 公开主页接口短暂波动，已自动通过当前推文测算作者（${fStr}）与本帖曝光；过 10–30 秒点「重试」可补全主页平时曝光基线。`;
        }
      }
    }
  }

  const rawFailure = profileRes?.error || statusesRes?.error || articlesRes?.error || '';
  if (!profileRes?.ok && byId.size === 0) {
    return {
      ok: false,
      handle: targetHandle,
      profile: null,
      baselineViews: 0,
      avgViews: 0,
      sampleCount: 0,
      totalScanned: 0,
      filteredNonOriginal,
      hitCount: 0,
      hits: [],
      recentPosts: [],
      rawError: rawFailure || undefined,
      error: formatFriendlyFxError(rawFailure, targetHandle),
    };
  }

  const mergedPosts = [...byId.values()].sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
  const fallbackAuthor =
    fallbackStatusObj?.author ||
    mergedPosts.find((p) => p.author?.screenName || p.author?.followers)?.author ||
    null;
  const profile = profileRes?.user || (fallbackAuthor
    ? {
        screenName: fallbackAuthor.screenName || targetHandle,
        name: fallbackAuthor.name || targetHandle,
        description: '',
        avatarUrl: fallbackAuthor.avatarUrl || '',
        bannerUrl: '',
        followers: toNonNegNum(fallbackAuthor.followers),
        following: toNonNegNum(fallbackAuthor.following),
        tweets: toNonNegNum(fallbackAuthor.tweets),
        likes: 0,
        joined: '',
        website: null,
        location: '',
      }
    : {
        screenName: targetHandle,
        name: targetHandle,
        description: '',
        avatarUrl: '',
        bannerUrl: '',
        followers: 0,
        following: 0,
        tweets: 0,
        likes: 0,
        joined: '',
        website: null,
        location: '',
      });

  const resolvedHandle = profile.screenName || targetHandle;
  const profileFollowers = toNonNegNum(profile.followers || fallbackAuthor?.followers);
  const timelineUnavailable = Boolean(!statusesRes?.ok && mergedPosts.length === 0);
  if (timelineUnavailable && !warning) {
    degraded = true;
    degradedSource = 'profile-only';
    warning = `已读取 @${resolvedHandle} 主页资料（${formatZhCount(profileFollowers)}粉），但 FxTwitter 推文时间线接口短暂波动，暂未拉到近期原帖；请过几秒重试，或直接点「测当前推文」。`;
  }

  const overallBaseline =
    degradedSource === 'single-status' && mergedPosts.length <= 1
      ? { baselineViews: 0, avgViews: 0, sampleCount: 0 }
      : computeBaselineViews(mergedPosts, '', resolvedHandle);

  const recentPosts = mergedPosts.map((s) => {
    const perPostBase = computeBaselineViews(mergedPosts, s.id, resolvedHandle);
    const effectiveBaseline = perPostBase.baselineViews > 0 ? perPostBase.baselineViews : (mergedPosts.length > 1 ? overallBaseline.baselineViews : 0);
    const followers = toNonNegNum(profileFollowers || s.author?.followers);
    const outlier = evaluateOutlier({
      followers,
      views: s.views,
      likes: s.likes,
      bookmarks: s.bookmarks,
      baselineViews: effectiveBaseline,
      config,
    });
    const postUrl =
      resolvedHandle && s.id
        ? `https://x.com/${resolvedHandle}/status/${s.id}`
        : safeUrl(s.url) || '';

    return {
      id: String(s.id),
      url: postUrl,
      title: extractPostTitle(s, resolvedHandle),
      summary: clean(s.isArticle ? s.articleText || s.text : s.text).slice(0, 420),
      isArticle: Boolean(s.isArticle),
      articleTitle: s.articleTitle || '',
      createdAt: s.createdAt || '',
      publishedAt: iso(s.createdAt),
      views: toNonNegNum(s.views),
      likes: toNonNegNum(s.likes),
      bookmarks: toNonNegNum(s.bookmarks),
      replies: toNonNegNum(s.replies),
      reposts: toNonNegNum(s.reposts),
      bookmarkLikeRatio: Number(s.bookmarkLikeRatio) || 0,
      author: profile.name || resolvedHandle,
      handle: resolvedHandle,
      baselineViews: effectiveBaseline,
      outlier,
    };
  });

  const hits = recentPosts
    .filter((p) => p.outlier.hit)
    .sort((a, b) => b.outlier.outlierScore - a.outlier.outlierScore || b.views - a.views);

  return {
    ok: true,
    handle: resolvedHandle,
    profile,
    baselineViews: overallBaseline.baselineViews,
    avgViews: overallBaseline.avgViews,
    sampleCount: overallBaseline.sampleCount,
    totalScanned: mergedPosts.length,
    filteredNonOriginal,
    hitCount: hits.length,
    hits,
    recentPosts,
    ...(degraded ? { degraded: true, degradedSource } : {}),
    ...(timelineUnavailable ? { timelineUnavailable: true } : {}),
    ...(warning ? { warning } : {}),
  };
}

/**
 * Evaluate a single tweet URL or status ID for low-follower viral or profile baseline spike.
 * Safely falls back to domHint if FxTwitter misses fields or fails.
 */
export async function checkTweetOutlier(urlOrId, opts = {}) {
  const {
    domHint = null,
    config = {},
    fetchImpl,
    noDiskCache = false,
    force = false,
    timeoutMs = 7000,
    profileTimeoutMs = 4500,
    minIntervalMs,
    status: preloadedStatus = null,
    skipProfileBaseline = false,
  } = opts || {};

  const rawInput = String(urlOrId || '').trim();
  const parsed = parseXUrl(rawInput);
  const statusId = /^\d+$/.test(rawInput) ? rawInput : parsed?.statusId || '';
  const initialUrl = safeUrl(rawInput) || (statusId ? `https://x.com/i/status/${statusId}` : '');

  if (!statusId && !domHint) {
    return {
      ok: false,
      url: initialUrl,
      statusId: '',
      title: '',
      summary: '',
      author: '',
      handle: '',
      publishedAt: null,
      dataSource: 'none',
      outlier: null,
      error: '无法识别 X 推文链接或帖子 ID',
    };
  }

  const fxOpts = {
    noDiskCache,
    force,
    timeoutMs,
    ...(minIntervalMs !== undefined ? { minIntervalMs } : {}),
    ...(fetchImpl ? { fetchImpl } : {}),
  };

  let st = preloadedStatus || null;
  let fxError = '';
  if (!st && statusId) {
    const statusRes = await fetchStatusV2(statusId, fxOpts).catch((err) => ({
      ok: false,
      status: null,
      error: err?.message || String(err),
    }));
    if (statusRes?.ok && statusRes.status) {
      st = statusRes.status;
    } else {
      fxError = statusRes?.error || 'FxTwitter 暂不可用';
    }
  }

  const hint = domHint && typeof domHint === 'object' ? domHint : null;
  if (!st && !hint) {
    return {
      ok: false,
      url: initialUrl,
      statusId,
      title: '',
      summary: '',
      author: '',
      handle: parsed?.handle && parsed.handle !== 'i' ? parsed.handle : '',
      publishedAt: null,
      dataSource: 'none',
      outlier: null,
      error: fxError || '未能拉取推文数据',
    };
  }

  const rawHandle =
    st?.author?.screenName ||
    (parsed?.handle && !RESERVED_X_PATHS.has(parsed.handle.toLowerCase()) ? parsed.handle : '') ||
    parseHandleOrUrl(hint?.handle || hint?.authorHandle || hint?.author || '');
  const handle = String(rawHandle || '').replace(/^@+/, '');

  let followers = toNonNegNum(st?.author?.followers);
  let views = toNonNegNum(st?.views);
  let likes = toNonNegNum(st?.likes);
  let bookmarks = toNonNegNum(st?.bookmarks);
  let usedDomFallback = false;

  if (followers <= 0 && hint?.followers) {
    followers = toNonNegNum(hint.followers);
    usedDomFallback = true;
  }
  if (views <= 0 && hint?.views) {
    views = toNonNegNum(hint.views);
    usedDomFallback = true;
  }
  if (likes <= 0 && hint?.likes) {
    likes = toNonNegNum(hint.likes);
    usedDomFallback = true;
  }
  if (bookmarks <= 0 && hint?.bookmarks) {
    bookmarks = toNonNegNum(hint.bookmarks);
    usedDomFallback = true;
  }

  let baselineViews = toNonNegNum(hint?.baselineViews);
  let baselineSampleCount = 0;

  if (handle && !skipProfileBaseline) {
    const profileFxOpts = {
      noDiskCache,
      force,
      timeoutMs: profileTimeoutMs,
      ...(minIntervalMs !== undefined ? { minIntervalMs } : {}),
      ...(fetchImpl ? { fetchImpl } : {}),
    };
    const needProfileFollowers = followers <= 0;
    const [statusesRes, profileRes] = await Promise.all([
      fetchProfileStatusesV2(handle, { ...profileFxOpts, limit: 15 }).catch(() => null),
      needProfileFollowers ? fetchProfileV2(handle, profileFxOpts).catch(() => null) : Promise.resolve(null),
    ]);
    if (statusesRes?.ok && Array.isArray(statusesRes.results) && statusesRes.results.length > 0) {
      const base = computeBaselineViews(statusesRes.results, statusId || st?.id || '', handle);
      if (base.baselineViews > 0) {
        baselineViews = base.baselineViews;
        baselineSampleCount = base.sampleCount;
      }
      if (followers <= 0) {
        const expectedLower = handle.toLowerCase();
        const fromStatuses = statusesRes.results.find((r) => {
          const ah = String(r.author?.screenName || r.author?.screen_name || '')
            .trim()
            .replace(/^@+/, '')
            .toLowerCase();
          return (!ah || ah === expectedLower) && toNonNegNum(r.author?.followers) > 0;
        })?.author?.followers;
        if (fromStatuses) followers = toNonNegNum(fromStatuses);
      }
    }
    if (followers <= 0 && profileRes?.ok && toNonNegNum(profileRes.user?.followers) > 0) {
      followers = toNonNegNum(profileRes.user.followers);
    }
  }

  const dataSource = !st ? 'dom-only' : usedDomFallback ? 'fxtwitter+dom' : 'fxtwitter';
  const outlier = evaluateOutlier({
    followers,
    views,
    likes,
    bookmarks,
    baselineViews,
    config,
  });

  const finalStatusId = String(st?.id || statusId || '');
  const finalUrl =
    handle && finalStatusId
      ? `https://x.com/${handle}/status/${finalStatusId}`
      : safeUrl(st?.url || hint?.url || initialUrl) || initialUrl;
  const title = st
    ? extractPostTitle(st, handle)
    : clean(hint?.title || hint?.text || '').slice(0, 140) || finalUrl;
  const summary = st
    ? clean(st.isArticle ? st.articleText || st.text : st.text).slice(0, 420)
    : clean(hint?.summary || hint?.text || '').slice(0, 420);
  const author = clean(st?.author?.name || st?.author?.screenName || hint?.authorName || hint?.author || handle);
  const publishedAt = iso(st?.createdAt || hint?.publishedAt);

  return {
    ok: true,
    url: finalUrl,
    statusId: finalStatusId,
    title,
    summary,
    author,
    handle,
    publishedAt,
    dataSource,
    baselineViews,
    baselineSampleCount,
    outlier,
  };
}

function parseCliFlagNum(args, name) {
  const prefix = `--${name}=`;
  const direct = args.find((a) => a.startsWith(prefix));
  if (direct) {
    const n = Number(direct.slice(prefix.length));
    return Number.isFinite(n) ? n : undefined;
  }
  const idx = args.indexOf(`--${name}`);
  if (idx >= 0 && args[idx + 1] && !args[idx + 1].startsWith('-')) {
    const n = Number(args[idx + 1]);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function printProfileReport(res) {
  if (!res.ok) {
    console.error(`❌ 扫描失败：${res.error}`);
    process.exitCode = 1;
    return;
  }
  const p = res.profile || {};
  console.log(`\n🔍 博主主页爆款体检：@${res.handle}${p.name && p.name !== res.handle ? `（${p.name}）` : ''}`);
  console.log(
    `   粉丝数：${formatZhCount(p.followers)}粉 | 平时曝光（中位数）：${formatZhCount(res.baselineViews)}播（基于 ${res.sampleCount} 条原帖，均值 ${formatZhCount(res.avgViews)}）`,
  );
  console.log(
    `   本次扫描：${res.totalScanned} 条原帖（已过滤 ${res.filteredNonOriginal || 0} 条回复/转推）| 命中爆款：${res.hitCount} 条\n`,
  );

  if (!res.hits.length) {
    console.log('   暂未发现触发阈值的异常起爆帖（近期前 5 条原帖对照如下）：');
    for (const [i, post] of res.recentPosts.slice(0, 5).entries()) {
      console.log(`   ${i + 1}. [${formatZhCount(post.views)}播] ${post.title}`);
      console.log(`      ${post.url}`);
    }
    return;
  }

  for (const [i, post] of res.hits.entries()) {
    const o = post.outlier;
    console.log(`${i + 1}. [${o.tier}级 · ${o.outlierScore}分] ${o.summaryLine}`);
    console.log(`   标题：${post.title}`);
    console.log(`   链接：${post.url}`);
    if (o.reasons.length) console.log(`   判定：${o.reasons.join('；')}`);
    console.log('');
  }
}

function printTweetReport(res) {
  if (!res.ok) {
    console.error(`❌ 推文检测失败：${res.error}`);
    process.exitCode = 1;
    return;
  }
  const o = res.outlier;
  console.log(`\n🎯 单帖低粉爆赞检测：@${res.handle || '未知博主'}`);
  console.log(`   结果：${o.hit ? `✅ 命中（${o.tier}级 · ${o.outlierScore}分）` : '⚪ 未命中门槛'}`);
  console.log(`   摘要：${o.summaryLine}`);
  console.log(`   标题：${res.title}`);
  console.log(`   链接：${res.url}`);
  if (o.reasons.length) console.log(`   说明：${o.reasons.join('；')}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');
  const tweetMode = args.includes('--tweet');

  const valueFlags = new Set(['--max-followers', '--min-views', '--super-views', '--min-spike', '--limit']);
  let target = '';
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (valueFlags.has(a)) {
      i += 1;
      continue;
    }
    if (a.startsWith('-')) continue;
    target = a;
    break;
  }

  if (!target) {
    console.log('X 低粉爆赞选题捕手 · CLI 用法：');
    console.log('  npm run scan -- @handle                      # 扫描博主主页异常起爆帖');
    console.log('  npm run scan -- https://x.com/handle         # 扫描主页链接');
    console.log('  npm run scan -- --tweet <推文URL>            # 单帖低粉爆赞体检');
    console.log('  可选参数：--max-followers=3000 --min-views=30000 --min-spike=10 --limit=20 --json');
    process.exit(0);
  }

  const config = {};
  const maxFollowers = parseCliFlagNum(args, 'max-followers');
  const minViews = parseCliFlagNum(args, 'min-views');
  const superViews = parseCliFlagNum(args, 'super-views');
  const minSpike = parseCliFlagNum(args, 'min-spike');
  const limit = parseCliFlagNum(args, 'limit');

  if (maxFollowers) config.maxFollowers = maxFollowers;
  if (minViews) config.minViews = minViews;
  if (superViews) config.superViews = superViews;
  if (minSpike) config.minSpikeMultiple = minSpike;

  const res = tweetMode
    ? await checkTweetOutlier(target, { config })
    : await scanProfileOutliers(target, { config, ...(limit ? { limit } : {}) });

  if (asJson) {
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exitCode = 1;
  } else if (tweetMode) {
    printTweetReport(res);
  } else {
    printProfileReport(res);
  }
}
