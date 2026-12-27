'use strict';

const state = {
  filter: 'all',
  query: '',
  topics: [],
  stats: {},
  watchlist: [],
  config: null,
  lastProfileScan: null,
  savedUrls: new Set(),
};

const $ = (id) => document.getElementById(id);

const dom = {
  healthBadge: $('healthBadge'),
  healthLabel: $('healthLabel'),
  toggleConfigBtn: $('toggleConfigBtn'),
  configDrawer: $('configDrawer'),
  resetConfigBtn: $('resetConfigBtn'),
  saveConfigBtn: $('saveConfigBtn'),
  exportMdBtn: $('exportMdBtn'),
  cfgMaxFollowers: $('cfgMaxFollowers'),
  cfgMinViews: $('cfgMinViews'),
  cfgSuperViews: $('cfgSuperViews'),
  cfgMinSpikeMultiple: $('cfgMinSpikeMultiple'),
  cfgMinSpikeViews: $('cfgMinSpikeViews'),
  statTotal: $('statTotal'),
  statHits: $('statHits'),
  statTierBreakdown: $('statTierBreakdown'),
  statPicked: $('statPicked'),
  statWatchlist: $('statWatchlist'),
  tweetUrlInput: $('tweetUrlInput'),
  checkTweetBtn: $('checkTweetBtn'),
  autoSaveTweetCheck: $('autoSaveTweetCheck'),
  tweetCheckResult: $('tweetCheckResult'),
  profileHandleInput: $('profileHandleInput'),
  scanProfileBtn: $('scanProfileBtn'),
  profileScanEmptyHint: $('profileScanEmptyHint'),
  profileResultSection: $('profileResultSection'),
  profileBanner: $('profileBanner'),
  profileHitsGrid: $('profileHitsGrid'),
  profileRecentDetails: $('profileRecentDetails'),
  profileRecentSummary: $('profileRecentSummary'),
  profileRecentTable: $('profileRecentTable'),
  topicFilters: $('topicFilters'),
  topicSearchInput: $('topicSearchInput'),
  topicsList: $('topicsList'),
  watchHandleInput: $('watchHandleInput'),
  addWatchBtn: $('addWatchBtn'),
  scanAllWatchBtn: $('scanAllWatchBtn'),
  watchlistItems: $('watchlistItems'),
  toast: $('toast'),
};

let toastTimer = null;
function showToast(msg, ms = 3000) {
  dom.toast.textContent = String(msg || '');
  dom.toast.classList.remove('hidden');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => dom.toast.classList.add('hidden'), ms);
}

function fmtCount(n) {
  const num = Number(n || 0);
  if (!Number.isFinite(num) || num <= 0) return '0';
  if (num >= 100000000) return `${(num / 100000000).toFixed(1).replace(/\.0$/, '')}亿`;
  if (num >= 10000) return `${(num / 10000).toFixed(1).replace(/\.0$/, '')}万`;
  return Math.round(num).toLocaleString('en-US');
}

function fmtMult(n) {
  const num = Number(n || 0);
  if (!Number.isFinite(num) || num <= 0) return '';
  return `${num >= 20 ? Math.round(num) : num.toFixed(1).replace(/\.0$/, '')}x`;
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function api(method, url, body) {
  const opts = { method, headers: { Accept: 'application/json' } };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || data.message || `HTTP ${res.status}`);
  }
  return data;
}

function renderStats() {
  const s = state.stats || {};
  dom.statTotal.textContent = String(s.total || 0);
  dom.statHits.textContent = String(s.outlierHits || 0);
  dom.statTierBreakdown.textContent = `S级 ${s.tierS || 0} · A级 ${s.tierA || 0} · B级 ${s.tierB || 0}`;
  dom.statPicked.textContent = String(s.picked || 0);
  dom.statWatchlist.textContent = String(state.watchlist.length || 0);
}

async function loadConfig() {
  const data = await api('GET', '/api/config');
  state.config = data.config;
  dom.cfgMaxFollowers.value = data.config.maxFollowers;
  dom.cfgMinViews.value = data.config.minViews;
  dom.cfgSuperViews.value = data.config.superViews;
  dom.cfgMinSpikeMultiple.value = data.config.minSpikeMultiple;
  dom.cfgMinSpikeViews.value = data.config.minSpikeViews;
}

async function loadTopics() {
  const params = new URLSearchParams();
  if (state.filter) params.set('filter', state.filter);
  if (state.query) params.set('q', state.query);
  const data = await api('GET', `/api/topics?${params.toString()}`);
  state.topics = data.items || [];
  state.stats = data.stats || {};
  state.savedUrls = new Set(state.topics.map((x) => x.url).filter(Boolean));
  renderStats();
  renderTopics();
}

async function loadWatchlist() {
  const data = await api('GET', '/api/watchlist');
  state.watchlist = data.handles || [];
  renderStats();
  renderWatchlist();
}

function buildTierBadge(outlier) {
  if (!outlier || !outlier.hit) {
    return '<span class="tier-pill tier-none">普通候选</span>';
  }
  const t = outlier.tier || 'B';
  const label = outlier.badge || `${t}级爆款`;
  return `<span class="tier-pill tier-${esc(t)}">${esc(label)} · ${outlier.outlierScore || 0}分</span>`;
}

function renderTopics() {
  if (!state.topics.length) {
    dom.topicsList.innerHTML = `
      <div class="empty-box">
        <strong>还没有收入选题</strong>
        在上方粘贴一条低粉高曝光推文，或扫任意博主主页爆款，也可以用 Chrome 插件在 X 时间线一键点「🎯 选题」自动收入这里。
      </div>
    `;
    return;
  }

  dom.topicsList.innerHTML = state.topics
    .map((item) => {
      const o = item.outlier || {};
      const handleStr = item.handle ? `@${item.handle}` : item.author || '未知博主';
      const summaryLine = o.summaryLine || (o.views > 0 ? `${fmtCount(o.followers)}粉 · ${fmtCount(o.views)}播` : '');
      const statusOptions = [
        ['new', '待评估'],
        ['picked', '🎯 待实测'],
        ['done', '✅ 已发布'],
        ['archived', '归档'],
      ]
        .map(([val, text]) => `<option value="${val}" ${item.status === val ? 'selected' : ''}>${text}</option>`)
        .join('');

      return `
        <article class="topic-row ${o.hit ? 'is-hit' : ''}" data-topic-id="${esc(item.id)}">
          <div class="topic-top">
            <div class="topic-badges">
              ${buildTierBadge(o)}
              <a class="topic-author" href="https://x.com/${esc(item.handle || '')}" target="_blank" rel="noopener noreferrer">${esc(handleStr)}</a>
              <span class="contrast-label">${esc(summaryLine)}</span>
            </div>
            <span class="muted">${esc(item.source || '')}</span>
          </div>
          <div class="topic-title">${esc(item.title)}</div>
          ${item.note && item.note !== item.title ? `<div class="topic-note">${esc(item.note)}</div>` : ''}
          <div class="topic-foot">
            <div class="hit-meta">
              ${o.likes ? `<span>赞 ${fmtCount(o.likes)}</span>` : ''}
              ${o.bookmarks ? `<span>藏 ${fmtCount(o.bookmarks)}</span>` : ''}
              ${item.publishedAt ? `<span>发帖 ${esc(item.publishedAt.slice(0, 10))}</span>` : ''}
            </div>
            <div class="topic-actions">
              <select class="status-select" data-action="status" data-id="${esc(item.id)}">${statusOptions}</select>
              <button type="button" class="btn btn-sm btn-ghost" data-action="copy-topic" data-id="${esc(item.id)}">📋 复制选题</button>
              ${item.url ? `<a class="btn btn-sm btn-ghost" href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">原帖 ↗</a>` : ''}
              <button type="button" class="btn btn-sm btn-danger" data-action="delete-topic" data-id="${esc(item.id)}">删除</button>
            </div>
          </div>
        </article>
      `;
    })
    .join('');
}

function renderWatchlist() {
  if (!state.watchlist.length) {
    dom.watchlistItems.innerHTML = `
      <div class="empty-box">
        <strong>观察池为空</strong>
        扫主页时点「+ 加入黑马观察池」，或在上方输入 @博主名，随时一键批量巡检。
      </div>
    `;
    return;
  }

  dom.watchlistItems.innerHTML = state.watchlist
    .map((w) => {
      const meta = [];
      if (w.followers > 0) meta.push(`${fmtCount(w.followers)}粉`);
      if (w.lastBaselineViews > 0) meta.push(`平时 ${fmtCount(w.lastBaselineViews)}播`);
      if (w.lastHitCount > 0) meta.push(`上次命中 ${w.lastHitCount} 条`);
      const metaStr = meta.length ? meta.join(' · ') : '尚未巡检';
      return `
        <div class="watch-card">
          <div class="watch-top">
            <a class="watch-handle" href="https://x.com/${esc(w.handle)}" target="_blank" rel="noopener noreferrer">@${esc(w.handle)}</a>
            <span class="watch-meta">${esc(metaStr)}</span>
          </div>
          <div class="watch-actions">
            <button type="button" class="btn btn-sm btn-ghost" data-watch-scan="${esc(w.handle)}">🔍 立即扫描</button>
            <button type="button" class="btn btn-sm btn-danger" data-watch-remove="${esc(w.handle)}">移出</button>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderProfileScan(data) {
  state.lastProfileScan = data;
  dom.profileScanEmptyHint.classList.add('hidden');
  dom.profileResultSection.classList.remove('hidden');

  const p = data.profile || {};
  const handle = data.handle || p.screenName || '';
  const avatarHtml = p.avatarUrl
    ? `<img class="profile-avatar" src="${esc(p.avatarUrl)}" alt="@${esc(handle)}" />`
    : `<div class="profile-avatar" style="display:flex;align-items:center;justify-content:center;font-weight:700">@</div>`;

  dom.profileBanner.innerHTML = `
    <div class="profile-id">
      ${avatarHtml}
      <div>
        <div class="profile-name-row">
          <strong>${esc(p.name || `@${handle}`)}</strong>
          <a class="profile-handle-link" href="https://x.com/${esc(handle)}" target="_blank" rel="noopener noreferrer">@${esc(handle)} ↗</a>
          <button type="button" class="btn btn-sm ${data.isWatched ? 'btn-ghost' : 'btn-amber'}" id="toggleWatchScannedBtn">
            ${data.isWatched ? '✓ 已在黑马观察池' : '+ 加入黑马观察池'}
          </button>
        </div>
        <p class="muted">${esc((p.description || '').slice(0, 120) || `已自动过滤 ${data.filteredNonOriginal || 0} 条回复与异主转推`)}</p>
      </div>
    </div>
    <div class="profile-metrics">
      <div class="metric-chip"><span>粉丝数</span><strong>${fmtCount(p.followers)}粉</strong></div>
      <div class="metric-chip"><span>平时中位曝光</span><strong>${fmtCount(data.baselineViews)}播</strong></div>
      <div class="metric-chip is-amber"><span>命中爆款帖</span><strong>${data.hitCount || 0} 条</strong></div>
      <div class="metric-chip"><span>已扫原帖</span><strong>${data.totalScanned || 0} 条</strong></div>
    </div>
  `;

  const toggleBtn = $('toggleWatchScannedBtn');
  if (toggleBtn) {
    toggleBtn.addEventListener('click', async () => {
      toggleBtn.disabled = true;
      try {
        if (state.lastProfileScan.isWatched) {
          const res = await api('DELETE', `/api/watchlist/${encodeURIComponent(handle)}`);
          state.lastProfileScan.isWatched = false;
          showToast(res.message);
        } else {
          const res = await api('POST', '/api/watchlist', {
            handle,
            name: p.name || handle,
            followers: p.followers || 0,
          });
          state.lastProfileScan.isWatched = true;
          showToast(res.message);
        }
        await loadWatchlist();
        renderProfileScan(state.lastProfileScan);
      } catch (err) {
        showToast(`操作失败：${err.message}`);
      } finally {
        toggleBtn.disabled = false;
      }
    });
  }

  const hits = data.hits || [];
  const warningHtml = data.warning
    ? `<div class="empty-box" style="grid-column: 1 / -1; border-color: rgba(245, 158, 11, 0.45);"><strong>⚠️ 上游降级提示</strong>${esc(data.warning)}</div>`
    : '';
  if (!hits.length) {
    dom.profileHitsGrid.innerHTML = data.timelineUnavailable
      ? warningHtml
      : `
      ${warningHtml}
      <div class="empty-box" style="grid-column: 1 / -1;">
        <strong>近期 ${data.totalScanned || 0} 条原帖暂未触发爆款起爆阈值</strong>
        平时中位数曝光约 ${fmtCount(data.baselineViews)}播（已自动剔除 ${data.filteredNonOriginal || 0} 条回复/转推）。你可以展开下方原帖对照查看具体数据。
      </div>
    `;
  } else {
    dom.profileHitsGrid.innerHTML =
      warningHtml +
      hits
      .map((hit, idx) => {
        const o = hit.outlier || {};
        const tier = o.tier || 'B';
        const isSaved = state.savedUrls.has(hit.url);
        const contrast =
          o.baselineViews > 0
            ? `平时 ${fmtCount(o.baselineViews)} → 这条 ${fmtCount(o.views)}播（${fmtMult(o.spikeMultiple)}）`
            : `${fmtCount(o.followers)}粉 → ${fmtCount(o.views)}播（${fmtMult(o.followerMultiple)}）`;
        return `
          <article class="hit-card tier-${esc(tier)}">
            <div class="hit-head">
              ${buildTierBadge(o)}
              <span class="contrast-label">${esc(contrast)}</span>
            </div>
            <div class="hit-title">${esc(hit.title)}</div>
            <div class="hit-meta">
              <span>曝光 ${fmtCount(hit.views)}</span>
              <span>赞 ${fmtCount(hit.likes)}</span>
              <span>藏 ${fmtCount(hit.bookmarks)}</span>
              ${hit.publishedAt ? `<span>${esc(hit.publishedAt.slice(0, 10))}</span>` : ''}
            </div>
            <div class="hit-actions">
              <button type="button" class="btn btn-sm ${isSaved ? 'btn-ghost' : 'btn-amber'}" data-save-hit="${idx}" ${isSaved ? 'disabled' : ''}>
                ${isSaved ? '✓ 已收进选题池' : '🎯 收进选题池'}
              </button>
              <a class="btn btn-sm btn-ghost" href="${esc(hit.url)}" target="_blank" rel="noopener noreferrer">看原帖 ↗</a>
            </div>
          </article>
        `;
      })
      .join('');
  }

  const recent = data.recentPosts || [];
  dom.profileRecentSummary.textContent = `查看近期 ${Math.min(12, recent.length)} 条原帖曝光基线对照（已剔除回复和异主转推）`;
  dom.profileRecentTable.innerHTML = recent
    .slice(0, 12)
    .map((pItem) => {
      const hitClass = pItem.outlier?.hit ? 'is-hit' : '';
      return `
        <div class="recent-row ${hitClass}">
          <span class="recent-views">${pItem.outlier?.hit ? '🔥 ' : ''}${fmtCount(pItem.views)}播</span>
          <span class="recent-text">${esc(pItem.title)}</span>
          <a class="recent-link" href="${esc(pItem.url)}" target="_blank" rel="noopener noreferrer">原帖 ↗</a>
        </div>
      `;
    })
    .join('');
}

async function handleCheckTweet() {
  const url = dom.tweetUrlInput.value.trim();
  if (!url) {
    showToast('请先粘贴一条 X 推文链接');
    dom.tweetUrlInput.focus();
    return;
  }
  dom.checkTweetBtn.disabled = true;
  dom.checkTweetBtn.textContent = '测算中…';
  try {
    const res = await api('POST', '/api/outlier-check', {
      url,
      autoSave: dom.autoSaveTweetCheck.checked,
      source: '本地看板检测',
    });
    const isHit = Boolean(res.outlier?.hit);
    dom.tweetCheckResult.className = `result-box ${isHit ? 'is-hit' : 'is-miss'}`;
    dom.tweetCheckResult.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        ${buildTierBadge(res.outlier)}
        <a class="topic-author" href="${esc(res.url)}" target="_blank" rel="noopener noreferrer">@${esc(res.handle || '原帖')} ↗</a>
      </div>
      <strong>${esc(res.message)}</strong>
      <div class="muted">${esc(res.title)}</div>
    `;
    dom.tweetCheckResult.classList.remove('hidden');
    if (res.saved) {
      await loadTopics();
    }
    showToast(res.message);
  } catch (err) {
    dom.tweetCheckResult.className = 'result-box is-error';
    dom.tweetCheckResult.textContent = `检测失败：${err.message}`;
    dom.tweetCheckResult.classList.remove('hidden');
  } finally {
    dom.checkTweetBtn.disabled = false;
    dom.checkTweetBtn.textContent = '检测并入池';
  }
}

async function handleScanProfile(overrideHandle) {
  const handle = String(overrideHandle || dom.profileHandleInput.value || '').trim();
  if (!handle) {
    showToast('请输入 @博主名 或 X 主页链接');
    dom.profileHandleInput.focus();
    return;
  }
  dom.profileHandleInput.value = handle.startsWith('@') || /^https?:/i.test(handle) ? handle : `@${handle}`;
  dom.scanProfileBtn.disabled = true;
  dom.scanProfileBtn.textContent = '扫描中…';
  try {
    const data = await api('POST', '/api/scan-profile', { handle });
    renderProfileScan(data);
    showToast(
      data.hitCount > 0
        ? `🔥 扫出 @${data.handle} 的 ${data.hitCount} 条起爆爆款！`
        : `扫描完成：@${data.handle} 平时曝光中位数约 ${fmtCount(data.baselineViews)}播`,
    );
  } catch (err) {
    showToast(`扫描失败：${err.message}`, 4000);
  } finally {
    dom.scanProfileBtn.disabled = false;
    dom.scanProfileBtn.textContent = '🔍 扫主页爆款';
  }
}

// Event Listeners
dom.toggleConfigBtn.addEventListener('click', () => {
  dom.configDrawer.classList.toggle('hidden');
});

dom.saveConfigBtn.addEventListener('click', async () => {
  dom.saveConfigBtn.disabled = true;
  try {
    const res = await api('POST', '/api/config', {
      maxFollowers: Number(dom.cfgMaxFollowers.value),
      minViews: Number(dom.cfgMinViews.value),
      superViews: Number(dom.cfgSuperViews.value),
      minSpikeMultiple: Number(dom.cfgMinSpikeMultiple.value),
      minSpikeViews: Number(dom.cfgMinSpikeViews.value),
    });
    state.config = res.config;
    showToast('判定阈值已保存');
  } catch (err) {
    showToast(`保存失败：${err.message}`);
  } finally {
    dom.saveConfigBtn.disabled = false;
  }
});

dom.resetConfigBtn.addEventListener('click', async () => {
  try {
    const res = await api('POST', '/api/config', {
      maxFollowers: 3000,
      minViews: 30000,
      superViews: 300000,
      minSpikeMultiple: 10,
      minSpikeViews: 10000,
    });
    state.config = res.config;
    await loadConfig();
    showToast('已恢复默认低粉爆赞阈值');
  } catch (err) {
    showToast(`重置失败：${err.message}`);
  }
});

dom.exportMdBtn.addEventListener('click', async () => {
  try {
    const res = await fetch(`/api/topics/export?format=md&filter=${encodeURIComponent(state.filter)}`);
    const md = await res.text();
    await navigator.clipboard.writeText(md);
    showToast('已复制 Markdown 选题表到剪贴板');
  } catch {
    window.open(`/api/topics/export?format=md&filter=${encodeURIComponent(state.filter)}&download=1`, '_blank');
  }
});

dom.checkTweetBtn.addEventListener('click', handleCheckTweet);
dom.tweetUrlInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') handleCheckTweet();
});

dom.scanProfileBtn.addEventListener('click', () => handleScanProfile());
dom.profileHandleInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') handleScanProfile();
});

document.querySelectorAll('[data-quick-handle]').forEach((btn) => {
  btn.addEventListener('click', () => handleScanProfile(btn.dataset.quickHandle));
});

dom.profileHitsGrid.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-save-hit]');
  if (!btn || !state.lastProfileScan) return;
  const hit = (state.lastProfileScan.hits || [])[Number(btn.dataset.saveHit)];
  if (!hit) return;
  btn.disabled = true;
  btn.textContent = '收录中…';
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
      source: '主页扫爆款',
    });
    btn.textContent = '✓ 已收进选题池';
    btn.className = 'btn btn-sm btn-ghost';
    showToast(res.message);
    await loadTopics();
  } catch (err) {
    btn.disabled = false;
    btn.textContent = '🎯 收进选题池';
    showToast(`收录失败：${err.message}`);
  }
});

dom.topicFilters.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-filter]');
  if (!btn) return;
  state.filter = btn.dataset.filter;
  dom.topicFilters.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('is-active', b === btn));
  loadTopics();
});

let searchTimer = null;
dom.topicSearchInput.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.query = dom.topicSearchInput.value.trim();
    loadTopics();
  }, 180);
});

dom.topicsList.addEventListener('change', async (e) => {
  const sel = e.target.closest('[data-action="status"]');
  if (!sel) return;
  try {
    await api('PATCH', `/api/topics/${encodeURIComponent(sel.dataset.id)}`, { status: sel.value });
    showToast('选题状态已更新');
    await loadTopics();
  } catch (err) {
    showToast(`更新失败：${err.message}`);
  }
});

dom.topicsList.addEventListener('click', async (e) => {
  const delBtn = e.target.closest('[data-action="delete-topic"]');
  if (delBtn) {
    try {
      await api('DELETE', `/api/topics/${encodeURIComponent(delBtn.dataset.id)}`);
      showToast('已删除该选题');
      await loadTopics();
    } catch (err) {
      showToast(`删除失败：${err.message}`);
    }
    return;
  }

  const copyBtn = e.target.closest('[data-action="copy-topic"]');
  if (copyBtn) {
    const item = state.topics.find((x) => x.id === copyBtn.dataset.id);
    if (!item) return;
    const o = item.outlier || {};
    const text = [
      `## 选题：${item.title}`,
      `- 博主：${item.handle ? '@' + item.handle : item.author || '未知'}`,
      `- 数据：${o.summaryLine || '暂无'}`,
      `- 原帖：${item.url || ''}`,
      item.note ? `- 摘要：${item.note}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      showToast('已复制单条选题卡片');
    } catch {
      showToast('复制失败，请手动复制');
    }
  }
});

async function handleAddWatch() {
  const handle = dom.watchHandleInput.value.trim();
  if (!handle) return;
  dom.addWatchBtn.disabled = true;
  try {
    const res = await api('POST', '/api/watchlist', { handle });
    dom.watchHandleInput.value = '';
    showToast(res.message);
    await loadWatchlist();
  } catch (err) {
    showToast(`添加失败：${err.message}`);
  } finally {
    dom.addWatchBtn.disabled = false;
  }
}

dom.addWatchBtn.addEventListener('click', handleAddWatch);
dom.watchHandleInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') handleAddWatch();
});

dom.watchlistItems.addEventListener('click', async (e) => {
  const scanBtn = e.target.closest('[data-watch-scan]');
  if (scanBtn) {
    handleScanProfile(scanBtn.dataset.watchScan);
    return;
  }
  const remBtn = e.target.closest('[data-watch-remove]');
  if (remBtn) {
    try {
      const res = await api('DELETE', `/api/watchlist/${encodeURIComponent(remBtn.dataset.watchRemove)}`);
      showToast(res.message);
      await loadWatchlist();
    } catch (err) {
      showToast(`移出失败：${err.message}`);
    }
  }
});

dom.scanAllWatchBtn.addEventListener('click', async () => {
  if (!state.watchlist.length) {
    showToast('请先添加至少 1 位观察博主');
    return;
  }
  dom.scanAllWatchBtn.disabled = true;
  dom.scanAllWatchBtn.textContent = '巡检中…';
  try {
    const res = await api('POST', '/api/watchlist/scan-all', { autoSaveHits: true });
    showToast(res.message, 4200);
    await Promise.all([loadWatchlist(), loadTopics()]);
  } catch (err) {
    showToast(`巡检失败：${err.message}`);
  } finally {
    dom.scanAllWatchBtn.disabled = false;
    dom.scanAllWatchBtn.textContent = '⚡ 一键批量巡检';
  }
});

async function bootstrap() {
  try {
    await Promise.all([loadConfig(), loadTopics(), loadWatchlist()]);
    const params = new URLSearchParams(window.location.search);
    const scanHandle = params.get('scan');
    if (scanHandle) {
      await handleScanProfile(scanHandle);
    }
  } catch (err) {
    dom.healthLabel.textContent = '服务连接异常';
    showToast(`初始化失败：${err.message}`);
  }
}

bootstrap();
