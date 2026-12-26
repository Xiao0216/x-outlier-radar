/**
 * Atomic JSON Store for X Outlier Radar
 * Manages data/topics.json, data/watchlist.json, and data/config.json.
 * Zero external dependencies, atomic tmp+rename writes.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  formatOutlierMetricLabel,
  formatZhCount,
  OUTLIER_DEFAULTS,
  parseHandleOrUrl,
  sanitizeOutlierConfig,
} from './outlier.mjs';
import { parseXUrl } from './fxtwitter.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_DATA_DIR = path.resolve(__dirname, '..', 'data');

export function writeTextAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

export function writeJsonAtomic(filePath, data) {
  writeTextAtomic(filePath, JSON.stringify(data, null, 2) + '\n');
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function normalizeHandle(raw) {
  const parsed = parseHandleOrUrl(raw);
  if (parsed) return parsed.toLowerCase();
  return String(raw || '').trim().replace(/^@+/, '').split(/[/?#\s]/)[0].toLowerCase();
}

export function topicFingerprint({ url = '', statusId = '', title = '' } = {}) {
  const parsed = parseXUrl(url);
  const sid = String(statusId || parsed?.statusId || '').trim();
  if (sid) return `x_${sid}`;
  const key = String(url || title || Date.now()).trim().toLowerCase();
  return `t_${crypto.createHash('sha1').update(key).digest('hex').slice(0, 14)}`;
}

const VALID_STATUSES = new Set(['new', 'picked', 'done', 'archived']);

export function createStore(dataDir = DEFAULT_DATA_DIR) {
  const dir = path.resolve(dataDir);
  const topicsFile = path.join(dir, 'topics.json');
  const watchlistFile = path.join(dir, 'watchlist.json');
  const configFile = path.join(dir, 'config.json');

  function readTopicsRaw() {
    const parsed = readJsonSafe(topicsFile, { version: 1, updatedAt: null, items: [] });
    return Array.isArray(parsed?.items) ? parsed.items : [];
  }

  function writeTopicsRaw(items) {
    writeJsonAtomic(topicsFile, {
      version: 1,
      updatedAt: new Date().toISOString(),
      items,
    });
  }

  function readWatchlistRaw() {
    const parsed = readJsonSafe(watchlistFile, { version: 1, updatedAt: null, handles: [] });
    if (Array.isArray(parsed?.handles)) {
      return parsed.handles
        .map((entry) => {
          if (typeof entry === 'string') {
            const h = normalizeHandle(entry);
            return h ? { handle: h, addedAt: new Date().toISOString(), lastScannedAt: null, lastProfile: null } : null;
          }
          if (entry && typeof entry === 'object' && entry.handle) {
            const h = normalizeHandle(entry.handle);
            return h ? { ...entry, handle: h } : null;
          }
          return null;
        })
        .filter(Boolean);
    }
    return [];
  }

  function writeWatchlistRaw(handles) {
    writeJsonAtomic(watchlistFile, {
      version: 1,
      updatedAt: new Date().toISOString(),
      handles,
    });
  }

  function getConfig() {
    const saved = readJsonSafe(configFile, {});
    return sanitizeOutlierConfig(saved);
  }

  function saveConfig(patch = {}) {
    const merged = sanitizeOutlierConfig({ ...getConfig(), ...(patch || {}) });
    writeJsonAtomic(configFile, merged);
    return merged;
  }

  function listTopics({ filter = 'all', q = '' } = {}) {
    const all = readTopicsRaw();
    const tierOrder = { S: 3, A: 2, B: 1 };
    const sorted = [...all].sort((a, b) => {
      const aHit = a.outlier?.hit ? 1 : 0;
      const bHit = b.outlier?.hit ? 1 : 0;
      if (bHit !== aHit) return bHit - aHit;
      const aTier = tierOrder[a.outlier?.tier] || 0;
      const bTier = tierOrder[b.outlier?.tier] || 0;
      if (bTier !== aTier) return bTier - aTier;
      const aScore = Number(a.outlier?.outlierScore || 0);
      const bScore = Number(b.outlier?.outlierScore || 0);
      if (bScore !== aScore) return bScore - aScore;
      return Date.parse(b.updatedAt || b.savedAt || 0) - Date.parse(a.updatedAt || a.savedAt || 0);
    });

    const f = String(filter || 'all').toLowerCase();
    const query = String(q || '').trim().toLowerCase();

    const filtered = sorted.filter((item) => {
      if (f === 'outlier' && !item.outlier?.hit) return false;
      if (f === 's' && item.outlier?.tier !== 'S') return false;
      if (f === 'a' && item.outlier?.tier !== 'A') return false;
      if (f === 'b' && item.outlier?.tier !== 'B') return false;
      if (VALID_STATUSES.has(f) && item.status !== f) return false;
      if (query) {
        const hay = `${item.title || ''} ${item.note || ''} ${item.author || ''} ${item.handle || ''} ${item.url || ''}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    const stats = {
      total: all.length,
      outlierHits: all.filter((x) => x.outlier?.hit).length,
      tierS: all.filter((x) => x.outlier?.tier === 'S').length,
      tierA: all.filter((x) => x.outlier?.tier === 'A').length,
      tierB: all.filter((x) => x.outlier?.tier === 'B').length,
      picked: all.filter((x) => x.status === 'picked').length,
      done: all.filter((x) => x.status === 'done').length,
    };

    return { items: filtered, stats };
  }

  function upsertTopic(payload = {}) {
    const url = String(payload.url || '').trim();
    const statusId = String(payload.statusId || parseXUrl(url)?.statusId || '').trim();
    const title = String(payload.title || url || '未命名选题').replace(/\s+/g, ' ').trim().slice(0, 260);
    const id = topicFingerprint({ url, statusId, title });
    const now = new Date().toISOString();

    const items = readTopicsRaw();
    const idx = items.findIndex((x) => x.id === id || (url && x.url === url));
    const existing = idx >= 0 ? items[idx] : null;

    const handle = String(payload.handle || existing?.handle || '').replace(/^@+/, '').trim();
    const nextItem = {
      id,
      statusId: statusId || existing?.statusId || '',
      url: url || existing?.url || '',
      title: title || existing?.title || '',
      note: String(payload.note ?? existing?.note ?? '').trim().slice(0, 800),
      author: String(payload.author || existing?.author || (handle ? `@${handle}` : '')).trim(),
      handle,
      source: String(payload.source || existing?.source || '低粉爆赞捕手').trim(),
      publishedAt: payload.publishedAt || existing?.publishedAt || null,
      outlier: payload.outlier !== undefined ? payload.outlier : existing?.outlier || null,
      status: VALID_STATUSES.has(payload.status) ? payload.status : existing?.status || 'new',
      savedAt: existing?.savedAt || now,
      updatedAt: now,
    };

    if (idx >= 0) {
      items[idx] = nextItem;
    } else {
      items.unshift(nextItem);
    }

    writeTopicsRaw(items);
    return { ok: true, created: idx < 0, item: nextItem };
  }

  function updateTopicStatus(id, status, note) {
    const targetId = String(id || '').trim();
    if (!targetId) return { ok: false, error: '缺少选题 ID' };
    if (status && !VALID_STATUSES.has(status)) {
      return { ok: false, error: '无效的选题状态（可选：new / picked / done / archived）' };
    }
    const items = readTopicsRaw();
    const idx = items.findIndex((x) => x.id === targetId);
    if (idx < 0) return { ok: false, error: '未找到对应选题' };

    if (status) items[idx].status = status;
    if (typeof note === 'string') items[idx].note = note.trim().slice(0, 800);
    items[idx].updatedAt = new Date().toISOString();
    writeTopicsRaw(items);
    return { ok: true, item: items[idx] };
  }

  function deleteTopic(id) {
    const targetId = String(id || '').trim();
    if (!targetId) return { ok: false, error: '缺少选题 ID' };
    const items = readTopicsRaw();
    const next = items.filter((x) => x.id !== targetId);
    if (next.length === items.length) return { ok: false, error: '未找到对应选题' };
    writeTopicsRaw(next);
    return { ok: true, deletedId: targetId };
  }

  function listWatchlist() {
    return readWatchlistRaw();
  }

  function addWatchHandle(rawHandle, meta = {}) {
    const handle = normalizeHandle(rawHandle);
    if (!handle) return { ok: false, error: '请输入有效的 @博主名 或 X 主页链接', handles: readWatchlistRaw() };

    const list = readWatchlistRaw();
    const idx = list.findIndex((x) => x.handle === handle);
    const now = new Date().toISOString();
    const existing = idx >= 0 ? list[idx] : null;
    const entry = {
      handle,
      name: String(meta.name || existing?.name || '').trim(),
      followers: Number.isFinite(Number(meta.followers)) ? Number(meta.followers) : existing?.followers || 0,
      note: String(meta.note ?? existing?.note ?? '').trim().slice(0, 200),
      addedAt: existing?.addedAt || now,
      lastScannedAt: existing?.lastScannedAt || null,
      lastBaselineViews: existing?.lastBaselineViews || 0,
      lastHitCount: existing?.lastHitCount || 0,
    };
    if (idx >= 0) {
      list[idx] = entry;
    } else {
      list.unshift(entry);
    }
    writeWatchlistRaw(list);
    return { ok: true, created: idx < 0, handle, entry, handles: list };
  }

  function removeWatchHandle(rawHandle) {
    const handle = normalizeHandle(rawHandle);
    if (!handle) return { ok: false, error: '请输入要移除的 @博主名', handles: readWatchlistRaw() };
    const list = readWatchlistRaw();
    const next = list.filter((x) => x.handle !== handle);
    writeWatchlistRaw(next);
    return { ok: true, handle, removed: next.length < list.length, handles: next };
  }

  function updateWatchScanMeta(rawHandle, scanResult) {
    const handle = normalizeHandle(rawHandle);
    if (!handle) return null;
    const list = readWatchlistRaw();
    const idx = list.findIndex((x) => x.handle === handle);
    if (idx < 0) return null;
    list[idx] = {
      ...list[idx],
      name: scanResult?.profile?.name || list[idx].name || handle,
      followers: Number(scanResult?.profile?.followers || list[idx].followers || 0),
      lastScannedAt: new Date().toISOString(),
      lastBaselineViews: Number(scanResult?.baselineViews || 0),
      lastHitCount: Number(scanResult?.hitCount || 0),
    };
    writeWatchlistRaw(list);
    return list[idx];
  }

  function exportTopicsMarkdown({ filter = 'all' } = {}) {
    const { items, stats } = listTopics({ filter });
    const now = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const lines = [
      '# 🔥 X 低粉爆赞选题池导出',
      '',
      `> 导出时间：${now} UTC | 总选题：${stats.total} | 爆款命中：${stats.outlierHits}（S级 ${stats.tierS} / A级 ${stats.tierA} / B级 ${stats.tierB}）`,
      '',
      '| 分级 | 博主 | 数据亮点 | 标题 | 状态 | 链接 |',
      '| --- | --- | --- | --- | --- | --- |',
    ];

    for (const item of items) {
      const o = item.outlier || {};
      const tier = o.hit ? `${o.tier}级 (${o.outlierScore}分)` : '普通';
      const author = item.handle ? `@${item.handle}` : item.author || '-';
      const metric = o.hit
        ? formatOutlierMetricLabel(o)
        : o.views > 0
          ? `${formatZhCount(o.followers)}粉 · ${formatZhCount(o.views)}播`
          : '-';
      const titleSafe = String(item.title || '').replace(/\|/g, '｜').replace(/\n/g, ' ');
      const statusMap = { new: '待评估', picked: '待实测', done: '已发', archived: '归档' };
      const st = statusMap[item.status] || item.status || '待评估';
      const link = item.url ? `[原帖](${item.url})` : '-';
      lines.push(`| ${tier} | ${author} | ${metric} | ${titleSafe} | ${st} | ${link} |`);
    }

    lines.push('');
    return lines.join('\n');
  }

  return {
    dataDir: dir,
    defaults: OUTLIER_DEFAULTS,
    getConfig,
    saveConfig,
    listTopics,
    upsertTopic,
    updateTopicStatus,
    deleteTopic,
    listWatchlist,
    addWatchHandle,
    removeWatchHandle,
    updateWatchScanMeta,
    exportTopicsMarkdown,
  };
}
