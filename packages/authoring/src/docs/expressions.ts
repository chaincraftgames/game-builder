/**
 * Expression reference for `chaincraft docs expressions`.
 *
 * Three parts: the `ConditionExpression` description (paths per context), the operator
 * precedence and literals (from the compiler's tokenizer and parser), and the function list
 * (names from the compiler's `EXPRESSION_FUNCTIONS`, so a new function cannot go undocumented).
 */

import { EXPRESSION_FUNCTIONS, type ExpressionFunction } from "@chaincraft/compiler";
import { ConditionExpressionSchema } from "@chaincraft/gamedef";

/** Argument shape and meaning of each function; keyed by name so a missing entry fails to compile. */
const FUNCTION_DOCS: Record<ExpressionFunction, { signature: string; description: string }> = {
  count: {
    signature: "count(collection[, filter])",
    description: "Number of items in the collection; with `filter`, only items for which it is true.",
  },
  sum: {
    signature: "sum(collection, value[, filter])",
    description: "Total of `value` over the items (optionally only those passing `filter`). `value` must be numeric for every item.",
  },
  all: {
    signature: "all(collection, predicate)",
    description: "True if `predicate` holds for every item (true for an empty collection).",
  },
  any: {
    signature: "any(collection, predicate)",
    description: "True if `predicate` holds for at least one item (false for an empty collection).",
  },
  if: {
    signature: "if(condition, then, else)",
    description: "Evaluates to `then` when `condition` is true, otherwise `else`. Exactly three arguments.",
  },
  abs: {
    signature: "abs(x)",
    description: "Absolute value. Exactly one argument; a non-number is an error.",
  },
  min: {
    signature: "min(a, b, ...)",
    description: "Smallest of two or more numbers; a non-number is an error.",
  },
  max: {
    signature: "max(a, b, ...)",
    description: "Largest of two or more numbers; a non-number is an error.",
  },
  distance: {
    signature: "distance(from, to, mode)",
    description:
      "Steps between two positions on the same grid, ignoring pieces in the way. See Spatial functions.",
  },
  reachable: {
    signature: "reachable(from, to, steps, mode, pass)",
    description:
      "True when a path of at most `steps` moves leads from `from` to `to`, moving only through cells where `pass` is true. See Spatial functions.",
  },
  pathLength: {
    signature: "pathLength(from, to, mode, pass)",
    description:
      "Fewest moves from `from` to `to` under the same path rules as `reachable`, or `Infinity` when there is no path. Searches the whole board; see Spatial functions.",
  },
};

/** Expressions shown on the page; the tests parse each one. */
export const EXPRESSION_EXAMPLES: readonly string[] = [
  "actor.property.coins >= 3 and actor.property.turnsTaken > 0",
  "count(game.inventory.deck) == 0",
  "any(players, player.property.score >= 50)",
  "count(actor.inventory.hand, piece.property.suit == \"hearts\") >= 2",
  "sum(actor.inventory.hand, piece.property.rank) > 21",
  "count(actor.inventory.hand, piece.property.value == target.property.value) == 4",
  "input.spell.property.cost <= actor.property.mana",
  "if(actor.property.coins > 0, actor.property.coins * 2, 0)",
  "abs(source.property.col - target.property.col) <= 1",
  "max(0, actor.property.hp - game.property.damage) == 0",
  "min(actor.property.coins, 3) >= 3",
  "(actor.property.facing + 5) % 6 == 0",
  "actor.seat == 1 and count(actor.inventory.hand) == 0",
  "any(players, player.seat == 2 and player.property.score >= 3)",
  "cell.empty or cell.piece.property.owner != actor.id",
  "cell.empty and any(game.inventory.board, piece.property.owner == actor.id and piece.row == cell.row)",
  "input.unit.row == cell.row and input.unit.col != cell.col",
  "distance(input.unit, cell, \"any\") == 1",
  "cell.empty and reachable(input.unit, cell, 2, \"orthogonal\", cell.empty)",
  "cell.empty and reachable(input.unit, cell, input.unit.property.speed, \"orthogonal\", cell.empty or cell.piece.property.owner == actor.id)",
  "cell.empty and reachable(input.unit, cell, 4, \"orthogonal\", cell.empty) and not reachable(input.unit, cell, 1, \"orthogonal\", cell.empty)",
  "reachable(input.unit, cell, 3, \"orthogonal\", not any(game.inventory.board, piece.property.owner != actor.id and distance(piece, cell, \"any\") == 1))",
  "cell.empty and pathLength(input.unit, cell, \"orthogonal\", cell.empty) <= input.unit.property.speed",
  "not (game.property.round == 1 or game.property.round == 2)",
];

/** Spatial functions, explained once rather than inside each signature. */
const SPATIAL_SECTION: readonly string[] = [
  "## Spatial functions",
  "",
  "`distance`, `reachable` and `pathLength` work on game- or player-scoped grid inventories. Write movement and",
  "adjacency rules with them rather than with `cell.row` / `cell.col` arithmetic, so the rules still hold if the",
  "board shape changes. Use `row` / `col` for zone rules such as \"your first two rows\".",
  "",
  "- `from` and `to` are positions: `cell`, `piece`, `target`, `source`, or `input.<id>` (a single-piece",
  "  `gamepiece-select` or an `inventory-position` answer). They must be on the same grid. A `\"row:col\"` answer has no",
  "  grid of its own and uses the other argument's grid, so at least one argument must be a piece or `cell`. A position",
  "  answer from a player-scoped grid is rejected as an argument.",
  "- `mode` is the literal `\"orthogonal\"` (up, down, left, right) or `\"any\"` (also diagonals). It has no default.",
  "- `steps` counts moves and may be any number expression: `input.unit.property.speed + actor.property.moveBuff`.",
  "- `pass` is evaluated for each cell a path goes **through**, with `cell` bound to that cell (it replaces the outer",
  "  `cell` inside `pass`; `from`, `to` and `steps` still use the outer one). It is not evaluated for `from` or `to`, so",
  "  write `cell.empty` yourself for the destination. A cell that fails `pass` can still be reached, just not passed",
  "  through. `true` lets a piece fly over everything. A `cell.piece.*` read in `pass` needs its own guard:",
  "  `cell.empty or cell.piece.property.owner == actor.id`.",
  "",
  "`reachable` returns false without searching when `distance(from, to, mode) > steps`, and otherwise searches only",
  "`steps` deep. `pathLength` has no budget, so it searches the whole board; use it to read the step count (for",
  "example to charge it against a movement budget), not for range checks. It is the fewest moves, not the cells a",
  "piece walked.",
  "",
  "To allow a minimum and a maximum distance, combine two bounded calls: a destination 2 to 4 moves away is",
  "`reachable(input.unit, cell, 4, \"orthogonal\", cell.empty) and not reachable(input.unit, cell, 1, \"orthogonal\", cell.empty)`.",
  "",
  "A zone of control (cells beside an enemy stop movement but can be moved into) is a `pass` that rejects cells",
  "adjacent to an enemy. It runs an aggregator for every cell the search visits, which costs more on large boards.",
];

/** Lowest to highest binding. */
const PRECEDENCE: readonly { operators: string; note: string }[] = [
  { operators: "`or`", note: "left to right" },
  { operators: "`and`", note: "left to right" },
  { operators: "`not`", note: "prefix; applies to a whole comparison, so `not a == b` is `not (a == b)`" },
  { operators: "`==` `!=` `<` `<=` `>` `>=`", note: "at most one per comparison; `a < b < c` is a syntax error, write `a < b and b < c`" },
  { operators: "`+` `-`", note: "left to right" },
  { operators: "`*` `/` `%`", note: "left to right; `%` is mathematical modulo (the result takes the divisor's sign, so `-1 % 6` is `5`); `/` and `%` by 0 are errors" },
];

/** The expression reference as markdown. */
export function expressionDoc(): string {
  const lines = [
    "# Condition expressions",
    "",
    ConditionExpressionSchema.description ?? "",
    "",
    "## Operator precedence",
    "",
    "Lowest binds loosest. Use parentheses to override.",
    "",
    "| Operators | Notes |",
    "|---|---|",
    ...PRECEDENCE.map(({ operators, note }) => `| ${operators} | ${note} |`),
    "",
    "## Literals and names",
    "",
    "- Numbers: `3`, `-2`, `1.5`. A leading `-` is part of the number only directly before a digit and not after a value, so write `0 - x` rather than `-x`.",
    "- Strings: `\"hearts\"` or `'hearts'`; a backslash escapes the next character.",
    "- Booleans: `true`, `false`. Keywords `and`, `or`, `not`, `true`, `false` are lowercase only.",
    "- Names: letters, digits and `_`, starting with a letter or `_`. A path joins names with dots: `actor.property.coins`.",
    "",
    "## Functions",
    "",
    "A collection argument is `players` or an inventory path `<game|actor|player>.inventory.<id>`. Inside the",
    "per-item argument the current item is `player` (over `players`) or `piece` (over an inventory).",
    "In a piece filter (a selector `filter`, or a `gamepiece-select` input `filter`) the candidate piece is both `piece`",
    "and `target` (`target.property.<id>` only); aggregators rebind `piece` but never `target`, so",
    "`count(actor.inventory.hand, piece.property.value == target.property.value) == 4` keeps candidates whose value",
    "appears four times in the hand.",
    "",
    ...EXPRESSION_FUNCTIONS.map((name) => `- \`${FUNCTION_DOCS[name].signature}\` — ${FUNCTION_DOCS[name].description}`),
    "",
    ...SPATIAL_SECTION,
    "",
    "## Examples",
    "",
    ...EXPRESSION_EXAMPLES.map((example) => `- \`${example}\``),
  ];
  return lines.join("\n");
}
