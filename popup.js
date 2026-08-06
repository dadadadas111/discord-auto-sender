// popup.js - Discord Auto Sender popup logic
// Sessions UI: each session is an independent command set; the background runs
// them one at a time through a single queue.

const sessionList = document.getElementById('sessionList');
const addSessionBtn = document.getElementById('addSessionBtn');
const scanBtn = document.getElementById('scanBtn');
const editorList = document.getElementById('editorList');
const targetInfo = document.getElementById('targetInfo');

let sessions = [];

const STATUS_TEXT = {
  ready: 'Sẵn sàng',
  running: 'Đang chạy',
  paused: '⏸ Tạm dừng',
  done: 'Hoàn thành',
  stopped: 'Đã dừng',
  error: 'Lỗi'
};

function saveSessions() {
  chrome.storage.local.set({ sessions: sessions });
}

function loadSessions(cb) {
  chrome.storage.local.get(['sessions'], function (data) {
    if (Array.isArray(data.sessions) && data.sessions.length > 0) {
      sessions = data.sessions;
    } else {
      sessions = [newSessionConfig()];
      saveSessions();
    }
    cb();
  });
}

function newSessionConfig() {
  return {
    id: 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: 'Session ' + (sessions.length + 1),
    lines: '!mine\n!dig',
    loopCount: 10,
    intervalSec: 2,
    jitter: true
  };
}

function render() {
  sessionList.innerHTML = '';
  sessions.forEach(function (cfg) {
    sessionList.appendChild(buildCard(cfg));
  });
}

function buildCard(cfg) {
  const card = document.createElement('div');
  card.className = 'session-card';
  card.dataset.id = cfg.id;

  const head = document.createElement('div');
  head.className = 'session-head';

  const nameInput = document.createElement('input');
  nameInput.className = 'session-name';
  nameInput.value = cfg.name;
  nameInput.placeholder = 'Tên session';
  nameInput.addEventListener('input', function () {
    cfg.name = nameInput.value || 'Session';
    saveSessions();
  });

  const startBtn = document.createElement('button');
  startBtn.className = 'btn session-start';
  startBtn.textContent = '▶';
  startBtn.title = 'Chạy session này';
  startBtn.addEventListener('click', function () {
    if (card._paused) {
      resumeSession(cfg.id);
    } else {
      startSession(cfg);
    }
  });

  const stopBtn = document.createElement('button');
  stopBtn.className = 'btn session-stop';
  stopBtn.textContent = '■';
  stopBtn.title = 'Dừng session này';
  stopBtn.disabled = true;
  stopBtn.addEventListener('click', function () { stopSession(cfg.id); });

  const delBtn = document.createElement('button');
  delBtn.className = 'btn session-del';
  delBtn.textContent = '✕';
  delBtn.title = 'Xoá session';
  delBtn.addEventListener('click', function () {
    if (delBtn.disabled) return;
    sessions = sessions.filter(function (s) { return s.id !== cfg.id; });
    saveSessions();
    render();
  });

  head.appendChild(nameInput);
  head.appendChild(startBtn);
  head.appendChild(stopBtn);
  head.appendChild(delBtn);

  const body = document.createElement('div');
  body.className = 'session-body';

  const linesArea = document.createElement('textarea');
  linesArea.className = 'session-lines';
  linesArea.rows = 2;
  linesArea.value = cfg.lines;
  linesArea.placeholder = '!mine\n!dig';
  linesArea.addEventListener('input', function () {
    cfg.lines = linesArea.value;
    saveSessions();
  });

  const params = document.createElement('div');
  params.className = 'session-params';

  params.appendChild(document.createTextNode('Khoảng (s):'));
  const intervalInput = document.createElement('input');
  intervalInput.type = 'number';
  intervalInput.className = 'session-interval';
  intervalInput.min = '0.5';
  intervalInput.step = '0.5';
  intervalInput.value = String(cfg.intervalSec);
  intervalInput.addEventListener('change', function () {
    const v = parseFloat(intervalInput.value);
    if (!isNaN(v) && v >= 0.5) {
      cfg.intervalSec = v;
      saveSessions();
    } else {
      intervalInput.value = String(cfg.intervalSec);
    }
  });
  params.appendChild(intervalInput);

  params.appendChild(document.createTextNode(' Số lần:'));
  const countInput = document.createElement('input');
  countInput.type = 'number';
  countInput.className = 'session-count';
  countInput.min = '1';
  countInput.value = String(cfg.loopCount);
  countInput.addEventListener('change', function () {
    const v = parseInt(countInput.value, 10);
    if (!isNaN(v) && v >= 1) {
      cfg.loopCount = v;
      saveSessions();
    } else {
      countInput.value = String(cfg.loopCount);
    }
  });
  params.appendChild(countInput);

  const jitterLabel = document.createElement('label');
  const jitterBox = document.createElement('input');
  jitterBox.type = 'checkbox';
  jitterBox.className = 'session-jitter';
  jitterBox.checked = !!cfg.jitter;
  jitterBox.addEventListener('change', function () {
    cfg.jitter = jitterBox.checked;
    saveSessions();
  });
  jitterLabel.appendChild(jitterBox);
  jitterLabel.appendChild(document.createTextNode(' ±20%'));
  params.appendChild(jitterLabel);

  const statusDiv = document.createElement('div');
  statusDiv.className = 'session-status';
  statusDiv.textContent = STATUS_TEXT.ready;

  body.appendChild(linesArea);
  body.appendChild(params);
  body.appendChild(statusDiv);

  card.appendChild(head);
  card.appendChild(body);

  card._status = statusDiv;
  card._startBtn = startBtn;
  card._stopBtn = stopBtn;
  card._delBtn = delBtn;

  return card;
}

function cardFor(id) {
  return sessionList.querySelector('.session-card[data-id="' + id + '"]');
}

function setRowStatusText(id, text) {
  const card = cardFor(id);
  if (card) card._status.textContent = text;
}

function setRowRunning(id, sent, total) {
  const card = cardFor(id);
  if (!card) return;
  card._paused = false;
  card._startBtn.textContent = '▶';
  card._status.textContent = STATUS_TEXT.running + ': ' + sent + '/' + total;
  card._startBtn.disabled = true;
  card._stopBtn.disabled = false;
  card._delBtn.disabled = true;
}

function setRowPaused(id, sent, total) {
  const card = cardFor(id);
  if (!card) return;
  card._paused = true;
  card._status.textContent = STATUS_TEXT.paused + ' (captcha) — ' + sent + '/' + total;
  card._startBtn.textContent = '▶ Tiếp tục';
  card._startBtn.disabled = false;
  card._stopBtn.disabled = false;
  card._delBtn.disabled = true;
}

function setRowIdle(id) {
  const card = cardFor(id);
  if (!card) return;
  card._paused = false;
  card._startBtn.textContent = '▶';
  card._status.textContent = STATUS_TEXT.ready;
  card._startBtn.disabled = false;
  card._stopBtn.disabled = true;
  card._delBtn.disabled = false;
}

function startSession(cfg) {
  const lines = cfg.lines.split('\n')
    .map(function (l) { return l.trim(); })
    .filter(function (l) { return l.length > 0; });
  if (lines.length === 0) {
    setRowStatusText(cfg.id, STATUS_TEXT.error + ': không có lệnh');
    return;
  }
  chrome.runtime.sendMessage({
    type: 'startSession',
    session: {
      id: cfg.id,
      name: cfg.name,
      lines: lines,
      loopCount: cfg.loopCount,
      intervalMs: Math.round(cfg.intervalSec * 1000),
      jitter: cfg.jitter
    }
  }, function (response) {
    if (chrome.runtime.lastError || !response || !response.ok) {
      setRowStatusText(cfg.id, STATUS_TEXT.error + ': ' + ((response && response.error) || 'không thể chạy'));
      return;
    }
    setRowRunning(cfg.id, 0, lines.length * cfg.loopCount);
  });
}

function stopSession(id) {
  chrome.runtime.sendMessage({ type: 'stopSession', id: id }, function (response) {
    if (chrome.runtime.lastError || !response || !response.ok) {
      setRowStatusText(id, STATUS_TEXT.error + ': ' + ((response && response.error) || 'không thể dừng'));
      return;
    }
    setRowStatusText(id, 'Đang dừng…');
  });
}

function resumeSession(id) {
  chrome.runtime.sendMessage({ type: 'resumeSession', id: id }, function (response) {
    if (chrome.runtime.lastError || !response || !response.ok) {
      setRowStatusText(id, STATUS_TEXT.error + ': ' + ((response && response.error) || 'không thể tiếp tục'));
      return;
    }
    syncStatus();
  });
}

// Sync all rows with the background's active sessions (used on popup open and
// after any session finishes, since parallel sessions keep running).
function syncStatus() {
  chrome.runtime.sendMessage({ type: 'getStatus' }, function (response) {
    if (chrome.runtime.lastError || !response || !response.ok) return;
    sessions.forEach(function (cfg) { setRowIdle(cfg.id); });
    (response.sessions || []).forEach(function (s) {
      if (s.paused) {
        setRowPaused(s.id, s.sent, s.total);
      } else {
        setRowRunning(s.id, s.sent, s.total);
      }
    });
  });
}

// Listen for progress/finished/paused messages from background
chrome.runtime.onMessage.addListener(function (message) {
  if (message.type === 'progress') {
    setRowRunning(message.sessionId, message.sent, message.total);
  } else if (message.type === 'paused') {
    syncStatus();
  } else if (message.type === 'finished') {
    const card = cardFor(message.sessionId);
    if (!card) return;
    card._paused = false;
    card._startBtn.textContent = '▶';
    card._startBtn.disabled = false;
    card._stopBtn.disabled = true;
    card._delBtn.disabled = false;
    if (message.reason === 'done') {
      card._status.textContent = STATUS_TEXT.done + ' (' + message.sent + ' lệnh)';
    } else if (message.reason === 'stopped') {
      card._status.textContent = STATUS_TEXT.stopped + ' (' + message.sent + ' lệnh)';
    } else {
      card._status.textContent = STATUS_TEXT.error + ': ' + (message.error || '');
    }
    syncStatus();
  }
});

function onScan() {
  scanBtn.disabled = true;
  scanBtn.textContent = 'Đang dò…';
  chrome.runtime.sendMessage({ type: 'listEditors' }, function (response) {
    scanBtn.disabled = false;
    scanBtn.textContent = '🎯 Dò ô nhập tin trên Discord';
    if (chrome.runtime.lastError || !response || !response.ok) {
      targetInfo.textContent = 'Lỗi: ' + ((response && response.error) || 'Không thể dò ô nhập.');
      return;
    }
    renderEditorList(response.editors || []);
  });
}

function renderEditorList(editors) {
  editorList.innerHTML = '';
  var autoRow = document.createElement('label');
  autoRow.className = 'editor-item';
  autoRow.textContent = '🔄 Tự động (đề xuất)';
  autoRow.addEventListener('click', function () { selectTarget(null, autoRow); });
  editorList.appendChild(autoRow);

  editors.forEach(function (ed) {
    var item = document.createElement('label');
    item.className = 'editor-item';
    var title = document.createElement('span');
    title.textContent = ed.label;
    var meta = document.createElement('span');
    meta.className = 'editor-meta';
    meta.textContent = (ed.ariaLabel ? 'aria-label: ' + ed.ariaLabel + ' | ' : '') +
      (ed.placeholder ? 'placeholder: ' + ed.placeholder : '');
    item.appendChild(title);
    item.appendChild(meta);
    item.addEventListener('click', function () { selectTarget(ed, item); });
    editorList.appendChild(item);
  });

  editorList.classList.add('show');
}

function selectTarget(target, row) {
  chrome.runtime.sendMessage({ type: 'setTarget', target: target }, function (response) {
    if (chrome.runtime.lastError || !response || !response.ok) {
      targetInfo.textContent = 'Lỗi khi lưu lựa chọn.';
      return;
    }
    var items = editorList.querySelectorAll('.editor-item');
    for (var i = 0; i < items.length; i++) items[i].classList.remove('selected');
    row.classList.add('selected');
    targetInfo.textContent = target
      ? 'Ô đang dùng: ' + target.label
      : 'Chế độ tự động (ưu tiên ô chat).';
  });
}

function restoreTargetInfo() {
  chrome.runtime.sendMessage({ type: 'getTarget' }, function (response) {
    if (chrome.runtime.lastError || !response || !response.ok) return;
    targetInfo.textContent = (response.target && !response.target.auto)
      ? 'Ô đang dùng: ' + response.target.label
      : 'Chế độ tự động (ưu tiên ô chat).';
  });
}

addSessionBtn.addEventListener('click', function () {
  sessions.push(newSessionConfig());
  saveSessions();
  render();
  syncStatus();
});
scanBtn.addEventListener('click', onScan);
loadSessions(function () {
  render();
  restoreTargetInfo();
  syncStatus();
});
