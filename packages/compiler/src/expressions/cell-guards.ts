// ---------------------------------------------------------------------------
// Static check for inventory-position filters: `cell.piece.*` throws on an empty cell, so every
// read must be reachable only when a guard has shown the cell is occupied. Only the guard shapes
// below are recognised; anything else is rejected rather than risk a runtime throw.
// ---------------------------------------------------------------------------

import type { Expr } from "#compiler/expressions/types.js";
import { ExpressionError } from "#compiler/expressions/types.js";
import { passArgIndex } from "#compiler/expressions/spatial-signatures.js";

const isCellEmpty = (node: Expr): boolean =>
  node.kind === "path" &&
  node.segments.length === 2 &&
  node.segments[0] === "cell" &&
  node.segments[1] === "empty";

/** True when `node` being true proves the cell is occupied. */
function trueImpliesOccupied(node: Expr): boolean {
  switch (node.kind) {
    case "not":
      return falseImpliesOccupied(node.operand);
    case "logical":
      return node.op === "and"
        ? trueImpliesOccupied(node.left) || trueImpliesOccupied(node.right)
        : trueImpliesOccupied(node.left) && trueImpliesOccupied(node.right);
    default:
      return false;
  }
}

/** True when `node` being false proves the cell is occupied. */
function falseImpliesOccupied(node: Expr): boolean {
  if (isCellEmpty(node)) return true;
  switch (node.kind) {
    case "not":
      return trueImpliesOccupied(node.operand);
    case "logical":
      return node.op === "or"
        ? falseImpliesOccupied(node.left) || falseImpliesOccupied(node.right)
        : falseImpliesOccupied(node.left) && falseImpliesOccupied(node.right);
    default:
      return false;
  }
}

/** Throws if the expression reads `cell.piece.*` anywhere the cell may be empty. */
export function checkCellPieceGuards(input: string, ast: Expr): void {
  const visit = (node: Expr, occupied: boolean): void => {
    switch (node.kind) {
      case "path":
        if (
          node.segments[0] === "cell" &&
          node.segments[1] === "piece" &&
          !occupied
        ) {
          throw new ExpressionError(
            "'cell.piece' is read where the cell may be empty; guard it with 'cell.empty or ...' " +
              "or 'not cell.empty and ...'",
            0,
            input,
          );
        }
        return;
      case "compare":
      case "arithmetic":
        visit(node.left, occupied);
        visit(node.right, occupied);
        return;
      case "logical":
        visit(node.left, occupied);
        visit(
          node.right,
          occupied ||
            (node.op === "and"
              ? trueImpliesOccupied(node.left)
              : falseImpliesOccupied(node.left)),
        );
        return;
      case "not":
        visit(node.operand, occupied);
        return;
      case "call":
        if (node.fn === "if" && node.args.length === 3) {
          const [condition, whenTrue, whenFalse] = node.args;
          visit(condition, occupied);
          visit(whenTrue, occupied || trueImpliesOccupied(condition));
          visit(whenFalse, occupied || falseImpliesOccupied(condition));
          return;
        }
        // `cell` stays bound inside aggregator lambdas, so a guard outside still holds there;
        // a `pass` argument rebinds it to another cell, so no outer guard applies.
        node.args.forEach((arg, i) => visit(arg, i === passArgIndex(node.fn) ? false : occupied));
        return;
      case "literal":
        return;
    }
  };
  visit(ast, false);
}
