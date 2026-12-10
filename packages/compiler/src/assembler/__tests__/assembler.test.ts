// ---------------------------------------------------------------------------
// Assembler — High Card slice-0 integration test
//
// Loads gamedef/examples/high-card.yaml through gamedef's validate(), then
// runs the assembler and checks the produced GameConfig + initial GameState
// against expectations. Per the 2026-07-28 decision, this does NOT diff
// against chaincraft-runtime's hand-written fixture directly — the fixture
// pre-seeds `deck` and includes stand-in properties (winner, roundWinner's
// mechanic wiring) that belong to features not yet in the runtime
// (chaincraft:dominant-gamepiece mechanic, winConditions). This test instead asserts the
// assembler's actual contract: config shape + all catalog pieces sitting in
// `game:unassigned`, declared inventories empty, properties at declared
// defaults.
// ---------------------------------------------------------------------------

import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { join, dirname } from 'path';
import { load } from 'js-yaml';
import { validate } from '@chaincraft/gamedef/validator';
import { GameController } from '@chaincraft/runtime';
import type { BagInventoryData, GameSession } from '@chaincraft/runtime';
import {
  assembleConfig, assembleInitialState, assembleSession,
  buildExecutorRegistry, assembleEffectDefs, assembleActions,
  assembleFlow, assembleModule, walkEffectBody,
  CompileError,
  UNASSIGNED_INVENTORY_ID,
} from '../index.js';
import { linkAndValidate } from '../module.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

function loadHighCardSpec() {
  const raw = load(
    readFileSync(
      join(__dirname, '../../../../gamedef/examples/high-card.yaml'),
      'utf-8',
    ),
  );
  const result = validate(raw);
  if (!result.valid) {
    throw new Error(`high-card.yaml failed validation: ${JSON.stringify(result.errors, null, 2)}`);
  }
  return result.spec;
}

describe('assembleConfig — High Card', () => {
  const spec = loadHighCardSpec();
  const config = assembleConfig(spec);

  it('assembles playerCount from metadata', () => {
    expect(config.playerCount).toEqual({ min: 2, max: 2 });
  });

  it('assembles inventories with scope/structure/visibility/accepts', () => {
    expect(config.inventories.deck).toEqual({
      structure: 'stack',
      scope: 'game',
      visibility: 'never',
      countVisibility: 'always',
      accepts: ['card'],
    });
    expect(config.inventories.hand).toEqual({
      structure: 'none',
      scope: 'player',
      visibility: 'owner',
      countVisibility: 'always',
      accepts: ['card'],
    });
    expect(config.inventories.table).toEqual({
      structure: 'none',
      scope: 'game',
      visibility: 'always',
      countVisibility: 'always',
      accepts: ['card'],
    });
    expect(config.inventories.discard).toEqual({
      structure: 'none',
      scope: 'game',
      visibility: 'always',
      countVisibility: 'always',
      accepts: ['card'],
    });
  });

  it('adds the reserved game:unassigned inventory, hidden from all players', () => {
    expect(config.inventories['game:unassigned']).toEqual({
      structure: 'none',
      scope: 'game',
      visibility: 'never',
      countVisibility: 'never',
      accepts: ['card'],
    });
  });

  it('assembles gamepieceTypes with property configs', () => {
    expect(config.gamepieceTypes.card).toEqual({
      category: 'card',
      properties: {
        value: { mutable: false, visibility: 'always', min: 1, max: 6 },
      },
    });
  });

  it('assembles game properties (roundWinner only — no winner; that is a winConditions feature gap)', () => {
    expect(config.gameProperties).toEqual({
      roundWinner: { mutable: true },
    });
  });

  it('assembles player properties (plus the reserved eliminated flag)', () => {
    expect(config.playerProperties).toEqual({
      score: { mutable: true, min: 0, max: 3 },
      eliminated: { mutable: true },
    });
  });
});

describe('assembleInitialState — High Card', () => {
  const spec = loadHighCardSpec();
  const config = assembleConfig(spec);
  const players = ['alice', 'bob'];
  const state = assembleInitialState(spec, config, players);

  it('instantiates 6 cards with values 1-6, sequentially numbered', () => {
    const ids = Object.keys(state.gamepieces).sort();
    expect(ids).toEqual(['card1', 'card2', 'card3', 'card4', 'card5', 'card6']);
    for (let value = 1; value <= 6; value++) {
      const piece = state.gamepieces[`card${value}`];
      expect(piece).toEqual({
        typeId: 'card',
        ownerId: '',
        properties: { value },
        faceUp: true,
        exhausted: false,
        visibleTo: null,
      });
    }
  });

  it('starts pieces face-down only when their type has face state', () => {
    const faceStateSpec = structuredClone(spec);
    faceStateSpec.gamepieceTypes!.types[0].hasFaceState = true;
    const faceStateState = assembleInitialState(faceStateSpec, assembleConfig(faceStateSpec), players);
    expect(faceStateState.gamepieces.card1.faceUp).toBe(false);
    expect(state.gamepieces.card1.faceUp).toBe(true);
  });

  it('places all pieces in game:unassigned, not the declared inventories', () => {
    const unassigned = state.gameInventories[UNASSIGNED_INVENTORY_ID];
    expect('pieceIds' in unassigned && unassigned.pieceIds.slice().sort()).toEqual(
      ['card1', 'card2', 'card3', 'card4', 'card5', 'card6'],
    );
  });

  it('initializes declared game inventories empty', () => {
    expect(state.gameInventories.deck).toEqual({ structure: 'stack', pieceIds: [] });
    expect(state.gameInventories.table).toEqual({ structure: 'none', pieceIds: [] });
    expect(state.gameInventories.discard).toEqual({ structure: 'none', pieceIds: [] });
  });

  it('initializes game properties at their declared defaults', () => {
    expect(state.gameProperties).toEqual({ roundWinner: '' });
  });

  it('initializes each player with default properties and empty hand', () => {
    for (const pid of players) {
      expect(state.players[pid].properties).toEqual({ score: 0, eliminated: false });
      expect(state.players[pid].inventories.hand).toEqual({ structure: 'none', pieceIds: [] });
    }
  });

  it('gives each player an independent hand inventory instance', () => {
    const aliceHand = state.players.alice.inventories.hand;
    const bobHand = state.players.bob.inventories.hand;
    expect(aliceHand).not.toBe(bobHand);
  });
});

describe('assembleInitialState — sized inventories', () => {
  function stateWith(extra: Record<string, unknown>[]) {
    const spec = structuredClone(loadHighCardSpec());
    spec.inventories!.types.push(...(extra as never[]));
    const config = assembleConfig(spec);
    return assembleInitialState(spec, config, ['alice', 'bob']);
  }

  const base = {
    accepts: ['card'], visibility: 'always', label: 'x',
  };

  it('pre-allocates grid cells from gridDimensions in row-major order', () => {
    const state = stateWith([
      { ...base, id: 'board', scope: { kind: 'game' }, structure: 'grid', gridDimensions: { rows: 2, columns: 2 } },
    ]);
    expect(state.gameInventories.board).toEqual({
      structure: 'grid',
      order: 'row-major',
      cells: { '0:0': null, '0:1': null, '1:0': null, '1:1': null },
    });
  });

  it('honours gridOrder col-major', () => {
    const state = stateWith([
      { ...base, id: 'board', scope: { kind: 'game' }, structure: 'grid', gridOrder: 'col-major', gridDimensions: { rows: 2, columns: 2 } },
    ]);
    const board = state.gameInventories.board;
    expect(board.structure === 'grid' && board.order).toBe('col-major');
    expect(board.structure === 'grid' && Object.keys(board.cells)).toEqual(['0:0', '1:0', '0:1', '1:1']);
  });

  it('pre-allocates player-scoped grids for every player', () => {
    const state = stateWith([
      { ...base, id: 'tableau', scope: { kind: 'player' }, structure: 'grid', gridDimensions: { rows: 1, columns: 2 } },
    ]);
    for (const pid of ['alice', 'bob']) {
      expect(state.players[pid].inventories.tableau).toEqual({
        structure: 'grid', order: 'row-major', cells: { '0:0': null, '0:1': null },
      });
    }
  });

  it('pre-allocates line slots from lineLength', () => {
    const state = stateWith([
      { ...base, id: 'track', scope: { kind: 'game' }, structure: 'line', lineLength: 3 },
    ]);
    expect(state.gameInventories.track).toEqual({
      structure: 'line', length: 3, slots: [null, null, null],
    });
  });
});

describe('assembleSession — High Card', () => {
  const spec = loadHighCardSpec();

  it('produces a session with correct gameId/specId/players', () => {
    const { createSession } = assembleSession(spec, 'high-card');
    const session = createSession('g1', ['alice', 'bob']);
    expect(session.gameId).toBe('g1');
    expect(session.specId).toBe('high-card');
    expect(session.players).toEqual(['alice', 'bob']);
    expect(session.outbox).toEqual([]);
    expect(session._inventoryCache.size).toBe(0);
  });

  it('derives the seed from the gameId: same id repeats, different ids differ', () => {
    const { createSession } = assembleSession(spec, 'high-card');
    const draw = (s: GameSession) => Array.from({ length: 5 }, () => s.rng.nextFloat());
    const a = createSession('g1', ['alice', 'bob']);
    const a2 = createSession('g1', ['alice', 'bob']);
    const b = createSession('g2', ['alice', 'bob']);
    expect(draw(a)).toEqual(draw(a2));
    expect(draw(createSession('g1', ['alice', 'bob']))).not.toEqual(draw(b));
  });

  it('options.seed overrides the gameId seed: different seeds give different rng streams', () => {
    const { createSession } = assembleSession(spec, 'high-card');
    const a = createSession('g1', ['alice', 'bob'], { seed: 1 });
    const b = createSession('g1', ['alice', 'bob'], { seed: 2 });
    const a2 = createSession('g1', ['alice', 'bob'], { seed: 1 });
    const draw = (s: GameSession) => Array.from({ length: 5 }, () => s.rng.nextFloat());
    expect(draw(a)).not.toEqual(draw(b));
    expect(draw(a2)).toEqual(draw(createSession('g2', ['alice', 'bob'], { seed: 1 })));
  });

  it('options.seed changes the deal; same seed repeats it', async () => {
    const mod = assembleModule(spec, 'high-card');
    const dealWith = async (seed?: number) => {
      const controller = new GameController(mod, { events: {} });
      await controller.init('g1', ['alice', 'bob'], seed === undefined ? undefined : { seed });
      const state = controller.getState();
      const hand = (pid: string) => {
        const inv = state.players[pid].inventories.hand;
        return 'pieceIds' in inv ? inv.pieceIds : [];
      };
      return [hand('alice'), hand('bob')];
    };
    const deals = [await dealWith(1), await dealWith(2), await dealWith(3), await dealWith(4)];
    expect(new Set(deals.map((d) => JSON.stringify(d))).size).toBeGreaterThan(1);
    expect(await dealWith(1)).toEqual(deals[0]);
    expect(await dealWith()).toEqual(await dealWith());
  });

  it('config is shared (not re-derived) across createSession calls', () => {
    const factory = assembleSession(spec, 'high-card');
    const s1 = factory.createSession('g1', ['alice']);
    expect(s1.config).toBe(factory.config);
  });
});

// ---------------------------------------------------------------------------
// Phase 3 — Effects + Actions assembler
// ---------------------------------------------------------------------------

describe('buildExecutorRegistry — High Card', () => {
  const spec = loadHighCardSpec();
  // Build effectDefs from all assembler phases so flow-inline kinds are included
  const effectDefs = assembleEffectDefs(spec);
  const specId = 'high-card';
  assembleActions(spec, effectDefs);
  assembleFlow(spec, specId, effectDefs);
  const executors = buildExecutorRegistry(effectDefs);

  it('registers an executor for each distinct effect kind in effectDefs', () => {
    // Named effects use: move, shuffle, distribute, message, set-state
    const expectedKinds = ['move', 'shuffle', 'distribute', 'message', 'set-state'];
    for (const kind of expectedKinds) {
      expect(executors[kind]).toBeDefined();
      expect(executors[kind].kind).toBe('effect-executor');
    }
  });

  it('each executor has an execute function', () => {
    for (const reg of Object.values(executors)) {
      if (reg.kind === 'effect-executor') {
        expect(typeof reg.execute).toBe('function');
      }
    }
  });
});

describe('assembleEffectDefs — High Card', () => {
  const spec = loadHighCardSpec();
  const defs = assembleEffectDefs(spec);

  it('creates an entry for each named effect in the effects module', () => {
    // high-card.yaml defines: fillDeck, shuffleDeck, dealCards, announceStart,
    // awardTrick, announceTrick, clearTable, resetRoundWinner
    const expectedIds = [
      'fillDeck', 'shuffleDeck', 'dealCards', 'announceStart',
      'awardTrick', 'announceTrick', 'clearTable', 'resetRoundWinner',
    ];
    expect(Object.keys(defs).sort()).toEqual(expectedIds.sort());
  });

  it('strips the id field from each effect def', () => {
    for (const def of Object.values(defs)) {
      expect(def).not.toHaveProperty('id');
    }
  });

  it('preserves the kind on each def', () => {
    expect(defs.fillDeck.kind).toBe('move');
    expect(defs.shuffleDeck.kind).toBe('shuffle');
    expect(defs.dealCards.kind).toBe('distribute');
    expect(defs.announceStart.kind).toBe('message');
    expect(defs.awardTrick.kind).toBe('set-state');
    expect(defs.announceTrick.kind).toBe('message');
    expect(defs.clearTable.kind).toBe('move');
    expect(defs.resetRoundWinner.kind).toBe('set-state');
  });

  it('walks nested structures (fillDeck from/to)', () => {
    expect(defs.fillDeck).toEqual({
      kind: 'move',
      from: { inventory: 'game:unassigned', select: 'all', ofType: 'card' },
      to: { inventory: 'deck' },
    });
  });

  it('walks distribute effect with count and scope', () => {
    expect(defs.dealCards).toEqual({
      kind: 'distribute',
      from: { inventory: 'deck', select: 'top' },
      to: { inventory: 'hand' },
      count: 3,
      style: 'round-robin',
    });
  });

  it('walks set-state with delta value and stateRef target', () => {
    expect(defs.awardTrick).toEqual({
      kind: 'set-state',
      path: 'player.property.score',
      value: { delta: 1 },
      target: { stateRef: 'game.property.roundWinner' },
    });
  });
});

describe('assembleActions — High Card', () => {
  const spec = loadHighCardSpec();
  const effectDefs: Record<string, Record<string, unknown>> = {};
  const actions = assembleActions(spec, effectDefs);

  it('creates a playCard action', () => {
    expect(actions.playCard).toBeDefined();
    expect(actions.playCard.id).toBe('playCard');
    expect(actions.playCard.label).toBe('Play a Card');
    expect(actions.playCard.description).toBe('Play one card from your hand to the table.');
  });

  it('maps the gamepiece-select input correctly', () => {
    const inputs = actions.playCard.segments[0].inputs;
    expect(inputs).toHaveLength(1);
    expect(inputs[0].id).toBe('card');
    expect(inputs[0].label).toBe('Choose a card to play');
    expect(inputs[0].type).toEqual({
      kind: 'gamepiece-select',
      inventory: 'hand',
      ofType: 'card',
      fromPlayer: 'actor',
    });
  });

  it('normalizes inline effects to { ref } entries', () => {
    expect(actions.playCard.segments).toHaveLength(1);
    const effects = actions.playCard.segments[0].effects;
    expect(effects).toHaveLength(1);
    expect(effects[0]).toHaveProperty('ref');
  });

  it('adds inline action effects to the effectDefs accumulator', () => {
    const refId = (actions.playCard.segments[0].effects[0] as { ref: string }).ref;
    expect(effectDefs[refId]).toBeDefined();
    expect(effectDefs[refId].kind).toBe('move');
    expect(effectDefs[refId]).toEqual({
      kind: 'move',
      from: { inventory: 'hand', select: { id: { param: 'card' } } },
      to: { inventory: 'table' },
    });
  });
});

describe("assembleActions — input dependencies", () => {
  const ownerInput = { input: "owner", type: { kind: "player-select", excludeSelf: true } };
  const targetInput = {
    input: "target",
    type: { kind: "gamepiece-select", inventory: "field", fromPlayer: { param: "owner" } },
  };
  // Every action needs an effect step (gamedef enforces it); add one when a fixture has none.
  const specWithSteps = (steps: unknown[]) =>
    ({
      actions: {
        actions: [
          {
            id: "attack",
            label: "Attack",
            steps: steps.some((s) => !("input" in (s as object)))
              ? steps
              : [...steps, { effectRef: "done" }],
          },
        ],
      },
    }) as unknown as Parameters<typeof assembleActions>[0];

  it("emits dependsOn for a fromPlayer param on an earlier input", () => {
    const actions = assembleActions(specWithSteps([ownerInput, targetInput]), {});
    expect(actions.attack.segments[0].inputs[0].dependsOn).toBeUndefined();
    expect(actions.attack.segments[0].inputs[1].dependsOn).toEqual(["owner"]);
  });

  it("rejects a reference to a later input", () => {
    expect(() => assembleActions(specWithSteps([targetInput, ownerInput]), {})).toThrow(
      /input "target" references "owner", which is not an earlier input/,
    );
  });

  it("rejects a reference to an unknown input", () => {
    expect(() => assembleActions(specWithSteps([targetInput]), {})).toThrow(
      /input "target" references "owner", which is not an earlier input/,
    );
  });

  it("splits steps into inputs and effects, indexing inline effects among effect steps", () => {
    const effectDefs: Record<string, Record<string, unknown>> = {};
    const actions = assembleActions(
      specWithSteps([
        ownerInput,
        { effectRef: "announce" },
        { effect: "shuffle", inventory: "deck" },
      ]),
      effectDefs,
    );
    expect(actions.attack.segments).toHaveLength(1);
    expect(actions.attack.segments[0].inputs.map((i) => i.id)).toEqual(["owner"]);
    expect(actions.attack.segments[0].effects).toEqual([
      { ref: "announce" },
      { ref: "attack._effect_1" },
    ]);
    expect(effectDefs["attack._effect_1"]).toEqual({ kind: "shuffle", inventory: "deck" });
  });

  it("starts a new segment at an input that follows an effect, numbering effects across segments", () => {
    const effectDefs: Record<string, Record<string, unknown>> = {};
    const actions = assembleActions(
      specWithSteps([
        ownerInput,
        { effect: "shuffle", inventory: "deck" },
        targetInput,
        { effectRef: "announce" },
        { effect: "shuffle", inventory: "field" },
      ]),
      effectDefs,
    );
    const { segments } = actions.attack;
    expect(segments).toHaveLength(2);
    expect(segments[0].inputs.map((i) => i.id)).toEqual(["owner"]);
    expect(segments[0].effects).toEqual([{ ref: "attack._effect_0" }]);
    expect(segments[1].inputs.map((i) => i.id)).toEqual(["target"]);
    expect(segments[1].effects).toEqual([{ ref: "announce" }, { ref: "attack._effect_2" }]);
    expect(effectDefs["attack._effect_0"]).toEqual({ kind: "shuffle", inventory: "deck" });
    expect(effectDefs["attack._effect_2"]).toEqual({ kind: "shuffle", inventory: "field" });
  });

  it("allows an input to reference an input from an earlier segment", () => {
    const actions = assembleActions(
      specWithSteps([ownerInput, { effectRef: "announce" }, targetInput, { effectRef: "done" }]),
      {},
    );
    expect(actions.attack.segments[1].inputs[0].dependsOn).toEqual(["owner"]);
  });

  it("rejects a forward reference across segments", () => {
    expect(() =>
      assembleActions(
        specWithSteps([targetInput, { effectRef: "announce" }, ownerInput, { effectRef: "done" }]),
        {},
      ),
    ).toThrow(/input "target" references "owner", which is not an earlier input/);
  });

  it("does not require a finite option list for an input read only by a later segment", () => {
    const name = { input: "name", type: { kind: "string" } };
    const check = {
      input: "check",
      type: { kind: "number", min: 1, max: 6 },
      validation: "input.name != \"\"",
    };
    expect(() =>
      assembleActions(
        specWithSteps([name, { effectRef: "announce" }, check, { effectRef: "done" }]),
        {},
      ),
    ).not.toThrow();
  });

  it("gives an effect-first action an input-less first segment", () => {
    const actions = assembleActions(
      specWithSteps([{ effectRef: "announce" }, ownerInput, { effectRef: "done" }]),
      {},
    );
    const { segments } = actions.attack;
    expect(segments).toHaveLength(2);
    expect(segments[0].inputs).toEqual([]);
    expect(segments[0].effects).toEqual([{ ref: "announce" }]);
    expect(segments[1].inputs.map((i) => i.id)).toEqual(["owner"]);
  });

  it("rejects a trailing input with no effect after it", () => {
    expect(() =>
      assembleActions(specWithSteps([{ effectRef: "announce" }, ownerInput]), {}),
    ).toThrow(/input "owner" has no effect step after it; nothing can use its answer/);
  });

  const die = (id: string, extra: Record<string, unknown> = {}) => ({
    input: id,
    type: { kind: "number", min: 1, max: 6 },
    ...extra,
  });

  it("collects input references from filters into dependsOn", () => {
    const budget = { input: "budget", type: { kind: "number", min: 1, max: 10 } };
    const card = {
      input: "card",
      type: { kind: "gamepiece-select", inventory: "hand", filter: "piece.property.cost <= input.budget" },
    };
    const actions = assembleActions(specWithSteps([budget, card]), {});
    expect(actions.attack.segments[0].inputs[1].dependsOn).toEqual(["budget"]);
    expect(actions.attack.segments[0].inputs[1].validate).toEqual(expect.any(Function));
    expect(actions.attack.segments[0].inputs[1].type).not.toHaveProperty("filter");
  });

  it("compiles validation, keeping a self-reference out of dependsOn", () => {
    const actions = assembleActions(
      specWithSteps([die("roll", { validation: "input.roll > 2", validationMessage: "Too low" })]),
      {},
    );
    const [roll] = actions.attack.segments[0].inputs;
    expect(roll.validate).toEqual(expect.any(Function));
    expect(roll.validationMessage).toBe("Too low");
    expect(roll.dependsOn).toBeUndefined();
  });

  it("rejects a filter that reads its own input", () => {
    const card = {
      input: "card",
      type: { kind: "gamepiece-select", inventory: "hand", filter: "input.card != \"\"" },
    };
    expect(() => assembleActions(specWithSteps([card]), {})).toThrow(
      /input "card" references "card", which is not an earlier input/,
    );
  });

  describe("inventory-position filters", () => {
    const unit = { input: "unit", type: { kind: "gamepiece-select", inventory: "field" } };
    const cell = (filter: string, extra: Record<string, unknown> = {}) => ({
      input: "cell",
      type: { kind: "inventory-position", inventory: "board", filter },
      ...extra,
    });
    const withInventories = (steps: unknown[], structure = "grid") => ({
      ...specWithSteps(steps),
      inventories: { types: [{ id: "board", structure }] },
    }) as unknown as Parameters<typeof assembleActions>[0];

    it("compiles the filter into validate and strips it from the type", () => {
      const actions = assembleActions(withInventories([cell("cell.empty and cell.row < 2")]), {});
      const [input] = actions.attack.segments[0].inputs;
      expect(input.validate).toEqual(expect.any(Function));
      expect(input.type).toEqual({ kind: "inventory-position", inventory: "board" });
      expect(input.dependsOn).toBeUndefined();
    });

    it("emits dependsOn for an earlier input read through input.<id>.row", () => {
      const actions = assembleActions(
        withInventories([unit, cell("cell.empty and input.unit.row == cell.row")]),
        {},
      );
      expect(actions.attack.segments[0].inputs[1].dependsOn).toEqual(["unit"]);
    });

    it("emits dependsOn when the earlier input is read inside an aggregator lambda", () => {
      const actions = assembleActions(
        withInventories([unit, cell("any(game.inventory.board, piece.row == input.unit.row)")]),
        {},
      );
      expect(actions.attack.segments[0].inputs[1].dependsOn).toEqual(["unit"]);
    });

    it("rejects a reference to a later input", () => {
      expect(() =>
        assembleActions(withInventories([cell("input.unit.row == cell.row"), unit]), {}),
      ).toThrow(/input "cell" references "unit", which is not an earlier input/);
    });

    it("rejects a filter on a non-grid inventory as unsupported", () => {
      expect(() => assembleActions(withInventories([cell("cell.empty")], "none"), {})).toThrow(
        /inventory "board" is not a grid \(structure "none"\)/,
      );
    });

    it("rejects a cell.piece read that is not guarded against an empty cell", () => {
      expect(() =>
        assembleActions(withInventories([cell("cell.piece.property.owner != actor.id")]), {}),
      ).toThrow(/'cell.piece' is read where the cell may be empty/);
    });

    it("accepts a cell.piece read behind a guard", () => {
      expect(() =>
        assembleActions(withInventories([cell("cell.empty or cell.piece.property.owner != actor.id")]), {}),
      ).not.toThrow();
    });

    it("rejects 'validation' beside a position filter", () => {
      expect(() =>
        assembleActions(withInventories([cell("cell.empty", { validation: "true" })]), {}),
      ).toThrow(/input "cell" is an inventory-position; use 'filter' instead of 'validation'/);
    });

    it("rejects a cell root in a validation expression", () => {
      const noFilter = { input: "cell", type: { kind: "inventory-position", inventory: "board" }, validation: "cell.empty" };
      expect(() => assembleActions(withInventories([noFilter]), {})).toThrow(
        /'cell' is not available in this context/,
      );
    });

    it("allows input.<id>.row / .col on a single-piece gamepiece-select and an inventory-position input", () => {
      const reader = { input: "n", type: { kind: "number", min: 0, max: 2 }, validation: "input.n != input.unit.row and input.n != input.dest.col" };
      const dest = { input: "dest", type: { kind: "inventory-position", inventory: "board" } };
      expect(() => assembleActions(withInventories([unit, dest, reader]), {})).not.toThrow();
    });

    it("rejects input.<id>.row on a number input", () => {
      const roll = { input: "roll", type: { kind: "number", min: 1, max: 6 } };
      const reader = { input: "n", type: { kind: "number", min: 0, max: 2 }, validation: "input.n != input.roll.row" };
      expect(() => assembleActions(withInventories([roll, reader]), {})).toThrow(
        /input "roll" is neither a single-piece gamepiece-select nor an inventory-position input/,
      );
    });

    const rowReader = {
      input: "n",
      type: { kind: "number", min: 0, max: 2 },
      validation: "input.n != input.unit.row",
    };
    const boardUnit = { input: "unit", type: { kind: "gamepiece-select", inventory: "board" } };

    it("allows input.<id>.row when the gamepiece-select reads from a grid inventory", () => {
      expect(() => assembleActions(withInventories([boardUnit, rowReader], "grid"), {})).not.toThrow();
    });

    it("rejects input.<id>.row when the gamepiece-select reads from a non-grid inventory", () => {
      expect(() => assembleActions(withInventories([boardUnit, rowReader], "none"), {})).toThrow(
        /input "unit" selects from inventory "board", which is not a grid \(structure "none"\)/,
      );
    });

    it("rejects input.<id>.row on a non-grid inventory when the read is in a named effect", () => {
      const spec = {
        ...withInventories([boardUnit, { effectRef: "useRow" }], "none"),
        effects: { effects: [{ id: "useRow", effect: "set-state", path: "game.property.x", value: { expr: "input.unit.row" } }] },
      } as unknown as Parameters<typeof assembleActions>[0];
      expect(() => assembleActions(spec, {})).toThrow(/which is not a grid/);
    });

    it("rejects input.<id>.row on a multi-piece gamepiece-select", () => {
      const many = { input: "many", type: { kind: "gamepiece-select", inventory: "field", count: 2 } };
      const reader = { input: "n", type: { kind: "number", min: 0, max: 2 }, validation: "input.n != input.many.row" };
      expect(() => assembleActions(withInventories([many, reader]), {})).toThrow(
        /input "many" is neither a single-piece gamepiece-select nor an inventory-position input/,
      );
    });

    describe("spatial functions", () => {
      const scoped = (steps: unknown[], scope: "game" | "player", structure = "grid") =>
        ({
          ...specWithSteps(steps),
          inventories: { types: [{ id: "board", structure, scope: { kind: scope } }] },
        }) as unknown as Parameters<typeof assembleActions>[0];
      const pick = (id: string, kind = "inventory-position") => ({
        input: id,
        type: { kind, inventory: "board" },
      });

      it("emits dependsOn for reachable and distance filters that read an earlier input", () => {
        for (const filter of [
          'cell.empty and reachable(input.unit, cell, 2, "orthogonal", cell.empty)',
          'distance(input.unit, cell, "any") == 1',
          'pathLength(input.unit, cell, "orthogonal", cell.empty) <= 3',
        ]) {
          const actions = assembleActions(scoped([unit, cell(filter)], "game"), {});
          expect(actions.attack.segments[0].inputs[1].dependsOn).toEqual(["unit"]);
        }
      });

      it("compiles a pass lambda that reads cell inside a filter", () => {
        const filter = 'reachable(input.unit, cell, 3, "any", cell.empty or cell.piece.property.owner == actor.id)';
        expect(() => assembleActions(scoped([unit, cell(filter)], "game"), {})).not.toThrow();
      });

      it("rejects an unguarded cell.piece read in a pass lambda even when an outer guard exists", () => {
        const filter =
          'not cell.empty and reachable(input.unit, cell, 3, "any", cell.piece.property.owner == actor.id)';
        expect(() => assembleActions(scoped([unit, cell(filter)], "game"), {})).toThrow(
          /'cell.piece' is read where the cell may be empty/,
        );
      });

      it("accepts a position answer from a game-scoped grid as a spatial argument", () => {
        const check = { input: "n", type: { kind: "number", min: 0, max: 2 }, validation: 'distance(input.dest, input.unit, "any") <= 1' };
        expect(() => assembleActions(scoped([pick("unit", "gamepiece-select"), pick("dest"), check], "game"), {})).not.toThrow();
      });

      it("rejects a position answer from a player-scoped grid as a spatial argument", () => {
        const check = { input: "n", type: { kind: "number", min: 0, max: 2 }, validation: 'distance(input.dest, input.unit, "any") <= 1' };
        expect(() =>
          assembleActions(scoped([pick("unit", "gamepiece-select"), pick("dest"), check], "player"), {}),
        ).toThrow(/inventory "board" is player-scoped/);
      });

      it("allows a piece on a player-scoped grid as a spatial argument", () => {
        const check = { input: "n", type: { kind: "number", min: 0, max: 2 }, validation: 'distance(input.unit, input.other, "any") <= 1' };
        expect(() =>
          assembleActions(scoped([pick("unit", "gamepiece-select"), pick("other", "gamepiece-select"), check], "player"), {}),
        ).not.toThrow();
      });

      it("rejects a spatial argument that is not a position input", () => {
        const roll = { input: "roll", type: { kind: "number", min: 1, max: 6 } };
        const check = { input: "n", type: { kind: "number", min: 0, max: 2 }, validation: 'distance(input.roll, input.unit, "any") <= 1' };
        expect(() => assembleActions(scoped([roll, pick("unit", "gamepiece-select"), check], "game"), {})).toThrow(
          /input "roll" is neither a single-piece gamepiece-select nor an inventory-position input/,
        );
      });

      it("allows a piece chosen from a non-grid inventory to land on a cell chosen by a board-relative filter", () => {
        const card = { input: "card", type: { kind: "gamepiece-select", inventory: "hand" } };
        const landing = cell(
          'cell.empty and any(game.inventory.board, piece.property.owner == actor.id and distance(piece, cell, "any") == 1)',
        );
        const spec = {
          ...specWithSteps([card, landing]),
          inventories: {
            types: [
              { id: "hand", structure: "bag", scope: { kind: "player" } },
              { id: "board", structure: "grid", scope: { kind: "game" } },
            ],
          },
        } as unknown as Parameters<typeof assembleActions>[0];
        expect(() => assembleActions(spec, {})).not.toThrow();
      });

      it("rejects a piece from a non-grid inventory as a spatial argument, since it has no position", () => {
        const card = { input: "card", type: { kind: "gamepiece-select", inventory: "hand" } };
        const landing = cell('distance(input.card, cell, "any") <= 2');
        const spec = {
          ...specWithSteps([card, landing]),
          inventories: {
            types: [
              { id: "hand", structure: "bag", scope: { kind: "player" } },
              { id: "board", structure: "grid", scope: { kind: "game" } },
            ],
          },
        } as unknown as Parameters<typeof assembleActions>[0];
        expect(() => assembleActions(spec, {})).toThrow(/inventory "hand", which is not a grid/);
      });

      it("rejects a spatial argument naming a non-grid inventory", () => {
        const check = { input: "n", type: { kind: "number", min: 0, max: 2 }, validation: 'distance(input.unit, input.dest, "any") <= 1' };
        expect(() => assembleActions(scoped([pick("unit", "gamepiece-select"), pick("dest"), check], "game", "none"), {})).toThrow(
          /which is not a grid/,
        );
      });
    });
  });

  it("rejects a number input whose min exceeds its max", () => {
    const bad = { input: "n", type: { kind: "number", min: 6, max: 1 } };
    expect(() => assembleActions(specWithSteps([bad]), {})).toThrow(
      /input "n" has min 6 greater than max 1/,
    );
  });

  it("rejects validation on selection inputs, pointing at filter", () => {
    const attacker = { input: "attacker", type: { kind: "gamepiece-select", inventory: "field" } };
    const defender = {
      input: "defender",
      type: { kind: "gamepiece-select", inventory: "field" },
      validation: "input.defender != input.attacker",
    };
    expect(() => assembleActions(specWithSteps([attacker, defender]), {})).toThrow(
      /input "defender" is a gamepiece-select; use 'filter' instead of 'validation'/,
    );
    expect(() => assembleActions(specWithSteps([{ ...ownerInput, validation: "true" }]), {})).toThrow(
      /input "owner" is a player-select; use 'filter' instead of 'validation'/,
    );
  });

  it("rejects more than MAX_PLAYER_INPUTS player-supplied inputs, not counting auto inputs", () => {
    const auto = { input: "attacker", type: { kind: "effect-originator" } };
    const four = [die("a"), die("b"), die("c"), die("d")];
    expect(() => assembleActions(specWithSteps([auto, ...four]), {})).not.toThrow();
    expect(() => assembleActions(specWithSteps([...four, die("e")]), {})).toThrow(
      /has 5 player-supplied inputs; at most 4 are allowed/,
    );
  });

  it("rejects a later input reading an input that has no finite option list", () => {
    const amount = { input: "amount", type: { kind: "number", min: 1, max: 100 } };
    const name = { input: "name", type: { kind: "string" } };
    expect(() =>
      assembleActions(specWithSteps([amount, die("x", { validation: "input.x < input.amount" })]), {}),
    ).toThrow(/input "amount" is read by a later input but has no finite option list/);
    expect(() =>
      assembleActions(specWithSteps([name, die("x", { validation: "input.name != \"\"" })]), {}),
    ).toThrow(/input "name" is read by a later input but has no finite option list/);
  });

  it("rejects dependent inputs whose combinations exceed MAX_LOOKAHEAD_COMBINATIONS", () => {
    const thirty = (id: string, extra: Record<string, unknown> = {}) => ({
      input: id,
      type: { kind: "number", min: 1, max: 30 },
      ...extra,
    });
    expect(() =>
      assembleActions(specWithSteps([thirty("a"), thirty("b", { validation: "input.b > input.a" })]), {}),
    ).toThrow(/dependent inputs allow 900 answer combinations; at most 500 are allowed/);
  });
});

describe("assembleActions — Liar's Dice bid validation", () => {
  const raw = load(
    readFileSync(join(__dirname, "../../../../gamedef/examples/liars-dice.yaml"), "utf-8"),
  );
  const result = validate(raw);
  if (!result.valid) throw new Error(JSON.stringify(result.errors));
  const mod = assembleModule(result.spec, "liars-dice");
  const [quantity, faceValue] = mod.actions.makeBid.segments[0].inputs;
  const session = mod.createSession("g", ["p1", "p2"]);
  session.state.gameProperties.currentBidQuantity = 5;
  session.state.gameProperties.currentBidFace = 6;

  it("records that faceValue depends on quantity", () => {
    expect(quantity.dependsOn).toBeUndefined();
    expect(faceValue.dependsOn).toEqual(["quantity"]);
    expect(faceValue.validationMessage).toBe(
      "Bid a higher quantity, or the same quantity with a higher face value.",
    );
  });

  it("accepts only bids above the current 5 x sixes", () => {
    const legal = (q: number, f: number) => faceValue.validate!(session, "p1", { quantity: q, faceValue: f });
    expect(legal(6, 1)).toBe(true);
    expect(legal(5, 6)).toBe(false);
    expect(legal(4, 6)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Phase 4 — Flow + assembleModule + e2e
// ---------------------------------------------------------------------------

describe('assembleFlow — High Card', () => {
  const spec = loadHighCardSpec();
  const effectDefs: Record<string, Record<string, unknown>> = {};
  const flow = assembleFlow(spec, 'high-card', effectDefs);

  it('produces a game root node with the specId as id', () => {
    expect(flow.kind).toBe('game');
    expect(flow.id).toBe('high-card');
  });

  it('game root has onEnter hooks as refs', () => {
    const onEnter = flow.hooks?.onEnter ?? [];
    expect(onEnter).toHaveLength(4);
    expect(onEnter[0]).toEqual({ ref: 'fillDeck' });
    expect(onEnter[1]).toEqual({ ref: 'shuffleDeck' });
    expect(onEnter[2]).toEqual({ ref: 'dealCards' });
    expect(onEnter[3]).toEqual({ ref: 'announceStart' });
  });

  it('has a loop child with count 3', () => {
    expect(flow.children).toHaveLength(1);
    const loop = flow.children[0];
    expect(loop.kind).toBe('loop');
    if (loop.kind === 'loop') {
      expect(loop.id).toBe('tricks');
      expect(loop.count).toBe(3);
    }
  });

  it('loop contains a round-robin turn', () => {
    const loop = flow.children[0];
    if (loop.kind !== 'loop') throw new Error('expected loop');
    const turn = loop.children[0];
    expect(turn.kind).toBe('turn');
    if (turn.kind === 'turn') {
      expect(turn.id).toBe('playTrick');
      expect(turn.ordering).toEqual({ kind: 'round-robin' });
      expect(turn.grammar).toEqual({ kind: 'action', ref: 'playCard' });
    }
  });

  it('turn onComplete hooks include chaincraft:dominant-gamepiece:resolve ref', () => {
    const loop = flow.children[0];
    if (loop.kind !== 'loop') throw new Error('expected loop');
    const turn = loop.children[0];
    if (turn.kind !== 'turn') throw new Error('expected turn');
    const onComplete = turn.hooks?.onComplete ?? [];
    expect(onComplete[0]).toEqual({ ref: 'chaincraft:dominant-gamepiece:resolve' });
    expect(onComplete[1]).toEqual({ ref: 'awardTrick' });
    expect(onComplete[4]).toEqual({ ref: 'resetRoundWinner' });
  });
});

describe('assembleFlow — turn hooks', () => {
  /** High Card with `hooks` merged into the playTrick turn's existing hooks. */
  function assembleTurn(hooks: Record<string, unknown> = {}) {
    const spec = loadHighCardSpec();
    const root = spec.flow!.root as unknown as { children: { children: Record<string, unknown>[] }[] };
    const turnSpec = root.children[0].children[0];
    turnSpec.hooks = { ...(turnSpec.hooks as object), ...hooks };
    const effectDefs: Record<string, Record<string, unknown>> = {};
    const loop = assembleFlow(spec, 'high-card', effectDefs).children[0];
    if (loop.kind !== 'loop') throw new Error('expected loop');
    const turn = loop.children[0];
    if (turn.kind !== 'turn') throw new Error('expected turn');
    return { turn, effectDefs };
  }

  const inline = { effect: 'message', template: 'turn boundary', to: 'all' };

  it('omits both hooks when the spec declares neither', () => {
    const { turn } = assembleTurn();
    expect(turn.hooks).not.toHaveProperty('onTurnStart');
    expect(turn.hooks).not.toHaveProperty('onTurnEnd');
  });

  it('compiles onTurnStart alone, as refs', () => {
    const { turn } = assembleTurn({ onTurnStart: [{ effectRef: 'announceStart' }] });
    expect(turn.hooks?.onTurnStart).toEqual([{ ref: 'announceStart' }]);
    expect(turn.hooks).not.toHaveProperty('onTurnEnd');
  });

  it('compiles onTurnEnd alone; an inline effect gets a synthetic effectDef', () => {
    const { turn, effectDefs } = assembleTurn({ onTurnEnd: [inline] });
    expect(turn.hooks?.onTurnEnd).toEqual([{ ref: 'playTrick.onTurnEnd_0' }]);
    expect(effectDefs['playTrick.onTurnEnd_0']).toMatchObject({ kind: 'message' });
    expect(turn.hooks).not.toHaveProperty('onTurnStart');
  });

  it('compiles both hooks and leaves onComplete unchanged', () => {
    const { turn } = assembleTurn({
      onTurnStart: [{ effectRef: 'announceStart' }],
      onTurnEnd: [{ effectRef: 'announceTrick' }],
    });
    expect(turn.hooks?.onTurnStart).toEqual([{ ref: 'announceStart' }]);
    expect(turn.hooks?.onTurnEnd).toEqual([{ ref: 'announceTrick' }]);
    expect(turn.hooks?.onComplete?.[0]).toEqual({ ref: 'chaincraft:dominant-gamepiece:resolve' });
  });

  it('omits an empty hook list', () => {
    const { turn } = assembleTurn({ onTurnStart: [] });
    expect(turn.hooks).not.toHaveProperty('onTurnStart');
  });

  it('fails the link check when a turn hook refs a missing effect', () => {
    const spec = loadHighCardSpec();
    const root = spec.flow!.root as unknown as { children: { children: Record<string, unknown>[] }[] };
    root.children[0].children[0].hooks = { onTurnEnd: [{ effectRef: 'missingEffect' }] };
    const mod = assembleFlow(spec, 'high-card', {});
    expect(() => linkAndValidate(mod, {}, {}, {})).toThrow('Flow hook ref "missingEffect" has no effectDef');
  });
});

describe('assembleFlow — loop endCondition', () => {
  /** High Card with the tricks loop's `count` replaced by `patch`. */
  function highCardWithLoop(patch: Record<string, unknown>) {
    const spec = loadHighCardSpec();
    const root = spec.flow!.root as unknown as { children: Record<string, unknown>[] };
    const { count: _count, ...loop } = root.children[0];
    root.children[0] = { ...loop, ...patch };
    return spec;
  }

  function assembleLoop(patch: Record<string, unknown>) {
    const spec = highCardWithLoop(patch);
    const loop = assembleFlow(spec, 'high-card', {}).children[0];
    if (loop.kind !== 'loop') throw new Error('expected loop');
    const session = assembleSession(spec, 'high-card').createSession('g1', ['alice', 'bob']);
    return { loop, session };
  }

  it('compiles an iteration-checked endCondition into a predicate over live session state', () => {
    const { loop, session } = assembleLoop({
      endCondition: 'any(players, player.property.score >= 2)',
    });
    expect(loop.count).toBeUndefined();
    expect(loop.checkAfter).toBeUndefined();
    expect(loop.endCondition!(session)).toBe(false);
    session.state.players.bob.properties.score = 2;
    expect(loop.endCondition!(session)).toBe(true);
  });

  it('checkAfter: turn passes through and binds the finishing player as actor', () => {
    const { loop, session } = assembleLoop({
      endCondition: 'actor.property.score >= 2',
      checkAfter: 'turn',
      finalRound: true,
    });
    expect(loop.checkAfter).toBe('turn');
    expect(loop.finalRound).toBe(true);
    session.state.players.bob.properties.score = 2;
    expect(loop.endCondition!(session, 'alice')).toBe(false);
    expect(loop.endCondition!(session, 'bob')).toBe(true);
  });

  it('rejects count together with endCondition', () => {
    const spec = loadHighCardSpec();
    const root = spec.flow!.root as unknown as { children: Record<string, unknown>[] };
    root.children[0] = { ...root.children[0], endCondition: 'true' };
    expect(() => assembleFlow(spec, 'high-card', {})).toThrow("both 'count' and 'endCondition'");
  });

  it('rejects until-pass (not yet supported)', () => {
    expect(() => assembleLoop({ endCondition: 'until-pass' })).toThrow("'until-pass' is not yet supported");
  });

  it('rejects actor paths in an iteration-checked endCondition', () => {
    expect(() => assembleLoop({ endCondition: 'actor.property.score >= 2' })).toThrow(
      'only bound with checkAfter: turn',
    );
  });

  it('rejects finalRound without checkAfter: turn', () => {
    expect(() =>
      assembleLoop({ endCondition: 'any(players, player.property.score >= 2)', finalRound: true }),
    ).toThrow('finalRound requires checkAfter: turn');
  });

  it('count(players, ...) over the reserved eliminated flag', () => {
    const { loop, session } = assembleLoop({
      endCondition: 'count(players, not player.property.eliminated) <= 1',
    });
    expect(loop.endCondition!(session)).toBe(false);
    session.state.players.bob.properties.eliminated = true;
    expect(loop.endCondition!(session)).toBe(true);
  });
});

describe('assembleFlow — turn ordering', () => {
  /** High Card with the playTrick turn's actor/turnOrder replaced by `patch`. */
  function assembleTurn(patch: Record<string, unknown>) {
    const spec = loadHighCardSpec();
    const root = spec.flow!.root as unknown as { children: { children: Record<string, unknown>[] }[] };
    const { actor: _a, turnOrder: _t, ...turn } = root.children[0].children[0];
    root.children[0].children[0] = { ...turn, ...patch };
    const loop = assembleFlow(spec, 'high-card', {}).children[0];
    if (loop.kind !== 'loop') throw new Error('expected loop');
    const node = loop.children[0];
    if (node.kind !== 'turn') throw new Error('expected turn');
    return node.ordering;
  }

  const seat = { kind: 'seat', direction: 'clockwise' };

  it('actor all with no turnOrder is round-robin from seat 1', () => {
    expect(assembleTurn({ actor: 'all' })).toEqual({ kind: 'round-robin' });
  });

  it('startingPlayer: first is round-robin from seat 1', () => {
    expect(assembleTurn({ actor: 'all', turnOrder: { ...seat, startingPlayer: 'first' } }))
      .toEqual({ kind: 'round-robin' });
  });

  it('startingPlayer { stateRef } maps to round-robin start', () => {
    expect(assembleTurn({
      actor: 'all',
      turnOrder: { ...seat, startingPlayer: { stateRef: 'game.property.roundWinner' } },
    })).toEqual({ kind: 'round-robin', start: { kind: 'state-ref', path: 'game.property.roundWinner' } });
  });

  it('actor { player: { stateRef } } maps to single', () => {
    expect(assembleTurn({ actor: { player: { stateRef: 'game.property.roundWinner' } } }))
      .toEqual({ kind: 'single', actor: { kind: 'state-ref', path: 'game.property.roundWinner' } });
  });

  it('rejects actor { player } combined with turnOrder', () => {
    expect(() => assembleTurn({
      actor: { player: { stateRef: 'game.property.roundWinner' } },
      turnOrder: seat,
    })).toThrow('turnOrder is not allowed');
  });

  it.each([
    ['actor { roles }', { actor: { roles: ['dealer'] } }],
    ['actor { where }', { actor: { where: 'not player.property.eliminated' } }],
    ['actor { player: first }', { actor: { player: 'first' } }],
    ['actor { player: random }', { actor: { player: 'random' } }],
    ['ranked turnOrder', { actor: 'all', turnOrder: { kind: 'ranked', by: { playerProperty: 'score' }, order: 'ascending' } }],
    ['explicit turnOrder', { actor: 'all', turnOrder: { kind: 'explicit', players: ['alice', 'bob'] } }],
    ['counter-clockwise', { actor: 'all', turnOrder: { kind: 'seat', direction: 'counter-clockwise' } }],
    ['startingPlayer random', { actor: 'all', turnOrder: { ...seat, startingPlayer: 'random' } }],
    ['startingPlayer { role }', { actor: 'all', turnOrder: { ...seat, startingPlayer: { role: 'dealer' } } }],
    ['startingPlayer { where }', { actor: 'all', turnOrder: { ...seat, startingPlayer: { where: 'player.property.score > 0' } } }],
    ['startingPlayer { highest }', { actor: 'all', turnOrder: { ...seat, startingPlayer: { highest: { playerProperty: 'score' } } } }],
    ['startingPlayer { lowest }', { actor: 'all', turnOrder: { ...seat, startingPlayer: { lowest: { playerProperty: 'score' } } } }],
    ['selector offset', { actor: 'all', turnOrder: { ...seat, startingPlayer: { stateRef: 'game.property.roundWinner', offset: 1 } } }],
  ])('rejects unsupported %s', (_name, patch) => {
    expect(() => assembleTurn(patch)).toThrow('is not yet supported');
  });

  it("Liar's Dice: loser starts the bidding round and takes the review turn", () => {
    const raw = load(readFileSync(join(__dirname, '../../../../gamedef/examples/liars-dice.yaml'), 'utf-8'));
    const result = validate(raw);
    if (!result.valid) throw new Error(JSON.stringify(result.errors, null, 2));
    const gameLoop = assembleFlow(result.spec, 'liars-dice', {}).children[0];
    if (gameLoop.kind !== 'loop') throw new Error('expected loop');
    const [biddingLoop, review] = gameLoop.children;
    if (biddingLoop.kind !== 'loop' || review.kind !== 'turn') throw new Error('unexpected shape');
    const bidding = biddingLoop.children[0];
    if (bidding.kind !== 'turn') throw new Error('expected turn');
    const loser = { kind: 'state-ref', path: 'game.property.roundLoser' };
    expect(bidding.ordering).toEqual({ kind: 'round-robin', start: loser });
    expect(review.ordering).toEqual({ kind: 'single', actor: loser });
  });

  it("Liar's Dice: anonymous flow nodes get unique generated ids", () => {
    const raw = load(readFileSync(join(__dirname, '../../../../gamedef/examples/liars-dice.yaml'), 'utf-8'));
    const result = validate(raw);
    if (!result.valid) throw new Error(JSON.stringify(result.errors, null, 2));
    const gameLoop = assembleFlow(result.spec, 'liars-dice', {}).children[0];
    if (gameLoop.kind !== 'loop') throw new Error('expected loop');
    const [biddingLoop, review] = gameLoop.children;
    if (biddingLoop.kind !== 'loop') throw new Error('expected loop');
    expect([gameLoop.id, biddingLoop.id, biddingLoop.children[0].id, review.id]).toEqual([
      'loop-1',
      'loop-2',
      'turn-1',
      'turn-2',
    ]);
  });

  it('generated ids skip ids the spec already uses', () => {
    const spec = loadHighCardSpec();
    const root = spec.flow!.root as unknown as { children: Array<Record<string, unknown> & { children: Record<string, unknown>[] }> };
    root.children[0].id = 'turn-1';
    delete root.children[0].children[0].id;
    const loop = assembleFlow(spec, 'high-card', {}).children[0];
    if (loop.kind !== 'loop') throw new Error('expected loop');
    expect(loop.id).toBe('turn-1');
    expect(loop.children[0].id).toBe('turn-2');
  });
});

/** High Card with the playTrick turn's grammar replaced. */
function assembleWithGrammar(grammar: Record<string, unknown>) {
  const spec = loadHighCardSpec();
  const root = spec.flow!.root as unknown as { children: { children: Record<string, unknown>[] }[] };
  root.children[0].children[0].grammar = grammar;
  const loop = assembleFlow(spec, 'high-card', {}).children[0];
  if (loop.kind !== 'loop') throw new Error('expected loop');
  const node = loop.children[0];
  if (node.kind !== 'turn') throw new Error('expected turn');
  return { spec, grammar: node.grammar };
}

describe('assembleFlow — repeat until', () => {
  const body = { kind: 'choice', options: [{ kind: 'action', ref: 'playCard' }] };

  it('compiles until to a predicate evaluated with the actor bound; max is preserved', () => {
    const { spec, grammar } = assembleWithGrammar({
      kind: 'repeat', body, count: { until: 'actor.property.score >= 1', max: 4 },
    });
    if (grammar.kind !== 'repeat' || typeof grammar.count !== 'object' || !('endCondition' in grammar.count)) {
      throw new Error('expected a repeat with an endCondition count');
    }
    expect(grammar.count.max).toBe(4);

    const session = assembleSession(spec, 'high-card').createSession('g1', ['alice', 'bob']);
    session.state.players.alice.properties.score = 1;
    session.state.players.bob.properties.score = 0;
    expect(grammar.count.endCondition(session, 'alice')).toBe(true);
    expect(grammar.count.endCondition(session, 'bob')).toBe(false);
  });

  it('omits max when the spec has none', () => {
    const { grammar } = assembleWithGrammar({ kind: 'repeat', body, count: { until: 'game.property.done == true' } });
    if (grammar.kind !== 'repeat' || typeof grammar.count !== 'object' || !('endCondition' in grammar.count)) {
      throw new Error('expected a repeat with an endCondition count');
    }
    expect('max' in grammar.count).toBe(false);
  });

  it('rejects a repeat nested inside another repeat', () => {
    const inner = { kind: 'repeat', body, count: { until: 'game.property.done == true' } };
    expect(() => assembleWithGrammar({ kind: 'repeat', body: inner, count: 2 }))
      .toThrow('a repeat nested inside a repeat is not yet supported');
  });
});

describe('assembleFlow — optional sequence steps', () => {
  const step = (optional?: boolean) => ({ kind: 'action', ref: 'playCard', ...(optional !== undefined && { optional }) });

  it('emits optional parallel to actions when a step is optional', () => {
    const { grammar } = assembleWithGrammar({ kind: 'sequence', steps: [step(), step(true), step(false)] });
    expect(grammar).toEqual({
      kind: 'sequence',
      actions: ['playCard', 'playCard', 'playCard'],
      optional: [false, true, false],
    });
  });

  it('omits optional when no step is optional', () => {
    const { grammar } = assembleWithGrammar({ kind: 'sequence', steps: [step(), step(false)] });
    expect(grammar).toEqual({ kind: 'sequence', actions: ['playCard', 'playCard'] });
  });

  it('carries optional on a sequence that is the body of a repeat', () => {
    const { grammar } = assembleWithGrammar({
      kind: 'repeat',
      count: 2,
      body: { kind: 'sequence', steps: [step(), step(true)] },
    });
    expect(grammar).toEqual({
      kind: 'repeat',
      count: 2,
      body: { kind: 'sequence', actions: ['playCard', 'playCard'], optional: [false, true] },
    });
  });
});

describe('assembleFlow — condition win conditions', () => {
  it('binds player.* to each evaluated player', () => {
    const spec = loadHighCardSpec();
    const root = spec.flow!.root as unknown as { winConditions?: unknown[] };
    root.winConditions = [{ rule: 'condition', condition: 'not player.property.eliminated' }];
    const game = assembleFlow(spec, 'high-card', {});
    const session = assembleSession(spec, 'high-card').createSession('g1', ['alice', 'bob']);
    session.state.players.alice.properties.eliminated = true;

    const wc = game.winConditions![0];
    if (wc.rule !== 'condition') throw new Error('expected condition rule');
    expect(wc.condition(session, 'alice')).toBe(false);
    expect(wc.condition(session, 'bob')).toBe(true);
  });

  it('rejects actor paths (no actor exists at game end)', () => {
    const spec = loadHighCardSpec();
    const root = spec.flow!.root as unknown as { winConditions?: unknown[] };
    root.winConditions = [{ rule: 'condition', condition: 'actor.property.score >= 2' }];
    expect(() => assembleFlow(spec, 'high-card', {})).toThrow("references 'actor'");
  });
});

describe('computed state properties', () => {
  // Computed properties are never stored; every read path must go through the accessors.
  function specWithComputed() {
    const spec = loadHighCardSpec();
    const state = spec.state as unknown as {
      game: { properties: unknown[] };
      player: { properties: unknown[] };
    };
    state.player.properties.push({ id: 'handSize', type: { kind: 'number' }, computed: { inventory: 'hand', aggregate: 'count' } });
    state.game.properties.push({ id: 'tableSize', type: { kind: 'number' }, computed: { inventory: 'table', aggregate: 'count' } });
    return spec;
  }

  function setWinConditions(spec: ReturnType<typeof specWithComputed>, winConditions: unknown[]) {
    (spec.flow!.root as unknown as { winConditions?: unknown[] }).winConditions = winConditions;
  }

  function sessionWithCards(spec: ReturnType<typeof specWithComputed>): GameSession {
    const session = assembleSession(spec, 'high-card').createSession('g1', ['alice', 'bob']);
    const hand = (id: string) => session.state.players[id].inventories.hand as BagInventoryData;
    hand('alice').pieceIds.push('card1', 'card2');
    hand('bob').pieceIds.push('card3');
    (session.state.gameInventories.table as BagInventoryData).pieceIds.push('card4');
    return session;
  }

  it('resolves a computed player property in an expression', () => {
    const spec = specWithComputed();
    setWinConditions(spec, [{ rule: 'condition', condition: 'player.property.handSize >= 2' }]);
    const wc = assembleFlow(spec, 'high-card', {}).winConditions![0];
    if (wc.rule !== 'condition') throw new Error('expected condition rule');
    const session = sessionWithCards(spec);
    expect(wc.condition(session, 'alice')).toBe(true);
    expect(wc.condition(session, 'bob')).toBe(false);
  });

  it('sums a computed player property over players', () => {
    const spec = specWithComputed();
    setWinConditions(spec, [{ rule: 'condition', condition: 'sum(players, player.property.handSize) == 3' }]);
    const wc = assembleFlow(spec, 'high-card', {}).winConditions![0];
    if (wc.rule !== 'condition') throw new Error('expected condition rule');
    expect(wc.condition(sessionWithCards(spec), 'alice')).toBe(true);
  });

  it('resolves a computed game property in an expression', () => {
    const spec = specWithComputed();
    setWinConditions(spec, [{ rule: 'condition', condition: 'game.property.tableSize == 1' }]);
    const wc = assembleFlow(spec, 'high-card', {}).winConditions![0];
    if (wc.rule !== 'condition') throw new Error('expected condition rule');
    expect(wc.condition(sessionWithCards(spec), 'alice')).toBe(true);
  });

  it('ranks players by a computed player property', () => {
    const spec = specWithComputed();
    setWinConditions(spec, [{ rule: 'ranking', property: 'player.property.handSize', order: 'highest' }]);
    const wc = assembleFlow(spec, 'high-card', {}).winConditions![0];
    if (wc.rule !== 'ranking') throw new Error('expected ranking rule');
    const session = sessionWithCards(spec);
    expect(wc.value(session, 'alice')).toBe(2);
    expect(wc.value(session, 'bob')).toBe(1);
  });
});

describe('assembleModule — High Card', () => {
  const spec = loadHighCardSpec();
  const mod = assembleModule(spec, 'high-card');

  it('produces a CompiledGameModule with correct specId and metadata', () => {
    expect(mod.specId).toBe('high-card');
    expect(mod.metadata.name).toBe('High Card');
    expect(mod.metadata.playerCount).toEqual({ min: 2, max: 2 });
  });

  it('registers the dominant-gamepiece executor', () => {
    expect(mod.effects['chaincraft:dominant-gamepiece']).toBeDefined();
    expect(mod.effects['chaincraft:dominant-gamepiece'].kind).toBe('effect-executor');
  });

  it('effectDefs contains the dominant-gamepiece resolve ref', () => {
    expect(mod.effectDefs['chaincraft:dominant-gamepiece:resolve']).toBeDefined();
    expect(mod.effectDefs['chaincraft:dominant-gamepiece:resolve'].kind).toBe('chaincraft:dominant-gamepiece');
  });

  it('effectDefs contains all named effects from the spec', () => {
    const expectedIds = [
      'fillDeck', 'shuffleDeck', 'dealCards', 'announceStart',
      'awardTrick', 'announceTrick', 'clearTable', 'resetRoundWinner',
    ];
    for (const id of expectedIds) {
      expect(mod.effectDefs[id]).toBeDefined();
    }
  });

  it('actions map contains playCard', () => {
    expect(mod.actions.playCard).toBeDefined();
    expect(mod.actions.playCard.segments[0].inputs).toHaveLength(1);
  });

  it('passes link/validate (no unresolved refs)', () => {
    // If assembleModule doesn't throw, link/validate passed
    expect(() => assembleModule(spec, 'high-card')).not.toThrow();
  });

  it('throws CompileError with structured issues for a flow hook ref to a missing effect', () => {
    const knownIds = Object.keys(assembleModule(loadHighCardSpec(), 'high-card').effectDefs).sort();
    const broken = loadHighCardSpec();
    const root = broken.flow!.root as unknown as { hooks: { onEnter: Array<{ effectRef: string }> } };
    root.hooks.onEnter[0] = { effectRef: 'fillDec' };

    let error: unknown;
    try {
      assembleModule(broken, 'high-card');
    } catch (e) {
      error = e;
    }

    expect(error).toBeInstanceOf(CompileError);
    const issues = (error as CompileError).issues;
    expect(issues).toHaveLength(1);
    expect(issues[0]).toEqual({
      code: 'unresolved-ref',
      ref: 'fillDec',
      knownIds,
      message: 'Flow hook ref "fillDec" has no effectDef',
    });
    expect(knownIds).toContain('fillDeck');
    expect((error as CompileError).message).toBe(
      'Module link/validate failed:\n  Flow hook ref "fillDec" has no effectDef',
    );
  });

  it('reports unresolved action effect refs with unresolved-ref', () => {
    const knownIds = Object.keys(assembleModule(loadHighCardSpec(), 'high-card').effectDefs).sort();
    const broken = loadHighCardSpec();
    broken.actions!.actions[0].steps.push({ effectRef: 'nope' } as never);

    const issues = compileIssues(() => assembleModule(broken, 'high-card'));

    expect(issues).toEqual([
      {
        code: 'unresolved-ref',
        ref: 'nope',
        knownIds,
        message: 'Action "playCard" effect ref "nope" has no effectDef',
      },
    ]);
  });

  it('reports an effect kind with no executor with no-executor', () => {
    const broken = loadHighCardSpec();
    broken.effects!.effects.push({ id: 'mystery', effect: 'no-such-kind' } as never);

    const issues = compileIssues(() => assembleModule(broken, 'high-card'));

    expect(issues).toEqual([
      {
        code: 'no-executor',
        ref: 'mystery',
        message: 'Effect def "mystery" uses kind "no-such-kind" — no executor registered',
      },
    ]);
  });

  it('reports a passive activation for an unknown piece with unknown-piece', () => {
    const passive = { binding: { kind: 'piece', pieceId: 'ghost' } } as never;
    const issues = compileIssues(() =>
      linkAndValidate({ kind: 'game', children: [] } as never, {}, {}, {}, [passive], new Set(['card2', 'card1'])),
    );

    expect(issues).toEqual([
      {
        code: 'unknown-piece',
        ref: 'ghost',
        knownIds: ['card1', 'card2'],
        message: 'Passive activation for unknown pieceId "ghost"',
      },
    ]);
  });
});

function compileIssues(fn: () => unknown) {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(CompileError);
    return (e as CompileError).issues;
  }
  throw new Error('expected CompileError');
}

describe('assembled High Card — e2e setup', () => {
  it('starts a game session and fires onEnter hooks (cards dealt)', async () => {
    const spec = loadHighCardSpec();
    const mod = assembleModule(spec, 'high-card');

    const messages: string[] = [];
    const controller = new GameController(mod, {
      events: {
        onMessage: (msg) => messages.push(msg.template),
      },
    });

    await controller.init('game1', ['alice', 'bob']);
    const state = controller.getState();

    // fillDeck + shuffleDeck + dealCards should have moved 3 cards to each hand
    const aliceHand = state.players.alice.inventories.hand;
    const bobHand = state.players.bob.inventories.hand;
    const aliceCount = 'pieceIds' in aliceHand ? aliceHand.pieceIds.length : 0;
    const bobCount = 'pieceIds' in bobHand ? bobHand.pieceIds.length : 0;

    expect(aliceCount).toBe(3);
    expect(bobCount).toBe(3);

    // announceStart message should have fired (onMessage receives the rendered text)
    expect(messages.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// walkEffectBody — { expr } compilation
// ---------------------------------------------------------------------------

describe('walkEffectBody — { expr } compilation', () => {
  it('compiles { expr: string } value to a CompiledValueFn', () => {
    const body = walkEffectBody({
      kind: 'set-state',
      target: 'game',
      property: 'score',
      value: { expr: 'game.property.score + 1' },
    } as never);
    expect(typeof (body.value as Record<string, unknown>).expr).toBe('function');
  });

  it('compiled { expr } evaluates correctly against a mock session', () => {
    const body = walkEffectBody({
      kind: 'set-state',
      target: 'game',
      property: 'score',
      value: { expr: 'game.property.score + 1' },
    } as never);

    const mockSession = {
      players: ['alice'],
      config: { gameProperties: {}, playerProperties: {} },
      state: {
        gameProperties: { score: 5 },
        gameInventories: {},
        players: { alice: { properties: {}, inventories: {} } },
        gamepieces: {},
      },
    } as never;
    const mockCtx = { actorId: 'alice', actionInputs: {}, effectDef: {} } as never;

    const exprFn = (body.value as Record<string, unknown>).expr as (s: never, c: never) => unknown;
    expect(exprFn(mockSession, mockCtx)).toBe(6);
  });

  it('compiled { expr } resolves source piece property', () => {
    const body = walkEffectBody({
      kind: 'set-state',
      target: 'game',
      property: 'lastAttack',
      value: { expr: 'source.property.attack' },
    } as never, { passive: true });

    const mockSession = {
      players: [],
      config: { gameProperties: {}, playerProperties: {} },
      state: {
        gameProperties: {},
        gameInventories: {},
        players: {},
        gamepieces: { 'sword-1': { typeId: 'weapon', properties: { attack: 7 } } },
      },
    } as never;
    const mockCtx = { actorId: null, actionInputs: {}, effectDef: {}, sourcePieceId: 'sword-1' } as never;

    const exprFn = (body.value as Record<string, unknown>).expr as (s: never, c: never) => unknown;
    expect(exprFn(mockSession, mockCtx)).toBe(7);
  });

  it('passthrough: non-expr value fields are unchanged', () => {
    const body = walkEffectBody({
      kind: 'set-state',
      target: 'game',
      property: 'score',
      value: 42,
    } as never);
    expect(body.value).toBe(42);
  });

  it('compiles a { where } player target into a per-player filter', () => {
    const body = walkEffectBody({
      kind: 'set-state',
      path: 'player.property.eliminated',
      value: true,
      target: { where: 'count(player.inventory.hand) == 0' },
    } as never);
    const target = body.target as { where: (s: never, p: string) => boolean };

    const mockSession = {
      players: ['alice', 'bob'],
      config: { gameProperties: {}, playerProperties: {} },
      state: {
        gameProperties: {},
        gameInventories: {},
        players: {
          alice: { properties: {}, inventories: { hand: { structure: 'none', pieceIds: ['c1'] } } },
          bob: { properties: {}, inventories: { hand: { structure: 'none', pieceIds: [] } } },
        },
        gamepieces: {},
      },
    } as never;
    expect(target.where(mockSession, 'alice')).toBe(false);
    expect(target.where(mockSession, 'bob')).toBe(true);
  });

  it('compiles a { where } player condition on a gamepiece selector', () => {
    const body = walkEffectBody({
      effect: 'hide',
      pieces: {
        player: { where: 'count(player.inventory.hand) == 0' },
        inventory: 'hand',
        select: 'all',
      },
    } as never);
    const player = (body.pieces as { player: { where: unknown } }).player;
    expect(typeof player.where).toBe('function');
  });

  it('compiles a { where } message recipient', () => {
    const body = walkEffectBody({
      effect: 'message',
      to: { where: 'player.property.score > 0' },
      template: 'hi',
    } as never);
    expect(typeof (body.to as { where: unknown }).where).toBe('function');
  });
});

describe("walkEffectBody — expression roots", () => {
  it("allows target in an update value and rejects it in a set-state value", () => {
    expect(() =>
      walkEffectBody({
        effect: "update",
        pieces: { inventory: "board", select: "all" },
        property: "power",
        value: { expr: "target.property.power + 1" },
      } as never),
    ).not.toThrow();
    expect(() =>
      walkEffectBody({
        effect: "set-state",
        path: "game.property.x",
        value: { expr: "target.property.power" },
      } as never),
    ).toThrow("'target' is not available");
  });

  it("allows source only when the effect declares a source or is a passive", () => {
    const effect = { effect: "set-state", path: "game.property.x", value: { expr: "source.property.attack" } };
    expect(() => walkEffectBody(effect as never)).toThrow("'source' is not available");
    expect(() => walkEffectBody({ ...effect, source: { param: "attacker" } } as never)).not.toThrow();
    expect(() => walkEffectBody(effect as never, { passive: true })).not.toThrow();
  });

  it("allows trigger only in passives", () => {
    const effect = { effect: "set-state", path: "game.property.x", value: { expr: "trigger.delta" } };
    expect(() => walkEffectBody(effect as never)).toThrow("'trigger' is not available");
    expect(() => walkEffectBody(effect as never, { passive: true })).not.toThrow();
  });

  it("binds the candidate as target in a selector filter", () => {
    expect(() =>
      walkEffectBody({
        effect: "move",
        from: {
          inventory: "hand",
          select: "all",
          filter: "count(actor.inventory.hand, piece.property.rank == target.property.rank) == 4",
        },
        to: { inventory: "books" },
      } as never),
    ).not.toThrow();
  });

  it("rejects input in a player { where }, which has no action inputs", () => {
    expect(() =>
      walkEffectBody({
        effect: "message",
        to: { where: "player.id == input.target" },
        template: "hi",
      } as never),
    ).toThrow("'input' is not available");
  });
});
