/**
 * Combat: who can attack, who can block, and how damage is dealt.
 *
 * The densest rules in the engine and the easiest to get subtly wrong, so everything here is a pure
 * function over the state and each rule is tested on its own. The sequence it implements:
 *
 *   declare attackers → declare blockers → first-strike damage → regular damage
 *
 * Damage is *marked* on creatures rather than subtracted from toughness, and nothing dies here.
 * Lethal damage is a state-based action, checked by the engine after every step — which is what
 * makes "it died because it was already damaged, then got blocked" work, and what lets a creature
 * survive combat damage if it is pumped in response.
 */
import {
  hasType, allAbilitiesLost, assignsNoCombatDamage, clauseMatches, characteristicsOf, combatDamagePrevented, hasSubtype, isCreatureType, keywordBlockRules, landwalkOver,
  playerCountersPrevented, protectionApplies,
  type BlockerClause, type Characteristics,
} from './characteristics.js';
import { listAt } from './cardActions.js';
import { dealDamage, gainLife, pump, scriptOfCard } from './effects.js';
import { zoneKey, type CardInstance } from './cards.js';
import { clampValue, replaceSeat } from './internal.js';
import type { CombatAttack, CombatState, Target } from './turnTypes.js';
import type { GameState, SeatIndex } from './types.js';

export interface CombatIssue {
  readonly card: string;
  readonly reason: string;
}

/** The permanent, if it is a creature on the given seat's battlefield. */
function creatureOf(state: GameState, id: string, seat?: SeatIndex): { inst: CardInstance; ch: Characteristics } | null {
  const inst = state.instances[id];
  if (inst === undefined || inst.zone !== 'battlefield') return null;
  if (seat !== undefined && inst.zoneSeat !== seat) return null;
  const ch = characteristicsOf(state, inst);
  return ch.isCreature ? { inst, ch } : null;
}

/** A creature is summoning sick unless it has been here since before this turn, or has haste. */
export function canAttack(state: GameState, id: string, seat: SeatIndex): CombatIssue | null {
  const found = creatureOf(state, id, seat);
  if (found === null) return { card: id, reason: 'not a creature you control' };
  const { inst, ch } = found;
  if (inst.tapped) return { card: id, reason: `${ch.name} is tapped` };
  if (ch.cantAttack) return { card: id, reason: `${ch.name} can't attack` };
  // "Can't attack unless you control a 1/1 creature" (D1788): any creature of that live size, itself included.
  const size = inst.faceDown || allAbilitiesLost(state, inst) ? undefined : scriptOfCard(state.cardDefs[inst.defKey])?.attacksOnlyIfYouControl;
  if (size !== undefined && !listAt(state, zoneKey(seat, 'battlefield')).some((other) => {
    const o = state.instances[other];
    if (o === undefined) return false;
    const och = characteristicsOf(state, o);
    return och.isCreature && och.power === size.power && och.toughness === size.toughness;
  })) {
    return { card: id, reason: `${ch.name} can't attack unless you control a ${size.power}/${size.toughness} creature` };
  }
  if (inst.enteredTurn >= state.turn && !ch.keywords.has('haste')) {
    return { card: id, reason: `${ch.name} has summoning sickness` };
  }
  // And nobody it may attack (D2137): every opponent controls an untapped creature that big.
  if (ch.cantAttackIfDefenderHasPower !== null && !state.seats.some((s) => s.index !== seat && !s.eliminated
    && !hasUntappedCreatureOfPower(state, s.index, ch.cantAttackIfDefenderHasPower!))) {
    return { card: id, reason: `${ch.name} can't attack if defending player controls an untapped creature with power ${ch.cantAttackIfDefenderHasPower} or greater` };
  }
  // And nobody it may attack (D937): no opponent controls the land its restriction names.
  if (ch.attacksOnlyIfDefenderHas !== null && !state.seats.some((s) => s.index !== seat && !s.eliminated
    && controlsLandType(state, s.index, ch.attacksOnlyIfDefenderHas!))) {
    return { card: id, reason: `${ch.name} can't attack unless defending player controls ${anOf(ch.attacksOnlyIfDefenderHas)}` };
  }
  return null;
}

/** Whether a seat controls a land with this subtype, by its live type line (D937). */
function controlsLandType(state: GameState, seat: SeatIndex, landType: string): boolean {
  return listAt(state, zoneKey(seat, 'battlefield')).some((id) => {
    const inst = state.instances[id];
    if (inst === undefined) return false;
    // A basic land type is only ever a land's subtype (CR 205.3i), so the subtype is the test.
    return hasSubtype(characteristicsOf(state, inst).typeLine, landType);
  });
}

const anOf = (word: string): string => `${/^[AEIOU]/.test(word) ? 'an' : 'a'} ${word}`;

/**
 * The creatures this seat is *required* to attack with, and could (CR 508.1d).
 *
 * A requirement is not a restriction turned round: "can't attack" is checked against one creature,
 * and "attacks each combat if able" is checked against the whole declaration — the illegal thing
 * is leaving it at home, which is a fact about a list rather than about a card. "If able" carries
 * all the usual excuses with it: tapped, summoning-sick, Pacified, and — the one that is easy to
 * forget — nobody left to attack, which happens in a pod the moment the last opponent is out.
 *
 * Exported because three callers need the same answer: the engine refusing an illegal declaration,
 * `legalActions` telling the table so it never offers one, and the bot building plans that are
 * legal before they are scored.
 */
export function forcedAttackers(state: GameState, seat: SeatIndex): string[] {
  const out: string[] = [];
  for (const id of listAt(state, zoneKey(seat, 'battlefield'))) {
    const inst = state.instances[id];
    if (inst === undefined) continue;
    const ch = characteristicsOf(state, inst);
    if (!ch.isCreature || !ch.mustAttack) continue;
    if (canAttack(state, id, seat) !== null) continue;
    out.push(id);
  }
  return out;
}

/**
 * Whether this creature may be aimed at *that* defender — goad's second half (CR 701.38a).
 *
 * Separate from `canAttack` because it is a different question: `canAttack` asks whether a creature
 * may attack at all, and this asks whether a particular aim is legal. Only goad makes the two
 * differ today, and only goad should: an attack has exactly one defender, and the one thing a
 * goaded creature may not do is point at the player who goaded it.
 *
 * "If able" is the whole subtlety. The requirement only binds while there is somebody else to
 * attack, so it lifts when the goader is the last opponent standing — and it lifts when *every*
 * remaining opponent has goaded this creature, because then no choice satisfies anybody and all of
 * them are legal. Both fall out of asking whether a non-goader is left.
 */
export function attackAimIssue(
  state: GameState, id: string, seat: SeatIndex, defender: SeatIndex,
): CombatIssue | null {
  const found = creatureOf(state, id, seat);
  if (found === null) return null;
  const { ch } = found;
  // "Can't attack unless defending player controls an Island" (D937, CR 508.1c).
  if (ch.attacksOnlyIfDefenderHas !== null && !controlsLandType(state, defender, ch.attacksOnlyIfDefenderHas)) {
    return { card: id, reason: `${ch.name} can't attack unless defending player controls ${anOf(ch.attacksOnlyIfDefenderHas)}` };
  }
  // "Can't attack if defending player controls an untapped creature with power 3 or greater" (D2137).
  if (ch.cantAttackIfDefenderHasPower !== null && hasUntappedCreatureOfPower(state, defender, ch.cantAttackIfDefenderHasPower)) {
    return { card: id, reason: `${ch.name} can't attack if defending player controls an untapped creature with power ${ch.cantAttackIfDefenderHasPower} or greater` };
  }
  // "Can't attack you or planeswalkers you control" (D1537): that player, and so their planeswalkers too.
  if (ch.cantAttackSeats.includes(defender)) {
    return { card: id, reason: `${ch.name} can't attack ${state.seats[defender]?.name ?? 'that player'} or their planeswalkers` };
  }
  if (!ch.goadedBy.includes(defender)) return null;
  /*
    Only a player it may legally attack counts as somebody else (D1540, CR 508.1d): goaded by one
    player and under another's "can't attack you" (a Vow), it may attack the goader, since the
    requirement cannot be met by an attack the restriction forbids.
  */
  const elsewhere = state.seats.some((s) => (
    s.index !== seat && !s.eliminated && !ch.goadedBy.includes(s.index) && !ch.cantAttackSeats.includes(s.index)
  ));
  if (!elsewhere) return null;
  return {
    card: id,
    reason: `${ch.name} was goaded and must attack another player if able`,
  };
}

/**
 * The defenders a creature this seat controls may legally be aimed at, in seat order.
 *
 * The table's half of `attackAimIssue`: a player should never be able to build an attack the
 * engine then throws out, so the aim it may not choose has to travel with the declaration rather
 * than be discovered by pressing confirm.
 */
export function legalDefenders(state: GameState, id: string, seat: SeatIndex): SeatIndex[] {
  return state.seats
    .filter((s) => s.index !== seat && !s.eliminated)
    .filter((s) => attackAimIssue(state, id, seat, s.index) === null)
    .map((s) => s.index);
}

/**
 * The blockers whose order the attacking player should be asked about (CR 509.2), or none.
 *
 * Asked only when the answer can change something, which is the same line D91 drew for trigger
 * order: two or more blockers, and a budget that kills *some* of them but not all. With power
 * enough for everybody the whole block dies whatever the order; with power below the cheapest
 * nothing does. In between, which creatures die is a real decision and it is the attacking
 * player's.
 *
 * Deathtouch is included rather than excluded: it makes every blocker cost one, so the *count*
 * that die is fixed — but which ones is still a choice, and with a 1/1 deathtoucher blocked by a
 * 2/2 and a 7/7 it is the whole decision.
 *
 * Prevention is read as the rules read it: a Fog Bank still has to be *assigned* lethal damage
 * before anything gets past it (CR 702.19b), so it spends the budget here even though it will not
 * die. That makes the question "whose damage gets spent where", which is what the order is.
 */
/**
 * The combat damage a creature assigns (CR 510.1a): its power, or its toughness under a Doran
 * (D1318, `assignsByToughness`). Every damage assignment in this file reads it; a comparison of
 * power with power (a "weaker" creature can't block) still reads power.
 */
export function combatDamageOf(ch: { readonly power: number; readonly toughness: number; readonly assignsByToughness?: true }): number {
  return ch.assignsByToughness === true ? ch.toughness : ch.power;
}

export function damageOrderChoice(state: GameState, attack: CombatAttack): string[] | null {
  const blockers = attack.blockers.filter((id) => creatureOf(state, id) !== null);
  if (blockers.length < 2) return null;
  const attacker = creatureOf(state, attack.attacker);
  if (attacker === null || combatDamageOf(attacker.ch) <= 0) return null;
  const deathtouch = attacker.ch.keywords.has('deathtouch');
  const costs = blockers.map((id) => {
    const blocker = creatureOf(state, id)!;
    return deathtouch ? 1 : Math.max(1, blocker.ch.toughness - blocker.inst.damage);
  });
  const total = costs.reduce((n, c) => n + c, 0);
  const cheapest = Math.min(...costs);
  if (combatDamageOf(attacker.ch) >= total) return null;
  if (combatDamageOf(attacker.ch) < cheapest) return null;
  return blockers;
}

/**
 * Every attack of this seat's that still owes a damage assignment order.
 *
 * And every blocked attacker that may assign its damage as though it weren't blocked (D770, CR
 * 510.1c), marked `mayGoUnblocked`: the choice is made with the order, by the same player at the
 * same moment, so it is asked in the same question. Such an entry lists its living blockers even
 * when there is only one, or when the order would not matter.
 */
export function damageOrdersOwed(
  state: GameState, seat: SeatIndex,
): { attacker: string; blockers: string[]; mayGoUnblocked?: true }[] {
  const owed: { attacker: string; blockers: string[]; mayGoUnblocked?: true }[] = [];
  for (const attack of state.combat.attacks) {
    if (state.instances[attack.attacker]?.zoneSeat !== seat) continue;
    const blockers = damageOrderChoice(state, attack);
    const attacker = creatureOf(state, attack.attacker);
    const living = attack.blockers.filter((id) => creatureOf(state, id) !== null);
    if (attacker !== null && attacker.ch.assignsAsUnblocked && combatDamageOf(attacker.ch) > 0 && living.length > 0) {
      owed.push({ attacker: attack.attacker, blockers: blockers ?? living, mayGoUnblocked: true });
      continue;
    }
    if (blockers !== null) owed.push({ attacker: attack.attacker, blockers });
  }
  return owed;
}

/**
 * Whether `blocker` may block `attacker`.
 *
 * Evasion is checked from the attacker's keywords against the blocker's: flying can only be blocked
 * by flying or reach, and menace needs two blockers (checked separately, since it is about the
 * whole block rather than one blocker).
 */
/**
 * One printed blocker clause, as the words a player reads in the refusal.
 *
 * The message is the only place a player finds out *why* a block was turned down, and "can't be
 * blocked" on its own is the least useful thing this engine could say about a Thorn Elemental. So
 * each clause says itself back in the printed phrasing (D498).
 */
function blockerClauseText(clause: BlockerClause): string {
  switch (clause.kind) {
    case 'power':
      return `creatures with power ${clause.n} or ${clause.cmp === 'at-most' ? 'less' : 'greater'}`;
    case 'colour': return `${COLOUR_NAMES[clause.colour] ?? clause.colour} creatures`;
    case 'type': return `${clause.type} creatures`;
    case 'subtype': return `${clause.subtype}s`;
    case 'supertype': return `${clause.supertype} creatures`;
    case 'keyword': return `creatures with ${clause.keyword}`;
    // The two relational clauses (D551). Worded from the attacker's side, because that is the
    // creature every message naming them is about: "it" is the one that prints the restriction.
    case 'shares-a-colour': return 'creatures that share a color with it';
    case 'power-vs':
      return clause.cmp === 'at-most'
        ? 'creatures with power no greater than its own'
        : 'creatures with greater power';
    default: return 'those creatures';
  }
}

/** The colour words a refusal message uses, which are the words the cards print. */
const COLOUR_NAMES: Readonly<Record<string, string>> = Object.freeze({
  W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green',
});

export function canBlock(state: GameState, blockerId: string, attackerId: string, seat: SeatIndex): CombatIssue | null {
  const blocker = creatureOf(state, blockerId, seat);
  if (blocker === null) return { card: blockerId, reason: 'not a creature you control' };
  if (blocker.inst.tapped) return { card: blockerId, reason: `${blocker.ch.name} is tapped` };
  if (blocker.ch.cantBlock) return { card: blockerId, reason: `${blocker.ch.name} can't block` };

  const attacker = creatureOf(state, attackerId);
  if (attacker === null) return { card: blockerId, reason: 'that attacker is gone' };
  // "Target creature can't block ~ this turn" (D1323): that one attacker only.
  if ((blocker.ch.cantBlockAttackers ?? []).includes(attackerId)) {
    return { card: blockerId, reason: `${blocker.ch.name} can't block ${attacker.ch.name} this turn` };
  }
  if (attacker.ch.keywords.has('flying') && !blocker.ch.keywords.has('flying') && !blocker.ch.keywords.has('reach')) {
    return { card: blockerId, reason: `${blocker.ch.name} can't block a flier` };
  }
  // "Creatures with power less than ~'s power can't block it" (D943), compared as they are now.
  if (attacker.ch.weakerCantBlock && blocker.ch.power < attacker.ch.power) {
    return { card: blockerId, reason: `${blocker.ch.name} has less power than ${attacker.ch.name}` };
  }
  // D850: a Champion of Lambholt its controller has, compared against the Champion's power.
  for (const id of listAt(state, zoneKey(attacker.inst.zoneSeat, 'battlefield'))) {
    const champion = creatureOf(state, id);
    if (champion !== null && champion.ch.weakerCantBlockYours && blocker.ch.power < champion.ch.power) {
      return { card: blockerId, reason: `${blocker.ch.name} has less power than ${champion.ch.name}` };
    }
  }
  // The one piece of evasion in this pool that is not a keyword, so it is read off the attacker
  // rather than compared keyword to keyword. Wall is a creature type, not an ability: a Wall of
  // Air stopped by this is stopped for what it *is*.
  // Protection from a colour stops a creature of that colour blocking it (CR 702.16b) — read off
  // the *attacker*, like the Wall clause below: protection is a fact about the creature that has
  // it, and here it is the attacking creature that cannot be blocked.
  if (protectionApplies(state, attacker.ch.protectionFrom, blockerId, attacker.ch.protectionQualities)) {
    return { card: blockerId, reason: `${attacker.ch.name} has protection from ${blocker.ch.name}'s colour` };
  }
  if (attacker.ch.cantBeBlockedByWalls && hasSubtype(blocker.ch.typeLine, 'wall')) {
    return { card: blockerId, reason: `${attacker.ch.name} can't be blocked by Walls` };
  }
  /*
    Printed blocker restrictions — the ban list and the allow list (D498).

    Read off the **attacker**, like the Wall clause above and protection before it: a sentence about
    who may block this creature is a fact about the creature that prints it. Both are checked here
    because both are the same question asked from opposite ends, and both are a *list*: a ban
    refuses a blocker matching any clause, an allow list refuses one matching none.

    After the Wall clause and before the bare "can't be blocked", which is only an ordering of
    reasons rather than of rules — every one of these refuses the block, and the player reads
    whichever message comes first. Put together so a card printing both a ban and the keyword gets
    the more specific sentence.
  */
  const banned = attacker.ch.cantBeBlockedBy
    .find((clause) => clauseMatches(clause, blocker.ch, attacker.ch));
  if (banned !== undefined) {
    return {
      card: blockerId,
      reason: `${attacker.ch.name} can't be blocked by ${blockerClauseText(banned)}`,
    };
  }
  const allowed = attacker.ch.blockableOnlyBy;
  if (allowed !== null
    && !allowed.some((clause) => clauseMatches(clause, blocker.ch, attacker.ch))) {
    return {
      card: blockerId,
      reason: `${attacker.ch.name} can't be blocked except by `
        + allowed.map(blockerClauseText).join(' or '),
    };
  }
  /*
    And the same question from the other end: what this *blocker* may block (D500).

    Read off the **blocker** and asked about the attacker, which is the whole reason these are two
    more fields rather than a reuse of the two above. A Percher with "can block only creatures with
    flying" is not unblockable and does not stop fliers blocking it; it is a ground body that may
    only be put in front of a flier. Fold the two directions into one pair of lists and every card
    in this family gains evasion it does not print.

    Checked after the attacker's own restrictions for the same reason that ordering is: all of them
    refuse the block, and the player sees whichever reason comes first. The attacker's are the ones
    a player is more likely to have forgotten, so they speak first.
  */
  const cannot = blocker.ch.cantBlockThese
    .find((clause) => clauseMatches(clause, attacker.ch, blocker.ch));
  if (cannot !== undefined) {
    return {
      card: blockerId,
      reason: `${blocker.ch.name} can't block ${blockerClauseText(cannot)}`,
    };
  }
  const only = blocker.ch.blocksOnly;
  if (only !== null && !only.some((clause) => clauseMatches(clause, attacker.ch, blocker.ch))) {
    return {
      card: blockerId,
      reason: `${blocker.ch.name} can block only ${only.map(blockerClauseText).join(' or ')}`,
    };
  }
  // Shadow's second half (CR 702.28c), and the only keyword rule in this engine that restricts what
  // the creature carrying it may block. Read off the blocker, like the printed pair above.
  for (const rule of keywordBlockRules(blocker.ch)) {
    const clauses = rule.blocksOnly;
    if (clauses === undefined) continue;
    if (!clauses.some((clause) => clauseMatches(clause, attacker.ch, blocker.ch))) {
      return {
        card: blockerId,
        reason: `${blocker.ch.name} has ${rule.keyword}, so it can block only `
          + clauses.map(blockerClauseText).join(' or '),
      };
    }
  }
  /*
    Keyword evasion whose rule is a list: fear, shadow and horsemanship (D501).

    Applied **alongside** the printed lists above rather than merged into them, which is the point
    of keeping `KEYWORD_BLOCK_RULES` separate — see its docblock, and Dauthi Horror, which prints
    shadow and a printed ban and is entitled to both. Every rule the attacker carries has to be
    answered, and the clauses inside one rule are alternatives.
  */
  for (const rule of keywordBlockRules(attacker.ch)) {
    const clauses = rule.blockedOnlyBy;
    if (clauses === undefined) continue;
    // "Can block creatures with shadow as though it had shadow" (D1642): the blocker answers shadow's rule.
    if (rule.keyword === 'shadow' && blocker.ch.blocksAsShadow) continue;
    if (!clauses.some((clause) => clauseMatches(clause, blocker.ch, attacker.ch))) {
      return {
        card: blockerId,
        reason: `${attacker.ch.name} has ${rule.keyword}, so it can't be blocked except by `
          + clauses.map(blockerClauseText).join(' or '),
      };
    }
  }
  // "Can't be blocked", with nothing after it. Nothing on the blocker's side can answer it, which
  // is why it is read here and not compared against anything.
  if (attacker.ch.cantBeBlocked) {
    return { card: blockerId, reason: `${attacker.ch.name} can't be blocked` };
  }
  /*
    Landwalk (CR 702.14), and the only evasion in this engine whose answer is on the *defending*
    player's battlefield.

    Everything else here compares the attacker with the blocker. Islandwalk compares the attacker
    with the lands of whoever is declaring blocks — so a River Boa is unblockable against the two
    blue decks and an ordinary 2/1 against the rest, and the same creature changes from one block
    to the next as lands arrive. Checked at the moment a block is offered, which is also when the
    rules check it: a player who cracks their last Island after blockers are declared has still
    blocked.
  */
  /*
    And the same question with any permanent (D1486): "can't be blocked as long as defending player
    controls an artifact", "… three or more artifacts", "… an untapped land".
  */
  for (const rule of attacker.ch.evadesWhileDefender) {
    const count = listAt(state, zoneKey(seat, 'battlefield')).filter((id) => {
      const inst = state.instances[id];
      if (inst === undefined || (rule.untapped === true && inst.tapped)) return false;
      const ch = characteristicsOf(state, inst);
      return rule.types.every((type) => hasType(ch.typeLine, type));
    }).length;
    if (count >= rule.atLeast) {
      return { card: blockerId, reason: `${attacker.ch.name} can't be blocked while you control ${rule.atLeast === 1 ? 'a' : `${rule.atLeast} or more`} ${rule.untapped === true ? 'untapped ' : ''}${rule.types.join(' ')}${rule.atLeast === 1 ? '' : 's'}` };
    }
  }
  if (attacker.ch.landwalk.length > 0) {
    for (const id of listAt(state, zoneKey(seat, 'battlefield'))) {
      const inst = state.instances[id];
      if (inst === undefined) continue;
      const ch = characteristicsOf(state, inst);
      if (!ch.isLand) continue;
      // And nonbasic, legendary and snow landwalk (D2215): see `landwalkOver`.
      const walked = attacker.ch.landwalk.find((walk) => landwalkOver(ch.typeLine, walk));
      if (walked !== undefined) {
        return {
          card: blockerId,
          reason: `${attacker.ch.name} can't be blocked while you control a ${walked === 'Nonbasic' ? 'nonbasic land' : walked === 'Legendary' ? 'legendary land' : walked}`,
        };
      }
    }
  }
  return null;
}

/**
 * How many creatures it takes to block this one at all: two with menace (CR 702.110a), three with
 * "can't be blocked except by three or more creatures" (D1491), and one otherwise.
 */
export function blockersNeeded(ch: Pick<Characteristics, 'keywords' | 'blockedByThree'>): number {
  if (ch.blockedByThree) return 3;
  return ch.keywords.has('menace') ? 2 : 1;
}

/** Menace, and D1491's three: a creature that needs N blockers takes none or at least N. */
export function menaceSatisfied(state: GameState, attack: CombatAttack): boolean {
  const attacker = creatureOf(state, attack.attacker);
  if (attacker === null) return true;
  const need = blockersNeeded(attacker.ch);
  if (need <= 1) return true;
  return attack.blockers.length === 0 || attack.blockers.length >= need;
}

/**
 * "Can't be blocked by more than one creature" (D937, CR 509.1b): menace's opposite, about the
 * count of a whole declaration rather than about any one blocker.
 */
export function singleBlockSatisfied(state: GameState, attack: CombatAttack): boolean {
  const attacker = creatureOf(state, attack.attacker);
  if (attacker === null || !attacker.ch.blockedByOne) return true;
  return attack.blockers.length <= 1;
}

/** One creature blocking one attacker, as a declaration lists it. */
export interface BlockEntry { readonly blocker: string; readonly attacker: string }

/**
 * The blocking requirements this seat's declaration is held to (CR 509.1c, D913), precomputed
 * once: which blocker may block which attacker, and every requirement in play. `null` when there is
 * none, which is nearly every combat, so the checks below cost nothing then.
 */
function blockRequirements(state: GameState, seat: SeatIndex) {
  const attackers = state.combat.attacks.filter((a) => a.defender === seat).map((a) => a.attacker);
  const blockers = legalBlockers(state, seat);
  if (attackers.length === 0 || blockers.length === 0) return null;
  const chOf = (id: string) => characteristicsOf(state, state.instances[id]!);
  const mustBlock = blockers.filter((y) => chOf(y).mustBlock);
  const asked = blockers.flatMap((y) => chOf(y).mustBlockAttackers.map((a) => ({ blocker: y, attacker: a })));
  const lured = attackers.filter((a) => state.instances[a] !== undefined && chOf(a).lure);
  const mustBeBlocked = attackers.filter((a) => state.instances[a] !== undefined && chOf(a).mustBeBlocked);
  // Asked before the table of who may block whom, which is the expensive half.
  if (mustBlock.length + asked.length + lured.length + mustBeBlocked.length === 0) return null;
  const able = new Map(blockers.map((y) => [y, new Set(attackers.filter((a) => canBlock(state, y, a, seat) === null))]));
  const named = asked.filter((r) => able.get(r.blocker)!.has(r.attacker));
  // Each attacker that needs more than one blocker, with how many (menace two, D1491's three).
  const menace = new Map(attackers.filter((a) => state.instances[a] !== undefined && blockersNeeded(chOf(a)) > 1)
    .map((a) => [a, blockersNeeded(chOf(a))] as const));
  // And the attackers no more than one creature may block (D937), a restriction the search keeps.
  const single = new Set(attackers.filter((a) => state.instances[a] !== undefined && chOf(a).blockedByOne));
  return { attackers, blockers, able, mustBlock, named, lured, mustBeBlocked, menace, single };
}

type Requirements = NonNullable<ReturnType<typeof blockRequirements>>;

/** How many of the requirements a declaration obeys: the number CR 509.1c says to maximise. */
function obeyed(req: Requirements, blocks: readonly BlockEntry[]): number {
  const blocking = new Map(blocks.map((b) => [b.blocker, b.attacker]));
  let n = req.mustBlock.filter((y) => blocking.has(y)).length;
  n += req.named.filter((r) => blocking.get(r.blocker) === r.attacker).length;
  // Lure is a requirement on each creature able to block the lured one (CR 509.1c).
  for (const a of req.lured) n += req.blockers.filter((y) => req.able.get(y)!.has(a) && blocking.get(y) === a).length;
  n += req.mustBeBlocked.filter((a) => blocks.some((b) => b.attacker === a)).length;
  return n;
}

/**
 * A declaration's count restrictions, asked of a candidate rather than of the board: menace
 * (CR 702.110b), "can't be blocked except by three or more creatures" (D1491) and "can't be blocked
 * by more than one creature" (D937).
 */
function menaceHolds(req: Requirements, blocks: readonly BlockEntry[]): boolean {
  return [...req.menace].every(([a, need]) => {
    const n = blocks.filter((b) => b.attacker === a).length;
    return n === 0 || n >= need;
  }) && [...req.single].every((a) => blocks.filter((b) => b.attacker === a).length <= 1);
}

/**
 * A legal declaration that obeys more requirements than `blocks` does, made by moving one creature
 * to block another attacker (two, when the attacker has menace; three, D1491's), or `null` when
 * there is none.
 *
 * CR 509.1c asks for the **maximum** number of requirements obeyed without breaking a restriction.
 * This asks the local form of that question, one or two creatures moved at a time, which is every
 * board a printed requirement makes in practice: the requirements are each about one blocker or
 * one attacker, and fixing one never needs more than a creature or a menace pair moved. Stated
 * rather than hidden: a board where only a three-creature rearrangement does better would be
 * accepted as it was declared.
 */
function betterBlocks(req: Requirements, blocks: readonly BlockEntry[]): { blocks: BlockEntry[]; blocker: string; attacker: string } | null {
  const now = obeyed(req, blocks);
  const moved = (from: readonly BlockEntry[], y: string, a: string): BlockEntry[] => [
    ...from.filter((b) => b.blocker !== y), { blocker: y, attacker: a },
  ];
  for (const y of req.blockers) {
    for (const a of req.able.get(y)!) {
      if (blocks.some((b) => b.blocker === y && b.attacker === a)) continue;
      const one = moved(blocks, y, a);
      if (menaceHolds(req, one)) {
        if (obeyed(req, one) > now) return { blocks: one, blocker: y, attacker: a };
        continue;
      }
      const need = req.menace.get(a);
      if (need === undefined) continue;
      for (const y2 of req.blockers) {
        if (y2 === y || !req.able.get(y2)!.has(a) || one.some((b) => b.blocker === y2 && b.attacker === a)) continue;
        let more = moved(one, y2, a);
        /*
          D1491: an attacker that needs three takes a third as well, the first other creature able
          to block it. One greedy pick rather than every pair, which finds the improvement whenever
          enough creatures are free to make one.
        */
        for (const y3 of req.blockers) {
          if (more.filter((b) => b.attacker === a).length >= need) break;
          if (y3 === y || y3 === y2 || !req.able.get(y3)!.has(a) || more.some((b) => b.blocker === y3 && b.attacker === a)) continue;
          more = moved(more, y3, a);
        }
        if (menaceHolds(req, more) && obeyed(req, more) > now) return { blocks: more, blocker: y, attacker: a };
      }
    }
  }
  return null;
}

/**
 * Why this declaration breaks a blocking requirement (CR 509.1c, D913), or `null` if it obeys as
 * many as it can. The engine refuses a declaration with an issue, so a player is told which
 * creature has to block what.
 */
export function blockRequirementIssue(
  state: GameState, seat: SeatIndex, blocks: readonly BlockEntry[],
): CombatIssue | null {
  const req = blockRequirements(state, seat);
  if (req === null) return null;
  const better = betterBlocks(req, blocks);
  if (better === null) return null;
  const name = (id: string) => characteristicsOf(state, state.instances[id]!).name;
  const { blocker, attacker } = better;
  const unblocked = !blocks.some((b) => b.attacker === attacker);
  const reason = req.mustBeBlocked.includes(attacker) && unblocked
    ? `${name(attacker)} must be blocked if able`
    : req.mustBlock.includes(blocker) && !blocks.some((b) => b.blocker === blocker)
      ? `${name(blocker)} must block this combat if able`
      : `${name(blocker)} must block ${name(attacker)} if able`;
  return { card: blocker, reason };
}

/**
 * The same declaration changed as little as it takes to obey the blocking requirements (D913): each
 * step is the move `blockRequirementIssue` would have named. For the computer's own declarations,
 * which are chosen for value and then made legal, the way `forcedAttackers` is folded into an attack.
 */
/**
 * "~ can't attack alone" / "can't block alone" (D1128, CR 506.5): the reason a declaration of these
 * creatures is illegal, or null. Only a declaration of exactly one creature can break it, and only
 * when that creature says so and still has its abilities.
 */
export function aloneIssue(state: GameState, ids: readonly string[], kind: 'attack' | 'block'): string | null {
  const distinct = [...new Set(ids)];
  if (distinct.length !== 1) return null;
  const inst = state.instances[distinct[0]!];
  if (inst === undefined || inst.faceDown || allAbilitiesLost(state, inst)) return null;
  if (scriptOfCard(state.cardDefs[inst.defKey])?.cantAlone?.[kind] !== true) return null;
  return `${characteristicsOf(state, inst).name} can't ${kind} alone`;
}

export function meetBlockRequirements(
  state: GameState, seat: SeatIndex, blocks: readonly BlockEntry[],
): BlockEntry[] {
  const req = blockRequirements(state, seat);
  let out = [...blocks];
  if (req === null) return out;
  // Each step obeys strictly more requirements, so this ends; the bound is a guard, not a limit.
  for (let i = 0; i < 64; i++) {
    const better = betterBlocks(req, out);
    if (better === null) break;
    out = better.blocks;
  }
  return out;
}

/** A bot's blocks with a lone "can't block alone" creature taken out (D1128). */
export function withoutLoneBlock(state: GameState, blocks: readonly BlockEntry[]): BlockEntry[] {
  const capped = withinBlockLimit(state, blocks);
  return aloneIssue(state, capped.map((b) => b.blocker), 'block') === null ? capped : [];
}

/** The attack and block limits on the battlefield (D1412), the strictest of each. */
function combatLimits(state: GameState): {
  readonly attack?: number; readonly block?: number; readonly you: readonly { readonly seat: SeatIndex; readonly n: number }[];
} {
  let attack: number | undefined;
  let block: number | undefined;
  const you: { seat: SeatIndex; n: number }[] = [];
  for (const seat of state.seats) {
    for (const id of listAt(state, zoneKey(seat.index, 'battlefield'))) {
      const inst = state.instances[id];
      if (inst === undefined || inst.faceDown || allAbilitiesLost(state, inst)) continue;
      const script = scriptOfCard(state.cardDefs[inst.defKey]);
      if (script?.attackLimit !== undefined) attack = Math.min(attack ?? script.attackLimit, script.attackLimit);
      if (script?.blockLimit !== undefined) block = Math.min(block ?? script.blockLimit, script.blockLimit);
      if (script?.attackYouLimit !== undefined) you.push({ seat: inst.zoneSeat, n: script.attackYouLimit });
    }
  }
  return { ...(attack === undefined ? {} : { attack }), ...(block === undefined ? {} : { block }), you };
}

/** Why this attack declaration breaks an attack limit (D1412), or null. */
export function attackLimitIssue(
  state: GameState, entries: readonly { readonly attacker: string; readonly defender: SeatIndex; readonly planeswalker?: string }[],
): string | null {
  const limits = combatLimits(state);
  const count = new Set(entries.map((entry) => entry.attacker)).size;
  if (limits.attack !== undefined && count > limits.attack) {
    return `no more than ${limits.attack} creature${limits.attack === 1 ? '' : 's'} can attack each combat`;
  }
  for (const cap of limits.you) {
    const atThem = entries.filter((entry) => entry.defender === cap.seat && entry.planeswalker === undefined).length;
    if (atThem > cap.n) return `no more than ${cap.n} creature${cap.n === 1 ? '' : 's'} can attack that player each combat`;
  }
  return null;
}

/** Why these blockers, with those other defenders already declared this combat, break a block limit (D1412), or null. */
export function blockLimitIssue(state: GameState, seat: SeatIndex, blockers: readonly string[]): string | null {
  const limits = combatLimits(state);
  if (limits.block === undefined) return null;
  const already = state.combat.attacks.filter((a) => a.defender !== seat).flatMap((a) => a.blockers);
  const count = new Set([...already, ...blockers]).size;
  return count > limits.block ? `no more than ${limits.block} creature${limits.block === 1 ? '' : 's'} can block each combat` : null;
}

/** An attack plan cut down to the attack limits (D1412), keeping the entries in order. */
export function withinAttackLimit<T extends { readonly attacker: string; readonly defender: SeatIndex; readonly planeswalker?: string }>(
  state: GameState, plan: readonly T[],
): T[] {
  const kept: T[] = [];
  for (const entry of plan) if (attackLimitIssue(state, [...kept, entry]) === null) kept.push(entry);
  return kept;
}

/** A block declaration cut down to the block limit (D1412), keeping the entries in order. */
function withinBlockLimit(state: GameState, blocks: readonly BlockEntry[]): BlockEntry[] {
  const seat = blocks[0] === undefined ? undefined : state.instances[blocks[0].blocker]?.zoneSeat;
  if (seat === undefined) return [...blocks];
  const kept: BlockEntry[] = [];
  for (const entry of blocks) {
    if (blockLimitIssue(state, seat, [...kept.map((b) => b.blocker), entry.blocker]) === null) kept.push(entry);
  }
  return kept;
}

/**
 * Flanking (CR 702.25a): the -1/-1 every blocker without flanking takes for blocking a flanker.
 *
 * "Whenever a creature without flanking blocks this creature, that creature gets -1/-1 until end of
 * turn." Called by `declareBlockers` once the declaration is settled, which is myriad's arrangement
 * — the keyword is the declaration in `KEYWORDS` and a combat function is the implementation, for
 * the reason that docblock gives: the rule has to ask a **blocker** whether it has flanking, and
 * only `characteristicsOf(...).keywords` can answer that. A per-card trigger could emit the penalty
 * and could not ask the question, so granted flanking (Sidewinder Sliver, Cavalry Master, Jabari's
 * Banner) and lost flanking (Barbed Foliage) would all be invisible to it.
 *
 * **What the arrangement costs**, stated rather than hidden: in the rules this is a triggered
 * ability, so each instance goes on the stack and both players get priority before it resolves.
 * Here the penalty lands as part of the declaration. The board ends up the same — the -1/-1 is in
 * place before combat damage either way, which is the whole point of the keyword — but a player
 * cannot answer the trigger itself, only the declaration. The same simplification the batched
 * `blocking-creature` events already make (D482).
 *
 * **One pump per attacker rather than one per blocker**, which is not a shortcut: in the rules the
 * ability triggers once for each creature that blocks and gives that creature -1/-1, so three
 * blockers take -1/-1 each. One `pump` over the three is the same board. What it is *not* is
 * cumulative flanking (CR 702.25b) — a creature with flanking twice would give -2/-2, and a
 * `ReadonlySet` cannot hold a count. No legal card prints the line twice (measured), so nothing in
 * this pool can tell; `KEYWORDS`' own note records it.
 *
 * `defender` is the seat that just declared, so a pod's other combats are left alone.
 */
export function flankingPenalties(
  state: GameState, attacks: readonly CombatAttack[], defender: SeatIndex,
): GameState {
  let next = state;
  for (const attack of attacks) {
    if (attack.defender !== defender || attack.blockers.length === 0) continue;
    const attacker = next.instances[attack.attacker];
    if (attacker === undefined) continue;
    if (!characteristicsOf(next, attacker).keywords.has('flanking')) continue;
    // Read off the live characteristics rather than the printed text, so a blocker *granted*
    // flanking this turn is spared and one that just lost it is not.
    const shrink = attack.blockers.filter((id) => {
      const blocker = next.instances[id];
      return blocker !== undefined
        && !characteristicsOf(next, blocker).keywords.has('flanking');
    });
    next = pump(next, shrink, attack.attacker, state.activeSeat, { power: -1, toughness: -1 });
  }
  return next;
}

/** Attacking taps the creature, unless it has vigilance. */
export function tapAttackers(state: GameState, combat: CombatState): GameState {
  let next = state;
  for (const attack of combat.attacks) {
    const found = creatureOf(next, attack.attacker);
    if (found === null || found.ch.keywords.has('vigilance')) continue;
    next = {
      ...next,
      instances: { ...next.instances, [attack.attacker]: { ...found.inst, tapped: true } },
    };
  }
  return next;
}

/** True when any creature in combat has first or double strike, so the extra step is needed. */
export function needsFirstStrikeStep(state: GameState, combat: CombatState): boolean {
  const ids = combat.attacks.flatMap((a) => [a.attacker, ...a.blockers]);
  return ids.some((id) => {
    const found = creatureOf(state, id);
    if (found === null) return false;
    return found.ch.keywords.has('first strike') || found.ch.keywords.has('double strike');
  });
}

const dealsInStep = (ch: Characteristics, firstStrike: boolean): boolean =>
  firstStrike
    ? ch.keywords.has('first strike') || ch.keywords.has('double strike')
    : !ch.keywords.has('first strike') || ch.keywords.has('double strike');

/**
 * Deals one combat damage step.
 *
 * An unblocked attacker hits the defending player. A blocked one divides its power among its
 * blockers in the order its controller chose, assigning lethal damage to each before moving on
 * (CR 510.1c) — with deathtouch, one point is lethal (CR 702.2c). Trample lets the excess through
 * to the player. Blockers always hit the attacker they are blocking.
 *
 * An attacker that was blocked but whose blockers have all gone deals no damage: it is still
 * "blocked", which is the rule that makes a chump block work even if the chump dies first.
 */
/**
 * What an unblocked attack hits: the planeswalker it was aimed at, or the player.
 *
 * The planeswalker has to still be there — it can be killed, bounced or stolen between the
 * declaration and the damage step, and CR 506.4 says an attack whose planeswalker has gone deals
 * no combat damage at all rather than falling through to its controller.
 *
 * **Not pinned to an object the way the attacker and the blockers are** (`sameObject` below), and
 * that is a reachability judgement rather than an oversight: a planeswalker that left and came
 * back in this window would be a new object the attack can no longer be aimed at (CR 400.7), and
 * nothing in this pool can produce one. Both immediate blinks — Cloudshift and Soulherder's
 * end-step trigger — say "target **creature** you control", and Flickerwisp gives its card
 * back at the next end step, which is after combat. Give the pool a blink that takes a permanent
 * and returns it at once, and this line needs `attack.planeswalkerSeq` beside the other two.
 */
function defenderTarget(state: GameState, attack: CombatAttack): Target {
  if (attack.planeswalker === undefined) return { kind: 'player', seat: attack.defender };
  const walker = state.instances[attack.planeswalker];
  if (walker === undefined || walker.zone !== 'battlefield' || walker.zoneSeat !== attack.defender) {
    return { kind: 'card', id: '' };
  }
  return { kind: 'card', id: attack.planeswalker };
}

/**
 * Whether the permanent named in combat is still the object that was declared.
 *
 * A permanent that leaves the battlefield is removed from combat (CR 506.4), and the card that
 * comes back is a new object (CR 400.7) — so a creature blinked out and straight back is not an
 * attacking creature any more, even though the engine keeps its id. Without this, a Cloudshift on
 * your own blocked attacker would get its damage through.
 */
const sameObject = (state: GameState, id: string, seq: number | undefined): boolean =>
  seq === undefined || (state.instances[id]?.objectSeq ?? 0) === seq;

/**
 * Combat damage aimed at a player, recorded when it actually lands.
 *
 * "Whenever ~ deals combat damage to a player" needs two things nothing else in the engine knows:
 * which creature dealt it, and to whom. A life total going down says neither — so unlike a death,
 * an arrival or a tap, this one is **recorded** here rather than found by comparing, and `settle`
 * announces it the way it announces the other three.
 *
 * Recorded only if the damage **landed**, which is the whole of "deals damage": a swing stopped by
 * a Fog, eaten by a prevention shield or turned aside by protection deals nothing, and a Thieving
 * Magpie whose damage was prevented draws no card. The seat is read from the target rather than
 * from the attack, so a trample over a blocker in front of a *planeswalker* records nothing —
 * loyalty is not a player.
 *
 * **Landed means life *or* poison moved (D555).** This used to ask about the life total alone,
 * which was the right question until infect: an infect source's damage to a player is poison
 * instead of life (CR 702.90b), so its hit moved no life, was never recorded, and every "whenever
 * ~ deals combat damage to a player" trigger on an infect creature was silent. The damage is dealt
 * either way — infect changes what being dealt it does, not whether it happened (CR 120.3b) — and
 * `dealDamage`'s own commander-damage tally already says so two hundred lines from here. Whispering
 * Specter prints both halves on one card; a Tainted Strike or a Grafted Exoskeleton on anything
 * with a damage trigger is the same case.
 */
function hit(
  state: GameState,
  target: Target,
  amount: number,
  opts: Parameters<typeof dealDamage>[3],
  attacker: string,
): GameState {
  const next = dealDamage(state, target, amount, opts);
  /*
    A hit on a planeswalker (D961), recorded with its flag for "… to a player or planeswalker".
    Landed means loyalty went down (or the walker is gone, the damage having taken it all).
  */
  if (target.kind === 'card') {
    const walker = state.instances[target.id];
    if (walker === undefined || walker.zone !== 'battlefield'
      || !characteristicsOf(state, walker).typeLine.types.some((t) => t.toLowerCase() === 'planeswalker')) return next;
    const after = next.instances[target.id];
    const lost = (walker.counters['loyalty'] ?? 0) - (after?.zone === 'battlefield' ? after.counters['loyalty'] ?? 0 : 0);
    if (lost <= 0) return next;
    return {
      ...next,
      dealtCombatDamage: [...next.dealtCombatDamage, {
        creature: attacker, defender: walker.zoneSeat, amount: lost, planeswalker: true,
      }],
    };
  }
  if (target.kind !== 'player') return next;
  const before = state.seats[target.seat];
  const after = next.seats[target.seat];
  if (before === undefined || after === undefined) return next;
  if (after.life >= before.life && after.poison <= before.poison) return next;
  /*
    Toxic (CR 702.164a): "players dealt combat damage by this creature also get N poison counters".

    Here because this is the one place in the engine that knows all three facts the sentence needs —
    the damage was **combat** damage, it was dealt to a **player**, and it actually **landed** — and
    every one of them is already established by the lines above. N poison regardless of how much
    damage it was: one point and ten points are both "dealt combat damage".

    Not a trigger, on purpose. Toxic is a static ability, so the counters arrive with the damage
    and a player on nine poison is dead as the hit lands rather than a priority pass later.

    Read off `state`, the board as the damage was dealt, rather than `next` — a creature that died
    to the same simultaneous damage still dealt its own, and its toxic with it.
  */
  const dealer = state.instances[attacker];
  const dealt = dealer === undefined ? undefined : characteristicsOf(state, dealer);
  const toxic = dealt?.toxic ?? 0;
  // Toxic is poison counters, which a player who can't get them doesn't (D1451).
  const poisoned = toxic > 0 && !playerCountersPrevented(next, target.seat, 'poison')
    ? replaceSeat(next, target.seat, { poison: clampValue(after.poison + toxic) })
    : next;
  return {
    ...poisoned,
    // How much landed (D903): life lost, or poison given by infect (not toxic, which is not damage).
    dealtCombatDamage: [...poisoned.dealtCombatDamage, {
      creature: attacker, defender: target.seat,
      amount: Math.max(before.life - after.life, after.poison - before.poison),
    }],
    // Prowl's and freerunning's fact (D935): who hit a player this turn, with what types.
    ...(dealer === undefined || dealt === undefined ? {} : {
      combatHitsThisTurn: {
        ...(poisoned.combatHitsThisTurn ?? {}),
        [String(dealer.zoneSeat)]: [
          ...(poisoned.combatHitsThisTurn?.[String(dealer.zoneSeat)] ?? []),
          {
            subtypes: dealt.typeLine.subtypes.filter(isCreatureType),
            ...(dealer.isCommander === true ? { commander: true as const } : {}),
          },
        ],
      },
    }),
  };
}

export function dealCombatDamage(state: GameState, firstStrike: boolean): GameState {
  const dealt = dealCombatDamageUnmarked(state, firstStrike);
  /*
    Everything this step dealt is **combat** damage, and it was all dealt at once (CR 510.2).

    Stamped here, over the records `dealDamage` appended while the step ran, rather than passed
    down as an option: a blocker's damage to an attacker goes through a different call from an
    attacker's damage to a player, and an option is something one of several call sites forgets.
    The slice is exact because nothing else can deal damage in the middle of this function.
  */
  const before = state.damageDealt?.length ?? 0;
  const records = dealt.damageDealt ?? [];
  if (records.length === before) return dealt;
  return {
    ...dealt,
    damageDealt: records.map((record, i) => (i < before ? record : { ...record, combat: true as const })),
  };
}

function dealCombatDamageUnmarked(state: GameState, firstStrike: boolean): GameState {
  let next = state;
  /*
    What every creature in this combat *was* when the step began (CR 510.2).

    Combat damage is dealt simultaneously, so every creature deals damage according to what it was
    before any of it landed — and this engine deals it one creature at a time, which is only the
    same thing if nothing a creature deals can change what another creature is. Marked damage does
    not change power or toughness, so that held for every card in the pool right up to **infect**:
    a `-1/-1` counter is a smaller creature at once, and without this snapshot a blocker that had
    just taken two counters hit back for two less. Found by the test that expected a 3/3 Centaur
    Courser to deal three to the 2/3 that killed it and watched it deal one.

    Read off `state` rather than `next` for the same reason, and it covers both halves: the power a
    creature deals with, and the toughness used to work out what is lethal for it.
  */
  const was = new Map<string, NonNullable<ReturnType<typeof creatureOf>>>();
  for (const attack of state.combat.attacks) {
    for (const id of [attack.attacker, ...attack.blockers]) {
      const found = creatureOf(state, id);
      if (found !== null) was.set(id, found);
    }
  }
  /** What it was, or what it is for anything that was not in combat when the step began. */
  const asItWas = (id: string): NonNullable<ReturnType<typeof creatureOf>> | null =>
    was.get(id) ?? creatureOf(next, id);
  /*
    Asked per creature rather than per attack, because prevention is written on the creature: a
    Fog covers every creature on the table, a Maze of Ith covers one, and either way the question
    "does this creature's combat damage happen" answers for the damage it deals and the damage it
    takes. A creature that is both prevented and prevented against is simply asked twice.
  */
  const prevented = (id: string): boolean => {
    const inst = next.instances[id];
    return inst !== undefined && combatDamagePrevented(next, inst);
  };
  /** "Assigns no combat damage this turn": deals none, and is not protected from any (D578). */
  const assignsNone = (id: string): boolean => {
    const inst = next.instances[id];
    return inst !== undefined && assignsNoCombatDamage(next, inst);
  };
  /*
    **A creature blocking several attackers** (D942, CR 510.1d) divides its combat damage among
    them. Assigned the way an attacker assigns among its blockers: lethal to each in the order the
    attacks were declared, and whatever is left to the last. The blocking player does not choose the
    split here; this is the order a player would most often pick, and it is stated rather than
    asked. Keyed `blocker>attacker`; a blocker of one attacker has no entry and deals its power.
  */
  const shares = new Map<string, number>();
  const blocked = new Map<string, string[]>();
  for (const attack of next.combat.attacks) {
    for (const id of attack.blockers) blocked.set(id, [...(blocked.get(id) ?? []), attack.attacker]);
  }
  for (const [blockerId, attackers] of blocked) {
    const blocker = asItWas(blockerId);
    if (attackers.length < 2 || blocker === null) continue;
    let left = Math.max(0, combatDamageOf(blocker.ch));
    const deathtouch = blocker.ch.keywords.has('deathtouch');
    attackers.forEach((attackerId, i) => {
      const target = asItWas(attackerId);
      const lethal = target === null ? 0 : deathtouch ? 1 : Math.max(1, target.ch.toughness - target.inst.damage);
      const amount = i === attackers.length - 1 ? left : Math.min(left, lethal);
      shares.set(`${blockerId}>${attackerId}`, amount);
      left -= amount;
    });
  }
  for (const attack of next.combat.attacks) {
    // Still in combat and still the same object, but *as it was*: see `was` above.
    const attacker = sameObject(next, attack.attacker, attack.attackerSeq)
      && creatureOf(next, attack.attacker) !== null
      ? asItWas(attack.attacker)
      : null;
    // A blocker that has left is out of combat too — but it stays in `attack.blockers`, because
    // that list is what says the attacker is blocked at all (CR 509.1h).
    const livingBlockers = attack.blockers.filter((id) =>
      creatureOf(next, id) !== null && sameObject(next, id, attack.blockerSeqs?.[id]));

    if (attacker !== null && dealsInStep(attacker.ch, firstStrike) && combatDamageOf(attacker.ch) > 0
      && !prevented(attack.attacker) && !assignsNone(attack.attacker)) {
      /*
        Deathtouch is still read here, and only for the **arithmetic**: how much of an attacker's
        power one blocker soaks up before trample lets the rest through is a question about lethal
        damage (CR 702.2c), not about what the damage does when it lands. Whether the damage itself
        is deadly is `dealDamage`'s own business now, read off the source beside infect and wither —
        so lifelink, which has no arithmetic, is no longer read here at all.
      */
      const deathtouch = attacker.ch.keywords.has('deathtouch');
      const controller = attacker.inst.zoneSeat;

      // Assigned as though it weren't blocked (D770): all of it to what it attacked, none to blockers.
      if (attack.blockers.length === 0 || attack.asUnblocked === true) {
        // `combatFrom` is what makes commander damage accumulate; see `dealDamage`.
        next = hit(next, defenderTarget(next, attack), combatDamageOf(attacker.ch), {
          controller, combatFrom: attack.attacker, source: attack.attacker,
        }, attack.attacker);
      } else {
        let remaining = combatDamageOf(attacker.ch);
        for (const blockerId of livingBlockers) {
          if (remaining <= 0) break;
          const blocker = asItWas(blockerId);
          if (blocker === null) continue;
          /*
            Assigned and then not dealt, rather than skipped.

            A blocker whose damage is prevented still has to be assigned lethal damage before the
            attacker may trample past it (CR 702.19b): the rule is about what is *assigned*, and an
            attacker under a Maze of Ith's blocker does not get to send its whole power through.
          */
          if (prevented(blockerId)) {
            remaining -= deathtouch ? 1 : Math.max(1, blocker.ch.toughness - blocker.inst.damage);
            continue;
          }
          // Lethal is what is left of its toughness; deathtouch makes one point lethal.
          const lethal = deathtouch ? 1 : Math.max(1, blocker.ch.toughness - blocker.inst.damage);
          const assigned = Math.min(remaining, lethal);
          next = dealDamage(next, { kind: 'card', id: blockerId }, assigned, {
            controller, source: attack.attacker, combat: true,
          });
          remaining -= assigned;
        }
        if (remaining > 0 && attacker.ch.keywords.has('trample')) {
          // Trample damage to a player is still combat damage from the attacker, so a trampling
          // commander counts towards twenty-one just as an unblocked one does. Trampling over a
          // blocker in front of a planeswalker hits the planeswalker, for the same reason.
          next = hit(next, defenderTarget(next, attack), remaining, {
            controller, combatFrom: attack.attacker, source: attack.attacker,
          }, attack.attacker);
        }
      }
    }

    for (const blockerId of livingBlockers) {
      const blocker = asItWas(blockerId);
      if (blocker === null || !dealsInStep(blocker.ch, firstStrike) || combatDamageOf(blocker.ch) <= 0) continue;
      // A creature blocking several attackers splits its damage among them (D942); see `blockerShares`.
      const share = shares.get(`${blockerId}>${attack.attacker}`) ?? combatDamageOf(blocker.ch);
      // The attacker may already be gone; blockers deal damage only to something still there,
      // and not to a new permanent wearing the same id.
      if (attacker === null || creatureOf(next, attack.attacker) === null) continue;
      if (prevented(blockerId) || prevented(attack.attacker) || assignsNone(blockerId)) continue;
      next = dealDamage(next, { kind: 'card', id: attack.attacker }, share, {
        controller: blocker.inst.zoneSeat,
        source: blockerId,
        combat: true,
      });
    }
  }
  return next;
}

/** Creatures the given seat could legally declare as attackers right now. */
export function legalAttackers(state: GameState, seat: SeatIndex): string[] {
  return listAt(state, zoneKey(seat, 'battlefield')).filter((id) => canAttack(state, id, seat) === null);
}

/** Creatures the given seat could legally block with, against the current attacks. */
export function legalBlockers(state: GameState, seat: SeatIndex): string[] {
  return listAt(state, zoneKey(seat, 'battlefield')).filter((id) => {
    const found = creatureOf(state, id, seat);
    if (found === null || found.inst.tapped || found.ch.cantBlock) return false;
    // Only attacks aimed at this seat: you cannot block an attack on somebody else (CR 509.1a).
    return state.combat.attacks.some((a) => a.defender === seat && canBlock(state, id, a.attacker, seat) === null);
  });
}

export { gainLife };

/** Whether a seat controls an untapped creature with at least this power (D2137), read live. */
function hasUntappedCreatureOfPower(state: GameState, seat: SeatIndex, power: number): boolean {
  return listAt(state, zoneKey(seat, 'battlefield')).some((id) => {
    const inst = state.instances[id];
    if (inst === undefined || inst.tapped) return false;
    const ch = characteristicsOf(state, inst);
    return ch.isCreature && ch.power >= power;
  });
}
