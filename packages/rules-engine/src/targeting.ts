/**
 * Choosing and validating targets.
 *
 * Targets are locked in when a spell goes on the stack and checked **again** when it resolves: a
 * spell whose targets have all become illegal does not resolve at all (CR 608.2b), which is what
 * makes killing the creature in response to a bolt work. Doing the check in one place means both
 * moments agree about what "legal" means, which is the only way that rule stays correct.
 */
import { characteristicsOf, hasSubtype, hasType, parseTypeLine, playerProtected, protectionApplies } from './characteristics.js';
import { listAt } from './cardActions.js';
import { zoneKey } from './cards.js';
import type { TargetSpec } from './scriptTypes.js';
import { targetKey, type Target } from './turnTypes.js';
import type { GameState, SeatIndex } from './types.js';

/**
 * What a bestowed casting enchants (CR 702.103b).
 *
 * Here rather than on each card's `bestow` declaration because it is the same on every card ever
 * printed with the keyword: "enchant creature". A field thirty cards would fill in identically is
 * a field twenty-nine of them eventually get wrong, and this is also the spec `castSpell` checks
 * the action against — one constant, so the offer and the cast cannot disagree.
 */
/**
 * What a bestowed creature spell enchants (CR 702.103b).
 *
 * `friendly`, unconditionally, and that is a fact about the keyword rather than about the one card
 * that has it: bestow is only ever printed as a bonus, so an Aura made this way is thrown away on
 * an opponent's creature. The hint is advice to the bot and not a restriction, so enchanting
 * somebody else's creature stays legal — see `TargetSpec.friendly`.
 */
export const BESTOW_TARGET: TargetSpec = {
  kind: 'creature', description: 'enchant creature', friendly: true,
};

/**
 * Mutate's target (D1987, CR 702.140a): "target non-Human creature you own". Owned, not controlled:
 * a creature of yours an opponent has taken is still one to mutate onto.
 */
export const MUTATE_TARGET: TargetSpec = {
  kind: 'creature', description: 'non-Human creature you own', friendly: true,
  filter: (state, candidate, controller) => {
    if (candidate.kind !== 'card') return false;
    const inst = state.instances[candidate.id];
    return inst !== undefined && inst.owner === controller && !hasSubtype(characteristicsOf(state, inst).typeLine, 'human');
  },
};

/**
 * The graveyard-pointing kinds, and the printed type each one requires. `null` means any card.
 *
 * One table rather than one branch per kind, because they differ only in that word: a card in a
 * graveyard is read from its printed type line in every case, since nothing continuous applies to
 * it. An entry here is what makes `graveyard-land` a kind rather than a filter every script that
 * wanted one would have to write again.
 */
const GRAVEYARD_KINDS: Readonly<Record<string, string | null | undefined>> = {
  'graveyard-creature': 'creature',
  'graveyard-land': 'land',
  'graveyard-card': null,
};

/**
 * Whether one candidate satisfies one spec, for a spell controlled by `controller`.
 *
 * Hexproof and shroud are checked here rather than in each script: they are properties of the
 * target, and a script that had to remember them would eventually forget.
 */
export function isLegalTarget(
  state: GameState, spec: TargetSpec, candidate: Target, controller: SeatIndex, source?: string,
): boolean {
  return satisfies(state, spec, candidate, controller, source, false);
}

/**
 * Whether an Aura may legally *stay* attached to a permanent, which is not the same question as
 * whether a spell may legally point at it (CR 704.5m).
 *
 * The difference is two keywords wide and the whole reason this exists beside `isLegalTarget`.
 *
 *  - **Hexproof and shroud do not apply.** They are restrictions on *targeting*, and an attachment
 *    is not a target — a creature that gains hexproof while a Pacifism is on it keeps the
 *    Pacifism, and asking `isLegalTarget` would throw the Aura away.
 *  - **Protection does apply**, and explicitly: CR 702.16e says an Aura illegally attached because
 *    of protection is put into its owner's graveyard. So the one check that *is* about who may
 *    point at what stays, because for protection the rules say it twice.
 *
 * What is left is the **enchant** restriction (CR 702.5b) — the spec's `kind` and its `filter` —
 * which is what the Aura's own text says it may be attached to, and which an Aura can stop meeting
 * without going anywhere: animate a Mutavault, enchant it, and at end of turn the land is not a
 * creature any more. `source` is the Aura, for protection's sake.
 */
export function isLegalAttachment(
  state: GameState, spec: TargetSpec, host: string, controller: SeatIndex, source?: string,
): boolean {
  return satisfies(state, spec, { kind: 'card', id: host }, controller, source, true);
}

/**
 * The body both of the above share. `forAttachment` skips the two untargetable keywords and
 * nothing else: see `isLegalAttachment` for why that is the entire difference.
 */
/**
 * What a player's own permanents give them against targeting (D1126): `CardScript.controllerHas`.
 * Registered by `effects.ts`, which can read scripts; targeting cannot import it without a cycle.
 */
let playerShield: ((state: GameState, seat: SeatIndex) => 'hexproof' | 'shroud' | null) | null = null;
export function usePlayerShield(read: (state: GameState, seat: SeatIndex) => 'hexproof' | 'shroud' | null): void {
  playerShield = read;
}

/**
 * Whether cards in graveyards may be targeted at all (D1809, Ground Seal's
 * `CardScript.graveyardsUntargetable`). Registered by `effects.ts`, as `usePlayerShield` is.
 */
let graveyardsWarded: ((state: GameState) => boolean) | null = null;
export function useGraveyardWard(read: (state: GameState) => boolean): void {
  graveyardsWarded = read;
}

/**
 * Whether a permanent or a spell is one a target phrase **describes**, for an effect that names it
 * with "each" instead (D1596, overload's rewrite, CR 702.96b): the kind and the filter, and none of
 * the restrictions on targeting — hexproof, shroud and protection stop a "target", not an "each".
 */
export function describedBy(
  state: GameState, spec: TargetSpec, candidate: Target, controller: SeatIndex, source?: string,
): boolean {
  return satisfies(state, spec, candidate, controller, source, true, true);
}

function satisfies(
  state: GameState, spec: TargetSpec, candidate: Target, controller: SeatIndex,
  source: string | undefined, forAttachment: boolean, each = false,
): boolean {
  if (candidate.kind === 'player') {
    if (spec.kind !== 'player' && spec.kind !== 'any'
      && spec.kind !== 'player-or-planeswalker' && spec.kind !== 'permanent-or-player') return false;
    const seat = state.seats[candidate.seat];
    if (seat === undefined || seat.eliminated) return false;
    // Protection from everything (D718): no spell or ability may target them, their own included.
    if (!forAttachment && playerProtected(state, candidate.seat)) return false;
    // "You have hexproof / shroud" (D1126): an opponent's spell or ability, or anybody's.
    const shield = forAttachment || playerShield === null ? null : playerShield(state, candidate.seat);
    if (shield === 'shroud' || (shield === 'hexproof' && controller !== candidate.seat)) return false;
    return spec.filter ? spec.filter(state, candidate, controller, source) : true;
  }

  /*
    An ability on the stack, and the whole of its legality: is it still there?

    Every check below this is about a card — a zone, a type line, a keyword, a colour — and an
    ability has none of those. It is not in a zone, it has no printed type, it cannot be given
    hexproof and nothing can protect it. So the list is short and it is complete: the spec has to
    be asking for an ability, and the object has to still be on the stack and still be an ability
    rather than a spell. When it has resolved it is simply gone, which is the fizzle rule doing its
    job one level up rather than anything special here (CR 608.2b).
  */
  if (candidate.kind === 'ability') {
    if (spec.kind !== 'ability' && spec.kind !== 'spell-or-ability') return false;
    const object = state.stackObjects[candidate.id];
    if (object === undefined || object.kind === 'spell') return false;
    return spec.filter ? spec.filter(state, candidate, controller, source) : true;
  }

  // The candidate is a card from here on, so a spec that only takes players or abilities cannot be
  // satisfied by it. Without this a "target player" spell accepts a creature, because none of the
  // checks below are about the spec's kind — a hand-built action would slip straight past them.
  if (spec.kind === 'player' || spec.kind === 'ability') return false;

  /*
    A copy of a spell, which is a spell with no card (CR 707.10) and the one card-shaped target
    that has no instance behind it.

    Checked before the instance lookup because that lookup is what used to make a copy
    untargetable: every test below it is about a card in a zone — a type line, a keyword, a colour —
    and a copy on the stack has none of those, exactly as an ability has none. So the list is short
    and complete, the same way the ability branch above is: the spec has to be asking for a spell,
    and the filter decides the rest. What it buys is the play the rules give the other player and
    this engine did not: countering the copy.
  */
  const asCopy = state.stackObjects[candidate.id];
  if (asCopy?.kind === 'spell' && asCopy.copyOf !== undefined) {
    if (spec.kind !== 'spell' && spec.kind !== 'spell-or-ability' && spec.kind !== 'spell-or-permanent') return false;
    return spec.filter ? spec.filter(state, candidate, controller, source) : true;
  }

  const inst = state.instances[candidate.id];
  if (inst === undefined) return false;

  // A spell *is* a card, which is why "counter target spell" needed no new target shape: the card
  // is physically in the stack zone and the object beside it describes how it was cast.
  if (spec.kind === 'spell' || spec.kind === 'spell-or-ability') {
    if (inst.zone !== 'stack') return false;
    return spec.filter ? spec.filter(state, candidate, controller, source) : true;
  }
  // Either a spell, by the check just above, or a permanent, by everything below (D1339).
  if (spec.kind === 'spell-or-permanent' && inst.zone === 'stack') {
    return spec.filter ? spec.filter(state, candidate, controller, source) : true;
  }

  const wantedInGraveyard = GRAVEYARD_KINDS[spec.kind];
  if (wantedInGraveyard !== undefined) {
    if (inst.zone !== 'graveyard') return false;
    // Ground Seal (D1809): a restriction on targeting, so not on "each" or on an attachment.
    if (!forAttachment && graveyardsWarded !== null && graveyardsWarded(state)) return false;
    // A card in a graveyard has no continuous effects on it, so its printed type is what it is.
    if (wantedInGraveyard !== null
      && !hasType(parseTypeLine(state.cardDefs[inst.defKey]?.typeLine), wantedInGraveyard)) {
      return false;
    }
    return spec.filter ? spec.filter(state, candidate, controller, source) : true;
  }

  if (inst.zone !== 'battlefield') return false;
  const ch = characteristicsOf(state, inst);
  // "Any target" means a creature, a player or a planeswalker (CR 115.4) — never an untargetable
  // permanent. "Target creature" is creatures and nothing else, which is the difference: a
  // Lightning Bolt may be pointed at a planeswalker and a Pacifism may not.
  const isPlaneswalker = hasType(ch.typeLine, 'planeswalker');
  if (spec.kind === 'creature' && !ch.isCreature) return false;
  if (spec.kind === 'any' && !ch.isCreature && !isPlaneswalker) return false;
  // "Target player or planeswalker" is "any target" with the creatures taken out (CR 115.4 lists
  // the three, and this phrase names two of them), so on the battlefield it is planeswalkers only.
  if (spec.kind === 'player-or-planeswalker' && !isPlaneswalker) return false;
  // Hexproof stops opponents targeting it; shroud stops everyone. Neither says anything about an
  // Aura already attached, which is what `forAttachment` is for.
  if (!forAttachment && ch.keywords.has('shroud')) return false;
  if (!forAttachment && ch.keywords.has('hexproof') && inst.zoneSeat !== controller) return false;
  // "Hexproof from black" (D1791, CR 702.11d): an opponent's spell or ability from such a source.
  // Its sources are protection's, so the same test says which match.
  if (!forAttachment && ch.hexproofFrom !== undefined && inst.zoneSeat !== controller
    && protectionApplies(state, ch.hexproofFrom.colours, source ?? null, ch.hexproofFrom.qualities)) return false;
  // And protection stops anything of that colour, whoever controls it (CR 702.16c) — which is the
  // difference from hexproof: a white creature with protection from black cannot be Doom Bladed by
  // its own controller either, and a black creature with protection from black cannot target it.
  // "This effect doesn't remove ~" (D1189): an attachment is asked only against the protection
  // that does not spare it.
  const spared = forAttachment && source !== undefined && (ch.protectionSpares ?? []).includes(source);
  if (!each && protectionApplies(state, spared ? ch.protectionUnspared ?? [] : ch.protectionFrom, source ?? null, ch.protectionQualities)) return false;
  return spec.filter ? spec.filter(state, candidate, controller, source) : true;
}

/** Everything that could legally be chosen for this spec right now. */
export function legalTargets(
  state: GameState, spec: TargetSpec, controller: SeatIndex, source?: string,
): Target[] {
  const out: Target[] = [];
  if (spec.kind === 'player' || spec.kind === 'any'
    || spec.kind === 'player-or-planeswalker' || spec.kind === 'permanent-or-player') {
    for (const seat of state.seats) {
      const candidate: Target = { kind: 'player', seat: seat.index };
      if (isLegalTarget(state, spec, candidate, controller, source)) out.push(candidate);
    }
  }
  /*
    The spells, listed off the **stack order** rather than out of the stack zone.

    The zone holds cards, and nearly every spell is one — but a copy of a spell is a spell with no
    card at all (CR 707.10), so a Twincast copy sitting on the stack was invisible to "counter
    target spell" while the engine looked in the zone. Reading `stackOrder` and keeping the spells
    finds both, and it is the same shape the abilities below already use.
  */
  if (spec.kind === 'spell' || spec.kind === 'spell-or-ability' || spec.kind === 'spell-or-permanent') {
    for (const id of state.stackOrder) {
      if (state.stackObjects[id]?.kind !== 'spell') continue;
      const candidate: Target = { kind: 'card', id };
      if (isLegalTarget(state, spec, candidate, controller, source)) out.push(candidate);
    }
  }
  /*
    And the abilities, which are not in the stack *zone* at all.

    The zone holds cards, and an ability has none — it exists only as an entry in `stackObjects`,
    so the list of candidates has to come from `stackOrder` with the spells filtered back out.
    That asymmetry is the reason this kind exists rather than being a filter on `spell`.
  */
  if (spec.kind === 'ability' || spec.kind === 'spell-or-ability') {
    for (const id of state.stackOrder) {
      if (state.stackObjects[id]?.kind === 'spell') continue;
      const candidate: Target = { kind: 'ability', id };
      if (isLegalTarget(state, spec, candidate, controller, source)) out.push(candidate);
    }
  }
  if (spec.kind === 'spell' || spec.kind === 'ability' || spec.kind === 'spell-or-ability') return out;
  if (GRAVEYARD_KINDS[spec.kind] !== undefined) {
    for (const seat of state.seats) {
      for (const id of listAt(state, zoneKey(seat.index, 'graveyard'))) {
        const candidate: Target = { kind: 'card', id };
        if (isLegalTarget(state, spec, candidate, controller, source)) out.push(candidate);
      }
    }
    return out;
  }
  if (spec.kind !== 'player') {
    for (const seat of state.seats) {
      for (const id of listAt(state, zoneKey(seat.index, 'battlefield'))) {
        const candidate: Target = { kind: 'card', id };
        if (isLegalTarget(state, spec, candidate, controller, source)) out.push(candidate);
      }
    }
  }
  return out;
}

export interface TargetCheck {
  readonly ok: boolean;
  readonly reason?: string;
}

/**
 * Validates a whole set of chosen targets against a spell's specs.
 *
 * Targets are matched to specs in order, each spec consuming as many as it asks for. Two targets of
 * the same spec must be different objects (CR 601.2c) — "deals 1 damage to two target creatures"
 * cannot both be the same creature.
 */
/**
 * The specs as cast, with X announced (D1566): a spec whose count is X becomes exactly X, or at
 * most X, and an X of 0 drops it. See `TargetSpec.countFromX`.
 */
export function withAnnouncedX(specs: readonly TargetSpec[], x: number): TargetSpec[] {
  return boundToX(specs, x).flatMap((spec) => {
    if (spec.countFromX === undefined) return [spec];
    if (x <= 0) return [];
    const { optional: _optional, ...rest } = spec;
    return spec.countFromX === 'exact' ? [{ ...rest, count: x }] : [{ ...rest, count: x, optional: true }];
  });
}

/**
 * The specs with a bound on X folded in (D1577): see `TargetSpec.filterX`. Only the bound, not the
 * count, so the resolution's fizzle check can use it on the specs as they were cast.
 */
export function boundToX(specs: readonly TargetSpec[], x: number): readonly TargetSpec[] {
  if (!specs.some((spec) => spec.filterX !== undefined)) return specs;
  return specs.map((spec) => {
    const bound = spec.filterX;
    if (bound === undefined) return spec;
    const { filterX: _bound, ...rest } = spec;
    return { ...rest, filter: (state, candidate, controller, source) => bound(state, candidate, controller, source, x) };
  });
}

export function checkTargets(
  state: GameState,
  specs: readonly TargetSpec[],
  chosen: readonly Target[],
  controller: SeatIndex,
  source?: string,
): TargetCheck {
  let index = 0;
  const seen = new Set<string>();
  for (const spec of specs) {
    const want = Math.max(1, spec.count ?? 1);
    const available = legalTargets(state, spec, controller, source);
    const taken: Target[] = [];
    for (let i = 0; i < want && index < chosen.length; i++) {
      const candidate = chosen[index];
      if (candidate === undefined) break;
      // A passable "up to" (D1745) that has taken enough leaves this one to the next spec.
      if (spec.passable === true && spec.optional === true && taken.length >= (spec.min ?? 0)
        && !isLegalTarget(state, spec, candidate, controller, source)) break;
      if (!isLegalTarget(state, spec, candidate, controller, source)) {
        return { ok: false, reason: `that is not ${spec.description}` };
      }
      /*
        Each instance of "target" may choose an object once (CR 601.2c). Within one sentence or mode
        this engine keeps the conservative reading, all of its specs apart, which is what "another
        target" needs (Leeching Bite, Pit Fight); two modes of a modal spell are two instances, so
        each mode is checked on its own (D1473): Borrowed Hostility's two modes on one creature.
      */
      const key = `${spec.modeInstance ?? ''}|${targetKey(candidate)}`;
      if (seen.has(key)) {
        return { ok: false, reason: 'the same target cannot be chosen twice' };
      }
      seen.add(key);
      taken.push(candidate);
      index += 1;
    }
    // "With total mana value 3 or less" (D1354): the chosen together.
    if (spec.totalManaValueAtMost !== undefined) {
      const total = taken.reduce((sum, t) => sum + (t.kind === 'card' ? state.cardDefs[state.instances[t.id]?.defKey ?? '']?.cmc ?? 0 : 0), 0);
      if (total > spec.totalManaValueAtMost) return { ok: false, reason: `${spec.description} must total mana value ${spec.totalManaValueAtMost} or less` };
    }
    // "That player controls", once for each opponent (D1375): a controller at most once.
    if (spec.differentControllers === true) {
      const controllers = taken.map((t) => (t.kind === 'card' ? state.instances[t.id]?.zoneSeat : undefined));
      if (new Set(controllers).size < controllers.length) return { ok: false, reason: `${spec.description} must each be controlled by a different player` };
    }
    // "Target creature that player controls", once for each opponent (D2207): none of them left out.
    if (spec.eachController === true) {
      const seatOf = (t: Target): SeatIndex | undefined => (t.kind === 'card' ? state.instances[t.id]?.zoneSeat : undefined);
      const have = new Set(taken.map(seatOf));
      if (available.some((t) => !have.has(seatOf(t)))) return { ok: false, reason: `choose ${spec.description}` };
    }
    // "From a single graveyard" (D1216): one owner for all of them.
    if (spec.sameOwner === true) {
      const owners = new Set(taken.map((t) => (t.kind === 'card' ? state.instances[t.id]?.owner : undefined)));
      if (owners.size > 1) return { ok: false, reason: `${spec.description} must all be from a single graveyard` };
    }
    if (taken.length < want) {
      // "Up to" lets you choose fewer, including none; a required target does not; and "one or
      // two" lets you choose fewer, down to its minimum (D1024).
      if (spec.optional && taken.length >= (spec.min ?? 0)) continue;
      if (available.length === 0) return { ok: false, reason: `there is no legal ${spec.description}` };
      return { ok: false, reason: `choose ${spec.description}` };
    }
  }
  if (index < chosen.length) return { ok: false, reason: 'too many targets chosen' };
  return { ok: true };
}

/**
 * Checks the division a dividing spell was cast with (CR 601.2d).
 *
 * Separate from `checkTargets` because it is a separate announcement: the targets are legal or
 * they are not, and the division is a sum that adds up or does not. Both are checked as the spell
 * is cast, and neither can be changed afterwards.
 *
 * Four refusals, and each one is a different mistake a client can make: a division sent for a
 * spell that divides nothing, a division that is not one number per target, a share of zero or
 * less, and a total that is not the whole amount. The last is the one that matters most — a spell
 * cast with two of its three damage assigned is a card that silently did less than it says.
 */
/** The amount a dividing spec divides (D1358): its own number, or the X announced. */
export function dividedAmountOf(spec: TargetSpec, x: number): number {
  return spec.dividedX === true ? x : spec.divided ?? 0;
}

export function checkDivision(
  specs: readonly TargetSpec[],
  chosen: readonly Target[],
  division: readonly number[] | undefined,
  /** The X announced, for a spec whose amount is X (D1358). */
  x = 0,
): TargetCheck {
  const dividing = specs.filter((spec) => spec.divided !== undefined);
  if (dividing.length === 0) {
    return division === undefined || division.length === 0
      ? { ok: true }
      : { ok: false, reason: 'this spell has nothing to divide' };
  }
  /*
    One dividing spec, and it must be the only spec on the card.

    An honest refusal rather than a limit worth working around: with two specs the division would
    have to say which of them it is about, and every printed card that divides something divides
    it among *all* of its targets. If one ever does both, this is where it says so rather than
    dividing the wrong three damage among the wrong two creatures.
  */
  const spec = dividing[0];
  if (spec === undefined || specs.length > 1) {
    return { ok: false, reason: 'the engine cannot divide a spell that chooses more than one kind of target' };
  }
  const amount = dividedAmountOf(spec, x);
  // An X of nought divides nothing (D1358): no targets, and nothing to assign.
  if (amount === 0 && chosen.length === 0 && (division ?? []).length === 0) return { ok: true };
  if (division === undefined) {
    return { ok: false, reason: `divide ${amount} among the targets` };
  }
  if (division.length !== chosen.length) {
    return { ok: false, reason: 'say how much each target is assigned, one number per target' };
  }
  for (const share of division) {
    if (!Number.isInteger(share) || share < 1) {
      // CR 601.2d: each target must be assigned at least one of whatever is divided. A target with
      // nothing assigned is not a target the spell took — it should not have been chosen.
      return { ok: false, reason: 'each target must be assigned at least one' };
    }
  }
  const total = division.reduce((sum, share) => sum + share, 0);
  if (total !== amount) {
    return { ok: false, reason: `all ${amount} must be assigned, and that is ${total}` };
  }
  return { ok: true };
}

/**
 * Records which object each card target is right now, to be stored on the stack object.
 *
 * Called wherever targets are written onto a stack object — a cast, an activation, a trigger, and
 * the answer to a trigger's "choose a target". See `StackObject.targetSeqs`.
 */
export function targetSeqsFor(
  state: GameState, targets: readonly Target[],
): Readonly<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const target of targets) {
    if (target.kind !== 'card') continue;
    out[target.id] = state.instances[target.id]?.objectSeq ?? 0;
  }
  return out;
}

/**
 * Changes what a stack object is pointed at (CR 114.6).
 *
 * The first thing in this engine that reaches into an object *already on the stack* and alters a
 * choice its controller made. Everything else reads the board and changes the board; this changes
 * what somebody else's spell is about, which is why it is here beside the legality rules rather
 * than in `effects.ts` with the things that deal damage.
 *
 * Three rules travel with it and all three are the rule rather than a policy:
 *
 * - The new target must be legal **for that spell**, judged with the spell's *own* controller as
 *   the chooser (CR 114.6c). A Doom Blade redirected onto a black creature does not change, and a
 *   hexproof creature is hexproof against the spell's controller, not against whoever is doing the
 *   redirecting.
 * - It must be a *different* target. "Change the target" is not satisfied by choosing the one it
 *   already has, and a card that let you would be a card that did nothing.
 * - If either fails, **nothing happens** — the spell keeps the target it had (CR 115.7b). It is not
 *   an error, and it is not a counter: a redirect that cannot land is a redirect that did not.
 *
 * Returns `null` for all three cases so the caller can say so in the log, rather than silently
 * handing back a state that looks changed.
 */
export function retarget(
  state: GameState, stackId: string, next: Target, spec: TargetSpec,
): GameState | null {
  const object = state.stackObjects[stackId];
  if (object === undefined || object.targets.length !== 1) return null;
  const current = object.targets[0];
  if (current === undefined || targetKey(current) === targetKey(next)) return null;
  /*
    The spell's controller is the chooser, which is the half that is easy to get wrong: this is not
    "may the Willbender's controller target that", it is "may the Doom Blade".

    And the **source** is the card, not the object on the stack. For a spell those are the same id;
    for an ability they are not — an ability's id is synthetic and names nothing in `instances`, so
    passing it would make protection from black miss an ability from a black permanent, which is a
    fact about the permanent (CR 702.16b) and not about the ability.
  */
  const sourceId = object.kind === 'spell' ? stackId : object.source;
  if (!isLegalTarget(state, spec, next, object.controller, sourceId)) return null;
  const targets: readonly Target[] = [next];
  return {
    ...state,
    stackObjects: {
      ...state.stackObjects,
      [stackId]: { ...object, targets, targetSeqs: targetSeqsFor(state, targets) },
    },
  };
}

/**
 * The chosen targets that are still the objects they were chosen as.
 *
 * A card that has changed zones since — exiled and returned by a Cloudshift, bounced and replayed
 * — is a new object and no longer a target of anything (CR 400.7, CR 608.2b), so it is dropped
 * here rather than checked for legality: it may well still *look* legal.
 */
export function liveTargets(
  state: GameState, targets: readonly Target[], seqs: Readonly<Record<string, number>> | undefined,
): readonly Target[] {
  if (seqs === undefined) return targets;
  return targets.filter((target) => stillTheObject(state, target, seqs));
}

/** Whether one chosen target is still the object it was chosen as. See `liveTargets`. */
export function stillTheObject(
  state: GameState, target: Target, seqs: Readonly<Record<string, number>> | undefined,
): boolean {
  if (seqs === undefined || target.kind !== 'card') return true;
  const was = seqs[target.id];
  return was === undefined || (state.instances[target.id]?.objectSeq ?? 0) === was;
}

/** Whether a spell on the stack still has at least one legal target, for the fizzle rule. */
export function stillHasLegalTarget(
  state: GameState, specs: readonly TargetSpec[], chosen: readonly Target[], controller: SeatIndex,
  source?: string,
): boolean {
  if (specs.length === 0 || chosen.length === 0) return true;
  return chosen.some((candidate) =>
    specs.some((spec) => isLegalTarget(state, spec, candidate, controller, source)),
  );
}

/** Whether every spec that must be satisfied can be, which decides if a spell is castable at all. */
export function hasAnyLegalTargets(
  state: GameState, specs: readonly TargetSpec[], controller: SeatIndex, source?: string,
): boolean {
  /*
    A required spec of more than one ("two target creatures") needs that many different legal
    objects (CR 115.3, 601.2c, 603.3d): with one creature on the battlefield it cannot be cast, and a
    trigger asking for two is not put on the stack (D2098). Found by sweep 182101 (seed 182136): The
    Trickster-God's Heist's chapter with one creature out asked a question nobody could answer.
  */
  return specs.every((spec) => (spec.optional
    ? (spec.min ?? 0) === 0 || legalTargets(state, spec, controller, source).length >= spec.min!
    : legalTargets(state, spec, controller, source).length >= Math.max(1, spec.countFromX === undefined ? spec.count ?? 1 : 1)));
}
