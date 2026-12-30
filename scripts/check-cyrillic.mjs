import { readdir, readFile, stat } from "node:fs/promises";
import { sep } from "node:path";
import { checkedFiles, isShippedSource, reportHits } from "./lib/check-files.mjs";

const rootEntries = await readdir(".", { withFileTypes: true });
const rootFiles = rootEntries.filter((entry) => entry.name === ".github" || (entry.isFile() && entry.name !== ".git" && !entry.name.endsWith(".md"))).map((entry) => entry.name);
const DEFAULT_ROOTS = ["src", "scripts", ...rootFiles];
const CORE_RU_CATALOG_SEGMENTS = ["src", "core", "messages", "ru.ts"];
const CYRILLIC = /\p{Script=Cyrillic}/u;

await reportHits(DEFAULT_ROOTS, findCyrillicIn);

async function findCyrillicIn(root) {
  if ((await stat(root)).isFile()) return shouldCheck(root) ? cyrillicHits(root) : [];
  const hits = [];
  for (const file of await checkedFiles(root, shouldCheck)) hits.push(...(await cyrillicHits(file)));
  return hits;
}

function shouldCheck(path) {
  return isShippedSource(path) && !isRussianCatalog(path);
}

function isRussianCatalog(path) {
  const segments = path.split(sep);
  return segments.at(-1) === "messages.ru.ts" || segments.slice(-CORE_RU_CATALOG_SEGMENTS.length).join("/") === CORE_RU_CATALOG_SEGMENTS.join("/");
}

async function cyrillicHits(path) {
  const data = await readFile(path);
  if (data.includes(0)) return [];
  const lines = data.toString("utf8").split("\n");
  return lines.flatMap((line, index) => (CYRILLIC.test(line) ? [`${path}:${index + 1}`] : []));
}
