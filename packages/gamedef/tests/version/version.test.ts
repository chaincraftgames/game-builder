import { readFileSync } from "node:fs";
import { GAMEDEF_VERSION } from "#gamedef/version.js";

test("GAMEDEF_VERSION equals the package.json version", () => {
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };
  expect(GAMEDEF_VERSION).toBe(pkg.version);
});
