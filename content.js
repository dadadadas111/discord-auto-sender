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

// Insert text at the Slate MODEL level. execCommand only touches the DOM and
// produces ghost text (placeholder stays, Enter won't send); slate-react
// updates its model from a NATIVE beforeinput listener, which a dispatched
// InputEvent reaches (verified pattern for Discord: insertFromPaste + input).
function insertViaBeforeInput(editor, text) {
  editor.dispatchEvent(new InputEvent('beforeinput', {
    inputType: 'insertFromPaste',
    data: text,
    bubbles: true,
    cancelable: true
  }));
  editor.dispatchEvent(new InputEvent('input', {
    inputType: 'insertFromPaste',
    data: text,
    bubbles: true
  }));
}

function clearEditorContent(editor) {
  document.execCommand('selectAll');
  document.execCommand('delete');
}

function placeCaretAtEnd(editor) {
  var range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  var sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

// Type the text into the Slate model, then send via Enter; if Discord ignores
// Enter (text still present 250ms later), click the Send button.
function sendLine(text, config) {
  return new Promise(function (resolve, reject) {
    var editor = findEditor(config);
    if (!editor) {
      reject(new Error('no-editor'));
      return;
    }

    editor.focus();
    clearEditorContent(editor);
    placeCaretAtEnd(editor);
    insertViaBeforeInput(editor, text);

    setTimeout(function () {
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
    }, 100);
  });
}

// Only the real Send button counts: aria-label Send/Gửi, inside the same
// composer, enabled. Returns null when Send is disabled so we never click the
// emoji/sticker picker buttons that live in the same action row.
function findSendButton(editor) {
  var container = editor.closest('[class*="channelTextArea"], main form, form') || document;
  var btn = container.querySelector('button[aria-label="Send"], button[aria-label="Gửi"]');
  return (btn && !btn.disabled) ? btn : null;
}

// Cloudflare/captcha watch: when a NEW Discord message mentions a challenge,
// tell the background to pause all sessions until the user solves it.
const CHALLENGE_KEYWORDS = ['cloudflare', 'turnstile', 'captcha', 'challenge', 'anti-bot', 'antibot'];

function watchChallenges() {
  const observer = new MutationObserver(function (mutations) {
    for (var i = 0; i < mutations.length; i++) {
      var added = mutations[i].addedNodes;
      for (var j = 0; j < added.length; j++) {
        var node = added[j];
        if (node.nodeType !== 1 || !node.matches) continue;
        if (!node.matches('li[id^="chat-messages-"], [data-list-item-id]')) continue;
        var text = node.textContent.toLowerCase();
        for (var k = 0; k < CHALLENGE_KEYWORDS.length; k++) {
          if (text.indexOf(CHALLENGE_KEYWORDS[k]) !== -1) {
            chrome.runtime.sendMessage({ type: 'challengeDetected' });
            break;
          }
        }
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
}

watchChallenges();
