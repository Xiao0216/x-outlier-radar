#!/usr/bin/env node
/**
 * X Outlier Radar — Standalone Local Server (http://127.0.0.1:4320)
 * Zero npm dependencies, Node >= 20 ESM.
 *
 * API Endpoints:
 *  - GET    /api/health
 *  - GET    /api/config
 *  - POST   /api/config
 *  - POST   /api/outlier-check
 *  - POST   /api/scan-profile
 *  - GET    /api/topics
 *  - POST   /api/topics
 *  - PATCH  /api/topics/:id
 *  - DELETE /api/topics/:id
 *  - GET    /api/topics/export?format=md|json
 *  - GET    /api/watchlist
 *  - POST   /api/watchlist  (& /api/watchlist/add)
 *  - DELETE /api/watchlist/:handle  (& POST /api/watchlist/remove)
 *  - POST   /api/watchlist/scan-all
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildOutlierPlainMessage,
  checkTweetOutlier,
  parseHandleOrUrl,
  scanProfileOutliers,
} from './lib/outlier.mjs';
import { createStore, DEFAULT_DATA_DIR } from './lib/store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
export const DEFAULT_PORT = Number(process.env.PORT || 4320);

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
};

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function readBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) {
        const err = new Error('请求体过大');
        err.statusCode = 413;
        req.destroy(err);
        reject(err);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function parseJsonBody(req) {
  const raw = await readBody(req);
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      const err = new Error('请求体必须是 JSON 对象');
      err.statusCode = 400;
      throw err;
    }
    return parsed;
  } catch (err) {
    if (err?.statusCode) throw err;
    const parseErr = new Error('无效的 JSON 请求体');
    parseErr.statusCode = 400;
    throw parseErr;
  }
}

export function isAllowedOrigin(origin, port = DEFAULT_PORT) {
  if (!origin || typeof origin !== 'string') return false;
  const trimmed = origin.trim();
  return (
    /^chrome-extension:\/\//i.test(trimmed) ||
    trimmed === `http://127.0.0.1:${port}` ||
    trimmed === `http://localhost:${port}` ||
    trimmed === `http://127.0.0.1:${DEFAULT_PORT}` ||
    trimmed === `http://localhost:${DEFAULT_PORT}`
  );
}

function assertCsrf(req, res, port) {
  const origin = req.headers?.origin;
  if (origin !== undefined && origin !== null && origin !== '' && !isAllowedOrigin(origin, port)) {
    sendJson(res, 403, {
      ok: false,
      error: 'Forbidden: cross-origin mutation rejected (localhost / Chrome extension only)',
    });
    return false;
  }
  return true;
}

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  try {
    rel = decodeURIComponent(rel);
  } catch {
    sendJson(res, 400, { ok: false, error: 'Invalid path' });
    return true;
  }

  const normalized = path.normalize(rel).replace(/^([/\\])+/, '');
  const fullPath = path.resolve(PUBLIC_DIR, normalized);
  if (fullPath !== PUBLIC_DIR && !fullPath.startsWith(PUBLIC_DIR + path.sep)) {
    sendJson(res, 403, { ok: false, error: 'Forbidden' });
    return true;
  }

  if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    return false;
  }

  const ext = path.extname(fullPath).toLowerCase();
  const mime = MIME_MAP[ext] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': mime,
    'Cache-Control': 'no-cache',
  });
  fs.createReadStream(fullPath).pipe(res);
  return true;
}

export function createAppServer({
  port = DEFAULT_PORT,
  dataDir = DEFAULT_DATA_DIR,
  fetchImpl = undefined,
  noDiskCache = false,
} = {}) {
  const store = createStore(dataDir);
  let serverRef = null;

  const getActivePort = () => {
    const addr = serverRef?.address?.();
    if (addr && typeof addr === 'object' && addr.port) return addr.port;
    return port;
  };

  const server = http.createServer(async (req, res) => {
    const activePort = getActivePort();
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || `127.0.0.1:${activePort}`}`);
    const pathname = urlObj.pathname;

    // CORS & Private Network Access headers for Chrome Extension + localhost
    if (pathname.startsWith('/api/') || pathname === '/health') {
      const origin = req.headers.origin;
      const allowed = isAllowedOrigin(origin, activePort);
      if (allowed) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Private-Network', 'true');
        res.setHeader('Vary', 'Origin');
      }
      if (req.method === 'OPTIONS') {
        if (origin && !allowed) {
          sendJson(res, 403, { ok: false, error: 'Origin not allowed' });
          return;
        }
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        res.setHeader('Access-Control-Max-Age', '600');
        res.writeHead(204);
        res.end();
        return;
      }
    }

    // CSRF protection on all mutating API calls
    if (pathname.startsWith('/api/') && ['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method)) {
      if (!assertCsrf(req, res, activePort)) return;
    }

    try {
      // Health check
      if (req.method === 'GET' && (pathname === '/api/health' || pathname === '/health')) {
        const { stats } = store.listTopics();
        const watchlist = store.listWatchlist();
        sendJson(res, 200, {
          ok: true,
          service: 'x-outlier-radar',
          version: '1.0.0',
          port: activePort,
          stats: {
            ...stats,
            watchlist: watchlist.length,
          },
        });
        return;
      }

      // Config read/update
      if (req.method === 'GET' && pathname === '/api/config') {
        sendJson(res, 200, { ok: true, config: store.getConfig(), defaults: store.defaults });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/config') {
        const body = await parseJsonBody(req);
        const config = store.saveConfig(body);
        sendJson(res, 200, { ok: true, config, message: '阈值配置已保存' });
        return;
      }

      // Single-tweet low-follower viral / spike check
      if (req.method === 'POST' && pathname === '/api/outlier-check') {
        const body = await parseJsonBody(req);
        const rawUrl = String(body.url || body.tweetUrl || body.statusId || '').trim();
        if (!rawUrl) {
          sendJson(res, 400, { ok: false, saved: false, error: '请提供推文链接或推文 ID' });
          return;
        }

        const domHint = body.domHint && typeof body.domHint === 'object' ? body.domHint : undefined;
        const mergedConfig = { ...store.getConfig(), ...(body.config && typeof body.config === 'object' ? body.config : {}) };
        const autoSave = body.autoSave !== false;
        const note = String(body.note || '').trim();

        let checked = null;
        if (body.skipRecheck === true && body.outlier && typeof body.outlier === 'object') {
          checked = {
            ok: true,
            url: rawUrl,
            title: String(body.title || rawUrl).trim(),
            summary: note,
            author: String(body.author || '').trim(),
            handle: String(body.handle || '').replace(/^@+/, '').trim(),
            publishedAt: String(body.publishedAt || '').trim() || null,
            statusId: String(body.statusId || '').trim(),
            outlier: body.outlier,
          };
        } else {
          checked = await checkTweetOutlier(rawUrl, {
            domHint,
            config: mergedConfig,
            ...(fetchImpl ? { fetchImpl } : {}),
            noDiskCache,
            ...(fetchImpl ? { minIntervalMs: 0 } : {}),
          });
        }

        if (!checked || checked.ok === false) {
          const errMsg = checked?.error || '未能解析该推文数据，请确认链接有效且为公开推文';
          sendJson(res, 400, { ok: false, saved: false, url: rawUrl, error: errMsg, message: errMsg });
          return;
        }

        const finalUrl = String(checked.url || rawUrl).trim();
        const finalTitle = String(body.title || checked.title || domHint?.title || checked.summary || finalUrl)
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 260);
        const finalNote = note || String(checked.summary || domHint?.summary || '').trim();
        const outlier = checked.outlier || null;

        let saved = false;
        let savedItem = null;
        if (autoSave) {
          const added = store.upsertTopic({
            url: finalUrl,
            statusId: checked.statusId || '',
            title: finalTitle,
            note: finalNote,
            author: checked.author || checked.handle || domHint?.authorName || '',
            handle: checked.handle || domHint?.authorHandle || '',
            source: String(body.source || '低粉爆赞捕手').trim(),
            publishedAt: checked.publishedAt || null,
            outlier,
          });
          saved = Boolean(added?.ok);
          savedItem = added?.item || null;
        }

        const message = buildOutlierPlainMessage(outlier, saved);
        sendJson(res, 200, {
          ok: true,
          saved,
          item: savedItem,
          outlier,
          title: finalTitle,
          summary: checked.summary || '',
          author: checked.author || '',
          handle: checked.handle || '',
          publishedAt: checked.publishedAt || null,
          statusId: checked.statusId || '',
          url: finalUrl,
          message,
        });
        return;
      }

      // Profile baseline spike scanner
      if (req.method === 'POST' && pathname === '/api/scan-profile') {
        const body = await parseJsonBody(req);
        const handleInput = String(body.handle || body.url || body.handleOrUrl || '').trim();
        if (!handleInput) {
          sendJson(res, 400, { ok: false, error: '请输入 @博主名 或博主主页链接' });
          return;
        }

        const limit = Number.isFinite(Number(body.limit)) ? Math.max(5, Math.min(40, Number(body.limit))) : 20;
        const mergedConfig = { ...store.getConfig(), ...(body.config && typeof body.config === 'object' ? body.config : {}) };
        const fallbackStatusUrl = String(body.fallbackStatusUrl || body.currentTweetUrl || body.tweetUrl || '').trim();
        const scanned = await scanProfileOutliers(handleInput, {
          limit,
          config: mergedConfig,
          force: Boolean(body.force),
          ...(fallbackStatusUrl ? { fallbackStatusUrl } : {}),
          ...(fetchImpl ? { fetchImpl, minIntervalMs: 0 } : {}),
          noDiskCache,
        });

        if (!scanned || scanned.ok === false) {
          sendJson(res, 400, {
            ok: false,
            handle: scanned?.handle || parseHandleOrUrl(handleInput),
            rawError: scanned?.rawError || undefined,
            error: scanned?.error || '未能读取该博主公开主页，请确认用户名正确',
          });
          return;
        }

        const normTarget = String(scanned.handle || '').toLowerCase();
        const watchlist = store.listWatchlist();
        const isWatched = watchlist.some((w) => w.handle.toLowerCase() === normTarget);
        if (isWatched) {
          store.updateWatchScanMeta(normTarget, scanned);
        }

        sendJson(res, 200, {
          ...scanned,
          ok: true,
          isWatched,
          watchlist: store.listWatchlist(),
        });
        return;
      }

      // Topics CRUD & export
      if (req.method === 'GET' && pathname === '/api/topics') {
        const filter = urlObj.searchParams.get('filter') || 'all';
        const q = urlObj.searchParams.get('q') || '';
        const { items, stats } = store.listTopics({ filter, q });
        sendJson(res, 200, { ok: true, items, stats });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/topics') {
        const body = await parseJsonBody(req);
        if (!body.url && !body.title) {
          sendJson(res, 400, { ok: false, error: '至少需要提供链接或标题' });
          return;
        }
        const added = store.upsertTopic(body);
        sendJson(res, 200, { ...added, message: '已保存到选题池' });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/topics/export') {
        const format = (urlObj.searchParams.get('format') || 'md').toLowerCase();
        const filter = urlObj.searchParams.get('filter') || 'all';
        const download = urlObj.searchParams.get('download') === '1';

        if (format === 'json') {
          const payload = store.listTopics({ filter });
          const headers = { 'Content-Type': 'application/json; charset=utf-8' };
          if (download) headers['Content-Disposition'] = 'attachment; filename="x-outlier-topics.json"';
          res.writeHead(200, headers);
          res.end(JSON.stringify(payload, null, 2));
          return;
        }

        const md = store.exportTopicsMarkdown({ filter });
        const headers = { 'Content-Type': 'text/markdown; charset=utf-8' };
        if (download) headers['Content-Disposition'] = 'attachment; filename="x-outlier-topics.md"';
        res.writeHead(200, headers);
        res.end(md);
        return;
      }

      const topicIdMatch = pathname.match(/^\/api\/topics\/([^/]+)$/);
      if (topicIdMatch) {
        const id = decodeURIComponent(topicIdMatch[1]);
        if (req.method === 'PATCH') {
          const body = await parseJsonBody(req);
          const updated = store.updateTopicStatus(id, body.status, body.note);
          sendJson(res, updated.ok ? 200 : 404, updated);
          return;
        }
        if (req.method === 'DELETE') {
          const deleted = store.deleteTopic(id);
          sendJson(res, deleted.ok ? 200 : 404, deleted);
          return;
        }
      }

      // Watchlist CRUD & batch scan
      if (req.method === 'GET' && pathname === '/api/watchlist') {
        const handles = store.listWatchlist();
        sendJson(res, 200, { ok: true, handles, count: handles.length });
        return;
      }

      if (req.method === 'POST' && (pathname === '/api/watchlist' || pathname === '/api/watchlist/add')) {
        const body = await parseJsonBody(req);
        const out = store.addWatchHandle(body.handle || body.url, {
          name: body.name,
          followers: body.followers,
          note: body.note,
        });
        if (!out.ok) {
          sendJson(res, 400, out);
          return;
        }
        sendJson(res, 200, {
          ...out,
          message: `已将 @${out.handle} 加入黑马观察池`,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/watchlist/remove') {
        const body = await parseJsonBody(req);
        const out = store.removeWatchHandle(body.handle);
        if (!out.ok) {
          sendJson(res, 400, out);
          return;
        }
        sendJson(res, 200, {
          ...out,
          message: `已将 @${out.handle} 移出黑马观察池`,
        });
        return;
      }

      const watchMatch = pathname.match(/^\/api\/watchlist\/([^/]+)$/);
      if (watchMatch && req.method === 'DELETE') {
        const handle = decodeURIComponent(watchMatch[1]);
        const out = store.removeWatchHandle(handle);
        sendJson(res, out.ok ? 200 : 400, {
          ...out,
          message: out.ok ? `已将 @${out.handle} 移出黑马观察池` : out.error,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/watchlist/scan-all') {
        const body = await parseJsonBody(req);
        const autoSaveHits = body.autoSaveHits !== false;
        const list = store.listWatchlist();
        const config = store.getConfig();
        const results = [];
        let totalHits = 0;
        let savedCount = 0;

        for (const item of list) {
          const scanned = await scanProfileOutliers(item.handle, {
            limit: 20,
            config,
            ...(fetchImpl ? { fetchImpl, minIntervalMs: 0 } : {}),
            noDiskCache,
          });
          if (scanned.ok) {
            store.updateWatchScanMeta(item.handle, scanned);
            totalHits += scanned.hitCount;
            if (autoSaveHits && scanned.hits.length > 0) {
              for (const hit of scanned.hits) {
                store.upsertTopic({
                  url: hit.url,
                  statusId: hit.id,
                  title: hit.title,
                  note: hit.summary,
                  author: hit.author,
                  handle: hit.handle,
                  source: '黑马池巡检',
                  publishedAt: hit.publishedAt,
                  outlier: hit.outlier,
                });
                savedCount += 1;
              }
            }
          }
          results.push({
            handle: item.handle,
            ok: scanned.ok,
            followers: scanned.profile?.followers || 0,
            baselineViews: scanned.baselineViews || 0,
            hitCount: scanned.hitCount || 0,
            error: scanned.error || null,
          });
        }

        sendJson(res, 200, {
          ok: true,
          scannedCount: list.length,
          totalHits,
          savedCount,
          results,
          handles: store.listWatchlist(),
          message: `已完成 ${list.length} 位黑马博主巡检，命中 ${totalHits} 条爆款${autoSaveHits ? `（已入池 ${savedCount} 条）` : ''}`,
        });
        return;
      }

      // Static Web UI files
      if (req.method === 'GET' && !pathname.startsWith('/api/')) {
        if (serveStatic(req, res, pathname)) return;
      }

      sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      const code = Number(err?.statusCode) || 500;
      sendJson(res, code, { ok: false, error: err?.message || String(err) });
    }
  });

  serverRef = server;
  return { server, store };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { server } = createAppServer({ port: DEFAULT_PORT });
  server.listen(DEFAULT_PORT, '127.0.0.1', () => {
    console.log(`🔥 X Outlier Radar running at http://127.0.0.1:${DEFAULT_PORT}`);
    console.log(`   - Web Dashboard : http://127.0.0.1:${DEFAULT_PORT}/`);
    console.log(`   - Health API    : http://127.0.0.1:${DEFAULT_PORT}/api/health`);
  });

  const handleShutdown = () => {
    try {
      server.close(() => process.exit(0));
    } catch {
      process.exit(0);
    }
    setTimeout(() => process.exit(0), 1000).unref();
  };
  process.on('SIGINT', handleShutdown);
  process.on('SIGTERM', handleShutdown);
}
