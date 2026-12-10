import assert from "node:assert/strict";
import test from "node:test";

const consentKey = "gamepick.analytics-consent.v2";
const tagURL = "https://mc.yandex.ru/metrika/tag.js?id=114979386";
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

async function setup({ campaign = "gamepick_qa", localStorage = storage(), sessionStorage = storage() } = {}) {
  const query = `?utm_source=itmo&utm_medium=study&utm_campaign=${campaign}`;
  const location = { href: `https://example.test/GamePick/${query}`, search: query, reloads: 0 };
  location.reload = () => { location.reloads++; };
  const tags = [];
  const window = Object.assign(new EventTarget(), { localStorage, sessionStorage });
  const document = {
    createElement: () => new EventTarget(),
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
      tags[0].dispatchEvent(new Event("load"));
    }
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
