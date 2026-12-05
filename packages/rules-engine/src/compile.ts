/**
 * The oracle-text compiler: how much of a card's printed text can this engine turn into rules, and
 * **which lines could not** (#317).
 *
 * ## The question this answers, and why `cardFromData` could not
 *
 * `fromCardData.ts` asks whether a card's text is *nothing but* its data — a vanilla creature, a
 * readable mana source, a creature whose whole text is keywords. That is an all-or-nothing
 * question, and it has to be: it returns a `CardDef` plus a complete `CardScript` or it returns a
 * refusal. Measured on the engine's own pool, it says yes to 15% of cards.
 *
 * The other 85% are not a wall. A Murderous Redcap is persist plus one sentence; a Basilica
 * Screecher is flying plus extort; a Mystic Remora is cumulative upkeep plus one triggered ability.
 * For every one of those, *some* of the text is already machinery this engine has. The question
 * worth asking at the scale of every card ever printed is therefore not "all or nothing" but "how
 * much, and what is left" — and the answer is only useful if the leftovers are **named**, because
 * a ranked list of the sentences nothing can read is the work queue for everything after this.
 *
 * Hybrid automation (D362) is what makes a partial answer worth having. A card the engine only
 * partly reads is dealt into an automated game and flagged; before that change it would have
 * dropped the whole table out of automation, and "60% of this card" would have been worth nothing.
 *
 * ## Where it sits, and why it is its own module
 *
 * `scripts.ts` imports `fromCardData.ts`. The compiler needs both — the printed data from one and
 * the parameterised builders from the other — so it cannot live in either without making that
 * dependency a cycle. It sits above both, and `customDeck.ts` is above it again.
 *
 * ## What it does not claim
 *
 * A line this reports as **compiled** is one it turned into rules the engine runs. A line it
 * reports as **uncompiled** is one nothing here could read; the card is still dealt, still has its
 * printed data, and still plays — see `coverage.ts` — but that line does not happen. The honest
 * reading of a card with any uncompiled line is "this card is partly automated", and nothing in
 * this module says otherwise.
 *
 * The compiler never invents text. Every rule it emits comes from a builder in `scripts.ts` that a
 * hand-written card in the pool already uses, with arguments read off the printed line. Inventing
 * the text of a real card is worse than leaving the mechanic out (D259).
 */
import type { CardDef, CardFaces } from './cards.js';
import { costValue, parseManaCost } from './mana.js';
import { hasType, isCreatureType, isPrintedAbilityLine, parseTypeLine, printedKeywords, LEVEL_BAND_HEADER, LIST_TRIGGER_PART } from './characteristics.js';
import {
  cardFromData, intrinsicManaAbilities, isManaAbilityLine, manaAbilitiesFromLine, printedBody, printedDef,
  printedLoyalty, printedRulesLines,
  type CardDataRow, type CardFaceRow, type DerivedKind,
} from './fromCardData.js';
import {
  cardNameDecision, championTriggers, classLevelAbility, embalm, enterChoiceDecision, epithetAliasOf, eternalize, isKeywordDeclaration, levelUpAbility, lineScriptFor, numberDecision, withEpithetAlias, withXPayable,
  manaSpentScryTrigger, modalTriggerFor, modalAbilityFor, dieTableFor, spellScriptFor, stationAbility, wholeCardShapeFor, type ChoiceAim,
  attachmentRider, withoutAbilityWord,
} from './scripts.js';
import type { AbilityDef, CardScript, TriggerDef } from './scriptTypes.js';
import { CHOSEN_COLOR, CHOSEN_TYPE, KICKED, copyAsToken, pump } from './effects.js';

/**
 * Which choice a card asks as it enters (D641), off its printed lines: a creature type, a colour, or
 * none — and the colour it may not be, for "a color other than green" (D642).
 */
function enterChoiceOf(lines: readonly string[]): { kind: 'creature-type' | 'color'; except?: string } | null {
  for (const line of lines) {
    const m = /^(?:.+ enters tapped\. )?As .+ enters(?: the battlefield)?, choose an? (creature type|color)(?: other than (white|blue|black|red|green))?\.?$/i.exec(line.trim());
    if (m !== null) {
      return {
        kind: m[1]!.toLowerCase() === 'color' ? 'color' : 'creature-type',
        ...(m[2] === undefined ? {} : { except: m[2].toLowerCase() }),
      };
    }
  }
  return null;
}

/** Which choice a line's fragment reads (D641): "the chosen type", "the chosen color", or neither. */
function choiceReadBy(fragment: Partial<CardScript>): 'creature-type' | 'color' | null {
  const json = JSON.stringify(fragment.statics ?? []);
  // A trigger's event is plain data, so "…a spell of the chosen color" shows in it too (D643).
  const events = JSON.stringify((fragment.triggers ?? []).map((t) => t.on));
  if (json.includes(JSON.stringify(CHOSEN_TYPE)) || events.includes('"ofChosen":"type"')) return 'creature-type';
  if (json.includes('"chosenColor"') || json.includes(JSON.stringify(CHOSEN_COLOR)) || events.includes('"ofChosen":"color"')) return 'color';
  return null;
}

/**
 * Which way the bot's answer should point (D641): at an opponent's tribe when a chosen-type static
 * shrinks or locks creatures, away from the colour a protection static names, otherwise at the
 * controller's own deck.
 */
function choiceAimOf(statics: CardScript['statics'], triggers?: CardScript['triggers']): ChoiceAim {
  /*
    A cast trigger that watches **other players'** spells of the chosen colour or type (D643) —
    Curse of Wizardry's "that player loses 1 life", Jeweled Torque's tax — is pointed at what the
    opponents cast. Naming its own controller's colour would make Curse of Wizardry a curse on them.
  */
  for (const trigger of triggers ?? []) {
    if (trigger.on.kind === 'spell-cast' && trigger.on.ofChosen !== undefined && (trigger.on.by ?? 'you') !== 'you') {
      return 'hostile';
    }
  }
  for (const entry of statics ?? []) {
    if (entry.chosenColor === 'protection') return 'protection';
    const chosenScope = typeof entry.scope === 'object'
      && (('subtype' in entry.scope && entry.scope.subtype === CHOSEN_TYPE)
        || ('color' in entry.scope && entry.scope.color === CHOSEN_COLOR));
    if (chosenScope) {
      const e = entry.effect;
      if ((e.power ?? 0) < 0 || (e.toughness ?? 0) < 0 || e.doesntUntap === true || e.cantBlock === true || e.cantAttack === true) {
        return 'hostile';
      }
    }
  }
  return 'friendly';
}
import type { LevelBand } from './cards.js';
import type { GameState } from './types.js';

/** A printed line, and why nothing could turn it into rules. */
export interface UnreadLine {
  readonly line: string;
  /**
   * `no-reader` — nothing in the compiler recognises this line's shape at all. The common case, and
   * the one whose grouped counts are the work queue.
   *
   * `field-conflict` — a reader recognised it, but applying it would overwrite a field another line
   * had already set to something else. Reported rather than resolved: two printed lines disagreeing
   * about one script field means this module has misread one of them, and picking a winner would
   * hide that behind a card that half works.
   *
   * `unimplemented-keyword` — the line is a keyword ability declaration (`Miracle {R}`, `Equip
   * {1}`) that `keywordScriptFor` has no builder for. Counted apart from `no-reader` because it is
   * a different kind of incomplete: a keyword is a **cost or a modifier**, so the card still plays
   * and what is missing is one way to cast or use it. An unread *sentence* means the card cannot be
   * played automatically at all. Conflating the two would make any badge built on this lie in one
   * direction or the other — see `isKeywordDeclaration`.
   */
  readonly why: 'no-reader' | 'field-conflict' | 'unimplemented-keyword';
}

export interface Compiled {
  readonly ok: true;
  /** The printed data, always — the compiler's output is additive to it. */
  readonly def: CardDef;
  /** The rules it built, or undefined when it built none. */
  readonly script?: CardScript;
  /** The printed lines it turned into rules, as printed. */
  readonly compiled: readonly string[];
  /** The printed lines it could not, as printed, each with a reason. */
  readonly unread: readonly UnreadLine[];
  /**
   * How the script was arrived at.
   *
   * `whole-card` — `cardFromData` read the entire card; this is its verdict, unchanged, and `kind`
   * says which shape it recognised. `lines` — the compiler read some of the card's lines itself,
   * whether keywords or triggered abilities. `printed-only` — it read none, and the card is printed
   * data and nothing else.
   */
  readonly source: 'whole-card' | 'lines' | 'printed-only';
  readonly kind?: DerivedKind;
}

export type Compilation = Compiled | { readonly ok: false; readonly why: string };

/** Whether every printed line became rules — which is not the same as "this card works". */
export function fullyCompiled(result: Compilation): boolean {
  return result.ok && result.unread.length === 0;
}

/**
 * The script fields that are **lists of printed abilities**, where two lines each contributing one
 * is the card rather than a disagreement.
 *
 * A permanent's triggered and activated abilities are each printed one per line, and a card with
 * two of either is ordinary — a pain land prints `{T}: Add {C}.` and `{T}, Pay 1 life: Add {B}.`,
 * and both are real. So these accumulate. Every other field is a single fact about the card (its
 * size, its keywords, what it enchants), and two lines setting one of those to different values
 * means a line was misread.
 *
 * `abilities` was missing from this set until a two-ability land was compiled for the first time:
 * the second line read correctly and was then reported as a `field-conflict` against the first.
 * `statics` is here for the same reason before a card needs it — a permanent with two printed
 * continuous abilities is ordinary, and nothing about the list says they must arrive together.
 *
 * And `costModifiers` (D1229), a list for the same reason: Grand Arbiter Augustin IV prints three
 * of them on three lines ("White spells you cast cost {1} less", "Blue spells …", "Spells your
 * opponents cast cost {1} more"), and the second was refused as a conflict with the first.
 */
// And `equipCosts` (D1461), a list for the same reason: two lines that change equip costs must not conflict.
const ACCUMULATING = new Set(['triggers', 'abilities', 'statics', 'costModifiers', 'equipCosts', 'abilityCostChanges']);

/**
 * Merges one line's fragment into the script being built.
 *
 * Abilities accumulate; every other field is set once. A second line setting an already-set field
 * to a different value is refused and reported, for the reason `UnreadLine.why` gives.
 */
/**
 * A keyword list with ward in it, as the ward triggers it needs (D659), or `null` when the line is
 * not one: at least one other part, every other part a printed part, and every ward part read.
 */
function wardInList(line: string, name: string): Partial<CardScript> | 'refused' | null {
  const parts = line.replace(/\([^)]*\)/g, '').split(/[,;]\s*/).map((part) => part.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  // D1787: any keyword `LIST_TRIGGER_PART` names, not ward alone. A part that is neither leaves the
  // line to the readers after this one ("Ward—{2}, Pay 2 life" is one ward with a comma in its
  // cost), and so does the printed reader, which refuses that part too. But once every other part
  // is printed, the line is this reader's: `printedParts` reads it without the trigger part, so
  // falling through would compile it with the trigger missing. A trigger that does not read refuses it.
  const wards = parts.filter((part) => LIST_TRIGGER_PART.test(part));
  if (wards.length === 0) return null;
  if (!parts.every((part) => LIST_TRIGGER_PART.test(part) || isPrintedAbilityLine(part, name))) return null;
  const triggers: NonNullable<CardScript['triggers']>[number][] = [];
  for (const part of wards) {
    const read = lineScriptFor(part, name);
    if (read === null || Object.keys(read).some((key) => key !== 'triggers')) return 'refused';
    triggers.push(...(read.triggers ?? []));
  }
  return { triggers };
}

function merge(
  into: Record<string, unknown>,
  fragment: Partial<CardScript>,
): 'merged' | 'conflict' {
  const entries = Object.entries(fragment);
  // Checked before anything is written, so a refused fragment leaves no half of itself behind.
  for (const [key, value] of entries) {
    if (ACCUMULATING.has(key)) continue;
    if (key in into && JSON.stringify(into[key]) !== JSON.stringify(value)) return 'conflict';
  }
  for (const [key, value] of entries) {
    if (ACCUMULATING.has(key)) {
      const existing = (into[key] ?? []) as readonly unknown[];
      into[key] = [...existing, ...(value as readonly unknown[])];
      continue;
    }
    into[key] = value;
  }
  return 'merged';
}

/**
 * **A leveler's bands, read** (D636, CR 711).
 *
 * `levelBands` and `levelUpAbility` have carried Student of Warfare and Beastbreaker since D572; what
 * was missing was a reader, so all 26 legal levelers were unread from their first `LEVEL` header
 * down. The card's text is the header line "Level up {cost}", then bands: `LEVEL n-m` or `LEVEL n+`,
 * a size line, and the lines the creature has while in that band (CR 711.2).
 *
 * - A line that is **only keywords** goes on the band (`LevelBand.keywords`), which is where
 *   `characteristicsOf` already looks.
 * - Any other line is read by the ordinary line reader and then **scoped to the band**: an activated
 *   ability gets an `activateOnlyIf` on the level count, a trigger a `condition`, and a static a
 *   `source-has-counter` `while` with its upper edge. Brimstone Mage's 1-damage ping exists only at
 *   levels 1-2 and its 3-damage one only at 3+, which is the card.
 * - Anything else — a line no reader has, a static that already has a condition, a fragment that is
 *   more than abilities, triggers and plain statics — refuses the whole reading, and the tail stays
 *   unread as before (D572). Half a leveler is the Brimstone Mage problem D572 fixed.
 */
function readLevelBands(lines: readonly string[], first: number, name: string): {
  readonly bands: readonly LevelBand[];
  readonly fragment: Record<string, unknown>;
  readonly claimed: readonly string[];
} | null {
  const header = lines.findIndex((line) => /^Level up ((?:\{[^}]+\})+)/.test(line.trim()));
  if (header < 0 || header > first) return null;
  const cost = /^Level up ((?:\{[^}]+\})+)/.exec(lines[header]!.trim())![1]!;
  const bands: LevelBand[] = [];
  const abilities: AbilityDef[] = [levelUpAbility(cost)];
  const triggers: TriggerDef[] = [];
  const statics: unknown[] = [];
  let index = first;
  while (index < lines.length) {
    const band = /^LEVEL (\d+)(?:-(\d+)|\+)$/.exec(lines[index]!.trim());
    if (band === null) return null;
    const size = /^(\d+)\/(\d+)$/.exec((lines[index + 1] ?? '').trim());
    if (size === null) return null;
    const from = Number(band[1]);
    const to = band[2] === undefined ? undefined : Number(band[2]);
    const inBand = (state: GameState, id: string): boolean => {
      const level = state.instances[id]?.counters['level'] ?? 0;
      return level >= from && (to === undefined || level <= to);
    };
    const keywords: string[] = [];
    index += 2;
    for (; index < lines.length && !/^LEVEL /.test(lines[index]!.trim()); index++) {
      const line = lines[index]!;
      const words = printedKeywords(line);
      const parts = line.replace(/\([^)]*\)/g, '').split(/,\s*/).map((part) => part.trim()).filter((part) => part !== '');
      if (words.length > 0 && words.length === parts.length) { keywords.push(...words); continue; }
      const read = lineScriptFor(line, name);
      if (read === null) return null;
      /*
        Only the three lists a band can scope. A line that hands an ability to something else
        (`grantedTriggers`, `grantedAbilities`) is refused here, not read: the grant would be indexed
        by a static that a band condition cannot carry, and it would not be this card's ability.
      */
      for (const key of Object.keys(read)) {
        if (!['abilities', 'triggers', 'statics'].includes(key)) return null;
      }
      for (const ability of read.abilities ?? []) {
        const prior = ability.activateOnlyIf;
        abilities.push({
          ...ability,
          activateOnlyIf: (state, source, controller) => inBand(state, source)
            && (prior === undefined || prior(state, source, controller)),
        });
      }
      for (const trigger of read.triggers ?? []) {
        const prior = trigger.condition;
        triggers.push({ ...trigger, condition: (c) => inBand(c.state, c.source) && (prior === undefined || prior(c)) });
      }
      for (const fixed of read.statics ?? []) {
        const effect = ((fixed as unknown as { effect?: Record<string, unknown> }).effect) ?? {};
        if (effect['while'] !== undefined || effect['grants'] !== undefined || effect['grantsAbilities'] !== undefined) return null;
        statics.push({
          ...fixed,
          effect: {
            ...effect,
            while: { kind: 'source-has-counter', counter: 'level', atLeast: from, ...(to === undefined ? {} : { below: to + 1 }) },
          },
        });
      }
    }
    bands.push({ from, power: Number(size[1]), toughness: Number(size[2]), ...(keywords.length === 0 ? {} : { keywords }) });
  }
  return {
    bands,
    fragment: {
      levelUp: { cost },
      abilities,
      ...(triggers.length === 0 ? {} : { triggers }),
      ...(statics.length === 0 ? {} : { statics }),
    },
    claimed: [lines[header]!, ...lines.slice(first)],
  };
}

/**
 * **A Spacecraft's station bands, read** (D637, CR 721): the same scoping as a leveler's (D636), on
 * charge counters, with three differences the rules make.
 *
 * - There is no size line under a header. A Spacecraft's printed power and toughness belong to its
 *   **last** band, where "It's an artifact creature at N+" — so that band is marked `creature`, and
 *   a Spacecraft printed with no size never becomes one.
 * - The bands are **cumulative**: each is "as long as it has N or more charge counters" with no
 *   upper edge, so at 8 counters the 2+ lines and the 8+ lines all apply. Scoped abilities ask only
 *   the lower edge, and a band's keywords include every lower band's, because `levelBandOf` picks
 *   one band.
 * - The ability that adds the counters is the "Station" line, built by `stationAbility`.
 */
function readStationBands(lines: readonly string[], first: number, name: string, size: { power: number; toughness: number } | null): {
  readonly bands: readonly LevelBand[];
  readonly fragment: Record<string, unknown>;
  readonly claimed: readonly string[];
} | null {
  const header = lines.findIndex((line) => /^Station(?:\s*\(.*\))?$/.test(line.trim()));
  if (header < 0 || header > first) return null;
  const bands: LevelBand[] = [];
  const abilities: AbilityDef[] = [stationAbility()];
  const triggers: TriggerDef[] = [];
  const statics: unknown[] = [];
  const keywords: string[] = [];
  let index = first;
  while (index < lines.length) {
    const band = /^STATION (\d+)\+$/.exec(lines[index]!.trim());
    if (band === null) return null;
    const from = Number(band[1]);
    const charged = (state: GameState, id: string): boolean => (state.instances[id]?.counters['charge'] ?? 0) >= from;
    index += 1;
    for (; index < lines.length && !/^STATION /.test(lines[index]!.trim()); index++) {
      const line = lines[index]!;
      const words = printedKeywords(line);
      const parts = line.replace(/\([^)]*\)/g, '').split(/,\s*/).map((part) => part.trim()).filter((part) => part !== '');
      if (words.length > 0 && words.length === parts.length) { keywords.push(...words); continue; }
      const read = lineScriptFor(line, name);
      if (read === null) return null;
      // As for a leveler: a grant (`grantedTriggers`, `grantedAbilities`) cannot be scoped, so it refuses.
      for (const key of Object.keys(read)) {
        if (!['abilities', 'triggers', 'statics'].includes(key)) return null;
      }
      for (const ability of read.abilities ?? []) {
        const prior = ability.activateOnlyIf;
        abilities.push({ ...ability, activateOnlyIf: (state, source, controller) => charged(state, source) && (prior === undefined || prior(state, source, controller)) });
      }
      for (const trigger of read.triggers ?? []) {
        const prior = trigger.condition;
        triggers.push({ ...trigger, condition: (c) => charged(c.state, c.source) && (prior === undefined || prior(c)) });
      }
      for (const fixed of read.statics ?? []) {
        const effect = ((fixed as unknown as { effect?: Record<string, unknown> }).effect) ?? {};
        if (effect['while'] !== undefined || effect['grants'] !== undefined || effect['grantsAbilities'] !== undefined) return null;
        statics.push({ ...fixed, effect: { ...effect, while: { kind: 'source-has-counter', counter: 'charge', atLeast: from } } });
      }
    }
    bands.push({
      from, counter: 'charge', power: size?.power ?? 0, toughness: size?.toughness ?? 0,
      ...(keywords.length === 0 ? {} : { keywords: [...new Set(keywords)] }),
    });
  }
  if (bands.length === 0) return null;
  if (size !== null) bands[bands.length - 1] = { ...bands[bands.length - 1]!, creature: true };
  return {
    bands,
    fragment: {
      abilities,
      ...(triggers.length === 0 ? {} : { triggers }),
      ...(statics.length === 0 ? {} : { statics }),
    },
    claimed: [lines[header]!, ...lines.slice(first)],
  };
}

/**
 * **A Class's levels, read** (D638, CR 716). From the first "{cost}: Level N" header to the end of the
 * card, each header is the ability that gains that level (`classLevelAbility`), and the lines under
 * it are abilities the Class has **from that level on** — cumulative, like station. Scoped as D636
 * scopes a band, on `CardInstance.classLevel`: activated abilities through `activateOnlyIf`,
 * triggers through `condition`, statics through a `source-class-level` `while`. Anything that cannot
 * be scoped refuses the reading, and the tail stays unread as D620 left it.
 */
function readClassLevels(lines: readonly string[], first: number, name: string): {
  readonly fragment: Record<string, unknown>;
  readonly claimed: readonly string[];
} | null {
  const abilities: AbilityDef[] = [];
  const triggers: TriggerDef[] = [];
  const statics: unknown[] = [];
  const equipCosts: NonNullable<CardScript['equipCosts']>[number][] = [];
  // D2020: cost changes, gated by their source's level, and the statics `staticsOf` reads, by key.
  const costModifiers: NonNullable<CardScript['costModifiers']>[number][] = [];
  const gatedKeys: Record<string, unknown> = {};
  const classLevelKeys: Record<string, number> = {};
  const GATED = ['additionalLands', 'lookAtTop', 'landsFromTop', 'spellsFromTop'];
  let index = first;
  while (index < lines.length) {
    const header = /^((?:\{[^}]+\})+): Level (\d+)$/i.exec(lines[index]!.trim());
    if (header === null) return null;
    const level = Number(header[2]);
    if (level < 2) return null;
    abilities.push(classLevelAbility(header[1]!, level));
    const reached = (state: GameState, id: string): boolean => {
      const inst = state.instances[id];
      return inst !== undefined && inst.zone === 'battlefield' && (inst.classLevel ?? 1) >= level;
    };
    index += 1;
    for (; index < lines.length && !/^(?:\{[^}]+\})+: Level \d+$/i.test(lines[index]!.trim()); index++) {
      const read = lineScriptFor(lines[index]!, name);
      if (read === null) return null;
      // A grant (`grantedTriggers`, `grantedAbilities`) cannot be scoped, so it refuses, as in a band.
      for (const key of Object.keys(read)) {
        if (!['abilities', 'triggers', 'statics', 'equipCosts', 'costModifiers', ...GATED].includes(key)) return null;
        // One level for each such key: a second would need two gates on one field.
        if (GATED.includes(key)) {
          if (key in gatedKeys) return null;
          gatedKeys[key] = (read as Record<string, unknown>)[key];
          classLevelKeys[key] = level;
        }
      }
      for (const mod of read.costModifiers ?? []) {
        costModifiers.push({ ...mod, applies: (state, caster, card, source) => source !== undefined && reached(state, source) && mod.applies(state, caster, card, source) });
      }
      // An equip cost change (D1461) is asked as it applies, so it is scoped there.
      for (const change of read.equipCosts ?? []) {
        equipCosts.push({ ...change, applies: (state, seat, equipment, target, source) => reached(state, source) && change.applies(state, seat, equipment, target, source) });
      }
      for (const ability of read.abilities ?? []) {
        const prior = ability.activateOnlyIf;
        abilities.push({ ...ability, activateOnlyIf: (state, source, controller) => reached(state, source) && (prior === undefined || prior(state, source, controller)) });
      }
      for (const trigger of read.triggers ?? []) {
        const prior = trigger.condition;
        triggers.push({ ...trigger, condition: (c) => reached(c.state, c.source) && (prior === undefined || prior(c)) });
      }
      for (const fixed of read.statics ?? []) {
        const effect = ((fixed as unknown as { effect?: Record<string, unknown> }).effect) ?? {};
        if (effect['while'] !== undefined || effect['grants'] !== undefined || effect['grantsAbilities'] !== undefined) return null;
        statics.push({ ...fixed, effect: { ...effect, while: { kind: 'source-class-level', atLeast: level } } });
      }
    }
  }
  if (abilities.length === 0) return null;
  return {
    fragment: {
      abilities,
      ...(triggers.length === 0 ? {} : { triggers }),
      ...(statics.length === 0 ? {} : { statics }),
      ...(equipCosts.length === 0 ? {} : { equipCosts }),
      ...(costModifiers.length === 0 ? {} : { costModifiers }),
      ...gatedKeys,
      ...(Object.keys(classLevelKeys).length === 0 ? {} : { classLevelKeys }),
    },
    claimed: lines.slice(first),
  };
}

/**
 * Why a line went unread, for the two paths that cannot already tell.
 *
 * Both of them have already asked the readers and been refused; the only question left is which
 * kind of incomplete this is, and `isKeywordDeclaration` is the one thing that can say. Asking it
 * here rather than inside each path is what keeps the spell path and the permanent path reporting
 * the same line the same way.
 */
function reasonFor(line: string): 'no-reader' | 'unimplemented-keyword' {
  return isKeywordDeclaration(line) ? 'unimplemented-keyword' : 'no-reader';
}

/** A printed size this engine can use as a number. Mirrors `fromCardData`'s own test. */
const INTEGER = /^\d+$/;

/**
 * Why this creature cannot be given a size, or `null` if it can.
 *
 * The printed number is enough on its own for 18,370 of the corpus's 18,603 creatures. The other
 * 233 print `*` or `1+*`, and for those the size is a characteristic-defining ability: playable
 * exactly when the compiler read one, which is why this is asked after the lines rather than
 * before them.
 *
 * `definesSize` always supplies the power and supplies the toughness unless it says
 * `applies: 'power'` — Enigma Drake is a `*`/`4`, whose printed toughness is a real number and
 * whose power is the count. So the two halves are checked separately: a card whose power is read
 * off the board and whose toughness is a `*` nothing read would still be a creature with zero
 * toughness, and zero toughness is the same CR 704.5f death as a 0/0.
 */
function unsizeable(
  name: string,
  row: CardDataRow,
  statics: unknown,
): string | null {
  const defines = (Array.isArray(statics) ? statics : [])
    .map((entry) => (entry as { effect?: { definesSize?: { applies?: string } } })?.effect)
    .find((effect) => effect?.definesSize !== undefined)?.definesSize;
  const body = printedBody(name, row);
  if (!('why' in body)) return null;
  if (defines === undefined) return body.why;
  // The count covers the power and the toughness unless the ability names one of them; the other
  // has to be printed as a number (D976 adds the toughness-only mirror).
  if (defines.applies === undefined || defines.applies === 'both') return null;
  const other = defines.applies === 'power' ? (row.toughness ?? '').trim() : (row.power ?? '').trim();
  return INTEGER.test(other)
    ? null
    : `${name}: its ${defines.applies} is a count but its ${defines.applies === 'power' ? 'toughness' : 'power'} of ${other || '(none)'} is not a number`;
}

/**
 * Compilations already built, by the data they were built from.
 *
 * ## Why a cache, measured rather than assumed
 *
 * Compiling a card is read-only work over its printed text, and 99 of them cost **14.65 ms** —
 * which was fine while the only caller was a measuring script and became a problem the moment a
 * pasted deck was resolved through this function. `apps/realtime` rebuilds a seat's deck from its
 * list on **every action**, and builds every seat's summary on **every snapshot**, so a four-seat
 * pod paid that cost five times a move: with the 25-move write bound (D325) that is over a second
 * of compiling for one client message, all of it producing the identical answer.
 *
 * So: memoised, and the same 99 cards cost 0.37 ms on the second build. The cache is what makes
 * reading a pasted deck out of the card table affordable at all.
 *
 * ## The key is the whole row, deliberately
 *
 * Not the name. Two rows can carry the same name and different text — a hand-written pool card and
 * its corpus row, a corpus loaded twice from different sources, a test fixture built to probe one
 * clause — and a cache keyed on the name would hand the second caller the first one's card. That
 * is not a stale cache, it is a card with the wrong rules, and it would be invisible: the
 * compilation it returns is internally consistent and reads perfectly well.
 *
 * `JSON.stringify` of the row captures every field this function reads and several it does not,
 * which is the right way round: a key that is too specific costs a miss, and a miss costs 0.15 ms.
 * Field order affects the string, so two rows with the same fields in a different order miss rather
 * than collide — again the safe direction.
 *
 * ## Safe to cache because a `Compilation` is immutable
 *
 * The returned object is frozen in practice — nothing in this engine writes to a `Compilation`, and
 * its `def` and `script` are read by `scriptForCard` and `derive.ts` and never mutated. The scripts
 * are closures over the row, which is data. So two callers sharing one compilation share the same
 * card, which is what they would have got anyway.
 *
 * ## The cap, and the arithmetic behind the number
 *
 * Measured by compiling the whole corpus into a cache with no cap: **33,847 compilations cost
 * 172 MB**, or about 4.6 KB each, and the first pass took 86 s against 105 ms for the second. So an
 * uncapped cache is not an option on a server started with `--max-old-space-size=768`, and the cap
 * is set where the thing that needs caching fits: the cards of the lists pasted at the pods
 * currently live. A four-seat pod is at most 400 names, so **10,000** is twenty-five concurrent
 * tables of entirely distinct decks, at roughly 46 MB.
 *
 * A plain clear rather than an LRU, because what a clear costs is one rebuild per card still in
 * play and the measuring scripts that sweep all 33,847 compile each card once anyway — an eviction
 * order would buy nothing either of them would notice.
 */
const COMPILED = new Map<string, Compilation>();
const COMPILED_CAP = 10_000;

/**
 * Compiles one row of printed card data into as much of a `CardScript` as this engine can build.
 *
 * Refuses only what is not a single-face card at all — see `printedDef`. Everything else returns
 * `ok: true` with a `def`, whatever share of its text became rules, and the rest named.
 *
 * Memoised on the row — see `COMPILED` above for why that is both necessary and safe.
 */
/**
 * Haunt on a spell (D1979): the keyword is read as a creature's death trigger ("When this creature
 * dies, exile it haunting target creature"), and a spell's haunt is a different event ("When this
 * spell card is put into a graveyard after resolving"), not read yet. So on a card that is not a
 * creature the "Haunt" line is moved back to unread, and with it the trigger it gave.
 */
function hauntOnSpellUnread(built: Compilation, row: CardDataRow): Compilation {
  if (!built.ok || /\bcreature\b/i.test(row.type_line ?? '') || !built.compiled.some((line) => /^haunt$/i.test(line.trim()))) return built;
  const script = built.script === null || built.script === undefined ? built.script : {
    ...built.script,
    triggers: (built.script.triggers ?? []).filter((trigger) => trigger.description !== 'exile it haunting target creature'),
  };
  return {
    ...built,
    script,
    compiled: built.compiled.filter((line) => !/^haunt$/i.test(line.trim())),
    unread: [...built.unread, { line: 'Haunt', why: 'no-reader' }],
  } as Compilation;
}

export function compileCard(row: CardDataRow): Compilation {
  let key: string | null;
  try {
    key = JSON.stringify(row);
  } catch {
    // A row that will not serialise (a cycle, a BigInt) is compiled and not cached. It cannot
    // arrive from Postgres or from a corpus file; it can arrive from a test, and a test deserves an
    // answer rather than a throw from the cache layer.
    key = null;
  }
  if (key !== null) {
    const hit = COMPILED.get(key);
    if (hit !== undefined) return hit;
  }
  // A bare X is the one the mana cost pays, for a spell and for a permanent's triggers (D1055).
  // And the short name of a legendary card with an epithet (D1381): "Smaug", "Dáin".
  // A name with a full stop in it is read under an alias without one (D1438): see `undottedRow`.
  const undotted = undottedRow(row);
  // And "your team" read as "you" (D2119): see `teamlessRow`.
  const teamless = teamlessRow(undotted ?? row);
  const read = teamless ?? undotted ?? row;
  // And a card with "Monstrosity X" (D2000): its "becomes monstrous" trigger's X is that one.
  // And a spell whose additional cost sacrifices X (D2019): the X announced with the sacrifice.
  const raw = withXPayable(/\{X\}/i.test(read.mana_cost ?? '') || /^(?:\{[^}]+\})+: Monstrosity X\b/m.test(String(read.oracle_text ?? ''))
    || /^As an additional cost to cast this spell, sacrifice X /m.test(String(read.oracle_text ?? '')), () => withEpithetAlias(
    read.name ?? '', epithetAliasOf(read.name ?? '', read.type_line ?? ''), () => compileUncached(read)));
  const printed = teamless === null ? raw : reteamed(raw, undotted ?? row);
  const built = hauntOnSpellUnread(undotted === null ? printed : redotted(printed, row), row);
  if (key !== null) {
    if (COMPILED.size >= COMPILED_CAP) COMPILED.clear();
    COMPILED.set(key, built);
  }
  return built;
}

/**
 * The stand-in for a full stop inside a card's name (D1438): U+2024, ONE DOT LEADER.
 *
 * "Black Waltz No. 3", "Dr. Eggman", "Mr. House, President and CEO", "A.I.M. Scientists" — 67 legal
 * cards print a full stop in their name, and every sentence reader here cuts a line at ". ", so
 * "Whenever you cast a noncreature spell, Black Waltz No. 3 deals 2 damage to each opponent" was
 * read as two sentences, the first ending in "No". The same line on any other card read.
 */
const NAME_DOT = '\u2024';

/**
 * The row with every full stop in its name — and in its name as the text prints it, in full and as
 * the short name before the epithet's comma — replaced by `NAME_DOT`, or `null` when the name has
 * none. One face only: a multi-face card's faces carry their own names and are left as printed.
 */
function undottedRow(row: CardDataRow): CardDataRow | null {
  const name = row.name ?? '';
  if (!name.includes('.') || faceRowsOf(row).length > 0) return null;
  const short = name.split(', ')[0]!;
  const alias = (text: string): string => text.split('.').join(NAME_DOT);
  let text = row.oracle_text ?? '';
  for (const printed of short !== name && short.includes('.') ? [name, short] : [name]) {
    text = text.split(printed).join(alias(printed));
  }
  return { ...row, name: alias(name), oracle_text: text };
}

/**
 * "Your team" read as "you" (D2119). Battlebond's cards say "your team" for Two-Headed Giant, and in
 * a game without teams, which is every game this engine plays, a player's team is that player alone
 * (the set's release notes). "Creatures your team controls get +1/+1", "another Warrior enters under
 * your team's control", "if your team gained life this turn", "your team may sacrifice", "whenever
 * your team attacks with" are read as the same sentences about you. Lines about teammates stay as
 * printed and unread. One face only, as `undottedRow` is.
 */
function teamlessRow(row: CardDataRow): CardDataRow | null {
  const text = row.oracle_text ?? '';
  if (!/\byour team\b/i.test(text) || faceRowsOf(row).length > 0) return null;
  const rewritten = text
    .replace(/\byour team controls\b/g, 'you control')
    .replace(/\bunder your team's control\b/g, 'under your control')
    .replace(/\bif your team gained\b/g, 'if you gained')
    .replace(/\bYour team may\b/g, 'You may')
    .replace(/\bwhenever your team attacks\b/gi, (m) => (m.startsWith('W') ? 'Whenever you attack' : 'whenever you attack'));
  return rewritten === text ? null : { ...row, oracle_text: rewritten };
}

/** A compilation read under `teamlessRow`'s words, with the printed text put back (D2119). */
function reteamed(read: Compilation, row: CardDataRow): Compilation {
  if (!read.ok) return read;
  const printedLines = (row.oracle_text ?? '').split('\n');
  const rewrittenLines = (teamlessRow(row)?.oracle_text ?? '').split('\n');
  const back = (line: string): string => {
    const at = rewrittenLines.indexOf(line);
    return at >= 0 ? printedLines[at] ?? line : line;
  };
  return {
    ...read,
    def: { ...read.def, oracleText: row.oracle_text ?? read.def.oracleText },
    compiled: read.compiled.map(back),
    unread: read.unread.map((u) => ({ ...u, line: back(u.line) })),
  };
}

/** A compilation read under `undottedRow`'s alias, with the printed name and text put back. */
function redotted(read: Compilation, row: CardDataRow): Compilation {
  if (!read.ok) return { ok: false, why: read.why.split(NAME_DOT).join('.') };
  const back = (text: string): string => text.split(NAME_DOT).join('.');
  return {
    ...read,
    def: { ...read.def, name: row.name ?? read.def.name, oracleText: row.oracle_text ?? read.def.oracleText },
    ...(read.script === undefined ? {} : { script: { ...read.script, name: row.name ?? read.script.name } }),
    compiled: read.compiled.map(back),
    unread: read.unread.map((u) => ({ ...u, line: back(u.line) })),
  };
}

/**
 * The layouts whose faces this module can build, in `CardFaces.kind`'s words (D591).
 *
 * The three the engine already plays: an **adventurer** (a creature with an instant or sorcery on
 * it, CR 715), a **modal double-faced** card (either face may be played, CR 712), and a
 * **transforming** one (cast as its front, turned over by an effect, CR 712). And since D978 a
 * **prepare** card, whose spell face is cast only as a copy while the creature is prepared. Split,
 * flip, meld and the rest are each their own rules and are still refused as more than one face.
 */
const FACE_LAYOUTS: Readonly<Record<string, CardFaces['kind']>> = {
  adventure: 'adventure', modal: 'modal', modal_dfc: 'modal', transform: 'transform',
  // A creature and the spell it casts copies of while prepared (D978). See `CardInstance.prepared`.
  prepare: 'prepare',
  // An adventurer whose spell is shuffled into the library as it resolves (D979).
  omen: 'omen',
  // A Kamigawa flip card (D982): the upright half is the card, the flipped half its other face.
  flip: 'flip',
};

/** `card_faces` as a list, from the array Scryfall writes or the JSON text the database holds. */
function faceRowsOf(row: CardDataRow): readonly CardFaceRow[] {
  const raw = row.card_faces;
  if (raw === undefined || raw === null) return [];
  if (typeof raw !== 'string') return raw;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed as CardFaceRow[] : [];
  } catch {
    return [];
  }
}

/**
 * A multi-face card: its front face compiled as the card, every other face compiled on its own, and
 * the faces put on the definition where the engine already looks for them (D591).
 *
 * **Why each face is compiled separately.** The engine asks for a face's script by the face's own
 * definition (`scriptForCard(faceDef)`), exactly as it does for the pool's hand-written Merfolk
 * Secretkeeper and Delver of Secrets, so the faces need nothing from this function but their
 * printed data. What this function adds is the **honest count**: a face's unread lines are the
 * card's unread lines, so an adventurer whose creature reads and whose adventure does not is not
 * reported as read whole. A face this module refuses outright is reported as one unread line
 * naming it; a face with no printed definition at all refuses the card, because the engine would
 * have nothing to turn over to.
 *
 * **Which numbers each face takes.** The front's are the card's in every zone but the stack and the
 * battlefield (CR 712.4, CR 715.4). A transforming card's back face has no cost and the front's
 * mana value (CR 712.4c). An adventure and a modal back face are cast for their own cost, so their
 * mana value is their own.
 */
function compileFaces(row: CardDataRow, kind: CardFaces['kind'], faces: readonly CardFaceRow[]): Compilation {
  const front = faces[0]!;
  const frontRow: CardDataRow = {
    ...row,
    name: front.name ?? row.name,
    type_line: front.type_line ?? row.type_line,
    oracle_text: front.oracle_text ?? row.oracle_text,
    mana_cost: front.mana_cost ?? row.mana_cost,
    colors: front.colors ?? row.colors,
    power: front.power ?? row.power ?? null,
    toughness: front.toughness ?? row.toughness ?? null,
    loyalty: front.loyalty ?? row.loyalty ?? null,
    layout: 'normal',
    card_faces: null,
  };
  const card = compileCard(frontRow);
  if (!card.ok) return card;
  const frontValue = card.def.cmc;
  const backs: CardDef[] = [];
  const unread = [...card.unread];
  /*
    And every face's read lines with its unread ones (D592). D591 kept the back faces' unread lines
    and dropped their read ones, so a back-face line that became readable left the count instead of
    moving across it — the line total fell as coverage rose.
  */
  const readLines = [...card.compiled];
  for (const face of faces.slice(1)) {
    const faceRow: CardDataRow = {
      name: face.name ?? null,
      type_line: face.type_line ?? null,
      oracle_text: face.oracle_text ?? null,
      // A flipped permanent keeps the card's one mana cost (CR 710.2a); a transformed one has none.
      mana_cost: kind === 'flip' ? front.mana_cost ?? row.mana_cost ?? '' : face.mana_cost ?? '',
      cmc: kind === 'transform' || kind === 'flip' ? frontValue : costValue(parseManaCost(face.mana_cost ?? '')),
      colors: face.colors ?? [],
      power: face.power ?? null,
      toughness: face.toughness ?? null,
      loyalty: face.loyalty ?? null,
      layout: 'normal',
    };
    const compiled = compileCard(faceRow);
    if (compiled.ok) {
      backs.push(compiled.def);
      unread.push(...compiled.unread);
      readLines.push(...compiled.compiled);
      continue;
    }
    const printed = printedDef(faceRow);
    if ('why' in printed) return { ok: false, why: `${card.def.name}: its face ${face.name ?? '(unnamed)'} — ${printed.why}` };
    backs.push(printed.def);
    unread.push({ line: `(${printed.def.name}) ${compiled.why}`, why: 'no-reader' });
  }
  return {
    ...card,
    def: { ...card.def, faces: { kind, cards: backs } },
    compiled: readLines,
    unread,
  };
}

/**
 * A split card (D1294, CR 708): two spells on one card, each cast as itself and never the card as a
 * whole. Fire // Ice, Commit // Memory, Expansion // Explosion.
 *
 * Each half is compiled on its own, as a single card, and the whole is the hand-written split shape
 * the engine already plays (`FIRE_ICE`): both names, both types and both costs joined with " // ",
 * the halves' colours together, and their mana values added, which is the card's mana value
 * everywhere but the stack (CR 708.4). The whole has no script of its own: a split card is only
 * ever cast as one of its halves (`castableAsPrinted`).
 *
 * One kind of split card is refused rather than played wrongly: **Rooms** (CR 709.5), an
 * enchantment with two doors, one unlocked as it is cast and the other unlocked later. The engine
 * has no doors yet. Aftermath (CR 702.127), refused here first, is read since D1296: the keyword on
 * its half (`CardScript.aftermath`), with the zone rule in `legalActions` and `castSpell`.
 *
 * Fuse (CR 702.102), casting both halves together from the hand, is a keyword line each half prints.
 * D1295 reads it when the two halves' scripts compose (`fusedScript`): the whole card's script is
 * then the fused spell. Otherwise it stays unread, and each half is still cast on its own.
 */
function compileSplit(row: CardDataRow, faces: readonly CardFaceRow[]): Compilation {
  const named = faces.map((face) => (face.name ?? '').trim()).join(' // ');
  const room = faces.some((face) => /\bRoom\b/.test(face.type_line ?? ''));
  const halves: CardDef[] = [];
  const scripts: (CardScript | undefined)[] = [];
  const compiled: string[] = [];
  const unread: UnreadLine[] = [];
  let scripted = false;
  for (const face of faces) {
    const half = compileCard({
      name: face.name ?? null,
      type_line: face.type_line ?? null,
      oracle_text: face.oracle_text ?? null,
      mana_cost: face.mana_cost ?? '',
      cmc: costValue(parseManaCost(face.mana_cost ?? '')),
      colors: face.colors ?? [],
      power: face.power ?? null,
      toughness: face.toughness ?? null,
      loyalty: face.loyalty ?? null,
      layout: 'normal',
    });
    if (!half.ok) return { ok: false, why: `${named}: its half ${face.name ?? '(unnamed)'} — ${half.why}` };
    halves.push(half.def);
    scripts.push(half.script);
    compiled.push(...half.compiled);
    unread.push(...half.unread);
    if (half.script !== undefined) scripted = true;
  }
  const colours = new Set(halves.flatMap((half) => half.colors));
  /*
    Fuse (D1295): read when both halves print it and their scripts compose. The line is then read on
    both halves, and the whole card's script is the fused spell.
  */
  const FUSE_LINE = /^Fuse\b/;
  const fusePrinted = faces.length === 2 && unread.filter((u) => FUSE_LINE.test(u.line)).length === 2;
  const fused = fusePrinted ? fusedScript(named, scripts[0], scripts[1]) : null;
  // A Room (D1298): both doors' abilities on the one permanent, each scoped to its door.
  const doors = room ? roomScript(named, scripts) : null;
  if (room && doors === null) return { ok: false, why: `${named}: a Room door with more than triggers, abilities and statics is not played yet` };
  if (fused !== null) {
    for (const line of unread.filter((u) => FUSE_LINE.test(u.line))) compiled.push(line.line);
    unread.splice(0, unread.length, ...unread.filter((u) => !FUSE_LINE.test(u.line)));
  }
  return {
    ok: true,
    def: {
      name: named,
      // A Room's doors share one type line, "Enchantment — Room" (D1298), and the permanent has it once.
      typeLine: room && halves.every((half) => half.typeLine === halves[0]!.typeLine)
        ? halves[0]!.typeLine : halves.map((half) => half.typeLine).join(' // '),
      manaCost: halves.map((half) => half.manaCost).join(' // '),
      cmc: halves.reduce((sum, half) => sum + half.cmc, 0),
      oracleText: halves.map((half) => half.oracleText).join('\n'),
      colors: ['W', 'U', 'B', 'R', 'G'].filter((c) => colours.has(c)),
      faces: { kind: 'split', cards: halves },
    },
    ...(fused === null ? {} : { script: fused }),
    ...(doors === null || doors === undefined ? {} : { script: doors }),
    compiled,
    unread,
    source: scripted ? 'lines' : 'printed-only',
  };
}

/**
 * A Room's two doors as one permanent's script (D1298, CR 709.5): each door's triggers, activated
 * abilities and statics, scoped to that door being unlocked, the way D638 scopes a Class's levels
 * (`readClassLevels`): abilities through `activateOnlyIf`, triggers through `condition`, statics
 * through a `source-door-unlocked` `while`. A door's "When you unlock this door" is given the door it
 * is printed on. A door with anything else (a grant, a replacement, a cost rule) refuses the Room,
 * so a door whose rules could not be scoped is never active while locked.
 */
function roomScript(name: string, scripts: readonly (CardScript | undefined)[]): CardScript | null {
  const triggers: TriggerDef[] = [];
  const abilities: AbilityDef[] = [];
  const statics: unknown[] = [];
  for (let door = 0; door < scripts.length; door++) {
    const script = scripts[door];
    if (script === undefined) continue;
    for (const key of Object.keys(script)) {
      if ((script as unknown as Record<string, unknown>)[key] === undefined) continue;
      if (!['name', 'triggers', 'abilities', 'statics'].includes(key)) return null;
    }
    const open = (state: GameState, id: string): boolean => {
      const inst = state.instances[id];
      return inst !== undefined && inst.zone === 'battlefield' && inst.doors?.[door] === true;
    };
    for (const trigger of script.triggers ?? []) {
      const prior = trigger.condition;
      const doorOf = (event: unknown): unknown => ((event as { kind?: string }).kind === 'door-unlocked' ? { ...(event as object), door } : event);
      triggers.push({
        ...trigger,
        on: (Array.isArray(trigger.on) ? trigger.on.map(doorOf) : doorOf(trigger.on)) as TriggerDef['on'],
        condition: (c) => open(c.state, c.source) && (prior === undefined || prior(c)),
      });
    }
    for (const ability of script.abilities ?? []) {
      const prior = ability.activateOnlyIf;
      abilities.push({ ...ability, activateOnlyIf: (state, source, controller) => open(state, source) && (prior === undefined || prior(state, source, controller)) });
    }
    for (const fixed of script.statics ?? []) {
      const effect = ((fixed as unknown as { effect?: Record<string, unknown> }).effect) ?? {};
      if (effect['while'] !== undefined || effect['grants'] !== undefined || effect['grantsAbilities'] !== undefined) return null;
      statics.push({ ...fixed, effect: { ...effect, while: { kind: 'source-door-unlocked', door } } });
    }
  }
  return {
    name,
    ...(triggers.length === 0 ? {} : { triggers }),
    ...(abilities.length === 0 ? {} : { abilities }),
    ...(statics.length === 0 ? {} : { statics: statics as CardScript['statics'] }),
  };
}

/** The script fields a fused half may have: a spell's targets, questions and effect, and two hints. */
const FUSABLE_FIELDS = new Set(['name', 'targets', 'decisions', 'onResolve', 'expiresAtEndOfTurn', 'removesACreature']);
/** The target kinds that can be a player, which a "target player" question would look for. */
const PLAYER_KINDS = new Set(['player', 'any', 'player-or-planeswalker', 'permanent-or-player']);

/**
 * Two halves' scripts as one fused spell (D1295, CR 702.102d): the left half's targets, then the
 * right's; the left half's questions, then the right's; and on resolution the left half's effect, then
 * the right's, each with its own slice of the targets and answers.
 *
 * The targets are sliced by position, from `targetSlots` when one has gone, D953's rule for two
 * targeting sentences in one line. So the left half's targets must be an exact number (an "up to"
 * would move the right half's along). The fused spell is one spell: it is countered only when every
 * target it has is gone, and otherwise each half runs with what it still has, its instructions that
 * need no target included (CR 608.2b), as the parts of a D953 line do. Refused, and the Fuse line
 * left unread:
 * - a field other than a spell's targets, questions and effect;
 * - a divided quantity;
 * - a half whose question is about "target player …" when the other half can target a player too,
 *   because the question finds its player on the whole spell's targets. A question about the caster
 *   ("Discard a card") is not one of those.
 */
function fusedScript(name: string, left: CardScript | undefined, right: CardScript | undefined): CardScript | null {
  if (left?.onResolve === undefined || right?.onResolve === undefined) return null;
  const halves = [left, right];
  if (halves.some((half) => Object.keys(half).some((key) => !FUSABLE_FIELDS.has(key)
    && (half as unknown as Record<string, unknown>)[key] !== undefined))) return null;
  if (halves.some((half) => (half.targets ?? []).some((spec) => spec.divided !== undefined))) return null;
  if ((left.targets ?? []).some((spec) => spec.optional === true)) return null;
  const canTargetPlayer = (half: CardScript): boolean => (half.targets ?? []).some((spec) => PLAYER_KINDS.has(spec.kind));
  // A question that finds its player among the spell's targets; one built at play time might, so it counts.
  const looksForPlayer = (half: CardScript): boolean => (half.decisions ?? []).some((spec) => typeof spec === 'function'
    || ('who' in spec && spec.who === 'target-player') || ('fromSeat' in spec && spec.fromSeat === 'target-player'));
  if ((looksForPlayer(left) && canTargetPlayer(right)) || (looksForPlayer(right) && canTargetPlayer(left))) return null;
  const leftCount = (left.targets ?? []).reduce((sum, spec) => sum + Math.max(1, spec.count ?? 1), 0);
  const leftAsks = (left.decisions ?? []).length;
  const leftResolve = left.onResolve;
  const rightResolve = right.onResolve;
  return {
    name,
    fused: true,
    targets: [...(left.targets ?? []), ...(right.targets ?? [])],
    decisions: [...(left.decisions ?? []), ...(right.decisions ?? [])],
    onResolve: (c) => {
      const slots = c.targetSlots ?? c.targets;
      const part = (from: number, to?: number) => {
        const own = slots.slice(from, to);
        return { own, live: own.filter((t): t is NonNullable<typeof t> => t !== null) };
      };
      const l = part(0, leftCount);
      const afterLeft = leftResolve({ ...c, targets: l.live, targetSlots: l.own, decisions: c.decisions.slice(0, leftAsks) });
      const r = part(leftCount);
      return rightResolve({ ...c, state: afterLeft, targets: r.live, targetSlots: r.own, decisions: c.decisions.slice(leftAsks) });
    },
    ...(halves.some((half) => half.expiresAtEndOfTurn === true) ? { expiresAtEndOfTurn: true } : {}),
    ...(halves.some((half) => half.removesACreature === true) ? { removesACreature: true } : {}),
  };
}

/** The compilation itself. Called only by `compileCard`, which caches it. */
function compileUncached(row: CardDataRow): Compilation {
  const layout = (row.layout ?? 'normal').trim().toLowerCase();
  if (layout === 'split') {
    const halves = faceRowsOf(row);
    if (halves.length >= 2) return compileSplit(row, halves);
  }
  const faceKind = FACE_LAYOUTS[layout];
  const faces = faceKind === undefined ? [] : faceRowsOf(row);
  if (faceKind !== undefined && faces.length >= 2) return compileFaces(row, faceKind, faces);
  return rejoinedLocks(compileSingle(row), row.oracle_text ?? '');
}

/**
 * The printed line `enteringLocked` split, reported as the one line it is (D1586): compiled when
 * both halves are, and unread with the first half's reason otherwise, so coverage counts it once.
 */
function rejoinedLocks(read: Compilation, text: string): Compilation {
  if (!read.ok) return read;
  let { compiled, unread } = read;
  for (const line of printedRulesLines(text)) {
    const halves = enteringLocked(line);
    if (halves.length !== 2) continue;
    const missed = unread.find((u) => halves.includes(u.line));
    compiled = compiled.filter((c) => !halves.includes(c));
    unread = unread.filter((u) => !halves.includes(u.line));
    if (missed === undefined) compiled = [...compiled, line];
    else unread = [...unread, { ...missed, line }];
  }
  return { ...read, compiled, unread };
}

/** The verbs a card names itself with in the plural (D1107), and their singular. */
const PLURAL_SELF_VERBS: Readonly<Record<string, string>> = {
  enter: 'enters', attack: 'attacks', die: 'dies', deal: 'deals', block: 'blocks', get: 'gets',
  have: 'has', gain: 'gains', become: 'becomes', leave: 'leaves', are: 'is', "aren't": "isn't",
};

/**
 * A card that is two characters, or a crowd (D1107): "When Cloak and Dagger enter", "Whenever
 * Bebop & Rocksteady attack or block", "When The Duras Sisters die". Every reader spells the self
 * reference with a singular verb, so the plural is put in the singular before the lines are read:
 * the rules are the same for one permanent whatever its name says it is (CR 201.5). Only for a name
 * that is plural ("and", "&", or "The …s"), and only the verb straight after the name.
 */
function singularSelf(line: string, name: string): string {
  const short = name.includes(', ') ? name.slice(0, name.indexOf(', ')) : name;
  if (!/\s(?:and|&)\s/.test(short) && !/^The .+s$/.test(short)) return line;
  const names = [...new Set([name, short])].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const verbs = Object.keys(PLURAL_SELF_VERBS).join('|');
  const verb = (word: string): string => PLURAL_SELF_VERBS[word.toLowerCase()] ?? word;
  return line.replace(new RegExp(`\\b(${names}) (${verbs})\\b(?:( or | and/or | and )(${verbs})\\b)?`, 'g'),
    (_all, who: string, first: string, joiner?: string, second?: string) =>
      `${who} ${verb(first)}${joiner === undefined ? '' : `${joiner}${verb(second!)}`}`);
}

/**
 * Whether battles are permanents this engine plays (CR 310). False while battle cards are refused
 * (D591): their defense comes from card data the production import does not have yet.
 */
const BATTLES_PLAYED = false;

/**
 * A battle named where a player or a permanent may be (D1111): "to a player or battle", "target
 * opponent, battle, or planeswalker", "target creature, planeswalker, or battle". While battles are
 * refused (`BATTLES_PLAYED`), no battle can be on the battlefield, so the word names nothing that
 * can exist, and taking it out of the list changes no game. It stays in the text the card shows;
 * this is only what the readers are given. When battles are played, this goes, and the readers
 * have to learn the word instead.
 */
/**
 * **Exploit** (D1462, CR 702.110): "When this creature enters, you may sacrifice a creature", and the
 * card's own "When ~ exploits a creature, Y". The second triggers when the first's controller
 * sacrifices a creature as it resolves (CR 702.110b), so it is read as the reflexive trigger of that
 * sacrifice (D950): "When ~ enters, you may sacrifice a creature. When you do, Y". Y's targets are
 * chosen as it goes on the stack, after the sacrifice, and a card that sacrificed itself still has Y.
 * Only for the card's own exploit and its own trigger; anything else is left as printed.
 */
function withExploitFolded(lines: readonly string[], name: string): readonly string[] {
  const keyword = lines.findIndex((line) => /^Exploit$/i.test(line.trim()));
  if (keyword < 0) return lines;
  const self = `(?:${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|this creature|~)`;
  const when = new RegExp(`^When ${self} exploits a creature, (.+)$`, 'i');
  const at = lines.findIndex((line) => when.test(line.trim()));
  if (at < 0) return lines;
  const y = when.exec(lines[at]!.trim())![1]!;
  return lines.flatMap((line, index) => (index === keyword ? []
    : index === at ? [`When ${name} enters, you may sacrifice a creature. When you do, ${y}`] : [line]));
}

/**
 * **Bargain** (D1471, CR 702.166): "You may sacrifice an artifact, enchantment, or token as you cast
 * this spell", and the card's "if it was bargained". To the rules of casting that is an optional
 * additional cost the spell's text asks about, which is a kicker paid in a sacrifice (D1103). So the
 * keyword is read as "Kicker—Sacrifice an artifact, enchantment, or token." and "bargained" as
 * "kicked", and the kicker is marked `bargain` once read, so nothing that watches kicked spells sees
 * one. "If it's bargained" on a cost reduction is left as printed.
 */
function withBargainAsKicker(lines: readonly string[], name: string): { readonly lines: readonly string[]; readonly bargain: boolean } {
  const at = lines.findIndex((line) => /^Bargain$/i.test(line.trim()));
  if (at < 0) return { lines, bargain: false };
  const self = `(?:${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|it|this spell|this creature)`;
  return {
    bargain: true,
    lines: lines.map((line, index) => (index === at ? 'Kicker—Sacrifice an artifact, enchantment, or token.'
      : line.replace(new RegExp(`\\b(if|unless) (${self}) was bargained\\b`, 'gi'), '$1 $2 was kicked'))),
  };
}

/**
 * **Spree** (D1472, CR 702.172): "Spree (Choose one or more additional costs.)" and "+ {1} — <mode>"
 * lines. A modal spell that chooses one or more, where each mode chosen adds its cost. Read as
 * "Choose one or more —" with each mode a bullet, and the costs kept by index for `modeCosts`. A
 * cost that is not a run of mana symbols refuses the reading.
 */
function withSpreeAsModes(lines: readonly string[]): {
  readonly lines: readonly string[]; readonly costs: readonly string[]; readonly printed: ReadonlyMap<string, string>;
} | null {
  const at = lines.findIndex((line) => /^Spree$/i.test(line.trim()));
  if (at < 0) return null;
  const costs: string[] = [];
  const out: string[] = [];
  // Each line read back to the one printed, so an unread line is reported as the card says it.
  const printed = new Map<string, string>();
  for (const [index, line] of lines.entries()) {
    if (index === at) { out.push('Choose one or more —'); printed.set('Choose one or more —', line); continue; }
    const mode = /^\+\s*((?:\{[^}]+\})+)\s*[—-]\s*(.+)$/.exec(line.trim());
    if (mode === null) { out.push(line); continue; }
    costs.push(mode[1]!);
    out.push(`• ${mode[2]!}`);
    printed.set(`• ${mode[2]!}`, line);
  }
  return costs.length < 2 ? null : { lines: out, costs, printed };
}

/** The spree costs put on the modal the spell reader read, only if its modes are the printed ones. */
function spreeCostsOn(read: ReturnType<typeof spellScriptFor>, spree: ReturnType<typeof withSpreeAsModes>): ReturnType<typeof spellScriptFor> {
  if (spree === null) return read;
  const back = (list: readonly string[]): string[] => list.map((line) => spree.printed.get(line) ?? line);
  const modal = read.script?.modal;
  if (read.script === null || modal === undefined || modal.modes.length !== spree.costs.length || read.unread.length > 0) {
    return { ...read, script: null, unread: back([...read.compiled, ...read.unread]), compiled: [] };
  }
  return { ...read, compiled: back(read.compiled), script: { ...read.script, modal: { ...modal, modeCosts: spree.costs } } };
}

/**
 * **Escalate** (D1473, CR 702.120): "Escalate {2} (Pay this cost for each mode chosen beyond the
 * first.)" on a "Choose one or more" or "Choose one or both" spell. A mana cost only; "Escalate—
 * Discard a card" and "—Tap an untapped creature you control" stay unread.
 */
function escalateLine(lines: readonly string[]): { readonly at: number; readonly cost: string } | null {
  const at = lines.findIndex((line) => /^Escalate\s+((?:\{[^}]+\})+)$/i.test(line.trim()));
  if (at < 0) return null;
  return { at, cost: /^Escalate\s+((?:\{[^}]+\})+)$/i.exec(lines[at]!.trim())![1]! };
}

/** The escalate cost put on the modal read without its line, which must choose more than one. */
function escalateOn(read: ReturnType<typeof spellScriptFor>, escalate: { readonly cost: string }, printed: string): ReturnType<typeof spellScriptFor> {
  const modal = read.script?.modal;
  if (read.script === null || modal === undefined || (modal.max ?? 1) < 2 || read.unread.length > 0) {
    return { ...read, script: null, unread: [printed, ...read.compiled, ...read.unread], compiled: [] };
  }
  return { ...read, compiled: [printed, ...read.compiled], script: { ...read.script, modal: { ...modal, escalate: escalate.cost } } };
}

/** A kicker read from "Bargain" (D1471), marked and named as the card prints it. */
function bargainMarked(script: CardScript, bargain: boolean): CardScript {
  if (!bargain || script.kicker === undefined) return script;
  return { ...script, kicker: { ...script.kicker, bargain: true, description: 'Bargain' } };
}

function withoutBattles(line: string): string {
  // Not a battle **card** ("an instant, sorcery, or battle card"): a battle card is a card like
  // any other in a hand, a library or a graveyard, refused or not.
  if (BATTLES_PLAYED || !/\bbattles?\b(?! cards?\b)/i.test(line)) return line;
  return line
    // "A, B, or battle" and "A, battle, or B": the list one shorter.
    .replace(/((?:[\w'-]+ )*[\w'-]+), ((?:[\w'-]+ )*[\w'-]+), (or|and\/or) battles?\b(?! cards?\b)/gi, '$1 $3 $2')
    .replace(/((?:[\w'-]+ )*[\w'-]+), battles?, (or|and\/or) (?!(?:[\w'-]+ )*cards?\b)/gi, '$1 $2 ')
    // "A or battle", "A and/or battle".
    .replace(/ (?:or|and\/or) battles?\b(?! cards?\b)/gi, '');
}

/**
 * "Grimgrin enters tapped and doesn't untap during your untap step" (D1586): Grimgrin, Leviathan,
 * Traxos. Two statics in one sentence, each of which this compiler reads on its own line, so the
 * sentence is read as those two lines.
 */
function enteringLocked(line: string): string[] {
  const read = /^(.+?) enters tapped and doesn't untap during your untap step\.?$/.exec(line.trim());
  return read === null ? [line] : [`${read[1]!} enters tapped.`, `${read[1]!} doesn't untap during your untap step.`];
}

/**
 * "Can't be the target of spells or abilities your opponents control" is hexproof's own definition
 * (D1800, CR 702.11a), printed in full on older cards: Canopy Cover's "Enchanted creature can't be
 * …", and a creature saying it of itself. Read as the keyword, which every rule about hexproof
 * already asks.
 */
function hexproofSpelledOut(line: string, name: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const read = new RegExp(`^(enchanted creature|equipped creature|${escaped}|this creature) can't be the target of spells or abilities your opponents control\\.?$`, 'i').exec(line.trim());
  if (read === null) return line;
  return /^(?:enchanted|equipped) creature$/i.test(read[1]!) ? `${read[1]!} has hexproof.` : 'Hexproof';
}

/** One face, or a card with only one. */
function compileSingle(row: CardDataRow): Compilation {
  const printed = printedDef(row);
  if ('why' in printed) return { ok: false, why: printed.why };
  let def = printed.def;
  const typeLine = parseTypeLine(def.typeLine);
  // A plural self reference in the singular (D1107): see `singularSelf`.
  // And a battle where nothing can be one (D1111): see `withoutBattles`.
  // And exploit's two lines read as one (D1462): see `withExploitFolded`. And bargain as a kicker (D1471).
  // And "~ enters tapped and doesn't untap during your untap step" as its two lines (D1586).
  const bargained = withBargainAsKicker(withExploitFolded(printedRulesLines(row.oracle_text).flatMap(enteringLocked).map((line) => hexproofSpelledOut(withoutBattles(singularSelf(line, def.name)), def.name)), def.name), def.name);
  const lines = bargained.lines;

  /*
    A planeswalker with no starting loyalty this engine can read is refused outright rather than
    compiled, and so is a creature it cannot size — see `sizedBody` below for the creature, which
    has to wait until the text has been read. Both are the case where automating the card destroys
    it: the permanent arrives at zero and the state-based actions bin it (CR 704.5i, CR 704.5f)
    before anybody has priority, so there is no unread line left for a human to apply afterwards
    and D362's trade does not apply. Two of the corpus's 327 planeswalkers land here.
  */
  if (hasType(typeLine, 'planeswalker')) {
    const loyalty = printedLoyalty(def.name, row);
    if ('why' in loyalty) return { ok: false, why: loyalty.why };
  }
  /*
    A **battle** is refused for the same reason, and more firmly (D591): its defense counters, the
    opponent who protects it, attacking it and defeating it are rules (CR 310), not text, and this
    engine has none of them. Compiled, an Invasion would arrive, do its enter trigger and then sit
    there for ever — nobody could attack it, so it could never be defeated and turn over. Its text
    reads perfectly well, which is exactly why it has to be refused here rather than left to an
    unread line: there would be no unread line to flag it.
  */
  if (hasType(typeLine, 'battle')) {
    return { ok: false, why: `${def.name}: a battle's defense and protector are rules this engine does not have yet` };
  }

  /*
    `cardFromData` first, and its answer taken whole when it has one.

    Not a shortcut: when it succeeds it has read *every* line of the card, including the mana
    abilities and enters-tapped clauses this module has no reader for, and its script is the one the
    pool's hand-written twins were compared against in D331-D335. Re-deriving those cards here
    would be a second implementation of the same reading, free to disagree with the first.
  */
  const whole = cardFromData(row);
  if (whole.ok) {
    return {
      ok: true,
      def: whole.def,
      ...(whole.script === undefined ? {} : { script: whole.script }),
      compiled: lines,
      unread: [],
      source: 'whole-card',
      kind: whole.kind,
    };
  }

  /*
    A spell is the one card type whose text is not a list of independent abilities: every line of it
    belongs to one resolution, so it is compiled whole or not at all. See `spellScriptFor` — a
    spell whose second sentence went unread would resolve and silently do half of what it prints,
    with nothing flagged for anybody to notice.
  */
  if (hasType(typeLine, 'instant') || hasType(typeLine, 'sorcery')) {
    /*
      A die-roll table (D1154): the roll line and its rows become one line for the spell reader, and
      that line's fate is reported as the printed lines' — all compiled, or all unread.
    */
    const table = dieTableFor(lines);
    const spellLines = table === null ? lines
      : lines.filter((line) => !table.claimed.includes(line) || line === table.roll).map((line) => (line === table.roll ? table.synthetic : line));
    // Spree (D1472): see `withSpreeAsModes`. And escalate (D1473): see `escalateOn`.
    const spree = withSpreeAsModes(spellLines);
    const escalate = spree === null ? escalateLine(spellLines) : null;
    const read = escalate !== null
      ? escalateOn(spellScriptFor(spellLines.filter((_line, i) => i !== escalate.at), def.name), escalate, spellLines[escalate.at]!)
      : spreeCostsOn(spellScriptFor(spree?.lines ?? spellLines, def.name), spree);
    const back = (list: readonly string[]): string[] => list.flatMap((line) => (table !== null && line === table.synthetic ? [...table.claimed] : [line]));
    const spell = table === null ? read : { ...read, compiled: back(read.compiled), unread: back(read.unread) };
    return {
      ok: true,
      def,
      ...(spell.script === null
        ? {}
        : { script: bargainMarked({ name: def.name, ...spell.script } as CardScript, bargained.bargain) }),
      compiled: spell.compiled,
      unread: spell.unread.map((line) => ({ line, why: reasonFor(line) })),
      source: spell.script === null ? 'printed-only' : 'lines',
    };
  }

  const built: Record<string, unknown> = {};
  const compiled: string[] = [];
  const unread: UnreadLine[] = [];

  /*
    Some shapes are read from two lines at once, before the per-line loop.

    An Aura is the clearest case: `Enchant creature` on its own attaches and does nothing, and
    `Enchanted creature gets +2/+0` on its own is a bonus with nothing to attach it to — so neither
    line is a unit and the pair is. The same holds for "exile target X until ~ leaves the
    battlefield", whose exile and return are two triggers that are broken apart.

    `wholeCardShapeFor` returns every half or none of them, and names the lines it accounted for so
    they are not offered to the per-line readers afterwards. See its docblock for why emitting half
    would be worse than reading none of it.
  */
  const attachment = wholeCardShapeFor(def, lines);
  const claimed = new Set(attachment?.claimed ?? []);
  const enterChoice = enterChoiceOf(lines);
  if (attachment !== null) {
    merge(built, attachment.fragment);
    compiled.push(...attachment.claimed);
  }

  /*
    A leveler's bands are not the card's abilities (CR 711.2, D572).

    From the first `LEVEL n-m` header to the end of the card, every line is something the creature
    has while it holds that many level counters. Read line by line they would each become an
    ability of the card itself — which is what happened until D572, and it is the worst kind of
    reading: Brimstone Mage compiled to a creature that taps for one damage and also for three,
    from the turn it arrives. So the whole tail is reported unread, header and size lines included,
    and nothing under it is offered to a reader. `levelBands` on the definition is the engine's
    reading of a band; nothing fills it from printed text yet, and an unread line is what says so.
  */
  /*
    And a **Class**'s levels (D620), which are the same problem in a different shape: every
    line after "{1}{R}: Level 2" is an ability the Class has only from that level on. Read line by
    line, Barbarian Class gave its creatures haste — its level-3 line — from the turn it was cast,
    once D620 could read that line at all. Nothing reads class levels yet, so from the first level
    header to the end of the card every line is reported, and the level-1 lines above it read as
    the card's own. The header itself is an activated ability with no effect this engine has.
  */
  const classLevel = hasType(typeLine, 'enchantment') && /\bClass\b/.test(def.typeLine ?? '')
    ? lines.findIndex((line) => /^(?:\{[^}]+\})+: Level \d+$/i.test(line.trim()))
    : -1;
  const leveled = lines.findIndex((line) => LEVEL_BAND_HEADER.test(line));
  let firstBand = leveled >= 0 && classLevel >= 0 ? Math.min(leveled, classLevel) : Math.max(leveled, classLevel);
  // A leveler whose every band reads (D636): the bands go on the definition, the rest into the script.
  const levelled = leveled >= 0 && classLevel < 0 && hasType(typeLine, 'creature')
    ? readLevelBands(lines, leveled, def.name)
    : null;
  // And a Spacecraft (D637): station bands, with its printed size on the last.
  const sized = /^\d+$/.test(def.power ?? '') && /^\d+$/.test(def.toughness ?? '')
    ? { power: Number(def.power), toughness: Number(def.toughness) }
    : null;
  const stationed = levelled === null && leveled >= 0 && classLevel < 0 && /\bSpacecraft\b/.test(def.typeLine ?? '')
    ? readStationBands(lines, leveled, def.name, sized)
    : null;
  if (stationed !== null && merge(built, stationed.fragment as Partial<CardScript>) === 'merged') {
    def = { ...def, levelBands: stationed.bands };
    for (const line of stationed.claimed) claimed.add(line);
    compiled.push(...stationed.claimed);
    firstBand = -1;
  }
  // And a Class (D638): its levels, from the first "{cost}: Level N" down.
  const classed = classLevel >= 0 && (leveled < 0 || classLevel < leveled) ? readClassLevels(lines, classLevel, def.name) : null;
  if (classed !== null && merge(built, classed.fragment as Partial<CardScript>) === 'merged') {
    for (const line of classed.claimed) claimed.add(line);
    compiled.push(...classed.claimed);
    firstBand = -1;
  }
  if (levelled !== null && merge(built, levelled.fragment as Partial<CardScript>) === 'merged') {
    def = { ...def, levelBands: levelled.bands };
    for (const line of levelled.claimed) claimed.add(line);
    compiled.push(...levelled.claimed);
    firstBand = -1;
  }

  // A die-roll table (D1154), read as one line before the lines are offered one by one: see `dieTableFor`.
  const dieTable = firstBand >= 0 ? null : dieTableFor(lines.filter((line) => !claimed.has(line)));
  const dieRead = dieTable === null ? null : lineScriptFor(dieTable.synthetic, def.name);
  if (dieTable !== null && dieRead !== null && merge(built, dieRead) === 'merged') {
    for (const line of dieTable.claimed) claimed.add(line);
    compiled.push(...dieTable.claimed);
  }

  // A modal trigger and its bullets (D757), read as one group before the lines are offered one by one.
  const modalTrigger = firstBand >= 0 ? null : modalTriggerFor(lines.filter((line) => !claimed.has(line)), def.name);
  if (modalTrigger !== null && merge(built, modalTrigger.fragment) === 'merged') {
    for (const line of modalTrigger.claimed) claimed.add(line);
    compiled.push(...modalTrigger.claimed);
  }

  // A modal activated ability (D843): one ability per mode, each with the whole cost.
  const modalAbility = firstBand >= 0 ? null : modalAbilityFor(lines.filter((line) => !claimed.has(line)), def.name);
  if (modalAbility !== null && merge(built, modalAbility.fragment) === 'merged') {
    for (const line of modalAbility.claimed) claimed.add(line);
    compiled.push(...modalAbility.claimed);
  }

  for (const [index, line] of lines.entries()) {
    if (claimed.has(line)) continue;
    if (firstBand >= 0 && index >= firstBand) { unread.push({ line, why: 'no-reader' }); continue; }
    /*
      A printed ability line the engine already reads off the `CardDef` itself — `characteristicsOf`
      asks `printedKeywords`, `printedLandwalk` and `printedProtection` of the oracle text, with no
      script involved. So this counts as compiled and emits nothing: restating it in the script
      would be a second source for one fact.

      `isPrintedAbilityLine` rather than `printedKeywords` alone (D424): a line can be a mixed list
      — Phyrexian Crusader prints "First strike, protection from red, protection from white, infect"
      — and asking only about keywords reported River Boa's `Islandwalk` and Paladin en-Vec's
      protection as unread lines on cards the engine was already playing correctly.
    */
    /*
      Ward in a keyword list (D659): "Flying, ward {2}", "Trample, haste, ward {1}". The printed
      keywords are read off the oracle text (`printedParts` skips the ward part); the ward is a
      trigger, emitted here from the part on its own. Asked before the printed-line check, which
      would otherwise count the line compiled and emit no ward at all.
    */
    /*
      Deck-construction keywords (D670): "Partner", "Partner—Survivors" (and "Partner—Friends
      forever"), "Choose a Background", "Doctor's companion". Each says which second commander a deck may have and does
      nothing once the game starts, and `customDeck`'s `partnersLegally` (D640) is where it is
      enforced — so the line is compiled and emits nothing, like a printed keyword. "Partner with
      <name>" is **not** one of them: its reminder text is a real enter trigger (CR 702.124j), read
      just below (D1091).
    */
    if (/^(?:partner|partner\s*[—-]\s*[a-z' ]+|choose a background|doctor['’]s companion)$/i
      .test(line.replace(/\([^)]*\)/g, '').trim())) {
      compiled.push(line);
      continue;
    }
    /*
      Assist (D1526, CR 702.132): "Another player can pay any amount of this spell's mana cost." A
      permission for the other players, never a duty of the caster, who may always pay all of it.
      The engine does not offer the help, so the spell is paid as if every other player declined,
      which they may. A stated limit, not a different card: the line is compiled and emits nothing.
    */
    if (/^assist$/i.test(line.replace(/\([^)]*\)/g, '').trim())) {
      compiled.push(line);
      continue;
    }
    /*
      Lines that say nothing about the game being played (D1561), compiled and emitting nothing as
      Partner's are:
      - "A deck can have any number of cards named ~" (Relentless Rats, Persistent Petitioners), and
        "… up to seven cards named ~" (Seven Dwarves): a permission to build the deck (CR 100.2a).
        `customDeck` limits no card's copies, so the permission is already had.
      - "Companion — <condition>" (CR 702.139a): an ability that works only outside the game,
        before it begins. A companion in the deck is an ordinary card, which is how the engine plays
        Lurrus, Kaheera or Jegantha. Choosing one from outside the game is not offered: the engine
        has no cards outside the game (as for Learn, D1522). Stated.
    */
    const deckLine = line.replace(/\([^)]*\)/g, '').trim();
    const ownName = def.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`^a deck can have (?:any number of|up to (?:one|two|three|four|five|six|seven|eight|nine|ten)) cards named ${ownName}\\.?$`, 'i').test(deckLine)
      || /^companion\s*[—-]\s*\S.*$/i.test(deckLine)) {
      compiled.push(line);
      continue;
    }
    /*
      "Partner with <name>" (D1091, CR 702.124j): the deck half is `partnersLegally`'s, and the game
      half is the reminder text's enter trigger — "When this creature enters, target player may
      search their library for a card named <name>, reveal it, put it into their hand, then
      shuffle." Read by giving that sentence to the line reader, which reads every word of it
      already (D986's search by name), so the keyword and its printed reminder cannot disagree.
    */
    /*
      Graft N (D1093, CR 702.58a): "This creature enters with N +1/+1 counters on it" and "Whenever
      another creature enters, you may move a +1/+1 counter from this creature onto it." Read as
      those two sentences, the way "Partner with" is just below.
    */
    const graft = /^graft (\d+)$/i.exec(line.replace(/\([^)]*\)/g, '').trim());
    if (graft !== null) {
      const enters = lineScriptFor(`${def.name} enters with ${graft[1]} +1/+1 counters on it.`, def.name);
      const moves = lineScriptFor(`Whenever another creature enters, you may move a +1/+1 counter from ${def.name} onto it.`, def.name);
      if (enters !== null && moves !== null && moves.triggers?.length === 1 && Object.keys(moves).length === 1) {
        const fragment: Partial<CardScript> = { ...enters, triggers: [{ ...moves.triggers[0]!, description: `Graft ${graft[1]}` }] };
        if (merge(built, fragment) === 'conflict') { unread.push({ line, why: 'field-conflict' }); continue; }
        compiled.push(line);
        continue;
      }
    }
    /*
      Champion an X (D1094): "Champion a creature", "Champion a Goblin", "Champion a Treefolk or
      Warrior". See `championTriggers`. A word that is not "creature" or a creature type stays unread.
    */
    const champion = /^champion an? (.+?)$/i.exec(line.replace(/\([^)]*\)/g, '').trim());
    if (champion !== null) {
      const kinds = champion[1]!.split(/\s+or\s+/).map((k) => k.trim());
      if (kinds.every((k) => k.toLowerCase() === 'creature' || isCreatureType(k))) {
        if (merge(built, { triggers: [...championTriggers(kinds, champion[1]!)] }) === 'conflict') { unread.push({ line, why: 'field-conflict' }); continue; }
        compiled.push(line);
        continue;
      }
    }
    const partnerWith = /^partner with (.+?)\.?$/i.exec(line.replace(/\([^)]*\)/g, '').trim());
    if (partnerWith !== null) {
      const named = partnerWith[1]!;
      const read = lineScriptFor(
        `When ${def.name} enters, target player may search their library for a card named ${named}, reveal it, put it into their hand, then shuffle.`,
        def.name,
      );
      if (read !== null && read.triggers?.length === 1 && Object.keys(read).length === 1) {
        const fragment: Partial<CardScript> = { triggers: [{ ...read.triggers[0]!, description: `Partner with ${named}` }] };
        if (merge(built, fragment) === 'conflict') { unread.push({ line, why: 'field-conflict' }); continue; }
        compiled.push(line);
        continue;
      }
    }
    /*
      "~ can be your commander." (D761): the planeswalkers and other cards that may lead a deck
      (CR 903.3d). A deck-construction statement with no effect once the game starts, and nothing
      here restricts which card a deck names as its commander, so the line is compiled and emits
      nothing. The subject is the card's name or its short name ("Svega can be your commander").
    */
    const leader = /^(.+?) can be your commander\.?$/i.exec(line.replace(/\([^)]*\)/g, '').trim());
    if (leader !== null && (def.name === leader[1] || def.name.startsWith(`${leader[1]!},`) || def.name.startsWith(`${leader[1]!} `))) {
      compiled.push(line);
      continue;
    }
    /*
      **Backup N** (D671, CR 702.165): "When this creature enters, put N +1/+1 counters on target
      creature. If that's another creature, it gains the following abilities until end of turn."
      Read when every line after it is a printed keyword line (Deathtouch, Lifelink, "Flying, first
      strike") — the abilities a keyword grant can carry. The counters are the ordinary enter
      trigger, read by the line reader from its own sentence; the grant is added to its effect, and
      only for a target that is not the creature itself. A following line that is a triggered or
      activated ability leaves Backup unread: handing those to another creature is a grant of a
      different kind.
    */
    const backup = /^backup (\d+)$/i.exec(line.replace(/\([^)]*\)/g, '').trim());
    if (backup !== null) {
      const following = lines.slice(index + 1);
      /*
        What "the following abilities" are (D927): each line below Backup is keywords, one triggered
        ability, or one activated ability. Keywords ride the pump; a trigger or an ability is put on
        the card's `grantedTriggers` / `grantedAbilities` and handed over by index (`grants`,
        `grantsAbilities`), the mechanism soulbond's grants use, so the creature backed up has them
        until end of turn. Any other line refuses Backup. The card's own copies of those lines are
        still read below as its own abilities, which is what "this creature" has printed.
      */
      // `printedKeywords` reads a line only when every part of it is a keyword, so a list with one
      // unknown word ("Flying, banding") comes back empty and refuses Backup.
      const keywordsOf: string[] = [];
      const grantedTriggers: TriggerDef[] = [];
      const grantedAbilities: NonNullable<CardScript['grantedAbilities']>[number][] = [];
      // And a static about "this creature" (D1603): Streetwise Negotiator's "assigns combat damage
      // equal to its toughness rather than its power", in the Aura and Equipment rider vocabulary.
      let riders: Parameters<typeof pump>[4] = {};
      let readable = following.length > 0;
      for (const rest of following) {
        const words = printedKeywords(rest);
        if (words.length > 0) { keywordsOf.push(...words); continue; }
        const aboutSelf = new RegExp(`^(?:this creature|${def.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}) (.+)$`, 'i').exec(rest.replace(/\([^)]*\)/g, '').trim());
        const rider = aboutSelf === null ? null : attachmentRider(aboutSelf[1]!);
        if (rider !== null && !rider.harmful) { riders = { ...riders, ...rider.bonus }; continue; }
        const read = lineScriptFor(rest, def.name);
        const keys = read === null ? [] : Object.keys(read);
        if (read?.triggers?.length === 1 && keys.length === 1) { grantedTriggers.push(read.triggers[0]!); continue; }
        if (read?.abilities?.length === 1 && keys.length === 1) { grantedAbilities.push(read.abilities[0]!); continue; }
        readable = false;
        break;
      }
      const n = Number(backup[1]);
      const enters = n >= 1 && readable
        ? lineScriptFor(`When this creature enters, put ${n === 1 ? 'a +1/+1 counter' : `${['', '', 'two', 'three', 'four', 'five'][n] ?? n} +1/+1 counters`} on target creature.`, def.name)
        : null;
      const trigger = enters?.triggers?.length === 1 && Object.keys(enters).length === 1 ? enters.triggers[0]! : null;
      if (trigger !== null) {
        const keywords = keywordsOf as NonNullable<Parameters<typeof pump>[4]['keywords']>;
        const grants = grantedTriggers.map((_t, i) => i);
        const grantsAbilities = grantedAbilities.map((_a, i) => i);
        const backed: TriggerDef = {
          ...trigger,
          description: line.replace(/\([^)]*\)/g, '').trim(),
          effect: (c) => {
            const after = trigger.effect(c);
            const target = c.targets[0];
            return target === undefined || target.kind !== 'card' || target.id === c.source
              || after.instances[target.id]?.zone !== 'battlefield'
              ? after
              : pump(after, [target.id], c.source, c.controller, {
                ...riders,
                ...(keywords.length > 0 ? { keywords } : {}),
                ...(grants.length > 0 ? { grants } : {}),
                ...(grantsAbilities.length > 0 ? { grantsAbilities } : {}),
              });
          },
        };
        const fragment: Partial<CardScript> = {
          triggers: [backed],
          ...(grantedTriggers.length > 0 ? { grantedTriggers } : {}),
          ...(grantedAbilities.length > 0 ? { grantedAbilities } : {}),
        };
        if (merge(built, fragment) === 'conflict') { unread.push({ line, why: 'field-conflict' }); continue; }
        compiled.push(line);
        continue;
      }
    }
    /*
      **Embalm and eternalize** (D673): the hand-written helpers Sacred Cat and Angel of Sanctions
      use, given the token's type line — the card's own, with Zombie put in front of its subtypes
      (CR 702.128a, 702.129a) — which is the one thing a line reader could not know. "Eternalize—
      {cost}, Discard a card" is the second printed shape (D579).
    */
    const zombie = /^(embalm|eternalize)\s*(?:[—-]\s*)?((?:\{[^}]*\})+)(,\s*discard a card)?\.?$/i
      .exec(line.replace(/\([^)]*\)/g, '').trim());
    if (zombie !== null && (zombie[3] === undefined || zombie[1]!.toLowerCase() === 'eternalize')) {
      const typed = parseTypeLine(def.typeLine);
      const tokenLine = `Token ${[...typed.supertypes, ...typed.types].join(' ')} \u2014 ${
        ['Zombie', ...typed.subtypes.filter((s) => s !== 'Zombie')].join(' ')}`;
      const ability = zombie[1]!.toLowerCase() === 'embalm'
        ? embalm(zombie[2]!, tokenLine)
        : eternalize(zombie[2]!, tokenLine, zombie[3] !== undefined);
      if (merge(built, { abilities: [ability] }) === 'conflict') { unread.push({ line, why: 'field-conflict' }); continue; }
      compiled.push(line);
      continue;
    }
    /*
      **Offspring {N}** (D674, CR 702.175): "You may pay an additional {N} as you cast this spell.
      If you do, when this creature enters, create a 1/1 token copy of it." Kicker's machinery, which
      is what it is: the optional extra cost is `kicker` (the cast records `KICKED` on the permanent
      as it arrives), and the payoff is the card's own enter trigger, conditioned on that record,
      making a token copy whose printed size is 1/1 (`copyAsToken`'s profile, as eternalize's 4/4).
      The enter trigger's event shape is taken from the line reader rather than written here.
    */
    /*
      **Ravenous** (D985, CR 702.156a): "This creature enters with X +1/+1 counters on it. If X is
      5 or more, draw a card when it enters." Read as those two sentences, each by the reader that
      already has it; both or neither.
    */
    if (/^ravenous$/i.test(line.replace(/\([^)]*\)/g, '').trim())) {
      const parts = [
        lineScriptFor('This creature enters with X +1/+1 counters on it.', def.name),
        lineScriptFor('When this creature enters, if X is 5 or more, draw a card.', def.name),
      ];
      if (parts.every((part) => part !== null)) {
        const fragment: Record<string, unknown> = {};
        const fits = parts.every((part) => merge(fragment, part!) === 'merged');
        if (fits && merge(built, fragment as Partial<CardScript>) === 'merged') { compiled.push(line); continue; }
        unread.push({ line, why: 'field-conflict' });
        continue;
      }
    }
    const offspring = /^offspring\s+((?:\{[^}]*\})+)$/i.exec(line.replace(/\([^)]*\)/g, '').trim());
    if (offspring !== null) {
      const enters = lineScriptFor('When this creature enters, draw a card.', def.name)?.triggers?.[0];
      if (enters !== undefined) {
        const cost = offspring[1]!;
        const fragment: Partial<CardScript> = {
          kicker: { cost, description: `Offspring ${cost}` },
          triggers: [{
            ...enters,
            description: 'when this creature enters, if its offspring cost was paid, create a 1/1 token copy of it',
            condition: (c) => (c.state.instances[c.source]?.counters[KICKED] ?? 0) > 0,
            effect: (c) => (c.state.instances[c.source]?.zone === 'battlefield'
              ? copyAsToken(c.state, c.controller, c.source, 1, { as: 'offspring', power: '1', toughness: '1' })
              : c.state),
          }],
        };
        if (merge(built, fragment) === 'conflict') { unread.push({ line, why: 'field-conflict' }); continue; }
        compiled.push(line);
        continue;
      }
    }
    const wardList = wardInList(line, def.name);
    if (wardList === 'refused') { unread.push({ line, why: 'no-reader' }); continue; }
    if (wardList !== null) {
      if (merge(built, wardList) === 'conflict') { unread.push({ line, why: 'field-conflict' }); continue; }
      compiled.push(line);
      continue;
    }
    if (isPrintedAbilityLine(line, def.name)) { compiled.push(line); continue; }

    /*
      A mana ability, asked **before** the general line reader and not after.

      `cardFromData` only answers when it can read the whole card, so a pain land with a second
      ability lands here — and until D497 this loop had no mana reader, so `lineScriptFor` claimed
      the line, built an ability out of its damage clause and dropped the `Add {U}` entirely.
      Cephalid Coliseum and ten other legal lands compiled to a land that taps for nothing, which
      is worse than an unread line: the bot plays it and then cannot use it.

      Order is the whole fix. Asked after, the general reader wins and the mana is lost again.
    */
    /*
      Path of Ancestry (D729): a mana line, then "When that mana is spent to cast a creature spell
      that shares a creature type with your commander, scry 1." The mana reads as the line before
      the rider, and the rider is a trigger the cast puts on the stack (`TriggerDef.whenManaSpent`).
    */
    const spentRider = /^(.+?\.)\s+When that mana is spent to cast a creature spell that shares a creature type with your commander, scry (\d+)\.?$/i.exec(line.trim());
    if (spentRider !== null) {
      const manaPart = manaAbilitiesFromLine(spentRider[1]!, def.name);
      const rider = manaSpentScryTrigger(Number(spentRider[2]!), def.name);
      if (manaPart !== null && rider !== null) {
        if (merge(built, { abilities: [...manaPart], triggers: [rider] }) === 'conflict') {
          unread.push({ line, why: 'field-conflict' });
          continue;
        }
        compiled.push(line);
        continue;
      }
    }
    /*
      And after an ability word (D1882, CR 207.2c): "Battlefront — {T}: Choose a color. Add …". The
      label has no rules meaning; keyword labels are kept by `withoutAbilityWord`'s own list.
    */
    const unlabelled = withoutAbilityWord(line);
    const mana = manaAbilitiesFromLine(line, def.name)
      ?? (unlabelled !== line ? manaAbilitiesFromLine(unlabelled, def.name) : null);
    // Mana "of the chosen color" on a card that never chose a colour would tap for nothing (D642).
    if (mana !== null && ((/\bthe chosen colou?r\b/i.test(line) && enterChoice?.kind !== 'color')
      || (/\bthe chosen type\b/i.test(line) && enterChoice?.kind !== 'creature-type'))) {
      unread.push({ line, why: 'no-reader' });
      continue;
    }
    if (mana !== null) {
      if (merge(built, { abilities: [...mana] }) === 'conflict') {
        unread.push({ line, why: 'field-conflict' });
        continue;
      }
      compiled.push(line);
      continue;
    }
    /*
      A line that promises mana and could not be read is **unread**, full stop. It does not go on to
      the general reader, which would build an ability out of whatever follows the `Add` and leave
      the card producing nothing — the Coliseum failure, generalised. See `isManaAbilityLine`.
    */
    /*
      With one exception (D666): a tap ability that also sacrifices **another** permanent —
      Phyrexian Tower's "{T}, Sacrifice a creature: Add {B}{B}." The mana-line parser refuses the
      sacrifice (which creature is a choice it does not model), and the general reader models it:
      it is how "Sacrifice a creature: Add {C}{C}" has always read. Taken only when every ability
      that comes back makes mana and nothing else came back, so the Coliseum failure cannot recur.
    */
    if (isManaAbilityLine(line)) {
      // And the Urza lands' "If you control an Urza's Mine and an Urza's Power-Plant, add {C}{C}{C}
      // instead" (D867), which the general reader makes as a counted mana ability (`producesTimes`).
      const urza = /^\{T\}: Add \{[WUBRGC]\}\. If you control an? [^,]+ and an? [^,]+, add (?:\{[WUBRGC]\})+ instead\.?$/i.test(line.trim());
      // And any other condition (D1925): "Add {G}. If you control four or more creatures, add {G}{G}
      // instead", made from the board as the ability resolves (`producesFromBoard`).
      const instead = !urza && /^\{T\}: Add (?:\{[WUBRGC]\})+\. If [^,]+, add (?:\{[WUBRGC]\})+ instead\.?$/i.test(line.trim());
      /*
        And the storage lands and mana batteries (D1307): an X of counters the mana parser does not
        take. Dwarven Hold and Bottomless Vault, which charge only while kept tapped, were held back
        until their controller could keep them so (D1309, `auto:keepTapped`).
      */
      const storage = /^[^:]*\bRemove (?:X|any number of) [^:,]+ counters from [^:,]+:/i.test(line.trim());
      /*
        And a fixed cost the mana parser does not take (D1417): energy, "{T}, Pay {E}: Add one mana of
        any color" (Servant of the Conduit, Solar Transformer), and one counter taken off, "{T}, Remove
        a charge counter from ~: Add one mana of any color" (Mirrodin's Core, Tendo Ice Bridge). The
        general reader reads both costs, and `manaSources` keeps such a row from the auto-payer,
        which pays neither: the player presses it. "{T}, Mill a card: Add {C}" (D1644, Millikin,
        Deranged Assistant) is the same again: `AbilityCost.mill`.
      */
      const paidFor = /^\{T\},\s*(?:Pay (?:\{E\})+|Remove an? [^:,]+ counter from [^:,]+|Mill (?:a|two|three) cards?):/i.test(line.trim());
      // And "{T}: Add …. <one more sentence>" (D1927): D1311's mana ability with a second effect, beside a
      // bare {T}. Kept only when every ability that comes back makes mana and carries that effect.
      const rider = !urza && !instead && /^\{T\}: Add (?:(?:\{[WUBRGC]\})+|one mana of any colou?r)\.\s+(?!Spend this mana|This mana|Activate only|If\b)[^.]+\.?$/i.test(line.trim());
      const sacrificing = urza || instead || rider || storage || paidFor || /^\{T\},\s*Sacrifice (?:an?|another) [^:,]+:/i.test(line.trim())
        ? lineScriptFor(line, def.name) : null;
      const makesMana = sacrificing !== null && Object.keys(sacrificing).every((key) => key === 'abilities')
        && (sacrificing.abilities ?? []).length > 0
        && (sacrificing.abilities ?? []).every((ability) => (ability.produces ?? []).length > 0
          && (ability.cost.sacrifice !== undefined || (urza && ability.producesTimes !== undefined)
            || (instead && ability.producesFromBoard !== undefined)
            || (rider && ability.effect !== undefined)
            || (storage && ability.cost.removeXCounters !== undefined && ability.producesPerX !== undefined)
            || (paidFor && (ability.cost.energy !== undefined || ability.cost.removeCounter !== undefined || ability.cost.mill !== undefined))));
      if (!makesMana) { unread.push({ line, why: 'no-reader' }); continue; }
      if (merge(built, sacrificing!) === 'conflict') { unread.push({ line, why: 'field-conflict' }); continue; }
      compiled.push(line);
      continue;
    }

    const fragment = lineScriptFor(line, def.name);
    if (fragment === null) { unread.push({ line, why: reasonFor(line) }); continue; }
    /*
      An activated ability that adds mana is a mana ability (CR 605.1a): it does not use the stack
      and may be activated while a spell is being paid for. So a line "<cost>: Add …" read by the
      general reader, as an ability with an effect and no \`produces\`, would use the stack and could
      not pay for the spell it was activated for (D1466, Cascading Cataracts' "Add five mana in any
      combination of colors"). It is refused, as D497 refuses "{T}: Add …". A loyalty ability is
      not a mana ability, and its cost ("+2:") has no mana symbol, so the pattern leaves it alone.
    */
    if (/^[^:"]*\{[^}]+\}[^:"]*:\s*Add\b/i.test(line.trim())
      && (fragment.abilities ?? []).some((ability) => ability.produces === undefined)) {
      unread.push({ line, why: 'no-reader' });
      continue;
    }
    /*
      "The chosen type" on a card that never chose one (D641) — Chromatic Armor chooses with an
      activated ability, a Changeling lord chooses nothing — would install an anthem for no type and
      look read. Refused, so the line stays visible as unread.
    */
    const reads = choiceReadBy(fragment);
    if (reads !== null && reads !== enterChoice?.kind) { unread.push({ line, why: 'no-reader' }); continue; }
    if (merge(built, fragment) === 'conflict') {
      unread.push({ line, why: 'field-conflict' });
      continue;
    }
    compiled.push(line);
  }

  /*
    The bot's answer to "choose a creature type / a color", aimed now that every line is read (D641).
  */
  /*
    A name chosen to stop spells (D1238): the bot names what an opponent has cast rather than a
    permanent with an ability, which is the Pithing Needle default.
  */
  if (built['entersChoice'] === 'card-name' && ((built['castLimits'] ?? []) as readonly string[]).includes('chosen-name')) {
    const nonland = JSON.stringify(row.oracle_text ?? '').toLowerCase().includes('choose a nonland card name');
    built['decisions'] = [cardNameDecision(nonland, 'spells')];
  }
  // A number chosen to stop noncreature spells (D1766): the bot counts the opponents' noncreature cards.
  if (built['entersChoice'] === 'number' && ((built['castLimits'] ?? []) as readonly string[]).includes('chosen-number-noncreature')) {
    const range = /choose a number between (\d+) and (\d+)/i.exec(String(row.oracle_text ?? ''));
    built['decisions'] = [numberDecision(range === null ? 0 : Number(range[1]), range === null ? 16 : Number(range[2]), true)];
  }
  if (built['entersChoice'] === 'creature-type' || built['entersChoice'] === 'color') {
    built['decisions'] = [enterChoiceDecision(
      built['entersChoice'], choiceAimOf(built['statics'] as CardScript['statics'], built['triggers'] as CardScript['triggers']),
      enterChoice?.except,
    )];
  }

  /*
    The size, now that the text has been read.

    A creature printed `*`/`*` has no size of its own — the number comes from a
    characteristic-defining ability — so whether the engine can play it depends on whether it read
    that ability, which is only known here. Lhurgoyf's count *is* read, and it is a 2/3 with two
    creature cards in a graveyard; Hand Goyf's is not, and dealing it would put a 0/0 on the
    battlefield for CR 704.5f to bin on arrival. So one is kept and the other refused.
  */
  if (hasType(typeLine, 'creature')) {
    const refusal = unsizeable(def.name, row, built.statics);
    if (refusal !== null) return { ok: false, why: refusal };
  }

  /*
    A land's basic land types tap for mana with nothing printed (CR 305.6), so nothing in the loop
    above reads that mana — `cardFromData` does, and only for a card it reads whole (D587). Added
    first, as `cardFromData` orders them, and only for a colour no free `{T}: Add` above already
    makes, so a land that prints its type's ability as well does not tap for it twice.
  */
  if (hasType(typeLine, 'land')) {
    const existing = (built['abilities'] ?? []) as readonly { cost?: { tap?: boolean }; produces?: readonly string[] }[];
    const free = new Set(existing
      .filter((a) => a.produces !== undefined && a.produces.length === 1 && JSON.stringify(a.cost) === '{"tap":true}')
      .map((a) => a.produces![0]));
    const intrinsic = intrinsicManaAbilities(typeLine.subtypes).filter((a) => !free.has(a.produces![0]!));
    if (intrinsic.length > 0) built['abilities'] = [...intrinsic, ...existing];
  }

  const anything = Object.keys(built).length > 0;
  return {
    ok: true,
    def,
    ...(anything ? { script: bargainMarked({ name: def.name, ...built } as CardScript, bargained.bargain) } : {}),
    compiled,
    unread,
    source: anything ? 'lines' : 'printed-only',
  };
}
