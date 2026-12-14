// ---------------------------------------------------------------------------
// Phase 4 — Full-game e2e test
//
// Validates the COMPLETE compiler pipeline: YAML spec → assembleModule →
// GameController → scripted full game → correct final state.
//
// Uses the runtime's ScriptedDriver to feed player moves. No hand-written
// game logic — the test only provides a spec file path and a move script.
// ---------------------------------------------------------------------------

import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { join, dirname } from 'path';
import { load } from 'js-yaml';
import { validate } from '@chaincraft/gamedef/validator';
import { GameController } from '@chaincraft/runtime';
import type { GameState, GameEvent } from '@chaincraft/runtime';
import { assembleModule } from '../index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

function loadSpec(filename: string) {
  const raw = load(
    readFileSync(
      join(__dirname, '../../../../gamedef/examples/', filename),
      'utf-8',
    ),
  );
  const result = validate(raw);
  if (!result.valid) {
    throw new Error(`${filename} failed validation: ${JSON.stringify(result.errors, null, 2)}`);
  }
  return result.spec;
}

function handPieceIds(state: GameState, playerId: string): string[] {
  const inv = state.players[playerId].inventories.hand;
  return 'pieceIds' in inv ? inv.pieceIds : [];
}

function gameInvPieceIds(state: GameState, inventoryId: string): string[] {
  const inv = state.gameInventories[inventoryId];
  return 'pieceIds' in inv ? inv.pieceIds : [];
}

function score(state: GameState, playerId: string): number {
  return Number(state.players[playerId].properties.score ?? 0);
}

// ---------------------------------------------------------------------------
// High Card — full game (3 tricks, 2 players)
// ---------------------------------------------------------------------------

describe('Compiler e2e — High Card full game', () => {
  const PLAYERS = ['alice', 'bob'];

  it('compiles spec and plays 3 tricks to completion', async () => {
    const spec = loadSpec('high-card.yaml');
    const mod = assembleModule(spec, 'high-card');

    const messages: string[] = [];
    const prompts: unknown[] = [];
    let outcome: unknown = undefined;

    const controller = new GameController(mod, {
      events: {
        onMessage: (msg) => messages.push(msg.content),
        onPrompt: (prompt) => prompts.push(prompt),
        onComplete: (o) => { outcome = o; },
      },
    });

    // Collect all observable events from the session emitter.
    // We subscribe after creating the controller but before init — the session
    // is created inside init(), so we hook the module's createSession to grab it.
    const eventLog: GameEvent[] = [];
    const origCreateSession = mod.createSession.bind(mod);
    (mod as { createSession: typeof mod.createSession }).createSession = (gameId, players) => {
      const session = origCreateSession(gameId, players);
      session.events.on((e) => eventLog.push(e));
      return session;
    };

    await controller.init('game-e2e', PLAYERS);

    // After init: onEnter hooks have fired (fillDeck, shuffle, deal, announce)
    const postInit = controller.getState();
    expect(handPieceIds(postInit, 'alice')).toHaveLength(3);
    expect(handPieceIds(postInit, 'bob')).toHaveLength(3);
    expect(gameInvPieceIds(postInit, 'deck')).toHaveLength(0);

    // Play 3 tricks (6 total turns: alice, bob × 3 rounds)
    for (let trick = 0; trick < 3; trick++) {
      for (const playerId of PLAYERS) {
        const prompt = controller.promptFor(playerId);
        expect(prompt).toBeDefined();
        expect(prompt!.input.type.kind).toBe('gamepiece-select');
        expect(prompt!.options).toBeDefined();
        expect(prompt!.options!.length).toBeGreaterThan(0);

        const cardId = prompt!.options![0];
        await controller.processAction({ playerId, value: cardId });
      }
    }

    // Final state assertions
    const finalState = controller.getState();

    for (const pid of PLAYERS) {
      expect(handPieceIds(finalState, pid)).toHaveLength(0);
    }
    expect(gameInvPieceIds(finalState, 'table')).toHaveLength(0);
    expect(gameInvPieceIds(finalState, 'discard')).toHaveLength(6);

    const totalScore = score(finalState, 'alice') + score(finalState, 'bob');
    expect(totalScore).toBe(3);

    const aliceScore = score(finalState, 'alice');
    const bobScore = score(finalState, 'bob');
    expect(Math.max(aliceScore, bobScore)).toBeGreaterThanOrEqual(2);

    const trickMessages = messages.filter((m) => m.includes('takes the trick!'));
    expect(trickMessages).toHaveLength(3);

    expect(outcome).toBeDefined();
    expect(controller.isComplete).toBe(true);

    // Event stream assertions — verify key structural events fired
    const effectEvents = eventLog.filter((e) => e.kind === 'effect:execute');
    const flowEnterEvents = eventLog.filter((e) => e.kind === 'flow:enter');
    const inputPromptEvents = eventLog.filter((e) => e.kind === 'input:prompt');
    const inputResolveEvents = eventLog.filter((e) => e.kind === 'input:resolve');
    const messageEvents = eventLog.filter((e) => e.kind === 'message:emit');

    // Setup: fillDeck + shuffle + distribute + message = at least 4 effects
    expect(effectEvents.length).toBeGreaterThanOrEqual(4);
    // 6 card plays → 6 resolves
    expect(inputResolveEvents).toHaveLength(6);
    // 6 prompts (one per card play — simultaneous turns mean 2 prompts then 2 resolves per trick)
    expect(inputPromptEvents.length).toBeGreaterThanOrEqual(6);
    // messages via event stream match outbox drain
    expect(messageEvents).toHaveLength(messages.length);
    // Flow nodes entered: at least the game root + the loop + turn nodes
    expect(flowEnterEvents.length).toBeGreaterThanOrEqual(3);

    // --- Verified outcomes log ---
    console.log('\n┌─── Compiled High Card — Verified Game Outcomes ───');
    console.log(`│ Players: ${PLAYERS.join(', ')}`);
    console.log(`│ Final scores: alice=${aliceScore}, bob=${bobScore}`);
    console.log(`│ Winner: ${aliceScore > bobScore ? 'alice' : 'bob'} (${Math.max(aliceScore, bobScore)}-${Math.min(aliceScore, bobScore)})`);
    console.log(`│ Discard pile: ${gameInvPieceIds(finalState, 'discard').length} cards`);
    console.log(`│ Messages: ${messages.join(' | ')}`);
    console.log(`│ Outcome: ${JSON.stringify(outcome)}`);
    console.log(`│ Events emitted: ${eventLog.length} total`);
    console.log(`│   flow:enter=${flowEnterEvents.length}  effect:execute=${effectEvents.length}`);
    console.log(`│   input:prompt=${inputPromptEvents.length}  input:resolve=${inputResolveEvents.length}`);
    console.log(`│   message:emit=${messageEvents.length}`);
    console.log('├─── Full event trace (chronological) ───');
    for (const e of eventLog) {
      switch (e.kind) {
        case 'flow:enter':
          console.log(`│  [flow:enter]   nodeId=${e.nodeId}  type=${e.nodeType}`);
          break;
        case 'flow:phase':
          console.log(`│  [flow:phase]   nodeId=${e.nodeId}  phase=${e.phase}`);
          break;
        case 'flow:exit':
          console.log(`│  [flow:exit]    nodeId=${e.nodeId}`);
          break;
        case 'effect:execute': {
          const defStr = JSON.stringify(e.context.effectDef);
          const inputsStr = Object.keys(e.context.actionInputs).length
            ? `  inputs=${JSON.stringify(e.context.actionInputs)}`
            : '';
          console.log(`│  [effect:exec]  [${e.effectKind}] ${e.effectId}  actor=${e.context.actorId ?? 'game'}  def=${defStr}${inputsStr}`);
          break;
        }
        case 'input:prompt': {
          const optStr = e.suspension.options
            ? `  options=[${e.suspension.options.slice(0, 3).join(',')}${e.suspension.options.length > 3 ? '…' : ''}]`
            : '';
          console.log(`│  [input:prompt] player=${e.playerId}  inputId=${e.suspension.input.id}  kind=${e.suspension.input.type.kind}${optStr}`);
          break;
        }
        case 'input:resolve':
          console.log(`│  [input:resolve] player=${e.playerId}  value=${JSON.stringify(e.value)}`);
          break;
        case 'message:emit':
          console.log(`│  [message:emit] "${e.message.content}"`);
          break;
        case 'game:init':
          console.log(`│  [game:init]    gameId=${e.gameId}  players=[${e.players.join(',')}]`);
          break;
        case 'game:complete':
          console.log(`│  [game:complete] outcome=${JSON.stringify(e.outcome)}`);
          break;
      }
    }
    console.log('└───────────────────────────────────────────────────\n');
  });
});

// ---------------------------------------------------------------------------
// Liar's Dice — the bid rule narrows prompts and rejects illegal bids
// ---------------------------------------------------------------------------

describe("Compiler e2e — Liar's Dice bid validation", () => {
  const range = (low: number, high: number) =>
    Array.from({ length: high - low + 1 }, (_, i) => low + i);

  it("offers only bids above the current bid and rejects an illegal face value", async () => {
    const controller = new GameController(assembleModule(loadSpec("liars-dice.yaml"), "liars-dice"), {});
    await controller.init("ld", ["alice", "bob"]);

    // Opening bid: 5 x threes.
    await controller.processAction({ playerId: "alice", value: 5 });
    await controller.processAction({ playerId: "alice", value: 3 });

    await controller.processAction({ playerId: "bob", value: { kind: "act", actionId: "makeBid" } });
    // 2 players x 5 dice: quantity is capped at the dice in play.
    expect(controller.promptFor("bob")!.options).toEqual(range(5, 10));

    await controller.processAction({ playerId: "bob", value: 5 });
    expect(controller.promptFor("bob")!.options).toEqual([4, 5, 6]);

    const rejected = controller.processAction({ playerId: "bob", value: 2 });
    await expect(rejected).rejects.toMatchObject({
      name: "IllegalActionError",
      inputId: "faceValue",
      validationMessage: "Bid a higher quantity, or the same quantity with a higher face value.",
    });

    await controller.processAction({ playerId: "bob", value: 4 });
    const state = controller.getState();
    expect(state.gameProperties.currentBidQuantity).toBe(5);
    expect(state.gameProperties.currentBidFace).toBe(4);
  });
});

// ---------------------------------------------------------------------------
// Liar's Dice — resolveChallenge is a native set-state using aggregators
// ---------------------------------------------------------------------------

describe("Compiler e2e — Liar's Dice challenge resolution", () => {
  // Alice holds three 3s, bob holds two 3s: five 3s in play.
  const ALICE_FACES = [3, 3, 3, 1, 1];
  const BOB_FACES = [3, 3, 1, 1, 1];

  async function playChallenge(bidQuantity: number) {
    const mod = assembleModule(loadSpec("liars-dice.yaml"), "liars-dice");
    let live: ReturnType<typeof mod.createSession> | undefined;
    const origCreateSession = mod.createSession.bind(mod);
    (mod as { createSession: typeof mod.createSession }).createSession = (gameId, players) => {
      live = origCreateSession(gameId, players);
      return live;
    };

    const controller = new GameController(mod, {});
    await controller.init("ld-challenge", ["alice", "bob"]);

    const faces: Record<string, number[]> = { alice: ALICE_FACES, bob: BOB_FACES };
    for (const [playerId, playerFaces] of Object.entries(faces)) {
      const cup = live!.state.players[playerId].inventories.playerCup;
      const pieceIds = "pieceIds" in cup ? cup.pieceIds : [];
      expect(pieceIds).toHaveLength(5);
      pieceIds.forEach((id, i) => { live!.state.gamepieces[id].faceValue = playerFaces[i]; });
    }

    await controller.processAction({ playerId: "alice", value: bidQuantity });
    await controller.processAction({ playerId: "alice", value: 3 });
    await controller.processAction({ playerId: "bob", value: { kind: "act", actionId: "challenge" } });
    return controller;
  }

  const cupSize = (state: GameState, playerId: string) => {
    const cup = state.players[playerId].inventories.playerCup;
    return "pieceIds" in cup ? cup.pieceIds.length : -1;
  };

  // The challenge only decides the round; the loser's die goes when they confirm the review step.
  async function expectLoser(bidQuantity: number, loser: "alice" | "bob") {
    const controller = await playChallenge(bidQuantity);
    const afterChallenge = controller.getState();
    expect(afterChallenge.gameProperties.roundLoser).toBe(loser);
    expect(afterChallenge.gameProperties.actualCount).toBe(5);
    expect(cupSize(afterChallenge, "alice")).toBe(5);
    expect(cupSize(afterChallenge, "bob")).toBe(5);
    expect(controller.currentPrompt?.awaiting).toBe(loser);
    expect(controller.currentPrompt?.input.id).toBe("ready");

    await controller.processAction({ playerId: loser, value: true });
    const afterReview = controller.getState();
    const other = loser === "alice" ? "bob" : "alice";
    expect(cupSize(afterReview, loser)).toBe(4);
    expect(cupSize(afterReview, other)).toBe(5);
  }

  it("challenger loses when the bid quantity equals the actual count", async () => {
    await expectLoser(5, "bob");
  });

  it("challenger loses when the actual count exceeds the bid quantity", async () => {
    await expectLoser(4, "bob");
  });

  it("bidder loses when the actual count is below the bid quantity", async () => {
    await expectLoser(6, "alice");
  });

  it("rolls every dealt die to a face in 1..6 during setup", async () => {
    const controller = new GameController(assembleModule(loadSpec("liars-dice.yaml"), "liars-dice"), {});
    await controller.init("ld-roll", ["alice", "bob"]);

    const state = controller.getState();
    for (const playerId of ["alice", "bob"]) {
      const cup = state.players[playerId].inventories.playerCup;
      const pieceIds = "pieceIds" in cup ? cup.pieceIds : [];
      expect(pieceIds).toHaveLength(5);
      for (const id of pieceIds) {
        expect([1, 2, 3, 4, 5, 6]).toContain(state.gamepieces[id].faceValue);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Liar's Dice — full 3-player game on the real seeded RNG. The script fixes
// each round's loser and raise chain; bids are derived from the dice that
// were actually rolled.
// ---------------------------------------------------------------------------

describe("Compiler e2e — Liar's Dice full game", () => {
  const SEATS = ["alice", "bob", "carol"];
  type Bid = [quantity: number, face: number];
  type Raise = "quantity" | "face";

  interface Round {
    raises: Raise[]; // how each bid after the opening one outbids its predecessor
    loser: string; // must be the final bidder or the challenger
    countAboveBid?: true; // challenger loses with count > bid instead of count == bid
  }

  // Alice outlasts bob and carol. Carol is eliminated mid-game (round 10, last seat, so the
  // next round wraps to alice), then bob ends the game in round 13.
  const ROUNDS: Round[] = [
    { raises: [], loser: "bob" },
    { raises: ["quantity"], loser: "carol" },
    { raises: ["face", "quantity"], loser: "carol", countAboveBid: true },
    { raises: [], loser: "alice" },
    { raises: ["face"], loser: "bob" },
    { raises: ["quantity", "face"], loser: "bob", countAboveBid: true },
    { raises: [], loser: "carol" },
    { raises: ["face"], loser: "alice" },
    { raises: ["quantity"], loser: "carol" },
    { raises: [], loser: "carol" },
    { raises: ["quantity", "face"], loser: "alice" },
    { raises: ["face"], loser: "bob" },
    { raises: [], loser: "bob" },
  ];

  const range = (low: number, high: number) =>
    Array.from({ length: Math.max(high - low + 1, 0) }, (_, i) => low + i);

  const cupIds = (state: GameState, playerId: string) => {
    const cup = state.players[playerId].inventories.playerCup;
    return "pieceIds" in cup ? cup.pieceIds : [];
  };

  // First live seat clockwise from `from`, starting at `from` itself when inclusive.
  const liveSeatFrom = (from: string, alive: string[], inclusive: boolean) => {
    const start = SEATS.indexOf(from) + (inclusive ? 0 : 1);
    for (let k = 0; k < SEATS.length; k++) {
      const seat = SEATS[(start + k) % SEATS.length];
      if (alive.includes(seat)) return seat;
    }
    throw new Error("no live seats");
  };

  const faceCounts = (state: GameState) => {
    const counts = new Map<number, number>();
    for (const seat of SEATS) {
      for (const id of cupIds(state, seat)) {
        const face = state.gamepieces[id].faceValue as number;
        counts.set(face, (counts.get(face) ?? 0) + 1);
      }
    }
    return counts;
  };

  // Final bid sets the outcome against the real dice; earlier bids are stepped down from it.
  function planBids(counts: Map<number, number>, round: Round, bidderLoses: boolean): Bid[] | undefined {
    for (const [face, n] of counts) {
      const quantity = bidderLoses ? n + 1 : round.countAboveBid ? n - 1 : n;
      if (quantity < 1) continue;
      const bids: Bid[] = [[quantity, face]];
      for (const raise of [...round.raises].reverse()) {
        const [q, f] = bids[0];
        if (raise === "quantity" ? q <= 1 : f <= 1) break;
        bids.unshift(raise === "quantity" ? [q - 1, f] : [q, f - 1]);
      }
      if (bids.length === round.raises.length + 1) return bids;
    }
    return undefined;
  }

  it("plays 3 players through bids, raises and challenges until one survivor wins", async () => {
    const controller = new GameController(assembleModule(loadSpec("liars-dice.yaml"), "liars-dice"), {
      events: {
        onMessage: (msg) => messages.push(msg.content),
        onComplete: (o) => { outcome = o; },
      },
    });
    const messages: string[] = [];
    let outcome: unknown = undefined;
    await controller.init("ld-full-3p", SEATS);

    const dice: Record<string, number> = { alice: 5, bob: 5, carol: 5 };
    let alive = [...SEATS];
    let starter = liveSeatFrom("alice", alive, true);

    for (const [i, round] of ROUNDS.entries()) {
      try {
        const messagesBefore = messages.length;
        const roundStart = controller.getState();
        const counts = faceCounts(roundStart);
        const diceInPlay = alive.reduce((n, p) => n + dice[p], 0);
        expect([...counts.values()].reduce((a, b) => a + b, 0)).toBe(diceInPlay);

        // Seat order after the starter (live seats only) fixes who bids last and who challenges.
        const bidderCount = round.raises.length + 1;
        const bidders: string[] = [];
        for (let b = 0, seat = starter; b < bidderCount; b++, seat = liveSeatFrom(seat, alive, false)) {
          bidders.push(seat);
        }
        const finalBidder = bidders[bidders.length - 1];
        const challenger = liveSeatFrom(finalBidder, alive, false);
        if (round.loser !== finalBidder && round.loser !== challenger) {
          throw new Error(`script loser ${round.loser} is neither bidder ${finalBidder} nor challenger ${challenger}`);
        }
        const bids = planBids(counts, round, round.loser === finalBidder);
        if (!bids) throw new Error("no rolled face lets the script build this bid chain");

        let prev: Bid = [0, 0];
        for (const [j, [quantity, face]] of bids.entries()) {
          const actor = bidders[j];
          expect(controller.currentPrompt?.awaiting).toBe(actor);
          if (j > 0) {
            const choice = controller.currentPrompt!.input.type;
            expect(choice.kind).toBe("action-select");
            expect(choice.kind === "action-select" ? choice.actions : []).toEqual(["makeBid", "challenge"]);
            await controller.processAction({ playerId: actor, value: { kind: "act", actionId: "makeBid" } });
          }

          const quantityPrompt = controller.promptFor(actor)!;
          expect(quantityPrompt.input.id).toBe("quantity");
          // Same quantity is only legal while a higher face remains; quantity is capped at the dice in play.
          expect(quantityPrompt.options).toEqual(range(prev[1] === 6 ? prev[0] + 1 : Math.max(prev[0], 1), diceInPlay));
          await controller.processAction({ playerId: actor, value: quantity });

          const facePrompt = controller.promptFor(actor)!;
          expect(facePrompt.input.id).toBe("faceValue");
          expect(facePrompt.options).toEqual(quantity > prev[0] ? range(1, 6) : range(prev[1] + 1, 6));
          await controller.processAction({ playerId: actor, value: face });

          prev = [quantity, face];
        }

        expect(controller.currentPrompt?.awaiting).toBe(challenger);
        const standing = controller.getState().gameProperties;
        expect(standing.currentBidQuantity).toBe(prev[0]);
        expect(standing.currentBidFace).toBe(prev[1]);
        expect(standing.currentBidder).toBe(finalBidder);

        // Independent recount of the rule: the challenger loses when the count meets the bid.
        const actualCount = counts.get(prev[1]) ?? 0;
        expect(actualCount >= prev[0] ? challenger : finalBidder).toBe(round.loser);

        await controller.processAction({ playerId: challenger, value: { kind: "act", actionId: "challenge" } });

        // The challenge decides the round and reveals the dice; nobody loses a die until the review step.
        const afterChallenge = controller.getState();
        expect(messages.slice(messagesBefore)).toEqual([
          ...bids.map(([q, f], j) => `${bidders[j]} bids ${q} dice showing ${f}s.`),
          `The bid of ${prev[0]} ${prev[1]}s by ${finalBidder} was challenged — actual count ${actualCount} — ${round.loser} loses a die.`,
        ]);
        expect(afterChallenge.gameProperties.roundLoser).toBe(round.loser);
        expect(afterChallenge.gameProperties.actualCount).toBe(actualCount);
        for (const seat of SEATS) {
          expect(cupIds(afterChallenge, seat)).toHaveLength(dice[seat]);
        }
        expect(controller.pendingPrompts.size).toBe(1);
        expect(controller.currentPrompt?.awaiting).toBe(round.loser);
        expect(controller.currentPrompt?.input.id).toBe("ready");

        await controller.processAction({ playerId: round.loser, value: true });

        dice[round.loser] -= 1;
        alive = SEATS.filter((p) => dice[p] > 0);
        const afterReview = controller.getState();
        for (const seat of SEATS) {
          expect(cupIds(afterReview, seat)).toHaveLength(dice[seat]);
          expect(Boolean(afterReview.players[seat].properties.eliminated)).toBe(dice[seat] === 0);
        }

        if (i < ROUNDS.length - 1) {
          // The review step ran, so the next round is already open and the
          // loser (or the next live seat when the loser was just eliminated) is prompted.
          expect(controller.isComplete).toBe(false);
          expect(afterReview.gameProperties.currentBidQuantity).toBe(0);
          expect(afterReview.gameProperties.currentBidFace).toBe(0);
          expect(afterReview.gameProperties.currentBidder).toBe("");
          expect(afterReview.gameProperties.challengeMade).toBe(false);
          starter = liveSeatFrom(round.loser, alive, true);
          expect(controller.pendingPrompts.size).toBe(1);
          expect(controller.currentPrompt?.awaiting).toBe(starter);
          expect(controller.currentPrompt?.input.id).toBe("quantity");
        }
      } catch (err) {
        (err as Error).message = `round ${i + 1}: ${(err as Error).message}`;
        throw err;
      }
    }

    expect(dice).toEqual({ alice: 2, bob: 0, carol: 0 });
    expect(controller.isComplete).toBe(true);
    expect(outcome).toMatchObject({ reason: "win-conditions", winnerIds: ["alice"] });
  });
});

// ---------------------------------------------------------------------------
// Rule-driven repeat: a turn that continues while `until` is false.
// ---------------------------------------------------------------------------

describe("Compiler e2e — repeat count { until }", () => {
  const SPEC = `
metadata:
  name: Repeat Until
  playerCount: { min: 2, max: 2 }
state:
  player:
    properties:
      - id: acted
        type: { kind: number, min: 0, max: 10 }
        default: 0
        description: Actions taken by this player.
actions:
  actions:
    - id: act
      label: Act
      description: Confirm and count one action.
      steps:
        - input: confirm
          label: Confirm
          type: { kind: boolean }
        - effect: set-state
          path: player.property.acted
          value: { delta: 1 }
          target: actor
flow:
  root:
    kind: game
    label: Repeat Until
    children:
      - kind: loop
        id: rounds
        count: 1
        children:
          - kind: turn
            id: acting
            actor: all
            turnOrder: { kind: seat, direction: clockwise }
            grammar:
              kind: repeat
              count: { until: "actor.property.acted >= 3" }
              body: { kind: action, ref: act }
`;

  it("keeps the same seat acting until the rule holds, then moves to the next seat", async () => {
    const result = validate(load(SPEC));
    if (!result.valid) throw new Error(JSON.stringify(result.errors, null, 2));
    const controller = new GameController(assembleModule(result.spec, "repeat-until"));
    await controller.init("until-e2e", ["alice", "bob"]);

    const acted = (playerId: string) => Number(controller.getState().players[playerId].properties.acted);

    for (let i = 1; i <= 3; i++) {
      expect(controller.promptFor("alice")).toBeDefined();
      expect(controller.promptFor("bob")).toBeUndefined();
      await controller.processAction({ playerId: "alice", value: true });
      expect(acted("alice")).toBe(i);
    }

    expect(acted("bob")).toBe(0);
    expect(controller.promptFor("alice")).toBeUndefined();
    expect(controller.promptFor("bob")).toBeDefined();

    for (let i = 0; i < 3; i++) await controller.processAction({ playerId: "bob", value: true });
    expect(acted("bob")).toBe(3);
    expect(controller.isComplete).toBe(true);
  });
});
 
// ---------------------------------------------------------------------------
// Optional sequence step inside a rule-driven repeat.
// ---------------------------------------------------------------------------

describe("Compiler e2e — optional sequence step", () => {
  const SPEC = `
metadata:
  name: Optional Step
  playerCount: { min: 2, max: 2 }
state:
  player:
    properties:
      - id: acted
        type: { kind: number, min: 0, max: 10 }
        default: 0
        description: Actions taken by this player.
      - id: bonus
        type: { kind: number, min: 0, max: 10 }
        default: 0
        description: Bonus steps taken by this player.
actions:
  actions:
    - id: act
      label: Act
      description: Confirm and count one action.
      steps:
        - input: confirm
          label: Confirm
          type: { kind: boolean }
        - effect: set-state
          path: player.property.acted
          value: { delta: 1 }
          target: actor
    - id: bonus
      label: Bonus
      description: Count one bonus; available only after exactly two actions.
      preconditions: "actor.property.acted == 2"
      steps:
        - effect: set-state
          path: player.property.bonus
          value: { delta: 1 }
          target: actor
flow:
  root:
    kind: game
    label: Optional Step
    children:
      - kind: loop
        id: rounds
        count: 1
        children:
          - kind: turn
            id: acting
            actor: all
            turnOrder: { kind: seat, direction: clockwise }
            grammar:
              kind: repeat
              count: { until: "actor.property.acted >= 3" }
              body:
                kind: sequence
                steps:
                  - { kind: action, ref: act }
                  - { kind: action, ref: bonus, optional: true }
`;

  it("skips the step while its precondition is false and runs it, unprompted, once it holds", async () => {
    const result = validate(load(SPEC));
    if (!result.valid) throw new Error(JSON.stringify(result.errors, null, 2));
    const controller = new GameController(assembleModule(result.spec, "optional-step"));
    await controller.init("optional-e2e", ["alice", "bob"]);

    const prop = (playerId: string, id: string) => Number(controller.getState().players[playerId].properties[id]);
    const act = (playerId: string) => controller.processAction({ playerId, value: true });

    // acted 0 -> 1: bonus unavailable, skipped.
    await act("alice");
    expect([prop("alice", "acted"), prop("alice", "bonus")]).toEqual([1, 0]);
    expect(controller.promptFor("alice")).toBeDefined();

    // acted 1 -> 2: bonus now available and runs without a prompt.
    await act("alice");
    expect([prop("alice", "acted"), prop("alice", "bonus")]).toEqual([2, 1]);
    expect(controller.promptFor("alice")).toBeDefined();

    // acted 2 -> 3: bonus unavailable again; the until rule ends alice's turn.
    await act("alice");
    expect([prop("alice", "acted"), prop("alice", "bonus")]).toEqual([3, 1]);
    expect(controller.promptFor("alice")).toBeUndefined();
    expect(controller.promptFor("bob")).toBeDefined();
    expect(prop("bob", "bonus")).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Selector filters that compare the candidate piece with other pieces.
// ---------------------------------------------------------------------------

describe("Compiler e2e — selector filter compares candidate with other pieces", () => {
  const ACTIONS: Record<string, string> = {
    collect: `
    - id: collect
      label: Collect
      description: Move every piece whose value appears 4 times in hand to sets.
      steps:
        - input: confirm
          label: Confirm
          type: { kind: boolean }
        - effect: move
          from:
            inventory: hand
            select: all
            filter: "count(actor.inventory.hand, piece.property.value == target.property.value) == 4"
          to: { inventory: sets }
        - effect: set-state
          path: player.property.sets
          value: { expr: "count(actor.inventory.sets) / 4" }
          target: actor`,
    pick: `
    - id: pick
      label: Pick
      description: Move every piece in hand with the chosen value to sets.
      steps:
        - input: pick
          label: Value
          type: { kind: enum, values: [a, b, c] }
        - effect: move
          from:
            inventory: hand
            select: all
            filter: "piece.property.value == input.pick"
          to: { inventory: sets }`,
  };

  function buildSpec(counts: Record<string, number>, action: "collect" | "pick") {
    const dealt = Object.values(counts).reduce((a, b) => a + b, 0);
    const catalog = Object.entries(counts)
      .map(([value, quantity]) => `    - typeId: card\n      properties: { value: ${value} }\n      quantity: ${quantity}`)
      .join("\n");
    return `
metadata:
  name: Filter Compare
  playerCount: { min: 1, max: 1 }
state:
  player:
    properties:
      - id: sets
        type: { kind: number, min: 0, max: 10 }
        default: 0
        description: Complete groups collected.
gamepieceTypes:
  types:
    - id: card
      category: card
      description: A card with a value.
      properties:
        - id: value
          label: Value
          type: { kind: enum, values: [a, b, c] }
          mutable: false
          visibility: always
inventories:
  types:
    - id: hand
      scope: { kind: player }
      accepts: [card]
      visibility: owner
      description: Cards in hand.
    - id: sets
      scope: { kind: player }
      accepts: [card]
      visibility: always
      description: Collected cards.
effects:
  effects:
    - id: deal
      effect: distribute
      from: { inventory: "game:unassigned", select: top, ofType: card }
      to: { inventory: hand }
      count: ${dealt}
actions:
  actions:${ACTIONS[action]}
flow:
  root:
    kind: game
    label: Filter Compare
    hooks:
      onEnter:
        - effectRef: deal
    children:
      - kind: loop
        id: rounds
        count: 1
        children:
          - kind: turn
            id: acting
            actor: all
            turnOrder: { kind: seat, direction: clockwise }
            grammar: { kind: action, ref: ${action} }
catalog:
  entries:
${catalog}
`;
  }

  async function start(counts: Record<string, number>, action: "collect" | "pick") {
    const result = validate(load(buildSpec(counts, action)));
    if (!result.valid) throw new Error(JSON.stringify(result.errors, null, 2));
    const controller = new GameController(assembleModule(result.spec, "filter-compare"));
    await controller.init("filter-e2e", ["alice"]);
    return controller;
  }

  function valuesIn(controller: GameController, inventoryId: string): string[] {
    const state = controller.getState();
    const inv = state.players.alice.inventories[inventoryId];
    const ids = "pieceIds" in inv ? inv.pieceIds : [];
    return ids.map((id) => String(state.gamepieces[id].properties.value)).sort();
  }

  it("moves only pieces whose value appears 4 times in hand", async () => {
    const controller = await start({ a: 4, b: 2, c: 1 }, "collect");
    expect(valuesIn(controller, "hand")).toEqual(["a", "a", "a", "a", "b", "b", "c"]);

    await controller.processAction({ playerId: "alice", value: true });

    expect(valuesIn(controller, "sets")).toEqual(["a", "a", "a", "a"]);
    expect(valuesIn(controller, "hand")).toEqual(["b", "b", "c"]);
    expect(Number(controller.getState().players.alice.properties.sets)).toBe(1);
  });

  it("moves two complete groups and counts them", async () => {
    const controller = await start({ a: 4, b: 4 }, "collect");

    await controller.processAction({ playerId: "alice", value: true });

    expect(valuesIn(controller, "sets")).toEqual(["a", "a", "a", "a", "b", "b", "b", "b"]);
    expect(valuesIn(controller, "hand")).toEqual([]);
    expect(Number(controller.getState().players.alice.properties.sets)).toBe(2);
  });

  it("exposes action inputs to a move filter", async () => {
    const controller = await start({ a: 4, b: 2, c: 1 }, "pick");

    await controller.processAction({ playerId: "alice", value: "b" });

    expect(valuesIn(controller, "sets")).toEqual(["b", "b"]);
    expect(valuesIn(controller, "hand")).toEqual(["a", "a", "a", "a", "c"]);
  });
});

// ---------------------------------------------------------------------------
// input.<id>.property.<prop>: a property of the piece a gamepiece-select input chose.
// ---------------------------------------------------------------------------

describe("Compiler e2e — input.<id>.property.<prop>", () => {
  const SINGLE_PIECE = "{ kind: gamepiece-select, inventory: hand, ofType: card }";
  const MATCHING = "piece.property.value == input.card.property.value";

  function buildSpec(opts: { inputType: string; filter: string; named?: boolean }) {
    const move = (indent: number) =>
      [
        `from: { inventory: hand, select: all, filter: "${opts.filter}" }`,
        "to: { inventory: sets }",
      ]
        .map((line) => `\n${" ".repeat(indent)}${line}`)
        .join("");
    return `
metadata:
  name: Input Piece Property
  playerCount: { min: 1, max: 1 }
gamepieceTypes:
  types:
    - id: card
      category: card
      description: A card with a value.
      properties:
        - id: value
          label: Value
          type: { kind: enum, values: [a, b, c] }
          mutable: false
          visibility: always
inventories:
  types:
    - id: hand
      scope: { kind: player }
      accepts: [card]
      visibility: owner
      description: Cards in hand.
    - id: sets
      scope: { kind: player }
      accepts: [card]
      visibility: always
      description: Collected cards.
effects:
  effects:
    - id: deal
      effect: distribute
      from: { inventory: "game:unassigned", select: top, ofType: card }
      to: { inventory: hand }
      count: 6${
        opts.named
          ? `
    - id: moveMatching
      effect: move${move(6)}`
          : ""
      }
actions:
  actions:
    - id: match
      label: Match
      description: Move the cards matching the chosen one to sets.
      steps:
        - input: card
          label: Card
          type: ${opts.inputType}
${
  opts.named
    ? "        - effectRef: moveMatching"
    : `        - effect: move${move(10)}`
}
flow:
  root:
    kind: game
    label: Input Piece Property
    hooks:
      onEnter:
        - effectRef: deal
    children:
      - kind: loop
        id: rounds
        count: 1
        children:
          - kind: turn
            id: acting
            actor: all
            turnOrder: { kind: seat, direction: clockwise }
            grammar: { kind: action, ref: match }
catalog:
  entries:
    - { typeId: card, properties: { value: a }, quantity: 3 }
    - { typeId: card, properties: { value: b }, quantity: 2 }
    - { typeId: card, properties: { value: c }, quantity: 1 }
`;
  }

  function compile(opts: Parameters<typeof buildSpec>[0]) {
    const result = validate(load(buildSpec(opts)));
    if (!result.valid) throw new Error(JSON.stringify(result.errors, null, 2));
    return assembleModule(result.spec, "input-piece-property");
  }

  function valuesIn(controller: GameController, inventoryId: string): string[] {
    const state = controller.getState();
    const inv = state.players.alice.inventories[inventoryId];
    const ids = "pieceIds" in inv ? inv.pieceIds : [];
    return ids.map((id) => String(state.gamepieces[id].properties.value)).sort();
  }

  async function chooseCardWithValue(value: string, named = false) {
    const controller = new GameController(
      compile({ inputType: SINGLE_PIECE, filter: MATCHING, named }),
    );
    await controller.init("input-prop-e2e", ["alice"]);
    const state = controller.getState();
    const hand = state.players.alice.inventories.hand;
    const pieceId = ("pieceIds" in hand ? hand.pieceIds : []).find(
      (id) => state.gamepieces[id].properties.value === value,
    );
    await controller.processAction({ playerId: "alice", value: pieceId });
    return controller;
  }

  it("moves the pieces sharing a property with the chosen piece", async () => {
    const controller = await chooseCardWithValue("b");

    expect(valuesIn(controller, "sets")).toEqual(["b", "b"]);
    expect(valuesIn(controller, "hand")).toEqual(["a", "a", "a", "c"]);
  });

  it("follows the chosen piece, not a fixed value", async () => {
    const controller = await chooseCardWithValue("a");

    expect(valuesIn(controller, "sets")).toEqual(["a", "a", "a"]);
    expect(valuesIn(controller, "hand")).toEqual(["b", "b", "c"]);
  });

  it("works in a named effect the action calls", async () => {
    const controller = await chooseCardWithValue("b", true);

    expect(valuesIn(controller, "sets")).toEqual(["b", "b"]);
  });

  it("rejects the path on an input that is not a gamepiece-select", () => {
    expect(() =>
      compile({ inputType: "{ kind: number, min: 1, max: 3 }", filter: MATCHING }),
    ).toThrow(/reads input\.card\.property\.value, but input "card" is not a single-piece gamepiece-select input/);
  });

  it("rejects the path on a multi-piece gamepiece-select", () => {
    expect(() =>
      compile({
        inputType: "{ kind: gamepiece-select, inventory: hand, ofType: card, count: 2 }",
        filter: MATCHING,
      }),
    ).toThrow(/reads input\.card\.property\.value, but input "card" is not a single-piece gamepiece-select input/);
  });

  it("rejects a property the input's gamepiece type does not have", () => {
    expect(() =>
      compile({ inputType: SINGLE_PIECE, filter: "piece.property.value == input.card.property.missing" }),
    ).toThrow(/gamepiece type "card" \(input "card" ofType\) has no property "missing"/);
  });

  it("rejects an input path other than .property.<prop>", () => {
    expect(() =>
      compile({ inputType: SINGLE_PIECE, filter: "piece.id == input.card.id" }),
    ).toThrow(/the only allowed form is input\.card\.property\.<prop>/);
  });

  it("rejects the path in a named effect when the action's input is not a single piece", () => {
    expect(() =>
      compile({ inputType: "{ kind: number, min: 1, max: 3 }", filter: MATCHING, named: true }),
    ).toThrow(/reads input\.card\.property\.value, but input "card" is not a single-piece gamepiece-select input/);
  });

  it("rejects the path on an input the action does not declare", () => {
    expect(() =>
      compile({ inputType: SINGLE_PIECE, filter: "piece.property.value == input.other.property.value" }),
    ).toThrow(/reads input\.other\.property\.value, but "other" is not an input of this action/);
  });
});

// ---------------------------------------------------------------------------
// inventory-position filters: the `cell` root and piece.row / piece.col
// (docs/duelyst-gaps-plan.md G3). A generic 3x3 board, not any particular game.
// ---------------------------------------------------------------------------

describe("Compiler e2e — inventory-position filters", () => {
  const buildSpec = (filter: string) => `
metadata:
  name: Position Filter
  playerCount: { min: 1, max: 1 }
gamepieceTypes:
  types:
    - id: unit
      category: token
      description: A unit placed on the board.
      properties:
        - id: tag
          label: Tag
          type: { kind: enum, values: [a, b] }
          mutable: false
          visibility: always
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
      count: 4
actions:
  actions:
    - id: place
      label: Place
      description: Place a unit on a cell.
      steps:
        - input: dest
          label: Cell
          type:
            kind: inventory-position
            inventory: board
            filter: "${filter}"
        - effect: move
          from: { inventory: reserve, select: top }
          to: { inventory: board, at: { param: dest } }
flow:
  root:
    kind: game
    label: Position Filter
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
            grammar: { kind: action, ref: place }
catalog:
  entries:
    - { typeId: unit, properties: { tag: a }, quantity: 4 }
`;

  async function start(filter: string) {
    const result = validate(load(buildSpec(filter)));
    if (!result.valid) throw new Error(JSON.stringify(result.errors, null, 2));
    const controller = new GameController(assembleModule(result.spec, "position-filter"));
    await controller.init("position-filter-e2e", ["alice"]);
    return controller;
  }

  const options = (controller: GameController) => controller.promptFor("alice")!.options;
  const place = (controller: GameController, cell: string) =>
    controller.processAction({ playerId: "alice", value: cell });

  it("offers only the cells the filter allows", async () => {
    const controller = await start("cell.empty and cell.row < 2");
    expect(options(controller)).toEqual(["0:0", "0:1", "0:2", "1:0", "1:1", "1:2"]);
  });

  it("drops a cell once a piece is on it", async () => {
    const controller = await start("cell.empty and cell.row < 2");
    await place(controller, "0:1");
    expect(options(controller)).toEqual(["0:0", "0:2", "1:0", "1:1", "1:2"]);
  });

  it("places the piece on the chosen cell", async () => {
    const controller = await start("cell.empty");
    await place(controller, "1:2");
    const board = controller.getState().gameInventories.board;
    expect(board.structure === "grid" && board.cells["1:2"]).not.toBeNull();
    expect(board.structure === "grid" && board.cells["0:0"]).toBeNull();
  });

  it("rejects an answer the filter excludes", async () => {
    const controller = await start("cell.empty and cell.row < 2");
    await expect(place(controller, "2:0")).rejects.toBeDefined();
  });

  it("compares pieces on the board with the candidate cell via piece.row inside an aggregator", async () => {
    const controller = await start(
      "cell.empty and (count(game.inventory.board) == 0 or any(game.inventory.board, piece.row == cell.row))",
    );
    expect(options(controller)).toHaveLength(9);
    await place(controller, "1:1");
    expect(options(controller)).toEqual(["1:0", "1:2"]);
  });

  it("reads a placed piece's property through cell.piece, guarded by cell.empty", async () => {
    const controller = await start("cell.empty or cell.piece.property.tag != 'a'");
    expect(options(controller)).toHaveLength(9);
    await place(controller, "0:0");
    expect(options(controller)).toHaveLength(8);
  });

  it("rejects a cell root outside an inventory-position filter", () => {
    const spec = buildSpec("cell.empty").replace(
      "      steps:\n        - input: dest",
      "      preconditions: cell.empty\n      steps:\n        - input: dest",
    );
    const result = validate(load(spec));
    if (!result.valid) throw new Error(JSON.stringify(result.errors, null, 2));
    expect(() => assembleModule(result.spec, "position-filter")).toThrow(/'cell' is not available in this context/);
  });
});

// ---------------------------------------------------------------------------
// Grid skirmish: filtered placement and reachable() movement (docs/duelyst-gaps-plan.md G5).
// A generic 3x3 board, not any particular game.
// ---------------------------------------------------------------------------

describe("Compiler e2e — grid skirmish", () => {
  const SPEC = `
metadata:
  name: Skirmish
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
      description: Place a unit on an empty cell next to one of your units (anywhere for your first).
      steps:
        - input: dest
          label: Cell
          type:
            kind: inventory-position
            inventory: board
            filter: 'cell.empty and (count(game.inventory.board, piece.property.owner == actor.id) == 0 or any(game.inventory.board, piece.property.owner == actor.id and distance(piece, cell, "orthogonal") == 1))'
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
          type:
            kind: gamepiece-select
            inventory: board
            filter: piece.property.owner == actor.id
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
    label: Skirmish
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

  async function start(spec = SPEC) {
    const result = validate(load(spec));
    if (!result.valid) throw new Error(JSON.stringify(result.errors, null, 2));
    const controller = new GameController(assembleModule(result.spec, "skirmish"));
    await controller.init("skirmish-e2e", ["alice", "bob"]);
    return controller;
  }

  const offeredActions = (controller: GameController, playerId: string) => {
    const type = controller.promptFor(playerId)!.input.type;
    if (type.kind !== "action-select") throw new Error(`expected an action-select prompt, got ${type.kind}`);
    return type.actions;
  };
  const options = (controller: GameController, playerId: string) => controller.promptFor(playerId)!.options;
  const choose = (controller: GameController, playerId: string, actionId: string) =>
    controller.processAction({ playerId, value: { kind: "act", actionId } });
  const answer = (controller: GameController, playerId: string, value: string) =>
    controller.processAction({ playerId, value });
  const cells = (controller: GameController) => {
    const board = controller.getState().gameInventories.board;
    if (board.structure !== "grid") throw new Error("board is not a grid");
    return board.cells;
  };
  const ownerOf = (controller: GameController, pieceId: string | null) =>
    pieceId === null ? null : controller.getState().gamepieces[pieceId].properties.owner;

  it("offers only legal cells at each prompt and moves a unit through its own units but not past an enemy", async () => {
    const controller = await start();

    // Nothing of alice's is on the board, so move is not legal; the lone action is chosen for her
    // and she is asked for a cell, which may be anywhere for her first unit.
    expect(controller.promptFor("alice")!.input.id).toBe("dest");
    expect(options(controller, "alice")).toEqual(
      ["0:0", "0:1", "0:2", "1:0", "1:1", "1:2", "2:0", "2:1", "2:2"],
    );
    await answer(controller, "alice", "0:0");

    // Bob's first unit may go on any empty cell.
    expect(controller.promptFor("bob")!.input.id).toBe("dest");
    expect(options(controller, "bob")).toEqual(["0:1", "0:2", "1:0", "1:1", "1:2", "2:0", "2:1", "2:2"]);
    await answer(controller, "bob", "0:1");

    // Alice may place only next to her own unit: the one empty neighbour of 0:0.
    expect(offeredActions(controller, "alice")).toEqual(["place", "move"]);
    await choose(controller, "alice", "place");
    expect(options(controller, "alice")).toEqual(["1:0"]);
    await answer(controller, "alice", "1:0");

    // Bob's empty neighbours of 0:1 are 0:2 and 1:1.
    expect(offeredActions(controller, "bob")).toEqual(["place", "move"]);
    await choose(controller, "bob", "place");
    expect(options(controller, "bob")).toEqual(["0:2", "1:1"]);
    await answer(controller, "bob", "1:1");

    // Board now: row 0 = A B ., row 1 = A B ., row 2 = . . .
    expect(Object.entries(cells(controller)).filter(([, id]) => id !== null).map(([key]) => key)).toEqual([
      "0:0",
      "0:1",
      "1:0",
      "1:1",
    ]);
    const unitAt = (key: string) => cells(controller)[key] as string;

    // Alice picks among her two units on the board.
    expect(offeredActions(controller, "alice")).toEqual(["place", "move"]);
    await choose(controller, "alice", "move");
    expect([...options(controller, "alice")!].sort()).toEqual([unitAt("0:0"), unitAt("1:0")].sort());
    await answer(controller, "alice", unitAt("0:0"));

    // From 0:0: 0:1 is an enemy and blocks the way to 0:2; 2:0 is two steps through her own unit at 1:0.
    expect(options(controller, "alice")).toEqual(["2:0"]);
    const moved = unitAt("0:0");
    await answer(controller, "alice", "2:0");

    expect(cells(controller)["0:0"]).toBeNull();
    expect(cells(controller)["2:0"]).toBe(moved);
    expect(ownerOf(controller, moved)).toBe("alice");
    expect(controller.promptFor("bob")).toBeDefined();
  });

  it("rejects a destination the reachable filter excludes", async () => {
    const controller = await start();
    await answer(controller, "alice", "0:0");
    await answer(controller, "bob", "0:1");
    await choose(controller, "alice", "move");
    await answer(controller, "alice", (cells(controller)["0:0"] as string));

    // 0:2 is only reachable by going through bob's unit.
    await expect(answer(controller, "alice", "0:2")).rejects.toBeDefined();
  });

  // Dead-end pruning (docs/duelyst-gaps-plan.md 1e).

  it("does not offer a unit that has no reachable cell", async () => {
    const controller = await start(SPEC.replace("        count: 3\n        children:", "        count: 4\n        children:"));
    const unitAt = (key: string) => cells(controller)[key] as string;

    await answer(controller, "alice", "0:0");
    await answer(controller, "bob", "0:1");
    await choose(controller, "alice", "place");
    await answer(controller, "alice", "1:0");
    await choose(controller, "bob", "place");
    await answer(controller, "bob", "1:1");

    await choose(controller, "alice", "move");
    await answer(controller, "alice", unitAt("1:0"));
    expect(options(controller, "alice")).toEqual(["2:0", "2:1"]);
    await answer(controller, "alice", "2:1");

    await choose(controller, "bob", "place");
    expect(options(controller, "bob")).toEqual(["0:2", "1:0", "1:2"]);
    await answer(controller, "bob", "1:0");

    // Board: row 0 = A B ., row 1 = B B ., row 2 = . A . — alice's unit at 0:0 is boxed in.
    const stuck = unitAt("0:0");
    expect(ownerOf(controller, stuck)).toBe("alice");
    expect(offeredActions(controller, "alice")).toEqual(["place", "move"]);
    await choose(controller, "alice", "move");
    expect(options(controller, "alice")).toEqual([unitAt("2:1")]);
  });

  it("does not offer move when none of the actor's units can move", async () => {
    // Placement anywhere, so alice can still place while her only unit is boxed in.
    const spec = SPEC.replace(/filter: 'cell\.empty and \(count[^\n]*/, "filter: cell.empty");
    const controller = await start(spec);

    await answer(controller, "alice", "2:0");
    await answer(controller, "bob", "0:1");

    await choose(controller, "alice", "move");
    await answer(controller, "alice", cells(controller)["2:0"] as string);
    expect(options(controller, "alice")).toEqual(["0:0", "1:0", "1:1", "2:1", "2:2"]);
    await answer(controller, "alice", "0:0");

    await choose(controller, "bob", "place");
    await answer(controller, "bob", "1:0");

    // Alice's only unit (0:0) is boxed in by bob's units at 0:1 and 1:0: move is pruned, so the
    // lone remaining action (place) is chosen for her and she is asked for its cell.
    expect(controller.promptFor("alice")!.input.id).toBe("dest");
    expect(options(controller, "alice")).toEqual(["0:2", "1:1", "1:2", "2:0", "2:1", "2:2"]);
  });
});

// ---------------------------------------------------------------------------
// Turn-hook idiom checks (docs/duelyst-gaps-plan.md 1c-T): mandatory no-input
// first/last sequence steps standing in for per-player turn start/end hooks.
// ---------------------------------------------------------------------------

describe("Compiler e2e — turn start/end steps idiom", () => {
  function buildSpec(loop: string, grammar: string | undefined): string {
    return `
metadata:
  name: Turn Steps
  playerCount: { min: 2, max: 3 }
state:
  player:
    properties:
      - id: mana
        type: { kind: number, min: 0, max: 20 }
        default: 0
        description: Resource refilled by the start step.
      - id: starts
        type: { kind: number, min: 0, max: 20 }
        default: 0
        description: Start steps run.
      - id: ends
        type: { kind: number, min: 0, max: 20 }
        default: 0
        description: End steps run.
      - id: acts
        type: { kind: number, min: 0, max: 20 }
        default: 0
        description: Acts taken.
actions:
  actions:
    - id: startTurn
      label: Start
      description: Refill mana.
      steps:
        - effect: set-state
          path: player.property.mana
          value: 5
          target: actor
        - effect: set-state
          path: player.property.starts
          value: { delta: 1 }
          target: actor
    - id: act
      label: Act
      description: Spend mana.
      steps:
        - input: confirm
          label: Confirm
          type: { kind: boolean }
        - effect: set-state
          path: player.property.mana
          value: { delta: -2 }
          target: actor
        - effect: set-state
          path: player.property.acts
          value: { delta: 1 }
          target: actor
    - id: endTurn
      label: End
      description: Count the end of the turn.
      steps:
        - effect: set-state
          path: player.property.ends
          value: { delta: 1 }
          target: actor
flow:
  root:
    kind: game
    label: Turn Steps
    children:
      - kind: loop
        id: rounds
${loop}
        children:
          - kind: turn
            id: acting
            actor: all
            turnOrder: { kind: seat, direction: clockwise }${
              grammar === undefined ? "" : `\n            grammar:\n${grammar}`
            }
`;
  }

  const START = "{ kind: action, ref: startTurn }";
  const END = "{ kind: action, ref: endTurn }";
  const ACT_ONLY = `              kind: sequence
              steps:
                - ${START}
                - { kind: action, ref: act }
                - ${END}`;

  async function start(yaml: string, players: string[]) {
    const result = validate(load(yaml));
    if (!result.valid) throw new Error(JSON.stringify(result.errors, null, 2));
    const controller = new GameController(assembleModule(result.spec, "turn-steps"));
    await controller.init("turn-steps-e2e", players);
    const prop = (playerId: string, id: string) =>
      Number(controller.getState().players[playerId].properties[id]);
    const act = (playerId: string) => controller.processAction({ playerId, value: true });
    return { controller, prop, act };
  }

  // 1
  it("refills a per-player resource at the start step; value is right in the player's own turn and the opponent's", async () => {
    const { controller, prop, act } = await start(
      buildSpec("        count: 2", ACT_ONLY),
      ["alice", "bob"],
    );

    expect([prop("alice", "mana"), prop("bob", "mana")]).toEqual([5, 0]);
    expect(controller.promptFor("alice")).toBeDefined();
    expect(controller.promptFor("bob")).toBeUndefined();

    await act("alice");
    expect([prop("alice", "mana"), prop("bob", "mana")]).toEqual([3, 5]);
    expect([prop("alice", "ends"), prop("bob", "starts")]).toEqual([1, 1]);
    expect(controller.promptFor("bob")).toBeDefined();

    await act("bob");
    expect([prop("alice", "mana"), prop("bob", "mana")]).toEqual([5, 3]);
    expect([prop("alice", "starts"), prop("alice", "ends")]).toEqual([2, 1]);

    await act("alice");
    await act("bob");
    expect([prop("alice", "starts"), prop("alice", "ends")]).toEqual([2, 2]);
    expect([prop("bob", "starts"), prop("bob", "ends")]).toEqual([2, 2]);
    expect(controller.isComplete).toBe(true);
  });

  // 2
  it("exits a checkAfter: turn loop at once when the end step satisfies its endCondition", async () => {
    const grammar = `              kind: sequence
              steps:
                - { kind: action, ref: act }
                - ${END}`;
    const { controller, prop, act } = await start(
      buildSpec(
        '        endCondition: "actor.property.ends >= 1"\n        checkAfter: turn',
        grammar,
      ),
      ["alice", "bob"],
    );

    await act("alice");

    expect(prop("alice", "ends")).toBe(1);
    expect(prop("bob", "acts")).toBe(0);
    expect(controller.isComplete).toBe(true);
  });

  // 3
  it("runs start and end steps once per seat in an actor: all setup turn", async () => {
    const { controller, prop, act } = await start(
      buildSpec("        count: 1", ACT_ONLY),
      ["alice", "bob", "carol"],
    );

    for (const id of ["alice", "bob", "carol"]) {
      expect(controller.promptFor(id)).toBeDefined();
      await act(id);
    }

    for (const id of ["alice", "bob", "carol"]) {
      expect([prop(id, "starts"), prop(id, "ends"), prop(id, "acts")]).toEqual([1, 1, 1]);
    }
    expect(controller.isComplete).toBe(true);
  });

  // 4
  it("has no default grammar to wrap: a turn without a grammar is rejected by the schema", () => {
    const result = validate(load(buildSpec("        count: 1", undefined)));
    expect(result.valid).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Per-player turn hooks (docs/duelyst-gaps-plan.md 1c-C): onTurnStart / onTurnEnd.
// ---------------------------------------------------------------------------

describe("Compiler e2e — onTurnStart / onTurnEnd", () => {
  const HOOKS = `            hooks:
              onTurnStart:
                - effectRef: refill
                - effect: set-state
                  path: player.property.starts
                  value: { delta: 1 }
                  target: actor
              onTurnEnd:
                - effect: set-state
                  path: player.property.ends
                  value: { delta: 1 }
                  target: actor`;

  function buildSpec(loop: string, grammar: string): string {
    return `
metadata:
  name: Turn Hooks
  playerCount: { min: 2, max: 3 }
state:
  player:
    properties:
      - id: mana
        type: { kind: number, min: 0, max: 20 }
        default: 0
        description: Resource refilled by the start hook.
      - id: starts
        type: { kind: number, min: 0, max: 20 }
        default: 0
        description: Start hooks run.
      - id: ends
        type: { kind: number, min: 0, max: 20 }
        default: 0
        description: End hooks run.
      - id: acts
        type: { kind: number, min: 0, max: 20 }
        default: 0
        description: Acts taken.
effects:
  effects:
    - id: refill
      effect: set-state
      path: player.property.mana
      value: 5
      target: actor
actions:
  actions:
    - id: act
      label: Act
      description: Spend mana.
      steps:
        - input: confirm
          label: Confirm
          type: { kind: boolean }
        - effect: set-state
          path: player.property.mana
          value: { delta: -2 }
          target: actor
        - effect: set-state
          path: player.property.acts
          value: { delta: 1 }
          target: actor
flow:
  root:
    kind: game
    label: Turn Hooks
    children:
      - kind: loop
        id: rounds
${loop}
        children:
          - kind: turn
            id: acting
            actor: all
            turnOrder: { kind: seat, direction: clockwise }
${HOOKS}
            grammar:
${grammar}
`;
  }

  const ACT = "              { kind: action, ref: act }";
  const PASSABLE = `              kind: choice
              passable: true
              options:
                - { kind: action, ref: act }`;
  const UNTIL_PASS = `              kind: repeat
              count: until-pass
              body:
                kind: choice
                passable: true
                options:
                  - { kind: action, ref: act }`;

  async function start(loop: string, grammar: string, players: string[]) {
    const result = validate(load(buildSpec(loop, grammar)));
    if (!result.valid) throw new Error(JSON.stringify(result.errors, null, 2));
    const controller = new GameController(assembleModule(result.spec, "turn-hooks"));
    await controller.init("turn-hooks-e2e", players);
    const prop = (playerId: string, id: string) =>
      Number(controller.getState().players[playerId].properties[id]);
    const confirm = (playerId: string) => controller.processAction({ playerId, value: true });
    const choose = (playerId: string) =>
      controller.processAction({ playerId, value: { kind: "act", actionId: "act" } });
    const pass = (playerId: string) =>
      controller.processAction({ playerId, value: { kind: "pass" } });
    return { controller, prop, confirm, choose, pass };
  }

  it("refills a per-player resource at the start of each player's own turn, not the opponent's", async () => {
    const { controller, prop, confirm } = await start("        count: 2", ACT, ["alice", "bob"]);

    expect([prop("alice", "mana"), prop("bob", "mana")]).toEqual([5, 0]);
    expect(controller.promptFor("alice")).toBeDefined();
    expect(controller.promptFor("bob")).toBeUndefined();

    await confirm("alice");
    expect([prop("alice", "mana"), prop("bob", "mana")]).toEqual([3, 5]);
    expect([prop("alice", "ends"), prop("bob", "starts")]).toEqual([1, 1]);
    expect(controller.promptFor("bob")).toBeDefined();

    await confirm("bob");
    expect([prop("alice", "mana"), prop("bob", "mana")]).toEqual([5, 3]);
    expect([prop("alice", "starts"), prop("alice", "ends")]).toEqual([2, 1]);

    await confirm("alice");
    await confirm("bob");
    expect([prop("alice", "starts"), prop("alice", "ends")]).toEqual([2, 2]);
    expect([prop("bob", "starts"), prop("bob", "ends")]).toEqual([2, 2]);
    expect(controller.isComplete).toBe(true);
  });

  it("exits a checkAfter: turn loop at once when the end hook satisfies its endCondition", async () => {
    const { controller, prop, confirm } = await start(
      '        endCondition: "actor.property.ends >= 1"\n        checkAfter: turn',
      ACT,
      ["alice", "bob"],
    );

    await confirm("alice");

    expect(prop("alice", "ends")).toBe(1);
    expect([prop("bob", "starts"), prop("bob", "acts")]).toEqual([0, 0]);
    expect(controller.isComplete).toBe(true);
  });

  it("runs both hooks once per seat in an actor: all setup turn", async () => {
    const { controller, prop, confirm } = await start("        count: 1", ACT, ["alice", "bob", "carol"]);

    for (const id of ["alice", "bob", "carol"]) {
      expect(controller.promptFor(id)).toBeDefined();
      await confirm(id);
    }

    for (const id of ["alice", "bob", "carol"]) {
      expect([prop(id, "starts"), prop(id, "ends"), prop(id, "acts")]).toEqual([1, 1, 1]);
    }
    expect(controller.isComplete).toBe(true);
  });

  it("runs the end hook when the player passes a passable choice", async () => {
    const { controller, prop, pass } = await start("        count: 1", PASSABLE, ["alice", "bob"]);

    await pass("alice");

    expect([prop("alice", "starts"), prop("alice", "ends"), prop("alice", "acts")]).toEqual([1, 1, 0]);
    expect(controller.promptFor("bob")).toBeDefined();
  });

  it("runs the end hook once per turn under repeat until-pass", async () => {
    const { controller, prop, choose, confirm, pass } = await start(
      "        count: 1",
      UNTIL_PASS,
      ["alice", "bob"],
    );

    for (let i = 0; i < 2; i++) {
      await choose("alice");
      await confirm("alice");
    }
    expect([prop("alice", "starts"), prop("alice", "ends")]).toEqual([1, 0]);

    await pass("alice");
    expect([prop("alice", "starts"), prop("alice", "ends"), prop("alice", "acts")]).toEqual([1, 1, 2]);
    expect(controller.promptFor("bob")).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// "Loop until every player has passed" with a state flag (docs/duelyst-gaps-plan.md 1f).
// Loop endCondition until-pass is unsupported; this is the documented pattern.
// ---------------------------------------------------------------------------

describe("Compiler e2e — loop until every player has passed (state flag)", () => {
  const SPEC = `
metadata:
  name: Pass Flag
  playerCount: { min: 3, max: 3 }
state:
  player:
    properties:
      - id: passed
        type: { kind: boolean }
        default: false
        description: True once the player has passed since anyone last acted.
      - id: acts
        type: { kind: number, min: 0, max: 20 }
        default: 0
        description: Acts taken.
actions:
  actions:
    - id: act
      label: Act
      description: Act; every player may act again before the round ends.
      steps:
        - effect: set-state
          path: player.property.acts
          value: { delta: 1 }
          target: actor
        - effect: set-state
          path: player.property.passed
          value: false
          target: all
    - id: pass
      label: Pass
      description: Pass.
      steps:
        - effect: set-state
          path: player.property.passed
          value: true
          target: actor
flow:
  root:
    kind: game
    label: Pass Flag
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
`;

  async function start() {
    const result = validate(load(SPEC));
    if (!result.valid) throw new Error(JSON.stringify(result.errors, null, 2));
    const controller = new GameController(assembleModule(result.spec, "pass-flag"));
    await controller.init("pass-flag-e2e", ["alice", "bob", "carol"]);
    const passed = (playerId: string) => controller.getState().players[playerId].properties.passed;
    const acts = (playerId: string) => Number(controller.getState().players[playerId].properties.acts);
    const choose = (playerId: string, actionId: "act" | "pass") =>
      controller.processAction({ playerId, value: { kind: "act", actionId } });
    return { controller, passed, acts, choose };
  }

  it("ends the loop right after the last player in a row passes", async () => {
    const { controller, passed, choose } = await start();

    await choose("alice", "act");
    await choose("bob", "pass");
    await choose("carol", "pass");
    expect(controller.isComplete).toBe(false);
    expect(controller.promptFor("alice")).toBeDefined();

    await choose("alice", "pass");
    expect(["alice", "bob", "carol"].map(passed)).toEqual([true, true, true]);
    expect(controller.isComplete).toBe(true);
  });

  it("an action resets every player's flag, so passed players play again", async () => {
    const { controller, passed, acts, choose } = await start();

    await choose("alice", "pass");
    await choose("bob", "pass");
    expect(["alice", "bob", "carol"].map(passed)).toEqual([true, true, false]);

    await choose("carol", "act");
    expect(["alice", "bob", "carol"].map(passed)).toEqual([false, false, false]);
    expect(controller.isComplete).toBe(false);
    expect(controller.promptFor("alice")).toBeDefined();

    await choose("alice", "act");
    await choose("bob", "pass");
    await choose("carol", "pass");
    expect(controller.isComplete).toBe(false);

    await choose("alice", "pass");
    expect(controller.isComplete).toBe(true);
    expect(["alice", "bob", "carol"].map(acts)).toEqual([1, 0, 1]);
  });
});
