# Compiler Roadmap

Roadmap for the deterministic compiler (`parse(YAML) -> assemble(spec) -> CompiledGameModule`) and the runtime/gamedef work it drives. All items are generic; none are game-specific.

Last updated: 2026-12-04.

## Status summary

- 2026-10-14: A2 steps 1-6 done (step 7 B deferred). Next: expression aggregators (native Liar's Dice challenge; custom-effect generation stays Phase 7), then a full Liar's Dice e2e.
- 2026-10-06: Current priority was the interaction protocol (turn messages, atomic submit, options query, hidden-info hardening). It superseded the "anti-cheat LOW" item under work item 2 and absorbed item 7 as WS6.

## Current state

- Phases 0-4 DONE. The Phase 4 milestone is green: `chaincraft-compiler/src/assembler/__tests__/e2e.test.ts` plays full High Card from YAML through `assembleModule` into `GameController` with zero hand-written code. The mechanic pass (dominant-gamepiece) lives in `assembler/mechanics.ts`. The compiler was extracted to `chaincraft-compiler/` per the 2026-08-05 decision.
- Game server DONE, partner client integrated: live browser High Card matches verified end to end. Open items are tracked in `game-server/docs/integration-issues.md` (I-1..I-20).
- DONE 2026-08-23/24: `winConditions` (game-end only; early-exit and endgame-phase are NOT supported, open design question). Server quick-fix batch landed (I-2, I-9, I-17, I-18, I-20).
- DONE 2026-08-25..28: expressions in `value`/`delta`/`mult`, selector `filter` expression (actor in scope), action preconditions. (Phase 6.5 Layer 1 partially pulled forward.)
- DONE 2026-08-29/30: passives end to end. `trigger-actor` removed.
- LOOSE END (2026-08-31, agreed, not implemented): thread `sourcePieceId` into `StateWriteEvent` (`set-state.ts`, `update.ts`) and the `register-passives.ts` executor context so passives can use `source.property.*`. Four small edits.
- NEXT: Phase 6 `liars-dice.yaml` (drafted in `gamedef/examples` and `game-server/games`); RPS after that for simultaneous fork-join.
- Stand-ins in the High Card fixture: `resolve-trick` retired (real resolver); `determine-winner` retires with the winConditions work.

## Partner gap report 2026-09-28 (agreed dispositions)

Ordered by priority.

### 1. Loop endCondition: DONE 2026-09-29

- The compiler wires it. New `checkAfter: iteration | turn` on loop (gamedef and runtime). `turn` is checked after each player's turn in any descendant turn node, with the player bound as actor. The flow runner's `checkPerTurnExits` flags `exitRequested` on the firing loop and inner loops, which unwind through the normal `onComplete` hooks.
- `iteration` checks never bind an actor (the assembler rejects `actor.` there).
- `finalRound` REQUIRES `checkAfter: turn` (assembler enforces). Meaning: "everyone else gets one more turn". The loop frame records `finalRoundTrigger` (player) and exits when the trigger player is next eligible to act (`checkFinalRoundEnd` in `advanceTurn`). The condition is not re-evaluated after the trigger. Iteration-mode `finalRound` was removed.
- The assembler throws on: `count` + `endCondition`, until-pass, `finalRound` without turn, `actor.` in an iteration-mode condition.
- Also DONE 2026-09-29: built-in `player.property.eliminated`; the `incapacitated` role was REMOVED. Two latent bugs fixed alongside: `matching` player-target conditions were never compiled, and `condition` win rules could not read `player.*`.
- Follow-ons (not scheduled):
  - `end-flow` effect (imperative mid-grammar exit, same `exitRequested` mechanism).
  - `finalRound` variant including the trigger player (`finalRound: others | all`).
  - If the trigger player is eliminated during the final round, the loop never exits (needs seat-position comparison).
  - Until-pass loop detection.
  - With `checkAfter: turn`, hook-driven state changes at round end are not seen until the next turn completes.

### 1b. Game-end and winner coverage

Catalogue and gaps are in `packages/gamedef/docs/game-end-patterns.md` (authoring guidance is duplicated in the `flow.ts` header). Items R1-R7:

- R1 `player.id` / `actor.id` expression paths. Trivial. Phase 6 (with Liar's Dice).
- R2 Reserved `game.property.endTrigger`, written by the flow runner on `checkAfter: turn` exit or `finalRound` trigger (sibling of `game.winners`). Enables "triggering player wins". Phase 6.
- R3 `ranking.property` becomes any expression (closes the Phase 6.5 TODO in `assembler/flow.ts`); add `tiebreakBy: [expr]`; decide whether `ranking` excludes eliminated players by default. Phase 6.5 Layer 1.
- R4 `contains(inventory, "pieceId")` and a `gamepiece.<id>.property.X` root, for specific-piece objectives. Phase 6.5 Layer 1.
- R5 `count(inventory, filter)` with `piece.*` bound, for shared-board occupancy. Phase 6.5 Layer 1.
- R6 Role predicates (`hasRole`) and assembling `role-condition`. Phase 6, when the first Werewolf-style spec is attempted; not before.
- R7 Distinct outcome reason for zero winners (currently `flow-exhausted`). Phase 7 polish.
- Also deferred, not scheduled: `distribute` skipping eliminated players; loop stall guard (no actor and no state change becomes a runtime error for the repair loop); elimination order for placement.

### 1c. Turn order: player selector (designed 2026-10-01)

- gamedef `PlayerSelectorSchema` (`common.ts`) is FULL scope: `first | random | {stateRef} | {role} | {where} | {highest} | {lowest}` plus optional `offset`. Used by `seat.startingPlayer`, `actor: { player }` (single), and set-state `value: { player }`. `last-winner` was removed. The selector is NOT forced through roles; `{role}` is one option.
- Rules:
  - Choosing selectors (random/role/where/rank) pick from eligible players only.
  - `stateRef` anchors even if the player is eliminated, then walks to the next eligible seat.
  - Empty or no match goes to seat 1.
  - A non-player `stateRef` value throws.
  - The turn node reads the start player ONCE on entry to acting (`TurnFrameState.startPlayer`, null for checkpoint safety).
- Runtime: `TurnOrdering` round-robin `start?: PlayerSelector` (replaces `startPath`); `single.actor: PlayerSelector` (roles variant dropped).
- DONE 2026-10-04: `{stateRef}` end to end (Liar's Dice: `startingPlayer` and the review turn actor `{player}`).
- The compiler (`assembleTurnOrdering`) supports ONLY actor all-players (with seat clockwise, `startingPlayer` first or `{stateRef}`) and actor `{player:{stateRef}}` (mapped to single). Everything else throws "is not yet supported". Decision: the compiler, not the gamedef validator, owns engine capability; gamedef describes the language. The roles/ranked mapping was removed (runtime ignored `roleIds`/`sort` anyway).
- Pending sign-off: `turn-order.test` "single skips when referenced player is eliminated" expects the next seat under the new rule (currently the only new runtime failure).
- ActorSpec (gamedef, 2026-10-01): `active-player` REMOVED (the compiler treated it as all-players). Now `all-players | {roles} | {where: expr} | {player: PlayerSelector}`. `where` is a live per-player participant filter, re-evaluated each turn (poker fold uses a `folded` property, NOT `eliminated`). Compiler and runtime for `where`/`player` actors are NOT done; the compiler currently ignores them (falls to round-robin).
- TODO (all generic):
  - TO-0 Actor `{where}` (`compilePlayerFilter` becomes an ordering filter in `turnEligible`) and `{player}` (becomes single). Until then the compiler must throw rather than silently fall through.
  - TO-1 Remaining selector kinds plus `offset` (offset counts eligible players after the anchor, wrapping). `where` via `compilePlayerFilter`; rank via `utils/ranking` `rankBy`/`topRanked` plus `playerValue` (honor `ofType`). Move the resolver to `state/player-selector.ts` once `resolve-value` needs it.
  - TO-2 set-state `value: { player }` (`resolve-value` branch; "" when none), enabling first-player rotation.
  - TO-3 player-id refType: allow "" as unset in `validateRefValue`; then type Liar's Dice `roundLoser`/`currentBidder` as player-id; the compiler validates that a `stateRef` targets a player-id property.
  - TO-4 Direction counter-clockwise (currently silently dropped by the compiler); mid-round reversal (`reversedPath` plus schema); runtime `ranked` sort (the compiler also drops `ofType`); `explicit`.
  - TO-5 `roleIds` eligibility filter (round-robin, simultaneous, selector pools).
  - TO-6 Roles: implement assignment methods, convert role `condition` from prose to an infix expression, add assign/remove-role effects. Unblocks `{role}`. Schedule with R6.
  - TO-7 `game-builder/src/ai/spec/modules/flow.ts` still carries the old `StartingPlayerSchema` (`last-winner`): sync or delete if dead.

### 2. Action legality = precondition AND every independent input has at least one candidate

Named Phase 6 work package "input candidate resolution + legality".

- DONE 2026-10-04: thread `group.collected` into `resolveOptions` (closes I-12 / game-server#14). An unresolvable `fromPlayer` param now THROWS (spec input-order bug). Test: `orchestration/__tests__/options.test.ts`.
- Idiom for dependent target inputs: put the candidate condition on the upstream player-select `filter` (e.g. `count(player.inventory.field) > 0`) so it becomes an independent, pre-countable input.
- DONE 2026-10-04: legality means at least one complete set of answers exists (DFS look-ahead, `orchestration/input-completion.ts`). Used by `nextPlayerTurnWork` (offer) and `drainQueue` (prune candidates with no completion). Empty options at prompt time now THROWS. Rewind rejected except as a future fallback if look-ahead ever needs a budget.
- DEFERRED hidden-info leak: pruning reveals the contents of inventories not visible to the actor. Trigger: a spec with a DEPENDENT input (`fromPlayer:{param}`) over an inventory not visible to the actor (e.g. an opponent's hand). Own hand and public field do not leak. Fix: an "if able"/fizzle input flag (skip the input when empty, effects no-op) plus not pruning hidden dependents.
- Later: memo plus node budget once filters can read earlier answers or `count>1` feeds a dependent.
- RULE: any feature letting an input read earlier answers (filter `param.*`, count/max from param, position from chosen piece) MUST emit compiler-side `ActionInputDef.dependsOn: string[]` (validated: earlier inputs only), and `input-completion.ts` `referencedInputs` must switch to it. Today it is hard-coded to `fromPlayer:{param}`; a missed dependency means no pruning and a "no valid options" throw in play.
- DECLINED: per-input candidate count on the action-select wire; filter server-side instead.
- Residual: dependent inputs cannot be pre-counted; later add a choose validator (require passable) or a cancel-back response. Not needed for Liar's Dice.
- The anti-cheat reject path (`options: []` treated as unconstrained at `game-step.ts` `validatePlayerInput`) is LOW priority: well-behaved clients enforce constraints; it only matters against hacked clients.

### 3. Passive cascade: suppress

Passive-emitted writes must NOT re-trigger passives (before or after). One marker on `EffectContext` set by `register-passives` after-act; the `set-state.ts`/`update.ts` emit sites skip the bus when it is set. Accepted consequence: armor before-passives will not reduce thorns damage. Document in `effects.ts` `PassiveEffectSchema`. Re-entrancy can be added later if a use case appears.

### 4. Per-seat hooks (reversed 2026-12-03)

Adding `onTurnStart`/`onTurnEnd` as a RUNTIME construct (see `docs/duelyst-gaps-plan.md` 1c-R/1c-C): effects are queued in the player's turn queue with the actor bound; end runs before the player is marked done. Compiler lowering to wrapped actions was rejected (needs nesting; hooks leak into action events and undo). The old idiom (a leading no-input sequence action) breaks for choice/repeat.

### 5. Player-supplied decks

Ours to design, Phase 7-ish, not scheduled.

- Shape: join/create param `{ playerId, pieces: string[] }` (catalog IDs); the inventory declares `initialContents: player-supplied`; `createSession` fills from the param.
- Deck legality and ownership are orchestrator/wallet concerns; the runtime only checks that IDs exist in the catalog.
- Later: instantiate only the referenced catalog pieces.

### 6. Doc fixes

- `actions.ts:421` and the `effects.ts` PropertyValue/PlayerTarget docs advertise a `.count` suffix; the evaluator has no such handling (only `count(...)`). Fix the docs to `count()`.
- `common.ts:147` shows `all`/`any` as 2-arg; the evaluator is unary. Fix the doc.
- Check that gamedef examples do not use `.count`.

### 7. Non-actor respondent for an action input

Raised 2026-10-04, not scheduled. Examples: "steal a card, victim chooses which"; "opponent picks which creature blocks".

- Inline in the action (NOT a reactive: reactives mean the response is not authored in the triggering action). Today every queued input suspends on `group.actorId` (`game-step` `drainQueue`).
- Shape sketch: input-level `respondent: { param: <player-select id> }` (default actor); `suspension.awaiting` = the resolved player; `resumePlayerTurn` must accept input from a non-turn-owner (fork-mode routing keys by `playerId`, so the `playerTurns` lookup fails for a player who is done or in a different turn). Options resolve with the respondent as "self".
- Also needed for hidden-info picks (the victim's hand is visible only to the victim).
- Candidate home: Phase 6 hard features, alongside reactive windows.

### 8. Nested grammars

Moved from duelyst-gaps-plan 1c-F, 2026-12-03; not scheduled. The schema allows any grammar as a sequence step, choice option, or repeat body. The compiler (`flow.ts` `assembleGrammar`; `support.ts` `isActionNode`/`GRAMMAR_HINT`/`isSupportedRepeatBody`) and runtime (`SequenceGrammar`/`ChoiceGrammar` hold action ids; flat cursor) do not. Tests to write when it is built: nested sequence steps, choice options and repeat bodies; outermost-wins pass; the rejected ambiguous-pass case; auto-pass emits `action:pass`.

Design (proposed; Eric agreed on pass + auto-pass):

- Cursor = frame stack `{ frames: {i, n}[]; done }`, one frame per composite on the active path (sequence `i` = step; choice `i` = chosen option, -1 undecided; repeat `n` = iterations, no body frame = iteration boundary). JSON-safe. The undo selection snapshot must `structuredClone` (`game-step.ts` `{ ...cursor }` is shallow). Checkpoint migration: flat `{sequenceIndex, repeatCount}` becomes at most 2 frames (decide).
- Pure ops in `grammar.ts`: `offers(grammar, cursor, isAvailable) -> {actions, canPass}`; `enter(actionId)`; `pass()`. `isAvailable` = precondition + `hasCompletion` (keeps the grammar pure). Auto-run rule and options resolver unchanged.
- Pass: offered if any node on the active path is exitable now (passable undecided choice; until-pass or range>=min repeat at a boundary). Pass exits the OUTERMOST exitable node (today's repeat-over-body behaviour). The compiler REJECTS ambiguity: an exitable node that can run first inside another exitable node's body (e.g. `repeat until-pass(sequence[repeat until-pass(attack), move])`). OK case: `repeat until-pass(sequence[move, repeat until-pass(attack)])`. No implicit exit via follow-sets.
- Auto-pass when the only legal answer is pass; emit a new `action:pass { playerId, auto }` event for manual and auto passes (no pass event exists today) so clients can notify "no moves left". Independent of nesting; can be pulled forward.
- `count`/`max`/`until` apply at that repeat's boundary at any depth; `until` is checked outermost-first. Lift "until only top-level" and the repeat-in-repeat limits.
- `optional` on a composite step: skip when none of its first actions is available.
- Compile errors: two choice options sharing a first action; a choice option that can complete with no action. Runtime guard: a repeat iteration completing with zero actions and not count-bounded throws.
- Out of scope: `pick>1`, `slot`. Simultaneous until-pass "all passed" semantics unchanged.
- Steps: design sign-off (Advanced), runtime (Default), compiler + schema text (Sonnet).

### 9. Spatial / board growth

Moved from duelyst-gaps-plan 1d + G0, 2026-12-04; not scheduled. 1d ships: square `gridShape`, game/player-scoped grids, `cell` root, `piece.row/col`, `distance`, `reachable(from, to, steps, mode, pass)`. G0 decisions bind all items below (cell key `"row:col"`, 0-based; direction numbering; authors write relative rules, never row/col arithmetic).

- Hex shape: offset coords stored as `"row:col"`, cube internally; add `gridOrientation` (pointy/flat) and `gridOffset` (odd/even). Non-rectangular hex boards via an optional disabled-cell mask, not a coordinate change. Hex jump patterns (non-straight): `offset(from, to)` (axial deltas) or hex-only `cell.q/.r`, only if a game needs them.
- `direction(from, to)`: direction index when `to` is on a straight line from `from`, else `null`. Square 8 directions (0 = up, clockwise; orthogonal = even; rook-only adds `% 2 == 0`), hex 6. Adds `direction(a, b)` to the shape interface. Example: `direction(input.unit, cell) != null and distance(input.unit, cell, "any") <= 2`. Then `relativeDirection()`, `inArc()`.
- `clearLine(from, to, pass)`: line of sight / no jumping along a straight line.
- `reachable` growth via optional trailing args (cost, then facing); `pathCost(from, to, mode, pass)` returns the cheapest cost so a move effect can deduct from a budget property.
- Reading a neighbouring cell from a filter (Connect Four gravity: "cell below is occupied"). Not covered by 1d; candidate: shape-relative neighbour access, not row/col arithmetic.
- Line-of-N win detection (Connect Four, Gomoku).
- Spatial functions on `graph` inventories (node ids plus edges; graph is NOT a grid shape).
- Position options for line/stack/graph inventories.
- Piece-scoped grids (board gamepiece with its own grid): only when a game needs several boards per scope. Needs piece-scoped `getInventory` (`factory.ts` reads game/player only), a piece selector on `inventory-position`, and position lookup through pieces.
- Positions through containment (tile-built boards: a piece in a tile's inventory is at the tile's cell).
- Distance / path between two different grids (`distance`, `reachable`, `pathLength` throw `expression-ref-missing`) and position answers from player-scoped grids as spatial arguments (rejected at compile). Not scheduled: flag in `brief.md` when a game needs it, do not work around; the fix is per-input grid metadata on `EvalContext` plus a decision on what a cross-grid distance means. Moving a piece between grids already works (runtime test in `grid-positions.test.ts`).
- `grid-row` catalog placement (schema-only; runtime never implemented; G1 reports it unsupported).
- `piece.owner` expression path (ownership on a shared board is a custom property today).
- Acceptance test: rewrite `gamedef/examples/chess.yaml` with the spatial functions.

### 10. Misc deferred from duelyst-gaps-plan

Not scheduled.

- Selector ordering (`orderBy`); until then document that `move select: all` moves in catalog order.
- Winner token in messages (documented known gap).
- `checkAfter: action` on loop end conditions.

## Guiding principles

- **Hand-written target first.** Before generating anything, hand-write the exact `CompiledGameModule` the compiler should emit. It is the executable spec of the compiler's contract and doubles as the e2e runtime test.
- **One module per phase.** Compile spec module by module (metadata / state / inventories / effects / actions / flow), diffing each compiled sub-result against the hand-written target.
- **Assembler -> emitter split.** `parse(YAML) -> assemble(spec): CompiledGameModule` (in-memory, testable with deep-equals) plus a thin `emit(spec): string` codegen layer added later. This defers fiddly source serialization without violating the "no runtime interpreter" decision: the assembler is compile-time, zero LLM.

## Phases

### Phase 0: Slice-0 spec + hand-written module (runtime contract lock)

- Write a minimal modular-format YAML spec for a trivially sequential game (NOT RPS: simultaneous fork-join is the hardest path). Suggestion: "High Card" (loop, round-robin turn, single draw/flip action, set-state score, endCondition).
- Hand-write its `CompiledGameModule` in a fixture; drive `step()` through a full scripted game to completion in an e2e test.
- Exit: green e2e test; every runtime gap exposed (e.g. `ActionInputDef` drift, effect wiring) fixed or ticketed.

### Phase 1: Expression compiler (shared leaf dependency)

- `compileExpression(infix: string) -> Predicate` per the 2026-07-22 decision.
- Supports `game.property.x`, `actor.property.y`, `count()`, `all()`, `any()`, and/or/comparisons.
- Lives in the compiler package but produces runtime `Predicate`s.
- Exit: table-driven unit tests over expression strings against fixture sessions.
- Unblocks flow `endCondition`, `matching` player targets, input validation.

### Phase 2: Static-data assembler (`createSession`)

- Compile metadata, players, state, gamepiece-types, inventories, catalog into `GameConfig`, initial `GameState`, piece instantiation, `createSession`.
- Exit: `assemble(spec).createSession(...)` deep-equals the hand-written module's session for slice-0.

### Phase 3: Effects + actions assembler

- Spec effects module becomes `effectDefs` plus built-in executor registry wiring.
- Actions module becomes `ActionDef` with real `ActionInputType` mapping.
- Forces resolving the `ActionInputDef` vs gamedef `ActionInputSchema` drift (noted in the July review).
- Exit: single-action execution through `step()` using the assembled module matches the hand-written one.
- Forward-compat guardrails (2026-07-30, for the Phase 6.5 value system):
  - Structure effect assembly as a WALK over the effect tree with an expression-compilation pass (near-empty today), NOT opaque JSON pass-through. Value expression strings will later compile to `(session, env) -> value` functions at assemble time (no runtime interpreter).
  - Resolve the `ActionInputDef` drift with multi-valued piece-select inputs in mind (`count>1` gives an array of IDs); do not preclude per-element companion inputs (ability per attacker).
  - FREEZE `resolveStateVar`: no new path prefixes; further path needs trigger the expression-language unification instead.

### Phase 4: Flow + grammar assembler, first true e2e (milestone)

- Flow module becomes a `FlowNode` tree (loop/turn, hooks, orderings), grammar including repeat, conditions via Phase 1.
- Includes mechanic-effect wiring: the `chaincraft:dominant-gamepiece` resolver (comparison-highest only) via the post-core `applyMechanics` pass. No stubs; refs resolve at post-pass link/validate.
- Exit: `YAML -> parse -> assemble -> step()` plays slice-0 start to finish with zero hand-written code.
- Optionally keep the fixture module as a regression oracle.

### Phase 5: Emitter (codegen layer)

- `emit(spec) -> .ts source` importing `@chaincraft/runtime`, exporting `createGame`/`startGame`.
- Snapshot tests on source; round-trip test (`tsc` the output, import, replay Phase 4's e2e).
- Also emit per-game typed state interfaces (2026-06-16 decision).
- Exit: the emitted module passes the same e2e and typechecks.

### Phase 6: Breadth, second game + hard features

- Add RPS or Liar's Dice: simultaneous ordering, set-random/roll, hidden info, trump mechanic registration, suspending effects (llm-effect with a mocked system responder).
- Game-end coverage R1 (`player.id`), R2 (`game.endTrigger`); R6 (roles in expressions, `role-condition`) only if a role-based game is chosen. See 1b above and `packages/gamedef/docs/game-end-patterns.md`.
- Exit: two games compiling; each new feature lands as (spec fragment, assembler support, e2e assertion).

### Phase 6.5: Value computation system (added 2026-07-30)

- Layers 1-3: unified expression language (extend the Phase 1 evaluator from boolean to numeric/value), named binding environment (retires `resolveStateVar` and the source/target special case), `forEach` expansion for multi-valued inputs.
- Layer 1 also carries game-end items R3 (ranking over expressions plus `tiebreakBy`), R4 (`contains()`, `gamepiece.<id>` root), R5 (filtered `count()`).
- Driven by a hand-written combat slice of Absurd Armaments (same methodology as slice-0).
- Layer 4 (modifiers-as-passives plus stacking semantics) lands with the reactive-window implementation as one work package; Absurd Armaments needs both.

### Phase 7: Guardrails + custom effects

- Cross-module validators (state-path validity, param/input match, scope matching) run pre-compile.
- LLM custom-effect generation as a separate emitted file.
- Runtime-error to repair loop. Includes the loop stall guard (iteration with no eligible actor and no state change becomes a structured runtime error).
- R7: outcome reason for "win conditions evaluated, no winners".

Validator gaps found in authoring step 3 (2026-11-09, both generic, not scheduled):

- `resolve-refs` resolves only action-step `effectRef`, charges `action`, and catalog refs. NOT resolved at validate time (fail at compile or never): flow hook/`onVictory` `effectRef`, grammar action refs, `interruptWindows` trigger/actions, action `reactive.trigger`, `effectRef` in inline catalog actions. Fix: make `resolve-refs` check from `gamedef/validator/references.ts` (`collectReferences`, built for the unused-* warnings) so "used" and "resolved" share one inventory. Caution: gamedef validator tests use a placeholder grammar ref (`dummy`) that would start failing; update those fixtures. Home: with the cross-module validators above; authoring step 4 may pull it forward on trace evidence.
- Named `effects.reactives` can never be bound: schema and docs mention catalog `reactiveBindings`, but `CatalogEntrySchema` has no such field. Decide with reactive-window work (Phase 6.5 Layer 4): add the field plus assembly, or remove named reactives.

Gaps found in the Go Fish reference run (2026-11-10, generic, not scheduled):

- **Conditional effects.** There is no if/else effect, so "ask; if none, go fish" needs a state flag plus action preconditions, or `custom`. Candidate: a `conditional` effect (`if` expr, `then`/`else` effect lists). Decide with value-computation Layer 2.
- **Validate/compile accept two constructs the docs say are not allowed** (partner to name them). Once named: reject at validate, or fix the docs.
- Schema text points to guide topics that do not ship (partner to list them). Fix in step-2 docs.
- Docs, not engine: turn `onEnter` fires once per turn-node entry (once per round in a round loop), not per player. Superseded: per-player hooks are now planned (item 4).
- **Silent non-number coercion** (runtime semantics, not scheduled). Only `sum()` throws `expression-not-a-number`. In `resolve-value.ts`, `delta`/`mult` (expr or var) and a non-number current value silently become 0; comparisons use `Number()`, so a missing value is NaN and the comparison is false. Playtest attribution only sees throws, so none of these surface. Candidate: throw on non-number in `delta`/`mult` (reuse the spec code, name the site). Decide first how an unset or missing property should behave (0 vs error); comparisons are riskier since "missing means false" is common in guards. Run the full suite before changing; keep the playtest hint `sum()`-specific until then.
- Scripted-driver findings (computed property in `sum()`/winner rule, literal `{{game.winners[0]}}`) look fixed in the tree; rerun the partner repro on a fresh build before reopening. P0 caveat: the `expression-not-a-number` hint must not assume a spec fault when a computed property is involved.

Projection / face-state gaps (2026-11-11, generic, not scheduled; no shipped game uses `reveal`):

- DONE 2026-11-11: types without `hasFaceState` start face-up; the validator errors (`face-state`) on a `revealed` property or an all-no-face-state `flip`; runtime `flip` skips such pieces; the `reveal` override now exposes `revealed` properties (`projection.ts` `isPieceRevealedTo`); `exhaustible` is no longer toggled by flip.
- **`reveal` into an owner/never inventory is half-visible.** SCHEDULED 2026-11-21: covered by the partial-visibility projection plan V1 (`partial` variant plus top-revealed fix).
- Types WITH face state dealt to a face-up-by-need spot start face-down (compiler `faceUp: !hasFaceState`), so an owner's own `revealed` properties stay hidden until a `flip`/`reveal`. Decide whether `owner` inventories should imply face-up for the owner, or keep requiring an explicit flip.

Partner reference-client report (2026-11-21; game-builder 804e58c, runtime 5a8134a), generic, not scheduled:

- SCHEDULED 2026-12-03: `docs/duelyst-gaps-plan.md` 1d (G0-G6); gravity and line-of-N go to item 9. **`inventory-position` input is schema-only** (compiler/runtime never handle it; no `filter`). Implement: options = empty cells, filter paths `cell.row`/`cell.col` plus `occupied(inv, r, c)`. Connect Four gravity = local filter (empty AND bottom row or cell below occupied); no gravity placement kind. Pair with R5. Also generic line-of-N win detection. Ask the partner how their C4/Othello specs are modeled today.
- **`reveal` auto-clear at action end** (schema promised, runtime never did): decide semantics including hook reveals (Liar's Dice challenge). V1 only corrects the schema text.
- Verify "browse discard, pick one" (reveal, then gamepiece-select) works with A2 segments.
- Message templates: check that `{{state.game.property.roundWinner}}` renders a display name, not a raw player id.

Then: the Absurd Armaments reference spec and the Sonnet spec gauntlet.

**Mechanic namespace / registration overhaul** (see the `mechanics.ts` TODO):

- Replace the hard-coded `kind.startsWith('chaincraft:')` heuristic in `effects.ts` with a proper mechanic registry.
- Mechanic assemblers register themselves; detection is structural, not vendor-prefix string matching.
- Agreed URI scheme: `mechanic:<namespace>:<mechanic-name>` for kinds, `mechanic:<namespace>:<mechanic-name>:<instance?>:<artifact>` for generated effect/slot/piece IDs.
- `buildExecutorRegistry` skips `kind.startsWith('mechanic:')`, universal for any vendor.
- Unblocks third-party mechanic contributions without any compiler changes.

## Sequencing risk

Phases 2-4 will surface runtime API friction. Treat runtime changes discovered there as in scope for the phase, not detours.
