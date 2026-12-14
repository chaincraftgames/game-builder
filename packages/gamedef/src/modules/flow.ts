/**
 * Flow Module Schema
 *
 * Depends on: effects (EffectCallsSchema), common (ConditionExpressionSchema).
 * Referenced by: the engine (executes the game loop), actions (interrupt/subflow IDs).
 *
 * The flow module is the game's structural skeleton — it declares HOW the game
 * progresses, not what individual actions do.
 *
 * Nodes compose recursively. The AI picks from a small vocabulary of named
 * pattern nodes rather than implementing a state machine:
 * - `loop` — sequential children that repeat until an exit condition
 * - `turn` — one player (or cycle of players) takes a turn
 * - `simultaneous` — all actors submit independently, revealed together
 *
 * Interrupt windows can be attached to any node. A window is active whenever
 * its containing node is active — root-level windows fire throughout the game;
 * windows on a specific turn or simultaneous node fire only during that node.
 *
 * Key design decisions:
 * - Flow declares STRUCTURE (who acts, when, in what order). Actions and effects
 *   declare CONTENT (what the player does, how state changes).
 * - Turn grammar (sequence/choice/repeat) is the leaf level — what ONE player does
 *   within their turn. If other players can observe/react to individual steps,
 *   it belongs in the flow tree instead.
 * - Node `id` is optional but required when the node is referenced by action
 *   `availableInSubflows` fields. Assign an `id` to any node you want to name.
 * - `hooks` (onEnter/onComplete) let the flow trigger effects at structural
 *   boundaries — e.g., deal cards at round start, reveal roles at phase end.
 *   **The root loop's `onEnter` hooks are the idiomatic location for game setup:**
 *   shuffle the deck, distribute cards, place pieces on the board. All catalog
 *   pieces start in the system inventory `game:unassigned`; onEnter effects move
 *   them into their starting inventories before the first turn begins.
 *   Per-round or per-phase setup (replenish a market row, reset a board section)
 *   goes in the corresponding child loop's onEnter hooks, which run at the start of
 *   every iteration of that loop. A loop's onComplete runs once, when it exits.
 * - `turn` nodes also take `onTurnStart` / `onTurnEnd`, which run once per acting
 *   player with that player bound as `actor` — per-player upkeep such as refilling
 *   a resource at the start of each player's own turn.
 * - A turn ends when its grammar completes; no end-turn or pass action is needed.
 *   `passable: true` on a choice makes one action optional. A repeat with
 *   `count: until-pass` lets the player act any number of times, then pass:
 *   ```yaml
 *   grammar:
 *     kind: repeat
 *     count: until-pass
 *     body:
 *       kind: choice
 *       options:
 *         - { kind: action, ref: playCard }
 *         - { kind: action, ref: attack }
 *   ```
 * - Interrupt windows are the correct home for reactive/cancel mechanics.
 *   The action's `interrupt[]` field declares eligibility; the window declares
 *   the trigger, timing, and which players can respond.
 *
 * **Multi-phase games (count: 1 pattern):**
 * When a game has distinct sequential phases (e.g., exploration then escape,
 * setup then main game), use a `kind: game` root with child loops —
 * one per phase. The root runs its children once in order; each child loops
 * internally until its own exit condition.
 * Example: Betrayal at House on the Hill — haunt triggers mid-exploration, then
 * survivors and traitor play separate escape loops.
 * ```yaml
 * root:
 *   kind: game
 *   children:
 *     - kind: loop
 *       id: exploration
 *       endCondition: "game.property.hauntTriggered == true"
 *       checkAfter: turn              # exit right after the triggering turn
 *       children: [...]
 *     - kind: loop
 *       id: escape
 *       endCondition: "game.property.gameOver == true"
 *       children: [...]
 * ```
 *
 * **When endCondition is checked (checkAfter):**
 * - `iteration` (default): after every child has run. The current round always
 *   finishes. No actor is bound — `actor.*` paths are invalid.
 * - `turn`: after each player's turn in any turn node inside the loop, with that
 *   player bound as `actor`. Remaining seats do not act; inner nodes' onComplete
 *   hooks still fire on the way out. Use for "game ends when a player hits 0 life".
 *
 * **Final-round pattern (finalRound: true, requires checkAfter: turn):**
 * When a player's turn ends with the endCondition true, every other player gets
 * one more turn: the loop exits when turn order comes back to the triggering
 * player. The condition is not re-evaluated during the final round.
 *
 * **Ending the game vs. deciding the winner — always declare BOTH:**
 * - A loop `endCondition`/`count` decides WHEN the game stops. It never picks a winner.
 * - Root `winConditions` decide WHO won. They run once after the root completes;
 *   there is no turn in progress, so `actor.*` is meaningless there. Rules are
 *   evaluated once per player with that player bound as `player.*`.
 * - An endCondition without winConditions ends the game with no winners.
 * Common pairings:
 *   Last player standing:
 *     endCondition: "count(players, not player.property.eliminated) <= 1"
 *     winConditions: [{ rule: condition, condition: "not player.property.eliminated" }]
 *   First to N points, others get one more turn, highest wins:
 *     checkAfter: turn, finalRound: true, endCondition: "actor.property.score >= N"
 *     winConditions: [{ rule: ranking, property: player.property.score }]
 *   Fixed rounds, highest wins:
 *     count: N
 *     winConditions: [{ rule: ranking, property: player.property.score }]
 *   Deck runs out, objective decides:
 *     endCondition: "count(game.inventory.deck) == 0"
 *     winConditions: [{ rule: condition, condition: "count(player.inventory.escaped) >= 1" }]
 * Player elimination is the built-in `player.property.eliminated` flag (set via
 * set-state). It only removes the player from turn order — it does not end the
 * game or pick a winner; declare those as above.
 * Full pattern catalogue and gaps: gamedef/docs/game-end-patterns.md
 *
 * @example Liar's Dice — game setup in root onEnter, then looping bidding rounds
 * ```yaml
 * root:
 *   kind: game
 *   hooks:
 *     onEnter:                          # game setup — runs once before first turn
 *       - effect: distribute            # give each player 5 dice from game:unassigned
 *         from: { inventory: game:unassigned, select: top, ofType: die }
 *         to: { inventory: playerDiceCup }
 *         count: 5
 *   interruptWindows:
 *     - id: stealResponse
 *       trigger: stealDie
 *       timing: before
 *       eligiblePlayers: all-other
 *       actions: [blockSteal]
 *       timeout: 15000
 *   children:
 *     - kind: loop
 *       endCondition: "count(players, not player.property.eliminated) <= 1"
 *       children:
 *         - kind: turn
 *           actor: all
 *           turnOrder:
 *             kind: seat
 *             direction: clockwise
 *             startingPlayer: { stateRef: game.property.roundLoser }
 *           grammar:
 *             kind: choice
 *             passable: true
 *             options:
 *               - kind: action
 *                 ref: makeBid
 *               - kind: action
 *                 ref: challenge
 * ```
 * @example Werewolf — night, discussion, voting
 * ```yaml
 * root:
 *   kind: game
 *   children:
 *     - kind: loop
 *       endCondition: "game.property.gameOver == true"
 *       children:
 *         - kind: simultaneous
 *           id: night
 *           label: Night Phase
 *           actor: { roles: [villager, mafia] }
 *           grammar:
 *             kind: slot
 *             inventory: roleCard
 *             slot: nightAction
 *             select: all
 *         - kind: simultaneous
 *           id: dayDiscussion
 *           label: Discussion
 *           actor: all
 *           endCondition: until-pass
 *           grammar:
 *             kind: choice
 *             passable: true
 *             options:
 *               - kind: action
 *                 ref: accusePlayer
 *         - kind: simultaneous
 *           id: dayVote
 *           label: Vote
 *           actor: all
 *           grammar:
 *             kind: action
 *             ref: voteEliminate
 *           hooks:
 *             onComplete:
 *               - effectRef: revealEliminated
 *               - effectRef: removeEliminated
 * ```
 */

import { z } from "zod";
import { EffectCallsSchema } from "#gamedef/modules/effects.js";
import {
  ConditionExpressionSchema,
  IdentifierSchema,
  IntRangeSchema,
  PlayerSelectorSchema,
  PlayerStateRefSchema,
} from "#gamedef/modules/common.js";

// ---------------------------------------------------------------------------
// Flow hooks (effects triggered at structural boundaries)
// ---------------------------------------------------------------------------

export const FlowHooksSchema = z
  .strictObject({
    onEnter: EffectCallsSchema.optional().describe(
      "Effects executed when this flow node is entered. On a loop that is the start of EVERY " +
        "iteration (each round), not once for the loop; a turn node inside a loop is entered once per " +
        "iteration. Only the game root is entered once, so one-time game setup (deal cards, assign " +
        "roles) belongs in the game root's onEnter. Use a loop's onEnter for start-of-round work.",
    ),
    onComplete: EffectCallsSchema.optional().describe(
      "Effects executed when this flow node completes. On a loop this runs once, when the loop " +
        "exits, not at the end of each iteration. " +
        "Use for teardown or scoring: reveal cards, move pieces to discard, award points.",
    ),
  })
  .describe("Lifecycle effect hooks for a flow node.");

/** Turn nodes add per-player hooks; the actor is bound, unlike onEnter/onComplete. */
export const TurnHooksSchema = FlowHooksSchema.extend({
  onTurnStart: EffectCallsSchema.optional().describe(
    "Effects run for each acting player when their turn begins in this node, before their first " +
      "prompt. The acting player is bound as `actor`, so `actor.*` paths, `target: actor` and " +
      "moves to `actor` inventories work as in actions. Runs once per player turn, not once per " +
      "action. Use for per-player upkeep: refill mana, ready units, draw a card.",
  ),
  onTurnEnd: EffectCallsSchema.optional().describe(
    "Effects run for each acting player when their turn in this node completes. The acting " +
      "player is bound as `actor`. Runs before the loop's `checkAfter: turn` end condition is " +
      "checked, so its effects can end the game. Runs once per player turn, not once per action.",
  ),
}).describe(
  "Lifecycle effect hooks for a turn node. onEnter/onComplete run once for the node with no " +
    "actor; onTurnStart/onTurnEnd run once per acting player with `actor` bound.",
);

// ---------------------------------------------------------------------------
// Turn order (for phases with sequential turns)
// ---------------------------------------------------------------------------

/**
 * Declares the order in which players take turns within a sequential context.
 *
 * Three kinds:
 * - `seat`    — clockwise or counter-clockwise from a configurable starting player.
 *               Starting player can be fixed, random, role-based, or state-determined.
 * - `ranked`  — players sorted by a state property ascending or descending.
 *               E.g., player with most gold goes last; ties broken by seat order.
 * - `explicit`— fixed list of player IDs for games with named seats.
 *
 * @example Clockwise from the player to the left of the dealer
 * ```yaml
 * turnOrder:
 *   kind: seat
 *   direction: clockwise
 *   startingPlayer: { role: dealer, offset: 1 }
 * ```
 * @example Richest player goes last (ascending = poorest first)
 * ```yaml
 * turnOrder:
 *   kind: ranked
 *   by: { playerProperty: gold }
 *   order: ascending
 * ```
 * @example Player with most cards in hand goes first (descending)
 * ```yaml
 * turnOrder:
 *   kind: ranked
 *   by: { playerInventory: hand }
 *   order: descending
 * ```
 * @example Player with most gold coins goes first
 * ```yaml
 * turnOrder:
 *   kind: ranked
 *   by: { playerInventory: hand, ofType: goldCoin }
 *   order: descending
 * ```
 * @example Explicit named seats
 * ```yaml
 * turnOrder:
 *   kind: explicit
 *   players: [north, east, south, west]
 * ```
 */
export const TurnOrderSchema = z
  .discriminatedUnion("kind", [
    z
      .strictObject({
        kind: z.literal("seat"),
        direction: z
          .enum(["clockwise", "counter-clockwise"])
          .describe(
            "Direction around the table after the starting player acts. " +
              "counter-clockwise is not supported by the compiler yet.",
          ),
        startingPlayer: PlayerSelectorSchema.optional().describe(
          "Who acts first. Defaults to seat 1. Evaluated once when the turn node starts; " +
            "later players follow in seat order.",
        ),
      })
      .describe(
        "Seat-order turns: clockwise or counter-clockwise from a configurable starting player. " +
          "The starting player can be fixed, random, role-based, state-determined, or chosen by a " +
          "per-player expression or ranking (see startingPlayer). " +
          "After the starting player acts, the engine follows seat order until all players have acted.",
      ),

    z
      .strictObject({
        kind: z.literal("ranked"),
        by: PlayerStateRefSchema.describe(
          "Per-player state reference used to rank players. " +
            "Evaluated once when the phase begins; order is fixed for the duration.",
        ),
        order: z
          .enum(["ascending", "descending"])
          .describe(
            "'ascending': lowest value acts first. " +
              "'descending': highest value acts first. " +
              "Ties broken by current seat order (clockwise from seat 1).",
          ),
      })
      .describe(
        "Players ordered by a per-player state value. " +
          "Use for auction results, bidding order, score-based priority, etc. " +
          "Not supported by the compiler yet.",
      ),

    z
      .strictObject({
        kind: z.literal("explicit"),
        players: z
          .array(z.string())
          .min(2)
          .describe(
            "Ordered list of player IDs. Use for games with named, fixed seats (e.g., bridge: north/east/south/west).",
          ),
      })
      .describe(
        "Fixed explicit turn order. The same list is used every round. " +
          "Use for games with named seats or a permanently fixed player sequence. " +
          "Not supported by the compiler yet.",
      ),
  ])
  .describe(
    "Turn order within a sequential phase. " +
      "Three kinds: 'seat' (cw/ccw with configurable start), " +
      "'ranked' (ordered by a player state value), " +
      "'explicit' (fixed list of player IDs).",
  );

// ---------------------------------------------------------------------------
// Actor specification (who acts in a turn or simultaneous node)
// ---------------------------------------------------------------------------

export const ActorSpecSchema = z
  .union([
    z
      .literal("all")
      .describe("Every non-eliminated player participates (regardless of role)."),
    z
      .strictObject({
        roles: z
          .array(z.string())
          .min(1)
          .describe(
            "Only players holding at least one of these role IDs participate. " +
              "Forward references to role IDs defined in the players module. " +
              "Use when a phase is restricted to a subset of players by role — " +
              "e.g., { roles: [principal-investigator, investigator] } excludes the moderator.",
          ),
      })
      .describe(
        "Only players holding at least one of the listed roles act in this node. " +
          "Not supported by the compiler yet.",
      ),
    z
      .strictObject({
        where: ConditionExpressionSchema.describe(
          "Per-player infix expression with the candidate bound as `player`. " +
            "Re-evaluated before each turn, so a player who stops matching mid-node " +
            "(e.g. folds) gets no further turns. Example: \"not player.property.folded\". " +
            "For temporary exclusion use your own property — player.property.eliminated " +
            "means out of the game and affects end conditions.",
        ),
      })
      .describe(
        "Only players for whom the expression is true act in this node. " +
          "Not supported by the compiler yet.",
      ),
    z
      .strictObject({
        player: PlayerSelectorSchema.describe(
          "Selects the single acting player. " +
            "Example: { stateRef: game.property.roundLoser }.",
        ),
      })
      .describe(
        "Exactly one player acts, chosen by the selector. Do not combine with turnOrder.",
      ),
  ])
  .describe(
    "Which players participate in this node. Eliminated players never participate. " +
      "The order in which participants act is set by turnOrder.",
  );

// ---------------------------------------------------------------------------
// Turn grammar (recursive — what one player does within their turn)
// ---------------------------------------------------------------------------

/**
 * A single node in the turn grammar — the composable primitives describing what
 * one player does on their turn. Recursive via z.lazy().
 *
 * Heuristic for grammar vs. flow: if other players can observe or react to
 * individual iterations of a loop, it belongs in the flow tree. If entirely
 * local to one player's turn, it belongs here.
 *
 * @example Bid OR challenge (choice)
 * ```yaml
 * kind: choice
 * options:
 *   - kind: action
 *     ref: makeBid
 *   - kind: action
 *     ref: challenge
 * ```
 * @example Draw then play up to 3 cards (sequence + repeat with range; NOT supported by the compiler yet:
 * a sequence step must be an action, so use a repeat over a choice with preconditions instead)
 * ```yaml
 * kind: sequence
 * steps:
 *   - kind: action
 *     ref: drawCard
 *   - kind: repeat
 *     count:
 *       max: 3
 *     body:
 *       kind: choice
 *       passable: true
 *       options:
 *         - kind: action
 *           ref: playCard
 * ```
 * @example Skip a step when its action is unavailable (optional sequence step)
 * ```yaml
 * kind: sequence
 * steps:
 *   - kind: action
 *     ref: attack
 *   - kind: action
 *     ref: collectLoot  # preconditions: the attack defeated its target
 *     optional: true
 * ```
 * @example Activate any matching slot on pieces in hand
 * ```yaml
 * kind: slot
 * inventory: playerHand
 * slot: cardAbility
 * select: any
 * ```
 */
export const TurnGrammarNodeSchema: z.ZodType<TurnGrammarNode> = z.lazy(() =>
  z
    .discriminatedUnion("kind", [
      // --- action: take a specific named action ---
      z
        .strictObject({
          kind: z.literal("action"),
          ref: z
            .string()
            .describe(
              "ID of the action to take. Forward reference to the actions module.",
            ),
          optional: z
            .boolean()
            .optional()
            .describe(
              "Sequence steps only. Skip this step when the action is unavailable (its `preconditions` " +
                "are false or its first input has no valid answer). The game state decides, not the " +
                "player: whenever the action is available the step runs (an action with no inputs runs " +
                "without prompting) and the player cannot decline it. Use for steps that happen only " +
                "when a condition holds, e.g. collect loot only if the attack defeated its target. " +
                "To let the player choose whether to act, use a choice with `passable: true` instead.",
            ),
        })
        .describe("Take a specific named action."),

      // --- slot: activate gamepiece action slots ---
      z
        .strictObject({
          kind: z.literal("slot"),
          inventory: z
            .string()
            .describe(
              "Inventory containing the pieces whose slots are offered. " +
                "Forward reference to an inventory ID.",
            ),
          slot: z
            .string()
            .describe(
              "Slot ID to activate on matching pieces. " +
                "Forward reference to an actionSlots[] or mechanic-generated slot ID on the piece type. " +
                "Namespaced if mechanic-generated (e.g., 'mygame:energy-ability').",
            ),
          ofType: z
            .string()
            .optional()
            .describe(
              "If provided, only pieces of this gamepiece type ID are considered. " +
                "Narrows the selection within the inventory.",
            ),
          select: z
            .union([
              z
                .literal("all")
                .describe("Player MUST activate every matching piece's slot."),
              z
                .literal("any")
                .describe(
                  "Player MAY activate any subset of matching pieces' slots, including none. " +
                    "Covers 'play cards from hand' patterns.",
                ),
              IntRangeSchema.describe(
                "Player must activate a number of pieces' slots within this inclusive range. " +
                  "{ min: 2, max: 2 } = exactly 2. { max: 3 } = up to 3. { min: 1 } = at least 1.",
              ),
            ])
            .describe(
              "How many pieces' slots the player must or may activate.",
            ),
        })
        .describe(
          "Offer the player activation of a named slot on gamepieces in an inventory. " +
            "Used for card-play, ability activation, and gamepiece-bound actions. " +
            "Not supported by the compiler yet.",
        ),

      // --- sequence: ordered steps, all taken ---
      z
        .strictObject({
          kind: z.literal("sequence"),
          steps: z
            .array(TurnGrammarNodeSchema)
            .min(2)
            .describe(
              "Ordered steps. Each step must be completed before the next begins. " +
                "The compiler supports only `kind: action` steps for now.",
            ),
        })
        .describe(
          "Ordered list of grammar steps, all of which must be taken in order, except steps marked " +
            "`optional: true`, which are skipped when their action is unavailable. " +
            "Use for mandatory multi-part turns (draw then play, move then attack).",
        ),

      // --- choice: pick one (or pick N) from options ---
      z
        .strictObject({
          kind: z.literal("choice"),
          options: z
            .array(TurnGrammarNodeSchema)
            .min(1)
            .describe(
              "Available options the player may choose from. " +
                "The compiler supports only `kind: action` options for now.",
            ),
          pick: z
            .number()
            .int()
            .min(1)
            .optional()
            .describe(
              "Number of options the player must pick. Defaults to 1. " +
                "Set to 2+ for 'choose two actions' patterns. " +
                "Values above 1 are not supported by the compiler yet.",
            ),
          passable: z
            .boolean()
            .optional()
            .describe(
              "If true, the player may pass instead of choosing an option. Passing takes no action " +
                "and moves on; if this choice is the whole grammar, it ends the turn. " +
                "Use for optional turns (play a card or skip). Do not define an end-turn or pass " +
                "action for this.",
            ),
        })
        .describe(
          "Player picks one (or 'pick') from the available options. " +
            "Set passable: true to offer an implicit pass/skip option.",
        ),

      // --- repeat: N times, until a rule holds, or until-pass ---
      z
        .strictObject({
          kind: z.literal("repeat"),
          body: TurnGrammarNodeSchema.describe(
            "The grammar node to repeat. A repeat nested inside a repeat is not supported by the compiler yet.",
          ),
          count: z
            .union([
              z
                .number()
                .int()
                .min(1)
                .describe("Repeat exactly this many times."),
              IntRangeSchema.describe(
                "Repeat a variable number of times within this inclusive range. " +
                  "{ max: 3 } = up to 3 times. { min: 1, max: 3 } = between 1 and 3 times. " +
                  "The body should include a pass option when max > min.",
              ),
              z
                .strictObject({
                  until: ConditionExpressionSchema.describe(
                    "Infix expression; the repeat ends when it is true.",
                  ),
                  max: z
                    .number()
                    .int()
                    .min(1)
                    .optional()
                    .describe(
                      "Upper bound on iterations; ends the repeat even if 'until' is false.",
                    ),
                })
                .describe(
                  "Repeat while a rule holds. 'until' is checked after each iteration, once the " +
                    "action's effects have run, with the acting player bound as `actor` " +
                    "(e.g. \"actor.property.acted >= 3\"). The body always runs at least once and " +
                    "the player cannot pass. Only valid on a turn's top-level grammar node.",
                ),
              z
                .literal("until-pass")
                .describe(
                  "Repeat until the player passes: the player takes any number of actions, then " +
                    "passes to stop (ending the turn if this repeat is the whole grammar). Pass is " +
                    "offered before every iteration, including the first, so the body needs no " +
                    "`passable`. This is how a player ends an open-ended turn; do not define an " +
                    "end-turn action.",
                ),
            ])
            .describe(
              "How many times to repeat: exact count, inclusive range, { until, max? } (rule-driven), or 'until-pass'.",
            ),
        })
        .describe(
          "Repeat a grammar node a fixed number of times, until a rule holds, or until the player passes. " +
            "For 'act as often as you like, then end the turn', use count: 'until-pass' with a choice body. " +
            "For 'keep acting while a rule says so' turns, use count: { until: <expression> }.",
        ),
    ])
    .describe(
      "A composable turn grammar node. Describes what one player does within their turn. " +
        "Nodes compose recursively: a choice can contain sequences, sequences can contain repeats, etc. " +
        "The turn ends when the grammar completes. Ending the turn is not an action: to let the " +
        "player skip or stop, use `passable: true` on a choice (one optional action) or a repeat with " +
        "`count: until-pass` (any number of actions, then pass). Per-player end-of-turn effects go in " +
        "the turn node's `onTurnEnd` hook. Define a pass action only when passing changes game state " +
        "(e.g. sets a flag that a loop endCondition reads).",
    ),
);

// TypeScript type (needed for recursive z.ZodType annotation above)
export type TurnGrammarNode =
  | { kind: "action"; ref: string; optional?: boolean }
  | {
      kind: "slot";
      inventory: string;
      slot: string;
      ofType?: string;
      select: "all" | "any" | { min?: number; max?: number };
    }
  | { kind: "sequence"; steps: TurnGrammarNode[] }
  | {
      kind: "choice";
      options: TurnGrammarNode[];
      pick?: number;
      passable?: boolean;
    }
  | {
      kind: "repeat";
      body: TurnGrammarNode;
      count:
        | number
        | { min?: number; max?: number }
        | { until: string; max?: number }
        | "until-pass";
    };

// "until-pass": end when all eligible players have consecutively passed
export const FlowEndConditionSchema = z.union([
  ConditionExpressionSchema,
  z
    .literal("until-pass")
    .describe(
      "End when all eligible players have consecutively passed. " +
        "Each turn grammar should include passable choices so players can signal pass. " +
        "Not supported by the compiler yet.",
    ),
]);

// ---------------------------------------------------------------------------
// Flow tree nodes (recursive)
// ---------------------------------------------------------------------------

/**
 * A flow tree node — the structural units of the game loop. Recursive via z.lazy().
 *
 * Three kinds:
 * - `loop`         — sequential children, repeating until count or endCondition. The root
 *                    must be a loop. Nest loops for sub-rounds, phases, etc.
 * - `turn`         — participating players take turns one at a time, in turnOrder.
 * - `simultaneous` — all actors submit independently; outcomes revealed together.
 *
 * All kinds accept `id?`, `label?`, `interruptWindows?`, and `hooks?`.
 * `interruptWindows` on a node are active only while that node is executing.
 * Windows on an outer loop are active throughout all its children.
 */
export const FlowNodeSchema: z.ZodType<FlowNode> = z.lazy(() =>
  z
    .discriminatedUnion("kind", [
      // --- loop ---
      z
        .strictObject({
          kind: z.literal("loop"),
          id: z
            .string()
            .optional()
            .describe(
              "Optional unique identifier. Set when referenced by action 'availableInSubflows'.",
            ),
          label: z
            .string()
            .optional()
            .describe("Human-readable name shown in the UI."),
          count: z
            .number()
            .int()
            .min(1)
            .optional()
            .describe(
              "Repeat exactly this many times then exit. " +
                "Use for fixed-round games: count: 5 = play 5 rounds. " +
                "Exclusive with 'endCondition'.",
            ),
          endCondition: FlowEndConditionSchema.optional().describe(
            "Infix expression; the loop exits when true. When it is evaluated is set by 'checkAfter'. " +
              "Paths: game.property.<id>, count(game.inventory.<id>); actor.property.<id> only with checkAfter: turn. " +
              "Or 'until-pass' to exit when all players consecutively pass " +
              "(not supported by the compiler yet). " +
              "Exclusive with 'count'. Example: 'count(game.inventory.deck) == 0'. " +
              "See `chaincraft docs guide game-end`.",
          ),
          checkAfter: z
            .enum(["iteration", "turn"])
            .optional()
            .describe(
              "When endCondition is evaluated. 'iteration' (default): after all children finish, so the " +
                "round always completes; no actor is bound. 'turn': after each player's turn in any turn " +
                "node inside this loop, with that player bound as 'actor'; the loop exits at once, so " +
                "later seats do not act. Use for elimination/instant-win games.",
            ),
          finalRound: z
            .boolean()
            .optional()
            .describe(
              "When a player's turn ends with endCondition true, every other player gets one " +
                "more turn; the loop exits when turn order returns to the triggering player. " +
                "For 'first to 50 points triggers the final round'. " +
                "Requires endCondition with checkAfter: turn. Defaults to false.",
            ),
          writeIterationTo: z
            .string()
            .optional()
            .describe(
              "Dot-path to a game integer property (e.g. 'game.property.currentRound'). " +
                "The engine writes the current 1-based iteration number to it at the start of " +
                "each iteration. Forward reference to a property declared in the state module.",
            ),
          children: z
            .array(FlowNodeSchema)
            .min(1)
            .describe(
              "Ordered list of flow nodes executed each iteration. " +
                "Can be any mix of loop, turn, and simultaneous nodes.",
            ),
          interruptWindows: z
            .array(InterruptWindowSchema)
            .optional()
            .describe(
              "Interrupt/reaction windows active during this loop and all its children. " +
                "Inherited by child nodes — outer windows fire throughout; inner windows fire only " +
                "while their containing node is active. Not supported by the compiler yet.",
            ),
          hooks: FlowHooksSchema.optional(),
        })
        .describe(
          "A repeating structural container. Executes children in order, then loops. " +
            "Use for rounds, phases, or any repeating structure. " +
            "Must provide exactly one of 'count' (fixed iterations) or 'endCondition' (state-based exit). " +
            "For distinct sequential phases, put one child loop per phase under the game root, " +
            "each with its own endCondition.",
        ),

      // --- turn ---
      z
        .strictObject({
          kind: z.literal("turn"),
          id: IdentifierSchema.optional().describe(
            "Optional identifier. Set when referenced by 'availableInSubflows'.",
          ),
          label: z
            .string()
            .optional()
            .describe("Human-readable name shown in the UI."),
          actor: ActorSpecSchema,
          turnOrder: TurnOrderSchema.optional().describe(
            "Order in which participating players take turns. " +
              "Defaults to clockwise seat order from seat 1. Not allowed with actor { player }.",
          ),
          grammar: TurnGrammarNodeSchema.describe(
            "What the acting player does on their turn. Compose sequence/choice/repeat as needed. " +
              "The turn ends when the grammar completes; do not define an end-turn or pass action. " +
              "To let the player stop early, use `passable: true` on a choice or " +
              "`count: until-pass` on a repeat.",
          ),
          timeLimit: z
            .number()
            .int()
            .min(0)
            .optional()
            .describe(
              "Time limit in milliseconds per turn. Engine enforces auto-pass on timeout. " +
                "Not supported by the compiler yet.",
            ),
          interruptWindows: z
            .array(InterruptWindowSchema)
            .optional()
            .describe(
              "Interrupt/reaction windows active only during this turn node. " +
                "Use for windows that should only be available during a specific named turn. " +
                "Not supported by the compiler yet.",
            ),
          hooks: TurnHooksSchema.optional(),
        })
        .describe(
          "Participating players take turns one at a time in turnOrder, each running the grammar once. " +
            "Use actor { player } for a turn taken by exactly one player. " +
            "The actor takes actions according to the grammar.",
        ),

      // --- simultaneous ---
      z
        .strictObject({
          kind: z.literal("simultaneous"),
          id: IdentifierSchema.optional().describe(
            "Optional identifier. Set when referenced by 'availableInSubflows'.",
          ),
          label: z
            .string()
            .optional()
            .describe("Human-readable name shown in the UI."),
          actor: ActorSpecSchema.describe("Which player(s) participate."),
          grammar: TurnGrammarNodeSchema.describe(
            "What each actor does, independently and without seeing the others' choices; " +
              "outcomes stay hidden until all actors submit, then are revealed together. " +
              "CONSTRAINT: every effect reachable from this grammar may target only the acting " +
              "player's own state (own properties, inventories, gamepieces). Shared or other players' " +
              "state belongs in the node's onEnter/onComplete hooks. " +
              "RNG here is limited to player-local entropy (shuffling own inventory, rolling own dice). " +
              "See `chaincraft docs guide flow`.",
          ),
          endCondition: FlowEndConditionSchema.optional().describe(
            "Exit condition. Infix expression over game state, or 'until-pass' (exit when all actors pass). " +
              "Example: 'any(players, player.property.ready == true)'. " +
              "Useful for open-ended simultaneous phases like a ready-check or open-market.",
          ),
          timeLimit: z
            .number()
            .int()
            .min(0)
            .optional()
            .describe(
              "Per-actor time limit in milliseconds. Engine auto-submits pass on timeout. " +
                "Not supported by the compiler yet.",
            ),
          interruptWindows: z
            .array(InterruptWindowSchema)
            .optional()
            .describe(
              "Interrupt/reaction windows active only during this simultaneous node. " +
                "Not supported by the compiler yet.",
            ),
          hooks: FlowHooksSchema.optional(),
        })
        .describe(
          "All actors submit simultaneously and independently, then outcomes are revealed together. " +
            "Use for blind bidding, rock-paper-scissors, simultaneous night actions, or ready-checks. " +
            "Passive/reactive effects are disabled during the phase. " +
            "Not supported by the compiler yet.",
        ),
    ])
    .describe("A flow tree node. Three kinds: loop, turn, simultaneous."),
);

// TypeScript type (needed for recursive z.ZodType annotation above)
export type FlowNode =
  | {
      kind: "loop";
      id?: string;
      label?: string;
      count?: number;
      endCondition?: unknown;
      checkAfter?: "iteration" | "turn";
      finalRound?: boolean;
      writeIterationTo?: string;
      children: FlowNode[];
      interruptWindows?: unknown[];
      hooks?: _FlowHooks;
    }
  | {
      kind: "turn";
      id?: string;
      label?: string;
      actor: ActorSpec;
      turnOrder?: TurnOrder;
      grammar: TurnGrammarNode;
      timeLimit?: number;
      interruptWindows?: unknown[];
      hooks?: _TurnHooks;
    }
  | {
      kind: "simultaneous";
      id?: string;
      label?: string;
      actor: ActorSpec;
      grammar: TurnGrammarNode;
      endCondition?: unknown;
      timeLimit?: number;
      interruptWindows?: unknown[];
      hooks?: _FlowHooks;
    };

// ---------------------------------------------------------------------------
// Interrupt window (orthogonal event layer)
// ---------------------------------------------------------------------------

/**
 * An interrupt window opens when a named effect fires and gives eligible players
 * a chance to act before or after normal flow resumes. Attached directly to flow nodes
 * (loop, turn, simultaneous) — active only while that node is executing.
 * Outer node windows are inherited by all children.
 *
 * @example Counter-spell on a specific turn (scoped to the attack turn only)
 * ```yaml
 * kind: turn
 * id: attackTurn
 * actor: all
 * grammar: { kind: action, ref: attack }
 * interruptWindows:
 *   - id: counterSpell
 *     trigger: dealDamage
 *     timing: before
 *     eligiblePlayers: all-other
 *     actions: [counterSpell]
 *     timeout: 10000
 * ```
 * @example Reaction window active throughout the whole game (on root loop)
 * ```yaml
 * kind: loop
 * endCondition: "game.property.gameOver == true"
 * interruptWindows:
 *   - id: healResponse
 *     trigger: takeDamage
 *     timing: after
 *     eligiblePlayers: { roles: [healer] }
 *     actions: [resilience]
 * children: ...
 * ```
 */
export const InterruptWindowSchema = z
  .strictObject({
    id: z
      .string()
      .describe(
        "Unique identifier for this interrupt window. " +
          "Referenced by action 'interrupt[]' fields to declare eligibility.",
      ),
    trigger: z
      .string()
      .describe(
        "Named effect ID that opens this window. Forward reference to the effects module. " +
          "The referenced effect should be a named effect (defined in effects[]) so it has " +
          "a stable ID. When the engine executes this effect, the window opens.",
      ),
    timing: z
      .enum(["before", "after"])
      .describe(
        "'before': window opens before the triggering effect resolves. " +
          "If a player takes a cancel-effect action, the trigger is voided. " +
          "'after': window opens after the effect resolves. " +
          "Players react to an effect that has already happened.",
      ),
    eligiblePlayers: z
      .union([
        z.literal("all").describe("All players may respond."),
        z
          .literal("all-other")
          .describe(
            "All players except the one whose action triggered the effect.",
          ),
        z
          .strictObject({
            roles: z
              .array(z.string())
              .min(1)
              .describe(
                "Only players holding at least one of these role IDs may respond. " +
                  "Any-of semantics. Forward references to role IDs in the players module.",
              ),
          })
          .describe(
            "Only players holding at least one of the listed roles may respond.",
          ),
      ])
      .describe("Which players are offered the interrupt window."),
    actions: z
      .array(z.string())
      .min(1)
      .describe(
        "Action IDs offered during this window. Forward references to the actions module. " +
          "Only actions with matching 'interrupt[]' entries should be listed here.",
      ),
    timeout: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        "Time limit in milliseconds for players to respond. " +
          "If no player acts before timeout, the window closes and normal flow resumes. " +
          "Omit for untimed windows (async or test games).",
      ),
  })
  .describe(
    "An interrupt window in the orthogonal event layer. Opens when a named effect fires, " +
      "pauses normal flow, and offers eligible players a chance to respond. " +
      "After all eligible players have acted or passed (or timeout expires), flow resumes. " +
      "Not supported by the compiler yet.",
  );

// ---------------------------------------------------------------------------
// Win conditions (evaluated when the game ends)
// ---------------------------------------------------------------------------

const onVictoryField = {
  onVictory: EffectCallsSchema.optional().describe(
    "Effect calls to execute when this condition determines the winners, after winConditions " +
      "are evaluated. The reserved path 'game.winners' holds the winning player IDs when they run. " +
      "Omit if no ceremony is needed.",
  ),
};

/**
 * Ranking win condition — player with the best property value wins.
 *
 * @example Score-based victory (highest wins) with announcement
 * ```yaml
 * winConditions:
 *   - rule: ranking
 *     property: player.property.score
 *     onVictory:
 *       - effectRef: announce-winner
 * ```
 * @example Lowest penalty wins (golf)
 * ```yaml
 * winConditions:
 *   - rule: ranking
 *     property: player.property.penalties
 *     order: lowest
 * ```
 */
export const RankingWinConditionSchema = z.strictObject({
  rule: z.literal("ranking"),
  property: z
    .string()
    .describe(
      "Player property path to rank by. E.g. 'player.property.score'. " +
        "Evaluated at game end; the player(s) with the best value win.",
    ),
  order: z
    .enum(["highest", "lowest"])
    .default("highest")
    .describe(
      "'highest' (default): most wins (score, points, kills). " +
        "'lowest': least wins (golf, fewest penalties).",
    ),
  tiebreak: z
    .enum(["all-win", "no-winner"])
    .default("all-win")
    .describe(
      "What happens when multiple players share the best value. " +
        "'all-win' (default): all tied players are co-winners. " +
        "'no-winner': a tie produces no winner.",
    ),
  ...onVictoryField,
});

/**
 * Per-player condition win — all players satisfying the condition at game end win.
 *
 * @example Escape game — players who moved a piece to the exit inventory win
 * ```yaml
 * winConditions:
 *   - rule: condition
 *     condition: "count(player.inventory.escaped) >= 1"
 *     onVictory:
 *       - effectRef: announce-escapees
 * ```
 * @example Best-of — player who won enough rounds wins
 * ```yaml
 * winConditions:
 *   - rule: condition
 *     condition: "player.property.roundWins >= 3"
 * ```
 */
export const ConditionWinConditionSchema = z.strictObject({
  rule: z.literal("condition"),
  condition: ConditionExpressionSchema.describe(
    "Infix expression evaluated once per player when the game ends; 'player.*' is the " +
      "player being evaluated, and every player for whom it is true wins. " +
      "'actor.*' is INVALID here — no turn is in progress at game end. " +
      "Paths: 'player.property.<id>', 'count(player.inventory.<id>)', 'game.property.<id>'. " +
      "Example: 'not player.property.eliminated'",
  ),
  ...onVictoryField,
});

/**
 * Role/team condition win — if a game-level condition is true at game end,
 * all players holding the specified roles are declared winners.
 *
 * @example Asymmetric — each team gets its own victory ceremony
 * ```yaml
 * winConditions:
 *   - rule: role-condition
 *     condition: "game.property.wolfCount >= game.property.villagerCount"
 *     winners:
 *       roles: [werewolf]
 *     onVictory:
 *       - effectRef: wolves-win-ceremony
 *   - rule: role-condition
 *     condition: "game.property.wolfCount < game.property.villagerCount"
 *     winners:
 *       roles: [villager]
 *     onVictory:
 *       - effectRef: villagers-win-ceremony
 * ```
 */
export const RoleConditionWinConditionSchema = z.strictObject({
  rule: z.literal("role-condition"),
  condition: ConditionExpressionSchema.describe(
    "Infix expression evaluated against game state when the game ends. " +
      "Available paths: 'game.property.<id>', 'count(game.inventory.<id>)'. " +
      "If true, players holding any of the listed roles are declared winners. " +
      "Example: 'game.property.wolfCount >= game.property.villagerCount'",
  ),
  winners: z
    .strictObject({
      roles: z
        .array(z.string())
        .min(1)
        .describe(
          "Role IDs whose holders win when the condition is true. " +
            "Forward references to role IDs in the players module.",
        ),
    })
    .describe("Who wins when the condition is satisfied."),
  ...onVictoryField,
}).describe("Role-based win rule. Not supported by the compiler yet.");

export const WinConditionSchema = z
  .discriminatedUnion("rule", [
    RankingWinConditionSchema,
    ConditionWinConditionSchema,
    RoleConditionWinConditionSchema,
  ])
  .describe(
    "A single win-determination rule evaluated when the game ends. " +
      "Multiple conditions are evaluated in order; all matching conditions apply.",
  );

// ---------------------------------------------------------------------------
// Game root node (top-level container — not a loop)
// ---------------------------------------------------------------------------

/**
 * The root of every game's flow tree. Exactly one per spec.
 *
 * `kind: game` is a once-through container — it is NOT a loop. It runs its
 * children in order and terminates when its last child completes. Use its
 * `onEnter` hook for one-time game setup (deal cards, assign roles, etc.).
 * End conditions and repetition belong in child loop nodes.
 *
 * This separation prevents the "same endCondition on both root and round loop"
 * anti-pattern that arises when root is forced to be a loop.
 *
 * @example Liar's Dice — game setup once, round loop owns the end condition
 * ```yaml
 * root:
 *   kind: game
 *   hooks:
 *     onEnter:
 *       - effectRef: deal-dice  # runs once at game start
 *   children:
 *     - kind: loop
 *       endCondition: "count(players, not player.property.eliminated) <= 1"
 *       hooks:
 *         onEnter:
 *           - effectRef: roll-all-dice
 *       children:
 *         - kind: turn
 *           actor: all
 * ```
 */
export const GameRootSchema = z
  .strictObject({
    kind: z.literal("game"),
    label: z
      .string()
      .optional()
      .describe("Human-readable name for the game root. Optional."),
    hooks: FlowHooksSchema.optional().describe(
      "Lifecycle hooks. 'onEnter' is the canonical location for one-time game setup " +
        "(deal opening hands, assign roles, initialize state). " +
        "'onComplete' fires when the last child finishes — use for end-of-game cleanup.",
    ),
    children: z
      .array(FlowNodeSchema)
      .min(1)
      .describe(
        "Ordered list of flow nodes that constitute the game. " +
          "Executed once in order — the game ends when the last child completes. " +
          "Typically contains one or more loop nodes that own their own end conditions.",
      ),
    interruptWindows: z
      .array(InterruptWindowSchema)
      .optional()
      .describe(
        "Interrupt windows active throughout the entire game. " +
          "Inherited by all descendant nodes.",
      ),
    winConditions: z
      .array(WinConditionSchema)
      .optional()
      .describe(
        "Rules that determine the winner(s) when the game ends, evaluated in order after the " +
          "last child completes; every matching rule contributes winners. " +
          "Omit for games whose outcome is purely narrative or tracked via custom effects. " +
          "Declare these alongside the loop endCondition: see `chaincraft docs guide game-end`.",
      ),
  })
  .describe(
    "The top-level game container. Runs once — not a loop. " +
      "Use onEnter for game setup. End conditions belong on child loop nodes.",
  );

// ---------------------------------------------------------------------------
// Flow module
// ---------------------------------------------------------------------------

export const FlowModuleSchema = z
  .strictObject({
    root: GameRootSchema.describe(
      "The root of the game's flow tree. Always 'kind: game'. " +
        "Runs once: onEnter for setup, children for the game structure. " +
        "Interrupt windows on root are active throughout the entire game.",
    ),
  })
  .describe(
    "The flow module — the game's structural skeleton. " +
      "Declares how the game progresses (who acts, when, in what order). " +
      "Does not declare what actions do (that is the actions + effects modules). " +
      "Interrupt windows live on nodes, scoped to when their containing node is active.",
  );

// ---------------------------------------------------------------------------
// Helper types
// ---------------------------------------------------------------------------

type _FlowHooks = { onEnter?: unknown; onComplete?: unknown };
type _TurnHooks = _FlowHooks & { onTurnStart?: unknown; onTurnEnd?: unknown };
type TurnOrder = z.infer<typeof TurnOrderSchema>;
type ActorSpec = z.infer<typeof ActorSpecSchema>;

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------

export type { TurnOrder, ActorSpec };
export type FlowHooks = z.infer<typeof FlowHooksSchema>;
export type TurnHooks = z.infer<typeof TurnHooksSchema>;
export type InterruptWindow = z.infer<typeof InterruptWindowSchema>;
export type WinCondition = z.infer<typeof WinConditionSchema>;
export type GameRoot = z.infer<typeof GameRootSchema>;
export type FlowModule = z.infer<typeof FlowModuleSchema>;
