import js from "@eslint/js";
import { build } from "esbuild";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";
import duplicateCheck from "./.jscpd.json" with { type: "json" };

const TESTS = duplicateCheck.ignore;
const SOURCES = ["src/**/*.ts", "src/**/*.tsx"];
const WEB_ROOT = "src/web";
const WEB = [`${WEB_ROOT}/**/*.ts`, `${WEB_ROOT}/**/*.tsx`];
const CATALOGS = ["src/**/messages.*.ts"];
const CORE_CATALOGS = ["src/core/messages/ru.ts", "src/core/messages/en.ts"];
const catalogImports = (allowed, message) => ({
  "@typescript-eslint/no-restricted-imports": ["error", { patterns: [{ regex: `^(?!${allowed.join("|")})`, allowTypeImports: true, message }] }],
});
const NODE_BUILTINS = { group: ["node:*"], message: "This layer is shared with the web UI; keep Node built-ins out of it." };
const ABOVE_MODEL = { group: ["**/store/**", "**/check/**", "**/stats/**"], message: "Model and journal sit below the store; pass what they need in as arguments." };
const ABOVE_STORE = { group: ["**/stats/**", "**/check/**"], message: "The store sits below stats and check; move the shared piece down to model or store." };
const FULL_MESSAGES = { regex: "(^|/)messages(/(?!store-messages$)[^/]+)?$", message: "The catalogs pull in stats and check types; take StoreMessages from messages/store-messages." };
const HOST_PROCESS = ["env", "stdout", "stderr", "platform", "exit", "exitCode", "cwd"].map((property) => ({
  object: "process",
  property,
  message: "Read host facts in src/cli/main.ts or src/cli/host-env.ts and pass them in.",
}));
const onGlobalObjects = (property) => ["window", "globalThis", "self"].map((object) => ({ object, property }));
const BROWSER_WRAPPERS = [
  { file: "src/web/ui/use-stored-value.ts", globals: ["localStorage"], properties: [{ property: "localStorage" }], message: "Keep browser storage behind useStoredValue in ui/use-stored-value.ts." },
  { file: "src/web/ui/platform.ts", globals: [], properties: [{ property: "platform" }], message: "Ask isApplePlatform in ui/platform.ts." },
  { file: "src/web/ui/use-leave-guard.ts", globals: ["confirm"], properties: onGlobalObjects("confirm"), message: "Ask before leaving through useLeaveGuard in ui/use-leave-guard.ts." },
];
const SCRIPT_FILE = /\.[cm]?[jt]sx?$/;
const TS_SOURCE = /\.tsx?$/;
const loadScriptsOnly = {
  name: "load-scripts-only",
  setup: (bundler) => bundler.onLoad({ filter: /.*/ }, ({ path }) => (SCRIPT_FILE.test(path) ? undefined : { contents: "", loader: "empty" })),
};
const traceSharedWithWeb = async () => {
  try {
    const { metafile } = await build({
      entryPoints: [`${WEB_ROOT}/main.tsx`],
      absWorkingDir: import.meta.dirname,
      bundle: true,
      write: false,
      metafile: true,
      packages: "external",
      plugins: [loadScriptsOnly],
      logLevel: "silent",
    });
    return { files: Object.keys(metafile.inputs).filter((file) => TS_SOURCE.test(file) && !file.startsWith(`${WEB_ROOT}/`)), untracedReason: "" };
  } catch (error) {
    const reason = error.errors?.[0]?.text ?? error.message;
    return { files: ["src/core/**/*.ts"], untracedReason: ` The web import graph could not be traced (${reason}), so every core module is fenced until it can be.` };
  }
};
const SHARED_WITH_WEB = await traceSharedWithWeb();
const globalsOnlyIn = (runtime, other) => Object.keys(globals[runtime]).filter((name) => !(name in globals[other]));
const WEB_STORAGE_BEHIND_NODE_FLAG = ["localStorage", "sessionStorage", "Storage"];
const restrictedGlobals = (names, message) => names.map((name) => ({ name, message }));
const NODE_ONLY_GLOBALS = restrictedGlobals(globalsOnlyIn("node", "browser"), `This module runs in the browser as part of the web UI; Node globals are undefined there.${SHARED_WITH_WEB.untracedReason}`);
const BROWSER_ONLY_GLOBALS = restrictedGlobals([...globalsOnlyIn("browser", "node"), ...WEB_STORAGE_BEHIND_NODE_FLAG], "This module runs in Node; browser globals are undefined there.");
const browserFences = ({ wrappers = [], alsoRunsInNode = false } = {}) => ({
  "no-restricted-globals": ["error", ...NODE_ONLY_GLOBALS, ...(alsoRunsInNode ? BROWSER_ONLY_GLOBALS : []), ...wrappers.flatMap(({ globals, message }) => globals.map((name) => ({ name, message })))],
  "no-restricted-properties": [
    "error",
    ...NODE_ONLY_GLOBALS.flatMap(({ name, message }) => onGlobalObjects(name).map((restricted) => ({ ...restricted, message }))),
    ...wrappers.flatMap(({ properties, message }) => properties.map((restricted) => ({ ...restricted, message }))),
  ],
});
const REPORT_TYPES = { group: ["**/core/stats/types"], message: "Import report types from core/api/contract." };
const RECHARTS = { group: ["recharts"], message: "Draw charts through the wrappers in stats/charts." };
const LIST_PAGE = { group: ["**/list/**"], message: "Only the router mounts the list page; nothing else in the web UI may depend on it. Move the shared piece to ui/ or app/." };
const webImports = (...patterns) => ({ "no-restricted-imports": ["error", { patterns: [REPORT_TYPES, ...patterns] }] });
const REVERSE_IN_PLACE = { selector: "CallExpression[callee.property.name='reverse'][arguments.length=0]", message: "reverse() mutates the array; use toReversed()." };
const constantAt = (path) =>
  [
    `[${path}.type='Literal']`,
    `[${path}.type='Identifier'][${path}.name='undefined']`,
    `[${path}.type='ArrayExpression'][${path}.elements.length=0]`,
    `[${path}.type='UnaryExpression'][${path}.operator='void'][${path}.argument.type='Literal']`,
  ].join(", ");
const EMPTY_BODY = "[body.type='BlockStatement'][body.body.length=0]";
const RETURNS_CONSTANT = `[body.type='BlockStatement'][body.body.length=1][body.body.0.type='ReturnStatement']:matches(${constantAt("body.body.0.argument")}, :not([body.body.0.argument]))`;
const HANDLER_WITHOUT_ERROR = ":matches(ArrowFunctionExpression, FunctionExpression)[params.length=0]";
const CATCH_FALLBACK = `CallExpression[callee.property.name='catch'] > ${HANDLER_WITHOUT_ERROR}:matches(${constantAt("body")}, ${EMPTY_BODY}, ${RETURNS_CONSTANT})`;
const THEN_REJECTION_HANDLER = `CallExpression[callee.property.name='then'] > ${HANDLER_WITHOUT_ERROR}:nth-child(2):matches([body.type!='BlockStatement'], ${EMPTY_BODY}, ${RETURNS_CONSTANT})`;
const CATCH_CLAUSE_FALLBACK = "CatchClause:not([param]) > BlockStatement > ReturnStatement:last-child";
const IGNORES_ERROR = "The handler takes no error, so it cannot tell the failure it expects from the rest";
const swallowedErrors = (advice) => [
  { selector: CATCH_FALLBACK, message: `${IGNORES_ERROR}; ${advice} A zod schema takes its fallback as a value: schema.catch(value).` },
  { selector: THEN_REJECTION_HANDLER, message: `${IGNORES_ERROR}; ${advice}` },
  { selector: CATCH_CLAUSE_FALLBACK, message: `The catch takes no error, so it cannot tell the failure it expects from the rest; ${advice}` },
];
const NODE_SWALLOWED_ERRORS = swallowedErrors("expect a missing file through readTextOrNull, fileExists, statOrNull or another fs-utils helper, and hand other failures to the caller (onError).");
const BROWSER_SWALLOWED_ERRORS = swallowedErrors("handle the failure you expect and let the others surface.");

export default tseslint.config(
  { ignores: [".claude", "dist", "node_modules", "playwright-report", "test-results", "plugins/orca/.orca/**"] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    languageOptions: { globals: globals.node },
    rules: {
      "no-duplicate-imports": ["error", { allowSeparateTypeImports: true }],
      "no-restricted-syntax": ["error", REVERSE_IN_PLACE, ...NODE_SWALLOWED_ERRORS],
    },
  },
  {
    files: [...SOURCES, "tests/**/*.ts", "scripts/**/*.ts", "*.config.{ts,js,mjs}"],
    languageOptions: { parserOptions: { projectService: { allowDefaultProject: ["*.config.js", "*.config.mjs"] } } },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/switch-exhaustiveness-check": "error",
    },
  },
  {
    files: SOURCES,
    ignores: TESTS,
    rules: {
      "@typescript-eslint/require-await": "error",
      "@typescript-eslint/no-unnecessary-condition": "error",
      "@typescript-eslint/no-unnecessary-type-arguments": "error",
    },
  },
  {
    files: SOURCES,
    ignores: ["src/cli/main.ts", "src/cli/host-env.ts", ...TESTS],
    rules: { "no-restricted-properties": ["error", ...HOST_PROCESS] },
  },
  {
    files: SOURCES,
    ignores: [...TESTS, ...CATALOGS],
    rules: { "max-lines-per-function": ["error", { max: 60, skipBlankLines: true, skipComments: true }] },
  },
  {
    files: CATALOGS,
    ignores: TESTS,
    rules: catalogImports([".*/core/i18n/"], "A catalog holds text; take formatting helpers from core/i18n and only types from elsewhere."),
  },
  {
    files: CORE_CATALOGS,
    rules: catalogImports(
      ["\\.\\./i18n/", "zod$", "\\.\\./model/source$", "\\./"],
      "A core catalog holds text; take formatters from core/i18n, zod, model/source or the helpers in core/messages, and only types from elsewhere.",
    ),
  },
  {
    files: ["src/core/**/*.ts"],
    rules: { "no-console": "error" },
  },
  {
    files: ["src/core/stats/**/*.ts"],
    rules: { "no-restricted-imports": ["error", { patterns: [NODE_BUILTINS] }] },
  },
  {
    files: ["src/core/model/**/*.ts", "src/core/journal/**/*.ts"],
    rules: { "no-restricted-imports": ["error", { patterns: [NODE_BUILTINS, ABOVE_MODEL, FULL_MESSAGES] }] },
  },
  {
    files: ["src/core/store/**/*.ts"],
    ignores: TESTS,
    rules: { "no-restricted-imports": ["error", { patterns: [ABOVE_STORE, FULL_MESSAGES] }] },
  },
  {
    files: ["src/core/messages/en.ts"],
    rules: { "no-restricted-imports": ["error", { patterns: [{ regex: "(^|/)ru(\\.ts)?$", message: "Take the catalog type from ./types." }] }] },
  },
  {
    files: ["src/core/stats/**/*.ts", "src/core/i18n/**/*.ts"],
    ignores: TESTS,
    rules: {
      "@typescript-eslint/no-magic-numbers": [
        "error",
        { ignore: [0, 1, -1, 2], ignoreArrayIndexes: true, ignoreDefaultValues: true, ignoreEnums: true, ignoreNumericLiteralTypes: true, ignoreReadonlyClassProperties: true, ignoreTypeIndexes: true },
      ],
    },
  },
  {
    files: WEB,
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs["recommended-latest"].rules,
      ...webImports(RECHARTS),
      "@typescript-eslint/no-unnecessary-condition": "error",
      "no-restricted-syntax": ["error", REVERSE_IN_PLACE, ...BROWSER_SWALLOWED_ERRORS],
    },
    languageOptions: { globals: globals.browser },
  },
  {
    files: ["src/web/stats/charts/**"],
    rules: webImports(),
  },
  {
    files: ["src/web/task/**", "src/web/app/**", "src/web/ui/**", "src/web/api/**", "src/web/layout/**", "src/web/stats/**"],
    ignores: ["src/web/app/App.tsx", "src/web/stats/charts/**"],
    rules: webImports(RECHARTS, LIST_PAGE),
  },
  {
    files: SOURCES,
    ignores: WEB,
    rules: { "no-restricted-globals": ["error", ...BROWSER_ONLY_GLOBALS] },
  },
  {
    files: SHARED_WITH_WEB.files,
    ignores: TESTS,
    rules: browserFences({ alsoRunsInNode: true }),
  },
  {
    files: WEB,
    ignores: TESTS,
    rules: browserFences({ wrappers: BROWSER_WRAPPERS }),
  },
  ...BROWSER_WRAPPERS.map((wrapper) => ({
    files: [wrapper.file],
    rules: browserFences({ wrappers: BROWSER_WRAPPERS.filter((other) => other !== wrapper) }),
  })),
);
