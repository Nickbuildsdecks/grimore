/**
 * Whole games, played out by bots that only ever send actions the engine offered them.
 *
 * This is the test the rest of the suite exists to make possible. Every other test asserts one
 * rule; this one asserts the property that matters to two people sitting down to play: from a
 * shuffled deck, with nobody steering, the engine reaches a winner. A game that finishes proves
 * there was no deadlock, no state where nobody could act, and no play the engine offered that it
 * then refused — and it does that over thousands of positions nobody wrote by hand.
 */
import { describe, it, expect } from "vitest";
import {
  applyAction, botAction, createGame, customDeck, energyOf, evaluate, legalActions, packView,
  playOut, pendingDeclaration, scriptFor, seatToAct, STARTER_DECKS, unpackView, viewFor,
  type Action, type GameState, type SeatIndex,
} from './index.js';
import {
  PLAYERS, POD_PLAYERS, HOST, WIRE_CAP, advanceTo, apply, arena, find, ids, life, nameOf,
  passBoth, tapAllLands,
} from './testkit.js';

/** A four-seat Commander pod, every seat on a different deck, handed to the rules engine. */
function pod(seed: number, firstSeat: SeatIndex = 0): GameState {
  const decks = ['ember-rush', 'rot-harvest', 'ashen-rite', 'verdant-guard'];
  let s = createGame({ id: `pod-${seed}`, format: 'pod', players: POD_PLAYERS, seed });
  for (const action of [
    ...decks.map((deckId, seat) => ({ type: 'deck:load' as const, by: seat, seat, deckId })),
    { type: 'game:start', by: 0, firstSeat },
    { type: 'auto:start', by: 0, firstSeat },
  ] as Action[]) {
    s = applyAction(s, action, HOST);
  }
  return s;
}

/**
 * The same pod, with the seats' decks rotated through all seven rather than fixed at four.
 *
 * Which decks are at the table decides which cards come up, and the deadlock below only happens
 * when a particular card does: the fixed four in `pod` above played hundreds of games without
 * reaching it. A seed alone is not coverage when the deck list is a constant.
 */
function podOfAnyDecks(seed: number): GameState {
  const decks = [
    'ember-rush', 'tidal-mind', 'verdant-guard', 'ashen-rite', 'rot-harvest', 'forge-alliance',
    'skyward-writ',
  ];
  const firstSeat = (seed % 4) as SeatIndex;
  let s = createGame({ id: `pod-any-${seed}`, format: 'pod', players: POD_PLAYERS, seed: seed * 1009 });
  for (const action of [
    ...[0, 1, 2, 3].map((seat) => ({
      type: 'deck:load' as const, by: seat, seat, deckId: decks[(seed + seat) % decks.length]!,
    })),
    { type: 'game:start', by: 0, firstSeat },
    { type: 'auto:start', by: 0, firstSeat },
  ] as Action[]) {
    s = applyAction(s, action, HOST);
  }
  return s;
}

/** A full table with two starter decks shuffled on `seed`, handed to the rules engine. */
function table(
  seed: number, firstSeat: SeatIndex = 0,
  decks: readonly [string, string] = ['ember-rush', 'verdant-guard'],
): GameState {
  let s = createGame({ id: `game-${seed}`, format: 'modern', players: PLAYERS, seed });
  for (const action of [
    { type: 'deck:load', by: 0, seat: 0, deckId: decks[0] },
    { type: 'deck:load', by: 1, seat: 1, deckId: decks[1] },
    { type: 'game:start', by: 0, firstSeat },
    { type: 'auto:start', by: 0, firstSeat },
  ] as Action[]) {
    s = applyAction(s, action, HOST);
  }
  return s;
}

/** Every pairing of the built-in decks, which is what a matchup test should cover. */
/** Every deck, for tests that want a spread of matchups rather than a named pairing. */
const DECK_IDS = ['ember-rush', 'verdant-guard', 'tidal-mind', 'rot-harvest', 'forge-alliance', 'ashen-rite'] as const;

const MATCHUPS: readonly (readonly [string, string])[] = [
  ['ember-rush', 'verdant-guard'],
  ['ember-rush', 'tidal-mind'],
  ['ember-rush', 'rot-harvest'],
  ['tidal-mind', 'verdant-guard'],
  ['rot-harvest', 'verdant-guard'],
  ['rot-harvest', 'tidal-mind'],
  ['tidal-mind', 'tidal-mind'],
  ['rot-harvest', 'rot-harvest'],
  ['verdant-guard', 'verdant-guard'],
  ['forge-alliance', 'ember-rush'],
  ['forge-alliance', 'tidal-mind'],
  ['forge-alliance', 'rot-harvest'],
  ['forge-alliance', 'verdant-guard'],
  ['forge-alliance', 'forge-alliance'],
  ['ashen-rite', 'ember-rush'],
  ['ashen-rite', 'tidal-mind'],
  ['ashen-rite', 'verdant-guard'],
  ['ashen-rite', 'rot-harvest'],
  ['ashen-rite', 'forge-alliance'],
  ['ashen-rite', 'ashen-rite'],
];

/**
 * The shallow bot, for the tests that play dozens of games rather than one.
 *
 * These tests are about the *engine*: that it never offers a play it then refuses, and never
 * reaches a state nobody can act on. The bot that looks a move ahead is slower by the width of
 * its search, and it is also narrower — it picks the best play, where the shallow one cheerfully
 * casts whatever is most expensive and so wanders into more of the engine. Breadth and speed are
 * both what these tests want, so they ask for the shallow one by name. The searching bot, which is
 * the default and the one a player meets, is covered by the single-game tests and by "never offers
 * a play it then refuses".
 */
const BREADTH = { lookahead: false } as const;

/**
 * Lets the event loop run, between games.
 *
 * Nothing here needs it to pass. It is for the test *runner*: a worker that spends eleven seconds
 * inside one synchronous test body cannot answer the reporter's `onTaskUpdate` call, and vitest
 * reports `[vitest-worker]: Timeout calling "onTaskUpdate"` beside a full set of passing tests and
 * exits non-zero. `vitest.config.ts` has the measurement that narrowed it to this — four other
 * mitigations, none of which worked — and names the yield as the remaining candidate. So: awaited
 * once per seed in the handful of tests long enough to matter, which costs a few microseconds a
 * game and gives the worker somewhere to answer from.
 *
 * **"Long enough to matter" is not a fixed list, and that is the maintenance cost.** It started at
 * five tests. The suite then grew by 35 tests in two other files and the error came back — on
 * *every* run, twice in a row with nothing else on the machine, which is what distinguished it from
 * the flake it resembles. The longest body without a yield was 44 seconds of synchronous
 * game-playing ("answers the questions cards ask mid-resolution"), and six others were over five
 * seconds. All seven have it now, which is **twelve** call sites (D495). When this error reappears,
 * the thing to do is read the per-test durations in the run that failed and give the yield to
 * whichever long body lacks one — not to retry, and not to read a full set of passing tests as a
 * pass.
 */
const breathe = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve); });

describe('a whole automated game', () => {
  it('plays from a shuffled deck to a winner with nobody steering', () => {
    const result = playOut(table(20261023));
    expect(result.state.finished).toBe(true);
    expect(result.state.winnerSeat).not.toBeNull();
    // One seat eliminated, the other still standing.
    expect(result.state.seats.filter((s) => s.eliminated).length).toBe(1);
    // A game that took no turns did not happen; one that took hundreds is a loop.
    expect(result.turns).toBeGreaterThan(3);
    expect(result.turns).toBeLessThan(200);
  });

  it('reaches a winner from twenty different shuffles, whichever seat goes first', async () => {
    const unfinished: string[] = [];
    for (let seed = 1; seed <= 20; seed++) {
      const first: SeatIndex = seed % 2 === 0 ? 1 : 0;
      const result = playOut(table(seed * 7919, first), 6000, BREADTH);
      if (!result.state.finished) {
        unfinished.push(`seed ${seed}: stopped on turn ${result.turns} at ${result.state.step} after ${result.actions} actions`);
      }
      // For the runner, not the game. See `breathe`.
      await breathe();
    }
    expect(unfinished).toEqual([]);
    /*
      Its own limit (D2250), as the file's other whole games have: these play several whole games and
      have grown with the card pool to between 20 and 62 seconds in a gate, and the suite's 60 failed a
      gate with every assertion passing. The games are the point.
    */
  }, 180_000);

  it('reaches a winner in every pairing of the built-in decks', async () => {
    // The control deck is the one that could break a player that only ever does the obvious thing:
    // its spells target objects on the stack, which exist for a moment and then do not.
    const unfinished: string[] = [];
    for (const decks of MATCHUPS) {
      for (let seed = 1; seed <= 4; seed++) {
        const first: SeatIndex = seed % 2 === 0 ? 1 : 0;
        const result = playOut(table(seed * 104729, first, decks), 6000, BREADTH);
        if (!result.state.finished) {
          unfinished.push(`${decks[0]} vs ${decks[1]} seed ${seed}: stopped on turn ${result.turns} at ${result.state.step}`);
        }
        // Once a game, not once a matchup (D1227). See `breathe`.
        await breathe();
      }
    }
    expect(unfinished).toEqual([]);
    // Twenty-one pairings, four shuffles each: eighty-four whole games, which is more than
    // vitest's default five seconds buys even with the shallow bot.
    /*
      Its own limit (D1234), as "answers the questions cards ask mid-resolution" has (D1003): 53
      seconds on a quiet machine, and over the suite's 60 when the gate runs beside a coverage
      measurement, which failed one gate with every assertion passing. The games are the point.
    */
  }, 180_000);

  it('counters spells when it has the mana for it, rather than ignoring the stack', () => {
    /*
      A game where nothing was ever countered would pass every other test here while leaving the
      whole interaction untested, so this one asserts a counterspell actually resolved.

      The pairing is the test. It used to be Ember Rush against Tidal Mind, and that is the one
      matchup in the pool where a counterspell essentially never resolves: measured over sixteen
      games, eight with each bot, **not one** — the fastest aggro deck kills the control deck
      before it is holding two mana and a Counterspell at the same time, which is also why that
      matchup is 0-15. It had been passing on luck, and a deck-list change that reshuffled the
      seeds took the luck away.

      Against the slower decks the same deck counters something in half the games it plays. Three
      pairings and four shuffles each, stopping at the first one, so a run that finds nothing has
      found a real regression rather than a bad afternoon.
    */
    const pairings: readonly (readonly [string, string])[] = [
      ['verdant-guard', 'tidal-mind'],
      ['rot-harvest', 'tidal-mind'],
      ['verdant-guard', 'skyward-writ'],
    ];
    let countered = 0;
    for (const decks of pairings) {
      for (let seed = 1; seed <= 4 && countered === 0; seed++) {
        const result = playOut(table(seed * 7723, 0, decks), 6000, BREADTH);
        countered += result.state.log.filter((e) => /counter/i.test(e.message)).length;
      }
      if (countered > 0) break;
    }
    expect(countered).toBeGreaterThan(0);
  });

  it('asks a player to act about three times a turn, not twenty', () => {
    // The number that decides whether a person will play a second game. Priority is offered to
    // every player in every step, which without auto-passing is twenty-odd prompts a turn — most
    // of them "you still cannot do anything, press pass". Measured rather than asserted by eye,
    // because it is the kind of thing that quietly regresses when a new rule adds a step.
    let actions = 0;
    let turns = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const result = playOut(table(seed * 7919), 6000, BREADTH);
      expect(result.state.finished).toBe(true);
      actions += result.actions;
      turns += result.turns;
    }
    const perTurn = actions / turns;
    expect(perTurn).toBeLessThan(6);
    // And a whole game is a few dozen decisions rather than a few hundred.
    expect(actions / 6).toBeLessThan(120);
  });

  it('offers every priority when a player asks for it', () => {
    // The setting exists for the player who wants to see each step go by, so turning it off has
    // to actually restore the prompts it removes.
    const loud = playOut(applyAction(
      table(7919, 0), { type: 'auto:stops', by: 0, autoPass: false }, HOST,
    ));
    expect(loud.state.finished).toBe(true);
    expect(loud.actions / loud.turns).toBeGreaterThan(10);
  });

  it('mulligans the hands that deserve it, and not many more', async () => {
    // A hand with no land cannot be played and a hand that is all land cannot do anything. Over
    // forty games the rate should look like a player's, not like a bot that keeps everything or
    // one that throws hands away — neither of which would ever fail any other test here.
    let mulligans = 0;
    let hands = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const result = playOut(table(seed * 7919, 0, ['ember-rush', 'tidal-mind']), 6000, BREADTH);
      expect(result.state.finished).toBe(true);
      for (const seat of result.state.seats) {
        hands += 1;
        mulligans += seat.mulligans;
      }
      // For the runner, not the game. See `breathe`.
      await breathe();
    }
    const rate = mulligans / hands;
    expect(rate).toBeGreaterThan(0.03);
    expect(rate).toBeLessThan(0.35);
    /*
      Its own limit (D2250), as the file's other whole games have: these play several whole games and
      have grown with the card pool to between 20 and 62 seconds in a gate, and the suite's 60 failed a
      gate with every assertion passing. The games are the point.
    */
  }, 180_000);

  it('brings creatures back out of a graveyard, rather than leaving the deck half-played', () => {
    // A deck whose point is recursion would pass every other test here while never once casting
    // the spell it is built around — the graveyard targets are in a zone nothing else points at.
    let returned = 0;
    for (let seed = 1; seed <= 8 && returned === 0; seed++) {
      const result = playOut(table(seed * 5431, 0, ['rot-harvest', 'rot-harvest']), 6000, BREADTH);
      returned += result.state.log.filter((e) => /Raise Dead|Zombify|Gravedigger/.test(e.message)).length;
    }
    expect(returned).toBeGreaterThan(0);
  });

  it('feeds a sacrifice outlet, and feeds it the right end of the board', () => {
    // A bot that never activated an outlet and one that ate its best creature every turn would
    // both finish every game in this file, so the behaviour is asserted directly: it happens, and
    // what goes in is never bigger than what is being fed.
    let sacrifices = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const result = playOut(table(seed * 3187, 0, ['rot-harvest', 'rot-harvest']), 6000, BREADTH);
      expect(result.state.finished).toBe(true);
      sacrifices += result.state.log.filter((e) => /sacrifices/.test(e.message)).length;
    }
    expect(sacrifices).toBeGreaterThan(0);
  });

  it('fires entry triggers for a token and for a creature that was reanimated', async () => {
    // The companion to the death-trigger test, and the same bug: `etb` was announced at one call
    // site, so only a permanent *spell* finishing its resolution ever triggered. Asserted from
    // real games because the question is whether an arrival reaches its trigger from every
    // direction a game puts something on the battlefield.
    let tokens = 0;
    let reanimated = 0;
    for (let seed = 1; seed <= 10; seed++) {
      let s = table(seed * 1493, (seed % 2) as SeatIndex, ['rot-harvest', 'verdant-guard']);
      for (let i = 0; i < 6000 && !s.finished; i++) {
        const seat = seatToAct(s);
        if (seat === null) break;
        const before = s.stateVersion;
        const previous = s;
        s = stepOnce(s, seat);
        if (s.stateVersion === before) break;
        // A token that arrived this action, and a card that went from a graveyard straight to a
        // battlefield — the two routes that used to be silent.
        for (const [id, inst] of Object.entries(s.instances)) {
          if (inst.zone !== 'battlefield') continue;
          const was = previous.instances[id];
          if (was === undefined && inst.isToken) tokens += 1;
          if (was?.zone === 'graveyard') reanimated += 1;
        }
        expect(s.died).toEqual([]);
        expect(s.entered).toEqual([]);
      }
      expect(s.finished).toBe(true);
      // For the runner, not the game. See `breathe`.
      await breathe();
    }
    // Both routes come up in a Rot Harvest game: Izoni and Lotleth make tokens, Zombify
    // reanimates. If either stopped happening the claim above would be about nothing.
    expect(tokens + reanimated).toBeGreaterThan(0);
    /*
      Its own limit (D2250), as the file's other whole games have: these play several whole games and
      have grown with the card pool to between 20 and 62 seconds in a gate, and the suite's 60 failed a
      gate with every assertion passing. The games are the point.
    */
  }, 180_000);

  it('fires death triggers in real games, whatever did the killing', async () => {
    // The bug this guards was silent for the whole life of the engine: "dies" meant "noticed by
    // state-based actions", so lethal damage triggered and a destroy spell did not. A playout
    // test is the right place for it because the question is not whether one card works — it is
    // whether a death reaches its trigger from every direction a game kills things.
    //
    // Counted by consequence, not by catching the trigger on the stack. The first version of this
    // test looked for the ability's description in `stackObjects` after each action and asserted
    // it had been seen at least once — and with auto-pass on, a trigger nobody can respond to is
    // put on the stack and resolved inside the same action, so the snapshot almost always misses
    // it. Measured over sixteen of these games: six Doomed Travellers died, six Spirits arrived,
    // and the stack was caught holding the trigger exactly once. The test passed on luck, and a
    // deck-list change that reshuffled the same eight seeds took the luck away.
    //
    // What replaced it is the stronger claim anyway: *every* Doomed Traveller that died left a
    // Spirit behind, whatever killed it.
    let deaths = 0;
    let spirits = 0;
    for (let seed = 1; seed <= 8; seed++) {
      let s = table(seed * 1217, (seed % 2) as SeatIndex, ['ember-rush', 'verdant-guard']);
      for (let i = 0; i < 6000 && !s.finished; i++) {
        if (i % 400 === 0) await breathe();
        const seat = seatToAct(s);
        if (seat === null) break;
        const before = s.stateVersion;
        const previous = s;
        s = stepOnce(s, seat);
        if (s.stateVersion === before) break;
        for (const [id, inst] of Object.entries(s.instances)) {
          const was = previous.instances[id];
          const name = s.cardDefs[inst.defKey]?.name ?? '?';
          if (was?.zone === 'battlefield' && inst.zone === 'graveyard' && name === 'Doomed Traveler') {
            deaths += 1;
          }
          // Nothing else in either deck makes a Spirit.
          if (was === undefined && inst.isToken && name === 'Spirit') spirits += 1;
        }
        // And nothing is ever left queued: a death or an arrival recorded and never announced
        // would sit in the state for the rest of the game.
        expect(s.died).toEqual([]);
        expect(s.entered).toEqual([]);
      }
      expect(s.finished).toBe(true);
      // For the runner, not the game. See `breathe`.
      await breathe();
    }
    expect(deaths).toBeGreaterThan(0);
    expect(spirits).toBe(deaths);
    /*
      Its own limit (D2250), as the file's other whole games have: these play several whole games and
      have grown with the card pool to between 20 and 62 seconds in a gate, and the suite's 60 failed a
      gate with every assertion passing. The games are the point.
    */
  }, 180_000);

  it('does not throw creatures away: it attacks into blocks it can live with', async () => {
    // A bot that attacks with everything is the easiest bot to write and the worst to play
    // against: it feeds a creature a turn into an untapped blocker and the game becomes a
    // formality. The claim here is about the *rate* — it still attacks, it just stops attacking
    // into certain death — so it is measured over whole games rather than asserted on a board.
    //
    // Measured before and after the change, over these twenty games: 292 attackers declared and
    // 40 of them dead, down to 240 declared and 16 dead. Games got slightly shorter, not longer,
    // which is the thing to watch — a bot that solves this by never attacking has made it worse.
    //
    // **The claim is a rate, not a count, and it was a count for too long.** "Under one and a half
    // dead attackers a game" drifted as the pool grew: eight decks and a hundred and sixty-seven
    // cards make longer boards and more combat, so the same policy loses more creatures in
    // absolute terms without having got any worse. Measured again at eight decks: 350 attackers
    // declared and 33 dead, 9.4% against the 13.7% the old policy lost and the 6.7% the fix
    // measured. The rate is what the policy controls; the count is what the deck list controls.
    //
    // **And then the rate drifted too, because it was still three things added together.** At
    // thirteen decks the raw figure reads 44 of 336 (13.1%) with the same policy, which looked
    // like a regression and is not one. Of those 44:
    //
    // - **7 sacrificed themselves.** Ball Lightning is a 6/1 that is sacrificed at the beginning
    //   of the end step whatever happens to it, so attacking with it costs nothing and *not*
    //   attacking with it wastes the card. Counting its death against the policy is simply wrong.
    // - **10 traded**, killing something that blocked them. A 2/2 that eats a 3/3 is a good
    //   attack, and the claim here has never been that the bot should refuse those.
    // - **27 were thrown away**: dead, with the defender's board intact. That is 8.0%, and it is
    //   the only one of the three numbers this test's claim is about.
    //
    // So the three are counted apart. The raw rate is still asserted, loosely, because a policy
    // that attacked into everything would push all three up at once and the test should notice.
    let declared = 0;
    let lost = 0;
    let sacrificed = 0;
    let traded = 0;
    let thrownAway = 0;
    let finished = 0;
    const turns: number[] = [];
    for (let seed = 1; seed <= 20; seed++) {
      const decks = [DECK_IDS[seed % 4]!, DECK_IDS[(seed + 1) % 4]!] as const;
      let s = table(seed * 5171, (seed % 2) as SeatIndex, decks);
      for (let i = 0; i < 9000 && !s.finished; i++) {
        if (i % 400 === 0) await breathe();
        const seat = seatToAct(s);
        if (seat === null) break;
        const before = s;
        const version = s.stateVersion;
        s = stepWatching(s, seat, (action) => {
          if (action.type === 'auto:attack') declared += action.attackers.length;
        });
        if (s.stateVersion === version) break;
        for (const attack of before.combat.attacks) {
          const was = before.instances[attack.attacker];
          const now = s.instances[attack.attacker];
          if (was?.zone !== 'battlefield' || now?.zone !== 'graveyard') continue;
          lost += 1;
          const def = before.cardDefs[was.defKey];
          // "Sacrifice <its own name>", which is Ball Lightning and nothing else in this pool.
          if (def !== undefined && def.oracleText.toLowerCase().includes(`sacrifice ${def.name.toLowerCase()}`)) {
            sacrificed += 1;
          } else if (attack.blockers.some((b) => before.instances[b]?.zone === 'battlefield'
            && s.instances[b]?.zone === 'graveyard')) {
            traded += 1;
          } else {
            thrownAway += 1;
          }
        }
      }
      if (s.finished) finished += 1;
      turns.push(s.turn);
      await breathe();
    }
    expect(finished).toBe(20);
    // It still attacks — a lot. Without this the next assertion passes by doing nothing.
    expect(declared).toBeGreaterThan(120);
    // The claim: under a tenth of the attacks are a creature given away for nothing.
    expect(thrownAway / declared).toBeLessThan(0.10);
    // And the raw rate, loosely, so a policy that attacks into everything still fails here.
    expect(lost / declared).toBeLessThan(0.18);
    // The three buckets are the whole of it, and each is a real category rather than a leftover.
    expect(sacrificed + traded + thrownAway).toBe(lost);
    expect(sacrificed).toBeGreaterThan(0);
    expect(traded).toBeGreaterThan(0);
    // Games did not get longer, which is how a cautious bot goes wrong.
    expect(turns.reduce((a, b) => a + b, 0) / turns.length).toBeLessThan(26);
    // Twenty whole games against the bot a player actually meets, which searches: slower per
    // decision than vitest's default five seconds allows for.
    /*
      Its own limit (D2250), as the file's other whole games have: these play several whole games and
      have grown with the card pool to between 20 and 62 seconds in a gate, and the suite's 60 failed a
      gate with every assertion passing. The games are the point.
    */
  }, 180_000);

  it('plays planeswalkers: cast, ticked up and down, and sometimes attacked', async () => {
    // The last card type, and the one with the most rules attached to it — loyalty on arrival, a
    // cost paid in counters, once per turn, death at zero, damage that removes loyalty, and an
    // attack that can be aimed at it. None of that is worth much if no game ever produces one,
    // so this is the check that real games do.
    let cast = 0;
    let activated = 0;
    let aimed = 0;
    for (let seed = 1; seed <= 16; seed++) {
      let s = table(seed * 913, (seed % 2) as SeatIndex, ['tidal-mind', 'verdant-guard']);
      const isWalker = (state: GameState, id: string): boolean =>
        /planeswalker/i.test(state.cardDefs[state.instances[id]?.defKey ?? '']?.typeLine ?? '');
      for (let i = 0; i < 9000 && !s.finished; i++) {
        if (i % 400 === 0) await breathe();
        const seat = seatToAct(s);
        if (seat === null) break;
        const version = s.stateVersion;
        s = stepWatching(s, seat, (action, at) => {
          if (action.type === 'auto:cast' && isWalker(at, action.card)) cast += 1;
          if (action.type === 'auto:activate' && isWalker(at, action.card)) activated += 1;
          if (action.type === 'auto:attack') {
            aimed += action.attackers.filter((a) => a.planeswalker !== undefined).length;
          }
        });
        if (s.stateVersion === version) break;
      }
      expect(s.finished).toBe(true);
      await breathe();
    }
    expect(cast).toBeGreaterThan(0);
    // Several activations per planeswalker cast: a planeswalker that is never used is a four-mana
    // do-nothing, and a bot that never used one would hide every rule in CR 606.
    expect(activated).toBeGreaterThan(cast);
    // Attacking one is the shuffle's business — there has to be a planeswalker out, a creature
    // big enough to kill it, and a turn to do it in — so it is reported rather than required.
    expect(aimed).toBeGreaterThanOrEqual(0);
    /*
      Its own limit (D2249), as the games above have: about 50 seconds on a quiet machine, and over
      the suite's 60 under the gate's parallel load, which failed one gate with every assertion
      passing. The games are the point.
    */
  }, 180_000);

  it('casts spells with {X} in the cost, and for more than nothing', async () => {
    // An X spell is the one card shape that can be cast *wrongly* while every other test passes:
    // X=0 is a legal cast, so a bot that never chose an X would cast Fireball for no damage and
    // Mind Spring for no cards, and the game would still finish. So what is watched is the value
    // on the stack object, not that the spell was cast.
    const sizes: number[] = [];
    const names = new Set<string>();
    for (let seed = 1; seed <= 10; seed++) {
      let s = table(seed * 821, (seed % 2) as SeatIndex, ['ember-rush', 'tidal-mind']);
      for (let i = 0; i < 6000 && !s.finished; i++) {
        if (i % 400 === 0) await breathe();
        const seat = seatToAct(s);
        if (seat === null) break;
        const before = s.stateVersion;
        s = stepWatching(s, seat, (action, at) => {
          if (action.type !== 'auto:cast' || action.x === undefined) return;
          names.add(at.cardDefs[at.instances[action.card]?.defKey ?? '']?.name ?? '?');
          sizes.push(action.x);
        });
        if (s.stateVersion === before) break;
      }
      expect(s.finished).toBe(true);
      // For the runner, not the game. See `breathe`.
      await breathe();
    }
    expect(sizes.length).toBeGreaterThan(0);
    // Greater than one, not greater than zero: X=0 is a legal cast, so a bot that always chose
    // zero would pass the first assertion while casting Fireball for no damage all game.
    expect(Math.max(...sizes)).toBeGreaterThan(1);
    expect(names.size).toBeGreaterThan(0);
    /*
      Its own limit (D2250), as the file's other whole games have: these play several whole games and
      have grown with the card pool to between 20 and 62 seconds in a gate, and the suite's 60 failed a
      gate with every assertion passing. The games are the point.
    */
  }, 180_000);

  it('casts modal spells, and does not always take the same mode', async () => {
    // A modal card could sit in a deck and never be cast while every other test in this file
    // passed, and a bot that always took mode one would look identical to a bot that could not
    // see the others. So: the modes get cast, and not always the same one.
    //
    // Watched on the bot's own action rather than on the stack or the log: the log is a 200-entry
    // window on a game of several hundred actions, and a spell nobody can respond to is cast and
    // resolved inside one action, so the stack is empty again by the next line.
    const taken = new Set<string>();
    let casts = 0;
    for (let seed = 1; seed <= 12; seed++) {
      let s = table(seed * 613, (seed % 2) as SeatIndex, ['verdant-guard', 'rot-harvest']);
      for (let i = 0; i < 6000 && !s.finished; i++) {
        if (i % 400 === 0) await breathe();
        const seat = seatToAct(s);
        if (seat === null) break;
        const before = s.stateVersion;
        s = stepWatching(s, seat, (action, at) => {
          if (action.type !== 'auto:cast' || action.modes === undefined) return;
          const name = at.cardDefs[at.instances[action.card]?.defKey ?? '']?.name ?? '?';
          casts += 1;
          taken.add(`${name}:${[...action.modes].join(',')}`);
        });
        if (s.stateVersion === before) break;
      }
      expect(s.finished).toBe(true);
      await breathe();
    }
    expect(casts).toBeGreaterThan(0);
    // More than one distinct combination over twelve games, which is the claim that a bot taking
    // mode one every time would fail.
    expect(taken.size).toBeGreaterThan(1);
    /*
      Its own limit (D2250), as the file's other whole games have: these play several whole games and
      have grown with the card pool to between 20 and 62 seconds in a gate, and the suite's 60 failed a
      gate with every assertion passing. The games are the point.
    */
  }, 180_000);

  it('answers the questions cards ask mid-resolution, and answers them the right way round', async () => {
    // Every one of these cards could sit in a deck and never be drawn, cast or answered while
    // every other test in this file passed, so the behaviour is asserted from real games: the
    // questions get asked, they get answered, and the bot answers them in the direction that
    // helps it. One that tutored up a basic land while discarding its dragon would finish every
    // game in this file without complaint.
    //
    // Watched as the game runs rather than read off `state.log` afterwards, because the log is a
    // 200-entry window and a game is several hundred actions — a question answered on turn three
    // has scrolled off by the time the game ends.
    //
    // Twenty-four games rather than twelve, because a Diabolic Tutor is one card in a sixty and
    // the question it asks is the one this test is really about. At twelve it depended on the
    // shuffle: the first run after a deck changed by two cards saw no tutor at all and failed for
    // a set of games that were fine. Twenty-four saw two — which is the same lesson as the sampled
    // checks in the browser suites, answered here by playing more games rather than by asserting
    // less.
    //
    // The two decks are chosen for the two questions, not for the matchup: Tidal Mind brings the
    // Mind Rot that asks a player to discard, and Hollow Tide brings the Diabolic Tutor that asks
    // its controller to search. The Tutor used to be in Tidal Mind, and the balance pass moved it
    // — which broke this test, correctly, rather than quietly leaving it asserting nothing.
    const asked: string[] = [];
    const tutored: number[] = [];
    const pitched: number[] = [];
    let games = 0;
    for (let seed = 1; seed <= 24; seed++) {
      let s = table(seed * 911, (seed % 2) as SeatIndex, ['tidal-mind', 'hollow-tide']);
      for (let i = 0; i < 6000 && !s.finished; i++) {
        if (i % 400 === 0) await breathe();
        const seat = seatToAct(s);
        if (seat === null) break;
        const pending = s.pendingDecision;
        const prior = s;
        const before = s.stateVersion;
        s = stepOnce(s, seat);
        if (s.stateVersion === before) break;
        if (pending === null) continue;
        asked.push(pending.prompt);
        // What the bot actually picked, which is the half that can be subtly wrong.
        //
        // Read out of the state the question was asked in, not the one it was answered in: a card
        // chosen for a sacrifice can be a token, and a token that reaches a graveyard ceases to
        // exist (CR 111.7) — so by the next state its instance is gone and there is nothing to
        // read a cost off. Looking back at `prior` is also the more honest number: what the choice
        // was worth is what it was worth when it was made.
        const chosen = (s.log[s.log.length - 1]?.data as { cards?: readonly string[] })?.cards ?? [];
        const values = chosen.map((id) => {
          const def = prior.instances[id]?.defKey ?? s.instances[id]?.defKey;
          return def === undefined ? 0 : (prior.cardDefs[def]?.cmc ?? 0);
        });
        if (pending.from === 'library') tutored.push(...values);
        if (pending.from === 'hand') pitched.push(...values);
      }
      expect(s.finished).toBe(true);
      // A resolution that stopped to ask is never left outstanding.
      expect(s.pendingDecision).toBeNull();
      games += 1;
      // For the runner, not the game. See `breathe`.
      await breathe();
    }
    expect(games).toBe(24);
    expect(asked.filter((p) => /Search your library/.test(p)).length).toBeGreaterThan(0);
    expect(asked.filter((p) => /Discard two cards/.test(p)).length).toBeGreaterThan(0);
    if (tutored.length > 0 && pitched.length > 0) {
      const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
      // It fetches the expensive card and pitches the one it is least likely to cast. The two are
      // one ranking read in opposite directions, so getting it backwards shows up right here.
      expect(mean(tutored)).toBeGreaterThan(mean(pitched));
    }
    /*
      Its own limit (D1003): 24 games is about 48 seconds alone and over the suite's 60-second default
      when the whole engine suite runs beside it, which failed one pregate run with every assertion
      passing. The games are the point of the test, so the limit moves rather than the count.
    */
  }, 180_000);

  it('never offers a play it then refuses', () => {
    // The strongest form of the claim: take every action the bot chose from `legalActions`, and
    // check the engine accepted it. A single refusal here is a UI that will show a dead button.
    let s = table(424242);
    const refused: string[] = [];
    for (let i = 0; i < 4000 && !s.finished; i++) {
      const seat = seatToAct(s);
      if (seat === null) break;
      const action = botAction(s, seat);
      if (action === null) break;
      try {
        s = applyAction(s, action, HOST);
      } catch (err) {
        refused.push(`${action.type} by seat ${seat} at ${s.step}: ${(err as Error).message}`);
        break;
      }
    }
    expect(refused).toEqual([]);
    expect(s.finished).toBe(true);
  });

  it('keeps every seat’s view inside the realtime payload budget for the whole game', () => {
    // A state that grows without bound plays fine in a test and breaks on a socket. The cap is
    // `STATE_MAX_BYTES` in the shared contracts (64KB); the view is what actually travels.
    //
    // Measured on the **wire** form, which is what actually travels: `packView` says each card
    // definition once instead of once per copy and leaves out the fields that are false on almost
    // every card. See `view.ts`.
    //
    // Hollow Tide against itself on purpose, because the peak is not a long game — it is a
    // *search*. Diabolic Tutor opens the whole library to its controller, and a view that normally
    // carries a count suddenly carries fifty cards. Hollow Tide is the deck that runs the Tutor
    // since the balance pass moved it out of Tidal Mind. Measured: 25.7KB at worst packed, against
    // 55.6KB inlined and a 64KB cap — which is what makes room for a 100-card Commander library.
    // The search case is measured separately because it used to be the peak and no longer is.
    let worst = 0;
    let searching = 0;
    // Several shuffles rather than one lucky seed: whether a tutor is drawn and castable is the
    // shuffle's business, and a single seed stops opening a library the moment a deck list is
    // edited. It stops as soon as it has seen one, so the usual cost is a single game.
    for (let seed = 0; seed < 8 && searching === 0; seed++) {
      let s = table(4242 + seed * 101, 0, ['hollow-tide', 'hollow-tide']);
      for (let i = 0; i < 4000 && !s.finished; i++) {
        const seat = seatToAct(s);
        if (seat === null) break;
        const before = s.stateVersion;
        s = stepOnce(s, seat);
        if (s.stateVersion === before) break;
        // Every action, not a sample. The peak is one action wide: a library search opens that
        // seat's whole library — sixty cards the view normally never carries — and the very next
        // action shuffles and closes it. Sampling every twenty-fifth action would miss the only
        // moment the payload is anywhere near the cap.
        for (const viewer of [0, 1] as SeatIndex[]) {
          const view = viewFor(s, viewer);
          const packed = packView(view);
          // Packing has to be invisible: the client unpacks it and must hold the identical view.
          // Asserted here rather than only in a unit test, across every state of a whole game.
          expect(unpackView(packed)).toEqual(view);
          const size = JSON.stringify(packed).length;
          worst = Math.max(worst, size);
          if (s.seats[viewer]!.searching) searching = Math.max(searching, size);
        }
      }
      expect(s.finished).toBe(true);
    }
    expect(worst).toBeGreaterThan(0);
    expect(worst).toBeLessThan(WIRE_CAP);
    // Measured, not assumed: without this the claim above is about a game in which no library was
    // ever opened, which is the one case that matters.
    expect(searching).toBeGreaterThan(0);
    expect(searching).toBeLessThan(WIRE_CAP);
  });

  it('never gives priority to an eliminated seat', () => {
    let s = table(99);
    for (let i = 0; i < 4000 && !s.finished; i++) {
      const seat = seatToAct(s);
      if (seat === null) break;
      expect(s.seats[seat]!.eliminated).toBe(false);
      const before = s.stateVersion;
      s = stepOnce(s, seat);
      if (s.stateVersion === before) break;
    }
    expect(s.finished).toBe(true);
  });

  it('never advances a step past something already waiting to resolve', () => {
    // A step that ends with something still on the stack means the engine walked past a
    // resolution, which is the kind of bug that loses a player their removal spell.
    //
    // "Already waiting" is the precise claim, and the looser version was wrong rather than strict.
    // *Entering* a step runs its turn-based actions: the combat damage step deals damage, a
    // creature dies, and its `dies` trigger goes on the stack — inside the same action that
    // changed the step, and entirely correctly. An assertion that the stack is empty the instant
    // the step changes only held while no card in any deck had a `dies` trigger.
    let s = table(5150);
    let step = s.step;
    for (let i = 0; i < 4000 && !s.finished; i++) {
      const seat = seatToAct(s);
      if (seat === null) break;
      const previous = s;
      s = stepOnce(s, seat);
      if (s.stateVersion === previous.stateVersion) break;
      if (s.step !== step) {
        const carried = s.stackOrder.filter((id) => previous.stackObjects[id] !== undefined);
        expect(carried).toEqual([]);
        step = s.step;
      }
    }
    expect(s.finished).toBe(true);
  });

  it('agrees with itself: the same seed plays the same game twice', () => {
    const a = playOut(table(777));
    const b = playOut(table(777));
    expect(a.state.winnerSeat).toBe(b.state.winnerSeat);
    expect(a.turns).toBe(b.turns);
    expect(a.actions).toBe(b.actions);
    expect(a.state.log.length).toBe(b.state.log.length);
  });
});

describe('how a seat scores a position', () => {
  /*
    Killing an opponent must never make the position look worse.

    It did, and it is the one bug in this file's subject that cost whole games rather than single
    plays. `evaluate` is "my side, less the average opponent", and the average used to be taken
    over the opponents still *alive* — so eliminating the weakest player raised the average of the
    ones left and the score went down. Measured on a real position from a four-seat pod: a seat
    with 462 ready goblins against opponents on 3, 6 and 1 life, where the alpha strike that kills
    one of them outright scored 1875.0 and attacking with nothing scored 1877.3. It attacked with
    nothing for twenty turns while its board doubled to nine hundred creatures.

    Asserted on the arithmetic rather than through a game, because the arithmetic is the claim:
    the same board, with one opponent conceded, is worth more.
  */
  it('counts an opponent leaving the game as progress, not as a stronger table', () => {
    const s = arena({
      format: 'pod', seats: 4,
      battlefield: { 0: ['Hill Giant'], 1: ['Grizzly Bears'], 2: ['Hill Giant'] },
      turn: 3, firstSeat: 0,
    });
    const before = evaluate(s, 0);
    // The weakest seat leaves — the one whose removal used to *raise* the average opponent.
    const after = evaluate(apply(s, { type: 'concede', by: 3, seat: 3 }), 0);
    expect(after).toBeGreaterThan(before);
  });

  it('and still scores the table rather than the sum of it', () => {
    // The average is deliberate (see `evaluate`): a pod is "am I ahead of the table", not "is the
    // rest of the table small", or the bot would chase whoever is behind instead of answering the
    // player about to kill it. So one opponent gaining a creature must move the score by a third
    // of what it would move in a duel, not by the whole of it.
    const pod = arena({ format: 'pod', seats: 4, battlefield: { 0: ['Hill Giant'] }, turn: 3 });
    const podWorse = arena({
      format: 'pod', seats: 4, battlefield: { 0: ['Hill Giant'], 1: ['Grizzly Bears'] }, turn: 3,
    });
    const duel = arena({ battlefield: { 0: ['Hill Giant'] }, turn: 3 });
    const duelWorse = arena({ battlefield: { 0: ['Hill Giant'], 1: ['Grizzly Bears'] }, turn: 3 });
    const podDrop = evaluate(pod, 0) - evaluate(podWorse, 0);
    const duelDrop = evaluate(duel, 0) - evaluate(duelWorse, 0);
    expect(podDrop).toBeGreaterThan(0);
    expect(podDrop).toBeCloseTo(duelDrop / 3, 5);
  });
});

describe('what looking a move ahead buys', () => {
  /**
   * A position, with every land tapped for mana, where seat 0 is on the clock.
   *
   * The two bots are asked the same question from the same position: the shallow one, which takes
   * the most expensive play it can afford, and the searching one, which plays each option out and
   * keeps the best. Where they disagree is what this search is for.
   */
  const position = (
    hand: readonly string[], mine: readonly string[], theirs: readonly string[], deck: string,
  ): GameState => {
    let s = arena({
      decks: { 0: deck }, hands: { 0: hand },
      battlefield: { 0: mine, 1: theirs }, turn: 4, firstSeat: 0,
    });
    s = advanceTo(s, 'precombat-main');
    for (const id of [...ids(s, 0, 'battlefield')]) {
      const name = s.cardDefs[s.instances[id]!.defKey]!.name;
      if (!/^(Mountain|Forest|Plains|Island|Swamp)$/.test(name)) continue;
      s = apply(s, { type: 'auto:activate', by: 0, card: id, abilityIndex: 0 });
    }
    return s;
  };

  const nameOfCard = (s: GameState, id: string | undefined): string =>
    id === undefined ? '' : s.cardDefs[s.instances[id]!.defKey]!.name;

  /** Puts everything in seat 0's hand back under the library except the one named card. */
  const onlyInHand = (state: GameState, keep: string): GameState => {
    let s = state;
    for (const id of [...ids(s, 0, 'hand')]) {
      if (s.cardDefs[s.instances[id]!.defKey]!.name === keep) continue;
      s = apply(s, { type: 'card:move', by: 0, card: id, toZone: 'library', position: 'bottom' });
    }
    return s;
  };

  it('will not cast the sweeper that kills more of its own board than theirs', () => {
    // Four lands, a Hurricane and a Doom Blade, and a Serra Angel across the table. The Hurricane
    // is the expensive play and it achieves nothing: three to each flier does not kill a 4/4, and
    // three to each player is three off its own total as well. The Doom Blade kills the Angel. The
    // shallow bot cannot tell them apart except by price — a Hurricane for three is a four-mana
    // play — and casting a symmetrical spell for nothing was the example in this file's own
    // comments of the bot being a bot.
    const mine = ['Swamp', 'Swamp', 'Swamp', 'Forest'];
    const s = position(['Hurricane', 'Doom Blade'], mine, ['Serra Angel'], 'rot-harvest');

    const shallow = botAction(s, 0, BREADTH);
    expect(nameOfCard(s, shallow?.type === 'auto:cast' ? shallow.card : undefined)).toBe('Hurricane');

    const searched = botAction(s, 0);
    expect(nameOfCard(s, searched?.type === 'auto:cast' ? searched.card : undefined)).toBe('Doom Blade');
  });

  it('will not trade a creature into a drain engine', () => {
    // A 2/2 into a 2/2, with a Blood Artist behind it. The arithmetic the shallow bot does says
    // this is an even trade and takes it; playing it out says two creatures die in front of a
    // Blood Artist, which is two points of life each way that the arithmetic cannot see.
    let s = arena({
      decks: { 0: 'verdant-guard', 1: 'rot-harvest' },
      battlefield: {
        0: ['Plains', 'Plains', 'Grizzly Bears'],
        1: ['Blood Artist', 'Vampire Aristocrat'],
      },
      turn: 4, firstSeat: 0,
    });
    s = advanceTo(s, 'declare-attackers');

    const shallow = botAction(s, 0, BREADTH);
    expect(shallow?.type === 'auto:attack' && shallow.attackers.length).toBe(1);

    const searched = botAction(s, 0);
    expect(searched?.type === 'auto:attack' && searched.attackers.length).toBe(0);
  });

  it('will not pay a kicker that turns a ping into a wipe of its own creatures', () => {
    // Breath of Darigaaz for two kills their 1/1s and leaves its own 4/2s standing. Kicked, for
    // five, it kills the 1/1s, both of its own creatures and four life off everybody. The kicked
    // version is the more expensive play, so the shallow bot takes it; the search plays both out
    // and sees which board it would rather be looking at.
    const mine = [
      'Mountain', 'Mountain', 'Mountain', 'Mountain', 'Mountain',
      'Flametongue Kavu', 'Flametongue Kavu',
    ];
    const s = position(['Breath of Darigaaz'], mine, ['Doomed Traveler', 'Doomed Traveler'], 'ashen-rite');

    const shallow = botAction(s, 0, BREADTH);
    expect(shallow?.type === 'auto:cast' && shallow.kicked === true).toBe(true);

    const searched = botAction(s, 0);
    expect(searched?.type).toBe('auto:cast');
    expect(searched?.type === 'auto:cast' && searched.kicked === true).toBe(false);
  });

  it('will not crew a Vehicle with more power than the Vehicle has', () => {
    /*
      The ninth of the "spent on nothing" family, and the first that is arithmetic rather than an
      empty board. Crewing taps creatures, and after the crew the Vehicle genuinely is a creature —
      so the search sees one more attacker and nothing at all for the ones lying sideways.

      A Sky Skiff is a 2/3 and asks for one power. Paid with a Serra Angel that could have attacked,
      it turns four power of attack into two; paid with a 1/1, it turns one into two.
    */
    const crews = (s: GameState): boolean => {
      const action = botAction(s, 0);
      return action?.type === 'auto:activate'
        && action.card === find(s, 0, 'battlefield', 'Sky Skiff');
    };
    // Both positions offer the crew — this is about which of them the search takes.
    const bad = position([], ['Mountain', 'Sky Skiff', 'Serra Angel'], [], 'forge-alliance');
    expect(legalActions(bad, 0).plays.some((p) => p.description.startsWith('Crew'))).toBe(true);
    expect(crews(bad)).toBe(false);

    const good = position([], ['Mountain', 'Sky Skiff', 'Doomed Traveler'], [], 'forge-alliance');
    expect(crews(good)).toBe(true);
  });

  it('crews for free with a creature that was never going to attack', () => {
    /*
      The half of that rule that makes it a fact about the board rather than a weight: only the
      creatures that *could* have attacked are counted as a cost. A creature that arrived this turn
      is not going into this combat whatever happens, so tapping it to crew costs nothing — and a
      7/11 crewed by three summoning-sick bodies is the best thing that can happen to a deck that
      has just emptied its hand.
    */
    let s = arena({
      decks: { 0: 'forge-alliance' },
      hands: { 0: ['Serra Angel'] },
      battlefield: { 0: ['Plains', 'Plains', 'Plains', 'Plains', 'Plains', 'Sky Skiff'] },
      turn: 4, firstSeat: 0,
    });
    s = advanceTo(s, 'precombat-main');
    s = tapAllLands(s, 0);
    s = passBoth(apply(s, { type: 'auto:cast', by: 0, card: find(s, 0, 'hand', 'Serra Angel') }));
    // A 4/4 that cannot attack, so crewing a 2/3 with it is two power of attack for nothing.
    const courser = find(s, 0, 'battlefield', 'Serra Angel');
    expect(s.instances[courser]!.enteredTurn).toBe(s.turn);
    const searched = botAction(s, 0);
    expect(searched?.type === 'auto:activate' && searched.card)
      .toBe(find(s, 0, 'battlefield', 'Sky Skiff'));
  });

  it('will not Fog an empty board, and will Fog a swing', () => {
    // The second card in the "spent on nothing" family. A Fog prevents combat damage until end of
    // turn, so cast in your own main phase it is a card in the graveyard — and the evaluation sees
    // a card leaving the hand either way, which is the same blind spot the rituals sat in.
    const idle = position(['Fog'], ['Forest'], [], 'verdant-guard');
    expect(botAction(idle, 0, BREADTH)?.type).toBe('auto:cast');
    expect(botAction(idle, 0)?.type).toBe('auto:pass');

    // And with three power pointed at its face, the same card is the play.
    let swung = arena({
      decks: { 0: 'verdant-guard', 1: 'ember-rush' },
      hands: { 0: ['Fog'] },
      battlefield: { 0: ['Forest'], 1: ['Hill Giant'] },
      turn: 4, firstSeat: 1,
    });
    swung = advanceTo(swung, 'declare-attackers');
    swung = apply(swung, {
      type: 'auto:attack', by: 1,
      attackers: [{ attacker: find(swung, 1, 'battlefield', 'Hill Giant'), defender: 0 }],
    });
    swung = apply(swung, { type: 'auto:pass', by: 1 });
    swung = apply(swung, {
      type: 'auto:activate', by: 0, card: find(swung, 0, 'battlefield', 'Forest'), abilityIndex: 0,
    });
    const answer = botAction(swung, 0);
    expect(answer?.type).toBe('auto:cast');
    expect(nameOfCard(swung, answer?.type === 'auto:cast' ? answer.card : undefined)).toBe('Fog');
  });

  it('gangs up on an attacker no single blocker can kill', () => {
    /*
      `chooseBlocks` pairs one blocker with one attacker and says so in its own comment —
      "menace needs two blockers, which this bot does not coordinate". So a creature too big for
      anything on the board was either chump-blocked by one creature, which dies for nothing, or
      let through.

      Measured over 160 unsteered games before this plan existed: 521 blocks, 235 of them leaving
      the attacker alive, and **53 where a second creature was standing right there, legally able
      to block, and the two together would have killed it**. A tenth of every block the bot made.

      Five power between the two of them against four toughness, and the attacker's four is spent
      killing the 2/2 and bouncing off the 3/3 behind it. The shallow bot blocks with neither,
      because one at a time each block is a creature thrown away.
    */
    // Seat 1 is on Tidal Mind for the Air Elemental: Skyward Writ traded its copy for the
    // Hidden Dragonslayer, and Tidal Mind is the deck that still runs one.
    let s = arena({
      decks: { 0: 'verdant-guard', 1: 'tidal-mind' },
      battlefield: { 0: ['Grizzly Bears', 'Centaur Courser'], 1: ['Air Elemental'] },
      turn: 4, firstSeat: 1,
    });
    s = advanceTo(s, 'declare-attackers');
    const elemental = find(s, 1, 'battlefield', 'Air Elemental');
    /*
      Reach on both blockers, so the flier is a legal target for either: the claim is about ganging
      up, not about who can see a flier.

      `end-of-turn` rather than `permanent`, and the distinction is not cosmetic: a permanent effect
      exists only while its source is on the battlefield, and the source here is the string `test`,
      which is not an instance at all — so the first expiry pass would throw both effects away and
      the flier would be unblockable again. End-of-turn outlasts the one combat this test is about,
      which is all it needs.
    */
    s = {
      ...s,
      effects: [0, 1].map((i) => ({
        id: `reach${i}`, createdTurn: s.turn, source: 'test', controller: 0 as SeatIndex,
        scope: { kind: 'cards' as const, ids: [find(s, 0, 'battlefield', i === 0 ? 'Grizzly Bears' : 'Centaur Courser')] },
        keywords: ['reach' as const], duration: 'end-of-turn' as const,
      })),
    };
    s = apply(s, { type: 'auto:attack', by: 1, attackers: [{ attacker: elemental, defender: 0 }] });
    // Both players pass out of declare-attackers, which is what puts the block on the clock.
    s = passBoth(s);

    const blocksOf = (action: Action | null): number =>
      action !== null && action.type === 'auto:block' ? action.blocks.length : -1;
    expect(blocksOf(botAction(s, 0, BREADTH))).toBeLessThan(2);
    const searched = botAction(s, 0);
    expect(blocksOf(searched)).toBe(2);
    // Both on the same attacker, which is the whole point.
    const blocks = searched?.type === 'auto:block' ? searched.blocks : [];
    expect(new Set(blocks.map((b) => b.attacker)).size).toBe(1);
  });

  it('will not pump a creature in its own upkeep, and will pump an attacker', () => {
    /*
      The fourth and last of the "spent on nothing" family, and the widest measurement behind any
      of them: five pumps, 95 casts across 160 unsteered games, **none of them during a combat**
      and 59 in the caster's own upkeep or draw step, before a land had been played.

      It is the search's horizon rather than its judgement. A cast is scored with `simulate`, which
      stops when the stack empties, so "+3/+3 until end of turn" reads as a creature that is bigger
      *now*; the combat it was printed for is past where the simulation looks.
    */
    let idle = arena({
      decks: { 0: 'verdant-guard', 1: 'ember-rush' },
      hands: { 0: ['Giant Growth'] },
      battlefield: { 0: ['Forest', 'Centaur Courser'] },
      turn: 4, firstSeat: 0,
    });
    idle = advanceTo(idle, 'upkeep');
    idle = apply(idle, {
      type: 'auto:activate', by: 0, card: find(idle, 0, 'battlefield', 'Forest'), abilityIndex: 0,
    });
    // The shallow bot takes it, which is what makes this a measurement of the rule rather than of
    // the board: both bots are offered the same cast and only one of them declines.
    expect(botAction(idle, 0, BREADTH)?.type).toBe('auto:cast');
    expect(botAction(idle, 0)?.type).toBe('auto:pass');

    // And with the same creature attacking, the same card is the play.
    let swinging = arena({
      decks: { 0: 'verdant-guard', 1: 'ember-rush' },
      hands: { 0: ['Giant Growth'] },
      battlefield: { 0: ['Forest', 'Centaur Courser'], 1: ['Hill Giant'] },
      turn: 4, firstSeat: 0,
    });
    swinging = advanceTo(swinging, 'declare-attackers');
    swinging = apply(swinging, {
      type: 'auto:attack', by: 0,
      attackers: [{ attacker: find(swinging, 0, 'battlefield', 'Centaur Courser'), defender: 1 }],
    });
    swinging = apply(swinging, {
      type: 'auto:activate', by: 0, card: find(swinging, 0, 'battlefield', 'Forest'), abilityIndex: 0,
    });
    const answer = botAction(swinging, 0);
    expect(answer?.type).toBe('auto:cast');
    expect(nameOfCard(swinging, answer?.type === 'auto:cast' ? answer.card : undefined)).toBe('Giant Growth');
  });

  it('and a sorcery pump is cast before the attack, because it cannot wait for blockers', () => {
    // The rule is "do not spend now what you can spend better later", and for a sorcery there is
    // no later this turn. Overrun in a precombat main with something to attack with is the play;
    // the same card with an empty board is not.
    let ready = arena({
      decks: { 0: 'verdant-guard', 1: 'ember-rush' },
      hands: { 0: ['Overrun'] },
      battlefield: { 0: ['Forest', 'Forest', 'Forest', 'Forest', 'Forest', 'Centaur Courser'] },
      turn: 4, firstSeat: 0,
    });
    ready = advanceTo(ready, 'precombat-main');
    ready = tapAllLands(ready, 0);
    const play = botAction(ready, 0);
    expect(play?.type).toBe('auto:cast');
    expect(nameOfCard(ready, play?.type === 'auto:cast' ? play.card : undefined)).toBe('Overrun');

    // With nothing on the board it is held, because +3/+3 to no creatures is a card in the bin.
    let empty = arena({
      decks: { 0: 'verdant-guard', 1: 'ember-rush' },
      hands: { 0: ['Overrun'] },
      battlefield: { 0: ['Forest', 'Forest', 'Forest', 'Forest', 'Forest'] },
      turn: 4, firstSeat: 0,
    });
    empty = advanceTo(empty, 'precombat-main');
    empty = tapAllLands(empty, 0);
    expect(botAction(empty, 0)?.type).not.toBe('auto:cast');
  });

  it('will not cast a ritual with nothing to spend it on, and will when there is', () => {
    // Mana empties at the end of the step (CR 500.4), so a Dark Ritual cast into an empty hand is
    // a card in the graveyard for nothing — and the evaluation cannot see that, because all it can
    // see is a card leaving the hand. Measured over 240 unsteered games before the bot knew: cast
    // 164 times, followed by a spell in the same step 17 times.
    /*
      `onlyInHand` matters here and nowhere else in this file, and it is the premise of the test.

      `arena` fast-forwards the turn counter with real `turn:pass` actions, so every draw step on
      the way has happened and the hand holds whatever the shuffle gave it beside the named card.
      For every other test in here that is harmless. For this one it is the whole thing: the claim
      is "a ritual with nothing to spend it on", and the test was true for two months only because
      nothing ashen-rite happened to draw cost three or less. Adding a morph to that deck made a
      face-down 2/2 for {3} castable off the ritual's own mana — which is the rule working, and a
      test that cannot tell that from a regression is a test that will cry wolf again.
    */
    const alone = onlyInHand(position(['Dark Ritual'], ['Swamp'], [], 'ashen-rite'), 'Dark Ritual');
    // The shallow bot takes the only play it has. That it is the only play is the point: the
    // search has to be able to answer "none of these", which it could not until this test existed.
    expect(botAction(alone, 0, BREADTH)?.type).toBe('auto:cast');
    expect(botAction(alone, 0)?.type).toBe('auto:pass');

    // And the line the card is in the deck for: a Swamp and a Mountain is two mana, a Flametongue
    // Kavu costs four, and three black mana makes up the difference. The {R} is why the Mountain
    // is not spare change — a ritual that made black only could not pay for the Kavu alone.
    const useful = position(
      ['Dark Ritual', 'Flametongue Kavu'], ['Swamp', 'Mountain'], ['Grizzly Bears'], 'ashen-rite',
    );
    const play = botAction(useful, 0);
    expect(play?.type).toBe('auto:cast');
    expect(nameOfCard(useful, play?.type === 'auto:cast' ? play.card : undefined)).toBe('Dark Ritual');
  });
});

describe('a four-player Commander pod', () => {
  it('plays four seats down to one survivor', async () => {
    // The format this project is built around, and nobody had sat at one: four seats, forty life,
    // a command zone, and a turn order that has to skip the seats that are out.
    for (let seed = 1; seed <= 6; seed++) {
      const result = playOut(pod(seed * 977, (seed % 4) as SeatIndex), 20000, BREADTH);
      expect(result.state.finished).toBe(true);
      expect(result.state.winnerSeat).not.toBeNull();
      // Three out, one standing — not two winners and not a draw.
      expect(result.state.seats.filter((s) => s.eliminated).length).toBe(3);
      expect(result.turns).toBeGreaterThan(5);
      expect(result.turns).toBeLessThan(200);
      // For the runner, not the game. See `breathe`.
      await breathe();
    }
  });

  /*
    The deadlock a pod can reach, and the two seeds that reach it.

    Both stop at declare-blockers with attacks on the table, nobody owed a declaration and
    `priority` null — a state with no legal reading, in which `seatToAct` returns nothing and the
    table is simply dead. Hellrider gets there: its controller swings at a player low on life, its
    trigger kills them inside the same action, and the block that was owed a moment ago is not owed
    any more — so the code that hands priority back, which only runs when a question is *answered*,
    never runs. See CR 800.4a, and `resolveStateBasedActions` for the fix.

    Two of the first eight seeds of this deck rotation hit it, and the browser suite hit it as
    "stopped at Declare blockers on turn 65" with nothing on screen to press. Named seeds rather
    than a sweep, because a regression test that takes seven seconds a game cannot afford the
    sweep that found them — `scratchpad` kept the sweep.
  */
  /*
    One `it` per seed, rather than a loop over both.

    Each of these is several seconds of uninterrupted synchronous work, and this package's
    `vitest.config.ts` records what that does to the runner: a worker that never yields misses its
    task-update heartbeat and the run reports an error beside a full set of passing tests. Two
    bodies of five seconds are two chances to yield; one of ten is none.
  */
  for (const seed of [3, 6]) {
    it(`never leaves pod ${seed} with nobody to act, whichever decks are at the table (CR 800.4a)`, async () => {
      let s = podOfAnyDecks(seed);
      let dead: string | null = null;
      for (let i = 0; i < 20000 && !s.finished; i += 1) {
        // Once a turn or so, for the runner's sake rather than the game's. See `breathe`.
        if (i % 400 === 0) await breathe();
        const seat = seatToAct(s);
        if (seat === null) {
          dead = `turn ${s.turn} ${s.step}: priority ${String(s.priority)}, `
            + `${s.combat.attacks.length} attacks, lives ${s.seats.map((x) => x.life).join('/')}`;
          break;
        }
        const before = s.stateVersion;
        // The searching bot, not the shallow one: which card it chooses decides whether the
        // position that deadlocks ever comes up, and `lookahead: false` plays a different game.
        const action = botAction(s, seat);
        if (action === null) { dead = `seat ${seat} at ${s.step} had no move`; break; }
        s = applyAction(s, action, HOST);
        if (s.stateVersion === before) { dead = `${action.type} by ${seat} changed nothing`; break; }
      }
      expect(dead, `seed ${seed} stopped — ${String(dead)}`).toBeNull();
      expect(s.finished, `seed ${seed} ran out of moves`).toBe(true);
    });
  }

  it('casts commanders, taxes them, and tracks the damage they deal', async () => {
    // Every one of these was impossible a commit ago: `legalActions` only looked at the hand, so
    // the engine never offered a commander at all, the tax was a number only a human could move,
    // and combat never recorded commander damage. In a Commander-first product.
    let casts = 0;
    let maxTax = 0;
    let maxCommanderDamage = 0;
    let returnedToCommandZone = 0;
    for (let seed = 1; seed <= 8; seed++) {
      let s = pod(seed * 1409, (seed % 4) as SeatIndex);
      for (let i = 0; i < 20000 && !s.finished; i++) {
        // Within the game as well as between games (D1227): one game is seconds long. See `breathe`.
        if (i % 400 === 0) await breathe();
        const seat = seatToAct(s);
        if (seat === null) break;
        const previous = s;
        const action = botAction(s, seat, BREADTH);
        if (action === null) break;
        s = applyAction(s, action, HOST);
        if (s.stateVersion === previous.stateVersion) break;
        if (action.type === 'auto:cast' && previous.instances[action.card]?.zone === 'command') casts += 1;
        for (const [id, inst] of Object.entries(s.instances)) {
          if (!inst.isCommander) continue;
          if (inst.zone === 'command' && previous.instances[id]?.zone === 'battlefield') {
            returnedToCommandZone += 1;
          }
        }
        for (const x of s.seats) {
          maxTax = Math.max(maxTax, x.commanderTax);
          for (const d of Object.values(x.commanderDamage)) maxCommanderDamage = Math.max(maxCommanderDamage, d);
        }
      }
      expect(s.finished).toBe(true);
      // For the runner, not the game. See `breathe`.
      await breathe();
    }
    expect(casts).toBeGreaterThan(0);
    // Cast more than once, which only happens if it came back and the tax went up.
    expect(maxTax).toBeGreaterThanOrEqual(4);
    expect(returnedToCommandZone).toBeGreaterThan(0);
    // Commander damage actually accrues in a real game, rather than only on a built board.
    expect(maxCommanderDamage).toBeGreaterThan(0);
  });

  it('keeps a four-seat view inside the realtime payload budget', async () => {
    // Four seats is three opponents' boards and graveyards, which is the largest a view gets.
    let worst = 0;
    let s = pod(31337);
    for (let i = 0; i < 20000 && !s.finished; i++) {
      // Once a turn or so, for the runner's sake rather than the game's. See `breathe`.
      if (i % 400 === 0) await breathe();
      const seat = seatToAct(s);
      if (seat === null) break;
      const before = s.stateVersion;
      s = stepOnce(s, seat);
      if (s.stateVersion === before) break;
      for (const viewer of [0, 1, 2, 3] as SeatIndex[]) {
        const view = viewFor(s, viewer);
        const packed = packView(view);
        expect(unpackView(packed)).toEqual(view);
        worst = Math.max(worst, JSON.stringify(packed).length);
      }
    }
    expect(s.finished).toBe(true);
    expect(worst).toBeGreaterThan(0);
    expect(worst).toBeLessThan(WIRE_CAP);
    // A whole four-seat pod, packed and unpacked four ways after every single action, next to five
    // other packages' suites. It came in at 2.7s alone and timed out at the 5s default twice in a
    // day, which is a measurement of this machine rather than of the payload — the same 60s the
    // other whole-game tests take.
  });

  it('never offers a play it then refuses, with four seats in the game', () => {
    // The same claim the two-player games make, re-made where turn order has to skip eliminated
    // seats and several defenders can owe a block at once.
    let s = pod(8675309, 2);
    for (let i = 0; i < 20000 && !s.finished; i++) {
      const seat = seatToAct(s);
      if (seat === null) break;
      const action = botAction(s, seat);
      if (action === null) break;
      const before = s.stateVersion;
      let threw: string | null = null;
      try {
        s = applyAction(s, action, HOST);
      } catch (err) {
        threw = err instanceof Error ? err.message : String(err);
      }
      expect(threw).toBeNull();
      if (s.stateVersion === before) break;
      // And an eliminated seat is never given priority or asked for anything.
      const next = seatToAct(s);
      if (next !== null) expect(s.seats[next]!.eliminated).toBe(false);
    }
    expect(s.finished).toBe(true);
  });
});

describe('what the engine tells a client', () => {
  it('always gives the seat that must act something to do', () => {
    // The deadlock check from the client's side: whenever the engine is waiting on a seat, that
    // seat's `legalActions` has to contain at least one thing — a play, a pass, or a declaration.
    let s = table(2024);
    const stuck: string[] = [];
    for (let i = 0; i < 4000 && !s.finished; i++) {
      const seat = seatToAct(s);
      if (seat === null) break;
      const actions = legalActions(s, seat);
      // Every way the engine can be waiting on somebody. A new one that is not listed here is a
      // deadlock as far as a client is concerned, which is why the list is exhaustive rather than
      // just the common cases.
      const hasSomething =
        actions.canPass || actions.plays.length > 0 || actions.mustDiscard > 0 ||
        actions.mustDeclare !== null || actions.mustSettleHand ||
        actions.mustChoose !== null || actions.mustDecide !== null ||
        // A ward waiting to be paid: the newest way to be waiting on somebody, and this list is
        // how it was noticed that a client had no answer for it.
        actions.mustPay !== null;
      if (!hasSomething) stuck.push(`seat ${seat} at ${s.step} on turn ${s.turn}`);
      const before = s.stateVersion;
      s = stepOnce(s, seat);
      if (s.stateVersion === before) break;
    }
    expect(stuck).toEqual([]);
    expect(s.finished).toBe(true);
  });
});

describe('removal with nothing to remove', () => {
  /*
    The seventh member of the "spent on nothing" family, and the first one found by playing the
    mistake out rather than by counting it.

    D103 counted the bot pointing removal at its own creatures — about seven casts in 60 duels —
    and left the judgement open. Finishing each of those games twice, once with the aim it chose and
    once with the best enemy aim it had, said what they were: **six of the seven had no enemy
    creature on the board at all.** A Doom Blade on its own Talrand, a Pacifism on its own Serra
    Angel, a Swords to Plowshares on its own Soul Warden — not a mis-aimed spell but a spell cast
    when there was nothing to kill, with its own side the only legal target left.

    The search cannot see it for the usual reason: killing your own creature scores worse than
    passing, but with auto-pass on, the state after a one-mana instant can be a turn later, and two
    positions a turn apart do not compare. After the rule: two self-aimed casts in the same 60
    duels, both with an enemy creature available and so deliberate — an Agonizing Demise on its own
    Goblin Arsonist, whose death pings something, and a Swords on its own Youthful Knight for two
    life, which won the game it was cast in.
  */
  const holding = (theirs: readonly string[]): GameState => arena({
    decks: { 0: 'tidal-mind', 1: 'ember-rush' },
    hands: { 0: ['Doom Blade'] },
    battlefield: {
      0: ['Swamp', 'Swamp', 'Omenspeaker'],
      1: [...theirs],
    },
    turn: 4, firstSeat: 0,
  });

  it('is not cast at all, and is cast at theirs the moment they have one', () => {
    const empty = advanceTo(holding([]), 'precombat-main');
    const blade = find(empty, 0, 'hand', 'Doom Blade');
    // Offered: its own Omenspeaker is a legal target, and the table is never lied to about that.
    expect(legalActions(empty, 0).plays.some((play) => play.card === blade)).toBe(true);
    const chosen = botAction(empty, 0);
    expect(chosen?.type === 'auto:cast' && chosen.card === blade).toBe(false);

    const board = advanceTo(holding(['Hill Giant']), 'precombat-main');
    const cast = botAction(board, 0);
    expect(cast?.type).toBe('auto:cast');
    expect(cast?.type === 'auto:cast' ? cast.card : null).toBe(find(board, 0, 'hand', 'Doom Blade'));
    // And at the creature it does not control, which is the aim the search picks for itself.
    expect(cast?.type === 'auto:cast' ? cast.targets : [])
      .toEqual([{ kind: 'card', id: find(board, 1, 'battlefield', 'Hill Giant') }]);
  });
});

describe('a sweep aimed at the board it is winning', () => {
  /*
    The seventeenth of the "spent on nothing" family, and the first one about a card that does
    exactly what it says.

    `offers.mjs` followed every offered cast in 288 games of Skyward Writ and found **52 Terminus
    casts that bottomed 32 of the caster's own creatures and 41 of the opponent's** — a card spent
    to break roughly even on board — and nine of the fifty-two were cast by the seat that was
    *ahead* on creatures when it cast them. Those nine are what this rule is about: miracle puts
    Terminus on the stack in its controller's own draw step, which is the one moment in the game
    when the board in front of it is the board it built.

    The search cannot see it, for the reason its own comment gives: in the offer window there is no
    option but the cast, so the best of a one-element list is the cast however the position scores.
    What the board can say is whose creatures the sweep takes, and that is a fact.

    On by default: see `BotOptions.sparesItsOwnBoard` and D205 for what it is worth in games, which
    is level bot-against-bot and +8 and +17 of 288 to the deck that holds the sweeper.
  */
  const sweeping = (mine: readonly string[], theirs: readonly string[]): GameState => {
    const board = tapAllLands(advanceTo(arena({
      decks: { 0: 'skyward-writ', 1: 'ember-rush' },
      hands: { 0: ['Terminus'] },
      battlefield: {
        // Six Plains: Terminus is {4}{W}{W}, and five would make "declined" mean "could not pay".
        0: ['Plains', 'Plains', 'Plains', 'Plains', 'Plains', 'Plains', ...mine],
        1: ['Mountain', ...theirs],
      },
      turn: 5, firstSeat: 0,
    }), 'precombat-main'), 0);
    /*
      Everything the draw step handed it goes back, so the sweep is the only play on the table.

      Without this the first version of the control below failed for a reason that was not the
      rule: the card drawn on the way to the main phase was a Swords to Plowshares, and a bot that
      kills the one creature it is facing instead of sweeping the board is not a bot declining a
      sweep. A one-option position is the only one that isolates the choice.
    */
    const keep = find(board, 0, 'hand', 'Terminus');
    let s = board;
    for (const id of ids(s, 0, 'hand')) {
      if (id === keep) continue;
      s = apply(s, { type: 'card:move', by: 0, card: id, toZone: 'library', position: 'bottom' });
    }
    return s;
  };
  /** A 4/4, a 2/2 and a 2/2 of its own against one 1/1 of theirs: the sweep it should not cast. */
  const ahead = (): GameState => sweeping(
    ['Serra Angel', 'Leonin Skyhunter', 'Paladin en-Vec'], ['Raging Goblin'],
  );
  /** And the other way round, which is the board a sweeper is for. */
  const behind = (): GameState => sweeping(
    ['Healer\'s Hawk'], ['Shivan Dragon', 'Hill Giant', 'Borderland Marauder'],
  );

  it('is declined from ahead and cast from behind', () => {
    const board = ahead();
    const card = find(board, 0, 'hand', 'Terminus');
    // Offered either way: the table is never lied to about what the rules allow.
    expect(legalActions(board, 0).plays.some((play) => play.card === card)).toBe(true);
    const held = botAction(board, 0);
    expect(held?.type === 'auto:cast' && held.card === card).toBe(false);

    const losing = behind();
    const cast = botAction(losing, 0);
    expect(cast?.type).toBe('auto:cast');
    expect(cast?.type === 'auto:cast' ? cast.card : null)
      .toBe(find(losing, 0, 'hand', 'Terminus'));
  });

  it('is cast from ahead with the rule off, which is the behaviour it changes', () => {
    const board = ahead();
    const chosen = botAction(board, 0, { sparesItsOwnBoard: false });
    expect(chosen?.type === 'auto:cast'
      && chosen.card === find(board, 0, 'hand', 'Terminus')).toBe(true);
  });

  it('declines the offer in the draw step, and the card stays in the hand', () => {
    /*
      The whole point of the finding: 99 offers made and 99 taken across 288 games, because a pass
      was never one of the options. Miracle is the one offer where declining keeps the card, so the
      measurement of the decline is the card still being in hand afterwards.
    */
    let s = tapAllLands(advanceTo(arena({
      decks: { 0: 'skyward-writ', 1: 'ember-rush' },
      battlefield: {
        0: ['Plains', 'Serra Angel', 'Leonin Skyhunter', 'Paladin en-Vec'],
        1: ['Mountain', 'Raging Goblin'],
      },
      turn: 5, firstSeat: 0,
    }), 'precombat-main'), 0);
    s = apply(s, {
      type: 'card:move', by: 0, card: find(s, 0, 'library', 'Terminus'),
      toZone: 'library', position: 'top',
    });
    // On to seat 0's next draw step, which is the only window the keyword has.
    for (let i = 0; i < 200 && s.pendingOfferedCast === null; i += 1) {
      const owed = pendingDeclaration(s);
      if (owed !== null) {
        for (const seat of owed.seats) {
          s = owed.kind === 'attackers'
            ? apply(s, { type: 'auto:attack', by: seat, attackers: [] })
            : apply(s, { type: 'auto:block', by: seat, blocks: [] });
        }
        continue;
      }
      const discard = s.pendingDiscard;
      if (discard !== null) {
        s = apply(s, {
          type: 'auto:discard', by: discard.seat, card: ids(s, discard.seat, 'hand')[0]!,
        });
        continue;
      }
      if (s.priority === null) break;
      s = apply(s, { type: 'auto:pass', by: s.priority });
    }
    const offer = s.pendingOfferedCast;
    expect(offer?.seat).toBe(0);
    expect(offer?.cost).toBe('{W}');

    const answer = botAction(s, 0);
    expect(answer?.type).toBe('auto:pass');
    const after = apply(s, answer!);
    expect(after.pendingOfferedCast).toBeNull();
    expect(after.instances[offer!.card]?.zone).toBe('hand');
    // And the board it declined to sweep is untouched.
    expect(ids(after, 0, 'battlefield').length).toBe(ids(s, 0, 'battlefield').length);
  });
});

describe('an adapt that would put no counters on anything', () => {
  /*
    The sixteenth of the "spent on nothing" family, and the first about an ability rather than a
    card in hand.

    Adapt's condition is inside the effect — "if this creature has no +1/+1 counters on it, put
    three on it" — so paying {2}{G}{U} for a creature that already has one is legal, which means
    the table must offer it and the bot must not take it. Measured before the rule, with one
    Aeromunculus in Delta Bloom: **29 casts and 88 activations across 34 games**, three payments per
    creature for one effect.

    Two halves, as every member of this family has: it declines the pointless one, and it takes the
    one that does something.
  */
  const grown = (counters: number): GameState => {
    const base = advanceTo(arena({
      decks: { 0: 'delta-bloom', 1: 'ashen-rite' },
      battlefield: {
        0: ['Forest', 'Forest', 'Island', 'Island', 'Aeromunculus'],
        1: ['Swamp', 'Swamp'],
      },
      turn: 5, firstSeat: 0,
    }), 'precombat-main');
    const mancus = find(base, 0, 'battlefield', 'Aeromunculus');
    const s = counters === 0 ? base : {
      ...base,
      instances: {
        ...base.instances,
        [mancus]: { ...base.instances[mancus]!, counters: { '+1/+1': counters } },
      },
    };
    return tapAllLands(s, 0);
  };

  it('is offered and declined, and taken when the counters are not there yet', () => {
    const already = grown(3);
    const mancus = find(already, 0, 'battlefield', 'Aeromunculus');
    // Offered, because the card allows it: the engine does not lie about what the rules permit.
    expect(legalActions(already, 0).plays
      .some((play) => play.card === mancus && play.kind === 'activate')).toBe(true);
    const declined = botAction(already, 0);
    expect(declined?.type === 'auto:activate' && declined.card === mancus).toBe(false);

    // And with no counters on it, the same board takes the same ability.
    const fresh = grown(0);
    const taken = botAction(fresh, 0);
    expect(taken?.type).toBe('auto:activate');
    expect(taken?.type === 'auto:activate' ? taken.card : null)
      .toBe(find(fresh, 0, 'battlefield', 'Aeromunculus'));
  });
});

describe('an Equipment moved onto a creature that is no bigger', () => {
  /*
    The seventeenth of the "spent on nothing" family, and the first one a *generic* instrument found
    rather than a hunch about a particular card.

    `wasted-plays.mjs` fingerprints everything a player would call value — life, poison, permanents,
    power, toughness, counters, granted keywords, untapped permanents, every zone's size — before
    each of the bot's casts and activations and again after the stack has drained, and reports the
    plays where nothing in it moved. Across 156 games it flagged 170 suspects and **124 of them were
    equips**: a Basilisk Collar moved onto a Wall of Blossoms twenty-one times, onto Llanowar Elves
    ten, onto a Gravedigger twelve. The Equipment was already on a creature; the move paid mana to
    put the same bonus somewhere else.

    D35 had already stopped the inner shell of this — the engine does not *offer* an equip onto the
    creature the Equipment is already on, because that does nothing at all. This is the shell
    outside it: a different creature, the same bonus, no gain.

    Power is the test, and the honest cost of the rule is that power is a proxy: deathtouch is worth
    more on the creature that will block than on the bigger one that will not, and this drops that
    move too. What it keeps is every first equip, every move onto something bigger, and every move
    off a host that has left, tapped, or stopped being a creature — which is what the printed reason
    to move an Equipment usually is.

    Two halves, as every member of this family has.
  */
  /** Bonesplitter on the battlefield next to a 4/4 and a 1/1, equipped to whichever is named. */
  const wearing = (host: 'Serra Angel' | 'Doomed Traveler'): GameState => {
    const base = advanceTo(arena({
      decks: { 0: 'forge-alliance', 1: 'tidal-mind' },
      battlefield: {
        0: ['Plains', 'Plains', 'Bonesplitter', 'Serra Angel', 'Doomed Traveler'],
        1: ['Island'],
      },
      turn: 4, firstSeat: 0,
    }), 'precombat-main');
    const axe = find(base, 0, 'battlefield', 'Bonesplitter');
    return passBoth(apply(base, {
      type: 'auto:activate', by: 0, card: axe, abilityIndex: 0,
      targets: [{ kind: 'card', id: find(base, 0, 'battlefield', host) }],
    }));
  };

  it('is not moved off the 4/4 onto the 1/1, and is moved the other way', () => {
    const onTheAngel = wearing('Serra Angel');
    const axe = find(onTheAngel, 0, 'battlefield', 'Bonesplitter');
    const traveler = find(onTheAngel, 0, 'battlefield', 'Doomed Traveler');
    // Offered, because the rules allow it and the table is never lied to about that.
    expect(legalActions(onTheAngel, 0).plays.some((play) => play.card === axe
      && play.candidates[0]?.some((c) => c.kind === 'card' && c.id === traveler))).toBe(true);
    const declined = botAction(onTheAngel, 0);
    expect(declined?.type === 'auto:activate' && declined.card === axe).toBe(false);

    // And off the 1/1 onto the 4/4, which is the move that buys two power of attack.
    const onTheTraveler = wearing('Doomed Traveler');
    const taken = botAction(onTheTraveler, 0);
    expect(taken?.type).toBe('auto:activate');
    expect(taken?.type === 'auto:activate' ? taken.card : null)
      .toBe(find(onTheTraveler, 0, 'battlefield', 'Bonesplitter'));
    expect(taken?.type === 'auto:activate' ? taken.targets : [])
      .toEqual([{ kind: 'card', id: find(onTheTraveler, 0, 'battlefield', 'Serra Angel') }]);
  });
});

describe('an Equipment moved onto a creature that is tapped (D462)', () => {
  /*
    The hole the rule above shipped with, and the first unfinishable game this project has had.

    `equipMovesSideways` let the move through whenever the **host** was tapped, because a creature
    lying sideways cannot attack or block with the bonus on it and moving it is a real gain. It
    never asked the same question of the creature the Equipment was moving *to*, and that left two
    loops rather than one: two tapped creatures, where both directions read as fair; and a tapped
    creature bigger than an untapped one, where the power test sent the bonus across and the
    tapped-host clause sent it straight back. An Equipment whose equip cost is nothing then moves
    for as long as anybody is willing to watch.

    `corpus-decks.mjs` found it in a four-player pod of arbitrary real cards (#334): seat 2 at turn
    44 holding Umbral Mantle — a real card, printed "Equip {0}" — with Air-Cult Elemental and
    Hotshot Mechanic both tapped from attacking. Twenty thousand moves, 19,854 of them this one
    activation, and not one change to any life total, hand, battlefield or library. The game could
    not end: the loop lives inside one step, so the step never passes, so the creatures never untap.

    **Nothing in the harness could see it, and that is the part worth keeping.** The engine did not
    throw — every one of those equips is legal, and the rules really do allow a free equip as often
    as you like. The stall detector compares consecutive state versions and each equip bumps one.
    `playout.test.ts`'s own "never offers a play it then refuses" invariant was green, because the
    play is offered *and* taken. Only the move cap noticed, and a move cap cannot tell a game that
    needs more moves from a game that will never end — which is why `TRACE` now prints the turn,
    the life totals, the libraries and the commonest activation, and why the fix is asserted here
    on the same two-creature board rather than on a 100-card pod.

    The fix is an ordering: the **target's** tapped state is asked first and on its own, because a
    bonus on a tapped creature buys nothing this turn whatever it is worth; only then is a tapped
    host a reason to move. Three cases, which is both loops and the escape the rule exists for:
    tapped onto tapped is declined, untapped onto tapped is declined even though the tapped one is
    four times the size, and tapped onto untapped is still taken — that last one proves the escape
    survives, because the power test alone would refuse it.
  */
  /** Bonesplitter on `host`, with every creature in `asleep` tapped. */
  const wearing = (
    host: 'Serra Angel' | 'Doomed Traveler', asleep: readonly string[],
  ): GameState => {
    const base = advanceTo(arena({
      decks: { 0: 'forge-alliance', 1: 'tidal-mind' },
      battlefield: {
        0: ['Plains', 'Plains', 'Bonesplitter', 'Serra Angel', 'Doomed Traveler'],
        1: ['Island'],
      },
      turn: 4, firstSeat: 0,
    }), 'precombat-main');
    const axe = find(base, 0, 'battlefield', 'Bonesplitter');
    let s = passBoth(apply(base, {
      type: 'auto:activate', by: 0, card: axe, abilityIndex: 0,
      targets: [{ kind: 'card', id: find(base, 0, 'battlefield', host) }],
    }));
    for (const name of asleep) {
      s = apply(s, { type: 'card:tap', by: 0, card: find(s, 0, 'battlefield', name), tapped: true });
    }
    return s;
  };

  it('is left where it is, and is still moved off a tapped host onto one that can use it', () => {
    const bothTapped = wearing('Serra Angel', ['Serra Angel', 'Doomed Traveler']);
    const axe = find(bothTapped, 0, 'battlefield', 'Bonesplitter');
    const traveler = find(bothTapped, 0, 'battlefield', 'Doomed Traveler');
    // Offered, because the rules allow it: a tapped creature can wear an Equipment.
    expect(legalActions(bothTapped, 0).plays.some((play) => play.card === axe
      && play.candidates[0]?.some((c) => c.kind === 'card' && c.id === traveler))).toBe(true);
    const declined = botAction(bothTapped, 0);
    expect(declined?.type === 'auto:activate' && declined.card === axe).toBe(false);

    /*
      And the other loop's direction: the axe is on the untapped 1/1 and the 4/4 is tapped, so the
      power test on its own would send it across — onto a creature that cannot swing or block with
      it this turn, and straight back again next move.
    */
    const angelAsleep = wearing('Doomed Traveler', ['Serra Angel']);
    const refused = botAction(angelAsleep, 0);
    expect(refused?.type === 'auto:activate'
      && refused.card === find(angelAsleep, 0, 'battlefield', 'Bonesplitter')).toBe(false);

    /*
      And the escape itself, on the direction the power test would refuse: the 4/4 is tapped and
      the 1/1 is not, so the bonus is worth more on the 1/1 — the one creature that can still use
      it this turn.
    */
    const onTheSleeper = wearing('Serra Angel', ['Serra Angel']);
    const taken = botAction(onTheSleeper, 0);
    expect(taken?.type).toBe('auto:activate');
    expect(taken?.type === 'auto:activate' ? taken.card : null)
      .toBe(find(onTheSleeper, 0, 'battlefield', 'Bonesplitter'));
    expect(taken?.type === 'auto:activate' ? taken.targets : [])
      .toEqual([{ kind: 'card', id: find(onTheSleeper, 0, 'battlefield', 'Doomed Traveler') }]);
  });
});

describe('a Naturalize pointed at its own board', () => {
  /*
    The fifteenth of the "spent on nothing" family, and the first one an instrument asked for by
    name rather than a suspicion that went looking.

    `creature-fate.mjs` followed every creature Blight Vector put onto the battlefield and said that
    **6% of them were killed by the deck's own Naturalize** — nine creatures across 48 games. The
    card is "destroy target artifact or enchantment", which is a legal aim at an *artifact creature*,
    and that deck's Ichorclaw Myrs are artifact creatures. With nothing of the
    opponent's to point at, the only legal targets the engine can offer are its own, and the search
    took one every time: a card spent to kill its own 1/1.

    `removesACreature` had stopped the same mistake for creature removal in D89. This is the other
    half of it, and it has to read the *target* rather than the card, because the same Naturalize
    with a real target is a fine card. These two tests are the two halves of that: it declines with
    only its own artifact on the table, and it casts the moment there is an artifact across it.
  */
  const board = (theirs: readonly string[]): GameState => advanceTo(arena({
    decks: { 0: 'blight-vector', 1: 'forge-alliance' },
    hands: { 0: ['Naturalize'] },
    battlefield: { 0: ['Forest', 'Forest', 'Ichorclaw Myr'], 1: [...theirs] },
    turn: 4, firstSeat: 0,
  }), 'precombat-main');

  it('is not cast at its own artifact creature, and is cast the moment theirs lands', () => {
    const alone = board(['Plains']);
    const naturalize = find(alone, 0, 'hand', 'Naturalize');
    // Offered, because its own Ichorclaw Myr is a legal target and the table is never lied to
    // about what the rules allow.
    expect(legalActions(alone, 0).plays.some((play) => play.card === naturalize)).toBe(true);
    const declined = botAction(alone, 0);
    expect(declined?.type === 'auto:cast' && declined.card === naturalize).toBe(false);

    const theirs = board(['Plains', 'Bonesplitter']);
    const cast = botAction(theirs, 0);
    expect(cast?.type).toBe('auto:cast');
    expect(cast?.type === 'auto:cast' ? cast.card : null)
      .toBe(find(theirs, 0, 'hand', 'Naturalize'));
    expect(cast?.type === 'auto:cast' ? cast.targets : [])
      .toEqual([{ kind: 'card', id: find(theirs, 1, 'battlefield', 'Bonesplitter') }]);
  });
});

describe('the mana an answer in hand is waiting for', () => {
  /*
    The thirteenth member of the "spent on nothing" family, and the first about a *later* turn.

    `held-answers.mjs` asked where a counterspell's windows go, and the answer was not the one two
    deleted evaluation terms had assumed. Of every moment an opponent had a spell on the stack and
    the bot held a counter, Tidal Mind cast 7%, declined an affordable one **not once** in 229, and
    **could not pay for 87%**. It is not a judgement problem — the bot almost never gets to make the bad choice.
    It is that a seat which taps out in its own main phase has no mana for the whole of the
    opponent's turn, because lands untap in their controller's own untap step.

    So the rule is a filter rather than a weight: drop a sorcery-speed play that would leave the
    cheapest answer in hand unpayable, and leave every other play alone. These two tests are its
    two halves — it fires when the mana is scarce, and it costs nothing when it is not.
  */
  const holding = (lands: readonly string[]): GameState => advanceTo(arena({
    decks: { 0: 'tidal-mind', 1: 'ember-rush' },
    // A card in the opponent's hand, because the rule reads hand sizes: holding mana against a
    // player with nothing left to cast is the one case where it is pure tax, and `arena` empties
    // both opening hands, so without this line there is nothing to hold the mana *for*.
    hands: { 0: ['Cancel', 'Omenspeaker'], 1: ['Lightning Bolt'] },
    battlefield: { 0: [...lands], 1: ['Mountain'] },
    turn: 4, firstSeat: 0,
  }), 'precombat-main');

  /** The rule is on by default, so the control arm is the one that has to say so. */
  const OFF = { reserveForAnswers: false } as const;

  it('is not spent on a creature, and the bot passes its own turn holding it', () => {
    // Three lands: the Omenspeaker and the Cancel are both affordable, and not both.
    const tight = holding(['Island', 'Island', 'Swamp']);
    const speaker = find(tight, 0, 'hand', 'Omenspeaker');
    const cancel = find(tight, 0, 'hand', 'Cancel');
    // Offered, as always: the table is never lied to about what the rules allow.
    expect(legalActions(tight, 0).plays.some((play) => play.card === speaker)).toBe(true);
    // The Cancel is *not* offered, and that is the whole reason this rule cannot read the offer:
    // on its controller's own turn with an empty stack a counterspell has nothing to point at.
    expect(legalActions(tight, 0).plays.some((play) => play.card === cancel)).toBe(false);

    // Without the rule it taps out for the body, which is what 87% of those windows are.
    const greedy = botAction(tight, 0, OFF);
    expect(greedy?.type === 'auto:cast' && greedy.card === speaker).toBe(true);

    // With it — which is the default — nothing is worth the mana this turn.
    expect(botAction(tight, 0)?.type).toBe('auto:pass');
  });

  it('and is spent the moment there is mana to spare, which is most turns', () => {
    /*
      Five lands: the Omenspeaker costs two and leaves three, so the Cancel is still payable and
      the rule has no opinion. This is the half that keeps it from being a tax — it only ever
      drops a play that *takes the answer away*, never a play that happens to cost mana.

      **Four of the five are Islands, and that is not padding.** With three Islands and two Swamps
      the rule still fires, because the engine pays {1}{U} off whichever sources its solver reaches
      first and can spend two Islands doing it — leaving one blue source for a {1}{U}{U} answer.
      The reservation is therefore only ever as good as the payment, and the payment is not trying
      to help it. See the note on `spendsAnAnswersMana`.
    */
    const rich = holding(['Island', 'Island', 'Island', 'Island', 'Swamp']);
    const speaker = find(rich, 0, 'hand', 'Omenspeaker');
    const chosen = botAction(rich, 0);
    expect(chosen?.type === 'auto:cast' && chosen.card === speaker).toBe(true);
  });

  it('and holds nothing back for a Squelch, which cannot answer a spell at all', () => {
    /*
      The narrowing D170 asked for, and the one place this rule was costing its deck something.

      The first version of `affordableAnswerInHand` matched "counter target", which counts
      **Squelch** — whose target is an activated ability, not a spell. `held-answers.mjs` priced
      the mistake: 11 of Squelch's 17 windows in Arc Tempest ended in *nothing to point at*, which
      means mana held up on its own turn for a card that was never going to be castable when the
      moment came.

      Two lands and a one-mana creature: the Squelch is affordable before the play and not after,
      so this is exactly the board the rule fires on — and it must not fire, because the card it
      would be saving the mana for cannot answer the spell the opponent is about to cast.
    */
    const board = advanceTo(arena({
      decks: { 0: 'arc-tempest', 1: 'ember-rush' },
      hands: { 0: ['Squelch', 'Monastery Swiftspear'], 1: ['Lightning Bolt'] },
      battlefield: { 0: ['Island', 'Mountain'], 1: ['Mountain'] },
      turn: 4, firstSeat: 0,
    }), 'precombat-main');
    const swiftspear = find(board, 0, 'hand', 'Monastery Swiftspear');
    const chosen = botAction(board, 0);
    expect(chosen?.type === 'auto:cast' && chosen.card === swiftspear).toBe(true);

    // And the control: swap the Squelch for a Counterspell on the same board and the rule fires,
    // which is what says the board was a reserving board and the card was the difference.
    let withReal = advanceTo(arena({
      decks: { 0: 'arc-tempest', 1: 'ember-rush' },
      hands: { 0: ['Counterspell', 'Monastery Swiftspear'], 1: ['Lightning Bolt'] },
      battlefield: { 0: ['Island', 'Island'], 1: ['Mountain'] },
      turn: 4, firstSeat: 0,
    }), 'precombat-main');
    /*
      And the drawn card put back, when it is a foretell card.

      `advanceTo` crosses the draw step, so this seat holds one card the test did not choose — and
      if it happens to be Saw It Coming the bot foretells it for {2}, spends both Islands and this
      assertion reads `auto:foretell` instead of `auto:pass`. **That is a real hole in the rule
      rather than noise in the test** (task #218): `spendsAnAnswersMana` only looks at `auto:cast`
      and `auto:activate`, so a foretell walks straight past the one rule written to keep this
      mana free. Put back here so this test keeps testing the Counterspell reservation; the strip
      comes out when #218 closes.
    */
    for (const id of [...ids(withReal, 0, 'hand')]) {
      if (scriptFor(nameOf(withReal, id))?.foretell === undefined) continue;
      withReal = apply(withReal, {
        type: 'card:move', by: 0, card: id, toZone: 'library', position: 'bottom',
      });
    }
    expect(botAction(withReal, 0)?.type).toBe('auto:pass');
  });

  /*
    And a foretell, which is the play this rule could not see at all until #218.

    Found by a deck change turning the control above red, not by this rule's own tests: a foretell
    costs {2} out of the same lands, so a seat holding a Counterspell on two Islands would hide a
    card for later and find it could not answer anything now. Arc Tempest is the deck for it — the
    pool has three foretell cards and two of them are here, beside the Counterspells.
  */
  /**
   * One foretellable card and no other, which this board has to say explicitly.
   *
   * `advanceTo` crosses the draw step, so a seat holds one card the test did not choose — and Arc
   * Tempest has three foretell cards, so the draw can quietly add a *second* foretell option.
   * Measured while writing this: with two on offer the bot passes even with the rule off, so a
   * board that did not control for it would read as the rule firing when it was not. Everything
   * foretellable except the named card goes back to the bottom of the library.
   */
  const withForetell = (keep: string, hand: readonly string[]): GameState => {
    let s = advanceTo(arena({
      decks: { 0: 'arc-tempest', 1: 'ember-rush' },
      hands: { 0: [...hand], 1: ['Lightning Bolt'] },
      battlefield: { 0: ['Island', 'Island'], 1: ['Mountain'] },
      turn: 4, firstSeat: 0,
    }), 'precombat-main');
    for (const id of [...ids(s, 0, 'hand')]) {
      const name = nameOf(s, id);
      if (name === keep || scriptFor(name)?.foretell === undefined) continue;
      s = apply(s, { type: 'card:move', by: 0, card: id, toZone: 'library', position: 'bottom' });
    }
    return s;
  };

  /** The foretell half is on by default too, so again the control is the arm that says so. */
  const NO_FORETELL_RULE = { reserveAgainstForetell: false } as const;

  it('does not foretell a card when that spends the mana the answer needs', () => {
    const board = withForetell('Behold the Multiverse', ['Counterspell', 'Behold the Multiverse']);
    const behold = find(board, 0, 'hand', 'Behold the Multiverse');
    // Offered, as always — the rules allow it and the table is never lied to.
    expect(legalActions(board, 0).plays
      .some((play) => play.card === behold && play.kind === 'foretell')).toBe(true);

    // Without the foretell half, the hole: {2} off two Islands and the Counterspell is dead.
    const greedy = botAction(board, 0, NO_FORETELL_RULE);
    expect(greedy?.type === 'auto:foretell' && greedy.card === behold).toBe(true);

    // With it — the default — the turn is spent holding the answer instead.
    expect(botAction(board, 0)?.type).toBe('auto:pass');
  });

  it('and does not foretell the answer itself either, which a cast of it would be allowed', () => {
    /*
      The second half of #218, and the subtler one. The rule has always exempted "the answer
      itself", because refusing to *cast* a counterspell would be the rule eating the thing it
      exists to protect. **Foretelling one is not casting it**: the card goes to exile face down,
      the {2} is gone, and this turn's answer is gone with it — so the exemption is about a cast,
      and the pre-#218 reading would have let this through on the strength of Saw It Coming being
      a counterspell.
    */
    const board = withForetell('Saw It Coming', ['Counterspell', 'Saw It Coming']);
    const saw = find(board, 0, 'hand', 'Saw It Coming');
    expect(legalActions(board, 0).plays
      .some((play) => play.card === saw && play.kind === 'foretell')).toBe(true);
    const greedy = botAction(board, 0, NO_FORETELL_RULE);
    expect(greedy?.type === 'auto:foretell' && greedy.card === saw).toBe(true);
    expect(botAction(board, 0)?.type).toBe('auto:pass');
  });

  it('and leaves the foretell alone when there is mana to spare, like every other play', () => {
    /*
      The half that keeps it from being a tax, same as the cast case: four lands pay {2} for the
      foretell and still leave {U}{U} for the Counterspell, so the rule has no opinion.
    */
    let rich = advanceTo(arena({
      decks: { 0: 'arc-tempest', 1: 'ember-rush' },
      hands: { 0: ['Counterspell', 'Behold the Multiverse'], 1: ['Lightning Bolt'] },
      battlefield: { 0: ['Island', 'Island', 'Island', 'Island'], 1: ['Mountain'] },
      turn: 4, firstSeat: 0,
    }), 'precombat-main');
    for (const id of [...ids(rich, 0, 'hand')]) {
      const name = nameOf(rich, id);
      if (name === 'Behold the Multiverse' || scriptFor(name)?.foretell === undefined) continue;
      rich = apply(rich, { type: 'card:move', by: 0, card: id, toZone: 'library', position: 'bottom' });
    }
    const behold = find(rich, 0, 'hand', 'Behold the Multiverse');
    const chosen = botAction(rich, 0);
    expect(chosen?.type === 'auto:foretell' && chosen.card === behold).toBe(true);
  });

  it('and a table where both seats hold mana back still reaches a winner', async () => {
    /*
      The one way a rule that answers "pass" could break the game rather than the bot.

      Every other member of this family drops a play and leaves the rest; this one can drop *every*
      play a seat has, which is the behaviour it exists for — a turn spent holding two mana is what
      a person does with a Counterspell in hand. The failure mode that would make is a table where
      nobody ever does anything, and the turn structure says it cannot happen (a pass ends a step
      and the steps run out), but "says it cannot" is what this suite exists to stop trusting.

      Both seats on the rule — which is simply the default now — and the two decks that hold the
      most counterspells between them.
    */
    for (let seed = 1; seed <= 4; seed++) {
      let s = table(seed * 7919, (seed % 2) as SeatIndex, ['tidal-mind', 'skyward-writ']);
      for (let i = 0; i < 9000 && !s.finished; i++) {
        // Within the game as well as between games (D1227). See `breathe`.
        if (i % 400 === 0) await breathe();
        const seat = seatToAct(s);
        if (seat === null) break;
        const action = botAction(s, seat);
        if (action === null) break;
        const version = s.stateVersion;
        s = applyAction(s, action, HOST);
        if (s.stateVersion === version) break;
      }
      expect(s.finished).toBe(true);
      await breathe();
    }
  });
});

describe('the land it animates and then attacks with', () => {
  /*
    The eighth "spent on nothing" rule, and the one with the biggest count behind it.

    A Mutavault that becomes a 2/2 is still a land to `seatValue`, so animating scores exactly
    zero — and with no baseline for doing nothing, a search comparing options with `>` takes a free
    zero whenever nothing better is affordable. It pressed the button **854 times across 56 games
    and never attacked with it once**: the mana went on an animation in the postcombat main phase,
    on the opponent's turn, or on a land the payment had already tapped.

    Three things were wrong and each needed its own fix: the moment (this rule), the payment (a
    permanent tapping itself for its own ability, see `scripts.test.ts`) and the repeat (an
    animation already on the stack leaves the board looking untouched). Afterwards: 45 animations
    in the same 56 games and 37 attacks with the animated land.
  */
  const board = (step: 'precombat-main' | 'postcombat-main'): GameState => advanceTo(arena({
    decks: { 0: 'ember-rush', 1: 'tidal-mind' },
    battlefield: { 0: ['Mutavault', 'Mountain', 'Mountain'], 1: [] },
    turn: 3, firstSeat: 0, autoPass: true,
  }), step);

  const animating = (state: GameState, action: Action | null): boolean =>
    action?.type === 'auto:activate'
      && action.card === find(state, 0, 'battlefield', 'Mutavault')
      && action.abilityIndex === 1;

  it('animates it before combat, and then attacks with it', () => {
    let s = board('precombat-main');
    const vault = find(s, 0, 'battlefield', 'Mutavault');
    const first = botAction(s, 0);
    expect(animating(s, first)).toBe(true);
    s = applyAction(s, first!, HOST);

    // And not again while the first one is on the stack, which is the board looking untouched.
    expect(animating(s, botAction(s, 0))).toBe(false);

    for (let i = 0; i < 12 && s.step !== 'declare-attackers'; i += 1) {
      const next = botAction(s, seatToAct(s) ?? 0);
      if (next === null) break;
      s = applyAction(s, next, HOST);
    }
    expect(s.step).toBe('declare-attackers');
    const plan = botAction(s, 0);
    expect(plan?.type === 'auto:attack' ? plan.attackers.map((a) => a.attacker) : null).toEqual([vault]);
  });

  it('and leaves the mana alone when there is no attack to make with it', () => {
    // Postcombat main: the same board, the same spare {1}, and nothing an animation can do with it.
    const s = board('postcombat-main');
    expect(animating(s, botAction(s, 0))).toBe(false);
  });
});

describe('the untap that puts the board back where it found it', () => {
  /*
    The eleventh "spent on nothing" rule, and the only one about a cycle rather than a card.

    Two Kiora's Followers ("{T}: untap another target permanent") untap each other for ever: A taps
    to untap B, B taps to untap A, and the board is exactly where it started. Every step of it is
    legal, and `evaluate` sums material — which of two permanents is tapped is worth the same
    either way — so the search took the free zero whenever nothing better was affordable. With two
    copies in the deck the ability was activated **29,432 times across 120 games**; with the one
    copy the list ships, 165 times.

    Paired on identical seeds, Delta Bloom against the other ten decks, 120 games per arm:

    | | activations | record |
    | --- | --- | --- |
    | one copy, without the rule | 165 | 47-73 |
    | one copy, with it | **1** | 52-68 |
    | two copies, without | 29,432 | 45-75 |
    | two copies, with | **10** | 48-72 |

    Both arms move by less than the eighteen-game floor, so the record is "free, with the number
    written down". It is kept for the first column: a bot that presses a button a hundred times a
    turn to put the board back where it was looks broken to the person sitting opposite. And of the
    ten activations with two copies, **nine point at a tapped land** — which is the card's real use,
    and the thing the rule is written to keep.

    What the last row also says is that this card is nearly dead in *this bot's* hands: it untaps a
    land to pay for a spell, and a bot that taps lands only to pay for something it is already
    casting rarely has a second spell waiting. That is the same limitation three other measurements
    have found (it cannot hold mana), and it is a reason to leave the deck at one copy rather than
    to cut the card: a person untaps a Simic Guildgate for the counterspell they are holding.
  */
  const twoFollowers = customDeck({
    id: 'two-followers',
    name: 'Two Followers',
    entries: [{ name: "Kiora's Follower", count: 2 }, { name: 'Forest', count: 58 }],
  }).deck;

  it('does not untap one Follower with another, which is the cycle', () => {
    let s = advanceTo(arena({
      decks: { 0: 'two-followers', 1: 'tidal-mind' },
      deckSpecs: { 'two-followers': twoFollowers },
      battlefield: { 0: ["Kiora's Follower", "Kiora's Follower", 'Forest', 'Forest'], 1: [] },
      turn: 3, firstSeat: 0, autoPass: true,
    }), 'precombat-main');
    // One of them tapped, which is the position in the middle of the cycle: untapping it is a
    // legal play that hands the board straight back to where the last activation found it.
    const [first, second] = ids(s, 0, 'battlefield')
      .filter((id) => s.cardDefs[s.instances[id]!.defKey]?.name === "Kiora's Follower");
    s = apply(s, { type: 'card:tap', by: 0, card: second!, tapped: true });
    expect(s.instances[first!]?.tapped).toBe(false);

    const action = botAction(s, 0);
    expect(action?.type === 'auto:activate' ? action.card : null).not.toBe(first);
  });

  /*
    **And the same cycle on one card, which the rule could not see at all (D505).**

    Two pods in forty stopped finishing on the D503 sweep: *seed 36210 — 2000 moves with no
    progress in precombat-main of turn 36, 2000 of them `auto:activate` (Basalt Monolith#1)*. The
    card taps for {C}{C}{C} and spends {3} to untap itself, for ever, and every step of it is
    legal — the Kiora's Follower cycle with both halves on one permanent.

    Two things kept the eleventh rule away from it, and either alone would have been a different
    wrong answer:

    1. `untapsOnly` was set by the two **targeted** untap readers and not by the self-untap one, so
       `untapsSomething` said no and the rule was never asked.
    2. `untapBoughtSomething` found the untapped permanent through `action.targets[0]`, which a
       self-untap does not have — so with the flag set and no fallback it would have refused
       **every** self-untap, Horseshoe Crab's included.

    Both fixed, and both tests below exist because of that pair: the first is the loop, the second
    is the self-untap that is worth making.
  */
  const selfUntappers = customDeck({
    id: 'self-untappers',
    name: 'Self Untappers',
    entries: [
      { name: 'Basalt Monolith', count: 2 },
      { name: 'Horseshoe Crab', count: 2 },
      { name: 'Island', count: 56 },
    ],
    data: [
      {
        name: 'Basalt Monolith', type_line: 'Artifact', mana_cost: '{3}', cmc: 3, colors: [],
        layout: 'normal',
        oracle_text: "This artifact doesn't untap during your untap step.\n{T}: Add {C}{C}{C}.\n"
          + '{3}: Untap this artifact.',
      },
      {
        name: 'Horseshoe Crab', type_line: 'Creature — Crab', mana_cost: '{2}{U}', cmc: 3,
        colors: ['U'], layout: 'normal', power: '1', toughness: '3',
        oracle_text: '{U}: Untap Horseshoe Crab.',
      },
    ] as never[],
  }).deck;

  it('does not untap a Basalt Monolith it has just tapped for mana', () => {
    /*
      The loop, in the position it loops from: the Monolith tapped and three Islands up. Untapping
      it costs exactly what it produces, so the mana available afterwards is the same three — no
      cast becomes affordable, it is not a creature so no body enters a combat, and the one ability
      the untap hands back is its own **mana** ability, which `pointlessToHandBack` excludes so
      that a cycle cannot be its own justification.
    */
    let s = advanceTo(arena({
      decks: { 0: 'self-untappers', 1: 'tidal-mind' },
      deckSpecs: { 'self-untappers': selfUntappers },
      battlefield: { 0: ['Basalt Monolith', 'Island', 'Island', 'Island'], 1: [] },
      turn: 3, firstSeat: 0, autoPass: true,
    }), 'precombat-main');
    // Nothing in hand, so the only play the mana could be for is the one this test is about.
    for (const id of [...ids(s, 0, 'hand')]) {
      s = apply(s, { type: 'card:move', by: 0, card: id, toZone: 'library', position: 'bottom' });
    }
    const monolith = find(s, 0, 'battlefield', 'Basalt Monolith');
    s = apply(s, { type: 'card:tap', by: 0, card: monolith, tapped: true });

    const action = botAction(s, 0);
    expect(action?.type === 'auto:activate' ? action.card : null).not.toBe(monolith);
  });

  it('but untaps a Horseshoe Crab to block an attack already on the table', () => {
    /*
      The control, and the reason the fallback had to be added rather than the flag alone: a
      self-untap is often exactly the right play. A tapped 1/3 is not a blocker; one mana untaps it
      and it is, against an attack that has already been declared — which is
      `untapBoughtSomething`'s third clause asked of a permanent with no target.
    */
    let s = arena({
      decks: { 0: 'self-untappers', 1: 'ember-rush' },
      deckSpecs: { 'self-untappers': selfUntappers },
      battlefield: { 0: ['Horseshoe Crab', 'Island'], 1: ['Raging Goblin'] },
      turn: 4, firstSeat: 1, autoPass: true,
    });
    s = advanceTo(s, 'declare-attackers');
    const goblin = find(s, 1, 'battlefield', 'Raging Goblin');
    s = apply(s, {
      type: 'auto:attack', by: 1, attackers: [{ attacker: goblin, defender: 0 as SeatIndex }],
    } as Action);
    const crab = find(s, 0, 'battlefield', 'Horseshoe Crab');
    s = apply(s, { type: 'card:tap', by: 0, card: crab, tapped: true });
    for (const id of [...ids(s, 0, 'hand')]) {
      s = apply(s, { type: 'card:move', by: 0, card: id, toZone: 'library', position: 'bottom' });
    }
    const action = botAction(s, 0);
    expect(action?.type).toBe('auto:activate');
    expect(action?.type === 'auto:activate' ? action.card : null).toBe(crab);
  });

  it('and does not untap something that is not tapped, which does nothing at all', () => {
    // 36 of the first version's 57 surviving activations were this: untap, aimed at a permanent
    // that was already untapped.
    const s = advanceTo(arena({
      decks: { 0: 'delta-bloom', 1: 'tidal-mind' },
      battlefield: { 0: ["Kiora's Follower", 'Forest', 'Forest', 'Llanowar Elves'], 1: [] },
      turn: 3, firstSeat: 0, autoPass: true,
    }), 'precombat-main');
    expect(botAction(s, 0)?.type).not.toBe('auto:activate');
  });

  it('but untaps a land it has already spent, when that pays for the card in its hand', () => {
    // Two untapped lands is {G}{U}, and Divination costs {2}{U}. Untapping the third makes it
    // castable, which is the whole of what this card is for.
    let s = advanceTo(arena({
      decks: { 0: 'delta-bloom', 1: 'tidal-mind' },
      battlefield: { 0: ["Kiora's Follower", 'Island', 'Island', 'Forest'], 1: [] },
      hands: { 0: ['Divination'] },
      turn: 3, firstSeat: 0, autoPass: true,
    }), 'precombat-main');
    // The draw step put a card in hand on the way here; it goes back, so the only thing the mana
    // could be for is the one this test is about.
    for (const id of [...ids(s, 0, 'hand')]) {
      if (s.cardDefs[s.instances[id]!.defKey]?.name === 'Divination') continue;
      s = apply(s, { type: 'card:move', by: 0, card: id, toZone: 'library', position: 'bottom' });
    }
    const island = find(s, 0, 'battlefield', 'Island');
    s = apply(s, { type: 'card:tap', by: 0, card: island, tapped: true });
    expect(legalActions(s, 0).plays.some((p) => p.kind === 'cast')).toBe(false);

    const action = botAction(s, 0);
    expect(action?.type).toBe('auto:activate');
    expect(action?.type === 'auto:activate' ? action.targets : null)
      .toEqual([{ kind: 'card', id: island }]);
    // And then casts the card the mana was untapped for.
    s = apply(s, action!);
    for (let i = 0; i < 6 && s.stackOrder.length > 0; i += 1) s = passBoth(s);
    expect(botAction(s, 0)?.type).toBe('auto:cast');
  });
});

describe('the removal spell that pays for itself, which the same rule was refusing', () => {
  /*
    The other side of the number rule, and a twelve-point bug (D249).

    Harnessed Lightning asks "pay how much energy?" and its own `beforeDecisions` puts **three
    energy in the pool first**, so the question the card asks is three wide. `chosenNumberIsNothing`
    asked it from the board *before* the cast, where the seat usually has no energy at all: the
    range came back `{min: 0, max: 0}`, the card's own `best` had nothing to spend and answered
    nought, and the filter read that as "the card says nought buys this" and dropped the cast.

    Found by measuring the filter family rather than by reading it. Kindle Grove cast its own
    removal spell **7 times in 144 games with the filters on and 39 with them off**, and the family
    as a whole was worth −35 games of 288 to that deck — the largest effect of any pilot change in
    the pool, pointing the wrong way.

    Two tests: the spell is cast with no energy banked, and the Toxic Deluge rule above still fires,
    which is the control that says the fix narrowed the rule rather than deleting it.
  */
  const holdingIt = (theirs: readonly string[]): GameState => {
    let s = advanceTo(arena({
      decks: { 0: 'kindle-grove', 1: 'ember-rush' },
      hands: { 0: ['Harnessed Lightning'] },
      battlefield: { 0: ['Mountain', 'Mountain'], 1: [...theirs] },
      turn: 4, firstSeat: 0, autoPass: true,
    }), 'precombat-main');
    for (const id of [...ids(s, 0, 'hand')]) {
      if (s.cardDefs[s.instances[id]!.defKey]?.name === 'Harnessed Lightning') continue;
      s = apply(s, { type: 'card:move', by: 0, card: id, toZone: 'library', position: 'bottom' });
    }
    return s;
  };

  it('is cast with no energy banked, because the spell brings its own', () => {
    const s = holdingIt(['Monastery Swiftspear']);
    /*
      Nothing in the pool: the whole point is that the three energy arrive as it resolves.

      Read through `energyOf`, which is a correction rather than a tidy-up: this asserted
      `s.seats[0]!.energy ?? 0`, and `Seat` has no `energy` — energy lives in `counters` under the
      key `ENERGY`, because the field was always "arbitrary named counters". So the expression was
      `undefined ?? 0` and the assertion was **vacuous**: it would have read zero with three energy
      banked. Nothing caught it because `typecheck:tests` had never run in CI (D263) and vitest
      transpiles rather than typechecks.
    */
    expect(energyOf(s, 0)).toBe(0);
    const action = botAction(s, 0);
    expect(action?.type).toBe('auto:cast');
    const cast = action?.type === 'auto:cast' ? action.card : '';
    expect(s.cardDefs[s.instances[cast]?.defKey ?? '']?.name).toBe('Harnessed Lightning');
  });

  it('and still is not cast with nothing of theirs to point at', () => {
    // `removesACreature` is a different rule and it still holds, which is what keeps this fix from
    // being "cast it always".
    const action = botAction(holdingIt([]), 0);
    expect(action?.type).not.toBe('auto:cast');
  });
});

describe('the sweeper whose own number comes out nought', () => {
  /*
    The twelfth "spent on nothing" rule, and the first about a *question* rather than a play.

    Toxic Deluge has its caster pay X life, and the card's own best X is nought when no number
    kills more of theirs than of mine. Cast anyway, the spell resolves, the card is in the
    graveyard, and the board is exactly where it was.

    When this rule was written the number was chosen as the spell **resolved**, and the search
    could not see it for a structural reason: one ply out, the board after the cast was the board
    before it plus a stack object. Since D579 X is announced with the cast, as the card prints it,
    and the rule reads the same fact from a different place — `LegalPlay.xDefault`, the card's own
    `bestX` — so a Deluge whose best number is nought is still not cast. The measurement below is
    from the older arrangement and is kept as what the rule was worth then.

    Instrumented over 120 Hollow Tide duels against the other ten decks, before and after:

    | | casts | numbers chosen | their creatures dead | its own |
    | --- | --- | --- | --- | --- |
    | without the rule | 18 | **0:3** 1:5 2:3 3:2 4:4 | 30 | 3 |
    | with it | 18 | 1:8 2:3 3:2 4:4 | **33** | 3 |

    The same eighteen casts, three of which were a card thrown away for nothing and are now held
    for a turn where the number buys something — three more of the opponent's creatures dead for
    the same three of its own. The number-picking was never the problem.
  */
  const deluged = (theirs: readonly string[], mine: readonly string[] = []): GameState => {
    let s = advanceTo(arena({
      decks: { 0: 'hollow-tide', 1: 'ember-rush' },
      hands: { 0: ['Toxic Deluge'] },
      battlefield: { 0: ['Swamp', 'Swamp', 'Island', ...mine], 1: [...theirs] },
      turn: 4, firstSeat: 0, autoPass: true,
    }), 'precombat-main');
    // The draw step put a card in hand on the way here, and a bot with a second option is not
    // being asked this question. Everything but the Deluge goes back to the bottom.
    for (const id of [...ids(s, 0, 'hand')]) {
      if (s.cardDefs[s.instances[id]!.defKey]?.name === 'Toxic Deluge') continue;
      s = apply(s, { type: 'card:move', by: 0, card: id, toZone: 'library', position: 'bottom' });
    }
    return s;
  };

  const castsTheDeluge = (s: GameState): boolean => {
    const action = botAction(s, 0);
    if (action?.type !== 'auto:cast') return false;
    return s.cardDefs[s.instances[action.card]?.defKey ?? '']?.name === 'Toxic Deluge';
  };

  it('is not cast into a board where no number buys anything', () => {
    // Nothing of theirs at all: every number costs life and kills nothing. The play is legal and
    // the search would have taken it for the free zero.
    const empty = deluged([]);
    expect(legalActions(empty, 0).plays.some((p) => p.kind === 'cast')).toBe(true);
    expect(castsTheDeluge(empty)).toBe(false);

    // And the harder case: a board with only the caster's own creature on it, where every number
    // that does anything kills that and nothing else.
    expect(castsTheDeluge(deluged([], ['Fog Bank']))).toBe(false);
  });

  it('but is cast the moment a number kills more of theirs than of its own', () => {
    // Two 1/2 Swiftspears across the table and nothing of its own: two life for two creatures.
    expect(castsTheDeluge(deluged(['Monastery Swiftspear', 'Monastery Swiftspear']))).toBe(true);
  });

  it('and a card the bot holds is still a card a person can cast', () => {
    /*
      The rule is the bot's judgement, not a refusal: this family has never once made a play
      illegal, because a person holding up a sweeper with nothing to sweep is allowed to be wrong,
      and a table that silently removed the option would be lying about the card.
    */
    const s = deluged([]);
    const deluge = find(s, 0, 'hand', 'Toxic Deluge');
    expect(legalActions(s, 0).plays.some((p) => p.kind === 'cast' && p.card === deluge)).toBe(true);
    expect(() => apply(s, { type: 'auto:cast', by: 0, card: deluge })).not.toThrow();
  });
});

describe('a Clone with nothing to copy', () => {
  /*
    The sixth member of the "spent on nothing" family, and the most literal: a Clone cast with an
    empty battlefield is a 0/0 that dies as it arrives — four mana for a card in the graveyard.

    The search ought to see it: it plays the cast out, state-based actions kill the 0/0 inside the
    same action, and the position is worse than passing. Measured over 24 duels it mostly does —
    nine Clones cast, eight with a creature on the table and one into nothing — and that one is the
    auto-pass trap, where the state after a cast is a turn later and the comparison has moved on.
    So the question is asked of the board instead, like the Fog, the ritual and the shield before
    it. After the rule: eight casts, none into an empty board.
  */
  const holdingClone = (theirs: readonly string[]): GameState => arena({
    decks: { 0: 'tidal-mind', 1: 'ember-rush' },
    hands: { 0: ['Clone'] },
    battlefield: {
      0: ['Island', 'Island', 'Island', 'Island'],
      1: [...theirs],
    },
    turn: 4, firstSeat: 0,
  });

  it('is not cast at all, and is cast the moment there is something to copy', () => {
    let empty = advanceTo(holdingClone([]), 'precombat-main');
    const clone = find(empty, 0, 'hand', 'Clone');
    // Offered by the engine — it is a legal play, and the table is never lied to about that.
    expect(legalActions(empty, 0).plays.some((play) => play.card === clone)).toBe(true);
    const passed = botAction(empty, 0);
    expect(passed?.type === 'auto:cast' && passed.card === clone).toBe(false);

    const board = advanceTo(holdingClone(['Hill Giant']), 'precombat-main');
    const chosen = botAction(board, 0);
    expect(chosen?.type).toBe('auto:cast');
    expect(chosen?.type === 'auto:cast' ? chosen.card : null)
      .toBe(find(board, 0, 'hand', 'Clone'));
  });
});

describe('which aims the search is shown', () => {
  /*
    The search can only choose between the aims it is handed, and for one spell in the pool it was
    handed the wrong three.

    `aimings` offers the top of the enemy-first ranking as the alternatives to the heuristic's own
    pick — which is right for the removal and the burn that are most of what targets anything, and
    silently wrong when the board has three enemy creatures on it, because then the top three of
    that ranking *are* three enemy creatures and the bot's own side is never offered at all. A
    Giant Growth aimed at an opposing creature is a card given away, and the search would have
    thrown that aim out instantly: pumping their creature raises their side of the evaluation and
    lowers its own. Measured over 60 duels it happened three times — not because the evaluation was
    wrong, but because the one aim that mattered was not in the list.
  */
  it('pumps its own creature when the board is full of the opponent\'s', () => {
    let s = arena({
      decks: { 0: 'verdant-guard', 1: 'ember-rush' },
      hands: { 0: ['Giant Growth'] },
      battlefield: {
        0: ['Forest', 'Grizzly Bears'],
        1: ['Hill Giant', 'Borderland Marauder', 'Raging Goblin'],
      },
      turn: 4, firstSeat: 1,
    });
    s = advanceTo(s, 'declare-attackers');
    const giant = find(s, 1, 'battlefield', 'Hill Giant');
    s = apply(s, { type: 'auto:attack', by: 1, attackers: [{ attacker: giant, defender: 0 }] });
    s = apply(s, { type: 'auto:pass', by: 1 });
    s = advanceTo(s, 'declare-blockers');
    const bears = find(s, 0, 'battlefield', 'Grizzly Bears');
    s = apply(s, { type: 'auto:block', by: 0, blocks: [{ blocker: bears, attacker: giant }] });
    s = apply(s, { type: 'auto:pass', by: 1 });

    // A 2/2 blocking a 3/3 dies for nothing; +3/+3 makes it a 5/5 that kills the Giant and lives.
    const chosen = botAction(s, 0);
    expect(chosen?.type).toBe('auto:cast');
    expect(chosen?.type === 'auto:cast' ? chosen.targets : []).toEqual([{ kind: 'card', id: bears }]);
  });
});

describe('a shield the bot has to spend at the right moment', () => {
  /*
    Samite Healer is the first card in the pool whose *cost* is a blocker.

    The ability taps it, so using it in the attackers step spends a 1/1 that has not blocked yet —
    and the search cannot see that, because it scores the position one move out, where a tapped 1/1
    and an untapped one are worth the same and the block has not happened. So the rule family that
    stops a Fog being cast into an empty board has a second condition for an ability: wait until
    blockers are declared. Nothing is lost by waiting — it is instant speed, and a shield spent
    after the blocks are in knows what it is stopping.

    The second half is aim. The bot's default is "the enemy, and the enemy's creatures", which is
    right for the removal and the burn that are most of what targets anything and exactly wrong
    here: a shield aimed at an opponent prevents the damage *you* were about to deal. `friendly` on
    the target spec is what turns that around, and this is the test that it did.
  */
  const beingAttacked = (): GameState => {
    let s = arena({
      decks: { 0: 'skyward-writ', 1: 'ember-rush' },
      battlefield: { 0: ['Samite Healer', 'Wall of Air', 'Plains'], 1: ['Hill Giant', 'Raging Goblin'] },
      turn: 4, firstSeat: 1,
    });
    s = advanceTo(s, 'declare-attackers');
    const attackers = ['Hill Giant', 'Raging Goblin'].map((name) => ({
      attacker: find(s, 1, 'battlefield', name), defender: 0 as SeatIndex,
    }));
    s = apply(s, { type: 'auto:attack', by: 1, attackers });
    // The attacking seat holds priority first, in the step it declared the attack in.
    return apply(s, { type: 'auto:pass', by: 1 });
  };

  it('holds the tap until blockers are declared, then aims it at itself', () => {
    const s = beingAttacked();
    const healer = find(s, 0, 'battlefield', 'Samite Healer');
    // Offered — this is a legal activation, and the table is never lied to about that.
    expect(legalActions(s, 0).plays.some((play) => play.card === healer)).toBe(true);
    // And declined, because the 1/1 has a block to make first.
    expect(botAction(s, 0)).toEqual({ type: 'auto:pass', by: 0 });

    let t = advanceTo(s, 'declare-blockers');
    t = apply(t, {
      type: 'auto:block', by: 0,
      blocks: [{ blocker: find(t, 0, 'battlefield', 'Wall of Air'), attacker: find(t, 1, 'battlefield', 'Hill Giant') }],
    });
    // Now the blocks are in, and the seat with priority after them is the attacker's opponent.
    t = apply(t, { type: 'auto:pass', by: 1 });
    expect(botAction(t, 0)).toEqual({
      type: 'auto:activate', by: 0, card: healer, abilityIndex: 0,
      // At itself, which is the whole point of the `friendly` hint: the default would have shielded
      // the player attacking it.
      targets: [{ kind: 'player', seat: 0 }],
    });
  });

  it('and will not tap it at all when nothing is attacking', () => {
    let s = arena({
      decks: { 0: 'skyward-writ', 1: 'ember-rush' },
      battlefield: { 0: ['Samite Healer', 'Plains'], 1: ['Hill Giant'] },
      turn: 4, firstSeat: 0,
    });
    s = advanceTo(s, 'precombat-main');
    const healer = find(s, 0, 'battlefield', 'Samite Healer');
    expect(legalActions(s, 0).plays.some((play) => play.card === healer)).toBe(true);
    const chosen = botAction(s, 0);
    expect(chosen?.type === 'auto:activate' && chosen.card === healer).toBe(false);
  });
});

describe('blocking when the attack is lethal', () => {
  /*
    The worst mistake a Magic opponent can make is dying to an attack it could have blocked.

    Measured over 120 duels by playing out every block the seat had available at each
    declare-blockers step where the incoming attack was lethal: it faced one 68 times, survived 7,
    and **once chose a block that lost a game another block it had available would have survived.**
    (The first version of that instrument said eleven, by counting damage instead of playing the
    block out — every case it named had a Blood Artist in the attack, where each blocker that dies
    drains the blocking player, so a block that stops all the combat damage still loses.)

    The one real case was not a scoring problem. `blockPlans` offered its alternative plan only
    when it had *more* blocks in it than the heuristic's, and the heuristic had already blocked two
    attackers — so the plan that blocked the two *right* attackers was never put in front of the
    search at all. Two plans of the same size can be entirely different blocks.
  */
  it('blocks the attacker that is about to kill it, not the one worth killing', () => {
    // Three life, four damage coming: a 3/3 and a 1/1. One blocker, a 3/3, which can block either.
    //
    // Blocking the 1/1 is a free kill and a good trade, which is what the heuristic sees and what
    // it chose; three damage then goes through and the game is over. Blocking the 3/3 trades, takes
    // one, and lives. Both plans are one block long, which is why the old length test hid it.
    let s = arena({
      decks: { 0: 'ember-rush', 1: 'rot-harvest' },
      battlefield: { 0: ['Hill Giant'], 1: ['Centaur Courser', 'Llanowar Elves'] },
      turn: 4, firstSeat: 1,
    });
    s = { ...s, seats: s.seats.map((seat) => (seat.index === 0 ? { ...seat, life: 3 } : seat)) };
    s = advanceTo(s, 'declare-attackers');
    const courser = find(s, 1, 'battlefield', 'Centaur Courser');
    const elves = find(s, 1, 'battlefield', 'Llanowar Elves');
    s = apply(s, {
      type: 'auto:attack', by: 1,
      attackers: [{ attacker: courser, defender: 0 }, { attacker: elves, defender: 0 }],
    });
    s = passBoth(s);

    const chosen = botAction(s, 0);
    expect(chosen?.type).toBe('auto:block');
    expect(chosen?.type === 'auto:block' ? chosen.blocks : []).toEqual([
      { blocker: find(s, 0, 'battlefield', 'Hill Giant'), attacker: courser },
    ]);

    // And played out, it is alive at the end of it.
    s = applyAction(s, chosen!, HOST);
    for (let i = 0; i < 20 && !s.finished && s.step !== 'postcombat-main'; i += 1) {
      const seat = seatToAct(s);
      if (seat === null) break;
      const before = s.stateVersion;
      s = stepOnce(s, seat);
      if (s.stateVersion === before) break;
    }
    expect(s.seats[0]!.eliminated).toBe(false);
    expect(life(s, 0)).toBe(2);
  });
});

/** One bot action. The engine taps for its own costs, so there is nothing to arrange first. */
function stepOnce(s: GameState, seat: SeatIndex): GameState {
  const action = botAction(s, seat)
  return action === null ? s : applyAction(s, action, HOST)
}

/**
 * One bot move, with the action itself handed to a watcher before it is applied.
 *
 * For the tests that assert *what the bot chose* rather than what the game became. Reading those
 * choices off the stack afterwards does not work: with auto-pass on, a spell nobody can respond to
 * is cast and resolved inside the same action, so the stack is already empty by the time the next
 * line runs. Measured, not assumed — of fifteen X spells cast across ten games, exactly one was
 * still on the stack to be seen.
 */
function stepWatching(
  s: GameState, seat: SeatIndex, watch: (action: Action, state: GameState) => void,
): GameState {
  const action = botAction(s, seat)
  if (action === null) return s;
  watch(action, s);
  return applyAction(s, action, HOST);
}

describe('the crown as a fact the bot reads (CR 720)', () => {
  /*
    The one bot rule in this project that a duel cannot price, and the reason the pod harness
    exists (`scripts/measure/pod-duel.mjs`).

    The crown is worth a card every turn and the only way to take it is to deal its holder combat
    damage — so "go at the monarch" is not a preference the search has to be talked into, it is the
    one attack that does something no other attack can. Whether it *wins* more pods is a separate
    question the measurement answers with "nothing either way"; what these tests pin is that the
    rule fires and that it can be turned off, which is what the measurement needed.
  */
  const podWithACrown = (): GameState => {
    const base = arena({
      format: 'pod', seats: 4,
      battlefield: { 0: ['Mountain', 'Hill Giant'] },
      turn: 4, firstSeat: 0,
    });
    // Seat 2 is nearly dead and seat 1 holds the crown, so the two rules disagree and the answer
    // says which one the bot followed. The crowning itself is tested in `scripts.test.ts`.
    return advanceTo({
      ...base,
      monarch: 1,
      seats: base.seats.map((seat, i) => (i === 2 ? { ...seat, life: 5 } : seat)),
    }, 'declare-attackers');
  };

  it('sends the attack at the monarch rather than at the player on five life', () => {
    const s = podWithACrown();
    const giant = find(s, 0, 'battlefield', 'Hill Giant');
    const chosen = botAction(s, 0);
    expect(chosen?.type).toBe('auto:attack');
    expect(chosen?.type === 'auto:attack' ? chosen.attackers : []).toEqual([
      { attacker: giant, defender: 1 },
    ]);
  });

  it('and goes back to the weakest seat with the rule turned off, which is the control', () => {
    const s = podWithACrown();
    const giant = find(s, 0, 'battlefield', 'Hill Giant');
    const chosen = botAction(s, 0, { chaseTheCrown: false });
    expect(chosen?.type === 'auto:attack' ? chosen.attackers : []).toEqual([
      { attacker: giant, defender: 2 },
    ]);
  });

  it('and with no crown in the game the two are the same bot', () => {
    const base = podWithACrown();
    const s = { ...base, monarch: null };
    const withRule = botAction(s, 0);
    const without = botAction(s, 0, { chaseTheCrown: false });
    expect(withRule).toEqual(without);
  });
});

describe('the opponent cannot read your hand', () => {
  /*
    The property a person actually cares about in a computer opponent, asserted rather than
    asserted-about.

    D110 built the *reply* — the search letting the opponent answer inside it — measured it level
    over 240 paired duels, and reverted it with a sentence that outlived the code: "a bot that
    declines to attack because of the exact card you are holding is not a better opponent; it is a
    cheating one." The reply went. Nothing ever checked the bot that stayed, and the "Next" list
    went on saying the search reasons from everybody's hand for five months.

    The check is the only one that cannot be argued with: ask the bot the same position twice, the
    second time with **every card it is not entitled to identify dealt out again**, and compare the
    answers. What counts as hidden is `viewFor`'s own answer, not this test's opinion — another
    seat's hand identities, every library's identities and order, and the card under somebody
    else's face-down permanent. Hand and library *sizes* are public and the scramble preserves them,
    because it only ever permutes `defKey`s within one seat's hidden pool.

    `scripts/measure/hidden-info.mjs` is the same question asked across the whole field: **0 of
    8,945 decisions** in 78 games changed, with 1.58 million card identities moved by the
    scrambles. This is the regression test for it, and it is cheap enough to live in the suite.

    Its own negative control is in the assertions: `moved` has to be large, or a scramble that
    silently did nothing would report a perfectly honest bot about a bot reading everything.
  */
  const rng = (seed: number): (() => number) => {
    let x = seed | 0 || 1;
    return () => {
      x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
      return ((x >>> 0) % 100000) / 100000;
    };
  };

  /** The ids whose identity this seat is not entitled to, grouped by the seat that owns them. */
  const hiddenPools = (state: GameState, seat: SeatIndex): string[][] => {
    const pools: string[][] = [];
    for (const other of state.seats) {
      const hidden: string[] = [];
      if (other.index !== seat) hidden.push(...(state.zones[`${other.index}:hand`] ?? []));
      hidden.push(...(state.zones[`${other.index}:library`] ?? []));
      if (other.index !== seat) {
        for (const id of state.zones[`${other.index}:battlefield`] ?? []) {
          if (state.instances[id]?.faceDown === true) hidden.push(id);
        }
      }
      if (hidden.length > 1) pools.push(hidden);
    }
    return pools;
  };

  let moved = 0;
  const scramble = (state: GameState, seat: SeatIndex, seed: number): GameState => {
    const next = rng(seed);
    const instances = { ...state.instances };
    for (const pool of hiddenPools(state, seat)) {
      const keys = pool.map((id) => state.instances[id]?.defKey);
      if (keys.some((key) => key === undefined)) continue;
      for (let i = keys.length - 1; i > 0; i -= 1) {
        const j = Math.floor(next() * (i + 1));
        [keys[i], keys[j]] = [keys[j], keys[i]];
      }
      pool.forEach((id, i) => {
        const inst = instances[id];
        if (inst === undefined) return;
        if (inst.defKey !== keys[i]) moved += 1;
        instances[id] = { ...inst, defKey: keys[i]! };
      });
    }
    return { ...state, instances };
  };

  it('chooses the same move when every card it cannot see is a different card', async () => {
    /*
      Every deck at least once, which three fixed pairings did not manage.

      This was three pairs and it passed on **luck**. The bot's search plays a line out with
      `applyAction` on the real state, so anything the engine reveals inside that line it learns —
      and with a Mirko Vosk, Mind Drinker attacking, a simulated mill ("reveal until four lands")
      made the block depend on the acting seat's own shuffle. The leak was reachable on
      `hollow-tide` v `kindle-grove` at seed 4242 the whole time; these three pairings happened not
      to play that game, and adding a single card to `forge-alliance` was enough to turn the third
      one red. A sample that a one-card deck change can flip is not a check.

      Two changes, and the second is the one that works. Pairing the decks so **every one appears**
      is worth having and is *not* enough on its own: tried alone it still passed against the leaking
      bot, because the leak is about 1 decision in 1,900 and seven games are about 800. Widening a
      sample does not make it a check.

      What catches it is naming the game that reproduces it — `hollow-tide` v `kindle-grove` at this
      file's own seed — as a **regression case**, first in the list so a failure says which. That is
      the honest shape: a fixed sample for breadth, a named position for the bug.

      `scripts/measure/hidden-info.mjs` is the exhaustive version, all 156 pairings and 16,804
      decisions asked three ways each, and it belongs in the loop before a release rather than in a
      suite that runs on every change. It read **9** changed decisions before the fix and **0**
      after — and it existed the whole time, which is the other half of the lesson: an instrument
      nobody runs is not a check either.
    */
    const ALL = Object.keys(STARTER_DECKS);
    const pairs: readonly (readonly [string, string])[] = [
      ['hollow-tide', 'kindle-grove'],
      ...ALL.map((deck, i) => [deck, ALL[(i + 1) % ALL.length]!] as const)
        .filter((_, i) => i % 2 === 0),
    ];
    const differences: string[] = [];
    let asked = 0;

    for (const [a, b] of pairs) {
      let s = createGame({
        id: `honest-${a}`, format: 'modern', players: PLAYERS, seed: 4242,
      });
      for (const seat of [0, 1] as const) {
        s = applyAction(s, { type: 'deck:load', by: seat, seat, deckId: seat === 0 ? a : b }, HOST);
      }
      s = applyAction(s, { type: 'game:start', by: 0, firstSeat: 0 }, HOST);
      s = applyAction(s, { type: 'auto:start', by: 0, firstSeat: 0, autoPass: true }, HOST);

      for (let move = 0; move < 1200 && !s.finished; move += 1) {
        // Within the game as well as between games (D1227). See `breathe`.
        if (move % 200 === 0) await breathe();
        const seat = seatToAct(s);
        if (seat === null) break;
        const chosen = botAction(s, seat);
        if (chosen === null) break;
        /*
          A pending question is skipped, because reading a library is what the card asking it is
          for: a scry looks at the top three and a tutor is entitled to the order.
        */
        if (s.pendingChoice === null && s.pendingDecision === null
          && !s.seats.some((row) => row.searching)) {
          asked += 1;
          const other = botAction(scramble(s, seat, move * 31 + 7), seat);
          if (JSON.stringify(other) !== JSON.stringify(chosen)) {
            differences.push(`${a} v ${b} turn ${s.turn} ${s.step}: ${chosen.type}`);
          }
        }
        const before = s.stateVersion;
        s = applyAction(s, chosen, HOST);
        if (s.stateVersion === before) break;
      }
      // For the runner, not the game. See `breathe`.
      await breathe();
    }

    expect(differences).toEqual([]);
    // And the two numbers that stop the assertion above being vacuous.
    expect(asked).toBeGreaterThan(200);
    expect(moved).toBeGreaterThan(10000);
  });

  it('and the leak is really there with the blinding off, which is what makes the zero mean something', () => {
    /*
      The control for the test above, and the reason it is here rather than in a comment: a test that
      asserts "no difference" is worth exactly as much as the proof that a difference was reachable.
      This one plays `hollow-tide` v `kindle-grove` with `blindToShuffle: false` and asserts the bot
      **does** change its mind when the cards it cannot see are dealt out again.

      So the pair reads: with the shuffle hidden the answer is fixed, and with it visible the answer
      moves. If this test ever goes green, the one above has stopped checking anything.

      **Several seeds, stopping at the first that reproduces, and that is a repair.** It was pinned
      to one game — seed 4242, turn 19 — and D249's one-line fix to `chosenNumberIsNothing` made
      Kindle Grove cast a Harnessed Lightning it had been refusing, which diverged that game and
      took the only difference in it with it. A control that a change in play can switch off is a
      control that would have left the whole hidden-information assertion vacuous while reading
      green. What it is entitled to assert is that a leak is **reachable**, not that it is reachable
      in one particular game, so it looks at a handful and stops as soon as it finds one: the usual
      cost is still one game.
    */
    const peeking = { blindToShuffle: false } as const;
    const leaksAt = (seed: number): number => {
      let s = createGame({
        id: `honest-hollow-tide-${seed}`, format: 'modern', players: PLAYERS, seed,
      });
      s = applyAction(s, { type: 'deck:load', by: 0, seat: 0, deckId: 'hollow-tide' }, HOST);
      s = applyAction(s, { type: 'deck:load', by: 1, seat: 1, deckId: 'kindle-grove' }, HOST);
      s = applyAction(s, { type: 'game:start', by: 0, firstSeat: 0 }, HOST);
      s = applyAction(s, { type: 'auto:start', by: 0, firstSeat: 0, autoPass: true }, HOST);
      let differed = 0;
      for (let move = 0; move < 1200 && !s.finished; move += 1) {
        const seat = seatToAct(s);
        if (seat === null) break;
        const chosen = botAction(s, seat, peeking);
        if (chosen === null) break;
        if (s.pendingChoice === null && s.pendingDecision === null
          && !s.seats.some((row) => row.searching)) {
          const other = botAction(scramble(s, seat, move * 31 + 7), seat, peeking);
          if (JSON.stringify(other) !== JSON.stringify(chosen)) differed += 1;
        }
        const before = s.stateVersion;
        s = applyAction(s, chosen, HOST);
        if (s.stateVersion === before) break;
      }
      return differed;
    };

    let differed = 0;
    // 4249 is the one that reproduces today and is tried first, so the usual cost is one game;
    // the rest are there so that the next change to how the bot plays does not silently switch the
    // control off the way D249's did.
    for (const seed of [4249, 4242, 4243, 4244, 4245, 4246, 4247, 4248, 4250, 4251]) {
      differed = leaksAt(seed);
      if (differed > 0) break;
    }
    expect(differed).toBeGreaterThan(0);
  });
});

/**
 * The one term that is about two boards rather than one seat's piles (#241).
 *
 * Every other term in `evaluate` is a sum over one seat — life, hand, library, a value per
 * permanent — and the whole is one seat's total minus the average of the others. A sum of
 * independent piles can say "their board is bigger than mine" and cannot say "their board can
 * attack into mine and mine cannot attack back", which is a fact about the *pairing* and the thing
 * a player reads before swinging with everything. `exposedPower` is that term; these pin its
 * arithmetic.
 *
 * **Isolated by ablation rather than by exporting the function.** `evaluate` at `exposed: 0` minus
 * `evaluate` at `exposed: 1` is exactly the term's contribution, because nothing else in the two
 * calls differs and every other weight keeps its default — so `exposure()` reads it in points of
 * power with no access to the internals. Asserting on the public evaluation is also the stronger
 * claim: it says the term reaches the number the search actually compares.
 *
 * **Both weights are named rather than one of them left to the default**, which matters because
 * the default is 0: D264 measured the term and did not ship it on. Comparing against the default
 * would make every assertion below read zero and pass, which is the vacuous-assertion trap D263
 * caught in this very file.
 *
 * Seat 0 is Ember Rush and seat 1 Verdant Guard, which is `arena`'s default and the reason the
 * boards below are built from those two lists.
 */
/**
 * The cards in hand this seat can actually pay for (#253).
 *
 * `evaluate` prices the hand as a count, so a hand of three castable spells and a hand of three
 * things you cannot pay for score the same. These pin the arithmetic of the term that tells them
 * apart.
 *
 * **Isolated by ablation rather than by exporting the function**, and **both weights named**. The
 * public evaluation is the stronger claim because it says the term reaches the number the search
 * compares; naming both weights is what keeps the arithmetic pinned to the term rather than to
 * whatever the default happens to be. When these were written the term shipped at 0, and leaving a
 * weight implicit would have made every assertion here read zero and pass — D263's
 * vacuous-assertion trap, in the file that caught it. It ships at 1 now (D271) and the same
 * assertions still read in cards, which is the point of naming both ends.
 *
 * Only seat 0 is ever given a hand. `arena` empties both opening hands, so seat 1's count stays 0
 * and `evaluate`'s subtraction of the opponents' average cannot move these numbers.
 *
 * Seat 0 is Ember Rush: Mountains, and red spells costing {R} upwards.
 */
describe('the cards in hand I can actually pay for', () => {
  /** The term's contribution at a weight of one, in cards. */
  const payable = (s: GameState, seat: SeatIndex = 0): number =>
    evaluate(s, seat, { weights: { castable: 1 } }) - evaluate(s, seat, { weights: { castable: 0 } });

  it('is nothing with an empty hand', () => {
    expect(payable(arena({ battlefield: { 0: ['Mountain'] } }))).toBe(0);
  });

  it('is nothing when the hand cannot be paid for at all', () => {
    // A one-drop and no land. The count term scores this hand at one card; this one scores it at
    // nothing, which is the whole point of the pair.
    expect(payable(arena({ hands: { 0: ['Lightning Bolt'] } }))).toBe(0);
  });

  it('counts a spell the lands can pay for', () => {
    expect(payable(arena({ hands: { 0: ['Lightning Bolt'] }, battlefield: { 0: ['Mountain'] } }))).toBe(1);
  });

  it('separates two hands the count term cannot tell apart', () => {
    /*
      The hypothesis in one assertion. Both hands hold two cards and one Mountain, so the `hand`
      term gives them the same score; one of them can actually do something this turn.
    */
    const board = { battlefield: { 0: ['Mountain'] } };
    const usable = arena({ ...board, hands: { 0: ['Lightning Bolt', 'Shock'] } });
    const stuck = arena({ ...board, hands: { 0: ['Hill Giant', 'Fireball'] } });
    expect(ids(usable, 0, 'hand')).toHaveLength(2);
    expect(ids(stuck, 0, 'hand')).toHaveLength(2);
    expect(payable(usable)).toBe(2);
    expect(payable(stuck)).toBe(1);
  });

  it('does not count a land in hand', () => {
    // A land is not a spell you pay for, the land drop is once a turn rather than a function of
    // mana, and lands on the battlefield are already their own term.
    expect(payable(arena({ hands: { 0: ['Mountain'] }, battlefield: { 0: ['Mountain'] } }))).toBe(0);
  });

  it('reads a tapped land as mana it does not have', () => {
    const board = arena({ hands: { 0: ['Lightning Bolt'] }, battlefield: { 0: ['Mountain'] } });
    expect(payable(board)).toBe(1);
    const land = find(board, 0, 'battlefield', 'Mountain');
    const tapped = applyAction(board, { type: 'card:tap', by: 0, card: land, tapped: true }, HOST);
    expect(payable(tapped)).toBe(0);
  });

  it('is on at one by default, and this fails if that changes', () => {
    /*
      The guard, pointed the other way round now that the term is on (D271). It shipped at zero and
      three disjoint seed sets earned the one -- 479-454, 469-465, 471-462 -- so the shipped
      evaluation must equal the explicit weight of one and differ from the ablation. If somebody
      changes the number without re-measuring, this is what says so.
    */
    const board = arena({ hands: { 0: ['Lightning Bolt'] }, battlefield: { 0: ['Mountain'] } });
    expect(evaluate(board, 0)).toBe(evaluate(board, 0, { weights: { castable: 1 } }));
    expect(evaluate(board, 0)).not.toBe(evaluate(board, 0, { weights: { castable: 0 } }));
  });
});

describe('the power opposite me that nothing of mine can block', () => {
  /** The term's contribution at a weight of one, in points of power. */
  const exposure = (s: GameState, seat: SeatIndex = 0): number =>
    evaluate(s, seat, { weights: { exposed: 0 } }) - evaluate(s, seat, { weights: { exposed: 1 } });

  const tapFor = (s: GameState, seat: SeatIndex, id: string): GameState =>
    applyAction(s, { type: 'card:tap', by: seat, card: id, tapped: true }, HOST);

  it('is nothing when there is no creature opposite', () => {
    expect(exposure(arena({ battlefield: { 0: ['Hill Giant'], 1: ['Forest'] } }))).toBe(0);
  });

  it('is nothing when an untapped creature of mine can legally block it', () => {
    // Their 2/2 against my 3/3: the damage can be stopped, so none of it is exposed. A block that
    // *loses* the blocker still answers the attack — what it costs is the creature terms' business
    // and the combat heuristics', and pricing it here as well would charge one fact twice.
    expect(exposure(arena({ battlefield: { 0: ['Hill Giant'], 1: ['Grizzly Bears'] } }))).toBe(0);
  });

  it('is their whole power when my only blocker is tapped', () => {
    /*
      **The asymmetry the term exists for.** My creatures untap in *my* untap step, which comes
      after their turn — so a creature I tapped this turn, by attacking with it or by paying a cost
      with it, cannot block on theirs. Before this term, tapping out and swinging with the whole
      board cost the evaluation nothing.
    */
    const board = arena({ battlefield: { 0: ['Hill Giant'], 1: ['Grizzly Bears'] } });
    expect(exposure(tapFor(board, 0, find(board, 0, 'battlefield', 'Hill Giant')))).toBe(2);
  });

  it('counts their tapped creatures anyway, because they untap before they attack', () => {
    // The mirror of the test above and the other half of the same choice about *when* the question
    // is asked: tapped is a fact about now, and the attack being priced is on their next turn.
    const board = arena({ battlefield: { 0: ['Mountain'], 1: ['Grizzly Bears'] } });
    expect(exposure(board)).toBe(2);
    expect(exposure(tapFor(board, 1, find(board, 1, 'battlefield', 'Grizzly Bears')))).toBe(2);
  });

  it('asks the engine about evasion instead of comparing power', () => {
    // A ground 3/3 cannot stop a 4/4 flier, and no amount of power and toughness says so. The term
    // calls `canBlock`, which carries flying, reach, Walls, protection, "can't be blocked" and
    // landwalk — the same lesson as D144's contextual-keyword term: evasion is worth what the
    // board opposite it makes it worth.
    expect(exposure(arena({ battlefield: { 0: ['Hill Giant'], 1: ['Serra Angel'] } }))).toBe(4);
  });

  it('and reach answers a flier, where a bigger ground creature does not', () => {
    // Decks swapped, so the reaching creature is mine and the dragon theirs. A 2/4 Spider stops a
    // 5/5 Shivan Dragon and a 2/2 Bear does not, which is the whole of the claim.
    const swapped = { decks: { 0: 'verdant-guard', 1: 'ember-rush' } };
    expect(exposure(arena({
      ...swapped, battlefield: { 0: ['Giant Spider'], 1: ['Shivan Dragon'] },
    }))).toBe(0);
    expect(exposure(arena({
      ...swapped, battlefield: { 0: ['Grizzly Bears'], 1: ['Shivan Dragon'] },
    }))).toBe(5);
  });

  it('spends each blocker once, so a second attacker gets through', () => {
    // One blocker against their 2/2 and 1/1. Biggest attacker first: the Bears take my Hill Giant
    // and the Traveler is unanswered. Greedy and deliberately so — the optimal assignment is a
    // bipartite matching and this is called at every node of a search.
    expect(exposure(arena({
      battlefield: { 0: ['Hill Giant'], 1: ['Grizzly Bears', 'Doomed Traveler'] },
    }))).toBe(1);
  });

  it('gives the biggest attacker the cheapest blocker, so a coverable board reads as covered', () => {
    /*
      Two blockers against their 3/3 and 2/2, all four on the ground. Blockers are sorted ascending
      by `creatureValue` and spent in that order, so my 2/2 Marauder answers their Courser and my
      3/3 Hill Giant is still free for their Bears. Spending the big body first would leave the
      2/2 attacker counted as unanswered on a board that answers everything.
    */
    expect(exposure(arena({
      battlefield: {
        0: ['Hill Giant', 'Borderland Marauder'],
        1: ['Centaur Courser', 'Grizzly Bears'],
      },
    }))).toBe(0);
  });

  /*
    Three tests for the pod, where the question "can this be blocked" stops being one question
    (#264). Seats 1, 2 and 3 are on Verdant Guard so each of them can field a Bear; seat 0 keeps
    Ember Rush and its Hill Giant.
  */

  it('lets the same blocker answer each opponent, because blocking does not tap it', () => {
    /*
      **The pooled-blocker bug, and the rules fact that settles it.** Nothing taps a creature for
      blocking, and a creature untaps only in its own controller's untap step (CR 502.1) — which
      for me is after all three of their turns. So my untapped 3/3 blocks seat 1's Bear on seat 1's
      turn, seat 2's Bear on seat 2's turn, and seat 3's on seat 3's: one blocker, three turns,
      nothing unanswered.

      The first version of this term kept **one** spent-blocker set across the whole table, so the
      Giant answered the first Bear and the other two read as unanswered — 4 points of exposure on
      a board that loses no life. That is where the term's pod pathology came from (D280): a seat
      that reads three times the pressure it faces declines to tap its blockers, and a pod full of
      bots that will not attack takes twice the moves for no win rate.
    */
    expect(exposure(arena({
      format: 'pod', seats: 4, turn: 3,
      decks: { 1: 'verdant-guard', 2: 'verdant-guard', 3: 'verdant-guard' },
      battlefield: {
        0: ['Hill Giant'], 1: ['Grizzly Bears'], 2: ['Grizzly Bears'], 3: ['Grizzly Bears'],
      },
    }))).toBe(0);
  });

  it('still spends a blocker once within one opponent\'s turn', () => {
    /*
      The other half of the same invariant, and the one a careless fix breaks. Blockers refresh
      between **opponents**, not between attackers: seat 1 sends a 3/3 and a 2/2 into my one 3/3,
      and only one of them can be blocked.

      So seat 1 is worth 2 points here, seat 2's lone Bear is worth nothing — the Giant is
      available again on seat 2's turn — and the total is 2. The pooled version answered 4: the
      Courser took the only blocker and both Bears, on two different turns, read as unanswered.
    */
    expect(exposure(arena({
      format: 'pod', seats: 4, turn: 3,
      decks: { 1: 'verdant-guard', 2: 'verdant-guard', 3: 'verdant-guard' },
      battlefield: {
        0: ['Hill Giant'], 1: ['Centaur Courser', 'Grizzly Bears'], 2: ['Grizzly Bears'],
      },
    }))).toBe(2);
  });

  it('adds the opponents up rather than taking the worst of them', () => {
    /*
      Three Bears, no blocker, and the answer is 6 and not 2. Each of them attacks once before my
      next turn, so a cycle of their turns costs six life, and the sum is the quantity a seat
      actually loses.

      Worth pinning because the alternative was proposed and refuted (#259, D279): a *minimum*
      per-opponent clock reads nothing on a board where damage lands every turn, since no single
      opponent kills me on their own. The max has the same fault in a smaller way. This term is
      about a quantity of damage, and damage from three seats adds.
    */
    expect(exposure(arena({
      format: 'pod', seats: 4, turn: 3,
      decks: { 1: 'verdant-guard', 2: 'verdant-guard', 3: 'verdant-guard' },
      battlefield: {
        0: ['Mountain'], 1: ['Grizzly Bears'], 2: ['Grizzly Bears'], 3: ['Grizzly Bears'],
      },
    }))).toBe(6);
  });

  it('still charges the full table for tapping a blocker, which is why the fix rescued nothing', () => {
    /*
      **The arithmetic that explains a negative result** (#264, D282). D280 named the pooled blocker
      pool as the reason the clock form of this term makes a pod bot passive, and predicted that
      fixing it would make the caution comparable across formats. It did not: re-run on the fixed
      build, the same 851 pod declarations gave 351 declines against the pooled build's 358 — seven
      of 851.

      This is why. The term's effect on an attack is not its *level* but what it charges for tapping
      a blocker, and the fix moves those two in opposite directions. D280's own example, three
      opponents holding two 2/2s each against my two blockers:

      | | blockers untapped | blockers tapped (I attacked) | charged for attacking |
      | --- | --- | --- | --- |
      | pooled | 8 | 12 | 4 |
      | per opponent | **0** | 12 | **12** |

      The level falls from 8 to 0, which is the bug fixed and the honest reading of a board that
      loses no life. The price of swinging with them **triples**, from 4 to 12 — because each of
      those blockers was answering an attacker at every opponent's turn, and tapping them lets all
      six through. So the term has *more* reason to hold back after the fix, not less, and the
      measurement landing within seven declarations of the old one is the two effects roughly
      cancelling.

      The 8 and the 4 were measured rather than reasoned: the first draft of this comment guessed
      the pooled level at 4, and hoisting the `spent` set back out of the loop for one run said 8.
      Six 2/2s against two blockers is two blocked and **four** unanswered, which is four creatures
      and eight power — D280 wrote it as "four unanswerable" and that was four creatures.
    */
    const board = arena({
      format: 'pod', seats: 4, turn: 3,
      decks: { 1: 'verdant-guard', 2: 'verdant-guard', 3: 'verdant-guard' },
      battlefield: {
        0: ['Hill Giant', 'Borderland Marauder'],
        1: ['Grizzly Bears', 'Topan Freeblade'],
        2: ['Grizzly Bears', 'Topan Freeblade'],
        3: ['Grizzly Bears', 'Topan Freeblade'],
      },
    });
    expect(exposure(board)).toBe(0);
    let swung = tapFor(board, 0, find(board, 0, 'battlefield', 'Hill Giant'));
    swung = tapFor(swung, 0, find(swung, 0, 'battlefield', 'Borderland Marauder'));
    expect(exposure(swung)).toBe(12);
  });

  it('is a cost, not a bonus', () => {
    // The sign, asserted on the public evaluation rather than inferred from the helper above.
    const safe = arena({ battlefield: { 0: ['Hill Giant'], 1: ['Grizzly Bears'] } });
    const tappedOut = tapFor(safe, 0, find(safe, 0, 'battlefield', 'Hill Giant'));
    const w = { weights: { exposed: 1 } };
    expect(evaluate(tappedOut, 0, w)).toBeLessThan(evaluate(safe, 0, w));
  });

  it('contributes nothing at the weight the bot actually ships with', () => {
    /*
      The default, asserted so that "it is off" is a tested fact rather than a line in a comment.
      D264 measured this term three ways — 1.5% of decisions changed, the field win rate level
      across three seed sets with the sign disagreeing, and no reduction in the fatal crack-backs
      it was written to prevent — and left it at zero. If somebody turns it on, this test is the
      one that fails and sends them to that entry.
    */
    const board = arena({ battlefield: { 0: ['Hill Giant'], 1: ['Serra Angel'] } });
    const tappedOut = tapFor(board, 0, find(board, 0, 'battlefield', 'Hill Giant'));
    expect(evaluate(tappedOut, 0)).toBe(evaluate(tappedOut, 0, { weights: { exposed: 0 } }));
  });
});

/**
 * The same board, read as a clock (#258).
 *
 * The block above prices unanswerable incoming power **linearly**, and D264 measured that flat three
 * ways and left it at zero. These pin the arithmetic of the two shapes that say the linear reading
 * was the problem rather than the information: *eight power is three turns at twenty life and one
 * turn at seven*, and the term above scores those identically.
 *
 * Isolated by ablation with **both weights named**, for the reason the castable block gives: the
 * public evaluation is the stronger claim, and leaning on a default of zero would make every
 * assertion here read zero and pass (D263).
 *
 * `clockRate` is signed like `exposure` above — bigger is worse. `clockTurns` is signed the other
 * way, because more turns left is better, and that is what the engine's `pressure` subtraction says
 * too.
 */
describe('how many turns this board leaves me', () => {
  /** Their power scaled by how little life is left. At full life, exactly `exposed`. */
  const rate = (s: GameState, seat: SeatIndex = 0): number =>
    evaluate(s, seat, { weights: { clockRate: 0 } }) - evaluate(s, seat, { weights: { clockRate: 1 } });
  /** Their turns before this seat is dead, capped. */
  const turns = (s: GameState, seat: SeatIndex = 0): number =>
    evaluate(s, seat, { weights: { clockTurns: 1 } }) - evaluate(s, seat, { weights: { clockTurns: 0 } });
  /** The same linear term the block above measures, for the one identity worth asserting. */
  const exposure = (s: GameState, seat: SeatIndex = 0): number =>
    evaluate(s, seat, { weights: { exposed: 0 } }) - evaluate(s, seat, { weights: { exposed: 1 } });
  /** The clock per cycle of their turns: `rate` with the divisor taken out (#268). */
  const cycle = (s: GameState, seat: SeatIndex = 0): number =>
    evaluate(s, seat, { weights: { clockCycle: 0 } }) - evaluate(s, seat, { weights: { clockCycle: 1 } });

  const tapFor = (s: GameState, seat: SeatIndex, id: string): GameState =>
    applyAction(s, { type: 'card:tap', by: seat, card: id, tapped: true }, HOST);
  const spend = (s: GameState, seat: SeatIndex, n: number): GameState =>
    applyAction(s, { type: 'life:adjust', by: 0, seat, delta: -n }, HOST);

  it('reads the cap when nothing can attack me', () => {
    // Not Infinity, which is what the cap is for: an empty board opposite has to be a number the
    // search can compare, and "six or more turns" is the honest reading of it.
    expect(turns(arena({ battlefield: { 0: ['Hill Giant'], 1: ['Forest'] } }))).toBe(6);
  });

  it('reads the cap when the attack can be blocked, same as an empty board', () => {
    // Their 2/2 against my untapped 3/3. `exposedPower` answers 0, so there is no clock, and the
    // clock agrees with the term above about that.
    const board = arena({ battlefield: { 0: ['Hill Giant'], 1: ['Grizzly Bears'] } });
    expect(exposure(board)).toBe(0);
    expect(turns(board)).toBe(6);
  });

  it('still reads the cap for a 2/2 getting through, because twenty life is ten turns', () => {
    /*
      The cap deciding something, and worth asserting rather than leaving implicit: a 2/2 chipping
      at a seat on 20 needs ten turns, which is not pressure, and the term says so by reading the
      same 6 an empty board reads. **This is the term declining to have an opinion**, which is the
      behaviour that keeps it quiet in the early game where D244 found the function already fine.
    */
    const board = arena({ battlefield: { 0: ['Hill Giant'], 1: ['Grizzly Bears'] } });
    const tappedOut = tapFor(board, 0, find(board, 0, 'battlefield', 'Hill Giant'));
    expect(exposure(tappedOut)).toBe(2);
    expect(turns(tappedOut)).toBe(6);
  });

  it('counts the turns once the board is big enough to matter', () => {
    // A 4/4 flier against a ground blocker: 4 through, 20 life, five of their turns.
    expect(turns(arena({ battlefield: { 0: ['Hill Giant'], 1: ['Serra Angel'] } }))).toBe(5);
  });

  it('is the same board and a different answer when the life total is low', () => {
    /*
      **The hypothesis in one assertion.** Both of these have the identical 4 power coming in and
      nothing that can block it, so the linear term scores them the same — and one of them is two
      turns from dead. This is the thing `exposed` structurally cannot say.
    */
    const board = arena({ battlefield: { 0: ['Hill Giant'], 1: ['Serra Angel'] } });
    const low = spend(board, 0, 12);
    expect(exposure(board)).toBe(exposure(low));
    expect(turns(board)).toBe(5);
    expect(turns(low)).toBe(2);
  });

  it('rounds up, because a turn that does not quite kill me is still a turn I get', () => {
    // 4 power into 9 life is three turns, not 2.25: they hit for 4, 4 and 1.
    const board = arena({ battlefield: { 0: ['Hill Giant'], 1: ['Serra Angel'] } });
    expect(turns(spend(board, 0, 11))).toBe(3);
  });

  it('is exactly the linear term at full life, which is what makes the two comparable', () => {
    /*
      The identity the rate form is built around (#258). At starting life the scale is 1, so
      `clockRate` at a weight of one *is* D264's term at a weight of one — the same number, not a
      near relative. Everything that follows from turning it on is therefore attributable to the
      scaling and nothing else.
    */
    const board = arena({ battlefield: { 0: ['Hill Giant'], 1: ['Serra Angel'] } });
    const tappedOut = tapFor(board, 0, find(board, 0, 'battlefield', 'Hill Giant'));
    for (const s of [board, tappedOut]) expect(rate(s)).toBeCloseTo(exposure(s), 10);
  });

  it('doubles when half the life is gone', () => {
    // 4 power at 10 life: twice as frightening as the same 4 power at 20, which is the whole claim.
    const board = arena({ battlefield: { 0: ['Hill Giant'], 1: ['Serra Angel'] } });
    expect(rate(board)).toBeCloseTo(4, 10);
    expect(rate(spend(board, 0, 10))).toBeCloseTo(8, 10);
  });

  it('takes its scale from the format, so a pod reads against forty rather than twenty', () => {
    /*
      A Commander seat starts at 40, so the same board is half as urgent there — and a literal 20 in
      the term would have made every pod position read twice the pressure it has. The scale comes
      from `getFormat(state.format).startingLife`.
    */
    const pod = arena({
      format: 'pod', seats: 4, turn: 3,
      battlefield: { 0: ['Hill Giant'], 1: ['Serra Angel'] },
    });
    expect(exposure(pod)).toBe(4);
    /*
      Two scalings, and the second one is what makes the term usable at four seats at all (D276).
      The 40 life halves it against a duel's 20, and the **three** opponents divide it again, because
      `exposedPower` sums the whole table's attackers while `life` is one seat's. So the same 4 power
      reads 4 / 3 here rather than 4 — a third of a duel's pressure per opponent, which is what a
      weight calibrated in a duel means.

      Without this division the term read three times the pressure in a pod, the bot stopped tapping
      its blockers, and a pod took twice the moves for no win rate.
    */
    expect(rate(pod)).toBeCloseTo(4 / 3, 10);
    // And the turns form reads the cap at 40 life against 4 power, where 20 life read five. It is
    // not divided: a count of turns is already per-seat, which is the point of the integer form.
    expect(turns(pod)).toBe(6);
  });

  /*
    The third shape: the same clock per **cycle** of their turns rather than per turn of theirs
    (#268, D286). `clockRate` divides by the opponents the table started with, and after #264 the
    arithmetic turned against that divisor — nine unanswerable power a cycle kills on the same turn
    whether it comes from one seat or three, so dividing by three reads a third of the pressure. This
    is the undivided form, and these pin that it is the same term in a duel and three times it in a
    pod.
  */

  it('is exactly the linear term at full life in a duel, like the divided form', () => {
    // Two seats, so the divisor is one and the two clock shapes agree; full life, so the urgency
    // scaling is one and both agree with D264's quantity. One board, three terms, one number — which
    // is what makes the family comparable rather than three unrelated readings.
    const board = arena({ battlefield: { 0: ['Mountain'], 1: ['Serra Angel'] }, turn: 3 });
    expect(exposure(board)).toBe(4);
    expect(cycle(board)).toBeCloseTo(4, 10);
    expect(cycle(board)).toBeCloseTo(rate(board), 10);
  });

  it('doubles when half the life is gone, like the divided form', () => {
    const board = arena({ battlefield: { 0: ['Mountain'], 1: ['Serra Angel'] }, turn: 3 });
    expect(cycle(spend(board, 0, 10))).toBeCloseTo(8, 10);
  });

  it('is three times the divided form in a pod, which is the whole of the difference', () => {
    /*
      The same 4 power at four seats. `rate` reads 4/3 — a third of a duel's pressure per opponent,
      the scale a duel-calibrated weight was calibrated in. `cycle` reads 4 × 40/40 = 4: what the
      cycle actually costs, undivided.

      40 life rather than 20 halves both against a duel, so the comparison here is between the two
      shapes at four seats rather than against the duel numbers above.
    */
    const pod = arena({
      format: 'pod', seats: 4, turn: 3,
      battlefield: { 0: ['Hill Giant'], 1: ['Serra Angel'] },
    });
    expect(exposure(pod)).toBe(4);
    expect(rate(pod)).toBeCloseTo(4 / 3, 10);
    expect(cycle(pod)).toBeCloseTo(4, 10);
    expect(cycle(pod)).toBeCloseTo(rate(pod) * 3, 10);
  });

  it('is a cost, not a bonus, and ships off', () => {
    const board = arena({ battlefield: { 0: ['Mountain'], 1: ['Serra Angel'] }, turn: 3 });
    const w = { weights: { clockCycle: 1 } };
    expect(evaluate(board, 0, w)).toBeLessThan(evaluate(board, 0, { weights: { clockCycle: 0 } }));
    // The guard. It has never been measured — the arithmetic favours its shape and that is exactly
    // what `exposed` and `clockRate` both had before a win rate said otherwise.
    expect(evaluate(board, 0)).toBe(evaluate(board, 0, { weights: { clockCycle: 0 } }));
    expect(evaluate(board, 0)).not.toBe(evaluate(board, 0, w));
  });

  it('both ship off, and this fails if either default moves', () => {
    /*
      The guard, and it has been turned around twice in one day, which is the record worth keeping
      (D275). `clockRate` **won** its three disjoint seed sets in a duel — 470-462, 480-454,
      471-462, +1.5 points — and was shipped on for about twenty minutes, until the four-seat
      instrument said the same change makes a pod take **twice the moves and 45% more turns**. A
      term that wins a duel and doubles a pod has not earned a global default, so both forms are
      back at zero pending the pod's own win rate.

      Whoever turns one on gets sent to the comments on `CLOCK_RATE` and `CLOCK_TURNS` by this
      failing, which is where both halves of that are written down.
    */
    const board = arena({ battlefield: { 0: ['Hill Giant'], 1: ['Serra Angel'] } });
    expect(evaluate(board, 0)).toBe(evaluate(board, 0, { weights: { clockRate: 0 } }));
    expect(evaluate(board, 0)).toBe(evaluate(board, 0, { weights: { clockTurns: 0 } }));
    expect(evaluate(board, 0)).not.toBe(evaluate(board, 0, { weights: { clockRate: 1 } }));
    expect(evaluate(board, 0)).not.toBe(evaluate(board, 0, { weights: { clockTurns: 1 } }));
  });
});

describe('an offered cast of an {X} spell (D460)', () => {
  /*
    The engine offered a play it then refused, and `playout.test.ts`'s own invariant — "never offers
    a play it then refuses", two tests, two and four seats — could not see it.

    `legalActions` offers `xMax` whenever the cost **being paid** has an {X} in it, which for a
    miracle'd `{X}{R}` is a number. `autoActions` refused any `offered` cast carrying an X at all,
    on CR 107.3b — X is nought in a cost that is not being paid — without asking whether a cost was
    being paid. Miracle and madness pay one. The bot took the X it was offered and the engine threw.

    **Why the invariant held for months.** Those games are played with the thirteen built-in decks,
    whose two miracle cards cost `{R}` and `{W}` — no {X} anywhere near the mechanic. It took
    `corpus-decks.mjs POD=1`, four singleton 100-card Commander decks drawn from 28,542 real cards,
    to put the two together: **3 of its first 100 pods died**, all three on Bonfire of the Damned,
    miracle `{X}{R}` (seeds 20050, 20068, 20075). An invariant is only as broad as the decks it is
    asserted over, which is the general lesson and the reason the pod arm exists.

    The offer is set in the state rather than earned off a real miracle, which keeps the test honest
    in a way a fixture card would not: nothing here invents printed text. Fireball is the pool's own
    `{X}{R}` sorcery, and the two offers below differ only in the one field the rule turns on.
  */
  const withOffer = (cost: string, lands: number): { state: GameState; card: string } => {
    const board = arena({
      hands: { 0: ['Fireball'] },
      battlefield: { 0: Array(lands).fill('Mountain') },
      turn: 3,
    });
    const card = find(board, 0, 'hand', 'Fireball');
    return {
      state: {
        ...board,
        pendingOfferedCast: {
          seat: 0, card, source: card, stays: true,
          ...(cost === '' ? {} : { cost }),
          prompt: cost === '' ? 'Cast Fireball for free?' : `Cast Fireball for ${cost}?`,
        },
      },
      card,
    };
  };

  it('offers an X on an offer that pays a cost, and charges it', () => {
    const { state, card } = withOffer('{X}{R}', 8);
    const play = legalActions(state, 0).plays.find((p) => p.card === card && p.offered === true);
    expect(play, 'the offered cast is not on the list at all').toBeDefined();
    // Eight Mountains, one of them paying the {R}: X may be seven, which is the number the bot took
    // and the engine refused before this fix.
    expect(play!.xMax).toBe(7);
    const cast = applyAction(state, {
      type: 'auto:cast', by: 0, card, offered: true, x: play!.xMax!,
      targets: [{ kind: 'player', seat: 1 }],
    }, HOST);
    expect(cast.pendingOfferedCast).toBeNull();
    // Every Mountain is tapped, so the X really was paid rather than waved through.
    expect(ids(cast, 0, 'battlefield').filter((id) => cast.instances[id]!.tapped)).toHaveLength(8);
    // And resolving it deals that X, which is what makes the X mean anything.
    const resolved = passBoth(cast);
    expect(life(resolved, 1)).toBe(life(state, 1) - 7);
  });

  it('refuses an X on an offer that pays nothing, and never offers one', () => {
    /*
      The other half, and the rule this keeps: a cascade hit is cast **without paying its mana
      cost**, so X is nought (CR 107.3b). `legalActions` already agrees — the cost being paid is
      empty, so there is no {X} in it to offer — and the engine's refusal is what makes a crafted
      action carrying one fail rather than buy a Fireball for seven off an empty board.
    */
    const { state, card } = withOffer('', 8);
    const play = legalActions(state, 0).plays.find((p) => p.card === card && p.offered === true);
    expect(play?.xMax).toBeUndefined();
    expect(() => applyAction(state, {
      type: 'auto:cast', by: 0, card, offered: true, x: 3,
      targets: [{ kind: 'player', seat: 1 }],
    }, HOST)).toThrow(/X is 0 when a spell is cast without paying its mana cost/);
    // And with no X it is a free Fireball for nothing, which is exactly what a cascade hit is.
    const cast = applyAction(state, {
      type: 'auto:cast', by: 0, card, offered: true, targets: [{ kind: 'player', seat: 1 }],
    }, HOST);
    expect(ids(cast, 0, 'battlefield').filter((id) => cast.instances[id]!.tapped)).toHaveLength(0);
  });

  it('still offers X on the same card cast for its real cost', () => {
    /*
      So the fix cannot be "never offer X on an offered cast", which was the first attempt. With no
      offer in the state Fireball is an ordinary {X}{R} cast and `xMax` is what tells the player how
      big it can be. In a main phase, because Fireball is a sorcery and the board `arena` hands over
      starts in the upkeep — where it is correctly not castable at all.
    */
    const board = advanceTo(
      arena({ hands: { 0: ['Fireball'] }, battlefield: { 0: Array(8).fill('Mountain') }, turn: 3 }),
      'precombat-main',
    );
    const card = find(board, 0, 'hand', 'Fireball');
    const play = legalActions(board, 0).plays.find((p) => p.card === card);
    expect(play?.offered).toBeUndefined();
    expect(play?.xMax).toBe(7);
  });
});

describe('the free ability activated again while its first copy is still on the stack', () => {
  /*
    The fifteenth "spent on nothing" rule, and the third about a loop rather than a card. See
    `freeActivationAlreadyPending`.

    Found by `corpus-decks.mjs` on `SEED0=36401`, two games of forty, each 2000 moves of
    `auto:activate` in one precombat main phase:

      Blinking Spirit     {3}{W} 2/2  "{0}: Return Blinking Spirit to its owner's hand."
      Flowstone Hellion   {4}{R} 3/3  "Haste / {0}: Flowstone Hellion gets +1/-1 until end of turn."

    **Both effects are right**, which is what makes this a bot rule and not an engine fix. Probed
    one activation at a time, the Spirit reaches its owner's hand and the Hellion dies on the third
    activation with its toughness at nought — neither card could spin if anything ever resolved.
    The bot does not pass priority, so nothing resolves, so the board the second activation is
    judged against is the board the first was judged against, and the stack ends 2000 deep.

    Two tests per card, and the pair is the whole point: the first activation has to survive, or the
    rule is "never press a free button" and the cards stop working.
  */
  const freeButtons = customDeck({
    id: 'free-buttons',
    name: 'Free Buttons',
    entries: [
      { name: 'Blinking Spirit', count: 2 },
      { name: 'Flowstone Hellion', count: 2 },
      { name: 'Merfolk Coralsmith', count: 2 },
      { name: 'Plains', count: 18 },
      { name: 'Mountain', count: 18 },
      { name: 'Island', count: 18 },
    ],
    data: [
      {
        name: 'Blinking Spirit', type_line: 'Creature — Spirit', mana_cost: '{3}{W}', cmc: 4,
        colors: ['W'], layout: 'normal', power: '2', toughness: '2',
        oracle_text: "{0}: Return Blinking Spirit to its owner's hand.",
      },
      {
        name: 'Flowstone Hellion', type_line: 'Creature — Hellion Beast', mana_cost: '{4}{R}',
        cmc: 5, colors: ['R'], layout: 'normal', power: '3', toughness: '3',
        oracle_text: 'Haste\n{0}: Flowstone Hellion gets +1/-1 until end of turn.',
      },
      {
        name: 'Merfolk Coralsmith', type_line: 'Creature — Merfolk', mana_cost: '{2}{U}', cmc: 3,
        colors: ['U'], layout: 'normal', power: '2', toughness: '3',
        oracle_text: '{1}: Merfolk Coralsmith gets +1/-1 until end of turn.\n'
          + 'When Merfolk Coralsmith dies, scry 2.',
      },
    ] as never[],
  }).deck;

  /** Seat 0 in its own main phase with `names` on the battlefield and an empty hand. */
  const board = (
    names: string | readonly string[],
    lands: readonly string[] = ['Plains', 'Mountain'],
  ): GameState => {
    let s = advanceTo(arena({
      decks: { 0: 'free-buttons', 1: 'tidal-mind' },
      deckSpecs: { 'free-buttons': freeButtons },
      battlefield: { 0: [...(typeof names === 'string' ? [names] : names), ...lands], 1: [] },
      turn: 4, firstSeat: 0, autoPass: true,
    }), 'precombat-main');
    // Emptied, so no cast can be what the search prefers and the free button is the play on offer.
    for (const id of [...ids(s, 0, 'hand')]) {
      s = apply(s, { type: 'card:move', by: 0, card: id, toZone: 'library', position: 'bottom' });
    }
    return s;
  };

  /** The same board with one copy of `card`'s ability already waiting to resolve. */
  const withOnePending = (s: GameState, card: string): GameState =>
    apply(s, { type: 'auto:activate', by: 0, card, abilityIndex: 0 });

  it('presses the Hellion once', () => {
    /*
      The control. +1/-1 is a real pump to `evaluate` — power is material and the toughness it
      costs is not — so this is the activation the search wants, and it should have it. A rule that
      refused every free activation would pass the next test and fail this one.
    */
    const s = board('Flowstone Hellion');
    const hellion = find(s, 0, 'battlefield', 'Flowstone Hellion');
    const action = botAction(s, 0);
    expect(action?.type).toBe('auto:activate');
    expect(action?.type === 'auto:activate' ? action.card : null).toBe(hellion);
  });

  it('and not twice, because the first +1/-1 has not resolved yet', () => {
    /*
      The loop, in the position it loops from. Nothing about the board has changed — the Hellion is
      still a 3/3, because layer 7 cannot see an ability on the stack — so the rule above says yes
      again and would go on saying it. Asking the stack is what makes the second answer different
      from the first.
    */
    const s = board('Flowstone Hellion');
    const hellion = find(s, 0, 'battlefield', 'Flowstone Hellion');
    const pending = withOnePending(s, hellion);
    const action = botAction(pending, 0);
    expect(action?.type === 'auto:activate' ? action.card : null).not.toBe(hellion);
  });

  it('and still presses a different creature\'s free button while that one waits', () => {
    /*
      **The rule has to ask about this ability's own copy, not about the stack being busy.** The
      first break run found that out: widened to "refuse a free activation whenever anything at all
      is pending", every test above still passed, because in each of them the only thing on the
      stack *was* the ability in question. So this row exists — the Hellion's pump waiting, and the
      Spirit's own button still worth pressing, because nothing about it has been done yet.

      Recorded rather than quietly patched, because a break that nothing catches is a test suite
      that does not pin the shape it is supposed to pin.
    */
    const s = board(['Flowstone Hellion', 'Blinking Spirit']);
    const hellion = find(s, 0, 'battlefield', 'Flowstone Hellion');
    const spirit = find(s, 0, 'battlefield', 'Blinking Spirit');
    const action = botAction(withOnePending(s, hellion), 0);
    expect(action?.type).toBe('auto:activate');
    expect(action?.type === 'auto:activate' ? action.card : null).toBe(spirit);
  });

  it('but presses a Merfolk Coralsmith twice, because {1} is a cost and bounds it', () => {
    /*
      **The too-wide direction, and the reason the rule asks whether the cost is nothing.** The
      Coralsmith prints the Hellion's clause word for word at {1} instead of {0}, so if the rule
      were "never repeat an activation already on the stack" this would be refused too — and the
      refusal would be wrong, because the mana runs out on its own. Three Islands is three
      activations and then the question stops being asked, which is what a cost is for.

      `untapBoughtSomething`'s docblock makes the same point about a Gelectrode pinging twice in a
      step: repeating yourself is not the defect.
    */
    const s = board('Merfolk Coralsmith', ['Island', 'Island', 'Island']);
    const smith = find(s, 0, 'battlefield', 'Merfolk Coralsmith');
    const first = botAction(s, 0);
    expect(first?.type === 'auto:activate' ? first.card : null).toBe(smith);
    const second = botAction(withOnePending(s, smith), 0);
    expect(second?.type === 'auto:activate' ? second.card : null).toBe(smith);
  });

  it('presses the Spirit once', () => {
    // The second card's control, and a different effect entirely: this one leaves the battlefield.
    const s = board('Blinking Spirit');
    const spirit = find(s, 0, 'battlefield', 'Blinking Spirit');
    const action = botAction(s, 0);
    expect(action?.type).toBe('auto:activate');
    expect(action?.type === 'auto:activate' ? action.card : null).toBe(spirit);
  });

  it('and not twice, because the first return has not resolved yet', () => {
    /*
      The sharper half of the pair: a second "return this to its owner's hand" is not merely worth
      nothing, it is meaningless — the card can only be in one place. The permanent is still on the
      battlefield while the first copy waits, so every board-reading rule in the family says the
      activation is available, and only the stack says it has already been made.
    */
    const s = board('Blinking Spirit');
    const spirit = find(s, 0, 'battlefield', 'Blinking Spirit');
    const pending = withOnePending(s, spirit);
    const action = botAction(pending, 0);
    expect(action?.type === 'auto:activate' ? action.card : null).not.toBe(spirit);
  });
});
