// WantPrompt v2 — right-click selected text, run a prompt on it.
// No data leaves the browser except the Pollinations request the user
// triggers by pressing "Run with free AI" (same free backend as the
// AI Tools suite on wantprompt.com). No account, no key, $0.

// Note: chrome.storage.local has no per-item size limit (10 MB total),
// so the full selection is stored; the popup caps what is sent to the
// AI at 4000 characters.

function setupMenu() {
  chrome.contextMenus.create({
    id: 'wantprompt-run',
    title: 'Run WantPrompt on "%s"',
    contexts: ['selection']
  }, () => {
    // Duplicate id if the menu already exists (e.g. browser restart) —
    // that is fine, the existing menu stays.
    if (chrome.runtime.lastError) { /* menu already registered */ }
  });
}

chrome.runtime.onInstalled.addListener(setupMenu);
chrome.runtime.onStartup.addListener(setupMenu);

chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId !== 'wantprompt-run') return;
  const selection = (info.selectionText || '').trim();
  if (!selection) {
    // Whitespace-only selection: the menu still fires, so leave a note
    // for the popup instead of silently doing nothing.
    chrome.storage.local.set({ pendingNote: 'empty', pendingAt: Date.now() })
      .then(() => { if (chrome.action.openPopup) return chrome.action.openPopup(); })
      .catch(() => { /* note shows the next time the popup opens */ });
    return;
  }
  chrome.storage.local.set({ pendingSelection: selection, pendingAt: Date.now() })
    .then(() => { if (chrome.action.openPopup) return chrome.action.openPopup(); })
    .catch(() => {
      // openPopup needs a user gesture (and Chrome 127+); if it fails,
      // the selection stays in storage and shows the next time the popup opens.
    });
});
