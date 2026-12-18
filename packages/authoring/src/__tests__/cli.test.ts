import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";

// Prerequisite: `npm run build -w @chaincraft/authoring` (these tests run the built CLI).
const CLI = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
const EXAMPLE = fileURLToPath(new URL("../../../gamedef/examples/high-card.yaml", import.meta.url));

let dir: string;

function cc(args: string[], cwd: string = dir) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

function writeSpec(mutate?: (spec: Record<string, Record<string, unknown>>) => void): void {
  const spec = yaml.load(readFileSync(EXAMPLE, "utf8")) as Record<string, Record<string, unknown>>;
  mutate?.(spec);
  writeFileSync(join(dir, "spec", "high-card.yaml"), yaml.dump(spec));
}

function logLines(): Array<Record<string, unknown>> {
  return readFileSync(join(dir, ".chaincraft", "log.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cc-cli-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("usage", () => {
  it("--version prints the header and exits 0", () => {
    const r = cc(["--version"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^chaincraft \S+ \(runtime \S+\)\n/);
  });

  it("help exits 0", () => {
    const r = cc(["help"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Usage: chaincraft");
  });

  it.each([[[]], [["bogus"]], [["validate", "--bogus"]], [["compile", "--draft"]], [["validate", "extra"]]])(
    "%j exits 2",
    (args) => {
      expect(cc(args as string[]).status).toBe(2);
    },
  );

  it("outside a project, validate exits 1 with guidance", () => {
    const r = cc(["validate"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("Not a ChainCraft project");
  });

  it("logs usage errors when run inside a project", () => {
    expect(cc(["init"]).status).toBe(0);
    expect(cc(["bogus"]).status).toBe(2);
    const last = logLines().at(-1)!;
    expect(last).toMatchObject({ command: "bogus", exitCode: 2 });
  });
});

describe("init", () => {
  it("creates the project; a second init exits 1 with init-conflict", () => {
    expect(cc(["init"]).status).toBe(0);
    const r = cc(["init", "--json"]);
    expect(r.status).toBe(1);
    const out = JSON.parse(r.stdout);
    expect(out.ok).toBe(false);
    expect(out.diagnostics[0].code).toBe("init-conflict");
  });

  it("does not create .chaincraft/ when init fails in a non-project directory", () => {
    mkdirSync(join(dir, "spec"));
    expect(cc(["init"]).status).toBe(1);
    expect(() => readFileSync(join(dir, ".chaincraft", "log.jsonl"))).toThrow();
  });
});

describe("docs", () => {
  it.each([[[]], [["schema"]], [["schema", "flow"]], [["expressions"]], [["example"]], [["example", "flow"]]])(
    "docs %j exits 0 with output, outside a project",
    (args) => {
      const r = cc(["docs", ...(args as string[])]);
      expect(r.status).toBe(0);
      expect(r.stdout).toMatch(/^chaincraft \S+ \(runtime \S+\)\n\n\S/);
      expect(r.stdout.length).toBeGreaterThan(200);
      expect(() => readFileSync(join(dir, ".chaincraft", "log.jsonl"))).toThrow();
    },
  );

  it("an unknown topic exits 1 and lists known ids", () => {
    const r = cc(["docs", "bogus"]);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("unknown-topic");
    expect(r.stdout).toContain("known ids: ");
    expect(r.stdout).toContain("schema");
  });

  it("lists every known id for an unknown schema query, without truncation", () => {
    const r = cc(["docs", "schema", "nope", "--json"]);
    const ids: string[] = JSON.parse(r.stdout).diagnostics[0].knownIds;
    expect(ids.length).toBeGreaterThan(30);
    const text = cc(["docs", "schema", "nope"]).stdout;
    expect(text).not.toContain("more)");
    expect(text).toContain(ids.at(-1)!);
  });

  it("rejects a third argument", () => {
    expect(cc(["docs", "schema", "flow", "extra"]).status).toBe(2);
  });

  it("a no-argument topic given an argument is unknown-topic without topic ids", () => {
    const r = cc(["docs", "expressions", "x", "--json"]);
    expect(r.status).toBe(1);
    const [diagnostic] = JSON.parse(r.stdout).diagnostics;
    expect(diagnostic.code).toBe("unknown-topic");
    expect(diagnostic.message).toContain("takes no argument");
    expect(diagnostic.knownIds).toBeUndefined();
    expect(cc(["docs", "expressions", "x"]).stdout).not.toContain("known ids");
  });

  it("inside a project, appends a log line with the args", () => {
    expect(cc(["init"]).status).toBe(0);
    expect(cc(["docs", "schema", "flow"]).status).toBe(0);
    expect(cc(["docs", "bogus"]).status).toBe(1);
    const lines = logLines();
    expect(lines.at(-2)).toMatchObject({ command: "docs", args: ["docs", "schema", "flow"], exitCode: 0 });
    expect(lines.at(-1)).toMatchObject({ command: "docs", args: ["docs", "bogus"], exitCode: 1 });
  });

  it("--json has the documented shape", () => {
    const ok = JSON.parse(cc(["docs", "expressions", "--json"]).stdout);
    expect(ok).toMatchObject({ command: "docs", ok: true, diagnostics: [] });
    expect(ok.text).toContain("Condition expressions");
    expect(ok.versions.authoring).toEqual(expect.any(String));
    const bad = JSON.parse(cc(["docs", "bogus", "--json"]).stdout);
    expect(bad).toMatchObject({ command: "docs", ok: false });
    expect(bad.diagnostics[0].code).toBe("unknown-topic");
  });
});

describe("validate / compile", () => {
  beforeEach(() => {
    cc(["init"]);
  });

  it("points at the schema page after a schema error", () => {
    writeSpec((spec) => {
      (spec.flow as Record<string, unknown>).bogusKey = 1;
    });
    const r = cc(["validate"]);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("schema");
    expect(r.stdout).toMatch(/\n\nsee `chaincraft docs schema flow`$/m);
  });

  it("points at the bare schema index for an unknown module", () => {
    writeFileSync(join(dir, "spec", "typo.yaml"), "fow: {}\n");
    const r = cc(["validate"]);
    expect(r.stdout).toContain("unknown-module");
    expect(r.stdout).toMatch(/\n\nsee `chaincraft docs schema`$/m);
  });

  it.each([["schema flow"], ["schema"]])("the pointer `docs %s` exits 0", (args) => {
    expect(cc(["docs", ...args.split(" ")]).status).toBe(0);
  });

  it("prints no schema pointer for other errors", () => {
    expect(cc(["validate"]).stdout).not.toContain("see `chaincraft docs");
  });

  it("empty spec/ exits 1 with no-spec-files", () => {
    const r = cc(["validate"]);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("no-spec-files");
    expect(r.stdout).toMatch(/1 error, 0 todos/);
  });

  it("valid spec exits 0 and compile prints a summary", () => {
    writeSpec();
    expect(cc(["validate"]).status).toBe(0);
    const r = cc(["compile"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/OK \(\d+ actions, \d+ effects, \d+ flow nodes\)/);
  });

  it("unresolved ref: strict exits 1 with known ids, --draft exits 0 with a todo", () => {
    writeSpec((spec) => {
      (spec.actions.actions as Array<{ steps: unknown[] }>)[0].steps.push({ effectRef: "dela" });
    });
    const strict = cc(["validate"]);
    expect(strict.status).toBe(1);
    expect(strict.stdout).toContain("unresolved-ref");
    expect(strict.stdout).toContain("known ids:");

    const draft = cc(["validate", "--draft"]);
    expect(draft.status).toBe(0);
    expect(draft.stdout).toContain("todo unresolved-ref");
    expect(draft.stdout).toMatch(/0 errors, 1 todo/);
  });

  it("--json has the documented shape", () => {
    writeSpec();
    const r = cc(["compile", "--json"]);
    const out = JSON.parse(r.stdout);
    expect(out).toMatchObject({ command: "compile", ok: true, diagnostics: [] });
    expect(out.versions).toEqual(
      expect.objectContaining({ authoring: expect.any(String), gamedef: expect.any(String), compiler: expect.any(String), runtime: expect.any(String) }),
    );
    expect(out.summary.actions).toBeGreaterThan(0);
  });

  it("dead content is a warning: exit 0, footer counts it, --json and trace carry it", () => {
    writeSpec((spec) => {
      const effects = spec.effects.effects as Array<Record<string, unknown>>;
      effects.push({ ...effects[0], id: "orphanFx" });
    });
    const text = cc(["validate"]);
    expect(text.status).toBe(0);
    expect(text.stdout).toContain("warning unused-effect");
    expect(text.stdout).toMatch(/\nOK, 1 warning$/m);

    const json = JSON.parse(cc(["validate", "--json"]).stdout);
    expect(json.ok).toBe(true);
    expect(json.diagnostics).toEqual([expect.objectContaining({ severity: "warning", code: "unused-effect" })]);
    expect(logLines().at(-1)).toMatchObject({ exitCode: 0, counts: { errors: 0, warnings: 1, todos: 0 } });
  });

  it("finds the project root from a nested directory", () => {
    writeSpec();
    expect(cc(["validate"], join(dir, "spec")).status).toBe(0);
  });

  it("warns on stderr when the manifest pins a different engine version", () => {
    writeSpec();
    writeFileSync(join(dir, "chaincraft.yaml"), "id: x\nengine:\n  authoring: 9.9.9\n  runtime: 9.9.9\n");
    const r = cc(["validate"]);
    expect(r.status).toBe(0);
    expect(r.stderr).toContain("pins authoring 9.9.9");
  });

  it("reports an invalid manifest as a diagnostic", () => {
    writeFileSync(join(dir, "chaincraft.yaml"), "id: x\n");
    const r = cc(["validate", "--json"]);
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout).diagnostics[0]).toMatchObject({ code: "invalid-manifest", file: "chaincraft.yaml" });
  });

  it("an unsupported form fails validate, validate --draft and compile with code unsupported", () => {
    writeSpec((spec) => {
      const turn = (spec.flow.root as { children: Array<{ children: Array<Record<string, unknown>> }> }).children[0]
        .children[0];
      turn.turnOrder = {
        kind: "seat",
        direction: "clockwise",
        startingPlayer: { stateRef: "game.property.roundWinner", offset: 1 },
      };
    });
    for (const args of [["validate"], ["validate", "--draft"], ["compile"]]) {
      const r = cc([...args, "--json"]);
      expect(r.status).toBe(1);
      expect(JSON.parse(r.stdout).diagnostics).toEqual([
        expect.objectContaining({
          code: "unsupported",
          file: "spec/high-card.yaml",
          path: "flow.root.children[0].children[0].turnOrder.startingPlayer",
        }),
      ]);
    }
  });

  it("appends one log line per call", () => {
    writeSpec();
    cc(["validate"]);
    cc(["validate", "--draft"]);
    cc(["compile"]);
    const lines = logLines();
    expect(lines.map((l) => l.command)).toEqual(["init", "validate", "validate", "compile"]);
    expect(lines[2].args).toEqual(["validate", "--draft"]);
    expect(lines[3]).toMatchObject({ exitCode: 0, counts: { errors: 0, todos: 0 } });
    expect(typeof lines[3].durationMs).toBe("number");
  });
});

describe("export", () => {
  beforeEach(() => {
    cc(["init"]);
  });

  it("merges every spec file into one document with the manifest's id and engine", () => {
    const spec = yaml.load(readFileSync(EXAMPLE, "utf8")) as Record<string, unknown>;
    const [first, ...rest] = Object.keys(spec);
    writeFileSync(join(dir, "spec", "a.yaml"), yaml.dump({ [first!]: spec[first!] }));
    writeFileSync(join(dir, "spec", "b.yaml"), yaml.dump(Object.fromEntries(rest.map((k) => [k, spec[k]]))));
    const r = cc(["export"]);
    expect(r.status).toBe(0);
    const doc = yaml.load(r.stdout) as { chaincraft: Record<string, unknown>; spec: unknown };
    const manifest = yaml.load(readFileSync(join(dir, "chaincraft.yaml"), "utf8")) as Record<string, unknown>;
    expect(doc.chaincraft).toEqual({ format: 1, id: manifest.id, engine: manifest.engine });
    expect(doc.spec).toEqual(spec);
  });

  it("-o writes the file and keeps stdout empty", () => {
    writeSpec();
    const r = cc(["export", "-o", "game.yaml"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
    const doc = yaml.load(readFileSync(join(dir, "game.yaml"), "utf8")) as { spec: Record<string, unknown> };
    expect(Object.keys(doc.spec)).toContain("flow");
  });

  it("exits 1 with the loader's diagnostics", () => {
    writeFileSync(join(dir, "spec", "typo.yaml"), "fow: {}\n");
    const r = cc(["export"]);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("unknown-module");
  });

  it("reports a file it can't write instead of crashing", () => {
    writeSpec();
    const r = cc(["export", "-o", "missing-dir/game.yaml"]);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("export-failed");
    expect(r.stderr).not.toMatch(/at .*\.js:\d+/);
  });

  it("refuses to write inside spec/, even from there", () => {
    writeSpec();
    const r = cc(["export", "-o", "game.yaml"], join(dir, "spec"));
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("export-failed");
    expect(cc(["validate"]).status).toBe(0);
  });

  it("--json with -o reports the file", () => {
    writeSpec();
    const r = cc(["export", "-o", "game.yaml", "--json"]);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ command: "export", ok: true, output: "game.yaml" });
  });

  it("prints the engine-pin warning", () => {
    writeSpec();
    const manifest = join(dir, "chaincraft.yaml");
    writeFileSync(manifest, readFileSync(manifest, "utf8").replace(/runtime: .*/, "runtime: 9.9.9"));
    const r = cc(["export"]);
    expect(r.status).toBe(0);
    expect(r.stderr).toContain("pins runtime 9.9.9");
  });

  it("rejects -o on other commands", () => {
    expect(cc(["validate", "-o", "x.yaml"]).status).toBe(2);
  });
});

describe("playtest", () => {
  beforeEach(() => {
    cc(["init"]);
    writeSpec();
  });

  it.each([
    [["--games", "101"], "--games must be <= 100"],
    [["--games", "0"], "--games must be an integer >= 1"],
    [["--games", "x"], "--games must be an integer"],
    [["--max-decisions", "10001"], "--max-decisions must be <= 10000"],
    [["--seed=-1"], "--seed must be an integer"],
    [["--players", "2,x"], "--players must be an integer"],
    [["--players", "3"], "outside the spec's range 2-2"],
    [["--replay", "bogus"], "malformed repro token"],
    [["--replay", "p2-s1-g0-m10001"], "decision limit over the cap of 10000"],
    [["--replay", "p3-s1-g0"], "outside the spec's range 2-2"],
    [["--replay", "p2-s1-g0", "--games", "3"], "--games can't be combined with --replay"],
    [["--replay", "p2-s1-g0", "--seed", "3"], "--seed can't be combined with --replay"],
    [["--as", "p1"], "--as needs --replay"],
    [["--replay", "p2-s1-g0", "--as", "p3"], "--as p3 isn't in that game (players: p1, p2)"],
    [["--draft"], "--draft is only valid for validate"],
  ])("%j exits 2 naming the problem", (args, message) => {
    const r = cc(["playtest", ...args]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain(message);
    expect(logLines().at(-1)).toMatchObject({ command: "playtest", exitCode: 2 });
  });

  it("rejects playtest flags on other commands", () => {
    const r = cc(["validate", "--games", "3"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("--games is only valid for playtest");
  });

  it("accepts the caps", () => {
    expect(cc(["playtest", "--games", "1", "--max-decisions", "10000"]).status).toBe(0);
  });

  it("plays the default games and exits 0 with a summary", () => {
    const r = cc(["playtest"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("seed 1");
    expect(r.stdout).toMatch(/2 players: 20 games \(20 completed, 0 crashed, 0 hit the decision limit\)/);
    expect(r.stdout).toMatch(/\n\nOK/);
  });

  it("--json has { ok, diagnostics, summary } and is deterministic", () => {
    const args = ["playtest", "--games", "5", "--seed", "7", "--json"];
    const first = cc(args);
    const out = JSON.parse(first.stdout);
    expect(out).toMatchObject({ command: "playtest", ok: true, diagnostics: [] });
    expect(out.summary.seed).toBe(7);
    expect(out.summary.playerCounts).toEqual([expect.objectContaining({ playerCount: 2, games: 5 })]);
    expect(out.replay).toBeUndefined();
    expect(cc(args).stdout).toBe(first.stdout);
  });

  it("a compile error is printed with exit 1 and no summary", () => {
    writeSpec((spec) => {
      (spec.flow as Record<string, unknown>).bogusKey = 1;
    });
    const r = cc(["playtest", "--json"]);
    expect(r.status).toBe(1);
    const out = JSON.parse(r.stdout);
    expect(out.ok).toBe(false);
    expect(out.summary).toBeUndefined();
    expect(out.diagnostics[0]).toMatchObject({ severity: "error", code: "schema" });
  });

  it("a playtest error exits 1 with its repro, and --replay reproduces it", () => {
    writeSpec((spec) => {
      delete (spec as Record<string, unknown>).catalog;
    });
    const run = JSON.parse(cc(["playtest", "--games", "3", "--json"]).stdout);
    expect(run.ok).toBe(false);
    const finding = run.diagnostics.find((d: { repro?: string }) => d.repro !== undefined);
    expect(finding).toMatchObject({ severity: "error" });

    const replay = cc(["playtest", "--replay", finding.repro, "--json"]);
    expect(replay.status).toBe(1);
    const out = JSON.parse(replay.stdout);
    expect(out.replay.repro).toBe(finding.repro);
    expect(out.replay.transcript.length).toBeGreaterThan(0);
    expect(out.diagnostics.map((d: { code: string }) => d.code)).toContain(finding.code);
  });

  it("a non-default --max-decisions is carried in the repro, and the token's limit wins on replay", () => {
    writeSpec((spec) => {
      delete (spec as Record<string, unknown>).catalog;
    });
    const run = JSON.parse(cc(["playtest", "--games", "1", "--max-decisions", "3000", "--json"]).stdout);
    const finding = run.diagnostics.find((d: { repro?: string }) => d.repro !== undefined);
    expect(finding.repro).toBe("p2-s1-g0-m3000");

    const replay = JSON.parse(cc(["playtest", "--replay", finding.repro, "--max-decisions", "5", "--json"]).stdout);
    expect(replay.replay.repro).toBe("p2-s1-g0-m3000");
  });

  it("--replay of a clean game prints the transcript before the summary and exits 0", () => {
    const r = cc(["playtest", "--replay", "p2-s1-g0"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("replay p2-s1-g0");
    expect(r.stdout.indexOf("replay p2-s1-g0")).toBeLessThan(r.stdout.indexOf("seed 1"));
    expect(r.stdout).toContain("game complete");
  });

  it("--replay --as shows the game as that player saw it", () => {
    const r = cc(["playtest", "--replay", "p2-s1-g0", "--as", "p1"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("as p1 saw it");
    expect(r.stdout).toContain("p2 card: (hidden)");
    expect(r.stdout).toContain("p2.hand +3 (3 hidden)");
    expect(r.stdout).not.toContain("p1 card: (hidden)");
  });

  it("logs the summary and distinct codes to the trace", () => {
    cc(["playtest", "--games", "2"]);
    const last = logLines().at(-1)!;
    expect(last).toMatchObject({ command: "playtest", exitCode: 0, counts: { errors: 0 }, codes: [] });
    expect(last.summary).toMatchObject({ seed: 1, playerCounts: [expect.objectContaining({ games: 2 })] });
  });
});
