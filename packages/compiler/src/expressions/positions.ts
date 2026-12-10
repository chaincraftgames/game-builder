// ---------------------------------------------------------------------------
// Grid positions for expressions: where a piece sits on a game- or player-scoped grid.
// ---------------------------------------------------------------------------

import type { EvalContext, InventoryLike } from "#compiler/expressions/types.js";
import { ExpressionError } from "#compiler/expressions/types.js";

/** A 0-based cell. `inventory` is the grid it belongs to (the live state object, so it identifies the grid). */
export interface CellPosition {
  row: number;
  col: number;
  inventory?: InventoryLike;
}

export function parseCellKey(key: string): { row: number; col: number } {
  const [row, col] = key.split(":").map(Number);
  return { row, col };
}

/**
 * The cell holding the piece. Uses the position an aggregator over a grid bound for its current
 * piece; otherwise scans every grid inventory (game scope first, then each player's).
 *
 * The scan is linear in the total number of cells per lookup. If profiling shows it is hot outside
 * aggregators (target / source / input pieces on large boards), build a pieceId -> cell index once
 * per evaluation and share it through a holder created eagerly in sessionToEvalContext (a lazy
 * field on ctx is lost by the `{ ...ctx }` copies in evaluator-functions.ts). See
 * docs/duelyst-gaps-plan.md G3.
 */
export function positionOfPiece(
  ctx: EvalContext,
  pieceId: string,
): CellPosition & { inventory: InventoryLike } {
  const bound = ctx.boundPiecePosition;
  // An inner aggregator over a non-grid inventory rebinds boundPieceId and leaves this stale.
  if (bound?.pieceId === pieceId) return bound;

  const holders: Record<string, InventoryLike>[] = [
    ctx.gameInventories,
    ...Object.values(ctx.players).map((p) => p.inventories),
  ];
  for (const inventories of holders) {
    for (const inventory of Object.values(inventories)) {
      if (!inventory.cells) continue;
      for (const [key, occupant] of Object.entries(inventory.cells)) {
        if (occupant === pieceId) return { ...parseCellKey(key), inventory };
      }
    }
  }
  throw new ExpressionError(
    `Piece '${pieceId}' is not on a grid inventory; it has no row or col`,
    0,
    undefined,
    "expression-ref-missing",
  );
}
