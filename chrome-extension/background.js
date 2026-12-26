'use strict';

const API_BASE = 'http://127.0.0.1:4320';

function configureSidePanelBehavior() {
  if (chrome.sidePanel && typeof chrome.sidePanel.setPanelBehavior === 'function') {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
}

configureSidePanelBehavior();

chrome.runtime.onInstalled.addListener(() => {
  configureSidePanelBehavior();
});

chrome.runtime.onStartup.addListener(() => {
  configureSidePanelBehavior();
});

function getSessionStorage() {
  return chrome.storage && chrome.storage.session ? chrome.storage.session : chrome.storage.local;
}

async function postLocalOutlierCheck(payload) {
  try {
    const res = await fetch(`${API_BASE}/api/outlier-check`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        url: payload.url || payload.tweetUrl || '',
        title: payload.title || '',
        note: payload.note || '',
        domHint: payload.domHint || undefined,
        autoSave: payload.autoSave !== false,
        source: payload.source || 'Chrome插件捕手',
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      return {
        ok: false,
        status: res.status,
        error: data.error || data.message || `请求失败 (HTTP ${res.status})`,
      };
    }
    return { ok: true, ...data };
  } catch (_err) {
    return {
      ok: false,
      offline: true,
      error: '无法连接本地雷达服务 (127.0.0.1:4320)，请先在终端运行 npm start',
    };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  if (message.type === 'OUTLIER_CATCH_TOPIC') {
    postLocalOutlierCheck(message.payload || {})
      .then((result) => sendResponse(result))
      .catch((err) => {
        sendResponse({
          ok: false,
          error: String(err && err.message ? err.message : err),
        });
      });
    return true;
  }

  if (message.type === 'OUTLIER_SCAN_PROFILE') {
    const tabId = sender && sender.tab ? sender.tab.id : undefined;
    const rawHandle = String((message.payload && message.payload.handle) || '')
      .replace(/^@+/, '')
      .trim();
    const record = {
      handle: rawHandle,
      tabId: tabId || null,
      requestedAt: Date.now(),
      autoScan: true,
    };

    if (tabId && chrome.sidePanel && typeof chrome.sidePanel.open === 'function') {
      try {
        chrome.sidePanel.open({ tabId }).catch(() => {});
      } catch (_err) {
        // Ignore if browser rejects gesture; user can click toolbar icon.
      }
    }

    const store = getSessionStorage();
    store
      .set({ latestProfileScan: record })
      .then(() => {
        try {
          const maybePromise = chrome.runtime.sendMessage({
            type: 'OUTLIER_PROFILE_SCAN_REQUESTED',
            payload: record,
          });
          if (maybePromise && typeof maybePromise.catch === 'function') {
            maybePromise.catch(() => {});
          }
        } catch (_err) {
          // Side panel reads latestProfileScan from storage on mount.
        }
        sendResponse({ ok: true, handle: rawHandle });
      })
      .catch((err) => {
        sendResponse({ ok: false, reason: String(err && err.message ? err.message : err) });
      });

    return true;
  }

  return false;
});
