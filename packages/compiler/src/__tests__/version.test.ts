import { readFileSync } from "node:fs";
import { COMPILER_VERSION } from "#compiler/version.js";

test("COMPILER_VERSION equals the package.json version", () => {
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };
  expect(COMPILER_VERSION).toBe(pkg.version);
});
