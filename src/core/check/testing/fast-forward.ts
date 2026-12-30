import { gitCheckout, gitCommitAll, gitMergeFastForward, writeFiles } from "../../store/testing/temp-dirs";

export async function fastForwardAfterMark(repo: string, { path, before, after, markedOnOtherBranch }: { path: string; before: string; after: string; markedOnOtherBranch?: "other-branch" | undefined }) {
  await writeFiles(repo, { [path]: before });
  gitCommitAll(repo, "Начало", "2026-09-09T10:00:00+03:00");
  gitCheckout(repo, "feat", { create: true, at: "2026-09-09T11:00:00+03:00" });
  await writeFiles(repo, { [path]: after });
  gitCommitAll(repo, "Правка строки задачи на ветке", "2026-09-10T10:00:00+03:00");
  gitCheckout(repo, "master", { at: "2026-09-10T11:00:00+03:00" });
  if (markedOnOtherBranch !== undefined) {
    gitCheckout(repo, "unrelated", { create: true, at: "2026-09-10T12:00:00+03:00" });
    await writeFiles(repo, { "src/other.ts": "export const other = true;\n" });
    gitCommitAll(repo, "Независимая ветка", "2026-09-10T13:00:00+03:00");
    gitCheckout(repo, "master", { at: "2026-09-12T09:00:00+03:00" });
  }
  gitMergeFastForward(repo, "feat", "2026-09-12T10:00:00+03:00");
}
