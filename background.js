// background.js - Discord Auto Sender service worker
// Relays messages between popup and content script, manages badge & notifications

let runningTabId = null;

// Handle messages from popup
chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  if (message.type === 'start') {
    handleStart(message.config)
      .then(function (result) {
        sendResponse(result);
      })
      .catch(function (err) {
        sendResponse({ ok: false, error: err.message });
      });
    // Return true to keep sendResponse alive for async
    return true;
  }

  if (message.type === 'stop') {
    handleStop()
      .then(function (result) {
        sendResponse(result);
      })
      .catch(function (err) {
        sendResponse({ ok: false, error: err.message });
      });
    return true;
  }

  if (message.type === 'listEditors') {
    handleListEditors()
      .then(function (result) {
        sendResponse(result);
      })
      .catch(function (err) {
        sendResponse({ ok: false, error: err.message });
      });
    return true;
  }

  if (message.type === 'setTarget') {
    chrome.storage.local.set({ targetEditor: message.target ? message.target : { auto: true } });
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'getTarget') {
    chrome.storage.local.get(['targetEditor'], function (data) {
      sendResponse({ ok: true, target: data.targetEditor || null });
    });
    return true;
  }

  // Content script forwards progress/finished messages here
  if (message.type === 'progress') {
    // Update badge
    chrome.action.setBadgeText({ text: String(message.sent) });
    chrome.action.setBadgeBackgroundColor({ color: '#5865F2' });
    // Forward to popup
    chrome.runtime.sendMessage({
      type: 'progress',
      sent: message.sent,
      total: message.total
    }).catch(function () {
      // Popup might not be open — ignore
    });
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'finished') {
    // Clear badge
    chrome.action.setBadgeText({ text: '' });
    // Forward to popup
    chrome.runtime.sendMessage({
      type: 'finished',
      reason: message.reason,
      sent: message.sent
    }).catch(function () {
      // Popup might not be open — ignore
    });
    // Show notification when done (not when stopped)
    if (message.reason === 'done') {
      chrome.notifications.create('job-done', {
        type: 'basic',
        iconUrl: 'icons/icon128.png',
        title: 'Discord Auto Sender',
        message: 'Đã gửi xong ' + message.sent + ' lệnh!'
      });
    }
    runningTabId = null;
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'error') {
    // Forward error to popup
    chrome.runtime.sendMessage({
      type: 'error',
      error: message.error
    }).catch(function () {
      // Popup might not be open — ignore
    });
    chrome.action.setBadgeText({ text: '' });
    runningTabId = null;
    sendResponse({ ok: true });
    return false;
  }
});

async function findDiscordTab() {
  let tabs;
  try {
    tabs = await chrome.tabs.query({ url: 'https://discord.com/*' });
  } catch (e) {
    return null;
  }
  if (!tabs || tabs.length === 0) return null;
  return tabs.find(function (t) { return t.active; }) || tabs[0];
}

// Find a Discord tab, prefer active
async function handleStart(config) {
  // Validate config
  if (!config.lines || !Array.isArray(config.lines) || config.lines.length === 0) {
    return { ok: false, error: 'Không có lệnh nào để gửi.' };
  }
  if (typeof config.loopCount !== 'number' || config.loopCount < 1) {
    return { ok: false, error: 'Số lần lặp không hợp lệ.' };
  }
  if (typeof config.intervalMs !== 'number' || config.intervalMs < 500) {
    return { ok: false, error: 'Khoảng cách quá ngắn (tối thiểu 500ms).' };
  }

  const tab = await findDiscordTab();
  if (!tab) {
    return { ok: false, error: 'Không tìm thấy tab Discord. Hãy mở discord.com trước.' };
  }

  runningTabId = tab.id;

  // Send 'start' to content script — catch if content script is not injected
  try {
    const data = await chrome.storage.local.get(['targetEditor']);
    const cfg = Object.assign({}, config, { targetEditor: data.targetEditor || null });
    const result = await chrome.tabs.sendMessage(tab.id, { type: 'start', config: cfg });
    // Relay the content script's real response (it may reject e.g. a second start while already running)
    if (result && result.ok === false) {
      runningTabId = null;
      return { ok: false, error: result.error || 'Không thể bắt đầu.' };
    }
    return { ok: true };
  } catch (e) {
    runningTabId = null;
    return {
      ok: false,
      error: 'Tab Discord chưa sẵn sàng, hãy tải lại trang rồi thử lại.'
    };
  }
}

// Forward stop to content script
async function handleStop() {
  if (runningTabId === null) {
    return { ok: false, error: 'Không có job nào đang chạy.' };
  }
  try {
    await chrome.tabs.sendMessage(runningTabId, { type: 'stop' });
    return { ok: true };
  } catch (e) {
    runningTabId = null;
    return { ok: false, error: 'Không thể gửi lệnh dừng. Tab có thể đã đóng.' };
  }
}

async function handleListEditors() {
  const tab = await findDiscordTab();
  if (!tab) {
    return { ok: false, error: 'Không tìm thấy tab Discord. Hãy mở discord.com trước.' };
  }
  try {
    const result = await chrome.tabs.sendMessage(tab.id, { type: 'listEditors' });
    return result || { ok: true, editors: [] };
  } catch (e) {
    return { ok: false, error: 'Tab Discord chưa sẵn sàng, hãy tải lại trang rồi thử lại.' };
  }
}
