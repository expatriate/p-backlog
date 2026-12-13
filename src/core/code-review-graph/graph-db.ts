import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { remembered } from "../remembered";
import { errorCode, hasErrorCode } from "../errors";

const SYMBOL_KINDS = ["Class", "Function", "Type", "Test"] as const;

export type GraphSymbolKind = (typeof SYMBOL_KINDS)[number] | "other";

export type GraphSymbol = { qualifiedName: string; kind: GraphSymbolKind; from: number; to: number };

type GraphFileState = "fresh" | "changed" | "absent";

export type CodeGraph = {
  fileState(path: string, fileHash: string): GraphFileState;
  symbolAt(path: string, line: number, fileHash: string): GraphSymbol | null;
  close(): void;
};

const GRAPH_FILE = join(".code-review-graph", "graph.db");
const SUPPORTED_SCHEMA = "13";

type SymbolRow = { qualified_name: string; kind: string; line_start: number; line_end: number };

export function hasCodeGraph(repo: string): boolean {
  return existsSync(join(repo, GRAPH_FILE));
}

type ReadMode = "live" | "snapshot";

export function openCodeGraph(repo: string, mode: ReadMode = "live"): CodeGraph | null {
  let db: DatabaseSync | null = null;
  try {
    const { DatabaseSync: SqliteDatabase } = process.getBuiltinModule("node:sqlite");
    db = new SqliteDatabase(join(repo, GRAPH_FILE), { readOnly: true });
    if (mode === "snapshot") db.exec("BEGIN");
    const meta = readMetadata(db);
    const root = meta.get("repo_root");
    if (meta.get("schema_version") !== SUPPORTED_SCHEMA || root === undefined || realpathSync(root) !== realpathSync(repo)) {
      db.close();
      return null;
    }
    return codeGraph(db, root, mode);
  } catch (error) {
    closeIfOpen(db);
    if (isEnvironmentFailure(error)) return null;
    throw error;
  }
}

function readMetadata(db: DatabaseSync): Map<string, string> {
  const rows = db.prepare("select key, value from metadata").all() as { key: string; value: string }[];
  return new Map(rows.map((row) => [row.key, row.value]));
}

function codeGraph(db: DatabaseSync, repo: string, mode: ReadMode): CodeGraph {
  // Unary + keeps SQLite from scanning every File via the low-selectivity kind index.
  const fileNode = db.prepare("select file_hash from nodes where file_path = ? and +kind = 'File'");
  const enclosing = db.prepare(
    "select qualified_name, kind, line_start, line_end from nodes where file_path = ? and kind != 'File' and line_start <= ? and line_end >= ? order by line_end - line_start asc limit 1",
  );

  type FileRow = { file_hash: string | null };
  const files = new Map<string, FileRow | undefined>();
  const fileState = (path: string, fileHash: string): GraphFileState => {
    const read = () => ask(fileNode, (statement) => statement.get(join(repo, path)) as FileRow | undefined, undefined);
    const row = mode === "snapshot" ? remembered(files, path, read) : read();
    if (row === undefined) return "absent";
    return row.file_hash === fileHash ? "fresh" : "changed";
  };

  return {
    fileState,
    symbolAt(path, line, fileHash) {
      if (fileState(path, fileHash) !== "fresh") return null;
      const file = join(repo, path);
      const row = ask(enclosing, (statement) => statement.get(file, line, line) as SymbolRow | undefined, undefined);
      return row === undefined ? null : { qualifiedName: row.qualified_name, kind: symbolKindOf(row.kind), from: row.line_start, to: row.line_end };
    },
    close() {
      closeIfOpen(db);
    },
  };
}

function symbolKindOf(stored: string): GraphSymbolKind {
  return SYMBOL_KINDS.find((kind) => kind === stored) ?? "other";
}

function ask<T>(statement: StatementSync, run: (statement: StatementSync) => T, fallback: T): T {
  try {
    return run(statement);
  } catch (error) {
    if (isEnvironmentFailure(error)) return fallback;
    throw error;
  }
}

function isEnvironmentFailure(error: unknown): boolean {
  return typeof errorCode(error) === "string";
}

function closeIfOpen(db: DatabaseSync | null): void {
  try {
    db?.close();
  } catch (error) {
    if (!hasErrorCode(error, "ERR_INVALID_STATE")) throw error;
  }
}
