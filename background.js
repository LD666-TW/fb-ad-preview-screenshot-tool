// ============================================================
//  FB 廣告工具箱 — background.js  v3.0
//  改進：截圖穩定性提升、桌面錯誤通知、進度回報
// ============================================================

const AD_SELECTORS = [
  '._ag3c._2ph-._228q',
  '[data-testid="ad-preview-mobile-feed-standard"]',
  '.publicIGAdPreviewContainer',
  '._2lpu.publicIGAdPreviewContainer',
  '[data-ad-preview="previewContainer"]'
];

let isRunning = false;

// ── 工具函式 ────────────────────────────────────────────────
function shortText(text, max = 500) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, max)}...` : s;
}

function getErrorDetail(err) {
  if (!err) return '未知錯誤';
  const parts = [];
  if (err.message) parts.push(err.message);
  if (err.stack) parts.push(`stack=${shortText(err.stack, 400)}`);
  return parts.join('\n');
}

// ── 桌面通知 ────────────────────────────────────────────────
function showDesktopNotification(title, message, type = 'basic') {
  chrome.notifications.create(`fb-ext-${Date.now()}`, {
    type,
    iconUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    title,
    message
  }).catch(() => {});
}

// ── 訊息傳遞 ────────────────────────────────────────────────
function notify(msg) {
  chrome.runtime.sendMessage(msg).catch(() => {});
}

function log(text, level = 'info') {
  console.log(`[${level}] ${text}`);
  notify({ type: 'log', text, level });
}

function status(text) {
  console.log(`[status] ${text}`);
  notify({ type: 'status', text });
}

// ── 從 Apps Script 取得 URL 清單 ────────────────────────────
async function fetchUrls(scriptUrl) {
  log(`📡 讀取 Apps Script：${scriptUrl}`);
  const res = await fetch(scriptUrl);
  const text = await res.text();

  if (!res.ok) throw new Error(`Apps Script GET 失敗：HTTP ${res.status}`);

  let data;
  try { data = JSON.parse(text); } catch {
    throw new Error(`Apps Script 回應不是合法 JSON：${shortText(text)}`);
  }

  if (!data.urls || !Array.isArray(data.urls)) {
    throw new Error(`Apps Script JSON 缺少 urls 陣列：${shortText(JSON.stringify(data))}`);
  }

  return data.urls;
}

// ── 等 tab 載入完成 ──────────────────────────────────────────
function waitForTabLoad(tabId, timeout = 60000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error('頁面載入逾時'));
    }, timeout);

    function listener(id, info) {
      if (id === tabId && info.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }

    chrome.tabs.onUpdated.addListener(listener);
  });
}

// ── 等廣告元素 + 圖片載入完，回傳 rect ─────────────────────
async function getAdRect(tabId, extraWaitMs = 2000) {
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId },
    func: async (selectors, extraMs) => {
      const debug = [];

      const el = await new Promise((resolve, reject) => {
        const found = document.querySelector(selectors);
        if (found) { debug.push('一開始就找到廣告元素'); resolve(found); return; }

        const obs = new MutationObserver(() => {
          const f = document.querySelector(selectors);
          if (f) { obs.disconnect(); debug.push('MutationObserver 找到廣告元素'); resolve(f); }
        });
        obs.observe(document.documentElement, { childList: true, subtree: true });
        setTimeout(() => { obs.disconnect(); reject(new Error(`等廣告元素逾時`)); }, 30000);
      });

      // 等圖片
      const waitImgs = (root) => {
        const imgs = Array.from(root.querySelectorAll('img'));
        return Promise.all(imgs.map(img => {
          if (img.complete && img.naturalWidth > 0) return Promise.resolve();
          return new Promise(resolve => {
            img.addEventListener('load', resolve, { once: true });
            img.addEventListener('error', resolve, { once: true });
          });
        }));
      };

      // 如果廣告容器內還沒有 img，等待插入
      if (el.querySelectorAll('img').length === 0) {
        await new Promise(resolve => {
          const obs = new MutationObserver(() => {
            if (el.querySelectorAll('img').length > 0) { obs.disconnect(); resolve(); }
          });
          obs.observe(el, { childList: true, subtree: true });
          setTimeout(() => { obs.disconnect(); resolve(); }, 10000);
        });
      }

      await waitImgs(el);

      // 額外等待讓動態內容穩定（v3.0 新增）
      await new Promise(r => setTimeout(r, extraMs));

      el.scrollIntoView({ behavior: 'instant', block: 'center' });
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

      const rect = el.getBoundingClientRect();
      return {
        left: Math.round(rect.left), top: Math.round(rect.top),
        width: Math.round(rect.width), height: Math.round(rect.height),
        dpr: window.devicePixelRatio || 1,
        debug
      };
    },
    args: [AD_SELECTORS, extraWaitMs]
  });

  if (!result) throw new Error('無法取得廣告元素位置');
  if (result.width <= 0 || result.height <= 0) throw new Error(`廣告元素尺寸異常：${result.width}x${result.height}`);

  log(`✅ 找到廣告元素：${result.width}x${result.height}, dpr=${result.dpr}`);
  return result;
}

// ── 截圖 + 裁切 ─────────────────────────────────────────────
async function captureAndCrop(tabId, windowId, extraWaitMs) {
  const rect = await getAdRect(tabId, extraWaitMs);
  const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });

  const response = await fetch(dataUrl);
  const blob = await response.blob();
  const bitmap = await createImageBitmap(blob);

  const { left, top, width, height, dpr } = rect;
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('無法建立 OffscreenCanvas 2D context');

  ctx.drawImage(bitmap, left * dpr, top * dpr, width * dpr, height * dpr, 0, 0, width, height);

  const croppedBlob = await canvas.convertToBlob({ type: 'image/png' });

  return new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve({
      base64: reader.result.split(',')[1],
      width, height, blobSize: croppedBlob.size
    });
    reader.readAsDataURL(croppedBlob);
  });
}

// ── 截圖上傳至 Google Sheet ──────────────────────────────────
async function postScreenshotToSheet(scriptUrl, row, name, url, capture) {
  const payload = {
    action: 'screenshot',
    row,
    name,
    url,
    imageBase64: capture.base64,
    imageWidth: capture.width,
    imageHeight: capture.height
  };

  const res = await fetch(scriptUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
    redirect: 'follow'
  });

  const text = await res.text();
  if (!res.ok) throw new Error(`截圖上傳失敗（HTTP ${res.status}）`);
  if (text.trimStart().startsWith('<')) throw new Error('Apps Script 執行錯誤，請確認部署設定');

  let data;
  try { data = JSON.parse(text); } catch { throw new Error('Apps Script 回應格式錯誤'); }
  if (data && data.ok === false) throw new Error(data.error || '截圖上傳失敗');

  return data;
}

// ── 主流程 ────────────────────────────────────────────────────
async function runProcess(scriptUrl, extraWaitMs = 2000) {
  if (isRunning) {
    notify({ type: 'error', text: '⚠️ 已在執行中，請等待完成' });
    return;
  }

  isRunning = true;
  let win = null;

  try {
    status('📊 從 Apps Script 讀取網址...');

    const urls = await fetchUrls(scriptUrl);
    log(`📋 共 ${urls.length} 筆 URL`);

    if (!urls || urls.length === 0) {
      notify({ type: 'error', text: '⚠️ Sheet 的 fb.me 欄找不到網址，請先執行工具一抓取連結' });
      showDesktopNotification('FB 廣告工具箱', '找不到 fb.me 網址，請先用工具一抓取連結');
      return;
    }

    status(`📋 共 ${urls.length} 筆，建立截圖視窗...`);

    win = await new Promise((resolve, reject) => {
      chrome.windows.create(
        { url: 'about:blank', width: 1280, height: 900, focused: true },
        createdWin => {
          if (chrome.runtime.lastError) { reject(new Error(chrome.runtime.lastError.message)); return; }
          resolve(createdWin);
        }
      );
    });

    const tabId = win.tabs[0].id;
    log(`🪟 截圖視窗建立：windowId=${win.id}, tabId=${tabId}`);

    let processed = 0;
    let errors = 0;

    for (let i = 0; i < urls.length; i++) {
      const { row, name, url } = urls[i];

      notify({ type: 'progress', current: i + 1, total: urls.length, text: `(${i + 1}/${urls.length}) 載入：${name || url}` });

      try {
        if (!row || !url) throw new Error('資料缺少 row 或 url');

        await chrome.tabs.update(tabId, { url });
        await waitForTabLoad(tabId);

        status(`(${i + 1}/${urls.length}) 等待廣告載入...`);

        const capture = await captureAndCrop(tabId, win.id, extraWaitMs);

        status(`(${i + 1}/${urls.length}) 上傳截圖至 Google Sheet...`);
        await postScreenshotToSheet(scriptUrl, row, name || `row_${row}`, url, capture);

        processed++;
        notify({ type: 'rowDone', row });

      } catch (err) {
        errors++;
        log(`❌ 第 ${row} 行失敗：${err.message}`, 'error');
        notify({ type: 'rowError', row, error: err.message || String(err) });
      }
    }

    const summaryText = `完成！成功 ${processed} 筆 / 失敗 ${errors} 筆`;
    notify({ type: 'complete', processed, errors, text: `✅ ${summaryText}` });

    // 桌面通知
    if (errors > 0) {
      showDesktopNotification('FB 廣告截圖完成', `成功 ${processed} 筆，失敗 ${errors} 筆`);
    } else {
      showDesktopNotification('FB 廣告截圖完成', `全部 ${processed} 筆截圖成功！`);
    }

  } catch (err) {
    const msg = err.message || String(err);
    notify({ type: 'error', text: `❌ ${msg}` });
    showDesktopNotification('FB 廣告截圖失敗', msg);
    log(`❌ 主流程失敗：${msg}`, 'error');

  } finally {
    isRunning = false;
    if (win) {
      try { await chrome.windows.remove(win.id); } catch {}
    }
  }
}

// ── 訊息監聽 ────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'start_screenshot') {
    runProcess(msg.scriptUrl, msg.extraWaitMs || 2000);
    sendResponse({ ok: true });
  }
  return true;
});
