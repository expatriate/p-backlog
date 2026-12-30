export const TEST_DIRECTORIES: readonly string[] = ["test", "tests", "__tests__", "e2e", "spec"];
const TEST_FILE_NAMES = [
  { glob: "*.test.*", pattern: /\.test\./ },
  { glob: "*.spec.*", pattern: /\.spec\./ },
  { glob: "*_test.*", pattern: /_test\./ },
  { glob: "test_*.py", pattern: /^test_.+\.py$/ },
];
export const TEST_FILE_GLOBS: readonly string[] = TEST_FILE_NAMES.map(({ glob }) => glob);

export function isTestPath(path: string): boolean {
  const segments = path.split("/");
  const fileName = segments.at(-1) ?? "";
  return segments.slice(0, -1).some((segment) => TEST_DIRECTORIES.includes(segment)) || TEST_FILE_NAMES.some(({ pattern }) => pattern.test(fileName));
}
