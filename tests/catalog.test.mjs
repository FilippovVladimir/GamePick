import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { durationBand, filterCatalog, normalizePreferences, parseCatalog, recommend } from "../js/catalog.mjs";

const games = parseCatalog(JSON.parse(await readFile(new URL("../data/games.json", import.meta.url), "utf8")));

test("реальный каталог имеет 60–100 уникальных записей с допустимыми полями", () => {
  assert.ok(games.length >= 60 && games.length <= 100);
  assert.throws(() => parseCatalog([]));
  assert.throws(() => parseCatalog([games[0], games[0]]));
  assert.throws(() => parseCatalog([{ ...games[0], cover: 100 }]));
  assert.throws(() => parseCatalog([{ ...games[0], cover: "http://example.test/cover.jpg" }]));
  assert.equal(new Set(games.map(game => game.cover)).size, games.length);
});

test("платформы обязательны и объединяются через ИЛИ", () => {
  assert.deepEqual(recommend(games, {}), []);
  const result = recommend(games, { platforms: ["ps", "switch"] });
  assert.equal(result.length, games.filter(game => game.platforms.includes("ps") || game.platforms.includes("switch")).length);
  assert.ok(result.some(entry => entry.game.id === "astro-bot"));
  assert.ok(result.some(entry => entry.game.id === "xenoblade-3"));
});

test("ранжирование учитывает жанр, опыт и время, объясняет выход из диапазона", () => {
  const result = recommend(games, { platforms: ["pc"], genres: ["adventure"], duration: "medium", experience: ["explore"] });
  assert.ok(result.every((item, index) => !index || item.score <= result[index - 1].score));
  const outerWilds = result.find(entry => entry.game.id === "outer-wilds");
  assert.equal(outerWilds.score, 8);
  assert.deepEqual(outerWilds.reasons, ["приключения", "исследование", "подходящая длительность"]);
  assert.equal(result.find(entry => entry.game.id === "subnautica").timeMismatch, true);
});

test("ранжирование даёт пустой результат и детерминированно разрешает равенство", () => {
  assert.deepEqual(recommend(games, { platforms: ["switch"], genres: ["racing"], duration: "any" })
    .map(entry => entry.game.id), ["hotshot-racing", "art-of-rally"]);
  const filtered = recommend([games.find(game => game.id === "astro-bot")], { platforms: ["ps"], genres: ["strategy"] });
  assert.deepEqual(filtered, []);
  const same = games.slice(0, 3).map(game => ({ ...game, hours: 10 })).reverse();
  assert.deepEqual(recommend(same, { platforms: ["pc"] }).map(entry => entry.game.title), ["Hades", "Outer Wilds", "Stardew Valley"]);
});

test("границы длительности и нормализация устаревших значений", () => {
  assert.deepEqual([7.99, 8, 20, 20.01].map(durationBand), ["short", "medium", "medium", "long"]);
  assert.deepEqual(normalizePreferences({ platforms: ["pc", "pc", "old", ["xbox"]], duration: ["short"] }),
    { platforms: ["pc"], genres: [], duration: "any", experience: [] });
});

test("каталог сочетает поиск, жанр и платформу", () => {
  assert.deepEqual(filterCatalog(games, { query: "  OUTER  ", genre: "adventure", platform: "switch" }).map(game => game.id), ["outer-wilds"]);
  assert.deepEqual(filterCatalog(games, { query: "outer", genre: "racing", platform: "switch" }), []);
});

test("каталог фильтрует длительность и сортирует без изменения исходного порядка", () => {
  const match = filterCatalog(games, { platform: "switch", genre: "racing", duration: "short", sort: "shortest" });
  assert.deepEqual(match.map(game => game.id), ["hotshot-racing"]);
  const demo = [
    { ...games[0], hours: 20 },
    { ...games[1], hours: 8 },
    { ...games[2], hours: 8 },
    { ...games[3], hours: 21 }
  ];
  assert.deepEqual(filterCatalog(demo, { duration: "medium", sort: "shortest" }).map(game => game.hours), [8, 8, 20]);
  assert.deepEqual(filterCatalog(demo, { sort: "longest" }).map(game => game.hours), [21, 20, 8, 8]);
  assert.deepEqual(filterCatalog(demo, { sort: "shortest" }).slice(0, 2).map(game => game.id), [demo[1].id, demo[2].id]);
  assert.deepEqual(demo.map(game => game.hours), [20, 8, 8, 21]);
});
