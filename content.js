// content.js - Discord Auto Sender content script
// Handles typing into Discord's Slate editor and sending messages

chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  if (message.type === 'sendLine') {
    sendLine(message.text, message.config)
      .then(function () {
        sendResponse({ ok: true });
      })
      .catch(function (e) {
        sendResponse({ ok: false, error: e.message });
      });
    return true;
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

// Type the text and send it. Enter is dispatched right after inserting; if
// Discord hasn't sent (text still present 250ms later), click the Send button.
function sendLine(text, config) {
  return new Promise(function (resolve, reject) {
    var editor = findEditor(config);
    if (!editor) {
      reject(new Error('no-editor'));
      return;
    }

    editor.focus();
    document.execCommand('selectAll');
    document.execCommand('insertText', false, text);

    var enterEvent = new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true
    });
    editor.dispatchEvent(enterEvent);

    setTimeout(function () {
      if (editor.textContent.trim().length > 0) {
        var sendBtn = findSendButton(editor);
        if (sendBtn) sendBtn.click();
      }
      resolve();
    }, 250);
  });
}

function findSendButton(editor) {
  var container = editor.closest('[class*="channelTextArea"], main form, form') || document;
  var byLabel = container.querySelector('button[aria-label="Send"], button[aria-label="Gửi"]');
  if (byLabel && !byLabel.disabled) return byLabel;
  var row = container.querySelector('[class*="buttons"]');
  if (row) {
    var btns = row.querySelectorAll('button:not([disabled])');
    if (btns.length) return btns[btns.length - 1];
  }
  return null;
}
