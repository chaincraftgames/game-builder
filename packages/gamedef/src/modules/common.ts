/**
 * Common schemas shared across spec modules.
 * No dependencies on other spec modules.
 */

import { z } from "zod";

// ---------------------------------------------------------------------------
// Integer range schema
// ---------------------------------------------------------------------------

/**
 * An inclusive integer range with optional min and/or max bounds.
 * Used wherever a count or quantity may be a fixed value, a bounded range, or open-ended.
 *
 * @example Exactly 3
 * ```json
 * { "min": 3, "max": 3 }
 * ```
 * @example Up to 3 (0–3)
 * ```json
 * { "max": 3 }
 * ```
 * @example At least 2
 * ```json
 * { "min": 2 }
 * ```
 * @example Any non-negative count (unbounded)
 * ```json
 * {}
 * ```
 */
export const IntRangeSchema = z
  .strictObject({
    min: z.number().int().min(0).optional().describe(
      "Inclusive lower bound. Omit for no lower bound (treated as 0).",
    ),
    max: z.number().int().min(1).optional().describe(
      "Inclusive upper bound. Omit for no upper bound.",
    ),
  })
  .describe(
    "An inclusive integer range. Both bounds are optional. " +
      "{ min: 3, max: 3 } = exactly 3. { max: 3 } = up to 3. " +
      "{ min: 2 } = at least 2. {} = any count.",
  );

export type IntRange = z.infer<typeof IntRangeSchema>;

// ---------------------------------------------------------------------------
// Condition expression schema
// ---------------------------------------------------------------------------

/**
 * An infix condition expression string compiled to a TypeScript predicate by the game compiler.
 *
 * ## Syntax
 *
 * Standard infix with comparisons and boolean connectives:
 * ```
 * comparisons:  >  >=  <  <=  ==  !=
 * boolean:      and  or  not
 * grouping:     ( )
 * ```
 * The compiler normalises common variants automatically:
 * `&&` → `and`, `||` → `or`, `=` → `==`, `!==` → `!=`, `<>` → `!=`.
 *
 * ## State path identifiers
 *
 * Inventory paths (`game.inventory.<id>`, `actor.inventory.<id>`, `player.inventory.<id>`)
 * are collections, not values: use them only as the first argument of an aggregator
 * (see Built-in functions), e.g. `count(actor.inventory.hand) > 0`.
 *
 * The available paths depend on the evaluation context:
 *
 * **Action preconditions** (`ActionSchema.preconditions`):
 * - `actor.id`                    — the acting player's id
 * - `actor.seat`                  — the acting player's 1-based seat number (1 for "Player 1")
 * - `actor.property.<id>`         — property on the acting player
 * - `actor.inventory.<id>`        — the actor's named inventory (aggregators only)
 * - `game.property.<id>`          — game-level property
 * - `game.inventory.<id>`         — a game-level inventory (aggregators only)
 *
 * **Input validation** (`ActionInput.validation`, value inputs only):
 * - `input.<id>`                  — this input's candidate answer, or an earlier input's answer
 * - `input.<id>.property.<prop>` — a property of the piece chosen by a single-piece gamepiece-select input
 * - `input.<id>.row`, `input.<id>.col` — the 0-based grid cell of that piece, or of an inventory-position answer
 * - `actor.*`, `game.*`           — as for preconditions
 *
 * **Piece-slot context** (`ActionSlotSchema.preconditions`):
 * - `piece.property.<id>`         — property on the gamepiece instance holding this slot
 * - `actor.*`                     — as for preconditions
 *
 * **Flow end conditions** (`LoopFlowNode.endCondition`, `SimultaneousFlowNode.endCondition`):
 * - `game.property.<id>`          — game-level property
 * - `game.inventory.<id>`         — a game-level inventory (aggregators only)
 * - `actor.property.<id>`         — property on the acting player
 *
 * **Player matching** (`PlayerTarget { where }`, `player-select.filter`):
 * - `player.id`                   — the candidate player's id (`player-select.filter` only)
 * - `player.seat`                 — the candidate player's 1-based seat number
 * - `player.property.<id>`        — the candidate player's property
 * - `player.inventory.<id>`       — the candidate player's inventory (aggregators only)
 * - `input.<id>`                  — an earlier input's answer (`player-select.filter` only)
 * - `input.<id>.property.<prop>` — a property of the piece chosen by an earlier single-piece gamepiece-select input
 *
 * **Gamepiece filter** (`gamepiece-select.filter`, and the selector `filter` of effects):
 * - `piece.id`                    — the candidate piece's id
 * - `piece.property.<id>`         — the candidate piece's property
 * - `piece.typeId`                — the candidate piece's type ID
 * - `piece.faceValue`             — the face the piece is showing (pieces with a face table)
 * - `piece.faceUp`                — whether the piece is face-up
 * - `piece.row`, `piece.col`      — the 0-based cell of the game- or player-scoped grid holding the piece (an error when it is not on a grid)
 * - `target.property.<id>`        — also the candidate piece (`.property.<id>`, `.row` and `.col` are supported on `target`)
 * - `input.<id>`                  — an earlier input's answer (selector filters: the enclosing action's inputs)
 * - `input.<id>.property.<prop>` — a property of the piece chosen by a single-piece gamepiece-select input
 * - `input.<id>.row`, `input.<id>.col` — the 0-based grid cell of that piece
 * - `actor.*`, `game.*`           — as for preconditions
 *
 * **Position filter** (`inventory-position.filter`, evaluated per candidate cell):
 * - `cell.row`, `cell.col`        — the candidate cell's 0-based row and column
 * - `cell.empty`                  — true when no piece is on the cell
 * - `cell.piece.id`, `cell.piece.property.<id>` — the piece on the cell; the compiler rejects a read not guarded by `cell.empty or ...` or `not cell.empty and ...`
 * - `input.<id>`                  — an earlier input's answer; `input.<id>.row` / `.col` give its grid cell
 * - `actor.*`, `game.*`           — as for preconditions
 * - `cell` stays bound inside aggregators, so `any(game.inventory.board, piece.row == cell.row)` compares each piece with the candidate cell
 *
 * **Effect values** (`{ expr }` in `set-state` / `update` values and `delta` / `mult`):
 * - `actor.*`, `game.*`, `input.<id>` — as for preconditions and input validation
 * - `source.property.<id>`        — the effect's `source` piece (requires a `source` field)
 * - `source.row`, `source.col`    — the source piece's 0-based grid cell
 * - `target.property.<id>`         — the piece the effect is currently applying to (`update` only)
 * - `trigger.<field>`             — the triggering write (passives only)
 *
 * ## `piece`, `player` and `target`
 *
 * `piece` and `player` are bound per item by an aggregator over an inventory or `players`; outside an
 * aggregator `piece` falls back to `target`. `target` is NOT bound by aggregators: the evaluation
 * context sets it (the candidate piece in a gamepiece filter, the piece being updated in an `update`
 * value) and it keeps that meaning inside aggregators. Outside the contexts above `target.*` is an
 * error. Inside a gamepiece filter, `count(actor.inventory.hand, piece.property.value ==
 * target.property.value)` counts the pieces in hand that share the candidate's value.
 *
 * ## Built-in functions
 *
 * An aggregator takes a collection and an optional per-item expression; inside it the
 * item is `piece` (inventory) or `player` (`players`). The collection is `players`
 * (every seat, including eliminated players) or an inventory path.
 *
 * - `count(c)` — number of items: `count(game.inventory.deck) == 0`
 * - `count(c, <expr>)` — items where `<expr>` is true:
 *   `count(players, not player.property.eliminated) == 1`
 * - `sum(c, <expr>)` — total of a numeric per-item value (0 when empty):
 *   `sum(actor.inventory.hand, piece.property.value) > 21`
 * - `all(c, <expr>)` — true when every item matches (true when empty):
 *   `all(players, player.property.ready == true)`
 * - `any(c, <expr>)` — true when at least one item matches (false when empty):
 *   `any(players, player.property.roundsWon >= 5)`
 * - `if(cond, a, b)` — `a` when `cond` is true, otherwise `b`; only the chosen branch is evaluated:
 *   `if(actor.property.shielded, 0, game.property.damage)`
 * - `abs(x)` — absolute value: `abs(input.a - input.b)`
 * - `min(a, b, ...)`, `max(a, b, ...)` — smallest / largest of two or more numbers:
 *   `max(0, actor.property.hp - 3)`
 * - `distance(from, to, mode)` — steps between two grid positions, ignoring blockers; `mode` is the
 *   literal `"orthogonal"` or `"any"` (diagonals): `distance(input.unit, cell, "any") == 1`
 * - `reachable(from, to, steps, mode, pass)` — true when a path of at most `steps` moves exists. `pass`
 *   is tested for each cell the path goes through, with `cell` bound to it (not for `from` or `to`):
 *   `cell.empty and reachable(input.unit, cell, 2, "orthogonal", cell.empty)`
 * - `pathLength(from, to, mode, pass)` — fewest moves under the same rules, `Infinity` when there is no
 *   path; searches the whole board, so prefer `reachable` for range checks
 *
 * `from` and `to` are positions: `cell`, `piece`, `target`, `source` or `input.<id>` (a single-piece
 * gamepiece-select or inventory-position answer), on the same game- or player-scoped grid.
 *
 * Arithmetic operators are `+ - * / %`. `%` is mathematical modulo (the result takes the divisor's
 * sign, so `-1 % 6 == 5`); `/` and `%` by zero are errors.
 *
 * Aggregators nest. Total sixes across every player's cup:
 * `sum(players, count(player.inventory.cup, piece.faceValue == 6))`
 *
 * ## Computed identifiers
 *
 * None currently defined. Computed state helpers that were needed with the old
 * JsonLogic interpreter (e.g., `allPlayersCompletedActions`) are no longer
 * necessary — the simultaneous node's fork-join handles that structurally.
 *
 * @example Loop exits when a winner is set
 * ```yaml
 * endCondition: "game.property.gameWinner != ''"
 * ```
 * @example Loop exits when deck is empty
 * ```yaml
 * endCondition: "count(game.inventory.deck) == 0"
 * ```
 * @example Action requires coins and prior turns
 * ```yaml
 * preconditions: "actor.property.coins >= 3 and actor.property.turnsTaken > 0"
 * ```
 * @example Action available only when a bid has been placed
 * ```yaml
 * preconditions: "count(game.inventory.currentBid) != 0"
 * ```
 * @example Loop exits when any player reaches 50 points
 * ```yaml
 * endCondition: "any(players, player.property.score >= 50)"
 * ```
 * @example Player target { where } — apply bonus to players who bid correctly
 * ```yaml
 * target: { where: "player.property.bidCorrect == true" }
 * ```
 */
export const ConditionExpressionSchema = z.string().describe(
  "An infix condition expression compiled to a TypeScript predicate by the game compiler. " +
    "Operators: >, >=, <, <=, ==, != (comparisons); and, or, not (boolean); +, -, *, /, % (arithmetic; % is mathematical modulo). " +
    "Variants &&/||/= are normalised automatically. " +
    "Paths: game.property.<id>, actor.id, actor.seat (1-based seat number, 1 for the first player), actor.property.<id>, " +
    "player.id / player.seat / player.property.<id> (player-filter context or inside an aggregator over players), " +
    "piece.id / piece.property.<id> / piece.typeId / piece.faceValue / piece.faceUp (gamepiece-filter context or inside an aggregator over an inventory), " +
    "piece.row / piece.col (0-based cell of the game- or player-scoped grid holding the piece; an error when it is not on a grid; also target.row, source.row), " +
    "target.property.<id> (only where the context supplies a target piece: the candidate in a gamepiece filter, the piece being updated in an update value; " +
    "aggregators never rebind it, so inside count(...) it is still the candidate), " +
    "input.<id> (input validation, selection filters and effect selector filters inside an action), " +
    "input.<id>.property.<prop> (a property of the piece chosen by a single-piece gamepiece-select input), " +
    "input.<id>.row / input.<id>.col (0-based grid cell of that piece, or of an inventory-position answer), " +
    "cell.row / cell.col / cell.empty / cell.piece.id / cell.piece.property.<id> (inventory-position filters only; " +
    "cell.piece.* on an empty cell is an error, so the compiler rejects an unguarded read: use 'cell.empty or ...' or 'not cell.empty and ...'; cell stays bound inside aggregators). " +
    "Inventories (game.inventory.<id>, actor.inventory.<id>, player.inventory.<id>) are collections: " +
    "use them only inside aggregators, never with a '.count' suffix. " +
    "Aggregators take a collection ('players' or an inventory path) and an optional per-item " +
    "expression in which the item is 'player' or 'piece': count(c), count(c, expr), sum(c, expr), " +
    "all(c, expr), any(c, expr). if(cond, a, b) chooses between two values. " +
    "abs(x) is the absolute value; min(a, b, ...) and max(a, b, ...) take two or more numbers. " +
    "distance(from, to, mode), reachable(from, to, steps, mode, pass) and pathLength(from, to, mode, pass) measure and search a grid: " +
    "from/to are cell, piece, target, source or input.<id>; mode is the literal \"orthogonal\" or \"any\"; pass is tested for each cell a path goes through, with cell bound to it.",
);

export type ConditionExpression = z.infer<typeof ConditionExpressionSchema>;

// ---------------------------------------------------------------------------
// Identifier
// ---------------------------------------------------------------------------

/**
 * All user-defined IDs (effects, actions, inventories, gamepiece types, state
 * properties, flow nodes, roles, catalog piece IDs) must be camelCase to ensure
 * they parse unambiguously in condition expressions (hyphens are subtraction operators).
 *
 * @example
 * Valid: `currentBid`, `dealDice`, `playerCup`, `roundWinner`
 * Invalid: `current-bid`, `deal-dice`, `player-cup`, `round-winner`
 */
export const IdentifierSchema = z
  .string()
  .regex(
    /^[a-zA-Z][a-zA-Z0-9]*$/,
    "must be camelCase — letters and digits only, starting with a letter (no hyphens, underscores, or spaces)",
  );
export type Identifier = z.infer<typeof IdentifierSchema>;

// ---------------------------------------------------------------------------
// Property value types
// ---------------------------------------------------------------------------

/**
 * The set of value types available for properties (gamepiece, game state, player state).
 *
 * @example
 * ```yaml
 * { kind: number, min: 0, max: 10 }       # bounded number
 * { kind: number, integer: false }         # unbounded float (rare)
 * { kind: enum, values: [red, green] }  # enumeration
 * { kind: boolean }                     # true/false flag
 * { kind: string }                      # free text
 * { kind: player-id }                  # ref: a player in the game
 * { kind: player-role-id }             # ref: a role defined in the players module
 * { kind: gamepiece-id }               # ref: a gamepiece instance
 * ```
 * player-id / player-role-id / gamepiece-id are entity references — stored as string IDs
 * at runtime and validated by the engine on every set-state write.
 */
export const PropertyTypeSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("number"),
    min: z.number().optional().describe("Inclusive minimum value, if constrained"),
    max: z.number().optional().describe("Inclusive maximum value, if constrained"),
    integer: z.boolean().optional().describe("If true, only whole numbers are accepted. Defaults to true."),
  }),
  z.strictObject({
    kind: z.literal("string"),
  }),
  z.strictObject({
    kind: z.literal("boolean"),
  }),
  z.strictObject({
    kind: z.literal("enum"),
    values: z
      .array(z.string())
      .min(2)
      .describe("The exhaustive set of allowed string values"),
  }),
  z.strictObject({
    kind: z.literal("player-id"),
  }).describe(
    "A reference to a player. Stored as a string player ID. " +
      "The engine validates that the written value is a known player at runtime.",
  ),
  z.strictObject({
    kind: z.literal("player-role-id"),
  }).describe(
    "A reference to a player role defined in the players module. " +
      "The engine validates that the written value is a known role when roles are configured.",
  ),
  z.strictObject({
    kind: z.literal("gamepiece-id"),
  }).describe(
    "A reference to a gamepiece instance. Stored as a string piece ID. " +
      "The engine validates that the written value is a known gamepiece at runtime.",
  ),
]).describe(
  "The type of a property. Determines what values are valid and what operations the " +
    "effect vocabulary can apply.",
);

export type PropertyType = z.infer<typeof PropertyTypeSchema>;

/**
 * A structured reference to a per-player state value, used to rank players
 * (ranked turn order, highest/lowest player selectors).
 * Two kinds: a named property on the player, or a count of items in a player's inventory.
 *
 * @example
 * ```yaml
 * { playerProperty: gold }
 * { playerInventory: hand }
 * { playerInventory: hand, ofType: goldCoin }
 * ```
 */
export const PlayerStateRefSchema = z
  .union([
    z
      .strictObject({
        playerProperty: z
          .string()
          .describe(
            "ID of a property on the player gamepiece. " +
              "Forward reference to a mutable property defined on the player type in gamepiece-types.",
          ),
      })
      .describe("Rank players by a named property value on each player."),
    z
      .strictObject({
        playerInventory: z
          .string()
          .describe(
            "ID of a player-scoped inventory. " +
              "Forward reference to an inventory with scope: player in the inventories module.",
          ),
        ofType: z
          .string()
          .optional()
          .describe(
            "If provided, only count pieces of this gamepiece type ID within the inventory. " +
              "Omit to count all pieces regardless of type.",
          ),
      })
      .describe("Rank players by the number of pieces in a named inventory, optionally filtered by type."),
  ])
  .describe(
    "A structured reference to a per-player state value. " +
      "Evaluated per player when the turn order or selector is resolved. " +
      "Use 'playerProperty' for a scalar value, 'playerInventory' for an inventory count.",
  );

const OffsetField = {
  offset: z.number().int().min(1).optional().describe(
    "Step this many non-eliminated players past the selected player in turn direction. " +
      "offset: 1 = the player to the selected player's left (e.g. dealer's left). " +
      "Not supported by the compiler yet.",
  ),
};

/**
 * Selects exactly one player. Used by turn startingPlayer and actor { player }.
 *
 * @example
 * ```yaml
 * startingPlayer: first
 * startingPlayer: { stateRef: game.property.roundLoser }
 * startingPlayer: { role: dealer, offset: 1 }
 * startingPlayer: { where: "count(player.inventory.firstPlayerMarker) > 0" }
 * startingPlayer: { lowest: { playerProperty: coins } }
 * ```
 */
export const PlayerSelectorSchema = z
  .union([
    z.literal("first").describe(
      "Seat 1. The compiler supports it only as a turn order's startingPlayer, " +
        "not as actor { player }.",
    ),
    z.literal("random").describe("A random non-eliminated player. Not supported by the compiler yet."),
    z.strictObject({ stateRef: z.string(), ...OffsetField }).describe(
      "The player whose ID is stored at this game property (e.g. game.property.roundLoser). " +
        "If that player is eliminated, the next non-eliminated player in turn direction is used. " +
        "Empty value = seat 1.",
    ),
    z.strictObject({ role: z.string(), ...OffsetField }).describe(
      "The first non-eliminated player in seat order holding this role. Not supported by the compiler yet.",
    ),
    z.strictObject({ where: ConditionExpressionSchema, ...OffsetField }).describe(
      "The first non-eliminated player in seat order for whom this expression is true, " +
        "with the candidate bound as `player`. Example: \"count(player.inventory.firstPlayerMarker) > 0\". " +
        "Not supported by the compiler yet.",
    ),
    z.strictObject({ highest: PlayerStateRefSchema, ...OffsetField }).describe(
      "The non-eliminated player with the highest value; ties go to the earliest seat. " +
        "Not supported by the compiler yet.",
    ),
    z.strictObject({ lowest: PlayerStateRefSchema, ...OffsetField }).describe(
      "The non-eliminated player with the lowest value; ties go to the earliest seat. " +
        "Not supported by the compiler yet.",
    ),
  ])
  .describe("Selects exactly one player. Falls back to seat 1 when nothing matches. Eliminated players are never selected.");

export type PlayerSelector = z.infer<typeof PlayerSelectorSchema>;

// ---------------------------------------------------------------------------
// Keyed union
// ---------------------------------------------------------------------------

/**
 * A union whose branch is chosen by which key the object has (e.g. `input`, `effect`,
 * `effectRef`). Exactly one key must be present. Unlike z.union, validation errors come
 * only from the chosen branch, so they name the actual bad field.
 */
// Metadata is typed `unknown`: a `Record<string, ZodType>` makes `add` fail with TS2589.
const keyedUnionRegistry = z.registry<{ keyedBranches: unknown }>();

/** The branches of a `keyedUnion` schema, also for `.describe()` copies of it. */
export function keyedBranchesOf(schema: z.ZodType): Record<string, z.ZodType> | undefined {
  return keyedUnionRegistry.get(schema)?.keyedBranches as Record<string, z.ZodType> | undefined;
}

export function keyedUnion<B extends Record<string, z.ZodType>>(branches: B) {
  const keys = Object.keys(branches);
  const schema = z.unknown().transform((value, ctx): z.output<B[keyof B]> => {
    const present =
      value !== null && typeof value === "object" && !Array.isArray(value)
        ? keys.filter((k) => k in value)
        : [];
    if (present.length !== 1) {
      ctx.addIssue({
        code: "custom",
        message:
          present.length === 0
            ? `Expected an object with one of: ${keys.join(", ")}`
            : `Expected only one of ${keys.join(", ")}; found ${present.join(", ")}`,
      });
      return z.NEVER;
    }
    const result = branches[present[0]].safeParse(value);
    if (!result.success) {
      for (const issue of result.error.issues) ctx.addIssue(issue as Parameters<typeof ctx.addIssue>[0] & object);
      return z.NEVER;
    }
    return result.data as z.output<B[keyof B]>;
  });
  keyedUnionRegistry.add(schema, { keyedBranches: branches });
  return schema;
}