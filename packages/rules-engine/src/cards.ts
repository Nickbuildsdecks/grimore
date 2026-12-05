/**
 * The card layer: definitions, instances and zones.
 *
 * ## Why a tabletop and not a scripted engine
 *
 * Nothing here knows what a card *does*. A scripted engine has to implement each card individually,
 * so it only works for the cards someone has written code for — a few dozen out of roughly thirty
 * thousand — and a Commander deck would mostly not function. This models the cardboard instead:
 * every zone is manipulable, every move is legal, and the players apply the rules exactly as they do
 * at a kitchen table. That is what makes an entire game playable with any deck on day one. The
 * action set is deliberately shaped so per-card automation can be layered on later without changing
 * the state model.
 *
 * ## Why definitions are separate from instances
 *
 * A two-player Commander game is around 200 physical cards. Carrying a name, type line, mana cost
 * and oracle text on each instance costs roughly 350 bytes a card, which is 70KB of state before
 * anything has happened — past the 64KB `STATE_MAX_BYTES` the realtime contract allows for a state
 * payload. So instances carry a `defKey` into a per-game dictionary of unique cards (about 50 entries
 * for two decks), and `viewFor` inlines a definition only onto the cards that seat may actually see.
 * A redacted view is a fraction of the full state, which is what travels over the socket.
 */
import type { SeatIndex } from './types.js';
import type { Color } from './mana.js';

/** `library` index 0 is the top of the deck. `stack` is shared and not owned by a seat. */
export type ZoneId = 'library' | 'hand' | 'battlefield' | 'graveyard' | 'exile' | 'command' | 'stack'
  /*
    Phased out (D733, CR 702.26). Not a zone in the rules: the permanent stays on the battlefield
    and is treated as though it does not exist. Held apart in its own list so every reader of the
    battlefield passes over it without being told, and entered and left by `phaseOut`/`phaseIn`
    only, never by `relocate`: phasing changes no zone and fires nothing. Not in `ZONE_IDS`, so no
    tabletop move can name it.
  */
  | 'phased';

export const ZONE_IDS: readonly ZoneId[] = Object.freeze([
  'library', 'hand', 'battlefield', 'graveyard', 'exile', 'command', 'stack',
]);

export function isZoneId(value: unknown): value is ZoneId {
  return typeof value === 'string' && (ZONE_IDS as readonly string[]).includes(value);
}

/** Zones whose contents every seat may see in full. */
export const PUBLIC_ZONES: readonly ZoneId[] = Object.freeze(['battlefield', 'graveyard', 'exile', 'command', 'stack', 'phased']);

/**
 * A printed card. `imageUri` is optional on purpose: this environment cannot reach Scryfall, and a
 * fresh Grimore database has no card images either, so every card face has to be fully legible from
 * text alone. The UI treats an image as an enhancement, never a requirement.
 */
export interface CardDef {
  readonly name: string;
  readonly typeLine: string;
  readonly manaCost: string;
  readonly cmc: number;
  readonly oracleText: string;
  readonly colors: readonly string[];
  /** Printed power/toughness as strings, because `*` and `1+*` are legal values. */
  readonly power?: string;
  readonly toughness?: string;
  /** Printed starting loyalty, for a planeswalker. A string for the same reason P/T are. */
  readonly loyalty?: string;
  readonly imageUri?: string;
  readonly scryfallId?: string;
  /**
   * The other faces this card can be cast as, for a card printed with more than one (CR 708).
   *
   * The nested definitions are ordinary `CardDef`s and are registered in `cardDefs` under their
   * own keys as the deck loads, which is what makes the rest of the engine need no changes: a
   * spell cast as one face reads that face's definition and that face's script, through the same
   * `defKey` lookups everything else already does. See `CardInstance.castAs`.
   */
  readonly faces?: CardFaces;
  /**
   * What this creature **is** at each level, for a card with level up (CR 702.87, CR 711).
   *
   * Printed data rather than script behaviour, which is why it lives on the definition: a leveler's
   * `LEVEL 2-6 / 3/3 / first strike` is a line on the card, exactly as its base 1/1 is, and the
   * module that turns printed values into current ones is `characteristics.ts`. Putting it in the
   * script instead would mean that module reading the script registry, which it cannot — the
   * scripts import it.
   *
   * The ability that *adds* a counter is script behaviour and lives there, as `CardScript.levelUp`.
   *
   * Bands are read highest-`from`-first, so the list may be written in printed order and need not
   * name an upper bound: a creature with seven level counters is in the `from: 7` band because no
   * later one applies. A permanent with no level counters is in no band at all and is simply the
   * creature its P/T line prints.
   */
  readonly levelBands?: readonly LevelBand[];
}

/**
 * One level band of a leveler: what it is from this many level counters until the next band.
 *
 * `power` and `toughness` are numbers rather than the strings the printed line uses, because a
 * level band has never been printed with a `*` in it and a number is what the layer needs.
 */
export interface LevelBand {
  /** The lowest number of level counters this band applies at. */
  readonly from: number;
  readonly power: number;
  readonly toughness: number;
  /** Keywords the band grants, lowercased, as `printedKeywords` returns them. */
  readonly keywords?: readonly string[];
  /**
   * The counter the bands count (D637): `level` (the default, CR 711) or `charge`, a Spacecraft's
   * station (CR 721). Every band of one card counts the same counter.
   */
  readonly counter?: 'level' | 'charge';
  /**
   * In this band the permanent is an **artifact creature** with this band's size (D637): a
   * Spacecraft at its printed threshold, "It's an artifact creature at 8+".
   */
  readonly creature?: true;
}

/**
 * A card with more than one castable face, and which kind of printing it is.
 *
 * Four kinds, because the rules differ in a few places and nowhere else:
 *
 * - `split`: the card is **only** castable as one of its halves, and the whole card's printed
 *   characteristics — the combined cost, the summed mana value — are what it has everywhere but
 *   the stack (CR 708.4). "Cast Fire // Ice" is not a play; "Cast Fire" and "Cast Ice" are.
 * - `adventure`: the card itself is castable (it is a creature card), and `cards` holds the one
 *   instant or sorcery it may instead be cast as. An adventure that resolves is exiled rather than
 *   put into a graveyard, and its owner may then cast the creature out of exile.
 * - `modal`: a modal double-faced card (CR 712). The front face is the card in every zone but the
 *   battlefield, and the back face is a thing you may have *instead* — in this pool a land, which
 *   is **played** rather than cast and costs that turn's land drop. A permanent that arrived as its
 *   back face stays that face for as long as it is on the battlefield, which is the one place these
 *   differ from the other two: `playLand` points the instance's `defKey` at the face and keeps the
 *   card in `printedDefKey`, so every script, ability and mana source downstream reads the land
 *   with no changes at all — and `relocate`, which already restores `printedDefKey` on the way off
 *   the battlefield, makes the card in the graveyard the front face again (CR 712.4a).
 * - `transform`: a transforming double-faced card (CR 712, CR 701.28). The **same pointer flip as
 *   `modal`, made to happen later**: the card is cast and enters as its front face like any other
 *   creature, and an effect turns it over while it is on the battlefield. `transformPermanent`
 *   moves `defKey` to the other face and back, and because every reader downstream looks the face
 *   up through `defKey`, a 1/1 that transforms is a 3/2 flier to characteristics, to the script
 *   registry, to combat and to the table without any of them being told. Leaving the battlefield
 *   restores the front face through the same `printedDefKey` the other two use (CR 712.4a).
 *
 * Everything else about the three is the same, which is why they share a field: a face is a
 * definition, casting one is a cast, and the half on the stack is the half that resolves.
 *
 * The one shape deliberately **not** built is a modal back face that is a *spell* resolving into a
 * permanent — a creature on the back of a sorcery. Nothing in the pool is one, and the path would
 * be a guess: `castAs` describes a card on the stack and is cleared as it leaves, so such a
 * permanent would arrive as its front face. A card that needs it should add the branch with a test,
 * rather than find out.
 */
export interface CardFaces {
  /**
   * `prepare` (D978): a creature with a spell printed on it that is never cast from the hand. Its
   * one other face is the spell the creature lets you cast **a copy of** while it is prepared; see
   * `CardInstance.prepared`.
   *
   * `omen` (D979): an adventurer's shape, a creature with an instant or sorcery beside it, whose
   * spell is shuffled into its owner's library as it resolves rather than exiled.
   *
   * `flip` (D982): a Kamigawa flip card (CR 710). One card, cast as its upright half; "flip it"
   * turns it to the other half for good, while it stays on the battlefield. See `flipPermanent`.
   */
  readonly kind: 'split' | 'adventure' | 'modal' | 'transform' | 'prepare' | 'omen' | 'flip';
  readonly cards: readonly CardDef[];
}

/** The faces a card offers, or nothing. */
export const facesOf = (def: CardDef | undefined): readonly CardDef[] => def?.faces?.cards ?? [];

/**
 * Whether this card can be cast as itself.
 *
 * False for a split card and true for everything else, the adventurer included: an adventurer is a
 * creature card that happens to have a spell on it, and a split card is two spells with no card of
 * their own.
 */
export const castableAsPrinted = (def: CardDef | undefined): boolean => def?.faces?.kind !== 'split';

/**
 * One physical card at the table.
 *
 * `owner` never changes — it decides where a card returns to when it leaves the battlefield.
 * `zoneSeat` is whose side of the table the card is physically on right now. On the battlefield that
 * is its controller, so stealing a creature moves it to the thief's battlefield while `owner` still
 * sends it to its owner's graveyard when it dies. A separate `controller` field would be the same
 * information twice, and two copies can disagree.
 */
export interface CardInstance {
  readonly id: string;
  readonly defKey: string;
  readonly owner: SeatIndex;
  /** Whose zone the card is in. Always equals `zoneKey(zoneSeat, zone)`'s seat. */
  readonly zoneSeat: SeatIndex;
  readonly zone: ZoneId;
  readonly tapped: boolean;
  /** Face-down cards are visible to their controller and to nobody else. */
  readonly faceDown: boolean;
  /**
   * Put onto the battlefield face down by manifest (D1153, CR 701.40a): a 2/2 with no abilities that
   * may be turned face up for its mana cost if it is a creature card (CR 701.40b), or for its morph
   * cost if it has one. Cleared as it turns face up.
   */
  readonly manifested?: true;
  /**
   * Suspected (D1156, CR 701.60): "it has menace and can't block for as long as it's suspected". A
   * designation of the permanent, read by `characteristicsOf`; cleared as it leaves the battlefield.
   */
  readonly suspected?: true;
  /** Deliberately shown to the whole table, which beats a face-up card in a hidden zone. */
  readonly revealed: boolean;
  readonly counters: Readonly<Record<string, number>>;
  /**
   * A Class's level (D638, CR 716): a designation, not a counter, so proliferate cannot raise it.
   * Absent on the battlefield means level 1, which is where every Class starts (CR 716.2a); cleared
   * when the card leaves, because the new object starts again at 1 (CR 400.7).
   */
  readonly classLevel?: number;
  /**
   * The Saga chapters whose "This Saga gains …" has resolved on this object (D1400, Urza's Saga). The
   * gained ability is printed on the card and live only once its chapter is here: an effect with no
   * end, which ends when the permanent leaves (CR 611.2c, CR 400.7). Cleared on the way out.
   */
  readonly gainedChapters?: readonly number[];
  /**
   * A Room's doors (D1298, CR 709.5): which are unlocked, by face index. Set as a Room arrives from
   * a cast door, which unlocks that door; absent means every door is locked, which is how a Room
   * arrives any other way. Cleared when the card changes zone, because the new object starts again
   * (CR 400.7).
   */
  readonly doors?: readonly boolean[];
  /**
   * Its controller's standing answer to "You may choose not to untap ~ during your untap step"
   * (D1309, CR 502.3): keep it tapped. Set and cleared by `auto:keepTapped`; the untap step reads it.
   * Cleared when the card changes zone (CR 400.7).
   */
  readonly keepTapped?: true;
  /**
   * The turn an effect gave this card flashback "until end of turn" (D694): Snapcaster Mage,
   * Mission Briefing. The flashback cost is the card's mana cost. Cleared when the card changes
   * zone (CR 400.7), and only good for that turn.
   */
  readonly flashbackGrantedTurn?: number;
  /**
   * The turn this card was discarded (D1480): set as it goes from a hand to a
   * graveyard, cleared on any other move (CR 400.7). Mayhem asks it: "if you discarded it this turn".
   */
  readonly discardedTurn?: number;
  /**
   * The Aura that put this creature onto the battlefield (D722, `AuraDef.reanimates`), which
   * sacrifices it as it leaves. Cleared on any zone change: a new object is not the one animated.
   */
  readonly animatedBy?: string;
  /**
   * What was chosen **as this permanent entered** (D641, CR 614.12): "As ~ enters, choose a creature
   * type" or "… a color". Statics that say "the chosen type" or "the chosen color" are filled in
   * from it as they are installed. Cleared when the card leaves, because the new object chooses
   * again (CR 400.7).
   */
  readonly chosen?: {
    readonly type?: string; readonly color?: 'W' | 'U' | 'B' | 'R' | 'G'; readonly name?: string; readonly number?: number;
    /** "As ~ enters, choose an opponent" (D1985): the seat chosen, "the chosen player". */
    readonly player?: SeatIndex;
  };
  /**
   * The commander tax on **this** commander (D640, CR 903.8), for a deck with two commanders: each
   * partner pays for its own casts. A deck with one keeps the tax on the seat (`Seat.commanderTax`),
   * which is what the tabletop's manual adjustment edits. See `commanderTaxFor`.
   */
  readonly commanderTax?: number;
  /**
   * The creature this exiled card is **encoded on** (cipher, D936, CR 702.99): its id and the
   * object it was then, so a creature that left and came back no longer carries it (CR 702.99c).
   * Cleared whenever the card moves.
   */
  readonly encodedOn?: { readonly id: string; readonly seq?: number };
  /**
   * A **copy of a card**, not a card (D936, CR 707.12): made in exile to be cast ("cast a copy of
   * the encoded card"). It ceases to exist as it leaves the stack for anywhere but the battlefield,
   * where a permanent copy becomes a token, and when the offer to cast it is declined (the decline
   * moves it, and `relocate` ends it).
   */
  readonly cardCopy?: true;
  /** Equipment, auras and anything else physically on another card. */
  readonly attachedTo: string | null;
  /**
   * The player an Aura is attached to (D765, CR 303.4): "Enchant player", the Curses. Set as the
   * Aura resolves aimed at a player; `attachedTo` stays null. Cleared when the Aura leaves the
   * battlefield.
   */
  readonly enchantedSeat?: SeatIndex;
  /**
   * The turn this Mount became saddled (D776, CR 702.171): saddled until end of turn, so it is
   * saddled exactly while this equals the current turn. Cleared when it changes zones.
   */
  readonly saddledTurn?: number;
  /**
   * Phased out **indirectly** (D733, CR 702.26g): an Aura or Equipment that phased out because the
   * permanent it is attached to did. It phases in only with that permanent, still attached.
   */
  readonly phasedIndirectly?: true;
  /**
   * An emblem (D734, CR 114): an object in its controller's command zone with the abilities quoted
   * in "You get an emblem with …". Not a card and not a permanent; it never moves and can't be
   * affected. Its statics and triggers work from the command zone.
   */
  readonly emblem?: true;
  /**
   * The permanent that exiled this card "until it leaves the battlefield" (CR 400.7e).
   *
   * Set on the *exiled* card rather than on the exiler, for the same reason `attachedTo` is set on
   * the Aura: one card in exile is exiled by at most one thing, while one Banisher Priest could
   * in principle be holding several. The exiler's leave trigger looks up whatever points at it.
   */
  readonly exiledBy?: string;
  /**
   * The creature this card haunts (D1979, CR 702.55): set as a haunt card is exiled "haunting target
   * creature", and read when that creature dies, for "When the creature ~ haunts dies".
   */
  readonly haunting?: string;
  /**
   * The permanent this card was exiled with by an imprint (D717; linked abilities, CR 607.2a):
   * Chrome Mox's "you may exile a nonartifact, nonland card from your hand", read later by "the
   * exiled card's colors". Unlike `exiledBy` nothing gives it back. Keyed to the permanent's
   * `objectSeq` as well as its id, because a Mox that leaves and returns is a new object with no
   * imprint (CR 400.7); and cleared when this card leaves exile, by `relocate`.
   */
  readonly imprintedOn?: { readonly id: string; readonly seq: number };
  /**
   * The turn this card was drawn (D721): Sylvan Library's "choose two cards in your hand drawn this
   * turn". Set by `drawFromLibrary` and cleared by `relocate` when the card changes zone again, so
   * only a card still in the hand it was drawn into carries it.
   */
  readonly drawnTurn?: number;
  /**
   * The other half of a **soulbond** pair (CR 702.95): the creature this one is paired with.
   *
   * The first link in this engine between two permanents that is not an attachment, and the two
   * are different in every way that matters. An attachment is **one-directional** — the Aura knows
   * its host, the host knows nothing — because one host can carry several Auras and each Aura has
   * exactly one host. A pair is **symmetric and exclusive**: each member is paired with the other
   * and with nothing else, so the fact is written on both and `pairedWith` on either one is enough
   * to find the pair.
   *
   * Recorded here rather than in a register on `GameState`, for the reason `MYRIAD` gives: a fact
   * about an instance is already per-permanent, already serialised to Redis and already visible on
   * the card, and a list somewhere else is a list that can fall out of step with the battlefield.
   * A pair breaks by state-based action the moment either member stops being a creature its
   * controller controls, and that check is a pass over the board rather than a register to keep.
   *
   * Only ever set while **both** members are on the battlefield. `relocate` clears it, so a
   * creature that dies and comes back is unpaired, which is what the rules say — it is a new
   * object.
   */
  readonly pairedWith?: string;
  /**
   * The turn this card was foretold, which is the only reason the engine has to remember it
   * (CR 702.143b: a foretold card cannot be cast on the turn it was foretold).
   *
   * On the instance rather than in a list somewhere, because it is a fact about this card and it
   * has to survive the card sitting in exile across several turns. Absent on everything else,
   * which is also how `legalActions` tells a foretold card in exile from a card exiled by a
   * Banisher Priest — both are face down in exile and only one of them is castable.
   */
  readonly foretoldTurn?: number;
  /**
   * The face this card was cast as, while it is on the stack: a def key, into `cardDefs`.
   *
   * A spell on the stack has the characteristics of **only** the face being cast (CR 708.4), so
   * this is read in preference to `defKey` by `characteristicsOf` — which is what makes "counter
   * target creature spell" miss an adventure's instant half and catch the creature, off one line
   * rather than off a special case in every reader.
   *
   * On the instance rather than only on the stack object because the *card* is what gets targeted:
   * a counterspell's filter is handed a card id and looks up its characteristics, and a stack
   * object it never saw cannot help it. Cleared by `relocate` on the way off the stack, like
   * `tapped` and `frozen` — the card in the graveyard afterwards is the whole card again.
   */
  readonly castAs?: string;
  /**
   * Set on a card in exile that went there as an adventure resolved, which is the whole of what
   * makes the creature castable later.
   *
   * The same shape as `foretoldTurn`: a fact about this card that has to survive it sitting in
   * exile for several turns, and the thing that tells `legalActions` this exiled card is a play
   * while the one a Banisher Priest took is not. No turn is recorded because, unlike foretell,
   * there is no wait — the adventure resolved, and the creature is castable from then on.
   */
  readonly onAdventure?: true;
  /**
   * The spell said "return ~ to its owner's hand" as it resolved (D1443): Research the Deep's "If you
   * win, return Research the Deep to its owner's hand". Read as it leaves the stack, where buyback's
   * return is, and cleared there. Not past flashback, whose exile replaces anywhere else (CR 702.33a).
   */
  readonly returnsToHandAsItResolves?: true;
  /**
   * Prepared (D978): "While it's prepared, you may cast a copy of its spell. Doing so unprepares it."
   *
   * A designation on the permanent, set by "enters prepared" and "~ becomes prepared", cleared by
   * casting the copy and by leaving the battlefield (a new object is not prepared, CR 400.7). It is
   * the whole of what makes the copy a play: `legalActions` offers one for each prepared permanent
   * whose card has a `prepare` face, and `castSpell` makes the copy as it is cast.
   */
  readonly prepared?: true;
  /**
   * The X its spell was cast with (D985), for its own enters-the-battlefield abilities: "If X is 5
   * or more, draw a card when it enters" means that X (CR 107.3m). Set as the spell resolves into
   * this permanent, only when X was more than 0; gone when it leaves the battlefield.
   */
  /** The X of the "Monstrosity X" that made it monstrous (D2000, CR 701.32c), for "When ~ becomes monstrous". */
  readonly monstrousX?: number;
  readonly castX?: number;
  /**
   * The mana spent on its spell (D1513), for its own enters abilities: Toph's "earthbend X, where X
   * is the amount of mana spent to cast her". Set as the spell resolves into this permanent, only
   * when some was spent; gone when it leaves the battlefield, as `castX` is.
   */
  readonly castManaSpent?: number;
  /**
   * Set on a card in exile that one seat has been told it may **play** until a deadline (D583) —
   * "Exile the top card of your library. You may play that card this turn."
   *
   * The third fact of this shape beside `foretoldTurn` and `onAdventure`, and the first that is a
   * *play* rather than a cast: a land exiled this way may be played as the turn's land, which
   * neither of the other two can be.
   *
   * - `by` is the seat that was told, which is not read off the zone: an exile zone belongs to the
   *   card's owner, and the permission belongs to whoever resolved the effect.
   * - `through` is the deadline as printed. `this-turn` ends with the turn it was given in;
   *   `your-next-turn` ends with the first turn of `by`'s that *ends after* `grantedTurn` — so a
   *   permission given in your own turn lasts through the rest of it and all of your next one,
   *   and one given in an opponent's turn lasts until your next turn is over.
   *   `your-next-end-step` ends as `by`'s next end step **begins**, whichever turn gave it.
   *
   * Cleared by `endTurnCleanup` (or on entering the end step) at the deadline and by `relocate` when the card leaves exile, so a
   * card that was played, or taken somewhere else by another effect, does not carry it along.
   */
  /**
   * Counters this spell will enter with (D1429): a clone's "except it enters with an additional
   * +1/+1 counter on it", decided as it resolves on the stack and put on as it arrives, through
   * `addCounters` so a Hardened Scales sees them. Set and consumed within the one resolution.
   */
  readonly pendingCounters?: Readonly<Record<string, number>>;
  /**
   * "You may cast target artifact card from your graveyard this turn" (D1512): Silas Renn, Emry,
   * Zul Ashur, Heiko, Norika, Vohar. `by` may cast this card from the graveyard during `turn`, at
   * its own timing and for its own cost; `yardPermission` reads it. Cleared by `relocate` when the
   * card leaves the graveyard, so the new object it becomes was never told anything.
   */
  readonly yardCastTurn?: { readonly by: SeatIndex; readonly turn: number };
  readonly playFromExile?: {
    readonly by: SeatIndex;
    readonly grantedTurn: number;
    /** `plotted` (D922): no deadline; free, at sorcery speed, on a turn after `grantedTurn`. */
    // `warped` (D931): no deadline; for its printed cost, at its own timing, on a turn after `grantedTurn`.
    // `while-exiled` (D1163): no deadline, "You may play them" (Runestone Caverns); ends when the card leaves exile.
    // `during-your-next-turn` (D1883): only on a later turn of `by`'s; `until-your-next-turn`: from now until `by`'s next turn.
    readonly through: 'this-turn' | 'your-next-turn' | 'your-next-end-step' | 'plotted' | 'warped' | 'while-exiled'
      | 'during-your-next-turn' | 'until-your-next-turn';
    /** "You may **cast** that card" (D1236): a spell only, never a land drop. */
    readonly castOnly?: true;
    /**
     * "… without paying its mana cost" (D1344): Mind's Desire, Urza, Lord High Artificer, Oracle's
     * Vault. Played for nothing, at its own timing, until the deadline.
     */
    readonly free?: true;
    /**
     * "… for {2} rather than its mana cost" (D1422, airbend): an alternative cost, the whole of what
     * the spell costs in mana while it is cast from exile under this permission.
     */
    readonly cost?: string;
    /**
     * "A spell cast this way costs {2} more to cast" (D2112, Elite Spellbinder): added to whatever
     * the spell costs while it is cast from exile under this permission.
     */
    readonly extraCost?: string;
  };
  /**
   * The life was paid for a shock land as it was played (D587), so it enters untapped. Set by the
   * land play just before the arrival is settled, and cleared by the arrival as it reads it — it
   * lives for exactly the one step between. See `CardScript.payLifeToEnterUntapped`.
   */
  readonly paidToEnterUntapped?: true;
  /**
   * Cast as a prototype (D934, CR 702.160): the smaller size and the prototype cost's colours, which
   * replace the printed ones on the stack and on the battlefield (CR 702.160b). Kept as bestow's bit
   * is, and cleared the same way: anywhere but the stack and the battlefield it is the whole card.
   */
  readonly prototype?: { readonly power: number; readonly toughness: number; readonly colors: readonly Color[] };
  /**
   * A merged permanent's other cards (D1987, mutate, CR 721): each a snapshot of the card as it was
   * when it merged, kept off `instances` while it is part of this permanent. The permanent shows its
   * topmost card (`defKey`) and has the abilities of all of them (`mergedKeys`). When it leaves the
   * battlefield every card goes to the same zone (CR 721.3): the permanent's own card as this
   * instance, the others recreated from these snapshots.
   */
  readonly merged?: readonly CardInstance[];
  /** The snapshot on top, when it is one of `merged`; absent, the permanent's own card is on top. */
  readonly mergedTop?: string;
  /** The permanent's own card's key while another card covers it, to restore as it leaves. */
  readonly mergedOwnKey?: string;
  /** The keys of every card in the merge but the one on top: the abilities it has besides the top's. */
  readonly mergedKeys?: readonly string[];
  /** How many times this permanent has mutated (CR 702.140d's "the number of times"). */
  readonly timesMutated?: number;
  /**
   * Set while this card is being cast — and then while it is on the battlefield — **as an Aura
   * rather than as a creature**, because its bestow cost was paid (CR 702.103b).
   *
   * The engine's first permanent that is a different *kind of thing* depending on how it was cast.
   * A Boon Satyr is an Enchantment Creature; bestowed, the same card is an Enchantment — Aura,
   * and it is not a creature at all while it is attached to one. `characteristicsOf` reads this
   * flag in the same breath as `castAs` and the face-down profile, for the same reason all three
   * are read there: everything downstream asks one function what this object is, and a reader that
   * had to know about bestow is a reader that will forget.
   *
   * It is set at **cast time**, not on resolution, because the difference is public from the
   * moment the spell is announced: a bestowed Boon Satyr on the stack is an Aura spell, so
   * "counter target creature spell" does not touch it.
   *
   * `relocate` keeps it on the stack and on the battlefield and clears it everywhere else, the way
   * it treats `faceDown`: the card in the graveyard afterwards is an ordinary creature card again,
   * which is what can be reanimated or recast. And when the creature it enchants leaves, the flag
   * is cleared where it stands — the Aura stops being one and becomes a creature (CR 702.103c),
   * which is the one rule in this engine that changes a permanent's type without it moving.
   */
  readonly bestowed?: true;
  /**
   * Returned to the battlefield as "an enchantment. (It's not a creature.)" (D837, the Enduring
   * cycle): this object is not a creature for as long as it stays. On the instance rather than an
   * effect so the snapshot taken as it leaves still says so, which is what stops it returning
   * again; `relocate` clears it on the way out, so the card in the graveyard is a creature card.
   */
  readonly returnedNoncreature?: true;
  readonly isToken: boolean;
  readonly isCommander: boolean;
  /**
   * The card this instance is printed as, when a copy effect has made it something else.
   *
   * A copy effect is layer 1 (CR 613.1a), and the engine applies it by pointing `defKey` at the
   * copied card: everything downstream — characteristics, the script that gives it abilities, the
   * definition the table draws — then reads the copy without a single one of them having to know
   * that copying exists. This is what makes that honest rather than permanent. A copy effect from
   * "enters as a copy" lasts as long as the permanent does, so `relocate` — the one place a card
   * changes zone — puts `defKey` back when it leaves the battlefield. A Clone that copied a Shivan
   * Dragon is a Clone again in the graveyard, which is what can be reanimated.
   */
  readonly printedDefKey?: string;
  /**
   * How many times this card has changed zones: the same card, a different **object** (CR 400.7).
   *
   * The engine keeps one id per physical card, which is what lets the table animate a card from a
   * hand to a graveyard and a test follow it. But the rules say a card that changes zones becomes
   * a new object, and one rule depends on it: a spell that targeted a creature does not resolve
   * against the creature that comes *back* (CR 608.2b). A Cloudshift in response to a Doom Blade
   * is the whole point of the card and it cannot work without this counter. Absent means zero.
   */
  readonly objectSeq?: number;
  /**
   * Damage marked on this permanent, which is wiped in the cleanup step. Separate from toughness
   * because toughness is computed and damage is not: a creature with 3 damage that gets +3/+3 stops
   * being dead, and that only works if the damage is remembered rather than subtracted at the time.
   */
  readonly damage: number;
  /**
   * The turn this permanent came under its controller's control. A creature is summoning sick while
   * `enteredTurn >= state.turn`: anything that entered on an earlier turn has, by definition, been
   * there since the start of the current turn.
   */
  readonly enteredTurn: number;
  /**
   * The turn a loyalty ability of this planeswalker was activated, or absent for never.
   *
   * One loyalty ability per planeswalker per turn (CR 606.3), and "per turn" is the whole
   * restriction — it is not a tap, and the ability is not used up, so there is nothing else on
   * the instance that could record it.
   */
  readonly loyaltyUsedTurn?: number;
  /**
   * The turn each of this permanent's activated abilities was last used, by ability index — for
   * the abilities that print "Activate only once each turn" (CR 602.5f). Absent for never.
   *
   * **A turn number rather than a boolean, which is what makes the reset free.** `=== state.turn`
   * is the whole question, so nothing has to clear this in the cleanup step the way
   * `spellsCastThisTurnBy` and `cardsDrawnThisTurn` are cleared. Exactly the shape
   * `loyaltyUsedTurn` already is, one index deeper — and it is a separate field rather than a
   * generalisation of that one because CR 606.3's restriction is per *planeswalker*, not per
   * ability: two different loyalty abilities on one card are still one activation a turn, where
   * two "once each turn" abilities on one card are one each.
   *
   * Keyed by ability index as a string, because that is what a `Record` serialises to and the view
   * crosses a wire. On the instance rather than in `GameState` so CR 400.7 falls out: a permanent
   * that leaves and comes back is a new object with a new id and its ability back, which is the
   * rule a blink is about (#283).
   */
  readonly abilityUsedTurn?: Readonly<Record<string, number>>;
  /**
   * How many times each ability was activated in the turn `abilityUsedTurn` records (D943), for
   * "Activate no more than twice each turn". Absent for a key means once.
   */
  readonly abilityUseCount?: Readonly<Record<string, number>>;
  /** Each "only once" ability used (D1133), keyed as `abilityUsedTurn`, with the object it was. */
  readonly abilityExhausted?: Readonly<Record<string, number>>;
  /**
   * This permanent does not untap during its controller's next untap step (CR 502.2).
   *
   * A flag on the instance rather than a continuous effect, because it is not one: nothing about
   * the permanent is different while it is set — it has the same power, the same abilities and the
   * same keywords — and the only thing in the game that reads it is the untap step, which clears
   * it as it declines to untap. One use, then gone, which is what "next untap step" means.
   *
   * Keyed to the permanent rather than to a seat, so a creature that changes controller stays
   * frozen: that is the rule for the effects that read "its controller's next untap step", because
   * the controller is read when the step comes round rather than when the effect was created.
   */
  readonly frozen?: boolean;
  /**
   * This permanent owes an echo payment in its controller's next upkeep (CR 702.29b).
   *
   * Echo is not "every upkeep": it is the **first** upkeep after the permanent came under your
   * control, once, and then never again — so the trigger needs something that says whether this is
   * that upkeep. A flag set when it arrives and cleared by the trigger that read it, rather than
   * arithmetic on `enteredTurn`: "since your last upkeep" is not "this turn or last turn" at a
   * four-seat table, where a permanent that entered on an opponent's turn has had no upkeep of its
   * controller's in between.
   *
   * Set wherever a permanent *comes under a controller's control* — the arrivals pass, and a
   * change of control — because the rule is about control and not about entering: a creature
   * stolen by a Mind Control has its own echo to pay, and the Mind Control's controller pays it.
   */
  readonly echoDue?: true;
}

/**
 * A permanent that is face down, and so has none of its card's abilities (CR 707.2).
 *
 * One predicate rather than the condition written out at each of the places that has to respect
 * it — a trigger loop, a mana source, an activated ability, a continuous effect, the characteristics
 * themselves — because a list of five places is a list somebody adds a sixth to without noticing.
 *
 * Only on the battlefield: a face-down card in exile is a card nobody may read, which is a question
 * for `viewFor` rather than for the rules.
 */
export const isFaceDownPermanent = (inst: CardInstance): boolean =>
  inst.faceDown && inst.zone === 'battlefield';

/**
 * A face-down *object*: a permanent, or a spell waiting on the stack (CR 707.2, 707.4).
 *
 * The wider of the two predicates, and the one `characteristicsOf` uses, because what a face-down
 * thing *is* has the same answer in both places — a 2/2 creature with no name. The narrower
 * `isFaceDownPermanent` is about abilities not applying, and every one of those questions is
 * asked about the battlefield.
 *
 * The stack is here for morph: a face-down creature spell is anonymous on the way down as well as
 * once it lands, so an opponent holding Essence Scatter can see a creature spell to counter and
 * cannot see which one.
 */
export const isFaceDownObject = (inst: CardInstance): boolean =>
  inst.faceDown && (inst.zone === 'battlefield' || inst.zone === 'stack');

/** Key into `GameState.zones`. The stack is shared, so it is not seat-scoped. */
export function zoneKey(seat: SeatIndex, zone: ZoneId): string {
  return zone === 'stack' ? 'stack' : `${seat}:${zone}`;
}

/** A deck as content rather than as 60 repeated objects. */
export interface DeckEntry {
  readonly card: CardDef;
  readonly count: number;
}

export interface DeckSpec {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** Goes to the command zone when the table format uses one; otherwise joins the library. */
  readonly commander?: CardDef;
  /**
   * A second commander (D640, CR 702.124): partners, "Partner with", a Background, a Doctor's
   * companion. Placed beside `commander`, and each pays its own tax and deals its own 21.
   */
  readonly partner?: CardDef;
  readonly cards: readonly DeckEntry[];
}

/** Lowercased name. Two printings of one card share a definition, which is what we want here. */
export function defKeyFor(card: CardDef): string {
  return card.name.trim().toLowerCase();
}

export function deckSize(spec: DeckSpec): number {
  return spec.cards.reduce((n, e) => n + e.count, 0) + (spec.commander ? 1 : 0);
}
