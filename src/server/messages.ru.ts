export const serverRu = {
  taskNotFound: (id: string): string => `Задача ${id} не найдена`,
  taskChangedOnDisk: "Задача изменилась на диске",
  projectNotFound: (id: string): string => `Проект ${id} не найден`,
  projectFileUnparsed: (path: string, problems: string): string => `Проект не загружен: ${path} не разобран (${problems})`,
  confirmMismatch: "Подтверждение не совпадает с id проекта",
  bodyNotParsed: "Тело запроса не разобрано: ожидается JSON",
  bodyTooLarge: (mebibytes: number): string => `Тело запроса больше ${mebibytes} МиБ`,
  batchSkipped: {
    changed: (id: string): string => `${id} изменилась на диске`,
    "not-found": (id: string): string => `${id} не найдена`,
    "already-closed": (id: string): string => `${id} уже закрыта`,
    invalid: (id: string): string => `${id}: действие к ней не подходит`,
    busy: (id: string): string => `${id} занята другим процессом`,
  },
  batchFailed: (id: string, detail: string): string => `${id} не записана: ${detail}`,
  unknownRoute: (path: string): string => `Неизвестный адрес API: ${path}`,
  hostRejected: (host: string): string => `Запросы с хоста ${host} не принимаются`,
  jsonContentTypeExpected: "Ожидается Content-Type: application/json",

  serverStarted: (origin: string, root: string): string => `p-backlog: ${origin}\nКаталог беклога: ${root}`,

  closedEpics: (ids: string): string => `Закрыты завершённые эпики: ${ids}`,
  reopenedEpics: (ids: string): string => `Снова открыты эпики, в которых открыли задачу: ${ids}`,
  epicsBlockedByFiles: (paths: string): string => `Эпики не закрываются, пока не разобраны файлы: ${paths}`,
  deletedClosedTasks: (ids: string): string => `Удалены закрытые задачи: ${ids}`,
  conflictedDuringSweep: (ids: string): string => `Задачи менялись во время прохода, повторю при следующем: ${ids}`,
  invalidAfterSweep: (detail: string): string => `Не удалось обновить задачи, исправьте файлы: ${detail}`,

  languageUnreadable: (detail: string): string => `Не удалось прочитать настройку языка, сообщения идут на языке системы: ${detail}`,
  transcriptsScanFailed: (detail: string): string => `Не удалось прочитать расшифровки Claude Code: ${detail}`,
  watcherError: (root: string, detail: string): string => `Наблюдатель за каталогом ${root}: ${detail}`,

  listenFailed: (reason: string): string => `p-backlog не запустился: ${reason}`,
  portBusy: (port: number): string => `порт ${port} уже занят`,

  statsWarmupFailed: (path: string, detail: string): string => `Не удалось подготовить отчёт ${path}: ${detail}`,
  codeCacheReadFailed: (detail: string): string => `Не удалось прочитать кэш git: ${detail}`,
  codeCacheWriteFailed: (detail: string): string => `Не удалось сохранить кэш git: ${detail}`,
  projectsListenerFailed: (detail: string): string => `Не удалось передать кэшам новый список проектов, лишние записи останутся до следующей загрузки: ${detail}`,
  journalReadFailed: (path: string, detail: string): string => `Не удалось прочитать журнал ${path}, «Закрыты агентом» покажет и закрытые в вебе задачи проекта: ${detail}`,
};

export type ServerMessages = typeof serverRu;
