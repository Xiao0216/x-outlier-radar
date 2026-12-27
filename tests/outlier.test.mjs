import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { clearFxCache, FX_USER_AGENT, parseXUrl } from '../lib/fxtwitter.mjs';
import {
  checkTweetOutlier,
  computeBaselineViews,
  evaluateOutlier,
  isOriginalStatus,
  parseHandleOrUrl,
  scanProfileOutliers,
} from '../lib/outlier.mjs';
import { createStore } from '../lib/store.mjs';
import { createAppServer } from '../server.mjs';

function makeJsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

function createMockFxFetch(captureHeaders = []) {
  return async (url, init = {}) => {
    captureHeaders.push({ url, headers: init.headers || {} });

    if (url.includes('/2/profile/tinybuilder/statuses')) {
      return makeJsonResponse({
        code: 200,
        results: [
          // Original viral post (58,000 views vs ~500 baseline)
          {
            id: '1001',
            url: 'https://x.com/tinybuilder/status/1001',
            text: '我用 1 个周末做了一个免费 AI 字幕工具，3 天赚到第一笔 $420',
            author: { screen_name: 'tinybuilder', name: 'Tiny Builder', followers: 1200 },
            views: 58000,
            likes: 410,
            bookmarks: 520,
            replies: 32,
            reposts: 88,
            created_at: '2026-12-25T10:00:00.000Z',
          },
          // Cross-author retweet WITHOUT "RT @" prefix (must be filtered out!)
          {
            id: '1002',
            url: 'https://x.com/elonmusk/status/1002',
            text: 'Starship flight 9 launch window opens tonight!',
            author: { screen_name: 'elonmusk', name: 'Elon Musk', followers: 200000000 },
            views: 45000000,
            likes: 350000,
            bookmarks: 12000,
            created_at: '2026-12-25T09:00:00.000Z',
          },
          // Classic RT @ prefix retweet (must be filtered out!)
          {
            id: '1003',
            url: 'https://x.com/tinybuilder/status/1003',
            text: 'RT @someone: Great launch!',
            author: { screen_name: 'tinybuilder', name: 'Tiny Builder', followers: 1200 },
            views: 990000,
            likes: 1000,
            created_at: '2026-12-25T08:00:00.000Z',
          },
          // Reply tweet (must be filtered out!)
          {
            id: '1004',
            url: 'https://x.com/tinybuilder/status/1004',
            text: '@friend 谢谢支持！',
            author: { screen_name: 'tinybuilder', name: 'Tiny Builder', followers: 1200 },
            replying_to: 'friend',
            views: 120,
            created_at: '2026-12-25T07:00:00.000Z',
          },
          // Normal baseline original posts (~400 - 600 views)
          {
            id: '1005',
            url: 'https://x.com/tinybuilder/status/1005',
            text: '今天修了两个小 bug',
            author: { screen_name: 'tinybuilder', name: 'Tiny Builder', followers: 1200 },
            views: 420,
            likes: 8,
            created_at: '2026-12-24T10:00:00.000Z',
          },
          {
            id: '1006',
            url: 'https://x.com/tinybuilder/status/1006',
            text: '继续打磨着陆页文案',
            author: { screen_name: 'tinybuilder', name: 'Tiny Builder', followers: 1200 },
            views: 500,
            likes: 11,
            created_at: '2026-12-23T10:00:00.000Z',
          },
          {
            id: '1007',
            url: 'https://x.com/tinybuilder/status/1007',
            text: '周末早起写代码',
            author: { screen_name: 'tinybuilder', name: 'Tiny Builder', followers: 1200 },
            views: 620,
            likes: 9,
            created_at: '2026-12-22T10:00:00.000Z',
          },
        ],
      });
    }

    if (url.includes('/2/profile/tinybuilder/articles')) {
      return makeJsonResponse({ code: 200, results: [] });
    }

    if (url.includes('/2/profile/tinybuilder')) {
      return makeJsonResponse({
        code: 200,
        user: {
          screen_name: 'tinybuilder',
          name: 'Tiny Builder',
          description: 'Indie maker building small profitable tools',
          followers: 1200,
          following: 320,
          statuses: 180,
        },
      });
    }

    if (url.includes('/2/status/1001')) {
      return makeJsonResponse({
        code: 200,
        status: {
          id: '1001',
          url: 'https://x.com/tinybuilder/status/1001',
          text: '我用 1 个周末做了一个免费 AI 字幕工具，3 天赚到第一笔 $420',
          author: { screen_name: 'tinybuilder', name: 'Tiny Builder', followers: 1200 },
          views: 58000,
          likes: 410,
          bookmarks: 520,
          created_at: '2026-12-25T10:00:00.000Z',
        },
      });
    }

    if (url.includes('/2/status/9999')) {
      return makeJsonResponse({ code: 404, message: 'Not found' }, 404);
    }

    return makeJsonResponse({ code: 404, message: 'Unknown mock route' }, 404);
  };
}

test('URL & handle parsers handle x.com, twitter.com, articles, and reject reserved paths', () => {
  assert.deepEqual(parseXUrl('https://x.com/tinybuilder/status/1001?s=20'), {
    handle: 'tinybuilder',
    statusId: '1001',
  });
  assert.deepEqual(parseXUrl('https://twitter.com/i/web/status/2002'), {
    handle: 'i',
    statusId: '2002',
  });
  assert.deepEqual(parseXUrl('https://x.com/dotey/article/3003'), {
    handle: 'dotey',
    statusId: '3003',
  });
  assert.equal(parseXUrl('https://example.com/foo/status/123'), null);

  assert.equal(parseHandleOrUrl('@levelsio'), 'levelsio');
  assert.equal(parseHandleOrUrl('https://x.com/dotey/highlights'), 'dotey');
  assert.equal(parseHandleOrUrl('https://x.com/explore'), '');
  assert.equal(parseHandleOrUrl('home'), '');
});

test('evaluateOutlier classifies S / A / B tiers and respects custom thresholds', () => {
  // S-tier low-follower super viral (<=3000 followers & >=300k views)
  const superHit = evaluateOutlier({ followers: 1500, views: 350000, likes: 1200, bookmarks: 1500 });
  assert.equal(superHit.hit, true);
  assert.equal(superHit.tier, 'S');
  assert.equal(superHit.kind, 'low-follower-viral');
  assert.ok(superHit.outlierScore >= 88);

  // S-tier dual hit (low follower + profile spike)
  const dualHit = evaluateOutlier({ followers: 1200, views: 58000, baselineViews: 500 });
  assert.equal(dualHit.hit, true);
  assert.equal(dualHit.tier, 'S');
  assert.equal(dualHit.kind, 'both');
  assert.equal(dualHit.followerMultiple, 48.3);
  assert.equal(dualHit.spikeMultiple, 116);

  // A-tier profile spike for mid/large account (baseline 800 -> 40,000 = 50x)
  const spikeHit = evaluateOutlier({ followers: 25000, views: 40000, baselineViews: 800 });
  assert.equal(spikeHit.hit, true);
  assert.equal(spikeHit.tier, 'A');
  assert.equal(spikeHit.kind, 'profile-spike');

  // B-tier soft low-follower viral (6000 followers -> 70,000 views = 11.7x)
  const softHit = evaluateOutlier({ followers: 6000, views: 70000 });
  assert.equal(softHit.hit, true);
  assert.equal(softHit.tier, 'B');

  // Miss when below threshold
  const miss = evaluateOutlier({ followers: 50000, views: 5000, baselineViews: 4000 });
  assert.equal(miss.hit, false);
  assert.equal(miss.tier, null);

  // Custom threshold override
  const customHit = evaluateOutlier({
    followers: 4500,
    views: 20000,
    config: { maxFollowers: 5000, minViews: 15000 },
  });
  assert.equal(customHit.hit, true);
  assert.equal(customHit.tier, 'A');
});

test('computeBaselineViews filters replies, RT @ retweets, and cross-author retweets without RT prefix', () => {
  const posts = [
    { id: '1', text: 'Original A', author: { screenName: 'alice' }, views: 400 },
    { id: '2', text: 'Original B', author: { screenName: 'alice' }, views: 600 },
    { id: '3', text: 'Original C', author: { screenName: 'alice' }, views: 500 },
    // Cross-author retweet with NO "RT @" prefix
    { id: '4', text: 'Mega viral Elon post', author: { screenName: 'elonmusk' }, views: 50000000 },
    // Classic RT @ retweet
    { id: '5', text: 'RT @bob: viral thread', author: { screenName: 'alice' }, views: 2000000 },
    // Reply
    { id: '6', text: '@bob nice!', author: { screenName: 'alice' }, replyingTo: 'bob', views: 50 },
  ];

  assert.equal(isOriginalStatus(posts[3], 'alice'), false);
  assert.equal(isOriginalStatus(posts[4], 'alice'), false);
  assert.equal(isOriginalStatus(posts[5], 'alice'), false);
  assert.equal(isOriginalStatus(posts[0], 'alice'), true);

  const base = computeBaselineViews(posts, '', 'alice');
  assert.equal(base.sampleCount, 3);
  assert.equal(base.baselineViews, 500);
  assert.equal(base.avgViews, 500);
});

test('scanProfileOutliers & checkTweetOutlier send custom X-Outlier-Radar UA, filter cross-author RTs, and support domHint fallback', async () => {
  clearFxCache();
  const captured = [];
  const mockFetch = createMockFxFetch(captured);

  const scan = await scanProfileOutliers('@tinybuilder', {
    fetchImpl: mockFetch,
    noDiskCache: true,
    minIntervalMs: 0,
  });

  assert.equal(scan.ok, true);
  assert.equal(scan.handle, 'tinybuilder');
  assert.equal(scan.totalScanned, 4); // 1001, 1005, 1006, 1007 (filtered 1002 cross-author RT, 1003 RT@, 1004 reply)
  assert.equal(scan.filteredNonOriginal, 3);
  assert.equal(scan.hitCount, 1);
  assert.equal(scan.hits[0].id, '1001');
  assert.equal(scan.hits[0].outlier.tier, 'S');
  assert.equal(scan.hits[0].outlier.kind, 'both');
  assert.equal(scan.hits[0].baselineViews, 500); // median of [420, 500, 620]

  // Verify User-Agent rule: must be X-Outlier-Radar/1.0 and NEVER Mozilla/5.0
  assert.ok(captured.length >= 3);
  for (const req of captured) {
    assert.equal(req.headers['User-Agent'], FX_USER_AGENT);
    assert.ok(!/Mozilla\/5\.0/i.test(req.headers['User-Agent']));
  }

  // Fallback to domHint when FxTwitter returns 404
  const fallback = await checkTweetOutlier('https://x.com/newbie/status/9999', {
    fetchImpl: mockFetch,
    noDiskCache: true,
    minIntervalMs: 0,
    skipProfileBaseline: true,
    domHint: {
      title: 'DOM 兜底低粉爆赞测试帖',
      followers: 800,
      views: 45000,
      likes: 300,
    },
  });
  assert.equal(fallback.ok, true);
  assert.equal(fallback.dataSource, 'dom-only');
  assert.equal(fallback.outlier.hit, true);
  assert.equal(fallback.outlier.tier, 'A');
});

test('store.mjs persists topics, watchlist, and Markdown export atomically', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xor-store-'));
  try {
    const store = createStore(tmpDir);
    const added = store.upsertTopic({
      url: 'https://x.com/tinybuilder/status/1001',
      title: '周末手搓免费工具赚 $420',
      handle: 'tinybuilder',
      outlier: evaluateOutlier({ followers: 1200, views: 58000, baselineViews: 500 }),
    });
    assert.equal(added.ok, true);
    assert.equal(added.created, true);

    // Deduplicate same status URL
    const dup = store.upsertTopic({
      url: 'https://x.com/tinybuilder/status/1001',
      title: '周末手搓免费工具赚 $420（更新）',
      handle: 'tinybuilder',
    });
    assert.equal(dup.created, false);
    assert.equal(store.listTopics().stats.total, 1);

    const upd = store.updateTopicStatus(added.item.id, 'picked');
    assert.equal(upd.ok, true);
    assert.equal(upd.item.status, 'picked');

    const md = store.exportTopicsMarkdown();
    assert.ok(md.includes('tinybuilder'));
    assert.ok(md.includes('S级'));

    const w1 = store.addWatchHandle('@tinybuilder');
    assert.equal(w1.ok, true);
    assert.equal(w1.handles.length, 1);

    const w2 = store.removeWatchHandle('tinybuilder');
    assert.equal(w2.ok, true);
    assert.equal(w2.handles.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('HTTP server routes, CORS allowlist, and CSRF 403 protection work end-to-end', async () => {
  clearFxCache();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xor-srv-'));
  const mockFetch = createMockFxFetch();
  const { server } = createAppServer({ port: 0, dataDir: tmpDir, fetchImpl: mockFetch, noDiskCache: true });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Health endpoint
    const healthRes = await fetch(`${base}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.service, 'x-outlier-radar');

    // 2. Static Web UI index.html
    const htmlRes = await fetch(`${base}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('X 低粉爆赞选题捕手'));

    // 3. CSRF 403 rejection on foreign Origin POST
    const csrfRes = await fetch(`${base}/api/watchlist`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.example.com',
      },
      body: JSON.stringify({ handle: 'tinybuilder' }),
    });
    assert.equal(csrfRes.status, 403);

    // 4. Foreign Origin OPTIONS preflight rejected with 403
    const optBad = await fetch(`${base}/api/outlier-check`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example.com' },
    });
    assert.equal(optBad.status, 403);

    // 5. Chrome Extension Origin allowed on OPTIONS & POST
    const extOrigin = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
    const optGood = await fetch(`${base}/api/outlier-check`, {
      method: 'OPTIONS',
      headers: { Origin: extOrigin },
    });
    assert.equal(optGood.status, 204);
    assert.equal(optGood.headers.get('access-control-allow-origin'), extOrigin);

    const checkRes = await fetch(`${base}/api/outlier-check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: extOrigin },
      body: JSON.stringify({ url: 'https://x.com/tinybuilder/status/1001', autoSave: true }),
    });
    assert.equal(checkRes.status, 200);
    const checkJson = await checkRes.json();
    assert.equal(checkJson.ok, true);
    assert.equal(checkJson.saved, true);
    assert.equal(checkJson.outlier.tier, 'S');

    // 6. Profile scan route
    const scanRes = await fetch(`${base}/api/scan-profile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ handle: '@tinybuilder' }),
    });
    assert.equal(scanRes.status, 200);
    const scanJson = await scanRes.json();
    assert.equal(scanJson.ok, true);
    assert.equal(scanJson.hitCount, 1);

    // 7. Watchlist add & batch scan-all
    const watchAdd = await fetch(`${base}/api/watchlist`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ handle: 'tinybuilder' }),
    });
    assert.equal(watchAdd.status, 200);

    const scanAll = await fetch(`${base}/api/watchlist/scan-all`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ autoSaveHits: true }),
    });
    assert.equal(scanAll.status, 200);
    const scanAllJson = await scanAll.json();
    assert.equal(scanAllJson.scannedCount, 1);
    assert.equal(scanAllJson.totalHits, 1);

    // 8. Export Markdown
    const expRes = await fetch(`${base}/api/topics/export?format=md`);
    assert.equal(expRes.status, 200);
    const md = await expRes.text();
    assert.ok(md.includes('tinybuilder'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('FxTwitter 404/500 resilience: /media fallback, single-status fallback & friendly Chinese error', async () => {
  clearFxCache();

  // 1. /statuses 500 falls back to /media
  const mediaScan = await scanProfileOutliers('@FunAIFinder', {
    fetchImpl: async (url) => {
      if (url.endsWith('/2/profile/FunAIFinder')) {
        return makeJsonResponse({ code: 200, user: { screen_name: 'FunAIFinder', name: 'Breq', followers: 3848, statuses: 6695 } });
      }
      if (url.includes('/statuses')) return makeJsonResponse({ code: 500, results: [] }, 500);
      if (url.includes('/articles')) return makeJsonResponse({ code: 200, results: [] });
      if (url.includes('/media')) {
        return makeJsonResponse({
          code: 200,
          results: [
            { id: 'm1', text: '普通媒体1', views: 1000, likes: 5, bookmarks: 1, author: { screen_name: 'FunAIFinder', followers: 3848 } },
            { id: 'm2', text: '普通媒体2', views: 1200, likes: 8, bookmarks: 2, author: { screen_name: 'FunAIFinder', followers: 3848 } },
            { id: 'm3', text: '超级爆款媒体', views: 344000, likes: 2300, bookmarks: 177, author: { screen_name: 'FunAIFinder', followers: 3848 } },
          ],
        });
      }
      return makeJsonResponse({ code: 404, message: 'User not found' }, 404);
    },
    noDiskCache: true,
    force: true,
    minIntervalMs: 0,
    retries: 0,
  });
  assert.equal(mediaScan.ok, true);
  assert.equal(mediaScan.degradedSource, 'profile-media');
  assert.equal(mediaScan.hitCount, 1);

  // 2. Profile 404 with fallbackStatusUrl degrades to single-status check
  clearFxCache();
  const singleFallback = await scanProfileOutliers('@FunAIFinder', {
    fallbackStatusUrl: 'https://x.com/FunAIFinder/status/2136780234888532042',
    fetchImpl: async (url) => {
      if (url.includes('/2/status/2136780234888532042')) {
        return makeJsonResponse({
          code: 200,
          status: {
            id: '2136780234888532042',
            url: 'https://x.com/FunAIFinder/status/2136780234888532042',
            text: '最近发现一种新的积德方式。打开 ChatGPT。',
            views: 343922,
            likes: 2318,
            bookmarks: 177,
            author: { screen_name: 'FunAIFinder', name: 'Breq', followers: 3848 },
          },
        });
      }
      return makeJsonResponse({ code: 404, message: 'User not found' }, 404);
    },
    noDiskCache: true,
    force: true,
    minIntervalMs: 0,
    retries: 0,
  });
  assert.equal(singleFallback.ok, true);
  assert.equal(singleFallback.degradedSource, 'single-status');
  assert.equal(singleFallback.hitCount, 1);
  assert.equal(singleFallback.profile.followers, 3848);

  // 3. Pure 404 without fallback returns friendly Chinese message + rawError
  clearFxCache();
  const pure404 = await scanProfileOutliers('@NoSuchAccount404', {
    fetchImpl: async () => makeJsonResponse({ code: 404, message: 'User not found' }, 404),
    noDiskCache: true,
    force: true,
    minIntervalMs: 0,
    retries: 0,
  });
  assert.equal(pure404.ok, false);
  assert.match(pure404.error, /短暂波动|改名|私密/);
  assert.match(pure404.rawError, /404/);
});
