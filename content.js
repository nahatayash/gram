// Grammar Check — runs on chatgpt.com.
// Only acts if the background marks this tab as an active grammar-check job.
// Flow: ?q= pre-fills the composer but doesn't submit → click the send button,
// wait for the response to finish (copy button appears), click ChatGPT's own
// copy button, then report back so the background can close the tab.

(async () => {
  let res;
  try {
    res = await chrome.runtime.sendMessage({ type: "gc-ready" });
  } catch {
    return; // No listener (extension reloaded) — do nothing on normal browsing.
  }
  if (!res?.active) return;

  const SEND_BTN = '#composer-submit-button, button[data-testid="send-button"]';
  const COPY_BTN = 'button[data-testid="copy-turn-action-button"]';
  const STOP_BTN = 'button[data-testid="stop-button"]';
  const ASSISTANT_MSG = '[data-message-author-role="assistant"]';
  const COMPOSER = '#prompt-textarea, div[contenteditable="true"]';

  try {
    // 1. Submit the pre-filled prompt (unless ?q= already auto-submitted it).
    const alreadySent = () =>
      document.querySelector(STOP_BTN) || document.querySelector(ASSISTANT_MSG);

    if (!alreadySent()) {
      const sendBtn = await waitFor(() => {
        if (alreadySent()) return "sent";
        const composer = document.querySelector(COMPOSER);
        const btn = document.querySelector(SEND_BTN);
        // Only click once the composer actually contains the prompt.
        if (composer?.textContent.trim() && btn && !btn.disabled) return btn;
        return null;
      }, 20_000);
      if (sendBtn !== "sent") sendBtn.click();
    }

    // 2. Wait for the response to finish — ChatGPT shows the copy button
    // under the assistant turn only once generation is complete.
    const copyBtn = await waitFor(() => {
      if (document.querySelector(STOP_BTN)) return null; // still streaming
      const btns = document.querySelectorAll(COPY_BTN);
      return btns.length ? btns[btns.length - 1] : null;
    }, 75_000);

    // 3. Copy via ChatGPT's own button, grab the raw text too as a fallback
    // for the background's offscreen copy path.
    // Clipboard writes need a focused document. The tab opens in the
    // background, so normally the offscreen document does the copying —
    // only use ChatGPT's copy button if the user happened to focus the tab.
    const copied = document.hasFocus();
    if (copied) {
      copyBtn.click();
      await sleep(300);
    }
    const msgs = document.querySelectorAll(ASSISTANT_MSG);
    const text = msgs.length ? msgs[msgs.length - 1].innerText.trim() : "";

    chrome.runtime
      .sendMessage({ type: "gc-result", text, copied })
      .catch(() => {});
  } catch (e) {
    chrome.runtime
      .sendMessage({ type: "gc-failed", reason: e.message })
      .catch(() => {});
  }

  function waitFor(fn, timeoutMs, intervalMs = 300) {
    return new Promise((resolve, reject) => {
      const start = Date.now();
      const timer = setInterval(() => {
        const result = fn();
        if (result) {
          clearInterval(timer);
          resolve(result);
        } else if (Date.now() - start > timeoutMs) {
          clearInterval(timer);
          reject(new Error("Timed out waiting for ChatGPT UI"));
        }
      }, intervalMs);
    });
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }
})();
