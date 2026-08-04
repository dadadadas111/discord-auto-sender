// background.js - Discord Auto Sender service worker
// Owns the job loop (SW timers are not throttled for hidden tabs), relays
// messages between popup and content script, manages badge & notifications

let job = null;

chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  if (message.type === 'start') {
    handleStart(message.config)
      .then(sendResponse)
      .catch(function (err) {
        sendResponse({ ok: false, error: err.message });
      });
    return true;
  }

  if (message.type === 'stop') {
    if (!job) {
      sendResponse({ ok: false, error: 'Không có job nào đang chạy.' });
      return false;
    }
    job.stopped = true;
    job.resolveStop();
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'listEditors') {
    handleListEditors()
      .then(sendResponse)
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

  if (message.type === 'getStatus') {
    sendResponse({ ok: true, running: !!job, sent: job ? job.sent : 0, total: job ? job.total : 0 });
    return false;
  }
});

chrome.alarms.onAlarm.addListener(function (alarm) {
  if (alarm.name === 'job-keepalive' && job) {
    chrome.storage.local.set({ keepalive: Date.now() });
  }
});

function sleep(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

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
  if (job) {
    return { ok: false, error: 'Đang chạy rồi. Hãy dừng job hiện tại trước.' };
  }

  const tab = await findDiscordTab();
  if (!tab) {
    return { ok: false, error: 'Không tìm thấy tab Discord. Hãy mở discord.com trước.' };
  }

  const data = await chrome.storage.local.get(['targetEditor']);
  const cfg = Object.assign({}, config, { targetEditor: data.targetEditor || null });

  var resolveStop;
  var stopPromise = new Promise(function (resolve) { resolveStop = resolve; });

  job = {
    lines: config.lines,
    intervalMs: config.intervalMs,
    jitter: !!config.jitter,
    sent: 0,
    total: config.lines.length * config.loopCount,
    tabId: tab.id,
    config: cfg,
    stopped: false,
    stopPromise: stopPromise,
    resolveStop: resolveStop
  };

  chrome.alarms.create('job-keepalive', { periodInMinutes: 0.5 });
  runLoop();
  return { ok: true };
}

// Pacing runs here so hidden-tab throttling cannot slow down the sends
async function runLoop() {
  while (job && !job.stopped && job.sent < job.total) {
    var lineIdx = job.sent % job.lines.length;
    var loopNum = Math.floor(job.sent / job.lines.length) + 1;
    var text = job.lines[lineIdx].replace(/\{n\}/g, String(loopNum));

    // Race the send against the stop signal so Dừng takes effect immediately,
    // even while a throttled content script is slow to respond.
    var sendP = chrome.tabs.sendMessage(job.tabId, { type: 'sendLine', text: text, config: job.config })
      .catch(function () { return 'SEND_FAILED'; });
    var result = await Promise.race([
      sendP,
      job.stopPromise.then(function () { return 'STOPPED'; })
    ]);
    if (result === 'STOPPED') {
      finishJob('stopped');
      return;
    }
    if (result === 'SEND_FAILED') {
      if (job.stopped) {
        finishJob('stopped');
      } else {
        finishJob('error', 'Tab Discord không phản hồi. Hãy tải lại trang rồi thử lại.');
      }
      return;
    }
    if (!result || result.ok === false) {
      finishJob('error', (result && result.error === 'no-editor')
        ? 'Không tìm thấy ô nhập tin nhắn Discord. Hãy mở kênh chat hoặc tải lại trang.'
        : ((result && result.error) || 'Lỗi khi gửi lệnh.'));
      return;
    }

    job.sent++;
    chrome.action.setBadgeText({ text: String(job.sent) });
    chrome.action.setBadgeBackgroundColor({ color: '#5865F2' });
    chrome.runtime.sendMessage({ type: 'progress', sent: job.sent, total: job.total }).catch(function () {});

    if (job.sent >= job.total) break;
    var effective = job.intervalMs;
    if (job.jitter) effective = Math.round(job.intervalMs * (0.8 + Math.random() * 0.4));
    await Promise.race([sleep(effective), job.stopPromise]);
  }

  if (job && job.stopped) {
    finishJob('stopped');
  } else if (job) {
    finishJob('done');
  }
}

function finishJob(reason, errMsg) {
  if (!job) return;
  chrome.action.setBadgeText({ text: '' });
  chrome.alarms.clear('job-keepalive');
  var sent = job.sent;
  job = null;

  if (reason === 'error') {
    chrome.runtime.sendMessage({ type: 'error', error: errMsg || 'Lỗi không xác định.' }).catch(function () {});
    return;
  }
  if (reason === 'done') {
    chrome.notifications.create('job-done', {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: 'Discord Auto Sender',
      message: 'Đã gửi xong ' + sent + ' lệnh!'
    });
  }
  chrome.runtime.sendMessage({ type: 'finished', reason: reason, sent: sent }).catch(function () {});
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
