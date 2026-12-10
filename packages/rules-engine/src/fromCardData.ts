/**
 * A card built from its printed data, for the cards whose rules their data already is.
 *
 * ## The problem this is the first half of
 *
 * The engine knows 348 cards by hand, out of roughly thirty thousand legal in Commander. A pasted
 * list is matched against that pool and every miss becomes **cardboard** — a name and nothing else,
 * moved by hand (see `customDeck.ts`). That is the right answer for a card whose rules are a
 * paragraph of English. It is a waste for a Grizzly Bears.
 *
 * Because some cards carry no rules beyond what the data already says:
 *
 * - A **basic land** taps for its colour because of its subtype (CR 305.6). Nothing is written on
 *   a Forest at all; the reminder text in brackets is a reminder.
 * - A **vanilla creature** is a body. `2/2` is the whole card.
 * - A creature whose text is **only keywords** the engine already implements is a body with those
 *   keywords, and the engine can already read them: `printedKeywords` exists precisely so an
 *   unscripted card still flies.
 *
 * A probe written before this module settled what actually happens today, and two of its three
 * findings are why this file exists at all:
 *
 * 1. An unscripted vanilla creature **already works**. Cast, resolved, 2/2 on the battlefield,
 *    attacking the next turn, with no script and no change anywhere.
 * 2. An unscripted creature whose text is `Flying, vigilance` **already has both keywords**.
 * 3. An unscripted land **produces no mana whatsoever** — `manaSources` returned `[]` and the
 *    potential pool was all zeros, with `{T}: Add {G}.` printed on the card. The engine reads mana
 *    abilities off the script and nowhere else.
 *
 * So the gap is not the creatures. It is that a deck of data-derived cards cannot cast any of them,
 * because its lands do nothing. The mana ability is the one thing that has to be *built*, and it is
 * also the one thing the data states exactly. Hence this module.
 *
 * ## Parse the text; `produced_mana` is the cross-check, not the source
 *
 * Scryfall's `produced_mana` says **which** colours a permanent can make. It does not say how many,
 * at what cost, or how often. A Sol Ring produces `["C"]` and taps for **two**. Deriving one mana
 * from that field would ship a card that is wrong in the direction that loses games.
 *
 * So the ability is read from the oracle text, matched against a deliberately small set of printed
 * shapes, and `produced_mana` is then compared against what the parse produced. **A disagreement is
 * a rejection, not a merge.** If Scryfall says a card makes green and the text this module can read
 * does not mention green, this module does not understand the card.
 *
 * The Sol Ring is also why the *text* may state a quantity the field cannot: `{T}: Add {C}{C}.` is
 * read as two mana, because that is what it says. See `parseManaLine`, which corrects the first
 * draft's over-reading of this very paragraph.
 *
 * ## Mana that is not a land
 *
 * The same parse, on the same two shapes, wherever the ability is printed. A Llanowar Elves and a
 * Hagra Broodpit print the same line, and `manaSources` walks a permanent's abilities without
 * caring what type it is — so a mana dork is a body plus that ability (`mana-creature`) and a mana
 * rock is that ability on its own (`mana-source`). Both matter out of proportion to their share of
 * this project's own card pool, which holds one rock and two dorks: a real Commander list runs five
 * to fifteen of them, and a deck whose rocks are cardboard is a deck that cannot keep its curve.
 *
 * A creature is still a creature about it — it cannot be tapped the turn it arrives (CR 302.6) —
 * and that is the engine's rule, not anything this module does.
 *
 * ## Everything it will not do, and why that list is long on purpose
 *
 * This is a conservative classifier whose failure mode is "that card stays cardboard", which the
 * table already handles. The other failure mode — a card that looks automated and plays wrong — is
 * the one worth being afraid of, and it is the reason for every rejection below. Each one carries
 * its reason as text, because a count of what was rejected is useless for deciding what to script
 * next and a list of reasons is exactly the input for that.
 *
 * Notably refused:
 *
 * - **`*` or `X` in power, toughness or loyalty.** The probe is unambiguous here: a `*`/`*` creature
 *   cast with no script went straight to the graveyard, which is *correct* — its size comes from a
 *   characteristic-defining ability nobody can read, so it is a 0/0 and dies to CR 704.5f. A card
 *   that reliably dies on arrival is worse than a card you move by hand.
 * - **Any multi-face layout** (`split`, `adventure`, `modal_dfc`, `transform`, `flip`). Each has its
 *   own casting rules and the engine models them through `CardDef.faces`; a half-built one would be
 *   a card missing a mode.
 * - **Instants, sorceries, planeswalkers, and anything else whose text is its rules.** Their text is
 *   the card.
 * - **Any permanent with text this module cannot account for in full.** Not "mostly readable" — the
 *   leftover line is quoted in the rejection, so an unhandled shape is a finding rather than a
 *   silent approximation.
 */
import type { CardDef } from './cards.js';
import {
  characteristicsOf, commanderIdentity, devotionTo, hasSubtype, isCreatureType, parseTypeLine, hasType,
  printedKeywords, shortName, SELF_TYPE_WORDS, LIST_TRIGGER_PART,
} from './characteristics.js';
import { zoneKey } from './cards.js';
import type { GameState, SeatIndex } from './types.js';
import { dealDamage, drawLater, freezeNextUntap, gainLife, opponentsOf } from './effects.js';
import { scriptForCard } from './derive.js';
import type { AbilityDef, CardScript, SpendRestriction } from './scriptTypes.js';
import { spendBan, spendRestriction } from './spending.js';
import { manaCountHook } from './manaCountHook.js';
import type { Color, ManaType } from './mana.js';

/**
 * A card row as the importer writes it, loosely typed because it crosses a database boundary.
 *
 * JSON columns arrive as strings (`scryfall_cards` stores them as TEXT — see migration 0015's
 * note), so every list field accepts either a parsed array or the string holding one. A caller
 * reading straight from Postgres should not have to normalise first, because a caller that has to
 * normalise first is a caller that will forget.
 */
export interface CardDataRow {
  readonly name?: string | null;
  readonly type_line?: string | null;
  readonly oracle_text?: string | null;
  readonly mana_cost?: string | null;
  readonly cmc?: number | string | null;
  readonly colors?: readonly string[] | string | null;
  readonly color_identity?: readonly string[] | string | null;
  readonly keywords?: readonly string[] | string | null;
  readonly power?: string | null;
  readonly toughness?: string | null;
  readonly loyalty?: string | null;
  readonly layout?: string | null;
  readonly produced_mana?: readonly string[] | string | null;
  readonly image_uri?: string | null;
  readonly id?: string | null;
  readonly oracle_id?: string | null;
  /**
   * Every face of a multi-face card, the first included, in Scryfall's shape (D591). Scryfall's
   * bulk file writes it, the Forge converter writes it, and the database keeps it as JSON text —
   * so it is read from either an array or the string. See `compile.ts` for what is done with it.
   */
  readonly card_faces?: readonly CardFaceRow[] | string | null;
}

/** One face of a multi-face card, as `CardDataRow.card_faces` lists it. */
export interface CardFaceRow {
  readonly name?: string | null;
  readonly mana_cost?: string | null;
  readonly type_line?: string | null;
  readonly oracle_text?: string | null;
  readonly colors?: readonly string[] | null;
  readonly power?: string | null;
  readonly toughness?: string | null;
  readonly loyalty?: string | null;
}

/** Which shape of card the data turned out to be. Reported so a caller can say what it got. */
export type DerivedKind =
  /** A land with a basic land subtype: its mana ability is intrinsic (CR 305.6). */
  | 'basic-land'
  /** A land or artifact whose printed mana ability this module could read in full. */
  | 'mana-source'
  /** A creature that is a body *and* a mana source: a mana dork. */
  | 'mana-creature'
  /** A creature with no text at all. */
  | 'vanilla-creature'
  /** A creature whose text is only keywords the engine implements. */
  | 'keyword-creature'
  /**
   * A creature whose text is keywords, at least one of which carries a cost — morph, megamorph or
   * echo. See `keywordWithCost`, which also says where the line is drawn and why.
   */
  | 'costed-keyword-creature'
  /** A noncreature permanent with no text at all. Rare, and harmless. */
  | 'blank-permanent';

export type Derivation =
  | {
    readonly ok: true;
    readonly kind: DerivedKind;
    readonly def: CardDef;
    /** The script the card needs, or undefined when its data alone is enough. */
    readonly script?: CardScript;
  }
  | { readonly ok: false; readonly why: string };

/** The basic land types and what each one taps for (CR 305.6). */
const BASIC_LAND_MANA: Readonly<Record<string, ManaType>> = {
  plains: 'W', island: 'U', swamp: 'B', mountain: 'R', forest: 'G', wastes: 'C',
};

/**
 * The mana abilities a land's basic land types give it, printed nowhere (CR 305.6) — one `{T}: Add`
 * per type, in type-line order (D587).
 *
 * `cardFromData` folds these into the abilities it reads off a whole card. The line-by-line
 * compiler needs them too, for a typed land with a line `cardFromData` cannot take: until D587 a
 * Blood Crypt or a Canopy Vista whose enters-tapped clause went unread compiled to a land with no
 * mana ability at all, because its only mana is the kind nothing prints.
 */
export function intrinsicManaAbilities(subtypes: readonly string[]): readonly AbilityDef[] {
  const kinds = [...new Set(subtypes
    .map((s) => BASIC_LAND_MANA[s.toLowerCase()])
    .filter((t): t is ManaType => t !== undefined && t !== 'C'))];
  return kinds.map((t) => ({ cost: { tap: true }, description: `{T}: Add {${t}}.`, produces: [t] }));
}

/** The abilities that read "a land an opponent controls could produce" (D681). */
const READS_OPPONENT_LANDS = new WeakSet<AbilityDef>();
/** The abilities that read "a land you control could produce" (D1085). */
const READS_OWN_LANDS = new WeakSet<AbilityDef>();
/**
 * The printed colours of the cards in exile imprinted on this permanent (D717,
 * `CardInstance.imprintedOn`): Chrome Mox's "any of the exiled card's colors". Only an imprint
 * made by the permanent as it is now counts, so a Mox that left and came back has none
 * (CR 400.7). A colourless card gives nothing.
 */
export function imprintedColours(state: GameState, source: string): ReadonlySet<ManaType> {
  const out = new Set<ManaType>();
  const seq = state.instances[source]?.objectSeq ?? 0;
  for (const id of Object.keys(state.instances)) {
    const inst = state.instances[id]!;
    if (inst.zone !== 'exile' || inst.imprintedOn?.id !== source || inst.imprintedOn.seq !== seq) continue;
    for (const colour of state.cardDefs[inst.defKey]?.colors ?? []) out.add(colour as ManaType);
  }
  return out;
}

/**
 * The colours among the legendary permanents this seat controls (D1086): Mox Amber's "legendary
 * creatures and planeswalkers", Plaza of Heroes' "legendary permanents". Live characteristics, so a
 * permanent an effect has made legendary, or recoloured, counts as it is now. Colourless is not a
 * colour, so a legendary artifact alone (Mox Amber itself) gives nothing.
 */
export function legendaryColours(
  state: GameState, seat: SeatIndex, among: 'creatures-planeswalkers' | 'permanents',
): ReadonlySet<ManaType> {
  const out = new Set<ManaType>();
  for (const id of state.zones[zoneKey(seat, 'battlefield')] ?? []) {
    const inst = state.instances[id];
    if (inst === undefined) continue;
    const ch = characteristicsOf(state, inst);
    if (!ch.typeLine.supertypes.some((t) => t.toLowerCase() === 'legendary')) continue;
    if (among === 'creatures-planeswalkers' && !ch.isCreature
      && !ch.typeLine.types.some((t) => t.toLowerCase() === 'planeswalker')) continue;
    for (const colour of ch.colors) out.add(colour);
  }
  return out;
}

const OPPONENT_LAND_COLOURS = new WeakMap<GameState, Map<SeatIndex, Set<ManaType>>>();

/**
 * The colours the lands this seat's opponents control could produce (D681): Fellwar Stone and
 * Exotic Orchard. Tapped or not, the question is what the land's mana abilities could make
 * (CR 106.7). A land's own colour restriction still holds (an opponent's Command Tower makes only
 * its controller's identity colours), and an ability of the same kind is ignored, so two Exotic
 * Orchards facing each other make nothing (CR 106.7). Colourless is not a colour.
 */
export function opponentLandColours(state: GameState, seat: SeatIndex): ReadonlySet<ManaType> {
  // Asked once per colour per source each time mana is counted; a state never changes, so keep it.
  let bySeat = OPPONENT_LAND_COLOURS.get(state);
  if (bySeat === undefined) OPPONENT_LAND_COLOURS.set(state, bySeat = new Map());
  const known = bySeat.get(seat);
  if (known !== undefined) return known;
  const out = new Set<ManaType>();
  bySeat.set(seat, out);
  for (const other of opponentsOf(state, seat)) landManaInto(state, other, READS_OPPONENT_LANDS, out);
  out.delete('C');
  return out;
}

/**
 * Every type of mana the lands `seat` controls could produce, added to `out`: the question both
 * `opponentLandColours` and `ownLandTypes` ask, of different seats. An ability in `sameKind` is
 * skipped (CR 106.7), which is also what keeps two such lands from asking each other forever.
 */
function landManaInto(state: GameState, seat: SeatIndex, sameKind: WeakSet<AbilityDef>, out: Set<ManaType>): void {
  for (const id of state.zones[zoneKey(seat, 'battlefield')] ?? []) {
    const inst = state.instances[id];
    if (inst === undefined) continue;
    const ch = characteristicsOf(state, inst);
    if (!ch.isLand) continue;
    const abilities = [
      ...(scriptForCard(state.cardDefs[inst.defKey])?.abilities ?? []),
      ...intrinsicManaAbilities(ch.typeLine.subtypes),
    ];
    for (const ability of abilities) {
      if (ability.produces === undefined || sameKind.has(ability)) continue;
      if (ability.activateOnlyIf !== undefined && !ability.activateOnlyIf(state, id, seat)) continue;
      for (const t of ability.produces) out.add(t);
    }
  }
}

const OWN_LAND_TYPES = new WeakMap<GameState, Map<SeatIndex, Set<ManaType>>>();

/**
 * The types of mana the lands this seat controls could produce (D1085): Reflecting Pool, Naga
 * Vitalist, Incubation Druid, Horizon of Progress, and Harvester Druid's colour-only version. The
 * same question `opponentLandColours` asks, of your own side, and colourless is a type, so a Wastes
 * gives a Reflecting Pool {C}. Its own ability and any other of its kind are ignored, so a
 * Reflecting Pool beside nothing but another Reflecting Pool makes nothing (CR 106.7). An Exotic
 * Orchard of yours counts for what it could make, which is the opponents' colours.
 */
export function ownLandTypes(state: GameState, seat: SeatIndex): ReadonlySet<ManaType> {
  let bySeat = OWN_LAND_TYPES.get(state);
  if (bySeat === undefined) OWN_LAND_TYPES.set(state, bySeat = new Map());
  const known = bySeat.get(seat);
  if (known !== undefined) return known;
  const out = new Set<ManaType>();
  bySeat.set(seat, out);
  landManaInto(state, seat, READS_OWN_LANDS, out);
  return out;
}

const MANA_SYMBOLS: Readonly<Record<string, ManaType>> = {
  W: 'W', U: 'U', B: 'B', R: 'R', G: 'G', C: 'C',
};

/** A list column, from either a parsed array or the JSON string the database holds. */
function list(value: readonly string[] | string | null | undefined): string[] {
  if (Array.isArray(value)) return value.map((v) => String(v));
  if (typeof value !== 'string') return [];
  const text = value.trim();
  if (text === '') return [];
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.map((v) => String(v)) : [];
  } catch {
    return [];
  }
}

/**
 * Oracle text split into the lines that are rules.
 *
 * Reminder text in brackets is dropped, which is what makes a basic land's `({T}: Add {G}.)`
 * correctly read as a card with no written abilities rather than as a card with one. The space in
 * front of a bracket goes with it (D2023): "you get {E} (an energy counter), …" is "you get {E}, …",
 * not "{E} , …", and a bracket in mid-sentence leaves one space, not two.
 */
function rulesLines(oracleText: string | null | undefined): string[] {
  return (oracleText ?? '')
    .split('\n')
    .map((line) => line.replace(/\s*\([^)]*\)/g, '').trim())
    .filter((line) => line.length > 0);
}

/** Whether a line is this card saying it arrives tapped. The name is allowed to vary. */
function isEntersTappedLine(line: string, name: string): boolean {
  /*
    Compared as text rather than with a regex built from the card's name, which is the kind of
    construction that goes wrong quietly: a name with a comma, an apostrophe or a hyphen in it —
    which is most legendary creatures — would need escaping, and an unescaped one matches the wrong
    thing instead of nothing. So the name is stripped off the front by length and the remainder is
    matched against the two printed wordings.
  */
  const self = line
    .replace(/^this (land|permanent|artifact|creature|enchantment)\b/i, name)
    .replace(/^~/, name)
    .trim();
  if (!self.toLowerCase().startsWith(name.toLowerCase())) return false;
  const rest = self.slice(name.length).trim().toLowerCase();
  return rest === 'enters tapped.' || rest === 'enters the battlefield tapped.';
}

/**
 * What a `{T}: Add …` line makes: a **choice** of one mana from a list, or a **sum** of several.
 *
 * The distinction is the whole reason this is a shape rather than a list of colours, and it is the
 * difference between a Guildgate and a Sol Ring. `manaSources` collapses several free tap-for-mana
 * abilities on one permanent into a single source that makes *one of* their colours, so a choice is
 * built as one ability per option and a sum is built as one ability producing several.
 */
interface ManaLine {
  /**
   * `runs` (D665) is a choice whose answers are several mana each — the filter lands' "Add {U}{U},
   * {U}{R}, or {R}{R}" — read only by the line reader, one ability per run, never folded.
   */
  readonly mode: 'choice' | 'sum' | 'runs';
  readonly runs?: readonly (readonly ManaType[])[];
  /**
   * A count for each run (D713): Nykthos's "Choose a color. Add an amount of mana of that color
   * equal to your devotion to that color" is five runs of one symbol, each made as many times as
   * the devotion to its own colour.
   */
  readonly perRun?: readonly ManaPer[];
  readonly produces: readonly ManaType[];
  /**
   * A combination (D2250): `produces` is the palette, `per` the count, and each mana's colour is
   * chosen as it is made. `combinationWords` is the printed amount and palette, for the description.
   */
  readonly combination?: true;
  readonly combinationWords?: string;
  /**
   * "Add {G} **for each creature you control**" (D662): how many times `produces` is made, and the
   * printed phrase for the description. See `AbilityDef.producesTimes`.
   */
  readonly per?: ManaPer;
  /** What the ability costs, parsed from the text before the colon. */
  readonly cost: ManaAbilityCost;
  /**
   * The cost **exactly as printed** — `{T}`, `{T}, Pay 1 life`, `{T}, Sacrifice Lotus Petal`.
   *
   * Carried rather than rebuilt so the derived ability's `description` reads as the card does. It
   * also makes the comparison against a hand-written twin exact rather than approximate: the pool's
   * Lotus Petal describes its ability as `{T}, Sacrifice Lotus Petal: Add {W}.`, and a reconstructed
   * label would have had to guess between the card's name and `this artifact` — both of which are
   * printed, on different printings of the same card.
   */
  readonly printed: string;
  /**
   * The damage the ability deals its own controller as it resolves — a pain land's second sentence.
   *
   * **Three different rules wear almost the same words, and this is the third.** The pool has the
   * other two and its own comment draws the line: *City of Brass* **triggers** ("Whenever City of
   * Brass becomes tapped, it deals 1 damage to you"), so the damage uses the stack and can be
   * responded to; *Mana Confluence* **costs** ("{T}, Pay 1 life"), so a player on one life is never
   * offered the mana at all, because a cost you cannot pay is not a cost you may choose to pay
   * (CR 118.4).
   *
   * A pain land does neither. `{T}: Add {W} or {U}. Adarkar Wastes deals 1 damage to you.` is one
   * mana ability whose **effect** includes the damage, so it resolves immediately without using the
   * stack (CR 605.3a), nobody gets a window, and a player on one life may tap it and die. Reading
   * it as either of the other two would be a card that plays differently from its text (D362): as a
   * cost it would refuse the player who wants to kill themselves for the mana, and as a trigger it
   * would hand the table a response window Magic does not give them.
   *
   * 34 printed lines on 37 legal cards — the painlands, the Tempest filter lands, Ancient Tomb and
   * Grim Monolith's family (D497).
   */
  readonly damage?: number;
  /**
   * "~ doesn't untap during your next untap step" (D920): the other effect a mana line prints after
   * its mana, on ten legal lands (the Ice Age and Alliances depletion-free duals and their kin). Part
   * of the same mana ability's effect, as the pain land's damage is (CR 605.3a), so it happens as
   * the mana is made and nobody can respond in between. `CardInstance.frozen`.
   */
  readonly freezes?: true;
  /**
   * "You gain N life" after the mana (D1083): The Great Henge's "{T}: Add {G}{G}. You gain 2 life."
   * Part of the mana ability's effect, as a pain land's damage is (CR 605.3a): no stack, no window.
   */
  readonly gains?: number;
  /**
   * "Activate only if …" after the mana (D921): the Verges ("you control a Swamp or a Mountain"), the
   * Tainted lands ("you control a Swamp"), and the Dominaria lands ("this land entered this turn or
   * if you control a basic land"). The ability is not offered, and the auto-tapper cannot use it,
   * while the condition is false. See `manaCondition`.
   */
  readonly onlyIf?: (state: GameState, source: string, controller: SeatIndex) => boolean;
  /** The condition's sentence as printed, for the ability's own `description`. */
  readonly onlyIfWords?: string;
  /**
   * "Spend this mana only to …" — the other second sentence a mana line prints (D595). See
   * `AbilityDef.spendOnly` and `spending.ts`.
   */
  readonly spendOnly?: SpendRestriction;
  /**
   * "…in your commander's color identity" (D617): each colour's ability is offered only while that
   * colour is in the identity of the controller's commanders (CR 903.4), and none in a game
   * without one (CR 903.4f).
   */
  readonly identity?: true;
  /**
   * "…one mana of any color that a land an opponent controls could produce" (D681): Fellwar Stone
   * and Exotic Orchard. Each colour's ability is offered only while some opponent controls a land
   * that could make that colour. See `opponentLandColours`.
   */
  readonly opponentLands?: true;
  /**
   * "…one mana of any type (or color) that a land you control could produce" (D1085): Reflecting
   * Pool and its kin. Each type's ability is offered only while a land you control could make it.
   * See `ownLandTypes`.
   */
  readonly ownLands?: true;
  /**
   * "…one mana of any color among legendary creatures and planeswalkers / legendary permanents you
   * control" (D1086): Mox Amber, Plaza of Heroes. See `legendaryColours`.
   */
  readonly legendaryAmong?: 'creatures-planeswalkers' | 'permanents';
  /**
   * "…one mana of the chosen color" (D642): each colour's ability is offered only while that is the
   * colour the permanent chose as it entered (`CardInstance.chosen`). `fixed` is the colour printed
   * beside it — a Thriving land's "Add {G} or one mana of the chosen color" — which is always on.
   */
  readonly chosen?: { readonly fixed?: ManaType };
  /**
   * "…one mana of any of the exiled card's colors" (D717): Chrome Mox. Each colour's ability is
   * offered only while the card this permanent imprinted is that colour. See `imprintedColours`.
   */
  readonly imprinted?: true;
}

/** A mana ability's cost, in the fields the engine's `AbilityCost` already has for them. */
interface ManaAbilityCost {
  /** False only for a cost that is nothing but tapping other permanents (Birchlore Rangers, D645). */
  readonly tap: boolean;
  /**
   * Mana paid before the tap (D665): "{2}, {T}: Add {B} for each Swamp you control" (Cabal Coffers),
   * "{U/R}, {T}: Add {U}{U}, {U}{R}, or {R}{R}" (the filter lands). The engine pays it the way it
   * pays any ability's mana; `manaSources` does not offer such an ability for automatic payment,
   * so it is pressed by the player.
   */
  readonly mana?: string;
  readonly life?: number;
  readonly sacrificeSelf?: true;
  /** "{T}, Tap an untapped creature you control: Add …" (D645) — Holdout Settlement, Loam Dryad. */
  readonly tapUntapped?: NonNullable<AbilityDef['cost']['tapUntapped']>;
}

const COST_COUNTS: Readonly<Record<string, number>> = { an: 1, a: 1, one: 1, another: 1, two: 2, three: 3, four: 4, five: 5 };

/**
 * "Tap an untapped creature you control", "Tap two untapped artifacts you control", "Tap an
 * untapped Ally / Gate you control", "Tap two untapped artifacts and/or creatures you control",
 * "Tap another untapped creature you control" — the `tapUntapped` cost (D610, widened in D645), or
 * `null`. Shared by the mana-line parser here and the activated-ability reader in `scripts.ts`.
 */
export function tapOthersCost(component: string): NonNullable<AbilityDef['cost']['tapUntapped']> | null {
  // Up to ten (D1413): Lathril's "Tap ten untapped Elves you control", Gilt-Leaf Archdruid's seven Druids.
  // And "two / three other untapped creatures" (D2101, Voyager Glidecar): never the source itself.
  const m = /^Tap (an|one|another|two|three|four|five|six|seven|eight|nine|ten|X)( other)? untapped (.+?) you control$/.exec(component.trim());
  if (m === null) return null;
  if (m[2] !== undefined && /^(?:an|one|another)$/i.test(m[1]!)) return null;
  // "Tap X untapped …" (D2106): the ability's X. See `AbilityCost.tapUntapped.x`.
  const isX = m[1] === 'X';
  // Only here: the other cost readers that share `COST_COUNTS` print nothing past five.
  const count = isX ? 0 : COST_COUNTS[m[1]!.toLowerCase()] ?? ({ six: 6, seven: 7, eight: 8, nine: 9, ten: 10 } as Record<string, number>)[m[1]!.toLowerCase()];
  if (count === undefined) return null;
  const other = { ...(m[1]!.toLowerCase() === 'another' || m[2] !== undefined ? { other: true as const } : {}), ...(isX ? { x: true as const } : {}) };
  const word = m[3]!;
  /*
    D1931: "permanent", "tokens", "nontoken artifacts", "artifact creatures", "red creatures", "lands",
    "snow lands". See `AbilityCost.tapUntapped`.
  */
  const COLOURS_BY_WORD: Readonly<Record<string, 'W' | 'U' | 'B' | 'R' | 'G'>> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
  if (/^permanents?$/.test(word)) return { count, kind: 'permanent', ...other };
  if (/^tokens?$/.test(word)) return { count, kind: 'permanent', token: true, ...other };
  if (/^nontoken artifacts?$/.test(word)) return { count, kind: 'artifact', nontoken: true, ...other };
  if (/^nontoken creatures?$/.test(word)) return { count, kind: 'creature', nontoken: true, ...other };
  // D1995: Leyline Dowser's and Relic of Legends's "an untapped legendary creature you control".
  if (/^legendary creatures?$/.test(word)) return { count, kind: 'creature', legendary: true, ...other };
  if (/^artifact creatures?$/.test(word)) return { count, kind: 'creature', alsoArtifact: true, ...other };
  if (/^lands?$/.test(word)) return { count, kind: 'land', ...other };
  if (/^snow lands?$/.test(word)) return { count, kind: 'land', snow: true, ...other };
  const coloured = /^(white|blue|black|red|green) creatures?$/.exec(word);
  if (coloured !== null) return { count, kind: 'creature', colour: COLOURS_BY_WORD[coloured[1]!]!, ...other };
  if (/^creatures?$/.test(word)) return { count, kind: 'creature', ...other };
  if (/^artifacts?$/.test(word)) return { count, kind: 'artifact', ...other };
  if (/^artifacts? (?:and\/or|or) creatures?$/.test(word)) return { count, kind: 'artifact-or-creature', ...other };
  if (!/^[A-Z][A-Za-z'-]*$/.test(word)) return null;
  // The plural back to the subtype: "Elves", "Wolves", "Faeries", "Allies", "Gates".
  const singulars = [word, word.replace(/s$/, ''), word.replace(/es$/, ''), word.replace(/ves$/, 'f'), word.replace(/ies$/, 'y')];
  const creature = singulars.find((s) => isCreatureType(s));
  if (creature !== undefined) return { count, kind: 'creature', subtype: creature, ...other };
  // A noncreature subtype a permanent can carry: Gate, Desert, Equipment, Vehicle, Food.
  const noncreature = singulars.find((s) => ['Gate', 'Desert', 'Equipment', 'Vehicle', 'Food', 'Treasure', 'Clue'].includes(s));
  if (noncreature !== undefined) return { count, kind: 'permanent', subtype: noncreature, ...other };
  // A basic land type (D2027): Hecatomb's "Tap an untapped Swamp you control".
  const basicType = singulars.find((s) => ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'].includes(s));
  if (basicType !== undefined) return { count, kind: 'land', subtype: basicType, ...other };
  return null;
}

/** `one mana of any color`, in both spellings this project has in its own card pool. */
const ANY_COLOUR = /^one\s+mana\s+of\s+any\s+colou?r$/i;

/** The five colours, in the printed order, for `Add one mana of any color`. */
const COLOURS: readonly ManaType[] = ['W', 'U', 'B', 'R', 'G'];

/**
 * The extra clause in a mana ability's cost, in the two printed forms the engine already models.
 *
 * `{T}` alone is the common case and needs nothing. Beyond it:
 *
 *  - `Pay 1 life` — a pain land. `ManaSource.life` exists for exactly this and is carried through
 *    to whoever taps the source, so the solver knows what to charge.
 *  - `Sacrifice <this card>` — a Lotus Petal or a Treasure: one mana, once, and then it is gone.
 *    `sacrificeSelf` is the engine's field and `manaSources` already queues a consumed source
 *    behind the free ones.
 *
 * The self-reference is compared as text rather than against a regex built from the card's name,
 * for the reason `isEntersTappedLine` gives: most legendary names contain a comma or an apostrophe,
 * and an unescaped one matches the wrong thing rather than nothing. Both printed spellings are
 * accepted, because the same card prints each on different printings.
 */
function parseCostClause(clause: string, name: string): ManaAbilityCost | null {
  const others = tapOthersCost(clause);
  if (others !== null) return { tap: true, tapUntapped: others };
  const life = /^Pay\s+(\d+)\s+life$/i.exec(clause);
  if (life !== null) {
    const amount = Number(life[1]);
    return amount > 0 ? { tap: true, life: amount } : null;
  }
  const sacrifice = /^Sacrifice\s+(.+)$/i.exec(clause);
  if (sacrifice === null) return null;
  const what = sacrifice[1]!.trim().toLowerCase();
  const self = what === name.toLowerCase()
    || /^this (artifact|permanent|land|creature|enchantment|token)$/.test(what);
  /*
    `Sacrifice a creature` is a cost this module must not read: it is a choice of which creature,
    made when the ability is activated, and nothing here models that. Only the card sacrificing
    itself is accepted.
  */
  return self ? { tap: true, sacrificeSelf: true } : null;
}

/** Two parsed costs that the engine would treat as the same cost. */
function sameCost(a: ManaAbilityCost, b: ManaAbilityCost): boolean {
  return (a.life ?? 0) === (b.life ?? 0)
    && (a.mana ?? '') === (b.mana ?? '')
    && (a.sacrificeSelf ?? false) === (b.sacrificeSelf ?? false)
    && JSON.stringify(a.tapUntapped ?? null) === JSON.stringify(b.tapUntapped ?? null);
}

/**
 * The mana a `{T}: Add …` line makes, or null when this module cannot read the line.
 *
 * Deliberately narrow. Four shapes of mana are accepted and nothing else:
 *
 *  - `{T}: Add {G}.` — one symbol, one mana.
 *  - `{T}: Add {W}, {U}, {B}, {R}, or {G}.` — a choice of one, however many options are listed,
 *    including the two-option `{T}: Add {G} or {W}.` a dual land prints.
 *  - `{T}: Add {C}{C}.` — several symbols in one run, which is a **sum**: a Sol Ring makes two.
 *  - `{T}: Add one mana of any color.` — the Birds of Paradise line, a choice of all five.
 *
 * ## The Sol Ring reasoning, corrected
 *
 * The first draft of this function refused every line adding more than one mana, and said so by
 * naming "the Sol Ring case named in this file's header". That was the wrong read of its own
 * header. The header's objection is to deriving an ability from **`produced_mana`**, which says
 * *which* colours a permanent makes and not how many — and a Sol Ring is the example *because*
 * `["C"]` would have produced a card that taps for one when the card taps for two.
 *
 * That is an argument about the field, and this function does not read the field. `{T}: Add {C}{C}.`
 * states the quantity exactly, in the text, and the engine has carried `produces: ['C', 'C']` since
 * the mana solver was written — the hand-written Sol Ring in the pool is exactly that one line. So
 * the sum is as exact as the single symbol, and refusing it was an over-reading of a good rule.
 * `produced_mana` remains the cross-check, where a set comparison is all it can honestly support.
 *
 * ## What is still refused, and why each one is a card and not an oversight
 *
 * A cost this module cannot read is still a refusal — an energy counter, a mana payment, a
 * sacrifice of something other than the card itself, a counter removed. The cost is part of the
 * card, and the two clauses `parseCostClause` does read are there because the engine already has a
 * field for each: a pain land's life and a Lotus Petal's own body. Mind Stone's second ability
 * (`{1}, {T}, Sacrifice Mind Stone: Draw a card.`) is refused for a different reason entirely — it
 * is not a mana ability at all, and half of that card is not the card.
 *
 * Only **one** extra clause is read. `{T}, Pay 1 life, Sacrifice this: …` would be two, and a cost
 * this parse half-reads is worse than one it refuses.
 *
 * A **mixture** of a sum and a choice (`Add {G}{G} or {W}`) is refused as well. Nothing in this
 * pool prints one, the shape is rare enough in Magic that a reader meeting it here would be right
 * to be suspicious of a parse that guessed, and the merge rule it would need at the call site is
 * the kind of thing that is wrong in one direction without anybody noticing.
 */
/**
 * `Adarkar Wastes deals 1 damage to you` — the number, or `undefined` for anything else.
 *
 * The subject must be the card itself, in the spellings printed text uses: its full name, its short
 * name, or "this land". Anything else is a different sentence and refuses the whole line: a pain
 * land deals the damage to **you**, and a reader loose about the subject would be one that read
 * somebody else's damage as its controller's.
 */
const BASIC_LAND_TYPES = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'];

/** Whether `controller` controls a land with a basic land type among `types`, or a basic land (D921). */
function controlsLand(state: GameState, controller: SeatIndex, test: (line: ReturnType<typeof parseTypeLine>) => boolean): boolean {
  for (const id of state.zones?.[zoneKey(controller, 'battlefield')] ?? []) {
    const inst = state.instances[id];
    if (inst !== undefined && test(characteristicsOf(state, inst).typeLine)) return true;
  }
  return false;
}

/**
 * A mana line's "Activate only if …" (D921), as a test, or `null` for a condition this does not read.
 * Read live, so a land that became a Swamp counts and one that stopped being one does not.
 */
function manaCondition(sentence: string, name: string): ((state: GameState, source: string, controller: SeatIndex) => boolean) | null {
  const text = sentence.trim().replace(/\.$/, '');
  const selves = [name, shortName(name), ...SELF_TYPE_WORDS.map((word) => `this ${word.toLowerCase()}`)]
    .filter((x): x is string => x !== null && x !== undefined).map((x) => x.toLowerCase());
  // "Activate only if Mirrex entered this turn."
  const entered = /^Activate only if (.+) entered this turn$/.exec(text);
  if (entered !== null && selves.includes(entered[1]!.toLowerCase())) {
    return (state, source) => state.instances[source]?.enteredTurn === state.turn;
  }
  // "Activate only if you control an artifact" (Spire of Industry), "… a Dragon" (Mox Jasper).
  const one = /^Activate only if you control an? (artifact|creature|enchantment|planeswalker|[A-Z][a-z'-]+)$/.exec(text);
  if (one !== null && !BASIC_LAND_TYPES.includes(one[1]!)) {
    const word = one[1]!;
    const typed = /^[a-z]/.test(word);
    if (!typed && !isCreatureType(word)) return null;
    return (state, _source, controller) => controlsLand(state, controller, (line) => (typed ? hasType(line, word) : hasSubtype(line, word)));
  }
  // "Activate only if you control five or more lands" (Temple of the False God).
  const many = /^Activate only if you control (two|three|four|five|six|seven) or more (lands|artifacts|creatures)$/.exec(text);
  if (many !== null) {
    const n = ({ two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 } as Record<string, number>)[many[1]!]!;
    const kind = many[2]!.slice(0, -1);
    return (state, _source, controller) => {
      let count = 0;
      for (const id of state.zones?.[zoneKey(controller, 'battlefield')] ?? []) {
        const inst = state.instances[id];
        if (inst !== undefined && hasType(characteristicsOf(state, inst).typeLine, kind)) count += 1;
      }
      return count >= n;
    };
  }
  const verge = /^Activate only if you control an? (Plains|Island|Swamp|Mountain|Forest)(?: or an? (Plains|Island|Swamp|Mountain|Forest))?$/.exec(text);
  if (verge !== null) {
    const types = [verge[1]!, ...(verge[2] === undefined ? [] : [verge[2]])];
    return (state, _source, controller) => controlsLand(state, controller, (line) => types.some((t) => hasSubtype(line, t)));
  }
  // "…or if your control a basic land": Scryfall's own text has the typo, and the card means "you".
  if (/^Activate only if this land entered this turn or if your? control a basic land$/.test(text)) {
    return (state, source, controller) => state.instances[source]?.enteredTurn === state.turn
      || controlsLand(state, controller, (line) => line.supertypes.some((t) => t.toLowerCase() === 'basic'));
  }
  return null;
}

/** `Lake of the Dead doesn't untap during your next untap step` (D920), of the card itself. */
function selfFreezeSentence(sentence: string, name: string): boolean {
  const match = /^(.+?) doesn't untap during your next untap step\.?$/i.exec(sentence.trim());
  if (match === null) return false;
  const subject = match[1]!.trim().toLowerCase();
  return [name.toLowerCase(), shortName(name)?.toLowerCase(), ...SELF_TYPE_WORDS.map((word) => `this ${word.toLowerCase()}`)]
    .includes(subject);
}

function selfDamageSentence(sentence: string, name: string): number | undefined {
  const match = /^(.+?) deals (\d+) damage to you\.?$/i.exec(sentence.trim());
  if (match === null) return undefined;
  const subject = match[1]!.trim().toLowerCase();
  const selves = [
    name.toLowerCase(),
    shortName(name)?.toLowerCase(),
    ...SELF_TYPE_WORDS.map((word) => `this ${word.toLowerCase()}`),
  ];
  if (!selves.includes(subject)) return undefined;
  const amount = Number(match[2]);
  return amount > 0 ? amount : undefined;
}

/**
 * `chosenOk` (D642): only the line-by-line reader may take "one mana of the chosen color", because
 * only it can see whether the card chooses a colour as it enters — `compileSingle` checks. A whole
 * card read here is one with no such line, so mana of a chosen colour on it would be mana of nothing.
 */
function parseManaLine(line: string, name: string, chosenOk = false): ManaLine | null {
  // Mana before the tap (D665): read the rest as the {T} line it is, then charge the mana as well.
  const lead = /^((?:\{(?:\d+|[WUBRGC]|[WUBRG]\/[WUBRG])\})+),\s*(\{T\}.*)$/i.exec(line.trim());
  if (lead !== null) {
    const rest = parseManaLine(lead[2]!, name, chosenOk);
    if (rest === null || !rest.cost.tap || rest.cost.mana !== undefined) return null;
    /*
      Not with a spending restriction (D669): restricted mana is made only while paying for what it
      may pay for, by the automatic payer, which never takes an ability that costs mana — so Castle
      Garenbrig's "{2}{G}{G}, {T}: Add six {G}. Spend this mana only to cast creature spells …" would
      read and never be usable. Unread is the honest answer until the payer can chain the two.
    */
    if (rest.spendOnly !== undefined) return null;
    return { ...rest, cost: { ...rest.cost, mana: lead[1]! }, printed: `${lead[1]!}, ${rest.printed}` };
  }
  /*
    Devotion as an amount (D713). Nykthos, Shrine to Nyx: "Choose a color. Add an amount of mana of
    that color equal to your devotion to that color" — the choice is the colour, so it is five runs
    (as Jeweled Lotus's, D669), each one symbol made as many times as the devotion to that colour,
    counted as the mana is made (CR 700.5). A choice whose devotion is nought makes nothing, which
    is the card.
  */
  const devotionChoice = /^(\{T\}(?:,\s*[^:]+)?):\s*Choose a colou?r\.\s*Add an amount of mana of that colou?r equal to your devotion to that colou?r\.?$/i.exec(line.trim());
  if (devotionChoice !== null) {
    const printedCost = devotionChoice[1]!.trim();
    let cost: ManaAbilityCost = { tap: true };
    const extras = printedCost.split(/\s*,\s*/).slice(1).filter((c) => c !== '');
    if (extras.length > 1) return null;
    if (extras.length === 1) {
      const extra = parseCostClause(extras[0]!, name);
      if (extra === null) return null;
      cost = extra;
    }
    const NAMES: Readonly<Record<string, string>> = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };
    return {
      mode: 'runs', produces: [...COLOURS], runs: COLOURS.map((colour) => [colour]), cost, printed: printedCost,
      perRun: COLOURS.map((colour) => ({
        count: (state: GameState, _source: string, controller: SeatIndex) => devotionTo(state, controller, new Set([colour])),
        phrase: `point of your devotion to ${NAMES[colour]!}`,
      })),
    };
  }
  /*
    The body is matched as "anything up to the first full stop", which is safe because a mana
    symbol contains none, and it is what lets a **second sentence** be read rather than refusing the
    whole line. `rest` is empty for the ordinary `{T}: Add {G}.` and holds the pain land's damage
    clause otherwise; anything else in it still refuses the line, which is the half that matters —
    "Spend this mana only to cast a creature spell" and "~ doesn't untap during your next untap
    step" are 30 more lines in this shape and neither is read (D497).

    **`[^.]+` is greedy on purpose.** Written lazily — `([^.]+?)\s*\.?\s*(.*)` — it matched one
    character and handed the rest of the line to the tail, so `Add {W} or {U}.` parsed as a body of
    `{` and a tail of `W} or {U}. Adarkar Wastes deals 1 damage to you.`, which is not a damage
    sentence, so every pain land was still refused and the reader looked like it had not been
    written. Greedy, the class stops at the first full stop because it cannot contain one.
  */
  // Or a cost that is only "Tap two untapped Elves you control" (Birchlore Rangers, D645).
  /*
    "Choose a color. Add one mana of that color for each …" and "… an amount of mana of that color
    equal to …" (D1882): the colour is chosen as the mana is made, which is what "of any one color"
    already means here, so the two sentences are read as one: Astral Cornucopia, the Battlefront and
    Federation lands, Sigil of the Nayan Gods' kin.
  */
  const chosenFirst = line.trim().replace(/^([^:]+):\s*Choose a colou?r\.\s*Add (one mana|an amount of mana) of that colou?r /i, '$1: Add $2 of any one color ');
  const match = /^(\{T\}(?:,\s*[^:]+)?|Tap [^:,]+ untapped [^:,]+ you control):\s*Add\s+([^.]+)(?:\.\s*(.*))?$/i.exec(chosenFirst);
  if (match === null) return null;
  const printed = match[1]!.trim();
  const body = match[2]!.trim();
  const rest = (match[3] ?? '').trim();
  // The tail is a pain land's damage or a spending restriction (D595); anything else refuses.
  // And the ban form (D740), Powerstone's: "This mana can't be spent to cast a nonartifact spell."
  /*
    A restriction and then a condition (D1400): Shrine of the Forsaken Gods' "Spend this mana only to
    cast colorless spells. Activate only if you control seven or more lands." Each is read as it
    would be alone, and a condition that isn't read refuses the line.
  */
  const both = /^(Spend this mana only .+?)\.\s*(Activate only if [^.]+)\.?$/i.exec(rest);
  const trailingIf = both === null ? null : manaCondition(both[2]!, name);
  if (both !== null && trailingIf === null) return null;
  const restrictedText = both === null ? rest : both[1]!;
  const restriction = /^Spend this mana only (.+)$/i.exec(restrictedText) ?? /^This mana (can't be spent to cast .+)$/i.exec(restrictedText);
  const spendOnly = restriction === null ? undefined
    : /^can't/i.test(restriction[1]!) ? spendBan(restriction[1]!) : spendRestriction(restriction[1]!);
  if (spendOnly === null) return null;
  // A chosen type only the line reader may take, for the reason `chosenOk` says (D644).
  if (spendOnly?.chosenType === true && !chosenOk) return null;
  const damage = rest === '' || restriction !== null ? undefined : selfDamageSentence(rest, name);
  const freezes = rest !== '' && restriction === null && damage === undefined && selfFreezeSentence(rest, name);
  const gainsMatch = rest !== '' && restriction === null && damage === undefined && !freezes
    ? /^you gain (\d+) life\.?$/i.exec(rest) : null;
  const gains = gainsMatch === null ? undefined : Number(gainsMatch[1]);
  const onlyIf = trailingIf
    ?? (rest !== '' && restriction === null && damage === undefined && !freezes && gains === undefined ? manaCondition(rest, name) : null);
  if (rest !== '' && damage === undefined && spendOnly === undefined && !freezes && gains === undefined && onlyIf === null) return null;

  let cost: ManaAbilityCost = { tap: true };
  if (!/^\{T\}/i.test(printed)) {
    // A cost of nothing but tapping others (D645): no {T}, so the source itself stays untapped.
    const others = tapOthersCost(printed);
    if (others === null) return null;
    cost = { tap: false, tapUntapped: others };
  } else {
    const clauses = printed.split(/\s*,\s*/).slice(1).map((c) => c.trim()).filter((c) => c !== '');
    if (clauses.length > 1) return null;
    if (clauses.length === 1) {
      const extra = parseCostClause(clauses[0]!, name);
      if (extra === null) return null;
      cost = extra;
    }
  }

  /*
    A number in words (D669): "Add six {G}" (Castle Garenbrig), and "Add three mana of any one color"
    (Jeweled Lotus, Gilded Lotus) — five answers of three, read as the filter lands' runs (D665).
  */
  const WORDS: Readonly<Record<string, number>> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  const worded = /^(two|three|four|five|six|seven|eight|nine|ten) (\{[WUBRGC]\})$/i.exec(body);
  if (worded !== null) {
    const one = parseSymbolRun(worded[2]!);
    if (one === null) return null;
    const n = WORDS[worded[1]!.toLowerCase()]!;
    return { mode: 'sum', produces: Array.from({ length: n }, () => one[0]!), cost, printed, damage, ...(freezes ? { freezes: true as const } : {}), ...(gains === undefined ? {} : { gains }), ...(onlyIf === null ? {} : { onlyIf, onlyIfWords: rest.replace(/\.$/, '') }), ...(spendOnly === undefined ? {} : { spendOnly }) };
  }
  const anyOne = /^(two|three|four|five) mana of any one colou?r$/i.exec(body);
  if (anyOne !== null) {
    const n = WORDS[anyOne[1]!.toLowerCase()]!;
    const runs = COLOURS.map((colour) => Array.from({ length: n }, () => colour));
    return { mode: 'runs', produces: [...COLOURS], runs, cost, printed, damage, ...(freezes ? { freezes: true as const } : {}), ...(gains === undefined ? {} : { gains }), ...(onlyIf === null ? {} : { onlyIf, onlyIfWords: rest.replace(/\.$/, '') }), ...(spendOnly === undefined ? {} : { spendOnly }) };
  }
  /*
    "Two mana in any combination of colors" (D1209): Ancient Ziggurat's cousins, the Wisdom of the
    Ages lands, Pillar of the Paruns' kin, and "… of {R} and/or {G}" (the Shadowmoor filter text in
    long form). Every multiset of that size from the colours named is one run, as the filter lands'
    runs are (D665), so the solver and the player pick among them the same way.
  */
  /*
    "Four mana in any combination of colors" (Baxter Building, Cascading Cataracts) and "X mana in any
    combination of colors, where X is …" (D2250): Selvala, Axebane Guardian, Prismatic Geoscope. Too
    many runs to list (126 for five), and X has no fixed number of them, so one ability whose mana is
    each picked as it is made: by the payment solver for a cost, by the hand's needs for a tap.
  */
  const many = /^(four|five|X) mana in any combination of (colou?rs|(?:\{[WUBRG]\},? )+and\/or \{[WUBRG]\})(?:,\s*where X is (.+))?$/i.exec(body);
  if (many !== null) {
    const isX = many[1]!.toLowerCase() === 'x';
    if (isX !== (many[3] !== undefined)) return null;
    const palette: ManaType[] = /^colou?rs$/i.test(many[2]!)
      ? [...COLOURS]
      : [...new Set((many[2]!.match(/\{[WUBRG]\}/g) ?? []).map((sym) => sym.slice(1, 2) as ManaType))];
    const fixed = isX ? 0 : WORDS[many[1]!.toLowerCase()]!;
    const per: ManaPer | null = isX ? xManaCount(many[3]!.trim(), name) : { count: () => fixed, phrase: many[1]!.toLowerCase() };
    if (per === null) return null;
    return {
      mode: 'sum', produces: palette, combination: true, combinationWords: body, per,
      cost, printed, damage, ...(freezes ? { freezes: true as const } : {}), ...(gains === undefined ? {} : { gains }), ...(onlyIf === null ? {} : { onlyIf, onlyIfWords: rest.replace(/\.$/, '') }),
      ...(spendOnly === undefined ? {} : { spendOnly }),
    };
  }
  const combination = /^(two|three) mana in any combination of (colou?rs|(?:\{[WUBRG]\},? )+and\/or \{[WUBRG]\})$/i.exec(body);
  if (combination !== null) {
    const n = WORDS[combination[1]!.toLowerCase()]!;
    const palette: ManaType[] = /^colou?rs$/i.test(combination[2]!)
      ? [...COLOURS]
      : [...new Set((combination[2]!.match(/\{[WUBRG]\}/g) ?? []).map((sym) => sym.slice(1, 2) as ManaType))];
    const runs: ManaType[][] = [];
    const build = (from: number, run: ManaType[]): void => {
      if (run.length === n) { runs.push(run); return; }
      for (let i = from; i < palette.length; i++) build(i, [...run, palette[i]!]);
    };
    build(0, []);
    return { mode: 'runs', produces: palette, runs, cost, printed, damage, ...(freezes ? { freezes: true as const } : {}), ...(gains === undefined ? {} : { gains }), ...(onlyIf === null ? {} : { onlyIf, onlyIfWords: rest.replace(/\.$/, '') }), ...(spendOnly === undefined ? {} : { spendOnly }) };
  }
  /*
    "Two mana of different colors" (D2072): Firemind Vessel, Guild Globe, Component Pouch. Every pair
    of two distinct colours is one run, as D1209's combinations are, with no colour twice.
  */
  const different = /^(two|three) mana of different colou?rs$/i.exec(body);
  if (different !== null) {
    const n = WORDS[different[1]!.toLowerCase()]!;
    const runs: ManaType[][] = [];
    const build = (from: number, run: ManaType[]): void => {
      if (run.length === n) { runs.push(run); return; }
      for (let i = from; i < COLOURS.length; i++) build(i + 1, [...run, COLOURS[i]!]);
    };
    build(0, []);
    return { mode: 'runs', produces: [...COLOURS], runs, cost, printed, damage, ...(freezes ? { freezes: true as const } : {}), ...(gains === undefined ? {} : { gains }), ...(onlyIf === null ? {} : { onlyIf, onlyIfWords: rest.replace(/\.$/, '') }), ...(spendOnly === undefined ? {} : { spendOnly }) };
  }
  // "An amount of {G} equal to your devotion to green" (D713): Karametra's Acolyte's count.
  const devoted = /^an amount of (\{[WUBRG]\}) equal to your devotion to (white|blue|black|red|green)$/i.exec(body);
  if (devoted !== null) {
    const symbol = parseSymbolRun(devoted[1]!);
    const LETTERS: Readonly<Record<string, string>> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
    const colour = LETTERS[devoted[2]!.toLowerCase()]!;
    if (symbol === null || symbol.length !== 1) return null;
    return {
      mode: 'sum', produces: symbol, cost, printed, damage, ...(freezes ? { freezes: true as const } : {}), ...(gains === undefined ? {} : { gains }), ...(onlyIf === null ? {} : { onlyIf, onlyIfWords: rest.replace(/\.$/, '') }),
      per: {
        count: (state, _source, controller) => devotionTo(state, controller, new Set([colour])),
        phrase: `point of your devotion to ${devoted[2]!.toLowerCase()}`,
      },
      ...(spendOnly === undefined ? {} : { spendOnly }),
    };
  }
  /*
    "An amount of {G} equal to ~'s power" (D1139): Viridian Joiner, Marwyn, Bighorner Rancher's
    "this creature's power", "its power", "~'s toughness", and "the greatest power among creatures you
    control". The source's live size as the mana is made, the same `per` count D713's devotion uses.
  */
  const measured = /^an amount of (\{[WUBRGC]\}) equal to (.+)$/i.exec(body);
  if (measured !== null) {
    const escape = (t: string): string => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const short = shortName(name);
    const self = `(?:${escape(name)}|${short === null ? '' : `${escape(short)}|`}this (?:artifact|creature|land|enchantment|permanent))`;
    const phrase = measured[2]!.trim();
    const own = new RegExp(`^(?:${self}['’]s|its) (power|toughness)$`, 'i').exec(phrase);
    const greatest = /^the greatest power among creatures you control$/i.test(phrase);
    const symbol = parseSymbolRun(measured[1]!);
    if ((own !== null || greatest) && symbol !== null && symbol.length === 1) {
      const which = own?.[1]?.toLowerCase();
      const count: NonNullable<AbilityDef['producesTimes']> = own !== null
        ? (state, source) => {
          const inst = state.instances[source];
          if (inst === undefined) return 0;
          const ch = characteristicsOf(state, inst);
          return Math.max(0, which === 'toughness' ? ch.toughness : ch.power);
        }
        : (state, _source, controller) => {
          let best = 0;
          for (const id of state.zones?.[zoneKey(controller, 'battlefield')] ?? []) {
            const inst = state.instances[id];
            if (inst === undefined) continue;
            const ch = characteristicsOf(state, inst);
            if (ch.isCreature) best = Math.max(best, ch.power);
          }
          return best;
        };
      return {
        mode: 'sum', produces: symbol, cost, printed, damage, ...(freezes ? { freezes: true as const } : {}), ...(gains === undefined ? {} : { gains }), ...(onlyIf === null ? {} : { onlyIf, onlyIfWords: rest.replace(/\.$/, '') }),
        per: { count, phrase: `point of ${phrase}` },
        ...(spendOnly === undefined ? {} : { spendOnly }),
      };
    }
    // And any count D1140's "where X is" reads (D1348): Rotating Fireplace's "the number of time
    // counters on ~", "the number of Elves you control".
    const xCount = own === null && !greatest && symbol !== null && symbol.length === 1 ? xManaCount(phrase, name) : null;
    if (xCount !== null) {
      return {
        mode: 'sum', produces: symbol!, cost, printed, damage, ...(freezes ? { freezes: true as const } : {}), ...(gains === undefined ? {} : { gains }), ...(onlyIf === null ? {} : { onlyIf, onlyIfWords: rest.replace(/\.$/, '') }),
        per: xCount,
        ...(spendOnly === undefined ? {} : { spendOnly }),
      };
    }
  }
  /*
    "X mana of any one color, where X is ..." (D1140): Sanctum Weaver, Heronblade Elite, Lotus
    Blossom, Deathbloom Ritualist. Five runs, as the "three mana of any one color" lotuses (D669),
    each counted live as the mana is made, as Nykthos's runs are (D713).
  */
  const xOfOne = /^X mana of any one colou?r,\s*where X is (.+)$/i.exec(body);
  if (xOfOne !== null) {
    const x = xManaCount(xOfOne[1]!.trim(), name);
    if (x === null) return null;
    return {
      mode: 'runs', produces: [...COLOURS], runs: COLOURS.map((colour) => [colour]), cost, printed, damage,
      ...(freezes ? { freezes: true as const } : {}), ...(gains === undefined ? {} : { gains }), ...(onlyIf === null ? {} : { onlyIf, onlyIfWords: rest.replace(/\.$/, '') }),
      perRun: COLOURS.map(() => x),
      ...(spendOnly === undefined ? {} : { spendOnly }),
    };
  }
  /*
    And the same runs counted another way (D1882): "one mana of any one color for each charge counter
    on ~" (`manaCount`, D662's reader), "an amount of mana of any one color equal to the number of …"
    (`xManaCount`, D1140's).
  */
  const oneEach = /^one mana of any one colou?r for each (.+)$/i.exec(body);
  const amountOf = /^an amount of mana of any one colou?r equal to (.+)$/i.exec(body);
  if (oneEach !== null || amountOf !== null) {
    const counted = oneEach !== null ? manaCount(oneEach[1]!.trim(), name) : null;
    // "For each different power among …" is "the number of different powers among …": the noun before
    // its first qualifier, made plural, for `xManaCount`.
    const plural = oneEach === null ? null : oneEach[1]!.trim()
      .replace(/^((?:[a-z]+ )*?)([a-z]+?)(y?)( (?:among|on|you|in|with|that)\b.*)?$/i, (_m, lead: string, noun: string, y: string, tail?: string) => `${lead}${noun}${y === 'y' ? 'ies' : 's'}${tail ?? ''}`);
    const per: ManaPer | null = oneEach !== null
      ? (counted !== null ? { count: counted, phrase: oneEach[1]!.trim() } : xManaCount(`the number of ${plural!}`, name))
      : xManaCount(amountOf![1]!.trim(), name);
    if (per === null) return null;
    return {
      mode: 'runs', produces: [...COLOURS], runs: COLOURS.map((colour) => [colour]), cost, printed, damage,
      ...(freezes ? { freezes: true as const } : {}), ...(gains === undefined ? {} : { gains }), ...(onlyIf === null ? {} : { onlyIf, onlyIfWords: rest.replace(/\.$/, '') }),
      perRun: COLOURS.map(() => per),
      ...(spendOnly === undefined ? {} : { spendOnly }),
    };
  }
  // A count (D662): one symbol "for each" thing, read off the board as the mana is made.
  const counted = /^(\{[WUBRGC]\}) for each (.+)$/i.exec(body);
  if (counted !== null) {
    /*
      And any count the effect vocabulary reads, as D1882's "one mana of any one color for each" falls
      back to (D2251): Overgrown Battlement's "creature with defender you control", the noun made
      plural for `xManaCount`.
    */
    const plural = counted[2]!.trim()
      .replace(/^((?:[a-z]+ )*?)([a-z]+?)(y?)( (?:among|on|you|in|with|that)\b.*)?$/i, (_m, lead: string, noun: string, y: string, tail?: string) => `${lead}${noun}${y === 'y' ? 'ies' : 's'}${tail ?? ''}`);
    const count = manaCount(counted[2]!.trim(), name) ?? xManaCount(`the number of ${plural}`, name)?.count ?? null;
    const symbol = parseSymbolRun(counted[1]!);
    if (count === null || symbol === null || symbol.length !== 1) return null;
    return {
      mode: 'sum', produces: symbol, cost, printed, damage, ...(freezes ? { freezes: true as const } : {}), ...(gains === undefined ? {} : { gains }), ...(onlyIf === null ? {} : { onlyIf, onlyIfWords: rest.replace(/\.$/, '') }),
      per: { count, phrase: counted[2]!.trim() },
      ...(spendOnly === undefined ? {} : { spendOnly }),
    };
  }
  // `one mana of any color` — checked first, because it contains none of the symbols below.
  if (ANY_COLOUR.test(body)) return { mode: 'choice', produces: COLOURS, cost, printed, damage, ...(freezes ? { freezes: true as const } : {}), ...(gains === undefined ? {} : { gains }), ...(onlyIf === null ? {} : { onlyIf, onlyIfWords: rest.replace(/\.$/, '') }), ...(spendOnly === undefined ? {} : { spendOnly }) };
  // "One mana of the chosen color" (D642), alone or after one printed colour (the Thriving lands).
  const chosenColour = /^(?:\{([WUBRG])\}\s+or\s+)?one\s+mana\s+of\s+the\s+chosen\s+colou?r$/i.exec(body);
  if (chosenColour !== null) {
    if (!chosenOk) return null;
    const fixed = chosenColour[1] as ManaType | undefined;
    return {
      mode: 'choice', produces: COLOURS, cost, printed, damage, ...(freezes ? { freezes: true as const } : {}), ...(gains === undefined ? {} : { gains }), ...(onlyIf === null ? {} : { onlyIf, onlyIfWords: rest.replace(/\.$/, '') }),
      chosen: fixed === undefined ? {} : { fixed },
      ...(spendOnly === undefined ? {} : { spendOnly }),
    };
  }
  // Chrome Mox (D717): only beside the imprint line that gives it a card, for `chosenOk`'s reason.
  if (/^one\s+mana\s+of\s+any\s+of\s+the\s+exiled\s+card['’]s\s+colou?rs$/i.test(body)) {
    if (!chosenOk) return null;
    return { mode: 'choice', produces: COLOURS, cost, printed, damage, ...(freezes ? { freezes: true as const } : {}), ...(gains === undefined ? {} : { gains }), ...(onlyIf === null ? {} : { onlyIf, onlyIfWords: rest.replace(/\.$/, '') }), imprinted: true, ...(spendOnly === undefined ? {} : { spendOnly }) };
  }
  // Fellwar Stone and Exotic Orchard (D681).
  if (/^one\s+mana\s+of\s+any\s+colou?r\s+that\s+a\s+land\s+an\s+opponent\s+controls\s+could\s+produce$/i.test(body)) {
    return { mode: 'choice', produces: COLOURS, cost, printed, damage, ...(freezes ? { freezes: true as const } : {}), ...(gains === undefined ? {} : { gains }), ...(onlyIf === null ? {} : { onlyIf, onlyIfWords: rest.replace(/\.$/, '') }), opponentLands: true, ...(spendOnly === undefined ? {} : { spendOnly }) };
  }
  // Reflecting Pool (D1085): "type" counts colourless, "color" does not.
  const ownLandsLine = /^one\s+mana\s+of\s+any\s+(type|colou?r)\s+that\s+a\s+land\s+you\s+control\s+could\s+produce$/i.exec(body);
  if (ownLandsLine !== null) {
    const produces: readonly ManaType[] = ownLandsLine[1]!.toLowerCase() === 'type' ? [...COLOURS, 'C'] : COLOURS;
    return { mode: 'choice', produces, cost, printed, damage, ...(freezes ? { freezes: true as const } : {}), ...(gains === undefined ? {} : { gains }), ...(onlyIf === null ? {} : { onlyIf, onlyIfWords: rest.replace(/\.$/, '') }), ownLands: true, ...(spendOnly === undefined ? {} : { spendOnly }) };
  }
  // Mox Amber and Plaza of Heroes (D1086).
  const legendaryLine = /^one\s+mana\s+of\s+any\s+colou?r\s+among\s+legendary\s+(creatures\s+and\s+planeswalkers|permanents)\s+you\s+control$/i.exec(body);
  if (legendaryLine !== null) {
    const legendaryAmong = legendaryLine[1]!.toLowerCase() === 'permanents' ? 'permanents' as const : 'creatures-planeswalkers' as const;
    return { mode: 'choice', produces: COLOURS, cost, printed, damage, ...(freezes ? { freezes: true as const } : {}), ...(gains === undefined ? {} : { gains }), ...(onlyIf === null ? {} : { onlyIf, onlyIfWords: rest.replace(/\.$/, '') }), legendaryAmong, ...(spendOnly === undefined ? {} : { spendOnly }) };
  }
  // Command Tower and Arcane Signet (D617).
  if (/^one\s+mana\s+of\s+any\s+colou?r\s+in\s+your\s+commander['’]s\s+colou?r\s+identity$/i.test(body)) {
    return { mode: 'choice', produces: COLOURS, cost, printed, damage, ...(freezes ? { freezes: true as const } : {}), ...(gains === undefined ? {} : { gains }), ...(onlyIf === null ? {} : { onlyIf, onlyIfWords: rest.replace(/\.$/, '') }), identity: true, ...(spendOnly === undefined ? {} : { spendOnly }) };
  }

  /*
    A choice of one of several. The separators are tried longest-first, because the printed list is
    an Oxford one — `{W}, {U}, {B}, {R}, or {G}` — and splitting on the bare comma before the
    `, or` leaves a trailing `or {G}` that then fails to parse as a symbol. The first draft of this
    had the alternatives the other way round, and a Command Tower was refused for it.
  */
  const parts = body.split(/\s*,\s*or\s+|\s*,\s*|\s+or\s+/i)
    .map((p) => p.trim()).filter((p) => p.length > 0);
  if (parts.length === 0) return null;

  const read = parts.map(parseSymbolRun);
  if (read.some((r) => r === null)) return null;
  const runs = read as ManaType[][];

  /*
    One part holding several symbols is a sum: `Add {C}{C}`. Several parts are a choice, and every
    one of them has to be a single symbol — a part with a run in it would be the mixture refused
    above.
  */
  if (runs.length === 1) {
    const only = runs[0]!;
    return { mode: only.length > 1 ? 'sum' : 'choice', produces: only, cost, printed, damage, ...(freezes ? { freezes: true as const } : {}), ...(gains === undefined ? {} : { gains }), ...(onlyIf === null ? {} : { onlyIf, onlyIfWords: rest.replace(/\.$/, '') }), ...(spendOnly === undefined ? {} : { spendOnly }) };
  }
  if (runs.some((r) => r.length !== 1)) {
    // The filter lands (D665): every answer the same size, at least two of them.
    if (!runs.every((r) => r.length === runs[0]!.length)) return null;
    return { mode: 'runs', produces: [...new Set(runs.flat())], runs, cost, printed, damage, ...(freezes ? { freezes: true as const } : {}), ...(gains === undefined ? {} : { gains }), ...(onlyIf === null ? {} : { onlyIf, onlyIfWords: rest.replace(/\.$/, '') }), ...(spendOnly === undefined ? {} : { spendOnly }) };
  }
  return { mode: 'choice', produces: runs.map((r) => r[0]!), cost, printed, damage, ...(freezes ? { freezes: true as const } : {}), ...(gains === undefined ? {} : { gains }), ...(onlyIf === null ? {} : { onlyIf, onlyIfWords: rest.replace(/\.$/, '') }), ...(spendOnly === undefined ? {} : { spendOnly }) };
}

/** A run of mana symbols with nothing else in it: `{C}{C}`, `{G}`. Null for anything else. */
function parseSymbolRun(part: string): ManaType[] | null {
  if (!/^(?:\{[WUBRGC]\})+$/i.test(part)) return null;
  return [...part.matchAll(/\{([WUBRGC])\}/gi)]
    .map((m) => MANA_SYMBOLS[m[1]!.toUpperCase()]!);
}

/**
 * One tap ability per colour, rather than one ability producing several.
 *
 * The same reason the hand-written Guildgates are built this way: `manaSources` collapses several
 * free tap-for-mana abilities on one permanent into a single source that makes *one of* its
 * colours. A single ability listing both colours would be two mana off one land, and the engine
 * would start offering two-drops that cannot be cast.
 */
function tapAbilities(
  produces: readonly ManaType[],
  line?: ManaLine,
  damageFor?: ReadonlyMap<ManaType, number | undefined>,
): AbilityDef[] {
  const cost = line?.cost ?? { tap: true as const };
  const printed = line?.printed ?? '{T}';
  return produces.map((type) => {
    const damage = damageFor === undefined ? line?.damage : damageFor.get(type);
    if (line?.opponentLands === true) {
      const ability: AbilityDef = {
        cost,
        description: `${printed}: Add {${type}}.${spentOn(line.spendOnly)}`,
        produces: [type],
        ...(line.spendOnly === undefined ? {} : { spendOnly: line.spendOnly }),
        activateOnlyIf: (state: GameState, _source: string, controller: SeatIndex) => opponentLandColours(state, controller).has(type),
      };
      READS_OPPONENT_LANDS.add(ability);
      return ability;
    }
    if (line?.ownLands === true) {
      const ability: AbilityDef = {
        cost,
        description: `${printed}: Add {${type}}.${spentOn(line.spendOnly)}`,
        produces: [type],
        ...(line.spendOnly === undefined ? {} : { spendOnly: line.spendOnly }),
        activateOnlyIf: (state: GameState, _source: string, controller: SeatIndex) => ownLandTypes(state, controller).has(type),
      };
      READS_OWN_LANDS.add(ability);
      return ability;
    }
    return {
      cost,
      description: `${printed}: Add {${type}}.${hurtsYou(damage)}${staysDown(line?.freezes)}${gainsLife(line?.gains)}${spentOn(line?.spendOnly)}${line?.onlyIfWords === undefined ? '' : ` ${line.onlyIfWords}.`}`,
      produces: [type],
      ...painEffect(damage, line?.freezes, line?.gains),
      ...(line?.spendOnly === undefined ? {} : { spendOnly: line.spendOnly }),
      ...(line?.identity === true
        ? { activateOnlyIf: (state: GameState, _source: string, controller: SeatIndex) => commanderIdentity(state, controller).includes(type) }
        : {}),
      ...(line?.chosen !== undefined && line.chosen.fixed !== type
        ? { activateOnlyIf: (state: GameState, source: string) => state.instances[source]?.chosen?.color === type }
        : {}),
      ...(line?.imprinted === true
        ? { activateOnlyIf: (state: GameState, source: string) => imprintedColours(state, source).has(type) }
        : {}),
      ...(line?.legendaryAmong === undefined ? {} : (() => {
        const among = line.legendaryAmong;
        return { activateOnlyIf: (state: GameState, _source: string, controller: SeatIndex) => legendaryColours(state, controller, among).has(type) };
      })()),
      // A printed condition (D921). No line prints it beside the three above, so it stands alone.
      ...(line?.onlyIf === undefined ? {} : { activateOnlyIf: line.onlyIf }),
    };
  });
}

/** A restriction's sentence, for the ability's own `description` (D595). */
const spentOn = (only?: SpendRestriction): string =>
  only === undefined ? ''
    // The ban form says it the other way round (D740).
    : /^can't/i.test(only.words) ? ` This mana ${only.words}.` : ` Spend this mana only ${only.words}.`;

/** The pain land's second sentence, for the ability's own `description`. */
const hurtsYou = (damage?: number): string =>
  damage === undefined ? '' : ` It deals ${damage} damage to you.`;

/**
 * The damage, as the mana ability's **effect**.
 *
 * `autoActions` runs this inside the mana branch, after the mana is added and before state-based
 * actions are checked, which is the rule: one ability, resolving immediately, whose effect is both
 * halves (CR 605.3a). See `ManaLine.damage` for why it is neither a cost nor a trigger.
 */
const painEffect = (damage?: number, freezes?: boolean, gains?: number): Pick<AbilityDef, 'effect'> => (
  damage === undefined && freezes !== true && gains === undefined
    ? {}
    : {
      effect: (c) => {
        const hurt = damage === undefined ? c.state
          : dealDamage(c.state, { kind: 'player', seat: c.controller }, damage, { source: c.source });
        // And the depletion-free duals' rider (D920): the land stays down through the next untap.
        const down = freezes === true ? freezeNextUntap(hurt, c.source) : hurt;
        // And The Great Henge's life (D1083).
        return gains === undefined ? down : gainLife(down, c.controller, gains);
      },
    }
);

/** The life sentence, for the ability's own `description` (D1083). */
const gainsLife = (gains?: number): string => (gains === undefined ? '' : ` You gain ${gains} life.`);

/** The frozen rider's sentence, for the ability's own `description` (D920). */
const staysDown = (freezes?: boolean): string =>
  freezes === true ? " It doesn't untap during your next untap step." : '';

/**
 * A count on a mana line (D662, D1140): how many times the run is made, and the phrase the
 * description prints, after "for each" or, with `where` (D1731), as "Add X {c}, where X is <phrase>".
 */
export interface ManaPer {
  readonly count: NonNullable<AbilityDef['producesTimes']>;
  readonly phrase: string;
  readonly where?: true;
}

/**
 * What a counted mana line counts (D662), as `AbilityDef.producesTimes`, or `null` for a phrase this
 * does not read. Permanents on the battlefield by card type or capitalised subtype ("creature you
 * control", "Elf you control", "Swamp you control", "Locus on the battlefield"), and a kind of
 * counter on the source itself ("charge counter on ~"). Live characteristics, so an animated land is
 * a creature and a changeling is an Elf.
 */
function manaCount(phrase: string, name: string): NonNullable<AbilityDef['producesTimes']> | null {
  const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const short = shortName(name);
  const self = `(?:${escape(name)}|${short === null ? '' : `${escape(short)}|`}this (?:artifact|creature|land|enchantment|permanent))`;
  const counters = new RegExp(`^(charge|\\+1/\\+1|storage) counter on ${self}$`, 'i').exec(phrase);
  if (counters !== null) {
    const key = counters[1]!.toLowerCase();
    return (state, source) => state.instances[source]?.counters[key] ?? 0;
  }
  /*
    "Add {B} for each black creature card in your graveyard" (D1466, Crypt of Agadeem): the cards in
    the controller's graveyard, of the colour named if one is.
  */
  const buried = /^(?:(white|blue|black|red|green) )?creature card in your graveyard$/i.exec(phrase);
  if (buried !== null) {
    const LETTER: Readonly<Record<string, Color>> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
    const colour = buried[1] === undefined ? undefined : LETTER[buried[1].toLowerCase()];
    return (state, _source, controller) => (state.zones?.[zoneKey(controller, 'graveyard')] ?? []).filter((id) => {
      const inst = state.instances[id];
      if (inst === undefined) return false;
      const ch = characteristicsOf(state, inst);
      return hasType(ch.typeLine, 'creature') && (colour === undefined || ch.colors.includes(colour));
    }).length;
  }
  // "For each basic Swamp you control" (D1466, Cabal Stronghold): the land type and the supertype.
  const board = /^(basic )?(creature|artifact|land|enchantment|[A-Z][A-Za-z'-]*) (you control|on the battlefield)$/.exec(phrase);
  if (board === null) return null;
  const basic = board[1] !== undefined;
  const word = board[2]!;
  const typed = /^[a-z]/.test(word);
  if (!typed && !isCreatureType(word) && !/^(Plains|Island|Swamp|Mountain|Forest|Food|Clue|Treasure|Gate|Locus)$/.test(word)) return null;
  if (basic && !/^(Plains|Island|Swamp|Mountain|Forest|land)$/.test(word)) return null;
  const yours = board[3] === 'you control';
  return (state, _source, controller) => {
    let n = 0;
    for (const seat of state.seats) {
      if (yours && seat.index !== controller) continue;
      for (const id of state.zones?.[zoneKey(seat.index, 'battlefield')] ?? []) {
        const inst = state.instances[id];
        if (inst === undefined) continue;
        const line = characteristicsOf(state, inst).typeLine;
        if (basic && !line.supertypes.some((t) => t.toLowerCase() === 'basic')) continue;
        if (typed ? hasType(line, word) : hasSubtype(line, word)) n += 1;
      }
    }
    return n;
  };
}

/**
 * What "where X is ..." counts on a mana line (D1140), with the phrase the description prints after
 * "for each", or `null` for a phrase this does not read: the source's own power or toughness, a kind
 * of counter on it, "the number of" anything `manaCount` reads (plural, so singularised first),
 * creature cards in your graveyard, and the life you gained this turn.
 */
function xManaCount(phrase: string, name: string): ManaPer | null {
  const own = xManaCountOwn(phrase, name);
  if (own !== null) return own;
  /*
    Any other count the effect vocabulary reads (D1731): "your life total", "the greatest power
    among creatures you control", "the number of other Gates you control", "the greatest mana value
    among commanders you control". Borrowed from the compiler's board counts through
    `manaCountHook`, and only a count of the board as it is: a phrase that names a target, a
    cost paid or anything "this way" has nothing to read on a mana ability, which has neither.
  */
  const borrowed = manaCountHook.reader;
  // But "the chosen type" (D2227, Three Tree City) is the source's own, chosen as it entered.
  if (borrowed === null || /\b(?:that(?! have\b)|those|target|targeted|sacrificed|exiled|discarded|revealed|chosen(?! type\b)|this way|it|its|X)\b/i.test(phrase)) return null;
  const count = borrowed(phrase, name);
  return count === null ? null : { count, phrase, where: true };
}

/**
 * The counted mana phrase this module reads itself (D1140): see `xManaCount`.
 */
function xManaCountOwn(phrase: string, name: string): ManaPer | null {
  const escape = (t: string): string => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const short = shortName(name);
  const self = `(?:${escape(name)}|${short === null ? '' : `${escape(short)}|`}this (?:artifact|creature|land|enchantment|permanent))`;
  const own = new RegExp(`^(?:${self}['’]s|its) (power|toughness)$`, 'i').exec(phrase);
  if (own !== null) {
    const which = own[1]!.toLowerCase();
    return {
      count: (state, source) => {
        const inst = state.instances[source];
        if (inst === undefined) return 0;
        const ch = characteristicsOf(state, inst);
        return Math.max(0, which === 'toughness' ? ch.toughness : ch.power);
      },
      phrase: `point of ${phrase}`,
    };
  }
  if (/^the amount of life you gained this turn$/i.test(phrase)) {
    return {
      count: (state, _source, controller) => state.lifeGainedThisTurn?.[String(controller)] ?? 0,
      phrase: 'life you gained this turn',
    };
  }
  const numbered = /^the number of (.+)$/i.exec(phrase);
  if (numbered === null) return null;
  const thing = numbered[1]!;
  const onSelf = new RegExp(`^([a-z]+|\\+1/\\+1) counters on ${self}$`, 'i').exec(thing);
  if (onSelf !== null) {
    const key = onSelf[1]!.toLowerCase();
    return { count: (state, source) => state.instances[source]?.counters[key] ?? 0, phrase: `${key} counter on ${name}` };
  }
  if (/^creature cards in your graveyard$/i.test(thing)) {
    return {
      count: (state, _source, controller) => (state.zones?.[zoneKey(controller, 'graveyard')] ?? [])
        .filter((id) => { const inst = state.instances[id]; return inst !== undefined && hasType(characteristicsOf(state, inst).typeLine, 'creature'); }).length,
      phrase: 'creature card in your graveyard',
    };
  }
  const plural = /^([A-Za-z'-]+) (you control|on the battlefield)$/.exec(thing);
  if (plural === null) return null;
  const word = plural[1]!;
  const single = /ves$/.test(word) ? word.replace(/ves$/, 'f') : /ies$/.test(word) ? word.replace(/ies$/, 'y') : /s$/.test(word) ? word.replace(/s$/, '') : null;
  if (single === null) return null;
  const counted = `${single} ${plural[2]!}`;
  const count = manaCount(counted, name);
  return count === null ? null : { count, phrase: counted };
}

/** The one ability a sum line buys: one tap, several mana, exactly as the hand-written Sol Ring. */
function sumAbility(line: ManaLine): AbilityDef {
  return {
    cost: line.cost,
    description: line.combination === true
      ? `${line.printed}: Add ${line.combinationWords ?? ''}.${hurtsYou(line.damage)}${gainsLife(line.gains)}${spentOn(line.spendOnly)}`
      : line.per !== undefined
      ? `${line.printed}: Add ${line.per.where === true ? `X {${line.produces[0]}}, where X is` : `{${line.produces[0]}} for each`} ${line.per.phrase}.${hurtsYou(line.damage)}${gainsLife(line.gains)}${spentOn(line.spendOnly)}`
      : `${line.printed}: Add ${line.produces.map((t) => `{${t}}`).join('')}.${hurtsYou(line.damage)}${gainsLife(line.gains)}${spentOn(line.spendOnly)}`,
    produces: [...line.produces],
    ...(line.combination === true ? { combination: true as const } : {}),
    ...(line.per === undefined ? {} : { producesTimes: line.per.count }),
    ...painEffect(line.damage, undefined, line.gains),
    ...(line.spendOnly === undefined ? {} : { spendOnly: line.spendOnly }),
    // A printed condition (D921) binds a sum as it binds a single mana.
    ...(line.onlyIf === undefined ? {} : { activateOnlyIf: line.onlyIf }),
  };
}

/**
 * Every mana line on one permanent, folded into the abilities it should have.
 *
 * `intrinsic` is the mana a basic land type grants with nothing printed (CR 305.6), which is always
 * a choice. The rule for mixing is the conservative one: a sum line has to be the only mana the
 * permanent makes, because merging "taps for two colourless" with "taps for green" needs a
 * judgement about what the card does that this module has no way to make.
 *
 * Lines whose **costs** differ are refused for the same reason. A permanent with one free tap and
 * one that costs a life is making a choice this module would have to flatten into a single cost,
 * and flattening it in either direction prices the card wrong: free when it is not, or painful when
 * it need not be.
 */
function foldManaLines(
  name: string,
  intrinsic: readonly ManaType[],
  parsed: readonly ManaLine[],
): { abilities: AbilityDef[]; produces: ManaType[] } | { why: string } {
  if (parsed.some((p) => p.mode === 'runs')) return { why: `${name}: it adds one of several mana runs, read only line by line` };
  // The frozen rider and a printed condition are facts about one line, which the fold below groups by
  // damage alone (D920, D921).
  if (parsed.some((p) => p.freezes === true || p.onlyIf !== undefined) && (parsed.length > 1 || intrinsic.length > 0)) {
    return { why: `${name}: a line that keeps it tapped is read only line by line` };
  }
  /*
    A spending restriction is a fact about one line too (D783): Delighted Halfling's "{T}: Add {C}"
    beside its restricted "Add one mana of any color", folded, came out as one set of rows carrying
    the first line's (absent) restriction, which is mana that pays for anything. Read line by line.
  */
  if (parsed.some((p) => p.spendOnly !== undefined) && (parsed.length > 1 || intrinsic.length > 0)) {
    return { why: `${name}: a line with a spending restriction is read only line by line` };
  }
  const sums = parsed.filter((p) => p.mode === 'sum');
  if (sums.length > 0) {
    if (parsed.length > 1 || intrinsic.length > 0) {
      return { why: `${name}: it adds several mana and also adds mana some other way` };
    }
    const only = sums[0]!;
    return { abilities: [sumAbility(only)], produces: [...new Set(only.produces)] };
  }

  const first = parsed[0];
  if (first !== undefined && parsed.some((p) => !sameCost(p.cost, first.cost))) {
    return { why: `${name}: its mana abilities do not all cost the same` };
  }
  /*
    An intrinsic basic land type is free, so a printed ability that costs something cannot be folded
    in with it: a `Land — Swamp` that also taps for a life would be two different sources, and this
    builds one. Nothing prints that; it is refused rather than left to be discovered.
  */
  if (first !== undefined && intrinsic.length > 0 && !sameCost(first.cost, { tap: true })) {
    return { why: `${name}: a basic land type is free and its printed ability is not` };
  }
  /*
    **The damage is a fact about the line, not about the card**, and that is the one thing the fold
    could not express before D497. Adarkar Wastes prints two lines:

        {T}: Add {C}.
        {T}: Add {W} or {U}. Adarkar Wastes deals 1 damage to you.

    Tapping it for {C} costs nothing and tapping it for {W} costs a damage. The fold used to
    flatten both lines into one cost and one set of colours, so whichever line came first decided
    for all of them — the first version of this reader gave every pain land's colours no damage at
    all, which is a card that plays better than it reads (D362). The colours are grouped by their
    own line's damage instead.

    A colour printed on two lines with **different** damage is refused rather than guessed. Nothing
    prints it; it is named so that the day something does, it is an unread line and not a wrong one.
  */
  const damageFor = new Map<ManaType, number | undefined>();
  for (const type of intrinsic) damageFor.set(type, undefined);
  for (const line of parsed) {
    for (const type of line.produces) {
      if (damageFor.has(type) && damageFor.get(type) !== line.damage) {
        return { why: `${name}: it prints {${type}} both with and without damage` };
      }
      damageFor.set(type, line.damage);
    }
  }
  const produces = [...damageFor.keys()];
  return { abilities: tapAbilities(produces, first, damageFor), produces };
}

/**
 * One `{T}: Add …` line's abilities, for the **per-line** compiler path.
 *
 * `cardFromData` reads a card only when it can read *all* of it, so a pain land with a second
 * ability — Cephalid Coliseum, Barbarian Ring, Cabal Pit, Centaur Garden and the rest of the
 * Odyssey threshold cycle — falls through to `compile.ts`'s line-by-line path. **And that path had
 * no mana reader at all.** The generic activated-ability reader claimed the line instead, built an
 * ability out of the damage clause, and dropped the `Add {U}`: the compiled Coliseum tapped for
 * nothing. Strictly worse than refusing it, because a land that produces no mana is a land the bot
 * plays and then cannot use (D497).
 *
 * Found while writing the refusal rows for the damage reader, not by looking for it: two synthetic
 * rows that should have been turned down came back read, and following that answer to a real card
 * found eleven legal lands tapping for nothing.
 *
 * One line, so there is no fold and no cross-line merge: every colour on the line shares the line's
 * own damage, and `compile.ts` accumulates the abilities as it does any other fragment's. `null`
 * for a line this module cannot read, which leaves it exactly where it was.
 */
/**
 * Whether this line is a `{T}: Add …` mana ability at all, whatever follows it.
 *
 * The companion to `manaAbilitiesFromLine`, and the reason the pair exists rather than one
 * function: a line this says yes to and that one cannot read must be reported **unread**, not
 * handed to the general line reader. That reader will happily build an ability out of whatever
 * follows the mana and drop the mana itself, which is how Cephalid Coliseum came to tap for
 * nothing — and a land that produces no mana is worse than a land nobody read, because the bot
 * plays it and then cannot use it (D497).
 *
 * So: deliberately loose. It asks only "does this line promise mana?", and every line that does
 * either produces it or is refused out loud.
 */
export function isManaAbilityLine(line: string): boolean {
  return /^\{T\}(?:,\s*[^:]+)?:\s*Add\s/i.test(line.trim());
}

export function manaAbilitiesFromLine(line: string, name: string): readonly AbilityDef[] | null {
  const parsed = parseManaLine(line, name, true);
  if (parsed === null) return null;
  if (parsed.mode === 'runs') {
    return (parsed.runs ?? []).map((run, i) => {
      const per = parsed.perRun?.[i];
      return sumAbility({ ...parsed, mode: 'sum', produces: run, ...(per === undefined ? {} : { per }) });
    });
  }
  return parsed.mode === 'sum' ? [sumAbility(parsed)] : tapAbilities(parsed.produces, parsed);
}

/**
 * `produced_mana` as the cross-check, for every branch that reads a mana ability.
 *
 * Scryfall says which colours the card can make; if the text this module read disagrees in either
 * direction, this module has misread the card — a missing colour means an unparsed ability, and an
 * extra one means a parse that invented mana. The comparison is of **sets**, which is the most the
 * field can honestly support: it does not say how many, so it cannot confirm a sum.
 */
function manaMismatch(
  name: string,
  produces: readonly ManaType[],
  claimedRaw: readonly string[],
): string | null {
  const claimed = new Set(claimedRaw.map((c) => c.toUpperCase()));
  if (claimed.size === 0) return null;
  const mine = new Set<string>(produces);
  const missing = [...claimed].filter((c) => !mine.has(c));
  const extra = [...mine].filter((c) => !claimed.has(c));
  if (missing.length === 0 && extra.length === 0) return null;
  return `${name}: the data says it makes [${[...claimed].sort().join('')}]`
    + ` and its text reads as [${[...mine].sort().join('')}]`;
}

/**
 * A keyword line that is nothing but the keyword and a mana cost, parsed into the script field the
 * engine already reads for it.
 *
 * `scripts/measure/derivable.mjs` named this family. `printedKeywords` recognises a keyword as a
 * bare word, so `Flying` is read and `Morph {1}{G}` is not — it reads as a line with rules in it
 * and the card is refused. But morph, megamorph and echo are **fully implemented mechanics whose
 * only card-specific parameter is a cost**, and the cost is the one thing printed data states
 * exactly. That makes them the same shape of derivation as the mana ability and not the same shape
 * as anything below.
 *
 * ## The line this family is on, and why cycling is on the other side of it
 *
 * The next buckets the measurement names are "When ~ enters the battlefield, you gain 2 life" and
 * its twenty-odd siblings, and plain `Cycling {2}`. Those are **not** done here, and the reason is
 * worth stating because it is a rule rather than a backlog item:
 *
 * A morph cost is *data*. The engine already knows what morph does; the card supplies a number.
 * Nothing is being inferred, so nothing can be inferred wrongly — a misparse is a refusal, and the
 * tests below check both directions. "You gain 2 life" is *English*, and turning English into an
 * effect is the direction in which a card silently does less than it reads: no error, no failing
 * test, and a player loses a game to the engine rather than to their own misreading. This project
 * already has that rule written down for card text ("inventing the text of a real card is worse
 * than leaving the mechanic out") and this is its sibling: **inventing the effect of a real card is
 * worse than leaving it cardboard.**
 *
 * **Cycling is now done too, and the reason it was left out first was weaker than it sounded.** The
 * objection was that it needs an ability with an `effect` function rather than a data field, so
 * this module would have to reach into `effects.js`, and "a derived ability that runs code is a
 * different commitment from one that states a cost".
 *
 * That conflates two things. Cycling's effect is not inferred from the card's English: CR 702.29a
 * *defines* cycling as "Discard this card: Draw a card", so the only card-specific parameter is the
 * cost — exactly as with morph. Whether the engine happens to implement the mechanic as a script
 * field or as an ability carrying a function is a fact about the engine, not about how much is
 * being guessed. Nothing is guessed either way.
 *
 * It is also where the value is. Five of the eleven lands the pool refuses are cycling lands, so
 * teaching this moves lands from 61% to roughly 79% — and lands are where the measured share lives
 * (D332). The line that still holds is the one below it: "When this enters, you gain 2 life" is
 * English, and no keyword defines it.
 */
export function keywordWithCost(
  line: string,
): { field: 'morph' | 'echo'; mana: string; mega?: true; disguise?: true } | null {
  const match = /^(Morph|Megamorph|Disguise|Echo)\s+((?:\{[^}]*\})+)$/i.exec(line.trim());
  if (match === null) return null;
  const word = match[1]!.toLowerCase();
  const mana = match[2]!;
  /*
    An X in the cost (D1055): Warbreak Trumpeter's "Morph {X}{X}{R}". Turning a card face up pays no
    X here and keeps none for its triggers, so the cost would be {R} and its "create X Goblins" would
    make none. Refused, so the line is left for a human.
  */
  if (/\{X\}/i.test(mana)) return null;
  /*
    `Morph — Pay 3 life.` is in this pool and is deliberately not matched: the field takes an
    `AbilityCost` precisely because a morph cost is not always mana, but a cost this reader cannot
    parse is a cost it must not guess at. The regex requires mana symbols and nothing else.
  */
  if (word === 'echo') return { field: 'echo', mana };
  // Disguise is morph whose face-down creature has ward {2} (CR 702.168, D598).
  if (word === 'disguise') return { field: 'morph', mana, disguise: true };
  return word === 'megamorph' ? { field: 'morph', mana, mega: true } : { field: 'morph', mana };
}

/**
 * `Cycling {2}` — the cost of the one ability every cycling card has (CR 702.29a).
 *
 * Typeless cycling only. The printed variants that cycle for a *kind* of card — landcycling,
 * basic landcycling, "Swampcycling {2}" — search a library instead of drawing, which is a
 * different ability and a different prompt, so they are not matched and the card is refused.
 */
function cyclingCost(line: string): string | null {
  const match = /^Cycling\s+((?:\{[^}]*\})+)$/i.exec(line.trim());
  return match === null ? null : match[1]!;
}

/**
 * The ability a cycling cost buys, built the same way the hand-written cycling lands build theirs.
 *
 * `discardSelf` in the cost is what makes `legalActions` offer it from the **hand** rather than the
 * battlefield, which is the whole of the card: a land that is never a dead draw because its
 * late-game version is a cantrip.
 */
function cyclingAbility(cost: string): AbilityDef {
  return {
    cost: { mana: cost, discardSelf: true },
    // The keyword and not only its cost (D567): this is the third place a cycling ability is
    // built, and the one a derived land goes through — without the flag a Barren Moor read from
    // printed data would be discarded and never "cycled", and Drannith Healer would gain nothing.
    cycling: true,
    description: `Cycling ${cost} (${cost}, Discard this card: Draw a card.)`,
    effect: (c) => drawLater(c.state, c.controller, 1),
  };
}

const INTEGER = /^\d+$/;

/** The layouts this module will read. Everything else has faces, and faces have their own rules. */
const SINGLE_FACE_LAYOUTS = new Set(['normal', 'leveler', 'saga', 'class', 'host', 'augment']);

/**
 * Layouts that are not cards: tokens, emblems, art series, memorabilia.
 *
 * Refused with their own reason, which is the point. **They used to fall through to the multi-face
 * check and be refused as "layout token has more than one face"** — found by running the `--file`
 * arm of `scripts/measure/derivable.mjs` for the first time against a fixture with a token in it.
 * A token has exactly one face. The message was simply false, and on a real `oracle_cards` file —
 * which lists tokens as their own entries — it would have been false thousands of times, which is
 * the kind of thing that sends the next reader looking for a multi-face bug that does not exist.
 */
const NOT_CARDS = new Set(['token', 'double_faced_token', 'emblem', 'art_series', 'memorabilia']);

/**
 * Builds a playable card out of a data row, or says why it cannot.
 *
 * Pure: no database, no network, no registry. The caller decides what to do with a rejection — the
 * table's answer is to keep that card as cardboard, which is what it does today for every name.
 */
/**
 * A creature's printed size, or why this engine cannot give it one.
 *
 * Shared by `cardFromData` and the compiler (#317) on purpose, because the two used to disagree in
 * the worst possible direction. `cardFromData` refuses a `*`/`*` creature outright; `printedDef`
 * carried **no** power or toughness at all, so the compiler — which builds its `CardDef` from
 * `printedDef` — handed back every creature in the corpus with no printed size. `characteristicsOf`
 * reads a missing size as zero, so each of those 18,603 cards was a 0/0 that died to CR 704.5f the
 * instant it arrived. Found by D430, which started dealing compiled cards into real decks: the
 * cards stopped being cardboard and started being corpses, which is not an improvement.
 *
 * The split of responsibility is the fix. `printedDef` now carries the printed size as printed —
 * `*` and `1+*` included, which is what `CardDef.power` is a string for — and this function is the
 * one place that says whether that size is a number the engine can play. Both callers ask it, so
 * neither can be more generous than the other.
 *
 * Why a non-numeric size is refused rather than flagged for a human (D362): a size from a
 * characteristic-defining ability is not a line somebody can apply by hand afterwards. The card
 * would be a 0/0 and the state-based action would bin it before anybody had priority. Cardboard —
 * a card the player plays manually, with nothing automated — is strictly better, which is what the
 * probe behind `cardFromData`'s own refusal found.
 */
export function printedBody(
  name: string,
  row: CardDataRow,
): { readonly power: string; readonly toughness: string } | { readonly why: string } {
  const power = (row.power ?? '').trim();
  const toughness = (row.toughness ?? '').trim();
  if (power === '' || toughness === '') {
    return { why: `${name}: a creature with no printed power or toughness` };
  }
  /*
    `*`, `1+*` and `?` are printed values and the columns hold them (migration 0015 types them
    TEXT for exactly that reason) — but a size that comes from a characteristic-defining ability is
    a size this engine cannot compute. See the docblock for what shipping one costs.
  */
  if (!INTEGER.test(power) || !INTEGER.test(toughness)) {
    return { why: `${name}: its ${power}/${toughness} comes from an ability, not a number` };
  }
  return { power, toughness };
}

/**
 * A planeswalker's printed starting loyalty, or why this engine cannot give it one.
 *
 * The same defect as `printedBody`, one zone over and one step more fatal: loyalty counters are put
 * on from the printed number (CR 306.5b), and a planeswalker with none is a planeswalker at zero
 * loyalty, which CR 704.5i puts in the graveyard immediately. Two of the corpus's 327 planeswalkers
 * print a loyalty this cannot read; the other 325 print a number and are now given it.
 */
export function printedLoyalty(
  name: string,
  row: CardDataRow,
): { readonly loyalty: string } | { readonly why: string } {
  const loyalty = (row.loyalty ?? '').trim();
  if (loyalty === '') return { why: `${name}: a planeswalker with no printed loyalty` };
  if (!INTEGER.test(loyalty)) {
    return { why: `${name}: its starting loyalty of ${loyalty} is not a number` };
  }
  return { loyalty };
}

/**
 * The printed data as a `CardDef`, with no judgement at all about whether the engine can play it.
 *
 * Split out of `cardFromData` for the oracle-text compiler (#317), and the split is the point.
 * `cardFromData` answers one question — *is this card's text nothing but its data?* — and returns
 * `ok: false` the moment the answer is no, which it is for every instant, every planeswalker and
 * every creature with a paragraph. The compiler asks a different question: *how much of this card's
 * text can be turned into rules, and which lines could not?* It needs the printed data for a card
 * whose text it only partly reads, which is most cards, so the two questions cannot share one
 * all-or-nothing return.
 *
 * The four refusals kept here are the ones that mean **this row is not a single-face card at all**,
 * where there is no `CardDef` to hand back rather than a `CardDef` with unread text. Everything
 * past this point in `cardFromData` is the narrower question and belongs to it.
 */
export function printedDef(row: CardDataRow): { readonly def: CardDef } | { readonly why: string } {
  const name = (row.name ?? '').trim();
  if (name === '') return { why: 'the row has no name' };

  const typeLineText = (row.type_line ?? '').trim();
  if (typeLineText === '') return { why: `${name}: the row has no type line` };

  const layout = (row.layout ?? 'normal').trim().toLowerCase();
  if (NOT_CARDS.has(layout)) {
    return { why: `${name}: a ${layout.replace(/_/g, ' ')} is not a card` };
  }
  if (!SINGLE_FACE_LAYOUTS.has(layout)) {
    return { why: `${name}: layout ${layout} has more than one face` };
  }

  const colors = list(row.colors).map((c) => c.toUpperCase());
  const cmcRaw = row.cmc;
  const cmc = typeof cmcRaw === 'number' ? cmcRaw : Number(cmcRaw ?? 0);

  /*
    The printed size, carried as printed. Omitted rather than empty when the card has none, so a
    Lightning Bolt's def does not gain two blank fields — and carried for a land that is also a
    creature (Dryad Arbor), which this function cannot tell apart from any other land and does not
    need to. `printedBody` is what decides whether a size is one the engine can play.
  */
  const power = (row.power ?? '').trim();
  const toughness = (row.toughness ?? '').trim();
  const loyalty = (row.loyalty ?? '').trim();

  return {
    def: {
      name,
      typeLine: typeLineText,
      manaCost: (row.mana_cost ?? '').trim(),
      cmc: Number.isFinite(cmc) ? cmc : 0,
      oracleText: (row.oracle_text ?? '').trim(),
      colors,
      ...(power === '' ? {} : { power }),
      ...(toughness === '' ? {} : { toughness }),
      ...(loyalty === '' ? {} : { loyalty }),
      ...(row.image_uri ? { imageUri: row.image_uri } : {}),
      ...(row.id ? { scryfallId: row.id } : {}),
    },
  };
}

/** The rules lines of a card's text, reminder text stripped. Shared with the compiler (#317). */
export function printedRulesLines(oracleText: string | null | undefined): readonly string[] {
  return rulesLines(oracleText);
}

export function cardFromData(row: CardDataRow): Derivation {
  const printed = printedDef(row);
  if ('why' in printed) return { ok: false, why: printed.why };
  const base = printed.def;
  const name = base.name;
  const typeLineText = base.typeLine;

  const typeLine = parseTypeLine(typeLineText);
  const lines = rulesLines(row.oracle_text);

  // ── Planeswalkers and the cards whose text is their rules ──────────────────────────────────────
  if (hasType(typeLine, 'planeswalker')) {
    return { ok: false, why: `${name}: a planeswalker's loyalty abilities are its text` };
  }
  if (hasType(typeLine, 'instant') || hasType(typeLine, 'sorcery')) {
    return { ok: false, why: `${name}: an instant or sorcery is nothing but what its text does` };
  }

  // ── Lands and other mana sources ───────────────────────────────────────────────────────────────
  const isLand = hasType(typeLine, 'land');
  const basicTypes = typeLine.subtypes
    .map((s) => s.toLowerCase())
    .filter((s) => s in BASIC_LAND_MANA);

  if (isLand || basicTypes.length > 0) {
    /*
      A land's text is read in full, and only two kinds of line are allowed through: a mana ability
      this module can parse, and the card saying it enters tapped. Anything else is the card doing
      something, and a land that does something is a land this module does not understand.
    */
    let entersTapped = false;
    let cycling: string | null = null;
    let landMorph: { readonly cost: { readonly mana: string }; readonly mega?: true } | undefined;
    const parsed: ManaLine[] = [];
    for (const line of lines) {
      if (isEntersTappedLine(line, name)) { entersTapped = true; continue; }
      const cycle = cyclingCost(line);
      if (cycle !== null && cycling === null) { cycling = cycle; continue; }
      /*
        `Morph {2}` on a land, which is a Zoetic Cavern: a land you may instead cast face down as a
        2/2. The same reading the creature branch does, and allowed here because the mechanic is
        fully implemented and the card supplies only a cost — the pool's hand-written twin is this
        land's mana ability plus `morph: { cost: { mana: '{2}' } }` and nothing else.
      */
      const costed = keywordWithCost(line);
      if (costed !== null && costed.field === 'morph' && landMorph === undefined) {
        landMorph = {
          cost: { mana: costed.mana },
          ...(costed.mega === true ? { mega: true as const } : {}),
          ...(costed.disguise === true ? { disguise: true as const } : {}),
        };
        continue;
      }
      const mana = parseManaLine(line, name);
      if (mana === null) {
        return { ok: false, why: `${name}: cannot read the line "${line}"` };
      }
      parsed.push(mana);
    }

    /*
      The intrinsic ability of a basic land type, which is printed nowhere (CR 305.6). A Forest has
      no written abilities at all: its reminder text is dropped above, so `parsed` is empty and this
      is where its green mana comes from. A dual *typed* land — "Land — Forest Island" — gets both.
    */
    const intrinsic = basicTypes.map((s) => BASIC_LAND_MANA[s]!);
    const folded = foldManaLines(name, intrinsic, parsed);
    if ('why' in folded) return { ok: false, why: folded.why };
    if (folded.produces.length === 0) {
      return { ok: false, why: `${name}: nothing in its data says what mana it makes` };
    }

    /*
      `produced_mana` as the cross-check. Scryfall says which colours the card can make; if the
      text this module read disagrees in either direction, this module has misread the card — a
      missing colour means an unparsed ability, and an extra one means a parse that invented mana.
    */
    const mismatch = manaMismatch(name, folded.produces, list(row.produced_mana));
    if (mismatch !== null) return { ok: false, why: mismatch };

    return {
      ok: true,
      kind: basicTypes.length > 0 && parsed.length === 0 ? 'basic-land' : 'mana-source',
      def: base,
      script: {
        name,
        ...(entersTapped ? { entersTapped: true } : {}),
        ...(landMorph === undefined ? {} : { morph: landMorph }),
        /*
          Mana first, cycling after, matching the hand-written cycling lands. `manaSources` only
          looks at abilities with `produces`, so the order does not change what it finds — but a
          script a reader can compare to its hand-written twin is worth more than one they cannot.
        */
        abilities: cycling === null
          ? folded.abilities
          : [...folded.abilities, cyclingAbility(cycling)],
      },
    };
  }

  // ── Creatures ──────────────────────────────────────────────────────────────────────────────────
  if (hasType(typeLine, 'creature')) {
    const body = printedBody(name, row);
    if ('why' in body) return { ok: false, why: body.why };
    // `printedDef` already carried the printed size onto `base`; `body` is the judgement on it.
    const withBody = base;
    if (lines.length === 0) return { ok: true, kind: 'vanilla-creature', def: withBody };

    /*
      Keyword-only text. `printedKeywords` already reads these off an unscripted card, so the whole
      job here is deciding whether the text is *nothing but* keyword lines: it accepts a line only
      when every comma-separated part of it is a keyword it knows, so a line it skipped is a line
      with rules in it.
    */
    let morph: { readonly cost: { readonly mana: string }; readonly mega?: true } | undefined;
    let echo: { readonly cost: string } | undefined;
    const mana: ManaLine[] = [];
    const unread: string[] = [];
    for (const line of lines) {
      // Not a ward in the list (D659): "Flying, ward {2}" has a trigger in it, which `compileCard`
      // emits; read here as keyword-only it would be a drake with no ward.
      // Nor any other keyword `LIST_TRIGGER_PART` names (D1787): "Trample, haste, annihilator 1".
      if (printedKeywords(line).length > 0
        && !line.replace(/\([^)]*\)/g, '').split(/[,;]\s*/).some((part) => LIST_TRIGGER_PART.test(part.trim()))) continue;
      /*
        A mana dork. The ability is read exactly as a land's is — same parser, same cross-check
        below — because a Llanowar Elves and a Hagra Broodpit print the same line, and the engine
        makes no distinction either: `manaSources` walks the abilities on a permanent without
        caring what type it is. The one thing it does know is that a creature cannot be tapped the
        turn it arrives (CR 302.6), which is the whole difference between a dork and a land and is
        already handled.
      */
      const dork = parseManaLine(line, name);
      if (dork !== null) { mana.push(dork); continue; }
      const costed = keywordWithCost(line);
      if (costed === null) { unread.push(line); continue; }
      // A card printing the same costed keyword twice is a card this has not seen; refuse it
      // rather than silently keeping the second one.
      if (costed.field === 'echo') {
        if (echo !== undefined) { unread.push(line); continue; }
        echo = { cost: costed.mana };
      } else {
        if (morph !== undefined) { unread.push(line); continue; }
        morph = {
          cost: { mana: costed.mana },
          ...(costed.mega === true ? { mega: true as const } : {}),
          ...(costed.disguise === true ? { disguise: true as const } : {}),
        };
      }
    }
    if (unread.length > 0) {
      return { ok: false, why: `${name}: cannot read the line "${unread[0]}"` };
    }
    if (morph === undefined && echo === undefined && mana.length === 0) {
      return { ok: true, kind: 'keyword-creature', def: withBody };
    }

    const dorkMana = mana.length === 0 ? null : foldManaLines(name, [], mana);
    if (dorkMana !== null && 'why' in dorkMana) return { ok: false, why: dorkMana.why };
    if (dorkMana !== null) {
      const mismatch = manaMismatch(name, dorkMana.produces, list(row.produced_mana));
      if (mismatch !== null) return { ok: false, why: mismatch };
    }

    return {
      ok: true,
      kind: dorkMana === null ? 'costed-keyword-creature' : 'mana-creature',
      def: withBody,
      script: {
        name,
        ...(morph === undefined ? {} : { morph }),
        ...(echo === undefined ? {} : { echo }),
        ...(dorkMana === null ? {} : { abilities: dorkMana.abilities }),
      },
    };
  }

  // ── Any other permanent ────────────────────────────────────────────────────────────────────────
  if (hasType(typeLine, 'artifact') || hasType(typeLine, 'enchantment') || hasType(typeLine, 'battle')) {
    /*
      An Aura with no text would be an Aura that enchants nothing, which the engine models through
      `CardScript.aura` and cannot infer. A blank artifact or enchantment, meanwhile, really is a
      permanent that sits there — legal, occasionally printed, and nothing can go wrong with it.
    */
    if (typeLine.subtypes.some((s) => s.toLowerCase() === 'aura')) {
      return { ok: false, why: `${name}: an Aura has to say what it enchants` };
    }
    if (lines.length === 0) return { ok: true, kind: 'blank-permanent', def: base };

    /*
      A mana rock, read with the land's parser. This branch used to refuse any text at all, which
      meant a Sol Ring — one line, a quantity stated exactly, and a hand-written twin in this pool
      that is that line and nothing else — was cardboard. Every other line is still a refusal, so
      a Mind Stone (a rock whose second ability sacrifices it for a card) stays cardboard, which is
      correct: half of that card is not the card.
    */
    const rock: ManaLine[] = [];
    for (const line of lines) {
      const parsedLine = parseManaLine(line, name);
      if (parsedLine === null) return { ok: false, why: `${name}: cannot read the line "${line}"` };
      rock.push(parsedLine);
    }
    const folded = foldManaLines(name, [], rock);
    if ('why' in folded) return { ok: false, why: folded.why };
    const mismatch = manaMismatch(name, folded.produces, list(row.produced_mana));
    if (mismatch !== null) return { ok: false, why: mismatch };

    return {
      ok: true,
      kind: 'mana-source',
      def: base,
      script: { name, abilities: folded.abilities },
    };
  }

  return { ok: false, why: `${name}: ${typeLineText} is not a card shape this reads` };
}

/*
  There was a `tallyDerivations(rows)` here, and it is gone on purpose.

  It counted a batch by kind and collected the refusal reasons — the obvious companion to
  `cardFromData`, and exactly the shape of API that gets written because it seems like it will be
  wanted. Nothing wanted it. `scripts/measure/derivable.mjs` needs the share **by card type** and
  the refused lines **grouped by what they open with**, because those are the two readings that are
  actually useful, and neither belongs in this package: they are how a report is laid out, not what
  a card is. So the script walks `cardFromData` itself and `tallyDerivations` had exactly one
  caller, its own test.

  A test over an export nobody calls is the same thing this session has spent the day finding: it
  passes, it is green, and the only thing it proves is that the speculation compiles. Deleted rather
  than left for the next reader to wonder whether something depends on it. The real "what did this
  list derive" answer is `CustomDeckResult.fromData`, which a caller does read.
*/
