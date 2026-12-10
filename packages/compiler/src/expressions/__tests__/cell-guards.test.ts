import { parseExpression } from "../index.js";
import { checkCellPieceGuards } from "../cell-guards.js";
import { compileSelectionFilter } from "../eval-bridge.js";

const check = (input: string) => checkCellPieceGuards(input, parseExpression(input));
const UNGUARDED = "'cell.piece' is read where the cell may be empty";

describe("checkCellPieceGuards", () => {
  it.each([
    ["no piece read", "cell.empty and cell.row < 2"],
    [
      "empty-and with an adjacency rule over other pieces",
      "cell.empty and any(game.inventory.board, piece.property.owner == actor.id and abs(piece.row - cell.row) <= 1 and abs(piece.col - cell.col) <= 1)",
    ],
    [
      "empty-and with several adjacency conditions",
      "cell.empty and (count(game.inventory.board, abs(piece.row - cell.row) + abs(piece.col - cell.col) == 1 and piece.property.rank == input.unit.property.rank) > 0 or any(game.inventory.board, piece.property.owner == actor.id and abs(piece.row - cell.row) <= 1))",
    ],
    ["empty-or capture-or-place rule", "cell.empty or cell.piece.property.owner != actor.id"],
    ["empty-or guard", "cell.empty or cell.piece.property.owner != actor.id"],
    ["not-empty-and guard", "not cell.empty and cell.piece.property.owner == actor.id"],
    ["guard in a longer or chain", "cell.empty or cell.row == 0 or cell.piece.id != input.unit"],
    ["guard in a longer and chain", "cell.row < 3 and not cell.empty and cell.piece.property.owner != actor.id"],
    ["guard nested in a negated or", "not (cell.empty or cell.row == 0) and cell.piece.property.owner == actor.id"],
    ["guard before a parenthesised group", "cell.empty or (cell.row > 1 and cell.piece.property.owner != actor.id)"],
    ["a second read after the guard", "not cell.empty and not (cell.piece.property.owner == actor.id) and cell.piece.id != input.unit"],
    ["if() else branch", "if(cell.empty, true, cell.piece.property.owner != actor.id)"],
    ["if() then branch on not-empty", "if(not cell.empty, cell.piece.property.owner == actor.id, false)"],
    ["guard carried into an aggregator lambda", "cell.empty or any(game.inventory.board, piece.property.owner == cell.piece.property.owner)"],
  ])("accepts %s", (_label, input) => {
    expect(() => check(input)).not.toThrow();
  });

  it.each([
    ["a bare read", "cell.piece.property.owner == actor.id"],
    ["a bare id read", "cell.piece.id != input.unit"],
    ["not-empty-or (left false means empty)", "not cell.empty or cell.piece.property.owner == actor.id"],
    ["empty-and (left true means empty)", "cell.empty and cell.piece.property.owner == actor.id"],
    ["or guarded by something else", "cell.row < 2 or cell.piece.property.owner == actor.id"],
    ["and guarded by something else", "cell.row == 0 and cell.piece.property.owner == actor.id"],
    ["a read before the guard", "cell.piece.property.owner == actor.id and not cell.empty"],
    ["a partial guard (or inside and)", "(cell.empty or cell.row == 0) and cell.piece.id == 'x'"],
    ["if() then branch on empty", "if(cell.empty, cell.piece.id == 'x', true)"],
    ["if() else branch on not-empty", "if(not cell.empty, true, cell.piece.id == 'x')"],
    ["an unguarded aggregator lambda", "any(game.inventory.board, cell.piece.property.owner == piece.property.owner)"],
    ["a read in arithmetic", "cell.piece.property.rank + 1 > 2"],
  ])("rejects %s", (_label, input) => {
    expect(() => check(input)).toThrow(UNGUARDED);
  });

  it("names the offending expression in the error", () => {
    expect(() => check("cell.piece.id == 'x'")).toThrow(`"cell.piece.id == 'x'"`);
  });
});

describe("compileSelectionFilter — inventory-position", () => {
  const grid = { inventory: "board" };

  it("rejects an unguarded cell.piece read when the filter is compiled", () => {
    expect(() =>
      compileSelectionFilter("inventory-position", "cell", "cell.piece.property.owner != actor.id", grid),
    ).toThrow(UNGUARDED);
  });

  it("accepts the guarded form", () => {
    expect(() =>
      compileSelectionFilter("inventory-position", "cell", "cell.empty or cell.piece.property.owner != actor.id", grid),
    ).not.toThrow();
  });
});
