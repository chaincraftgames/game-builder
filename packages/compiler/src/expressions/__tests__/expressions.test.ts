// ---------------------------------------------------------------------------
// Expression compiler — table-driven tests
//
// Tests the full pipeline: input string → tokenize → parse → evaluate
// against synthetic EvalContext snapshots.
// ---------------------------------------------------------------------------

import { compileExpression, compilePredicate, parseExpression, ExpressionError, EXPRESSION_FUNCTIONS, referencedInputs, referencedInputPaths, spatialPositionInputs } from '../index.js';
import type { EvalContext, InventoryLike } from '../index.js';
import { positionOfPiece } from '../positions.js';

// --- Test helpers -----------------------------------------------------------

/** Minimal context with game properties and two players. */
function makeCtx(overrides?: Partial<EvalContext>): EvalContext {
  return {
    gameProperties: { tricksPlayed: 3, winner: 'alice', roundWinner: '' },
    gameInventories: {
      deck: { pieceIds: [] },
      table: { pieceIds: ['card-1', 'card-5'] },
      discard: { pieceIds: ['card-2', 'card-3', 'card-4', 'card-6'] },
    },
    players: {
      alice: {
        properties: { score: 2, ready: true, eliminated: false },
        inventories: { hand: { pieceIds: ['card-1'] } },
      },
      bob: {
        properties: { score: 1, ready: true, eliminated: false },
        inventories: { hand: { pieceIds: [] } },
      },
    },
    gamepieces: {
      'card-1': { typeId: 'card', properties: { value: 1 } },
      'card-5': { typeId: 'card', properties: { value: 5 } },
    },
    playerIds: ['alice', 'bob'],
    actorId: 'alice',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Literals & paths
// ---------------------------------------------------------------------------

describe('literals', () => {
  it.each([
    ['42', 42],
    ['-7', -7],
    ['3.14', 3.14],
    ['"hello"', 'hello'],
    ["'world'", 'world'],
    ['true', true],
    ['false', false],
  ])('evaluates %s → %p', (input, expected) => {
    const fn = compileExpression(input);
    expect(fn(makeCtx())).toBe(expected);
  });
});

describe('path resolution', () => {
  const ctx = makeCtx();

  it('resolves game.property.X', () => {
    expect(compileExpression('game.property.tricksPlayed')(ctx)).toBe(3);
    expect(compileExpression('game.property.winner')(ctx)).toBe('alice');
    expect(compileExpression('game.property.roundWinner')(ctx)).toBe('');
  });

  it('resolves actor.property.X', () => {
    expect(compileExpression('actor.property.score')(ctx)).toBe(2);
  });

  it('resolves actor.property for different actors', () => {
    const bobCtx = makeCtx({ actorId: 'bob' });
    expect(compileExpression('actor.property.score')(bobCtx)).toBe(1);
  });

  it('resolves game.inventory.X (returns inventory object)', () => {
    const inv = compileExpression('game.inventory.deck')(ctx);
    expect(inv).toEqual({ pieceIds: [] });
  });

  it('resolves actor.inventory.X', () => {
    const inv = compileExpression('actor.inventory.hand')(ctx);
    expect(inv).toEqual({ pieceIds: ['card-1'] });
  });

  it('returns undefined for missing properties', () => {
    expect(compileExpression('game.property.nonexistent')(ctx)).toBeUndefined();
  });

  it('throws on unknown root', () => {
    expect(() => compileExpression('foo.property.x')(ctx)).toThrow(ExpressionError);
  });

  it('throws on missing actorId', () => {
    const noActor = makeCtx({ actorId: undefined });
    expect(() => compileExpression('actor.property.score')(noActor)).toThrow('no actorId');
  });

  it("resolves input.X and its param.X alias from action inputs", () => {
    const withInputs = makeCtx({ params: { quantity: 4 } });
    expect(compileExpression("input.quantity")(withInputs)).toBe(4);
    expect(compileExpression("param.quantity")(withInputs)).toBe(4);
  });

  it("throws on input.X when no action inputs are in context", () => {
    expect(() => compileExpression("input.quantity")(ctx)).toThrow("no action inputs");
  });
});

describe("input.<id>.property.<prop>", () => {
  const withCard = (answer: unknown) => makeCtx({ params: { card: answer } });

  it("reads a property of the piece chosen by the input, via input and param", () => {
    expect(compileExpression("input.card.property.value")(withCard("card-5"))).toBe(5);
    expect(compileExpression("param.card.property.value")(withCard("card-1"))).toBe(1);
  });

  it("returns undefined for a property the piece lacks", () => {
    expect(compileExpression("input.card.property.missing")(withCard("card-5"))).toBeUndefined();
  });

  it("compares against the candidate piece inside an aggregator", () => {
    const fn = compileExpression("count(game.inventory.table, piece.property.value == input.card.property.value)");
    expect(fn(withCard("card-5"))).toBe(1);
  });

  it("leaves plain input.X unchanged", () => {
    expect(compileExpression("input.card")(withCard("card-5"))).toBe("card-5");
  });

  it.each([
    ["an unknown piece id", "card-99"],
    ["a number", 5],
    ["an array of piece ids", ["card-1", "card-5"]],
    ["null", null],
  ])("throws expression-ref-missing when the answer is %s", (_label, answer) => {
    const fn = compileExpression("input.card.property.value");
    expect(() => fn(withCard(answer))).toThrow(ExpressionError);
    expect(() => fn(withCard(answer))).toThrow(expect.objectContaining({ code: "expression-ref-missing" }));
  });

  it("throws expression-ref-missing when the input was not answered", () => {
    const fn = compileExpression("input.card.property.value");
    expect(() => fn(makeCtx({ params: {} }))).toThrow(expect.objectContaining({ code: "expression-ref-missing" }));
  });

  it.each(["input.card.id", "input.card.property", "input.card.property.a.b", "input.card.typeId.x"])(
    "throws expression-path-invalid for %s",
    (path) => {
      const fn = compileExpression(path);
      expect(() => fn(withCard("card-5"))).toThrow(expect.objectContaining({ code: "expression-path-invalid" }));
    },
  );
});

describe("referencedInputPaths", () => {
  it("returns every input path with its trailing segments, aliasing param", () => {
    expect(
      referencedInputPaths("input.a.property.x == param.b and count(players, player.property.s > input.a)"),
    ).toEqual([["a", "property", "x"], ["b"], ["a"]]);
  });

  it("returns nothing when no inputs are read", () => {
    expect(referencedInputPaths("actor.property.score >= 3")).toEqual([]);
  });
});

describe("referencedInputs", () => {
  it("collects input and param references once each, including inside calls", () => {
    expect(
      referencedInputs(
        "input.a > game.property.x or (param.b == 2 and any(players, player.property.s > input.a))",
      ).sort(),
    ).toEqual(["a", "b"]);
  });

  it("returns nothing when no inputs are read", () => {
    expect(referencedInputs("actor.property.score >= 3")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Comparison operators
// ---------------------------------------------------------------------------

describe('comparisons', () => {
  const ctx = makeCtx();

  it.each([
    ['game.property.tricksPlayed >= 3', true],
    ['game.property.tricksPlayed > 3', false],
    ['game.property.tricksPlayed == 3', true],
    ['game.property.tricksPlayed != 3', false],
    ['game.property.tricksPlayed <= 3', true],
    ['game.property.tricksPlayed < 3', false],
    ['actor.property.score >= 2', true],
    ['actor.property.score > 2', false],
    ['game.property.winner == "alice"', true],
    ['game.property.winner != "alice"', false],
    ["game.property.roundWinner == ''", true],
  ])('%s → %p', (input, expected) => {
    expect(compilePredicate(input)(ctx)).toBe(expected);
  });
});

// ---------------------------------------------------------------------------
// Logical operators
// ---------------------------------------------------------------------------

describe('logical operators', () => {
  const ctx = makeCtx();

  it.each([
    ['game.property.tricksPlayed >= 3 and actor.property.score >= 2', true],
    ['game.property.tricksPlayed >= 3 and actor.property.score > 2', false],
    ['game.property.tricksPlayed > 3 or actor.property.score >= 2', true],
    ['game.property.tricksPlayed > 3 or actor.property.score > 2', false],
    ['not game.property.tricksPlayed > 3', true],
    ['not game.property.tricksPlayed >= 3', false],
    ['not (game.property.tricksPlayed > 3 or actor.property.score > 2)', true],
  ])('%s → %p', (input, expected) => {
    expect(compilePredicate(input)(ctx)).toBe(expected);
  });

  it('and short-circuits', () => {
    // false and <anything> should not evaluate the right side
    const pred = compilePredicate('false and actor.property.nonexistent > 0');
    expect(pred(makeCtx())).toBe(false);
  });

  it('or short-circuits', () => {
    const pred = compilePredicate('true or actor.property.nonexistent > 0');
    expect(pred(makeCtx())).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Arithmetic
// ---------------------------------------------------------------------------

describe('arithmetic', () => {
  const ctx = makeCtx();

  it.each([
    ['2 + 3', 5],
    ['10 - 4', 6],
    ['3 * 7', 21],
    ['10 / 2', 5],
    ['actor.property.score + 1', 3],
    ['actor.property.score * 2', 4],
  ])('%s → %p', (input, expected) => {
    expect(compileExpression(input)(ctx)).toBe(expected);
  });

  it('division by zero throws expression-not-a-number', () => {
    const fn = compileExpression('10 / 0');
    expect(() => fn(makeCtx())).toThrow(ExpressionError);
    expect(() => fn(makeCtx())).toThrow(expect.objectContaining({ code: 'expression-not-a-number' }));
  });

  it('arithmetic in comparison', () => {
    expect(compilePredicate('actor.property.score + 1 >= 3')(ctx)).toBe(true);
  });
});

describe('modulo', () => {
  const ctx = makeCtx();

  it.each([
    ['7 % 3', 1],
    ['6 % 3', 0],
    ['-1 % 6', 5],
    ['-7 % 3', 2],
    ['7 % -3', -2],
    ['actor.property.score % 2', 0],
    ['(0 - 1 + 6) % 6', 5],
    ['2 + 7 % 3', 3],
    ['10 / 2 % 3', 2],
    ['2 * 7 % 4', 2],
  ])('%s → %p', (input, expected) => {
    expect(compileExpression(input)(ctx)).toBe(expected);
  });

  it.each(['7 % 0', '7 % (game.property.tricksPlayed - 3)'])('modulo by zero throws expression-not-a-number: %s', (input) => {
    const fn = compileExpression(input);
    expect(() => fn(ctx)).toThrow(ExpressionError);
    expect(() => fn(ctx)).toThrow(expect.objectContaining({ code: 'expression-not-a-number' }));
  });
});

describe('abs()', () => {
  const ctx = makeCtx();

  it.each([
    ['abs(5)', 5],
    ['abs(-5)', 5],
    ['abs(0)', 0],
    ['abs(game.property.tricksPlayed - 10)', 7],
    ['abs(actor.property.score) + 1', 3],
  ])('%s → %p', (input, expected) => {
    expect(compileExpression(input)(ctx)).toBe(expected);
  });

  it.each(['abs()', 'abs(1, 2)'])('rejects arity: %s', (input) => {
    expect(() => compileExpression(input)).toThrow(ExpressionError);
    expect(() => compileExpression(input)).toThrow('exactly 1 argument');
  });

  it.each([
    ['a string', 'abs("x")'],
    ['a missing property', 'abs(game.property.nonexistent)'],
    ['a boolean', 'abs(true)'],
  ])('throws expression-not-a-number for %s', (_label, input) => {
    const fn = compileExpression(input);
    expect(() => fn(ctx)).toThrow(expect.objectContaining({ code: 'expression-not-a-number' }));
  });
});

describe('min() and max()', () => {
  const ctx = makeCtx();

  it.each([
    ['min(3, 7)', 3],
    ['max(3, 7)', 7],
    ['min(3, 7, -2, 5)', -2],
    ['max(3, 7, -2, 5)', 7],
    ['min(actor.property.score, 5)', 2],
    ['max(0, actor.property.score - 5)', 0],
    ['max(abs(-4), 3)', 4],
  ])('%s → %p', (input, expected) => {
    expect(compileExpression(input)(ctx)).toBe(expected);
  });

  it.each(['min()', 'min(1)', 'max()', 'max(1)'])('rejects arity: %s', (input) => {
    expect(() => compileExpression(input)).toThrow(ExpressionError);
    expect(() => compileExpression(input)).toThrow('at least 2 arguments');
  });

  it.each([
    ['min(1, "x")'],
    ['max("x", 1)'],
    ['min(1, game.property.nonexistent)'],
    ['max(1, 2, true)'],
  ])('throws expression-not-a-number for %s', (input) => {
    const fn = compileExpression(input);
    expect(() => fn(ctx)).toThrow(expect.objectContaining({ code: 'expression-not-a-number' }));
  });
});

// ---------------------------------------------------------------------------
// count() function
// ---------------------------------------------------------------------------

describe('count()', () => {
  const ctx = makeCtx();

  it('counts game inventory (bag/stack)', () => {
    expect(compileExpression('count(game.inventory.deck)')(ctx)).toBe(0);
    expect(compileExpression('count(game.inventory.table)')(ctx)).toBe(2);
    expect(compileExpression('count(game.inventory.discard)')(ctx)).toBe(4);
  });

  it('counts actor inventory', () => {
    expect(compileExpression('count(actor.inventory.hand)')(ctx)).toBe(1);
    const bobCtx = makeCtx({ actorId: 'bob' });
    expect(compileExpression('count(actor.inventory.hand)')(bobCtx)).toBe(0);
  });

  it('works in comparisons', () => {
    expect(compilePredicate('count(actor.inventory.hand) == 1')(ctx)).toBe(true);
    expect(compilePredicate('count(actor.inventory.hand) > 0')(ctx)).toBe(true);
    expect(compilePredicate('count(game.inventory.deck) == 0')(ctx)).toBe(true);
  });

  it('counts line inventory (non-null slots)', () => {
    const lineCtx = makeCtx({
      gameInventories: {
        ...makeCtx().gameInventories,
        board: { slots: ['piece-1', null, 'piece-2', null, null] },
      },
    });
    expect(compileExpression('count(game.inventory.board)')(lineCtx)).toBe(2);
  });

  it('returns 0 for null/undefined', () => {
    expect(compileExpression('count(game.inventory.nonexistent)')(ctx)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// all() / any() quantifiers
// ---------------------------------------------------------------------------

describe('all() and any()', () => {
  it('all() — true when all players match', () => {
    const ctx = makeCtx(); // both ready: true
    expect(compilePredicate('all(players, player.property.ready == true)')(ctx)).toBe(true);
  });

  it('all() — false when one player does not match', () => {
    const ctx = makeCtx();
    ctx.players.bob.properties.ready = false;
    expect(compilePredicate('all(players, player.property.ready == true)')(ctx)).toBe(false);
  });

  it('any() — true when at least one player matches', () => {
    const ctx = makeCtx();
    ctx.players.bob.properties.eliminated = true;
    expect(compilePredicate('any(players, player.property.eliminated == true)')(ctx)).toBe(true);
  });

  it('any() — false when no player matches', () => {
    const ctx = makeCtx(); // both eliminated: false
    expect(compilePredicate('any(players, player.property.eliminated == true)')(ctx)).toBe(false);
  });

  it('nested count inside quantifier', () => {
    // "any player has an empty hand"
    const ctx = makeCtx(); // bob has 0 cards
    expect(compilePredicate('any(players, count(player.inventory.hand) == 0)')(ctx)).toBe(true);
    // "all players have an empty hand" — alice still has 1
    expect(compilePredicate('all(players, count(player.inventory.hand) == 0)')(ctx)).toBe(false);
  });

  it('all() over an inventory binds each piece', () => {
    expect(compilePredicate('all(game.inventory.table, piece.property.value >= 1)')(makeCtx())).toBe(true);
    expect(compilePredicate('all(game.inventory.table, piece.property.value >= 5)')(makeCtx())).toBe(false);
  });

  it('any() over an inventory binds each piece', () => {
    expect(compilePredicate('any(game.inventory.table, piece.property.value == 5)')(makeCtx())).toBe(true);
    expect(compilePredicate('any(game.inventory.table, piece.property.value == 7)')(makeCtx())).toBe(false);
  });

  it('all() over an empty collection is true and any() is false', () => {
    expect(compilePredicate('all(game.inventory.deck, piece.property.value > 0)')(makeCtx())).toBe(true);
    expect(compilePredicate('any(game.inventory.deck, piece.property.value > 0)')(makeCtx())).toBe(false);
  });

  it.each(['all', 'any'])('%s() rejects the 1-argument form with a hint', (fn) => {
    expect(() => compileExpression(`${fn}(player.property.ready == true)`)).toThrow(
      `${fn}() needs a collection: ${fn}(players, <expr>)`,
    );
  });

  it.each(['all', 'any'])('%s() rejects 3 arguments', (fn) => {
    expect(() => compileExpression(`${fn}(players, true, true)`)).toThrow(
      `${fn}() expects exactly 2 arguments, got 3`,
    );
  });

  it('rejects a first argument that is not a collection', () => {
    expect(() => compileExpression('all(game.property.x, true)')).toThrow(
      "first argument of all() must be 'players' or an inventory path",
    );
  });
});

describe('count() over players', () => {
  it('counts every player without a filter', () => {
    expect(compileExpression('count(players)')(makeCtx())).toBe(2);
  });

  it('counts players for whom the filter holds', () => {
    const ctx = makeCtx();
    expect(compileExpression('count(players, not player.property.eliminated)')(ctx)).toBe(2);
    ctx.players.bob.properties.eliminated = true;
    expect(compileExpression('count(players, not player.property.eliminated)')(ctx)).toBe(1);
  });

  it('works in comparisons', () => {
    const ctx = makeCtx();
    expect(compilePredicate('count(players, player.property.score >= 2) == 1')(ctx)).toBe(true);
  });

  it('rejects 3 arguments', () => {
    expect(() => compileExpression('count(players, true, true)')).toThrow(
      'count() expects 1 or 2 arguments, got 3',
    );
  });

  it('rejects the removed countPlayers()', () => {
    expect(() => compileExpression('countPlayers(not player.property.eliminated)')).toThrow(
      "Unknown function 'countPlayers'",
    );
  });
});

describe('count() with a filter over an inventory', () => {
  it('counts only pieces passing the filter', () => {
    expect(compileExpression('count(game.inventory.table, piece.property.value > 1)')(makeCtx())).toBe(1);
    expect(compileExpression('count(game.inventory.table, piece.property.value > 0)')(makeCtx())).toBe(2);
  });

  it('skips empty slots in a line inventory', () => {
    const ctx = makeCtx({
      gameInventories: {
        ...makeCtx().gameInventories,
        board: { slots: ['card-1', null, 'card-5', null] },
      },
    });
    expect(compileExpression('count(game.inventory.board, piece.property.value >= 5)')(ctx)).toBe(1);
  });

  it('iterates the bound player inventory inside a players aggregator', () => {
    expect(compileExpression('sum(players, count(player.inventory.hand, piece.property.value == 1))')(makeCtx())).toBe(1);
  });
});

describe('sum()', () => {
  it('sums a value over an inventory', () => {
    expect(compileExpression('sum(game.inventory.table, piece.property.value)')(makeCtx())).toBe(6);
  });

  it('sums a value over players', () => {
    expect(compileExpression('sum(players, player.property.score)')(makeCtx())).toBe(3);
  });

  it('applies the optional filter before summing', () => {
    expect(
      compileExpression('sum(game.inventory.table, piece.property.value, piece.property.value > 1)')(makeCtx()),
    ).toBe(5);
  });

  it('returns 0 for an empty collection', () => {
    expect(compileExpression('sum(game.inventory.deck, piece.property.value)')(makeCtx())).toBe(0);
  });

  it('throws when an item value is not a number', () => {
    expect(() => compileExpression('sum(players, player.id)')(makeCtx())).toThrow(
      'sum() item value is not a number',
    );
  });

  it('rejects the wrong number of arguments', () => {
    expect(() => compileExpression('sum(players)')).toThrow('sum() expects 2 or 3 arguments, got 1');
    expect(() => compileExpression('sum(players, 1, true, true)')).toThrow(
      'sum() expects 2 or 3 arguments, got 4',
    );
  });
});

describe('aggregator bindings', () => {
  it('binding piece does not shadow target', () => {
    const ctx = makeCtx({ targetPieceId: 'card-5' });
    expect(
      compileExpression('count(game.inventory.table, piece.property.value < target.property.value)')(ctx),
    ).toBe(1);
  });

  it('exposes piece.id for the bound piece', () => {
    expect(compilePredicate("any(game.inventory.table, piece.id == 'card-5')")(makeCtx())).toBe(true);
  });

  describe('piece.faceValue and piece.faceUp', () => {
    const diceCtx = () =>
      makeCtx({
        gameInventories: { ...makeCtx().gameInventories, tray: { pieceIds: ['d1', 'd2', 'd3'] } },
        gamepieces: {
          d1: { typeId: 'die', properties: {}, faceValue: 'skull', faceUp: true },
          d2: { typeId: 'die', properties: {}, faceValue: 'brain', faceUp: false },
          d3: { typeId: 'die', properties: {}, faceValue: 'skull', faceUp: true },
        },
      });

    it('counts pieces by string face value', () => {
      expect(compileExpression("count(game.inventory.tray, piece.faceValue == 'skull')")(diceCtx())).toBe(2);
    });

    it('compares numeric face values', () => {
      const ctx = makeCtx({
        gameInventories: { ...makeCtx().gameInventories, tray: { pieceIds: ['d1', 'd2'] } },
        gamepieces: {
          d1: { typeId: 'die', properties: {}, faceValue: 6 },
          d2: { typeId: 'die', properties: {}, faceValue: 2 },
        },
      });
      expect(compileExpression('count(game.inventory.tray, piece.faceValue >= 5)')(ctx)).toBe(1);
      expect(compileExpression('sum(game.inventory.tray, piece.faceValue)')(ctx)).toBe(8);
    });

    it('reads piece.faceUp', () => {
      expect(compileExpression('count(game.inventory.tray, piece.faceUp)')(diceCtx())).toBe(2);
    });
  });

  // Challenge resolution: loser is the challenger when the bid is met, else the bidder.
  describe('nested aggregator with if()', () => {
    const expr =
      'if(sum(players, count(player.inventory.cup, piece.property.face == game.property.bidFace)) >= game.property.bidQty, actor.id, game.property.bidder)';
    const challengeCtx = (bidQty: number) =>
      makeCtx({
        actorId: 'bob',
        gameProperties: { bidFace: 3, bidQty, bidder: 'alice' },
        players: {
          alice: { properties: {}, inventories: { cup: { pieceIds: ['d1', 'd2', 'd3'] } } },
          bob: { properties: {}, inventories: { cup: { pieceIds: ['d4', 'd5'] } } },
        },
        gamepieces: {
          d1: { typeId: 'die', properties: { face: 3 } },
          d2: { typeId: 'die', properties: { face: 3 } },
          d3: { typeId: 'die', properties: { face: 5 } },
          d4: { typeId: 'die', properties: { face: 3 } },
          d5: { typeId: 'die', properties: { face: 1 } },
        },
      });

    it('picks the actor when the actual count exceeds the bid', () => {
      expect(compileExpression(expr)(challengeCtx(2))).toBe('bob');
    });

    it('picks the actor when the actual count equals the bid', () => {
      expect(compileExpression(expr)(challengeCtx(3))).toBe('bob');
    });

    it('picks the bidder when the actual count is below the bid', () => {
      expect(compileExpression(expr)(challengeCtx(4))).toBe('alice');
    });
  });
});

describe('if()', () => {
  it('returns the then-branch when the condition is true', () => {
    expect(compileExpression('if(true, 1, 2)')(makeCtx())).toBe(1);
  });

  it('returns the else-branch when the condition is false', () => {
    expect(compileExpression('if(false, 1, 2)')(makeCtx())).toBe(2);
  });

  it('evaluates the condition against context', () => {
    const fn = compileExpression('if(game.property.tricksPlayed >= 3, actor.id, game.property.winner)');
    expect(fn(makeCtx())).toBe('alice');
    expect(fn(makeCtx({ gameProperties: { tricksPlayed: 1, winner: 'carol' } }))).toBe('carol');
  });

  it('does not evaluate the untaken else-branch', () => {
    const fn = compileExpression('if(true, 1, actor.property.score)');
    expect(fn(makeCtx({ actorId: undefined }))).toBe(1);
  });

  it('does not evaluate the untaken then-branch', () => {
    const fn = compileExpression('if(false, actor.property.score, 2)');
    expect(fn(makeCtx({ actorId: undefined }))).toBe(2);
  });

  it('still throws when the taken branch fails', () => {
    const fn = compileExpression('if(true, actor.property.score, 2)');
    expect(() => fn(makeCtx({ actorId: undefined }))).toThrow('no actorId');
  });

  it('coerces a non-boolean condition', () => {
    expect(compileExpression("if(game.property.tricksPlayed, 'yes', 'no')")(makeCtx())).toBe('yes');
    expect(compileExpression("if(game.property.roundWinner, 'yes', 'no')")(makeCtx())).toBe('no');
  });

  it('composes with arithmetic and comparison', () => {
    expect(compilePredicate('if(actor.property.score > 1, 10, 0) + 1 == 11')(makeCtx())).toBe(true);
  });

  it('nests', () => {
    expect(compileExpression('if(false, 1, if(true, 2, 3))')(makeCtx())).toBe(2);
  });

  it.each(['if()', 'if(true, 1)', 'if(true, 1, 2, 3)'])('rejects %s (wrong arity)', (input) => {
    expect(() => compileExpression(input)).toThrow('if() expects exactly 3 arguments');
  });
});

// ---------------------------------------------------------------------------
// Compound expressions (Liar's Dice style)
// ---------------------------------------------------------------------------

describe('compound expressions', () => {
  it('bid validation shape', () => {
    const ctx = makeCtx({
      params: { bidQuantity: 3, bidFace: 4, prevQuantity: 2, prevFace: 3 },
    });
    const expr = 'param.bidQuantity >= param.prevQuantity and param.bidFace >= param.prevFace';
    expect(compilePredicate(expr)(ctx)).toBe(true);
  });

  it('bid validation — quantity too low', () => {
    const ctx = makeCtx({
      params: { bidQuantity: 1, bidFace: 4, prevQuantity: 2, prevFace: 3 },
    });
    const expr = 'param.bidQuantity >= param.prevQuantity and param.bidFace >= param.prevFace';
    expect(compilePredicate(expr)(ctx)).toBe(false);
  });

  it('end condition: score threshold', () => {
    const ctx = makeCtx();
    expect(compilePredicate('any(players, player.property.score >= 2)')(ctx)).toBe(true); // alice has 2
    expect(compilePredicate('any(players, player.property.score >= 5)')(ctx)).toBe(false);
  });

  it('combined game + actor conditions', () => {
    const ctx = makeCtx();
    const expr = 'game.property.tricksPlayed >= 3 and actor.property.score >= 2';
    expect(compilePredicate(expr)(ctx)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Parenthesized expressions
// ---------------------------------------------------------------------------

describe('parentheses', () => {
  it('overrides precedence', () => {
    // Without parens: false and true or true → (false and true) or true → true
    // With parens: false and (true or true) → false and true → false
    expect(compilePredicate('false and (true or true)')(makeCtx())).toBe(false);
    expect(compilePredicate('false and true or true')(makeCtx())).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Parser / tokenizer error reporting
// ---------------------------------------------------------------------------

describe('error reporting', () => {
  it('rejects unterminated strings', () => {
    expect(() => compileExpression('"unterminated')).toThrow(ExpressionError);
  });

  it('rejects unexpected characters', () => {
    expect(() => compileExpression('foo @ bar')).toThrow(ExpressionError);
  });

  it('rejects trailing tokens', () => {
    expect(() => compileExpression('3 4')).toThrow(ExpressionError);
  });

  it('rejects empty input', () => {
    expect(() => compileExpression('')).toThrow();
  });

  it('rejects unknown function', () => {
    expect(() => compileExpression('unknown(1)')).toThrow(ExpressionError);
  });

  it('recognises every name in EXPRESSION_FUNCTIONS', () => {
    for (const name of EXPRESSION_FUNCTIONS) {
      expect(() => compileExpression(`${name}()`)).not.toThrow("Unknown function");
    }
  });

  it('rejects count with wrong arity', () => {
    expect(() => compileExpression('count(a, b)')).toThrow(ExpressionError);
  });

  it('rejects player outside quantifier', () => {
    const fn = compileExpression('player.property.score');
    expect(() => fn(makeCtx())).toThrow('"player" requires boundPlayerId in context');
  });
});

// ---------------------------------------------------------------------------
// source / target piece paths
// ---------------------------------------------------------------------------

describe('source and target piece paths', () => {
  const ctx = makeCtx({
    sourcePieceId: 'card-1',
    targetPieceId: 'card-5',
  });

  it('resolves source.property.X', () => {
    expect(compileExpression('source.property.value')(ctx)).toBe(1);
  });

  it('resolves target.property.X', () => {
    expect(compileExpression('target.property.value')(ctx)).toBe(5);
  });

  it('source - target arithmetic', () => {
    expect(compileExpression('source.property.value - target.property.value')(ctx)).toBe(-4);
  });

  it('throws when sourcePieceId is absent', () => {
    expect(() => compileExpression('source.property.value')(makeCtx())).toThrow('sourcePieceId');
  });

  it('throws when targetPieceId is absent', () => {
    expect(() => compileExpression('target.property.value')(makeCtx())).toThrow('targetPieceId');
  });
});

describe("candidate id paths", () => {
  it("resolves piece.id to the filtered piece", () => {
    const ctx = makeCtx({ targetPieceId: "card-5", params: { attacker: "card-1" } });
    expect(compileExpression("piece.id")(ctx)).toBe("card-5");
    expect(compilePredicate("piece.id != input.attacker")(ctx)).toBe(true);
  });

  it("resolves player.id to the bound player", () => {
    expect(compileExpression("player.id")(makeCtx({ boundPlayerId: "bob" }))).toBe("bob");
  });

  it("resolves actor.id to the acting player", () => {
    expect(compileExpression("actor.id")(makeCtx())).toBe("alice");
    expect(compileExpression("actor.id")(makeCtx({ actorId: "bob" }))).toBe("bob");
  });

  it("throws on actor.id when there is no actor", () => {
    expect(() => compileExpression("actor.id")(makeCtx({ actorId: undefined }))).toThrow("no actorId");
  });
});

describe("seat paths", () => {
  const threePlayers = (overrides: Partial<EvalContext> = {}) => {
    const base = makeCtx();
    return makeCtx({
      players: { ...base.players, carol: { properties: { score: 0 }, inventories: {} } },
      playerIds: ["alice", "bob", "carol"],
      ...overrides,
    });
  };

  it("resolves actor.seat to the 1-based seat of the actor with 2 players", () => {
    expect(compileExpression("actor.seat")(makeCtx())).toBe(1);
    expect(compileExpression("actor.seat")(makeCtx({ actorId: "bob" }))).toBe(2);
  });

  it("resolves actor.seat with 3 players", () => {
    expect(compileExpression("actor.seat")(threePlayers({ actorId: "carol" }))).toBe(3);
    expect(compileExpression("actor.seat")(threePlayers({ actorId: "bob" }))).toBe(2);
  });

  it("follows seat order, not the key order of players", () => {
    const ctx = makeCtx({ actorId: "alice", playerIds: ["bob", "alice"] });
    expect(compileExpression("actor.seat")(ctx)).toBe(2);
  });

  it("resolves player.seat to the bound player", () => {
    expect(compileExpression("player.seat")(threePlayers({ boundPlayerId: "carol" }))).toBe(3);
  });

  it("resolves player.seat inside a players aggregator", () => {
    expect(compileExpression("sum(players, player.seat)")(threePlayers())).toBe(6);
    expect(compileExpression("count(players, player.seat > 1)")(threePlayers())).toBe(2);
    expect(compilePredicate("any(players, player.seat == 3 and player.property.score == 0)")(threePlayers())).toBe(true);
  });

  it("works in arithmetic and comparisons", () => {
    expect(compilePredicate("actor.seat == 2")(makeCtx({ actorId: "bob" }))).toBe(true);
    expect(compileExpression("actor.seat * 10 + 1")(makeCtx({ actorId: "bob" }))).toBe(21);
  });

  it("throws on actor.seat when there is no actor", () => {
    expect(() => compileExpression("actor.seat")(makeCtx({ actorId: undefined }))).toThrow("no actorId");
  });

  it("throws on player.seat when no player is bound", () => {
    expect(() => compileExpression("player.seat")(makeCtx())).toThrow("boundPlayerId");
  });
});

// ---------------------------------------------------------------------------
// Grid positions: piece.row / piece.col, input.<id>.row / .col, and the cell root
// ---------------------------------------------------------------------------

describe("grid positions", () => {
  // board (game grid): u1 at 0:0 (alice's), u2 at 1:0 (bob's), 0:1 and 1:1 empty.
  // alice's own grid holds u3 at 2:1. card-1 sits in a hand, on no grid.
  const gridCtx = (overrides: Partial<EvalContext> = {}) => {
    const base = makeCtx();
    return makeCtx({
      gameInventories: {
        ...base.gameInventories,
        board: { structure: "grid", cells: { "0:0": "u1", "1:0": "u2", "0:1": null, "1:1": null } },
      },
      players: {
        ...base.players,
        alice: {
          ...base.players.alice,
          inventories: {
            ...base.players.alice.inventories,
            field: { structure: "grid", cells: { "0:0": null, "2:1": "u3" } },
          },
        },
      },
      gamepieces: {
        ...base.gamepieces,
        u1: { typeId: "unit", properties: { owner: "alice" } },
        u2: { typeId: "unit", properties: { owner: "bob" } },
        u3: { typeId: "unit", properties: { owner: "alice" } },
      },
      ...overrides,
    });
  };
  const refMissing = expect.objectContaining({ code: "expression-ref-missing" });

  describe("piece.row / piece.col", () => {
    it("reads the 0-based cell of the bound piece on a game-scoped grid", () => {
      const ctx = gridCtx({ boundPieceId: "u2" });
      expect(compileExpression("piece.row")(ctx)).toBe(1);
      expect(compileExpression("piece.col")(ctx)).toBe(0);
    });

    it("finds a piece on a player-scoped grid", () => {
      const ctx = gridCtx({ boundPieceId: "u3" });
      expect(compileExpression("piece.row")(ctx)).toBe(2);
      expect(compileExpression("piece.col")(ctx)).toBe(1);
    });

    it("falls back to the target piece outside an aggregator", () => {
      expect(compileExpression("piece.row")(gridCtx({ targetPieceId: "u2" }))).toBe(1);
    });

    it("reads target.row / target.col and source.row / source.col", () => {
      const ctx = gridCtx({ targetPieceId: "u3", sourcePieceId: "u2" });
      expect(compileExpression("target.row")(ctx)).toBe(2);
      expect(compileExpression("target.col")(ctx)).toBe(1);
      expect(compileExpression("source.row")(ctx)).toBe(1);
      expect(compileExpression("source.col")(ctx)).toBe(0);
    });

    it("works in arithmetic and comparisons", () => {
      expect(compilePredicate("target.row > source.row")(gridCtx({ targetPieceId: "u3", sourcePieceId: "u2" }))).toBe(true);
      expect(compileExpression("target.row * 10 + target.col")(gridCtx({ targetPieceId: "u3" }))).toBe(21);
    });

    it("is the bound piece's cell inside an aggregator", () => {
      const ctx = gridCtx();
      expect(compileExpression("count(game.inventory.board, piece.col == 0)")(ctx)).toBe(2);
      expect(compileExpression("sum(game.inventory.board, piece.row)")(ctx)).toBe(1);
    });

    it("throws expression-ref-missing for a piece on no grid", () => {
      expect(() => compileExpression("piece.row")(gridCtx({ boundPieceId: "card-1" }))).toThrow(refMissing);
      expect(() => compileExpression("target.col")(gridCtx({ targetPieceId: "card-1" }))).toThrow(refMissing);
      expect(() => compileExpression("source.row")(gridCtx({ sourcePieceId: "card-1" }))).toThrow(refMissing);
    });

    it("throws for a piece that is not in the session", () => {
      expect(() => compileExpression("piece.row")(gridCtx({ boundPieceId: "ghost" }))).toThrow(refMissing);
    });
  });

  describe("input.<id>.row / input.<id>.col", () => {
    it("reads the cell of the piece chosen by a gamepiece-select answer, via input and param", () => {
      const ctx = gridCtx({ params: { unit: "u3" } });
      expect(compileExpression("input.unit.row")(ctx)).toBe(2);
      expect(compileExpression("param.unit.col")(ctx)).toBe(1);
    });

    it("reads the cell of an inventory-position answer", () => {
      const ctx = gridCtx({ params: { dest: "1:1" } });
      expect(compileExpression("input.dest.row")(ctx)).toBe(1);
      expect(compileExpression("input.dest.col")(ctx)).toBe(1);
    });

    it("compares an answer's cell with the candidate cell", () => {
      const base = gridCtx({ params: { unit: "u2" } });
      const ctx = { ...base, boundCell: { row: 1, col: 1, pieceId: null, inventory: base.gameInventories.board } };
      expect(compilePredicate("input.unit.row == cell.row and input.unit.col != cell.col")(ctx)).toBe(true);
    });

    it("leaves plain input.X unchanged", () => {
      expect(compileExpression("input.dest")(gridCtx({ params: { dest: "1:1" } }))).toBe("1:1");
    });

    it.each([
      ["an unknown id that is not a cell", "ghost"],
      ["a malformed cell", "1-1"],
      ["a number", 4],
      ["null", null],
    ])("throws expression-ref-missing when the answer is %s", (_label, answer) => {
      expect(() => compileExpression("input.x.row")(gridCtx({ params: { x: answer } }))).toThrow(refMissing);
    });

    it("throws expression-ref-missing for a piece answer that is on no grid", () => {
      expect(() => compileExpression("input.x.row")(gridCtx({ params: { x: "card-1" } }))).toThrow(refMissing);
    });

    it("throws expression-ref-missing when the input was not answered", () => {
      expect(() => compileExpression("input.x.col")(gridCtx({ params: {} }))).toThrow(refMissing);
    });

    it("throws when no action inputs are in context", () => {
      expect(() => compileExpression("input.x.row")(gridCtx())).toThrow("no action inputs");
    });
  });

  describe("piece positions bound by an aggregator over a grid", () => {
    // The trap sits before the board, so any scan of the game inventories reaches it first.
    const trapCtx = (overrides: Partial<EvalContext> = {}) => {
      const ctx = gridCtx(overrides);
      const trap = {
        structure: "grid",
        get cells(): never {
          throw new Error("scanned an unrelated inventory");
        },
      } as unknown as InventoryLike;
      return { ...ctx, gameInventories: { trap, ...ctx.gameInventories } };
    };

    it("reads piece.row / piece.col inside the lambda without scanning other inventories", () => {
      expect(compileExpression("count(game.inventory.board, piece.col == 0)")(trapCtx())).toBe(2);
      expect(compileExpression("sum(game.inventory.board, piece.row)")(trapCtx())).toBe(1);
    });

    it("still scans for target.row, which no aggregator binds", () => {
      expect(() => compileExpression("target.row")(trapCtx({ targetPieceId: "u1" }))).toThrow(
        "scanned an unrelated inventory",
      );
    });

    it("does not reuse the outer piece's cell inside an aggregator over a non-grid inventory", () => {
      const ctx = gridCtx();
      ctx.players.alice.inventories.hand = { pieceIds: ["u3"] }; // u3 is on alice's field grid at 2:1
      expect(compileExpression("sum(game.inventory.board, sum(actor.inventory.hand, piece.row))")(ctx)).toBe(4);
    });

    it("throws for an inner piece on no grid rather than returning the outer piece's cell", () => {
      const fn = compileExpression("any(game.inventory.board, count(actor.inventory.hand, piece.row == 0) == 0)");
      expect(() => fn(gridCtx())).toThrow(refMissing);
    });

    it("rebinds the cell for each piece of a nested grid aggregator", () => {
      const fn = compileExpression("sum(game.inventory.board, sum(actor.inventory.field, piece.row * 10 + piece.col))");
      expect(fn(gridCtx())).toBe(42); // two board pieces x u3 at 2:1
    });
  });

  describe("positionOfPiece", () => {
    it("returns the grid the piece is on, by reference", () => {
      const ctx = gridCtx();
      expect(positionOfPiece(ctx, "u2")).toMatchObject({ row: 1, col: 0 });
      expect(positionOfPiece(ctx, "u2").inventory).toBe(ctx.gameInventories.board);
    });

    it("tells apart a player-scoped grid that shares an id across players", () => {
      const ctx = gridCtx();
      ctx.players.bob.inventories.field = { structure: "grid", cells: { "0:0": "u2" } };
      expect(positionOfPiece(ctx, "u3").inventory).toBe(ctx.players.alice.inventories.field);
      expect(positionOfPiece(ctx, "u2").inventory).toBe(ctx.gameInventories.board);
      expect(positionOfPiece(ctx, "u3").inventory).not.toBe(ctx.players.bob.inventories.field);
    });

    it("throws expression-ref-missing for a piece on no grid", () => {
      expect(() => positionOfPiece(gridCtx(), "card-1")).toThrow(refMissing);
    });
  });

  describe("cell root", () => {
    const at = (row: number, col: number, pieceId: string | null) => {
      const ctx = gridCtx();
      return { ...ctx, boundCell: { row, col, pieceId, inventory: ctx.gameInventories.board } };
    };

    it("reads row and col", () => {
      expect(compileExpression("cell.row")(at(1, 0, "u2"))).toBe(1);
      expect(compileExpression("cell.col")(at(1, 0, "u2"))).toBe(0);
    });

    it("reports whether the cell is empty", () => {
      expect(compileExpression("cell.empty")(at(0, 1, null))).toBe(true);
      expect(compileExpression("cell.empty")(at(0, 0, "u1"))).toBe(false);
    });

    it("reads the piece on an occupied cell", () => {
      expect(compileExpression("cell.piece.id")(at(0, 0, "u1"))).toBe("u1");
      expect(compileExpression("cell.piece.property.owner")(at(1, 0, "u2"))).toBe("bob");
      expect(compileExpression("cell.piece.property.missing")(at(1, 0, "u2"))).toBeUndefined();
    });

    it.each(["cell.piece.id", "cell.piece.property.owner"])(
      "throws expression-ref-missing for %s on an empty cell",
      (path) => {
        expect(() => compileExpression(path)(at(0, 1, null))).toThrow(refMissing);
      },
    );

    it("lets 'cell.empty or ...' guard the piece path on an empty cell", () => {
      const fn = compilePredicate("cell.empty or cell.piece.property.owner != actor.id");
      expect(fn(at(0, 1, null))).toBe(true);
      expect(fn(at(0, 0, "u1"))).toBe(false);
      expect(fn(at(1, 0, "u2"))).toBe(true);
      expect(compilePredicate("not cell.empty and cell.piece.property.owner == actor.id")(at(0, 0, "u1"))).toBe(true);
    });

    it("throws expression-unbound-root when no cell is bound", () => {
      expect(() => compileExpression("cell.row")(gridCtx())).toThrow(
        expect.objectContaining({ code: "expression-unbound-root" }),
      );
    });

    it.each(["cell.piece", "cell.piece.typeId", "cell.nope", "cell"])(
      "throws expression-path-invalid for %s on an occupied cell",
      (path) => {
        expect(() => compileExpression(path)(at(0, 0, "u1"))).toThrow(
          expect.objectContaining({ code: "expression-path-invalid" }),
        );
      },
    );

    it("stays bound inside an aggregator lambda", () => {
      const ctx = at(0, 1, null);
      const ownsPieceInRow = "any(game.inventory.board, piece.property.owner == actor.id and piece.row == cell.row)";
      expect(compilePredicate(ownsPieceInRow)(ctx)).toBe(true);
      expect(compilePredicate(ownsPieceInRow)(at(1, 1, null))).toBe(false);
      expect(compileExpression("count(game.inventory.board, piece.col == cell.col)")(ctx)).toBe(0);
      expect(compileExpression("count(game.inventory.board, piece.col == cell.col)")(at(0, 0, "u1"))).toBe(2);
    });

    it("is available to checkRoots only when the context lists it", () => {
      expect(() => compileExpression("cell.row < 2", ["game", "actor", "input", "cell"])).not.toThrow();
      expect(() => compileExpression("cell.row < 2", ["game", "actor", "input"])).toThrow(
        "'cell' is not available in this context",
      );
    });
  });

  it("finds input references inside aggregator lambdas", () => {
    expect(
      referencedInputs("cell.empty and any(game.inventory.board, piece.row == input.unit.row)"),
    ).toEqual(["unit"]);
  });
});

// ---------------------------------------------------------------------------
// Spatial functions: distance, reachable, pathLength
// ---------------------------------------------------------------------------

describe("spatial functions", () => {
  // Rows of a game-scoped board: "." empty, "U" the moving unit (alice's), "F" a friend (alice's),
  // "E" an enemy (bob's). alice is the actor.
  const board = (rows: string[], overrides: Partial<EvalContext> = {}): EvalContext => {
    const cells: Record<string, string | null> = {};
    const gamepieces: EvalContext["gamepieces"] = {};
    rows.forEach((line, row) =>
      [...line].forEach((ch, col) => {
        if (ch === ".") {
          cells[`${row}:${col}`] = null;
          return;
        }
        const id = ch === "U" ? "unit" : `${ch}${row}${col}`;
        cells[`${row}:${col}`] = id;
        gamepieces[id] = { typeId: "unit", properties: { owner: ch === "E" ? "bob" : "alice", speed: 2 } };
      }),
    );
    const base = makeCtx();
    return makeCtx({
      gameInventories: { ...base.gameInventories, board: { structure: "grid", cells } },
      gamepieces,
      params: { unit: "unit" },
      ...overrides,
    });
  };
  const withCell = (ctx: EvalContext, row: number, col: number): EvalContext => {
    const grid = ctx.gameInventories.board;
    return { ...ctx, boundCell: { row, col, pieceId: grid.cells![`${row}:${col}`] ?? null, inventory: grid } };
  };
  /** Evaluates `expr` with the candidate cell bound. */
  const at = (expr: string, ctx: EvalContext, row: number, col: number) =>
    compileExpression(expr)(withCell(ctx, row, col));

  const open = ["U....", ".....", ".....", ".....", "....."];
  const refMissing = expect.objectContaining({ code: "expression-ref-missing" });
  const OPEN = 'reachable(input.unit, cell, 2, "orthogonal", cell.empty)';

  describe("distance", () => {
    it("is Manhattan in orthogonal mode and Chebyshev in any mode", () => {
      const ctx = board(open);
      expect(at('distance(input.unit, cell, "orthogonal")', ctx, 2, 3)).toBe(5);
      expect(at('distance(input.unit, cell, "any")', ctx, 2, 3)).toBe(3);
      expect(at('distance(cell, input.unit, "any")', ctx, 2, 3)).toBe(3);
      expect(at('distance(input.unit, cell, "any")', ctx, 0, 0)).toBe(0);
    });

    it("ignores blockers", () => {
      const ctx = board(["UEEEE", "EEEEE"]);
      expect(at('distance(input.unit, cell, "orthogonal")', ctx, 1, 4)).toBe(5);
    });

    it("reads piece, target and source positions", () => {
      const ctx = board(["U.E.."], { targetPieceId: "E02", sourcePieceId: "unit" });
      expect(compileExpression('distance(source, target, "orthogonal")')(ctx)).toBe(2);
    });

    it("compares each piece with the candidate cell inside an aggregator", () => {
      const ctx = board(["U....", "...E."]);
      const adjacentEnemy = 'any(game.inventory.board, piece.property.owner != actor.id and distance(piece, cell, "any") == 1)';
      expect(at(adjacentEnemy, ctx, 0, 3)).toBe(true);
      expect(at(adjacentEnemy, ctx, 0, 1)).toBe(false);
    });

    it("throws expression-ref-missing for positions on different grids", () => {
      const ctx = board(open);
      ctx.players.alice.inventories.field = { structure: "grid", cells: { "0:0": "other" } };
      ctx.gamepieces.other = { typeId: "unit", properties: { owner: "alice" } };
      const fn = compileExpression('distance(input.unit, input.other, "any")');
      expect(() => fn({ ...ctx, params: { unit: "unit", other: "other" } })).toThrow(refMissing);
    });
  });

  describe("grid borrowing", () => {
    it("filters landing cells for a piece held in a hand, measuring from the pieces on the board", () => {
      const ctx = board(["U....", "....."], { params: { card: "card-1" } });
      const landing =
        'cell.empty and any(game.inventory.board, piece.property.owner == actor.id and distance(piece, cell, "orthogonal") == 1)';
      expect(at(landing, ctx, 0, 1)).toBe(true);
      expect(at(landing, ctx, 1, 0)).toBe(true);
      expect(at(landing, ctx, 1, 3)).toBe(false);
    });

    it("throws expression-ref-missing when the piece in hand itself is a position argument", () => {
      const ctx = board(open, { params: { card: "card-1" } });
      ctx.gamepieces["card-1"] = { typeId: "card", properties: {} }; // held in alice's hand, on no grid
      expect(() => at('distance(input.card, cell, "any")', ctx, 0, 1)).toThrow(refMissing);
    });

    it("lets a position answer borrow the grid of a piece or of the candidate cell", () => {
      const ctx = board(open, { params: { unit: "unit", dest: "2:3" } });
      expect(compileExpression('distance(input.dest, input.unit, "any")')(ctx)).toBe(3);
      expect(compileExpression('reachable(input.unit, input.dest, 5, "orthogonal", true)')(ctx)).toBe(true);
      expect(compileExpression('reachable(input.unit, input.dest, 4, "orthogonal", true)')(ctx)).toBe(false);
      expect(at('distance(input.dest, cell, "orthogonal")', ctx, 0, 3)).toBe(2);
    });

    it("throws expression-ref-missing when neither position has a grid", () => {
      const ctx = board(open, { params: { a: "0:0", b: "1:1" } });
      expect(() => compileExpression('distance(input.a, input.b, "any")')(ctx)).toThrow(refMissing);
      expect(() => compileExpression('pathLength(input.a, input.b, "any", true)')(ctx)).toThrow(refMissing);
    });

    it("throws expression-ref-missing when a search starts outside the grid", () => {
      const ctx = board(open, { params: { unit: "unit", a: "9:9" } });
      expect(() => compileExpression('reachable(input.a, input.unit, 3, "any", true)')(ctx)).toThrow(refMissing);
    });
  });

  describe("reachable", () => {
    it("reaches cells within the step limit on an open board", () => {
      const ctx = board(open);
      expect(at(OPEN, ctx, 0, 2)).toBe(true);
      expect(at(OPEN, ctx, 1, 1)).toBe(true);
      expect(at(OPEN, ctx, 0, 3)).toBe(false);
      expect(at(OPEN, ctx, 4, 4)).toBe(false);
    });

    it("counts diagonal steps only in any mode", () => {
      const ctx = board(open);
      expect(at('reachable(input.unit, cell, 2, "any", cell.empty)', ctx, 2, 2)).toBe(true);
      expect(at(OPEN, ctx, 2, 2)).toBe(false);
    });

    it("takes the budget from a property expression", () => {
      const ctx = board(open);
      const budget = 'reachable(input.unit, cell, input.unit.property.speed + actor.property.score, "orthogonal", cell.empty)';
      expect(at(budget, ctx, 0, 4)).toBe(true);
      expect(at(budget, ctx, 1, 4)).toBe(false);
    });

    it("is blocked by cells that fail pass, and goes around them", () => {
      const ctx = board(["UE...", ".E...", "....."]);
      const pass = (steps: number) => `reachable(input.unit, cell, ${steps}, "orthogonal", cell.empty)`;
      expect(at(pass(5), ctx, 0, 2)).toBe(false);
      expect(at(pass(6), ctx, 0, 2)).toBe(true);
      expect(at('reachable(input.unit, cell, 4, "any", cell.empty)', ctx, 0, 2)).toBe(true);
      expect(at('reachable(input.unit, cell, 3, "any", cell.empty)', ctx, 0, 2)).toBe(false);
    });

    it("cannot get through a wall however many steps it has", () => {
      const ctx = board(["UE...", ".E...", ".E..."]);
      expect(at('reachable(input.unit, cell, 50, "any", cell.empty)', ctx, 0, 3)).toBe(false);
    });

    it("passes through own pieces when pass allows them", () => {
      const ctx = board(["UF..."]);
      const throughOwn = 'reachable(input.unit, cell, 3, "orthogonal", cell.empty or cell.piece.property.owner == actor.id)';
      expect(at(throughOwn, ctx, 0, 3)).toBe(true);
      expect(at('reachable(input.unit, cell, 3, "orthogonal", cell.empty)', ctx, 0, 3)).toBe(false);
    });

    it("does not check the destination or the start with pass", () => {
      const ctx = board(["UE..."]);
      expect(at('reachable(input.unit, cell, 1, "orthogonal", false)', ctx, 0, 1)).toBe(true);
      expect(at('reachable(input.unit, cell, 2, "orthogonal", false)', ctx, 0, 2)).toBe(false);
    });

    it("rebinds cell inside pass, shadowing the candidate", () => {
      // The candidate (2,0) is in row 2; the only intermediate cell of the 2-step path is (1,0), in row 1.
      const ctx = board(open);
      expect(at('reachable(input.unit, cell, 2, "orthogonal", cell.row == 1)', ctx, 2, 0)).toBe(true);
      expect(at('reachable(input.unit, cell, 2, "orthogonal", cell.row == 2)', ctx, 2, 0)).toBe(false);
    });

    it("is true for the start cell with a zero budget and false for a negative one", () => {
      const ctx = board(open);
      expect(at('reachable(input.unit, input.unit, 0, "any", true)', ctx, 0, 0)).toBe(true);
      expect(at('reachable(input.unit, cell, 0 - 1, "any", true)', ctx, 0, 0)).toBe(false);
    });

    it("throws expression-not-a-number for a non-number budget", () => {
      const fn = compileExpression('reachable(input.unit, cell, "far", "any", true)');
      expect(() => fn(withCell(board(open), 0, 1))).toThrow(
        expect.objectContaining({ code: "expression-not-a-number" }),
      );
    });

    describe("pass evaluation count", () => {
      // The probe property counts reads and is always true, so it can stand in for `pass`.
      const probed = () => {
        const state = { reads: 0 };
        const ctx = board(open);
        ctx.gameProperties = {
          ...ctx.gameProperties,
          get probe() {
            state.reads++;
            return true;
          },
        };
        return { ctx, state };
      };

      it("never evaluates pass for a cell beyond the step limit", () => {
        const { ctx, state } = probed();
        expect(at('reachable(input.unit, cell, 2, "orthogonal", game.property.probe)', ctx, 4, 4)).toBe(false);
        expect(state.reads).toBe(0);
      });

      it("evaluates pass only for the cells it passes through, not those it merely reaches at the limit", () => {
        const { ctx, state } = probed();
        expect(at('reachable(input.unit, cell, 2, "orthogonal", game.property.probe)', ctx, 0, 2)).toBe(true);
        expect(state.reads).toBe(2); // (0,1) and (1,0), the only cells at depth 1
      });
    });
  });

  describe("pathLength", () => {
    it("returns the shortest step count", () => {
      const ctx = board(open);
      expect(at('pathLength(input.unit, cell, "orthogonal", cell.empty)', ctx, 2, 3)).toBe(5);
      expect(at('pathLength(input.unit, cell, "any", cell.empty)', ctx, 2, 3)).toBe(3);
      expect(at('pathLength(input.unit, input.unit, "any", true)', ctx, 0, 0)).toBe(0);
    });

    it("goes around blockers and counts the detour", () => {
      const ctx = board(["UE...", ".E...", "....."]);
      expect(at('pathLength(input.unit, cell, "orthogonal", cell.empty)', ctx, 0, 2)).toBe(6);
      expect(at('pathLength(input.unit, cell, "any", cell.empty)', ctx, 0, 2)).toBe(4);
    });

    it("returns Infinity, not a number below any budget, when the cell cannot be reached", () => {
      const ctx = board(["UE...", ".E...", ".E..."]);
      expect(at('pathLength(input.unit, cell, "any", cell.empty)', ctx, 0, 3)).toBe(Infinity);
      expect(at('pathLength(input.unit, cell, "any", cell.empty) <= 50', ctx, 0, 3)).toBe(false);
    });

    it("equals reachable at every budget", () => {
      const ctx = board(["UE...", ".E...", "....."]);
      for (let budget = 0; budget <= 8; budget++) {
        const viaLength = `pathLength(input.unit, cell, "orthogonal", cell.empty) <= ${budget}`;
        const viaReachable = `reachable(input.unit, cell, ${budget}, "orthogonal", cell.empty)`;
        expect(at(viaReachable, ctx, 0, 4)).toBe(at(viaLength, ctx, 0, 4));
      }
    });

    it("expresses a minimum and a maximum with two bounded reachable calls", () => {
      const range =
        'cell.empty and reachable(input.unit, cell, 4, "orthogonal", cell.empty) and not reachable(input.unit, cell, 1, "orthogonal", cell.empty)';
      const ctx = board(open);
      expect(at(range, ctx, 0, 1)).toBe(false); // 1 step: too close
      expect(at(range, ctx, 0, 2)).toBe(true); // 2 steps
      expect(at(range, ctx, 2, 2)).toBe(true); // 4 steps
      expect(at(range, ctx, 2, 3)).toBe(false); // 5 steps: too far
    });
  });

  describe("zone of control", () => {
    // Cells next to an enemy are reached but cannot be passed through.
    const zone = (steps: number) =>
      `reachable(input.unit, cell, ${steps}, "orthogonal", not any(game.inventory.board, piece.property.owner != actor.id and distance(piece, cell, "any") == 1))`;
    const ctx = board(["U....", "...E."]);

    it("reaches a cell beside an enemy but not the cells beyond it", () => {
      expect(at(zone(2), ctx, 0, 2)).toBe(true);
      expect(at(zone(8), ctx, 0, 3)).toBe(false);
      expect(at(zone(8), ctx, 0, 4)).toBe(false);
    });

    it("is not blocked away from the enemy", () => {
      expect(at(zone(8), ctx, 1, 1)).toBe(true);
    });
  });

  describe("compile-time checks", () => {
    it.each([
      ['distance(input.unit, cell)', "distance() expects exactly 3 arguments, got 2"],
      ['reachable(input.unit, cell, 2, "any")', "reachable() expects exactly 5 arguments, got 4"],
      ['pathLength(input.unit, cell, "any")', "pathLength() expects exactly 4 arguments, got 3"],
    ])("rejects the wrong argument count in %s", (expr, message) => {
      expect(() => compileExpression(expr)).toThrow(message);
    });

    it.each([
      ['distance(game.property.x, cell, "any")', "argument 'from' must be a position"],
      ['distance(input.unit, 3, "any")', "argument 'to' must be a position"],
      ['distance(input.unit.property.speed, cell, "any")', "argument 'from' must be a position"],
      ['distance(input.unit, cell, "diagonal")', "mode must be the literal"],
      ['distance(input.unit, cell, actor.property.mode)', "mode must be the literal"],
    ])("rejects %s", (expr, message) => {
      expect(() => compileExpression(expr)).toThrow(message);
    });

    it("rejects an unguarded cell.piece read in pass, even under a guard outside it", () => {
      const unguarded = 'reachable(input.unit, cell, 2, "any", cell.piece.property.owner == actor.id)';
      expect(() => compileExpression(unguarded)).toThrow("'cell.piece' is read where the cell may be empty");
      expect(() => compileExpression(`not cell.empty and ${unguarded}`)).toThrow(
        "'cell.piece' is read where the cell may be empty",
      );
      expect(() =>
        compileExpression('reachable(input.unit, cell, 2, "any", cell.empty or cell.piece.property.owner == actor.id)'),
      ).not.toThrow();
    });

    it("lets pass read cell where the context has no cell root, but not the arguments", () => {
      const roots = ["game", "actor", "input"] as const;
      expect(() =>
        compileExpression('reachable(input.unit, input.dest, 2, "any", cell.empty)', roots),
      ).not.toThrow();
      expect(() => compileExpression('reachable(input.unit, cell, 2, "any", true)', roots)).toThrow(
        "'cell' is not available in this context",
      );
      expect(() => compileExpression('reachable(input.unit, input.dest, 2, "any", true) and cell.empty', roots)).toThrow(
        "'cell' is not available in this context",
      );
    });

    it("lists input position arguments for the assembler", () => {
      expect(spatialPositionInputs('cell.empty and reachable(input.unit, input.dest, 2, "any", true)')).toEqual([
        "unit",
        "dest",
      ]);
      expect(spatialPositionInputs('distance(param.a, cell, "any") < input.n')).toEqual(["a"]);
      expect(spatialPositionInputs("input.unit.row == 1")).toEqual([]);
    });

    it("finds input references in every spatial argument, including pass", () => {
      expect(
        referencedInputs('reachable(input.unit, cell, input.speed, "any", cell.row != input.blocked.row)').sort(),
      ).toEqual(["blocked", "speed", "unit"]);
    });
  });
});

// ---------------------------------------------------------------------------
// trigger paths (passive effects)
// ---------------------------------------------------------------------------

describe('trigger paths', () => {
  const ctx = makeCtx({
    trigger: {
      path: 'player.property.life',
      previousValue: 30,
      newValue: 25,
      delta: -5,
      direction: 'decrease',
      targetId: 'p2',
    },
  });

  it('resolves trigger.delta', () => {
    expect(compileExpression('trigger.delta')(ctx)).toBe(-5);
  });

  it('resolves trigger.previousValue and trigger.newValue', () => {
    expect(compileExpression('trigger.previousValue')(ctx)).toBe(30);
    expect(compileExpression('trigger.newValue')(ctx)).toBe(25);
  });

  it('supports arithmetic on trigger fields', () => {
    expect(compileExpression('0 - trigger.delta')(ctx)).toBe(5);
  });

  it('throws when trigger is absent', () => {
    expect(() => compileExpression('trigger.delta')(makeCtx())).toThrow('trigger');
  });
});

// ---------------------------------------------------------------------------
// Compile-time root checks
// ---------------------------------------------------------------------------

describe("context roots", () => {
  it("accepts roots the context binds", () => {
    expect(() => compilePredicate("game.property.x > 0 and actor.property.y > 0", ["game", "actor"])).not.toThrow();
  });

  it("rejects a root the context does not bind, naming the available roots", () => {
    expect(() => compilePredicate("target.property.x > 0", ["game", "actor"])).toThrow(
      "'target' is not available in this context; available roots: game, actor",
    );
  });

  it("checks branches that short-circuiting or if() would skip at runtime", () => {
    expect(() => compilePredicate("false and trigger.delta > 0", ["game"])).toThrow("'trigger'");
    expect(() => compileExpression("if(true, 1, source.property.x)", ["game"])).toThrow("'source'");
  });

  it("checks param as its alias input", () => {
    expect(() => compilePredicate("param.qty > 0", ["game"])).toThrow("'input'");
    expect(() => compilePredicate("param.qty > 0", ["game", "input"])).not.toThrow();
  });

  it("binds player inside an aggregator over players only", () => {
    expect(() => compilePredicate("any(players, player.property.score > 1)", ["game"])).not.toThrow();
    expect(() => compilePredicate("player.property.score > 1", ["game"])).toThrow("'player'");
  });

  it("binds piece inside an aggregator over an inventory only", () => {
    expect(() =>
      compilePredicate("count(actor.inventory.hand, piece.property.rank == target.property.rank) == 4", [
        "actor",
        "target",
      ]),
    ).not.toThrow();
    expect(() => compilePredicate("piece.property.rank == 1", ["game", "actor"])).toThrow("'piece'");
  });

  it("does not leak an aggregator binding outside its arguments", () => {
    expect(() =>
      compilePredicate("count(game.inventory.deck, piece.property.v > 0) > piece.property.v", ["game"]),
    ).toThrow("'piece'");
  });

  it("checks the collection itself against the outer scope", () => {
    expect(() => compilePredicate("count(actor.inventory.hand) > 0", ["game"])).toThrow("'actor'");
    expect(() => compilePredicate("sum(players, count(player.inventory.hand))", ["game"])).not.toThrow();
  });

  it("rejects 'players' outside an aggregator's collection", () => {
    expect(() => compilePredicate("players == 2", ["game"])).toThrow(
      "'players' is only valid as the first argument of an aggregator",
    );
  });
});

// ---------------------------------------------------------------------------
// AST inspection (parseExpression)
// ---------------------------------------------------------------------------

describe('parseExpression', () => {
  it('returns a path node', () => {
    const ast = parseExpression('game.property.score');
    expect(ast).toEqual({ kind: 'path', segments: ['game', 'property', 'score'] });
  });

  it('returns a comparison node', () => {
    const ast = parseExpression('game.property.score >= 3');
    expect(ast.kind).toBe('compare');
  });

  it('returns a call node for count()', () => {
    const ast = parseExpression('count(game.inventory.deck)');
    expect(ast.kind).toBe('call');
    if (ast.kind === 'call') {
      expect(ast.fn).toBe('count');
      expect(ast.args).toHaveLength(1);
    }
  });
});
