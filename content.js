// content.js - Discord Auto Sender content script
// Handles typing into Discord's Slate editor and sending messages

// Module-level state
var running = false;
var stopRequested = false;

chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  if (message.type === 'start') {
    if (running) {
      sendResponse({ ok: false, error: 'Đang chạy rồi' });
      return false;
    }
    running = true;
    stopRequested = false;
    // Fire and forget — runJob handles its own reporting
    runJob(message.config);
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'stop') {
    stopRequested = true;
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'listEditors') {
    var list = candidates().map(function (c) {
      return {
        label: editorLabel(c.desc),
        ariaLabel: c.desc.ariaLabel,
        placeholder: c.desc.placeholder,
        inChatArea: c.desc.inChatArea,
        inSearch: c.desc.inSearch,
        inDialog: c.desc.inDialog
      };
    });
    sendResponse({ ok: true, editors: list });
    return false;
  }
});

function isVisible(el) {
  return el.getClientRects().length > 0;
}

function describe(el) {
  var aria = el.getAttribute('aria-label') || '';
  var ph = el.getAttribute('data-placeholder') || '';
  if (!ph && el.parentElement) {
    var phEl = el.parentElement.querySelector('[class*="placeholder"]');
    if (phEl) ph = phEl.textContent.trim();
  }
  return {
    ariaLabel: aria,
    placeholder: ph,
    inChatArea: !!el.closest('[class*="channelTextArea"]'),
    inSearch: !!el.closest('[class*="searchBar"],[class*="searchResults"],[class*="quickSwitcher"],[role="combobox"]'),
    inDialog: !!el.closest('[role="dialog"],[class*="modal"]')
  };
}

function candidates() {
  var els = document.querySelectorAll('[data-slate-editor="true"], .DraftEditor-root [contenteditable="true"]');
  var out = [];
  for (var i = 0; i < els.length; i++) {
    if (!isVisible(els[i])) continue;
    out.push({ el: els[i], desc: describe(els[i]) });
  }
  return out;
}

function matchesTarget(desc, target) {
  if (target.inChatArea !== desc.inChatArea) return false;
  if (target.inSearch !== desc.inSearch) return false;
  if (target.inDialog !== desc.inDialog) return false;
  if (target.ariaLabel && desc.ariaLabel && target.ariaLabel !== desc.ariaLabel) return false;
  if (target.placeholder && desc.placeholder && target.placeholder !== desc.placeholder) return false;
  return true;
}

function editorLabel(desc) {
  var name = desc.ariaLabel || desc.placeholder || '';
  if (desc.inSearch) return '🔍 Tìm kiếm' + (name ? ': ' + name : '');
  if (desc.inDialog) return '🗔 Hộp thoại' + (name ? ': ' + name : '');
  if (desc.inChatArea) return '💬 Chat' + (name ? ': ' + name : '');
  return '📝 Ô nhập' + (name ? ': ' + name : '');
}

// Priority chain: prefer the composer-scoped editor (the search box lives in the
// channel header, outside the chat form). Last visible match wins because the
// chat input is the bottom-most editor on the page.
function findEditor(config) {
  var target = config && config.targetEditor;
  if (target && !target.auto) {
    var all = candidates();
    for (var i = 0; i < all.length; i++) {
      if (matchesTarget(all[i].desc, target)) return all[i].el;
    }
  }

  var selectors = [
    'form [data-slate-editor="true"][role="textbox"]',
    '[class*="channelTextArea"] [data-slate-editor="true"][role="textbox"]',
    '[aria-label^="Message "][data-slate-editor="true"]',
    '[data-slate-editor="true"]'
  ];
  var blocked = '[class*="searchBar"],[class*="searchResults"],[class*="quickSwitcher"],[role="combobox"],[role="dialog"],[class*="modal"]';

  for (var s = 0; s < selectors.length; s++) {
    var els = document.querySelectorAll(selectors[s]);
    var best = null;
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (!isVisible(el)) continue;
      if (el.closest(blocked)) continue;
      if (el.getAttribute('aria-label') === 'Search') continue;
      best = el;
    }
    if (best) return best;
  }
  return null;
}

// Send a single line into Discord's editor and press Enter
// Resolves only after Enter has been dispatched, so progress counts match real sends
function sendLine(text, config) {
  return new Promise(function (resolve, reject) {
    var editor = findEditor(config);
    if (!editor) {
      reject(new Error('no-editor'));
      return;
    }

    // Focus the editor
    editor.focus();

    // Select all existing content and replace with our text
    document.execCommand('selectAll');
    document.execCommand('insertText', false, text);

    // Wait a tiny bit for Discord to process the input
    // Then simulate pressing Enter to send
    setTimeout(function () {
      var enterEventDown = new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
        bubbles: true
      });
      var enterEventUp = new KeyboardEvent('keyup', {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
        bubbles: true
      });
      editor.dispatchEvent(enterEventDown);
      editor.dispatchEvent(enterEventUp);
      resolve();
    }, 30);
  });
}

// Sleep helper
function sleep(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms);
  });
}

// Main job loop
async function runJob(config) {
  var lines = config.lines;
  var loopCount = config.loopCount;
  var intervalMs = config.intervalMs;
  var jitter = config.jitter;

  var total = lines.length * loopCount;
  var sent = 0;

  for (var i = 1; i <= loopCount; i++) {
    if (stopRequested) {
      finish('stopped', sent);
      return;
    }

    for (var j = 0; j < lines.length; j++) {
      if (stopRequested) {
        finish('stopped', sent);
        return;
      }

      var line = lines[j];
      // Replace {n} with current loop iteration
      var text = line.replace(/\{n\}/g, String(i));

      try {
        await sendLine(text, config);
        sent++;

        // Report progress back to background
        chrome.runtime.sendMessage({
          type: 'progress',
          sent: sent,
          total: total
        });
      } catch (e) {
        if (e.message === 'no-editor') {
          chrome.runtime.sendMessage({
            type: 'error',
            error: 'Không tìm thấy ô nhập tin nhắn Discord. Hãy mở kênh chat hoặc tải lại trang.'
          });
          running = false;
          return;
        }
        // Other errors — still count as sent attempt, continue
        sent++;
        chrome.runtime.sendMessage({
          type: 'progress',
          sent: sent,
          total: total
        });
      }

      // Don't sleep after the very last command
      var isLast = (i === loopCount && j === lines.length - 1);
      if (!isLast) {
        // Calculate effective interval with optional jitter
        var effective = intervalMs;
        if (jitter) {
          effective = Math.round(intervalMs * (0.8 + Math.random() * 0.4));
        }
        await sleep(effective);
      }
    }
  }

  finish('done', sent);
}

// Finish the job and report
function finish(reason, sent) {
  running = false;
  chrome.runtime.sendMessage({
    type: 'finished',
    reason: reason,
    sent: sent
  });
}
