import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { errorText, type PathErrorHandler } from "../errors";
import { languageFromLocale, type Language } from "../i18n/language";
import { settingsSchema, type Settings } from "../model/settings";
import { readTextOrNull } from "./fs-utils";
import { parseJson, writeJsonFile } from "./json-file";
import { projectDirNames } from "./load";

const SETTINGS_FILE = ".settings.json";

export function settingsFilePath(root: string): string {
  return join(root, SETTINGS_FILE);
}

type SettingsFile = { found: false } | { found: true; valid: false } | { found: true; valid: true; settings: Settings };

async function readSettingsFile(root: string): Promise<SettingsFile> {
  const text = await readTextOrNull(settingsFilePath(root));
  if (text === null) return { found: false };
  const settings = parseJson(text, settingsSchema);
  return settings === null ? { found: true, valid: false } : { found: true, valid: true, settings };
}

export async function writeSettings(root: string, settings: Settings, onError: PathErrorHandler): Promise<void> {
  await mkdir(root, { recursive: true });
  await writeJsonFile(settingsFilePath(root), settings, { onErrorAfterPublish: onError });
}

export type SettledLanguage = { language: Language; invalidSettingsFile: boolean; saveFailure: string | null };

type LanguageSource = "settings" | "unset" | "invalid-settings" | "temporary";

const LANGUAGE_OF_BACKLOGS_BEFORE_SETTINGS: Language = "ru";

export async function settleLanguage(root: string, env: NodeJS.ProcessEnv, onError: PathErrorHandler): Promise<SettledLanguage> {
  const { language, source } = await decideLanguage(root, env);
  const saveFailure = source === "unset" || source === "temporary" ? await saveLanguageOrFailure(root, source === "temporary" ? { language, temporary: true } : { language }, onError) : null;
  return { language, invalidSettingsFile: source === "invalid-settings", saveFailure };
}

export async function readLanguageOrLocale(root: string, env: NodeJS.ProcessEnv, onUnreadable: (error: unknown) => void): Promise<Language> {
  try {
    return (await decideLanguage(root, env)).language;
  } catch (error) {
    onUnreadable(error);
    return localeLanguage(env);
  }
}

async function decideLanguage(root: string, env: NodeJS.ProcessEnv): Promise<{ language: Language; source: LanguageSource }> {
  const file = await readSettingsFile(root);
  if (!file.found || (file.valid && file.settings.temporary)) {
    if (!file.found && (await hasProjects(root))) return { language: LANGUAGE_OF_BACKLOGS_BEFORE_SETTINGS, source: "unset" };
    const locale = messageLocale(env);
    const temporary = /^(C|POSIX)(?:[.@]|$)/i.test(locale);
    if (temporary && file.found) return { language: file.settings.language, source: "settings" };
    return { language: languageFromLocale(locale), source: temporary ? "temporary" : "unset" };
  }
  return file.valid ? { language: file.settings.language, source: "settings" } : { language: localeLanguage(env), source: "invalid-settings" };
}

async function saveLanguageOrFailure(root: string, settings: Settings, onError: PathErrorHandler): Promise<string | null> {
  try {
    await writeSettings(root, settings, onError);
    return null;
  } catch (error) {
    return errorText(error);
  }
}

export function localeLanguage(env: NodeJS.ProcessEnv): Language {
  return languageFromLocale(messageLocale(env));
}

function messageLocale(env: NodeJS.ProcessEnv): string {
  return env.LC_ALL || env.LC_MESSAGES || env.LANG || Intl.DateTimeFormat().resolvedOptions().locale;
}

async function hasProjects(root: string): Promise<boolean> {
  return (await projectDirNames(root)).length > 0;
}
