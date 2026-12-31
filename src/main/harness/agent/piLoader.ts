export type PiAiModule = typeof import("@mariozechner/pi-ai");
export type PiAgentCoreModule = typeof import("@mariozechner/pi-agent-core");

/**
 * `@mariozechner/pi-ai` and `@mariozechner/pi-agent-core` are ESM-only
 * packages (`exports["."].import`, no `require` condition).
 *
 * - Under Vitest, Vite's ESM runner handles dynamic `import()` directly (and
 *   rejects `new Function("return import(...)")` inside its VM context).
 * - Under Electron's CommonJS webpack bundle, TypeScript's `"module":"commonjs"`
 *   rewrites literal `import()` into `require()`, so we invoke native Node 22
 *   dynamic `import()` via `Function` at runtime.
 */
async function loadEsm<T>(specifier: string): Promise<T> {
  if (process.env.VITEST) {
    return (await import(/* webpackIgnore: true */ specifier)) as T;
  }
  const nativeImport = new Function("s", "return import(s)") as (
    s: string
  ) => Promise<T>;
  return nativeImport(specifier);
}

let piAiPromise: Promise<PiAiModule> | undefined;
let piAgentCorePromise: Promise<PiAgentCoreModule> | undefined;

export function loadPiAi(): Promise<PiAiModule> {
  return (piAiPromise ??= loadEsm<PiAiModule>("@mariozechner/pi-ai"));
}

export function loadPiAgentCore(): Promise<PiAgentCoreModule> {
  return (piAgentCorePromise ??= loadEsm<PiAgentCoreModule>(
    "@mariozechner/pi-agent-core"
  ));
}
