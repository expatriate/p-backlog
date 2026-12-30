import { countRu, NBSP } from "../../core/i18n/plural";

export const appRu = {
  docTitle: (title: string): string => `${title} — Беклог`,
  crashTitle: "Интерфейс беклога сломался",
  crashHint: "Обновите страницу. Если ошибка повторится, перезапустите сервер беклога.",
  notFoundTitle: "Страница не найдена",
  backToProjects: "Вернуться к проектам",
  serverErrorPrefixed: (message: string): string => `Сервер вернул ошибку: ${message}. Повторите; если не проходит — перезапустите сервер беклога.`,
  serverStatusError: (status: number): string => `Сервер вернул ошибку ${status}. Повторите; если не проходит — перезапустите сервер беклога.`,
  unreachableMessage: <T>(command: (text: string) => T): Array<string | T> => [
    "Сервер беклога не отвечает. Запустите его: ",
    command("backlog serve"),
    " — или установите службой, чтобы он поднимался сам: ",
    command("backlog service install"),
  ],
  timedOutMessage: "Сервер беклога не ответил вовремя. Повторите; если не проходит — перезапустите сервер беклога.",
  scopeNote: (activeCount: number, totalCount: number): string => `учтено ${activeCount} из${NBSP}${countRu(totalCount, "проекта", "проектов", "проектов")}`,
  bootLoadError: "Не удалось загрузить интерфейс — обновите страницу",
  bootSettingsError: "Сервер беклога не отвечает",
};

export type AppMessages = typeof appRu;
