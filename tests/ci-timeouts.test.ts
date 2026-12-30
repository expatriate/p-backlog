import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { parse } from "yaml";

it("релиз дождётся самой долгой проверки CI и успеет продолжить сборку", async () => {
  const ci = parse(await readFile(".github/workflows/ci.yml", "utf8"));
  const release = parse(await readFile(".github/workflows/release.yml", "utf8"));
  const verify = release.jobs.verify;
  const wait = verify.env.CI_WAIT_MINUTES;
  const jobs: Record<string, { "timeout-minutes": number }> = ci.jobs;

  for (const [name, job] of Object.entries(jobs)) expect(job["timeout-minutes"], name).toBeLessThan(wait);
  expect(wait).toBeLessThan(verify["timeout-minutes"]);
});
