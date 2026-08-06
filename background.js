// background.js - Discord Auto Sender service worker
// Sessions run in parallel, each with its own pacing; a shared send lock
// serializes the actual typing so sessions never fight over the chat box.

let sessions = {};
let lockChain = Promise.resolve();

chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  if (message.type === 'startSession') {
    startSession(message.session)
      .then(sendResponse)
      .catch(function (err) { sendResponse({ ok: false, error: err.message }); });
    return true;
  }

  if (message.type === 'stopSession') {
    sendResponse(stopSessionById(message.id));
    return false;
  }

  if (message.type === 'stopAll') {
    Object.keys(sessions).forEach(function (id) {
      sessions[id].stopped = true;
      if (sessions[id].resolveStop) sessions[id].resolveStop();
    });
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'resumeSession') {
    sendResponse(resumeSessionById(message.id));
    return false;
  }

  if (message.type === 'challengeDetected') {
    pauseAllForChallenge();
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
      running: Object.keys(sessions).length > 0,
      sessions: Object.keys(sessions).map(function (id) {
        const s = sessions[id];
        return { id: s.id, name: s.name, sent: s.sent, total: s.total, paused: !!s.paused };
      })
    });
    return false;
  }
});

chrome.alarms.onAlarm.addListener(function (alarm) {
  if (alarm.name === 'job-keepalive' && Object.keys(sessions).length > 0) {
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

// Promise-chain mutex: acquisitions are FIFO; every acquirer MUST call the
// returned release() exactly once or the whole chain deadlocks.
function acquireSendLock() {
  const prev = lockChain;
  let release;
  lockChain = new Promise(function (resolve) { release = resolve; });
  return prev.then(function () { return release; });
}

async function startSession(req) {
  if (!req.lines || !Array.isArray(req.lines) || req.lines.length === 0) {
    return { ok: false, error: 'Session "' + (req.name || '?') + '": không có lệnh.' };
  }
  if (typeof req.loopCount !== 'number' || req.loopCount < 1) {
    return { ok: false, error: 'Số lần lặp không hợp lệ.' };
  }
  if (typeof req.intervalMs !== 'number' || req.intervalMs < 500) {
    return { ok: false, error: 'Khoảng cách tối thiểu 0.5 giây.' };
  }
  if (sessions[req.id]) {
    return { ok: false, error: 'Session đang hoạt động.' };
  }
  const tab = await findDiscordTab();
  if (!tab) {
    return { ok: false, error: 'Không tìm thấy tab Discord. Hãy mở discord.com trước.' };
  }
  const data = await chrome.storage.local.get(['targetEditor']);

  const s = {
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
  };
  sessions[req.id] = s;
  chrome.alarms.create('job-keepalive', { periodInMinutes: 0.5 });
  updateBadge();
  runSession(s);
  return { ok: true };
}

function stopSessionById(id) {
  const s = sessions[id];
  if (!s) {
    return { ok: false, error: 'Không tìm thấy session.' };
  }
  s.stopped = true;
  if (s.resolveStop) s.resolveStop();
  return { ok: true };
}

// Pause every running session: progress is kept, sends stop after the current
// one finishes, and the user resumes manually after solving the captcha.
function pauseAllForChallenge() {
  const active = Object.keys(sessions).filter(function (id) { return !sessions[id].stopped; });
  if (active.length === 0) return;
  if (active.every(function (id) { return sessions[id].paused; })) return;

  active.forEach(function (id) {
    const s = sessions[id];
    s.paused = true;
    s.resumePromise = new Promise(function (resolve) { s.resolveResume = resolve; });
  });

  chrome.action.setBadgeText({ text: '⚠' });
  chrome.notifications.create('challenge', {
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title: '⚠ Cloudflare challenge!',
    message: 'Discord báo captcha/Cloudflare — đã tạm dừng ' + active.length + ' session. Vào Discord giải rồi bấm ▶ Tiếp tục.'
  });
  chrome.runtime.sendMessage({ type: 'paused', count: active.length }).catch(function () {});
}

function resumeSessionById(id) {
  const s = sessions[id];
  if (!s) return { ok: false, error: 'Không tìm thấy session.' };
  if (!s.paused) return { ok: false, error: 'Session không ở trạng thái tạm dừng.' };
  s.paused = false;
  if (s.resolveResume) {
    s.resolveResume();
    s.resolveResume = null;
  }
  if (Object.keys(sessions).every(function (id2) { return !sessions[id2].paused; })) {
    updateBadge();
  }
  return { ok: true };
}

function updateBadge() {
  const count = Object.keys(sessions).length;
  chrome.action.setBadgeText({ text: count > 0 ? String(count) : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#5865F2' });
}

// Each session paces itself with its own interval; the shared lock makes every
// send atomic, so two sessions can never type into the same box at the same
// time. Stop takes effect after the current send (or lock wait) finishes.
async function runSession(s) {
  var resolveStop;
  var stopPromise = new Promise(function (resolve) { resolveStop = resolve; });
  s.stopPromise = stopPromise;
  s.resolveStop = resolveStop;

  while (!s.stopped && s.sent < s.total) {
    if (s.paused) {
      await Promise.race([s.resumePromise, s.stopPromise]);
      if (s.stopped) {
        finishSession(s, 'stopped');
        return;
      }
      continue;
    }

    var lineIdx = s.sent % s.lines.length;
    var loopNum = Math.floor(s.sent / s.lines.length) + 1;
    var text = s.lines[lineIdx].replace(/\{n\}/g, String(loopNum));

    var release = await acquireSendLock();
    if (s.stopped) {
      release();
      finishSession(s, 'stopped');
      return;
    }

    var result;
    try {
      result = await chrome.tabs.sendMessage(s.tabId, { type: 'sendLine', text: text, config: s.config });
    } catch (e) {
      release();
      finishSession(s, 'error', 'Tab Discord không phản hồi. Hãy tải lại trang rồi thử lại.');
      return;
    }
    release();

    if (!result || result.ok === false) {
      finishSession(s, 'error', (result && result.error === 'no-editor')
        ? 'Không tìm thấy ô nhập tin nhắn Discord. Hãy mở kênh chat hoặc tải lại trang.'
        : ((result && result.error) || 'Lỗi khi gửi lệnh.'));
      return;
    }

    s.sent++;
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
  if (sessions[s.id] !== s) return;
  delete sessions[s.id];
  updateBadge();
  if (Object.keys(sessions).length === 0) {
    chrome.alarms.clear('job-keepalive');
  }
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
