import fs from "fs";
import path from "path";
import vm from "vm";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * The repo's tsconfig.json omits `target`, so tsc / ts-loader emit ES5.
 * Verify that ApiError and TrackNotFoundError keep their prototype chain
 * (instanceof + .toReply()) when transpiled with the exact app tsconfig.
 */
describe("ES5 error subclasses", () => {
  it("preserves instanceof and toReply() under ES5 transpilation", () => {
    const typesPath = path.join(__dirname, "types.ts");
    const source = fs.readFileSync(typesPath, "utf8");
    const transpiled = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES5,
      },
    });

    const mod: { exports: Record<string, any> } = { exports: {} };
    const fn = vm.runInThisContext(
      `(function(exports, require, module) {\n${transpiled.outputText}\n})`
    );
    fn(mod.exports, require, mod);

    const { ApiError, TrackNotFoundError, unavailable, notFound } = mod.exports;

    const apiErr = unavailable("source missing");
    expect(apiErr instanceof Error).toBe(true);
    expect(apiErr instanceof ApiError).toBe(true);
    expect(typeof apiErr.toReply).toBe("function");
    expect(apiErr.toReply()).toEqual({
      statusCode: 503,
      error: "Service Unavailable",
      message: "source missing",
    });

    const nf = notFound("missing");
    expect(nf instanceof ApiError).toBe(true);
    expect(nf.toReply().statusCode).toBe(404);

    const tnf = new TrackNotFoundError("ghost");
    expect(tnf instanceof Error).toBe(true);
    expect(tnf instanceof TrackNotFoundError).toBe(true);
    expect(tnf.code).toBe("TRACK_NOT_FOUND");
  });
});
