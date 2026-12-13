import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeTempDir } from "../store/testing/temp-dirs";
import { makeGraphDb } from "./testing/make-graph-db";
import { openCodeGraph } from "./graph-db";

const FILE = { path: "src/upload.ts", hash: "a".repeat(64) };

async function repoWithGraph(options?: { schemaVersion?: number; repoRoot?: string }): Promise<string> {
  const repo = await makeTempDir();
  await makeGraphDb(
    repo,
    [
      {
        ...FILE,
        symbols: [
          { name: "uploadFile", kind: "Function", from: 10, to: 40 },
          { name: "retry", kind: "Function", from: 20, to: 25 },
        ],
      },
    ],
    options,
  );
  return repo;
}

describe("openCodeGraph", () => {
  it("на строке внутри вложенного символа отдаёт его, а не объемлющий", async () => {
    const graph = openCodeGraph(await repoWithGraph());

    expect(graph?.symbolAt("src/upload.ts", 22, FILE.hash)).toMatchObject({ qualifiedName: expect.stringMatching(/::retry$/), from: 20, to: 25 });
    expect(graph?.symbolAt("src/upload.ts", 12, FILE.hash)).toMatchObject({ qualifiedName: expect.stringMatching(/::uploadFile$/), from: 10, to: 40 });
    graph?.close();
  });

  it("во время перестроения графа не смешивает старый хеш и новые символы", async () => {
    const repo = await repoWithGraph();
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    const writer = new DatabaseSync(join(repo, ".code-review-graph", "graph.db"));
    writer.exec("PRAGMA journal_mode=WAL");
    const snapshot = openCodeGraph(repo, "snapshot");
    const live = openCodeGraph(repo);
    try {
      expect(snapshot?.fileState(FILE.path, FILE.hash)).toBe("fresh");
      expect(live?.fileState(FILE.path, FILE.hash)).toBe("fresh");
      writer.exec("BEGIN; UPDATE nodes SET file_hash='updated'; UPDATE nodes SET qualified_name='new' WHERE name='retry'; COMMIT");
      expect(snapshot?.symbolAt(FILE.path, 22, FILE.hash)?.qualifiedName).toMatch(/::retry$/);
      expect(live?.symbolAt(FILE.path, 22, FILE.hash)).toBeNull();
    } finally {
      snapshot?.close();
      live?.close();
      writer.close();
    }
  });

  it("не отвечает про файл, который изменился после сборки графа", async () => {
    const graph = openCodeGraph(await repoWithGraph());

    expect(graph?.symbolAt("src/upload.ts", 22, "b".repeat(64))).toBeNull();
    graph?.close();
  });

  it("строка вне символов и неизвестный файл дают null", async () => {
    const graph = openCodeGraph(await repoWithGraph());

    expect(graph?.symbolAt("src/upload.ts", 5, FILE.hash)).toBeNull();
    expect(graph?.symbolAt("src/other.ts", 22, FILE.hash)).toBeNull();
    graph?.close();
  });

  it("чужая схема, чужой репозиторий и отсутствие базы дают null вместо графа", async () => {
    expect(openCodeGraph(await repoWithGraph({ schemaVersion: 99 }))).toBeNull();
    expect(openCodeGraph(await repoWithGraph({ repoRoot: "/другой/репозиторий" }))).toBeNull();
    expect(openCodeGraph(await makeTempDir())).toBeNull();
  });
});
