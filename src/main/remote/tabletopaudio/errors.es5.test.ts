import ts from "typescript";
import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

/**
 * The app is built by webpack/ts-loader with the repo tsconfig, which has no
 * `target` (ES5). Vitest/esbuild compiles to ES2022, so error subclasses behave
 * in tests but broke in the real app (`apiError.toReply is not a function`).
 * This test compiles types.ts the way the app build does.
 */
describe("error classes under the app's (ES5) compile target", () => {
  const source = readFileSync(join(__dirname, "types.ts"), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  });
  const mod: any = { exports: {} };
  new Function("exports", "module", outputText)(mod.exports, mod);
  const { ApiError, TrackNotFoundError, notFound, badGateway } = mod.exports;

  it("target really is ES5 here (guard against a vacuous test)", () => {
    expect(outputText).toMatch(/__extends|function ApiError/);
  });

  it("keeps instanceof and methods on ApiError", () => {
    const e = badGateway("boom");
    expect(e).toBeInstanceOf(ApiError);
    expect(e.toReply()).toEqual({
      statusCode: 502,
      error: "Bad Gateway",
      message: "boom",
    });
    expect(notFound("x").statusCode).toBe(404);
  });

  it("keeps instanceof and code on TrackNotFoundError", () => {
    const e = new TrackNotFoundError("nope");
    expect(e).toBeInstanceOf(TrackNotFoundError);
    expect(e.code).toBe("TRACK_NOT_FOUND");
  });
});
