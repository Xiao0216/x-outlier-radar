'use strict';

const API_BASE = 'http://127.0.0.1:4320';

const state = {
  online: false,
  detectedHandle: '',
  activeTweetUrl: '',
  lastScan: null,
  savedUrls: {},
  lastProcessedScanAt: 0,
  scanning: false,
};

const RESERVED_PROFILE_PATHS = new Set([
  'home', 'explore', 'notifications', 'messages', 'search', 'i', 'settings',
  'compose', 'bookmarks', 'lists', 'communities', 'premium', 'jobs', 'grok',
  'tos', 'privacy', 'login', 'logout', 'signup', 'account', 'intent', 'share', 'hashtag',
]);

function parseHandleFromTabUrl(urlStr) {
  try {
    const u = new URL(urlStr || '');
    if (!/^(?:www\.|mobile\.)?(?:x|twitter)\.com$/i.test(u.hostname)) return '';
    const m = u.pathname.match(/^\/([A-Za-z0-9_]{1,30})(?:\/(with_replies|highlights|articles|media|likes|status|statuses|article)(?:\/[^/?#]+)?)?\/?$/i);
    if (!m || !m[1]) return '';
    if (RESERVED_PROFILE_PATHS.has(m[1].toLowerCase())) return '';
    return m[1];
  } catch {
    return '';
  }
}

function parseStatusUrlFromTabUrl(urlStr) {
  try {
    const u = new URL(urlStr || '');
    if (!/^(?:www\.|mobile\.)?(?:x|twitter)\.com$/i.test(u.hostname)) return '';
    const m = u.pathname.match(/^\/([A-Za-z0-9_]+)\/(status|statuses|article)\/(\d+)/i);
    if (m) return `https://x.com/${m[1]}/status/${m[3]}`;
    const iMatch = u.pathname.match(/^\/i\/(?:web\/)?(status|article)\/(\d+)/i);
    if (iMatch) return `https://x.com/i/status/${iMatch[2]}`;
    return '';
  } catch {
    return '';
  }
}

const $ = (id) => document.getElementById(id);
const dom = {
  healthPill: $('healthPill'),
  healthText: $('healthText'),
  poolCountBadge: $('poolCountBadge'),
  scanView: $('scanView'),
  poolView: $('poolView'),
  detectedProfileBar: $('detectedProfileBar'),
  detectedProfileHandle: $('detectedProfileHandle'),
  scanCurrentProfileBtn: $('scanCurrentProfileBtn'),
  handleInput: $('handleInput'),
  scanBtn: $('scanBtn'),
  checkCurrentTweetBtn: $('checkCurrentTweetBtn'),
  tweetResultBox: $('tweetResultBox'),
  errorBanner: $('errorBanner'),
  errorTitle: $('errorTitle'),
  errorDesc: $('errorDesc'),
  loadingBox: $('loadingBox'),
  loadingLabel: $('loadingLabel'),
  profileResult: $('profileResult'),
  emptyState: $('emptyState'),
  refreshPoolBtn: $('refreshPoolBtn'),
  poolList: $('poolList'),
  toast: $('toast'),
};

let toastTimer = null;
function showToast(msg, ms = 2600) {
  dom.toast.textContent = String(msg || '');
  dom.toast.classList.remove('hidden');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => dom.toast.classList.add('hidden'), ms);
}

function fmtViews(n) {
  const num = Number(n || 0);
  if (!Number.isFinite(num) || num <= 0) return '0播';
  if (num >= 100000000) return `${(num / 100000000).toFixed(1).replace(/\.0$/, '')}亿播`;
  if (num >= 10000) return `${(num / 10000).toFixed(1).replace(/\.0$/, '')}万播`;
  return `${Math.round(num).toLocaleString('en-US')}播`;
}

function fmtFollowers(n) {
  const num = Number(n || 0);
  if (!Number.isFinite(num) || num <= 0) return '未知';
  if (num >= 10000) return `${(num / 10000).toFixed(1).replace(/\.0$/, '')}万粉`;
  return `${Math.round(num).toLocaleString('en-US')}粉`;
}

function fmtMult(n) {
  const num = Number(n || 0);
  if (!Number.isFinite(num) || num <= 0) return '';
  return `${num >= 20 ? Math.round(num) : num.toFixed(1).replace(/\.0$/, '')}x`;
}

function getSessionStorage() {
  return chrome.storage && chrome.storage.session ? chrome.storage.session : chrome.storage.local;
}

async function api(method, endpoint, body) {
  const opts = { method, headers: { Accept: 'application/json' } };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(`${API_BASE}${endpoint}`, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    const err = new Error(data.error || data.message || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function renderHealth(online) {
  state.online = Boolean(online);
  dom.healthPill.className = `health-pill ${online ? 'is-online' : 'is-offline'}`;
  dom.healthText.textContent = online ? '已连接' : '未启动';
}

async function checkHealth() {
  try {
    const data = await api('GET', '/api/health');
    renderHealth(true);
    dom.poolCountBadge.textContent = String((data.stats && data.stats.total) || 0);
    return true;
  } catch {
    renderHealth(false);
    return false;
  }
}

async function findActiveXTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs && tabs[0];
  if (tab && tab.url && /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\//i.test(tab.url)) {
    return tab;
  }
  return null;
}

async function refreshPageContext() {
  let handle = '';
  let tweetUrl = '';
  try {
    const tab = await findActiveXTab();
    if (tab && tab.url) {
      handle = parseHandleFromTabUrl(tab.url);
      tweetUrl = parseStatusUrlFromTabUrl(tab.url);
    }
    if ((!handle || !tweetUrl) && tab && tab.id) {
      try {
        const resp = await chrome.tabs.sendMessage(tab.id, { type: 'OUTLIER_GET_PAGE_CONTEXT' });
        if (!handle && resp && resp.profileHandle) handle = resp.profileHandle;
        if (!tweetUrl && resp && resp.activeTweetUrl) tweetUrl = resp.activeTweetUrl;
      } catch {
        // Stale or non-injected tab
      }
    }
  } catch {
    // Ignore tab query error
  }
  state.detectedHandle = handle;
  state.activeTweetUrl = tweetUrl;
  if (handle) {
    dom.detectedProfileHandle.textContent = `@${handle}`;
    dom.detectedProfileBar.classList.remove('hidden');
  } else {
    dom.detectedProfileBar.classList.add('hidden');
  }
}

function showError(title, desc) {
  dom.errorTitle.textContent = title;
  dom.errorDesc.textContent = desc;
  dom.errorBanner.classList.remove('hidden');
}

function hideError() {
  dom.errorBanner.classList.add('hidden');
}

async function saveHit(hit, btnEl) {
  if (!hit || !hit.url) return;
  btnEl.disabled = true;
  btnEl.textContent = '收录中…';
  try {
    const res = await api('POST', '/api/outlier-check', {
      url: hit.url,
      title: hit.title,
      note: hit.summary,
      author: hit.author,
      handle: hit.handle,
      publishedAt: hit.publishedAt,
      statusId: hit.id,
      outlier: hit.outlier,
      skipRecheck: true,
      autoSave: true,
      source: '侧边栏扫主页',
    });
    state.savedUrls[hit.url] = true;
    btnEl.textContent = '✓ 已收进选题池';
    btnEl.className = 'btn btn-subtle btn-sm';
    showToast(res.message || '🔥 已收进选题池');
    checkHealth();
  } catch (err) {
    btnEl.disabled = false;
    btnEl.textContent = '🎯 收进选题池';
    showToast(`收录失败：${err.message}`);
  }
}

function renderProfileResult(data) {
  state.lastScan = data;
  dom.emptyState.classList.add('hidden');
  dom.profileResult.classList.remove('hidden');
  dom.profileResult.innerHTML = '';

  const p = data.profile || {};
  const handle = String(data.handle || p.screenName || '').replace(/^@+/, '');
  const hits = Array.isArray(data.hits) ? data.hits : [];
  const recent = Array.isArray(data.recentPosts) ? data.recentPosts : [];

  const summary = document.createElement('div');
  summary.className = 'summary-card';

  const top = document.createElement('div');
  top.className = 'summary-top';

  const left = document.createElement('div');
  const nameEl = document.createElement('strong');
  nameEl.className = 'author-name';
  nameEl.textContent = p.name || `@${handle}`;
  const linkEl = document.createElement('a');
  linkEl.className = 'author-handle';
  linkEl.href = `https://x.com/${handle}`;
  linkEl.target = '_blank';
  linkEl.rel = 'noopener noreferrer';
  linkEl.textContent = `@${handle} ↗`;
  left.appendChild(nameEl);
  left.appendChild(linkEl);

  const watchBtn = document.createElement('button');
  watchBtn.type = 'button';
  watchBtn.className = `btn btn-sm ${data.isWatched ? 'btn-subtle' : 'btn-amber'}`;
  watchBtn.textContent = data.isWatched ? '✓ 已在黑马池' : '+ 加入黑马池';
  watchBtn.addEventListener('click', async () => {
    watchBtn.disabled = true;
    try {
      if (state.lastScan.isWatched) {
        const res = await api('DELETE', `/api/watchlist/${encodeURIComponent(handle)}`);
        state.lastScan.isWatched = false;
        watchBtn.textContent = '+ 加入黑马池';
        watchBtn.className = 'btn btn-sm btn-amber';
        showToast(res.message);
      } else {
        const res = await api('POST', '/api/watchlist', { handle, name: p.name || handle, followers: p.followers || 0 });
        state.lastScan.isWatched = true;
        watchBtn.textContent = '✓ 已在黑马池';
        watchBtn.className = 'btn btn-sm btn-subtle';
        showToast(res.message);
      }
    } catch (err) {
      showToast(`操作失败：${err.message}`);
    } finally {
      watchBtn.disabled = false;
    }
  });

  top.appendChild(left);
  top.appendChild(watchBtn);

  const grid = document.createElement('div');
  grid.className = 'stats-grid';
  for (const [k, v] of [
    ['粉丝数', fmtFollowers(p.followers)],
    ['平时曝光(中位)', fmtViews(data.baselineViews)],
    ['命中爆款', `${data.hitCount || 0} 条`],
    ['已扫原帖', `${data.totalScanned || 0} 条`],
  ]) {
    const cell = document.createElement('div');
    cell.className = 'stat-cell';
    const sp = document.createElement('span');
    sp.textContent = k;
    const st = document.createElement('strong');
    st.textContent = v;
    cell.appendChild(sp);
    cell.appendChild(st);
    grid.appendChild(cell);
  }

  summary.appendChild(top);
  summary.appendChild(grid);
  dom.profileResult.appendChild(summary);

  if (data.warning) {
    const warnBox = document.createElement('div');
    warnBox.className = 'empty-state';
    warnBox.style.borderColor = 'rgba(245, 158, 11, 0.45)';
    warnBox.style.marginBottom = '8px';
    const warnText = document.createElement('div');
    warnText.textContent = `⚠️ ${data.warning}`;
    warnBox.appendChild(warnText);
    const retryBtn = document.createElement('button');
    retryBtn.type = 'button';
    retryBtn.className = 'btn btn-sm btn-subtle';
    retryBtn.style.marginTop = '6px';
    retryBtn.textContent = '🔄 重试完整扫主页';
    retryBtn.addEventListener('click', () => scanProfile(handle, { force: true }));
    warnBox.appendChild(retryBtn);
    dom.profileResult.appendChild(warnBox);
  }

  if (hits.length > 0) {
    const list = document.createElement('div');
    list.className = 'hit-list';
    for (const hit of hits) {
      const o = hit.outlier || {};
      const tier = o.tier || 'B';
      const card = document.createElement('div');
      card.className = `hit-card tier-${tier}`;

      const head = document.createElement('div');
      head.className = 'hit-head';
      const tag = document.createElement('span');
      tag.className = 'tier-tag';
      tag.textContent = o.badge || `${tier}级爆款`;
      const contrast = document.createElement('span');
      contrast.className = 'contrast';
      contrast.textContent =
        o.baselineViews > 0
          ? `平时 ${fmtViews(o.baselineViews)} → ${fmtViews(o.views)} (${fmtMult(o.spikeMultiple)})`
          : `${fmtFollowers(o.followers)} → ${fmtViews(o.views)} (${fmtMult(o.followerMultiple)})`;
      head.appendChild(tag);
      head.appendChild(contrast);

      const text = document.createElement('div');
      text.className = 'hit-text';
      text.textContent = hit.title || '(无文字摘要)';

      const actions = document.createElement('div');
      actions.className = 'hit-actions';

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      const already = Boolean(state.savedUrls[hit.url]);
      saveBtn.className = `btn btn-sm ${already ? 'btn-subtle' : 'btn-amber'}`;
      saveBtn.textContent = already ? '✓ 已收进选题池' : '🎯 收进选题池';
      saveBtn.disabled = already;
      saveBtn.addEventListener('click', () => saveHit(hit, saveBtn));
      actions.appendChild(saveBtn);

      if (hit.url) {
        const a = document.createElement('a');
        a.className = 'btn btn-sm btn-subtle';
        a.href = hit.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = '原帖 ↗';
        actions.appendChild(a);
      }

      card.appendChild(head);
      card.appendChild(text);
      card.appendChild(actions);
      list.appendChild(card);
    }
    dom.profileResult.appendChild(list);
  } else if (!data.timelineUnavailable) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = `已扫近期 ${data.totalScanned || 0} 条原帖，平时曝光中位数约 ${fmtViews(data.baselineViews)}，暂未发现超过阈值的起爆帖。`;
    dom.profileResult.appendChild(empty);
  }

  if (recent.length > 0) {
    const details = document.createElement('details');
    details.className = 'recent-details';
    const sum = document.createElement('summary');
    sum.textContent = `查看近期 ${Math.min(8, recent.length)} 条原帖曝光对照`;
    details.appendChild(sum);
    for (const item of recent.slice(0, 8)) {
      const row = document.createElement('div');
      row.className = 'recent-row';
      const v = document.createElement('span');
      v.className = 'v';
      v.textContent = fmtViews(item.views);
      const t = document.createElement('span');
      t.className = 't';
      t.textContent = item.title;
      row.appendChild(v);
      row.appendChild(t);
      details.appendChild(row);
    }
    dom.profileResult.appendChild(details);
  }
}

async function scanProfile(overrideHandle, { force = false } = {}) {
  await refreshPageContext();
  const raw = String(overrideHandle || dom.handleInput.value || state.detectedHandle || '').trim();
  if (!raw) {
    showError('请输入博主名', '输入 @博主名 或 x.com 主页链接后再点击「🔍 扫爆款」。');
    return;
  }
  if (state.scanning) return;
  state.scanning = true;
  dom.handleInput.value = raw.startsWith('@') || /^https?:/i.test(raw) ? raw : `@${raw}`;
  dom.scanBtn.disabled = true;
  hideError();
  dom.emptyState.classList.add('hidden');
  dom.loadingLabel.textContent = `正在扫描 ${raw} 主页并算清平时曝光基线…`;
  dom.loadingBox.classList.remove('hidden');

  try {
    const payload = { handle: raw, ...(force ? { force: true } : {}) };
    const cleanTarget = (parseHandleFromTabUrl(raw) || raw.replace(/^@+/, '').split(/[/?#\s]/)[0] || '').toLowerCase();
    const activeUrlHandle = parseHandleFromTabUrl(state.activeTweetUrl).toLowerCase();
    if (state.activeTweetUrl && (!cleanTarget || !activeUrlHandle || cleanTarget === activeUrlHandle)) {
      payload.fallbackStatusUrl = state.activeTweetUrl;
    }

    const data = await api('POST', '/api/scan-profile', payload);
    renderHealth(true);
    renderProfileResult(data);
    showToast(
      data.hitCount > 0
        ? `🔥 命中 ${data.hitCount} 条爆款！`
        : data.warning
          ? '已通过降级通道完成测算，稍后可重试'
          : `平时曝光约 ${fmtViews(data.baselineViews)}`
    );
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    if (msg.includes('Failed to fetch') || msg.includes('NetworkError')) {
      renderHealth(false);
      showError('无法连接本地服务 (127.0.0.1:4320)', '请先在终端运行 npm start 启动 X Outlier Radar。');
    } else {
      showError('扫描主页失败', msg);
    }
  } finally {
    state.scanning = false;
    dom.scanBtn.disabled = false;
    dom.loadingBox.classList.add('hidden');
  }
}

async function checkCurrentTweet() {
  dom.checkCurrentTweetBtn.disabled = true;
  hideError();
  dom.tweetResultBox.classList.add('hidden');
  try {
    const tab = await findActiveXTab();
    if (!tab) {
      showToast('请先切换到 x.com 页面再测推文');
      return;
    }
    let resp = null;
    try {
      resp = await chrome.tabs.sendMessage(tab.id, { type: 'OUTLIER_GRAB_VISIBLE_TWEET' });
    } catch {
      resp = null;
    }
    const payload = resp && resp.payload;
    const tweetUrl = (payload && payload.tweetUrl) || parseStatusUrlFromTabUrl(tab.url || '') || '';
    if (!tweetUrl) {
      showToast('未检测到当前页可见推文，请刷新 X 页面或点推文旁的「🎯 选题」');
      return;
    }
    const data = await api('POST', '/api/outlier-check', {
      url: tweetUrl,
      title: payload && payload.domHint && payload.domHint.title,
      domHint: payload && payload.domHint,
      autoSave: true,
      source: '侧边栏测推文',
    });
    const isHit = Boolean(data.outlier && data.outlier.hit);
    dom.tweetResultBox.className = `result-banner ${isHit ? 'is-hit' : 'is-saved'}`;
    dom.tweetResultBox.textContent = data.message || '已收进选题池';
    dom.tweetResultBox.classList.remove('hidden');
    showToast(data.message);
    checkHealth();
  } catch (err) {
    showError('检测推文失败', err && err.message ? err.message : String(err));
  } finally {
    dom.checkCurrentTweetBtn.disabled = false;
  }
}

async function loadPool() {
  try {
    const data = await api('GET', '/api/topics');
    const items = data.items || [];
    dom.poolCountBadge.textContent = String((data.stats && data.stats.total) || items.length);
    dom.poolList.innerHTML = '';
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = '选题池还是空的，去时间线点「🎯 选题」或扫任意博主主页吧。';
      dom.poolList.appendChild(empty);
      return;
    }
    for (const item of items.slice(0, 20)) {
      const o = item.outlier || {};
      const card = document.createElement('div');
      card.className = `hit-card ${o.tier ? `tier-${o.tier}` : ''}`;

      const head = document.createElement('div');
      head.className = 'hit-head';
      const tag = document.createElement('span');
      tag.className = 'tier-tag';
      tag.textContent = o.hit ? o.badge || `${o.tier}级` : '普通候选';
      const contrast = document.createElement('span');
      contrast.className = 'contrast';
      contrast.textContent = o.summaryLine || '';
      head.appendChild(tag);
      head.appendChild(contrast);

      const text = document.createElement('div');
      text.className = 'hit-text';
      text.textContent = item.title;

      const actions = document.createElement('div');
      actions.className = 'hit-actions';
      if (item.url) {
        const a = document.createElement('a');
        a.className = 'btn btn-sm btn-subtle';
        a.href = item.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = `@${item.handle || '原帖'} ↗`;
        actions.appendChild(a);
      }
      card.appendChild(head);
      card.appendChild(text);
      card.appendChild(actions);
      dom.poolList.appendChild(card);
    }
  } catch (err) {
    dom.poolList.innerHTML = '';
    const box = document.createElement('div');
    box.className = 'error-banner';
    box.textContent = `无法加载选题池：${err.message}`;
    dom.poolList.appendChild(box);
  }
}

function switchTab(tabName) {
  document.querySelectorAll('.tab-btn').forEach((b) => {
    b.classList.toggle('is-active', b.dataset.tab === tabName);
  });
  dom.scanView.classList.toggle('hidden', tabName !== 'scan');
  dom.poolView.classList.toggle('hidden', tabName !== 'pool');
  if (tabName === 'pool') loadPool();
}

function handleProfileScanRequest(record) {
  if (!record || !record.handle) return;
  if (record.requestedAt && record.requestedAt <= state.lastProcessedScanAt) return;
  if (record.requestedAt) state.lastProcessedScanAt = record.requestedAt;

  switchTab('scan');
  dom.handleInput.value = `@${String(record.handle).replace(/^@+/, '')}`;
  if (record.autoScan) {
    try {
      getSessionStorage().set({ latestProfileScan: { ...record, autoScan: false } }).catch(() => {});
    } catch {}
    scanProfile(record.handle);
  }
}

// Event Listeners
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

dom.healthPill.addEventListener('click', async () => {
  const ok = await checkHealth();
  showToast(ok ? '本地雷达服务在线 (127.0.0.1:4320)' : '未连接，请先运行 npm start');
});

dom.scanCurrentProfileBtn.addEventListener('click', () => {
  if (state.detectedHandle) scanProfile(state.detectedHandle);
});
dom.scanBtn.addEventListener('click', () => scanProfile());
dom.handleInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    scanProfile();
  }
});
dom.checkCurrentTweetBtn.addEventListener('click', checkCurrentTweet);
dom.refreshPoolBtn.addEventListener('click', loadPool);

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === 'OUTLIER_PROFILE_SCAN_REQUESTED' && msg.payload) {
    handleProfileScanRequest(msg.payload);
  }
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'session' && areaName !== 'local') return;
  if (changes.latestProfileScan && changes.latestProfileScan.newValue) {
    const val = changes.latestProfileScan.newValue;
    if (val.autoScan) handleProfileScanRequest(val);
  }
});

async function init() {
  await checkHealth();
  await refreshPageContext();
  try {
    const res = await getSessionStorage().get(['latestProfileScan']);
    const latest = res && res.latestProfileScan;
    if (latest && latest.handle && latest.autoScan && Date.now() - (latest.requestedAt || 0) < 5 * 60 * 1000) {
      handleProfileScanRequest(latest);
    }
  } catch {}
}

init();
