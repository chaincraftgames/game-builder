#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { COMMANDS, USAGE, type Command } from "#authoring/commands.js";
import {
  AuthoringCode,
  countDiagnostics,
  formatDiagnostic,
  schemaPointer,
  sortDiagnostics,
  type Diagnostic,
} from "#authoring/diagnostics.js";
import { moduleKeys } from "#authoring/docs/registry.js";
import {
  findProjectRoot,
  ManifestError,
  MANIFEST_FILE,
  readManifest,
  SPEC_DIR,
  type Manifest,
} from "#authoring/project.js";
import { compile, type CompileSummary } from "#authoring/tools/compile.js";
import { docs } from "#authoring/tools/docs.js";
import { exportProject, type ExportResult } from "#authoring/tools/export.js";
import { init, InitConflictError } from "#authoring/tools/init.js";
import {
  MAX_DECISIONS_LIMIT,
  MAX_GAMES,
  playtest,
  PlaytestUsageError,
  type PlaytestOptions,
} from "#authoring/tools/playtest.js";
import type { PlaytestSummary } from "#authoring/tools/playtest/report.js";
import { formatReplay, formatSummary } from "#authoring/tools/playtest/text.js";
import { validate } from "#authoring/tools/validate.js";
import { appendTrace } from "#authoring/trace.js";
import { getVersions, type Versions } from "#authoring/versions.js";

/** Result of one command, shared by the text, JSON and trace outputs. */
interface Outcome {
  /** Drives the exit code: true -> 0, false -> 1. */
  ok: boolean;
  diagnostics: Diagnostic[];
  /** Compile only, on success. */
  summary?: CompileSummary;
  /** Playtest only, once the spec compiled. */
  playtest?: {
    summary: PlaytestSummary;
    replay?: { repro: string; transcript: string[] };
  };
  /** Init only, on success; project-relative targets. */
  created?: string[];
  /** Docs only, on success. */
  text?: string;
}

/** Parses `argv` strictly; throws on unknown flags. */
function parse(argv: string[]) {
  return parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      json: { type: "boolean" },
      draft: { type: "boolean" },
      version: { type: "boolean" },
      games: { type: "string" },
      seed: { type: "string" },
      players: { type: "string" },
      "max-decisions": { type: "string" },
      replay: { type: "string" },
      as: { type: "string" },
      output: { type: "string", short: "o" },
    },
  });
}

/** Thrown for a flag value or combination the CLI rejects; reported as exit code 2. */
class UsageError extends Error {}

/** Parses a base-10 integer flag value within `[min, max]`. */
function intFlag(
  name: string,
  raw: string,
  min: number,
  max = Infinity,
): number {
  const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(value) || value < min)
    throw new UsageError(
      `--${name} must be an integer >= ${min}, got "${raw}"`,
    );
  if (value > max)
    throw new UsageError(`--${name} must be <= ${max}, got ${value}`);
  return value;
}

/** Converts the playtest flags into tool options, rejecting values over the caps and invalid combinations. */
function playtestOptions(
  values: ReturnType<typeof parse>["values"],
): PlaytestOptions {
  const options: PlaytestOptions = {};
  if (values.replay !== undefined) {
    for (const name of ["games", "seed", "players"] as const) {
      if (values[name] !== undefined)
        throw new UsageError(
          `--${name} can't be combined with --replay (the token carries the seed and player count)`,
        );
    }
    options.replay = values.replay;
  }
  if (values.as !== undefined) options.as = values.as;
  if (values.games !== undefined)
    options.games = intFlag("games", values.games, 1, MAX_GAMES);
  if (values.seed !== undefined) options.seed = intFlag("seed", values.seed, 0);
  if (values.players !== undefined)
    options.playerCounts = [
      ...new Set(
        values.players
          .split(",")
          .map((part) => intFlag("players", part.trim(), 1)),
      ),
    ];
  if (values["max-decisions"] !== undefined)
    options.maxDecisions = intFlag(
      "max-decisions",
      values["max-decisions"],
      1,
      MAX_DECISIONS_LIMIT,
    );
  return options;
}

/** First line of every text output, also printed by `--version`. */
function headerLine(versions: Versions): string {
  return `chaincraft ${versions.authoring} (runtime ${versions.runtime})`;
}

/** One-line warning when the manifest's engine pins differ from the installed versions; otherwise `undefined`. */
function pinWarning(
  manifest: Manifest,
  versions: Versions,
): string | undefined {
  /** Human-readable description of each pin that differs. */
  const drift: string[] = [];
  if (manifest.engine.authoring !== versions.authoring) {
    drift.push(
      `authoring ${manifest.engine.authoring} (installed ${versions.authoring})`,
    );
  }
  if (manifest.engine.runtime !== versions.runtime) {
    drift.push(
      `runtime ${manifest.engine.runtime} (installed ${versions.runtime})`,
    );
  }
  return drift.length > 0
    ? `warning: ${MANIFEST_FILE} pins ${drift.join(", ")}`
    : undefined;
}

/** Renders the default text output: header, created files, diagnostics (errors first) and a footer. */
function formatText(outcome: Outcome, versions: Versions): string {
  /** Blank-line separated sections of the output. */
  const blocks = [headerLine(versions)];
  if (outcome.created)
    blocks.push(outcome.created.map((p) => `  created ${p}`).join("\n"));
  if (outcome.playtest?.replay)
    blocks.push(formatReplay(outcome.playtest.replay));
  blocks.push(...sortDiagnostics(outcome.diagnostics).map(formatDiagnostic));
  if (outcome.playtest) blocks.push(formatSummary(outcome.playtest.summary));

  const { errors, warnings, todos } = countDiagnostics(outcome.diagnostics);
  /** Formats a count with a naive English plural, e.g. "1 error", "2 errors". */
  const plural = (n: number, word: string) =>
    `${n} ${word}${n === 1 ? "" : "s"}`;
  if (errors === 0 && todos === 0) {
    const s = outcome.summary;
    const ok = s
      ? `OK (${s.actions} actions, ${s.effectDefs} effects, ${s.flowNodes} flow nodes)`
      : "OK";
    blocks.push(warnings > 0 ? `${ok}, ${plural(warnings, "warning")}` : ok);
  } else {
    const counts = [
      plural(errors, "error"),
      ...(warnings > 0 ? [plural(warnings, "warning")] : []),
      plural(todos, "todo"),
    ];
    blocks.push(counts.join(", "));
    const pointer = schemaPointer(outcome.diagnostics, moduleKeys());
    if (pointer) blocks.push(pointer);
  }
  return blocks.join("\n\n");
}

/** Renders `docs` output: the header, then the page or the diagnostics with every known id and no footer. */
function formatDocs(outcome: Outcome, versions: Versions): string {
  const body =
    outcome.text?.trimEnd() ??
    outcome.diagnostics.map((d) => formatDiagnostic(d, Infinity)).join("\n\n");
  return `${headerLine(versions)}\n\n${body}`;
}

/**
 * Runs `init` in `cwd`, turning a conflict into a diagnostic.
 *
 * @param root - Project root found from `cwd`, if any.
 * @returns The outcome and the directory to write the trace to, if any.
 */
function runInit(
  cwd: string,
  root: string | undefined,
): { outcome: Outcome; traceRoot?: string } {
  try {
    return {
      outcome: { ok: true, diagnostics: [], created: init(cwd).created },
      traceRoot: cwd,
    };
  } catch (err) {
    if (!(err instanceof InitConflictError)) throw err;
    const diagnostic: Diagnostic = {
      severity: "error",
      code: err.code,
      message: err.message,
    };
    // Logging into a directory that is not yet a project would create .chaincraft/ and block a retry.
    return {
      outcome: { ok: false, diagnostics: [diagnostic] },
      traceRoot: root === cwd ? cwd : undefined,
    };
  }
}

/** Reads the manifest; on failure returns the outcome that reports it. */
function checkManifest(
  root: string,
  versions: Versions,
): { warning?: string; failure?: Outcome } {
  let manifest: Manifest;
  try {
    manifest = readManifest(root);
  } catch (err) {
    if (!(err instanceof ManifestError)) throw err;
    const diagnostic: Diagnostic = {
      severity: "error",
      code: AuthoringCode.InvalidManifest,
      message: err.message,
      file: MANIFEST_FILE,
    };
    return { failure: { ok: false, diagnostics: [diagnostic] } };
  }
  return { warning: pinWarning(manifest, versions) };
}

/**
 * Runs `validate` or `compile` in the project at `root`; an invalid manifest becomes a diagnostic.
 *
 * @param draft - Only meaningful for `validate`.
 * @returns The outcome and an optional engine-pin warning for stderr.
 */
function runProjectCommand(
  command: "validate" | "compile",
  root: string,
  draft: boolean,
  versions: Versions,
): { outcome: Outcome; warning?: string } {
  const { warning, failure } = checkManifest(root, versions);
  if (failure) return { outcome: failure };
  if (command === "validate") {
    const { ok, diagnostics } = validate(root, { draft });
    return { outcome: { ok, diagnostics }, warning };
  }
  const { ok, diagnostics, summary } = compile(root);
  return {
    outcome: { ok, diagnostics, ...(summary ? { summary } : {}) },
    warning,
  };
}

/**
 * Runs `playtest` in the project at `root`; an invalid manifest becomes a diagnostic.
 *
 * @throws {PlaytestUsageError} For a replay token or player count the project can't honor.
 */
async function runPlaytest(
  root: string,
  options: PlaytestOptions,
  versions: Versions,
): Promise<{ outcome: Outcome; warning?: string }> {
  const { warning, failure } = checkManifest(root, versions);
  if (failure) return { outcome: failure };
  const { ok, diagnostics, summary, replay } = await playtest(root, options);
  return {
    outcome: {
      ok,
      diagnostics,
      ...(summary
        ? { playtest: { summary, ...(replay ? { replay } : {}) } }
        : {}),
    },
    warning,
  };
}

/**
 * Runs one CLI invocation: parses `argv`, executes the command, prints, and appends a trace entry.
 *
 * @param argv - Arguments after the executable, e.g. `["validate", "--draft"]`.
 * @param cwd - Working directory.
 * @returns Exit code: 0 ok, 1 errors, 2 usage error.
 */
async function main(argv: string[], cwd: string): Promise<number> {
  /** Epoch ms, for `durationMs` in the trace. */
  const started = Date.now();
  const versions = getVersions();
  /** Nearest enclosing project, if any. */
  const root = findProjectRoot(cwd);

  /** Appends a trace entry to `traceRoot`; no-op when there is no project. */
  const trace = (
    traceRoot: string | undefined,
    command: string,
    exitCode: number,
    diagnostics: Diagnostic[],
    summary?: PlaytestSummary,
  ) => {
    if (!traceRoot) return;
    appendTrace(traceRoot, {
      ts: new Date().toISOString(),
      command,
      args: argv,
      versions,
      durationMs: Date.now() - started,
      exitCode,
      counts: countDiagnostics(diagnostics),
      codes: [...new Set(diagnostics.map((d) => d.code))],
      ...(summary ? { summary } : {}),
      diagnostics,
    });
  };

  /** Prints `message` plus usage to stderr, traces it, and returns exit code 2. */
  const usageError = (message: string, command: string): number => {
    console.error(`chaincraft: ${message}\n\n${USAGE}`);
    trace(root, command, 2, []);
    return 2;
  };

  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(argv);
  } catch (err) {
    return usageError((err as Error).message, argv[0] ?? "");
  }
  /** `values` holds the flags, `positionals` the command and any extra arguments. */
  const { values, positionals } = parsed;

  if (values.version) {
    console.log(headerLine(versions));
    return 0;
  }
  const [name, ...extra] = positionals;
  if (name === undefined) return usageError("no command given", "");
  if (!(COMMANDS as readonly string[]).includes(name))
    return usageError(`unknown command "${name}"`, name);
  const command = name as Command;
  if (command === "docs") {
    if (extra.length > 2)
      return usageError(`unexpected argument "${extra[2]}"`, command);
  } else if (extra.length > 0) {
    return usageError(`unexpected argument "${extra[0]}"`, command);
  }
  if (values.draft && command !== "validate")
    return usageError("--draft is only valid for validate", command);
  if (command !== "playtest") {
    for (const flag of [
      "games",
      "seed",
      "players",
      "max-decisions",
      "replay",
      "as",
    ] as const) {
      if (values[flag] !== undefined)
        return usageError(`--${flag} is only valid for playtest`, command);
    }
  }
  if (values.output !== undefined && command !== "export")
    return usageError("--output is only valid for export", command);
  if (command === "help") {
    console.log(USAGE);
    return 0;
  }

  let outcome: Outcome;
  /** Printed to stderr so it never pollutes `--json` on stdout. */
  let warning: string | undefined;
  /** Where to write the trace; differs from `root` for `init`. */
  let traceRoot: string | undefined = root;
  if (command === "init") {
    ({ outcome, traceRoot } = runInit(cwd, root));
  } else if (command === "docs") {
    const { ok, text, diagnostics } = docs(extra[0], extra[1]);
    outcome = { ok, diagnostics, ...(text === undefined ? {} : { text }) };
  } else if (root === undefined) {
    console.error(
      "Not a ChainCraft project (no chaincraft.yaml found). Run chaincraft init.",
    );
    return 1;
  } else if (command === "export") {
    const checked = checkManifest(root, versions);
    warning = checked.warning;
    const result: ExportResult = checked.failure ?? exportProject(root);
    const out = values.output;
    /** Why the file couldn't be written, if it couldn't. */
    let problem: string | undefined;
    if (result.ok && out !== undefined) {
      const target = resolve(cwd, out);
      const specDir = resolve(root, SPEC_DIR);
      if (target === specDir || target.startsWith(specDir + sep)) {
        problem = `-o must not point inside ${SPEC_DIR}/: the export would be read back as a spec file`;
      } else {
        try {
          writeFileSync(target, result.yaml!);
        } catch (err) {
          problem = `could not write ${out}: ${(err as Error).message}`;
        }
      }
    }
    if (result.ok && !problem) {
      if (warning) console.error(warning);
      if (values.json) {
        const body = out !== undefined ? { output: out } : { document: result.document };
        console.log(JSON.stringify({ command, ok: true, diagnostics: result.diagnostics, ...body, versions }, null, 2));
      } else if (out !== undefined) {
        console.error(`wrote ${out}`);
      } else {
        process.stdout.write(result.yaml!);
      }
      trace(root, command, 0, result.diagnostics);
      return 0;
    }
    const failed: Diagnostic[] = problem ? [{ severity: "error", code: AuthoringCode.ExportFailed, message: problem }] : [];
    outcome = { ok: false, diagnostics: [...result.diagnostics, ...failed] };
  } else if (command === "playtest") {
    try {
      ({ outcome, warning } = await runPlaytest(
        root,
        playtestOptions(values),
        versions,
      ));
    } catch (err) {
      if (err instanceof UsageError || err instanceof PlaytestUsageError)
        return usageError(err.message, command);
      throw err;
    }
  } else {
    ({ outcome, warning } = runProjectCommand(
      command,
      root,
      values.draft ?? false,
      versions,
    ));
  }

  if (warning) console.error(warning);
  if (values.json) {
    const { playtest: run, ...rest } = outcome;
    const payload = run
      ? {
          command,
          ...rest,
          summary: run.summary,
          ...(run.replay ? { replay: run.replay } : {}),
        }
      : { command, ...rest };
    console.log(JSON.stringify({ ...payload, versions }, null, 2));
  } else {
    console.log(
      command === "docs"
        ? formatDocs(outcome, versions)
        : formatText(outcome, versions),
    );
  }

  /** 0 when `outcome.ok` (todos allowed), else 1. */
  const exitCode = outcome.ok ? 0 : 1;
  trace(
    traceRoot,
    command,
    exitCode,
    outcome.diagnostics,
    outcome.playtest?.summary,
  );
  return exitCode;
}

main(process.argv.slice(2), process.cwd()).then((code) => {
  process.exitCode = code;
});
