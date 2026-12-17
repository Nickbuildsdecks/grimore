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
card('Electrolyze', 'Instant', 'Electrolyze deals 2 damage divided as you choose among one or two targets.\nDraw a card.', a => assert.notEqual(a.coverage, 'full'));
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

console.log(`card-fx unit: ${n - fail}/${n} cards parse as expected`);
if (fail) process.exit(1);
