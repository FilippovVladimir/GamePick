export const platforms = Object.freeze({ pc: "ПК", ps: "PlayStation 5", xbox: "Xbox Series", switch: "Nintendo Switch" });
export const genres = Object.freeze({
  adventure: "Приключения", action: "Экшен", rpg: "Ролевые", strategy: "Стратегии",
  puzzle: "Головоломки", simulation: "Симуляторы", platform: "Платформеры", racing: "Гонки"
});
export const experiences = Object.freeze({
  story: "Сюжет", explore: "Исследование", tactics: "Тактика", fast: "Динамика", cozy: "Расслабление"
});
export const durations = Object.freeze({
  any: "Неважно", short: "Меньше 8 часов", medium: "8–20 часов", long: "Больше 20 часов"
});

const validKeys = (list, labels) => Array.isArray(list)
  ? [...new Set(list.filter(key => typeof key === "string" && Object.hasOwn(labels, key)))]
  : [];

export function normalizePreferences(value = {}) {
  return {
    platforms: validKeys(value?.platforms, platforms),
    genres: validKeys(value?.genres, genres),
    duration: typeof value?.duration === "string" && Object.hasOwn(durations, value.duration) ? value.duration : "any",
    experience: validKeys(value?.experience, experiences)
  };
}

export function durationBand(hours) {
  if (hours < 8) return "short";
  if (hours <= 20) return "medium";
  return "long";
}

export function recommend(games, rawPreferences) {
  const preference = normalizePreferences(rawPreferences);
  if (!preference.platforms.length) return [];

  const hasTime = preference.duration !== "any";
  const hasSoftPreferences = preference.genres.length || preference.experience.length || hasTime;

  return games
    .filter(game => game.platforms.some(value => preference.platforms.includes(value)))
    .map(game => {
      const matchGenres = preference.genres.filter(value => game.genres.includes(value));
      const matchExperience = preference.experience.filter(value => game.experience.includes(value));
      const matchTime = hasTime && durationBand(game.hours) === preference.duration;
      const score = 3 * matchGenres.length + 2 * matchExperience.length + 3 * Number(matchTime);
      const reasons = [
        ...matchGenres.map(value => genres[value].toLocaleLowerCase("ru")),
        ...matchExperience.map(value => experiences[value].toLocaleLowerCase("ru"))
      ];
      if (matchTime) reasons.push("подходящая длительность");
      return { game, score, reasons, timeMismatch: hasTime && !matchTime };
    })
    .filter(entry => !hasSoftPreferences || entry.score > 0)
    .sort((a, b) => b.score - a.score || a.game.hours - b.game.hours || a.game.title.localeCompare(b.game.title, "ru"));
}

export function filterCatalog(games, { query = "", platform = "", genre = "", duration = "", sort = "" } = {}) {
  const term = query.trim().toLocaleLowerCase("ru").replace(/’/g, "'");
  const filtered = games.filter(game =>
    game.title.toLocaleLowerCase("ru").replace(/’/g, "'").includes(term)
    && (!platform || game.platforms.includes(platform))
    && (!genre || game.genres.includes(genre))
    && (!duration || duration === "any" || durationBand(game.hours) === duration)
  );
  if (sort === "shortest") return filtered.sort((a, b) => a.hours - b.hours);
  if (sort === "longest") return filtered.sort((a, b) => b.hours - a.hours);
  return filtered;
}

export function parseCatalog(value) {
  if (!Array.isArray(value) || !value.length) throw new Error("Пустой каталог");
  const ids = new Set();
  for (const game of value) {
    if (!game || typeof game.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(game.id) ||
        ids.has(game.id) || typeof game.title !== "string" || !game.title.trim() ||
        typeof game.description !== "string" || !Number.isInteger(game.year) ||
        !Number.isFinite(game.hours) || game.hours <= 0 ||
        !validSource(game.cover) ||
        !validList(game.genres, genres) || !validList(game.platforms, platforms) ||
        !validList(game.experience, experiences) || !validSource(game.sources?.game) || !validSource(game.sources?.duration)) {
      throw new Error("Некорректная запись каталога");
    }
    ids.add(game.id);
  }
  return value;
}

function validList(list, options) {
  return Array.isArray(list) && list.length > 0 && list.every(value => Object.hasOwn(options, value));
}

function validSource(value) {
  if (typeof value !== "string") return false;
  try { return new URL(value).protocol === "https:"; }
  catch { return false; }
}
