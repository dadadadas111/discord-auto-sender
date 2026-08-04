// background.js - Discord Auto Sender service worker
// Owns a FIFO queue of sessions; a single worker runs one session at a time
// so sessions never interleave in the same Discord chat box.

let queue = [];
let current = null;

chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  if (message.type === 'enqueue') {
    handleEnqueue(message.sessions)
      .then(sendResponse)
      .catch(function (err) { sendResponse({ ok: false, error: err.message }); });
    return true;
  }

  if (message.type === 'stopSession') {
    sendResponse(stopSessionById(message.id));
    return false;
  }

  if (message.type === 'stopAll') {
    queue = [];
    if (current) {
      current.stopped = true;
      current.resolveStop();
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'listEditors') {
    handleListEditors()
      .then(sendResponse)
      .catch(function (err) { sendResponse({ ok: false, error: err.message }); });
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
    sendResponse({
      ok: true,
      running: !!current,
      current: current ? { id: current.id, name: current.name, sent: current.sent, total: current.total } : null,
      queue: queue.map(function (s) { return { id: s.id, name: s.name, sent: s.sent, total: s.total }; })
    });
    return false;
  }
});

chrome.alarms.onAlarm.addListener(function (alarm) {
  if (alarm.name === 'job-keepalive' && (current || queue.length > 0)) {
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

async function handleEnqueue(sessions) {
  if (!Array.isArray(sessions) || sessions.length === 0) {
    return { ok: false, error: 'Không có session nào để chạy.' };
  }
  const tab = await findDiscordTab();
  if (!tab) {
    return { ok: false, error: 'Không tìm thấy tab Discord. Hãy mở discord.com trước.' };
  }
  const data = await chrome.storage.local.get(['targetEditor']);

  const results = [];
  sessions.forEach(function (req) {
    if (!req.lines || !Array.isArray(req.lines) || req.lines.length === 0) {
      results.push({ id: req.id, ok: false, error: 'Session "' + (req.name || '?') + '": không có lệnh.' });
      return;
    }
    if (typeof req.loopCount !== 'number' || req.loopCount < 1) {
      results.push({ id: req.id, ok: false, error: 'Số lần lặp không hợp lệ.' });
      return;
    }
    if (typeof req.intervalMs !== 'number' || req.intervalMs < 500) {
      results.push({ id: req.id, ok: false, error: 'Khoảng cách tối thiểu 0.5 giây.' });
      return;
    }
    const active = (current && current.id === req.id) || queue.some(function (s) { return s.id === req.id; });
    if (active) {
      results.push({ id: req.id, ok: false, error: 'Session đã trong hàng đợi.' });
      return;
    }
    queue.push({
      id: req.id,
      name: req.name || 'Session',
      lines: req.lines,
      intervalMs: req.intervalMs,
      jitter: !!req.jitter,
      sent: 0,
      total: req.lines.length * req.loopCount,
      tabId: tab.id,
      config: Object.assign({}, req, { targetEditor: data.targetEditor || null }),
      stopped: false
    });
    results.push({ id: req.id, ok: true });
  });

  if (queue.length > 0) {
    chrome.alarms.create('job-keepalive', { periodInMinutes: 0.5 });
  }
  pump();
  return { ok: true, results: results };
}

function stopSessionById(id) {
  if (current && current.id === id) {
    current.stopped = true;
    current.resolveStop();
    return { ok: true };
  }
  const idx = queue.findIndex(function (s) { return s.id === id; });
  if (idx >= 0) {
    queue.splice(idx, 1);
    return { ok: true, removed: true };
  }
  return { ok: false, error: 'Không tìm thấy session.' };
}

// Single worker: takes the next queued session only when nothing is running,
// so two sessions can never send into the same chat box at once.
function pump() {
  if (current) return;
  while (queue.length > 0) {
    const s = queue.shift();
    if (s.stopped) continue;
    current = s;
    runSession(s);
    return;
  }
  chrome.alarms.clear('job-keepalive');
}

// Pacing runs here so hidden-tab throttling cannot slow down the sends
async function runSession(s) {
  var resolveStop;
  var stopPromise = new Promise(function (resolve) { resolveStop = resolve; });
  s.stopPromise = stopPromise;
  s.resolveStop = resolveStop;
  s.stopped = false;

  while (!s.stopped && s.sent < s.total) {
    var lineIdx = s.sent % s.lines.length;
    var loopNum = Math.floor(s.sent / s.lines.length) + 1;
    var text = s.lines[lineIdx].replace(/\{n\}/g, String(loopNum));

    // Race the send against the stop signal so Dừng takes effect immediately,
    // even while a throttled content script is slow to respond.
    var sendP = chrome.tabs.sendMessage(s.tabId, { type: 'sendLine', text: text, config: s.config })
      .catch(function () { return 'SEND_FAILED'; });
    var result = await Promise.race([
      sendP,
      s.stopPromise.then(function () { return 'STOPPED'; })
    ]);
    if (result === 'STOPPED') {
      finishSession(s, 'stopped');
      return;
    }
    if (result === 'SEND_FAILED') {
      if (s.stopped) {
        finishSession(s, 'stopped');
      } else {
        finishSession(s, 'error', 'Tab Discord không phản hồi. Hãy tải lại trang rồi thử lại.');
      }
      return;
    }
    if (!result || result.ok === false) {
      finishSession(s, 'error', (result && result.error === 'no-editor')
        ? 'Không tìm thấy ô nhập tin nhắn Discord. Hãy mở kênh chat hoặc tải lại trang.'
        : ((result && result.error) || 'Lỗi khi gửi lệnh.'));
      return;
    }

    s.sent++;
    chrome.action.setBadgeText({ text: String(s.sent) });
    chrome.action.setBadgeBackgroundColor({ color: '#5865F2' });
    chrome.runtime.sendMessage({ type: 'progress', sessionId: s.id, name: s.name, sent: s.sent, total: s.total }).catch(function () {});

    if (s.sent >= s.total) break;
    var effective = s.intervalMs;
    if (s.jitter) effective = Math.round(s.intervalMs * (0.8 + Math.random() * 0.4));
    await Promise.race([sleep(effective), s.stopPromise]);
  }

  if (s.stopped) {
    finishSession(s, 'stopped');
  } else {
    finishSession(s, 'done');
  }
}

function finishSession(s, reason, errMsg) {
  if (current !== s) return;
  current = null;
  chrome.action.setBadgeText({ text: '' });
  const sent = s.sent;

  if (reason === 'error') {
    chrome.runtime.sendMessage({ type: 'finished', sessionId: s.id, name: s.name, reason: 'error', error: errMsg || 'Lỗi không xác định.' }).catch(function () {});
  } else {
    if (reason === 'done') {
      chrome.notifications.create('job-done', {
        type: 'basic',
        iconUrl: 'icons/icon128.png',
        title: 'Discord Auto Sender',
        message: 'Session "' + s.name + '" đã gửi xong ' + sent + ' lệnh!'
      });
    }
    chrome.runtime.sendMessage({ type: 'finished', sessionId: s.id, name: s.name, reason: reason, sent: sent }).catch(function () {});
  }
  pump();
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
