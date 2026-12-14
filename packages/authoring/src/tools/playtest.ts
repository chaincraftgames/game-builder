import { flowNodePaths } from "@chaincraft/compiler";
import type { Diagnostic } from "#authoring/diagnostics.js";
import { readManifest } from "#authoring/project.js";
import { compile } from "#authoring/tools/compile.js";
import {
  buildReplayReport,
  buildReport,
  type PlaytestSummary,
} from "#authoring/tools/playtest/report.js";
import {
  DEFAULT_MAX_DECISIONS,
  parseRepro,
  playerIdsFor,
  playOne,
  playRun,
} from "#authoring/tools/playtest/run.js";

export { DEFAULT_MAX_DECISIONS };

/** Default games per player count. */
export const DEFAULT_GAMES = 20;

/** Default base seed. */
export const DEFAULT_SEED = 1;

/** Largest `games` accepted. */
export const MAX_GAMES = 100;

/** Largest `maxDecisions` accepted. */
export const MAX_DECISIONS_LIMIT = 10_000;

/** Thrown for arguments that can't be honored; the CLI turns it into a usage error. */
export class PlaytestUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlaytestUsageError";
  }
}

/** Options for {@link playtest}; every field has a default. */
export interface PlaytestOptions {
  /** Games per player count. */
  games?: number;
  seed?: number;
  /** Player counts to play; defaults to the spec's min and max. */
  playerCounts?: number[];
  maxDecisions?: number;
  /** A repro token; plays that one game and ignores `games`, `seed`, `playerCounts` and, when the token has `-m`, `maxDecisions`. */
  replay?: string;
  /** With `replay`: show the game as this player saw it (hidden information redacted). */
  as?: string;
}

/** Outcome of {@link playtest}. */
export interface PlaytestResult {
  /** True when compile and the run have no errors; warnings and coverage don't count. */
  ok: boolean;
  /** Compile errors, or the run's errors then warnings. */
  diagnostics: Diagnostic[];
  /** Absent when the spec didn't compile. */
  summary?: PlaytestSummary;
  /** Present for a replay only. */
  replay?: { repro: string; transcript: string[] };
}

/**
 * Compiles the project at `root`, then plays seeded games with a random legal player.
 *
 * @param root - Project root containing `chaincraft.yaml`.
 * @throws {PlaytestUsageError} For a malformed replay token, a player count outside the spec's range,
 * or `as` without `replay` or naming a player the replayed game doesn't have.
 */
export async function playtest(
  root: string,
  options: PlaytestOptions = {},
): Promise<PlaytestResult> {
  const compiled = compile(root);
  if (!compiled.ok || !compiled.module || !compiled.spec) {
    return { ok: false, diagnostics: compiled.diagnostics };
  }
  const { module, spec } = compiled;
  // compile() requires the metadata module.
  const { min, max } = spec.metadata!.playerCount;
  const checkCount = (count: number) => {
    if (count < min || count > max)
      throw new PlaytestUsageError(
        `player count ${count} is outside the spec's range ${min}-${max}`,
      );
  };

  const specId = readManifest(root).id;
  const input = {
    spec,
    module,
    nodePaths: flowNodePaths(spec, specId),
    moduleFiles: compiled.moduleFiles,
  };
  const maxDecisions = options.maxDecisions ?? DEFAULT_MAX_DECISIONS;

  if (options.as !== undefined && options.replay === undefined)
    throw new PlaytestUsageError("--as needs --replay (it shows one replayed game as a player saw it)");

  if (options.replay !== undefined) {
    const id = parseRepro(options.replay);
    if (id === null)
      throw new PlaytestUsageError(
        `malformed repro token "${options.replay}" (expected p<players>-s<seed>-g<index>, e.g. p2-s1-g0)`,
      );
    if (id.maxDecisions !== undefined && id.maxDecisions > MAX_DECISIONS_LIMIT)
      throw new PlaytestUsageError(
        `repro token "${options.replay}" has a decision limit over the cap of ${MAX_DECISIONS_LIMIT}`,
      );
    const replayLimit = id.maxDecisions ?? maxDecisions;
    checkCount(id.playerCount);
    const players = playerIdsFor(id.playerCount);
    if (options.as !== undefined && !players.includes(options.as))
      throw new PlaytestUsageError(
        `--as ${options.as} isn't in that game (players: ${players.join(", ")})`,
      );
    const game = await playOne(module, id, {
      maxDecisions: replayLimit,
      ...(options.as !== undefined && { viewer: options.as }),
    });
    return buildReplayReport({
      ...input,
      seed: id.seed,
      maxDecisions: replayLimit,
      game,
    });
  }

  const playerCounts = options.playerCounts ?? [...new Set([min, max])];
  playerCounts.forEach(checkCount);
  const unplayedPlayerCounts =
    options.playerCounts === undefined
      ? Array.from({ length: max - min + 1 }, (_, i) => min + i).filter(
          (count) => !playerCounts.includes(count),
        )
      : [];
  const seed = options.seed ?? DEFAULT_SEED;
  const games = await playRun(module, {
    seed,
    games: options.games ?? DEFAULT_GAMES,
    playerCounts,
    maxDecisions,
  });
  return buildReport({
    ...input,
    seed,
    maxDecisions,
    games,
    unplayedPlayerCounts,
  });
}
