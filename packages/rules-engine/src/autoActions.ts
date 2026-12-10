/**
 * The reducer for automated play: what a player may do, and what happens when they do it.
 *
 * Mirrors `cardActions.ts` — same `Outcome` shape, same place in the dispatch — but where that one
 * asks only "is this move physically coherent", this one asks "is this legal right now": do you
 * hold priority, can you pay for it, is it your main phase, is that a legal target, has that
 * creature got summoning sickness.
 *
 * Every case ends by calling `settle`, which runs state-based actions and raises triggers until the
 * game stops changing. Nothing else in here has to remember that something might have died.
 */
import { defKeyFor, zoneKey, type CardInstance } from './cards.js';
import { manualCards, manualNote } from './coverage.js';
import { commanderTaxFor, listAt, relocate, requireInstance, withCommanderTaxPaid, withInstance } from './cardActions.js';
import {
  allAbilitiesLost, characteristicsOf, conditionHolds, graveyardSilenced, grantedAbilitiesOn, grantedTriggersOn, hasSubtype, hasType, parseTypeLine, type GrantedTriggerRef,
  asSpellBeingCast,
} from './characteristics.js';
import { nextTargetQuestion, emergeOptions, conspireOptions, casualtyOptions,
  abilityUseKey, advanceStep, aliveSeats, applyStatics, atActivationTiming, atSorcerySpeed,
  cleanupHolds, finishCleanup,
  attackAimIssue, grantedAbilityFor,
  autoPassFor, bottomOwed,
  canAttack, canBlock, checkTargets, damageOrdersOwed, endTurnCleanup, flankingPenalties,
  forcedAttackers, legalAttackers,
  legalBlockers, legalDefenders, menaceSatisfied, singleBlockSatisfied, payFrom, pendingDeclaration, raiseUnblockedAttacks,
  answerDecision, modeCombinations, modeTargetSpecs, modesOf, prevAlive, pushAbility, raise,
  discardOptions, raiseTargeted, resetPriority, resolveTop, sacrificeOptions, sacrificeWords, scriptOf, settle, stackTop,
  stateBasedActions, unblockedAttackersOf,
  stillDeciding, takeDredge, tapAttackers,
  type AutoAction, type AutoAttackAction, type AutoBlockAction, type AutoCastAction,
  type AutoOrderAction,
} from './automation.js';
import {
  MYRIAD, SEAT_CHOICE, TIME, addCounters, addBoundMana, addToPool, addTokens, bottomPile, counterSpell, draw,
  canPayLife, energyOf, enterAttacking, lifeLocked, loseLife, paymentWords,
  mill, moveToHand, removeFromCombat,
  poolOf, preparedCopyOf, spendEnergy,
  sacrifice,
  untapPermanent,
  playFromExileOpen, scheduleDelayed, declinedOffer,
  exileCard as exileCardFromLibrary, exertCreature, processableExiled, moveToGraveyard, pickAtRandom, exileUntilLeaves,
} from './effects.js';
import { actionSeed, assertSeatIndex, mulberry32, replaceSeat, seatName } from './internal.js';
import { costColors, reducedCostText, canPay, parseManaCost, type ManaCost, type ManaType } from './mana.js';
import { abilityTargetSpecs } from './scripts.js';
import { aloneIssue, attackLimitIssue, blockLimitIssue, blockRequirementIssue } from './combat.js';
/*
  `scriptForCard` and not `scriptFor`: a card nobody wrote a script for still has whatever the
  oracle-text compiler could read off its printed text, and these four readers decide whether a cast,
  a foretell, a suspend or a turn-up is **offered at all**. Reading the hand-written registry alone
  made every one of them answer "this card has no such option" for every compiled card — which for a
  pasted deck is the option silently not existing. See `derive.ts` for the precedence: for a card
  with a hand-written script this is exactly `scriptFor(def.name)`, so nothing in the pool changes.
*/
import { scriptForCard } from './derive.js';
import { AWAKEN_LAND, FORETELL_COST, MORPH_COST, isChoiceDecision, modeExtraCost, producedBy, spliceFits, type CardScript, type TargetSpec } from './scriptTypes.js';
import { BESTOW_TARGET, MUTATE_TARGET, checkDivision, hasAnyLegalTargets, legalTargets, targetSeqsFor, withAnnouncedX } from './targeting.js';
import { markPactsBroken, pactLine, pactsBrokenBy } from './pacts.js';
import {
  abilityManaText, abilityProhibition, turnUpCostOf, attackTaxFor, attackTaxCostFor, tapManaAnyExtras, tapManaEchoes, tapManaExtras, tapManaMultiplier, bouncePlan, castProhibition, escapeOf, flashGranted, costChangeFor, crewPlan, delvePlan, harmonizePlan, graveyardCostPlan, blightPlan, controlsACommander, castsFreeFromHand, altCostFor, spectacleRefusal, usesLeftThisTurn, pitchOptions, altCostOpen, landCostPlan, flashbackCostOf, hasRetrace, abilityLifeCost, entrySacrificeFits, entrySacrificeSets, graveyardFodder, landDropsFor, landsFromGraveyardFor, landsFromTopFor, spellsFromTopFor, legalActions, manaSources, tapCostPlan, tapToPayPlan,
  aftermathHalf, altSacrificePlan, altTapPlan, canBehold, beholdExilePlan, revealPlan, counterCostPlan, removableCounters, withCostChange, yardPermission, yardSlotFor, type TapToPayRule,
} from './legalActions.js';
import {
  EMPTY_COMBAT, MAIN_STEPS, targetKey, type CombatAttack, type SacrificedStats, type StackObject, type Target,
  type AutoTurnUpAction, type AutoForetellAction, type AutoSuspendAction, type AutoPlotAction, type AutoUnlockAction,
  type AttackedTarget,
} from './turnTypes.js';
import { EngineError, type ActionContext, type GameState, type Outcome, type SeatIndex } from './types.js';

const requirePriority = (state: GameState, seat: SeatIndex): void => {
  if (state.priority !== seat) throw new EngineError('FORBIDDEN', 'you do not have priority');
};

const requireAutomated = (state: GameState): void => {
  if (!state.automated) throw new EngineError('RULE_NOT_APPLICABLE', 'this table is not running the rules engine');
};

const handOf = (state: GameState, seat: SeatIndex): readonly string[] => listAt(state, zoneKey(seat, 'hand'));

/**
 * A permanent's size and mana value, read while it is still on the battlefield (D586).
 *
 * Its power and toughness are the live ones — counters, Auras and until-end-of-turn effects
 * included — because that is what it was as it left (CR 608.2h). Its mana value is the printed
 * card's; a face-down permanent has none (CR 708.2).
 */
const statsAsItLeaves = (state: GameState, inst: CardInstance): SacrificedStats => {
  const ch = characteristicsOf(state, inst);
  return {
    power: ch.power,
    toughness: ch.toughness,
    manaValue: inst.faceDown === true ? 0 : state.cardDefs[inst.defKey]?.cmc ?? 0,
  };
};

/**
 * The turn's cast tallies, both of them, for a spell that has just gone on the stack.
 *
 * One function for the two counts, and for the two places a spell is cast from — the ordinary cast
 * and the face-down morph — because a seat whose spells are counted in one of those places and not
 * the other is a Clarion Spirit that misses a turn depending on how the second spell was cast. It
 * also means one break can move it: before this, `spellsCastThisTurn + 1` was written out twice,
 * and a second statement of the same rule is a place no single break can reach (D433).
 *
 * Called **after** the stack object has taken its `castNumber` snapshot, so a storm spell never
 * counts itself, and the per-seat count it returns is this spell's own ordinal — 1 for the first
 * spell a seat casts in a turn, which is what `spell-cast`'s `nth` carries.
 */
function countCast(
  state: GameState, seat: SeatIndex, kind: 'creature' | 'noncreature', instantOrSorcery = false,
  nonartifact = true,
  /** Cast from its owner's hand (D1385): "if you haven't cast a spell from your hand this turn". */
  fromHand = false,
  /** Cast for its warp cost (D1757): void's "a spell was warped this turn", anybody's. */
  warped = false,
  /**
   * Further tallies to count it in (D1913): `type:<card type>` for each of its card types, and
   * `with-x` for a spell with {X} in its mana cost — "your first enchantment spell each turn".
   */
  extraKinds: readonly string[] = [],
): Pick<GameState, 'spellsCastThisTurn' | 'spellsCastThisTurnBy' | 'spellsCastThisTurnByKind'> {
  const key = String(seat);
  const byKind = `${seat}:${kind}`;
  // And nonartifact spells (D1231), for Ethersworn Canonist.
  const byNonartifact = `${seat}:nonartifact`;
  // And instants and sorceries together (D1114): "your first instant or sorcery spell each turn".
  const bySorcery = `${seat}:instant-or-sorcery`;
  const byHand = `${seat}:from-hand`;
  return {
    spellsCastThisTurn: state.spellsCastThisTurn + 1,
    spellsCastThisTurnBy: {
      ...state.spellsCastThisTurnBy,
      [key]: (state.spellsCastThisTurnBy[key] ?? 0) + 1,
    },
    spellsCastThisTurnByKind: {
      ...(state.spellsCastThisTurnByKind ?? {}),
      [byKind]: (state.spellsCastThisTurnByKind?.[byKind] ?? 0) + 1,
      ...(instantOrSorcery ? { [bySorcery]: (state.spellsCastThisTurnByKind?.[bySorcery] ?? 0) + 1 } : {}),
      ...(nonartifact ? { [byNonartifact]: (state.spellsCastThisTurnByKind?.[byNonartifact] ?? 0) + 1 } : {}),
      ...(fromHand ? { [byHand]: (state.spellsCastThisTurnByKind?.[byHand] ?? 0) + 1 } : {}),
      ...(warped ? { warped: (state.spellsCastThisTurnByKind?.warped ?? 0) + 1 } : {}),
      ...Object.fromEntries(extraKinds.map((k) => [`${seat}:${k}`, (state.spellsCastThisTurnByKind?.[`${seat}:${k}`] ?? 0) + 1])),
    },
  };
}

/** The script's targets for a spell, which for an Aura is what it enchants. */
const spellTargets = (script: CardScript | undefined): readonly TargetSpec[] =>
  script?.targets ?? (script?.aura ? [script.aura.target] : []);



// ── Casting ──────────────────────────────────────────────────────────────────────────────────────

function castSpell(state: GameState, action: AutoCastAction): Outcome {
  requireAutomated(state);
  /*
    Priority, which an offered cast does not have and does not need (CR 702.85a).

    Nobody holds priority while a cascade hit is on offer — `resetPriority` clears it the way it
    does for every other question that stops the table — so a cast made from inside that window has
    to be let past this check. What authorises it instead is the offer itself, checked a few dozen
    lines down against the seat and the card it names: a `offered` flag with no offer behind it is
    refused there, so skipping the check here gains a client nothing.
  */
  if (action.offered !== true) requirePriority(state, action.by);
  /*
    A copy of a prepared permanent's spell (D978): made, and the permanent unprepared, and then
    cast as the ordinary cast out of exile it now is. The state the copy is made in is the
    before-picture of that cast, so the copy's arrival in exile is not news to anything watching.
  */
  if (action.preparedCopy === true) {
    if (action.half !== undefined && action.half !== 0) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'a prepared permanent has one spell to copy, its face 0');
    }
    const made = preparedCopyOf(state, action.card, action.by);
    if (made === null) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'that is not a prepared permanent of yours with a spell to copy');
    }
    const { preparedCopy: _copy, half: _half, ...rest } = action;
    return castSpell(made.state, { ...rest, card: made.id });
  }
  const inst = requireInstance(state, action.card);
  // A commander is cast from the command zone (CR 903.8); everything else from hand — or, with
  // flashback, from its owner's graveyard (CR 702.33).
  const fromCommand = inst.zone === 'command' && inst.isCommander;
  const printedDef = state.cardDefs[inst.defKey];
  /*
    Which face of the card is being cast (CR 708).

    Everything below this block reads `def`, `script` and `characteristics`, and all three now come
    from the face rather than from the card — which is the whole of the mechanic: the cost paid, the
    timing checked, the targets offered, the effect run and the description both players read are
    the half's, because the half is what is on the stack.

    Two refusals, and they are opposite mistakes. A split card has **no** castable face of its own,
    so a cast with no half is refused rather than guessed at — "Cast Fire // Ice" is not a play, and
    a fallback would have silently cast whichever half happened to be first. And a card with no
    second face refuses a half outright, because a client sending one has misread the card.
  */
  const faces = printedDef?.faces;
  if (action.half !== undefined) {
    const face = faces?.cards[action.half];
    if (face === undefined) {
      throw new EngineError('RULE_NOT_APPLICABLE',
        `${printedDef?.name ?? 'that card'} has no face ${action.half}`);
    }
  } else if (faces?.kind === 'split' && action.fuse !== true) {
    throw new EngineError('RULE_NOT_APPLICABLE',
      `choose which half of ${printedDef?.name ?? 'that card'} to cast`);
  }
  // Fuse (D1295, CR 702.102a): both halves together, only a fuse card's, and only from the hand.
  if (action.fuse === true && (action.half !== undefined || faces?.kind !== 'split' || inst.zone !== 'hand'
    || scriptForCard(printedDef)?.fused !== true)) {
    throw new EngineError('RULE_NOT_APPLICABLE',
      `only a card with fuse is cast as both halves, and only from your hand`);
  }
  // A prepare card's spell is cast only as a copy, while its permanent is prepared (D978).
  if (action.half !== undefined && faces?.kind === 'flip') {
    throw new EngineError('RULE_NOT_APPLICABLE', `${printedDef?.name ?? 'a flip card'} is cast as its upright half`);
  }
  if (action.half !== undefined && faces?.kind === 'prepare') {
    throw new EngineError('RULE_NOT_APPLICABLE',
      `${faces.cards[action.half]?.name ?? 'that spell'} is cast only as a copy, while ${printedDef?.name ?? 'its creature'} is prepared`);
  }
  const face = action.half === undefined ? undefined : faces?.cards[action.half];
  const faceKey = face === undefined ? undefined : defKeyFor(face);
  const printedHere = face ?? printedDef;
  /*
    A choice of additional costs (D1717): the option named is the whole additional cost, and an
    option paid in mana is added to the card's cost, as the offer priced it. Named when there is a
    choice and only then.
  */
  const askedCost = scriptForCard(printedHere)?.additionalCost;
  const either = askedCost !== undefined && 'either' in askedCost ? askedCost.either : undefined;
  if (either === undefined ? action.costOption !== undefined
    : action.costOption === undefined || !Number.isInteger(action.costOption) || either[action.costOption] === undefined) {
    throw new EngineError('RULE_NOT_APPLICABLE', either === undefined
      ? `${printedHere?.name ?? 'that spell'} has no choice of additional costs`
      : `choose which of ${printedHere?.name ?? 'that spell'}'s additional costs to pay`);
  }
  const chosenCost = either?.[action.costOption!];
  const optionMana = chosenCost !== undefined && 'mana' in chosenCost ? chosenCost.mana : '';
  const def = printedHere === undefined || optionMana === '' ? printedHere : { ...printedHere, manaCost: `${printedHere.manaCost ?? ''}${optionMana}` };
  /*
    The instance as it will be *on the stack*, used for every characteristics question below.

    A copy rather than a write into `state`, because `state` is the before-picture `settle` compares
    against: the card does not become one half of itself until it is actually put on the stack, a
    few dozen lines down, and the engine must not be able to see a half-cast card in between.
  */
  const casting: CardInstance = faceKey === undefined ? inst : { ...inst, castAs: faceKey };
  const printedScript = scriptForCard(printedHere);
  const script: CardScript | undefined = chosenCost === undefined || printedScript === undefined ? printedScript
    : 'mana' in chosenCost ? (({ additionalCost: _paidInMana, ...rest }) => rest)(printedScript)
    : { ...printedScript, additionalCost: chosenCost };
  const flashback = action.flashback === true;
  const escape = action.escape === true;
  // Its escape (D1235): its own or an Underworld Breach's, read while it is still in the graveyard.
  const escaping = escape ? escapeOf(state, inst.id) : undefined;
  // Disturb (D1715): cast transformed, so as the back face, and never as the front.
  if (escaping?.disturb === true && (action.half !== 0 || faces?.kind !== 'transform')) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${printedDef?.name ?? 'that card'} is cast with disturb as its back face`);
  }
  if (!escape && action.half !== undefined && faces?.kind === 'transform') {
    throw new EngineError('RULE_NOT_APPLICABLE', `${printedDef?.name ?? 'a transforming card'} is cast as its front face`);
  }
  // Retrace (D599): from the graveyard, for the printed cost and a land card discarded.
  const retrace = action.retrace === true;
  // Under a permanent's permission (D1287): see `yardPermission`.
  const yardBy = action.yardBy;
  // A split card's aftermath half (D1296): from the graveyard, and only that half.
  const aftermath = action.aftermath === true;
  const afterHalf = faces?.kind === 'split' ? aftermathHalf(printedDef) : null;
  /*
    An adventurer being cast as its creature half, out of exile, because its adventure resolved.

    The same shape as foretell — a card in exile that one player may cast — and told apart from
    every other exiled card by the flag the adventure's resolution left on it. Casting the
    *adventure* half again is not a play: that half is gone, and `onAdventure` says so by being the
    only reason this card is castable at all.
  */
  const backFromAdventure = action.half === undefined && inst.zone === 'exile'
    && inst.onAdventure === true && inst.zoneSeat === action.by;
  /*
    And a card this seat was told it may play out of exile (D583). Either face, since the card was
    never cast: an adventurer exiled off the top of a library still has its adventure.

    Folded into the one word below because the two are the same exemption — a cast out of exile
    for the printed cost — and every check that reads it is about the zone.
  */
  const fromAdventure = backFromAdventure
    || (inst.zone === 'exile' && inst.playFromExile?.by === action.by && playFromExileOpen(state, inst.playFromExile));
  /*
    A plotted card (D922): cast "as a sorcery on a later turn without paying its mana cost". The
    permission is the D583 one with no deadline; these are the two things it adds.
  */
  const plotCast = inst.zone === 'exile' && inst.playFromExile?.by === action.by
    && inst.playFromExile.through === 'plotted';
  // And a card it may be played for nothing (D1344): Mind's Desire, Urza.
  const freeFromExile = inst.zone === 'exile' && inst.playFromExile?.by === action.by && inst.playFromExile.free === true;
  // And one it may be cast for a printed cost instead (D1422, airbend's {2}).
  const exileCost = inst.zone === 'exile' && inst.playFromExile?.by === action.by ? inst.playFromExile.cost : undefined;
  // A warped card (D931): from exile on a later turn than the one it was warped on.
  if (inst.zone === 'exile' && inst.playFromExile?.by === action.by && inst.playFromExile.through === 'warped'
    && state.turn <= inst.playFromExile.grantedTurn) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'a warped card is cast from exile on a later turn');
  }
  /*
    The top card of the caster's library, under a permission to cast it from there (D731): Future
    Sight's at the printed cost, Bolas's Citadel's for life equal to its mana value instead. The
    permission is asked of the face being cast, and the one asked for must be one the seat has.
  */
  const fromTop = inst.zone === 'library' && inst.zoneSeat === action.by
    && listAt(state, zoneKey(action.by, 'library'))[0] === inst.id;
  const topPermissions = fromTop && def !== undefined
    ? spellsFromTopFor(state, action.by).filter((permission) => permission.applies(def))
    : [];
  const payLifeFromTop = action.payLifeFromTop === true;
  if (payLifeFromTop) {
    if (!topPermissions.some((permission) => permission.payLife === true)) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'nothing lets you cast that card for life from the top of your library');
    }
    if (action.x !== undefined && action.x !== 0) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'X is 0 when a spell is cast without paying its mana cost');
    }
    if (action.kicked === true || action.buyback === true || (action.replicate ?? 0) > 0) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'a spell cast for life from the top of your library pays no mana cost to add to');
    }
  } else if (fromTop && !topPermissions.some((permission) => permission.payLife !== true)) {
    throw new EngineError('RULE_NOT_APPLICABLE', topPermissions.length > 0
      ? 'that card is cast from the top of your library for life, not for its mana cost'
      : 'nothing lets you cast that card from the top of your library');
  }
  if (plotCast) {
    if (state.turn <= inst.playFromExile!.grantedTurn) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'a plotted card is cast on a later turn than the one it was plotted on');
    }
    if (!atSorcerySpeed(state, action.by)) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'a plotted card is cast as a sorcery: your own main phase, with nothing on the stack');
    }
    if (action.x !== undefined && action.x !== 0) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'X is 0 when a spell is cast without paying its mana cost');
    }
  }
  /*
    Foretell, the fourth zone a spell is cast from here (CR 702.143b).

    Three checks rather than one, and each refuses a different mistake: a card that was never
    foretold is not castable out of exile at all, a card foretold by somebody else is not yours to
    cast, and a card foretold **this turn** is not castable yet — which is the clause that stops
    foretell being a straight discount on a spell you were going to cast anyway.
  */
  /*
    An offered cast, claimed against the offer the engine is holding the table open for (CR 702.85a).

    Four checks, and each refuses a different way of asking for something that was never offered:
    nothing is on offer at all, the offer belongs to somebody else, it is for a different card, or
    it is for this card and the client also sent an X. The first three are the whole of why this
    flag is safe — it is not permission to cast for nothing, it is a claim on a specific permission
    already in the state.
  */
  const offered = action.offered === true;
  if (offered) {
    const offer = state.pendingOfferedCast;
    if (offer === null) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'nothing is on offer to cast');
    }
    if (offer.seat !== action.by) throw new EngineError('FORBIDDEN', 'that offered cast is not yours');
    if (offer.card !== inst.id) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'that is not the card on offer');
    }
    /*
      CR 107.3b: X is nought in a cost that is **not being paid**, so an X on such an action is a
      client trying to buy something for nothing rather than a choice the rules offer.

      **Gated on the offer having no cost (D460), which it was not.** Two of the four things that
      offer a cast carry a cost of their own — miracle and madness — and those *are* costs being
      paid, so X is chosen as normal (CR 601.2b) and `payFrom` below already charges it: it is
      handed `action.x` on this path exactly as on every other.

      The blanket refusal made the engine disagree with its own offer list. `legalActions` offers
      `xMax` whenever the cost being paid has an {X} in it, which for a miracle'd `{X}{R}` is a
      number — the bot took it, and the engine threw. **3 of 100 four-player Commander pods built
      from arbitrary real cards died on this**, every one of them on Bonfire of the Damned, whose
      miracle cost is `{X}{R}`: `corpus-decks.mjs POD=1`, seeds 20050, 20068 and 20075.

      Suppressing the offer instead was tried first and rejected on the reading rather than on the
      crash: it stops the throw, and it also means a miracle'd Bonfire is cast for X=0 — a card that
      looks automated and does nothing, which is the one thing D362 says is worse than leaving a
      line unread.
    */
    if ((offer.cost ?? '') === '' && action.x !== undefined && action.x !== 0) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'X is 0 when a spell is cast without paying its mana cost');
    }
  }
  const foretold = action.foretold === true;
  if (foretold) {
    if (script?.foretell === undefined) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${def?.name ?? 'that card'} has no foretell`);
    }
    if (inst.zone !== 'exile' || inst.foretoldTurn === undefined || inst.zoneSeat !== action.by) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'that card was not foretold by you');
    }
    if (inst.foretoldTurn === state.turn) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'a foretold card cannot be cast on the turn it was foretold');
    }
  }
  if (flashback) {
    if (flashbackCostOf(state, inst.id) === undefined) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${def?.name ?? 'that card'} has no flashback`);
    }
    // Its owner's graveyard and nobody else's: flashback is cast "from your graveyard", and the
    // card in there is the one you put there.
    if (inst.zone !== 'graveyard' || inst.zoneSeat !== action.by) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'that card is not in your graveyard');
    }
  } else if (escape) {
    /*
      Escape, the same zone flashback casts from and a cost with cards in it (CR 702.139).

      Three refusals rather than one, and the third is the one that is actually about escape: a
      card with no escape is not castable this way at all, a card in somebody else's graveyard is
      not yours, and a graveyard without enough *other* cards in it cannot pay the cost — which is
      CR 601.2h and the reason `legalActions` never offered the play either. The count is asked of
      `graveyardFodder` rather than of the zone, because that function is what will choose the
      cards a few dozen lines down and the two must not be able to disagree.
    */
    if (escaping === undefined) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${def?.name ?? 'that card'} has no escape`);
    }
    if (inst.zone !== 'graveyard' || inst.zoneSeat !== action.by) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'that card is not in your graveyard');
    }
    if (graveyardFodder(state, action.by, inst.id, escaping.exile).length < escaping.exile) {
      throw new EngineError('RULE_NOT_APPLICABLE',
        `escape asks for ${escaping.exile} other cards in your graveyard`);
    }
  } else if (yardBy !== undefined) {
    if (inst.zone !== 'graveyard' || inst.zoneSeat !== action.by) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'that card is not in your graveyard');
    }
    if (yardPermission(state, action.by, inst.id) !== yardBy) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${def?.name ?? 'that card'} cannot be cast from your graveyard that way now`);
    }
  } else if (aftermath) {
    if (afterHalf === null || action.half !== afterHalf || graveyardSilenced(state, inst)) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${printedDef?.name ?? 'that card'} has no aftermath half by that number`);
    }
    if (inst.zone !== 'graveyard' || inst.zoneSeat !== action.by) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'that card is not in your graveyard');
    }
  } else if (retrace) {
    if (!hasRetrace(state, inst.id)) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${def?.name ?? 'that card'} has no retrace`);
    }
    if (inst.zone !== 'graveyard' || inst.zoneSeat !== action.by) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'that card is not in your graveyard');
    }
  } else if (afterHalf !== null && action.half === afterHalf) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${face?.name ?? 'that half'} is cast only from your graveyard (aftermath)`);
  } else if (!foretold && !fromCommand && !fromAdventure && !offered && !fromTop
    && (inst.zone !== 'hand' || inst.zoneSeat !== action.by)) {
    throw new EngineError('RULE_NOT_APPLICABLE', inst.zone === 'exile' && inst.onAdventure === true
      ? 'that card is on an adventure in somebody else\'s exile'
      : 'that card is not in your hand');
  }
  if (fromCommand && inst.zoneSeat !== action.by) {
    throw new EngineError('FORBIDDEN', 'that is not your commander');
  }
  /*
    Morph, which is a different spell rather than a different cost: nothing below this line applies
    to it, so it is cast by its own function rather than by threading a flag through forty lines
    about modes, X, kickers and targets that a face-down spell cannot have.

    **Above** the land check, which is the whole of why Zoetic Cavern is in the pool. Morph does not
    care what the card is (CR 702.37a): a land card cast face down is a 2/2 creature spell, and a
    check that refused it for being a land would be reading the card this spell is deliberately not.
  */
  if (action.faceDown === true) return castFaceDown(state, action, inst, script);

  const characteristics = characteristicsOf(state, casting);
  if (characteristics.isLand) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'play a land with auto:playLand; lands are not cast');
  }

  // Instants and anything with flash may be cast whenever you hold priority; everything else needs
  // your own main phase with an empty stack.
  const instantSpeed =
    characteristics.typeLine.types.some((t) => t.toLowerCase() === 'instant') ||
    characteristics.keywords.has('flash') ||
    // "As though it had flash" (D727), which is a permission and not the keyword.
    script?.castAsThoughFlash !== undefined ||
    // "As though it had flash if you pay {2} more" (D1499); the premium is added below.
    script?.flashForCost !== undefined ||
    // A condition on it (D1408): Hungering Yeti. See `CardScript.flashWhile`.
    (script?.flashWhile !== undefined && conditionHolds(state, script.flashWhile, action.by, inst.id)) ||
    // And a permanent of the caster's that grants it (D800): Leyline of Anticipation.
    flashGranted(state, action.by, characteristics);
  /*
    An offered cast ignores the timing, because the thing offering it said when (CR 702.85a).

    Cascade's cast happens while the cascade ability is resolving: there is a spell on the stack
    underneath it and it is nobody's main phase in the sense this check means. "You may cast that
    card without paying its mana cost" is itself the permission to cast a sorcery there, and a
    check that refused it would make the keyword do nothing for most of the cards it can hit.
  */
  // Sneak (D1482) is its own window, checked with the rest of the alternative cost below.
  const sneaking = action.altCast === true && script?.altCost?.sneak === true;
  if (!instantSpeed && !offered && !sneaking && !atSorcerySpeed(state, action.by)) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${characteristics.name} can only be cast in your main phase with an empty stack`);
  }
  // A permanent's casting limit (D788), asked where the cast is offered as well.
  const prohibited = castProhibition(state, action.by, characteristics.isCreature, offered, inst.zone === 'hand',
    hasType(characteristics.typeLine, 'artifact'), printedDef?.name, inst.zone, printedDef?.cmc);
  if (prohibited !== null) throw new EngineError('RULE_NOT_APPLICABLE', prohibited);
  // The card's own limit (D1497), asked where the cast is offered as well.
  if (script?.castOnlyIf !== undefined && !script.castOnlyIf.holds(state, action.by, inst.id)) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${characteristics.name}: cast this spell only ${script.castOnlyIf.words}`);
  }

  const cost = parseManaCost(def?.manaCost);
  /*
    **A cost the engine cannot pay is refused only when this casting is going to pay it** (D550).

    This check used to read the printed cost unconditionally, and that contradicted the rule the
    comment beside `payingCost` states for X: the question is about **the cost being paid**, not the
    printed one. An offered cast pays what the offer says and nothing else — `toPay` is overwritten
    from `pendingOfferedCast.cost` further down, which is the empty string for cascade — so the
    printed cost is discarded, and refusing on it refuses a casting that was never going to touch it.
    Dismember is `{1}{B/P}{B/P}`: Phyrexian mana is a symbol `parseManaCost` does not yet read, so a
    cascade that hit it **threw**, and the whole table died with it. Found by `corpus-decks.mjs`
    POD=1 at seed 42201, one pod of forty.

    The refusal stays for every other path, which is the safety net it was written as: a client
    sending a paid cast of a card whose cost cannot be assembled gets a refusal rather than a
    half-charged spell. `legalActions` already declines to offer those (it checks `unsupported` on
    the printed cost and on each alternative), so this is unreachable from the engine's own offers
    and reachable only from a hand-written action.

    Narrowed rather than deleted, and not widened to the whole chain below: a flashback or an escape
    may replace the printed cost with one the engine *can* pay, so the fully correct reading is to
    ask this question where `payingCost` is assembled. That is a bigger change than the crash needs
    and `legalActions` covers those paths, so it is left as a note rather than done half-way.
  */
  const paidCostText = offered ? state.pendingOfferedCast?.cost ?? '' : def?.manaCost;
  const unpayable = parseManaCost(paidCostText).unsupported;
  if (unpayable !== undefined) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${characteristics.name} has a mana cost the engine cannot pay yet`);
  }
  // A modal spell's modes are announced as it is cast (CR 601.2b), before its targets, and the
  // modes decide what it may point at — so they are validated first and the target specs come
  // from them. A combination the card does not offer is refused rather than trimmed.
  const combinations = modeCombinations(script, state, action.by, action.kicked === true);
  let modes: readonly number[] | undefined;
  if (combinations.length > 0) {
    const asked = [...(action.modes ?? [])].sort((a, b) => a - b);
    const legal = combinations.some((c) => c.length === asked.length && c.every((i, n) => i === asked[n]));
    if (!legal) {
      throw new EngineError('RULE_NOT_APPLICABLE',
        action.modes === undefined
          ? `choose a mode for ${characteristics.name}`
          : 'that is not a combination of modes this spell offers');
    }
    modes = asked;
  } else if (action.modes !== undefined && action.modes.length > 0) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${characteristics.name} has no modes to choose`);
  }

  /*
    X is announced with the spell (CR 601.2b), so it arrives with the action rather than being
    asked for on resolution — and it is checked **below**, against the cost being paid rather than
    against the printed one (D481). See `payingCost`, past the chain that resolves which cost this
    casting actually pays.
  */
  const printedCost = parseManaCost(def?.manaCost);

  // The kicker is announced with the spell (CR 702.32a), so it arrives on the action like X and
  // the modes do. Refused on a card without one rather than ignored: a client sending it has
  // misread the card, and silently dropping it would put a `kicked` on the stack object that the
  // card's own effect reads.
  const kicked = action.kicked === true;
  if (kicked && script?.kicker === undefined) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${characteristics.name} has no kicker`);
  }
  // A double kicker's choice (D1099): which of the two, or both. Only with a second to choose.
  const kickedWith = kicked ? action.kickedWith ?? 'first' : undefined;
  if (kickedWith !== undefined && kickedWith !== 'first' && script?.kicker?.second === undefined) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${characteristics.name} has only one kicker`);
  }
  // Multikicker (D1100): its cost once per time.
  const kickCount = kicked && script?.kicker?.multi === true ? Math.max(1, Math.floor(action.kickCount ?? 1)) : undefined;
  if (action.kickCount !== undefined && kickCount === undefined) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${characteristics.name} has no multikicker`);
  }
  const kickerCost = kickCount !== undefined ? (script?.kicker?.cost ?? '').repeat(kickCount)
    : kickedWith === 'second' ? script?.kicker?.second?.cost ?? ''
    : kickedWith === 'both' ? `${script?.kicker?.cost ?? ''}${script?.kicker?.second?.cost ?? ''}`
      : script?.kicker?.cost ?? '';

  /*
    And buyback, the kicker's twin: announced with the spell, refused on a card without one.

    With one refusal of its own. A **permanent** spell never leaves the stack for a graveyard — it
    becomes a permanent — so "instead of into your graveyard" has nothing to replace and the extra
    mana would buy nothing at all. `legalActions` never offers the row on one; this is the half that
    makes a hand-built action agree with the table.
  */
  const boughtBack = action.buyback === true;
  if (boughtBack) {
    if (script?.buyback === undefined) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${characteristics.name} has no buyback`);
    }
    if (!hasType(characteristics.typeLine, 'instant')
      && !hasType(characteristics.typeLine, 'sorcery')) {
      throw new EngineError('RULE_NOT_APPLICABLE',
        'buyback returns the card as it resolves, which a permanent spell never does');
    }
    if (kicked) {
      throw new EngineError('RULE_NOT_APPLICABLE',
        'the kicker and buyback are both paid on top of the printed cost, and no card in this pool has both');
    }
  }

  /*
    And replicate, announced the same way and for the same reason — with one difference: it is a
    **count** rather than a yes (CR 702.56).

    Refused rather than clamped when it is out of range, which is this file's rule for every
    announced number: a client that sent a count it cannot pay for is a client asking for a spell
    that does not exist, and the engine is the authority on what a casting cost. The payment below
    is where "cannot pay for" gets decided, because that is where the whole cost is assembled.
  */
  const replicated = action.replicate ?? 0;
  if (replicated !== 0) {
    if (script?.replicate === undefined) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${characteristics.name} has no replicate`);
    }
    if (!Number.isInteger(replicated) || replicated < 1) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'replicate is paid a whole number of times');
    }
    if (kicked) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'replicate and the kicker are both paid on top of the printed cost, and no card in this pool has both');
    }
  }

  /*
    Evoke, announced with the spell for the same reason the kicker is (CR 702.74a).

    Both players read the stack to decide whether to answer a spell, and whether this one was
    evoked is the difference between a creature they will have to deal with and one that is about
    to sacrifice itself — so it is announced at cast time and public from then on. Refused on a
    card without evoke rather than ignored, which is the rule this file keeps for every flag: a
    client sending one has misread the card, and a cast that quietly charged the printed cost
    would be a different spell from the one that was asked for.

    And refused alongside the other alternative costs, because that is what "alternative" means: a
    spell is cast for one cost (CR 601.2f). Nothing in the pool has evoke and flashback, and the
    refusal is there so that the next card to try cannot be cast for two costs at once.
  */
  const evoked = action.evoked === true;
  const dashed = action.dashed === true;
  /*
    And bestow, the third of the family and the one that changes what the spell is (CR 702.103b).

    Validated with the other two because the refusals are the same three — no such keyword on the
    card, not in your hand, not beside another alternative cost — and then it does one thing they
    do not: the card is marked as an Aura **now**, before the object goes on the stack, because a
    bestowed creature spell is an Aura spell from the moment it is announced. See
    `CardInstance.bestowed`.
  */
  const bestowed = action.bestowed === true;
  /*
    And spectacle, the one of the four with a condition on it (CR 702.137a).

    The extra refusal is the condition itself: an alternative cost you may not pay is not one you
    may announce (CR 601.2b), so a Skewer the Critics sent for {R} on a turn nobody has been hit is
    refused rather than charged. `legalActions` never offers the row in that case, which makes this
    the same belt-and-braces every other flag here has — the engine is the authority on what a
    spell cost, not the client.
  */
  const spectacled = action.spectacled === true;
  /*
    And overload, the fifth and the only one that is dearer than the printed cast (CR 702.96).

    Validated with the other four because the rule is the same rule — one alternative cost per cast,
    from your hand, on a card that has the keyword. What is different is on the other side of the
    resolution: this flag changes which effect runs, so it travels on the stack object and
    `completeResolution` reads it.
  */
  const overloaded = action.overloaded === true;
  // And the commander's free cast (D653), the sixth: validated with the five for the same reasons.
  const commanderFree = action.commanderFree === true;
  // And the pitch (D691), the seventh: a card of the printed colour from hand instead of the mana.
  const pitchCast = action.pitchCast === true;
  /*
    And rebound, which is not an alternative cost at all and so is not validated with the five
    above: nothing is announced, nothing is chosen, and the player is not asked. It is a fact about
    **where this spell was cast from** (CR 702.88a), read here because here is the last moment
    anybody knows — the card is on the stack from the next line on.

    Which is also the whole of the loop-breaker: the rebound casting comes out of exile, so it is
    not flagged, so it does not rebound again. See `StackObject.rebounding`.
  */
  const rebounding = script?.rebound === true && inst.zone === 'hand' && inst.zoneSeat === action.by;
  // Awaken (D932): an alternative cost, validated with the others.
  const awakened = action.awakened === true;
  // And prototype (D934).
  const prototyped = action.prototyped === true;
  // And impending (D1097).
  const impended = action.impended === true;
  // And a printed mana or life alternative (D1251).
  const altCast = action.altCast === true;
  // And mutate (D1987, CR 702.140a): cast onto a non-Human creature its caster owns.
  const mutated = action.mutated === true;
  // The card's own, or Fist of Suns's for any spell (D1804): see `altCostFor`.
  const altCostEff = altCast ? altCostFor(state, action.by, inst, script) : undefined;
  if (evoked || dashed || bestowed || spectacled || overloaded || commanderFree || pitchCast || awakened || prototyped || impended || altCast || mutated) {
    const word = evoked ? 'evoke' : dashed ? 'dash' : bestowed ? 'bestow'
      : spectacled ? 'spectacle' : overloaded ? 'overload' : pitchCast ? 'pitch cost' : awakened ? 'awaken'
        : prototyped ? 'prototype' : impended ? 'impending' : altCast ? 'alternative cost' : mutated ? 'mutate' : 'free cast';
    /*
      An alternative cost is paid *instead of* another (CR 601.2f), which includes the other one
      here: a card printed with both is cast for one of them.

      Asked before "has no evoke", because a client sending both flags has made this mistake and
      not that one — and a card that has dash and not evoke would otherwise be refused for the
      keyword it does not have rather than for the two it was sent.
    */
    if (flashback || escape || retrace || yardBy !== undefined || foretold || offered || kicked || boughtBack
      || [evoked, dashed, bestowed, spectacled, overloaded, commanderFree, pitchCast, awakened, prototyped, impended, altCast, mutated].filter(Boolean).length > 1) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${word} is an alternative cost: it is paid instead of another, not beside one`);
    }
    if ((evoked ? script?.evoke : dashed ? script?.dash
      : bestowed ? script?.bestow : spectacled ? script?.spectacle
        : overloaded ? script?.overload : pitchCast ? script?.pitch : awakened ? script?.awaken
          : prototyped ? script?.prototype : impended ? script?.impending : altCast ? altCostEff : mutated ? script?.mutate
            // Omniscience's free cast (D1785) is the caster's, not the card's.
            : (script?.freeWithCommander ?? (inst.zone === 'hand' && castsFreeFromHand(state, action.by) ? true : undefined))) === undefined) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${characteristics.name} has no ${word}`);
    }
    // Spectacle, and surge (D928), prowl and freerunning (D935): one flag, four conditions.
    const refusal = spectacled && script?.spectacle !== undefined
      ? spectacleRefusal(state, action.by, state.cardDefs[inst.defKey], script.spectacle) : null;
    if (refusal !== null) throw new EngineError('RULE_NOT_APPLICABLE', refusal);
    if (commanderFree && !(script?.freeWithCommander === true && controlsACommander(state, action.by))
      && !(inst.zone === 'hand' && castsFreeFromHand(state, action.by))) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'you do not control a commander');
    }
    if (altCast && altCostEff !== undefined && !altCostOpen(state, action.by, altCostEff)) {
      throw new EngineError('RULE_NOT_APPLICABLE', altCostEff.ifOpponentCast !== undefined
        ? `no opponent has cast ${altCostEff.ifOpponentCast} or more spells this turn`
        : altCostEff.ifControl === undefined
        ? `you do not have the life to pay ${characteristics.name}'s alternative cost`
        : `you need to control a ${altCostEff.ifControl} to pay ${characteristics.name}'s alternative cost`);
    }
    if (pitchCast && script?.pitch?.notYourTurn === true && state.activeSeat === action.by) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'that pitch cost is only payable when it is not your turn');
    }
    if (inst.zone !== 'hand' || inst.zoneSeat !== action.by) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'that card is not in your hand');
    }
  }

  /*
    What this casting points at — which for a bestowed one is a creature to enchant rather than
    whatever the card ordinarily targets (CR 702.103b).

    The same constant `legalActions` offered the play from, so the offer and the cast cannot
    disagree about what is being asked for: the rule convoke established and every cost since has
    kept.
  */
  /*
    Splice (D1483, CR 702.47a): cards revealed from the caster's hand as an Arcane spell is cast,
    each with splice onto Arcane, none of them the spell itself, each once. Their costs are added
    to the spell's and their targets follow its own; the cards stay in hand.
  */
  const splicing = [...(action.spliced ?? [])];
  if (splicing.length > 0) {
    const wrong = splicing.find((id) => {
      const onto = scriptForCard(state.cardDefs[state.instances[id]?.defKey ?? ''])?.splice?.onto;
      return onto !== undefined && !spliceFits(onto, characteristics.typeLine);
    });
    if (wrong !== undefined) {
      const onto = scriptForCard(state.cardDefs[state.instances[wrong]!.defKey])!.splice!.onto;
      throw new EngineError('RULE_NOT_APPLICABLE', `${characteristics.name} is not ${onto === 'Arcane' ? 'an Arcane spell' : 'an instant or sorcery spell'}`);
    }
    if (offered || action.flashback === true || action.escape === true) throw new EngineError('RULE_NOT_APPLICABLE', 'splice only onto a spell cast from your hand');
    const hand = listAt(state, zoneKey(action.by, 'hand'));
    if (new Set(splicing).size !== splicing.length || splicing.some((id) => id === inst.id || !hand.includes(id)
      || scriptForCard(state.cardDefs[state.instances[id]?.defKey ?? ''])?.splice === undefined)) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'splice only different cards in your hand with splice onto Arcane');
    }
  }
  const splicedScriptsNow = splicing.map((id) => scriptForCard(state.cardDefs[state.instances[id]!.defKey])!);
  const specs = [...(bestowed
    ? [BESTOW_TARGET]
    // Mutate's one target (D1987), in place of the card's own.
    : mutated ? [MUTATE_TARGET]
    // And an overloaded one points at nothing at all: "change each instance of 'target' to 'each'"
    // (CR 702.96a). An empty spec list is also what refuses targets sent with it, through the same
    // `checkTargets` every other cast goes through.
    : overloaded ? []
      : modes === undefined ? spellTargets(script) : modeTargetSpecs(modesOf(script, modes))),
    // Each spliced card's "target" is its own instance of the word (CR 601.2c), as a mode's is.
    ...splicedScriptsNow.flatMap((s, n) => (s.targets ?? []).map((spec) => ({ ...spec, modeInstance: 100 + n })))];
  /*
    Awaken's land (D932) is the last target sent, checked against its own spec and held apart from
    the spell's targets on `StackObject.awakenOn`.
  */
  const sent = action.targets ?? [];
  let awakenOn: string | undefined;
  if (awakened) {
    const land = sent[sent.length - 1];
    const landCheck = land === undefined ? { ok: false as const, reason: 'choose a land you control to awaken' }
      : checkTargets(state, [AWAKEN_LAND], [land], action.by, inst.id);
    if (!landCheck.ok || land === undefined || land.kind !== 'card') {
      throw new EngineError('RULE_NOT_APPLICABLE', landCheck.reason ?? 'choose a land you control to awaken');
    }
    awakenOn = land.id;
  }
  const chosen = awakened ? sent.slice(0, -1) : sent;
  // "X target creatures" (D1566): counted by the X announced with the cast. See `withAnnouncedX`.
  const announced = withAnnouncedX(specs, action.x ?? 0);
  // Checked as the spell it is becoming (D1787): `asSpellBeingCast`.
  const check = asSpellBeingCast(inst.id, () => checkTargets(state, announced, chosen, action.by, inst.id));
  if (!check.ok) throw new EngineError('RULE_NOT_APPLICABLE', check.reason ?? 'illegal targets');

  /*
    The division, announced with the spell and with its targets (CR 601.2d).

    After the targets rather than with X and the modes, because it is a statement *about* the
    targets: "three damage divided" means nothing until there is a list to divide it among, and a
    division checked first would have to be re-checked once the list arrived.
  */
  const divided = checkDivision(specs, chosen, action.division, action.x ?? 0);
  if (!divided.ok) throw new EngineError('RULE_NOT_APPLICABLE', divided.reason ?? 'that division does not add up');

  /*
    An additional cost that is not optional, chosen and checked before anything is spent.

    A cost, not a target: it is paid as the spell is cast, so the creature is in the graveyard
    before anybody may respond and cannot be saved in reply. And a spell whose additional cost
    cannot be paid is not castable at all (CR 601.2h) — "you have no creature to sacrifice" rather
    than a spell that sits on the stack waiting for one.
  */
  let sacrificed: string | null = null;
  // A counted sacrifice (D1454): every one chosen by the caster, all different, exactly as many.
  let sacrificedMany: readonly string[] = [];
  let sacrificedName = '';
  let sacrificedStats: SacrificedStats | null = null;
  // A kicker paid in a sacrifice or in life (D1103): an additional cost of the kicked cast only.
  const kickerExtra = action.kicked === true ? script?.kicker?.additional : undefined;
  // And a flashback paid the same way (D1434): an additional cost of the graveyard casting only.
  const flashbackExtra = flashback ? script?.flashback?.additional : undefined;
  // And a buyback paid the same way (D1435): an additional cost of the bought-back cast only.
  const buybackExtra = boughtBack ? script?.buyback?.additional : undefined;
  const sacrificeAsked = script?.additionalCost !== undefined && 'sacrifice' in script.additionalCost
    ? script.additionalCost
    : kickerExtra !== undefined && 'sacrifice' in kickerExtra ? kickerExtra
      : flashbackExtra !== undefined && 'sacrifice' in flashbackExtra ? flashbackExtra
        : buybackExtra !== undefined && 'sacrifice' in buybackExtra ? buybackExtra : undefined;
  // "Pay X life" as an additional cost (D579): see `CardScript.additionalCost`.
  const lifeX = script?.additionalCost !== undefined && 'lifeX' in script.additionalCost;
  // An X paid in graveyard cards (D1734): see `additionalCost.exileFromGraveyardX`.
  const graveX = script?.additionalCost !== undefined && 'exileFromGraveyardX' in script.additionalCost
    ? script.additionalCost.exileFromGraveyardX : undefined;
  // "Sacrifice X creatures" (D1740): as many as the X announced, sent in `sacrifices`.
  const sacrificeX = sacrificeAsked !== undefined && 'sacrificeX' in sacrificeAsked && sacrificeAsked.sacrificeX === true;
  const sacrificeCount = sacrificeAsked === undefined ? 1 : sacrificeX ? action.x ?? 0 : sacrificeAsked.sacrificeCount ?? 1;
  if (sacrificeX) {
    const options = sacrificeOptions(state, action.by, inst.id, sacrificeAsked!);
    const chosen = action.sacrifices ?? [];
    if (chosen.length !== sacrificeCount || new Set(chosen).size !== chosen.length) {
      throw new EngineError('RULE_NOT_APPLICABLE', `choose ${sacrificeCount} different ${sacrificeWords(sacrificeAsked!)}s to sacrifice for ${characteristics.name}, as many as X`);
    }
    if (chosen.some((id) => !options.includes(id))) {
      throw new EngineError('RULE_NOT_APPLICABLE', `that ${sacrificeWords(sacrificeAsked!)} cannot be sacrificed for this`);
    }
    sacrificedMany = chosen;
  } else if (action.sacrifices !== undefined && sacrificeCount <= 1) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${characteristics.name} does not sacrifice several permanents`);
  }
  if (sacrificeX) {
    // Read above.
  } else if (sacrificeAsked !== undefined && sacrificeCount > 1) {
    const options = sacrificeOptions(state, action.by, inst.id, sacrificeAsked);
    const fodder = sacrificeWords(sacrificeAsked);
    const chosen = action.sacrifices ?? [];
    if (options.length < sacrificeCount) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${characteristics.name} asks for ${sacrificeCount} ${fodder}s to sacrifice, and you have ${options.length}`);
    }
    if (chosen.length !== sacrificeCount || new Set(chosen).size !== chosen.length) {
      throw new EngineError('RULE_NOT_APPLICABLE', `choose ${sacrificeCount} different ${fodder}s to sacrifice for ${characteristics.name}`);
    }
    if (chosen.some((id) => !options.includes(id))) {
      throw new EngineError('RULE_NOT_APPLICABLE', `that ${fodder} cannot be sacrificed for this`);
    }
    if (action.casualty === true) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${characteristics.name} already sacrifices for its additional cost`);
    }
    sacrificedMany = chosen;
  } else if (sacrificeAsked !== undefined) {
    const options = sacrificeOptions(state, action.by, inst.id, sacrificeAsked);
    // What it eats, in the card's own words, so the refusal names the thing that is missing.
    const fodder = sacrificeWords(sacrificeAsked);
    if (options.length === 0) {
      throw new EngineError('RULE_NOT_APPLICABLE', `you have no ${fodder} to sacrifice for ${characteristics.name}`);
    }
    if (action.sacrifice === undefined) {
      throw new EngineError('RULE_NOT_APPLICABLE', `choose ${/^[aeiou]/.test(fodder) ? 'an' : 'a'} ${fodder} to sacrifice for ${characteristics.name}`);
    }
    if (!options.includes(action.sacrifice)) {
      throw new EngineError('RULE_NOT_APPLICABLE', `that ${fodder} cannot be sacrificed for this`);
    }
    sacrificed = action.sacrifice;
    if (action.casualty === true) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${characteristics.name} already sacrifices for its additional cost`);
    }
  } else if (action.emerged === true) {
    // Emerge (D929): the creature sacrificed, whose mana value comes off the generic cost below.
    if (script?.emerge === undefined) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${characteristics.name} has no emerge`);
    }
    const victim = action.sacrifice === undefined ? undefined : state.instances[action.sacrifice];
    if (victim === undefined || victim.zone !== 'battlefield' || victim.zoneSeat !== action.by
      || victim.id === inst.id || !characteristicsOf(state, victim).isCreature) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'emerge needs a creature you control to sacrifice');
    }
    sacrificed = victim.id;
  } else if (action.casualty === true) {
    // Casualty (D923): a creature with power N or greater, sacrificed as the spell is cast.
    if (script?.casualty === undefined) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${characteristics.name} has no casualty`);
    }
    if (action.sacrifice === undefined
      || !casualtyOptions(state, action.by, inst.id, script.casualty).includes(action.sacrifice)) {
      throw new EngineError('RULE_NOT_APPLICABLE', `casualty ${script.casualty} needs a creature you control with power ${script.casualty} or greater`);
    }
    sacrificed = action.sacrifice;
  } else if (action.sacrifice !== undefined) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${characteristics.name} has no additional cost to pay`);
  }
  /*
    "Discard a card" as an additional cost (D585), chosen and checked here for the reason the
    sacrifice is: a refusal has to leave the hand as it was. Never the spell itself — it is in
    the hand as this runs and on the stack by the time anything is paid.
  */
  let discardedForCost: string | null = null;
  // "Discard X cards" (D1741): exactly X different cards of the others in hand, the caster's choice.
  const discardX = script?.additionalCost !== undefined && 'discardX' in script.additionalCost;
  let discardedManyForCost: readonly string[] = [];
  if (discardX) {
    const options = discardOptions(state, action.by, inst.id);
    const chosen = action.discards ?? [];
    if (chosen.length !== (action.x ?? 0) || new Set(chosen).size !== chosen.length || chosen.some((id) => !options.includes(id))) {
      throw new EngineError('RULE_NOT_APPLICABLE', `choose ${action.x ?? 0} different cards in your hand to discard for ${characteristics.name}, as many as X`);
    }
    discardedManyForCost = chosen;
  } else if (action.discards !== undefined) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${characteristics.name} does not ask for several discards`);
  }
  // "Discard a card at random" (D2011): another card in hand to discard, picked as the cost is paid.
  const discardRandom = script?.additionalCost !== undefined && 'discardRandom' in script.additionalCost;
  if (discardRandom && discardOptions(state, action.by, inst.id).length === 0) {
    throw new EngineError('RULE_NOT_APPLICABLE', `you have no other card to discard at random for ${characteristics.name}`);
  }
  let pitchedForCost: string | null = null;
  if (retrace) {
    // A land card, and only a land card (CR 702.81a) — the offer listed exactly these.
    const lands = listAt(state, zoneKey(action.by, 'hand')).filter((card) =>
      hasType(parseTypeLine(state.cardDefs[state.instances[card]?.defKey ?? '']?.typeLine), 'land'));
    if (action.discarded === undefined || !lands.includes(action.discarded)) {
      throw new EngineError('RULE_NOT_APPLICABLE', `retrace asks you to discard a land card from your hand`);
    }
    discardedForCost = action.discarded;
  } else if ((script?.additionalCost !== undefined && 'discard' in script.additionalCost)
    // Jump-start's discard (D908), asked only of the graveyard casting.
    || (flashback && script?.flashback?.discard === true)) {
    const options = discardOptions(state, action.by, inst.id);
    if (options.length === 0) {
      throw new EngineError('RULE_NOT_APPLICABLE', `you have no card to discard for ${characteristics.name}`);
    }
    if (action.discarded === undefined) {
      throw new EngineError('RULE_NOT_APPLICABLE', `choose a card to discard for ${characteristics.name}`);
    }
    if (!options.includes(action.discarded)) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'that card cannot be discarded for this');
    }
    discardedForCost = action.discarded;
  } else if (pitchCast) {
    // The pitch (D691): exiled rather than discarded, so it is held apart from the discard above.
    const options = pitchOptions(state, action.by, inst.id, script?.pitch?.colour ?? '');
    if (action.discarded === undefined || !options.includes(action.discarded)) {
      throw new EngineError('RULE_NOT_APPLICABLE', `choose another ${script?.pitch?.colour ?? ''} card in your hand to exile for ${characteristics.name}`);
    }
    pitchedForCost = action.discarded;
  } else if (evoked && script?.evoke?.pitch !== undefined) {
    // A pitched evoke (D1377), exiled the way the pitch above is.
    const options = pitchOptions(state, action.by, inst.id, script.evoke.pitch);
    if (action.discarded === undefined || !options.includes(action.discarded)) {
      throw new EngineError('RULE_NOT_APPLICABLE', `choose another ${script.evoke.pitch} card in your hand to exile to evoke ${characteristics.name}`);
    }
    pitchedForCost = action.discarded;
  } else if (action.discarded !== undefined) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${characteristics.name} does not ask for a discard`);
  }
  const pitchLife = pitchCast ? script?.pitch?.life ?? 0
    // A printed life alternative (D1251): Snuff Out's 4.
    : altCast ? altCostEff?.life ?? 0
    // Bolas's Citadel's (D731): the mana value of the face cast, paid the same way.
    : payLifeFromTop ? def?.cmc ?? 0 : 0;
  if (!canPayLife(state, action.by, pitchLife)) {
    throw new EngineError('RULE_NOT_APPLICABLE', `you do not have ${pitchLife} life to pay for ${characteristics.name}`);
  }
  /*
    And a printed amount of life (D585): nothing to choose, and refused at exactly the life that
    would end the game — the rule `AbilityCost.life` keeps, and the one the offer was made by.
  */
  const lifeForCost = (script?.additionalCost !== undefined && 'life' in script.additionalCost
    ? script.additionalCost.life
    : 0) + (kickerExtra !== undefined && 'life' in kickerExtra ? kickerExtra.life : 0)
    + (flashbackExtra !== undefined && 'life' in flashbackExtra ? flashbackExtra.life : 0)
    + (buybackExtra !== undefined && 'life' in buybackExtra ? buybackExtra.life : 0);
  if (!canPayLife(state, action.by, lifeForCost)) {
    throw new EngineError('RULE_NOT_APPLICABLE', `you do not have ${lifeForCost} life to pay for ${characteristics.name}`);
  }

  // The tax is generic mana on top of the printed cost, and it only applies to a cast from the
  // command zone. It goes up by two *after* the cast, so the first one is offered of it.
  // Per commander when there are two (D640). See `commanderTaxFor`.
  const tax = fromCommand ? commanderTaxFor(state, inst.id) : 0;
  /*
    "This spell costs {1} more to cast for each target beyond the first" (D579): generic mana on
    top of the cost, like the tax, and counted off the targets just checked. Kept apart from `tax`
    because that name also feeds the commander's next cast and the log line; `surcharge` is the
    two together, which is what the payment below adds.
  */
  const targetTax = (script?.extraTargetCost ?? 0) * Math.max(0, chosen.length - 1);
  const surcharge = tax + targetTax;
  // The kicker is paid as part of the spell's total cost, so it goes to `payFrom` as more symbols
  // on the same cost rather than as a second payment: a kicked spell either gets cast or does not,
  // and a player who could pay the printed cost but not the kicker must not end up having paid
  // half of it.
  // Flashback *replaces* the cost rather than adding to it, which is the difference between it
  // and the kicker and the reason the two cannot both be paid on one casting.
  const chainCost = flashback
    ? flashbackCostOf(state, inst.id)
    // Escape replaces it too, and the cards it also costs are paid below rather than here: this
    // chain is about mana, and the mana half of an escape cost is all of what `payFrom` sees.
    : escape ? escaping?.cost
      // Foretell replaces the printed cost, like flashback, which is why it is in the same chain
      // rather than beside the kicker: a foretold spell is cast for one cost and not for two.
      : foretold ? script?.foretell?.cost
        // And evoke, the fourth that replaces it: cheaper than what is printed, and the whole of
        // what this casting pays. What it costs besides the mana is the permanent, and that is
        // not paid here — it is paid on the battlefield, by the card's own trigger.
        : evoked ? script?.evoke?.cost
          // And dash, evoke's mirror: cheaper again, and what it costs besides the mana is the
          // permanent's stay rather than its life. Paid where the spell resolves, like evoke's.
          : dashed ? script?.dash?.cost
            // And bestow, which replaces the cost the way the other two do — and is the only one
            // of the three where what you are paying for is a different kind of permanent.
            : bestowed ? script?.bestow?.cost
            // And awaken (D932), another that replaces the printed cost.
            : awakened ? script?.awaken?.cost
            : prototyped ? script?.prototype?.cost
            : impended ? script?.impending?.cost
            // And mutate (D1987).
            : mutated ? script?.mutate?.cost
              // And spectacle, the fifth and last of the chain: cheaper again, and the only one
              // whose availability is a fact about the turn rather than about the card.
              : spectacled ? script?.spectacle?.cost
                // And overload, the only one of the five that is dearer than printed — and still an
                // alternative cost, so it replaces rather than adds, which is the whole difference
                // from the kicker on the line below.
                : overloaded ? script?.overload?.cost
                  // And the commander's free cast (D653): nothing at all.
                  // And emerge (D929): its cost less the sacrificed creature's mana value.
                  : action.emerged === true && sacrificed !== null
                    ? reducedCostText(script?.emerge?.cost ?? '', state.cardDefs[state.instances[sacrificed]!.defKey]?.cmc ?? 0) ?? undefined
                  // And a plotted card's later cast (D922): without paying its mana cost.
                  // A printed mana alternative (D1251): the Bringers' five colours, or nothing for life.
                  : altCast ? altCostEff?.mana ?? '{0}'
                  : commanderFree || pitchCast || plotCast || freeFromExile || payLifeFromTop ? '{0}'
                  : exileCost !== undefined ? exileCost
                  : kicked ? `${def?.manaCost ?? ''}${kickerCost}`
                  // And buyback, which adds on top exactly as the kicker does — what differs
                  // between them is what the mana buys, not how it is paid.
                  : boughtBack ? `${def?.manaCost ?? ''}${script?.buyback?.cost ?? ''}`
                    /*
                      And replicate, the other cost that *adds* — and the only one that adds the
                      same symbols several times over. Written out as a repeated string rather than
                      as arithmetic on a parsed cost for the reason `legalActions` does the same:
                      `{1}{R}{1}{R}` is two generic and two red, and adding numbers would lose the
                      coloured half.
                    */
                    : replicated > 0
                      ? `${def?.manaCost ?? ''}${(script?.replicate?.cost ?? '').repeat(replicated)}`
                      : def?.manaCost;
  // Spree (D1472): the chosen modes' additional costs, on top of whichever cost this is.
  // And escalate's for each mode beyond the first (D1473): see `modeExtraCost`.
  const spreeExtra = modeExtraCost(script?.modal, modes ?? []);
  // And splice's costs (D1483), each added to whatever this casting pays.
  const spliceExtra = splicedScriptsNow.map((s) => s.splice!.cost).join('');
  /*
    The flash premium (D1499): paid only when the cast is made at a time the spell could not
    otherwise be cast — not at sorcery speed, and with no other flash. On the printed cost only, as
    the offer adds it.
  */
  const flashFree = characteristics.typeLine.types.some((t) => t.toLowerCase() === 'instant') || characteristics.keywords.has('flash')
    || script?.castAsThoughFlash !== undefined
    || (script?.flashWhile !== undefined && conditionHolds(state, script.flashWhile, action.by, inst.id))
    || flashGranted(state, action.by, characteristics);
  const flashPremium = script?.flashForCost !== undefined && !offered && !flashFree && !atSorcerySpeed(state, action.by)
    && chainCost === def?.manaCost ? script.flashForCost : '';
  // And "a spell cast this way costs {2} more" (D2112): see `playFromExile.extraCost`.
  const exileExtra = inst.zone === 'exile' && inst.playFromExile?.by === action.by && !offered ? inst.playFromExile.extraCost ?? '' : '';
  const costText = spreeExtra === '' && spliceExtra === '' && flashPremium === '' && exileExtra === '' ? chainCost : `${chainCost ?? ''}${spreeExtra}${spliceExtra}${flashPremium}${exileExtra}`;
  /*
    **X, checked against the cost being paid** (CR 601.2b, CR 107.3b, D481).

    It sits here rather than beside the modes because this is the first line that knows which cost
    this casting pays: foretell, flashback, escape, evoke, dash, bestow, spectacle and overload each
    *replace* the printed cost above, and a replacement may carry an {X} the printed cost has none
    of. **Starnheim Unleashed is `{2}{W}{W}` with `Foretell {X}{X}{W}`** — checking the printed cost
    refused an X the engine's own offer had just promised, because `legalActions` offers `xMax` off
    the cost being paid, and one pod in 200 died on the disagreement.

    An **offered** cast reads the printed cost instead, which is not an inconsistency: the rule for
    those is CR 107.3b and it is enforced where the offer is read — X is nought in a cost that is
    not being paid, and a cascade'd `{X}{R}` is cast for X=0 rather than refused (D460).

    Refused rather than ignored when the cost being paid has no {X} at all: a client sending one has
    misunderstood the card, and silently dropping it would put an x on the stack object that an
    effect could read.
  */
  /*
    An offer with a cost of its own is that cost (D700): a madness or miracle cast is paid at the
    offer's price, and `legalActions` sizes X off it — Welcome to the Fold is printed `{2}{U}{U}`
    with `Madness {X}{U}{U}`, and reading the printed cost here refused the X the table had just
    offered (sweep 56101). An empty offer — cascade — still reads the printed cost (D460).
  */
  const offerCost = state.pendingOfferedCast?.cost ?? '';
  const payingCost = offered ? (offerCost === '' ? printedCost : parseManaCost(offerCost)) : parseManaCost(costText);
  if (action.x !== undefined) {
    if (!payingCost.x && !lifeX && graveX === undefined && !sacrificeX && !discardX) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${characteristics.name} has no X to choose`);
    }
    if (!Number.isInteger(action.x) || action.x < 0) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'X must be a whole number, and cannot be negative');
    }
  }
  /*
    And an X that is life: checked before anything is spent, like the sacrifice above it, and
    refused at exactly the life that would end the game — the rule `AbilityCost.life` keeps.
  */
  const lifePaidForX = lifeX ? action.x ?? 0 : 0;
  if (!canPayLife(state, action.by, lifePaidForX)) {
    throw new EngineError('RULE_NOT_APPLICABLE', `you do not have ${lifePaidForX} life to pay`);
  }

  /*
    And what the permanents on the table have done to the cost: a Goblin Electromancer, a Thalia.

    Through `costChangeFor`, which is the same function `legalActions` used to decide this cast was
    affordable — the offer and the payment asking one question of one state, which is the rule this
    file keeps for convoke, crew and morph too.

    Applied **after** the commander tax rather than before it, which is the ordering the rules give
    (CR 601.2f: increases, then reductions) and the only one that behaves: a reduction taken off the
    printed cost first would floor at nought and then have the tax added on top, so a taxed
    commander would come out cheaper than an untaxed one is dear.
  */
  // With the targets already chosen (CR 601.2c before 601.2f), so "if it targets …" is answered (D611).
  const boardChange = costChangeFor(state, action.by, def, action.card, action.targets ?? []);
  /*
    Strive's coloured half (D1357): one of each symbol for each target beyond the first, added to
    the coloured mana the board adds, so it goes through the same `withCostChange` as the Leeches'.
  */
  const striveColoured = (script?.extraTargetColoured ?? []).length === 0 || chosen.length <= 1 ? []
    : Array.from({ length: chosen.length - 1 }, () => script!.extraTargetColoured!).flat();
  const change = striveColoured.length === 0 ? boardChange
    : { ...boardChange, coloured: [...(boardChange.coloured ?? []), ...striveColoured] };

  /*
    Convoke, which widens what may pay rather than changing what it costs (CR 702.51).

    Worked out by the same `tapToPayPlan` that decided whether to offer this cast at all, so the
    offer and the payment cannot disagree — the rule this file exists to keep. The creatures are
    tapped here, as the cost is paid, which is also what makes the "became tapped" triggers fire at
    the right moment: a City of Brass convoked for a spell charges its life now, not on resolution.

    Recomputed rather than carried on the action: it is a fact about the board at the moment of
    casting, and a client naming its own creatures to tap would be a client choosing which of its
    permanents the engine taps.
  */
  let convoked: readonly string[] = [];
  let toPay: string | ManaCost | undefined = costText;
  let taxToPay = surcharge;
  // And a symbol made Phyrexian (D1733), which the parsed cost has to carry to `payFrom`.
  if (change.generic !== 0 || (change.coloured ?? []).length > 0 || (change.phyrexian ?? []).length > 0
    || change.floor !== undefined) {
    const printed = parseManaCost(costText);
    toPay = withCostChange(surcharge > 0 ? { ...printed, generic: printed.generic + surcharge } : printed, change, action.x ?? 0);
    // The tax is inside `toPay` now, so adding it again in `payFrom` would charge it twice.
    taxToPay = 0;
  }
  /*
    Delve, which pays part of the cost out of the graveyard (CR 702.112).

    Recomputed here rather than carried on the action, for the reason convoke is: how many cards
    this spell needs is a fact about the board at the moment of casting, and `delvePlan` is the
    same function that decided to offer the cast at all. A client choosing its own number would be
    choosing how much of its graveyard to spend — and choosing it a turn later than the engine did.

    Before convoke rather than after, which matters only in principle: no card in the pool has
    both, and the one that did would want the delve taken off the cost before the creatures were
    counted against what is left.
  */
  let delved: readonly string[] = [];
  if (script?.delve === true && !offered) {
    const printed = parseManaCost(costText);
    const taxed = surcharge > 0 ? { ...printed, generic: printed.generic + surcharge } : printed;
    const full = withCostChange(taxed, change, action.x ?? 0);
    const plan = delvePlan(state, action.by, full, manaSources(state, action.by));
    if (plan === null) {
      throw new EngineError('RULE_NOT_APPLICABLE',
        `cannot pay for ${characteristics.name}, even delving your whole graveyard`);
    }
    delved = plan.exiled;
    toPay = plan.cost;
    taxToPay = 0;
  }
  /*
    Convoke and improvise, which are one planner with two parameters (see `tapToPayPlan`): the
    permanents tapped are worked out here rather than carried on the action, for the reason this
    whole family is built that way — a client naming them would be a client deciding which of its
    own resources to spend, and the offer and the payment have to agree about the cost either way.
  */
  const tapRule: TapToPayRule | null = script?.convoke === true ? 'convoke'
    : script?.improvise === true ? 'improvise' : null;
  if (tapRule !== null && !offered) {
    const printed = parseManaCost(costText);
    const taxed = surcharge > 0 ? { ...printed, generic: printed.generic + surcharge } : printed;
    const full = withCostChange(taxed, change, action.x ?? 0);
    const plan = tapToPayPlan(state, action.by, full, manaSources(state, action.by), tapRule);
    if (plan === null) {
      throw new EngineError('RULE_NOT_APPLICABLE',
        `cannot pay for ${characteristics.name}, even with ${tapRule}`);
    }
    convoked = plan.tapped;
    // The plan's cost already carries the tax, so it must not be added a second time.
    toPay = plan.cost;
    taxToPay = 0;
  }
  // Harmonize (D1478): the creature `harmonizePlan` picks, tapped as convoke's are. See `flashback.harmonize`.
  if (flashback && script?.flashback?.harmonize === true && !offered) {
    const printed = parseManaCost(costText);
    const taxed = surcharge > 0 ? { ...printed, generic: printed.generic + surcharge } : printed;
    const plan = harmonizePlan(state, action.by, withCostChange(taxed, change, action.x ?? 0), manaSources(state, action.by));
    if (plan === null) {
      throw new EngineError('RULE_NOT_APPLICABLE', `cannot pay for ${characteristics.name}, even tapping a creature to harmonize`);
    }
    convoked = plan.tapped;
    toPay = plan.cost;
    taxToPay = 0;
  }
  let beforePay = state;
  for (const id of convoked) beforePay = withInstance(beforePay, id, { tapped: true });
  // "Tap N untapped creatures you control" as an additional cost (D2012), tapped before the mana.
  if (script?.additionalCost !== undefined && 'tapUntapped' in script.additionalCost && !offered) {
    const plan = tapCostPlan(beforePay, action.by, script.additionalCost.tapUntapped, inst.id);
    if (plan === null) {
      throw new EngineError('RULE_NOT_APPLICABLE', `you have too few untapped permanents to tap for ${characteristics.name}`);
    }
    for (const id of plan) beforePay = withInstance(beforePay, id, { tapped: true });
  }
  /*
    Conspire (D926): two untapped creatures sharing a colour with the spell, tapped as it is cast and
    before the mana is paid, so neither can also tap for it. The engine picks the two weakest.
  */
  if (action.conspire === true) {
    if (script?.conspire !== true) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${characteristics.name} has no conspire`);
    }
    const conspirators = conspireOptions(beforePay, action.by, inst.id, characteristics.colors).slice(0, 2);
    if (conspirators.length < 2) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'conspire needs two untapped creatures you control that share a color with it');
    }
    for (const id of conspirators) beforePay = withInstance(beforePay, id, { tapped: true });
  }
  /*
    And the one line that makes this an offered cast: nothing is paid.

    An empty cost through the same `payFrom` as every other cast rather than a branch around it,
    so that everything else that function does on the way — emptying nothing from the pool, tapping
    nothing, reporting an empty `tapped` list the message then reads — happens exactly as it would
    for a {0} spell. The commander tax goes with it: a tax is part of a cost, and this cost is not
    being paid.
  */
  if (offered) {
    // Whatever the offer says, which is nothing for cascade and a cost of its own for madness. The
    // commander tax goes either way: a tax is part of a printed cost, and this is not that cost.
    toPay = parseManaCost(state.pendingOfferedCast?.cost ?? '');
    taxToPay = 0;
  }
  // A spell, by its live type line, so a restricted mana source may pay for it (D595).
  const paid = payFrom(beforePay, action.by, toPay, action.x ?? 0, taxToPay, undefined,
    { spell: characteristics.typeLine, commander: inst.isCommander === true, spellColors: characteristics.colors }, sacrificed === null ? undefined : new Set([sacrificed]));
  let next = paid.state;
  // A dilemma faced (D1980): the caster chose one or more modes for this spell.
  if (modes !== undefined && modes.length > 0) next = { ...next, dilemmas: [...(next.dilemmas ?? []), action.by] };
  // The permission is spent (D1287): one spell a turn through each permanent.
  if (yardBy !== undefined) {
    // The key is asked of the state before the cast, where the card was still in the graveyard (D1288).
    const permit = scriptForCard(state.cardDefs[state.instances[yardBy]?.defKey ?? ''])?.castsFromGraveyard;
    const key = permit === undefined ? yardBy : yardSlotFor(state, yardBy, permit, inst.id) ?? yardBy;
    next = { ...next, yardCastsUsed: { ...(next.yardCastsUsed ?? {}), [key]: next.turn } };
  }
  /*
    Cavern of Souls and Delighted Halfling (D783): "Spend this mana only to cast …, and that spell
    can't be countered". The spell can't be countered when a source tapped for it made mana its
    uncounterable row makes, and that row's restriction allows this spell (the chosen creature type
    included). A source whose unrestricted row made the mana — Cavern's {C} — does not count. Mana
    tapped by hand earlier and floating is not traced back to its source.
  */
  const uncounterablePaid = paid.picks.some((pick) => {
    const source = state.instances[pick.key];
    if (source === undefined) return false;
    return (scriptForCard(state.cardDefs[source.defKey])?.abilities ?? []).some((row) => {
      const only = row.spendOnly;
      if (only?.uncounterable !== true || row.produces === undefined) return false;
      if (!only.allows({ spell: characteristics.typeLine, commander: inst.isCommander === true, spellColors: characteristics.colors })) return false;
      if (only.chosenType === true && (source.chosen?.type === undefined || !hasSubtype(characteristics.typeLine, source.chosen.type))) return false;
      return pick.types.some((type) => row.produces!.includes(type));
    });
  });
  // The life half of the cost, paid with the mana and before anybody may respond (CR 601.2h).
  if (lifePaidForX > 0) next = loseLife(next, action.by, lifePaidForX);
  if (lifeForCost > 0) next = loseLife(next, action.by, lifeForCost);
  // The pitch (D691): its life, and its card exiled, as the rest of the cost is paid.
  if (pitchLife > 0) next = loseLife(next, action.by, pitchLife);
  // And an alternative paid in lands (D1252): Daze's Island back to hand, Fireblast's two Mountains.
  if (altCast && script?.altCost?.lands !== undefined) {
    const lands = landCostPlan(next, action.by, script.altCost.lands);
    if (lands === null) throw new EngineError('RULE_NOT_APPLICABLE', `you do not control enough ${script.altCost.lands.basic === true ? 'basic land' : script.altCost.lands.subtype}s`);
    next = script.altCost.lands.how === 'return' ? moveToHand(next, lands) : sacrifice(next, lands);
  }
  // And web-slinging's tapped creature back to its owner's hand (D1481), as the cost is paid.
  // Sneak's unblocked attacker the same way (D1482), its attack kept for the spell to join.
  let sneakAttack: { defender: SeatIndex; planeswalker?: string } | undefined;
  if (altCast && script?.altCost?.returns !== undefined) {
    const returned = bouncePlan(next, action.by, script.altCost.returns, inst.id);
    if (returned === null) {
      throw new EngineError('RULE_NOT_APPLICABLE', script.altCost.sneak === true
        ? 'you control no unblocked attacker to return' : 'you control no tapped creature to return');
    }
    if (script.altCost.sneak === true) {
      const attack = next.combat.attacks.find((a) => a.attacker === returned[0]);
      if (attack !== undefined) sneakAttack = { defender: attack.defender, ...(attack.planeswalker === undefined ? {} : { planeswalker: attack.planeswalker }) };
      for (const id of returned) next = removeFromCombat(next, id);
    }
    next = moveToHand(next, returned);
  }
  // And the creature card revealed (D2017): its numbers carried as a sacrificed creature's are.
  if (script?.additionalCost !== undefined && 'reveal' in script.additionalCost && !offered) {
    const revealed = revealPlan(next, action.by, inst.id, script.additionalCost.reveal.colorless === true);
    if (revealed === null) {
      throw new EngineError('RULE_NOT_APPLICABLE', `you have no creature card to reveal for ${characteristics.name}`);
    }
    sacrificedStats = statsAsItLeaves(next, requireInstance(next, revealed));
    next = withInstance(next, revealed, { revealed: true });
  }
  // And the card beheld and exiled (D2016), linked to the spell for its leave trigger.
  if (script?.additionalCost !== undefined && 'beholdExile' in script.additionalCost && !offered) {
    const beheld = beholdExilePlan(next, action.by, inst.id, script.additionalCost.beholdExile.subtype);
    if (beheld === null) {
      throw new EngineError('RULE_NOT_APPLICABLE', `you have no ${script.additionalCost.beholdExile.subtype} to behold for ${characteristics.name}`);
    }
    if (next.instances[beheld]?.zone === 'battlefield') next = removeFromCombat(next, beheld);
    next = exileUntilLeaves(next, beheld, inst.id);
  }
  // And a required blight (D2014), as D1885's optional one is paid.
  if (script?.additionalCost !== undefined && 'blight' in script.additionalCost && !offered) {
    const creature = blightPlan(next, action.by);
    if (creature === null) {
      throw new EngineError('RULE_NOT_APPLICABLE', `you control no creature to blight for ${characteristics.name}`);
    }
    next = addCounters(next, creature, '-1/-1', script.additionalCost.blight);
  }
  // And permanents returned as an additional cost (D2013), after the mana: a land may tap for it first.
  if (script?.additionalCost !== undefined && 'returnToHand' in script.additionalCost && !offered) {
    const returned = bouncePlan(next, action.by, script.additionalCost.returnToHand, inst.id);
    if (returned === null) {
      throw new EngineError('RULE_NOT_APPLICABLE', `you control too few permanents to return for ${characteristics.name}`);
    }
    for (const id of returned) next = removeFromCombat(next, id);
    next = moveToHand(next, returned);
  }
  // And a creature tapped for it (D1828): Orim's Cure's "tap an untapped creature you control".
  if (altCast && script?.altCost?.tapsCreature === true) {
    const tapped = altTapPlan(next, action.by);
    if (tapped === null) throw new EngineError('RULE_NOT_APPLICABLE', 'you control no untapped creature to tap');
    next = withInstance(next, tapped, { tapped: true });
  }
  // And a creature sacrificed for it (D1829): Dark Triumph's "sacrifice a creature".
  if (altCast && script?.altCost?.sacrificesCreature === true) {
    const victim = altSacrificePlan(next, action.by, script.altCost.sacrificeOf);
    if (victim === null) throw new EngineError('RULE_NOT_APPLICABLE', 'you control no creature to sacrifice');
    next = sacrifice(next, [victim]);
  }
  if (pitchedForCost !== null) {
    const card = requireInstance(next, pitchedForCost);
    next = relocate(next, card, 'exile', card.owner, 'bottom');
  }
  // And the card discarded for it: a discard like any other, so `settle` raises it for madness
  // and for anything that watches one, and it is gone before anybody may respond.
  if (discardedForCost !== null) {
    const card = requireInstance(next, discardedForCost);
    next = relocate(next, card, 'graveyard', card.owner, 'bottom');
  }
  // And the one at random (D2011), picked now from what is left in hand.
  if (discardRandom) {
    const picked = pickAtRandom(next, discardOptions(next, action.by, inst.id));
    if (picked !== null) {
      next = picked.state;
      const card = requireInstance(next, picked.id);
      next = relocate(next, card, 'graveyard', card.owner, 'bottom');
    }
  }
  // And X of them (D1741), each a discard like the one above.
  for (const id of discardedManyForCost) {
    const card = requireInstance(next, id);
    next = relocate(next, card, 'graveyard', card.owner, 'bottom');
  }
  /*
    And the half of the cost that is paid in cards, exiled now as the rest of the cost is paid.

    As the spell is **cast**, not when it resolves, which is what makes this a cost: the cards are
    gone before anybody may respond, a countered Gurmag Angler does not give them back, and a
    Phoenix of Ash that escaped cannot be answered by somebody exiling its graveyard in reply.

    Escape's cards are chosen here rather than at the top because `graveyardFodder` has to be
    asked of the state the payment is happening in — and asked with the escaping card excluded,
    which is the "other" in "exile three other cards".
  */
  const exiling = escaping !== undefined
    ? graveyardFodder(next, action.by, inst.id, escaping.exile)
    : delved;
  for (const id of exiling) {
    const card = next.instances[id];
    if (card === undefined) continue;
    next = relocate(next, card, 'exile', card.owner, 'bottom');
  }
  // Cards exiled from the graveyard as an additional cost (D967), after any delve, never the spell.
  if (script?.additionalCost !== undefined && 'exileFromGraveyard' in script.additionalCost) {
    const want = script.additionalCost.exileFromGraveyard;
    const plan = graveyardCostPlan(next, action.by, want, inst.id);
    if (plan === null) {
      throw new EngineError('RULE_NOT_APPLICABLE', `you have too few ${want.words === '' ? '' : `${want.words} `}cards in your graveyard to exile for ${characteristics.name}`);
    }
    for (const id of plan) {
      const card = next.instances[id];
      if (card !== undefined) next = relocate(next, card, 'exile', card.owner, 'bottom');
    }
  }
  // And X of them (D1734), as many as the X announced.
  if (graveX !== undefined && (action.x ?? 0) > 0) {
    const plan = graveyardCostPlan(next, action.by, { count: action.x ?? 0, words: graveX.words, matches: graveX.matches }, inst.id);
    if (plan === null) {
      throw new EngineError('RULE_NOT_APPLICABLE', `you have too few ${graveX.words === '' ? '' : `${graveX.words} `}cards in your graveyard to exile ${action.x} for ${characteristics.name}`);
    }
    for (const id of plan) {
      const card = next.instances[id];
      if (card !== undefined) next = relocate(next, card, 'exile', card.owner, 'bottom');
    }
  }
  // A behold or a reveal (D1827): only with a card of the type to show.
  const beholding = action.kicked === true ? script?.kicker?.behold : undefined;
  if (beholding !== undefined && !canBehold(state, action.by, inst.id, beholding)) {
    throw new EngineError('RULE_NOT_APPLICABLE', `you have no ${beholding.subtype} to ${/behold/i.test(script?.kicker?.description ?? '') ? 'behold' : 'reveal'} for ${characteristics.name}`);
  }
  // And an optional blight (D1885), on the kicked cast only: see `kicker.blight`.
  const blighting = action.kicked === true ? script?.kicker?.blight : undefined;
  if (blighting !== undefined) {
    const creature = blightPlan(next, action.by);
    if (creature === null) throw new EngineError('RULE_NOT_APPLICABLE', `you control no creature to blight ${blighting} for ${characteristics.name}`);
    next = addCounters(next, creature, '-1/-1', blighting);
  }
  // And a kicker paid in graveyard cards (D1159): "you may collect evidence 6", on the kicked cast only.
  if (kickerExtra !== undefined && 'exileFromGraveyard' in kickerExtra) {
    const plan = graveyardCostPlan(next, action.by, kickerExtra.exileFromGraveyard, inst.id);
    if (plan === null) {
      throw new EngineError('RULE_NOT_APPLICABLE', `the cards in your graveyard total too little to collect evidence for ${characteristics.name}`);
    }
    for (const id of plan) {
      const card = next.instances[id];
      if (card !== undefined) next = relocate(next, card, 'exile', card.owner, 'bottom');
    }
  }
  // All at once (D1454), so a trigger on each death sees the others gone too.
  if (sacrificedMany.length > 0) {
    sacrificedName = sacrificedMany.map((id) => characteristicsOf(next, requireInstance(next, id)).name).join(', ');
    next = sacrifice(next, [...sacrificedMany]);
  }
  if (sacrificed !== null) {
    const victim = requireInstance(next, sacrificed);
    sacrificedName = characteristicsOf(next, victim).name;
    // Read before it goes: a card in a graveyard cannot say how big it was. See `SacrificedStats`.
    sacrificedStats = statsAsItLeaves(next, victim);
    // It dies now, as the cost is paid — not when the spell resolves. `relocate` records the
    // death and `settle` raises it, which also puts a death trigger on the stack *above* the
    // spell that paid for it, so the trigger resolves first (CR 603.3b). Through `sacrifice`, which
    // is the same move and also says that it was one (D570).
    // Or exiled (D1838): "exile a creature you control", chosen as a sacrifice is.
    next = sacrificeAsked !== undefined && 'exiles' in sacrificeAsked && sacrificeAsked.exiles === true
      ? relocate(next, victim, 'exile', victim.owner, 'bottom')
      : sacrifice(next, [victim.id]);
  }
  if (fromCommand) {
    next = withCommanderTaxPaid(next, inst.id);
  }
  /*
    A foretold card turns face up as it is cast, which is the moment the hidden half of the mechanic
    ends: until now the opponent knew only that there was a card there.

    Needed explicitly because `relocate` carries `faceDown` onto the stack for morph's sake — the
    two mechanics want opposite things from the same field, and this is the one line that says so.
  */
  // And a card exiled face down and cast from there (D1808): hideaway's, Praetor's Grasp's (D1799).
  if (foretold || (inst.zone === 'exile' && inst.faceDown === true)) next = withInstance(next, inst.id, { faceDown: false });
  /*
    And a card coming back off an adventure stops being on one, because it is being cast.

    Cleared here rather than on resolution for the reason the flag exists: it is what makes this
    card castable out of exile, and a copy that kept it would be castable again from the graveyard
    it eventually reaches.
  */
  if (backFromAdventure) next = withInstance(next, inst.id, { onAdventure: undefined });
  /*
    And an offered cast consumes the offer that allowed it, taking the rest of the pile with it.

    Both halves here rather than one here and one in the resolution, because the offer is answered
    the moment the cast happens: the cards bound for the bottom of the library are not waiting on
    anything else, and leaving the field set would hold the table open for a cast that has already
    been made. The spell on the stack can still be countered — the pile is on the bottom either
    way, which is what the keyword says (CR 702.85a).
  */
  if (offered && next.pendingOfferedCast !== null) {
    const offer = next.pendingOfferedCast;
    next = bottomPile({ ...next, pendingOfferedCast: null }, offer.bottom ?? []);
  }
  // The card physically moves to the stack, and an object describes how it was cast.
  next = relocate(next, requireInstance(next, inst.id), 'stack', action.by, 'bottom');
  /*
    And on the stack it is one half of itself (CR 708.4).

    After `relocate` rather than before, because `relocate` is the thing that clears this field on
    every zone change and setting it first would have it cleared on the way in.
  */
  if (faceKey !== undefined) next = withInstance(next, inst.id, { castAs: faceKey });
  /*
    And on the stack it is an **Aura spell** rather than a creature spell (CR 702.103b).

    After `relocate` for the same reason `castAs` is: `relocate` is what clears this field on every
    zone change, and setting it first would have it cleared on the way in.
  */
  if (bestowed) next = withInstance(next, inst.id, { bestowed: true });
  // A prototype (D934): its size and its cost's colours, read by `characteristicsOf` from here on.
  if (prototyped && script?.prototype !== undefined) {
    next = withInstance(next, inst.id, { prototype: {
      power: script.prototype.power, toughness: script.prototype.toughness,
      colors: costColors(parseManaCost(script.prototype.cost)),
    } });
  }
  // The modes are named in the stack description, because both players can see what was chosen
  // and the one deciding whether to respond needs to know which half of the Charm is coming.
  const modeText = modes === undefined
    ? ''
    : ` — ${modesOf(script, modes).map((m) => m.description).join('; and ')}`;
  // X is in the description for the same reason the modes are: the player deciding whether to
  // respond has to know how big the Fireball is, and the stack is where both players read it.
  // `payingCost`, not the printed cost: a foretold Starnheim Unleashed pays {X}{X}{W} and the stack
  // has to say how big it is, which the printed {2}{W}{W} would have hidden (D481).
  const xText = payingCost.x || lifeX || graveX !== undefined || sacrificeX || discardX ? ` (X=${action.x ?? 0})` : '';
  // And the kicker, for the same reason again: whether it was paid changes what the spell does,
  // and the player deciding whether to respond reads the stack to find out.
  const kickedText = kicked ? ' (kicked)' : '';
  // And buyback's, which the player deciding whether to answer it needs most of all: countering a
  // bought-back spell is the only way to stop it coming back, and the window is now.
  const boughtBackText = boughtBack ? ' (buyback)' : '';
  /*
    And replicate's, which the player answering it needs as much as any of them — and needs *early*,
    because the window closes: the copies are separate objects put on the stack by the card's own
    trigger (CR 707.10), so countering the original does not touch them. A player who wants to
    answer a replicated spell has to answer the trigger, or the copies, or nothing.
  */
  const replicatedText = replicated > 0 ? ` (${script?.squad !== undefined ? 'squad' : 'replicate'} x${replicated})` : '';
  // And flashback, for the third time for the same reason: a player deciding whether to counter a
  // spell cast out of a graveyard should be able to see that it is never coming back.
  const flashbackText = flashback ? ' (flashback)' : '';
  /*
    And escape, for the fifth time and the same reason, with the part that is not the mana.

    "Escaped, 3 cards" rather than "escaped": the player deciding whether to answer this is also
    deciding whether it is coming back again, and the answer to that is how much graveyard is
    left. Delve is in the same string for the same reason — a Gurmag Angler cast for {B} looks
    like a misprint until the stack says where the other six mana went.
  */
  // Mayhem (D1480) is escape's machinery under its own name, and exiles nothing.
  const escapedText = !escape ? '' : escaping?.mayhem === true ? ' (mayhem)' : escaping?.disturb === true ? ' (disturbed)' : ` (escaped, ${escaping?.exile ?? 0} cards)`;
  const delveText = delved.length > 0 ? ` (delved ${delved.length})` : '';
  // And foretell, for the fourth time and the same reason: a spell coming out of exile for a
  // cheaper cost is a spell the player deciding whether to answer it should be able to read as one.
  const foretoldText = foretold ? ' (foretold)' : '';
  /*
    And evoke, for the seventh time and the sharpest version of the reason: a player deciding
    whether to counter this creature spell is deciding whether to spend a card on a creature that
    is about to sacrifice itself anyway. Without the word on the stack they would be answering a
    Mulldrifter and getting a Divination.
  */
  const evokedText = evoked ? ' (evoked)' : '';
  // And dash, which the player answering it reads for the opposite reason: a creature that is
  // hasty and leaving at the end of the turn is worth a blocker and not a removal spell.
  const dashedText = dashed ? ' (dashed)' : '';
  // And bestow, which is the one of the three the player answering it most needs: this is an Aura
  // spell, so a counterspell for creatures does not touch it and a board wipe will not either.
  const bestowedText = bestowed ? ' (bestowed)' : '';
  // And spectacle, which tells the player answering it something about the turn as well as about
  // the spell: three damage for one mana is a card they may not be able to race.
  const spectacledText = spectacled ? ' (spectacle)' : '';
  // And overload, which the player answering it needs most of the five: the spell on the stack has
  // no targets, so there is nothing to save and nothing to redirect, and countering it is the only
  // answer left.
  const overloadedText = overloaded ? ' (overloaded)' : '';
  /*
    And an offered cast, for the sixth time and the same reason: a player deciding whether to answer
    this should be able to read what it cost. "(free)" when nothing was paid and "(madness {R})"
    — the offer's own cost — when something was, because those are different cards to play against.
  */
  const offeredCost = state.pendingOfferedCast?.cost ?? '';
  const offeredText = offered ? (offeredCost === '' ? ' (free)' : ` (offered, ${offeredCost})`) : '';
  const object: StackObject = {
    id: inst.id, kind: 'spell', source: inst.id, controller: action.by,
    // The **face**, not the card: the stack object is what resolution reads the script off, and
    // the script that resolves is the half's.
    cardKey: faceKey ?? inst.defKey, targets: [...chosen], targetSeqs: targetSeqsFor(state, chosen),
    // How many spells came before this one this turn, which is storm's whole number and has to be
    // read now rather than when the trigger resolves. See `StackObject.castNumber`.
    castNumber: state.spellsCastThisTurn,
    // And how many instants and sorceries its caster cast before it (D1722): Thousand-Year Storm's number.
    castNumberInstantOrSorcery: state.spellsCastThisTurnByKind?.[`${action.by}:instant-or-sorcery`] ?? 0,
    // And where it was cast from (D607): `inst` is the card before it moved to the stack.
    castFrom: inst.zone,
    // And how many colours of mana were spent on it (D917), for sunburst and converge.
    ...(paid.coloursSpent > 0 ? { coloursSpent: paid.coloursSpent, colorsSpent: [...paid.colorsSpent] } : {}),
    // And how much mana (D1171), for "the amount of mana spent to cast that spell".
    ...(paid.manaSpent > 0 ? { manaSpent: paid.manaSpent } : {}),
    // And the instant and sorcery cards delve exiled for it (D1780), read off their printed type lines.
    ...((() => {
      const n = delved.filter((id) => /\b(?:instant|sorcery)\b/i.test((state.cardDefs[state.instances[id]?.defKey ?? '']?.typeLine ?? '').split(/[—–]/)[0]!)).length;
      return n > 0 ? { delvedInstantsAndSorceries: n } : {};
    })()),
    // And how much of each type (D1319), for adamant.
    ...(Object.keys(paid.spentByType).length > 0 ? { spentByType: { ...paid.spentByType } } : {}),
    // And whether casualty was paid (D923), for its copy.
    ...(action.casualty === true ? { casualtyPaid: true as const } : {}),
    // And conspire (D926).
    ...(action.conspire === true ? { conspired: true as const } : {}),
    // And awaken's land (D932).
    ...(awakenOn === undefined ? {} : { awakenOn }),
    // And whether a sorcery could have been cast just now (D727), for Necromancy's cleanup sacrifice.
    ...(atSorcerySpeed(state, action.by) ? {} : { castOutsideSorceryTiming: true as const }),
    // A sneak cast's attack to join (D1482), when it resolves into a permanent.
    ...(sneakAttack === undefined ? {} : { enteringAttack: sneakAttack }),
    // The cards spliced onto it (D1483), by definition key.
    ...(splicing.length === 0 ? {} : { spliced: splicing.map((id) => state.instances[id]!.defKey) }),
    ...(action.x === undefined ? {} : { x: action.x }),
    /*
      "This spell can't be countered", settled now rather than when something tries to counter it.
      `counterSpell` is in `effects.ts` and cannot reach `scriptForCard` without an import cycle,
      and this is the right moment anyway: it is a fact about this casting, and the caster has the
      script in hand. The face-down cast below deliberately does not copy it — a face-down spell has
      no text at all (CR 707.2).
    */
    ...(scriptForCard(state.cardDefs[faceKey ?? inst.defKey])?.cantBeCountered === true || uncounterablePaid
      ? { cantBeCountered: true as const } : {}),
    ...(action.division === undefined ? {} : { division: [...action.division] }),
    ...(modes === undefined ? {} : { modes: [...modes] }),
    ...(kicked ? { kicked: true } : {}),
    ...(kicked && script?.kicker?.second !== undefined ? { kickedWith } : {}),
    ...(kickCount === undefined ? {} : { kickCount }),
    ...(sacrificedStats === null ? {} : { sacrificedStats }),
    // The other flag the card's destination depends on, and flashback's opposite number: this one
    // sends the card to its owner's hand as it leaves the stack, but only if it got that far.
    ...(boughtBack ? { boughtBack: true as const } : {}),
    // The flag the card's destination depends on: a spell cast from the graveyard is exiled as it
    // leaves the stack, and by then nothing else remembers where it came from.
    ...(flashback ? { flashback: true as const } : {}),
    // Aftermath's "Then exile it" (D1296), Kess's mark.
    ...(aftermath ? { yardExile: true as const } : {}),
    // And a cast offered with "if that spell would be put into a graveyard, exile it instead" (D1719).
    ...(offered && state.pendingOfferedCast?.yardExile === true ? { yardExile: true as const } : {}),
    // A graveyard permission's riders (D1289): Kess's exile, Edgar's tapped arrival.
    ...(yardBy !== undefined && scriptForCard(state.cardDefs[state.instances[yardBy]?.defKey ?? ''])?.castsFromGraveyard?.exileAfter === true ? { yardExile: true as const } : {}),
    ...(yardBy !== undefined && scriptForCard(state.cardDefs[state.instances[yardBy]?.defKey ?? ''])?.castsFromGraveyard?.entersTapped === true ? { yardTapped: true as const } : {}),
    ...(yardBy !== undefined && scriptForCard(state.cardDefs[state.instances[yardBy]?.defKey ?? ''])?.castsFromGraveyard?.entersWithFinality === true ? { yardFinality: true as const } : {}),
    ...(escape ? { escaped: true as const } : {}),
    // And the flag the permanent's own life depends on: a creature that arrives from an evoked
    // casting is marked as it lands, and nothing else remembers by then how it was paid for.
    ...(evoked ? { evoked: true as const } : {}),
    // And impending's (D1097), read as it arrives for its time counters.
    ...(impended ? { impended: true as const } : {}),
    // And dash's, read at the same moment for the other consequence: haste, and a return to hand
    // scheduled as the permanent arrives.
    ...(dashed ? { dashed: true as const } : {}),
    // And bestow's, which the resolution reads to attach the permanent rather than simply putting
    // a creature onto the battlefield.
    ...(bestowed ? { bestowed: true as const } : {}),
    // And mutate's (D1987), which the resolution reads to merge rather than enter.
    ...(mutated ? { mutating: true as const } : {}),
    ...(spectacled ? { spectacled: true as const } : {}),
    // And overload's, which the resolution reads to run the card's other effect.
    ...(overloaded ? { overloaded: true as const } : {}),
    // And rebound's, which the resolution reads to exile the card instead of putting it in a
    // graveyard, and to schedule the free cast for its controller's next upkeep.
    ...(rebounding ? { rebounding: true as const } : {}),
    // And replicate's count, which the card's own trigger reads to know how many copies to make.
    ...(replicated > 0 ? { replicated } : {}),
    /*
      And the other flag the destination depends on, for the same reason: an adventure that
      resolves is exiled "on an adventure" rather than put into a graveyard, and once it has left
      the stack nothing else knows which half was cast.

      Only when a face was actually cast. An adventurer cast as its creature half is an ordinary
      creature spell and goes to the battlefield like one.
    */
    ...(faces?.kind === 'adventure' && faceKey !== undefined ? { adventure: true as const } : {}),
    // And an omen's (D979): its card is shuffled into the library as it resolves, not exiled.
    ...(faces?.kind === 'omen' && faceKey !== undefined ? { omen: true as const } : {}),
    description: `${characteristics.name}${xText}${kickedText}${boughtBackText}${replicatedText}${flashbackText}${escapedText}`
      + `${delveText}${foretoldText}${evokedText}${dashedText}${bestowedText}${spectacledText}`
      + `${overloadedText}${offeredText}${modeText}`,
  };
  next = {
    ...next,
    stackObjects: { ...next.stackObjects, [object.id]: object },
    stackOrder: [...next.stackOrder, object.id],
    // And the turn's tallies, which are the thing storm counts and the thing "your second spell
    // each turn" counts. Incremented as the spell goes on the stack — a spell is cast once it is
    // there with its costs paid (CR 601.2i) — and *after* the object has taken its snapshot, so a
    // storm spell never counts itself. See `countCast`.
    ...countCast(next, action.by, !bestowed && characteristics.isCreature ? 'creature' : 'noncreature',
      hasType(characteristics.typeLine, 'instant') || hasType(characteristics.typeLine, 'sorcery'),
      !hasType(characteristics.typeLine, 'artifact'), object.castFrom === 'hand', dashed && script?.dash?.warp === true,
      [...characteristics.typeLine.types.map((t) => `type:${t.toLowerCase()}`),
        ...(/\{X\}/i.test(next.cardDefs[inst.defKey]?.manaCost ?? '') ? ['with-x'] : [])]),
    // And by name for the game (D1349): Approach of the Second Sun.
    spellNamesCastThisGame: {
      ...(next.spellNamesCastThisGame ?? {}),
      [`${action.by}:${characteristics.name}`]: (next.spellNamesCastThisGame?.[`${action.by}:${characteristics.name}`] ?? 0) + 1,
    },
  };
  // Prowess and friends trigger on the cast, which is why this is here and not in `resolveTop`.
  // A bestowed creature spell is an **Aura** spell (CR 702.103b), so a prowess creature sees a
  // noncreature spell and a "whenever you cast a creature spell" trigger sees nothing at all.
  const spellKind = !bestowed && characteristics.isCreature ? 'creature' : 'noncreature';
  next = raise(next, {
    kind: 'spell-cast',
    spell: spellKind,
    // How much mana it cost to cast (D1019), for Increment.
    manaSpent: paid.manaSpent,
    // Which of this caster's spells it is, this turn, for "whenever you cast your second spell each
    // turn" — on the event rather than read at resolution, because by then the tally has moved on
    // (D436's rule, third time). See `GameState.spellsCastThisTurnBy`.
    nth: next.spellsCastThisTurnBy[String(action.by)] ?? 1,
    // And among its own kind (D678): "their first noncreature spell each turn".
    kindNth: next.spellsCastThisTurnByKind?.[`${action.by}:${spellKind}`] ?? 1,
    // And among its caster's instants and sorceries (D1114), for an instant or sorcery spell.
    ...(hasType(characteristics.typeLine, 'instant') || hasType(characteristics.typeLine, 'sorcery')
      ? { instantOrSorceryNth: next.spellsCastThisTurnByKind?.[`${action.by}:instant-or-sorcery`] ?? 1 } : {}),
    // And among its caster's spells of each of its card types, and of {X} spells (D1913).
    typeNths: Object.fromEntries(characteristics.typeLine.types.map((t) => [t.toLowerCase(),
      next.spellsCastThisTurnByKind?.[`${action.by}:type:${t.toLowerCase()}`] ?? 1])),
    ...(/\{X\}/i.test(next.cardDefs[inst.defKey]?.manaCost ?? '')
      ? { withXNth: next.spellsCastThisTurnByKind?.[`${action.by}:with-x`] ?? 1 } : {}),
    // D616: whose turn, where from, and kicked — for "during an opponent's turn", "from your
    // graveyard" and "a kicked spell".
    activeSeat: state.activeSeat,
    castFrom: inst.zone,
    // A promised gift rides the kicker's flag, and is no kicker to "a kicked spell" (D1096).
    // And a bargain (D1471), which is no kicker either.
    // Nor a behold (D1827).
    kicked: object.kicked === true && script?.kicker?.gift !== true && script?.kicker?.bargain !== true
      && script?.kicker?.behold === undefined && script?.kicker?.blight === undefined,
    types: characteristics.typeLine.types.map((t) => t.toLowerCase()),
    /*
      The spell's colours and its mana value **as cast** (D474), for the two cast filters that are
      facts about the spell rather than about its type line. Both travel on the event for the reason
      `nth` does: by the time a trigger resolves the object may be gone from the stack, and an {X}
      spell's mana value on the stack counts the X it was cast for (CR 202.3b) — `object.x` is that
      X, and `def.cmc` is the printed cost with X as zero.

      The subtypes travel beside `types` for the Kamigawa line, "a Spirit or Arcane spell", and are
      left **as printed**: the question lowercases both sides when it compares, which keeps a
      capitalised subtype from being a different filter from the same word in lower case.
    */
    colors: characteristics.colors,
    manaValue: (next.cardDefs[inst.defKey]?.cmc ?? 0) + (object.x ?? 0),
    // And its power and toughness (D1770), for a spell that has them.
    ...(next.cardDefs[inst.castAs ?? inst.defKey]?.power === undefined ? {}
      : { power: characteristics.power, toughness: characteristics.toughness }),
    subtypes: characteristics.typeLine.subtypes,
    // For "a historic spell" (D606): legendary is a supertype.
    supertypes: characteristics.typeLine.supertypes,
    // And an X in its printed cost (D1120), for "a spell with {X} in its mana cost".
    hasX: /\{X\}/i.test(next.cardDefs[inst.defKey]?.manaCost ?? ''),
    // And whether the card has an Adventure (D1892), cast as the creature or as the Adventure.
    hasAdventure: next.cardDefs[inst.defKey]?.faces?.kind === 'adventure',
    /*
      And what it was pointed at, for heroic (D476). Card targets only, because that is the whole
      of what the printed sentence asks — "a spell that targets **this creature**" — and a seat in
      the same list would make "targets you" look like the same question.

      On the event rather than looked up at resolution, like everything above it: a heroic trigger
      resolves after its spell may have been countered or resolved off the stack.
    */
    targetIds: object.targets.flatMap((t) => (t.kind === 'card' ? [t.id] : [])),
    // And the players it was pointed at (D988), for "… that targets an opponent or a creature …".
    targetSeats: object.targets.flatMap((t) => (t.kind === 'player' ? [t.seat] : [])),
    // Which spell, as well as what kind of spell: a Chalice of the Void has to read its mana value
    // and then counter that object. See the `spell-cast` event's `object`.
    object: object.id,
    // Which card, so the spell can watch its own cast from the stack: cascade, and the family of
    // keywords printed as "when you cast this spell". See the `self` field on the trigger.
  }, action.by, inst.id);
  /*
    Expend (D1002): the mana this spell's cost spent, added to the seat's total for the turn, and one
    event for each threshold the total crossed.
  */
  if (paid.manaSpent > 0) {
    const key = String(action.by);
    const was = next.manaSpentOnSpellsThisTurn?.[key] ?? 0;
    next = { ...next, manaSpentOnSpellsThisTurn: { ...next.manaSpentOnSpellsThisTurn, [key]: was + paid.manaSpent } };
    for (let n = was + 1; n <= was + paid.manaSpent; n++) next = raise(next, { kind: 'expend', n }, action.by);
  }
  /*
    "When that mana is spent to cast a creature spell that shares a creature type with your
    commander" (D729, Path of Ancestry): a source this payment tapped whose script has the rider,
    and a creature spell sharing a creature type with one of the caster's commanders, puts the
    rider's trigger on the stack above the spell. See `TriggerDef.whenManaSpent`.
  */
  if (spellKind === 'creature') {
    const commanderTypes = new Set(Object.values(next.instances)
      .filter((c) => c.isCommander === true && c.owner === action.by)
      .flatMap((c) => parseTypeLine(next.cardDefs[c.defKey]?.typeLine).subtypes.map((t) => t.toLowerCase())));
    const shares = [...commanderTypes].some((t) => hasSubtype(characteristics.typeLine, t));
    if (shares) {
      for (const source of paid.tapped) {
        const sourceInst = next.instances[source];
        if (sourceInst === undefined) continue;
        const triggers = scriptForCard(next.cardDefs[sourceInst.defKey])?.triggers ?? [];
        const index = triggers.findIndex((t) => t.whenManaSpent === 'creature-sharing-commander-type');
        if (index >= 0) next = pushAbility(next, source, action.by, index, [], 'triggered', triggers[index]!.description);
        // And the same rider handed to the source by another card (`grantedTriggers`, D251), pushed
        // with its grantor as automation pushes any granted trigger.
        for (const ref of grantedTriggersOn(next, sourceInst)) {
          const grantorDef = ref.defKey === undefined ? undefined : next.cardDefs[ref.defKey];
          const granted = (grantorDef === undefined ? undefined : scriptForCard(grantorDef))?.grantedTriggers?.[ref.index];
          if (granted?.whenManaSpent !== 'creature-sharing-commander-type') continue;
          next = pushAbility(next, source, action.by, ref.index, [], 'triggered', granted.description, {}, ref);
        }
      }
    }
  }
  // And ward, off the same cast, for everything the spell took aim at. After the cast triggers
  // rather than before: both happen as the spell is cast and go on the stack together, and this is
  // the order a player watched them in — the spell, then what it is pointed at answering.
  next = raiseTargeted(next, object.id);
  next = resetPriority(settle(next, state), action.by);
  return {
    state: next,
    // The lands tapped for it are named, because they turn sideways on screen and a player who
    // did not tap them should be able to see why.
    message: paid.tapped.length === 0
      ? `${seatName(state, action.by)} casts ${characteristics.name}${kickedText}${boughtBackText}${replicatedText}${tax > 0 ? ` (+{${tax}} tax)` : ''}`
      : `${seatName(state, action.by)} taps ${paid.tapped.length} for ${characteristics.name}${kickedText}${boughtBackText} and casts it`,
    data: {
      card: inst.id, name: characteristics.name, tapped: [...paid.tapped],
      ...(kicked ? { kicked: true } : {}),
    ...(kicked && script?.kicker?.second !== undefined ? { kickedWith } : {}),
    ...(kickCount === undefined ? {} : { kickCount }),
      ...(boughtBack ? { buyback: true } : {}),
      ...(sacrificed === null ? {} : { sacrificed, sacrificedName }),
    },
  };
}

/**
 * Casting a card face down as a 2/2 creature spell for {3} (CR 702.37a).
 *
 * Its own function, called out of `castSpell` before anything else happens, because a face-down
 * spell has **no text**: no modes to choose, no {X} to announce, no kicker, no additional cost, no
 * convoke and nothing to target. Each of those is refused rather than quietly dropped — an action
 * carrying one has misread the card, and a stack object carrying a mode or an X that the spell has
 * no text to read would be a lie the resolution could act on.
 *
 * It is a creature spell and nothing has given it flash, so it is a sorcery-speed play. Which is
 * also the rules answer rather than a simplification: morph grants no timing of its own.
 */
function castFaceDown(
  state: GameState, action: AutoCastAction, inst: CardInstance, script: CardScript | undefined,
): Outcome {
  const def = state.cardDefs[inst.defKey];
  if (script?.morph === undefined) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${def?.name ?? 'that card'} has no morph`);
  }
  // From hand only. Morph is "you may cast this card as a 2/2 face-down creature spell", and the
  // card it says that about is the one in your hand.
  if (inst.zone !== 'hand' || inst.zoneSeat !== action.by) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'that card is not in your hand');
  }
  if (action.flashback === true || action.escape === true || action.kicked === true || action.x !== undefined
    || action.replicate !== undefined
    || (action.modes !== undefined && action.modes.length > 0) || action.sacrifice !== undefined
    || (action.targets !== undefined && action.targets.length > 0)) {
    throw new EngineError('RULE_NOT_APPLICABLE',
      'a face-down spell has no text: no modes, no X, no kicker, no replicate and nothing to target');
  }
  if (!atSorcerySpeed(state, action.by)) {
    throw new EngineError('RULE_NOT_APPLICABLE',
      'a face-down creature spell can only be cast in your main phase with an empty stack');
  }

  const paid = payFrom(state, action.by, MORPH_COST, 0, 0);
  // Face down *before* it moves, so `relocate` carries the bit to the stack rather than the card
  // arriving there face up for an instant that the view could have been taken in.
  let next = withInstance(paid.state, inst.id, { faceDown: true });
  next = relocate(next, requireInstance(next, inst.id), 'stack', action.by, 'bottom');
  /*
    The description is what the opponent reads, and it has to be the 2/2 rather than the card.

    `characteristicsOf` already answers this — a face-down object is a 2/2 with no name — so the
    description is taken from it rather than written out here, which is what keeps the two from
    drifting: if the face-down profile ever changes, the stack says the new thing.
  */
  const anonymous = characteristicsOf(next, requireInstance(next, inst.id));
  const object: StackObject = {
    id: inst.id, kind: 'spell', source: inst.id, controller: action.by,
    cardKey: inst.defKey, targets: [], targetSeqs: {},
    // A face-down spell counts towards the turn's tally like any other, and carries its own
    // snapshot of it — a morph is a cast (CR 702.37a), whatever the card underneath says.
    castNumber: next.spellsCastThisTurn,
    castFrom: inst.zone,
    description: `${anonymous.name} (2/2)`,
  };
  next = {
    ...next,
    stackObjects: { ...next.stackObjects, [object.id]: object },
    stackOrder: [...next.stackOrder, object.id],
    ...countCast(next, action.by, 'creature', false, true, object.castFrom === 'hand'),
  };
  // A creature spell was cast, which is all a prowess or a "whenever an opponent casts a creature
  // spell" may know about it — the types come from the face-down profile, not from the card.
  next = raise(next, {
    kind: 'spell-cast',
    spell: 'creature',
    // D616: a face-down spell is cast like any other, on somebody's turn and from a zone.
    activeSeat: state.activeSeat,
    castFrom: inst.zone,
    types: anonymous.typeLine.types.map((t) => t.toLowerCase()),
    /*
      A face-down spell is a **colourless 2/2 creature with mana value 0 and no subtypes**
      (CR 708.2), which is what the morph profile says and why these three are literals rather than
      reads off the card: its colour, its cost and its tribe are exactly what nobody at the table
      may know yet. So a Kamigawa Spirit cast face down does not fire "whenever you cast a Spirit
      spell", which is the rule and not a simplification.
    */
    colors: [],
    manaValue: 0,
    subtypes: [],
    // A face-down spell has nothing to target with (`castFaceDown` refuses an action carrying one).
    targetIds: [],
    object: object.id,
    // A morph is a cast, so it is one of this caster's spells this turn like any other.
    nth: next.spellsCastThisTurnBy[String(action.by)] ?? 1,
    kindNth: next.spellsCastThisTurnByKind?.[`${action.by}:creature`] ?? 1,
  }, action.by);
  next = resetPriority(settle(next, state), action.by);
  return {
    state: next,
    message: `${seatName(state, action.by)} casts a face-down creature`,
    data: { card: inst.id, name: anonymous.name, tapped: [...paid.tapped], faceDown: true },
  };
}

/**
 * Foretelling: {2} to put a card from your hand into exile face down (CR 702.143a).
 *
 * A **special action**, like turning a morph face up, and the engine's second: no stack, nothing to
 * respond to, and taken during your own turn. The two are opposites — this one hides a card and
 * that one reveals one — and they are the only two moves at this table that an opponent cannot
 * answer at all.
 *
 * `foretoldTurn` is recorded here because it is the one thing the rules need remembered: a foretold
 * card cannot be cast on the turn it was foretold (CR 702.143b), which is what stops foretell being
 * a straight discount on a spell you were casting anyway.
 */
function foretell(state: GameState, action: AutoForetellAction): Outcome {
  requireAutomated(state);
  requirePriority(state, action.by);
  const inst = requireInstance(state, action.card);
  if (inst.zone !== 'hand' || inst.zoneSeat !== action.by) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'that card is not in your hand');
  }
  const def = state.cardDefs[inst.defKey];
  const script = scriptForCard(def);
  if (script?.foretell === undefined) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${def?.name ?? 'that card'} has no foretell`);
  }
  // "During your turn" (CR 702.143a), which in this engine is the same window a sorcery gets.
  if (!atSorcerySpeed(state, action.by)) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'foretell is taken during your own main phase, with nothing on the stack');
  }

  const paid = payFrom(state, action.by, FORETELL_COST, 0, 0);
  // Face down *before* the move, so `relocate` carries the bit into exile rather than the card
  // arriving there face up for an instant that a view could have been taken in.
  let next = withInstance(paid.state, inst.id, { faceDown: true, foretoldTurn: state.turn });
  next = relocate(next, requireInstance(next, inst.id), 'exile', action.by, 'bottom');
  next = resetPriority(settle(next, state), action.by);
  return {
    state: next,
    // Not named, which is the point of the mechanic: the log says a card was foretold and the
    // opponent can count it in exile without knowing what it is.
    message: `${seatName(state, action.by)} foretells a card`,
    data: { card: inst.id, tapped: [...paid.tapped], foretold: true },
  };
}

/**
 * Unlocking a Room's door (D1298, CR 709.5e): a special action, as a sorcery, paying the locked
 * door's mana cost. No stack and no window, like turning a morph face up; what the door's own
 * "When you unlock this door" triggers goes on the stack as any trigger does.
 */
function unlockDoor(state: GameState, action: AutoUnlockAction): Outcome {
  requireAutomated(state);
  requirePriority(state, action.by);
  const inst = requireInstance(state, action.card);
  if (inst.zone !== 'battlefield' || inst.zoneSeat !== action.by) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'that is not a permanent you control');
  }
  const def = state.cardDefs[inst.defKey];
  const door = def?.faces?.kind === 'split' ? def.faces.cards[action.door] : undefined;
  if (door === undefined || !/\bRoom\b/.test(door.typeLine)) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${def?.name ?? 'that permanent'} has no door by that number`);
  }
  if (inst.doors?.[action.door] === true) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${door.name} is already unlocked`);
  }
  if (!atSorcerySpeed(state, action.by)) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'unlock a door only as a sorcery: your own main phase, with nothing on the stack');
  }
  const paid = payFrom(state, action.by, door.manaCost, 0, 0);
  const doors = def!.faces!.cards.map((_face, i) => i === action.door || inst.doors?.[i] === true);
  let next = withInstance(paid.state, inst.id, { doors });
  next = raise(next, { kind: 'door-unlocked', door: action.door }, action.by, inst.id);
  // Its last locked door (D1299): the Room is fully unlocked, which Eerie watches.
  if (doors.every((open) => open)) next = raise(next, { kind: 'room-fully-unlocked' }, action.by, inst.id);
  next = resetPriority(settle(next, state), action.by);
  return {
    state: next,
    message: `${seatName(state, action.by)} unlocks ${door.name}`,
    data: { card: inst.id, door: action.door, tapped: [...paid.tapped] },
  };
}

/**
 * Plotting a card from your hand (D922, CR 702.170a): a special action, as a sorcery, paying the
 * card's plot cost. The card goes to exile **face up** with a permission to cast it on a later turn,
 * at sorcery speed, without paying its mana cost: D583's `playFromExile` with `through: 'plotted'`,
 * which no cleanup expires and `relocate` clears if the card leaves exile.
 */
function plot(state: GameState, action: AutoPlotAction): Outcome {
  requireAutomated(state);
  requirePriority(state, action.by);
  const inst = requireInstance(state, action.card);
  if (inst.zone !== 'hand' || inst.zoneSeat !== action.by) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'that card is not in your hand');
  }
  const def = state.cardDefs[inst.defKey];
  const script = scriptForCard(def);
  if (script?.plot === undefined) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${def?.name ?? 'that card'} has no plot`);
  }
  if (!atSorcerySpeed(state, action.by)) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'plot only as a sorcery: your own main phase, with nothing on the stack');
  }
  const paid = payFrom(state, action.by, script.plot.cost, 0, 0);
  let next = relocate(paid.state, requireInstance(paid.state, inst.id), 'exile', action.by, 'bottom');
  next = withInstance(next, inst.id, { playFromExile: { by: action.by, grantedTurn: state.turn, through: 'plotted' } });
  next = resetPriority(settle(next, state), action.by);
  return {
    state: next,
    message: `${seatName(state, action.by)} plots ${def?.name ?? 'a card'}`,
    data: { card: inst.id, tapped: [...paid.tapped], plotted: true },
  };
}

/**
 * Suspending a card from your hand (CR 702.62a).
 *
 * Foretell's shape with two differences, and both are the mechanic. The card is exiled **face up**
 * with time counters on it, so the table can see what is coming and count the turns to it — a
 * suspended Rift Bolt is information both players play around, where a foretold card is a secret.
 * And what casts it later is the **engine**: the upkeep removes a counter, and the last one off
 * raises the cast. See `CardScript.suspend` and `tickSuspended`.
 *
 * A special action like the other two: no stack, no window, nobody to respond. The cost is the
 * card's own rather than a fixed {2}, because suspend's cost is printed per card and is the whole
 * of why the mechanic is a bargain — three damage for {R} and two turns.
 */
function suspend(state: GameState, action: AutoSuspendAction): Outcome {
  requireAutomated(state);
  requirePriority(state, action.by);
  const inst = requireInstance(state, action.card);
  if (inst.zone !== 'hand' || inst.zoneSeat !== action.by) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'that card is not in your hand');
  }
  const def = state.cardDefs[inst.defKey];
  const script = scriptForCard(def);
  if (script?.suspend === undefined) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${def?.name ?? 'that card'} has no suspend`);
  }
  // "Any time you could cast a sorcery" (CR 702.62a), which is this engine's own main-phase window.
  if (!atSorcerySpeed(state, action.by)) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'suspend is taken during your own main phase, with nothing on the stack');
  }

  const paid = payFrom(state, action.by, script.suspend.cost, 0, 0);
  let next = relocate(paid.state, requireInstance(paid.state, inst.id), 'exile', action.by, 'bottom');
  next = addCounters(next, inst.id, TIME, Math.max(1, script.suspend.counters));
  next = resetPriority(settle(next, state), action.by);
  return {
    state: next,
    message: `${seatName(state, action.by)} suspends ${def?.name ?? 'a card'}`
      + ` with ${Math.max(1, script.suspend.counters)} time counters`,
    data: { card: inst.id, tapped: [...paid.tapped] },
  };
}

/**
 * Turning your own face-down permanent face up for its morph cost (CR 702.37b).
 *
 * A special action: it uses no stack and nobody gets priority in between, so there is no window to
 * answer it. That is the whole reason a player holds a morph rather than casting the creature —
 * two mana held up and a 2/2 that becomes something else in the middle of combat.
 *
 * It is **not** a new object (CR 702.37d). Nothing is relocated and nothing is reset: the creature
 * keeps its damage, its counters, whether it is tapped, what is attached to it and when it arrived,
 * so a morph that has been down since last turn can attack the moment it is turned up. One field
 * changes, and the abilities follow from the field because every one of them is computed from it
 * rather than installed — which is what the face-down work before this was for.
 */
function turnUp(state: GameState, action: AutoTurnUpAction): Outcome {
  requireAutomated(state);
  requirePriority(state, action.by);
  const inst = requireInstance(state, action.card);
  if (inst.zone !== 'battlefield' || inst.zoneSeat !== action.by) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'that is not a permanent you control');
  }
  if (!inst.faceDown) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'that permanent is already face up');
  }
  const def = state.cardDefs[inst.defKey];
  // `scriptFor` by name rather than `scriptOf` by id, which would be undefined: the whole point of
  // `scriptOf` is that a face-down permanent has no abilities, and this is the one place that has
  // to read the card underneath anyway.
  // Its morph cost, or a manifested creature card's mana cost (D1153): see `turnUpCostOf`.
  const turnUp = turnUpCostOf(state, inst);
  if (turnUp === null) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'that permanent has no morph cost to pay');
  }
  const script = { morph: turnUp };
  const cardScript = scriptForCard(def);
  /*
    The cost, in two halves because a morph cost is not always mana (CR 702.37a lets a card print
    whatever it likes). The life half is checked before anything is spent and refused at exactly
    the life that would kill you — the same rule `activate` applies to an ability's `life` cost.
  */
  if (script.morph.cost.life !== undefined) {
    const life = state.seats[action.by]?.life ?? 0;
    if (life <= script.morph.cost.life) {
      throw new EngineError('RULE_NOT_APPLICABLE',
        `you do not have ${script.morph.cost.life} life to pay`);
    }
  }
  // A card of the colour, shown (D1328): "Morph—Reveal a blue card in your hand."
  const revealColour = script.morph.cost.revealColour;
  const shown = revealColour === undefined ? undefined : listAt(state, zoneKey(action.by, 'hand'))
    .find((id) => state.instances[id] !== undefined && characteristicsOf(state, state.instances[id]!).colors.includes(revealColour));
  if (revealColour !== undefined && shown === undefined) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'you have no card of that colour in your hand to reveal');
  }
  const paid = payFrom(state, action.by, script.morph.cost.mana, 0, 0);
  let next = withInstance(paid.state, inst.id, { faceDown: false, manifested: undefined });
  if (shown !== undefined) {
    next = { ...next, replacements: [...next.replacements, `${seatName(state, action.by)} reveals ${state.cardDefs[state.instances[shown]!.defKey]?.name ?? 'a card'} to turn ${def?.name ?? 'it'} face up`] };
  }
  if (script.morph.cost.life !== undefined) {
    next = loseLife(next, action.by, script.morph.cost.life);
  }
  /*
    Megamorph's counter, put on here rather than by a trigger (CR 702.37c).

    Part of the same action as the turn-up, which is the whole reason it is three lines in this
    function instead of a `turned-face-up` trigger on each megamorph card: a trigger goes on the
    stack, and an opponent given a window between "it is face up" and "it is bigger" could remove
    the creature in response to its own counter. Turning a permanent face up is specifically the
    thing nobody may respond to, so both halves happen before anybody gets priority back.
  */
  if (script.morph.mega === true) {
    next = addCounters(next, inst.id, '+1/+1', 1);
  }
  /*
    Its static abilities, installed here, because `settle` installs them only for a permanent that
    *arrived* — and this one arrived face down, with no abilities to install.

    Guarded the same way the arrivals loop guards it, on there being no effect with this source
    already, which is what keeps a permanent that was turned face up, face down and face up again
    from handing out its anthem twice.
  */
  if (cardScript !== undefined && !next.effects.some((effect) => effect.source === inst.id)) {
    next = applyStatics(next, inst.id, inst.zoneSeat, cardScript);
  }
  /*
    `settle` rather than a bare return, because turning a permanent face up changes the board in
    ways other cards were already watching: its own statics have to be installed, and a 2/2 that
    becomes a 5/5 or stops being a creature may settle a state-based action — a creature with
    lethal damage on it from combat dies the moment it turns up smaller, and one that turns up
    bigger survives damage it was already holding.
  */
  /*
    And its own trigger, which is the one hook morph needs and an entry trigger cannot give it
    (CR 702.37d).

    Raised before `settle` rather than after, so the ability goes on the stack and `settle` puts the
    priority back where a trigger leaves it: the turn-up itself cannot be answered, but what it
    *triggers* goes on the stack like anything else and both players get a window at it. That is
    the rule and it is also the only part of morph an opponent can interact with.
  */
  next = raise(next, { kind: 'turned-face-up' }, action.by, inst.id);
  next = settle(next, state);
  const now = characteristicsOf(next, requireInstance(next, inst.id));
  return {
    state: next,
    // Named, because this is the moment everybody else finds out what it was.
    message: `${seatName(state, action.by)} turns ${now.name} face up`,
    data: { card: inst.id, name: now.name, tapped: [...paid.tapped] },
  };
}

function playLand(
  state: GameState, action: { by: SeatIndex; card: string; half?: number; payLife?: boolean; choose?: string },
): Outcome {
  requireAutomated(state);
  requirePriority(state, action.by);
  if (!atSorcerySpeed(state, action.by)) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'lands can only be played in your main phase with an empty stack');
  }
  const inst = requireInstance(state, action.card);
  // From the hand, or out of exile under a permission to play the card (D583) — which is a land
  // drop like any other and is counted below with the rest.
  // Not one it may only cast (D1236).
  const fromExile = inst.zone === 'exile' && inst.playFromExile?.by === action.by && inst.playFromExile.castOnly !== true;
  // Or out of the graveyard while Crucible of Worlds or the like says so (D648).
  const fromGraveyard = inst.zone === 'graveyard' && inst.zoneSeat === action.by && landsFromGraveyardFor(state, action.by);
  // Or the top of the library under Courser of Kruphix (D649): the top card only.
  const fromTop = inst.zone === 'library' && inst.zoneSeat === action.by
    && listAt(state, zoneKey(action.by, 'library'))[0] === inst.id && landsFromTopFor(state, action.by);
  if (!fromExile && !fromGraveyard && !fromTop && (inst.zone !== 'hand' || inst.zoneSeat !== action.by)) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'that card is not in your hand');
  }
  /*
    The back face of a modal double-faced card, played as a land (CR 712).

    Refused rather than ignored on a card with no such face, for the reason every other half is: a
    client sending one has misread the card. And the land check below is asked of the **face**, so a
    half that is not a land is refused there — a land drop spent on a sorcery is a mistake with no
    way back.
  */
  const faceDef = action.half === undefined
    ? undefined
    : state.cardDefs[inst.defKey]?.faces?.cards[action.half];
  if (action.half !== undefined && faceDef === undefined) {
    throw new EngineError('RULE_NOT_APPLICABLE',
      `${state.cardDefs[inst.defKey]?.name ?? 'that card'} has no face ${action.half}`);
  }
  const faceKey = faceDef === undefined ? undefined : defKeyFor(faceDef);
  const ch = characteristicsOf(state, faceKey === undefined ? inst : { ...inst, castAs: faceKey });
  if (!ch.isLand) throw new EngineError('RULE_NOT_APPLICABLE', `${ch.name} is not a land`);
  const played = state.landsPlayed[String(action.by)] ?? 0;
  // One, plus whatever something has given you this turn (CR 505.5b). The allowance is read here
  // rather than decremented when it is given, so an Explore cast with the land drop still unused
  // is two lands and not one — which is what the card says and what a player expects.
  const allowed = landDropsFor(state, action.by);
  if (played >= allowed) {
    throw new EngineError('RULE_NOT_APPLICABLE', played > 1
      ? `you have already played ${played} lands this turn`
      : 'you have already played a land this turn');
  }
  // The shock land's price, refused before anything moves (D587). See `CardScript.payLifeToEnterUntapped`.
  const asked = scriptForCard(state.cardDefs[faceKey ?? inst.defKey])?.payLifeToEnterUntapped;
  const shockPrice = action.payLife === true ? asked ?? 0 : 0;
  if (action.payLife === true && asked === undefined) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${ch.name} does not ask for life to enter untapped`);
  }
  if (!canPayLife(state, action.by, shockPrice)) {
    throw new EngineError('RULE_NOT_APPLICABLE', `you do not have ${shockPrice} life to pay for ${ch.name}`);
  }

  /*
    A land's colour, chosen by choosing the row (D642) and checked against the land's own options
    before anything moves. Recorded after the move and before `settle`, whose arrival pass fills
    the land's mana and statics in from it — and answers for a land played without one.
  */
  const landScript = scriptForCard(state.cardDefs[faceKey ?? inst.defKey]);
  /*
    "Sacrifice a Forest instead" (D1692, `CardScript.entersBySacrificing`): the lands named by the
    row, checked against the sets it may sacrifice before anything moves; with none to sacrifice the
    land is played all the same and goes to its owner's graveyard. Sheltered Valley's "each other
    permanent named Sheltered Valley you control" asks nothing.
  */
  const entry = landScript?.entersBySacrificing;
  let entrySacrifice: readonly string[] | undefined;
  if (entry !== undefined && 'count' in entry) {
    const sets = entrySacrificeSets(state, action.by, inst.id, entry);
    if (action.choose !== undefined) {
      const named = action.choose.split(',');
      const fits = named.length === entry.count && new Set(named).size === named.length
        && named.every((id) => entrySacrificeFits(state, action.by, inst.id, entry, id));
      if (!fits) throw new EngineError('RULE_NOT_APPLICABLE', `${ch.name} cannot sacrifice those as it enters`);
      entrySacrifice = named;
    } else {
      entrySacrifice = sets[0];
    }
  } else if (action.choose !== undefined) {
    const spec = landScript?.entersChoice === 'color' || landScript?.entersChoice === 'creature-type'
      ? landScript.decisions?.flatMap((d) => (typeof d === 'function' ? [] : [d])).find(isChoiceDecision)
      : undefined;
    if (spec === undefined || !(spec.optionsFor?.(state, action.by) ?? spec.options).includes(action.choose)) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${ch.name} cannot choose ${action.choose}`);
    }
  }
  let next = state;
  if (entry !== undefined && 'sameName' in entry) {
    const others = listAt(next, zoneKey(action.by, 'battlefield'))
      .filter((id) => id !== inst.id && characteristicsOf(next, next.instances[id]!).name === ch.name);
    if (others.length > 0) next = sacrifice(next, others);
  } else if (entry !== undefined && entrySacrifice !== undefined) {
    next = sacrifice(next, entrySacrifice);
  }
  const toYard = entry !== undefined && 'count' in entry && entrySacrifice === undefined;
  next = toYard
    ? relocate(next, requireInstance(next, inst.id), 'graveyard', inst.owner, 'bottom')
    : relocate(next, requireInstance(next, inst.id), 'battlefield', action.by, 'bottom');
  if (action.choose !== undefined && entry === undefined) {
    const letter = ({ white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' } as const)[action.choose as 'white'];
    next = withInstance(next, inst.id, {
      chosen: landScript?.entersChoice === 'creature-type' ? { type: action.choose } : { color: letter },
    });
  }
  /*
    And on the battlefield it **is** the back face, for as long as it is there.

    Through `defKey` rather than `castAs`, which is the one place a modal card differs from a split
    one: a permanent's script, its mana ability, whether it enters tapped and everything else in the
    engine is looked up from `defKey`, so pointing that at the land is what makes the land work
    without a single other reader being told that two-faced cards exist. The card goes in
    `printedDefKey`, which `relocate` already puts back on the way off the battlefield — so the card
    in the graveyard is the front face again (CR 712.4a), exactly as a Clone stops being a copy.

    Set **before** `settle`, because `settle`'s arrivals loop is what reads `entersTapped` off the
    script — and the script it has to read is the land's.
  */
  if (faceKey !== undefined) {
    next = withInstance(next, inst.id, { defKey: faceKey, printedDefKey: inst.defKey });
  }
  /*
    A shock land's life, paid as it is played and before it arrives (D587). The arrival reads the
    mark and leaves the land untapped; without it the land enters tapped. Checked against the land's
    own script — the face being played — so a client cannot pay life for a land that asks none.
  */
  if (shockPrice > 0) {
    next = loseLife(next, action.by, shockPrice);
    next = withInstance(next, inst.id, { paidToEnterUntapped: true });
  }
  next = { ...next, landsPlayed: { ...next.landsPlayed, [String(action.by)]: played + 1 } };
  // The play itself (D1187): "whenever an opponent plays a land". Its entry is raised by `settle`.
  // With the land as its subject (D835), for "another land".
  next = raise(next, { kind: 'land-played', playedFromExile: fromExile }, action.by, inst.id);
  /*
    No entry trigger raised here, and that is a fix rather than an omission.

    `settle`'s arrivals loop is the one place that sees *every* way onto the battlefield and raises
    `etb` there — so this line used to raise it a **second** time for a land played from hand, and
    any watcher saw one land drop as two. Nothing in the pool could hear a land entering until
    Tatyova, which is why a double fire sat here unnoticed: her first test drew two cards off one
    Forest.
  */
  next = resetPriority(settle(next, state), action.by);
  return {
    state: next,
    message: shockPrice > 0
      ? `${seatName(state, action.by)} pays ${shockPrice} life and plays ${ch.name} untapped`
      : toYard
        ? `${seatName(state, action.by)} plays ${ch.name}, which has nothing to sacrifice and goes to the graveyard`
        : `${seatName(state, action.by)} plays ${ch.name}${next.instances[inst.id]?.tapped === true ? ' tapped' : ''}`,
    data: { card: inst.id, name: ch.name, ...(shockPrice > 0 ? { lifePaid: shockPrice } : {}) },
  };
}

// ── Activated abilities ──────────────────────────────────────────────────────────────────────────

function activate(
  state: GameState,
  action: {
    by: SeatIndex; card: string; abilityIndex: number;
    targets?: readonly Target[]; sacrifice?: string; returned?: string; discarded?: string;
    x?: number;
    sacrifices?: readonly string[];
    discards?: readonly string[];
    grantedBy?: GrantedTriggerRef;
    division?: readonly number[];
    counterFrom?: string;
  },
): Outcome {
  requireAutomated(state);
  requirePriority(state, action.by);
  const inst = requireInstance(state, action.card);
  const script = scriptOf(state, inst.id);
  /*
    The ability being activated: this permanent's own, or one a continuous effect handed it
    (CR 113.6).

    A granted one is **re-derived from the board** rather than trusted off the action, which is the
    same rule every other choice on this action follows — the sacrifice, the ninjutsu return and the
    crew are all recomputed here. The reason is sharper for a grant: the reference was built when
    the play was offered, and the Aura that was granting it may have been destroyed since. A
    reference that no longer matches a live grant is refused below with "no such ability", which is
    what it is.
  */
  const ability = action.grantedBy === undefined
    ? script?.abilities?.[action.abilityIndex]
    : grantedAbilitiesOn(state, inst).some((ref) => ref.index === action.grantedBy!.index
      && (ref.defKey ?? ref.card) === (action.grantedBy!.defKey ?? action.grantedBy!.card))
      ? grantedAbilityFor(state, action.grantedBy)
      : undefined;
  /** The key this activation is recorded under, which differs for a granted ability. */
  const useKey = abilityUseKey(action.abilityIndex, action.grantedBy);
  /*
    A printed ability of a permanent that has lost all its abilities (CR 613.1f): a Frogged creature,
    a Blood Mooned land (D1246). The offer list has never shown one; the action itself now refuses
    it too. A grant that landed after the loss is still the permanent's (`grantedBy`).
  */
  if (action.grantedBy === undefined && ((inst.zone === 'battlefield' && allAbilitiesLost(state, inst))
    // And a card in a graveyard under a Yixlid Jailer (D1771).
    || graveyardSilenced(state, inst))) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${characteristicsOf(state, inst).name} has no abilities to activate`);
  }
  // Arrest's rider (D943): nothing on this permanent may be activated while it holds.
  if (inst.zone === 'battlefield' && (characteristicsOf(state, inst).cantActivate
    || (characteristicsOf(state, inst).cantActivateNonMana && ability?.produces === undefined))) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${characteristicsOf(state, inst).name}'s activated abilities can't be activated`);
  }
  /*
    Which zone this ability is used from, decided by its cost.

    An ability that pays for itself by being discarded — cycling (CR 702.29a) — is used from the
    hand, and every other ability in the pool is used from the battlefield. The cost says which, so
    a script never has to: the alternative was a `fromHand` flag that could disagree with the cost
    beside it, and the same reasoning already decides sorcery speed for a loyalty ability.
  */
  const fromHand = ability?.cost.discardSelf === true
    // Ninjutsu is the second ability used from the hand, and the first that leaves the card there:
    // the cost returns somebody else's permanent and the effect puts this card onto the
    // battlefield. See `AbilityCost.returnsUnblockedAttacker`.
    || ability?.cost.returnsUnblockedAttacker === true
    // And "Exile ~ from your hand" (D1404), the Spirit Guides.
    || ability?.cost.exileSelfFromHand === true
    // And forecast's "Reveal ~ from your hand" (D1992), which leaves it there.
    || ability?.cost.revealSelfFromHand === true;
  const fromGraveyard = ability?.cost.fromGraveyard === true;
  const wantedZone = fromHand ? 'hand' : fromGraveyard ? 'graveyard' : 'battlefield';
  // Commander ninjutsu (D1346): from the command zone as well, while it is that seat's commander there.
  const fromCommand = ability?.cost.alsoFromCommandZone === true && inst.zone === 'command' && inst.isCommander;
  // "Any player may activate this ability" (D1683): from another player's battlefield as well.
  const anyone = wantedZone === 'battlefield' && ability?.anyPlayer === true && action.grantedBy === undefined;
  if (!fromCommand && (inst.zone !== wantedZone || (inst.zoneSeat !== action.by && !anyone))) {
    throw new EngineError('RULE_NOT_APPLICABLE',
      fromHand ? 'that card is not in your hand'
        : fromGraveyard ? 'that card is not in your graveyard'
          : 'you do not control that permanent');
  }
  if (ability === undefined) throw new EngineError('RULE_NOT_APPLICABLE', 'that permanent has no such ability');
  /*
    Restricted mana pressed for (D1397) goes into the pool marked with what it may pay for
    (`GameState.boundMana`). It was refused until the pool could tell (D595); a restriction that
    needs the source's chosen type is still made only while paying, where the source is known.
  */
  if (ability.produces !== undefined && ability.spendOnly?.chosenType === true) {
    throw new EngineError('RULE_NOT_APPLICABLE',
      `that mana can only be spent ${ability.spendOnly.words}, so it is made while you pay for one`);
  }
  const ch = characteristicsOf(state, inst);

  if (ability.sorcerySpeed && !atSorcerySpeed(state, action.by)) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'that ability can only be activated in your main phase');
  }
  if (ability.forecast === true && !(state.step === 'upkeep' && state.activeSeat === action.by)) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'forecast can only be activated during your upkeep');
  }
  // Grand Abolisher (D788), asked where the ability is offered as well.
  const abolished = inst.zone === 'battlefield' ? abilityProhibition(state, action.by, ch) : null;
  if (abolished !== null) throw new EngineError('RULE_NOT_APPLICABLE', abolished);
  // "Activate only if …", checked here as well as where the ability is offered, because an action
  // can arrive from anywhere. See `AbilityDef.activateOnlyIf`.
  if (ability.activateOnlyIf !== undefined
    && !ability.activateOnlyIf(state, action.card, action.by)) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'that ability cannot be activated right now');
  }
  /*
    "Activate only once each turn" (CR 602.5f), refused with the rule named rather than with
    `activateOnlyIf`'s generic sentence — which is the whole reason this is its own declarative
    field and not another predicate. See `AbilityDef.onceEachTurn`.
  */
  if (usesLeftThisTurn(state, inst, ability, useKey) <= 0) {
    throw new EngineError('RULE_NOT_APPLICABLE', ability.onceEachTurn === true
      ? `${ch.name} has already used that ability this turn`
      : `${ch.name} has already used that ability ${ability.timesEachTurn} times this turn`);
  }
  /*
    "Activate only during your turn / your upkeep / your turn, before attackers are declared"
    (CR 602.5d). Refused with the clause named, for the reason `onceEachTurn` is a field above:
    a refusal a player can act on beats one they have to guess at (D67).
  */
  if (ability.timing !== undefined && !atActivationTiming(state, action.by, ability.timing)) {
    throw new EngineError('RULE_NOT_APPLICABLE', ability.timing === 'your-upkeep'
      ? 'that ability can only be activated during your upkeep'
      : ability.timing === 'before-attackers'
        ? 'that ability can only be activated before attackers are declared'
        : ability.timing === 'combat'
          ? 'that ability can only be activated during combat'
          : ability.timing === 'declare-blockers'
            ? 'that ability can only be activated during the declare blockers step'
            : 'that ability can only be activated during your turn');
  }
  // A loyalty ability carries three restrictions with it, all from CR 606: sorcery speed, one
  // per planeswalker per turn, and a minus you can actually pay for. Checked here as well as in
  // `legalActions` because an action can arrive from anywhere, and the third one is the rule that
  // decides whether a planeswalker survives its own ability.
  if (ability.cost.loyalty !== undefined) {
    if (!atSorcerySpeed(state, action.by)) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'a loyalty ability is a sorcery-speed action');
    }
    if (inst.loyaltyUsedTurn === state.turn) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${ch.name} has already used a loyalty ability this turn`);
    }
    if ((inst.counters['loyalty'] ?? 0) + ability.cost.loyalty < 0) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${ch.name} does not have the loyalty for that`);
    }
  }
  if (ability.cost.tap) {
    if (inst.tapped) throw new EngineError('RULE_NOT_APPLICABLE', `${ch.name} is already tapped`);
    // A creature's {T} ability needs it to have been there since the start of the turn, same as
    // attacking (CR 302.6). A non-creature permanent has no such restriction.
    if (ch.isCreature && inst.enteredTurn >= state.turn && !ch.keywords.has('haste') && !ch.activateAsHaste) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${ch.name} has summoning sickness`);
    }
  }
  // The untap symbol (D627): the mirror of the check above (CR 107.6, CR 302.6).
  if (ability.cost.untap === true) {
    if (!inst.tapped) throw new EngineError('RULE_NOT_APPLICABLE', `${ch.name} is not tapped`);
    if (ch.isCreature && inst.enteredTurn >= state.turn && !ch.keywords.has('haste') && !ch.activateAsHaste) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${ch.name} has summoning sickness`);
    }
  }

  const lifeCost = abilityLifeCost(state, action.by, ability.cost);
  if (lifeCost > 0) {
    // Checked before anything is spent, and refused at exactly the life that would kill you: a
    // cost you cannot pay is not a cost you may choose to pay (CR 118.4).
    // And none at all while your life total can't change (D733, CR 119.8).
    if (!canPayLife(state, action.by, lifeCost)) {
      throw new EngineError('RULE_NOT_APPLICABLE', lifeLocked(state, action.by)
        ? 'your life total can\'t change, so no life can be paid'
        : `you do not have ${lifeCost} life to pay`);
    }
  }

  if (ability.cost.removeCounter !== undefined) {
    // The same rule as the life and the loyalty: a cost you cannot pay is not one you may choose
    // to pay (CR 118.4), so this is refused before anything else is spent.
    const { counter, amount } = ability.cost.removeCounter;
    // D1938: `*` is a counter of any kind; `removableCounters` reads both.
    if (removableCounters(inst.counters, counter).reduce((sum, [, n]) => sum + n, 0) < amount) {
      throw new EngineError('RULE_NOT_APPLICABLE',
        `${ch.name} does not have ${amount === 1 ? 'a' : amount} ${counter} counter${amount === 1 ? '' : 's'} to remove`);
    }
  }
  // D1849: off one of the activator's permanents, the one named or the planner's.
  let counterPlan: ReturnType<typeof counterCostPlan> = null;
  if (ability.cost.removeCounterFromYours !== undefined) {
    // D1930: the named permanent first, then as many more as the cost asks for.
    counterPlan = counterCostPlan(state, action.by, inst.id, ability.cost.removeCounterFromYours, action.counterFrom);
    if (counterPlan === null) {
      const kind = ability.cost.removeCounterFromYours.counter;
      throw new EngineError('RULE_NOT_APPLICABLE',
        `there ${kind === '*' ? 'are not enough counters' : `is no ${kind.split('|').join(' or ')} counter`} to remove for ${ch.name}`);
    }
  } else if (action.counterFrom !== undefined) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${ch.name} removes no counter from another permanent`);
  }
  // And X of them (D1307): no more than it has.
  if (ability.cost.removeXCounters !== undefined && (action.x ?? 0) > (inst.counters[ability.cost.removeXCounters] ?? 0)) {
    throw new EngineError('RULE_NOT_APPLICABLE',
      `${ch.name} does not have ${action.x} ${ability.cost.removeXCounters} counters to remove`);
  }

  /*
    And energy, which is the same rule about a pot the **seat** owns rather than the permanent
    (CR 122.1).

    Checked here and paid below with the rest of the cost, so a client that offers the ability
    without the energy is refused rather than quietly charged — the belt-and-braces every other
    cost in this file has, and the reason `legalActions` not offering it is not enough on its own.
  */
  if (ability.cost.energy !== undefined && energyOf(state, action.by) < ability.cost.energy) {
    throw new EngineError('RULE_NOT_APPLICABLE',
      `you do not have ${ability.cost.energy} energy to pay`);
  }
  // "Mill a card" (D1644): not with fewer cards in the library than that (CR 118.3).
  // D1939: as many cards in the library as the cost exiles.
  if (ability.cost.exileTopOfLibrary !== undefined && (state.zones[zoneKey(action.by, 'library')] ?? []).length < ability.cost.exileTopOfLibrary) {
    throw new EngineError('RULE_NOT_APPLICABLE', `you do not have ${ability.cost.exileTopOfLibrary} cards in your library to exile`);
  }
  // D1959: a card an opponent owns in exile, to put into their graveyard.
  if (ability.cost.processExiled === true && processableExiled(state, action.by).length === 0) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'no card an opponent owns is in exile to put into their graveyard');
  }
  if (ability.cost.mill !== undefined && (state.zones[zoneKey(action.by, 'library')] ?? []).length < ability.cost.mill) {
    throw new EngineError('RULE_NOT_APPLICABLE', `you do not have ${ability.cost.mill} cards in your library to mill`);
  }

  // "{X}, {T}: Tap X target creatures" (D1566): the X announced with the activation.
  const specs = withAnnouncedX(ability.targets ?? [], action.x ?? 0);
  const chosen = action.targets ?? [];
  const check = checkTargets(state, specs, chosen, action.by, inst.id);
  if (!check.ok) throw new EngineError('RULE_NOT_APPLICABLE', check.reason ?? 'illegal targets');

  /*
    An ability that divides a quantity (D1378): the division is announced with the targets, as a
    spell's is (CR 602.2b follows 601.2d), and checked the same way. It was refused outright until
    `AutoActivateAction` carried one: Mogg Mob, and the -2 of Ral, Caller of Storms.
  */
  const divided = checkDivision(specs, chosen, action.division, action.x ?? 0);
  if (!divided.ok) throw new EngineError('RULE_NOT_APPLICABLE', divided.reason ?? 'that division does not add up');

  // The sacrifice is chosen and checked before anything is spent, so a refusal leaves the board
  // exactly as it was rather than halfway through paying.
  let sacrificed: string | null = null;
  let sacrificedName = '';
  let sacrificedStats: SacrificedStats | null = null;
  let returnedName = '';
  /*
    A counted sacrifice (D732): every one chosen by the player, all different, each one the cost
    can take, and exactly as many as it asks for. Sacrificed together with the rest of the cost.
  */
  // Or as many as the X announced (D1622): "Sacrifice X artifacts".
  // "X can't be 0" (D1661).
  if (ability.xAtLeastOne === true && (action.x ?? 0) < 1) {
    throw new EngineError('RULE_NOT_APPLICABLE', "X can't be 0");
  }
  const sacrificeCount = ability.cost.sacrificeX === true ? action.x ?? 0 : ability.cost.sacrificeCount ?? 1;
  let sacrificedMany: readonly string[] = [];
  if (ability.cost.sacrifice !== undefined && (sacrificeCount > 1 || ability.cost.sacrificeX === true)) {
    const options = sacrificeOptions(state, action.by, inst.id, ability.cost);
    const words = sacrificeWords(ability.cost);
    if (options.length < sacrificeCount) {
      throw new EngineError('RULE_NOT_APPLICABLE', `that asks for ${sacrificeCount} of your ${words}s to sacrifice, and you have ${options.length}`);
    }
    const chosen = action.sacrifices ?? [];
    if (chosen.length !== sacrificeCount || new Set(chosen).size !== chosen.length) {
      if (ability.cost.sacrificeX === true) {
        throw new EngineError('RULE_NOT_APPLICABLE', `choose X different ${words}s to sacrifice, as many as the X announced`);
      }
      throw new EngineError('RULE_NOT_APPLICABLE', `choose ${sacrificeCount} different ${words}s to sacrifice`);
    }
    if (chosen.some((id) => !options.includes(id))) {
      throw new EngineError('RULE_NOT_APPLICABLE', `that ${words} cannot be sacrificed for this`);
    }
    sacrificedMany = chosen;
  } else if (action.sacrifices !== undefined) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'that ability does not sacrifice several permanents');
  } else if (ability.cost.sacrifice !== undefined) {
    const options = sacrificeOptions(state, action.by, inst.id, ability.cost);
    // The words come from the cost (D609), so a land cost says "land".
    const words = sacrificeWords(ability.cost);
    if (options.length === 0) {
      throw new EngineError('RULE_NOT_APPLICABLE', `you have no ${words} to sacrifice for that`);
    }
    if (action.sacrifice === undefined) {
      throw new EngineError('RULE_NOT_APPLICABLE', `choose ${/^[aeiou]/i.test(words) ? 'an' : 'a'} ${words} to sacrifice`);
    }
    if (!options.includes(action.sacrifice)) {
      throw new EngineError('RULE_NOT_APPLICABLE', `that ${words} cannot be sacrificed for this`);
    }
    sacrificed = action.sacrifice;
  }

  /*
    Ninjutsu's cost, chosen and checked here for the same reason the sacrifice above is: a refusal
    has to leave the board exactly as it was (CR 702.49a).

    The candidate list is recomputed rather than trusted, which matters more here than for a
    sacrifice — "unblocked" is a fact about the combat that a client could be a step behind on, and
    a creature that has since been blocked must not be returnable.
  */
  let returned: string | null = null;
  /** The attack the returned attacker was making, carried to the ability on the stack. */
  let ninjutsuTarget: { defender: SeatIndex; planeswalker?: string } | null = null;
  if (ability.cost.returnsUnblockedAttacker === true) {
    const options = unblockedAttackersOf(state, action.by);
    if (options.length === 0) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'you have no unblocked attacker to return');
    }
    if (action.returned === undefined) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'choose an unblocked attacker to return to your hand');
    }
    if (!options.includes(action.returned)) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'that creature is not an unblocked attacker you control');
    }
    returned = action.returned;
  }

  /*
    "Discard a card" as a cost (D579), chosen and checked here for the reason the two above are:
    a refusal has to leave the hand as it was. The list is recomputed rather than trusted, and it
    never holds the card the ability is printed on — that one is being discarded or exiled by its
    own half of the cost, and a card cannot pay twice.
  */
  let discarded: string | null = null;
  let discardedMany: readonly string[] = [];
  if (ability.cost.discardACard === true) {
    const kind = ability.cost.discardKind;
    const options = discardOptions(state, action.by, inst.id).filter((card) => kind === undefined
      || (kind.matches(state.cardDefs[state.instances[card]?.defKey ?? '']?.typeLine ?? '')
        // And Grandeur's name (D1991).
        && (kind.named === undefined || state.cardDefs[state.instances[card]?.defKey ?? '']?.name === kind.named)));
    if (options.length === 0) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'you have no card to discard for that');
    }
    // A counted discard (D1330): exactly that many different cards, each one it may discard.
    const count = ability.cost.discardCount ?? 1;
    if (count > 1) {
      const many = [...new Set(action.discards ?? [])];
      if (many.length !== count || (action.discards ?? []).length !== count) {
        throw new EngineError('RULE_NOT_APPLICABLE', `choose ${count} cards to discard`);
      }
      if (!many.every((card) => options.includes(card))) {
        throw new EngineError('RULE_NOT_APPLICABLE', 'one of those cards cannot be discarded for this');
      }
      discardedMany = many;
    } else {
    if (action.discarded === undefined) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'choose a card to discard');
    }
    if (!options.includes(action.discarded)) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'that card cannot be discarded for this');
    }
    discarded = action.discarded;
    }
  } else if (ability.cost.discardAtRandom === true) {
    // "Discard a card at random" (D614): the game's generator picks, so a replay picks the same.
    if (action.discarded !== undefined) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'that card is discarded at random, not chosen');
    }
    const options = discardOptions(state, action.by, inst.id);
    if (options.length === 0) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'you have no card to discard for that');
    }
    const rng = mulberry32(actionSeed(state.rngSeed, state.stateVersion + state.autoSeq));
    discarded = options[Math.floor(rng() * options.length)] ?? options[0]!;
  } else if (action.discarded !== undefined) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'that ability does not ask for a discard');
  }

  /*
    Crew, worked out before anything is spent and paid with the mana (CR 702.122a).

    Recomputed by `crewPlan` rather than carried on the action, exactly as convoke is: which
    creatures get tapped is a fact about the board at this moment, and a client naming its own
    creatures would be a client choosing which of its permanents the engine taps.
  */
  // "Tap enchanted creature", "Tap enchanted land" (D1993): the host, which has to be untapped.
  let tapAttachedHost: string | null = null;
  if (ability.cost.tapAttached === true) {
    const host = state.instances[inst.attachedTo ?? ''];
    if (host === undefined || host.zone !== 'battlefield' || host.tapped) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${ch.name} is not attached to an untapped permanent`);
    }
    tapAttachedHost = host.id;
  }
  let crewed: readonly string[] = [];
  // The creatures that crewed, apart from a `tapUntapped` cost's (D1983): "Whenever ~ crews a Vehicle".
  let crewers: readonly string[] = [];
  if (ability.cost.crew !== undefined) {
    const plan = crewPlan(state, action.by, ability.cost.crew, inst.id);
    if (plan === null) {
      throw new EngineError('RULE_NOT_APPLICABLE',
        `you have no creatures untapped with total power ${ability.cost.crew} to crew ${ch.name}`);
    }
    crewed = plan;
    crewers = plan;
  }

  // And "tap an untapped creature you control" (D610), planned the same way crew is.
  if (ability.cost.tapUntapped !== undefined) {
    // "Tap X untapped …" (D2106): X of them, the X announced with the ability.
    const tapCost = ability.cost.tapUntapped.x === true ? { ...ability.cost.tapUntapped, count: action.x ?? 0 } : ability.cost.tapUntapped;
    const plan = tapCostPlan(state, action.by, tapCost, inst.id, ability.cost.tap === true);
    if (plan === null) {
      const want = ability.cost.tapUntapped;
      const what = want.subtype !== undefined ? `${want.subtype}s`
        : want.kind === 'artifact-or-creature' ? 'artifacts and creatures' : `${want.kind}s`;
      throw new EngineError('RULE_NOT_APPLICABLE', `you have too few untapped ${what} to tap for that`);
    }
    crewed = [...crewed, ...plan];
  }

  // The permanent's own mana is the last mana spent on its own ability. See `payFrom`.
  // And the permanents to return (D615): checked now, chosen after the mana (tapped ones first).
  if (ability.cost.returnToHand !== undefined
    && bouncePlan(state, action.by, ability.cost.returnToHand, inst.id) === null) {
    const want = ability.cost.returnToHand;
    throw new EngineError('RULE_NOT_APPLICABLE', `you control too few ${(want.subtype ?? want.kind).toLowerCase()}s to return for that`);
  }
  // And the graveyard cards (D613), chosen before anything is spent so a refusal changes nothing.
  const exiledForCost = ability.cost.exileFromGraveyard === undefined
    ? []
    // "Exile X cards …" (D2108): X of them, the X announced with the ability.
    : graveyardCostPlan(state, action.by, ability.cost.exileFromGraveyard.x === true
      ? { ...ability.cost.exileFromGraveyard, count: action.x ?? 0 } : ability.cost.exileFromGraveyard, inst.id);
  if (exiledForCost === null) {
    const want = ability.cost.exileFromGraveyard!;
    if (want.totalManaValue !== undefined) {
      throw new EngineError('RULE_NOT_APPLICABLE', `the cards in your graveyard total less than mana value ${want.totalManaValue}, so you can't collect evidence ${want.totalManaValue}`);
    }
    throw new EngineError('RULE_NOT_APPLICABLE', `you have too few ${want.words === '' ? '' : `${want.words} `}cards in your graveyard to exile for that`);
  }

  // And the creature blighted (D1884): see `blightPlan`.
  const blighted = ability.cost.blight === undefined ? null : blightPlan(state, action.by);
  if (ability.cost.blight !== undefined && blighted === null) {
    throw new EngineError('RULE_NOT_APPLICABLE', `you control no creature to blight ${ability.cost.blight}`);
  }

  // Nothing the cost spends another way pays its mana: see `payFrom`'s `exclude` (sweep 47815).
  const spent = new Set<string>([
    ...(ability.cost.tap ? [inst.id] : []), ...crewed, ...(sacrificed === null ? [] : [sacrificed]),
    ...sacrificedMany,
  ]);
  // What it costs now (D781): see `abilityManaText`.
  // And an equip ability's, which may depend on the creature it targets (D1461).
  const aimedAt = chosen.find((t) => t.kind === 'card');
  const manaText = abilityManaText(state, action.by, ability, action.card,
    aimedAt?.kind === 'card' ? aimedAt.id : undefined);
  /*
    The X announced with it (D789, CR 602.2b): only on a cost that has one, a whole number, and paid
    with the rest. Absent on a cost with one, it is zero, as a spell's is.
  */
  // Or an X of counters removed (D1307), which is the ability's X as well.
  const paysX = parseManaCost(manaText).x || ability.cost.removeXCounters !== undefined || ability.cost.sacrificeX === true
    || ability.cost.tapUntapped?.x === true || ability.cost.exileFromGraveyard?.x === true;
  if (action.x !== undefined && !paysX) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'that ability has no X in its cost');
  }
  if (action.x !== undefined && (!Number.isInteger(action.x) || action.x < 0)) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'X must be a whole number, zero or more');
  }
  const xPaid = paysX ? action.x ?? 0 : undefined;
  /*
    A waterbend cost (D1421): the artifacts and creatures the planner taps pay {1} each, and the rest
    is paid as mana. The same plan `legalActions` asked, so the offer and the payment agree.
  */
  let waterbent: readonly string[] = [];
  let manaToPay: string | ManaCost | undefined = manaText;
  if (ability.cost.waterbend === true && manaText !== undefined) {
    const plan = tapToPayPlan(
      state, action.by, parseManaCost(manaText),
      manaSources(state, action.by, { abilityOf: ch.typeLine, abilityColors: ch.colors }).filter((source) => !spent.has(source.key)),
      'waterbend', spent, action.card,
    );
    if (plan === null) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'not enough mana, counting every artifact and creature you could tap to waterbend');
    }
    waterbent = plan.tapped;
    manaToPay = plan.cost;
    for (const id of waterbent) spent.add(id);
  }
  const paid = payFrom(state, action.by, manaToPay, parseManaCost(manaText).x ? xPaid ?? 0 : 0, 0, action.card, { abilityOf: ch.typeLine, abilityColors: ch.colors }, spent);
  let next = paid.state;
  for (const id of waterbent) next = withInstance(next, id, { tapped: true });
  // Tapped as the cost is paid, which is also what makes a "becomes tapped" trigger fire at the
  // right moment — and what stops those creatures attacking this turn, which is the price.
  // The power of the creatures tapped for a `tapUntapped` cost, read before they tap (D637).
  const tappedPower = ability.cost.tapUntapped === undefined ? null
    : crewed.reduce((sum, id) => sum + (state.instances[id] === undefined ? 0 : characteristicsOf(state, state.instances[id]!).power), 0);
  for (const id of crewed) next = withInstance(next, id, { tapped: true });
  if (crewers.length > 0) next = { ...next, crewedVehicles: [...(next.crewedVehicles ?? []), ...crewers.map((crewer) => ({ crewer, vehicle: inst.id }))] };
  if (lifeCost > 0) next = loseLife(next, action.by, lifeCost);
  // And the energy, spent as the ability is activated rather than as it resolves — so it is gone
  // whether or not the ability is countered, and an opponent cannot drain it in response.
  if (ability.cost.energy !== undefined) next = spendEnergy(next, action.by, ability.cost.energy);
  // And the mill (D1644), from the top as the cost is paid.
  if (ability.cost.mill !== undefined) next = mill(next, action.by, ability.cost.mill);
  // D1939: the top of the library exiled, and the source exerted, as the cost is paid.
  if (ability.cost.exileTopOfLibrary !== undefined) {
    for (const id of listAt(next, zoneKey(action.by, 'library')).slice(0, ability.cost.exileTopOfLibrary)) next = exileCardFromLibrary(next, id);
  }
  if (ability.cost.exertSelf === true) next = exertCreature(next, inst.id);
  // D1959: the exiled card worth least goes to its owner's graveyard.
  if (ability.cost.processExiled === true) {
    const put = processableExiled(next, action.by)[0];
    if (put !== undefined) next = moveToGraveyard(next, [put]);
  }
  /*
    The counter comes off as the cost is paid, before the ability is on the stack.

    Which is the whole of why a Walking Ballista works: removing its last counter makes it a 0/0,
    and the state-based actions kill it while its own damage is still waiting to resolve. The
    damage is dealt anyway — an ability on the stack is independent of its source (CR 608.2) — and
    that is the card people play, not an edge case. A loyalty cost is paid in the same place for
    the same reason.
  */
  if (ability.cost.removeCounter !== undefined) {
    // D1938: of the kind named, or of any kind (`*`), the least costly first (`removableCounters`).
    let owed = ability.cost.removeCounter.amount;
    for (const [kind, n] of removableCounters(next.instances[inst.id]?.counters ?? inst.counters, ability.cost.removeCounter.counter)) {
      if (owed <= 0) break;
      const take = Math.min(n, owed);
      next = addCounters(next, inst.id, kind, -take);
      owed -= take;
    }
  }
  if (counterPlan !== null) {
    for (const step of counterPlan) next = addCounters(next, step.id, step.kind, -step.n);
  }
  // D1307: X of them.
  if (ability.cost.removeXCounters !== undefined && (xPaid ?? 0) > 0) {
    next = addCounters(next, inst.id, ability.cost.removeXCounters, -(xPaid ?? 0));
  }
  // D879: a counter put on as the cost.
  if (ability.cost.putCounter !== undefined) {
    next = addCounters(next, inst.id, ability.cost.putCounter.counter, ability.cost.putCounter.amount);
  }
  if (ability.cost.tap) next = withInstance(next, inst.id, { tapped: true });
  // A {Q} cost untaps through the stun counter's replacement too (D723, CR 122.1d).
  if (ability.cost.untap === true) next = untapPermanent(next, inst.id);
  /*
    And the once-each-turn record, written beside the tap and the loyalty for the same reason: it
    is part of activating the ability, not part of resolving it, so an ability countered on the
    stack has still been used this turn (CR 602.5f). The turn number *is* the reset — see
    `CardInstance.abilityUsedTurn`.
  */
  /*
    And a free ability's uses this turn (D1691), so the bot can stop pressing one that keeps buying
    nothing it can see: no tap and no mana. The record changes no legality, since an unlimited
    ability has no limit to count against (`usesLeftThisTurn`).
  */
  const free = ability.cost.tap !== true && ability.cost.sacrificeSelf !== true && ability.cost.exileSelf !== true
    && ability.cost.discardSelf !== true && /^(?:\{0\})?$/.test((ability.cost.mana ?? '').trim());
  if (ability.onceEachTurn === true || ability.timesEachTurn !== undefined || free) {
    const now = requireInstance(next, inst.id);
    const before = now.abilityUsedTurn?.[useKey] === state.turn ? now.abilityUseCount?.[useKey] ?? 1 : 0;
    next = withInstance(next, inst.id, {
      abilityUsedTurn: { ...now.abilityUsedTurn, [useKey]: state.turn },
      // The count beside it (D943), for "no more than twice each turn", and for a boast Birgi lets twice (D1563).
      ...(ability.timesEachTurn === undefined && ability.boast !== true && !free ? {} : { abilityUseCount: { ...now.abilityUseCount, [useKey]: before + 1 } }),
    });
  }
  // And "only once" (D1133): spent as it is activated, against this object.
  if (ability.onceEver === true) {
    const now = requireInstance(next, inst.id);
    next = withInstance(next, inst.id, { abilityExhausted: { ...now.abilityExhausted, [useKey]: now.objectSeq ?? 0 } });
  }
  // And an exhaust ability's activation (D1990), for "Whenever you activate an exhaust ability".
  if (ability.exhaust === true) next = { ...next, exhaustsActivated: [...(next.exhaustsActivated ?? []), action.by] };
  if (ability.cost.loyalty !== undefined) {
    // Paid as the ability is activated (CR 606.2), so the counters move before it is on the
    // stack: a planeswalker that goes to zero this way is already dying while its own ability
    // waits to resolve, and the ability still resolves — which is the rule, and the reason the
    // cost is not paid on resolution.
    const current = requireInstance(next, inst.id).counters['loyalty'] ?? 0;
    next = withInstance(next, inst.id, {
      counters: { ...requireInstance(next, inst.id).counters, loyalty: current + ability.cost.loyalty },
      loyaltyUsedTurn: state.turn,
    });
  }
  // A counted sacrifice (D732): all at once, so a trigger on each death sees the others gone too.
  if (sacrificedMany.length > 0) {
    sacrificedName = sacrificedMany.map((id) => characteristicsOf(next, requireInstance(next, id)).name).join(', ');
    next = sacrifice(next, [...sacrificedMany]);
  }
  if (sacrificed !== null) {
    const victim = requireInstance(next, sacrificed);
    const name = characteristicsOf(next, victim).name;
    sacrificedStats = statsAsItLeaves(next, victim);
    // A sacrificed creature dies, and anything that cares about that cares now — not when the
    // ability resolves, because the cost was paid before it was ever on the stack. `relocate`
    // records it and `settle` announces it, which also gets the ordering right: the death trigger
    // goes on the stack above the ability and resolves before it (CR 603.3b).
    // Or it is exiled (D1398, `AbilityCost.exileInsteadOfSacrifice`), and does not die.
    next = ability.cost.exileInsteadOfSacrifice === true
      ? relocate(next, victim, 'exile', victim.owner, 'bottom')
      : sacrifice(next, [victim.id]);
    sacrificedName = name;
  }
  /*
    Ninjutsu's cost, paid now: the attacker goes back to its owner's hand (CR 702.49a).

    `removeFromCombat` as well as the move, and not because the move leaves it attacking — a
    permanent that leaves the battlefield is out of combat by rule — but because the attack it was
    making is the thing the effect below needs to read, and reading a stale entry is how a ninja
    would end up attacking nobody. So the attack is captured first, then dropped.
  */
  if (returned !== null) {
    returnedName = characteristicsOf(next, requireInstance(next, returned)).name;
    const attack = next.combat.attacks.find((a) => a.attacker === returned);
    ninjutsuTarget = attack === undefined
      ? null
      : { defender: attack.defender, ...(attack.planeswalker === undefined ? {} : { planeswalker: attack.planeswalker }) };
    next = removeFromCombat(moveToHand(next, [returned]), returned);
  }
  // Its counters as it goes (D1452), for an effect that counts them on a source now in a graveyard.
  const sourceCounters = ability.cost.sacrificeSelf ? { ...requireInstance(next, inst.id).counters } : null;
  // And its host (D1521), for "Sacrifice Carapace: Regenerate enchanted creature".
  const hostWas = ability.cost.sacrificeSelf || ability.cost.exileSelf || ability.cost.returnSelf === true
    ? requireInstance(next, inst.id).attachedTo ?? null : null;
  if (ability.cost.sacrificeSelf) next = sacrifice(next, [inst.id]);
  // The card discarded as a cost: gone before the ability is on the stack, and a discard like
  // any other, so `settle` raises it for madness and for anything watching discards.
  if (discarded !== null) {
    // Or put on top of its owner's library (D1994), which is not a discard.
    next = ability.cost.handToTop === true
      ? relocate(next, requireInstance(next, discarded), 'library', requireInstance(next, discarded).owner, 'top')
      : relocate(next, requireInstance(next, discarded), 'graveyard', requireInstance(next, discarded).owner, 'bottom');
  }
  // And the whole hand (D1331): Lion's Eye Diamond's cost, every card a discard.
  if (ability.cost.discardHand === true) {
    for (const card of listAt(next, zoneKey(action.by, 'hand'))) {
      next = relocate(next, requireInstance(next, card), 'graveyard', requireInstance(next, card).owner, 'bottom');
    }
  }
  // And a counted discard's (D1330), each a discard like the one above.
  for (const card of discardedMany) {
    next = relocate(next, requireInstance(next, card), 'graveyard', requireInstance(next, card).owner, 'bottom');
  }
  // Discarded as the cost is paid, so the card is in the graveyard while its own ability is still
  // on the stack (CR 702.29a) — which is why a cycling land can be cycled and then returned from
  // the graveyard by something else before the draw has even happened.
  if (ability.cost.discardSelf) next = relocate(next, requireInstance(next, inst.id), 'graveyard', inst.owner, 'bottom');
  if (ability.cost.exileSelfFromHand === true) next = relocate(next, requireInstance(next, inst.id), 'exile', inst.owner, 'bottom');
  // "Tap enchanted creature" (D1993): checked before anything was spent, tapped with the rest.
  if (tapAttachedHost !== null) next = withInstance(next, tapAttachedHost, { tapped: true });
  // And if that discard was cycling, say so (D567): the `discarded` list cannot tell a cycled card
  // from one thrown away by a Mind Rot, and "whenever you cycle a card" has to. See `cycled`.
  if (ability.cost.discardSelf && ability.cycling === true) {
    next = { ...next, cycled: [...(next.cycled ?? []), { card: inst.id, seat: action.by }] };
  }
  /*
    Embalm's cost, paid the same way and for a sharper reason: exiling the card as the ability is
    activated is what stops the same card being embalmed twice while the first ability is still on
    the stack. See `AbilityCost.exileSelf`. The instance survives the move, in exile, which is
    where the effect reads it from to build the token copy.
  */
  if (ability.cost.exileSelf) next = relocate(next, requireInstance(next, inst.id), 'exile', inst.owner, 'bottom');
  // Returned as the cost is paid (D615): chosen from the state after the mana, so a land tapped to
  // pay is the one that goes back, and the source last of all when it is part of the cost.
  if (ability.cost.returnToHand !== undefined) {
    for (const id of bouncePlan(next, action.by, ability.cost.returnToHand, inst.id) ?? []) {
      const card = next.instances[id];
      if (card !== undefined) next = relocate(next, card, 'hand', card.owner, 'bottom');
    }
  }
  if (ability.cost.returnSelf === true) {
    const self = next.instances[inst.id];
    if (self !== undefined && self.zone === 'battlefield') next = relocate(next, self, 'hand', self.owner, 'bottom');
  }
  // Blighted as the cost is paid (D1884).
  if (blighted !== null && ability.cost.blight !== undefined) next = addCounters(next, blighted, '-1/-1', ability.cost.blight);
  // Exiled as the cost is paid, before the ability is on the stack (D613).
  for (const id of exiledForCost) {
    const card = next.instances[id];
    if (card !== undefined && card.zone === 'graveyard') next = relocate(next, card, 'exile', card.owner, 'bottom');
  }

  if (ability.produces !== undefined) {
    // A mana ability resolves immediately and never uses the stack (CR 605.3a) — which is what
    // makes tapping a land in response to something work at all.
    // A counted ability's mana is read now, before anything moves (D662): Gaea's Cradle.
    const counted = producedBy(state, ability, inst.id, action.by, xPaid ?? 0, sacrificedStats ?? undefined);
    // A combination's colours (D2250), named now: spread over what the hand's costs print.
    const made = ability.combination === true
      ? combinationColours(state, action.by, ability.produces ?? [], counted.length) : counted;
    const only = ability.spendOnly;
    // Doubled or tripled by a Mana Reflection or a Nyxbloom Ancient (D1426), on a {T} ability.
    const times = ability.cost.tap ? tapManaMultiplier(state, inst.id) : 1;
    for (const type of made) {
      next = only === undefined ? addToPool(next, action.by, type, times) : addBoundMana(next, action.by, type, times, only.words);
    }
    // A Wild Growth on it, a Crypt Ghast beside it (D1088): read before the tap, as the mana is.
    if (ability.cost.tap) for (const type of tapManaExtras(state, inst.id)) next = addToPool(next, action.by, type, 1);
    // Tapped for mana (D1915), for Manabarbs.
    if (ability.cost.tap) next = { ...next, tappedForMana: [...(next.tappedForMana ?? []), inst.id] };
    /*
      A Fertile Ground (D1515): one mana of any colour. A tap pressed by hand names only its own
      row, so the colour is the one it made when that is a colour, else the colour the hand's costs
      print most. The payment planner picks it freely.
    */
    const anyExtra = ability.cost.tap ? tapManaAnyExtras(state, inst.id) : 0;
    if (anyExtra > 0) next = addToPool(next, action.by, anyColourFor(state, action.by, made), anyExtra);
    // A Mana Flare (D1106): one more of the first mana the tap made, per Flare.
    if (ability.cost.tap && made.length > 0) next = addToPool(next, action.by, made[0]!, tapManaEchoes(state, inst.id));
    /*
      **A mana ability may do more than make mana** (CR 605.1a), and until D497 this branch ran the
      mana and returned, so an `effect` beside `produces` was silently dropped. Nothing in the pool
      had one, which is why it went unnoticed: the pain lands are the first cards to need it, and
      their second sentence — `Adarkar Wastes deals 1 damage to you.` — is part of this ability's
      effect rather than a trigger or a cost. See `ManaLine.damage` in `fromCardData.ts` for the
      three-way distinction, which the pool's own City of Brass and Mana Confluence are the other
      two thirds of.

      Before `settle`, so a player who taps a pain land on one life dies to the state-based action
      in the same breath — which is the rule, and the thing a cost would have refused to let them do.
    */
    if (ability.effect !== undefined) {
      next = ability.effect({
        state: next, source: inst.id, controller: action.by, targets: [], x: 0, decisions: [], kicked: false,
      });
    }
    next = settle(next, state);
    return {
      state: next,
      message: `${seatName(state, action.by)} taps ${ch.name} for ${made.length === 0 ? 'nothing' : made.join('')}`,
      data: { card: inst.id, produced: [...made] },
    };
  }

  /*
    The **host** is the source and the grantor rides in `grantedBy` (CR 113.6): the ability belongs
    to the permanent it was granted to, so "this creature" is the host, its controller is the
    host's, and the definition is still looked up on the card that printed it. The same arrangement
    a granted *trigger* has had since #230, and the reason `abilityOrTrigger` asks the object's kind
    before it picks which of the two tables to read.
  */
  next = pushAbility(next, inst.id, action.by, action.abilityIndex, chosen, 'activated',
    `${ch.name}: ${ability.description}${xPaid === undefined ? '' : ` (X=${xPaid})`}`,
    {
      ...(ninjutsuTarget === null ? {} : { enteringAttack: ninjutsuTarget }),
      ...(sacrificedStats === null ? {} : { sacrificed: sacrificedStats }),
      ...(sourceCounters === null ? {} : { sourceCounters }),
      ...(hostWas === null ? {} : { hostWas }),
      ...(tappedPower === null ? {} : { tappedPower }),
      ...(xPaid === undefined ? {} : { x: xPaid }),
    },
    action.grantedBy,
    // The face it was activated from, read before the costs were paid (D982).
    inst.defKey);
  // And the division, on the stack object the effect reads it from (D1378).
  if (action.division !== undefined && action.division.length > 0) {
    const pushed = next.stackOrder[next.stackOrder.length - 1]!;
    next = {
      ...next,
      stackObjects: { ...next.stackObjects, [pushed]: { ...next.stackObjects[pushed]!, division: [...action.division] } },
    };
  }
  // Ward triggers off an ability as readily as off a spell (CR 702.21b) — an Icy Manipulator aimed
  // at a warded creature is exactly the case the keyword is printed for. See `raiseTargeted`.
  next = raiseTargeted(next, next.stackOrder[next.stackOrder.length - 1]!);
  /*
    And the activation itself (D1917), for "whenever a player activates an ability that isn't a mana
    ability": a mana ability returned above, so this one is not. The source as it was activated,
    read before its costs moved it (`ch`, `inst`).
  */
  next = raise(next, {
    kind: 'ability-activated',
    sourceTypes: ch.typeLine.types.map((t) => t.toLowerCase()), sourceSubtypes: ch.typeLine.subtypes,
    fromBattlefield: inst.zone === 'battlefield', isLoyalty: ability.cost.loyalty !== undefined,
    // The ability just put on the stack (D2148), for "copy that ability".
    object: next.stackOrder[next.stackOrder.length - 1]!,
  // And the card whose ability it is (D2148), for "an ability of equipped creature".
  }, action.by, inst.id);
  next = resetPriority(settle(next, state), action.by);
  return {
    state: next,
    message: returned !== null
      ? `${seatName(state, action.by)} returns ${returnedName} to hand and activates ${ch.name}`
      : sacrificed !== null || sacrificedMany.length > 0
      ? `${seatName(state, action.by)} ${ability.cost.exileInsteadOfSacrifice === true ? 'exiles' : 'sacrifices'} ${sacrificedName} and activates ${ch.name}`
      : crewed.length > 0
        // Said as a count, because the creatures turning sideways are the cost a player is paying
        // and the log is where they read what just happened to their board.
        ? `${seatName(state, action.by)} taps ${crewed.length} to crew ${ch.name}`
        : `${seatName(state, action.by)} activates ${ch.name}`,
    data: {
      card: inst.id, ability: action.abilityIndex,
      ...(sacrificed === null ? {} : { sacrificed }),
      ...(sacrificedMany.length === 0 ? {} : { sacrificedMany: [...sacrificedMany] }),
      ...(returned === null ? {} : { returned }),
      ...(crewed.length === 0 ? {} : { crewed: [...crewed] }),
    },
  };
}

// ── Priority ─────────────────────────────────────────────────────────────────────────────────────

function pass(state: GameState, action: { by: SeatIndex }): Outcome {
  requireAutomated(state);
  if (state.pendingChoice !== null) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${state.pendingChoice.description} needs a target first`);
  }
  if (state.pendingDecision !== null) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${state.pendingDecision.prompt} must be answered first`);
  }
  if (state.pendingPayment !== null) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${state.pendingPayment.prompt} must be answered first`);
  }
  if (state.pendingDredge !== null) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${state.pendingDredge.prompt} must be answered first`);
  }
  /*
    Declining an offered cast, which is the one thing a pass means that is not passing (CR 702.85a).

    Answered here rather than by an action of its own because that is what the gesture already is:
    "you may cast it" has two answers, the table draws a button for the second one on every other
    turn of the game, and a seat holding no priority has nothing else a pass could mean. The pile
    goes to the bottom exactly as it would have if the cast had happened — declining costs the
    cards, not the shuffle — and the table carries on from where the resolution left it.

    Refused for anybody else: an offer stops the whole table, so a seat that is not the one
    deciding is not passing anything either.

    **Where the card goes is the offer's to say.** A declined cascade hit is already where it
    belongs and goes to the bottom of the library with the rest of its pile; a declined madness card
    finishes the move the replacement interrupted and goes to the graveyard it was being discarded
    to (CR 702.35a). Neither is a choice the player makes after declining, which is why it is a
    field on the offer rather than a second question.
  */
  const offer = state.pendingOfferedCast;
  if (offer !== null) {
    if (offer.seat !== action.by) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${offer.prompt} must be answered first`);
    }
    const name = state.cardDefs[state.instances[offer.card]?.defKey ?? '']?.name ?? 'it';
    let next: GameState = { ...state, pendingOfferedCast: null };
    if (offer.stays === true) {
      /*
        Miracle: the card is in the hand it was just drawn into, and declining is not a move at all
        — you may still cast it later for its printed cost (CR 702.94a). There is no pile either,
        so there is nothing to do but clear the offer. See `pendingOfferedCast.stays`.
      */
      next = bottomPile(next, offer.bottom ?? []);
    } else if (offer.toGraveyard === true) {
      const card = next.instances[offer.card];
      if (card !== undefined) next = relocate(next, card, 'graveyard', card.owner, 'bottom');
      next = bottomPile(next, offer.bottom ?? []);
    } else if (offer.toHand === true) {
      // Discover (D1043): a hit not cast goes to its owner's hand.
      const card = next.instances[offer.card];
      if (card !== undefined) next = relocate(next, card, 'hand', card.owner, 'bottom');
      next = bottomPile(next, offer.bottom ?? []);
    } else {
      next = bottomPile(next, [offer.card, ...(offer.bottom ?? [])]);
    }
    // And what the card says happens if it is not cast (D1919).
    next = declinedOffer(next, offer.seat, offer.source, offer.ifDeclined);
    return {
      state: resetPriority(settle(next, state)),
      message: `${seatName(state, action.by)} declines to cast ${name}`,
      data: {
        declined: offer.card,
        ...(offer.stays === true
          ? { kept: true }
          : offer.toGraveyard === true
          ? { toGraveyard: true }
          : offer.toHand === true
          ? { toHand: true }
          : { bottomed: (offer.bottom ?? []).length + 1 }),
      },
    };
  }
  const owed = pendingDeclaration(state);
  if (owed !== null) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${owed.kind} must be declared before anyone passes`);
  }
  requirePriority(state, action.by);
  const passed = state.passed.includes(action.by) ? state.passed : [...state.passed, action.by];
  const everyone = aliveSeats(state);
  const allPassed = everyone.every((seat) => passed.includes(seat));

  if (!allPassed) {
    const nextSeat = everyone.find((s) => !passed.includes(s)) ?? action.by;
    return {
      state: { ...state, passed, priority: nextSeat },
      message: `${seatName(state, action.by)} passes`,
      data: { to: nextSeat },
    };
  }

  // Everybody passed: the top of the stack resolves, or the step ends.
  if (state.stackOrder.length > 0) {
    const before = state;
    const resolved = resolveTop({ ...state, passed: [] });
    // A resolution that stopped to ask a question is not over, and nobody gets priority back in
    // the middle of one — the spell is still on the stack and the answer continues it.
    const suspended = resolved.state.pendingDecision !== null;
    const next = suspended ? settle(resolved.state, before) : resetPriority(settle(resolved.state, before));
    return { state: next, message: resolved.message, data: { resolved: !suspended } };
  }
  const before = state;
  // Everybody passing on an empty stack ends the step — and for a cleanup step that held priority,
  // "ends" means it is run again rather than left (CR 514.3a).
  const advanced = state.step === 'cleanup'
    ? finishCleanup({ ...state, passed: [] })
    : advanceStep({ ...state, passed: [] });
  const next = settle(advanced, before);
  return {
    state: next,
    message: `— ${next.step === 'untap' ? `turn ${next.turn}, ${seatName(next, next.activeSeat)}` : stepLabel(next.step)} —`,
    data: { step: next.step, turn: next.turn },
  };
}

const stepLabel = (step: string): string => step.replace(/-/g, ' ');

// ── Combat ───────────────────────────────────────────────────────────────────────────────────────

/** A card's printed name, by instance id, for the log lines that have to say what fought what. */
const cardName = (state: GameState, id: string): string => {
  const inst = state.instances[id];
  return inst === undefined ? 'a creature' : state.cardDefs[inst.defKey]?.name ?? 'a creature';
};

/**
 * Myriad's copies: one per opponent this attack was **not** aimed at (CR 702.111a).
 *
 * "Whenever this creature attacks, for each opponent other than the defending player, you may
 * create a token that's a copy of this creature that's tapped and attacking that player." Three
 * primitives this engine already had, composed for the first time: `copyAsToken` makes a token of
 * a nontoken's printed card, `enterAttacking` puts a permanent into a combat already in progress,
 * and a counter on the token remembers to exile it at end of combat.
 *
 * **A keyword a duel cannot show.** With one opponent there is never an opponent other than the
 * defending player, so this returns the state it was given and the card is a plain Equipment. Its
 * whole value is a fact about the number of people at the table, which is why nothing in this pool
 * had it until the pod did.
 *
 * Three details that are the rules rather than choices:
 *
 * - **Each copy attacks a different player**, and only players. The real card offers "or a
 *   planeswalker they control" and this does not, because the choice would need a question asked
 *   at declaration time and the engine asks questions while resolving. Attacking the player is the
 *   printed default and the one a card without the choice still reads correctly.
 * - **Eliminated seats are not opponents** (CR 800.4a). A pod down to two players makes one copy,
 *   not three, and that falls out of asking the seats rather than counting them at the start.
 * - **The token is a copy of the printed card** (CR 707.2), so a Bonesplitter on the original does
 *   not arm the copies and neither does the Blade that granted the keyword. That is also what
 *   stops the copies from having myriad themselves in any way that matters — they are not
 *   declared, so the keyword never fires for them.
 *
 * **What is deliberately not here is the "may".** The printed text is a choice and the engine takes
 * the copies every time, for the reason the planeswalker clause is missing: there is nowhere to ask.
 * In a duel that is exactly right (there is nothing to decline). In a pod it is a real deviation
 * and it cuts against this project's own politics work — a free body attacking a player you had
 * been leaving alone is precisely what `spared you N` was built to make visible, and myriad spends
 * that goodwill without asking. Written down rather than smoothed over, and the pod instrument is
 * what says whether the copies are even worth it.
 */
function myriadCopies(
  state: GameState, attacker: SeatIndex,
): { readonly state: GameState; readonly made: readonly MyriadCopy[] } {
  let next = state;
  const made: MyriadCopy[] = [];
  // Read off the declaration as it stands, because the loop below appends to it: a snapshot, or
  // the copies would make copies of the copies.
  const declared = [...next.combat.attacks];
  for (const attack of declared) {
    const inst = next.instances[attack.attacker];
    if (inst === undefined || inst.zone !== 'battlefield') continue;
    if (!characteristicsOf(next, inst).keywords.has('myriad')) continue;
    for (const seat of next.seats) {
      if (seat.index === attacker || seat.eliminated) continue;
      if (seat.index === attack.defender) continue;
      const before = next;
      next = copiesAttacking(next, attacker, attack.attacker, seat.index);
      // Recorded only when one was actually made, so a copy the engine could not create — a card
      // definition it cannot read — does not get announced as though it had been.
      if (next !== before) {
        made.push({ of: cardName(before, attack.attacker), defender: seat.index });
      }
    }
  }
  return { state: next, made };
}

/** One copy myriad made, for the line the table reads. See the message in `declareAttackers`. */
interface MyriadCopy {
  readonly of: string;
  readonly defender: SeatIndex;
}

/**
 * "— myriad: Serra Angel also attacks B and C", or nothing at all.
 *
 * Grouped by the creature that made them rather than one clause per copy, because that is the
 * shape of what happened: one attack with one creature, and the keyword put a body in front of
 * everybody else. Two cards with myriad in the same declaration therefore read as two clauses,
 * which is also right.
 *
 * Read off the state **after** the copies were made, which is the one subtlety: the seats are
 * named from `next`, and a seat eliminated by this very declaration cannot be among them because
 * `myriadCopies` skipped it.
 */
function myriadLine(state: GameState, made: readonly MyriadCopy[]): string {
  if (made.length === 0) return '';
  const byCard = new Map<string, SeatIndex[]>();
  for (const copy of made) {
    byCard.set(copy.of, [...(byCard.get(copy.of) ?? []), copy.defender]);
  }
  const clauses = [...byCard.entries()].map(([name, seats]) => {
    const names = seats.map((seat) => seatName(state, seat));
    const people = names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
    return `${name} also attacks ${people}`;
  });
  return ` — myriad: ${clauses.join('; ')}`;
}

/** One myriad token, made and marked. Split out so the loop above reads as the rule it is. */
function copiesAttacking(
  state: GameState, controller: SeatIndex, original: string, defender: SeatIndex,
): GameState {
  const inst = state.instances[original];
  if (inst === undefined) return state;
  const def = state.cardDefs[inst.defKey];
  if (def === undefined) return state;
  const { state: withToken, created } = addTokens(state, controller, def, 1);
  const id = created[0];
  if (id === undefined) return state;
  // Marked before it is put into combat, so a state read at any point after this says what the
  // token is for. See `MYRIAD`.
  const marked = addCounters(withToken, id, MYRIAD, 1);
  return enterAttacking(marked, id, controller, { defender });
}

function declareAttackers(state: GameState, action: AutoAttackAction): Outcome {
  requireAutomated(state);
  if (state.step !== 'declare-attackers') throw new EngineError('RULE_NOT_APPLICABLE', 'it is not the declare attackers step');
  if (state.activeSeat !== action.by) throw new EngineError('FORBIDDEN', 'only the attacking player declares attackers');
  if (state.combat.attackersDeclared) throw new EngineError('RULE_NOT_APPLICABLE', 'attackers have already been declared');

  const seen = new Set<string>();
  const attacks: CombatAttack[] = [];
  for (const entry of action.attackers) {
    if (seen.has(entry.attacker)) throw new EngineError('RULE_NOT_APPLICABLE', 'a creature can only attack once');
    seen.add(entry.attacker);
    const issue = canAttack(state, entry.attacker, action.by);
    if (issue !== null) throw new EngineError('RULE_NOT_APPLICABLE', issue.reason);
    assertSeatIndex(state, entry.defender, 'defender');
    if (entry.defender === action.by) throw new EngineError('RULE_NOT_APPLICABLE', 'you cannot attack yourself');
    // Goad: the creature has to attack, and it has to attack somebody else (CR 701.38a). Checked
    // per attack rather than with the requirement below, because this one is about the aim.
    const aim = attackAimIssue(state, entry.attacker, action.by, entry.defender);
    if (aim !== null) throw new EngineError('RULE_NOT_APPLICABLE', aim.reason);
    // A planeswalker is attacked instead of its controller (CR 506.2), so the seat still says
    // who declares blockers and the planeswalker says where the damage goes. It has to be a
    // planeswalker, and it has to be *theirs* — attacking your own is not a thing, and nor is
    // naming one that is not on the battlefield.
    if (entry.planeswalker !== undefined) {
      const walker = state.instances[entry.planeswalker];
      const ok = walker !== undefined && walker.zone === 'battlefield' && walker.zoneSeat === entry.defender
        && hasType(characteristicsOf(state, walker).typeLine, 'planeswalker');
      if (!ok) throw new EngineError('RULE_NOT_APPLICABLE', 'that is not a planeswalker you can attack');
    }
    attacks.push({
      attacker: entry.attacker, defender: entry.defender, blockers: [],
      attackerSeq: state.instances[entry.attacker]?.objectSeq ?? 0,
      ...(entry.planeswalker === undefined ? {} : { planeswalker: entry.planeswalker }),
    });
  }

  /*
    And whatever had to go, went (CR 508.1d).

    Checked after the declaration is built rather than per creature, because that is the shape of
    the rule: a requirement is about the list, not about the card. A creature that could not have
    attacked — tapped, summoning-sick, Pacified — is not in `forcedAttackers` at all, and in a pod
    with nobody left to attack neither is anything else.
  */
  /*
    A creature that must attack need not when attacking costs something (CR 508.1d): one whose every
    legal defender charges an attack tax (D780) is not owed.
  */
  // "Can't attack alone" (D1128, CR 506.5): a lone attacker that says so is not a legal declaration.
  const lone = aloneIssue(state, action.attackers.map((entry) => entry.attacker), 'attack');
  if (lone !== null) throw new EngineError('RULE_NOT_APPLICABLE', lone);
  // Silent Arbiter, Crawlspace (D1412): a limit on how many attack.
  const capped = attackLimitIssue(state, action.attackers);
  if (capped !== null) throw new EngineError('RULE_NOT_APPLICABLE', capped);
  const owed = forcedAttackers(state, action.by).filter((id) => !seen.has(id)
    // Not owed when attacking would break a limit (CR 508.1d).
    && legalDefenders(state, id, action.by).some((defender) => attackLimitIssue(state, [...action.attackers, { attacker: id, defender }]) === null)
    && legalDefenders(state, id, action.by).some((defender) => attackTaxFor(state, [{ defender }]) === 0)
    // And one that could only have attacked alone was not able to (D1128).
    && !(seen.size === 0 && aloneIssue(state, [id], 'attack') !== null));
  if (owed.length > 0 && state.seats.some((s) => s.index !== action.by && !s.eliminated)) {
    throw new EngineError(
      'RULE_NOT_APPLICABLE',
      `${cardName(state, owed[0]!)} attacks each combat if able`,
    );
  }

  /*
    And whose word this breaks (see `GameState.pacts`).

    Read before the declaration is applied and recorded with it, because a broken deal is part of
    the same event as the attack that broke it. Nothing above this line consulted a pact: every
    check that could refuse an attack has already run, and an attack that breaks a promise is
    legal. All that happens is that the table finds out.
  */
  const broken = pactsBrokenBy(state, action.by, attacks.map((a) => a.defender));

  /*
    And who this declaration **left alone**, which is the other half of a pod's politics
    (see `Seat.spared`).

    Read from `state` rather than from `next`, and that is not a style choice: `tapAttackers` below
    taps every attacker, and a tapped creature has no legal defenders at all — so computed a few
    lines later this is empty every time. The question is whose board could have come at a seat at
    the moment the attack was declared.

    Power rather than a count, so it reads against `damageFrom` in the same unit, and keyed by the
    **declaring** seat the way that field is keyed by the dealing one. A seat that was not a legal
    defender for a creature is not spared by it: that is the whole distinction the field exists for.
  */
  const sparedBy: Record<string, number> = {};
  for (const attack of attacks) {
    const power = characteristicsOf(state, state.instances[attack.attacker]!).power;
    if (power <= 0) continue;
    for (const defender of legalDefenders(state, attack.attacker, action.by)) {
      if (defender === attack.defender) continue;
      sparedBy[String(defender)] = (sparedBy[String(defender)] ?? 0) + power;
    }
  }

  /*
    Propaganda and Ghostly Prison (D780, CR 508.1h): the declaration's cost, paid by the attacking
    player before anything is tapped for the attack, and never with the attackers' own mana.
    Unpayable, the declaration is refused and nothing is spent.
  */
  let paidFor = state;
  const tax = attackTaxFor(state, attacks);
  if (tax > 0) {
    // In mana text (D1509): Norn's Annex's {W/P} is paid with {W} or 2 life, as `payFrom` pays it.
    const taxText = attackTaxCostFor(state, attacks);
    try {
      paidFor = payFrom(state, action.by, taxText, 0, 0, undefined, undefined, new Set(attacks.map((a) => a.attacker))).state;
    } catch {
      throw new EngineError('RULE_NOT_APPLICABLE', `attacking there costs ${taxText}, and you cannot pay it`);
    }
  }

  let next: GameState = {
    ...paidFor,
    pacts: markPactsBroken(state.pacts, broken),
    // Raid's fact (D564): how many creatures this seat has declared as attackers this turn. A
    // declaration of nothing is not an attack, so an empty list leaves the record alone.
    ...(attacks.length === 0 ? {} : {
      attackedThisTurn: {
        ...(state.attackedThisTurn ?? {}),
        [String(action.by)]: (state.attackedThisTurn?.[String(action.by)] ?? 0) + attacks.length,
      },
      // And which players (D1589), for "the number of opponents you attacked this turn".
      playersAttackedThisTurn: {
        ...(state.playersAttackedThisTurn ?? {}),
        [String(action.by)]: [...new Set([...(state.playersAttackedThisTurn?.[String(action.by)] ?? []), ...attacks.map((a) => a.defender)])],
      },
      // And which creatures (D726), for "untap all creatures that attacked this turn".
      attackersThisTurn: [
        ...(state.attackersThisTurn ?? []),
        ...attacks.map((a) => `${a.attacker}#${state.instances[a.attacker]?.objectSeq ?? 0}`),
      ],
    }),
    seats: paidFor.seats.map((seat) => {
      const spared = sparedBy[String(seat.index)];
      if (spared === undefined) return seat;
      return {
        ...seat,
        // Defaulted rather than trusted: a game stored before this field existed comes back
        // without it, which is the convention `autoPassFor` set for every field added since.
        spared: {
          ...(seat.spared ?? {}),
          [String(action.by)]: (seat.spared?.[String(action.by)] ?? 0) + spared,
        },
      };
    }),
    combat: {
      /*
        And a creature already attacking (D1724): put onto the battlefield tapped and attacking at
        the beginning of combat (Arclight Phoenix), it was never declared (CR 508.4) and is still
        attacking when the others are. Dropped here, it was out of the combat it had just joined.
      */
      attacks: [...state.combat.attacks.filter((a) => state.instances[a.attacker]?.zone === 'battlefield'), ...attacks],
      firstStrikeDealt: false, attackersDeclared: true, blockersDeclaredBy: [],
      damageOrdered: false,
      // Pack tactics (D2123): the declared attackers' total power, as declared.
      declaredPower: attacks.reduce((sum, a) => {
        const inst = state.instances[a.attacker];
        return sum + (inst === undefined ? 0 : Math.max(0, characteristicsOf(state, inst).power));
      }, 0),
    },
  };
  next = tapAttackers(next, next.combat);
  /*
    Myriad, which is the only keyword in this engine that adds attackers to the combat it is in
    (CR 702.111a).

    Run **after** `tapAttackers` and after everything above it, and the order is the whole of the
    rules here. Every record this function keeps is about the *declaration* — which attacks were
    declared, whose promises that broke, whose board was left alone, how many creatures and how
    many people were in it — and a myriad token was never declared as an attacker (CR 508.4). So it
    breaks no pact, changes no sparing tally, counts towards no battalion, and raises no `attacks`
    event. The last of those is not a nicety: a myriad token is a copy of a creature with myriad,
    and a copy that triggered would make copies of its own, forever.
  */
  const myriad = myriadCopies(next, action.by);
  next = myriad.state;
  /*
    One event per attack, carrying who declared it and what it is aimed at.

    What it is aimed at travels on the event because the trigger that wants it — "whenever a
    creature you control attacks, deal 1 damage to the player or planeswalker it's attacking" —
    resolves *after* the declaration, by which time the creature may be dead and the attack gone
    from combat. Looking it up then would be reading a board that no longer says so.
  */
  /*
    Training's and melee's facts about the declaration (D912), read here for `alone`'s reason: by the
    time the trigger resolves an attacker may be gone. Power is the live power as attackers are
    declared; "opponents you attacked" are the players attacked, not planeswalkers (CR 702.121a).
  */
  const powerOf = (id: string): number => {
    const inst = next.instances[id];
    return inst === undefined ? 0 : characteristicsOf(next, inst).power ?? 0;
  };
  const opponentsAttacked = new Set(attacks
    .filter((a) => a.planeswalker === undefined && a.defender !== action.by).map((a) => a.defender)).size;
  for (const attack of attacks) {
    next = raise(
      next,
      {
        kind: 'attacks',
        // No need to leave this attacker out: its power is never greater than its own.
        stronger: attacks.some((other) => powerOf(other.attacker) > powerOf(attack.attacker)),
        opponentsAttacked,
        subjectSeat: action.by,
        // Whether the attacker is a token (D1184), for "a nontoken creature you control attacks".
        subjectIsToken: next.instances[attack.attacker]?.isToken === true,
        // "Attacks alone": one creature in the whole declaration (CR 702.90b). Read here because
        // this is the only place that knows — by the time an exalted trigger resolves, a second
        // attacker could have been removed from combat and the board would say the same thing
        // either way.
        alone: attacks.length === 1,
        // And the size of it, for the cards that count rather than ask for one. Same reason:
        // by the time a battalion trigger resolves, two of the three attackers may be gone.
        declared: attacks.length,
        // Dethrone's question (D911), asked at the declaration as the trigger condition is
        // (CR 702.105a): a player, not a planeswalker, with no living player above them on life.
        mostLife: attack.planeswalker === undefined && next.seats.every((seat) => seat.eliminated
          || seat.life <= (next.seats[attack.defender]?.life ?? -Infinity)),
        attacked: {
          defender: attack.defender,
          ...(attack.planeswalker === undefined ? {} : { planeswalker: attack.planeswalker }),
        },
      },
      action.by,
      attack.attacker,
    );
  }
  /*
    And **one** event for the declaration itself, which is a different question from the attacks.

    "Whenever you attack" is about the declaration and fires once however many creatures were in it
    (CR 508.1); the loop above is about each creature. 92 legal corpus lines print it and 5 print the
    longer spelling of the same sentence, "Whenever one or more creatures you control attack" — and
    read off `attacks` either of them would fire an Adeline once per attacker (D442).

    Only when something was actually declared: a seat that attacks with nothing has not attacked,
    which is what "one or more" says out loud. After the loop rather than before it, because the two
    sets of triggers are simultaneous (CR 508.1) and within one player's batch the order on the
    stack is that player's own choice — so the engine picks one and this is it.

    Myriad is already excluded, for the reason `myriadCopies`' comment above gives: a myriad token
    was never declared as an attacker, so it is no more part of this declaration than it is part of
    battalion's count.
  */
  if (attacks.length > 0) {
    // Which seats it reached (D996), for "whenever an opponent attacks you [or a planeswalker you
    // control]": as players, and at all.
    next = raise(next, {
      kind: 'attack-declared', attackers: attacks.length,
      // Each attacker's subtypes as declared (D1261), for "one or more Dragons you control attack".
      attackerSubtypes: attacks.map((a) => {
        const attacker = next.instances[a.attacker];
        return attacker === undefined ? [] : characteristicsOf(next, attacker).typeLine.subtypes;
      }),
      playersAttacked: [...new Set(attacks.filter((a) => a.planeswalker === undefined).map((a) => a.defender))],
      seatsAttacked: [...new Set(attacks.map((a) => a.defender))],
      // The attackers themselves (D1700), and which went at a player, for "one or more legendary creatures you control attack".
      attackerIds: attacks.map((a) => a.attacker),
      attackerAtPlayer: attacks.map((a) => a.planeswalker === undefined),
      // And whom each was aimed at (D1863), for "attacks you with two or more creatures".
      attackerDefenders: attacks.map((a) => a.defender),
    }, action.by);
    // And once for each player attacked (D2204), with the attackers aimed at that player.
    for (const seat of [...new Set(attacks.filter((a) => a.planeswalker === undefined).map((a) => a.defender))]) {
      const at = attacks.filter((a) => a.planeswalker === undefined && a.defender === seat);
      next = raise(next, {
        kind: 'attack-declared', perPlayer: true, defender: seat, attackers: at.length,
        attackerSubtypes: at.map((a) => {
          const attacker = next.instances[a.attacker];
          return attacker === undefined ? [] : characteristicsOf(next, attacker).typeLine.subtypes;
        }),
        playersAttacked: [seat], seatsAttacked: [seat],
        attackerIds: at.map((a) => a.attacker), attackerAtPlayer: at.map(() => true), attackerDefenders: at.map(() => seat),
      }, action.by);
    }
  }
  next = resetPriority(settle(next, state));
  return {
    state: next,
    // Named, and aimed. "Attacks with 2 creature(s)" is true and useless: in a pod the question
    // a reader has is who is being attacked, and in a duel it is what with.
    message: (attacks.length === 0
      ? `${seatName(state, action.by)} attacks with nothing`
      : `${seatName(state, action.by)} attacks: ${attacks
          .map((a) => `${cardName(state, a.attacker)} at ${a.planeswalker === undefined
            ? seatName(state, a.defender)
            : cardName(state, a.planeswalker)}`)
          .join(', ')}`)
      // Said on the attack rather than in a line of its own, because it is not a second thing that
      // happened: breaking your word *is* this attack, read by a table that remembers the deal.
      + broken.map((p) => ` — breaking a deal: ${pactLine(state, p.from, p.to, p.kind)}`).join('')
      /*
        And myriad's copies, for the same reason and a sharper one: they are not a second thing that
        happened either, but unlike a broken promise they are **three more creatures on the board**
        that the declaration above does not mention. Without this line a player sends one attacker
        and watches two more appear with nothing anywhere saying where they came from, which is the
        complaint D42 and D65 are about — the log saying what was played rather than what happened.
      */
      + myriadLine(next, myriad.made),
    data: {
      attackers: attacks.map((a) => a.attacker),
      ...(broken.length === 0 ? {} : { brokePacts: broken.map((p) => p.id) }),
      ...(myriad.made.length === 0 ? {} : { myriad: myriad.made.length }),
    },
  };
}


/**
 * Whether these cards can each be given a different card type that it has (D1549): Atraxa's "for
 * each card type, … a card of that type". A small bipartite matching, cards to types, by augmenting
 * paths; an artifact creature stands for either of its types.
 */
function typesMatchEach(state: GameState, cards: readonly string[]): boolean {
  const TYPES = ['artifact', 'battle', 'creature', 'enchantment', 'instant', 'kindred', 'land', 'planeswalker', 'sorcery'];
  const typesOf = cards.map((id) => {
    const line = parseTypeLine(state.cardDefs[state.instances[id]?.defKey ?? '']?.typeLine);
    return TYPES.filter((t) => hasType(line, t));
  });
  const holder = new Map<string, number>();
  const place = (card: number, seen: Set<string>): boolean => {
    for (const type of typesOf[card]!) {
      if (seen.has(type)) continue;
      seen.add(type);
      const other = holder.get(type);
      if (other === undefined || place(other, seen)) { holder.set(type, card); return true; }
    }
    return false;
  };
  return typesOf.every((_types, card) => place(card, new Set()));
}

/**
 * What an attack is aimed at, as the block events carry it (D1539): "Whenever ~ becomes blocked,
 * defending player discards a card" reads the seat off it, as an attack trigger reads its own.
 */
const attackedOf = (attack: { readonly defender: SeatIndex; readonly planeswalker?: string }): AttackedTarget => ({
  defender: attack.defender,
  ...(attack.planeswalker === undefined ? {} : { planeswalker: attack.planeswalker }),
});
const attackedFor = (state: GameState, attacker: string): { attacked?: AttackedTarget } => {
  const attack = state.combat.attacks.find((a) => a.attacker === attacker);
  return attack === undefined ? {} : { attacked: attackedOf(attack) };
};

function declareBlockers(state: GameState, action: AutoBlockAction): Outcome {
  requireAutomated(state);
  if (state.step !== 'declare-blockers') throw new EngineError('RULE_NOT_APPLICABLE', 'it is not the declare blockers step');
  if (state.activeSeat === action.by) throw new EngineError('FORBIDDEN', 'the attacking player does not block');
  if (state.combat.blockersDeclaredBy.includes(action.by)) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'you have already declared blockers');
  }
  if (!state.combat.attacks.some((a) => a.defender === action.by)) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'nothing is attacking you');
  }

  const assigned = new Map<string, string[]>();
  const used = new Map<string, number>();
  for (const entry of action.blocks) {
    // One attacker each, or more for a creature that "can block an additional creature" (D942).
    const blocks = used.get(entry.blocker) ?? 0;
    if (blocks > 0) {
      const blocker = state.instances[entry.blocker];
      const extra = blocker === undefined ? 0 : characteristicsOf(state, blocker).extraBlocks;
      if (blocks > extra) {
        throw new EngineError('RULE_NOT_APPLICABLE', extra === 0
          ? 'a creature can only block one attacker'
          : `${characteristicsOf(state, blocker!).name} can block only ${extra + 1} creatures`);
      }
      if (assigned.get(entry.attacker)?.includes(entry.blocker) === true) {
        throw new EngineError('RULE_NOT_APPLICABLE', 'a creature blocks an attacker once');
      }
    }
    const attack = state.combat.attacks.find((a) => a.attacker === entry.attacker);
    if (attack === undefined) throw new EngineError('RULE_NOT_APPLICABLE', 'that creature is not attacking');
    if (attack.defender !== action.by) throw new EngineError('RULE_NOT_APPLICABLE', 'that attack is not aimed at you');
    const issue = canBlock(state, entry.blocker, entry.attacker, action.by);
    if (issue !== null) throw new EngineError('RULE_NOT_APPLICABLE', issue.reason);
    used.set(entry.blocker, blocks + 1);
    assigned.set(entry.attacker, [...(assigned.get(entry.attacker) ?? []), entry.blocker]);
  }

  // Only this seat's own attacks are rewritten: in a pod another defender may have blocked already,
  // and replacing every attack's blockers would throw their declaration away.
  const attacks = state.combat.attacks.map((a) => {
    if (a.defender !== action.by) return a;
    const blockers = assigned.get(a.attacker) ?? [];
    const blockerSeqs: Record<string, number> = {};
    for (const id of blockers) blockerSeqs[id] = state.instances[id]?.objectSeq ?? 0;
    return { ...a, blockers, ...(blockers.length === 0 ? {} : { blockerSeqs }) };
  });
  for (const attack of attacks) {
    if (attack.defender !== action.by) continue;
    if (!menaceSatisfied({ ...state, combat: { ...state.combat, attacks } }, attack)) {
      const name = characteristicsOf(state, requireInstance(state, attack.attacker)).name;
      const three = characteristicsOf(state, requireInstance(state, attack.attacker)).blockedByThree;
      throw new EngineError('RULE_NOT_APPLICABLE', three
        ? `${name} can't be blocked except by three or more creatures`
        : `${name} has menace and must be blocked by two or more creatures`);
    }
    if (!singleBlockSatisfied(state, attack)) {
      const name = characteristicsOf(state, requireInstance(state, attack.attacker)).name;
      throw new EngineError('RULE_NOT_APPLICABLE', `${name} can't be blocked by more than one creature`);
    }
  }
  // "Can't block alone" (D1128, CR 509.1b): a lone blocker that says so is not a legal declaration.
  const loneBlock = aloneIssue(state, action.blocks.map((entry) => entry.blocker), 'block');
  if (loneBlock !== null) throw new EngineError('RULE_NOT_APPLICABLE', loneBlock);
  // A limit on how many block (D1412), counted with the other defenders' blockers this combat.
  const blockCap = blockLimitIssue(state, action.by, action.blocks.map((entry) => entry.blocker));
  if (blockCap !== null) throw new EngineError('RULE_NOT_APPLICABLE', blockCap);
  // The blocking requirements (CR 509.1c, D913): Lure, provoke, "must be blocked if able". They
  // give way to a block limit already reached (CR 509.1c): one more blocker would break it.
  const atLimit = blockLimitIssue(state, action.by, [...action.blocks.map((entry) => entry.blocker), '\u0000another']) !== null;
  const required = atLimit ? null : blockRequirementIssue(state, action.by, action.blocks);
  if (required !== null) throw new EngineError('RULE_NOT_APPLICABLE', required.reason);

  let next: GameState = {
    ...state,
    combat: { ...state.combat, attacks, blockersDeclaredBy: [...state.combat.blockersDeclaredBy, action.by] },
  };
  /*
    One event per block, carrying which attacker it was against (CR 509.1a).

    The blocking creature is the subject and the attacker travels on the event, which is the
    opposite way round from how the card reads — "whenever ~ blocks a creature, **that creature**
    doesn't untap" — and the right way round for the engine: the subject is what `who: 'self'` is
    asked about, and the card whose trigger this is is the one that blocked. See the `blocks` event.
  */
  for (const attack of attacks) {
    if (attack.defender !== action.by) continue;
    for (const blocker of attack.blockers) {
      next = raise(
        next,
        {
          kind: 'blocks', subjectSeat: action.by, blocked: attack.attacker,
          // The attacker's live keywords (D998), for "blocks a creature with flying".
          blockedKeywords: [...characteristicsOf(next, requireInstance(next, attack.attacker)).keywords],
        },
        action.by,
        blocker,
      );
      /*
        And the same block from the attacker's side, once per blocker (CR 509.1h).

        Two events rather than one with a flag, because they are about different creatures: the
        subject of a block is the creature that blocked and the subject of becoming blocked is the
        creature that was attacking. A card with both halves — "whenever ~ blocks or becomes
        blocked by a creature" — carries two triggers and reads `c.blocked` in each, which is the
        other creature both times.
      */
      next = raise(
        next,
        { kind: 'becomes-blocked', subjectSeat: state.activeSeat, blocked: blocker, attacked: attackedOf(attack) },
        action.by,
        attack.attacker,
      );
    }
  }
  /*
    And the batched halves, once per creature rather than once per pair (D482).

    "Whenever ~ becomes blocked" fires once however many creatures blocked, and "whenever ~ blocks"
    once for a creature that blocked at all — which is a different count from the two events above
    and so a different event (CR 509.1a, CR 509.1h). 92 legal corpus lines are printed this way,
    and the per-pair events cannot stand in for them: three blockers would pay the effect three
    times.

    Raised after the per-pair loop and from sets, so a creature that blocked two attackers is one
    event and an attacker held by two blockers is one event. All of these trigger at the same point
    in the declaration, so the order between the two kinds is not something a card can observe.
  */
  const blockedOnce = new Set<string>();
  const blockingOnce = new Set<string>();
  for (const attack of attacks) {
    if (attack.defender !== action.by) continue;
    if (attack.blockers.length === 0) continue;
    blockedOnce.add(attack.attacker);
    for (const blocker of attack.blockers) blockingOnce.add(blocker);
  }
  for (const blocker of blockingOnce) {
    next = raise(
      next,
      { kind: 'blocking-creature', subjectSeat: action.by },
      action.by,
      blocker,
    );
  }
  for (const attacker of blockedOnce) {
    next = raise(
      next,
      { kind: 'blocked-creature', subjectSeat: state.activeSeat, ...attackedFor(state, attacker) },
      action.by,
      attacker,
    );
  }
  /*
    And "attacks and isn't blocked", which can only be asked once every defender has spoken.

    Guarded inside `raiseUnblockedAttacks` rather than here, because this is not the only way a
    seat comes to have declared: a defender with nothing that could legally block is declared for
    by the step itself, and that path has to raise the same events. What the guard is *not* is
    "`pendingDeclaration` returns null" — in a pod that is also waiting on the attacking player's
    damage assignment order (CR 509.2), and an unblocked attacker is unblocked whether or not
    somebody owes an order for a different attack. The real sequence puts these triggers on the
    stack after the order is settled (CR 509.4), which is unobservable here: priority does not
    return while the order is owed, so nothing can resolve or respond in between either way.
  */
  next = raiseUnblockedAttacks(next);
  /*
    Flanking's penalty (CR 702.25a), which is not a trigger in this engine for the reason
    `flankingPenalties` and `KEYWORDS` both state: the rule has to ask a blocker whether it has
    flanking, and only a keyword can answer that.

    After the events and before priority returns, so a card watching the block sees the board as it
    was declared and the shrunken blocker is in place by the time anybody can act. Only this
    seat's combats, which is what keeps a pod's other declarations out of it.
  */
  next = flankingPenalties(next, attacks, action.by);
  // Priority only returns once every defender has declared.
  next = pendingDeclaration(next) === null ? resetPriority(settle(next, state)) : settle(next, state);
  const blocking = attacks.reduce((n, a) => n + (a.defender === action.by ? a.blockers.length : 0), 0);
  return {
    state: next,
    message: blocking === 0
      ? `${seatName(state, action.by)} does not block`
      : `${seatName(state, action.by)} blocks: ${attacks
          .filter((a) => a.defender === action.by && a.blockers.length > 0)
          .map((a) => `${a.blockers.map((b) => cardName(state, b)).join(' and ')} on ${cardName(state, a.attacker)}`)
          .join(', ')}`,
    data: { blockers: blocking },
  };
}

/**
 * The attacking player's damage assignment order (CR 509.2).
 *
 * Rewrites each attack's `blockers` into the order given, which is the order `dealCombatDamage`
 * already spends the attacker's power in — so the rule needed no new code in the damage step, only
 * somebody to ask. Before this the order was the order the blocks were *declared* in, which is the
 * defending player's: measured over 160 four-seat pods, 276 attacks were blocked by two or more
 * creatures, the order changed which of them died in 54, and in 32 of those the defender's order
 * cost the attacker a kill it could have had.
 *
 * Every owed order must be answered in the one action, and only the owed ones: an order for an
 * attack that did not need one is a client that has worked something out for itself, which is the
 * kind of disagreement `legalActions` exists to prevent.
 */
function orderDamage(state: GameState, action: AutoOrderAction): Outcome {
  requireAutomated(state);
  if (state.step !== 'declare-blockers') throw new EngineError('RULE_NOT_APPLICABLE', 'it is not the declare blockers step');
  if (state.activeSeat !== action.by) throw new EngineError('FORBIDDEN', 'only the attacking player orders the blockers');
  if (state.combat.damageOrdered) throw new EngineError('RULE_NOT_APPLICABLE', 'the damage order has already been set');
  const owed = damageOrdersOwed(state, action.by);
  if (owed.length === 0) throw new EngineError('RULE_NOT_APPLICABLE', 'no attack needs a damage order');

  const given = new Map(action.orders.map((entry) => [entry.attacker, entry.blockers]));
  if (given.size !== action.orders.length) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'one order per attacking creature');
  }
  for (const entry of owed) {
    const order = given.get(entry.attacker);
    if (order === undefined) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${cardName(state, entry.attacker)} still needs a damage order`);
    }
    // The same blockers, rearranged — not a different set, and not a short list that would leave
    // a blocker out of the damage it is owed.
    const want = [...entry.blockers].sort();
    const got = [...order].sort();
    if (want.length !== got.length || want.some((id, i) => id !== got[i])) {
      throw new EngineError('RULE_NOT_APPLICABLE', `that is not the creatures blocking ${cardName(state, entry.attacker)}`);
    }
  }
  for (const attacker of given.keys()) {
    if (!owed.some((entry) => entry.attacker === attacker)) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${cardName(state, attacker)} does not need a damage order`);
    }
  }
  // "As though it weren't blocked" only where it was offered (D770).
  const unblocked = new Set(action.orders.filter((entry) => entry.unblocked === true).map((entry) => entry.attacker));
  for (const attacker of unblocked) {
    if (owed.find((entry) => entry.attacker === attacker)?.mayGoUnblocked !== true) {
      throw new EngineError('RULE_NOT_APPLICABLE', `${cardName(state, attacker)} cannot assign its damage as though it weren't blocked`);
    }
  }

  const attacks = state.combat.attacks.map((attack) => {
    const order = given.get(attack.attacker);
    if (order === undefined) return attack;
    // Anything that has left combat keeps its place in the list: `dealCombatDamage` filters the
    // dead out itself, and dropping them here would lose the order if one came back.
    const rest = attack.blockers.filter((id) => !order.includes(id));
    return { ...attack, blockers: [...order, ...rest], ...(unblocked.has(attack.attacker) ? { asUnblocked: true as const } : {}) };
  });
  const next = resetPriority(settle({
    ...state,
    combat: { ...state.combat, attacks, damageOrdered: true },
  }, state));
  return {
    state: next,
    message: `${seatName(state, action.by)} assigns damage: ${owed
      .map((entry) => {
        const order = given.get(entry.attacker) ?? entry.blockers;
        if (unblocked.has(entry.attacker)) return `${cardName(state, entry.attacker)} as though it weren't blocked`;
        return `${cardName(state, entry.attacker)} to ${order.map((id) => cardName(state, id)).join(', then ')}`;
      })
      .join('; ')}`,
    data: { ordered: owed.length },
  };
}

// ── Discarding to hand size ──────────────────────────────────────────────────────────────────────

function discard(state: GameState, action: { by: SeatIndex; card: string }): Outcome {
  requireAutomated(state);
  const pending = state.pendingDiscard;
  if (pending === null) throw new EngineError('RULE_NOT_APPLICABLE', 'nothing to discard');
  if (pending.seat !== action.by) throw new EngineError('FORBIDDEN', 'it is not your discard');
  const inst = requireInstance(state, action.card);
  if (inst.zone !== 'hand' || inst.zoneSeat !== action.by) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'that card is not in your hand');
  }
  const name = characteristicsOf(state, inst).name;
  let next = relocate(state, inst, 'graveyard', inst.owner, 'bottom');
  const left = pending.count - 1;
  next = { ...next, pendingDiscard: left > 0 ? { seat: pending.seat, count: left } : null };
  /*
    The discard is announced **in the cleanup step it happened in**, before the turn is ended.

    This used to end the turn first and settle afterwards, so "whenever an opponent discards a
    card" went on the stack in the next player's turn and resolved in their upkeep — a Megrim's
    damage a step late, and an "until end of turn" pump from the discard lasting through a whole
    turn it had no business in. Nothing printed could reach it until D567 read the discard
    triggers, and the first row written for them walked straight into it.
  */
  next = settle(next, state);
  if (left > 0) {
    /*
      More is owed, so nobody may act yet. The discards are one event in the rules (CR 514.1) and
      the triggers follow all of them; here they are made a card at a time, and a trigger from the
      first is already on the stack. `resetPriority` withholds priority while a discard is pending,
      which is what keeps a Megrim from resolving between the first card and the second.
    */
    next = resetPriority(next);
  } else if (left === 0) {
    if (cleanupHolds(next)) {
      // CR 514.3a: something triggered, so the players get priority in this cleanup step and
      // another one follows when the stack is empty. See `finishCleanup`.
      next = resetPriority(next);
    } else {
      // Nothing did: the cleanup step finishes and the turn ends, as it always has.
      const quiet = next;
      next = settle(advanceStep(endTurnCleanup(quiet)), quiet);
    }
  }
  return {
    state: next,
    message: `${seatName(state, action.by)} discards ${name}`,
    data: { card: inst.id, remaining: left },
  };
}

// ── Opening hands ────────────────────────────────────────────────────────────────────────────────

/**
 * Settles on an opening hand, putting back one card for each mulligan taken.
 *
 * Which cards go back is a real decision and one of the most consequential in a game of Magic, so
 * the engine will not choose. A seat that never mulliganed owes nothing and keeps by sending this
 * with no cards — the point of doing that rather than nothing at all is that `auto:start` can then
 * tell "ready to play" from "still deciding".
 */
function keepHand(state: GameState, action: { by: SeatIndex; bottom?: readonly string[] }): Outcome {
  if (!state.started) throw new EngineError('NOT_STARTED', 'deal the table first');
  if (state.automated && !state.openingHands) throw new EngineError('ALREADY_STARTED', 'the game has already begun');
  const owed = bottomOwed(state, action.by);
  const chosen = action.bottom ?? [];
  if (chosen.length !== owed) {
    throw new EngineError('RULE_NOT_APPLICABLE',
      owed === 0
        ? 'you have not mulliganed, so nothing goes back'
        : `put exactly ${owed} card${owed === 1 ? '' : 's'} on the bottom`);
  }
  const seen = new Set<string>();
  let next = state;
  for (const id of chosen) {
    if (seen.has(id)) throw new EngineError('RULE_NOT_APPLICABLE', 'the same card cannot go back twice');
    seen.add(id);
    const inst = requireInstance(next, id);
    if (inst.zone !== 'hand' || inst.zoneSeat !== action.by) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'that card is not in your hand');
    }
    next = relocate(next, inst, 'library', action.by, 'bottom');
  }
  next = { ...next, kept: next.kept.includes(action.by) ? next.kept : [...next.kept, action.by] };
  const kept = owed === 0
    ? `${seatName(state, action.by)} keeps`
    : `${seatName(state, action.by)} keeps ${handOf(next, action.by).length} and puts ${owed} on the bottom`;

  // The last player to settle starts the game.
  if (next.openingHands && stillDeciding(next).length === 0) {
    next = beginFirstTurn(next);
    return {
      state: next,
      message: `${kept} — ${seatName(next, next.activeSeat)} begins turn ${next.turn}`,
      data: { seat: action.by, bottom: owed, step: next.step, turn: next.turn },
    };
  }
  return { state: next, message: kept, data: { seat: action.by, bottom: owed } };
}

/**
 * Walks into the first step that gives somebody priority, doing untap and upkeep on the way.
 *
 * Entering from the cleanup step is what runs the start-of-turn actions, and that roll advances
 * the active seat — so it starts from the seat *before* the first player, or the first player
 * never gets their turn.
 */
function beginFirstTurn(state: GameState): GameState {
  const first = state.activeSeat;
  /*
    The Leylines (D778, CR 103.6): after every player has kept, each player in turn order, starting
    with the first, puts the ones in their opening hand onto the battlefield.
  */
  let placed = state;
  const order = state.seats.map((_, i) => ((first + i) % state.seats.length) as SeatIndex);
  for (const seat of order) {
    if (placed.seats[seat]?.eliminated === true) continue;
    for (const id of listAt(placed, zoneKey(seat, 'hand'))) {
      const inst = placed.instances[id];
      if (inst === undefined || scriptForCard(placed.cardDefs[inst.defKey])?.beginsInPlay !== true) continue;
      placed = relocate(placed, inst, 'battlefield', seat, 'bottom');
    }
  }
  /*
    And the Chancellors (D1907): each card in a kept hand with an opening-hand reveal is revealed, and
    its trigger scheduled for the first upkeep of the game (or its owner's first). Revealed always:
    a reveal costs nothing but the information, and the card says what it does.
  */
  for (const seat of order) {
    if (placed.seats[seat]?.eliminated === true) continue;
    for (const id of listAt(placed, zoneKey(seat, 'hand'))) {
      const inst = placed.instances[id];
      const triggers = inst === undefined ? [] : scriptForCard(placed.cardDefs[inst.defKey])?.triggers ?? [];
      triggers.forEach((trigger, index) => {
        if (trigger.openingReveal === undefined) return;
        placed = scheduleDelayed(placed, {
          source: id, controller: seat, abilityIndex: index, step: 'upkeep',
          of: trigger.openingReveal === 'your-first-upkeep' ? 'you' : 'any',
          description: trigger.description,
        });
      });
    }
  }
  state = placed;
  let next = advanceStep({
    ...state, openingHands: false, step: 'cleanup', turn: state.turn - 1,
    activeSeat: prevAlive(state, first),
  });
  return settle(next, state);
}

// ── Choosing a trigger's targets ─────────────────────────────────────────────────────────────────

/**
 * Answers a triggered ability's request for targets.
 *
 * Checked with the same `checkTargets` a spell goes through, so a trigger cannot be pointed at
 * something a spell could not be — and once it is answered, play carries on from exactly where it
 * stopped, with the active player holding priority.
 */
function chooseTargets(state: GameState, action: { by: SeatIndex; targets: readonly Target[]; division?: readonly number[] }): Outcome {
  requireAutomated(state);
  const pending = state.pendingChoice;
  if (pending === null) throw new EngineError('RULE_NOT_APPLICABLE', 'nothing is waiting for a choice');
  if (pending.seat !== action.by) throw new EngineError('FORBIDDEN', 'it is not your choice to make');
  const object = state.stackObjects[pending.stackId];
  if (object === undefined) throw new EngineError('RULE_NOT_APPLICABLE', 'that ability is no longer on the stack');

  // `scriptForCard`, so a compiled card's trigger can be answered at all (D485).
  const specs = abilityTargetSpecs(state, object, scriptForCard);
  /*
    A trigger whose targets have all gone before it was aimed (D750) is removed, as one with no
    legal target is as it triggers (CR 603.3d): a Schema Thief's "target artifact that player
    controls" after that player left the game, and with them the attack. Refusing every answer
    instead left the table waiting on a choice nobody could make — sweep seed 59203.
  */
  const unaimable = specs.some((spec) => legalTargets(state, spec, action.by, object.source).length
    < (spec.optional === true ? spec.min ?? 0 : 1));
  if (unaimable) {
    const objects = { ...state.stackObjects };
    delete objects[object.id];
    const removed: GameState = {
      ...state,
      stackObjects: objects,
      stackOrder: state.stackOrder.filter((id) => id !== object.id),
      pendingChoice: null,
    };
    const waiting = nextTargetQuestion(removed, pending);
    return {
      state: waiting === null ? resetPriority(settle(removed, state)) : { ...removed, pendingChoice: waiting, priority: null, passed: [] },
      message: `${object.description} has no legal target left and is removed`,
      data: { ability: object.id, targets: 0 },
    };
  }
  const check = checkTargets(state, specs, action.targets, action.by, object.source);
  if (!check.ok) throw new EngineError('RULE_NOT_APPLICABLE', check.reason ?? 'illegal targets');
  // And a trigger that divides something (D1378): the division comes with the targets (CR 603.3d).
  const divided = checkDivision(specs, action.targets, action.division);
  if (!divided.ok) throw new EngineError('RULE_NOT_APPLICABLE', divided.reason ?? 'that division does not add up');

  let next: GameState = {
    ...state,
    stackObjects: {
      ...state.stackObjects,
      [object.id]: {
        ...object,
        targets: [...action.targets],
        targetSeqs: targetSeqsFor(state, action.targets),
        ...(action.division === undefined || action.division.length === 0 ? {} : { division: [...action.division] }),
      },
    },
    pendingChoice: null,
  };
  // The ability has its targets now, which is the moment ward's event happens for a trigger the
  // engine could not aim on its own. See `raiseTargeted`.
  next = raiseTargeted(next, object.id);
  // Another trigger put on the stack with this one still waiting for its targets (D1099): ask now.
  const waiting = nextTargetQuestion(next, pending);
  next = waiting === null ? resetPriority(settle(next, state)) : { ...next, pendingChoice: waiting, priority: null, passed: [] };
  return {
    state: next,
    message: `${seatName(state, action.by)} aims ${object.description}`,
    data: { ability: object.id, targets: action.targets.length },
  };
}

/**
 * Answers a ward: pay the cost, or let the spell or ability be countered (CR 702.21b).
 *
 * The one question in this engine asked of a player because of somebody else's permanent, which is
 * why the authorisation check here is `pending.seat !== action.by` written out rather than
 * `assertMayActFor`: the host may drive a seat's own decisions, and this is not one of them — it
 * belongs to whoever did the targeting, and nobody else gets to answer it for them. The same
 * reasoning as a deal offered to another player.
 *
 * Declining is a real answer. A player who would rather keep the mana says so and the spell is
 * countered, which is the whole point of ward being a cost rather than hexproof: the removal is
 * still answered, but it cost the warded creature's controller nothing and the attacker a card.
 *
 * `payFrom` taps for the shortfall, so the answer really is one button. By the time it arrives
 * `settlePayment` has already ruled out the case where the cost cannot be met at all, so a refusal
 * here means the state moved underneath the table rather than that the player is short.
 */
function payWard(
  state: GameState, action: { by: SeatIndex; pay: boolean; discarded?: readonly string[]; sacrificed?: readonly string[] },
): Outcome {
  requireAutomated(state);
  const pending = state.pendingPayment;
  if (pending === null) throw new EngineError('RULE_NOT_APPLICABLE', 'nothing is waiting to be paid');
  if (pending.seat !== action.by) throw new EngineError('FORBIDDEN', 'that payment is not yours to make');
  if (typeof action.pay !== 'boolean') throw new EngineError('INVALID_ACTION', 'say whether you are paying');
  const warded = state.cardDefs[state.instances[pending.source]?.defKey ?? '']?.name ?? 'a ward';
  const object = state.stackObjects[pending.counters];
  const spell = object?.description ?? 'it';

  const words = paymentWords(pending);
  // The cards, for a discard (D1327): exactly that many, all different, all in the payer's hand.
  const owed = pending.discard ?? 0;
  const thrown = action.pay && owed > 0 ? [...new Set(action.discarded ?? [])] : [];
  if (action.pay && owed > 0) {
    const hand = listAt(state, zoneKey(action.by, 'hand'));
    if (thrown.length !== owed || (action.discarded ?? []).length !== owed || !thrown.every((id) => hand.includes(id))) {
      throw new EngineError('RULE_NOT_APPLICABLE', owed === 1 ? 'choose a card in your hand to discard' : `choose ${owed} cards in your hand to discard`);
    }
  } else if ((action.discarded ?? []).length > 0) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'this payment discards nothing');
  }
  // The permanents, for a sacrifice (D1476): exactly that many, all different, each one that can pay.
  const asked = pending.sacrifice;
  const given = action.sacrificed ?? [];
  if (action.pay && asked !== undefined) {
    const options = sacrificeOptions(state, action.by, '', asked.cost);
    if (given.length !== asked.count || new Set(given).size !== given.length || !given.every((id) => options.includes(id))) {
      throw new EngineError('RULE_NOT_APPLICABLE', `choose ${asked.words} to sacrifice`);
    }
  } else if (given.length > 0) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'this payment sacrifices nothing');
  }
  let next: GameState = { ...state, pendingPayment: null };
  if (action.pay) {
    // A sacrifice like any other (D1476), so dies triggers and anything watching see it.
    if (asked !== undefined) next = sacrifice(next, [...given]);
    // A discard like any other (D1327), so `settle` raises it for madness and anything watching.
    for (const id of thrown) next = relocate(next, requireInstance(next, id), 'graveyard', requireInstance(next, id).owner, 'bottom');
    // Mana first and life second, which is the order the card prints them in ("{2}, Pay 2 life");
    // both are one payment, and nothing can happen between the halves.
    const paid = payFrom(next, action.by, pending.cost, 0);
    const lifePaid = pending.life ?? 0;
    const afterLife = lifePaid > 0 ? loseLife(paid.state, action.by, lifePaid) : paid.state;
    next = resetPriority(settle(afterLife, state));
    return {
      state: next,
      message: `${seatName(state, action.by)} pays ${words} for ${warded}'s ward`,
      data: { ward: pending.source, cost: words, paid: true, tapped: [...paid.tapped] },
    };
  }
  next = resetPriority(settle(
    counterSpell(next, pending.counters, { exile: pending.exileWhenCountered === true }),
    state,
  ));
  return {
    state: next,
    message: `${seatName(state, action.by)} does not pay ${words}: ${spell} is countered by ${warded}'s ward`,
    data: { ward: pending.source, cost: words, paid: false, countered: pending.counters },
  };
}

/**
 * Answers a dredge: mill for the card, or take the draw it would have replaced (CR 702.52a).
 *
 * The only action in this engine whose "no" is a **draw**. Everything else that can be declined
 * leaves the table where it was — a ward unpaid counters a spell that was already on the stack, an
 * offered cast declined leaves the card where the replacement put it — but a declined dredge has to
 * finish the thing it interrupted, because the draw never happened. So both halves end the same
 * way: the owed draw comes off the front of the queue, and `settle` carries on with whatever is
 * behind it.
 *
 * The move itself is `takeDredge`, shared with the standing answer a seat can set instead of being
 * asked every turn — because "what a dredge does" should not be written twice.
 */
function dredgeDraw(state: GameState, action: { by: SeatIndex; dredge: boolean }): Outcome {
  requireAutomated(state);
  const pending = state.pendingDredge;
  if (pending === null) throw new EngineError('RULE_NOT_APPLICABLE', 'no draw is waiting to be dredged');
  if (pending.seat !== action.by) throw new EngineError('FORBIDDEN', 'that draw is not yours');
  if (typeof action.dredge !== 'boolean') {
    throw new EngineError('INVALID_ACTION', 'say whether you are dredging');
  }
  const name = state.cardDefs[state.instances[pending.card]?.defKey ?? '']?.name ?? 'a card';
  const rest = { ...state, pendingDredge: null, drawsOwed: state.drawsOwed.slice(1) };

  if (!action.dredge) {
    /*
      The draw, taken here rather than left to the drain.

      Declining is an answer about *this* draw, and the card is still in the graveyard — so handing
      the owed draw back to `drainOwedDraws` would offer the same dredge again, forever. Taking it
      here is also what makes "no" mean the ordinary card off the top rather than no card at all,
      which is the one way this action differs from every other decline in the engine.
    */
    const next = resetPriority(settle(draw(rest, action.by, 1), state));
    return {
      state: next,
      message: `${seatName(state, action.by)} does not dredge ${name} and draws instead`,
      data: { dredged: false, card: pending.card },
    };
  }
  let next: GameState = takeDredge(rest, action.by, pending.card, pending.mill);
  next = resetPriority(settle(next, state));
  return {
    state: next,
    message: `${seatName(state, action.by)} dredges ${name}: ${pending.mill} card${pending.mill === 1 ? '' : 's'} milled instead of a draw`,
    data: { dredged: true, card: pending.card, mill: pending.mill },
  };
}

// ── Answering a question a card asked while resolving ────────────────────────────────────────────

/**
 * Answers a card's mid-resolution question, and lets the resolution carry on.
 *
 * The whole validation is here rather than split with the engine, because every one of these is a
 * way a client could otherwise reach into a hidden zone: a library search hands the chooser a list
 * of candidates, and accepting an id that is not on that list would let a crafted action fetch any
 * card from any library. So the id must be one the engine itself offered, for this question, and
 * the count must be what the card asked for.
 */
function decide(
  state: GameState,
  action: {
    by: SeatIndex; cards?: readonly string[]; option?: string; amount?: number; target?: Target;
  },
): Outcome {
  requireAutomated(state);
  const pending = state.pendingDecision;
  if (pending === null) throw new EngineError('RULE_NOT_APPLICABLE', 'nothing is waiting on a decision');
  if (pending.seat !== action.by) throw new EngineError('FORBIDDEN', 'it is not your decision to make');
  /*
    A question whose answer is a word, answered.

    The option is checked against the list the engine put on the question rather than against the
    script, for the same reason the card candidates are: that list is the *authorisation*, and it
    was computed when the question was asked. A crafted action naming a word nobody offered is
    refused here and nowhere else.
  */
  if (pending.options !== undefined) {
    const picked = action.option;
    if (picked === undefined) throw new EngineError('RULE_NOT_APPLICABLE', 'choose one of the options');
    if (!pending.options.includes(picked)) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'that is not one of the choices');
    }
    const resumedChoice = answerDecision(state, [], picked);
    const settledChoice = resumedChoice.state.pendingDecision === null
      ? resetPriority(settle(resumedChoice.state, state))
      : settle(resumedChoice.state, state);
    return {
      state: settledChoice,
      message: `${seatName(state, action.by)} chooses ${picked} — ${resumedChoice.message}`,
    };
  }
  /*
    A question whose answer is a number, answered — and checked against the range the engine put on
    the question, for the same reason the words and the cards are. That range *is* the
    authorisation: it was computed from the board when the question was asked, so a crafted action
    paying nine life out of a four-life range is refused here and nowhere else.
  */
  if (pending.numbers !== undefined) {
    const { min, max } = pending.numbers;
    const picked = action.amount;
    if (picked === undefined || !Number.isInteger(picked)) {
      throw new EngineError('RULE_NOT_APPLICABLE', `choose a number between ${min} and ${max}`);
    }
    if (picked < min || picked > max) {
      throw new EngineError('RULE_NOT_APPLICABLE', `that number must be between ${min} and ${max}`);
    }
    const resumedNumber = answerDecision(state, [], undefined, picked);
    const settledNumber = resumedNumber.state.pendingDecision === null
      ? resetPriority(settle(resumedNumber.state, state))
      : settle(resumedNumber.state, state);
    return {
      state: settledNumber,
      message: `${seatName(state, action.by)} chooses ${picked} — ${resumedNumber.message}`,
    };
  }
  /*
    A question about where something else on the stack is pointed, answered — and the list the
    engine offered is the authorisation again, the same as the words and the numbers.

    Declining is a real answer here ("you may choose new targets"), so an action with no target is
    accepted rather than refused. What is refused is a target the question did not offer: a crafted
    action cannot aim a copy at a creature with shroud, at a permanent that is not a legal target
    for the spell being copied, or at a card that has since left the battlefield.
  */
  if (pending.targetChoices !== undefined) {
    const picked = action.target;
    const offered = pending.targetChoices;
    if (picked !== undefined && !offered.some((t) => targetKey(t) === targetKey(picked))) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'that is not one of the targets on offer');
    }
    const resumedTarget = answerDecision(state, [], undefined, undefined, picked);
    const settledTarget = resumedTarget.state.pendingDecision === null
      ? resetPriority(settle(resumedTarget.state, state))
      : settle(resumedTarget.state, state);
    return {
      state: settledTarget,
      message: picked === undefined
        ? `${seatName(state, action.by)} leaves it where it was — ${resumedTarget.message}`
        : `${seatName(state, action.by)} re-aims it — ${resumedTarget.message}`,
    };
  }
  const chosen = action.cards ?? [];
  if (chosen.length < pending.min || chosen.length > pending.max) {
    throw new EngineError('RULE_NOT_APPLICABLE', pending.min === pending.max
      ? `choose exactly ${pending.min}`
      : `choose between ${pending.min} and ${pending.max}`);
  }
  const seen = new Set<string>();
  for (const id of chosen) {
    if (seen.has(id)) throw new EngineError('RULE_NOT_APPLICABLE', 'the same card cannot be chosen twice');
    seen.add(id);
    if (!pending.candidates.includes(id)) {
      throw new EngineError('RULE_NOT_APPLICABLE', 'that card is not one of the choices');
    }
  }
  // "With different names" (D1340): Gifts Ungiven's search.
  if (pending.distinctNames === true) {
    const names = chosen.map((id) => state.cardDefs[requireInstance(state, id).defKey]?.name ?? id);
    if (new Set(names).size !== names.length) throw new EngineError('RULE_NOT_APPLICABLE', 'the cards chosen must have different names');
  }
  // "With different mana values" (D2088): Seasons Past's return.
  if (pending.distinctManaValues === true) {
    const values = chosen.map((id) => state.cardDefs[requireInstance(state, id).defKey]?.cmc ?? 0);
    if (new Set(values).size !== values.length) throw new EngineError('RULE_NOT_APPLICABLE', 'the cards chosen must have different mana values');
  }
  // "For each card type, … a card of that type" (D1549): each card given a type of its own, a matching.
  if (pending.distinctTypes === true && !typesMatchEach(state, chosen)) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'each card chosen must stand for a different card type');
  }
  // "With total mana value 6 or less" (D1352): Protean Hulk's search.
  if (pending.totalManaValueAtMost !== undefined) {
    const total = chosen.reduce((sum, id) => sum + (state.cardDefs[requireInstance(state, id).defKey]?.cmc ?? 0), 0);
    if (total > pending.totalManaValueAtMost) {
      throw new EngineError('RULE_NOT_APPLICABLE', `the cards chosen must have a total mana value of ${pending.totalManaValueAtMost} or less`);
    }
  }
  /*
    What the log will say, and the one answer that is not a card: a proliferate may choose a
    **player** (CR 701.27a), which arrives as `seat:N` and has no instance to look a name up on.
  */
  const names = chosen.map((id) => (id.startsWith(SEAT_CHOICE)
    ? seatName(state, Number(id.slice(SEAT_CHOICE.length)) as SeatIndex)
    : characteristicsOf(state, requireInstance(state, id)).name));
  const resumed = answerDecision(state, chosen);
  // Priority returns only once the resolution is actually over; a resolution that stopped to ask
  // somebody else something is still resolving, and nobody may act in the middle of it.
  const next = resumed.state.pendingDecision === null
    ? resetPriority(settle(resumed.state, state))
    : settle(resumed.state, state);
  return {
    state: next,
    message: names.length === 0
      ? `${seatName(state, action.by)} chooses nothing — ${resumed.message}`
      : `${seatName(state, action.by)} chooses ${names.join(', ')} — ${resumed.message}`,
    data: { cards: [...chosen], resolved: next.pendingDecision === null },
  };
}

// ── Starting ─────────────────────────────────────────────────────────────────────────────────────

/**
 * One seat's stops setting, and nobody else's.
 *
 * `autoPassOff` is a list for this reason: it was one boolean, so a player asking to see every step
 * made the engine stop for *both* players — and the one who never touched the setting was then
 * asked twenty-five times a turn whether they still had nothing to do. How you want to be asked is
 * a preference, not a rule about the game.
 */
/**
 * A standing answer to "You may choose not to untap ~ during your untap step" (D1309, CR 502.3).
 *
 * The choice is made in the untap step, where nobody has priority and nothing asks, so the table
 * takes it beforehand and keeps it: a storage land's controller says once to keep it tapped, and
 * every untap step after that leaves it so until they say otherwise. Only on a permanent of theirs
 * whose card says it; the untap step still honours it only while the card has its abilities.
 */
function setKeepTapped(state: GameState, action: { by: SeatIndex; card: string; keep: boolean }): Outcome {
  requireAutomated(state);
  assertSeatIndex(state, action.by, 'by');
  const inst = requireInstance(state, action.card);
  if (inst.zone !== 'battlefield' || inst.zoneSeat !== action.by) {
    throw new EngineError('RULE_NOT_APPLICABLE', 'that is not a permanent you control');
  }
  const name = state.cardDefs[inst.defKey]?.name ?? 'that permanent';
  if (inst.faceDown || scriptForCard(state.cardDefs[inst.defKey])?.mayStayTapped !== true) {
    throw new EngineError('RULE_NOT_APPLICABLE', `${name} untaps in your untap step like anything else`);
  }
  return {
    state: withInstance(state, inst.id, { keepTapped: action.keep ? true : undefined }),
    message: action.keep
      ? `${seatName(state, action.by)} will keep ${name} tapped in their untap step`
      : `${seatName(state, action.by)} will untap ${name} in their untap step`,
    data: { card: inst.id, keep: action.keep },
  };
}

function setStops(state: GameState, action: { by: SeatIndex; autoPass: boolean }): Outcome {
  requireAutomated(state);
  assertSeatIndex(state, action.by, 'by');
  const off = (state.autoPassOff ?? []).filter((seat) => seat !== action.by);
  return {
    state: { ...state, autoPassOff: action.autoPass ? off : [...off, action.by] },
    message: action.autoPass
      ? `${seatName(state, action.by)} lets the table pass for them when there is nothing to do`
      : `${seatName(state, action.by)} asks to be offered every priority`,
    data: { autoPass: action.autoPass, seat: action.by },
  };
}

/**
 * Sets this seat's standing answer to the dredge question, or clears it (CR 702.52a).
 *
 * The same shape as `setStops` and the same kind of setting: it is about how you want to be asked,
 * not about the game, so it is per seat and it changes nothing anybody else sees. It does not
 * answer a question that is **already** standing — the two buttons are still there for that — which
 * keeps the action from reaching into a decision the table is mid-way through.
 */
function setDredgeStops(
  state: GameState, action: { by: SeatIndex; standing: 'ask' | 'always' | 'never' },
): Outcome {
  requireAutomated(state);
  assertSeatIndex(state, action.by, 'by');
  if (action.standing !== 'ask' && action.standing !== 'always' && action.standing !== 'never') {
    throw new EngineError('INVALID_ACTION', 'a standing dredge answer is ask, always or never');
  }
  const rest = { ...state.dredgeStops };
  delete rest[String(action.by)];
  const dredgeStops = action.standing === 'ask'
    ? rest
    : { ...rest, [String(action.by)]: action.standing };
  const said = action.standing === 'ask'
    ? 'asks to be offered every dredge'
    : action.standing === 'always'
      ? 'will dredge whenever it is offered, without being asked'
      : 'will draw rather than dredge, without being asked';
  return {
    state: { ...state, dredgeStops },
    message: `${seatName(state, action.by)} ${said}`,
    data: { standing: action.standing, seat: action.by },
  };
}

function startAutomation(
  state: GameState, action: { by: SeatIndex; firstSeat?: SeatIndex; autoPass?: boolean },
): Outcome {
  if (state.automated) throw new EngineError('ALREADY_STARTED', 'the rules engine is already running');
  if (!state.started) throw new EngineError('NOT_STARTED', 'deal the table first');
  /*
    A card the engine cannot read is **reported**, not refused.

    This used to throw: `the engine does not know X: a pasted list plays on the tabletop, not with
    the rules engine`, so one unreadable card dropped the whole table out of automation. That was
    right while the pool was 348 cards somebody had scripted by hand — a deck either was in the pool
    or was not, and half a game is worse than a clear no.

    It is wrong for the pool this is becoming. A hundred-card Commander deck drawn from every card
    ever printed will contain one or two the engine cannot play for a long time yet, and refusing
    automation for those one or two costs the other ninety-eight their turn structure, priority,
    combat, triggers and state-based actions — which is the whole product.

    The engine was already built for the other way round. `card:move`, `card:tap` and the rest of
    the tabletop actions work while `automated` is true, and they do more than work: they record the
    zone changes, so a creature somebody moves to the graveyard by hand still raises the death event
    other cards trigger on. The two halves were designed to coexist; this `throw` was the only thing
    between them.

    So the game is dealt, and `manualCards` says which cards the player has to move themselves. It
    is said **in the log, at the moment automation starts**, because that is when somebody is
    looking — and reported rather than promised: see `coverage.ts` for what that report can and
    cannot currently know.
  */
  const manual = manualCards(state);
  const note = manualNote(manual);
  const first = action.firstSeat ?? state.activeSeat;
  assertSeatIndex(state, first, 'firstSeat');
  /*
    Whatever is already on the battlefield gets its static abilities.

    A table can be switched into automated mode mid-game — that is the whole point of the tabletop
    half — and a board laid out by hand is a board of permanents the engine has never seen arrive.
    Without this, a Juggernaut already in play does not have to attack, a Fog Bank prevents nothing
    and a Paladin has no protection: printed abilities that simply are not there, with nothing to
    say so. The guard is the same one the arrivals pass uses, so a permanent whose effect is
    already installed is left alone.
  */
  let withStatics = state;
  for (const seat of state.seats) {
    for (const id of listAt(withStatics, zoneKey(seat.index, 'battlefield'))) {
      if (withStatics.effects.some((effect) => effect.source === id)) continue;
      const inst = withStatics.instances[id];
      if (inst === undefined) continue;
      withStatics = applyStatics(withStatics, id, inst.zoneSeat, scriptOf(withStatics, id));
    }
  }
  const next: GameState = {
    ...withStatics,
    automated: true,
    // `false` here means "nobody", which is what a test walking a game in lock-step asks for.
    autoPassOff: action.autoPass === false ? state.seats.map((seat) => seat.index) : [],
    // Opening hands come before the first turn (CR 103.4). Nobody holds priority and no step has
    // begun until every seat has settled, which is also what tells both clients to show the
    // mulligan decision rather than a board nobody can act on.
    openingHands: true,
    kept: [],
    activeSeat: first,
    step: 'untap',
    combat: EMPTY_COMBAT,
    pools: {},
    landsPlayed: {},
    extraLands: {},
    passed: [],
    priority: null,
  };
  return {
    state: next,
    /*
      The manual note goes on the **same** message rather than into a second log entry, because the
      two belong together: "the engine takes over" and "except for these cards" are one fact about
      the game somebody is starting, and a player who scrolls past the second line has been told
      something untrue by the first.
    */
    message: note === null
      ? 'the rules engine takes over; keep or mulligan your opening hands'
      : `the rules engine takes over; keep or mulligan your opening hands. ${note}`,
    data: {
      openingHands: true,
      deciding: stillDeciding(next),
      // Named, not just counted: a player needs to know *which* cards, and the view carries the
      // same list for the badges on the cards themselves.
      ...(manual.length === 0 ? {} : { manual: manual.map((m) => m.name) }),
    },
  };
}

// ── Passing for a player with nothing to do ──────────────────────────────────────────────────────

/**
 * Passes on behalf of any player whose only legal move is to pass.
 *
 * This is the difference between an engine that is correct and one that is playable. Priority is
 * offered to every player in every step, which for a real game of Magic means a player with no
 * instants and nothing to activate is asked twenty-five times a turn to confirm that they still
 * cannot do anything. Nobody plays that twice.
 *
 * It takes nothing away, because it only acts when passing is the *only* legal move: a player with
 * no non-mana play has, by definition, no other choice. Mana abilities are excluded from that
 * count on purpose — floating mana you have nothing to spend on is not a reason to hold priority,
 * and counting it would mean a player with an untapped land never auto-passes at all.
 *
 * Five things always stop it, because each is a real decision:
 *
 *   - a combat declaration, which is a turn-based action rather than a priority one
 *   - a discard to hand size
 *   - a cast on offer: a cascade hit, or a madness card out of a discard
 *   - any play at all, including a land
 *   - the start of a new turn, so a player always sees their own turn begin
 */
function autoPass(state: GameState): { state: GameState; passes: number } {
  let next = state;
  let passes = 0;
  for (let guard = 0; guard < 64; guard++) {
    if (next.finished || !next.automated || next.openingHands) break;
    if (next.pendingDiscard !== null || next.pendingChoice !== null) break;
    if (next.pendingDecision !== null || next.pendingPayment !== null) break;
    /*
      And a cast on offer, which is the newest of them and the one that caught this out.

      Nobody holds priority while an offer stands, so `seat === null` below usually ends the loop on
      its own — but a madness card discarded while this loop is *mid-flight* leaves priority where
      it was, and the pass that followed was refused: "Fiery Temper was discarded … must be answered
      first", thrown at the seat that was not being asked. Found by `playout.test.ts` on the first
      run with the card in a deck.
    */
    if (next.pendingOfferedCast !== null) break;
    if (pendingDeclaration(next) !== null) break;
    const seat = next.priority;
    if (seat === null) break;
    // Asked of the seat holding priority rather than of the table: the player who wants every
    // step gets every step, and the player who did not is still passed for.
    if (!autoPassFor(next, seat)) break;
    if (legalActions(next, seat).plays.some((play) => !play.isManaAbility)) break;
    next = pass(next, { by: seat }).state;
    passes += 1;
    // One action never carries play past the beginning of somebody's turn.
    if (next.turn !== state.turn) break;
  }
  return { state: next, passes };
}

// ── Dispatch ─────────────────────────────────────────────────────────────────────────────────────

function dispatch(state: GameState, action: AutoAction): Outcome {
  switch (action.type) {
    case 'auto:start': return startAutomation(state, action);
    case 'auto:playLand': return playLand(state, action);
    case 'auto:cast': return castSpell(state, action);
    case 'auto:activate': return activate(state, action);
    case 'auto:pass': return pass(state, action);
    case 'auto:attack': return declareAttackers(state, action);
    case 'auto:block': return declareBlockers(state, action);
    case 'auto:order': return orderDamage(state, action);
    case 'auto:discard': return discard(state, action);
    case 'auto:stops': return setStops(state, action);
    case 'auto:keepTapped': return setKeepTapped(state, action);
    case 'auto:keep': return keepHand(state, action);
    case 'auto:choose': return chooseTargets(state, action);
    case 'auto:decide': return decide(state, action);
    case 'auto:pay': return payWard(state, action);
    case 'auto:turnUp': return turnUp(state, action);
    case 'auto:foretell': return foretell(state, action);
    case 'auto:suspend': return suspend(state, action);
    case 'auto:plot': return plot(state, action);
    case 'auto:unlock': return unlockDoor(state, action);
    case 'auto:dredge': return dredgeDraw(state, action);
    case 'auto:dredgeStops': return setDredgeStops(state, action);
    default: {
      const exhaustive: never = action;
      throw new EngineError('INVALID_ACTION', `unknown action: ${String((exhaustive as { type?: string }).type)}`);
    }
  }
}

export function reduceAutoAction(state: GameState, action: AutoAction, _ctx: ActionContext): Outcome {
  const outcome = dispatch(state, action);
  const auto = autoPass(outcome.state);
  /*
    What replacement effects did, said on the message of the action that provoked them.

    A replaced death raises no event, so there is nothing for a trigger to log and nothing for the
    feed to pick up — the card would do its work invisibly, and a creature would turn up in exile
    with a Zombie beside it for no reason a player could see. Drained here because this is where
    every automated action passes on its way to a log entry.
  */
  const notes = auto.state.replacements;
  if (notes.length > 0) {
    const cleared = { ...auto.state, replacements: [] };
    const base = auto.passes === 0 ? outcome.message : `${outcome.message} — ${stepLabel(auto.state.step)}`;
    return {
      state: cleared,
      message: `${base} — ${notes.join('; ')}`,
      data: {
        ...(outcome.data ?? {}),
        ...(auto.passes === 0 ? {} : { autoPassed: auto.passes }),
        step: auto.state.step,
        replacements: [...notes],
      },
    };
  }
  if (auto.passes === 0) return outcome;
  // The log says where play ended up, because several steps may have gone by without anybody
  // being asked anything, and a log that said only "Nick passes" would be baffling.
  const moved = auto.state.step !== outcome.state.step || auto.state.turn !== outcome.state.turn;
  return {
    state: auto.state,
    message: moved ? `${outcome.message} — ${stepLabel(auto.state.step)}` : outcome.message,
    data: { ...(outcome.data ?? {}), autoPassed: auto.passes, step: auto.state.step },
  };
}

export { bottomOwed, sacrificeOptions, stillDeciding, canPay, hasAnyLegalTargets, MAIN_STEPS, pendingDeclaration, stackTop, stateBasedActions, legalAttackers, legalBlockers, poolOf, handOf, spellTargets };

/** The colour a hand-pressed tap's any-colour extra takes (D1515): see the tap in `activate`. */
/**
 * The colours a combination mana ability makes when it is pressed by hand (D2250): one at a time,
 * each the palette colour the hand's mana costs print most after counting the ones already named,
 * so four mana for a hand of {W}{W} and {G} spells is two of each before it repeats. The payment
 * solver picks for itself (`ManaSource.combination`); this is only a tap with nothing yet to pay.
 */
function combinationColours(state: GameState, seat: SeatIndex, palette: readonly ManaType[], n: number): ManaType[] {
  if (palette.length === 0) return [];
  const pips: Record<string, number> = {};
  for (const id of listAt(state, zoneKey(seat, 'hand'))) {
    const cost = state.cardDefs[state.instances[id]?.defKey ?? '']?.manaCost ?? '';
    for (const m of cost.matchAll(/\{([WUBRG])\}/g)) pips[m[1]!] = (pips[m[1]!] ?? 0) + 1;
  }
  const made: ManaType[] = [];
  for (let k = 0; k < n; k++) {
    const taken = (t: ManaType): number => made.filter((m) => m === t).length;
    made.push(palette.reduce((a, b) => ((pips[b] ?? 0) - taken(b) > (pips[a] ?? 0) - taken(a) ? b : a)));
  }
  return made;
}

function anyColourFor(state: GameState, seat: SeatIndex, made: readonly ManaType[]): ManaType {
  const coloured = made.find((type) => type !== 'C');
  if (coloured !== undefined) return coloured;
  const pips: Record<string, number> = {};
  for (const id of listAt(state, zoneKey(seat, 'hand'))) {
    const cost = state.cardDefs[state.instances[id]?.defKey ?? '']?.manaCost ?? '';
    for (const m of cost.matchAll(/\{([WUBRG])\}/g)) pips[m[1]!] = (pips[m[1]!] ?? 0) + 1;
  }
  const top = (['W', 'U', 'B', 'R', 'G'] as const).reduce((a, b) => ((pips[b] ?? 0) > (pips[a] ?? 0) ? b : a));
  return top;
}
