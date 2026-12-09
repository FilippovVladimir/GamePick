# Финальные макеты GamePick

[Открыть альбом](index.html). 16 экранов и состояний в двух размерах. Это отдельные векторные композиции, подготовленные до реализации сайта. Слои текста, границ и панелей отделены от растровых иллюстраций. Самодостаточные файлы лежат в `frames/`. Пути для прохода описаны в [карте тачпойнтов](../requirements.md#карта-тачпойнтов).

[Редактируемые макеты в Figma](https://www.figma.com/design/8zmOXLpX47zsXDTraG8rH1).

## Повторный перенос в Figma

1. Создать новый дизайн-файл в рабочем пространстве команды и две страницы «1440 · Компьютер» и «390 · Смартфон».
2. На каждую страницу перетащить соответствующие 16 SVG-файлов из `frames/`. Открыть макеты с изображениями и проверить клиппинг, начертания и переносы строк после импорта. Если Figma изменила SVG-эффекты, экспортировать соответствующий SVG из браузера в PNG или поставить изображения на слои из `assets/`, сверяясь с альбомом. Для редактирования использовать SVG и отдельные слои.
3. Создать из импортированных групп фреймы по ширине файла, подписать их названиями из альбома. Если нужно показать путь, связать «Главная» → «Платформа» → «Жанры» → «Длительность» → «Игровой опыт» → «Подборка» → «Подробности» и «Коллекция».
4. В Share установить ссылку на просмотр для преподавателя. Открыть её в приватном окне и заменить поле ссылки в отчёте.

## Иллюстрации

`assets/hero.jpg` и `assets/covers.jpg` созданы встроенным ImageGen. Первая иллюстрация изображает вулканический ландшафт с лаймовым затмением и силуэтом путешественника. Вторая — рубрикатор атмосферных обложек из шести оригинальных пейзажей: деревня, огненный дворец, космическая станция, горы, подводная обсерватория, готический город. Оба промпта требовали исключить текст, логотипы и узнаваемые материалы существующих игр.

<details>
<summary>Промпты ImageGen, оригинальный текст</summary>

**Главная**

> Wide 3:2 editorial key art for a dark videogame discovery website. Original science-fantasy environment, no existing game assets, no words. A vast moss-dark volcanic mountain landscape at dusk, an immense pale electric-lime eclipse and thin orbital arc in upper right, a small solitary explorer on a jagged slate ledge on right, layered mountains and glowing grass in foreground. Deep black-charcoal and muted blue-green shades, soft mist, dramatic cinematic art with palpable detail and film grain. Keep left 45 percent naturally dark, sparsely composed and suitable for overlaid white text. No text, logo or UI. Landscape framing.

**Иллюстративные обложки**

> Landscape 3:2 contact sheet with exactly 3 columns and 2 rows of six distinct 3:2 borderless cinematic artwork panels, perfectly edge-to-edge without gaps or separators, equal dimensions, strict grid for CSS slicing. No letters, no watermark, no characters or art from existing games. Top row left: quiet medieval village with luminous green fields and golden sunrise; middle: fiery underworld bronze palace and lone traveler, coral red; right: an astronaut and small campfire on alien rocky hill under a cobalt starry sky. Bottom row left: whimsical mountain climber in red coat amid violet alpine peaks; middle: blue submerged observatory with bioluminescent underwater landscape; right: grim gothic detectives silhouetted in misty ochre city. Each panel unique, painterly, high cinematic contrast and wonderful composition, detailed clear identities.

</details>
