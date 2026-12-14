# Known gaps

Things the schema or a brief suggests you can do, but the engine does not support. Each entry
says what happens instead and what to do.

## Message templates have no winner or actor token

A `message` template substitutes only `{{input.<id>}}`, `{{state.game.property.<id>}}` and
`{{state.players.<playerId>.property.<id>}}`. There is no token for "the winner" or "the acting
player", and `<playerId>` is a runtime id a spec cannot know. `validate` rejects any other token.

**Do:** don't announce winners in the spec. Game clients display the winners and the outcome, so
a win message is not needed. If a brief asks for one, leave it out and record the decision in
`brief.md` under Decisions.

## Message templates do not read computed properties

`{{state.game.property.<id>}}` and `{{state.players.<playerId>.property.<id>}}` read stored
values only. For a computed property (one with `computed:`) the token is not replaced and appears
as written in the message. `validate` cannot tell, because the property exists.

**Do:** write the value into a stored property with `set-state` (a `{ expr: ... }` value can read
the computed one) and put that property in the template.

## Effects cannot be conditional

An effect call has no condition: every `effectRef` or inline effect in a list always runs. There is
no `when:` guard and no `if` effect, so "gain a coin only if the roll was a 6" or "announce a
critical hit only when the roll was a 6" cannot be written directly.

**Do:**
- Split the conditional part into its own action with `preconditions` and make it an
  `optional: true` step of a `sequence` grammar. The step is skipped when the action is
  unavailable and runs, without prompting, whenever it is, so its messages fire only when it runs.
  The game state decides, not the player; to let the player choose, use a `choice` with
  `passable: true`. `optional` is valid only on a direct sequence step.
- `move` and other selector effects: put the condition in the selector `filter`. It may read
  `game.*`, `actor.*` and `input.<id>`, so `filter: "game.property.lastRoll == 6"` selects
  nothing when the condition is false.
- `set-state`: use `if(condition, then, else)` in an `{ expr: ... }` value.
- `message`: use the first bullet. A message inside a single action always fires.
- If the branches are different player choices, make them separate actions with `preconditions`.

## Turn grammars cannot be nested

The schema lets a `sequence` step, a `choice` option and a `repeat` body be any grammar node, but
the compiler supports only `{ kind: action, ref }` there, plus a `repeat` whose body is an action, a
`choice` of actions or a `sequence` of actions. So "draw, then play up to 3 cards"
(`sequence: [draw, repeat: ...]`), "move or cast" where moving is several steps
(`choice: [sequence: ...]`) and a `repeat` inside a `repeat` fail `compile` as not supported.

**Do:**
- Use one level: a `repeat` over a `choice` of actions, and `preconditions` to control which
  action is legal at each point (for example a `drawn` player property that `draw` sets and `play`
  requires).
- Use `optional: true` sequence steps for steps that happen only when a condition holds.
- Fold fixed follow-up steps into the action itself (more inputs or effects in one action).

If the rule still needs a nested grammar, record it under `## Gaps` in `brief.md`: the rule, the
grammar you wanted to write, and the workaround you used. Do not drop the rule silently.

## A move cannot target each player's own inventory, or the opponent's

A move destination names exactly one player: `actor`, `{ param }` or `{ stateRef }`. There is no
`all`, `all-other`, or "the player the piece came from". So a single move cannot take pieces from
every player's `hand` into that same player's `stash`, and an action cannot move pieces into the
opponent's inventory. In flow hooks (no acting player) such per-player moves cannot be written at
all.

**Do:** do the move in the owning player's own action, where the destination is `actor`. When every
player must do it at a fixed point in the game (for example, move each player's starting cards of
a kind into their own `stash` after the deal), add a `turn` node with `actor: all` whose grammar
is a single action with no inputs: the engine runs it for each player in seat order without
prompting.

```yaml
- kind: turn
  id: stashStartingCards
  actor: all
  turnOrder: { kind: seat, direction: clockwise }
  grammar: { kind: action, ref: stashStartingCards }
```

If a state property already holds the player's id, `{ stateRef }` works. Record any rule change
you still need in `brief.md` under Decisions.

There is no workaround when one player's action must change every other player's own inventories
at once (for example, "each other player draws a card from their own deck"). Record it under
`## Gaps` in `brief.md` and simplify the rule.

## A loop cannot end when every player passes

A loop `endCondition: until-pass` passes the schema, but `validate` reports it as not supported.
(`repeat` with `count: until-pass` inside a turn grammar works; it ends one player's turn, not the
loop.)

**Do:** track passing in a boolean player property and end the loop with an expression:

- a `passed` player property, `default: false`;
- a `pass` action that sets `passed` to `true` with `target: actor`;
- every other action in the turn sets `passed` to `false` with `target: all`, so anyone who passed
  plays again after someone acts;
- the loop ends with `endCondition: "count(players, not player.property.passed) == 0"` and
  `checkAfter: turn`, so it ends right after the last player in a row passes.

```yaml
actions:
  actions:
    - id: act
      steps:
        # ...the action's own steps...
        - effect: set-state
          path: player.property.passed
          value: false
          target: all
    - id: pass
      steps:
        - effect: set-state
          path: player.property.passed
          value: true
          target: actor
flow:
  root:
    kind: game
    children:
      - kind: loop
        id: rounds
        endCondition: "count(players, not player.property.passed) == 0"
        checkAfter: turn
        children:
          - kind: turn
            id: acting
            actor: all
            turnOrder: { kind: seat, direction: clockwise }
            grammar:
              kind: choice
              options:
                - { kind: action, ref: act }
                - { kind: action, ref: pass }
```

## Grids are square, game- or player-scoped, and hold pieces directly

- **Position options need a grid.** An `inventory-position` input offers its cells as options only
  on a `structure: grid` inventory. On `line`, `stack` or `graph` inventories it has no option
  list, and a `filter` on one fails `compile` as not supported.
- **Square only.** `gridShape` accepts only `square`. Hex boards are planned.
- **Game- or player-scoped only.** A grid inventory on a gamepiece (a board piece with its own
  grid) is not supported: position options, `piece.row` / `piece.col` and the spatial functions
  look only at game- and player-scoped grids.
- **Direct occupancy only.** A piece's position is the cell that holds it. A piece inside another
  piece's inventory (a unit on a tile piece) has no position of its own.
- **No `grid-row` placement.** `{ kind: grid-row, ... }` passes the schema, but `validate` reports
  it as not supported. Place pieces one at a time with `{ kind: grid-cell, row, col }` (0-based).

**Do:** model the board as one game-scoped (or one per player) square grid and put pieces in its
cells directly. If the game needs a hex board, several boards per player, or pieces stacked on
tiles, record it under `## Gaps` in `brief.md`: the rule and what you simplified.

## Distances and paths do not cross grids

`distance`, `reachable` and `pathLength` need both positions on the same grid. Two players' grids of
the same inventory, or a player's grid and a game-scoped board, are different grids with no shared
coordinates, so a call that mixes them throws `expression-ref-missing`. A position answer
(`inventory-position` input) from a player-scoped grid cannot be an argument of these functions at
all: `compile` rejects it as unsupported, because the answer does not say whose grid it is.

Still supported: every rule within one grid, placing a piece into a grid cell from any inventory,
and moving a piece from one grid to another (including to another player's grid).

**Do:** if a rule needs a distance or path between two grids, for example "range to a unit on the
opponent's board", do not approximate it (no copying coordinates into properties, no treating two
boards as one). Leave the rule out and record it under `## Gaps` in `brief.md`: the rule, the grids
involved and what you left out.
