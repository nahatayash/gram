// Grammar Check — service worker.
// Primary path: open a ChatGPT temporary chat with the prompt pre-filled via ?q=,
// let content.js scrape the reply, copy it, then close the tab.
// Fallback path: if ChatGPT fails (login wall, UI change, timeout), run the
// on-device Prompt API (Gemini Nano) and leave the ChatGPT tab open for visibility.

const MENU_ID = "grammar-check";
const PROMPT_PREFIX =
  "Grammar check the following text. Make minimal changes and output only the corrected text, nothing else:\n\n";
const JOB_TIMEOUT_ALARM = "gc-job-timeout";
const JOB_TIMEOUT_MINUTES = 1.5;

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: MENU_ID,
    title: "Grammar check “%s”",
    contexts: ["selection"],
  });
});

chrome.contextMenus.onClicked.addListener(async (info) => {
  if (info.menuItemId !== MENU_ID || !info.selectionText) return;
  const text = info.selectionText.trim();
  if (!text) return;

  const url =
    "https://chatgpt.com/?temporary-chat=true&q=" +
    encodeURIComponent(PROMPT_PREFIX + text);

  // Open in the background so the user stays on their page.
  const tab = await chrome.tabs.create({ url, active: false });
  await setJob({ tabId: tab.id, text, done: false });
  // Backstop in case the content script never loads (redirect to login, etc.).
  chrome.alarms.create(JOB_TIMEOUT_ALARM, { delayInMinutes: JOB_TIMEOUT_MINUTES });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handleMessage(msg, sender).then(sendResponse);
  return true; // async response
});

async function handleMessage(msg, sender) {
  const job = await getJob();

  if (msg.type === "gc-ready") {
    return { active: !!job && !job.done && sender.tab?.id === job.tabId };
  }

  if (!job || job.done || sender.tab?.id !== job.tabId) return {};

  if (msg.type === "gc-result") {
    await finishJob(job);
    if (!msg.copied) {
      try {
        await copyViaOffscreen(msg.text);
      } catch (e) {
        notify("Grammar check", "Got the correction but couldn't copy it. ChatGPT tab left open.");
        return {};
      }
    }
    try {
      await chrome.tabs.remove(job.tabId);
    } catch (e) {
      // Tab already closed by the user — fine.
    }
    notify("Grammar check ✓", "Corrected text copied to clipboard.");
    return {};
  }

  if (msg.type === "gc-failed") {
    await runFallback(job, msg.reason || "ChatGPT flow failed");
    return {};
  }

  return {};
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== JOB_TIMEOUT_ALARM) return;
  const job = await getJob();
  if (job && !job.done) {
    await runFallback(job, "Timed out waiting for ChatGPT");
  }
});

// If the user closes the ChatGPT tab themselves, abandon the job.
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const job = await getJob();
  if (job && !job.done && job.tabId === tabId) {
    await finishJob(job);
  }
});

async function runFallback(job, reason) {
  await finishJob(job); // ChatGPT tab intentionally left open for visibility.
  try {
    const corrected = await promptLocalModel(job.text);
    await copyViaOffscreen(corrected);
    notify(
      "Grammar check ✓ (on-device fallback)",
      "ChatGPT didn't respond, so the built-in AI corrected it. Copied to clipboard. ChatGPT tab left open."
    );
  } catch (e) {
    notify(
      "Grammar check failed",
      `${reason}. On-device AI also unavailable (${e.message}). ChatGPT tab left open.`
    );
  }
}

async function promptLocalModel(text) {
  if (typeof LanguageModel === "undefined") {
    throw new Error("Prompt API not supported in this Chrome");
  }
  const availability = await LanguageModel.availability();
  if (availability === "unavailable") {
    throw new Error("on-device model unavailable");
  }
  // If availability is "downloadable"/"downloading", create() kicks off or
  // waits on the model download — first use can take a while.
  const session = await LanguageModel.create();
  try {
    const out = await session.prompt(PROMPT_PREFIX + text);
    return out.trim();
  } finally {
    session.destroy();
  }
}

// --- Clipboard via offscreen document (service workers have no DOM). ---

async function copyViaOffscreen(text) {
  if (!(await chrome.offscreen.hasDocument())) {
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["CLIPBOARD"],
      justification: "Copy corrected text to the clipboard",
    });
  }
  const res = await chrome.runtime.sendMessage({ type: "gc-offscreen-copy", text });
  if (!res?.ok) throw new Error("clipboard write failed");
}

// --- Job state in session storage (survives service worker restarts). ---

async function getJob() {
  const { job } = await chrome.storage.session.get("job");
  return job || null;
}

async function setJob(job) {
  await chrome.storage.session.set({ job });
}

async function finishJob(job) {
  chrome.alarms.clear(JOB_TIMEOUT_ALARM);
  await setJob({ ...job, done: true });
}

function notify(title, message) {
  chrome.notifications.create({
    type: "basic",
    iconUrl: "icon128.png",
    title,
    message,
  });
}
