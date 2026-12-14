"use strict";

// Language list: the English name goes into the prompt, the native name is shown in the UI.
const LANGUAGES = [
  ["en", "English"], ["ru", "Russian"], ["uk", "Ukrainian"], ["es", "Spanish"],
  ["de", "German"], ["fr", "French"], ["it", "Italian"], ["pt", "Portuguese"],
  ["pl", "Polish"], ["nl", "Dutch"], ["tr", "Turkish"], ["cs", "Czech"],
  ["sk", "Slovak"], ["sv", "Swedish"], ["da", "Danish"], ["no", "Norwegian"],
  ["fi", "Finnish"], ["el", "Greek"], ["ro", "Romanian"], ["hu", "Hungarian"],
  ["bg", "Bulgarian"], ["sr", "Serbian"], ["hr", "Croatian"], ["sl", "Slovenian"],
  ["lt", "Lithuanian"], ["lv", "Latvian"], ["et", "Estonian"], ["be", "Belarusian"],
  ["ka", "Georgian"], ["hy", "Armenian"], ["kk", "Kazakh"], ["uz", "Uzbek"],
  ["he", "Hebrew"], ["ar", "Arabic"], ["fa", "Persian"], ["hi", "Hindi"],
  ["bn", "Bengali"], ["zh-Hans", "Chinese (Simplified)"], ["zh-Hant", "Chinese (Traditional)"],
  ["ja", "Japanese"], ["ko", "Korean"], ["id", "Indonesian"], ["ms", "Malay"],
  ["vi", "Vietnamese"], ["th", "Thai"], ["ca", "Catalan"],
];
const ENGLISH_NAME = Object.fromEntries(LANGUAGES);
const AUTO_HIDE_DELAY_MS = 400; // after focus loss, wait before hiding the window
const RESIZE_GRACE_MS = 1000;   // don't hide if the window was resized within the last second

const $ = (id) => document.getElementById(id);
const tauri = window.__TAURI__;
const api = tauri ? realApi() : mockApi();

let settings = null;
let platform = null;
let runId = 0;
let source = "";
let result = "";
let ready = false;
let wasFocused = false;
let hideTimer = null;
let lastResize = 0;

// ---------- languages ----------

function nativeName(code) {
  try {
    const name = new Intl.DisplayNames([code], { type: "language" }).of(code);
    return name ? name.charAt(0).toLocaleUpperCase(code) + name.slice(1) : ENGLISH_NAME[code];
  } catch {
    return ENGLISH_NAME[code];
  }
}

function systemLanguage() {
  for (const tag of navigator.languages || [navigator.language || "en"]) {
    const lower = tag.toLowerCase();
    if (lower.startsWith("zh")) {
      return /hant|tw|hk|mo/.test(lower) ? "zh-Hant" : "zh-Hans";
    }
    let base = lower.split("-")[0];
    if (base === "nb" || base === "nn") base = "no";
    if (ENGLISH_NAME[base]) return base;
  }
  return "en";
}

function targetCode() {
  return ENGLISH_NAME[settings.targetLang] ? settings.targetLang : systemLanguage();
}

function fallbackCode() {
  if (ENGLISH_NAME[settings.fallbackLang]) return settings.fallbackLang;
  if (targetCode() !== "en") return "en";
  const system = systemLanguage();
  return system !== "en" ? system : "es";
}

function fillLanguages(select, selected) {
  select.replaceChildren(...LANGUAGES.map(([code, english]) => {
    const native = nativeName(code);
    const label = native === english ? english : `${native} · ${english}`;
    return new Option(label, code, false, code === selected);
  }));
}

function fillTargetChip() {
  const select = $("target");
  select.replaceChildren(...LANGUAGES.map(([code]) =>
    new Option(nativeName(code), code, false, code === targetCode())));
}

// ---------- shortcut labels ----------

function hotkeyLabel(accelerator) {
  if (!platform?.inAppHotkey) return "Super+T";
  const mac = platform.os === "macos";
  const names = mac
    ? { CommandOrControl: "⌘", Command: "⌘", Super: "⌘", Control: "⌃", Ctrl: "⌃", Alt: "⌥", Option: "⌥", Shift: "⇧" }
    : { CommandOrControl: "Ctrl", Control: "Ctrl", Ctrl: "Ctrl", Alt: "Alt", Shift: "Shift", Super: "Win" };
  const parts = accelerator.split("+").map((p) => names[p] || p);
  return mac ? parts.join("") : parts.join("+");
}

function acceleratorFromEvent(e) {
  const key = e.code.startsWith("Key") ? e.code.slice(3)
    : e.code.startsWith("Digit") ? e.code.slice(5)
    : /^F\d{1,2}$/.test(e.code) || e.code === "Space" ? e.code
    : null;
  if (!key) return null;
  const mods = [];
  if (e.ctrlKey) mods.push(platform.os === "macos" ? "Control" : "CommandOrControl");
  if (e.metaKey) mods.push(platform.os === "macos" ? "CommandOrControl" : "Super");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  if (!mods.length && !key.startsWith("F")) return null; // a bare letter would break typing
  return [...mods, key].join("+");
}

// ---------- theme ----------

const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

function applyTheme() {
  const dark = settings.theme === "dark" || (settings.theme === "system" && darkQuery.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  $("theme").title = dark ? "Light theme (Ctrl+T)" : "Dark theme (Ctrl+T)";
}

async function toggleTheme() {
  const dark = document.documentElement.dataset.theme === "dark";
  await saveSettings({ ...settings, theme: dark ? "light" : "dark" });
}

async function saveSettings(next) {
  settings = await api.invoke("save_settings", { settings: next });
  applyTheme();
  fillTargetChip();
}

// ---------- pages ----------

function showPage(name) {
  for (const page of ["content", "error", "empty"]) {
    $(`page-${page}`).hidden = page !== name;
  }
}

function setReady(value) {
  ready = value;
  $("copy").disabled = !value;
}

function showEmpty() {
  source = "";
  setReady(false);
  $("retry").disabled = true;
  $("empty-hint").textContent = `Select text in any app and press ${hotkeyLabel(settings.hotkey)}.`;
  let note = "";
  if (!platform.claudeFound) {
    note = "Claude Code isn't installed yet: install it and sign in (run claude, then /login).";
  } else if (platform.os === "macos") {
    note = "Nothing happens? Allow Select Translate in System Settings → Privacy & Security → Accessibility.";
  } else if (platform.os === "linux") {
    note = "No shortcut yet? Run scripts/linux-shortcut.sh from the project folder.";
  }
  $("empty-note").textContent = note;
  showPage("empty");
}

function showError(message) {
  setReady(false);
  $("error-message").textContent = String(message).slice(0, 500);
  showPage("error");
}

// ---------- translation ----------

async function translate(text) {
  runId += 1;
  source = text;
  result = "";
  if (!text) return showEmpty();
  setReady(false);
  $("retry").disabled = false;
  $("original").textContent = text;
  $("translation").textContent = "";
  $("loading").hidden = false;
  showPage("content");
  try {
    await api.invoke("translate", {
      id: runId,
      text,
      target: ENGLISH_NAME[targetCode()],
      fallback: ENGLISH_NAME[fallbackCode()],
    });
  } catch (e) {
    showError(e);
  }
}

function onChunk({ id, text }) {
  if (id !== runId) return;
  // Text appears as it is generated: only the first words need waiting for.
  result += text;
  $("loading").hidden = true;
  $("translation").textContent = result.trim();
}

function onDone({ id }) {
  if (id === runId) setReady(true);
}

function onError({ id, message }) {
  if (id === runId) showError(message);
}

async function onActivate() {
  const text = await api.invoke("take_pending");
  if (text !== null && text !== undefined) {
    wasFocused = false;
    await translate(text);
  }
}

// ---------- actions ----------

function selectedTranslation() {
  const sel = window.getSelection();
  const box = $("translation");
  if (sel && !sel.isCollapsed && box.contains(sel.anchorNode) && box.contains(sel.focusNode)) {
    return sel.toString();
  }
  return box.textContent;
}

let toastTimer = null;
function toast(message) {
  const el = $("toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 1600);
}

async function copy(close) {
  if (!ready) return;
  try {
    await api.invoke("copy_text", { text: selectedTranslation() });
  } catch (e) {
    return toast(String(e));
  }
  if (close) hideWindow();
  else toast("Copied");
}

function hideWindow() {
  cancelAutoHide();
  runId += 1; // ignore whatever the cancelled run still sends
  api.invoke("hide_window");
}

// Like other pop-up translators: clicking another window hides this one unless it is
// pinned. Hiding is delayed, because resizing the window can briefly take focus away.
// On Linux the language drop-down opens as a separate popup window, which also takes
// focus away from this one: never hide while it is open.
let dropdownOpen = false;

function keepOpen() {
  return pinned() || dropdownOpen || $("settings").open;
}

function onFocusChanged(focused) {
  if (focused) {
    wasFocused = true;
    dropdownOpen = false; // focus comes back when the drop-down closes
    cancelAutoHide();
  } else if (wasFocused && !keepOpen() && !hideTimer) {
    hideTimer = setTimeout(autoHideTick, AUTO_HIDE_DELAY_MS);
  }
}

function autoHideTick() {
  hideTimer = null;
  if (document.hasFocus() || keepOpen()) return;
  if (Date.now() - lastResize < RESIZE_GRACE_MS) {
    hideTimer = setTimeout(autoHideTick, AUTO_HIDE_DELAY_MS);
    return;
  }
  hideWindow();
}

function cancelAutoHide() {
  clearTimeout(hideTimer);
  hideTimer = null;
}

function pinned() {
  return $("pin").getAttribute("aria-pressed") === "true";
}

// ---------- settings dialog ----------

let recordedHotkey = null;

function openSettings() {
  fillLanguages($("s-target"), targetCode());
  fillLanguages($("s-fallback"), fallbackCode());
  $("s-model").value = settings.model;
  $("s-theme").value = settings.theme;
  recordedHotkey = settings.hotkey;
  $("s-hotkey").value = hotkeyLabel(settings.hotkey);
  $("s-autostart").checked = settings.autostart;
  $("field-hotkey").hidden = !platform.inAppHotkey;
  $("field-autostart").hidden = !platform.inAppHotkey;
  $("hotkey-note").textContent = platform.inAppHotkey
    ? "Click the field and press a new combination."
    : "On Linux the shortcut is set in your desktop settings (scripts/linux-shortcut.sh sets Super+T).";
  $("settings-error").textContent = "";
  $("settings").showModal();
}

async function submitSettings(e) {
  e.preventDefault();
  try {
    await saveSettings({
      ...settings,
      targetLang: $("s-target").value,
      fallbackLang: $("s-fallback").value,
      model: $("s-model").value,
      theme: $("s-theme").value,
      hotkey: recordedHotkey,
      autostart: $("s-autostart").checked,
    });
    $("settings").close();
  } catch (err) {
    $("settings-error").textContent = String(err);
  }
}

// ---------- keyboard ----------

function onKeyDown(e) {
  const mod = e.ctrlKey || e.metaKey;
  if ($("settings").open) {
    if (e.target === $("s-hotkey") && e.key !== "Tab" && e.key !== "Escape") {
      e.preventDefault();
      const accel = acceleratorFromEvent(e);
      if (accel) {
        recordedHotkey = accel;
        $("s-hotkey").value = hotkeyLabel(accel);
      }
    }
    return; // Esc closes the dialog natively
  }
  if (e.key === "Escape" || (mod && e.key.toLowerCase() === "w")) {
    e.preventDefault();
    hideWindow();
  } else if (e.key === "Enter" && !e.target.closest("select, button, summary")) {
    e.preventDefault();
    copy(true);
  } else if (mod && e.code === "KeyC") {
    // A selection in the original is copied the normal way; otherwise copy the translation.
    const sel = window.getSelection();
    const inOriginal = sel && !sel.isCollapsed && $("original").contains(sel.anchorNode);
    if (!inOriginal) {
      e.preventDefault();
      copy(false);
    }
  } else if (mod && e.code === "KeyR") {
    e.preventDefault();
    if (source) translate(source);
  } else if (mod && e.code === "KeyT") {
    e.preventDefault();
    toggleTheme();
  }
}

// ---------- start ----------

async function init() {
  [settings, platform] = await Promise.all([api.invoke("get_settings"), api.invoke("platform_info")]);
  if (platform.os === "macos") {
    for (const el of document.querySelectorAll("kbd")) {
      if (el.textContent === "Enter") el.textContent = "Return";
    }
  }
  applyTheme();
  fillTargetChip();
  darkQuery.addEventListener("change", applyTheme);

  await api.listen("translate:chunk", (e) => onChunk(e.payload));
  await api.listen("translate:done", (e) => onDone(e.payload));
  await api.listen("translate:error", (e) => onError(e.payload));
  await api.listen("activate", onActivate);
  await api.onFocusChanged(onFocusChanged);
  await api.onResized(() => { lastResize = Date.now(); });

  $("pin").addEventListener("click", () => {
    $("pin").setAttribute("aria-pressed", String(!pinned()));
  });
  $("theme").addEventListener("click", toggleTheme);
  $("retry").addEventListener("click", () => source && translate(source));
  $("error-retry").addEventListener("click", () => translate(source));
  $("open-settings").addEventListener("click", openSettings);
  $("copy").addEventListener("click", () => copy(false));
  $("target").addEventListener("mousedown", () => { dropdownOpen = true; });
  $("target").addEventListener("keydown", (e) => {
    if ([" ", "Enter", "ArrowDown", "ArrowUp"].includes(e.key)) dropdownOpen = true;
  });
  $("target").addEventListener("change", async () => {
    dropdownOpen = false;
    $("target").blur();
    await saveSettings({ ...settings, targetLang: $("target").value });
    if (source) translate(source);
  });
  $("settings-form").addEventListener("submit", submitSettings);
  $("s-cancel").addEventListener("click", () => $("settings").close());
  $("s-hotkey").addEventListener("focus", () => $("s-hotkey").classList.add("recording"));
  $("s-hotkey").addEventListener("blur", () => $("s-hotkey").classList.remove("recording"));
  document.addEventListener("keydown", onKeyDown);

  showEmpty();
  await onActivate();
}

// ---------- Tauri bridge ----------

function realApi() {
  const win = tauri.window.getCurrentWindow();
  return {
    invoke: tauri.core.invoke,
    listen: tauri.event.listen,
    onFocusChanged: (cb) => win.onFocusChanged(({ payload }) => cb(payload)),
    onResized: (cb) => win.onResized(cb),
  };
}

// Browser preview without Tauri, for layout work: open index.html?mock[&state=…&theme=…].
function mockApi() {
  const params = new URLSearchParams(location.search);
  const handlers = {};
  const emit = (name, payload) => (handlers[name] || []).forEach((cb) => cb({ payload }));
  const sample = "Large language models can translate text between many languages, " +
    "keeping the tone and formatting of the original.";
  const samples = {
    ru: "Большие языковые модели умеют переводить текст между многими языками, " +
      "сохраняя тон и форматирование оригинала.",
    es: "Los grandes modelos de lenguaje pueden traducir texto entre muchos idiomas, " +
      "conservando el tono y el formato del original.",
    de: "Große Sprachmodelle können Texte zwischen vielen Sprachen übersetzen " +
      "und dabei Ton und Formatierung des Originals bewahren.",
  };
  const translated = samples[params.get("target")] || samples.ru;
  let pending = params.get("state") === "empty" ? "" : sample;
  let mockSettings = {
    targetLang: params.get("target") || "ru", fallbackLang: "", model: "haiku",
    theme: params.get("theme") || "light", hotkey: "CommandOrControl+Alt+T", autostart: false,
  };
  const commands = {
    get_settings: () => mockSettings,
    save_settings: ({ settings }) => (mockSettings = settings),
    platform_info: () => ({ os: params.get("os") || "linux", inAppHotkey: params.get("os") !== "linux" && !!params.get("os"), claudeFound: true }),
    take_pending: () => { const p = pending; pending = null; return p; },
    translate: ({ id }) => {
      if (params.get("state") === "error") {
        setTimeout(() => emit("translate:error", { id, message: "Not logged in · Please run /login" }), 50);
        return;
      }
      const words = translated.split(/(?<= )/);
      words.forEach((w, i) => setTimeout(() => emit("translate:chunk", { id, text: w }), 20 * i));
      setTimeout(() => {
        emit("translate:done", { id });
        if (params.get("state") === "settings") openSettings();
      }, 20 * words.length + 10);
    },
    copy_text: () => {}, hide_window: () => {}, cancel: () => {},
  };
  return {
    invoke: async (cmd, args) => commands[cmd](args || {}),
    listen: async (name, cb) => { (handlers[name] ||= []).push(cb); },
    onFocusChanged: async () => {},
    onResized: async () => {},
  };
}

init().catch((e) => showError(e));
