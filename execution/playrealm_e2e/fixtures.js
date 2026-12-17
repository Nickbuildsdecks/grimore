// Small, self-contained decks and a replay for the offline Play Realm tests.
const C = (name, qty, type_line, oracle_text = '', cmc = 0, extra = {}) => ({ name, qty, type_line, oracle_text, cmc, ...extra });

const redAggro = [
  C('Monastery Swiftspear', 4, 'Creature — Human Monk', 'Haste\nProwess', 1, { power: '1', toughness: '2' }),
  C('Goblin Guide', 4, 'Creature — Goblin Scout', 'Haste', 1, { power: '2', toughness: '2' }),
  C('Eidolon of the Great Revel', 4, 'Enchantment Creature — Spirit', 'Whenever a player casts a spell with mana value 3 or less, Eidolon deals 2 damage to that player.', 2, { power: '2', toughness: '2' }),
  C('Lightning Bolt', 4, 'Instant', 'Lightning Bolt deals 3 damage to any target.', 1),
  C('Rift Bolt', 4, 'Sorcery', 'Suspend 1. Rift Bolt deals 3 damage to any target.', 3),
  C('Boros Charm', 4, 'Instant', 'Choose one —\n• Boros Charm deals 4 damage to target player or planeswalker.\n• Permanents you control gain indestructible until end of turn.\n• Target creature gains double strike until end of turn.', 2),
  C('Lava Spike', 4, 'Sorcery', 'Lava Spike deals 3 damage to target player or planeswalker.', 1),
  C('Skewer the Critics', 4, 'Sorcery', 'Spectacle {R}. Skewer the Critics deals 3 damage to any target.', 3),
  C('Inspiring Vantage', 4, 'Land', '{T}: Add {R} or {W}.'),
  C('Mountain', 20, 'Basic Land — Mountain', ''),
];
const azorius = [
  C('Serra Angel', 4, 'Creature — Angel', 'Flying, vigilance', 5, { power: '4', toughness: '4' }),
  C('Grizzly Bears', 8, 'Creature — Bear', '', 2, { power: '2', toughness: '2' }),
  C('Counterspell', 4, 'Instant', 'Counter target spell.', 2),
  C('Swords to Plowshares', 4, 'Instant', 'Exile target creature. Its controller gains life equal to its power.', 1),
  C('Bonesplitter', 4, 'Artifact — Equipment', 'Equipped creature gets +2/+0.\nEquip {1}', 1),
  C('Teferi, Hero of Dominaria', 4, 'Legendary Planeswalker — Teferi', '+1: Draw a card.', 5, { loyalty: '4' }),
  C('Plains', 16, 'Basic Land — Plains', ''),
  C('Island', 16, 'Basic Land — Island', ''),
];
const atraxa = [
  C("Atraxa, Praetors' Voice", 1, 'Legendary Creature — Phyrexian Angel Horror', 'Flying, vigilance, deathtouch, lifelink\nAt the beginning of your end step, proliferate.', 4, { power: '4', toughness: '4', is_commander: 1 }),
  C('Sol Ring', 1, 'Artifact', '{T}: Add {C}{C}.', 1),
  C('Llanowar Elves', 1, 'Creature — Elf Druid', '{T}: Add {G}.', 1, { power: '1', toughness: '1' }),
  C('Swords to Plowshares', 1, 'Instant', 'Exile target creature.', 1),
  C('Serra Angel', 1, 'Creature — Angel', 'Flying, vigilance', 5, { power: '4', toughness: '4' }),
  C('Grizzly Bears', 4, 'Creature — Bear', '', 2, { power: '2', toughness: '2' }),
  C('Counterspell', 1, 'Instant', 'Counter target spell.', 2),
  C('Forest', 30, 'Basic Land — Forest', ''),
  C('Plains', 30, 'Basic Land — Plains', ''),
  C('Island', 29, 'Basic Land — Island', ''),
];

const metaDecks = [
  { id: 'fx-burn', name: 'Modern Red Deck Wins', format: 'modern', archetype: 'Aggro', cards: redAggro },
  { id: 'fx-uw', name: 'Azorius Midrange', format: 'modern', archetype: 'Midrange', cards: azorius },
  { id: 'fx-atraxa', name: 'Atraxa Superfriends', format: 'edh', commander: "Atraxa, Praetors' Voice", cards: atraxa },
];

const replays = [{
  id: 'fx-replay-1', title: 'Fixture Pod: Atraxa vs Krenko', youtubeId: '',
  players: [{ name: 'Alex', commander: "Atraxa, Praetors' Voice" }, { name: 'Sam', commander: 'Krenko, Mob Boss' }],
  steps: [
    { action: 'PLAY_LAND', player: 'p1', card: 'Forest', text: 'Alex plays Forest.' },
    { action: 'PLAY_LAND', player: 'p2', card: 'Mountain', text: 'Sam plays Mountain.' },
    { action: 'CAST_SPELL', player: 'p1', card: 'Sol Ring', typeLine: 'Artifact', text: 'Alex casts Sol Ring.' },
    { action: 'CHANGE_LIFE', target: 'p2', amount: -4, text: 'Sam takes 4.' },
  ],
}];

module.exports = { metaDecks, replays };
