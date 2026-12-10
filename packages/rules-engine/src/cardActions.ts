/**
 * The card half of the reducer: physical moves at the table.
 *
 * Every case here asks only whether a move is *physically coherent* — the card exists, the zone
 * exists, the seat is allowed to touch it — never whether it is legal by the rules of Magic. That is
 * the deliberate choice explained in `cards.ts`: it is what lets two people play an entire game with
 * any deck, instead of only with the cards somebody has written code for.
 *
 * It returns the same `Outcome` as the tracker reducer, so `applyAction` keeps doing the version
 * bump, the state-based-action pass and the logging for both halves in one place.
 */
import {
  defKeyFor,
  zoneKey,
  isZoneId,
  type CardDef,
  type CardInstance,
  type DeckSpec,
  type ZoneId,
} from './cards.js';
import { characteristicsOf, grantedTriggersOn, isPermanentCard } from './characteristics.js';
import { FORMATS } from './formats.js';
import {
  MAX_BAND_SIZE,
  MAX_CARD_NAME_LENGTH,
  MAX_LEVEL_BANDS,
  MAX_CARD_TEXT_LENGTH,
  MAX_DRAW_COUNT,
  MAX_INSTANCES,
  MAX_TOKEN_COUNT,
  actionSeed,
  assertCounterKey,
  assertDelta,
  assertIntegerInRange,
  assertMayActFor,
  assertSeatIndex,
  clampValue,
  mulberry32,
  replaceSeat,
  seatName,
  shuffled,
} from './internal.js';
import { STARTER_DECKS } from './starterDecks.js';
import {
  EngineError,
  type Action,
  type CardAction,
  type ActionContext,
  type GameState,
  type Outcome,
  type SeatIndex,
} from './types.js';

/** A full grip. The London mulligan always draws seven and bottoms afterwards. */
export const OPENING_HAND_SIZE = 7;

// ---------------------------------------------------------------------------
// Zone and instance helpers (all return new objects)
// ---------------------------------------------------------------------------

export const listAt = (state: GameState, key: string): readonly string[] => state.zones[key] ?? [];

/**
 * Which zone a card reaching exile really came from — **one** move, even when the engine made two.
 *
 * A replacement that exiles a card instead of putting it into a graveyard is a single zone change
 * in the rules (CR 614.1): the graveyard is never touched. This engine performs it in two hops,
 * because `replaceZoneChange` runs *after* the physical move and corrects it from the graveyard the
 * card has already reached — which is a deliberate simplification everywhere else and would be a
 * wrong answer here, reading a creature Rest in Peace exiles as a card leaving a graveyard rather
 * than a creature leaving the battlefield.
 *
 * `left` is what makes the correction safe rather than a guess: it holds the cards that have left a
 * battlefield since the last settle and is drained *before* any trigger is raised, so the only
 * window in which it is non-empty is the replacement pass itself. A card exiled out of a graveyard
 * by anything that resolves — an escape cost, a Planar Void's trigger, a Tormod's Crypt — sees an
 * empty list and is recorded as what it is.
 */
function exileCameFrom(state: GameState, inst: CardInstance): ZoneId {
  return inst.zone === 'graveyard' && state.left.includes(inst.id) ? 'battlefield' : inst.zone;
}

/** The card types a card leaving a graveyard is announced with (D1943). */
const CARD_TYPE_WORDS = ['artifact', 'battle', 'creature', 'enchantment', 'instant', 'kindred', 'land', 'planeswalker', 'sorcery'] as const;

export function withZones(state: GameState, patch: Record<string, readonly string[]>): GameState {
  return { ...state, zones: { ...state.zones, ...patch } };
}

export function requireInstance(state: GameState, id: unknown): CardInstance {
  if (typeof id !== 'string' || id.length === 0) {
    throw new EngineError('INVALID_CARD', 'card must be an instance id');
  }
  const inst = state.instances[id];
  if (inst === undefined) throw new EngineError('INVALID_CARD', `no card with id ${id} at this table`);
  return inst;
}

/** How many commanders a seat owns: two for partners (D640), one otherwise. */
export function commandersOf(state: GameState, seat: SeatIndex): number {
  let n = 0;
  for (const inst of Object.values(state.instances)) if (inst.isCommander && inst.owner === seat) n += 1;
  return n;
}

/**
 * The commander tax on casting this commander from the command zone (D640, CR 903.8): its own when
 * its owner has two, the seat's when it has one.
 */
export function commanderTaxFor(state: GameState, id: string): number {
  const inst = state.instances[id];
  if (inst === undefined) return 0;
  return commandersOf(state, inst.owner) > 1
    ? inst.commanderTax ?? 0
    : state.seats[inst.owner]?.commanderTax ?? 0;
}

/** The tax after this commander is cast from the command zone: two more, where `commanderTaxFor` reads it. */
export function withCommanderTaxPaid(state: GameState, id: string): GameState {
  const inst = state.instances[id];
  if (inst === undefined) return state;
  const tax = commanderTaxFor(state, id) + 2;
  if (commandersOf(state, inst.owner) > 1) return withInstance(state, id, { commanderTax: tax });
  return { ...state, seats: state.seats.map((seat) => (seat.index === inst.owner ? { ...seat, commanderTax: tax } : seat)) };
}

export function withInstance(state: GameState, id: string, patch: Partial<CardInstance>): GameState {
  const inst = requireInstance(state, id);
  return { ...state, instances: { ...state.instances, [id]: { ...inst, ...patch } } };
}

function cardName(state: GameState, inst: CardInstance): string {
  return state.cardDefs[inst.defKey]?.name ?? 'a card';
}

/**
 * A seat may touch a card when it is on that seat's side of the table, or when the seat is the
 * host. The owner of a stolen creature deliberately may *not* move it: it is on the thief's
 * battlefield, and reaching across the table is exactly what this prevents.
 */
function assertMayTouch(state: GameState, action: Action, inst: CardInstance, ctx: ActionContext): void {
  if (action.by === inst.zoneSeat || ctx.isHost === true) return;
  throw new EngineError('FORBIDDEN', `seat ${action.by} may not move a card in seat ${inst.zoneSeat}'s ${inst.zone}`);
}

/**
 * Whether a card arriving on the battlefield may (D1241): `stay` where it is (Grafdigger's Cage), or
 * go to `exile` instead (Containment Priest), and which permanent says so. Registered by
 * `automation`, which can read card scripts; this module cannot without an import cycle.
 */
export type ArrivalBan = (state: GameState, inst: CardInstance) => { readonly to: 'stay' | 'exile'; readonly by: string } | undefined;
let arrivalBan: ArrivalBan | undefined;
export function setArrivalBan(fn: ArrivalBan): void {
  arrivalBan = fn;
}

/**
 * Moves one card, detaching anything attached to it and detaching it from whatever it was on.
 * Leaving the battlefield with an aura still attached is the kind of stale pointer that shows up
 * three turns later as a card that cannot be picked up.
 */
export function relocate(
  state: GameState,
  inst: CardInstance,
  toZone: ZoneId,
  toSeat: SeatIndex,
  position: 'top' | 'bottom',
): GameState {
  if (inst.merged === undefined || inst.merged.length === 0 || inst.zone !== 'battlefield' || toZone === 'battlefield') {
    return relocateOne(state, inst, toZone, toSeat, position);
  }
  /*
    A merged permanent leaving the battlefield (D1987, CR 721.3): every card in it goes to the same
    zone. The permanent moves as itself — so what it was as it left, its last known abilities among
    them, is the merged permanent's — and is its own card again where it lands; each other card is
    placed beside it in its owner's zone of that name. A token in the merge ceases to exist.
  */
  let next = relocateOne(state, inst, toZone, toSeat, position);
  const moved = next.instances[inst.id];
  if (moved !== undefined) {
    next = {
      ...next,
      instances: {
        ...next.instances,
        [inst.id]: {
          ...moved, defKey: inst.mergedOwnKey ?? inst.defKey,
          merged: undefined, mergedTop: undefined, mergedOwnKey: undefined, mergedKeys: undefined, timesMutated: undefined,
        },
      },
    };
  }
  for (const part of inst.merged) {
    if (part.isToken) continue;
    const key = zoneKey(part.owner, toZone);
    next = { ...next, instances: { ...next.instances, [part.id]: { ...part, zone: toZone, zoneSeat: part.owner, tapped: false } } };
    next = withZones(next, { [key]: position === 'top' ? [part.id, ...listAt(next, key)] : [...listAt(next, key), part.id] });
  }
  return next;
}

function relocateOne(
  state: GameState,
  inst: CardInstance,
  toZone: ZoneId,
  toSeat: SeatIndex,
  position: 'top' | 'bottom',
): GameState {
  /**
   * A commander on its way to a graveyard or to exile goes to the command zone instead (CR 903.9).
   *
   * Done here because this is the one place a card changes zone, and because it is a rule of the
   * *format* rather than of a card — the same kind of thing as a token ceasing to exist below. Two
   * consequences are deliberate and worth naming: a commander redirected this way never reaches a
   * graveyard, so it has not **died** and a death trigger does not see it (which is correct), and
   * it becomes castable again with its tax raised.
   *
   * The real rule says its owner *may* do this. Taking it automatically is the simplification,
   * because the alternative is a prompt on every commander death and the engine has no phase to
   * ask in outside a resolution. It is wrong only for a deck that wants its commander in the
   * graveyard, and losing a commander to a forgotten prompt is the worse failure. Only on an
   * automated table: a tabletop move means what the player said.
   */
  if (
    state.automated && inst.isCommander && inst.zone === 'battlefield'
    && (toZone === 'graveyard' || toZone === 'exile')
  ) {
    toZone = 'command';
    toSeat = inst.owner;
  }
  /*
    A card that can't enter the battlefield, or is exiled instead (D1241). Only on an automated
    table, and only for a card arriving from elsewhere: a change of controller moves between two
    battlefields and is not an arrival.
  */
  let banNote: string | undefined;
  if (state.automated && toZone === 'battlefield' && inst.zone !== 'battlefield' && arrivalBan !== undefined) {
    const ban = arrivalBan(state, inst);
    if (ban !== undefined) {
      const named = cardName(state, inst);
      if (ban.to === 'stay') {
        return { ...state, replacements: [...state.replacements, `${ban.by}: ${named} can't enter the battlefield`] };
      }
      toZone = 'exile';
      toSeat = inst.owner;
      banNote = `${ban.by}: ${named} — exiled instead`;
    }
  }
  const fromKey = zoneKey(inst.zoneSeat, inst.zone);
  const toKey = zoneKey(toSeat, toZone);
  const from = listAt(state, fromKey).filter((id) => id !== inst.id);
  const to = position === 'top'
    ? [inst.id, ...listAt(state, toKey).filter((id) => id !== inst.id)]
    : [...listAt(state, toKey).filter((id) => id !== inst.id), inst.id];

  let next = withZones(state, fromKey === toKey ? { [toKey]: to } : { [fromKey]: from, [toKey]: to });
  if (banNote !== undefined) next = { ...next, replacements: [...next.replacements, banNote] };

  /**
   * A permanent moving from the battlefield to a graveyard has **died** (CR 700.4), whatever did
   * it — lethal damage, a destroy spell, a sacrifice paid as a cost.
   *
   * Recorded here rather than announced by whatever caused it, because this is the one place a
   * card changes zone: `settle` drains the list and raises the event. Only on an automated table,
   * since nothing drains it on a tabletop and it would grow for the whole game. A token is
   * recorded too and then ceases to exist below — its last state is kept in `vanished` so that its
   * own trigger can still fire, which is what the rules say happens (CR 603.6d).
   */
  if (state.automated && inst.zone === 'battlefield' && toZone === 'graveyard') {
    // Every permanent put into a graveyard from the battlefield this turn, tokens included (D1798): gravestorm's count.
    next = { ...next, died: [...next.died, inst.id], permanentsToGraveyardThisTurn: (next.permanentsToGraveyardThisTurn ?? 0) + 1 };
    /*
      And the turn's count of creatures that died, which is morbid's fact (D564).

      Asked of the permanent **as it was on the battlefield** — `state` and `inst` are both from
      before the move — so a land that was a creature when it was destroyed counts and a creature
      card that was not one (a Vehicle nobody crewed) does not. That is last-known information,
      which is what "died" is defined over (CR 700.4, 603.10a).
    */
    if (characteristicsOf(state, inst).isCreature) {
      // And per controller as it died (D764): "if a creature died under your control this turn".
      const by = String(inst.zoneSeat);
      next = {
        ...next,
        creaturesDiedThisTurn: (next.creaturesDiedThisTurn ?? 0) + 1,
        creaturesDiedThisTurnBy: { ...(next.creaturesDiedThisTurnBy ?? {}), [by]: (next.creaturesDiedThisTurnBy?.[by] ?? 0) + 1 },
      };
    }
  }
  /*
    And *leaving* the battlefield at all is its own event (CR 603.6c), wider than dying.

    A Banisher Priest gives its creature back whether it was destroyed, exiled, bounced or
    sacrificed, and every one of those is a different caller. Recorded here for exactly the reason
    `dies` is: this is the one place a card changes zone, so there is no path that can forget.
    Changing controller is not leaving — it moves between two battlefields.
  */
  if (state.automated && inst.zone === 'battlefield' && toZone !== 'battlefield') {
    next = { ...next, left: [...next.left, inst.id] };
    /*
      And what it was as it left (D1440, CR 603.10a), from `state` — the board before the move —
      because this is the last moment it is true. See `GameState.lastKnown`.
    */
    const was = characteristicsOf(state, inst);
    next = {
      ...next,
      lastKnown: {
        ...(next.lastKnown ?? {}),
        [inst.id]: {
          keywords: [...was.keywords], power: was.power, toughness: was.toughness,
          types: was.typeLine.types.map((t) => t.toLowerCase()), subtypes: was.typeLine.subtypes,
          supertypes: was.typeLine.supertypes, colors: [...was.colors], isCreature: was.isCreature,
          controller: inst.zoneSeat,
          ...(state.combat?.attacks.some((attack) => attack.attacker === inst.id) ? { attacking: true as const } : {}),
          ...(state.combat?.attacks.some((attack) => (attack.blockers ?? []).includes(inst.id)) ? { blocking: true as const } : {}),
          grants: grantedTriggersOn(state, inst),
        },
      },
    };
    // And for whom, which is revolt's fact (D564): the seat that controlled it as it left.
    const key = String(inst.zoneSeat);
    const before = next.leftBattlefieldThisTurn ?? {};
    next = { ...next, leftBattlefieldThisTurn: { ...before, [key]: (before[key] ?? 0) + 1 } };
    // And any nonland permanent, whoever controlled it (D1757): void's "a nonland permanent left the battlefield this turn".
    if (!was.typeLine.types.some((t) => t.toLowerCase() === 'land')) next = { ...next, nonlandLeftThisTurn: (next.nonlandLeftThisTurn ?? 0) + 1 };
  }
  // And arriving from anywhere else is *entering* the battlefield. Changing controller is not —
  // it moves between two battlefields, and a creature that changed hands has not entered.
  if (state.automated && inst.zone !== 'battlefield' && toZone === 'battlefield') {
    next = { ...next, entered: [...next.entered, inst.id] };
    /*
      And whatever hit this card's previous self is forgotten, because this is a new object
      (CR 400.7, D566): a creature bitten by a Sengir Vampire, blinked and then killed was not
      "dealt damage by" the Vampire as far as the thing that died is concerned.
    */
    if (next.damagedBy?.[inst.id] !== undefined) {
      const { [inst.id]: _forgotten, ...rest } = next.damagedBy;
      next = { ...next, damagedBy: rest };
    }
  }
  /*
    And a card arriving in a graveyard **from anywhere**, which is wider than dying and is its own
    printed wording (CR 400.7 and every card that says it).

    `died` above is the battlefield half and was never the whole of it: a card milled off a library,
    a card discarded out of a hand and a spell that has finished resolving are all cards put into a
    graveyard, and none of them is a death. Recorded here for the reason the three above it are —
    this is the one place a card changes zone, so there is no path that can forget — and recorded
    *as well as* `died` rather than instead of it, because a creature destroyed in combat really is
    both things at once.

    Moving within a graveyard is not arriving in one.
  */
  /*
    And the other direction (D634): a card **leaving** a graveyard, to anywhere — exiled by a
    Bojuka Bog, returned to a hand, reanimated, cast with flashback. Whose graveyard, and whether it
    was a creature card, read now because the zone is about to change.
  */
  if (state.automated && inst.zone === 'graveyard' && toZone !== 'graveyard') {
    const front = (state.cardDefs[inst.defKey]?.typeLine ?? '').split(/[—–]/)[0]!.toLowerCase();
    next = {
      ...next,
      leftGraveyard: [...(next.leftGraveyard ?? []), {
        seat: inst.zoneSeat, creature: /\bcreature\b/.test(front),
        // And whether it was an instant or sorcery card (D1780): Murktide Regent counts each.
        ...(/\b(?:instant|sorcery)\b/.test(front) ? { instantOrSorcery: true } : {}),
        // And its card types (D1943): "one or more artifact and/or creature cards", "a land card".
        types: CARD_TYPE_WORDS.filter((type) => new RegExp(`\\b${type}\\b`).test(front)),
      }],
      // And for the rest of the turn (D1701).
      ...((next.graveyardLeftThisTurn ?? []).includes(inst.zoneSeat) ? {}
        : { graveyardLeftThisTurn: [...(next.graveyardLeftThisTurn ?? []), inst.zoneSeat] }),
    };
  }
  if (state.automated && inst.zone !== 'graveyard' && toZone === 'graveyard') {
    next = { ...next, toGraveyard: [...next.toGraveyard, inst.id] };
    // And the face it was, if it is not the face it will be there (D1715): see `GameState.graveyardFaces`.
    const face = inst.castAs ?? inst.defKey;
    if (face !== (inst.printedDefKey ?? inst.defKey)) next = { ...next, graveyardFaces: { ...next.graveyardFaces, [inst.id]: face } };
    /*
      And descending (D612): a permanent **card** — not a token — put into its owner's graveyard,
      from anywhere. The printed card type is asked, which is what a card in a graveyard has: a
      milled Grizzly Bears descends, a resolved Shock does not.
    */
    if (!inst.isToken && isPermanentCard(state.cardDefs[inst.defKey]?.typeLine)) {
      const key = String(inst.owner);
      const before = next.descendedThisTurn ?? {};
      next = { ...next, descendedThisTurn: { ...before, [key]: (before[key] ?? 0) + 1 } };
    }
  }
  /*
    And the last of the destinations nothing could see: a card arriving in **exile**.

    The widest of this family in what causes it and the narrowest in what the engine knew about it.
    A blink, an exile-until-this-leaves, a foretell, a suspend, an escape cost, a Kalitas replacing
    a death and a spell exiled instead of buried are seven different callers, and until this line
    not one of them raised anything — so the pool's whole blink package happened in silence.

    Three facts rather than an id, computed here because here is the last moment they are true: an
    exile zone belongs to the card's **owner**, so the controller is gone after the move; a card in
    exile has lost its counters, so `characteristicsOf` would answer about a different object; and a
    creature card exiled out of a graveyard is indistinguishable afterwards from a creature that
    was on the battlefield. See `ExiledCard`, which has one field per fact and says which printed
    word each is for.

    Moving within exile is not arriving in it — a suspended card losing its last time counter stays
    where it is.
  */
  if (state.automated && inst.zone !== 'exile' && toZone === 'exile') {
    next = {
      ...next,
      exiled: [...(next.exiled ?? []), {
        card: inst.id,
        from: exileCameFrom(state, inst),
        controller: inst.zoneSeat,
        wasCreature: characteristicsOf(state, inst).isCreature,
      }],
    };
  }
  /*
    And the narrowest of them: a card going from a **hand** to a graveyard, which is a discard.

    Its own list rather than a filter on `toGraveyard`, because by the time anything reads that
    list the card has moved and the zone it came from is gone — and the difference matters more
    here than anywhere else in this function. Madness is a replacement on *discarding* the card
    (CR 702.35a): a Fiery Temper milled off the top, or put into the graveyard after resolving as a
    spell, must not offer its madness cost, and a list that could not tell those apart would offer
    it twice for every one it should.

    Recorded here for the reason every other list in this function is: this is the one place a card
    changes zone, so there is no path that can forget. Drained by `settle`.
  */
  if (state.automated && inst.zone === 'hand' && toZone === 'graveyard') {
    next = { ...next, discarded: [...next.discarded, inst.id] };
    // And whose spell or ability made it happen (D1810): see `GameState.discardCauses`.
    if (state.countersBy !== undefined) next = { ...next, discardCauses: { ...(next.discardCauses ?? {}), [inst.id]: state.countersBy } };
  }
  // And from a library (D1508): see `GameState.milled`.
  if (state.automated && inst.zone === 'library' && toZone === 'graveyard') {
    next = { ...next, milled: [...(next.milled ?? []), inst.id] };
  }

  /*
    A token that leaves the battlefield ceases to exist, as it does on a real table.

    Gone from its zone and detached at once, because nothing should ever see a token sitting in a
    graveyard — but its last state is kept in `vanished`, because a leave-the-battlefield ability
    triggers from the game state as it was before the event (CR 603.6d). Without that a Pest with
    "when this creature dies, you gain 1 life" would pay nothing, which is the limitation this used
    to carry and the one the first token with an ability of its own made real. `settle` clears the
    map once it has raised the events.
  */
  // And a copy of a card, everywhere but the stack it is cast onto (D936, CR 707.12).
  if ((inst.isToken || (inst.cardCopy === true && toZone !== 'stack')) && toZone !== 'battlefield') {
    const instances = { ...next.instances };
    delete instances[inst.id];
    next = {
      ...next,
      instances,
      vanished: { ...next.vanished, [inst.id]: { ...inst, zone: toZone, zoneSeat: toSeat } },
      zones: { ...next.zones, [toKey]: listAt(next, toKey).filter((id) => id !== inst.id) },
    };
    return detachAllFrom(next, inst.id);
  }

  /*
    And a permanent that is not a token, leaving the battlefield, is snapshotted for the same reason.

    The counters are wiped below, which is the rule — a card in a graveyard has none — and that is
    exactly what a death trigger reading them needs to have seen. A Hangarback Walker makes a
    Thopter for each counter it *had*, so its last state is kept here for `raise` to read and
    `settle` clears the map once the triggers are on the stack, the same lifetime a token's has.
    Last known information, CR 608.2h.

    Only on an automated table, which is what keeps the map transient: `settle` is the thing that
    empties it and only the engine runs it, so on a tabletop this would be a snapshot of every
    permanent that ever died with nobody to read it or clear it — the state goes to Redis, and a map
    that only grows is a payload that only grows. The `entered` list above is gated for the same
    reason.
  */
  if (state.automated && !inst.isToken && inst.zone === 'battlefield' && toZone !== 'battlefield') {
    next = { ...next, vanished: { ...next.vanished, [inst.id]: inst } };
  }

  const arriving = toZone === 'battlefield' && (inst.zone !== 'battlefield' || inst.zoneSeat !== toSeat);
  /*
    A planeswalker enters with its printed loyalty (CR 306.5b).

    Here rather than in `settle`, for the reason `dies` and `etb` are here: this is the one place
    a card arrives, so there is no path that can forget. The first version put it in the engine's
    arrival drain and a planeswalker placed on a *manual* table had none — which the engine then
    read as zero loyalty and swept into the graveyard the moment it took over. Found by a test
    whose board kept coming up empty.

    From the card rather than from a script, because the number is printed on the card.
  */
  const printedLoyalty = Number.parseInt(next.cardDefs[inst.defKey]?.loyalty ?? '', 10);
  const entersWithLoyalty = toZone === 'battlefield' && inst.zone !== 'battlefield'
    && Number.isFinite(printedLoyalty);
  next = withInstance(next, inst.id, {
    zone: toZone,
    zoneSeat: toSeat,
    // A card that changes zones becomes a new object (CR 400.7). See `CardInstance.objectSeq`:
    // changing controller is not a zone change, and neither is a card that goes nowhere.
    ...(inst.zone === toZone ? {} : { objectSeq: (inst.objectSeq ?? 0) + 1 }),
    // Entering the battlefield, or changing control, restarts summoning sickness and wipes damage.
    ...(arriving ? { enteredTurn: state.turn, damage: 0 } : {}),
    ...(toZone === 'battlefield' ? {} : { damage: 0 }),
    // Only the battlefield has an orientation, and only a permanent can carry counters that
    // belong to a physical object. Everything resets on the way out.
    tapped: toZone === 'battlefield' ? inst.tapped : false,
    // And frozen-ness clears on the way out, for the reason `tapped` does: a new object owes the
    // old effect nothing (CR 400.7), so a Wall of Frost's victim that is bounced and recast comes
    // back free. Changing controller is not leaving, and the effect is keyed to the permanent —
    // "its controller's next untap step" reads the controller when the step comes round.
    ...(toZone === 'battlefield' ? {} : { frozen: false }),
    // And a Class's level (D638), which belongs to the object that gained it.
    ...(toZone === 'battlefield' ? {} : { classLevel: undefined }),
    // And what a Saga's chapters gave it (D1400), for the same reason.
    ...(toZone === 'battlefield' ? {} : { gainedChapters: undefined }),
    // And "it's not a creature" (D837), which belongs to the object that came back as one.
    ...(toZone === 'battlefield' ? {} : { returnedNoncreature: undefined }),
    // And what it chose as it entered (D641): the next object chooses again.
    ...(toZone === 'battlefield' ? {} : { chosen: undefined }),
    // And flashback given until end of turn (D694), which the new object does not have.
    ...(inst.zone === toZone ? {} : { flashbackGrantedTurn: undefined, animatedBy: undefined }),
    // And when it was discarded (D1480): this turn for a hand-to-graveyard move, else nothing.
    ...(inst.zone === toZone ? {} : { discardedTurn: inst.zone === 'hand' && toZone === 'graveyard' ? state.turn : undefined }),
    // And an imprint (D717): a card that leaves exile is no longer the one the permanent exiled.
    ...(inst.zone === toZone ? {} : { imprintedOn: undefined }),
    // And an encoding (D936): a card that moves is no longer the one encoded on the creature.
    ...(inst.zone === toZone ? {} : { encodedOn: undefined }),
    // And a copy of a card that resolves into a permanent (D936, CR 707.12): a token from then on.
    ...(inst.cardCopy === true && toZone === 'battlefield' ? { isToken: true, cardCopy: undefined } : {}),
    // And when it was drawn (D721), which `drawFromLibrary` sets again after a draw's own move.
    ...(inst.zone === toZone ? {} : { drawnTurn: undefined }),
    counters: toZone !== 'battlefield'
      ? {}
      : entersWithLoyalty ? { ...inst.counters, loyalty: printedLoyalty } : inst.counters,
    attachedTo: toZone === 'battlefield' ? inst.attachedTo : null,
    // And the player a Curse is attached to (D765).
    ...(toZone === 'battlefield' ? {} : { enchantedSeat: undefined }),
    // And manifested (D1153) and suspected (D1156): designations of the object, which the next one
    // does not have (CR 400.7). A manifested card that dies and comes back is not turnable for its cost.
    ...(toZone === 'battlefield' ? {} : { manifested: undefined, suspected: undefined }),
    // And saddled (D776): a new object is not saddled.
    ...(inst.zone === toZone ? {} : { saddledTurn: undefined }),
    /*
      Three zones keep an orientation, and the stack is the one that is not obvious.

      A morph is cast face down and stays face down through the stack and onto the battlefield, so
      the stack has to carry the bit; without it the spell turned itself face up on the way to the
      stack and the opponent read the card. Everywhere else it clears, which is also the rule: a
      face-down spell that is countered goes to the graveyard face up, and so does a face-down
      creature that dies.
    */
    faceDown: toZone === 'battlefield' || toZone === 'exile' || toZone === 'stack'
      ? inst.faceDown
      : false,
    /*
      And bestow, which is the same bit one card type along: a card cast as an Aura is one on the
      stack and one on the battlefield, and an ordinary creature card anywhere else (CR 702.103e).

      The clearing half is the one that matters. A bestowed Boon Satyr that is countered, or that
      goes to the graveyard when its host is answered in response, is a **creature card** there —
      which is what a reanimation spell brings back and what a graveyard-counting cost reads.
    */
    ...(toZone === 'battlefield' || toZone === 'stack' ? {} : { bestowed: undefined }),
    // And a prototype (D934), the same bit for size and colour.
    ...(toZone === 'battlefield' || toZone === 'stack' ? {} : { prototype: undefined }),
    // And prepared (D978), which the permanent is and the card it leaves as is not.
    ...(toZone === 'battlefield' ? {} : { prepared: undefined }),
    // And the X it was cast with (D985), which only its own arrival can have meant.
    ...(toZone === 'battlefield' ? {} : { castX: undefined }),
    // And a "Monstrosity X" (D2000): a new object, never monstrous.
    monstrousX: undefined,
    // And the mana spent on it (D1513), for the same reason.
    ...(toZone === 'battlefield' ? {} : { castManaSpent: undefined }),
    // And a permission to play this card out of exile ends when it is no longer there (D583):
    // played, or moved by something else, it is a new object that was never told anything.
    ...(inst.zone === 'exile' && toZone !== 'exile' && inst.playFromExile !== undefined
      ? { playFromExile: undefined }
      : {}),
    // And a permission to cast it from the graveyard this turn (D1512), for the same reason.
    ...(inst.yardCastTurn !== undefined ? { yardCastTurn: undefined } : {}),
    revealed: false,
    /*
      A copy stops being a copy when the permanent leaves the battlefield.

      `defKey` is where a copy effect lives (see `CardInstance.printedDefKey`), so this is where it
      has to end — in the one place a card changes zone, like `died` and `entered`. A Clone that
      copied a Shivan Dragon is a Clone again in the graveyard, and a Clone is what Zombify brings
      back: layer 1 applies to the permanent, and the permanent is gone.
    */
    ...(toZone !== 'battlefield' && inst.printedDefKey !== undefined
      ? { defKey: inst.printedDefKey, printedDefKey: undefined }
      : {}),
    /*
      And a split card stops being one half of itself as it leaves the stack (CR 708.4).

      The mirror of the line above, for the same reason and in the same place: a Fire // Ice cast
      as Fire is a *four*-mana card again in the graveyard, which is what a Chalice of the Void and
      a graveyard-cost filter both have to read. Set only while on the stack, so this clears it
      everywhere else — including on the way to exile, which is where an adventure goes.
    */
    ...(toZone === 'stack' ? {} : { castAs: undefined }),
    // And a Room's doors (D1298): a Room that changes zone is a new object, all locked (CR 400.7).
    ...(inst.doors === undefined ? {} : { doors: undefined }),
    // And a standing "keep it tapped" (D1309): the new object has none.
    ...(inst.keepTapped === undefined ? {} : { keepTapped: undefined }),
    /*
      And a soulbond pair breaks as either member leaves (CR 702.95b).

      Here rather than only in the state-based action, for the reason the copy and the split card
      above are here: this is the one place a card changes zone, and a pair that outlived the zone
      change would be a pointer into the graveyard that the next pass over the board would have to
      notice. The *other* member is cleared by `unpairAllFrom` below, because a pair is symmetric
      and this line only reaches the card that moved.
    */
    pairedWith: undefined,
  });
  /*
    A change of **controller** is not a zone change (D618): an Aura or Equipment on a creature that
    is stolen stays on it (CR 303.4, 301.5 say what it is attached to, not who controls the host).
    Only an object that really leaves the battlefield takes its attachments' hosts away. The pair
    still breaks, which is soulbond's own rule for a change of control (CR 702.95e).
  */
  const leaves = !(inst.zone === 'battlefield' && toZone === 'battlefield');
  // An attachment that leaves comes unattached from its host (D1802).
  if (leaves && inst.zone === 'battlefield') next = noteUnattached(next, inst.id, inst.attachedTo);
  return unpairAllFrom(leaves ? detachAllFrom(next, inst.id) : next, inst.id);
}

/**
 * Clears `pairedWith` on whatever was paired with `id`, so no pair outlives its other half.
 *
 * `detachAllFrom`'s twin, and the asymmetry between them is the difference between the two kinds
 * of link: several things can be attached to one host, so that one sweeps, while exactly one thing
 * can be paired with a card — but it sweeps anyway rather than reading `inst.pairedWith`, because
 * the instance has already had the field cleared by the time this runs and a second source of
 * truth is how the two halves get out of step.
 */
function unpairAllFrom(state: GameState, id: string): GameState {
  let instances: Record<string, CardInstance> | null = null;
  for (const [key, inst] of Object.entries(state.instances)) {
    if (inst.pairedWith !== id) continue;
    instances ??= { ...state.instances };
    instances[key] = { ...inst, pairedWith: undefined };
  }
  return instances === null ? state : { ...state, instances };
}

/**
 * Clears `attachedTo` on anything pointing at `id`, so nothing is left attached to a gone card —
 * and **records what it cleared**, because the death has not been announced yet.
 *
 * A "when enchanted creature dies" trigger is matched after this has run, so the board no longer
 * remembers the Aura was on the creature. `GameState.detached` is where the list goes and `settle`
 * puts it on the `dies` event it raises; nothing else reads it and it is drained with the rest of
 * the zone-change lists.
 */
/** Records that `attachment` came off `from` (D1802): see `GameState.unattached`. Automated tables only. */
export function noteUnattached(state: GameState, attachment: string, from: string | null | undefined): GameState {
  if (!state.automated || from === null || from === undefined || from === attachment) return state;
  return { ...state, unattached: [...(state.unattached ?? []), { attachment, from }] };
}

function detachAllFrom(state: GameState, id: string): GameState {
  let instances: Record<string, CardInstance> | null = null;
  const were: string[] = [];
  for (const [key, inst] of Object.entries(state.instances)) {
    if (inst.attachedTo !== id) continue;
    instances ??= { ...state.instances };
    instances[key] = { ...inst, attachedTo: null };
    were.push(key);
  }
  if (instances === null) return state;
  // And each came unattached from it (D1802).
  return were.reduce((acc, key) => noteUnattached(acc, key, id), {
    ...state,
    instances,
    // Appended rather than replaced: a board wipe detaches from several hosts in one pass, and a
    // second host arriving must not take the first one's list with it.
    detached: { ...state.detached, [id]: [...(state.detached[id] ?? []), ...were] },
  } as GameState);
}

/** Default destination seat: the battlefield and the stack are where you put them, the rest go home. */
function defaultSeatFor(inst: CardInstance, toZone: ZoneId, by: SeatIndex): SeatIndex {
  if (toZone === 'battlefield' || toZone === 'stack') return by;
  return inst.owner;
}

export function drawFromLibrary(
  state: GameState, seat: SeatIndex, count: number,
): { state: GameState; drawn: number; cards: readonly string[] } {
  let next = state;
  /*
    Which cards, in the order they were drawn, and not only how many.

    Miracle is why (D204): "you may cast this for its miracle cost when you draw it, **if it's the
    first card you drew this turn**" is a question about a particular card and about its position in
    the turn, and a count cannot answer either. `drawn` stays beside it because every other caller
    only wants the number, and `cards.length` being the same thing is cheaper to read than to
    explain at each call site.
  */
  const cards: string[] = [];
  for (let i = 0; i < count; i++) {
    const top = listAt(next, zoneKey(seat, 'library'))[0];
    if (top === undefined) break;
    next = relocate(next, requireInstance(next, top), 'hand', seat, 'bottom');
    // "Drawn this turn" (D721, `CardInstance.drawnTurn`).
    next = withInstance(next, top, { drawnTurn: next.turn });
    cards.push(top);
  }
  return { state: next, drawn: cards.length, cards };
}

// ---------------------------------------------------------------------------
// Deck materialisation
// ---------------------------------------------------------------------------

function assertCardDef(card: unknown): asserts card is CardDef {
  if (typeof card !== 'object' || card === null) throw new EngineError('INVALID_CARD', 'card must be an object');
  const c = card as Record<string, unknown>;
  if (typeof c['name'] !== 'string' || c['name'].trim().length === 0 || c['name'].length > MAX_CARD_NAME_LENGTH) {
    throw new EngineError('INVALID_CARD', `card name must be 1-${MAX_CARD_NAME_LENGTH} characters`);
  }
  if (typeof c['typeLine'] !== 'string' || c['typeLine'].length > MAX_CARD_NAME_LENGTH) {
    throw new EngineError('INVALID_CARD', 'card typeLine must be a string');
  }
  if (c['oracleText'] !== undefined && (typeof c['oracleText'] !== 'string' || c['oracleText'].length > MAX_CARD_TEXT_LENGTH)) {
    throw new EngineError('INVALID_CARD', `card oracleText must be at most ${MAX_CARD_TEXT_LENGTH} characters`);
  }
  /*
    And the other castable faces, checked the same way the card itself is — and capped at two.

    The cap is not a rules limit, it is a payload one: a caller-supplied deck reaches this function,
    each face is a definition the view inlines, and a card claiming forty faces is a state that does
    not fit down the socket. No printed card has more than two.
  */
  /*
    Level bands, checked because a **caller-supplied** deck reaches this function (CR 711.3).

    Three bounds and none of them is a rules limit. The count is a payload limit, the same as the
    two-face cap above: no printed leveler has more than two bands and a card claiming a hundred is
    a state that does not fit down the socket. The sizes are clamped because a 1e9/1e9 creature is
    not a creature, it is a number that breaks every readout that prints it. And the keywords are
    strings here rather than `Keyword`s — `characteristicsOf` filters them through `isKeyword`, so a
    band naming nonsense grants nothing instead of being refused, which is the same tolerance
    printed keyword lines already get.
  */
  if (c['levelBands'] !== undefined) {
    const bands = c['levelBands'];
    if (!Array.isArray(bands) || bands.length === 0 || bands.length > MAX_LEVEL_BANDS) {
      throw new EngineError('INVALID_CARD', `card levelBands must be 1-${MAX_LEVEL_BANDS} bands`);
    }
    for (const raw of bands) {
      if (typeof raw !== 'object' || raw === null) {
        throw new EngineError('INVALID_CARD', 'each level band must be an object');
      }
      const band = raw as Record<string, unknown>;
      for (const key of ['from', 'power', 'toughness']) {
        const value = band[key];
        if (typeof value !== 'number' || !Number.isFinite(value)
          || value < -MAX_BAND_SIZE || value > MAX_BAND_SIZE) {
          throw new EngineError('INVALID_CARD',
            `level band ${key} must be a number between ${-MAX_BAND_SIZE} and ${MAX_BAND_SIZE}`);
        }
      }
      if (band['keywords'] !== undefined
        && (!Array.isArray(band['keywords']) || band['keywords'].some((k) => typeof k !== 'string'))) {
        throw new EngineError('INVALID_CARD', 'level band keywords must be strings');
      }
    }
  }
  if (c['faces'] !== undefined) {
    const faces = c['faces'] as Record<string, unknown>;
    if (typeof faces !== 'object' || faces === null
      || !['split', 'adventure', 'modal', 'transform', 'prepare', 'omen', 'flip'].includes(faces['kind'] as string)
      || !Array.isArray(faces['cards']) || faces['cards'].length === 0 || faces['cards'].length > 2) {
      throw new EngineError('INVALID_CARD',
        'card faces must be one or two faces, split, adventure, modal, transform, prepare, omen or flip');
    }
    for (const face of faces['cards']) assertCardDef(face);
  }
}

export function normaliseDef(card: CardDef): CardDef {
  return {
    name: card.name.trim(),
    typeLine: card.typeLine ?? '',
    manaCost: card.manaCost ?? '',
    cmc: Number.isFinite(card.cmc) ? card.cmc : 0,
    oracleText: card.oracleText ?? '',
    colors: Array.isArray(card.colors) ? [...card.colors] : [],
    ...(card.power === undefined ? {} : { power: card.power }),
    ...(card.toughness === undefined ? {} : { toughness: card.toughness }),
    // Printed loyalty, which is to a planeswalker what toughness is to a creature — and was
    // dropped here at first, so every planeswalker entered the battlefield with no loyalty and
    // was swept straight into the graveyard by the state-based actions.
    ...(card.loyalty === undefined ? {} : { loyalty: card.loyalty }),
    ...(card.imageUri === undefined ? {} : { imageUri: card.imageUri }),
    ...(card.scryfallId === undefined ? {} : { scryfallId: card.scryfallId }),
    /*
      What this creature is at each level, which the layer system reads (CR 711.3).

      Copied field by field like everything else here: this function is an allow-list, and a field
      left out of it is a field that silently does nothing — which is exactly what happened to the
      first level-up card, whose bands reached `cardDefs` as `undefined` and left a 1/1 at level
      seven with no test in the suite able to say why. Printed loyalty was dropped the same way once
      (see above), which is two for two on fields this function has quietly eaten.
    */
    ...(card.levelBands === undefined ? {} : {
      levelBands: card.levelBands.map((band) => ({
        ...(band.counter === undefined ? {} : { counter: band.counter }),
        ...(band.creature === undefined ? {} : { creature: band.creature }),
        from: band.from,
        power: band.power,
        toughness: band.toughness,
        ...(band.keywords === undefined ? {} : { keywords: [...band.keywords] }),
      })),
    }),
    /*
      The other castable faces, normalised one level deep and no further.

      One level is the whole of it: no printed card has a face with a face, and recursing would let
      a caller-supplied deck hand the engine a cycle. Each face is also registered under its own
      key by `place` below, so these nested copies are what the *table* reads — the card in a hand
      is drawn with both halves on it — while the engine reads the registered ones.
    */
    ...(card.faces === undefined ? {} : {
      faces: {
        kind: card.faces.kind,
        cards: card.faces.cards.map((face) => {
          const { faces: _nested, ...flat } = normaliseDef(face);
          return flat;
        }),
      },
    }),
  };
}

function resolveDeck(deckId: unknown, ctx: ActionContext): DeckSpec {
  if (typeof deckId !== 'string' || deckId.length === 0) {
    throw new EngineError('INVALID_DECK', 'deckId must be a non-empty string');
  }
  const deck = ctx.decks?.[deckId] ?? STARTER_DECKS[deckId];
  if (deck === undefined) throw new EngineError('INVALID_DECK', `no deck with id ${deckId}`);
  return deck;
}

/** Removes every card belonging to a seat, so loading a second deck replaces rather than stacks. */
function clearSeatCards(state: GameState, seat: SeatIndex): GameState {
  const instances: Record<string, CardInstance> = {};
  for (const [id, inst] of Object.entries(state.instances)) {
    if (inst.owner !== seat) instances[id] = inst;
  }
  const kept = new Set(Object.keys(instances));
  const zones: Record<string, readonly string[]> = {};
  for (const [key, ids] of Object.entries(state.zones)) {
    zones[key] = ids.filter((id) => kept.has(id));
  }
  return { ...state, instances, zones };
}

// ---------------------------------------------------------------------------
// Opening hands
// ---------------------------------------------------------------------------

/**
 * Draws a grip for every seat holding a library. Seats without one are untouched, which is what
 * keeps a table used purely as a life tracker behaving exactly as it did before cards existed.
 */
export function dealOpeningHands(state: GameState): { state: GameState; dealt: number } {
  let next = state;
  let dealt = 0;
  for (const seat of state.seats) {
    if (listAt(next, zoneKey(seat.index, 'library')).length === 0) continue;
    const result = drawFromLibrary(next, seat.index, OPENING_HAND_SIZE);
    next = result.state;
    if (result.drawn > 0) dealt++;
  }
  return { state: next, dealt };
}

// ---------------------------------------------------------------------------
// Reducer
// ---------------------------------------------------------------------------

/**
 * Takes a `CardAction` rather than the whole union, so the switch below keeps a real exhaustiveness
 * check: adding a card action without handling it is a type error. The dispatch in `engine.ts`
 * does the narrowing, since it is the only caller and it has to choose between the reducers anyway.
 */
export function reduceCardAction(state: GameState, action: CardAction, ctx: ActionContext): Outcome {
  switch (action.type) {
    case 'deck:load': {
      if (state.started) throw new EngineError('ALREADY_STARTED', 'decks are loaded before the game starts');
      assertSeatIndex(state, action.seat);
      assertMayActFor(action, action.seat, ctx);
      const deck = resolveDeck(action.deckId, ctx);

      let next = clearSeatCards(state, action.seat);
      const cardDefs = { ...next.cardDefs };
      const instances = { ...next.instances };
      const libraryIds: string[] = [];
      const commandIds: string[] = [];
      let seq = next.instanceSeq;

      const place = (card: CardDef, isCommander: boolean): void => {
        assertCardDef(card);
        const def = normaliseDef(card);
        const key = defKeyFor(def);
        cardDefs[key] ??= def;
        /*
          And each castable face under its own key, which is what lets everything downstream stay
          as it is: a spell cast as one half points `castAs` at that half's key, and every existing
          lookup — characteristics, the script, the stack description, the type line a counterspell
          reads — finds it by the same `cardDefs[...]` it already does.
        */
        for (const face of def.faces?.cards ?? []) cardDefs[defKeyFor(face)] ??= face;
        seq += 1;
        const id = `c${action.seat}_${seq}`;
        const zone: ZoneId = isCommander ? 'command' : 'library';
        instances[id] = {
          id,
          defKey: key,
          owner: action.seat,
          zoneSeat: action.seat,
          zone,
          tapped: false,
          faceDown: false,
          revealed: false,
          counters: {},
          attachedTo: null,
          isToken: false,
          isCommander,
          damage: 0,
          enteredTurn: 0,
        };
        (isCommander ? commandIds : libraryIds).push(id);
      };

      // A commander only goes to the command zone in a format that has one; in Modern it is just
      // another card in the deck, which is also how the physical card works.
      const usesCommandZone = FORMATS[state.format].commanderDamageRule;
      for (const entry of deck.cards) {
        assertIntegerInRange(entry.count, 1, 200, 'count');
        for (let i = 0; i < entry.count; i++) place(entry.card, false);
      }
      if (deck.commander !== undefined) place(deck.commander, usesCommandZone);
      if (deck.partner !== undefined) place(deck.partner, usesCommandZone);

      if (Object.keys(instances).length > MAX_INSTANCES) {
        throw new EngineError('INVALID_DECK', `a table may hold at most ${MAX_INSTANCES} cards`);
      }

      const rng = mulberry32(actionSeed(state.rngSeed, state.stateVersion));
      next = {
        ...next,
        cardDefs,
        instances,
        instanceSeq: seq,
        zones: {
          ...next.zones,
          [zoneKey(action.seat, 'library')]: shuffled(libraryIds, rng),
          [zoneKey(action.seat, 'hand')]: [],
          [zoneKey(action.seat, 'battlefield')]: [],
          [zoneKey(action.seat, 'graveyard')]: [],
          [zoneKey(action.seat, 'exile')]: [],
          [zoneKey(action.seat, 'command')]: commandIds,
        },
      };
      next = replaceSeat(next, action.seat, { deckId: deck.id, mulligans: 0, searching: false });
      return {
        state: next,
        message: `${seatName(state, action.seat)} loaded ${deck.name} (${libraryIds.length} cards)`,
        data: { seat: action.seat, deckId: deck.id, library: libraryIds.length, commanders: commandIds.length },
      };
    }

    case 'zone:draw': {
      assertSeatIndex(state, action.seat);
      assertMayActFor(action, action.seat, ctx);
      assertIntegerInRange(action.count, 1, MAX_DRAW_COUNT, 'count');
      const result = drawFromLibrary(state, action.seat, action.count);
      if (result.drawn === 0) {
        throw new EngineError('EMPTY_LIBRARY', `${seatName(state, action.seat)} has no cards left to draw`);
      }
      return {
        state: result.state,
        message: `${seatName(state, action.seat)} drew ${result.drawn} card(s)`,
        data: { seat: action.seat, drawn: result.drawn, requested: action.count },
      };
    }

    case 'zone:shuffle': {
      assertSeatIndex(state, action.seat);
      assertMayActFor(action, action.seat, ctx);
      if (!isZoneId(action.zone)) throw new EngineError('INVALID_ZONE', `unknown zone: ${String(action.zone)}`);
      const key = zoneKey(action.seat, action.zone);
      const rng = mulberry32(actionSeed(state.rngSeed, state.stateVersion));
      // Shuffling closes a search, which is the same rule as at a table: once it is shuffled you no
      // longer know the order, so the view must stop showing it.
      const next = replaceSeat(withZones(state, { [key]: shuffled(listAt(state, key), rng) }), action.seat, {
        searching: false,
      });
      return {
        state: next,
        message: `${seatName(state, action.seat)} shuffled their ${action.zone}`,
        data: { seat: action.seat, zone: action.zone, size: listAt(state, key).length },
      };
    }

    case 'zone:search': {
      assertSeatIndex(state, action.seat);
      assertMayActFor(action, action.seat, ctx);
      const searching = action.searching !== false;
      return {
        state: replaceSeat(state, action.seat, { searching }),
        message: `${seatName(state, action.seat)} ${searching ? 'is searching their library' : 'closed their library'}`,
        data: { seat: action.seat, searching },
      };
    }

    case 'card:move': {
      const inst = requireInstance(state, action.card);
      assertMayTouch(state, action, inst, ctx);
      if (!isZoneId(action.toZone)) throw new EngineError('INVALID_ZONE', `unknown zone: ${String(action.toZone)}`);
      const toSeat = action.toSeat === undefined ? defaultSeatFor(inst, action.toZone, action.by) : action.toSeat;
      assertSeatIndex(state, toSeat, 'toSeat');
      // Moving a card onto someone else's side of the table is giving it away, which is a thing you
      // may do; taking one from their side is not, and assertMayTouch already refused that.
      const position = action.position === 'top' ? 'top' : 'bottom';
      const name = inst.isToken || !inst.faceDown ? cardName(state, inst) : 'a face-down card';
      return {
        state: relocate(state, inst, action.toZone, toSeat, position),
        message: `${seatName(state, action.by)} moved ${name} to ${seatName(state, toSeat)}'s ${action.toZone}`
          + (action.toZone === 'library' ? ` (${position})` : ''),
        data: { card: inst.id, from: inst.zone, to: action.toZone, toSeat, position },
      };
    }

    case 'card:control': {
      const inst = requireInstance(state, action.card);
      assertMayTouch(state, action, inst, ctx);
      assertSeatIndex(state, action.toSeat, 'toSeat');
      return {
        state: relocate(state, inst, 'battlefield', action.toSeat, 'bottom'),
        message: `${seatName(state, action.toSeat)} gains control of ${cardName(state, inst)}`,
        data: { card: inst.id, toSeat: action.toSeat },
      };
    }

    case 'card:tap': {
      const inst = requireInstance(state, action.card);
      assertMayTouch(state, action, inst, ctx);
      const tapped = action.tapped === undefined ? !inst.tapped : action.tapped === true;
      return {
        state: withInstance(state, inst.id, { tapped }),
        message: `${cardName(state, inst)} ${tapped ? 'tapped' : 'untapped'}`,
        data: { card: inst.id, tapped },
      };
    }

    case 'card:faceDown': {
      const inst = requireInstance(state, action.card);
      assertMayTouch(state, action, inst, ctx);
      const faceDown = action.faceDown === undefined ? !inst.faceDown : action.faceDown === true;
      return {
        state: withInstance(state, inst.id, { faceDown }),
        // Deliberately does not name the card: the log is public, and a face-down card is hidden.
        message: `${seatName(state, inst.zoneSeat)} turned a card ${faceDown ? 'face down' : 'face up'}`,
        data: { card: inst.id, faceDown },
      };
    }

    case 'card:reveal': {
      const inst = requireInstance(state, action.card);
      assertMayTouch(state, action, inst, ctx);
      const revealed = action.revealed === undefined ? !inst.revealed : action.revealed === true;
      return {
        state: withInstance(state, inst.id, { revealed }),
        message: revealed
          ? `${seatName(state, inst.zoneSeat)} revealed ${cardName(state, inst)}`
          : `${seatName(state, inst.zoneSeat)} stopped revealing a card`,
        data: { card: inst.id, revealed },
      };
    }

    case 'card:counter': {
      const inst = requireInstance(state, action.card);
      assertMayTouch(state, action, inst, ctx);
      assertCounterKey(action.key);
      assertDelta(action.delta);
      const current = inst.counters[action.key] ?? 0;
      const value = clampValue(current + action.delta);
      const counters = { ...inst.counters };
      if (value === 0) delete counters[action.key];
      else counters[action.key] = value;
      return {
        state: withInstance(state, inst.id, { counters }),
        message: `${cardName(state, inst)} ${action.key} ${current} -> ${value}`,
        data: { card: inst.id, key: action.key, value },
      };
    }

    case 'card:attach': {
      const inst = requireInstance(state, action.card);
      assertMayTouch(state, action, inst, ctx);
      if (action.to === null) {
        return {
          state: withInstance(state, inst.id, { attachedTo: null }),
          message: `${cardName(state, inst)} detached`,
          data: { card: inst.id, to: null },
        };
      }
      const host = requireInstance(state, action.to);
      if (host.id === inst.id) throw new EngineError('INVALID_CARD', 'a card cannot be attached to itself');
      if (host.zone !== 'battlefield' || inst.zone !== 'battlefield') {
        throw new EngineError('RULE_NOT_APPLICABLE', 'both cards must be on the battlefield to attach');
      }
      // One level only: attaching to something already attached is how you build a loop.
      if (host.attachedTo !== null) {
        throw new EngineError('RULE_NOT_APPLICABLE', 'cannot attach to a card that is itself attached');
      }
      return {
        state: withInstance(state, inst.id, { attachedTo: host.id }),
        message: `${cardName(state, inst)} attached to ${cardName(state, host)}`,
        data: { card: inst.id, to: host.id },
      };
    }

    case 'turn:untapAll': {
      assertSeatIndex(state, action.seat);
      assertMayActFor(action, action.seat, ctx);
      const ids = listAt(state, zoneKey(action.seat, 'battlefield'));
      const instances = { ...state.instances };
      let count = 0;
      for (const id of ids) {
        const inst = instances[id];
        if (inst === undefined || !inst.tapped) continue;
        instances[id] = { ...inst, tapped: false };
        count++;
      }
      return {
        state: { ...state, instances },
        message: `${seatName(state, action.seat)} untapped ${count} permanent(s)`,
        data: { seat: action.seat, untapped: count },
      };
    }

    case 'token:create': {
      assertSeatIndex(state, action.seat);
      assertMayActFor(action, action.seat, ctx);
      const count = action.count === undefined ? 1 : action.count;
      assertIntegerInRange(count, 1, MAX_TOKEN_COUNT, 'count');
      assertCardDef(action.card);
      const def = normaliseDef(action.card);
      const key = defKeyFor(def);
      const cardDefs = { ...state.cardDefs };
      cardDefs[key] ??= def;
      const instances = { ...state.instances };
      let seq = state.instanceSeq;
      const created: string[] = [];
      for (let i = 0; i < count; i++) {
        seq += 1;
        const id = `t${action.seat}_${seq}`;
        instances[id] = {
          id,
          defKey: key,
          owner: action.seat,
          zoneSeat: action.seat,
          zone: 'battlefield',
          tapped: false,
          faceDown: false,
          revealed: false,
          counters: {},
          attachedTo: null,
          isToken: true,
          isCommander: false,
          damage: 0,
          enteredTurn: state.turn,
        };
        created.push(id);
      }
      if (Object.keys(instances).length > MAX_INSTANCES) {
        throw new EngineError('INVALID_ACTION', `a table may hold at most ${MAX_INSTANCES} cards`);
      }
      const bf = zoneKey(action.seat, 'battlefield');
      // A token made by hand enters the battlefield like any other, and on an automated table its
      // arrival is recorded for `settle` to announce. See `AutomationState.entered`.
      const entered = state.automated ? [...state.entered, ...created] : state.entered;
      return {
        state: withZones({ ...state, cardDefs, instances, instanceSeq: seq, entered }, {
          [bf]: [...listAt(state, bf), ...created],
        }),
        message: `${seatName(state, action.seat)} created ${count} ${def.name} token(s)`,
        data: { seat: action.seat, token: def.name, count },
      };
    }

    case 'mulligan': {
      assertSeatIndex(state, action.seat);
      assertMayActFor(action, action.seat, ctx);
      const handKey = zoneKey(action.seat, 'hand');
      const libKey = zoneKey(action.seat, 'library');
      const hand = listAt(state, handKey);
      if (listAt(state, libKey).length === 0 && hand.length === 0) {
        throw new EngineError('RULE_NOT_APPLICABLE', 'this seat has no deck loaded');
      }
      // London mulligan: the whole hand goes back, you draw a full seven, and you then put as many
      // on the bottom as you have mulliganed. Bottoming is ordinary card moves, which is why the
      // count is tracked rather than enforced here.
      let next = state;
      for (const id of hand) {
        next = relocate(next, requireInstance(next, id), 'library', action.seat, 'bottom');
      }
      const rng = mulberry32(actionSeed(state.rngSeed, state.stateVersion));
      next = withZones(next, { [libKey]: shuffled(listAt(next, libKey), rng) });
      const drawn = drawFromLibrary(next, action.seat, OPENING_HAND_SIZE);
      const mulligans = (state.seats[action.seat]?.mulligans ?? 0) + 1;
      next = replaceSeat(drawn.state, action.seat, { mulligans, searching: false });
      // Drawing a fresh hand un-keeps it: the seat now owes one more card to the bottom.
      next = { ...next, kept: next.kept.filter((seat) => seat !== action.seat) };
      return {
        state: next,
        message: `${seatName(state, action.seat)} mulliganed to ${Math.max(0, OPENING_HAND_SIZE - mulligans)}`
          + ` (drew ${drawn.drawn}, bottom ${mulligans})`,
        data: { seat: action.seat, mulligans, drawn: drawn.drawn, bottom: mulligans },
      };
    }

    default: {
      const exhaustive: never = action;
      throw new EngineError(
        'INVALID_ACTION',
        `unknown action type: ${String((exhaustive as { type?: unknown }).type)}`,
      );
    }
  }
}
