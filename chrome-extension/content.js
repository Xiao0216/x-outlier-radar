(() => {
  'use strict';

  const DASHBOARD_URL = 'http://127.0.0.1:4320';
  const INJECTED_ATTR = 'data-xor-injected';
  const WRAP_CLASS = 'xor-btn-wrap';
  const TOPIC_BTN_CLASS = 'xor-topic-btn';
  const PROFILE_INLINE_ID = 'xor-profile-scan-btn';
  const PROFILE_FAB_ID = 'xor-profile-scan-fab';
  const TOAST_ID = 'xor-page-toast';

  const RESERVED_PROFILE_PATHS = new Set([
    'home',
    'explore',
    'notifications',
    'messages',
    'bookmarks',
    'lists',
    'communities',
    'settings',
    'search',
    'compose',
    'intent',
    'hashtag',
    'login',
    'signup',
    'i',
    'tos',
    'privacy',
    'jobs',
    'grok',
    'premium',
    'status',
    'statuses',
    'article',
  ]);

  let scanScheduled = false;
  let pageToastTimer = null;

  function isElementVisible(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function syncThemeAttribute() {
    const bg = getComputedStyle(document.body || document.documentElement).backgroundColor || '';
    const m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    let isDark = false;
    if (m) {
      const lum = 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
      isDark = lum < 128;
    }
    document.documentElement.setAttribute('data-xor-theme', isDark ? 'dark' : 'light');
  }

  function normalizeStatusUrl(rawUrl) {
    try {
      const u = new URL(rawUrl, window.location.origin);
      if (!/^(?:www\.|mobile\.)?(?:x|twitter)\.com$/i.test(u.hostname)) return '';
      const m = u.pathname.match(/^\/([A-Za-z0-9_]+)\/(status|statuses|article)\/(\d+)/i);
      if (m) return `https://x.com/${m[1]}/status/${m[3]}`;
      const iMatch = u.pathname.match(/^\/i\/(?:web\/)?(status|article)\/(\d+)/i);
      if (iMatch) return `https://x.com/i/status/${iMatch[2]}`;
    } catch (_err) {
      // Ignore invalid URL
    }
    return '';
  }

  function detectProfileHandleFromUrl(urlStr) {
    try {
      const u = new URL(urlStr || window.location.href);
      if (!/^(?:www\.|mobile\.)?(?:x|twitter)\.com$/i.test(u.hostname)) return '';
      const m = u.pathname.match(/^\/([A-Za-z0-9_]{1,30})(?:\/(with_replies|highlights|articles|media|likes))?\/?$/);
      if (!m || !m[1]) return '';
      const handle = m[1];
      if (RESERVED_PROFILE_PATHS.has(handle.toLowerCase())) return '';
      return handle;
    } catch (_err) {
      return '';
    }
  }

  function detectAuthorHandleFromUrl(urlStr) {
    const profileHandle = detectProfileHandleFromUrl(urlStr);
    if (profileHandle) return profileHandle;
    try {
      const u = new URL(urlStr || window.location.href);
      if (!/^(?:www\.|mobile\.)?(?:x|twitter)\.com$/i.test(u.hostname)) return '';
      const m = u.pathname.match(/^\/([A-Za-z0-9_]{1,30})\/(?:status|statuses|articles?)\/[^/?#]+/i);
      if (!m || !m[1]) return '';
      if (RESERVED_PROFILE_PATHS.has(m[1].toLowerCase())) return '';
      return m[1];
    } catch (_err) {
      return '';
    }
  }

  function parseCompactNumber(raw) {
    if (raw == null) return 0;
    const s = String(raw).replace(/,/g, '').trim();
    if (!s) return 0;
    const m = s.match(/(\d+(?:\.\d+)?)\s*(亿|万|[kKmMwWbB])?/);
    if (!m) return 0;
    const base = Number(m[1]);
    if (!Number.isFinite(base) || base <= 0) return 0;
    const unit = (m[2] || '').toLowerCase();
    let mult = 1;
    if (unit === '亿') mult = 100000000;
    else if (unit === '万' || unit === 'w') mult = 10000;
    else if (unit === 'k') mult = 1000;
    else if (unit === 'm') mult = 1000000;
    else if (unit === 'b') mult = 1000000000;
    const val = Math.round(base * mult);
    return Number.isFinite(val) && val > 0 ? val : 0;
  }

  function isInsideNestedQuoteCard(el, container, primaryUserNameEl) {
    if (!el || !container) return false;
    const quoteAncestor = el.closest('[data-testid="quoteTweet"], div[role="link"][tabindex="0"]');
    if (quoteAncestor && quoteAncestor !== container && container.contains(quoteAncestor)) {
      if (!primaryUserNameEl || !quoteAncestor.contains(primaryUserNameEl)) {
        return true;
      }
    }
    return false;
  }

  function extractMetricCount(container, selectors, primaryUserNameEl) {
    for (const sel of selectors) {
      const nodes = container.querySelectorAll(sel);
      for (const el of nodes) {
        if (isInsideNestedQuoteCard(el, container, primaryUserNameEl)) continue;
        const label = el.getAttribute('aria-label') || '';
        const text = (el.textContent || '').trim();
        const fromLabel = parseCompactNumber(label);
        if (fromLabel > 0) return fromLabel;
        const fromText = parseCompactNumber(text);
        if (fromText > 0) return fromText;
      }
    }
    return 0;
  }

  /**
   * Compatible with XpandMax and similar X follower badge extensions.
   * Reads visible follower count badge around tweet author header as domHint fallback.
   */
  function extractXpandMaxFollowers(container, primaryUserNameEl) {
    if (!container) return 0;

    const hintNodes = container.querySelectorAll(
      '[class*="xpand" i], [id*="xpand" i], [class*="follower" i], [data-xpand], [title*="粉丝"], [title*="follower" i], [aria-label*="粉丝"], [aria-label*="follower" i]',
    );
    for (const node of hintNodes) {
      if (isInsideNestedQuoteCard(node, container, primaryUserNameEl)) continue;
      if (node.closest('[data-testid="tweetText"]')) continue;
      const raw = `${node.getAttribute('aria-label') || ''} ${node.getAttribute('title') || ''} ${node.textContent || ''}`;
      const match =
        raw.match(/(\d[\d,.]*\s*(?:亿|万|[kKmMwW])?)\s*(?:粉丝|关注者|followers?|粉)/i) ||
        raw.match(/(?:粉丝|关注者|followers?)\s*[:：]?\s*(\d[\d,.]*\s*(?:亿|万|[kKmMwW])?)/i);
      const parsed = parseCompactNumber(match ? match[1] : raw);
      if (parsed > 0 && parsed <= 500000000) return parsed;
    }

    const headerScope =
      (primaryUserNameEl && primaryUserNameEl.parentElement && primaryUserNameEl.parentElement.parentElement) ||
      primaryUserNameEl;
    if (headerScope && container.contains(headerScope)) {
      const spans = headerScope.querySelectorAll('span, div, a');
      for (const el of spans) {
        if (el.closest('[data-testid="tweetText"]')) continue;
        if (isInsideNestedQuoteCard(el, container, primaryUserNameEl)) continue;
        if (el.children.length > 3) continue;
        const txt = (el.textContent || '').trim();
        if (!txt || txt.length > 48) continue;
        const m =
          txt.match(/(\d[\d,.]*\s*(?:亿|万|[kKmMwW])?)\s*(?:粉丝|关注者|followers?|粉)/i) ||
          txt.match(/(?:粉丝|关注者|followers?)\s*[:：]?\s*(\d[\d,.]*\s*(?:亿|万|[kKmMwW])?)/i);
        if (m && m[1]) {
          const parsed = parseCompactNumber(m[1]);
          if (parsed > 0 && parsed <= 500000000) return parsed;
        }
      }
    }

    return 0;
  }

  function extractTweetCore(container) {
    const primaryUserNameEl = container.querySelector('[data-testid="User-Name"]') || null;
    let tweetUrl = '';

    const timeLink = container.querySelector('a time')?.closest('a');
    if (timeLink && timeLink.href && !isInsideNestedQuoteCard(timeLink, container, primaryUserNameEl)) {
      tweetUrl = normalizeStatusUrl(timeLink.href);
    }
    if (!tweetUrl) {
      const statusLinks = container.querySelectorAll('a[href*="/status/"], a[href*="/article/"]');
      for (const a of statusLinks) {
        if (isInsideNestedQuoteCard(a, container, primaryUserNameEl)) continue;
        const norm = normalizeStatusUrl(a.href);
        if (norm) {
          tweetUrl = norm;
          break;
        }
      }
    }
    if (!tweetUrl) {
      tweetUrl = normalizeStatusUrl(window.location.href);
    }

    let authorHandle = '';
    let authorName = '';
    if (primaryUserNameEl) {
      const spans = Array.from(primaryUserNameEl.querySelectorAll('span'))
        .map((s) => (s.textContent || '').trim())
        .filter(Boolean);
      const handleSpan = spans.find((t) => /^@[A-Za-z0-9_]{1,30}$/.test(t));
      if (handleSpan) authorHandle = handleSpan.slice(1);
      authorName = spans.find((t) => t !== handleSpan && t !== '·') || '';
    }
    if (!authorHandle && tweetUrl) {
      const m = tweetUrl.match(/x\.com\/([A-Za-z0-9_]+)\/status\//i);
      if (m && m[1] !== 'i') authorHandle = m[1];
    }

    const articleTitleEl = container.querySelector('[data-testid="twitter-article-title"]');
    const tweetTextEl = container.querySelector('[data-testid="tweetText"]');
    const rawText = [
      articleTitleEl ? (articleTitleEl.textContent || '').trim() : '',
      tweetTextEl && !isInsideNestedQuoteCard(tweetTextEl, container, primaryUserNameEl)
        ? (tweetTextEl.textContent || '').trim()
        : '',
    ]
      .filter(Boolean)
      .join('\n');

    const views = extractMetricCount(
      container,
      ['a[href*="/analytics"]', '[aria-label*="views" i]', '[aria-label*="次查看"]'],
      primaryUserNameEl,
    );
    const likes = extractMetricCount(container, ['[data-testid="like"]', '[data-testid="unlike"]'], primaryUserNameEl);
    const bookmarks = extractMetricCount(
      container,
      ['[data-testid="bookmark"]', '[data-testid="removeBookmark"]'],
      primaryUserNameEl,
    );
    const followers = extractXpandMaxFollowers(container, primaryUserNameEl);

    const firstLine = rawText.split(/\n+/).find((l) => l.trim()) || rawText;
    const domHint = {
      title: firstLine.replace(/\s+/g, ' ').trim().slice(0, 140),
      summary: rawText.slice(0, 320),
      authorName,
      authorHandle,
      source: 'Chrome插件捕手',
    };
    if (views > 0) domHint.views = views;
    if (likes > 0) domHint.likes = likes;
    if (bookmarks > 0) domHint.bookmarks = bookmarks;
    if (followers > 0) domHint.followers = followers;

    return { tweetUrl, tweetText: rawText, authorName, authorHandle, domHint };
  }

  function showPageToast(message, { tone = 'saved', actionUrl = '', actionLabel = '' } = {}) {
    let el = document.getElementById(TOAST_ID);
    if (!el) {
      el = document.createElement('div');
      el.id = TOAST_ID;
      el.className = 'xor-page-toast';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      document.documentElement.appendChild(el);
    }

    el.className = `xor-page-toast is-${tone} is-visible`;
    el.innerHTML = '';

    const body = document.createElement('div');
    body.className = 'xor-page-toast-body';
    body.textContent = String(message || '');
    el.appendChild(body);

    const right = document.createElement('div');
    right.className = 'xor-page-toast-actions';
    if (actionUrl && actionLabel) {
      const link = document.createElement('a');
      link.className = 'xor-page-toast-link';
      link.href = actionUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = actionLabel;
      right.appendChild(link);
    }
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'xor-page-toast-close';
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', '关闭提示');
    closeBtn.addEventListener('click', () => el.classList.remove('is-visible'));
    right.appendChild(closeBtn);
    el.appendChild(right);

    if (pageToastTimer) clearTimeout(pageToastTimer);
    pageToastTimer = setTimeout(() => {
      if (el) el.classList.remove('is-visible');
    }, 5200);
  }

  function findActionBar(container) {
    if (!container) return null;
    const replyBtn = container.querySelector('[data-testid="reply"]');
    if (replyBtn) {
      const group = replyBtn.closest('[role="group"]');
      if (group && container.contains(group)) return group;
    }
    const groups = container.querySelectorAll('div[role="group"]');
    return groups.length > 0 ? groups[groups.length - 1] : null;
  }

  function injectTopicButton(container) {
    if (!container || container.nodeType !== Node.ELEMENT_NODE) return;
    let actionBar = findActionBar(container);
    if (!actionBar && container.parentElement) {
      actionBar = findActionBar(container.parentElement);
    }
    if (!actionBar) return;

    if (actionBar.getAttribute(INJECTED_ATTR) === '1' && actionBar.querySelector(`.${TOPIC_BTN_CLASS}`)) {
      return;
    }

    const wrap = actionBar.querySelector(`.${WRAP_CLASS}`) || document.createElement('div');
    wrap.className = WRAP_CLASS;

    if (!wrap.querySelector(`.${TOPIC_BTN_CLASS}`)) {
      const topicBtn = document.createElement('button');
      topicBtn.type = 'button';
      topicBtn.className = TOPIC_BTN_CLASS;
      topicBtn.textContent = '🎯 选题';
      topicBtn.title = '一键检测「低粉爆赞」并收进本地选题雷达';
      topicBtn.setAttribute('aria-label', '检测低粉爆赞并收入选题池');

      topicBtn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (topicBtn.disabled) return;

        const core = extractTweetCore(container);
        if (!core.tweetUrl) {
          showPageToast('未能识别该条推文链接，请点进帖子详情页再抓', { tone: 'error' });
          return;
        }

        const origLabel = topicBtn.textContent;
        topicBtn.disabled = true;
        topicBtn.classList.add('is-loading');
        topicBtn.textContent = '⏳ 测算…';

        try {
          chrome.runtime.sendMessage(
            {
              type: 'OUTLIER_CATCH_TOPIC',
              payload: {
                url: core.tweetUrl,
                title: core.domHint.title,
                domHint: core.domHint,
                autoSave: true,
              },
            },
            (resp) => {
              topicBtn.disabled = false;
              topicBtn.classList.remove('is-loading');

              if (chrome.runtime.lastError) {
                topicBtn.textContent = origLabel;
                showPageToast('扩展通信异常，请刷新 X 页面后重试', { tone: 'error' });
                return;
              }

              if (resp && resp.ok) {
                const isHit = Boolean(resp.outlier && resp.outlier.hit);
                topicBtn.classList.remove('is-hit', 'is-saved');
                topicBtn.classList.add(isHit ? 'is-hit' : 'is-saved');
                topicBtn.textContent = isHit ? '🔥 已收录' : '✓ 已收';
                showPageToast(resp.message || (isHit ? '🔥 命中低粉爆赞，已收进选题池' : '已收进本地选题池'), {
                  tone: isHit ? 'hit' : 'saved',
                  actionUrl: DASHBOARD_URL,
                  actionLabel: '打开雷达看板 ↗',
                });
                setTimeout(() => {
                  topicBtn.textContent = origLabel;
                  topicBtn.classList.remove('is-hit', 'is-saved');
                }, 2800);
              } else {
                topicBtn.textContent = origLabel;
                showPageToast((resp && resp.error) || '连接本地雷达失败，请先运行 npm start', { tone: 'error' });
              }
            },
          );
        } catch (_err) {
          topicBtn.disabled = false;
          topicBtn.classList.remove('is-loading');
          topicBtn.textContent = origLabel;
          showPageToast('插件上下文已刷新，请重新加载当前 X 页面', { tone: 'error' });
        }
      });

      wrap.appendChild(topicBtn);
    }

    if (!wrap.isConnected) {
      actionBar.appendChild(wrap);
    }
    actionBar.classList.add('xor-action-bar');
    actionBar.setAttribute(INJECTED_ATTR, '1');
    container.setAttribute(INJECTED_ATTR, '1');
  }

  function triggerProfileScan(handle) {
    if (!handle) return;
    try {
      chrome.runtime.sendMessage({
        type: 'OUTLIER_SCAN_PROFILE',
        payload: { handle },
      });
    } catch (_err) {
      showPageToast('无法唤醒侧边栏，请刷新页面或点击浏览器右上角插件图标', { tone: 'error' });
    }
  }

  function syncProfileScanButton() {
    const handle = detectProfileHandleFromUrl(window.location.href);
    const existingInline = document.getElementById(PROFILE_INLINE_ID);
    const existingFab = document.getElementById(PROFILE_FAB_ID);

    if (!handle) {
      if (existingInline) existingInline.remove();
      if (existingFab) existingFab.remove();
      return;
    }

    const anchorBtn =
      document.querySelector('[data-testid="userActions"]') ||
      document.querySelector('[data-testid="editProfileButton"]') ||
      document.querySelector('[data-testid="placementTracking"]');
    const headerActionRow = anchorBtn ? anchorBtn.parentElement : null;

    if (headerActionRow && isElementVisible(headerActionRow)) {
      if (existingFab) existingFab.remove();
      if (existingInline && existingInline.dataset.handle === handle && headerActionRow.contains(existingInline)) {
        return;
      }
      if (existingInline) existingInline.remove();

      const btn = document.createElement('button');
      btn.id = PROFILE_INLINE_ID;
      btn.type = 'button';
      btn.className = 'xor-profile-scan-btn';
      btn.dataset.handle = handle;
      btn.textContent = '🔍 扫主页爆款';
      btn.title = `扫描 @${handle} 平时曝光 vs 突然起爆帖`;
      btn.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        triggerProfileScan(handle);
      });
      headerActionRow.insertBefore(btn, headerActionRow.firstChild);
      return;
    }

    if (existingInline) existingInline.remove();
    if (existingFab && existingFab.dataset.handle === handle) return;
    if (existingFab) existingFab.remove();

    const fab = document.createElement('button');
    fab.id = PROFILE_FAB_ID;
    fab.type = 'button';
    fab.className = 'xor-profile-scan-fab';
    fab.dataset.handle = handle;
    fab.textContent = `🔍 扫 @${handle} 主页爆款`;
    fab.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      triggerProfileScan(handle);
    });
    document.body.appendChild(fab);
  }

  function scanAndInject() {
    scanScheduled = false;
    syncThemeAttribute();
    syncProfileScanButton();

    const articles = document.querySelectorAll('article[data-testid="tweet"]');
    for (const article of articles) {
      injectTopicButton(article);
    }

    const standaloneViews = document.querySelectorAll('[data-testid="twitterArticleReadView"]');
    for (const view of standaloneViews) {
      if (view.closest('article[data-testid="tweet"]')) continue;
      injectTopicButton(view);
    }
  }

  function scheduleScan() {
    if (scanScheduled) return;
    scanScheduled = true;
    requestAnimationFrame(scanAndInject);
  }

  const observer = new MutationObserver(() => scheduleScan());
  if (document.body) {
    scanAndInject();
    observer.observe(document.body, { childList: true, subtree: true });
  } else {
    window.addEventListener('DOMContentLoaded', () => {
      scanAndInject();
      if (document.body) observer.observe(document.body, { childList: true, subtree: true });
    });
  }

  function findVisibleArticle() {
    const articles = Array.from(document.querySelectorAll('article[data-testid="tweet"]'));
    if (!articles.length) return null;
    let best = null;
    let bestScore = Infinity;
    for (const art of articles) {
      const rect = art.getBoundingClientRect();
      if (rect.height <= 0) continue;
      if (rect.bottom > 80 && rect.top < window.innerHeight - 60) {
        const dist = Math.abs(Math.max(0, rect.top - 72));
        if (dist < bestScore) {
          bestScore = dist;
          best = art;
        }
      }
    }
    return best || articles[0];
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') return false;

    if (message.type === 'OUTLIER_GET_PAGE_CONTEXT') {
      sendResponse({
        ok: true,
        profileHandle: detectAuthorHandleFromUrl(window.location.href),
        activeTweetUrl: normalizeStatusUrl(window.location.href),
        url: window.location.href,
      });
      return false;
    }

    if (message.type === 'OUTLIER_GRAB_VISIBLE_TWEET') {
      const target = findVisibleArticle();
      if (!target) {
        sendResponse({ ok: false, reason: '当前 X 页面未检测到可见帖子' });
        return false;
      }
      const core = extractTweetCore(target);
      sendResponse({ ok: true, payload: core });
      return false;
    }

    return false;
  });
})();
