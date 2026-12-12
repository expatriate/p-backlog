import { execFileSync } from "node:child_process";
import { mkdir, rename, symlink } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runGit, type GitRunner } from "../git/run";
import { countingGit } from "../git/testing/counting-git";
import { gitAddWorktree, gitCheckout, gitCommitAll, gitHead, makeGitRepo, makeTempDir, writeFiles } from "../store/testing/temp-dirs";
import { createCodeSource } from "./code-source";

async function sampleRepo() {
  const repo = await makeGitRepo(await makeTempDir(), "sample");
  await writeFiles(repo, { "a.ts": "a\n" });
  gitCommitAll(repo, "first", "2026-09-10T10:00:00+03:00");
  return repo;
}

async function commitNext(repo: string) {
  await writeFiles(repo, { "a.ts": "next\n" });
  gitCommitAll(repo, "second", "2026-09-11T10:00:00+03:00");
}

function reader(repo: string, git: GitRunner = runGit) {
  const source = createCodeSource({ home: "/h", git });
  const projects = [{ id: "sample", name: "Sample", prefix: "SA", repos: [repo], active: true, extra: {}, body: "", path: "/sample/project.md" }];
  return () => source.startRead().stateKey(projects);
}

it("при неизменных ветках не запускает Git, после переключения, упаковки и отката сразу видит актуальные ссылки", async () => {
  const repo = await sampleRepo();
  const counter = countingGit();
  const key = reader(repo, counter.git);
  const check = async () => expect(await key()).toBe(await reader(repo)());
  const moveTrunk = (hash: string) => execFileSync("git", ["-C", repo, "update-ref", "refs/remotes/origin/trunk", hash]);
  const packRefs = () => execFileSync("git", ["-C", repo, "pack-refs", "--all"]);
  const first = gitHead(repo);
  await check();
  gitCheckout(repo, "feature", { create: true });
  await check();
  await commitNext(repo);
  await check();
  const second = gitHead(repo);
  gitCheckout(repo, "master");
  await check();
  moveTrunk(second);
  execFileSync("git", ["-C", repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk"]);
  await check();
  packRefs();
  await check();
  counter.reset();
  await check();
  expect(counter.processes()).toBe(0);
  moveTrunk(first);
  await check();
  packRefs();
  await check();
  moveTrunk(second);
  packRefs();
  await check();
  execFileSync("git", ["-C", repo, "checkout", "-q", "--detach", second]);
  await check();
});

it("связанный worktree видит перенос основной ветки и новый коммит в собственной ветке", async () => {
  const repo = await sampleRepo();
  const worktree = join(await makeTempDir(), "linked");
  gitAddWorktree(repo, worktree, "feature");
  const key = reader(worktree);
  const first = await key();
  await commitNext(repo);
  const next = await key();
  expect(next).not.toBe(first);
  await writeFiles(worktree, { "b.ts": "b\n" });
  gitCommitAll(worktree, "third", "2026-09-12T10:00:00+03:00");
  expect(await key()).not.toBe(next);
  expect(await key()).toBe(await reader(worktree)());
});

it("смена HEAD во время проверки не закрепляет старый ответ Git за новым состоянием", async () => {
  const repo = await sampleRepo();
  let changed = false;
  const key = reader(repo, async (dir, args, input) => {
    const output = await runGit(dir, args, input);
    if (!changed) {
      changed = true;
      await commitNext(repo);
    }
    return output;
  });
  const first = await key();
  expect(await key()).not.toBe(first);
});

it("исчезновение и возврат объекта основной ветки видны без перемещения ссылки", async () => {
  const repo = await sampleRepo();
  const first = gitHead(repo);
  await commitNext(repo);
  execFileSync("git", ["-C", repo, "branch", "main", first]);
  const object = join(repo, ".git", "objects", first.slice(0, 2), first.slice(2));
  const hidden = join(repo, "hidden");
  const key = reader(repo);
  const before = await key();
  await rename(object, hidden);
  expect(await key()).not.toBe(before);
  expect(await key()).toBe(await reader(repo)());
  await rename(hidden, object);
  expect(await key()).toBe(before);
});

it("после симлинка и .. проверяет тот же репозиторий, что и Git", async () => {
  const repo = await sampleRepo();
  const other = await sampleRepo();
  const nested = join(other, "nested");
  await mkdir(nested);
  await symlink(nested, join(repo, "link"), "junction");
  const path = `${repo}/link/..`;
  const key = reader(path);
  const before = await key();
  await commitNext(other);
  expect(await key()).toBe(await reader(path)());
  await commitNext(repo);
  expect(await key()).not.toBe(before);
  expect(await key()).toBe(await reader(path)());
});
