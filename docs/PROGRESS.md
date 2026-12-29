# Состояние NwkBox после первой беты

База разработки — [feature/nwkbox-desktop](https://github.com/nwkpjt/NwkBox/tree/feature/nwkbox-desktop) на `ac4ed9e`, совпадает с [опубликованной бетой](https://github.com/nwkpjt/NwkBox/releases/tag/v1.0.0-beta.1). Ветка `main` на `8891cc6` содержит начальную документацию и отдельный сценарий публикации. В ней нет исходников Electron.

В [ветке изменений](https://github.com/nwkpjt/NwkBox/tree/codex/desktop-beta-stability) исправлены восстановление профиля, сохранение черновиков, работа с провайдерами и навигация. [План и приоритеты](PLAN.md) · [Изменения](../CHANGELOG.md) · [Решения](DECISIONS.md).

## Проверки

В `26505b5` собраны изменения приложения, проверок и конфигурации упаковки. Установка из lockfile, ESLint, TypeScript, 72 теста Vitest, production build и два сценария Playwright в Electron прошли на Debian 13. [Отчёт](QA.md) · [CI на Ubuntu и Windows](https://github.com/nwkpjt/NwkBox/actions/runs/52582449524).

Внутренняя версия осталась 1.0.0. Для сравнения сборок проверяйте коммит и SHA256SUMS из соответствующего архива. Новый тег и релиз не создавались.

## Открытые вопросы

Лицензия, постоянный знак, подпись дистрибутивов и дата следующего релиза остаются за владельцем. Для проверки внешнего аккаунта NWKAI.STORE нужны отдельное согласие на расход токенов и ключ в окружении. [Проверенная совместимость](COMPATIBILITY.md)
