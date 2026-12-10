import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

const root = fileURLToPath(new URL("../", import.meta.url));
const profile = await mkdtemp(join(tmpdir(), "gamepick-chrome-"));
const browserPath = process.env.CHROME_BIN || (process.platform === "darwin"
  ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "google-chrome");
const browser = spawn(browserPath, [
  "--headless", "--remote-debugging-pipe", "--no-first-run", "--no-default-browser-check",
  "--disable-background-networking", "--disable-component-update", "--disable-gpu",
  `--user-data-dir=${profile}`, "about:blank"
], { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
browser.stderr.resume();

const types = { ".html": "text/html", ".css": "text/css", ".mjs": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".jpg": "image/jpeg" };
let failCatalog = true;
const testTraffic = [];
const simulatedMetrikaErrors = [];
const metrikaLogs = [];
const analyticsShim = `
  const queue = window.ym?.a || [];
  window.ym = (...call) => {
    window.__metrika ??= [];
    window.__metrika.push(call);
  };
  queue.forEach(call => window.ym(...call));
`;
const server = createServer(async (req, res) => {
  const pathname = new URL(req.url, "http://localhost").pathname;
  const mode = pathname.split("/")[1];
  const relative = pathname.split("/").slice(2).join("/") || "index.html";
  const file = resolve(root, relative);
  if (!file.startsWith(resolve(root) + sep)) return res.writeHead(403).end();
  if (mode === "broken" && relative === "data/games.json" && failCatalog) {
    await sleep(580);
    return res.writeHead(503).end();
  }
  try {
    let source = await readFile(file);
    if (mode === "cover-error" && relative === "data/games.json") {
      const records = JSON.parse(source);
      records[0].cover = "https://example.invalid/gamepick-cover-test.jpg";
      source = JSON.stringify(records);
    }
    if (mode !== "tracking" && relative === "js/config.mjs") {
      source = "export const config = { metrikaId: 0, webvisor: false };";
    }
    res.writeHead(200, { "content-type": types[extname(file)] || "application/octet-stream", "cache-control": "no-store" }).end(source);
  } catch {
    res.writeHead(404).end();
  }
});
server.listen(0, "127.0.0.1");

let buffer = "";
let sequence = 0;
const pending = new Map();
const errors = [];
let session;
browser.on("error", error => { for (const waiter of pending.values()) waiter.reject(error); });
browser.on("exit", () => { for (const waiter of pending.values()) waiter.reject(new Error("Chrome завершился")); });
browser.stdio[4].setEncoding("utf8");
browser.stdio[4].on("data", data => {
  buffer += data;
  const messages = buffer.split("\0");
  buffer = messages.pop();
  for (const message of messages) {
    if (!message) continue;
    const packet = JSON.parse(message);
    if (packet.id) {
      const current = pending.get(packet.id);
      if (!current) continue;
      pending.delete(packet.id);
      clearTimeout(current.timer);
      if (packet.error) current.reject(new Error(JSON.stringify(packet.error)));
      else current.resolve(packet.result);
    } else {
      if (packet.method === "Runtime.exceptionThrown") errors.push(packet.params.exceptionDetails);
      if (packet.method === "Runtime.consoleAPICalled") {
        const firstArgument = packet.params.args[0]?.value;
        if (typeof firstArgument === "string" && firstArgument.startsWith("[GamePick · Метрика]")) metrikaLogs.push(firstArgument);
      }
      if (packet.method === "Fetch.requestPaused") {
        if (packet.params.request.url === "https://example.invalid/gamepick-cover-test.jpg") {
          void send("Fetch.failRequest", { requestId: packet.params.requestId, errorReason: "Failed" });
          continue;
        }
        testTraffic.push(packet.params.request.url);
        const errorReason = simulatedMetrikaErrors.shift();
        if (errorReason) {
          void send("Fetch.failRequest", { requestId: packet.params.requestId, errorReason });
          continue;
        }
        void send("Fetch.fulfillRequest", {
          requestId: packet.params.requestId, responseCode: 200,
          responseHeaders: [{ name: "Content-Type", value: "text/javascript" }],
          body: Buffer.from(analyticsShim).toString("base64")
        });
      }
    }
  }
});

function send(method, params = {}, usePage = true) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Тайм-аут CDP: ${method}`));
    }, 7500);
    pending.set(id, { resolve, reject, timer });
    const envelope = { id, method, params };
    if (usePage && session) envelope.sessionId = session;
    browser.stdio[3].write(JSON.stringify(envelope) + "\0");
  });
}

async function js(code) {
  const result = await send("Runtime.evaluate", { expression: code, returnByValue: true, awaitPromise: true });
  assert.ok(!result.exceptionDetails, JSON.stringify(result.exceptionDetails));
  return result.result.value;
}

async function until(code) {
  for (let attempt = 0; attempt < 75; attempt++) {
    if (await js(code)) return;
    await sleep(40);
  }
  throw new Error(`Не выполнено условие: ${code}. URL: ${await js("location.href")}`);
}

async function click(selector) {
  const path = JSON.stringify(selector);
  return js(`(() => { const node = document.querySelector(${path}); if (!node) throw Error(${path}); node.click(); })()`);
}

async function key(key, code, windowsVirtualKeyCode) {
  await send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode });
}

async function navigate(path) {
  await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/${path}` });
  const expected = JSON.stringify(`/${path.split(/[?#]/)[0]}`);
  await until(`location.pathname === ${expected} && document.readyState === 'complete'`);
}

async function pick(step, values) {
  await until(`document.querySelector('#quiz-form')?.dataset.step === "${step}"`);
  for (const value of values) await click(`[name="answer"][value="${value}"]:not(:checked)`);
  await click('#quiz-form [type="submit"]');
}

async function setFilter(name, value) {
  await js(`(() => {const node = document.querySelector('[name="${name}"]'); node.value = ${JSON.stringify(value)}; node.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await sleep(175);
}

async function screenshot(name) {
  if (!process.env.GAMEPICK_EVIDENCE) return;
  await mkdir(process.env.GAMEPICK_EVIDENCE, { recursive: true });
  const { data } = await send("Page.captureScreenshot", { format: "jpeg", quality: 87 });
  await writeFile(join(process.env.GAMEPICK_EVIDENCE, name + ".jpg"), Buffer.from(data, "base64"));
}

try {
  if (!server.listening) await new Promise((resolve, reject) => server.once("listening", resolve).once("error", reject));
  const target = await send("Target.createTarget", { url: "about:blank" }, false);
  ({ sessionId: session } = await send("Target.attachToTarget", { targetId: target.targetId, flatten: true }, false));
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Fetch.enable", { patterns: [{ urlPattern: "https://mc.yandex.ru/metrika/*" }, { urlPattern: "https://mc.yandex.com/metrika/*" }, { urlPattern: "https://example.invalid/gamepick-cover-test.jpg" }] });
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

  await navigate("GamePick/");
  await until("document.querySelectorAll('.featured .card').length === 3");
  assert.equal(await js("document.querySelectorAll('script[src*=yandex]').length"), 0);
  if (process.env.GAMEPICK_EVIDENCE) {
    await until("[...document.querySelectorAll('.featured img, .hero-image')].every(image => image.complete && image.naturalWidth > 0)");
  }
  await screenshot("desktop");
  await click('[data-action="start"]');
  await until("location.hash === '#/pick/1'");
  await click("#quiz-form button[type=submit]");
  assert.equal(await js("document.activeElement?.id"), "quiz-error");
  await pick(0, ["pc", "switch"]);
  await until("location.hash === '#/pick/2'");
  await js('document.querySelector("[value=adventure]").focus()');
  await key(" ", "Space", 32);
  assert.equal(await js('document.querySelector("[value=adventure]").checked'), true);
  await click('[value="puzzle"]');
  await click('a[href="#/pick/1"]');
  await until("document.querySelector('[value=pc]')?.checked && document.querySelector('[value=switch]')?.checked");
  await pick(0, []);
  await until("document.querySelector('[value=adventure]')?.checked && document.querySelector('[value=puzzle]')?.checked");
  await pick(1, []);
  await pick(2, ["medium"]);
  await pick(3, ["explore", "story"]);
  await until("document.querySelectorAll('.card-reason').length > 2");
  assert.ok(await js("document.querySelector('.time-warning')"));
  const ids = await js("[...document.querySelectorAll('.card [data-action=details]')].map(button => button.dataset.id)");
  const games = JSON.parse(await readFile(join(root, "data/games.json")));
  for (const id of ids) assert.ok(games.find(game => game.id === id).platforms.some(platform => ["pc", "switch"].includes(platform)));
  await js('document.querySelector("[data-action=details]").focus()');
  await click("[data-action=details]");
  await until("document.querySelector('#game-dialog').open");
  assert.match(await js("document.querySelector('#game-dialog').textContent"), /Платформы.*Игровой опыт/s);
  await key("Escape", "Escape", 27);
  await until("!document.querySelector('#game-dialog').open && document.activeElement.dataset.action === 'details'");
  await click('[data-action="save"][data-source="results"]');
  assert.match(await js("document.querySelector('#toast').textContent"), /Добавлено/);
  await click('a[href="#/collection"]');
  await until("document.querySelectorAll('main .card').length === 1 && location.hash === '#/collection'");
  await send("Page.reload");
  await until("document.querySelectorAll('main .card').length === 1 && document.readyState === 'complete'");
  await click('main [data-action="save"]');
  await until("document.querySelector('main').textContent.includes('Коллекция пока пуста')");
  await send("Page.reload");
  await until("document.querySelector('main').textContent.includes('Коллекция пока пуста')");
  await navigate("GamePick/#/results");
  await until("document.querySelector('[data-action=edit]')");
  await click('[data-action="edit"]');
  await until('document.querySelector("[value=pc]")?.checked && document.querySelector("[value=switch]")?.checked');
  console.log("OK · US01–US09 · валидация, клавиатура, повторный подбор, детали, коллекция и перезагрузка");

  await js("localStorage.setItem('gamepick.preferences.v1', JSON.stringify({platforms:['switch'], genres:['racing'], duration:'any'}))");
  await navigate("GamePick/?fresh=1#/results");
  await until("document.querySelector('[data-id=art-of-rally]')");
  assert.deepEqual(await js("[...document.querySelectorAll('.card .game-link')].map(button => button.dataset.id)"), ["hotshot-racing", "art-of-rally"]);
  await navigate("GamePick/?fresh=2#/catalog");
  await until("document.querySelectorAll('main article').length === 100");
  await setFilter("query", "  OUTER ");
  await setFilter("platform", "switch");
  await setFilter("genre", "adventure");
  assert.equal(await js("document.querySelector('.game-link').textContent"), "Outer Wilds");
  await setFilter("duration", "long");
  await until("document.querySelector('#catalog-cards').textContent.includes('Игры не найдены')");
  await setFilter("duration", "medium");
  await until("document.querySelector('.game-link')?.textContent === 'Outer Wilds'");
  await setFilter("genre", "racing");
  await until("document.querySelector('#catalog-cards').textContent.includes('Игры не найдены')");
  await click('[data-action="reset"]');
  await until("document.querySelectorAll('main article').length === 100");
  await setFilter("sort", "shortest");
  const shortFirst = await js("[...document.querySelectorAll('.card .game-time span[aria-label]')].map(node => Number(node.textContent.match(/\\d+/)[0]))");
  assert.deepEqual(shortFirst, shortFirst.toSorted((a, b) => a - b));
  await setFilter("sort", "longest");
  const longFirst = await js("[...document.querySelectorAll('.card .game-time span[aria-label]')].map(node => Number(node.textContent.match(/\\d+/)[0]))");
  assert.deepEqual(longFirst, longFirst.toSorted((a, b) => b - a));
  if (process.env.GAMEPICK_EVIDENCE) {
    await setFilter("duration", "short");
    await setFilter("sort", "shortest");
    await setFilter("platform", "switch");
    await screenshot("catalog-filter");
    await setFilter("duration", "");
    await setFilter("platform", "");
  }
  await click('[data-id="outer-wilds"][data-action="details"]');
  await click('dialog [data-action="save"]');
  assert.equal(await js("JSON.parse(localStorage.getItem('gamepick.collection.v1')).length"), 1);
  await key("Escape", "Escape", 27);
  await navigate("GamePick/?fresh=3#/invalid");
  await until("document.querySelector('main h1')?.textContent === 'Страница не найдена'");
  console.log("OK · US10 · поиск, совместные фильтры, длительность, обе сортировки, сброс и сохранение из каталога");

  // Изолированный ответ с одной игрой воспроизводит редкий случай без совпадений
  // без изменения рабочего каталога и критериев алгоритма.
  await send("Page.addScriptToEvaluateOnNewDocument", { source: `
    if (location.pathname.startsWith('/empty/')) {
      const original = window.fetch;
      window.fetch = (...args) => original(...args).then(async response => {
        const games = await response.json();
        return new Response(JSON.stringify(games.filter(game => game.id === 'astro-bot')));
      });
      localStorage.setItem('gamepick.preferences.v1', JSON.stringify({platforms:['ps'], genres:['strategy']}));
      localStorage.setItem('gamepick.draft.v1', JSON.stringify({platforms:['ps'], genres:['strategy']}));
    }
  ` });
  await navigate("empty/#/results");
  await until("document.querySelector('main').textContent.includes('Подходящих игр пока нет')");
  await click('[data-action="edit"]');
  await pick(0, []);
  await until("location.hash === '#/pick/2'");
  await click('[value="strategy"]');
  await pick(1, ["platform"]);
  await pick(2, []);
  await pick(3, []);
  await until("document.querySelector('[data-id=astro-bot]')");
  await navigate("broken/#/catalog");
  await until("document.querySelector('main [role=status]')?.textContent.includes('Загружаем игры')");
  await until("document.querySelector('main').textContent.includes('Не удалось загрузить игры')");
  failCatalog = false;
  await click('[data-action="retry"]');
  await until("document.querySelectorAll('main article').length === 100");
  console.log("OK · пустая выдача, повторный выбор, индикатор загрузки и восстановление после HTTP 503");

  for (const width of [320, 390, 768]) {
    await send("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: 1, mobile: true });
    await navigate(`GamePick/?viewport=${width}`);
    await until("document.querySelectorAll('.featured .card').length === 3");
    assert.equal(await js("document.documentElement.scrollWidth <= innerWidth"), true);
    if (width === 390 && process.env.GAMEPICK_EVIDENCE) {
      await until("[...document.querySelectorAll('.featured img, .hero-image')].every(image => image.complete && image.naturalWidth > 0)");
      await screenshot("mobile");
    }
    await click('[data-action="start"]');
    await until("document.querySelector('#quiz-form')");
    assert.equal(await js("document.documentElement.scrollWidth <= innerWidth"), true);
    await click('a[href="#/catalog"]');
    await until("document.querySelectorAll('#catalog-filters select').length === 4");
    assert.equal(await js("document.documentElement.scrollWidth <= innerWidth"), true);
  }
  console.log("OK · контроль ширины главной, опроса и каталога на 320, 390, 768 px");

  await navigate("cover-error/");
  await until("document.querySelector('.featured .game-art img')?.hidden === true");
  assert.equal(await js("document.querySelector('.featured .cover-fallback').textContent.trim()"), "Stardew Valley");
  await click('[data-id="stardew-valley"][data-action="details"]');
  await until("document.querySelector('#game-dialog').open && document.querySelector('#game-dialog .game-art img').hidden === true");
  await key("Escape", "Escape", 27);
  console.log("OK · резервный вид и доступ к подробностям при ошибке загрузки обложки");

  const qaQuery = "utm_source=gamepick&utm_medium=technical&utm_campaign=gamepick_qa&_ym_debug=2";
  const studyQuery = "utm_source=itmo&utm_medium=study&utm_campaign=gamepick_ux";
  const tagURL = "https://mc.yandex.com/metrika/tag.js?id=114979386";
  await navigate(`tracking/?${qaQuery}`);
  await until("document.querySelector('#privacy-dialog').open");
  assert.equal(testTraffic.length, 0);
  assert.equal(await js("Boolean(document.querySelector('noscript [src*=yandex], script[src*=yandex]'))"), false);
  await click('[data-action="decline"]');
  const firstPage = await js("performance.timeOrigin");
  await send("Page.reload");
  await until(`performance.timeOrigin !== ${firstPage} && document.querySelectorAll('.featured .card').length === 3 && !document.querySelector('#privacy-dialog').open`);
  assert.equal(testTraffic.length, 0);

  await click('[data-action="privacy"]');
  await click('[data-action="allow"]');
  await until("window.__metrika?.length >= 2");
  assert.deepEqual(testTraffic, [tagURL]);
  const init = await js("window.__metrika.find(call => call[1] === 'init')");
  assert.deepEqual(init.slice(0, 2), [114979386, "init"]);
  assert.equal(init[2].webvisor, true);
  assert.equal(init[2].ssr, true);
  assert.equal(init[2].clickmap, true);
  assert.equal(init[2].trackLinks, true);
  assert.equal(init[2].referrer, await js("document.referrer"));
  assert.equal(new URL(init[2].url).searchParams.get("utm_campaign"), "gamepick_qa");
  assert.equal(new URL(init[2].url).searchParams.get("_ym_debug"), "2");
  assert.equal(init[2].params.gamepick_cohort, "qa");
  await click('[data-action="privacy"]');
  await click('[data-action="allow"]');
  assert.equal(await js("window.__metrika.filter(call => call[1] === 'init').length"), 1);
  assert.deepEqual(testTraffic, [tagURL]);

  await js("localStorage.removeItem('gamepick.draft.v1'); localStorage.removeItem('gamepick.collection.v1'); window.__clock=Date.now(); Date.now=()=>window.__clock");
  await click('[data-action="start"]');
  await pick(0, ["pc"]);
  await until("location.hash === '#/pick/2'");
  await click('a[href="#/pick/1"]');
  await pick(0, []);
  await pick(1, ["adventure"]);
  await pick(2, ["medium"]);
  await pick(3, ["explore"]);
  await until("document.querySelector('.card-reason')");
  const expected = await js("({ count: document.querySelectorAll('.card').length, id: document.querySelector('[data-action=details]').dataset.id })");
  await click('[data-action="details"]');
  await js("window.__clock += 12_600");
  await click('dialog [data-action="save"]');
  await click('dialog [data-action="save"]');
  await click('dialog [data-action="save"]');
  const sent = await js("window.__metrika.filter(call => call[1] === 'reachGoal')");
  assert.ok(sent.every(call => call[0] === 114979386));
  assert.deepEqual(sent.map(call => call[2]), [
    "landing_open", "quiz_start", "platform_selected", "genre_selected", "duration_selected",
    "preferences_completed", "recommendations_view", "game_open", "game_saved"
  ]);
  assert.deepEqual(sent[6][3], { result_count: expected.count });
  assert.deepEqual(sent[7][3], { game_id: expected.id });
  assert.deepEqual(sent[8][3], { game_id: expected.id, source: "detail", elapsed_seconds: 13 });
  assert.equal(await js("new URLSearchParams(location.search).get('utm_campaign')"), "gamepick_qa");
  assert.deepEqual(testTraffic, [tagURL]);

  // Обе кампании проверяются на локальном получателе. Журнал первой вкладки сохраняется.
  const beforeStudyLogs = metrikaLogs.length;
  await js('localStorage.removeItem("gamepick.collection.v1")');
  await navigate(`tracking/?${studyQuery}`);
  await until("document.querySelectorAll('.featured .card').length === 3 && window.__metrika?.length >= 2");
  const studyInit = await js("window.__metrika.find(call => call[1] === 'init')");
  assert.equal(new URL(studyInit[2].url).searchParams.get("utm_campaign"), "gamepick_ux");
  assert.equal(studyInit[2].params.gamepick_cohort, "study");
  assert.deepEqual(await js("window.__metrika.filter(call => call[1] === 'reachGoal').map(call=>call[2])"), ["landing_open"]);
  await click('[data-action="start"]');
  await pick(0, []);
  await pick(1, []);
  await pick(2, []);
  await pick(3, []);
  await until("document.querySelector('.card-reason')");
  await click('[data-action="save"]');
  const direct = await js("window.__metrika.filter(call => call[1] === 'reachGoal')");
  assert.equal(direct.at(-1)[2], "game_saved");
  assert.equal(direct.at(-1)[3].source, "card");
  assert.ok(!direct.some(call => call[2] === "game_open"));
  assert.equal(metrikaLogs.length, beforeStudyLogs);
  const requests = testTraffic.length;
  await click('[data-action="privacy"]');
  await click('[data-action="decline"]');
  await until("document.readyState === 'complete' && document.querySelector('.card-reason') && !document.querySelector('script[src*=yandex]') && JSON.parse(localStorage.getItem('gamepick.analytics-consent.v2')) === false");
  assert.equal(testTraffic.length, requests);
  await click('a[href="#/"]');
  await until("document.querySelector('#main-title')");
  await click('[data-action="start"]');
  await until("document.querySelector('#quiz-form')");
  assert.equal(testTraffic.length, requests);
  console.log("OK · 9 целей, порядок и параметры (elapsed_seconds = 13), защита от дублей, QA/UX и отзыв согласия");

  await navigate(`tracking/?${qaQuery}&case=retry`);
  await until("document.querySelectorAll('.featured .card').length === 3");
  const retryStart = testTraffic.length;
  const retryLogStart = metrikaLogs.length;
  simulatedMetrikaErrors.push("ConnectionClosed");
  await click('[data-action="privacy"]');
  await click('[data-action="allow"]');
  await click('[data-action="start"]');
  await pick(0, []);
  await until("window.__metrika?.length >= 4");
  assert.deepEqual(testTraffic.slice(retryStart), [tagURL, tagURL]);
  assert.equal(await js("document.querySelectorAll('script[src*=yandex]').length"), 1);
  assert.equal(await js("window.__metrika.filter(call => call[1] === 'init').length"), 1);
  assert.deepEqual(await js("window.__metrika.filter(call => call[1] === 'reachGoal').map(call=>call[2])"),
    ["landing_open", "quiz_start", "platform_selected"]);
  assert.ok(metrikaLogs.slice(retryLogStart).some(message => message.includes("Запланирован повтор")));
  assert.ok(metrikaLogs.slice(retryLogStart).some(message => message.includes("Счётчик инициализирован")));

  const blockedStart = testTraffic.length;
  simulatedMetrikaErrors.push("BlockedByClient", "BlockedByClient");
  await navigate(`tracking/?${qaQuery}&case=blocked`);
  await until("document.querySelectorAll('.featured .card').length === 3");
  await sleep(2350);
  assert.deepEqual(testTraffic.slice(blockedStart), [tagURL, tagURL]);
  assert.equal(await js("Boolean(window.__metrika)"), false);
  await click('[data-action="start"]');
  await until("document.querySelector('#quiz-form')");
  assert.deepEqual(testTraffic.slice(blockedStart), [tagURL, tagURL]);
  assert.deepEqual(errors, []);
  console.log("OK · повтор после обрыва, сохранение очереди, диагностические сообщения и соблюдение блокировки");


} finally {
  try { await send("Browser.close", {}, false); } catch { browser.kill(); }
  server.close();
  await sleep(250);
  await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
