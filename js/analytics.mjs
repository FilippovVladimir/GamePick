import { config } from "./config.mjs";
import { readStored, writeStored } from "./storage.mjs";

const consentKey = "gamepick.analytics-consent.v2";
const visitKey = `gamepick.analytics-visit.v2.${config.metrikaId}`;
const idleMs = 30 * 60 * 1000;
const maxTagAttempts = 2;
const retryDelayMs = 1000;
const tagURL = `https://${config.metrikaHost}/metrika/tag.js?id=${config.metrikaId}`;
const journey = [
  "quiz_start", "platform_selected", "genre_selected", "duration_selected",
  "preferences_completed", "recommendations_view", "game_saved"
];
const query = new URLSearchParams(location.search);
const debugEnabled = query.get("_ym_debug") === "2";
const campaign = query.get("utm_campaign");
const cohort = campaign === "gamepick_qa" ? "qa" : campaign === "gamepick_ux" ? "study" : "unmarked";
const pendingGoals = [];
let tagState = "idle";
let tagAttempts = 0;
let retryTimer;
let initialized = false;

export const analyticsAvailable = Number.isSafeInteger(config.metrikaId) && config.metrikaId > 0;
export const recordsReplay = config.webvisor === true;

export function consent() {
  const choice = readStored(consentKey, null);
  if (choice === true || choice === false) return choice;
  return readStored("gamepick.analytics-consent.v1", null) === false ? false : null;
}

function debug(message, details) {
  if (debugEnabled) console.info(`[GamePick · Метрика] ${message}`, details);
}

function initializeCounter() {
  if (tagState !== "ready" || initialized || consent() !== true) return;
  window.ym(config.metrikaId, "init", {
    ssr: true, webvisor: recordsReplay, clickmap: true, trackLinks: true,
    referrer: document.referrer, url: location.href,
    trackHash: false, accurateTrackBounce: true,
    params: { gamepick_cohort: cohort }
  });
  initialized = true;
  debug("Счётчик инициализирован", { counter: config.metrikaId, queued: pendingGoals.length });
  for (const goal of pendingGoals.splice(0)) sendGoal(goal);
}

export function startAnalytics() {
  if (!analyticsAvailable || consent() !== true) return;
  if (tagState !== "idle") {
    initializeCounter();
    return;
  }

  window.ym ||= function (...args) { (window.ym.a ||= []).push(args); };
  window.ym.l ||= Date.now();
  loadTag();
}

function loadTag() {
  if (consent() !== true || tagAttempts >= maxTagAttempts) return;
  const attempt = ++tagAttempts;
  const tag = document.createElement("script");
  tag.async = true;
  tag.src = tagURL;
  tag.addEventListener("load", () => {
    if (tagState !== "loading" || attempt !== tagAttempts) return;
    tagState = "ready";
    debug("Библиотека загружена", { host: config.metrikaHost, attempt });
    initializeCounter();
  }, { once: true });
  tag.addEventListener("error", () => {
    if (tagState !== "loading" || attempt !== tagAttempts) return;
    tag.remove();
    debug("Ошибка загрузки тега", { host: config.metrikaHost, attempt });
    if (attempt < maxTagAttempts && consent() === true) {
      tagState = "waiting";
      debug("Запланирован повтор на том же домене", { delayMs: retryDelayMs });
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        loadTag();
      }, retryDelayMs);
      return;
    }
    tagState = attempt < maxTagAttempts ? "idle" : "failed";
    debug("Загрузка прекращена", { discarded: pendingGoals.length });
    pendingGoals.length = 0;
  }, { once: true });
  tagState = "loading";
  debug("Запрос тега", { host: config.metrikaHost, counter: config.metrikaId, attempt });
  document.head.append(tag);
}

function stopAnalytics() {
  if (retryTimer !== undefined) {
    clearTimeout(retryTimer);
    retryTimer = undefined;
    tagState = "idle";
    debug("Повтор отменён", { pending: pendingGoals.length });
  }
  pendingGoals.length = 0;
  writeStored(visitKey, null, "sessionStorage");
  if (!initialized) return;
  initialized = false;
  try { window.ym(config.metrikaId, "destruct"); }
  catch { /* Отзыв согласия действует и при сбое счётчика. */ }
}

export function setConsent(allowed) {
  const wasAllowed = consent() === true;
  const persisted = writeStored(consentKey, allowed);
  if (allowed) {
    startAnalytics();
  } else {
    stopAnalytics();
    if (wasAllowed && persisted && tagAttempts > 0) location.reload();
  }
}

window.addEventListener("storage", event => {
  if ((event.key === consentKey || event.key === null) && consent() !== true) stopAnalytics();
});

export function track(event, extra = {}) {
  if (consent() !== true || tagState === "idle" || tagState === "failed") return;
  const goal = { event, extra, now: Date.now() };
  if (initialized) sendGoal(goal);
  else pendingGoals.push(goal);
}

function sendGoal({ event, extra, now }) {
  let visit = readStored(visitKey, null, "sessionStorage");
  if (!visit || visit.cohort !== cohort || now - visit.last >= idleMs || !Array.isArray(visit.events)) {
    visit = { cohort, last: now, start: 0, events: [] };
  }
  if (visit.events.includes(event)) {
    writeStored(visitKey, { ...visit, last: now }, "sessionStorage");
    return;
  }
  const position = journey.indexOf(event);
  if (position === -1 && event !== "landing_open" && event !== "game_open") return;
  if (position > 0 && !visit.events.includes(journey[position - 1])) return;
  if (event === "game_open" && !visit.events.includes("recommendations_view")) return;

  if (event === "quiz_start") visit.start = now;
  visit.last = now;
  visit.events.push(event);
  const details = { ...extra };
  if (event === "game_saved") details.elapsed_seconds = Math.max(0, Math.round((now - visit.start) / 1000));
  try {
    window.ym(config.metrikaId, "reachGoal", event, details);
    debug("Цель передана в API браузера", { event });
    writeStored(visitKey, visit, "sessionStorage");
  } catch { /* Аналитика не прерывает работу интерфейса. */ }
}
