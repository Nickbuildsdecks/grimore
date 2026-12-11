/**
 * The shape of a card script.
 *
 * The aim is that adding a card is a few declarative lines, because the engine has to grow one card
 * at a time and a scripting API that is tedious stops getting used. A script says what a card
 * *needs* (targets, costs) and what it *does* (an effect built from `effects.ts`); the engine owns
 * everything else — paying the cost, putting it on the stack, checking targets are still legal,
 * putting it in the graveyard afterwards, and noticing that something died.
 *
 * A card with no script still works. It can be cast if its mana cost parses, it resolves onto the
 * battlefield if it is a permanent, and its printed keywords are read from its oracle text — so an
 * unscripted Grizzly Bears attacks and blocks correctly. What it will not do is anything written in
 * prose, and the table says so rather than pretending: an unscripted spell resolves with no effect
 * and the log records that it was not automated, which is the honest version of "the computer did
 * something you did not expect".
 */
import type { CardDef, ZoneId } from './cards.js';
import type { BlockerClause, CreatureKindWord, Keyword, TypeLine } from './characteristics.js';
import type { EffectContext, EffectFn, PumpOptions } from './effects.js';
import type { Color, ManaType } from './mana.js';
import type { GameState, SeatIndex } from './types.js';
import type { ActivationTiming, AttackedTarget, DecisionAnswer, DecisionZone, Step, Target } from './turnTypes.js';

/** What a spell or ability needs pointed at it before it can be put on the stack. */
export interface TargetSpec {
  /**
   * "Target … that player controls" in a trigger whose event names a player (D2201): the permanent
   * must be controlled by the player the event was about. `hit` is the player a damage event hit or
   * an attack was aimed at (`StackObject.attacked`); `actor` is the player who acted (`StackObject.actor`,
   * absent meaning the trigger's controller). `attacking-hit` (D2205) is a creature attacking the player
   * `hit` names: Ordruun Mentor's "target creature that's attacking that player". Read off the stack object the target is chosen for, by
   * `forTheEventPlayer`, both as the target is chosen and as the trigger resolves.
   */
  readonly ofEventPlayer?: 'hit' | 'actor' | 'attacking-hit';
  /**
   * Which of the chosen modes this spec belongs to, by position among them (D1473), set by
   * \`modeTargetSpecs\`. Each mode's "target" is its own instance of the word (CR 601.2c), so two
   * modes may choose the same object; within one mode they may not.
   */
  readonly modeInstance?: number;
  /**
   * What may be pointed at. The `graveyard-*` kinds point at a *card* in a graveyard rather than a
   * permanent on the battlefield — a different object in a different zone, which is why they are
   * their own kinds rather than a filter on `creature`. A card in a graveyard has no continuous
   * effects applied to it, so its **printed** type is what it is; `graveyard-card` takes any card
   * and leaves the rest to `filter`.
   *
   * `spell` and `ability` are both objects on the stack and are *not* interchangeable: a spell is a
   * card and an ability is not, so they arrive as different `Target` shapes and a card that takes
   * either says `spell-or-ability` rather than hoping. Those three are the printed difference
   * between a Cancel, a Stifle and a Disallow.
   *
   * `player-or-planeswalker` is `any` minus the creatures, and it exists because the difference is
   * printed: a Shock says "any target" and a Lava Spike says "target player or planeswalker", and
   * the whole of what makes Lava Spike a worse card for its cost is that it cannot kill a creature.
   * Reading it as `player` loses the planeswalker half, reading it as `any` gains a creature the
   * card may not touch, and both are a different card.
   */
  readonly kind:
    | 'creature' | 'permanent' | 'player' | 'any' | 'player-or-planeswalker' | 'spell'
    | 'ability' | 'spell-or-ability'
    // A spell on the stack or a permanent (D1339): Venser's "target spell or permanent". The
    // permanent half is narrowed by `filter` ("or creature", "or nonland permanent").
    | 'spell-or-permanent'
    // Any permanent or any player (D2092): Animation Module's "target permanent or player".
    | 'permanent-or-player'
    | 'graveyard-creature' | 'graveyard-land' | 'graveyard-card';
  /** Shown to the player choosing, e.g. "target creature an opponent controls". */
  readonly description: string;
  /** How many of this spec. Defaults to 1. */
  readonly count?: number;
  /** "up to": the spell is castable with fewer, including none. */
  readonly optional?: boolean;
  /**
   * An "up to" target that may be **passed over** (D1745): a chosen target that is not legal for it
   * is offered to the next spec instead, so "up to one target planeswalker and up to one target
   * artifact" can be just the artifact. Targets are matched to specs by position, and most effects
   * read them by position, so only a reader whose effect does the same to every target sets this.
   */
  readonly passable?: true;
  /**
   * "X target creatures", "up to X target creatures" (D1566): how many is the X announced with the
   * spell or ability (CR 601.2b, before targets are chosen at CR 601.2c). Read with an open count;
   * `withAnnouncedX` makes it exactly X (`'exact'`) or at most X (`'up-to'`) once X is known, and an X
   * of 0 leaves the spec out: nothing is targeted.
   */
  readonly countFromX?: 'exact' | 'up-to';
  /**
   * "This ability still resolves if its target becomes illegal" (D1249, Gilded Drake): the
   * ability is not countered for having lost its target (CR 608.2b), and its effect checks the
   * target itself.
   */
  readonly resolvesAnyway?: true;
  /**
   * With `optional`, the fewest that may be chosen (D1024): "**one or two** target creatures" is
   * `count: 2, optional: true, min: 1`. A spell or ability needs that many legal targets to be cast
   * or put on the stack, and is announced with no fewer.
   */
  readonly min?: number;
  /**
   * Advice to the bot: how many of an "any number of targets" spec to take (D579).
   *
   * The bot fills a spec to its `count`, which is right for "up to two target creatures" and
   * wrong for a number that is only a ceiling — a Fireball aimed at everything on the table,
   * its caster's own creatures included, with the damage divided to nothing. Not a restriction:
   * a person may take as many as the spec allows.
   */
  readonly botTakes?: number;
  /**
   * Advice to the bot for a spec whose count is only a ceiling (D1356): "any number of target
   * creatures". It takes the best candidate, then goes on taking only while the next one is on the
   * same side of its ranking as the first. Descent of the Dragons takes the opponents' creatures
   * and stops before its own; March from the Tomb, whose candidates are all in its own graveyard,
   * takes as many as the total allows. When the first is one of its own permanents and the spec is
   * not `friendly`, it takes that one only (Scapegoat). Not a restriction: a person may take as
   * many as the spec allows.
   */
  readonly botWhileSameSide?: true;
  /**
   * Extra restriction beyond the kind, e.g. only creatures you control.
   *
   * `source` is the card the targeting belongs to, when there is one — the permanent whose
   * ability this is, or the spell being cast. That is what "another target creature" and "a
   * creature this is not already attached to" need, and without it a script would have to guess
   * which of the candidates was itself.
   */
  readonly filter?: (
    state: GameState, candidate: Target, controller: SeatIndex, source?: string,
  ) => boolean;
  /**
   * A bound read off the announced X (D1577): "destroy target creature with power X or less",
   * "counter target spell with mana value X". `filter` is the phrase without the bound, which is
   * what decides whether the play is offered at all, since X is not chosen yet; `withAnnouncedX`
   * folds this in once it is (CR 601.2b before 601.2c), at the cast and again at resolution
   * (CR 608.2b), so a target pumped past X in response is no longer legal.
   */
  readonly filterX?: (
    state: GameState, candidate: Target, controller: SeatIndex, source: string | undefined, x: number,
  ) => boolean;
  /**
   * "Up to two target cards **from a single graveyard**" (D1216): every target this spec takes has
   * the same owner, so they come from one graveyard. Checked across the chosen targets in
   * `checkTargets`, which is the only place that sees them together; the bot picks the rest from
   * the first one's graveyard.
   */
  readonly sameOwner?: true;
  /**
   * "For each opponent, … up to one target creature **that player controls**" (D1375): no two of
   * this spec's targets share a controller, so each opponent loses at most one. Checked across the
   * chosen targets in `checkTargets`, as `sameOwner` is; the bot skips a candidate whose controller
   * it has already taken.
   */
  readonly differentControllers?: true;
  /**
   * "For each opponent, goad **target** creature that player controls" (D2207): with
   * `differentControllers`, and required, one target for each player who controls a legal one.
   * Checked across the chosen targets in `checkTargets`; the bot already takes one from each (D1375).
   */
  readonly eachController?: true;
  /**
   * "Up to three target creature cards **with total mana value 3 or less**" (D1354): the targets this
   * spec takes total at most this mana value. Checked across them in `checkTargets`, as `sameOwner`
   * is; the bot takes each while the total still allows it.
   */
  readonly totalManaValueAtMost?: number;
  /**
   * Advice to the bot: what this points at is being **helped**, not hit.
   *
   * Not a restriction, and deliberately not one. "Prevent the next 3 damage that would be dealt to
   * any target" may legally be aimed at an opponent's creature, and at a four-player table there
   * are reasons to; a filter that stopped it would be a different card. What it changes is which
   * legal target the bot *picks*, because its default is "the enemy and the enemy's creatures" —
   * sensible for the removal and the burn that are most of what targets anything, and exactly
   * backwards for a shield, which is simply thrown away on an opponent.
   *
   * Declared on the spec, like `preventsDamage` is declared on the card, the mode or the ability:
   * the engine does not read either, and both exist because the bot cannot work out intent from an
   * effect it has not run yet.
   *
   * **The pump spells carry it now** (D252), and the paragraph that used to sit here said they did
   * not and that fixing it would be "a change to five cards' measured behaviour rather than a
   * flag". That was right about the cost and wrong about the size: it is eleven specs, eight on
   * spells and three on Auras, plus `BESTOW_TARGET` — and what made it worth doing was finding out
   * what the omission had been doing. `granted-abilities` caught an Ophidian Eye enchanting the
   * **opponent's** creature, which hands the opponent the card draw: not a wasted spell, a gift.
   */
  readonly friendly?: boolean;
  /**
   * Advice to the bot: what this points at is **exiled and comes back as a new object**
   * (CR 400.7) — a blink.
   *
   * The second hint of its kind and the first that cuts both ways, which is why it is not folded
   * into `friendly`. A blink is not a help or a hit; it is a help *or* a hit depending on whose
   * permanent it lands on, and the thing that decides is what the permanent loses by leaving. A
   * token ceases to exist (CR 111.7), so blinking an opponent's is the best removal on the board
   * and blinking your own destroys a creature for nothing. Counters, Auras and the damage marked on
   * it all go the same way, and an Aura's owner decides the sign: your Pacifism on their creature is
   * freed by the blink, their Pacifism on yours is shed by it.
   *
   * The bot could not possibly work any of that out from a spec it has not run — `chooseTargets`
   * reads a candidate list and a `filter`, neither of which says "and then it comes back". Three
   * cards carry it: Soulherder's end step, Cloudshift and Flickerwisp, which between them cover the
   * friendly and the hostile reading.
   *
   * Not a restriction, like `friendly`: pointing a Soulherder at your own token is legal and stays
   * legal, because a player may have a reason (a token about to be exiled by something worse, or a
   * board where the Soulherder's counter is the last point of damage needed). It changes what the
   * **bot** picks, and `BotOptions.blinksWell` is the flag that prices the change.
   */
  readonly blinks?: boolean;
  /**
   * Advice to the bot: this bonus is only paid off by the creature **dealing combat damage**.
   *
   * The third hint of its kind, and it exists because `friendly` turned out to answer only half the
   * question. `friendly` says which *side* to aim at; D252 applied it to eleven specs and the
   * Ophidian Eye promptly started landing on a Wall of Air and an Omenspeaker, where a trigger that
   * reads "whenever this creature deals damage to a player" fires exactly never. The bot's
   * ordering among its own creatures is `creatureValue` — power plus toughness plus keywords — and
   * by that measure a 0/4 flying Wall (5.5) is a better creature than a 1/1 flying lifelink
   * Healer's Hawk (4). It is, for every purpose except this one.
   *
   * So this is not "the best creature" but "a creature that can attack at all", and it is a fact
   * rather than a weight: `defender` and a blanket `cantAttack` are permanent, where tapped and
   * summoning-sick wear off and a bonus that lasts outlives them. A spec carrying this ranks the
   * creatures that can never attack below the ones that can, and changes nothing else.
   *
   * Only for a bonus whose *whole* value is in the attack. A Giant Growth deliberately does not
   * carry it: pumping a blocker to win a fight is half of what the card is for, and a Wall is often
   * the right answer. Four specs do: Ophidian Eye's Aura, Distortion Strike ("can't be blocked"),
   * Tainted Strike (infect damage) and Crimson Wisps (haste).
   *
   * Not a restriction, like `friendly` and `blinks`: enchanting the Wall stays legal, because a
   * player may have a reason this cannot see. `BotOptions.helpsAnAttacker` is the flag that prices
   * the change.
   */
  readonly helpsInCombat?: boolean;
  /**
   * A quantity split among the targets of this spec, announced as the spell is cast (CR 601.2d):
   * "Arc Lightning deals 3 damage divided as you choose among one, two, or three targets."
   *
   * The number is the whole amount, and the division is a fact about the *cast* rather than about
   * the resolution — both players can read it off the stack before deciding whether to respond,
   * the way they can read X and the chosen modes.
   *
   * **Two rules come free of the amount, and that is why there is no `min` field here.** Each
   * chosen target must be assigned at least one (CR 601.2d), and the whole amount must be
   * assigned — so `count: 3, divided: 3` *is* "one, two, or three targets": zero targets leaves
   * three unassigned, and a fourth target would have nothing left to give it. A card that divided
   * four among up to three would read "one, two, or three" the same way, and both are exactly
   * what the printed cards say.
   *
   * What a target that becomes illegal takes with it is its share, and nothing else (CR 608.2b):
   * the spell still resolves against the targets it has left, and the damage assigned to the one
   * that is gone is simply not dealt. It is not redistributed — a player who could move it would
   * be re-dividing after the window to respond had closed.
   */
  readonly divided?: number;
  /**
   * The amount divided is the X announced for the spell (D1358): "Rolling Thunder deals X damage
   * divided as you choose among any number of targets". `divided` is then 0 and only marks the
   * spec as one that divides; `dividedAmountOf` gives the amount for an X.
   */
  readonly dividedX?: true;
}

/**
 * When a triggered ability fires.
 *
 * `step` covers "at the beginning of your upkeep" and the end step. The rest are the events the
 * engine raises as it works, and adding a new one means raising it in the engine as well — which is
 * deliberate friction: a trigger nothing fires is worse than no trigger at all.
 */
/**
 * Who a board-watching "becomes tapped" or "leaves the battlefield" is about (D1121). With no `who`
 * (or `self`) it is the permanent's own event, as it always was; `attached` is its host (D994).
 * `any` and `another` watch the board, narrowed by the rest: whose (`of`), what card type or
 * subtype, token or not, and a counter on it. `withoutDying` is "leaves the battlefield without
 * dying"; `wasAttacking` is the subject being declared as an attacker as it tapped, refused by
 * `notAttacking` ("if it isn't being declared as an attacker").
 */
export interface BoardSubjectFilter {
  readonly who?: 'self' | 'attached' | 'any' | 'another';
  readonly of?: 'you' | 'opponent';
  readonly what?: 'creature' | 'artifact' | 'land' | 'permanent' | 'creature-or-land';
  readonly ofSubtypes?: readonly string[];
  readonly nontoken?: true;
  readonly token?: true;
  readonly withCounter?: string;
  readonly withoutDying?: true;
  readonly notAttacking?: true;
  /**
   * "Whenever a player taps a land **for mana**" (D1915, Manabarbs): a tap that paid for mana, by a
   * mana ability pressed or by the payment's auto-tapper. And "a **nonbasic** land" (Burning Earth).
   */
  readonly forMana?: true;
  readonly nonbasic?: true;
  /**
   * "Whenever a permanent is returned to **your hand**" (D2007): a leave whose card went to a hand
   * (`toHand`), owned by the watcher's controller (`ownedBy`), and "another **nonland** permanent
   * you control" (`nonland`). Azorius Aethermage, Justice, Stormfront Riders.
   */
  readonly toHand?: true;
  readonly ownedBy?: 'you';
  readonly nonland?: true;
  /** Set by the engine on a leave (D2007): whether the card went to a hand, and its owner. */
  readonly wentToHand?: boolean;
  readonly subjectOwner?: SeatIndex;
  // What `raise` writes on the event when the board watches it (D1121), never on a trigger.
  readonly subjectSeat?: SeatIndex;
  readonly subjectTypes?: readonly string[];
  readonly subjectSubtypes?: readonly string[];
  readonly subjectIsToken?: boolean;
  readonly subjectCounters?: Readonly<Record<string, number>>;
  readonly died?: boolean;
  readonly declaredAttacking?: boolean;
  /** Set by the engine (D1915): the tap was for mana, and the subject's supertypes. */
  readonly tappedForMana?: boolean;
  readonly subjectSupertypes?: readonly string[];
}

export type TriggerEvent =
  | {
      readonly kind: 'etb';
      /**
       * Whose entry it watches. `self` — the default, and what most cards do — is the permanent's
       * own arrival. `another` is every creature *but* this one, and `any` is both, which is the
       * "~ or another creature" templating.
       */
      readonly who?: 'self' | 'another' | 'any';
      /** Who controls the permanent entering. Ignored for `who: 'self'`. */
      readonly of?: 'you' | 'opponent' | 'any';
      /**
       * "Whenever your commander enters" (D1984): a commander the watcher's controller owns.
       * `controlled` (D2071): "a commander you control", one the watcher's controller controls,
       * whoever owns it.
       */
      readonly commander?: true | 'controlled';
      /**
       * What kind of permanent. `permanent` is the default because a `who: 'self'` trigger already
       * knows what its own card is — but a trigger watching the *board* almost always says
       * "creature", and without this an Impact Tremors fires for its own arrival as an enchantment.
       *
       * `land` is the landfall templating — "whenever a land you control enters" — and it is a
       * separate value rather than a filter because a land is not a creature and the two questions
       * are asked by different cards. A land entering has always raised this event; until a card
       * asked, nothing could hear it.
       */
      /**
       * `artifact` and `enchantment` are the two the board-watchers print as often as `creature`
       * and that nothing could read until D477: *Contraband Kingpin*, *Reckless Fireweaver*,
       * constellation and eerie. They are answered from `subjectTypes` below rather than from a
       * boolean of their own.
       */
      // D2091: "another creature or artifact you control enters" (Haliya, Weftstalker Ardent).
      readonly what?: 'creature' | 'permanent' | 'land' | 'artifact' | 'enchantment' | 'artifact-or-creature'
        // D2226: "another creature or planeswalker" (the Lilianas), "a creature or enchantment" (Rite of Harmony).
        | 'creature-or-planeswalker' | 'creature-or-enchantment';
      /**
       * "Whenever a **nonartifact** permanent you control enters" (D1538, Cloudstone Curio), "a
       * nonland / noncreature permanent": the card type it must not have, asked of the live type line
       * the event carries (`subjectTypes`). A missing type line refuses.
       */
      readonly notType?: 'artifact' | 'creature' | 'land' | 'enchantment';
      /**
       * "a **nontoken** creature you control enters" (D484) — `dies`' own filter, on the entry.
       *
       * **101 legal corpus lines** print it across the board prologues, 68 of them on a plain
       * "nontoken creature", and the reason it is printed is always the same: a deck that makes
       * tokens would otherwise trigger its own payoff off its own chaff. A token entering is still
       * a permanent entering; it is just not this trigger's business.
       *
       * Answered from `subjectIsToken` below, which the engine now sets on an entry as well as on
       * a death — that one-word asymmetry is the whole of what blocked these lines.
       */
      readonly nontoken?: boolean;
      /**
       * Only a token (D706): "Whenever you create a token" (Mirkwood Bats, Chatterfang's kin), read
       * as a token entering under your control — one trigger per token, as creating does.
       */
      readonly token?: true;
      /** Set by the engine when it raises the event. */
      readonly subjectSeat?: SeatIndex;
      /** Set by the engine when it raises the event: whether the subject is a creature. */
      readonly subjectIsCreature?: boolean;
      /** Set by the engine when it raises the event: whether the subject is a token (D484). */
      readonly subjectIsToken?: boolean;
      /** Set by the engine when it raises the event: whether the subject is a land. */
      readonly subjectIsLand?: boolean;
      /**
       * "When ~ enters **untapped**" (D679, Mystic Sanctuary): only an arrival untapped. A fact about
       * the event, so it is asked as the trigger fires and not again — tapping the land for mana in
       * response does not undo it. Answered from `subjectTapped`, which the engine sets.
       */
      readonly untapped?: true;
      /**
       * And its mirror (D818): "Whenever a permanent you control enters **tapped**, untap it"
       * (Amulet of Vigor). Asked of the arrival, as `untapped` is.
       */
      readonly tapped?: true;
      /** Set by the engine when it raises an entry: whether the subject arrived tapped. */
      readonly subjectTapped?: boolean;
      /**
       * Set by the engine when it raises the event: the subject's **live** card types, lowercased.
       *
       * **Deliberately not merged with the two booleans above**, which look like the same fact and
       * are not. `isCreature` is the characteristics answer — a crewed Vehicle and an animated land
       * reach it by routes a type line read at face value does not — and every board-watching
       * creature trigger in the pool is tested against it. Re-expressing those two filters on the
       * type line would be a behaviour change on all of them, which D477 is not; this field answers
       * the type-line questions nothing else asks.
       */
      readonly subjectTypes?: readonly string[];
      /**
       * Set by the engine: the counters it entered with, by name — a permanent can arrive with
       * them (CR 614.1c, a replacement effect), which is what `withCounter` is asked of.
       */
      readonly subjectCounters?: Readonly<Record<string, number>>;
      /**
       * **The characteristic filters** (D478): "a creature you control **with power 3 or greater**
       * enters", "**with toughness 4 or greater** dies", "**with a +1/+1 counter on it** dies",
       * "**with flying** enters".
       *
       * ~19 legal cards one unread line from a finished script print one of these, which made it
       * the largest thing D477's board parse had to refuse. All four are asked of what the event
       * carries — `subjectPower`, `subjectToughness`, `subjectCounters`, `subjectKeywords` — and
       * not of the board, because by the time a death trigger resolves the permanent is in a
       * graveyard with no counters and no keywords at all (CR 603.6e, and `subjectCounters`'
       * docblock is where this reading was first written down).
       *
       * Both bounds of each, because both halves are printed: "power 3 or greater" is Elemental
       * Bond and "power 2 or less" is Mentor of the Meek.
       */
      readonly powerAtLeast?: number;
      readonly powerAtMost?: number;
      readonly toughnessAtLeast?: number;
      readonly toughnessAtMost?: number;
      /** "With power equal to its toughness" (D2008, Symmetry Matrix): the two numbers the event carries. */
      readonly powerEqualsToughness?: true;
      /** One counter the permanent has to have at least one of, by name: `'+1/+1'`. */
      readonly withCounter?: string;
      /** One keyword it has to have — "a creature you control **with flying** enters". */
      readonly withKeyword?: Keyword;
      /** Set by the engine when it raises the event: the subject's power and toughness as it was. */
      readonly subjectPower?: number;
      readonly subjectToughness?: number;
      /** Set by the engine when it raises the event: the keywords it had, lowercased. */
      readonly subjectKeywords?: readonly string[];
      /**
       * "Whenever a **Dragon** you control enters", "whenever another **Zombie** you control dies"
       * — the subtypes the permanent has to be one of (D479).
       *
       * The board's half of the question D474 added to the cast event, and it arrives second for a
       * reason worth keeping: the cast event carried the spell's subtypes from the start, so the
       * cast parse could read "a Spirit or Arcane spell" on day one, while this event carried only
       * types and the board parse had to refuse every tribe. **About 40 legal cards** print one,
       * spread over 30-odd shapes with one or two cards each — Dragon, Cartouche, Ally, Human,
       * Zombie, Vampire and a long tail.
       *
       * Any-of, and matched case-insensitively, exactly as the cast event's `ofSubtypes` is.
       */
      readonly ofSubtypes?: readonly string[];
      /** "Another non-Human creature you control enters / dies" (D1905): not of these subtypes. */
      readonly notSubtypes?: readonly string[];
      /** Set by the engine when it raises the event: the subject's live subtypes, as printed. */
      readonly subjectSubtypes?: readonly string[];
      /** Set by the engine when it raises the event: *which* permanent entered. See `subject`. */
      readonly subject?: string;
      /**
       * "When ~ enters **from a graveyard**" (D2040: Treacherous Pit-Dweller, Triarch Praetorian),
       * "Whenever a creature enters **from your graveyard**" (Dredging Claw): `'any'` for any
       * graveyard, `'yours'` for the watcher's controller's. Asked of `enteredFromGraveyard`, the
       * seat whose graveyard it left, which the engine sets as it raises the event. And
       * `'yours-or-cast'` (D2046, Prized Amalgam's "if it entered from your graveyard or you cast it
       * from your graveyard"): either that, or it was cast from its controller's graveyard.
       */
      readonly fromGraveyard?: 'any' | 'yours' | 'yours-or-cast';
      readonly enteredFromGraveyard?: SeatIndex;
      /**
       * The subject words of an entry (D1112): "a **white** creature you control enters", "a
       * **colorless** creature", "a **legendary** creature", "a creature **with mana value 6 or
       * greater**" (Dragon Breath's cycle). Asked of what the event carries, as the size filters are.
       */
      readonly colour?: string;
      /**
       * And (D2142) "a **nonwhite** creature dies" (Agyrem), "a **nonblack** creature enters" (Grave
       * Peril): not of that colour. "Another **multicolored** creature you control dies" (Rienne): two
       * colours or more.
       */
      readonly notColour?: string;
      readonly multicoloured?: true;
      readonly colorless?: true;
      readonly legendary?: true;
      readonly manaValueAtLeast?: number;
      readonly manaValueAtMost?: number;
      /** "Whenever a **nonbasic** land enters under an opponent's control" (D2241, Spectrum Sentinel). */
      readonly nonbasic?: true;
      /** "Whenever a **face-down** creature you control enters" (D2245: Kadena, Trail of Mystery). */
      readonly faceDown?: true;
      /** Set by the engine (D2245): whether the subject entered face down. */
      readonly subjectFaceDown?: boolean;
      /** Set by the engine: the subject's live colours, whether it is legendary, its mana value. */
      readonly subjectColours?: readonly string[];
      readonly subjectLegendary?: boolean;
      readonly subjectManaValue?: number;
      /** Set by the engine (D2241): whether the subject is basic. */
      readonly subjectBasic?: boolean;
    }
  | {
      readonly kind: 'dies';
      /**
       * As `etb`: `self` is this creature dying, `another` is any other, `any` is both.
       *
       * `attached` is the fourth, and it is the Aura's or the Equipment's own creature — "when
       * enchanted creature dies" (52 legal corpus lines), "whenever equipped creature dies" (17).
       * D433 added it to `attacks` and `combat-damage` and deferred it here on a question about
       * ordering, and the answer was a defect: the dying creature is relocated *before* the event
       * is raised, and `relocate` detaches everything pointing at it, so by the time the trigger is
       * matched the attachment is gone. The event carries the hosts it had as it left (D437) — the
       * third reader in three increments to need a fact the state no longer holds.
       */
      // And `haunted` (D1979): the creature this card, in exile, haunts.
      readonly who?: 'self' | 'another' | 'any' | 'attached' | 'haunted';
      readonly of?: 'you' | 'opponent' | 'any';
      /**
       * "Whenever a creature **dealt damage by ~ this turn** dies" — Sengir Vampire's sentence
       * (D566). `self` is this permanent as the thing that dealt the damage, and the only value:
       * the "dealt damage by enchanted creature" form is one card, refused where the row would be.
       *
       * Not a fact about the creature that died so much as about the pair, which is why it is not
       * one of the characteristic filters below: it is answered from `subjectDamagedBy`, the list
       * the engine copies onto the event from `AutomationState.damagedBy`, and matched in
       * `fireTrigger`, the one place that knows which permanent is watching. Any damage counts —
       * the Vampire's bite did not have to be what killed it (CR 603.10a reads the turn's record).
       */
      readonly damagedBy?: 'self';
      /** Set by the engine: the source refs that dealt this permanent damage this turn. */
      readonly subjectDamagedBy?: readonly string[];
      /** As `etb`'s, minus `land`: "whenever a land dies" is not a sentence Magic prints. */
      /** `creature-or-planeswalker` is Cruel Celebrant's: "dies" is said of exactly those two (CR 700.4). */
      /**
       * `land` (D995) only from "a land is put into a graveyard from the battlefield", which is the
       * same event spelled out: the engine raises `dies` for every permanent that reaches a
       * graveyard from the battlefield, and "dies" is the word Magic keeps for creatures.
       */
      readonly what?: 'creature' | 'permanent' | 'artifact' | 'enchantment' | 'land' | 'creature-or-planeswalker'
        // D1122: "another creature or artifact you control is put into a graveyard from the
        // battlefield" (Marionette Apprentice) and "~ or another nonland permanent you control".
        | 'artifact-or-creature' | 'nonland'
        // D1935: "an artifact or enchantment is put into your graveyard from the battlefield" (Scrapheap).
        | 'artifact-or-enchantment';
      /**
       * Set by the engine when it raises the event: what was attached to the dying permanent as it
       * left the battlefield, which is what `who: 'attached'` is answered from.
       *
       * It has to travel with the event because `relocate` has already detached everything pointing
       * at the card by the time this is matched — the live board says the Aura is on nothing. See
       * `GameState.detached`.
       */
      readonly attachments?: readonly string[];
      /**
       * "a **nontoken** creature you control dies", which is how nearly every death payoff is
       * printed — and the clause that stops a deck of 1/1 tokens draining the table to zero by
       * accident. A token dying is still a creature dying; it is just not this trigger's business.
       */
      readonly nontoken?: boolean;
      /**
       * "… is put into **your** / **an opponent's** graveyard from the battlefield" (D1014): whose
       * graveyard it went to, which is its owner's (CR 400.3) — not who controlled it. Asked of
       * `subjectOwner`, which the engine carries because a dying token has no instance left.
       */
      readonly owner?: 'you' | 'opponent';
      /** Set by the engine (D1014): the dying permanent's owner, whose graveyard it goes to. */
      readonly subjectOwner?: SeatIndex;
      /**
       * "Whenever an **attacking** creature you control dies" (D2242: Kardur, Brazen Cannonade, Ares)
       * and "a **blocking** creature an opponent controls" (Death Tyrant): in combat as it died, from
       * its last-known snapshot (`LastKnown.attacking`), which the engine copies onto the event.
       */
      readonly attacking?: true;
      readonly blocking?: true;
      readonly subjectAttacking?: boolean;
      readonly subjectBlocking?: boolean;
      readonly subjectSeat?: SeatIndex;
      readonly subjectIsCreature?: boolean;
      /** Set by the engine when it raises the event. */
      readonly subjectIsToken?: boolean;
      /**
       * Set by the engine: the counters the permanent had **before** it left, by counter name.
       *
       * Last known information (CR 608.2h / 603.6e), and the one piece of it a card in this pool
       * actually needs: a Hangarback Walker has to make a Thopter for each +1/+1 counter it had,
       * and by the time its own death trigger resolves the card is in a graveyard with no counters
       * at all — `relocate` wipes them on the way out, which is the rule. Read in the effect as
       * `EffectContext.subjectCounters`. Nothing wider is snapshotted: when a card needs the power
       * it had, or the types, this is where that goes.
       */
      readonly subjectCounters?: Readonly<Record<string, number>>;
      /**
       * **The characteristic filters** (D478): "a creature you control **with power 3 or greater**
       * enters", "**with toughness 4 or greater** dies", "**with a +1/+1 counter on it** dies",
       * "**with flying** enters".
       *
       * ~19 legal cards one unread line from a finished script print one of these, which made it
       * the largest thing D477's board parse had to refuse. All four are asked of what the event
       * carries — `subjectPower`, `subjectToughness`, `subjectCounters`, `subjectKeywords` — and
       * not of the board, because by the time a death trigger resolves the permanent is in a
       * graveyard with no counters and no keywords at all (CR 603.6e, and `subjectCounters`'
       * docblock is where this reading was first written down).
       *
       * Both bounds of each, because both halves are printed: "power 3 or greater" is Elemental
       * Bond and "power 2 or less" is Mentor of the Meek.
       */
      readonly powerAtLeast?: number;
      readonly powerAtMost?: number;
      readonly toughnessAtLeast?: number;
      readonly toughnessAtMost?: number;
      /** "With power equal to its toughness" (D2008, Symmetry Matrix): the two numbers the event carries. */
      readonly powerEqualsToughness?: true;
      /** One counter the permanent has to have at least one of, by name: `'+1/+1'`. */
      readonly withCounter?: string;
      /** One keyword it has to have — "a creature you control **with flying** enters". */
      readonly withKeyword?: Keyword;
      /** One keyword it must not have had as it died (D1777): Wilhelt's "if it didn't have decayed". */
      readonly withoutKeyword?: Keyword;
      /** Set by the engine when it raises the event: the subject's power and toughness as it was. */
      readonly subjectPower?: number;
      readonly subjectToughness?: number;
      /** Set by the engine when it raises the event: the keywords it had, lowercased. */
      readonly subjectKeywords?: readonly string[];
      /**
       * "Whenever a **Dragon** you control enters", "whenever another **Zombie** you control dies"
       * — the subtypes the permanent has to be one of (D479).
       *
       * The board's half of the question D474 added to the cast event, and it arrives second for a
       * reason worth keeping: the cast event carried the spell's subtypes from the start, so the
       * cast parse could read "a Spirit or Arcane spell" on day one, while this event carried only
       * types and the board parse had to refuse every tribe. **About 40 legal cards** print one,
       * spread over 30-odd shapes with one or two cards each — Dragon, Cartouche, Ally, Human,
       * Zombie, Vampire and a long tail.
       *
       * Any-of, and matched case-insensitively, exactly as the cast event's `ofSubtypes` is.
       */
      readonly ofSubtypes?: readonly string[];
      /** "Another non-Human creature you control enters / dies" (D1905): not of these subtypes. */
      readonly notSubtypes?: readonly string[];
      /** Set by the engine when it raises the event: the subject's live subtypes, as printed. */
      readonly subjectSubtypes?: readonly string[];
      /** Set by the engine when it raises the event: *which* creature died. See `subject`. */
      readonly subject?: string;
      /**
       * The subject words of a death (D1113), as `etb` has them since D1112: "a **white** creature
       * you control dies", "a **legendary** creature", "a creature **token** dies". Asked of what it
       * was as it died.
       */
      readonly colour?: string;
      /**
       * And (D2142) "a **nonwhite** creature dies" (Agyrem), "a **nonblack** creature enters" (Grave
       * Peril): not of that colour. "Another **multicolored** creature you control dies" (Rienne): two
       * colours or more.
       */
      readonly notColour?: string;
      readonly multicoloured?: true;
      readonly colorless?: true;
      readonly legendary?: true;
      readonly token?: true;
      /**
       * "Whenever an **equipped** creature you control dies" (D2143, Stone Haven Outfitter): an
       * Equipment was attached to it as it died, asked of `attachments`.
       */
      readonly equipped?: true;
      /** Set by the engine: the subject's colours as it died, and whether it was legendary. */
      readonly subjectColours?: readonly string[];
      readonly subjectLegendary?: boolean;
      /**
       * Set by the engine: the other permanents that died in the same pass (D1113). They are asked
       * about this death too, from wherever they went: a Blood Artist destroyed in the same wipe
       * still sees the others die (CR 603.10a, leaves-the-battlefield abilities look back).
       */
      readonly alongside?: readonly string[];
    }
  /**
   * "Whenever **you** attack" — one event for the whole declaration, not one per creature.
   *
   * The same moment as `attacks` below and a different question. `attacks` is about a creature, so
   * it is raised once per attacker; this is about the *declaration*, so it is raised once however
   * many creatures were in it (CR 508.1). 92 legal corpus lines print "Whenever you attack" and 5
   * the longer spelling of the same sentence, "Whenever one or more creatures you control attack" —
   * and until this event existed neither could be written, because reading them off `attacks` would
   * have fired an Adeline for every attacker instead of once per combat (D442).
   *
   * Raised only when at least one attack was declared, which is what "one or more" means: a seat
   * that attacks with nothing has not attacked.
   *
   * **A myriad token raises nothing here either**, for the reason the declaration handler's own
   * comment gives: a myriad token was never declared as an attacker (CR 508.4), so it is not part
   * of this declaration any more than it is part of battalion's count.
   *
   * There is no size filter and no type filter, and the corpus is why: 8 legal lines print
   * "with three or more creatures", 8 "with one or more <type>", 7 "a player", and each of those is
   * a restriction this event cannot express — so they stay unread rather than being read as the
   * bare declaration, which would be a wrong reading of a real card (D362). `withAtLeast` can
   * arrive here the day one of them is worth finishing.
   */
  | {
      readonly kind: 'attack-declared';
      /**
       * Whose declaration it watches. `you` is the default and the only form printed: "whenever
       * **you** attack" is about the watcher's own controller. The other two values exist because
       * every `by` in this file means the same three things, and a reader that needed "whenever an
       * opponent attacks" would otherwise be the one to invent a fourth vocabulary.
       */
      readonly by?: 'you' | 'opponent' | 'any';
      /**
       * How many creatures were declared, on the **raised** event (D631). Counted from the
       * declaration itself, so a myriad token made afterwards is not in it (CR 508.4).
       */
      readonly attackers?: number;
      /**
       * "Whenever you attack with **three or more** creatures" (D631), on the **watched** event:
       * fires only when the declaration had at least this many.
       */
      readonly atLeast?: number;
      /**
       * "Whenever an opponent attacks **you**" / "one or more creatures attack you" (D996), on the
       * **watched** event: the declaration had an attacker aimed at the watcher's own seat — the
       * player only for `you`, the player or one of their planeswalkers for `you-or-planeswalker`.
       */
      readonly at?: 'you' | 'you-or-planeswalker';
      /**
       * "Whenever you attack **a player**" (D1118): at least one attacker was declared at a player,
       * not only at planeswalkers.
       */
      readonly atAPlayer?: true;
      /**
       * "Whenever one or more creatures attack **one of your opponents**" (D2207), on the **watched**
       * once-for-each-player event (`perPlayer`): the player attacked is not the watcher's controller.
       */
      readonly atOpponent?: true;
      /**
       * "Whenever one or more **Dragons** you control attack" (D1261, The Ur-Dragon), on the
       * **watched** event: at least one attacker of this creature type. `attackerSubtypes`, on the
       * raised event, is each attacker's subtypes as it was declared.
       */
      readonly withSubtype?: string;
      /** And its opposite (D1541): "you attack with one or more non-Gnome creatures" — an attacker not of it. */
      readonly withoutSubtype?: string;
      readonly attackerSubtypes?: readonly (readonly string[])[];
      /**
       * "Whenever one or more legendary creatures / artifact creatures / nontoken Vampires / creatures
       * with power 4 or greater you control attack (a player)" (D1700), on the **watched** event: at
       * least one attacker of every `kinds` word and, with `clauses`, answering to one of them (D498's
       * blocker words), aimed at a player when `atAPlayer`. Read off `attackerIds` and
       * `attackerAtPlayer`, which the raised event carries in declaration order.
       */
      readonly withAttacker?: {
        readonly kinds?: readonly CreatureKindWord[];
        readonly clauses?: readonly BlockerClause[];
        readonly atAPlayer?: true;
        /** At least this many attackers that fit (D1916): "you attack with two or more Spiders". One by default. */
        readonly atLeast?: number;
        /** "With counters on them" (D2083, Metropolis Angel): a counter of any kind, not a marker. */
        readonly withCounters?: true;
      };
      readonly attackerIds?: readonly string[];
      readonly attackerAtPlayer?: readonly boolean[];
      /** Each attacker's defending seat, in declaration order (D1863): the player, or the planeswalker's controller. */
      readonly attackerDefenders?: readonly SeatIndex[];
      /**
       * Once for each player attacked (D2204): "Whenever you attack a player, goad target creature
       * that player controls" (Seifer, Karazikar). On the **watched** event, a trigger that fires once
       * for each player the declaration attacked; on the **raised** event, one of those, its fields
       * narrowed to the attackers aimed at that player, who is `defender`. A watcher without the flag
       * never sees these, and a watcher with it never sees the declaration's own event.
       */
      readonly perPlayer?: true;
      readonly defender?: SeatIndex;
      /**
       * "Whenever an opponent attacks you with **two or more** creatures" (D1863), and Mangara's "if
       * two or more of those creatures are attacking you and/or planeswalkers you control", on the
       * **watched** event: at least this many attackers were aimed at the watcher's own seat, as `at`
       * says (the player only, or the player and its planeswalkers).
       */
      readonly atLeastAtYou?: number;
      /** Set by the engine (D996): the seats attacked as players, and the seats attacked at all. */
      readonly playersAttacked?: readonly SeatIndex[];
      readonly seatsAttacked?: readonly SeatIndex[];
    }
  | {
      readonly kind: 'attacks';
      /**
       * "Whenever a **nontoken** creature you control attacks" (D1184, Militia's Pride): `dies`' and
       * `etb`'s filter on the attacker. The engine writes `subjectIsToken` on the event.
       */
      /** "Whenever a modified creature you control attacks" (D1738, CR 700.9): the attacker, live. */
      readonly modified?: true;
      /** "Whenever an equipped / enchanted creature you control attacks" (D1897): the attacker, live. */
      readonly attachedKind?: 'equipment' | 'aura' | 'either';
      /**
       * "Whenever a white / legendary / artifact / historic creature you control attacks" (D1899): a
       * word about the attacker, asked of its characteristics as it attacks.
       */
      readonly attackerIs?: 'white' | 'blue' | 'black' | 'red' | 'green' | 'legendary' | 'artifact' | 'historic' | 'enchantment'
        /** Kestia's "an enchanted creature or enchantment creature" (D2225): an Aura on it, or the type. */
        | 'enchanted-or-enchantment';
      /**
       * "Whenever ~ and at least one other Warrior attack" (D2225, Paired Tactician), "Whenever you
       * attack with ~ and another legendary creature" (Merry, Esquire of Rohan): another creature
       * attacking in the same combat, of this subtype or legendary, asked of the board as it fires.
       */
      readonly withOther?: { readonly subtype?: string; readonly legendary?: true };
      readonly nontoken?: boolean;
      readonly subjectIsToken?: boolean;
      /**
       * Whose attack it watches, exactly as `etb` and `dies`: `self` — the default, and what every
       * script written before this meant — is this permanent attacking, `another` is any other
       * creature, `any` is both.
       *
       * `attached` is the fourth, and it is the one an Aura or an Equipment needs: "Whenever
       * **equipped** creature attacks" watches neither this permanent (an Equipment does not
       * attack) nor any other creature (it is one particular creature) but *the permanent this one
       * is attached to*. 47 corpus cards print it of an Equipment and 18 of an Aura, and before
       * this value there was no way to say it, so every one of them was read as an unread line.
       *
       * Resolved at the call site in `fireTrigger` rather than inside `triggerMatches`, for the
       * reason that function's `self` clause gives: it is a fact about where the watcher is, not
       * about what the event was.
       *
       * It reads the **holder** rather than the defining card, which is what CR 113.6 says about a
       * granted ability — but that choice is **reasoning and not a tested property**, and a break
       * run is what established the difference: swapping `holder` for the defining card failed no
       * test at all. Nothing in the pool grants an attachment trigger, so for every card that
       * exists today the two are the same object. Said plainly here rather than left as a claim
       * the tests appear to support.
       */
      readonly who?: 'self' | 'another' | 'any' | 'attached';
      readonly of?: 'you' | 'opponent' | 'any';
      /** "Whenever your commander attacks" (D1984): a commander the watcher's controller owns; `controlled` as on `etb` (D2071). */
      readonly commander?: true | 'controlled';
      /** Set by the engine: the seat that controls the attacking creature. */
      readonly subjectSeat?: SeatIndex;
      /**
       * Set by the engine: what this attack was declared against.
       *
       * The one thing the other board-watching events do not need, and the reason it is on the
       * event rather than looked up on resolution: "deals 1 damage to the player or planeswalker
       * it's attacking" is about *that* attack, and by the time the trigger resolves the creature
       * may be dead, the attack may have been removed from combat, and the board will not say
       * what it was aimed at.
       */
      readonly attacked?: AttackedTarget;
      /**
       * Whether this creature was the only one declared as an attacker (CR 702.90b).
       *
       * One field read from both sides, because there is only one question: the engine writes it
       * on the event, and a trigger that asks for `alone: true` fires only when it was. Exalted
       * is the whole reason it exists, and exalted is unusual in caring — "attacks alone" is a
       * fact about the *declaration* and not about the creature, so nothing on the board can be
       * read later to find it out.
       */
      readonly alone?: boolean;
      /**
       * "Whenever this creature **and at least two other creatures** attack" — battalion's clause,
       * asked as a minimum size for the whole declaration (CR 702.102a).
       *
       * `alone` is the same question with the answer one, and the two are kept apart rather than
       * folded together because `alone: true` is five entries old and means something a number
       * cannot: *exactly* one. This is **at least** N, which is what every printed card that counts
       * attackers says.
       *
       * It has to travel on the event for exactly the reason `alone` does: a creature removed from
       * combat before the trigger resolves leaves a board that cannot be counted (CR 506.4), so the
       * size of the declaration is only knowable where the declaration happened.
       */
      readonly withAtLeast?: number;
      /** Set by the engine: how many creatures were declared as attackers in this declaration. */
      readonly declared?: number;
      /**
       * Dethrone's clause (D911, CR 702.105a): "whenever this creature attacks **the player with the
       * most life or tied for most life**". Asked as `true` by the trigger and written by the engine
       * at the declaration, because it is a trigger condition and not an intervening if: life that
       * changes before the trigger resolves does not take the counter away.
       */
      readonly mostLife?: boolean;
      /** "Whenever ~ attacks **a player**" (D1090): asked of `attacked`, which names no planeswalker. */
      readonly atPlayer?: true;
      /**
       * Training's clause (D912, CR 702.149a): "whenever this creature attacks **with another
       * creature with greater power**". Asked as `true` by the trigger, written by the engine at
       * the declaration from the attackers' live power.
       */
      readonly stronger?: boolean;
      /**
       * Set by the engine (D912): how many opponents were attacked in this declaration, players
       * only, for melee (CR 702.121a). It reaches the resolution as `eventAmount`.
       */
      readonly opponentsAttacked?: number;
      /**
       * "Whenever a **Dragon** you control attacks" (D635): the attacker's live subtypes, any of
       * these, compared as the board events' `ofSubtypes` is (D479).
       */
      readonly ofSubtypes?: readonly string[];
      /** "Whenever a non-Human creature you control attacks" (D1518): none of these subtypes. */
      readonly notSubtypes?: readonly string[];
      /** Set by the engine: the attacker's live subtypes, for `ofSubtypes` (D635). */
      readonly subjectSubtypes?: readonly string[];
      /**
       * "Whenever a creature attacks **you**" and "… attacks you **or a planeswalker you control**"
       * (D996), asked of the watcher's own seat against the event's `attacked`. `you` is the player
       * only; `you-or-planeswalker` is either. Absent asks nothing, which is every older row.
       * D1940: `your-opponent` is "attacks one of your opponents" (Gahiji, Mazzy, Calculating Lich),
       * a player who is an opponent of the watcher's controller; `your-opponent-or-planeswalker` adds
       * "or a planeswalker an opponent controls".
       */
      readonly at?: 'you' | 'you-or-planeswalker' | 'your-opponent' | 'your-opponent-or-planeswalker';
      /** "A creature **with flying** attacks you" (D996), off the attacker's live keywords. */
      readonly withKeyword?: Keyword;
      /** "A creature **without flying** attacks you" (D2199, Circle of Flame), the same keywords. */
      readonly withoutKeyword?: Keyword;
      /** "A creature **with power 4 or greater** attacks you" (D996), off its live power. */
      readonly powerAtLeast?: number;
      /**
       * The rest of \`boardFilter\`'s characteristic filters (D1008): "a creature you control **with a
       * +1/+1 counter on it** attacks", "… with power 2 or less attacks". Asked as the board events ask
       * them, off what the event carries.
       */
      readonly powerAtMost?: number;
      readonly toughnessAtLeast?: number;
      readonly toughnessAtMost?: number;
      /** "With power equal to its toughness" (D2008, Symmetry Matrix): the two numbers the event carries. */
      readonly powerEqualsToughness?: true;
      /** A counter by name, or \`any\` for "with a counter on it". */
      readonly withCounter?: string;
      /** Set by the engine (D996, D1008): the attacker's live keywords, power, toughness and counters. */
      readonly subjectKeywords?: readonly string[];
      readonly subjectPower?: number;
      readonly subjectToughness?: number;
      readonly subjectCounters?: Readonly<Record<string, number>>;
      /** Set by the engine when it raises the event: *which* creature attacked. See `subject`. */
      readonly subject?: string;
    }
  /**
   * "Whenever this creature blocks" — the blocker's half of the declaration (CR 509.1a).
   *
   * Raised once per block, so a creature that is allowed to block two attackers sees the event
   * twice, which is what the printed cards mean. The *blocking* creature is the subject, so `who`
   * and `of` mean exactly what they mean on `attacks`: a card watching its own block says nothing
   * and gets `self`.
   *
   * Which attacker it blocked travels on the event as `blocked`, for the same reason `attacks`
   * carries what it was aimed at: "**that creature** doesn't untap during its controller's next
   * untap step" is about the creature this block was against, and by the time the ability resolves
   * the board holds nothing that says which one that was — a second blocker may have been declared
   * on it, the attack may be gone from combat, and the blocker is just a tapped creature. Read in
   * the effect as `EffectContext.blocked`.
   */
  | {
      readonly kind: 'blocks';
      // `attached` (D1125): "whenever equipped creature blocks or becomes blocked".
      readonly who?: 'self' | 'another' | 'any' | 'attached';
      readonly of?: 'you' | 'opponent' | 'any';
      /** Set by the engine: the seat that controls the blocking creature. */
      readonly subjectSeat?: SeatIndex;
      /** Set by the engine: which creature blocked. See `subject`. */
      readonly subject?: string;
      /** Set by the engine: the attacker it blocked. See `EffectContext.blocked`. */
      readonly blocked?: string;
      /** "Whenever ~ blocks a creature **with flying**" (D998): a keyword the blocked attacker has. */
      readonly blockedKeyword?: Keyword;
      /** Set by the engine (D998): the blocked attacker's live keywords. */
      readonly blockedKeywords?: readonly string[];
    }
  /**
   * "Whenever this creature becomes blocked by a creature" (CR 509.1h).
   *
   * The attacker is the subject and each blocker travels as `blocked`, which is the same pair of
   * roles the `blocks` event has and the opposite way round — so a card with both ("whenever ~
   * blocks **or becomes blocked by** a creature") reads `c.blocked` in either case and means the
   * other creature both times.
   *
   * Raised **once per blocker**, which is what "by a creature" means: a basilisk blocked by three
   * creatures destroys all three. Note the plain "becomes blocked", with no "by a creature", is a
   * different trigger that fires once however many blockers there are — nothing in the pool is
   * printed that way, and a card that was would want a separate event rather than this one with a
   * flag.
   */
  | {
      readonly kind: 'becomes-blocked';
      // `attached` (D1125): "whenever equipped creature blocks or becomes blocked".
      readonly who?: 'self' | 'another' | 'any' | 'attached';
      readonly of?: 'you' | 'opponent' | 'any';
      /** "Whenever a Rat you control becomes blocked" (D2010): the creature's subtypes, live. */
      readonly ofSubtypes?: readonly string[];
      /** Set by the engine: the seat that controls the attacking creature. */
      readonly subjectSeat?: SeatIndex;
      /** Set by the engine: which creature became blocked. See `subject`. */
      readonly subject?: string;
      /** Set by the engine: one of the creatures blocking it. See `EffectContext.blocked`. */
      readonly blocked?: string;
      /** Set by the engine (D1539): what its attack is aimed at, for "defending player". */
      readonly attacked?: AttackedTarget;
    }
  /**
   * "Whenever this creature becomes blocked" — becoming a blocked creature, **once** (CR 509.1h).
   *
   * The batched half of `becomes-blocked`, and the same relation `combat-damage-dealt` has to
   * `combat-damage` (D443): that event is about the *other* creature and is raised once per
   * blocker, this one is about the creature becoming blocked and is raised once however many
   * creatures blocked it. **57 legal corpus lines** print it, and the event above says in so many
   * words that such a card wants its own event rather than that one with a flag — reading them off
   * `becomes-blocked` would pay an Alley Grifters' discard three times against three blockers,
   * which is a wrong reading of a real card (D362, D482).
   *
   * **Nothing travels on it about the blockers, deliberately.** There may be several, and the cards
   * that want them say "each creature blocking it", which is a question about the board when the
   * ability resolves rather than a fact about the declaration. A `blocked` field here would invite
   * exactly the per-blocker reading this event exists to avoid.
   */
  | {
      readonly kind: 'blocked-creature';
      readonly who?: 'self' | 'another' | 'any';
      readonly of?: 'you' | 'opponent' | 'any';
      /** Set by the engine: the seat that controls the creature that became blocked. */
      readonly subjectSeat?: SeatIndex;
      /** Set by the engine: the creature that became blocked. See `subject`. */
      readonly subject?: string;
      /** Set by the engine (D1539): what its attack is aimed at, for "defending player". */
      readonly attacked?: AttackedTarget;
    }
  /**
   * "Whenever this creature blocks" — becoming a blocking creature, **once** (CR 509.1a).
   *
   * `blocked-creature`'s mirror and `blocks`' batched half: raised once for a creature that blocked
   * at all, where `blocks` is raised once per attacker it blocked. The two readings agree for every
   * creature that blocks one attacker, which is nearly all of them — and the exception is a real
   * card rather than a hypothetical, because a creature that "can block an additional creature"
   * would otherwise pay this effect twice. **24 legal corpus lines** print it.
   *
   * Carries no attacker, for the reason `blocked-creature` carries no blocker.
   */
  | {
      readonly kind: 'blocking-creature';
      readonly who?: 'self' | 'another' | 'any';
      readonly of?: 'you' | 'opponent' | 'any';
      /** Set by the engine: the seat that controls the blocking creature. */
      readonly subjectSeat?: SeatIndex;
      /** Set by the engine: the creature that blocked. See `subject`. */
      readonly subject?: string;
    }
  /**
   * "Whenever this creature attacks and isn't blocked" (CR 509.1h).
   *
   * Not a filter on `attacks`, and the difference is the whole of the event: an attack trigger
   * fires as attackers are declared, when nobody has blocked yet and the answer is not knowable.
   * This one is raised at the end of the declare-blockers step, once every defender has said what
   * it is doing, which is the only moment at which "isn't blocked" is a fact.
   *
   * Carries `attacked` for the same reason `attacks` does — the ability may want the player it is
   * through to — and nothing else: the subject is the attacker, and there is no blocker to name.
   */
  | {
      readonly kind: 'attacks-unblocked';
      readonly who?: 'self' | 'another' | 'any';
      readonly of?: 'you' | 'opponent' | 'any';
      /** "Whenever a Rogue you control attacks and isn't blocked" (D2010): its subtypes, live. */
      readonly ofSubtypes?: readonly string[];
      /** Set by the engine: the seat that controls the attacking creature. */
      readonly subjectSeat?: SeatIndex;
      /** Set by the engine: what the attack was declared against. */
      readonly attacked?: AttackedTarget;
      /** Set by the engine: which creature attacked. See `subject`. */
      readonly subject?: string;
    }
  /**
   * This permanent has left the battlefield, however it left (CR 603.6c) — destroyed, exiled,
   * bounced or sacrificed. Its own by default; since D1121 the board's too, with a `who` — see
   * `BoardSubjectFilter`.
   */
  | ({ readonly kind: 'leaves' } & BoardSubjectFilter)
  /**
   * `who: 'attached'` (D994): "Whenever enchanted creature / enchanted land becomes tapped". The
   * engine sets `attachments` to what was attached as it tapped.
   *
   * `who: 'any' | 'another'` (D1121): the board's version, "whenever a creature an opponent controls
   * becomes tapped", with `BoardSubjectFilter`'s words. `leaves` takes the same (D1121): "whenever
   * another creature you control leaves the battlefield".
   */
  | ({ readonly kind: 'becomes-tapped'; readonly attachments?: readonly string[]; readonly subject?: string } & BoardSubjectFilter)
  /**
   * "Whenever ~ becomes untapped" (D1124): inspired, Key to the City, Hollowsage — and the board's,
   * "whenever a permanent you control becomes untapped" (Wake Thrasher). Found the way a tap is,
   * by comparing the permanent before and after, so the untap step, an untap effect and a Seedborn
   * Muse all raise it without knowing it exists. In the untap step it waits for the upkeep, where
   * the first player gets priority (CR 502.4).
   */
  | ({ readonly kind: 'becomes-untapped'; readonly subject?: string } & BoardSubjectFilter)
  /**
   * "Whenever ~ **is dealt damage**" — enrage, and every card printed before the word (D566).
   *
   * About the permanent the damage landed on, whoever dealt it and however much: one point from a
   * pinger and seven from a blocker are both "is dealt damage". It fires for a creature the damage
   * **killed**, which is the half that cannot be read off the board — a Ripjaw Raptor that takes
   * lethal damage still draws its card, from the graveyard, because the ability triggered when the
   * damage was dealt and state-based actions only noticed the body afterwards (CR 603.2, 704.3).
   * The engine raises it from `AutomationState.damageDealt`, once per landing of damage, and once
   * per **combat damage step** however many creatures dealt it — combat damage is simultaneous
   * (CR 510.2), so three blockers are one event where three pings are three.
   *
   * Since D1186 the board's too, the way `becomes-tapped` became the board's in D1121: "a creature
   * you control is dealt damage", "a creature an opponent controls …", "a Dragon you control …",
   * with `who: 'any'` and the `BoardSubjectFilter` filters. `attached` (D994) is an Aura's or an
   * Equipment's host: "Whenever enchanted / equipped creature is dealt damage".
   */
  | ({
      readonly kind: 'damaged';
      /** Set by the engine: which permanent was dealt the damage. */
      readonly subject?: string;
      /** "Whenever ~ is dealt **combat** damage" (D992): only the combat damage step's event. */
      readonly combatOnly?: true;
      /** Set by the engine (D994): what was attached to it as the damage was dealt. */
      readonly attachments?: readonly string[];
      /** Set by the engine (D992): whether it was combat damage. */
      readonly combat?: boolean;
      /** Set by the engine: how much it was dealt (D904); combat damage is summed, as one event. */
      readonly amount?: number;
    } & BoardSubjectFilter)
  /**
   * "Whenever ~ **deals damage to an opponent**" — any damage, not only combat damage (D566).
   *
   * `combat-damage` is the narrower sentence and stays its own event: that one is raised from the
   * combat step's own list and carries nothing about a burn spell or a pinger. This one is every
   * landing of damage **on a player** from a **permanent** — a Curiosity on a Prodigal Pyromancer
   * draws for the ping, which is the card the difference was printed for. A spell's damage raises
   * nothing here: the sentence is an ability of a permanent, about that permanent or the one it is
   * attached to, and an instant is neither.
   *
   * `to: 'opponent'` is asked from the **watcher's** side — an opponent of whoever controls the
   * permanent the trigger is printed on, which for an Aura on somebody else's creature is not the
   * creature's controller. `player` is the wider form, kept so the field means something when it
   * is absent. The seat that was hit travels as `defender`, down the same `attacked` channel the
   * combat events use, for an effect that says "that player".
   */
  | {
      readonly kind: 'deals-damage';
      /** Set by the engine: how much damage was dealt (D903). */
      readonly amount?: number;
      /** "Deals 6 or more damage to an opponent" (D2239, Deus of Calamity): at least this much at once. */
      readonly atLeast?: number;
      readonly who?: 'self' | 'attached' | 'another' | 'any';
      readonly of?: 'you' | 'opponent' | 'any';
      /**
       * `any` (D904) is "Whenever ~ deals damage", to anything: answered only by the engine's
       * `anything` events, one per non-combat hit and one per source for its combat damage in a
       * step, so a trampler that hits a blocker and the player triggers it once, with the total.
       */
      readonly to?: 'opponent' | 'player' | 'any' | 'creature';
      /** Set by the engine on the `to: 'any'` events (D904). */
      readonly anything?: true;
      /**
       * `to: 'creature'` (D980): "Whenever ~ deals (combat) damage to a creature". Set by the engine
       * on its own events, one per creature dealt damage by a permanent — combat damage summed per
       * pair, as it is dealt at once — with that creature as `blocked`, the channel the block
       * events use for "that creature".
       */
      readonly creature?: true;
      readonly blocked?: string;
      /**
       * "deals **combat** damage to an opponent" — the narrow form of the same sentence, for the
       * handful of cards that print "opponent" where `combat-damage` prints "player".
       */
      readonly combatOnly?: boolean;
      /**
       * "Whenever a Human deals damage to you" (D1456, Mikaeus, the Unhallowed): the player hit is
       * the watcher, and the source is a creature with one of these subtypes (or any creature, for
       * an empty list). Read off the source as it deals the damage.
       */
      readonly toYou?: true;
      readonly fromCreatureOf?: readonly string[];
      /** Set by the engine (D1456): the source's live types and subtypes as it deals the damage. */
      readonly subjectTypes?: readonly string[];
      readonly subjectSubtypes?: readonly string[];
      /** Set by the engine: who was dealt the damage, and whether it was combat damage. */
      readonly defender?: SeatIndex;
      readonly combat?: boolean;
      /** Set by the engine: which permanent dealt it, and who controlled it. */
      readonly subject?: string;
      readonly subjectSeat?: SeatIndex;
    }
  /**
   * "When this permanent is turned face up" — morph's own trigger (CR 702.37d).
   *
   * Its own permanent only, like `becomes-tapped`: a card that watched somebody *else's* morph
   * turn over would be reading the board, and nothing is printed that does.
   *
   * It is **not** an entry trigger, and that is the whole reason it exists as its own kind. A
   * morph entered the battlefield face down, turns after the fact, and is not a new object when it
   * does — so an `etb` trigger has already fired and will not fire again, and a card whose text
   * only works once it is face up has nowhere else to hang. The two are a pair of opposites worth
   * saying out loud: an entry trigger on a morph fires while the card has no abilities to fire it,
   * and this one fires when the card gets them.
   */
  // The board's too since D1123: "whenever a permanent is turned face up", "~ or another creature
  // you control is turned face up". See `BoardSubjectFilter`.
  | ({ readonly kind: 'turned-face-up' } & BoardSubjectFilter)
  /**
   * "When you unlock this door" (D1298, CR 709.5): a Room's own door, by face index. The compiler
   * reads the line with no door and the Room's merge (`compileSplit`) sets the door it is printed on.
   */
  | { readonly kind: 'door-unlocked'; readonly door?: number }
  /**
   * "Whenever you fully unlock a Room" (D1299, Eerie): a Room you control has its last locked door
   * unlocked. Seen by every permanent, and matched on whose Room it was.
   */
  | { readonly kind: 'room-fully-unlocked' }
  /**
   * "Whenever you become the target of a spell or ability an opponent controls" (D1934), "… of a
   * spell", and the player half of "Whenever you or a permanent you control becomes the target of …"
   * (Leovold, Emissary of Trest). Raised for each player a spell or ability targets, with the
   * targeting object's controller as the actor, so "that player" is that controller. `targetedSeat`
   * is the player targeted, asked against the watcher's controller.
   */
  | {
      readonly kind: 'player-targeted';
      readonly by?: 'you' | 'opponent' | 'any';
      readonly spellOnly?: boolean;
      /** Set by the engine: the seat targeted, whether a spell did it, and the targeting object. */
      readonly targetedSeat?: SeatIndex;
      readonly bySpell?: boolean;
      readonly object?: string;
    }
  /**
   * "Whenever a player activates an ability that isn't a mana ability" (D1917, Burning-Tree Shaman),
   * "… an ability of an artifact, creature, or land …" (Harsh Mentor), "Whenever you activate a
   * loyalty ability" (Way of the Paradox), "… of a Chandra planeswalker" (Keral Keep Disciples). Raised
   * as an ability that is not a mana ability goes on the stack, with the seat that activated it as
   * the actor, so "that player" is that seat.
   */
  | {
      readonly kind: 'ability-activated';
      readonly by?: 'you' | 'opponent' | 'any';
      /** "Whenever an ability of equipped creature is activated" (D2148): the watcher's host's ability. */
      readonly who?: 'attached';
      /** The source has one of these card types, and was on the battlefield. */
      readonly ofTypes?: readonly string[];
      /** And one of these subtypes ("an Elemental", "a Chandra planeswalker"). */
      readonly ofSubtypes?: readonly string[];
      /** A loyalty ability (CR 606). */
      readonly loyalty?: true;
      /** Set by the engine: the source's types and subtypes as it was activated, where it was, and a loyalty ability. */
      readonly sourceTypes?: readonly string[];
      readonly sourceSubtypes?: readonly string[];
      readonly fromBattlefield?: boolean;
      readonly isLoyalty?: boolean;
      /** Set by the engine (D2148): the ability's stack object, for "copy that ability". */
      readonly object?: string;
    }
  /**
   * "When this Class becomes level 2" (D1712, CR 716.2a): the Class gained that level, its own
   * permanent only. Raised by `settle` from `GameState.classLevelsGained`.
   */
  | { readonly kind: 'class-level'; readonly level?: number }
  /**
   * "When this creature transforms into ~" — a transforming double-faced card's own trigger
   * (CR 701.28, CR 603.2).
   *
   * Its own permanent only, like `turned-face-up` and for the same reason: a card that watched
   * somebody else's werewolf turn over would be reading the board, and nothing is printed that
   * does.
   *
   * **Which face it became is not a field on the event, and that is the design rather than a
   * shortcut.** A transform moves the instance's `defKey` before `settle` raises this, so the
   * script that receives it is already the face the permanent now *is* — put the trigger on the
   * back face and it fires on transforming into that face, put it on the front and it fires on
   * transforming back. The printed wording "transforms into Awoken Horror" is therefore the name
   * of the script it is written on, which is the same trick that lets a modal card's back face
   * carry its own abilities.
   *
   * Like `turned-face-up` it is **not** an entry trigger: the permanent was already on the
   * battlefield, is not a new object, and its `etb` has long since fired.
   */
  | { readonly kind: 'transformed' }
  /**
   * "Whenever ~ phases in" / "phases out" (D1029, CR 702.26). About the permanent itself. A
   * phases-out trigger looks back in time (CR 603.10a), so it fires from the phased-out zone.
   */
  | { readonly kind: 'phases-in' }
  | { readonly kind: 'phases-out' }
  /**
   * "Whenever ~ becomes unattached from a permanent" (D1802): the attachment's own event, raised by
   * `settle` from `GameState.unattached`, with the permanent it came off as `object` (the effect's
   * `answering`).
   */
  | { readonly kind: 'unattached'; readonly object?: string }
  /**
   * "Whenever day becomes night or night becomes day" (CR 726, D593).
   *
   * The change itself, not the time of day: raised when one becomes the other as a turn begins,
   * and **not** when a game that was neither first becomes day — "day becomes night" needs a day
   * to have been. Watched from the battlefield, like a step.
   */
  | { readonly kind: 'day-night' }
  /**
   * "Whenever ~ deals combat damage to a player."
   *
   * To a *player*, always: that is the half of the templating the cards in this pool use and the
   * half the engine records. Damage to a creature or a planeswalker raises nothing, which is said
   * out loud here because the shorter name would promise more than it does.
   *
   * Watched by the whole battlefield, like a death and unlike `becomes-tapped`. It was its own
   * permanent only until D433 found that an Equipment could never see its own printed line, and
   * `who: 'any'` is the other half of the same widening: "whenever **a creature you control** deals
   * combat damage to a player" is 33 legal lines and 9 compilable cards (D439).
   *
   * The seat that was hit reaches the ability through `EffectContext.attacked`, the same channel an
   * attack trigger uses: `c.attacked.defender` is "the player this event was about". In a duel that
   * is the only opponent; in a pod it is the one who was actually attacked, which is the whole
   * reason it travels rather than being worked out.
   */
  | {
      readonly kind: 'combat-damage';
      readonly defender?: SeatIndex;
      /** "Whenever your commander deals combat damage to a player" (D2071): as `attacks`' `commander`. */
      readonly commander?: true | 'controlled';
      /**
       * Set by the engine on a hit that landed on a planeswalker (D961); `defender` is then its
       * controller. Only a trigger with `orPlaneswalker` hears such an event.
       */
      readonly planeswalker?: true;
      /** "… to a player **or planeswalker**" (D961): this trigger hears planeswalker hits too. */
      readonly orPlaneswalker?: true;
      /** "Whenever a creature deals combat damage **to you**" (D1001): the hit landed on the watcher's own seat, as a player. */
      readonly toYou?: true;
      /** "… to **one of your opponents**" (D2113, Edric): the hit landed on another seat, as a player. */
      readonly toOpponent?: true;
      /** Set by the engine: how much damage landed (D903). */
      readonly amount?: number;
      /**
       * Which seat controlled the creature that dealt it. Set by the engine when the event is
       * raised, never by a script — it is what `of` is answered from.
       */
      readonly subjectSeat?: SeatIndex;
      /**
       * `self` — the default, and what every script written before this meant — is this creature
       * dealing the damage. `attached` is the Equipment's reading of the same line: "Whenever
       * equipped creature deals combat damage to a player" is about the creature it is attached
       * to, which is 45 corpus cards. `any` is somebody's creature — narrowed by `of` to yours,
       * which is the only form printed.
       *
       * `another` exists because this event is resolved in the same branch of `triggerMatches` as
       * `etb`, `dies` and the three combat events, where `who` has to mean one thing on all of
       * them (D439). No card in the corpus asks for it.
       */
      readonly who?: 'self' | 'attached' | 'another' | 'any';
      /**
       * Whose creature dealt it — "a creature **you control**", which is how every printed line in
       * this family narrows `who: 'any'`. Defaults to `any` in the matcher, so nothing written
       * before this changes meaning.
       */
      readonly of?: 'you' | 'opponent' | 'any';
      /**
       * The board events' subject filters on the creature that dealt it (D602): "whenever a
       * **Ninja** you control", "an **artifact** creature you control", "a creature you control
       * **with deathtouch**". Asked of what the event carries, read off the creature as it hit.
       */
      readonly ofSubtypes?: readonly string[];
      readonly what?: 'artifact' | 'land';
      /**
       * More of the subject (D773): "a creature **token**", "a **legendary** creature", "an
       * **enchanted** creature" (an Aura on it), "a **modified** creature" (CR 700.9: a counter on
       * it, equipped, or enchanted by an Aura its controller controls).
       */
      readonly token?: true;
      readonly legendary?: true;
      readonly enchanted?: true;
      readonly modified?: true;
      readonly withKeyword?: Keyword;
      readonly withCounter?: string;
      readonly powerAtLeast?: number;
      readonly powerAtMost?: number;
      readonly toughnessAtLeast?: number;
      readonly toughnessAtMost?: number;
      /** "With power equal to its toughness" (D2008, Symmetry Matrix): the two numbers the event carries. */
      readonly powerEqualsToughness?: true;
      /** Set by the engine when it raises the event: the creature's live facts, for the filters. */
      readonly subjectIsToken?: boolean;
      readonly subjectLegendary?: boolean;
      readonly subjectEnchanted?: boolean;
      readonly subjectModified?: boolean;
      readonly subjectSubtypes?: readonly string[];
      readonly subjectTypes?: readonly string[];
      readonly subjectKeywords?: readonly string[];
      readonly subjectPower?: number;
      readonly subjectToughness?: number;
      readonly subjectCounters?: Readonly<Record<string, number>>;
    }
  /**
   * "Whenever **one or more** creatures you control deal combat damage to a player."
   *
   * The batched half of `combat-damage`, and the same relation `attack-declared` has to `attacks`:
   * that event is about a creature and is raised once per creature that connected, this one is
   * about the hit and is raised **once** however many creatures were in it. 26 legal corpus lines
   * print it and 8 are cards this compiler can finish — D439 refused the prologue on exactly this
   * ground, because read off `combat-damage` a Grim Hireling would make two Treasures *per
   * attacker* instead of two per hit (D443).
   *
   * **Once per damaged player**, not once per combat, and the templating is the evidence: Anowon,
   * the Ruin Thief prints "whenever one or more Rogues you control deal combat damage to a player,
   * **that player** mills a card for each 1 damage dealt to them", and "that player" can only mean
   * one. So a swing that connects with two opponents at once is two triggers, each about one of
   * them, which is also the only reading that makes `defender` a single seat. In a duel the two
   * readings agree, which is why this is said out loud rather than left to a test.
   */
  | {
      readonly kind: 'combat-damage-dealt';
      /**
       * "When(ever) **you're dealt combat damage**" (D2243, Swarmborn Giant, Contested Game Ball): the
       * hit is on the watcher's controller. Once per hit, as the batched event already is.
       */
      readonly toYou?: true;
      /**
       * Whose creatures dealt it. `you` is the default and the only form printed — "creatures
       * **you control**" — with the other two values present so `by` means the same three things
       * here as everywhere else in this file.
       */
      readonly by?: 'you' | 'opponent' | 'any';
      /**
       * Set by the engine: the player who was hit, carried for "that player". It reaches the
       * ability through `EffectContext.attacked`, the same channel `attacks` and `combat-damage`
       * use, so there is one way an ability learns which player its event was about.
       */
      readonly defender?: SeatIndex;
      /**
       * What the creatures in the hit must be (D1201), for "one or more **artifact creatures** /
       * **Dragons** / **nontoken creatures** you control": at least one creature in the hit has
       * every type in `ofTypes`, one of `ofSubtypes`, and is not a token when `nontoken` is set.
       */
      readonly ofTypes?: readonly string[];
      readonly ofSubtypes?: readonly string[];
      readonly nontoken?: true;
      /**
       * More of what one creature in the hit must be (D1914): not of any of `notSubtypes`
       * ("non-Human creatures"), a token ("creature tokens"), colorless, face down, with a keyword
       * ("with flying", "with trample"), or with counters ("with counters on them", "with +1/+1
       * counters on them").
       */
      readonly notSubtypes?: readonly string[];
      readonly token?: true;
      readonly colorless?: true;
      readonly faceDown?: true;
      readonly withKeyword?: 'flying' | 'trample';
      readonly withCounters?: 'any' | '+1/+1';
      /**
       * "Deal combat damage to **one or more players**" (D2297, Contaminant Grafter, The Destined
       * Thief): once per combat damage step, however many players were hit, where "to a player" is
       * once per player hit. Matched only on the event the engine marks `firstHit`.
       */
      readonly anyPlayers?: true;
      /** Set by the engine (D2297): this is the first hit by these creatures' controller in this damage step. */
      readonly firstHit?: true;
      /** Set by the engine (D1201): each creature in the hit, as it dealt the damage. */
      readonly hitters?: readonly {
        readonly types: readonly string[]; readonly subtypes: readonly string[]; readonly token: boolean;
        /** And (D1914) its colours, face, keywords among flying and trample, and counters. */
        readonly colorless?: boolean; readonly faceDown?: boolean;
        readonly keywords?: readonly string[]; readonly counters?: Readonly<Record<string, number>>;
      }[];
    }
  | {
      readonly kind: 'spell-cast';
      readonly by?: 'you' | 'opponent' | 'any';
      /**
       * Increment's condition (D1019): "if the amount of mana you spent is greater than this
       * creature's power or toughness". Asked in \`fireTrigger\` against the watcher's live size.
       */
      readonly manaSpentOverSelf?: true;
      /** Set by the engine (D1019): how much mana the cast spent, for Increment. */
      readonly manaSpent?: number;
      /**
       * "Your **second** spell each turn" — the ordinal this cast has to be for the trigger to
       * fire, counted per caster rather than for the table. 47 legal lines print the second and 3
       * the first (D440).
       *
       * The same pair as the draw family's `onNth`: this field is what the script asks for and
       * `nth` below is what the engine puts on the event. Two names for the two directions, so a
       * script cannot accidentally read the engine's answer as its own question.
       */
      readonly onNth?: number;
      /**
       * `onNth` counted among the caster's spells of this event's kind only (D678): "their first
       * **noncreature** spell each turn". Compared with the event's `kindNth`.
       */
      readonly nthOfKind?: true;
      /**
       * "Other than the first … that player casts each turn" (D2238, Ichneumon Druid): `onNth` read
       * as this ordinal or later, counted the same way.
       */
      readonly orLater?: true;
      /** This spell's ordinal among its caster's spells of the same kind this turn (D678). Engine-set. */
      readonly kindNth?: number;
      /**
       * Its ordinal among its caster's instant and sorcery spells this turn (D1114), set only on an
       * instant or a sorcery. `nthOfKind` with `spell: 'instant-or-sorcery'` counts on it: "Whenever
       * you cast your first instant or sorcery spell each turn".
       */
      readonly instantOrSorceryNth?: number;
      /**
       * Its ordinal among its caster's spells of each card type it has, this turn (D1913), keyed by
       * the lowercased type: "Whenever you cast your first **enchantment** spell each turn". Set by
       * the engine; `nthOfKind` with `ofType` counts on it.
       */
      readonly typeNths?: Readonly<Record<string, number>>;
      /** Its ordinal among its caster's spells with {X} in their mana cost this turn (D1913). Engine-set. */
      readonly withXNth?: number;
      /**
       * Which of its caster's spells this was, this turn — 1 for the first. Set by the engine when
       * the event is raised, never by a script.
       */
      readonly nth?: number;
      /**
       * "When you cast **this** spell" — the card's own cast, watched from the stack (CR 603.2d).
       *
       * The one trigger in this engine that does not fire from the battlefield. Every other
       * watcher is a permanent in play; this one is the spell itself, sitting on the stack with its
       * own ability going on top of it, which is what cascade, storm, replicate and conspire all
       * abbreviate. `raise` includes the card being cast in the watcher list **only** for triggers
       * that set this, so an ordinary cast watcher — a Guttersnipe, a prowess creature — cannot
       * accidentally fire off its own casting on the way to the battlefield.
       *
       * It implies the caster is you, so `by` is not asked: a spell is cast by its own controller.
       */
      readonly self?: true;
      /**
       * Which spells count. `noncreature` is prowess; `instant-or-sorcery` is the narrower one
       * Talrand and friends want, and it is a separate option rather than being folded into
       * `noncreature` because an artifact is a noncreature spell and is not an instant.
       */
      readonly spell?: 'creature' | 'noncreature' | 'instant-or-sorcery' | 'any';
      /**
       * "Whenever you cast an **artifact** spell" — one lowercased card type the spell must have.
       *
       * The question `types` below is the answer to, which is the same split `spell`/`types` and
       * `from`/`cameFrom` already keep: one field is what a card asks and the other is what the
       * engine supplies, and a field that is both ends up being neither.
       *
       * Separate from `spell` rather than another value in it, because `spell` is answered from the
       * engine's own creature/noncreature split and this is answered from the type line. An
       * artifact creature spell is a creature spell *and* an artifact spell, so the two filters
       * have to be askable together rather than instead of each other.
       *
       * Measured before it was added (D435): 17 legal corpus lines print "an enchantment spell" and
       * 21 "an artifact spell", with 9 and 7 cards respectively whose body this compiler already
       * reads. "A **historic** spell" (19 lines, 4 cards) is deliberately **not** expressible here —
       * artifact-or-legendary-or-Saga is not a card type, and a reading that pretended otherwise
       * would fire on the wrong spells. "A **multicolored** spell" was refused beside it on the
       * stated ground that it is "a fact about the mana cost"; that was wrong — CR 105.1 makes it a
       * fact about the card's colours — and it has its own field below since D474.
       */
      readonly ofType?: string;
      /** Set by the engine when it raises the event: the spell's card types, lowercased. */
      readonly types?: readonly string[];
      /**
       * "Whenever you cast a **white** spell", and "a **blue or black** spell" — the colours the
       * spell has to be one of (CR 105.2).
       *
       * Measured before it was added (D474): the cast prologue is the biggest family in the
       * `prologue-gap.mjs` ranking, and **46 legal cards** one unread line from a finished script
       * print a colour in it — 16 for "you", 20 for "a player", 10 for "an opponent". It is a
       * question about the spell on the stack rather than about a card type, so it cannot ride in
       * `ofType`: a white artifact spell is both, and an artifact spell is not a colour.
       *
       * A **list, answered any-of**, because the corpus prints both widths and the two-colour
       * spelling means exactly that: a Mold Adder's "a blue or black spell" fires on a spell that
       * is either, and a Snake Pit's does too. A spell that is both still fires it once, which is
       * what one event per cast already gives.
       */
      readonly ofColours?: readonly Color[];
      /** "A spell that's both red and white" (D988): every one of these colours, not any. */
      readonly allColours?: readonly Color[];
      /** "A **nonblack** spell" (D2090, Soot Imp): none of these colours. */
      readonly notColours?: readonly Color[];
      /**
       * "Whenever a player casts a **multicolored** spell" — two or more colours (CR 105.1).
       *
       * **This was refused twice before it was read** (D435, D440), on the ground that multicolored
       * "is a fact about the mana cost" rather than a card type. The first half of that was simply
       * wrong: CR 105.1 makes it a fact about the card's *colours*, which the engine has always
       * computed and, since D474, puts on this event. So the refusal came off with the field it was
       * waiting for, and the 8 legal cards behind it read.
       *
       * Asked of the event's colours rather than of a count on the card, so a spell made
       * multicoloured by an effect counts and a face-down one — colourless, CR 708.2 — does not.
       */
      readonly multicoloured?: true;
      /**
       * "A **historic** spell" (D606): artifact, legendary or Saga (CR 700.6), answered from the
       * event's types, supertypes and subtypes. "A **colorless** spell": no colours (CR 105.2c).
       * "An instant, sorcery, or **Wizard** spell": any of these card types or subtypes.
       */
      readonly historic?: true;
      readonly colorless?: true;
      readonly ofTypesOrSubtypes?: readonly string[];
      /** Set by the engine when it raises the event: the spell's supertypes, as printed. */
      readonly supertypes?: readonly string[];
      /** Set by the engine when it raises the event: the spell's colours (CR 202.2). */
      readonly colors?: readonly Color[];
      /**
       * "Whenever you cast a **Spirit or Arcane** spell" — the subtypes the spell has to be one of.
       *
       * Kamigawa's whole block prints this one line, and it is the largest single cast spelling in
       * the corpus after the colours: **16 legal cards** one unread line from a finished script say
       * "Spirit or Arcane", and another eight name a single tribe (Goblin, Giant, Wizard, Elf,
       * Pirate, Knight, Aura, Eldrazi).
       *
       * Separate from `ofType` rather than folded into it, because the two sides of a type line are
       * different questions: *Arcane* is a subtype of an instant and *artifact* is a type, and a
       * field that accepted either would make "an Aura spell" and "an artifact spell" look like the
       * same kind of filter when one is read off the back of the dash and one off the front.
       * Compared case-insensitively, since the printed line capitalises a subtype and the engine
       * lowercases nothing on the way past.
       */
      readonly ofSubtypes?: readonly string[];
      /**
       * D616: "…spell **during an opponent's turn**" (the caster's opponent is the active player),
       * "…spell **from your graveyard**" / "**from anywhere other than your hand**", and "a
       * **kicked** spell". Answered from the event's `activeSeat`, `castFrom` and `kicked`, which
       * the engine sets as it raises it.
       */
      readonly duringOpponentsTurn?: true;
      /**
       * "During your turn" (D1921): cast on the watcher's controller's own turn (Witchstalker, Voice
       * of Resurgence, Chakram Retriever). And "other than your first spell each turn" (Arcbound
       * Tracker): the caster's second spell of the turn or later, off the event's `nth`.
       */
      readonly duringYourTurn?: true;
      readonly notFirst?: true;
      // And 'hand' (D1974): "Whenever you cast an instant or sorcery spell from your hand".
      readonly fromZone?: 'graveyard' | 'not-hand' | 'exile' | 'hand';
      /** "Whenever you cast **another** Vampire spell" (D1260, Edgar Markov): not the watcher's own cast. */
      readonly another?: true;
      /**
       * "Whenever you cast a **legendary** spell" and "a spell **with {X} in its mana cost**"
       * (D1120): the supertype, and an X in the printed cost, which the event carries as `hasX`.
       */
      readonly legendary?: true;
      readonly withX?: true;
      /** Set by the engine (D1120): whether the spell's printed mana cost has an {X}. */
      readonly hasX?: boolean;
      /** "A creature spell **that has an Adventure**" (D1892, Edgewall Innkeeper). */
      readonly withAdventure?: true;
      /** Set by the engine (D1892): whether the card cast is an adventurer (`CardFaces.kind`). */
      readonly hasAdventure?: boolean;
      readonly wasKicked?: true;
      /** Set by the engine when it raises the event: whose turn it is. */
      readonly activeSeat?: SeatIndex;
      /** Set by the engine when it raises the event: the zone the spell was cast from. */
      readonly castFrom?: string;
      /** Set by the engine when it raises the event: whether the spell was kicked. */
      readonly kicked?: boolean;
      /** Set by the engine when it raises the event: the spell's subtypes, as printed. */
      readonly subtypes?: readonly string[];
      /**
       * "Whenever you cast a spell **that targets** this creature" — heroic (CR 702.86a).
       *
       * **40 legal cards** one unread line from a finished script print it, which made it the
       * largest single thing the D474 cast parse had to refuse: 22 under the `Heroic` ability word,
       * 7 under `Repartee`, and 11 that print the sentence bare. It is the second-biggest prologue
       * family in the corpus after the cast filters themselves (D476).
       *
       * Answered in `fireTrigger` rather than in `triggerMatches`, beside `self` and the
       * attachment, and for the same reason their own comments give: it is a question about
       * **which permanent is watching**, not about what the event was, and `triggerMatches` is not
       * told the holder. The targets travel on the event as `targetIds` because a trigger resolves
       * after the spell may have left the stack.
       *
       * Card targets only. A spell that targets *you* does not trigger your creature's heroic, and
       * "a spell that targets you or a creature you control" — Reparations, Danitha — is a
       * different sentence this does not read.
       */
      readonly targetsSelf?: true;
      /**
       * "Whenever you cast a spell **of the chosen color**" / "… a creature spell of the chosen
       * type" (D643): the colour or creature type the watching permanent chose as it entered
       * (`CardInstance.chosen`). Answered in `fireTrigger` beside `targetsSelf`, because it asks
       * which permanent is watching; a watcher that chose nothing fires for nothing.
       */
      readonly ofChosen?: 'color' | 'type';
      /**
       * Set by the engine when it raises the event: the **card** targets the spell was cast with,
       * as instance ids. Player and ability targets are deliberately absent — see `targetsSelf`.
       */
      readonly targetIds?: readonly string[];
      /** Set by the engine (D988): the **player** targets the spell was cast with. */
      readonly targetSeats?: readonly SeatIndex[];
      /**
       * "Whenever you cast a spell **that targets a creature**" (D988), "… a creature you control",
       * "… an opponent or a creature an opponent controls". "You" is the watcher's controller, so it
       * is answered in `fireTrigger` beside `targetsSelf`, from the board as the trigger fires.
       */
      readonly targetsWhat?: 'creature' | 'creature-you-control' | 'opponent-or-their-creature'
        // D2247: "a spell that targets you", "… you or a creature you control" (Reparations).
        | 'you' | 'you-or-creature-you-control';
      /**
       * "Whenever you cast a spell with **mana value 4 or greater**" — the floor, inclusive.
       *
       * 16 legal cards print a mana-value bound in a cast prologue (D474). Two fields rather than
       * one signed comparison, because both halves are printed — "or greater" and "or less" — and
       * a card that printed both would be asking for a range rather than for two readings of one
       * bound.
       *
       * The value is the spell's **mana value as it was cast**, which the event carries: by the
       * time the trigger resolves the object may be gone, and an {X} spell's mana value on the
       * stack counts X as chosen (CR 202.3b) — which is what the engine supplies in `manaValue`.
       */
      readonly manaValueAtLeast?: number;
      /** "…with mana value 3 or less" — the ceiling, inclusive. See `manaValueAtLeast`. */
      readonly manaValueAtMost?: number;
      /**
       * "…with mana value equal to the number of charge counters on ~" (D1452, Chalice of the
       * Void): the counter kind, compared as the spell is cast with what is on the watching
       * permanent then. Zero counters matches mana value 0.
       */
      readonly manaValueEqualsCounters?: string;
      /**
       * "…with mana value equal to the chosen number" (D1769, Nyota Uhura): the number the watching
       * permanent chose as it entered (D1766). A permanent that chose none matches nothing.
       * `or-power-toughness` is Talion's "…with mana value, power, or toughness equal to the chosen
       * number" (D1770): any of the three, power and toughness only for a spell that has them.
       */
      readonly manaValueEqualsChosen?: true | 'or-power-toughness';
      /** Set by the engine when it raises the event: the spell's mana value as cast. */
      readonly manaValue?: number;
      /**
       * Set by the engine (D1770): the spell's power and toughness as cast, for a spell that has
       * them (a creature spell, a Vehicle). Absent for one that has none.
       */
      readonly power?: number;
      readonly toughness?: number;
      /**
       * Set by the engine: the spell on the stack, so a trigger can read it or answer it.
       *
       * The `spell` and `types` fields above say what *kind* of spell was cast, which is all
       * prowess and Talrand ever needed. This is *which one*, and it is what a card has to have to
       * say "counter **it**" — a Chalice of the Void reads the spell's mana value and counters that
       * spell, and neither half is expressible from a kind. It reaches the ability as
       * `EffectContext.answering`, the same channel ward uses for the spell that targeted it.
       */
      readonly object?: string;
      /**
       * Whether a **cast** or a **copy** counts — magecraft's "whenever you cast **or copy** an
       * instant or sorcery spell" (CR 702.?? reminder text; the rule underneath is CR 707.12,
       * which is why the card has to say both).
       *
       * **A copy of a spell is not cast.** It is put onto the stack by an effect, nobody announces
       * it, and no cost is paid — which is exactly why every card with magecraft spells the two
       * out and why storm, cascade, Chalice of the Void and prowess must *not* see it. So the
       * default is `cast`, and every watcher written before this one keeps counting what it always
       * counted: `storm` counts spells cast this turn, a Chalice answers a spell somebody cast.
       *
       * `any` is the magecraft reading and the only one in the pool. `copied` alone is not printed
       * on anything here and exists because the other two make it free.
       *
       * It took a Twincast to matter. The two magecraft cards carried a comment saying the copy
       * half was unreachable — "nothing in this pool copies an instant or a sorcery" — which was
       * true when it was written and stopped being true when Twincast arrived (D131), and nothing
       * noticed for eight entries. See D231.
       */
      readonly how?: 'cast' | 'copied' | 'any';
    }
  /**
   * "Whenever this permanent becomes the target of a spell or ability" (CR 115.7, CR 702.21b).
   *
   * Its own permanent only, like `becomes-tapped`: a card that watched *another* permanent being
   * targeted would be watching the stack rather than itself, and nothing is printed that does.
   *
   * `by` is the half that matters, and it defaults to `opponent` rather than to `you` — the
   * opposite of every other event here. Ward is the only reason this exists and ward never
   * triggers off its own controller's spells, so the default is the one that is right for the one
   * caller; a card that wanted both would say `any` out loud.
   */
  | {
      readonly kind: 'targeted';
      readonly by?: 'you' | 'opponent' | 'any';
      /**
       * `attached` (D998) is "when **enchanted creature** becomes the target of a spell or
       * ability": the Aura watching its host. `self`, the default, is the permanent itself.
       */
      readonly who?: 'self' | 'attached' | 'any' | 'another';
      /**
       * The board watchers (D1021): "whenever **a creature you control** becomes the target of a
       * spell" (`who: 'any'`, `of: 'you'`), "a Dragon you control", "a creature you control with a
       * +1/+1 counter on it", "~ or another Spirit you control" (`orSelf`, which passes ~ whatever
       * its types). Asked of the targeted permanent as it is targeted.
       */
      readonly of?: 'you';
      readonly what?: 'creature' | 'permanent' | 'creature-or-planeswalker';
      readonly ofSubtypes?: readonly string[];
      readonly withCounter?: string;
      readonly orSelf?: true;
      /** "Becomes the target of an **instant or sorcery** spell" (D1021). */
      readonly instantOrSorcery?: true;
      /** Set by the engine (D1021): the targeting object was an instant or sorcery spell. */
      readonly byInstantOrSorcery?: boolean;
      /** Set by the engine (D1021): the targeted permanent's controller, live types and counters. */
      readonly subjectSeat?: SeatIndex;
      readonly subjectTypes?: readonly string[];
      readonly subjectSubtypes?: readonly string[];
      readonly subjectCounters?: Readonly<Record<string, number>>;
      /** Set by the engine (D998): what was attached to the targeted permanent. */
      readonly attachments?: readonly string[];
      /** "A spell" without "or ability" (D998): only a spell's targeting counts. */
      readonly spellOnly?: boolean;
      /** Set by the engine (D998): the targeting object was a spell. */
      readonly bySpell?: boolean;
      /** Set by the engine when it raises the event: the stack object that did the targeting. */
      readonly object?: string;
    }
  /**
   * "Whenever you **commit a crime**" (D997, CR 700.13): a player cast a spell, activated an
   * ability, or put a triggered ability on the stack that targets an opponent, anything an opponent
   * controls (a permanent, a spell, an ability), or a card in an opponent's graveyard. Raised once
   * per object however many of its targets were criminal. `by` defaults to `you`.
   */
  | { readonly kind: 'crime'; readonly by?: 'you' | 'opponent' | 'any' }
  /**
   * "Whenever **one or more** [other] [nontoken] creatures [you control] **die**" (D1000): Morbid
   * Opportunist, Midnight Reaper's batched cousins. One event per settle for every creature that died
   * in it, so a board wipe fires it once. The filters are asked of the list in `fireTrigger`, which
   * knows which permanent is watching: `other` leaves the watcher out of the count, and a watcher
   * that died in the same wipe still sees the others go (CR 603.10a).
   */
  | {
      readonly kind: 'creatures-died';
      readonly other?: true;
      readonly of?: 'you' | 'opponent' | 'any';
      readonly nontoken?: true;
      readonly what?: 'artifact';
      /** Set by the engine: the creatures that died, as they last were. */
      readonly died?: readonly DiedCreature[];
    }
  /**
   * "Whenever you **expend N**" (D1002): you spent your Nth total mana on spells this turn. Raised
   * once for each threshold a payment crosses, with `n` the threshold, so a 5-mana spell cast with
   * nothing spent before raises 1 to 5.
   */
  | { readonly kind: 'expend'; readonly n: number }
  /**
   * A creature explored (D1119, CR 701.44): "Whenever a creature you control explores" (Lurking
   * Chupacabra, Merfolk Cave-Diver), "Whenever ~ explores". Raised by `settle` for each explorer
   * the explore effect recorded, whether the revealed card was a land or not, and whether or not
   * the creature is still on the battlefield (CR 701.44c).
   */
  /**
   * A creature exerted (D1830, CR 701.39): "Whenever you exert a creature" (Resolute Survivors,
   * Battlefield Scavenger, Vizier of the True). Raised by `settle` for each exert its controller made.
   */
  | { readonly kind: 'exerts'; readonly subjectSeat?: SeatIndex }
  /** "Whenever you proliferate" and "Whenever you get one or more {E}" (D1961): the seat's act. */
  | { readonly kind: 'proliferates' }
  | { readonly kind: 'energy-gained' }
  /** "Whenever you roll one or more dice" (D1978): once per seat a pass, however many dice. */
  | { readonly kind: 'dice-rolled' }
  /**
   * "Whenever you face a dilemma" (D1980): "You face a dilemma as you choose one or more modes for a
   * spell or ability." Raised as a modal spell is cast with its modes chosen; once per seat a pass.
   */
  | { readonly kind: 'dilemma' }
  /** "Whenever you / an opponent becomes the monarch" (D1981): raised for the seat crowned. */
  | { readonly kind: 'becomes-monarch'; readonly who?: 'you' | 'opponent' }
  /** "Whenever you win a coin flip", "Whenever you lose a coin flip" (D1982): one per flip. */
  | { readonly kind: 'coin-flip'; readonly won?: boolean }
  /** "Whenever this creature mutates" (D1987, CR 702.140d): raised for the merged permanent. */
  | { readonly kind: 'mutates' }
  /**
   * "Whenever a time counter is removed from ~ while it's exiled" (D1989), and "When the last time
   * counter is removed …" (`last`): raised as suspend takes one off; answered by the card, from exile.
   */
  | { readonly kind: 'time-removed'; readonly last?: boolean }
  /** "Whenever you activate an exhaust ability" (D1990): one per activation, for the seat that activated. */
  | { readonly kind: 'exhaust-activated' }
  /** "Whenever a spell you've cast is countered" (D2237, Multani's Presence): one per spell, for its caster. */
  | { readonly kind: 'spell-countered' }
  /** "Whenever ~ crews a Vehicle" (D1983): about the crewer; `vehicle` is the Vehicle crewed. */
  | { readonly kind: 'crews'; readonly vehicle?: string }
  | {
      readonly kind: 'explores';
      readonly who?: 'self' | 'another' | 'any';
      readonly of?: 'you' | 'any';
      /** Set by the engine: who controls the creature that explored. */
      readonly subjectSeat?: SeatIndex;
    }
  /**
   * A creature connived (D2120, CR 701.50): "Whenever a creature you control connives" (Ultron,
   * Glorious Purpose's kin), "Whenever ~ connives". Raised by `settle` for each connive recorded,
   * whatever was discarded and wherever the creature is (CR 701.50c).
   */
  | {
      readonly kind: 'connives';
      readonly who?: 'self' | 'another' | 'any';
      readonly of?: 'you' | 'any';
      readonly subjectSeat?: SeatIndex;
    }
  /**
   * A **player** dealt damage, by any source, a spell's included (D1115): "Whenever a source you
   * control deals noncombat damage to an opponent" (Niv-Mizzet, Visionary; Virtue of Courage),
   * "Whenever an opponent is dealt noncombat damage" (Chandra's Spitfire), "Whenever a source an
   * opponent controls deals damage to you" (Farsight Mask), "Whenever you're dealt damage"
   * (Darien). One event per landing, combat damage per creature, as `deals-damage` is. `to` and
   * `by` are asked from the watcher's side.
   */
  | {
      readonly kind: 'player-damaged';
      readonly to?: 'you' | 'opponent' | 'any';
      readonly by?: 'you' | 'opponent' | 'any';
      readonly noncombat?: true;
      /** "Deals 5 or more damage to a player" (D2239, Dragonborn Champion): at least this much at once. */
      readonly atLeast?: number;
      /** Set by the engine: who was dealt it, how much, whether in combat, and whose source. */
      readonly defender?: SeatIndex;
      readonly amount?: number;
      readonly combat?: true;
      readonly sourceSeat?: SeatIndex;
    }
  /**
   * "Whenever **one or more** [other] creatures / artifacts / permanents [you control] **leave the
   * battlefield** [without dying]" (D2070): Nefarious Imp, Dour Port-Mage, Minthara of the Absolute,
   * Oni-Cult Anvil. One event per settle for everything that left in it, as `creatures-died` is for
   * deaths (CR 603.2c, 603.10a). Asked in `fireTrigger` against the watcher: `other` leaves it out,
   * `of` is who controlled each as it left, `withoutDying` leaves out the ones that died.
   */
  | {
      readonly kind: 'permanents-left';
      readonly what?: 'creature' | 'artifact' | 'enchantment' | 'land';
      readonly nontoken?: true;
      readonly other?: true;
      readonly of?: 'you' | 'opponent' | 'any';
      readonly withoutDying?: true;
      /** Set by the engine: the permanents that left, as they last were. */
      readonly left?: readonly LeftPermanent[];
    }
  /**
   * "Whenever **one or more** [other] [nontoken] creatures [you control] **enter**" (D1108), and
   * artifacts, enchantments, lands, tokens, artifact creatures and creature tokens: one event per
   * settle for everything that arrived in it, so a spell making three tokens fires it once (CR
   * 603.2c). Asked in `fireTrigger` against the watcher, as `creatures-died` is: `other` leaves the
   * watcher out, `of` is whose they were as they arrived.
   */
  | {
      readonly kind: 'permanents-entered';
      readonly what: 'creature' | 'artifact' | 'enchantment' | 'land' | 'permanent';
      /** Tokens only ("one or more tokens", "creature tokens"). */
      readonly tokens?: true;
      readonly nontoken?: true;
      readonly other?: true;
      /** And this card type too: "artifact creatures". */
      readonly alsoType?: 'artifact';
      readonly of?: 'you' | 'opponent' | 'any';
      /** Of this creature type: "one or more other Elves you control". */
      readonly subtype?: string;
      /** "With power 2 or less" (Welcoming Vampire). */
      readonly powerAtMost?: number;
      /** "With mana value 3 or less" (Tocasia's Welcome). */
      readonly manaValueAtMost?: number;
      /** Set by the engine: what arrived. */
      readonly entered?: readonly EnteredPermanent[];
    }
  /**
   * A **state trigger** (D1004, CR 603.8): "When you control no Islands", "When there are no creatures
   * on the battlefield". It triggers whenever the game state matches, checked after every action,
   * and does not trigger again while its ability is on the stack. `none` is what must be absent:
   * permanents of a card type or a subtype, yours or anybody's, the watcher itself left out by `other`.
   */
  | {
      readonly kind: 'state';
      /** Required on a trigger (or `noCounter`); the raised event carries none. */
      readonly none?: {
        readonly whose: 'you' | 'any';
        readonly type?: string;
        readonly subtype?: string;
        readonly other?: true;
      };
      /**
       * The other way round (D1920): "When you control a Dwarf" (Goblins of the Flarg), "… seven or
       * more Thrulls" (Endrek Sahr), "… a creature with toughness 2 or less" (Endangered Armodon). At
       * least `atLeast` permanents of the kind.
       */
      readonly some?: {
        readonly whose: 'you' | 'any';
        readonly type?: string;
        readonly subtype?: string;
        readonly other?: true;
        readonly atLeast: number;
        readonly toughnessAtMost?: number;
      };
      /**
       * "When Dark Depths has no ice counters on it" (D1460, Afiya Grove's +1/+1): the watcher itself
       * has none of this kind of counter.
       */
      readonly noCounter?: string;
    }
  /** `amount` set by the engine (D785): how much was gained, for "that much". */
  | { readonly kind: 'life-gained'; readonly by?: 'you' | 'opponent' | 'any'; readonly amount?: number; /** D2121: only on the watcher's own turn. */ readonly duringYourTurn?: true }
  /**
   * "Whenever an opponent / you / a player **loses life**" (D999): Exquisite Blood, Bloodthirsty
   * Conqueror. Raised once per seat per settle, with `amount` the life it lost there — read off
   * `lifeLostThisTurn`, so damage counts (CR 120.3a) and poison does not. `by` defaults to `you`.
   */
  | { readonly kind: 'life-lost'; readonly by?: 'you' | 'opponent' | 'any'; readonly amount?: number; /** D2121: only on the watcher's own turn. */ readonly duringYourTurn?: true }
  /**
   * "Whenever the Ring tempts you" (D1145, CR 701.54a): raised once for each time the Ring tempts the
   * seat, read off `GameState.ring`. Only "you" is printed.
   */
  | { readonly kind: 'ring-tempted' }
  /** "Whenever you complete a dungeon" (D1164, CR 309.7): raised once per completion, read off `GameState.dungeonsCompleted`. */
  | { readonly kind: 'dungeon-completed' }
  /**
   * "Whenever you **discard** a card" — and "whenever you **cycle or discard** a card", which is
   * the same event (D567).
   *
   * One event per card discarded, from a hand to a graveyard, whoever or whatever caused it: an
   * opponent's Mind Rot, your own looter, a cost. A card whose discard was replaced by madness was
   * still discarded (CR 702.35a replaces where it goes, not whether it happened), and it is in the
   * same list. Raised from `AutomationState.discarded`, with the discarding seat as the actor, so
   * `by` is answered the way `life-gained` and `draws` answer theirs.
   *
   * "Cycle or discard" needs no second event because cycling **is** discarding: the printed ruling
   * on Drake Haven is that the ability triggers once when you cycle a card, not twice.
   */
  | {
      readonly kind: 'discards';
      readonly by?: 'you' | 'opponent' | 'any';
      /**
       * "When … causes you to discard ~" (D1811): the card's own discard, heard from wherever the
       * discard put it, as a cycled card hears its own cycling.
       */
      readonly self?: true;
      /**
       * "When a spell or ability an opponent controls causes you to discard …" (D1811). On an event,
       * set by the engine from `GameState.discardCauses`; on a trigger, required.
       */
      readonly opponentCaused?: true;
      /** Set by the engine (D719): which card was discarded, for "exile that card". */
      readonly subject?: string;
      /**
       * "Whenever you discard **one or more** cards" (D993): one event per player per discard,
       * however many cards, beside the per-card ones. A trigger hears only its own kind.
       */
      readonly batch?: true;
      /** Set by the engine on a batch: how many cards, for "that many". */
      readonly amount?: number;
      /**
       * Which cards (D820, Waste Not): "discards a **creature** card" is any of `cardTypes`, and
       * "a **noncreature, nonland** card" is none of `notTypes`. Card types, lowercased.
       */
      readonly cardTypes?: readonly string[];
      readonly notTypes?: readonly string[];
      /** Set by the engine on a per-card discard: the card's printed card types, lowercased. */
      readonly subjectTypes?: readonly string[];
      /**
       * Set by the engine on a batch (D1924): each discarded card's types, for "whenever you discard
       * one or more land cards"; the batch fits when one card does, and "that many" counts those.
       */
      readonly batchTypes?: readonly (readonly string[])[];
    }
  /**
   * "Whenever one or more [creature | land] cards are put into your graveyard from your library"
   * (D1508): Sidisi, Brood Tyrant, Unshakable Tail, Hedge Shredder. One event per library's owner
   * per batch, however many cards, with the card types among them (`types`, set by the engine).
   */
  | {
      readonly kind: 'milled';
      /** Only a batch with at least one card of this type. */
      readonly cardType?: 'creature' | 'land';
      /** Set by the engine: how many cards, and their printed card types, lowercased. */
      readonly amount?: number;
      readonly types?: readonly string[];
    }
  /**
   * "Whenever you **sacrifice** a permanent" — the act, not the death (D570).
   *
   * Raised once per permanent sacrificed, from `AutomationState.sacrificed`, with the seat that
   * sacrificed it as the actor. Not the `dies` event with a filter: an artifact, a Clue or a
   * Treasure is sacrificed without dying, and a creature killed by a Doom Blade died without being
   * sacrificed. The two overlap only when a creature is sacrificed, and then both are raised —
   * which is right, because Mayhem Devil and Blood Artist are both entitled to that creature.
   *
   * | field | printed |
   * | --- | --- |
   * | `by` | "**you** sacrifice", "an **opponent** sacrifices", "a **player** sacrifices" |
   * | `what` | "a permanent", "a **creature**", "an **artifact**", "a **token**" |
   * | `ofSubtypes` | "a **Clue**", "a **Treasure**", "a **Food**" |
   * | `who` | `another` is "**another** permanent"; `self` is "when you sacrifice **this**" |
   *
   * `who` defaults to `any`, and that includes the watcher itself: a Korvold sacrificed to an
   * edict still sees a permanent of yours sacrificed (CR 603.10a — a zone-change trigger looks
   * back). `another` is the printed word that rules it out. Every filter is asked of what the
   * permanent was **as it left**, carried on the event, because a token has ceased to exist and a
   * card in a graveyard has no types the layers gave it.
   */
  | {
      readonly kind: 'sacrifices';
      readonly by?: 'you' | 'opponent' | 'any';
      readonly who?: 'self' | 'another' | 'any';
      readonly what?: 'permanent' | 'creature' | 'artifact' | 'token' | 'land' | 'enchantment';
      /** Any of these card types (D1185): "you sacrifice another creature or artifact". */
      readonly whatAny?: readonly ('creature' | 'artifact' | 'land' | 'enchantment')[];
      /** "You sacrifice a nontoken permanent" (D1185). */
      readonly nontoken?: true;
      readonly ofSubtypes?: readonly string[];
      /** Set by the engine: which permanent, and what it was as it left. */
      readonly subject?: string;
      readonly subjectSeat?: SeatIndex;
      readonly subjectIsCreature?: boolean;
      readonly subjectIsToken?: boolean;
      readonly subjectTypes?: readonly string[];
      readonly subjectSubtypes?: readonly string[];
    }
  /**
   * "Whenever you **cycle** a card", and a card's own "when you cycle this card" (D567).
   *
   * Narrower than `discards`: only a discard that paid a cycling cost. The activation records it
   * (`AutomationState.cycled`) because nothing else can tell a cycled card from a discarded one.
   *
   * `self` is the card watching its **own** cycling — Decree of Silence's "When you cycle ~, you
   * may counter target spell" — and it is the second trigger in the engine that fires from a card
   * that is not on the battlefield and never was: the cycled card is in a graveyard, having gone
   * there from a hand. `raise` offers the event to it for exactly that trigger and no other, the
   * way a spell on the stack is offered its own cast.
   */
  | {
      readonly kind: 'cycles';
      readonly by?: 'you' | 'opponent' | 'any';
      readonly self?: boolean;
      /** Set by the engine: which card was cycled. */
      readonly subject?: string;
    }
  /**
   * "Whenever an opponent searches their library" (D863, Archivist of Oghma, Ob Nixilis, Unshackled):
   * raised as a search of a library is answered or answers itself, once per search, the searching
   * seat the actor. `by` is whose search, `you` by default.
   */
  | {
      readonly kind: 'searches';
      readonly by?: 'you' | 'opponent' | 'any';
    }
  /**
   * "Whenever you scry", "… surveil", "… scry or surveil" (D991): raised as a scry or surveil
   * question is answered, once per scry, whoever's ability asked it. `what` is which keyword the
   * trigger listens for (`either` for both); the engine sets `did` to the one that happened.
   */
  | {
      readonly kind: 'scries';
      readonly by?: 'you' | 'opponent' | 'any';
      readonly what?: 'scry' | 'surveil' | 'either';
      readonly did?: 'scry' | 'surveil';
    }
  /**
   * "Whenever an opponent plays a land" (D1187, CR 305.1): the special action of playing one, not
   * the land entering (that is `etb`, landfall's). A land put onto the battlefield by an effect is
   * not played. `by` is whose play, `you` by default.
   */
  | {
      readonly kind: 'land-played';
      readonly by?: 'you' | 'opponent' | 'any';
      /** "When you play **another** land" (D835, City of Traitors): not the watcher's own play. */
      readonly other?: true;
      /**
       * "Whenever you play a land / a card **from exile**" (D1258, Prosper): the question, and
       * `playedFromExile` the engine's answer, set as it raises the event.
       */
      readonly fromExile?: true;
      readonly playedFromExile?: boolean;
      /** "Whenever you play a legendary land" (D2134, Shanid): the land played is legendary. */
      readonly legendary?: true;
      /** Set by the engine (D835): the land that was played. */
      readonly subject?: string;
    }
  /**
   * "Whenever one or more +1/+1 counters are put on ~" (D633), and on a creature or a permanent you
   * control. One event per placement on one permanent, however many counters it added — the "one or
   * more" every printing says. Watched from the battlefield; the subject is the permanent the
   * counters went on.
   */
  /**
   * "Whenever one or more cards leave your graveyard" (D634) and "… creature cards …": one event per
   * graveyard per batch of moves, however many cards left it.
   */
  | {
      readonly kind: 'leaves-graveyard';
      /** Whose graveyard, from the watcher's seat. `you` is the only form printed. */
      readonly of?: 'you';
      /** Only when at least one of them was a creature card. */
      readonly creatures?: true;
      /**
       * "Whenever an instant or sorcery card leaves your graveyard" (D1780, Murktide Regent): once
       * for each such card, on the one-card events, where the batch form fires once a pass.
       */
      readonly eachCard?: 'instant-or-sorcery' | 'any';
      /**
       * D1943: "one or more artifact and/or creature cards" (Dredger's Insight), "a creature card"
       * (Along the Crooked Way): any of these card types, lower case, among the cards (on a batch
       * event) or the card's (on a one-card event, `eachCard: 'any'`).
       */
      readonly kinds?: readonly string[];
      /** D1943: "… during your turn" (Attuned Hunter, Kishla Skimmer): the watcher's controller's turn. */
      readonly duringYourTurn?: true;
      /** Set by the engine (D1943): the card types among the cards, and whose turn it was. */
      readonly types?: readonly string[];
      readonly activeSeat?: SeatIndex;
      /** Set by the engine: whose graveyard, and whether any creature card was among them. */
      readonly subjectSeat?: SeatIndex;
      readonly anyCreature?: boolean;
      /** Set by the engine on the one-card events (D1780): whether the card was an instant or sorcery. */
      readonly single?: true;
      readonly instantOrSorcery?: boolean;
    }
  | {
      readonly kind: 'counters-put';
      /** Which counter the trigger watches: `+1/+1`, `-1/-1` or `loyalty`. Set on the raised event too. */
      readonly counter?: string;
      /** `self` (the default): this permanent. `another`: anything else. `any`: either. */
      readonly countersOn?: 'self' | 'another' | 'any';
      /** Whose permanent, from the watcher's seat. Absent: anybody's. `not-you` (D1300): somebody else's. */
      readonly of?: 'you' | 'not-you';
      /** `creature`: only a creature. `planeswalker` (D1300): only a planeswalker. Absent: any permanent. */
      readonly what?: 'creature' | 'planeswalker';
      /** "Another non-Hydra creature you control" (D2236, Wildwood Scourge): not of this subtype. */
      readonly notSubtype?: string;
      /** Set by the engine (D2236): the permanent's creature subtypes, for `notSubtype`. */
      readonly subjectSubtypes?: readonly string[];
      /** "Whenever **you** put one or more counters on" (D1300): only counters the watcher's controller put. */
      readonly byYou?: true;
      /** Set by the engine: the permanent's controller, and whether it is a creature or a planeswalker. */
      readonly subjectSeat?: SeatIndex;
      readonly subjectIsCreature?: boolean;
      readonly subjectIsPlaneswalker?: boolean;
      /** Set by the engine (D1300): how many were put, for "that many". */
      readonly amount?: number;
      /**
       * "Whenever **a** +1/+1 counter is put on ~" (D2089, Fathom Mage): once for each counter put,
       * not once for the placement (the card's ruling). The engine fires it `amount` times.
       */
      readonly perCounter?: true;
      /**
       * "When the fourth plan counter is put on this enchantment" (D1963): only the placement that
       * takes the count from below this number to it or past it. The engine sets `total`, the count
       * once those counters are on.
       */
      readonly reaches?: number;
      readonly total?: number;
    }
  /**
   * "Whenever you draw a card" (CR 121.2), and the opponents' half of it.
   *
   * One event per card, so "draw three cards" fires it three times. `by` works the way it does on
   * `spell-cast` rather than the way it does on `life-gained`: `you` is the default, `opponent` is
   * Underworld Dreams, and `any` is a card that does not care whose draw it was.
   *
   * It does **not** fire for a card put into a hand by anything other than a draw — a tutor, a
   * Gravedigger, a Man-o'-War. That is the rules rather than a simplification, and it is the whole
   * reason the event is recorded where a draw happens instead of being noticed afterwards. See
   * `GameState.drew`.
   */
  /**
   * A card drawn, one event per card (CR 121.1).
   *
   * `onNth` is "whenever you draw your **second** card each turn" — the seat's own ordinal since
   * the turn began, and the only printed ordinal worth reading: 63 of the 65 legal corpus lines
   * that name one say "second" (54 of them "you", 6 "an opponent", 3 "a player"), with a single
   * "first" and a single "fifth" left unread and counted in `TRIGGER_SHAPES` (D436).
   *
   * It is the **question**, and `nth` below is the engine's answer, which is the same split
   * `withAtLeast`/`declared` already keeps for battalion. Asked of the event's own ordinal rather
   * than of `cardsDrawnThisTurn`: a `draw(2)` on an untouched turn raises two events and the
   * running total has already reached 2 by the time either is matched, so a reading taken from the
   * total would fire both times. Miracle learned this first (D204) and its comment says so.
   */
  | {
      readonly kind: 'draws';
      readonly by?: 'you' | 'opponent' | 'any';
      readonly onNth?: number;
      /** Set by the engine when it raises the event: this card's place in the seat's own turn. */
      readonly nth?: number;
      /**
       * "Except the first one they draw in each of their draw steps" (D1245, Orcish Bowmasters): the
       * question. `drawStepFirst` is the engine's answer, set as it raises the event: the seat's first
       * card this turn, drawn in its own draw step, the reading Notion Thief's exemption uses (D891).
       */
      readonly exceptDrawStepFirst?: true;
      readonly drawStepFirst?: boolean;
    }
  /**
   * "Whenever another card is put into a graveyard from anywhere" (CR 400.7).
   *
   * The wider half of `dies`, and the four ways it happens are four different callers: a permanent
   * destroyed, a card milled off a library, a card discarded out of a hand, and a spell that has
   * finished resolving. Only the first of those is a death, which is why this is its own event and
   * not a `who` on that one — see `GameState.toGraveyard`.
   *
   * **`who` defaults to `another`, which is the opposite of every other event here**, and the
   * default is the card rather than a convention: Planar Void was written first and says "another
   * card", so a trigger that says nothing means what that card means. `self` is Rancor — "when
   * Rancor is put into a graveyard from anywhere, return it to its owner's hand" — which is the
   * one shape that needs a watcher to fire from the graveyard it has just reached, the way a
   * `dies` trigger fires from the one its creature is in.
   *
   * There is still no `by` and no `what`. Both would be fields nothing fires, and the rule this
   * engine keeps is that an option with no card behind it is worse than no option: `becomes-tapped`
   * is the trigger with no card at all and it is deliberate, `draws` has no `any` for the same
   * reason. The day a card wants "whenever a *creature* card is put into *your* graveyard", the
   * event already carries the subject and the seat to ask with.
   */
  | {
      readonly kind: 'to-graveyard';
      /**
       * Which card the trigger is about: `another` (the default, Planar Void), `self` (Rancor), or
       * `any`. The same three words the five board events take, so a reader who knows one knows
       * this — except for the default, which is `another` here and `self` there.
       */
      readonly who?: 'self' | 'another' | 'any';
      /**
       * Where the card has to have come from. `anywhere` — the default — is what the event has
       * always meant: Planar Void exiles a card that was milled, discarded or countered as readily
       * as one that died. `battlefield` is the narrower printed sentence and by far the commoner:
       * "When ~ is put into a graveyard **from the battlefield**", which is how a noncreature
       * permanent says "dies" (CR 700.4).
       *
       * **The narrow one was read as the wide one until D569**, by both table rows and by the pool's
       * own Rancor: an Undying Rage discarded to hand size returned itself to its owner's hand. It
       * went unseen for a hundred increments because a card coming back a turn late looks like
       * nothing, and then D568 made the cleanup step hold priority and a pod looped on it for two
       * thousand moves — discard, return, discard.
       */
      /** `library` (D1786): Narcomoeba's "is put into your graveyard from your library", milled. */
      readonly from?: 'battlefield' | 'anywhere' | 'library';
      /**
       * Set by the engine when it raises the event: **which** card arrived in a graveyard, so the
       * ability can say "exile that card" (CR 400.7). Read through `EffectContext.subject`, the
       * same channel exalted and evolve read their creature through.
       */
      readonly subject?: string;
      /** Set by the engine: whose graveyard it arrived in. `into: 'yours'` reads it (D1116). */
      readonly subjectSeat?: SeatIndex;
      /**
       * Set by the engine: `battlefield` when the card arrived from there, `library` when it was
       * milled (D1786), absent otherwise.
       */
      readonly cameFrom?: 'battlefield' | 'library';
      /**
       * "Whenever a **land** card is put into **your** graveyard from anywhere" (D1116): Skola
       * Grovedancer, Slogurk; "a **Desert** card" (Yuma). The card's printed types, as a card in
       * a graveyard has, and whose graveyard.
       */
      readonly what?: 'land' | 'creature' | 'artifact' | 'enchantment' | 'instant' | 'sorcery';
      readonly ofSubtype?: string;
      /** "A black card" (D2006, Compost): the card's colour, as a letter, from its printed colours. */
      readonly ofColour?: string;
      // "an opponent's graveyard" (D1122): The Haunt of Hightower, Bloodchief Ascension.
      readonly into?: 'yours' | 'opponents';
      /**
       * "Whenever one or more [land] cards are put into your graveyard from anywhere" (D841, The
       * Gitrog Monster): one event per graveyard owner per move, however many cards, beside the
       * per-card ones. A trigger hears only its own kind, as discards' `batch` does (D993).
       */
      readonly batch?: true;
      /** Set by the engine on a batch: each card's printed card types, lowercased. */
      readonly batchTypes?: readonly (readonly string[])[];
      /** Set by the engine (D1116): the card's printed types and subtypes, lowercased. */
      readonly subjectTypes?: readonly string[];
      readonly subjectSubtypes?: readonly string[];
    }
  /**
   * "Whenever a creature you control is exiled" (CR 400.7) — the last zone change nothing could
   * read.
   *
   * The family `to-graveyard` opened, finished. Seven callers put a card into exile — a blink, an
   * exile-until-this-leaves, a foretell, a suspend, an escape cost, a replacement that exiles
   * instead of burying, and a spell exiled rather than put into a graveyard — and until this event
   * existed every one of them happened in silence, which is why the pool's whole blink package had
   * nothing to pay it off.
   *
   * **No `who`, which is the one place this differs from the rest of the family**, and the reason
   * is where a watcher has to be. `dies`, `leaves` and `to-graveyard` each let their own subject
   * fire from the zone it has just reached, and each of those exceptions was carved for a printed
   * card. Nothing is printed that fires from exile: a card there is gone, and a Soulherder caught
   * by its own blink would put a counter on an object that no longer exists (CR 400.7). So the
   * event is watched from the battlefield only.
   *
   * The three fields it does take are the three words of the one printed phrase it exists for, and
   * each is a fact the move itself destroys — see `ExiledCard`, where they are recorded.
   */
  | {
      readonly kind: 'to-exile';
      /**
       * Where it came from. `battlefield` is "a creature **you control**", which only a permanent
       * can be: a creature card exiled out of a graveyard to pay for escape is not that, and after
       * the move the two look identical.
       *
       * Two options rather than the seven zones, because the record carries the real zone and a
       * narrower filter is a line the day a card wants one.
       */
      readonly from?: 'battlefield' | 'anywhere';
      /**
       * Set by the engine: the zone it actually came from, which is what `from` above is compared
       * against. Separate from the filter for the reason `spell-cast` keeps `spell` and `types`
       * apart — one is the question a card asks, the other is the answer the engine supplies, and
       * a field that is both ends up being neither.
       */
      readonly cameFrom?: ZoneId;
      /** "A **creature**", asked of what it was as it left rather than of its printed type line. */
      readonly what?: 'creature' | 'any';
      /** Whose it was as it left: `you` is Soulherder's word, and the default asks nothing. */
      readonly whose?: 'you' | 'opponent' | 'any';
      /** Set by the engine: which card was exiled, so an ability can say "that card". */
      readonly subject?: string;
      /** Set by the engine: who controlled it as it left — not where its exile zone is. */
      readonly subjectSeat?: SeatIndex;
      /** Set by the engine: whether it was a creature as it left. */
      readonly subjectIsCreature?: boolean;
    }
  /**
   * A step of the turn beginning, which every step now raises (D434).
   *
   * `of` is whose turn it has to be, and the three values are three different printed sentences
   * rather than a convenience:
   *
   *  - `you` — "At the beginning of **your** upkeep", 804 legal corpus lines. The default, because
   *    it is what a card says when it says nothing else, and because every script written before
   *    `of` existed meant it.
   *  - `any` — "At the beginning of **each** end step", "of **each player's** upkeep", "of **the**
   *    end step". 341 legal lines across the steps, and already what several hand-written cards
   *    ask for.
   *
   * There is deliberately **no** `opponent`, and the reason is measured rather than stylistic: 43
   * legal corpus lines print "each opponent's upkeep" or its two siblings, and the compiler can
   * finish the body of **none** of them, so the field, its matcher arm and its three prologue rows
   * would all be machinery no card exercises. The counts are in `TRIGGER_SHAPES`' step-family
   * table so the question can be re-asked in one command. In a duel it would be `any` minus your
   * own turn; in a pod it is three turns of four, so it cannot be approximated by either of the
   * values above when a card does arrive.
   */
  /**
   * `of` (D618): 'you', 'any', 'opponent' — an opponent of the watcher's controller is the active
   * player — and 'enchanted-controller' — the active player controls the permanent this Aura or
   * Equipment is attached to ("At the beginning of the upkeep of enchanted creature's controller").
   * And 'chosen-player' (D1985): the active player is the one the watcher chose as it entered.
   */
  | { readonly kind: 'step'; readonly step: Step; readonly of?: 'you' | 'any' | 'opponent' | 'enchanted-controller' | 'chosen-player' }
  /**
   * A Saga's chapter, which fires when its lore counter *reaches* this number (CR 714.2b).
   *
   * Not a step trigger and not an entry trigger, and it is worth being clear why neither would do.
   * A step trigger would fire on a turn the Saga had already finished, and would fire on the same
   * chapter twice if the counters were ever changed by something else. An entry trigger fires once,
   * at a moment, and a Saga's whole shape is that it says three different things on three different
   * turns. The counter is the state and the chapter is what reaching a number *means*.
   *
   * `n` is the chapter the ability is printed as: I is 1. Two chapters may share a number only by
   * being written as one ability, the way the printed cards do ("I, II — ...").
   */
  | { readonly kind: 'chapter'; readonly n: number }
  /**
   * A reflexive trigger (D948, CR 603.12), "When you do, …": raised by nothing on the board, only
   * queued by its own card's effect (`GameState.reflexive`) and fired by `settle`. `key` is the
   * printed text of its effect, which is what ties the queue entry to this trigger.
   */
  | { readonly kind: 'reflexive'; readonly key: string };

/**
 * A question a card asks *while it is resolving* (CR 608.2).
 *
 * The distinction from a `TargetSpec` is the whole point. A target is chosen as the spell goes on
 * the stack, by its controller, from a public zone, and an opponent may respond to it. A decision
 * is made as the spell resolves, possibly by somebody else, possibly from a hidden zone, and
 * nobody can respond — the spell is already resolving. Writing "search your library for a creature
 * card" as a target would get every one of those wrong.
 *
 * The engine asks each spec in turn and hands the answers to the effect as `ctx.decisions`, in the
 * same order. A spec whose zone turns out to hold nothing it would accept is not asked at all: a
 * prompt with no answer is a stuck game, which is exactly what the old graveyard-targeting bug was.
 */
/**
 * A question a card asks while it is resolving, and whose answer is a set of **cards**.
 *
 * One of the two shapes of `DecisionSpec`. See `ChoiceDecisionSpec` for the other.
 */
export interface CardsDecisionSpec {
  /**
   * Ask this question **only if** an earlier answer in the same resolution was this word (D450).
   *
   * The engine asks a resolution's questions in order and applies the answers at the end. Without
   * this, every question in the list is asked — so "you may search your library for a basic land
   * card" opened the library *before* the yes-or-no could be read, and a player who declined had
   * seen their library anyway. That is both a wrong reading and an information leak, and it is why
   * the compiler refused the whole family (D447, D448). **128 legal cards are one line short on it.**
   *
   * The word is matched against the **most recent earlier answer that carries one** — a
   * `ChoiceDecisionSpec` answer, since those are the only ones with an `option`. Most recent rather
   * than "the one before", because a question can expand into several plan entries (`each-opponent`
   * asks one per seat) and the index of "the one before" is then not a fact the card knows.
   *
   * A question that is skipped is **answered empty**, not dropped: the answers keep their positions,
   * so `chosenCards(c, 1)` still means the second question whether or not the first one ran. An
   * empty answer is what every other unasked question already produces — an eliminated seat, a
   * zone with nothing in it — so nothing downstream needed teaching.
   */
  readonly askOnlyIfChosen?: string;
  /**
   * Ask this question **only if the spell was kicked** (D2045): a kicked half that is a question,
   * "If this spell was kicked, scry 2", and the Exhales' "If a Dragon was beheld, surveil 2" (a
   * behold reads as a free kicker, D1827). Skipped as `askOnlyIfChosen` skips: an empty answer.
   */
  readonly askOnlyIfKicked?: true;
  /**
   * Ask this question **only if the one before it picked nothing** (D1074): "If you don't put the
   * card into your hand, you may put it into your graveyard" (Territory Culler, Sarinth Steelseeker).
   * The second question is about the card the first one left behind, so a first answer that took it
   * leaves nothing to ask about. Skipped as `askOnlyIfChosen` skips: an empty answer in its place.
   */
  readonly askOnlyIfNonePicked?: true;
  /**
   * Ask this question **only if the question this many places earlier in the card's list picked
   * something** (D1960): "you may sacrifice a creature. If you do, search your library for …"
   * (Blood Speaker), "you may discard a card. If you do, each opponent discards a card". Counted in
   * the card's own list of questions rather than in answers, so an `each-opponent` question before
   * it, which expands into one answer per seat, does not move it; the latest answer to that earlier
   * question is the one read. Skipped as `askOnlyIfChosen` skips: an empty answer in its place.
   */
  readonly askOnlyIfPickedBack?: number;
  /**
   * Asked of a seat **only if that same seat** answered an earlier question with this word (D1971):
   * "any opponent may sacrifice a creature" asks each opponent yes or no, and the one who said yes,
   * and nobody else, then chooses the creature. Skipped as `askOnlyIfChosen` skips.
   */
  readonly askOnlyIfSeatChose?: string;
  /**
   * The cards chosen must have **different names** (D1340): Gifts Ungiven's "up to four cards with
   * different names". Checked when the answer is given, since no one card is wrong on its own.
   */
  readonly distinctNames?: true;
  /**
   * One card **for each card type** (D1549, Atraxa, Grand Unifier): the cards chosen can each be
   * given a different card type it has, so an artifact creature stands for either. Checked when the
   * answer is given, as a matching of cards to types.
   */
  readonly distinctTypes?: true;
  /**
   * The cards chosen must have **different mana values** (D2088): Seasons Past's "any number of
   * cards with different mana values". Checked when the answer is given, as `distinctNames` is.
   */
  readonly distinctManaValues?: true;
  /**
   * The cards chosen must have a **total mana value** of at most this (D1352): Protean Hulk's "any
   * number of creature cards with total mana value 6 or less". Checked as the answer is given.
   */
  readonly totalManaValueAtMost?: number;
  /**
   * Ask this question **only if** the board says so, as the question comes up (D590).
   *
   * `askOnlyIfChosen`'s sibling, for a condition that is a fact rather than an earlier answer:
   * explore's "you may put that card into your graveyard" is asked only when the card it revealed
   * is **not** a land. Asked of the state as it stands when the question is reached — after the
   * resolution's `beforeDecisions` — with the controller and the source. Skipped the same way, as
   * an empty answer, so the positions effects index by do not move.
   */
  readonly askOnlyIf?: (state: GameState, controller: SeatIndex, source: string) => boolean;
  /**
   * A step of the effect that happens **as this question is reached** (D721), before it is asked.
   *
   * Answers are otherwise applied together by the effect at the end, which is right for "each
   * player sacrifices a creature". But some cards act between their questions: Sylvan Library
   * draws two cards when its controller says yes, and only then asks which cards drawn this turn
   * go back. Run once, by `askOrFinish`, when the plan reaches this entry and the question is not
   * skipped (`askOnlyIfChosen`, `askOnlyIf`); the question is then asked of the state it made.
   */
  readonly onReach?: (
    state: GameState, controller: SeatIndex, source: string, answers: readonly DecisionAnswer[],
  ) => GameState;
  /**
   * Who chooses. "Target player discards two cards" is chosen by the player discarding, not by the
   * caster — getting that wrong would make Mind Rot a very different card. `each-player` and
   * `each-opponent` expand into one question each, asked in turn order starting from the active
   * player (CR 101.4), because who answers first is sometimes the whole card: the second player to
   * sacrifice has seen what the first gave up.
   *
   * ## `hit-player` and `acting-player`: the player a TRIGGER'S EVENT was about (D530)
   *
   * "Whenever ~ deals combat damage to a player, that player discards a card" is Abyssal Specter,
   * and the question it asks is the same one Mind Rot asks — chosen by the player discarding — but
   * aimed at a player nobody targeted. `target-player` cannot express it: `decisionPlan` resolves
   * that word off the stack object's **targets**, a trigger has none, and the question would be
   * asked of nobody while the ability resolved and said so in the log. That is the D362 failure in
   * its worst form, so the word is the fix rather than a target nobody chose.
   *
   * Two words and not one, matching the two gates in `eventRelativeEffect` exactly:
   *
   * - **`hit-player`** is `StackObject.attacked.defender`, the seat a combat-damage or
   *   combat-damage-dealt event says was hit. Asks nobody if the object carries no attack.
   * - **`acting-player`** is `StackObject.actor`, the seat whose action raised the event, falling
   *   back to the **controller** — and that fallback is the value rather than a guess: `fireTrigger`
   *   leaves `actor` off when the actor *is* the watcher's own controller, so an absent actor on
   *   such a trigger means "me" (D474, and `EffectContext.actor` says so too).
   *
   * They are kept apart rather than merged into one "the event's player", because merging them
   * needs a fallback between them and that fallback is where a wrong player would hide: a
   * combat-damage object with no `attacked` would quietly ask the attacking creature's own
   * controller to discard.
   */
  readonly who: 'controller' | 'target-player' | 'each-player' | 'each-opponent'
  | 'hit-player' | 'acting-player' | 'referent-player' | 'target-or-its-controller' | 'an-opponent'
  // A vote for a permanent (D1866): every living player, starting with the controller (CR 701.38a).
  | 'each-player-from-you';
  /**
   * Which zone. From the chooser's own side unless `fromSeat` says otherwise. `library` is a
   * search: the chooser may look through the whole library while deciding, as they would at a
   * table, and it is shuffled afterwards (CR 701.19e) — which is also what stops them keeping the
   * order they just read.
   */
  readonly from: DecisionZone;
  /**
   * **Whose** zone the candidates come out of, when that is not the chooser's (D531).
   *
   * Default `chooser`, which is every question written before this field existed, so nothing had
   * to change. `target-player` is the pool on the spell's player target while the *chooser* stays
   * whoever `who` names.
   *
   * One family needs it and it is the one this field was measured for: "Target opponent reveals
   * their hand. You choose a nonland card from it. That player discards that card." — Dark Inquiry,
   * Distress, Despise, Brainbite, Collective Brutality and the rest, **95 unread legal lines** on
   * the sentence. The whole point of the card is that the **caster** picks. Asking the discarding
   * player instead is a different card, and that card already exists: it is Mind Rot.
   *
   * Splitting chooser from pool is therefore not a convenience. Before this, `who` meant both at
   * once — `decisionCandidates` read `zoneKey(chooser, from)` — so the family could not be
   * expressed at all, and reading it with `who: 'target-player'` would have compiled a card that
   * works and does the wrong thing (D362), which is worse than the unread line.
   *
   * It does **not** widen what a player may see on its own. `canIdentify` decides that, and it
   * authorises reading a hidden card off the engine's own candidate list — the same list an
   * `auto:decide` answer is checked against — rather than off a second rule that could disagree
   * with it. That is the discipline scry already uses for a library.
   */
  /** Set by `scry` and `surveil` (D991): the keyword this question is, for "whenever you scry". */
  readonly keyword?: 'scry' | 'surveil';
  readonly fromSeat?: 'chooser' | 'target-player'
    /**
     * "That player reveals their hand. You choose a card from it" on a combat-damage trigger (D987):
     * the hand of the player the event hit, as `who: 'hit-player'` asks that player.
     */
    | 'hit-player';
  /**
   * For `library-top`: how many cards off the top the question is about. Ignored everywhere else.
   *
   * The cards not chosen stay on top in the order they were already in. That is scry as far as
   * this engine goes — the printed keyword also lets you reorder the ones you keep, which needs a
   * question whose answer is a sequence rather than a set, and no card in the pool turns on it.
   */
  readonly look?: number;
  /**
   * For `library-top`: the number looked at when it is not printed (D853), "the top X cards of your
   * library, where X is your devotion to blue" — counted live for the seat asked, in place of `look`.
   */
  readonly lookCount?: (state: GameState, seat: SeatIndex) => number;
  /**
   * For `library-top`: where the cards the chooser picks go. `'bottom'` by default (D452).
   *
   * Scry and surveil are the **same question** with two destinations (CR 701.18, CR 701.42): look
   * at the top N, and the ones you pick either go to the bottom of your library or into your
   * graveyard. The putting-away is part of the keyword rather than part of what the card does
   * afterwards — Preordain's own effect is the draw — so the engine does it, and this says which.
   *
   * It is a field rather than a second `DecisionZone` because everything else about the two is
   * identical: the candidates, the `min: 0` that makes keeping them all a legal answer, the "no
   * shuffle" rule, and the order the cards left behind stay in. A `'library-top-graveyard'` zone
   * would have duplicated all of that to change one line.
   *
   * **227 unread legal lines mention surveil, 120 of them on cards one line short** — and every
   * prologue those lines hang off was already read, so this one field is what they were waiting
   * for.
   */
  /**
   * `'top'` (D651) is "then put them back in any order": every card looked at is picked, and they go
   * back on top in the order picked — the first one picked is the new top card. Ponder.
   */
  /**
   * Offers cards this seat chose earlier in the same resolution (D1367). Every other question takes
   * them out, so "each player sacrifices" twice cannot name one creature twice. Doomsday's order is
   * of exactly the cards just chosen, so it has to see them.
   */
  readonly again?: true;
  readonly chosenGoTo?: 'bottom' | 'graveyard' | 'hand' | 'top'
    /** Onto the battlefield under the chooser's control (D973), tapped or not. */
    | 'battlefield' | 'battlefield-tapped'
    /**
     * "… onto the battlefield tapped and attacking" (D1518): left where they are by the answer, and
     * put attacking by the ability's own effect, which knows whom the attack trigger's creature is
     * attacking (`EffectContext.attacked`).
     */
    | 'battlefield-attacking'
    /** Manifested (D1524): face down as a 2/2, "manifest dread" (CR 701.62). See `manifestCard`. */
    | 'manifest';
  /**
   * For `library-top`: where the cards that were looked at and **not** picked go (D584).
   *
   * Absent, they stay on top in the order they were in, which is scry and surveil. Present, they
   * leave the top, which is the other thing a card does with the top of a library — "Look at the
   * top three cards of your library. Put one of them into your hand and the rest on the bottom of
   * your library in any order." Together with `chosenGoTo: 'hand'` that sentence is one question:
   * which card do you take.
   *
   * - `'bottom'` is "in any order", and the engine keeps the order they were already in. That is
   *   one of the orders the player could have chosen; choosing a different one needs a question
   *   whose answer is a sequence, which is the same thing `look` says scry does without.
   * - `'bottom-random'` is "in a random order", shuffled among themselves by the game's own RNG.
   * - `'graveyard'` is "and the rest into your graveyard".
   *
   * It counts the cards **looked at**, not the candidates: with a `filter` ("you may reveal a
   * creature card from among them") the cards that did not qualify were still looked at and still
   * go wherever the rest goes. See `pendingDecision.looked`.
   */
  readonly restGoTo?: 'bottom' | 'bottom-random' | 'graveyard';
  /**
   * For `library-top` with `chosenGoTo: 'hand'`: the picked card is **revealed** on its way there
   * — "you may reveal a creature card from among them and put it into your hand" (D584).
   *
   * The reveal is what lets the table check the card was one the filter allowed, so it is part of
   * the sentence and not decoration. The engine marks the card revealed in the hand it arrives
   * in, where it stays readable to every seat until it moves again; an unfiltered dig ("put one of
   * them into your hand") reveals nothing and does not set this.
   */
  readonly revealPicked?: true;
  /** Shown to whoever is choosing, in their own words: "Search your library for a creature card". */
  readonly prompt: string;
  /** Both default to 1, and both are clamped to what the zone actually holds. */
  readonly min?: number;
  readonly max?: number;
  /** Which cards in that zone qualify. Without one, any card in the zone does. */
  readonly filter?: (state: GameState, id: string, chooser: SeatIndex) => boolean;
  /**
   * "…with mana value X or less" (D686): Green Sun's Zenith, Chord of Calling. Only a card whose
   * printed mana value is at most the X the spell was cast with qualifies; the engine reads X off
   * the stack object as it asks.
   */
  readonly manaValueAtMostX?: true;
  /**
   * And that X is the one a "you may pay {X}" of the same resolution just paid (D2022, Taj-Nar
   * Swordsmith's "you may pay {X}. If you do, search your library for an Equipment card with mana
   * value X or less"): a triggered ability has no X of its own, so the engine reads the amount of
   * the latest number answer instead.
   */
  readonly xFromPaidAnswer?: true;
  /**
   * "…with mana value equal to 1 plus the sacrificed creature's mana value" (D1265): Birthing Pod.
   * Only a card whose printed mana value is exactly this much more than the permanent sacrificed to
   * pay for the spell or ability qualifies; the engine reads that off the stack object as it asks,
   * and with nothing recorded there no card does.
   */
  readonly manaValueSacrificedPlus?: number;
  /**
   * The same climb when the sacrifice is part of the effect (D1292): "you may sacrifice another
   * enchantment. If you do, search your library for a creature card with mana value equal to 1 plus
   * the sacrificed enchantment's mana value" (Enigmatic Incarnation, Vivien on the Hunt). Measured
   * from the first card an answer of this resolution named, the one about to be sacrificed; with
   * that answer empty, no card qualifies.
   */
  readonly climbFromFirstAnswer?: true;
  /**
   * Which cards the engine's own opponent picks, written by the card.
   *
   * The twin of `ChoiceDecisionSpec.best` and here for the same reason: only the card knows what
   * its question *means*. **Named `pick` rather than `best` deliberately**: two members of the
   * `DecisionSpec` union carrying a field of the same name and different signatures leaves
   * TypeScript unable to infer the parameters of *either* inside a spec literal, so sharing the
   * name would have put `state: GameState, chooser: SeatIndex` annotations on every existing
   * `best` in the pool to pay for one new field here. The bot has one standing answer per zone — bottom a land once you have
   * five, take the best card out of a library or a graveyard, give up the worst out of a hand —
   * and those answers are right for the questions they were written for.
   *
   * They are wrong for Delver of Secrets, which is the card that needed this. "Look at the top
   * card of your library. You may reveal that card" shares its zone with scry and means the
   * opposite: choosing the card is *revealing* it, so the scry rule — which chooses a card in
   * order to bottom it — would reveal exactly the cards Delver does not care about and hide the
   * instants it transforms on.
   *
   * Undefined falls back to the standing answer, which is why almost every card leaves it out. The
   * engine checks the returned ids against the question's own candidate list, so a hint that named
   * something else is ignored rather than becoming a refused action and a stopped table.
   */
  readonly pick?: (
    state: GameState, chooser: SeatIndex, candidates: readonly string[],
  ) => readonly string[] | undefined;
  /** Never set on this shape; the four are told apart by which of these is present. */
  readonly options?: never;
  readonly range?: never;
  readonly retargets?: never;
}

/**
 * A question whose answer is a **word**: a creature type, a colour, "tap" or "untap", yes or no.
 *
 * The other half of what printed cards ask, and the half this engine could not say until now.
 * Everything in `CardsDecisionSpec` is about objects in a zone, and "choose a creature type" names
 * no object at all — so a card that wanted one had to be left out of the pool rather than
 * approximated.
 *
 * One shape for all of them rather than a separate yes-or-no: "you may" is a choice between two
 * words, the table draws the same row of buttons either way, and a single mechanism is a single
 * place for the rules about it to live. A spec with fewer than two options is answered by the
 * engine rather than asked, for the same reason a discard of two cards from a hand of two is —
 * a prompt with one button is noise.
 */
export interface ChoiceDecisionSpec {
  /**
   * Who answers. Besides the shapes every question shares, `each-player-from-you` (D1361) is each
   * living player in turn order **starting with the controller**, a vote's order (CR 701.38a): the
   * player who votes later has seen the votes before theirs.
   */
  /**
   * Ask this question **only if** an earlier answer in the same resolution was this word (D450).
   *
   * The engine asks a resolution's questions in order and applies the answers at the end. Without
   * this, every question in the list is asked — so "you may search your library for a basic land
   * card" opened the library *before* the yes-or-no could be read, and a player who declined had
   * seen their library anyway. That is both a wrong reading and an information leak, and it is why
   * the compiler refused the whole family (D447, D448). **128 legal cards are one line short on it.**
   *
   * The word is matched against the **most recent earlier answer that carries one** — a
   * `ChoiceDecisionSpec` answer, since those are the only ones with an `option`. Most recent rather
   * than "the one before", because a question can expand into several plan entries (`each-opponent`
   * asks one per seat) and the index of "the one before" is then not a fact the card knows.
   *
   * A question that is skipped is **answered empty**, not dropped: the answers keep their positions,
   * so `chosenCards(c, 1)` still means the second question whether or not the first one ran. An
   * empty answer is what every other unasked question already produces — an eliminated seat, a
   * zone with nothing in it — so nothing downstream needed teaching.
   */
  /**
   * "Any player may …" (D1969): a question put to several players in turn, asked of each only while
   * no earlier player has answered it with this word, so the first who accepts is the one who does.
   */
  readonly askUntilChosen?: string;
  readonly askOnlyIfChosen?: string;
  readonly who: 'controller' | 'target-player' | 'each-player' | 'each-opponent'
  | 'hit-player' | 'acting-player' | 'referent-player' | 'target-or-its-controller' | 'an-opponent'
  | 'each-player-from-you'
  /** Each player the spell targets, in the order chosen (D2220): "Choose two target players. Each of them searches …". */
  | 'each-target-player';
  readonly prompt: string;
  /** The words, in the order the table shows them. The first is the default a bot falls back on. */
  readonly options: readonly string[];
  /**
   * The words worked out **when the question is asked**, in place of `options` (D641).
   *
   * "Choose a creature type" means any of several hundred. The table offers the ones that can
   * matter: the types on the chooser's own cards, then the types on any battlefield or graveyard,
   * which everybody can see. `options` is still the fallback for a reader with no state.
   */
  readonly optionsFor?: (state: GameState, chooser: SeatIndex) => readonly string[];
  /**
   * Asked only if this says so (D1096), the way `CardsDecisionSpec.askOnlyIf` is, and skipped the
   * same way: an empty answer, so the positions effects index by do not move. A gift's recipient
   * is asked only in a pod, and only when the gift was promised.
   */
  readonly askOnlyIf?: (state: GameState, controller: SeatIndex, source: string) => boolean;
  /** A step of the effect as this question is reached (D728). See `CardsDecisionSpec.onReach`. */
  readonly onReach?: (
    state: GameState, controller: SeatIndex, source: string, answers: readonly DecisionAnswer[],
  ) => GameState;
  /**
   * Which word the engine's own opponent picks, written by the card.
   *
   * It has to live here, because only the card knows what its words *mean*: "Vampire" is a
   * creature type to count on a battlefield and "white" is a colour to fear in a graveyard, and
   * nothing generic can tell those two lists apart without guessing. So the card answers its own
   * question the way a player would, from the board — which is the same rule the rest of the bot
   * follows: read a fact, do not carry a weight.
   *
   * Never shown to a person, and never consulted when a person is answering. Returning
   * `undefined` falls back to the first option, which is why the order of `options` is not
   * arbitrary.
   */
  readonly best?: (state: GameState, chooser: SeatIndex) => string | undefined;
  /**
   * A **mana cost the engine pays** when this word is the answer (CR 601.2h).
   *
   * The shape extort needed and the first optional cost in this engine that is paid *during* a
   * resolution rather than as something is cast or activated. "You may pay {W/B}. If you do, each
   * opponent loses 1 life" is one question with a price on one of its two answers, and the card
   * cannot pay it itself: paying means tapping lands, which is the engine's job — see `payFrom`.
   *
   * Two rules make it behave. The option is **not offered** when the seat cannot pay for it, which
   * is the same discipline `legalActions` keeps about every other play, and leaves a one-word
   * question that the engine answers without a prompt. And the payment happens **before the
   * effect**, so an effect that reads `chosenOption` is reading an answer that has already been
   * paid for.
   */
  readonly payIfChosen?: {
    readonly option: string;
    /** Mana, in the printed `{1}{R}` form. Omitted when the price is energy. */
    readonly cost?: string;
    /**
     * Energy instead of mana (CR 122), as a count of `{E}` (D451).
     *
     * `AbilityCost.energy` has priced an *activated* ability in energy since #180; this is the
     * same price on an **answer**, which is what the Kaladesh commons print: "Whenever ~ attacks,
     * you may pay {E}{E}. If you do, create a 1/1 colorless Servo artifact creature token."
     * **56 legal cards are one unread line short on it.**
     *
     * Energy and mana are different enough to be two fields rather than one string. Mana is paid
     * by tapping things, so only the engine can do it and the pool has to be read; energy is a
     * number on the seat, so paying is subtraction. Folding energy into the mana string would mean
     * `parseManaCost` growing a symbol that is not mana and every reader of a cost having to know
     * it. Exactly one of the two is set.
     */
    readonly energy?: number;
    /** Life instead (D989): "you may pay 2 life. If you do / When you do, …" (CR 119.4). */
    readonly life?: number;
  };
  /** Never set on this shape; the four are told apart by which of these is present. */
  readonly from?: never;
  readonly range?: never;
  readonly retargets?: never;
}

/**
 * A question whose answer is a **number**: "pay X life", "choose a number".
 *
 * The third and last shape of mid-resolution question, and the one this engine has been missing
 * since it learned to ask the other two. A card is not an answer and neither is a word: Toxic
 * Deluge's whole card is a number chosen *as it resolves*, bounded by the life its caster can
 * actually pay, and spent before anything else happens.
 *
 * It is not an X cost, which is the distinction worth being careful about. X is chosen as a spell
 * is **cast**, it is part of what gets countered, and an opponent sees it before deciding whether
 * to respond. A number chosen on resolution is chosen *after* every response, from a board that
 * may have changed — which is exactly why a player would rather have it that way, and why this
 * cannot be folded into `xMax`.
 *
 * **The card decides the range**, because only the card knows what the number means. Toxic Deluge
 * asks for nought up to the smaller of "life you can survive paying" and "the biggest toughness on
 * the board", since -9/-9 and -4/-4 kill exactly the same creatures when nothing has five
 * toughness — and a question offering forty answers where six matter is a worse question, not a
 * more honest one. The range is computed when the question is asked, so it reads the board as it
 * is at that moment rather than as it was when the spell was cast.
 */
export interface NumberDecisionSpec {
  /**
   * Ask this question **only if** an earlier answer in the same resolution was this word (D450).
   *
   * The engine asks a resolution's questions in order and applies the answers at the end. Without
   * this, every question in the list is asked — so "you may search your library for a basic land
   * card" opened the library *before* the yes-or-no could be read, and a player who declined had
   * seen their library anyway. That is both a wrong reading and an information leak, and it is why
   * the compiler refused the whole family (D447, D448). **128 legal cards are one line short on it.**
   *
   * The word is matched against the **most recent earlier answer that carries one** — a
   * `ChoiceDecisionSpec` answer, since those are the only ones with an `option`. Most recent rather
   * than "the one before", because a question can expand into several plan entries (`each-opponent`
   * asks one per seat) and the index of "the one before" is then not a fact the card knows.
   *
   * A question that is skipped is **answered empty**, not dropped: the answers keep their positions,
   * so `chosenCards(c, 1)` still means the second question whether or not the first one ran. An
   * empty answer is what every other unasked question already produces — an eliminated seat, a
   * zone with nothing in it — so nothing downstream needed teaching.
   */
  readonly askOnlyIfChosen?: string;
  readonly who: 'controller' | 'target-player' | 'each-player' | 'each-opponent'
  | 'hit-player' | 'acting-player' | 'referent-player' | 'target-or-its-controller' | 'an-opponent';
  readonly prompt: string;
  /** The numbers on offer, inclusive, read off the board when the question is asked. */
  readonly range: (state: GameState, chooser: SeatIndex) => { readonly min: number; readonly max: number };
  /**
   * Which number the engine's own opponent picks, written by the card — the same hook, and for the
   * same reason, as `ChoiceDecisionSpec.best`: only the card knows what its number *buys*. Out of
   * range or absent falls back to the bottom of the range, which is the answer that does least.
   */
  readonly best?: (state: GameState, chooser: SeatIndex) => number | undefined;
  /**
   * The number is **X in a mana cost the engine pays** (D1379): "you may pay {X}. If you do, …".
   * The range offered stops at the most the seat can pay, counting `alsoDue` beside it (a fixed
   * part, "{X}{R}", paid by the yes-or-no before it), and the engine pays `perX` generic mana for
   * each one before the effect runs, as it pays `ChoiceDecisionSpec.payIfChosen`.
   */
  readonly payX?: { readonly perX: number; readonly alsoDue?: string; /** D2122: a mana cost paid once per unit in place of `perX` generic ("{1}{W} any number of times"). */ readonly perUnit?: string };
  /** Never set on this shape; the four are told apart by which of these is present. */
  readonly from?: never;
  readonly options?: never;
  readonly retargets?: never;
}

/**
 * A question whose answer is a **target**: "you may choose new targets for the copy".
 *
 * The fourth and last shape, and the only one about an object that is not the card asking. Every
 * printed copy effect — Twincast, Reverberate, Fork, Strionic Resonator, Lithoform Engine — ends
 * with that clause, and until this existed the engine had to leave it off: the copy kept whatever
 * the original chose, which is a strictly worse card and was asserted as a limitation rather than
 * fixed.
 *
 * It cannot be a cast-time target, which is the distinction that makes this a shape of its own.
 * Swerve and Willbender *do* choose where a spell is going as they are cast, and they are
 * different cards for it: both targets are announced on the stack and both can be answered. A copy
 * effect chooses after every response, from the board as it ended up — a creature that arrived
 * since is a legal new target, and one that died is not.
 *
 * **The question is asked about the object being copied, not about the copy**, which is the one
 * design decision here worth writing down. A copy's characteristics are the original's (CR 707.2),
 * so its legal targets are the same set, and asking before the copy exists means the answer can
 * simply be handed to `copySpellOnStack` — rather than making a copy aimed at the old target and
 * re-aiming it, which is two states where one will do.
 *
 * Only an object with a **single** target is offered the question, which is the same restriction
 * `soleTargetSpecOf` puts on Swerve and Willbender and for a sharper reason here: the rules copy a
 * divided quantity as it was divided (CR 706.10c), so a re-aimed Arc Lightning would need its
 * three points re-divided as well, and "choose new targets" is not permission to re-divide. An
 * object with no targets, with several, or with only one legal target to choose is not asked.
 */
export interface TargetDecisionSpec {
  /**
   * Asked only after an earlier answer (D725): Chain Lightning's new target for the copy is asked
   * only of a player who paid for one. See `CardsDecisionSpec.askOnlyIfChosen`.
   */
  readonly askOnlyIfChosen?: string;
  /**
   * `target-or-its-controller` (D725): Chain Lightning's "that player or that permanent's
   * controller", the player the spell's first target was or the controller of the permanent it was.
   */
  readonly who: 'controller' | 'target-or-its-controller';
  readonly prompt: string;
  /**
   * Which object on the stack this question is about, read off the resolution that is asking.
   *
   * Twincast and the Resonator both answer `object.targets[0]?.id`: the spell or ability they were
   * pointed at. An object that has left the stack by now means no question — the copy effect has
   * nothing to copy, and the resolution says so on its own terms.
   */
  readonly retargets: (state: GameState, object: StackObjectLike) => string | undefined;
  /**
   * Whether declining is an answer. Every printed card that asks this says "you **may**", so this
   * is set everywhere today — but a card that must re-aim would be a different card and the field
   * says which this is.
   */
  readonly optional?: true;
  /** Never set on this shape; the four are told apart by which of these is present. */
  readonly from?: never;
  readonly options?: never;
  readonly range?: never;
}

/**
 * What a `TargetDecisionSpec` needs off a stack object, which is its id and what it is aimed at.
 *
 * Narrower than `StackObject` on purpose: this module is below `turnTypes.ts` in the import order,
 * and a spec that asked for the whole object would drag the stack's shape into the script API for
 * the sake of two fields.
 */
export interface StackObjectLike {
  readonly id: string;
  readonly controller: SeatIndex;
  readonly targets: readonly { readonly kind: string; readonly id?: string }[];
}

/**
 * A question whose answer is a set of **permanents and players**: proliferate's (CR 701.27a).
 *
 * The fifth shape, and the first whose candidates are not all cards. Every other question here is
 * about objects in a zone — a hand, a graveyard, the top of a library — and a *player* is not in a
 * zone at all. Poison and energy counters live on a seat, so "choose any number of permanents
 * and/or players with counters on them" could not be asked with the four shapes that existed; the
 * nearest approximation, asking only about permanents, would have left the keyword unable to do the
 * thing it is famous for.
 *
 * So the candidate list is mixed: an instance id is a permanent, and `seat:N` is the player at that
 * seat. The engine computes it — **everything with at least one counter already on it**, which is
 * the rule and is also what makes the question answerable without the chooser hunting the board.
 *
 * The scope is `permanents`, which is narrower than it reads and is the rule: a suspended card in
 * exile carries time counters and is **not** a permanent, so it is not a legal choice. That is why
 * proliferate does not accelerate a suspended spell in paper either.
 */
export interface CountersDecisionSpec {
  /**
   * Asked only if an earlier answer was this word (D1918): "you may pay {2}. If you do,
   * proliferate" (Tainted Observer), the proliferate question held behind the "may" as a search
   * is. See `CardsDecisionSpec.askOnlyIfChosen`.
   */
  readonly askOnlyIfChosen?: string;
  readonly who: 'controller';
  readonly prompt: string;
  /** The discriminator. The shapes are told apart by which of these fields is present. */
  readonly counters: true;
  /**
   * May choose what an earlier question of the same resolution chose (D2164): the second and third
   * of "proliferate twice", which choose among the same permanents and players again. See
   * `CardsDecisionSpec.again`.
   */
  readonly again?: true;
  /** Both default to "any number", which is what the keyword says: 0 to everything. */
  readonly min?: number;
  readonly max?: number;
  /** Never set on this shape. */
  readonly from?: never;
  readonly options?: never;
  readonly range?: never;
  readonly retargets?: never;
}

export type DecisionSpec =
  | CardsDecisionSpec | ChoiceDecisionSpec | NumberDecisionSpec | TargetDecisionSpec
  | CountersDecisionSpec;

/**
 * A question, or a **card that works out its question when it is asked** (CR 702.24b).
 *
 * Four of the five shapes are facts about the card: the words of a modal choice, the zone a search
 * reads, how many to sacrifice. Cumulative upkeep is not. Its price is "its upkeep cost for each age
 * counter on it", and the counter goes on as the ability resolves — so the cost, the words on the
 * buttons and the prompt are all facts about *this* resolution, and a static spec cannot hold any of
 * them.
 *
 * `NumberDecisionSpec.range` had already met half of this problem and solved it the same way: a
 * function, evaluated when the question is put. This widens that from one field to the whole spec,
 * which is cheaper than it sounds — **every** reader of a card's questions goes through
 * `decisionSpecsFor`, so the thunk is resolved in one place and nothing downstream knows it existed.
 *
 * The function must be **pure** and must read only things that cannot change between the question
 * being asked and the answer being applied: the engine resolves it more than once (to plan the
 * questions, to ask one, to pay for the answer) and the three must agree. An age counter put on by
 * `beforeDecisions` is safe, because that runs before any of them.
 *
 * `at` (D1195) is the resolution's own context — its controller, targets and X — for a question whose
 * size is a count: "Target player discards a card for each Swamp you control", "Target player
 * discards X cards". The engine always passes it; it is optional so the older two-argument functions
 * still type.
 */
export type DecisionSpecOf = DecisionSpec
  | ((state: GameState, source: string, at?: EffectContext) => DecisionSpec);

/** Whether a question is the kind whose answer is a word. Narrows for TypeScript as well. */
export const isChoiceDecision = (spec: DecisionSpec): spec is ChoiceDecisionSpec =>
  spec.options !== undefined;

/** Whether a question is the kind whose answer is a set of cards: the one with a zone. */
export const isCardsDecision = (spec: DecisionSpec): spec is CardsDecisionSpec =>
  spec.from !== undefined;

/** Whether a question is the kind whose answer is a number. */
export const isNumberDecision = (spec: DecisionSpec): spec is NumberDecisionSpec =>
  spec.range !== undefined;

/** Whether a question is proliferate's: a set of permanents and players carrying counters. */
export const isCountersDecision = (spec: DecisionSpec): spec is CountersDecisionSpec =>
  (spec as CountersDecisionSpec).counters === true;

/** Whether a question is the kind whose answer is a target for something else on the stack. */
export const isTargetDecision = (spec: DecisionSpec): spec is TargetDecisionSpec =>
  spec.retargets !== undefined;

/**
 * A yes-or-no question asked of the board, for an intervening-if clause. See `TriggerDef.condition`.
 *
 * The same context an effect gets, so that the condition and the effect read the same board the
 * same way — a condition that answered from a narrower view than its effect could say yes to
 * something the effect then cannot do.
 */
export type ConditionFn = (ctx: Parameters<EffectFn>[0]) => boolean;

export interface TriggerDef {
  readonly on: TriggerEvent;
  readonly description: string;
  /**
   * Revealed from the opening hand (D1907): "You may reveal this card from your opening hand. If you
   * do, at the beginning of the first upkeep, …" (the Chancellors, Providence, Sphinx of Foresight).
   * Always `delayed`: the game's start schedules it, once, for the first upkeep of the game or for
   * its owner's first, and it fires with the card still in the hand.
   */
  readonly openingReveal?: 'first-upkeep' | 'your-first-upkeep';
  /**
   * This ability is **scheduled** rather than watched for: a delayed trigger (CR 603.7).
   *
   * `on` still says *when* — a step, which is the only shape a printed delayed trigger takes
   * ("at end of combat", "at the beginning of the next end step") — but the ordinary event path
   * never fires it. Something else creates it with `scheduleDelayed`, and the step it names drains
   * it exactly once. Without this flag a step trigger fires every turn for as long as its
   * permanent is on the battlefield, which is a different card entirely.
   */
  readonly delayed?: true;
  /**
   * A trigger put on the stack as a spell is cast with this permanent's mana (D729): Path of
   * Ancestry's "When that mana is spent to cast a creature spell that shares a creature type with
   * your commander, scry 1". Always `delayed` too, so no event fires it; the cast does, when the
   * payment tapped this permanent and the spell is a creature sharing a type with a commander of
   * its caster. Mana tapped by hand and left floating has lost its source, and does not trigger it.
   */
  readonly whenManaSpent?: 'creature-sharing-commander-type';
  /**
   * "This ability triggers only once each turn." — the printed restriction, and **143 legal corpus
   * printings across 140 cards carry it** (8 of those cards were one line away on nothing else; the
   * rest are blocked by a second reader too). Measured by compiling rather than by matching clauses — see D532 in
   * `claude/decisions-log.md` for why the two numbers differ by 4.9x.
   *
   * **Enforced where the ability *triggers*, not where it resolves**, which is what the sentence
   * says and not a detail. A gate on resolution would let two copies of the ability go on the
   * stack, let an opponent respond to both, and then silently do nothing on the second — a Morbid
   * Opportunist whose controller sacrifices three creatures would show three triggers and draw one
   * card. The restriction is spent in `fireTrigger`, before the ability is put on the stack, so the
   * second event in a turn produces no trigger at all.
   *
   * Spent even when the ability never reaches the stack for want of a legal target (CR 603.3d):
   * it triggered, and the rule is about triggering. The alternative reading — "it only counts if it
   * resolved" — is the one that would let a player dodge the restriction by emptying the board of
   * targets, which no printing allows.
   *
   * Declarative rather than a `condition`, for the reason `AbilityDef.onceEachTurn` is declarative:
   * a condition is handed the context and not the ability index, so it could not tell which of a
   * card's triggers it guards, and the engine has to *record* the firing, which only something that
   * knows the restriction exists can do. Recorded onto `CardInstance.abilityUsedTurn` under
   * `triggerFireKey`, whose `t:` namespace is what keeps it from colliding with an activated
   * ability's record at the same index.
   *
   * A printed ability the compiler splits into several `TriggerDef`s — one shape, several events —
   * **refuses this restriction rather than carrying it**, because each `TriggerDef` gets its own
   * index and so its own record, and one printed ability that fired once per event kind would be a
   * different card. No corpus printing is affected today (of the 140 legal cards whose restricted
   * line this compiler reads at all, 11 emit one event and none emit several), so the refusal costs
   * nothing measurable and is the reading that is right by construction (D487).
   *
   * D2121 carries it instead (Moonstone Harbinger, "Whenever you gain or lose life during your
   * turn, … This ability triggers only once each turn."): each `TriggerDef` after the first of the
   * printed ability says how many places back the first is, in `onceEachTurnWith`, and all of them
   * record under the first's key, so the ability fires once a turn whichever event comes first.
   */
  readonly onceEachTurn?: true;
  /** D2121: how many triggers back this printed ability's first `TriggerDef` is; see `onceEachTurn`. */
  readonly onceEachTurnWith?: number;
  /**
   * A trigger a resolution creates for the rest of the turn (D2035, CR 603.7): Massacre Girl's
   * "Whenever a creature dies this turn, each creature other than Massacre Girl gets -1/-1 until end
   * of turn". It is watched only while `GameState.turnWatches` holds this key for this card in the
   * current turn, from wherever the card now is, and never otherwise.
   */
  readonly thisTurnKey?: string;
  /**
   * The ability works **only while its card is in its owner's graveyard** (D632, CR 113.6k):
   * "At the beginning of your upkeep, you may return this card from your graveyard to the
   * battlefield", "Whenever you cast a multicolored spell, you may pay {1}. If you do, return ~ from
   * your graveyard to your hand". `raise` offers events to graveyard cards for these triggers only,
   * and never to these triggers while the card is anywhere else.
   */
  readonly inGraveyard?: true;
  /**
   * Eminence (D1260): "… if ~ is in the command zone or on the battlefield, …" (Edgar Markov, The
   * Ur-Dragon, Arahbo, Inalla). The trigger works from the battlefield as any other does, and `raise`
   * also offers events to a commander in its command zone for these triggers.
   */
  readonly inCommandZone?: true;
  /**
   * The intervening-if clause: "**if** that creature's power is greater than this creature's, put
   * a +1/+1 counter on it" (CR 603.4).
   *
   * Not a filter on the event, and the difference is the whole rule. A condition here is checked
   * twice — once when the trigger would go on the stack, and again as it resolves — and if it is
   * false either time the ability does nothing at all. So an evolve trigger whose creature was
   * killed in response does not put a counter on, and a trigger that would not have fired is
   * never put on the stack for an opponent to respond to.
   *
   * It is given the same context an effect is, which is what makes it able to answer the question
   * at all: `ctx.subject` is the creature the event was about, and `ctx.source` is the card
   * asking. A condition must not change the game — it is asked, not run.
   */
  readonly condition?: ConditionFn;
  /**
   * A **modal** triggered ability (D757): "When ~ enters, choose one — • … • …" (CR 700.2b). The
   * mode is chosen as the ability is put on the stack, before its targets, and the ability then
   * has that mode's targets, questions and effect (`abilityOrTrigger` builds the reading). Only
   * "choose one": `effect` is unused and the trigger's own `targets` and `decisions` are absent.
   */
  readonly modal?: ModalDef;
  readonly targets?: readonly TargetSpec[];
  /** Questions asked while it resolves. See `DecisionSpec`. */
  readonly decisions?: readonly DecisionSpecOf[];
  /** What it does before those questions are asked. See `CardScript.beforeDecisions`. */
  readonly beforeDecisions?: EffectFn;
  readonly effect: EffectFn;
}

export interface AbilityCost {
  /** Mana part, in the printed `{1}{R}` form. */
  readonly mana?: string;
  /**
   * Commander ninjutsu (D1346, CR 702.49d): the ninjutsu ability is also activated from the command
   * zone, by its owner, while the card is their commander there.
   */
  readonly alsoFromCommandZone?: true;
  /** The `{T}` symbol: requires the permanent to be untapped and not summoning sick. */
  readonly tap?: boolean;
  /**
   * The `{Q}` symbol (D627), the untap symbol: requires the permanent to be **tapped**, and untaps
   * it as the cost is paid (CR 107.6). A creature's `{Q}` ability needs it to have been under your
   * control since your turn began, exactly as `{T}` does (CR 302.6).
   */
  readonly untap?: true;
  readonly sacrificeSelf?: boolean;
  /**
   * "Sacrifice a creature:" — the player picks which, and it is gone before the ability is on the
   * stack. A **cost**, not a target: it cannot be responded to, and an opponent cannot save the
   * creature in reply. Modelling it as a target would be close enough to look right and wrong
   * exactly where it matters.
   */
  readonly sacrifice?: 'creature' | 'another-creature' | 'artifact' | 'artifact-or-creature'
    /*
      The wider kinds (D609): "Sacrifice a land", "… an artifact or land", "… a token", "… a
      permanent", "… a nontoken permanent", "… an enchantment", "… another artifact", "… another
      creature or artifact". `sacrificeOptions` answers each off the live characteristics; the bot
      offers only creatures and spent artifacts as fodder, so it leaves the rest to a person.
    */
    | 'land' | 'artifact-or-land' | 'another-artifact-or-land' | 'token' | 'permanent'
    | 'nontoken-permanent' | 'enchantment' | 'another-artifact' | 'another-creature-or-artifact'
    // "Sacrifice ten nonland permanents" (D732, Bolas's Citadel).
    | 'nonland-permanent'
    // "Sacrifice a nontoken creature", "… a nontoken artifact", "… a noncreature artifact" (D1343).
    | 'nontoken-creature' | 'nontoken-artifact' | 'noncreature-artifact'
    // D1932: any permanent other than the source, narrowed by `sacrificeDescribed`.
    | 'another-permanent'
    // "Sacrifice an artifact, enchantment, or token" (D1471): bargain's cost.
    | 'artifact-enchantment-or-token'
    // "Sacrifice another creature or a Treasure" (D1822, Skullport Merchant).
    | 'another-creature-or-treasure'
    // "As an additional cost to cast this spell, sacrifice a creature or enchantment" (D1837, Final Flare).
    | 'creature-or-enchantment';
  /**
   * How many `sacrifice` asks for (D732): "Sacrifice two creatures", "Sacrifice three Foods".
   * Absent for one. The player chooses them all, sent as `sacrifices` on the activation.
   */
  readonly sacrificeCount?: number;
  /**
   * "Sacrifice X artifacts" (D1622): Chatterfang, Krav, Grim Hireling, Springjack Pasture, Ruthless
   * Technomancer. As many of `sacrifice` as the X announced with the activation (`ActivateAction.x`),
   * sent as `sacrifices`; the X is the ability's X, so "draw X cards" reads it. Zero is a legal X.
   */
  readonly sacrificeX?: true;
  /**
   * The permanent `sacrifice` names is **exiled** rather than sacrificed (D1398): Food Chain's
   * "Exile a creature you control:", City of Shadows. Chosen exactly as a sacrifice is, from the
   * same options, but it does not die: no death trigger sees it and nothing that stops a sacrifice
   * stops it. `producesPerSacrificed` reads it as it left, as for a sacrifice.
   */
  readonly exileInsteadOfSacrifice?: true;
  /**
   * Narrows `sacrifice` to permanents with **one of** these subtypes: "Sacrifice another Vampire
   * or Zombie" (D578).
   *
   * A narrowing of the field above rather than a fifth member of it, because the subtype is a
   * parameter — sixty creature types and one rule, which is D57's point about an enum of them.
   * Read off `characteristicsOf`, so a changeling counts and a creature that lost its types does
   * not.
   *
   * Paired with `'another-creature'` on the one card that uses it, and that pairing is exact for
   * what is printed rather than a near miss: the card says "another Vampire or Zombie", not
   * "creature", and the corpus has **no** noncreature card with either subtype (measured, D578).
   * A kindred Zombie enchantment would be the card that needs a permanent-wide member.
   */
  readonly sacrificeSubtypes?: readonly string[];
  /**
   * Narrows `sacrifice` to permanents of one of these colours (D686): Natural Order's "sacrifice a
   * green creature". Read live off `characteristicsOf`, as the subtypes are.
   */
  readonly sacrificeColours?: readonly Color[];
  /**
   * D1932: any other description the permanent reader reads, on a `permanent` or `another-permanent`
   * sacrifice: "Sacrifice another creature or enchantment" (Bastion of Remembrance's kin), "… an
   * artifact creature", "… a creature with defender" (Portcullis Vine), "… another nontoken
   * creature". `words` is the printed description, for the prompt and a refusal.
   */
  readonly sacrificeDescribed?: { readonly words: string; readonly matches: (state: GameState, id: string) => boolean };
  /**
   * `'artifact'` is the fourth member and the first that is not about creatures at all.
   *
   * Worth its own note because of what it eats in this pool: there are Equipment, mana rocks, a
   * Chalice, a Bonesplitter and a Mind Stone, and until now no cost could spend any of them. An
   * artifact **creature** satisfies it too, which is the rule rather than a convenience — a card
   * that is both is both, and `characteristicsOf` is where that is decided rather than the printed
   * type line.
   */
  /**
   * "Pay 1 life:" — life as part of the cost rather than as something the ability does.
   *
   * The difference is not cosmetic. A cost is paid as the ability is activated and cannot be
   * responded to, and an ability whose cost you cannot pay is never offered at all — so a player
   * on one life is not shown a Mana Confluence's mana, where "it deals 1 damage to you" on a City
   * of Brass would happily take them to zero. That is the printed difference between those two
   * cards, and it is the reason both of them are in the pool.
   */
  readonly life?: number;
  /**
   * "Pay life equal to the number of colors in your commanders' color identity" (D702, War Room):
   * life on top of `life`, counted as the ability is activated. See `abilityLifeCost`.
   */
  readonly lifePerIdentityColour?: true;
  /**
   * A planeswalker's loyalty cost: `+1`, `0`, `-3`. Paid by adding or removing loyalty counters
   * as the ability is activated (CR 606.2), which is why a minus ability cannot be used without
   * the loyalty to pay for it — and why using one is how a planeswalker runs out.
   *
   * Sorcery speed and once per turn per planeswalker are implied by the cost existing, rather
   * than asked for separately: every loyalty ability in the game has both restrictions.
   */
  readonly loyalty?: number;
  /**
   * "Discard this card:" — the card itself is the cost, which is what makes cycling work.
   *
   * It carries its own restrictions, the way `loyalty` does: an ability that discards the card to
   * pay for it is used **from the hand**, and nowhere else. Nothing in Magic discards itself from
   * the battlefield to pay for something, and a script that had to say "from hand" separately
   * would be one more thing to forget. The card is in the graveyard by the time the ability
   * resolves (CR 702.29a), which is why the ability's effect must not read its own source.
   */
  readonly discardSelf?: boolean;
  /**
   * "Exile ~ from your hand:" (D1404, Simian and Elvish Spirit Guide): the card itself, exiled from
   * the hand as the cost is paid. Used from the hand, as `discardSelf` is, and not a discard: no
   * "whenever you discard" sees it and it goes to exile, not the graveyard.
   */
  readonly exileSelfFromHand?: true;
  /** "Reveal ~ from your hand" (D1992, forecast): used from the hand, and the card stays there. */
  readonly revealSelfFromHand?: true;
  /** "Tap enchanted creature", "Tap enchanted land" (D1993): the permanent this Aura is attached to, untapped. */
  readonly tapAttached?: true;
  /**
   * "Put a card from your hand on top of your library" (D1994): `discardACard`'s choice, with the card
   * going to the top of its owner's library instead of a graveyard, so it is not a discard.
   */
  readonly handToTop?: true;
  /**
   * "Discard a card:" — a card out of the hand as part of the cost, chosen by whoever is paying
   * (D579). Sunscourge Champion's eternalize is "{2}{W}{W}, Discard a card".
   *
   * `discardSelf`'s neighbour and not the same thing: that one spends the card the ability is
   * printed on, this one spends any **other** card in the hand. Chosen as the ability is
   * activated and gone before it is on the stack, so it travels on the action as `discarded` and
   * its candidates on the play as `discardOptions` — the arrangement a sacrifice cost already
   * has, for the same reason. An ability with this cost is not offered to an empty hand.
   *
   * It is a real discard: the card goes to its owner's graveyard through `relocate`, so madness
   * may take it and "whenever you discard a card" sees it.
   */
  readonly discardACard?: true;
  /**
   * "Discard your hand" as a cost (D1331): Lion's Eye Diamond, Bomat Courier. Every card in hand,
   * nothing chosen, paid with the rest of the cost; an empty hand pays it. Never the auto-payer's.
   */
  readonly discardHand?: true;
  /**
   * "Discard two cards" (D1330): with `discardACard`, how many, all chosen by the player and sent as
   * `ActivateAction.discards`. Absent is one.
   */
  readonly discardCount?: number;
  /**
   * "Discard a creature card", "Discard a land card" (D614): narrows `discardACard` to cards whose
   * printed type line passes `matches`. The player still chooses which.
   */
  readonly discardKind?: {
    readonly words: string; readonly matches: (typeLine: string) => boolean;
    /** Grandeur (D1991): only a card with this name, "another card named ~". */
    readonly named?: string;
  };
  /**
   * "Discard a card at random" (D614): one card of the hand, other than the source, chosen by the
   * game's own generator as the cost is paid. Nobody chooses, so nothing travels on the action.
   */
  readonly discardAtRandom?: true;
  /** "Return ~ to its owner's hand" as a cost (D615): the source goes back to its owner's hand. */
  readonly returnSelf?: true;
  /**
   * "Return a land you control to its owner's hand", "Return two Islands you control …", "Return an
   * Elf you control …" (D615) — permanents of yours returned as the cost, chosen by the engine with
   * `bouncePlan`: tapped ones first, since tapping a land for mana and then returning it is legal
   * and is the point of Quirion Ranger, then the cheapest. Never the source.
   */
  readonly returnToHand?: {
    readonly count: number;
    /** `permanent` (D2013): Disappearing Act's "return a permanent you control", any of them. */
    readonly kind: 'land' | 'artifact' | 'creature' | 'enchantment' | 'permanent';
    readonly subtype?: string;
    /** A basic one (D1329): the Borderposts' "return a basic land you control". */
    readonly basic?: true;
    /** A tapped one (D1481): web-slinging's "return a tapped creature you control". */
    readonly tapped?: true;
    /** An unblocked attacker (D1482): sneak's "return an unblocked attacker you control". */
    readonly unblockedAttacker?: true;
  };
  /**
   * "Exile this card from your graveyard:" — embalm's cost, and the second time the card itself is
   * what you are paying with (CR 702.89a, CR 702.100a).
   *
   * `discardSelf` one zone along in the other direction: cycling spends a card out of your hand,
   * this spends one out of your graveyard, and both are paid as the ability is activated rather
   * than when it resolves. Paying it at activation is the whole point and not a detail — embalm
   * exiles the card as a **cost**, so the same Sacred Cat cannot be embalmed twice by activating
   * it again while the first ability is still on the stack. An effect that exiled on resolution
   * would be two Cats for the price of one.
   *
   * Unlike `discardSelf`, the effect here *is* expected to read its own source: the card sits in
   * exile with its instance intact, which is what `copyAsToken` copies. It is paired with
   * `fromGraveyard`, which is what says the ability is activated from there at all — this field
   * says what the cost spends, not where the ability is used from.
   */
  readonly exileSelf?: boolean;
  /**
   * "Return an unblocked attacker you control to hand:" — ninjutsu's cost (CR 702.49a).
   *
   * The first cost in this engine paid with a permanent that is **not** destroyed: a sacrifice
   * puts a creature in a graveyard and this puts one back in a hand, which is a very different
   * trade — the creature that got through is the one you keep, and the card you were holding is
   * the one that replaces it mid-combat.
   *
   * It also makes the ability the first one in this pool activated **from the hand without
   * spending the card**: cycling and madness discard it, embalm exiles it from the graveyard, and
   * the ninja is simply put onto the battlefield instead. So the zone this ability is used from is
   * the hand, and the card is still there when the effect runs.
   *
   * Which attacker goes back is a choice, so it travels on the action as `returned` and the
   * candidates travel on the play as `returnOptions`, exactly as a sacrifice cost's do. The engine
   * recomputes and re-checks the list rather than trusting it, for the same reason.
   *
   * The timing is a fact about the cost rather than about the ability: an unblocked attacker only
   * exists once blockers have been declared, so an ability with this cost is offered in the
   * declare-blockers step after the defending player has finished declaring and not before.
   */
  readonly returnsUnblockedAttacker?: true;
  /**
   * "Crew N" — tap any number of untapped creatures you control with total power N or greater
   * (CR 702.122a).
   *
   * The third kind of cost in this engine that is not mana, after the sacrifice and the life, and
   * the second that is paid by tapping somebody else's permanent — convoke was the first. What it
   * is *not* is a tap cost on the Vehicle: the Vehicle stays untapped, which is the whole point,
   * because it is about to attack.
   *
   * Two rules travel with it rather than being asked for separately. Summoning sickness does not
   * stop a creature crewing, because tapping it is a cost being paid and not an ability it is
   * activating (CR 302.6 is about {T} abilities and attacking). And **any number** means the count
   * is the engine's to choose, like convoke's: see `crewPlan`.
   */
  /**
   * "Remove a +1/+1 counter from this permanent:" — a counter as the cost, not as the effect.
   *
   * The fifth cost here that is not mana, and the first paid out of the permanent's own counters.
   * The difference from an effect that removes one is the difference every cost in this list has:
   * it is paid as the ability is activated, it cannot be responded to, and an ability whose cost
   * cannot be paid is never offered — so a Walking Ballista with no counters left shows no damage
   * ability rather than one that would be refused.
   *
   * It is also what makes the last counter work the way the card does. The counter is gone before
   * the ability is on the stack, so a Ballista that removes its last one is a 0/0 that dies to a
   * state-based action while its own damage is still waiting to resolve — and the damage is dealt
   * anyway, because the ability no longer needs its source (CR 608.2). A loyalty cost is the same
   * shape and already worked this way: see `loyalty`.
   */
  readonly removeCounter?: { readonly counter: string; readonly amount: number };
  /**
   * "Remove X storage counters from ~" and "Remove any number of charge counters from ~" (D1307): the
   * storage lands, the mana batteries, Brain in a Jar, Infused Arrows. As many counters of this kind
   * as the X announced with the activation (`ActivateAction.x`), never more than the source has, taken
   * off as the cost is paid. The X is the ability's X, so "Scry X" reads it, and a cost that also has
   * {X} in its mana (Talon of Pain) pays the same X twice, as the card says.
   */
  readonly removeXCounters?: string;
  /**
   * "Remove a +1/+1 counter from a creature you control" (D1849, Ghave, Sage of Fables, Zameck
   * Guildmage): one counter of the kind off one permanent its activator controls, of `scope`
   * ("another" leaves the source out). The activator names it (`AutoActivateAction.counterFrom`);
   * otherwise the one with the most of that kind (`counterCostSources`). Not offered while none has one.
   */
  readonly removeCounterFromYours?: {
    /**
     * The kind. D1930: `*` is "a counter" of any kind (O'aka, Traveling Merchant), and kinds joined
     * by `|` are "a +1/+1 counter or a charge counter" (Ion Storm).
     */
    readonly counter: string;
    readonly scope: 'creature' | 'another-creature' | 'permanent' | 'another-permanent' | 'nonland-permanent' | 'artifact' | 'typed';
    /** With `typed` (D1930): "an artifact, creature, land, or planeswalker you control" (Soul Diviner). */
    readonly types?: readonly string[];
    /**
     * D1930: "Remove three counters from among creatures you control" (Tayam, Luminous Enigma), "two
     * +1/+1 counters from among creatures you control" (Novijen Sages): this many in all, from one
     * permanent or spread over several. Absent is one.
     */
    readonly amount?: number;
  };
  /**
   * "Put a -1/-1 counter on ~:" (D879, Devoted Druid): counters put on the source as the cost is paid,
   * before the ability is on the stack, so a Druid that dies of it still untaps itself (CR 602.2).
   * Always payable.
   */
  readonly putCounter?: { readonly counter: string; readonly amount: number };
  /**
   * "Reveal a blue card in your hand" (D1328): a morph cost (Dragon's Eye Savants, Horde Ambusher,
   * Watcher of the Roost). Payable only with a card of that colour in hand. Revealing spends nothing,
   * so the engine shows one of them and the turn-up goes ahead.
   */
  readonly revealColour?: Color;
  /**
   * "Pay {E}{E}:" — energy, which is a counter on the **player** rather than on a permanent
   * (CR 122.1, CR 107.17).
   *
   * The sixth cost here that is not mana, and the first paid out of something the seat owns that
   * is neither its life nor its cards. Energy is unlike every other resource this engine has in
   * one way that matters: it **does not empty**. Mana drains at the end of a step, life is a
   * number you are trying to keep, cards in a graveyard are a pile that only grows — energy is
   * saved up deliberately over several turns and then spent all at once, which makes it the first
   * resource in this pool with a *plan* attached to it.
   *
   * Stored in `Seat.counters` under the key `energy`, which that field was always for ("arbitrary
   * named counters (energy, experience, rad, tickets, ...)") and which nothing had used until now.
   * That is why the engine needed no new field for it: a counter on a player is a thing the state
   * already models, and the work is in the cost, the offer and the payment.
   *
   * The same rule as the life and the counter above: an ability whose energy you do not have is
   * never offered (CR 118.4), so a Longtusk Cub with one energy shows no growth ability rather
   * than one the engine would refuse.
   */
  readonly energy?: number;
  /**
   * "Mill a card" as a cost (D1644): Millikin, Deranged Assistant, Sinister Concoction. That many
   * cards from the top of the controller's library to their graveyard as the cost is paid. Not
   * offered with fewer cards in the library than that (CR 118.3). Never the auto-payer's: a mana
   * ability with it is pressed by the player, like the energy rows.
   */
  readonly mill?: number;
  /**
   * D1939: "Exile the top card of your library" as a cost (Royal Herbalist, Thought Lash, Storm
   * Elemental): that many cards from the top of the controller's library to exile as the cost is
   * paid. Not offered with fewer, as `mill`.
   */
  readonly exileTopOfLibrary?: number;
  /**
   * D1959: "Put a card an opponent owns from exile into that player's graveyard" as a cost (the
   * processors: Oracle of Dust, Void Attendant, Cryptic Cruiser). Not offered with no such card;
   * paid with the one worth least (`processableExiled`).
   */
  readonly processExiled?: true;
  /**
   * D1939: "{T}, Exert ~" (Pride Sovereign, Basri, Tomorrow's Champion, Steward of Solidarity): the
   * source is exerted as the cost is paid (CR 701.39), so it won't untap during its controller's
   * next untap step, and "whenever you exert a creature" hears it.
   */
  readonly exertSelf?: true;
  /**
   * Waterbend (D1421): "While paying a waterbend cost, you can tap your artifacts and creatures to
   * help. Each one pays for {1}." The whole of `mana` is the waterbend cost, generic only. Which
   * permanents are tapped is the engine's choice, as convoke's is (`tapToPayPlan`): mana first,
   * then the shortfall, never a permanent the cost spends another way.
   */
  readonly waterbend?: true;
  /**
   * "Activate this only from your graveyard" — unearth's zone, and the third thing a cost can be
   * paid out of the graveyard for (CR 702.84a).
   *
   * The sibling of `discardSelf`, which is cycling's "from your hand". Escape and delve (D171) are
   * *casts* from the graveyard and go through the cast path; unearth is not a cast at all — the
   * creature is put onto the battlefield by an **activated ability**, so nothing is put on the
   * stack, an opponent cannot counter it, and "whenever a player casts a spell" does not see it.
   * That is the whole reason it is an ability here rather than another flag on the cast path.
   */
  readonly fromGraveyard?: true;
  /**
   * "Exile a creature card from your graveyard:", "Exile two cards from your graveyard:" (D613) —
   * cards of yours exiled as the cost, chosen by the engine with `graveyardCostPlan` the way escape's
   * are (cards with no second life go first). `matches` is asked of the printed type line; `words`
   * is the printed kind, for the refusal. The source itself is never one of them.
   */
  readonly exileFromGraveyard?: {
    readonly count: number;
    readonly words: string;
    readonly matches: (typeLine: string) => boolean;
    /**
     * Collect evidence N (D1158, CR 701.59a): cards of any kind and any number whose mana values
     * total N or more. `count` is 0 then; `graveyardCostPlan` picks the cards.
     */
    readonly totalManaValue?: number;
    /**
     * "Exile the top card of your graveyard" (D1879, Alms, Nature's Kiss): that card and no other,
     * the last one put there (CR 404.2); "the top creature card", the last creature card. Unpayable
     * with none, or when it is the source.
     */
    readonly top?: true;
    /**
     * "Exile X cards from your graveyard" (D2108, Necropolis Fiend, Taigam): the count is the
     * ability's X, announced with it, and `count` is 0.
     */
    readonly x?: true;
  };
  readonly crew?: number;
  /**
   * "Blight N" as a cost (D1884, CR 701.68): N -1/-1 counters on a creature its controller controls,
   * the source itself included. The engine picks the creature with the greatest toughness
   * (`blightPlan`); with none, the ability cannot be activated.
   */
  readonly blight?: number;
  /**
   * "Tap an untapped creature you control:", "Tap two untapped artifacts you control:", "Tap an
   * untapped Ally you control:" (D610) — permanents of yours tapped as the cost. Chosen by the engine
   * exactly as crew's are (`tapCostPlan`, cheapest first), since nothing at the table asks which.
   * A creature tapped this way need not be free of summoning sickness: the {T} symbol is what asks
   * that (CR 302.6), and this cost is not the creature's own {T}.
   */
  readonly tapUntapped?: {
    readonly count: number;
    /**
     * `artifact-or-creature` is "artifacts and/or creatures" (Adaptive Gemguard); `permanent` with a
     * `subtype` is a noncreature one, "an untapped Gate you control" (Crackling Perimeter) — D645.
     */
    readonly kind: 'creature' | 'artifact' | 'artifact-or-creature' | 'permanent' | 'land';
    readonly subtype?: string;
    /** "Tap **another** untapped creature you control" (D645): never the source itself. */
    readonly other?: true;
    /**
     * D1931: narrower kinds. "two untapped red creatures" (Crackleburr) and "three untapped white
     * creatures" (Hand of Justice) are `colour`; "tokens" (Baylen) is `token`; "nontoken artifacts"
     * (Meria) is `nontoken`; "artifact creatures" (Collation Trimatrix) is a creature that is also
     * an artifact; "snow land" (Karplusan Giant) is a land with the snow supertype.
     */
    readonly colour?: Color;
    readonly token?: true;
    readonly nontoken?: true;
    readonly alsoArtifact?: true;
    readonly snow?: true;
    /** "an untapped legendary creature you control" (D1995): Leyline Dowser, Relic of Legends. */
    readonly legendary?: true;
    /**
     * "Tap X untapped Knights you control" (D2106): the count is the ability's X, announced with it
     * (CR 601.2b), and `count` is 0. Aryel, Apothecary White.
     */
    readonly x?: true;
  };
}

/**
 * Affinity for anything but artifacts (D597): "affinity for creatures", "for Equipment", "for
 * Islands", "for Cats", "for historic permanents", "for outlaws", "for tokens". `counts` asks one
 * permanent the caster controls, live; `words` is the printed phrase, for the cost note.
 */
export interface AffinityFor {
  readonly words: string;
  readonly counts: (state: GameState, id: string) => boolean;
}

/**
 * What a payment is for, as a restriction on mana asks it (D595): a spell being cast, by its type
 * line, or an activated ability, by the type line of its source. Read live — an animated land's
 * ability is a creature's.
 */
export interface PaymentFor {
  readonly spell?: TypeLine;
  readonly abilityOf?: TypeLine;
  /** Whether the spell is the caster's commander (D697): Jeweled Lotus's "only to cast your commander". */
  readonly commander?: boolean;
  /**
   * The spell's colours, and the ability's source's, as they are now (D1399): "colorless Eldrazi
   * spells", "a multicolored spell". Absent, a restriction that names colours refuses.
   */
  readonly spellColors?: readonly string[];
  readonly abilityColors?: readonly string[];
}

/** "Spend this mana only to …", as a test of a payment, and the words, for the table. */
export interface SpendRestriction {
  readonly words: string;
  readonly allows: (paying: PaymentFor) => boolean;
  /**
   * "…of the chosen type" (D644): the spell, or the ability's source, must also have the creature
   * type the mana's source chose as it entered. Checked by `manaSources`, which knows the source.
   */
  readonly chosenType?: true;
  /**
   * "… , and that spell can't be countered" (D783): Cavern of Souls, Delighted Halfling. A spell this
   * mana is spent on can't be countered. Settled as the spell is cast, from what paid for it.
   */
  readonly uncounterable?: true;
}

/**
 * The mana one activation of a mana ability makes (D662): `produces`, repeated `producesTimes` times
 * when the ability has a count. A count below zero makes nothing (CR 107.1b).
 */
export function producedBy(
  state: GameState, ability: Pick<AbilityDef, 'produces' | 'producesTimes' | 'producesPerX' | 'producesPerSacrificed' | 'producesPerSacrificedPlus' | 'producesFromBoard' | 'combination'>, source: string, controller: SeatIndex,
  x = 0,
  sacrificed?: { readonly power: number; readonly manaValue: number },
): readonly ManaType[] {
  // The colours on the board as it is made (D1860), where the ability has them. A combination
  // (D2250) is one mana per count, its colour settled by whoever makes it: `produces` is the palette,
  // and the first of it stands in for each mana until `combinationColours` names them.
  const once = ability.combination === true ? (ability.produces ?? []).slice(0, 1)
    : ability.producesFromBoard?.(state, source, controller) ?? ability.produces ?? [];
  // As much as the permanent the cost sacrificed was worth (D1342): Priest of Yawgmoth.
  if (ability.producesPerSacrificed !== undefined) {
    const n = sacrificed === undefined ? 0
      : (ability.producesPerSacrificed === 'power' ? sacrificed.power : sacrificed.manaValue) + (ability.producesPerSacrificedPlus ?? 0);
    return Array.from({ length: Math.max(0, n) }, () => once).flat();
  }
  // Once per counter removed, and this many more (D1307).
  if (ability.producesPerX !== undefined) return Array.from({ length: Math.max(0, x) + ability.producesPerX }, () => once).flat();
  if (ability.producesTimes === undefined) return once;
  const times = Math.max(0, Math.floor(ability.producesTimes(state, source, controller)));
  return Array.from({ length: times }, () => once).flat();
}

export interface AbilityDef {
  readonly cost: AbilityCost;
  readonly description: string;
  /**
   * "Add an amount of {B} equal to the sacrificed artifact's mana value" (D1342): Priest of
   * Yawgmoth, Red Priest, Soldevi Adnate, Furgul, Illuminor Szeras. `produces` once for each point
   * of the sacrificed permanent's power or mana value, as it last was. Never the auto-payer's: with
   * no sacrifice to read it makes nothing, and a source that makes nothing is not offered.
   */
  readonly producesPerSacrificed?: 'power' | 'manaValue';
  /** And this many more (D1398): Food Chain's "X is 1 plus the exiled creature's mana value". */
  readonly producesPerSacrificedPlus?: number;
  /**
   * This ability is **cycling** (CR 702.29), which is more than its cost says (D567).
   *
   * `discardSelf` is how cycling is paid for, and it is also how channel and bloodrush are: a card
   * that discards itself for an effect has not been cycled, and "whenever you cycle a card" must
   * not fire for it. So the keyword says so here, and activating an ability carrying this is what
   * records the card in `AutomationState.cycled`.
   */
  readonly cycling?: true;
  readonly targets?: readonly TargetSpec[];
  /**
   * A mana ability. It produces these types, resolves immediately and never uses the stack
   * (CR 605.3a) — which is what makes tapping a land for mana in response to something work.
   */
  readonly produces?: readonly ManaType[];
  /**
   * **How many times** `produces` is made, read off the board as the ability resolves (D662): Gaea's
   * Cradle's "Add {G} for each creature you control", Everflowing Chalice's "Add {C} for each charge
   * counter on ~". Absent is once. `producedBy` is the one reader, so every caller sees the same count.
   */
  readonly producesTimes?: (state: GameState, source: string, controller: SeatIndex) => number;
  /**
   * "Add four mana in any combination of colors", "Add X mana in any combination of colors, where X
   * is …" (D2250): Selvala, Axebane Guardian, Cascading Cataracts. `produces` is the **palette** the
   * colours come from, and the ability makes one mana per count (`producesTimes`, `producesPerX`, or
   * once), each of its own colour, chosen as it is made. `producedBy` answers the count with the
   * palette's first colour in each place; whoever makes the mana names the colours: the payment
   * solver (`ManaSource.combination`) or a tap by hand (`combinationColours`).
   */
  readonly combination?: true;
  /**
   * **Which** of `produces` is made, read off the board as the ability resolves (D1860): Bloom
   * Tender's and Faeburrow Elder's "For each color among permanents you control, add one mana of that
   * color" makes one of each colour there is, all from one tap, and nothing with none. `produces`
   * holds every colour it could make, for whatever asks what an ability can make; `producedBy` reads
   * this, so every caller sees the same mana.
   */
  readonly producesFromBoard?: (state: GameState, source: string, controller: SeatIndex) => readonly ManaType[];
  /**
   * With `AbilityCost.removeXCounters` (D1307): `produces` is made once for each counter removed, and
   * this many times more. Dwarven Hold's "Add {R} for each storage counter removed this way" is 0;
   * Red Mana Battery's "Add {R}, then add an additional {R} for each charge counter removed this way"
   * and Kyren Toy's "an amount of {C} equal to X plus one" are 1.
   */
  readonly producesPerX?: number;
  /**
   * "Spend this mana only to …" (CR 106.6, D595): what the mana this ability makes may pay for.
   *
   * The mana never floats. A restricted mana ability is not offered as a button — the engine taps
   * it **while paying** for something it is allowed to pay for, the only moment the restriction
   * can be checked — and a mana it made beyond the cost is lost rather than left in the pool,
   * where nothing could tell it from mana that may be spent on anything.
   */
  readonly spendOnly?: SpendRestriction;
  /** Questions asked while it resolves. See `DecisionSpec`. */
  readonly decisions?: readonly DecisionSpecOf[];
  /** What it does before those questions are asked. See `CardScript.beforeDecisions`. */
  readonly beforeDecisions?: EffectFn;
  readonly effect?: EffectFn;
  /** Only activatable when you could cast a sorcery. */
  readonly sorcerySpeed?: boolean;
  /**
   * "Activate only once each turn." — CR 602.5f, and **38 legal corpus cards are one printed line
   * away on nothing but this sentence** (measured by `scripts/measure/one-away.mjs`, broken down in
   * `claude/decisions-log.md` under D508).
   *
   * Declarative rather than another `activateOnlyIf` predicate, and the choice is load-bearing in
   * three ways. The predicate is handed `(state, source, controller)` and **not the ability index**,
   * so it could not tell which of a card's abilities it is guarding — Basking Rootwalla's pump and
   * its madness cost are different questions. The engine also has to *record* the activation, which
   * only something that knows the restriction exists can do. And the refusal can name the rule
   * ("already used that ability this turn") instead of the generic "cannot be activated right now",
   * which is what D67 asks of every refusal.
   *
   * Checked in `legalActions` so the table never offers it, and again in the activation path so an
   * action arriving from anywhere is refused — the two places every ability restriction here is
   * checked in, for the reason D67 and D89 share. Recorded onto
   * `CardInstance.abilityUsedTurn` as the cost is paid.
   */
  readonly onceEachTurn?: true;
  /**
   * "Any player may activate this ability" (D1683, CR 602.1): offered to every seat, not only the
   * permanent's controller. The player who activates it pays the cost and controls the ability, so
   * "you" in it is that player.
   */
  readonly anyPlayer?: true;
  /**
   * A boast ability (D1563, CR 702.142a), whose "only once each turn" Birgi raises to twice during
   * its controller's turns. See `ContinuousEffect.boastsTwice`.
   */
  readonly boast?: true;
  /**
   * "Activate no more than twice each turn." (D943, CR 602.5f): `onceEachTurn` with a number,
   * recorded on `CardInstance.abilityUseCount` beside the turn. See `activationsLeft`.
   */
  readonly timesEachTurn?: number;
  /**
   * "Activate only once." and exhaust (D1133, CR 702.177a): once for as long as this object is on
   * the battlefield. Recorded against the permanent's `objectSeq`, so a permanent that leaves and
   * returns is a new object that may activate it again (CR 400.7).
   */
  readonly onceEver?: true;
  /** An exhaust ability (D1990, CR 702.177a), which "Whenever you activate an exhaust ability" watches. */
  readonly exhaust?: true;
  /** A forecast ability (D1992, CR 702.57b): only during its controller's upkeep, and once each turn. */
  readonly forecast?: true;
  /**
   * Power-up (D1618): "Reduce the cost by its mana cost if it entered this turn." The permanent's
   * printed mana cost comes off this ability's mana cost while `enteredTurn` is this turn: each
   * coloured symbol off a matching symbol (or a hybrid one that has its colour), and what has no
   * match off the generic part (CR 118.7d). See `reducedByManaCost`.
   */
  readonly powerUp?: true;
  /**
   * "X can't be 0." (D1661), after an ability whose X its cost announces: Ruthless Technomancer's
   * "Sacrifice X artifacts". The activation with an X of 0 is refused, and the play carries
   * `LegalPlay.xMin` of 1 so a table does not offer it.
   */
  readonly xAtLeastOne?: true;
  /**
   * "Activate only during your turn / your upkeep / your turn, before attackers are declared."
   * — CR 602.5d, and **32 legal corpus cards across the three clauses** (18, 8 and 6), measured
   * the same way D508's 38 were and recorded under D509 in `claude/decisions-log.md`.
   *
   * One field with three values rather than three booleans, because the clauses are mutually
   * exclusive readings of the same question — *when* — and a card prints exactly one of them. Three
   * flags would have let a script say "during your upkeep" and "before attackers are declared" at
   * once, which no printing says and which the engine would then have had to decide about.
   *
   * Beside `sorcerySpeed` rather than folded into it: see `atActivationTiming` for why reusing the
   * sorcery check would refuse plays these cards allow.
   */
  readonly timing?: ActivationTiming;
  /**
   * "Activate only if …" — a restriction on the ability itself, asked where the ability is
   * *offered* rather than where it resolves.
   *
   * Monstrosity is the card shape that needs it: "Activate only if this creature isn't monstrous"
   * is the clause that makes the growth one-shot, and a creature that has already paid for it has
   * no ability left to press. Asked in `legalActions` so the table never offers it, and again in
   * the activation path so an action arriving from anywhere is refused with a reason — the same
   * two places every other ability restriction is checked in, for the reason D67 and D89 are both
   * about: an option offered and then refused is worse than an option that was never there.
   *
   * A predicate rather than data, which `ContinuousEffect.while` could not be: a script is code
   * and is never serialised, so the restriction can read whatever the card's words read.
   */
  readonly activateOnlyIf?: (state: GameState, source: string, controller: SeatIndex) => boolean;
  /**
   * "This ability costs {N} less to activate for each <thing>" (D781): Boseiju, Otawara and the
   * other Kamigawa channel lands. `per` generic less for each one `count` finds, off the generic part
   * only and never below zero. Read wherever the ability's mana is asked: `abilityManaText`.
   */
  readonly costLess?: {
    readonly per: number;
    readonly count: (state: GameState, source: string, controller: SeatIndex) => number;
  };
  /**
   * "The rules let you, and it would do nothing" — read by the **bot** and by nothing else.
   *
   * The twin of `activateOnlyIf` and the opposite half of it. Monstrosity's restriction is printed
   * on the card, so the table must not offer the ability at all; **adapt's** is printed inside the
   * effect, so a player may legally pay {2}{G}{U} for a creature that already has a +1/+1 counter
   * on it and get nothing back. Both readings have to be available: the engine owes the player the
   * play the card allows, and the search owes itself not to take it.
   *
   * Measured before it existed, with one Aeromunculus in Delta Bloom: **29 casts and 88 adapt
   * activations across 34 games** — three payments per creature for one effect, and the deck lost
   * about ten games of 288 for it (D182). The sixteenth member of the drop-this-option family, and
   * the first that is about an ability rather than a card in hand.
   */
  readonly buysNothingIf?: (state: GameState, source: string, controller: SeatIndex) => boolean;
  /**
   * See `CardScript.preventsDamage`. On the ability because that is what is spent: a Samite
   * Healer's ability taps it, so using it when no damage is coming costs a blocker for nothing,
   * while the creature itself is a perfectly good play.
   */
  readonly preventsDamage?: boolean;
  /**
   * "This ability turns the permanent into a creature until end of turn" — layer 4, bought with
   * mana.
   *
   * Declared for the bot, and the eighth member of the "spent on nothing" family. The evaluation
   * cannot see what animating a land buys: a Mutavault that is a 2/2 still scores as a land, so
   * the gain is zero and the mana is free — and with no baseline for doing nothing, the search
   * pressed it whenever it had a spare {1}. Measured before the rule: **854 animations in 56
   * games, and not one attack with it.** The question the board is asked instead is whether there
   * is an attack to make or a block to make; see `animationCouldMatter`.
   */
  readonly animates?: boolean;
  /**
   * "{T}: Untap another target permanent" — an ability whose *whole* effect is untapping something.
   *
   * Declared for the bot, and the eleventh member of the "spent on nothing" family. It is the one
   * that is not about a card spent on nothing but about a **cycle**: two Kiora's Followers untap
   * each other for ever, and a board that ends where it started is a legal line the search is
   * happy with. Measured before the rule, with one copy in the deck: the ability was activated
   * **164 times across 120 games**, about three and a half per game it was drawn.
   *
   * Only for an ability that does nothing else. Maze of Ith untaps an attacking creature *and*
   * prevents its damage, and Garruk's +1 untaps two lands *and* puts a loyalty counter on him —
   * both have a payoff the question below would miss. See `untapBoughtSomething`.
   */
  readonly untapsOnly?: boolean;
  /**
   * "{0}: ~ gets -1/-0 and gains flying until end of turn" — an ability whose whole effect is a
   * self-pump that does **not** make the creature bigger, and the keywords it grants in exchange.
   *
   * Declared for the bot, and the fourteenth member of the "spent on nothing" family. The second
   * about a loop rather than a card, after `untapsOnly`.
   *
   * **Found by `corpus-decks.mjs` on the very run that measured the increment that caused it.**
   * D496 taught the compiler to read a self-pump whose halves may be negative, and one pod in forty
   * then stopped finishing: *seed 34819 — 2000 moves with no progress in precombat-main of turn 94,
   * 2000 of them `auto:activate` (Hyalopterous Lemure#0)*. The card is real and free and
   * repeatable, and before D496 its line was unread, so the loop could not exist. It is #334's
   * Umbral Mantle shape with the sign reversed: every activation is legal and changes the board, so
   * no stall detector that compares states can see it — the power simply walks down for ever inside
   * one step, the step never passes, and the game cannot end.
   *
   * **`grants` is why this is a field and not a boolean.** The rule is not "never shrink yourself":
   * Hyalopterous Lemure's *first* activation buys flying, and that is the card. What the bot asks is
   * whether the creature **already has** every word this would grant it — and after the first
   * activation it does, so the second buys nothing and the loop dies at one.
   *
   * It is read off the script rather than measured before and after, which was the first attempt and
   * does not work: an activated ability goes on the stack, so `simulate` returns a board where the
   * pump has not happened yet. An instrument said so in one run — `[shrink] no: stack`, 2001 times —
   * rather than being reasoned about (the D489 lesson). The sign is a fact the compiler knows while
   * it is reading the clause, which is where this is set.
   *
   * Only for an ability that does nothing else, like `untapsOnly` beside it. A shrink with a target
   * is somebody else's creature and `TargetSpec` carries that; a shrink that also drains a life is a
   * real play.
   */
  readonly selfShrink?: {
    readonly grants: readonly Keyword[]; readonly landwalk?: readonly string[];
    readonly protectionFrom?: readonly Color[]; readonly protectionQualities?: readonly string[];
  };
}

/** An Aura: what it may enchant, and what it does to the thing it is attached to. */
export interface AuraDef {
  readonly target: TargetSpec;
  readonly effect: PumpOptions;
  /**
   * Animate Dead and Dance of the Dead (D722): the target is a creature card in a graveyard, and
   * as the Aura resolves that card is put onto the battlefield under the Aura's controller with the
   * Aura attached to it, recorded on the creature as `animatedBy`. The card's own "if it's on the
   * battlefield" check, and its change of enchant ability, are folded into that one step.
   */
  readonly reanimates?: true;
  /**
   * "You control enchanted creature" (D938, CR 613.1b): Control Magic's family. While the Aura is
   * on the battlefield attached to it, the permanent is under the Aura's controller; when the Aura
   * leaves or is moved off it, it goes back. Applied by `settle` (`auraControl`), so every way an
   * Aura arrives and every way it goes is the same one pass.
   */
  readonly controls?: true;
}

/** One mode of a modal spell: what it says, what it points at, and what it does. */
export interface ModeDef {
  /** The mode as printed, e.g. "Exile target creature with power 5 or greater". */
  readonly description: string;
  readonly targets?: readonly TargetSpec[];
  /** Questions asked while this mode resolves. See `DecisionSpec`. */
  readonly decisions?: readonly DecisionSpecOf[];
  /**
   * What the mode does before its questions are asked — `CardScript.beforeDecisions`, for a mode
   * (D955). "~ deals 2 damage to target creature. Scry 1." and "Draw two cards, then discard a card"
   * as bullets: the half before the question has to happen before it is planned. Only a mode of a
   * spell that chooses exactly one carries it — see `modalScriptFor` for why several cannot.
   */
  readonly beforeDecisions?: EffectFn;
  readonly effect: EffectFn;
  /**
   * See `CardScript.expiresAtEndOfTurn`. On the mode rather than the card, because a charm's other
   * modes are not pumps: Selesnya Charm exiles a big creature or makes a token, and holding it
   * back for a combat would be wrong for either.
   */
  readonly expiresAtEndOfTurn?: boolean;
  /**
   * See `CardScript.preventsDamage`. On the mode for the same reason: Healing Salve's other mode
   * gains three life, which is never spent on nothing the way a shield is — the life stays until
   * something takes it, so dropping the whole card when no damage is coming would throw away the
   * half that was fine.
   */
  readonly preventsDamage?: boolean;
  /**
   * See `CardScript.protectsACreature` (D1474). On the mode for the same reason again: Collective
   * Resistance's first two modes destroy an artifact and an enchantment, and holding the spell for
   * a threat to a creature would hold those too. The bot reads it off the modes it chose.
   */
  readonly protectsACreature?: boolean;
}

/**
 * "Choose one —", and the handful of shapes around it.
 *
 * Modes are chosen **as the spell is cast** (CR 601.2b), before its targets (CR 601.2c) — not
 * while it resolves. That is the whole reason this is not a `DecisionSpec`: which mode you take
 * decides what the spell is allowed to point at, and an opponent gets to see both before they
 * respond. Scripting a mode as a mid-resolution decision would let a player counter a Charm
 * without knowing what it was going to do, which is a different and much better card.
 *
 * Because the choice travels with the cast, no new engine phase was needed and the table needed no
 * new interface: `legalActions` offers **one play per legal combination of modes**, which is a
 * shape it already had for a permanent with several abilities. A combination whose targets cannot
 * be filled is not offered at all, so "Choose one — destroy target creature; or draw two cards"
 * offers only the draw when there is no creature on the board.
 *
 * `min` and `max` default to 1, which is "choose one". `max: 2` over two modes is "choose one or
 * both"; `min: 2, max: 2` over four is "choose two". Both are clamped to the number of modes.
 */
export interface ModalDef {
  readonly modes: readonly ModeDef[];
  readonly min?: number;
  readonly max?: number;
  /**
   * "Choose one. If you control a commander as you cast this spell, you may choose both" (D668): the
   * Will cycle. The maximum while the caster controls a commander on the battlefield as the spell is
   * cast, which is when `modeCombinations` is asked with the state.
   */
  readonly maxWithCommander?: number;
  /**
   * The same shape with another condition (D1474): "Choose one. If you control a Wizard as you cast
   * this spell, you may choose two instead" (Flame of Anor), "If you descended this turn, you may
   * choose both instead" (Molten Collapse). `max` while `when` holds for the caster as the modes are
   * chosen (CR 601.2b); `must` where the card says "choose both instead" without "you may", so the
   * smaller choices are not offered then.
   */
  readonly moreModesIf?: {
    readonly max: number;
    readonly when: (state: GameState, seat: SeatIndex) => boolean;
    readonly must?: boolean;
  };
  /**
   * "Entwine {2} (Choose both if you pay the entwine cost.)" (D675, CR 702.42): paid as the card's
   * `kicker` (so the cast charges it), and a kicked cast takes every mode and nothing else.
   */
  readonly entwine?: true;
  /**
   * The kicker picks the modes (D1095): a kicked spell whose kicked half has targets of its own.
   * Two modes, the unkicked spell and the kicked half. `instead` casts mode 0 unkicked and mode 1
   * kicked ("If this spell was kicked, instead destroy two target artifacts"); `also` casts mode 0
   * unkicked and both kicked ("If this spell was kicked, tap target creature an opponent
   * controls"). The targets are chosen once the kicker is announced (CR 601.2b-c), which is what
   * modes already do, so each branch asks only for its own.
   */
  readonly kickerModes?: 'also' | 'instead';
  /**
   * "Choose three. You may choose the same mode more than once." (D1275, CR 700.2d): the
   * Confluences. A mode may be picked as often as the count allows, and each pick is its own
   * instance of the mode with its own targets; `modeCombinations` then counts combinations with
   * repetition.
   */
  readonly repeats?: true;
  /**
   * Spree (D1472, CR 702.172): the additional cost of each mode, by index ("+ {1} — …"). The modes
   * chosen add theirs to whatever the spell's cost is, an alternative cost included.
   */
  readonly modeCosts?: readonly string[];
  /**
   * Escalate (D1473, CR 702.120): "Escalate {2}", paid once for each mode chosen beyond the first.
   */
  readonly escalate?: string;
}

/**
 * What a combination of modes adds to a spell's cost (D1472, D1473): spree's cost for each mode
 * chosen, and escalate's for each beyond the first. Empty when it adds nothing.
 */
/** Whether a spell with these characteristics is one a splice card may be spliced onto (D1483, D1484). */
export function spliceFits(onto: NonNullable<CardScript['splice']>['onto'], typeLine: TypeLine): boolean {
  if (onto === 'Arcane') return typeLine.subtypes.some((sub) => sub.toLowerCase() === 'arcane');
  return typeLine.types.some((t) => t.toLowerCase() === 'instant' || t.toLowerCase() === 'sorcery');
}

export function modeExtraCost(modal: ModalDef | undefined, modes: readonly number[]): string {
  if (modal === undefined) return '';
  const spree = modes.map((i) => modal.modeCosts?.[i] ?? '').join('');
  const escalate = modal.escalate === undefined ? '' : modal.escalate.repeat(Math.max(0, modes.length - 1));
  return `${spree}${escalate}`;
}

/** One of `CardScript.castLimits` (D788). */
export type CastLimit =
  | 'each-one-spell' | 'each-one-noncreature' | 'you-one-spell' | 'own-turn-only'
  | 'opponents-sorcery-speed' | 'opponents-no-spells-your-turn' | 'opponents-no-abilities-your-turn'
  /**
   * "You can't cast creature spells" (Grid Monitor, Steel Golem), "… noncreature spells" (Nikya,
   * Nullhide Ferox), "… spells" (Form of the Squirrel) (D1629): the controller's own casts only.
   */
  | 'you-no-creature' | 'you-no-noncreature' | 'you-no-spells'
  /** "Your opponents can't cast spells from anywhere other than their hands" (D803): Drannith Magistrate. */
  | 'opponents-hand-only'
  /**
   * "Each player who has cast a nonartifact spell this turn can't cast additional nonartifact
   * spells" (D1231): Ethersworn Canonist. Artifact spells are never limited.
   */
  | 'each-one-nonartifact'
  /** "Spells with the chosen name can't be cast" (D1238): Meddling Mage, Nevermore, Voidstone Gargoyle. */
  | 'chosen-name'
  /**
   * "Your opponents can't cast spells with the same name as the exiled card" (D1843, Ixalan's
   * Binding): the names of the cards this permanent exiled until it leaves (`CardInstance.exiledBy`).
   */
  | 'opponents-exiled-name'
  /** "Noncreature spells with mana value equal to the chosen number can't be cast" (D1766): Sanctum Prelate. */
  | 'chosen-number-noncreature'
  /** "Players can't cast spells from graveyards [or libraries]" (D1241): Grafdigger's Cage, Kunoros. */
  | 'no-graveyard-casts' | 'no-library-casts'
  /**
   * D2191, each the opponents' casts only: "Your opponents can't cast noncreature spells" (Narset
   * Transcendent's emblem), "… spells during combat" (Marisi, Megatron), "… spells with the chosen
   * name" (Council of the Absolute, Gideon's Intervention), "… spells with even mana values" (Void
   * Winnower).
   */
  | 'opponents-no-noncreature' | 'opponents-no-spells-combat' | 'opponents-chosen-name' | 'opponents-even-mana-value'
  /** D2277: "Players can't cast spells during combat" (Basandra, Battle Seraph), every player's casts. */
  | 'players-no-spells-combat';

/** One option of a choice of additional costs (D1717): see `CardScript.additionalCost`'s `either`. */
export type EitherCostOption =
  | Extract<NonNullable<CardScript['additionalCost']>, { readonly sacrifice: unknown }>
  | { readonly discard: true }
  | { readonly life: number }
  | { readonly mana: string }
  // D2015: "blight 1 or pay {3}", "exile two cards from your graveyard or pay {1}{W}", "tap an untapped artifact you control or pay {1}".
  | { readonly blight: number }
  | { readonly exileFromGraveyard: NonNullable<AbilityCost['exileFromGraveyard']> }
  | { readonly tapUntapped: NonNullable<AbilityCost['tapUntapped']> };

export interface CardScript {
  /** Matched case-insensitively against the card's printed name. */
  readonly name: string;
  /** Keywords the card has, overriding what would be read from its oracle text. */
  readonly keywords?: readonly Keyword[];
  /**
   * Convoke (CR 702.51): each creature tapped as this is cast pays one generic mana, or one mana of
   * that creature's colour.
   *
   * A flag rather than a cost, because it does not change what the spell costs — it changes what
   * may pay for it. `tapToPayPlan` works out which creatures, and taps none that the lands already
   * cover.
   */
  readonly convoke?: boolean;
  /**
   * Improvise (CR 702.126): each artifact tapped as this is cast pays one generic mana.
   *
   * Convoke's sibling and the same kind of flag, through the same `tapToPayPlan` with
   * `'improvise'` for its rule. The two differences are the whole of the mechanic: what may be
   * tapped is an artifact rather than a creature, and what it pays is generic **only** — an
   * artifact's colours never enter into it (CR 702.126a), so a blue artifact cannot pay a {U} pip.
   *
   * Which artifacts get tapped is the engine's choice, exactly as convoke's creatures are, and for
   * the reason that file argues at length: the offer and the payment have to agree about a cost,
   * and they can only do that by asking one function.
   */
  readonly improvise?: boolean;
  /**
   * **Ascend** (D762, CR 702.131). On a permanent, a static ability: whenever its controller controls
   * ten or more permanents they get the city's blessing (`Seat.citysBlessing`), checked with the
   * state-based actions. On an instant or sorcery, the check is made once as it resolves, first.
   */
  readonly ascend?: true;
  /**
   * **Start your engines!** (D1470, CR 702.179a): while its controller has no speed, their speed
   * becomes 1, checked with the state-based actions as ascend is. See `Seat.speed`.
   */
  readonly startYourEngines?: true;
  /**
   * "You may choose not to untap ~ during your untap step" (D1041, CR 502.3): Vedalken Shackles,
   * Helm of Possession, Willow Satyr. The untap step keeps it tapped while it holds a control change
   * that lasts "for as long as ~ remains tapped" (D1040), or while its controller has said to keep
   * it tapped (D1309, `CardInstance.keepTapped`, set by `auto:keepTapped`): a storage land charging
   * at its controller's upkeep. Otherwise it untaps.
   */
  readonly mayStayTapped?: true;
  /**
   * "Creatures can't attack you unless their controller pays {N} for each creature they control
   * that's attacking you" (D780): Propaganda, Ghostly Prison, Windborn Muse. N per creature attacking
   * this permanent's controller (not a planeswalker of theirs), paid by the attacking player as
   * attackers are declared (CR 508.1h). See `attackTaxFor`.
   *
   * `'enchantments'` (D802) is Sphere of Safety's {X}, "where X is the number of enchantments you
   * control", counted as attackers are declared.
   */
  readonly attackTax?: number | 'enchantments';
  /**
   * "… attack you **or planeswalkers you control** unless their controller pays {N} for each of those
   * creatures" (D802): Archon of Absolution, Baird, Sphere of Safety. The tax reaches an attack on
   * one of this permanent's controller's planeswalkers too.
   */
  readonly attackTaxWalkers?: true;
  /**
   * The symbol each unit of `attackTax` is paid in, when it is not generic mana (D1509): Norn's
   * Annex's "{W/P} for each of those creatures", paid with {W} or 2 life (CR 107.4f). The tax
   * counts one per attacker, and the declaration pays this symbol that many times.
   */
  readonly attackTaxSymbol?: string;
  /**
   * Mana added whenever a permanent this one watches is tapped for mana (D1088, CR 605.1b): Wild
   * Growth's "Whenever enchanted land is tapped for mana, its controller adds an additional {G}",
   * Crypt Ghast's "Whenever you tap a Swamp for mana, add an additional {B}". A triggered mana
   * ability resolves at once and never uses the stack (CR 605.3b), so the engine folds its mana into
   * the tap. `tapManaExtras` is the one reader, and every path that taps for mana asks it: the
   * auto-tapper's sources, an ability the player presses, and the dimmed pips.
   */
  /**
   * "If you tap a permanent for mana, it produces twice as much of that mana instead" (D1426, Mana
   * Reflection; three times, Nyxbloom Ancient): a replacement on every mana ability with {T} on a
   * permanent its controller controls. Several multiply together. Read by `tapManaMultiplier`,
   * before a Mana Flare's echo, which is a triggered ability and is not multiplied.
   */
  readonly tapManaMultiply?: number;
  readonly tapManaExtra?: {
    /** The permanent this is attached to, or a permanent of its controller's of the kind named. */
    readonly watches: 'enchanted' | { readonly yours: 'land' | 'creature' | 'land creature' | 'nonland permanent' | { readonly subtype: string } }
      /**
       * Anybody's land of the kind (D1106): "Whenever a player taps a land for mana" (Mana Flare,
       * Heartbeat of Spring), "… a basic land" (Lavaleaper), "… a Mountain, Forest, or Plains"
       * (Keeper of Progenitus). The mana goes to the player who tapped it.
       */
      | { readonly anyone: 'land' | 'basic land' | { readonly subtypes: readonly string[] } };
    /**
     * The mana added, or one of the colour this permanent chose as it entered (Utopia Sprawl), or
     * (D1106) "one mana of any type that land produced": one more of what the tap made, or (D1515)
     * "one mana of any color" (Fertile Ground): a colour picked as the land is tapped.
     */
    readonly adds: readonly ManaType[] | 'chosen' | 'produced' | 'any';
  };
  /**
   * "If ~ is in your opening hand, you may begin the game with it on the battlefield" (D778, CR
   * 103.6): the Leylines. Put onto the battlefield after mulligans and before the first turn, in
   * turn order. Always taken: a player who did not want it there would not have kept it in a deck
   * built around it, and there is no decline yet.
   */
  readonly beginsInPlay?: true;
  /** What the spell targets when cast. For a modal spell the targets live on each mode. */
  readonly targets?: readonly TargetSpec[];
  /** "Choose one —". See `ModalDef`. */
  readonly modal?: ModalDef;
  /**
   * Questions asked while the spell resolves, answered before `onResolve` runs. See `DecisionSpec`.
   */
  readonly decisions?: readonly DecisionSpecOf[];
  /**
   * What the spell does *before* its questions are asked.
   *
   * "Draw two cards, then discard two cards" cannot ask first: the cards it offers to discard are
   * the ones it has not drawn yet. So a card whose question depends on what it has already done
   * puts that half here, the engine asks, and `onResolve` finishes with the answers. Only useful
   * alongside `decisions` — without them it is just a slower `onResolve`.
   */
  readonly beforeDecisions?: EffectFn;
  /** What happens when the spell resolves. A permanent enters the battlefield either way. */
  readonly onResolve?: EffectFn;
  /**
   * A fuse split card's two halves cast together (D1295, CR 702.102): the whole card's script, with
   * both halves' targets and questions in order and the left half's effect before the right's. Cast
   * only from the hand, with `fuse` on the cast.
   */
  readonly fused?: true;
  readonly aura?: AuraDef;
  /**
   * "Enters the battlefield tapped": a replacement effect (CR 614.1c) rather than a trigger, so
   * the permanent is never untapped and nothing can be done with it on the way in.
   */
  readonly entersTapped?: boolean;
  /** "This creature enters prepared" (D978): the same kind of fact about arriving. See `CardInstance.prepared`. */
  readonly entersPrepared?: true;
  /**
   * "~ enters tapped **unless** <condition>" (D587): the check lands, fast lands, slow lands, bond
   * lands and their cousins — the dual lands every Commander deck plays.
   *
   * The same replacement as `entersTapped` (CR 614.1c), with the condition asked as the permanent
   * arrives. `test` answers true when it enters **untapped**; it is given the seat that will control
   * the permanent and the permanent's own id, and it does not count the permanent itself, because
   * the rule asks about the board it is entering — "two or fewer other lands" is about the lands
   * that were already there. `words` is the printed condition, for the table and the log.
   */
  readonly entersUntappedIf?: {
    readonly test: (state: GameState, controller: SeatIndex, self: string) => boolean;
    readonly words: string;
  };
  /**
   * "As ~ enters, you may pay N life. If you don't, it enters tapped." (D587) — the shock lands.
   *
   * A choice made as the land is played, so it is offered as two land plays, one paying and one
   * not, and the answer travels on the action (`AutoPlayLandAction.payLife`). A shock land that
   * arrives any other way — fetched, or put onto the battlefield by an effect — enters **tapped**:
   * the rules give its controller the same choice then, and this engine has no question to ask it
   * with yet, so it takes the answer that costs nothing. Named in the player guide.
   */
  readonly payLifeToEnterUntapped?: number;
  /**
   * "You have no maximum hand size." (D646, CR 402.2) — Reliquary Tower, Thought Vessel, Spellbook.
   * Asked of the controller's permanents at cleanup by `maxHandSize`, live, so it ends the moment
   * the permanent leaves or loses its abilities.
   */
  readonly noMaxHandSize?: true;
  /** "Players have no maximum hand size." (D1809, Anvil of Bogardan): every player's, from any battlefield. */
  readonly playersNoMaxHandSize?: true;
  /**
   * "Cards in graveyards can't be the targets of spells or abilities." (D1809, Ground Seal, Silent
   * Gravestone): no card in any graveyard is a legal target while this permanent stands. Read by
   * `targeting.ts` through `useGraveyardWard`.
   */
  readonly graveyardsUntargetable?: true;
  /**
   * "If a spell or ability an opponent controls causes you to discard ~, put it onto the battlefield
   * [with two +1/+1 counters on it] instead of putting it into your graveyard." (D1810, Obstinate
   * Baloth, Wilt-Leaf Liege, Loxodon Smiter, Nullhide Ferox, Dodecapod.) A replacement on the discard,
   * asked where madness is (`replaceZoneChange`), of who caused it (`GameState.discardCauses`).
   */
  readonly opponentDiscardToBattlefield?: { readonly counters?: number };
  /**
   * "Each opponent's maximum hand size is reduced by seven" (D3007, Jin-Gitaxias, Core Augur): asked
   * by `maxHandSize` of every other seat's permanents, live; it cannot go below zero.
   */
  readonly opponentsMaxHandSizeReduction?: number;
  /**
   * "Creatures entering don't cause abilities to trigger." (D1227): Torpor Orb, Tocatli Honor Guard,
   * Hushwing Gryff; "Artifacts and creatures entering …" (Doorkeeper Thrull). The kinds whose entry
   * fires nothing while this permanent is on the battlefield with its abilities: no "when this
   * enters", no "whenever a creature enters", no batch trigger for those arrivals.
   */
  readonly entriesDontTrigger?: readonly ('creature' | 'artifact')[];
  /** "… or dying don't cause abilities to trigger" (D1227): Hushbringer. A creature's death fires nothing. */
  readonly deathsDontTrigger?: true;
  /**
   * "Permanents entering don't cause abilities of permanents your opponents control to trigger."
   * (D1228): Elesh Norn, Mother of Machines. D1227's silence for the watchers of this permanent's
   * controller's opponents only.
   */
  readonly opponentsEntriesDontTrigger?: true;
  /**
   * "Your opponents can't search libraries." (D1232, Stranglehold), "Players can't search
   * libraries." (Mindlock Orb), and with `topN` "If an opponent would search a library, that player
   * searches the top four cards of that library instead." (Aven Mindcensor). Asked as a library
   * search finds its candidates: none, or only those among the top N of their library.
   *
   * `opponents-own` is Ashiok, Dream Render's "Spells and abilities your opponents control can't
   * cause their controller to search their library" (D1778): an opponent searching their own
   * library, for a spell or ability they control, finds nothing. A search another player's effect
   * makes them do (Ghost Quarter, Path to Exile) is not stopped.
   */
  readonly searchLimit?: { readonly who: 'opponents' | 'everyone' | 'opponents-own'; readonly topN?: number };
  /** "If an opponent would begin an extra turn, that player skips that turn instead." (D1232, Stranglehold). */
  readonly opponentsSkipExtraTurns?: true;
  /**
   * "Each opponent can't draw more than one card each turn." (D1233, Narset, Parter of Veils;
   * Leovold), "Each player can't …" (Spirit of the Labyrinth), and with `perTurn: 0` "Players can't
   * draw cards." (Omen Machine, Maralen of the Mornsong) and "You can't draw cards." Asked by
   * `draw` before anything replaces the draw: a draw a player cannot make is not made at all.
   */
  readonly drawLimit?: { readonly who: 'opponents' | 'everyone' | 'you'; readonly perTurn: number };
  /**
   * "Creature cards in graveyards [and libraries] can't enter the battlefield" (D1241): Grafdigger's
   * Cage, Kunoros, Soulless Jailer ("Permanent cards"), Weathered Runestone ("Nonland permanent
   * cards"). The card stays where it is: a reanimation does nothing, a search that would put the
   * creature onto the battlefield leaves it in the library. Asked in `relocate`, the one place a
   * card changes zone, through `setArrivalBan`.
   */
  readonly enterBan?: { readonly from: readonly ('graveyard' | 'library')[]; readonly kind: 'creature' | 'permanent' | 'nonland-permanent' };
  /**
   * "If a nontoken creature would enter and it wasn't cast, exile it instead" (D1241): Containment
   * Priest. A creature card arriving from anywhere but the stack goes to exile: reanimated, put in
   * from a hand or a library, or coming back from a blink.
   */
  readonly exilesUncastCreatures?: true;
  /**
   * "Each nonland card in your graveyard has escape. The escape cost is equal to the card's mana
   * cost plus exile three other cards from your graveyard." (D1235, Underworld Breach). Read by
   * `escapeOf`, which every escape question asks.
   */
  readonly grantsEscape?: { readonly exile: number };
  /**
   * "During each of your turns, you may cast a creature spell from your graveyard" (D1287): Karador,
   * Gisa and Geralf, Danitha ("Once during each of your turns … an Aura or Equipment spell"), Rivaz,
   * Lurrus. One spell a turn through each such permanent, of the kind `fits` names (read off the
   * printed type line of the card in the graveyard), cast for its printed cost at its normal timing,
   * on its controller's own turn. Recorded in `GameState.yardCastsUsed`.
   */
  /**
   * "You may cast ~ from your graveyard" (D1405): Skaab Ruinator, Their Number Is Legion, and with a
   * condition Gravecrawler ("as long as you control a Zombie") and Marang River Prowler. The card is
   * its own permission: cast from its owner's graveyard for its printed cost at its normal timing,
   * as often as it gets there, while `while` holds (a static's condition, asked with the card as
   * its source and its owner as controller). See `yardPermission`.
   */
  readonly castsSelfFromGraveyard?: { readonly while?: NonNullable<PumpOptions['while']> };
  readonly castsFromGraveyard?: {
    readonly fits: (state: GameState, id: string, seat: SeatIndex) => boolean;
    /**
     * Muldrotha's "a permanent spell of each permanent type" (D1288): one spell a turn per type
     * named here rather than one in all. A card of two types uses the first of them still free.
     */
    readonly slots?: readonly string[];
    /** Kess's "If a spell cast this way would be put into your graveyard, exile it instead" (D1289). */
    readonly exileAfter?: true;
    /** Edgar's "If you cast a spell this way, that artifact enters tapped" (D1289). */
    readonly entersTapped?: true;
    /** Overflow Submatrix's "that artifact creature enters with a finality counter on it" (D1289). */
    readonly entersWithFinality?: true;
  };
  /**
   * "If an artifact or creature entering causes a triggered ability of a permanent you control to
   * trigger, that ability triggers an additional time." (D1228): Panharmonicon, Teysa Karlov's
   * dying, Isshin's attacking. Which event, and which kinds of permanent it is about (none: any
   * permanent); `yours` for "a creature **you control** attacking". Each such permanent adds one.
   */
  readonly extraTriggers?: readonly {
    /**
     * `any` (D2271): whatever the event, when the triggering permanent is of a creature type —
     * "If a triggered ability of an Ally you control triggers, that ability triggers an additional
     * time", "If an ability of another Wolf you control triggers …" (`watcherSubtypes`, `otherWatcher`).
     */
    readonly on: 'entering' | 'dying' | 'attacking' | 'any';
    readonly kinds?: readonly string[];
    readonly yours?: true;
    readonly watcherSubtypes?: readonly string[];
    readonly otherWatcher?: true;
  }[];
  /**
   * "If you would draw a card while your library has no cards in it, you win the game instead."
   * (D852, CR 614.1a, 104.2a) — Laboratory Maniac, Jace, Wielder of Mysteries. Asked by `draw` of
   * the drawing seat's permanents, live: a draw that finds the library empty wins instead of being
   * recorded as an empty draw (CR 704.5b).
   */
  readonly winsOnEmptyDraw?: true;
  /**
   * "The "legend rule" doesn't apply." (D1764, Mirror Gallery, Brothers Yamazaki's cousins): while a
   * permanent with this is on the battlefield with its abilities, nobody's legendary permanents are
   * put into the graveyard for sharing a name (CR 704.5j). Asked by `legendRuleExempt`.
   *
   * Or only for its controller's permanents of a kind: "… doesn't apply to permanents you control"
   * (Mirror Box), "… to tokens you control" (Cadric), "… to creatures you control" (Council of Reeds),
   * "… to creature tokens you control" (The Master, Multiplied), "… to Slivers you control".
   */
  readonly legendRuleOff?: true | {
    readonly tokens?: true;
    readonly creatures?: true;
    readonly subtype?: string;
  };
  /**
   * "You can't lose the game and your opponents can't win the game" (D3009, Platinum Angel): asked by
   * `cantLoseTheGame` wherever a seat would be eliminated by the rules or by an effect (life, poison,
   * commander damage, an empty library, "you lose the game"). An opponent winning is every other
   * player losing, so the one flag covers both halves. A concession is not stopped (CR 104.3a).
   */
  /**
   * Or only while a condition holds (D1391): Gideon of the Trials' emblem, "As long as you control a
   * Gideon planeswalker, you can't lose the game and your opponents can't win the game." Asked of
   * the seat the permanent or emblem belongs to.
   */
  readonly cantLose?: true | { readonly while: (state: GameState, seat: SeatIndex) => boolean };
  /**
   * "You don't lose the game for having 0 or less life" (D1825, Lich, Lich's Tomb, Phyrexian Unlife,
   * Transcendence, Georgiou): the life rule (CR 704.5a) passes over its controller while it is on
   * their battlefield. Poison, commander damage, an empty library and "you lose the game" still
   * apply, unlike `cantLose`.
   */
  readonly survivesZeroLife?: true;
  /**
   * "If ~ would be destroyed, regenerate it" (D1833, Knight of the Holy Nimbus, Clergy of the Holy
   * Nimbus, Mossbridge Troll): a regeneration that is always there, spent by
   * `spendRegeneration` like a shield but never used up. "Can't be regenerated" still stops it.
   */
  readonly alwaysRegenerates?: true;
  /**
   * Mana a pool keeps as steps and phases end (D1834, CR 500.4).
   * - "You don't lose unspent red mana as steps and phases end" (Ashling, Flame Dancer; Leyline
   *   Tyrant; Omnath, Locus of Mana): `types` lists what its controller keeps.
   * - "Players don't lose unspent mana as steps and phases end" (Upwelling): `players`, every type,
   *   for every player.
   * - "If you would lose unspent mana, that mana becomes colorless instead" (Kruphix, Horizon
   *   Stone): `becomes`, what its controller's mana turns into rather than being lost.
   * Read by `unspentManaRule`; restricted mana (D1397) is lost as before.
   */
  /**
   * "Instant and sorcery spells you control have lifelink" (D1836, Heartflame Duelist, Soulfire
   * Grand Master), "… have deathtouch", "Red instant and sorcery spells you control have
   * lifelink": keywords its controller's instant and sorcery spells have on the stack, read by
   * `dealDamage` off the spell that deals the damage (`spellGrantedKeywords`).
   */
  readonly spellsHaveKeywords?: { readonly keywords: readonly Keyword[]; readonly color?: Color };
  readonly keepsUnspentMana?: {
    readonly types?: readonly ManaType[];
    readonly players?: true;
    readonly becomes?: ManaType;
  };
  /**
   * "You can't win the game and your opponents can't lose the game" (D1664, Abyssal Persecutor):
   * while it is on its controller's battlefield, no opponent of that controller is eliminated, by the
   * rules or by an effect. Winning here is every opponent losing (D811), so the first half is the
   * second.
   */
  readonly opponentsCantLose?: true;
  /**
   * "If an opponent would draw a card except the first one they draw in each of their draw steps,
   * instead that player skips that draw and you draw a card." (D891, Notion Thief.) Asked by `draw`.
   *
   * Or a token in the stolen draw's place (D1776, Hullbreacher): "… instead you create a Treasure
   * token." The opponent's draw is skipped as Notion Thief's is.
   */
  readonly stealsExtraDraws?: true | { readonly token: CardDef };
  /**
   * "If you would draw a card, draw two cards instead" (D1504): Thought Reflection, Mr. Spock;
   * "… except the first one you draw in each of your draw steps …" (Teferi's Ageless Insight,
   * Alhammarret's Archive, Bard); "… while you have no cards in hand …" (Phial of Galadriel). A
   * replacement on each card its controller would draw. Two of them make four (CR 614.5: each
   * replaces the other's draws, not its own).
   */
  readonly drawsDoubled?: { readonly exceptFirstInDrawStep?: true; readonly whileHandEmpty?: true };
  /** "If an opponent would lose life during your turn, they lose twice that much life instead" (D868). See `lifeLossMultiplier`. */
  readonly opponentsLoseDoubleOnYourTurn?: true;
  /**
   * "If a source you control would deal damage to a permanent or player, it deals triple that damage
   * instead" (D865, Fiery Emancipation, City on Fire), and Twinflame Tyrant's double "to an opponent or
   * a permanent an opponent controls" (`opponents`). Asked by `dealDamage` of the source's controller's
   * permanents, live; two of them multiply together (CR 616.1, each applied once).
   */
  readonly damageMultiplier?: {
    readonly factor: number;
    readonly opponents?: true;
    /** Torbran's "that much damage plus 2" (D872): added after every factor, once per such permanent. */
    readonly plus?: number;
    /** Only a source of this colour (D872, "a red source you control"), read live. */
    readonly colour?: Color;
    /** Only a creature source (D3000, Gratuitous Violence's "a creature you control"), read live. */
    readonly creatures?: true;
    /**
     * Any source, whoever controls it (D1805, Furnace of Rath, Dictate of the Twin Gods: "If a source
     * would deal damage …"). `opponents` is then an opponent of this permanent's controller.
     */
    readonly anySource?: true;
    /** Players only (D1805, Fiendish Duo's "to an opponent"). */
    readonly playersOnly?: true;
    /** Only damage to this permanent's controller (D1805, Goldnight Castigator's "to you"). */
    readonly toYou?: true;
    /*
      And the narrower printings (D2223), each a test of the source or the damage, read live:
      `self` (Charging Tuskodon, "If ~ would deal combat damage to a player"), `host` (The Sound of
      Drums' "enchanted creature", whoever controls it), `combatOnly`, `subtype` (Calamity Bearer's
      "a Giant source you control"), `oddManaValue` (Obosh), `withCounter` (Uncivil Unrest's "a
      creature you control with a +1/+1 counter on it"), `instantOrSorcery` (Fire Servant's "a red
      instant or sorcery spell you control"), `toEnchantedPlayer` (Curse of Bloodletting) and
      `while`, a condition on the permanent's controller (Anthem of Rakdos's hellbent).
    */
    readonly self?: true;
    readonly host?: true;
    readonly combatOnly?: true;
    /** Noncombat damage only (D2272): "If a source you control would deal noncombat damage …". */
    readonly noncombatOnly?: true;
    /** Not this permanent's own damage (D2272): "If another source you control would deal damage …". */
    readonly notSelf?: true;
    readonly subtype?: string;
    readonly oddManaValue?: true;
    readonly withCounter?: string;
    readonly instantOrSorcery?: true;
    readonly toEnchantedPlayer?: true;
    readonly while?: NonNullable<PumpOptions['while']>;
  };
  /**
   * "If another creature would deal combat damage to equipped creature, it deals double that damage
   * to equipped creature instead" (D2233, Inquisitor's Flail's second line): damage a creature other
   * than the host deals to the creature this permanent is attached to, whoever controls either.
   * Asked by `multipliedDamage` with the other multipliers (CR 616.1, each applied once).
   */
  readonly damageToHostMultiplier?: { readonly factor: number; readonly combatOnly?: true };
  /**
   * "Untap all permanents you control during each other player's untap step." (D661, Seedborn Muse,
   * Prophet of Kruphix's first line). Asked in every other seat's untap step by `onEnterStep`, live,
   * like `noMaxHandSize`. `'artifacts'` and `'creatures'` (D797) are the narrower printings:
   * Unwinding Clock's "Untap all artifacts you control …" and Drumbellower's "… creatures …".
   * `'self'` (D808): "Untap this artifact during each other player's untap step" (Bender's
   * Waterskin, Endbringer), the permanent alone.
   */
  readonly untapsDuringOthersUntap?: true | 'artifacts' | 'creatures' | 'self';
  /**
   * "Players can't untap more than one land during their untap steps" (D1230): Winter Orb, Static
   * Orb ("… two permanents"), Damping Field ("… one artifact"), Smoke ("… one creature"), Winter
   * Moon ("… one nonbasic land"), Mungha Wurm ("You can't …"). `whileUntapped` is "As long as ~ is
   * untapped". Asked of every live permanent as each untap step begins.
   */
  readonly untapLimit?: {
    readonly count: number;
    readonly kind: 'land' | 'permanent' | 'artifact' | 'creature' | 'nonbasic-land';
    readonly whose: 'everyone' | 'you';
    readonly whileUntapped?: true;
  };
  /**
   * "You may play an additional land on each of your turns" (1), "… two additional lands …" (2) —
   * D648, CR 305.2. Added live by `landDropsFor` while the permanent is on its controller's
   * battlefield with its abilities; several stack.
   */
  readonly additionalLands?: number;
  /**
   * "Each player may play an additional land on each of their turns" (D785): Rites of Flourishing,
   * Ghirapur Orrery's first line. The same drop, handed to every seat while the permanent is on any
   * battlefield with its abilities (`landDropsFor`).
   */
  readonly additionalLandsEach?: number;
  /**
   * "Creatures your opponents control enter tapped" (D787): Authority of the Consuls, Thalia, Heretic
   * Cathar ("creatures and nonbasic lands"), Blind Obedience ("artifacts and creatures"), Archon of
   * Emeria ("nonbasic lands"). The kinds of permanent that arrive tapped on every other seat's
   * battlefield while this one is on its controller's with its abilities — the same replacement as
   * `entersTapped` (CR 614.1c), asked of the board as each permanent arrives.
   */
  /**
   * Limits on casting spells (D788), live while the permanent is on the battlefield with its
   * abilities, asked by `castProhibition` where a cast is offered and where it is made:
   * - `each-one-spell`: "Each player can't cast more than one spell each turn" (Rule of Law,
   *   Eidolon of Rhetoric, High Noon); `each-one-noncreature`, the same for noncreature spells
   *   (Deafening Silence); `you-one-spell`, its controller only (Moderation, Yawgmoth's Agenda).
   * - `own-turn-only`: "Players can cast spells only during their own turns" (Dosan).
   * - `opponents-sorcery-speed`: "Each opponent can cast spells only any time they could cast a
   *   sorcery" (Teferi, Time Raveler). A cast an effect offers mid-resolution (cascade) is not one
   *   timed by its caster and still happens.
   * - `opponents-no-spells-your-turn`: "Your opponents can't cast spells during your turn"
   *   (Dragonlord Dromoka, and Grand Abolisher's first half).
   * - `opponents-no-abilities-your-turn`: Grand Abolisher's and Myrel's second half, "… or
   *   activate abilities of artifacts, creatures, or enchantments", asked by `abilityProhibition`.
   */
  readonly castLimits?: readonly CastLimit[];
  readonly opponentsEnterTapped?: readonly ('artifact' | 'creature' | 'land' | 'nonbasic-land')[];
  /**
   * Everyone's, its controller's too (D2259): "Nonbasic lands enter tapped" (Zhao, the Moon Slayer),
   * "Artifacts and lands enter tapped" (Root Maze), "Permanents enter tapped" (Orb of Dreams).
   */
  readonly allEnterTapped?: readonly ('artifact' | 'creature' | 'land' | 'nonbasic-land' | 'permanent')[];
  /**
   * "Lands you control enter untapped" (D1604, Spelunking, Horizon Explorer, Warp Speed), and "Gates
   * you control enter untapped" (Gond Gate): `land`, or a land subtype. Applied last among the
   * replacements on an arrival, as its controller would order them (CR 616.1), so it wins over the
   * land's own "enters tapped" and over an opponent's "enter tapped".
   */
  readonly ownEnterUntapped?: readonly string[];
  /**
   * "You may play lands from your graveyard" (D648) — Crucible of Worlds, Ramunap Excavator. Read
   * live by `landZonesFor`: the land plays offered, and `playLand`, include the controller's
   * graveyard while one is on their battlefield with its abilities.
   */
  readonly landsFromGraveyard?: true;
  /**
   * "Play with the top card of your library revealed." (D649) — Courser of Kruphix, Oracle of Mul
   * Daya, Future Sight. While one is on its controller's battlefield, the view shows everybody that
   * seat's top card (`SeatView.libraryTop`).
   */
  readonly topRevealed?: true;
  /**
   * "Players play with the top card of their libraries revealed." (D1663) — Field of Dreams, Lantern
   * of Insight, Wizened Snitches: every player's top card, as `topRevealed` shows its controller's.
   */
  readonly topsRevealed?: true;
  /**
   * "Play with your hand revealed" (`you`, Enduring Renewal), "Your opponents play with their hands
   * revealed" (`opponents`, Telepathy, Seer's Vision), "Players play with their hands revealed"
   * (`all`, Revelation, Wandering Eye, Zur's Weirding) (D1663). Only what a viewer may see changes.
   */
  readonly handsRevealed?: 'you' | 'opponents' | 'all';
  /**
   * "You may play lands from the top of your library." (D649) — Courser, Oracle. The top card, when
   * it is a land, is offered as a land drop and accepted by `playLand`.
   */
  readonly landsFromTop?: true;
  /**
   * A Class's statics that `staticsOf` reads (D2020): the level each of these keys starts to apply
   * at ("{1}{G}: Level 2 / You may play an additional land on each of your turns"). Below it the key
   * is left out of the script `staticsOf` hands on. Only `additionalLands`, `lookAtTop`,
   * `landsFromTop` and `spellsFromTop`, the keys that are read through it alone.
   */
  readonly classLevelKeys?: Readonly<Partial<Record<'additionalLands' | 'lookAtTop' | 'landsFromTop' | 'spellsFromTop', number>>>;
  /**
   * "You may cast <kind> spells from the top of your library." (D731) — Future Sight, Mystic Forge,
   * Vizier of the Menagerie, Bolas's Citadel. The top card, when `applies` holds of it, is offered
   * as a cast at its ordinary timing. With `payLife`, Bolas's Citadel's "pay life equal to its mana
   * value rather than pay its mana cost": the only cost this permission offers.
   */
  readonly spellsFromTop?: readonly {
    readonly applies: (card: CardDef) => boolean;
    readonly payLife?: true;
  }[];
  /**
   * "You may look at the top card of your library any time." (D731) — Bolas's Citadel, Vizier of
   * the Menagerie, Mystic Forge. The controller's own view shows their top card; nobody else's does.
   */
  readonly lookAtTop?: true;
  /**
   * "This spell's whole effect is mana": a ritual, and Dark Ritual is the only one in the pool.
   *
   * Nothing in the engine reads it — the mana goes in the pool through `addToPool` like any other
   * mana, and the solver never needs to know where it came from. It is here for the *bot*, which
   * does: mana empties at the end of the step (CR 500.4), so a ritual cast with nothing to spend
   * it on is a card put in the graveyard for nothing, and the search has no other way to tell a
   * spell that did nothing from a spell whose effect it cannot see. Measured before the bot knew:
   * cast 35 times in 120 unsteered games, followed by a spell in the same step 3 times.
   *
   * Declared rather than inferred because inferring it is wrong twice over: the pool in a
   * simulated line can be empty because the step ended, and a permanent that makes mana is a
   * different card that the evaluation already prices correctly.
   */
  readonly makesMana?: boolean;
  /**
   * X is a **number to match**, not an amount of effect: bigger is not better.
   *
   * Declared for the bot, which otherwise casts every X spell for as much as its mana allows —
   * right for a Fireball and a Mind Spring, and nonsense for a Chalice of the Void, where X is the
   * mana value the card then answers. A Chalice cast for four stops nothing anybody plays; a
   * person casts it on one.
   *
   * The search cannot tell the difference on its own, for the reason every other rule in that
   * family exists: the board after the cast is a permanent with some counters on it either way,
   * and what the number is *worth* is a fact about the cards the opponents are holding. So the
   * number is chosen from what they have actually shown. See `xToMatch` in `bot.ts`.
   */
  readonly xIsANumberToMatch?: boolean;
  /**
   * "This spell's whole effect is to prevent combat damage" — a Fog, and its white reprint.
   *
   * Declared for the bot, like `makesMana`, and for the same reason twice over. A Fog cast with
   * nothing attacking is a card in the graveyard, and the evaluation sees a card leaving the hand
   * either way; and the state *after* the cast cannot be asked, because with auto-pass on a spell
   * nobody can respond to resolves inside the same action and the engine keeps passing — a line
   * that ends the turn has already expired the effect the question was about. That mistake was
   * made first, measured (21 Fogs cast, 11 of them into an empty board) and replaced by this.
   *
   * Not on Maze of Ith, which needs no flag: its ability can only target an attacking creature, so
   * the engine does not offer it when there is nothing to prevent.
   */
  readonly preventsDamage?: boolean;
  /**
   * "This card's whole point is to become a copy of a creature" — a Clone.
   *
   * The sixth of the family, and the one whose waste is the most literal: a Clone cast with nothing
   * on the battlefield to copy is a 0/0 that dies as it arrives, four mana for a card in the
   * graveyard. The search should see that — it plays the cast out and the state-based actions kill
   * it inside the same action — and measured over 24 duels it mostly does: nine Clones cast, eight
   * of them with a creature on the table and one into an empty board. The one is the auto-pass trap
   * again, so the board is asked instead of the state after.
   */
  readonly copiesACreature?: boolean;
  /**
   * "This card's whole effect is to remove a creature" — a Doom Blade, a Pacifism, a Turn to Frog.
   *
   * The seventh of the family, and the one found by *playing the mistake out* rather than by
   * counting it. Over 60 duels the bot aimed removal at its own creature seven times, and six of
   * those had **no enemy creature on the board at all**: a Doom Blade on its own Talrand, a
   * Pacifism on its own Serra Angel, a Swords to Plowshares on its own Soul Warden. So the waste
   * is not a mis-aimed spell — it is a spell cast when there was nothing to kill, and the only
   * legal target left was its own side.
   *
   * The search cannot see it for the reason the whole family exists: killing your own creature
   * scores worse than passing, but with auto-pass on, the state after a one-mana instant can be a
   * turn later, and two positions a turn apart do not compare. So the board is asked instead: is
   * there a creature this seat does not control?
   *
   * Not for a card that is good without a creature to kill. A Lightning Bolt can hit a player, a
   * Man-o'-War is a body, and an Unsummon aimed at your own creature is a trick that saves it from
   * removal — none of those is this flag.
   */
  readonly removesACreature?: boolean;
  /**
   * "This body is not a permanent" — it sacrifices itself at the beginning of the end step.
   *
   * A Ball Lightning, a Hellspark Elemental: six or four damage once, and then the card is gone. The
   * sacrifice is **printed text rather than a keyword**, so it is a trigger like any other and this
   * flag changes nothing the engine does — the trigger does all of the work, and a card declaring
   * the flag without the trigger would be a lie a test catches.
   *
   * What it is for is the bot, which cannot otherwise know. `creatureValue` is power, toughness and
   * keywords and `seatValue` counts permanents; **nothing in the evaluation reads a clock**, so a
   * creature that is sacrificed in an hour's time scores as a creature you keep. That costs the bot
   * a specific, provable mistake rather than a judgement: measured over 936 games
   * (`scripts/measure/leaving-creatures.mjs`), it declined 18 attacks with a Ball Lightning or a
   * Hellspark Elemental that was going to die at the end of that same turn — holding back a creature
   * it could not hold, which is the whole card thrown away.
   *
   * Deliberately **not** the same question as "does it have a countdown". A vanishing creature with
   * one counter left is still there to block on the opponent's turn, and a *dashed* creature returns
   * to its owner's **hand**, so losing either in combat costs something real. This flag is only for
   * a body that will not exist after this turn however the combat goes, which is what makes the
   * conclusion a dominance argument instead of a weight.
   */
  readonly leavesAtEndOfTurn?: boolean;
  /**
   * "This spell's whole effect is to keep one of your own creatures alive" — a protection trick.
   *
   * The third of the family, and the one whose measurement was the most lopsided: 64 cast across
   * 160 games and **60 of them with nothing on the stack and no combat in progress**, which is a
   * card thrown away to give a creature +2/+2 until end of turn for no reason at all.
   *
   * It is not the search's fault. The evaluation sees a creature get bigger and a card leave the
   * hand, and both of those are true; what it cannot see is that the bigger creature stops being
   * bigger in a minute. The *board* can say whether the card could matter — is something pointing
   * at one of my creatures, or is there a combat with one of my creatures in it — and that is a
   * fact rather than a weight, which is the line D74 drew.
   *
   * The rule also does something the measurement did not predict: it leaves the card in hand for
   * the moment it is for. Held rather than spent, the search finds it when an opponent's removal
   * is on the stack, because then "cast it" and "pass" play out to different boards.
   */
  readonly protectsACreature?: boolean;
  /**
   * "This spell's whole effect wears off at end of turn" — a pump.
   *
   * The fourth and last of the family, and the one with the widest measurement behind it. Across
   * 160 unsteered games the five pumps in the pool were cast 95 times and **not once during a
   * combat**: 59 of them in the caster's own upkeep or draw step, before a land had been played,
   * on a board where nothing could possibly be attacking.
   *
   * It is the search's horizon rather than its judgement. A cast is scored with `simulate`, which
   * stops when the stack empties, so "+3/+3 until end of turn" is read as a creature that is
   * bigger *now*; the combat it was printed for is past where the simulation looks.
   * `scoreDeclaration` does play through combat, which is why the same bot blocks and attacks
   * well — the gap is only on the cast.
   *
   * So the rule is not "a pump is bad" but **"do not spend now what you can spend better later"**.
   * An instant can wait for blockers; a sorcery cannot wait past this main phase, so one is
   * allowed precombat when there is something to attack with. The bot held nothing back before
   * this and has no other way to learn it: the card is gone two steps before the question.
   */
  readonly expiresAtEndOfTurn?: boolean;
  /**
   * "This spell's whole effect is to goad other people's creatures" — Disrupt Decorum.
   *
   * The fifth of the family and the only one that is about the *table* rather than the board: goad
   * makes a creature attack somebody other than you, so with one opponent there is nobody else and
   * the card does the opposite of what it is for. Paying four mana to be attacked is not a line a
   * search can find its way out of either, because `simulate` stops at the end of this combat and
   * the attack goad forces comes on somebody else's turn — the same horizon that hid the pumps.
   *
   * Declared rather than inferred for the usual reason: "it goads" is a fact about the card, while
   * "there is more than one opponent" is a fact about the board, and the bot asks the board.
   */
  readonly goadsOpponents?: boolean;
  /**
   * What this Equipment gives the creature it is attached to.
   *
   * Declared rather than left inside the equip ability's own effect, because other cards read it:
   * a commander that moves every Equipment you control onto itself has to know what each of them
   * does, and a bonus closed over by one function cannot be asked.
   */
  readonly equipBonus?: PumpOptions;
  /**
   * "Enters the battlefield with N counters on it" (CR 614.1c), where N may be the X it was cast
   * for. A permanent that arrives any other way — reanimated, copied, made as a token — enters
   * with X of zero, which is the rule and not a shortcut.
   */
  readonly entersWith?: {
    readonly counter: string;
    readonly amount: number | 'x';
    /**
     * With `amount: 'x'` (D1514): the X is the mana spent on its spell rather than the X chosen.
     * "Marath enters with a number of +1/+1 counters on it equal to the amount of mana spent to cast
     * it." Known only to the spell that was cast, as an X is, so anything else arriving gets none.
     */
    readonly spent?: true;
    /**
     * With `amount: 'x'` (D1780): the instant and sorcery cards delve exiled to cast it, Murktide
     * Regent's "for each instant and sorcery card exiled with it". Anything arriving without being
     * cast that way gets none.
     */
    readonly delvedInstantsAndSorceries?: true;
    /**
     * "~ enters with a +1/+1 counter on it if you attacked this turn" (D1046): asked as it arrives,
     * of the table, with no event behind it. Only a printed number takes one.
     */
    readonly if?: ConditionFn;
    /**
     * "… a +1/+1 counter on it for each other creature you control" (D1047): `amount` per thing
     * counted, as it arrives. Only counts that cannot include the permanent itself are read, because
     * the arrival pass runs with it already on the battlefield.
     */
    readonly per?: (c: EffectContext) => number;
  };
  /**
   * Bloodthirst N (CR 702.54a): this creature enters with N +1/+1 counters **if an opponent was
   * dealt damage this turn**.
   *
   * Its own field rather than a condition bolted onto `entersWith`, because the two are read by
   * different cards for different reasons and one of them is unconditional: a Triskelion always
   * has its counters, and a reader of `entersWith` should not have to ask whether it does. The
   * condition is the engine's `damagedThisTurn` — damage, not life lost, which is a different
   * record for the reason that field's docblock gives.
   */
  readonly bloodthirst?: number;
  /**
   * "Each other <kind> you control enters with an additional +1/+1 counter on it" (D1285): Renata,
   * Grumgully, Bramblewood Paragon, Sage of Fables, Oona's Blackguard. A replacement this permanent
   * makes on other permanents' arrival under its controller (CR 614.1c), applied by the arrival pass
   * beside the arriving permanent's own `entersWith`. Not to a permanent entering at the same time
   * as this one (CR 614.12), and never to itself.
   */
  readonly othersEnterWith?: {
    readonly counter: string;
    readonly amount: number;
    /**
     * "A number of additional +1/+1 counters on it equal to ~'s power" (D1739, Master Biomancer,
     * Arwen's toughness): the amount measured off the source as the other permanent arrives, in place
     * of `amount`. Nothing below 0.
     */
    readonly amountOf?: (state: GameState, source: string) => number;
    /** Asked of the arriving permanent; `source` is the permanent making the replacement (D1286). */
    readonly fits: (state: GameState, id: string, source: string) => boolean;
  };
  /**
   * "If it's neither day nor night, it becomes day as ~ enters" (D593) — a replacement on the
   * arrival, so it is day before anything that watches the entry looks.
   */
  readonly becomesDayAsItEnters?: true;
  /**
   * **Riot** and **unleash** (CR 702.136a, 702.98a): a choice made as the permanent enters.
   *
   * Both are replacement effects with a question in them — riot is "enters with your choice of a
   * +1/+1 counter or haste", unleash is "you may have this enter with a +1/+1 counter" — so neither
   * is a trigger and neither can be responded to. The question is the spell's one resolution
   * `decisions` entry, asked before the permanent moves, and this field tells the arrival what the
   * answer means: `ENTERS_COUNTER_OPTION` is a counter for either, and anything else is haste for
   * riot and nothing for unleash.
   *
   * Unleash's other half — "can't block as long as it has a +1/+1 counter on it" — is an ordinary
   * conditional static and lives in `statics`, where a counter from any source turns it on, which
   * is what the card says.
   */
  /**
   * `'read-ahead'` (D1396, CR 714.3b): a Saga whose controller chooses a chapter as it enters, the
   * answer being "Chapter I" to its last. It starts with that many lore counters, and only that
   * chapter triggers; the ones before it are skipped.
   */
  readonly entersChoice?: 'riot' | 'unleash' | 'creature-type' | 'color' | 'card-name' | 'number' | 'tribute' | 'read-ahead'
    /** "As ~ enters, choose an opponent" (D1985): kept as `chosen.player`. */
    | 'opponent';
  /**
   * Tribute N (D1374, CR 702.104a): "As this creature enters, an opponent of your choice may put N
   * +1/+1 counters on it." The number, with `entersChoice: 'tribute'` and the opponent's yes-or-no
   * as the spell's one question. Paid, the counters and the `TRIBUTED` marker go on as it arrives,
   * for "if tribute wasn't paid".
   */
  readonly tribute?: number;
  /**
   * Kicker: an optional additional cost, announced as the spell is cast (CR 702.32a).
   *
   * The third member of the family that already holds X and modes, and for the same reason: it is
   * chosen at cast time, both players can see it on the stack, and what it does cannot be decided
   * on resolution without letting a player counter a spell they could not read. The effect reads
   * `ctx.kicked` and branches — one effect function per card rather than two, because a kicked
   * spell is usually the same spell with a number changed.
   */
  readonly kicker?: {
    /** The extra mana, in the printed `{3}` form, on top of the card's own cost. */
    readonly cost: string;
    /** As printed: "Kicker {3}". */
    readonly description: string;
    /**
     * The second kicker of "Kicker {1}{U} and/or {B}" (D1099, CR 702.32b): either, both or neither
     * may be paid, and the card asks which ("if it was kicked with its {B} kicker").
     */
    readonly second?: { readonly cost: string };
    /**
     * Multikicker (D1100, CR 702.33a): the cost may be paid any number of times, and the card
     * counts them ("for each time it was kicked"). The count travels as `kickCount`.
     */
    readonly multi?: true;
    /**
     * A gift (D1096, CR 702.174), carried on the kicker's machinery: "promise a gift" is a free
     * announced choice that the spell's text reads as "if the gift was promised". Not a kicker
     * for anything that watches kicked spells.
     */
    readonly gift?: true;
    /**
     * Bargain (D1471, CR 702.166): "You may sacrifice an artifact, enchantment, or token as you cast
     * this spell", read on the kicker's machinery as gift is. Not a kicker to anything that watches
     * kicked spells.
     */
    readonly bargain?: true;
    /**
     * "As an additional cost to cast this spell, you may blight N" (D1885): an optional blight
     * announced with the spell, on the kicker's machinery as bargain is; "if this spell's additional
     * cost was paid" reads as "if this spell was kicked". The creature is the caster's sturdiest
     * (`blightPlan`), and the kicked cast is offered only with one. Not a kicker to anything that
     * watches kicked spells.
     */
    readonly blight?: number;
    /**
     * "As an additional cost to cast this spell, you may behold a Dragon" and "… you may reveal a
     * Dragon card from your hand" (D1827, CR 701.4): a free announced reveal, on the kicker's machinery
     * as gift is. Offered only when the caster has another card of the type in hand or a permanent of
     * it (`canBehold`): the reveal cards ask "if you revealed a Dragon card **or controlled a Dragon**".
     * Not a kicker for anything that watches kicked spells.
     */
    readonly behold?: { readonly subtype: string; readonly creature?: true };
    /**
     * A kicker paid in something besides mana (D1103): "Kicker—Sacrifice a creature.",
     * "Kicker—{2}{R}, Sacrifice a land.", "Kicker—Pay 3 life." The mana part, if any, is `cost`
     * (`{0}` when there is none); this is the rest, paid on the kicked cast only, the way
     * `additionalCost` is paid on every cast. A sacrifice or a life payment.
     */
    readonly additional?: Extract<NonNullable<CardScript['additionalCost']>, { readonly sacrifice: unknown } | { readonly life: number } | { readonly exileFromGraveyard: unknown }>;
  };
  /**
   * "If this was kicked, it enters with N +1/+1 counters on it [and with haste]" (D561).
   *
   * `entersWith` behind the kicker rather than a condition bolted onto it, for the reason
   * `bloodthirst` is its own field: `entersWith` is unconditional and is applied to **every**
   * arrival (D560), and this is applied only to a spell that was cast and kicked — the one place
   * that knows. A creature put onto the battlefield any other way was not kicked.
   *
   * The keywords are the "and with flying" tail five legal cards print. They are the creature's
   * for as long as it is this object, like riot's haste.
   */
  readonly kickedEntersWith?: {
    readonly counter: string;
    readonly amount: number;
    readonly keywords?: readonly Keyword[];
  };
  /**
   * The same, per kicker of a double kicker (D1099): "If ~ was kicked with its {1}{U} kicker, it
   * enters with two +1/+1 counters on it and with flying" (the Apocalypse volvers).
   */
  readonly kickerEntersWith?: readonly {
    readonly by: 'first' | 'second';
    readonly counter: string;
    readonly amount: number;
    readonly keywords?: readonly Keyword[];
  }[];
  /**
   * Buyback: an optional additional cost that changes where the card **goes** (CR 702.26).
   *
   * The kicker's twin and its opposite in the one way that matters. Both are extra mana announced
   * as the spell is cast, both are a second row on the same card at a higher price, and both are
   * read off the stack object so an opponent can see what they are answering. The difference is
   * what they buy: a kicker changes what the spell *does*, and this changes where the card ends up
   * when it is finished — its owner's hand instead of their graveyard.
   *
   * So the effect never reads it. `ctx.kicked` exists because a kicked spell is a different spell;
   * there is no `ctx.boughtBack`, because a bought-back spell is the same spell you get to keep.
   *
   * Two things it is not. It is not a cost that can be paid on a **permanent** spell — a creature
   * that resolves becomes a permanent and never leaves the stack for a graveyard at all, so the
   * cost would buy nothing; `legalActions` offers the row only on an instant or a sorcery and the
   * cast refuses it otherwise. And it does nothing for a spell that is **countered**: the card goes
   * to the graveyard like any other, because the promise is about resolving. See
   * `StackObject.boughtBack`, which is where both of those are enforced.
   */
  readonly buyback?: {
    /** The extra mana, in the printed `{3}` form, on top of the card's own cost. */
    readonly cost: string;
    /** As printed: "Buyback {3}". */
    readonly description: string;
    /**
     * A buyback paid in something besides mana (D1435): "Buyback—Sacrifice a land." (Constant
     * Mists), "Buyback—Pay 4 life." The mana part, if any, is `cost` (empty when there is none);
     * this is the rest, paid on the bought-back cast only, in the vocabulary of `kicker.additional`.
     */
    readonly additional?: NonNullable<NonNullable<CardScript['kicker']>['additional']>;
  };
  /**
   * Echo: in the first upkeep after it came under your control, pay again or sacrifice it
   * (CR 702.29).
   *
   * Every other cost in this engine is one a player **chooses** to pay — a cast, an activation, a
   * kicker, a replicate, a ward, an extort. This is the first the *game* asks for: the question
   * arrives on its own in a step nobody was planning to act in, and the consequence of declining is
   * imposed by the rules rather than being "you do not get the thing". So it is the first question
   * here whose "no" **destroys the permanent that asked it**.
   *
   * The field is read in two places and does nothing on its own. `echoDue` is set on the instance
   * wherever a permanent comes under a controller's control, so the trigger knows which upkeep is
   * the one; and the trigger itself is an ordinary `step` trigger built by `echo()` in `scripts.ts`,
   * because everything it needs already existed — a question with a price on one answer
   * (`ChoiceDecisionSpec.payIfChosen`) and an intervening-if condition (`TriggerDef.condition`).
   *
   * What that buys is the half nobody has to write: **a cost that cannot be paid is not offered**,
   * so a player tapped out in their own upkeep is not asked a question with one button — the
   * permanent simply goes, with the words said through the same channel every other unaskable
   * question uses.
   */
  readonly echo?: {
    /** The echo cost, in the printed `{2}{G}` form. Usually the card's own mana cost. */
    readonly cost: string;
  };
  /**
   * Cumulative upkeep: an age counter each upkeep, then that cost **for each counter**
   * (CR 702.24).
   *
   * Echo's shape with a price that climbs, and the reason `DecisionSpecOf` exists: the words, the
   * prompt and the cost are facts about this resolution rather than about the card, so the question
   * is computed when it is asked. Unlike echo there is no flag and no "once" — it is asked every
   * upkeep for as long as the permanent is there, and the keyword *is* the climb.
   *
   * Read nowhere but the card that declares it, like `echo`: the trigger built by
   * `cumulativeUpkeepTrigger` carries the behaviour. It is here so the pool can be audited for the
   * keyword and so the table can say what a permanent owes.
   */
  readonly cumulativeUpkeep?: {
    /** One lot of the upkeep cost, in the printed `{1}` form; the climb multiplies it. */
    readonly cost: string;
    /** Or one lot of life (D716): Glacial Chasm's "Pay 2 life". `cost` is then empty. */
    readonly life?: number;
  };
  /**
   * Split second: while this spell is on the stack, nobody may cast a spell or activate an ability
   * that is not a mana ability (CR 702.19).
   *
   * The first thing in this pool that restricts what a player may do **because of what is on the
   * stack**, which makes it the first rule here that is about the stack rather than about a card.
   * Everything else that stops a play reads the board, the step or the seat.
   *
   * What it is not is uncounterable. A split-second spell can be countered by anything already on
   * the stack, by a permanent's static answer, and by a triggered ability — Chalice of the Void
   * counters it on cast and does not care in the slightest. In this pool, where every answer to a
   * spell is a *cast* counterspell, that distinction has one consequence in practice and the rule
   * still has to be the rule rather than the consequence.
   *
   * Mana abilities are the exception written into the rule, and they matter: a player who had to
   * tap a land to pay for something else can still do it, which is why the gate reads
   * `AbilityDef.produces` rather than refusing every activation.
   *
   * Read by `legalActions`, which is the one place that decides what a seat may do. A card declares
   * it and nothing else needs to know.
   */
  /**
   * Modular N: this enters with N +1/+1 counters, and when it dies you may move them to another
   * artifact creature (CR 702.43).
   *
   * The first ability in this pool that **moves** counters off a dying permanent rather than
   * reading them, which is what makes it interesting: a card leaving the battlefield loses its
   * counters as it goes, so the number has to come from what was true when it died. That is exactly
   * what `StackObject.subjectCounters` was built for, two keywords ago, for the other shape of the
   * same problem — "for each +1/+1 counter on it" on a creature that is already in a graveyard.
   *
   * It also makes the pool's first printed **0/0**: a modular creature is alive only because of its
   * own counters, which means a Turn to Frog on one kills it, and a −1/−1 counter from a Contagion
   * Clasp cancels a +1/+1 and takes it with it.
   *
   * Read nowhere but the card that declares it, like `echo` and `ninjutsu`: `entersWith` puts the
   * counters on and the trigger `modularTrigger` builds moves them. It is here so the pool can be
   * audited for the keyword.
   */
  readonly modular?: {
    /** Counters it enters with, and — barring anything else — the number that moves on. */
    readonly count: number;
  };
  /**
   * Ninjutsu: swap an unblocked attacker for this card, mid-combat (CR 702.49).
   *
   * Read nowhere but the card that declares it, like `echo` and `splitSecond`: the ability in
   * `abilities` carries the behaviour, with `AbilityCost.returnsUnblockedAttacker` as its cost. It
   * is here so the pool can be audited for the keyword.
   */
  readonly ninjutsu?: {
    /** The mana half of the cost, in the printed `{1}{U}` form. */
    readonly cost: string;
  };
  readonly splitSecond?: true;
  /**
   * "This spell can't be countered." (CR 701.5a, and the "can't" of CR 101.2.)
   *
   * Declared on the **script** and copied onto the stack object as the spell is cast, which is the
   * only arrangement that works: `counterSpell` lives in `effects.ts`, and `effects.ts` cannot
   * reach `scriptForCard` — `derive.ts` imports `compile.ts`, which imports `scripts.ts`, which
   * imports `effects.ts`. So the flag travels the way `x`, `flashback` and `answering` already do,
   * on `StackObject`, read at the moment the caster has the script in hand.
   *
   * It is a flag rather than a dropped line because dropping it makes the card **worse** than
   * printed — answerable when it should not be — and a reading that is wrong in the generous
   * direction is still wrong (D259, D362).
   */
  readonly cantBeCountered?: true;
  /**
   * Vanishing N: this permanent arrives with N time counters and spends one each of your upkeeps,
   * and when the **last one is removed** it is sacrificed (CR 702.63).
   *
   * A clock the owner can read, which is the half the keyword was printed for: fading says the same
   * thing in a way players kept miscounting, so vanishing was given the number people actually
   * wanted — the number of your turns you get. See `fading` for the one-turn difference and
   * `vanishingTrigger` for where it lives.
   *
   * Read nowhere but the card that declares it, like `echo`: the counters come from `entersWith`
   * and the clock is the trigger `vanishingTrigger` builds. It is here so the pool can be audited
   * for the keyword.
   */
  readonly vanishing?: {
    /** Time counters it enters with, which is how many of your turns it gets. */
    readonly count: number;
  };
  /**
   * Fading N: the same clock as vanishing, sacrificed when a counter **cannot** be removed
   * (CR 702.32).
   *
   * Which is one turn longer than it reads, and that is the whole history of the two keywords. A
   * fading 3 creature spends its three counters over three of your upkeeps and is still there — it
   * goes on the fourth, when there is nothing left to remove. So fading N and vanishing N+1 give a
   * player exactly the same number of turns, and the second wording is the one that says so.
   *
   * Read nowhere but the card that declares it, like `vanishing`.
   */
  readonly fading?: {
    /** Fade counters it enters with; it gets one more of your turns than this number. */
    readonly count: number;
  };
  /**
   * Level up: pay to put a level counter on this creature, at sorcery speed (CR 702.87).
   *
   * Only the **ability** is here. What the creature *becomes* at each level is printed data and
   * lives on the definition as `CardDef.levelBands`, read by `characteristics.ts` — the module that
   * turns printed values into current ones, and the one place a script cannot reach back into.
   *
   * So this field is the cost and nothing else, and `levelUpAbility` builds the one ability every
   * leveler has: sorcery speed, repeatable, and no cap. The counters simply accumulate, which is
   * what the printed cards do — a Student of Warfare with nine level counters is in its last band
   * and the tenth counter changes nothing, and that is not a rule the engine has to know.
   *
   * Read nowhere but the card that declares it, like `echo` and `cumulativeUpkeep`: the ability
   * `levelUpAbility` builds, listed in `abilities`, is what the engine offers and charges for. It is
   * here so the pool can be audited for the keyword, and so the table can say what a creature's next
   * level costs without going through the ability list to find out.
   */
  readonly levelUp?: {
    /** The level-up cost, in the printed `{W}` form. */
    readonly cost: string;
  };
  /**
   * Flashback: a second casting, out of the graveyard, for a different cost (CR 702.33).
   *
   * The second zone a spell is ever cast *from* in this engine — the command zone was the first,
   * and that one was a whole missing branch of `legalActions` when it went in. What makes flashback
   * more than a cost is the end of it: the card is **exiled instead of going anywhere else** as it
   * leaves the stack, countered or resolved, which is what stops a one-mana spell being an engine.
   *
   * Replaces the printed cost rather than adding to it, unlike the kicker, and keeps the card's own
   * timing: a sorcery with flashback is still a sorcery.
   */
  readonly flashback?: {
    /** The whole cost of the flashback casting, in the printed `{2}{U}` form. */
    readonly cost: string;
    /**
     * Jump-start (D908, CR 702.133a): "You may cast this card from your graveyard by discarding a
     * card in addition to paying its other costs. Then exile this card." Flashback for the card's
     * own mana cost, with D585's discard asked of the graveyard casting only.
     */
    readonly discard?: true;
    /** Jump-start's cost is the card's own mana cost (D908), read by `flashbackCostOf`. */
    readonly ownManaCost?: true;
    /**
     * A flashback paid partly in something besides mana (D1434): "Flashback—{1}{B}, Pay 3 life.",
     * "Flashback—Sacrifice a creature.", "Flashback—{R}{R}, Sacrifice a Mountain." The mana part is
     * `cost` (`{0}` when there is none); this is the rest, paid on the graveyard casting only, in
     * the vocabulary of `kicker.additional`.
     */
    readonly additional?: NonNullable<NonNullable<CardScript['kicker']>['additional']>;
    /**
     * Harmonize (D1478, CR 702.180): "Harmonize {4}{G} (You may cast this card from your graveyard
     * for its harmonize cost. You may tap a creature you control to reduce that cost by {X}, where
     * X is its power. Then exile this spell.)" A flashback for `cost`, with one creature tapped as
     * it is cast to take its power off the generic part (`harmonizePlan`).
     */
    readonly harmonize?: true;
  };
  /**
   * Escape: cast this from your graveyard for a cost that is partly mana and partly cards
   * (CR 702.139).
   *
   * The same zone flashback cast from and a different kind of cost. Flashback replaced the mana and
   * nothing else; escape says "Escape—{2}{R}{R}, Exile three other cards from your graveyard", and
   * the second half of that is the engine's first cost paid out of a **zone** rather than out of
   * the board or the mana pool. Everything already in the engine that pays a cost pays it with
   * something on the battlefield (tap it, sacrifice it, crew with it) or with a life total; the
   * graveyard was a place cards went, and escape is what makes it a resource.
   *
   * It is an **alternative cost**, so it replaces the printed one and nothing else is paid with it
   * — no kicker, no flashback, no commander tax. And unlike flashback the card is not exiled as it
   * leaves the stack: a Phoenix that escaped is an ordinary permanent, and when it dies it goes to
   * the graveyard it came from, ready to escape again for the price of three more cards. That
   * difference is the whole balance of the mechanic, and it is why escape has no `flashback` flag
   * on the stack object.
   *
   * **"Other" is load-bearing.** The card being cast is in the graveyard too, and it is not one of
   * the cards exiled for its own cost — a Phoenix of Ash with exactly three cards in the graveyard
   * including itself cannot escape, and the engine does not offer it. That is CR 601.2h territory:
   * a cost that cannot be paid is not a cost you may pay, so the play is absent rather than
   * offered and refused.
   *
   * Which cards go is the engine's to decide, the way convoke's taps are — see `graveyardFodder`
   * for the order and why it prefers cards nothing else in the deck can use.
   */
  /**
   * **Retrace** (CR 702.81, D599): "You may cast this card from your graveyard by discarding a land
   * card in addition to paying its other costs." Flashback's zone, the printed cost, and D585's
   * discard as the additional cost, narrowed to land cards.
   */
  readonly retrace?: true;
  /**
   * "Instant and sorcery cards in your graveyard have retrace." (D1781, Wrenn and Six's emblem):
   * granted by a permanent or an emblem of its controller's to that player's own graveyard. See
   * `hasRetrace`.
   */
  readonly grantsRetrace?: 'instants-and-sorceries';
  /**
   * "Spells and abilities your opponents control can't cause you to sacrifice permanents." (D1782,
   * Sigarda, Host of Herons): a question asked of its controller on the battlefield whose prompt is
   * "Sacrifice …", for an opponent's spell or ability, offers nothing, so nothing is sacrificed.
   */
  readonly sacrificeProtection?: true;
  /**
   * "You may cast spells from your hand without paying their mana costs." (D1785, Omniscience):
   * every spell in its controller's hand is offered D653's free cast while this permanent stands.
   * See `castsFreeFromHand` in legalActions.ts.
   */
  readonly castsFreeFromHand?: true;
  /**
   * "You may pay {W}{U}{B}{R}{G} rather than pay the mana cost for spells that you cast." (D1804,
   * Fist of Suns, Jodah, Leyline of Mutation): every spell in its controller's hand is offered this
   * mana as D1251's alternative cost while this permanent stands. See `altCostFor` in legalActions.ts.
   */
  readonly spellsAltCost?: string;
  /**
   * The spells `spellsAltCost` is for, when the card names them (D1815, Rooftop Storm's "Zombie
   * creature spells"): a creature spell, of this creature type when one is printed.
   */
  readonly spellsAltCostFor?: { readonly creature: true; readonly subtype?: string };
  /**
   * **Aftermath** (CR 702.127, D1296), on a split card's second half: "Cast this spell only from your
   * graveyard. Then exile it." Never offered from the hand; offered from the graveyard with
   * `aftermath` on the cast, and exiled as it leaves the stack.
   */
  readonly aftermath?: true;
  readonly escape?: {
    /** The mana half, in the printed `{2}{R}{R}` form. */
    readonly cost: string;
    /** How many *other* cards leave the graveyard with it. */
    readonly exile: number;
    /** "~ escapes with N +1/+1 counters on it" (D577): only when it was cast this way. */
    readonly counters?: number;
    /**
     * Mayhem (D1480, CR 702.187): "Mayhem {1}{R} (You may cast this card from your graveyard for
     * {1}{R} if you discarded it this turn. Timing rules still apply.)" Escape's shape with no cards
     * exiled, offered only while `CardInstance.discardedTurn` is this turn.
     */
    readonly mayhem?: true;
    /**
     * Disturb (D1715, CR 702.146): "Disturb {4}{W}{W} (You may cast this card from your graveyard
     * transformed for its disturb cost.)" Escape's shape with no cards exiled, cast as the card's
     * back face (CR 702.146a), which is also what enters the battlefield. The back face prints
     * "If ~ would be put into a graveyard from anywhere, exile it instead" itself.
     */
    readonly disturb?: true;
  };
  /**
   * Delve: each card you exile from your graveyard while casting this pays for {1} (CR 702.112).
   *
   * The other half of escape's idea and the opposite shape. Escape is a fixed cost paid from a
   * fixed zone; delve is a **cost reduction of a size you choose as you cast**, which puts it in
   * the family X belongs to rather than the family flashback belongs to. A Gurmag Angler is a
   * {6}{B} 5/5 with eight cards in the graveyard and a {B} 5/5 with fourteen.
   *
   * Only generic mana, which is the rule rather than a simplification (CR 702.112a): a card
   * exiled this way pays for {1} and can never pay a coloured pip, so delving a {6}{B} spell
   * six times leaves {B} and never less.
   *
   * **The engine delves as little as it can get away with, not as much as it can.** The maximum
   * is free in mana and expensive in everything else — a graveyard is what the escape card, the
   * flashback card and the Gravedigger all spend — so `delvePlan` finds the *smallest* number of
   * cards that makes the spell castable and stops there. A player at a tabletop would make that
   * trade differently on different turns; an engine that always took the maximum would quietly
   * empty the resource two other mechanics in this pool are built on.
   */
  readonly delve?: true;
  /**
   * Foretell: {2} to exile this from your hand face down, and a cheaper cost to cast it later
   * (CR 702.143).
   *
   * The fourth zone a spell is cast *from* in this engine, after the hand, the command zone and the
   * graveyard — and the only one where the card is **hidden** while it waits. An opponent sees a
   * face-down card in exile and knows only that it is something, which is most of what the mechanic
   * is for.
   *
   * Two rules travel with it rather than being asked for separately. Foretelling is a special
   * action taken during your own turn, so it is sorcery-speed by nature; and a foretold card cannot
   * be cast on the turn it was foretold (CR 702.143b), which is why `CardInstance.foretoldTurn`
   * exists. Both are checked in one place rather than left to the scripts.
   *
   * The cost here **replaces** the printed one, like flashback and unlike the kicker — and unlike
   * flashback, the card is not exiled afterwards: it was already in exile and it goes to the
   * graveyard like any other spell.
   */
  readonly foretell?: {
    /** The cost of casting it out of exile, in the printed `{1}{U}` form. */
    readonly cost: string;
  };
  /**
   * Evoke: cast this creature for a cheaper cost, and sacrifice it as it arrives (CR 702.74).
   *
   * The first alternative cost in this engine that changes what happens to the permanent
   * **afterwards**. Flashback, escape and foretell each replaced a cost and were done with it; a
   * Mulldrifter cast for its evoke cost is still a Mulldrifter spell, still resolves onto the
   * battlefield, still draws two cards — and then goes away, which is the whole trade. So the
   * keyword is two halves that have to be kept together: the cost, here, and the sacrifice, which
   * is an ordinary triggered ability on the card itself.
   *
   * The sacrifice is **not** in this declaration, and that is deliberate. CR 702.74a words it as
   * "When this permanent enters, if its evoke cost was paid, sacrifice it" — a triggered ability
   * with an intervening-if clause, which is a shape the engine already has. So the card carries
   * `evokeSacrifice()` in its `triggers` and the engine's only job is to record, on the permanent
   * as it arrives, that the evoke cost was what paid for it. That record is the `EVOKED` counter,
   * for the reason unearth's is: a fact about this body rather than about the card, already
   * per-permanent, already serialised, already visible.
   *
   * Which means the ETB ability the card is actually in the deck for resolves **first** and the
   * sacrifice second, because both go on the stack together and the controller orders their own
   * (CR 603.3b) — the Mulldrifter draws its two cards and only then dies. A player who read the
   * other order would be reading a card nobody would play.
   */
  readonly evoke?: {
    /** The whole cost of an evoked casting, in the printed `{1}{U}` form. */
    readonly cost: string;
    /**
     * "Evoke—Exile a white card from your hand" (D1377): the Modern Horizons 2 Elementals. The
     * evoke cost is a card of this colour exiled from the hand, as a pitch spell's is (D691), and no
     * mana (`cost` is `{0}`).
     */
    readonly pitch?: Color;
  };
  /**
   * Dash: cast this creature for a cheaper cost, attack with it now, and give it back at the end
   * of the turn (CR 702.109).
   *
   * Evoke's mirror, and the second cost in this engine that changes what happens to the permanent
   * afterwards. Evoke buys the spell and gives up the body; dash buys the **body, this turn** and
   * gives up keeping it: the creature has haste, swings on the turn it arrives, and goes back to
   * its owner's hand at the beginning of the next end step — so it is the same card again next
   * turn, for the same price, and it can never be killed by anything that happens on somebody
   * else's turn.
   *
   * Both consequences are the engine's rather than the card's, which is the difference from evoke.
   * Evoke's sacrifice is a *triggered ability* printed on the card, so the card carries it; dash's
   * haste and return are part of the **resolution of the spell** (CR 702.109a) — nothing goes on
   * the stack, so nothing can be countered in between and no opponent gets a window. So
   * `completeResolution` grants the haste and schedules the return as the permanent arrives, and
   * what it writes on the permanent is the `DASHED` counter.
   *
   * The return is a **delayed trigger** (CR 603.7), which is the machinery unearth's end-step exile
   * already uses — and like unearth's, the ability lives on the card as the script's one `delayed`
   * trigger, so it gets a resolution path, a description and a place on the stack without a second
   * mechanism. A card declaring `dash` must carry exactly one, which `dashReturn()` is for and
   * which a test holds.
   */
  readonly dash?: {
    /** The whole cost of a dashed casting, in the printed `{1}{R}` form. */
    readonly cost: string;
    /**
     * Warp (D931, CR 702.185a): dash's alternative cost and end-step trigger with a different
     * ending. No haste; at the next end step the permanent is **exiled**, and its owner may cast it
     * from exile on a later turn (`playFromExile` `through: 'warped'`, for its printed cost).
     */
    readonly warp?: true;
    /**
     * Blitz (D933, CR 702.152a): dash's alternative cost with haste, "When this creature dies, draw
     * a card", and a **sacrifice** at the next end step rather than the return to hand. The draw is
     * the card's own dies trigger asking the `blitzed` marker as the creature last was on the
     * battlefield (CR 603.10a), because an ability granted to the permanent is not seen once it
     * has left.
     */
    readonly blitz?: true;
  };
  /**
   * Bestow: cast this creature as an **Aura** for a different cost, and get the creature back when
   * the creature it enchants leaves (CR 702.103).
   *
   * The third way to cast one card for a different cost, and the first where what arrives is a
   * different *kind of permanent*. Evoke and dash change what happens to the creature afterwards;
   * this one changes what the spell **is**: a bestowed Boon Satyr is an Aura spell on the stack,
   * so "counter target creature spell" misses it, and an Enchantment — Aura on the battlefield,
   * so a board wipe misses it too. It is not a creature at all while it is attached.
   *
   * And then the half the keyword is printed for: when the enchanted creature leaves, the Aura
   * **becomes a creature** where it stands rather than going to the graveyard (CR 702.103c). That
   * is the only rule in this engine that changes a permanent's type without the permanent moving,
   * and it is what makes bestow a creature with removal insurance rather than an Aura.
   *
   * `effect` is what the enchanted creature gets, in the same vocabulary `aura` uses — a bestowed
   * card has two bodies' worth of text and this is the one that applies to somebody else. The
   * target is not declared: every card printed with bestow says "enchant creature", so the engine
   * supplies that spec rather than letting thirty cards each spell it differently.
   */
  readonly bestow?: {
    /** The whole cost of a bestowed casting, in the printed `{3}{G}{G}` form. */
    readonly cost: string;
    /** What the enchanted creature gets while this is attached to it. */
    readonly effect: PumpOptions;
  };
  /**
   * Spectacle: a cheaper cost you may pay **only if an opponent lost life this turn**
   * (CR 702.137).
   *
   * The fourth alternative cost in this engine and the first with a *condition on the game's
   * history*. Evoke, dash and bestow are always on offer; this one has to be earned, and what earns
   * it is not on the board — a player on eighteen may have been on twenty a moment ago or for four
   * turns. So it needed the engine's second fact about a turn, after storm's spell count:
   * `GameState.lifeLostThisTurn`.
   *
   * "An opponent", not "a player": your own life does not pay for it, which is the rule and also
   * the whole shape of the card — a Skewer the Critics for {R} is the second half of an attack
   * rather than a card you cast on turn one.
   *
   * There is no second effect to declare. The spell does exactly what it does for its printed
   * cost; what the keyword changes is the price and the sentence on the row that says why it is
   * being offered.
   */
  readonly spectacle?: {
    /** The whole cost of a spectacle casting, in the printed `{R}` form. */
    readonly cost: string;
    /**
     * Surge (D928, CR 702.117a): the same alternative cost under a different condition, "if you've
     * cast another spell this turn" (no teammates at this table). The play, the flag and the
     * validation are spectacle's; only the condition and the words differ.
     */
    readonly surge?: true;
    /**
     * Prowl (D935, CR 702.76a): "if you dealt combat damage to a player this turn with a source
     * that shared a creature type with this spell". Freerunning (D935, CR 702.181a): "... with an
     * Assassin or a commander". Both are read off `combatHitsThisTurn`.
     */
    readonly prowl?: true;
    readonly freerunning?: true;
  };
  /**
   * Overload: pay more and the spell stops pointing at one thing and happens to everything
   * (CR 702.96).
   *
   * The fifth alternative cost here and the first that changes **what the spell does**. Evoke and
   * dash change what happens to the permanent afterwards; bestow changes what kind of object the
   * spell is; spectacle changes only the price. This one rewrites the text: "change each instance
   * of 'target' to 'each'", so a Mizzium Mortars for {1}{R} kills one creature and the same card
   * for {3}{R}{R}{R} kills all of theirs.
   *
   * Two consequences, and they are the reason the field holds an effect rather than a number.
   *
   * The spell **targets nothing** when it is overloaded, which is not a detail: it cannot be
   * Willbendered, a ward does not see it, "sacrifice this creature when it becomes the target of a
   * spell" never fires, and it does not fizzle when the one creature worth killing is saved. So the
   * alternative carries `specs: []` the way bestow carries its own, and the overloaded play asks
   * the player nothing.
   *
   * And the effect is a different effect, so the card writes it out. The printed `onResolve` reads
   * `cardTargets`, which is empty on an overloaded cast, so a shared effect that tried to serve
   * both halves would have to branch on a flag inside every such card — and a card whose two halves
   * are two functions is the honest shape, because the two halves are two different spells with one
   * name. `completeResolution` picks between them on the stack object's `overloaded`.
   *
   * It is dearer than printed, like the kicker, and replaces the printed cost, unlike the kicker.
   */
  /**
   * "If you control a commander, you may cast this spell without paying its mana cost." (D653) —
   * Fierce Guardianship, Deflecting Swat, Deadly Rollick, Flawless Maneuver, Obscuring Haze. An
   * alternative cost of nothing, offered while the caster controls a commander on the battlefield.
   */
  readonly freeWithCommander?: true;
  /**
   * "You may exile a blue card from your hand rather than pay this spell's mana cost" (D691): Force
   * of Will, Force of Negation, Snapback, Misdirection's kin. An alternative cost of one other card
   * of `colour` from the caster's hand, exiled as the spell is cast, plus `life` where printed ("pay
   * 1 life and …"). `notYourTurn`: "If it's not your turn, …" (Force of Negation and the Modern
   * Horizons Forces).
   */
  readonly pitch?: {
    readonly colour: Color;
    readonly life?: number;
    readonly notYourTurn?: true;
  };
  /**
   * "You may pay X rather than pay this spell's mana cost" (D1251), where X is mana or life:
   * the Bringers' "{W}{U}{B}{R}{G}", and Snuff Out's and Rouse's "If you control a Swamp, you may
   * pay 4 life". `ifControl` is the basic land type the caster must control for the offer to
   * stand. Cast from the hand only, like every alternative cost here.
   */
  readonly altCost?: {
    readonly mana?: string; readonly life?: number; readonly ifControl?: string;
    /** "If an opponent cast three or more spells this turn" (D1792, Mindbreak Trap): that many by one opponent. */
    readonly ifOpponentCast?: number;
    /**
     * Lands of a basic type returned to their owner's hand, or sacrificed, instead of the mana
     * (D1252): Daze and Gush return Islands, Fireblast sacrifices two Mountains. Which lands is the
     * planner's answer, tapped ones first (see `landCostPlan`).
     */
    readonly lands?: { readonly how: 'return' | 'sacrifice'; readonly count: number; readonly subtype: string; readonly basic?: true };
    /**
     * Permanents returned to their owner's hand with the mana (D1481): web-slinging's "if you also
     * return a tapped creature you control to its owner's hand". Which is `bouncePlan`'s answer.
     */
    readonly returns?: NonNullable<AbilityCost['returnToHand']>;
    /**
     * Sneak (D1482, CR 702.190): "You may cast this spell for {cost} if you also return an
     * unblocked attacker you control to hand during the declare blockers step." Only in the
     * caster's own declare blockers step, at any time an instant could be cast then, whatever the
     * card's type; a permanent spell cast this way enters tapped and attacking whatever the
     * returned creature was attacking (`StackObject.enteringAttack`).
     */
    readonly sneak?: true;
    /**
     * "If you control a Plains, you may tap an untapped creature you control rather than pay this
     * spell's mana cost" (D1828, the Mercadian Masques cycle: Orim's Cure, Lashknife, Angelic Favor).
     * The creature is the planner's (`altTapPlan`): the cheapest untapped one, never the spell.
     */
    readonly tapsCreature?: true;
    /**
     * "If you control a Swamp, you may sacrifice a creature rather than pay this spell's mana cost"
     * (D1829, Dark Triumph, Mind Swords): the cheapest creature by mana value (`altSacrificePlan`).
     */
    readonly sacrificesCreature?: true;
    /**
     * Which creature (D2184): "You may sacrifice a nontoken white creature rather than pay this
     * spell's mana cost" (the Flares: Flare of Fortitude, Flare of Denial and the rest). Only one of
     * that colour, and not a token, may be sacrificed; the planner takes the cheapest that fits.
     */
    readonly sacrificeOf?: { readonly colour?: Color; readonly nontoken?: true };
  };
  /**
   * "Shuffle ~ into its owner's library" as the last sentence of a spell (D687): Green Sun's
   * Zenith, the Beacons, Kodama's Reach's cousins that recycle. As the spell resolves, its card
   * goes into its owner's library, which is shuffled, instead of into a graveyard (CR 608.2n). A
   * spell countered, or one that fizzles, goes to the graveyard as usual, and flashback's exile
   * still wins (CR 702.33a).
   */
  readonly shufflesIntoLibrary?: true;
  /**
   * "Put ~ on the bottom of its owner's library." as the spell's last sentence (D2087, Seasons Past):
   * where it goes as it resolves, as `shufflesIntoLibrary`. Not past flashback, nor when countered.
   */
  readonly bottomsItselfAsItResolves?: true;
  /**
   * "Creature spells you control can't be countered" (D688): Rhythm of the Wild, Prowling
   * Serpopard, Cavern-style statics on a permanent. `whose` is "you control" or everybody's ("Creature
   * spells can't be countered"); `kind` narrows to creature or noncreature spells. While the
   * permanent is on the battlefield, `counterSpell` leaves a matching spell on the stack, as it does
   * for a spell that says so itself (CR 101.2).
   */
  readonly spellsCantBeCountered?: {
    readonly whose: 'you' | 'all';
    readonly kind?: 'creature' | 'noncreature';
    /** "Creature and enchantment spells you control can't be countered" (D810, Destiny Spinner): any of these card types. */
    readonly types?: readonly string[];
    /** "Green spells you control can't be countered" (D1864, Allosaurus Shepherd): a spell of this colour. */
    readonly colour?: 'W' | 'U' | 'B' | 'R' | 'G';
  };
  /**
   * "Nontoken creatures you control have riot" (D711): Rhythm of the Wild. While the permanent is on
   * the battlefield, a nontoken creature spell its controller casts asks riot's question as it
   * resolves and enters with the answer, as a creature that prints riot does (`scriptOnStack`).
   * Only a spell that asks nothing else, and only a cast creature: riot's question belongs to a
   * resolving spell, so a creature put onto the battlefield is asked nothing (D559's limitation).
   */
  readonly grantsRiot?: true;
  /**
   * "If Mox Diamond would enter, you may discard a land card instead. If you do, put Mox Diamond
   * onto the battlefield. If you don't, put it into its owner's graveyard." (D714). The card's
   * one question (`decisions[0]`, a land card from hand, up to one) is asked as the spell resolves;
   * with a land discarded it arrives, and without one it goes to the graveyard instead. Only a cast
   * Mox Diamond is asked, as riot's question is (D559): put onto the battlefield by an effect, it
   * arrives without discarding.
   */
  readonly entersByDiscarding?: 'land';
  /**
   * "If Heart of Yavimaya would enter, sacrifice a Forest instead. If you do, put Heart of Yavimaya
   * onto the battlefield. If you don't, put it into its owner's graveyard." (D1692): the Ice Age
   * lands, Soldevi Excavations' "an untapped Island", Lotus Vale's "two untapped lands". `count`
   * lands the player controls, of `subtype` when one is printed (any land otherwise), untapped when
   * `untapped`. A land played is offered once for each different set it may sacrifice
   * (`entrySacrificeSets`), sent as `AutoPlayLandAction.choose`; with none to sacrifice it is still
   * played, and goes to its owner's graveyard. Sheltered Valley's "instead sacrifice each other
   * permanent named Sheltered Valley you control" is `sameName`, which asks nothing. Only a land
   * played is replaced, as only a cast Mox Diamond is asked (D714): put onto the battlefield by an
   * effect, it arrives without sacrificing.
   */
  readonly entersBySacrificing?:
    | { readonly count: number; readonly subtype?: string; readonly untapped: boolean }
    | { readonly sameName: true };
  /**
   * Devour N and Amplify N (D907): "As this enters, you may sacrifice any number of creatures. It
   * enters with N times that many +1/+1 counters" (CR 702.82a), and "As this enters, put N +1/+1
   * counters on it for each card you reveal that shares a creature type with it" (CR 702.38a). The
   * card's question (`decisions[0]`) is asked as the spell resolves, as riot's is, so only a cast
   * creature is asked (D559's limitation). Devoured creatures are sacrificed; amplified cards are
   * only revealed.
   */
  readonly entersCounting?: { readonly kind: 'devour' | 'amplify'; readonly n: number };
  /**
   * Sunburst and converge's counters (D917): "This enters with a +1/+1 counter on it for each color
   * of mana spent to cast it" (CR 702.44a). `n` counters per colour, read off the stack object's
   * `coloursSpent` as the spell resolves, so a permanent put onto the battlefield any other way
   * enters with none. `'auto'` is sunburst's own rule: +1/+1 counters on a creature, charge
   * counters on anything else, decided as it enters.
   */
  readonly sunburst?: { readonly counter: '+1/+1' | 'auto'; readonly n: number };
  /**
   * "Prevent all damage that would be dealt to you." (D716): Glacial Chasm. While the permanent is
   * on the battlefield and has its abilities, damage to its controller is prevented in `dealDamage`
   * before anything else reads it, so it is never dealt: no life lost, no commander damage, no
   * lifelink for the source. Damage to the controller's permanents is not prevented.
   */
  readonly preventsDamageToYou?: true;
  /**
   * "If a creature dealt damage by ~ this turn would die, exile it instead." (D1321, CR 614.1):
   * Frostwielder, Kumano, Incendiary Oracle. A replacement this permanent makes, while it is on the
   * battlefield with its abilities, on the death of any creature `damagedBy` says it hit this turn
   * as the object it is now.
   */
  readonly exilesWhatItDamaged?: true;
  /**
   * "If a red source would deal damage to you, prevent 2 of that damage." (D1308, CR 615.7): the
   * Spheres, Urza's Armor's "a source", Guardian Seraph's "a source an opponent controls", Orbs of
   * Warding's "a creature" and Sphere of Purity's "an artifact". `amount` comes off each damage event
   * dealt to this permanent's controller by a source of the kind, in `dealDamage` before the
   * prevention shields, while it is on the battlefield with its abilities. Several add up.
   */
  readonly damageToYouReduced?: {
    readonly amount: number;
    readonly colour?: Color;
    readonly type?: 'creature' | 'artifact';
    readonly opponents?: true;
  };
  /**
   * "If damage would be dealt to ~, …" (D1147, CR 615): a replacement of damage dealt to this
   * permanent, applied in `dealDamage` to each damage event on its own.
   * - `whileCounter`: only "while it has a +1/+1 counter on it" (Oathsworn Knight, Ugin's Conjurant);
   *   otherwise the damage is dealt as normal.
   * - `then`: what happens instead of the damage.
   *   - `remove-one`: prevent it and remove a +1/+1 counter (the Phantoms, Undergrowth Champion).
   *   - `remove-amount`: prevent it and remove that many (Ugin's Conjurant).
   *   - `add-plus`: put that many +1/+1 counters on it instead (Phytohydra).
   *   - `add-minus`: prevent it and put that many -1/-1 counters on it (Phyrexian Hydra).
   */
  readonly damageToSelf?: {
    readonly whileCounter?: true;
    readonly then: 'remove-one' | 'remove-amount' | 'add-plus' | 'add-minus';
  };
  /**
   * "Exile ~." as an instant's or sorcery's last sentence (D733, Teferi's Protection): it goes to
   * exile rather than the graveyard as it resolves. Not as it is countered.
   */
  readonly exilesItselfAsItResolves?: true;
  /**
   * "Exile ~ with three time counters on it." (D1130): the suspend spells that go back to being
   * suspended as they resolve — Arc Blade, Inspiring Refrain, Reality Strobe. With
   * `exilesItselfAsItResolves`; the counters are what makes the card suspended again (CR 702.62a).
   */
  readonly exilesWithTimeCounters?: number;
  /** "Your life total can't change." (D733) — Platinum Emperion, while it is on your battlefield. */
  readonly lifeTotalCantChange?: true;
  /**
   * "Cast this spell only during combat", "… only if you've cast another spell this turn" (D1497): the
   * card's own limit on when it may be cast (CR 601.3), asked where the cast is offered and where it
   * is made, by every way of casting it. `words` is the printed limit, for the refusal.
   */
  readonly castOnlyIf?: { readonly words: string; readonly holds: (state: GameState, seat: SeatIndex, source: string) => boolean };
  /**
   * "Damage that would reduce your life total to less than 1 reduces it to 1 instead" (D1496): Ali
   * from Cairo, Fortune Thief, Sustaining Spirit; Worship's "If you control a creature, …", and
   * Elderscale Wurm's "As long as you have 7 or more life, … less than 7 reduces it to 7". A
   * replacement on damage to the controller (CR 614.1a), while the permanent is on their battlefield.
   */
  readonly damageLifeFloor?: { readonly floor: number; readonly ifYouControlACreature?: true };
  /**
   * "You have hexproof." / "You have shroud." (D1126): Leyline of Sanctity, Aegis of the Gods, Ivory
   * Mask. The controller can't be the target of spells or abilities an opponent controls
   * (hexproof), or of any (shroud), while the permanent is on the battlefield with its abilities.
   */
  readonly controllerHas?: 'hexproof' | 'shroud';
  /**
   * "~ can't attack or block alone" (D1128, CR 506.5): it may attack only if another creature also
   * attacks, and block only if another creature also blocks, in the same declaration. Ember Beast,
   * Mogg Flunkies' "can't attack or block alone", Jackal Familiar, Bonded Horncrest.
   */
  readonly cantAlone?: { readonly attack?: true; readonly block?: true };
  /**
   * "~ can't attack unless you control a 1/1 creature" (D1788, Lovestruck Beast): asked by
   * `canAttack` against the live power and toughness of the creatures its controller has, itself
   * included. A size is a live read, which a static's `while` may not make (`characteristicsOf`
   * would re-enter), so this is an attack restriction and not a condition on `cantAttack`.
   */
  readonly attacksOnlyIfYouControl?: { readonly power: number; readonly toughness: number };
  /**
   * A replacement on gaining life (D1127, CR 614.1a), while the permanent is on the battlefield:
   * "If you would gain life, you gain twice that much life instead" (Boon Reflection), "… that much
   * life plus 1 instead" (Angel of Vitality), "If an opponent would gain life, that player loses
   * that much life instead" (Tainted Remedy), "If a player would gain life, that player gains no
   * life instead" (Erebos's kin). `whose` is the gaining player, seen from this permanent's
   * controller.
   */
  /**
   * "Damage can't be prevented." as a static (D3012): Leyline of Punishment, Sunspine Lynx. While the
   * permanent is on the battlefield with its abilities, every prevention `dealDamage` would apply is
   * skipped, the same as Skullcrack's turn.
   */
  /**
   * Or only **combat damage dealt by creatures you control** (D1388, Questing Beast): "Combat damage
   * that would be dealt by creatures you control can't be prevented."
   */
  readonly damageUnpreventable?: true | 'combat-by-your-creatures';
  readonly lifeGainReplacement?: {
    readonly whose: 'you' | 'opponents' | 'players';
    readonly becomes: 'twice' | 'none' | 'loss' | { readonly plus: number };
  };
  /**
   * "Skip your draw step." (D719): Necropotence, Damia, Solitary Confinement and a dozen more.
   * While the permanent is on the battlefield and has its abilities, its controller's draw step
   * does not happen at all (CR 614.10): no draw, no priority in it, and nothing that triggers "at
   * the beginning of your draw step". `advanceStep` goes from upkeep straight to the main phase.
   */
  readonly skipsDrawStep?: true;
  /**
   * "You may cast ~ as though it had flash. If you cast it any time a sorcery couldn't have been
   * cast, the controller of the permanent it becomes sacrifices it at the beginning of the next
   * cleanup step." (D727): Necromancy. Cast at any time a player has priority, without having flash
   * (CR 702.8 is not granted, so "creatures with flash" do not see it). A cast outside sorcery
   * timing is recorded on the stack object (`castOutsideSorceryTiming`), and the permanent it
   * becomes is sacrificed by an engine-known delayed ability at the next cleanup step.
   */
  readonly castAsThoughFlash?: 'sacrifice-at-cleanup';
  /**
   * "You may cast ~ as though it had flash if you pay {2} more to cast it" (D1499): Rout, Twilight's
   * Call, Harbinger of the Tides. The cost is added only to a cast made when the spell could not
   * otherwise have been cast (CR 601.2f): at sorcery speed, or with flash from elsewhere, it costs
   * what it costs.
   */
  readonly flashForCost?: string;
  /**
   * "No more than one creature can attack each combat" (D1412, Silent Arbiter, Dueling Grounds),
   * "No more than two creatures can attack you each combat" (Crawlspace), "No more than one creature
   * can block each combat". A restriction on the declaration (CR 508.1c, 509.1b), counted across the
   * table: every attacker for the first, the attacks on this permanent's controller (not on their
   * planeswalkers) for the second, and every blocker any defender declares this combat for the
   * third. Requirements give way to it (CR 508.1d): a creature that must attack need not when it
   * would break the limit. See `attackLimitIssue` and `blockLimitIssue`.
   */
  readonly attackLimit?: number;
  readonly attackYouLimit?: number;
  readonly blockLimit?: number;
  /**
   * "As long as you control a green or blue permanent, you may cast Hungering Yeti as though it had
   * flash" (D1408), Illusion Spinners' "if you control a Faerie", Serpent of the Pass. The card may
   * be cast at any time its controller could cast an instant while `flashWhile` holds (a static's
   * condition, asked with the card as source and the caster as controller). A permission, not the
   * keyword: "creatures with flash" do not see it.
   */
  readonly flashWhile?: NonNullable<PumpOptions['while']>;
  /**
   * "You may cast spells as though they had flash" (D800): Leyline of Anticipation, Vedalken Orrery,
   * and the narrower printings ("noncreature spells", "creature spells", "artifact spells", "Aura and
   * Equipment spells", "green creature spells", "colorless spells"). Which of its controller's spells
   * it lets them cast at instant speed, asked of the spell's characteristics where a cast is offered
   * and where it is made (`flashGranted`), while the permanent is on the battlefield with its
   * abilities.
   */
  readonly flashFor?: (spell: { readonly typeLine: { readonly types: readonly string[]; readonly subtypes: readonly string[]; readonly supertypes: readonly string[] }; readonly colors: readonly string[] }) => boolean;
  readonly overload?: {
    /** The whole cost of an overloaded casting, in the printed `{3}{R}{R}{R}` form. */
    readonly cost: string;
    /**
     * What the spell does when it was overloaded, instead of its printed `onResolve`.
     *
     * Runs with no targets, because an overloaded spell has none, and with the same context
     * everything else gets — so it reads the board through `battlefield` and `c.controller` the way
     * a sweeper does.
     */
    readonly onResolve: EffectFn;
  };
  /**
   * Morph: cast this face down as a 2/2 for {3}, and turn it up later for this cost (CR 702.37).
   *
   * Only the *turn-up* cost lives here. The face-down casting costs {3} for every card that has
   * morph, which is printed in the rule rather than on the card, so the engine holds it as a
   * constant and a script that tried to name a different one would be describing a card that does
   * not exist.
   *
   * What makes morph more than two costs is that both halves are already built: a face-down
   * permanent is a 2/2 with no abilities (CR 707.2), which `characteristicsOf` does by substituting
   * a profile for the card, and `isFaceDownPermanent` keeps its triggers, mana and abilities from
   * applying. Morph is the card-facing half of that — the cast, and the special action that turns
   * it over.
   *
   * Turning it face up is **not** casting it and does not use the stack (CR 702.37b): nobody may
   * respond, which is the point of the mechanic. It is also not a new object, so the creature keeps
   * its damage, its counters, whether it is tapped, what is attached to it, and how long it has
   * been on the battlefield — a morph that has been down since last turn can attack the moment it
   * is turned up.
   */
  readonly morph?: {
    /**
     * The whole turn-up cost, in the same vocabulary an activated ability's cost uses.
     *
     * An `AbilityCost` rather than a mana string, because a morph cost is not always mana: Zombie
     * Cutthroat's is "pay 3 life" and nothing else. Reusing the type rather than growing a second
     * one means the life clause's own rule comes with it — a cost you cannot pay is not a cost you
     * may pay, so a player on three life is not offered a turn-up that would kill them, which is
     * exactly what `AbilityCost.life` already says about Mana Confluence.
     *
     * Not every field of it makes sense here and the engine only pays the two that do, `mana` and
     * `life`. A `tap` on a turn-up cost would be a card that does not exist, and `crew` and
     * `loyalty` belong to other mechanics; a script asking for one of those gets nothing rather
     * than a quiet approximation, which is what `morphCostText` and `payMorphCost` both say.
     */
    readonly cost: AbilityCost;
    /**
     * Megamorph: turning it face up also puts a +1/+1 counter on it (CR 702.37c).
     *
     * One flag, because that is the whole difference between the two keywords. The counter is part
     * of the *same* action as the turn-up rather than something that happens afterwards — a
     * megamorph whose counter arrived from a trigger could be answered between the two halves, and
     * turning a permanent face up is specifically the thing nobody may respond to.
     */
    readonly mega?: true;
    /**
     * Disguise: the face-down creature also has ward {2} (CR 702.168a, D598). See
     * `DISGUISED_FACE_DOWN`. The turn-up is the same special action as morph's.
     */
    readonly disguise?: true;
  };
  /**
   * An additional cost that is not optional: "As an additional cost to cast this spell, sacrifice
   * a creature."
   *
   * A **cost**, like the sacrifice on an activated ability: paid as the spell is cast, so it
   * cannot be responded to and the creature cannot be saved in reply. A spell whose additional
   * cost cannot be paid is not castable at all (CR 601.2h), which is why it is not offered rather
   * than offered and refused.
   */
  readonly additionalCost?:
    /**
     * A permanent of the caster's choosing. `sacrificeSubtypes` narrows it the way it narrows
     * `AbilityCost.sacrifice` — "sacrifice a Goblin" (D585).
     */
    | {
        readonly sacrifice: NonNullable<AbilityCost['sacrifice']>;
        readonly sacrificeSubtypes?: readonly string[];
        readonly sacrificeColours?: readonly Color[];
        /**
         * How many (D1454): Dread Return's "Flashback—Sacrifice three creatures". Absent is one.
         * Paid with `AutoCastAction.sacrifices`, as an ability's counted sacrifice is (D732).
         */
        readonly sacrificeCount?: number;
        /**
         * "Sacrifice X creatures" (D1740): Eliminate the Competition, Immoral Bargain. X is announced
         * with the cast (`AutoCastAction.x`) and is how many are sent in `AutoCastAction.sacrifices`,
         * up to the creatures there are; X of 0 sacrifices nothing.
         */
        readonly sacrificeX?: true;
        /**
         * "As an additional cost to cast this spell, exile a creature you control" (D1838, Necrotic
         * Fumes, Soul Exchange): chosen the way the sacrifice is, and exiled instead. Nothing dies.
         */
        readonly exiles?: true;
        /** "Sacrifice a creature or planeswalker", "a legendary creature" (D2018): D1932's description, on a spell. */
        readonly sacrificeDescribed?: NonNullable<AbilityCost['sacrificeDescribed']>;
      }
    /**
     * "As an additional cost to cast this spell, discard a card" (D585).
     *
     * One card of the caster's choosing, out of the hand the spell is being cast from — never the
     * spell itself, which is on its way to the stack. Chosen as the spell is cast and carried on
     * the action as `discarded`, the field an ability's "Discard a card" cost already uses.
     */
    | { readonly discard: true }
    /**
     * "As an additional cost to cast this spell, pay N life" (D585), with N printed.
     *
     * Nothing to choose, so nothing on the action: the spell is offered only to a player who can
     * pay it, by the rule every life cost here keeps, and the life is lost as it is cast.
     */
    | { readonly life: number }
    /**
     * "As an additional cost to cast this spell, pay X life" (D579) — Toxic Deluge.
     *
     * X with no `{X}` in the mana cost: it is still announced as the spell is cast (CR 601.2b) and
     * paid then, so the number is on the stack for an opponent to read and the life is gone
     * whether or not the spell resolves. The pool's Deluge chose its number **on resolution**,
     * which was a different card twice over: a countered Deluge cost no life, and nobody could
     * see how big it was before deciding to answer it.
     *
     * It reuses the X a mana cost already carries — `action.x`, `StackObject.x`, `LegalPlay.xMax`
     * — because that is what it is; only the currency differs. `xMax` is the life the caster may
     * pay, by the rule every life cost here keeps.
     */
    | { readonly lifeX: true }
    /**
     * "As an additional cost to cast this spell, exile a creature card from your graveyard" (D967).
     * The ability cost's shape (`AbilityCost.exileFromGraveyard`, D613), paid as the spell is cast:
     * the engine chooses the cards with `graveyardCostPlan`, never the spell itself, and a spell
     * whose graveyard holds too few is not offered (CR 601.2h).
     */
    | { readonly exileFromGraveyard: NonNullable<AbilityCost['exileFromGraveyard']> }
    /**
     * "Exile X cards from your graveyard" (D1734): Harvest Pyre, Skeletal Scrying, Chill Haunting.
     * The X is announced with the cast (`AutoCastAction.x`), as D579's `lifeX` is, bounded by the
     * cards of that kind in the graveyard, and those cards are chosen by `graveyardCostPlan` as the
     * fixed count's are. X is the spell's X as it resolves.
     */
    | { readonly exileFromGraveyardX: { readonly words: string; readonly matches: (typeLine: string) => boolean } }
    /**
     * "Discard X cards" (D1741): the Dreams of Prophecy, Firestorm, Abandon Hope. X is announced with
     * the cast, and the cards are the caster's choice, sent in `AutoCastAction.discards`: exactly X of
     * the other cards in hand. X of 0 discards nothing.
     */
    | { readonly discardX: true }
    /**
     * "Discard a card at random" (D2011): Acceptable Losses, Pyrokinesis's kin. One of the other
     * cards in hand, picked by the game's seeded generator as the cost is paid; nothing is chosen.
     */
    | { readonly discardRandom: true }
    /**
     * "Tap four untapped creatures you control" (D2012): Shared Discovery, Gaze of Justice, New
     * Blood, Swallow Whole. `AbilityCost.tapUntapped`'s shape, planned by `tapCostPlan` (the engine
     * picks, cheapest first) and tapped as the spell is cast, before its mana is paid, so none of
     * them can also tap for that mana.
     */
    | { readonly tapUntapped: NonNullable<AbilityCost['tapUntapped']> }
    /**
     * "Return a land you control to its owner's hand" (D2013): Deprive, Familiar's Ruse,
     * Disappearing Act. `AbilityCost.returnToHand`'s shape and planner (`bouncePlan`, tapped ones
     * first), returned after the spell's mana is paid, so a land can tap for it first.
     */
    | { readonly returnToHand: NonNullable<AbilityCost['returnToHand']> }
    /**
     * "Blight 1" and "put a -1/-1 counter on a creature you control" (D2014): D1885's optional blight
     * made required. The caster's sturdiest creature (`blightPlan`) takes the counters as the cost is
     * paid; with no creature the spell is not offered.
     */
    | { readonly blight: number }
    /**
     * "Behold a Goblin and exile it" (D2016, the Lorwyn Eclipsed Champions): a card of the type in
     * hand other than this one, or a permanent of it you control, exiled as the spell is cast and
     * linked to it (`exiledBy`), for its "When this creature leaves the battlefield, return the exiled
     * card to its owner's hand". The engine picks (`beholdExilePlan`): a card in hand first, the
     * cheapest, then the cheapest permanent.
     */
    | { readonly beholdExile: { readonly subtype: string } }
    /**
     * "Reveal a creature card from your hand" (D2017): Charge of the Forever-Beast, Induce Despair,
     * Living Destiny, Disaster Radius, Titan's Presence and Calamity of the Titans ("a colorless
     * creature card"). The card's power, toughness and mana value as it is revealed are carried as
     * a sacrificed creature's are (`StackObject.sacrificedStats`), for "the revealed card's power".
     * The engine picks (`revealPlan`): the card with the greatest number the spell reads.
     */
    | { readonly reveal: { readonly colorless?: true } }
    /**
     * A choice of additional costs (D1717, CR 601.2f): "As an additional cost to cast this spell,
     * sacrifice a creature or pay {3}" (Bayou Groff), "discard a card or pay 3 life" (Bitter
     * Triumph), "sacrifice a creature, discard a card, or pay 4 life" (Dusk Mangler). The caster
     * picks one as the spell is cast: each option is offered as its own play, carrying
     * `LegalPlay.costOption`, and the cast names it in `AutoCastAction.costOption`. Each option is
     * one of the shapes above, or mana paid on top of the spell's cost.
     */
    | { readonly either: readonly EitherCostOption[] };
  /**
   * Which X to open on, for a spell whose best X is not its largest (D579).
   *
   * Read twice: by `legalActions`, which reports it as `LegalPlay.xDefault` so a table opens the
   * question on a sensible number, and by the bot, which casts for it. A Fireball has no need of
   * one — more is better and the default is everything available — but a Toxic Deluge opened on
   * "pay 19 life" would be a table suggesting the worst answer it has. Clamped to `xMax` by the
   * caller, so a hint cannot offer a number the seat may not choose.
   */
  readonly bestX?: (state: GameState, seat: SeatIndex, xMax: number) => number;
  /**
   * "This spell costs {N} more to cast for each target beyond the first" (D579) — Fireball.
   *
   * Generic mana added as the spell is cast, counted off the targets it was announced with: a
   * cost that depends on a choice made in the same announcement (CR 601.2b then 601.2f), which is
   * why it is charged in `castSpell` rather than computed by `costChangeFor` — that function
   * prices a card before anybody has aimed it. `LegalPlay.extraTargetCost` carries the number to
   * the table so the X it offers and the targets it takes can be kept inside what the seat can
   * pay.
   */
  readonly extraTargetCost?: number;
  /**
   * Strive's coloured half (D1357): "This spell costs {2}{U} more to cast for each target beyond
   * the first" is `extraTargetCost: 2` and this `['U']`, one symbol each, added for each target
   * after the first where the spell is cast, like the generic half.
   */
  readonly extraTargetColoured?: readonly ManaType[];
  /**
   * A Saga: it enters with a lore counter, gains one at the beginning of its controller's
   * precombat main phase, and is sacrificed once its last chapter has resolved (CR 714).
   *
   * A flag rather than a chapter list, and the chapters live in `triggers` with
   * `on: { kind: 'chapter', n }` like any other triggered ability — which means they get targets,
   * mid-resolution questions and the stack for free, and means **the number of chapters is derived
   * from them** rather than declared beside them. A `chapters: 3` field that could disagree with
   * the triggers is a field that eventually does.
   *
   * The sacrifice is a state-based action and not a fourth chapter, which is the rule and also the
   * only version that behaves: a Saga whose last chapter is countered still goes away, because what
   * the game checks is the counters and an empty stack rather than whether an ability resolved.
   */
  readonly saga?: true;
  readonly triggers?: readonly TriggerDef[];
  readonly abilities?: readonly AbilityDef[];
  /**
   * Static effects the permanent creates while it is on the battlefield.
   *
   * The scope is a bare name for the four that need no argument, and an object for the one that
   * does: `{ subtype: 'Goblin', other: true }` is every lord ever printed. An object rather than
   * four more names, because the thing being named is a *parameter* — there is one subtype scope
   * and sixty creature types, and an enum of them is the mistake D57 is about.
   */
  readonly statics?: readonly {
    readonly scope:
      | 'self' | 'controller-creatures' | 'other-controller-creatures' | 'all-creatures'
      /** Every creature but this one, whoever controls it (D2258): "Other creatures get -1/-1" (Kaervek). */
      | 'other-creatures'
      /** "Creatures your opponents control get -1/-0" (D941). */
      | 'opponent-creatures'
      /** "Creatures enchanted player controls get -1/-1" (D1949): a Curse's player's. */
      | 'enchanted-player-creatures'
      /** "Creature tokens you control get +1/+1" (D655): Intangible Virtue, Divine Visitation's kin. */
      | 'controller-tokens'
      /** "Commander creatures you own have …" (D1089): the Backgrounds. */
      | 'commander-creatures'
      /** Lands, for land types added in layer 4 (D699): Dryad of the Ilysian Grove, Urborg. */
      | 'controller-lands' | 'all-lands'
      /**
       * Artifacts and enchantments, for an ability granted in quotes (D1104): "All artifacts have
       * "At the beginning of your upkeep, sacrifice this artifact unless you pay {1}."" (Kataki,
       * War's Wage), "Artifacts you control have …", "Other enchantments have …" (Aura Flux).
       */
      | 'artifacts-you-control' | 'all-artifacts' | 'all-enchantments' | 'other-enchantments'
      /** "(Other) permanents you control have indestructible" (D801): Avacyn, Privileged Position. */
      | 'permanents-you-control' | 'other-permanents-you-control'
      /** "(Other) enchantments you control have shroud", "Other artifacts you control have …" (D819). */
      | 'enchantments-you-control' | 'other-enchantments-you-control' | 'other-artifacts-you-control'
      /** Your opponents' artifacts or lands, and every planeswalker (D1226): Karn's and Sharkey's "can't be activated". */
      | 'opponent-artifacts' | 'opponent-lands' | 'all-planeswalkers'
      // "Planeswalkers you control" (D1820, Shalai).
      | 'planeswalkers-you-control'
      /** Every land that isn't basic (D1246): Blood Moon. */
      | 'nonbasic-lands'
      /** `everyone` (D620): every creature of the type, whoever controls it — "All Slivers have …". */
      | { readonly subtype: string; readonly other?: boolean; readonly everyone?: boolean }
      /**
       * Creatures of a colour (D643): a colour letter, or `CHOSEN_COLOR` for "of the chosen color",
       * filled in from what the permanent chose as it entered.
       */
      // `not` (D2214): creatures that are **not** the colour, "Nonblack creatures get -1/-1".
      | { readonly color: string; readonly other?: boolean; readonly everyone?: boolean; readonly not?: boolean }
      /** Permanents with this card name (D1237): `CHOSEN_NAME`, filled in from the permanent's choice. */
      | { readonly name: string }
      /** Every land of this basic land type (D1801): Conversion's "All Mountains are Plains." */
      | { readonly landSubtype: string };
    readonly effect: PumpOptions;
    /**
     * Filled in from the colour this permanent chose as it entered (D641): `protection` adds
     * protection from it, `color` makes the permanent that colour. A permanent that chose nothing
     * installs nothing for this entry.
     */
    readonly chosenColor?: 'protection' | 'color' | 'everything';
    /**
     * "As long as ~ is in your graveyard, …" (D2211, the Incarnations): this entry works while the
     * card is in its owner's graveyard, and not while it is on the battlefield. Installed by
     * `graveyardStatics` and kept only while the card stays in that graveyard.
     */
    readonly inGraveyard?: true;
  }[];
  /**
   * **Soulbond** (CR 702.95): pair this creature with another unpaired creature you control as
   * either of them enters, and while they are paired each of them gets what this says.
   *
   * Declared rather than written as a `statics` entry, although it ends up as one, because the
   * scope is the thing that is new. Every other static reaches a set of cards fixed when the
   * permanent arrived; this one reaches *the pair*, which is made and broken by state-based action
   * afterwards — so it is created with `scope: 'pair'` and asks `pairedWith` every time it is read.
   * See `ContinuousEffect`'s `pair` scope for why that is better than editing an `ids` list from
   * the three places a pair can break.
   *
   * `effect` is in the `PumpOptions` vocabulary because every soulbond ever printed reads "each of
   * those creatures gets +N/+N" or "each of those creatures has <keyword>" — the keyword's whole
   * grammar is a continuous effect on two creatures, and a card that said anything else would be a
   * different mechanic.
   *
   * **The pairing itself is two triggers on the card**, not something the engine does, and a card
   * declaring `soulbond` must carry both — which `soulbondTriggers()` is for and which a test
   * holds, the same arrangement `dash` and `dashReturn()` have. Two rather than one because the
   * printed ability fires on either creature entering and the two cases ask the player different
   * questions: when the soulbonded creature arrives there may be several unpaired creatures to
   * choose between, and when somebody else arrives the only question is whether to pair with *it*.
   */
  readonly soulbond?: { readonly effect: PumpOptions };
  /**
   * Triggered abilities this card **gives to other permanents**: "both creatures have 'Whenever
   * this creature deals damage to a player, draw a card'".
   *
   * A list on the card rather than an ability inside the `PumpOptions` that grants it, because a
   * `TriggerDef` holds functions and the effect that carries it has to stay serialisable — see
   * `ContinuousEffect.grants`, which holds *indices into this array*. So a grant is declared in
   * two halves: the ability here, and `grants: [0]` on whichever `PumpOptions` hands it out. Any
   * of them will do, which is the point: an Aura's `effect`, a bestowed one, an Equipment's bonus,
   * a `statics` entry or `soulbond`'s pair all reach it through the same `modsFrom`.
   *
   * **The ability belongs to the creature that was given it, not to this card** (CR 113.6). It
   * fires off that creature's events, its `c.source` is that creature, and its controller is that
   * creature's controller — which is what makes "whenever **this creature** deals damage" read
   * correctly when the thing saying it is an Aura on somebody else. Nothing extra is needed for
   * that: the trigger is collected as though the holder had printed it.
   */
  readonly grantedTriggers?: readonly TriggerDef[];
  /**
   * **Activated** abilities this card gives to other permanents: `Enchanted creature has "{T}: This
   * creature deals 1 damage to any target."` — Fire Whip, Lavamancer's Skill, Quicksilver Dagger.
   *
   * `grantedTriggers`' sibling, the same two halves for the same reason: an `AbilityDef` holds
   * functions, so the effect carries `grantsAbilities: [0]` — *indices into this array* — and the
   * script stays the single definition. Two arrays rather than one tagged list, because the two
   * are used at different moments and by different code: a trigger is collected when an event
   * happens, an activated ability is offered in `legalActions` and paid for in `autoActions`, and
   * a single list would have every reader of it ask which kind each entry was.
   *
   * **The ability belongs to the permanent that was given it** (CR 113.6): its cost is paid by
   * that permanent — `{T}` taps the host, not the Aura — its controller is that permanent's
   * controller, and "this creature" in its text means the host. The engine gets that by pushing
   * the ability with the *host* as `StackObject.source` and the grantor only in
   * `StackObject.grantedBy`, which is what the definition is looked up by.
   *
   * ## Why this is not reachable through `abilities`
   *
   * A permanent's own `abilities` are indexed by position in its script, and `AutoActivateAction`
   * carries that index. A granted ability has no position on the host's script, so the action
   * carries `grantedBy` — the grantor and the index in *this* array — rather than an index into a
   * list assembled on the fly. An assembled list would renumber itself whenever an Aura arrived or
   * left, which is to say between a bot composing an action and the engine applying it.
   */
  readonly grantedAbilities?: readonly AbilityDef[];
  /**
   * What this permanent does to the **cost of other people's spells** while it is on the
   * battlefield: a Goblin Electromancer, a Thalia, a Sphere of Resistance.
   *
   * Its own declaration rather than another `statics` entry, because it is not the same kind of
   * thing: `statics` change a creature's characteristics and are read by the layer system, while
   * this changes what a *spell* costs and is read by the cost planner. Sharing a shape would mean
   * a `PumpOptions` with a mana field in it, which is the sort of union D57 warns about.
   *
   * `generic` is mana added (positive) or taken off (negative). Only generic, which is the rule
   * rather than a simplification: a reduction never touches a coloured requirement (CR 601.2f), so
   * "{1} less" on a `{U}{R}` spell changes nothing at all and a card that says otherwise is a
   * different card.
   *
   * `applies` is a predicate on the card being cast rather than an enum of spell kinds, for the
   * reason `TargetSpec.filter` is: every card words it differently — instant and sorcery, every
   * noncreature spell, artifact spells, spells with a creature type in them — and an enum would be
   * short of what the next card needs.
   */
  /**
   * **Equip costs changed** (D1461, CR 702.6): "Equip abilities you activate cost {1} less to
   * activate" (Fighter Class, Auriok Steelshaper's "Equip costs you pay cost {1} less"), the targeted
   * "that target ~" (Fervent Champion) and "that target enchanted creature" (Strong Back), "of other
   * Equipment" (Bladehold War-Whip), and "Equipment you control have equip {1}" (Astor, Puresteel
   * Paladin's {0} with metalcraft). Each covers the equip abilities its controller activates.
   *
   * `less` is generic mana off. `setTo` is the generic cost of the equip ability the Equipment are
   * given, which this engine reads as a second price for each equip ability they print: whichever is
   * cheaper. `applies` is asked of the Equipment and, once chosen, the creature it targets; with no
   * target yet (the offer) a target-bound change is counted, and the payment asks again.
   */
  /**
   * "Activated abilities of creatures you control cost {2} less to activate. This effect can't reduce
   * the mana in that cost to less than one mana." (D1842, Training Grounds, Heartstone), "… of
   * artifacts you control …", "… of lands you control …", "… of Foods you control …", "… of white
   * enchantments cost {3} more …" (Suppression Field's kin). Read by `abilityManaText` for the
   * permanent whose ability is activated, as it is now: one of `types` (any if empty), the subtype,
   * a token, the colour; `whose: 'you'` asks that its controller is this card's. Increases first,
   * then reductions (CR 601.2f); `floorOne` keeps at least one mana.
   */
  readonly abilityCostChanges?: readonly {
    readonly types: readonly string[];
    readonly subtype?: string;
    readonly whose: 'you' | 'all';
    readonly token?: true;
    readonly colour?: Color;
    readonly delta: number;
    readonly floorOne?: true;
    /** Only the permanent this Aura or Equipment is attached to (D2080, Power Artifact's "Enchanted artifact's …"). */
    readonly attached?: true;
  }[];
  /** "Vehicles you control have crew N" (D2125): see `grantedCrew` in legalActions. */
  readonly vehiclesCrew?: number;
  readonly equipCosts?: readonly {
    readonly less?: number;
    readonly setTo?: number;
    readonly applies: (state: GameState, seat: SeatIndex, equipment: string, target: string | undefined, source: string) => boolean;
  }[];
  /**
   * "As long as Trinisphere is untapped, each spell that would cost less than three mana to cast
   * costs three mana to cast" (D1773): every spell's total cost, after every increase and reduction
   * and with X as chosen, is raised to \`total\` (CR 601.2f). Whoever's spell it is.
   */
  readonly costFloor?: { readonly total: number; readonly whileUntapped?: true };
  readonly costModifiers?: readonly {
    /**
     * Whose spells this applies to. `everyone` includes the permanent's own controller, which is
     * the whole of what makes a Thalia a cost rather than an advantage.
     */
    readonly whose: 'controller' | 'opponents' | 'everyone';
    /** `source` is the permanent printing it (D784), for "of the chosen type". */
    readonly applies: (state: GameState, caster: SeatIndex, card: CardDef, source?: string) => boolean;
    /** Generic mana added, or taken off when negative. */
    readonly generic: number;
    /**
     * Coloured mana added (D1313): the Leeches' "White spells you cast cost {W} more to cast". An
     * increase only; `generic` is 0 beside it.
     */
    /**
     * One coloured symbol of the spell's own cost that may be paid with 2 life instead (D1733, the
     * Defilers): "you may pay 2 life. Those spells cost {U} less to cast if you paid life this way.
     * This effect reduces only the amount of colored mana you pay." That is a Phyrexian {U/P} in
     * place of one {U} the spell already has (CR 107.4f), and nothing where it has none.
     */
    readonly phyrexian?: readonly Color[];
    readonly coloured?: readonly ManaType[];
    /**
     * "… for each <thing>" (D1253): `generic` is per one, and this is how many, counted as the cost
     * is computed. Animar's "+1/+1 counter on Animar", "artifact you control".
     */
    readonly per?: (state: GameState, caster: SeatIndex, source: string) => number;
    /**
     * Eminence (D1262): "As long as ~ is in the command zone or on the battlefield, …" (The
     * Ur-Dragon). Asked of the permanent's controller's command zone as well as the battlefield.
     */
    /**
     * Where the spell is cast from (D1648): "Spells you cast from your graveyard cost {1} less"
     * (Patrician Geist), "… from your graveyard or from exile" (Doc Aurlock), "… from anywhere other
     * than your hand" (Fortune Teller's Talent). Asked of the card's zone as the cost is computed,
     * before it moves to the stack; a cost asked of no card at all is not changed.
     */
    readonly castFrom?: 'not-hand' | readonly ('graveyard' | 'exile')[];
    readonly fromCommandZone?: true;
    /**
     * "Spells your opponents cast **that target ~**" (D1602, Boreal Elemental, Icefall Regent), and
     * "… that target a creature or planeswalker you control" (Kasmina): asked of each target the
     * spell is aimed at, or of every candidate while it is only offered (`costChangeFor`'s
     * `aimedAt`); the change applies when one passes, and never to a spell aimed at nothing.
     */
    readonly whenAimedAt?: (state: GameState, target: Target, source: string) => boolean;
    /** Shown on the play when the cost changed: "costs {1} less". */
    readonly description: string;
  }[];
  /**
   * **Affinity for artifacts**: this spell costs {1} less to cast for each artifact you control
   * (CR 702.41a).
   *
   * `costModifiers`' mirror, and the two are worth keeping apart rather than folding together. A
   * Goblin Electromancer is a permanent on the battlefield changing what *other* spells cost, so it
   * is declared where it sits and found by a pass over the battlefield. Affinity is a word on the
   * card *being cast*, reading its own caster's board — nothing on the battlefield has to be asked
   * about it, and the only seat it can ever read is the one casting.
   *
   * They meet in `costChangeFor`, which is the one function that answers "what does this cost here,
   * for this seat". That is what makes the offer and the payment agree, and what makes affinity work
   * under an alternative cost for free.
   *
   * Counted **as the cost is computed**, which is what the keyword says rather than a shortcut: a
   * Frogmite offered at {1} with three artifacts out goes back to {4} the moment they are answered,
   * and the number is never stored anywhere. Only generic mana moves, like every other reduction
   * (CR 601.2f), so an affinity card with a coloured requirement keeps it.
   *
   * A value rather than a bare `true` because the keyword is parameterised in print — affinity for
   * artifacts, for Plains, for Slivers — and `artifacts` is the one the pool has cards for. The day
   * another arrives it is a second member of this union rather than a second field.
   */
  readonly affinity?: 'artifacts' | AffinityFor;
  /**
   * A change to **this spell's own** cost that the board decides: "This spell costs {1} less to
   * cast if an opponent controls no basic lands" (D578).
   *
   * Affinity's neighbour and the same arrangement: a clause on the card being cast, reading the
   * table as the cost is computed, so the offer and the payment agree because `costChangeFor`
   * answers both. A predicate rather than a list of conditions for `costModifiers.applies`'
   * reason — 108 legal lines print "costs {N} less to cast if …" and they name 83 different
   * conditions.
   *
   * Generic only, negative for less, and floored at nought with every other reduction.
   */
  readonly selfCostChange?: {
    readonly generic: number;
    /** `card` is the instance being cast, when the caller has one. */
    readonly when: (state: GameState, caster: SeatIndex, card?: string) => boolean;
    /**
     * "for each …" (D601): `generic` is the rate and this the count, so "{1} less for each creature
     * card in your graveyard" is `generic: -1` times however many there are as the cost is computed.
     * Absent means once.
     */
    readonly per?: (state: GameState, caster: SeatIndex, card?: string) => number;
    /**
     * "if it targets a tapped creature" (D611): the change applies only when one of the spell's
     * targets passes this. Asked of the targets chosen when the spell is cast (CR 601.2c comes
     * before 601.2f), and of every legal candidate when the cast is offered, where the play's
     * candidates are then narrowed to the ones that pass if only the cheaper cast is affordable.
     */
    readonly targets?: (state: GameState, caster: SeatIndex, target: Target, card?: string) => boolean;
    /** Shown on the play when it applies: "costs {1} less". */
    readonly description: string;
  };
  /**
   * Replacement effects this permanent contributes, for an event happening to *another* object
   * (CR 614).
   *
   * The two replacement effects already in the engine — regeneration and "enters tapped" — are
   * shields that sit on the card they affect, and they got away with it because that is where they
   * are printed. "If a nontoken creature an opponent controls would die, exile it instead" cannot:
   * the effect belongs to one permanent and changes what happens to a different one, so there has
   * to be a *pass* that asks every permanent on the table whether it wants to replace what is
   * about to happen. This is the declaration side of that pass.
   *
   * `applies` is a predicate rather than a scope enum for the same reason `TargetSpec.filter` is:
   * every card words this differently — an opponent's, a nontoken one, a creature rather than a
   * permanent — and an enum would either be short of what the next card needs or carry values no
   * card uses, which D57 is the warning about.
   *
   * `instead` is handed the dying permanent and returns the state with it dealt with. It is run
   * before the death event is raised, so a replaced death is not a death and nothing triggers off
   * it — which is what the rules say and the whole reason this is a replacement rather than a
   * trigger of its own.
   */
  /**
   * Madness: if you discard this card, it goes to exile instead and you may cast it for this cost
   * (CR 702.35a).
   *
   * A field rather than a `replaces` entry the card writes itself, for the reason flashback and
   * escape are fields: the **cost** has to be readable by everything that wants it. `legalActions`
   * prices the play from it, `settleOffer` asks whether it can be paid, and the bot's discard
   * policy reads it to decide that a madness card is not a discard at all but a cheap spell. A
   * cost buried inside a replacement effect's closure is a cost only that closure can see.
   *
   * The replacement itself is installed by the engine — see `replaceZoneChange` — which also keeps
   * the keyword's two halves from disagreeing: the engine that offers the cast is the engine that
   * replaced the discard.
   */
  readonly madness?: { readonly cost: string };
  /**
   * Miracle: if this is the **first card you drew this turn**, you may cast it for this cost as it
   * is drawn (CR 702.94a).
   *
   * A field rather than a trigger the card writes itself, and the shape is madness's exactly: the
   * **cost** has to be readable by everything that wants it, and the thing that offers the cast is
   * the engine rather than the card. `settle` raises the offer as it drains the draws, which is the
   * only moment the engine knows a card was *drawn* rather than put into a hand, and `settleOffer`
   * asks whether the cost can be paid before stopping the table with a one-button question.
   *
   * It is the first cost in this engine conditioned on **when in the turn** a card arrived. The
   * three things it needs are a draw that says which card it was, a count of the turn's draws, and
   * an offer that leaves the card where it is when declined — `GameState.drew`'s `nth`,
   * `GameState.cardsDrawnThisTurn` and `pendingOfferedCast.stays`.
   *
   * What it deliberately does not model is the **reveal**. The printed card is revealed from your
   * hand as you draw it, whether or not you then cast it; here the offer is a question put to its
   * own seat and the opponent learns the card only if it is cast. That is a hidden-information
   * difference in the player's favour and it is small — but it is a difference, and a card that
   * punished an opponent for the reveal would need the reveal to be real.
   */
  readonly miracle?: { readonly cost: string };
  /**
   * Rebound: cast it from your hand and it comes back next turn, for nothing (CR 702.88).
   *
   * The fourth card in the engine that is cast twice and the first that pays for the second casting
   * with **time** rather than with a cost. Flashback charges a second price; escape charges mana and
   * a graveyard; madness and miracle charge less than the printed cost once. Rebound charges
   * nothing at all — and the reason it is fair is that you have to still be alive next turn, and
   * your opponent gets a whole turn in between to make the second copy matter less.
   *
   * `true` rather than a cost, because there is no cost: everything about the keyword is the
   * engine's. As the spell resolves it goes to **exile** instead of to the graveyard, and the card
   * schedules a delayed trigger for its controller's next upkeep (CR 603.7) whose resolution offers
   * the free cast — so a card declaring `rebound` must carry exactly one `delayed` upkeep trigger,
   * which `reboundCast()` is for and which a test holds. The same arrangement dash and unearth use:
   * the ability lives on the card, so it gets a description, a place on the stack and a resolution
   * path without a second mechanism.
   *
   * Two halves of the rule are load-bearing and both are about the *second* casting. It only
   * happens if the spell was cast **from a hand** — see `StackObject.rebounding` — so the rebound
   * cast, which comes from exile, does not rebound again. And declining leaves the card in exile
   * for good: `pendingOfferedCast.stays` is miracle's flag doing a second job, because "do not move
   * it" is the same disposition whether the card is sitting in a hand or in an exile.
   *
   * What it deliberately does not model is the one-shot nature of the *offer* beyond the exile: a
   * card still in exile when its upkeep comes round again is not offered twice, because the delayed
   * trigger is consumed when it resolves and nothing schedules another.
   */
  readonly rebound?: true;
  /**
   * Replicate: pay this cost as many times as you like, and copy the spell for each (CR 702.56).
   *
   * The engine's first cost that can be paid **more than once on one casting**, and the first
   * number announced as a spell is cast that is not {X}. Everything else in the cost family is a
   * yes or a no: a kicker is paid or not, an alternative cost replaces the printed one or does not.
   * This is a count, and what it buys is copies rather than a bigger effect.
   *
   * Offered as **one play per count** rather than as a number picker, which is the kicker's
   * arrangement rather than {X}'s and is deliberate. The table already draws a second play on the
   * same card with a different cost; a count whose ceiling is the mana available is exactly that
   * list, one entry per affordable number, and it needs nothing new in the client. {X}'s picker
   * exists because X ranges to twenty; replicate in this pool ranges to three.
   *
   * The copies are the card's own **self spell-cast trigger**, the shape storm uses
   * (`replicate()`), reading the count off `StackObject.replicated`. Each copy keeps the original's
   * targets and its division, like storm's: the printed card offers new targets for the copies and
   * the engine does not, which is the narrower reading and the one that cannot be wrong in the
   * player's favour.
   */
  readonly replicate?: { readonly cost: string };
  /**
   * Suspend: pay a cost now to exile the card with time counters, and cast it for nothing when the
   * last counter comes off (CR 702.62).
   *
   * The only mechanic in this engine that spends **turns** as a resource. Rebound buys a second
   * casting with a turn of waiting; suspend buys a *first* casting cheaply with several — a {R}
   * sorcery on turn one that deals three damage on turn two, out of mana nobody had.
   *
   * Three pieces, each of which already existed on its own. The special action is foretell's: a
   * play from hand that is not a cast, pays a cost of its own and puts the card in exile (see
   * `auto:suspend`). The counters are ordinary counters on a card that happens not to be on the
   * battlefield. And the free cast is the offer family for the fourth time — with the one thing it
   * needed: the cast is **mandatory** when it can be made (CR 702.62c), so the offer carries
   * `mandatory` and the table offers no pass while it stands. A suspended card that *cannot* be
   * cast — no legal target — stays in exile, which is the rule and also what falls out of an offer
   * nobody can take.
   *
   * A creature cast this way gains **haste** until end of turn (CR 702.62e); nothing in this pool
   * suspends a creature yet, and the engine grants it where the cast resolves rather than making
   * each card say so.
   */
  readonly suspend?: { readonly cost: string; readonly counters: number };
  /**
   * Plot (D922, CR 702.170): "You may pay <cost> and exile this card from your hand. Cast it as a
   * sorcery on a later turn without paying its mana cost. Plot only as a sorcery." The special
   * action is `auto:plot`; the card waits in exile face up with `CardInstance.playFromExile`
   * `through: 'plotted'`, which never expires and is cast free, at sorcery speed, on a later turn.
   */
  readonly plot?: { readonly cost: string };
  /**
   * Casualty N (D923, CR 702.153a): "As you cast this spell, you may sacrifice a creature with power N
   * or greater. When you do, copy this spell." A second cast play (`casualty: true`) carries the
   * sacrifice, paid as the spell is cast; the copy is the card's own cast trigger, as replicate's is.
   */
  readonly casualty?: number;
  /**
   * Conspire (D926, CR 702.78a): "As you cast this spell, you may tap two untapped creatures you
   * control that share a color with it. When you do, copy it." A second cast play
   * (`conspire: true`); the engine taps the two weakest such creatures as the spell is cast (they
   * are then not mana sources for it), and the card's cast trigger copies it, as casualty's does.
   */
  readonly conspire?: true;
  /**
   * Splice onto Arcane (D1483, CR 702.47): "As you cast an Arcane spell, you may reveal this card
   * from your hand and pay its splice cost. If you do, add this card's effects to that spell." The
   * cost in mana; the card's own effect, targets and questions are what is added. And "Splice onto
   * instant or sorcery" (D1484): Everdream, Splicer's Skill, onto any instant or sorcery spell.
   */
  readonly splice?: { readonly onto: 'Arcane' | 'instant-or-sorcery'; readonly cost: string };
  /**
   * Emerge (D929, CR 702.119a): "You may cast this spell by sacrificing a creature and paying the
   * emerge cost reduced by that creature's mana value." A cast play (`emerged: true`) whose
   * `sacrificeOptions` are the creatures that leave the reduced cost affordable; the reduction is to
   * the generic part, and the creature is sacrificed as the spell is cast.
   */
  readonly emerge?: { readonly cost: string };
  /**
   * Awaken N (D932, CR 702.113a): "If you cast this spell for <cost>, also put N +1/+1 counters on
   * target land you control and it becomes a 0/0 Elemental creature with haste. It's still a land."
   * An alternative cost (`awakened: true`) whose play adds `AWAKEN_LAND` as its last target spec;
   * the cast moves that target to `StackObject.awakenOn`, out of the spell's own targets, so nothing
   * the spell does to "each target" touches the land.
   */
  readonly awaken?: { readonly cost: string; readonly n: number };
  /**
   * Prototype (D934, CR 702.160a): "Prototype {cost} — P/T". An alternative cost (`prototyped`)
   * that casts the card with that cost's colours and that size; the cast writes
   * `CardInstance.prototype`, which `characteristicsOf` reads as its base.
   */
  readonly prototype?: { readonly cost: string; readonly power: number; readonly toughness: number };
  /**
   * Impending (D1097, CR 702.176a): "Impending N—{cost}". An alternative cost (`impended`); a
   * permanent cast for it enters with N time counters and the `IMPENDED` marker, and while it has
   * both it is not a creature. The end-step trigger that takes a counter off is the keyword's
   * own, in `triggers`.
   */
  readonly impending?: { readonly cost: string; readonly n: number };
  /**
   * Mutate (D1987, CR 702.140): an alternative cost that casts the creature onto a non-Human
   * creature its caster owns, to merge with it. See `CardInstance.merged`.
   */
  readonly mutate?: { readonly cost: string };
  /**
   * Cipher (D936, CR 702.99): as the spell resolves its controller may exile it **encoded** on a
   * creature they control, and whenever that creature deals combat damage to a player its
   * controller may cast a copy of the card without paying its mana cost. The choice is the spell's
   * last decision; the ability is the card's `grantedTriggers` entry, handed to the creature with
   * the card as `encodedCard`.
   */
  readonly cipher?: true;
  /**
   * Umbra armor, once totem armor (D947, CR 702.89a): "If enchanted creature would be destroyed,
   * instead remove all damage from it and destroy this Aura." A replacement read by
   * `spendUmbraArmor`, which `destroy` and the lethal-damage check both ask, after a regeneration
   * shield.
   */
  readonly umbraArmor?: true;
  /**
   * Squad (D924, CR 702.157a): "As an additional cost to cast this spell, you may pay <cost> any
   * number of times. When this creature enters, create that many tokens that are copies of it." The
   * payment is replicate's (`replicate` is set to the same cost, so the same plays are offered and
   * priced); the count is recorded on the permanent as the `squad` marker, and the card's entry
   * trigger makes the copies.
   */
  readonly squad?: { readonly cost: string };
  /**
   * Dredge: a draw you may replace by milling this many cards and taking this card back
   * (CR 702.52a).
   *
   * The first replacement effect in this engine that applies to a **draw** rather than to a card
   * that is moving, and the difference is the whole of why it needed new machinery. A replaced
   * zone change can be asked about after the fact — the card has moved, `settle` finds it in the
   * list and hands it to whatever replaces it. A replaced draw cannot: the question has to be
   * answered before the card is taken, and by then it is in a hand and the answer is moot.
   *
   * So the draw is deferred rather than paused. See `drawLater` and `GameState.drawsOwed` — and the
   * rule that follows from it: dredge is offered for a draw the *engine* performs (the draw step)
   * and for a card whose draw is the last thing it does, because only a draw with nothing after it
   * can be moved to the end of the action without changing what the card does.
   *
   * The cost is cards off your own library, which is the keyword's real price: a dredge with the
   * library too short to pay is not offered at all (CR 702.52a), so it cannot be used to deck
   * yourself and it stops working exactly when you most want it.
   */
  readonly dredge?: { readonly mill: number };
  readonly replaces?: readonly {
    /**
     * Which zone change this replaces. The three are the same move seen at three widths, and a
     * card that says the widest one really does mean it:
     *
     * - `dies` — a permanent going to a graveyard **from the battlefield** (CR 700.4). Kalitas.
     * - `to-graveyard` — a card going to a graveyard **from anywhere**: a death, a discard, a
     *   mill, a spell finishing its resolution. Rest in Peace, Leyline of the Void.
     * - `leaves-battlefield` — a permanent going anywhere that is not another battlefield: dying,
     *   exiled, bounced, sacrificed. Unearth's "or if it would leave the battlefield".
     *
     * **One move is replaced once, and the widest applicable wording wins.** A creature dying
     * while an opponent has a Leyline of the Void is one event, and whichever effect replaces it
     * the creature is exiled and did not die — so no death trigger fires and nothing sees a card
     * reaching a graveyard. `settle` therefore asks the wide wordings first and drops the ids they
     * handled out of the narrower lists; see `replaceZoneChange`.
     */
    readonly on: ReplacementEvent;
    readonly description: string;
    readonly applies: (ctx: ReplacementContext) => boolean;
    readonly instead: (ctx: ReplacementContext) => GameState;
    /**
     * "If a card **or token** would be put into a graveyard…" — Rest in Peace's wording (D576).
     *
     * A token has ceased to exist by the time a replacement is asked (CR 111.7), so there is no
     * instance to hand `applies` or `instead`. What the rule changes for a token is only what it
     * did **not** do: it was exiled, so it did not reach a graveyard and did not die, and nothing
     * watching for either sees it. `applies` is asked with the token's id all the same (D1239), and
     * reads `state.vanished[subject]` for it: "your graveyard" and "a creature an opponent controls"
     * are about whose token it was. `instead` is not run, because there is nothing left to move.
     */
    readonly tokens?: boolean;
  }[];
}

/** The zone changes a card's `replaces` entry can be written against. See `CardScript.replaces`. */
/** One creature in a `creatures-died` batch (D1000), read as it last existed. */
export interface DiedCreature {
  readonly id: string;
  /** Who controlled it as it died. */
  readonly seat: SeatIndex;
  readonly token: boolean;
  readonly types: readonly string[];
}

/** A permanent in a batch of departures (D2070), read as it last existed, and whether it died. */
export interface LeftPermanent extends DiedCreature {
  readonly died: boolean;
}

/** A permanent in a batch of arrivals (D1108), read as it is on the battlefield. */
export interface EnteredPermanent extends DiedCreature {
  readonly subtypes: readonly string[];
  readonly power: number;
  readonly manaValue: number;
}

export type ReplacementEvent = 'dies' | 'to-graveyard' | 'leaves-battlefield';

/**
 * What a replacement effect is asked about: the card it is replacing the event for, and the
 * permanent whose effect this is.
 *
 * `subject` has **already made the move** by the time this runs — it is in the graveyard, the hand
 * or the exile it was heading for — which is the shape of the engine's answer to replacement
 * effects generally; see `settle`. Read it for what the card *was*, not for where it is, and read
 * `state.vanished[subject]` when what matters is the counters it was carrying on the battlefield.
 */
export interface ReplacementContext {
  readonly state: GameState;
  /** The card the event is happening to. */
  readonly subject: string;
  /** The permanent whose replacement effect this is. */
  readonly source: string;
  /** Who controls `source`. */
  readonly controller: SeatIndex;
  /**
   * Whether the move being replaced was a **discard**: a card going from a hand to a graveyard.
   *
   * Only madness asks (CR 702.35a), and only madness could: a Fiery Temper milled off the top of a
   * library, or put into a graveyard after resolving as a spell, is in the same `to-graveyard` list
   * as one that was discarded, and the card is already in the graveyard by the time this runs — so
   * the zone it came from is not readable from the board. See `GameState.discarded`.
   */
  readonly discarded: boolean;
}

export const targetCount = (spec: TargetSpec): number => Math.max(1, spec.count ?? 1);

/**
 * What every morph costs to cast face down: {3} (CR 702.37a).
 *
 * In the rule rather than on the card, so it is one constant rather than a field on each script —
 * and a constant both halves read, because `legalActions` offers the play and `castSpell` pays for
 * it, and this file exists to keep an offer and a payment from disagreeing.
 */
export const MORPH_COST = '{3}';

/**
 * A morph cost as a player reads it: "{2}{U}", "pay 3 life", or both.
 *
 * Here rather than in `legalActions` because the offer and the log both want the same sentence,
 * and two formatters would eventually disagree about one of them.
 */
export function morphCostText(cost: AbilityCost): string {
  const parts: string[] = [];
  if (cost.mana !== undefined && cost.mana !== '') parts.push(cost.mana);
  if (cost.life !== undefined) parts.push(`pay ${cost.life} life`);
  // D1328: "reveal a blue card in your hand".
  if (cost.revealColour !== undefined) {
    const WORDS: Readonly<Record<string, string>> = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };
    parts.push(`reveal a ${WORDS[cost.revealColour] ?? cost.revealColour} card in your hand`);
  }
  return parts.length === 0 ? 'nothing' : parts.join(', ');
}

/**
 * What foretelling costs: {2} (CR 702.143a).
 *
 * In the rule rather than on the card, like morph's {3}, and a constant both halves read —
 * `legalActions` offers the special action and the reducer pays for it.
 */
/** Awaken's land (D932): "target land you control". See `CardScript.awaken`. */
export const AWAKEN_LAND: TargetSpec = {
  kind: 'permanent',
  description: 'target land you control',
  friendly: true,
  filter: (state, candidate, controller) => {
    if (candidate.kind !== 'card') return false;
    const inst = state.instances[candidate.id];
    if (inst === undefined || inst.zoneSeat !== controller) return false;
    const def = state.cardDefs[inst.defKey];
    return /\bLand\b/.test(def?.typeLine ?? '');
  },
};

export const FORETELL_COST = '{2}';
