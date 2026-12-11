/**
 * The automated engine: priority, the stack, the turn, and the rules that run themselves.
 *
 * This is the layer that turns the tabletop into something Arena-shaped. The tabletop beneath it is
 * untouched and still reachable — a card nobody has scripted can always be moved by hand — but with
 * `automated` set, the engine owns the turn: it unttaps, draws, passes priority, resolves the stack,
 * runs combat, checks state-based actions, and refuses plays that are not legal.
 *
 * ## Three things worth knowing before reading on
 *
 * **Nothing dies here.** Damage is marked; lethal damage is noticed by `stateBasedActions`, which
 * runs after every action. That is the rule (CR 704) and it is also what makes "pump it in response
 * to the bolt" work without a special case anywhere.
 *
 * **Triggers are raised by the engine, not by scripts.** A script declares *when* it wants to fire;
 * the moments themselves — a permanent entering, a creature dying, a spell being cast, life being
 * gained — are detected here, in `settle`, by comparing the state before and after. A script
 * cannot forget to announce itself because it never announces itself.
 *
 * **Every action ends in `settle`.** It loops state-based actions and trigger-stacking until the
 * game stops changing, which is the only way a chain (a creature dies, which triggers something,
 * which kills something else) comes out right.
 */
import {
  allAbilitiesLost, graveyardSilenced, characteristicsOf, countersAfterReplacement, countersPrevented, ringBearerOf, ringLevel, expireEffects, grantedTriggersOn, hasSubtype, hasType,
  hasAttached, hasKeyword, isLegendary, isModified, parseTypeLine, permanentFits, grantedAbilitiesOn, setAbilityCounts,
  type ContinuousEffect, type GrantedTriggerRef,
} from './characteristics.js';
import {
  defKeyFor, isFaceDownObject, isFaceDownPermanent, zoneKey, type CardDef, type CardInstance,
} from './cards.js';
import { listAt, noteUnattached, relocate, requireInstance, setArrivalBan, withInstance, withZones } from './cardActions.js';
import {
  attackAimIssue, canAttack, canBlock, damageOrderChoice, damageOrdersOwed, dealCombatDamage,
  flankingPenalties, forcedAttackers, legalAttackers, legalBlockers, legalDefenders,
  menaceSatisfied, singleBlockSatisfied,
  needsFirstStrikeStep, tapAttackers,
} from './combat.js';
import {
  BLITZED,
  SURGED, ESCAPED, TRIBUTED, TRIBUTE_PAID, READ_AHEAD_CHAPTERS, BOUND_MANA_KEY,
  SQUADDED,
  createToken,
  DASHED, EVOKED, EXILED_ON_LEAVING, IMPENDED, KICKED, KICKED_FIRST, KICKED_SECOND, MARKERS, MYRIAD, REGENERATION, SEAT_CHOICE, TIME, addCounters, breakEndedPairs, putOntoBattlefield,
  counterSpell, destroy,
  recordExpiry,
  draw,
  canPayLife, lifeLocked, drawLater, energyOf, opponentsOf, exileCard, loseLife, mill, manifestCard, moveToGraveyard, moveToHand, sacrifice, spendEnergy,
  suspendedCast,
  madnessOffer, miracleOffer, declinedOffer,
  bounceToHand, gainControl, controlTermsHold, loseTheGame, modsFrom, poolOf, pump, removeEffectsFrom, scheduleDelayed, copySpellOnStack, setPool, spellLeavesStack,
  spendRegeneration, spendUmbraArmor, untapAll, phaseIn, phaseOut, emblemsOf, putOnTopOfLibrary, putOnBottomOfLibrary, shuffleLibrary,
  type EffectContext, type EffectFn, type PumpOptions, damageSourceRef, damagedThisTurn,
  chosenOption, CHOSEN_COLOR, CHOSEN_NAME, CHOSEN_TYPE, ENTERS_COUNTER_OPTION, dayNightAfter, establishDayNight, matchDayNight,
  staticEffect, takeInitiative, initiativeCard, cantLoseTheGame, legendRuleExempt, unspentManaRule,
  untapPermanent, answersFrom,
} from './effects.js';
import { legalActions, manaSources } from './legalActions.js';
import { EngineError, type GameState, type Outcome, type SeatIndex } from './types.js';
import { reducedCostText,
  EMPTY_POOL, addMana, canAfford, canPay, parseManaCost, payCost, solveTap,
  type ManaCost, type ManaPick, type ManaPool, type ManaType,
  phyrexianPayment, snowAsColours,
} from './mana.js';
import { actionSeed, mulberry32, replaceSeat, seatLabel, seatName, shuffled } from './internal.js';
import { DISGUISE_GRANT, DISGUISED_FACE_DOWN, NEW_TARGETS_FOR_THE_ANSWERED_COPY, RIOT, forTheEventPlayer, scriptFor, soleTargetSpecOf } from './scripts.js';
import { scriptForCard } from './derive.js';
import type {
  AbilityCost, AbilityDef, BoardSubjectFilter, CardScript, CardsDecisionSpec, ConditionFn, CountersDecisionSpec,
  DecisionSpec, DecisionSpecOf, ModeDef, PaymentFor, ReplacementEvent, TargetSpec, TriggerDef, TriggerEvent,
} from './scriptTypes.js';
import {
  isCardsDecision, isChoiceDecision, isCountersDecision, isNumberDecision, isTargetDecision,
  targetCount,
} from './scriptTypes.js';
import {
  BESTOW_TARGET, MUTATE_TARGET, boundToX, checkTargets, hasAnyLegalTargets, isLegalAttachment, legalTargets, liveTargets,
  stillHasLegalTarget, stillTheObject, targetSeqsFor,
} from './targeting.js';
import {
  COMBAT_STEPS, EMPTY_COMBAT, MAIN_STEPS, NO_PRIORITY_STEPS, STEPS, STEP_LABELS, targetKey,
  type ActivationTiming,
  type AttackedTarget, type DecisionAnswer, type SacrificedStats, type StackObject, type Step, type Target, type BoundMana,
} from './turnTypes.js';

export const MAX_HAND_SIZE = 7;

/**
 * This seat's maximum hand size (CR 402.2): seven, or none while it controls a permanent that says
 * "You have no maximum hand size" (D646) and still has its abilities.
 */
/** Whether a seat controls a live "untap during each other player's untap step" permanent (D661). */
function untapsDuringOthersUntap(state: GameState, seat: SeatIndex): readonly (true | 'artifacts' | 'creatures' | string)[] {
  // Every live one, since an Unwinding Clock and a Drumbellower together untap both kinds (D797).
  // A permanent that untaps only itself (D808) is listed by its id.
  const kinds: (true | 'artifacts' | 'creatures' | string)[] = [];
  for (const id of [...listAt(state, zoneKey(seat, 'battlefield')), ...emblemsOf(state, seat)]) {
    const inst = state.instances[id];
    if (inst === undefined || isFaceDownPermanent(inst) || allAbilitiesLost(state, inst)) continue;
    const kind = scriptForCard(state.cardDefs[inst.defKey])?.untapsDuringOthersUntap;
    if (kind !== undefined) kinds.push(kind === 'self' ? id : kind);
  }
  return kinds;
}

/**
 * Winter Orb and Static Orb (D1230): what `seat`'s untap step keeps tapped beyond `keep`. For each
 * live limit that reaches this seat, its tapped permanents of the limit's kind beyond the first
 * `count` stay tapped. **The engine picks which untap**, for every player: mana sources first, then
 * the highest mana value, then board order. A Winter Orb or Static Orb applies only while it is
 * untapped as the step begins.
 */
function untapLimited(state: GameState, seat: SeatIndex, keep: ReadonlySet<string>): ReadonlySet<string> {
  const limits: NonNullable<CardScript['untapLimit']>[] = [];
  for (const other of state.seats) {
    for (const id of listAt(state, zoneKey(other.index, 'battlefield'))) {
      const inst = state.instances[id];
      if (inst === undefined || isFaceDownPermanent(inst) || allAbilitiesLost(state, inst)) continue;
      const limit = scriptForCard(state.cardDefs[inst.defKey])?.untapLimit;
      if (limit === undefined || (limit.whose === 'you' && other.index !== seat)) continue;
      if (limit.whileUntapped === true && inst.tapped) continue;
      limits.push(limit);
    }
  }
  if (limits.length === 0) return keep;
  const kept = new Set(keep);
  const ofKind = (id: string, kind: NonNullable<CardScript['untapLimit']>['kind']): boolean => {
    const inst = state.instances[id];
    if (inst === undefined) return false;
    const ch = characteristicsOf(state, inst);
    if (kind === 'permanent') return true;
    if (kind === 'creature') return ch.isCreature;
    if (kind === 'nonbasic-land') return ch.isLand && !ch.typeLine.supertypes.some((t) => /^basic$/i.test(t));
    return hasType(ch.typeLine, kind);
  };
  const worth = (id: string): number => {
    const inst = state.instances[id]!;
    const script = scriptForCard(state.cardDefs[inst.defKey]);
    const mana = (script?.abilities ?? []).some((a) => a.produces !== undefined) || characteristicsOf(state, inst).isLand;
    return (mana ? 1000 : 0) + (state.cardDefs[inst.defKey]?.cmc ?? 0);
  };
  for (const limit of limits) {
    const tapped = listAt(state, zoneKey(seat, 'battlefield'))
      .filter((id) => state.instances[id]?.tapped === true && !kept.has(id) && ofKind(id, limit.kind));
    const chosen = [...tapped].sort((a, b) => worth(b) - worth(a)).slice(0, limit.count);
    for (const id of tapped) if (!chosen.includes(id)) kept.add(id);
  }
  return kept;
}

/**
 * Whether a permanent arriving now is one an opponent's "<kinds> your opponents control enter
 * tapped" covers (D787). Asked of the arriving permanent as it is, so a face-down one is a 2/2
 * creature with no name and no types but creature.
 */
function entersTappedByOpponents(state: GameState, arrival: NonNullable<GameState['instances'][string]>): boolean {
  const ch = characteristicsOf(state, arrival);
  const isKind = (kind: 'artifact' | 'creature' | 'land' | 'nonbasic-land' | 'permanent') => {
    if (kind === 'permanent') return true;
    if (kind === 'nonbasic-land') return ch.isLand && !ch.typeLine.supertypes.some((t) => /^basic$/i.test(t));
    if (kind === 'land') return ch.isLand;
    if (kind === 'creature') return ch.isCreature;
    return hasType(ch.typeLine, 'artifact');
  };
  // And everyone's (D2259): "Nonbasic lands enter tapped" (Zhao, the Moon Slayer), on any seat's side.
  return state.seats.some((other) => listAt(state, zoneKey(other.index, 'battlefield')).some((id) => {
    const inst = state.instances[id];
    if (inst === undefined || isFaceDownPermanent(inst) || allAbilitiesLost(state, inst)) return false;
    const script = scriptForCard(state.cardDefs[inst.defKey]);
    return (script?.allEnterTapped ?? []).some(isKind)
      || (other.index !== arrival.zoneSeat && (script?.opponentsEnterTapped ?? []).some(isKind));
  }));
}

/** Whether its controller's "<lands> you control enter untapped" covers an arrival (D1604). */
function entersUntappedByOwn(state: GameState, arrival: NonNullable<GameState['instances'][string]>): boolean {
  const ch = characteristicsOf(state, arrival);
  if (!ch.isLand) return false;
  return listAt(state, zoneKey(arrival.zoneSeat, 'battlefield')).some((id) => {
    const inst = state.instances[id];
    if (inst === undefined || isFaceDownPermanent(inst) || allAbilitiesLost(state, inst)) return false;
    return (scriptForCard(state.cardDefs[inst.defKey])?.ownEnterUntapped ?? [])
      .some((kind) => kind === 'land' || ch.typeLine.subtypes.some((s) => s.toLowerCase() === kind.toLowerCase()));
  });
}

export function maxHandSize(state: GameState, seat: SeatIndex): number {
  // "Players have no maximum hand size" (D1809): anybody's permanent says it for everyone.
  for (const other of state.seats) {
    if (other.eliminated) continue;
    for (const id of listAt(state, zoneKey(other.index, 'battlefield'))) {
      const inst = state.instances[id];
      if (inst === undefined || isFaceDownPermanent(inst) || allAbilitiesLost(state, inst)) continue;
      if (scriptForCard(state.cardDefs[inst.defKey])?.playersNoMaxHandSize === true) return Number.POSITIVE_INFINITY;
    }
  }
  // And an emblem that says so (D734), from the command zone.
  for (const id of [...listAt(state, zoneKey(seat, 'battlefield')), ...emblemsOf(state, seat)]) {
    const inst = state.instances[id];
    if (inst === undefined || isFaceDownPermanent(inst) || allAbilitiesLost(state, inst)) continue;
    if (scriptForCard(state.cardDefs[inst.defKey])?.noMaxHandSize === true) return Number.POSITIVE_INFINITY;
  }
  // D3007: each opponent's Jin-Gitaxias takes its number off.
  let reduction = 0;
  for (const other of state.seats) {
    if (other.index === seat || other.eliminated) continue;
    for (const id of listAt(state, zoneKey(other.index, 'battlefield'))) {
      const inst = state.instances[id];
      if (inst === undefined || isFaceDownPermanent(inst) || allAbilitiesLost(state, inst)) continue;
      reduction += scriptForCard(state.cardDefs[inst.defKey])?.opponentsMaxHandSizeReduction ?? 0;
    }
  }
  return Math.max(0, MAX_HAND_SIZE - reduction);
}

// ── Actions ──────────────────────────────────────────────────────────────────────────────────────

// The action shapes live in `turnTypes.ts` so `types.ts` can put them in the Action union
// without importing this module, which imports `types.ts` itself.
export type {
  AutoAction, AutoStartAction, AutoPlayLandAction, AutoCastAction, AutoActivateAction,
  AutoPassAction, AutoAttackAction, AutoBlockAction, AutoOrderAction, AutoDiscardAction,
} from './turnTypes.js';
export { AUTO_ACTION_TYPES, isAutoAction } from './turnTypes.js';

// ── Small readers ────────────────────────────────────────────────────────────────────────────────

const aliveSeats = (state: GameState): SeatIndex[] =>
  state.seats.filter((s) => !s.eliminated).map((s) => s.index);

function nextAlive(state: GameState, from: SeatIndex): SeatIndex {
  const n = state.seats.length;
  for (let step = 1; step <= n; step++) {
    const idx = (from + step) % n;
    if (state.seats[idx]?.eliminated === false) return idx;
  }
  return from;
}

/** Whether a live permanent of one of `seat`'s opponents skips its extra turns (D1232, Stranglehold). */
function extraTurnSkipped(state: GameState, seat: SeatIndex): boolean {
  return state.seats.some((other) => other.index !== seat && listAt(state, zoneKey(other.index, 'battlefield')).some((id) => {
    const inst = state.instances[id];
    return inst !== undefined && !isFaceDownPermanent(inst) && !allAbilitiesLost(state, inst)
      && scriptForCard(state.cardDefs[inst.defKey])?.opponentsSkipExtraTurns === true;
  }));
}

/**
 * What `seat` may find when it searches a library (D1232): nothing under a Stranglehold or a
 * Mindlock Orb (`cant`), only the top N of a library under an Aven Mindcensor (`top`, the smallest
 * such N), or no limit (`null`).
 */
/** Whether `seat` controls a permanent with `sacrificeProtection` whose abilities stand (D1782). */
function sacrificeProtected(state: GameState, seat: SeatIndex): boolean {
  return listAt(state, zoneKey(seat, 'battlefield')).some((id) => {
    const inst = state.instances[id];
    if (inst === undefined || isFaceDownPermanent(inst) || allAbilitiesLost(state, inst)) return false;
    return scriptForCard(state.cardDefs[inst.defKey])?.sacrificeProtection === true;
  });
}

function searchLimitFor(
  state: GameState, seat: SeatIndex, effectController?: SeatIndex,
): { readonly cant: boolean; readonly top?: number; readonly cantOwn?: true } | null {
  let cant = false;
  let cantOwn = false;
  let top: number | undefined;
  for (const other of state.seats) {
    for (const id of listAt(state, zoneKey(other.index, 'battlefield'))) {
      const inst = state.instances[id];
      if (inst === undefined || isFaceDownPermanent(inst) || allAbilitiesLost(state, inst)) continue;
      const limit = scriptForCard(state.cardDefs[inst.defKey])?.searchLimit;
      if (limit === undefined || (limit.who !== 'everyone' && other.index === seat)) continue;
      // Ashiok, Dream Render (D1778): only their own library, for their own spell or ability.
      if (limit.who === 'opponents-own') {
        if (effectController === seat) cantOwn = true;
        continue;
      }
      if (limit.topN === undefined) cant = true;
      else top = Math.min(top ?? limit.topN, limit.topN);
    }
  }
  return !cant && !cantOwn && top === undefined ? null
    : { cant, ...(top === undefined ? {} : { top }), ...(cantOwn ? { cantOwn: true as const } : {}) };
}

/**
 * Whose turn comes next, and the extra turns left after it (D1132): the newest extra turn of a
 * player still in the game, or else the next seat in order. Extra turns of eliminated players are
 * dropped (CR 800.4a: what they would have done does not happen).
 */
function takeExtraTurn(state: GameState): {
  activeSeat: SeatIndex; extraTurns?: readonly SeatIndex[]; extraTurnResume?: SeatIndex; skippedTurns?: readonly SeatIndex[];
  doomedExtraTurns?: GameState['doomedExtraTurns'];
  /** The spell whose extra turn this is, when that turn ends in a loss (D1493). */
  doomedBy?: string;
} {
  const owed = [...(state.extraTurns ?? [])];
  // A doom whose turn is popped goes with it, taken or skipped (D1493).
  const doomsLeft = () => {
    const left = (state.doomedExtraTurns ?? []).filter((doom) => doom.at < owed.length);
    return left.length === 0 ? undefined : left;
  };
  while (owed.length > 0) {
    const seat = owed.pop()!;
    const doom = (state.doomedExtraTurns ?? []).find((entry) => entry.at === owed.length);
    // Stranglehold (D1232): an opponent's extra turn is skipped.
    if (extraTurnSkipped(state, seat)) continue;
    if (state.seats[seat]?.eliminated === false) {
      return {
        activeSeat: seat,
        extraTurns: owed.length === 0 ? undefined : owed,
        extraTurnResume: state.extraTurnResume ?? state.activeSeat,
        doomedExtraTurns: doomsLeft(),
        ...(doom === undefined ? {} : { doomedBy: doom.source }),
      };
    }
  }
  /*
    Skipped turns (D1681, CR 500.11): the regular order passes over a player who owes one, once per
    turn owed. At most one round of the table, so a table where every player owes turns still moves.
  */
  let seat = nextAlive(state, state.extraTurnResume ?? state.activeSeat);
  const skipped = [...(state.skippedTurns ?? [])];
  for (let i = 0; i < state.seats.length; i++) {
    const at = skipped.indexOf(seat);
    if (at < 0) break;
    skipped.splice(at, 1);
    seat = nextAlive(state, seat);
  }
  return {
    activeSeat: seat, extraTurns: undefined, extraTurnResume: undefined,
    doomedExtraTurns: undefined,
    ...(state.skippedTurns === undefined ? {} : { skippedTurns: skipped.length === 0 ? undefined : skipped }),
  };
}

/** The seat whose turn comes before `from`. `startAutomation` needs it to begin on the right seat. */
function prevAlive(state: GameState, from: SeatIndex): SeatIndex {
  const n = state.seats.length;
  for (let step = 1; step <= n; step++) {
    const idx = ((from - step) % n + n) % n;
    if (state.seats[idx]?.eliminated === false) return idx;
  }
  return from;
}

/** How many cards a seat still owes the bottom of its library after mulliganing (CR 103.4c). */
export function bottomOwed(state: GameState, seat: SeatIndex): number {
  const mulligans = state.seats[seat]?.mulligans ?? 0;
  if (mulligans === 0) return 0;
  return Math.min(mulligans, listAt(state, zoneKey(seat, 'hand')).length);
}

/**
 * Creatures a seat may sacrifice to pay for one of `source`'s abilities.
 *
 * Empty when the cost asks for no sacrifice, which is also how `legalActions` tells an ability
 * that needs one from an ability that does not.
 */
/**
 * Conspire's creatures (D926): untapped creatures this seat controls that share a colour with the
 * spell, weakest first, so the two the engine taps are the two that matter least.
 */
export function conspireOptions(state: GameState, seat: SeatIndex, source: string, colours: readonly string[]): string[] {
  return listAt(state, zoneKey(seat, 'battlefield')).filter((id) => {
    const inst = state.instances[id];
    if (inst === undefined || id === source || inst.tapped) return false;
    const ch = characteristicsOf(state, inst);
    return ch.isCreature && ch.colors.some((colour) => colours.includes(colour));
  }).sort((a, b) => characteristicsOf(state, state.instances[a]!).power - characteristicsOf(state, state.instances[b]!).power);
}

/**
 * Emerge's sacrifices (D929): creatures this seat controls whose mana value, taken off the emerge
 * cost's generic part, leaves a cost `affordable` says yes to.
 */
export function emergeOptions(
  state: GameState, seat: SeatIndex, source: string, cost: string, affordable: (text: string) => boolean,
): string[] {
  return listAt(state, zoneKey(seat, 'battlefield')).filter((id) => {
    const inst = state.instances[id];
    if (inst === undefined || id === source || !characteristicsOf(state, inst).isCreature) return false;
    const reduced = reducedCostText(cost, state.cardDefs[inst.defKey]?.cmc ?? 0);
    return reduced !== null && affordable(reduced);
  });
}

/** Casualty N's sacrifices (D923): creatures this seat controls with power N or greater, by live power. */
export function casualtyOptions(state: GameState, seat: SeatIndex, source: string, n: number): string[] {
  return listAt(state, zoneKey(seat, 'battlefield')).filter((id) => {
    const inst = state.instances[id];
    if (inst === undefined || id === source) return false;
    const ch = characteristicsOf(state, inst);
    return ch.isCreature && ch.power >= n;
  });
}

export function sacrificeOptions(
  state: GameState, seat: SeatIndex, source: string, cost: AbilityCost,
): string[] {
  if (cost.sacrifice === undefined) return [];
  const kind = cost.sacrifice;
  return listAt(state, zoneKey(seat, 'battlefield')).filter((id) => {
    if (kind.startsWith('another-') && id === source) return false;
    const inst = state.instances[id];
    if (inst === undefined) return false;
    const ch = characteristicsOf(state, inst);
    /*
      An artifact cost eats artifacts, and an artifact **creature** counts for both: a card that is
      both is both (CR 205.2b). Read off `characteristicsOf` rather than the printed type line, so a
      land animated into an artifact creature is eligible and a Mutavault is not.

      Note what this *does* include: the source itself. An Arcbound Ravager is an artifact, and
      sacrificing it to its own ability is a legal if pointless play — the printed card says
      "sacrifice an artifact", not "another artifact", and refusing it here would be the engine
      inventing a restriction. The bot will not do it, because feeding the thing you are growing is
      never the cheapest creature it could feed.
    */
    // "An artifact or creature" is either, and a card that is both is still one sacrifice.
    const artifact = hasType(ch.typeLine, 'artifact');
    const land = hasType(ch.typeLine, 'land');
    const rightKind = kind === 'artifact' || kind === 'another-artifact' ? artifact
      : kind === 'artifact-or-creature' || kind === 'another-creature-or-artifact' ? artifact || ch.isCreature
        : kind === 'land' ? land
          : kind === 'artifact-or-land' || kind === 'another-artifact-or-land' ? artifact || land
            : kind === 'token' ? inst.isToken
              : kind === 'permanent' || kind === 'another-permanent' ? true
                : kind === 'nontoken-permanent' ? !inst.isToken
                  : kind === 'nonland-permanent' ? !land
                  // D1343's three.
                  : kind === 'nontoken-creature' ? ch.isCreature && !inst.isToken
                  : kind === 'nontoken-artifact' ? artifact && !inst.isToken
                  : kind === 'noncreature-artifact' ? artifact && !ch.isCreature
                  : kind === 'enchantment' ? hasType(ch.typeLine, 'enchantment')
                  // Bargain's (D1471): any of the three, a token of any kind included.
                  : kind === 'artifact-enchantment-or-token' ? artifact || hasType(ch.typeLine, 'enchantment') || inst.isToken
                  // Skullport Merchant's (D1822): a creature other than the source, or a Treasure.
                  : kind === 'another-creature-or-treasure' ? ch.isCreature || (artifact && hasSubtype(ch.typeLine, 'treasure'))
                  // Final Flare's (D1837).
                  : kind === 'creature-or-enchantment' ? ch.isCreature || hasType(ch.typeLine, 'enchantment')
                    : ch.isCreature;
    if (!rightKind) return false;
    // D1932: a printed description, read as the permanent reader reads it.
    if (cost.sacrificeDescribed !== undefined && !cost.sacrificeDescribed.matches(state, id)) return false;
    // "Sacrifice a green creature" (D686): one of the named colours, live.
    if (cost.sacrificeColours !== undefined && !cost.sacrificeColours.some((colour) => ch.colors.includes(colour))) {
      return false;
    }
    // "Sacrifice another Vampire or Zombie": one of the named subtypes, read where the kind was.
    return cost.sacrificeSubtypes === undefined
      || cost.sacrificeSubtypes.some((sub) => hasSubtype(ch.typeLine, sub));
  });
}

/**
 * What a sacrifice cost eats, in words a refusal can use: "creature", "artifact", "artifact or
 * creature", or the subtype where the cost names one ("Goblin").
 */
export function sacrificeWords(
  cost: {
    readonly sacrifice?: AbilityCost['sacrifice']; readonly sacrificeSubtypes?: readonly string[];
    readonly sacrificeColours?: readonly string[];
    readonly sacrificeDescribed?: { readonly words: string };
  },
): string {
  if (cost.sacrificeDescribed !== undefined) return cost.sacrificeDescribed.words;
  if (cost.sacrificeColours !== undefined && cost.sacrificeColours.length > 0) {
    const words: Record<string, string> = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };
    return `${cost.sacrificeColours.map((c) => words[c] ?? c).join(' or ')} ${sacrificeWords({ ...cost, sacrificeColours: undefined })}`;
  }
  if (cost.sacrificeSubtypes !== undefined && cost.sacrificeSubtypes.length > 0) {
    return cost.sacrificeSubtypes.join(' or ');
  }
  switch (cost.sacrifice) {
    case 'artifact': case 'another-artifact': return 'artifact';
    case 'artifact-or-creature': case 'another-creature-or-artifact': return 'artifact or creature';
    case 'another-creature-or-treasure': return 'creature or Treasure';
    case 'creature-or-enchantment': return 'creature or enchantment';
    case 'land': return 'land';
    case 'artifact-or-land': case 'another-artifact-or-land': return 'artifact or land';
    case 'token': return 'token';
    case 'permanent': return 'permanent';
    case 'nontoken-permanent': return 'nontoken permanent';
    case 'nonland-permanent': return 'nonland permanent';
    case 'nontoken-creature': return 'nontoken creature';
    case 'nontoken-artifact': return 'nontoken artifact';
    case 'noncreature-artifact': return 'noncreature artifact';
    case 'enchantment': return 'enchantment';
    case 'artifact-enchantment-or-token': return 'artifact, enchantment, or token';
    default: return 'creature';
  }
}

/**
 * Cards a seat may discard to pay "Discard a card" on one of `source`'s abilities (D579).
 *
 * The whole hand but the card the ability is printed on: that one is already being spent by its
 * own half of the cost when it is in the hand at all, and a card cannot pay twice.
 */
export function discardOptions(state: GameState, seat: SeatIndex, source: string): string[] {
  return listAt(state, zoneKey(seat, 'hand')).filter((id) => id !== source);
}

/**
 * Attackers this seat controls that nothing is blocking — ninjutsu's candidates (CR 702.49a).
 *
 * Read off `combat.attacks` rather than off the battlefield, because "unblocked attacker" is a fact
 * about the combat and not about the creature: a 2/2 sitting at home is not one, and a 2/2 that was
 * blocked and whose blocker has since died **still is not one**, because the `blockers` list is
 * what says an attack is blocked and nothing is removed from it (CR 509.1h).
 *
 * **And the defending seat has to have finished declaring**, which is an explicit check rather than
 * a consequence: `blockers` starts empty on every attack, so an attacker is not "unblocked" the
 * moment it is declared — it is unblocked once the player who could have blocked it has said they
 * did not. Without that line a ninja could be swapped in during the declare-attackers step, before
 * the defender had any say, which is the opposite of what the keyword is for.
 *
 * So this is the timing check as well as the candidate list, which is the shape every other cost
 * here has: the one fact the cost needs is the one fact that says when it may be paid.
 */
export function unblockedAttackersOf(state: GameState, seat: SeatIndex): string[] {
  return state.combat.attacks
    .filter((attack) => attack.blockers.length === 0
      && state.combat.blockersDeclaredBy.includes(attack.defender)
      && state.instances[attack.attacker]?.zoneSeat === seat
      && state.instances[attack.attacker]?.zone === 'battlefield')
    .map((attack) => attack.attacker);
}

/** Seats that have not yet settled on an opening hand. */
export function stillDeciding(state: GameState): SeatIndex[] {
  return state.seats.filter((s) => !s.eliminated && !state.kept.includes(s.index)).map((s) => s.index);
}

/**
 * The combat declaration the game is waiting for, if any.
 *
 * Declaring attackers and blockers are turn-based actions that happen as the step begins, before
 * anybody receives priority (CR 508.1, 509.1). So while one is outstanding nobody holds priority —
 * which is also what stops the attacking player from passing the blockers step away before the
 * defender has blocked, the bug this function exists to prevent.
 */
export function pendingDeclaration(
  state: GameState,
): { readonly kind: 'attackers' | 'blockers' | 'order'; readonly seats: readonly SeatIndex[] } | null {
  if (!state.automated) return null;
  /*
    Nothing is outstanding on a finished game (CR 104.1), and this is the one outstanding thing the
    game-over block in `engine.ts` cannot clear for itself.

    Every other question the engine can be holding is a **field** — a decision, a choice, a ward
    payment, an offered cast, a discard — and the block that ends the game sets each of them to
    null. A combat declaration is not a field: it is derived here from the step and the combat
    record, so a game that ended while somebody still owed attackers or blockers kept asking for
    them forever. The table reads it as a game-over screen that is also demanding a declaration,
    and `legalActions` offers nothing else while one is outstanding, so there is no way out of it.
  */
  if (state.finished) return null;
  if (state.step === 'declare-attackers' && !state.combat.attackersDeclared) {
    return { kind: 'attackers', seats: [state.activeSeat] };
  }
  if (state.step === 'declare-blockers') {
    const defenders = [...new Set(state.combat.attacks.map((a) => a.defender))].filter(
      (seat) => !state.combat.blockersDeclaredBy.includes(seat) && state.seats[seat]?.eliminated === false,
    );
    if (defenders.length > 0) return { kind: 'blockers', seats: defenders };
    /*
      And then the attacking player's damage assignment order (CR 509.2), which is the third
      turn-based action in combat and belongs here for the same reason as the other two: nobody
      holds priority while it is outstanding, so a UI keyed on priority alone would show an empty
      table waiting on nothing.

      After every defender has declared, never before: in a pod the order can only be settled once
      all the blocks are in, and the question is about the whole swing rather than one attack.
    */
    if (!state.combat.damageOrdered && damageOrdersOwed(state, state.activeSeat).length > 0) {
      return { kind: 'order', seats: [state.activeSeat] };
    }
  }
  return null;
}

/**
 * "Whenever ~ attacks and isn't blocked" for every attacker nobody blocked (CR 509.1h).
 *
 * One function with two callers, because a seat can come to have declared blockers in two
 * different ways: it said so (`auto:block`), or it had nothing that could legally block and the
 * step said so for it. Each caller asks only once — whichever of them leaves no blocker
 * declaration outstanding is the one that raises — so an attacker's trigger fires exactly once
 * however the blocks came in.
 *
 * Not called when a declaration is still owed: in a pod one defender's blocks say nothing about
 * whether another is about to block the same creature.
 */
export function raiseUnblockedAttacks(state: GameState): GameState {
  if (pendingDeclaration(state)?.kind === 'blockers') return state;
  let next = state;
  for (const attack of state.combat.attacks) {
    if (attack.blockers.length > 0) continue;
    next = raise(
      next,
      {
        kind: 'attacks-unblocked',
        subjectSeat: state.activeSeat,
        attacked: {
          defender: attack.defender,
          ...(attack.planeswalker === undefined ? {} : { planeswalker: attack.planeswalker }),
        },
      },
      state.activeSeat,
      attack.attacker,
    );
  }
  return next;
}

/**
 * Puts every delayed trigger this step is the moment for onto the stack, once each (CR 603.7).
 *
 * Called on entering every step rather than only the two that cards currently name, because the
 * mechanism is about *a* step and a card that says "at the beginning of the next upkeep" would
 * otherwise need a second place to be remembered.
 *
 * Three rules worth naming. It fires **once**: the entry is dropped whether or not the ability
 * does anything, because the trigger has happened. It fires from wherever its source has got to —
 * a Flickerwisp destroyed before the end step still gives the card back, because the delayed
 * ability stopped belonging to it the moment it was created (CR 603.7d). And "the **next**" one
 * cannot be the step it was created in: a delayed trigger made during an end step waits for the
 * following turn's (CR 603.7b).
 */
function fireDelayed(from: GameState, step: Step): GameState {
  if (from.delayed.length === 0) return from;
  // A death watch (D1222) lasts the turn it was made in, and is dropped on the next turn's first step.
  // Not a lasting one (D1420): earthbend's watch is for the rest of the game.
  const stale = from.delayed.filter((entry) => (entry.onDeath === true || entry.onNextCast !== undefined)
    && entry.lasting !== true && entry.createdTurn !== from.turn);
  const state = stale.length === 0 ? from : { ...from, delayed: from.delayed.filter((entry) => !stale.includes(entry)) };
  const due = state.delayed.filter((entry) => {
    if (entry.onDeath === true || entry.onNextCast !== undefined) return false;
    if (entry.step !== step) return false;
    if (entry.of === 'you' && state.activeSeat !== entry.controller) return false;
    return !(entry.createdTurn === state.turn && entry.createdStep === step);
  });
  if (due.length === 0) return state;
  let next: GameState = { ...state, delayed: state.delayed.filter((e) => !due.includes(e)) };
  for (const entry of due) {
    /*
      "That creature" is the object the ability was scheduled about, not whatever now wears its id
      (CR 400.7).

      `relocate` hands a card back its own instance id, so a creature blinked out and straight back
      reads as present — and a Thicket Basilisk's "destroy the creature it fought" killed the
      Cloudshifted blocker that the rules say it can no longer find. The entry still fires, because
      the trigger has happened (CR 603.7d); what it loses is its subject, and every effect that
      reads one already does nothing without it. See `DelayedTrigger.subjectSeq`.
    */
    const sameObject = entry.subject === undefined || entry.subjectSeq === undefined
      || (next.instances[entry.subject]?.objectSeq ?? 0) === entry.subjectSeq;
    next = pushAbility(
      next, entry.source, entry.controller, entry.abilityIndex, [], 'triggered', entry.description,
      entry.subject === undefined || !sameObject ? {} : { subject: entry.subject },
    );
    // An engine-known ability (D696) says so on the stack object, which is how it resolves.
    if (entry.builtin !== undefined) {
      const top = next.stackOrder[next.stackOrder.length - 1]!;
      next = { ...next, stackObjects: { ...next.stackObjects, [top]: { ...next.stackObjects[top]!, builtin: entry.builtin } } };
    }
  }
  return next;
}

export const stackTop = (state: GameState): StackObject | undefined => {
  const id = state.stackOrder[state.stackOrder.length - 1];
  return id === undefined ? undefined : state.stackObjects[id];
};

/**
 * Which of a dash card's triggers is the return to hand.
 *
 * Found rather than declared, the way unearth's `delayedIndexOf` finds its exile: a delayed trigger
 * is scheduled by index, and an index written beside the keyword is an index that eventually
 * disagrees with the list it points into. A card with dash carries exactly one `delayed` trigger —
 * `dashReturn()` is what builds it, and a test holds the rule — so the search cannot be ambiguous
 * for anything in this pool.
 */
const dashReturnIndex = (script: CardScript | undefined): number =>
  (script?.triggers ?? []).findIndex((trigger) => trigger.delayed === true
    && trigger.on.kind === 'step' && trigger.on.step === 'end');

/** Rebound's own delayed trigger, the same arrangement one step of the turn earlier. */
const reboundCastIndex = (script: CardScript | undefined): number =>
  (script?.triggers ?? []).findIndex((trigger) => trigger.delayed === true
    && trigger.on.kind === 'step' && trigger.on.step === 'upkeep');

const scriptOf = (state: GameState, instanceId: string): CardScript | undefined => {
  const inst = state.instances[instanceId];
  if (inst === undefined || isFaceDownPermanent(inst)) return undefined;
  /*
    `scriptForCard` rather than `scriptFor`, so a permanent nobody wrote a script for still has the
    abilities its own data states — which for a land means the mana ability that is the whole card.
    A hand-written script always wins, so every card in the pool reads exactly as before. This is
    the chokepoint every activation goes through, which is why it is the one that had to change:
    without it a derived land would be *offered* in `legalActions` and then refused here.
  */
  return scriptForCard(state.cardDefs[inst.defKey]);
};

/**
 * The script of what a stack object is, or none while it is a face-down spell (CR 707.4).
 *
 * The stack's counterpart to `scriptOf`, and for the same reason: a face-down creature spell has no
 * text, so it has no targets to check, no questions to ask, no effect to run on resolution and no
 * "enters with counters" clause. Four readers in this file ask for a stack object's script and all
 * four go through here, because a face-down spell that resolved with its card's `onResolve` would
 * be a morph that did the card's trick for {3} and then sat there as a 2/2.
 *
 * An ability on the stack is never face down: it has no card of its own, and `instances[object.id]`
 * is undefined for it, which is why the check is on the instance rather than on the kind.
 */
const scriptOnStack = (state: GameState, object: StackObject): CardScript | undefined => {
  const inst = state.instances[object.id];
  if (inst !== undefined && isFaceDownObject(inst)) return undefined;
  /*
    `scriptForCard`, for the same reason `scriptOf` above uses it — and this is the one that was
    missed, which cost a derived cycling land its cantrip.

    The first wiring covered the *battlefield* lookups: offering an ability, paying for it,
    arriving tapped. It did not cover this one, and the symptom is the worst shape available: the
    ability was offered correctly, the cost was paid, the card went to the graveyard, the ability
    went on the stack, it resolved — and nothing happened, because the script this looks the
    `effect` up in was the hand-written registry, which has no entry for a derived card. No error,
    no refusal, a card that silently did half of what it reads.

    An ability on the stack is also the *only* lookup that can reach a card no longer in play: a
    cycling cost discards the card as it is activated, so by the time this runs the only thing left
    is `cardDefs[object.cardKey]`. That is exactly what `scriptForCard` takes.
  */
  const def = state.cardDefs[object.cardKey];
  const script = scriptForCard(def);
  // A creature with no rules text has no script and nothing to automate, which riot changes (D711).
  const own = script ?? (def !== undefined && def.oracleText.trim() === '' ? { name: def.name } as CardScript : undefined);
  return riotGranted(state, object, own) ? { ...own!, ...RIOT } as CardScript : script;
};

/**
 * Whether this seat's draw step is skipped (D719, `CardScript.skipsDrawStep`): it controls a
 * permanent that says so, face up and with its abilities.
 */
function skipsDrawStep(state: GameState, seat: SeatIndex): boolean {
  return [...listAt(state, zoneKey(seat, 'battlefield')), ...emblemsOf(state, seat)].some((id) => {
    const inst = state.instances[id];
    if (inst === undefined || isFaceDownPermanent(inst) || allAbilitiesLost(state, inst)) return false;
    return scriptForCard(state.cardDefs[inst.defKey])?.skipsDrawStep === true;
  });
}

/**
 * Riot from a permanent's static (D711, `CardScript.grantsRiot`): a nontoken creature spell —
 * not a copy, which would become a token — whose controller controls an untouched Rhythm of the
 * Wild, and whose own script asks nothing (one that already has riot, or another question, keeps
 * its own). A card the engine cannot play has no script and is left alone; a vanilla creature
 * also has none, and is given an empty one to carry the question.
 */
function riotGranted(state: GameState, object: StackObject, script: CardScript | undefined): boolean {
  if (object.kind !== 'spell' || script === undefined || object.copyOf !== undefined) return false;
  if (script.entersChoice !== undefined || (script.decisions ?? []).length > 0) return false;
  if (!hasType(parseTypeLine(state.cardDefs[object.cardKey]?.typeLine), 'creature')) return false;
  return [...listAt(state, zoneKey(object.controller, 'battlefield')), ...emblemsOf(state, object.controller)].some((id) => {
    const inst = state.instances[id];
    if (inst === undefined || isFaceDownPermanent(inst) || allAbilitiesLost(state, inst)) return false;
    return scriptForCard(state.cardDefs[inst.defKey])?.grantsRiot === true;
  });
}

/**
 * An **activated** ability a continuous effect handed a permanent, looked up from the reference
 * `grantedAbilitiesOn` built (CR 113.6).
 *
 * The grantor's card key first and its name as the fallback, which is D511's lesson arriving
 * before the bug does: `scriptFor` is a lookup in the hand-written registry, so a *compiled*
 * grantor — which is every card this field exists for — has no entry there, and the three sites
 * that looked a granted trigger up by name alone were a grant that was installed and never fired.
 * The name is kept for a hand-written card that grants one, exactly as the trigger sites do.
 *
 * One function rather than the lookup inlined at each of the three places that needs it — offering
 * the ability, paying for it, resolving it — because those three disagreeing is the failure this
 * engine has already had once.
 */
export function grantedAbilityFor(
  state: GameState, ref: GrantedTriggerRef,
): AbilityDef | undefined {
  const def = ref.defKey === undefined ? undefined : state.cardDefs[ref.defKey];
  // A merged card's own (D1987).
  if (ref.own === true) return (def === undefined ? undefined : scriptForCard(def))?.abilities?.[ref.index];
  return (def === undefined ? undefined : scriptForCard(def))?.grantedAbilities?.[ref.index]
    ?? scriptFor(ref.card)?.grantedAbilities?.[ref.index];
}

/**
 * The key an "Activate only once each turn" record is written under (CR 602.5f).
 *
 * `CardInstance.abilityUsedTurn` is keyed by ability, and a *granted* ability has no index on the
 * host's own script — index 0 of a granted ability and index 0 of a printed one are different
 * abilities on the same permanent, and sharing a key would make using one lock out the other. So a
 * granted one is keyed by the grantor as well, and by its card key rather than its name because
 * two cards may share a name no more than two Auras granting the same ability may share a record.
 *
 * Exported because `legalActions` and `autoActions` both read it and a client reads neither: the
 * two deciding this differently is an ability offered and then refused (D67).
 */
export function abilityUseKey(abilityIndex: number, grantedBy?: GrantedTriggerRef): string {
  if (grantedBy === undefined) return String(abilityIndex);
  return `g:${grantedBy.defKey ?? grantedBy.card}:${abilityIndex}`;
}

/**
 * The same record, for a **triggered** ability that may only trigger once a turn (D532).
 *
 * `t:` in front, and the namespace is the whole point: a card's triggers and its activated
 * abilities are indexed separately, so index 0 of the one and index 0 of the other are different
 * abilities on the same permanent and `abilityUseKey`'s bare `"0"` would have them share a record.
 * Basim Ibn Ishaq is not in the pool yet, but the card shape that breaks it is ordinary — a
 * permanent with a once-a-turn trigger and a once-a-turn activated ability — and the collision
 * would have been silent: using one would lock out the other for the turn.
 *
 * Built on `abilityUseKey` rather than beside it so the granted case has one answer rather than
 * two. See that function for why a granted ability is keyed by its grantor as well.
 */
/** What a number answer the engine pays costs (D1379): `perX` generic each, or `perUnit` repeated (D2122). */
function paidXCost(payX: { readonly perX: number; readonly perUnit?: string }, amount: number): string {
  return payX.perUnit !== undefined ? payX.perUnit.repeat(Math.max(0, amount)) : `{${amount * payX.perX}}`;
}

export function triggerFireKey(abilityIndex: number, grantedBy?: GrantedTriggerRef): string {
  return `t:${abilityUseKey(abilityIndex, grantedBy)}`;
}

/**
 * When an activated ability's printed "Activate only during …" clause lets it be activated
 * (CR 602.5d), as the three clauses the corpus actually prints.
 *
 * **Not `atSorcerySpeed`, and the difference is the whole reason this exists.** Sorcery timing is
 * four conditions — your turn, your main phase, an empty stack and priority — and a card that says
 * only "during your turn" means *one* of them. Reusing the sorcery check would have refused an
 * Apprentice Sorcerer in its own upkeep and in response to anything, which the card allows.
 *
 * Priority is not asked here either, because it is not this clause's business: the generic
 * machinery around every activated ability already requires it, and folding it in would make the
 * same mistake one layer down.
 *
 *  - `'your-turn'` — the active seat is yours, and nothing else (8 cards).
 *  - `'your-upkeep'` — that, in the upkeep step (6 cards).
 *  - `'before-attackers'` — that, in any step strictly earlier than declare-attackers (18 cards).
 *  - `'combat'` — "Activate only during combat" (D1293, Najeela): any player's combat phase, its
 *    beginning to its end (CR 506.1), on anybody's turn.
 *  - `'declare-blockers'` — "Activate only during the declare blockers step", on anybody's turn.
 *
 * **The step boundary is the right line for the last one** rather than an approximation of it: CR
 * 508.1 gives nobody priority in the declare-attackers step until attackers have been declared, so
 * "before attackers are declared" and "before the declare-attackers step" are the same window for
 * anybody who could act. The index comparison reads `STEPS`, which is in turn order, so a step
 * inserted later lands on the correct side of it without this changing.
 */
export function atActivationTiming(
  state: GameState, seat: SeatIndex, timing: ActivationTiming,
): boolean {
  // The two that are not about whose turn it is (D1293).
  if (timing === 'combat') return (COMBAT_STEPS as readonly string[]).includes(state.step);
  if (timing === 'declare-blockers') return state.step === 'declare-blockers';
  if (state.activeSeat !== seat) return false;
  if (timing === 'your-turn') return true;
  if (timing === 'your-upkeep') return state.step === 'upkeep';
  return STEPS.indexOf(state.step) < STEPS.indexOf('declare-attackers');
}

/** Sorcery timing: your own main phase, empty stack, and you hold priority. */
export function atSorcerySpeed(state: GameState, seat: SeatIndex): boolean {
  return (
    state.activeSeat === seat &&
    state.priority === seat &&
    state.stackOrder.length === 0 &&
    (MAIN_STEPS as readonly string[]).includes(state.step)
  );
}

// ── Priority and steps ───────────────────────────────────────────────────────────────────────────

/** After anything happens, the active player gets priority and everybody's passes are forgotten. */
/**
 * Hands priority back, unless something is blocking the game.
 *
 * The guard is here rather than at each call site because most actions end in
 * `resetPriority(settle(...))` and `settle` is where a trigger that needs aiming gets raised — so
 * an action that stopped the game to ask a question would otherwise hand priority straight back
 * over the top of it. Nobody holds priority while a question, a discard or a declaration is
 * outstanding, and a state that says otherwise makes a table offer a move the engine then refuses
 * for as long as the question stands.
 */
function resetPriority(state: GameState, to: SeatIndex = state.activeSeat): GameState {
  const blocked = state.openingHands || state.pendingDecision !== null || state.pendingChoice !== null
    || state.pendingPayment !== null || state.pendingOfferedCast !== null
    || state.pendingDredge !== null
    || state.pendingDiscard !== null || pendingDeclaration(state) !== null;
  if (blocked) return { ...state, priority: null, passed: [] };
  return { ...state, priority: to, passed: [] };
}

/**
 * Mana pools empty whenever a step or phase ends (CR 500.4), except the mana an effect said is not
 * lost this turn (D1034, `GameState.keptMana`): what remains of it stays, and the record shrinks to
 * what stayed, since what was spent is gone.
 */
const emptyPools = (state: GameState): GameState => {
  const kept = state.keptMana ?? {};
  // Mana kept until end of combat (D1138) is lost as the end of combat step ends.
  const combatKept = state.step === 'end-combat' ? {} : state.keptManaCombat ?? {};
  const pools: Record<string, ManaPool> = {};
  const turnLeft: Record<string, ManaPool> = {};
  const combatLeft: Record<string, ManaPool> = {};
  for (const seat of new Set([...Object.keys(kept), ...Object.keys(combatKept), ...Object.keys(state.pools)])) {
    const pool = (state.pools[seat] ?? {}) as Record<string, number>;
    const turnKeep = (kept[seat] ?? {}) as Record<string, number>;
    const combatKeep = (combatKept[seat] ?? {}) as Record<string, number>;
    const stays: Record<string, number> = {};
    const turnStays: Record<string, number> = {};
    const combatStays: Record<string, number> = {};
    for (const type of new Set([...Object.keys(turnKeep), ...Object.keys(combatKeep)])) {
      const have = pool[type] ?? 0;
      const fromCombat = Math.min(combatKeep[type] ?? 0, have);
      const fromTurn = Math.min(turnKeep[type] ?? 0, have - fromCombat);
      if (fromCombat > 0) combatStays[type] = fromCombat;
      if (fromTurn > 0) turnStays[type] = fromTurn;
      if (fromCombat + fromTurn > 0) stays[type] = fromCombat + fromTurn;
    }
    // A permanent that keeps unspent mana, or turns it into another type (D1834): the rest of the
    // pool, after what an effect kept, stays as it is or becomes that type.
    const rule = Object.values(pool).some((n) => n > 0) ? unspentManaRule(state, Number(seat) as SeatIndex) : null;
    if (rule !== null && (rule.all || rule.types.size > 0 || rule.becomes !== null)) {
      for (const [type, have] of Object.entries(pool)) {
        const rest = have - (stays[type] ?? 0);
        if (rest <= 0) continue;
        const into = rule.all || rule.types.has(type as ManaType) ? type : rule.becomes;
        if (into !== null) stays[into] = (stays[into] ?? 0) + rest;
      }
    }
    if (Object.keys(stays).length > 0) pools[seat] = stays as ManaPool;
    if (Object.keys(turnStays).length > 0) turnLeft[seat] = turnStays as ManaPool;
    if (Object.keys(combatStays).length > 0) combatLeft[seat] = combatStays as ManaPool;
  }
  // Restricted mana (D1397) is never kept: it empties with the pool it is part of.
  return { ...state, pools, keptMana: turnLeft, keptManaCombat: combatLeft, boundMana: {} };
};

/**
 * Moves to the next step, doing whatever that step does on the way in.
 *
 * Loops rather than recurses, because several steps in a row can be empty — nobody has anything to
 * do in the beginning-of-combat step of a turn with no creatures — and each one has to be entered
 * and left properly rather than skipped over.
 */
function advanceStep(state: GameState): GameState {
  let next = emptyPools(state);
  for (let guard = 0; guard < 64; guard++) {
    const index = STEPS.indexOf(next.step);
    const isLast = index === STEPS.length - 1;
    let step: Step = isLast ? 'untap' : (STEPS[index + 1] as Step);

    if (isLast) {
      // Cleanup has finished: the turn ends and the next player's begins.
      const previous = next.activeSeat;
      const { doomedBy, ...taken } = takeExtraTurn(next);
      next = {
        // Empty again here (D1034): this loop can walk from the end step into the next turn's
        // upkeep in one call, and mana kept "until end of turn" was still kept when it began.
        // The cleanup step has cleared that record, so this empties everything.
        ...emptyPools(next),
        turn: next.turn + 1,
        // An extra turn first (D1132, CR 500.7): the most recently created, of a player still in it.
        ...taken,
        combat: EMPTY_COMBAT,
        // Added phases belong to the turn that made them (D726).
        extraPhases: undefined,
        extraPhaseRun: undefined,
      };
      /*
        A doomed extra turn (D1493): its player loses at the beginning of this turn's end step, as
        a delayed trigger from the spell, on the stack like any other (CR 603.7).
      */
      if (doomedBy !== undefined) {
        next = scheduleDelayed(next, {
          source: doomedBy, controller: next.activeSeat, abilityIndex: -1, step: 'end', of: 'you',
          builtin: 'lose', description: 'you lose the game',
        });
      }
      // And day or night may change, from what the turn that just ended cast (CR 726.3a, D593).
      // Neither stays neither here, so a change is always day to night or night to day.
      const was = next.dayNight ?? null;
      next = dayNightAfter(next, previous);
      if (next.dayNight !== was) next = raise(next, { kind: 'day-night' }, next.activeSeat);
    }

    /*
      Additional phases (D726, CR 500.8). At the end of a phase — the beginning phase ends after
      the draw step, combat after its end step, and a main phase is one step — the first added phase
      is run next, and when none are left the turn goes on to where it would have gone. An added
      main phase is a postcombat main step, so a combat followed by a main runs as one would.
    */
    const boundary = next.step === 'draw' || next.step === 'precombat-main'
      || next.step === 'end-combat' || next.step === 'postcombat-main';
    if (!isLast && boundary) {
      const queued = next.extraPhases ?? [];
      if (queued.length > 0) {
        const [phase, ...rest] = queued;
        const resume = next.extraPhaseRun?.resume ?? step;
        step = phase === 'beginning' ? 'untap' : phase === 'combat' ? 'begin-combat' : 'postcombat-main';
        next = { ...next, extraPhases: rest, extraPhaseRun: { resume } };
      } else if (next.extraPhaseRun !== undefined) {
        step = next.extraPhaseRun.resume;
        next = { ...next, extraPhaseRun: undefined };
      }
    }

    // Steps that exist only to hold a decision nobody can make are skipped rather than walked
    // through, so a turn with no creatures is not four extra rounds of passing.
    if (step === 'declare-attackers' && legalAttackers(next, next.activeSeat).length === 0) {
      step = 'end-combat';
    }
    // CR 508.1h: with no attackers declared, combat goes straight to its end.
    if (step === 'declare-blockers' && next.combat.attacks.length === 0) step = 'end-combat';
    // CR 510.4: the first-strike damage step only exists if something has first or double strike.
    if (step === 'first-strike-damage' && !needsFirstStrikeStep(next, next.combat)) step = 'combat-damage';
    // "Skip your draw step" (D719, CR 614.10): the step does not happen, so nothing in it does.
    if (step === 'draw' && skipsDrawStep(next, next.activeSeat)) step = 'precombat-main';
    /*
      A skip owed by an effect (D1682, CR 500.11): the active player's next untap step, draw step or
      combat phase does not happen, and the entry is spent. A combat phase skipped goes straight to
      the second main phase.
    */
    {
      const owed = next.skippedSteps ?? [];
      const kind = step === 'untap' ? 'untap' : step === 'draw' ? 'draw' : step === 'begin-combat' ? 'combat' : null;
      const at = kind === null ? -1 : owed.findIndex((entry) => entry.seat === next.activeSeat && entry.step === kind);
      if (at >= 0) {
        const left = owed.filter((_, i) => i !== at);
        next = { ...next, skippedSteps: left.length === 0 ? undefined : left };
        step = kind === 'untap' ? 'upkeep' : kind === 'draw' ? 'precombat-main' : 'postcombat-main';
      }
    }

    next = { ...next, step };
    next = onEnterStep(next, step);
    /*
      The step says so, for **every** step rather than for the two that happened to have a card
      (D434).

      `onEnterStep` used to raise this itself, from inside its `upkeep` and `end` cases, and the
      other eleven steps raised nothing. That was invisible for as long as the only cards asking
      were an upkeep card and an end-step card — and the compiler then started reading
      "At the beginning of combat on your turn" (262 legal corpus lines) and "At the beginning of
      your draw step" (18). Those cards compiled with `unread: []`, reported fully automated, and
      did nothing whatsoever, because no `begin-combat` or `draw` step event has ever existed. A
      probe confirmed it before this line was written: a compiled Luminarch Aspirant reached
      declare-attackers with no counter on anything, nothing on the stack and nothing in the log.

      So it is raised here, once, after the step's own turn-based action and before `fireDelayed` —
      which is the printed order either way: the untap, the draw, the lore counter and the
      monarch's card all happen as the step begins, and what triggers on the step goes on the stack
      after them.

      Every step, including `untap` and `cleanup`, which no prologue reads: a trigger raised in a
      step where nobody receives priority simply waits for the next step that grants it, which is
      the rule (CR 503.1). A list of "the steps a card can name" would be a second thing to keep in
      step with `TRIGGER_SHAPES`, and D433 is the entry about what two statements of one fact cost.

      That sentence is the **untap** step's rule. The cleanup step has its own (CR 514.3a): a
      trigger raised there gives the players priority there, and the step is run again. A step
      event raised on *entering* cleanup still falls through to the next turn, because no card
      prints one; the way a trigger really gets into a cleanup step is a discard to hand size, and
      `discard` and `finishCleanup` are where that rule lives (D568).
    */
    // D885: how many combat phases have begun this turn, for "if it's the first combat phase of the turn".
    if (step === 'begin-combat') next = { ...next, combatsThisTurn: (next.combatsThisTurn ?? 0) + 1 };
    next = raise(next, { kind: 'step', step }, next.activeSeat);
    // And anything that was scheduled for this step, after the step's own turn-based action: an
    // "at end of combat" ability goes on the stack in the end-of-combat step and is responded to
    // there, like any other trigger. See `fireDelayed`.
    next = fireDelayed(next, step);
    if (next.pendingDiscard !== null) return next;
    /*
      A cleanup step with something waiting gives priority there (CR 514.3a), and passing on an
      empty stack runs it again (`finishCleanup`). The discard path already did this; a delayed
      ability scheduled for cleanup did not, and was carried into the next turn's upkeep (D727,
      found while reading Necromancy's "at the beginning of the next cleanup step").
    */
    if (step === 'cleanup' && cleanupHolds(next)) return resetPriority(next);
    // A combat declaration is owed: nobody holds priority until it is made.
    if (pendingDeclaration(next) !== null) return { ...next, priority: null, passed: [] };
    // Stop at the first step where somebody actually gets priority.
    if (!(NO_PRIORITY_STEPS as readonly string[]).includes(step)) {
      return resetPriority(next);
    }
  }
  return next;
}

/**
 * How many chapters a Saga has, read off its own abilities.
 *
 * Derived rather than declared, which is the whole reason `saga` is a flag: a `chapters: 3` field
 * sitting beside the chapter triggers is a field that eventually disagrees with them, and the
 * consequence would be a Saga that never leaves or one that leaves a turn early.
 */
export const sagaChapters = (script: CardScript | undefined): number => {
  if (script?.saga !== true) return 0;
  let last = 0;
  for (const trigger of script.triggers ?? []) {
    if (trigger.on.kind === 'chapter') last = Math.max(last, trigger.on.n);
  }
  return last;
};

/**
 * Puts a lore counter on a Saga and raises the chapter that number means (CR 714.2b).
 *
 * One at a time, and raising per counter rather than per call, because the two are not the same
 * question: something that put two lore counters on a Saga at once would trigger both chapters, in
 * order, which is the rule. Nothing in this pool does that, and writing it the other way would
 * have been a decision to get wrong later for no saving now.
 *
 * The *counter* is the state and the chapter is what reaching a number means. That is why there is
 * no bookkeeping of which chapters have fired: the number on the card is the record.
 */
function addLore(state: GameState, id: string, amount = 1): GameState {
  let next = state;
  for (let i = 0; i < amount; i++) {
    const inst = next.instances[id];
    if (inst === undefined || inst.zone !== 'battlefield') break;
    const reached = (inst.counters['lore'] ?? 0) + 1;
    next = addCounters(next, id, 'lore', 1);
    // A counter that could not be put on (D1451, Solemnity) reaches no chapter.
    if ((next.instances[id]?.counters['lore'] ?? 0) !== reached) break;
    next = raise(next, { kind: 'chapter', n: reached }, inst.zoneSeat, id);
  }
  return next;
}

/** A lore counter on each Saga this seat controls, as its precombat main phase begins. */
function advanceSagas(state: GameState, seat: SeatIndex): GameState {
  let next = state;
  for (const id of [...listAt(state, zoneKey(seat, 'battlefield'))]) {
    const inst = next.instances[id];
    if (inst === undefined || inst.zone !== 'battlefield') continue;
    if (scriptOf(next, id)?.saga !== true) continue;
    next = addLore(next, id, 1);
  }
  return next;
}

/** What happens as a step begins, before anyone gets priority. */
/**
 * A time counter off each of this seat's suspended cards, and the cast the last one raises
 * (CR 702.62b, CR 702.62c).
 *
 * Two things worth saying about the shape. The **counter going to nothing is what "suspended" stops
 * meaning**: `addCounters` deletes a counter that reaches zero, so a card whose cast is declined or
 * impossible is left in exile with no time counters and is never offered again — which is the rule
 * ("it remains exiled") and costs no extra state to say.
 *
 * And **one card at a time**: an offer stops the table, so a seat with two cards finishing together
 * is asked about the first and the second keeps its zero until the next pass through here, which is
 * the next upkeep. Rare enough that the simple version is the right one, and the alternative — a
 * queue of pending casts — is a second mechanism for a case this pool cannot build.
 */
function tickSuspended(state: GameState, seat: SeatIndex): GameState {
  let next = state;
  let finished: string | undefined;
  for (const id of [...listAt(next, zoneKey(seat, 'exile'))]) {
    const inst = next.instances[id];
    if (inst === undefined || (inst.counters[TIME] ?? 0) <= 0) continue;
    next = addCounters(next, id, TIME, -1);
    // "Whenever a time counter is removed from ~ while it's exiled" (D1989), and "the last".
    next = raise(next, { kind: 'time-removed', last: (next.instances[id]?.counters[TIME] ?? 0) === 0 }, inst.zoneSeat, id);
    if ((next.instances[id]?.counters[TIME] ?? 0) === 0) {
      // Recorded for the log, because the cast that follows moves the card out of exile and takes
      // the evidence with it — see `GameState.expired`. Every card that finishes is recorded, not
      // only the one that gets to be cast now: the clock ran out either way.
      next = recordExpiry(next, id, TIME);
      if (finished === undefined) finished = id;
    }
  }
  if (finished === undefined || next.pendingOfferedCast !== null) return next;
  return suspendedCast(next, finished);
}

function onEnterStep(state: GameState, step: Step): GameState {
  let next = state;
  switch (step) {
    case 'untap':
      // Phasing first (CR 502.1): what phased out under this seat phases in, then everything untaps.
      {
        /*
          And, at the same moment, what has phasing phases out (D1023, CR 702.26a). Read before the
          phasing in, because the two are simultaneous: a permanent coming back this step is not
          one that was "phased-in" as the step began, so it stays in until the next one.
        */
        const phasing = listAt(next, zoneKey(next.activeSeat, 'battlefield')).filter((id) => {
          const inst = next.instances[id];
          return inst !== undefined && characteristicsOf(next, inst).keywords.has('phasing');
        });
        next = phaseOut(phaseIn(next, next.activeSeat), phasing);
      }
      /*
        "You may choose not to untap ~ during your untap step" (D1041, CR 502.3): kept tapped while
        it holds a "for as long as ~ remains tapped" control change (D1040), the one reason to.
        Only in its controller's own untap step: Seedborn Muse's untap below is in somebody else's,
        where the card offers no choice.
      */
      const keep = new Set(listAt(next, zoneKey(next.activeSeat, 'battlefield')).filter((id) => {
        const inst = next.instances[id];
        return inst !== undefined && inst.tapped && !allAbilitiesLost(next, inst)
          && scriptForCard(next.cardDefs[inst.defKey])?.mayStayTapped === true
          // Or its controller said to keep it tapped (D1309): a storage land charging.
          && (inst.keepTapped === true
            || next.effects.some((e) => e.source === id && (e.controlWhile?.tapped === true || e.lastsWhile?.tapped === true)));
      }));
      next = untapAll(next, next.activeSeat, { keep: untapLimited(next, next.activeSeat, keep) });
      // Seedborn Muse (D661): every other seat with one untaps too, in the same turn-based action.
      for (const seat of next.seats) {
        const kinds = seat.index === next.activeSeat || seat.eliminated ? [] : untapsDuringOthersUntap(next, seat.index);
        if (kinds.length === 0) continue;
        // The narrower kinds (D797): everything not of one of them is kept as it is.
        const keep = kinds.includes(true) ? undefined : new Set(listAt(next, zoneKey(seat.index, 'battlefield')).filter((id) => {
          const inst = next.instances[id];
          if (inst === undefined) return true;
          const ch = characteristicsOf(next, inst);
          return !((kinds.includes('artifacts') && hasType(ch.typeLine, 'artifact')) || (kinds.includes('creatures') && ch.isCreature)
            || kinds.includes(id));
        }));
        next = untapAll(next, seat.index, { othersStep: true, ...(keep === undefined ? {} : { keep }) });
      }
      next = {
        ...next,
        landsPlayed: { ...next.landsPlayed, [String(next.activeSeat)]: 0 },
        // And any extra land drops this seat was given, which last for the turn they were given
        // in (CR 505.5b): a permission that outlived its turn would be a different card.
        extraLands: { ...next.extraLands, [String(next.activeSeat)]: 0 },
      };
      // "Until your next turn" ends here, before anybody can read the board it was changing —
      // which is the whole reason that duration exists. See `EffectDuration`.
      next = {
        ...next,
        effects: expireEffects(next, 'until-controllers-next-turn', next.activeSeat),
      };
      return next;

    case 'upkeep':
      /*
        A time counter off each of the active player's suspended cards (CR 702.62b), before the
        upkeep's own triggers go on the stack.

        A **turn-based action** like the Saga's lore counter below, and for the same reason: it
        happens as the step begins, nobody has priority, and nothing can be done about the counter
        itself. What *can* be answered is the cast the last counter off raises — which is why the
        tick and the cast are two different things, and why the cast goes through the offer family
        rather than happening here.
      */
      return tickSuspended(next, next.activeSeat);

    /*
      A lore counter on each of the active player's Sagas (CR 714.2a).

      Here rather than as a trigger, because it is a **turn-based action**: it happens as the phase
      begins, before anybody has priority, and nothing can be done in response to the counter going
      on. What *can* be answered is the chapter ability it puts on the stack, which is why the
      counter and the ability are two different things.
    */
    case 'precombat-main':
      return advanceSagas(next, next.activeSeat);

    case 'draw':
      // The player who goes first skips their first draw (CR 103.8a).
      if (next.turn === 1) return next;
      /*
        Owed rather than taken, because this is the draw dredge is about (CR 702.52a).

        `drawLater` defers it to the top of the `settle` that every caller of `advanceStep` runs
        next, where it is either replaced by a dredge or simply drawn — see `drainOwedDraws`. The
        step is a priority step, so the table stops here either way and nothing is skipped past.
      */
      return drawLater(next, next.activeSeat, 1);

    case 'declare-blockers': {
      // A defender with nothing that could legally block has no decision to make, so it is made
      // for them; otherwise the game would stop and wait for an answer with one option.
      const declared = [...next.combat.blockersDeclaredBy];
      for (const seat of new Set(next.combat.attacks.map((a) => a.defender))) {
        if (!declared.includes(seat) && legalBlockers(next, seat).length === 0) declared.push(seat);
      }
      // And when that settled every declaration, the attacks that got through say so from here:
      // nobody is going to send an `auto:block` for a seat that was never asked. See
      // `raiseUnblockedAttacks`.
      return raiseUnblockedAttacks({
        ...next, combat: { ...next.combat, blockersDeclaredBy: declared },
      });
    }

    case 'first-strike-damage':
      if (!needsFirstStrikeStep(next, next.combat)) return next;
      next = dealCombatDamage(next, true);
      return { ...next, combat: { ...next.combat, firstStrikeDealt: true } };

    case 'combat-damage':
      if (next.combat.attacks.length === 0) return next;
      return dealCombatDamage(next, false);

    case 'end-combat':
      /*
        Myriad's tokens go, and they go **before** the combat is cleared (CR 702.111a).

        Order matters for one reason: exiling a permanent that is still an attacker leaves the
        attack behind it, and `relocate` is what notices. Clearing combat first would strand the
        tokens' attacks in a combat nobody owns for the instant between the two statements — which
        nothing would read, but a reader of this function would have to prove that.

        Every marked permanent rather than a list kept somewhere, which is the point of marking
        them: a token whose granting Equipment was answered mid-combat still goes, a token stolen by
        a Mind Control still goes, and a game state loaded out of Redis still knows which bodies
        were borrowed. See `MYRIAD`.
      */
      /*
        Decayed's second half (D1143, CR 702.147a): every attacker with decayed is sacrificed. The
        printed trigger fires "when this creature attacks", so strictly a creature that lost decayed
        after attacking would still go; this reads the keyword now, which differs only for a decayed
        token that lost its abilities mid-combat.
      */
      {
        const decaying = next.combat.attacks.map((a) => a.attacker).filter((id) => {
          const inst = next.instances[id];
          return inst?.zone === 'battlefield' && characteristicsOf(next, inst).keywords.has('decayed');
        });
        if (decaying.length > 0) next = sacrifice(next, decaying);
      }
      /*
        The Ring's third ability (D1145, CR 701.54a): "Whenever your Ring-bearer becomes blocked by a
        creature, that creature's controller sacrifices it at end of combat." Done here, at the end
        of combat it names, for every creature still blocking a seat's Ring-bearer once the Ring has
        tempted that seat three times. The printed trigger fires at the block and schedules the
        sacrifice; reading the blocks now gives the same sacrifice, and differs only for a Ring that
        reached three during the combat, after the block.
      */
      for (const seat of next.seats) {
        if (ringLevel(next, seat.index) < 3) continue;
        const bearer = ringBearerOf(next, seat.index);
        if (bearer === null) continue;
        const blockers = next.combat.attacks.filter((a) => a.attacker === bearer).flatMap((a) => a.blockers)
          .filter((id) => next.instances[id]?.zone === 'battlefield');
        if (blockers.length > 0) next = sacrifice(next, blockers);
      }
      for (const seat of next.seats) {
        for (const id of [...listAt(next, zoneKey(seat.index, 'battlefield'))]) {
          if ((next.instances[id]?.counters[MYRIAD] ?? 0) > 0) next = exileCard(next, id);
        }
      }
      // "Until end of combat" is a duration the engine declared and nothing expired, which meant
      // an effect using it would have lasted the rest of the game. The step the name points at is
      // the only place it could ever have been dropped.
      // Kept for the step's own triggers (D2003, `GameState.endedCombat`).
      return { ...next, combat: EMPTY_COMBAT, endedCombat: next.combat.attacks, effects: expireEffects(next, 'end-of-combat') };

    case 'end': {
      /*
        "Until your next end step, you may play that card" stops here (D583): the permission lasts
        *until* the step, so it is gone as the step begins and before anything in it can be done.

        Every such permission this seat holds, with no turn compared — one given earlier this turn
        ends now, and one given later in this same step is given after this line has run and so
        waits for the next end step, which is what "next" means from inside one.
      */
      {
        const instances = { ...next.instances };
        let changed = false;
        for (const [id, inst] of Object.entries(instances)) {
          const may = inst.playFromExile;
          if (may === undefined || may.through !== 'your-next-end-step' || may.by !== next.activeSeat) continue;
          instances[id] = { ...inst, playFromExile: undefined };
          changed = true;
        }
        if (changed) next = { ...next, instances };
      }
      /*
        The monarch draws a card at the beginning of their own end step (CR 720.4).

        A turn-based action here rather than a triggered ability on the stack, which is a
        simplification worth being explicit about: the real rule is a triggered ability the monarch
        controls, so at a real table it could be countered by a Disallow. Nothing in this engine can
        put an ability on the stack without a card to own it, so the draw happens and the log says
        so. The same shortcut, for the same reason, is taken by the crown changing hands below.

        Before the step trigger, because that is the order a player sees it: the card is drawn as
        the step begins, and anything that triggers on the end step goes on the stack after.
      */
      if (next.monarch !== null && next.monarch === next.activeSeat
        && next.seats[next.monarch]?.eliminated === false) {
        next = draw(next, next.monarch, 1);
      }
      return next;
    }

    case 'cleanup': {
      // Hand size is a decision, so the engine stops and waits rather than discarding for them.
      const hand = listAt(next, zoneKey(next.activeSeat, 'hand'));
      const limit = maxHandSize(next, next.activeSeat);
      if (hand.length > limit) {
        return { ...next, pendingDiscard: { seat: next.activeSeat, count: hand.length - limit } };
      }
      return endTurnCleanup(next);
    }

    default:
      return next;
  }
}

/**
 * Whether a cleanup step has to stop and hand out priority (CR 514.3a).
 *
 * Normally nobody gets priority in the cleanup step. The exception is the rule's own: if anything
 * triggered during it — or is otherwise waiting to be dealt with — the active player receives
 * priority **in the cleanup step**, the stack is emptied the ordinary way, and then there is
 * another cleanup step. A discard to hand size is how that happens in practice: Megrim sees it, a
 * madness card offers its cost for it.
 *
 * "Something is on the stack, or somebody has been asked a question." The second half is madness,
 * whose offer is not a stack object until it is taken.
 */
export function cleanupHolds(state: GameState): boolean {
  return state.stackOrder.length > 0 || state.pendingDecision !== null
    || state.pendingChoice !== null || state.pendingPayment !== null
    || state.pendingOfferedCast !== null;
}

/**
 * Ends a cleanup step that held priority, which means running the cleanup step **again** (CR 514.3a).
 *
 * The whole step, hand size included: a card drawn in the priority round — a Megrim's victim
 * cycling in response — can put the active player over seven a second time, and the rule makes them
 * discard again. Only then does the turn end, with the one `endTurnCleanup` that every turn gets.
 *
 * **One divergence, named.** The rule wears damage off and ends "until end of turn" effects in the
 * *first* cleanup step, before the priority round, and again in the second (CR 514.2). This does it
 * once, at the end. The two agree on everything a turn later; what differs is that a creature's
 * marked damage is still on it during the round itself, which matters only to something that deals
 * damage in a cleanup step to a creature already hurt that turn.
 */
export function finishCleanup(state: GameState): GameState {
  const hand = listAt(state, zoneKey(state.activeSeat, 'hand'));
  const limit = maxHandSize(state, state.activeSeat);
  if (hand.length > limit) {
    return {
      ...state, priority: null, passed: [],
      pendingDiscard: { seat: state.activeSeat, count: hand.length - limit },
    };
  }
  return advanceStep(endTurnCleanup(state));
}

/** Damage wears off, until-end-of-turn effects end, and borrowed permanents go home. */
export function endTurnCleanup(state: GameState): GameState {
  let next = state;
  const instances = { ...next.instances };
  for (const [id, inst] of Object.entries(instances)) {
    // Damage wears off, deathtouch is forgotten, and a regeneration shield that was never spent
    // expires with the turn (CR 701.15b) — it is "the next time this turn", not a permanent save.
    const hasShield = inst.counters[REGENERATION] !== undefined;
    if (inst.damage !== 0 || inst.counters['deathtouched'] !== undefined || hasShield) {
      const counters = { ...inst.counters };
      delete counters['deathtouched'];
      delete counters[REGENERATION];
      instances[id] = { ...inst, damage: 0, counters };
    }
    /*
      And a permission to play a card out of exile runs out with the turn (D583).

      "This turn" is this cleanup whoever's turn it is. "Until the end of your next turn" is the
      cleanup of a turn that belongs to the seat that was told **and** is later than the turn the
      permission was given in — the second half is what keeps a permission given in your own turn
      alive through that turn's cleanup.
    */
    const may = inst.playFromExile;
    if (may !== undefined && (may.through === 'this-turn'
      || ((may.through === 'your-next-turn' || may.through === 'during-your-next-turn' || may.through === 'until-your-next-turn')
        && state.activeSeat === may.by && state.turn > may.grantedTurn))) {
      instances[id] = { ...(instances[id] ?? inst), playFromExile: undefined };
    }
  }
  next = { ...next, instances };

  // Anything borrowed until end of turn is returned before the effect is dropped, or there would
  // be nothing left that knows where it came from.
  for (const effect of next.effects) {
    if (effect.duration !== 'end-of-turn' || effect.controlRevertTo === undefined) continue;
    if (effect.scope.kind !== 'cards') continue;
    for (const id of effect.scope.ids) {
      const inst = next.instances[id];
      if (inst === undefined || inst.zone !== 'battlefield') continue;
      next = relocate(next, inst, 'battlefield', effect.controlRevertTo, 'bottom');
    }
  }
  /*
    And the turn's own tally of spells, which is what "this turn" means for storm (CR 702.40a).

    Here rather than at the start of the next turn, with the damage and the until-end-of-turn
    effects, because this is the step that ends the turn: a spell cast in somebody's end step was
    cast *this* turn, and a counter reset on the untap would still be carrying it.
  */
  return {
    ...next, effects: expireEffects(next, 'end-of-turn'), pendingDiscard: null,
    spellsCastThisTurn: 0,
    // And the per-seat half of the same tally, which is what "your second spell each turn" counts.
    spellsCastThisTurnBy: {},
    spellsCastThisTurnByKind: {},
    // But kept as last turn's first, for the werewolves' "if no spells were cast last turn" (D592).
    spellsCastLastTurnBy: next.spellsCastThisTurnBy,
    // And the turn's life loss, cleared here for the same reason: life lost in somebody's end step
    // was lost *this* turn, so a spectacle cost is payable until the turn is actually over.
    lifeLostThisTurn: {},
    // And the turn's damage, which is bloodthirst's fact and cleared with the others (D558).
    damagedThisTurn: {},
    // And which seats were dealt combat damage (D1259).
    combatDamagedThisTurn: {},
    // And who hit which permanent, which is "dealt damage by ~ this turn" (D566).
    damagedBy: {},
    // And D564's four: who attacked, what died, what left and who gained life.
    attackedThisTurn: {},
    attackersThisTurn: [],
    playersAttackedThisTurn: {},
    // And the last combat's attacks (D2003).
    endedCombat: [],
    // And the combat phases begun (D885).
    combatsThisTurn: 0,
    // And which permanents were dealt damage (D759).
    permanentsDamagedThisTurn: [],
    // And who dealt combat damage to a player (D935), prowl's and freerunning's fact.
    combatHitsThisTurn: {},
    creaturesDiedThisTurn: 0,
    creaturesDiedThisTurnBy: {},
    permanentsToGraveyardThisTurn: 0,
    leftBattlefieldThisTurn: {},
    nonlandLeftThisTurn: 0,
    lifeGainedThisTurn: {},
    tokensCreatedThisTurn: {},
    crimesThisTurn: undefined,
    sacrificedThisTurn: undefined,
    graveyardLeftThisTurn: undefined,
    discardedThisTurn: undefined,
    counteredCreatureThisTurn: undefined,
    enteredThisTurn: {},
    manaSpentOnSpellsThisTurn: {},
    counteredSpellsThisTurn: {},
    damageUnpreventableThisTurn: false,
    lifeGainBlockedThisTurn: {},
    // And mana kept "until end of turn" (D1034), which ends here with the other until-end-of-turn effects.
    keptMana: {},
    keptManaCombat: {},
    descendedThisTurn: {},
    // And the turn's draws, the third of the three. A card drawn in somebody's end step was drawn
    // this turn, so the next card drawn after the cleanup is the first of a new turn — which is
    // what makes it a miracle.
    cardsDrawnThisTurn: {},
    detached: {},
  };
}

// ── Triggers ─────────────────────────────────────────────────────────────────────────────────────

/**
 * A board-watching "becomes tapped" or "leaves the battlefield" (D1121), asked of the facts `raise`
 * wrote on the event: whose the permanent was, its card types and subtypes, whether it was a token,
 * what counters it had, whether it died, and whether it was tapped by being declared as an attacker.
 * A missing fact refuses, as on the other board events (D478).
 */
function boardSubjectMatches(
  want: BoardSubjectFilter, event: BoardSubjectFilter, sourceSeat: SeatIndex, isSubject: boolean,
): boolean {
  if (want.who === 'another' && isSubject) return false;
  const types = event.subjectTypes ?? [];
  const what = want.what ?? 'permanent';
  if (what === 'creature-or-land' ? !types.includes('creature') && !types.includes('land')
    : what !== 'permanent' && !types.includes(what)) return false;
  if (want.ofSubtypes !== undefined && !want.ofSubtypes.some((sub) => (
    (event.subjectSubtypes ?? []).some((printed) => printed.toLowerCase() === sub.toLowerCase())
  ))) return false;
  if (want.token === true && event.subjectIsToken !== true) return false;
  if (want.nontoken === true && event.subjectIsToken !== false) return false;
  // "Any counter" is a real one (D2041): not a designation the engine keeps as a marker (renowned, kicked).
  if (want.withCounter !== undefined && (want.withCounter === 'any'
    ? !Object.entries(event.subjectCounters ?? {}).some(([kind, n]) => n > 0 && !MARKERS.has(kind))
    : (event.subjectCounters?.[want.withCounter] ?? 0) < 1)) return false;
  if (want.withoutDying === true && event.died !== false) return false;
  if (want.notAttacking === true && event.declaredAttacking !== false) return false;
  // D1915: a tap for mana, and a nonbasic one.
  if (want.forMana === true && event.tappedForMana !== true) return false;
  if (want.nonbasic === true && (event.subjectSupertypes ?? []).some((s) => s.toLowerCase() === 'basic')) return false;
  // D2007: returned to a hand, and to its owner's who watches, and not a land.
  if (want.toHand === true && event.wentToHand !== true) return false;
  if (want.ownedBy === 'you' && event.subjectOwner !== sourceSeat) return false;
  if (want.nonland === true && types.includes('land')) return false;
  if (want.of === undefined) return true;
  if (event.subjectSeat === undefined) return false;
  return want.of === 'you' ? event.subjectSeat === sourceSeat : event.subjectSeat !== sourceSeat;
}

/**
 * Whether anything in play watches the board for this event (D1121) — a printed trigger on a
 * permanent or an emblem with a `who` of `any` or `another`. `raise` asks before it offers a tap or
 * a leave to the whole board, since a tap is raised for every land tapped for mana.
 */
function boardWatched(state: GameState, kind: 'becomes-tapped' | 'becomes-untapped' | 'leaves' | 'turned-face-up' | 'damaged'): boolean {
  for (const key of Object.keys(state.zones)) {
    const battlefield = key.endsWith(':battlefield');
    if (!battlefield && !key.endsWith(':command')) continue;
    for (const id of state.zones[key] ?? []) {
      const inst = state.instances[id];
      if (inst === undefined || (!battlefield && inst.emblem !== true)) continue;
      const triggers = scriptForCard(state.cardDefs[inst.defKey])?.triggers ?? [];
      if (triggers.some((t) => t.on.kind === kind && (t.on.who === 'any' || t.on.who === 'another'))) return true;
    }
  }
  return false;
}

/** How many cards in a discard batch are of the kind a trigger names (D1924). */
function discardBatchFitting(
  event: Extract<TriggerEvent, { kind: 'discards' }>, want: Extract<TriggerEvent, { kind: 'discards' }>,
): number {
  return (event.batchTypes ?? []).filter((types) => (want.cardTypes === undefined || want.cardTypes.some((t) => types.includes(t)))
    && (want.notTypes === undefined || !want.notTypes.some((t) => types.includes(t)))).length;
}

function triggerMatches(
  event: TriggerEvent, want: TriggerEvent, sourceSeat: SeatIndex, actorSeat: SeatIndex | undefined,
  isSubject = true, isAttachedSubject = false,
  /** The board, for a filter on the permanents an event names (D1700). */
  state?: GameState,
  /** The permanent the event is about, which not every event carries itself (D2071). */
  subjectId?: string,
): boolean {
  if (event.kind !== want.kind) return false;
  /*
    "Whenever your commander enters or attacks" (D1984): the permanent the event is about is a
    commander its watcher's controller owns, whoever controls it now (CR 903.3).
  */
  // And "a commander you control" (D2071): controlled rather than owned; and its combat damage.
  if ((want.kind === 'etb' || want.kind === 'attacks' || want.kind === 'combat-damage') && want.commander !== undefined) {
    const about = state?.instances[(event as { subject?: string }).subject ?? subjectId ?? ''];
    if (about?.isCommander !== true) return false;
    if (want.commander === true ? about.owner !== sourceSeat : about.zoneSeat !== sourceSeat) return false;
  }
  switch (want.kind) {
    case 'spell-cast': {
      const e = event as Extract<TriggerEvent, { kind: 'spell-cast' }>;
      /*
        "When you cast this spell": the card's own cast and nobody else's (CR 702.85a).

        Asked first and answered on its own terms, because every other clause below is about a
        spell somebody *else* might have cast. `isSubject` is the whole question — `raise` offers
        this event to the card on the stack as its own subject — and a watcher that is not the
        spell is simply not what this trigger is about, however the rest of it reads.
      */
      if (want.self === true) return isSubject;
      // "Another … spell" (D1260): the watcher's own cast is not one.
      if (want.another === true && isSubject) return false;
      /*
        A cast or a copy, and the default is `cast` so that every watcher older than this clause
        keeps seeing exactly what it saw before. A copy of a spell is not cast (CR 707.12), so
        storm, cascade, prowess and a Chalice of the Void must all miss it — and magecraft, which
        is printed "cast **or copy**", is the one thing in the pool that asks for both.
      */
      const how = want.how ?? 'cast';
      if (how !== 'any' && (e.how ?? 'cast') !== how) return false;
      /*
        "Your **second** spell each turn", answered from the event's own ordinal — the same shape
        the draw family above takes, and for the same reason: by the time the trigger resolves the
        tally has moved on. Counted per caster, so at a four-seat table it is your second spell and
        not the table's. See `GameState.spellsCastThisTurnBy`.
      */
      if (want.onNth !== undefined) {
        const ordinal = want.nthOfKind === true
          // Instants and sorceries counted together (D1114).
          ? (want.spell === 'instant-or-sorcery' ? e.instantOrSorceryNth
            // Among one card type, or among {X} spells (D1913).
            : want.withX === true ? e.withXNth
            : want.ofType !== undefined ? e.typeNths?.[want.ofType]
            : e.kindNth)
          : e.nth;
        // "Other than the first" (D2238): this ordinal or any later one.
        if (want.orLater === true ? (ordinal ?? 0) < want.onNth : ordinal !== want.onNth) return false;
      }
      // D616: the turn it was cast in, where it was cast from, and whether it was kicked.
      if (want.duringOpponentsTurn === true && (e.activeSeat === undefined || e.activeSeat === sourceSeat)) return false;
      // D1921: on the watcher's own turn, and not the caster's first spell of the turn.
      if (want.duringYourTurn === true && e.activeSeat !== sourceSeat) return false;
      if (want.notFirst === true && (e.nth ?? 1) < 2) return false;
      if (want.fromZone === 'graveyard' && e.castFrom !== 'graveyard') return false;
      // D1120: from exile, a legendary spell, an X in the cost.
      if (want.fromZone === 'exile' && e.castFrom !== 'exile') return false;
      if (want.legendary === true && !(e.supertypes ?? []).some((s) => s.toLowerCase() === 'legendary')) return false;
      if (want.withX === true && e.hasX !== true) return false;
      if (want.withAdventure === true && e.hasAdventure !== true) return false;
      if (want.fromZone === 'not-hand' && (e.castFrom === undefined || e.castFrom === 'hand')) return false;
      // "From your hand" (D1974): a cast whose zone was the hand.
      if (want.fromZone === 'hand' && e.castFrom !== 'hand') return false;
      if (want.wasKicked === true && e.kicked !== true) return false;
      const by = want.by ?? 'you';
      if (by === 'you' && actorSeat !== sourceSeat) return false;
      if (by === 'opponent' && actorSeat === sourceSeat) return false;
      /*
        The card type the spell has to have, asked **before** the creature/noncreature split and
        separately from it: an artifact creature spell is both, so "whenever you cast an artifact
        spell" and "whenever you cast a creature spell" are two filters rather than two values of
        one. `types` is lowercased where the engine raises it, so the question is too.
      */
      if (want.ofType !== undefined && !(e.types ?? []).includes(want.ofType)) return false;
      /*
        The colour, the subtypes and the mana value, all answered from the event rather than from
        the board (D474). The object may already have left the stack by the time this is asked, and
        an {X} spell's mana value counts the X it was cast for (CR 202.3b) — neither of which a
        reader looking at a card definition could recover.

        `ofColours` is any-of, so a white-and-blue spell passes "a white spell" and a Mold Adder's
        "a blue or black spell" fires on either — which is what CR 105.2 says a colour is and what
        the printed "or" says it means. `multicoloured` is CR 105.1's two-or-more, asked of the same
        list, and `ofSubtypes` is the back half of the type line, matched case-insensitively because
        the printed line capitalises a subtype and nothing lowercases it on the way past.
      */
      if (want.ofColours !== undefined
        && !want.ofColours.some((colour) => (e.colors ?? []).includes(colour))) return false;
      // "A nonblack spell" (D2090): none of them.
      if (want.notColours !== undefined
        && want.notColours.some((colour) => (e.colors ?? []).includes(colour))) return false;
      if (want.allColours !== undefined
        && !want.allColours.every((colour) => (e.colors ?? []).includes(colour))) return false;
      if (want.multicoloured === true && (e.colors ?? []).length < 2) return false;
      // D606: historic, colorless, and a list of card types or subtypes, any of them.
      if (want.colorless === true && (e.colors ?? []).length > 0) return false;
      if (want.historic === true && !((e.types ?? []).includes('artifact')
        || (e.supertypes ?? []).some((s) => s.toLowerCase() === 'legendary')
        || (e.subtypes ?? []).some((s) => s.toLowerCase() === 'saga'))) return false;
      if (want.ofTypesOrSubtypes !== undefined && !want.ofTypesOrSubtypes.some((word) => (
        (e.types ?? []).includes(word.toLowerCase())
        || (e.subtypes ?? []).some((printed) => printed.toLowerCase() === word.toLowerCase())
      ))) return false;
      if (want.ofSubtypes !== undefined && !want.ofSubtypes.some((sub) => (
        (e.subtypes ?? []).some((printed) => printed.toLowerCase() === sub.toLowerCase())
      ))) return false;
      if (want.manaValueAtLeast !== undefined && (e.manaValue ?? 0) < want.manaValueAtLeast) {
        return false;
      }
      if (want.manaValueAtMost !== undefined && (e.manaValue ?? 0) > want.manaValueAtMost) {
        return false;
      }
      const spell = want.spell ?? 'any';
      if (spell === 'any') return true;
      // The narrow one is answered from the spell's own types rather than from the broad
      // creature/noncreature split, so an artifact spell does not pass for "instant or sorcery".
      if (spell === 'instant-or-sorcery') {
        return (e.types ?? []).some((t) => t === 'instant' || t === 'sorcery');
      }
      return e.spell === spell;
    }
    // Asked in `fireTrigger`, which knows the watcher (D1000), and the batch of departures (D2070).
    case 'creatures-died':
    case 'permanents-left':
      return true;
    // Asked in \`fireTrigger\`, which knows the watcher and the state (D1004).
    case 'state':
      return true;
    // "Whenever you expend N" (D1002): this seat's Nth mana on spells this turn.
    // Asked in `fireTrigger`, which knows the watcher (D1108).
    case 'permanents-entered':
      return true;
    // "Whenever you exert a creature" (D1830): its controller's exerts.
    case 'exerts':
      return actorSeat === sourceSeat;
    // D1961: the watcher's controller proliferated, or got energy.
    case 'proliferates':
    case 'energy-gained':
    // And dice (D1978).
    case 'dice-rolled':
    // And a dilemma (D1980).
    case 'dilemma':
      return actorSeat === sourceSeat;
    // The monarch (D1981): the crowned seat, as the watcher's controller or an opponent of it.
    case 'becomes-monarch':
      return want.who === 'opponent' ? actorSeat !== undefined && actorSeat !== sourceSeat : actorSeat === sourceSeat;
    // A creature crewed a Vehicle (D1983): the watcher itself.
    case 'crews':
    // And the merged permanent that mutated (D1987).
    case 'mutates':
      return isSubject;
    // An exhaust ability its controller activated (D1990).
    case 'exhaust-activated':
    // And a spell its controller cast, countered (D2237).
    case 'spell-countered':
      return actorSeat === sourceSeat;
    // A time counter off the suspended card itself (D1989); "the last" only when none are left.
    case 'time-removed':
      return isSubject && (want.last !== true || (event as Extract<TriggerEvent, { kind: 'time-removed' }>).last === true);
    // A coin flip (D1982): the watcher's controller's, won or lost as asked.
    case 'coin-flip':
      return actorSeat === sourceSeat
        && (want.won === undefined || (event as Extract<TriggerEvent, { kind: 'coin-flip' }>).won === want.won);
    // A creature explored (D1119): which one, and whose. And connived (D2120), the same questions.
    case 'connives':
    case 'explores': {
      const who = want.who ?? 'self';
      if (who === 'self' && !isSubject) return false;
      if (who === 'another' && isSubject) return false;
      if ((want.of ?? 'any') === 'you' && actorSeat !== sourceSeat) return false;
      return true;
    }
    // And this (D1115): whose source and who was hit are asked from the watcher's side.
    case 'player-damaged':
      return true;
    case 'expend':
      return actorSeat === sourceSeat && (event as { n?: number }).n === want.n;
    // "Whenever you / an opponent / a player gains life" (D1039 for the opponent).
    case 'life-gained': {
      const by = want.by ?? 'you';
      // D2121: "… during your turn", the watcher's controller's turn.
      if (want.duringYourTurn === true && state?.activeSeat !== sourceSeat) return false;
      if (by === 'any') return true;
      if (actorSeat === undefined) return false;
      return by === 'you' ? actorSeat === sourceSeat : actorSeat !== sourceSeat;
    }
    // "Whenever the Ring tempts you" (D1145): only the tempted seat's own permanents.
    case 'ring-tempted':
      return actorSeat === sourceSeat;
    // "Whenever you complete a dungeon" (D1164): only the completing seat's own permanents.
    case 'dungeon-completed':
      return actorSeat === sourceSeat;
    // "Whenever you / an opponent / a player loses life" (D999): whose loss.
    case 'life-lost': {
      const by = want.by ?? 'you';
      // D2121: "… during your turn", the watcher's controller's turn.
      if (want.duringYourTurn === true && state?.activeSeat !== sourceSeat) return false;
      if (by === 'any') return true;
      if (actorSeat === undefined) return false;
      return by === 'you' ? actorSeat === sourceSeat : actorSeat !== sourceSeat;
    }
    /*
      A discard or a cycling (D567): whose, asked of the seat that did it.

      `self` on a cycle is the card watching its own cycling and nothing else — `raise` offers the
      event to the cycled card as its subject, and a permanent on the battlefield is never that.
      A missing actor refuses rather than passing, except for `any`, which asks nothing of it.
    */
    /*
      A sacrifice (D570): which permanent, what it was, and who gave it up.

      `who` defaults to `any` and that is deliberate — see the event's declaration. Each filter
      refuses on a missing fact: an event that does not say the permanent was a creature cannot
      have been "a creature".
    */
    case 'sacrifices': {
      const e = event as Extract<TriggerEvent, { kind: 'sacrifices' }>;
      const who = want.who ?? 'any';
      if (who === 'self' && !isSubject) return false;
      if (who === 'another' && isSubject) return false;
      const what = want.what ?? 'permanent';
      if (what === 'creature' && e.subjectIsCreature !== true) return false;
      if (what === 'artifact' && !(e.subjectTypes ?? []).includes('artifact')) return false;
      if (what === 'token' && e.subjectIsToken !== true) return false;
      if (what === 'land' && !(e.subjectTypes ?? []).includes('land')) return false;
      // D1924: "an enchantment".
      if (what === 'enchantment' && !(e.subjectTypes ?? []).includes('enchantment')) return false;
      // D1185: one of several card types, and "nontoken".
      if (want.whatAny !== undefined && !want.whatAny.some((type) => (type === 'creature'
        ? e.subjectIsCreature === true : (e.subjectTypes ?? []).includes(type)))) return false;
      if (want.nontoken === true && e.subjectIsToken !== false) return false;
      if (want.ofSubtypes !== undefined && !want.ofSubtypes.some((sub) => (
        (e.subjectSubtypes ?? []).some((printed) => printed.toLowerCase() === sub.toLowerCase())
      ))) return false;
      const by = want.by ?? 'you';
      if (by === 'any') return true;
      if (actorSeat === undefined) return false;
      return by === 'you' ? actorSeat === sourceSeat : actorSeat !== sourceSeat;
    }
    // "Whenever you scry / surveil" (D991): whose scry, and which keyword.
    case 'land-played': {
      // "Another land" (D835): the watcher's own play is not one.
      if (want.kind === 'land-played' && want.other === true && isSubject) return false;
      // Prosper (D1258): only a land played out of exile.
      if (want.kind === 'land-played' && want.fromExile === true
        && (event as Extract<TriggerEvent, { kind: 'land-played' }>).playedFromExile !== true) return false;
      // "A legendary land" (D2134): the land played, read as it is now on the battlefield.
      if (want.kind === 'land-played' && want.legendary === true) {
        const land = state?.instances[(event as { subject?: string }).subject ?? subjectId ?? ''];
        if (land === undefined || state === undefined || !characteristicsOf(state, land).typeLine.supertypes.some((t) => t.toLowerCase() === 'legendary')) return false;
      }
      const by = want.kind === 'land-played' ? want.by ?? 'you' : 'you';
      if (by === 'any') return true;
      if (actorSeat === undefined) return false;
      return by === 'you' ? actorSeat === sourceSeat : actorSeat !== sourceSeat;
    }
    case 'searches': {
      const by = want.kind === 'searches' ? want.by ?? 'you' : 'you';
      if (by === 'any') return true;
      if (actorSeat === undefined) return false;
      return by === 'you' ? actorSeat === sourceSeat : actorSeat !== sourceSeat;
    }
    case 'scries': {
      const what = want.kind === 'scries' ? want.what ?? 'either' : 'either';
      const did = (event as { did?: 'scry' | 'surveil' }).did;
      if (what !== 'either' && did !== what) return false;
      const by = want.kind === 'scries' ? want.by ?? 'you' : 'you';
      if (by === 'any') return true;
      if (actorSeat === undefined) return false;
      return by === 'you' ? actorSeat === sourceSeat : actorSeat !== sourceSeat;
    }
    // A batch milled from a library (D1508): from your own, with a card of the type if one is named.
    case 'milled': {
      if (actorSeat === undefined || actorSeat !== sourceSeat) return false;
      const types = (event as { types?: readonly string[] }).types ?? [];
      return want.cardType === undefined || types.includes(want.cardType);
    }
    case 'discards':
    case 'cycles': {
      // Per card or per batch (D993): each trigger hears only its own kind of discard event.
      if (want.kind === 'discards' && (want.batch === true) !== ((event as { batch?: true }).batch === true)) return false;
      // Which card (D820): any of `cardTypes`, none of `notTypes`.
      if (want.kind === 'discards' && (want.cardTypes !== undefined || want.notTypes !== undefined)) {
        // A batch (D1924): one card in it of the kind.
        if ((event as { batch?: true }).batch === true) {
          if (discardBatchFitting(event as Extract<TriggerEvent, { kind: 'discards' }>, want) === 0) return false;
        } else {
          const types = (event as { subjectTypes?: readonly string[] }).subjectTypes ?? [];
          if (want.cardTypes !== undefined && !want.cardTypes.some((t) => types.includes(t))) return false;
          if (want.notTypes !== undefined && want.notTypes.some((t) => types.includes(t))) return false;
        }
      }
      if (want.kind === 'cycles' && want.self === true) return isSubject;
      // An opponent's spell or ability caused it (D1811); and the card's own discard.
      if (want.kind === 'discards' && want.opponentCaused === true && (event as { opponentCaused?: true }).opponentCaused !== true) return false;
      if (want.kind === 'discards' && want.self === true) return isSubject;
      const by = want.by ?? 'you';
      if (by === 'any') return true;
      if (actorSeat === undefined) return false;
      return by === 'you' ? actorSeat === sourceSeat : actorSeat !== sourceSeat;
    }
    /*
      "Whenever you attack" — the declaration, which is one event however many creatures were in it.
      `raise` offers it to every permanent on the battlefield, so whose declaration it was is the
      whole of the filter: there is no subject to be, and no size or type to ask about (see the
      event's own declaration for why those stay unread).
    */
    // "Whenever one or more +1/+1 counters are put on ~" (D633). See the event's declaration.
    case 'leaves-graveyard': {
      const e = event as Extract<TriggerEvent, { kind: 'leaves-graveyard' }>;
      if (want.of === 'you' && e.subjectSeat !== sourceSeat) return false;
      // One-card events (D1780) are for `eachCard` watchers only, and batch events for the rest.
      if ((want.eachCard !== undefined) !== (e.single === true)) return false;
      if (want.eachCard === 'instant-or-sorcery' && e.instantOrSorcery !== true) return false;
      if (want.creatures === true && e.anyCreature !== true) return false;
      // D1943: of one of these card types (any among a batch), and only on the watcher's own turn.
      if (want.kinds !== undefined && !(e.types ?? []).some((type) => want.kinds!.includes(type))) return false;
      if (want.duringYourTurn === true && e.activeSeat !== sourceSeat) return false;
      return true;
    }
    case 'counters-put': {
      const e = event as Extract<TriggerEvent, { kind: 'counters-put' }>;
      if (want.counter !== undefined && e.counter !== want.counter) return false;
      // A designation kept as a marker (monstrous, renowned) is not a counter (D2145): only a row
      // that names it hears it, never "whenever one or more counters are put on …".
      if (want.counter === undefined && MARKERS.has(e.counter ?? '')) return false;
      const on = want.countersOn ?? 'self';
      if (on === 'self' && !isSubject) return false;
      if (on === 'another' && isSubject) return false;
      if (want.of === 'you' && e.subjectSeat !== sourceSeat) return false;
      // "A creature you don't control" (D1300).
      if (want.of === 'not-you' && e.subjectSeat === sourceSeat) return false;
      if (want.what === 'creature' && e.subjectIsCreature !== true) return false;
      if (want.what === 'planeswalker' && e.subjectIsPlaneswalker !== true) return false;
      // "Another non-Hydra creature" (D2236).
      if (want.notSubtype !== undefined && (e.subjectSubtypes ?? []).some((t) => t.toLowerCase() === want.notSubtype!.toLowerCase())) return false;
      // "Whenever **you** put" (D1300): the seat that put them.
      if (want.byYou === true && actorSeat !== sourceSeat) return false;
      // "When the fourth plan counter is put on" (D1963): the placement that crosses the number.
      if (want.reaches !== undefined
        && !(e.total !== undefined && e.total >= want.reaches && e.total - (e.amount ?? 0) < want.reaches)) return false;
      return true;
    }
    case 'attack-declared': {
      // Once for each player attacked, or once for the declaration (D2204): never both.
      if ((want.perPlayer === true) !== ((event as Extract<TriggerEvent, { kind: 'attack-declared' }>).perPlayer === true)) return false;
      // "One or more Dragons you control attack" (D1261): at least one attacker of the type.
      if (want.withSubtype !== undefined && attackersOfType(event, want.withSubtype) === 0) return false;
      // "One or more non-Gnome creatures" (D1541, Anim Pakal): at least one attacker not of the type.
      if (want.withoutSubtype !== undefined) {
        const subtypes = (event as Extract<TriggerEvent, { kind: 'attack-declared' }>).attackerSubtypes ?? [];
        const without = want.withoutSubtype.toLowerCase();
        if (!subtypes.some((subs) => !subs.some((s) => s.toLowerCase() === without))) return false;
      }
      // "With three or more creatures" (D631): the count travels on the raised event.
      if (want.atLeast !== undefined
        && ((event as Extract<TriggerEvent, { kind: 'attack-declared' }>).attackers ?? 0) < want.atLeast) return false;
      // "Attacks you [or a planeswalker you control]" (D996): the seats it reached travel on the event.
      if (want.at !== undefined) {
        const declared = event as Extract<TriggerEvent, { kind: 'attack-declared' }>;
        const reached = want.at === 'you' ? declared.playersAttacked : declared.seatsAttacked;
        if (!(reached ?? []).includes(sourceSeat)) return false;
      }
      // "Attacks you with two or more creatures" (D1863): that many aimed at this seat, as `at` reads it.
      if (want.atLeastAtYou !== undefined) {
        const declared = event as Extract<TriggerEvent, { kind: 'attack-declared' }>;
        const atMe = (declared.attackerDefenders ?? []).filter((seat, i) => seat === sourceSeat
          && (want.at !== 'you' || declared.attackerAtPlayer?.[i] === true)).length;
        if (atMe < want.atLeastAtYou) return false;
      }
      // "One or more legendary creatures you control attack (a player)" (D1700): one attacker that fits.
      if (want.withAttacker !== undefined) {
        const declared = event as Extract<TriggerEvent, { kind: 'attack-declared' }>;
        const filter = want.withAttacker;
        // And at least so many of them (D1916): "two or more creatures with flying".
        if (state === undefined || (declared.attackerIds ?? []).filter((id, i) => (filter.atAPlayer !== true || declared.attackerAtPlayer?.[i] === true)
          && attackerFits(state, id, filter)).length < (filter.atLeast ?? 1)) return false;
      }
      // "Attack one of your opponents" (D2207): the player this once-for-each-player event is about.
      if (want.atOpponent === true) {
        const defender = (event as Extract<TriggerEvent, { kind: 'attack-declared' }>).defender;
        if (defender === undefined || defender === sourceSeat) return false;
      }
      // "You attack a player" (D1118): a player, not only planeswalkers.
      if (want.atAPlayer === true
        && ((event as Extract<TriggerEvent, { kind: 'attack-declared' }>).playersAttacked ?? []).length === 0) return false;
      const by = want.by ?? 'you';
      if (by === 'you') return actorSeat === sourceSeat;
      if (by === 'opponent') return actorSeat !== sourceSeat;
      return true;
    }
    /*
      And the batched hit, filtered the same way and for the same reason: `raise` offers it to the
      whole battlefield, and whose creatures dealt it is the whole of the question. Which player was
      hit travels on the event rather than being filtered here — no card asks "to *you*", and the
      ones that ask about the player say "that player", which is an answer rather than a filter.
    */
    case 'combat-damage-dealt': {
      const by = want.by ?? 'you';
      if (by === 'you' && actorSeat !== sourceSeat) return false;
      if (by === 'opponent' && actorSeat === sourceSeat) return false;
      // The hit on the watcher's own controller (D2243).
      if (want.toYou === true
        && (event as Extract<TriggerEvent, { kind: 'combat-damage-dealt' }>).defender !== sourceSeat) return false;
      // "To one or more players" (D2297): once per step, on the first hit only.
      if (want.anyPlayers === true && (event as Extract<TriggerEvent, { kind: 'combat-damage-dealt' }>).firstHit !== true) return false;
      // A kind on the creatures (D1201): at least one creature in the hit is of it.
      if (want.ofTypes === undefined && want.ofSubtypes === undefined && want.nontoken === undefined
        && want.notSubtypes === undefined && want.token === undefined && want.colorless === undefined
        && want.faceDown === undefined && want.withKeyword === undefined && want.withCounters === undefined) return true;
      const hitters = (event as Extract<TriggerEvent, { kind: 'combat-damage-dealt' }>).hitters ?? [];
      return hitters.some((h) => (want.ofTypes ?? []).every((t) => h.types.includes(t))
        && (want.ofSubtypes === undefined
          || want.ofSubtypes.some((s) => h.subtypes.some((x) => x.toLowerCase() === s.toLowerCase())))
        && (want.nontoken !== true || !h.token)
        // D1914: the rest of what one creature in the hit must be.
        && (want.notSubtypes === undefined
          || !want.notSubtypes.some((s) => h.subtypes.some((x) => x.toLowerCase() === s.toLowerCase())))
        && (want.token !== true || h.token)
        && (want.colorless !== true || h.colorless === true)
        && (want.faceDown !== true || h.faceDown === true)
        && (want.withKeyword === undefined || (h.keywords ?? []).includes(want.withKeyword))
        && (want.withCounters === undefined || (want.withCounters === '+1/+1'
          ? (h.counters?.['+1/+1'] ?? 0) > 0
          : Object.entries(h.counters ?? {}).some(([kind, n]) => n > 0 && !MARKERS.has(kind)))));
    }
    /*
      A draw, with the same three-way `by` a cast has.

      `you` by default rather than `any`, so a card that says nothing watches its own controller —
      the same default every other event here takes, and the one that is right for the card that
      grows when *you* draw. `opponent` is the one Underworld Dreams needs and the one a default of
      `any` would have made unwritable: "whenever an opponent draws a card" is not "whenever a card
      is drawn" at a four-seat table.
    */
    case 'draws': {
      const e = event as Extract<TriggerEvent, { kind: 'draws' }>;
      /*
        "Your **second** card each turn", answered from the event's own ordinal. Asked before `by`
        because it is the cheaper question and because it is the one that is new; the order makes no
        difference to the answer.
      */
      if (want.onNth !== undefined && e.nth !== want.onNth) return false;
      // Orcish Bowmasters (D1245): not the draw step's own card.
      if (want.exceptDrawStepFirst === true && e.drawStepFirst === true) return false;
      const by = want.by ?? 'you';
      if (by === 'you') return actorSeat === sourceSeat;
      if (by === 'opponent') return actorSeat !== sourceSeat;
      return true;
    }
    /*
      "Whenever **another** card is put into a graveyard from anywhere" — or this one.

      `another` is the default and the self-exclusion is not a formality: a Planar Void that is
      destroyed would otherwise exile itself on the way down, which is the one reading of the card
      the printed word "another" exists to rule out. `self` is the other card shape — Rancor's
      "when this is put into a graveyard from anywhere" — and it needs the watcher loop in `raise`
      to ask a card that is already in the graveyard, the way it does for a death. Nothing else is
      asked: the event carries no `by` and no `what`, for the reason its declaration gives.
    */
    case 'to-graveyard': {
      // Per card or per batch (D841): each trigger hears only its own kind.
      if ((want.kind === 'to-graveyard' && want.batch === true) !== ((event as { batch?: true }).batch === true)) return false;
      if (want.kind === 'to-graveyard' && want.batch === true) {
        const seat = (event as { subjectSeat?: SeatIndex }).subjectSeat;
        if (want.into === 'yours' && seat !== sourceSeat) return false;
        if (want.into === 'opponents' && (seat === undefined || seat === sourceSeat)) return false;
        const cards = (event as { batchTypes?: readonly (readonly string[])[] }).batchTypes ?? [];
        return want.what === undefined ? cards.length > 0 : cards.some((types) => types.includes(want.what!));
      }
      // "from the battlefield" (D569): a card that was milled, discarded or countered did not.
      if ((want.from ?? 'anywhere') === 'battlefield'
        && (event as { cameFrom?: string }).cameFrom !== 'battlefield') return false;
      // And "from your library" (D1786): a card that was milled.
      if (want.from === 'library' && (event as { cameFrom?: string }).cameFrom !== 'library') return false;
      // What kind of card, and whose graveyard (D1116).
      const card = event as { subjectSeat?: SeatIndex; subjectTypes?: readonly string[]; subjectSubtypes?: readonly string[] };
      if (want.into === 'yours' && card.subjectSeat !== sourceSeat) return false;
      if (want.into === 'opponents' && (card.subjectSeat === undefined || card.subjectSeat === sourceSeat)) return false;
      if (want.what !== undefined && !(card.subjectTypes ?? []).includes(want.what)) return false;
      if (want.ofSubtype !== undefined && !(card.subjectSubtypes ?? []).includes(want.ofSubtype.toLowerCase())) return false;
      // A colour (D2006): the card's printed colours, as it is in the graveyard.
      if (want.ofColour !== undefined) {
        const subject = (event as { subject?: string }).subject;
        const def = subject === undefined ? undefined : state?.cardDefs[state.instances[subject]?.defKey ?? ''];
        if (def === undefined || !def.colors.includes(want.ofColour)) return false;
      }
      const who = want.who ?? 'another';
      if (who === 'self') return isSubject;
      if (who === 'another') return !isSubject;
      return true;
    }
    /*
      "Whenever a creature you control is exiled" — and the two narrower questions inside it.

      There is no `who` here and the omission is the rule rather than an oversight: a card cannot
      watch its own exile, because the watcher loop below requires a watcher to be on the
      battlefield and a card in exile is not. `dies`, `leaves` and `to-graveyard` each carve out an
      exception for their own subject, and each was carved for a printed card — Rancor fires from
      the graveyard it has just reached. Nothing is printed that fires from exile, and a Soulherder
      exiled by its own blink would put a counter on an object that no longer exists either way
      (CR 400.7), so the two readings agree.

      What is asked is the three things the event carries, each for one word of that phrase: the
      zone it came from, so an escape cost paid out of a graveyard is not a creature you control
      leaving the battlefield; whether it was a creature at the time; and whose it was.
    */
    case 'to-exile': {
      const e = event as Extract<TriggerEvent, { kind: 'to-exile' }>;
      if ((want.from ?? 'anywhere') === 'battlefield' && e.cameFrom !== 'battlefield') return false;
      if ((want.what ?? 'any') === 'creature' && e.subjectIsCreature !== true) return false;
      const whose = want.whose ?? 'any';
      if (whose === 'any') return true;
      if (e.subjectSeat === undefined) return false;
      return whose === 'you' ? e.subjectSeat === sourceSeat : e.subjectSeat !== sourceSeat;
    }
    case 'step': {
      const e = event as Extract<TriggerEvent, { kind: 'step' }>;
      if (e.step !== want.step) return false;
      const of = want.of ?? 'you';
      // D618: an opponent's step; the host's controller is answered in `fireTrigger`, which knows it.
      if (of === 'opponent') return actorSeat !== undefined && actorSeat !== sourceSeat;
      if (of === 'enchanted-controller' || of === 'chosen-player') return true;
      return of === 'any' || actorSeat === sourceSeat;
    }
    /*
      The events that are about one permanent and may still be watched by another. One branch
      rather than six, because `who` and `of` have to mean the same thing on all of them — a
      second copy of this filter is a second place for them to drift apart.

      `combat-damage` had its own arm, two values of `who` and no `of` at all, and that is exactly
      the drift this branch exists to prevent: "whenever a creature you control deals combat damage
      to a player" is the same sentence as "whenever a creature you control dies" with a different
      verb, and it could not be written (D439). Folding it in is behaviour-preserving for everything
      already here, because `who` defaults to `'self'` and that still requires `isSubject`, and `of`
      defaults to `'any'`, which returns before the seat is ever read.
    */
    case 'etb':
    case 'dies':
    case 'attacks':
    case 'blocks':
    case 'becomes-blocked':
    // And their batched halves (D482), which take the same `who` and `of` and carry no other
    // creature at all — see their docblocks in `scriptTypes`.
    case 'blocked-creature':
    case 'blocking-creature':
    case 'attacks-unblocked':
    // And "deals damage to an opponent" (D566), the same sentence with a different verb again.
    case 'deals-damage':
    case 'combat-damage': {
      // "6 or more damage" (D2239): the amount on the event.
      if (want.kind === 'deals-damage' && want.atLeast !== undefined
        && ((event as Extract<TriggerEvent, { kind: 'deals-damage' }>).amount ?? 0) < want.atLeast) return false;
      // A planeswalker hit is heard only by "… to a player or planeswalker" (D961).
      if (event.kind === 'combat-damage' && event.planeswalker === true
        && (want.kind !== 'combat-damage' || want.orPlaneswalker !== true)) return false;
      // `self` is the default, which is why every script written before this one still means what
      // it meant: a trigger that says nothing about `who` watches only its own permanent.
      const who = want.who ?? 'self';
      // The haunted creature (D1979): `raise` offers the event to a haunting card and to nothing else.
      if (want.kind === 'dies' && who === 'haunted') return true;
      if (who === 'self' && !isSubject) return false;
      if (who === 'another' && isSubject) return false;
      /*
        `attached` is an Aura's or an Equipment's own creature, and it is a guard rather than an
        early `return true` on purpose: everything below — `what`, `nontoken`, `alone`,
        `withAtLeast`, `of` — still has to be asked. "Whenever equipped creature attacks alone" is
        a printed line, and a branch that returned early here would read it as the bare attack.
      */
      if (who === 'attached' && !isAttachedSubject) return false;
      /*
        "deals damage **to an opponent**" (D566), asked from the watcher's seat: an opponent of
        whoever controls the permanent this trigger is printed on. A missing `defender` refuses —
        an event that does not say who was hit cannot have hit an opponent.
      */
      // "Deals damage" to anything (D904) and to a player are separate events, so neither is counted twice.
      if (want.kind === 'deals-damage'
        && (want.to === 'any') !== ((event as { anything?: true }).anything === true)) return false;
      // And to a creature (D980), its own events again: no player row hears them, and they hear no player.
      if (want.kind === 'deals-damage'
        && (want.to === 'creature') !== ((event as { creature?: true }).creature === true)) return false;
      if (want.kind === 'deals-damage' && (want.to ?? 'player') === 'opponent') {
        const hit = (event as { defender?: SeatIndex }).defender;
        if (hit === undefined || hit === sourceSeat) return false;
      }
      if (want.kind === 'deals-damage' && want.combatOnly === true
        && (event as { combat?: boolean }).combat !== true) return false;
      const e = event as {
        subjectSeat?: SeatIndex; subjectIsCreature?: boolean; subjectIsToken?: boolean; subjectOwner?: SeatIndex;
        subjectIsLand?: boolean; subjectTypes?: readonly string[];
        subjectPower?: number; subjectToughness?: number;
        subjectKeywords?: readonly string[]; subjectSubtypes?: readonly string[];
        subjectCounters?: Readonly<Record<string, number>>;
        alone?: boolean; declared?: number;
      };
      // "a nontoken creature you control dies", and since D484 the same filter on the entry: both
      // events carry `subjectIsToken`, and both are printed with this word for the same reason.
      // Whose graveyard (D1014): a death is raised for the seat whose graveyard the card went to.
      if (want.kind === 'dies' && want.owner !== undefined
        && (e.subjectOwner === undefined || (want.owner === 'you') !== (e.subjectOwner === sourceSeat))) return false;
      // An attacking or a blocking creature as it died (D2242). A missing fact refuses.
      if (want.kind === 'dies' && want.attacking === true
        && (event as { subjectAttacking?: boolean }).subjectAttacking !== true) return false;
      if (want.kind === 'dies' && want.blocking === true
        && (event as { subjectBlocking?: boolean }).subjectBlocking !== true) return false;
      if ((want.kind === 'dies' || want.kind === 'etb' || want.kind === 'attacks') && want.nontoken === true
        && e.subjectIsToken === true) return false;
      // "A modified creature you control attacks" (D1738): the attacker as it is now.
      if (want.kind === 'attacks' && want.modified === true) {
        const attacker = state?.instances[(event as { subject?: string }).subject ?? ''];
        if (state === undefined || attacker === undefined || !isModified(state, attacker)) return false;
      }
      // "An equipped / enchanted creature you control attacks" (D1897): an Equipment or Aura on it now.
      // "A white / legendary / artifact / historic creature you control attacks" (D1899), the attacker live.
      if (want.kind === 'attacks' && want.attackerIs !== undefined) {
        const attacker = state?.instances[(event as { subject?: string }).subject ?? ''];
        if (state === undefined || attacker === undefined) return false;
        const ch = characteristicsOf(state, attacker);
        const legendary = ch.typeLine.supertypes.some((s) => s.toLowerCase() === 'legendary');
        const artifact = hasType(ch.typeLine, 'artifact');
        const word = want.attackerIs;
        const colour = ({ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' } as const)[word as 'white'];
        const fits = colour !== undefined ? ch.colors.includes(colour)
          : word === 'legendary' ? legendary
            : word === 'artifact' ? artifact
              // An enchantment creature (D1972).
              : word === 'enchantment' ? hasType(ch.typeLine, 'enchantment')
              // Or enchanted by an Aura (D2225, Kestia).
              : word === 'enchanted-or-enchantment' ? hasType(ch.typeLine, 'enchantment') || hasAttached(state, attacker.id, 'aura')
              // Historic (CR 700.6): legendary, an artifact, or a Saga.
              : legendary || artifact || hasSubtype(ch.typeLine, 'saga');
        if (!fits) return false;
      }
      // "~ and at least one other Warrior attack" (D2225): another attacker of this combat that fits, now.
      if (want.kind === 'attacks' && want.withOther !== undefined) {
        const subject = (event as { subject?: string }).subject;
        const other = want.withOther;
        if (state === undefined || !(state.combat?.attacks ?? []).some((a) => {
          const inst = a.attacker === subject ? undefined : state.instances[a.attacker];
          if (inst === undefined) return false;
          const ch = characteristicsOf(state, inst);
          return (other.subtype === undefined || hasSubtype(ch.typeLine, other.subtype))
            && (other.legendary !== true || ch.typeLine.supertypes.some((t) => t.toLowerCase() === 'legendary'));
        })) return false;
      }
      if (want.kind === 'attacks' && want.attachedKind !== undefined) {
        const attacker = (event as { subject?: string }).subject;
        if (state === undefined || attacker === undefined) return false;
        // "That's enchanted or equipped" (D1898): either kind.
        const kinds = want.attachedKind === 'either' ? ['aura', 'equipment'] as const : [want.attachedKind];
        if (!kinds.some((kind) => hasAttached(state, attacker, kind))) return false;
      }
      // "A nonartifact permanent you control enters" (D1538): not of that card type, off the live type line.
      if (want.kind === 'etb' && want.notType !== undefined && (e.subjectTypes ?? [want.notType]).includes(want.notType)) return false;
      // And its opposite on the entry (D706): "whenever you create a token".
      // And on an attack (D899): "whenever a Zombie token you control attacks".
      if ((want.kind === 'etb' || want.kind === 'attacks') && (want as { token?: true }).token === true && e.subjectIsToken !== true) return false;
      // "attacks **alone**" — exalted's clause, and a fact about the declaration rather than about
      // the creature, which is why the event has to carry it (CR 702.90b).
      if (want.kind === 'attacks' && want.alone === true && e.alone !== true) return false;
      // "Whenever a creature deals combat damage to you" (D1001): the player hit is the watcher's seat.
      // A hit on a planeswalker is already refused above (D961), so this asks only whose seat.
      if ((want.kind === 'combat-damage' || want.kind === 'deals-damage') && want.toYou === true
        && (event as { defender?: SeatIndex }).defender !== sourceSeat) return false;
      // "… to one of your opponents" (D2113): the player hit is another seat than the watcher's.
      if (want.kind === 'combat-damage' && want.toOpponent === true) {
        const defender = (event as { defender?: SeatIndex }).defender;
        if (defender === undefined || defender === sourceSeat) return false;
      }
      // "Whenever a Human deals damage to you" (D1456): a creature, of one of these types.
      if (want.kind === 'deals-damage' && want.fromCreatureOf !== undefined) {
        if (!(e.subjectTypes ?? []).includes('creature')) return false;
        if (want.fromCreatureOf.length > 0 && !want.fromCreatureOf.some((sub) => (
          (e.subjectSubtypes ?? []).some((printed) => printed.toLowerCase() === sub.toLowerCase())
        ))) return false;
      }
      // "Whenever ~ blocks a creature with flying" (D998), off the attacker's keywords at the block.
      if (want.kind === 'blocks' && want.blockedKeyword !== undefined
        && !((event as { blockedKeywords?: readonly string[] }).blockedKeywords ?? []).includes(want.blockedKeyword)) return false;
      // "A creature [with flying] attacks you [or a planeswalker you control]" (D996).
      if (want.kind === 'attacks' && want.at !== undefined) {
        const at = (event as { attacked?: AttackedTarget }).attacked;
        if (at === undefined) return false;
        // D1940: "one of your opponents", the defending player an opponent of the watcher's controller.
        const theirs = want.at === 'your-opponent' || want.at === 'your-opponent-or-planeswalker';
        const opponent = state === undefined ? at.defender !== sourceSeat : opponentsOf(state, sourceSeat).includes(at.defender);
        if (theirs ? !opponent : at.defender !== sourceSeat) return false;
        if ((want.at === 'you' || want.at === 'your-opponent') && at.planeswalker !== undefined) return false;
      }
      // "Whenever a Dragon you control attacks" (D635), the tribe asked as the board events ask it.
      if (want.kind === 'attacks' && want.ofSubtypes !== undefined && !want.ofSubtypes.some((sub) => (
        (e.subjectSubtypes ?? []).some((printed) => printed.toLowerCase() === sub.toLowerCase())
      ))) return false;
      // And the blocked or unblocked attacker's tribe (D2010), asked of the creature as it is now.
      if ((want.kind === 'becomes-blocked' || want.kind === 'attacks-unblocked') && want.ofSubtypes !== undefined) {
        const attacker = state?.instances[(event as { subject?: string }).subject ?? ''];
        if (state === undefined || attacker === undefined) return false;
        const subtypes = characteristicsOf(state, attacker).typeLine.subtypes.map((sub) => sub.toLowerCase());
        if (!want.ofSubtypes.some((sub) => subtypes.includes(sub.toLowerCase()))) return false;
      }
      // And its opposite (D1518): "a non-Human creature you control attacks" (Winota).
      if (want.kind === 'attacks' && want.notSubtypes !== undefined && want.notSubtypes.some((sub) => (
        (e.subjectSubtypes ?? []).some((printed) => printed.toLowerCase() === sub.toLowerCase())
      ))) return false;
      // And battalion's: at least N creatures in the declaration, counted where it happened.
      if (want.kind === 'attacks' && want.withAtLeast !== undefined
        && (e.declared ?? 0) < want.withAtLeast) return false;
      // Dethrone's (D911): the attack was declared against the player with the most life.
      if (want.kind === 'attacks' && want.mostLife === true
        && (event as { mostLife?: boolean }).mostLife !== true) return false;
      // "Attacks a player" (D1090): the attack was declared against the player, not a planeswalker.
      if (want.kind === 'attacks' && want.atPlayer === true) {
        const at = (event as { attacked?: AttackedTarget }).attacked;
        if (at === undefined || at.planeswalker !== undefined) return false;
      }
      // Training's (D912): another attacker in the declaration had greater power.
      if (want.kind === 'attacks' && want.stronger === true
        && (event as { stronger?: boolean }).stronger !== true) return false;
      // "a *creature* you control enters" is what the board-watchers say, and an enchantment
      // arriving is not that. Only asked for when the trigger asks for it, so a `self` trigger on
      // a non-creature permanent still fires for its own arrival. Anything in combat is a creature
      // by definition, which is why none of the three combat events has a `what` to ask about.
      if ((want.kind === 'etb' || want.kind === 'dies') && (want.what ?? 'permanent') === 'creature'
        && e.subjectIsCreature !== true) return false;
      // And the landfall half of the same question, asked the same way round: only when the
      // trigger asks for it, so nothing written before this changes meaning.
      if (want.kind === 'etb' && want.what === 'land' && e.subjectIsLand !== true) return false;
      // "Enters untapped" (D679), asked of the arrival itself.
      if (want.kind === 'etb' && want.untapped === true && (event as { subjectTapped?: boolean }).subjectTapped !== false) return false;
      // And "enters tapped" (D818), the same fact the other way round.
      if (want.kind === 'etb' && want.tapped === true && (event as { subjectTapped?: boolean }).subjectTapped !== true) return false;
      // And "enters from a graveyard" / "from your graveyard" (D2040).
      if (want.kind === 'etb' && want.fromGraveyard !== undefined) {
        const left = (event as { enteredFromGraveyard?: SeatIndex }).enteredFromGraveyard;
        const subject = (event as { subject?: string }).subject;
        const castFromYard = want.fromGraveyard === 'yours-or-cast' && subject !== undefined
          && state?.castPermanents?.[subject]?.from === 'graveyard' && state.instances[subject]?.zoneSeat === sourceSeat;
        if (!castFromYard && (left === undefined || (want.fromGraveyard !== 'any' && left !== sourceSeat))) return false;
      }
      // And of a death (D1113): a colour, colorless, legendary, a token.
      if (want.kind === 'dies' && event.kind === 'dies') {
        if (want.colour !== undefined && !(event.subjectColours ?? []).includes(want.colour)) return false;
        // "Nonblack", "multicolored" (D2142), asked of the same colours.
        if (want.notColour !== undefined && (event.subjectColours ?? [want.notColour]).includes(want.notColour)) return false;
        if (want.multicoloured === true && (event.subjectColours ?? []).length < 2) return false;
        if (want.colorless === true && (event.subjectColours ?? ['?']).length > 0) return false;
        if (want.legendary === true && event.subjectLegendary !== true) return false;
        if (want.token === true && event.subjectIsToken !== true) return false;
        // "An equipped creature" (D2143): an Equipment among what was attached to it as it died.
        if (want.equipped === true && !(event.attachments ?? []).some((id) => {
          const def = state?.cardDefs[state.instances[id]?.defKey ?? ''];
          return def !== undefined && parseTypeLine(def.typeLine).subtypes.includes('Equipment');
        })) return false;
      }
      // The subject words of an entry (D1112): a colour, colorless, legendary, a mana value.
      if (want.kind === 'etb' && event.kind === 'etb') {
        if (want.colour !== undefined && !(event.subjectColours ?? []).includes(want.colour)) return false;
        if (want.notColour !== undefined && (event.subjectColours ?? [want.notColour]).includes(want.notColour)) return false;
        if (want.multicoloured === true && (event.subjectColours ?? []).length < 2) return false;
        if (want.colorless === true && (event.subjectColours ?? ['?']).length > 0) return false;
        if (want.legendary === true && event.subjectLegendary !== true) return false;
        if (want.nonbasic === true && event.subjectBasic !== false) return false;
        if (want.faceDown === true && event.subjectFaceDown !== true) return false;
        if (want.manaValueAtLeast !== undefined && !((event.subjectManaValue ?? -1) >= want.manaValueAtLeast)) return false;
        if (want.manaValueAtMost !== undefined && !(event.subjectManaValue !== undefined && event.subjectManaValue <= want.manaValueAtMost)) return false;
      }
      /*
        And the two the board prints as often as "creature" (D477): "whenever an **artifact** you
        control enters", constellation's and eerie's "an **enchantment** you control enters".

        Answered from the subject's live type line rather than from a boolean of its own, because
        unlike creature and land there is nothing in the characteristics layer that these two mean
        beyond being on the type line. `subjectTypes` says why the other two keep their booleans.
      */
      if ((want.kind === 'etb' || want.kind === 'dies')
        && (want.what === 'artifact' || want.what === 'enchantment')
        && !(e.subjectTypes ?? []).includes(want.what)) return false;
      // "A land is put into a graveyard from the battlefield" (D995), off the same live type line.
      if (want.kind === 'dies' && want.what === 'land' && !(e.subjectTypes ?? []).includes('land')) return false;
      // "Another creature or artifact you control" and "a nonland permanent" (D1122), off the same.
      if ((want.kind === 'dies' || want.kind === 'etb') && want.what === 'artifact-or-creature'
        && e.subjectIsCreature !== true && !(e.subjectTypes ?? []).includes('artifact')) return false;
      if (want.kind === 'dies' && want.what === 'nonland' && (e.subjectTypes ?? ['land']).includes('land')) return false;
      // D1935: "an artifact or enchantment", either type, off the same.
      if (want.kind === 'dies' && want.what === 'artifact-or-enchantment'
        && !(e.subjectTypes ?? []).includes('artifact') && !(e.subjectTypes ?? []).includes('enchantment')) return false;
      // "A creature or planeswalker dies" (D576): either type, off the same live type line. And enters (D2226).
      if ((want.kind === 'dies' || want.kind === 'etb') && want.what === 'creature-or-planeswalker'
        && e.subjectIsCreature !== true && !(e.subjectTypes ?? []).includes('planeswalker')) return false;
      // "A creature or enchantment you control enters" (D2226): either type.
      if (want.kind === 'etb' && want.what === 'creature-or-enchantment'
        && e.subjectIsCreature !== true && !(e.subjectTypes ?? []).includes('enchantment')) return false;
      /*
        The characteristic filters (D478), each asked of what the event carries rather than of the
        board: by the time a death trigger resolves the permanent is in a graveyard with no
        counters and no keywords (CR 603.6e), and by the time an entry trigger resolves another
        effect may already have changed it.

        A missing fact fails the filter rather than passing it. An event raised without a power —
        anything that is not a creature — cannot be "a creature with power 3 or greater", so the
        `?? -Infinity` reading would be wrong in the lenient direction; `undefined` is refused.
      */
      // "An artifact creature you control deals combat damage" (D602), off the creature's live types.
      if (want.kind === 'combat-damage' && (want.what === 'artifact' || want.what === 'land')
        && !(e.subjectTypes ?? []).includes(want.what)) return false;
      // The subject words D773 reads: token, legendary, enchanted, modified.
      if (want.kind === 'combat-damage') {
        const hit = event as { subjectIsToken?: boolean; subjectLegendary?: boolean; subjectEnchanted?: boolean; subjectModified?: boolean };
        if (want.token === true && hit.subjectIsToken !== true) return false;
        if (want.legendary === true && hit.subjectLegendary !== true) return false;
        if (want.enchanted === true && hit.subjectEnchanted !== true) return false;
        if (want.modified === true && hit.subjectModified !== true) return false;
      }
      // The same characteristic filters on the creature that hit (D602) as on the board events.
      // And on the attacker (D996, D1008): "a creature you control with a +1/+1 counter on it attacks".
      if (want.kind === 'etb' || want.kind === 'dies' || want.kind === 'combat-damage' || want.kind === 'attacks') {
        if (want.powerAtLeast !== undefined
          && !(e.subjectPower !== undefined && e.subjectPower >= want.powerAtLeast)) return false;
        if (want.powerAtMost !== undefined
          && !(e.subjectPower !== undefined && e.subjectPower <= want.powerAtMost)) return false;
        if (want.toughnessAtLeast !== undefined
          && !(e.subjectToughness !== undefined
            && e.subjectToughness >= want.toughnessAtLeast)) return false;
        if (want.toughnessAtMost !== undefined
          && !(e.subjectToughness !== undefined
            && e.subjectToughness <= want.toughnessAtMost)) return false;
        // "With power equal to its toughness" (D2008).
        if (want.powerEqualsToughness === true
          && !(e.subjectPower !== undefined && e.subjectPower === e.subjectToughness)) return false;
        // "With a counter on it" (D1008) is any counter at all.
        if (want.withCounter !== undefined && (want.withCounter === 'any'
          ? !Object.entries(e.subjectCounters ?? {}).some(([kind, count]) => count > 0 && !MARKERS.has(kind))
          : (e.subjectCounters?.[want.withCounter] ?? 0) < 1)) return false;
        if (want.withKeyword !== undefined
          && !(e.subjectKeywords ?? []).includes(want.withKeyword)) return false;
        // And without one (D1777), on a death: the keywords it had as it died. And on an attack (D2199).
        if ((want.kind === 'dies' || want.kind === 'attacks') && want.withoutKeyword !== undefined
          && (e.subjectKeywords ?? []).includes(want.withoutKeyword)) return false;
        /*
          And the tribe (D479), matched case-insensitively against the subject's live subtypes —
          the same comparison the cast event's `ofSubtypes` makes, because the printed line
          capitalises a subtype and nothing lowercases it on the way past.
        */
        if (want.ofSubtypes !== undefined && !want.ofSubtypes.some((sub) => (
          (e.subjectSubtypes ?? []).some((printed) => printed.toLowerCase() === sub.toLowerCase())
        ))) return false;
        // And not of one (D1905): "another non-Human creature you control enters" (Wildborn Preserver).
        const notSubtypes = (want as { notSubtypes?: readonly string[] }).notSubtypes;
        if (notSubtypes !== undefined && notSubtypes.some((sub) => (
          (e.subjectSubtypes ?? []).some((printed) => printed.toLowerCase() === sub.toLowerCase())
        ))) return false;
      }
      const of = want.of ?? 'any';
      if (of === 'any') return true;
      if (e.subjectSeat === undefined) return false;
      return of === 'you' ? e.subjectSeat === sourceSeat : e.subjectSeat !== sourceSeat;
    }
    /*
      Ward's event, and the one filter it needs: whose spell or ability did the targeting.

      `raise` has already narrowed the watchers to the permanent that was targeted, so there is no
      `who` to ask about — but there is very much a `by`, and it defaults to `opponent` rather than
      to `you`. Without that default a Ward {2} would counter its own controller's Giant Growth,
      which is the one thing ward never does.
    */
    // "Whenever you / an opponent / a player commits a crime" (D997): whose crime.
    case 'crime': {
      const by = want.by ?? 'you';
      if (by === 'any') return true;
      if (actorSeat === undefined) return false;
      return by === 'you' ? actorSeat === sourceSeat : actorSeat !== sourceSeat;
    }
    case 'targeted': {
      // Its own permanent, or its host (D998), or one of the watcher's controller's (D1021).
      const who = want.who ?? 'self';
      if (who === 'self' && !isSubject) return false;
      if (who === 'attached' && !isAttachedSubject) return false;
      if (who === 'another' && isSubject) return false;
      if ((who === 'any' || who === 'another') && !(want.orSelf === true && isSubject)) {
        const e = event as Extract<TriggerEvent, { kind: 'targeted' }>;
        if (want.of === 'you' && e.subjectSeat !== sourceSeat) return false;
        const types = e.subjectTypes ?? [];
        if (want.what === 'creature' && !types.includes('creature')) return false;
        if (want.what === 'creature-or-planeswalker' && !types.includes('creature') && !types.includes('planeswalker')) return false;
        if (want.ofSubtypes !== undefined && !want.ofSubtypes.some((sub) => (
          (e.subjectSubtypes ?? []).some((printed) => printed.toLowerCase() === sub.toLowerCase())
        ))) return false;
        if (want.withCounter !== undefined && (e.subjectCounters?.[want.withCounter] ?? 0) < 1) return false;
      }
      if (want.spellOnly === true && (event as { bySpell?: boolean }).bySpell !== true) return false;
      if (want.instantOrSorcery === true
        && (event as { byInstantOrSorcery?: boolean }).byInstantOrSorcery !== true) return false;
      const by = want.by ?? 'opponent';
      if (by === 'any') return true;
      if (actorSeat === undefined) return false;
      return by === 'you' ? actorSeat === sourceSeat : actorSeat !== sourceSeat;
    }
    /*
      A Saga's chapter, which is about one permanent and one number.

      `raise` has already narrowed the watchers to the Saga the counter went on, so all that is
      left is whether this is the chapter that number means. A Saga with chapters I, II and III
      sees all three events over three turns and each ability answers to exactly one.
    */
    /*
      A reflexive trigger (D948). Nothing raises this event: `settle` hands it straight to the one
      trigger it found on the card by key, so there is nothing left to compare here.
    */
    case 'reflexive':
      return true;
    case 'chapter': {
      const e = event as Extract<TriggerEvent, { kind: 'chapter' }>;
      return isSubject && e.n === want.n;
    }
    /*
      "Whenever ~ is dealt damage" (D566) and "becomes tapped": its own permanent, or since D994 the
      permanent this Aura or Equipment was attached to (`who: 'attached'`). `raise` offers both.
      "Is dealt combat damage" (D992): the combat event only.
    */
    // Its own untap, or the board's (D1124).
    case 'becomes-untapped': {
      const who = want.who ?? 'self';
      if (who === 'any' || who === 'another') {
        return boardSubjectMatches(want, event as Extract<TriggerEvent, { kind: 'becomes-untapped' }>, sourceSeat, isSubject);
      }
      return isSubject;
    }
    case 'becomes-tapped':
    case 'damaged': {
      // The board's version (D1121): "whenever a creature an opponent controls becomes tapped".
      if (want.kind === 'becomes-tapped' && (want.who === 'any' || want.who === 'another')) {
        return boardSubjectMatches(want, event as Extract<TriggerEvent, { kind: 'becomes-tapped' }>, sourceSeat, isSubject);
      }
      // And a creature the board watches being dealt damage (D1186).
      if (want.kind === 'damaged' && (want.who === 'any' || want.who === 'another')) {
        return boardSubjectMatches(want, event as Extract<TriggerEvent, { kind: 'damaged' }>, sourceSeat, isSubject)
          && !(want.combatOnly === true && (event as { combat?: boolean }).combat !== true);
      }
      // An attached watcher is only ever offered its own host's event by `raise`, so only `self`
      // needs asking: an Aura's own "this enchantment becomes tapped" is not its host tapping.
      const who = (want as { who?: 'self' | 'attached' }).who ?? 'self';
      if (who === 'self' && !isSubject) return false;
      return !(want.kind === 'damaged' && want.combatOnly === true && (event as { combat?: boolean }).combat !== true);
    }
    /*
      Its own leaving, and since D1121 the board's: "whenever another creature you control leaves
      the battlefield". `raise` offers a leave to the whole board only while something there
      watches for one, so the plain trigger now asks whether the leave was its own.
    */
    case 'leaves': {
      const who = want.who ?? 'self';
      if (who === 'any' || who === 'another') {
        return boardSubjectMatches(want, event as Extract<TriggerEvent, { kind: 'leaves' }>, sourceSeat, isSubject);
      }
      return isSubject;
    }
    // Narrowed to its own permanent by `raise`, like the two above: a morph turning over is its
    // own business, and the one thing worth checking is already checked by being in that list.
    // And the board's version (D1123), the same question as D1121's.
    case 'turned-face-up': {
      const who = want.who ?? 'self';
      if (who === 'any' || who === 'another') {
        return boardSubjectMatches(want, event as Extract<TriggerEvent, { kind: 'turned-face-up' }>, sourceSeat, isSubject);
      }
      return isSubject;
    }
    // "When this Class becomes level 2" (D1712): its own, at that level.
    case 'class-level':
      return isSubject && (want as Extract<TriggerEvent, { kind: 'class-level' }>).level === (event as Extract<TriggerEvent, { kind: 'class-level' }>).level;
    // "Whenever you fully unlock a Room" (D1299): yours, which is whoever unlocked it.
    case 'room-fully-unlocked':
      return actorSeat === sourceSeat;
    // A player targeted (D1934): the watcher's controller, by whom, and a spell only.
    case 'player-targeted': {
      const e = event as Extract<TriggerEvent, { kind: 'player-targeted' }>;
      const w = want as Extract<TriggerEvent, { kind: 'player-targeted' }>;
      if (e.targetedSeat !== sourceSeat) return false;
      if (w.spellOnly === true && e.bySpell !== true) return false;
      const by = w.by ?? 'opponent';
      if (by === 'any') return true;
      if (actorSeat === undefined) return false;
      return by === 'you' ? actorSeat === sourceSeat : actorSeat !== sourceSeat;
    }
    // An ability activated (D1917): whose, of what, and a loyalty ability.
    case 'ability-activated': {
      const e = event as Extract<TriggerEvent, { kind: 'ability-activated' }>;
      const w = want as Extract<TriggerEvent, { kind: 'ability-activated' }>;
      // "An ability of equipped creature" (D2148): the watcher's host's.
      if (w.who === 'attached' && !isAttachedSubject) return false;
      const by = w.by ?? 'you';
      if (by === 'you' && actorSeat !== sourceSeat) return false;
      if (by === 'opponent' && actorSeat === sourceSeat) return false;
      if (w.loyalty === true && e.isLoyalty !== true) return false;
      if (w.ofTypes !== undefined && (e.fromBattlefield !== true || !w.ofTypes.some((t) => (e.sourceTypes ?? []).includes(t)))) return false;
      if (w.ofSubtypes !== undefined && !w.ofSubtypes.some((s) => (e.sourceSubtypes ?? []).some((x) => x.toLowerCase() === s.toLowerCase()))) return false;
      return true;
    }
    // A Room's door (D1298): its own permanent's, and the door this ability is printed on.
    case 'door-unlocked': {
      const door = (event as Extract<TriggerEvent, { kind: 'door-unlocked' }>).door;
      const wanted = (want as Extract<TriggerEvent, { kind: 'door-unlocked' }>).door;
      return isSubject && (wanted === undefined || wanted === door);
    }
    // And a transform, for exactly the same reason.
    case 'transformed':
    // And phasing (D1029), narrowed to its own permanent the same way.
    case 'phases-in':
    case 'phases-out':
    // And an attachment coming off a permanent (D1802), narrowed to the attachment itself.
    case 'unattached':
    // And day becoming night or night becoming day, which every permanent sees (D593).
    case 'day-night':
      return true;
    default:
      return false;
  }
}

/**
 * Puts every triggered ability that wants this event onto the stack.
 *
 * `subject` is the permanent the event happened to, for events that are about one object (a
 * creature entering, dying, attacking) — only that permanent's own triggers fire. `actor` is the
 * player who did it, for events that are about an action (casting a spell, gaining life).
 */
/**
 * Whether the engine passes priority for this seat when passing is all it can do.
 *
 * One answer to one question, for the three callers that ask it: the auto-pass loop, the per-seat
 * view, and the table's own toggle by way of that view. A seat missing from the list is on, which
 * also means a game stored before the list existed comes back with everybody auto-passing — the
 * default it had.
 */
export function autoPassFor(state: GameState, seat: SeatIndex): boolean {
  return !(state.autoPassOff ?? []).includes(seat);
}

/**
 * The seats in APNAP order: the active player, then everybody else in turn order (CR 101.4).
 *
 * The order simultaneous triggers are *put on* the stack, which is the reverse of the order they
 * resolve in — the active player's go on first and so resolve last (CR 603.3b). Before this the
 * engine walked seats by index, which gets the rule right only when the active player happens to
 * hold the lowest seat number: measured over 60 four-seat pods, 34 batches of simultaneous
 * triggers belonged to more than one player and 2 of them went on in the wrong order.
 *
 * Eliminated seats are kept out: a player who has left has no permanents and no triggers, and
 * including them would only make the order depend on how many people had already lost.
 */
function apnapSeats(state: GameState): SeatIndex[] {
  const live = state.seats.filter((s) => !s.eliminated).map((s) => s.index);
  if (live.length === 0) return state.seats.map((s) => s.index);
  const start = live.indexOf(state.activeSeat);
  // The active player may themselves be mid-elimination, in which case turn order from the next
  // live seat is the best reading there is.
  if (start < 0) return live;
  return [...live.slice(start), ...live.slice(0, start)];
}

/**
 * Which object on the stack an event was about, for the two events that are about one.
 *
 * A ward's `targeted` is the spell that took aim at its creature; a `spell-cast` is the spell that
 * was just cast. Everything else here is about a permanent or a player, and gets nothing. It is a
 * function rather than a line inside `raise` because both of that function's readers need it — the
 * intervening-if clause is asked before the ability is built, and it has to be asked the same
 * question the resolution will ask it later.
 */
function answeringFor(event: TriggerEvent): string | undefined {
  // And a player targeted (D2074): "Whenever you become the target of a spell or ability …".
  if (event.kind === 'targeted' || event.kind === 'player-targeted' || event.kind === 'spell-cast' || event.kind === 'unattached') return event.object;
  // And an activation (D2148): the ability on the stack, for "copy that ability".
  if (event.kind === 'ability-activated') return event.object;
  return undefined;
}

/**
 * One trigger, asked whether this event fired it, and put on the stack if it did.
 *
 * Pulled out of `raise`'s watcher loop because there are now **two** places a permanent's
 * triggered abilities come from: the ones printed on its own card, and the ones another permanent
 * is handing it (`ContinuousEffect.grants`). Everything after "does this match" is identical for
 * the two — the intervening-if clause asked its first time, the five fields saying what the event
 * was about, the targets that are obvious and the prompt when they are not — and the version of
 * this engine where that was duplicated for the granted case would have been two copies drifting
 * apart, which is the bug `modsFrom`'s docblock is about.
 *
 * `holder` is the permanent whose ability this is, which for a granted trigger is **not** the card
 * that defines it: the ability belongs to the creature it was given to (CR 113.6), so the
 * condition, the targets and the resolution all read the holder as their source, and the
 * controller is the holder's controller. `grantedBy` is the only thing that travels differently,
 * and it travels to the stack object so the resolution can find the definition again.
 *
 * Returns the state unchanged when the trigger did not fire, which is most calls.
 */
/** How many of a declaration's attackers fit a `withAttacker` filter (D1700). */
function attackersFitting(
  state: GameState, event: TriggerEvent,
  filter: NonNullable<Extract<TriggerEvent, { kind: 'attack-declared' }>['withAttacker']>,
): number {
  if (event.kind !== 'attack-declared') return 0;
  return (event.attackerIds ?? []).filter((id, i) => (filter.atAPlayer !== true || event.attackerAtPlayer?.[i] === true)
    && attackerFits(state, id, filter)).length;
}

/** Whether one attacker fits a `withAttacker` filter: its kinds and clauses, and a real counter where named (D2083). */
function attackerFits(
  state: GameState, id: string,
  filter: NonNullable<Extract<TriggerEvent, { kind: 'attack-declared' }>['withAttacker']>,
): boolean {
  if (!permanentFits(state, id, filter.kinds, filter.clauses)) return false;
  return filter.withCounters !== true
    || Object.entries(state.instances[id]?.counters ?? {}).some(([kind, n]) => (n ?? 0) > 0 && !MARKERS.has(kind));
}

/** How many of a declaration's attackers had this creature type (D1261). */
function attackersOfType(event: TriggerEvent, subtype: string): number {
  if (event.kind !== 'attack-declared') return 0;
  return (event.attackerSubtypes ?? []).filter((subs) => subs.some((s) => s.toLowerCase() === subtype.toLowerCase())).length;
}

function fireTrigger(
  state: GameState, trigger: TriggerDef, holder: string, inst: CardInstance,
  abilityIndex: number, event: TriggerEvent, actor: SeatIndex | undefined,
  subject: string | undefined, fromStack: boolean, grantedBy?: GrantedTriggerRef,
): GameState {
  let next = state;
  // A delayed trigger is scheduled, not watched for: the step it names drains it exactly once
  // and the ordinary event path must never fire it (CR 603.7). See `TriggerDef.delayed`.
  if (trigger.delayed === true) return next;
  /*
    A spell on the stack watches its own cast and nothing else.

    Without this a card being cast would fire every battlefield trigger printed on it on the
    way past: a Guttersnipe cast as a creature spell is not a Guttersnipe in play, and a
    prowess creature does not get +1/+1 for being cast. `self` is what tells the two apart,
    and it is asked here rather than in `triggerMatches` because this is a fact about where the
    watcher *is* rather than about what the event was.
  */
  if (fromStack && !(trigger.on.kind === 'spell-cast' && trigger.on.self === true)) return next;
  /*
    Heroic: "whenever you cast a spell **that targets this creature**" (CR 702.86a, D476).

    Here rather than in `triggerMatches` for the reason `self` above is: it is a question about
    which permanent is watching, and `triggerMatches` is not told the holder. The targets are on
    the event — `targetIds`, card targets only — because by the time this ability resolves the
    spell may have been countered or have resolved off the stack.

    `targetIds` is absent on an event the engine raised before this field existed; an absent list
    means "no card targets", which is the reading that refuses rather than the one that fires.
  */
  if (trigger.on.kind === 'spell-cast' && trigger.on.targetsSelf === true
    && !(event.kind === 'spell-cast' && (event.targetIds ?? []).includes(holder))) return next;
  /*
    "…a spell that targets a creature (you control / an opponent controls), or an opponent" (D988):
    asked here for `targetsSelf`'s reason — "you" is this watcher's controller — of the creatures
    the spell targets as they are on the battlefield now, as the trigger fires.
  */
  if (trigger.on.kind === 'spell-cast' && trigger.on.targetsWhat !== undefined) {
    const want = trigger.on.targetsWhat;
    const mine = inst.zoneSeat;
    const ids = event.kind === 'spell-cast' ? event.targetIds ?? [] : [];
    const seats = event.kind === 'spell-cast' ? event.targetSeats ?? [] : [];
    const creatures = ids.filter((id) => {
      const target = next.instances[id];
      return target !== undefined && target.zone === 'battlefield' && characteristicsOf(next, target).isCreature;
    });
    const fits = want === 'creature' ? creatures.length > 0
      : want === 'creature-you-control' ? creatures.some((id) => next.instances[id]!.zoneSeat === mine)
        // D2247: the watcher's controller as a player target, alone or with their creatures.
        : want === 'you' ? seats.includes(mine)
          : want === 'you-or-creature-you-control' ? seats.includes(mine) || creatures.some((id) => next.instances[id]!.zoneSeat === mine)
            : seats.some((seat) => seat !== mine) || creatures.some((id) => next.instances[id]!.zoneSeat !== mine);
    if (!fits) return next;
  }
  /*
    "…a spell of the chosen color / type" (D643): the watcher's own answer, so two Vanquisher's
    Banners naming different tribes each draw for their own. A creature type is compared as the
    subtypes are printed, case-insensitively, as `ofSubtypes` is.
  */
  if (trigger.on.kind === 'spell-cast' && trigger.on.ofChosen !== undefined && event.kind === 'spell-cast') {
    const chosen = next.instances[holder]?.chosen;
    const fits = trigger.on.ofChosen === 'color'
      ? chosen?.color !== undefined && (event.colors ?? []).includes(chosen.color)
      : chosen?.type !== undefined
        && (event.subtypes ?? []).some((t) => t.toLowerCase() === chosen.type!.toLowerCase());
    if (!fits) return next;
  }
  /*
    The attachment, resolved here rather than in `triggerMatches` for the same reason `self` is:
    it is a fact about where the watcher *is*, not about what the event was.

    Read through `next.instances[holder]` rather than off the captured `inst`, and the difference
    is **not** the one a first reading suggests: both call sites below pass the holder's own
    instance, including the granted-ability one (CR 113.6 moves the ability, not the lookup), so
    `inst.attachedTo` names the same permanent. What the lookup buys is freshness — `inst` was
    captured before this permanent's earlier triggers were offered the event, and `next` is current.
    Nothing in that loop resolves anything, so no card can tell the two apart today; a break run
    confirmed it, failing no test when switched to `inst`. It stays as the reading that is right by
    construction rather than by an argument about what the loop does not do.

    `attachedTo` lives on the Aura or Equipment and points at its host, so this is one lookup and
    no search.
  */
  const attachedHost = next.instances[holder]?.attachedTo ?? null;
  /*
    Was this watcher attached to what the event is about? Two sources, and the event wins when it
    has an answer.

    For an attack or a hit the attachment is still on the board, so the live reading is the right
    one. For a **death** it is not: `relocate` detaches everything pointing at a card as it leaves,
    which it has to (a dead creature's `+2/+0` would otherwise sit in `effects` for ever), so by
    here the Equipment is attached to nothing rather than to something dead. The `dies` event
    carries the list it had instead — see `GameState.detached` — and `??` is what makes the two
    readings one rule: the event's answer when there is one, the board's when there is not.

    D433 deferred `who: 'attached'` on `dies` over exactly this and guessed it was an ordering
    question. It was a defect, and a probe is what settled it: a Lead Pipe on a creature killed by a
    Bolt fired nothing, with `attachedTo` already null.
  */
  const wasAttached = (event as { attachments?: readonly string[] }).attachments?.includes(holder);
  /*
    "A creature **dealt damage by ~ this turn** dies" (D566).

    Here for the reason `targetsSelf` is: it asks which permanent is watching, and `triggerMatches`
    is not told. The event carries the refs of everything that hit the dead creature this turn;
    this asks whether the watcher is one of them, **as the object it is now**, so a Vampire
    blinked since the bite is not credited with it (CR 400.7).

    An absent list refuses: a creature nothing damaged was not dealt damage by anybody.
  */
  // "At the beginning of the upkeep of enchanted creature's controller" (D618): whose step it is has
  // to be the seat that controls what this is attached to, now.
  if (trigger.on.kind === 'step' && trigger.on.of === 'enchanted-controller') {
    const host = next.instances[next.instances[holder]?.attachedTo ?? ''];
    if (host === undefined || host.zone !== 'battlefield' || host.zoneSeat !== actor) return next;
  }
  // "At the beginning of the chosen player's upkeep" (D1985): the seat chosen as the watcher entered.
  if (trigger.on.kind === 'step' && trigger.on.of === 'chosen-player') {
    const chosen = next.instances[holder]?.chosen?.player;
    if (chosen === undefined || chosen !== actor) return next;
  }
  // "One or more [other] [nontoken] creatures [you control] die" (D1000): at least one in the batch
  // has to be what the trigger names, and "other" is asked of the watcher itself.
  if (trigger.on.kind === 'creatures-died' || trigger.on.kind === 'permanents-left') {
    if (batchCount(trigger.on, event, holder, inst.zoneSeat) === 0) return next;
  }
  // A player dealt damage (D1115): asked from the watcher's side.
  if (trigger.on.kind === 'player-damaged') {
    const want = trigger.on;
    const hit = event.kind === 'player-damaged' ? event : undefined;
    const mine = inst.zoneSeat;
    if (hit?.defender === undefined) return next;
    if ((want.to ?? 'any') === 'you' && hit.defender !== mine) return next;
    if ((want.to ?? 'any') === 'opponent' && hit.defender === mine) return next;
    if ((want.by ?? 'any') === 'you' && hit.sourceSeat !== mine) return next;
    if ((want.by ?? 'any') === 'opponent' && (hit.sourceSeat === undefined || hit.sourceSeat === mine)) return next;
    if (want.noncombat === true && hit.combat === true) return next;
    // "5 or more damage" (D2239).
    if (want.atLeast !== undefined && (hit.amount ?? 0) < want.atLeast) return next;
  }
  // "One or more [other] [nontoken] <kind> [you control] enter" (D1108): at least one in the batch.
  if (trigger.on.kind === 'permanents-entered') {
    if (batchCount(trigger.on, event, holder, inst.zoneSeat) === 0) return next;
  }
  // A state trigger (D1004, CR 603.8): only while the state holds, and not again while it is on the stack.
  if (trigger.on.kind === 'state') {
    // "When ~ has no ice counters on it" (D1460): the watcher's own counters.
    const kind = trigger.on.noCounter;
    const holds = kind !== undefined
      ? (next.instances[holder]?.zone === 'battlefield' && (next.instances[holder]!.counters[kind] ?? 0) === 0)
      : trigger.on.none !== undefined ? stateHolds(next, holder, trigger.on.none)
      // "When you control a Dwarf / seven or more Thrulls" (D1920): at least so many.
      : trigger.on.some !== undefined && stateCount(next, holder, trigger.on.some) >= trigger.on.some.atLeast;
    if (!holds) return next;
    if (next.stackOrder.some((id) => {
      const o = next.stackObjects[id];
      return o !== undefined && o.kind === 'triggered' && o.source === holder && o.abilityIndex === abilityIndex;
    })) return next;
  }
  // Chalice of the Void (D1452): the spell's mana value against this permanent's counters now.
  if (trigger.on.kind === 'spell-cast' && trigger.on.manaValueEqualsCounters !== undefined) {
    const value = event.kind === 'spell-cast' ? event.manaValue : undefined;
    if (value === undefined || value !== (inst.counters[trigger.on.manaValueEqualsCounters] ?? 0)) return next;
  }
  // Nyota Uhura (D1769): the spell's mana value against the number this permanent chose.
  // And Talion (D1770): or its power, or its toughness, for a spell that has them.
  if (trigger.on.kind === 'spell-cast' && trigger.on.manaValueEqualsChosen !== undefined) {
    const chosen = inst.chosen?.number;
    const cast = event.kind === 'spell-cast' ? event : undefined;
    const values = cast === undefined ? []
      : trigger.on.manaValueEqualsChosen === true ? [cast.manaValue]
      : [cast.manaValue, cast.power, cast.toughness];
    if (chosen === undefined || !values.includes(chosen)) return next;
  }
  // Increment (D1019): more mana spent on the spell than this creature's power or its toughness.
  if (trigger.on.kind === 'spell-cast' && trigger.on.manaSpentOverSelf === true) {
    const spent = event.kind === 'spell-cast' ? event.manaSpent ?? 0 : 0;
    const size = characteristicsOf(next, inst);
    if (!(spent > size.power || spent > size.toughness)) return next;
  }
  if (trigger.on.kind === 'dies' && trigger.on.damagedBy === 'self') {
    const hitBy = event.kind === 'dies' ? event.subjectDamagedBy ?? [] : [];
    if (!hitBy.includes(damageSourceRef(next, holder))) return next;
  }
  if (!triggerMatches(
    event, trigger.on, inst.zoneSeat, actor, holder === subject,
    wasAttached ?? (attachedHost !== null && attachedHost === subject), next, subject,
  )) return next;
  /*
    The intervening-if clause, asked the first of its two times (CR 603.4).

    Before the ability goes on the stack, not after: a trigger whose condition is false does
    not trigger at all, so nobody gets to respond to it and nothing appears in the log. The
    second ask is in `resolveTop`, where a condition that has since become false removes the
    ability from the stack.
  */
  if (trigger.condition !== undefined && !trigger.condition({
    state: next,
    source: holder,
    controller: inst.zoneSeat,
    targets: [],
    x: 0,
    decisions: [],
    kicked: false,
    ...(subject === undefined ? {} : { subject }),
    /*
      And the object the event was about, which the *second* ask (in `resolveTop`) has always
      had and this one did not.

      A condition that reads the spell on the stack is the whole of what Chalice of the Void
      is: "whenever a player casts a spell with mana value equal to the number of charge
      counters on this". Without it here, the first ask would answer a different question from
      the second — the ability would go on the stack for every spell anybody cast and then
      vanish on resolution — which is observably the wrong card: an opponent would see a
      trigger they could respond to for a spell that was never going to be countered.
    */
    ...(answeringFor(event) === undefined ? {} : { answering: answeringFor(event) }),
    // And the seat whose action it was (D1948): "whenever enchanted player draws a card" is a
    // condition on who drew. The second ask reads it off the stack object.
    ...(actor === undefined ? {} : { actor }),
    // And what an attack was aimed at (D765), which the second ask reads off the stack object:
    // "whenever a creature attacks enchanted player" is a condition on it.
    // And the block events (D1539), which carry the attack's too: "becomes blocked, defending player …".
    ...((event.kind === 'attacks' || event.kind === 'attacks-unblocked' || event.kind === 'blocked-creature'
      || event.kind === 'becomes-blocked') && event.attacked !== undefined
      ? { attacked: event.attacked } : {}),
    // And the player a creature's damage hit (D1951), as the stack object carries it: "deals combat
    // damage to enchanted player" is a condition on who was hit.
    ...((event.kind === 'deals-damage' || event.kind === 'combat-damage' || event.kind === 'combat-damage-dealt')
      && (event as { defender?: SeatIndex }).defender !== undefined
      ? { attacked: { defender: (event as { defender: SeatIndex }).defender } } : {}),
    // And the other creature of a block (D1660), which the second ask reads off the stack object:
    // "becomes blocked by a white creature" is a condition on it.
    // And the creature damaged (D1881): "deals damage to a Dinosaur" is a condition on it.
    ...((event.kind === 'blocks' || event.kind === 'becomes-blocked'
      || (event.kind === 'deals-damage' && (event as { creature?: true }).creature === true)) && event.blocked !== undefined
      ? { blocked: event.blocked } : {}),
    /*
      And what the subject had on it, which the second ask has always had for the same reason.

      Undying is the card that needs it: "if it had no +1/+1 counter on it" is an intervening-if
      about a creature that is already in a graveyard with its counters taken off, so the only
      place the answer survives is the snapshot the event carries. Without this line the first
      ask would say yes for a creature that had a counter and the second would say no — the
      ability would go on the stack for an opponent to respond to and then do nothing, which is
      the shape of wrongness this clause exists to prevent.
    */
    ...('subjectCounters' in event && event.subjectCounters !== undefined
      ? { subjectCounters: event.subjectCounters }
      : {}),
  })) return next;
  /*
    "This ability triggers only once each turn." — spent here, where the ability *triggers*, rather
    than where it resolves (D532). See `TriggerDef.onceEachTurn`.

    After the intervening-if clause and before the targets, which is exactly where "it triggered"
    becomes true: a condition that is false means the ability never triggered at all and must not
    spend the turn's one firing, while a trigger with no legal target *did* trigger and spends it
    (CR 603.3d).

    Read and written through `next.instances[holder]` rather than the captured `inst`, for the
    reason the attachment lookup above gives: `next` is current and `inst` was captured before this
    permanent's earlier triggers were offered the event. A permanent that is no longer in
    `instances` at all cannot carry the record, and fires without one — unreachable for anything
    this compiler emits, since every restricted printing is a battlefield trigger whose holder is
    still an object in the graveyard by the time a `dies` event is dispatched.
  */
  if (trigger.onceEachTurn === true && next.instances[holder] !== undefined) {
    // D2121: one printed ability read as several events records under its first's key.
    const fireKey = triggerFireKey(abilityIndex - (trigger.onceEachTurnWith ?? 0), grantedBy);
    if (requireInstance(next, holder).abilityUsedTurn?.[fireKey] === next.turn) return next;
    next = withInstance(next, holder, {
      abilityUsedTurn: {
        ...requireInstance(next, holder).abilityUsedTurn, [fireKey]: next.turn,
      },
    });
  }
  const specs = trigger.targets ?? [];
  /*
    Which player this event was about, for the two events that are about one.

    An attack trigger says who was attacked; a combat-damage trigger says who was hit. They are
    the same question — "the player this ability's event happened to" — so they travel the same
    way rather than growing a second field for the second card that needs it. See
    `StackObject.attacked`.
  */
  // The block events too (D1539): "becomes blocked, defending player …" is about the attack's player.
  const attacked = event.kind === 'attacks' || event.kind === 'attacks-unblocked'
    || event.kind === 'blocked-creature' || event.kind === 'becomes-blocked'
    ? event.attacked
    /*
      "That player" after a player is dealt damage (D1115): the one hit, unless it was the watcher's
      own controller, and then the one whose source hit them (Michiko Konda's "that player
      sacrifices a permanent").
    */
    : event.kind === 'player-damaged' && event.defender !== undefined
      ? (event.defender !== inst.zoneSeat ? { defender: event.defender }
        : event.sourceSeat === undefined ? undefined : { defender: event.sourceSeat })
    // And one player of a declaration (D2204): "whenever you attack a player, … that player …".
    : event.kind === 'attack-declared' && event.perPlayer === true && event.defender !== undefined
      ? { defender: event.defender }
    : (event.kind === 'combat-damage' || event.kind === 'combat-damage-dealt'
      || event.kind === 'deals-damage')
      && event.defender !== undefined
      ? { defender: event.defender }
      // The player who lost the life (D999), for Mindcrank's "that player mills that many cards".
      : event.kind === 'life-lost' && actor !== undefined
        ? { defender: actor }
        : undefined;
  const answering = answeringFor(event);
  // And which permanent it was about, for a trigger that has to say "that creature". Only for
  // the three events that have a subject other than the watcher itself — a card watching its
  // own arrival already knows which permanent it means.
  /*
    The attackers a declaration is about (D2206), for "they" / "those creatures": the declaration's
    attackers of the kind the trigger names (`withSubtype`, `withAttacker`), and aimed at this seat
    for "attack you" (`at`). A once-for-each-player event (D2204) lists only that player's.
  */
  const attackers = event.kind === 'attack-declared' && trigger.on.kind === 'attack-declared'
    ? (() => {
      const on = trigger.on;
      return (event.attackerIds ?? []).filter((id, i) => {
        if (on.withSubtype !== undefined && !(event.attackerSubtypes?.[i] ?? []).some((s) => s.toLowerCase() === on.withSubtype!.toLowerCase())) return false;
        if (on.withAttacker !== undefined && !((on.withAttacker.atAPlayer !== true || event.attackerAtPlayer?.[i] === true) && attackerFits(next, id, on.withAttacker))) return false;
        if (on.at !== undefined && !(event.attackerDefenders?.[i] === inst.zoneSeat && (on.at !== 'you' || event.attackerAtPlayer?.[i] === true))) return false;
        return true;
      });
    })()
    : undefined;
  const about: TriggerAbout = {
    // Whoever did the thing, for "that player". Only when it is somebody other than the
    // watcher: a card that means its own controller says `controller` and always could.
    ...(actor === undefined || actor === inst.zoneSeat ? {} : { actor }),
    ...(attacked === undefined ? {} : { attacked }),
    ...(attackers === undefined ? {} : { attackers }),
    // How much damage the event was, for "that many" (D903).
    ...((event.kind === 'combat-damage' || event.kind === 'deals-damage' || event.kind === 'damaged'
      // And a player dealt damage (D1115), for Niv-Mizzet's "you draw that many cards".
      || event.kind === 'player-damaged'
      // And the life lost (D999), for Exquisite Blood's "that much"; and gained (D785), for Vito's.
      || event.kind === 'life-lost' || event.kind === 'life-gained')
      && event.amount !== undefined
      ? { eventAmount: event.amount } : {}),
    // And for a declaration, how many attacked of the kind the trigger names (D1261): "draw that many cards".
    ...(event.kind === 'attack-declared' && trigger.on.kind === 'attack-declared'
      ? { eventAmount: trigger.on.withSubtype !== undefined ? attackersOfType(event, trigger.on.withSubtype)
        // And of the kind `withAttacker` names (D1700): Amazing Alliance's "that much" is its legendary attackers.
        : trigger.on.withAttacker !== undefined ? attackersFitting(next, event, trigger.on.withAttacker)
          : event.attackers ?? 0 } : {}),
    // And a batch of discards, how many cards (D1271): Marauding Mako's "that many +1/+1 counters".
    ...(event.kind === 'discards' && event.batch === true && trigger.on.kind === 'discards' && trigger.on.batch === true
      && event.amount !== undefined
      // Of the kind it names, for a typed batch (D1924).
      ? { eventAmount: trigger.on.cardTypes !== undefined || trigger.on.notTypes !== undefined ? discardBatchFitting(event, trigger.on) : event.amount } : {}),
    // And how many counters were put (D1300): Nest of Scarabs' "that many", Terrasymbiosis's.
    ...(event.kind === 'counters-put' && event.amount !== undefined
      ? { eventAmount: event.amount } : {}),
    // And for an attack, how many opponents the declaration attacked, for melee (D912).
    ...(event.kind === 'attacks' && event.opponentsAttacked !== undefined
      ? { eventAmount: event.opponentsAttacked } : {}),
    // And a batch, how many of it the trigger names (D1110): Woodland Champion's "that many".
    ...((trigger.on.kind === 'creatures-died' || trigger.on.kind === 'permanents-entered' || trigger.on.kind === 'permanents-left')
      && (event.kind === 'creatures-died' || event.kind === 'permanents-entered' || event.kind === 'permanents-left')
      ? { eventAmount: batchCount(trigger.on, event, holder, inst.zoneSeat) } : {}),
    ...(answering === undefined ? {} : { answering }),
    ...(subject === undefined
      || !(event.kind === 'etb' || event.kind === 'dies' || event.kind === 'attacks'
        || event.kind === 'blocks' || event.kind === 'becomes-blocked'
        || event.kind === 'blocked-creature' || event.kind === 'blocking-creature'
        || event.kind === 'attacks-unblocked' || event.kind === 'to-graveyard'
        // And the creature that dealt the damage, for "put a +1/+1 counter on **that creature**".
        // Added with `who: 'any'` (D439): while the event was its own permanent's business the
        // subject was always the watcher, so a card had no "that creature" to mean.
        || event.kind === 'combat-damage'
        // And the permanent that dealt damage, on a board watcher (D1456): Mikaeus's "destroy it".
        || (event.kind === 'deals-damage' && trigger.on.kind === 'deals-damage' && trigger.on.who === 'any')
        // And the card discarded, for Necropotence's "exile that card" (D719).
        || event.kind === 'discards'
        // And the permanent sacrificed (D1243), for Tergrid's "put that card … onto the battlefield".
        || event.kind === 'sacrifices'
        // And the permanent a board watcher saw targeted (D1021), for "that creature gets +3/+3".
        || (event.kind === 'targeted' && trigger.on.kind === 'targeted'
          && (trigger.on.who === 'any' || trigger.on.who === 'another'))
        // And the permanent that untapped or tapped (D884), for "that permanent's controller".
        || event.kind === 'becomes-untapped' || event.kind === 'becomes-tapped'
        // And the creature dealt damage, on a watcher of any creature's (D2076): Death Pits of Rath's
        // "Whenever a creature is dealt damage, destroy it". Its own permanent's event kept the
        // watcher as the subject, which it is.
        || event.kind === 'damaged')
      ? {}
      : { subject }),
    // The attacker a block was against, for "that creature". Its own field rather than the
    // subject, because the subject of a block is the creature that blocked — which is almost
    // always the watcher itself, and never the one the card is talking about.
    ...((event.kind === 'blocks' || event.kind === 'becomes-blocked'
      // And the creature a permanent dealt damage to (D980).
      || (event.kind === 'deals-damage' && event.creature === true))
      && event.blocked !== undefined
      ? { blocked: event.blocked }
      : {}),
    // The Vehicle crewed (D1983), which "that Vehicle" names and "it" is read as.
    ...(event.kind === 'crews' ? { subject: event.vehicle } : {}),
    // What it had on it before the event, for a trigger that counts counters that are gone by
    // the time it resolves. See `StackObject.subjectCounters`.
    // And on a leave (D2094): The Ozolith's "put those counters on ~" after "leaves the battlefield".
    ...((event.kind === 'dies' || event.kind === 'leaves') && event.subjectCounters !== undefined
      ? { subjectCounters: event.subjectCounters }
      : {}),
    /*
      And its size as the event happened (D1020): the four events that measure their creature
      carry it, and a reader measures live while that creature is still there, falling back to
      this once it has gone (CR 608.2h). See `StackObject.subjectStats`.
    */
    ...('subjectPower' in event && event.subjectPower !== undefined
      && 'subjectToughness' in event && event.subjectToughness !== undefined
      ? { subjectStats: { power: event.subjectPower, toughness: event.subjectToughness } }
      : {}),
  };
  /*
    A modal trigger (D757): the mode is chosen as it goes on the stack, before targets (CR 700.2b).
    Only modes that could be aimed are offered; with none the ability is not put on the stack, as
    a trigger with no legal target is not (CR 603.3c), and with one it is chosen for its controller.
  */
  if (trigger.modal !== undefined) {
    const seat = inst.zoneSeat;
    const legal = trigger.modal.modes.flatMap((mode, i) => {
      const wants = mode.targets ?? [];
      return wants.length === 0 || hasAnyLegalTargets(next, wants, seat, holder) ? [i] : [];
    });
    /*
      Several modes (D1519): every set the header allows whose modes can each be aimed, in the
      order `modeCombinations` gives a modal spell's, and the empty set where "up to" allows none.
      A set too small for the header is never offered, so "choose two" with one aimable mode is not
      put on the stack.
    */
    if ((trigger.modal.max ?? 1) > 1) {
      const sets: (readonly number[])[] = modeCombinations({ modal: trigger.modal } as CardScript)
        .filter((set) => set.every((i) => legal.includes(i)));
      if (trigger.modal.min === 0) sets.push([]);
      if (sets.length === 0) return next;
      next = pushAbility(next, holder, seat, abilityIndex, [], 'triggered', trigger.description, about, grantedBy);
      const setId = next.stackOrder[next.stackOrder.length - 1]!;
      if (sets.length === 1) return aimModalTrigger(next, setId, sets[0]!, trigger);
      return {
        ...next,
        priority: null,
        passed: [],
        pendingDecision: {
          seat, stackId: setId,
          prompt: `${next.cardDefs[inst.defKey]?.name ?? 'This ability'}: ${trigger.description}`,
          candidates: [], min: 0, max: 0,
          options: sets.map((set) => (set.length === 0 ? 'Choose no mode' : set.map((i) => trigger.modal!.modes[i]!.description).join(' + '))),
          modeSets: sets,
          resume: { plan: [], at: 0, answers: [] },
        },
      };
    }
    if (legal.length === 0) return next;
    next = pushAbility(next, holder, seat, abilityIndex, [], 'triggered', trigger.description, about, grantedBy);
    const stackId = next.stackOrder[next.stackOrder.length - 1]!;
    if (legal.length === 1) return aimModalTrigger(next, stackId, legal[0]!, trigger);
    return {
      ...next,
      priority: null,
      passed: [],
      pendingDecision: {
        seat, stackId,
        prompt: `${next.cardDefs[inst.defKey]?.name ?? 'This ability'}: choose one`,
        candidates: [], min: 0, max: 0,
        options: legal.map((i) => trigger.modal!.modes[i]!.description),
        modeChoice: legal,
        resume: { plan: [], at: 0, answers: [] },
      },
    };
  }
  if (specs.length === 0) {
    return pushAbility(
      next, holder, inst.zoneSeat, abilityIndex, [], 'triggered', trigger.description, about,
      grantedBy,
    );
  }
  // A trigger that needs targets and has none legal is never put on the stack (CR 603.3c). A bound
  // on X is read with the X its permanent was cast with (D1577), as at resolution.
  const aimed = boundToX(specs, next.instances[holder]?.castX ?? 0);
  if (!hasAnyLegalTargets(next, aimed, inst.zoneSeat, holder)) return next;
  const auto = obviousTargets(next, aimed, inst.zoneSeat, holder);
  next = pushAbility(
    next, holder, inst.zoneSeat, abilityIndex, auto ?? [], 'triggered', trigger.description, about,
    grantedBy,
  );
  if (auto !== null) {
    // An ability the engine aimed for its controller has its targets now, so anything it took
    // aim at that wards gets to say so. See `raiseTargeted`.
    return raiseTargeted(next, next.stackOrder[next.stackOrder.length - 1]!);
  }
  // Otherwise the controller chooses, and nothing happens until they do.
  const stackId = next.stackOrder[next.stackOrder.length - 1]!;
  return {
    ...next,
    // As with `pendingDecision` above: nothing happens until it is answered, so nobody holds
    // priority. Leaving a seat named here is what let the *other* player's table offer a pass
    // the engine then refused.
    priority: null,
    passed: [],
    pendingChoice: withTargetQuestion(next, {
      seat: inst.zoneSeat,
      stackId,
      description: trigger.description,
      remaining: specs.reduce((n, spec) => n + Math.max(1, spec.count ?? 1), 0),
    }),
  };
}

/**
 * A trigger's request for targets (D1099), put in front of any already waiting rather than over
 * it: two triggers put on the stack together each get their question.
 */
export function withTargetQuestion(
  state: GameState,
  ask: { readonly seat: SeatIndex; readonly stackId: string; readonly description: string; readonly remaining: number },
): GameState['pendingChoice'] {
  const waiting = state.pendingChoice;
  if (waiting === null) return ask;
  const { queued, ...first } = waiting;
  return { ...ask, queued: [first, ...(queued ?? [])] };
}

/** The next waiting question once one is answered (D1099), skipping any whose ability has gone. */
export function nextTargetQuestion(state: GameState, answered: NonNullable<GameState['pendingChoice']>): GameState['pendingChoice'] {
  const rest = [...(answered.queued ?? [])];
  while (rest.length > 0) {
    const next = rest.shift()!;
    if (state.stackObjects[next.stackId] !== undefined) return rest.length === 0 ? next : { ...next, queued: rest };
  }
  return null;
}

/**
 * How many of a batch event's permanents a batch trigger names (D1000, D1108, D1110): the deaths or
 * arrivals that fit its filters, as seen by the watcher `holder`, controlled by `seat`. Zero is no
 * trigger; the number is what "that many" counts.
 */
function batchCount(
  want: Extract<TriggerEvent, { readonly kind: 'creatures-died' | 'permanents-entered' | 'permanents-left' }>,
  event: TriggerEvent, holder: string, seat: SeatIndex,
): number {
  const of = want.of ?? 'any';
  const whose = (d: { readonly seat: SeatIndex }) => of === 'any' || (of === 'you' ? d.seat === seat : d.seat !== seat);
  if (want.kind === 'permanents-left') {
    const left = event.kind === 'permanents-left' ? event.left ?? [] : [];
    return left.filter((d) => (want.other !== true || d.id !== holder)
      && (want.nontoken !== true || !d.token)
      && (want.what === undefined || d.types.includes(want.what))
      && (want.withoutDying !== true || !d.died)
      && whose(d)).length;
  }
  if (want.kind === 'creatures-died') {
    const died = event.kind === 'creatures-died' ? event.died ?? [] : [];
    return died.filter((d) => (want.other !== true || d.id !== holder)
      && (want.nontoken !== true || !d.token)
      && (want.what === undefined || d.types.includes(want.what))
      && whose(d)).length;
  }
  const entered = event.kind === 'permanents-entered' ? event.entered ?? [] : [];
  return entered.filter((d) => (want.other !== true || d.id !== holder)
    && (want.nontoken !== true || !d.token)
    && (want.tokens !== true || d.token)
    && (want.what === 'permanent' || d.types.includes(want.what))
    && (want.alsoType === undefined || d.types.includes(want.alsoType))
    && (want.subtype === undefined || d.subtypes.includes(want.subtype.toLowerCase()))
    && (want.powerAtMost === undefined || d.power <= want.powerAtMost)
    && (want.manaValueAtMost === undefined || d.manaValue <= want.manaValueAtMost)
    && whose(d)).length;
}

/**
 * "When that creature dies this turn, …" (D1222): the death watches on `id`, put on the stack as it
 * dies. Only the object the watch was made about (CR 400.7): the snapshot `relocate` took as it left
 * still carries that object's `objectSeq`. The player who controlled it goes down as the actor, for
 * "its controller" — the snapshot's seat, which for a token is where it went (its owner's).
 */
function fireDeathWatches(state: GameState, id: string, exiled = false): GameState {
  const was = state.vanished[id] ?? state.instances[id];
  /*
    A lasting watch (D1420) fires on any turn, and one that says "or is exiled" on an exile from the
    battlefield too. An exile fires only those.
  */
  const due = state.delayed.filter((entry) => entry.onDeath === true && entry.subject === id
    && (entry.lasting === true || entry.createdTurn === state.turn)
    && (!exiled || entry.orExiled === true)
    && (entry.subjectSeq === undefined || (was?.objectSeq ?? 0) === entry.subjectSeq));
  if (due.length === 0) return state;
  let next: GameState = { ...state, delayed: state.delayed.filter((entry) => !due.includes(entry)) };
  for (const entry of due) {
    next = pushAbility(
      next, entry.source, entry.controller, entry.abilityIndex, [], 'triggered', entry.description,
      { subject: id, ...(was === undefined ? {} : { actor: was.zoneSeat }) },
    );
    // An engine-known ability (D1420, earthbend's return), as `fireDelayed` marks one.
    if (entry.builtin !== undefined) {
      const top = next.stackOrder[next.stackOrder.length - 1]!;
      next = { ...next, stackObjects: { ...next.stackObjects, [top]: { ...next.stackObjects[top]!, builtin: entry.builtin } } };
    }
  }
  return next;
}

/**
 * "When you cast your next instant or sorcery spell this turn, …" (D1530): each next-cast watch of
 * the caster's, made this turn, that the spell fits, fired once about it and gone. A copy is not
 * cast (CR 707.10), and its event says so with `how`.
 */
function fireNextCastWatches(state: GameState, event: Extract<TriggerEvent, { kind: 'spell-cast' }>, caster: SeatIndex): GameState {
  if ((event as { how?: string }).how !== undefined || event.object === undefined) return state;
  const types = event.types ?? [];
  const due = state.delayed.filter((entry) => {
    const watch = entry.onNextCast;
    if (watch === undefined || entry.controller !== caster || entry.createdTurn !== state.turn) return false;
    if (watch.instantOrSorcery === true && !types.includes('instant') && !types.includes('sorcery')) return false;
    if (watch.creature === true && !types.includes('creature')) return false;
    return watch.maxManaValue === undefined || (event.manaValue ?? 0) <= watch.maxManaValue;
  });
  if (due.length === 0) return state;
  // A watch for every such cast this turn (D1895) stays; a next-cast watch is spent.
  let next: GameState = { ...state, delayed: state.delayed.filter((entry) => !due.includes(entry) || entry.onNextCast?.every === true) };
  for (const entry of due) {
    next = pushAbility(next, entry.source, entry.controller, entry.abilityIndex, [], 'triggered', entry.description, { answering: event.object });
    if (entry.builtin !== undefined) {
      const top = next.stackOrder[next.stackOrder.length - 1]!;
      next = { ...next, stackObjects: { ...next.stackObjects, [top]: { ...next.stackObjects[top]!, builtin: entry.builtin } } };
    }
  }
  return next;
}

/**
 * What Torpor Orb and Hushbringer silence (D1227): the kinds whose entry fires no ability, and whether
 * a creature's death fires none, over every live permanent that says so. `null` when nothing does,
 * which is nearly always, so `raise` pays one board walk and no characteristics for it.
 */
// How many abilities a merged card has (D1987), for `characteristics`, which cannot read scripts.
setAbilityCounts((state, defKey) => {
  const script = scriptForCard(state.cardDefs[defKey]);
  return { triggers: script?.triggers?.length ?? 0, abilities: script?.abilities?.length ?? 0 };
});

/** Mutate's question (D1987, CR 702.140c): which card is on top of the merged permanent. */
export const MUTATE_OVER = 'Over';
export const MUTATE_UNDER = 'Under';

/**
 * Merges a resolving mutating creature spell with the creature it targeted (D1987, CR 721.2): the
 * card leaves the stack and becomes part of that permanent, over or under it. The permanent is the
 * same object it was — not a new one, so nothing enters and nothing is summoning sick that was not
 * — and shows its topmost card with every card's abilities (`CardInstance.merged`). The merging
 * card's statics are installed with the permanent as their source, and it has mutated once more.
 */
function mutateOnto(state: GameState, cardId: string, hostId: string, over: boolean): GameState {
  const card = state.instances[cardId];
  const host = state.instances[hostId];
  if (card === undefined || host === undefined) return state;
  const fromKey = zoneKey(card.zoneSeat, card.zone);
  const instances = { ...state.instances };
  delete instances[cardId];
  const merged = [...(host.merged ?? []), { ...card }];
  const top = over ? cardId : host.mergedTop;
  const ownKey = host.mergedOwnKey ?? host.defKey;
  const keys = [...(top === undefined ? [] : [ownKey]), ...merged.filter((part) => part.id !== top).map((part) => part.defKey)];
  instances[hostId] = {
    ...host,
    defKey: over ? card.defKey : host.defKey,
    merged,
    ...(top === undefined ? {} : { mergedTop: top, mergedOwnKey: ownKey }),
    mergedKeys: keys,
    timesMutated: (host.timesMutated ?? 0) + 1,
  };
  let next: GameState = { ...state, instances, zones: { ...state.zones, [fromKey]: listAt(state, fromKey).filter((id) => id !== cardId) } };
  next = applyStatics(next, hostId, host.zoneSeat, scriptForCard(state.cardDefs[card.defKey]));
  return raise(next, { kind: 'mutates' }, host.zoneSeat, hostId);
}

/*
  Grafdigger's Cage and Containment Priest (D1241), asked by `relocate` of every card arriving on the
  battlefield. Printed types, because the card is not on the battlefield yet to have any other.
*/
setArrivalBan((state, inst) => {
  const def = state.cardDefs[inst.defKey];
  if (def === undefined) return undefined;
  const line = parseTypeLine(def.typeLine);
  const creature = hasType(line, 'creature');
  const permanent = ['artifact', 'creature', 'enchantment', 'land', 'planeswalker', 'battle'].some((t) => hasType(line, t));
  // Hallowed Moonlight (D1793): this turn, any creature that was not cast, a token's card included.
  const moonlight = state.uncastCreaturesExiled;
  if (moonlight !== undefined && moonlight.turn === state.turn && creature && inst.zone !== 'stack') {
    return { to: 'exile', by: moonlight.by };
  }
  for (const seat of state.seats) {
    for (const id of listAt(state, zoneKey(seat.index, 'battlefield'))) {
      const script = scriptOf(state, id);
      if (script === undefined) continue;
      const ban = script.enterBan;
      if (ban !== undefined && (inst.zone === 'graveyard' || inst.zone === 'library') && ban.from.includes(inst.zone)) {
        const fits = ban.kind === 'creature' ? creature
          : ban.kind === 'permanent' ? permanent : permanent && !hasType(line, 'land');
        if (fits) return { to: 'stay', by: script.name };
      }
      if (script.exilesUncastCreatures === true && creature && inst.isToken !== true && inst.zone !== 'stack') {
        return { to: 'exile', by: script.name };
      }
    }
  }
  return undefined;
});

function triggerSilence(state: GameState): { readonly entering: ReadonlySet<string>; readonly dying: boolean } | null {
  let entering: Set<string> | null = null;
  let dying = false;
  for (const seat of state.seats) {
    for (const id of listAt(state, zoneKey(seat.index, 'battlefield'))) {
      const inst = state.instances[id];
      if (inst === undefined || isFaceDownPermanent(inst) || allAbilitiesLost(state, inst)) continue;
      const script = scriptForCard(state.cardDefs[inst.defKey]);
      if (script?.entriesDontTrigger !== undefined) {
        entering ??= new Set();
        for (const kind of script.entriesDontTrigger) entering.add(kind);
      }
      if (script?.deathsDontTrigger === true) dying = true;
    }
  }
  return entering === null && !dying ? null : { entering: entering ?? new Set(), dying };
}

/**
 * How many additional times a triggered ability of `watcher` triggers for `event` (D1228): one for
 * each live Panharmonicon-like permanent its controller controls whose event and kinds fit. Only a
 * permanent's ability counts, and a dying creature's own death trigger is one (it was a permanent
 * you controlled as it triggered).
 */
function extraTriggerCount(state: GameState, event: TriggerEvent, watcher: CardInstance, subject?: string): number {
  if (watcher.emblem === true) return 0;
  const on = event.kind === 'etb' || event.kind === 'permanents-entered' ? 'entering'
    : event.kind === 'dies' || event.kind === 'creatures-died' ? 'dying'
      : event.kind === 'attacks' ? 'attacking' : null;
  /*
    By the triggering permanent's creature type (D2271), whatever the event: a permanent on the
    battlefield, controlled by the doubler's controller, of the type, and not the doubler itself
    when it says "another". Read live.
  */
  let byType = 0;
  if (watcher.zone === 'battlefield') {
    const watcherLine = characteristicsOf(state, watcher).typeLine;
    for (const id of listAt(state, zoneKey(watcher.zoneSeat, 'battlefield'))) {
      const inst = state.instances[id];
      if (inst === undefined || isFaceDownPermanent(inst) || allAbilitiesLost(state, inst)) continue;
      for (const doubler of scriptForCard(state.cardDefs[inst.defKey])?.extraTriggers ?? []) {
        if (doubler.on !== 'any' || doubler.watcherSubtypes === undefined) continue;
        if (doubler.otherWatcher === true && watcher.id === inst.id) continue;
        if (doubler.watcherSubtypes.some((sub) => hasSubtype(watcherLine, sub.toLowerCase()))) byType += 1;
      }
    }
  }
  if (on === null) return byType;
  /*
    A permanent's (D2229): not a card elsewhere, such as a spell in a graveyard whose turn-long
    trigger (Rite of Harmony's) is watching. A creature's own death trigger still counts.
  */
  if (watcher.zone !== 'battlefield' && !(on === 'dying' && subject === watcher.id)) return 0;
  const about = event as { subjectTypes?: readonly string[]; subjectIsCreature?: boolean; subjectSeat?: SeatIndex };
  const batch = event.kind === 'permanents-entered' ? event.entered ?? []
    : event.kind === 'creatures-died' ? event.died ?? [] : null;
  let extra = 0;
  for (const id of listAt(state, zoneKey(watcher.zoneSeat, 'battlefield'))) {
    const inst = state.instances[id];
    if (inst === undefined || isFaceDownPermanent(inst) || allAbilitiesLost(state, inst)) continue;
    for (const doubler of scriptForCard(state.cardDefs[inst.defKey])?.extraTriggers ?? []) {
      if (doubler.on !== on) continue;
      const fits = (types: readonly string[], seat: SeatIndex | undefined): boolean =>
        (doubler.kinds === undefined || doubler.kinds.some((kind) => types.includes(kind)))
        && (doubler.yours !== true || seat === inst.zoneSeat);
      const types = about.subjectTypes ?? (about.subjectIsCreature === true || on === 'attacking' ? ['creature'] : []);
      const seat = about.subjectSeat ?? (subject === undefined ? undefined : (state.instances[subject] ?? state.vanished[subject])?.zoneSeat);
      if (batch !== null ? batch.some((one) => fits(one.types, one.seat)) : fits(types, seat)) extra += 1;
    }
  }
  return extra + byType;
}

function raise(
  state: GameState, event: TriggerEvent, actor?: SeatIndex, subject?: string,
): GameState {
  /*
    Torpor Orb and Hushbringer (D1227): an entry or a death of a silenced kind causes no ability to
    trigger (CR 603.2), so the event is not announced at all — not to the permanent itself, not to
    the board, not to a death watch (D1222). A batch of arrivals keeps only the ones not silenced.
  */
  const silence = event.kind === 'etb' || event.kind === 'dies' || event.kind === 'creatures-died'
    || event.kind === 'permanents-entered' ? triggerSilence(state) : null;
  if (silence !== null) {
    const was = subject === undefined ? undefined : state.vanished[subject] ?? state.instances[subject];
    const ch = was === undefined ? undefined : characteristicsOf(state, was);
    if (event.kind === 'etb' && ch !== undefined
      && ((silence.entering.has('creature') && ch.isCreature) || (silence.entering.has('artifact') && hasType(ch.typeLine, 'artifact')))) {
      return state;
    }
    if (silence.dying && ((event.kind === 'dies' && ch?.isCreature === true) || event.kind === 'creatures-died')) return state;
    if (event.kind === 'permanents-entered' && silence.entering.size > 0) {
      const kept = (event.entered ?? []).filter((entry) => !entry.types.some((type) => silence.entering.has(type)));
      if (kept.length === 0) return state;
      event = { ...event, entered: kept };
    }
  }
  let next = event.kind === 'dies' && subject !== undefined ? fireDeathWatches(state, subject)
    : event.kind === 'to-exile' && subject !== undefined && (event as Extract<TriggerEvent, { kind: 'to-exile' }>).cameFrom === 'battlefield'
      ? fireDeathWatches(state, subject, true) : state;
  if (event.kind === 'spell-cast' && actor !== undefined && next.delayed.some((entry) => entry.onNextCast !== undefined)) {
    next = fireNextCastWatches(next, event, actor);
  }
  if (subject !== undefined
    && (event.kind === 'etb' || event.kind === 'dies' || event.kind === 'attacks'
      || event.kind === 'blocks' || event.kind === 'becomes-blocked'
      // The batched pair (D482). Their subject is the creature that became blocked or that
      // blocked, which for the printed lines is the watcher itself — so `c.subject` and `c.source`
      // agree today, and a line that is added for somebody else's creature gets the right one.
      || event.kind === 'blocked-creature' || event.kind === 'blocking-creature'
      || event.kind === 'attacks-unblocked' || event.kind === 'to-graveyard'
      || event.kind === 'to-exile'
      // And the two damage events (D566): the permanent that was dealt it, or that dealt it.
      || event.kind === 'damaged' || event.kind === 'deals-damage'
      // And the card that was cycled (D567), and the permanent that was sacrificed (D570).
      || event.kind === 'cycles' || event.kind === 'sacrifices'
      // And the card that was discarded (D719), and the land that was played (D835).
      || event.kind === 'discards' || event.kind === 'land-played'
      // And the permanent that untapped or tapped (D884): Mesmeric Orb's "that permanent's controller".
      || event.kind === 'becomes-untapped' || event.kind === 'becomes-tapped')) {
    // Which permanent the event was about, so a trigger can say "that creature" rather than only
    // "this creature". The seat and the creature-ness below are *whose* and *what kind*; this is
    // which one. See `EffectContext.subject`.
    event = { ...event, subject };
  }
  /*
    Whose card it was, for the two events whose subject is somewhere the block below cannot read.

    Narrower than that block on purpose: a card in a graveyard has no `vanished` snapshot to read
    and nothing in the pool asks whether it was a creature, so the one fact these events carry is
    the seat — which is what "put into *your* graveyard" needs, and what "a creature **you control**
    deals combat damage to a player" needs (D439). The combat case reads the live instance because
    the creature that connected is still on the battlefield, which is also why it cannot share the
    `vanished`-first block below.
  */
  if (subject !== undefined && (event.kind === 'to-graveyard' || event.kind === 'combat-damage')) {
    const inst = next.instances[subject];
    if (inst !== undefined) event = { ...event, subjectSeat: inst.zoneSeat };
    // And what the card is, as printed, for "a land card is put into your graveyard" (D1116).
    if (inst !== undefined && event.kind === 'to-graveyard') {
      const line = parseTypeLine(next.cardDefs[inst.defKey]?.typeLine);
      event = {
        ...event,
        subjectTypes: line.types.map((t) => t.toLowerCase()),
        subjectSubtypes: line.subtypes.map((t) => t.toLowerCase()),
      };
    }
  }
  // And whose permanent dealt it, for "a creature **you control** deals combat damage to an
  // opponent" (D566) — the live instance, as `combat-damage` reads it and for the same reason.
  if (subject !== undefined && event.kind === 'deals-damage') {
    const inst = next.instances[subject];
    if (inst !== undefined) event = { ...event, subjectSeat: inst.zoneSeat };
  }
  // And who had hit it this turn, for "a creature dealt damage by ~ this turn dies" (D566). Copied
  // onto the event because the board no longer says: the record is keyed by a card that has left.
  if (subject !== undefined && event.kind === 'dies') {
    const hitBy = next.damagedBy?.[subject];
    if (hitBy !== undefined && hitBy.length > 0) event = { ...event, subjectDamagedBy: hitBy };
  }
  /*
    What a sacrificed permanent **was**, for "a creature", "an artifact", "a token", "a Clue" (D570).

    From the snapshot and never the live instance: a sacrificed token has ceased to exist, and a
    card in a graveyard has no types an effect gave it. `vanished` is what it looked like as it left.
  */
  if (subject !== undefined && event.kind === 'sacrifices') {
    const inst = next.vanished[subject] ?? next.instances[subject];
    if (inst !== undefined) {
      const was = characteristicsOf(next, inst);
      event = {
        ...event,
        subjectSeat: inst.zoneSeat,
        subjectIsCreature: was.isCreature,
        subjectIsToken: inst.isToken,
        subjectTypes: was.typeLine.types.map((t) => t.toLowerCase()),
        subjectSubtypes: was.typeLine.subtypes,
      };
    }
  }
  /*
    The creature that dealt combat damage, for the subject filters on "whenever a Ninja you control
    deals combat damage to a player" (D602). Live: it is still on the battlefield as the hit lands.
  */
  if (subject !== undefined && event.kind === 'combat-damage') {
    const inst = next.instances[subject];
    if (inst !== undefined) {
      const live = characteristicsOf(next, inst);
      // What is attached to it (D773), for "an enchanted creature" and "a modified creature".
      const attached = Object.values(next.instances).filter((other) => (
        other.zone === 'battlefield' && other.attachedTo === subject));
      const kindOf = (other: CardInstance, sub: string): boolean => hasSubtype(characteristicsOf(next, other).typeLine, sub);
      const auras = attached.filter((other) => kindOf(other, 'aura'));
      event = {
        ...event,
        subjectTypes: live.typeLine.types.map((t) => t.toLowerCase()),
        subjectSubtypes: live.typeLine.subtypes,
        subjectKeywords: [...live.keywords],
        subjectPower: live.power,
        subjectToughness: live.toughness,
        ...(Object.keys(inst.counters).length === 0 ? {} : { subjectCounters: inst.counters }),
        subjectIsToken: inst.isToken,
        subjectLegendary: live.typeLine.supertypes.some((t) => t.toLowerCase() === 'legendary'),
        subjectEnchanted: auras.length > 0,
        // CR 700.9: a counter on it, an Equipment attached, or an Aura its controller controls.
        subjectModified: Object.values(inst.counters).some((n) => n > 0)
          || attached.some((other) => kindOf(other, 'equipment'))
          || auras.some((other) => other.zoneSeat === inst.zoneSeat),
      };
    }
  }
  // And the source of damage dealt (D1456), for "whenever a Human deals damage to you": its live
  // types and subtypes as it deals the damage.
  if (subject !== undefined && event.kind === 'deals-damage') {
    const inst = next.instances[subject];
    if (inst !== undefined) {
      const live = characteristicsOf(next, inst);
      event = { ...event, subjectTypes: live.typeLine.types.map((t) => t.toLowerCase()), subjectSubtypes: live.typeLine.subtypes };
    }
  }
  // The attacker's live subtypes, for "whenever a Dragon you control attacks" (D635), and its
  // keywords and power for "a creature with flying attacks you" (D996).
  if (subject !== undefined && event.kind === 'attacks') {
    const inst = next.instances[subject];
    if (inst !== undefined) {
      const live = characteristicsOf(next, inst);
      event = {
        ...event, subjectSubtypes: live.typeLine.subtypes,
        subjectKeywords: [...live.keywords], subjectPower: live.power,
        // And its toughness and counters (D1008), for the rest of the characteristic filters.
        subjectToughness: live.toughness,
        ...(Object.keys(inst.counters).length === 0 ? {} : { subjectCounters: inst.counters }),
      };
    }
  }
  if (subject !== undefined && (event.kind === 'etb' || event.kind === 'dies')) {
    // The event carries who controlled the permanent and whether it was a creature, so a watcher
    // can ask. Read from the subject rather than from `actor`, which for an entry is whoever cast
    // the spell and not always its controller.
    /*
      The snapshot first, and the live instance second.

      A permanent that has just left the battlefield is still in `instances` — in a graveyard, with
      its counters already wiped — so reading it live would answer the question with the state
      *after* the event. `vanished` holds what it was, which is what a leave-the-battlefield
      trigger is entitled to (CR 603.6e). See `GameState.vanished`.
    */
    const inst = next.vanished[subject] ?? next.instances[subject];
    if (inst !== undefined) {
      /*
        One characteristics computation for the three facts below, where there were two for two
        (D477). It is the expensive call in this function — every continuous effect in play is
        folded over a permanent's printed card to make it — and `raise` runs on every entry and
        every death of every game the bot simulates, so a third call for `subjectTypes` would have
        been a third of that cost for a field read by one filter.
      */
      const live = characteristicsOf(next, inst);
      event = {
        ...event,
        subjectSeat: inst.zoneSeat,
        subjectIsCreature: live.isCreature,
        // And its owner (D1014), for "put into **your** graveyard": a token has ceased to exist by now,
        // so the seat the event is raised for cannot say whose graveyard it went to.
        ...(event.kind === 'dies' ? { subjectOwner: inst.owner } : {}),
        // And whether it was a land, for the landfall templating. Only on an entry: "whenever a
        // land dies" is not a card, and a field nothing reads is a field that drifts.
        ...(event.kind === 'etb' ? { subjectIsLand: live.isLand, subjectTapped: inst.tapped } : {}),
        // And the subject words an entry can name (D1112): colours, legendary, mana value.
        ...(event.kind === 'etb' ? {
          subjectColours: [...live.colors],
          subjectLegendary: live.typeLine.supertypes.some((t) => t.toLowerCase() === 'legendary'),
          subjectManaValue: next.cardDefs[inst.defKey]?.cmc ?? 0,
          // And basic (D2241), for "a nonbasic land enters".
          subjectBasic: live.typeLine.supertypes.some((t) => t.toLowerCase() === 'basic'),
          // And face down (D2245), for "a face-down creature you control enters".
          subjectFaceDown: inst.faceDown === true,
        } : {}),
        // And a death's (D1113), as it last was.
        ...(event.kind === 'dies' ? {
          subjectColours: [...live.colors],
          subjectLegendary: live.typeLine.supertypes.some((t) => t.toLowerCase() === 'legendary'),
        } : {}),
        /*
          And its live card types, for the artifact and enchantment board-watchers (D477). Read off
          the characteristics' type line, so a permanent whose type was changed by an effect is
          matched on what it *is* rather than on what it was printed as — the same reading the
          target filters have taken since D419.
        */
        ...(event.kind === 'etb' || event.kind === 'dies'
          ? {
            subjectTypes: live.typeLine.types.map((t) => t.toLowerCase()),
            /*
              And its size and its keywords, for the characteristic filters (D478). Off the same
              one computation as everything above, so the four filters cost nothing beyond the
              two numbers and an array this function already had in hand.
            */
            subjectPower: live.power,
            subjectToughness: live.toughness,
            subjectKeywords: [...live.keywords],
            // And its tribes, for the subtype filter (D479) — as printed, since the question
            // lowercases both sides when it compares.
            subjectSubtypes: live.typeLine.subtypes,
            /*
              On a death, as it was on the battlefield (D1440, CR 603.10a), where `relocate` kept
              it: what a static had made it, which the card in its graveyard no longer is.
            */
            ...(event.kind === 'dies' && next.lastKnown?.[subject] !== undefined ? (() => {
              const was = next.lastKnown![subject]!;
              return {
                subjectTypes: was.types, subjectPower: was.power, subjectToughness: was.toughness,
                subjectKeywords: was.keywords, subjectSubtypes: was.subtypes,
                // In combat as it died (D2242).
                subjectAttacking: was.attacking === true, subjectBlocking: was.blocking === true,
              };
            })() : {}),
          }
          : {}),
        // On the entry as well as the death (D484): 101 legal lines print "nontoken" across these
        // prologues, and until this line the entry could not answer the question.
        ...(event.kind === 'dies' || event.kind === 'etb' ? { subjectIsToken: inst.isToken } : {}),
        // What it had on it, for a trigger that has to count its own counters after they are gone.
        ...(Object.keys(inst.counters).length === 0 ? {} : { subjectCounters: inst.counters }),
      };
    }
  }
  /*
    Which permanents could have a trigger for this event.

    `becomes-tapped` and `leaves` are about one object and only that object's own script can care.
    `etb`, `dies` and `attacks` usually are too — but "~ or another creature dies" is one of the
    commonest black cards there is, and "whenever a creature you control attacks" is the same shape
    one step along, so those offer the event to every permanent on the battlefield and
    `triggerMatches` decides from each trigger's own `who` whether it wants it. The subject is
    always included: it may be the watcher, and for a death it is in a graveyard by now rather
    than on the battlefield.

    **`combat-damage` was in the self-only list and that was a defect (D433).** An Equipment is not
    the creature that deals the damage, so "whenever equipped creature deals combat damage to a
    player" was offered to the creature and never to the Equipment printing it: the trigger existed,
    `triggerMatches` had an arm for it, and nothing could ever reach that arm. The compiler reads
    that prologue on 45 corpus cards, so 45 cards would have compiled with `unread: []` — reported
    fully automated — and done nothing at all, which is the exact failure D362's badge cannot warn
    anybody about. A break run is what surfaced it: setting the matcher's arm back to `isSubject`
    failed no test, because no test could get an event to it.

    Widening it is safe for everything already here because the matcher's default does the
    narrowing instead: `who` defaults to `'self'` and that arm requires `isSubject`, so a Thieving
    Magpie still draws only for its own damage. The cost is the same per-event walk `etb` and
    `attacks` already pay.

    **Taking the name out of this set is the whole fix, and it has to be the only one.** The
    condition below names the board-watching events explicitly *and* falls through to
    `everyBattlefield` for anything it does not name, so that list is redundant for every kind in
    it — which means naming `combat-damage` there as well would have made two independent
    statements of the same thing, and no single break could fail a test. It was written that way
    first and the break run is what caught it: re-adding the name here passed, and so did removing
    it from the condition. One lever, so one break can move it.
  */
  // \`targeted\` left this set in D1021, for "whenever a creature you control becomes the target of
  // a spell": it falls through to the whole board below, with its attachments.
  /*
    A tap or a leave the board watches (D1121), with what the board asks about the permanent: as
    it is for a tap, and as it last was for a leave (a token's `vanished` snapshot; a card's own
    instance, now wherever it went, whose seat is its owner's — the same reading a death takes).
    Asked only while something watches, since one characteristics computation per land tapped for
    mana is what `selfOnly` below exists to avoid.
  */
  const watchedByBoard = subject !== undefined
    && (event.kind === 'becomes-tapped' || event.kind === 'becomes-untapped' || event.kind === 'leaves' || event.kind === 'turned-face-up' || event.kind === 'damaged')
    && (boardWatched(next, event.kind)
      /*
        And the leaving permanent's own board trigger (D2007): "Whenever ~ or another creature is
        returned to your hand" watches the board, but ~ is no longer on it as its own leave is
        raised, so `boardWatched` cannot find it there.
      */
      || (event.kind === 'leaves' && (scriptForCard(next.cardDefs[(next.instances[subject] ?? next.vanished[subject])?.defKey ?? ''])?.triggers ?? [])
        .some((t) => t.on.kind === 'leaves' && t.on.who === 'any')));
  if (watchedByBoard && (event.kind === 'becomes-tapped' || event.kind === 'becomes-untapped' || event.kind === 'leaves' || event.kind === 'turned-face-up' || event.kind === 'damaged')) {
    const inst = next.vanished[subject as string] ?? next.instances[subject as string];
    if (inst !== undefined) {
      const ch = characteristicsOf(next, inst);
      event = {
        ...event,
        subjectSeat: inst.zoneSeat,
        subjectTypes: ch.typeLine.types.map((t) => t.toLowerCase()),
        subjectSubtypes: ch.typeLine.subtypes,
        subjectIsToken: inst.isToken === true,
        ...(Object.keys(inst.counters).length === 0 ? {} : { subjectCounters: inst.counters }),
        // For "a nonbasic land" (D1915).
        subjectSupertypes: ch.typeLine.supertypes,
      };
    }
  }
  const selfOnly = new Set([
    'becomes-tapped', 'becomes-untapped', 'leaves', 'turned-face-up', 'phases-in', 'phases-out', 'transformed', 'state', 'unattached',
    // A Room's own door (D1298).
    'door-unlocked',
    'chapter',
    // "Whenever ~ is dealt damage" (D566). Every printed line the compiler reads is about the
    // permanent itself, and this event is raised for every landing of damage in every combat the
    // bot simulates — so it is offered to one permanent rather than walked across the board.
    'damaged',
  ]);
  const everyBattlefield = apnapSeats(next).flatMap((seat) => {
    const mine = [
      ...listAt(next, zoneKey(seat, 'battlefield')),
      // And each emblem, which watches from the command zone (D734).
      ...listAt(next, zoneKey(seat, 'command')).filter((id) => next.instances[id]?.emblem === true),
    ].filter((id) => id !== subject);
    // The subject goes with its own controller rather than ahead of everybody: it may be the only
    // watcher, and after a death it is in a graveyard rather than on a battlefield, so it would
    // otherwise be missed. Put first within that seat, which is where it was.
    // With the `vanished` fallback: a token that has ceased to exist is still the subject of its
    // own death, and without this it is not in anybody's watcher list to be asked.
    const subjectSeat = subject === undefined
      ? undefined
      : (next.instances[subject] ?? next.vanished[subject])?.zoneSeat;
    return subjectSeat === seat ? [subject as string, ...mine] : mine;
  });
  /*
    An Aura that was on the dying creature has to be asked even though it is no longer in play.

    `relocate` detaches it and then CR 704.5m puts it into its owner's graveyard, both before the
    death is announced — so a "when enchanted creature dies" Aura is not on anybody's battlefield by
    the time this list is built, and the trigger it exists for would never be offered the event.
    An Equipment stays (CR 301.5c) and is found in `everyBattlefield` the ordinary way; the Aura is
    spliced in from the event's own `attachments`, which is the only place the relationship still
    exists.

    Added with a `Set` rather than appended blindly, because an Equipment on the dying creature is
    in both lists and a trigger offered the same event twice would fire twice.
  */
  const attachedWatchers = event.kind === 'dies' || event.kind === 'damaged' || event.kind === 'becomes-tapped'
    || event.kind === 'targeted'
    ? (event as { attachments?: readonly string[] }).attachments ?? []
    : [];
  // And what died alongside the subject (D1113): a Blood Artist in the same wipe still watches.
  const diedAlongside = event.kind === 'dies' ? event.alongside ?? [] : [];
  // And the cards in exile haunting the creature that died (D1979, CR 702.55c).
  const haunters = event.kind === 'dies' && subject !== undefined
    ? next.seats.flatMap((seat) => listAt(next, zoneKey(seat.index, 'exile')).filter((id) => next.instances[id]?.haunting === subject))
    : [];
  // And a suspended card whose time counter came off (D1989): it watches its own, from exile.
  const ticked = event.kind === 'time-removed' && subject !== undefined ? [subject] : [];
  const everyBattlefieldAndAttached = attachedWatchers.length === 0 && diedAlongside.length === 0 && haunters.length === 0 && ticked.length === 0
    ? everyBattlefield
    : [...new Set([...everyBattlefield, ...attachedWatchers, ...diedAlongside, ...haunters, ...ticked])];
  /*
    The seats with a live "permanents entering don't cause abilities of permanents your opponents
    control to trigger" (D1228), for an entry; `null` for any other event or when nobody has one.
  */
  const normSeats = event.kind === 'etb' || event.kind === 'permanents-entered' ? (() => {
    const seats: SeatIndex[] = [];
    for (const seat of next.seats) {
      for (const pid of listAt(next, zoneKey(seat.index, 'battlefield'))) {
        const p = next.instances[pid];
        if (p === undefined || isFaceDownPermanent(p) || allAbilitiesLost(next, p)) continue;
        if (scriptForCard(next.cardDefs[p.defKey])?.opponentsEntriesDontTrigger === true) seats.push(seat.index);
      }
    }
    return seats.length === 0 ? null : seats;
  })() : null;
  const watchers = event.kind === 'etb' || event.kind === 'dies' || event.kind === 'attacks'
    || event.kind === 'blocks' || event.kind === 'becomes-blocked'
    || event.kind === 'blocked-creature' || event.kind === 'blocking-creature'
    || event.kind === 'attacks-unblocked'
    ? everyBattlefieldAndAttached
    : selfOnly.has(event.kind) && !watchedByBoard
      // And, for the two that have them (D994), what was attached to it.
      ? subject === undefined ? [] : [...new Set([subject, ...attachedWatchers])]
      /*
        A cast is watched from the battlefield **and** by the spell being cast (CR 603.2d).

        The second half is cascade, storm and their family: "when you cast this spell" is an ability
        of a card that is on the stack, not of a permanent, and until this line there was no way for
        a watcher to be anywhere but in play. The subject is the card that was cast, and the loop
        below only offers it to triggers that say `self` — so the Guttersnipes and the prowess
        creatures already in the pool cannot start firing off their own castings.
      */
      : event.kind === 'spell-cast' && subject !== undefined
        ? [subject, ...everyBattlefield.filter((id) => id !== subject)]
        // The batch's own dead are watchers too (D1000): Morbid Opportunist dying in the wipe.
        : event.kind === 'creatures-died'
          ? [...new Set([...everyBattlefield, ...(event.died ?? []).map((d) => d.id)])]
          : everyBattlefield;
  /*
    The turn-long triggers resolutions made this turn (D2035): each watched from wherever its card
    is, and only through the trigger its key names.
  */
  const turnWatches = (next.turnWatches ?? []).filter((watch) => watch.turn === next.turn);
  /*
    Counted rather than a set (D2228): one card that makes the same turn-long trigger twice — Rite of
    Harmony cast, then cast again with flashback — has made two triggers, and each fires.
  */
  const turnKeys = new Map<string, number>();
  for (const watch of turnWatches) turnKeys.set(`${watch.source}|${watch.key}`, (turnKeys.get(`${watch.source}|${watch.key}`) ?? 0) + 1);
  const turnSources = new Set(turnWatches.map((watch) => watch.source));
  const allWatchers = turnSources.size === 0 ? watchers : [...new Set([...watchers, ...turnSources])];
  for (const id of allWatchers) {
    /*
      A token that has ceased to exist is still the subject of its own death: its last state is in
      `vanished` for exactly this read (CR 603.6d). Only for the subject — a vanished token is not
      on anybody's battlefield and so is not watching anything else.
    */
    const inst = next.instances[id] ?? (id === subject || diedAlongside.includes(id) ? next.vanished[id] : undefined);
    if (inst === undefined) continue;
    // Elesh Norn's second line (D1228): an entry fires nothing for its controller's opponents.
    if (normSeats !== null && normSeats.some((seat) => seat !== inst.zoneSeat)) continue;
    // A `dies` trigger fires from the graveyard, but only for the creature that died: any other
    // watcher has to still be on the battlefield to be watching.
    // A `dies` or `leaves` trigger fires from wherever the permanent went, but only for the
    // permanent it happened to: any other watcher has to still be on the battlefield.
    // `to-graveyard` is the third of those and the one where it is the whole card: Rancor's
    // trigger is *about* the graveyard it is now in, so a watcher that has to be on the
    // battlefield could never fire it. Still only for the subject — a card sitting in a graveyard
    // watches nothing else that arrives there.
    /*
      And the fifth: an Aura that was on the dying creature, from the graveyard CR 704.5m has
      already put it in.

      `id === subject` was the whole condition and it is not enough for a death. "When enchanted
      creature dies" is an ability of a card that is **never on the battlefield when the death is
      announced**: the creature's `relocate` detaches the Aura, the state-based action buries it,
      and both happen before `settle` raises anything. So it would be filtered out here even after
      being spliced into the watcher list above, which is exactly what happened — the splice alone
      made no difference and this line is the other half of the same fix.

      An Equipment is on the battlefield throughout (CR 301.5c) and never needed either half; it is
      included because the condition is about where the watcher *is*, and asking which card type
      wrote the trigger would be a worse rule than asking whether the event was about its host.
    */
    // A creature that died in the batch it watches still sees the others go (D1000, CR 603.10a).
    const diedInBatch = (event.kind === 'creatures-died' && (event.died ?? []).some((d) => d.id === id))
      // And one that died alongside this death (D1113): it looks back too.
      || diedAlongside.includes(id);
    const fromGraveyard = diedInBatch || (event.kind === 'dies' || event.kind === 'leaves'
      || event.kind === 'to-graveyard'
      // The Aura a lethal hit detached (D994): it was attached when the damage was dealt.
      || (event.kind === 'damaged' && id !== subject)
      // A sacrificed permanent sees its own sacrifice, like its own death (D570, CR 603.10a).
      || event.kind === 'sacrifices'
      // And a permanent its own phasing out, from the phased-out zone (D1029, CR 603.10a).
      || event.kind === 'phases-out'
      // And an attachment that came off as it left, which CR 603.10a names: it looks back (D1802).
      || event.kind === 'unattached')
      && (id === subject || attachedWatchers.includes(id));
    /*
      And the sixth: a permanent that was dealt damage and is gone by now (D566).

      The damage happened while it was on the battlefield and the ability triggered then; state-based
      actions only buried it afterwards, in the same `settle` that is now announcing the damage
      (CR 603.2, 704.3). So a creature that takes lethal damage still gets its own "whenever ~ is
      dealt damage" — a Ripjaw Raptor draws for the hit that kills it. Only for the subject, like
      every other exception here.

      And since D981 for the permanent that **dealt** it, under `deals-damage` and `combat-damage`
      alike: a trampler that dies to its blocker in the same step it tramples over still gets
      "whenever ~ deals combat damage to a player", and a 2/2 that trades with a blocker still gets
      "whenever ~ deals combat damage to a creature". The two sentences change together, as the
      gap they shared was kept together.
    */
    const lastKnown = (event.kind === 'damaged' || event.kind === 'deals-damage' || event.kind === 'combat-damage')
      && id === subject;
    /*
      And the seventh: a card watching its own cycling, from the graveyard the cost put it in (D567).

      Unlike the others it was never on the battlefield at all — it went from a hand to a graveyard
      — so this is the stack's arrangement rather than the graveyard's: the card is offered the
      event as its own subject, and `fireTrigger` lets it answer with its `self` cycle trigger and
      nothing else. Wherever the card is by now: madness may have sent the discard to exile.
    */
    const ownCycle = event.kind === 'cycles' && id === subject && inst.zone !== 'battlefield';
    // And its own discard (D1811), the same way: "When … causes you to discard ~".
    const ownDiscard = event.kind === 'discards' && event.batch !== true && id === subject && inst.zone !== 'battlefield';
    /*
      And the fourth zone a trigger fires from: the stack, for a spell watching its own cast.

      `zone` is checked rather than assumed, because a cast trigger is raised while the card is on
      the stack and nothing else about this loop knows that. See the `self` field on the
      `spell-cast` trigger and the watcher list above.
    */
    const fromStack = event.kind === 'spell-cast' && id === subject && inst.zone === 'stack';
    const fromEmblem = inst.zone === 'command' && inst.emblem === true;
    // A haunting card, from exile (D1979): only its "the creature it haunts dies" trigger.
    const fromHaunt = haunters.includes(id) && inst.zone === 'exile';
    // A suspended card, from exile (D1989): only its own "time counter is removed" trigger.
    const fromSuspend = ticked.includes(id) && inst.zone === 'exile';
    // A card a turn-long trigger is on (D2035), from wherever it is: only that trigger.
    const fromTurnWatch = turnSources.has(id) && inst.zone !== 'battlefield';
    if (!fromGraveyard && !fromStack && !lastKnown && !ownCycle && !ownDiscard && !fromEmblem && !fromHaunt && !fromSuspend && !fromTurnWatch && inst.zone !== 'battlefield') continue;
    // From the instance resolved above rather than by id, so a vanished token's own script is
    // still found: `scriptOf` reads `instances`, and a token that ceased to exist is not in it.
    /*
      A face-down permanent has no abilities, so it watches nothing (CR 707.2) — and neither does
      one whose abilities have been taken away (CR 613.1f, layer 6).

      The second clause is newer than the rest and was a real gap: a Frogged Blood Artist went on
      draining when something died, because this loop asked only about the face. It is `undefined`
      rather than a `continue`, so the permanent is still asked about the abilities something else
      is *granting* it below — which is the layer-6 ordering, where a grant made after the Frog
      survives it.
    */
    /*
      And a card put into a graveyard from anywhere but the battlefield (D1771), under a Yixlid
      Jailer: "When ~ is put into your graveyard from your library" (Narcomoeba) is read off the
      card where it now is, a graveyard, and it has no abilities there. A death looks back at the
      battlefield (CR 603.10a) and keeps its trigger.
    */
    const jailed = event.kind === 'to-graveyard' && event.cameFrom !== 'battlefield' && id === subject
      && graveyardSilenced(next, inst);
    const script = isFaceDownPermanent(inst) || allAbilitiesLost(next, inst) || jailed
      ? undefined
      : scriptForCard(next.cardDefs[inst.defKey]);
    /*
      Its printed triggers, and then the ones somebody else is handing it.

      Two loops rather than one list, because the two are found in different places: a printed
      trigger comes off the card's own script, and a granted one off the continuous effects
      currently reaching this permanent (CR 113.6). They are collected in that order on purpose —
      a permanent's own abilities exist before anything grants it another, and the order several
      triggers of one permanent go on the stack in is the controller's to choose anyway (CR 603.3b).
    */
    for (const [i, trigger] of (script?.triggers ?? []).entries()) {
      // A turn-long trigger only while its watch is live (D2035), and from elsewhere only that one.
      if (trigger.thisTurnKey !== undefined ? !turnKeys.has(`${id}|${trigger.thisTurnKey}`) : fromTurnWatch && !fromGraveyard && !lastKnown) continue;
      // A card that was cycled answers for its own cycling and for nothing else printed on it
      // (D567): a Drannith Healer in a graveyard does not gain life for the next card cycled.
      if (ownCycle && !(trigger.on.kind === 'cycles' && trigger.on.self === true)) continue;
      if (ownDiscard && !(trigger.on.kind === 'discards' && trigger.on.self === true)) continue;
      // Haunt (D1979): from exile, only "the creature it haunts dies"; and that one only from there.
      const hauntTrigger = trigger.on.kind === 'dies' && trigger.on.who === 'haunted';
      if (fromHaunt !== hauntTrigger) continue;
      // And suspend's (D1989): from exile, only "a time counter is removed"; and that one only from there.
      if (fromSuspend !== (trigger.on.kind === 'time-removed')) continue;
      // A graveyard ability does nothing anywhere else (D632); the loop below offers it.
      if (trigger.inGraveyard === true) continue;
      const before = next.stackOrder.length;
      next = fireTrigger(next, trigger, id, inst, i, event, actor, subject, fromStack);
      // And once more for each further watch of the same trigger (D2228).
      if (trigger.thisTurnKey !== undefined) {
        for (let more = (turnKeys.get(`${id}|${trigger.thisTurnKey}`) ?? 1) - 1; more > 0; more -= 1) {
          next = fireTrigger(next, trigger, id, inst, i, event, actor, subject, fromStack);
        }
      }
      /*
        And again for each Panharmonicon (D1228), if it triggered at all. Not a modal one, whose
        mode question would be asked over the first copy's.
      */
      if (next.stackOrder.length > before && trigger.modal === undefined) {
        for (let extra = extraTriggerCount(next, event, inst, subject); extra > 0; extra -= 1) {
          next = fireTrigger(next, trigger, id, inst, i, event, actor, subject, fromStack);
        }
        // "Whenever a +1/+1 counter is put on ~" (D2089): once more for each counter after the first.
        if (trigger.on.kind === 'counters-put' && trigger.on.perCounter === true && event.kind === 'counters-put') {
          for (let more = (event.amount ?? 1) - 1; more > 0; more -= 1) {
            next = fireTrigger(next, trigger, id, inst, i, event, actor, subject, fromStack);
          }
        }
      }
    }
    // And nothing grants an ability to a card in a graveyard.
    if (ownCycle || ownDiscard || (fromTurnWatch && !fromGraveyard && !lastKnown)) continue;
    /*
      And the granted ones. `grantedTriggersOn` answers "which, in what order, and with layer 6
      applied"; the definition itself is looked up by card name, which is what makes the effect
      carrying this serialisable. A reference to a card this build does not script is skipped
      rather than thrown on, because a decklist can name a card the engine only half knows.
    */
    /*
      For the permanent that just left, the grants it had **as it left** (D1440, CR 603.10a): a
      static on itself, or on a grantor that left with it, no longer reaches it where it went.
    */
    const known = (event.kind === 'dies' || event.kind === 'leaves') && (id === subject || diedAlongside.includes(id))
      ? next.lastKnown?.[id] : undefined;
    for (const ref of known?.grants ?? grantedTriggersOn(next, inst)) {
      /*
        **The grantor's card key first, its name as the fallback** — and the comment that used to
        sit here said the opposite, for a reason that stopped being true. It read: "`scriptFor` by
        name and deliberately not `scriptForCard` … it is also the one field the oracle-text
        compiler never emits". D511 made the compiler emit it: an Aura or Equipment whose printed
        line grants a quoted triggered ability now compiles, and `scriptFor` is a lookup in the
        hand-written registry, which has no entry for a compiled card. The grant was built,
        installed, and then silently never fired — #322's bug surviving in the one place that change
        did not reach, found by a runtime test on Commander's Authority.
      */
      const grantorDef = ref.defKey === undefined ? undefined : state.cardDefs[ref.defKey];
      const grantorScript = grantorDef === undefined ? undefined : scriptForCard(grantorDef);
      // A merged card's own trigger (D1987).
      const granted = ref.own === true ? grantorScript?.triggers?.[ref.index]
        : grantorScript?.grantedTriggers?.[ref.index]
        ?? scriptFor(ref.card)?.grantedTriggers?.[ref.index];
      if (granted === undefined) continue;
      next = fireTrigger(next, granted, id, inst, ref.index, event, actor, subject, fromStack, ref);
    }
    /*
      And a disguised face-down creature's ward {2} (CR 702.168a, D598), which the rules give it
      rather than its card — so it is fired as a granted trigger, from the reserved reference every
      granted lookup already resolves. Not while it has lost all its abilities, like anything else.
    */
    if (isFaceDownPermanent(inst) && !allAbilitiesLost(next, inst)
      && scriptForCard(next.cardDefs[inst.defKey])?.morph?.disguise === true) {
      const ward = DISGUISED_FACE_DOWN.grantedTriggers![DISGUISE_GRANT.index]!;
      next = fireTrigger(next, ward, id, inst, DISGUISE_GRANT.index, event, actor, subject, fromStack, DISGUISE_GRANT);
    }
  }
  /*
    **Abilities that work from a graveyard** (D632, CR 113.6k): Bloodghast's family, Prized Amalgam,
    Ashen Ghoul's upkeep. Every card in a graveyard is offered the event, but only for triggers the
    compiler marked `inGraveyard` — a card in a graveyard has no other abilities working (the loop
    above skips the same triggers on the battlefield). The owner's seat is the card's `zoneSeat`, so
    "you" in the trigger is its owner, which is who controls an ability of a card in a graveyard
    (CR 113.8). A snapshot of each graveyard, because firing can only add to the stack, not move
    cards, but the list is read once regardless.
  */
  /*
    **And from the command zone** (D1260, eminence, CR 903.3): a commander there hears events for the
    triggers the compiler marked `inCommandZone`, controlled by its owner.
  */
  for (const seat of next.seats) {
    if (seat.eliminated) continue;
    for (const id of [...(next.zones[zoneKey(seat.index, 'command')] ?? [])]) {
      const inst = next.instances[id];
      if (inst === undefined || inst.zone !== 'command' || inst.emblem === true) continue;
      const script = scriptForCard(next.cardDefs[inst.defKey]);
      for (const [i, trigger] of (script?.triggers ?? []).entries()) {
        if (trigger.inCommandZone !== true) continue;
        next = fireTrigger(next, trigger, id, inst, i, event, actor, subject, false);
      }
    }
  }
  for (const seat of next.seats) {
    if (seat.eliminated) continue;
    for (const id of [...(next.zones[zoneKey(seat.index, 'graveyard')] ?? [])]) {
      const inst = next.instances[id];
      // Not under a Yixlid Jailer (D1771).
      if (inst === undefined || inst.zone !== 'graveyard' || graveyardSilenced(next, inst)) continue;
      const script = scriptForCard(next.cardDefs[inst.defKey]);
      for (const [i, trigger] of (script?.triggers ?? []).entries()) {
        if (trigger.inGraveyard !== true) continue;
        next = fireTrigger(next, trigger, id, inst, i, event, actor, subject, false);
      }
    }
  }
  return next;
}

/**
 * "You control enchanted creature" (D938, CR 613.1b), kept true of the board.
 *
 * Control in this engine is which battlefield a permanent is on, so it cannot be a modification
 * the layers apply; it is a move, and the move has to be undone. Each control Aura that takes a
 * permanent leaves a `permanent` effect sourced on itself with `controlRevertTo`, the seat it took
 * the permanent from. The effects on one permanent are a **chain in timestamp order** (CR 613.7):
 * the newest one's Aura controls it. This pass keeps that true:
 *
 * - an effect whose Aura has left, been moved off the permanent or lost its abilities is dropped.
 *   If it was the newest, the permanent goes back to the seat it was taken from; if not, the next
 *   one up the chain inherits that seat, so the last to go still returns it to the right player;
 * - a control Aura attached to a permanent its controller does not control takes it, unless a newer
 *   one holds it: a new Aura, one whose controller changed, or one under an end-of-turn steal that
 *   just expired.
 */
/**
 * Ascend on a permanent (D762, CR 702.131b): a player who controls ten or more permanents, one of
 * them with ascend whose abilities are on, gets the city's blessing. Once got it is never lost.
 */
function ascendBlessings(state: GameState): GameState {
  let next = state;
  for (const seat of state.seats) {
    if (seat.citysBlessing === true || seat.eliminated) continue;
    const mine = listAt(state, zoneKey(seat.index, 'battlefield'));
    if (mine.length < 10) continue;
    const ascends = mine.some((id) => {
      const inst = state.instances[id];
      return inst !== undefined && !inst.faceDown && !allAbilitiesLost(state, inst)
        && scriptForCard(state.cardDefs[inst.defKey])?.ascend === true;
    });
    if (ascends) next = blessSeat(next, seat.index);
  }
  return next;
}

/**
 * Start your engines! (D1470, CR 702.179a): a player with no speed who controls a permanent with it,
 * face up and with its abilities, has speed 1.
 */
function engineStarts(state: GameState): GameState {
  let next = state;
  for (const seat of state.seats) {
    if (seat.speed !== undefined || seat.eliminated) continue;
    const starts = listAt(state, zoneKey(seat.index, 'battlefield')).some((id) => {
      const inst = state.instances[id];
      return inst !== undefined && !inst.faceDown && !allAbilitiesLost(state, inst)
        && scriptForCard(state.cardDefs[inst.defKey])?.startYourEngines === true;
    });
    if (starts) next = { ...next, seats: next.seats.map((s) => (s.index === seat.index ? { ...s, speed: 1 } : s)) };
  }
  return next;
}

/** The city's blessing for one seat (D762). */
function blessSeat(state: GameState, seat: SeatIndex): GameState {
  return {
    ...state,
    seats: state.seats.map((s) => (s.index === seat ? { ...s, citysBlessing: true as const } : s)),
  };
}

function auraControl(state: GameState): GameState {
  let next = state;
  const chainOn = (host: string): ContinuousEffect[] => next.effects.filter((e) => e.duration === 'permanent'
    && e.controlRevertTo !== undefined && e.scope.kind === 'cards' && e.scope.ids[0] === host);
  const holds = (effect: ContinuousEffect): boolean => {
    // "For as long as you control ~" and the rest (D1040). A stolen permanent that leaves takes its
    // effects with it on the way out, so only the terms are asked here.
    if (effect.controlWhile !== undefined) return controlTermsHold(next, effect.source, effect.controller, effect.controlWhile);
    const aura = next.instances[effect.source];
    return effect.scope.kind === 'cards' && aura !== undefined && aura.zone === 'battlefield'
      && aura.attachedTo === effect.scope.ids[0] && !allAbilitiesLost(next, aura);
  };
  for (const { id } of state.effects) {
    // The current version: an earlier step of this loop may have rewritten its revert seat.
    const effect = next.effects.find((e) => e.id === id);
    if (effect === undefined || effect.duration !== 'permanent' || effect.controlRevertTo === undefined) continue;
    if (effect.scope.kind !== 'cards' || holds(effect)) continue;
    const hostId = effect.scope.ids[0] ?? '';
    const chain = chainOn(hostId);
    const later = chain[chain.findIndex((e) => e.id === id) + 1];
    next = {
      ...next,
      effects: next.effects.filter((other) => other.id !== id).map((other) => (
        other.id === later?.id ? { ...other, controlRevertTo: effect.controlRevertTo } : other
      )),
    };
    if (later !== undefined) continue;
    const host = next.instances[hostId];
    if (host !== undefined && host.zone === 'battlefield' && host.zoneSeat !== effect.controlRevertTo) {
      next = gainControl(next, host.id, effect.controlRevertTo);
    }
  }
  for (const seat of next.seats) {
    for (const id of listAt(next, zoneKey(seat.index, 'battlefield'))) {
      const aura = next.instances[id];
      if (aura === undefined || aura.attachedTo === null || allAbilitiesLost(next, aura)) continue;
      if (scriptForCard(next.cardDefs[aura.defKey])?.aura?.controls !== true) continue;
      const host = next.instances[aura.attachedTo];
      if (host === undefined || host.zone !== 'battlefield') continue;
      const chain = chainOn(host.id);
      const mine = chain.find((e) => e.source === aura.id);
      // A newer Aura holds it (CR 613.7), or it is already this Aura's controller's.
      if ((mine !== undefined && mine !== chain[chain.length - 1]) || host.zoneSeat === aura.zoneSeat) continue;
      const from = host.zoneSeat;
      next = gainControl(next, host.id, aura.zoneSeat);
      if (mine !== undefined) continue;
      const seq = next.autoSeq + 1;
      next = {
        ...next,
        autoSeq: seq,
        effects: [...next.effects, {
          id: `fx${seq}`, source: aura.id, controller: aura.zoneSeat,
          scope: { kind: 'cards', ids: [host.id] }, duration: 'permanent', createdTurn: next.turn,
          controlRevertTo: from,
        }],
      };
    }
  }
  return next;
}

/**
 * The targets for a trigger when there is nothing to decide, or null when there is.
 *
 * A choice between one thing is not a choice: an ability that must target a creature when only one
 * creature exists has its target fixed by the rules, and stopping to ask would be a prompt with a
 * single button. Anything else goes to the controller — including "up to one" with a candidate,
 * because taking it or not is a real decision.
 *
 * **"Up to one" with nothing to point at is not a decision either**, and that clause is newer than
 * the rest. An optional spec with no legal targets has exactly one legal answer — none — so asking
 * is a prompt with nothing on it but a way out, which is what a Soulherder alone on the battlefield
 * would have put in front of a player at the end of every turn (and a dying modular creature with
 * no other artifact creature before it). The decision is skipped, not the ability: it still goes on
 * the stack with no targets and does as much as it can, which is nothing (CR 608.2).
 */
function obviousTargets(
  state: GameState, specs: readonly TargetSpec[], controller: SeatIndex, source?: string,
): Target[] | null {
  const chosen: Target[] = [];
  for (const spec of specs) {
    const want = Math.max(1, spec.count ?? 1);
    const available = legalTargets(state, spec, controller, source).filter(
      (t) => !chosen.some((c) => targetKey(c) === targetKey(t)),
    );
    if (spec.optional) {
      if (available.length === 0) continue;
      return null;
    }
    if (available.length !== want) return null;
    chosen.push(...available);
  }
  return chosen;
}

/**
 * Raises ward's event for every opposing permanent a stack object just took aim at (CR 115.7).
 *
 * One function for one rule, called from each of the four places an object on the stack *gains*
 * targets: a spell being cast, an activated ability, a triggered ability whose targets were
 * obvious enough for the engine to fill in, and the same one once its controller has chosen them.
 * Four call sites is three more than anybody wants, but the alternative is folding it into
 * `pushAbility`, which is called from inside this module's own trigger loop — and a function that
 * raises triggers while a trigger loop is walking its watcher list is a reentrancy bug waiting for
 * a card to find it.
 *
 * The triggered-ability case is not completeness for its own sake: Flametongue Kavu's arrival
 * deals its damage to a *target* creature, so without it a Ward {1} would stop a Doom Blade and
 * not a Kavu, which is the kind of inconsistency a player reads as a bug rather than a rule.
 *
 * Only permanents are offered the event: a player target has no abilities, and a target in a
 * graveyard is not on the battlefield to ward anything.
 *
 * **It used to skip the controller's own permanents, and that was one caller's rule written into
 * the engine (D461).** Ward never triggers off its own controller's spells — and `triggerMatches`
 * already enforces exactly that, from the trigger's side, through `by` defaulting to `opponent`.
 * The skip here was a second statement of the same rule, and the second statement was the one that
 * could not be narrowed: **8 legal cards print "Whenever ~ becomes the target of a spell or
 * ability"** with nobody named, which fires off either side's spell (Tethered Skirge, Angelic
 * Protector, Task Force). Their trigger says `by: 'any'` and the event was never raised for it, so
 * the card read as automated and did nothing — which D362 ranks below leaving the line unread.
 *
 * So the filter lives in one place now, where the trigger can ask for something else. What the skip
 * also bought was not walking every target of every spell through the watcher machinery; `raise`
 * narrows to the targeted permanent's own abilities, so the cost is one lookup per card target
 * rather than a sweep of the board, and the 2,250-test suite and 100 pods did not move on it.
 */
export function raiseTargeted(state: GameState, objectId: string): GameState {
  const object = state.stackObjects[objectId];
  if (object === undefined) return state;
  let next = state;
  for (const target of object.targets) {
    // A player targeted (D1934): "whenever you become the target of a spell or ability".
    if (target.kind === 'player') {
      next = raise(next, { kind: 'player-targeted', object: objectId, bySpell: object.kind === 'spell', targetedSeat: target.seat }, object.controller);
      continue;
    }
    if (target.kind !== 'card') continue;
    const inst = next.instances[target.id];
    if (inst === undefined || inst.zone !== 'battlefield') continue;
    // With what is attached to it (D998), for "when enchanted creature becomes the target".
    const attachments = Object.values(next.instances)
      .filter((other) => other.zone === 'battlefield' && other.attachedTo === target.id).map((other) => other.id);
    /*
      And what the targeted permanent is (D1021), for the board watchers' filters: whose it is, its
      live types and tribes, and its counters, as it is targeted. And whether an instant or sorcery
      did the targeting, off the spell card's own type line.
    */
    const live = characteristicsOf(next, inst);
    const spellLine = object.kind === 'spell' ? next.cardDefs[object.cardKey]?.typeLine ?? '' : '';
    next = raise(next, {
      kind: 'targeted', object: objectId, bySpell: object.kind === 'spell',
      byInstantOrSorcery: /\b(?:Instant|Sorcery)\b/.test(spellLine.split('\u2014')[0] ?? ''),
      subjectSeat: inst.zoneSeat,
      subjectTypes: live.typeLine.types.map((type) => type.toLowerCase()),
      subjectSubtypes: live.typeLine.subtypes,
      ...(Object.keys(inst.counters).length === 0 ? {} : { subjectCounters: inst.counters }),
      ...(attachments.length === 0 ? {} : { attachments }),
    }, object.controller, target.id);
  }
  if (!isCrime(next, object)) return next;
  // The turn's record (D1687), beside the event.
  const key = String(object.controller);
  next = { ...next, crimesThisTurn: { ...(next.crimesThisTurn ?? {}), [key]: (next.crimesThisTurn?.[key] ?? 0) + 1 } };
  return raise(next, { kind: 'crime' }, object.controller);
}

/**
 * Whether a state trigger's state holds (D1004): no permanent of the named kind, yours or anybody's,
 * on the battlefield — leaving the watcher out when the line says "other".
 */
function stateHolds(
  state: GameState, holder: string,
  none: { readonly whose: 'you' | 'any'; readonly type?: string; readonly subtype?: string; readonly other?: true },
): boolean {
  // Only a permanent on the battlefield is ever offered the event (`settle` walks the battlefield).
  if (state.instances[holder] === undefined) return false;
  return stateCount(state, holder, none, 1) === 0;
}

/**
 * How many permanents fit a state trigger's kind (D1920), counting no further than `stop`: `none`
 * asks for none, and "seven or more Thrulls" for at least seven.
 */
function stateCount(
  state: GameState, holder: string,
  kind: {
    readonly whose: 'you' | 'any'; readonly type?: string; readonly subtype?: string; readonly other?: true;
    readonly toughnessAtMost?: number;
  },
  stop = Infinity,
): number {
  const none = kind;
  let count = 0;
  const watcher = state.instances[holder];
  if (watcher === undefined) return 0;
  for (const key of Object.keys(state.zones)) {
    if (!key.endsWith(':battlefield')) continue;
    for (const id of state.zones[key] ?? []) {
      const inst = state.instances[id];
      if (inst === undefined) continue;
      if (none.other === true && id === holder) continue;
      if (none.whose === 'you' && inst.zoneSeat !== watcher.zoneSeat) continue;
      const line = characteristicsOf(state, inst).typeLine;
      if (none.type !== undefined && !line.types.some((t) => t.toLowerCase() === none.type)) continue;
      if (none.subtype !== undefined && !line.subtypes.some((t) => t.toLowerCase() === none.subtype!.toLowerCase())) continue;
      if (none.toughnessAtMost !== undefined && characteristicsOf(state, inst).toughness > none.toughnessAtMost) continue;
      count += 1;
      if (count >= stop) return count;
    }
  }
  return count;
}

/**
 * Whether a stack object's targets make it a crime (D997, CR 700.13): an opponent, a permanent an
 * opponent controls, a spell or ability an opponent controls, or a card in an opponent's graveyard.
 * A card in any other zone — exile, a hand — is not one of those.
 */
function isCrime(state: GameState, object: StackObject): boolean {
  const opponents = opponentsOf(state, object.controller);
  return object.targets.some((target) => {
    if (target.kind === 'player') return opponents.includes(target.seat);
    if (target.kind === 'ability') {
      const ability = state.stackObjects[target.id];
      return ability !== undefined && opponents.includes(ability.controller);
    }
    const inst = state.instances[target.id];
    if (inst === undefined) return false;
    if (inst.zone === 'battlefield') return opponents.includes(inst.zoneSeat);
    if (inst.zone === 'graveyard') return opponents.includes(inst.owner);
    if (inst.zone === 'stack') {
      const spell = Object.values(state.stackObjects).find((o) => o.kind === 'spell' && o.source === target.id);
      return spell !== undefined && opponents.includes(spell.controller);
    }
    return false;
  });
}

/**
 * What a triggered ability is *about*, beyond its targets.
 *
 * Three facts that were true of the event and are not readable from the board by the time the
 * ability resolves: what the attack was aimed at, which object on the stack it answers, and which
 * permanent it happened to. One parameter rather than three in a row, so that a call site says
 * which is which and adding a fourth does not silently shift the third.
 */
interface TriggerAbout {
  readonly attacked?: AttackedTarget;
  /** See `StackObject.attackers` (D2206). */
  readonly attackers?: readonly string[];
  /** The attacker a `blocks` event was against. See `StackObject.blocked`. */
  readonly blocked?: string;
  readonly answering?: string;
  readonly subject?: string;
  readonly actor?: SeatIndex;
  /** The attack this ability's source is about to join. See `StackObject.enteringAttack`. */
  readonly enteringAttack?: { readonly defender: SeatIndex; readonly planeswalker?: string };
  /** The counters the subject had before the event. See `StackObject.subjectCounters`. */
  readonly subjectCounters?: Readonly<Record<string, number>>;
  /** Its power and toughness as the event happened (D1020). See `StackObject.subjectStats`. */
  readonly subjectStats?: { readonly power: number; readonly toughness: number };
  /**
   * What was sacrificed to activate it, as it last was. The one field here that is about the
   * **cost** rather than the event, and here because this is how an ability's object is told
   * anything at all. See `StackObject.sacrificedStats`.
   */
  readonly sacrificed?: SacrificedStats;
  /** Its source's counters as it was sacrificed for it (D1452). See `StackObject.sourceCounters`. */
  readonly sourceCounters?: Readonly<Record<string, number>>;
  /** Its source's host as a cost moved the source away (D1521). See `StackObject.hostWas`. */
  readonly hostWas?: string;
  /** The power tapped to pay for it (D637). See `StackObject.tappedPower`. */
  readonly tappedPower?: number;
  /** The X announced as it was activated (D789). See `AutoActivateAction.x`. */
  readonly x?: number;
  /** How much damage the event was (D903). See `StackObject.eventAmount`. */
  readonly eventAmount?: number;
}

/**
 * Which objects the ability's `subject` and `blocked` are, pinned as it goes on the stack.
 *
 * See `StackObject.aboutSeqs`. Only what is findable now is pinned: an id with no instance behind
 * it — a token whose death trigger is being raised after it stopped existing — gets no entry, so
 * `aboutNow` has nothing to check and that path reads exactly as it did before.
 */
function aboutSeqsFor(
  state: GameState, about: TriggerAbout,
): { aboutSeqs?: Readonly<Record<string, number>> } {
  const seqs: Record<string, number> = {};
  for (const id of [about.subject, about.blocked]) {
    if (id === undefined) continue;
    const seq = state.instances[id]?.objectSeq;
    if (seq !== undefined) seqs[id] = seq;
  }
  return Object.keys(seqs).length === 0 ? {} : { aboutSeqs: seqs };
}

/**
 * The ids a resolving ability says "that creature" with, blanked where the object has been
 * replaced (CR 400.7).
 *
 * `StackObject.subject`'s own comment used to claim this rule — "if the permanent has gone, the
 * ability finds nothing and does nothing" — and that is true only of a permanent that went and
 * stayed gone. One blinked in response comes back wearing the same instance id, and every reader
 * found it. Read here rather than in each script for the reason hexproof is read in `targeting.ts`
 * rather than in each script: a script that had to remember would eventually forget.
 *
 * Blanked only when the object is **there and different**. An id that finds nothing already does
 * nothing wherever it is read, and leaving it alone keeps the one path that reads a card the
 * engine no longer has — a token's own death trigger — exactly as it was.
 */
function aboutNow(
  state: GameState, object: StackObject,
): { subject: string | undefined; blocked: string | undefined; targetSlots?: readonly (Target | null)[] } {
  const same = (id: string | undefined): string | undefined => {
    if (id === undefined) return undefined;
    const was = object.aboutSeqs?.[id];
    const now = state.instances[id]?.objectSeq;
    return was === undefined || now === undefined || now === was ? id : undefined;
  };
  return {
    subject: same(object.subject), blocked: same(object.blocked),
    // The targets as chosen (D953), for a line of several targeting sentences. See `StackObject.targetSlots`.
    ...(object.targetSlots === undefined ? {} : { targetSlots: object.targetSlots }),
  };
}

function pushAbility(
  state: GameState, source: string, controller: SeatIndex, abilityIndex: number,
  targets: readonly Target[], kind: 'activated' | 'triggered', description: string,
  about: TriggerAbout = {},
  /**
   * Which card defines this ability, when the permanent it belongs to did not print it.
   *
   * Its own parameter rather than another `TriggerAbout` field, because it is not of that kind:
   * everything in `about` says what the *event* was, and this says where the *ability* came from.
   * See `StackObject.grantedBy`.
   */
  grantedBy?: GrantedTriggerRef,
  /**
   * The face the ability was activated from, when paying its cost changed the source (D982): a
   * flipped card or a copy that sacrificed itself is its printed card again by now, and its
   * ability is still the one it activated (CR 113.7a). Defaults to the source as it is.
   */
  cardKey?: string,
): GameState {
  const seq = state.autoSeq + 1;
  const id = `ab${seq}`;
  // `vanished` as the fallback, so a token's own death trigger still carries the card it came
  // from: the object on the stack is identified by `cardKey`, and without it the ability would
  // resolve as nothing at all. See `GameState.vanished`.
  const inst = state.instances[source] ?? state.vanished[source];
  const object: StackObject = {
    id, kind, source, controller,
    cardKey: cardKey ?? inst?.defKey ?? '',
    abilityIndex, targets: [...targets], description,
    ...(grantedBy === undefined ? {} : { grantedBy }),
    ...(about.attacked === undefined ? {} : { attacked: about.attacked }),
    ...(about.attackers === undefined ? {} : { attackers: about.attackers }),
    ...(about.blocked === undefined ? {} : { blocked: about.blocked }),
    ...(about.answering === undefined ? {} : { answering: about.answering }),
    ...(about.subject === undefined ? {} : { subject: about.subject }),
    ...(about.actor === undefined ? {} : { actor: about.actor }),
    ...(about.subjectCounters === undefined ? {} : { subjectCounters: about.subjectCounters }),
    ...(about.subjectStats === undefined ? {} : { subjectStats: about.subjectStats }),
    ...(about.enteringAttack === undefined ? {} : { enteringAttack: about.enteringAttack }),
    ...(about.sacrificed === undefined ? {} : { sacrificedStats: about.sacrificed }),
    ...(about.sourceCounters === undefined ? {} : { sourceCounters: about.sourceCounters }),
    ...(about.hostWas === undefined ? {} : { hostWas: about.hostWas }),
    ...(about.tappedPower === undefined ? {} : { tappedPower: about.tappedPower }),
    ...(about.x === undefined ? {} : { x: about.x }),
    ...(about.eventAmount === undefined ? {} : { eventAmount: about.eventAmount }),
    targetSeqs: targetSeqsFor(state, targets),
    ...aboutSeqsFor(state, about),
  };
  return {
    ...state,
    autoSeq: seq,
    stackObjects: { ...state.stackObjects, [id]: object },
    stackOrder: [...state.stackOrder, id],
  };
}

// ── State-based actions ──────────────────────────────────────────────────────────────────────────

/**
 * The rules that check themselves, run after every action until nothing more changes (CR 704.3).
 *
 * The loop matters: a creature dying can remove an anthem, which can kill three more creatures, and
 * all of that has to settle before any player gets priority again.
 *
 * **The whole list, audited against CR 704.5 rather than grown one card at a time** (#270, D288),
 * because two of these were missing and the audit is the only thing that found them. Where a case
 * lives matters as much as whether it is here:
 *
 * | case | where |
 * | --- | --- |
 * | a player at 0 or less life, ten poison, or 21 commander damage | `engine.ts`, in the pass that runs *after* this one — a seat losing is not a board fix |
 * | a player who tried to draw from an empty library (CR 704.5b) | here, off `drewFromEmpty` |
 * | `+1/+1` and `-1/-1` counters cancelling (CR 704.5q) | here, first in the per-permanent pass (D287) |
 * | a Saga with every chapter spent (CR 714.4) | here |
 * | an Aura attached to nothing, to something gone, or to a host it may not enchant (CR 704.5m) | here, against the Aura's own `enchant` spec — see `isLegalAttachment` |
 * | an Equipment attached to an illegal permanent (CR 301.5c) | unattached rather than binned, which is the difference between the two |
 * | a planeswalker with no loyalty (CR 704.5i) | here |
 * | a creature with 0 toughness or lethal damage (CR 704.5a/g) | here, with regeneration and indestructible |
 * | the legend rule (CR 704.5j) | here, below the deaths (D288) |
 * | a token outside the battlefield ceasing to exist | `cardActions.ts`, in `relocate`, because it is a fact about the move |
 * | a copy of a spell outside the stack ceasing to exist (CR 704.5e) | nowhere, and it cannot be otherwise — see below |
 * | a creature attached to something becoming unattached (CR 704.5p) | in the Aura branch above: the pool's only attached creature is a bestowed one |
 * | a soulbond pair that is no longer two creatures (CR 702.95b) | here, last in the pass |
 *
 * **Nowhere, because the shape of the state already says it.** CR 704.5e is the one case with no
 * check anywhere, and adding one would be writing a branch that cannot be reached: a copy of a
 * spell is a stack object with no instance under its id (see `StackObject.copyOf`), so there is no
 * card to put in a graveyard and no code path that could try. `counterSpell` looks the instance up
 * by the *stack object's* id and finds nothing, so countering a copy removes it and stops — which
 * is the rule, arrived at by construction rather than by enforcement. The test that pins it is the
 * `instances[copy]` assertion in `scripts.test.ts`, not a graveyard count: a count of the cards
 * left behind reads the same whether the rule holds or not, which was worth finding out by
 * breaking `counterSpell` on purpose and watching the count pass anyway.
 *
 * **Not here, and deliberately:** the world rule, which needs a world enchantment and the pool has
 * none, and everything about Battles and Sieges, which this engine has no cards for. Both would be
 * dead code checked every pass.
 */
export function stateBasedActions(state: GameState): GameState {
  if (!state.automated) return state;
  let next = state;
  for (let pass = 0; pass < 32; pass++) {
    let changed = false;

    for (const seat of next.seats) {
      if (seat.eliminated) continue;
      // Said as what it is: an empty library, not zero life (CR 704.5b). It used to say `life`,
      // which put "out (life)" on a table beside a nineteen.
      if (next.drewFromEmpty.includes(seat.index) && !cantLoseTheGame(next, seat.index)) {
        next = replaceSeat(next, seat.index, { eliminated: true, eliminatedReason: 'library' });
        changed = true;
      }
    }

    for (const seatRecord of next.seats) {
      for (const id of [...listAt(next, zoneKey(seatRecord.index, 'battlefield'))]) {
        const inst = next.instances[id];
        if (inst === undefined) continue;
        const ch = characteristicsOf(next, inst);

        /*
          CR 704.5q: a permanent with both `+1/+1` and `-1/-1` counters on it loses that many of
          each, so the two kinds never sit on the same card.

          **The size was never wrong, which is why this was missing.** `characteristicsOf` reads
          both kinds and subtracts, so three plus and two minus has always *measured* as one plus —
          a 2/2 like that is a 3/3 either way, and nothing about power or toughness gives the gap
          away. What is wrong without this is every card that counts the counters themselves, and
          the pool has four kinds of them:

           - **Hangarback Walker** makes a Thopter per `+1/+1` counter as it dies. Three plus and two
             minus made three Thopters where the rules give one.
           - **Persist** asks whether the creature had a `-1/-1` counter, and **undying** whether it
             had a `+1/+1`. A persisted Murderous Redcap that then gains a plus counter is supposed
             to end with neither and be able to come back *again*; without annihilation it keeps both
             and persist stays switched off for good. That is the interaction the rule is famous for.
           - **Modular** moves `+1/+1` counters off a dying Arcbound creature, and **Walking
             Ballista** spends one to ping — both read a count this was inflating.

          **Reachable in this pool, not a theoretical gap.** `-1/-1` counters arrive here from
          **infect** (CR 702.90b, see `dealDamage`), so any Blight Vector creature connecting with a
          Hangarback Walker, a Ballista, an Arcbound creature or an undying body makes the board the
          rule is about — which a four-seat pod does by the second time those two decks meet.

          First in the pass, before the branches below that `continue`, so every count read by a
          death trigger this pass raises is already the right one.
        */
        const plus = inst.counters['+1/+1'] ?? 0;
        const minus = inst.counters['-1/-1'] ?? 0;
        if (plus > 0 && minus > 0) {
          const cancelled = Math.min(plus, minus);
          const counters = { ...inst.counters };
          if (plus - cancelled === 0) delete counters['+1/+1'];
          else counters['+1/+1'] = plus - cancelled;
          if (minus - cancelled === 0) delete counters['-1/-1'];
          else counters['-1/-1'] = minus - cancelled;
          next = withInstance(next, id, { counters });
          changed = true;
          continue;
        }

        /*
          CR 714.4: a Saga whose last chapter has gone is sacrificed.

          A state-based action rather than a fourth chapter, which is the rule and also the only
          version that behaves. What it checks is the **counters and an empty stack**, not whether
          an ability resolved — so a Saga whose last chapter is countered still goes away, and one
          whose counters were somehow removed stays. The stack check is the whole of the delay: the
          Saga sits there while chapter III waits to resolve, which is what makes "return a creature
          from a graveyard" able to see the board the chapter is about.
        */
        /*
          Only a Saga that has its chapter abilities (D1449, CR 714.4 as amended in 2025). Under
          Blood Moon, an Urza's Saga is a Mountain that has lost all its abilities (CR 305.7), and
          it stays on the battlefield whatever its lore counters say.
        */
        const chapters = sagaChapters(scriptForCard(next.cardDefs[inst.defKey]));
        if (chapters > 0 && (inst.counters['lore'] ?? 0) >= chapters && !allAbilitiesLost(next, inst)
          && !next.stackOrder.some((objectId) => next.stackObjects[objectId]?.source === id)) {
          // "Its controller sacrifices it" (CR 714.4), so it is a sacrifice and says so (D570).
          next = sacrifice(next, [id]);
          changed = true;
          continue;
        }

        /*
          CR 704.5m: an Aura attached to nothing, to something gone, or to something it may not
          legally enchant is put into its owner's graveyard.

          All three halves are needed and each one was missing in turn. The first is the one that
          bites most often: `relocate` detaches an Aura when its host leaves the battlefield, so by
          the time this runs the Aura is attached to *nothing* rather than to something illegal —
          checked for a gone host alone, a Pacifism outlives the creature it was on and sits on the
          battlefield forever.

          The third is **illegally attached while nothing moved at all**, which this engine could
          produce with two cards and did (#284). Animate a Mutavault, let the other seat enchant
          the 2/2, and at end of turn the animation wears off: the Aura is now on a land, which
          "enchant creature" does not allow. Nothing changed zone, so neither of the other two
          halves sees it, and the consequences ran both ways — a Pacifism answered the Mutavault
          for the rest of the game instead of for one turn, and a bestowed Boon Satyr stayed a
          non-creature Aura handing a *land* +4/+2 instead of standing up as the 4/2 its controller
          is owed.

          Asked of the Aura's own `enchant` restriction rather than of a hardcoded "is it still a
          creature", because the restriction is printed on the card and the engine already has it:
          `script.aura.target` is the spec the spell was cast with, and `BESTOW_TARGET` is the one
          a bestowed permanent was. See `isLegalAttachment` for why that is not the same question
          as `isLegalTarget` — hexproof gained under a Pacifism does not shed it, and protection
          does.

          An Aura with no spec to ask is left alone rather than binned. There is none in the pool;
          the fallback is which way to fail for a card added later, and keeping a permanent that
          may be fine beats destroying one that was.
        */
        // A Curse (D765): legal while the player it is attached to is in the game (CR 704.5m).
        if (hasSubtype(ch.typeLine, 'aura') && inst.enchantedSeat !== undefined) {
          if (next.seats[inst.enchantedSeat]?.eliminated === true) {
            next = relocate(next, inst, 'graveyard', inst.owner, 'bottom');
            changed = true;
          }
          continue;
        }
        if (hasSubtype(ch.typeLine, 'aura')) {
          const host = inst.attachedTo === null ? undefined : next.instances[inst.attachedTo];
          const auraDef = scriptForCard(next.cardDefs[inst.defKey])?.aura;
          const enchant = inst.bestowed === true ? BESTOW_TARGET : auraDef?.target;
          /*
            Animate Dead's enchant ability on the battlefield is "enchant creature put onto the
            battlefield with ~" (D722): the creature it animated, and only while that is a creature.
          */
          const illegalHost = host !== undefined && host.zone === 'battlefield'
            && (inst.bestowed !== true && auraDef?.reanimates === true
              ? host.animatedBy !== inst.id || !characteristicsOf(next, host).isCreature
              : enchant !== undefined && !isLegalAttachment(next, enchant, host.id, inst.zoneSeat, inst.id));
          if (host === undefined || host.zone !== 'battlefield' || illegalHost) {
            /*
              Unless it was **bestowed**, in which case it stops being an Aura and becomes a
              creature where it stands (CR 702.103c).

              The one rule in this engine that changes a permanent's type without the permanent
              moving, and the whole reason the keyword is played: the removal spell aimed at the
              creature you enchanted leaves you a creature instead of two cards in the graveyard.
              Checked here rather than as a replacement effect because it is not one — the Aura
              never starts going to the graveyard, it simply stops meeting the condition that
              would send it.

              The pump goes with the attachment: `removeEffectsFrom` takes the bonus off by source
              id, the way the Equipment rule below does, or a dead creature's +4/+2 would sit in
              `effects` for the rest of the game.
            */
            if (inst.bestowed === true) {
              next = removeEffectsFrom(
                withInstance(noteUnattached(next, inst.id, inst.attachedTo), inst.id, { attachedTo: null, bestowed: undefined }), inst.id,
              );
              changed = true;
              continue;
            }
            /*
              And the bonus goes with it, for the same reason the bestow branch above and the
              Equipment branch below say so — but here it took #284 to matter.

              `relocate` clears `attachedTo` on the way out and leaves `effects` alone, which is
              invisible as long as the only way an Aura leaves is its host leaving first: an effect
              scoped to a card that is gone applies to nothing. An Aura binned off an **illegal
              host** is the case where the host is still standing there, so a Pacifism's "can't
              attack" would go to the graveyard and keep pacifying.
            */
            next = removeEffectsFrom(relocate(next, inst, 'graveyard', inst.owner, 'bottom'), inst.id);
            changed = true;
            continue;
          }
        }

        // CR 301.5c: an Equipment attached to something that is no longer a creature its
        // controller controls simply comes unattached — it stays on the battlefield, which is the
        // whole difference from an Aura and the reason equipment survives a board wipe. The bonus
        // has to go with the attachment, or a dead creature's +2/+0 would sit in `effects` for the
        // rest of the game, waiting to be applied to whatever next took that instance id.
        if (hasSubtype(ch.typeLine, 'equipment')) {
          const host = inst.attachedTo === null ? undefined : next.instances[inst.attachedTo];
          /*
            And not while it is a creature itself (D1545, CR 301.5c): Karn's Touch or March of the
            Machines on an attached Equipment unattaches it. Reconfigure is the exception the rule
            names (read off the printed text, as the engine has no keyword for it); a reconfigured
            Equipment stops being a creature as it attaches.
          */
          const selfCreature = ch.isCreature && !/^reconfigure\b/im.test(next.cardDefs[inst.defKey]?.oracleText ?? '');
          /*
            Any creature, whoever controls it (D2144, CR 301.5d): "An Equipment's controller is
            separate from the equipped creature's controller; the two need not be the same."
            Stealing an equipped creature leaves the Equipment on it, as D618 left an Aura on it.
            "Creature you control" is only the equip ability's target (CR 702.6a).
          */
          const stillLegal = host !== undefined && host.zone === 'battlefield' && !selfCreature
            && characteristicsOf(next, host).isCreature;
          // Checked on the *effect* as well as on the attachment, and that is the whole trick:
          // `relocate` detaches everything pointing at a card as it leaves, so by the time this
          // runs the Equipment is attached to nothing rather than to something dead. Reading only
          // `attachedTo` would find nothing wrong and leave the +2/+0 in `effects` forever —
          // exactly the shape of the Aura bug in D21, one card type along.
          // The bonus is the static one; an until-end-of-turn effect its own ability made stays
          // (D624), so counting it here would ask for a removal that never happens, every pass.
          const bonus = next.effects.some((e) => e.source === inst.id && e.duration === 'permanent');
          if (!stillLegal && (inst.attachedTo !== null || bonus)) {
            next = removeEffectsFrom(withInstance(noteUnattached(next, inst.id, inst.attachedTo), inst.id, { attachedTo: null }), inst.id);
            changed = true;
          }
        }

        // CR 704.5i: a planeswalker with no loyalty counters on it goes to its owner's
        // graveyard. Checked before the creature rules, because a planeswalker is not a creature
        // and would otherwise never be looked at again after it entered.
        if (hasType(ch.typeLine, 'planeswalker')) {
          if ((inst.counters['loyalty'] ?? 0) <= 0) {
            next = relocate(next, inst, 'graveyard', inst.owner, 'bottom');
            changed = true;
          }
          continue;
        }

        if (!ch.isCreature) continue;
        const lethal = ch.toughness <= 0 || inst.damage >= ch.toughness || inst.counters['deathtouched'] !== undefined;
        if (!lethal) continue;
        if (ch.keywords.has('indestructible') && ch.toughness > 0) continue;
        // A regeneration shield replaces this destruction (CR 701.15). Checked here as well as in
        // `destroy`, because most creatures die from damage rather than from a spell saying so —
        // a shield honoured only by `destroy` would save a creature from Doom Blade and not from
        // the 3/3 it was blocking, which is the half players actually use it for. A toughness of
        // zero or less is not destruction and cannot be regenerated away (CR 704.5a).
        if (ch.toughness > 0) {
          // And umbra armor (D947), which replaces the same destruction when there is no shield.
          // Not a shield counter (D1033): spending one here leaves the damage marked, and the next
          // pass destroys the creature anyway, so the counter would only be lost (CR 704.3).
          const saved = spendRegeneration(next, inst.id) ?? spendUmbraArmor(next, inst.id);
          if (saved !== null) {
            next = saved;
            changed = true;
            continue;
          }
        }
        // `relocate` records the death; `settle` raises it. See `AutomationState.died`.
        next = relocate(next, inst, 'graveyard', inst.owner, 'bottom');
        changed = true;
      }
    }

    /*
      The legend rule (CR 704.5j): one player cannot keep two legendary permanents with the same
      name, so all but one go to their owners' graveyards.

      **Reachable in this pool by two routes, both inside one deck** (#270, D288). Forge Alliance
      runs **Blade of Selves**, whose myriad makes token copies of the attacking creature, and its
      commander **Balan** pulls every Equipment onto himself — so a Balan carrying the Blade attacks
      a pod and makes two more Balans, which the rules do not allow and which were each dealing
      commander damage towards the twenty-one that eliminates a player. Tidal Mind runs **Clone**,
      which can copy its own commander. A pasted list is the third route: deck legality is not
      checked anywhere, by design, so two of one legend is a list a player can hand the table.

      **Which one survives is a deviation, stated rather than hidden.** The rule says its controller
      *chooses*; this keeps the one earliest in that seat's battlefield order, which is the one that
      arrived first. Asking would mean `stateBasedActions` being able to stop and ask a question,
      and it is a pure `state -> state` function called inside `settle` — making it able to block is
      a bigger change than this rule is worth today. The automatic answer is also the one a player
      almost always gives: of a real Balan and two token copies of him, the real one is the keeper.

      Grouped by the **characteristics'** name rather than the card's, so a Clone that copied a
      legend counts as that legend (CR 707.2 gives the copy the copied name) — which is the whole of
      the Clone route.
    */
    for (const seatRecord of next.seats) {
      if (seatRecord.eliminated) continue;
      const byName = new Map<string, string[]>();
      for (const id of listAt(next, zoneKey(seatRecord.index, 'battlefield'))) {
        const inst = next.instances[id];
        if (inst === undefined) continue;
        const ch = characteristicsOf(next, inst);
        if (!isLegendary(ch.typeLine)) continue;
        // Not one the legend rule doesn't apply to (D1764): Mirror Gallery, Mirror Box and their kin.
        if (legendRuleExempt(next, inst)) continue;
        const seen = byName.get(ch.name);
        if (seen === undefined) byName.set(ch.name, [id]);
        else seen.push(id);
      }
      for (const ids of byName.values()) {
        if (ids.length < 2) continue;
        // Everything after the first, which is the one that has been there longest.
        for (const id of ids.slice(1)) {
          const inst = next.instances[id];
          if (inst === undefined) continue;
          next = relocate(next, inst, 'graveyard', inst.owner, 'bottom');
          changed = true;
        }
      }
    }

    /*
      The Role rule (D1418), a state-based action: a permanent with more than one Role attached that one player
      controls keeps the newest, and the others go to their owners' graveyards. Newest is last in
      that player's battlefield order, which is the order things arrived in.
    */
    for (const seatRecord of next.seats) {
      const byHost = new Map<string, string[]>();
      for (const id of listAt(next, zoneKey(seatRecord.index, 'battlefield'))) {
        const inst = next.instances[id];
        if (inst === undefined || inst.attachedTo === null) continue;
        if (!hasSubtype(characteristicsOf(next, inst).typeLine, 'role')) continue;
        const seen = byHost.get(inst.attachedTo);
        if (seen === undefined) byHost.set(inst.attachedTo, [id]);
        else seen.push(id);
      }
      for (const ids of byHost.values()) {
        for (const id of ids.slice(0, -1)) {
          const inst = next.instances[id];
          if (inst === undefined) continue;
          next = relocate(next, inst, 'graveyard', inst.owner, 'bottom');
          changed = true;
        }
      }
    }

    // Start your engines! (D1470): speed 1 for a player who has none.
    const started = engineStarts(next);
    if (started !== next) {
      next = started;
      changed = true;
    }

    // Ascend on a permanent (D762): ten or more permanents, and the city's blessing for good.
    const blessed = ascendBlessings(next);
    if (blessed !== next) {
      next = blessed;
      changed = true;
    }

    // Control Magic's family (D938): before the expiry below, which would drop what it gives back.
    const controlled = auraControl(next);
    if (controlled !== next) {
      next = controlled;
      changed = true;
    }

    // "For as long as ~ remains tapped" on any other effect (D1182): gone once its terms fail.
    const lapsed = new Set(next.effects.filter((e) => e.lastsWhile !== undefined
      && !controlTermsHold(next, e.source, e.controller, e.lastsWhile)).map((e) => e.id));
    if (lapsed.size > 0) {
      next = { ...next, effects: next.effects.filter((e) => !lapsed.has(e.id)) };
      changed = true;
    }

    // A permanent whose static effect source has left stops applying it.
    const live = expireEffects(next, 'never' as ContinuousEffect['duration']);
    if (live.length !== next.effects.length) {
      next = { ...next, effects: live };
      changed = true;
    }

    // And a card in a graveyard whose statics work from there (D2211), once it is there.
    const yard = graveyardStatics(next);
    if (yard !== next) {
      next = yard;
      changed = true;
    }

    /*
      CR 702.95b: a pair whose two members are no longer two creatures one player controls is
      broken.

      Last in the pass and deliberately, because what it reads is the board *after* this round of
      deaths: a Wolfir Silverheart that just died has already been moved, so the pair it was half of
      is ended by the time this looks. And it is a pass over the board rather than a hook on each
      way a pair can end, because one of those ways — a change of controller — moves nothing and
      raises nothing. See `breakEndedPairs`.
    */
    const unpaired = breakEndedPairs(next);
    if (unpaired !== next) {
      next = unpaired;
      changed = true;
    }

    if (!changed) break;
  }
  return next;
}

/**
 * Runs state-based actions and raises the events the last action produced, until the game is quiet.
 *
 * Life gain is detected by comparing totals rather than being announced by whatever caused it,
 * which is the only way lifelink, a spell and an ability all reach the same trigger.
 */
/** The answer when nothing moved, so the common case allocates no Set. */
const EMPTY_REPLACED: ReadonlySet<string> = new Set<string>();

/**
 * "If it would die, exile it instead", and anything else shaped like it (CR 614).
 *
 * The first replacement effect here that one permanent contributes for *another*. The two before it
 * — regeneration and "enters the battlefield tapped" — are shields sitting on the card they affect,
 * which is where they are printed; this one belongs to a permanent across the table.
 *
 * **Applied at the point the engine detects the death rather than before it happens, which is the
 * same answer `settle` already gives for "enters tapped" and for the same reason.** `relocate` is
 * the one place a card changes zone, and it *records* what happened rather than announcing it, so
 * the single list of what just died is here. The dying permanent therefore touches its graveyard
 * for the length of one function call before being moved on.
 *
 * What that costs, stated rather than glossed: a true replacement would mean the card was never in
 * the graveyard at all, and the only thing that could tell the difference is something reading a
 * graveyard *between* the move and this pass. Nothing does — the death event is raised below, after
 * this, so a replaced death is correctly not a death and triggers nothing; state-based actions do
 * not read graveyards; and no card in the pool asks. A card that counted creature cards in
 * graveyards as it resolved would be the one to break it, and would be the reason to move this
 * upstream into `relocate` with a hook, which is a bigger change than any card here earns.
 *
 * Several applicable replacements are not a choice the affected player is offered (CR 616.1); the
 * first in APNAP order wins. Nothing in this pool can produce two.
 */
function replaceZoneChange(
  state: GameState, on: ReplacementEvent, moving: readonly string[],
): { state: GameState; unreplaced: readonly string[]; replaced: ReadonlySet<string> } {
  if (moving.length === 0) return { state, unreplaced: moving, replaced: EMPTY_REPLACED };
  const sources: { id: string; controller: SeatIndex }[] = [];
  for (const seat of apnapSeats(state)) {
    for (const id of listAt(state, zoneKey(seat, 'battlefield'))) sources.push({ id, controller: seat });
  }
  let next = state;
  const replaced = new Set<string>();
  const survived: string[] = [];
  for (const id of moving) {
    /*
      A token has already ceased to exist by the time this runs. Most printed versions of this
      effect say "nontoken", so for them there is nothing to replace and nothing to look at.

      Rest in Peace says "a card **or token**" (D576), and the difference is not where the token
      ends up — it is gone either way — but what happened to it: exiled instead, it did not go to
      a graveyard and did not die, so no death trigger fires. This comment used to say every
      printed version says "nontoken", and the pool's own Rest in Peace was the counter-example.
    */
    const inst = next.instances[id];
    /*
      A finality counter (D1276, CR 122.1i): "If a permanent with a finality counter on it would be
      put into a graveyard from the battlefield, exile it instead." The rule itself rather than any
      permanent's, so it is asked first, of the permanent as it last was (`vanished`, whose counters
      survive the move that wiped the card's), and only of what left the battlefield in this move
      (`left`). A token's last state is there too, recorded after its move: exiled instead, it did
      not die, and nothing that watches deaths sees it.
    */
    const last = next.vanished[id];
    if (on === 'to-graveyard' && last !== undefined && next.left.includes(id) && (last.counters['finality'] ?? 0) > 0) {
      const named = next.cardDefs[last.defKey]?.name ?? 'a permanent';
      if (inst !== undefined) next = exileCard(next, id);
      next = { ...next, replacements: [...next.replacements, `${named}: exiled instead (finality counter)`] };
      replaced.add(id);
      continue;
    }
    if (inst === undefined) {
      /*
        And the rule's own test, asked of the token's last state (D1239): Leyline of the Void's
        "your graveyard" and Vren's "a creature an opponent controls" are about *whose* token, and
        an unconditional answer here exiled a Necrodominance player's opponents' tokens as well.
      */
      const holder = sources.find((source) => next.instances[source.id]?.zone === 'battlefield'
        && (scriptOf(next, source.id)?.replaces ?? []).some((rule) => rule.on === on && rule.tokens === true
          && rule.applies({ state: next, subject: id, source: source.id, controller: source.controller, discarded: false })));
      if (holder === undefined) {
        survived.push(id);
        continue;
      }
      const nameOf = (of: CardInstance | undefined): string => next.cardDefs[of?.defKey ?? '']?.name ?? 'a token';
      next = {
        ...next,
        replacements: [...next.replacements,
          `${nameOf(next.instances[holder.id])}: ${nameOf(next.vanished[id])} — exiled instead`],
      };
      replaced.add(id);
      continue;
    }
    let handled = false;
    /*
      The dying permanent's own effect first, and from the graveyard it has already reached.

      `sources` is everything on the battlefield, which by the time a replacement is asked the dying
      permanent is not — so a card that replaces its *own* death was unwritable until unearth needed
      one (D183: "exile it … or if it would leave the battlefield"). First rather than last because
      the choice between two applicable replacements belongs to the affected object's controller
      (CR 616.1), and a creature that is meant to be exiled is not handed to somebody else's Kalitas
      instead.
    */
    const candidates = [{ id, controller: inst.zoneSeat, own: true },
      ...sources.map((source) => ({ ...source, own: false }))];
    /*
      Madness, installed by the engine rather than written out by the card (CR 702.35a).

      First, before any other replacement, because it is the affected card's own and the choice
      between two applicable replacements belongs to the affected object's controller (CR 616.1) —
      the same reason the card's own `replaces` entries are asked before everybody else's. And only
      for a **discard**: a milled card, or one that has finished resolving as a spell, is in this
      same list and is not a discard at all.
    */
    const madness = on === 'to-graveyard' && next.discarded.includes(id)
      ? scriptOf(next, id)?.madness
      : undefined;
    /*
      Obstinate Baloth (D1810): a discard an opponent's spell or ability caused puts it onto the
      battlefield instead, under its owner's control. Its own replacement, asked beside madness.
    */
    const defiant = on === 'to-graveyard' && next.discarded.includes(id) ? scriptOf(next, id)?.opponentDiscardToBattlefield : undefined;
    const cause = next.discardCauses?.[id];
    if (defiant !== undefined && inst !== undefined && cause !== undefined && cause !== inst.owner) {
      const named = next.cardDefs[inst.defKey]?.name ?? 'a card';
      next = putOntoBattlefield(next, id, inst.owner);
      if ((defiant.counters ?? 0) > 0 && next.instances[id]?.zone === 'battlefield') next = addCounters(next, id, '+1/+1', defiant.counters!);
      next = { ...next, replacements: [...next.replacements, `${named}: discarded by an opponent's spell or ability, put onto the battlefield instead`] };
      replaced.add(id);
      continue;
    }
    if (madness !== undefined) {
      const named = next.cardDefs[inst.defKey]?.name ?? 'a card';
      next = madnessOffer(next, id, madness.cost);
      next = {
        ...next,
        replacements: [...next.replacements,
          `${named}: discarded into exile, to be cast for ${madness.cost} (madness)`],
      };
      replaced.add(id);
      continue;
    }
    /*
      "If that creature would die this turn, exile it instead" (CR 614.1, D539).

      A **floating** replacement, from a spell that is in a graveyard by the time it matters, so it
      is in `state.effects` rather than on anybody's `replaces` — see
      `ContinuousEffect.exiledInsteadOfDying`. Asked here rather than inside the candidates loop
      because there is no permanent to ask: the effect belongs to the resolution that created it.

      Before everybody else's `replaces`, for the reason the dying permanent's own goes first
      (CR 616.1): the choice between two applicable replacements belongs to the affected object's
      controller, and a creature Bleed Dry was aimed at should not end up feeding somebody else's
      Kalitas instead. `on === 'dies'` only — the sentence says "would die", which is going to a
      graveyard **from the battlefield**, and the wider `to-graveyard` wording would catch a
      discard.
    */
    // D859: "if it would leave the battlefield, exile it instead", the same floating shape for any exit.
    if (on === 'leaves-battlefield' && ((next.vanished[id] ?? inst).counters[EXILED_ON_LEAVING] ?? 0) > 0) {
      const named = next.cardDefs[inst.defKey]?.name ?? 'a card';
      next = exileCard(next, id);
      next = { ...next, replacements: [...next.replacements, `${named}: exiled instead of leaving the battlefield`] };
      replaced.add(id);
      continue;
    }
    if (on === 'dies' && (next.effects.some(
      (fx) => fx.exiledInsteadOfDying === true
        && fx.scope.kind === 'cards' && fx.scope.ids.includes(id),
    ) || damagedByAnExiler(next, id))) {
      const named = next.cardDefs[inst.defKey]?.name ?? 'a card';
      next = exileCard(next, id);
      // Said in words for the same reason every other replacement is: a creature that silently
      // turns up in exile is a card the player cannot see working. See `replacements`.
      next = {
        ...next,
        replacements: [...next.replacements, `${named}: exiled instead of dying`],
      };
      replaced.add(id);
      continue;
    }
    /*
      The card's own rules as the face it was (D1715): a disturbed Spirit is its front face again in
      the graveyard, and its "exile it instead" is printed on the back. See `GameState.graveyardFaces`.
    */
    const wasFace = on === 'to-graveyard' || on === 'dies' ? next.graveyardFaces?.[id] : undefined;
    const ownRules = [
      ...(scriptOf(next, id)?.replaces ?? []),
      ...(wasFace === undefined ? [] : scriptForCard(next.cardDefs[wasFace])?.replaces ?? []),
    ];
    for (const source of candidates) {
      if (!source.own && next.instances[source.id]?.zone !== 'battlefield') continue;
      for (const rule of source.own ? ownRules : scriptOf(next, source.id)?.replaces ?? []) {
        if (rule.on !== on) continue;
        const ctx = {
          state: next, subject: id, source: source.id, controller: source.controller,
          /*
            Whether this move was a **discard**, which only madness asks and only madness could.

            Read off the list `relocate` keeps rather than from the card's position, because by the
            time a replacement runs the card has already moved and the zone it came from is gone.
            See `GameState.discarded`.
          */
          discarded: next.discarded.includes(id),
        };
        if (!rule.applies(ctx)) continue;
        const named = (of: string): string => next.cardDefs[next.instances[of]?.defKey ?? '']?.name ?? 'a card';
        const note = `${named(source.id)}: ${named(id)} — ${rule.description}`;
        next = rule.instead(ctx);
        // Said in words, because a replaced death raises no event and a creature that silently
        // turns up in exile is a card the player cannot see working. See `replacements`.
        next = { ...next, replacements: [...next.replacements, note] };
        handled = true;
        break;
      }
      if (handled) break;
    }
    if (handled) replaced.add(id);
    else survived.push(id);
  }
  return { state: next, unreplaced: survived, replaced };
}

/**
 * The dredge this seat could use for an owed draw, cheapest first (CR 702.52a).
 *
 * Two conditions and they are both the keyword's own. The card has to be **in the graveyard** —
 * dredge is an ability that works from there and nowhere else — and the library has to hold at
 * least `mill` cards, which is the half of the rule that keeps it from being a way to deck
 * yourself: a dredge you cannot pay for is not a dredge you may decline, it is one that is not
 * offered.
 *
 * The cheapest when there are several, which is the same "one at a time" concession
 * `tickSuspended` makes. A question that offered a choice between three dredge cards and a draw
 * would be a third kind of prompt, and the pool has no card that makes the choice interesting.
 */
function dredgeFor(
  state: GameState, seat: SeatIndex,
): { card: string; mill: number } | undefined {
  const library = listAt(state, zoneKey(seat, 'library')).length;
  let best: { card: string; mill: number } | undefined;
  for (const id of listAt(state, zoneKey(seat, 'graveyard'))) {
    // Dredge is the card's own ability: none under a Yixlid Jailer (D1771).
    const card = state.instances[id];
    const mill = card !== undefined && graveyardSilenced(state, card) ? undefined : scriptOf(state, id)?.dredge?.mill;
    if (mill === undefined || mill > library) continue;
    if (best === undefined || mill < best.mill) best = { card: id, mill };
  }
  return best;
}

/**
 * Mills for a dredge and puts the card back in its owner's hand (CR 702.52a).
 *
 * Shared by the two ways the answer can arrive: a player pressing the button, and a standing
 * answer the engine gives for them. The **mill happens first**, which is the order the rules put
 * them in and is not cosmetic — a dredge whose own mill turns up a second dredge card puts it in
 * the graveyard where the next draw can use it, and a graveyard read first would miss it.
 */
export function takeDredge(
  state: GameState, seat: SeatIndex, card: string, amount: number,
): GameState {
  const next = mill(state, seat, amount);
  const inst = next.instances[card];
  // Only still there to take back if its own mill did not move it, which it cannot — a card in a
  // graveyard is not on top of a library — but a state that moved underneath the answer is left
  // alone rather than forced.
  if (inst === undefined || inst.zone !== 'graveyard') return next;
  return relocate(next, inst, 'hand', inst.owner, 'bottom');
}

/**
 * Takes the draws the engine owes, asking about a dredge where there is one (CR 702.52a).
 *
 * The first thing `settle` does, before the lists of deaths and arrivals are drained, so a draw
 * deferred by `drawLater` reaches its `draws` trigger and its miracle offer in the *same* settle
 * pass an immediate draw would have — which is what makes the deferral invisible to everything
 * except dredge.
 *
 * It stops at the first question. An offer and a dredge are two stopped tables and the engine
 * holds one at a time, so a seat with a miracle on offer keeps its remaining owed draws until that
 * is answered; the queue is state, so it survives the wait.
 */
function drainOwedDraws(state: GameState): GameState {
  let next = state;
  for (let guard = 0; guard < 64; guard++) {
    if (next.pendingDredge !== null || next.pendingOfferedCast !== null) break;
    const seat = next.drawsOwed[0];
    if (seat === undefined) break;
    // A seat that has left the game is owed nothing.
    if (next.seats[seat]?.eliminated !== false) {
      next = { ...next, drawsOwed: next.drawsOwed.slice(1) };
      continue;
    }
    const dredge = dredgeFor(next, seat);
    if (dredge === undefined) {
      next = draw({ ...next, drawsOwed: next.drawsOwed.slice(1) }, seat, 1);
      continue;
    }
    const name = next.cardDefs[next.instances[dredge.card]?.defKey ?? '']?.name ?? 'a card';
    /*
      A standing answer, given once instead of every turn (see `GameState.dredgeStops`).

      Said out loud through the replacement channel either way, because this is the one path where
      cards move — three off a library, one out of a graveyard — with nobody pressing anything. A
      player who set "always" four turns ago should still be able to read what it did.
    */
    const standing = next.dredgeStops[String(seat)];
    if (standing === 'never') {
      next = draw({
        ...next,
        drawsOwed: next.drawsOwed.slice(1),
        replacements: [...next.replacements, `${name} was not dredged: you draw instead`],
      }, seat, 1);
      continue;
    }
    if (standing === 'always') {
      next = takeDredge({
        ...next,
        drawsOwed: next.drawsOwed.slice(1),
        replacements: [...next.replacements,
          `${name}: ${dredge.mill} milled and the card returned, instead of a draw`],
      }, seat, dredge.card, dredge.mill);
      continue;
    }
    next = {
      ...next,
      pendingDredge: {
        seat,
        card: dredge.card,
        mill: dredge.mill,
        prompt: `Dredge ${name}: mill ${dredge.mill} and return it to your hand instead of drawing?`,
      },
    };
  }
  return next;
}

/**
 * "Enters with N counters on it", for **every** arrival and not only a spell resolving (D560).
 *
 * CR 614.1c makes these replacement effects on the event of entering the battlefield, and the
 * event does not care how it came about: an Arcbound Worker returned by a reanimation spell, put
 * back by a blink or made as a token copy enters with its counter exactly as a cast one does.
 * Until D560 only the spell path applied them, so every other arrival came in bare — and for a 0/0
 * with modular that is the difference between a card and no card at all.
 *
 * Run from `settle` **before** the state-based actions, which is the whole of the timing: the
 * counters have to be there by the time anything asks whether the creature has toughness, and
 * before its own enters trigger is put on the stack (an intervening-if reads them as it triggers).
 * `relocate` is the one place a card arrives and already seeds loyalty there for that reason, but
 * it sits below the layer that knows what a script is; `state.entered` is its record of every
 * arrival, drained only here, so reading that list is the same guarantee one layer up.
 *
 * Two things it deliberately leaves alone:
 *
 * - **An X.** "Enters with X +1/+1 counters" is the X the spell was cast for; anything else that
 *   puts the card onto the battlefield has an X of zero (CR 107.3m). The spell path still applies
 *   that half, because it is the only caller that knows the number.
 * - **Riot and unleash.** Their counter is an answer to a question, and the question belongs to a
 *   resolving spell. A riot creature that arrives uncast is asked nothing — recorded under D559.
 *
 * A face-down permanent has no abilities and so no script (`scriptOf` answers nothing for one),
 * and a card placed on a table that is not automated is not in `entered` at all: on the tabletop
 * the players put their own counters on.
 *
 * `done` is the caller's, so one `settle` cannot apply the same arrival twice: the list is read
 * once before the state-based actions and again at the top of each pass.
 */
/**
 * Whether a permanent that says "If a creature dealt damage by ~ this turn would die, exile it
 * instead" (D1321) hit this creature this turn, as the object it is now (`damagedBy`'s `id#seq`),
 * and is still on the battlefield with its abilities to say so.
 */
function damagedByAnExiler(state: GameState, id: string): boolean {
  for (const ref of state.damagedBy?.[id] ?? []) {
    const at = ref.lastIndexOf('#');
    const source = ref.slice(0, at);
    const inst = state.instances[source];
    if (inst === undefined || inst.zone !== 'battlefield' || String(inst.objectSeq ?? 0) !== ref.slice(at + 1)) continue;
    if (inst.faceDown || allAbilitiesLost(state, inst)) continue;
    if (scriptForCard(state.cardDefs[inst.defKey])?.exilesWhatItDamaged === true) return true;
  }
  return false;
}

function arrivalReplacements(state: GameState, done: Set<string>): GameState {
  let next = state;
  for (const id of state.entered) {
    if (done.has(id)) continue;
    done.add(id);
    const inst = next.instances[id];
    if (inst === undefined || inst.zone !== 'battlefield') continue;
    /*
      A planeswalker's printed loyalty is counters it enters with (CR 306.5b, 122.6), so Doubling
      Season doubles it (D1447). `relocate` seeds the printed number, below the layer that knows the
      replacements; here, once per arrival, the number becomes what the replacements make of it.
    */
    const printedLoyalty = Number.parseInt(next.cardDefs[inst.defKey]?.loyalty ?? '', 10);
    if (Number.isFinite(printedLoyalty) && printedLoyalty > 0 && inst.counters.loyalty === printedLoyalty) {
      /*
        Solemnity (D1451): a planeswalker that can't have counters put on it enters with no
        loyalty, and the state-based actions put it into its owner's graveyard (CR 704.5i).
      */
      const replaced = countersPrevented(next, inst, 'loyalty') ? 0 : countersAfterReplacement(next, inst, 'loyalty', printedLoyalty);
      if (replaced !== printedLoyalty) next = withInstance(next, id, { counters: { ...inst.counters, loyalty: replaced } });
    }
    const script = scriptOf(next, id);
    const arrives = script?.entersWith;
    // A condition (D1046) and a count (D1047) are asked of the table as it arrives, under its new controller.
    const asked = { state: next, source: id, controller: inst.zoneSeat, targets: [], x: 0, decisions: [], kicked: false };
    if (arrives !== undefined && arrives.amount !== 'x' && arrives.amount > 0
      && (arrives.if === undefined || arrives.if(asked))) {
      const amount = arrives.amount * (arrives.per === undefined ? 1 : arrives.per(asked));
      if (amount > 0) next = addCounters(next, id, arrives.counter, amount);
    }
    /*
      And what its controller's other permanents add (D1285, `CardScript.othersEnterWith`): "Each
      other Warrior creature you control enters with an additional +1/+1 counter on it". Only from a
      permanent already there: one arriving in the same batch is not yet on the battlefield as far as
      this arrival is concerned (CR 614.12).
    */
    for (const source of listAt(next, zoneKey(inst.zoneSeat, 'battlefield'))) {
      if (source === id || state.entered.includes(source)) continue;
      const adds = scriptOf(next, source)?.othersEnterWith;
      if (adds === undefined || !adds.fits(next, id, source)) continue;
      const n = adds.amountOf === undefined ? adds.amount : Math.max(0, adds.amountOf(next, source));
      if (n > 0) next = addCounters(next, id, adds.counter, n);
    }
    /*
      Bloodthirst (CR 702.54a): "if an opponent was dealt damage this turn, this creature enters
      with N +1/+1 counters on it".

      The same replacement with a condition in front of it, asked as the permanent arrives rather
      than as the spell was cast: a burn spell on the stack above it has resolved by now, and one
      cast in response to it has too. **An** opponent, so any one of them in a pod; and damage
      rather than life — see `GameState.damagedThisTurn`. The controller is whoever it arrived
      under, which for a creature reanimated from somebody else's graveyard is not its owner.
    */
    if (script?.bloodthirst !== undefined
      && next.seats.some((seat) => seat.index !== inst.zoneSeat
        && damagedThisTurn(next, seat.index) > 0)) {
      next = addCounters(next, id, '+1/+1', script.bloodthirst);
    }
    /*
      A daybound permanent arriving at night, or a nightbound one by day, enters showing the face
      the time of day wants (CR 702.145e, 702.145h) — and enters transformed rather than
      transforming, so nothing that watches "transforms into" sees it (D593).
    */
    if (script?.becomesDayAsItEnters === true && (next.dayNight ?? null) === null) {
      next = matchDayNight({ ...next, dayNight: 'day' }, true);
    }
    next = matchDayNight(next, false, [id]);
  }
  return next;
}

/**
 * The arrivals' own statics, before the first state-based check (D1400, CR 611.3a): a static is
 * true from the moment its permanent is there, so a 0/0 Construct token with "This token gets
 * +1/+1 for each artifact you control" is a 1/1 when state-based actions first look. The loop below
 * installs them as it raises each arrival, after a check that saw the 0/0 and put it into the
 * graveyard. The same script the loop uses, none for a face-down permanent; one that chooses a
 * type, colour or name as it enters waits for the loop, which answers first. The loop's guard
 * then finds the effects here and does not install them twice.
 */
function arrivalStatics(state: GameState): GameState {
  let next = state;
  for (const id of state.entered) {
    const arrival = next.instances[id];
    if (arrival?.zone !== 'battlefield' || isFaceDownPermanent(arrival)) continue;
    if (next.effects.some((effect) => effect.source === id && effect.fromStatic === true)) continue;
    const script = scriptForCard(next.cardDefs[arrival.defKey]);
    if ((script?.statics ?? []).length === 0) continue;
    const chooses = script?.entersChoice === 'creature-type' || script?.entersChoice === 'color' || script?.entersChoice === 'card-name'
      || script?.entersChoice === 'number' || script?.entersChoice === 'opponent';
    if (chooses && arrival.chosen === undefined) continue;
    next = applyStatics(next, id, arrival.zoneSeat, script);
  }
  return next;
}

/**
 * The statics that work from a graveyard (D2211, CR 113.6b): "As long as Wonder is in your
 * graveyard and you control an Island, creatures you control have flying." Each card in a graveyard
 * whose script has such an entry, and none of its graveyard effects yet, installs them, controlled
 * by its owner (a card in a graveyard has no controller; its owner's "you"). `expireEffects` drops
 * them once it leaves. Whether a card's script has any is kept for each card definition.
 */
const HAS_GRAVEYARD_STATICS = new WeakMap<object, boolean>();
function graveyardStatics(state: GameState): GameState {
  let next = state;
  for (const seat of state.seats.map((_, i) => i as SeatIndex)) {
    for (const id of listAt(state, zoneKey(seat, 'graveyard'))) {
      const inst = next.instances[id];
      if (inst === undefined) continue;
      const def = next.cardDefs[inst.defKey];
      if (def === undefined) continue;
      let has = HAS_GRAVEYARD_STATICS.get(def);
      if (has === undefined) {
        has = (scriptForCard(def)?.statics ?? []).some((entry) => entry.inGraveyard === true);
        HAS_GRAVEYARD_STATICS.set(def, has);
      }
      if (!has || next.effects.some((effect) => effect.source === id && effect.inGraveyard === true)) continue;
      next = applyStatics(next, id, inst.owner, scriptForCard(def), 'graveyard');
    }
  }
  return next;
}

function settle(state: GameState, before: GameState): GameState {
  const arrivedWith = new Set<string>();
  // And day or night, the first time a bound permanent is on the battlefield (D593).
  let next = drainOwedDraws(stateBasedActions(arrivalStatics(establishDayNight(arrivalReplacements(state, arrivedWith)))));
  // Deaths and arrivals, in a loop: a creature dying can trigger something that kills another or
  // makes a token, and every one of those has to reach its own trigger. `relocate` and
  // `createToken` record them wherever they happen — lethal damage, a destroy spell, a sacrifice,
  // a reanimation, a token — and this is the only place they are announced, so no caller can
  // forget to. Deaths before arrivals in each pass, because a creature that dies and leaves
  // something behind should see the death trigger go on the stack first.
  for (
    let pass = 0;
    pass < 32 && (next.died.length > 0 || next.entered.length > 0 || next.left.length > 0
      || next.dealtCombatDamage.length > 0 || next.drew.length > 0
      || next.toGraveyard.length > 0 || (next.exiled ?? []).length > 0
      || (next.damageDealt ?? []).length > 0 || (next.cycled ?? []).length > 0
      || (next.sacrificed ?? []).length > 0 || (next.countersPut ?? []).length > 0
      || (next.explored ?? []).length > 0 || (next.connived ?? []).length > 0 || (next.exerted ?? []).length > 0 || (next.classLevelsGained ?? []).length > 0
      || (next.proliferated ?? []).length > 0 || (next.energyGot ?? []).length > 0 || (next.diceRolled ?? []).length > 0 || (next.dilemmas ?? []).length > 0 || (next.crowned ?? []).length > 0
      || (next.coinsFlipped ?? []).length > 0 || (next.crewedVehicles ?? []).length > 0 || (next.exhaustsActivated ?? []).length > 0 || (next.spellsCountered ?? []).length > 0
      || (next.leftGraveyard ?? []).length > 0
      /*
        And the two lists drained below that were missing from this guard until D592: a transform
        or a copy **on its own** never started a pass, so it waited for some other event to carry
        it. Thing in the Ice hid it — its instant reaches a graveyard in the same action — and a
        werewolf turning over at an upkeep, with nothing else happening, never fired its
        "transforms into" trigger at all.
      */
      || (next.transformed ?? []).length > 0 || (next.copied ?? []).length > 0
      || (next.phased ?? []).length > 0
      // And an attachment coming off on its own, a re-equip (D1802).
      || (next.unattached ?? []).length > 0
      // And the reflexive triggers an effect queued (D948).
      || (next.reflexive ?? []).length > 0);
    pass++
  ) {
    /*
      Anything that arrived during the last pass, before it is announced.

      **Nothing in the pool reaches this today**, and the break harness says so: with this line
      removed every test still passes (D560's run). It stays because the loop it sits in is
      written for arrivals that appear mid-loop — `entered.length > 0` is one of its conditions —
      and the one thing in a pass that can produce one is a replacement's `instead`, which is an
      arbitrary script. A card that returns to the battlefield *instead of* dying would arrive
      here, and should have its counters. Recorded as kept-and-unreached rather than as tested.
    */
    next = establishDayNight(arrivalReplacements(next, arrivedWith));
    /*
      Replacements, widest wording first, before anything is announced.

      One move is replaced once (CR 614.1), and the three lists are the same move at three widths —
      a creature destroyed in combat is in `left`, `toGraveyard` and `died` all at once. So the
      wide wordings are asked first and whatever they handled is dropped from the narrower lists:
      an unearthed creature bounced by an opponent's Unsummon is exiled rather than handed back
      (D183's clause, finally covering the half that is not death), and a creature a Kalitas exiles
      instead of letting die did not reach a graveyard, so nothing that watches graveyards sees it.

      **Leaving still happened.** A permanent exiled rather than buried has left the battlefield,
      so `left` keeps it and the leave triggers fire; what it did not do is arrive where it was
      going.
    */
    const leaving = replaceZoneChange(next, 'leaves-battlefield', next.left);
    next = leaving.state;
    const buriedPass = replaceZoneChange(
      next, 'to-graveyard', next.toGraveyard.filter((id) => !leaving.replaced.has(id)),
    );
    next = buriedPass.state;
    const deaths = replaceZoneChange(
      next, 'dies',
      next.died.filter((id) => !leaving.replaced.has(id) && !buriedPass.replaced.has(id)),
    );
    next = deaths.state;
    const dead = deaths.unreplaced;
    const gone = next.left;
    const arrived = next.entered;
    const connected = next.dealtCombatDamage;
    // Every landing of damage, combat or not, on a player or a permanent (D566).
    const landed = next.damageDealt ?? [];
    // Cards discarded, and the ones among them that were cycled (D567). `thrown` is read here and
    // not below because the list is emptied a few lines down, after madness has asked about it.
    const thrown = next.discarded;
    // And who caused each (D1810), for "an opponent … causes you to discard" (D1811).
    const thrownCauses = next.discardCauses ?? {};
    const milledNow = next.milled ?? [];
    const cycledNow = next.cycled ?? [];
    // And the counters put on permanents (D633).
    const countered = next.countersPut ?? [];
    // And the Classes that gained a level (D1712).
    const levelled = next.classLevelsGained ?? [];
    // And the creatures that explored (D1119), and that connived (D2120).
    const explorers = next.explored ?? [];
    const connivers = next.connived ?? [];
    // And the creatures exerted (D1830).
    const exertedNow = next.exerted ?? [];
    // And the seats that proliferated and that got energy (D1961).
    const proliferatedNow = next.proliferated ?? [];
    const energyNow = next.energyGot ?? [];
    const diceNow = next.diceRolled ?? [];
    const dilemmasNow = next.dilemmas ?? [];
    const crownedNow = next.crowned ?? [];
    const flipsNow = next.coinsFlipped ?? [];
    const crewsNow = next.crewedVehicles ?? [];
    const exhaustsNow = next.exhaustsActivated ?? [];
    const counteredNow = next.spellsCountered ?? [];
    // And the cards that left a graveyard (D634).
    const exhumed = next.leftGraveyard ?? [];
    // And the permanents sacrificed (D570).
    const givenUp = next.sacrificed ?? [];
    const drawn = next.drew;
    /*
      A card whose *death* was replaced did not reach a graveyard either, so the narrow pass can
      take an id out of the wide list as well as the other way round. Nothing in the pool can see
      the difference today — Planar Void's exile guards on the card still being in a graveyard, so
      it was already a no-op — but "exiled instead" means the graveyard was never touched (CR
      614.6), and the next card that counts graveyards as it resolves would read it.
    */
    const buried = buriedPass.unreplaced.filter((id) => !deaths.replaced.has(id));
    /*
      And the cards that reached exile, which needs no replacement pass of its own.

      A replacement that sends a card to exile *instead* of a graveyard — Kalitas, unearth's end
      step — has already run by the time the move happens, so what is in this list is where the
      card really went. There is no printed effect that replaces being exiled, which is why
      `ReplacementEvent` has three members and not four.
    */
    const banished = next.exiled ?? [];
    /*
      And the spells copied onto the stack, which is magecraft's other half (see `GameState.copied`).

      A copy is not a cast (CR 707.12), so it cannot ride the cast event's own path — nothing
      announces a copy and no cost is paid for one. `copySpellOnStack` records it and this drains
      it, exactly as the zone-change family works.
    */
    const copies = next.copied ?? [];
    /*
      And the permanents turned over, which is the simplest member of the family: the flip has
      already moved `defKey`, so an id is the whole of what the event needs (see
      `GameState.transformed`).
    */
    const turned = next.transformed ?? [];
    // And the permanents that phased in or out (D1029). See `GameState.phased`.
    const phasedNow = next.phased ?? [];
    /*
      And what came unattached on the way out, which is the one fact in this family that the board
      no longer holds by the time it is wanted: `relocate` detaches everything pointing at a card as
      it leaves, so a "when enchanted creature dies" trigger matched from here would find the Aura
      attached to nothing. See `GameState.detached`.
    */
    const detached = next.detached;
    // And what came unattached (D1802). See `GameState.unattached`.
    const unattachedNow = next.unattached ?? [];
    // And the reflexive triggers (D948): "when you do" has been done, so each goes on the stack now.
    const reflexive = next.reflexive ?? [];
    next = {
      ...next,
      reflexive: [],
      died: [], left: [], entered: [], dealtCombatDamage: [], drew: [], toGraveyard: [], exiled: [], graveyardFaces: undefined,
      copied: [], transformed: [], phased: [], detached: {}, unattached: [], damageDealt: [], cycled: [], sacrificed: [], countersPut: [], leftGraveyard: [],
      explored: [], connived: [], exerted: [], classLevelsGained: [], proliferated: [], energyGot: [], diceRolled: [], dilemmas: [], crowned: [], coinsFlipped: [], crewedVehicles: [], exhaustsActivated: [], spellsCountered: [],
      // Drained here with the rest, and *after* the replacement passes above have read it: a
      // discard is a fact about a move that has already happened, and madness is the one thing
      // that asks about it.
      discarded: [],
      discardCauses: undefined,
      milled: [],
    };
    // The reflexive triggers (D948): each found on its card by key and put on the stack, targets asked.
    for (const entry of reflexive) {
      const inst = next.instances[entry.source];
      if (inst === undefined) continue;
      const triggers = scriptForCard(next.cardDefs[inst.defKey])?.triggers ?? [];
      const index = triggers.findIndex((t) => t.on.kind === 'reflexive' && t.on.key === entry.key);
      if (index < 0) continue;
      const height = next.stackOrder.length;
      next = fireTrigger(
        next, triggers[index]!, entry.source, inst, index, { kind: 'reflexive', key: entry.key },
        // The first half's subject, so "it" and "that creature" in the second mean the same thing.
        entry.controller, entry.subject, false,
      );
      // And what the first half sacrificed (D950), for "that creature's power".
      if (entry.sacrificed !== undefined && next.stackOrder.length > height) {
        const top = next.stackOrder[next.stackOrder.length - 1]!;
        next = { ...next, stackObjects: { ...next.stackObjects, [top]: { ...next.stackObjects[top]!, sacrificedStats: entry.sacrificed } } };
      }
      // And the X it paid (D1380), read by the second half as "that many" is.
      if (entry.amount !== undefined && next.stackOrder.length > height) {
        const top = next.stackOrder[next.stackOrder.length - 1]!;
        next = { ...next, stackObjects: { ...next.stackObjects, [top]: { ...next.stackObjects[top]!, eventAmount: entry.amount } } };
      }
    }
    /*
      Damage before deaths, because that is the order the two happened in: combat damage is dealt,
      and only then do state-based actions notice what it killed. Both triggers go on the stack
      together in the rules (CR 603.3b), and for one player's abilities the order within that is
      their own choice — so the engine takes the one that matches the sequence a player watched.
    */
    for (const { creature, defender, amount, planeswalker } of connected) {
      /*
        A creature that deals combat damage to the monarch hands the crown to its controller
        (CR 720.5).

        Here rather than in `dealCombatDamage`, because this is the list of damage that actually
        landed — a swing stopped by a Fog, a shield or protection raises nothing and steals nothing,
        which is what "deals damage" means. Applied before the combat-damage triggers go on the
        stack, so a card that reads the crown reads it as it is after the hit.

        Immediately rather than as a triggered ability, which is the same simplification as the
        monarch's draw: nothing here can put an ability on the stack without a card to own it, so
        the crown moves and the log says so. At a real table the trigger could be countered.
      */
      const taker = next.instances[creature]?.zoneSeat;
      if (planeswalker !== true && next.monarch !== null && defender === next.monarch && taker !== undefined
        && taker !== next.monarch && next.seats[taker]?.eliminated === false) {
        next = { ...next, monarch: taker, crowned: [...(next.crowned ?? []), taker] };
      }
      /*
        And the initiative (D1160, CR 722.4): the same hit takes it, and taking it is a venture into
        Undercity. That venture asks which room, so it goes on the stack as The Initiative's own
        "taken" trigger rather than happening here.
      */
      if (planeswalker !== true && next.initiative !== null && defender === next.initiative && taker !== undefined
        && taker !== next.initiative && next.seats[taker]?.eliminated === false) {
        next = takeInitiative(next, taker);
        const card = initiativeCard(next);
        if (card !== undefined) next = { ...next, reflexive: [...(next.reflexive ?? []), { source: card, key: 'taken', controller: taker }] };
      }
      next = raise(
        next, {
          kind: 'combat-damage', defender, ...(amount === undefined ? {} : { amount }),
          ...(planeswalker === true ? { planeswalker } : {}),
        },
        next.instances[creature]?.zoneSeat, creature,
      );
    }
    /*
      And **one** event per hit, which is a different question from the creatures that made it.

      "Whenever one or more creatures you control deal combat damage to a player" fires once however
      many of them connected — 26 legal corpus lines and 8 compilable cards, which D439 refused
      precisely because reading it off the loop above would pay a Grim Hireling per attacker. See
      the `combat-damage-dealt` event's own declaration, including why the batch is per **damaged
      player** rather than per combat.

      Grouped off `connected` rather than counted on the way through, because the key is a pair —
      whose creature, and who it hit — and a swing that splits between two opponents is two hits.
      The key is a string because that is what a `Set` can hold; the seats are read back off the
      entry rather than parsed out of it.
    */
    type Hitter = {
      readonly types: readonly string[]; readonly subtypes: readonly string[]; readonly token: boolean;
      readonly colorless: boolean; readonly faceDown: boolean; readonly keywords: readonly string[];
      readonly counters: Readonly<Record<string, number>>;
    };
    const hits = new Map<string, { readonly by: SeatIndex; readonly defender: SeatIndex; readonly hitters: readonly Hitter[] }>();
    for (const { creature, defender, planeswalker } of connected) {
      // "Deal combat damage to a player": a planeswalker hit is not one (D961).
      if (planeswalker === true) continue;
      const inst = next.instances[creature];
      const by = inst?.zoneSeat;
      if (inst === undefined || by === undefined) continue;
      // Each creature in the hit as it dealt the damage (D1201), for a watcher with a kind on it.
      const chars = characteristicsOf(next, inst);
      const line = chars.typeLine;
      const hitter: Hitter = {
        types: line.types.map((t) => t.toLowerCase()), subtypes: line.subtypes, token: inst.isToken === true,
        // And (D1914) what "colorless", "face-down", "with flying" and "with counters on them" ask.
        colorless: chars.colors.length === 0, faceDown: inst.faceDown === true,
        keywords: (['flying', 'trample'] as const).filter((k) => hasKeyword(next, inst, k)),
        counters: inst.counters,
      };
      const key = `${by}:${defender}`;
      hits.set(key, { by, defender, hitters: [...(hits.get(key)?.hitters ?? []), hitter] });
    }
    // The first hit by each seat is marked (D2297), for "to one or more players", once per step.
    const hitBy = new Set<SeatIndex>();
    for (const { by, defender, hitters } of hits.values()) {
      const firstHit = !hitBy.has(by);
      hitBy.add(by);
      next = raise(next, { kind: 'combat-damage-dealt', defender, hitters, ...(firstHit ? { firstHit: true as const } : {}) }, by);
    }
    /*
      And damage of every kind, to whatever it landed on (D566) — after the combat events above,
      which are the narrower sentences about the same hit, and before the deaths below, because the
      damage is what happened first.

      One event per landing, with one exception that is a rule rather than an economy: combat
      damage is dealt **simultaneously** (CR 510.2), so a creature blocked by three is dealt damage
      once and its enrage triggers once. `hurtInCombat` is that — keyed by the creature, and only
      ever consulted for a record stamped `combat`. The source side needs no such set: a creature
      deals its combat damage to one player in one record.

      **The `combat` test is a guard nothing reaches today**, and is said so rather than left to
      look load-bearing (D566's break run, where widening it to every record went uncaught). Two
      Shocks at one creature are two casts and two passes through here, so they were always two
      events; the test only matters for a single resolution that damages one creature **twice**,
      and no card in the pool and no effect the compiler emits does that. It stays because the
      rule is the rule, and the first such card should not have to rediscover it.
    */
    const hurtInCombat = new Set<string>();
    // Combat damage is one event per creature dealt it, so "that much" is the sum (D904).
    const combatTotal = new Map<string, number>();
    for (const record of landed) {
      if (record.to.kind === 'card' && record.combat === true) {
        combatTotal.set(record.to.id, (combatTotal.get(record.to.id) ?? 0) + record.amount);
      }
    }
    /*
      And "Whenever ~ deals damage", to anything (D904): one event per non-combat hit, and one per
      source for its combat damage, with the total, because combat damage is dealt at once.
    */
    const dealtInCombat = new Map<string, number>();
    for (const record of landed) {
      if (record.source === null || !record.sourceInPlay || record.amount <= 0) continue;
      if (record.combat === true) {
        dealtInCombat.set(record.source, (dealtInCombat.get(record.source) ?? 0) + record.amount);
        continue;
      }
      const hostedBy = record.sourceHosted ?? [];
      next = raise(next, { kind: 'deals-damage', anything: true, amount: record.amount, ...(hostedBy.length === 0 ? {} : { attachments: hostedBy }) },
        (next.vanished[record.source] ?? next.instances[record.source])?.zoneSeat, record.source);
    }
    for (const [source, amount] of dealtInCombat) {
      // What was on the source as it dealt it (D844), the union over its records in this pass.
      const hostedBy = [...new Set(landed.filter((r) => r.source === source && r.combat === true).flatMap((r) => r.sourceHosted ?? []))];
      next = raise(next, { kind: 'deals-damage', anything: true, amount, combat: true, ...(hostedBy.length === 0 ? {} : { attachments: hostedBy }) },
        (next.vanished[source] ?? next.instances[source])?.zoneSeat, source);
    }
    /*
      And "Whenever ~ deals damage to a creature" (D980): one event per creature a permanent dealt
      damage to, with the creature as `blocked` for "that creature". Combat damage is summed per
      pair, because it is dealt at once (CR 510.2); a creature that the damage killed is still the
      creature it was dealt to, so the snapshot answers whether it was one.
    */
    const toCreatures = new Map<string, { source: string; creature: string; amount: number; combat: boolean }>();
    for (const record of landed) {
      // No `sourceInPlay` or zero-amount test: every row is about its own permanent, which a spell is
      // not, and prevented damage leaves no record (D980's fault run found both unreachable).
      if (record.source === null || record.to.kind !== 'card') continue;
      const hit = next.vanished[record.to.id] ?? next.instances[record.to.id];
      if (hit === undefined || !characteristicsOf(next, hit).isCreature) continue;
      const key = record.combat === true ? `${record.source}>${record.to.id}` : `#${landed.indexOf(record)}`;
      const was = toCreatures.get(key);
      toCreatures.set(key, {
        source: record.source, creature: record.to.id, amount: (was?.amount ?? 0) + record.amount, combat: record.combat === true,
      });
    }
    for (const { source, creature, amount, combat } of toCreatures.values()) {
      next = raise(next, {
        kind: 'deals-damage', creature: true, blocked: creature, amount, ...(combat ? { combat: true } : {}),
      }, (next.vanished[source] ?? next.instances[source])?.zoneSeat, source);
    }
    /*
      And a player dealt damage by anything, a spell's included (D1115): one event per landing, with
      whose source it was. A spell's controller is its caster; a permanent's, as it dealt it.
    */
    for (const record of landed) {
      if (record.to.kind !== 'player' || record.amount <= 0) continue;
      const sourceSeat = record.controller
        ?? (record.source === null ? undefined : (next.vanished[record.source] ?? next.instances[record.source])?.zoneSeat);
      next = raise(next, {
        kind: 'player-damaged', defender: record.to.seat, amount: record.amount,
        ...(record.combat === true ? { combat: true as const } : {}),
        ...(sourceSeat === undefined ? {} : { sourceSeat }),
      }, undefined);
    }
    for (const record of landed) {
      if (record.to.kind === 'card') {
        const id = record.to.id;
        if (record.combat === true) {
          if (hurtInCombat.has(id)) continue;
          hurtInCombat.add(id);
        }
        const amount = record.combat === true ? combatTotal.get(id) ?? record.amount : record.amount;
        // What was on it (D994): the union over its records in this pass, as they were dealt.
        const hosted = [...new Set(landed.filter((r) => r.to.kind === 'card' && r.to.id === id).flatMap((r) => r.hosted ?? []))];
        next = raise(
          next, { kind: 'damaged', amount, ...(record.combat === true ? { combat: true } : {}), ...(hosted.length === 0 ? {} : { attachments: hosted }) },
          (next.vanished[id] ?? next.instances[id])?.zoneSeat, id,
        );
      } else if (record.source !== null && record.sourceInPlay) {
        /*
          A permanent's damage to a player. A spell's own damage raises nothing: "whenever ~ deals
          damage" is an ability of a permanent, and `sourceInPlay` is what says this was one.

          **An economy today, and a guard nothing reaches.** Raised for a Shock as well, the event's
          subject would be a card in a graveyard, which the watcher loop skips, and every printed
          row is about the watcher itself, its host, or a creature in *combat* — so no board can
          tell the two programs apart, and a break run will say so. It stays because it saves a
          walk of the battlefield for every burn spell the bot simulates, and because the first
          row that reads "a source you control deals damage" will need the question answered on
          purpose rather than by accident.
        */
        next = raise(
          next,
          {
            kind: 'deals-damage', defender: record.to.seat, amount: record.amount,
            ...(record.combat === true ? { combat: true } : {}),
          },
          (next.vanished[record.source] ?? next.instances[record.source])?.zoneSeat,
          record.source,
        );
      }
    }
    /*
      Draws, before the deaths and the arrivals in this pass.

      Order matters here for one reason and it is not subtle: a Chasm Skulker that draws a card as
      it dies should take its counter *before* the death trigger reads how many it has. Putting
      draws first is also the order a player watched — the card was drawn, and then whatever the
      drawing killed or made happened afterwards.

      One ability per card, which is what makes `drew` a list of entries rather than a count: three
      cards drawn is three triggers on the stack, each able to be answered on its own.
    */
    // The ordinal travels with the event, because the running total cannot tell the first card of a
    // `draw(2)` from the second by the time either trigger is matched. See the `draws` event's
    // `onNth`, and miracle's note below, which found the same thing first.
    for (const { seat, nth } of drawn) {
      next = raise(next, { kind: 'draws', nth, drawStepFirst: nth === 1 && next.step === 'draw' && next.activeSeat === seat }, seat);
    }
    /*
      Discards, and then cycling, which is a discard that was also something more (D567).

      One event per card. The actor is the seat whose hand it left — the card's owner, since a hand
      holds only its owner's cards — read off the instance because a discard has no other record of
      who made it. A card whose discard madness replaced is in exile rather than a graveyard and is
      still here: it was discarded.

      `cycles` carries the card as its subject, for the one trigger that is about the card itself.
    */
    for (const id of thrown) {
      const owner = next.instances[id]?.owner;
      // With the card as its subject (D719): Necropotence's "exile that card from your graveyard".
      // And its card types (D820), for "discards a creature card".
      const subjectTypes = parseTypeLine(next.cardDefs[next.instances[id]?.defKey ?? '']?.typeLine ?? '').types
        .map((t) => t.toLowerCase());
      const cause = thrownCauses[id];
      const opponentCaused = owner !== undefined && cause !== undefined && cause !== owner;
      if (owner !== undefined) next = raise(next, { kind: 'discards', subjectTypes, ...(opponentCaused ? { opponentCaused: true as const } : {}) }, owner, id);
    }
    // And one batch per player (D993), for "whenever you discard one or more cards".
    const discardedBy = new Map<SeatIndex, number>();
    // And each card's types (D1924), for "one or more land cards".
    const batchTypesBy = new Map<SeatIndex, (readonly string[])[]>();
    for (const id of thrown) {
      const owner = next.instances[id]?.owner;
      if (owner === undefined) continue;
      discardedBy.set(owner, (discardedBy.get(owner) ?? 0) + 1);
      batchTypesBy.set(owner, [...(batchTypesBy.get(owner) ?? []),
        parseTypeLine(next.cardDefs[next.instances[id]?.defKey ?? '']?.typeLine ?? '').types.map((t) => t.toLowerCase())]);
    }
    for (const [owner, amount] of discardedBy) next = raise(next, { kind: 'discards', batch: true, amount, batchTypes: batchTypesBy.get(owner) ?? [] }, owner);
    // And for the rest of the turn (D1702): "if you discarded a card this turn".
    if (discardedBy.size > 0) {
      const tally = { ...(next.discardedThisTurn ?? {}) };
      for (const [owner, amount] of discardedBy) tally[String(owner)] = (tally[String(owner)] ?? 0) + amount;
      next = { ...next, discardedThisTurn: tally };
    }
    for (const { card, seat } of cycledNow) next = raise(next, { kind: 'cycles' }, seat, card);
    /*
      Cards put into a graveyard from a library (D1508): one event per owner, with how many and the
      card types among them, for "whenever one or more creature cards are put into your graveyard
      from your library". The actor is the library's owner.
    */
    const milledBy = new Map<SeatIndex, { amount: number; types: Set<string> }>();
    for (const id of milledNow) {
      const inst = next.instances[id];
      if (inst === undefined) continue;
      const row = milledBy.get(inst.owner) ?? { amount: 0, types: new Set<string>() };
      row.amount += 1;
      for (const t of parseTypeLine(next.cardDefs[inst.defKey]?.typeLine ?? '').types) row.types.add(t.toLowerCase());
      milledBy.set(inst.owner, row);
    }
    for (const [owner, row] of milledBy) next = raise(next, { kind: 'milled', amount: row.amount, types: [...row.types] }, owner);
    /*
      Counters put on permanents (D633), with whose permanent it was and whether it was a creature
      read now, as the trigger sees it (CR 603.2).
    */
    // One event per graveyard, however many cards left it in this pass (D634).
    // With the card types among them and whose turn it is (D1943).
    for (const seat of [...new Set(exhumed.map((left) => left.seat))]) {
      next = raise(next, {
        kind: 'leaves-graveyard', subjectSeat: seat,
        anyCreature: exhumed.some((left) => left.seat === seat && left.creature),
        types: [...new Set(exhumed.filter((left) => left.seat === seat).flatMap((left) => left.types ?? []))],
        activeSeat: next.activeSeat,
      }, seat);
    }
    // And one event per card (D1780), for "whenever an instant or sorcery card leaves your graveyard",
    // and since D1943 for any card, "whenever a creature card leaves your graveyard".
    for (const left of exhumed) {
      next = raise(next, {
        kind: 'leaves-graveyard', subjectSeat: left.seat, single: true,
        ...(left.instantOrSorcery === true ? { instantOrSorcery: true } : {}),
        types: left.types ?? [], activeSeat: next.activeSeat,
      }, left.seat);
    }
    // "Whenever a creature you control explores" (D1119): one event per explore, wherever the creature is.
    for (const card of explorers) {
      const inst = next.instances[card] ?? next.vanished[card];
      if (inst === undefined) continue;
      next = raise(next, { kind: 'explores', subjectSeat: inst.zoneSeat }, inst.zoneSeat, card);
    }
    // "Whenever a creature you control connives" (D2120): one event per connive, wherever the creature is.
    for (const card of connivers) {
      const inst = next.instances[card] ?? next.vanished[card];
      if (inst === undefined) continue;
      next = raise(next, { kind: 'connives', subjectSeat: inst.zoneSeat }, inst.zoneSeat, card);
    }
    // "Whenever you exert a creature" (D1830): one event per exert, by the creature's controller.
    for (const card of exertedNow) {
      const inst = next.instances[card] ?? next.vanished[card];
      if (inst === undefined) continue;
      next = raise(next, { kind: 'exerts', subjectSeat: inst.zoneSeat }, inst.zoneSeat, card);
    }
    // "Whenever you proliferate", "whenever you get one or more {E}" (D1961): once per seat a pass.
    for (const seat of [...new Set(proliferatedNow)]) next = raise(next, { kind: 'proliferates' }, seat);
    for (const seat of [...new Set(energyNow)]) next = raise(next, { kind: 'energy-gained' }, seat);
    // "Whenever you roll one or more dice" (D1978): once per seat a pass.
    for (const seat of [...new Set(diceNow)]) next = raise(next, { kind: 'dice-rolled' }, seat);
    // "Whenever you face a dilemma" (D1980).
    for (const seat of [...new Set(dilemmasNow)]) next = raise(next, { kind: 'dilemma' }, seat);
    // "Whenever you / an opponent becomes the monarch" (D1981), in the order crowned.
    for (const seat of crownedNow) next = raise(next, { kind: 'becomes-monarch' }, seat);
    // "Whenever you win / lose a coin flip" (D1982): one event per flip, in the order flipped.
    for (const { seat, won } of flipsNow) next = raise(next, { kind: 'coin-flip', won }, seat);
    // "Whenever you activate an exhaust ability" (D1990): one per activation.
    for (const seat of exhaustsNow) next = raise(next, { kind: 'exhaust-activated' }, seat);
    // A spell its caster cast, countered (D2237).
    for (const seat of counteredNow) next = raise(next, { kind: 'spell-countered' }, seat);
    // "Whenever ~ crews a Vehicle" (D1983): about the crewer, carrying the Vehicle for "that Vehicle".
    for (const { crewer, vehicle } of crewsNow) {
      const inst = next.instances[crewer];
      if (inst === undefined) continue;
      next = raise(next, { kind: 'crews', vehicle }, inst.zoneSeat, crewer);
    }
    for (const { card, level } of levelled) {
      const inst = next.instances[card];
      if (inst === undefined || inst.zone !== 'battlefield') continue;
      next = raise(next, { kind: 'class-level', level }, inst.zoneSeat, card);
    }
    for (const { card, counter, by, amount, total } of countered) {
      const inst = next.instances[card];
      if (inst === undefined || inst.zone !== 'battlefield') continue;
      const ch = characteristicsOf(next, inst);
      // Who put them (D1300): recorded where they were put; the permanent's controller otherwise.
      next = raise(next, {
        kind: 'counters-put', counter, subjectSeat: inst.zoneSeat,
        subjectIsCreature: ch.isCreature,
        subjectIsPlaneswalker: hasType(ch.typeLine, 'planeswalker'),
        subjectSubtypes: ch.typeLine.subtypes,
        ...(amount === undefined ? {} : { amount }),
        ...(total === undefined ? {} : { total }),
      }, by ?? inst.zoneSeat, card);
      // And for the rest of the turn (D1703): "if you put a counter on a creature this turn".
      const putter = by ?? inst.zoneSeat;
      if (ch.isCreature && !(next.counteredCreatureThisTurn ?? []).includes(putter)) {
        next = { ...next, counteredCreatureThisTurn: [...(next.counteredCreatureThisTurn ?? []), putter] };
      }
    }
    /*
      And sacrifices (D570), before the deaths below: the sacrifice is the act and the death is
      what it did, and for one controller's triggers the order they go on the stack in is the order
      a player watched. Both are raised for a sacrificed creature, each to the triggers that ask.
    */
    for (const { card, seat } of givenUp) next = raise(next, { kind: 'sacrifices' }, seat, card);
    /*
      And miracle, which is not a trigger at all — it is an offer, on the card that was drawn.

      Here because this is where the engine knows a card was *drawn* rather than put into a hand,
      and after the draw triggers because that is the order on the stack a player would see: the
      Chasm Skulker takes its counter, and then you are asked about the card. The condition is
      read off the entry's own `nth` rather than off `cardsDrawnThisTurn`, which by now has counted
      every card of a `draw(2)` and could not tell the first from the second.

      Only the first card, only while it is still in the hand it arrived in, and only one at a time:
      `pendingOfferedCast` holds one offer, so a turn that somehow drew two miracle cards first
      offers the earlier one — which is the right one, and the later card is an ordinary card in
      hand. Nothing in this pool can draw two first cards.
    */
    if (next.pendingOfferedCast === null) {
      for (const { card, nth } of drawn) {
        if (nth !== 1) continue;
        const inst = next.instances[card];
        if (inst === undefined || inst.zone !== 'hand') continue;
        const cost = scriptForCard(next.cardDefs[inst.defKey])?.miracle?.cost;
        if (cost === undefined) continue;
        next = miracleOffer(next, card, cost);
        break;
      }
    }
    for (const id of dead) {
      // The attachments travel with the event, not looked up from a board that has already let go
      // of them. An absent list and an empty one mean the same thing to the matcher, so the field
      // is only written when there was something on the creature.
      const were = detached[id];
      next = raise(
        next,
        {
          kind: 'dies', ...(were === undefined || were.length === 0 ? {} : { attachments: were }),
          // What died with it (D1113, CR 603.10a): each still sees this death.
          ...(dead.length > 1 ? { alongside: dead.filter((other) => other !== id) } : {}),
        },
        // The seat that controlled it as it died (D2024, CR 608.2h), not the graveyard it went to,
        // which is its owner's: they differ for a stolen creature.
        next.lastKnown?.[id]?.controller ?? next.instances[id]?.zoneSeat,
        id,
      );
    }
    // Leaving comes after dying, so a card that does both raises the narrower event first and its
    // death trigger goes on the stack under the leave trigger — which is the order the rules put
    // them in for one event raising two abilities of the same controller.
    /*
      And the batch (D1000): "whenever one or more creatures die", once for every creature that died
      in this pass, each read as it last was.
    */
    const diedCreatures = dead.flatMap((id) => {
      const was = next.vanished[id] ?? next.instances[id];
      if (was === undefined) return [];
      const ch = characteristicsOf(next, was);
      if (!ch.isCreature) return [];
      return [{ id, seat: was.zoneSeat, token: was.isToken === true, types: ch.typeLine.types.map((t) => t.toLowerCase()) }];
    });
    if (diedCreatures.length > 0) next = raise(next, { kind: 'creatures-died', died: diedCreatures }, undefined);
    // Whether it died (D1121), for "leaves the battlefield without dying".
    // And where it went and whose it is (D2007), for "is returned to your hand".
    for (const id of gone) {
      const now = next.instances[id];
      next = raise(next, {
        kind: 'leaves', died: dead.includes(id),
        wentToHand: now?.zone === 'hand', ...(now === undefined ? {} : { subjectOwner: now.owner }),
      }, now?.zoneSeat, id);
    }
    /*
      And the batch (D2070): "whenever one or more … leave the battlefield", once for everything
      that left in this pass, each read as it last was on the battlefield, with who controlled it
      and whether it died.
    */
    const leftPermanents = gone.flatMap((id) => {
      const was = next.vanished[id] ?? next.instances[id];
      if (was === undefined) return [];
      const ch = characteristicsOf(next, was);
      return [{
        id, seat: next.lastKnown?.[id]?.controller ?? was.zoneSeat, token: was.isToken === true,
        types: ch.typeLine.types.map((t) => t.toLowerCase()), died: dead.includes(id),
      }];
    });
    if (leftPermanents.length > 0) next = raise(next, { kind: 'permanents-left', left: leftPermanents }, undefined);
    /*
      And the card arriving in a graveyard, which is a different event from the death that often
      caused it and is raised after it.

      After, because a creature destroyed in combat is both at once and the narrower, older event
      should be the one underneath on the stack: a Blood Artist's drain goes on first and a Planar
      Void's exile on top of it, which is the order a player watching the table would describe.
      It also means the card is still in the graveyard when the death trigger resolves, which is
      what the rules say about a card that is exiled by something else's trigger afterwards.
    */
    // Which of them came from the battlefield, for "put into a graveyard **from the
    // battlefield**" (D569). `dead` is exactly that list: a permanent that moved from the
    // battlefield to a graveyard, whatever kind of permanent it was.
    const fromPlay = new Set(dead);
    const milledFrom = new Set(milledNow);
    for (const id of buried) {
      next = raise(
        next,
        {
          kind: 'to-graveyard',
          ...(fromPlay.has(id) ? { cameFrom: 'battlefield' as const }
            // Milled (D1786): Narcomoeba's "from your library".
            : milledFrom.has(id) ? { cameFrom: 'library' as const } : {}),
        },
        next.instances[id]?.zoneSeat, id,
      );
    }
    // And once per graveyard (D841), for "one or more cards are put into your graveyard".
    const byGraveyard = new Map<SeatIndex, string[][]>();
    for (const id of buried) {
      const inst = next.instances[id];
      if (inst === undefined || inst.zone !== 'graveyard') continue;
      const types = parseTypeLine(next.cardDefs[inst.defKey]?.typeLine ?? '').types.map((t) => t.toLowerCase());
      byGraveyard.set(inst.zoneSeat, [...(byGraveyard.get(inst.zoneSeat) ?? []), types]);
    }
    for (const [seat, batchTypes] of byGraveyard) {
      next = raise(next, { kind: 'to-graveyard', batch: true, batchTypes, subjectSeat: seat }, seat);
    }
    /*
      And the exiles, after the graveyards for the same reason the graveyards come after the deaths:
      a card that was destroyed and then exiled by something else did both, and the earlier event
      belongs underneath on the stack.

      The event carries the three facts the move destroyed rather than letting `raise` read them off
      a card sitting in exile — see `ExiledCard`. `actor` is the seat that controlled it as it left,
      which is what makes "a creature **you** control" answerable: for every other event in this
      loop that argument is the seat the subject belonged to, and this is the same question asked
      before the zone change rather than after it.
    */
    for (const { types, subtypes, controller, colors, manaValue } of copies) {
      /*
        Raised as a `spell-cast` carrying `how: 'copied'` rather than as an event of its own.

        One event with a discriminator, because a card that watches both reads them as one thing —
        magecraft is a single triggered ability printed "cast **or** copy", and two events would
        make it two abilities on the stack for a card that has one. Everything that must *not* see
        a copy — storm, cascade, prowess, a Chalice of the Void — gets that for free from the
        matcher's default of `cast`.

        No `object`: the copy is a stack object with no card, and by the time this ability resolves
        it has resolved or been countered. Nothing printed with magecraft asks which spell it was.
      */
      next = raise(next, {
        kind: 'spell-cast', how: 'copied', types, subtypes, colors, manaValue,
      }, controller);
    }
    /*
      And the transforms, raised after the copies and before the arrivals for no reason beyond
      reading order: nothing in the pool watches two of these at once, and a permanent that
      transformed did not enter, die, leave or reach a graveyard.
    */
    for (const id of turned) {
      if (next.instances[id]?.zone !== 'battlefield') continue;
      next = raise(next, { kind: 'transformed' }, next.instances[id]?.zoneSeat, id);
    }
    // An attachment's own "becomes unattached from a permanent" (D1802), the permanent as its object.
    for (const { attachment, from } of unattachedNow) {
      if (next.instances[attachment] === undefined) continue;
      next = raise(next, { kind: 'unattached', object: from }, next.instances[attachment]?.zoneSeat, attachment);
    }
    // Phasing (D1029): each permanent's own trigger, in the order it happened.
    for (const { id, dir } of phasedNow) {
      if (next.instances[id] === undefined) continue;
      next = raise(next, { kind: dir === 'in' ? 'phases-in' : 'phases-out' }, next.instances[id]?.zoneSeat, id);
    }
    for (const { card, from, controller, wasCreature } of banished) {
      next = raise(
        next,
        { kind: 'to-exile', cameFrom: from, subjectSeat: controller, subjectIsCreature: wasCreature },
        controller,
        card,
      );
    }
    for (const id of arrived) {
      const arrival = next.instances[id];
      // An emblem (D734): its statics, and nothing else an arrival on the battlefield gets.
      if (arrival?.zone === 'command' && arrival.emblem === true) {
        if (!next.effects.some((effect) => effect.source === id)) {
          next = applyStatics(next, id, arrival.zoneSeat, scriptForCard(next.cardDefs[arrival.defKey]));
        }
        continue;
      }
      if (arrival?.zone !== 'battlefield') continue;
      // Counted by kind for "… entered the battlefield under your control this turn" (D1424).
      {
        const ch = characteristicsOf(next, arrival);
        const kinds = [
          ...(hasType(ch.typeLine, 'land') ? ['land'] : ['nonland']),
          ...(ch.isCreature ? ['creature'] : []),
          ...(hasType(ch.typeLine, 'artifact') ? ['artifact'] : []),
          // And planeswalkers and enchantments (D1704): "if a planeswalker entered the battlefield under your control this turn".
          ...(hasType(ch.typeLine, 'planeswalker') ? ['planeswalker'] : []),
          ...(hasType(ch.typeLine, 'enchantment') ? ['enchantment'] : []),
        ];
        const tally = { ...(next.enteredThisTurn ?? {}) };
        for (const kind of kinds) tally[`${arrival.zoneSeat}:${kind}`] = (tally[`${arrival.zoneSeat}:${kind}`] ?? 0) + 1;
        next = { ...next, enteredThisTurn: tally };
      }
      /*
        "Enters the battlefield tapped" is a replacement effect (CR 614.1c), not a trigger: the
        land was never untapped, so nobody could have tapped it for mana in between. Applied here,
        before the entry trigger is raised, which is as close to "never untapped" as a state the
        engine computes in one action can be — and the only way to be closer is a replacement
        layer the rest of the engine has no use for yet.
      */
      // A face-down permanent has no abilities, so it has no replacement effect either: a morph
      // of a card that would enter tapped does not, because nothing on it says so (CR 707.2).
      const arrivalScript = isFaceDownPermanent(arrival) ? undefined
        // `scriptForCard`: a derived land that says "enters tapped" has to arrive tapped, or the
        // one line of text this module reads off a dual land would be the one it ignored.
        : scriptForCard(next.cardDefs[arrival.defKey]);
      if (!arrival.tapped && arrivalScript?.entersTapped === true) {
        next = withInstance(next, id, { tapped: true });
      }
      // "Enters prepared" (D978), by the same replacement and at the same moment.
      if (arrivalScript?.entersPrepared === true && next.instances[id]?.prepared !== true) {
        next = withInstance(next, id, { prepared: true });
      }
      /*
        The conditional form (D587): "enters tapped unless you control a Mountain or a Plains".
        Asked here, of the board it is arriving on, by the same replacement and at the same moment.
      */
      // An opponent's "creatures your opponents control enter tapped" (D787), by the same replacement.
      if (next.instances[id]?.tapped !== true && entersTappedByOpponents(next, next.instances[id]!)) {
        next = withInstance(next, id, { tapped: true });
      }
      const unless = arrivalScript?.entersUntappedIf;
      if (unless !== undefined && next.instances[id]?.tapped !== true
        && !unless.test(next, arrival.zoneSeat, id)) {
        next = withInstance(next, id, { tapped: true });
      }
      /*
        A shock land: untapped only if its life was paid as it was played, which the land play marks
        and this clears. Any other arrival was not a land play and enters tapped — see the field.
      */
      if (arrivalScript?.payLifeToEnterUntapped !== undefined) {
        const paid = next.instances[id]?.paidToEnterUntapped === true;
        if (paid) {
          const { paidToEnterUntapped: _read, ...rest } = next.instances[id]!;
          next = { ...next, instances: { ...next.instances, [id]: rest } };
        } else if (next.instances[id]?.tapped !== true) {
          next = withInstance(next, id, { tapped: true });
        }
      }
      /*
        "Lands you control enter untapped" (D1604, `CardScript.ownEnterUntapped`): last, as the
        arriving land's controller orders the replacements (CR 616.1), so it wins over the land's
        own "enters tapped", a shock land's unpaid life and an opponent's "enter tapped".
      */
      if (next.instances[id]?.tapped === true && entersUntappedByOwn(next, next.instances[id]!)) {
        next = withInstance(next, id, { tapped: false });
      }
      /*
        And its own static abilities, here rather than where the spell resolved.

        This used to live in the resolution of a permanent *spell*, which meant a permanent that
        arrived any other way had none of its printed statics: a reanimated Fog Bank prevented no
        damage, a Juggernaut put onto the battlefield by an effect did not have to attack, and a
        card moved onto the battlefield by hand — which is how every test builds a board — simply
        had no abilities. The trap caught three cards in a row before it was read as a bug.

        Arrivals are detected here, which makes this the one place that sees *every* way onto the
        battlefield. Installed before the entry trigger, like "enters tapped", because a static is
        true from the moment the permanent is there and a trigger may ask about it.

        Guarded on having no effect of its own already, which is what keeps it from doubling up on
        the aura effect a resolving aura installs with its own id as the source.
      */
      /*
        A permanent that chooses as it enters but arrived **without being cast** — reanimated,
        flickered, put onto the battlefield by an effect — was asked nothing by a resolving spell,
        and the rules still give its controller the choice (CR 614.12). The engine answers it with
        the card's own `best`, the answer the bot would give; recorded under D641 and named in the
        player guide. A cast one already has its answer and keeps it.
      */
      if ((arrivalScript?.entersChoice === 'creature-type' || arrivalScript?.entersChoice === 'color'
        || arrivalScript?.entersChoice === 'card-name' || arrivalScript?.entersChoice === 'number'
        || arrivalScript?.entersChoice === 'opponent')
        && next.instances[id]?.chosen === undefined) {
        const spec = arrivalScript.decisions
          ?.flatMap((d) => (typeof d === 'function' ? [] : [d])).find(isChoiceDecision);
        const word = spec === undefined ? undefined
          : spec.best?.(next, arrival.zoneSeat) ?? (spec.optionsFor?.(next, arrival.zoneSeat) ?? spec.options)[0];
        const chosen = word === undefined ? undefined : chosenRecord(arrivalScript.entersChoice, word, next, arrival.zoneSeat);
        if (chosen !== undefined) next = withInstance(next, id, { chosen });
      }
      // Its own statics, once (D1832): an Aura's grant to its host, installed as it resolved, is not one.
      if (!next.effects.some((effect) => effect.source === id && effect.fromStatic === true)) {
        next = applyStatics(next, id, arrival.zoneSeat, arrivalScript);
      }
      // Where it came from (D2040): a graveyard, and whose. `before` is the state the action began
      // from, and a card keeps its id from zone to zone.
      const left = before.instances[id];
      next = raise(next, {
        kind: 'etb', ...(left?.zone === 'graveyard' ? { enteredFromGraveyard: left.zoneSeat } : {}),
      }, next.instances[id]?.zoneSeat, id);
      /*
        And a Saga's first lore counter, which is why it does something the turn it is cast
        (CR 714.2a).

        A replacement effect on the arrival rather than a chapter of its own, and placed here for
        the same reason "enters tapped" is: this loop is the one place that sees *every* way onto
        the battlefield, so a Saga reanimated or put there by an effect still starts counting.

        Guarded on having no counter yet, which is what stops a Saga that arrives, leaves and comes
        back from skipping chapter I — a returning Saga is a new object with no counters, and this
        reads the board rather than remembering.
      */
      if (sagaChapters(scriptForCard(next.cardDefs[arrival.defKey])) > 0
        && (next.instances[id]?.counters['lore'] ?? 0) === 0) {
        next = addLore(next, id, 1);
      }
      /*
        And the echo a permanent owes in its controller's next upkeep (CR 702.29b).

        Here for the reason the lore counter is: this loop is the one place that sees every way onto
        the battlefield, so an echo creature reanimated or put there by an effect owes its echo
        exactly as one that was cast does.

        A flag rather than a sum over `enteredTurn`, because the rule is "since your last upkeep"
        and that is not "this turn or last turn" in a pod: a creature that entered during an
        opponent's turn has had no upkeep of its controller's in between, and one that entered three
        opponents ago has had none either. See `CardInstance.echoDue`.
      */
      if (arrivalScript?.echo !== undefined && next.instances[id] !== undefined) {
        next = withInstance(next, id, { echoDue: true });
      }
    }
    /*
      And the batch (D1108): "whenever one or more creatures you control enter", once for everything
      that arrived on the battlefield in this pass, each read as it now is.
    */
    const enteredBatch = arrived.flatMap((id) => {
      const now = next.instances[id];
      if (now === undefined || now.zone !== 'battlefield') return [];
      const ch = characteristicsOf(next, now);
      return [{
        id, seat: now.zoneSeat, token: now.isToken === true, types: ch.typeLine.types.map((t) => t.toLowerCase()),
        subtypes: ch.typeLine.subtypes.map((t) => t.toLowerCase()), power: ch.power,
        manaValue: next.cardDefs[now.defKey]?.cmc ?? 0,
      }];
    });
    if (enteredBatch.length > 0) next = raise(next, { kind: 'permanents-entered', what: 'permanent', entered: enteredBatch }, undefined);
    next = stateBasedActions(next);
  }
  /*
    Permanents that became tapped, found by comparing rather than announced by whatever tapped
    them — the same way deaths and arrivals are found, and for the same reason.

    "Whenever ~ becomes tapped" has to fire whether the permanent was tapped for mana, tapped by an
    Icy Manipulator or tapped by attacking, and none of those three paths should have to know the
    event exists. A mana ability does not use the stack (CR 605.3a) but a triggered ability that
    triggers off one does, which is exactly what a City of Brass is.

    A permanent that *entered* tapped did not become tapped, and the comparison gets that for free:
    it was not on the battlefield in `before` at all.
  */
  for (const key of Object.keys(next.zones)) {
    if (!key.endsWith(':battlefield')) continue;
    for (const id of next.zones[key] ?? []) {
      const now = next.instances[id];
      const was = before.instances[id];
      // And the other way (D1124): a permanent that was tapped on the battlefield and is not now.
      if (now !== undefined && !now.tapped && was !== undefined && was.tapped && was.zone === 'battlefield') {
        next = raise(next, { kind: 'becomes-untapped' }, now.zoneSeat, id);
        continue;
      }
      if (now === undefined || !now.tapped) continue;
      if (was === undefined || was.tapped || was.zone !== 'battlefield') continue;
      // With what is attached to it (D994), for "whenever enchanted creature becomes tapped".
      const hosted = Object.values(next.instances).filter((other) => other.zone === 'battlefield' && other.attachedTo === id).map((other) => other.id);
      // And whether it tapped by being declared as an attacker (D1121), for Verity Circle's "if it
      // isn't being declared as an attacker".
      const declaredAttacking = next.combat.attacks.some((a) => a.attacker === id)
        && !before.combat.attacks.some((a) => a.attacker === id);
      next = raise(next, {
        kind: 'becomes-tapped', declaredAttacking, ...(hosted.length === 0 ? {} : { attachments: hosted }),
        // For mana (D1915): a mana ability's tap or the auto-tapper's.
        ...((next.tappedForMana ?? []).includes(id) ? { tappedForMana: true } : {}),
      }, now.zoneSeat, id);
    }
  }
  if (next.tappedForMana !== undefined) next = { ...next, tappedForMana: undefined };
  for (const seat of next.seats) {
    const was = before.seats[seat.index];
    if (was === undefined || seat.eliminated) continue;
    // With how much (D785), for "that much": what this pass added to the turn's record of gains.
    if (seat.life > was.life) {
      const key = String(seat.index);
      const recorded = (next.lifeGainedThisTurn?.[key] ?? 0) - (before.lifeGainedThisTurn?.[key] ?? 0);
      next = raise(next, { kind: 'life-gained', amount: recorded > 0 ? recorded : seat.life - was.life }, seat.index);
    }
  }
  // And life lost (D999), with how much: what this pass added to the turn's record of it.
  for (const seat of next.seats) {
    if (seat.eliminated) continue;
    const key = String(seat.index);
    const lost = (next.lifeLostThisTurn?.[key] ?? 0) - (before.lifeLostThisTurn?.[key] ?? 0);
    if (lost > 0) next = raise(next, { kind: 'life-lost', amount: lost }, seat.index);
  }
  // And each time the Ring tempted a seat (D1145): see `temptWithRing`.
  for (const seat of next.seats) {
    const key = String(seat.index);
    const times = (next.ring?.[key]?.tempted ?? 0) - (before.ring?.[key]?.tempted ?? 0);
    for (let i = 0; i < times; i++) next = raise(next, { kind: 'ring-tempted' }, seat.index);
  }
  // And each dungeon a seat completed (D1164): see \`completeDungeon\`.
  for (const seat of next.seats) {
    const key = String(seat.index);
    const done = (next.dungeonsCompleted?.[key]?.length ?? 0) - (before.dungeonsCompleted?.[key]?.length ?? 0);
    for (let i = 0; i < done; i++) next = raise(next, { kind: 'dungeon-completed' }, seat.index);
  }
  /*
    State triggers (D1004, CR 603.8), asked after everything else this pass raised: each permanent
    carrying one is offered a \`state\` event, and \`fireTrigger\` asks whether the state holds and
    whether the ability is already on the stack.
  */
  for (const key of Object.keys(next.zones)) {
    if (!key.endsWith(':battlefield')) continue;
    for (const id of next.zones[key] ?? []) {
      if (!(scriptOf(next, id)?.triggers ?? []).some((t) => t.on.kind === 'state')) continue;
      next = raise(next, { kind: 'state' }, next.instances[id]?.zoneSeat, id);
    }
  }
  /*
    And the tokens that stopped existing are now finished with: their triggers are on the stack, so
    nothing needs their last state any more. Cleared here rather than left to grow, for the reason
    `died` and `left` are drained — a transient list that nobody empties is a memory leak with a
    game attached. An ability still resolving reads its source from the stack object, not from here.
  */
  /*
    And a permanent that left the battlefield stops being in anything's locked scope, because the
    thing that comes back is **a new object** (CR 400.7, #283, D304).

    Cloudshift is the card that makes this visible, and Verdant Guard runs it alongside Giant
    Growth: pump a Grizzly Bears to 5/5, blink it, and it used to come back **still 5/5**. A
    continuous effect applies to the object it was locked onto, and exiling a creature ends that
    object — so the 2/2 that returns is not the thing the Giant Growth was pumping. The engine
    reuses the instance id across a zone change, so an effect scoped to `{ kind: 'cards', ids }`
    found it again on the other side.

    **Here rather than in `relocate`, and the ordering is the reason — but the ordering is not
    currently observable, which is worth saying plainly rather than implying a reader that does not
    exist.** A leave-the-battlefield trigger is entitled to the game state as it was *before* the
    event (CR 608.2h), and that is what `vanished` is for; asking such a snapshot for a creature's
    **power** would consult `state.effects` by id, so stripping the effect at the moment the card
    moved would answer with the *unpumped* number. No card in this pool asks: the one script that
    reads a `vanished` instance at all is unearth's leave-replacement, and it reads a **counter**,
    which lives on the snapshot itself and never went through `effects`. So today either placement
    gives the same answers. This one is placed where it cannot go wrong later — by the time this line
    runs the triggers are on the stack and nothing needs the old state, which is already the
    invariant the `vanished` clear below relies on, so the two belong together.

    An id is taken **out of** a multi-card scope rather than the effect being dropped, because one
    creature leaving an Overrun does not un-pump the others; the effect goes only when its last
    subject has gone. Effects *sourced* from the departing card are a different question and have
    their own answer in `removeEffectsFrom`, which is what an Aura leaving uses.
  */
  const gone = new Set(Object.keys(next.vanished));
  if (gone.size > 0) {
    const effects = next.effects.flatMap((effect) => {
      if (effect.scope.kind !== 'cards') return [effect];
      const kept = effect.scope.ids.filter((id) => !gone.has(id));
      if (kept.length === effect.scope.ids.length) return [effect];
      return kept.length === 0 ? [] : [{ ...effect, scope: { ...effect.scope, ids: kept } }];
    });
    if (effects.length !== next.effects.length
      || effects.some((effect, i) => effect !== next.effects[i])) {
      next = { ...next, effects };
    }
  }
  if (Object.keys(next.vanished).length > 0) next = { ...next, vanished: {} };
  // And the last known information with it (D1440): its events have all been raised.
  if (next.lastKnown !== undefined) {
    const { lastKnown: _raised, ...rest } = next;
    next = rest;
  }
  next = stateBasedActions(settleOffer(settlePayment(next)));
  /*
    And a dredge raised in this pass takes priority away, which `resetPriority` cannot do for it.

    Every other question is set by an action that ends in `resetPriority(settle(...))`, so the
    guard there is enough. A dredge is raised by the *draw step*, whose caller runs `advanceStep`
    first — and `advanceStep` hands priority out on its way through, before this function has seen
    the owed draw at all. So the invariant is restored here: nobody holds priority while the
    question stands.
  */
  if (next.pendingDredge !== null && next.priority !== null) {
    next = { ...next, priority: null, passed: [] };
  }
  return next;
}

/**
 * A ward nobody can pay is not a question (CR 702.21b).
 *
 * `wardAsks` sets the question and this answers the half of it that is not a choice: a player who
 * cannot produce the ward cost has one outcome available, and offering it as a button would be the
 * stuck-table bug the trigger-with-no-legal-targets rule exists to prevent. The check is here
 * rather than in `effects.ts` because "can this be afforded" is answered from `manaSources`, which
 * lives above that module — and nothing can change between the two points, because nobody holds
 * priority while a ward is outstanding.
 *
 * It is `canAfford` and not a second opinion about the pool, for the reason `legalActions` is: two
 * answers to "can this be paid" is how a table comes to offer a payment the engine then refuses.
 */
/**
 * Takes back an offered cast whose cost nobody can pay, because that is not a choice (CR 601.2h).
 *
 * The same rule as `settlePayment` below and for the same reason: a prompt with one button is
 * noise, and worse than noise here — a madness card offered to a player with no red mana would stop
 * the table to ask a question whose only answer is "no". So the engine answers it, and the card
 * finishes the move the replacement interrupted.
 *
 * Only an offer **with a cost**. Cascade's offer is free, so there is always something to decide.
 */
function settleOffer(state: GameState): GameState {
  const offer = state.pendingOfferedCast;
  if (offer === null) return state;
  /*
    And a **mandatory** offer with no legal way to take it, which is the one case where "there is
    nothing to decide" is not about mana (CR 702.62c).

    Suspend's cast cannot be declined, so an offer the seat cannot act on would be a table that has
    stopped for good: `legalActions` gives that seat the casts and no pass, and if there are no
    casts there is no move at all. Which is also exactly the rule — a suspended Rift Bolt with
    nothing to point at "remains exiled" — so the engine answers the question itself and says so.
    The card keeps the empty exile it is already in, because its time counters are gone and nothing
    offers it again.
  */
  if (offer.mandatory === true) {
    if (legalActions(state, offer.seat).plays.some((play) => play.offered === true)) return state;
    const name = state.cardDefs[state.instances[offer.card]?.defKey ?? '']?.name ?? 'a card';
    return {
      ...state,
      pendingOfferedCast: null,
      replacements: [...state.replacements, `${name} cannot be cast, so it remains exiled`],
    };
  }
  if (offer.cost === undefined || offer.cost === '') return state;
  const cost = parseManaCost(offer.cost);
  if (cost.unsupported === undefined
    && canAfford(poolOf(state, offer.seat), cost, manaSources(state, offer.seat))) return state;
  const named = state.cardDefs[state.instances[offer.card]?.defKey ?? '']?.name ?? 'a card';
  // Said in words through the channel the replacements use, because nothing was shown and nothing
  // was pressed: without a note the card simply turns up in a graveyard.
  const note = `${named}: ${offer.cost} could not be paid, so it is not cast`;
  let next: GameState = {
    ...state, pendingOfferedCast: null, replacements: [...state.replacements, note],
  };
  // And a miracle card nobody can pay for stays in the hand it was drawn into, which is the one
  // disposition that is not a move. See `pendingOfferedCast.stays`.
  if (offer.stays !== true && offer.toGraveyard === true) {
    const card = next.instances[offer.card];
    if (card !== undefined) next = relocate(next, card, 'graveyard', card.owner, 'bottom');
  }
  // Not cast, so what the card says then (D1919).
  return declinedOffer(next, offer.seat, offer.source, offer.ifDeclined);
}

function settlePayment(state: GameState): GameState {
  const pending = state.pendingPayment;
  if (pending === null) return state;
  const cost = parseManaCost(pending.cost);
  /*
    Life is affordable by the rule every other life cost here uses (`AbilityCost.life`, morph):
    refused at exactly the life that would end the game. Whether a payment *equal* to the life
    total is legal is one question for all of them, and it is task #411's rather than this line's —
    a ward that answered it differently from a painland would be two rules for one cost.
  */
  const lifeOwed = pending.life ?? 0;
  const lifeIsThere = lifeOwed === 0 || (state.seats[pending.seat]?.life ?? 0) > lifeOwed;
  // And the cards, for a discard (D1327): a hand too small cannot pay.
  const cardsAreThere = (pending.discard ?? 0) <= listAt(state, zoneKey(pending.seat, 'hand')).length;
  // And the permanents, for a sacrifice (D1476): too few that can pay cannot pay.
  const fodderIsThere = pending.sacrifice === undefined
    || sacrificeOptions(state, pending.seat, '', pending.sacrifice.cost).length >= pending.sacrifice.count;
  if (lifeIsThere && cardsAreThere && fodderIsThere
    && canAfford(poolOf(state, pending.seat), cost, manaSources(state, pending.seat))) return state;
  /*
    And said in words, through the channel a replacement effect uses.

    This is the one path where a spell is answered without anybody pressing anything: no prompt was
    shown, because there was only one outcome, so without a note the player's removal simply
    vanishes off the stack. "A card the player cannot see working" is the same bug the replacement
    notes exist for, and the same fix.
  */
  /*
    The words come from whoever raised the payment (D489). They were built here while ward was the
    only raiser, and hard-coding "ward" in a shared path was a latent lie the moment a second kind
    of payment existed — "Abstruse Interference: ward {1} was not paid" names a keyword the card
    does not have. See `pendingPayment.unpaidNote`.
  */
  return counterSpell(
    {
      ...state,
      pendingPayment: null,
      replacements: [...state.replacements, pending.unpaidNote],
    },
    pending.counters,
    /*
      And the rider travels here too (D545). **This is the path that matters most**, and the one a
      test found: nobody is asked when the cost is simply unaffordable, so a Spell Shrivel aimed at
      a player who has tapped out never reaches `settlePayment`'s declining branch at all. The flag
      was carried on `pendingPayment` and read in the other place first, and the spell still went to
      the graveyard — because the common case of the card goes through here.
    */
    { exile: pending.exileWhenCountered === true },
  );
}

// ── Casting, activating, resolving ───────────────────────────────────────────────────────────────


/**
 * Taps the chosen permanents and puts their mana in the pool.
 *
 * The life a painland charges is paid here, as the tap happens, because that is what it is: a cost
 * of the mana ability, not an effect of it (CR 118.4, CR 605.1a). Nothing goes on the stack and
 * nothing can be done about it — unlike City of Brass, whose damage is a trigger `settle` raises
 * off the tap itself and which therefore resolves like anything else.
 */
/**
 * The effect of the {T} mana ability that makes exactly `types` on this permanent (D1926), or
 * `undefined` when none does or one that does has no effect. Its own abilities and the ones an
 * effect handed it, as `manaSources` lists them.
 */
function tapRider(state: GameState, id: string, types: readonly ManaType[]): EffectFn | undefined {
  const inst = state.instances[id];
  if (inst === undefined || types.length === 0) return undefined;
  const abilities: readonly AbilityDef[] = [
    ...(scriptOf(state, id)?.abilities ?? []),
    ...grantedAbilitiesOn(state, inst).flatMap((ref) => {
      const ability = grantedAbilityFor(state, ref);
      return ability === undefined ? [] : [ability];
    }),
  ];
  const wanted = [...types].sort().join('');
  const making = abilities.filter((ability) => (ability.cost.tap === true || ability.cost.sacrificeSelf === true)
    && ability.cost.mana === undefined && ability.producesFromBoard === undefined && ability.producesTimes === undefined
    && [...(ability.produces ?? [])].sort().join('') === wanted);
  if (making.length === 0 || making.some((ability) => ability.effect === undefined)) return undefined;
  return making[0]!.effect;
}

function tapSources(state: GameState, seat: SeatIndex, picks: readonly ManaPick[]): GameState {
  let next = state;
  // Restricted mana from the pool (D1397): spent rather than tapped, and taken out of `boundMana`.
  const bound = new Set<number>();
  for (const pick of picks) {
    if (pick.key.startsWith(BOUND_MANA_KEY)) {
      bound.add(Number(pick.key.slice(BOUND_MANA_KEY.length)));
      for (const type of pick.types) next = setPool(next, seat, addMana(poolOf(next, seat), type, 1));
      continue;
    }
    /*
      A consumed source is **sacrificed** rather than tapped, which is its printed cost: a Treasure
      says "{T}, Sacrifice this artifact: add one mana of any color", and the sacrifice is the half
      that matters because the permanent does not come back next untap step.

      Tapped as well as sacrificed, in that order, so the two facts are both true of the object that
      left: `{T}` is part of the cost, a tapped Treasure cannot pay it, and anything watching the
      tap sees one. The sacrifice goes through `relocate` for the reason every other sacrifice does
      — a token put into a graveyard ceases to exist there, and that is one rule in one place.
    */
    next = withInstance(next, pick.key, { tapped: true });
    // Tapped for mana (D1915), for Manabarbs.
    next = { ...next, tappedForMana: [...(next.tappedForMana ?? []), pick.key] };
    /*
      And the rest of the mana ability that made this mana (D1926, CR 605.1a): a pain land's "deals 1
      damage to you", The Great Henge's life, the depletion-free duals' "doesn't untap". The pick says
      which permanent and which mana, not which ability, so the ability is the {T} mana ability that
      makes exactly that mana, and one with nothing more to do wins over one with an effect: a pain
      land tapped for {C} hurts nobody. Run before a sacrifice, while the permanent is there.
    */
    const rider = tapRider(next, pick.key, pick.types);
    if (rider !== undefined) {
      next = rider({ state: next, source: pick.key, controller: seat, targets: [], x: 0, decisions: [], kicked: false });
    }
    if (pick.sacrifices === true) next = sacrifice(next, [pick.key]);
    if (pick.life !== undefined) next = loseLife(next, seat, pick.life);
    // What the solver decided this one made — for a dual, the single colour it was tapped for.
    for (const type of pick.types) next = setPool(next, seat, addMana(poolOf(next, seat), type, 1));
  }
  if (bound.size > 0) {
    const key = String(seat);
    next = { ...next, boundMana: { ...(next.boundMana ?? {}), [key]: (next.boundMana?.[key] ?? []).filter((_, i) => !bound.has(i)) } };
  }
  return next;
}

/**
 * Pays a cost, tapping for it when the pool is short.
 *
 * Floating mana is spent first, so a player who tapped particular lands on purpose gets what they
 * intended; only the shortfall is tapped for. Auto-tapping is not a convenience — `legalActions`
 * offers a spell when the player *could* make its mana, so without this the engine would refuse a
 * play it had just offered.
 */
function payFrom(
  state: GameState, seat: SeatIndex, costText: string | ManaCost | undefined, x: number,
  extraGeneric = 0, avoid?: string,
  /** What this pays for, so a restricted mana source may help when its restriction allows (D595). */
  paying?: PaymentFor,
  /**
   * Permanents the same cost spends some other way — sacrificed, or tapped by {T}, crew or "tap an
   * untapped creature" — which cannot also make its mana (sweep 47815). Never used, unlike `avoid`.
   */
  exclude?: ReadonlySet<string>,
): {
  state: GameState; tapped: readonly string[]; coloursSpent: number; colorsSpent: readonly ManaType[]; manaSpent: number;
  /** How much of each type (D1319), for adamant. */
  spentByType: Readonly<Record<string, number>>;
  /** What each source tapped here made (D783): which row of a land paid, read off the mana it made. */
  picks: readonly ManaPick[];
} {
  // A cost already worked out, rather than one to parse: convoke hands over what is *left* of a
  // cost after the creatures it tapped, and re-deriving it from text would lose that.
  const printed = typeof costText === 'object' && costText !== null
    ? costText
    : parseManaCost(costText);
  // `extraGeneric` is the commander tax (CR 903.8): generic mana on top of the printed cost, which
  // the card itself has not changed.
  const charged = extraGeneric > 0 ? { ...printed, generic: printed.generic + extraGeneric } : printed;
  let next = state;
  /*
    Phyrexian symbols (D766, CR 107.4f): mana first, and 2 life for each symbol the mana cannot
    cover, as long as the life can be paid (`canPayLife`'s line: never the life that ends the game).
    The life is paid here, as part of the cost, before anything is tapped.
  */
  let cost = charged;
  if ((charged.phyrexian ?? []).length > 0 || (charged.monoHybrid ?? []).length > 0) {
    const budget = lifeLocked(state, seat) ? 0 : Math.max(0, (state.seats[seat]?.life ?? 0) - 1);
    const way = phyrexianPayment(poolOf(state, seat), charged,
      manaSources(state, seat, paying).filter((source) => exclude?.has(source.key) !== true), x, budget);
    if (way !== null) {
      cost = way.cost;
      if (way.life > 0) next = loseLife(next, seat, way.life);
    }
  }
  let tapped: readonly string[] = [];
  let picks: readonly ManaPick[] = [];
  const floating = poolOf(state, seat);
  /** What the restricted sources tapped here made, by type — see the end of this function. */
  const boundMade: Partial<Record<ManaType, number>> = {};
  if (!canPay(poolOf(next, seat), cost, x)) {
    const sources = manaSources(next, seat, paying).filter((source) => exclude?.has(source.key) !== true);
    /*
      `avoid` is the permanent whose own ability is being paid for, kept out of the sources unless
      nothing else can cover the cost.

      Legal either way — a Mutavault may tap itself for the {1} that animates it — and nearly
      always wrong: it turns the 2/2 it just became into a tapped 2/2 that cannot attack, which is
      the whole point of the card gone. Measured before this: **not one attack with an animated
      land in 56 games**, because the ability had tapped it every time. The fallback keeps a cost
      payable when the permanent's own mana is the only mana there is.
    */
    const preferred = avoid === undefined ? sources : sources.filter((source) => source.key !== avoid);
    const plan = solveTap(poolOf(next, seat), cost, preferred, x)
      ?? (preferred.length === sources.length ? null : solveTap(poolOf(next, seat), cost, sources, x));
    if (plan !== null) {
      next = tapSources(next, seat, plan);
      tapped = plan.map((pick) => pick.key);
      picks = plan;
      // `{S}` paid by exactly the snow mana the plan set aside for it (D769).
      cost = snowAsColours(cost, plan);
      for (const pick of plan) {
        if (sources.find((source) => source.key === pick.key)?.restricted !== true) continue;
        for (const type of pick.types) boundMade[type] = (boundMade[type] ?? 0) + 1;
      }
    }
  }
  const result = payCost(poolOf(next, seat), cost, x);
  /*
    How many colours this payment spent (D917), for sunburst and converge: a colour counts when the
    pool holds less of it after the payment than before. Which mana pays the generic part is
    `payCost`'s choice, and which lands are tapped `solveTap`'s; neither aims at more colours, so a
    player who could have spent more gets the count of what was spent.
  */
  const beforePaying = poolOf(next, seat);
  // Which colours, too (D742): "if {U} was spent to cast it".
  const colorsSpent = result.paid
    ? COLOR_SYMBOLS.filter((type) => (beforePaying[type] ?? 0) > ((result.pool as ManaPool)[type] ?? 0))
    : [];
  const coloursSpent = colorsSpent.length;
  // And how much mana in all (D1002), for expend: every type the pool holds less of now.
  const manaSpent = result.paid
    ? (Object.keys(beforePaying) as ManaType[]).reduce((sum, type) => (
      sum + Math.max(0, (beforePaying[type] ?? 0) - ((result.pool as ManaPool)[type] ?? 0))), 0)
    : 0;
  // And how much of each (D1319): adamant.
  const spentByType: Record<string, number> = {};
  if (result.paid) {
    for (const type of Object.keys(beforePaying) as ManaType[]) {
      const used = Math.max(0, (beforePaying[type] ?? 0) - ((result.pool as ManaPool)[type] ?? 0));
      if (used > 0) spentByType[type] = used;
    }
  }
  if (!result.paid) {
    const asText = typeof costText === 'string' || costText === undefined ? costText : null;
    const shown = asText === null
      ? 'what was left of its cost'
      : extraGeneric > 0 ? `${asText ?? '{0}'} +{${extraGeneric}}` : asText ?? '{0}';
    throw new EngineError('RULE_NOT_APPLICABLE', `cannot pay ${shown}: ${result.shortfall}`);
  }
  /*
    Restricted mana the payment did not use is **lost**, not left floating (D595). Anything left
    above what was floating before is mana tapped here, and up to what the restricted sources made
    of each type is theirs: a pool cannot tell restricted mana from free mana, so leaving it would
    let an Eldrazi Temple's second {C} pay for a Lightning Bolt.
  */
  let left = result.pool as ManaPool;
  for (const [type, made] of Object.entries(boundMade) as [ManaType, number][]) {
    const excess = Math.max(0, (left[type] ?? 0) - (floating[type] ?? 0));
    const lost = Math.min(excess, made);
    if (lost > 0) left = { ...left, [type]: (left[type] ?? 0) - lost };
  }
  /*
    And restricted mana from the pool the payment took out but did not need (D1397): back into
    `boundMana` with its own words, never into the free pool.
  */
  const returned: BoundMana[] = [];
  const pickedBound = picks.filter((pick) => pick.key.startsWith(BOUND_MANA_KEY))
    .map((pick) => state.boundMana?.[String(seat)]?.[Number(pick.key.slice(BOUND_MANA_KEY.length))])
    .filter((unit): unit is BoundMana => unit !== undefined);
  for (const unit of pickedBound) {
    if ((left[unit.type] ?? 0) - (floating[unit.type] ?? 0) <= 0) continue;
    left = { ...left, [unit.type]: (left[unit.type] ?? 0) - 1 };
    returned.push(unit);
  }
  let paid = setPool(next, seat, left);
  if (returned.length > 0) {
    const key = String(seat);
    paid = { ...paid, boundMana: { ...(paid.boundMana ?? {}), [key]: [...(paid.boundMana?.[key] ?? []), ...returned] } };
  }
  return { state: paid, tapped, coloursSpent, colorsSpent, manaSpent, spentByType, picks };
}

/** The five colours a pool can hold, for `coloursSpent` (D917). Colourless is not a colour. */
const COLOR_SYMBOLS: readonly ManaType[] = ['W', 'U', 'B', 'R', 'G'];

// ── Modal spells ─────────────────────────────────────────────────────────────────────────────────

/**
 * Every legal combination of modes for a modal script, in printed order.
 *
 * "Choose one" of three is three combinations; "choose one or both" of two is three; "choose two"
 * of four is six. Each comes back as sorted indices, because the modes of a modal spell apply in
 * the order they are printed whatever order the player picked them in (CR 601.2b).
 */
export function modeCombinations(
  script: CardScript | undefined, state?: GameState, seat?: SeatIndex, kicked = false,
): number[][] {
  const modal = script?.modal;
  if (modal === undefined || modal.modes.length === 0) return [];
  const total = modal.modes.length;
  // Entwined (D675): every mode, and only that.
  if (modal.entwine === true && kicked) return [Array.from({ length: total }, (_, i) => i)];
  // The kicker picks (D1095): see `ModalDef.kickerModes`.
  if (modal.kickerModes !== undefined) return kicked ? [modal.kickerModes === 'also' ? [0, 1] : [1]] : [[0]];
  // The Will cycle (D668): more modes while the caster controls a commander on the battlefield.
  const commanded = modal.maxWithCommander !== undefined && state !== undefined && seat !== undefined
    && Object.values(state.instances).some((inst) => inst.isCommander && inst.zone === 'battlefield' && inst.zoneSeat === seat);
  // And any other condition on the caster (D1474), asked the same way.
  const more = modal.moreModesIf !== undefined && state !== undefined && seat !== undefined
    && modal.moreModesIf.when(state, seat);
  // Capped by the modes there are, unless a mode may be picked again (D1275).
  const max = Math.min(more ? modal.moreModesIf!.max : commanded ? modal.maxWithCommander! : modal.max ?? 1,
    modal.repeats === true ? Infinity : total);
  const min = Math.min(Math.max(more && modal.moreModesIf!.must === true ? max : modal.min ?? 1, 1), max);
  const out: number[][] = [];
  const walk = (start: number, picked: number[]): void => {
    if (picked.length >= min) out.push([...picked]);
    if (picked.length >= max) return;
    // A mode may come again where the card says so (D1275), so the next pick starts at this one.
    for (let i = start; i < total; i++) walk(modal.repeats === true ? i : i + 1, [...picked, i]);
  };
  walk(0, []);
  // Shortest first, so "choose one or both" offers the simple answers before the compound one.
  return out.sort((a, b) => a.length - b.length || a[0]! - b[0]!);
}

/** The modes a stack object was cast with, or an empty list for anything not modal. */
export function modesOf(script: CardScript | undefined, modes: readonly number[] | undefined): ModeDef[] {
  if (script?.modal === undefined) return [];
  return (modes ?? []).map((i) => script.modal!.modes[i]).filter((m): m is ModeDef => m !== undefined);
}

/**
 * The target specs a chosen set of modes wants, concatenated in printed order, each marked with the
 * mode it belongs to (D1473), so the same object may be chosen once for each mode.
 */
export const modeTargetSpecs = (modes: readonly ModeDef[]): TargetSpec[] =>
  modes.flatMap((mode, n) => (mode.targets ?? []).map((spec) => ({ ...spec, modeInstance: n })));

/**
 * Runs each chosen mode in printed order, handing each the targets that belong to it.
 *
 * Targets arrive as one flat list, in the order the specs were offered, so each mode takes the
 * next however-many. Getting this wrong would aim the second mode with the first mode's target.
 */
function runModes(
  state: GameState, modes: readonly ModeDef[], ctx: EffectContext,
): GameState {
  let next = state;
  let at = 0;
  let decided = 0;
  for (const mode of modes) {
    const wanted = (mode.targets ?? []).reduce((n, spec) => n + targetCount(spec), 0);
    const mine = ctx.targets.slice(at, at + wanted);
    at += wanted;
    const asks = (mode.decisions ?? []).length;
    // Each mode's own answers, however many one question of it drew (D1855).
    const { answerStarts: _all, ...rest } = ctx;
    const answers = answersFrom(ctx, decided, asks);
    decided += asks;
    next = mode.effect({ ...rest, state: next, targets: mine, ...answers });
  }
  return next;
}

// ── Decisions made while something resolves ──────────────────────────────────────────────────────

/**
 * The questions a stack object asks while it resolves.
 *
 * Separate from its targets in every respect: asked later, possibly of somebody else, possibly
 * about cards in a hidden zone, and never answerable by an opponent. See `DecisionSpec`.
 */
/**
 * The questions this stack object asks, with any a card computes resolved (CR 702.24b).
 *
 * The one funnel every reader of a card's questions goes through — the plan, the ask, the payment
 * for a priced answer, and the fallback when that payment turns out to be impossible — which is why
 * `DecisionSpecOf` could be widened to "a spec, or a function of the state and the source" without
 * a single consumer downstream learning that a question can be computed. Cumulative upkeep is the
 * card that needed it: its price is its cost for each age counter on it, so the words, the prompt
 * and the cost are facts about this resolution rather than about the card.
 *
 * Resolved afresh on each call rather than once and remembered, because the alternative is a second
 * place for the answer to live. The contract that makes that safe is on `DecisionSpecOf`: the
 * function is pure and reads nothing that can change between the question and its answer.
 */
/**
 * The context a computed question reads (D1195): the resolution's controller, targets and X, with no
 * answers yet. The same fields the effect will see, from the same stack object, so a count read
 * here and a count read by the effect agree.
 */
/**
 * The context a question worked out as it is asked sees (`DecisionSpecOf`). Its `decisions` are the
 * answers given so far in this resolution (D1333), so a later question can be sized by an earlier
 * one: Scapeshift searches for as many lands as were chosen to be sacrificed.
 */
function askingContext(state: GameState, object: StackObject, answers: readonly DecisionAnswer[] = []): EffectContext {
  return {
    state, source: object.source,
    controller: object.controller, targets: object.targets, x: object.x ?? triggerX(state, object), decisions: answers,
    kicked: object.kicked === true, attacked: object.attacked,
    ...(object.attackers === undefined ? {} : { attackers: object.attackers }),
    ...(object.kind === 'spell' ? { resolving: object } : {}),
    ...aboutNow(state, object),
    answering: object.answering,
    actor: object.actor, subjectCounters: object.subjectCounters, sacrificed: object.sacrificedStats,
    ...(object.sourceCounters === undefined ? {} : { sourceCounters: object.sourceCounters }),
    ...(object.hostWas === undefined ? {} : { hostWas: object.hostWas }),
    ...(object.eventAmount === undefined ? {} : { eventAmount: object.eventAmount }),
    ...(object.subjectStats === undefined ? {} : { subjectStats: object.subjectStats }),
    ...(object.tappedPower === undefined ? {} : { tappedPower: object.tappedPower }),
    enteringAttack: object.enteringAttack,
    ...(object.division === undefined ? {} : { division: object.division }),
    // And the face its source showed (D1281), as the effect's own context has it.
    ...(object.kind === 'spell' ? {} : { sourceFace: object.cardKey }),
  };
}

function decisionSpecsFor(
  state: GameState, object: StackObject, answers: readonly DecisionAnswer[] = [],
): readonly DecisionSpec[] {
  const asked = (specs: readonly DecisionSpecOf[]): readonly DecisionSpec[] =>
    specs.map((spec) => (typeof spec === 'function' ? spec(state, object.source, askingContext(state, object, answers)) : spec));
  const script = scriptOnStack(state, object);
  if (object.kind !== 'spell') return asked(abilityOrTrigger(script, object, state.cardDefs)?.decisions ?? []);
  const modes = modesOf(script, object.modes);
  // And the questions of what was spliced onto it (D1483), after its own.
  const spliced = splicedScripts(state, object).flatMap((s) => [...(s.decisions ?? [])]);
  if (modes.length > 0) return asked([...modes.flatMap((mode) => [...(mode.decisions ?? [])]), ...spliced]);
  // A mutating spell's last question (D1987, CR 702.140c): over or under. See `mutateQuestion`.
  return asked([...(script?.decisions ?? []), ...spliced, ...(object.mutating === true ? [mutateQuestion(state, object)] : [])]);
}

/**
 * Over or under (D1987): asked of the caster as the mutating spell resolves. The bot puts the
 * bigger body on top, which is the merged creature's size; a tie keeps the creature it has.
 */
function mutateQuestion(state: GameState, object: StackObject): DecisionSpec {
  const size = (defKey: string | undefined) => {
    const def = defKey === undefined ? undefined : state.cardDefs[defKey];
    return Number(def?.power ?? 0) + Number(def?.toughness ?? 0);
  };
  const host = object.targets.find((t) => t.kind === 'card');
  const hostKey = host?.kind === 'card' ? state.instances[host.id]?.defKey : undefined;
  return {
    who: 'controller', prompt: 'Put it over or under the creature it mutates onto?', options: [MUTATE_OVER, MUTATE_UNDER],
    best: () => (size(object.cardKey) > size(hostKey) ? MUTATE_OVER : MUTATE_UNDER),
  };
}

/**
 * The half of a card that runs before its questions are asked: the spell's, the chosen mode's
 * (D955), or the ability's.
 *
 * A mode's only when **one** mode was chosen. The compiler gives a mode this half only on a spell
 * that chooses exactly one, because with two chosen the second mode's first half would have to
 * run after the first mode's questions, and every question is planned before anything runs.
 */
function beforeDecisionsFor(state: GameState, object: StackObject): EffectFn | undefined {
  const script = scriptOnStack(state, object);
  if (object.kind === 'spell') {
    const modes = modesOf(script, object.modes);
    return modes.length === 1 ? modes[0]!.beforeDecisions ?? script?.beforeDecisions : script?.beforeDecisions;
  }
  return abilityOrTrigger(script, object, state.cardDefs)?.beforeDecisions;
}

/**
 * Who answers each question, in order, with `each-opponent` expanded to one entry per opponent.
 *
 * Expanded up front rather than as it goes, so the plan is a fixed list the state can carry across
 * the gap between one action and the next — and so a player eliminated mid-resolution is not
 * suddenly asked something. `target-player` with no player target asks nobody, which is not an
 * error: the spell simply has nothing to ask.
 */
function decisionPlan(
  state: GameState, specs: readonly DecisionSpec[], object: StackObject,
): { seat: SeatIndex; specIndex: number }[] {
  const plan: { seat: SeatIndex; specIndex: number }[] = [];
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i]!;
    if (spec.who === 'controller') {
      plan.push({ seat: object.controller, specIndex: i });
      continue;
    }
    if (spec.who === 'target-player') {
      const target = object.targets.find((t) => t.kind === 'player');
      if (target !== undefined && target.kind === 'player') plan.push({ seat: target.seat, specIndex: i });
      continue;
    }
    /*
      **The player the trigger's event was about** (D530) — the two words `CardsDecisionSpec.who`
      documents in full. "Whenever ~ deals combat damage to a player, that player discards a card"
      is a question asked of a player nobody targeted, and `target-player` above would find no
      target and ask nobody while the ability resolved.

      `hit-player` asks nobody when the object carries no attack, for the same reason and with the
      same comment as `target-player` with no player target: the ability simply has nothing to ask,
      which is not an error. `acting-player` has no such case — an absent `actor` *means* the
      controller (D474), so the fallback is the value and not a guess.
    */
    if (spec.who === 'hit-player') {
      const seat = object.attacked?.defender;
      if (seat !== undefined) plan.push({ seat, specIndex: i });
      continue;
    }
    if (spec.who === 'acting-player') {
      plan.push({ seat: object.actor ?? object.controller, specIndex: i });
      continue;
    }
    /*
      **The controller of the object this resolution points at** — "Its controller discards a card"
      (D537). Resolved from the stack object's own first card target, because that is the only place
      a plan can look: `decisionPlan` runs before the resolution, off the object, and the derived
      seat the effects use (`EffectContext.referentSeat`) does not exist yet.

      The instance is read **whatever zone it is in**, deliberately. The composition's D418 split
      puts the parts before the first question into `beforeDecisions`, so by the time this plan is
      made "Destroy target creature" has already run and the creature is in a graveyard. Insisting
      on the battlefield would ask nobody, which is the silent failure D530's docblock is about.

      For a card in a graveyard `zoneSeat` is its **owner**, which is its controller for everything
      but a permanent that was under another player's control when it left. That difference is a
      known limitation rather than a hidden one: it needs the controller recorded as the object
      leaves, which nothing in this engine does yet.

      No card target means nobody is asked, as `hit-player` does with no defender.
    */
    /*
      "That player or that permanent's controller" (D725, Chain Lightning): the seat the spell's
      first target is, or the controller of the permanent it is. Read whatever zone the permanent
      is in now, for `referent-player`'s reason below; nobody is asked with no target.
    */
    /*
      "An opponent" (D728, Fact or Fiction's separator): the next opponent in turn order after the
      controller. Exact at two players; at a pod the caster would choose which opponent, which this
      does not ask (a known limitation).
    */
    if (spec.who === 'an-opponent') {
      const order = turnOrder(state);
      const at = order.indexOf(object.controller);
      const next = [...order.slice(at + 1), ...order.slice(0, Math.max(0, at))].find((s) => s !== object.controller);
      if (next !== undefined) plan.push({ seat: next, specIndex: i });
      continue;
    }
    if (spec.who === 'target-or-its-controller') {
      const first = object.targets[0];
      if (first?.kind === 'player') plan.push({ seat: first.seat, specIndex: i });
      else if (first?.kind === 'card') {
        const inst = state.instances[first.id];
        if (inst !== undefined) plan.push({ seat: inst.zoneSeat, specIndex: i });
      }
      continue;
    }
    if (spec.who === 'referent-player') {
      const object0 = object.targets.find((t) => t.kind === 'card');
      // A delayed trigger has no targets but may carry what it is about (Arcane Denial, D707).
      const referentId = object0 !== undefined && object0.kind === 'card' ? object0.id : object.subject;
      const inst = referentId === undefined ? undefined : state.instances[referentId];
      if (inst !== undefined) plan.push({ seat: inst.zoneSeat, specIndex: i });
      continue;
    }
    // Each player target, in the order chosen (D2220): Scheming Symmetry's "Each of them searches …".
    if (spec.who === 'each-target-player') {
      for (const t of object.targets) if (t.kind === 'player') plan.push({ seat: t.seat, specIndex: i });
      continue;
    }
    // A vote (D1361): every living player, starting with the controller (CR 701.38a).
    if (spec.who === 'each-player-from-you') {
      const order = turnOrder(state);
      const at = Math.max(0, order.indexOf(object.controller));
      for (const seat of [...order.slice(at), ...order.slice(0, at)]) plan.push({ seat, specIndex: i });
      continue;
    }
    for (const seat of turnOrder(state)) {
      if (spec.who === 'each-opponent' && seat === object.controller) continue;
      plan.push({ seat, specIndex: i });
    }
  }
  return plan;
}

/**
 * Living seats in turn order from the active player (CR 101.4).
 *
 * Which is the order "each player sacrifices a creature" asks in, and that order is sometimes the
 * whole card: the second player to answer has seen what the first gave up.
 */
function turnOrder(state: GameState): SeatIndex[] {
  const alive = state.seats.filter((s) => !s.eliminated).map((s) => s.index);
  const start = alive.indexOf(state.activeSeat);
  return start < 0 ? alive : [...alive.slice(start), ...alive.slice(0, start)];
}

/** Whether a seat is carrying any counter at all: poison, energy, anything a card put there. */
const seatHasCounters = (state: GameState, seat: SeatIndex): boolean =>
  (state.seats[seat]?.poison ?? 0) > 0
  || Object.values(state.seats[seat]?.counters ?? {}).some((n) => n > 0);

/**
 * Everything proliferate may be pointed at: permanents and players already carrying a counter.
 *
 * "Already carrying" is the rule and it is also what keeps the question answerable — a list of
 * every permanent on the table would make the player hunt for the three that matter.
 *
 * A **permanent**, which is narrower than "anything with counters on it": a suspended card in exile
 * has time counters and is not a permanent, so proliferate cannot hurry it along. That is true in
 * paper for the same reason and it is the one thing about this keyword people get wrong.
 */
export function proliferateCandidates(state: GameState): string[] {
  const permanents = state.seats.flatMap((seat) => listAt(state, zoneKey(seat.index, 'battlefield')))
    // A marker is not a counter (D638): a permanent with only a regeneration shield is not offered.
    .filter((id) => Object.entries(state.instances[id]?.counters ?? {}).some(([key, n]) => n > 0 && !MARKERS.has(key)));
  const players = state.seats
    .filter((seat) => !seat.eliminated && seatHasCounters(state, seat.index))
    .map((seat) => `${SEAT_CHOICE}${seat.index}`);
  return [...permanents, ...players];
}

/**
 * The cards a decision would accept, out of the **pool seat's** zone.
 *
 * The pool seat is the chooser unless `CardsDecisionSpec.fromSeat` says otherwise (D531), and the
 * one family that says otherwise is the chosen discard: "Target opponent reveals their hand. You
 * choose a nonland card from it." — the caster picks out of somebody else's hand.
 *
 * This is the **only** place the candidate list is computed, which is what makes the list the
 * authorisation rather than one of two rules that could disagree. The pending decision stores what
 * comes back, and every other reader — the `auto:decide` check, the bot's `pick`, the scry
 * resume, and `canIdentify`'s permission to read a hidden card — reads that stored list.
 */
/** How many cards a `library-top` question looks at: `lookCount` live (D853), else `look`, else one. */
function lookOf(state: GameState, spec: CardsDecisionSpec, seat: SeatIndex): number {
  return spec.lookCount === undefined ? spec.look ?? 1 : spec.lookCount(state, seat);
}

export function decisionCandidates(
  state: GameState, spec: CardsDecisionSpec, chooser: SeatIndex, poolSeat?: SeatIndex,
): string[] {
  const owner = poolSeat ?? chooser;
  // `library-top` is the top few cards of the chooser's own library rather than a whole zone —
  // scry looks at two cards, not at fifty-three, and the candidate list is also the authorisation
  // the answer is checked against, so taking the slice here is what stops a crafted answer
  // reaching the rest of the deck.
  const inZone = spec.from === 'library-top'
    ? listAt(state, zoneKey(owner, 'library')).slice(0, Math.max(0, lookOf(state, spec, owner)))
    // The cards a resolution revealed to the table (D728), whoever is choosing among them.
    : spec.from === 'revealed'
      ? [...(state.revealed ?? [])]
    // The one question that crosses the table: every battlefield, in seat order, which is the
    // order the table reads in. See `DecisionZone`.
    : spec.from === 'any-battlefield'
      ? state.seats.flatMap((seat) => listAt(state, zoneKey(seat.index, 'battlefield')))
    // And every exile (D1547), in seat order, for "choose an exiled card an opponent owns".
    : spec.from === 'any-exile'
      ? state.seats.flatMap((seat) => listAt(state, zoneKey(seat.index, 'exile')))
    // And every graveyard (D2195), in seat order, for a Body Double's copy.
    : spec.from === 'any-graveyard'
      ? state.seats.flatMap((seat) => listAt(state, zoneKey(seat.index, 'graveyard')))
    // A hand and a graveyard (D1886), the hand first.
    : spec.from === 'hand-and-graveyard'
      ? [...listAt(state, zoneKey(owner, 'hand')), ...listAt(state, zoneKey(owner, 'graveyard'))]
    // "A source of your choice" (D1326): permanents, and the spells waiting on the stack, top first.
    : spec.from === 'source'
      ? [
        ...state.seats.flatMap((seat) => listAt(state, zoneKey(seat.index, 'battlefield'))),
        ...[...state.stackOrder].reverse().map((id) => state.stackObjects[id])
          .filter((object) => object !== undefined && object.kind === 'spell')
          .map((object) => object!.source),
      ]
      : listAt(state, zoneKey(owner, spec.from));
  return inZone.filter((id) => {
    if (state.instances[id] === undefined) return false;
    return spec.filter === undefined || spec.filter(state, id, chooser);
  });
}

/** How many a decision asks for, clamped to what the chooser actually has. */
function decisionBounds(
  spec: CardsDecisionSpec | CountersDecisionSpec, available: number,
): { min: number; max: number } {
  // "Any number" for proliferate, which is what the keyword says: nought to everything. The other
  // shapes default to exactly one.
  const wanted = isCountersDecision(spec) ? available : (spec.max ?? 1);
  const floor = isCountersDecision(spec) ? 0 : (spec.min ?? 1);
  const max = Math.min(spec.max ?? wanted, available);
  return { min: Math.min(spec.min ?? floor, max), max };
}

/**
 * Asks the next question in a resolution's plan, or finishes the resolution when they run out.
 *
 * Two kinds of question are answered by the engine rather than asked, and both matter:
 *
 *  - **Nothing to choose from.** "Each opponent sacrifices a creature" asks nothing of an opponent
 *    who controls none. Asking would put a prompt on their screen with no button that answers it,
 *    which is a stopped game — the exact failure the graveyard-targeting bug produced.
 *  - **Exactly the number it must take.** A player discarding two cards with two cards in hand has
 *    no decision to make. A prompt with one possible answer is noise, and in a solo game it is a
 *    prompt the player has to click through for no reason.
 *
 * Anything else is a real decision, and the game stops until it is answered. A library decision is
 * a search, so the chooser is allowed to look through their library while they decide.
 */
/**
 * Whether a seat can pay the price on one answer, in mana or in energy (D451).
 *
 * One function because it is asked **twice** about the same answer and the two readings must not
 * drift: once when the question is asked, to decide whether the priced option is offered at all
 * (CR 601.2h — the same discipline `legalActions` keeps about plays), and once when the answer
 * comes back, because a client is free to send an `auto:decide` naming a word that was never
 * offered. The comment at the second call site says that in full.
 *
 * `cost.unsupported` counts as unpayable rather than throwing: a mana string this engine cannot
 * parse is a card bug, and a card bug that silently charged nothing would be worse than an answer
 * that is never offered.
 */
function canPayForAnswer(
  state: GameState, seat: SeatIndex,
  price: { readonly cost?: string; readonly energy?: number; readonly life?: number },
): boolean {
  if (price.energy !== undefined) return energyOf(state, seat) >= price.energy;
  // Life (D989): what `canPayLife` allows, as every other life payment in the engine asks.
  // And both (D2269): "you may pay {1} and 1 life" (Miara), each part payable.
  if (price.life !== undefined && !canPayLife(state, seat, price.life)) return false;
  if (price.life !== undefined && price.cost === undefined) return true;
  const cost = parseManaCost(price.cost ?? '');
  return cost.unsupported === undefined
    && canAfford(poolOf(state, seat), cost, manaSources(state, seat));
}

function askOrFinish(
  state: GameState, object: StackObject,
  plan: readonly { seat: SeatIndex; specIndex: number }[], from: number,
  soFar: readonly DecisionAnswer[],
): { state: GameState; message: string } {
  let answers = soFar;
  for (let i = from; i < plan.length; i++) {
    const entry = plan[i]!;
    // Worked out with the answers so far (D1333), as each question is reached.
    const spec = decisionSpecsFor(state, object, answers)[entry.specIndex];
    if (spec === undefined) continue;
    // A seat that has left the game between one question and the next is not asked.
    if (state.seats[entry.seat]?.eliminated !== false) {
      answers = [...answers, { seat: entry.seat, ids: [] }];
      continue;
    }
    /*
      A question the card says to ask **only if** an earlier answer was a particular word (D450).
      See `CardsDecisionSpec.askOnlyIfChosen`: this is what lets "you may search your library …"
      ask the yes-or-no first and open the library only on a yes.

      Read from the most recent earlier answer that carries an option at all, which is a choice
      question's answer — `each-opponent` expands into several plan entries, so counting back a
      fixed number of places would be counting something the card cannot know.

      The skip is an **empty answer** rather than a gap, so the positions every effect indexes by
      do not shift under it.
    */
    if (spec.askOnlyIfChosen !== undefined) {
      const chosen = [...answers].reverse().find((answer) => answer.option !== undefined)?.option;
      if (chosen !== spec.askOnlyIfChosen) {
        answers = [...answers, { seat: entry.seat, ids: [] }];
        continue;
      }
    }
    // And one asked only of the seat that said a word before (D1971): see `askOnlyIfSeatChose`.
    const seatChose = 'askOnlyIfSeatChose' in spec ? spec.askOnlyIfSeatChose : undefined;
    if (seatChose !== undefined && !answers.some((answer) => answer.seat === entry.seat && answer.option === seatChose)) {
      answers = [...answers, { seat: entry.seat, ids: [] }];
      continue;
    }
    // And one put to several players until one accepts (D1969): see `ChoiceDecisionSpec.askUntilChosen`.
    const untilChosen = 'askUntilChosen' in spec ? spec.askUntilChosen : undefined;
    if (untilChosen !== undefined
      && answers.some((answer, j) => plan[j]?.specIndex === entry.specIndex && answer.option === untilChosen)) {
      answers = [...answers, { seat: entry.seat, ids: [] }];
      continue;
    }
    // And one asked only if the question before it took nothing (D1074): see `askOnlyIfNonePicked`.
    if ('askOnlyIfNonePicked' in spec && spec.askOnlyIfNonePicked === true
      && (answers[answers.length - 1]?.ids.length ?? 0) > 0) {
      answers = [...answers, { seat: entry.seat, ids: [] }];
      continue;
    }
    // And one asked only if an earlier question of the card picked something (D1960): see `askOnlyIfPickedBack`.
    const pickedBack = 'askOnlyIfPickedBack' in spec ? spec.askOnlyIfPickedBack : undefined;
    if (pickedBack !== undefined) {
      const earlier = entry.specIndex - pickedBack;
      let at = -1;
      for (let j = Math.min(i, answers.length) - 1; j >= 0; j--) if (plan[j]?.specIndex === earlier) { at = j; break; }
      if (at < 0 || (answers[at]?.ids.length ?? 0) === 0) {
        answers = [...answers, { seat: entry.seat, ids: [] }];
        continue;
      }
    }
    // And one asked only of a kicked spell (D2045): see `askOnlyIfKicked`.
    if ('askOnlyIfKicked' in spec && spec.askOnlyIfKicked === true && object.kicked !== true) {
      answers = [...answers, { seat: entry.seat, ids: [] }];
      continue;
    }
    // And one asked only if the board says so (D590): explore's question about a nonland card.
    const askOnlyIf = 'askOnlyIf' in spec ? spec.askOnlyIf : undefined;
    if (askOnlyIf !== undefined && !askOnlyIf(state, object.controller, object.source)) {
      answers = [...answers, { seat: entry.seat, ids: [] }];
      continue;
    }
    // And the step of the effect that happens as the question is reached (D721): Sylvan Library's
    // two cards are drawn before it asks which go back. See `CardsDecisionSpec.onReach`.
    const onReach = 'onReach' in spec ? spec.onReach : undefined;
    if (onReach !== undefined) state = onReach(state, object.controller, object.source, answers);
    // Nothing already chosen by this seat earlier in the same resolution. Answers are applied by
    // the effect at the end, not as the questions are asked — which is right, because "each player
    // sacrifices a creature" is simultaneous and the second player must not see the first's
    // creature already gone. The consequence is that two questions put to the *same* seat from the
    // same zone would otherwise offer the same card twice, so they are taken out here.
    /*
      A question whose answer is a word takes a different path and a shorter one.

      There is no zone to read, nothing already chosen to take out, and no count to clamp — the
      options are the options. The one thing it shares with a card question is when the engine
      answers it instead of asking: a list of fewer than two words has one possible answer, and a
      prompt with one button is noise. See `ChoiceDecisionSpec`.
    */
    if (isChoiceDecision(spec)) {
      /*
        An option with a price on it is only offered to a seat that can pay it (CR 601.2h).

        The same discipline `legalActions` keeps about plays, for the same reason: a table that
        offered "Pay {W/B}" to a player with no untapped land would be offering an answer the
        engine then has to take back. Filtering here rather than refusing later also gives the
        empty case for free — one word left is a question the engine answers itself, so an extort
        trigger with no mana up resolves without stopping the table at all.
      */
      // Worked out now when the card says so (D641): "choose a creature type" offers the types
      // this table can see, which are not known until it is asked.
      const offered = spec.optionsFor?.(state, entry.seat) ?? spec.options;
      const options = spec.payIfChosen === undefined
        ? offered
        : offered.filter((word) => word !== spec.payIfChosen?.option
          || canPayForAnswer(state, entry.seat, spec.payIfChosen));
      if (options.length < 2) {
        answers = [...answers, {
          seat: entry.seat, ids: [], ...(options[0] === undefined ? {} : { option: options[0] }),
        }];
        continue;
      }
      return {
        state: {
          ...state,
          priority: null,
          passed: [],
          pendingDecision: {
            seat: entry.seat, stackId: object.id, prompt: spec.prompt,
            candidates: [], min: 1, max: 1, options: [...options],
            resume: { plan: [...plan], at: i, answers: [...answers] },
          },
        },
        message: `${object.description} — ${seatName(state, entry.seat)}: ${spec.prompt}`,
      };
    }
    /*
      A question whose answer is a **number**, which is the third shape and the shortest of all.

      The range is the card's, computed now rather than when the spell was cast — Toxic Deluge asks
      for what this player's life can pay and what the board makes worth paying, and both may have
      changed while the spell sat on the stack. A range with one answer in it is not a question: the
      engine takes that answer, the same way a list of one word is taken above.
    */
    if (isNumberDecision(spec)) {
      const { min, max } = spec.range(state, entry.seat);
      const low = Math.max(0, Math.floor(min));
      let high = Math.max(low, Math.floor(max));
      // An X the engine pays (D1379): no more than the seat can pay, with any fixed part beside it.
      const payX = spec.payX;
      if (payX !== undefined) {
        while (high > low && !canPayForAnswer(state, entry.seat, { cost: `${payX.alsoDue ?? ''}${paidXCost(payX, high)}` })) high -= 1;
      }
      if (low === high) {
        answers = [...answers, { seat: entry.seat, ids: [], amount: low }];
        continue;
      }
      return {
        state: {
          ...state,
          priority: null,
          passed: [],
          pendingDecision: {
            seat: entry.seat, stackId: object.id, prompt: spec.prompt,
            candidates: [], min: 1, max: 1, numbers: { min: low, max: high },
            resume: { plan: [...plan], at: i, answers: [...answers] },
          },
        },
        message: `${object.description} — ${seatName(state, entry.seat)}: ${spec.prompt}`,
      };
    }
    /*
      A question whose answer is a **target** for something else on the stack — the fourth shape,
      and "you may choose new targets for the copy".

      Asked about the object being copied rather than about the copy, which does not exist yet: a
      copy's characteristics are the original's (CR 707.2), so the legal targets are the same set,
      and the answer is handed to `copySpellOnStack` as the copy is made. See `TargetDecisionSpec`.

      Three ways there is no question, and all three are "one possible answer" rather than a
      refusal: the object has left the stack, it has no single target spec to re-aim (no targets,
      or several, or a divided quantity the rules copy as it was divided — CR 706.10c), or the only
      legal target is the one it already has. Declining is an answer, so the engine declining on
      the player's behalf is the same outcome they would have chosen.
    */
    if (isTargetDecision(spec)) {
      const aimedId = spec.retargets(state, object);
      const aimed = aimedId === undefined ? undefined : state.stackObjects[aimedId];
      const aimedSpec = aimedId === undefined ? null : soleTargetSpecOf(state, aimedId);
      const current = aimed?.targets[0];
      /*
        Judged for the object being copied: its own controller chooses (so hexproof is hexproof
        against *them*), and its own source is what protection and "another target" are measured
        from — which for a spell is its card and for an ability is the permanent it came from, the
        same split `retarget` makes.
      */
      const choices = aimed === undefined || aimedSpec === null || current === undefined
        ? []
        : legalTargets(
          state, aimedSpec, aimed.controller,
          aimed.kind === 'spell' ? aimed.id : aimed.source,
        );
      const elsewhere = choices.filter((t) => targetKey(t) !== targetKey(current!));
      if (elsewhere.length === 0) {
        answers = [...answers, { seat: entry.seat, ids: [] }];
        continue;
      }
      return {
        state: {
          ...state,
          priority: null,
          passed: [],
          pendingDecision: {
            seat: entry.seat, stackId: object.id, prompt: spec.prompt,
            // Every legal target, the one it already has included: "you may choose new targets"
            // includes choosing the same ones, and a list that left it out would make keeping them
            // a different button from taking them.
            candidates: [], min: 0, max: 1, targetChoices: choices,
            resume: { plan: [...plan], at: i, answers: [...answers] },
          },
        },
        message: `${object.description} — ${seatName(state, entry.seat)}: ${spec.prompt}`,
      };
    }
    const taken = new Set(answers.filter((a) => a.seat === entry.seat).flatMap((a) => [...a.ids]));
    /*
      Proliferate's candidates come from the board rather than from a zone, and include players.

      The other four shapes all read a zone belonging to the chooser; this one reads **everything
      with a counter on it**, on either side of the table, plus the seats. See
      `proliferateCandidates` and `CountersDecisionSpec`.
    */
    /*
      And the pool seat, for the one shape whose candidates are not the chooser's own (D531): the
      spell's player target, resolved here off the stack object the same way `decisionPlan` resolves
      `who: 'target-player'`. With no player target there is no pool, so the question has nothing
      to ask — the same outcome, and for the same reason, as `target-player` with nothing targeted.
    */
    const poolSeat = !isCountersDecision(spec) && spec.fromSeat === 'target-player'
      ? object.targets.find((t) => t.kind === 'player')
      // The player the event hit (D987), with no hit there is no pool, as with no target.
      : !isCountersDecision(spec) && spec.fromSeat === 'hit-player'
        ? (object.attacked === undefined ? undefined : { kind: 'player' as const, seat: object.attacked.defender })
        : undefined;
    // "With mana value X or less" (D686): bounded by the X this spell was cast with.
    // And "equal to 1 plus the sacrificed creature's mana value" (D1265), off what the cost sacrificed.
    const climb = !isCountersDecision(spec) ? spec.manaValueSacrificedPlus : undefined;
    /*
      And off the first answer that named a card, for a sacrifice made by the effect (D1292): it is
      still on the battlefield. The first, not `answers[0]`: a "you may" asks its yes-or-no ahead of
      the sacrifice, and that answer names no card.
    */
    const firstNamed = answers.find((a) => a.ids.length > 0)?.ids[0];
    const climbBase = !isCountersDecision(spec) && spec.climbFromFirstAnswer === true
      ? (firstNamed === undefined ? undefined : state.cardDefs[state.instances[firstNamed]?.defKey ?? '']?.cmc)
      : object.sacrificedStats?.manaValue;
    // The X paid by an earlier answer of this resolution (D2022), when the spec says so.
    const boundX = !isCountersDecision(spec) && spec.xFromPaidAnswer === true
      ? [...answers].reverse().find((a) => a.amount !== undefined)?.amount ?? 0
      : object.x ?? 0;
    const bounded = !isCountersDecision(spec) && (spec.manaValueAtMostX === true || climb !== undefined)
      ? {
        ...spec,
        filter: (s: GameState, id: string, chooser: SeatIndex) => (spec.filter === undefined || spec.filter(s, id, chooser))
          && (spec.manaValueAtMostX !== true
            || (s.cardDefs[s.instances[id]?.defKey ?? '']?.cmc ?? Infinity) <= Math.max(0, boundX))
          && (climb === undefined || (climbBase !== undefined
            && s.cardDefs[s.instances[id]?.defKey ?? '']?.cmc === climbBase + climb)),
      }
      : spec;
    // Stranglehold and Aven Mindcensor (D1232): what this searcher may find at all.
    const searchCap = !isCountersDecision(spec) && spec.from === 'library' ? searchLimitFor(state, entry.seat, object.controller) : null;
    const candidates = (isCountersDecision(bounded)
      ? proliferateCandidates(state)
      : decisionCandidates(
        state, bounded, entry.seat,
        poolSeat !== undefined && poolSeat.kind === 'player' ? poolSeat.seat : undefined,
      )).filter((id) => spec.again === true || !taken.has(id))
      .filter((id) => {
        /*
          Sigarda, Host of Herons (D1782): an opponent's edict offers its protected player nothing.
          Every edict is asked on the battlefield with a prompt that says "Sacrifice …", and a
          sacrifice the player makes for their own effect (a cost, their own edict) is never asked of
          them for somebody else's object, so the seat is the test.
        */
        if (!isCountersDecision(spec) && spec.from === 'battlefield' && /^Sacrifice\b/.test(spec.prompt)
          && entry.seat !== object.controller && sacrificeProtected(state, entry.seat)) return false;
        if (searchCap === null) return true;
        if (searchCap.cant) return false;
        const inst = state.instances[id];
        if (inst === undefined) return false;
        if (searchCap.cantOwn === true && inst.zoneSeat === entry.seat) return false;
        if (searchCap.top === undefined) return true;
        return listAt(state, zoneKey(inst.zoneSeat, 'library')).slice(0, searchCap.top).includes(id);
      });
    const { min, max } = decisionBounds(spec, candidates.length);
    /*
      The cards a dig is looking at (D584), which is the top of the library whether or not a
      filter lets them be picked. Only for a spec that moves the rest: scry and surveil look at
      exactly their candidates.
    */
    const looked = !isCountersDecision(spec) && spec.from === 'library-top' && spec.restGoTo !== undefined
      ? listAt(state, zoneKey(entry.seat, 'library')).slice(0, Math.max(0, lookOf(state, spec, entry.seat)))
      : undefined;
    /*
      **A dig with cards to show is asked even when none of them may be picked.** "You may reveal
      an artifact card from among them" over five cards that are not artifacts has no candidates,
      and the rule below would answer it without a word — but the player was told to *look* at
      five cards, and what they are is the point of having looked. So it is asked with nothing to
      pick, and the answer is the confirmation that they have seen them.
    */
    /*
      And a look at a hand (D3014): "Look at target player's hand" has nothing to pick, and is asked
      for the same reason, so long as there is a hand to see.
    */
    const handLook = !isCountersDecision(spec) && spec.from === 'hand' && spec.fromSeat === 'target-player'
      && spec.max === 0 && candidates.length > 0;
    const showsOnly = (looked !== undefined && looked.length > 0 && max === 0) || handLook;
    /*
      **A reorder is asked even when every card must be picked** (D651): Ponder's "put them back in
      any order" picks all three, so the set is forced — but the answer is the *order*, and the rule
      below would answer it with the order they already had. Two or more cards have an order worth
      asking about; one does not.
    */
    const reorders = !isCountersDecision(spec) && spec.from === 'library-top' && spec.chosenGoTo === 'top'
      && candidates.length > 1;
    if (!showsOnly && !reorders && (max === 0 || (min === max && candidates.length === max))) {
      const ids = max === 0 ? [] : candidates;
      answers = [...answers, { seat: entry.seat, ids }];
      /*
        And an answer the engine gave itself is still applied to the library. `answerDecision` is
        where that happens for a question that was asked, and this path never reaches it — which
        did not matter while the only `library-top` questions were scry and surveil (`min: 0`, so
        only an empty library answers itself). "Put one of them into your hand" over a one-card
        library is one candidate and one to take, and without this the card stays where it was.
      */
      if (!isCountersDecision(spec) && spec.from === 'library-top') {
        state = applyLibraryTop(state, spec, entry.seat, ids);
      }
      // A search that answered itself is still a search (D863).
      // Not one a Stranglehold stopped (D1232): nothing was searched.
      if (!isCountersDecision(spec) && spec.from === 'library' && searchCap?.cant !== true) state = raise(state, { kind: 'searches' }, entry.seat);
      continue;
    }
    const asking: GameState = {
      ...state,
      // Nobody holds priority in the middle of a resolution, and saying so is not cosmetic: a
      // state that still names a seat makes that seat's table offer Pass, the engine refuses it
      // because a question is outstanding, and the two disagree for as long as the question
      // stands. Found exactly that way, in two browsers, on turn ten.
      priority: null,
      passed: [],
      pendingDecision: {
        seat: entry.seat, stackId: object.id, prompt: spec.prompt,
        candidates, min, max, from: spec.from,
        ...(!isCountersDecision(spec) && spec.distinctNames === true ? { distinctNames: true as const } : {}),
        ...(!isCountersDecision(spec) && spec.distinctTypes === true ? { distinctTypes: true as const } : {}),
        ...(!isCountersDecision(spec) && spec.distinctManaValues === true ? { distinctManaValues: true as const } : {}),
        ...(!isCountersDecision(spec) && spec.totalManaValueAtMost !== undefined ? { totalManaValueAtMost: spec.totalManaValueAtMost } : {}),
        ...(looked === undefined ? {} : { looked }),
        ...(!isCountersDecision(spec) && spec.from === 'library-top'
          && (spec.chosenGoTo === 'graveyard' || spec.chosenGoTo === 'hand' || spec.chosenGoTo === 'top')
          ? { picksGoTo: spec.chosenGoTo }
          : {}),
        // Which shape this is, said rather than inferred: proliferate's candidates are sometimes
        // all cards (nobody has poison yet), and a reader guessing from the list would draw that
        // board's question as an ordinary one. See `pendingDecision.counters`.
        ...(isCountersDecision(spec) ? { counters: true as const } : {}),
        resume: { plan: [...plan], at: i, answers: [...answers] },
      },
    };
    return {
      // Searching a library is allowed to look at it, which is what a real search is. Scry needs
      // no flag: the top cards are readable because they are on the question, and `canIdentify`
      // reads the same list.
      state: spec.from === 'library' ? replaceSeat(asking, entry.seat, { searching: true }) : asking,
      message: `${object.description} — ${seatName(state, entry.seat)}: ${spec.prompt}`,
    };
  }
  return completeResolution(state, object, answers, plan);
}

/**
 * What a `library-top` answer does to the library: the picked cards go where the spec says, and so
 * do the ones that were looked at and not picked, where it says that too (D584).
 *
 * One function for the answer a player gives and the answer the engine gives itself, because the
 * second used to skip this entirely — see the caller in `askOrFinish`.
 *
 * With no spec the picks go to the bottom, which is what an answer whose resolution has gone could
 * only have meant: scry is the default the field describes.
 */
function applyLibraryTop(
  state: GameState, spec: CardsDecisionSpec | undefined, seat: SeatIndex, picked: readonly string[],
  /**
   * Whose library the cards are in (D2203): the chooser's, except for "look at the top card of
   * target player's library" (Rootwater Mystic, Mishra's Bauble), whose card is the target's. A card
   * put back on top of the chooser's library from another player's was listed in both libraries,
   * and the chooser then drew it out of wherever it had gone since: Totally Lost, cast every turn
   * from its owner's graveyard (sweep seed 221163).
   */
  librarySeat: SeatIndex = seat,
): GameState {
  const key = zoneKey(librarySeat, 'library');
  // Read before anything moves: the cards looked at are the top of the library *as it was asked*.
  const looked = listAt(state, key).slice(0, Math.max(0, spec === undefined ? 1 : lookOf(state, spec, seat)));
  let next = state;
  if (picked.length > 0 && spec?.chosenGoTo === 'graveyard') {
    next = moveToGraveyard(next, picked);
  } else if (picked.length > 0 && spec?.chosenGoTo === 'hand') {
    // Put into the hand, not drawn: nothing that watches a draw sees this, and it is not one.
    next = moveToHand(next, picked);
    // And shown to the table where the card says so. After the move, which clears the flag.
    if (spec.revealPicked === true) {
      for (const id of picked) next = withInstance(next, id, { revealed: true });
    }
  } else if (picked.length > 0 && (spec?.chosenGoTo === 'battlefield' || spec?.chosenGoTo === 'battlefield-tapped')) {
    // "Put … from among them onto the battlefield (tapped)" (D973), under the chooser's control.
    for (const id of picked) next = putOntoBattlefield(next, id, seat, { tapped: spec.chosenGoTo === 'battlefield-tapped' });
  } else if (picked.length > 0 && spec?.chosenGoTo === 'manifest') {
    // Manifest dread (D1524, CR 701.62): the chosen card face down as a 2/2.
    for (const id of picked) next = manifestCard(next, seat, id);
  } else if (picked.length > 0 && spec?.chosenGoTo === 'battlefield-attacking') {
    // Left on top for the effect (D1518): it knows whom to attack. See `CardsDecisionSpec.chosenGoTo`.
  } else if (picked.length > 0 && spec?.chosenGoTo === 'top') {
    // Back on top in the order picked: the first picked is the new top card (D651).
    const rest = listAt(next, key).filter((id) => !picked.includes(id));
    next = withZones(next, { [key]: [...picked, ...rest] });
  } else if (picked.length > 0) {
    const rest = listAt(next, key).filter((id) => !picked.includes(id));
    next = withZones(next, { [key]: [...rest, ...picked] });
  }
  if (spec?.restGoTo === undefined) return next;
  const rest = looked.filter((id) => !picked.includes(id));
  if (rest.length === 0) return next;
  if (spec.restGoTo === 'graveyard') return moveToGraveyard(next, rest);
  const ordered = spec.restGoTo === 'bottom-random'
    ? shuffled(rest, mulberry32(actionSeed(next.rngSeed, next.stateVersion + next.autoSeq)))
    : rest;
  const staying = listAt(next, key).filter((id) => !rest.includes(id));
  return withZones(next, { [key]: [...staying, ...ordered] });
}

/**
 * Records an answer and carries the resolution on.
 *
 * Validation is the caller's; this is the part that has to be right about the library. A search
 * ends by shuffling (CR 701.19e), which is both what the cards say and what stops the chooser
 * keeping the order they were just shown — and it closes the view onto their own library, because
 * `searching` is the only thing that opens it.
 */
export function answerDecision(
  state: GameState, chosen: readonly string[], option?: string, amount?: number, target?: Target,
): { state: GameState; message: string } {
  const pending = state.pendingDecision;
  if (pending === null) return { state, message: 'nothing to decide' };
  const object = state.stackObjects[pending.stackId];
  let next: GameState = { ...state, pendingDecision: null };
  /*
    A modal trigger's mode (D757), answered: recorded, then the ability is aimed. No answer (its
    controller left the game) removes the ability, which nobody can now choose for.
  */
  if (pending.modeChoice !== undefined || pending.modeSets !== undefined) {
    const at = option === undefined ? -1 : (pending.options ?? []).indexOf(option);
    const mode = pending.modeSets !== undefined ? pending.modeSets[at] : pending.modeChoice![at];
    const trigger = object === undefined ? undefined : abilityOrTrigger(scriptOnStack(next, object), { ...object, modes: undefined }, next.cardDefs);
    if (mode === undefined || object === undefined || trigger === undefined || !('modal' in trigger)) {
      const objects = { ...next.stackObjects };
      delete objects[pending.stackId];
      return { state: { ...next, stackObjects: objects, stackOrder: next.stackOrder.filter((id) => id !== pending.stackId) }, message: 'the ability is removed' };
    }
    return { state: aimModalTrigger(next, pending.stackId, mode, trigger as TriggerDef), message: `the mode is ${option!}` };
  }
  if (pending.from === 'library') {
    const key = zoneKey(pending.seat, 'library');
    const rng = mulberry32(actionSeed(next.rngSeed, next.stateVersion + next.autoSeq));
    next = replaceSeat(withZones(next, { [key]: shuffled(listAt(next, key), rng) }), pending.seat, {
      searching: false,
    });
    // "Whenever an opponent searches their library" (D863).
    next = raise(next, { kind: 'searches' }, pending.seat);
  }
  /*
    Scry and surveil: the cards chosen leave the top and the rest stay there, in the order they
    were already in. Done here rather than by the card, because putting them back is part of the
    keyword and not part of what the spell does afterwards — Preordain's own effect is the draw.
    No shuffle: a scry that shuffled would be a very different card.

    **Where they go is the card's to say** (`CardsDecisionSpec.chosenGoTo`, D452): the bottom of
    the library for scry, the graveyard for surveil. The spec is read back through the resume plan
    rather than carried on the pending decision, because the pending decision crosses the wire to
    every seat and this is not something a client needs to be told.
  */
  if (pending.from === 'library-top') {
    const key = zoneKey(pending.seat, 'library');
    const picked = chosen.filter((id) => pending.candidates.includes(id));
    const asked = object === undefined
      ? undefined
      : decisionSpecsFor(next, object, pending.resume.answers)[pending.resume.plan[pending.resume.at]?.specIndex ?? -1];
    // The library the candidates were taken from (D2203), which is not the chooser's for a look at
    // target player's library. Every candidate is from the one library.
    const first = pending.candidates.map((id) => next.instances[id]).find((inst) => inst !== undefined && inst.zone === 'library');
    next = applyLibraryTop(
      next, asked !== undefined && !isCountersDecision(asked) && asked.from === 'library-top' ? asked : undefined,
      pending.seat, picked, first?.zoneSeat ?? pending.seat,
    );
    // "Whenever you scry / surveil" (D991): the keyword happened, whatever was picked.
    const keyword = asked !== undefined && !isCountersDecision(asked) && 'keyword' in asked ? asked.keyword : undefined;
    if (keyword !== undefined) next = raise(next, { kind: 'scries', did: keyword }, pending.seat);
  }
  // The object leaving the stack mid-resolution should not be possible — nothing else can happen
  // while a decision is outstanding — but a resolution with nothing to resolve is simply over.
  if (object === undefined) return { state: next, message: 'that resolution is gone' };
  const answers = [...pending.resume.answers, {
    seat: pending.seat, ids: [...chosen],
    ...(option === undefined ? {} : { option }),
    ...(amount === undefined ? {} : { amount }),
    ...(target === undefined ? {} : { target }),
  }];
  return askOrFinish(next, object, pending.resume.plan, pending.resume.at + 1, answers);
}

/**
 * Which word the engine's opponent would pick for the question that is outstanding.
 *
 * Here rather than in `bot.ts` because answering it needs the *spec*, and the spec is reached
 * through `decisionSpecsFor` — the stack object says which ability is resolving and the script
 * says what it asks. The bot has no business knowing either. See `ChoiceDecisionSpec.best`.
 */
export function preferredOption(state: GameState): string | undefined {
  const pending = state.pendingDecision;
  if (pending === null || pending.options === undefined) return undefined;
  const object = state.stackObjects[pending.stackId];
  if (object === undefined) return pending.options[0];
  // With the answers so far (D1351), as the question was worked out when it was asked.
  const specs = decisionSpecsFor(state, object, pending.resume.answers);
  const spec = specs[pending.resume.plan[pending.resume.at]?.specIndex ?? -1];
  const picked = spec !== undefined && isChoiceDecision(spec)
    ? spec.best?.(state, pending.seat)
    : undefined;
  // Only a word the question actually offered: a card's own hint is still checked against the
  // list, because a hint that named something else would be a refused action and a stopped table.
  return picked !== undefined && pending.options.includes(picked) ? picked : pending.options[0];
}

/**
 * Which **cards** the engine's opponent would pick for the question that is outstanding.
 *
 * The card twin of `preferredOption`, reached the same way and for the same reason: the spec lives
 * behind `decisionSpecsFor` and the bot has no business knowing which ability is resolving. See
 * `CardsDecisionSpec.pick`, and `decideCards` for the standing answers this overrides.
 *
 * Returns undefined when the card wrote no hint, which is almost always, and filters whatever it
 * did write down to ids the question actually offered.
 */
export function preferredCards(state: GameState): readonly string[] | undefined {
  const pending = state.pendingDecision;
  if (pending === null || pending.from === undefined) return undefined;
  const object = state.stackObjects[pending.stackId];
  if (object === undefined) return undefined;
  // With the answers so far (D1351), as the question was worked out when it was asked.
  const specs = decisionSpecsFor(state, object, pending.resume.answers);
  const spec = specs[pending.resume.plan[pending.resume.at]?.specIndex ?? -1];
  if (spec === undefined || !isCardsDecision(spec)) return undefined;
  const picked = spec.pick?.(state, pending.seat, pending.candidates);
  if (picked === undefined) return undefined;
  return picked.filter((id) => pending.candidates.includes(id)).slice(0, pending.max);
}

/**
 * Which number the engine's opponent would pick for the question that is outstanding.
 *
 * The number twin of `preferredOption`, and here for the same reason: answering it needs the spec,
 * and the spec is reached through the stack object and the script. A card's own hint is clamped to
 * the range the question actually offered — a hint outside it would be a refused action and a
 * stopped table — and the bottom of the range is the fallback, because that is the answer that
 * does least.
 */
export function preferredAmount(state: GameState): number | undefined {
  const pending = state.pendingDecision;
  if (pending === null || pending.numbers === undefined) return undefined;
  const { min, max } = pending.numbers;
  const object = state.stackObjects[pending.stackId];
  if (object === undefined) return min;
  // With the answers so far (D1351), as the question was worked out when it was asked.
  const specs = decisionSpecsFor(state, object, pending.resume.answers);
  const spec = specs[pending.resume.plan[pending.resume.at]?.specIndex ?? -1];
  const picked = spec !== undefined && isNumberDecision(spec)
    ? spec.best?.(state, pending.seat)
    : undefined;
  if (picked === undefined || !Number.isFinite(picked)) return min;
  return Math.min(max, Math.max(min, Math.floor(picked)));
}

/**
 * What the outstanding question is re-aiming, for whoever has to answer it.
 *
 * The third of the same family as `preferredOption` and `preferredAmount`, and the only one that
 * does not answer the question: "where should this go" cannot be answered by the card, because the
 * card being copied is not the card asking. What the asker needs instead is three facts about the
 * object being re-aimed — which object it is, what it is pointed at now, and whether the spell's
 * own spec is `friendly` — and all three are reachable only from here, because the question's spec
 * is found through the stack object and the script.
 *
 * `friendly` is the whole of what makes this answerable at all. The bot aims at the enemy by
 * default, which is right for a copied Doom Blade and exactly wrong for a copied prevention
 * shield; the flag travels on the *copied spell's* target spec, where the card that knows put it.
 * The same hint, read the same way, as `chooseTargets` reads for a cast.
 */
export function pendingRetarget(state: GameState): {
  readonly object: string;
  readonly current: Target | undefined;
  readonly friendly: boolean;
} | undefined {
  const pending = state.pendingDecision;
  if (pending === null || pending.targetChoices === undefined) return undefined;
  const object = state.stackObjects[pending.stackId];
  if (object === undefined) return undefined;
  // With the answers so far (D1351), as the question was worked out when it was asked.
  const specs = decisionSpecsFor(state, object, pending.resume.answers);
  const spec = specs[pending.resume.plan[pending.resume.at]?.specIndex ?? -1];
  if (spec === undefined || !isTargetDecision(spec)) return undefined;
  const aimedId = spec.retargets(state, object);
  const aimed = aimedId === undefined ? undefined : state.stackObjects[aimedId];
  if (aimedId === undefined || aimed === undefined) return undefined;
  return {
    object: aimedId,
    current: aimed.targets[0],
    friendly: soleTargetSpecOf(state, aimedId)?.friendly === true,
  };
}

/** Takes a stack object off the stack, which is the first thing resolving it does. */
function popStack(state: GameState, id: string): GameState {
  const objects = { ...state.stackObjects };
  delete objects[id];
  return { ...state, stackObjects: objects, stackOrder: state.stackOrder.filter((o) => o !== id) };
}

/** The target specs a stack object was pointed with, for the fizzle check. */
export function targetSpecsFor(
  state: GameState, script: CardScript | undefined, object: StackObject,
): readonly TargetSpec[] {
  // And "target … that player controls" (D2201), narrowed to the event's player on this object.
  const own = forTheEventPlayer(object, ownTargetSpecs(state, script, object));
  // And what was spliced onto it (D1483), after its own; and a bound on X read with the X it was
  // cast with (D1577).
  return boundToX(object.spliced === undefined ? own
    : [...own, ...splicedScripts(state, object).flatMap((s, n) => (s.targets ?? []).map((spec) => ({ ...spec, modeInstance: 100 + n })))],
  object.x ?? triggerX(state, object));
}

/** A stack object's own target specs, without anything spliced onto it. */
function ownTargetSpecs(
  state: GameState, script: CardScript | undefined, object: StackObject,
): readonly TargetSpec[] {
  if (object.kind !== 'spell') return abilityOrTrigger(script, object, state.cardDefs)?.targets ?? [];
  const modes = modesOf(script, object.modes);
  if (modes.length > 0) return modeTargetSpecs(modes);
  return script?.targets ?? (script?.aura ? [script.aura.target] : []);
}

/** The scripts of the cards spliced onto a spell (D1483), in the order they were spliced. */
export function splicedScripts(state: GameState, object: StackObject): readonly CardScript[] {
  return (object.spliced ?? []).map((key) => scriptForCard(state.cardDefs[key])).filter((s): s is CardScript => s !== undefined);
}

/**
 * Begins resolving the object on top of the stack.
 *
 * Three outcomes. It is countered for having no legal target left (CR 608.2b); it stops to ask
 * somebody a question, in which case it is still on the stack and `pendingDecision` is set; or it
 * resolves there and then, which is what almost everything does.
 */
export function resolveTop(state: GameState): { state: GameState; message: string } {
  let object = stackTop(state);
  if (object === undefined) return { state, message: 'nothing to resolve' };

  const script = scriptOnStack(state, object);
  const specs = targetSpecsFor(state, script, object);

  /*
    The intervening-if clause, asked the second of its two times (CR 603.4).

    First, before anything else this resolution does: a trigger whose condition has become false
    is removed from the stack and does nothing — it does not resolve partway, and it does not
    fizzle, which is a different outcome with a different message. The window between the two asks
    is exactly the window an opponent gets, so this is the half of the rule that makes killing the
    creature an evolve trigger measured a real answer rather than a tempo loss.
  */
  const trigger = object.kind === 'triggered' ? abilityOrTrigger(script, object, state.cardDefs) : undefined;
  if (trigger?.condition !== undefined && !trigger.condition({
    state,
    source: object.source,
    controller: object.controller,
    targets: object.targets,
    x: object.x ?? 0,
    decisions: [],
    kicked: object.kicked === true,
    attacked: object.attacked,
    ...(object.attackers === undefined ? {} : { attackers: object.attackers }),
    // `aboutNow`, not the raw ids: a subject blinked in response is a new object (CR 400.7).
    ...aboutNow(state, object),
    answering: object.answering,
    subjectCounters: object.subjectCounters,
    enteringAttack: object.enteringAttack,
    ...(object.actor === undefined ? {} : { actor: object.actor }),
  })) {
    const next = popStack(state, object.id);
    const name = next.cardDefs[object.cardKey]?.name ?? 'it';
    return { state: next, message: `${name} does nothing: its condition is no longer true` };
  }

  /*
    A target that is no longer the object it was chosen as is gone, however legal it looks.

    Dropped before the fizzle check rather than inside it, so that a spell with two targets that
    lost one resolves against the one it still has and the effect never sees the other. This is
    what makes a Cloudshift in response to a Doom Blade do what the card is for.
  */
  const chosen = object.targets;
  const live = liveTargets(state, chosen, object.targetSeqs);
  if (live.length !== chosen.length) {
    /*
      A divided quantity loses the share of the target that went with it, and only that share
      (CR 608.2b). Filtered in the same breath as the targets so the two lists stay aligned
      position by position — the one thing everything downstream assumes about them — and not
      redistributed: three damage split two and one, with the two-damage creature bounced in
      response, deals one. A Cloudshift answering an Arc Lightning saves exactly what it was
      pointed at.
    */
    const was = object;
    const division = was.division === undefined
      ? undefined
      : chosen.flatMap((target, i) => (
        stillTheObject(state, target, was.targetSeqs) ? [was.division?.[i] ?? 0] : []
      ));
    object = {
      ...object, targets: live, ...(division === undefined ? {} : { division }),
      targetSlots: chosen.map((target) => (stillTheObject(state, target, was.targetSeqs) ? target : null)),
    };
    state = { ...state, stackObjects: { ...state.stackObjects, [object.id]: object } };
  }

  /*
    A spell or ability whose targets have all become illegal does not resolve at all (CR 608.2b).

    "Chose nothing" and "lost everything it chose" are different: a spell with an optional target
    that was pointed at nothing resolves, and one whose only target is gone is countered — which is
    why the count it started with decides, rather than the list that is left.
  */
  const hasTarget = chosen.length === 0
    // Gilded Drake (D1249): "This ability still resolves if its target becomes illegal".
    || specs.some((spec) => spec.resolvesAnyway === true)
    || (live.length > 0 && stillHasLegalTarget(state, specs, live, object.controller, object.source));
  if (specs.length > 0 && !hasTarget) {
    let next = popStack(state, object.id);
    const name = next.cardDefs[object.cardKey]?.name ?? 'it';
    if (object.kind === 'spell') {
      const inst = next.instances[object.id];
      if (inst !== undefined) next = spellLeavesStack(next, object, inst);
    }
    return { state: next, message: `${name} is countered: its targets are gone` };
  }

  const wanted = decisionSpecsFor(state, object);
  if (wanted.length > 0) {
    // The half of the card that comes before its question. See `CardScript.beforeDecisions`.
    /*
      Run with the asking context (D1281): the one the questions are worked out from, which is the
      effect's own less its answers. This used to be a third copy of that list, and it drifted: it
      left out the event's amount (fixed in D1280), a trigger's X (`triggerX`, so "When ~ enters,
      draw X cards, then discard a card" drew nothing), the spell itself (`resolving`), and the face
      its source showed.
    */
    const first = beforeDecisionsFor(state, object);
    const ready = first === undefined ? state : first(askingContext(state, object));
    return askOrFinish(ready, object, decisionPlan(ready, wanted, object), 0, []);
  }
  return completeResolution(state, object, []);
}

/** Finishes a resolution: the effect runs, and a permanent arrives on the battlefield. */
/**
 * Every stack object's resolution, with its controller recorded as the one putting any counters it
 * puts (D1300, `GameState.countersBy`), and the record cleared after.
 */
function completeResolution(
  state: GameState, object: StackObject, answers: readonly DecisionAnswer[],
  plan: readonly { seat: SeatIndex; specIndex: number }[] = [],
): { state: GameState; message: string } {
  const done = resolveObject({ ...state, countersBy: object.controller }, object, answers, answerStartsOf(plan, answers));
  const { countersBy: _put, ...rest } = done.state;
  // "End the turn" (D1597): carried out now that the resolution that asked for it is over.
  if (rest.endingTurn === true) return { state: endTheTurn(rest, object), message: `${done.message}; the turn ends` };
  return { ...done, state: rest };
}

/**
 * Ending the turn (D1597, CR 723.1): every spell and ability on the stack is exiled, the resolving
 * spell included (a), creatures are removed from combat (c), and the game skips straight to the
 * cleanup step (d), whose turn-based actions happen as always: a discard to hand size, damage wearing
 * off, "until end of turn" ending. Nothing that would have happened in the skipped steps does: an
 * "at the beginning of the end step" ability does not trigger.
 */
function endTheTurn(state: GameState, resolved: StackObject): GameState {
  const { endingTurn: _ending, ...rest } = state;
  let next: GameState = rest;
  // The spell that ended it, which has just left the stack for a graveyard.
  if (resolved.kind === 'spell' && next.instances[resolved.id]?.zone === 'graveyard') next = exileCard(next, resolved.id);
  for (const id of next.stackOrder) {
    const object = next.stackObjects[id];
    if (object?.kind === 'spell' && next.instances[id]?.zone === 'stack') next = exileCard(next, id);
  }
  next = { ...next, stackOrder: [], stackObjects: {}, combat: EMPTY_COMBAT, pendingDecision: null, pendingChoice: null };
  return advanceStep({ ...next, step: 'end', passed: [] });
}

/**
 * Where each question's answers begin, from the plan that asked them (D1855). See
 * `EffectContext.answerStarts`.
 *
 * Every plan entry ends as exactly one answer — a question skipped is answered empty, keeping its
 * place — so entry `i` of the plan is answer `i`. Should the two ever disagree in length that is
 * not true, and nothing is handed on: the effect falls back to one answer per question rather than
 * reading from a place this cannot vouch for.
 */
function answerStartsOf(
  plan: readonly { specIndex: number }[], answers: readonly DecisionAnswer[],
): number[] | undefined {
  if (plan.length === 0 || plan.length !== answers.length) return undefined;
  const last = Math.max(...plan.map((entry) => entry.specIndex));
  const starts: number[] = [];
  for (let k = 0; k <= last + 1; k++) {
    const at = plan.findIndex((entry) => entry.specIndex >= k);
    starts.push(at < 0 ? plan.length : at);
  }
  return starts;
}

function resolveObject(
  state: GameState, object: StackObject, answers: readonly DecisionAnswer[],
  answerStarts?: readonly number[],
): { state: GameState; message: string } {
  let next = popStack({ ...state, pendingDecision: null }, object.id);
  const script = scriptOnStack(next, object);

  /*
    An answer with a price on it, paid before the effect runs (CR 601.2h).

    Extort is the card that needed this: "you may pay {W/B}" is a question whose *answer* costs
    mana, and the card cannot pay it itself — paying means tapping lands, and the only thing that
    taps lands is this file. So the engine pays here, between the question being answered and the
    effect being run, and the effect reads an answer that has already been paid for.

    The affordability check at ask time (see `askOrFinish`) is what makes this safe, and it is
    re-asked here rather than trusted: nothing can spend this seat's mana between the two moments,
    but a client is free to send an `auto:decide` naming a word that was never offered, and an
    unpaid extort that drained an opponent anyway would be the engine lying about a cost.
  */
  // Worked out with the answers given (D1351): Flash's price is the creature it put in.
  const priced = decisionSpecsFor(next, object, answers)
    .flatMap((spec) => (isChoiceDecision(spec) && spec.payIfChosen !== undefined
      ? [{ price: spec.payIfChosen, everyone: spec.who === 'each-opponent' || spec.who === 'each-player' || spec.who === 'each-player-from-you' }]
      : []));
  let paidAnswers = answers;
  /*
    Every seat that chose the price pays it (D1693): a question asked of each opponent is one answer
    per seat, and before this only the first of them was charged. An answer is charged once, so two
    questions printing the same word are each paid by their own answer.
  */
  const charged = new Set<number>();
  const owed: { readonly price: (typeof priced)[number]['price']; readonly at: number }[] = [];
  for (const { price, everyone } of priced) {
    const each = paidAnswers.flatMap((answer, at) => (answer.option === price.option && !charged.has(at) ? [at] : []));
    for (const at of everyone ? each : each.slice(0, 1)) { charged.add(at); owed.push({ price, at }); }
  }
  for (const { price, at: chosen } of owed) {
    const seat = paidAnswers[chosen]!.seat;
    if (!canPayForAnswer(next, seat, price)) {
      // Not payable after all, so the answer was never available: it reads as the first option,
      // which is the word the card puts first for exactly this reason.
      const fallback = decisionSpecsFor(next, object, answers)
        .flatMap((spec) => (isChoiceDecision(spec) ? [spec.options[0]] : []))[0];
      paidAnswers = paidAnswers.map((answer, i) => (i === chosen
        ? { ...answer, ...(fallback === undefined ? {} : { option: fallback }) }
        : answer));
      continue;
    }
    if (price.energy !== undefined) next = spendEnergy(next, seat, price.energy);
    else {
      // Mana, then life (D2269: both when the answer prices both).
      if (price.cost !== undefined || price.life === undefined) next = payFrom(next, seat, parseManaCost(price.cost ?? ''), 0).state;
      if (price.life !== undefined) next = loseLife(next, seat, price.life);
    }
  }
  answers = paidAnswers;
  /*
    And an X answered for a price (D1379): "you may pay {X}". Only where every question up to it is
    the controller's alone, so the answer's position is the question's. Paid after the yes-or-no's
    own price, which is the fixed part of "{X}{R}"; an X no longer payable reads as nought.
  */
  {
    const specs = decisionSpecsFor(next, object, answers);
    /*
      And join forces' one question asked of every player (D2099): "Starting with you, each player
      may pay any amount of mana". With that as the only question, every answer is one seat's, and
      each seat pays for its own.
    */
    const only = specs.length === 1 ? specs[0]! : undefined;
    if (only !== undefined && isNumberDecision(only) && only.payX !== undefined && only.who === 'each-player') {
      answers = answers.map((answer) => {
        const amount = answer.amount ?? 0;
        if (amount <= 0) return answer;
        const cost = paidXCost(only.payX!, amount);
        if (!canPayForAnswer(next, answer.seat, { cost })) return { ...answer, amount: 0 };
        next = payFrom(next, answer.seat, parseManaCost(cost), 0).state;
        return answer;
      });
    }
    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i]!;
      if (!isNumberDecision(spec) || spec.payX === undefined) continue;
      if (!specs.slice(0, i + 1).every((s) => s.who === 'controller')) continue;
      const answer = answers[i];
      const amount = answer?.amount ?? 0;
      if (answer === undefined || amount <= 0) continue;
      const cost = paidXCost(spec.payX, amount);
      if (!canPayForAnswer(next, answer.seat, { cost })) {
        answers = answers.map((a, j) => (j === i ? { ...a, amount: 0 } : a));
        continue;
      }
      next = payFrom(next, answer.seat, parseManaCost(cost), 0).state;
    }
  }

  const ctx: EffectContext = {
    state: next,
    /*
      The card this resolution is from.

      `source` is the same as `id` for every spell that was cast — both are its card instance — and
      for a *copy* of a spell it is the original's card, which is the one that still exists. So
      reading `source` is right in both cases and the ternary this used to be was not: a copy's own
      id is nothing in `instances`, and an effect that went looking for its characteristics there
      would find a spell with no card. See `copySpellOnStack`.
    */
    source: object.source,
    controller: object.controller,
    targets: object.targets,
    x: object.x ?? triggerX(next, object),
    decisions: answers,
    ...(answerStarts === undefined ? {} : { answerStarts }),
    kicked: object.kicked === true,
    // The spell itself, for "if this spell was cast from a graveyard" (D715).
    ...(object.kind === 'spell' ? { resolving: object } : {}),
    attacked: object.attacked,
    ...(object.attackers === undefined ? {} : { attackers: object.attackers }),
    ...(object.eventAmount === undefined ? {} : { eventAmount: object.eventAmount }),
    /*
      Which permanent it is about, for a trigger that has to say "that creature" — and which
      creature it blocked, for the other half of the same question.

      Through `aboutNow` rather than read off the object, because an id is not an identity across
      a zone change: a creature blinked while this ability sat on the stack comes back wearing the
      same id and is a different object (CR 400.7). Both ids go the same way because both answer
      "which object", and the Basilisk reads the second one.
    */
    ...aboutNow(state, object),
    // What this ability is about, for a ward that has to counter a particular object.
    answering: object.answering,
    // And what that permanent had on it before the event, for one that counts counters that are
    // gone by now. See `StackObject.subjectCounters`.
    subjectCounters: object.subjectCounters,
    // And its size as the event happened (D1020), for "equal to its toughness" once it has gone.
    ...(object.subjectStats === undefined ? {} : { subjectStats: object.subjectStats }),
    // And the attack it is about to join, for a ninja arriving mid-combat.
    enteringAttack: object.enteringAttack,
    // And whose action it was, for one that has to say "that player".
    actor: object.actor,
    // And what was sacrificed to pay for it, for one that measures the thing given up.
    sacrificed: object.sacrificedStats,
    // And its source's counters, when the source itself was the sacrifice (D1452).
    ...(object.sourceCounters === undefined ? {} : { sourceCounters: object.sourceCounters }),
    // And its source's host, when a cost moved the source away (D1521).
    ...(object.hostWas === undefined ? {} : { hostWas: object.hostWas }),
    // And the power tapped to pay for it, for a station (D637).
    ...(object.tappedPower === undefined ? {} : { tappedPower: object.tappedPower }),
    // And the face its source showed when it was put on the stack, for CR 701.28f (D592).
    ...(object.kind === 'spell' ? {} : { sourceFace: object.cardKey }),
    // And how a divided quantity was split, for the one card shape that announces numbers with
    // its targets. Filtered to match `targets` above.
    ...(object.division === undefined ? {} : { division: object.division }),
  };

  if (object.kind === 'spell') {
    const inst = next.instances[object.id];
    const def = next.cardDefs[object.cardKey];
    const isPermanent = inst !== undefined && isPermanentCard(def);
    const modes = modesOf(script, object.modes);
    /*
      Which effect this spell has is a question for the first time here, and the answer is on the
      stack object.

      An overloaded spell runs the card's *other* effect (CR 702.96a): "each instance of target"
      became "each", which is a different sentence rather than a bigger number, so the card writes
      it out as its own function and this picks between them. Checked before the modes because a
      card cannot be both — nothing printed has overload and modes, and if one did, the overload
      text would be what replaced the modal text.
    */
    // Ascend on an instant or sorcery (D762, CR 702.131a): checked once, as it resolves, first.
    if (script?.ascend === true && next.seats[object.controller]?.citysBlessing !== true
      && listAt(next, zoneKey(object.controller, 'battlefield')).length >= 10) {
      next = blessSeat(next, object.controller);
    }
    if (object.overloaded === true && script?.overload !== undefined) {
      next = script.overload.onResolve({ ...ctx, state: next });
    }
    /*
      Splice (D1483, CR 702.47b): the spell's own effect sees its own targets and questions only,
      and each spliced card's effect then runs in turn with the ones after, as a mode's do.
    */
    else {
      const spliced = splicedScripts(next, object);
      const ownTargets = ownTargetSpecs(next, script, object).reduce((n, spec) => n + targetCount(spec), 0);
      const ownAsks = (modes.length > 0 ? modes.flatMap((mode) => [...(mode.decisions ?? [])]) : script?.decisions ?? []).length;
      const own = spliced.length === 0 ? ctx : { ...ctx, targets: ctx.targets.slice(0, ownTargets), decisions: ctx.decisions.slice(0, ownAsks) };
      // A modal spell's effect is its chosen modes, in printed order; everything else has one.
      if (modes.length > 0) next = runModes(next, modes, { ...own, state: next });
      else if (script?.onResolve) next = script.onResolve({ ...own, state: next });
      if (spliced.length > 0) {
        next = runModes(next, spliced.map((s) => ({ description: '', targets: s.targets, decisions: s.decisions, effect: s.onResolve ?? ((c) => c.state) })) as readonly ModeDef[],
          { ...ctx, state: next, targets: ctx.targets.slice(ownTargets), decisions: ctx.decisions.slice(ownAsks) });
      }
    }
    /*
      Awaken (D932): the land chosen as the spell was cast, if it is still a land its caster controls,
      gets N +1/+1 counters and becomes a 0/0 Elemental creature with haste for good. After the
      spell's own effect, as the printed "also" says.
    */
    if (object.awakenOn !== undefined && script?.awaken !== undefined) {
      const land = next.instances[object.awakenOn];
      if (land !== undefined && land.zone === 'battlefield' && land.zoneSeat === object.controller
        && hasType(characteristicsOf(next, land).typeLine, 'land')) {
        next = addCounters(next, land.id, '+1/+1', script.awaken.n);
        // The land is the effect's source: a permanent effect leaves with its source, and the spell
        // is about to be in a graveyard.
        next = pump(next, [land.id], land.id, object.controller, {
          addTypes: ['Creature'], addSubtypes: ['Elemental'], setPower: 0, setToughness: 0,
          keywords: ['haste'], duration: 'permanent',
        });
      }
    }
    /*
      Mox Diamond (D714, `CardScript.entersByDiscarding`): the land chosen is discarded and the
      permanent arrives; with none, it goes to its owner's graveyard instead of the battlefield.
    */
    let replacedArrival = false;
    /*
      A copy of a permanent spell resolves into a token that is a copy of it (CR 707.10f, D923): a
      casualty copy of Rooftop Nuisance is a second Nuisance. The copy has no card, so the token is
      made from the card's own definition, under its key, so it has the same script.
    */
    if (object.copyOf !== undefined && inst === undefined && def !== undefined && isPermanentCard(def)) {
      next = createToken(next, object.controller, def, 1, object.cardKey);
    }
    if (isPermanent && inst !== undefined && script?.entersByDiscarding === 'land') {
      const land = ctx.decisions[0]?.ids[0];
      const landInst = land === undefined ? undefined : next.instances[land];
      if (landInst !== undefined && landInst.zone === 'hand' && landInst.zoneSeat === object.controller) {
        next = relocate(next, landInst, 'graveyard', landInst.owner, 'bottom');
      } else {
        next = relocate(next, requireInstance(next, inst.id), 'graveyard', inst.owner, 'bottom');
        replacedArrival = true;
      }
    }
    /*
      Mutate (D1987, CR 702.140b): a mutating creature spell whose target is still a non-Human
      creature its caster owns merges with it rather than entering; with the target gone or no
      longer legal it is an ordinary creature spell and enters on its own.
    */
    if (isPermanent && inst !== undefined && !replacedArrival && object.mutating === true) {
      const host = object.targets.find((t) => t.kind === 'card');
      const hostInst = host?.kind === 'card' ? next.instances[host.id] : undefined;
      if (host !== undefined && hostInst?.zone === 'battlefield' && characteristicsOf(next, hostInst).isCreature
        && MUTATE_TARGET.filter!(next, host, object.controller)) {
        const answer = ctx.decisions[ctx.decisions.length - 1]?.option;
        next = mutateOnto(next, inst.id, hostInst.id, answer !== MUTATE_UNDER);
        replacedArrival = true;
      }
    }
    if (isPermanent && inst !== undefined && !replacedArrival) {
      // A Room cast as one door arrives with that door unlocked (D1298, CR 709.5c).
      const roomFaces = next.cardDefs[inst.defKey]?.faces;
      const castDoor = roomFaces?.kind === 'split' && inst.castAs !== undefined
        ? roomFaces.cards.findIndex((face) => defKeyFor(face) === inst.castAs) : -1;
      /*
        A transforming card cast as its back face (D1715, disturb) enters as that face (CR 712.14):
        `defKey` points at it and `printedDefKey` keeps the card, as a transformed permanent's do,
        so it is the front face again wherever it goes next.
      */
      if (roomFaces?.kind === 'transform' && inst.castAs !== undefined && roomFaces.cards.some((face) => defKeyFor(face) === inst.castAs)) {
        next = withInstance(next, inst.id, { defKey: inst.castAs, printedDefKey: inst.defKey });
      }
      next = relocate(next, requireInstance(next, inst.id), 'battlefield', object.controller, 'bottom');
      if (castDoor >= 0 && roomFaces!.cards.some((face) => /\bRoom\b/.test(face.typeLine))) {
        next = withInstance(next, inst.id, { doors: roomFaces!.cards.map((_face, i) => i === castDoor) });
        // The door unlocks as the Room enters, so its "When you unlock this door" triggers (CR 709.5).
        next = raise(next, { kind: 'door-unlocked', door: castDoor }, object.controller, inst.id);
      }
      // Edgar's "that artifact enters tapped" (D1289): it arrives tapped.
      if (object.yardTapped === true) next = withInstance(next, inst.id, { tapped: true });
      /*
        Sneak's "enters tapped and attacking" (D1482): the attack the returned creature was making,
        joined by a creature (CR 506.3a: never declared, so no attack trigger). Not a creature, and
        it only arrives tapped.
      */
      if (object.enteringAttack !== undefined) {
        next = withInstance(next, inst.id, { tapped: true });
        const arrived = next.instances[inst.id];
        if (arrived !== undefined && characteristicsOf(next, arrived).isCreature) {
          next = {
            ...next,
            combat: {
              ...next.combat,
              attacks: [...next.combat.attacks, {
                attacker: inst.id, defender: object.enteringAttack.defender,
                ...(object.enteringAttack.planeswalker === undefined ? {} : { planeswalker: object.enteringAttack.planeswalker }),
                blockers: [],
                ...(arrived.objectSeq === undefined ? {} : { attackerSeq: arrived.objectSeq }),
              }],
            },
          };
        }
      }
      // Overflow Submatrix's "enters with a finality counter on it" (D1289).
      if (object.yardFinality === true) next = addCounters(next, inst.id, 'finality', 1);
      /*
        And that it was cast, and from where (D607): see `GameState.castPermanents`. Before the
        arrival is announced, for the evoke marker's reason below — the intervening "if you cast it"
        is asked as the entry trigger triggers.
      */
      next = {
        ...next,
        castPermanents: {
          ...(next.castPermanents ?? {}),
          [inst.id]: {
            from: object.castFrom ?? 'hand', seq: next.instances[inst.id]?.objectSeq ?? 0,
            // And the colours spent on it (D742): "if {U} was spent to cast it".
            ...((object.colorsSpent ?? []).length > 0 ? { colors: [...object.colorsSpent!] } : {}),
            // And how much of each (D1319): adamant's "if at least three white mana was spent".
            ...(object.spentByType === undefined ? {} : { spent: object.spentByType }),
          },
        },
      };
      /*
        Necromancy cast when a sorcery couldn't have been (D727): the permanent it becomes is
        sacrificed at the beginning of the next cleanup step, by an engine-known delayed ability
        that is a trigger like any other (and, since D727, gets its priority in that cleanup step).
      */
      if (script?.castAsThoughFlash === 'sacrifice-at-cleanup' && object.castOutsideSorceryTiming === true) {
        next = scheduleDelayed(next, {
          source: inst.id, controller: object.controller, abilityIndex: -1, step: 'cleanup', of: 'any',
          subject: inst.id, builtin: 'sacrifice', description: `sacrifice ${next.cardDefs[inst.defKey]?.name ?? 'it'}`,
        });
      }
      /*
        "Enters the battlefield with N +1/+1 counters on it" (CR 614.1c), applied here because
        this is the only place the X it was cast for is known: a creature put onto the battlefield
        by something else — reanimated, or made as a token — enters with X of zero, which is what
        the rules say rather than a simplification.
      */
      /*
        "If its evoke cost was paid" — recorded on the permanent as it arrives (CR 702.74a).

        Here for the same reason `entersWith` is here: this is the last moment anything knows how
        the spell was paid for. The stack object is about to be gone, and the trigger that reads
        this fact resolves afterwards, from the battlefield, where a Mulldrifter cast for {4}{U}
        and one cast for {2}{U} are the same card.

        Before the arrival is announced, which matters: `settle` is what puts the card's entry
        triggers on the stack, and the sacrifice trigger's intervening-if clause is asked as it
        triggers (CR 603.4). A counter written afterwards would be a counter written too late.
      */
      if (object.evoked === true) next = addCounters(next, inst.id, EVOKED, 1);
      // Impending (D1097): its time counters and the marker that it was impended, as it arrives.
      if (object.impended === true && script?.impending !== undefined) {
        next = addCounters(addCounters(next, inst.id, IMPENDED, 1), inst.id, TIME, script.impending.n);
      }
      // Devour and amplify (D907): what was chosen as the spell resolved, counted onto it as it arrives.
      if (script?.entersCounting !== undefined) {
        const { kind, n } = script.entersCounting;
        const chosen = (ctx.decisions[0]?.ids ?? []).filter((id) => {
          const card = next.instances[id];
          return card !== undefined && card.zoneSeat === object.controller
            && card.zone === (kind === 'devour' ? 'battlefield' : 'hand') && id !== inst.id;
        });
        if (kind === 'devour' && chosen.length > 0) next = sacrifice(next, chosen);
        if (chosen.length > 0) next = addCounters(next, inst.id, '+1/+1', n * chosen.length);
      }
      // Sunburst and converge (D917): counters for each colour of mana spent on this spell.
      if (script?.sunburst !== undefined && (object.coloursSpent ?? 0) > 0) {
        const arrived = next.instances[inst.id];
        const creature = arrived !== undefined && characteristicsOf(next, arrived).isCreature;
        const counter = script.sunburst.counter === 'auto' ? (creature ? '+1/+1' : 'charge') : script.sunburst.counter;
        next = addCounters(next, inst.id, counter, script.sunburst.n * object.coloursSpent!);
      }
      /*
        And kicked, which is the same record for the same reason (D561): the trigger that asks
        "if it was kicked" resolves from the battlefield, after this stack object has gone.

        The counters "it enters with if it was kicked" go on here too and not in
        `arrivalReplacements`: that pass serves every arrival, and only a spell can have been
        kicked. Additive with `entersWith`, which the arrival pass still applies.
      */
      // "Escapes with N +1/+1 counters on it" (D577): the same kind of record, for the same reason.
      if (object.escaped === true && (script?.escape?.counters ?? 0) > 0) {
        next = addCounters(next, inst.id, '+1/+1', script!.escape!.counters!);
      }
      // And that it escaped at all (D1370), for "sacrifice it unless it escaped".
      if (object.escaped === true) next = addCounters(next, inst.id, ESCAPED, 1);
      // Surge (D928), and prowl and freerunning (D935): cast for that cost, for "if its surge cost
      // was paid" and "if its prowl cost was paid". One marker: a card has only one of the three.
      if (object.spectacled === true && (script?.spectacle?.surge === true || script?.spectacle?.prowl === true
        || script?.spectacle?.freerunning === true)) next = addCounters(next, inst.id, SURGED, 1);
      // Squad (D924): how many times its cost was paid, for its entry trigger to read.
      if (script?.squad !== undefined && (object.replicated ?? 0) > 0) {
        next = addCounters(next, inst.id, SQUADDED, object.replicated!);
      }
      if (object.kicked === true) {
        // How many times it was kicked (D1100): a multikicker's count, both of a double kicker, or once.
        next = addCounters(next, inst.id, KICKED, object.kickCount ?? (object.kickedWith === 'both' ? 2 : 1));
        // Which of a double kicker's kickers (D1099), and what each makes it enter with.
        const paid = object.kickedWith ?? 'first';
        if (paid !== 'second') next = addCounters(next, inst.id, KICKED_FIRST, 1);
        if (paid !== 'first') next = addCounters(next, inst.id, KICKED_SECOND, 1);
        for (const entry of script?.kickerEntersWith ?? []) {
          if (paid !== 'both' && paid !== entry.by) continue;
          next = addCounters(next, inst.id, entry.counter, entry.amount);
          if (entry.keywords !== undefined && entry.keywords.length > 0) {
            next = pump(next, [inst.id], inst.id, object.controller, { keywords: [...entry.keywords], duration: 'permanent' });
          }
        }
        const kickedWith = script?.kickedEntersWith;
        if (kickedWith !== undefined) {
          next = addCounters(next, inst.id, kickedWith.counter, kickedWith.amount);
          if (kickedWith.keywords !== undefined && kickedWith.keywords.length > 0) {
            next = pump(next, [inst.id], inst.id, object.controller, {
              keywords: [...kickedWith.keywords], duration: 'permanent',
            });
          }
        }
      }
      /*
        And dash, which is the same read with both consequences arranged on the spot (CR 702.109a).

        Here rather than on the card, which is the difference from evoke: evoke's sacrifice is a
        triggered ability printed on the card, and dash's haste and return are part of **this
        resolution** — nothing goes on the stack for them, so there is no window for an opponent to
        kill the creature between arriving and gaining haste.

        The return is a delayed trigger because that is what the card says it is (CR 603.7): once
        created it stops belonging to the permanent, so a dashed creature that is killed, exiled or
        bounced before the end step leaves the ability behind doing nothing, which is the rule. The
        ability itself lives on the card as its one `delayed` trigger — the arrangement unearth's
        end-step exile already uses — so it gets a resolution path and a description for free.
      */
      if (object.dashed === true) {
        // Warp (D931) takes dash's path without the haste or the marker; its trigger exiles.
        if (script?.dash?.blitz === true) {
          // Blitz (D933): haste, and the marker its dies draw asks.
          next = addCounters(next, inst.id, BLITZED, 1);
          next = pump(next, [inst.id], inst.id, object.controller, { keywords: ['haste'], duration: 'permanent' });
        } else if (script?.dash?.warp !== true) {
          next = addCounters(next, inst.id, DASHED, 1);
          next = pump(next, [inst.id], inst.id, object.controller, { keywords: ['haste'] });
        }
        const index = dashReturnIndex(script);
        if (index >= 0) {
          next = scheduleDelayed(next, {
            source: inst.id,
            controller: object.controller,
            abilityIndex: index,
            step: 'end',
            // `any` rather than `you`: "the next end step" is this turn's, and a creature dashed
            // on somebody else's turn — which flash or a cast trigger could do — goes back at the
            // end of *that* one, which is what the printed card says.
            of: 'any',
            subject: inst.id,
            description: script?.dash?.warp === true ? `exile ${def?.name ?? 'it'} (warp)`
              : script?.dash?.blitz === true ? `sacrifice ${def?.name ?? 'it'} (blitz)` : `return ${def?.name ?? 'it'} to its owner's hand`,
          });
        }
      }
      /*
        Only the X half is applied here now (D560). A **printed number** is the same for every way
        of arriving, so it lives in `arrivalReplacements`, which every arrival passes through; an X
        is known only to the spell that was cast for it, which is this one.
      */
      const arrives = script?.entersWith;
      if (arrives !== undefined && arrives.amount === 'x') {
        // Or the mana spent on it (D1514): "equal to the amount of mana spent to cast it".
        // Or the instants and sorceries delve exiled for it (D1780).
        const amount = arrives.spent === true ? object.manaSpent ?? 0
          : arrives.delvedInstantsAndSorceries === true ? object.delvedInstantsAndSorceries ?? 0
          : object.x ?? 0;
        if (amount > 0) next = addCounters(next, inst.id, arrives.counter, amount);
      }
      // A clone's "enters with an additional +1/+1 counter" (D1429), decided as it resolved.
      const pendingCounters = next.instances[inst.id]?.pendingCounters;
      if (pendingCounters !== undefined) {
        next = withInstance(next, inst.id, { pendingCounters: undefined });
        if (next.instances[inst.id]?.zone === 'battlefield') {
          for (const [counter, amount] of Object.entries(pendingCounters)) next = addCounters(next, inst.id, counter, amount);
        }
      }
      // And the X itself, for its enters abilities that say "X" (D985, CR 107.3m).
      if ((object.x ?? 0) > 0 && next.instances[inst.id]?.zone === 'battlefield') {
        next = withInstance(next, inst.id, { castX: object.x! });
      }
      // And the mana spent on it (D1513), for "the amount of mana spent to cast it".
      if ((object.manaSpent ?? 0) > 0 && next.instances[inst.id]?.zone === 'battlefield') {
        next = withInstance(next, inst.id, { castManaSpent: object.manaSpent! });
      }
      /*
        Riot and unleash (CR 702.136a, 702.98a): the answer to the question this spell asked as it
        began to resolve, acted on as the permanent arrives.

        Here and not in a trigger because both are replacement effects: the creature **enters
        with** the counter or with haste, so there is no moment at which it is on the battlefield
        without them and nothing an opponent can respond to. The counter is added to whatever
        `entersWith` puts there — Arcbound Slasher prints modular 4 and riot, and is a 5/5
        or a hasty 4/4.

        Riot's haste has no duration because the card gives it none: it is the creature's for as
        long as it is this object, which is what a permanent effect whose source is the creature
        itself amounts to — it goes when the creature does.

        A spell that asked nothing has no answer and gets neither. That is every way of arriving
        other than being cast: D560 moved the *printed* counters to `arrivalReplacements`, which
        every arrival passes through, but this one needs somebody to ask and only a resolving
        spell can.
      */
      /*
        "As ~ enters, choose a creature type / a color" (D641, CR 614.12): the answer is the
        permanent's from the moment it arrives, so the statics installed on arrival — which run
        after this — are filled in with it. Nothing installs them here.
      */
      if (script?.entersChoice === 'creature-type' || script?.entersChoice === 'color' || script?.entersChoice === 'card-name'
        || script?.entersChoice === 'number' || script?.entersChoice === 'opponent') {
        const answer = chosenOption(ctx);
        const chosen = answer === null ? undefined : chosenRecord(script.entersChoice, answer, next, object.controller);
        if (chosen !== undefined) next = withInstance(next, inst.id, { chosen });
      } else if (script?.entersChoice === 'read-ahead') {
        /*
          Read ahead (D1396): the chosen number of lore counters, and only that chapter triggers
          (CR 714.3b). Chapter I is the ordinary arrival's first counter, so it is left to it.
        */
        const answer = chosenOption(ctx);
        const n = answer === null ? 1 : READ_AHEAD_CHAPTERS.indexOf(answer as typeof READ_AHEAD_CHAPTERS[number]) + 1;
        if (n > 1) {
          next = addCounters(next, inst.id, 'lore', n);
          next = raise(next, { kind: 'chapter', n }, next.instances[inst.id]?.zoneSeat ?? object.controller, inst.id);
        }
      } else if (script?.entersChoice === 'tribute') {
        // Tribute (D1374): the opponent's answer, as it arrives; nothing when it was declined.
        if (chosenOption(ctx) === TRIBUTE_PAID) {
          next = addCounters(addCounters(next, inst.id, '+1/+1', script.tribute ?? 0), inst.id, TRIBUTED, 1);
        }
      } else if (script?.entersChoice !== undefined) {
        const answer = chosenOption(ctx);
        if (answer === ENTERS_COUNTER_OPTION) next = addCounters(next, inst.id, '+1/+1', 1);
        else if (answer !== null && script.entersChoice === 'riot') {
          next = pump(next, [inst.id], inst.id, object.controller, {
            keywords: ['haste'], duration: 'permanent',
          });
        }
      }
      if (script?.aura) {
        const host = object.targets.find((t) => t.kind === 'card');
        // Animate Dead (D722): the card comes back first, under the Aura's controller, and is the host.
        if (host && host.kind === 'card' && script.aura.reanimates === true) {
          const card = next.instances[host.id];
          if (card !== undefined && card.zone === 'graveyard') {
            next = putOntoBattlefield(next, host.id, object.controller);
            next = withInstance(next, host.id, { animatedBy: inst.id });
          }
        }
        if (host && host.kind === 'card') {
          next = withInstance(next, inst.id, { attachedTo: host.id });
          next = addAuraEffect(next, inst.id, object.controller, host.id, script);
        }
        // "Enchant player" (D765): attached to the player it was aimed at.
        const player = object.targets.find((t) => t.kind === 'player');
        if (!host && player !== undefined && player.kind === 'player') {
          next = withInstance(next, inst.id, { enchantedSeat: player.seat });
        }
      }
      /*
        And a bestowed creature, which arrives **attached** rather than as a creature of its own
        (CR 702.103b).

        The same two lines the aura above runs, with the effect read from the bestow declaration
        instead: a card with bestow has two bodies' worth of text, and this is the half that
        applies to somebody else. The `bestowed` flag is already on the card — it was set as the
        spell was announced — so nothing here has to say that this permanent is an Aura; it has
        been one since it went on the stack.
      */
      if (object.bestowed === true && script?.bestow !== undefined) {
        const host = object.targets.find((t) => t.kind === 'card');
        if (host && host.kind === 'card') {
          next = withInstance(next, inst.id, { attachedTo: host.id });
          next = addBestowEffect(next, inst.id, object.controller, host.id, script.bestow.effect);
        }
      }
      // `relocate` above recorded the arrival; `settle` announces it, and `settle` is also where
      // this permanent's own statics are installed — see the arrivals loop there. Applying them
      // here as well was the bug: a permanent that arrived any *other* way got none.

    // Only while the card is still on the stack (CR 608.2n, D1349): Approach of the Second Sun puts
    // itself into its library as it resolves, and is not then sent to the graveyard as well.
    } else if (inst !== undefined && !replacedArrival && next.instances[inst.id]?.zone === 'stack') {
      /*
        Rebound, which is a third destination and a promise (CR 702.88a): the card goes to exile
        rather than to a graveyard, and a delayed trigger for its controller's **next upkeep**
        offers the free cast.

        Here rather than inside `spellLeavesStack` for the reason the adventure branch there gives
        from the other side: this is the only call site that knows the spell resolved, and a
        countered rebound spell goes to the graveyard like any other. And the scheduling has to
        happen where the card's script is in hand anyway — the ability lives on the card, the way
        dash's return and unearth's exile do.

        The index check is the belt: a card with `rebound` and no delayed upkeep trigger would
        otherwise be exiled with nothing to bring it back, which is strictly worse than the card
        not having the keyword. A test holds the pairing; this keeps a mistake in it cheap.
      */
      const reboundAt = object.rebounding === true ? reboundCastIndex(script) : -1;
      /*
        Cipher (D936, CR 702.99a): the spell's last question named the creature to encode it on,
        and it is encoded only if that is still a creature its controller controls. A copy is not a
        card and cannot be exiled encoded (CR 707.10), so a cast copy goes the way copies go.
      */
      const cipherId = script?.cipher === true && object.copyOf === undefined && inst.cardCopy !== true
        ? ctx.decisions[(script.decisions?.length ?? 0) - 1]?.ids[0] : undefined;
      const cipherHost = cipherId === undefined ? undefined : next.instances[cipherId];
      const encodes = cipherHost !== undefined && cipherHost.zone === 'battlefield'
        && cipherHost.zoneSeat === object.controller && characteristicsOf(next, cipherHost).isCreature;
      if (encodes) {
        next = exileCard(next, inst.id);
        next = withInstance(next, inst.id, {
          encodedOn: { id: cipherHost.id, ...(cipherHost.objectSeq === undefined ? {} : { seq: cipherHost.objectSeq }) },
        });
        // The ability is the card's last granted trigger (the compiler appends it), and the effect's
        // source is the creature, so it ends as the creature leaves (CR 702.99c).
        next = pump(next, [cipherHost.id], cipherHost.id, object.controller, {
          grants: [(script?.grantedTriggers?.length ?? 1) - 1], encodedCard: inst.id, duration: 'permanent',
        });
      } else if (reboundAt >= 0) {
        next = exileCard(next, inst.id);
        next = scheduleDelayed(next, {
          source: inst.id,
          controller: object.controller,
          abilityIndex: reboundAt,
          step: 'upkeep',
          // `you` rather than `any`: the printed card says *your* next upkeep, so a spell cast on
          // somebody else's turn waits for the caster's own.
          of: 'you',
          subject: inst.id,
          description: `cast ${def?.name ?? 'it'} from exile without paying its mana cost`,
        });
      } else if (script?.exilesItselfAsItResolves === true) {
        // "Exile ~." (D733): exile in place of the graveyard, as it resolves.
        next = exileCard(next, inst.id);
        // "… with three time counters on it" (D1130): suspended again.
        const timed = script.exilesWithTimeCounters ?? 0;
        if (timed > 0 && next.instances[inst.id]?.zone === 'exile') next = addCounters(next, inst.id, TIME, timed);
      } else if (next.instances[inst.id]?.returnsToHandAsItResolves === true && object.flashback !== true && object.yardExile !== true) {
        // "Return ~ to its owner's hand" as it resolved (D1443): buyback's ending.
        const { returnsToHandAsItResolves: _done, ...card } = next.instances[inst.id]!;
        next = moveToHand({ ...next, instances: { ...next.instances, [inst.id]: card } }, [inst.id]);
      } else if (script?.bottomsItselfAsItResolves === true && object.flashback !== true) {
        // "Put ~ on the bottom of its owner's library" (D2087): only on resolving, and not past flashback.
        next = putOnBottomOfLibrary(next, inst.id);
      } else if (script?.shufflesIntoLibrary === true && object.flashback !== true) {
        // "Shuffle ~ into its owner's library" (D687): only on resolving, and not past flashback.
        next = shuffleLibrary(putOnTopOfLibrary(next, inst.id), inst.owner);
      } else {
        // Graveyard, or exile when it was cast with flashback, or exile on an adventure. The last
        // of the three is the only one that depends on the spell having *resolved*, which is what
        // this call site knows and the other two do not. See `spellLeavesStack`.
        // A return-to-hand mark past flashback's exile (D1443) is dropped on the way.
        if (next.instances[inst.id]?.returnsToHandAsItResolves === true) {
          const { returnsToHandAsItResolves: _dropped, ...card } = next.instances[inst.id]!;
          next = { ...next, instances: { ...next.instances, [inst.id]: card } };
        }
        next = spellLeavesStack(next, object, requireInstance(next, inst.id), true);
      }
    }
    const name = def?.name ?? 'a spell';
    return { state: next, message: script ? `${name} resolves` : `${name} resolves (not automated — resolve it by hand)` };
  }

  const ability = abilityOrTrigger(script, object, state.cardDefs);
  if (ability?.effect) next = ability.effect({ ...ctx, state: next });
  const label = object.description || 'an ability';
  return { state: next, message: `${label} resolves` };
}

/**
 * The two engine-known delayed abilities (D696). Each acts on the object it was scheduled about,
 * if that object is still on the battlefield; one that left, or became a new object (CR 400.7),
 * has no subject and nothing happens.
 */
const BUILTIN_DELAYED: Readonly<Record<'sacrifice' | 'exile' | 'to-hand' | 'destroy' | 'return-to-owner' | 'return-to-you' | 'draw' | 'remove-plus-one' | 'return-tapped' | 'lose' | 'return-to-hand' | 'copy-spell' | 'untap-two-lands' | 'return-plus-one', Resolvable>> = {
  /*
    "… copy that spell. You may choose new targets for the copy" (D1530), fired by a next-cast watch
    (`DelayedTrigger.onNextCast`) about the spell it saw, `answering`. A spell gone from the stack by
    now has nothing to copy.
  */
  'copy-spell': {
    decisions: [NEW_TARGETS_FOR_THE_ANSWERED_COPY],
    effect: (c) => {
      const id = c.answering;
      if (id === undefined || c.state.stackObjects[id]?.kind !== 'spell') return c.state;
      return copySpellOnStack(c.state, id, c.controller, c.decisions[0]?.target);
    },
  },
  /*
    "Return it to its owner's hand at end of combat" (Phantom Whelp) and "… at the beginning of the
    next end step" (The Locust God, Liesa), D1494: from the battlefield or a graveyard, the object
    it was scheduled about (CR 400.7). From anywhere else it has moved on, and stays.
  */
  'return-to-hand': {
    effect: (c) => {
      const inst = c.subject === undefined ? undefined : c.state.instances[c.subject];
      return inst === undefined || (inst.zone !== 'battlefield' && inst.zone !== 'graveyard') ? c.state : bounceToHand(c.state, inst.id);
    },
  },
  // Final Fortune's "at the beginning of that turn's end step, you lose the game" (D1493).
  lose: { effect: (c) => (c.state.seats[c.controller]?.eliminated === false ? loseTheGame(c.state, c.controller) : c.state) },
  // The basilisks' "destroy that creature at end of combat" (D969). Only from the battlefield.
  destroy: {
    effect: (c) => (c.subject === undefined || c.state.instances[c.subject]?.zone !== 'battlefield'
      ? c.state : destroy(c.state, c.subject)),
  },
  // "Draw a card at the beginning of the next turn's upkeep" from a permanent's ability (D1310).
  draw: { effect: (c) => draw(c.state, c.controller, 1) },
  // Teferi, Hero of Dominaria's "At the beginning of the next end step, untap up to two lands" (D1812):
  // the controller chooses up to two of their tapped lands.
  'untap-two-lands': {
    decisions: [{
      who: 'controller', from: 'battlefield', min: 0, max: 2, prompt: 'Untap up to two lands',
      filter: (state, id) => {
        const inst = state.instances[id];
        return inst !== undefined && inst.tapped && hasType(characteristicsOf(state, inst).typeLine, 'land');
      },
    }],
    effect: (c) => (c.decisions[0]?.ids ?? []).reduce((state, id) => (state.instances[id]?.tapped === true ? untapPermanent(state, id) : state), c.state),
  },
  // The Clockwork creatures' "remove a +1/+1 counter from it at end of combat" (D1320): from the
  // object it was scheduled about, while it is on the battlefield and has one.
  'remove-plus-one': {
    effect: (c) => (c.subject === undefined || c.state.instances[c.subject]?.zone !== 'battlefield'
      || (c.state.instances[c.subject]!.counters['+1/+1'] ?? 0) <= 0
      ? c.state : addCounters(c.state, c.subject, '+1/+1', -1)),
  },
  // Necropotence's card, exiled face down and put into its owner's hand (D719). Only from exile.
  'to-hand': {
    effect: (c) => (c.subject === undefined || c.state.instances[c.subject]?.zone !== 'exile'
      ? c.state : moveToHand(c.state, [c.subject])),
  },
  sacrifice: {
    effect: (c) => (c.subject === undefined || c.state.instances[c.subject]?.zone !== 'battlefield'
      ? c.state : sacrifice(c.state, [c.subject])),
  },
  exile: {
    effect: (c) => (c.subject === undefined || c.state.instances[c.subject]?.zone !== 'battlefield'
      ? c.state : exileCard(c.state, c.subject)),
  },
  /*
    The delayed blink's return (D1060): "Exile target creature. Return it to the battlefield under
    its owner's control at the beginning of the next end step." Scheduled only about a card already
    in exile, and the subject pin (CR 400.7) is what keeps it there: a card that left exile in
    between is a new object, so the ability has no subject and does nothing. No zone check besides,
    because none can fail — every zone change goes through `relocate`, which makes the new object,
    and a token is deleted as it leaves the battlefield. The owner is read off the card when the
    ability resolves. Flickerwisp's hand-written card uses it too.
  */
  'return-to-owner': {
    effect: (c) => {
      const inst = c.subject === undefined ? undefined : c.state.instances[c.subject];
      return inst === undefined ? c.state : putOntoBattlefield(c.state, inst.id, inst.owner);
    },
  },
  /*
    Earthbend's return (D1420): "When it dies or is exiled, return it to the battlefield tapped",
    under its owner's control, from the graveyard or exile it went to. A token has ceased to exist,
    so there is nothing to return. A card that has moved on from there stays where it is.
  */
  'return-tapped': {
    effect: (c) => {
      const inst = c.subject === undefined ? undefined : c.state.instances[c.subject];
      return inst === undefined || (inst.zone !== 'graveyard' && inst.zone !== 'exile')
        ? c.state : putOntoBattlefield(c.state, inst.id, inst.owner, { tapped: true });
    },
  },
  /*
    "At the beginning of the next end step, return that card to the battlefield under its owner's
    control with a +1/+1 counter on it" (D2174, Otherworldly Journey, Long Road Home): the owner's
    return, then the counter on the card that arrived, the way D894's immediate returns put theirs.
  */
  'return-plus-one': {
    effect: (c) => {
      const inst = c.subject === undefined ? undefined : c.state.instances[c.subject];
      if (inst === undefined) return c.state;
      const back = putOntoBattlefield(c.state, inst.id, inst.owner);
      return back.instances[inst.id]?.zone === 'battlefield' ? addCounters(back, inst.id, '+1/+1', 1) : back;
    },
  },
  // "… under your control": the delayed ability's controller, who is the one that scheduled it.
  'return-to-you': {
    effect: (c) => {
      const inst = c.subject === undefined ? undefined : c.state.instances[c.subject];
      return inst === undefined ? c.state : putOntoBattlefield(c.state, inst.id, c.controller);
    },
  },
};

/** An activated ability and a triggered one resolve the same way: targets, then an effect. */
interface Resolvable {
  readonly targets?: readonly TargetSpec[];
  /** Only a trigger has one. See `TriggerDef.condition`. */
  readonly condition?: ConditionFn;
  readonly decisions?: readonly DecisionSpecOf[];
  readonly beforeDecisions?: EffectFn;
  readonly effect?: EffectFn;
}

/**
 * The X a triggered ability of a permanent means when it has none of its own (D985, CR 107.3m): the
 * X the permanent's spell was cast with. 0 for anything else, as before.
 */
function triggerX(state: GameState, object: StackObject): number {
  if (object.kind !== 'triggered') return 0;
  /*
    A spell's own cast trigger (D3004, "When you cast this spell, you gain half X life"): the X is the
    spell's, still on the stack, and the permanent's `castX` is not written until it resolves.
  */
  const answered = object.answering === undefined ? undefined : state.stackObjects[object.answering];
  if (answered?.kind === 'spell' && answered.source === object.source) return answered.x ?? 0;
  // A "Monstrosity X" creature's own X (D2000, CR 701.32c), for "When ~ becomes monstrous".
  return state.instances[object.source]?.monstrousX ?? state.instances[object.source]?.castX ?? 0;
}

function abilityOrTrigger(
  script: CardScript | undefined, object: StackObject, defs?: GameState['cardDefs'],
): Resolvable | undefined {
  // "Sacrifice it / exile it at the beginning of the next end step" (D696): the engine's own.
  if (object.builtin !== undefined) return BUILTIN_DELAYED[object.builtin];
  if (object.abilityIndex === undefined) return undefined;
  /*
    A granted ability is defined on somebody else's card, so the holder's script is the wrong book
    to look it up in (CR 113.6). Asked before the `script === undefined` guard rather than after,
    because the holder may have no script at all — a vanilla Grizzly Bears handed a draw trigger
    by a Tandem Lookout is the normal case, not the exotic one.

    **The grantor's card key first, its name as the fallback (D511)** — the third of the three
    sites that looked this up by name only, and the one that made the bug silent rather than loud.
    The other two decide whether the ability fires and what it may point at; this one decides what
    it *does*, so with a compiled grantor the trigger went on the stack, was announced, "resolved"
    in the log, and did nothing. One `scriptFor` left unchanged out of three is a grant that works
    everywhere except where it matters.
  */
  if (object.grantedBy !== undefined) {
    const grantorDef = object.grantedBy.defKey === undefined
      ? undefined
      : defs?.[object.grantedBy.defKey];
    const grantor = (grantorDef === undefined ? undefined : scriptForCard(grantorDef))
      ?? scriptFor(object.grantedBy.card);
    /*
      Which of the grantor's two tables to read is the object's **kind**, not a guess: an activated
      object was put here by `activate` out of `grantedAbilities`, a triggered one by `fireTrigger`
      out of `grantedTriggers`, and index 1 of one is a different ability from index 1 of the other.
      Asking the kind is what lets the two share this reference and this lookup.
    */
    // A merged card's own (D1987) reads its own tables.
    if (object.grantedBy.own === true) {
      return object.kind === 'activated' ? grantor?.abilities?.[object.grantedBy.index] : grantor?.triggers?.[object.grantedBy.index];
    }
    return object.kind === 'activated'
      ? grantor?.grantedAbilities?.[object.grantedBy.index]
      : grantor?.grantedTriggers?.[object.grantedBy.index];
  }
  if (script === undefined) return undefined;
  if (object.kind === 'activated') return script.abilities?.[object.abilityIndex];
  const trigger = script.triggers?.[object.abilityIndex];
  return trigger?.modal === undefined ? trigger : modalReading(trigger, object.modes);
}

/**
 * A modal trigger once its mode is chosen (D757): that mode's targets, questions and effect, run
 * by `runModes` as a modal spell's are. Before the choice it is the trigger itself, which has none.
 */
function modalReading(trigger: TriggerDef, chosen: readonly number[] | undefined): Resolvable {
  const modes = (chosen ?? []).map((i) => trigger.modal!.modes[i]).filter((m): m is ModeDef => m !== undefined);
  if (modes.length === 0) return trigger;
  return {
    ...(trigger.condition === undefined ? {} : { condition: trigger.condition }),
    targets: modeTargetSpecs(modes),
    decisions: modes.flatMap((mode) => [...(mode.decisions ?? [])]),
    ...(modes.length === 1 && modes[0]!.beforeDecisions !== undefined ? { beforeDecisions: modes[0]!.beforeDecisions } : {}),
    effect: (ctx) => runModes(ctx.state, modes, ctx),
  };
}

/**
 * A modal trigger on the stack, its mode chosen (D757): the mode is recorded, and the ability is
 * aimed as `fireTrigger` aims any other — by the engine where the answer is obvious, else by its
 * controller through `pendingChoice`.
 */
function aimModalTrigger(state: GameState, stackId: string, mode: number | readonly number[], trigger: TriggerDef): GameState {
  const object = state.stackObjects[stackId];
  // One mode, or a set of them (D1519), in printed order.
  const set = typeof mode === 'number' ? [mode] : [...mode];
  const modes = set.map((i) => trigger.modal?.modes[i]);
  if (object === undefined || modes.some((m) => m === undefined)) return state;
  const chosen = modes as ModeDef[];
  const description = chosen.length === 0 ? 'Choose no mode' : chosen.map((m) => m.description).join(' + ');
  // The chosen mode is public from here (CR 700.2b), so the stack says it.
  let next: GameState = { ...state, stackObjects: { ...state.stackObjects, [stackId]: { ...object, modes: set, description } } };
  const specs = boundToX(chosen.length === 1 ? chosen[0]!.targets ?? [] : modeTargetSpecs(chosen),
    object.x ?? next.instances[object.source]?.castX ?? 0);
  if (specs.length === 0) return next;
  const auto = obviousTargets(next, specs, object.controller, object.source);
  if (auto !== null) {
    next = { ...next, stackObjects: { ...next.stackObjects, [stackId]: { ...next.stackObjects[stackId]!, targets: auto, targetSeqs: targetSeqsFor(next, auto) } } };
    return raiseTargeted(next, stackId);
  }
  return {
    ...next,
    priority: null,
    passed: [],
    pendingChoice: withTargetQuestion(next, {
      seat: object.controller,
      stackId,
      description,
      remaining: specs.reduce((n, spec) => n + Math.max(1, spec.count ?? 1), 0),
    }),
  };
}

const PERMANENT_TYPES = ['creature', 'artifact', 'enchantment', 'land', 'planeswalker', 'battle'];
function isPermanentCard(def: CardDef | undefined): boolean {
  const line = (def?.typeLine ?? '').toLowerCase();
  return PERMANENT_TYPES.some((t) => line.includes(t));
}

function addAuraEffect(
  state: GameState, auraId: string, controller: SeatIndex, hostId: string, script: CardScript,
): GameState {
  if (!script.aura) return state;
  const seq = state.autoSeq + 1;
  const effect: ContinuousEffect = {
    id: `fx${seq}`, source: auraId, controller,
    scope: { kind: 'cards', ids: [hostId] },
    duration: 'permanent', createdTurn: state.turn,
    ...modsFrom(script.aura.effect),
  };
  let next: GameState = { ...state, autoSeq: seq, effects: [...state.effects, effect] };
  // And its conditional parts (D814), each its own effect from the same Aura.
  for (const part of script.aura.effect.alsoParts ?? []) next = staticEffect(next, auraId, controller, effect.scope, part);
  return next;
}

/**
 * The continuous effect a bestowed permanent gives the creature it is attached to.
 *
 * `addAuraEffect`'s twin rather than a parameter on it, because the two read their effect from
 * different declarations — `aura.effect` for a card that is only ever an Aura, `bestow.effect` for
 * one that is an Aura only when it was cast as one. Sharing the scope, the duration and the source
 * is what matters: `removeEffectsFrom` takes this away by source id when the Aura stops being one,
 * and it cannot tell the two apart, which is exactly right.
 */
function addBestowEffect(
  state: GameState, auraId: string, controller: SeatIndex, hostId: string, effect: PumpOptions,
): GameState {
  const seq = state.autoSeq + 1;
  const continuous: ContinuousEffect = {
    id: `fx${seq}`, source: auraId, controller,
    scope: { kind: 'cards', ids: [hostId] },
    duration: 'permanent', createdTurn: state.turn,
    ...modsFrom(effect),
  };
  return { ...state, autoSeq: seq, effects: [...state.effects, continuous] };
}

/** A word answer as the record a permanent keeps (D641): a creature type, or a colour word as its letter. */
function chosenRecord(
  kind: 'creature-type' | 'color' | 'card-name' | 'number' | 'opponent', word: string, state?: GameState, chooser?: SeatIndex,
): CardInstance['chosen'] {
  if (kind === 'creature-type') return { type: word };
  // An opponent (D1985), offered by seat name: the seat of that name other than the chooser's.
  if (kind === 'opponent') {
    const seat = state?.seats.find((s) => s.index !== chooser && seatLabel(state!, s.index) === word);
    return seat === undefined ? undefined : { player: seat.index };
  }
  // A number (D1766), as the digits offered.
  if (kind === 'number') return /^\d+$/.test(word) ? { number: Number(word) } : undefined;
  // A card name (D1237), as printed.
  if (kind === 'card-name') return { name: word };
  const letter = COLOUR_LETTERS[word.toLowerCase()];
  return letter === undefined ? undefined : { color: letter };
}

const COLOUR_LETTERS: Readonly<Record<string, 'W' | 'U' | 'B' | 'R' | 'G'>> = {
  white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G',
};

type StaticEntry = NonNullable<CardScript['statics']>[number];

/** One static with "the chosen …" filled in from `chosen`, or null when it needs an answer there is not (D641). */
export function withChosen(entry: StaticEntry, chosen: CardInstance['chosen']): StaticEntry | null {
  let next = entry;
  const scope = entry.scope;
  if (typeof scope === 'object' && 'subtype' in scope && scope.subtype === CHOSEN_TYPE) {
    if (chosen?.type === undefined) return null;
    next = { ...next, scope: { ...scope, subtype: chosen.type } };
  }
  if (typeof scope === 'object' && 'color' in scope && scope.color === CHOSEN_COLOR) {
    if (chosen?.color === undefined) return null;
    next = { ...next, scope: { ...scope, color: chosen.color } };
  }
  // "The chosen name" (D1237).
  if (typeof scope === 'object' && 'name' in scope && scope.name === CHOSEN_NAME) {
    if (chosen?.name === undefined) return null;
    next = { ...next, scope: { name: chosen.name } };
  }
  if (next.effect.addSubtypes?.includes(CHOSEN_TYPE) === true) {
    if (chosen?.type === undefined) return null;
    next = { ...next, effect: { ...next.effect, addSubtypes: next.effect.addSubtypes.map((t) => (t === CHOSEN_TYPE ? chosen.type! : t)) } };
  }
  if (next.chosenColor !== undefined) {
    if (chosen?.color === undefined) return null;
    const { chosenColor, ...rest } = next;
    next = {
      ...rest,
      effect: chosenColor === 'protection'
        ? { ...rest.effect, protectionFrom: [...(rest.effect.protectionFrom ?? []), chosen.color] }
        // Painter's Servant (D1768): every card, spell and permanent, in addition to its colours.
        : chosenColor === 'everything' ? { ...rest.effect, paintsColour: chosen.color }
        : { ...rest.effect, setColors: [chosen.color] },
    };
  }
  return next;
}

function applyStatics(
  state: GameState, id: string, controller: SeatIndex, script: CardScript | undefined,
  where: 'battlefield' | 'graveyard' = 'battlefield',
): GameState {
  let next = state;
  const chosen = state.instances[id]?.chosen;
  for (const raw of script?.statics ?? []) {
    // A graveyard's statics there and only there (D2211), the battlefield's on the battlefield.
    if ((raw.inGraveyard === true) !== (where === 'graveyard')) continue;
    /*
      "The chosen type" and "the chosen color" (D641), filled in from what this permanent chose as
      it entered. A static that needs an answer the permanent does not have installs nothing: an
      anthem for no type pumps nobody, which is what a permanent that chose nothing would do.
    */
    const entry = withChosen(raw, chosen);
    if (entry === null) continue;
    const seq = next.autoSeq + 1;
    const scope: ContinuousEffect['scope'] =
      typeof entry.scope === 'object' && 'landSubtype' in entry.scope ? { kind: 'lands-of-subtype', subtype: entry.scope.landSubtype }
      : typeof entry.scope === 'object' && 'name' in entry.scope ? { kind: 'named', name: entry.scope.name }
      : typeof entry.scope === 'object' && 'color' in entry.scope
        ? {
            kind: 'controller-color', color: entry.scope.color as 'W' | 'U' | 'B' | 'R' | 'G',
            ...(entry.scope.other === true ? { other: true as const } : {}),
            ...(entry.scope.everyone === true ? { everyone: true as const } : {}),
            ...(entry.scope.not === true ? { not: true as const } : {}),
          }
      : typeof entry.scope === 'object'
        ? {
            kind: 'controller-subtype', subtype: entry.scope.subtype,
            ...(entry.scope.other === true ? { other: true as const } : {}),
            ...(entry.scope.everyone === true ? { everyone: true as const } : {}),
          }
      : entry.scope === 'self' ? { kind: 'cards', ids: [id] }
      : entry.scope === 'controller-creatures' ? { kind: 'controller-creatures' }
      : entry.scope === 'controller-tokens' ? { kind: 'controller-tokens' }
      : entry.scope === 'commander-creatures' ? { kind: 'commander-creatures' }
      : entry.scope === 'controller-lands' ? { kind: 'controller-lands' }
      : entry.scope === 'all-lands' ? { kind: 'all-lands' }
      : entry.scope === 'artifacts-you-control' || entry.scope === 'all-artifacts'
        || entry.scope === 'all-enchantments' || entry.scope === 'other-enchantments'
        || entry.scope === 'permanents-you-control' || entry.scope === 'other-permanents-you-control'
        || entry.scope === 'enchantments-you-control' || entry.scope === 'other-enchantments-you-control'
        || entry.scope === 'other-artifacts-you-control' || entry.scope === 'opponent-artifacts'
        || entry.scope === 'opponent-lands' || entry.scope === 'all-planeswalkers' || entry.scope === 'planeswalkers-you-control'
        || entry.scope === 'nonbasic-lands' ? { kind: entry.scope }
      : entry.scope === 'other-controller-creatures' ? { kind: 'other-controller-creatures' }
      : entry.scope === 'opponent-creatures' ? { kind: 'opponent-creatures' }
      : entry.scope === 'other-creatures' ? { kind: 'all-creatures', other: true }
      : entry.scope === 'enchanted-player-creatures' ? { kind: 'enchanted-player-creatures' }
      : { kind: 'all-creatures' };
    next = {
      ...next,
      autoSeq: seq,
      effects: [...next.effects, {
        id: `fx${seq}`, source: id, controller, scope, duration: 'permanent', createdTurn: next.turn, fromStatic: true,
        ...(where === 'graveyard' ? { inGraveyard: true as const } : {}),
        ...modsFrom(entry.effect),
      }],
    };
  }
  /*
    And soulbond's, which is a static with one difference: its scope is the **pair**, which is made
    and broken long after this runs. See `ContinuousEffect`'s `pair` scope — the effect sits here
    for the permanent's whole life and reaches nobody while it is unpaired, so there is nothing to
    add when a pair forms and nothing to remove when it breaks.
  */
  if (script?.soulbond !== undefined) {
    const seq = next.autoSeq + 1;
    next = {
      ...next,
      autoSeq: seq,
      effects: [...next.effects, {
        id: `fx${seq}`, source: id, controller, scope: { kind: 'pair' }, fromStatic: true,
        duration: 'permanent', createdTurn: next.turn,
        ...modsFrom(script.soulbond.effect),
      }],
    };
  }
  return next;
}

export { legalTargets, hasAnyLegalTargets, checkTargets, applyStatics, scriptOf, raise, nextAlive, prevAlive, aliveSeats, resetPriority, advanceStep, payFrom, pushAbility, settle, attackAimIssue, canAttack, canBlock, damageOrderChoice, damageOrdersOwed, forcedAttackers, legalAttackers, legalBlockers, legalDefenders, menaceSatisfied, singleBlockSatisfied, needsFirstStrikeStep, tapAttackers, destroy, flankingPenalties, STEP_LABELS };
