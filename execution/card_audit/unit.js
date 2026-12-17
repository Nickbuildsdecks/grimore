// Exact-parse checks for well-known cards: each line says what the table must do with the card.
'use strict';
const assert = require('assert');
const F = require('../../public/card-fx.js');
let n = 0, fail = 0;
function card(name, typeLine, oracle, check) {
  n++;
  try { check(F.analyze({ name, typeLine, oracle })); }
  catch (e) { fail++; console.error(`FAIL ${name}: ${e.message}`); }
}
const op = (eff, i = 0) => eff.ops[i];
card('Lightning Bolt', 'Instant', 'Lightning Bolt deals 3 damage to any target.', a => {
  assert.equal(a.coverage, 'full'); assert.equal(a.spell.targets.length, 1); assert.ok(a.spell.targets[0].any);
  assert.deepEqual(op(a.spell), { op: 'damage', amt: { n: 3 }, to: { t: 0 }, src: { self: true } });
});
card('Monastery Swiftspear', 'Creature — Human Monk', 'Haste\nProwess (Whenever you cast a noncreature spell, this creature gets +1/+1 until end of turn.)', a => {
  assert.ok(a.has('haste')); const t = a.triggers[0];
  assert.deepEqual(t.event, ['cast']); assert.deepEqual(t.filter, { not: 'creature' });
  assert.deepEqual(op(t.effect), { op: 'pump', to: { self: true }, p: 1, t: 1, kws: [] });
});
card('Swords to Plowshares', 'Instant', 'Exile target creature. Its controller gains life equal to its power.', a => {
  assert.equal(op(a.spell).op, 'exile'); assert.deepEqual(op(a.spell, 1), { op: 'gainLife', who: { controllerOf: 0 }, amt: { powerOf: { t: 0 } } });
});
card('Counterspell', 'Instant', 'Counter target spell.', a => { assert.deepEqual(a.spell.targets[0].kinds, ['spell']); assert.equal(op(a.spell).op, 'counter'); });
card('Mana Leak', 'Instant', 'Counter target spell unless its controller pays {3}.', a => assert.equal(op(a.spell).unless, 3));
card('Negate', 'Instant', 'Counter target noncreature spell.', a => assert.ok(a.spell.targets[0].adj.includes('noncreature')));
card('Doom Blade', 'Instant', 'Destroy target nonblack creature.', a => { assert.deepEqual(a.spell.targets[0].adj, ['nonblack']); assert.equal(op(a.spell).op, 'destroy'); });
card('Giant Growth', 'Instant', 'Target creature gets +3/+3 until end of turn.', a => assert.deepEqual(op(a.spell), { op: 'pump', to: { t: 0 }, p: 3, t: 3, kws: [] }));
card('Divination', 'Sorcery', 'Draw two cards.', a => assert.deepEqual(op(a.spell), { op: 'draw', who: { you: true }, amt: { n: 2 } }));
card('Eidolon of the Great Revel', 'Enchantment Creature — Spirit', 'Whenever a player casts a spell with mana value 3 or less, Eidolon of the Great Revel deals 2 damage to that player.', a => {
  const t = a.triggers[0]; assert.deepEqual(t.event, ['cast', 'oppCast']); assert.equal(t.filter.mvMax, 3); assert.deepEqual(op(t.effect).to, { caster: true });
});
card('Lightning Helix', 'Instant', 'Lightning Helix deals 3 damage to any target and you gain 3 life.', a => { assert.equal(a.spell.ops.length, 2); assert.equal(op(a.spell, 1).op, 'gainLife'); });
card('Path to Exile', 'Instant', 'Exile target creature. Its controller may search their library for a basic land card, put that card onto the battlefield tapped, then shuffle.', a => {
  assert.equal(op(a.spell, 1).op, 'search'); assert.deepEqual(op(a.spell, 1).who, { controllerOf: 0 }); assert.ok(op(a.spell, 1).tapped);
});
card('Wrath of God', 'Sorcery', "Destroy all creatures. They can't be regenerated.", a => assert.deepEqual(op(a.spell).to, { group: { each: 'creature', adj: [] } }));
card('Bloodstained Mire', 'Land', '{T}, Pay 1 life, Sacrifice Bloodstained Mire: Search your library for a Swamp or Mountain card, put it onto the battlefield, then shuffle.', a => {
  const ab = a.activated[0]; assert.ok(ab.cost.tap && ab.cost.sacSelf); assert.equal(ab.cost.life, 1); assert.equal(op(ab.effect).filter, 'swamp or mountain'); assert.equal(op(ab.effect).dest, 'battlefield');
});
card('Raise the Alarm', 'Instant', 'Create two 1/1 white Soldier creature tokens.', a => { const o = op(a.spell); assert.equal(o.amt.n, 2); assert.equal(o.def.power, 1); assert.equal(o.def.colors, 'W'); assert.equal(o.def.name, 'Soldier'); });
card('Mulldrifter', 'Creature — Elemental', 'Flying\nWhen Mulldrifter enters, draw two cards.\nEvoke {2}{U}', a => { assert.ok(a.has('flying')); assert.deepEqual(a.triggers[0].event, ['etb']); });
card('Prodigal Pyromancer', 'Creature — Human Wizard', '{T}: Prodigal Pyromancer deals 1 damage to any target.', a => { assert.ok(a.activated[0].cost.tap); assert.equal(op(a.activated[0].effect).amt.n, 1); });
card('Liliana of the Veil', 'Legendary Planeswalker — Liliana', '+1: Each player discards a card.\n−2: Target player sacrifices a creature.\n−6: Separate all permanents target player controls into two piles.', a => {
  assert.equal(a.activated[0].cost.loyalty, 1); assert.equal(a.activated[1].cost.loyalty, -2); assert.equal(op(a.activated[1].effect).op, 'sacrifice'); assert.equal(a.activated[2].status, 'manual');
});
card('Bonesplitter', 'Artifact — Equipment', 'Equipped creature gets +2/+0.\nEquip {1}', a => { assert.deepEqual(a.statics[0].buff, { who: 'attached', p: 2, t: 0, kws: [] }); assert.ok(a.has('equip')); });
card('Pacifism', 'Enchantment — Aura', "Enchant creature\nEnchanted creature can't attack or block.", a => { assert.deepEqual(a.enchant.kinds, ['creature']); assert.ok(a.statics[0].restrict.cantAttack); });
card('Glorious Anthem', 'Enchantment', 'Creatures you control get +1/+1.', a => assert.equal(a.statics[0].buff.who, 'mine'));
card('Fireblast', 'Instant', 'As an additional cost to cast this spell, sacrifice two Mountains.\nFireblast deals 4 damage to any target.', a => { assert.deepEqual(a.statics[0].cost, { sac: { n: 2, kind: 'mountain' } }); assert.equal(a.coverage, 'full'); });
card('Searing Spear', 'Instant', 'Searing Spear deals 3 damage to any target.', a => assert.equal(a.coverage, 'full'));
card('Lava Spike', 'Sorcery — Arcane', 'Lava Spike deals 3 damage to target player or planeswalker.', a => assert.deepEqual(a.spell.targets[0].kinds, ['player', 'planeswalker']));
card('Unsummon', 'Instant', "Return target creature to its owner's hand.", a => assert.equal(op(a.spell).op, 'bounce'));
card('Opt', 'Instant', 'Scry 1.\nDraw a card.', a => { assert.equal(op(a.spell).op, 'scry'); assert.equal(op(a.spell, 1).op, 'draw'); });
card('Kitchen Finks', 'Creature — Ouphe', 'When Kitchen Finks enters, you gain 2 life.\nPersist', a => { assert.equal(op(a.triggers[0].effect).op, 'gainLife'); assert.ok(a.has('persist')); });
card('Serra Angel', 'Creature — Angel', 'Flying, vigilance', a => { assert.ok(a.has('flying') && a.has('vigilance')); assert.equal(a.coverage, 'full'); });
card('Guttersnipe', 'Creature — Goblin Shaman', 'Whenever you cast an instant or sorcery spell, Guttersnipe deals 2 damage to each opponent.', a => {
  assert.deepEqual(a.triggers[0].filter, { is: ['instant', 'sorcery'] }); assert.deepEqual(op(a.triggers[0].effect).to, { group: { each: 'opponent' } });
});
card('Young Pyromancer', 'Creature — Human Shaman', 'Whenever you cast an instant or sorcery spell, create a 1/1 red Elemental creature token.', a => assert.equal(op(a.triggers[0].effect).def.name, 'Elemental'));
card('Abrade', 'Instant', 'Choose one —\n• Abrade deals 3 damage to target creature.\n• Destroy target artifact.', a => { assert.equal(a.spell.modal.effects.length, 2); assert.equal(a.spell.modal.choose, 1); });
card('Boros Charm', 'Instant', 'Choose one —\n• Boros Charm deals 4 damage to target player or planeswalker.\n• Permanents you control gain indestructible until end of turn.\n• Target creature gains double strike until end of turn.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.modal.effects[2].ops[0].kws, ['double strike']);
});
card('Dark Ritual', 'Instant', 'Add {B}{B}{B}.', a => assert.equal(a.coverage, 'full'));
card('Llanowar Elves', 'Creature — Elf Druid', '{T}: Add {G}.', a => assert.equal(a.activated[0].kind, 'mana'));
card('Temple of Triumph', 'Land', 'This land enters tapped.\nWhen this land enters, scry 1.\n{T}: Add {R} or {W}.', a => { assert.ok(a.statics[0].entersTapped); assert.equal(a.coverage, 'full'); });
card('Hexproof Bear', 'Creature — Bear', 'Hexproof', a => assert.ok(a.has('hexproof')));
card('Wall of Omens', 'Creature — Wall', 'Defender\nWhen Wall of Omens enters, draw a card.', a => { assert.ok(a.has('defender')); assert.equal(a.coverage, 'full'); });
card('Flametongue Kavu', 'Creature — Kavu', 'When Flametongue Kavu enters, it deals 4 damage to target creature.', a => { assert.equal(op(a.triggers[0].effect).amt.n, 4); assert.equal(a.triggers[0].effect.targets.length, 1); });
card('Ravenous Chupacabra', 'Creature — Horror', 'When Ravenous Chupacabra enters, destroy target creature an opponent controls.', a => assert.equal(a.triggers[0].effect.targets[0].ctrl, 'opp'));
card('Not Flying', 'Creature — Human', "Other creatures you control have flying.", a => assert.ok(!a.has('flying')));
card('Plummet', 'Instant', 'Destroy target creature with flying.', a => assert.equal(a.spell.targets[0].withKw, 'flying'));
card('Fatal Push', 'Instant', 'Destroy target creature if it has mana value 2 or less.\nRevolt — Destroy that creature if it has mana value 4 or less instead if a permanent you controlled left the battlefield this turn.', a => assert.equal(op(a.spell).ifMvMax, 2));
card('Fling', 'Instant', "As an additional cost to cast this spell, sacrifice a creature.\nFling deals damage equal to the sacrificed creature's power to any target.", a => assert.deepEqual(op(a.spell).amt, { sacrificedPower: true }));
card('Electrolyze', 'Instant', 'Electrolyze deals 2 damage divided as you choose among one or two targets.\nDraw a card.', a => { assert.equal(a.coverage, 'full'); const d = op(a.spell); assert.ok(d.divided); assert.equal(a.spell.targets[0].count, 2); assert.equal(a.spell.targets[0].min, 1); assert.ok(a.spell.targets[0].any); });
card('Murderous Rider', 'Creature — Human Knight', 'Lifelink\nWhen Murderous Rider dies, put it on the bottom of its owner\'s library.', a => assert.ok(a.has('lifelink')));
card('Grizzly Bears', 'Creature — Bear', '', a => assert.equal(a.coverage, 'vanilla'));
card('Faithless Looting', 'Sorcery', 'Draw two cards, then discard two cards.\nFlashback {2}{R}', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops.map(o => o.op), ['draw', 'discard']); assert.deepEqual(a.spell.ops[1].who, { you: true });
});
card('Brainstorm', 'Instant', 'Draw three cards, then put two cards from your hand on top of your library in any order.', a => {
  assert.deepEqual(a.spell.ops.map(o => o.op), ['draw', 'putBack']); assert.deepEqual(a.spell.ops[1].amt, { n: 2 });
});
card('River Boa', 'Creature — Snake', 'Islandwalk\n{G}: Regenerate River Boa.', a => {
  assert.deepEqual(a.activated[0].effect.ops, [{ op: 'regen', to: { self: true } }]);
});
card('Wrath of God', 'Sorcery', "Destroy all creatures. They can't be regenerated.", a => {
  assert.equal(a.spell.ops[0].op, 'destroy'); assert.ok(a.spell.ops[0].noRegen);
});
card('Hasty token maker', 'Sorcery', 'Create a 1/1 red Goblin creature token. It gains haste until end of turn.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops[1].to, { created: true }); assert.deepEqual(a.spell.ops[1].kws, ['haste']);
});

// ── round 2: the most-played Commander cards ──
card('Cultivate', 'Sorcery', 'Search your library for up to two basic land cards, reveal those cards, put one onto the battlefield tapped and the other into your hand, then shuffle.', a => {
  assert.equal(a.coverage, 'full'); assert.equal(op(a.spell).dest, 'split'); assert.equal(op(a.spell).filter, 'basic land'); assert.deepEqual(op(a.spell).amt, { n: 2 });
});
card('Beast Within', 'Instant', 'Destroy target permanent. Its controller creates a 3/3 green Beast creature token.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(op(a.spell, 1).who, { controllerOf: 0 }); assert.equal(op(a.spell, 1).def.power, 3);
});
card('Rhystic Study', 'Enchantment', 'Whenever an opponent casts a spell, you may draw a card unless that player pays {1}.', a => {
  const o = op(a.triggers[0].effect); assert.equal(o.op, 'unlessPay'); assert.deepEqual(o.payer, { caster: true }); assert.deepEqual(o.mana, { n: 1 }); assert.ok(o.optional);
});
card('Smothering Tithe (pay sentence)', 'Instant', "Target player may pay {2}. If they don't, you create a Treasure token.", a => {
  assert.notEqual(a.coverage, 'full');
});
card('Ponder', 'Sorcery', 'Look at the top three cards of your library, then put them back in any order. You may shuffle.\nDraw a card.', a => {
  assert.equal(a.coverage, 'full'); assert.equal(op(a.spell).op, 'dig'); assert.equal(op(a.spell).rest, 'top'); assert.ok(op(a.spell, 1).optional);
});
card('Impulse', 'Instant', 'Look at the top four cards of your library. Put one of them into your hand and the rest on the bottom of your library in any order.', a => {
  const d = op(a.spell); assert.equal(d.op, 'dig'); assert.equal(d.take.n, 1); assert.equal(d.rest, 'bottom');
});
card('Vampiric Tutor', 'Instant', 'Search your library for a card, then shuffle and put that card on top. You lose 2 life.', a => {
  assert.equal(op(a.spell).dest, 'top'); assert.ok(op(a.spell).shuffleFirst); assert.equal(op(a.spell, 1).op, 'loseLife');
});
card('Reanimate', 'Sorcery', 'Put target creature card from a graveyard onto the battlefield under your control. You lose life equal to its mana value.', a => {
  assert.equal(op(a.spell).op, 'reanimate'); assert.deepEqual(op(a.spell, 1).amt, { mvOf: { t: 0 } });
});
card('Fabled Passage', 'Land', '{T}, Sacrifice Fabled Passage: Search your library for a basic land card, put it onto the battlefield tapped, then shuffle. Then if you control four or more lands, untap that land.', a => {
  const e = a.activated[0].effect; const last = e.ops[e.ops.length - 1]; assert.equal(last.op, 'if'); assert.equal(last.cond.min, 4); assert.deepEqual(last.ops[0].to, { found: true });
});
card('Arcane Denial', 'Instant', "Counter target spell. Its controller may draw up to two cards at the beginning of the next turn's upkeep.\nYou draw a card at the beginning of the next turn's upkeep.", a => {
  assert.equal(op(a.spell, 1).op, 'delayed'); assert.equal(op(a.spell, 1).when, 'nextUpkeep'); assert.ok(op(a.spell, 1).ops[0].upTo);
});
card('Mana Vault', 'Artifact', "Mana Vault doesn't untap during your untap step.\nAt the beginning of your upkeep, you may pay {4}. If you do, untap Mana Vault.\nAt the beginning of your draw step, if Mana Vault is tapped, it deals 1 damage to you.\n{T}: Add {C}{C}{C}.", a => {
  assert.equal(a.coverage, 'full'); assert.equal(op(a.triggers[0].effect).op, 'ifDo'); assert.deepEqual(a.triggers[1].ifCond, { selfTapped: true });
});
card('Sign in Blood', 'Sorcery', 'Target player draws two cards and loses 2 life.', a => { assert.deepEqual(a.spell.ops.map(o => o.op), ['draw', 'loseLife']); assert.deepEqual(op(a.spell, 1).who, { t: 0 }); });
card('Blood Artist', 'Creature — Vampire', 'Whenever Blood Artist or another creature dies, target player loses 1 life and you gain 1 life.', a => { assert.deepEqual(a.triggers[0].event, ['dies', 'diesOther']); assert.equal(a.coverage, 'full'); });
card('Skullclamp', 'Artifact — Equipment', 'Equipped creature gets +1/-1.\nWhenever equipped creature dies, draw two cards.\nEquip {1}', a => assert.deepEqual(a.triggers[0].event, ['attachedDies']));
card('Toxic Deluge', 'Sorcery', 'As an additional cost to cast this spell, pay X life.\nAll creatures get -X/-X until end of turn.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(op(a.spell).p, { x: -1 }); });
card('Reliquary Tower', 'Land', 'You have no maximum hand size.\n{T}: Add {C}.', a => assert.equal(a.coverage, 'full'));
card('Viscera Seer', 'Creature — Vampire Wizard', 'Sacrifice a creature: Scry 1.', a => assert.deepEqual(a.activated[0].cost.sac, { kind: 'creature', other: false }));
card('Sunken Hollow', 'Land — Island Swamp', '({T}: Add {U} or {B}.)\nSunken Hollow enters tapped unless you control two or more basic lands.', a => assert.deepEqual(a.statics[0].entersTapped, { basicMin: 2 }));
card('Frantic Search', 'Instant', 'Draw two cards, then discard two cards. Untap up to three lands.', a => assert.equal(op(a.spell, 2).op, 'untapChoose'));
card('Bojuka Bog', 'Land', 'Bojuka Bog enters tapped.\nWhen Bojuka Bog enters, exile target player\'s graveyard.\n{T}: Add {B}.', a => assert.equal(op(a.triggers[0].effect).op, 'exileGy'));
card('Skullclamp-style count', 'Sorcery', 'Draw a card for each artifact you control.', a => assert.deepEqual(op(a.spell).amt, { mul: 1, count: [{ each: 'artifact', adj: [], ctrl: 'you' }] }));

// Round 3: kicker, overload, crew, modal triggers, hand reveal, devotion.
card('Burst Lightning', 'Instant', 'Kicker {4} (You may pay an additional {4} as you cast this spell.)\nBurst Lightning deals 2 damage to any target. If this spell was kicked, it deals 4 damage instead.', a => {
  assert.equal(a.coverage, 'full'); assert.equal(a.kicker, '{4}'); const o = op(a.spell);
  assert.equal(o.op, 'if'); assert.deepEqual(o.cond, { kicked: true }); assert.equal(o.ops[0].amt.n, 4); assert.equal(o.orElse[0].amt.n, 2);
});
card('Galvanic Blast', 'Instant', 'Galvanic Blast deals 2 damage to any target.\nMetalcraft — Galvanic Blast deals 4 damage instead if you control three or more artifacts.', a => {
  assert.equal(a.coverage, 'full'); const o = op(a.spell); assert.equal(o.cond.min, 3); assert.equal(o.ops[0].amt.n, 4); assert.equal(o.orElse[0].amt.n, 2);
});
card('Cyclonic Rift', 'Instant', "Return target nonland permanent you don't control to its owner's hand.\nOverload {6}{U} (You may cast this spell for its overload cost. If you do, change \"target\" in its text to \"each.\")", a => {
  assert.equal(a.coverage, 'full'); assert.equal(a.spell.targets.length, 1);
  assert.deepEqual(op(a.overload.eff).to, { group: { each: 'permanent', adj: ['nonland'], ctrl: 'opp' } });
});
card("Smuggler's Copter", 'Artifact — Vehicle', "Flying\nWhenever Smuggler's Copter attacks or blocks, you may draw a card. If you do, discard a card.\nCrew 1 (Tap any number of creatures you control with total power 1 or more: This Vehicle becomes an artifact creature until end of turn.)", a => {
  assert.equal(a.coverage, 'full'); const ab = a.activated.find(x => x.crew); assert.equal(ab.cost.crew, 1); assert.equal(op(ab.effect).op, 'animate');
});
card('Goblin Settler', 'Creature — Goblin', 'When Goblin Settler enters, choose one —\n• Create three 1/1 red Goblin creature tokens.\n• Destroy target land.', a => {
  assert.equal(a.coverage, 'full'); const md = a.triggers[0].effect.modal; assert.equal(md.choose, 1); assert.equal(md.effects.length, 2); assert.equal(op(md.effects[1]).op, 'destroy');
});
card('Thoughtseize', 'Sorcery', 'Target player reveals their hand. You choose a nonland card from it. That player discards that card. You lose 2 life.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(op(a.spell), { op: 'revealHand', who: { t: 0 }, choose: { filter: 'nonland', dest: 'graveyard' } }); assert.equal(op(a.spell, 1).op, 'loseLife');
});
card('Duress', 'Sorcery', 'Target opponent reveals their hand. You choose a noncreature, nonland card from it. That player discards that card.', a => {
  assert.equal(op(a.spell).choose.filter, 'noncreature nonland');
});
card('Gray Merchant of Asphodel', 'Creature — Zombie', 'When Gray Merchant of Asphodel enters, each opponent loses X life, where X is your devotion to black. You gain life equal to the life lost this way.', a => {
  const e = a.triggers[0].effect; assert.deepEqual(op(e).amt, { devotion: 'B' }); assert.deepEqual(op(e, 1).amt, { lifeLost: true });
});
card('Monastery Mentor', 'Creature — Human Monk', 'Prowess\nWhenever you cast a noncreature spell, create a 1/1 white Monk creature token with prowess.', a => {
  assert.equal(a.coverage, 'full'); assert.equal(op(a.triggers[1].effect).def.oracle, 'Prowess');
});

// Round 4: steal effects, proliferate, monarch, Fog, cascade, copies, blink, rebound.
card('Threaten', 'Sorcery', 'Untap target creature and gain control of it until end of turn. That creature gains haste until end of turn.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops, [{ op: 'control', to: { t: 0 }, eot: true, untap: true, haste: true }]);
});
card('Grave Pact', 'Enchantment', 'Whenever a creature you control dies, each other player sacrifices a creature.', a => {
  assert.equal(a.coverage, 'full'); assert.equal(op(a.triggers[0].effect).op, 'sacrifice');
});
card('Goblin Guide', 'Creature — Goblin Scout', "Haste\nWhenever Goblin Guide attacks, defending player reveals the top card of their library. If it's a land card, that player puts it into their hand.", a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(op(a.triggers[0].effect), { op: 'revealTop', who: { defending: true }, ifLand: 'hand' });
});
card('Steady Progress', 'Instant', 'Proliferate. (Choose any number of permanents and/or players, then give each another counter of each kind already there.)\nDraw a card.', a => {
  assert.equal(a.coverage, 'full'); assert.equal(op(a.spell).op, 'proliferate'); assert.equal(op(a.spell, 1).op, 'draw');
});
card('Fog', 'Instant', 'Prevent all combat damage that would be dealt this turn.', a => assert.deepEqual(a.spell.ops, [{ op: 'fog' }]));
card('Light Up the Stage', 'Sorcery', 'Spectacle {R} (You may cast this spell for this cost rather than its mana cost if an opponent lost life this turn.)\nExile the top two cards of your library. Until the end of your next turn, you may play those cards.', a => {
  assert.equal(op(a.spell).op, 'exileTop'); assert.deepEqual(op(a.spell, 1), { op: 'playExiled', next: true });
});
card('Queen Marchesa', 'Legendary Creature — Human Assassin', 'Deathtouch, haste\nWhen Queen Marchesa enters, you become the monarch.\nAt the beginning of your upkeep, if an opponent is the monarch, create a 1/1 black Assassin creature token with deathtouch and haste.', a => {
  assert.equal(a.coverage, 'full'); assert.equal(op(a.triggers[0].effect).op, 'monarch'); assert.deepEqual(a.triggers[1].ifCond, { oppMonarch: true });
});
card('Bloodbraid Elf', 'Creature — Elf Berserker', 'Haste\nCascade (When you cast this spell, exile cards from the top of your library until you exile a nonland card that costs less. You may cast it without paying its mana cost. Put the exiled cards on the bottom of your library in a random order.)', a => {
  assert.equal(a.coverage, 'full'); assert.equal(a.cascade, 1);
});
card('Trumpeting Carnosaur', 'Creature — Dinosaur', 'Trample\nWhen Trumpeting Carnosaur enters, discover 5.\n{2}{R}, Discard Trumpeting Carnosaur: It deals 3 damage to target creature or planeswalker.', a => {
  assert.deepEqual(op(a.triggers[0].effect), { op: 'cascade', max: 5, discover: true });
});
card('Twincast', 'Instant', 'Copy target instant or sorcery spell. You may choose new targets for the copy.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.targets[0].spellTypes, ['instant', 'sorcery']); assert.deepEqual(op(a.spell), { op: 'copySpell', to: { t: 0 } }); assert.equal(op(a.spell, 1).op, 'copyRetarget');
});
card('Kiki-Jiki, Mirror Breaker', 'Legendary Creature — Goblin Shaman', "Haste\n{T}: Create a token that's a copy of target nonlegendary creature you control, except it has haste. Sacrifice it at the beginning of the next end step.", a => {
  assert.equal(a.coverage, 'full'); const e = a.activated[0].effect;
  assert.deepEqual(op(e), { op: 'copyToken', to: { t: 0 }, amt: { n: 1 }, haste: true }); assert.deepEqual(op(e, 1), { op: 'delayed', when: 'nextEnd', ops: [{ op: 'sacRef', to: { created: true } }] });
});
card('Ephemerate', 'Instant', "Exile target creature you control, then return it to the battlefield under its owner's control.\nRebound (If you cast this spell from your hand, exile it as it resolves. At the beginning of your next upkeep, you may cast this card from exile without paying its mana cost.)", a => {
  assert.equal(a.coverage, 'full'); assert.ok(a.rebound); assert.deepEqual(op(a.spell), { op: 'flicker', to: { t: 0 }, tapped: false, yours: false });
});
card('Restoration Angel', 'Creature — Angel', 'Flash\nFlying\nWhen Restoration Angel enters, you may exile target non-Angel creature you control, then return that card to the battlefield under your control.', a => {
  assert.equal(a.coverage, 'full'); const t = a.triggers[0]; assert.equal(t.effect.targets[0].notSubtype, 'angel'); assert.equal(op(t.effect).op, 'flicker'); assert.ok(op(t.effect).optional);
  assert.equal(F.targetOk(t.effect.targets[0], { kind: 'card', typeLine: 'Creature — Angel', card: {}, ctrl: 'you', types: { isCreature: true } }), false);
  assert.equal(F.targetOk(t.effect.targets[0], { kind: 'card', typeLine: 'Creature — Human Soldier', card: {}, ctrl: 'you', types: { isCreature: true } }), true);
});

card('Smothering Tithe', 'Enchantment', "Whenever an opponent draws a card, that player may pay {2}. If they don't, you create a Treasure token.", a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].event, ['oppDraw']); const o = op(a.triggers[0].effect);
  assert.equal(o.op, 'unlessPay'); assert.deepEqual(o.payer, { caster: true }); assert.equal(o.mana.n, 2); assert.equal(o.ops[0].named, 'Treasure');
});

// round 5: Commander lands, doublers, landfall, equipment triggers, extra land drops, wheels
card('Morphic Pool', 'Land — Island Swamp', '({T}: Add {U} or {B}.)\nMorphic Pool enters tapped unless you have two or more opponents.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].entersTapped, { oppsMin: 2 });
});
card('Mystic Sanctuary', 'Land — Island', '({T}: Add {U}.)\nMystic Sanctuary enters tapped unless you control three or more other Islands.\nWhen Mystic Sanctuary enters untapped, you may put target instant or sorcery card from your graveyard on top of your library.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].entersTapped, { typeMin: 3, type: 'island' }); assert.deepEqual(a.triggers[0].ifCond, { selfTapped: false }); assert.equal(op(a.triggers[0].effect).op, 'tuck');
});
card('Doubling Season', 'Enchantment', 'If an effect would create one or more tokens under your control, it creates twice that many of those tokens instead.\nIf an effect would put one or more counters on a permanent you control, it puts twice that many of those counters on that permanent instead.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics.map(s => s.repl), [{ tokenMult: 2 }, { counterMult: 2 }]);
});
card('Hardened Scales', 'Enchantment', 'If one or more +1/+1 counters would be put on a creature you control, that many plus one +1/+1 counters are put on it instead.', a => assert.deepEqual(a.statics[0].repl, { plusOneAdd: 1 }));
card('Morbid Opportunist', 'Creature — Human Rogue', 'Whenever one or more other creatures die, draw a card. This ability triggers only once each turn.', a => {
  assert.equal(a.coverage, 'full'); const t = a.triggers[0]; assert.ok(t.once); assert.ok(t.batch); assert.deepEqual(t.event, ['diesOther']); assert.equal(op(t.effect).op, 'draw');
});
card('Professional Face-Breaker', 'Creature — Human Warrior', 'Menace\nWhenever one or more creatures you control deal combat damage to a player, create a Treasure token.\nSacrifice a Treasure: Exile the top card of your library. You may play that card this turn.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].event, ['youCombatDamage']); assert.equal(op(a.activated[0].effect, 1).op, 'playExiled');
});
card('Tireless Provisioner', 'Creature — Elf Scout', 'Landfall — Whenever a land you control enters, create a Food token or a Treasure token.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(op(a.triggers[0].effect), { op: 'tokenChoice', names: ['Food', 'Treasure'] });
});
card('Explore', 'Sorcery', 'You may play an additional land this turn.\nDraw a card.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(op(a.spell), { op: 'extraLand', n: 1 }); assert.ok(!op(a.spell).optional);
});
card('Azusa, Lost but Seeking', 'Legendary Creature — Human Monk', 'You may play two additional lands on each of your turns.', a => assert.equal(a.statics[0].extraLands, 2));
card('Windfall', 'Sorcery', 'Each player discards their hand, then draws cards equal to the greatest number of cards a player discarded this way.', a => assert.deepEqual(a.spell.ops, [{ op: 'wheel', n: 'greatest' }]));
card('Storm-Kiln Artist', 'Creature — Dwarf Shaman', 'Storm-Kiln Artist gets +1/+0 for each artifact you control.\nMagecraft — Whenever you cast or copy an instant or sorcery spell, create a Treasure token.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].self.per, { p: 1, t: 0, kind: 'artifact', other: false });
});
card('The Great Henge', 'Legendary Artifact', 'This spell costs {X} less to cast, where X is the greatest power among creatures you control.\n{T}: Add {G}{G}. You gain 2 life.\nWhenever a nontoken creature you control enters, put a +1/+1 counter on it and draw a card.', a => {
  const t = a.triggers[0]; assert.equal(t.status, 'auto'); assert.deepEqual(op(t.effect).to, { ev: true });
});
card('Sword of Fire and Ice', 'Artifact — Equipment', "Equipped creature gets +2/+2 and has protection from red and from blue.\nWhenever equipped creature deals combat damage to a player, Sword of Fire and Ice deals 2 damage to any target and you draw a card.\nEquip {2}", a => {
  const t = a.triggers[0]; assert.ok(t.attached); assert.deepEqual(t.event, ['combatDamagePlayer']); assert.equal(t.status, 'auto');
});
card('Mithril Coat', 'Legendary Artifact — Equipment', 'Indestructible\nFlash\nWhen Mithril Coat enters, attach it to target legendary creature you control.\nEquipped creature has indestructible.\nEquip {3}', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(op(a.triggers[0].effect), { op: 'attach', src: { self: true }, to: { t: 0 } });
});
card('Ash Barrens', 'Land', '{T}: Add {C}.\nBasic landcycling {1} ({1}, Discard this card: Search your library for a basic land card, reveal it, put it into your hand, then shuffle.)', a => {
  assert.equal(a.coverage, 'full'); assert.equal(a.keywords[0].find, 'basic land');
});
card('Bloom Tender', 'Creature — Elf Druid', '{T}: For each color among permanents you control, add one mana of that color.', a => assert.equal(a.coverage, 'full'));

// round 6: manlands, evasion, exalted, storm, bushido, evolve, riot
card('Celestial Colonnade', 'Land', "Celestial Colonnade enters tapped.\n{T}: Add {W} or {U}.\n{3}{W}{U}: Until end of turn, Celestial Colonnade becomes a 4/4 white and blue Elemental creature with flying and vigilance. It's still a land.", a => {
  assert.equal(a.coverage, 'full'); const o = a.activated.map(x => x.effect && x.effect.ops[0]).find(x => x && x.op === 'animate');
  assert.deepEqual(o, { op: 'animate', to: { self: true }, p: 4, t: 4, kws: ['flying', 'vigilance'], artifact: false });
});
card('Mutavault', 'Land', "{T}: Add {C}.\n{1}: Mutavault becomes a 2/2 creature with all creature types until end of turn. It's still a land.", a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.activated[1].effect.ops[0], { op: 'animate', to: { self: true }, p: 2, t: 2, kws: [], artifact: false });
});
card('Grapeshot', 'Sorcery', 'Grapeshot deals 1 damage to any target.\nStorm (When you cast this spell, copy it for each spell cast before it this turn. You may choose new targets for the copies.)', a => {
  assert.equal(a.coverage, 'full'); assert.equal(a.storm, 1);
});
card('Noble Hierarch', 'Creature — Human Druid', 'Exalted (Whenever a creature you control attacks alone, that creature gets +1/+1 until end of turn.)\n{T}: Add {G}, {W}, or {U}.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].filter, { alone: true }); assert.deepEqual(a.triggers[0].effect.ops[0].to, { ev: true });
});
card('Cloudgoat Ranger', 'Creature — Giant Warrior', 'Fear', a => assert.equal(a.coverage, 'full'));
card('Bushi Tenderfoot', 'Creature — Human Soldier', 'Bushido 1', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].event, ['block', 'blocked']); });
card('Experiment One', 'Creature — Human Ooze', 'Evolve\nRemove two +1/+1 counters from Experiment One: Regenerate Experiment One.', a => assert.ok(a.triggers[0].filter.evolve));
card('Rhythm of the Wild', 'Enchantment', "Creature spells you control can't be countered.\nNontoken creatures you control have riot.", a => assert.equal(a.coverage, 'full'));
card('Questing Druid', 'Creature — Human Druid', "Questing Druid can't be blocked by creatures with power 2 or less.", a => assert.deepEqual(a.statics[0].self, { evadePowMax: 2 }));
card('Bog Wraith', 'Creature — Wraith', 'Swampwalk', a => assert.equal(a.coverage, 'full'));

// round 6b: lands, lords, alternative costs, the draw step, entering and untapping
const sp = (a) => a.spell.ops;
card('Smothering Tithe', 'Enchantment', "Whenever an opponent draws a card, that player may pay {2}. If the player doesn't, you create a Treasure token.", a => {
  assert.equal(a.coverage, 'full'); const o = op(a.triggers[0].effect); assert.equal(o.op, 'unlessPay'); assert.deepEqual(o.payer, { caster: true }); assert.equal(o.ops[0].named, 'Treasure');
});
card('Soporific Springs', 'Land — Forest Island', "({T}: Add {G} or {U}.)\nAs Soporific Springs enters, you may pay 3 life. If you don't, it enters tapped.", a => {
  assert.equal(a.statics[0].entersTapped, 'shock'); assert.equal(a.statics[0].shockLife, 3);
});
card('Choked Estuary', 'Land', "As Choked Estuary enters, you may reveal an Island or Swamp card from your hand. If you don't, Choked Estuary enters tapped.\n{T}: Add {U} or {B}.", a => {
  assert.deepEqual(a.statics[0].entersTapped, { reveal: ['island', 'swamp'] });
});
card('Foundry Inspector', 'Artifact Creature — Construct', 'Artifact spells you cast cost {1} less to cast.', a => assert.equal(a.statics[0].status, 'none'));
card('Patchwork Banner', 'Artifact', "As Patchwork Banner enters, choose a creature type.\nCreatures you control of the chosen type get +1/+1.\n{T}: Add one mana of any color.", a => {
  assert.equal(a.coverage, 'full'); assert.equal(a.statics[1].buff.subtype, '@chosen');
});
card('Growth Spiral', 'Instant', 'Draw a card. You may put a land card from your hand onto the battlefield.', a => {
  assert.equal(sp(a)[1].op, 'putFromHand'); assert.equal(sp(a)[1].filter, 'land'); assert.ok(sp(a)[1].optional);
});
card('Takenuma, Abandoned Mire', 'Legendary Land', '{T}: Add {B}.\nChannel — {3}{B}, Discard Takenuma, Abandoned Mire: Mill three cards, then return a creature or planeswalker card from your graveyard to your hand. This ability costs {1} less to activate for each legendary creature you control.', a => {
  const o = a.activated[1].effect.ops; assert.equal(o[0].op, 'mill'); assert.deepEqual([o[1].op, o[1].dest, o[1].filter], ['graveToHand', 'hand', 'creature or planeswalker']);
});
card('Command Beacon', 'Land', '{T}: Add {C}.\n{T}, Sacrifice Command Beacon: Put your commander into your hand from the command zone.', a => assert.equal(a.activated[1].effect.ops[0].op, 'cmdToHand'));
card('Myriad Landscape', 'Land', 'Myriad Landscape enters tapped.\n{T}: Add {C}.\n{2}, {T}, Sacrifice Myriad Landscape: Search your library for up to two basic land cards that share a land type, put them onto the battlefield tapped, then shuffle.', a => {
  const o = a.activated[1].effect.ops[0]; assert.ok(o.shareType && o.tapped); assert.equal(o.amt.n, 2);
});
card('Inspiring Call', 'Instant', 'Draw a card for each creature you control with a +1/+1 counter on it. Those creatures gain indestructible until end of turn.', a => {
  assert.equal(sp(a)[0].amt.count[0].withCounter, '+1/+1'); assert.equal(sp(a)[1].to.group.withCounter, '+1/+1'); assert.deepEqual(sp(a)[1].kws, ['indestructible']);
});
card('Authority of the Consuls', 'Enchantment', 'Creatures your opponents control enter tapped.\nWhenever a creature an opponent controls enters, you gain 1 life.', a => {
  assert.deepEqual(a.statics[0].oppEnterTapped, ['creature']); assert.equal(a.triggers[0].filter.ctrl, 'opp');
});
card('Panharmonicon', 'Artifact', 'If an artifact or creature entering the battlefield causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.', a => assert.equal(a.statics[0].repl.etbDouble, 'artifact or creature'));
card('Academy Manufactor', 'Artifact Creature — Assembly-Worker', 'If you would create a Clue, Food, or Treasure token, instead create one of each.', a => assert.ok(a.statics[0].repl.manufactor));
card('Seedborn Muse', 'Creature — Spirit', "Untap all permanents you control during each other player's untap step.", a => assert.ok(a.statics[0].seedborn));
card('Force of Will', 'Instant', "You may pay 1 life and exile a blue card from your hand rather than pay this spell's mana cost.\nCounter target spell.", a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].altCost, { life: 1, exileColor: 'U' });
});
card('Sylvan Library', 'Enchantment', 'At the beginning of your draw step, you may draw two additional cards. If you do, choose two cards in your hand drawn this turn. For each of those cards, pay 4 life or put the card on top of your library.', a => {
  assert.deepEqual(a.triggers[0].event, ['drawStep']); assert.equal(op(a.triggers[0].effect).op, 'sylvan');
});
card('Mystic Remora', 'Enchantment', 'Cumulative upkeep {1}\nWhenever an opponent casts a noncreature spell, you may draw a card unless that player pays {4}.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(op(a.triggers[0].effect), { op: 'cumUpkeep', pay: { mana: '{1}' } });
});
card('Faerie Mastermind', 'Creature — Faerie Rogue', 'Flash\nFlying\nWhenever an opponent draws their second card each turn, you draw a card.\n{3}{U}: Each player draws a card.', a => assert.equal(a.triggers[0].filter.nth, 2));
card('Gamble', 'Sorcery', 'Search your library for a card, put that card into your hand, discard a card at random, then shuffle.', a => {
  assert.equal(a.coverage, 'full'); assert.ok(sp(a).some(o => o.op === 'discard' && o.random));
});
card('The One Ring', 'Legendary Artifact', 'Indestructible\nWhen The One Ring enters, if you cast it, you gain protection from everything until your next turn.\nAt the beginning of your upkeep, you lose 1 life for each burden counter on The One Ring.\n{T}: Put a burden counter on The One Ring, then draw a card for each burden counter on The One Ring.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].ifCond, { castIt: true }); assert.equal(op(a.triggers[0].effect).op, 'protectPlayer');
});
card('Soul Warden', 'Creature — Human Cleric', 'Whenever another creature enters, you gain 1 life.', a => assert.equal(a.triggers[0].filter.ctrl, null));

// round 7: removal that shuffles, protection, retargeting, taxes, free mana, reanimation, hideaway
card('Chaos Warp', 'Instant', "The owner of target permanent shuffles it into their library, then reveals the top card of their library. If it's a permanent card, they put it onto the battlefield.", a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(sp(a)[0], { op: 'chaos', to: { t: 0 } }); assert.deepEqual(a.spell.targets[0].kinds, ['permanent']);
});
card("Teferi's Protection", 'Instant', "Until your next turn, your life total can't change and you gain protection from everything. All permanents you control phase out. (While they're phased out, they're treated as though they don't exist. They phase in before you untap during your untap step.)\nExile Teferi's Protection.", a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(sp(a).map(o => o.op), ['protectPlayer', 'phaseOut', 'exile']); assert.ok(sp(a)[0].lifeLock);
});
card('Deflecting Swat', 'Instant', 'If you control a commander, you may cast this spell without paying its mana cost.\nYou may choose new targets for target spell or ability.', a => {
  assert.equal(a.coverage, 'full'); assert.equal(sp(a)[0].op, 'retarget'); assert.deepEqual(a.spell.targets[0].kinds, ['spell', 'ability']); assert.ok(a.statics[0].freeIfCommander);
});
card('Propaganda', 'Enchantment', "Creatures can't attack you unless their controller pays {2} for each creature they control that's attacking you.", a => assert.equal(a.statics[0].attackTax, 2));
card('Mox Diamond', 'Artifact', "If Mox Diamond would enter, you may discard a land card instead. If you do, put Mox Diamond onto the battlefield. If you don't, put it into its owner's graveyard.\n{T}: Add one mana of any color.", a => {
  assert.equal(a.coverage, 'full'); assert.ok(a.statics[0].moxDiamond);
});
card('Chrome Mox', 'Artifact', "Imprint — When Chrome Mox enters, you may exile a nonartifact, nonland card from your hand.\n{T}: Add one mana of any of the exiled card's colors.", a => {
  const o = op(a.triggers[0].effect); assert.equal(o.op, 'exileFromHand'); assert.equal(o.filter, 'nonartifact nonland'); assert.ok(o.optional);
});
card('Animate Dead', 'Enchantment — Aura', 'Enchant creature card in a graveyard\nWhen Animate Dead enters, if it\'s on the battlefield, it loses "enchant creature card in a graveyard" and gains "enchant creature put onto the battlefield with Animate Dead." Return enchanted creature card to the battlefield under your control and attach Animate Dead to it. When Animate Dead leaves the battlefield, that creature\'s controller sacrifices it.\nEnchanted creature gets -1/-0.', a => {
  assert.equal(a.coverage, 'full'); assert.ok(a.statics[0].animateDead); assert.deepEqual([a.statics[1].buff.p, a.statics[1].buff.t], [-1, 0]);
});
card('Orcish Bowmasters', 'Creature — Orc Archer', 'Flash\nWhen Orcish Bowmasters enters and whenever an opponent draws a card except the first one they draw in each of their draw steps, Orcish Bowmasters deals 1 damage to any target. Then amass Orcs 1.', a => {
  const t = a.triggers[0]; assert.deepEqual(t.event, ['etb', 'oppDraw']); assert.ok(t.filter.notFirstDraw);
  assert.deepEqual(t.effect.ops.map(o => o.op), ['damage', 'amass']); assert.deepEqual([t.effect.ops[1].type, t.effect.ops[1].n], ['orcs', 1]);
});
card('Mosswort Bridge', 'Land', 'Hideaway 4\nMosswort Bridge enters tapped.\n{T}: Add {G}.\n{G}, {T}: You may play the exiled card without paying its mana cost if creatures you control have total power 10 or greater.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(op(a.triggers[0].effect), { op: 'hideaway', n: 4 });
  const o = a.activated[1].effect.ops[0]; assert.equal(o.op, 'playHideaway'); assert.deepEqual(o.cond, { totalPowerMin: 10 });
});
card('War Room', 'Land', "{T}: Add {C}.\n{3}, {T}, Pay life equal to the number of colors in your commanders' color identity: Draw a card.", a => {
  assert.equal(a.coverage, 'full'); assert.ok(a.activated[1].cost.lifeCmdColors);
});
card("Jeska's Will", 'Sorcery', "Choose one. If you control a commander as you cast this spell, you may choose both instead.\n• Add {R} for each card in target opponent's hand.\n• Exile the top three cards of your library. You may play them this turn.", a => {
  assert.equal(a.coverage, 'full'); assert.ok(a.spell.modal.cmdBoth); assert.equal(a.spell.modal.effects.length, 2);
});

// round 8: graveyard searches, upkeep conditions, pacts, bounce lands, clones, equipment
card('Entomb', 'Instant', 'Search your library for a card, put that card into your graveyard, then shuffle.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual([sp(a)[0].op, sp(a)[0].dest, sp(a)[0].amt.n], ['search', 'graveyard', 1]);
});
card('Buried Alive', 'Sorcery', 'Search your library for up to three creature cards, put them into your graveyard, then shuffle.', a => {
  assert.deepEqual([sp(a)[0].dest, sp(a)[0].filter, sp(a)[0].amt.n], ['graveyard', 'creature', 3]);
});
card('Land Tax', 'Enchantment', 'At the beginning of your upkeep, if an opponent controls more lands than you, you may search your library for up to three basic land cards, reveal them, put them into your hand, then shuffle.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].ifCond, { oppMoreLands: true });
});
card('Force of Negation', 'Instant', "If it's not your turn, you may exile a blue card from your hand rather than pay this spell's mana cost.\nCounter target noncreature spell. If that spell is countered this way, exile it instead of putting it into its owner's graveyard.", a => {
  assert.equal(a.coverage, 'full'); assert.ok(sp(a)[0].exile); assert.deepEqual(a.statics[0].altCost.cond, { notYourTurn: true });
});
card('Pact of Negation', 'Instant', "Counter target spell.\nAt the beginning of your next upkeep, pay {3}{U}{U}. If you don't, you lose the game.", a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(sp(a)[1], { op: 'delayed', when: 'yourUpkeep', ops: [{ op: 'payOrLose', mana: '{3}{U}{U}' }] });
});
card("Herald's Horn", 'Artifact', "As Herald's Horn enters, choose a creature type.\nCreature spells you cast of the chosen type cost {1} less to cast.\nAt the beginning of your upkeep, look at the top card of your library. If it's a creature card of the chosen type, you may reveal it and put it into your hand.", a => {
  assert.equal(a.coverage, 'full'); assert.equal(op(a.triggers[0].effect).op, 'topToHandIf');
});
card('Simic Growth Chamber', 'Land', "Simic Growth Chamber enters tapped.\nWhen Simic Growth Chamber enters, return a land you control to its owner's hand.\n{T}: Add {G}{U}.", a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(op(a.triggers[0].effect), { op: 'returnOwn', kind: 'land' });
});
card('Whispersilk Cloak', 'Artifact — Equipment', "Equipped creature can't be blocked and has shroud.\nEquip {2}", a => {
  assert.ok(a.statics[0].restrict.unblockable); assert.deepEqual(a.statics[0].buff.kws, ['shroud']);
});
card('Blackblade Reforged', 'Legendary Artifact — Equipment', 'Equipped creature gets +1/+1 for each land you control.\nEquip legendary creature {3}\nEquip {7}', a => {
  assert.deepEqual(a.statics[0].buff.per, { kind: 'land', p: 1, t: 1 });
});
card('Shadowspear', 'Legendary Artifact — Equipment', 'Equipped creature gets +1/+1 and has trample and lifelink.\n{1}: Permanents your opponents control lose hexproof and indestructible until end of turn.\nEquip {2}', a => {
  assert.equal(a.coverage, 'full'); assert.equal(a.activated[0].effect.ops[0].op, 'shadowspear');
});
card('Anger', 'Creature — Incarnation', 'Haste\nAs long as Anger is in your graveyard and you control a Mountain, creatures you control have haste.', a => assert.equal(a.statics[0].graveHaste, 'mountain'));
card('Rakdos Charm', 'Instant', "Choose one —\n• Exile target player's graveyard.\n• Destroy target artifact.\n• Each creature deals 1 damage to its controller.", a => {
  assert.equal(a.coverage, 'full'); assert.equal(a.spell.modal.effects[2].ops[0].op, 'selfPing');
});
card('Kindred Discovery', 'Enchantment', 'As Kindred Discovery enters, choose a creature type.\nWhenever a creature you control of the chosen type enters or attacks, draw a card.', a => {
  assert.deepEqual(a.triggers[0].event, ['etbOther', 'attackOther']); assert.ok(a.triggers[0].filter.chosen);
});
card('Guardian Project', 'Enchantment', "Whenever a nontoken creature you control enters, if it doesn't have the same name as another creature you control or a creature card in your graveyard, draw a card.", a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].ifCond, { uniqueName: true });
});
card("Sevinne's Reclamation", 'Sorcery', 'Return all permanent cards with mana value 3 or less from your graveyard to the battlefield.\nFlashback {4}{W}', a => assert.deepEqual(sp(a)[0], { op: 'massReturn', mvMax: 3 }));
card('Aetherflux Reservoir', 'Artifact', "Whenever you cast a spell, you gain 1 life for each spell you've cast before it this turn.\nPay 50 life: Aetherflux Reservoir deals 50 damage to any target.", a => {
  assert.equal(a.coverage, 'full'); assert.ok(op(a.triggers[0].effect).amt.spellsBefore);
});
card('Goldspan Dragon', 'Creature — Dragon', 'Flying, haste\nWhenever Goldspan Dragon attacks or becomes the target of a spell, create a Treasure token.\nTreasures you control have "{T}, Sacrifice this artifact: Add two mana of any one color."', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].event, ['attack', 'targeted']);
});
card('Phyrexian Metamorph', 'Artifact Creature — Phyrexian Shapeshifter', "({U/P} can be paid with either {U} or 2 life.)\nYou may have Phyrexian Metamorph enter as a copy of any artifact or creature on the battlefield, except it's an artifact in addition to its other types.", a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].clone, { kind: 'artifact or creature', mine: false, addType: 'Artifact' });
});
card('Spark Double', 'Creature — Illusion', "You may have Spark Double enter as a copy of a creature or planeswalker you control, except it enters with an additional +1/+1 counter on it if it's a creature, it enters with an additional loyalty counter on it if it's a planeswalker, and it isn't legendary.", a => {
  assert.deepEqual(a.statics[0].clone, { kind: 'creature or planeswalker', mine: true, plus: true, notLegendary: true });
});
card('Clone', 'Creature — Shapeshifter', 'You may have Clone enter as a copy of any creature on the battlefield.', a => assert.equal(a.coverage, 'full'));
card('Finale of Devastation', 'Sorcery', 'Search your library and/or graveyard for a creature card with mana value X or less and put it onto the battlefield. If you search your library this way, shuffle. If X is 10 or more, creatures you control get +X/+X and gain haste until end of turn.', a => {
  assert.equal(a.coverage, 'full'); assert.ok(sp(a)[0].alsoGrave); assert.deepEqual(sp(a)[1].cond, { xMin: 10 });
});
card('Loran of the Third Path', 'Legendary Creature — Human Artificer', 'Vigilance\nWhen Loran of the Third Path enters, destroy up to one target artifact or enchantment.\n{T}: You and target opponent each draw a card.', a => assert.equal(a.coverage, 'full'));

// round 9
card('Silence', 'Instant', "Your opponents can't cast spells this turn.", a => { assert.equal(a.coverage, 'full'); assert.equal(sp(a)[0].op, 'silence'); });
card('Kutzil, Malamet Exemplar', 'Legendary Creature — Cat Warrior', "Your opponents can't cast spells during your turn.\nWhenever one or more creatures you control with power greater than their base power deal combat damage to a player, draw a card.", a => {
  assert.equal(a.coverage, 'full'); assert.equal(a.statics[0].oppCastLock, 'yourTurn'); assert.ok(a.triggers[0].anyMine && a.triggers[0].batch && a.triggers[0].filter.pumped);
});
card('Grand Abolisher', 'Creature — Human Cleric', 'During your turn, your opponents can\'t cast spells or activate abilities of artifacts, creatures, enchantments, or planeswalkers.', a => {
  assert.equal(a.statics[0].oppCastLock, 'yourTurn'); assert.equal(a.statics[0].oppAbilityLock, 'yourTurn'); assert.equal(a.coverage, 'full');
});
card('Helm of the Host', 'Legendary Artifact — Equipment', "At the beginning of combat on your turn, create a token that's a copy of equipped creature, except the token isn't legendary. That token gains haste.\nEquip {5}", a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(op(a.triggers[0].effect), { op: 'copyToken', to: { attached: true }, amt: { n: 1 }, haste: true, notLegendary: true });
});
card('Toski, Bearer of Secrets', 'Legendary Creature — Squirrel', "This spell can't be countered.\nIndestructible\nToski, Bearer of Secrets attacks each combat if able.\nWhenever a creature you control deals combat damage to a player, draw a card.", a => {
  assert.equal(a.coverage, 'full'); assert.ok(a.triggers[0].anyMine); assert.ok(!a.triggers[0].batch);
});
card("Vanquisher's Banner", 'Artifact', "As Vanquisher's Banner enters, choose a creature type.\nCreatures you control of the chosen type get +1/+1.\nWhenever you cast a creature spell of the chosen type, draw a card.", a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].filter, { is: ['creature'], chosen: true });
});
card('Selvala, Heart of the Wilds', 'Legendary Creature — Elf Scout', "Whenever another creature enters, its controller may draw a card if its power is greater than each other creature's power.\n{G}, {T}: Add X mana in any combination of colors, where X is the greatest power among creatures you control.", a => {
  assert.equal(a.coverage, 'full'); assert.equal(op(a.triggers[0].effect).op, 'selvalaDraw'); assert.ok(a.triggers[0].filter.other);
});
card('Forgotten Ancient', 'Creature — Elemental', 'Whenever a player casts a spell, you may put a +1/+1 counter on Forgotten Ancient.\nAt the beginning of your upkeep, you may move any number of +1/+1 counters from Forgotten Ancient onto other creatures.', a => {
  assert.equal(a.coverage, 'full'); assert.equal(op(a.triggers[1].effect).op, 'spreadCounters');
});
card('Kami of Whispered Hopes', 'Creature — Spirit', 'If one or more +1/+1 counters would be put on a permanent you control, that many plus one +1/+1 counters are put on it instead.\n{T}: Add X mana of any one color, where X is Kami of Whispered Hopes\'s power.', a => assert.equal(a.statics[0].repl.plusOneAdd, 1));
card('Psychosis Crawler', 'Artifact Creature — Phyrexian Horror', "Psychosis Crawler's power and toughness are each equal to the number of cards in your hand.\nWhenever you draw a card, each opponent loses 1 life.", a => {
  assert.equal(a.coverage, 'full'); assert.ok(a.statics[0].self.ptHand);
});
card('Minas Tirith', 'Legendary Land', 'Minas Tirith enters tapped unless you control a legendary creature.\n{T}: Add {W}.\n{1}{W}, {T}: Draw a card. Activate only if you attacked with two or more creatures this turn.', a => {
  assert.equal(a.coverage, 'full'); assert.ok(a.statics[0].entersTapped.legendaryCreature); assert.deepEqual(a.activated[1].limitCond, { attackedMin: 2 }); assert.ok(!a.activated[1].limitOnce);
});
card('Cabal Ritual', 'Instant', 'Add {B}{B}{B}.\nThreshold — Add {B}{B}{B}{B}{B} instead if there are seven or more cards in your graveyard.', a => assert.equal(a.coverage, 'full'));
card('Everflowing Chalice', 'Artifact', 'Multikicker {2}\nEverflowing Chalice enters with a charge counter on it for each time it was kicked.\n{T}: Add {C} for each charge counter on Everflowing Chalice.', a => {
  assert.equal(a.coverage, 'full'); assert.ok(a.multikicker); assert.equal(a.kicker, '{2}'); assert.deepEqual(a.statics[0].entersWith, { n: 'kicked', kind: 'charge' });
});
card('Cursed Mirror', 'Artifact', '{T}: Add {R}.\nAs Cursed Mirror enters, you may have it become a copy of any creature on the battlefield until end of turn, except it has haste.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].clone, { kind: 'creature', mine: false, eot: true, haste: true });
});
card('Grim Lavamancer', 'Creature — Human Wizard', '{R}, {T}, Exile two cards from your graveyard: Grim Lavamancer deals 2 damage to any target.', a => assert.ok(!a.activated[0].limitOnce));
card('Arcane Signet', 'Artifact', "{T}: Add one mana of any color in your commander's color identity.", a => assert.equal(a.coverage, 'full'));
card('Bloodghast', 'Creature — Vampire Spirit', "Bloodghast can't block.\nBloodghast has haste as long as an opponent has 10 or less life.\nLandfall — Whenever a land you control enters, you may return Bloodghast from your graveyard to the battlefield.", a => assert.ok(a.statics[0].self.cantBlock));
card('Liliana of the Veil', 'Legendary Planeswalker — Liliana', '+1: Each player discards a card.\n−2: Target player sacrifices a creature.\n−6: Separate all permanents target player controls into two piles. That player sacrifices all permanents in the pile of their choice.', a => assert.ok(!a.activated[0].limitOnce));
card('Gemstone Mine', 'Land', 'Gemstone Mine enters with three mining counters on it.\n{T}, Remove a mining counter from Gemstone Mine: Add one mana of any color. If there are no mining counters on Gemstone Mine, sacrifice it.', a => assert.deepEqual(a.statics[0].entersWith, { n: 3, kind: 'mining' }));
card('Mother of Runes', 'Creature — Human Cleric', '{T}: Target creature you control gains protection from the color of your choice until end of turn.', a => assert.ok(!a.activated[0].limitOnce));
card('Rofellos, Llanowar Emissary', 'Legendary Creature — Elf Druid', '{T}: Add {G} for each Forest you control.', a => assert.equal(a.activated.length + a.nodes.filter(n => n.kind === 'mana').length > 0, true));
card('Kessig Wolf Run', 'Land', '{T}: Add {C}.\n{X}{R}{G}, {T}: Target creature gets +X/+0 and gains trample until end of turn.', a => assert.ok(!a.activated[0].limitOnce && !a.activated[0].limitYourTurn));
card('Basalt Monolith', 'Artifact', "Basalt Monolith doesn't untap during your untap step.\n{T}: Add {C}{C}{C}.\n{3}: Untap Basalt Monolith.", a => assert.ok(a.statics[0].self.noUntap));
card('Walking Ballista', 'Artifact Creature — Construct', 'Walking Ballista enters with X +1/+1 counters on it.\n{4}: Put a +1/+1 counter on Walking Ballista.\nRemove a +1/+1 counter from Walking Ballista: It deals 1 damage to any target.', a => assert.ok(!a.activated[0].limitOnce));
card('Skullclamp', 'Artifact — Equipment', 'Equipped creature gets +1/-1.\nWhenever equipped creature dies, draw two cards.\nEquip {1}', a => assert.equal(a.coverage, 'full'));
card('Equip test: sorcery limit does not make it once each turn', 'Artifact', '{1}: Scry 1. Activate only as a sorcery.', a => { assert.ok(a.activated[0].sorcery); assert.ok(!a.activated[0].limitOnce); });
card('Once each turn limit', 'Artifact', '{1}: Scry 1. Activate only once each turn.', a => assert.ok(a.activated[0].limitOnce));
card('During your turn limit', 'Artifact', '{1}: Scry 1. Activate only during your turn.', a => { assert.ok(a.activated[0].limitYourTurn); assert.ok(!a.activated[0].limitOnce); });
card('Unparsed only-if limit', 'Artifact', '{1}: Scry 1. Activate only if a dragon died this turn.', a => { assert.equal(a.activated[0].limitCond.text, 'a dragon died this turn'); assert.equal(a.activated[0].status, 'assist'); });

card('Rest in Peace', 'Enchantment', 'When Rest in Peace enters, exile all graveyards.\nIf a card or token would be put into a graveyard from anywhere, exile it instead.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].graveExile, { who: 'all', counter: null });
});
card('Leyline of the Void', 'Enchantment', "If Leyline of the Void is in your opening hand, you may begin the game with it on the battlefield.\nIf a card would be put into an opponent's graveyard from anywhere, exile it instead.", a => {
  assert.equal(a.coverage, 'full'); assert.ok(a.statics[0].leyline); assert.equal(a.statics[1].graveExile.who, 'opp');
});
card('Dauthi Voidwalker', 'Creature — Dauthi Minion', "Shadow (This creature can block or be blocked by only creatures with shadow.)\nIf a card would be put into an opponent's graveyard from anywhere, instead exile it with a void counter on it.\n{T}, Sacrifice Dauthi Voidwalker: Choose an exiled card an opponent owns with a void counter on it. You may play it this turn without paying its mana cost.", a => {
  assert.deepEqual(a.statics[0].graveExile, { who: 'opp', counter: 'void' }); assert.equal(op(a.activated[0].effect).op, 'voidPlay'); assert.equal(a.activated[0].status, 'assist');
});
card('Leyline of Sanctity', 'Enchantment', 'If Leyline of Sanctity is in your opening hand, you may begin the game with it on the battlefield.\nYou have hexproof.', a => {
  assert.equal(a.coverage, 'full'); assert.equal(a.statics[1].playerHexproof, 'hexproof');
});
card('Necropotence', 'Enchantment', 'Skip your draw step.\nWhenever you discard a card, exile that card from your graveyard.\nPay 1 life: Exile the top card of your library face down. Put that card into your hand at the beginning of your next end step.', a => {
  assert.equal(a.coverage, 'full'); assert.ok(a.statics[0].skipDraw); assert.deepEqual(a.triggers[0].event, ['discard']); assert.deepEqual(op(a.triggers[0].effect), { op: 'exile', to: { ev: true } });
  const ops = a.activated[0].effect.ops; assert.ok(ops[0].faceDown); assert.equal(ops[1].op, 'delayed'); assert.equal(ops[1].when, 'yourEnd'); assert.deepEqual(ops[1].ops[0], { op: 'bounce', to: { exiled: true } });
});
card("Grafdigger's Cage", 'Artifact', "Creature cards in graveyards and libraries can't enter the battlefield.\nPlayers can't cast spells from graveyards or libraries.", a => {
  assert.equal(a.coverage, 'full'); assert.ok(a.statics[0].cageEnter); assert.ok(a.statics[1].cageCast);
});
card("Thassa's Oracle", 'Creature — Merfolk Wizard', "When Thassa's Oracle enters, look at the top X cards of your library, where X is your devotion to blue. Put up to one of them on top of your library and the rest on the bottom of your library in a random order. If X is greater than or equal to the number of cards in your library, you win the game.", a => {
  assert.equal(a.coverage, 'full'); const ops = a.triggers[0].effect.ops;
  assert.deepEqual(ops[0].n, { devotion: 'U' }); assert.equal(ops[0].take.dest, 'top'); assert.ok(ops[0].take.upTo); assert.equal(ops[0].rest, 'bottom'); assert.ok(ops[0].random);
  assert.deepEqual(ops[1], { op: 'if', cond: { geLib: { devotion: 'U' } }, ops: [{ op: 'winGame' }] });
});
card('Ad Nauseam', 'Instant', 'Reveal the top card of your library and put that card into your hand. You lose life equal to its mana value. You may repeat this process any number of times.', a => {
  assert.equal(a.coverage, 'full'); assert.equal(op(a.spell).op, 'adNauseam');
});
card('Shark Typhoon', 'Enchantment', "Whenever you cast a noncreature spell, create an X/X blue Shark creature token with flying, where X is that spell's mana value.\nCycling {X}{1}{U} ({X}{1}{U}, Discard this card: Draw a card.)\nWhen you cycle Shark Typhoon, create an X/X blue Shark creature token with flying.", a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(op(a.triggers[0].effect).ptX, { evMv: true }); assert.deepEqual(a.triggers[1].event, ['cycleSelf']); assert.deepEqual(op(a.triggers[1].effect).ptX, { x: true });
});
card('Ophiomancer', 'Creature — Human Shaman', 'At the beginning of each upkeep, if you control no Snakes, create a 1/1 black Snake creature token with deathtouch.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].ifCond, { count: [{ each: 'permanent', adj: [], ctrl: 'you', subtype: 'snake' }], max: 0 });
});
card('Drake Haven', 'Enchantment', 'Whenever you cycle or discard a card, you may pay {1}. If you do, create a 2/2 blue Drake creature token with flying.', a => assert.deepEqual(a.triggers[0].event, ['discard']));
card('Avenger of Zendikar X/X check: Ooze token', 'Sorcery', 'Create an X/X green Ooze creature token.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(op(a.spell).ptX, { x: true }); });

// round 11
card('Sanguine Bond', 'Enchantment', 'Whenever you gain life, target opponent loses that much life.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].event, ['lifeGain']); assert.deepEqual(op(a.triggers[0].effect), { op: 'loseLife', who: { t: 0 }, amt: { evAmt: true } });
});
card('Exquisite Blood', 'Enchantment', 'Whenever an opponent loses life, you gain that much life.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].event, ['lifeLoss']); assert.ok(a.triggers[0].filter.opp); assert.deepEqual(op(a.triggers[0].effect).amt, { evAmt: true });
});
card('"That much" outside a life trigger stays by hand', 'Sorcery', 'Target player loses that much life.', a => assert.notEqual(a.coverage, 'full'));
card('Mayhem Devil', 'Creature — Devil', 'Whenever a player sacrifices a permanent, Mayhem Devil deals 1 damage to any target.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].event, ['sacrifice']); assert.ok(a.triggers[0].effect.targets[0].any);
});
card('Intangible Virtue', 'Enchantment', 'Creature tokens you control get +1/+1 and have vigilance.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].buff, { who: 'mine', token: true, p: 1, t: 1, kws: ['vigilance'] });
});
card('Laboratory Maniac', 'Creature — Human Wizard', 'If you would draw a card while your library has no cards in it, you win the game instead.', a => { assert.equal(a.coverage, 'full'); assert.ok(a.statics[0].labMan); });
card('Greater Good', 'Enchantment', "Sacrifice a creature: Draw cards equal to the sacrificed creature's power, then discard three cards.", a => {
  assert.equal(a.coverage, 'full'); const ops = a.activated[0].effect.ops; assert.deepEqual(ops[0].amt, { sacrificedPower: true }); assert.deepEqual(ops[1].amt, { n: 3 }); assert.equal(ops[1].op, 'discard');
});
card('Altar of Dementia', 'Artifact', "Sacrifice a creature: Target player mills cards equal to the sacrificed creature's power.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(op(a.activated[0].effect), { op: 'mill', who: { t: 0 }, amt: { sacrificedPower: true } }); });
card('Mental Misstep', 'Instant', '({U/P} can be paid with either {U} or 2 life.)\nCounter target spell with mana value 1.', a => {
  assert.equal(a.coverage, 'full'); const t = a.spell.targets[0]; assert.equal(t.mvMin, 1); assert.equal(t.mvMax, 1);
});
card('Mana value "or less" still wins over the exact form', 'Instant', 'Counter target spell with mana value 2 or less.', a => { const t = a.spell.targets[0]; assert.equal(t.mvMax, 2); assert.equal(t.mvMin, undefined); });
card('Sram, Senior Edificer', 'Legendary Creature — Dwarf Advisor', 'Whenever you cast an Aura, Equipment, or Vehicle spell, draw a card.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].filter.is, ['aura', 'equipment', 'vehicle']); assert.equal(a.triggers[0].text, 'whenever you cast an aura, equipment, or vehicle spell, draw a card');
});
card('Reckless Fireweaver', 'Creature — Human Artificer', 'Whenever an artifact you control enters, Reckless Fireweaver deals 1 damage to each opponent.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].filter, { kind: 'artifact', ctrl: 'you', other: false });
});
card('Crucible of Worlds', 'Artifact', 'You may play lands from your graveyard.', a => { assert.equal(a.coverage, 'full'); assert.ok(a.statics[0].playLandsGy); });
card('Arbor Elf', 'Creature — Elf Druid', '{T}: Untap target Forest.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.activated[0].effect.targets[0].kinds, ['land']); assert.equal(a.activated[0].effect.targets[0].subtype, 'forest'); });
card('Accursed Marauder', 'Creature — Zombie Warrior', 'When this creature enters, each player sacrifices a nontoken creature of their choice.', a => { assert.equal(a.coverage, 'full'); assert.equal(op(a.triggers[0].effect).kind, 'nontoken creature'); });
card('Bedevil', 'Instant', 'Destroy target artifact, creature, or planeswalker.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.targets[0].kinds, ['artifact', 'creature', 'planeswalker']); });

// round 11, part 2
card('Pyroblast', 'Instant', "Choose one —\n• Counter target spell if it's blue.\n• Destroy target permanent if it's blue.", a => {
  assert.equal(a.coverage, 'full'); const md = a.spell.modal || a.nodes.find(n => n.kind === 'modal'); assert.ok(md);
});
card('Overwhelming Stampede', 'Sorcery', 'Until end of turn, creatures you control gain trample and get +X/+X, where X is the greatest power among creatures you control.', a => {
  assert.equal(a.coverage, 'full'); const o = op(a.spell); assert.equal(o.op, 'pump'); assert.deepEqual(o.kws, ['trample']); assert.ok(o.p.maxPower);
});
card('"Gain trample and get +2/+2" keeps the pump', 'Instant', 'Creatures you control gain trample and get +2/+2 until end of turn.', a => { const o = op(a.spell); assert.equal(o.p, 2); assert.equal(o.t, 2); assert.deepEqual(o.kws, ['trample']); });
card('A keyword list with a non-keyword is not a keyword grant', 'Instant', 'Target creature gains flying and can block an additional creature until end of turn.', a => assert.notEqual(a.coverage, 'full'));
card('Protection from two colors', 'Creature — Bird', 'Flying, protection from black and from red', a => {
  assert.equal(a.coverage, 'full'); const k = a.keywords.find(x => x.name === 'protection'); assert.deepEqual(k.prot, ['B', 'R']); assert.equal(k.status, 'auto');
});
card('Mother of Runes', 'Creature — Human Cleric', '{T}: Target creature you control gains protection from the color of your choice until end of turn.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(op(a.activated[0].effect).kws, ['protection from the color of your choice']);
});
card('Sword of Fire and Ice', 'Artifact — Equipment', 'Equipped creature gets +2/+2 and has protection from red and from blue.\nWhenever equipped creature deals combat damage to a player, Sword of Fire and Ice deals 2 damage to any target and you draw a card.\nEquip {2}', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].buff.kws, ['protection from red&from blue']);
});
card('Sword of Feast and Famine', 'Artifact — Equipment', 'Equipped creature gets +2/+2 and has protection from black and from green.\nWhenever equipped creature deals combat damage to a player, that player discards a card and you untap all lands you control.\nEquip {2}', a => {
  assert.equal(a.coverage, 'full'); const ops = a.triggers[0].effect.ops; assert.deepEqual(ops[0].who, { damagedPlayer: true }); assert.equal(ops[1].op, 'untap');
});
card('Sword of Light and Shadow: only the return is optional', 'Artifact — Equipment', 'Equipped creature gets +2/+2 and has protection from white and from black.\nWhenever equipped creature deals combat damage to a player, you gain 3 life and you may return up to one target creature card from your graveyard to your hand.\nEquip {2}', a => {
  assert.equal(a.coverage, 'full'); const ops = a.triggers[0].effect.ops; assert.ok(!ops[0].optional); assert.ok(ops[1].optional);
});
card('Sword of Body and Mind: "that player" after a token is the damaged player', 'Artifact — Equipment', 'Equipped creature gets +2/+2 and has protection from green and from blue.\nWhenever equipped creature deals combat damage to a player, you create a 2/2 green Wolf creature token and that player mills ten cards.\nEquip {2}', a => {
  assert.deepEqual(a.triggers[0].effect.ops[1].who, { damagedPlayer: true });
});
card('Sword of War and Peace', 'Artifact — Equipment', 'Equipped creature gets +2/+2 and has protection from red and from white.\nWhenever equipped creature deals combat damage to a player, Sword of War and Peace deals damage to that player equal to the number of cards in their hand and you gain 1 life for each card in your hand.\nEquip {2}', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].effect.ops[0].amt, { handOf: { damagedPlayer: true } });
});
card('Mirkwood Bats', 'Creature — Bat', 'Flying\nWhenever you create or sacrifice a token, each opponent loses 1 life.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].event, ['etbOther', 'sacrifice']); assert.ok(a.triggers[0].filter.token);
});
card('Welcoming Vampire', 'Creature — Vampire', 'Flying\nWhenever one or more other creatures you control with power 2 or less enter, draw a card. This ability triggers only once each turn.', a => {
  assert.equal(a.coverage, 'full'); assert.equal(a.triggers[0].filter.powMax, 2);
});
card('Welcoming Vampire', 'Creature — Vampire', 'Flying\nWhenever one or more other creatures with power 2 or less enter the battlefield under your control, draw a card. This ability triggers only once each turn.', a => {
  assert.equal(a.coverage, 'full'); assert.equal(a.triggers[0].filter.powMax, 2); assert.ok(a.triggers[0].filter.other);
});
card('Adeline, Resplendent Cathar', 'Legendary Creature — Human Knight', "Vigilance\nAdeline's power is equal to the number of creatures you control.\nWhenever you attack, for each opponent, create a 1/1 white Human creature token that's tapped and attacking that player or a planeswalker they control.", a => {
  assert.equal(a.coverage, 'full'); assert.ok(a.statics[0].self.cda && !a.statics[0].self.cda.both); const o = op(a.triggers[0].effect); assert.ok(o.perOpp && o.attacking && o.tapped);
});
card('Hero of Bladehold', 'Creature — Human Knight', 'Battle cry\nWhenever Hero of Bladehold attacks, create two 1/1 white Soldier creature tokens that are tapped and attacking.', a => {
  const o = a.triggers.find(t => t.event && t.event.includes('attack') && /^whenever/.test(t.text)).effect.ops[0]; assert.ok(o.attacking && o.tapped); assert.equal(o.amt.n, 2);
});
card('Howling Mine', 'Artifact', "At the beginning of each player's draw step, if Howling Mine is untapped, that player draws an additional card.", a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(op(a.triggers[0].effect).who, { caster: true }); assert.ok(a.triggers[0].each && a.triggers[0].active);
});
card('Mentor of the Meek', 'Creature — Human Soldier', 'Whenever another creature with power 2 or less you control enters, you may pay {1}. If you do, draw a card.', a => {
  assert.equal(a.coverage, 'full'); assert.equal(a.triggers[0].filter.powMax, 2); assert.equal(op(a.triggers[0].effect).op, 'ifDo');
});
card('Tireless Tracker', 'Creature — Human Scout', 'Whenever a land you control enters, investigate.\nWhenever you sacrifice a Clue, put a +1/+1 counter on Tireless Tracker.', a => {
  assert.equal(a.coverage, 'full'); assert.equal(a.triggers[1].filter.sacKind, 'clue');
});
card('Purphoros, God of the Forge', 'Legendary Enchantment Creature — God', "Indestructible\nAs long as your devotion to red is less than five, Purphoros isn't a creature.\nWhenever another creature you control enters, Purphoros deals 2 damage to each opponent.\n{2}{R}: Creatures you control get +1/+0 until end of turn.", a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].self.godDevotion, { colors: 'R', n: 5 });
});
card('Chasm Skulker', 'Creature — Squid Horror', 'Whenever you draw a card, put a +1/+1 counter on Chasm Skulker.\nWhen Chasm Skulker dies, create X 1/1 blue Squid creature tokens with islandwalk, where X is the number of +1/+1 counters on Chasm Skulker.', a => {
  assert.equal(a.coverage, 'full'); assert.equal(op(a.triggers[1].effect).def.oracle, 'Islandwalk');
});
card('A spell can grant islandwalk until end of turn', 'Instant', 'Target creature gains islandwalk until end of turn.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops[0].kws, ['islandwalk']); });
card('Sheoldred, the Apocalypse', 'Legendary Creature — Phyrexian Praetor', 'Deathtouch\nWhenever you draw a card, you gain 2 life.\nWhenever an opponent draws a card, they lose 2 life.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(op(a.triggers[1].effect).who, { caster: true });
});
card("Akroma's Will", 'Instant', "Choose one. If you control a commander as you cast this spell, you may choose both instead.\n• Creatures you control gain flying, vigilance, and double strike until end of turn.\n• Creatures you control gain lifelink, indestructible, and protection from each color until end of turn.", a => {
  assert.equal(a.coverage, 'full'); assert.ok(a.spell.modal.cmdBoth); assert.ok(op(a.spell.modal.effects[1]).kws.includes('protection from each color')); assert.deepEqual(F.protTokens('protection from each color'.slice(11)).sort(), ['B', 'G', 'R', 'U', 'W']);
});
card("Archdruid's Charm", 'Instant', "Choose one —\n• Search your library for a creature or land card and reveal it. Put it onto the battlefield tapped if it's a land card. Otherwise, put it into your hand. Then shuffle.\n• Put a +1/+1 counter on target creature you control. It deals damage equal to its power to target creature you don't control.\n• Exile target artifact or enchantment.", a => {
  assert.equal(a.coverage, 'full'); const s0 = op(a.spell.modal.effects[0]); assert.equal(s0.dest, 'landBf'); assert.ok(s0.tapped); assert.equal(s0.filter, 'creature or land');
});
card('Curiosity', 'Enchantment — Aura', 'Enchant creature\nWhenever enchanted creature deals damage to an opponent, you may draw a card.', a => {
  assert.equal(a.coverage, 'full'); const t = a.triggers[0]; assert.deepEqual(t.event, ['dmgPlayer']); assert.ok(t.attached && t.filter.opp); assert.ok(op(t.effect).optional);
});
card('Ancient Copper Dragon', 'Creature — Elder Dragon', 'Flying\nWhenever Ancient Copper Dragon deals combat damage to a player, roll a d20. You create a number of Treasure tokens equal to the result.', a => {
  assert.equal(a.coverage, 'full'); const e = a.triggers[0].effect; assert.deepEqual(op(e), { op: 'roll', sides: 20 }); assert.deepEqual(op(e, 1).amt, { roll: true }); assert.equal(op(e, 1).named, 'Treasure');
});
card('Living Death', 'Sorcery', 'Each player exiles all creature cards from their graveyard, then sacrifices all creatures they control, then puts all cards they exiled this way onto the battlefield.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops, [{ op: 'livingDeath' }]);
});
card('Plaguecrafter', 'Creature — Human Shaman', "When Plaguecrafter enters the battlefield, each player sacrifices a creature or planeswalker. Each player who can't discards a card.", a => {
  assert.equal(a.coverage, 'full'); const o = op(a.triggers[0].effect); assert.equal(o.op, 'sacrifice'); assert.ok(o.orDiscard); assert.equal(a.triggers[0].effect.ops.length, 1);
});
card('Sheoldred, Whispering One', 'Legendary Creature — Phyrexian Praetor', "Swampwalk\nAt the beginning of your upkeep, return target creature card from your graveyard to the battlefield.\nAt the beginning of each opponent's upkeep, that player sacrifices a creature.", a => {
  assert.equal(a.coverage, 'full'); const t = a.triggers[1]; assert.ok(t.active); assert.deepEqual(op(t.effect).who, { caster: true }); assert.equal(op(t.effect).kind, 'creature');
});
card('Avacyn, Angel of Hope', 'Legendary Creature — Angel', 'Flying, vigilance, indestructible\nAvacyn and other permanents you control have indestructible.', a => {
  assert.equal(a.coverage, 'full'); const b = a.statics[0].buff; assert.ok(b.perms); assert.deepEqual(b.kws, ['indestructible']);
});
card('Imperial Recruiter', 'Creature — Human Advisor', 'When Imperial Recruiter enters the battlefield, search your library for a creature card with power 2 or less, reveal it, put it into your hand, then shuffle.', a => {
  assert.equal(a.coverage, 'full'); const s = op(a.triggers[0].effect); assert.equal(s.powMax, 2); assert.equal(s.dest, 'hand');
});
card('Goreclaw, Terror of Qal Sisma', 'Legendary Creature — Bear', 'Creature spells you cast with power 4 or greater cost {2} less to cast.\nWhenever Goreclaw, Terror of Qal Sisma attacks, each creature you control with power 4 or greater gets +1/+1 and gains trample until end of turn.', a => {
  assert.equal(a.coverage, 'full'); assert.equal(op(a.triggers[0].effect).to.group.powMin, 4);
});
card('Blind Obedience', 'Enchantment', 'Extort (Whenever you cast a spell, you may pay {W/B}. If you do, each opponent loses 1 life and you gain that much life.)\nArtifacts and creatures your opponents control enter tapped.', a => {
  assert.equal(a.coverage, 'full'); const t = a.triggers[0]; assert.deepEqual(t.event, ['cast']); const d = op(t.effect); assert.equal(d.op, 'ifDo'); assert.ok(d.optional); assert.equal(d.ops[0].cost, '{W/B}'); assert.deepEqual(d.then[1].amt, { lifeLost: true });
});
card('Unnatural Growth', 'Enchantment', 'At the beginning of each combat, double the power and toughness of each creature you control until end of turn.', a => {
  assert.equal(a.coverage, 'full'); const t = a.triggers[0]; assert.deepEqual(t.event, ['beginCombat']); assert.ok(t.each); assert.equal(op(t.effect).double, 'pt');
});
card("Green Sun's Zenith", 'Sorcery', "Search your library for a green creature card with mana value X or less, put it onto the battlefield, then shuffle. Shuffle Green Sun's Zenith into its owner's library.", a => {
  assert.equal(a.coverage, 'full'); assert.equal(op(a.spell).mvMax, 'X'); assert.equal(a.spell.ops[a.spell.ops.length - 1].op, 'shuffleSelfIn');
});
card('Kindred Dominance', 'Sorcery', "Choose a creature type. Destroy all creatures that aren't of the chosen type.", a => {
  assert.equal(a.coverage, 'full'); assert.equal(op(a.spell).op, 'chooseType'); assert.equal(op(a.spell, 1).to.group.notSubtype, '@chosen');
});
card('Distant Melody', 'Sorcery', 'Choose a creature type. Draw a card for each permanent you control of that type.', a => {
  assert.equal(a.coverage, 'full'); assert.equal(op(a.spell, 1).amt.count[0].subtype, '@chosen');
});
card('Incubation Druid', 'Creature — Elf Druid', "{T}: Add one mana of any type that a land you control could produce. If Incubation Druid has a +1/+1 counter on it, add three mana of any one type that a land you control could produce instead.\n{3}{G}{G}: Adapt 3. (If this creature has no +1/+1 counters on it, put three +1/+1 counters on it.)", a => {
  assert.equal(a.coverage, 'full'); const c = op(a.activated.find(x => x.effect && x.effect.ops.length).effect); assert.equal(c.op, 'counters'); assert.ok(c.ifNone); assert.deepEqual(c.amt, { n: 3 });
});
card('Ghostly Flicker', 'Instant', 'Exile two target artifacts, creatures, and/or lands you control, then return those cards to the battlefield under your control.', a => {
  assert.equal(a.coverage, 'full'); assert.equal(a.spell.targets[0].count, 2); assert.deepEqual(a.spell.targets[0].kinds, ['artifact', 'creature', 'land']); assert.equal(op(a.spell).op, 'flicker');
});
card('Whip of Erebos', 'Legendary Enchantment Artifact', "Creatures you control have lifelink.\n{2}{B}{B}, {T}: Return target creature card from your graveyard to the battlefield. It gains haste. Exile it at the beginning of the next end step. If it would leave the battlefield, exile it instead of putting it anywhere else. Activate only as a sorcery.", a => {
  assert.equal(a.coverage, 'full'); const ops = a.activated[0].effect.ops.map(o => o.op); assert.deepEqual(ops, ['reanimate', 'pump', 'delayed', 'exileOnLeave']);
});
card("Chandra's Ignition", 'Sorcery', "Target creature you control deals damage equal to its power to each other creature and each opponent.", a => {
  assert.equal(a.coverage, 'full'); const d = op(a.spell); assert.equal(d.to.group.notT, 0); assert.deepEqual(d.src, { t: 0 }); assert.equal(op(a.spell, 1).to.group.each, 'opponent');
});
card('Hellspark Elemental', 'Creature — Elemental', 'Trample, haste\nAt the beginning of the end step, sacrifice Hellspark Elemental.\nUnearth {1}{R} ({1}{R}: Return this card from your graveyard to the battlefield. It gains haste. Exile it at the beginning of the next end step or if it would leave the battlefield. Unearth only as a sorcery.)', a => {
  assert.equal(a.coverage, 'full'); assert.ok(a.triggers[0].each); assert.ok(a.keywords.some(k => /unearth/.test(k.name || k.text || k)));
});
card('Fury', 'Creature — Elemental Incarnation', 'Double strike\nWhen Fury enters, it deals 4 damage divided as you choose among any number of target creatures and/or planeswalkers.\nEvoke—Exile a red card from your hand.', a => {
  assert.equal(a.coverage, 'full'); const t = a.triggers.find(x => x.text !== 'evoke'); assert.deepEqual(t.effect.targets[0].kinds, ['creature', 'planeswalker']); assert.equal(t.effect.targets[0].count, 'any'); assert.ok(op(t.effect).divided);
  assert.deepEqual(a.evoke, { cost: '', exileColor: 'R' }); assert.deepEqual(a.triggers.find(x => x.text === 'evoke').ifCond, { evoked: true });
});
card('Mulldrifter', 'Creature — Elemental', "Flying\nWhen Mulldrifter enters, draw two cards.\nEvoke {2}{U} (You may cast this spell for its evoke cost. If you do, it's sacrificed when it enters.)", a => {
  assert.equal(a.coverage, 'full'); assert.equal(a.evoke.cost, '{2}{u}'); assert.equal(op(a.triggers.find(x => x.text === 'evoke').effect).op, 'sacSelf');
});
card('Solitude', 'Creature — Elemental Incarnation', "Flash\nLifelink\nWhen Solitude enters, exile up to one other target creature. That creature's controller gains life equal to its power.\nEvoke—Exile a white card from your hand.", a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(op(a.triggers[0].effect, 1).who, { controllerOf: 0 });
});
card('Endurance', 'Creature — Elemental Incarnation', 'Reach, flash\nWhen Endurance enters, up to one target player puts all the cards from their graveyard on the bottom of their library in a random order.\nEvoke—Exile a green card from your hand.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(op(a.triggers[0].effect), { op: 'gyToBottom', who: { t: 0 } });
});
card('Steel Overseer', 'Artifact Creature — Construct', '{T}: Put a +1/+1 counter on each artifact creature you control.', a => {
  assert.equal(a.coverage, 'full'); assert.deepEqual(op(a.activated[0].effect).to.group.adj, ['artifact']);
});
card('Shared Animosity', 'Enchantment', 'Whenever a creature you control attacks, it gets +1/+0 until end of turn for each other attacking creature that shares a creature type with it.', a => {
  assert.equal(a.coverage, 'full'); const p = op(a.triggers[0].effect); assert.deepEqual(p.to, { ev: true }); assert.deepEqual(p.p.cnt, { sharesTypeAttacking: true }); assert.equal(p.t, 0);
});
card('Hellkite Tyrant', 'Creature — Dragon', 'Flying, trample\nWhenever Hellkite Tyrant deals combat damage to a player, gain control of all artifacts that player controls.\nAt the beginning of your upkeep, if you control twenty or more artifacts, you win the game.', a => {
  assert.equal(a.coverage, 'full'); assert.equal(op(a.triggers[0].effect).to.group.ofPlayer, 'damagedPlayer'); assert.equal(a.triggers[1].ifCond.min, 20);
});
card('Tribute to the World Tree', 'Enchantment', 'Whenever a creature you control enters, if its power is 3 or greater, draw a card. Otherwise, put two +1/+1 counters on it.', a => {
  assert.equal(a.coverage, 'full'); const p = a.triggers[0].effect.ops[0]; assert.equal(p.op, 'if'); assert.equal(p.cond.evPowMin, 3); assert.equal(p.ops[0].op, 'draw'); assert.ok(p.orElse && p.orElse.length === 1);
});
card('Inti, Seneschal of the Sun', 'Legendary Creature — Human Knight', 'Whenever you attack, you may discard a card. When you do, put a +1/+1 counter on target attacking creature. It gains trample until end of turn.\nWhenever you discard one or more cards, exile the top card of your library. You may play that card until your next end step.', a => {
  assert.equal(a.coverage, 'full'); const r = a.triggers[0].effect.ops[0]; assert.equal(r.op, 'ifDo'); assert.equal(r.reflex.targets.length, 1); assert.equal(r.reflex.ops.length, 2); assert.equal(a.triggers[0].effect.targets.length, 0);
  assert.ok(a.triggers[1].effect.ops.some(o => o.op === 'playExiled' && o.endStep));
});
card("Eladamri's Call", 'Instant', 'Search your library for a creature card, reveal that card, put it into your hand, then shuffle.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.spell.ops[0].dest, 'hand'); });
card('Test Reflex', 'Sorcery', 'You may pay 2 life. When you do, Test Reflex deals 2 damage to any target.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.spell.targets.length, 0); assert.equal(a.spell.ops[0].ops[0].op, 'payLife'); });
card("Dispel", "Instant", "Counter target instant spell.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.targets[0].spellTypes, ['instant']); });
card("Soul's Attendant", "Creature — Human Cleric", "Whenever another creature enters, you may gain 1 life.", a => { assert.equal(a.coverage, 'full'); assert.equal(a.triggers[0].effect.ops[0].op, 'gainLife'); });
card("Ichor Wellspring", "Artifact", "When Ichor Wellspring enters or is put into a graveyard from the battlefield, draw a card.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].event, ['etb','dies']); });
card("Eidolon of Blossoms", "Enchantment Creature — Spirit", "Constellation — Whenever Eidolon of Blossoms or another enchantment you control enters, draw a card.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].event, ['etb','etbOther']); assert.equal(a.triggers[0].filter.kind, 'enchantment'); });
card("Old Gnawbone", "Legendary Creature — Dragon", "Flying\nWhenever a creature you control deals combat damage to a player, create that many Treasure tokens.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].effect.ops[0].amt, {evAmt:true}); assert.equal(a.triggers[0].effect.ops[0].named, 'Treasure'); });
card("Angel of the Ruins", "Creature — Angel", "Flying\nWhen Angel of the Ruins enters, exile up to two target artifacts and/or enchantments.\nPlainscycling {2}", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].effect.targets[0].kinds, ['artifact','enchantment']); assert.equal(a.triggers[0].effect.targets[0].upTo, true); });
card("Omnath, Locus of Rage", "Legendary Creature — Elemental", "Landfall — Whenever a land you control enters, create a 5/5 red and green Elemental creature token.\nWhenever Omnath, Locus of Rage or another Elemental you control dies, Omnath deals 3 damage to any target.", a => { assert.equal(a.coverage, 'full'); assert.equal(a.triggers.length, 2); });
card("Dragon Tempest", "Enchantment", "Whenever a creature you control with flying enters, it gains haste until end of turn.\nWhenever a Dragon you control enters, it deals X damage to any target, where X is the number of Dragons you control.", a => { assert.equal(a.coverage, 'full'); assert.equal(a.triggers.length, 2); assert.deepEqual(a.triggers[0].effect.ops[0].to, {ev:true}); assert.equal(a.triggers[0].filter.kw, 'flying'); });
card("Hammer of Nazahn", "Legendary Artifact — Equipment", "Whenever Hammer of Nazahn or another Equipment you control enters, you may attach that Equipment to target creature you control.\nEquipped creature gets +2/+0 and has indestructible.\nEquip {4}", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].effect.ops[0].src, {ev:true}); });
card("Nadier's Nightblade", "Creature — Elf Warrior", "Whenever a token you control leaves the battlefield, each opponent loses 1 life and you gain 1 life.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].event, ['ltbOther']); });
card("Kappa Cannoneer", "Artifact Creature — Turtle Warrior", "Improvise\nWard {4}\nWhenever an artifact you control enters, put a +1/+1 counter on Kappa Cannoneer and it can't be blocked this turn.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].effect.ops[1].to, {self:true}); });
card("Leyline of Anticipation", "Enchantment", "If Leyline of Anticipation is in your opening hand, you may begin the game with it on the battlefield.\nYou may cast spells as though they had flash.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[1].flashAll, {kinds:null}); });
card("Changeling Outcast", "Creature — Shapeshifter", "Changeling\nChangeling Outcast can't block and can't be blocked.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].self, {cantBlock:true, unblockable:true}); });
card("Courser of Kruphix", "Enchantment Creature — Centaur", "Play with the top card of your library revealed.\nYou may play lands from the top of your library.\nWhenever a land you control enters, you gain 1 life.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].top, {reveal:true}); assert.deepEqual(a.statics[1].top, {lands:true, spells:false}); });
card("Bolas's Citadel", "Legendary Artifact", "You may look at the top card of your library any time.\nYou may play lands and cast spells from the top of your library. If you cast a spell this way, pay life equal to its mana value rather than pay its mana cost.\n{T}, Sacrifice ten nonland permanents: Each opponent loses 10 life.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[1].top, {lands:true, spells:null, payLife:true}); assert.deepEqual(a.activated[0].cost.sac, {kind:'nonland permanent', other:false, n:10}); });
card("Vizier of the Menagerie", "Creature — Naga Cleric", "You may look at the top card of your library any time.\nYou may cast creature spells from the top of your library.\nYou can spend mana as though it were mana of any type to cast creature spells.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[1].top.spells, ['creature']); assert.ok(a.statics[2].anyMana); });
card("Ragavan, Nimble Pilferer", "Legendary Creature — Monkey Pirate", "Whenever Ragavan, Nimble Pilferer deals combat damage to a player, create a Treasure token and exile the top card of that player's library. Until end of turn, you may cast that card.", a => { assert.equal(a.coverage, 'full'); const o = a.triggers[0].effect.ops; assert.deepEqual(o[1].who, {damagedPlayer:true}); assert.equal(o[2].op, 'playExiled'); assert.ok(o[2].castOnly); });
card("Syr Konrad, the Grim", "Legendary Creature — Human Knight", "Whenever another creature dies, or a creature card is put into a graveyard from anywhere other than the battlefield, or a creature card leaves your graveyard, Syr Konrad, the Grim deals 1 damage to each opponent.\n{1}{B}: Each player mills a card.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].event, ['diesOther','toGyOther','leftGy']); assert.ok(a.triggers[0].filter.gyMine); });
card("Terror of the Peaks", "Creature — Dragon", "Flying\nSpells your opponents cast that target Terror of the Peaks cost an additional 3 life to cast.\nWhenever another creature you control enters, Terror of the Peaks deals damage equal to that creature's power to any target.", a => { assert.equal(a.coverage, 'full'); assert.equal(a.statics[0].targetLifeTax, 3); assert.deepEqual(a.triggers[0].effect.ops[0].amt, {powerOf:{ev:true}}); });
card("Bloodghast", "Creature — Vampire Spirit", "Bloodghast can't block.\nBloodghast has haste as long as an opponent has 10 or less life.\nLandfall — Whenever a land you control enters, you may return Bloodghast from your graveyard to the battlefield.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[1].cond, {oppLifeMax:10}); assert.deepEqual(a.statics[1].self.kws, ['haste']); });
card("Werebear", "Creature — Human Bear Druid", "{T}: Add {G}.\nThreshold — Werebear gets +3/+3 as long as seven or more cards are in your graveyard.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].cond, {gyMin:7}); assert.equal(a.statics[0].self.p, 3); });
card("Kird Ape", "Creature — Ape", "Kird Ape gets +1/+2 as long as you control a Forest.", a => { assert.equal(a.coverage, 'full'); assert.ok(a.statics[0].cond); assert.equal(a.statics[0].self.t, 2); });
card("Zulaport Cutthroat", "Creature — Human Rogue Ally", "Whenever Zulaport Cutthroat or another creature you control dies, each opponent loses 1 life and you gain 1 life.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].event, ['dies','diesOther']); assert.equal(a.triggers[0].filter.ctrl, 'you'); });
card("Tribute to the World Tree", "Enchantment", "Whenever a creature you control enters, draw a card if its power is 3 or greater. Otherwise, put two +1/+1 counters on it.", a => { assert.equal(a.coverage, 'full'); const o = a.triggers[0].effect.ops[0]; assert.equal(o.op, 'if'); assert.deepEqual(o.cond, {evPowMin:3}); assert.deepEqual(o.orElse[0].to, {ev:true}); });
card("Mossborn Hydra", "Creature — Elemental Hydra", "Trample\nThis creature enters with a +1/+1 counter on it.\nLandfall — Whenever a land you control enters, double the number of +1/+1 counters on this creature.", a => { assert.equal(a.coverage, 'full'); assert.ok(a.triggers[0].effect.ops[0].double); });
card("Six", "Legendary Creature — Treefolk", "Reach\nWhenever Six attacks, mill three cards. You may put a land card from among them into your hand.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].effect.ops[1], {op:'fromMilled', filter:'land', dest:'hand', optional:true, og:2}); });
card("Ripples of Undeath", "Enchantment", "At the beginning of your precombat main phase, mill three cards. Then you may pay {1} and 3 life. If you do, put a card from among those cards into your hand.", a => { assert.equal(a.coverage, 'full'); const o = a.triggers[0].effect.ops[1]; assert.equal(o.op, 'ifDo'); assert.equal(o.ops.length, 2); assert.equal(o.then[0].op, 'fromMilled'); });
card("Victimize", "Sorcery", "Choose two target creature cards in your graveyard. Sacrifice a creature. If you do, return the chosen cards to the battlefield tapped.", a => { assert.equal(a.coverage, 'full'); const o = a.spell.ops[0]; assert.ok(o.mandatory); assert.equal(o.ops[0].op, 'sacrifice'); assert.deepEqual(o.then[0], {op:'reanimate', to:{t:0}, tapped:true}); });
card("Unbreakable Formation", "Instant", "Creatures you control gain indestructible until end of turn.\nAddendum — If you cast this spell during your main phase, put a +1/+1 counter on each of those creatures and they gain vigilance until end of turn.", a => { assert.equal(a.coverage, 'full'); const o = a.spell.ops[1]; assert.deepEqual(o.cond, {castMain:true}); assert.equal(o.ops.length, 2); assert.deepEqual(o.ops[1].kws, ['vigilance']); });
card("Loyal Apprentice", "Creature — Human Artificer", "Haste\nLieutenant — At the beginning of combat on your turn, if you control your commander, create a 1/1 colorless Thopter artifact creature token with flying. That token gains haste until end of turn.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].ifCond, {ctrlCommander:true}); });
card("Field of the Dead", "Land", "Field of the Dead enters tapped.\n{T}: Add {C}.\nWhenever Field of the Dead or another land you control enters, if you control seven or more lands with different names, create a 2/2 black Zombie creature token.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].ifCond, {landNamesMin:7}); });
card("Blasphemous Edict", "Sorcery", "You may pay {B} rather than pay this spell's mana cost if there are thirteen or more creatures on the battlefield.\nEach player sacrifices thirteen creatures.", a => { assert.equal(a.coverage, 'full'); assert.equal(a.statics[0].altCost.mana, '{b}'); assert.equal(a.statics[0].altCost.condFx.min, 13); });
card("Champion's Helm", "Artifact — Equipment", "Equipped creature gets +2/+2.\nAs long as equipped creature is legendary, it has hexproof.\nEquip {1}", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[1].buff, {who:'attached', p:0, t:0, kws:['hexproof'], ifLegendary:true}); });
card("Kenrith's Transformation", "Enchantment — Aura", "Enchant creature\nWhen Kenrith's Transformation enters, draw a card.\nEnchanted creature loses all abilities and is a green Elk creature with base power and toughness 3/3. (It loses all other card types and creature types.)", a => { assert.equal(a.coverage, 'full'); const st = a.statics.find(s => s.overlay); assert.deepEqual(st.overlay, { pt: [3, 3], colors: 'G', typeLine: 'Creature — Elk', loseAll: true }); assert.deepEqual(a.enchant.kinds, ['creature']); });
card("Darksteel Mutation", "Enchantment — Aura", "Enchant creature\nEnchanted creature is an Insect artifact creature with base power and toughness 0/1 and has indestructible, and it loses all other abilities, card types, and creature types.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics.find(s => s.overlay).overlay, { pt: [0, 1], typeLine: 'Artifact Creature — Insect', loseAll: true, text: 'indestructible' }); });
card("Imprisoned in the Moon", "Enchantment — Aura", "Enchant creature, land, or planeswalker\nEnchanted permanent is a colorless land with \"{T}: Add {C}\" and loses all other card types and abilities.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics.find(s => s.overlay).overlay, { colors: '', typeLine: 'Land', loseAll: true, text: '{t}: add {c}' }); assert.deepEqual(a.enchant.kinds, ['creature', 'land', 'planeswalker']); });
card("Song of the Dryads", "Enchantment — Aura", "Enchant permanent\nEnchanted permanent is a colorless Forest land.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics.find(s => s.overlay).overlay, { colors: '', typeLine: 'Land — Forest', loseAll: true, text: '{t}: add {g}' }); });
card("Lignify", "Tribal Enchantment — Treefolk Aura", "Enchant creature\nEnchanted creature is a Treefolk with base power and toughness 0/4 and loses all abilities.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics.find(s => s.overlay).overlay, { pt: [0, 4], subtypes: 'Treefolk', loseAll: true }); });
card("Minimus Containment", "Enchantment — Aura", "Enchant nonland permanent\nEnchanted permanent is a Treasure artifact with \"{T}, Sacrifice this artifact: Add one mana of any color,\" and it loses all other abilities. (If it was a creature, it's no longer a creature.)", a => { assert.deepEqual(a.statics.find(s => s.overlay).overlay, { typeLine: 'Artifact — Treasure', loseAll: true, text: '{t}, sacrifice this artifact: add one mana of any color' }); });
card('Sphere of Safety', 'Enchantment', "Creatures can't attack you or planeswalkers you control unless their controller pays {X} for each of those creatures, where X is the number of enchantments you control.", a => { assert.equal(a.coverage, 'full'); assert.equal(a.statics[0].attackTaxPer, 'enchantment'); });
card('Chimil, the Inner Sun', 'Legendary Artifact', "Spells you control can't be countered.\nAt the beginning of your end step, discover 5.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].uncounter, { only: null }); });
card('Allosaurus Shepherd', 'Creature — Elf Shaman', "This spell can't be countered.\nGreen spells you control can't be countered.\n{4}{G}{G}: Until end of turn, each Elf creature you control has base power and toughness 5/5 and becomes a Dinosaur in addition to its other creature types.", a => { assert.ok(a.statics.some(s => s.selfUncounter)); assert.ok(a.statics.some(s => s.uncounter && s.uncounter.only === 'green')); });
card('Archivist of Oghma', 'Creature — Halfling Cleric', 'Flash\nWhenever an opponent searches their library, you gain 1 life and draw a card.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].event, ['oppSearch']); });
card('Champion of Lambholt', 'Creature — Human Warrior', "Creatures with power less than Champion of Lambholt's power can't block creatures you control.\nWhenever another creature you control enters, put a +1/+1 counter on Champion of Lambholt.", a => { assert.equal(a.coverage, 'full'); assert.ok(a.statics[0].blockPowLock); });
card("Trailblazer's Boots", 'Artifact — Equipment', 'Equipped creature has nonbasic landwalk.\nEquip {2}', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].buff.kws, ['nonbasic landwalk']); });
card('Brotherhood Regalia', 'Artifact — Equipment', "Equipped creature has ward {2} and can't be blocked.\nEquip legendary creature {1}\nEquip {3}", a => { assert.deepEqual(a.statics[0].buff.kws, ['ward {2}']); assert.ok(a.statics[0].restrict.unblockable); });
card("Bender's Waterskin", 'Artifact', "Untap Bender's Waterskin during each other player's untap step.\n{T}: Add one mana of any color.", a => { assert.equal(a.coverage, 'full'); assert.equal(a.statics[0].untapOthers, 'self'); });
card('Faeburrow Elder', 'Creature — Treefolk Druid', 'Vigilance\nFaeburrow Elder gets +1/+1 for each color among permanents you control.\n{T}: For each color among permanents you control, add one mana of that color.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.statics[0].self.perColors, 1); });
card('Fanatic of Rhonas', 'Creature — Snake Druid', '{T}: Add {G}.\n{T}: Add {G}{G}{G}{G}. Activate only if you control a creature with power 4 or greater.\nEternalize {2}{G}{G}', a => { assert.equal(a.keywords.find(k => k.name === 'eternalize').status, 'auto'); });
card('Angel of Sanctions', 'Creature — Angel', 'Flying\nWhen Angel of Sanctions enters, you may exile target nonland permanent an opponent controls until Angel of Sanctions leaves the battlefield.\nEmbalm {5}{W}', a => { assert.equal(a.keywords.find(k => k.name === 'embalm').status, 'auto'); });
card('Muddle the Mixture', 'Instant', 'Counter target instant or sorcery spell.\nTransmute {1}{U}{U}', a => { assert.equal(a.coverage, 'full'); assert.equal(a.keywords.find(k => k.name === 'transmute').status, 'auto'); });
card('Maze of Ith', 'Land', '{T}: Untap target attacking creature. Prevent all combat damage that would be dealt to and dealt by that creature this turn.', a => { assert.equal(a.coverage, 'full'); const e = a.activated[0].effect; assert.deepEqual(e.ops[1], { op: 'flagEOT', to: { t: 0 }, flag: 'noCombatDmg' }); assert.deepEqual(e.targets[0].adj, ['attacking']); });
card('Plaza of Heroes', 'Land', '{T}: Add {C}.\n{T}: Add one mana of any color. Spend this mana only to cast a legendary spell.\n{3}, {T}, Exile Plaza of Heroes: Target legendary creature gains hexproof and indestructible until end of turn.', a => { assert.equal(a.coverage, 'full'); const ab = a.activated.find(x => x.kind === 'activated'); assert.ok(ab.cost.exileSelf && ab.cost.exileSelfBf); });
card('Mondrak, Glory Dominus', 'Legendary Artifact Creature — Phyrexian Horror', 'Flying\nIf one or more tokens would be created under your control, twice that many of those tokens are created instead.\n{1}{W/P}{W/P}, Sacrifice two other artifacts and/or creatures: Put an indestructible counter on Mondrak, Glory Dominus.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.activated[0].cost.sac, { kind: 'artifact or creature', other: true, n: 2 }); });
card('Idol of Oblivion', 'Artifact', '{T}: Draw a card. Activate only if you created a token this turn.\n{8}, {T}, Sacrifice Idol of Oblivion: Create a 10/10 colorless Eldrazi creature token.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.activated[0].limitCond, { tokenTurn: true }); });
card('Mindbreak Trap', 'Instant — Trap', "If an opponent cast three or more spells this turn, you may pay {0} rather than pay this spell's mana cost.\nExile any number of target spells.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].altCost, { mana: '{0}', condFx: { oppSpellsMin: 3 } }); });
card('Malakir Rebirth', 'Sorcery', 'Choose target creature card in your graveyard. You lose 3 life. Return that card to your hand.', a => { assert.equal(a.coverage, 'full'); assert.ok(a.spell.ops.some(o => o.op === 'toHand')); });
card('Bridgeworks Battle', 'Sorcery', "Target creature you control gets +2/+2 until end of turn. It fights up to one target creature you don't control.", a => { assert.equal(a.coverage, 'full'); assert.equal(a.spell.ops[1].op, 'fight'); });
card('Borne Upon a Wind', 'Instant', 'You may cast spells this turn as though they had flash.\nDraw a card.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.spell.ops[0].op, 'flashTurn'); assert.ok(!a.spell.ops[0].optional); });
card('Sundering Eruption', 'Sorcery', "Destroy target land. Its controller may search their library for a basic land card, put it onto the battlefield tapped, then shuffle. Creatures without flying can't block this turn.", a => { assert.equal(a.coverage, 'full'); assert.ok(a.spell.ops.some(o => o.op === 'groundNoBlock')); });
card('Starting Town', 'Land — Town', "This land enters tapped unless it's your first, second, or third turn of the game.\n{T}: Add {C}.\n{T}, Pay 1 life: Add one mana of any color.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].entersTapped, { firstTurns: 3 }); });
card("Commander's Plate", 'Artifact — Equipment', "Equipped creature gets +3/+3 and has protection from each color that's not in your commander's color identity.\nEquip commander {3}\nEquip {5}", a => { assert.equal(a.coverage, 'full'); assert.ok(a.statics[0].buff.protOutsideCmd); });
card('Disciple of Freyalise', 'Creature — Elf Druid', "When Disciple of Freyalise enters, you may sacrifice another creature. If you do, you gain X life and draw X cards, where X is that creature's power.", a => { assert.equal(a.coverage, 'full'); const o = a.triggers[0].effect.ops[0]; assert.equal(o.op, 'ifDo'); assert.deepEqual(o.then[1].amt, { sacrificedPower: true }); });
card('Veil of Summer', 'Instant', 'Draw a card if an opponent has cast a blue or black spell this turn. Spells you control can\'t be countered this turn. You and permanents you control gain hexproof from blue and from black until end of turn.', a => { assert.equal(a.coverage, 'full'); const o = a.spell.ops; assert.deepEqual(o[0].cond, { oppCastCol: 'UB' }); assert.equal(o[0].ops[0].op, 'draw'); assert.equal(o[1].op, 'uncounterTurn'); assert.deepEqual(o[2], { op: 'hexFromTurn', colors: 'UB' }); });
card('Mistrise Village', 'Land', 'Mistrise Village enters tapped unless you control a Mountain or a Forest.\n{T}: Add {U}.\n{U}, {T}: The next spell you cast this turn can\'t be countered.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.activated[1].effect.ops[0].op, 'uncounterNext'); });
card('Eldritch Evolution', 'Sorcery', "As an additional cost to cast this spell, sacrifice a creature.\nSearch your library for a creature card with mana value X or less, where X is 2 plus the sacrificed creature's mana value. Put that card onto the battlefield, then shuffle. Exile Eldritch Evolution.", a => { assert.equal(a.coverage, 'full'); const o = a.spell.ops[0]; assert.equal(o.op, 'search'); assert.equal(o.dest, 'battlefield'); assert.deepEqual(o.mvMaxAmt, { sacrificedMv: true, plus: 2 }); });
card('Birthing Pod', 'Artifact', "({G/P} can be paid with either {G} or 2 life.)\n{1}{G/P}, {T}, Sacrifice a creature: Search your library for a creature card with mana value equal to 1 plus the sacrificed creature's mana value, put that card onto the battlefield, then shuffle. Activate only as a sorcery.", a => { assert.equal(a.coverage, 'full'); const o = a.activated[0].effect.ops[0]; assert.deepEqual(o.mvMinAmt, { sacrificedMv: true, plus: 1 }); assert.deepEqual(o.mvMaxAmt, { sacrificedMv: true, plus: 1 }); });
card('Torbran, Thane of Red Fell', 'Legendary Creature — Dwarf Noble', 'If a red source you control would deal damage to an opponent or a permanent an opponent controls, it deals that much damage plus 2 instead.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].dmgRepl, { mine: true, color: 'R', oppOnly: true, add: 2 }); });
card('Fiery Emancipation', 'Enchantment', 'If a source you control would deal damage to a permanent or player, it deals triple that damage to that permanent or player instead.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].dmgRepl, { mine: true, mul: 3 }); });
card('Solphim, Mayhem Dominus', 'Legendary Creature — Phyrexian Horror', 'If a source you control would deal noncombat damage to an opponent or a permanent an opponent controls, it deals double that damage instead.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].dmgRepl, { mine: true, noncombat: true, oppOnly: true, mul: 2 }); });
card('Furnace of Rath', 'Enchantment', 'If a source would deal damage to a permanent or player, it deals double that damage to that permanent or player instead.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].dmgRepl, { mine: false, mul: 2 }); });
card('Haywire Mite', 'Artifact Creature — Insect', 'When Haywire Mite dies, you gain 2 life.\n{G}, Sacrifice Haywire Mite: Exile target noncreature artifact or noncreature enchantment.', a => { assert.equal(a.coverage, 'full'); const t = a.activated[0].effect.targets[0]; assert.deepEqual(t.kinds, ['artifact', 'enchantment']); assert.deepEqual(t.adj, ['noncreature']); });
card('Fumigate', 'Sorcery', 'Destroy all creatures. You gain 1 life for each creature destroyed this way.', a => { assert.equal(a.coverage, 'full'); const ops = a.spell.ops; assert.equal(ops[0].op, 'destroy'); assert.equal(ops[1].op, 'gainLife'); assert.ok(ops[1].amt.destroyedN); });
card('Tragic Slip', 'Instant', 'Target creature gets -1/-1 until end of turn.\nMorbid — That creature gets -13/-13 until end of turn instead if a creature died this turn.', a => { assert.equal(a.coverage, 'full'); const o = a.spell.ops[0]; assert.equal(o.op, 'if'); assert.ok(o.cond.diedTurn); assert.equal(o.ops[0].p, -13); assert.equal(o.orElse[0].p, -1); });
card('Noxious Gearhulk', 'Artifact Creature — Construct', 'Menace\nWhen Noxious Gearhulk enters, you may destroy another target creature. If a creature is destroyed this way, you gain life equal to its toughness.', a => { assert.equal(a.coverage, 'full'); const ops = a.triggers[0].effect.ops; assert.equal(ops[1].op, 'if'); assert.equal(ops[1].cond.destroyedMin, 1); assert.ok(ops[1].ops[0].amt.destroyedTough); });
card('Riveteers Overlook', 'Land', 'When Riveteers Overlook enters, sacrifice it. When you do, search your library for a basic Swamp, Mountain, or Forest card, put it onto the battlefield tapped, then shuffle and you gain 1 life.', a => { assert.equal(a.coverage, 'full'); const o = a.triggers[0].effect.ops[0]; assert.equal(o.op, 'ifDo'); assert.ok(o.mandatory); assert.equal(o.ops[0].op, 'sacSelf'); assert.equal(o.reflex.ops[0].op, 'search'); });
card('Elspeth, Sun\'s Champion', 'Legendary Planeswalker — Elspeth', '+1: Create three 1/1 white Soldier creature tokens.\n−3: Destroy all creatures with power 4 or greater.\n−7: You get an emblem with "Creatures you control get +2/+2 and have flying."', a => { assert.equal(a.coverage, 'full'); });
card('Avacyn, Angel of Hope', 'Legendary Creature — Angel', 'Flying, vigilance, indestructible\nOther permanents you control have indestructible.', a => { assert.equal(a.coverage, 'full'); const b = a.statics[0].buff; assert.ok(b.perms && b.other); assert.deepEqual(b.kws, ['indestructible']); });
card('Entish Restoration', 'Instant', 'Sacrifice a land. Search your library for up to two basic land cards, put them onto the battlefield tapped, then shuffle. If you control a creature with power 4 or greater, instead search your library for up to three basic land cards, put them onto the battlefield tapped, then shuffle.', a => { assert.equal(a.coverage, 'full'); const o = a.spell.ops[1]; assert.equal(o.op, 'if'); assert.equal(o.ops[0].amt.n, 3); assert.equal(o.orElse[0].amt.n, 2); });
card('Oran-Rief, the Vastwood', 'Land', 'Oran-Rief, the Vastwood enters tapped.\n{T}: Add {G}.\n{T}: Put a +1/+1 counter on each green creature that entered this turn.', a => { assert.equal(a.coverage, 'full'); });
card('Castle Garenbrig', 'Land', 'If you control a Forest, Castle Garenbrig enters untapped. Otherwise, it enters tapped.\n{T}: Add {G}.\n{2}{G}{G}, {T}: Add six {G}. Spend this mana only to cast creature spells or activate abilities of creatures.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].entersTapped, { unless: ['forest'] }); });
card('Aggravated Assault', 'Enchantment', '{3}{R}{R}: Untap all creatures you control. After this main phase, there is an additional combat phase followed by an additional main phase. Activate only as a sorcery.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.activated[0].effect.ops[1].op, 'extraCombat'); });
card('Elesh Norn, Grand Cenobite', 'Legendary Creature — Phyrexian Praetor', 'Vigilance\nOther creatures you control get +2/+2.\nCreatures your opponents control get -2/-2.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[1].buff, { who: 'theirs', p: -2, t: -2, kws: [] }); });
card('Wurmcoil Engine', 'Artifact Creature — Phyrexian Wurm', 'Deathtouch, lifelink\nWhen Wurmcoil Engine dies, create a 3/3 colorless Phyrexian Wurm artifact creature token with deathtouch and a 3/3 colorless Phyrexian Wurm artifact creature token with lifelink.', a => { assert.equal(a.coverage, 'full'); const ops = a.triggers[0].effect.ops; assert.equal(ops.length, 2); assert.equal(ops[0].def.oracle, 'Deathtouch'); assert.equal(ops[1].def.oracle, 'Lifelink'); });
card('Herald of Secret Streams', 'Creature — Merfolk Warrior', "Creatures you control with +1/+1 counters on them can't be blocked.", a => { assert.equal(a.coverage, 'full'); const b = a.statics[0].buff; assert.equal(b.withCounter, '+1/+1'); assert.ok(b.unblockable); });
card('Heraldic Banner', 'Artifact', 'As Heraldic Banner enters, choose a color.\nCreatures you control of the chosen color get +1/+0.\n{T}: Add one mana of the chosen color.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.statics[1].buff.color, '@chosen'); assert.equal(a.statics[1].buff.p, 1); });
card('Thriving Isle', 'Land', 'Thriving Isle enters tapped. As it enters, choose a color other than blue.\n{T}: Add {U} or one mana of the chosen color.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.statics[0].chooseNot, 'blue'); assert.ok(a.statics[0].entersTapped); });
card('Field of Ruin', 'Land', '{T}: Add {C}.\n{2}, {T}, Sacrifice Field of Ruin: Destroy target nonbasic land an opponent controls. Each player searches their library for a basic land card, puts it onto the battlefield, then shuffles.', a => { assert.equal(a.coverage, 'full'); const o = a.activated[1].effect.ops[1]; assert.equal(o.op, 'search'); assert.deepEqual(o.who, { group: { each: 'player' } }); });
card('Ghalta, Stampede Tyrant', 'Legendary Creature — Dinosaur', 'Trample\nWhen Ghalta enters, put any number of creature cards from your hand onto the battlefield.', a => { assert.equal(a.coverage, 'full'); const o = a.triggers[0].effect.ops[0]; assert.equal(o.op, 'putFromHand'); assert.ok(o.any); });
card('Decimate', 'Sorcery', 'Choose target artifact, target creature, target enchantment, and target land. Destroy the chosen permanents.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.spell.targets.length, 4); assert.deepEqual(a.spell.ops.map(o => o.to.t), [0, 1, 2, 3]); });
card('All Is Dust', 'Kindred Sorcery — Eldrazi', 'Each player sacrifices all permanents they control that are one or more colors.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops[0], { op: 'sacAll', who: { group: { each: 'player' } }, kind: 'permanent', colored: true }); });
card('Kozilek, Butcher of Truth', 'Legendary Creature — Eldrazi', "When you cast this spell, draw four cards.\nAnnihilator 4 (Whenever this creature attacks, defending player sacrifices four permanents.)\nWhen Kozilek, Butcher of Truth is put into a graveyard from anywhere, its owner shuffles their graveyard into their library.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].event, ['castSelf']); const an = a.triggers.find(t => t.text === 'annihilator 4'); assert.deepEqual(an.effect.ops[0], { op: 'sacrifice', who: { defending: true }, amt: { n: 4 }, kind: 'permanent' }); assert.ok(a.triggers.some(t => t.event.includes('toGraveSelf') && t.effect.ops[0].op === 'shuffleGraveIn')); });
card('Ram Through', 'Sorcery', "Target creature you control deals damage equal to its power to target creature you don't control. If the creature you control has trample, excess damage is dealt to that creature's controller instead.", a => { assert.equal(a.coverage, 'full'); assert.ok(a.spell.ops[0].trampleExcess); });
card("Tocasia's Welcome", 'Enchantment', 'Whenever one or more creatures with mana value 3 or less enter the battlefield under your control, draw a card. This ability triggers only once each turn.', a => { assert.equal(a.coverage, 'full'); const t = a.triggers[0]; assert.ok(t.once && t.batch); assert.equal(t.filter.mvMax, 3); });
card('Valley Floodcaller', 'Creature — Otter Wizard', 'Flash\nYou may cast noncreature spells as though they had flash.\nWhenever you cast a noncreature spell, Birds, Frogs, Otters, and Rats you control get +1/+1 until end of turn. Untap them.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].flashAll, { kinds: null, not: 'creature' }); const ops = a.triggers[0].effect.ops; assert.equal(ops[0].to.group.subtype, 'bird|frog|otter|rat'); assert.equal(ops[1].op, 'untap'); });
card("Kaya's Ghostform", 'Enchantment — Aura', 'Enchant creature or planeswalker you control\nWhen enchanted creature dies or is put into exile, return that card to the battlefield under your control.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].event, ['attachedDies', 'attachedExiled']); assert.deepEqual(a.triggers[0].effect.ops[0], { op: 'reanimate', to: { ev: true }, tapped: false }); });
card('Drannith Magistrate', 'Creature — Human Wizard', "Your opponents can't cast spells from anywhere other than their hands.", a => { assert.equal(a.coverage, 'full'); assert.ok(a.statics[0].oppCastHandOnly); });
card('Mangara, the Diplomat', 'Legendary Creature — Human Cleric', 'Lifelink\nWhenever an opponent attacks with creatures, if two or more of those creatures are attacking you and/or planeswalkers you control, draw a card.\nWhenever an opponent casts their second spell each turn, draw a card.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].filter, { opp: true, atMin: 2 }); });
card('Forbidden Orchard', 'Land', '{T}: Add one mana of any color.\nWhenever you tap Forbidden Orchard for mana, target opponent creates a 1/1 colorless Spirit creature token.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].event, ['tappedMana']); });
card('Ragavan, Nimble Pilferer', 'Legendary Creature — Monkey Pirate', "Whenever Ragavan, Nimble Pilferer deals combat damage to a player, create a Treasure token and exile the top card of that player's library. Until end of turn, you may cast that card.\nDash {1}{R}", a => { assert.equal(a.coverage, 'full'); assert.equal(a.dash, '{1}{r}'); const d = a.triggers.find(t => t.text === 'dash'); assert.deepEqual(d.event, ['etb']); assert.deepEqual(d.effect.ops.map(o => o.op), ['pump', 'delayed']); });
card('Bitter Triumph', 'Instant', 'As an additional cost to cast this spell, discard a card or pay 3 life.\nDestroy target creature or planeswalker.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].cost.or, [{ discard: 1 }, { life: 3 }]); });
card("Kolaghan, the Storm's Fury", 'Legendary Creature — Dragon', 'Flying\nWhenever a Dragon you control attacks, creatures you control get +1/+0 until end of turn.\nDash {3}{R}{R}', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].event, ['attackOther']); assert.deepEqual(a.triggers[0].filter, { other: false, kind: 'dragon' }); });
card('Voice of Victory', 'Creature — Human Bard', "Mobilize 2\nYour opponents can't cast spells during your turn.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].effect.ops.map(o => o.op), ['tokens', 'delayed']); assert.equal(a.statics[0].oppCastLock, 'yourTurn'); });
card('Ammit Eternal', 'Creature — Zombie Crocodile Demon', 'Afflict 3\nWhenever an opponent casts a spell, put a -1/-1 counter on Ammit Eternal.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].event, ['blocked']); assert.deepEqual(a.triggers[0].effect.ops[0].who, { defending: true }); });
card('All That Glitters', 'Enchantment — Aura', 'Enchant creature\nEnchanted creature gets +1/+1 for each artifact and/or enchantment you control.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.statics[0].buff.per.kind, 'artifact|enchantment'); });
card('History of Benalia', 'Enchantment — Saga', '(As this Saga enters and after your draw step, add a lore counter. Sacrifice after III.)\nI, II — Create a 2/2 white Knight creature token with vigilance.\nIII — Knights you control get +2/+1 until end of turn.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.sagaMax, 3); assert.deepEqual(a.triggers[0].event, ['chapter']); assert.deepEqual(a.triggers[0].filter.ch, [1, 2]); assert.deepEqual(a.triggers[1].filter.ch, [3]); });
card("Urza's Saga", "Enchantment Land — Urza's Saga", "(As this Saga enters and after your draw step, add a lore counter. Sacrifice after III.)\nI — Urza's Saga gains \"{T}: Add {C}.\"\nII — Urza's Saga gains \"{2}, {T}: Create a 0/0 colorless Construct artifact creature token with 'This token gets +1/+1 for each artifact you control.'\"\nIII — Search your library for an artifact card with mana cost {0} or {1}, put it onto the battlefield, then shuffle.", a => { assert.equal(a.coverage, 'full'); const ab = a.activated.find(x => x.kind === 'activated'); assert.equal(ab.minLore, 2); assert.equal(ab.effect.ops[0].def.oracle, 'This creature gets +1/+1 for each artifact you control.'); const s3 = a.triggers[0].effect.ops[0]; assert.equal(s3.op, 'search'); assert.ok(s3.costZeroOne); assert.equal(s3.mvMax, 1); });
card('Fable of the Mirror-Breaker // Reflection of Kiki-Jiki', 'Enchantment — Saga // Enchantment Creature — Goblin Shaman', '(As this Saga enters and after your draw step, add a lore counter.)\nI — Create a 2/2 red Goblin Shaman creature token with "Whenever this creature attacks, create a Treasure token."\nII — You may discard up to two cards. If you do, draw that many cards.\nIII — Exile this Saga, then return it to the battlefield transformed under your control.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.triggers[0].effect.ops[0].def.oracle, 'Whenever this creature attacks, create a treasure token.'); assert.deepEqual(a.triggers[1].effect.ops[0], { op: 'rummage', max: 2 }); assert.equal(a.triggers[2].effect.ops[0].op, 'flickerTransform'); });
card('Splendid Reclamation', 'Sorcery', 'Return all land cards from your graveyard to the battlefield tapped.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops[0], { op: 'gyAllToBf', kind: 'land', tapped: true }); });
card('The Eldest Reborn', 'Enchantment — Saga', '(As this Saga enters and after your draw step, add a lore counter. Sacrifice after III.)\nI — Each opponent sacrifices a creature or planeswalker.\nII — Each opponent discards a card.\nIII — Put target creature or planeswalker card from a graveyard onto the battlefield under your control.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[2].effect.targets[0].cardTypes, ['creature', 'planeswalker']); });
card("Uro, Titan of Nature's Wrath", 'Legendary Creature — Elder Giant', "When Uro enters, sacrifice it unless it escaped.\nWhenever Uro enters or attacks, you gain 3 life and draw a card, then you may put a land card from your hand onto the battlefield.\nEscape—{G}{G}{U}{U}, Exile five other cards from your graveyard. (You may cast this card from your graveyard for its escape cost.)", a => { assert.equal(a.coverage, 'full'); const e = a.keywords.find(k => k.name === 'escape'); assert.equal(e.param, '{g}{g}{u}{u}'); assert.equal(e.exileN, 5); assert.deepEqual(a.triggers[0].effect.ops, [{ op: 'sacSelf', unlessEscaped: true }]); });
card('Woe Strider', 'Creature — Horror', 'When Woe Strider enters, create a 0/1 white Goat creature token.\nSacrifice another creature: Scry 1.\nEscape—{3}{B}{B}, Exile four other cards from your graveyard.\nWoe Strider escapes with two +1/+1 counters on it.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.statics.find(s => s.escapeCounters).escapeCounters, 2); assert.equal(a.keywords.find(k => k.name === 'escape').exileN, 4); });
card('Underworld Breach', 'Enchantment', "Each nonland card in your graveyard has escape. The escape cost is equal to the card's mana cost plus exile three other cards from your graveyard.\nAt the beginning of the end step, sacrifice Underworld Breach.", a => { assert.equal(a.coverage, 'full'); assert.equal(a.statics[0].breachEscape, 3); });
card("Kroxa, Titan of Death's Hunger", 'Legendary Creature — Elder Giant', "When Kroxa enters, sacrifice it unless it escaped.\nWhenever Kroxa enters or attacks, each opponent discards a card, then each opponent who didn't discard a nonland card this way loses 3 life.\nEscape—{B}{B}{R}{R}, Exile five other cards from your graveyard.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[1].effect.ops, [{ op: 'discardOrLose', who: { group: { each: 'opponent' } }, life: 3 }]); });
card('Cling to Dust', 'Instant', 'Target player exiles target card from their graveyard. If a creature card was exiled this way, you gain 3 life. Otherwise, you draw a card.\nEscape—{3}{B}, Exile five other cards from your graveyard.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.spell.ops[1].op, 'ifType'); assert.equal(a.spell.ops[1].type, 'creature'); });
card('Ox of Agonas', 'Creature — Ox', 'When Ox of Agonas enters, discard your hand, then draw three cards.\nEscape—{R}{R}, Exile eight other cards from your graveyard.\nOx of Agonas escapes with a +1/+1 counter on it.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].effect.ops[0], { op: 'discardHand', who: { you: true } }); });
card('Life from the Loam', 'Sorcery', 'Return up to three target land cards from your graveyard to your hand.\nDredge 3', a => { assert.equal(a.coverage, 'full'); assert.equal(a.keywords.find(k => k.name === 'dredge').param, '3'); });
card('Hexing Squelcher', 'Creature — Goblin Sorcerer', 'This spell can\'t be countered.\nWard—Pay 2 life.\nSpells you control can\'t be countered.\nOther creatures you control have "Ward—Pay 2 life."', a => { assert.equal(a.coverage, 'full'); assert.equal(a.keywords.find(k => k.name === 'ward').param, 'pay 2 life'); assert.deepEqual(a.statics.find(s => s.buff).buff.kws, ['ward—pay 2 life']); });
card('Unwinding Clock', 'Artifact', "Untap all artifacts you control during each other player's untap step.", a => { assert.equal(a.coverage, 'full'); assert.equal(a.statics[0].seedborn, 'artifact'); });
card('Batterskull', 'Artifact — Equipment', 'Living weapon (When this Equipment enters, create a 0/0 black Phyrexian Germ creature token, then attach this to it.)\nEquipped creature gets +4/+4 and has vigilance and lifelink.\n{3}: Return Batterskull to its owner\'s hand.\nEquip {5}', a => { assert.equal(a.coverage, 'full'); const t = a.triggers.find(x => x.text === 'living weapon'); assert.deepEqual(t.effect.ops.map(o => o.op), ['tokens', 'attach']); assert.equal(t.effect.ops[0].def.name, 'Phyrexian Germ'); assert.deepEqual(t.effect.ops[1].to, { created: true }); });
card('Bladehold War-Whip', 'Artifact — Equipment', 'For Mirrodin! (When this Equipment enters, create a 2/2 red Rebel creature token, then attach this to it.)\nEquipped creature has double strike.\nEquip {3}', a => { assert.equal(a.coverage, 'full'); const t = a.triggers.find(x => x.text === 'for mirrodin!'); assert.equal(t.effect.ops[0].def.power, 2); });
card('Bilious Skulldweller', 'Creature — Phyrexian Insect', 'Deathtouch\nToxic 1 (Players dealt combat damage by this creature also get a poison counter.)', a => { assert.equal(a.coverage, 'full'); assert.equal(a.keywords.find(k => k.name === 'toxic').param, '1'); });
card('Deadly Dispute', 'Instant', 'As an additional cost to cast this spell, sacrifice an artifact or creature.\nDraw two cards and create a Treasure token.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].cost, { sac: { n: 1, kind: 'artifact or creature' } }); });
card('Malakir Rebirth', 'Instant', 'Choose target creature. You lose 3 life. When that creature dies this turn, return it to the battlefield under your control.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops.map(o => o.op), ['loseLife', 'delayed']); assert.equal(a.spell.ops[1].when, 'dies'); });
card('Bident of Thassa', 'Legendary Enchantment Artifact', 'Whenever a creature you control deals combat damage to a player, you may draw a card.\n{1}{U}, {T}: Creatures your opponents control attack this turn if able.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.activated[0].effect.ops[0].op, 'mustAttackOpps'); });
card('Curiosity', 'Enchantment — Aura', 'Enchant creature\nEnchanted creature has "Whenever this creature deals damage to an opponent, you may draw a card."', a => { assert.equal(a.coverage, 'full'); assert.equal(a.statics.find(s => s.buff).buff.trigs.length, 1); });
card("Sevinne's Reclamation", 'Sorcery', 'Return all permanent cards with mana value 3 or less from your graveyard to the battlefield. If this spell was cast from a graveyard, you may copy this spell and may choose a new target for the copy.\nFlashback {4}{W}', a => { assert.equal(a.coverage, 'full'); });
card('Roaming Throne', 'Artifact Creature — Golem', 'Ward {2}\nAs Roaming Throne enters, choose a creature type.\nRoaming Throne is the chosen type in addition to its other types.\nIf a triggered ability of a creature you control of the chosen type triggers, it triggers an additional time.', a => { assert.equal(a.coverage, 'full'); assert.ok(a.statics.some(s => s.trigDoubleChosen)); assert.ok(a.statics.some(s => s.selfChosenType)); });
card('Gemstone Caverns', 'Legendary Land', "If Gemstone Caverns is in your opening hand and you're not the starting player, you may begin the game with Gemstone Caverns on the battlefield with a luck counter on it. If you do, exile a card from your hand.\n{T}: Add {C}. If Gemstone Caverns has a luck counter on it, instead add one mana of any color.", a => { assert.equal(a.coverage, 'full'); const st = a.statics.find(s => s.leyline); assert.ok(st.notFirst && st.gemExile && st.luck); });
card('Niv-Mizzet, Parun', 'Legendary Creature — Dragon Wizard', "This spell can't be countered.\nFlying\nWhenever you draw a card, Niv-Mizzet, Parun deals 1 damage to any target.\nWhenever a player casts an instant or sorcery spell, you draw a card.", a => { assert.equal(a.coverage, 'full'); const t = a.triggers[1]; assert.deepEqual(t.event, ['cast', 'oppCast']); assert.deepEqual(t.filter.is, ['instant', 'sorcery']); });
card('Ledger Shredder', 'Creature — Bird Advisor', 'Flying\nWhenever a player casts their second spell each turn, Ledger Shredder connives.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.triggers[0].effect.ops[0].op, 'connive'); });
card('Brotherhood Regalia', 'Artifact — Equipment', "Equipped creature has ward {2} and can't be blocked.\nEquip {4}", a => { assert.equal(a.coverage, 'full'); });
card("Kaya's Ghostform (current wording)", 'Enchantment — Aura', 'Enchant creature or planeswalker you control\nWhen enchanted creature or planeswalker dies or is put into exile, return it to the battlefield under your control.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].event, ['attachedDies', 'attachedExiled']); assert.deepEqual(a.triggers[0].effect.ops[0].to, { ev: true }); });
card('Second Harvest', 'Instant', "For each token you control, create a token that's a copy of that permanent.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops[0], { op: 'copyToken', to: { group: { each: 'permanent', adj: ['token'], ctrl: 'you' } }, amt: { n: 1 } }); });
card('Valakut Awakening', 'Instant', 'Put any number of cards from your hand on the bottom of your library, then draw that many cards plus one.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops, [{ op: 'bottomDraw', plus: 1 }]); });
card("Teferi's Ageless Insight", 'Legendary Enchantment', 'If you would draw a card except the first one you draw in each of your draw steps, draw two cards instead.', a => { assert.equal(a.coverage, 'full'); assert.ok(a.statics[0].drawTwoNotFirst); });
card('Clever Concealment', 'Instant', 'Convoke\nAny number of target nonland permanents you control phase out.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops, [{ op: 'phaseOut', to: { t: 0 } }]); });
card('Aurelia, the Warleader', 'Legendary Creature — Angel', 'Flying, vigilance, haste\nWhenever Aurelia attacks for the first time each turn, untap all creatures you control. After this phase, there is an additional combat phase.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.triggers[0].once, true); assert.deepEqual(a.triggers[0].effect.ops.map(o => o.op), ['untap', 'extraCombat']); });
card('Bloodchief Ascension', 'Enchantment', "At the beginning of each end step, if an opponent lost 2 or more life this turn, you may put a quest counter on Bloodchief Ascension. (Damage causes loss of life.)\nWhenever a card is put into an opponent's graveyard from anywhere, if Bloodchief Ascension has three or more quest counters on it, you may have that player lose 2 life. If you do, you gain 2 life.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[1].event, ['cardToGy']); assert.deepEqual(a.triggers[1].ifCond, { selfCounterMin: { kind: 'quest', n: 3 } }); });
card('Midnight Clock', 'Artifact', '{T}: Add {U}.\n{2}{U}: Put a glimmer counter on Midnight Clock.\nAt the beginning of each upkeep, put a glimmer counter on Midnight Clock.\nWhen the twelfth glimmer counter is put on Midnight Clock, shuffle your hand and graveyard into your library, then draw seven cards. Exile Midnight Clock.', a => { assert.equal(a.coverage, 'full'); const t = a.triggers.find(x => x.event.includes('counterAdded')); assert.deepEqual(t.filter, { kind: 'glimmer', nth: 12 }); assert.deepEqual(t.effect.ops[0], { op: 'twister', who: { you: true }, n: 7 }); });
card('Timetwister', 'Sorcery', 'Each player shuffles their hand and graveyard into their library, then draws seven cards.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.spell.ops[0].op, 'twister'); });
card("Dawn's Truce", 'Instant', 'Gift a card (You may promise an opponent a gift as you cast this spell. If you do, they draw a card before its other effects.)\nPermanents you control gain hexproof until end of turn. If the gift was promised, permanents you control also gain indestructible until end of turn.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops[0], { op: 'if', cond: { kicked: true }, ops: [{ op: 'draw', who: { giftee: true }, amt: { n: 1 } }] }); assert.deepEqual(a.spell.ops[2].cond, { kicked: true }); assert.deepEqual(a.spell.ops[2].ops[0].kws, ['indestructible']); });
card('Marionette Apprentice', 'Creature — Human Artificer', 'Fabricate 1 (When this creature enters, put a +1/+1 counter on it or create a 1/1 colorless Servo artifact creature token.)\nWhenever another creature or artifact you control is put into a graveyard from the battlefield, each opponent loses 1 life.', a => { assert.equal(a.coverage, 'full'); assert.ok(a.triggers.some(t => t.effect.ops[0].op === 'fabricate' && t.effect.ops[0].n === 1)); const t = a.triggers.find(t => t.event[0] === 'permToGy'); assert.ok(t); assert.equal(t.filter.other, true); assert.equal(t.filter.ctrl, 'you'); });
card('Rise of the Dark Realms', 'Sorcery', 'Put all creature cards from all graveyards onto the battlefield under your control.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops, [{ op: 'massReanimate', kind: 'creature' }]); });
card('Terrasymbiosis', 'Enchantment', 'Whenever you put one or more +1/+1 counters on a creature you control, you may draw that many cards. Do this only once each turn.', a => { assert.equal(a.coverage, 'full'); const t = a.triggers[0]; assert.equal(t.effect.doOnce, true); assert.equal(t.effect.optional, true); assert.deepEqual(t.effect.ops, [{ op: 'draw', who: { you: true }, amt: { evAmt: true } }]); });
card('Torment of Hailfire', 'Sorcery', 'Repeat the following process X times. Each opponent loses 3 life unless that player sacrifices a nonland permanent of their choice or discards a card.', a => { assert.equal(a.coverage, 'full'); const o = a.spell.ops[0]; assert.equal(o.op, 'punish'); assert.equal(o.life, 3); assert.ok(o.times.x); });
card("Imp's Mischief", 'Instant', 'Change the target of target spell with a single target. You lose life equal to that spell\'s mana value.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.spell.ops[0].op, 'retarget'); });
card('Braids, Arisen Nightmare', 'Legendary Creature — Nightmare', "At the beginning of your end step, you may sacrifice an artifact, creature, enchantment, land, or planeswalker. If you do, each opponent may sacrifice a permanent that shares a card type with it. For each opponent who doesn't, that player loses 2 life and you draw a card.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].effect.ops, [{ op: 'braids', life: 2 }]); });
card('Etali, Primal Storm', 'Legendary Creature — Elder Dinosaur', "Whenever Etali, Primal Storm attacks, exile the top card of each player's library, then you may cast any number of spells from among the cards exiled this way without paying their mana costs.", a => { assert.equal(a.coverage, 'full'); const ops = a.triggers[0].effect.ops; assert.equal(ops[0].op, 'exileTop'); assert.deepEqual(ops[0].who, { group: { each: 'player' } }); assert.equal(ops[1].op, 'castExiledFree'); assert.equal(ops[1].optional, true); });
card('Cankerbloom', 'Creature — Phyrexian Fungus', '{1}, Sacrifice Cankerbloom: Choose one —\n• Destroy target artifact.\n• Destroy target enchantment.\n• Proliferate.', a => { assert.equal(a.coverage, 'full'); const ab = a.activated[0]; assert.equal(ab.cost.sacSelf, true); assert.equal(ab.cost.mana, '{1}'); assert.equal(ab.effect.modal.choose, 1); assert.equal(ab.effect.modal.effects.length, 3); assert.deepEqual(ab.effect.modal.effects[0].targets[0].kinds, ['artifact']); });
card('Monument to Endurance', 'Artifact', "Whenever you discard a card, choose one that hasn't been chosen this turn —\n• Draw a card.\n• Create a Treasure token.\n• Each opponent loses 3 life.", a => { assert.equal(a.coverage, 'full'); const m = a.triggers[0].effect.modal; assert.equal(m.notChosen, 'turn'); assert.equal(m.effects.length, 3); assert.equal(m.effects[1].ops[0].named, 'Treasure'); });
card('Sea Gate Restoration', 'Sorcery', 'Draw cards equal to the number of cards in your hand plus one. You have no maximum hand size for the rest of the game.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops, [{ op: 'drawHandPlus', plus: 1 }, { op: 'noMaxHandGame' }]); });
card('Ayara, First of Locthwain', 'Legendary Creature — Elf Noble', 'Whenever Ayara, First of Locthwain or another black creature you control enters, each opponent loses 1 life and you gain 1 life.\n{T}, Sacrifice another black creature: Draw a card.', a => { assert.equal(a.coverage, 'full'); const t = a.triggers[0]; assert.deepEqual(t.event, ['etb', 'etbOther']); assert.equal(t.filter.color, 'black'); assert.equal(t.filter.kind, 'creature'); assert.deepEqual(a.activated[0].cost.sac, { kind: 'black creature', other: true }); });
card('Ranger-Captain of Eos', 'Creature — Human Soldier', "When Ranger-Captain of Eos enters, you may search your library for a creature card with mana value 1 or less, reveal it, put it into your hand, then shuffle.\nSacrifice Ranger-Captain of Eos: Your opponents can't cast noncreature spells this turn.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.activated[0].effect.ops, [{ op: 'silence', nonCreature: true }]); });
card('Malakir Rebirth', 'Instant', 'Choose target creature. You lose 2 life. Until end of turn, that creature gains "When this creature dies, return it to the battlefield tapped under its owner\'s control."', a => { assert.equal(a.coverage, 'full'); const d = a.spell.ops.find(o => o.op === 'delayed'); assert.ok(d); assert.equal(d.when, 'dies'); assert.equal(d.ops[0].tapped, true); assert.equal(d.ops[0].owner, true); });
card('Emry, Lurker of the Loch', 'Legendary Creature — Merfolk Wizard', 'This spell costs {1} less to cast for each artifact you control.\nWhen Emry enters, mill four cards.\n{T}: Choose target artifact card in your graveyard. You may cast that card this turn.', a => { assert.equal(a.coverage, 'full'); const e = a.activated[0].effect; assert.equal(e.targets[0].zone, 'graveyard'); assert.deepEqual(e.ops, [{ op: 'playTarget', to: { t: 0 }, castOnly: true }]); });
card('Loot, Exuberant Explorer', 'Legendary Creature — Beast Noble', 'You may play an additional land on each of your turns.\n{4}{G}{G}, {T}: Look at the top six cards of your library. You may reveal a creature card with mana value less than or equal to the number of lands you control from among them and put it onto the battlefield. Put the rest on the bottom of your library in a random order.', a => { assert.equal(a.coverage, 'full'); const t = a.activated[0].effect.ops[0].take; assert.equal(t.dest, 'battlefield'); assert.equal(t.upTo, true); assert.equal(t.filter, 'creature'); assert.ok(t.mvMaxAmt && t.mvMaxAmt.count); });
card('Wishclaw Talisman', 'Artifact', 'Wishclaw Talisman enters with three wish counters on it.\n{1}, {T}, Remove a wish counter from Wishclaw Talisman: Search your library for a card, put it into your hand, then shuffle. An opponent gains control of Wishclaw Talisman. Activate only during your turn.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.activated[0].effect.ops.slice(-1)[0].op, 'giveControl'); });
card('Etali, Primal Storm', 'Legendary Creature — Elder Dinosaur', "Whenever Etali, Primal Storm attacks, exile the top card of each player's library, then you may cast any number of spells from among those cards without paying their mana costs.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].effect.ops.map(o => o.op), ['exileTop', 'castExiledFree']); });
card('Braids, Arisen Nightmare', 'Legendary Creature — Nightmare', "At the beginning of your end step, you may sacrifice an artifact, creature, enchantment, land, or planeswalker. If you do, each opponent may sacrifice a permanent of their choice that shares a card type with it. For each opponent who doesn't, that player loses 2 life and you draw a card.", a => { assert.equal(a.coverage, 'full'); assert.equal(a.triggers[0].effect.ops[0].op, 'braids'); });
card("Dawn's Truce (you and permanents)", 'Instant', 'Gift a card (You may promise an opponent a gift as you cast this spell. If you do, they draw a card before its other effects.)\nYou and permanents you control gain hexproof until end of turn. If the gift was promised, permanents you control also gain indestructible until end of turn.', a => { assert.equal(a.coverage, 'full'); assert.ok(a.spell.ops.some(o => o.op === 'hexFromTurn' && o.all)); });
card("Sevinne's Reclamation", 'Sorcery', 'Return up to two target permanent cards with mana value 3 or less from your graveyard to the battlefield. If this spell was cast from a graveyard, you may copy this spell and may choose new targets for the copy.\nFlashback {4}{W}', a => { assert.equal(a.coverage, 'full'); const i = a.spell.ops.find(o => o.op === 'if'); assert.deepEqual(i.cond, { castFrom: 'graveyard' }); assert.equal(i.ops[0].op, 'copySpell'); assert.ok(i.ops[0].newTargets && i.ops[0].optional); });
card("Sevinne's Reclamation (printed)", 'Sorcery', "Return target permanent card with mana value 3 or less from your graveyard to the battlefield. If this spell was cast from a graveyard, you may copy this spell and may choose a new target for the copy.\nFlashback {4}{W}", a => { assert.equal(a.coverage, 'full'); const i = a.spell.ops.find(o => o.op === 'if'); assert.equal(i.ops[0].op, 'copySpell'); assert.ok(i.ops[0].newTargets && i.ops[0].optional); });
card('Kami of Whispered Hopes', 'Creature — Spirit', "If one or more +1/+1 counters would be put on a permanent you control, that many plus one +1/+1 counters are put on that permanent instead.\n{T}: Add X mana of any one color, where X is Kami of Whispered Hopes's power.", a => { const st = a.statics.find(s => s.repl); assert.deepEqual(st.repl, { plusOneAdd: 1, perm: true }); });
card('Hardened Scales', 'Enchantment', 'If one or more +1/+1 counters would be put on a creature you control, that many plus one +1/+1 counters are put on it instead.', a => { assert.deepEqual(a.statics[0].repl, { plusOneAdd: 1 }); });
card('Xorn', 'Creature — Elemental', 'If you would create one or more Treasure tokens, instead create those tokens plus an additional Treasure token.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].repl, { treasurePlus: 1 }); });
card('Narset, Parter of Veils', 'Legendary Planeswalker — Narset', "Each opponent can't draw more than one card each turn.\n−2: Look at the top four cards of your library. You may reveal a noncreature, nonland card from among them and put it into your hand. Put the rest on the bottom of your library in a random order.", a => { assert.equal(a.coverage, 'full'); assert.equal(a.statics.find(s => s.drawCapOpp).drawCapOpp, 1); });
card('Mindcrank', 'Artifact', 'Whenever an opponent loses life, that player mills that many cards. (Damage dealt by sources without infect causes loss of life.)', a => { assert.equal(a.coverage, 'full'); const t = a.nodes.find(x => x.kind === 'trigger'); assert.deepEqual(t.effect.ops[0].amt, { evAmt: true }); assert.equal(t.effect.ops[0].op, 'mill'); });
card('Cruel Celebrant', 'Creature — Vampire', 'Whenever Cruel Celebrant or another creature or planeswalker you control dies, each opponent loses 1 life and you gain 1 life.', a => { assert.equal(a.coverage, 'full'); const t = a.nodes.find(x => x.kind === 'trigger'); assert.deepEqual(t.event, ['dies', 'diesOther']); assert.equal(t.filter.kind, '(?:creature|planeswalker)'); assert.equal(t.filter.ctrl, 'you'); });
card('Colossus Hammer', 'Artifact — Equipment', 'Equipped creature gets +10/+10 and loses flying.\nEquip {8}', a => { assert.equal(a.coverage, 'full'); const st = a.statics.find(s => s.buff); assert.deepEqual(st.buff.lose, ['flying']); assert.equal(st.buff.p, 10); });
card('Blightsteel Colossus', 'Artifact Creature — Phyrexian Golem', "Trample, infect, indestructible\nIf Blightsteel Colossus would be put into a graveyard from anywhere, reveal Blightsteel Colossus and shuffle it into its owner's library instead.", a => { assert.ok(a.statics.some(s => s.selfShuffle)); });
card('Devoted Druid', 'Creature — Elf Druid', '{T}: Add {G}.\nPut a -1/-1 counter on Devoted Druid: Untap Devoted Druid.', a => { assert.equal(a.coverage, 'full'); const ab = a.nodes.filter(x => x.kind === 'activated').find(x => x.cost.putCounters); assert.deepEqual(ab.cost.putCounters, { n: 1, kind: '-1/-1' }); });
card('Mirror Entity', 'Creature — Shapeshifter', 'Changeling (This card is every creature type.)\n{X}: Until end of turn, creatures you control have base power and toughness X/X and gain all creature types.', a => { assert.equal(a.coverage, 'full'); const ab = a.nodes.find(x => x.kind === 'activated'); assert.equal(ab.effect.ops[0].op, 'basePTAll'); assert.deepEqual(ab.effect.ops[0].amt, { x: true }); });
card('Aetherflux Reservoir', 'Artifact', "Whenever you cast a spell, you gain 1 life for each spell you've cast before it this turn.\nPay 50 life: Aetherflux Reservoir deals 50 damage to any target.", a => { assert.equal(a.coverage, 'full'); });
card('Roaming Throne', 'Artifact Creature — Golem', 'Ward {2}\nAs Roaming Throne enters, choose a creature type.\nRoaming Throne is the chosen type in addition to its other types.\nIf a triggered ability of another creature you control of the chosen type triggers, it triggers an additional time.', a => { assert.ok(a.statics.some(s => s.trigDoubleChosen && s.status === 'auto')); });
card('Annie Joins Up', 'Legendary Enchantment', 'When Annie Joins Up enters, it deals 5 damage to target creature or planeswalker an opponent controls.\nIf a triggered ability of a legendary creature you control triggers, that ability triggers an additional time.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics.find(s => s.trigDouble).trigDouble, { legendary: true }); });
card('Harmonic Prodigy', 'Creature — Human Shaman Wizard', 'Prowess\nIf an ability of a Shaman or another Wizard you control triggers, that ability triggers an additional time.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics.find(s => s.trigDouble).trigDouble.types, ['shaman', 'wizard']); });
card("Alhammarret's Archive", 'Legendary Artifact', 'If you would gain life, you gain twice that much life instead.\nIf you would draw a card except the first one you draw in each of your draw steps, draw two cards instead.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.statics.find(s => s.lifeGainMult).lifeGainMult, 2); assert.ok(a.statics.some(s => s.drawTwoNotFirst)); });
card('Bloodletter of Aclazotz', 'Creature — Vampire Demon', 'Flying\nIf an opponent would lose life during your turn, they lose twice that much life instead.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.statics.find(s => s.oppLossMultYourTurn).oppLossMultYourTurn, 2); });
card('Peregrin Took', 'Legendary Creature — Halfling Citizen', 'If one or more tokens would be created under your control, those tokens plus an additional Food token are created instead.\nSacrifice three Foods: Draw a card.', a => { assert.deepEqual(a.statics.find(s => s.repl).repl, { foodPlus: 1 }); });
card('Ojer Taq, Deepest Foundation', 'Legendary Creature — God', 'Vigilance\nIf one or more creature tokens would be created under your control, three times that many of those tokens are created instead.', a => { assert.deepEqual(a.statics.find(s => s.repl).repl, { creatureTokenMult: 3 }); });
card('Thousand-Year Elixir', 'Artifact', 'You may activate abilities of creatures you control as though those creatures had haste.\n{1}, {T}: Untap target creature.', a => { assert.equal(a.coverage, 'full'); assert.ok(a.statics.some(s => s.abilityHaste)); });
card('Padeem, Consul of Innovation', 'Legendary Creature — Vedalken Artificer', 'Artifacts you control have hexproof.', a => { assert.equal(a.coverage, 'full'); const b = a.statics[0].buff; assert.equal(b.subtype, 'artifact'); assert.deepEqual(b.kws, ['hexproof']); assert.ok(b.perms); });
card('Metallic Mimic', 'Artifact Creature — Shapeshifter', 'As Metallic Mimic enters, choose a creature type.\nMetallic Mimic is the chosen type in addition to its other types.\nEach other creature you control of the chosen type enters with an additional +1/+1 counter on it.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics.find(s => s.otherEntersPlus).otherEntersPlus, { chosen: true }); });
card('Rishkar, Peema Renegade', 'Legendary Creature — Elf Druid', 'When Rishkar, Peema Renegade enters, put a +1/+1 counter on each of up to two target creatures.\nEach creature you control with a counter on it has "{T}: Add {G}."', a => { assert.equal(a.coverage, 'full'); const t = a.nodes.find(x => x.kind === 'trigger'); assert.equal(t.effect.targets[0].count, 2); assert.equal(t.effect.ops[0].op, 'counters'); });
card('Approach of the Second Sun', 'Sorcery', "If this spell was cast from your hand and you've cast another spell named Approach of the Second Sun this game, you win the game. Otherwise, put Approach of the Second Sun into its owner's library seventh from the top and you gain 7 life.", a => { assert.equal(a.coverage, 'full'); const o = a.spell.ops[0]; assert.equal(o.op, 'if'); assert.deepEqual(o.cond, { castFrom: 'hand', castNamedBefore: true }); assert.equal(o.ops[0].op, 'winGame'); assert.deepEqual(o.orElse.map(x => x.op), ['selfToLibrary', 'gainLife']); assert.equal(o.orElse[0].index, 6); assert.equal(o.orElse[1].amt.n, 7); });
card('Birgi, God of Storytelling', 'Legendary Creature — God', "Whenever you cast a spell, add {R}. Until end of turn, you don't lose this mana as steps and phases end.\nCreatures you control can boast twice.", a => { assert.equal(a.coverage, 'full'); assert.ok(a.statics.some(s => s.boastTwice)); });
card('Dragonkin Berserker', 'Creature — Human Berserker', 'First strike\nBoast — {4}{R}: Create a 5/5 red Dragon creature token with flying. This ability costs {1} less to activate for each Dragon you control. (Activate only if this creature attacked this turn and only once each turn.)', a => { assert.equal(a.coverage, 'full'); const ab = a.activated[0]; assert.equal(ab.boast, true); assert.equal(ab.limitOnce, true); assert.deepEqual(ab.limitCond, { selfAttacked: true }); assert.ok(ab.costLess); });
card("Sigarda's Aid", 'Enchantment', 'Flash\nYou may cast Aura and Equipment spells as though they had flash.\nWhenever an Equipment enters the battlefield under your control, you may attach it to target creature you control.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics.find(s => s.flashAll).flashAll.subs, ['aura', 'equipment']); });
card("Shizo, Death's Storehouse", 'Legendary Land', "Shizo, Death's Storehouse enters tapped unless you control a legendary creature.\n{T}: Add {B}.\n{B}, {T}: Target legendary creature gains fear until end of turn.", a => { assert.equal(a.coverage, 'full'); const ab = a.activated.find(x => /fear/.test(x.text)); assert.deepEqual(ab.effect.ops[0].kws, ['fear']); });
card('Cut a Deal', 'Sorcery', 'Each opponent draws a card, then you draw a card for each opponent who drew a card this way.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops.map(o => o.op), ['draw', 'draw']); assert.deepEqual(a.spell.ops[1].amt, { opponents: true }); });
card('Thopter Spy Network', 'Enchantment', 'At the beginning of your upkeep, if you control an artifact, create a 1/1 colorless Thopter artifact creature token with flying.\nWhenever one or more artifact creatures you control deal combat damage to a player, draw a card.', a => { assert.equal(a.coverage, 'full'); assert.ok(a.triggers.some(t => (t.event || []).includes('youArtCombatDamage'))); });
card('Kodama of the West Tree', 'Legendary Creature — Spirit', 'Reach\nModified creatures you control have trample.\nWhenever a modified creature you control deals combat damage to a player, search your library for a basic land card, put it onto the battlefield tapped, then shuffle.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.statics[0].buff.modified, true); assert.deepEqual(a.triggers[0].filter, { modified: true }); });
card('Cyberdrive Awakener', 'Artifact Creature — Construct', 'Flying\nOther artifact creatures you control have flying.\nWhen Cyberdrive Awakener enters, until end of turn, each noncreature artifact you control becomes an artifact creature with base power and toughness 4/4.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.statics[0].buff.subtype, 'artifact'); const o = a.triggers[0].effect.ops[0]; assert.equal(o.op, 'animate'); assert.equal(o.p, 4); });
card('Delney, Streetwise Lookout', 'Legendary Creature — Human Scout', "Creatures you control with power 2 or less can't be blocked by creatures with power 3 or greater.\nIf an ability of a creature you control with power 2 or less triggers, that ability triggers an additional time.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].evadeBigBlockers, { max: 2, min: 3 }); assert.deepEqual(a.statics[1].trigDouble, { powMax: 2 }); });
card('Banner of Kinship', 'Artifact', 'As Banner of Kinship enters, choose a creature type. Banner of Kinship enters with a fellowship counter on it for each creature you control of the chosen type.\nCreatures you control of the chosen type get +1/+1 for each fellowship counter on Banner of Kinship.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.statics[0].countersChosen, 'fellowship'); assert.equal(a.statics[1].buff.perSrcCounter, 'fellowship'); });
card('Scrap Trawler', 'Artifact Creature — Construct', 'Whenever Scrap Trawler or another artifact you control is put into a graveyard from the battlefield, return to your hand target artifact card in your graveyard with lesser mana value.', a => { assert.equal(a.coverage, 'full'); const t = a.triggers[0]; assert.deepEqual(t.event, ['permToGy']); assert.equal(t.filter.other, false); assert.equal(t.filter.kind, 'artifact'); assert.equal(t.effect.targets[0].mvLessEv, true); assert.equal(t.effect.ops[0].op, 'toHand'); });
card('The Gitrog Monster', 'Legendary Creature — Frog Horror', 'Deathtouch\nWhen The Gitrog Monster enters, sacrifice it unless you sacrifice a land.\nAt the beginning of your upkeep, sacrifice The Gitrog Monster unless you sacrifice a land.\nYou may play an additional land on each of your turns.\nWhenever one or more land cards are put into your graveyard from anywhere, draw a card.', a => { assert.equal(a.coverage, 'full'); const [e, u, d] = a.triggers; assert.equal(e.effect.ops[0].op, 'ifDo'); assert.equal(e.effect.ops[0].ops[0].kind, 'land'); assert.equal(e.effect.ops[0].orElse[0].op, 'sacSelf'); assert.equal(u.effect.ops[0].op, 'ifDo'); assert.deepEqual(d.event, ['cardToGy']); assert.equal(d.filter.kind, 'land'); assert.equal(d.batch, true); });
card('Evolution Witness', 'Creature — Elf Druid', 'Whenever one or more +1/+1 counters are put on Evolution Witness, return target permanent card from your graveyard to your hand. This ability triggers only once each turn.', a => { assert.equal(a.coverage, 'full'); const t = a.triggers[0]; assert.deepEqual(t.event, ['counterAdded']); assert.equal(t.filter.any, true); assert.equal(t.once, true); });
card('Coat of Arms', 'Artifact', 'Each creature gets +1/+1 for each other creature on the battlefield that shares at least one creature type with it.', a => { assert.equal(a.coverage, 'full'); const b = a.statics[0].buff; assert.equal(b.sharedTypes, true); assert.equal(b.who, 'all'); assert.equal(b.p, 1); });
card('Demonic Consultation', 'Instant', 'Choose a card name. Exile the top six cards of your library, then reveal cards from the top of your library until you reveal a card with the chosen name. Put that card into your hand and exile all other cards revealed this way.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops, [{ op: 'nameDig', skip: 6 }]); });
card('Tainted Pact', 'Instant', 'Exile the top card of your library. You may put that card into your hand unless it has the same name as another card exiled this way. Repeat this process until you put a card into your hand or you exile two cards with the same name, whichever comes first.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops, [{ op: 'pactDig' }]); });
card('Vesuva', 'Land', 'You may have Vesuva enter tapped as a copy of any land on the battlefield.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].clone, { kind: 'land', mine: false, tapped: true }); });
card("Agadeem's Awakening", 'Sorcery', 'Return from your graveyard to the battlefield any number of target creature cards that each have a different mana value X or less.', a => { assert.equal(a.coverage, 'full'); assert.equal(a.spell.ops[0].op, 'distinctMvReturn'); assert.equal(a.spell.x, true); });
card('The Ozolith', 'Legendary Artifact', "Whenever a creature you control leaves the battlefield, if it had counters on it, put those counters on The Ozolith.\nAt the beginning of combat on your turn, if The Ozolith has counters on it, you may move all counters from The Ozolith onto target creature.", a => { assert.equal(a.coverage, 'full'); const ts = a.nodes.filter(x => x.kind === 'trigger'); assert.equal(ts.length, 2); assert.ok(JSON.stringify(ts[0]).includes('takeEvCounters')); assert.ok(JSON.stringify(ts[0]).includes('evHadCounters')); assert.ok(JSON.stringify(ts[1]).includes('moveAllCounters')); assert.ok(JSON.stringify(ts[1]).includes('selfHasCounters')); });
card('Kodama of the East Tree', 'Legendary Creature — Spirit', "Reach\nWhenever another permanent you control enters, if it wasn't put onto the battlefield with this ability, you may put a permanent card with equal or lesser mana value from your hand onto the battlefield.", a => { assert.equal(a.coverage, 'full'); const t = a.nodes.find(x => x.kind === 'trigger'); assert.ok(JSON.stringify(t).includes('notPutByThis')); const op = JSON.stringify(t); assert.ok(op.includes('putFromHand') && op.includes('mvMaxEv') && op.includes('tagSrc')); });
card('Mana Reflection', 'Enchantment', 'If you tap a permanent for mana, it produces twice as much of that mana instead.', a => { assert.equal(a.coverage, 'full'); });
card('Nyxbloom Ancient', 'Enchantment Creature — Elemental', 'Trample\nIf you tap a permanent for mana, it produces three times as much of that mana instead.', a => { assert.equal(a.coverage, 'full'); });
card('Inspiring Statuary', 'Artifact', 'Nonartifact spells you cast have improvise. (Your artifacts can help cast those spells. Each artifact you tap after you\'re done activating mana abilities pays for {1}.)', a => { assert.equal(a.coverage, 'full'); });
card('Training Grounds', 'Enchantment', "Activated abilities of creatures you control cost {2} less to activate. This effect can't reduce the mana in that cost to less than one mana.", a => { assert.equal(a.coverage, 'full'); });
card('Caged Sun', 'Artifact', "As Caged Sun enters, choose a color.\nCreatures you control of the chosen color get +1/+1.\nWhenever a land's ability causes you to add one or more mana of the chosen color, add an additional one mana of that color.", a => { assert.equal(a.coverage, 'full'); });
card('Essence Flux', 'Instant', "Exile target creature you control, then return that card to the battlefield under its owner's control. If it's a Spirit, put a +1/+1 counter on it.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops.map(o => o.op), ['flicker', 'if']); assert.deepEqual(a.spell.ops[1].cond, { refSub: { ref: { t: 0 }, sub: 'spirit' } }); });
card('Eerie Interlude', 'Instant', "Exile any number of target creatures you control. Return those cards to the battlefield under their owner's control at the beginning of the next end step.", a => { assert.equal(a.coverage, 'full'); assert.equal(a.spell.ops[1].op, 'delayed'); assert.equal(a.spell.ops[1].ops[0].op, 'reanimate'); });
card('Pest Infestation', 'Sorcery', 'Destroy up to X target artifacts and/or enchantments. Create twice X 1/1 black and green Pest creature tokens with "When this creature dies, you gain 1 life."', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops.map(o => o.op), ['destroy', 'tokens', 'tokens']); });
card('Expressive Iteration', 'Sorcery', 'Look at the top three cards of your library. Put one of them into your hand, put one of them on the bottom of your library, and exile one of them. You may play the exiled card this turn.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops[0], { op: 'digSplit', n: 3, dests: ['hand', 'bottom', 'exile'] }); assert.equal(a.spell.ops[1].op, 'playExiled'); });
card('Abandoned Air Temple', 'Land', 'This land enters tapped unless you control a basic land.\n{T}: Add {W}.\n{3}{W}, {T}: Put a +1/+1 counter on each creature you control. Activate only as a sorcery.', a => { assert.deepEqual(a.statics[0].entersTapped, { basicMin: 1 }); });
card('Mines of Moria', 'Legendary Land', 'Mines of Moria enters tapped unless you control a legendary creature.\n{T}: Add {R}.\n{3}{R}, {T}, Exile three cards from your graveyard: Create two Treasure tokens.', a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.nodes.find(x => x.kind === 'activated').cost.exileGy, { n: 3, filter: null }); });
card('Sokenzan, Crucible of Defiance', 'Legendary Land', '{T}: Add {R}.\nChannel — {3}{R}, Discard Sokenzan: Create two 1/1 colorless Spirit creature tokens. They gain haste until end of turn. This ability costs {1} less to activate for each legendary creature you control.', a => { assert.equal(a.coverage, 'full'); });
card('Myr Battlesphere', 'Artifact Creature — Myr Construct', "When Myr Battlesphere enters, create four 1/1 colorless Myr artifact creature tokens.\nWhenever Myr Battlesphere attacks, you may tap X untapped Myr you control. If you do, Myr Battlesphere gets +X/+0 until end of turn and deals X damage to the player or planeswalker it's attacking.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[1].effect.ops.map(o => o.op), ['tapGroupX', 'pump', 'damage']); });
card('Herd Heirloom', 'Artifact', '{T}: Add one mana of any color. Spend this mana only to cast a creature spell.\n{T}: Until end of turn, target creature you control with power 4 or greater gains trample and "Whenever this creature deals combat damage to a player, draw a card."', a => { assert.equal(a.coverage, 'full'); const ab = a.nodes.find(x => x.kind === 'activated'); assert.deepEqual(ab.effect.ops.map(o => o.op), ['pump', 'grantTrig']); assert.deepEqual(ab.effect.ops[1].trig.effect.ops[0].who, { you: true }); });
card('Arcane Lighthouse', 'Land', "{T}: Add {C}.\n{1}, {T}: Until end of turn, creatures your opponents control lose hexproof and shroud and can't have hexproof or shroud.", a => { assert.equal(a.coverage, 'full'); assert.equal(a.nodes.find(x => x.kind === 'activated').effect.ops[0].op, 'lighthouse'); });
card('Genji Glove', 'Legendary Artifact — Equipment', "Whenever equipped creature attacks, if it's the first combat phase of the turn, untap it. After this phase, there is an additional combat phase.\nEquip {3}", a => { assert.equal(a.coverage, 'full'); const t = a.triggers[0]; assert.ok(JSON.stringify(t).includes('firstCombat')); assert.ok(JSON.stringify(t).includes('extraCombat')); });
card('Moraug, Fury of Akoum', 'Legendary Creature — Minotaur Warrior', "Each creature you control gets +1/+0 for each time it has attacked this turn.\nLandfall — Whenever a land you control enters, if it's your main phase, there's an additional combat phase after this phase. At the beginning of that combat, untap all creatures you control.", a => { assert.equal(a.coverage, 'full'); assert.ok(JSON.stringify(a).includes('perAttack')); assert.ok(JSON.stringify(a.triggers[0]).includes('yourMain')); assert.ok(JSON.stringify(a.triggers[0]).includes('extraCombatUntap')); });
card('Mechanized Production', 'Enchantment — Aura', "Enchant artifact you control\nAt the beginning of your upkeep, create a token that's a copy of enchanted artifact. Then if you control eight or more artifacts with the same name as one another, you win the game.", a => { assert.equal(a.coverage, 'full'); const ops = a.triggers[0].effect.ops; assert.equal(ops[0].op, 'copyToken'); assert.deepEqual(ops[1].cond, { sameNameArtMin: 8 }); });
card('Raise the Palisade', 'Sorcery', "Choose a creature type. Return all creatures that aren't of the chosen type to their owners' hands.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops.map(o => o.op), ['chooseType', 'bounce']); assert.equal(a.spell.ops[1].to.group.notSubtype, '@chosen'); });
card('Yawgmoth, Thran Physician', 'Legendary Creature — Human Cleric', "Protection from Humans\nPay 1 life, Sacrifice another creature: Put a -1/-1 counter on up to one target creature and draw a card.\n{B}{B}, Discard a card: Proliferate.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.keywords.find(k => k.name === 'protection').prot, ['sub:human']); });
card('Peregrin Took', 'Legendary Creature — Halfling Citizen', "If one or more tokens would be created under your control, those tokens plus an additional Food token are created instead.\nSacrifice three Foods: Draw a card.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.nodes.find(x => x.kind === 'activated').cost.sac, { kind: 'food', other: false, n: 3 }); });
card('Elspeth, Storm Slayer', 'Legendary Planeswalker — Elspeth', "If one or more tokens would be created under your control, twice that many of those tokens are created instead.\n+1: Create a 1/1 white Soldier creature token.\n0: Put a +1/+1 counter on each creature you control. Those creatures gain flying until your next turn.\n\u22123: Destroy target creature an opponent controls with mana value 3 or greater.", a => { assert.equal(a.coverage, 'full'); const z = a.nodes.find(x => x.kind === 'loyalty' && /flying/.test(x.text)); assert.equal(z.effect.ops[1].untilNext, true); });
card("Nature's Rhythm", 'Sorcery', "Search your library for a creature card with mana value X or less, put it onto the battlefield, then shuffle.\nHarmonize {X}{G}{G}{G}{G}", a => { assert.equal(a.coverage, 'full'); assert.ok(a.keywords.some(k => k.name === 'harmonize')); });
card('Veyran, Voice of Duality', 'Legendary Creature — Efreet Wizard', "Magecraft — Whenever you cast or copy an instant or sorcery spell, Veyran gets +1/+1 until end of turn.\nIf you casting or copying an instant or sorcery spell causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.", a => { assert.equal(a.coverage, 'full'); assert.ok(a.statics.some(s => s.trigDoubleEv && s.trigDoubleEv.spell)); });
card('Ancient Greenwarden', 'Creature — Elemental', "Reach\nYou may play lands from your graveyard.\nIf a land entering the battlefield causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.", a => { assert.equal(a.coverage, 'full'); assert.ok(a.statics.some(s => s.trigDoubleEv && s.trigDoubleEv.land)); });
card('Wonder', 'Creature — Incarnation', "Flying\nAs long as Wonder is in your graveyard and you control an Island, creatures you control have flying.", a => { assert.equal(a.coverage, 'full'); const st = a.statics.find(s => s.graveHaste); assert.equal(st.graveHaste, 'island'); assert.deepEqual(st.graveKws, ['flying']); });
card('Spelunking', 'Enchantment', "When Spelunking enters, draw a card, then you may put a land card from your hand onto the battlefield. If you put a Cave onto the battlefield this way, you gain 4 life.\nLands you control enter untapped.", a => { assert.equal(a.coverage, 'full'); assert.ok(a.statics.some(s => s.landsEnterUntapped)); assert.deepEqual(a.triggers[0].effect.ops[2].cond, { foundIs: 'cave' }); });
card('Six', 'Legendary Creature — Treefolk', "Reach\nWhenever Six attacks, mill three cards. You may put a land card from among them into your hand.\nDuring your turn, nonland permanent cards in your graveyard have retrace.", a => { assert.equal(a.coverage, 'full'); assert.ok(a.statics.some(s => s.grantRetrace)); });
card('Mockingbird', 'Creature — Bird Bard', "Flash\nYou may have Mockingbird enter as a copy of any creature on the battlefield with mana value less than or equal to the amount of mana spent to cast Mockingbird, except it's a Bird in addition to its other types and it has flying.", a => { assert.equal(a.coverage, 'full'); const c = a.statics.find(s => s.clone).clone; assert.equal(c.mvMaxSpent, true); assert.equal(c.addSub, 'Bird'); assert.deepEqual(c.addKws, ['flying']); });
card('Realmwalker', 'Creature — Shapeshifter', "Changeling\nAs Realmwalker enters, choose a creature type.\nYou may look at the top card of your library any time.\nYou may cast creature spells of the chosen type from the top of your library.", a => { assert.equal(a.coverage, 'full'); assert.ok(a.statics.some(s => s.top && s.top.spells && s.top.spells[0] === '@chosen')); });
card('The Earth Crystal', 'Legendary Artifact', "Green spells you cast cost {1} less to cast.\n{4}{G}{G}, {T}: Distribute two +1/+1 counters among one or two target creatures you control.", a => { assert.equal(a.coverage, 'full'); const ab = a.activated.find(x => x.effect && x.effect.ops && x.effect.ops.some(o => o.op === 'counters')); assert.ok(ab); const o = ab.effect.ops.find(o => o.op === 'counters'); assert.equal(o.divided, true); assert.equal(o.kind, '+1/+1'); assert.equal(o.amt.n, 2); });
card('Nesting Grounds', 'Land', "{T}: Add {C}.\n{1}, {T}: Move a counter from target permanent you control onto another target permanent. Activate only as a sorcery.", a => { assert.equal(a.coverage, 'full'); const ab = a.activated.find(x => x.effect && x.effect.ops && x.effect.ops.some(o => o.op === 'moveCounter')); assert.ok(ab); const o = ab.effect.ops.find(o => o.op === 'moveCounter'); assert.deepEqual(o.from, { t: 0 }); assert.deepEqual(o.to, { t: 1 }); });
card("Thespian's Stage", 'Land', "{T}: Add {C}.\n{2}, {T}: Thespian's Stage becomes a copy of target land, except it has this ability.", a => { assert.equal(a.coverage, 'full'); const ab = a.activated.find(x => x.effect && x.effect.ops && x.effect.ops.some(o => o.op === 'becomeCopy')); assert.ok(ab); const o = ab.effect.ops.find(o => o.op === 'becomeCopy'); assert.equal(o.keepAbility, true); });
card('Wizard Class', 'Enchantment — Class', "(Gain the next level as a sorcery to add its ability.)\nYou have no maximum hand size.\n{2}{U}: Level 2\nWhen this Class becomes level 2, draw two cards.\n{4}{U}: Level 3\nWhenever you draw a card, put a +1/+1 counter on target creature you control.", a => { assert.equal(a.coverage, 'full'); assert.equal(a.classMax, 3); const ups = a.activated.filter(x => x.levelUp); assert.deepEqual(ups.map(x => x.levelUp), [2, 3]); assert.ok(ups.every(x => x.sorcery)); const t2 = a.triggers.find(t => t.event.includes('classLevel')); assert.equal(t2.level, 2); assert.equal(t2.filter.lv, 2); const t3 = a.triggers.find(t => t.level === 3); assert.ok(t3); });
card("Innkeeper's Talent", 'Enchantment — Class', "(Gain the next level as a sorcery to add its ability.)\nAt the beginning of combat on your turn, put a +1/+1 counter on target creature you control.\n{G}: Level 2\nPermanents you control with counters on them have ward {1}.\n{3}{G}: Level 3\nIf you would put one or more counters on a permanent or player, put twice that many of each of those kinds of counters on that permanent or player instead.", a => { assert.equal(a.coverage, 'full'); const w = a.statics.find(x => x.buff); assert.equal(w.level, 2); assert.equal(w.buff.withCounter, '*'); assert.deepEqual(w.buff.kws, ['ward {1}']); const d = a.statics.find(x => x.repl); assert.equal(d.level, 3); assert.equal(d.repl.counterMultYou, 2); assert.equal((a.triggers[0].level || 1), 1); });
card("Caretaker's Talent", 'Enchantment — Class', "(Gain the next level as a sorcery to add its ability.)\nWhenever one or more tokens you control enter, draw a card. This ability triggers only once each turn.\n{W}: Level 2\nWhen this Class becomes level 2, create a token that's a copy of target token you control.\n{3}{W}: Level 3\nCreature tokens you control get +2/+2.", a => { assert.equal(a.coverage, 'full'); const t1 = a.triggers[0]; assert.ok(t1.filter.token && t1.batch && t1.once); const t2 = a.triggers.find(t => t.event.includes('classLevel')); assert.equal(t2.effect.ops[0].op, 'copyToken'); assert.ok(t2.effect.targets[0].adj.includes('token')); });
card('Cleric Class', 'Enchantment — Class', "(Gain the next level as a sorcery to add its ability.)\nIf you would gain life, you gain that much life plus 1 instead.\n{3}{W}: Level 2\nWhenever you gain life, put a +1/+1 counter on target creature you control.\n{4}{W}: Level 3\nWhen this Class becomes level 3, return target creature card from your graveyard to the battlefield. You gain life equal to its toughness.", a => { assert.equal(a.statics[0].lifeGainPlus, 1); assert.equal(a.classMax, 3); });
card('Coruscation Mage', 'Creature — Otter Wizard', "Offspring {2} (You may pay an additional {2} as you cast this spell. If you do, when this creature enters, create a 1/1 token copy of it.)\nWhenever you cast a noncreature spell, this creature deals 1 damage to each opponent.", a => { assert.equal(a.coverage, 'full'); assert.equal(a.kicker, '{2}'); assert.ok(a.offspring); const t = a.triggers.find(x => x.text === 'offspring'); assert.deepEqual(t.ifCond, { kicked: true }); assert.deepEqual(t.effect.ops[0].setPT, { p: 1, t: 1 }); });
card('Rite of Replication', 'Sorcery', "Kicker {5} (You may pay an additional {5} as you cast this spell.)\nCreate a token that's a copy of target creature. If this spell was kicked, create five of those tokens instead.", a => { assert.equal(a.coverage, 'full'); const o = a.spell.ops[0]; assert.equal(o.op, 'if'); assert.equal(o.ops[0].amt.n, 5); assert.equal(o.orElse[0].amt.n, 1); });
card('Forsaken Monument', 'Legendary Artifact', "Colorless creatures you control get +2/+2.\nWhenever you tap a permanent for {C}, add an additional {C}.\nWhenever you cast a colorless spell, you gain 2 life.", a => { assert.equal(a.coverage, 'full'); assert.ok(a.triggers.some(t => t.filter && (t.filter.is || []).includes('colorless'))); });
card('Disrupt Decorum', 'Sorcery', "Goad all creatures you don't control. (Until your next turn, those creatures attack each combat if able and attack a player other than you if able.)", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops[0], { op: 'goad', each: { opp: true } }); });
card('Bloodthirsty Blade', 'Artifact — Equipment', "Equipped creature gets +2/+0 and is goaded.\n{1}: Attach Bloodthirsty Blade to target creature an opponent controls. Activate only as a sorcery.", a => { assert.equal(a.coverage, 'full'); const st = a.statics[0]; assert.equal(st.buff.p, 2); assert.ok(st.restrict.goaded); });
card('Marisi, Breaker of the Coil', 'Legendary Creature — Cat Warrior', "Your opponents can't cast spells during combat.\nWhenever a creature you control deals combat damage to a player, goad each creature that player controls.", a => { const t = a.triggers[0]; assert.equal(t.effect.status, 'auto'); assert.equal(t.effect.ops[0].op, 'goad'); assert.ok(t.effect.ops[0].each.who); });
card('Vengeful Ancestor', 'Creature — Spirit', "Flying\nWhen Vengeful Ancestor enters, goad target creature.\nWhenever a goaded creature attacks, it deals 1 damage to its controller.", a => { const t = a.triggers.find(x => x.event.includes('etb')); assert.equal(t.effect.ops[0].op, 'goad'); assert.deepEqual(t.effect.ops[0].to, { t: 0 }); });
card('Door of Destinies', 'Artifact', "As Door of Destinies enters, choose a creature type.\nWhenever you cast a spell of the chosen type, put a charge counter on Door of Destinies.\nCreatures you control of the chosen type get +1/+1 for each charge counter on Door of Destinies.", a => { assert.equal(a.coverage, 'full'); const t = a.triggers[0]; assert.deepEqual(t.event, ['cast']); assert.equal(t.filter.chosen, true); assert.equal(t.filter.is, undefined); });
card('Exemplar of Light', 'Creature — Angel', "Flying\nWhenever you gain life, put a +1/+1 counter on Exemplar of Light.\nWhenever you put one or more +1/+1 counters on Exemplar of Light, draw a card. This ability triggers only once each turn.", a => { assert.equal(a.coverage, 'full'); const t = a.triggers.find(x => x.event.includes('counterAdded')); assert.ok(t && t.filter.any && t.filter.kind === '+1/+1' && t.once); });
card('Syphon Mind', 'Sorcery', "Each other player discards a card. You draw a card for each card discarded this way.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops.map(o => o.op), ['syphon']); });
card('Tataru Taru', 'Legendary Creature — Dwarf Advisor', "When Tataru Taru enters, you draw a card and target opponent may draw a card.\nScions' Secretary — Whenever an opponent draws a card, if it isn't that player's turn, you create a tapped Treasure token. This ability triggers only once each turn.", a => { assert.equal(a.coverage, 'full'); const e = a.triggers.find(x => x.event.includes('etb')); assert.deepEqual(e.effect.ops.map(o => [o.op, !!o.may]), [['draw', false], ['draw', true]]); const d = a.triggers.find(x => x.event.includes('oppDraw')); assert.ok(d.ifCond && d.ifCond.notCasterTurn && d.once); });
card('Swarmyard', 'Land', "{T}: Add {C}.\n{T}: Regenerate target Insect, Rat, Spider, or Squirrel.", a => { assert.equal(a.coverage, 'full'); const ab = a.activated.find(x => x.effect && x.effect.ops && x.effect.ops[0].op === 'regen'); assert.equal(ab.effect.targets[0].subtype, 'insect|rat|spider|squirrel'); });
card('Slip Out the Back', 'Instant', "Put a +1/+1 counter on target creature. It phases out. (Treat it and anything attached to it as though they don't exist until your next turn.)", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops.map(o => o.op), ['counters', 'phaseOut']); });
card('Karmic Guide', 'Creature — Angel Spirit', "Flying, protection from black\nEcho {3}{W}{W}\nWhen Karmic Guide enters, return target creature card from your graveyard to the battlefield.", a => { assert.equal(a.coverage, 'full'); const t = a.triggers.find(x => x.text.startsWith('echo')); assert.deepEqual(t.event, ['upkeep']); assert.ok(t.ifCond.echoDue); assert.deepEqual(t.effect.ops.map(o => o.op), ['ifDo', 'echoDone']); assert.equal(t.effect.ops[0].ops[0].n, 5); });
card('Bear Umbra', 'Enchantment — Aura', "Enchant creature\nEnchanted creature gets +2/+2 and has \"Whenever this creature attacks, untap all lands you control.\"\nUmbra armor", a => { assert.equal(a.coverage, 'full'); });
card('Portal to Phyrexia', 'Artifact', "When Portal to Phyrexia enters, each opponent sacrifices three creatures of their choice.\nAt the beginning of your upkeep, put target creature card from a graveyard onto the battlefield under your control. It's a Phyrexian in addition to its other types.", a => { assert.equal(a.coverage, 'full'); const t = a.triggers.find(x => x.event.includes('upkeep')); assert.deepEqual(t.effect.ops.map(o => o.op), ['reanimate', 'addSubtype']); assert.equal(t.effect.ops[1].sub, 'Phyrexian'); });
card('Nesting Grounds (second target)', 'Land', "{T}: Add {C}.\n{1}, {T}: Move a counter from target permanent you control onto a second target permanent. Activate only as a sorcery.", a => { assert.equal(a.coverage, 'full'); const ab = a.activated.find(x => x.effect && x.effect.ops && x.effect.ops[0].op === 'moveCounter'); assert.deepEqual(ab.effect.ops[0].to, { t: 1 }); });
card('Suture Priest', 'Creature — Cleric', "Whenever another creature you control enters, you may gain 1 life.\nWhenever a creature an opponent controls enters, you may have that player lose 1 life.", a => { assert.equal(a.coverage, 'full'); const t = a.triggers[1]; assert.deepEqual(t.event, ['etbOther']); assert.equal(t.effect.ops[0].op, 'loseLife'); assert.ok(t.effect.ops[0].who.caster); assert.ok(t.effect.ops[0].optional); });
card('Vilis, Broker of Blood', 'Legendary Creature — Demon', "Flying\n{B}, Pay 2 life: Target creature gets -1/-1 until end of turn.\nWhenever you lose life, draw that many cards. (Damage causes loss of life.)", a => { assert.equal(a.coverage, 'full'); const t = a.triggers.find(x => x.event.includes('lifeLoss')); assert.equal(t.effect.ops[0].op, 'draw'); assert.ok(t.effect.ops[0].amt.evAmt); });
card('Ethereal Armor', 'Enchantment — Aura', "Enchant creature\nEnchanted creature gets +1/+1 for each enchantment you control and has first strike.", a => { assert.equal(a.coverage, 'full'); const st = a.statics.find(x => x.buff); assert.equal(st.buff.who, 'attached'); assert.equal(st.buff.per.kind, 'enchantment'); assert.deepEqual(st.buff.kws, ['first strike']); });
card('Secret Rendezvous', 'Sorcery', "You and target opponent each draw three cards.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops.map(o => o.op), ['draw', 'draw']); assert.deepEqual(a.spell.ops[1].who, { t: 0 }); });
card('City of Traitors', 'Land', "When you play another land, sacrifice City of Traitors.\n{T}: Add {C}{C}.", a => { assert.equal(a.coverage, 'full'); const t = a.triggers.find(x => x.event.includes('landPlayed')); assert.deepEqual(t.effect.ops.map(o => o.op), ['sacSelf']); });
card('Drakuseth, Maw of Flames', 'Legendary Creature — Dragon', "Flying\nWhenever Drakuseth, Maw of Flames attacks, it deals 4 damage to any target and 3 damage to each of up to two other targets.", a => { assert.equal(a.coverage, 'full'); const t = a.triggers.find(x => x.event.includes('attack')); assert.deepEqual(t.effect.ops.map(o => o.op), ['damage', 'damage']); });
card('Badgermole Cub', 'Creature — Badger Mole', "When this creature enters, earthbend 1. (Target land you control becomes a 0/0 creature with haste that's still a land. Put a +1/+1 counter on it. When it dies or is exiled, return it to the battlefield tapped.)\nWhenever you tap a creature for mana, add an additional {G}.", a => { const t = a.triggers.find(x => x.event.includes('etb')); assert.equal(t.status, 'auto'); assert.equal(t.effect.ops[0].op, 'earthbend'); assert.equal(t.effect.ops[0].n, 1); assert.deepEqual(t.effect.targets[0].kinds, ['land']); assert.equal(t.effect.targets[0].ctrl, 'you'); });
card('Kardur, Doomscourge', 'Legendary Creature — Demon Berserker', "When Kardur, Doomscourge enters, until your next turn, creatures your opponents control attack each combat if able and attack a player other than you if able.\nWhenever an attacking creature dies, each opponent loses 1 life and you gain 1 life.", a => { assert.equal(a.coverage, 'full'); assert.equal(a.triggers[0].effect.ops[0].op, 'goad'); const t = a.triggers[1]; assert.ok(t.filter.attacking); assert.deepEqual(t.effect.ops.map(o => o.op), ['loseLife', 'gainLife']); });
card('Padeem, Consul of Innovation', 'Legendary Creature — Vedalken Artificer', "Artifacts you control have hexproof.\nAt the beginning of your upkeep, if you control the artifact with the highest mana value or tied for the highest mana value, draw a card.", a => { assert.equal(a.coverage, 'full'); const t = a.triggers.find(x => x.event.includes('upkeep')); assert.ok(t.ifCond.highestArtMv); });
card('Grim Hireling', 'Creature — Tiefling Rogue', "Whenever one or more creatures you control deal combat damage to a player, create two Treasure tokens.\n{B}, Sacrifice X Treasures: Target creature gets -X/-X until end of turn. Activate only as a sorcery.", a => { assert.equal(a.coverage, 'full'); const ab = a.activated.find(x => x.cost.sac); assert.deepEqual(ab.cost.sac, { kind: 'treasure', other: false, n: 'X' }); assert.ok(ab.effect.x); });
card('Buster Sword', 'Artifact — Equipment', "Equipped creature gets +3/+2.\nWhenever equipped creature deals combat damage to a player, draw a card, then you may cast a spell from your hand with mana value less than or equal to that damage without paying its mana cost.\nEquip {2}", a => { assert.equal(a.coverage, 'full'); const t = a.triggers[0]; assert.deepEqual(t.effect.ops.map(o => o.op), ['draw', 'freeCast']); assert.ok(t.effect.ops[1].mvAmt.evAmt); assert.ok(t.effect.ops[1].may); });
card('Ozolith, the Shattered Spire', 'Legendary Artifact', "If one or more +1/+1 counters would be put on an artifact or creature you control, that many plus one +1/+1 counters are put on it instead.\n{1}{G}, {T}: Put a +1/+1 counter on target artifact or creature you control. Activate only as a sorcery.\nCycling {2}", a => { const st = a.statics.find(x => x.repl); assert.deepEqual(st.repl, { plusOneAdd: 1, artCr: true }); });
card('Reflections of Littjara', 'Enchantment', "As Reflections of Littjara enters, choose a creature type.\nWhenever you cast a spell of the chosen type, copy that spell. (A copy of a creature spell becomes a token.)", a => { assert.equal(a.coverage, 'full'); const t = a.triggers.find(x => x.event.includes('cast')); assert.deepEqual(t.effect.ops, [{ op: 'copySpell', to: { ev: true }, newTargets: false }]); });
card('Last March of the Ents', 'Sorcery', "This spell can't be countered.\nDraw cards equal to the greatest toughness among creatures you control, then put any number of creature cards from your hand onto the battlefield.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops.map(o => o.op), ['draw', 'putFromHand']); assert.ok(a.spell.ops[0].amt.maxTough); });
card('Burgeoning', 'Enchantment', "Whenever an opponent plays a land, you may put a land card from your hand onto the battlefield.", a => { assert.equal(a.coverage, 'full'); const t = a.triggers[0]; assert.deepEqual(t.event, ['landPlayed']); assert.ok(t.filter.opp); assert.equal(t.effect.ops[0].op, 'putFromHand'); });
card('Banishing Light', 'Enchantment', "When Banishing Light enters, exile target nonland permanent an opponent controls until Banishing Light leaves the battlefield.", a => { assert.equal(a.coverage, 'full'); const t = a.triggers[0]; assert.deepEqual(t.event, ['etb']); assert.deepEqual(t.effect.ops, [{ op: 'exile', to: { t: 0 }, untilLeaves: true }]); });
card('Oblivion Ring', 'Enchantment', "When Oblivion Ring enters, exile another target nonland permanent.\nWhen Oblivion Ring leaves the battlefield, return the exiled card to the battlefield under its owner's control.", a => { assert.equal(a.coverage, 'full'); assert.equal(a.triggers[0].effect.ops[0].op, 'exile'); assert.ok(!a.triggers[0].effect.ops[0].untilLeaves); assert.deepEqual(a.triggers[1].event, ['ltb']); assert.deepEqual(a.triggers[1].effect.ops, [{ op: 'returnLinked' }]); });
card('Banisher Priest', 'Creature — Human Cleric', "When Banisher Priest enters, exile target creature an opponent controls until Banisher Priest leaves the battlefield.", a => { assert.equal(a.coverage, 'full'); assert.ok(a.triggers[0].effect.ops[0].untilLeaves); });
card('Time Warp', 'Sorcery', "Target player takes an extra turn after this one.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops, [{ op: 'extraTurn', to: { t: 0 } }]); });
card('Nexus of Fate', 'Instant', "Take an extra turn after this one.", a => { assert.deepEqual(a.spell.ops, [{ op: 'extraTurn', to: 'you' }]); });
card('Harnessed Lightning', 'Instant', "Choose target creature. You get {E}{E}{E}, then you may pay any amount of {E}. Harnessed Lightning deals that much damage to that creature.", a => { assert.ok(JSON.stringify(a).includes('"op":"energy","n":3')); });
card('Aether Hub', 'Land', "When Aether Hub enters, you get {E}.\n{T}: Add {C}.\n{T}, Pay {E}: Add one mana of any color.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].effect.ops, [{ op: 'energy', n: 1 }]); });
card('Test Energy Pump', 'Creature — Construct', "Pay {E}{E}: This creature gets +1/+1 until end of turn.", a => { assert.equal(a.coverage, 'full'); assert.equal(a.activated[0].cost.energy, 2); assert.equal(a.activated[0].cost.mana, ''); });
card('Stormbreath Dragon', 'Creature — Dragon', "Flying, haste, protection from white\n{5}{R}{R}: Monstrosity 3.\nWhen Stormbreath Dragon becomes monstrous, it deals damage to each opponent equal to the number of cards in that player's hand.", a => { assert.deepEqual(a.activated[0].effect.ops, [{ op: 'monstrosity', amt: { n: 3 } }]); assert.deepEqual(a.triggers[0].event, ['monstrous']); });
card('Test Shield', 'Instant', "Prevent the next 3 damage that would be dealt to any target this turn.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops, [{ op: 'prevShield', to: { t: 0 }, amt: { n: 3 } }]); });
card('Test Coin', 'Sorcery', "Flip a coin. If you win the flip, draw two cards. If you lose the flip, you lose 2 life.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops.map(o => o.op), ['coinFlip', 'if', 'if']); assert.equal(a.spell.ops[1].cond.flipWon, true); assert.equal(a.spell.ops[2].cond.flipWon, false); });
card('Test Shuffle', 'Sorcery', "Target player shuffles their library.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops, [{ op: 'shuffle', who: { t: 0 } }]); });
card('Test Spirit Shifter', 'Creature — Spirit', "Soulshift 3", a => { assert.equal(a.coverage, 'full'); const t = a.triggers[0]; assert.deepEqual(t.event, ['dies']); assert.equal(t.effect.targets[0].subtype, 'spirit'); assert.equal(t.effect.targets[0].mvMax, 3); assert.equal(t.effect.targets[0].zone, 'graveyard'); assert.equal(t.effect.ops[0].op, 'toHand'); });
card('Arcbound Worker', 'Artifact Creature — Construct', "Modular 1", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].entersWith, { n: 1, kind: '+1/+1' }); const t = a.triggers[0]; assert.deepEqual(t.event, ['dies']); assert.equal(t.effect.targets[0].alsoType, 'artifact'); assert.deepEqual(t.effect.ops[0].amt, { mul: 1, countersOn: '+1/+1' }); });
card('Gorehorn Minotaurs', 'Creature — Minotaur Warrior', "Bloodthirst 2", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].entersWith, { n: 2, kind: '+1/+1', oppDamaged: true }); });
card("Sidisi's Faithful", 'Creature — Naga Wizard', "Exploit\nWhen Sidisi's Faithful exploits a creature, return target creature to its owner's hand.", a => { assert.equal(a.coverage, 'full'); assert.ok(a.triggers[0].effect.ops[0].exploit); assert.deepEqual(a.triggers[1].event, ['exploits']); });
card('Test Flanker', 'Creature — Human Knight', "Flanking", a => { assert.equal(a.coverage, 'full'); assert.equal(a.flanking, 1); assert.deepEqual(a.triggers[0].event, ['flanked']); assert.deepEqual(a.triggers[0].effect.ops[0].to, { ev: true }); });
card('Secrets of the Golden City', 'Sorcery', "Ascend\nDraw two cards. If you have the city's blessing, draw three cards instead.", a => { assert.equal(a.coverage, 'full'); assert.ok(a.ascend); assert.deepEqual(a.spell.ops[0].cond, { blessing: true }); });
card('Golden Demise', 'Sorcery', "Ascend\nAll creatures get -2/-2 until end of turn. If you have the city's blessing, instead only creatures your opponents control get -2/-2 until end of turn.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops[0].ops[0].to, { group: { each: 'creature', adj: [], ctrl: 'opp' } }); });
card('Elvish Archdruid (lord)', 'Creature — Elf Druid', "Other Elves you control get +1/+1.", a => { assert.equal(a.coverage, 'full'); assert.equal(a.statics[0].buff.subtype, 'elf'); assert.equal(a.statics[0].buff.other, true); });
card('Test Artifact Breaker', 'Instant', "Destroy target artifact creature.", a => { assert.equal(a.coverage, 'full'); assert.equal(a.spell.targets[0].alsoType, 'artifact'); assert.deepEqual(a.spell.targets[0].kinds, ['creature']); });
card('Spitemare', 'Creature — Elemental', "Whenever Spitemare is dealt damage, it deals that much damage to any target.", a => { assert.equal(a.coverage, 'full'); const t = a.triggers[0]; assert.deepEqual(t.event, ['dealtDmg']); assert.deepEqual(t.effect.ops, [{ op: 'damage', to: { t: 0 }, amt: { evAmt: true } }]); });
card('Brash Taunter', 'Creature — Goblin', "Indestructible\nWhenever Brash Taunter is dealt damage, it deals that much damage to target opponent.\n{2}{R}, {T}: Brash Taunter fights another target creature.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].effect.targets[0].kinds, ['opponent']); });
card('Omniscience', 'Enchantment', "You may cast spells from your hand without paying their mana costs.", a => { assert.equal(a.coverage, 'full'); assert.equal(a.statics[0].status, 'none'); });
card('Den Protector', 'Creature — Human Warrior', "Creatures with power less than Den Protector's power can't block it.\nMegamorph {1}{G}\nWhen Den Protector is turned face up, return target card from your graveyard to your hand.", a => { const k = a.keywords.find(x => x.name === 'megamorph'); assert.equal(k.status, 'auto'); assert.equal(k.param, '{1}{g}'); const t = a.triggers.find(x => x.event.includes('turnedUp')); assert.equal(t.status, 'auto'); });
card('Test Morph Bear', 'Creature — Bear', "Morph {2}{G}", a => { assert.equal(a.coverage, 'full'); });
card('Test Disguise Bear', 'Creature — Bear', "Disguise {1}{G}", a => { assert.equal(a.coverage, 'full'); });
card('Fiery Temper', 'Instant', "Fiery Temper deals 3 damage to any target.\nMadness {R}", a => { assert.equal(a.coverage, 'full'); assert.equal(a.keywords.find(k => k.name === 'madness').param, '{r}'); });
card('Capsize', 'Instant', "Buyback {3}\nReturn target permanent to its owner's hand.", a => { assert.equal(a.coverage, 'full'); assert.equal(a.keywords.find(k => k.name === 'buyback').status, 'auto'); });
card('Ancestral Vision', 'Sorcery', "Suspend 4—{U}\nTarget player draws three cards.", a => { assert.equal(a.coverage, 'full'); assert.equal(a.keywords.find(k => k.name === 'suspend').param, '4—{u}'); });
card('Rift Bolt', 'Sorcery', "Suspend 1—{R}\nRift Bolt deals 3 damage to any target.", a => { assert.equal(a.coverage, 'full'); });
card('Saw It Coming', 'Instant', "Counter target spell.\nForetell {1}{U}", a => { assert.equal(a.coverage, 'full'); assert.equal(a.keywords.find(k => k.name === 'foretell').param, '{1}{u}'); });
card('Test Plotter', 'Creature — Human Rogue', "Plot {2}{R}", a => { assert.equal(a.coverage, 'full'); });
card("Mishra's Bauble", 'Artifact', "{T}, Sacrifice Mishra's Bauble: Look at the top card of target player's library. Draw a card at the beginning of the next turn's upkeep.", a => { assert.equal(a.coverage, 'full'); const op = a.activated[0].effect.ops[0]; assert.equal(op.op, 'topCard'); assert.equal(op.look, true); assert.deepEqual(op.who, { t: 0 }); });
card('High Tide', 'Instant', "Until end of turn, whenever a player taps an Island for mana, that player adds an additional {U}.", a => { assert.equal(a.coverage, 'full'); });
card('Test Top Peek', 'Sorcery', "Look at the top card of your library. You may put that card into your graveyard.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.spell.ops[0].steps, [{ may: true, dest: 'graveyard' }]); });
card('Test Top Reveal', 'Sorcery', "Reveal the top card of your library. If it's a creature card, put it into your hand. Otherwise, put it into your graveyard.", a => { assert.equal(a.coverage, 'full'); const st = a.spell.ops[0].steps; assert.equal(st[0].cond, 'creature'); assert.equal(st[0].dest, 'hand'); assert.equal(st[1].otherwise, true); assert.equal(st[1].dest, 'graveyard'); });
card('Test Top Land', 'Sorcery', "Look at the top card of your library. If it's a land card, you may put it onto the battlefield tapped.", a => { assert.equal(a.coverage, 'full'); const st = a.spell.ops[0].steps[0]; assert.equal(st.cond, 'land'); assert.equal(st.dest, 'battlefield'); assert.equal(st.tapped, true); assert.equal(st.may, true); });
card('Curse of Opulence', 'Enchantment — Aura Curse', "Enchant player\nWhenever enchanted player is attacked, create a Gold token. (It's an artifact with \"Sacrifice this artifact: Add one mana of any color.\")", a => { assert.equal(a.coverage, 'full'); assert.equal(a.triggers[0].filter.cursed, true); });
card('Curse of Verbosity', 'Enchantment — Aura Curse', "Enchant player\nWhenever enchanted player is attacked, you draw a card. Each opponent attacking that player does the same.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].effect.ops[1].who, { attacker: true }); });
// round 69: exert, abilities during your turn, entering doesn't trigger, Chatterfang, Dark Confidant, toughness searches
card('Combat Celebrant', 'Creature — Human Warrior', "If Combat Celebrant hasn't been exerted this turn, you may exert it as it attacks. When you do, untap all other creatures you control and after this phase, there is an additional combat phase. (An exerted creature won't untap during your next untap step.)", a => { assert.equal(a.coverage, 'full'); const t = a.triggers[0]; assert.ok(t.exert && t.exertOnce); assert.deepEqual(t.event, ['attack']); assert.deepEqual(t.effect.ops.map(o => o.op), ['untap', 'extraCombat']); });
card('Glorybringer', 'Creature — Dragon', "Flying, haste\nYou may exert Glorybringer as it attacks. When you do, it deals 4 damage to target non-Dragon creature an opponent controls. (An exerted creature won't untap during your next untap step.)", a => { assert.equal(a.coverage, 'full'); const t = a.triggers[0]; assert.ok(t.exert && !t.exertOnce); assert.equal(op(t.effect).op, 'damage'); });
card('Razorkin Needlehead', 'Creature — Human Assassin', "Razorkin Needlehead has first strike during your turn.\nWhenever an opponent draws a card, Razorkin Needlehead deals 1 damage to that player.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].cond, { yourTurn: true }); });
card('Torpor Orb', 'Artifact', "Creatures entering the battlefield don't cause abilities to trigger.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].etbNoTrig, { who: 'all', creatures: true, dying: false }); });
card('Hushbringer', 'Creature — Faerie', "Flying, lifelink\nCreatures entering the battlefield or dying don't cause abilities to trigger.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[0].etbNoTrig, { who: 'all', creatures: true, dying: true }); });
card('Elesh Norn, Mother of Machines', 'Legendary Creature — Phyrexian Praetor', "Vigilance\nIf a permanent entering the battlefield causes a triggered ability of a permanent you control to trigger, that ability triggers an additional time.\nPermanents entering the battlefield don't cause abilities of permanents your opponents control to trigger.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.statics[1].etbNoTrig, { who: 'opp', creatures: false, dying: false }); });
card('Chatterfang, Squirrel General', 'Legendary Creature — Squirrel Warrior', "Forestwalk\nIf one or more tokens would be created under your control, those tokens plus that many 1/1 green Squirrel creature tokens are created instead.\n{B}, Sacrifice X Squirrels: Target creature gets +X/-X until end of turn.", a => { assert.deepEqual(a.statics[0].repl, { squirrelPlus: 1 }); });
card('Dark Confidant', 'Creature — Human Wizard', "At the beginning of your upkeep, reveal the top card of your library and put that card into your hand. You lose life equal to its mana value.", a => { assert.equal(a.coverage, 'full'); const e = a.triggers[0].effect; assert.equal(op(e).op, 'topCard'); assert.deepEqual(op(e).steps, [{ dest: 'hand' }]); assert.deepEqual(op(e, 1).amt, { topMv: true }); });
card('Twilight Prophet', 'Creature — Vampire Cleric', "Flying\nAscend\nAt the beginning of your upkeep, if you have the city's blessing, reveal the top card of your library and put it into your hand. Each opponent loses X life and you gain X life, where X is that card's mana value.", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].ifCond, { blessing: true }); assert.deepEqual(a.triggers[0].effect.ops.map(o => o.op), ['topCard', 'loseLife', 'gainLife']); });
card('Recruiter of the Guard', 'Creature — Human Soldier', "When Recruiter of the Guard enters, you may search your library for a creature card with toughness 2 or less, reveal it, put it into your hand, then shuffle.", a => { assert.equal(a.coverage, 'full'); assert.equal(op(a.triggers[0].effect).touMax, 2); });
card('Karlach, Fury of Avernus', 'Legendary Creature — Tiefling Barbarian', "Whenever you attack, if it's the first combat phase of the turn, untap all attacking creatures. They gain first strike until end of turn. After this phase, there is an additional combat phase.\nChoose a Background", a => { assert.equal(a.coverage, 'full'); assert.deepEqual(a.triggers[0].ifCond, { firstCombat: true }); });
console.log(`card-fx unit: ${n - fail}/${n} cards parse as expected`);
if (fail) process.exit(1);
