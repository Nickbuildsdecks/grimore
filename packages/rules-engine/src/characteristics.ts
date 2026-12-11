/**
 * What a permanent currently is, as opposed to what it was printed as.
 *
 * Power, toughness and keywords are **computed on demand** rather than stored on the instance. That
 * is not a style preference: a creature's power is its printed value plus its counters plus every
 * continuous effect currently applying to it, and effects expire. Writing a total into the instance
 * means the moment a "+3/+3 until end of turn" wears off there is nothing left that knows what to
 * subtract, and a stored number drifts from the truth every time two effects overlap.
 *
 * This is a deliberately simplified layer system. Real Magic applies continuous effects in seven
 * layers with timestamps and dependency ordering (CR 613). What is here is a fixed order that
 * produces the same answer for everything the pool contains: copying (layer 1), type and colour
 * changes (4 and 5), granted and removed abilities (6), then the three sublayers of power and
 * toughness in the order the rules put them — characteristic-setting (7b) before a pump (7c)
 * before counters (7d). Each of those arrived with a card behind it (D88, D93, D94), so a Clone
 * that copied a creature under a Giant Growth and three +1/+1 counters answers correctly.
 *
 * What is still missing is **timestamps and dependency**: two effects that disagree inside one
 * layer are applied in the order the list happens to hold them rather than in the order they were
 * created. Nothing in the pool produces that disagreement, and a card that would is better left
 * unscripted than answered plausibly and wrongly.
 */
import {
  isFaceDownObject, isFaceDownPermanent, zoneKey,
  type CardDef, type CardInstance, type LevelBand,
} from './cards.js';
import type { Color } from './mana.js';
/*
  Type-only, and the one import in this file that points back at a module which imports this one.

  `turnTypes` needs `ContinuousEffect` for the state and this needs `Target` for a redirect's
  destination. Both are erased at build time, so the cycle exists in the type graph and nowhere in
  the output — which is the one kind of cycle worth accepting rather than breaking a type in half to
  avoid.
*/
import type { Target } from './turnTypes.js';
import type { GameState, SeatIndex } from './types.js';
import { getFormat } from './formats.js';

export const KEYWORDS = [
  'flying', 'reach', 'vigilance', 'haste', 'trample', 'first strike', 'double strike',
  'deathtouch', 'lifelink', 'hexproof', 'shroud', 'indestructible', 'menace', 'defender',
  'prowess', 'flash', 'infect',
  /*
    Myriad, and the one keyword in this list the engine *acts on* rather than reads (CR 702.111a).

    Every other entry here is a fact the rules consult — a flier cannot be blocked by a ground
    creature, deathtouch makes any damage lethal, infect changes what damage does. Myriad is an
    instruction: "whenever this creature attacks, for each opponent other than the defending
    player, you may create a token that's a copy of this creature that's tapped and attacking that
    player". It is in this list rather than in a card's `triggers` because **Blade of Selves grants
    it**, and granting a keyword is all `PumpOptions.keywords` can do — there is no machinery in
    this engine for handing another permanent a triggered ability. So the keyword is the
    declaration and `declareAttackers` is the implementation.
  */
  'myriad',
  /*
    Three evasion keywords whose rules text **is** a `BlockerClause` list (D501).

      fear          CR 702.36a  can't be blocked except by artifact creatures and/or black creatures
      shadow        CR 702.28b  can block or be blocked by only creatures with shadow
      horsemanship  CR 702.5b   can't be blocked except by creatures with horsemanship

    They are here rather than in a card's script because they are printed on 101 legal lines and a
    keyword is what the cards print — but a word in this list is a word `printedKeywords` returns and
    `compile.ts` therefore counts **read**, so each one has to be enforced or the count is a lie
    (D362 ranks a wrong reading below an unread line). `KEYWORD_BLOCK_RULES` below is the
    enforcement, and `canBlock` consults it.

    Shadow is the one that needed D500: it restricts **both** directions, so it is the first rule in
    this engine that is an allow list on who may block the creature *and* an allow list on what the
    creature may block.

    Intimidate (21 lines) and skulk (14) **were** deliberately absent, because each needs a clause
    whose answer depends on both creatures — "creatures that share a color with it", "creatures with
    greater power" — and `clauseMatches` read one creature. D551 hands it the other one as well and
    both are in the table now, with the two relational clauses that carry them.

    That also settles #345, and corrects its count while settling it: the row was recorded as "nine
    relative-power printings", and measuring the corpus says **three** print "creatures with greater
    power" (plus one "…this combat", whose duration this does not read). The forty-odd power
    printings that row was sized from are the *absolute* comparisons — "creatures with power 2 or
    less" — which the plain `power` clause has read since D498. So the value here is the two
    keywords, not the printed cards.
  */
  'fear', 'shadow', 'horsemanship', 'intimidate', 'skulk',
  /*
    Phasing (CR 702.26a, D1023): "As the untap step begins, all phased-in permanents with phasing that
    the active player controls phase out, and simultaneously all phased-out permanents that had
    phased out under that player's control phase in." The untap step in `onEnterStep` is the
    implementation, as `declareAttackers` is myriad's, and a grant ("creatures you control have
    phasing") is a keyword grant like any other.
  */
  'phasing',
  /*
    Decayed (CR 702.147a, D1143): "This creature can't block. When this creature attacks, sacrifice it
    at end of combat." Both halves are the engine's: the first is `cantBlock` below, the second is
    the end of combat step in `onEnterStep`, which sacrifices every attacker with decayed. Printed on
    the Zombie tokens of Innistrad: Midnight Hunt and the cards that make them.
  */
  'decayed',
  /*
    Wither (CR 702.78a), which is **infect's creature half and nothing else** (D504).

    "Damage this source would deal to a creature is dealt in the form of -1/-1 counters" is word for
    word what infect does to a creature; what infect adds is the player half, where its damage is
    poison instead of life (CR 702.90b). So `dealDamage` reads this keyword in the creature branch
    beside `infect` and *not* in the player branch — a Boggart Ram-Gang hits you for three life, and
    a Glistener Elf for three poison.

    26 bare `Wither` lines in the legal corpus, and a dozen more printings that grant it, which read
    for free because every grant reader asks `isKeyword`.
  */
  'wither',
  /*
    Flanking (CR 702.25a), the first entry in this list whose rules text is an **instruction** about
    other creatures rather than a fact about this one — myriad's company, and placed here for
    myriad's reason (D554).

    "Whenever a creature without flanking blocks this creature, that creature gets -1/-1 until end
    of turn." It belongs in this list rather than in a card's `triggers` because the rule has to ask
    a *blocker* whether it has flanking, and the only thing in this engine that can answer that is
    `characteristicsOf(...).keywords`. A per-card trigger could emit the penalty but could not ask
    the question, and the pool prints the question: **Cavalry Master** gives other flankers flanking,
    **Sidewinder Sliver** gives it to every Sliver, **Jabari's Banner** hands it out for a turn, and
    **Barbed Foliage** takes it away. Every one of those is a grant or a loss of a keyword, which is
    machinery this list already has and a `triggers` entry has none of.

    27 legal cards print the bare line, and two more print it in a mixed list — "Flying; flanking",
    "Protection from black; flanking" — which `printedPart` reads whole, so those come along.
    **The grants come along too, and were measured rather than assumed**: Jabari's Banner's "gains
    flanking until end of turn" and Agility's "has flanking" both read now, because every grant
    reader asks `isKeyword` and the answer changed. Sidewinder Sliver's "All Sliver creatures have
    flanking" does **not** — that is a tribal static, a shape nothing here reads yet, and it stays
    reported. 31 lines in all against the 27 the audit counted, which is a keyword row behaving
    like a vocabulary change for once: the word is consumed in more than one printed shape.

    `flankingPenalties` in `combat.ts` is the enforcement and `declareBlockers` calls it, which is
    exactly myriad's arrangement: the keyword is the declaration and a combat function is the
    implementation. What that costs is stated in that function's docblock — the penalty lands as
    blockers are declared rather than going on the stack, so there is no window to answer the
    trigger. What it buys is that granted, lost and copied flanking all work without a line of new
    code.

    **Cumulative flanking (CR 702.25b) is not represented**, because a `ReadonlySet` cannot hold a
    count — bushido's limitation, and the same answer: measured, **no legal card prints the line
    twice**, so nothing in this pool can tell. A card that did would take one -1/-1 instead of two.
  */
  'flanking',
  /*
    Changeling (CR 702.73a), the one keyword here that changes what a creature **is** rather than
    what it does: "This object is every creature type." 23 cards print nothing else at all (D506).

    A keyword in this list rather than a field of its own, which is also the rule: it is a
    characteristic-defining ability, so "loses all abilities" takes it away and a frogged changeling
    is a Shapeshifter again. `characteristicsOf` reads it off `keywords` and extends the subtype
    list, so every question the engine asks about a creature type answers correctly without a single
    call site changing. See `CREATURE_TYPES`.
  */
  'changeling',
  /*
    Daybound and nightbound (CR 702.145), D593. Keywords for changeling's reason — the rule asks a
    permanent whether it **has** one, live, so a creature that loses all abilities stops turning
    over with the time of day — and the enforcement is the engine's, in `matchDayNight`, rather
    than a trigger: turning over for day or night does not use the stack.
  */
  'daybound',
  'nightbound',
] as const;
export type Keyword = (typeof KEYWORDS)[number];

const KEYWORD_SET = new Set<string>(KEYWORDS);
export const isKeyword = (value: string): value is Keyword => KEYWORD_SET.has(value.toLowerCase());

export interface TypeLine {
  readonly supertypes: readonly string[];
  readonly types: readonly string[];
  readonly subtypes: readonly string[];
}

const EM_DASH = /\s[—-]\s/;

/** Splits `Legendary Creature — Goblin Warrior` into its three parts. */
/** Whether a player has protection from everything right now (D718). */
export function playerProtected(state: GameState, seat: SeatIndex): boolean {
  return state.effects.some((e) => e.playerProtection === true && e.scope.kind === 'seat' && e.scope.seat === seat);
}

/** D902's counts for a characteristic-defining size; `null` for the two older kinds. */
/** A count a characteristic-defining size names (see `ContinuousEffect.definesSize`). */
export type DefinedCount = NonNullable<ContinuousEffect['definesSize']>['count'];

function cdaCountMore(
  state: GameState,
  kind: NonNullable<ContinuousEffect['definesSize']>['count'],
  controller: SeatIndex,
  source?: string,
): number | null {
  const lineOf = (id: string) => parseTypeLine(state.cardDefs[state.instances[id]?.defKey ?? '']?.typeLine);
  const zone = (seat: SeatIndex, z: 'battlefield' | 'hand' | 'graveyard') => state.zones[zoneKey(seat, z)] ?? [];
  const everyone = state.seats.map((row) => row.index);
  if (typeof kind === 'object' && 'sum' in kind) return kind.sum.reduce((total, part) => total + cdaCount(state, part, controller, source), 0);
  if (typeof kind === 'object' && 'times' in kind) return kind.times * cdaCount(state, kind.of, controller, source);
  if (typeof kind === 'object' && 'subtypes' in kind) {
    return zone(controller, 'battlefield').filter((id) => kind.subtypes.some((sub) => hasSubtype(lineOf(id), sub))).length;
  }
  if (typeof kind === 'object' && 'countersOnSelf' in kind) {
    return source === undefined ? 0 : state.instances[source]?.counters[kind.countersOnSelf] ?? 0;
  }
  if (typeof kind === 'object' && 'greatestManaValue' in kind) {
    return zone(controller, kind.inGraveyard === true ? 'graveyard' : 'battlefield').reduce((most, id) => {
      if (kind.anyType !== undefined && !kind.anyType.some((type) => hasType(lineOf(id), type))) return most;
      return Math.max(most, state.cardDefs[state.instances[id]?.defKey ?? '']?.cmc ?? 0);
    }, 0);
  }
  if (kind === 'differently-named-lands-you-control') {
    return new Set(zone(controller, 'battlefield').filter((id) => hasType(lineOf(id), 'land'))
      .map((id) => state.cardDefs[state.instances[id]?.defKey ?? '']?.name ?? id)).size;
  }
  if (typeof kind === 'object' && 'subtype' in kind) {
    const seats = kind.whose === 'all' ? everyone : [controller];
    return seats.flatMap((seat) => zone(seat, 'battlefield')).filter((id) => hasSubtype(lineOf(id), kind.subtype)).length;
  }
  if (kind === 'basic-land-types-you-control') {
    const seen = new Set<string>();
    for (const id of zone(controller, 'battlefield')) {
      const line = lineOf(id);
      if (!hasType(line, 'land')) continue;
      for (const basic of ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']) if (hasSubtype(line, basic)) seen.add(basic);
    }
    return seen.size;
  }
  if (typeof kind === 'object' && 'devotion' in kind) {
    let total = 0;
    for (const id of zone(controller, 'battlefield')) {
      const cost = state.cardDefs[state.instances[id]?.defKey ?? '']?.manaCost ?? '';
      for (const symbol of cost.match(/\{[^}]+\}/g) ?? []) {
        if (kind.devotion.some((colour) => symbol.toUpperCase().includes(colour))) total += 1;
      }
    }
    return total;
  }
  if (typeof kind === 'object' && 'zone' in kind) {
    const seats = kind.whose === 'you' ? [controller]
      : kind.whose === 'opponents' ? everyone.filter((seat) => seat !== controller) : everyone;
    const selfName = source === undefined ? undefined : state.cardDefs[state.instances[source]?.defKey ?? '']?.name;
    const counted = seats.flatMap((seat) => zone(seat, kind.zone)).filter((id) => {
      const inst = state.instances[id];
      const def = state.cardDefs[inst?.defKey ?? ''];
      const line = lineOf(id);
      if (kind.anyType !== undefined && !kind.anyType.some((type) => hasType(line, type))) return false;
      if (kind.allTypes !== undefined && !kind.allTypes.every((type) => hasType(line, type))) return false;
      if (kind.notTypes !== undefined && kind.notTypes.some((type) => hasType(line, type))) return false;
      if (kind.snow === true && !line.supertypes.some((word) => word.toLowerCase() === 'snow')) return false;
      if (kind.nonbasic === true && line.supertypes.some((word) => word.toLowerCase() === 'basic')) return false;
      if (kind.colorless === true && (def?.colors ?? []).length > 0) return false;
      if (kind.legendary === true && !line.supertypes.some((word) => word.toLowerCase() === 'legendary')) return false;
      if (kind.notSubtype !== undefined && hasSubtype(line, kind.notSubtype)) return false;
      if (kind.ofSubtype !== undefined && !hasSubtype(line, kind.ofSubtype)) return false;
      if (kind.other === true && id === source) return false;
      if (kind.untapped === true && inst?.tapped === true) return false;
      if (kind.faceDown === true && inst?.faceDown !== true) return false;
      if (kind.namedAsSelf === true && (selfName === undefined || def?.name !== selfName)) return false;
      return kind.colour === undefined || (def?.colors ?? []).includes(kind.colour);
    });
    return kind.counters === undefined ? counted.length
      : counted.reduce((total, id) => total + (state.instances[id]?.counters[kind.counters!] ?? 0), 0);
  }
  if (kind === 'your-life-total') return state.seats[controller]?.life ?? 0;
  switch (kind) {
    case 'creatures-you-control':
      return zone(controller, 'battlefield').filter((id) => hasType(lineOf(id), 'creature')).length;
    case 'creatures-on-the-battlefield':
      return everyone.flatMap((seat) => zone(seat, 'battlefield')).filter((id) => hasType(lineOf(id), 'creature')).length;
    case 'lands-you-control':
      return zone(controller, 'battlefield').filter((id) => hasType(lineOf(id), 'land')).length;
    case 'artifacts-you-control':
      return zone(controller, 'battlefield').filter((id) => hasType(lineOf(id), 'artifact')).length;
    case 'cards-in-your-hand':
      return zone(controller, 'hand').length;
    case 'creature-cards-in-your-graveyard':
      return zone(controller, 'graveyard').filter((id) => hasType(lineOf(id), 'creature')).length;
    case 'cards-in-your-graveyard':
      return zone(controller, 'graveyard').length;
    case 'card-types-in-all-graveyards':
    case 'card-types-in-your-graveyard': {
      const seats = kind === 'card-types-in-your-graveyard' ? [controller] : everyone;
      const seen = new Set<string>();
      for (const id of seats.flatMap((seat) => zone(seat, 'graveyard'))) {
        for (const type of lineOf(id).types) seen.add(type.toLowerCase());
      }
      return seen.size;
    }
    default:
      return null;
  }
}

export function parseTypeLine(line: string | null | undefined): TypeLine {
  const text = (line ?? '').trim();
  if (!text) return { supertypes: [], types: [], subtypes: [] };
  const [front, back] = text.split(EM_DASH);
  const words = (front ?? '').split(/\s+/).filter(Boolean);
  const SUPER = new Set(['legendary', 'basic', 'snow', 'world', 'ongoing', 'token']);
  const supertypes: string[] = [];
  const types: string[] = [];
  for (const word of words) {
    if (SUPER.has(word.toLowerCase())) supertypes.push(word);
    else types.push(word);
  }
  return {
    supertypes,
    types,
    subtypes: (back ?? '').split(/\s+/).filter(Boolean),
  };
}

/**
 * The type line of a card whose bestow cost was paid: an Aura, and not a creature (CR 702.103b).
 *
 * The creature type goes and the Aura subtype arrives; everything else about the line is kept,
 * because the card is still an Enchantment and still a Satyr on paper. Written as a function of
 * the printed line rather than as a second type line on the script, so a card that gains bestow
 * from somewhere else — or a bestow card whose printed line is something this pool has not seen —
 * still reads correctly.
 */
/**
 * Reconfigure (D775, CR 702.151b): an Equipment creature attached to a creature is not a creature,
 * and has no creature types, until it becomes unattached. Read off the printed keyword line.
 */
function reconfiguredTypeLine(printed: TypeLine, instance: CardInstance, def: CardDef | undefined): TypeLine {
  if (instance.attachedTo === null || instance.zone !== 'battlefield') return printed;
  if (!/^reconfigure\s*\{/im.test(def?.oracleText ?? '')) return printed;
  return {
    supertypes: printed.supertypes,
    types: printed.types.filter((t) => t.toLowerCase() !== 'creature'),
    subtypes: printed.subtypes.filter((t) => !isCreatureType(t)),
  };
}

/** "It's an enchantment. (It's not a creature.)" (D837): the creature type goes, the rest stays. */
function returnedNoncreatureTypeLine(printed: TypeLine, instance: CardInstance): TypeLine {
  if (instance.returnedNoncreature !== true || instance.zone !== 'battlefield') return printed;
  return {
    supertypes: printed.supertypes,
    types: printed.types.filter((t) => t.toLowerCase() !== 'creature'),
    subtypes: printed.subtypes.filter((t) => !isCreatureType(t)),
  };
}

function bestowTypeLine(printed: TypeLine, instance: CardInstance): TypeLine {
  if (instance.bestowed !== true) return printed;
  return {
    supertypes: printed.supertypes,
    types: printed.types.filter((t) => t.toLowerCase() !== 'creature'),
    subtypes: printed.subtypes.some((t) => t.toLowerCase() === 'aura')
      ? printed.subtypes
      : [...printed.subtypes, 'Aura'],
  };
}

/**
 * **Devotion** (CR 700.5, D657): the mana symbols of these colours (letters) in the printed mana costs
 * of the permanents a seat controls. A hybrid symbol counts once if either half is one of them
 * (CR 700.5a); generic, colourless and snow never count. Printed costs only, so it can be asked
 * inside `characteristicsOf` without re-entering it.
 */
export function devotionTo(state: GameState, seat: SeatIndex, colours: ReadonlySet<string>): number {
  let sum = 0;
  for (const id of state.zones?.[zoneKey(seat, 'battlefield')] ?? []) {
    const inst = state.instances[id];
    const cost = inst === undefined ? '' : state.cardDefs[inst.defKey]?.manaCost ?? '';
    for (const m of cost.matchAll(/\{([^}]+)\}/g)) {
      if (m[1]!.toUpperCase().split('/').some((part) => colours.has(part))) sum += 1;
    }
  }
  return sum;
}

export const hasType = (line: TypeLine, type: string): boolean =>
  line.types.some((t) => t.toLowerCase() === type.toLowerCase());
export const hasSubtype = (line: TypeLine, sub: string): boolean =>
  line.subtypes.some((t) => t.toLowerCase() === sub.toLowerCase());
export const isLegendary = (line: TypeLine): boolean =>
  line.supertypes.some((t) => t.toLowerCase() === 'legendary');

/**
 * Keywords printed on a card, read from its oracle text.
 *
 * Scripts declare their keywords explicitly, and that is the authority. This exists so an
 * **unscripted** card still behaves: a creature whose text begins "Flying, vigilance" should fly
 * and should not tap to attack even though nobody has written a script for it. Only matched at the
 * start of a line and as a whole word, so "Flying" counts and "creatures with flying can't block"
 * does not.
 */
/** The five basic land types, in the order the rules list them, for printed landwalk. */
const LAND_TYPES = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'] as const;

/**
 * The landwalk a word names (CR 702.14), as `Characteristics.landwalk` keeps it: "islandwalk" is
 * `Island`, and since D2215 "desertwalk" is `Desert` (a land type too), "nonbasic landwalk" is
 * `Nonbasic`, "legendary landwalk" is `Legendary`, and "snow swampwalk" is `Snow Swamp`. `null`
 * for anything else. See `landwalkOver` for what each is checked against.
 */
export function landwalkFrom(word: string): string | null {
  const text = word.trim().toLowerCase();
  const basic = LAND_TYPES.find((type) => `${type.toLowerCase()}walk` === text);
  if (basic !== undefined) return basic;
  if (text === 'desertwalk') return 'Desert';
  if (text === 'nonbasic landwalk') return 'Nonbasic';
  if (text === 'legendary landwalk') return 'Legendary';
  const snow = LAND_TYPES.find((type) => `snow ${type.toLowerCase()}walk` === text);
  return snow === undefined ? null : `Snow ${snow}`;
}

/** Whether a land with this type line is one the landwalk `walk` walks over (D2215). */
export function landwalkOver(typeLine: TypeLine, walk: string): boolean {
  const has = (supertype: string): boolean => typeLine.supertypes.some((s) => s.toLowerCase() === supertype);
  if (walk === 'Nonbasic') return !has('basic');
  if (walk === 'Legendary') return has('legendary');
  const snow = /^Snow (.+)$/.exec(walk);
  if (snow !== null) return has('snow') && hasSubtype(typeLine, snow[1]!);
  return hasSubtype(typeLine, walk);
}

/** The colour each printed colour word names, for "protection from red". */
const COLOUR_WORDS: Readonly<Record<string, Color>> = Object.freeze({
  white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G',
});

/**
 * The words printed text uses to refer back to the card it is printed on, after naming it once.
 *
 * "This creature can't block", on a card whose first line already said its name. The 2024
 * retemplate made this the normal second reference, and the list is the engine's one vocabulary for
 * it: `scripts.ts` builds its `selfRef` pattern from this same array, so a word added here is a
 * word every reader in both modules accepts. Two lists would be two places to forget one.
 */
export const SELF_TYPE_WORDS = [
  'creature', 'artifact', 'enchantment', 'permanent', 'land', 'planeswalker', 'battle',
  'Vehicle', 'Equipment', 'Aura', 'token', 'card', 'spell',
  // D637: "When this Spacecraft enters" — 40-odd legal Spacecraft name themselves this way.
  'Spacecraft',
  // D638: "When this Class enters", "this Class's level".
  'Class',
  // D734: "this emblem deals 1 damage to any target".
  'emblem',
  // D1298: "When you unlock this door, this Room deals 6 damage to target creature".
  'Room',
  // D1395: "III — This Saga deals X damage to target opponent", a Saga's own chapter.
  'Saga',
  // D1938: "Sacrifice this Case", the Cases' own word for themselves.
  'Case',
] as const;

/**
 * The name a card with a title calls itself by: "Bilbo", for "Bilbo, Retired Burglar".
 *
 * Oracle text names a legendary permanent in full the first time and by its short name after —
 * "Whenever Bilbo deals combat damage to a player", on a card called *Bilbo, Retired Burglar*.
 * Neither the full name nor "this creature" matches that, so the line went unread: 924 legal cards
 * use their short name in their own text, and reading it finishes 71 more lines on 70 cards, 11 of
 * which had nothing else left unread (D438).
 *
 * The comma must be followed by a space, which is what separates a title from a thousands
 * separator: *70,000 Light-Years from Home* would otherwise have offered "70" as a name for itself,
 * and so would *Borrowing 100,000 Arrows* ("Borrowing 100") and *Guan Yu's 1,000-Li March*
 * ("Guan Yu's 1") — which is why the space and not "does it contain a letter" is the test. Those
 * three are the only names in 33,847 whose comma is not a title's, and no name with ", " in it has
 * a part before the comma without a letter, so the second check would be a redundant statement of
 * the first: two levers no single break could move (D433).
 *
 * **The alias is matched case-insensitively, like every other reader, and that is a known
 * imprecision rather than an oversight.** Two legal cards in 33,847 print their own short name as
 * an ordinary lowercase word — *Eleven, the Mage* ("your maximum hand size is eleven") and *Storm,
 * Force of Nature* ("has storm") — and both are pinned by a test, because the alias is harmless
 * only as long as no reader matches the clause the collision sits in. JavaScript has no way to
 * switch case-sensitivity off for part of a pattern (`(?-i:…)` is not in V8), so a test that fails
 * the day it starts to matter is the guard available.
 *
 * It lives here rather than in `scripts.ts` because both modules need it and the import only runs
 * one way: `scripts.ts` imports this file, never the reverse (D494).
 */
export function shortName(name: string): string | null {
  const comma = name.indexOf(', ');
  return comma <= 0 ? null : name.slice(0, comma);
}

/** A combat restriction or requirement a creature can have printed on it as a bare statement. */
type CombatStatic = 'cantBlock' | 'cantBeBlocked' | 'mustAttack' | 'doesntUntap' | 'mustBlock' | 'mustBeBlocked' | 'lure'
  | 'blockedByOne' | 'blockedByThree' | 'weakerCantBlock' | 'weakerCantBlockYours' | 'assignsAsUnblocked';

/**
 * The three one-line combat statics, each spelled exactly as cards print it.
 *
 * `Characteristics` has had `cantBlock`, `cantBeBlocked` and `mustAttack` since #76, and the pool's
 * hand-written cards set them through `statics` — but `characteristicsOf` only ever read them off
 * `state.effects`, so a card that simply *prints* one had none of it. That is 209 printed lines on
 * 192 legal cards, among them Aesthir Glider, Aether Figment, Akoum Firebird and Changeling
 * Outcast: the engine already knew how to play all three rules and could not see any of them
 * (D495).
 *
 * The map is the whole reading. Anything else that ends in these words is a different sentence —
 * "can't be blocked except by creatures with flying", "gets +2/+2 and can't block" behind a
 * threshold clause, "Enchanted creature can't block" — and is refused rather than approximated,
 * because a wrong reading is worse than an unread line (D362).
 */
const COMBAT_STATICS: Readonly<Record<string, CombatStatic>> = Object.freeze({
  "can't block": 'cantBlock',
  "can't be blocked": 'cantBeBlocked',
  'attacks each combat if able': 'mustAttack',
  // The blocking requirements (D913, CR 509.1c). See `ContinuousEffect.mustBlock`.
  'blocks each combat if able': 'mustBlock',
  'must be blocked if able': 'mustBeBlocked',
  'must be blocked each combat if able': 'mustBeBlocked',
  // A blocking restriction on the count (D937, CR 509.1b): see `Characteristics.blockedByOne`.
  "can't be blocked by more than one creature": 'blockedByOne',
  // And the other end of it (D1491): Pathrazer of Ulamog, Troll of Khazad-dûm. See `blockedByThree`.
  "can't be blocked except by three or more creatures": 'blockedByThree',
  // Not a combat rule, but the same kind of sentence: the card's own drawback, stated of itself
  // (D589). "This artifact doesn't untap during your untap step" is Basalt Monolith.
  "doesn't untap during your untap step": 'doesntUntap',
});

/** One comma-part of a printed ability line, once it is known to be something the engine has. */
type PrintedPart =
  | { readonly kind: 'keyword'; readonly keyword: Keyword }
  /** `Devoid` — the card has no colour (CR 702.114a). See `printedColors` (D515). */
  | { readonly kind: 'devoid' }
  | { readonly kind: 'landwalk'; readonly type: string }
  | { readonly kind: 'protection'; readonly colours: readonly Color[]; readonly qualities: readonly string[] }
  /** "Hexproof from black", "hexproof from monocolored" (D1791, CR 702.11d): protection's words. */
  | { readonly kind: 'hexproof-from'; readonly colours: readonly Color[]; readonly qualities: readonly string[] }
  /** `Toxic N` — a number, so not a `Keyword`. See `printedToxic` (D556). */
  | { readonly kind: 'toxic'; readonly amount: number }
  | { readonly kind: 'combat-static'; readonly statics: readonly CombatStatic[] }
  /** "~ can't attack unless defending player controls an Island" (D937): a basic land type. */
  | { readonly kind: 'attack-unless'; readonly landType: string }
  // D2137: "can't attack if defending player controls an untapped creature with power 3 or greater".
  | { readonly kind: 'attack-if-not-power'; readonly power: number }
  /** "~ can block an additional creature each combat" / "… any number of creatures" (D942). */
  | { readonly kind: 'extra-blocks'; readonly count: number }
  | { readonly kind: 'blocker-ban'; readonly clauses: readonly BlockerClause[] }
  | { readonly kind: 'blocker-only'; readonly clauses: readonly BlockerClause[] }
  | { readonly kind: 'blocks-ban'; readonly clauses: readonly BlockerClause[] }
  | { readonly kind: 'blocks-only'; readonly clauses: readonly BlockerClause[] }
  /**
   * "If an effect would create one or more tokens under your control, it creates twice that many of
   * those tokens instead." (D652) — Anointed Procession, Parallel Lives, Doubling Season's first line.
   * A replacement on the controller's token creation, read off the printed card by `tokenMultiplier`.
   */
  | { readonly kind: 'token-doubler'; readonly everyone?: true }
  /** "… instead create those tokens plus an additional Treasure token" (D866, Xorn). */
  | { readonly kind: 'treasure-plus' }
  /** "… those tokens plus an additional Food token" (D2270): one more of the named token on any creation. */
  | { readonly kind: 'token-plus'; readonly name: string; readonly onlyFor?: string }
  /**
   * "If one or more creature tokens would be created under your control, that many 4/4 white Angel
   * creature tokens with flying and vigilance are created instead." (D1860, Divine Visitation),
   * read by `creatureTokensBecomeAngels`.
   */
  | { readonly kind: 'creature-tokens-angels' }
  /**
   * "If one or more +1/+1 counters would be put on a creature you control, that many plus one … are
   * put on it instead" (Hardened Scales), "… twice that many …" (Corpsejack Menace), and Doubling
   * Season's "If an effect would put one or more counters on a permanent you control, it puts twice
   * that many …" (D652, CR 614.1a). `counter` is the kind or null for any; `what` is the any-of list
   * of type words the permanent must have, or `self`; `anyone` drops "you control" (Primal Vigor).
   */
  | {
      readonly kind: 'counter-replacement';
      readonly counter: string | null;
      readonly what: readonly string[] | 'self';
      readonly anyone: boolean;
      readonly op: 'double' | 'plus-one';
    }
  /**
   * Vorinclex, Monstrous Raider (D1548): "If you would put one or more counters on a permanent or
   * player, put twice that many …", and "If an opponent would put …, they put half that many …,
   * rounded down." Keyed on who puts the counters (`GameState.countersBy`), on any permanent or player.
   */
  | { readonly kind: 'counters-by'; readonly who: 'you' | 'opponent'; readonly op: 'double' | 'half' }
  /**
   * "Creatures you control can't have -1/-1 counters put on them" (Melira), "Creatures your
   * opponents control can't have +1/+1 counters put on them" (Blightbeetle), "~ can't have
   * counters put on it" (Tatterkite), and Solemnity's "Counters can't be put on artifacts,
   * creatures, enchantments, or lands" (D1451, CR 122.1). `counter` is the kind or null for any;
   * `what` is the any-of list of type words, or `self`; `whose` is whose permanents it covers.
   */
  | {
      readonly kind: 'counter-prevention';
      readonly counter: string | null;
      readonly what: readonly string[] | 'self';
      readonly whose: 'you' | 'opponents' | 'anyone';
    }
  /** "You can't get poison counters" (Melira, Phila), "Players can't get counters" (Solemnity). */
  | { readonly kind: 'player-counter-prevention'; readonly counter: string | null; readonly whose: 'you' | 'anyone' };

/**
 * One part of a printed ability line, or `null` if this engine has nothing for it.
 *
 * The three readers below each want a different slice of the same classification, and before this
 * they each had their own copy of the whole-line rule — which is how Phyrexian Crusader's line
 * ended up read by none of them. "First strike, protection from red, protection from white, infect"
 * is four printed abilities in one list: `printedKeywords` refused the whole line because two parts
 * were not keywords, and `printedLandwalk` refused it because none were landwalks. So the card's
 * printed first strike and infect were unreachable for want of a script, and so was its protection.
 *
 * One classifier fixes all three at once, and widens the rule in the direction that is more
 * faithful rather than less: a printed ability line is a comma-separated list in which **every**
 * part is an ability this engine can model, mixed freely. A part it cannot model still refuses the
 * whole line, which is the half of the old rule that mattered — "target creature gains islandwalk"
 * is a sentence, not a list, and must not hand anything to the creature printing it.
 *
 * Protection's colour words are spelled out in full ("protection from black and from red" is
 * Paladin en-Vec's printing, "protection from red" Phyrexian Crusader's), and anything that is not
 * a colour — *protection from everything*, *from all colors*, *from creatures* — is refused rather
 * than approximated: `Characteristics.protectionFrom` is a list of colours, and a card promising
 * more than that is a card this engine should leave to a human (D362).
 */
function printedPart(part: string): PrintedPart | null {
  const text = part.trim().toLowerCase();
  if (KEYWORD_SET.has(text)) return { kind: 'keyword', keyword: text as Keyword };
  /*
    **Devoid** (CR 702.114a) — a part rather than a `Keyword`, because it says nothing about how the
    permanent behaves on the battlefield and everything about what the *card* is: it has no colour,
    in every zone. `Characteristics.keywords` is the battlefield vocabulary, so a devoid entry there
    would be a word no rule reads; `printedColors` is where the fact belongs (D515).
  */
  if (text === 'devoid') return { kind: 'devoid' };
  const walk = landwalkFrom(text);
  if (walk !== null) return { kind: 'landwalk', type: walk };
  // Digits only: every legal printing carries one, and a spelled-out or missing count is a shape
  // this has not seen — reading it would be inventing a number (D259).
  const toxic = /^toxic (\d+)$/.exec(text);
  if (toxic !== null) return { kind: 'toxic', amount: Number(toxic[1]) };
  const protection = /^(protection|hexproof) from (.+)$/.exec(text);
  if (protection !== null) {
    // "black and from red" and "black and red" are both printed; neither is a third rule.
    const words = protection[2]!.split(/\s+and\s+(?:from\s+)?/).map((word) => word.trim());
    const colours: Color[] = [];
    const qualities: string[] = [];
    for (const word of words) {
      const colour = COLOUR_WORDS[word];
      if (colour !== undefined) { colours.push(colour); continue; }
      // "Protection from each color" in a list (D1787, Iridescent Angel): all five.
      if (word === 'each color' || word === 'all colors') { colours.push('W', 'U', 'B', 'R', 'G'); continue; }
      // Anything else must be a quality the engine can test (D596), or the line is refused.
      const quality = protectionQuality(word);
      if (quality === null) return null;
      qualities.push(quality);
    }
    // "Hexproof from …" (D1791) takes the same words, and stops only an opponent's spells and
    // abilities with that quality from targeting it (CR 702.11d).
    if (words.length > 0) return { kind: protection[1] === 'hexproof' ? 'hexproof-from' : 'protection', colours, qualities };
  }
  return null;
}

/**
 * A protection quality that is not a colour (D596), as a tag `protectionApplies` tests against the
 * source: a card type ("from artifacts", "from creatures", "from instants"), a creature type
 * ("from Goblins", "from Werewolves"), the snow supertype, "multicolored", "monocolored" and
 * "everything" (CR 702.16). The word arrives lower-cased and plural; `null` is a quality nothing
 * here can test — "non-Spirit creatures", "permanents with corruption counters on them" — and
 * refuses the line.
 */
export function protectionQuality(word: string): string | null {
  if (word === 'everything' || word === 'multicolored' || word === 'monocolored') return word;
  /*
    Emrakul, the Aeons Torn's "protection from spells that are one or more colors" (D1787): a
    coloured spell, and only a spell. Its quality is tested against an object on the stack, so a
    coloured permanent's ability, its block or its Aura is no spell and is not stopped.
  */
  if (word === 'spells that are one or more colors' || word === 'colored spells') return 'colored-spell';
  if (word === 'snow') return 'super:snow';
  const CARD_TYPES: Readonly<Record<string, string>> = {
    artifacts: 'artifact', creatures: 'creature', enchantments: 'enchantment', instants: 'instant',
    sorceries: 'sorcery', planeswalkers: 'planeswalker', lands: 'land',
  };
  if (CARD_TYPES[word] !== undefined) return `type:${CARD_TYPES[word]}`;
  if (!/^[a-z][a-z'-]*$/.test(word)) return null;
  // A creature type in its plural, or Arcane, the one spell subtype a protection line names.
  const singulars = [word, word.replace(/s$/, ''), word.replace(/ves$/, 'f'), word.replace(/ves$/, 'fe')];
  if (word === 'arcane') return 'subtype:arcane';
  const known = singulars.find((one) => CREATURE_TYPES.some((type) => type.toLowerCase() === one));
  return known === undefined ? null : `subtype:${known}`;
}

/**
 * A whole printed line that is one or more of the three combat statics about the card itself.
 *
 * Read **before** the comma split rather than as one of its parts, and that is not a stylistic
 * choice: the subject is the card's own name, and 11 of the 192 cards have a comma in theirs.
 * "Etrata, the Silencer can't be blocked." split on commas is "Etrata" and "the Silencer can't be
 * blocked", and neither half is anything at all.
 *
 * The subject must be the card itself — its full name, its short name (*Bilbo*, for *Bilbo,
 * Luckwearer*: 9 of the 192 print only that), or "this creature" — and the predicate must be one
 * of the three statics, or several joined by "and" ("Changeling Outcast can't block and can't be
 * blocked", 4 cards). Every other subject is somebody else's: "Enchanted creature can't block" is
 * an Aura granting the restriction to its host, "Creatures can't block" is a one-sided Fog, and
 * both belong to machinery this reader has no part in. Accepting them would hand the Aura itself a
 * restriction it only grants — exactly the mistake the whole-line rule above exists to prevent.
 */
function printedCombatLine(line: string, name: string | undefined): PrintedPart | null {
  const low = line.toLowerCase().replace(/\.$/, '').trim();
  // Lure's sentence names the card in the middle (D913): "All creatures able to block ~ do so."
  const lured = /^all creatures able to block (.+) do so$/.exec(low);
  if (lured !== null) {
    return selfSubjects(name).includes(lured[1]!) ? { kind: 'combat-static', statics: ['lure'] } : null;
  }
  // "Creatures with power less than ~'s power can't block it" (D943): also named in the middle.
  const weaker = /^creatures with power less than (.+)'s power can't block it$/.exec(low);
  if (weaker !== null) {
    return selfSubjects(name).includes(weaker[1]!) ? { kind: 'combat-static', statics: ['weakerCantBlock'] } : null;
  }
  // D850: "... can't block creatures you control" (Champion of Lambholt).
  const weakerYours = /^creatures with power less than (.+)'s power can't block creatures you control$/.exec(low);
  if (weakerYours !== null) {
    return selfSubjects(name).includes(weakerYours[1]!) ? { kind: 'combat-static', statics: ['weakerCantBlockYours'] } : null;
  }
  // "You may have ~ assign its combat damage as though it weren't blocked" (D770, CR 510.1c).
  const unblocked = /^you may have (.+) assign its combat damage as though it weren't blocked$/.exec(low);
  if (unblocked !== null) {
    return selfSubjects(name).includes(unblocked[1]!) ? { kind: 'combat-static', statics: ['assignsAsUnblocked'] } : null;
  }
  const subject = selfSubjects(name).find((candidate) => low.startsWith(`${candidate} `));
  if (subject === undefined) return null;
  // The sea creatures' restriction (D937, CR 508.1c): an attack only on a player with that land.
  const unless = /^can't attack unless defending player controls an? (plains|island|swamp|mountain|forest)$/
    .exec(low.slice(subject.length + 1).trim());
  if (unless !== null) {
    return { kind: 'attack-unless', landType: unless[1]!.charAt(0).toUpperCase() + unless[1]!.slice(1) };
  }
  // Goblin Mutant and Orgg (D2137, CR 508.1c): not at a player with an untapped creature that big.
  const ifBig = /^can't attack if defending player controls an untapped creature with power (\d+) or greater$/
    .exec(low.slice(subject.length + 1).trim());
  if (ifBig !== null) return { kind: 'attack-if-not-power', power: Number(ifBig[1]) };
  // Blocking more than one attacker (D942, CR 509.1a): one more, N more, or any number.
  const more = /^can block (?:an additional (creature|\w+(?:-\w+)? creatures) each combat|any number of creatures)$/
    .exec(low.slice(subject.length + 1).trim());
  if (more !== null) {
    if (more[1] === undefined) return { kind: 'extra-blocks', count: Infinity };
    const count = more[1] === 'creature' ? 1 : EXTRA_BLOCK_WORDS[more[1].replace(/ creatures$/, '')];
    return count === undefined ? null : { kind: 'extra-blocks', count };
  }
  const clauses = low.slice(subject.length + 1).trim().split(/\s+and\s+/)
    .map((clause) => clause.trim()).filter((clause) => clause !== '');
  if (clauses.length === 0) return null;
  const statics: CombatStatic[] = [];
  for (const clause of clauses) {
    /*
      "Grimgrin enters tapped and doesn't untap during your untap step" (D1586): the entry is the
      script's `entersTapped`, which the compiler reads off the same sentence (`enteringLocked`),
      so here it is passed over and the rest is read.
    */
    if (clause === 'enters tapped' && clauses.length > 1) continue;
    // "Attacks or blocks each combat if able" (D1607, Iron Golem): both requirements, each of which
    // only ever applies on its own side of the turn.
    if (clause === 'attacks or blocks each combat if able') { statics.push('mustAttack', 'mustBlock'); continue; }
    const found = COMBAT_STATICS[clause];
    if (found === undefined) return null;
    statics.push(found);
  }
  return { kind: 'combat-static', statics };
}

/** The spelled-out counts "can block an additional N creatures" prints (D942). */
const EXTRA_BLOCK_WORDS: Readonly<Record<string, number>> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, 'ninety-nine': 99,
};

/**
 * `printedParts` memoised on the text it reads.
 *
 * **A measured regression, not a precaution.** `printedParts` is a pure function of a card's oracle
 * text and its name, and `characteristicsOf` calls it three times per read — once each for the
 * statics, the blocker limits and the landwalk. `characteristicsOf` in turn is called thousands of
 * times per bot decision, because every position the search looks at re-reads every creature on the
 * board. So each reader added to this file re-splits and re-regexes the same unchanged string a few
 * thousand times a move, and the cost lands on the whole engine rather than on the reader.
 *
 * D498 is where that stopped being theoretical: adding the blocker reader took one playout test
 * from 42.8s to over 60s and the suite's 60s timeout caught it. The reader was not the problem —
 * doing its work repeatedly was. With this cache that same test runs in **18.2s**: less than half
 * the time it took on the tree *before* D498, because the four readers already here stopped
 * re-parsing too. The regression is gone and so is a cost the engine had been paying since the
 * first of these readers shipped.
 *
 * Safe to share because the value is never handed out: every caller below iterates it and builds
 * its own result, so the arrays are read-only in practice and `readonly` in the type. Keyed on
 * name-then-text with a NUL between, since either may contain any other character.
 *
 * The cap is a long-running server's bound rather than a tuning knob. The key space is the distinct
 * (name, text) pairs a process sees — about 34k cards for the whole corpus, plus one entry per
 * distinct line from `isPrintedAbilityLine` during a compile sweep. Both are finite, so the cache
 * cannot grow without end; the cap is there so that a process which somehow sees more than that
 * clears rather than climbs. Clearing is correct at any moment, which is the whole merit of
 * memoising a pure function.
 */
/**
 * The header of a leveler's level band: `LEVEL 2-6`, `LEVEL 7+` (CR 711.2).
 *
 * Everything printed from the first of these to the end of the card belongs to a band — it is what
 * the creature has **while it has that many level counters**, not what the card has. Oracle prints
 * a band as a header line, a power/toughness line and then one ability to a line, so to a reader
 * that goes line by line a band's `Flying` is indistinguishable from the card's own.
 *
 * It was not distinguished until D572, and every leveler read from printed data came out holding
 * its top band at level zero: Coralhelm Commander flew, Hada Spy Patrol was unblockable with
 * shroud, Brimstone Mage tapped for one damage *and* for three. 26 legal cards. Nothing noticed,
 * because the pool's own two levelers were typed in a one-line form (`LEVEL 2-6: 3/3, first
 * strike`) that no reader could parse — so the pool's text hid the bug its real text would have
 * shown, which is what D571's comparison against the Oracle rows turned up.
 *
 * Both forms are matched, so a pool card written the old way stops here too.
 */
/*
  And a Spacecraft's or Planet's **station** band, "STATION 7+" (D620): the same shape, and the same
  problem — the "Flying" and the size under it belong to the permanent only once it has that many
  charge counters. 58 legal Spacecraft printed a keyword under a band and had it read
  as their own from the start.
*/
export const LEVEL_BAND_HEADER = /^(?:LEVEL \d+(?:-\d+|\+)|STATION \d+\+)(?![\w/])/i;

const PARTS_CACHE = new Map<string, readonly PrintedPart[]>();
const PARTS_CACHE_CAP = 200_000;

/**
 * Every printed ability line of a card, classified — lines with anything unreadable in them left
 * out entirely.
 *
 * Reminder text in brackets describes an ability rather than granting one, so it comes off first.
 *
 * The result is shared and must not be mutated; see `PARTS_CACHE`.
 */
function printedParts(
  oracleText: string | null | undefined,
  name?: string,
): readonly PrintedPart[] {
  const text = oracleText ?? '';
  const key = `${name ?? ''}\u0000${text}`;
  const hit = PARTS_CACHE.get(key);
  if (hit !== undefined) return hit;
  const found: PrintedPart[] = [];
  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/\([^)]*\)/g, '').trim();
    if (!line) continue;
    // A level band and everything under it: not this card's abilities. See `LEVEL_BAND_HEADER`.
    if (LEVEL_BAND_HEADER.test(line)) break;
    if (TOKEN_DOUBLER.test(line)) { found.push({ kind: 'token-doubler' }); continue; }
    if (TOKEN_DOUBLER_ALL.test(line)) { found.push({ kind: 'token-doubler', everyone: true }); continue; }
    if (TREASURE_PLUS.test(line)) { found.push({ kind: 'treasure-plus' }); continue; }
    const tokenPlus = TOKEN_PLUS.exec(line) ?? TOKEN_PLUS_YOU.exec(line);
    if (tokenPlus !== null && ADD_ON_TOKEN_NAMES.includes(tokenPlus[1]!)) { found.push({ kind: 'token-plus', name: tokenPlus[1]! }); continue; }
    // And one named token's (D2290): "If you would create a Food token, instead create a Food token and a Treasure token" (Bilbo, Fellow Conspirator).
    const namedPlus = TOKEN_PLUS_NAMED.exec(line);
    if (namedPlus !== null && namedPlus[1] === namedPlus[2] && ADD_ON_TOKEN_NAMES.includes(namedPlus[1]!) && ADD_ON_TOKEN_NAMES.includes(namedPlus[3]!)) {
      found.push({ kind: 'token-plus', name: namedPlus[3]!, onlyFor: namedPlus[1]! });
      continue;
    }
    if (ANGELS_INSTEAD.test(line)) { found.push({ kind: 'creature-tokens-angels' }); continue; }
    const replaced = counterReplacementLine(line, name);
    if (replaced !== null) { found.push(replaced); continue; }
    const prevented = counterPreventionLine(line, name);
    if (prevented !== null) { found.push(prevented); continue; }
    /*
      And behind a flavor word (D2257, CR 207.2d): "Fear Gas — Wraith can't be blocked" (Wraith, Vicious
      Vigilante), "Intangibility — Ghost can't be blocked". The label has no rules meaning. Only for
      these bare statements, which no ability word's condition or keyword's cost ever comes before.
    */
    const flavored = /^[A-Z][A-Za-z'’-]*(?: [A-Za-z'’-]+){0,6}!?\s*[—–]\s*(.+)$/.exec(line)?.[1];
    const combat = printedCombatLine(line, name) ?? (flavored === undefined ? null : printedCombatLine(flavored, name));
    if (combat !== null) { found.push(combat); continue; }
    const blockers = printedBlockerLine(line, name) ?? (flavored === undefined ? null : printedBlockerLine(flavored, name));
    if (blockers !== null) { found.push(blockers); continue; }
    const blocks = printedBlocksLine(line, name) ?? (flavored === undefined ? null : printedBlocksLine(flavored, name));
    if (blocks !== null) { found.push(blocks); continue; }
    /*
      A semicolon separates keywords exactly as a comma does, and 33 legal lines use one:
      `Vigilance; horsemanship`, `Flying; fear`, `Defender; reach`, `First strike; banding`. Before
      D501 the split was on commas alone, so every one of those lines came out as a single part that
      is not a keyword and the whole line was refused — including five printings of the three
      keywords D501 adds, which is how it was noticed.

      Safe because the whole-line rule is unchanged: **every** part still has to be a part, so a
      line carrying a semicolon and anything unreadable (the banding lines, which this engine has no
      keyword for) is refused exactly as before.
    */
    /*
      A protection list printed with commas — "Protection from Vampires, from Werewolves, and from
      Zombies" — is one part, not three: joined back into the "and from" form the part reads (D596).
    */
    /*
      And a keyword line printed with a full stop (D2257): Zamriel, Seraph of Steel's "Flying." The
      stop is dropped before the split; the whole-line rule below still refuses any sentence.
    */
    const joined = line.replace(/\.$/, '').replace(/,\s*(?:and\s+)?(?=from\s)/gi, ' and ');
    /*
      Ward in a list (D659): "Flying, ward {2}". Ward is a triggered ability the compiler emits
      (`compile.ts`, `wardInList`), not a printed part, so it is left out here and the rest of the
      list is read — before this the whole line was refused and the flying went with it.
    */
    const parts = joined.split(/[,;]\s*/).map((part) => part.trim()).filter(Boolean)
      .filter((part, _i, all) => !(all.length > 1 && LIST_TRIGGER_PART.test(part)))
      .map((part) => printedPart(part));
    if (parts.length === 0 || !parts.every((part) => part !== null)) continue;
    for (const part of parts) found.push(part!);
  }
  if (PARTS_CACHE.size >= PARTS_CACHE_CAP) PARTS_CACHE.clear();
  PARTS_CACHE.set(key, found);
  return found;
}

/**
 * Whether this one line is a printed ability line the engine reads off the card definition itself.
 *
 * For `compile.ts`, which counts such a line **compiled and emits nothing**: restating it in a
 * script would be a second source for one fact. Before the classifier above, that check asked
 * `printedKeywords` alone, so River Boa's `Islandwalk` and Paladin en-Vec's protection were
 * reported as unread lines on cards the engine was already playing correctly.
 */
const TOKEN_DOUBLER = /^If (?:an effect would create one or more tokens under your control, it creates twice that many of those tokens|one or more tokens would be created under your control, twice that many of those tokens are created) instead\.?$/i;
/** Primal Vigor's (D888): "If one or more tokens would be created, twice that many …" — anybody's tokens. */
const TOKEN_DOUBLER_ALL = /^If one or more tokens would be created, twice that many of those tokens are created instead\.?$/i;
const TREASURE_PLUS = /^If you would create one or more Treasure tokens, instead create those tokens plus an additional Treasure token\.?$/i;
/*
  An extra named token on every creation of tokens (D2270, CR 614.1a): "If one or more tokens would be
  created under your control, those tokens plus an additional Food token are created instead"
  (Peregrin Took, Academy Manufacturer's cousins), "If you would create one or more tokens, instead
  create those tokens plus an additional Food token". Only the predefined tokens, which the engine
  can make by name.
*/
const TOKEN_PLUS = /^If one or more tokens would be created under your control, those tokens plus an additional (\w+) token are created instead\.?$/;
const TOKEN_PLUS_YOU = /^If you would create one or more tokens, instead create those tokens plus an additional (\w+) token\.?$/;
const TOKEN_PLUS_NAMED = /^If you would create an? (\w+) token, instead create an? (\w+) token and an? (\w+) token\.?$/;
const ADD_ON_TOKEN_NAMES: readonly string[] = ['Treasure', 'Clue', 'Food', 'Blood', 'Powerstone', 'Gold', 'Lander', 'Mutagen', 'Junk', 'Shard', 'Map'];
const ANGELS_INSTEAD = /^If one or more creature tokens would be created under your control, that many 4\/4 white Angel creature tokens with flying and vigilance are created instead\.?$/i;

/**
 * Whether a creature token this seat would create is a 4/4 white Angel with flying and vigilance
 * instead (D1860, Divine Visitation, CR 614.1a): a permanent of this seat's, face up and with its
 * abilities, prints the replacement. The count is unchanged, so a doubler doubles Angels.
 */
export function creatureTokensBecomeAngels(state: GameState, seat: SeatIndex): boolean {
  return (state.zones?.[zoneKey(seat, 'battlefield')] ?? []).some((id) => {
    const inst = state.instances[id];
    if (inst === undefined || isFaceDownPermanent(inst) || allAbilitiesLost(state, inst)) return false;
    const def = state.cardDefs[inst.defKey];
    return printedParts(def?.oracleText, def?.name).some((part) => part.kind === 'creature-tokens-angels');
  });
}

/**
 * The named tokens this seat's add-ons make with every creation of tokens (D2270): one entry per
 * printed add-on, face up and with its abilities.
 */
export function tokenAddOns(state: GameState, seat: SeatIndex): readonly { readonly name: string; readonly onlyFor?: string }[] {
  const names: { readonly name: string; readonly onlyFor?: string }[] = [];
  for (const id of state.zones?.[zoneKey(seat, 'battlefield')] ?? []) {
    const inst = state.instances[id];
    if (inst === undefined || isFaceDownPermanent(inst) || allAbilitiesLost(state, inst)) continue;
    const def = state.cardDefs[inst.defKey];
    for (const part of printedParts(def?.oracleText, def?.name)) {
      if (part.kind === 'token-plus') names.push(part.onlyFor === undefined ? { name: part.name } : { name: part.name, onlyFor: part.onlyFor });
    }
  }
  return names;
}

/**
 * How many extra Treasures this seat's Xorns add to a creation of Treasures (D866, CR 614.1a): one
 * each, face up and with their abilities. Added before any doubling, the order that gives its
 * controller the most (CR 616.1 lets them choose).
 */
export function treasureBonus(state: GameState, seat: SeatIndex): number {
  let extra = 0;
  for (const id of state.zones?.[zoneKey(seat, 'battlefield')] ?? []) {
    const inst = state.instances[id];
    if (inst === undefined || isFaceDownPermanent(inst) || allAbilitiesLost(state, inst)) continue;
    const def = state.cardDefs[inst.defKey];
    extra += printedParts(def?.oracleText, def?.name).filter((part) => part.kind === 'treasure-plus').length;
  }
  return extra;
}

/**
 * How many times over a token this seat would create is made (D652, CR 614.1a): two for each
 * token doubler it controls — face up and with its abilities — so two Parallel Lives make four.
 * Read live from the board each time, like every other printed ability here.
 */
/**
 * The counter kinds the engine keeps for itself (regeneration shields, kicked, evoked …), which are
 * not "a counter" to a card that asks for one (D870). `effects.ts` owns the list and registers it here
 * as it loads, because this module does not import that one.
 */
let COUNTER_MARKERS: ReadonlySet<string> = new Set();
export function registerCounterMarkers(markers: ReadonlySet<string>): void { COUNTER_MARKERS = markers; }
/** Whether a counter kind is one of the engine's own markers rather than a counter (D1711). */
export function isCounterMarker(kind: string): boolean { return COUNTER_MARKERS.has(kind); }

export function tokenMultiplier(state: GameState, seat: SeatIndex): number {
  let times = 1;
  // Every battlefield, because Primal Vigor's doubles anybody's tokens (D888); the others only their
  // controller's.
  for (const other of state.seats ?? []) {
    for (const id of state.zones?.[zoneKey(other.index, 'battlefield')] ?? []) {
      const inst = state.instances[id];
      if (inst === undefined || isFaceDownPermanent(inst) || allAbilitiesLost(state, inst)) continue;
      const def = state.cardDefs[inst.defKey];
      const doublers = printedParts(def?.oracleText, def?.name)
        .filter((part) => part.kind === 'token-doubler' && (part.everyone === true || other.index === seat)).length;
      times *= 2 ** doublers;
    }
  }
  return times;
}

/** The plural type words a counter prevention names, singular as `hasType` spells them (D1451). */
const PREVENTION_TYPES: Readonly<Record<string, string>> = {
  artifacts: 'artifact', creatures: 'creature', enchantments: 'enchantment', lands: 'land',
  permanents: 'permanent', planeswalkers: 'planeswalker',
};

/** One printed counter prevention (D1451), or null. See the `counter-prevention` part. */
function counterPreventionLine(line: string, name?: string): PrintedPart | null {
  const text = line.trim().replace(/\.$/, '');
  const player = /^(You|Players) can['’]t get (poison )?counters$/i.exec(text);
  if (player !== null) {
    return {
      kind: 'player-counter-prevention',
      counter: player[2] === undefined ? null : 'poison',
      whose: /^you$/i.test(player[1]!) ? 'you' : 'anyone',
    };
  }
  const solemn = /^Counters can['’]t be put on (.+)$/i.exec(text);
  if (solemn !== null) {
    const words = solemn[1]!.split(/,\s*(?:or\s+)?|\s+or\s+/).map((w) => PREVENTION_TYPES[w.trim().toLowerCase()]);
    if (words.length === 0 || words.some((w) => w === undefined)) return null;
    return { kind: 'counter-prevention', counter: null, what: words as string[], whose: 'anyone' };
  }
  const m = /^(.+?)( you control| your opponents control)? can['’]t have (?:(\+1\/\+1|-1\/-1) )?counters put on (it|them)$/i.exec(text);
  if (m === null) return null;
  const subject = m[1]!.trim();
  const selfWords = [name?.toLowerCase(), '~', 'this creature', 'this permanent'].filter((w): w is string => w !== undefined);
  const counter = m[3] ?? null;
  if (selfWords.includes(subject.toLowerCase())) {
    if (m[2] !== undefined || m[4]!.toLowerCase() !== 'it') return null;
    return { kind: 'counter-prevention', counter, what: 'self', whose: 'anyone' };
  }
  const type = PREVENTION_TYPES[subject.toLowerCase()];
  if (type === undefined || m[2] === undefined || m[4]!.toLowerCase() !== 'them') return null;
  return { kind: 'counter-prevention', counter, what: [type], whose: /opponents/i.test(m[2]) ? 'opponents' : 'you' };
}

/**
 * Whether a counter of `key` can't be put on this permanent (D1451): a printed prevention on any
 * permanent on the battlefield, face up and with its abilities, that covers it. Asked before the
 * replacements, because a counter that can't be put on is not there to be doubled.
 */
export function countersPrevented(state: GameState, target: CardInstance, key: string): boolean {
  let line: TypeLine | null = null;
  for (const seat of state.seats ?? []) {
    for (const id of state.zones?.[zoneKey(seat.index, 'battlefield')] ?? []) {
      const inst = state.instances[id];
      if (inst === undefined || isFaceDownPermanent(inst) || allAbilitiesLost(state, inst)) continue;
      const def = state.cardDefs[inst.defKey];
      for (const part of printedParts(def?.oracleText, def?.name)) {
        if (part.kind !== 'counter-prevention') continue;
        if (part.counter !== null && part.counter !== key) continue;
        if (part.what === 'self') {
          if (inst.id === target.id) return true;
          continue;
        }
        if (part.whose === 'you' && inst.zoneSeat !== target.zoneSeat) continue;
        if (part.whose === 'opponents' && inst.zoneSeat === target.zoneSeat) continue;
        line ??= characteristicsOf(state, target).typeLine;
        const typed = line;
        if (part.what.some((word) => word === 'permanent' || hasType(typed, word))) return true;
      }
    }
  }
  return false;
}

/** Whether a player can't get a counter of `key` (D1451): Melira's poison, Solemnity's any. */
export function playerCountersPrevented(state: GameState, seat: SeatIndex, key: string): boolean {
  for (const each of state.seats ?? []) {
    for (const id of state.zones?.[zoneKey(each.index, 'battlefield')] ?? []) {
      const inst = state.instances[id];
      if (inst === undefined || isFaceDownPermanent(inst) || allAbilitiesLost(state, inst)) continue;
      const def = state.cardDefs[inst.defKey];
      for (const part of printedParts(def?.oracleText, def?.name)) {
        if (part.kind !== 'player-counter-prevention') continue;
        if (part.counter !== null && part.counter !== key) continue;
        if (part.whose === 'you' && inst.zoneSeat !== seat) continue;
        return true;
      }
    }
  }
  return false;
}

/** One printed counter replacement (D652), or null. See the `counter-replacement` part. */
function counterReplacementLine(line: string, name?: string): PrintedPart | null {
  const text = line.trim().replace(/\.$/, '');
  // Vorinclex (D1548): see the `counters-by` part.
  if (/^If you would put one or more counters on a permanent or player, put twice that many of each of those kinds of counters on that permanent or player instead$/i.test(text)) {
    return { kind: 'counters-by', who: 'you', op: 'double' };
  }
  if (/^If an opponent would put one or more counters on a permanent or player, they put half that many of each of those kinds of counters on that permanent or player instead, rounded down$/i.test(text)) {
    return { kind: 'counters-by', who: 'opponent', op: 'half' };
  }
  if (/^If an effect would put one or more counters on a permanent you control, it puts twice that many of those counters on that permanent instead$/i.test(text)) {
    return { kind: 'counter-replacement', counter: null, what: ['permanent'], anyone: false, op: 'double' };
  }
  const m = /^If one or more (?:(\+1\/\+1|charge) )?counters would be put on (.+?)( you control)?, (twice that many|that many plus one)(?: of each of those kinds of| (?:\+1\/\+1|charge))? counters are put on (?:it|that creature|that permanent) instead$/i.exec(text);
  if (m === null) return null;
  const subject = m[2]!.trim();
  const selfWords = [name?.toLowerCase(), '~'].filter((w): w is string => w !== undefined);
  let what: readonly string[] | 'self';
  if (selfWords.includes(subject.toLowerCase())) {
    what = 'self';
  } else {
    const words = subject.replace(/^an? /i, '').split(/,\s*(?:or\s+)?|\s+or\s+/).map((w) => w.trim()).filter(Boolean);
    if (words.length === 0) return null;
    for (const word of words) {
      if (!/^(creature|artifact|permanent|enchantment|land|planeswalker|[A-Z][A-Za-z'-]*)$/.test(word)) return null;
    }
    what = words;
  }
  // "On a creature" with no owner is everyone's (Primal Vigor); a self reference needs no owner.
  if (m[3] === undefined && what !== 'self' && !/^a creature$/i.test(subject)) return null;
  return {
    kind: 'counter-replacement',
    counter: m[1] ?? null,
    what,
    anyone: m[3] === undefined && what !== 'self',
    op: /^twice/i.test(m[4]!) ? 'double' : 'plus-one',
  };
}

/**
 * How many counters actually go on a permanent when an effect puts `amount` of `key` on it (D652):
 * every counter replacement on the battlefield that applies — its controller's for "you control",
 * anybody's for Primal Vigor — with the "plus one"s before the doublings, the order a controller
 * choosing (CR 616.1) would pick for the most counters. Read live: the permanent's type line now,
 * and only replacements from permanents face up with their abilities.
 */
export function countersAfterReplacement(
  state: GameState, target: CardInstance, key: string, amount: number,
): number {
  if (amount <= 0) return amount;
  let plus = 0;
  let times = 1;
  let line: TypeLine | null = null;
  for (const seat of state.seats ?? []) {
    for (const id of state.zones?.[zoneKey(seat.index, 'battlefield')] ?? []) {
      const inst = state.instances[id];
      if (inst === undefined || isFaceDownPermanent(inst) || allAbilitiesLost(state, inst)) continue;
      const def = state.cardDefs[inst.defKey];
      for (const part of printedParts(def?.oracleText, def?.name)) {
        if (part.kind !== 'counter-replacement') continue;
        if (part.counter !== null && part.counter !== key) continue;
        if (part.what === 'self') {
          if (inst.id !== target.id) continue;
        } else {
          if (!part.anyone && inst.zoneSeat !== target.zoneSeat) continue;
          line ??= characteristicsOf(state, target).typeLine;
          const typed = line;
          const fits = part.what.some((word) => (word === 'permanent' ? true
            : /^[a-z]/.test(word) ? hasType(typed, word) : hasSubtype(typed, word)));
          if (!fits) continue;
        }
        if (part.op === 'plus-one') plus += 1; else times *= 2;
      }
    }
  }
  return countersByPlayer(state, (amount + plus) * times);
}

/**
 * Vorinclex's two lines (D1548), on what the other replacements left: doubled for each one whose
 * controller is putting the counters, halved (rounded down) for each one whose controller's opponent
 * is. Who puts them is `GameState.countersBy`, set while a resolution runs; with nobody named (a
 * cost, a turn-based action) nothing changes. On a permanent or a player alike.
 */
export function countersByPlayer(state: GameState, amount: number): number {
  const by = state.countersBy;
  if (amount <= 0 || by === undefined) return amount;
  let result = amount;
  for (const seat of state.seats ?? []) {
    for (const id of state.zones?.[zoneKey(seat.index, 'battlefield')] ?? []) {
      const inst = state.instances[id];
      if (inst === undefined || isFaceDownPermanent(inst) || allAbilitiesLost(state, inst)) continue;
      const def = state.cardDefs[inst.defKey];
      for (const part of printedParts(def?.oracleText, def?.name)) {
        if (part.kind !== 'counters-by') continue;
        const yours = by === inst.zoneSeat;
        if (part.who === 'you' && yours) result *= 2;
        if (part.who === 'opponent' && !yours) result = Math.floor(result / 2);
      }
    }
  }
  return result;
}

/**
 * A keyword the compiler reads as a triggered ability, not a printed part, when it stands in a
 * list (D659's ward, widened by D1787): "Trample, haste, annihilator 1" (Hideous Taskmaster),
 * "Flying, protection from spells that are one or more colors, annihilator 6" (Emrakul, the Aeons
 * Torn). `printedParts` leaves such a part out and reads the rest of the list, so the trample and
 * the haste are kept; `compile.ts` (`triggersInList`) builds the triggers, and refuses the whole
 * line when one of them does not read, so a part is never dropped silently.
 */
export const LIST_TRIGGER_PART = /^(?:ward\b.*|(?:annihilator|rampage|bushido|afflict|soulshift|renown|firebending) \d+|exalted|battle cry|mentor|training|dethrone)$/i;

export function isPrintedAbilityLine(line: string, name?: string): boolean {
  return printedParts(line, name).length > 0;
}

export function printedKeywords(oracleText: string | null | undefined): Keyword[] {
  const found = new Set<Keyword>();
  for (const part of printedParts(oracleText)) {
    if (part.kind === 'keyword') found.add(part.keyword);
  }
  return [...found];
}

/**
 * Protection printed on a card, read from its oracle text (CR 702.16).
 *
 * `printedLandwalk`'s sibling, added for the same reason and closing the same kind of hole: before
 * this, `protectionFrom` was set **only** by a continuous effect, so a card with no script had no
 * protection however plainly its text printed it. Paladin en-Vec and Phyrexian Crusader each carry
 * a `statics` entry for exactly that, and both work — what has nothing to fall back on is the card
 * that arrives from printed data, and the corpus #318 imports is unscripted by definition.
 *
 * As with landwalk, the two scripted cards are now redundant rather than wrong and they stay:
 * deleting a shipping card's static to rely on a reading added the same day buys nothing.
 */
/**
 * A card's printed toxic value: the sum of every `Toxic N` it prints (CR 702.164b).
 *
 * "Players dealt combat damage by this creature also get N poison counters" (CR 702.164a). The
 * engine's first printed ability that is a **number** rather than a word, a colour or a land type,
 * which is why it is its own part and its own field instead of an entry in `KEYWORDS`: a
 * `ReadonlySet<Keyword>` cannot say *how much*, and toxic is nothing but how much. Bushido met the
 * same wall and went round it as a pair of triggers, which was right for bushido — it **is** a
 * triggered ability (CR 702.45a) — and would be wrong here: toxic is a static ability, its poison
 * arrives with the damage rather than after it, and a trigger would put a stack object and a
 * round of priority where the rules have neither. `hit` in `combat.ts` is the enforcement.
 *
 * Summed rather than maxed, which is the rule and not a guess: 702.164b says a creature's total
 * toxic value is the sum of all its toxic abilities. No legal card prints the line twice, so the
 * sum is one term today; it is written as a sum so a granted instance has somewhere to go.
 *
 * 40 legal lines: `Toxic 1` on 26 cards, `Toxic 2` on nine, and 3, 4 and 6 on the rest.
 */
export function printedToxic(oracleText: string | null | undefined): number {
  let total = 0;
  for (const part of printedParts(oracleText)) {
    if (part.kind === 'toxic') total += part.amount;
  }
  return total;
}

/** Printed protection from qualities that are not colours (D596). See `protectionQuality`. */
export function printedProtectionQualities(oracleText: string | null | undefined): string[] {
  const found: string[] = [];
  for (const part of printedParts(oracleText)) {
    if (part.kind !== 'protection') continue;
    for (const quality of part.qualities) if (!found.includes(quality)) found.push(quality);
  }
  return found;
}

/** "Hexproof from …" printed on a card (D1791): its colours and qualities, or null when none. */
export function printedHexproofFrom(oracleText: string | null | undefined): { colours: Color[]; qualities: string[] } | null {
  const colours: Color[] = [];
  const qualities: string[] = [];
  let any = false;
  for (const part of printedParts(oracleText)) {
    if (part.kind !== 'hexproof-from') continue;
    any = true;
    for (const colour of part.colours) if (!colours.includes(colour)) colours.push(colour);
    for (const quality of part.qualities) if (!qualities.includes(quality)) qualities.push(quality);
  }
  return any ? { colours, qualities } : null;
}

export function printedProtection(oracleText: string | null | undefined): Color[] {
  const found: Color[] = [];
  for (const part of printedParts(oracleText)) {
    if (part.kind !== 'protection') continue;
    for (const colour of part.colours) if (!found.includes(colour)) found.push(colour);
  }
  return found;
}

/**
 * The one-line combat statics printed on a card, read from its oracle text (CR 506.3, CR 509.1b).
 *
 * `printedKeywords`, `printedLandwalk` and `printedProtection`'s fourth sibling, and the one whose
 * absence was hardest to see: the three fields it fills already existed, the pool's hand-written
 * cards already set them, and a dozen tests already covered the rules. What was missing was the
 * only path an **imported** card has — its printed text. Aesthir Glider blocked, Aether Figment was
 * blocked and Akoum Firebird sat home, each in flat contradiction of its own card (D495).
 *
 * It needs the card's name because, unlike the other three, these lines name their own subject.
 */
export function printedCombatStatics(
  oracleText: string | null | undefined,
  name?: string,
): { cantBlock: boolean; cantBeBlocked: boolean; mustAttack: boolean; doesntUntap: boolean } {
  const all = printedCombatFlags(oracleText, name);
  return { cantBlock: all.cantBlock, cantBeBlocked: all.cantBeBlocked, mustAttack: all.mustAttack, doesntUntap: all.doesntUntap };
}

/**
 * Every printed combat static, the blocking requirements included (D913). `printedCombatStatics`
 * keeps its four-field answer, which D495's tests pin; this is the one `characteristicsOf` reads.
 */
function printedCombatFlags(oracleText: string | null | undefined, name?: string): Record<CombatStatic, boolean> {
  const found: Record<CombatStatic, boolean> = {
    cantBlock: false, cantBeBlocked: false, mustAttack: false, doesntUntap: false,
    mustBlock: false, mustBeBlocked: false, lure: false, blockedByOne: false, blockedByThree: false, weakerCantBlock: false, weakerCantBlockYours: false,
    assignsAsUnblocked: false,
  };
  for (const part of printedParts(oracleText, name)) {
    if (part.kind !== 'combat-static') continue;
    for (const one of part.statics) found[one] = true;
  }
  return found;
}

/**
 * Every creature type, which is the vocabulary changeling needs (CR 702.73a, D506).
 *
 * **Derived from the corpus, not written from memory** (D57, D259). The rule that produced it: a
 * word in the subtype section of a type line whose head says Creature, Tribal or **Kindred** is a
 * creature type; a word that also appears in the subtype section of a line with none of those is
 * not. That second clause is what keeps `Equipment`, `Saga`, `Shrine`, `Aura`, `Clue`, `Food`,
 * `Treasure`, `Background`, `Book` and `Forest` out — all ten appear on creature type lines
 * (Gingerbrute is an "Artifact Creature — Food Golem") and all ten are artifact, enchantment or
 * land subtypes rather than creature types. A changeling that was an Equipment would be a creature
 * the engine could equip something to.
 *
 * `Kindred` is the whole of why the first two derivations were wrong. Tribal cards print a creature
 * type on a noncreature card ("Kindred Sorcery — Goblin"), and Scryfall now renders that word as
 * Kindred rather than Tribal — so the first pass classified **Goblin, Elf, Wizard, Demon,
 * Elemental, Soldier, Warrior, Merfolk, Kithkin, Faerie, Giant, Shaman, Shapeshifter, Rebel, Rogue,
 * Treefolk, Eldrazi and Lhurgoyf** as noncreature subtypes and dropped eighteen of the most-played
 * tribes in the game. Caught by spot-checking the output against names I expected rather than by
 * trusting the count.
 *
 * **316 types**, and two of them are not types: `Time` and `Lord` are the halves of "Time Lord",
 * the one creature type in Magic that is two words, split by a derivation that works a word at a
 * time. Nothing asks for either, so they are left in rather than special-cased — named here so
 * the next reader knows they were seen.
 *
 * **And one added by hand (D754): `Blinkmoth`.** A real creature type (CR 205.3m) that no printed
 * creature card carries: only Blinkmoth Nexus and Inkmoth Nexus give it, in the text of their
 * animation. A derivation from type lines cannot see it, so the creature lands that print it were
 * refused. 317 in all.
 *
 * **And sixteen more by hand (D1790)**, the same blind spot: creature types only tokens carry, so no
 * printed creature card's type line holds them. Germ, Scion, Servo, Reflection, Army, Graveborn,
 * Caribou, Prism, Camarid, Deserter, Pentavite, Tetravite, Triskelavite, Serf, Splinter and Pincher
 * (CR 205.3m). Retrofitter Foundry's "Sacrifice a Servo" was refused for want of the first of them
 * read. Words from un-sets and from licensed Universes Beyond sets that a token text names were
 * left out. 333 in all.
 */
export const CREATURE_TYPES: readonly string[] = [
  'Advisor', 'Aetherborn', 'Alien', 'Ally', 'Andorian', 'Angel', 'Antelope', 'Ape', 'Archer', 'Archon',
  'Armadillo', 'Artificer', 'Assassin', 'Assembly-Worker', 'Astartes', 'Atog', 'Aurochs', 'Avatar',
  'Azra', 'Badger', 'Barbarian', 'Bard', 'Basilisk', 'Bat', 'Bear', 'Beast', 'Beaver', 'Beeble',
  'Beholder', 'Berserker', 'Bird', 'Bison', 'Blinkmoth', 'Boar', 'Borg', 'Bringer', 'Brushwagg', "C'tan", 'Caitian',
  'Camel', 'Capybara', 'Carrier', 'Cat', 'Centaur', 'Chimera', 'Citizen', 'Cleric', 'Clown', 'Cockatrice',
  'Construct', 'Coward', 'Coyote', 'Crab', 'Crocodile', 'Custodes', 'Cyberman', 'Cyclops', 'Dalek',
  'Dauthi', 'Demigod', 'Demon', 'Detective', 'Devil', 'Dinosaur', 'Djinn', 'Doctor', 'Dog', 'Dragon',
  'Drake', 'Dreadnought', 'Drix', 'Drone', 'Druid', 'Dryad', 'Dwarf', 'Echidna', 'Efreet', 'Egg',
  'Elder', 'Eldrazi', 'Elemental', 'Elephant', 'Elf', 'Elk', 'Eternal', 'Eye', 'Faerie', 'Ferret',
  'Fish', 'Flagbearer', 'Fox', 'Fractal', 'Frog', 'Fungus', 'Gamma', 'Gargoyle', 'Giant', 'Giraffe',
  'Gith', 'Glimmer', 'Gnoll', 'Gnome', 'Goat', 'Goblin', 'God', 'Golem', 'Gorgon', 'Gorn', 'Gremlin',
  'Griffin', 'Hag', 'Halfling', 'Hamster', 'Harpy', 'Hedgehog', 'Hellion', 'Hero', 'Hippo', 'Hippogriff',
  'Homarid', 'Homunculus', 'Horror', 'Horse', 'Human', 'Hydra', 'Hyena', 'Illusion', 'Imp', 'Incarnation',
  'Inhuman', 'Inkling', 'Inquisitor', 'Insect', 'Jackal', 'Jellyfish', 'Juggernaut', 'Kangaroo',
  'Kavu', 'Kelpien', 'Kirin', 'Kithkin', 'Klingon', 'Knight', 'Kobold', 'Kor', 'Kraken', 'Kree',
  'Lamia', 'Lammasu', 'Lanthanite', 'Leech', 'Lemur', 'Leviathan', 'Lhurgoyf', 'Licid', 'Lizard',
  'Lobster', 'Lord', 'Manticore', 'Masticore', 'Mercenary', 'Merfolk', 'Metathran', 'Minion', 'Minotaur',
  'Mite', 'Mole', 'Monger', 'Mongoose', 'Monk', 'Monkey', 'Moogle', 'Moonfolk', 'Mount', 'Mouse',
  'Mutant', 'Myr', 'Mystic', 'Nautilus', 'Necron', 'Nephilim', 'Nightmare', 'Nightstalker', 'Ninja',
  'Noble', 'Noggle', 'Nomad', 'Nymph', 'Octopus', 'Officer', 'Ogre', 'Ooze', 'Orc', 'Orgg', 'Orion',
  'Otter', 'Ouphe', 'Ox', 'Oyster', 'Pangolin', 'Peasant', 'Pegasus', 'Performer', 'Pest', 'Phelddagrif',
  'Phoenix', 'Phyrexian', 'Pilot', 'Pirate', 'Plant', 'Platypus', 'Porcupine', 'Possum', 'Praetor',
  'Primarch', 'Processor', 'Q', 'Qu', 'Rabbit', 'Raccoon', 'Ranger', 'Rat', 'Rebel', 'Rhino', 'Rigger',
  'Robot', 'Rogue', 'Sable', 'Salamander', 'Samurai', 'Sand', 'Saproling', 'Satyr', 'Scarecrow',
  'Scientist', 'Scorpion', 'Scout', 'Seal', 'Serpent', 'Shade', 'Shaman', 'Shapeshifter', 'Shark',
  'Sheep', "Shi'ar", 'Siren', 'Skeleton', 'Skrull', 'Skunk', 'Slith', 'Sliver', 'Sloth', 'Slug',
  'Snail', 'Snake', 'Soldier', 'Soltari', 'Sorcerer', 'Spawn', 'Specter', 'Spellshaper', 'Sphinx',
  'Spider', 'Spike', 'Spirit', 'Sponge', 'Spy', 'Squid', 'Squirrel', 'Starfish', 'Surrakar', 'Survivor',
  'Symbiote', 'Synth', 'Talosian', 'Tellarite', 'Thalakos', 'Tholian', 'Thopter', 'Thrull', 'Tiefling',
  'Time', 'Tosk', 'Toy', 'Treefolk', 'Trilobite', 'Troll', 'Turtle', 'Tyranid', 'Unicorn', 'Utrom',
  'Vampire', 'Varmint', 'Vedalken', 'Villain', 'Volver', 'Vorta', 'Vulcan', 'Wall', 'Walrus', 'Warlock',
  'Warrior', 'Weasel', 'Weird', 'Werewolf', 'Whale', 'Wizard', 'Wolf', 'Wolverine', 'Wombat', 'Worm',
  'Wraith', 'Wurm', 'Xindi', 'Yeti', 'Zombie', 'Zubera',
  // D1790: token-only types, which no printed creature card's type line carries.
  'Germ', 'Scion', 'Servo', 'Reflection', 'Army', 'Graveborn', 'Caribou', 'Prism', 'Camarid', 'Deserter',
  'Pentavite', 'Tetravite', 'Triskelavite', 'Serf', 'Splinter', 'Pincher',
];

const CREATURE_TYPE_SET = new Set(CREATURE_TYPES.map((type) => type.toLowerCase()));

/** Whether a printed word names a creature type. */
export const isCreatureType = (word: string): boolean => (
  CREATURE_TYPE_SET.has(word.trim().toLowerCase())
);

/**
 * One thing a printed combat restriction says about a creature.
 *
 * Declarative rather than a closure, because `Characteristics` is data that the view packs, the bot
 * copies and the tests compare — a predicate in it would be a function crossing every one of those
 * boundaries. The vocabulary is the one the corpus actually prints (D498).
 *
 * **Asked about either side of a block.** D498 asks it about the would-be *blocker* ("~ can't be
 * blocked by white creatures"); D500 asks the identical question about the *attacker* ("~ can block
 * only creatures with flying"). The clause does not know or care which — it is a filter on a
 * creature — which is why one vocabulary and one matcher serve both directions and the name says
 * `clause` rather than `blocker`.
 */
export type BlockerClause =
  | { readonly kind: 'power'; readonly cmp: 'at-most' | 'at-least'; readonly n: number }
  | { readonly kind: 'colour'; readonly colour: Color }
  | { readonly kind: 'type'; readonly type: string }
  | { readonly kind: 'subtype'; readonly subtype: string }
  /** "Legendary creatures" (D1696): The Balrog, Durin's Bane, Hexmark Destroyer. */
  | { readonly kind: 'supertype'; readonly supertype: string }
  | { readonly kind: 'keyword'; readonly keyword: Keyword }
  /*
    ── The two **relational** clauses (D551) ──────────────────────────────────────────────────────

    Every clause above is a fact about one creature. These two are about **the pair**, and they are
    why `clauseMatches` now takes the other creature as a second argument rather than reading one.
    The docblock above this type used to say the matcher "sees one creature on purpose" and name
    these as #345's problem; they are two rules of the game rather than a wider vocabulary, and both
    are keyword reminder text, so writing them down invents nothing (D259).

    `shares-a-colour` — intimidate (CR 702.13a): "can't be blocked except by artifact creatures
    and/or creatures that share a color with it". A colourless creature shares a colour with
    nothing, including another colourless creature, which is the rule and not an edge case.

    `power-vs` — skulk (CR 702.118a): "can't be blocked by creatures with greater power", and the
    three printed cards that say the same thing in their own words. Both forms are needed because
    both occur: the printed cards state it as a **ban** on greater power, and the keyword table
    states it as an **allow list** of power at most this creature's, which is the same rule read
    from the other end.
  */
  | { readonly kind: 'shares-a-colour' }
  | { readonly kind: 'power-vs'; readonly cmp: 'at-most' | 'greater' };

/**
 * Whether a creature answers to this clause, in a block where `other` is the creature facing it.
 *
 * `creature` is the would-be blocker for D498's two lists and the attacker for D500's two; `other`
 * is whichever of the pair `creature` is not. One matcher still serves both ends — the clause does
 * not know which side it is being asked about — and that is exactly what makes the relational
 * clauses work from either direction.
 *
 * **`other` is required rather than optional, and that is the whole safety argument.** An optional
 * parameter would compile at all six call sites in `canBlock` and silently answer a relational
 * clause against nothing; and because these clauses appear in *allow* lists, "no clause matched"
 * means the block is refused — so a forgotten argument would make a skulk creature unblockable
 * rather than failing loudly. Required, the compiler names every site that has not been told.
 */
export function clauseMatches(
  clause: BlockerClause, creature: Characteristics, other: Characteristics,
): boolean {
  switch (clause.kind) {
    case 'power':
      return clause.cmp === 'at-most' ? creature.power <= clause.n : creature.power >= clause.n;
    case 'colour': return creature.colors.includes(clause.colour);
    case 'type': return hasType(creature.typeLine, clause.type);
    case 'subtype': return hasSubtype(creature.typeLine, clause.subtype);
    case 'supertype': return creature.typeLine.supertypes.some((one) => one.toLowerCase() === clause.supertype);
    case 'keyword': return creature.keywords.has(clause.keyword);
    /*
      Colourless shares a colour with nothing — not even with another colourless creature — because
      "shares a color" is about colours held in common and neither of them holds any (CR 702.13a,
      and the same reading protection has always had here). So an intimidating colourless creature
      is blockable only by artifact creatures, which is what the card does.
    */
    case 'shares-a-colour':
      return creature.colors.some((colour) => other.colors.includes(colour));
    case 'power-vs':
      return clause.cmp === 'at-most'
        ? creature.power <= other.power
        : creature.power > other.power;
    default: return false;
  }
}

/**
 * One evasion keyword whose rule is a restriction on blocking, expressed in the clause vocabulary.
 *
 * **Separate from the printed-list fields, and Dauthi Horror is why.** Its text is
 * `Shadow` + `Dauthi Horror can't be blocked by white creatures` — a keyword allow list and a
 * printed ban on one card. D498 refuses a card that prints both a ban and an allow list, because
 * merging them is a judgement; stuffing shadow's rule into `blockableOnlyBy` would trip that
 * refusal and the card would lose *both* restrictions. They are not in conflict: a white shadow
 * creature may not block it, for two independent reasons. So the keyword rules live here and
 * `canBlock` applies them **alongside** whatever the card prints, each list satisfied on its own.
 *
 * That is also the correct rule for a creature carrying two of these at once: every list must be
 * answered, and the clauses *within* one list are alternatives.
 */
export interface KeywordBlockRule {
  readonly keyword: Keyword;
  /** A would-be blocker must answer one of these, or it may not block this creature. */
  readonly blockedOnlyBy?: readonly BlockerClause[];
  /** This creature may block only an attacker answering one of these. */
  readonly blocksOnly?: readonly BlockerClause[];
}

/** The keyword block restrictions this engine knows, each straight from its rule (D501). */
export const KEYWORD_BLOCK_RULES: readonly KeywordBlockRule[] = [
  // CR 702.36a. Artifact *or* black, which is why a clause list is a list of alternatives.
  {
    keyword: 'fear',
    blockedOnlyBy: [{ kind: 'type', type: 'artifact' }, { kind: 'colour', colour: 'B' }],
  },
  // CR 702.28b-c, and the only rule here that restricts both directions at once.
  {
    keyword: 'shadow',
    blockedOnlyBy: [{ kind: 'keyword', keyword: 'shadow' }],
    blocksOnly: [{ kind: 'keyword', keyword: 'shadow' }],
  },
  // CR 702.5b. One direction: a creature with horsemanship may block anything it likes.
  {
    keyword: 'horsemanship',
    blockedOnlyBy: [{ kind: 'keyword', keyword: 'horsemanship' }],
  },
  /*
    Intimidate (CR 702.13a), the first rule here that needs a **relational** clause: "can't be
    blocked except by artifact creatures and/or creatures that share a color with it". Fear's
    shape with the fixed colour replaced by a comparison — which is exactly why it had to wait for
    `clauseMatches` to be handed both creatures (D551). 21 legal lines.
  */
  {
    keyword: 'intimidate',
    blockedOnlyBy: [{ kind: 'type', type: 'artifact' }, { kind: 'shares-a-colour' }],
  },
  /*
    Skulk (CR 702.118a): "can't be blocked by creatures with greater power". 14 legal lines.

    Written as an **allow list of power at most this creature's**, rather than as a ban on greater
    power, because `KeywordBlockRule` has no ban field — and the two are exactly equivalent, since
    "not greater" and "at most" are the same comparison. Stated once, in the form the table can
    hold, rather than giving the table a second field for one keyword.
  */
  {
    keyword: 'skulk',
    blockedOnlyBy: [{ kind: 'power-vs', cmp: 'at-most' }],
  },
];

/** The keyword block rules this creature's keywords impose, in `KEYWORD_BLOCK_RULES` order. */
export function keywordBlockRules(ch: Characteristics): readonly KeywordBlockRule[] {
  return KEYWORD_BLOCK_RULES.filter((rule) => ch.keywords.has(rule.keyword));
}

/** The creature types a printed blocker filter may name, capitalised as cards print them. */
const BLOCKER_SUBTYPES: readonly string[] = ['Wall', 'Walls', 'Wizard', 'Wizards'];

/**
 * One printed noun phrase describing would-be blockers, as a list of clauses any one of which the
 * blocker may answer to — or `null` for a phrase this engine cannot read.
 *
 * "creatures with power 3 or less", "artifact creatures", "white creatures", "creatures with
 * flying", "Walls", and any of those joined by "or" or "and/or". A phrase it cannot read refuses
 * the whole line, which is the half that matters: "creatures you control", "more than one creature"
 * and "three or more creatures" are all real printings and all a different rule, and reading any of
 * them as one of these would be a creature that blocks when it may not (D362).
 */
export function blockerFilter(phrase: string): readonly BlockerClause[] | null {
  /*
    **The whole phrase first, and that is not an optimisation.** Splitting on "or" before trying the
    phrase whole turned "creatures with power 3 or greater" into "creatures with power 3" and
    "greater" — Amrou Kithkin read as nothing, and the 40-line power family with it. The comparison
    words are part of one clause; "flying or reach" is two. Only a phrase that is not itself a
    clause is a list.
  */
  const whole = oneBlockerClause(phrase.trim());
  if (whole !== null) return [whole];
  /*
    "creatures with flying or reach" — one noun carrying a list of keywords, which is a different
    shape from "artifact creatures and/or white creatures" because the list is *inside* the phrase.
    Split naively and the parts come out as "creatures with flying" and a bare "reach", and the
    second is not a phrase this reader knows.

    Every word has to be a keyword the engine has, which is the gate that keeps this safe: "creatures
    with shadow" is refused, because shadow is not in `KEYWORDS` and a creature that ignored it
    would be blocked by things that cannot block it.
  */
  const withList = /^creatures? with (.+)$/i.exec(phrase.trim());
  if (withList !== null) {
    const words = withList[1]!.split(/\s*,?\s*and\/or\s+|\s*,\s*or\s+|\s+or\s+|\s*,\s*/)
      .map((word) => word.trim().toLowerCase()).filter((word) => word !== '');
    if (words.length > 1 && words.every((word) => isKeyword(word))) {
      return words.map((word) => ({ kind: 'keyword', keyword: word as Keyword } as const));
    }
  }
  // And "A, B, and C" (D1696): Serpent of Yawning Depths' four types.
  const parts = phrase.trim().split(/\s*,?\s*and\/or\s+|\s*,\s*or\s+|\s*,\s*and\s+|\s+or\s+|\s*,\s*/)
    .map((part) => part.trim()).filter((part) => part !== '');
  if (parts.length === 0) return null;
  const clauses: BlockerClause[] = [];
  for (const part of parts) {
    const clause = oneBlockerClause(part);
    if (clause === null) return null;
    clauses.push(clause);
  }
  return clauses;
}

/** One part of a printed blocker filter. */
function oneBlockerClause(part: string): BlockerClause | null {
  const lower = part.toLowerCase();
  const power = /^creatures? with power (\d+) or (less|greater)$/.exec(lower);
  if (power !== null) {
    return { kind: 'power', cmp: power[2] === 'less' ? 'at-most' : 'at-least', n: Number(power[1]) };
  }
  /*
    "creatures with greater power" (D551), which three legal cards print in their own words rather
    than through skulk. Greater than *what* is the attacker, which is the creature printing the
    line — the relational reading `clauseMatches` now supports.
  */
  if (/^creatures? with greater power$/.test(lower)) return { kind: 'power-vs', cmp: 'greater' };
  const keyword = /^creatures? with ([a-z][a-z' ]*)$/.exec(lower);
  if (keyword !== null) {
    const word = keyword[1]!.trim();
    return isKeyword(word) ? { kind: 'keyword', keyword: word } : null;
  }
  // "Legendary creatures" (D1696): a supertype, before the colour words below refuse it.
  if (/^(legendary|snow) creatures?$/.test(lower)) return { kind: 'supertype', supertype: lower.split(' ')[0]! };
  const colour = /^([a-z]+) creatures?$/.exec(lower);
  if (colour !== null) {
    const found = COLOUR_WORDS[colour[1]!];
    if (found !== undefined) return { kind: 'colour', colour: found };
    if (colour[1] === 'artifact') return { kind: 'type', type: 'artifact' };
    return null;
  }
  const subtype = BLOCKER_SUBTYPES.find((type) => type.toLowerCase() === lower);
  if (subtype !== undefined) {
    return { kind: 'subtype', subtype: subtype.replace(/s$/, '') };
  }
  /*
    Any creature type in the plural (D1696): Deathcult Rogue's "Rogues", Shifting Sliver's "Slivers",
    Serpent of Yawning Depths' "Krakens, Leviathans, Octopuses, and Serpents"; and Deluxe Dragster's
    "Vehicles", which a creature may be. Every caller hands the phrase over in lower case, so the
    word is checked against the creature types rather than by its capital.
  */
  if (/^[a-z'-]+$/.test(lower)) {
    if (lower === 'vehicles') return { kind: 'subtype', subtype: 'Vehicle' };
    const singulars = [lower.replace(/s$/, ''), lower.replace(/es$/, ''), lower.replace(/ves$/, 'f'), lower.replace(/ves$/, 'fe')];
    const known = CREATURE_TYPES.find((type) => singulars.includes(type.toLowerCase()));
    if (known !== undefined && lower !== known.toLowerCase()) return { kind: 'subtype', subtype: known };
  }
  return null;
}

/**
 * One printed line about who may block this creature, or `null`.
 *
 * Read per line and classified as a `PrintedPart`, which is the same shape D495 gave the combat
 * statics and for the same two reasons: `compile.ts` counts such a line **compiled and emits
 * nothing**, because `characteristicsOf` reads it straight off the card; and the whole-line rule
 * applies, so a sentence this cannot read refuses the line rather than handing over the half it
 * understood (D487).
 *
 * A **ban** ("can't be blocked by X") and an **allow** ("can't be blocked except by X") are not the
 * same rule and do not share a list: a ban refuses a blocker matching any clause, an allow refuses
 * one matching none.
 *
 * Counts are deliberately out. "Can't be blocked by more than one creature" (17 printed lines) and
 * "can't be blocked except by three or more creatures" (6) are about how **many** creatures block,
 * not which — a fact about the whole declaration rather than about one blocker, which is
 * `menaceSatisfied`'s family and belongs with it (D498).
 */
function printedBlockerLine(line: string, name: string | undefined): PrintedPart | null {
  const low = line.toLowerCase().replace(/\.$/, '').trim();
  const opener = " can't be blocked ";
  const subject = selfSubjects(name).find((self) => low.startsWith(`${self}${opener}`));
  if (subject === undefined) return null;
  const rest = low.slice(subject.length + opener.length).trim();
  const allow = /^except by (.+)$/.exec(rest);
  const deny = allow === null ? /^by (.+)$/.exec(rest) : null;
  const phrase = (allow ?? deny)?.[1];
  if (phrase === undefined) return null;
  const clauses = blockerFilter(phrase);
  if (clauses === null) return null;
  return { kind: allow !== null ? 'blocker-only' : 'blocker-ban', clauses };
}

/**
 * What a card prints about who may block it: a ban list, an allow list, or neither.
 *
 * The fifth printed-characteristic reader, after keywords, landwalk, protection and the combat
 * statics. 244 printed lines in 126 shapes say something about who may block this creature, and
 * these two sentences are most of them:
 *
 *     ~ can't be blocked by creatures with power 2 or less.      (31 printed lines)
 *     ~ can't be blocked except by creatures with flying.        (the allow-list half)
 *
 * **A card printing both is refused rather than merged**, and so is a second allow list, because
 * the merge rule would be a judgement nothing in the corpus asks for — and a guessed merge is a
 * creature that blocks when it may not (D362).
 */
export function printedBlockerLimit(
  oracleText: string | null | undefined,
  name?: string,
): { readonly ban: readonly BlockerClause[]; readonly only: readonly BlockerClause[] | null } {
  const ban: BlockerClause[] = [];
  let only: readonly BlockerClause[] | null = null;
  let twoAllowLists = false;
  for (const part of printedParts(oracleText, name)) {
    if (part.kind === 'blocker-ban') ban.push(...part.clauses);
    else if (part.kind === 'blocker-only') {
      if (only !== null) twoAllowLists = true;
      only = part.clauses;
    }
  }
  if (twoAllowLists || (ban.length > 0 && only !== null)) return { ban: [], only: null };
  return { ban, only };
}

/**
 * One printed line about what **this creature may block**, or `null`.
 *
 * D498's mirror, and a separate pair of fields rather than a reuse of its two. The distinction is
 * not pedantry: `~ can't be blocked by creatures with flying` keeps fliers from blocking *it*,
 * `~ can block only creatures with flying` keeps *it* from blocking anything else, and a creature
 * carrying the second is a ground blocker that happens to hit fliers — read either as the other and
 * the engine either lets a block through that the card forbids or forbids one it allows. Both are
 * wrong readings of a line it could simply have left unread (D362).
 *
 * The family, from 33,847 printings:
 *
 *     ~ can block only creatures with flying.              (29 lines, the whole allow-list half)
 *     ~ can't block creatures with power 3 or greater.      (6)
 *     ~ can't block creatures with power 2 or less.         (2)
 *
 * Every other `can block only` printing hands the restriction to **somebody else** — an Aura's
 * "Enchanted creature", Chaosphere's "Creatures with flying", or a token-making spell quoting the
 * sentence onto the token it creates — so the whole-line subject rule refuses them all, as it does
 * for D495's statics and D498's lists.
 *
 * `~ can't block` and `~ can't block and can't be blocked` are **D495's** statics and are read
 * there: `printedParts` asks `printedCombatLine` first, and in any case the ban regex here needs a
 * filter phrase after "block" and finds none. `~ can't block if you control an untapped land` is
 * refused for its filter, which is a condition and not a creature.
 */
function printedBlocksLine(line: string, name: string | undefined): PrintedPart | null {
  const low = line.toLowerCase().replace(/\.$/, '').trim();
  const subject = selfSubjects(name).find((self) => low.startsWith(`${self} can`));
  if (subject === undefined) return null;
  const rest = low.slice(subject.length).trim();
  const allow = /^can block only (.+)$/.exec(rest);
  const deny = allow === null ? /^can't block (.+)$/.exec(rest) : null;
  const phrase = (allow ?? deny)?.[1];
  if (phrase === undefined) return null;
  const clauses = blockerFilter(phrase);
  if (clauses === null) return null;
  return { kind: allow !== null ? 'blocks-only' : 'blocks-ban', clauses };
}

/**
 * What a card prints about what **it** may block: a ban list, an allow list, or neither.
 *
 * `printedBlockerLimit`'s mirror, with the same refusal when a card prints both — the merge rule
 * would be a judgement nothing in the corpus asks for, and a guessed merge is a creature that
 * blocks when it may not, or refuses a block it may make (D362, D498).
 */
export function printedBlocksLimit(
  oracleText: string | null | undefined,
  name?: string,
): { readonly ban: readonly BlockerClause[]; readonly only: readonly BlockerClause[] | null } {
  const ban: BlockerClause[] = [];
  let only: readonly BlockerClause[] | null = null;
  let twoAllowLists = false;
  for (const part of printedParts(oracleText, name)) {
    if (part.kind === 'blocks-ban') ban.push(...part.clauses);
    else if (part.kind === 'blocks-only') {
      if (only !== null) twoAllowLists = true;
      only = part.clauses;
    }
  }
  if (twoAllowLists || (ban.length > 0 && only !== null)) return { ban: [], only: null };
  return { ban, only };
}

/** The spellings a card uses for itself as the subject of a printed sentence. */
function selfSubjects(name?: string): readonly string[] {
  return [
    ...(name === undefined
      ? []
      : [name.toLowerCase(), shortName(name)?.toLowerCase()].filter((x): x is string => x !== undefined)),
    ...SELF_TYPE_WORDS.map((word) => `this ${word.toLowerCase()}`),
  ];
}

/**
 * Landwalk printed on a card, read from its oracle text (CR 702.14).
 *
 * The sibling of `printedKeywords`, and separate for the reason `Characteristics.landwalk` is its
 * own field rather than a keyword: there is one landwalk rule and a dozen land types, so the
 * engine stores the *types* and not a dozen keyword strings.
 *
 * It exists for the **unscripted** card. `KEYWORDS` has no `islandwalk`, so `printedKeywords` could
 * never return one, and before this `landwalk` was set only by a continuous effect — which is why
 * River Boa and the Squid token each carry a `statics` entry for the islandwalk their own text
 * already prints. Both of them work, and a test pins the Squid's; what has no script to fall back on
 * is a card that arrives from printed data, and the corpus #318 imports is unscripted by definition.
 *
 * So the two scripted cards are now redundant rather than wrong, and they stay: deleting a shipping
 * card's static to rely on a reading added the same day buys nothing. What this closes is the hole
 * underneath them.
 *
 * Read with the same whole-line rule as `printedKeywords`: a landwalk line is a comma-separated
 * list of landwalks and nothing else, so "Islandwalk" counts and "target creature gains islandwalk"
 * does not.
 */
export function printedLandwalk(oracleText: string | null | undefined): string[] {
  const found = new Set<string>();
  for (const part of printedParts(oracleText)) {
    if (part.kind === 'landwalk') found.add(part.type);
  }
  return [...found];
}

/**
 * "~ is all colors" (D2126): Sphinx of the Guildpact, Transguild Courier, Fallaji Wayfarer, whose
 * "This ability doesn't affect its color identity" is true of every such ability printed in rules
 * text (CR 903.4) and reads as nothing more. The name or "this creature"; the first word of a
 * legendary name too.
 */
export function isAllColoursLine(line: string, name: string): boolean {
  const m = /^(.+?) is all colors\.?(?: This ability doesn't affect its color identity\.?)?$/i.exec(line.trim());
  if (m === null || name === '') return false;
  const who = m[1]!.toLowerCase();
  return who === name.toLowerCase() || who === 'this creature' || who === name.split(',')[0]!.toLowerCase();
}

/**
 * Colours a card is, from its mana cost's colour requirements plus any colour indicator — **unless
 * it prints Devoid, in which case it has none** (CR 702.114a).
 *
 * ## Why devoid is read here and nowhere else
 *
 * 132 legal printings say `Devoid`, and every one of them arrives from card data with a non-empty
 * `colors` array, because that field is derived from the mana cost: Abstruse Interference is
 * `{2}{U}` and the row says blue. The card is **colorless**, and the engine was playing all 132 as
 * coloured — a Counterspell-for-blue could counter one, protection from black turned aside a devoid
 * Eldrazi, and the colour filters counted them.
 *
 * This function is the one place the engine asks what colour a card is: `characteristicsOf` calls it
 * for every permanent and every spell on the stack, and `copySpell` calls it for a copy's own
 * characteristics. So the reading goes here rather than in `printedDef`, which would leave anything
 * holding a def built another way still wrong, and rather than in both, which is two sources for one
 * fact — the thing this file keeps removing.
 *
 * Colour **identity** is deliberately untouched (CR 903.4): a devoid card's identity still comes
 * from the mana symbols on it, which is why a Commander deck may not run one outside its colours.
 * Nothing in this package computes identity, and the field this reads is not it.
 */
export function printedColors(def: CardDef | undefined): Color[] {
  if (printedParts(def?.oracleText).some((part) => part.kind === 'devoid')) return [];
  // "~ is all colors" (D2126): a characteristic-defining ability, so in every zone (CR 604.3).
  if ((def?.oracleText ?? '').split('\n').some((line) => isAllColoursLine(line, def?.name ?? ''))) {
    return ['W', 'U', 'B', 'R', 'G'];
  }
  const declared = (def?.colors ?? []).map((c) => String(c).toUpperCase());
  return (['W', 'U', 'B', 'R', 'G'] as Color[]).filter((c) => declared.includes(c));
}

/**
 * Whether a printed line is **devoid** — the one keyword declaration whose entire effect is a fact
 * about the `CardDef` rather than anything a script could carry (D516).
 *
 * Exists because the two compile paths disagreed about it. A permanent's lines go through
 * `isPrintedAbilityLine`, which counts `Devoid` compiled and emits nothing, exactly right: the
 * reading lives in `printedColors` above. A spell's lines go through `spellScriptFor`, where a
 * keyword declaration nothing can *build* lands in `declared` and is reported unread — which was
 * right until D515, when `printedColors` started reading it. After that the same printed word was
 * compiled on Turn Against's Eldrazi cousins and unread on Turn Against, while the engine played
 * both colourlessly. Five legal spells had this as their only unread line.
 *
 * Narrow on purpose. The other members of `PrintedPart` — landwalk, protection, the combat statics,
 * the blocker bans — are facts about a permanent on the battlefield and cannot appear on an instant
 * or a sorcery, so widening this to "any part read off the def" would buy nothing and would let a
 * genuinely unread battlefield line through on a card type that cannot have one.
 */
export function isDevoidLine(line: string): boolean {
  return printedParts(line).some((part) => part.kind === 'devoid');
}

export type EffectDuration =
  | 'end-of-turn'
  | 'end-of-combat'
  /**
   * "Until your next turn", where *you* is the effect's own `controller`.
   *
   * The first duration here anchored to a seat rather than to a point in the current turn, and goad
   * is why: a goad cast on somebody else's turn has to survive the end of that turn and every turn
   * in between, then end when the goading player's own turn begins. `end-of-turn` would expire it
   * before the combat it exists to force, which is worse than not having the card.
   *
   * Expired in the untap step, which is the first thing a turn does — so the effect is gone before
   * anybody could read it, rather than lingering through the turn that ends it.
   */
  | 'until-controllers-next-turn'
  | 'permanent';

/**
 * A continuous effect currently modifying the battlefield.
 *
 * `scope` decides who it applies to. `source` is kept so an effect can be removed when the
 * permanent that made it leaves, which is what makes a static anthem work.
 */
export interface ContinuousEffect {
  readonly id: string;
  readonly source: string;
  /**
   * Installed from the permanent's own printed statics (D1832, `applyStatics`), as opposed to an
   * Aura's grant to its host or a resolved effect. The arrival guards ask this, so an Aura's grant
   * installed as it resolved no longer stops its statics from being installed.
   */
  readonly fromStatic?: true;
  /** A static that works from its card's graveyard (D2211): kept only while the card is there. */
  readonly inGraveyard?: true;
  readonly controller: SeatIndex;
  readonly scope:
    | { readonly kind: 'cards'; readonly ids: readonly string[] }
    | { readonly kind: 'controller-creatures' }
    /** "Creature tokens you control …" (D655): the controller's creatures that are tokens. */
    | { readonly kind: 'controller-tokens' }
    /**
     * "Commander creatures you own …" (D1089, the Backgrounds): creatures that are a commander and
     * that the effect's controller **owns**, whoever controls them now: a commander an opponent has
     * stolen keeps the Background's gift. "You" is the Background's controller.
     */
    | { readonly kind: 'commander-creatures' }
    /** "Lands you control are every basic land type …" (D699, Dryad of the Ilysian Grove). */
    | { readonly kind: 'controller-lands' }
    /** "Each land is a Swamp in addition to its other land types." (D699, Urborg). */
    | { readonly kind: 'all-lands' }
    /**
     * Artifacts and enchantments on the battlefield (D1104), for an ability granted in quotes:
     * the controller's artifacts, every artifact, every enchantment, or every enchantment but the
     * source ("Other enchantments have …").
     */
    | { readonly kind: 'artifacts-you-control' } | { readonly kind: 'all-artifacts' }
    | { readonly kind: 'all-enchantments' } | { readonly kind: 'other-enchantments' }
    /** Every permanent its controller has, or every one but the source (D801): Avacyn, Angel of Hope. */
    | { readonly kind: 'permanents-you-control' } | { readonly kind: 'other-permanents-you-control' }
    /** Its controller's enchantments or artifacts but the source (D819): Sterling Grove's shroud. */
    | { readonly kind: 'enchantments-you-control' } | { readonly kind: 'other-enchantments-you-control' }
    | { readonly kind: 'other-artifacts-you-control' }
    /** Your opponents' artifacts or lands, and every planeswalker (D1226). */
    | { readonly kind: 'opponent-artifacts' } | { readonly kind: 'opponent-lands' } | { readonly kind: 'all-planeswalkers' }
    | { readonly kind: 'planeswalkers-you-control' }
    /** Every land that isn't basic (D1246): Blood Moon, Magus of the Moon. */
    | { readonly kind: 'nonbasic-lands' }
    /** Every land with this subtype (D1801): Conversion, Glaciers. */
    | { readonly kind: 'lands-of-subtype'; readonly subtype: string }
    /** Every permanent with this card name (D1237): Pithing Needle's. A face-down one has no name. */
    | { readonly kind: 'named'; readonly name: string }
    /**
     * Every creature its controller has **except the one that made it**.
     *
     * The usual templating on a creature that buffs a team — "*other* creatures you control get
     * +1/+0" — and the difference matters in combat: a 2/2 lord that pumped itself attacks as a
     * 3/2. `source` is what it excludes, which is why a continuous effect keeps it.
     */
    | { readonly kind: 'other-controller-creatures' }
    /** "Creatures your opponents control get -1/-0" (D941): every creature but its controller's. */
    | { readonly kind: 'opponent-creatures' }
    /** "Creatures enchanted player controls get -1/-1" (D1949): the creatures of the player a Curse enchants. */
    | { readonly kind: 'enchanted-player-creatures' }
    /**
     * Every creature of one type its controller has — "other Goblin creatures you control get
     * +1/+1", and every tribal lord ever printed.
     *
     * The only scope here that carries a value, which is why `other` is a field on it rather than a
     * second `kind` the way `other-controller-creatures` is: a parameterised scope already has to
     * be read rather than matched, so one more field costs nothing, where two bare tags would have
     * become four.
     *
     * Matched against the type line **after layer 4** wherever the caller has one (CR 613.1d before
     * 613.1f), so a permanent that was *given* a creature type is in the scope. No card in the pool
     * adds a subtype yet, so that half is ordering rather than a feature anything uses — it has a
     * test built on a hand-made effect, because the ordering is the kind of thing that is free to
     * get right now and expensive to discover later. The two callers that have only the printed
     * line are the layer-4 pass itself, which cannot have its own output, and
     * `combatDamagePrevented`, where nothing in the pool cares.
     */
    /**
     * "Creatures you control **of the chosen color** get +1/+1" (D643): creatures of a colour,
     * yours or (`everyone`) anybody's. The colour is read from layer 5 alone — printed colours and
     * any colour-setting effect — because a creature's whole characteristics are what this scope is
     * helping to compute. See `layerFiveColours`.
     */
    | {
        readonly kind: 'controller-color';
        readonly color: Color;
        readonly everyone?: true;
        readonly other?: boolean;
        /** "Nonblack creatures get -1/-1" (D2214): the creatures that are not the colour. */
        readonly not?: true;
      }
    | {
        readonly kind: 'controller-subtype';
        readonly subtype: string;
        /** "All Slivers": every creature of the type, whoever controls it (D620). */
        readonly everyone?: true;
        /** "**Other** Goblin creatures", which is how almost every lord is worded. */
        readonly other?: boolean;
      }
    // `other` (D2258): every creature but the source, "Other creatures get -1/-1".
    | { readonly kind: 'all-creatures'; readonly other?: true }
    /**
     * **The two creatures of a soulbond pair**, read off the board rather than written down
     * (CR 702.95a).
     *
     * The only scope here whose membership *changes* while the effect sits there, and that is the
     * whole reason it is a scope rather than an `ids` list. Every other static is created as its
     * permanent enters, with the cards it reaches fixed at that moment; a pair is made and broken
     * by state-based action long after the Wolfir Silverheart arrived, and an `ids` list would
     * have to be edited in step with it from three places that break pairs.
     *
     * So the effect is created once, with `duration: 'permanent'`, and asks `source.pairedWith`
     * every time it is read. Unpaired, it reaches nobody at all — "as long as this creature is
     * paired with another creature" is a condition that holds itself.
     */
    | { readonly kind: 'pair' }
    /**
     * One player, rather than any permanent.
     *
     * The only scope here that names a seat, and the only one `characteristicsOf` can never match,
     * because a player has no characteristics to modify. It exists for the one kind of effect that
     * has to be able to point at a player the same way it points at a creature: a prevention
     * shield, whose printed target is "any target" (CR 115.4). `effectApplies` says so out loud
     * rather than falling through the default, so the next effect that wants a seat scope finds
     * the question already asked.
     */
    | { readonly kind: 'seat'; readonly seat: SeatIndex }
    /**
     * **One player and the permanents they control** — "you and/or permanents you control".
     *
     * The second scope `characteristicsOf` can never match, and it exists for the same reason
     * `seat` does: a prevention shield has to be able to cover something that is not a permanent.
     * This one covers *both*, which is what the two redirection cards say and what no other scope
     * here can express — `seat` is the player alone and `controller-creatures` is the creatures
     * alone, and a card that covers the pair with **one** quantity cannot be two effects, because
     * two would prevent twice as much.
     *
     * Read live rather than fixed as an id list, so a creature that arrives after the shield is
     * under it too. That is the printed card: "damage that would be dealt to you and/or permanents
     * you control this turn" does not name them when it resolves.
     */
    | { readonly kind: 'seat-side'; readonly seat: SeatIndex };
  readonly power?: number;
  readonly toughness?: number;
  readonly keywords?: readonly Keyword[];
  /** Removes keywords, for effects like "loses flying". */
  readonly removeKeywords?: readonly Keyword[];
  /**
   * "… and can't have or gain flying" (D1446, the Archetypes): removed after every other effect is
   * folded, whatever its timestamp, so no grant brings the keyword back while this applies.
   */
  readonly cantHaveKeywords?: readonly Keyword[];
  /** Blanket "can't attack or block", which is Pacifism and friends. */
  readonly cantAttack?: boolean;
  readonly cantBlock?: boolean;
  /**
   * "Doesn't untap during its controller's untap step" (D589) — Apathy's Aura, Basalt Monolith's
   * own drawback, a Cement Shoes. Read by the untap step (`untapAll`), which leaves the permanent
   * as it is. Not the one-shot "next untap step", which is `CardInstance.frozen` and is spent by
   * the step happening; this lasts as long as the effect does.
   */
  readonly doesntUntap?: boolean;
  /**
   * "Attacks each combat if able" (CR 508.1d). The opposite of `cantAttack`, and the harder of the
   * two: a restriction is checked against one creature, a *requirement* is checked against the
   * whole declaration — a creature that could have attacked and did not makes the declaration
   * illegal, and "could have" has to account for being tapped, summoning-sick, Pacified, or
   * having nobody legal to attack.
   */
  readonly mustAttack?: boolean;
  /**
   * The four blocking requirements (CR 509.1c, D913), checked against the whole declaration by
   * `blockRequirementIssue`:
   * - `mustBlock`: "<this creature> blocks each combat if able" (it blocks something);
   * - `mustBlockAttacker`: "target creature blocks ~ this turn if able" and provoke (the creature
   *   with the effect blocks the attacker named here);
   * - `mustBeBlocked`: "~ must be blocked if able" (at least one creature blocks it);
   * - `lure`: "all creatures able to block ~ do so" (each one that can, does).
   */
  readonly mustBlock?: boolean;
  readonly mustBlockAttacker?: string;
  /**
   * "Target creature can't block ~ this turn" (D1323): Kozilek's Pathfinder, Screeching Griffin. The
   * creature in scope can't block the attacker with this id; anything else it may.
   */
  readonly cantBlockAttacker?: string;
  readonly mustBeBlocked?: boolean;
  readonly lure?: boolean;
  /** "Can't be blocked by more than one creature" (D937, CR 509.1b). */
  readonly blockedByOne?: boolean;
  /** "Can't be blocked except by three or more creatures" (D1491): see `Characteristics.blockedByThree`. */
  readonly blockedByThree?: boolean;
  /** "May assign its combat damage as though it weren't blocked", granted (D772). */
  readonly assignsAsUnblocked?: boolean;
  /**
   * "Assigns combat damage equal to its toughness rather than its power" (D1318, CR 510.1a): Doran,
   * Belligerent Brontodon. Only the combat damage it assigns; its power is unchanged for anything
   * else that reads it.
   */
  readonly assignsByToughness?: boolean;
  /**
   * The same, only while the creature's toughness is greater than its power (D1503): Ancient
   * Lumberknot, Bedrock Tortoise, Tapestry Warden. Asked of its final size, after every layer.
   */
  readonly assignsByToughnessIfGreater?: boolean;
  /**
   * "Can block an additional creature each combat", granted (D1534): High Ground and Brave the Sands
   * on the team, Echo Circlet and Vanguard's Shield on the equipped creature, and "this turn" from an
   * ability (Anurid Swarmsnapper, Act of Heroism). Added to the printed count, as each is another
   * permission (CR 509.1b).
   */
  readonly extraBlocks?: number;
  /**
   * "Enchanted creature can block only creatures with flying", granted (D1559): Air Bladder, Stratus
   * Walk. The printed allow list (`blocksOnly`, D500) given by an effect. A creature with a list of
   * its own keeps only the clauses both share: stricter than "every list must be answered" where
   * the two differ, and the same where they agree. Stated.
   */
  readonly blocksOnlyGranted?: readonly BlockerClause[];
  /**
   * "~ can't be blocked this turn except by creatures with haste" (D1592, Gingerbrute): the printed
   * allow list on who may block it (`blockableOnlyBy`, D498) given by an effect, merged as
   * `blocksOnlyGranted` is: a creature with a list of its own keeps only the clauses both share.
   */
  readonly blockableOnlyByGranted?: readonly BlockerClause[];
  /**
   * "~ can't be blocked by creatures with power 2 or less this turn" (D1619, Cavern Stomper): the
   * printed ban on who may block it (`cantBeBlockedBy`, D498) given by an effect, added to the
   * creature's own: a blocker answering any clause of either may not block.
   */
  readonly cantBeBlockedByGranted?: readonly BlockerClause[];
  /**
   * "Creatures you control can boast twice during each of your turns rather than once" (D1563,
   * Birgi, God of Storytelling). Read by `usesLeftThisTurn` on a boast ability.
   */
  readonly boastsTwice?: boolean;
  /**
   * "Until your next turn, you may cast sorcery spells as though they had flash." (D1812, Teferi,
   * Time Raveler's +1): a permission of `controller`'s, read by `flashGranted`. Its scope is no card.
   */
  readonly sorceriesAsFlash?: true;
  /**
   * "Target creature can't be regenerated this turn" (D1593, Furnace Brood, Orcish Healer): a
   * regeneration shield on it does nothing while this lasts (CR 701.15). Read by
   * `spendRegeneration`, which a destruction and lethal damage both go through.
   */
  readonly cantBeRegenerated?: boolean;
  /**
   * "You may activate abilities of creatures you control as though those creatures had haste"
   * (D1564): Shang-Chi, Thousand-Year Elixir, Tyvar; "other creatures" (Dynaheir). Summoning
   * sickness no longer stops a {T} or {Q} ability (CR 302.6), and the creature still may not attack.
   */
  readonly activateAsHaste?: boolean;
  /** "Its activated abilities can't be activated" (D943): Arrest, mana abilities included. */
  readonly cantActivate?: boolean;
  /** "… unless they're mana abilities" (D944): Faith's Fetters, which leaves the mana abilities. */
  readonly cantActivateNonMana?: boolean;
  /**
   * "Can't be blocked by Walls." A restriction on the *blocker*, read from the attacker, which is
   * the only shape of evasion in this pool that is not a keyword — so it lives here rather than
   * in `Keyword`, and `canBlock` reads it the way `dealCombatDamage` reads `preventsCombatDamage`.
   */
  readonly cantBeBlockedByWalls?: boolean;
  /** "~ can block creatures with shadow as though it had shadow" (D1642): Heartwood Dryad, Aetherflame Wall. */
  readonly blocksAsShadow?: boolean;
  /**
   * "~ can attack as though it didn't have defender" (D1646): defender's ban on attacking (CR
   * 702.3b) is lifted while this applies. The keyword stays, for whatever else reads it.
   */
  readonly attacksDespiteDefender?: boolean;
  /**
   * "Can't be blocked" with nothing after it — the absolute kind of evasion, which this pool had
   * none of. Read off the attacker by `canBlock`, like `cantBeBlockedByWalls`.
   */
  readonly cantBeBlocked?: boolean;
  /**
   * **Landwalk**: the land subtypes this creature cannot be blocked while the *defending player*
   * controls (CR 702.14). "Islandwalk" is `['Island']`.
   *
   * A list rather than a flag, and a list of subtypes rather than an enum, because the question is
   * a parameter: there is one landwalk rule and a dozen land types, which is the same argument
   * `statics`' subtype scope settled (D57). What makes it different from every other evasion here
   * is *where* it is read — the attacker says which subtype, and the answer is on the other
   * player's battlefield at the moment blockers are declared, which is why it cannot be a keyword
   * and cannot be decided when the attack is declared.
   */
  readonly landwalk?: readonly string[];
  /**
   * "Creatures with swampwalk can be blocked as though they didn't have swampwalk" (D1641): Quagmire,
   * Gosta Dirk, Great Wall, Undertow, Crevasse, Deadfall, Lord Magnus, Ur-Drago. The land type is
   * taken out of the creature's `landwalk` after every effect has been merged, so a walk granted later
   * is ignored too.
   */
  readonly ignoresLandwalk?: string;
  /**
   * "~ can't be blocked as long as defending player controls an artifact" (D1486): Neurok Spy,
   * Scrapdiver Serpent, the Beebles. Landwalk's question with any permanent: the attacker cannot be
   * blocked while the defending player controls `atLeast` permanents of all of `types`
   * (`untapped` ones, where the card says so). Read where landwalk is, as blocks are declared.
   */
  readonly evadesWhileDefender?: readonly DefenderEvasion[];
  /**
   * "Attacks a player other than you if able" (CR 701.38a) — goad's second half, where *you* is
   * this effect's `controller`.
   *
   * The Comprehensive Rules call this a requirement, like `mustAttack`, but it is enforced as a
   * conditional restriction: the creature may not be aimed at the goading player *while there is
   * another player it could attack instead*. Those are the same rule from two directions, and the
   * restriction is the half a declaration can actually be checked against — and the half a table
   * can keep a player from building.
   *
   * Two goaders cancel out rather than stacking into an impossible demand: if every player the
   * creature could attack has goaded it, no requirement can be met and all of them are legal,
   * which is what "if able" means and what `attackAimIssue` works out.
   */
  readonly mustAttackAnotherPlayer?: boolean;
  /**
   * "Can't attack you or planeswalkers you control" (D1537), "you" being this effect's controller:
   * the Vow cycle, Gift of Doom's kin. The creature may attack anybody else. See
   * `Characteristics.cantAttackSeats`.
   */
  readonly cantAttackController?: boolean;
  /**
   * Protection from each of these colours (CR 702.16).
   *
   * One flag for four rules, which is what makes protection the awkward keyword it is: a creature
   * with protection from red cannot be **d**amaged, **e**nchanted or equipped, **b**locked or
   * **t**argeted by anything red. Each of those four lives somewhere different in this engine —
   * `dealDamage`, `equipTo`, `canBlock`, and target legality — and a keyword that only did three of
   * them would be worse than none, because a player would trust it.
   *
   * Carried as colours rather than as a predicate because that is how every printed version reads,
   * and because the thing it is compared against — a source's colours — is itself a list.
   */
  readonly protectionFrom?: readonly Color[];
  /**
   * "This effect doesn't remove ~" (D1189): the White Ward cycle. This effect's protection does not
   * make its own source, the Aura, an illegal attachment (CR 702.16d), so the Aura stays on.
   * Protection from the same colour from anywhere else still removes it.
   */
  readonly protectionSparesSource?: true;
  /**
   * "Protection from the chosen color" (D1190) on an Aura or Equipment: the colour the effect's
   * source chose as it entered (`CardInstance.chosen`), read live, so the effect is the same object
   * whether it was installed before or after the choice was recorded. No colour chosen, none given.
   */
  readonly protectionFromChosen?: true;
  /**
   * "Protection from each color that's not in your commander's color identity" (D849, Commander's
   * Plate): the colours outside the effect controller's commander identity, read live. No commander,
   * every colour.
   */
  readonly protectionOutsideIdentity?: true;
  /**
   * Protection from qualities that are not colours, granted (D1645): "Enchanted creature has
   * protection from creatures" (Holy Mantle, Spirit Mantle, Unquestioned Authority). The tags are
   * `protectionQuality`'s, added to the printed ones in `Characteristics.protectionQualities`.
   */
  readonly protectionQualities?: readonly string[];
  /**
   * Toxic granted (D2159): "Enchanted creature has toxic 2" (Necrogen Communion), "Equipped creature
   * … has toxic 1" (Prosthetic Injector). Added to the printed toxic (CR 702.164b: the total of all
   * its toxic abilities), and lost with the rest when the creature loses all abilities.
   */
  readonly toxic?: number;
  /**
   * Damage to each permanent in scope reduced by this much (D2166): "If a source would deal damage to
   * equipped creature, prevent 2 of that damage" (Shield of the Realm). A prevention (CR 615.1), so
   * damage that can't be prevented ignores it; several add up.
   */
  readonly damageReduced?: number;
  /**
   * **Triggered abilities this effect hands the permanents in scope** (CR 113.6, 603.2) — the
   * indices of entries in the *source card's* `grantedTriggers`.
   *
   * Indices rather than the ability itself, and that is the whole design. A `TriggerDef` is a bag
   * of functions — a condition, an effect, a target filter — and `GameState` is data that is
   * cloned, serialised and handed between a socket layer and a bot search. Putting a closure on an
   * effect would have made the state uncloneable at the first card that used it. So the effect
   * carries a *reference* and the script is still the single definition: the grantor is `source`,
   * its card name comes off its instance, and `scriptFor(name).grantedTriggers[i]` is the ability.
   *
   * It rides here rather than on a declaration of its own because the hard parts are already
   * solved on this object. Who gets it is `scope`, which can name one card (an Aura's host), a
   * team, a creature type, or — the one that made this worth building — a soulbond `pair`, whose
   * membership changes under the effect while it sits there. How long for is `duration`, and the
   * effect is removed with the permanent that made it by the same pass that takes away an anthem.
   * A second declaration would have had to re-answer all of that.
   */
  readonly grants?: readonly number[];
  /**
   * The grantor of `grants` when it is not `source` (cipher, D936): the card **encoded on** the
   * creature, in exile, whose `grantedTriggers` hold the ability. `source` stays the creature, so
   * the effect ends as it leaves the battlefield (CR 702.99c); and the grant stops as soon as the
   * card is no longer exiled encoded on it.
   */
  readonly encodedCard?: string;
  /**
   * Filters on who in `scope` the effect reaches (D941): "Attacking creatures you control get
   * +1/+0", "Each creature you control with a +1/+1 counter on it has trample". Read live, so a
   * creature is in it exactly while it attacks, or while it has the counter.
   */
  readonly onlyAttacking?: true;
  /** Nontoken permanents only (D871, Ashaya's "Nontoken creatures you control"). */
  readonly onlyNontoken?: true;
  /** Tokens only, of any type (D873, Jaheira's "Tokens you control have …"). */
  readonly onlyTokens?: true;
  readonly onlyWithCounter?: string;
  /**
   * "Other creatures you control **with flying** get +1/+1" (D1126): the creature's own keyword,
   * read live after layer 6. Only on a static that changes size alone, which is what makes the
   * guard in `effectApplies` sound: computing the keywords leaves this effect out, and leaving it
   * out cannot change a keyword.
   */
  readonly onlyWithKeyword?: Keyword;
  /** "Creatures **without flying** can't attack" (D1608, Moat): the mirror of `onlyWithKeyword`. */
  readonly onlyWithoutKeyword?: Keyword;
  /**
   * By power (D1763), read live by `onlyWithKeyword`'s guard, so only on a static that changes no
   * power: "Creatures with power 3 or greater can't attack" (`onlyPowerAtLeast`), and Ensnaring
   * Bridge's "Creatures with power greater than the number of cards in your hand can't attack"
   * (`onlyPowerAboveHand`: the static's controller's hand, counted as it is asked).
   */
  readonly onlyPowerAtLeast?: number;
  readonly onlyPowerAboveHand?: true;
  /**
   * And by what the creature is (D735): "Artifact creatures you control get +1/+1", "Legendary
   * creatures …", "Untapped creatures …", "Multicolored creatures …". Every word must hold, read
   * live off the creature's type line after layer 4 and its colours after layer 5.
   */
  readonly onlyKind?: readonly CreatureKindWord[];
  /**
   * And by the creature's subtypes and colours (D814): "As long as equipped creature is a Human or
   * an Angel, it has vigilance", "As long as enchanted creature is red, it gets +1/+1". Any one
   * listed subtype will do, and any one colour, read live after layers 4 and 5 like `onlyKind`.
   */
  readonly onlySubtypes?: readonly string[];
  readonly onlyColours?: readonly Color[];
  /**
   * And none of these subtypes (D828): Death Baron's "Skeletons you control and other Zombies you
   * control" is two scopes, and the second leaves out what the first already reached, so a
   * Zombie Skeleton gets the bonus once.
   */
  readonly notSubtypes?: readonly string[];
  /**
   * **The host filters inverted** (D1699): Gift of Fangs' "Enchanted creature gets +2/+2 as long as
   * it's a Vampire. Otherwise, it gets -2/-2." The second part carries the first part's filters
   * (`onlyAttacking`, `onlyKind`, `onlySubtypes`, `onlyColours`) and this flag, and reaches a
   * creature exactly when they do not all hold, so the two parts never apply together.
   */
  readonly otherwise?: true;
  /**
   * **Activated abilities this effect hands the permanents in scope** (CR 113.6) — the indices of
   * entries in the *source card's* `grantedAbilities`.
   *
   * `grants`' sibling, and a second field rather than a second meaning for it, because the two
   * index different arrays on the script: one holds `TriggerDef`s, the other `AbilityDef`s, and a
   * shared index list would make every reader guess which array an index belonged to. Everything
   * `grants`' docblock says about *why indices* applies unchanged — an `AbilityDef` is a bag of
   * functions and this object has to stay cloneable.
   *
   * Collected by `grantedAbilitiesOn`, which is `grantedTriggersOn` with the other field read:
   * same scope, same duration, same layer-6 erasure.
   */
  readonly grantsAbilities?: readonly number[];
  /**
   * Combat damage involving the permanents in scope does not happen — dealt **by** them and dealt
   * **to** them. A Fog is this with an all-creatures scope; a Maze of Ith is it scoped to one card.
   *
   * Carried on a continuous effect rather than built as a prevention subsystem, because everything
   * such an effect needs already exists here: a scope that can name one card or every creature, a
   * duration, an expiry pass, and a source. The engine applies it in exactly one place —
   * `dealCombatDamage` — which is also what keeps the name honest.
   *
   * **Combat damage only, and deliberately so.** "Prevent the next 3 damage" is a different shape:
   * a shield with a quantity that is spent, which has to survive partial use and interact with
   * every source of damage rather than one. Nothing in this pool needs it, and a flag that claimed
   * to prevent damage in general while only covering combat would be worse than one that says what
   * it does.
   */
  readonly preventsCombatDamage?: boolean;
  /**
   * "Prevent all damage that would be dealt **to** <the permanents in scope> this turn" (D738), and
   * "… **by** them" (`preventsDamageFrom`), combat damage only with `preventsCombatOnly`. Asked by
   * `dealDamage` of the damaged permanent and of the source; see `damagePrevented` in effects.ts.
   */
  readonly preventsDamageTo?: true;
  readonly preventsDamageFrom?: true;
  /**
   * `preventsDamageTo` for damage from a source of one kind only (D1218): "Prevent all damage that
   * would be dealt to ~ by creatures" (every type in `types`), "by artifact sources", "by creatures
   * with first strike" (`keyword`), "by enchanted creatures" (`enchanted`: an Aura on it). Asked of
   * the source as it deals the damage.
   */
  /*
   * And (D1678) `attacking`, an attacking source ("by attacking creatures", Deep Wood), and
   * `opponents`, a source an opponent of the effect's controller controls ("by sources your
   * opponents control", Judgment of Alexander). Asked of damage to a player as well as a permanent.
   */
  readonly preventsDamageBy?: { readonly types: readonly string[]; readonly keyword?: string; readonly enchanted?: true; readonly attacking?: true; readonly opponents?: true };
  readonly preventsCombatOnly?: true;
  /**
   * What follows each prevention (D2224, Comeuppance): the effect's source deals that much damage
   * to the creature that was the source of it, or to the controller of a noncreature source.
   */
  readonly preventedThenReflect?: true;
  /**
   * Damage the scoped permanents deal, multiplied (D2222): Jeska, Thrice Reborn's "Until your next
   * turn, if that creature would deal combat damage to one of your opponents, it deals triple that
   * damage to that player instead", Overblaze's "Each time target permanent would deal damage to a
   * permanent or player this turn, it deals double that damage …". `combatOnly` is combat damage
   * alone; `opponentsOnly` is damage to a player who is an opponent of the effect's controller.
   * Asked by `dealDamage` beside the permanents' own multipliers (CR 616.1, each applied once).
   */
  readonly multipliesDamage?: { readonly factor: number; readonly combatOnly?: true; readonly opponentsOnly?: true };
  /** "Prevent all **noncombat** damage that would be dealt to …" (D752): the other half of the line. */
  readonly preventsNoncombatOnly?: true;
  /**
   * "… dealt to you" / "… to players" (D738): the controller alone, or every player. Read by
   * `dealDamage` with the scope ignored, which is about permanents.
   */
  readonly preventsDamageToPlayers?: 'controller' | 'all';
  /**
   * "~ **assigns no combat damage** this turn" (D578) — the one-directional half of the flag above.
   *
   * `preventsCombatDamage` answers for damage dealt **by and to** a creature, which is a Fog. This
   * is only the first half and is not prevention at all: the creature assigns none (CR 510.1), so
   * nothing is dealt, nothing is there to prevent, and a blocker in front of it still hits back.
   * 26 legal cards print the phrase — Ophidian, the Laccoliths, Master of Cruelties — and reading
   * it as a Fog would make each of them unkillable in the combat it is declining to fight.
   */
  readonly assignsNoCombatDamage?: boolean;
  /**
   * "If that creature would die this turn, **exile it instead**" (CR 614.1, D539).
   *
   * The first field here that is not a characteristic and is not read by `effectApplies`. Every
   * other member of this interface answers "what is this permanent like"; this one answers "what
   * happens instead when it dies", which is a replacement effect — so the reader is
   * `replaceZoneChange` in `automation.ts`, and the layer passes never see it at all.
   *
   * It lives on a `ContinuousEffect` rather than on the dying permanent's own `CardScript.replaces`
   * because **the spell that creates it is not a permanent**. Bleed Dry resolves and goes to the
   * graveyard; the thing that must still be there when the creature dies two combat steps later is
   * a floating effect with a duration, which is exactly what this list is for. A flag on the
   * instance would have worked too and would have needed its own line in `endTurnCleanup`, where
   * this expires for free.
   *
   * **Only the `cards` scope is honoured.** The printed sentences this reads name their subject
   * through a referent — "that creature", "it" — so the effect covers the objects the clause
   * borrowed and nothing else. "If **a** creature would die this turn, exile it instead" (Flaying
   * Tendrils, 2 printings) wants every creature *including ones that arrive later*, and the
   * engine's until-end-of-turn scopes are snapshotted on purpose (CR 611.2c, #280): `pumpAll`
   * refuses to leave a board-wide effect unresolved for exactly that reason. A live board-wide
   * scope is its own question, so that row stays unread rather than half-read.
   */
  readonly exiledInsteadOfDying?: boolean;
  /**
   * A shield with a quantity: "prevent the next N damage that would be dealt to <this> this turn"
   * (CR 615.1), where N is what is **left** of it.
   *
   * The shape `preventsCombatDamage` deliberately refused, and the three differences are the whole
   * of it. It is **spent**: each damage event takes what it needs and the remainder stays, so the
   * effect is rewritten rather than only read, and it is removed when it reaches zero rather than
   * when the turn ends. It covers **every** source of damage, not only combat, because that is
   * what the cards say — a Samite Healer answers a Lightning Bolt. And its target can be a
   * **player**, which is why the scope union now has a seat in it.
   *
   * Applied in `dealDamage`, which is the single place damage is ever marked or lost, and applied
   * *before* anything is marked: prevention is not something that can be undone afterwards, and
   * damage that is wholly prevented must also not gain life for a lifelink source or mark a
   * creature deathtouched, because none of it was dealt.
   */
  readonly preventsDamageAmount?: number;
  /**
   * "The next time a source of your choice would deal damage to you this turn, prevent that damage"
   * (D1326, CR 615.7): the whole of the next damage event from this one source, as `id#seq`
   * (`damageSourceRef`), to what the scope covers. Spent by that one event, all of it; with
   * `redirectTo` it is dealt there instead (Beacon of Destiny).
   */
  readonly nextDamageFrom?: string;
  /**
   * With `nextDamageFrom` (D1796): the shield takes that source's next damage to anything, "would
   * deal damage this turn" with no recipient named (Pilgrim of Justice, Penance). The scope is then
   * only where the effect lives.
   */
  readonly nextDamageAnywhere?: true;
  /**
   * With `nextDamageFrom` (D1796), what follows a damage event the shield prevented: its
   * controller gains that much life ("You gain life equal to the damage prevented this way",
   * Reverse Damage, Intervention Pact), or the effect's source deals that much damage to the
   * damage source's controller (Deflecting Palm).
   */
  readonly nextDamageThen?: 'gain-life' | 'reflect';
  /**
   * With `preventsDamageAmount` (D2197), what follows each point the shield prevents: its controller
   * gains that much life ("You gain life equal to the damage prevented this way", Candles' Glow), or
   * the creature it protects gets that many +1/+1 counters ("For each 1 damage prevented this way,
   * put a +1/+1 counter on that creature", Test of Faith). Part of the prevention, not a trigger.
   */
  readonly preventedThen?: 'gain-life' | 'plus-one-counters';
  /**
   * "Prevent all damage a source of your choice would deal this turn" (D1797, Pay No Heed, Burrenton
   * Forge-Tender, Prahv): every damage event from this one source (`id#seq`) this turn, not spent.
   * To what the scope covers, or to anything with `nextDamageAnywhere`.
   */
  readonly allDamageFrom?: string;
  /**
   * "You gain protection from everything until your next turn" (D718): The One Ring, Teferi's
   * Protection. On a `seat` scope: that player can't be targeted by any spell or ability and damage
   * that would be dealt to them is prevented (CR 702.16b, e). Read by `isLegalTarget` and
   * `dealDamage` through `playerProtected`.
   */
  readonly playerProtection?: true;
  /**
   * "Your life total can't change" (D733, Teferi's Protection), for the seat in `scope`: life is
   * neither gained nor lost and none can be paid. See `lifeLocked`.
   */
  readonly lifeLocked?: true;
  /**
   * Where the damage this shield absorbs is **dealt instead** (CR 615.9) — redirection.
   *
   * The last member of the replacement-effect family the engine had neither built nor approximated,
   * and it turned out to be the shield plus one field rather than a subsystem: "the next 2 damage
   * that would be dealt to you is dealt to target creature instead" is "prevent 2" and "deal what
   * was prevented over there". So `preventsDamageAmount` is still what is spent and still what the
   * table shows; this says what happens to the points it took.
   *
   * A `Target` fixed when the effect is created, which is what the two cards in the pool say: both
   * choose the creature or player as they are cast. A redirect whose destination is *computed* when
   * the damage happens — "deals that much damage to that source's controller" — is a different
   * shape and no card here asks for it.
   *
   * The redirected damage is a new damage event from the **same source**, so protection, infect and
   * lifelink all apply to it again; `dealDamage` recurses to get that for free, with a depth guard
   * for a redirect pointed at something that redirects.
   */
  readonly redirectTo?: Target;
  /**
   * Power and toughness **set** to these, rather than added to: layer 7b (CR 613.4c).
   *
   * The difference from `power`/`toughness` is the whole of why this engine needed layers at all.
   * A +3/+3 and a -1/-1 can be summed in any order and come to the same answer; "becomes 1/1"
   * cannot be summed with anything — it replaces the base, and every modification applies *after*
   * it however early it was cast. A Giant Growth cast before a Turn to Frog leaves a 4/4, not a
   * 1/1, and that is not a quirk: setting is layer 7b and modifying is 7c, and the layers run in
   * order regardless of timestamps.
   *
   * Two settings on one creature resolve by timestamp, last one wins, which `characteristicsOf`
   * gets for free by reading `state.effects` in the order they were created.
   */
  readonly setPower?: number;
  readonly setToughness?: number;
  /**
   * "… has base power and base toughness each equal to its mana value" (D1544): Opalescence,
   * Starfield of Nyx. Layer 7b like `setPower`, with each object's own mana value, read off the
   * definition it has (a token's is 0, and an X counts as 0 on the battlefield, CR 202.3b).
   */
  readonly ptFromManaValue?: true;
  /**
   * "Switch its power and toughness" (D1211): layer 7d (CR 613.4d), after every other change to
   * power and toughness, counters included. Two switches cancel, so the count's parity decides.
   */
  readonly switchPowerToughness?: true;
  /**
   * "Loses all abilities": layer 6 (CR 613.1f), and the one layer where timestamps are the rule
   * rather than a tie-break.
   *
   * An ability granted *before* this effect is gone; one granted *after* it survives. That is why
   * abilities are accumulated in effect order and this clears what has been collected so far
   * rather than setting a flag read at the end — the order of the list is the timestamp order, so
   * the rule falls out of the loop instead of needing a second pass.
   *
   * Printed keywords go too, which is what makes a Turn to Frog answer a flier.
   */
  readonly losesAllAbilities?: boolean;
  /**
   * Card types this effect adds: layer 4 (CR 613.1c). "Becomes a creature", and nothing yet takes
   * a type away.
   *
   * Applied in a pass of its own before anything else, because what a permanent *is* decides which
   * later effects apply to it: an animated land is a creature, so an anthem that pumps "creatures
   * you control" pumps it (CR 613.1c runs before 613.1g).
   */
  readonly addTypes?: readonly string[];
  /**
   * Supertypes this effect adds (D1516), same layer: "Enchanted land is snow" (Glittering Frost),
   * "Enchanted permanent is legendary" (In Bolas's Clutches). A snow land's mana then pays {S}, and
   * a legendary permanent is under the legend rule (CR 704.5j).
   */
  readonly addSupertypes?: readonly string[];
  /**
   * Card types this effect **takes away**, same layer (D657): "As long as your devotion to red is
   * less than five, Purphoros isn't a creature" (CR 700.5, the Theros gods). Applied in effect order
   * with `addTypes`, so a later "becomes a creature" puts the type back.
   */
  readonly removeTypes?: readonly string[];
  /** Subtypes this effect adds, for the same layer. */
  readonly addSubtypes?: readonly string[];
  /**
   * "Enchanted land is an Island", "Nonbasic lands are Mountains" (D1246, CR 305.7): the land types
   * this effect leaves the permanent with, replacing every land type it had. Same layer. The rule
   * also takes away the land's rules-text abilities, so an effect that sets this sets
   * `losesAllAbilities` beside it; the new type's own mana ability still works (`manaSources`,
   * through `landTypesSet`).
   */
  readonly setLandTypes?: readonly string[];
  /**
   * "Becomes a blue **Frog**" (D577): the creature types this effect leaves the permanent with,
   * replacing the ones it had. Same layer. A subtype that is not a creature type — an Equipment
   * that is also a creature keeps being an Equipment — is left alone.
   */
  readonly setCreatureTypes?: readonly string[];
  /**
   * "…becomes a 2/2 creature **with all creature types**" (D577), which is Mutavault's.
   *
   * A flag and not three hundred entries in `addSubtypes`: an effect is game state, the state is
   * sent over the wire, and a list of every creature type on one animated land is most of a
   * kilobyte per activation. And not the changeling keyword either — that is an ability, so a
   * creature that loses all abilities loses it, where a type-changing effect does not care.
   */
  readonly allCreatureTypes?: boolean;
  /**
   * A characteristic-defining ability: layer 7a (CR 613.4a), and the one layer whose answer is a
   * fact about the board rather than a number somebody wrote down.
   *
   * "Lhurgoyf's power is equal to the number of creature cards in all graveyards and its toughness
   * is equal to that plus 1" — so it shrinks when a graveyard is exiled and grows when anything
   * dies, with no event anywhere and nothing to recompute. That is why it is a `count` to perform
   * rather than a closure to call: `GameState` is stored in Redis and sent over a socket, so an
   * effect carrying a function would be an effect that cannot be saved. The engine owns the
   * counting; the card says which count it is.
   *
   * It defines the *base*, so layer 7b still beats it (a Turn to Frog on a Lhurgoyf is a 1/1) and
   * 7c and 7d still land on top (a Giant Growth makes it three bigger than whatever it is).
   */
  /**
   * A condition the whole effect depends on, asked **every time** the effect is read.
   *
   * Every other continuous effect here is on or off for a duration: it is created, it applies, and
   * it expires. Metalcraft is a different shape — "as long as you control three or more artifacts"
   * — and the difference is that there is no moment at which it turns on. The board changes and the
   * creature is a 4/4; something dies and it is a 2/2 again, with nothing to announce and no
   * trigger to see. So this is asked in `effectApplies` rather than stored, which is the same thing
   * `definesSize` does one field below and for the same reason.
   *
   * **Data rather than a predicate**, which is not a style choice: `state.effects` is part of the
   * game state and the state is serialised to Redis, so a function here would not survive the trip.
   * One kind per card shape, and the second one arrived with monstrosity: a Fleecemane Lion has
   * hexproof and indestructible *while it is monstrous*, and "monstrous" is a +1/+1 counter on the
   * creature itself rather than a count of the board (D182).
   */
  readonly while?:
    | {
        /**
         * "As long as two or more Equipment are attached to it" (D577) — Balan's double strike.
         * Counted off what is attached to the effect's own **source**, by printed type line, for
         * the reason `controller-artifacts` gives: this is asked inside `characteristicsOf`.
         */
        readonly kind: 'source-equipment';
        readonly atLeast: number;
      }
    | {
        readonly kind: 'controller-artifacts';
        /** "three or more", which is what every metalcraft card printed says. */
        readonly atLeast: number;
      }
    | {
        /**
         * "As long as this creature is monstrous" — read off the effect's own **source**, which is
         * what makes it different from every other condition here: the question is about one
         * permanent rather than about a player's board, so a Fleecemane Lion that has been
         * answered and recast is not monstrous again until it is paid for again.
         */
        readonly kind: 'source-has-counter';
        readonly counter: string;
        readonly atLeast: number;
        /** And at least one of this counter too (D1097): impending's time counter and its marker. */
        readonly alsoCounter?: string;
        /**
         * And **fewer than** this many (D636): a level band's upper edge, "LEVEL 2-6" being at
         * least 2 and below 7. Absent: no upper edge.
         */
        readonly below?: number;
      }
    | {
        /** "Max speed — …" (D1470, CR 702.178a): the effect's controller has speed 4. */
        readonly kind: 'controller-max-speed';
      }
    | {
        /** A Class at this level or higher (D638, CR 716): the source's own `classLevel`, 1 if unset. */
        readonly kind: 'source-class-level';
        readonly atLeast: number;
      }
    | {
        /** A Room's door unlocked (D1298, CR 709.5): the source's own `doors`, by face index. */
        readonly kind: 'source-door-unlocked';
        readonly door: number;
      }
    | {
        /**
         * "As long as there are seven or more cards in your graveyard" — threshold (D502).
         *
         * The third kind, and the first that counts a **zone** rather than a battlefield or a
         * permanent's counters. That makes it the cheapest of the three to answer honestly: the
         * metalcraft count above has to read the *printed* type line, because it runs inside
         * `characteristicsOf` and asking for a live type line would re-enter the whole computation.
         * A graveyard count reads a list of ids and nothing else, so it has no such gap and the
         * number it gives is simply correct.
         *
         * "Your" is the effect's own `controller`, as everywhere else here — a threshold creature
         * stolen by its opponent counts *their* graveyard, which is what the card says.
         */
        readonly kind: 'controller-graveyard';
        /** "seven or more", which is what every threshold card printed says. */
        readonly atLeast: number;
        /**
         * Descend (D612): "four or more **permanent** cards in your graveyard" — cards whose printed
         * type line has a permanent type. Absent counts every card, which is threshold.
         */
        readonly permanents?: true;
        /** "N or more **creature** cards in your graveyard" (D1188). */
        readonly creatures?: true;
        /**
         * Cards of any of these card types or subtypes (D1728), lower case: "a land card" (Murasa
         * Behemoth), "a Desert card" (Ramunap Hydra), "two or more instant and/or sorcery cards"
         * (Ghitu Lavarunner), read off the printed type line.
         */
        readonly types?: readonly string[];
        /** Whose graveyard (D1188): "an opponent has eight or more cards in their graveyard". */
        readonly whose?: 'an-opponent';
      }
    /*
      D1188: four facts about the controller and one about the source, each read off state the
      engine keeps: "you've drawn two or more cards this turn", "you're the monarch", "you have more
      cards in hand than each opponent", "~ entered this turn".
    */
    | { readonly kind: 'controller-drew'; readonly atLeast: number }
    /*
      D1424: "as long as black is the most common color among all permanents or is tied for most
      common", the Djinn cycle. Counted off the permanents' printed colours, as the artifact count
      reads printed types (see `conditionMet`): asking live colours here would ask this very effect.
    */
    | { readonly kind: 'most-common-colour'; readonly colour: Color }
    // D1425: "as long as two or more creatures died this turn", off `creaturesDiedThisTurn`.
    | { readonly kind: 'creatures-died'; readonly atLeast: number }
    // D1406: "as long as you gained life this turn", off `lifeGainedThisTurn`.
    | { readonly kind: 'controller-gained-life'; readonly atLeast?: number }
    | { readonly kind: 'controller-committed-crime' }
    // D1424: "two or more nonland permanents entered the battlefield under your control this turn".
    | { readonly kind: 'controller-entered'; readonly what: 'land' | 'nonland' | 'creature' | 'artifact' | 'planeswalker' | 'enchantment'; readonly atLeast: number }
    | { readonly kind: 'controller-monarch' }
    | { readonly kind: 'controller-most-cards-in-hand' }
    /** "You have the most life or are tied for most life" (D2056, Preacher of the Schism): no living player has more. */
    | { readonly kind: 'controller-most-life' }
    /** "You control a creature named Darkstar" (D2057, Rufus Shinra, Jiang Yanggu): by the live name. */
    | { readonly kind: 'controller-controls-named'; readonly name: string }
    | { readonly kind: 'source-entered-this-turn' }
    /*
      The general "as long as" family (D604/D605), each answered without a live characteristic: a
      zone's printed cards, the source instance's own facts, the combat record, a life total, a hand,
      whose turn it is, or a printed type line on the battlefield (metalcraft's compromise).
    */
    /** Delirium: "N or more card types among cards in your graveyard" (CR 207.2c types only). */
    | { readonly kind: 'graveyard-card-types'; readonly atLeast: number }
    /** "As long as ~ is untapped / tapped". */
    | { readonly kind: 'source-tapped'; readonly tapped: boolean }
    /** "As long as it's modified" (D1738, CR 700.9): the source itself. */
    | { readonly kind: 'source-modified' }
    /** "If this creature is / isn't prepared" (D978): `CardInstance.prepared`. */
    | { readonly kind: 'source-prepared'; readonly prepared: boolean }
    /** "If ~ is suspected", "if it's not suspected" (D1157): `CardInstance.suspected`. */
    | { readonly kind: 'source-suspected'; readonly suspected: boolean }
    /** "As long as you've completed a dungeon" (D1163): `GameState.dungeonsCompleted`. */
    | { readonly kind: 'controller-completed-dungeon'; readonly name?: string; readonly not?: true }
    /**
     * "As long as it's attacking", and "… attacking alone" (D1584): the only creature attacking, as
     * CR 506.5 defines it — another removed from combat leaves it attacking alone.
     */
    | { readonly kind: 'source-attacking'; readonly alone?: true; readonly attackedThisTurn?: true }
    /** "As long as ~ is enchanted": Auras attached to the source. */
    | { readonly kind: 'source-auras'; readonly atLeast: number }
    /** Hellbent and its cousins: "you have no cards in hand", "N or more cards in hand". */
    | { readonly kind: 'controller-hand'; readonly atLeast?: number; readonly atMost?: number }
    /** "Your library has no cards in it" (D854, Jace, Wielder of Mysteries): the controller's library size. */
    | { readonly kind: 'controller-library'; readonly atMost: number }
    /** "It's the first combat phase of the turn" (D885, Karlach, Genji Glove): `combatsThisTurn` is one. */
    | { readonly kind: 'first-combat-phase' }
    /** "You control a Plains", "… a Gate": a printed subtype among your permanents. */
    | { readonly kind: 'controller-subtype'; readonly subtype: string; readonly atLeast: number }
    /** "You have N or more life". */
    | { readonly kind: 'controller-life'; readonly atLeast: number }
    /** "You've cast a creature spell this turn" (D1638): Goblin Cohort, Mogg Conscripts. */
    | { readonly kind: 'controller-cast-creature' }
    /**
     * Spells the controller cast this turn (D1729): "you've cast an instant or sorcery spell this
     * turn" (Leapfrog), "two or more noncreature spells" (Lyse Hext), "you haven't cast a spell" (with
     * `not`, Stoic Sphinx). `key` is the per-kind tally's (`instant-or-sorcery`, `noncreature`,
     * `creature`), absent for every spell.
     */
    | { readonly kind: 'controller-cast'; readonly atLeast: number; readonly key?: string }
    /** Either of several conditions (D1729): "you control an artifact or enchantment". */
    | { readonly kind: 'any'; readonly of: readonly NonNullable<ContinuousEffect['while']>[] }
    /** All of several (D1729): "you have 30 or more life and an opponent has 10 or less life". */
    | { readonly kind: 'all'; readonly of: readonly NonNullable<ContinuousEffect['while']>[] }
    /** "As long as you have 5 or less life" (D1628): fateful hour and its kin. */
    | { readonly kind: 'controller-life-at-most'; readonly atMost: number }
    /** "As long as your life total is less than or equal to half your starting life total" (D1598). */
    | { readonly kind: 'controller-life-half-starting' }
    /** "As long as you have at least 7 life more than your starting life total" (D1894): Righteous Valkyrie. */
    | { readonly kind: 'controller-life-over-starting'; readonly atLeast: number }
    /** "As long as an opponent has 10 or less life" (D807): Bloodghast, Blood Baron of Vizkopa. */
    | { readonly kind: 'opponent-life-at-most'; readonly atMost: number }
    /** "An opponent has no cards in hand" (D1730, Guul Draz Specter): any one opponent. */
    | { readonly kind: 'opponent-hand-empty' }
    /**
     * "As long as the top card of your library is a creature card" (D2043: Mul Daya Channelers,
     * Vampire Nocturnus's "is black"): the controller's top card is one of the types, one of the
     * subtypes, or the colour. Any of the listed kinds ("an artifact or creature card").
     */
    | { readonly kind: 'controller-top-card'; readonly types?: readonly string[]; readonly subtypes?: readonly string[]; readonly colour?: string }
    /** Lieutenant (D1753): "as long as you control your commander", on the battlefield under your control. */
    | { readonly kind: 'controller-controls-commander' }
    /** "An opponent is poisoned" (D1730, Viridian Betrayers): any opponent with a poison counter. */
    | { readonly kind: 'opponent-poisoned'; /** Corrupted (D1756): "three or more poison counters". */ readonly atLeast?: number }
    /** "You've lost life this turn" (D1730, Essence Channeler): `lifeLostThisTurn`. */
    | { readonly kind: 'controller-lost-life' }
    /**
     * "As long as your devotion to red is less than five" (D657): mana symbols of these colours in
     * the **printed** mana costs of the controller's permanents (CR 700.5), which is what makes it
     * answerable inside `characteristicsOf` — see `devotionTo`.
     */
    | { readonly kind: 'controller-devotion'; readonly colours: readonly string[]; readonly atLeast?: number; readonly below?: number }
    /** "As long as you have the city's blessing" (D762): the controller's `Seat.citysBlessing`. */
    | { readonly kind: 'controller-citys-blessing' }
    /**
     * Any other condition, negated (D815): "~ can't attack or block unless you control seven or
     * more lands" is the restriction while the board does **not** have them.
     */
    | { readonly kind: 'not'; readonly of: NonNullable<ContinuousEffect['while']> }
    /** "It's your turn" / "it's not your turn". */
    | { readonly kind: 'turn'; readonly yours: boolean }
    /**
     * A board condition in general (D737): "you control another artifact", "you control a blue
     * creature", "an opponent controls an Island", "an opponent controls a black permanent", "you
     * control another Warrior". Whose board, "another" (not the source), and what each counted
     * permanent must be: every listed card type, the subtype, one of the colours, nontoken. Read
     * off **printed** type lines and colours, for the reason the artifact count gives.
     */
    | {
        readonly kind: 'board-has';
        /** `any` (D1791): any player's board, the controller's included. */
        readonly whose: 'you' | 'an-opponent' | 'any';
        readonly other?: true;
        readonly types?: readonly string[];
        readonly subtype?: string;
        readonly colours?: readonly string[];
        readonly nontoken?: true;
        /** "You control a token" (D1188). */
        readonly token?: true;
        /** "Another multicolored permanent" (D1188): two or more printed colours. */
        readonly multicolored?: true;
        /** "You control no untapped lands" (D1609, Scoria Cat): untapped ones only. */
        readonly untapped?: true;
        /** "A snow land", "a basic land" (D1730): the printed supertype. */
        readonly supertype?: string;
        /** "A nonbasic land" (D1730): without the basic supertype. */
        readonly nonbasic?: true;
        /** "A modified creature" (D1738, CR 700.9): see `isModified`. */
        readonly modified?: true;
        readonly atLeast: number;
        /** "Exactly one creature" (D1188). */
        readonly atMost?: number;
      };
  /**
   * A size that is a **count times a rate**: layer 7c, `~ gets +1/+1 for each Equipment you
   * control` (D523).
   *
   * The sibling of `definesSize` and deliberately not a case of it. `definesSize` is layer 7a and
   * *sets* a base — a Lhurgoyf **is** the creature cards in all graveyards — while this *adds* to
   * whatever the base turns out to be, which is layer 7c (CR 613.4c). Folding the two together
   * would make Adelbert Steiner a 1/1 whose printed 3/3 had been thrown away.
   *
   * **Data rather than a function**, for `while`'s reason one field above: `state.effects` is part
   * of the game state and the state is serialised to Redis, so a closure here would not survive
   * the trip. That is the whole reason the temporary half of this family (D522) is reader work and
   * this half is engine work — a pump computes its number once, as the effect is created
   * (CR 611.2c), and has nothing to serialise.
   *
   * ## What it may count, and the constraint that decides the list
   *
   * `staticCount` answers these **without** asking any permanent for its live characteristics, and
   * that is not a style choice: this is read from inside `characteristicsOf`, so a live read would
   * re-enter the whole computation for every other conditional effect on the board, and two
   * effects that read each other's types would not terminate. The same constraint shapes
   * metalcraft's count one field above, and the cost is the same one, stated rather than hidden: a
   * permanent whose type or subtype comes from a continuous effect is not counted. A changeling
   * (D506) is not seen by a tribal count here. The one row that reads past printed lines is
   * `creatures` (D1489): types after layer 4, so a crewed Vehicle is counted as a creature.
   * `countOfThing` in `scripts.ts` has no such limit, because it runs while an effect resolves —
   * so the *same printed phrase* is counted live in a one-shot clause and printed in a static one.
   * That difference is real and is tested, not argued.
   */
  readonly sizePerCount?: {
    readonly of: StaticCountable;
    /** Added to power per thing counted. `+1/+1 for each` is 1 and 1; `+2/+0` is 2 and 0. */
    readonly power: number;
    readonly toughness: number;
  };
  /**
   * "Creatures you don't control get -1/-1 for each slime counter on them" (D1464, Toxrill): a rate
   * times the counters of that kind on **each** creature it covers, so every creature its own size.
   */
  readonly sizePerOwnCounter?: { readonly counter: string; readonly power: number; readonly toughness: number };
  /**
   * "Each creature gets +1/+1 for each other creature on the battlefield that shares at least one
   * creature type with it" (D1818, Coat of Arms): a rate times a count of its own for **each**
   * creature it covers.
   *
   * Read from printed type lines, for `sizePerCount`'s reason: this runs inside `characteristicsOf`.
   * A printed changeling has every creature type. A face-down permanent has none.
   */
  readonly sizePerSharedType?: { readonly power: number; readonly toughness: number };
  readonly definesSize?: {
    /**
     * One count, because one card needs one count. "Cards in your hand", "lands you control" and
     * the rest are each a line in `cdaCount` and a card away — and a clause with no card behind it
     * is a clause nothing has ever run (D57), so they are named here rather than written.
     */
    readonly count:
      | 'creature-cards-in-graveyards'
      | 'instant-and-sorcery-cards-in-your-graveyard'
      /**
       * D902's counts: the commonest the corpus prints for a `*` body. Permanents are counted by
       * their **printed** type line, because this runs inside `characteristicsOf` and asking the
       * live characteristics of the permanents counted (the card itself among them) would ask this
       * again: an animated land is not counted as a creature, which is the limitation.
       */
      | 'creatures-you-control' | 'creatures-on-the-battlefield' | 'lands-you-control'
      | 'artifacts-you-control' | 'cards-in-your-hand' | 'creature-cards-in-your-graveyard'
      | 'cards-in-your-graveyard' | 'card-types-in-all-graveyards' | 'card-types-in-your-graveyard'
      /**
       * "Swamps you control", "Rats you control": a land or creature subtype on the printed line.
       * `whose: 'all'` is "Clerics on the battlefield" (D976).
       */
      | { readonly subtype: string; readonly whose?: 'all' }
      /** Domain (D976): the basic land types among the printed lands you control. */
      | 'basic-land-types-you-control'
      /** "Differently named lands you control" (D977): Awakened Amalgam. */
      | 'differently-named-lands-you-control'
      /** "The greatest mana value among artifacts / permanents you control" (D977), printed. */
      | {
        readonly greatestManaValue: true; readonly anyType?: readonly string[];
        /** "Among cards in your graveyard" (D983) rather than among your permanents. */
        readonly inGraveyard?: true;
      }
      /** "The number of fade counters on it" (D983): counters of this kind on the permanent itself. */
      | { readonly countersOnSelf: string }
      /** "… plus the number of …" (D977): Dauntless Dourbark. */
      | { readonly sum: readonly DefinedCount[] }
      /** "Twice the number of …" (D977): Majestic Myriarch. */
      | { readonly times: number; readonly of: DefinedCount }
      /** "Soldiers and Warriors you control" (D977): any of several subtypes, on your side. */
      | { readonly subtypes: readonly string[] }
      /** "Equal to your life total" (D975): Serra Avatar. */
      | 'your-life-total'
      /** "Equal to your devotion to red" (D975): the coloured symbols in your permanents' printed costs. */
      | { readonly devotion: readonly Color[] }
      /**
       * A count of printed cards in a zone (D975): "black permanents you control", "enchantment cards
       * in all graveyards", "cards in your opponents' graveyards", "artifacts your opponents
       * control". `anyType` is any of those printed card types; `colour` a printed colour.
       */
      | {
        readonly zone: 'battlefield' | 'graveyard' | 'hand';
        readonly whose: 'you' | 'opponents' | 'all';
        readonly anyType?: readonly string[];
        readonly colour?: Color;
        /** "Snow permanents you control", "snow lands you control" (D976). */
        readonly snow?: true;
        /** "Non-Wall creatures you control" (D977): excluding a printed subtype. */
        readonly notSubtype?: string;
        /**
         * D983's filters, each printed data or instance data, as the rest are:
         * - `allTypes`: every one of these types ("artifact creatures you control");
         * - `notTypes`: none of them ("noncreature, nonland cards in your graveyard");
         * - `nonbasic`: not a basic ("nonbasic land cards in your opponents' graveyards");
         * - `ofSubtype`: a printed subtype ("Elf cards in your graveyard", "other Rats on the battlefield");
         * - `other`: not the permanent whose size this is ("other creature cards", "other Rats");
         * - `untapped`, `faceDown`: the instance's own state;
         * - `namedAsSelf`: "creatures named ~ on the battlefield" (Plague Rats);
         * - `counters`: the counters of this kind on what is counted, summed, instead of a count of
         *   it ("the number of +1/+1 counters on creatures you control").
         */
        readonly allTypes?: readonly string[];
        readonly notTypes?: readonly string[];
        readonly nonbasic?: true;
        readonly ofSubtype?: string;
        readonly other?: true;
        readonly untapped?: true;
        readonly faceDown?: true;
        readonly namedAsSelf?: true;
        readonly counters?: string;
        /** "Legendary creatures you control": the printed supertype. */
        readonly legendary?: true;
        /** "Colorless creatures you control": no printed colour. */
        readonly colorless?: true;
      };
    /**
     * Which of the two the count defines. `both` is a Lhurgoyf, whose power and toughness are both
     * the count; `power` is the Drake printed with a star for power and a 4 for toughness, where
     * only the power is counted. Defaulting to `both` leaves the card that shipped first unchanged.
     */
    /** `toughness` (D976) is the mirror of `power`: "~'s toughness is equal to …", the printed power kept. */
    readonly applies?: 'both' | 'power' | 'toughness';
    /**
     * Counted as the chosen player would count it (D1986): "the number of cards in **the chosen
     * player's** hand", "creatures **the chosen player** controls" — the seat the source chose as it
     * entered (`chosen.player`) stands where "you" would. No seat chosen counts nothing.
     */
    readonly ofChosen?: true;
    readonly powerPlus?: number;
    readonly toughnessPlus?: number;
  };
  /**
   * The colours this permanent becomes: layer 5 (CR 613.1d).
   *
   * Setting rather than adding, because that is what the cards say — "becomes red" *replaces* the
   * printed colours (CR 105.3), while "is also red" would add to them and nothing in the pool does.
   * Last one wins, like layer 7b.
   */
  readonly setColors?: readonly Color[];
  /**
   * Colours added to the ones it has (D2066): "is a white Angel in addition to its other colors and
   * types" (Angelic Armaments, Blade of the Oni). Layer 5 like `setColors`, and in the same effect
   * order, so a later "becomes red" replaces what this added and an earlier one is added to.
   */
  readonly addColors?: readonly Color[];
  /**
   * A colour every object has in addition to its others, wherever it is (D1768, Painter's Servant):
   * "All cards that aren't on the battlefield, spells, and permanents are the chosen color in
   * addition to their other colors." Read by `characteristicsOf` for every instance, whatever the
   * effect's scope, while its source keeps its abilities.
   */
  readonly paintsColour?: Color;
  /**
   * "Cards in graveyards lose all abilities" (D1771, Yixlid Jailer). Read by `graveyardSilenced`
   * for every card in a graveyard, whatever the effect's scope, while its source keeps its abilities.
   */
  readonly graveyardsLoseAbilities?: true;
  readonly duration: EffectDuration;
  readonly createdTurn: number;
  /**
   * Set by a temporary control-change effect (Act of Treason and friends): the seat the permanent
   * goes back to when the effect ends. Control is a move between battlefields rather than a
   * modification, so it cannot be expressed as a power or keyword change — the turn logic reads
   * this when the effect expires and moves the permanent home.
   */
  readonly controlRevertTo?: SeatIndex;
  /**
   * "Gain control of target creature for as long as you control ~" (D1040): the terms that keep a
   * `permanent` control change with `controlRevertTo` in force. The source must be on the
   * battlefield; `controlled` adds that its controller is still the effect's controller ("you
   * control ~"), `tapped` that it is still tapped ("~ remains tapped"). `auraControl` drops the
   * effect, and sends the permanent home, the first time a settle finds them false.
   */
  readonly controlWhile?: { readonly controlled?: boolean; readonly tapped?: boolean };
  /**
   * The same terms on any other `permanent` effect (D1182): "Target creature gets +1/+1 for as long
   * as ~ remains tapped" (Tawnos's Weaponry), "It doesn't untap during its controller's untap step
   * for as long as ~ remains tapped" (Mana Leech). Dropped, with nothing to send home, the first
   * time a settle finds them false; it does not come back if they hold again.
   */
  readonly lastsWhile?: { readonly controlled?: boolean; readonly tapped?: boolean };
}

export interface Characteristics {
  readonly name: string;
  readonly typeLine: TypeLine;
  readonly colors: readonly Color[];
  readonly power: number;
  readonly toughness: number;
  readonly keywords: ReadonlySet<Keyword>;
  readonly isCreature: boolean;
  readonly isLand: boolean;
  readonly cantAttack: boolean;
  readonly cantBlock: boolean;
  /** "Doesn't untap during its controller's untap step". See `ContinuousEffect.doesntUntap`. */
  readonly doesntUntap: boolean;
  /** "Attacks each combat if able" (CR 508.1d). Checked against the whole declaration. */
  readonly mustAttack: boolean;
  /** The blocking requirements (CR 509.1c, D913). See `ContinuousEffect.mustBlock`. */
  readonly mustBlock: boolean;
  readonly mustBlockAttackers: readonly string[];
  /** The attackers it can't block (D1323). See `ContinuousEffect.cantBlockAttacker`. */
  readonly cantBlockAttackers?: readonly string[];
  readonly mustBeBlocked: boolean;
  readonly lure: boolean;
  /**
   * "Can't be blocked by more than one creature" (D937, CR 509.1b): a restriction on the whole
   * declaration, menace's opposite, checked with it.
   */
  readonly blockedByOne: boolean;
  /**
   * "Can't be blocked except by three or more creatures" (D1491, CR 509.1b): menace's rule with three
   * for two. Asked through `blockersNeeded` wherever menace's count is.
   */
  readonly blockedByThree: boolean;
  /** "Creatures with power less than ~'s power can't block it" (D943), compared in `canBlock`. */
  readonly weakerCantBlock: boolean;
  /**
   * "Creatures with power less than ~'s power can't block creatures you control" (D850, Champion of
   * Lambholt): the same comparison against this creature's power, for every attacker its controller has.
   */
  readonly weakerCantBlockYours: boolean;
  /**
   * "You may have ~ assign its combat damage as though it weren't blocked" (D770, CR 510.1c): when
   * it is blocked, its controller chooses, with the damage order, to send all of it to the player
   * or planeswalker it attacked. See `damageOrdersOwed`.
   */
  readonly assignsAsUnblocked: boolean;
  /** See `ContinuousEffect.assignsByToughness` (D1318): read by combat through `combatDamageOf`. */
  readonly assignsByToughness?: true;
  /**
   * "Its activated abilities can't be activated" (D943, Arrest's rider): none of them, mana
   * abilities included, is offered or accepted, and the permanent pays for nothing.
   */
  readonly cantActivate: boolean;
  /** Faith's Fetters' narrower ban (D944): every activated ability but a mana ability. */
  readonly cantActivateNonMana: boolean;
  /**
   * "~ can't attack unless defending player controls an Island" (D937, CR 508.1c): the basic land
   * type a defending player must control for this creature to attack them, or null.
   */
  readonly attacksOnlyIfDefenderHas: string | null;
  /** D2137: the power of an untapped creature that, if a defending player controls one, stops this attacking them; or null. */
  readonly cantAttackIfDefenderHasPower: number | null;
  /**
   * How many attackers beyond the first this creature may block (D942, CR 509.1a): 1 for "can
   * block an additional creature each combat", Infinity for "any number of creatures". Its damage
   * is split across them (CR 510.1d); see `dealCombatDamage`.
   */
  readonly extraBlocks: number;
  /** See `ContinuousEffect.boastsTwice` (D1563). */
  readonly boastsTwice: boolean;
  /** See `ContinuousEffect.cantBeRegenerated` (D1593). Absent when false. */
  readonly cantBeRegenerated?: true;
  /** See `ContinuousEffect.activateAsHaste` (D1564): read where a {T} or {Q} cost meets summoning sickness. */
  readonly activateAsHaste: boolean;
  /** "Can't be blocked by Walls", read from the attacker when a block is offered. */
  readonly cantBeBlockedByWalls: boolean;
  /** See `ContinuousEffect.blocksAsShadow` (D1642): read from the blocker against shadow's rule. */
  readonly blocksAsShadow: boolean;
  /** See `ContinuousEffect.attacksDespiteDefender` (D1646). */
  readonly attacksDespiteDefender: boolean;
  /** "Can't be blocked" outright, read from the attacker when a block is offered. */
  readonly cantBeBlocked: boolean;
  /**
   * Printed bans on who may block this creature: a blocker answering **any** of these may not.
   *
   * "~ can't be blocked by creatures with power 2 or less", "~ can't be blocked by artifact
   * creatures and/or white creatures". See `printedBlockerLimit` for the family and for why the ban
   * and the allow list below are two fields rather than one (D498).
   */
  readonly cantBeBlockedBy: readonly BlockerClause[];
  /**
   * A printed allow list: a blocker must answer **at least one** of these, or it may not block.
   *
   * "~ can't be blocked except by creatures with flying or reach". `null` when the card prints no
   * such sentence, which is not the same as an empty list — an empty list would mean nothing at all
   * may block it, and that is `cantBeBlocked`'s job.
   */
  readonly blockableOnlyBy: readonly BlockerClause[] | null;
  /**
   * Printed bans on what this creature may block: it may not block an attacker answering **any**
   * of these.
   *
   * "~ can't block creatures with power 3 or greater". The mirror of `cantBeBlockedBy` above and
   * deliberately not the same field — one is about who may block *it*, this is about what *it* may
   * block, and `canBlock` reads the first off the attacker and this off the blocker. See
   * `printedBlocksLimit` (D500).
   */
  readonly cantBlockThese: readonly BlockerClause[];
  /**
   * A printed allow list on what this creature may block: the attacker must answer **at least one**
   * of these.
   *
   * "~ can block only creatures with flying", which is most of this family. `null` when the card
   * prints no such sentence; an empty list would mean it may block nothing at all, and that is
   * `cantBlock`'s job.
   */
  readonly blocksOnly: readonly BlockerClause[] | null;
  /** Landwalk subtypes, checked against the *defending* player's lands (CR 702.14). */
  readonly landwalk: readonly string[];
  /** See `ContinuousEffect.evadesWhileDefender` (D1486). */
  readonly evadesWhileDefender: readonly DefenderEvasion[];
  /** Protection from these colours (CR 702.16). Empty for almost everything. */
  readonly protectionFrom: readonly Color[];
  /** And from these qualities that are not colours (D596). See `protectionQuality`. */
  readonly protectionQualities: readonly string[];
  /**
   * "Hexproof from …" (D1791, CR 702.11d): an opponent's spell or ability whose source has one of
   * these colours or qualities can't target it. Absent for almost everything, and gone with the
   * card's abilities.
   */
  readonly hexproofFrom?: { readonly colours: readonly Color[]; readonly qualities: readonly string[] };
  /**
   * The sources whose own protection spares them (D1189, `protectionSparesSource`), and the
   * protection from every other source and the printed card, which is what such a source is
   * still asked against as an attachment.
   */
  readonly protectionSpares?: readonly string[];
  readonly protectionUnspared?: readonly Color[];
  /**
   * Total toxic value (CR 702.164b): the poison counters a player gets, on top of the damage, for
   * being dealt combat damage by this creature. 0 for almost everything. See `printedToxic`.
   */
  readonly toxic: number;
  /**
   * The seats that have goaded this creature: the controllers of every `mustAttackAnotherPlayer`
   * effect applying to it.
   *
   * A list rather than a flag because the rule is about *who* — "a player other than you" is a
   * different demand from each goader, and the answer to "may this attack seat 2" depends on which
   * of them did it. `attackAimIssue` is the only thing that should read it.
   */
  readonly goadedBy: readonly SeatIndex[];
  /**
   * The seats this creature can't attack, nor their planeswalkers (D1537): the controllers of every
   * `cantAttackController` effect on it. Read by `attackAimIssue`, beside `goadedBy`.
   */
  readonly cantAttackSeats: readonly SeatIndex[];
}

/** Shared empties, so the common case allocates nothing at all. */
const NO_SEATS: readonly SeatIndex[] = Object.freeze([]);
/** One "can't be blocked as long as defending player controls …" (D1486). See `ContinuousEffect.evadesWhileDefender`. */
export interface DefenderEvasion {
  readonly types: readonly string[];
  readonly atLeast: number;
  readonly untapped?: true;
}

/** Shared empty list, so a creature with no landwalk allocates nothing. */
const NO_SUBTYPES: readonly string[] = Object.freeze([]);
const NO_COLORS: readonly Color[] = Object.freeze([]);

const numeric = (value: string | undefined): number => {
  if (value === undefined) return 0;
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : 0;
};

/**
 * `typeLine` is passed separately from `creature` rather than derived from it, because `creature`
 * is computed once per `characteristicsOf` call and this runs once per effect: re-deriving it here
 * would put a type-line scan on the hottest loop in the engine for the sake of one scope that
 * almost nothing uses.
 */
/**
 * Whether a conditional effect's condition holds right now.
 *
 * Counted off the **printed** type line, which is load-bearing rather than lazy: this is called
 * from inside `characteristicsOf`, so asking for a permanent's current characteristics here would
 * recurse until the stack ran out. Nothing in the pool gives something the artifact type, so the
 * printed line and the current one are the same answer for every board that exists — and a card
 * that changed that would need this count to be computed in a pass of its own, like layer 4 is.
 */
/**
 * A static's condition asked on its own (D607), for a trigger's intervening "if": the same answer
 * `conditionMet` gives a continuous effect with this source and controller.
 */
export function conditionHolds(
  state: GameState, cond: NonNullable<ContinuousEffect['while']>, controller: SeatIndex, source: string,
): boolean {
  return conditionMet(state, {
    id: '', source, controller, scope: { kind: 'cards', ids: [] }, while: cond,
  } as unknown as ContinuousEffect);
}

function conditionMet(state: GameState, effect: ContinuousEffect): boolean {
  const cond = effect.while;
  if (cond === undefined) return true;
  if (cond.kind === 'not') return !conditionMet(state, { ...effect, while: cond.of });
  // D1729: either of several, all of several.
  if (cond.kind === 'any') return cond.of.some((of) => conditionMet(state, { ...effect, while: of }));
  if (cond.kind === 'all') return cond.of.every((of) => conditionMet(state, { ...effect, while: of }));
  if (cond.kind === 'controller-cast') {
    return (cond.key === undefined
      ? state.spellsCastThisTurnBy[String(effect.controller)] ?? 0
      : state.spellsCastThisTurnByKind?.[`${effect.controller}:${cond.key}`] ?? 0) >= cond.atLeast;
  }
  /*
    A condition about the effect's own source, which is the whole of monstrosity's second half.

    Read live like the artifact count below and for the same reason: there is no moment at which it
    turns on that anything could announce. The counter is put on by an ability, and from then on the
    static applies because the counter is there — nothing stores the fact of being monstrous.
  */
  /*
    One correction to that, about the artifact count below: it reads the **printed** type line, not
    the live one, and that is deliberate rather than an oversight — this function is called from
    inside `characteristicsOf`, so asking for a permanent's live type line here would re-enter the
    whole computation for every other conditional effect on the board, and two conditional effects
    that read each other's types would not terminate.
    
    The cost is a real rules gap, stated rather than hidden: a permanent that a continuous effect has
    *made* an artifact does not turn metalcraft on, where the rules say it should (CR 702.105a).
    Nothing in this pool can make one, so nothing observes it. `artifactsControlled` in `scripts.ts`
    — Galvanic Blast's count — runs while a spell resolves rather than inside this computation, so
    it reads live and is not subject to this.
  */
  if (cond.kind === 'controller-citys-blessing') return state.seats[effect.controller]?.citysBlessing === true;
  if (cond.kind === 'controller-devotion') {
    const devotion = devotionTo(state, effect.controller, new Set(cond.colours));
    return devotion >= (cond.atLeast ?? 0) && (cond.below === undefined || devotion < cond.below);
  }
  if (cond.kind === 'controller-max-speed') return (state.seats[effect.controller]?.speed ?? 0) >= 4;
  if (cond.kind === 'source-class-level') {
    const source = state.instances[effect.source];
    return source !== undefined && source.zone === 'battlefield' && (source.classLevel ?? 1) >= cond.atLeast;
  }
  if (cond.kind === 'source-door-unlocked') {
    const source = state.instances[effect.source];
    return source !== undefined && source.zone === 'battlefield' && source.doors?.[cond.door] === true;
  }
  if (cond.kind === 'source-has-counter') {
    const source = state.instances[effect.source];
    const held = source === undefined ? 0 : (source.counters[cond.counter] ?? 0);
    if (cond.alsoCounter !== undefined && (source?.counters[cond.alsoCounter] ?? 0) <= 0) return false;
    return source !== undefined && held >= cond.atLeast && (cond.below === undefined || held < cond.below);
  }
  /*
    Threshold, and the one condition here that is a plain length (D502). No face-down rule to apply
    and no type line to read, so none of the caveat above about printed types reaches it: a card in
    a graveyard is a card in a graveyard.
  */
  if (cond.kind === 'controller-graveyard') {
    const holds = (seat: SeatIndex): boolean => {
      const cards = state.zones[zoneKey(seat, 'graveyard')] ?? [];
      if (cond.creatures === true) {
        return cards.filter((id) => hasType(parseTypeLine(state.cardDefs[state.instances[id]?.defKey ?? '']?.typeLine), 'creature')).length >= cond.atLeast;
      }
      if (cond.types !== undefined) {
        const kinds = cond.types;
        return cards.filter((id) => {
          const line = parseTypeLine(state.cardDefs[state.instances[id]?.defKey ?? '']?.typeLine);
          return kinds.some((kind) => hasType(line, kind) || hasSubtype(line, kind));
        }).length >= cond.atLeast;
      }
      if (cond.permanents !== true) return cards.length >= cond.atLeast;
      return cards.filter((id) => isPermanentCard(state.cardDefs[state.instances[id]?.defKey ?? '']?.typeLine)).length >= cond.atLeast;
    };
    return cond.whose === 'an-opponent'
      ? state.seats.some((seat) => seat.index !== effect.controller && !seat.eliminated && holds(seat.index))
      : holds(effect.controller);
  }
  if (cond.kind === 'controller-drew') return (state.cardsDrawnThisTurn[String(effect.controller)] ?? 0) >= cond.atLeast;
  if (cond.kind === 'creatures-died') return (state.creaturesDiedThisTurn ?? 0) >= cond.atLeast;
  if (cond.kind === 'most-common-colour') {
    const counts: Record<string, number> = {};
    for (const seat of state.seats) {
      for (const id of state.zones[zoneKey(seat.index, 'battlefield')] ?? []) {
        const inst = state.instances[id];
        if (inst === undefined || inst.faceDown) continue;
        for (const colour of printedColors(state.cardDefs[inst.defKey])) counts[colour] = (counts[colour] ?? 0) + 1;
      }
    }
    const most = Math.max(0, ...Object.values(counts));
    return most > 0 && (counts[cond.colour] ?? 0) === most;
  }
  if (cond.kind === 'controller-entered') return (state.enteredThisTurn?.[`${effect.controller}:${cond.what}`] ?? 0) >= cond.atLeast;
  if (cond.kind === 'controller-gained-life') return (state.lifeGainedThisTurn?.[String(effect.controller)] ?? 0) >= (cond.atLeast ?? 1);
  if (cond.kind === 'controller-committed-crime') return (state.crimesThisTurn?.[String(effect.controller)] ?? 0) > 0;
  if (cond.kind === 'controller-monarch') return state.monarch === effect.controller;
  if (cond.kind === 'controller-controls-named') {
    const wanted = cond.name.toLowerCase();
    return (state.zones[zoneKey(effect.controller, 'battlefield')] ?? []).some((id) => {
      const inst = state.instances[id];
      if (inst === undefined || isFaceDownPermanent(inst)) return false;
      const live = characteristicsOf(state, inst);
      return live.isCreature && live.name.toLowerCase() === wanted;
    });
  }
  if (cond.kind === 'controller-most-life') {
    const mine = state.seats[effect.controller]?.life ?? 0;
    return state.seats.every((seat) => seat.eliminated || seat.life <= mine);
  }
  if (cond.kind === 'controller-most-cards-in-hand') {
    const mine = (state.zones[zoneKey(effect.controller, 'hand')] ?? []).length;
    return state.seats.every((seat) => seat.index === effect.controller || seat.eliminated
      || (state.zones[zoneKey(seat.index, 'hand')] ?? []).length < mine);
  }
  if (cond.kind === 'source-entered-this-turn') {
    const inst = state.instances[effect.source];
    return inst !== undefined && inst.zone === 'battlefield' && inst.enteredTurn === state.turn;
  }
  // The general family (D605): see the union.
  if (cond.kind === 'graveyard-card-types') {
    const seen = new Set<string>();
    for (const id of state.zones[zoneKey(effect.controller, 'graveyard')] ?? []) {
      const inst = state.instances[id];
      if (inst === undefined) continue;
      for (const type of parseTypeLine(state.cardDefs[inst.defKey]?.typeLine).types) seen.add(type.toLowerCase());
    }
    return seen.size >= cond.atLeast;
  }
  if (cond.kind === 'source-modified') {
    const inst = state.instances[effect.source];
    return inst !== undefined && inst.zone === 'battlefield' && isModified(state, inst);
  }
  if (cond.kind === 'source-tapped') {
    const source = state.instances[effect.source];
    return source !== undefined && source.zone === 'battlefield' && source.tapped === cond.tapped;
  }
  if (cond.kind === 'controller-completed-dungeon') {
    const done = state.dungeonsCompleted?.[String(effect.controller)] ?? [];
    const has = cond.name === undefined ? done.length > 0 : done.includes(cond.name);
    return cond.not === true ? !has : has;
  }
  if (cond.kind === 'source-suspected') {
    const source = state.instances[effect.source];
    return source !== undefined && source.zone === 'battlefield' && (source.suspected === true) === cond.suspected;
  }
  if (cond.kind === 'source-prepared') {
    const source = state.instances[effect.source];
    return source !== undefined && source.zone === 'battlefield' && (source.prepared === true) === cond.prepared;
  }
  if (cond.kind === 'source-attacking') {
    /*
      "As long as it attacked this turn" (D2275, Agent Frank Horrigan): this object's own declaration
      this turn, as boast reads it (`GameState.attackersThisTurn`, CR 508.4 and CR 400.7).
    */
    if (cond.attackedThisTurn === true) {
      const seq = state.instances[effect.source]?.objectSeq ?? 0;
      return (state.attackersThisTurn ?? []).includes(`${effect.source}#${seq}`);
    }
    if (cond.alone === true) return state.combat.attacks.length === 1 && state.combat.attacks[0]!.attacker === effect.source;
    return state.combat.attacks.some(({ attacker }) => attacker === effect.source);
  }
  if (cond.kind === 'source-auras') {
    let attached = 0;
    for (const inst of Object.values(state.instances)) {
      if (inst.attachedTo !== effect.source || inst.zone !== 'battlefield') continue;
      if (hasSubtype(parseTypeLine(state.cardDefs[inst.defKey]?.typeLine), 'Aura')) attached += 1;
    }
    return attached >= cond.atLeast;
  }
  if (cond.kind === 'first-combat-phase') return (state.combatsThisTurn ?? 0) <= 1;
  if (cond.kind === 'controller-library') {
    return (state.zones[zoneKey(effect.controller, 'library')] ?? []).length <= cond.atMost;
  }
  if (cond.kind === 'controller-hand') {
    const held = (state.zones[zoneKey(effect.controller, 'hand')] ?? []).length;
    return held >= (cond.atLeast ?? 0) && held <= (cond.atMost ?? Infinity);
  }
  if (cond.kind === 'controller-subtype') {
    let n = 0;
    for (const id of state.zones[zoneKey(effect.controller, 'battlefield')] ?? []) {
      const inst = state.instances[id];
      if (inst === undefined || isFaceDownPermanent(inst)) continue;
      if (hasSubtype(parseTypeLine(state.cardDefs[inst.defKey]?.typeLine), cond.subtype)) n += 1;
    }
    return n >= cond.atLeast;
  }
  if (cond.kind === 'controller-life') {
    return (state.seats[effect.controller]?.life ?? 0) >= cond.atLeast;
  }
  if (cond.kind === 'controller-cast-creature') {
    return (state.spellsCastThisTurnByKind?.[`${effect.controller}:creature`] ?? 0) > 0;
  }
  if (cond.kind === 'controller-life-at-most') {
    return (state.seats[effect.controller]?.life ?? 0) <= cond.atMost;
  }
  if (cond.kind === 'controller-life-half-starting') {
    return 2 * (state.seats[effect.controller]?.life ?? 0) <= getFormat(state.format).startingLife;
  }
  if (cond.kind === 'controller-life-over-starting') {
    return (state.seats[effect.controller]?.life ?? 0) - getFormat(state.format).startingLife >= cond.atLeast;
  }
  if (cond.kind === 'opponent-life-at-most') {
    return state.seats.some((seat) => seat.index !== effect.controller && !seat.eliminated && seat.life <= cond.atMost);
  }
  if (cond.kind === 'turn') {
    return (state.activeSeat === effect.controller) === cond.yours;
  }
  if (cond.kind === 'controller-controls-commander') {
    return Object.values(state.instances).some((inst) => inst.isCommander === true
      && inst.owner === effect.controller && inst.zone === 'battlefield' && inst.zoneSeat === effect.controller);
  }
  if (cond.kind === 'controller-top-card') {
    const top = (state.zones[zoneKey(effect.controller, 'library')] ?? [])[0];
    const def = top === undefined ? undefined : state.cardDefs[state.instances[top]?.defKey ?? ''];
    if (def === undefined) return false;
    const line = parseTypeLine(def.typeLine);
    return (cond.types ?? []).some((type) => hasType(line, type))
      || (cond.subtypes ?? []).some((sub) => hasSubtype(line, sub))
      || (cond.colour !== undefined && (def.colors ?? []).includes(cond.colour));
  }
  if (cond.kind === 'opponent-hand-empty') {
    return state.seats.some((seat) => seat.index !== effect.controller && !seat.eliminated
      && (state.zones[zoneKey(seat.index, 'hand')] ?? []).length === 0);
  }
  if (cond.kind === 'opponent-poisoned') {
    return state.seats.some((seat) => seat.index !== effect.controller && !seat.eliminated && seat.poison >= (cond.atLeast ?? 1));
  }
  if (cond.kind === 'controller-lost-life') return (state.lifeLostThisTurn[String(effect.controller)] ?? 0) > 0;
  if (cond.kind === 'board-has') {
    const counts = (seat: SeatIndex): number => {
      let n = 0;
      for (const id of state.zones[zoneKey(seat, 'battlefield')] ?? []) {
        if (cond.other === true && id === effect.source) continue;
        const inst = state.instances[id];
        if (inst === undefined || isFaceDownPermanent(inst)) continue;
        if (cond.nontoken === true && inst.isToken) continue;
        if (cond.token === true && inst.isToken !== true) continue;
        if (cond.untapped === true && inst.tapped) continue;
        const def = state.cardDefs[inst.defKey];
        if (cond.multicolored === true && (def?.colors ?? []).length < 2) continue;
        const line = parseTypeLine(def?.typeLine);
        if (!(cond.types ?? []).every((type) => hasType(line, type))) continue;
        if (cond.subtype !== undefined && !hasSubtype(line, cond.subtype)) continue;
        // D1730: snow, basic, nonbasic.
        const supertypes = line.supertypes.map((t) => t.toLowerCase());
        if (cond.supertype !== undefined && !supertypes.includes(cond.supertype)) continue;
        if (cond.nonbasic === true && supertypes.includes('basic')) continue;
        if (cond.modified === true && !isModified(state, inst)) continue;
        if (cond.colours !== undefined && !cond.colours.some((c) => (def?.colors ?? []).includes(c))) continue;
        n += 1;
      }
      return n;
    };
    const fits = (n: number): boolean => n >= cond.atLeast && (cond.atMost === undefined || n <= cond.atMost);
    if (cond.whose === 'any') return state.seats.some((seat) => !seat.eliminated && fits(counts(seat.index)));
    return cond.whose === 'you'
      ? fits(counts(effect.controller))
      : state.seats.some((seat) => seat.index !== effect.controller && !seat.eliminated && fits(counts(seat.index)));
  }
  // Equipment attached to the source, whoever controls it: the sentence says "attached to it".
  if (cond.kind === 'source-equipment') {
    let attached = 0;
    for (const inst of Object.values(state.instances)) {
      if (inst.attachedTo !== effect.source || inst.zone !== 'battlefield') continue;
      if (hasSubtype(parseTypeLine(state.cardDefs[inst.defKey]?.typeLine), 'Equipment')) attached += 1;
    }
    return attached >= cond.atLeast;
  }
  let count = 0;
  for (const id of state.zones[zoneKey(effect.controller, 'battlefield')] ?? []) {
    const inst = state.instances[id];
    if (inst === undefined) continue;
    // A face-down permanent is a 2/2 creature with no text, and no artifact (CR 707.2).
    if (isFaceDownPermanent(inst)) continue;
    if (hasType(parseTypeLine(state.cardDefs[inst.defKey]?.typeLine), 'artifact')) count += 1;
  }
  return count >= cond.atLeast;
}

/**
 * A permanent's colours as far as layer 5 (D643): printed, then any effect that sets them, last
 * one winning — what `characteristicsOf` computes, without the rest of it. A colour-scoped effect
 * never sets a colour, so asking only the colour-setting effects cannot come back here.
 */
/** The colours with `added` put in, each once, in the printed WUBRG order (D2066). */
function addedColours(colours: readonly Color[], added: readonly Color[]): readonly Color[] {
  const all = new Set<Color>([...colours, ...added]);
  return (['W', 'U', 'B', 'R', 'G'] as const).filter((c) => all.has(c));
}

function layerFiveColours(
  state: GameState, instance: CardInstance, creature: boolean, typeLine: TypeLine,
): readonly Color[] {
  const def = isFaceDownObject(instance) ? FACE_DOWN : state.cardDefs[instance.castAs ?? instance.defKey];
  let colours: readonly Color[] = printedColors(def);
  for (const effect of state.effects ?? []) {
    if ((effect.setColors === undefined && effect.addColors === undefined) || effect.scope.kind === 'controller-color') continue;
    if (silenced(state, effect.source)) continue;
    if (!effectApplies(state, effect, instance, creature, typeLine)) continue;
    colours = effect.setColors ?? addedColours(colours, effect.addColors ?? []);
  }
  // And Painter's Servant's colour (D1768), so "white creatures you control" counts a painted one.
  return paintedColours(state, colours);
}

/** The words `onlyKind` reads (D735). */
export type CreatureKindWord = 'artifact' | 'legendary' | 'land' | 'enchantment' | 'colorless' | 'multicolored'
  | 'monocolored' | 'untapped' | 'tapped' | 'nontoken' | 'token' | 'nonartifact' | 'nonlegendary' | 'snow'
  // A creature at all (D1365): an Aura that enchants any permanent and helps only while it is one.
  | 'creature'
  // "Enchanted creatures you control", "equipped creatures you control" (D1411): an Aura or an
  // Equipment attached to it, read off the attachment's printed type line.
  | 'enchanted' | 'equipped'
  // "Modified creatures you control" (D1738, CR 700.9): see `isModified`.
  | 'modified'
  // "Historic creatures you control" (D2281, CR 700.6): legendary, an artifact, or a Saga.
  | 'historic';

/**
 * Whether a permanent is **modified** (D1738, CR 700.9): it has a counter on it, is equipped, or is
 * enchanted by an Aura its controller controls. The attachments by their printed subtype, as
 * `hasAttached` reads them.
 */
export function isModified(state: GameState, instance: CardInstance): boolean {
  if (Object.values(instance.counters).some((n) => (n ?? 0) > 0)) return true;
  for (const other of Object.values(state.instances)) {
    if (other.attachedTo !== instance.id || other.zone !== 'battlefield') continue;
    const line = parseTypeLine(state.cardDefs[other.defKey]?.typeLine);
    if (hasSubtype(line, 'equipment')) return true;
    if (hasSubtype(line, 'aura') && other.zoneSeat === instance.zoneSeat) return true;
  }
  return false;
}

/**
 * Whether an Aura or an Equipment is attached to this permanent (D1411), by the attachment's printed
 * subtype: asking its live characteristics here would ask this very question again.
 */
export function hasAttached(state: GameState, id: string, subtype: 'aura' | 'equipment'): boolean {
  for (const other of Object.values(state.instances)) {
    if (other.attachedTo !== id || other.zone !== 'battlefield') continue;
    if (hasSubtype(parseTypeLine(state.cardDefs[other.defKey]?.typeLine), subtype)) return true;
  }
  return false;
}

/** Whether a creature is every word of `onlyKind` (D735). */
function isEveryKind(
  state: GameState, instance: CardInstance, creature: boolean, typeLine: TypeLine, words: readonly CreatureKindWord[],
): boolean {
  return words.every((word) => {
    switch (word) {
      case 'artifact': case 'land': case 'enchantment':
        return hasType(typeLine, word);
      case 'nonartifact': return !hasType(typeLine, 'artifact');
      case 'legendary': return typeLine.supertypes.some((t) => t.toLowerCase() === 'legendary');
      case 'nonlegendary': return !typeLine.supertypes.some((t) => t.toLowerCase() === 'legendary');
      case 'snow': return typeLine.supertypes.some((t) => t.toLowerCase() === 'snow');
      case 'untapped': return !instance.tapped;
      case 'tapped': return instance.tapped;
      case 'token': return instance.isToken;
      case 'nontoken': return !instance.isToken;
      case 'colorless': return layerFiveColours(state, instance, creature, typeLine).length === 0;
      case 'multicolored': return layerFiveColours(state, instance, creature, typeLine).length > 1;
      case 'monocolored': return layerFiveColours(state, instance, creature, typeLine).length === 1;
      case 'creature': return creature;
      case 'enchanted': return hasAttached(state, instance.id, 'aura');
      case 'equipped': return hasAttached(state, instance.id, 'equipment');
      case 'modified': return isModified(state, instance);
      case 'historic':
        return hasType(typeLine, 'artifact') || typeLine.supertypes.some((t) => t.toLowerCase() === 'legendary')
          || hasSubtype(typeLine, 'saga');
      default: return false;
    }
  });
}

/**
 * Whether a permanent is every one of these kinds and answers to one of these clauses (D1700): the
 * attacker filter of "whenever one or more <kind> you control attack". Live characteristics. A
 * relational clause (shares a colour, power against another) has no other creature to ask, so it
 * is never met.
 */
export function permanentFits(
  state: GameState, id: string, kinds: readonly CreatureKindWord[] | undefined, clauses: readonly BlockerClause[] | undefined,
): boolean {
  const instance = state.instances[id];
  if (instance === undefined || instance.zone !== 'battlefield') return false;
  const ch = characteristicsOf(state, instance);
  const creature = hasType(ch.typeLine, 'creature');
  if (kinds !== undefined && !isEveryKind(state, instance, creature, ch.typeLine, kinds)) return false;
  if (clauses === undefined) return true;
  return clauses.some((clause) => clause.kind !== 'shares-a-colour' && clause.kind !== 'power-vs' && clauseMatches(clause, ch, ch));
}

/** The creatures whose keywords are being read for a keyword-filtered static (D1126). */
const keywordFilterGuard = new Set<string>();

function effectApplies(
  state: GameState, effect: ContinuousEffect, instance: CardInstance,
  creature: boolean, typeLine: TypeLine,
): boolean {
  // The condition first, because it is about the whole effect rather than about who it reaches: an
  // effect whose condition is not met applies to nothing at all.
  if (!conditionMet(state, effect)) return false;
  // A static from a phased-out permanent is off while it is out, and back when it phases in (D733).
  if (effect.duration === 'permanent' && state.instances[effect.source]?.zone === 'phased') return false;
  // And the per-creature filters a group static can carry (D941): attacking, or with a counter.
  if (effect.onlyNontoken === true && instance.isToken === true) return false;
  if (effect.onlyTokens === true && instance.isToken !== true) return false;
  if (effect.onlyWithCounter !== undefined && (effect.onlyWithCounter === '*'
    // '*' is any kind (D870), the markers the engine keeps for itself excepted.
    ? !Object.entries(instance.counters).some(([kind, n]) => (n ?? 0) > 0 && !COUNTER_MARKERS.has(kind))
    : (instance.counters[effect.onlyWithCounter] ?? 0) <= 0)) return false;
  // A keyword (D1126), from the creature's characteristics computed without the keyword-filtered
  // statics: they change size alone, so the keywords come out the same (see `onlyWithKeyword`).
  if (effect.onlyWithKeyword !== undefined) {
    if (keywordFilterGuard.has(instance.id)) return false;
    keywordFilterGuard.add(instance.id);
    try {
      if (!characteristicsOf(state, instance).keywords.has(effect.onlyWithKeyword)) return false;
    } finally {
      keywordFilterGuard.delete(instance.id);
    }
  }
  // And without one (D1608), by the same guard: a combat ban changes no keyword.
  if (effect.onlyWithoutKeyword !== undefined) {
    if (keywordFilterGuard.has(instance.id)) return false;
    keywordFilterGuard.add(instance.id);
    try {
      if (characteristicsOf(state, instance).keywords.has(effect.onlyWithoutKeyword)) return false;
    } finally {
      keywordFilterGuard.delete(instance.id);
    }
  }
  // By power (D1763), by the same guard: a combat ban changes no power.
  if (effect.onlyPowerAtLeast !== undefined || effect.onlyPowerAboveHand === true) {
    if (keywordFilterGuard.has(instance.id)) return false;
    keywordFilterGuard.add(instance.id);
    try {
      const power = characteristicsOf(state, instance).power;
      if (effect.onlyPowerAtLeast !== undefined && power < effect.onlyPowerAtLeast) return false;
      if (effect.onlyPowerAboveHand === true && power <= (state.zones[zoneKey(effect.controller, 'hand')] ?? []).length) return false;
    } finally {
      keywordFilterGuard.delete(instance.id);
    }
  }
  if (effect.notSubtypes !== undefined && effect.notSubtypes.some((t) => hasSubtype(typeLine, t))) return false;
  // What the host is (D814): attacking, of a kind, a subtype, a colour; all of them, or with
  // `otherwise` (D1699) not all of them.
  const hostFits = (): boolean => {
    if (effect.onlyAttacking === true && !state.combat.attacks.some(({ attacker }) => attacker === instance.id)) return false;
    if (effect.onlyKind !== undefined && !isEveryKind(state, instance, creature, typeLine, effect.onlyKind)) return false;
    if (effect.onlySubtypes !== undefined && !effect.onlySubtypes.some((t) => hasSubtype(typeLine, t))) return false;
    if (effect.onlyColours !== undefined) {
      const colours = layerFiveColours(state, instance, creature, typeLine);
      if (!effect.onlyColours.some((c) => colours.includes(c))) return false;
    }
    return true;
  };
  if (hostFits() === (effect.otherwise === true)) return false;
  switch (effect.scope.kind) {
    case 'cards':
      return effect.scope.ids.includes(instance.id);
    case 'controller-creatures':
      return creature && instance.zoneSeat === effect.controller;
    case 'controller-tokens':
      return creature && instance.zoneSeat === effect.controller && instance.isToken;
    case 'commander-creatures':
      return creature && instance.isCommander && instance.owner === effect.controller;
    case 'controller-lands':
      return instance.zone === 'battlefield' && hasType(typeLine, 'land') && instance.zoneSeat === effect.controller;
    case 'all-lands':
      return instance.zone === 'battlefield' && hasType(typeLine, 'land');
    case 'artifacts-you-control':
      return instance.zone === 'battlefield' && hasType(typeLine, 'artifact') && instance.zoneSeat === effect.controller;
    case 'all-artifacts':
      return instance.zone === 'battlefield' && hasType(typeLine, 'artifact');
    case 'all-enchantments':
      return instance.zone === 'battlefield' && hasType(typeLine, 'enchantment');
    case 'other-enchantments':
      return instance.zone === 'battlefield' && hasType(typeLine, 'enchantment') && instance.id !== effect.source;
    case 'permanents-you-control':
      return instance.zone === 'battlefield' && instance.zoneSeat === effect.controller;
    case 'other-permanents-you-control':
      return instance.zone === 'battlefield' && instance.zoneSeat === effect.controller && instance.id !== effect.source;
    case 'enchantments-you-control':
      return instance.zone === 'battlefield' && hasType(typeLine, 'enchantment') && instance.zoneSeat === effect.controller;
    case 'other-enchantments-you-control':
      return instance.zone === 'battlefield' && hasType(typeLine, 'enchantment') && instance.zoneSeat === effect.controller
        && instance.id !== effect.source;
    case 'other-artifacts-you-control':
      return instance.zone === 'battlefield' && hasType(typeLine, 'artifact') && instance.zoneSeat === effect.controller
        && instance.id !== effect.source;
    case 'opponent-creatures':
      return creature && instance.zoneSeat !== effect.controller;
    case 'enchanted-player-creatures': {
      const seat = state.instances[effect.source]?.enchantedSeat;
      return creature && seat !== undefined && instance.zoneSeat === seat;
    }
    case 'opponent-artifacts':
      return instance.zone === 'battlefield' && hasType(typeLine, 'artifact') && instance.zoneSeat !== effect.controller;
    case 'opponent-lands':
      return instance.zone === 'battlefield' && hasType(typeLine, 'land') && instance.zoneSeat !== effect.controller;
    case 'nonbasic-lands':
      return instance.zone === 'battlefield' && hasType(typeLine, 'land')
        && !typeLine.supertypes.some((s) => s.toLowerCase() === 'basic');
    case 'lands-of-subtype':
      return instance.zone === 'battlefield' && hasType(typeLine, 'land') && hasSubtype(typeLine, effect.scope.subtype);
    case 'all-planeswalkers':
      return instance.zone === 'battlefield' && hasType(typeLine, 'planeswalker');
    // D1820 (Shalai): its controller's planeswalkers.
    case 'planeswalkers-you-control':
      return instance.zone === 'battlefield' && hasType(typeLine, 'planeswalker') && instance.zoneSeat === effect.controller;
    case 'named':
      return instance.zone === 'battlefield' && instance.faceDown !== true
        && state.cardDefs[instance.defKey]?.name === effect.scope.name;
    case 'other-controller-creatures':
      return creature && instance.zoneSeat === effect.controller && instance.id !== effect.source;
    case 'controller-subtype':
      return creature && (effect.scope.everyone === true || instance.zoneSeat === effect.controller)
        && !(effect.scope.other === true && instance.id === effect.source)
        && hasSubtype(typeLine, effect.scope.subtype);
    case 'controller-color':
      return creature && (effect.scope.everyone === true || instance.zoneSeat === effect.controller)
        && !(effect.scope.other === true && instance.id === effect.source)
        && layerFiveColours(state, instance, creature, typeLine).includes(effect.scope.color) !== (effect.scope.not === true);
    case 'all-creatures':
      return creature && !(effect.scope.other === true && instance.id === effect.source);
    /*
      A pair reaches its two members and nobody else, and the source has to still be there.

      Read live, which is the point of the scope: unpaired, `pairedWith` is absent and this is
      false for everything, so the static is off without anybody having removed it.
    */
    case 'pair': {
      const source = state.instances[effect.source];
      if (source === undefined || source.zone !== 'battlefield') return false;
      if (source.pairedWith === undefined) return false;
      return instance.id === effect.source || instance.id === source.pairedWith;
    }
    // A seat scope is about the player, not their permanents: nothing on the battlefield is in it.
    case 'seat':
      return false;
    /*
      And a side scope reaches permanents, but only for *damage*: it carries a prevention quantity
      and nothing else, so there is no characteristic here for it to modify. Said out loud rather
      than left to the default, for the reason `seat` is.
    */
    case 'seat-side':
      return false;
    default:
      return false;
  }
}

/**
 * What a characteristic-defining ability counts, right now.
 *
 * Counted on every read, which is what makes it a CDA rather than an effect: there is no moment at
 * which the number is decided, so there is nothing to store and nothing to invalidate.
 */
/**
 * What a static counted size may count, as data.
 *
 * Named rather than written as a vocabulary, which is `definesSize`'s discipline and D57's rule: a
 * count with no card behind it is a count nothing has ever run. Every row here is a phrase the
 * corpus prints on a static size, measured over the legal pool — zone counts first (13 cards), then
 * the battlefield counts that a printed type line can answer (27).
 */
export type StaticCountable =
  | { readonly kind: 'cards-in-hand' }
  | { readonly kind: 'cards-in-graveyard' }
  | { readonly kind: 'creature-cards-in-graveyard' }
  | { readonly kind: 'creature-cards-in-all-graveyards' }
  | { readonly kind: 'instants-and-sorceries-in-graveyard' }
  | { readonly kind: 'artifacts-you-control' }
  | { readonly kind: 'counters-on-self'; readonly counter: string }
  | {
      readonly kind: 'permanents-of-subtype'; readonly subtype: string; readonly token?: true;
      /** Counted on the opponents' battlefields instead (D1653): "for each Swamp your opponents control". */
      readonly whose?: 'opponents';
    }
  /**
   * "For each token you control" (D1177). `token` on the two kinds beside it narrows them the same
   * way: "Officer token", "artifact token". Whether a permanent is a token is a fact about the
   * object, not a characteristic, so it is as safe to read here as a printed type line.
   */
  | { readonly kind: 'tokens-you-control' }
  /**
   * The controller's creatures with the source's own name (D1666): Timberpack Wolf's "for each other
   * creature you control named ~". Read off the printed name and type line, as `permanents-of-type`
   * is, so the count never asks a characteristic it is part of.
   */
  | { readonly kind: 'named-self'; readonly other?: true }
  /**
   * "For each Aura attached to it" (D3016): permanents on any battlefield whose `attachedTo` is the
   * source and whose **printed** type line has one of `subtypes`, for the reason the rows around it
   * read printed lines.
   */
  | { readonly kind: 'attached-to-self'; readonly subtypes: readonly string[] }
  /** Domain (D1168): the basic land types among the controller's lands, read off their printed type lines. */
  | { readonly kind: 'basic-land-types' }
  /** "For each experience counter you have" (D1263): the controller's own counters of a kind. */
  | { readonly kind: 'player-counters'; readonly counter: string }
  /** "For each poison counter your opponents have" (D1636): Mycosynth Fiend, Vishgraz. */
  | { readonly kind: 'opponents-poison' }
  /** "For each time you've cast your commander from the command zone this game" (D1721): `commanderCastsOf`. */
  | { readonly kind: 'commander-casts' }
  /** "Where X is your life total" (D1568): Death's Shadow, The Last Ride. */
  | { readonly kind: 'your-life-total' }
  /**
   * "For each unspent green mana you have", "… each unspent mana you have" (D1841, Omnath, Locus of
   * Mana; Omnath, Locus of the Void): what is in the controller's pool now, of one type or all.
   */
  | { readonly kind: 'unspent-mana'; readonly type?: string }
  /**
   * "For each creature you control", "… other creature you control", "… creature your opponents
   * control", "… other creature on the battlefield", "… creature and/or enchantment you control"
   * (D1489). Unlike every other row here it reads types **after layer 4**: an animated land and a
   * crewed Vehicle are counted, a Licid that stopped being a creature is not. That read cannot
   * re-enter this count (see `creatureCountDepth`). `other` leaves out the creature the size is
   * on: the source itself, or the creature an Aura or Equipment source is attached to.
   * `orTypes` are card types also counted, read the same way.
   */
  | {
    readonly kind: 'creatures';
    readonly whose: 'you' | 'opponents' | 'all';
    readonly other?: true;
    readonly orTypes?: readonly string[];
  }
  /**
   * "for each enchantment you control", "… artifact and/or enchantment you control", "… land on the
   * battlefield" (D604): permanents with any of `types` on their printed type line, yours or
   * everybody's. Printed for the reason `artifacts-you-control` is (see `sizePerCount`). A count
   * that names "creature" is the `creatures` row instead (D1489).
   */
  | { readonly kind: 'permanents-of-type'; readonly types: readonly string[]; readonly whose: 'you' | 'all' | 'opponents'; readonly token?: true }
  /**
   * "For each color among other legendary permanents you control" (D1779, Sisay): each colour once
   * among the controller's permanents, legendary ones only with `legendary`, the source left out with
   * `other`. Read off printed colours and printed type lines, as the rows above read printed lines,
   * so a colour an effect gives (Painter's Servant, D1768) is not counted.
   */
  | { readonly kind: 'colours-among'; readonly legendary?: true; readonly other?: true };

/**
 * A static counted size's count, answered without reading any permanent's live characteristics.
 *
 * See `ContinuousEffect.sizePerCount` for why that restriction exists and what it costs. Each row
 * reads one of three things, and none of them re-enters `characteristicsOf`:
 *
 * - a **zone's** cards, through `cardDefs`, which is printed data. A card in a hand or a graveyard
 *   has no continuous effects on it, so its printed type line *is* what it is.
 * - the source's own **counters**, which are instance data rather than a characteristic.
 * - a battlefield permanent's **printed** type line, which is metalcraft's compromise.
 */
/**
 * Whether a creature count (D1489) is being taken, so a count inside it reads printed lines.
 *
 * The creature row of `staticCount` asks each permanent's layer-4 type line, and layer 4 asks each
 * type-changing effect whether it applies, which can ask a permanent's characteristics, which can
 * hold a creature count of its own. A count taken while another is being taken reads the printed
 * type lines instead, so the chain is one deep and always ends.
 */
let creatureCountDepth = 0;

/**
 * How many times `seat` has cast its commanders from the command zone this game (D1721), off the
 * commander tax kept for them (CR 903.8): two for each cast, the seat's tax for one commander and
 * each commander's own for partners (D640), summed.
 */
export function commanderCastsOf(state: GameState, seat: SeatIndex): number {
  const mine = Object.values(state.instances).filter((inst) => inst.isCommander && inst.owner === seat);
  return mine.length > 1
    ? mine.reduce((sum, inst) => sum + (inst.commanderTax ?? 0) / 2, 0)
    : (state.seats[seat]?.commanderTax ?? 0) / 2;
}

/** A permanent's type line through layer 4: its printed one, then the type-changing effects. */
function layerFourTypeLine(state: GameState, instance: CardInstance): TypeLine {
  const printed = baseTypeLine(state, instance);
  return withAddedTypes(state, instance, printed, hasType(printed, 'creature'));
}

/**
 * The other creatures on the battlefield that share at least one creature type with this one
 * (D1818, Coat of Arms): see `ContinuousEffect.sizePerSharedType`. Printed lines only.
 */
function othersSharingACreatureType(state: GameState, instance: CardInstance): number {
  const typesOf = (inst: CardInstance): readonly string[] | 'all' | null => {
    if (inst.faceDown === true) return null;
    const def = state.cardDefs[inst.defKey];
    const line = parseTypeLine(def?.typeLine);
    if (!hasType(line, 'creature')) return null;
    if (printedKeywords(def?.oracleText).includes('changeling')) return 'all';
    return line.subtypes.filter((t) => isCreatureType(t));
  };
  const mine = typesOf(instance);
  if (mine === null || mine.length === 0) return 0;
  let n = 0;
  for (const row of state.seats) {
    for (const id of state.zones[zoneKey(row.index, 'battlefield')] ?? []) {
      if (id === instance.id) continue;
      const inst = state.instances[id];
      if (inst === undefined) continue;
      const theirs = typesOf(inst);
      if (theirs === null || theirs.length === 0) continue;
      if (mine === 'all' || theirs === 'all' || theirs.some((t) => mine.includes(t))) n += 1;
    }
  }
  return n;
}

function staticCount(
  state: GameState,
  of: StaticCountable,
  controller: SeatIndex,
  source: string,
): number {
  const inZone = (seat: SeatIndex, zone: 'hand' | 'graveyard') =>
    state.zones[zoneKey(seat, zone)] ?? [];
  const typed = (seat: SeatIndex, zone: 'hand' | 'graveyard', wanted: readonly string[]) => {
    let n = 0;
    for (const id of inZone(seat, zone)) {
      const inst = state.instances[id];
      if (inst === undefined) continue;
      const line = parseTypeLine(state.cardDefs[inst.defKey]?.typeLine);
      if (wanted.some((type) => hasType(line, type))) n += 1;
    }
    return n;
  };

  switch (of.kind) {
    case 'attached-to-self': {
      /*
        "It" is the creature the line is about. On a creature (Kor Spiritdancer) that is the source;
        on an Aura or Equipment (Golem-Skin Gauntlets, Auramancer's Guise: "Equipped creature gets
        +1/+0 for each Equipment attached to it") it is the host the source is attached to.
      */
      const self = state.instances[source];
      const selfLine = parseTypeLine(self === undefined ? undefined : state.cardDefs[self.defKey]?.typeLine);
      const host = self !== undefined && self.attachedTo !== null && self.attachedTo !== undefined
        && (hasSubtype(selfLine, 'aura') || hasSubtype(selfLine, 'equipment')) ? self.attachedTo : source;
      let n = 0;
      for (const row of state.seats) {
        for (const id of state.zones[zoneKey(row.index, 'battlefield')] ?? []) {
          const inst = state.instances[id];
          if (inst === undefined || inst.attachedTo !== host) continue;
          const line = parseTypeLine(state.cardDefs[inst.defKey]?.typeLine);
          if (of.subtypes.some((subtype) => hasSubtype(line, subtype))) n += 1;
        }
      }
      return n;
    }
    case 'cards-in-hand':
      return inZone(controller, 'hand').length;
    case 'cards-in-graveyard':
      return inZone(controller, 'graveyard').length;
    case 'creature-cards-in-graveyard':
      return typed(controller, 'graveyard', ['creature']);
    case 'creature-cards-in-all-graveyards':
      return state.seats.reduce(
        (total, seat) => total + typed(seat.index, 'graveyard', ['creature']), 0,
      );
    case 'instants-and-sorceries-in-graveyard':
      return typed(controller, 'graveyard', ['instant', 'sorcery']);
    case 'counters-on-self':
      return state.instances[source]?.counters[of.counter] ?? 0;
    /*
      The two that read the battlefield, and the two that pay metalcraft's price. `parseTypeLine` on
      the **printed** line, never `characteristicsOf` — see `sizePerCount`.
    */
    case 'artifacts-you-control': {
      let n = 0;
      for (const id of state.zones[zoneKey(controller, 'battlefield')] ?? []) {
        const inst = state.instances[id];
        if (inst === undefined) continue;
        if (hasType(parseTypeLine(state.cardDefs[inst.defKey]?.typeLine), 'artifact')) n += 1;
      }
      return n;
    }
    case 'colours-among': {
      const colours = new Set<string>();
      for (const id of state.zones[zoneKey(controller, 'battlefield')] ?? []) {
        if (of.other === true && id === source) continue;
        const inst = state.instances[id];
        if (inst === undefined || isFaceDownPermanent(inst)) continue;
        const def = state.cardDefs[inst.defKey];
        if (of.legendary === true && !parseTypeLine(def?.typeLine).supertypes.some((t) => t.toLowerCase() === 'legendary')) continue;
        for (const colour of printedColors(def)) colours.add(colour);
      }
      return colours.size;
    }
    case 'permanents-of-type': {
      let n = 0;
      // The opponents' (D1653): "for each land your opponents control", every opponent still in.
      const seats = of.whose === 'you' ? [controller]
        : of.whose === 'opponents' ? state.seats.filter((seat) => seat.index !== controller && !seat.eliminated).map((seat) => seat.index)
          : state.seats.map((seat) => seat.index);
      for (const seat of seats) {
        for (const id of state.zones[zoneKey(seat, 'battlefield')] ?? []) {
          const inst = state.instances[id];
          if (inst === undefined) continue;
          if (of.token === true && inst.isToken !== true) continue;
          const line = parseTypeLine(state.cardDefs[inst.defKey]?.typeLine);
          if (of.types.some((type) => hasType(line, type))) n += 1;
        }
      }
      return n;
    }
    case 'permanents-of-subtype': {
      let n = 0;
      const wanted = of.subtype.toLowerCase();
      const seats = of.whose === 'opponents'
        ? state.seats.filter((seat) => seat.index !== controller && !seat.eliminated).map((seat) => seat.index) : [controller];
      for (const seat of seats) {
        for (const id of state.zones[zoneKey(seat, 'battlefield')] ?? []) {
          const inst = state.instances[id];
          if (inst === undefined) continue;
          if (of.token === true && inst.isToken !== true) continue;
          if (hasSubtype(parseTypeLine(state.cardDefs[inst.defKey]?.typeLine), wanted)) n += 1;
        }
      }
      return n;
    }
    case 'creatures': {
      const self = state.instances[source];
      const selfLine = parseTypeLine(self === undefined ? undefined : state.cardDefs[self.defKey]?.typeLine);
      const host = self !== undefined && self.attachedTo !== null && self.attachedTo !== undefined
        && (hasSubtype(selfLine, 'aura') || hasSubtype(selfLine, 'equipment')) ? self.attachedTo : source;
      const seats = state.seats.map((seat) => seat.index).filter((seat) => (of.whose === 'all'
        || (of.whose === 'you' ? seat === controller : seat !== controller)));
      const nested = creatureCountDepth > 0;
      creatureCountDepth += 1;
      try {
        let n = 0;
        for (const seat of seats) {
          for (const id of state.zones[zoneKey(seat, 'battlefield')] ?? []) {
            const inst = state.instances[id];
            if (inst === undefined) continue;
            if (of.other === true && id === host) continue;
            const line = nested ? baseTypeLine(state, inst) : layerFourTypeLine(state, inst);
            if (hasType(line, 'creature') || (of.orTypes ?? []).some((type) => hasType(line, type))) n += 1;
          }
        }
        return n;
      } finally {
        creatureCountDepth -= 1;
      }
    }
    case 'tokens-you-control':
      return (state.zones[zoneKey(controller, 'battlefield')] ?? [])
        .filter((id) => state.instances[id]?.isToken === true).length;
    case 'named-self': {
      const own = state.cardDefs[state.instances[source]?.defKey ?? '']?.name;
      if (own === undefined) return 0;
      return (state.zones[zoneKey(controller, 'battlefield')] ?? []).filter((id) => {
        if (of.other === true && id === source) return false;
        const def = state.cardDefs[state.instances[id]?.defKey ?? ''];
        return def !== undefined && def.name === own && hasType(parseTypeLine(def.typeLine), 'creature');
      }).length;
    }
    case 'player-counters':
      return state.seats[controller]?.counters[of.counter] ?? 0;
    case 'opponents-poison':
      return state.seats.filter((seat) => seat.index !== controller && !seat.eliminated).reduce((n, seat) => n + seat.poison, 0);
    case 'commander-casts':
      return commanderCastsOf(state, controller);
    case 'your-life-total':
      return state.seats[controller]?.life ?? 0;
    case 'unspent-mana': {
      const pool = (state.pools[String(controller)] ?? {}) as Readonly<Record<string, number>>;
      return of.type === undefined ? Object.values(pool).reduce((n, k) => n + k, 0) : pool[of.type] ?? 0;
    }
    case 'basic-land-types': {
      const found = new Set<string>();
      for (const id of state.zones[zoneKey(controller, 'battlefield')] ?? []) {
        const inst = state.instances[id];
        if (inst === undefined) continue;
        const line = parseTypeLine(state.cardDefs[inst.defKey]?.typeLine);
        if (!hasType(line, 'land')) continue;
        for (const basic of ['plains', 'island', 'swamp', 'mountain', 'forest']) if (hasSubtype(line, basic)) found.add(basic);
      }
      return found.size;
    }
    default:
      return 0;
  }
}

function cdaCount(
  state: GameState,
  kind: NonNullable<ContinuousEffect['definesSize']>['count'],
  controller: SeatIndex,
  // The permanent whose size this is, for "other" and "named ~" (D983).
  source?: string,
): number {
  const extra = cdaCountMore(state, kind, controller, source);
  if (extra !== null) return extra;
  // Whose graveyards are counted is part of what the card says, so it is read off the kind rather
  // than passed in: "in all graveyards" and "in your graveyard" are two different counts, and a
  // card that said one while the engine performed the other would be wrong in the quiet way.
  const seats = kind === 'instant-and-sorcery-cards-in-your-graveyard'
    ? [controller]
    : state.seats.map((row) => row.index);
  let total = 0;
  for (const seat of seats) {
    for (const id of state.zones[zoneKey(seat, 'graveyard')] ?? []) {
      const inst = state.instances[id];
      if (inst === undefined) continue;
      const line = parseTypeLine(state.cardDefs[inst.defKey]?.typeLine);
      const counts = kind === 'creature-cards-in-graveyards'
        ? hasType(line, 'creature')
        : hasType(line, 'instant') || hasType(line, 'sorcery');
      if (counts) total += 1;
    }
  }
  return total;
}

/**
 * The type line with layer 4 applied, or the printed one when nothing changes it.
 *
 * Returns the *same object* when no effect adds a type, which is the common case by a very long
 * way: this runs on the hottest path in the engine, and a type line rebuilt on every call would be
 * two array copies per permanent per candidate per playout.
 */
function withAddedTypes(
  state: GameState, instance: CardInstance, printed: TypeLine, printedCreature: boolean,
): TypeLine {
  let types: string[] | null = null;
  let supers: string[] | null = null;
  let removed: Set<string> | null = null;
  // The subtypes as they stand so far, or `null` while nothing has touched the printed ones.
  let subtypes: string[] | null = null;
  const add = (sub: string): void => {
    if ((subtypes ?? printed.subtypes).includes(sub)) return;
    subtypes = [...(subtypes ?? printed.subtypes), sub];
  };
  for (const effect of state.effects ?? []) {
    if (effect.addTypes === undefined && effect.addSubtypes === undefined && effect.removeTypes === undefined
      && effect.addSupertypes === undefined
      && effect.setCreatureTypes === undefined && effect.allCreatureTypes !== true && effect.setLandTypes === undefined) continue;
    if (silenced(state, effect.source)) continue;
    if (!effectApplies(state, effect, instance, printedCreature, printed)) continue;
    // A supertype (D1516): snow, legendary.
    for (const sup of effect.addSupertypes ?? []) {
      if (!(supers ?? printed.supertypes).some((s) => s.toLowerCase() === sup.toLowerCase())) supers = [...(supers ?? printed.supertypes), sup];
    }
    for (const type of effect.addTypes ?? []) {
      removed?.delete(type.toLowerCase());
      if (hasType(printed, type) || (types !== null && types.includes(type))) continue;
      types = [...(types ?? []), type];
    }
    // And taken away (D657), in the same order: a type removed here and added by a later effect is back.
    for (const type of effect.removeTypes ?? []) {
      removed = new Set([...(removed ?? []), type.toLowerCase()]);
      if (types !== null) types = types.filter((t) => t.toLowerCase() !== type.toLowerCase());
    }
    /*
      "Becomes a Frog" (D577): the creature types go and these replace them. In effect order, which
      is timestamp order (CR 613.7), so a type added by an earlier effect is replaced too and one
      added later lands on top.
    */
    if (effect.setCreatureTypes !== undefined) {
      subtypes = [
        ...(subtypes ?? printed.subtypes).filter((sub) => !isCreatureType(sub)),
        ...effect.setCreatureTypes,
      ];
    }
    // The land types replaced (D1246, CR 305.7), in effect order like the creature types above.
    if (effect.setLandTypes !== undefined) {
      subtypes = [
        ...(subtypes ?? printed.subtypes).filter((sub) => !LAND_SUBTYPES.has(sub.toLowerCase())),
        ...effect.setLandTypes,
      ];
    }
    for (const sub of effect.addSubtypes ?? []) add(sub);
    if (effect.allCreatureTypes === true) for (const sub of CREATURE_TYPES) add(sub);
  }
  if (types === null && subtypes === null && supers === null && (removed === null || removed.size === 0)) return printed;
  const all = types === null ? printed.types : [...printed.types, ...types];
  return {
    supertypes: supers ?? printed.supertypes,
    types: removed === null ? all : all.filter((t) => !removed!.has(t.toLowerCase())),
    subtypes: subtypes ?? printed.subtypes,
  };
}

/**
 * What a face-down permanent is, instead of what its card says (CR 707.2).
 *
 * A 2/2 creature with no name, no mana cost, no creature types and no abilities, whether it is on
 * the battlefield or still a spell on the stack (CR 707.4). Substituted for the card at the top of
 * `characteristicsOf` rather than special-cased through it, so every layer
 * below applies to *this* instead: a Giant Growth on a face-down creature still makes it a 5/5, a
 * +1/+1 counter still makes it a 3/3, and an anthem still lifts it, which is the rule.
 *
 * The bug this fixes was visible from both sides of a table. Any player may turn a permanent face
 * down, and `viewFor` has always hidden its identity from everybody else — but nothing hid it from
 * the *rules*, so a face-down Hill Giant was a card the opponent could not see and a 3/3 that
 * fought like a Hill Giant. Two players looking at one board with different facts.
 */
const FACE_DOWN: CardDef = Object.freeze({
  name: 'a face-down creature',
  typeLine: 'Creature',
  manaCost: '',
  cmc: 0,
  power: '2',
  toughness: '2',
  oracleText: '',
  colors: [],
});

/**
 * Whether a continuous effect's source has been turned face down, and so has no abilities to grant.
 *
 * A face-down permanent has no abilities at all (CR 707.2), including the static ones it was
 * handing out while it was face up: turn a Glorious Anthem face down and the team shrinks. Checked
 * where each effect is read rather than by removing the effect when the card is turned over —
 * "detect, don't announce" — because a permanent turned back face up has its abilities again, and
 * an effect that was deleted could not come back.
 *
 * One lookup rather than a filtered copy of `state.effects`: `characteristicsOf` runs on every
 * read of every permanent, and the comments in it about allocating nothing mean it.
 */
function silenced(state: GameState, source: string | undefined): boolean {
  if (source === undefined) return false;
  const inst = state.instances[source];
  return inst !== undefined && isFaceDownPermanent(inst);
}

/**
 * Changeling, applied as part of layer 4: every creature type, written into the subtype list
 * rather than carried as a flag (CR 702.73a, CR 604.3, D506).
 *
 * **One place, and that is the whole design.** Subtype matching is spread over eighteen call sites
 * — `clauseMatches`'s Wall and Wizard clauses, the `controller-subtype` effect scope that every
 * tribal lord uses, `canBlock`'s Wall clause, three counts in `scripts.ts`, two filter builders
 * that receive only a `TypeLine` and could never see a flag. Extending the list here answers all
 * of them at once and changes none of them.
 *
 * **Inside layer 4, not after the effects loop**, and the first attempt had it in the wrong place
 * for a reason worth keeping: changeling is a characteristic-defining ability, so it is applied
 * with the other type-changing effects (CR 613.1d) — and *every later layer's scope is judged
 * against the result*. Written after the loop instead, the extended line was handed to callers and
 * invisible to the one reader that matters most: an Imperious Perfect did not pump a changeling,
 * because the lord's scope had already been matched against a bare Shapeshifter. The runtime test
 * for the lord is what said so; nothing in the reader could have.
 *
 * **Read off the printed text, with a "loses all abilities" pre-scan**, because a frogged
 * changeling is a Shapeshifter again. Layer 6 is *after* layer 4, so that is CR 613.8 dependency
 * rather than plain layer order: the type-changing application depends on the ability still being
 * there, so it is applied after the removal and sees it. Judging the scan against the
 * pre-changeling line is the same simplification `withAddedTypes` already documents for its own
 * scopes, and it costs nothing in practice — no printing in the corpus *grants* changeling to
 * another creature. The two that come close (Moritte of the Frost, Omni-Changeling) copy a
 * permanent and add it to the copy, which is layer 1 and arrives here as a printed keyword.
 *
 * **Only when the object is a creature.** A changeling card is every creature type in every zone
 * (CR 702.73a), but the only question this engine asks of a noncreature object is about artifact
 * and enchantment subtypes, and those are not creature types. See `CREATURE_TYPES` for what is in
 * the list and what is deliberately out.
 *
 * The printed subtypes stay at the front, so a Woodland Changeling still reads as a Shapeshifter
 * first; and `def.typeLine` is untouched, which is what the view sends to a player.
 */
function withChangeling(
  state: GameState, instance: CardInstance, line: TypeLine, def: CardDef | undefined,
): TypeLine {
  // And a Kindred card (D1523): Blades of Velis Vel is a Goblin spell to "whenever you cast a Goblin spell".
  if (!hasType(line, 'creature') && !hasType(line, 'kindred') && !hasType(line, 'tribal')) return line;
  if (!printedKeywords(def?.oracleText).includes('changeling')) return line;
  const frogged = (state.effects ?? []).some(
    (effect) => effect.losesAllAbilities === true
      && !silenced(state, effect.source)
      && effectApplies(state, effect, instance, true, line),
  );
  if (frogged) return line;
  return {
    ...line,
    subtypes: [
      ...line.subtypes,
      ...CREATURE_TYPES.filter((type) => !line.subtypes.some(
        (printed) => printed.toLowerCase() === type.toLowerCase(),
      )),
    ],
  };
}

/**
 * What this permanent currently is.
 *
 * **The layers, in the order CR 613 runs them**, for the four this engine has cards for:
 *
 *  1. **copy** (613.1a) — not computed here at all. A copy is a copy of a *printed* card, so the
 *     engine makes one by pointing the instance at the copied card's definition: by the time this
 *     function runs there is nothing left to apply, and `scriptFor` finds the copied card's
 *     abilities for free. That is also why a token copy of a Fog Bank prevents damage.
 *  2. **type-changing** (613.1c) — "becomes a creature", in a pass of its own; see
 *     `withAddedTypes` for why it cannot share the loop below.
 *  3. **colour-changing** (613.1d) — "becomes red", replacing the printed colours, last one wins.
 *  4. **abilities** (613.1f) — keywords granted and removed, and "loses all abilities", which
 *     clears everything collected *before* it and lets later grants through. Accumulated in effect
 *     order, which is timestamp order, so the rule needs no second pass.
 *  5. **a defined size** (7a, 613.4a) — a characteristic-defining ability, which is a count of
 *     something on the table rather than a number: it changes when the board does, with no event
 *     and nothing to recompute. See `cdaCount`.
 *  6. **setting power and toughness** (7b, 613.4c) — replaces the printed base; two of them resolve
 *     last-one-wins.
 *  7. **modifying power and toughness** (7c) — every pump and anthem, summed, applied *after* any
 *     setting however early it was cast.
 *  8. **counters** (7d) — `+1/+1` and `-1/-1`, last of all.
 *
 * Type-changing (layer 4) and colour-changing (5) are in as well, and layer 4 is the reason this
 * function makes two passes rather than one: a permanent's types decide which *other* effects
 * apply to it, so "becomes a creature" has to be known before the scope of an anthem is judged.
 * Which is all of CR 613 that the cards in this pool need. What is not here is dependency ordering
 * between effects in the same layer (613.8), which no two cards in the pool argue about.
 */
/**
 * Which level band a permanent is in, or none (CR 711.3).
 *
 * Highest `from` that its level counters reach, so the bands may be written in printed order and
 * the last one needs no upper bound. No counters means no band: a leveler with none is the creature
 * its P/T line prints, which is also what the card says.
 *
 * Only on the battlefield. A leveler in a graveyard or on the stack is its printed self — level
 * counters are on a *permanent*, and a card elsewhere that still had some would otherwise be
 * counting them.
 */
function levelBandOf(def: CardDef | undefined, instance: CardInstance): LevelBand | undefined {
  const bands = def?.levelBands;
  if (bands === undefined || instance.zone !== 'battlefield') return undefined;
  const level = instance.counters[bands[0]?.counter ?? 'level'] ?? 0;
  if (level <= 0) return undefined;
  let best: LevelBand | undefined;
  for (const candidate of bands) {
    if (candidate.from > level) continue;
    if (best === undefined || candidate.from > best.from) best = candidate;
  }
  return best;
}

/**
 * Whether a **card** — not a permanent — has a creature subtype, changeling included.
 *
 * The printed-card twin of `hasSubtype`, and the thing D506 named and left. A card in a graveyard,
 * a hand or a library has no continuous effects applied to it, so its printed type line *is* what
 * it is (which is why `TargetSpec`'s `graveyard-*` kinds exist at all) — but changeling is not a
 * continuous effect. It is a characteristic-defining ability (CR 604.3), so it works in **every**
 * zone, and a Woodland Changeling card in a graveyard is a Spirit for soulshift.
 *
 * D506 extended the *live* type line inside layer 4 and recorded this hole in the same breath: at
 * the time nothing asked the question of a printed card, so the omission was correct only by
 * accident. Soulshift is the first thing that asks.
 *
 * **The general reader still cannot.** `cardWordMatch` in `scripts.ts` builds filters of the shape
 * `(line: TypeLine) => boolean` from a printed word, and a bare type line cannot carry a keyword —
 * so every compiled "target Spirit card" filter that goes through *that* path is still blind to a
 * changeling. Widening it means widening the signature at nineteen call sites, which is its own
 * change; this function is where that change will land, and the filters that can call it today do.
 */
export function cardHasSubtype(def: CardDef | undefined, subtype: string): boolean {
  const line = parseTypeLine(def?.typeLine);
  if (hasSubtype(line, subtype)) return true;
  // A creature card, or a Kindred one (D1529, CR 205.3d): the only cards that can have creature types.
  return (hasType(line, 'creature') || hasType(line, 'kindred') || hasType(line, 'tribal'))
    && printedKeywords(def?.oracleText).includes('changeling')
    && isCreatureType(subtype);
}

/**
 * What kind of object this is before any continuous effect: the printed type line, changed by the
 * card's own face down, bestow, reconfigure and Spacecraft rules (see `characteristicsOf`).
 */
function baseTypeLine(
  state: GameState, instance: CardInstance,
  def: CardDef | undefined = isFaceDownObject(instance) ? FACE_DOWN : state.cardDefs[instance.castAs ?? instance.defKey],
  bandNow: LevelBand | undefined = levelBandOf(def, instance),
): TypeLine {
  const bestowed = returnedNoncreatureTypeLine(
    reconfiguredTypeLine(bestowTypeLine(parseTypeLine(def?.typeLine), instance), instance, def), instance,
  );
  // A Spacecraft at its threshold is an artifact creature (D637, CR 721): its own static ability,
  // so part of the base type line, before any effect's layer 4.
  return bandNow?.creature === true && !hasType(bestowed, 'creature')
    ? { ...bestowed, types: [...bestowed.types, 'Creature'] }
    : bestowed;
}

export function characteristicsOf(state: GameState, instance: CardInstance): Characteristics {
  /*
    Face down matters on the battlefield and on the stack, and nowhere else. A card face down in
    exile is a card nobody can read, which is what `viewFor` is for; it has no characteristics to
    get wrong because nothing fights it, and treating it as a 2/2 creature there would make exile
    a battlefield.
  */
  /*
    And the face a split card or an adventurer was cast as, which is read in preference to the card
    itself (CR 708.4): a spell on the stack has the characteristics of only the half being cast.

    One line, and it is what makes the mechanic cost nothing anywhere else. "Counter target creature
    spell" hands a card id to a filter that asks for its characteristics, and with this it gets
    "Venture Deeper, Sorcery" for the adventure half and "Merfolk Secretkeeper, Creature" for the
    creature — off the same lookup, with no reader knowing that two-faced cards exist. `castAs` is
    set only while the card is on the stack; `relocate` clears it on the way off.
  */
  const def = isFaceDownObject(instance)
    ? FACE_DOWN
    : state.cardDefs[instance.castAs ?? instance.defKey];
  /*
    And bestow, which changes what kind of permanent this *is* (CR 702.103b).

    A Boon Satyr is an Enchantment Creature — Satyr; cast for its bestow cost it is an Enchantment
    — Aura and **not a creature**, until the creature it enchants leaves. That is a change to the
    printed type line rather than a continuous effect, which is both what the rules say (the
    alternative cost changes the spell's characteristics as it is announced) and the only version
    that is read correctly everywhere: layer 4 below adds types to this result, and an Aura that
    something animates should become a creature once rather than twice.

    Here rather than in a layer, and above layer 4 rather than inside it, for the same reason the
    face-down profile is above it: both answer "what card is this object" rather than "what has
    been done to it".
  */
  const bandNow = levelBandOf(def, instance);
  const printed = baseTypeLine(state, instance, def, bandNow);
  /*
    Layer 4 first, in a pass of its own (CR 613.1c).

    It has to be separate because every later layer's *scope* depends on its result: "creatures you
    control get +1/+1" applies to a land that has become a creature, and a single pass in effect
    order would have judged that against the printed type line and missed it. The scope of a
    type-changing effect itself is judged against the printed types, which is the one simplification
    left in here — a card that animates something another effect animated first would need this pass
    to iterate, and nothing in the pool asks for it.
  */
  const layered = withAddedTypes(state, instance, printed, hasType(printed, 'creature'));
  // Changeling is part of the same layer, and `typeLine` is what every later layer's scope
  // is judged against — see `withChangeling` for why that sentence is the whole increment.
  const changed = withChangeling(state, instance, layered, def);
  /*
    The Ring's first ability (D1144, CR 701.54a): "Your Ring-bearer is legendary and can't be blocked
    by creatures with greater power." The second half is skulk's rule word for word (CR 702.118a),
    so the keyword is added below rather than a second copy of its blocking clause.
  */
  const ringBearing = instance.zone === 'battlefield' && ringLevel(state, instance.zoneSeat) >= 1
    && ringBearerOf(state, instance.zoneSeat) === instance.id;
  const typeLine = ringBearing && !changed.supertypes.includes('Legendary')
    ? { ...changed, supertypes: [...changed.supertypes, 'Legendary'] }
    : changed;
  const creature = hasType(typeLine, 'creature');

  // Layer 7b and 7c are collected separately, because the first replaces the base and the second
  // adds to whatever the base ended up being.
  let definedPower: number | null = null;
  let definedToughness: number | null = null;
  let setPower: number | null = null;
  // Layer 7d switches (D1211): an odd number of them swaps the two.
  let switches = 0;
  let setToughness: number | null = null;
  let modPower = 0;
  let modToughness = 0;
  /*
    The level band this creature is in, which is part of what the card *is* (CR 711.3).

    Read here rather than installed as a continuous effect because it is not one: nothing has
    happened to the creature — it is the card's own text, conditioned on its own counters, and a
    Student of Warfare that loses its counters is a 1/1 again with nothing to undo.

    Its keywords are seeded alongside the printed ones, which puts them at the earliest timestamp
    and gets "loses all abilities" right for free: a Turn to Frog cast on a levelled creature clears
    the band's first strike in the loop below, exactly as it clears a printed keyword.
  */
  const band = bandNow;
  const keywords = new Set<Keyword>([
    ...printedKeywords(def?.oracleText),
    // A merged permanent has every card's keywords (D1987, CR 721.2).
    ...(instance.mergedKeys ?? []).flatMap((key) => [...printedKeywords(state.cardDefs[key]?.oracleText)]),
    ...(band?.keywords ?? []).filter(isKeyword),
    /*
      Keyword counters (D1032, CR 122.1b): "a flying counter", "a lifelink counter". A permanent with
      one has that keyword. Seeded here with the printed ones, so "loses all abilities" clears them
      too. That is earlier than the rules' own timestamp (the counter's placement), which only
      differs for a counter placed after such an effect: accepted, and recorded in D1032.
    */
    ...Object.entries(instance.counters).filter(([kind, n]) => n > 0 && isKeyword(kind)).map(([kind]) => kind.toLowerCase() as Keyword),
  ]);
  if (ringBearing) keywords.add('skulk');
  // Suspected (D1156, CR 701.60): menace, and can't block below.
  if (instance.suspected === true && instance.zone === 'battlefield') keywords.add('menace');
  // Keywords an effect says this can't have (D1446), taken away after every effect below.
  const cantHave = new Set<Keyword>();
  let cantAttack = false;
  /*
    Printed combat statics, seeded exactly as printed landwalk and printed protection are below and
    for the same reason: a line that simply states "this creature can't block" is a *base*
    characteristic, so it starts here and is cleared by "loses all abilities" in the loop below
    rather than being layered on top of it (CR 613.1f). See `printedCombatStatics` for the hole this
    closes — the three fields existed and nothing but a script could ever set them.
  */
  const printedCombat = printedCombatFlags(def?.oracleText, def?.name);
  let cantBlock = printedCombat.cantBlock;
  let doesntUntap = printedCombat.doesntUntap;
  let mustAttack = printedCombat.mustAttack;
  let mustBlock = printedCombat.mustBlock;
  let mustBeBlocked = printedCombat.mustBeBlocked;
  let lure = printedCombat.lure;
  let blockedByOne = printedCombat.blockedByOne;
  let blockedByThree = printedCombat.blockedByThree;
  let weakerCantBlock = printedCombat.weakerCantBlock;
  let weakerCantBlockYours = printedCombat.weakerCantBlockYours;
  let assignsAsUnblocked = printedCombat.assignsAsUnblocked;
  let assignsByToughness = false;
  let byToughnessIfGreater = false;
  let cantActivate = false;
  let cantActivateNonMana = false;
  let attacksOnlyIfDefenderHas: string | null = null;
  let cantAttackIfDefenderHasPower: number | null = null;
  let extraBlocks = 0;
  let boastsTwice = false;
  let cantBeRegenerated = false;
  let activateAsHaste = false;
  for (const part of printedParts(def?.oracleText, def?.name)) {
    if (part.kind === 'attack-unless') attacksOnlyIfDefenderHas = part.landType;
    if (part.kind === 'attack-if-not-power') cantAttackIfDefenderHasPower = part.power;
    if (part.kind === 'extra-blocks') extraBlocks += part.count;
  }
  const mustBlockAttackers: string[] = [];
  const cantBlockAttackers: string[] = [];
  let cantBeBlockedByWalls = false;
  let blocksAsShadow = false;
  let attacksDespiteDefender = false;
  let cantBeBlocked = printedCombat.cantBeBlocked;
  /*
    Printed blocker restrictions, seeded here with the other printed characteristics and for the
    same reason: a sentence about who may block this creature is an ability, so it is a *base*
    characteristic and "loses all abilities" clears it in the loop below (CR 613.1f). See
    `printedBlockerLimit`.
  */
  const printedBlockers = printedBlockerLimit(def?.oracleText, def?.name);
  let cantBeBlockedBy: readonly BlockerClause[] = printedBlockers.ban;
  let blockableOnlyBy: readonly BlockerClause[] | null = printedBlockers.only;
  /*
    And the mirror: what this creature may block. Same argument for seeding it here, same clearing
    below — a printed sentence is an ability, so it is a base characteristic (CR 613.1f). See
    `printedBlocksLimit` for why these are their own two fields rather than the two above (D500).
  */
  const printedBlocks = printedBlocksLimit(def?.oracleText, def?.name);
  let cantBlockThese: readonly BlockerClause[] = printedBlocks.ban;
  let blocksOnly: readonly BlockerClause[] | null = printedBlocks.only;
  /*
    Printed landwalk, which is a *base* characteristic exactly as a printed keyword is — so it is
    read here rather than left to the effects loop, and "loses all abilities" clears it below just
    as it clears the printed keywords (CR 613.1f). See `printedLandwalk` for why it was missing.
  */
  const printedWalk = printedLandwalk(def?.oracleText);
  let landwalk: string[] | null = printedWalk.length === 0 ? null : [...printedWalk];
  // D1641: land types whose walk is ignored, applied after every effect.
  const walkIgnored = new Set<string>();
  let evadesWhileDefender: DefenderEvasion[] = [];
  /*
    Allocated only if something actually sets them, because this is the hottest function in the
    engine: the search calls it for every candidate of every target of every play it plays out. Two
    `Set`s and two array copies on every call, for two rules that one card in the pool has between
    them, is work done for nothing.

    Not justified by a measurement. The slow tail of a pod soak was what first pointed here, and
    that tail turned out to be divergence noise rather than cost (D101) — the mean per decision
    kind, which is the instrument that does work, puts this below its resolution. It stays because
    allocating nothing is simpler than allocating something, not because a number says so.
  */
  let goadedBy: SeatIndex[] | null = null;
  let cantAttackSeats: SeatIndex[] | null = null;
  /*
    Printed protection, seeded exactly as printed landwalk is above and for the same reason: it is a
    *base* characteristic, so it starts here and is cleared by "loses all abilities" in the loop
    below rather than being layered on top of it (CR 613.1f). See `printedProtection` for the hole
    this closes — an unscripted card had none at all.
  */
  const printedProt = printedProtection(def?.oracleText);
  let protectionFrom: Color[] | null = printedProt.length === 0 ? null : [...printedProt];
  // D1189: see `Characteristics.protectionSpares`.
  const spares: string[] = [];
  const unspared: Color[] = [...printedProt];
  // And the printed qualities, a base characteristic cleared with the colours (D596).
  let protectionQualities: readonly string[] = printedProtectionQualities(def?.oracleText);
  // "Hexproof from …" (D1791), printed only, and cleared with the rest.
  let hexproofFrom = printedHexproofFrom(def?.oracleText);
  // Printed toxic, a base characteristic like the two above and cleared with them (CR 613.1f).
  let toxic = printedToxic(def?.oracleText);
  let setColors: readonly Color[] | null = null;

  for (const effect of state.effects ?? []) {
    if (silenced(state, effect.source)) continue;
    if (!effectApplies(state, effect, instance, creature, typeLine)) continue;
    /*
      Layer 6, and the one place the order of this loop is load-bearing.

      "Loses all abilities" takes away what the creature has *now* — its printed keywords and
      anything granted before this effect — and leaves anything granted after it alone (CR 613.1f).
      `state.effects` is in creation order, so clearing here is exactly that rule: a Turn to Frog
      cast after a Giant Growth's trample still removes it, and a trample granted after the Frog
      still flies.
    */
    if (effect.losesAllAbilities === true) {
      keywords.clear();
      cantAttack = false;
      doesntUntap = false;
      cantBlock = false;
      mustAttack = false;
      mustBlock = false;
      mustBeBlocked = false;
      lure = false;
      blockedByOne = false;
      blockedByThree = false;
      weakerCantBlock = false;
      weakerCantBlockYours = false;
      assignsAsUnblocked = false;
      attacksOnlyIfDefenderHas = null;
      cantAttackIfDefenderHasPower = null;
      extraBlocks = 0;
      mustBlockAttackers.length = 0;
      cantBeBlockedByWalls = false;
      cantBeBlocked = false;
      cantBeBlockedBy = [];
      blockableOnlyBy = null;
      cantBlockThese = [];
      blocksOnly = null;
      landwalk = null;
      evadesWhileDefender = [];
      goadedBy = null;
      cantAttackSeats = null;
      protectionFrom = null;
      protectionQualities = NO_SUBTYPES;
      hexproofFrom = null;
      toxic = 0;
    }
    // Layer 7a before 7b, which is the whole of the ordering: a defined size is a *base*, and a
    // setting effect replaces it however early the definition was installed (CR 613.4a, 613.4c).
    if (effect.definesSize !== undefined) {
      const counter = effect.definesSize.ofChosen === true ? state.instances[effect.source]?.chosen?.player : effect.controller;
      const counted = counter === undefined ? 0 : cdaCount(state, effect.definesSize.count, counter, effect.source);
      if (effect.definesSize.applies !== 'toughness') definedPower = counted + (effect.definesSize.powerPlus ?? 0);
      if (effect.definesSize.applies !== 'power') {
        definedToughness = counted + (effect.definesSize.toughnessPlus ?? 0);
      }
    }
    if (effect.setPower !== undefined) setPower = effect.setPower;
    if (effect.ptFromManaValue === true) {
      setPower = def?.cmc ?? 0;
      setToughness = def?.cmc ?? 0;
    }
    if (effect.switchPowerToughness === true) switches += 1;
    if (effect.setToughness !== undefined) setToughness = effect.setToughness;
    modPower += effect.power ?? 0;
    modToughness += effect.toughness ?? 0;
    /*
      Layer 7c with a live count (D523). A rate times a count, added to whatever the base turns out
      to be — which is why it sits here beside the fixed modifiers and not with `definesSize` above,
      where it would replace a printed size instead of lifting it.
    */
    if (effect.sizePerOwnCounter !== undefined) {
      const held = instance.counters[effect.sizePerOwnCounter.counter] ?? 0;
      modPower += held * effect.sizePerOwnCounter.power;
      modToughness += held * effect.sizePerOwnCounter.toughness;
    }
    if (effect.sizePerSharedType !== undefined) {
      const per = othersSharingACreatureType(state, instance);
      modPower += per * effect.sizePerSharedType.power;
      modToughness += per * effect.sizePerSharedType.toughness;
    }
    if (effect.sizePerCount !== undefined) {
      const per = staticCount(state, effect.sizePerCount.of, effect.controller, effect.source);
      modPower += per * effect.sizePerCount.power;
      modToughness += per * effect.sizePerCount.toughness;
    }
    for (const k of effect.keywords ?? []) keywords.add(k);
    for (const k of effect.removeKeywords ?? []) keywords.delete(k);
    for (const k of effect.cantHaveKeywords ?? []) cantHave.add(k);
    if (effect.cantAttack) cantAttack = true;
    if (effect.doesntUntap) doesntUntap = true;
    if (effect.cantBlock) cantBlock = true;
    if (effect.mustAttack) mustAttack = true;
    if (effect.mustBlock) mustBlock = true;
    if (effect.mustBeBlocked) mustBeBlocked = true;
    if (effect.lure) lure = true;
    if (effect.blockedByOne) blockedByOne = true;
    if (effect.blockedByThree) blockedByThree = true;
    if (effect.assignsAsUnblocked) assignsAsUnblocked = true;
    if (effect.assignsByToughness) assignsByToughness = true;
    if (effect.assignsByToughnessIfGreater) byToughnessIfGreater = true;
    if (effect.extraBlocks !== undefined) extraBlocks += effect.extraBlocks;
    if (effect.boastsTwice) boastsTwice = true;
    if (effect.cantBeRegenerated) cantBeRegenerated = true;
    if (effect.activateAsHaste) activateAsHaste = true;
    if (effect.blocksOnlyGranted !== undefined) {
      const granted = effect.blocksOnlyGranted;
      const same = (a: BlockerClause, b: BlockerClause): boolean => JSON.stringify(a) === JSON.stringify(b);
      blocksOnly = blocksOnly === null ? granted : blocksOnly.filter((one) => granted.some((other) => same(one, other)));
    }
    if (effect.cantBeBlockedByGranted !== undefined) cantBeBlockedBy = [...cantBeBlockedBy, ...effect.cantBeBlockedByGranted];
    if (effect.blockableOnlyByGranted !== undefined) {
      const granted = effect.blockableOnlyByGranted;
      const same = (a: BlockerClause, b: BlockerClause): boolean => JSON.stringify(a) === JSON.stringify(b);
      blockableOnlyBy = blockableOnlyBy === null ? granted : blockableOnlyBy.filter((one) => granted.some((other) => same(one, other)));
    }
    if (effect.cantActivate) cantActivate = true;
    if (effect.cantActivateNonMana) cantActivateNonMana = true;
    if (effect.cantBlockAttacker !== undefined && !cantBlockAttackers.includes(effect.cantBlockAttacker)) {
      cantBlockAttackers.push(effect.cantBlockAttacker);
    }
    if (effect.mustBlockAttacker !== undefined && !mustBlockAttackers.includes(effect.mustBlockAttacker)) {
      mustBlockAttackers.push(effect.mustBlockAttacker);
    }
    if (effect.cantBeBlockedByWalls) cantBeBlockedByWalls = true;
    if (effect.blocksAsShadow) blocksAsShadow = true;
    if (effect.attacksDespiteDefender) attacksDespiteDefender = true;
    if (effect.cantBeBlocked) cantBeBlocked = true;
    if (effect.evadesWhileDefender !== undefined) evadesWhileDefender = [...evadesWhileDefender, ...effect.evadesWhileDefender];
    for (const subtype of effect.landwalk ?? []) {
      landwalk ??= [];
      if (!landwalk.includes(subtype)) landwalk.push(subtype);
    }
    if (effect.ignoresLandwalk !== undefined) walkIgnored.add(effect.ignoresLandwalk);
    if (effect.mustAttackAnotherPlayer) {
      goadedBy ??= [];
      if (!goadedBy.includes(effect.controller)) goadedBy.push(effect.controller);
    }
    if (effect.cantAttackController) {
      cantAttackSeats ??= [];
      if (!cantAttackSeats.includes(effect.controller)) cantAttackSeats.push(effect.controller);
    }
    // D1190: the source's chosen colour, as if printed in `protectionFrom`.
    const chosenColour = effect.protectionFromChosen === true
      ? state.instances[effect.source]?.chosen?.color as Color | undefined : undefined;
    // D849: every colour outside the controller's commander identity.
    const outside = effect.protectionOutsideIdentity === true
      ? (['W', 'U', 'B', 'R', 'G'] as Color[]).filter((c) => !commanderIdentity(state, effect.controller).includes(c)) : [];
    for (const colour of [...(effect.protectionFrom ?? []), ...(chosenColour === undefined ? [] : [chosenColour]), ...outside]) {
      protectionFrom ??= [];
      if (!protectionFrom.includes(colour)) protectionFrom.push(colour);
      if (effect.protectionSparesSource !== true && !unspared.includes(colour)) unspared.push(colour);
    }
    for (const quality of effect.protectionQualities ?? []) {
      if (!protectionQualities.includes(quality)) protectionQualities = [...protectionQualities, quality];
    }
    if (effect.toxic !== undefined) toxic += effect.toxic;
    if (effect.protectionSparesSource === true && ((effect.protectionFrom ?? []).length > 0 || chosenColour !== undefined || outside.length > 0)) spares.push(effect.source);
    // Layer 5 (CR 613.1d), which only has to be in effect order to be right: two effects that both
    // set a colour resolve last-one-wins, the same way two that set power do.
    if (effect.setColors !== undefined) setColors = effect.setColors;
    // And an added colour (D2066), on whatever the colours are by then.
    if (effect.addColors !== undefined) setColors = addedColours(setColors ?? instance.prototype?.colors ?? printedColors(def), effect.addColors);
  }

  // 7b, then 7c, then 7d: the base is whatever the last setting effect said (or the printed
  // value), every modification lands on top of it, and counters land on top of those.
  /*
    Every power/toughness counter (CR 122.1a, layer 7c): +1/+1 and -1/-1, and the older +2/+2,
    +1/+2, +1/+0, -0/-1, -0/-2 … (D1270), each adding what its name says. Only +1/+1 and -1/-1
    cancel as a state-based action (CR 704.5q); the rest simply add up.
  */
  let counterPower = 0;
  let counterToughness = 0;
  for (const [kind, n] of Object.entries(instance.counters)) {
    const pt = /^([+-]\d+)\/([+-]\d+)$/.exec(kind);
    if (pt === null || n === undefined || n <= 0) continue;
    counterPower += Number(pt[1]) * n;
    counterToughness += Number(pt[2]) * n;
  }
  // 7a, then 7b, then 7c, then 7d: a defined size replaces the printed one, a setting effect
  // replaces either, every modification lands on top, and counters land on top of those.
  /*
    A level band **sets** the size (layer 7b), so it beats a characteristic-defining ability (7a)
    and loses to a later setting effect — which in practice is every one of them, because the band's
    timestamp is the permanent's own arrival. A Turn to Frog on a level-seven Student makes a 1/1.
  */
  const base = setPower ?? band?.power ?? definedPower ?? instance.prototype?.power ?? numeric(def?.power);
  const baseToughness = setToughness ?? band?.toughness ?? definedToughness ?? instance.prototype?.toughness ?? numeric(def?.toughness);
  const summedPower = base + modPower + counterPower;
  const summedToughness = baseToughness + modToughness + counterToughness;
  // Layer 7d (CR 613.4d): switched after everything else, counters included (D1211).
  const switched = switches % 2 === 1;
  const power = switched ? summedToughness : summedPower;
  const toughness = switched ? summedPower : summedToughness;

  for (const k of cantHave) keywords.delete(k);
  if (hasType(typeLine, 'creature') && keywords.has('defender') && !attacksDespiteDefender) cantAttack = true;
  if (keywords.has('decayed')) cantBlock = true;
  if (instance.suspected === true && instance.zone === 'battlefield') cantBlock = true;


  return {
    name: def?.name ?? 'a card',
    typeLine,
    colors: paintedColours(state, setColors ?? instance.prototype?.colors ?? printedColors(def)),
    power,
    toughness,
    keywords,
    isCreature: creature,
    isLand: hasType(typeLine, 'land'),
    cantAttack,
    cantBlock,
    doesntUntap,
    // A creature that cannot attack at all is not required to: a restriction beats a requirement
    // (CR 509.1a is the blocking half of the same idea, and 508.1d says "if able").
    mustAttack: mustAttack && !cantAttack,
    // And the blocking half: a creature that can't block is not required to (CR 509.1c).
    mustBlock: mustBlock && !cantBlock,
    mustBlockAttackers: cantBlock ? [] : mustBlockAttackers,
    ...(cantBlockAttackers.length === 0 ? {} : { cantBlockAttackers }),
    mustBeBlocked,
    lure,
    blockedByOne,
    blockedByThree,
    weakerCantBlock,
    weakerCantBlockYours,
    assignsAsUnblocked,
    ...(assignsByToughness || (byToughnessIfGreater && toughness > power) ? { assignsByToughness: true as const } : {}),
    cantActivate,
    cantActivateNonMana,
    attacksOnlyIfDefenderHas,
    cantAttackIfDefenderHasPower,
    extraBlocks,
    boastsTwice,
    ...(cantBeRegenerated ? { cantBeRegenerated: true as const } : {}),
    activateAsHaste,
    cantBeBlockedByWalls,
    blocksAsShadow,
    attacksDespiteDefender,
    cantBeBlocked,
    cantBeBlockedBy,
    blockableOnlyBy,
    cantBlockThese,
    blocksOnly,
    landwalk: landwalk === null ? NO_SUBTYPES : walkIgnored.size === 0 ? landwalk : landwalk.filter((subtype) => !walkIgnored.has(subtype)),
    evadesWhileDefender,
    goadedBy: goadedBy ?? NO_SEATS,
    cantAttackSeats: cantAttackSeats ?? NO_SEATS,
    protectionFrom: protectionFrom ?? NO_COLORS,
    protectionQualities,
    ...(hexproofFrom === null ? {} : { hexproofFrom }),
    ...(spares.length === 0 ? {} : { protectionSpares: spares, protectionUnspared: unspared }),
    toxic,
  };
}

/**
 * Whether this permanent's combat damage is prevented, in either direction.
 *
 * Asked of the *creature*, not of the attack, because both cards in a fight ask it: an attacker
 * under a Fog deals none, and a blocker under the same Fog deals none back. One question, both
 * directions, which is also how the printed cards read.
 */
export function combatDamagePrevented(state: GameState, instance: CardInstance): boolean {
  const def = state.cardDefs[instance.defKey];
  const line = parseTypeLine(def?.typeLine);
  const creature = hasType(line, 'creature');
  return (state.effects ?? []).some(
    (effect) => effect.preventsCombatDamage === true
      && effectApplies(state, effect, instance, creature, line),
  );
}

/**
 * Whether an effect reaches this permanent (D738), its scope and filters read against the printed
 * type line, as `combatDamagePrevented` reads them. For the prevention flags `dealDamage` asks.
 */
export function effectReaches(state: GameState, effect: ContinuousEffect, instance: CardInstance): boolean {
  const line = parseTypeLine(state.cardDefs[instance.defKey]?.typeLine);
  return effectApplies(state, effect, instance, hasType(line, 'creature'), line);
}

/** Whether this permanent assigns no combat damage: see `ContinuousEffect.assignsNoCombatDamage`. */
export function assignsNoCombatDamage(state: GameState, instance: CardInstance): boolean {
  const def = state.cardDefs[instance.defKey];
  const line = parseTypeLine(def?.typeLine);
  const creature = hasType(line, 'creature');
  return (state.effects ?? []).some(
    (effect) => effect.assignsNoCombatDamage === true
      && effectApplies(state, effect, instance, creature, line),
  );
}

/**
 * Whether every ability this permanent had has been taken away — layer 6, "loses all abilities"
 * (CR 613.1f).
 *
 * Asked of a permanent rather than of an ability, because that is the shape of the effect: a Turn
 * to Frog does not remove one thing, it empties the text box. `characteristicsOf` has always
 * honoured it for *keywords* and for the statics that reach the layer system; this is the same
 * question for the two kinds of ability the layers never see — the triggers `raise` collects and
 * the activations `legalActions` offers. Without it a Frogged Blood Artist still drained on a
 * death and a Frogged Llanowar Elves still tapped for mana, which is a 1/1 with no abilities doing
 * two things its text box no longer says.
 *
 * No timestamp reading, unlike `grantedTriggersOn`, and that is a fact about printed abilities
 * rather than a simplification: a card's own text is there from the moment it is on the
 * battlefield, so every "loses all abilities" is later than it and takes it. Only a *granted*
 * ability can arrive after the Frog, which is why that function walks the list and this one does
 * not.
 */
/** The land types (CR 205.3i), which a land-type-setting effect replaces (D1246). */
const LAND_SUBTYPES: ReadonlySet<string> = new Set([
  'plains', 'island', 'swamp', 'mountain', 'forest', 'cave', 'cloud', 'desert', 'gate', 'lair',
  'locus', 'mine', 'planet', 'power-plant', 'sphere', 'tower', 'town', "urza's",
]);

/**
 * Whether an effect has set this land's land types (D1246, CR 305.7). Such a land has lost its
 * rules-text abilities, but the mana ability its new basic land type gives it still works.
 */
export function landTypesSet(state: GameState, instance: CardInstance): boolean {
  const def = state.cardDefs[instance.defKey];
  const line = parseTypeLine(def?.typeLine);
  const creature = hasType(line, 'creature');
  return (state.effects ?? []).some(
    (effect) => effect.setLandTypes !== undefined && !silenced(state, effect.source)
      && effectApplies(state, effect, instance, creature, line),
  );
}

/**
 * Painter's Servant (D1768): the colours a `paintsColour` effect adds to any object, in addition to
 * the ones it has. Added after layer 5's setting effects whatever their order: a "becomes red" with a
 * later timestamp should replace the painted colour on that permanent, and here it does not. An
 * effect whose source has lost its abilities (Humility) adds nothing.
 */
function paintedColours(state: GameState, colours: readonly Color[]): Color[] {
  const added = new Set<Color>();
  for (const effect of state.effects ?? []) {
    if (effect.paintsColour === undefined || colours.includes(effect.paintsColour) || added.has(effect.paintsColour)) continue;
    const source = state.instances[effect.source];
    if (source === undefined || source.zone !== 'battlefield' || allAbilitiesLost(state, source)) continue;
    added.add(effect.paintsColour);
  }
  if (added.size === 0) return [...colours];
  return (['W', 'U', 'B', 'R', 'G'] as Color[]).filter((c) => colours.includes(c) || added.has(c));
}

/**
 * Whether a card in a graveyard has lost its abilities to a Yixlid Jailer (D1771). Asked where a
 * card's own ability works from a graveyard: flashback, escape and the rest of its own casts from
 * there, activations from there, its graveyard triggers, dredge. Not folded into
 * `allAbilitiesLost`, which is also asked of a creature that has just died: a "dies" trigger looks
 * back at the creature on the battlefield (CR 603.10a) and still fires under the Jailer.
 */
export function graveyardSilenced(state: GameState, instance: CardInstance): boolean {
  if (instance.zone !== 'graveyard') return false;
  return (state.effects ?? []).some((effect) => {
    if (effect.graveyardsLoseAbilities !== true) return false;
    const source = state.instances[effect.source];
    return source !== undefined && source.zone === 'battlefield' && !allAbilitiesLost(state, source);
  });
}

export function allAbilitiesLost(state: GameState, instance: CardInstance): boolean {
  const def = state.cardDefs[instance.defKey];
  const line = parseTypeLine(def?.typeLine);
  const creature = hasType(line, 'creature');
  return (state.effects ?? []).some(
    (effect) => effect.losesAllAbilities === true
      && effectApplies(state, effect, instance, creature, line),
  );
}

/**
 * A triggered ability one permanent is currently handing another: whose card defines it, and which
 * of that card's `grantedTriggers` it is.
 *
 * The card **name** rather than the grantor's instance id, because this reference outlives the
 * grantor. An ability on the stack is independent of its source (CR 608.2), so a Tandem Lookout
 * killed while its draw trigger is waiting to resolve still draws the card — and by then the
 * effect is gone and the instance is in a graveyard. A name is the key `scriptFor` already uses,
 * and it is as serialisable as the rest of the state.
 */
export interface GrantedTriggerRef {
  readonly card: string;
  readonly index: number;
  /**
   * The grantor's **card key** as well as its name, so a *compiled* grantor can be looked up.
   *
   * The name was enough while `grantedTriggers` was a hand-written field only, and the collection
   * site's docblock said so in as many words — "the one field the oracle-text compiler never
   * emits". **D511 made that false**: an Aura or Equipment whose printed line grants a quoted
   * triggered ability now compiles, and `scriptFor(name)` is a lookup in the hand-written registry,
   * which has no entry for it. The grant was built, installed and then silently never fired, which
   * is #322's bug surviving in the one place that change did not reach.
   *
   * A key rather than the grantor's instance id, for the reason the name was chosen over one:
   * `state.cardDefs[key]` outlives the grantor, so a trigger already on the stack still resolves
   * after the Aura has gone. The name is kept beside it as the fallback for a hand-written card
   * whose key is not in `cardDefs`.
   */
  readonly defKey?: string;
  /**
   * A merged permanent's card's **own** ability (D1987, mutate): `index` is into that card's
   * `triggers` or `abilities`, not its granted tables. See `CardInstance.mergedKeys`.
   */
  readonly own?: true;
}

/**
 * How many triggered and activated abilities a card's script has (D1987), for the cards merged
 * under a permanent's top. Set by `automation`, which can read scripts; this module cannot.
 */
type AbilityCounts = (state: GameState, defKey: string) => { readonly triggers: number; readonly abilities: number };
let abilityCounts: AbilityCounts | undefined;
export function setAbilityCounts(fn: AbilityCounts): void {
  abilityCounts = fn;
}

/** The merged cards' own abilities (D1987), as references, before any effect's. */
function mergedRefs(state: GameState, instance: CardInstance, which: 'triggers' | 'abilities'): GrantedTriggerRef[] | null {
  if (instance.mergedKeys === undefined || instance.mergedKeys.length === 0 || abilityCounts === undefined) return null;
  const out: GrantedTriggerRef[] = [];
  for (const defKey of instance.mergedKeys) {
    const name = state.cardDefs[defKey]?.name;
    if (name === undefined) continue;
    const n = abilityCounts(state, defKey)[which];
    for (let index = 0; index < n; index++) out.push({ card: name, index, defKey, own: true });
  }
  return out.length === 0 ? null : out;
}

/**
 * Every triggered ability this permanent has been **given** by something else, in the order the
 * effects granting them were created.
 *
 * Its printed triggers are not here: those come off its own script, and this is the other half —
 * the one the engine had no machinery for at all, which is the gap the myriad docblock named and
 * the reason Blade of Selves had to be a keyword the combat code reads rather than an ability.
 *
 * **Layer 6, with the timestamps that layer needs** (CR 613.1f), which is the whole reason this
 * walks the list rather than filtering it: "loses all abilities" takes away what the creature has
 * *now* and leaves anything granted afterwards alone. A Turn to Frog cast on a paired Tandem
 * Lookout takes the draw trigger with it; pair the Frog with a Lookout afterwards and it draws
 * again. Same loop, same ordering argument, same `state.effects` creation order as the keyword
 * clearing in `characteristicsOf` — and deliberately the same shape, so the two cannot drift.
 *
 * A face-down permanent has no abilities at all (CR 707.2) and so can be handed none: an effect
 * pointed at one reaches a 2/2 with no text.
 */
/** The emblem's name (D1144): every seat the Ring has tempted has one, in the command zone. */
export const THE_RING = 'The Ring';

/**
 * A seat's Ring-bearer (D1144, CR 701.54c), or `null`: the creature it last chose, while that is
 * still a creature on the battlefield under its control. One that left, or changed control, has
 * stopped being the Ring-bearer, and choosing again is the only way to have one.
 */
export function ringBearerOf(state: GameState, seat: SeatIndex): string | null {
  const bearer = state.ring?.[String(seat)]?.bearer ?? null;
  if (bearer === null) return null;
  const inst = state.instances[bearer];
  return inst !== undefined && inst.zone === 'battlefield' && inst.zoneSeat === seat ? bearer : null;
}

/** How many of the Ring's four abilities a seat has (D1144): the times it was tempted, up to four. */
export function ringLevel(state: GameState, seat: SeatIndex): number {
  return Math.min(4, state.ring?.[String(seat)]?.tempted ?? 0);
}

export function grantedTriggersOn(
  state: GameState, instance: CardInstance,
): readonly GrantedTriggerRef[] {
  if (isFaceDownPermanent(instance)) return [];
  const def = state.cardDefs[instance.defKey];
  const line = parseTypeLine(def?.typeLine);
  const creature = hasType(line, 'creature');
  // A merged permanent's other cards' triggers (D1987), at the printed abilities' timestamp.
  let out: GrantedTriggerRef[] | null = mergedRefs(state, instance, 'triggers');
  for (const effect of state.effects ?? []) {
    if (effect.grants === undefined && effect.losesAllAbilities !== true) continue;
    if (!effectApplies(state, effect, instance, creature, line)) continue;
    if (effect.losesAllAbilities === true) {
      out = null;
      continue;
    }
    const grantor = state.instances[effect.encodedCard ?? effect.source];
    // Cipher (D936): only while the card is still exiled encoded on this creature.
    if (effect.encodedCard !== undefined
      && (grantor?.zone !== 'exile' || grantor.encodedOn?.id !== instance.id)) continue;
    const defKey = grantor?.defKey;
    const name = state.cardDefs[defKey ?? '']?.name;
    if (name === undefined) continue;
    for (const index of effect.grants ?? []) {
      (out ??= []).push({ card: name, index, ...(defKey === undefined ? {} : { defKey }) });
    }
  }
  return out ?? [];
}

/**
 * The **activated** abilities continuous effects are handing this permanent (CR 113.6).
 *
 * `grantedTriggersOn` with `grantsAbilities` read instead of `grants`, and deliberately a copy of
 * that function rather than a parameterised version of it: the two differ in one field name, and
 * the shared part — the scope test, the face-down guard, layer 6 clearing everything collected
 * before it — is four lines. A `which: 'triggers' | 'abilities'` parameter would have put a
 * discriminator in every caller to save those four.
 *
 * Returns `GrantedTriggerRef`s, the same shape, because the question each answers is identical:
 * *which card defines this, and at what index*. `StackObject.grantedBy` is typed with it and
 * carries either kind — which of the two arrays to read is decided by the object's `kind`, since
 * an activated object was pushed by `activate` and a triggered one by `fireTrigger`.
 */
export function grantedAbilitiesOn(
  state: GameState, instance: CardInstance,
): readonly GrantedTriggerRef[] {
  if (isFaceDownPermanent(instance)) return [];
  const def = state.cardDefs[instance.defKey];
  const line = parseTypeLine(def?.typeLine);
  const creature = hasType(line, 'creature');
  // And their activated abilities (D1987).
  let out: GrantedTriggerRef[] | null = mergedRefs(state, instance, 'abilities');
  for (const effect of state.effects ?? []) {
    if (effect.grantsAbilities === undefined && effect.losesAllAbilities !== true) continue;
    if (!effectApplies(state, effect, instance, creature, line)) continue;
    /*
      CR 613.1f: everything granted *before* this effect is gone, and later grants still land. And
      the effect's own grant (D1290): "is a colorless land with "{T}: Add {C}" and loses all other
      abilities" takes the rest away and leaves that one.
    */
    if (effect.losesAllAbilities === true) {
      out = null;
      if (effect.grantsAbilities === undefined) continue;
    }
    const grantor = state.instances[effect.source];
    const defKey = grantor?.defKey;
    const name = state.cardDefs[defKey ?? '']?.name;
    if (name === undefined) continue;
    for (const index of effect.grantsAbilities ?? []) {
      (out ??= []).push({ card: name, index, ...(defKey === undefined ? {} : { defKey }) });
    }
  }
  return out ?? [];
}

/**
 * Whether `target` has protection from anything `source` is (CR 702.16).
 *
 * One answer for all four of protection's rules — damage, equipping, blocking and targeting — so
 * that the four cannot disagree about what "red" means. `source` is an instance id: a permanent, or
 * a spell on the stack, whose id *is* its card instance. A source with no instance (a game rule, or
 * damage from nowhere) is colourless and so gets past protection, which is correct: protection is
 * from colours, not from everything.
 */
export function protectedFrom(state: GameState, targetId: string, source: string | null): boolean {
  if (source === null) return false;
  const target = state.instances[targetId];
  if (target === undefined) return false;
  const ch = characteristicsOf(state, target);
  return protectionApplies(state, ch.protectionFrom, source, ch.protectionQualities);
}

/**
 * The same question for a caller that already has the characteristics in hand.
 *
 * Which is every caller in a hot loop: target legality computes the characteristics for each
 * candidate, and `canBlock` for each blocker, so asking through `protectedFrom` would compute them
 * a second time per candidate — the one measurable part of which is that it is twice the work for
 * the same answer. The empty-list check first is what makes the whole rule free for the 152 cards
 * in the pool that have no protection, which is the case that matters.
 */
/**
 * The card whose cast is being checked (D1787), for "protection from spells that are one or more
 * colors". A spell's targets are chosen once the card is on the stack (CR 601.2a, 601.2c), but this
 * engine checks them, and offers them, while the card is still where it is cast from, and there
 * nothing tells a spell's source from an ability's: a Sokenzan's channel and a Bolt are both a
 * coloured card in a hand. `asSpellBeingCast` marks the card for the length of that one check.
 */
let spellBeingCast: string | null = null;
export function asSpellBeingCast<T>(id: string | undefined, read: () => T): T {
  if (id === undefined) return read();
  const prior = spellBeingCast;
  spellBeingCast = id;
  try {
    return read();
  } finally {
    spellBeingCast = prior;
  }
}

export function protectionApplies(
  state: GameState, protection: readonly Color[], source: string | null,
  /** The qualities that are not colours (D596), tested against the source's live characteristics. */
  qualities: readonly string[] = [],
): boolean {
  if ((protection.length === 0 && qualities.length === 0) || source === null) return false;
  const inst = state.instances[source];
  if (inst === undefined) return false;
  if (qualities.length > 0) {
    const from = characteristicsOf(state, inst);
    const hit = qualities.some((quality) => {
      if (quality === 'everything') return true;
      if (quality === 'multicolored') return from.colors.length > 1;
      if (quality === 'monocolored') return from.colors.length === 1;
      // Giver of Runes (D1813): protection from colorless, from a source with no colour.
      if (quality === 'colorless') return from.colors.length === 0;
      if (quality === 'colored-spell') return (inst.zone === 'stack' || source === spellBeingCast) && from.colors.length > 0;
      if (quality.startsWith('type:')) return hasType(from.typeLine, quality.slice(5));
      if (quality.startsWith('subtype:')) return hasSubtype(from.typeLine, quality.slice(8));
      if (quality.startsWith('super:')) {
        return from.typeLine.supertypes.some((s) => s.toLowerCase() === quality.slice(6));
      }
      return false;
    });
    if (hit) return true;
    if (protection.length === 0) return false;
  }
  /*
    The source's *current* colours, not its printed ones — which is what layer 5 is for and what
    this read got wrong until a card could change a colour. A creature made red is red to
    protection from red, and this is the only rule in the engine that asks.

    `characteristicsOf` rather than `printedColors` costs a characteristics computation per source,
    and it is behind the empty-protection check above: 152 of the cards in the pool have no
    protection at all, so for them nothing here runs. For the two that do, the right answer is
    worth the work.
  */
  return characteristicsOf(state, inst).colors.some((colour) => protection.includes(colour));
}

/** Convenience for the many places that only need to ask about one keyword. */
export function hasKeyword(state: GameState, instance: CardInstance, keyword: Keyword): boolean {
  return characteristicsOf(state, instance).keywords.has(keyword);
}

/**
 * Drops effects whose duration has run out, and those whose source has left the battlefield.
 *
 * `seat` is only read for `until-controllers-next-turn`, where the duration names a seat rather
 * than a moment: that effect ends on its own controller's turn and nobody else's, so the untap
 * step passes the seat whose turn has just begun. Leaving it out can never expire one, which is
 * what the end-of-turn and end-of-combat passes want.
 */
export function expireEffects(
  state: GameState, when: EffectDuration, seat?: SeatIndex,
): ContinuousEffect[] {
  return (state.effects ?? []).filter((effect) => {
    if (effect.duration === 'until-controllers-next-turn') {
      // Not on the turn it was made in: a goad cast in a player's own turn lasts until their
      // *next* one, and the untap it was created after has already gone by.
      const ends = when === 'until-controllers-next-turn'
        && effect.controller === seat && effect.createdTurn < state.turn;
      return !ends;
    }
    if (effect.duration === when) return false;
    // And one ending with the combat (D2124) ends with the turn at the latest.
    if (when === 'end-of-turn' && effect.duration === 'end-of-combat') return false;
    // One that works from a graveyard (D2211) only while its card is in one.
    if (effect.inGraveyard === true) return state.instances[effect.source]?.zone === 'graveyard';
    // A static effect only exists while its source is on the battlefield.
    if (effect.duration === 'permanent') {
      const source = state.instances[effect.source];
      // Phasing changes no zone (D733, CR 702.26d): the static waits for it, off (see `effectApplies`).
      return source !== undefined && (source.zone === 'battlefield' || source.zone === 'phased'
        // An emblem's statics work from the command zone, for the rest of the game (D734).
        || (source.zone === 'command' && source.emblem === true));
    }
    return true;
  });
}

/**
 * Whether a printed type line names a permanent type (CR 110.4): artifact, battle, creature,
 * enchantment, land or planeswalker. Only the types before the dash, so a "Kindred Instant — Elf"
 * is not one. What "permanent card" means to descend (D612).
 */
export function isPermanentCard(typeLine: string | undefined): boolean {
  const types = (typeLine ?? '').split(/[—–]/)[0] ?? '';
  return /\b(?:artifact|battle|creature|enchantment|land|planeswalker)\b/i.test(types);
}

/**
 * A card's colour identity (CR 903.4): its colours, and the colour of every mana symbol in its
 * mana cost and its rules text, on every face. Hybrid and Phyrexian symbols count for each colour
 * in them. Reminder text — anything in parentheses — is left out, as CR 903.4 says. A colour
 * indicator is covered by `colors`.
 */
export function colourIdentity(def: CardDef | undefined): readonly string[] {
  if (def === undefined) return [];
  const found = new Set<string>();
  const read = (card: CardDef): void => {
    for (const colour of card.colors ?? []) found.add(colour);
    const text = `${card.manaCost ?? ''} ${(card.oracleText ?? '').replace(/\([^)]*\)/g, '')}`;
    for (const symbol of text.match(/\{[^}]+\}/g) ?? []) {
      for (const colour of ['W', 'U', 'B', 'R', 'G']) if (symbol.toUpperCase().includes(colour)) found.add(colour);
    }
  };
  read(def);
  for (const face of def.faces?.cards ?? []) read(face);
  return ['W', 'U', 'B', 'R', 'G'].filter((colour) => found.has(colour));
}

/**
 * The combined colour identity of every commander `seat` owns, wherever it is (CR 903.4). Empty when
 * the seat has none — a Command Tower in a game without commanders makes no mana (CR 903.4f).
 */
export function commanderIdentity(state: GameState, seat: SeatIndex): readonly string[] {
  const found = new Set<string>();
  for (const inst of Object.values(state.instances)) {
    if (!inst.isCommander || inst.owner !== seat) continue;
    for (const colour of colourIdentity(state.cardDefs[inst.defKey])) found.add(colour);
  }
  return ['W', 'U', 'B', 'R', 'G'].filter((colour) => found.has(colour));
}
