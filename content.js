// ============================================================
//  FB 廣告工具箱 — content.js  v3.0
//  改進：重複偵測、無上限批次、錯誤通知、進度回報
// ============================================================

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ── 設定（由 popup 傳入）────────────────────────────────────
let SHEET_WEB_APP_URL = '';

// ── 工具函式 ────────────────────────────────────────────────
function visible(el) {
  if (!el) return false;
  const style = window.getComputedStyle(el);
  const rect = el.getBoundingClientRect();
  return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
}

function norm(s) {
  return (s || '').replace(/\s+/g, ' ').trim();
}

function clickEl(el) {
  if (!el || typeof el.dispatchEvent !== 'function') return false;
  el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  if (typeof el.click === 'function') el.click();
  return true;
}

function log(...args) {
  console.log('[FB-EXT]', ...args);
}

// ── 重複偵測：用 chrome.storage 記錄已送出的廣告名稱 ────────
async function getKnownAdNames() {
  try {
    const data = await chrome.storage.local.get({ knownAds: [] });
    return new Set(data.knownAds || []);
  } catch {
    return new Set();
  }
}

async function addKnownAdName(name) {
  try {
    const data = await chrome.storage.local.get({ knownAds: [] });
    const known = [...new Set([...(data.knownAds || []), name])].slice(-1000);
    await chrome.storage.local.set({ knownAds: known });
  } catch {}
}

// ── Google Sheet 寫入 ────────────────────────────────────────
async function postRowToGoogleSheet(row) {
  const payload = {
    ad_id: row.ad_id || '',
    name: row.name || '',
    fbme: row.fbme || '',
    status: row.status || ''
  };

  const res = await fetch(SHEET_WEB_APP_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload)
  });

  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (_) {}

  if (!res.ok) throw new Error(`Google Sheet 寫入失敗（HTTP ${res.status}）${text ? '：' + text : ''}`);
  if (data && data.ok === false) throw new Error(data.error || 'Google Sheet 寫入失敗');

  return data || { ok: true };
}

// ── DOM 操作工具 ─────────────────────────────────────────────
function allClickable(scope = document) {
  return Array.from(scope.querySelectorAll('button, [role="button"], a, [tabindex="0"]')).filter(visible);
}

function findButtonByTexts(texts, scope = document) {
  const els = allClickable(scope);
  for (const t of texts) {
    const found = els.find(el => {
      const text = norm(el.innerText || el.textContent || '');
      const aria = norm(el.getAttribute('aria-label') || '');
      const title = norm(el.getAttribute('title') || '');
      return text.includes(t) || aria.includes(t) || title.includes(t);
    });
    if (found) return found;
  }
  return null;
}

async function waitFor(getter, { timeout = 8000, interval = 200, label = 'target' } = {}) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      const value = getter();
      if (value) return value;
    } catch (_) {}
    await sleep(interval);
  }
  throw new Error(`等待逾時：${label}`);
}

function isRealRowCheckbox(el) {
  if (!el || el.tagName !== 'INPUT') return false;
  if ((el.type || '').toLowerCase() !== 'checkbox') return false;
  if (!el.checked) return false;
  if ((el.getAttribute('role') || '').toLowerCase() === 'switch') return false;
  const aria = norm(el.getAttribute('aria-label') || '');
  if (aria.includes('開啟／關閉') || aria.includes('開啟/關閉')) return false;
  return true;
}

function findRowFromCheckbox(checkbox) {
  let p = checkbox;
  for (let i = 0; i < 20 && p; i++, p = p.parentElement) {
    if (!visible(p)) continue;
    if (p.matches && p.matches('div._1gda._2djg')) return p;
    if (p.matches && p.matches('div._1gd4[role="presentation"]')) return p;
  }
  p = checkbox;
  for (let i = 0; i < 16 && p; i++, p = p.parentElement) {
    if (!visible(p)) continue;
    const txt = norm(p.innerText || '');
    if (txt.length < 3 || txt.length > 800) continue;
    if (p.querySelector && p.querySelector('div.ellipsis._13is[data-tooltip-content]')) return p;
  }
  return null;
}

function getSelectedRows() {
  const selectedCheckboxes = Array.from(document.querySelectorAll('input[type="checkbox"]'))
    .filter(visible)
    .filter(isRealRowCheckbox);

  const seen = new Set();
  const rows = [];

  for (const checkbox of selectedCheckboxes) {
    const row = findRowFromCheckbox(checkbox);
    if (!row) continue;
    const name = extractAdName(row);
    const key = name || row.outerHTML.slice(0, 300);
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(row);
  }

  return rows;
}

function extractAdName(row) {
  const tooltipEl = row.querySelector('div.ellipsis._13is[data-tooltip-content]');
  const fromTooltip = norm(tooltipEl?.getAttribute('data-tooltip-content') || '');
  if (fromTooltip) return fromTooltip;

  const blacklist = [
    '行銷活動已選擇', '廣告已選擇', '廣告組合', '過去 7 天', '所有廣告', '動作', '已投遞', '刊登中的廣告',
    '建立', '瀏覽畫面', '設定', '說明', '你想尋找的內容', '結果', '觸及人數', '曝光次數', '花費金額', '預算', '排程'
  ];

  const candidates = Array.from(row.querySelectorAll('a, span, div'))
    .map(el => norm(el.textContent || ''))
    .filter(Boolean)
    .filter(t => t.length >= 2 && t.length <= 80)
    .filter(t => !/^(開|關|編輯|草稿|發佈|已發佈|進行中|已完成|複製|刪除|查看|更多)$/.test(t))
    .filter(t => !/^\d+$/.test(t))
    .filter(t => !blacklist.some(x => t.includes(x)));

  const best = candidates.find(t => /[A-Za-z一-鿿]/.test(t) && t.length >= 3);
  return best || candidates[0] || '';
}

// ── 預覽 / 分享流程 ──────────────────────────────────────────
function isShareResultDialog(dialog) {
  if (!dialog || !visible(dialog)) return false;
  const text = norm(dialog.innerText || dialog.textContent || '');
  return /fb\.me\//i.test(text) || /複製/.test(text) || /完成/.test(text);
}

function findShareButtonInPreview(scope) {
  const buttons = Array.from(scope.querySelectorAll('[role="button"], button, [tabindex="0"]')).filter(visible);
  return buttons.find(el => {
    const text = norm(el.innerText || el.textContent || '');
    const aria = norm(el.getAttribute('aria-label') || '');
    const hasMenu = el.getAttribute('aria-haspopup') === 'menu';
    if (!hasMenu) return false;
    if (/第\d+個廣告，共\d+個/.test(text)) return false;
    if (/第\d+個廣告，共\d+個/.test(aria)) return false;
    return text.includes('分享') || aria.includes('分享');
  });
}

function getDialogs() {
  return Array.from(document.querySelectorAll('[role="dialog"]')).filter(visible);
}

function getPreviewDialog() {
  const dialogs = getDialogs();
  for (let i = dialogs.length - 1; i >= 0; i--) {
    const dialog = dialogs[i];
    if (isShareResultDialog(dialog)) continue;
    if (findShareButtonInPreview(dialog)) return dialog;
  }
  return null;
}

function getShareResultDialog() {
  const dialogs = getDialogs();
  for (let i = dialogs.length - 1; i >= 0; i--) {
    if (isShareResultDialog(dialogs[i])) return dialogs[i];
  }
  return null;
}

async function openPreviewFromToolbar(delayMs) {
  const btn = findButtonByTexts(['預覽']);
  if (!btn) throw new Error('找不到「預覽」按鈕');
  clickEl(btn);
  await sleep(Math.min(delayMs, 800));
  return await waitFor(() => getPreviewDialog(), {
    timeout: Math.max(5000, delayMs * 2),
    interval: 200,
    label: '預覽視窗'
  });
}

async function clickShareButton(delayMs) {
  const dialog = await waitFor(() => getPreviewDialog(), {
    timeout: Math.max(5000, delayMs * 2),
    interval: 200,
    label: '預覽視窗'
  });

  let btn = findShareButtonInPreview(dialog);
  if (!btn) {
    btn = allClickable(dialog).find(el => {
      const text = norm(el.innerText || el.textContent || '');
      const aria = norm(el.getAttribute('aria-label') || '');
      const hasMenu = el.getAttribute('aria-haspopup') === 'menu';
      if (!hasMenu) return false;
      if (/第\d+個廣告，共\d+個/.test(text)) return false;
      if (/第\d+個廣告，共\d+個/.test(aria)) return false;
      return text.includes('分享') || aria.includes('分享');
    });
  }

  if (!btn) throw new Error('找不到預覽視窗中的「分享」按鈕');

  const menuWait = () => btn.getAttribute('aria-expanded') === 'true' || !!findShareLinkMenuItem();

  clickEl(btn);
  try {
    await waitFor(menuWait, { timeout: Math.max(2500, delayMs), interval: 150, label: '分享選單展開' });
  } catch (_) {
    clickEl(btn);
    await waitFor(menuWait, { timeout: Math.max(3000, delayMs), interval: 150, label: '分享選單展開' });
  }
  await waitFor(() => findShareLinkMenuItem(), { timeout: Math.max(4000, delayMs * 2), interval: 150, label: '分享連結選項' });
}

function findShareLinkMenuItem() {
  const menuitems = Array.from(document.querySelectorAll('[role="menuitem"]')).filter(visible);
  let item = menuitems.find(el => norm(el.innerText || el.textContent || '') === '分享連結');
  if (item) return item;
  item = menuitems.find(el => norm(el.innerText || el.textContent || '').includes('分享連結'));
  if (item) return item;

  const label = Array.from(document.querySelectorAll('div, span, a, button'))
    .find(el => visible(el) && norm(el.innerText || el.textContent || '') === '分享連結');
  if (label) {
    const parentMenu = label.closest('[role="menuitem"]');
    if (parentMenu) return parentMenu;
    let p = label.parentElement;
    for (let i = 0; i < 5 && p; i++, p = p.parentElement) {
      if (visible(p) && (p.getAttribute('role') === 'menuitem' || p.tabIndex === 0)) return p;
    }
  }
  return null;
}

async function clickShareLinkMenu(delayMs) {
  const item = await waitFor(() => findShareLinkMenuItem(), {
    timeout: Math.max(4000, delayMs * 2), interval: 150, label: '分享連結選項'
  }).catch(() => null);

  if (!item) throw new Error('找不到「分享連結」選項');

  clickEl(item);
  await sleep(Math.min(delayMs, 600));
  await waitFor(() => getShareResultDialog() || pickBestFbme(gatherFbmeUrls(document)), {
    timeout: Math.max(5000, delayMs * 2), interval: 200, label: '分享結果視窗'
  });
}

function unwrapFacebookRedirect(url) {
  try {
    const u = new URL(url);
    if (/^l\.facebook\.com$/i.test(u.hostname) && u.pathname === '/l.php') {
      const inner = u.searchParams.get('u');
      if (inner) return decodeURIComponent(inner);
    }
  } catch {}
  return url;
}

function gatherFbmeUrls(scope = document) {
  const urls = [];
  for (const a of Array.from(scope.querySelectorAll('a[href]'))) {
    const unwrapped = unwrapFacebookRedirect(a.href || '');
    if (/fb\.me\//i.test(unwrapped)) urls.push(unwrapped);
  }
  for (const el of Array.from(scope.querySelectorAll('input, textarea'))) {
    const val = el.value || el.getAttribute('value') || '';
    if (/fb\.me\//i.test(val)) urls.push(val);
  }
  const matches = (scope.innerText || scope.textContent || '').match(/https?:\/\/fb\.me\/[^\s]+/gi) || [];
  urls.push(...matches);
  return [...new Set(urls.map(norm).filter(Boolean))];
}

function pickBestFbme(urls) {
  return urls.find(u => /fb\.me\/adspreview\/facebook\//i.test(u))
    || urls.find(u => /fb\.me\/adspreview\/managedaccount\//i.test(u))
    || urls.find(u => /fb\.me\//i.test(u))
    || '';
}

async function getFbmeFromShareDialog(delayMs) {
  await waitFor(() => {
    const dialog = getShareResultDialog() || document;
    return pickBestFbme(gatherFbmeUrls(dialog));
  }, { timeout: Math.max(5000, delayMs * 2), interval: 200, label: 'fb.me 連結' }).catch(() => null);

  const dialog = getShareResultDialog() || document;
  let best = pickBestFbme(gatherFbmeUrls(dialog));
  if (best) return best;

  if (navigator.clipboard?.readText) {
    const copyBtn = findButtonByTexts(['複製'], dialog) || findButtonByTexts(['複製']);
    if (copyBtn) {
      try {
        clickEl(copyBtn);
        await sleep(Math.min(delayMs, 600));
        const text = await navigator.clipboard.readText();
        if (/fb\.me\//i.test(text)) return norm(text);
      } catch {}
    }
  }

  throw new Error('找不到分享連結視窗中的 fb.me 連結');
}

async function closeOpenDialogs() {
  for (let round = 0; round < 5; round++) {
    const dialogs = getDialogs();
    if (!dialogs.length) return;
    const top = dialogs[dialogs.length - 1];
    const closeBtn = Array.from(top.querySelectorAll('[role="button"], button, a, [tabindex="0"]'))
      .filter(visible)
      .find(el => {
        const txt = norm(el.innerText || el.textContent || '');
        const aria = norm((el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || ''));
        return /關閉|完成|確定|close|done|ok/i.test(txt) || /關閉|完成|確定|close|done|ok/i.test(aria);
      });
    if (closeBtn) { clickEl(closeBtn); await sleep(350); continue; }
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true }));
    await sleep(350);
  }
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true }));
  await sleep(500);
}

// ── 主流程 ────────────────────────────────────────────────────
let __fbExtRunning = false;

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type !== 'SCAN_SELECTED_ADS') return;

  (async () => {
    if (__fbExtRunning) {
      sendResponse({ ok: false, error: '掃描仍在執行中，請稍候' });
      return;
    }

    __fbExtRunning = true;
    SHEET_WEB_APP_URL = msg.sheetUrl || SHEET_WEB_APP_URL;

    try {
      const delayMs = Number(msg.delayMs || 3500);
      const skipDuplicates = msg.skipDuplicates !== false;

      await closeOpenDialogs();
      await sleep(500);

      const rows = getSelectedRows();

      if (!rows.length) {
        throw new Error('沒有找到已勾選的廣告列，請先在 Ads Manager 勾選廣告');
      }

      const targets = rows.filter(row => {
        const name = extractAdName(row);
        return name && name !== '行銷活動';
      });

      // 取得已知廣告名稱（重複偵測）
      const knownAds = skipDuplicates ? await getKnownAdNames() : new Set();

      const results = [];
      let successCount = 0;
      let skipCount = 0;
      let errorCount = 0;

      // 批次處理：每 20 筆之間多等一秒，避免 GAS timeout
      const BATCH_SIZE = 20;

      for (let i = 0; i < targets.length; i++) {
        const row = targets[i];
        const item = { ad_id: '', name: '', fbme: '', status: '' };

        // 批次間隔
        if (i > 0 && i % BATCH_SIZE === 0) {
          chrome.runtime.sendMessage({ type: 'scan_progress', current: i, total: targets.length, text: `批次間歇中... (${i}/${targets.length})` }).catch(() => {});
          await sleep(1500);
        }

        try {
          await closeOpenDialogs();
          await sleep(300);

          item.name = extractAdName(row) || `第${i + 1}筆`;

          // 重複偵測
          if (skipDuplicates && knownAds.has(item.name)) {
            item.status = '已存在（略過）';
            skipCount++;
            log('略過重複', item.name);
            chrome.runtime.sendMessage({ type: 'scan_progress', current: i + 1, total: targets.length, text: `(${i + 1}/${targets.length}) 略過：${item.name}` }).catch(() => {});
            results.push(item);
            continue;
          }

          chrome.runtime.sendMessage({ type: 'scan_progress', current: i + 1, total: targets.length, text: `(${i + 1}/${targets.length}) 處理中：${item.name}` }).catch(() => {});

          log('開始處理', i + 1, item.name);
          clickEl(row);
          await sleep(500);
          await openPreviewFromToolbar(delayMs);
          await clickShareButton(delayMs);
          await clickShareLinkMenu(delayMs);
          item.fbme = await getFbmeFromShareDialog(delayMs);
          item.status = '成功';
          successCount++;

        } catch (err) {
          item.status = '失敗：' + (err?.message || String(err));
          errorCount++;
        } finally {
          try {
            if (item.status === '成功') {
              await postRowToGoogleSheet(item);
              await addKnownAdName(item.name);
              log('已寫入 Google Sheet', item);
            } else if (item.status !== '已存在（略過）') {
              await postRowToGoogleSheet(item); // 失敗也寫入，方便追蹤
            }
          } catch (sheetErr) {
            const errMsg = sheetErr?.message || String(sheetErr);
            item.status = item.status ? `${item.status}｜Sheet寫入失敗：${errMsg}` : `Sheet寫入失敗：${errMsg}`;
            log('Google Sheet 寫入失敗', sheetErr);
          }

          await closeOpenDialogs();
          await sleep(700);
        }

        results.push(item);
      }

      sendResponse({ ok: true, results, successCount, skipCount, errorCount });

    } catch (error) {
      sendResponse({ ok: false, error: error.message || String(error) });
    } finally {
      __fbExtRunning = false;
    }
  })();

  return true;
});
