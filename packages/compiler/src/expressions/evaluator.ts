// ---------------------------------------------------------------------------
// Expression evaluator — compiles an Expr AST into a callable function.
//
// The returned function takes an EvalContext and returns a value (number,
// string, boolean, or an inventory-like object for count()).
//
// Path resolution:
//   game.property.X       → ctx.gameProperties[X]
//   game.inventory.X      → ctx.gameInventories[X]
//   actor.id / actor.seat → the actor's id / 1-based seat (index in ctx.playerIds + 1)
//   actor.property.X      → ctx.players[ctx.actorId].properties[X]
//   actor.inventory.X     → ctx.players[ctx.actorId].inventories[X]
//   player.property.X     → ctx.players[boundPlayerId].properties[X]
//   player.inventory.X    → ctx.players[boundPlayerId].inventories[X]
//   source.property.X     → ctx.gamepieces[ctx.sourcePieceId].properties[X]
//   target.property.X     → ctx.gamepieces[ctx.targetPieceId].properties[X]
//   input.X / param.X     → ctx.params[X]
//
// `player` is bound by aggregators over `players` (and per-player filters);
// `piece` is bound by aggregators over an inventory (or by piece filters).
//   piece.property.X      → ctx.gamepieces[ctx.boundPieceId ?? ctx.targetPieceId].properties[X]
//   piece.faceValue / piece.faceUp → the same piece's built-in face fields
//   piece.row / .col, target.row / .col, source.row / .col → the piece's 0-based grid cell
//   input.X.row / .col    → cell of the piece chosen by input X, or of an inventory-position answer
//   cell.row / .col / .empty / .piece.id / .piece.property.X → ctx.boundCell (inventory-position filters)
// ---------------------------------------------------------------------------

import type {
  Expr,
  EvalContext,
  ArithOp,
  CompareOp,
} from "#compiler/expressions/types.js";
import { ExpressionError } from "#compiler/expressions/types.js";
import { compileCall } from "#compiler/expressions/evaluator-functions.js";
import { parseCellKey, positionOfPiece } from "#compiler/expressions/positions.js";
import type { CellPosition } from "#compiler/expressions/positions.js";

export type ExprFn = (ctx: EvalContext) => unknown;
export type PredicateFn = (ctx: EvalContext) => boolean;

/**
 * Compile an AST into an evaluation function.
 */
export function buildEvaluator(ast: Expr): ExprFn {
  return compile(ast);
}

/**
 * Compile an AST into a boolean predicate function.
 * The expression's result is coerced to boolean.
 */
export function buildPredicate(ast: Expr): PredicateFn {
  const fn = compile(ast);
  return (ctx: EvalContext) => Boolean(fn(ctx));
}

// ---------------------------------------------------------------------------
// Internal recursive compiler
// ---------------------------------------------------------------------------

export type InternalFn = (ctx: EvalContext) => unknown;

/** Delegates to the appropriate compile* function for this node kind. */
function compile(node: Expr): InternalFn {
  switch (node.kind) {
    case "literal":
      return compileLiteral(node.value);
    case "path":
      return compilePath(node.segments);
    case "compare":
      return compileCompare(node.op, node.left, node.right);
    case "arithmetic":
      return compileArithmetic(node.op, node.left, node.right);
    case "logical":
      return compileLogical(node.op, node.left, node.right);
    case "not":
      return compileNot(node.operand);
    case "call":
      return compileCall(node.fn, node.args, compile, resolvePosition);
  }
}

/** The cell a position path (cell, piece, target, source, input.<id>) names, with its grid when known. */
function resolvePosition(ctx: EvalContext, segments: string[]): CellPosition {
  const [root, ...rest] = segments;
  return resolveRoot(ctx, root, [...rest, "row"]).base as CellPosition;
}

// --- Leaf nodes -------------------------------------------------------------

function compileLiteral(value: number | string | boolean): InternalFn {
  return () => value;
}

function compilePath(segments: string[]): InternalFn {
  const root = segments[0];
  const rest = segments.slice(1);

  return (ctx: EvalContext) => {
    const { base, skip } = resolveRoot(ctx, root, rest);
    return walkPath(base, rest, skip);
  };
}

interface RootResolution {
  /** The resolved container object. */
  base: unknown;
  /** How many segments of `rest` were consumed by the resolver (e.g. 1 for 'property'/'inventory', 0 for 'param'). */
  skip: number;
}

/** Returns the base object and how many leading rest-segments the resolver consumed (skip). */
function resolvePlayerPaths(
  player: {
    properties: Record<string, unknown>;
    inventories: Record<string, unknown>;
  },
  label: string,
  rest: string[],
): RootResolution {
  const kind = rest[0];
  if (kind === "property") return { base: player.properties, skip: 1 };
  if (kind === "inventory") return { base: player.inventories, skip: 1 };
  throw new ExpressionError(
    `Unknown ${label} sub-path '${kind}'; expected 'property' or 'inventory'`,
    0,
    undefined,
    "expression-path-invalid",
  );
}

/** 1-based position of the player in seat order. */
function seatOf(ctx: EvalContext, playerId: string): number {
  const index = ctx.playerIds.indexOf(playerId);
  if (index < 0) {
    throw new ExpressionError(`Player '${playerId}' not found in seat order`, 0, undefined, "expression-ref-missing");
  }
  return index + 1;
}

function isPositionPath(segment: string | undefined): segment is "row" | "col" {
  return segment === "row" || segment === "col";
}

/** Maps a path root to its base object and the number of rest-segments already consumed. */
function resolveRoot(
  ctx: EvalContext,
  root: string,
  rest: string[],
): RootResolution {
  switch (root) {
    case "game": {
      const kind = rest[0];
      if (kind === "property") return { base: ctx.gameProperties, skip: 1 };
      if (kind === "inventory") return { base: ctx.gameInventories, skip: 1 };
      throw new ExpressionError(
        `Unknown game sub-path '${kind}'; expected 'property' or 'inventory'`,
        0,
        undefined,
        "expression-path-invalid",
      );
    }
    case "actor": {
      if (!ctx.actorId) {
        throw new ExpressionError(
          'Cannot resolve "actor" — no actorId in context',
          0,
          undefined,
          "expression-no-actor",
        );
      }
      const player = ctx.players[ctx.actorId];
      if (!player) {
        throw new ExpressionError(
          `Actor '${ctx.actorId}' not found in players`,
          0,
          undefined,
          "expression-ref-missing",
        );
      }
      if (rest[0] === "id") return { base: { id: ctx.actorId }, skip: 0 }
      if (rest[0] === "seat") return { base: { seat: seatOf(ctx, ctx.actorId) }, skip: 0 };
      return resolvePlayerPaths(player, "actor", rest);
    }
    case "player": {
      const pid = ctx.boundPlayerId;
      if (!pid) {
        throw new ExpressionError(
          '"player" requires boundPlayerId in context (quantifier or per-player filter)',
          0,
          undefined,
          "expression-unbound-root",
        );
      }
      const player = ctx.players[pid];
      if (!player) {
        throw new ExpressionError(`Player '${pid}' not found in players`, 0, undefined, "expression-ref-missing");
      }
      if (rest[0] === "id") return { base: { id: pid }, skip: 0 };
      if (rest[0] === "seat") return { base: { seat: seatOf(ctx, pid) }, skip: 0 };
      return resolvePlayerPaths(player, "player", rest);
    }
    case "input":
    case "param": {
      const isPosition = rest.length === 2 && isPositionPath(rest[1]);
      if (rest.length > 1 && !isPosition && (rest[1] !== "property" || rest.length !== 3)) {
        throw new ExpressionError(
          `Invalid path for "${root}"; expected "${root}.<id>", "${root}.<id>.property.<prop>" or "${root}.<id>.row" / ".col"`,
          0,
          undefined,
          "expression-path-invalid",
        );
      }
      if (!ctx.params) {
        throw new ExpressionError(
          `Cannot resolve "${root}" — no action inputs in context`,
          0,
          undefined,
          "expression-unbound-root",
        );
      }
      if (isPosition) {
        const answer = ctx.params[rest[0]];
        // A piece id answers a gamepiece-select; "row:col" answers an inventory-position.
        if (typeof answer === "string" && ctx.gamepieces[answer]) {
          return { base: positionOfPiece(ctx, answer), skip: 1 };
        }
        if (typeof answer === "string" && /^\d+:\d+$/.test(answer)) {
          // A cell string names no grid; callers that need one must take it from the input's definition.
          return { base: parseCellKey(answer), skip: 1 };
        }
        throw new ExpressionError(
          `"${root}.${rest[0]}" is neither a known piece id nor a "row:col" cell; it has no ${rest[1]}`,
          0,
          undefined,
          "expression-ref-missing",
        );
      }
      if (rest.length === 3) {
        const answer = ctx.params[rest[0]];
        const piece = typeof answer === "string" ? ctx.gamepieces[answer] : undefined;
        if (!piece) {
          throw new ExpressionError(
            `"${root}.${rest[0]}" is not the id of a known piece; cannot read its property`,
            0,
            undefined,
            "expression-ref-missing",
          );
        }
        return { base: piece.properties, skip: 2 };
      }
      return { base: ctx.params, skip: 0 };
    }
    case "source": {
      if (!ctx.sourcePieceId)
        throw new ExpressionError(
          '"source" requires sourcePieceId in context',
          0,
          undefined,
          "expression-source-invalid",
        );
      const sourcePiece = ctx.gamepieces[ctx.sourcePieceId];
      if (!sourcePiece)
        throw new ExpressionError(
          `Source piece '${ctx.sourcePieceId}' not found`,
          0,
          undefined,
          "expression-source-invalid",
        );
      if (isPositionPath(rest[0]))
        return { base: positionOfPiece(ctx, ctx.sourcePieceId), skip: 0 };
      if (rest[0] !== "property")
        throw new ExpressionError(
          `Unknown source sub-path '${rest[0]}'; expected 'property', 'row' or 'col'`,
          0,
          undefined,
          "expression-path-invalid",
        );
      return { base: sourcePiece.properties, skip: 1 };
    }
    case "target": {
      if (!ctx.targetPieceId)
        throw new ExpressionError(
          '"target" requires targetPieceId in context',
          0,
          undefined,
          "expression-unbound-root",
        );
      const targetPiece = ctx.gamepieces[ctx.targetPieceId];
      if (!targetPiece)
        throw new ExpressionError(
          `Target piece '${ctx.targetPieceId}' not found`,
          0,
          undefined,
          "expression-ref-missing",
        );
      if (isPositionPath(rest[0]))
        return { base: positionOfPiece(ctx, ctx.targetPieceId), skip: 0 };
      if (rest[0] !== "property")
        throw new ExpressionError(
          `Unknown target sub-path '${rest[0]}'; expected 'property', 'row' or 'col'`,
          0,
          undefined,
          "expression-path-invalid",
        );
      return { base: targetPiece.properties, skip: 1 };
    }
    case "piece": {
      const pieceId = ctx.boundPieceId ?? ctx.targetPieceId;
      if (!pieceId)
        throw new ExpressionError(
          '"piece" requires a bound piece in context (aggregator or piece filter)',
          0,
          undefined,
          "expression-unbound-root",
        );
      const piece = ctx.gamepieces[pieceId];
      if (!piece)
        throw new ExpressionError(`Piece '${pieceId}' not found`, 0, undefined, "expression-ref-missing");
      if (rest[0] === "property") return { base: piece.properties, skip: 1 };
      if (rest[0] === "id") return { base: { id: pieceId }, skip: 0 };
      if (isPositionPath(rest[0])) return { base: positionOfPiece(ctx, pieceId), skip: 0 };
      // The context holds the live piece, so expose only the documented fields.
      if (rest[0] === "typeId" || rest[0] === "faceUp" || rest[0] === "faceValue")
        return { base: piece, skip: 0 };
      throw new ExpressionError(
        `Unknown piece sub-path '${rest[0]}'; expected 'id', 'property', 'row', 'col', 'typeId', 'faceUp' or 'faceValue'`,
        0,
        undefined,
        "expression-path-invalid",
      );
    }
    case "cell": {
      const cell = ctx.boundCell;
      if (!cell)
        throw new ExpressionError(
          '"cell" requires a candidate cell in context (inventory-position filter)',
          0,
          undefined,
          "expression-unbound-root",
        );
      if (isPositionPath(rest[0])) return { base: cell, skip: 0 };
      if (rest[0] === "empty") return { base: { empty: cell.pieceId === null }, skip: 0 };
      if (rest[0] === "piece") {
        if (cell.pieceId === null)
          throw new ExpressionError(
            `Cell ${cell.row}:${cell.col} is empty, so 'cell.piece' has no value; guard with 'cell.empty or ...'`,
            0,
            undefined,
            "expression-ref-missing",
          );
        if (rest[1] === "id") return { base: { id: cell.pieceId }, skip: 1 };
        if (rest[1] === "property") {
          const piece = ctx.gamepieces[cell.pieceId];
          if (!piece)
            throw new ExpressionError(`Piece '${cell.pieceId}' not found`, 0, undefined, "expression-ref-missing");
          return { base: piece.properties, skip: 2 };
        }
      }
      throw new ExpressionError(
        `Unknown cell sub-path '${rest.join(".")}'; expected 'row', 'col', 'empty', 'piece.id' or 'piece.property.<id>'`,
        0,
        undefined,
        "expression-path-invalid",
      );
    }
    case "trigger": {
      if (!ctx.trigger)
        throw new ExpressionError(
          '"trigger" requires trigger in context (passive effects only)',
          0,
          undefined,
          "expression-unbound-root",
        );
      return { base: ctx.trigger, skip: 0 };
    }
    default:
      throw new ExpressionError(
        `Unknown path root '${root}'; expected 'game', 'actor', 'player', 'input', 'source', 'target', 'piece', 'cell', or 'trigger'`,
        0,
        undefined,
        "expression-unbound-root",
      );
  }
}

/** Walks remaining segments from skip onward; returns undefined for null/missing intermediate nodes. */
function walkPath(base: unknown, segments: string[], skip: number): unknown {
  let current = base;
  for (let i = skip; i < segments.length; i++) {
    if (current == null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[segments[i]];
  }
  return current;
}

// --- Binary operators -------------------------------------------------------

function compileCompare(op: CompareOp, left: Expr, right: Expr): InternalFn {
  const lFn = compile(left);
  const rFn = compile(right);
  return (ctx) => {
    const l = lFn(ctx);
    const r = rFn(ctx);
    return compareValues(op, l, r);
  };
}

/** Only >=, <=, >, < coerce to numbers; == and != use strict equality. */
function compareValues(op: CompareOp, l: unknown, r: unknown): boolean {
  switch (op) {
    case "==":
      return l === r;
    case "!=":
      return l !== r;
    case ">=":
      return Number(l) >= Number(r);
    case "<=":
      return Number(l) <= Number(r);
    case ">":
      return Number(l) > Number(r);
    case "<":
      return Number(l) < Number(r);
  }
}

function compileArithmetic(op: ArithOp, left: Expr, right: Expr): InternalFn {
  const lFn = compile(left);
  const rFn = compile(right);
  return (ctx) => {
    const l = Number(lFn(ctx));
    const r = Number(rFn(ctx));
    if (r === 0 && (op === "/" || op === "%")) {
      throw new ExpressionError(`${op === "/" ? "division" : "modulo"} by zero`, 0, undefined, "expression-not-a-number");
    }
    switch (op) {
      case "+":
        return l + r;
      case "-":
        return l - r;
      case "*":
        return l * r;
      case "/":
        return l / r;
      case "%":
        // Mathematical modulo: the result takes the divisor's sign, so -1 % 6 == 5.
        return ((l % r) + r) % r;
    }
  };
}

function compileLogical(op: "and" | "or", left: Expr, right: Expr): InternalFn {
  const lFn = compile(left);
  const rFn = compile(right);
  if (op === "and") {
    return (ctx) => Boolean(lFn(ctx)) && Boolean(rFn(ctx));
  }
  return (ctx) => Boolean(lFn(ctx)) || Boolean(rFn(ctx));
}

function compileNot(operand: Expr): InternalFn {
  const fn = compile(operand);
  return (ctx) => !fn(ctx);
}