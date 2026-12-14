/**
 * HiddenPieceIdsValidator — id-identifies-hidden-piece.
 */

import { describe, expect, it } from "@jest/globals";
import { validate } from "../../src/validator/index.js";

type Raw = Record<string, any>;

const CODE = "id-identifies-hidden-piece";

const property = (id: string, visibility: string, extra: Raw = {}) => ({
  id,
  type: { kind: "string" },
  mutable: false,
  visibility,
  ...extra,
});

const effect = (id: string, select: unknown = "top") => ({
  id,
  effect: "move",
  from: { inventory: "src", select },
  to: { inventory: "dst" },
});

function spec(properties: Raw[], entries: Raw[], effects: Raw[] = [effect("used")]): Raw {
  return {
    metadata: { name: "Test Game", playerCount: { min: 2, max: 2 } },
    gamepieceTypes: { types: [{ id: "card", category: "card", properties }] },
    catalog: { entries },
    effects: { effects },
    actions: { actions: [{ id: "play", label: "play", description: "play", steps: [{ effectRef: "used" }] }] },
    flow: {
      root: {
        kind: "game",
        children: [
          { kind: "loop", count: 1, children: [{ kind: "turn", actor: "all", grammar: { kind: "action", ref: "play" } }] },
        ],
      },
    },
  };
}

function warnings(raw: Raw) {
  const result = validate(raw);
  expect(result.errors).toEqual([]);
  return result.warnings.filter((w) => w.code === CODE);
}

describe("id-identifies-hidden-piece", () => {
  it("warns that an unreferenced id can be removed", () => {
    const raw = spec([property("element", "owner")], [{ id: "sunCard", typeId: "card", properties: { element: "sun" } }]);
    expect(warnings(raw)).toEqual([
      {
        path: "catalog.entries[0]",
        severity: "warning",
        code: CODE,
        message:
          "id `sunCard` lets every player who can see this piece identify it, although `element` is hidden. Nothing references it; remove it.",
      },
    ]);
  });

  it("asks whether players may know the piece when the id is referenced", () => {
    const raw = spec(
      [property("element", "never")],
      [{ id: "sunCard", typeId: "card", properties: { element: "sun" } }],
      [effect("used", { id: "sunCard" })],
    );
    expect(warnings(raw)).toEqual([
      expect.objectContaining({
        path: "catalog.entries[0]",
        message:
          "id `sunCard` lets every player who can see this piece identify it, although `element` is hidden. Keep it only if players may know which piece this is.",
      }),
    ]);
  });

  it("treats an id used in an expression as referenced", () => {
    const used = effect("used", "all");
    used.from = { ...used.from, filter: "piece.property.element == sunCard" } as typeof used.from;
    const raw = spec([property("element", "owner")], [{ id: "sunCard", typeId: "card" }], [used]);
    expect(warnings(raw)[0]?.message).toContain("Keep it only if");
  });

  it("does not count the entry's own id or a description as a reference", () => {
    const raw = spec([property("element", "owner", { description: "sunCard element" })], [{ id: "sunCard", typeId: "card" }]);
    expect(warnings(raw)[0]?.message).toContain("Nothing references it");
  });

  it("does not warn for a type whose properties are all public", () => {
    const raw = spec([property("name", "always")], [{ id: "sunCard", typeId: "card", properties: { name: "Sun" } }]);
    expect(warnings(raw)).toEqual([]);
  });

  it("ignores hidden runtime properties", () => {
    const raw = spec(
      [property("name", "always"), property("flag", "never", { mutable: true, source: "runtime", default: "x" })],
      [{ id: "sunCard", typeId: "card", properties: { name: "Sun" } }],
    );
    expect(warnings(raw)).toEqual([]);
  });

  it("does not warn for an entry without an id", () => {
    const raw = spec([property("element", "owner")], [{ typeId: "card", properties: { element: "sun" } }]);
    expect(warnings(raw)).toEqual([]);
  });
});
