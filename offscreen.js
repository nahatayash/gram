// Offscreen document: clipboard writes on behalf of the service worker.
// navigator.clipboard needs a focused document, which offscreen docs never are,
// so use the textarea + execCommand("copy") pattern instead.

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type !== "gc-offscreen-copy") return;
  try {
    const textarea = document.createElement("textarea");
    textarea.value = msg.text;
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    textarea.remove();
    sendResponse({ ok });
  } catch (e) {
    sendResponse({ ok: false, error: e.message });
  }
});
