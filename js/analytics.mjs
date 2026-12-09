import { config } from "./config.mjs";
import { readStored, writeStored } from "./storage.mjs";

const consentKey = "gamepick.analytics-consent.v1";
const visitKey = "gamepick.analytics-visit.v1";
const idleMs = 30 * 60 * 1000;
const journey = [
  "quiz_start", "platform_selected", "genre_selected", "duration_selected",
  "preferences_completed", "recommendations_view", "game_saved"
];
let initialized = false;
let tag;

export const analyticsAvailable = Number.isSafeInteger(config.metrikaId) && config.metrikaId > 0;
export const recordsReplay = config.webvisor === true;
export const consent = () => readStored(consentKey, null);

export function startAnalytics() {
  if (!analyticsAvailable || consent() !== true || initialized) return;
  window.ym ||= function (...args) { (window.ym.a ||= []).push(args); };
  window.ym.l ||= Date.now();
  if (!tag) {
    tag = document.createElement("script");
    tag.async = true;
    tag.src = `https://mc.yandex.ru/metrika/tag.js?id=${config.metrikaId}`;
    document.head.append(tag);
  }
  window.ym(config.metrikaId, "init", {
    ssr: true, webvisor: recordsReplay, clickmap: true,
    trackHash: false, accurateTrackBounce: true
  });
  initialized = true;
}

export function setConsent(allowed) {
  const wasAllowed = consent() === true;
  const persisted = writeStored(consentKey, allowed);
  if (allowed) {
    startAnalytics();
  } else {
    writeStored(visitKey, null, "sessionStorage");
    if (wasAllowed && initialized) {
      // Перезагрузка завершает работу уже загруженного счётчика.
      try { window.ym(config.metrikaId, "destruct"); } catch { /* Счётчик мог быть заблокирован. */ }
      initialized = false;
      if (persisted) location.reload();
    }
  }
}

export function track(event, extra = {}) {
  if (!initialized || consent() !== true) return;
  const now = Date.now();
  let visit = readStored(visitKey, null, "sessionStorage");
  if (!visit || now - visit.last >= idleMs || !Array.isArray(visit.events)) {
    visit = { last: now, start: 0, events: [] };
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
  writeStored(visitKey, visit, "sessionStorage");
  const details = { ...extra };
  if (event === "game_saved") details.elapsed_seconds = Math.round((now - visit.start) / 1000);
  try { window.ym(config.metrikaId, "reachGoal", event, details); }
  catch { /* Аналитика не прерывает работу интерфейса. */ }
}
