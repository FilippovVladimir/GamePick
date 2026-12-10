import {
  durations, experiences, filterCatalog, genres, normalizePreferences, parseCatalog, platforms, recommend
} from "./catalog.mjs";
import { analyticsAvailable, consent, recordsReplay, setConsent, startAnalytics, track } from "./analytics.mjs";
import { readStored, writeStored } from "./storage.mjs";

const main = document.querySelector("main");
const gameDialog = document.querySelector("#game-dialog");
const privacyDialog = document.querySelector("#privacy-dialog");
const toast = document.querySelector("#toast");
const collectionKey = "gamepick.collection.v1";
const draftKey = "gamepick.draft.v1";
const preferencesKey = "gamepick.preferences.v1";
const gameURL = new URL("../data/games.json", import.meta.url);

const steps = [
  { key: "platforms", title: "На чём ты играешь?", hint: "Выбери хотя бы одну платформу.", options: platforms, event: "platform_selected" },
  { key: "genres", title: "Какие жанры тебе ближе?", hint: "Можно выбрать несколько жанров или пропустить этот шаг.", options: genres, event: "genre_selected" },
  { key: "duration", title: "Сколько времени у тебя есть?", hint: "Учитываем время основной кампании. Игры нужной длины получат больше баллов.", options: durations, event: "duration_selected" },
  { key: "experience", title: "Чего хочется от игры?", hint: "Можно отметить несколько вариантов или сразу открыть подборку.", options: experiences, event: "preferences_completed" }
];
const featured = ["stardew-valley", "hades", "outer-wilds"];
const heroImage = "https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/753640/library_hero.jpg";
const clock = '<span class="clock" aria-hidden="true"></span>';
const bookmark = '<span class="bookmark-icon" aria-hidden="true"></span>';
const pluralRules = new Intl.PluralRules("ru");

let games = [];
let catalogState = "loading";
let visibleResults = [];
let collection = readCollection();
let draft = normalizePreferences(readStored(draftKey, readStored(preferencesKey, {})));
let preferences = normalizePreferences(readStored(preferencesKey, {}));
const defaultCatalogFilters = { query: "", platform: "", genre: "", duration: "", sort: "" };
const catalogFilters = { ...defaultCatalogFilters };
let currentDialog = null;
let toastTimer;
let catalogRenderTimer;

function readCollection() {
  const saved = readStored(collectionKey, []);
  return new Set(Array.isArray(saved) ? saved.filter(id => typeof id === "string") : []);
}

function escapeHTML(value) {
  const replacements = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return String(value).replace(/[&<>"']/g, char => replacements[char]);
}

function route() {
  const hash = location.hash || "#/";
  if (hash === "#/" || hash === "#main") return { view: "home" };
  const page = { "#/catalog": "catalog", "#/collection": "collection", "#/results": "results" }[hash];
  if (page) return { view: page };
  const step = /^#\/pick\/([1-4])$/.exec(hash);
  return step ? { view: "quiz", step: Number(step[1]) - 1 } : { view: "unknown" };
}

function go(path) {
  if (location.hash === path) render(true);
  else location.hash = path;
}

function heading(title, action = "") {
  return `<header class="page-heading"><h1>${title}</h1>${action}</header>`;
}

function button(label, action, secondary = false, extra = "") {
  return `<button class="button ${secondary ? "secondary" : "primary"}" data-action="${action}" type="button" ${extra}>${label}</button>`;
}

function emptyState(title, message, action = "") {
  return `<div class="state"><h2>${title}</h2><p>${message}</p>${action}</div>`;
}

function catalogStatus() {
  if (catalogState === "loading") return '<div class="state loading" role="status"><span class="spinner" aria-hidden="true"></span><p>Загружаем игры…</p></div>';
  if (catalogState === "error") return emptyState("Не удалось загрузить игры", "Проверь соединение и попробуй снова.", button("Повторить", "retry"));
  return "";
}

function gameArt(game, eager = false) {
  return `<div class="game-art" aria-hidden="true">
    <span class="cover-fallback">${escapeHTML(game.title)}</span>
    <img src="${escapeHTML(game.cover)}" alt="" loading="${eager ? "eager" : "lazy"}" decoding="async" referrerpolicy="no-referrer">
  </div>`;
}

function timeLabel(game) {
  const unit = { one: "час", few: "часа", many: "часов", other: "часа" }[pluralRules.select(game.hours)];
  return `${clock}<span aria-label="Примерно ${game.hours} ${unit}">≈ ${game.hours} ч</span>`;
}

function saveButton(game, source, detailed = false) {
  const saved = collection.has(game.id);
  const title = escapeHTML(game.title);
  if (source === "collection") {
    return button(detailed ? "Удалить из коллекции" : '<span aria-hidden="true">×</span>', "save", true,
      `data-id="${game.id}" data-source="${source}" aria-label="Удалить ${title} из коллекции"${detailed ? "" : ' data-icon="true"'}`);
  }
  const label = saved ? "Удалить" : "Сохранить";
  const icon = saved ? '<span aria-hidden="true">✓</span>' : bookmark;
  return button(detailed ? (saved ? "В коллекции · удалить" : "Сохранить в коллекцию") : icon, "save", !detailed || saved,
    `data-id="${game.id}" data-source="${source}" aria-label="${label} ${title} ${saved ? "из коллекции" : "в коллекцию"}" aria-pressed="${saved}"${detailed ? "" : ' data-icon="true"'}`);
}

function reasonText(entry) {
  if (!entry) return "";
  const available = entry.game.platforms.filter(value => preferences.platforms.includes(value)).map(value => platforms[value]);
  const reasons = entry.reasons.length ? `Совпало: ${entry.reasons.join(", ")}` : `Доступно на ${available.join(" и ")}`;
  return `<p class="reason">${reasons}</p>${entry.timeMismatch ? '<p class="time-warning">За рамками выбранной длительности</p>' : ""}`;
}

function card(game, source, entry = null) {
  const title = escapeHTML(game.title);
  return `<article class="card">
    ${gameArt(game, source === "home")}
    <div class="card-body">
      <div class="card-info">
        <h3><button class="game-link" type="button" data-action="details" data-id="${game.id}" data-source="${source}">${title}</button></h3>
        <div class="metadata"><span>${game.genres.map(value => genres[value]).join(" · ")}</span><span class="game-time">${timeLabel(game)}</span></div>
      </div>
      ${saveButton(game, source)}
      ${entry ? `<div class="card-reason">${reasonText(entry)}</div>` : ""}
    </div>
  </article>`;
}

function home() {
  const picks = featured.map(id => games.find(game => game.id === id)).filter(Boolean);
  return `<section class="hero" aria-labelledby="main-title">
    <img class="hero-image" src="${heroImage}" alt="" fetchpriority="high" referrerpolicy="no-referrer">
    <div class="hero-content">
      <h1 id="main-title">Во что<br><em>поиграть?</em></h1>
      <p>Укажи платформу, любимые жанры и сколько времени есть на игру.</p>
      ${button("Начать подбор", "start")}
    </div>
    <a class="hero-credit" href="https://www.mobiusdigitalgames.com/outer-wilds.html" target="_blank" rel="noopener noreferrer">Outer Wilds · Mobius Digital</a>
  </section>
  <section class="featured" aria-labelledby="featured-title">
    <div class="section-heading"><h2 id="featured-title">Игры из каталога</h2><a href="#/catalog" class="inline-link">Весь каталог</a></div>
    ${catalogStatus() || `<div class="card-grid">${picks.map(game => card(game, "home")).join("")}</div>`}
  </section>`;
}

function quiz(index) {
  const step = steps[index];
  const radio = step.key === "duration";
  const checked = radio ? [draft.duration] : draft[step.key];
  const back = index === 0 ? '<a href="#/" class="button secondary">На главную</a>' : `<a href="#/pick/${index}" class="button secondary">Назад</a>`;
  return `<section class="quiz">
    <div class="quiz-progress"><span>Шаг ${index + 1} из ${steps.length}</span><div class="progress-track" aria-hidden="true">
      ${steps.map((_, i) => `<i class="${i <= index ? "complete" : ""}"></i>`).join("")}</div></div>
    <h1 id="quiz-title">${step.title}</h1>
    <p id="quiz-hint" class="muted">${step.hint}</p>
    <form id="quiz-form" data-step="${index}">
      <fieldset aria-labelledby="quiz-title" aria-describedby="quiz-hint quiz-error">
        <div class="option-grid">${Object.entries(step.options).map(([id, label]) => `<label class="option">
          <input type="${radio ? "radio" : "checkbox"}" name="answer" value="${id}" ${checked.includes(id) ? "checked" : ""}>
          <span>${label}</span>
        </label>`).join("")}</div>
        <p id="quiz-error" class="error" tabindex="-1" hidden>Выбери хотя бы одну платформу.</p>
      </fieldset>
      <div class="quiz-actions">${back}<button type="submit" class="button primary">${index === steps.length - 1 ? "Показать подборку" : "Продолжить"}</button></div>
    </form>
  </section>`;
}

function results() {
  if (!preferences.platforms.length) return heading("Твоя подборка") + emptyState("Сначала настрой подбор", "Укажи свою платформу и выбери, чего хочется от игры.", button("Начать подбор", "start"));
  if (catalogState !== "ready") return heading("Твоя подборка") + catalogStatus();
  visibleResults = recommend(games, preferences);
  const active = [
    ...preferences.platforms.map(key => platforms[key]), ...preferences.genres.map(key => genres[key]),
    ...preferences.experience.map(key => experiences[key]), ...(preferences.duration !== "any" ? [durations[preferences.duration]] : [])
  ];
  const actions = button("Изменить параметры", "edit", true);
  return heading("Твоя подборка", actions) +
    `<ul class="tags summary" aria-label="Параметры подбора">${active.map(label => `<li>${label}</li>`).join("")}</ul>` +
    (visibleResults.length
      ? `<p class="result-count">${countLabel(visibleResults.length)}</p><div class="card-grid">${visibleResults.map(entry => card(entry.game, "results", entry)).join("")}</div>`
      : emptyState("Подходящих игр пока нет", "Попробуй изменить жанр, длительность или игровой опыт.", button("Изменить параметры", "edit")));
}

function countLabel(count) {
  const ending = pluralRules.select(count);
  return `${count} ${{ one: "игра", few: "игры", many: "игр", other: "игры" }[ending]}`;
}

function filterField(name, label, all, choices) {
  return `<label class="field"><span>${label}</span><select name="${name}">
    <option value="">${all}</option>${Object.entries(choices).map(([id, value]) => `<option value="${id}" ${catalogFilters[name] === id ? "selected" : ""}>${value}</option>`).join("")}
  </select></label>`;
}

function catalogCards() {
  const filtered = filterCatalog(games, catalogFilters);
  const markup = filtered.length ? `<div class="card-grid">${filtered.map(game => card(game, "catalog")).join("")}</div>`
    : emptyState("Игры не найдены", "Проверь запрос или сними фильтры.", button("Сбросить фильтры", "reset"));
  return `<p class="result-count" role="status">${countLabel(filtered.length)}</p>${markup}`;
}

function catalog() {
  return heading("Каталог игр") + (catalogStatus() || `
    <form id="catalog-filters" class="filters" role="search" aria-label="Поиск и фильтры">
      <label class="field"><span>Название игры</span><input name="query" type="search" class="ym-disable-keys" maxlength="100" placeholder="Например, Outer Wilds" value="${escapeHTML(catalogFilters.query)}"></label>
      ${filterField("platform", "Платформа", "Все платформы", platforms)}
      ${filterField("genre", "Жанр", "Все жанры", genres)}
      ${filterField("duration", "Длительность", "Любая длительность", {
        short: durations.short, medium: durations.medium, long: durations.long
      })}
      ${filterField("sort", "Сортировка", "По умолчанию", {
        shortest: "Сначала короткие", longest: "Сначала длинные"
      })}
    </form>
    <div id="catalog-cards">${catalogCards()}</div>`);
}

function savedPage() {
  const list = [...collection].map(id => games.find(game => game.id === id)).filter(Boolean);
  return heading("Коллекция") + (catalogStatus() || (list.length
    ? `<p class="result-count">${countLabel(list.length)}</p><div class="card-grid">${list.map(game => card(game, "collection")).join("")}</div>`
    : emptyState("Коллекция пока пуста", "Сохрани игру из подборки или каталога, чтобы вернуться к ней позже.", button("Начать подбор", "start"))));
}

function render(focus = false) {
  const page = route();
  if (page.view === "quiz" && page.step > 0 && !draft.platforms.length) {
    location.replace("#/pick/1");
    return;
  }
  visibleResults = [];
  if (page.view === "home") main.innerHTML = home();
  if (page.view === "quiz") main.innerHTML = quiz(page.step);
  if (page.view === "results") main.innerHTML = results();
  if (page.view === "catalog") main.innerHTML = catalog();
  if (page.view === "collection") main.innerHTML = savedPage();
  if (page.view === "unknown") main.innerHTML = heading("Страница не найдена") + emptyState("Проверь адрес", "Можно вернуться на главную.", '<a href="#/" class="button primary">На главную</a>');
  const title = main.querySelector("h1");
  document.title = page.view === "home" ? "GamePick — во что поиграть?" : `${title.textContent} · GamePick`;
  for (const link of document.querySelectorAll("[data-nav]")) {
    if (link.dataset.nav === page.view) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  updateCount();
  if (page.view === "home") track("landing_open");
  if (visibleResults.length) track("recommendations_view", { result_count: visibleResults.length });
  if (focus) {
    title.tabIndex = -1;
    title.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
}

function updateCount() {
  const count = document.querySelector(".collection-count");
  count.textContent = collection.size;
  count.hidden = !collection.size;
}

function openDetails(game, source, trigger) {
  const currentEntry = source === "results" ? visibleResults.find(entry => entry.game.id === game.id) : null;
  currentDialog = { trigger };
  gameDialog.innerHTML = `<div class="dialog-art">${gameArt(game, true)}
    ${button('<span aria-hidden="true">×</span>', "close-game", true, 'aria-label="Закрыть" data-icon="true" autofocus')}
    </div><div class="dialog-body">
      <h2 id="game-title">${escapeHTML(game.title)}</h2>
      <div class="metadata"><span>${game.year} · ${game.genres.map(value => genres[value]).join(" · ")}</span><span class="game-time">${timeLabel(game)}</span></div>
      <p>${escapeHTML(game.description)}</p>
      <dl class="facts"><dt>Платформы</dt><dd>${game.platforms.map(value => platforms[value]).join(" · ")}</dd>
        <dt>Игровой опыт</dt><dd>${game.experience.map(value => experiences[value]).join(" · ")}</dd></dl>
      ${reasonText(currentEntry)}
      <div class="detail-actions">${saveButton(game, source, true)}<a class="inline-link" href="${escapeHTML(game.sources.game)}" target="_blank" rel="noopener noreferrer">Страница игры <span aria-label="в новой вкладке">↗</span></a>
        <a class="inline-link" href="${escapeHTML(game.sources.duration)}" target="_blank" rel="noopener noreferrer">Оценка времени <span aria-label="в новой вкладке">↗</span></a></div>
      <p class="detail-feedback" role="status"></p>
    </div>`;
  gameDialog.showModal();
  if (currentEntry) track("game_open", { game_id: game.id });
}

function updateSaveButtons(game) {
  for (const old of document.querySelectorAll(`[data-action="save"][data-id="${game.id}"]`)) {
    const focus = document.activeElement === old;
    const source = old.dataset.source;
    const dialog = old.closest("dialog");
    old.insertAdjacentHTML("afterend", saveButton(game, source, Boolean(dialog)));
    const replacement = old.nextElementSibling;
    if (focus) replacement.focus({ preventScroll: true });
    old.remove();
  }
}

function notify(message) {
  clearTimeout(toastTimer);
  if (gameDialog.open) gameDialog.querySelector(".detail-feedback").textContent = message;
  toast.textContent = message;
  toast.classList.add("shown");
  toastTimer = setTimeout(() => {
    toast.classList.remove("shown");
    toast.textContent = "";
  }, 4000);
}

function toggleGame(game, source) {
  collection = readCollection();
  const added = !collection.has(game.id);
  if (added) collection.add(game.id);
  else collection.delete(game.id);
  const persisted = writeStored(collectionKey, [...collection]);
  notify(!persisted ? "Изменение доступно до закрытия страницы. Браузер заблокировал сохранение." :
    added ? `Добавлено в коллекцию: ${game.title}.` : `Удалено из коллекции: ${game.title}.`);
  if (added && source === "results" && visibleResults.some(entry => entry.game.id === game.id)) {
    track("game_saved", { game_id: game.id, source: currentDialog ? "detail" : "card" });
  }
  if (route().view === "collection") {
    render(false);
    if (!gameDialog.open) (main.querySelector('[data-action="save"], [data-action="start"]') || main).focus({ preventScroll: true });
  }
  updateCount();
  updateSaveButtons(game);
  if (!added && source === "collection" && gameDialog.open) gameDialog.close();
}

function showPrivacy() {
  privacyDialog.innerHTML = `<form method="dialog" class="dialog-body">
    <h2 id="privacy-title">Настройки аналитики</h2>
    <p>С твоего разрешения Яндекс.Метрика запишет технические сведения о визите, действия при подборе и переходы по внешним ссылкам. Это помогает понять, где интерфейс затрудняет выбор. Предпочтения и коллекция хранятся в этом браузере.</p>
    ${recordsReplay ? "<p>Включён Вебвизор. Он может записать отображаемые страницы, клики, движения указателя и прокрутку. Введённый запрос в каталоге скрывается от записи.</p>" : ""}
    <p>Согласие можно изменить здесь. <a class="inline-link" href="https://yandex.ru/legal/confidential/" target="_blank" rel="noopener noreferrer">Политика Яндекса</a></p>
    <div class="privacy-actions">
      ${button("Отклонить", "decline", true)}
      ${button("Разрешить аналитику", "allow")}
    </div>
  </form>`;
  if (!privacyDialog.open) privacyDialog.showModal();
}

async function loadGames() {
  catalogState = "loading";
  render();
  try {
    const response = await fetch(gameURL);
    if (!response.ok) throw new Error("Каталог недоступен");
    games = parseCatalog(await response.json());
    catalogState = "ready";
  } catch {
    catalogState = "error";
  }
  if (route().view !== "quiz") render();
}

function saveDraft(form) {
  const step = steps[Number(form.dataset.step)];
  const values = new FormData(form).getAll("answer");
  draft = normalizePreferences({ ...draft, [step.key]: step.key === "duration" ? values[0] : values });
  writeStored(draftKey, draft);
  return step;
}

document.addEventListener("error", event => {
  if (event.target.matches?.(".game-art img, .hero-image")) event.target.hidden = true;
}, true);

document.addEventListener("click", event => {
  const control = event.target.closest("[data-action]");
  if (!control) return;
  const { action, id, source } = control.dataset;
  if (action === "start" || action === "edit") {
    track("quiz_start");
    go("#/pick/1");
  }
  if (action === "retry") loadGames();
  if (action === "reset") {
    Object.assign(catalogFilters, defaultCatalogFilters);
    render();
    main.querySelector('[name="query"]')?.focus();
  }
  if (action === "details" || action === "save") {
    const game = games.find(item => item.id === id);
    if (game && action === "details") openDetails(game, source, control);
    if (game && action === "save") toggleGame(game, source);
  }
  if (action === "close-game") gameDialog.close();
  if (action === "privacy") showPrivacy();
  if (action === "allow" || action === "decline") {
    privacyDialog.close();
    setConsent(action === "allow");
    if (route().view === "home") track("landing_open");
  }
});

document.addEventListener("submit", event => {
  if (event.target.id === "catalog-filters") event.preventDefault();
  if (event.target.id !== "quiz-form") return;
  event.preventDefault();
  const form = event.target;
  const step = saveDraft(form);
  const index = Number(form.dataset.step);
  if (index === 0 && !draft.platforms.length) {
    const error = form.querySelector("#quiz-error");
    error.hidden = false;
    form.querySelector("fieldset").setAttribute("aria-invalid", "true");
    error.focus();
    return;
  }
  track(step.event);
  if (index < steps.length - 1) {
    go(`#/pick/${index + 2}`);
    return;
  }
  preferences = normalizePreferences(draft);
  writeStored(preferencesKey, preferences);
  go("#/results");
});

main.addEventListener("change", event => {
  const form = event.target.form;
  if (form?.id !== "quiz-form") return;
  saveDraft(form);
  if (draft.platforms.length) {
    form.querySelector("#quiz-error").hidden = true;
    form.querySelector("fieldset").removeAttribute("aria-invalid");
  }
});

main.addEventListener("input", event => {
  if (event.target.form?.id !== "catalog-filters") return;
  catalogFilters[event.target.name] = event.target.value;
  clearTimeout(catalogRenderTimer);
  catalogRenderTimer = setTimeout(() => {
    const list = document.querySelector("#catalog-cards");
    if (list) list.innerHTML = catalogCards();
  }, 110);
});

gameDialog.addEventListener("close", () => {
  if (!currentDialog) return;
  const { trigger } = currentDialog;
  currentDialog = null;
  if (trigger?.isConnected) trigger.focus({ preventScroll: true });
  else (main.querySelector('[data-action="save"], [data-action="start"]') || main).focus({ preventScroll: true });
});
gameDialog.addEventListener("click", event => {
  if (event.target === gameDialog) {
    const bounds = gameDialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) gameDialog.close();
  }
});
privacyDialog.addEventListener("cancel", () => {
  if (consent() === null) setConsent(false);
});

window.addEventListener("hashchange", () => {
  if (gameDialog.open) {
    currentDialog = null;
    gameDialog.close();
  }
  render(true);
});
window.addEventListener("storage", event => {
  if (event.key !== collectionKey && event.key !== null) return;
  collection = readCollection();
  if (route().view === "collection") render();
  else for (const game of games) updateSaveButtons(game);
  updateCount();
});

document.querySelector(".skip").addEventListener("click", event => {
  event.preventDefault();
  main.focus();
  main.scrollIntoView();
});

if (analyticsAvailable) {
  document.querySelector('[data-action="privacy"]').hidden = false;
  startAnalytics();
  if (consent() === null) showPrivacy();
}
loadGames();
