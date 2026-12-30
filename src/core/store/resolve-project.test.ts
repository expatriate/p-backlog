import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Project } from "../model/types";
import { cachedRepoRoots, lookupProjectForDir, recordedProjectLookup, readGitRoots, type DirGitRoots, type ProjectLookup, type RepoContext, type WorktreeTenure } from "./resolve-project";
import { failOnPathError } from "./testing/path-errors";
import { gitAddWorktree, gitCommitAll, makeGitRepo, makeTempDir, writeFiles } from "./testing/temp-dirs";

const projectIdOf = (lookup: ProjectLookup) => ("project" in lookup ? lookup.project.id : null);
const contextIn = (home: string): RepoContext => ({ home, onUnreadable: failOnPathError });

const projectForRoots = (projects: readonly Project[], dir: string, dirRoots: DirGitRoots, context: RepoContext) => {
  const lookup = lookupProjectForDir({ projects, errors: [] }, dir, dirRoots, context);
  return "project" in lookup ? lookup.project : undefined;
};
const projectForDir = (projects: readonly Project[], dir: string, context: RepoContext) => projectForRoots(projects, dir, readGitRoots(dir, context.onUnreadable), context);

function project(id: string, repos: string[]): Project {
  return { id, name: id, prefix: id.toUpperCase(), repos, active: true, extra: {}, body: "", path: `/backlog/${id}/project.md` };
}

async function repoWithOutsideWorktree() {
  const home = await makeTempDir();
  const repo = await makeGitRepo(home, "projects/spa");
  await writeFiles(repo, { "src/a.ts": "x\n" });
  gitCommitAll(repo, "начало", "2026-09-17T10:00:00+03:00");
  const worktree = join(home, "projects/spa-feature");
  gitAddWorktree(repo, worktree, "feature");
  return { home, repo, worktree };
}

describe("readGitRoots", () => {
  it("возвращает корень git-репозитория для вложенной директории", async () => {
    const repo = await makeGitRepo(await makeTempDir(), "spa");
    const nested = join(repo, "src/components");
    await mkdir(nested, { recursive: true });
    expect(readGitRoots(nested, failOnPathError)).toEqual({ worktree: repo, main: repo });
  });

  it("репозиторий с --separate-git-dir: основной корень — рабочее дерево, а не каталог .git", async () => {
    const home = await makeTempDir();
    const work = join(home, "work");
    await mkdir(join(home, "sep"));
    execFileSync("git", ["init", "-q", "--separate-git-dir", join(home, "sep/.git"), work]);

    expect(readGitRoots(work, failOnPathError)).toEqual({ worktree: work, main: work });
  });

  it("вне git — not-in-repo", async () => {
    expect(readGitRoots(await makeTempDir(), failOnPathError)).toBe("not-in-repo");
  });
});

describe("lookupProjectForDir", () => {
  it("находит проект по репозиторию, в том числе из вложенной директории, через ~ и симлинк", async () => {
    const home = await makeTempDir();
    const repo = await makeGitRepo(home, "projects/spa");
    const nested = join(repo, "src");
    await mkdir(nested);
    const alias = join(home, "spa-link");
    await symlink(repo, alias);
    const projects = [project("torg", ["/nonexistent"]), project("spa", ["~/projects/spa"])];

    expect(projectForDir(projects, nested, contextIn(home))?.id).toBe("spa");
    expect(projectForDir(projects, alias, contextIn(home))?.id).toBe("spa");
  });

  it("находит проект, если репозиторий лежит внутри пути из repos", async () => {
    const home = await makeTempDir();
    const repo = await makeGitRepo(home, "mono/packages/web");
    expect(projectForDir([project("mono", [join(home, "mono")])], repo, contextIn(home))?.id).toBe("mono");
  });

  it("из git worktree вне основного репозитория находит проект основного репозитория", async () => {
    const { home, repo, worktree } = await repoWithOutsideWorktree();

    expect(projectForDir([project("spa", [repo])], join(worktree, "src"), contextIn(home))?.id).toBe("spa");
  });

  it("из git worktree проект основного репозитория побеждает зонтичный проект на родительском каталоге", async () => {
    const { home, repo, worktree } = await repoWithOutsideWorktree();
    const projects = [project("umbrella", [join(home, "projects")]), project("spa", [repo])];

    expect(projectForDir(projects, worktree, contextIn(home))?.id).toBe("spa");
  });

  it("на файловой системе без учёта регистра находит проект, если путь в repos записан в другом регистре", async ({ skip }) => {
    const home = await makeTempDir();
    const repo = await makeGitRepo(home, "CaseRepo");
    const differentCase = join(home, "caserepo");
    if (!existsSync(differentCase)) skip();

    expect(projectForDir([project("case", [differentCase])], repo, contextIn(home))?.id).toBe("case");
  });

  it("не путает соседние каталоги с общим префиксом имени", async () => {
    const home = await makeTempDir();
    await makeGitRepo(home, "spa");
    const neighbour = await makeGitRepo(home, "spa-admin");
    expect(projectForDir([project("spa", [join(home, "spa")])], neighbour, contextIn(home))).toBeUndefined();
  });

  it.each(["", ".", "src"])("запись с cwd %j не приписывается проекту сервера", async (cwd) => {
    const context = contextIn(await makeTempDir());
    const known = { projects: [project("server", [process.cwd()])], errors: [] };
    const owner = await recordedProjectLookup(known, { lookupRepoRoot: cachedRepoRoots(context), worktreeRepos: {} }, context)(cwd);

    expect("project" in owner(Date.now())).toBe(false);
  });

  it.each([[""], ["."], ["src"]])("относительный путь %j в repos не покрывает каталог, из которого запущен процесс", async (repo) => {
    const context = contextIn(await makeTempDir());
    const known = { projects: [project("relative", [repo])], errors: [] };
    const recorded = await recordedProjectLookup(known, { lookupRepoRoot: cachedRepoRoots(context), worktreeRepos: {} }, context)(join(process.cwd(), "src", "deleted-lane-dir"));

    expect(projectForDir(known.projects, process.cwd(), context)).toBeUndefined();
    expect("project" in recorded(Date.now())).toBe(false);
  });

  it("сохранённый владелец удалённой линии важнее охватывающего каталога", async () => {
    const home = await makeTempDir();
    const context = contextIn(home);
    const lane = join(home, "projects/lanes/old");
    const main = join(home, "spa");
    const known = { projects: [project("work", [join(home, "projects")]), project("spa", [main])], errors: [] };
    const lookup = recordedProjectLookup(known, { lookupRepoRoot: cachedRepoRoots(context), worktreeRepos: { [lane]: [{ main, since: 0 }] } }, context);
    expect(projectIdOf((await lookup(join(lane, "src")))(Date.now()))).toBe("spa");
  });

  it.each(["", "vendor/inner"])("явная привязка удалённого каталога линии %s важнее её основного репозитория", async (suffix) => {
    const home = await makeTempDir();
    const context = contextIn(home);
    const lane = join(home, "lane");
    const main = join(home, "main");
    const dir = join(lane, suffix);
    const known = { projects: [project("explicit", [dir]), project("main", [main])], errors: [] };
    const lookup = recordedProjectLookup(known, { lookupRepoRoot: cachedRepoRoots(context), worktreeRepos: { [lane]: [{ main, since: 0 }] } }, context);
    expect(projectIdOf((await lookup(join(dir, "src")))(Date.now()))).toBe("explicit");
  });

  it("ошибка в project.md не отдаёт удалённый каталог родительскому проекту", async () => {
    const home = await makeTempDir();
    const context = contextIn(home);
    const broken = { projectId: "spa", fileKind: "project" as const, path: join(home, "spa/project.md"), claimedRepos: [], hiddenTasks: [], problems: [] };
    const lookup = recordedProjectLookup({ projects: [project("work", [home])], errors: [broken] }, { lookupRepoRoot: cachedRepoRoots(context), worktreeRepos: {} }, context);
    expect((await lookup(join(home, "spa/src")))(Date.now())).toEqual({ broken: [broken] });
  });

  describe("линия другого репозитория, занявшая путь удалённой линии", () => {
    const OPS_LANE_SINCE = Date.parse("2026-09-17T08:00:00Z");

    async function opsLaneOverSpaLane() {
      const { home, repo: ops } = await repoWithOutsideWorktree();
      const spa = await makeGitRepo(home, "projects/spa-old");
      const lane = join(home, "projects/lanes/stats");
      gitAddWorktree(ops, lane, "stats");
      const context = contextIn(home);
      const known = { projects: [project("spa", [spa]), project("ops", [ops])], errors: [] };
      const lookupAt = (worktreeRepos: Record<string, WorktreeTenure[]>) => recordedProjectLookup(known, { lookupRepoRoot: cachedRepoRoots(context), worktreeRepos }, context)(join(lane, "deleted"));
      return { spa, ops, lane, lookupAt };
    }

    it("важнее запомненного репозитория линии, пока её саму не запомнили", async () => {
      const { spa, lane, lookupAt } = await opsLaneOverSpaLane();

      const recorded = await lookupAt({ [lane]: [{ main: spa, since: 0 }] });

      expect(projectIdOf(recorded(OPS_LANE_SINCE - 1))).toBe("ops");
    });

    it("не забирает запуски, сделанные на этом пути до её появления", async () => {
      const { spa, ops, lane, lookupAt } = await opsLaneOverSpaLane();

      const recorded = await lookupAt({
        [lane]: [
          { main: spa, since: 0 },
          { main: ops, since: OPS_LANE_SINCE },
        ],
      });

      expect([recorded(OPS_LANE_SINCE - 1), recorded(OPS_LANE_SINCE)].map(projectIdOf)).toEqual(["spa", "ops"]);
    });
  });

  it("строгий поиск не приписывает удалённый каталог проекту с удалённым репозиторием", async () => {
    const home = await makeTempDir();
    const gone = join(home, "projects/spa-lanes/stats");

    expect(projectForRoots([project("spa", [gone])], join(gone, "src"), "not-in-repo", contextIn(home))).toBeUndefined();
  });

  it("корни git нечитаемы — проект не определяется, а не подбирается по самому каталогу", async () => {
    const { home, worktree } = await repoWithOutsideWorktree();
    const projects = [project("umbrella", [join(home, "projects")])];

    expect(projectForRoots(projects, worktree, "unreadable", contextIn(home))).toBeUndefined();
  });

  it("выбирает проект с самым специфичным репозиторием независимо от порядка в списке", async () => {
    const home = await makeTempDir();
    const parentRepo = await makeGitRepo(home, "projects");
    const nestedRepo = await makeGitRepo(parentRepo, "spa");
    const sibling = join(parentRepo, "other");
    await mkdir(sibling, { recursive: true });

    const monoProject = project("aaa-mono", [parentRepo]);
    const spaProject = project("spa", [nestedRepo]);

    for (const projects of [
      [monoProject, spaProject],
      [spaProject, monoProject],
    ]) {
      expect(projectForDir(projects, nestedRepo, contextIn(home))?.id).toBe("spa");
      expect(projectForDir(projects, sibling, contextIn(home))?.id).toBe("aaa-mono");
    }
  });
});

describe("cachedRepoRoots", () => {
  it("корень git для вложенного каталога, каталог вне git и несуществующий — not-in-repo", async () => {
    const home = await makeTempDir();
    const repo = await makeGitRepo(home, "spa");
    const nested = join(repo, "src", "deep");
    await mkdir(nested, { recursive: true });
    const plain = join(home, "plain");
    await mkdir(plain);
    const rootOf = cachedRepoRoots({ onUnreadable: failOnPathError });

    const alias = join(home, "linked-src");
    await symlink(nested, alias, "junction");
    expect(await rootOf(alias)).toEqual({ worktree: repo, main: repo });
    expect(await rootOf(nested)).toEqual({ worktree: repo, main: repo });
    expect(await rootOf(plain)).toBe("not-in-repo");
    expect(await rootOf(join(home, "нет"))).toBe("not-in-repo");
  });

  it("для git worktree вне основного репозитория отдаёт корень основного", async () => {
    const { repo, worktree } = await repoWithOutsideWorktree();

    expect(await cachedRepoRoots({ onUnreadable: failOnPathError })(join(worktree, "src"))).toEqual({ worktree, main: repo });
  });

  it("каталог, которого не было, находится после истечения срока кэша, а не остаётся вне git навсегда", async () => {
    const home = await makeTempDir();
    const later = join(home, "later");
    let clock = 0;
    const rootOf = cachedRepoRoots({ onUnreadable: failOnPathError, ttlMs: 1000, now: () => clock });

    expect(await rootOf(later)).toBe("not-in-repo");
    await makeGitRepo(home, "later");
    clock = 999;
    expect(await rootOf(later)).toBe("not-in-repo");
    clock = 1000;
    expect(await rootOf(later)).toEqual({ worktree: later, main: later });
  });
});
