// ============================================================
//  FB 廣告工具箱 — popup.js  v3.0
// ============================================================

// ── 元素 ────────────────────────────────────────────────────
const scriptUrlInput    = document.getElementById('scriptUrl');
const scanBtn           = document.getElementById('scanBtn');
const clearDupBtn       = document.getElementById('clearDupBtn');
const delayMsInput      = document.getElementById('delayMs');
const skipDupCheck      = document.getElementById('skipDuplicates');
const scanStatusEl      = document.getElementById('scanStatus');
const scanLogEl         = document.getElementById('scanLog');

const startBtn          = document.getElementById('startBtn');
const extraWaitInput    = document.getElementById('extraWaitMs');
const progressWrap      = document.getElementById('progressWrap');
const progressFill      = document.getElementById('progressFill');
const progressLabel     = document.getElementById('progressLabel');
const screenshotStatusEl = document.getElementById('screenshotStatus');
const screenshotLogEl   = document.getElementById('screenshotLog');

let screenshotTotal = 0;

// ── Tab 切換 ────────────────────────────────────────────────
document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById(tab.dataset.tab).classList.add('active');
  });
});

// ── 設定持久化 ──────────────────────────────────────────────
async function loadSettings() {
  const data = await chrome.storage.local.get({ scriptUrl: '', logs1: [], logs2: [] });
  scriptUrlInput.value = data.scriptUrl || '';
  renderLogs(scanLogEl, data.logs1 || []);
  renderLogs(screenshotLogEl, data.logs2 || []);
}

scriptUrlInput.addEventListener('input', () => {
  chrome.storage.local.set({ scriptUrl: scriptUrlInput.value.trim() });
});

// ── 工具函式 ────────────────────────────────────────────────
function nowTime() {
  const d = new Date();
  return d.toLocaleTimeString('zh-TW', { hour12: false });
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function renderLogs(container, items) {
  container.innerHTML = '';
  items.forEach(item => appendLogItem(container, item));
}

function appendLogItem(container, item) {
  const div = document.createElement('div');
  div.className = `log-item ${item.type || 'info'}`;
  div.innerHTML = `<span class="time">[${item.time || nowTime()}]</span>${escapeHtml(item.text || '')}`;
  container.appendChild(div);
  container.scrollTop = container.scrollHeight;
}

async function addLog(container, storageKey, text, type = 'info') {
  const item = { time: nowTime(), text, type };
  appendLogItem(container, item);
  const data = await chrome.storage.local.get({ [storageKey]: [] });
  const logs = [...(data[storageKey] || []), item].slice(-300);
  await chrome.storage.local.set({ [storageKey]: logs });
}

function setStatus(el, text, cls = '') {
  el.className = `status ${cls}`;
  el.textContent = text;
  el.style.display = 'block';
}

function getScriptUrl() {
  const url = scriptUrlInput.value.trim();
  if (!url) throw new Error('請先填入 Google Apps Script 網址');
  return url;
}

// ── 工具一：掃描 fb.me ──────────────────────────────────────
scanBtn.addEventListener('click', async () => {
  try {
    const scriptUrl = getScriptUrl();
    const delayMs = Number(delayMsInput.value || 3500);
    const skipDuplicates = skipDupCheck.checked;

    scanBtn.disabled = true;
    scanBtn.textContent = '執行中...';
    setStatus(scanStatusEl, '掃描中，請勿切換頁面...', '');
    await addLog(scanLogEl, 'logs1', '🚀 開始掃描已勾選廣告', 'info');

    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];

    const response = await chrome.tabs.sendMessage(tab.id, {
      type: 'SCAN_SELECTED_ADS',
      sheetUrl: scriptUrl,
      delayMs,
      skipDuplicates
    });

    if (!response || !response.ok) throw new Error(response?.error || '沒有收到回應');

    const { results = [], successCount = 0, skipCount = 0, errorCount = 0 } = response;

    const summary = `✅ 完成：成功 ${successCount} 筆 / 略過 ${skipCount} 筆 / 失敗 ${errorCount} 筆`;
    setStatus(scanStatusEl, summary, errorCount > 0 ? 'error' : 'success');
    await addLog(scanLogEl, 'logs1', summary, errorCount > 0 ? 'warn' : 'ok');

    // 顯示各筆結果
    for (const r of results) {
      const type = r.status === '成功' ? 'ok' : r.status?.startsWith('已存在') ? 'info' : 'error';
      await addLog(scanLogEl, 'logs1', `${r.name}：${r.status}`, type);
    }

  } catch (err) {
    setStatus(scanStatusEl, `❌ ${err.message}`, 'error');
    await addLog(scanLogEl, 'logs1', `❌ ${err.message}`, 'error');
  } finally {
    scanBtn.disabled = false;
    scanBtn.textContent = '掃描已勾選廣告';
  }
});

// 清除重複記錄
clearDupBtn.addEventListener('click', async () => {
  await chrome.storage.local.set({ knownAds: [] });
  setStatus(scanStatusEl, '✅ 重複偵測記錄已清除', 'success');
  await addLog(scanLogEl, 'logs1', '🗑️ 已清除重複偵測記錄', 'info');
});

document.getElementById('clearScanLog').addEventListener('click', async () => {
  scanLogEl.innerHTML = '';
  await chrome.storage.local.set({ logs1: [] });
});

// ── 工具二：截圖 ────────────────────────────────────────────
startBtn.addEventListener('click', async () => {
  try {
    const scriptUrl = getScriptUrl();
    const extraWaitMs = Number(extraWaitInput.value || 2000);

    await chrome.storage.local.set({ logs2: [] });
    screenshotLogEl.innerHTML = '';
    progressFill.style.width = '0%';
    progressLabel.textContent = '0 / 0';
    progressWrap.style.display = 'none';
    screenshotStatusEl.style.display = 'none';

    startBtn.disabled = true;
    startBtn.textContent = '執行中...';

    await addLog(screenshotLogEl, 'logs2', '🚀 開始截圖流程', 'info');

    chrome.runtime.sendMessage({ type: 'start_screenshot', scriptUrl, extraWaitMs }, response => {
      if (chrome.runtime.lastError || !response?.ok) {
        const err = chrome.runtime.lastError?.message || 'background 沒有正確回應';
        setStatus(screenshotStatusEl, `❌ ${err}`, 'error');
        addLog(screenshotLogEl, 'logs2', `❌ ${err}`, 'error');
        startBtn.disabled = false;
        startBtn.textContent = '🚀 開始截圖並產出 Excel';
      }
    });

  } catch (err) {
    setStatus(screenshotStatusEl, `❌ ${err.message}`, 'error');
    await addLog(screenshotLogEl, 'logs2', `❌ ${err.message}`, 'error');
    startBtn.disabled = false;
    startBtn.textContent = '🚀 開始截圖並產出 Excel';
  }
});

document.getElementById('clearScreenshotLog').addEventListener('click', async () => {
  screenshotLogEl.innerHTML = '';
  await chrome.storage.local.set({ logs2: [] });
});

// ── 接收 background 訊息 ────────────────────────────────────
chrome.runtime.onMessage.addListener(msg => {
  if (msg.type === 'status') {
    setStatus(screenshotStatusEl, msg.text);
    addLog(screenshotLogEl, 'logs2', msg.text, 'info');
  }

  if (msg.type === 'log') {
    addLog(screenshotLogEl, 'logs2', msg.text, msg.level || 'info');
  }

  if (msg.type === 'progress') {
    screenshotTotal = msg.total;
    setStatus(screenshotStatusEl, msg.text);
    progressWrap.style.display = 'block';
    const pct = msg.total > 0 ? Math.round((msg.current / msg.total) * 100) : 0;
    progressFill.style.width = `${pct}%`;
    progressLabel.textContent = `${msg.current} / ${msg.total}`;
  }

  if (msg.type === 'scan_progress') {
    setStatus(scanStatusEl, msg.text);
  }

  if (msg.type === 'rowDone') {
    addLog(screenshotLogEl, 'logs2', `✅ 第 ${msg.row} 行完成`, 'ok');
  }

  if (msg.type === 'rowError') {
    addLog(screenshotLogEl, 'logs2', `❌ 第 ${msg.row} 行失敗：${msg.error}`, 'fail');
  }

  if (msg.type === 'complete') {
    setStatus(screenshotStatusEl, msg.text, 'success');
    progressFill.style.width = '100%';
    progressLabel.textContent = `${screenshotTotal} / ${screenshotTotal}`;
    startBtn.disabled = false;
    startBtn.textContent = '🚀 開始截圖並寫入 Google Sheet';
    addLog(screenshotLogEl, 'logs2', msg.text, 'ok');
  }

  if (msg.type === 'error') {
    setStatus(screenshotStatusEl, msg.text, 'error');
    addLog(screenshotLogEl, 'logs2', msg.text, 'error');
    startBtn.disabled = false;
    startBtn.textContent = '🚀 開始截圖並寫入 Google Sheet';
  }
});

// ── 初始化 ───────────────────────────────────────────────────
loadSettings();
