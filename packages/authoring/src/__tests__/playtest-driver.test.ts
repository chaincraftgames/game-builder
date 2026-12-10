import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { validate } from "@chaincraft/gamedef/validator";
import { assembleModule } from "@chaincraft/compiler";
import type { CompiledGameModule } from "@chaincraft/runtime";
import { GameRuntimeError, StepBudgetExceededError } from "@chaincraft/runtime";
import { MAX_GENERATED_RETRIES, playGame } from "../tools/playtest/driver.js";
import type { GameOptions, TranscriptEntry } from "../tools/playtest/driver.js";

const EXAMPLES_DIR = fileURLToPath(new URL("../../../gamedef/examples/", import.meta.url));

type Raw = Record<string, any>;

function highCard(patch?: (raw: Raw) => void): CompiledGameModule {
  const raw = yaml.load(readFileSync(`${EXAMPLES_DIR}high-card.yaml`, "utf8")) as Raw;
  patch?.(raw);
  const result = validate(raw);
  if (!result.valid || !result.spec) throw new Error(JSON.stringify(result.errors, null, 2));
  return assembleModule(result.spec, "high-card");
}

const addInput = (input: Raw) => (raw: Raw) => raw.actions.actions[0].steps.unshift(input);

const options = (module: CompiledGameModule, overrides: Partial<GameOptions> = {}): GameOptions => ({
  module,
  players: ["p1", "p2"],
  gameSeed: 1,
  policySeed: 1,
  maxDecisions: 2000,
  ...overrides,
});

type Decision = Extract<TranscriptEntry, { kind: "decision" }>;
const decisions = (transcript: TranscriptEntry[]): Decision[] =>
  transcript.filter((e): e is Decision => e.kind === "decision");

describe("playGame on High Card", () => {
  const module = highCard();

  it("completes a game with an outcome", async () => {
    const result = await playGame(options(module));
    expect(result.end.kind).toBe("complete");
    expect(result.decisions).toBe(decisions(result.transcript).length);
    expect(result.transcript.at(-1)).toMatchObject({ kind: "complete" });
    expect(result.transcript.some((e) => e.kind === "turn:start")).toBe(true);
    expect(result.transcript.some((e) => e.kind === "message")).toBe(true);
  });

  it("is deterministic: same seeds give an identical result", async () => {
    const [a, b] = await Promise.all([playGame(options(module)), playGame(options(module))]);
    expect(b).toEqual(a);
  });

  it("varies with the seeds", async () => {
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((seed) => playGame(options(module, { gameSeed: seed, policySeed: seed }))),
    );
    expect(new Set(results.map((r) => JSON.stringify(r.transcript))).size).toBeGreaterThan(1);
  });

  it("takes every decision value from the offered set", async () => {
    for (const seed of [1, 2, 3]) {
      const { transcript } = await playGame(options(module, { gameSeed: seed, policySeed: seed }));
      for (const decision of decisions(transcript)) {
        if (decision.offered) {
          const offered: unknown[] = [
            ...decision.offered.actions.map((actionId) => ({ kind: "act", actionId })),
            ...(decision.offered.canPass ? [{ kind: "pass" }] : []),
          ];
          expect(offered).toContainEqual(decision.value);
        } else {
          expect(decision.options).toContain(decision.value);
        }
      }
    }
  });

  it("stops at maxDecisions", async () => {
    const result = await playGame(options(module, { maxDecisions: 2 }));
    expect(result.end).toEqual({ kind: "max-decisions" });
    expect(result.decisions).toBe(2);
  });

  it("includes computed properties in the final state", async () => {
    const withComputed = highCard((raw) => {
      raw.state.player.properties.push({
        id: "handSize",
        type: { kind: "number", min: 0 },
        computed: { inventory: "hand", aggregate: "count" },
      });
    });
    const { final } = await playGame(options(withComputed));
    for (const player of Object.values(final!.players)) {
      expect(player.properties.handSize).toBe(player.inventories.hand);
    }
  });
});

describe("playGame generated values", () => {
  it("draws an unlisted number inside its bounds", async () => {
    const module = highCard(addInput({ input: "bid", type: { kind: "number", min: 1, max: 100 } }));
    const result = await playGame(options(module));
    expect(result.end.kind).toBe("complete");
    const bids = decisions(result.transcript).filter((d) => d.inputId === "bid");
    expect(bids.length).toBeGreaterThan(0);
    for (const bid of bids) {
      expect(bid.options).toBeUndefined();
      expect(Number.isInteger(bid.value)).toBe(true);
      expect(bid.value as number).toBeGreaterThanOrEqual(1);
      expect(bid.value as number).toBeLessThanOrEqual(100);
    }
  });

  it("draws a fractional number when integer is false", async () => {
    const module = highCard(addInput({ input: "bid", type: { kind: "number", min: 0, max: 1, integer: false } }));
    const result = await playGame(options(module));
    expect(result.end.kind).toBe("complete");
    const bids = decisions(result.transcript).filter((d) => d.inputId === "bid");
    expect(bids.some((d) => !Number.isInteger(d.value))).toBe(true);
    for (const bid of bids) {
      expect(bid.value as number).toBeGreaterThanOrEqual(0);
      expect(bid.value as number).toBeLessThanOrEqual(1);
    }
  });

  it("draws an unbounded number from 0 to 10", async () => {
    const module = highCard(addInput({ input: "bid", type: { kind: "number" } }));
    const result = await playGame(options(module));
    const bids = decisions(result.transcript).filter((d) => d.inputId === "bid");
    expect(bids.length).toBeGreaterThan(0);
    for (const bid of bids) {
      expect(bid.value as number).toBeGreaterThanOrEqual(0);
      expect(bid.value as number).toBeLessThanOrEqual(10);
    }
  });

  it("answers a string input with fixed text", async () => {
    const module = highCard(addInput({ input: "note", type: { kind: "string" } }));
    const result = await playGame(options(module));
    expect(result.end.kind).toBe("complete");
    expect(decisions(result.transcript).filter((d) => d.inputId === "note").map((d) => d.value)).not.toHaveLength(0);
    for (const note of decisions(result.transcript).filter((d) => d.inputId === "note")) {
      expect(note.value).toBe("playtest");
    }
  });

  it("retries a rejected generated value, then reports playtest-unsupported", async () => {
    const module = highCard(
      addInput({ input: "bid", type: { kind: "number", min: 1, max: 100 }, validation: "input.bid > 1000" }),
    );
    const result = await playGame(options(module));
    expect(result.end).toMatchObject({
      kind: "error",
      attribution: { code: "playtest-unsupported", category: "unsupported" },
      message: "playtest couldn't find an accepted value for input \"bid\"",
      input: { inputId: "bid" },
    });
    // Rejected attempts are not recorded as decisions.
    expect(decisions(result.transcript).filter((d) => d.inputId === "bid")).toHaveLength(0);
    expect(MAX_GENERATED_RETRIES).toBe(10);
  });

  it("accepts a value found on a retry", async () => {
    // Half of the draws are rejected, so games need retries but still finish.
    const module = highCard(
      addInput({ input: "bid", type: { kind: "number", min: 1, max: 100 }, validation: "input.bid > 50" }),
    );
    const result = await playGame(options(module));
    expect(result.end.kind).toBe("complete");
    for (const bid of decisions(result.transcript).filter((d) => d.inputId === "bid")) {
      expect(bid.value as number).toBeGreaterThan(50);
    }
  });
});

describe("playGame with an inventory-position input", () => {
  const SPEC = `
metadata:
  name: Grid Moves
  playerCount: { min: 2, max: 2 }
gamepieceTypes:
  types:
    - id: unit
      category: token
      description: A unit placed on the board.
      properties:
        - id: owner
          label: Owner
          type: { kind: string }
          mutable: true
          visibility: always
          description: Id of the player who placed the unit.
inventories:
  types:
    - id: reserve
      scope: { kind: player }
      accepts: [unit]
      visibility: owner
      description: Units not yet placed.
    - id: board
      scope: { kind: game }
      structure: grid
      gridDimensions: { rows: 3, columns: 3 }
      accepts: [unit]
      visibility: always
      description: The board.
effects:
  effects:
    - id: deal
      effect: distribute
      from: { inventory: "game:unassigned", select: top, ofType: unit }
      to: { inventory: reserve }
      count: 3
actions:
  actions:
    - id: place
      label: Place
      description: Place a unit on an empty cell.
      steps:
        - input: dest
          label: Cell
          type: { kind: inventory-position, inventory: board, filter: cell.empty }
        - effect: update
          pieces: { inventory: reserve, select: top }
          property: owner
          value: { actor: true }
        - effect: move
          from: { inventory: reserve, select: top }
          to: { inventory: board, at: { param: dest } }
    - id: move
      label: Move
      description: Move one of your units up to two steps through empty cells or your own units.
      steps:
        - input: unit
          label: Unit
          type: { kind: gamepiece-select, inventory: board, filter: piece.property.owner == actor.id }
        - input: dest
          label: Cell
          type:
            kind: inventory-position
            inventory: board
            filter: 'cell.empty and reachable(input.unit, cell, 2, "orthogonal", cell.empty or cell.piece.property.owner == actor.id)'
        - effect: move
          from: { inventory: board, select: { id: { param: unit } } }
          to: { inventory: board, at: { param: dest } }
flow:
  root:
    kind: game
    label: Grid Moves
    hooks:
      onEnter:
        - effectRef: deal
    children:
      - kind: loop
        id: rounds
        count: 3
        children:
          - kind: turn
            id: acting
            actor: all
            turnOrder: { kind: seat, direction: clockwise }
            grammar:
              kind: choice
              options:
                - { kind: action, ref: place }
                - { kind: action, ref: move }
catalog:
  entries:
    - { typeId: unit, properties: { owner: "" }, quantity: 6 }
`;

  const gridModule = (): CompiledGameModule => {
    const result = validate(yaml.load(SPEC));
    if (!result.valid || !result.spec) throw new Error(JSON.stringify(result.errors, null, 2));
    return assembleModule(result.spec, "grid-moves");
  };

  it("picks every cell from the engine's offered cells and completes", async () => {
    const module = gridModule();
    const cellKeys = new Set(Array.from({ length: 9 }, (_, i) => `${Math.floor(i / 3)}:${i % 3}`));
    let moveDecisions = 0;
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const result = await playGame(options(module, { gameSeed: seed, policySeed: seed }));
      expect(result.end.kind).toBe("complete");
      const cellDecisions = decisions(result.transcript).filter((d) => d.inputId === "dest");
      expect(cellDecisions.length).toBeGreaterThan(0);
      for (const d of cellDecisions) {
        expect(d.options).toBeDefined();
        expect(d.options).toContain(d.value);
        expect(cellKeys.has(d.value as string)).toBe(true);
      }
      moveDecisions += decisions(result.transcript).filter((d) => d.inputId === "unit").length;
    }
    expect(moveDecisions).toBeGreaterThan(0);
  });

  it("is deterministic: same seeds give an identical result", async () => {
    const module = gridModule();
    const [a, b] = await Promise.all([playGame(options(module)), playGame(options(module))]);
    expect(b).toEqual(a);
  });
});

describe("playGame failures", () => {
  const base = highCard();

  it("classifies a runtime fault through the attribution table", async () => {
    const faulty: CompiledGameModule = {
      ...base,
      createSession: () => {
        throw new GameRuntimeError("no-legal-actions", "nothing to play");
      },
    };
    const result = await playGame(options(faulty));
    expect(result.end).toMatchObject({
      kind: "error",
      attribution: { code: "playtest-no-legal-actions", category: "spec" },
      message: "nothing to play",
    });
  });

  it("reports an unrecognized throw as runtime-error", async () => {
    const faulty: CompiledGameModule = {
      ...base,
      createSession: () => {
        throw new TypeError("boom");
      },
    };
    const result = await playGame(options(faulty));
    expect(result.end).toMatchObject({ kind: "error", attribution: { code: "runtime-error" }, message: "boom" });
  });

  it("reports playtest-unsupported for an input with no options and no generator", async () => {
    const module: CompiledGameModule = {
      ...base,
      createSession: (gameId, players, opts) => {
        const session = base.createSession(gameId, players, opts);
        // No hand inventory: the gamepiece-select has nothing to list.
        Object.assign(session, { config: { ...session.config, inventories: {} } });
        return session;
      },
    };
    const result = await playGame(options(module));
    expect(result.end).toMatchObject({
      kind: "error",
      attribution: { code: "playtest-unsupported", category: "unsupported" },
      message: "playtest can't generate a value for input \"card\" (kind \"gamepiece-select\")",
      input: { inputId: "card" },
    });
  });

  it("carries the node id of a step-budget fault", async () => {
    const faulty: CompiledGameModule = {
      ...base,
      createSession: () => {
        throw new StepBudgetExceededError(10, "loop-1");
      },
    };
    const result = await playGame(options(faulty));
    expect(result.end).toMatchObject({
      kind: "error",
      attribution: { code: "playtest-runaway" },
      nodeId: "loop-1",
    });
  });
});

describe("playGame with a viewer", () => {
  const module = highCard();
  const play = (viewer?: string) =>
    playGame(options(module, { ...(viewer !== undefined && { viewer }) }));

  it("plays the same game as without a viewer", async () => {
    const [plain, viewed] = await Promise.all([play(), play("p1")]);
    const { view, ...rest } = viewed;
    expect(view?.viewer).toBe("p1");
    expect(rest).toEqual(plain);
  });

  it("shows the viewer's own deal and redacts the opponent's", async () => {
    const { view } = await play("p1");
    const dealt = view!.transcript.flatMap((e) =>
      e.kind === "change" && e.change.kind === "pieces:distributed" ? e.change.deals : [],
    );
    const own = dealt.filter((d) => d.to.inventory.ownerId === "p1");
    const other = dealt.filter((d) => d.to.inventory.ownerId === "p2");
    expect(own.length).toBeGreaterThan(0);
    expect(own.every((d) => d.pieceId !== "__redacted__")).toBe(true);
    expect(other.length).toBeGreaterThan(0);
    expect(other.every((d) => d.pieceId === "__redacted__")).toBe(true);
  });

  it("hides the other player's answers but keeps the viewer's", async () => {
    const { view } = await play("p1");
    const cards = decisions(view!.transcript).filter((d) => d.inputId === "card");
    expect(cards.length).toBeGreaterThan(0);
    for (const d of cards) {
      if (d.playerId === "p1") expect(d.hidden).toBeUndefined();
      else expect(d).toMatchObject({ hidden: true, value: null });
    }
  });

  it("keeps the other player's action choices, which start publicly", async () => {
    const { view } = await play("p1");
    const choices = decisions(view!.transcript).filter((d) => d.offered !== undefined || d.inputId === "act");
    for (const d of choices) expect(d.hidden).toBeUndefined();
  });

  it("gives the viewer's final state with counts only where the engine allows", async () => {
    const { view, final } = await play("p1");
    expect(view!.final!.players.p1.properties).toEqual(final!.players.p1.properties);
    expect(view!.final!.game.inventories.deck).toBe(final!.game.inventories.deck);
  });
});
