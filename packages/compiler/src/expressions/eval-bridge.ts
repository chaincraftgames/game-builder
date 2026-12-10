// ---------------------------------------------------------------------------
// Bridge: GameSession → EvalContext
//
// Compiled expressions operate on EvalContext (compiler-only type).
// This adapter builds one from a live GameSession at call time.
// ---------------------------------------------------------------------------

import { getGameState, getPlayerState } from "@chaincraft/runtime";
import type { GameSession, GameStateBase, PlayerStateBase } from "@chaincraft/runtime";
import type { EvalContext, InventoryLike } from "#compiler/expressions/types.js";
import { compilePredicate, parseExpression } from "#compiler/expressions/index.js";
import { checkCellPieceGuards } from "#compiler/expressions/cell-guards.js";
import type { ExprRoot } from "#compiler/expressions/index.js";

/** Converts a GameSession into an EvalContext. */
export function sessionToEvalContext(
  session: GameSession,
  actorId?: string,
  params?: Record<string, unknown>,
  sourcePieceId?: string,
  targetPieceId?: string,
  trigger?: Record<string, unknown>,
): EvalContext {
  const players: EvalContext["players"] = {};
  for (const pid of session.players) {
    const ps = session.state.players[pid];
    let properties: Record<string, unknown> | undefined;
    players[pid] = {
      // Computed properties are overlaid on first read; most predicates touch one or two players.
      get properties() {
        return (properties ??= getPlayerState<PlayerStateBase & Record<string, unknown>>(session, pid));
      },
      inventories: ps.inventories,
    };
  }

  return {
    gameProperties: getGameState<GameStateBase & Record<string, unknown>>(session),
    gameInventories: session.state.gameInventories,
    players,
    // The live record: no copy, so property and face changes are always current.
    gamepieces: session.state.gamepieces,
    playerIds: session.players,
    actorId,
    params,
    sourcePieceId,
    targetPieceId,
    trigger,
  };
}

/** Compile a piece-filter expression into the runtime's (session, pieceId, actorId?, inputs?) => boolean shape. */
export function compilePieceFilter(
  expr: string,
  roots: readonly ExprRoot[],
): (
  session: GameSession,
  pieceId: string,
  actorId?: string,
  inputs?: Readonly<Record<string, unknown>>,
) => boolean {
  const predicate = compilePredicate(expr, roots);
  return (session, pieceId, actorId, inputs) =>
    predicate(
      sessionToEvalContext(session, actorId, inputs, undefined, pieceId),
    );
}

/** Compile a player-filter expression into the runtime's (session, playerId, actorId?, inputs?) => boolean shape. */
export function compilePlayerFilter(
  expr: string,
  roots: readonly ExprRoot[],
): (
  session: GameSession,
  playerId: string,
  actorId?: string,
  inputs?: Readonly<Record<string, unknown>>,
) => boolean {
  const predicate = compilePredicate(expr, roots);
  return (session, playerId, actorId, inputs) =>
    predicate({
      ...sessionToEvalContext(session, actorId, inputs),
      boundPlayerId: playerId,
    });
}

/** Compile an input validation expression into the runtime's (session, actorId, inputs) => boolean shape. */
export function compileInputValidation(
  expr: string,
): (
  session: GameSession,
  actorId: string,
  inputs: Readonly<Record<string, unknown>>,
) => boolean {
  const predicate = compilePredicate(expr, ["game", "actor", "input"]);
  return (session, actorId, inputs) =>
    predicate(sessionToEvalContext(session, actorId, inputs));
}

/** The grid an `inventory-position` input selects a cell from. */
export interface GridRef {
  inventory: string;
  fromPlayer?: "actor" | { param: string };
}

/**
 * Compile a selection filter into a `validate` whose candidate is inputs[inputId]
 * (piece.* / player.* / cell.*). `grid` is required for `inventory-position`.
 */
export function compileSelectionFilter(
  kind: "gamepiece-select" | "player-select" | "inventory-position",
  inputId: string,
  expr: string,
  grid?: GridRef,
): (
  session: GameSession,
  actorId: string,
  inputs: Readonly<Record<string, unknown>>,
) => boolean {
  if (kind === "inventory-position") {
    if (!grid) throw new Error("compileSelectionFilter: inventory-position needs a grid");
    return compileCellFilter(inputId, expr, grid);
  }
  const predicate = compilePredicate(
    expr,
    kind === "gamepiece-select"
      ? ["game", "actor", "input", "piece", "target"]
      : ["game", "actor", "input", "player"],
  );
  return (session, actorId, inputs) => {
    const candidate = inputs[inputId] as string;
    return kind === "gamepiece-select"
      ? predicate(sessionToEvalContext(session, actorId, inputs, undefined, candidate))
      : predicate({
          ...sessionToEvalContext(session, actorId, inputs),
          boundPlayerId: candidate,
        });
  };
}

function compileCellFilter(
  inputId: string,
  expr: string,
  grid: GridRef,
): (
  session: GameSession,
  actorId: string,
  inputs: Readonly<Record<string, unknown>>,
) => boolean {
  const predicate = compilePredicate(expr, ["game", "actor", "input", "cell"]);
  checkCellPieceGuards(expr, parseExpression(expr));
  return (session, actorId, inputs) => {
    const ctx = sessionToEvalContext(session, actorId, inputs);
    let inventory: InventoryLike | undefined;
    if ((session.config.inventories[grid.inventory]?.scope ?? "game") === "player") {
      const owner = grid.fromPlayer && grid.fromPlayer !== "actor" ? inputs[grid.fromPlayer.param] : actorId;
      inventory = typeof owner === "string" ? ctx.players[owner]?.inventories[grid.inventory] : undefined;
    } else {
      inventory = ctx.gameInventories[grid.inventory];
    }

    // A rejected answer can name a cell the grid lacks; that is simply not allowed.
    const key = inputs[inputId];
    if (typeof key !== "string" || !inventory?.cells || !(key in inventory.cells)) return false;
    const [row, col] = key.split(":").map(Number);
    return predicate({ ...ctx, boundCell: { row, col, pieceId: inventory.cells[key] ?? null, inventory } });
  };
}

/** Compile a precondition expression into the runtime's (session, actorId) => boolean shape. */
export function compilePrecondition(
  expr: string,
): (session: GameSession, actorId: string) => boolean {
  const predicate = compilePredicate(expr, ["game", "actor"]);
  return (session, actorId) =>
    predicate(sessionToEvalContext(session, actorId));
}
