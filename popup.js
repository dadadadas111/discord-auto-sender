// popup.js - Discord Auto Sender popup logic
// All UI text in Vietnamese, code comments in English

const cmdLines = document.getElementById('cmdLines');
const loopCount = document.getElementById('loopCount');
const intervalMs = document.getElementById('intervalMs');
const jitter = document.getElementById('jitter');
const startBtn = document.getElementById('startBtn');
const stopBtn = document.getElementById('stopBtn');
const statusDiv = document.getElementById('status');
const scanBtn = document.getElementById('scanBtn');
const editorList = document.getElementById('editorList');
const targetInfo = document.getElementById('targetInfo');

let totalCommands = 0;

function saveState() {
  chrome.storage.local.set({
    cmdLines: cmdLines.value,
    loopCount: loopCount.value,
    intervalMs: intervalMs.value,
    jitter: jitter.checked
  });
}

function restoreState() {
  chrome.storage.local.get(['cmdLines', 'loopCount', 'intervalMs', 'jitter'], function (data) {
    if (data.cmdLines !== undefined) cmdLines.value = data.cmdLines;
    if (data.loopCount !== undefined) loopCount.value = data.loopCount;
    if (data.intervalMs !== undefined) {
      // Migrate old ms-based values (>= 500) to seconds
      var saved = parseFloat(data.intervalMs);
      intervalMs.value = saved >= 500 ? Math.round(saved / 1000) : data.intervalMs;
    }
    if (data.jitter !== undefined) jitter.checked = data.jitter;
  });
}

// Validate and start the job
function onStart() {
  // Validate textarea
  const raw = cmdLines.value.trim();
  if (!raw) {
    alert('Vui lòng nhập ít nhất một lệnh.');
    return;
  }

  // Parse lines: trim, drop empty lines
  const lines = raw.split('\n')
    .map(function (line) { return line.trim(); })
    .filter(function (line) { return line.length > 0; });

  if (lines.length === 0) {
    alert('Vui lòng nhập ít nhất một lệnh.');
    return;
  }

  const loops = parseInt(loopCount.value, 10);
  if (isNaN(loops) || loops < 1) {
    alert('Số lần lặp phải >= 1.');
    return;
  }

  const intervalSec = parseFloat(intervalMs.value);
  if (isNaN(intervalSec) || intervalSec < 0.5) {
    alert('Khoảng cách tối thiểu là 0.5 giây.');
    return;
  }
  const interval = Math.round(intervalSec * 1000);

  const jitterEnabled = jitter.checked;
  totalCommands = lines.length * loops;

  // Send start message to background
  try {
    chrome.runtime.sendMessage({
      type: 'start',
      config: {
        lines: lines,
        loopCount: loops,
        intervalMs: interval,
        jitter: jitterEnabled
      }
    }, function (response) {
      // Runtime might not exist if popup closed, so guard
      if (chrome.runtime.lastError) {
        setStatus('Lỗi: ' + chrome.runtime.lastError.message);
        return;
      }
      if (!response) {
        setStatus('Lỗi: Không nhận được phản hồi từ background.');
        return;
      }
      if (!response.ok) {
        setStatus(response.error || 'Lỗi không xác định.');
      } else {
        startBtn.disabled = true;
        stopBtn.disabled = false;
        setStatus('Đang chạy: 0/' + totalCommands);
      }
    });
  } catch (e) {
    setStatus('Lỗi: ' + e.message);
  }
}

// Stop the running job
function onStop() {
  try {
    chrome.runtime.sendMessage({ type: 'stop' }, function (response) {
      if (chrome.runtime.lastError) {
        startBtn.disabled = false;
        stopBtn.disabled = true;
        setStatus('Lỗi: ' + chrome.runtime.lastError.message);
        return;
      }
      if (!response || !response.ok) {
        startBtn.disabled = false;
        stopBtn.disabled = true;
        setStatus((response && response.error) || 'Lỗi khi dừng.');
        return;
      }
      // Keep Start locked until the real 'finished' event arrives — the job
      // may still be winding down, and starting early would hit "Đang chạy rồi".
      startBtn.disabled = true;
      stopBtn.disabled = true;
      setStatus('Đang dừng…');
    });
  } catch (e) {
    startBtn.disabled = false;
    stopBtn.disabled = true;
    setStatus('Lỗi: ' + e.message);
  }
}

// Update status text
function setStatus(text) {
  statusDiv.textContent = text;
}

// Sync buttons/status with the background on popup open, so a freshly opened
// popup never shows a running job with a disabled Stop button.
function syncJobStatus() {
  chrome.runtime.sendMessage({ type: 'getStatus' }, function (response) {
    if (chrome.runtime.lastError || !response || !response.ok) return;
    if (response.running) {
      startBtn.disabled = true;
      stopBtn.disabled = false;
      setStatus('Đang chạy: ' + response.sent + '/' + response.total);
    } else {
      startBtn.disabled = false;
      stopBtn.disabled = true;
    }
  });
}

// Listen for progress/finished/error messages from background
chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  if (message.type === 'progress') {
    startBtn.disabled = true;
    stopBtn.disabled = false;
    setStatus('Đang chạy: ' + message.sent + '/' + message.total);
  } else if (message.type === 'finished') {
    startBtn.disabled = false;
    stopBtn.disabled = true;
    if (message.reason === 'done') {
      setStatus('Hoàn thành! Đã gửi ' + message.sent + ' lệnh');
    } else if (message.reason === 'stopped') {
      setStatus('Đã dừng sau ' + message.sent + ' lệnh');
    } else {
      setStatus('Hoàn thành: ' + message.sent + ' lệnh');
    }
  } else if (message.type === 'error') {
    startBtn.disabled = false;
    stopBtn.disabled = true;
    setStatus(message.error || 'Lỗi không xác định.');
  }
});

function onScan() {
  scanBtn.disabled = true;
  scanBtn.textContent = 'Đang dò…';
  chrome.runtime.sendMessage({ type: 'listEditors' }, function (response) {
    scanBtn.disabled = false;
    scanBtn.textContent = '🎯 Dò ô nhập tin trên Discord';
    if (chrome.runtime.lastError || !response || !response.ok) {
      setStatus('Lỗi: ' + ((response && response.error) || 'Không thể dò ô nhập.'));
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
      setStatus('Lỗi khi lưu lựa chọn.');
      return;
    }
    var items = editorList.querySelectorAll('.editor-item');
    for (var i = 0; i < items.length; i++) items[i].classList.remove('selected');
    row.classList.add('selected');
    targetInfo.textContent = target
      ? 'Ô đang dùng: ' + target.label
      : 'Chế độ tự động (ưu tiên ô chat).';
    setStatus('Đã cập nhật ô nhập tin.');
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

// Wire up event listeners
startBtn.addEventListener('click', onStart);
stopBtn.addEventListener('click', onStop);
cmdLines.addEventListener('input', saveState);
loopCount.addEventListener('change', saveState);
intervalMs.addEventListener('change', saveState);
jitter.addEventListener('change', saveState);
scanBtn.addEventListener('click', onScan);
restoreState();
restoreTargetInfo();
syncJobStatus();
