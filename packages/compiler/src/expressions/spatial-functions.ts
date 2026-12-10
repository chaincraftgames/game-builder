// ---------------------------------------------------------------------------
// Spatial functions: distance(from, to, mode), reachable(from, to, steps, mode, pass),
// pathLength(from, to, mode, pass).
//
// `from` / `to` are position paths (cell, piece, target, source, input.<id>); `mode` is the
// literal "orthogonal" or "any". `pass` is evaluated per intermediate cell with `cell` rebound;
// `to` and `steps` are evaluated in the outer scope.
// ---------------------------------------------------------------------------

import type { EvalContext, Expr, InventoryLike } from "#compiler/expressions/types.js";
import { ExpressionError } from "#compiler/expressions/types.js";
import type { InternalFn } from "#compiler/expressions/evaluator.js";
import type { CellPosition } from "#compiler/expressions/positions.js";
import { checkCellPieceGuards } from "#compiler/expressions/cell-guards.js";
import {
  passArgIndex,
  type SpatialFunction,
} from "#compiler/expressions/spatial-signatures.js";
import { cellKeyOf, shapeOf } from "#compiler/expressions/shapes/index.js";
import type { NeighbourMode, ShapeCell } from "#compiler/expressions/shapes/index.js";
import { PathSearch } from "#compiler/expressions/shapes/path-search.js";

type CompileFn = (node: Expr) => InternalFn;
export type PositionResolver = (ctx: EvalContext, segments: string[]) => CellPosition;

const ARITY: Record<SpatialFunction, number> = { distance: 3, reachable: 5, pathLength: 4 };
const MODES: readonly string[] = ["orthogonal", "any"];
const POSITION_ROOTS = ["cell", "piece", "target", "source"];

export function compileSpatial(
  fn: SpatialFunction,
  args: Expr[],
  compile: CompileFn,
  resolvePosition: PositionResolver,
): InternalFn {
  if (args.length !== ARITY[fn]) {
    throw new ExpressionError(`${fn}() expects exactly ${ARITY[fn]} arguments, got ${args.length}`, 0);
  }
  const fromFn = positionArg(fn, "from", args[0], resolvePosition);
  const toFn = positionArg(fn, "to", args[1], resolvePosition);
  const stepsFn = fn === "reachable" ? compile(args[2]) : undefined;
  const mode = modeArg(fn, args[fn === "reachable" ? 3 : 2]);

  const passNode = args[passArgIndex(fn) ?? -1];
  if (passNode) checkCellPieceGuards("", passNode);
  const passFn = passNode ? compile(passNode) : undefined;

  return (ctx) => {
    const from = fromFn(ctx);
    const to = toFn(ctx);
    const grid = sharedGrid(fn, from, to);
    const shape = shapeOf(grid);
    if (fn === "distance") return shape.distance(from, to, mode);

    if (!(cellKeyOf(from) in grid.cells!)) {
      throw new ExpressionError(
        `${fn}() starts at ${cellKeyOf(from)}, which is not a cell of the grid`,
        0,
        undefined,
        "expression-ref-missing",
      );
    }
    // One child context is rebound per tested cell, so `pass` must not retain it.
    const child: EvalContext = { ...ctx };
    const canPass = (cell: ShapeCell): boolean => {
      const key = cellKeyOf(cell);
      child.boundCell = { row: cell.row, col: cell.col, pieceId: grid.cells![key] ?? null, inventory: grid };
      return Boolean(passFn!(child));
    };
    const search = new PathSearch(shape, from, mode, canPass);

    if (fn === "pathLength") return search.stepsTo(to) ?? Infinity;

    const steps = stepsFn!(ctx);
    if (typeof steps !== "number" || Number.isNaN(steps)) {
      throw new ExpressionError(
        `reachable() steps is not a number (got ${steps === undefined ? "undefined" : JSON.stringify(steps)})`,
        0,
        undefined,
        "expression-not-a-number",
      );
    }
    // Checked before searching, so a cell out of range never evaluates `pass`.
    if (shape.distance(from, to, mode) > steps) return false;
    return search.stepsTo(to, steps) !== undefined;
  };
}

function positionArg(
  fn: string,
  label: string,
  node: Expr,
  resolvePosition: PositionResolver,
): (ctx: EvalContext) => CellPosition {
  if (node.kind === "path") {
    const [root, id] = node.segments;
    const isInput = (root === "input" || root === "param") && node.segments.length === 2 && id !== undefined;
    if (isInput || (node.segments.length === 1 && POSITION_ROOTS.includes(root))) {
      const segments = node.segments;
      return (ctx) => resolvePosition(ctx, segments);
    }
  }
  throw new ExpressionError(
    `${fn}() argument '${label}' must be a position: cell, piece, target, source or input.<id>`,
    0,
  );
}

function modeArg(fn: string, node: Expr): NeighbourMode {
  if (node.kind === "literal" && typeof node.value === "string" && MODES.includes(node.value)) {
    return node.value as NeighbourMode;
  }
  throw new ExpressionError(`${fn}() mode must be the literal "orthogonal" or "any"`, 0);
}

/**
 * The grid both positions are on. A position with no grid (an inventory-position answer) borrows
 * the other's; two positions on different grids, or neither on one, are an error.
 */
function sharedGrid(
  fn: string,
  a: CellPosition,
  b: CellPosition,
): InventoryLike & { cells: Record<string, string | null> } {
  if (a.inventory && b.inventory && a.inventory !== b.inventory) {
    throw new ExpressionError(`${fn}() positions are on different grids`, 0, undefined, "expression-ref-missing");
  }
  const grid = a.inventory ?? b.inventory;
  if (!grid?.cells) {
    throw new ExpressionError(
      `${fn}() cannot tell which grid its positions are on: a "row:col" answer has no grid, ` +
        "so at least one argument must be a piece or the candidate cell",
      0,
      undefined,
      "expression-ref-missing",
    );
  }
  return grid as InventoryLike & { cells: Record<string, string | null> };
}
