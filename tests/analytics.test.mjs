import assert from "node:assert/strict";
import test from "node:test";

const consentKey = "gamepick.analytics-consent.v2";
const tagURL = "https://mc.yandex.com/metrika/tag.js?id=114979386";
let scenario = 0;

const required = [
  "landing_open", "quiz_start", "platform_selected", "genre_selected", "duration_selected",
  "preferences_completed", "recommendations_view", "game_open", "game_saved"
];

function storage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value)
  };
}

async function setup({ campaign = "gamepick_qa", localStorage = storage(), sessionStorage = storage(), debug = false } = {}) {
  const query = `?utm_source=itmo&utm_medium=study&utm_campaign=${campaign}${debug ? "&_ym_debug=2" : ""}`;
  const location = { href: `https://example.test/GamePick/${query}`, search: query, reloads: 0 };
  location.reload = () => { location.reloads++; };
  const tags = [];
  const window = Object.assign(new EventTarget(), { localStorage, sessionStorage });
  const document = {
    createElement: () => {
      const tag = new EventTarget();
      tag.remove = () => { tag.removed = true; };
      return tag;
    },
    head: { append: script => tags.push(script) },
    referrer: "https://example.test/"
  };
  Object.assign(globalThis, { location, window, document });
  const analytics = await import(`../js/analytics.mjs?scenario=${++scenario}`);
  const calls = [];
  return {
    analytics, tags, calls, window, location,
    load: () => {
      window.ym = (...call) => calls.push(call);
      tags.at(-1).dispatchEvent(new Event("load"));
    },
    fail: () => tags.at(-1).dispatchEvent(new Event("error"))
  };
}

test("старый отказ сохраняется, прежнее согласие не запускает сбор нового объёма данных", async () => {
  const settings = storage();
  settings.setItem("gamepick.analytics-consent.v1", "false");
  const { analytics, tags } = await setup({ localStorage: settings });
  assert.equal(analytics.consent(), false);
  analytics.startAnalytics();
  assert.equal(tags.length, 0);
  settings.setItem("gamepick.analytics-consent.v1", "true");
  assert.equal(analytics.consent(), null);
  analytics.startAnalytics();
  assert.equal(tags.length, 0);
});

test("девять целей ждут готовности тега и сохраняют порядок, параметры и время действия", async t => {
  const { analytics, tags, calls, load, location } = await setup();
  let time = 10_000;
  t.mock.method(Date, "now", () => time);
  analytics.startAnalytics();
  assert.equal(tags.length, 0);
  analytics.setConsent(true);
  analytics.startAnalytics();
  assert.equal(tags.length, 1);
  assert.equal(tags[0].src, tagURL);
  analytics.track("game_saved");
  analytics.track("landing_open");
  analytics.track("quiz_start");
  analytics.track("genre_selected");
  analytics.track("platform_selected");
  analytics.track("platform_selected");
  analytics.track("genre_selected");
  analytics.track("duration_selected");
  analytics.track("preferences_completed");
  analytics.track("recommendations_view", { result_count: 7 });
  analytics.track("game_open", { game_id: "hades" });
  time += 12_600;
  analytics.track("game_saved", { game_id: "hades", source: "detail" });
  analytics.track("game_saved", { game_id: "hades", source: "detail" });
  time += 5_000;
  assert.equal(calls.length, 0);
  load();
  analytics.setConsent(true);
  assert.equal(tags.length, 1);
  const init = calls[0];
  assert.deepEqual(init, [114979386, "init", {
    ssr: true, webvisor: true, clickmap: true, trackLinks: true, referrer: "https://example.test/",
    url: location.href, trackHash: false, accurateTrackBounce: true, params: { gamepick_cohort: "qa" }
  }]);
  assert.deepEqual(calls.slice(1).map(call => call[2]), required);
  assert.deepEqual(calls[7][3], { result_count: 7 });
  assert.deepEqual(calls[8][3], { game_id: "hades" });
  assert.deepEqual(calls[9][3], { game_id: "hades", source: "detail", elapsed_seconds: 13 });
});

test("отзыв во время загрузки отменяет ожидающие цели и инициализацию", async () => {
  const { analytics, tags, calls, load, location } = await setup();
  analytics.setConsent(true);
  analytics.track("landing_open");
  analytics.track("quiz_start");
  analytics.setConsent(false);
  assert.equal(location.reloads, 1);
  load();
  analytics.track("landing_open");
  assert.deepEqual(calls, []);
  analytics.setConsent(true);
  assert.deepEqual(calls.map(call => call[1]), ["init"]);
  assert.equal(tags.length, 1);
});

test("отзыв в другой вкладке останавливает уже запущенный счётчик", async () => {
  const { analytics, calls, load, window } = await setup();
  analytics.setConsent(true);
  load();
  analytics.track("landing_open");
  window.localStorage.setItem(consentKey, "false");
  window.dispatchEvent(Object.assign(new Event("storage"), { key: consentKey }));
  analytics.track("quiz_start");
  assert.deepEqual(calls.map(call => call[1]), ["init", "reachGoal", "destruct"]);
});

test("смена UTM-кампании не переносит этапы между техническим и исследовательским визитами", async () => {
  const qa = await setup();
  qa.analytics.setConsent(true);
  qa.load();
  qa.analytics.track("landing_open");
  qa.analytics.track("quiz_start");
  const same = await setup({
    localStorage: qa.window.localStorage, sessionStorage: qa.window.sessionStorage
  });
  same.analytics.startAnalytics();
  same.load();
  same.analytics.track("landing_open");
  assert.deepEqual(same.calls.map(call => call[1]), ["init"]);
  const study = await setup({
    campaign: "gamepick_ux", localStorage: qa.window.localStorage, sessionStorage: qa.window.sessionStorage
  });
  study.analytics.startAnalytics();
  study.load();
  study.analytics.track("platform_selected");
  study.analytics.track("landing_open");
  study.analytics.track("quiz_start");
  assert.equal(study.calls[0][2].params.gamepick_cohort, "study");
  assert.deepEqual(study.calls.slice(1).map(call => call[2]), ["landing_open", "quiz_start"]);
});

test("после обрыва тег повторно запрашивается с того же URL и передаёт очередь один раз", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const messages = [];
  t.mock.method(console, "info", (message, details) => messages.push([message, details]));
  const { analytics, tags, calls, fail, load } = await setup({ debug: true });
  analytics.setConsent(true);
  analytics.track("landing_open");
  fail();
  assert.equal(tags[0].removed, true);
  analytics.track("landing_open");
  analytics.track("quiz_start");
  analytics.startAnalytics();
  t.mock.timers.tick(999);
  assert.equal(tags.length, 1);
  t.mock.timers.tick(1);
  assert.deepEqual(tags.map(tag => tag.src), [tagURL, tagURL]);
  tags[0].dispatchEvent(new Event("load"));
  assert.deepEqual(calls, []);
  load();
  analytics.startAnalytics();
  assert.deepEqual(calls.map(call => call[1]), ["init", "reachGoal", "reachGoal"]);
  assert.deepEqual(calls.slice(1).map(call => call[2]), ["landing_open", "quiz_start"]);
  assert.ok(messages.some(([message]) => message.includes("Запланирован повтор")));
  assert.ok(messages.some(([message]) => message.includes("Библиотека загружена")));
  assert.ok(messages.some(([message, details]) => message.includes("API браузера") && details.event === "quiz_start"));
});

test("два сбоя завершают загрузку и не включают другой домен", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { analytics, tags, calls, fail, load } = await setup();
  analytics.setConsent(true);
  analytics.track("landing_open");
  fail();
  t.mock.timers.tick(1000);
  fail();
  t.mock.timers.tick(10_000);
  analytics.startAnalytics();
  analytics.track("quiz_start");
  load();
  assert.deepEqual(tags.map(tag => tag.src), [tagURL, tagURL]);
  assert.ok(tags.every(tag => tag.removed));
  assert.deepEqual(calls, []);
});

test("отзыв во время паузы отменяет повтор и удаляет очередь", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { analytics, tags, calls, fail, load } = await setup();
  analytics.setConsent(true);
  analytics.track("landing_open");
  fail();
  analytics.setConsent(false);
  t.mock.timers.tick(1000);
  assert.equal(tags.length, 1);
  assert.deepEqual(calls, []);
  analytics.setConsent(true);
  load();
  assert.equal(tags.length, 2);
  assert.deepEqual(calls.map(call => call[1]), ["init"]);
});
