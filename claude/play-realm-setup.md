# Play Realm — running a real game

Two people, two devices, one game of Magic. This is what to run and what to expect.

## Two ways to play

**Arena mode** is a rules engine. It runs the turn, tracks priority, resolves the stack, declares
combat and refuses a play that is not legal — the computer plays Magic with you. Spells do what
they say, creatures die when they should, and the mana for a spell is tapped for you. Start it with
**Play with the rules engine**.

**Tabletop mode** is the same board with no rules at all: every card in every zone can be moved
anywhere, exactly as it can with cardboard, and the players apply the rules themselves. Start it
with **Play as a tabletop**.

Neither replaces the other. The rules engine reads each card's printed rules text and plays what it
can read: on 20 November, **14,367 of the 31,900 legal cards are fully automated** and 18,620 are at
least partly (`node scripts/measure/compilable.mjs`). A card with a line the engine cannot read is
still cast and played for what it can do, and carries a badge naming the line it skips; **Move by
hand** is one tap away inside Arena mode for that line. A tabletop works with every card ever
printed on day one.

You can also start a tabletop game and hand it to the engine later, with the **Rules engine**
button in the control bar.

**Hidden for 1.0:** the *Play on your own* section and *Solo pod* below are off unless the web build
sets `VITE_COMPUTER_OPPONENTS=1` (`VITE_COMPUTER_OPPONENTS=1 node scripts/play.mjs` at home). Computer
opponents are out of scope for 1.0 and playtesters see only human tables. The server still plays bot
seats, so the browser suites that use them need the flag.

**You can play on your own.** The lobby has a *Play on your own* section: one seat for you, one the
server plays. No code to share and nobody to wait for. The opponent mulligans, plays lands, casts
spells, attacks and blocks, and before each play it tries every option it has and keeps the one
that leaves the board it likes best — so it will not throw a sweeper at its own creatures or spend
removal on the smallest thing you own. It **does** keep mana up for the answer in its hand, so a
turn where it casts nothing and passes with two Islands open is a turn it is holding the
counterspell. It is still not a strong player: it cannot see your reply, and it will not hold a
creature back to block. Both of those were built and measured and then taken out again rather than
left undone — in this pool attacking is right, and a bot that keeps blockers home is a bot that
never closes. It is a real one, and it beats the version before it two games in three.

**Or a whole Commander pod on your own.** *Solo pod* in the same section deals a four-player
Commander game against three opponents on three different decks — forty life each, a command zone
each, the full politics of a pod minus the people. It is the same server opponent three times over,
so it will not scheme against you, but it does attack whoever is most worth attacking.

**Up to four of you.** Pick **Commander** when you create the table and it seats four at 40 life
with a command zone each — cast your commander for its cost plus {2} a time, it goes back to the
command zone when it dies, and 21 damage from one commander ends that player's game. Turn order,
blocking and every "each opponent" on a card work with three opponents; a player who concedes is
skipped by all of it and the rest of you play on.

What both modes do is the bookkeeping that is tedious and easy to get wrong: shuffling, drawing,
untapping, counters, tokens, commander damage, and a complete log you can scroll back through when
you disagree about what happened — it names who attacked whom, what blocked what, who took damage
and what died, and it leaves out the hundred lines of passing priority in between. There is a chat
panel too.

**Nobody can see your hand.** That is enforced on the server, not in the browser — the identity of a
card in your opponent's hand is never sent to your machine at all. Same for both libraries,
including your own, except while you are searching it. This holds in Arena mode, where the server
also computes each player's legal moves separately, so one seat's options never travel to the other.

## Running it at home

Only one dependency: **Redis**. No Postgres, no `apps/api`, no Grimore account — so there is very
little to misconfigure.

```bash
# Once
redis-server --daemonize yes --save '' --appendonly no
pnpm install
pnpm -r --filter './packages/*' run build
pnpm --filter @grimore/realtime run build

# Every time
node scripts/play.mjs
```

It prints the address to open:

```
  Play Realm is up. Open this on both devices:
    http://192.168.1.42:5100/react/play
```

Open that on both devices — your laptop and your friend's laptop, or a laptop and a phone. One of
you presses **Create table** and reads out the code (`GOBLIN-VAULT-51`); the other types it into
**Join**. Ready up, pick a deck each, and the host presses **Play with the rules engine** (or
**Play as a tabletop**). For a pod, the host picks **Commander** before creating the table and up
to three other people join on the same code.

To play on your own, open it on one device and press one of the buttons under *Play on your own*.

Ctrl-C stops both servers.

If the printed address is wrong — a VPN or a Docker bridge can win the guess on a machine with
several network interfaces — override it:

```bash
PLAY_HOST=192.168.1.42 node scripts/play.mjs     # the address your phone can actually reach
PLAY_HOST=127.0.0.1    node scripts/play.mjs     # both players on this one machine
REALTIME_PORT=4101 WEB_PORT=5101 node scripts/play.mjs
```

### Playing in Arena mode

Almost all of it is one button. The control bar at the bottom always shows the one thing the game
is waiting for — **Pass**, **Resolve Lightning Bolt**, **Next step**, **Declare attackers**,
**Keep** — and the phase bar at the top says which step it is and who is holding things up.

| What you want to do | How |
| --- | --- |
| Play a land, cast a spell, use an ability | Tap the card. Everything you can legally do with it is listed; everything else is not. A card you can play right now says **playable**. |
| Pay for it | Nothing. The engine taps what the spell costs — including picking which colour a dual land makes, and spending a Sol Ring's two mana before it taps a second land. Tap lands yourself first if you want particular ones spent. **A hybrid symbol is paid either way**: `{B/R}` is one mana that a Swamp or a Mountain can pay, so **Murderous Redcap** ({2}{B/R}{B/R} in Ashen Rite) comes down off four Swamps, four Mountains, or any mixture, and **Kitchen Finks** ({1}{G/W}{G/W} in Verdant Guard) off any three of that deck's Forests and Plains. The engine works out which half of each symbol to pay — and it has to *search* rather than guess, because two hybrid symbols can compete for the same land. |
| Choose a target | The legal ones light up. Tap one. A spell on the stack is targeted by tapping its row in the stack panel. |
| Respond to their spell | While it is on the stack you hold priority — cast your instant, then pass. |
| Attack | **Declare attackers**, tap the creatures, confirm. One that cannot attack is not tappable, and says why. |
| Attack a planeswalker | Pick it from the row of targets in the attack prompt, then tap the creatures that go at it. Different creatures can go at different players and planeswalkers in the same attack. |
| Use a planeswalker | Tap it on your battlefield and take one of its loyalty abilities. One a turn each, your main phase only, and a minus you cannot pay for is not offered. Four of them are in the pool, one per deck that wants one: **Jace Beleren** in Tidal Mind (cards, including the opponent's), **Garruk Wildspeaker** in Verdant Guard (untap two lands, a 3/3 Beast, or +3/+3 and trample for the team), **Ajani, Caller of the Pride** in Skyward Writ (a +1/+1 counter, or flying and **double strike** until end of turn — on a Serra Angel that is eight damage out of nowhere — or, at −8, a 2/2 Cat for each point of your life total; and the +1 says "up to one", so it can be taken with no creature to put the counter on) and **Nissa, Voice of Zendikar** in Verdant Guard (a 0/1 Plant a turn, a +1/+1 counter on your whole team at −2, or life and cards as big as your lands at −7). The ultimates kill their own planeswalker, which is the rules rather than the card: nought loyalty is a state-based action. |
| Play two lands in one turn | **Explore** in Delta Bloom ({G}, sorcery) says "you may play an additional land this turn", and the table simply offers the land again: a land in hand that said **you have already played a land this turn** goes back to saying **playable**. The order does not matter — cast it before or after the turn's land and you still get two — and the permission ends with the turn, so an Explore cast with no land in hand is just a card. With Tatyova out each of those lands is also a card and a life, which is what the deck is for. Nothing else in the pool gives one, and the engine counts them per turn: a third land is refused with **you have already played 2 lands this turn**. |
| Block | **Declare blockers**, tap your creature, then tap the attacker it blocks. Only attackers it may legally block light up. |
| See who is attacking whom | Lines on the board: gold from each attacker to the player it is aimed at, dashed from each blocker to what it blocked. In a pod that is how you know an attack is yours to answer. |
| Work out who has been leaving you alone | In a pod, each opponent's strip also reads **spared you N**: the attacking power that player could legally have aimed at you this game and sent somewhere else. It is the half of the question a player cannot work out by watching — a seat that attacked somebody else looks exactly like a seat that could not attack you, and the engine is the only thing at the table that checked. A creature goaded away from you, held off by a "can't attack you", tapped or summoning-sick leaves nothing here, because none of them could have come at you. Read it beside the badge above: "hit you 12, spared you 5" is somebody coming at you and holding something back; "hit you 0, spared you 20" is somebody who has left you alone all game while they could have done otherwise. |
| Work out who has been hitting you | In a pod, each opponent's strip reads **hit you N** — all the damage that player has dealt you this game, combat and spells alike, from the first turn on. It is the question a four-player table asks every turn and nothing on the screen could answer: life totals are everybody's work added up, and the log tells you one event at a time. Damage that was *prevented* reads as nothing, because it never happened, and a swing your blockers ate reads as nothing either — what you see is what landed on you. A strip with no badge is the other half of the read: that is the player who has left you alone. Nothing here is enforced and nothing is judged; the table just remembers, which is the same line the deals draw. |
| Work out who the threat is | Every seat strip says `board N` — the total power of that seat's creatures — and `· M up` for how much of that power is untapped. The first number is what can kill you eventually; the second is what can kill you on their *next* turn, and what can stop you on yours. A **lethal** badge on an opponent's strip means their untapped power alone is at least your life and you have nothing untapped to block with. |
| Choose who to attack | The attack prompt lists every player and planeswalker you may send an attack at, and each player's button says their life, their untapped power, and how many of your creatures are already pointed at them — plus **lethal** when that swing would finish them with nothing able to block. Tap a player, then tap the creatures that go at them; tap a different player and the next creatures go there instead. |
| Send everything at one player | With two or more creatures declared, **All at ⟨name⟩** re-points the whole swing at whoever is selected. For the turn where somebody's life total drops and the plan changes. |
| Work out what happens when somebody is **knocked out** of a pod | Their whole side of the table **goes with them**, which is the rule rather than a tidy-up: a player who leaves the game takes every card they own out of it — the creatures on their battlefield, their hand, their library, their graveyard — and any spell of theirs still waiting on the stack stops existing (CR 800.4a). So the board gets smaller the moment a seat dies, and two things follow that matter while you are still playing. A permanent of theirs that was doing something to **you** stops: their Chalice of the Void no longer counters your one-drops, and their anthem stops pumping anything. And a creature of yours they had taken with a Journey to Nowhere **comes back to you**, because the thing holding it in exile has left. What does *not* happen is any of it hitting the graveyard on the way out, so nothing triggers off it. In a duel none of this applies: one player losing ends the game, so the final board stays on the screen for both of you to look at. |
| Keep a creature **alive** through removal, at a price | Five cards **regenerate**, and the price is the part worth knowing. Pay the cost and the creature gets a **shield**; the next time it would be destroyed the shield is spent instead, and three things happen together — it is **tapped**, its **damage is wiped**, and it is **taken out of combat**. That last one is the cost: a regenerated attacker deals no more damage this turn, and a regenerated blocker stops blocking, so the creature it was holding back gets through. Shields stack and keep until they are used, so paying twice survives two removal spells. What it does **not** beat: anything that *exiles* rather than destroys (Journey to Nowhere, Oblivion Ring), a **sacrifice** (which is not destruction, so a Village Rites eats the creature shield and all), **−1/−1 to nought toughness** (a creature with no toughness is not destroyed, it simply ceases), and **state-based legend and commander rules**. The cards: **Drudge Skeletons** ({1}{B} 1/1 in Rot Harvest, *{B}: Regenerate*) and **River Boa** ({1}{G} 2/1 islandwalk in Kindle Grove, *{G}: Regenerate*) are the cheap ones; **Blight Mamba** ({1}{G} 1/1 infect, *{G}: Regenerate*) and **Skithiryx, the Blight Dragon** ({3}{B}{B} 4/4 flying infect, *{B}{B}: Regenerate*, and *{B}: haste*) carry Blight Vector's win condition and are very hard to remove permanently; and **Golgari Charm** ({B}{G} instant) has *regenerate each creature you control* as one of its three modes, which is the answer to a sweeper rather than to one removal spell. |
| Get an **Aura** off your own creature, or work out why one fell off | An Aura stays on its creature until the creature leaves the battlefield or **stops being something the Aura may enchant**, and the second half is the one with plays in it (CR 704.5m). Two of them are in this pool. **Etched Champion** (Forge Alliance) has protection from every colour while you control three artifacts, and protection is the one targeting rule that also governs what an Aura may be attached to (CR 702.16e) — so playing your third artifact puts an opponent's Pacifism in their graveyard. And a **Mutavault** that was animated and enchanted sheds the Aura at end of turn, when it stops being a creature and goes back to being a land: the Pacifism answers it for one turn rather than for the game. What does **not** work is hexproof — a Blossoming Defense or a Dive Down protects the creature from the *next* removal spell and does nothing about the Aura already on it, because hexproof is about who may target it and not about what may be attached to it. The one Aura you *want* to lose its host this way is a **bestowed Boon Satyr**: it stops being an Aura and stands up as the 4/2 where it is (CR 702.103c), so animating and enchanting your own Mutavault is a way to get the body back on your side of the table. |
| Save a creature from something that is **going to** happen | A few things on the board are scheduled rather than on the stack — a **Thicket Basilisk** destroys what it fought at end of combat, a **dashed** creature goes back to your hand at the next end step — and the phase bar lists them under what is coming. The answer to all of them is the same, and it is the one people miss: **blink it**. A Cloudshift on your own blocker takes it out of combat and brings it straight back, and the thing that comes back is a **new object** (CR 400.7) — so the Basilisk's scheduled destroy has nothing left to point at, and your creature lives. The scheduled ability still happens, it just does nothing, which is why you will see it go by in the log. The same trick is why a Cloudshift answers a Pacifism on your creature, and why it does *not* keep a Giant Growth: whatever was done to the old object, good or bad, is done to an object that no longer exists. |
| Work out why your creature **got bigger on its own** | **Prowess**, on two cards in Arc Tempest: **Monastery Swiftspear** ({R} 1/2 haste) and **Stormchaser Mage** ({U}{R} 1/3 flying haste). Every **noncreature** spell you cast gives it +1/+1 until end of turn — so a Swiftspear that attacks and then gets a Lightning Bolt and a Shock behind it hits for three, and the board shows the current power and toughness rather than the printed one. You do nothing: it is not a trigger you answer, it resolves as part of the cast. Two things people get wrong at the table — it counts **your** spells only, not the whole table's, and it counts the *cast* rather than the resolution, so a **countered** spell still pumped it. It lasts **until end of turn**, so a creature that survived combat at 3/3 is a 1/1 again on their turn. |
| Cast a spell out of your graveyard | Three cards have **flashback**: Think Twice, Firebolt and Cackling Counterpart. Once one is in your graveyard, tap it there — it says **playable** like a card in hand — and it offers a second casting for its flashback cost, which replaces the printed one. It keeps its own timing (the Firebolt is still a sorcery), and it is **exiled** rather than buried afterwards, so there is no third casting. |
| Cast a spell with **convoke** | Two cards have it, both in Verdant Guard: Siege Wurm ({5}{G}{G}) and Conclave Tribunal ({3}{W}{W}). Each creature you tap as you cast it pays one generic mana or one of that creature's colour, so a seven-mana Wurm is castable off four lands and three creatures. The play says how many it will tap — **Cast Siege Wurm (convoking 3)** — and it taps none that your lands already cover, because a tapped creature cannot block. A creature that arrived this turn may still be tapped for it. |
| Cast a spell with **improvise** | Convoke one card type along, and the first mechanic in this engine that only an uploaded deck can bring: no built-in deck prints it, but 23 Commander-legal cards do (Foundry Assembler, Reverse Engineer, Whir of Invention and the rest). Each **artifact** you tap as you cast it pays **one generic mana and nothing else** — an artifact cannot pay a coloured pip however blue it is, so a {3}{R} Sweatworks Brawler still needs a red source and the artifacts cover the {3}. The play says how many it will tap — **Cast Foundry Assembler (improvising 3)** — and, as with convoke, it taps none your lands already cover and it spends a mana rock as mana rather than as a pip, because a Sol Ring tapped for the cost is a mana thrown away. |
| Cast a card **face down** | Eight cards have **morph**: Dirgur Nemesis, Zoetic Cavern and Willbender in Tidal Mind, Battering Craghorn and Zombie Cutthroat in Ashen Rite, Ainok Survivalist in Verdant Guard, and Master of Pearls and Hidden Dragonslayer in Skyward Writ. Each offers a second play — **Cast it face down ({3}, a 2/2)** — which is there even when you cannot afford the printed cost, and that is what the mechanic is for: a five-mana creature on turn three. Face down it is a 2/2 with no name and no abilities and nobody else can see which card it is. Tap it later → **Turn it face up**, pay the morph cost printed on it, and it is itself again — keeping its damage, its counters, whether it is tapped and how long it has been there, so one that has been down since last turn can attack the moment it is turned up. **Nobody can respond to that.** Turning a permanent face up uses no stack, so you can do it after blockers are declared: a 2/2 that becomes a 3/1 with first strike kills the creature blocking it and takes nothing back. Two of them have text on the back, which is what you hold them for: Ainok Survivalist destroys an opponent's artifact or enchantment when it is turned up, and Master of Pearls gives your creatures +2/+2 until end of turn — turn it up after blockers are declared and the attack they blocked correctly kills them instead. What they trigger goes on the stack and *can* be answered; the turning up cannot. Zoetic Cavern is the strange one — a *land* you may cast as a 2/2 instead of playing it, for the turn your hand has lands and nothing to do with them. Two of the seven do not cost mana the way the others do. **Zombie Cutthroat**'s morph cost is **pay 3 life** and no mana at all, so it turns up on a turn you spent everything — and at three life or less the table stops offering it, because a cost that would lose you the game is not a cost you may choose to pay. **Hidden Dragonslayer** has **megamorph**: same {3} face down, and turning it up for {2}{W} also puts a +1/+1 counter on it, so it comes up a 3/2 rather than a 2/1 — and its trigger destroys an opponent's creature with power 4 or greater, which is the card you were holding a 2/2 for. The counter goes on in the same breath as the turn-up: there is no window where it is face up and not yet bigger. |
| Cast **one half** of a split card | Two cards are **split cards**: **Fire // Ice** in Arc Tempest and **Wax // Wane** in Verdant Guard. One card, two spells, and you cast one of them — so the card shows up as **two** plays in your list, **Cast Fire** and **Cast Ice**, each with its own cost. There is no play that casts the card as itself, because there is no such spell. Fire is {1}{R} for two damage split between one or two things; Ice is {1}{U} to tap any permanent and draw a card; Wax is {G} for +2/+2 until end of turn; Wane is {W} to destroy an enchantment. Two things to know. On the stack it is **only** the half you cast, so a Counterspell aimed at your Fire is answering a red instant and nothing else, and "counter target creature spell" cannot touch either half. And in your graveyard afterwards it is the **whole card** again, mana value four for a Fire // Ice — which is what a Chalice of the Void set to two does *not* catch. If a half has nothing to point at, that half is simply not offered: a Wane with no enchantment on the table is not a play, and the other half still is. |
| Send a creature on an **adventure** first | Two cards are **adventurers**: **Merfolk Secretkeeper** in Hollow Tide and **Garenbrig Carver** in Delta Bloom. Each is a creature card with a spell printed on it, so it is offered twice — **Cast Garenbrig Carver** for {2}{G} as a 3/3, or **Cast Shield's Might** for {1}{G} to give a creature +2/+2 until end of turn. Cast the spell half and the card does not go to your graveyard: it goes to **exile**, and from then on your list offers **Cast Garenbrig Carver from exile (back from its adventure)** — the same creature, for its printed cost, whenever you can afford it. That is the whole point of the mechanic: one card, used twice, a turn or two apart. Merfolk Secretkeeper's half is **Venture Deeper**, {U} to mill four, and the creature is a one-mana 0/4 wall. Two things to know. The adventure half is **not** a creature spell, so an Essence Scatter cannot counter it — but it can counter the creature when it comes back. And an adventure that gets **countered** never went on an adventure: that card goes to the graveyard like any other countered spell, and there is nothing to cast later. |
| **Two-faced cards in a deck you paste** | Adventurers (Bonecrusher Giant, Brazen Borrower, Curious Pair), modal double-faced cards (Akoum Warrior, the Pathway lands, the Zendikar Rising spell-lands) and transforming cards (Delver of Secrets and about 380 more) used to arrive as blank cardboard when pasted. They are now built with both faces: an adventurer offers its creature and its adventure, a modal card offers its front and its back (a land back is played as your land drop), and a transforming card is cast as its front face and turns over when something tells it to. Paste the **front face's name** — "Akoum Warrior", not "Akoum Warrior // Akoum Teeth"; both work. A face whose text the table cannot read yet is badged like any other unread line. **Many transforming cards still need you to turn them over by hand**: the classic werewolves, cards that pay or activate to transform, and "transforms into" triggers now turn over on their own (see the next row), but day/night, disturb, Sagas that come back transformed and most other conditions do not yet. **Not automatic:** battles (Invasion of …), split cards, flip, meld and prepare cards — those still arrive as cardboard. |
| Play a spell as a **land** instead | Two cards have a land on the back: **Hagra Mauling // Hagra Broodpit** in Ashen Rite and **Vastwood Fortification // Vastwood Thicket** in Blight Vector. The card in your hand is the spell — a four-mana instant ({2}{B}{B}) that destroys a creature, and **{1} less while an opponent controls no basic lands**, which the play shows as a cost change with its reason; a two-mana instant that puts a +1/+1 counter on one — and beside its cast your list also offers **Play Hagra Broodpit (the back of Hagra Mauling)**, which is a land drop rather than a spell. It comes in **tapped**: that is the printed price of never drawing a dead card, and it is why the engine's own opponent plays a basic first and keeps this one in hand until there is nothing better. Two things to know. The back face is a land *drop*, so it is one per turn like any other land, and playing it means not playing a Swamp this turn. And the card is still the **spell** everywhere else — in your hand, in your graveyard, and to anything that reads what a card costs — so a Chalice of the Void set to two does not catch a Hagra Mauling, and a Hagra Broodpit that gets destroyed goes to the graveyard as Hagra Mauling. Measured over 660 games: the Mauling was cast as removal 30 times and played as a land 30 times, and **every one of those 30 land drops was made with no other land in hand.** |
| Use a card whose text has an **if** in it | Three cards in Forge Alliance read the board rather than just doing a thing. **Chrome Steed** is a 2/2 that is a **4/4 while you control three or more artifacts** — and the deck has twelve, counting the Steed itself. **Etched Champion** is a 1/1 with **protection from every colour** on the same condition, which in this pool means no removal spell can be pointed at it, nothing coloured can block it and nothing coloured can damage it. Both turn on and off with no announcement: play a third artifact and the board shows the new numbers, lose one and it shows the old ones. There is nothing to respond to, because nothing happened — it is what the card has always said. **Galvanic Blast** is the one that is different: two damage, or **four** if you control three artifacts **when it resolves**. Answer one of those artifacts while the Blast is on the stack and it deals two, which is the play worth knowing on both sides of the table. Measured over 660 games: Chrome Steed is a 4/4 on 56% of the turns it is in play, and the Blast deals four on 21% of its casts. |
| Drive a **Vehicle** | Three cards are Vehicles: Sky Skiff and Renegade Freighter in Forge Alliance, Consulate Dreadnought in Rot Harvest. A Vehicle is an artifact and **not a creature at all** until it is crewed — it cannot attack, cannot block, and a sweeper that kills every creature leaves it sitting there, which is why its printed body is far above its cost. Tap it → **Crew N**, and the table taps enough of your own untapped creatures to reach N power and tells you how many before you press it (**Crew 2 (tapping 2)**). It picks your smallest creatures, because the big one is the one you want left standing. A creature that arrived this turn can still crew. The Vehicle is a creature until end of turn, and then an artifact again, still on the battlefield. Crewing *is* an activated ability, so unlike turning a morph face up it can be answered — and the creatures are tapped as the cost, so an answer leaves them sideways and the Vehicle inert. The board says **not crewed** on one that nobody is driving. |
| Use **Walking Ballista** | Cast it and pick the number: `{X}{X}` again, so X=2 costs four mana and it arrives as a 2/2. **{4}** puts another counter on it, and **removing a counter** shoots 1 damage at any target — a creature, a player or a planeswalker. The counter is the *cost*, so it comes off before the damage resolves: firing the last one makes it a 0/0 that dies on the spot, and the damage still happens. With no counters left the shoot option is simply not offered. |
| Use **Hangarback Walker** | Same `{X}{X}` arrival, and **{1}, {T}** grows it — so it cannot grow and attack in the same turn, which is the card. When it dies you get a 1/1 flying Thopter for **each counter it had**, counted from what was on it when it died rather than from the empty card in the graveyard. |
| Use **Chalice of the Void** | Cast it and pick the number. `{X}{X}` is that number paid **twice**, so X=1 costs two mana and X=2 costs four — the table only offers an X you can actually pay for. It enters with that many charge counters, and from then on **any** spell whose mana value matches is countered as it is cast, including yours. It is not a target and nothing chooses: a spell that matches is countered, a spell that does not puts nothing on the stack at all. Take the counters off it and it stops matching, which is the printed answer to one. |
| Use **Toxic Deluge** | {2}{B} in Hollow Tide: *As an additional cost to cast this spell, pay X life. All creatures get -X/-X until end of turn.* **X is chosen as you cast it**, like any other X: tap the card, and the table asks "choose X" with a row of numbers. It opens on the number the card itself rates best for the board — the smallest X that kills more of theirs than of yours — and every number up to one less than your life total is a tap away. The life is a **cost**: it is paid as the spell goes on the stack, the stack shows `Toxic Deluge (X=3)` so an opponent can see how big it is before answering, and **a countered Deluge still cost you the life.** Every creature on the table gets -X/-X — **yours too**, which is the card and the reason the number is worth thinking about. Until D579 this card asked for its number as it resolved, which was kinder than the printed card; it now does what it prints. The one thing to know about the turn *after* it resolves: **a creature cast once the Deluge has resolved arrives at its printed size.** The −X/−X reaches the creatures that were on the battlefield when the spell resolved and nothing that turns up later (CR 611.2c), so a 1/1 played into a −2/−2 board is a live 1/1 rather than a dead one. And the thing to know when you are on the other side of it: **a big enough Deluge goes through indestructible and through a regeneration shield.** Both of those replace a creature being *destroyed*, and a creature whose toughness is 0 or less is not destroyed — it is put into its graveyard with nothing to replace (CR 704.5a). So a Darksteel Plate saves your 2/1 from any amount of damage and not from -1/-1, and paying {B} for a shield on a Drudge Skeletons buys nothing against it. |
| Split a **Fireball** | {X}{R}, one each in Ember Rush, Forge Alliance and Arc Tempest: *This spell costs {1} more to cast for each target beyond the first. Fireball deals X damage divided evenly, rounded down, among any number of targets.* Choose X, then tap as many targets as you like — players, creatures, planeswalkers — and press **Cast** when you have them; one target is the usual answer and takes all of X. Each target after the first costs {1} more, so the table will not take a target your mana cannot cover: at the largest X you can pay it takes one, and each mana you leave off X buys one more. The split is arithmetic, not a choice: five damage at two targets is two each and the fifth point is lost. |
| Use **Twincast** | {2}{U}{U} in Arc Tempest: copy any instant or sorcery on the stack, yours or theirs, and **you may point the copy somewhere else**. Cast it while the spell you want to copy is still waiting — your own Fireball on the turn the game ends, or their removal spell on the way to one of your creatures. The copy appears *above* the original, so it resolves first, and the table then asks "Point the copy somewhere else?" with one button per legal target and **Leave it** for keeping what the original chose. Three things follow from the rules and all three are worth knowing at the table. The copy is **not cast**, so a Guttersnipe or a Young Pyromancer across the table does not fire for it (CR 707.10). The copy is **not a card**: it does nothing on the way out and there is no second card in any graveyard afterwards. And the copy **can be countered** like any other spell, which is the answer the other player still has. A spell with two targets, or with damage divided among them, is copied exactly as it was aimed — the question is only asked when there is a single target to move. |
| Make your spells cheaper, or theirs dearer | Two permanents change what spells **cost**, which is a thing the table does to cards still in your hand. **Goblin Electromancer** ({U}{R} 2/2 in Arc Tempest): every instant and sorcery *you* cast costs {1} less. **Thalia, Guardian of Thraben** ({1}{W} 2/1 first strike in Skyward Writ): every noncreature spell costs {1} more — yours as well as theirs, which is the card. Three things follow from the rules. Only the **generic** part moves (CR 601.2f): an Electromancer leaves Counterspell at {U}{U} and Lightning Bolt at {R}, and takes Arc Lightning from {2}{R} to {1}{R}. A reduction stops at nought and never eats a coloured symbol or hands mana back. And the two cancel out when both are on the table: a {1}{R} spell with a Thalia and an Electromancer costs exactly {1}{R}. The card's printed cost never changes — the play sheet shows it with **−{1}** or **+{1}** beside it, so what you are paying and what the card says are both on the screen. |
| Get a creature past a blocker | Four ways, now that the pool has two more. **Flying** (and **reach** to block it) and **menace** have been here since combat was written. **Tormented Soul** ({B} 1/1 in Ashen Rite) **can't be blocked** at all — and can't block either, which is what pays for it. **River Boa** ({1}{G} 2/1 in Verdant Guard) has **islandwalk**: it cannot be blocked while the player it is attacking controls an Island, which is five of the eleven decks and nobody else. Landwalk is the one piece of evasion that is not a fact about the creature — it is a fact about the *other* player's lands at the moment blockers are declared, so the same Boa is unblockable in one combat and an ordinary 2/1 in the next. The table refuses a block it would not take and says why in the card's words. One more thing worth knowing: if the only creature attacking you cannot be blocked, you are not asked to block at all — a question with one answer is not asked. **Two more kinds of evasion read the pair of creatures rather than one** (D551), which is why they arrived later than the rest. **Intimidate** can be blocked only by artifact creatures and by creatures that **share a colour with it** — so a black intimidator walks past a white wall and is stopped by any black creature or by any artifact creature, and a **colourless** one is stopped by artifact creatures alone, because colourless shares a colour with nothing. **Skulk** can't be blocked by creatures with **greater power** than its own, so a 1/1 skulker is stopped by another 1/1 and by nothing bigger — and it stops being evasive the moment somebody shrinks it or you pump it past their blockers. Three cards print skulk's rule in their own words instead of the keyword; the table refuses the block either way and says why in the card's language. |
| Attack with **flanking** | Another mechanic only an uploaded deck brings — no built-in deck prints it, 27 Commander-legal cards do (Benalish Cavalry, Shadow Rider, Knight of Sursi and the rest). Every creature **without flanking** that blocks a flanker gets -1/-1 until end of turn, applied the moment blockers are declared: a 2/2 that would have traded becomes a 1/1 that just dies, and a 1/1 blocker is gone before any damage is dealt. A blocker with flanking of its own takes nothing, three blockers take -1/-1 each, and a flanker that *blocks* gives no penalty — the keyword only works on the attack. One difference from paper: the penalty is part of the block declaration rather than a trigger on the stack, so there is no moment to respond between the block and the shrink. Granted flanking (Jabari's Banner, Agility) counts in both directions. |
| Hit with **toxic** | The third mechanic only an uploaded deck brings: 40 Commander-legal cards print `Toxic N` (Branchblight Stalker, Pestilent Syphoner, Tyrranax Atrocity and the rest). A player dealt **combat damage** by the creature also gets N poison counters — on top of the damage, not instead of it, which is the difference from infect: a 3-power Toxic 2 creature that connects takes three life *and* gives two poison. The counters follow the hit, not the attack: blocked, prevented by a Fog, or dealing zero damage (a 0/2 Phyrexian Ornithopter) all give nothing. They arrive with the damage rather than as a trigger, so the tenth counter ends the game the moment the hit lands. Fixed alongside it: a creature whose damage is *poison* — infect, printed or handed out by Tainted Strike — now counts as having dealt combat damage, so its own "whenever this deals combat damage to a player" ability fires as it should. |
| **Mentor**, **afterlife** and **rampage** | Three more keywords that uploaded decks bring and the engine now reads off the card. **Mentor** (18 cards): whenever the creature attacks, put a +1/+1 counter on target attacking creature with *lesser* power — equal power is not a target, and attacking alone does nothing. It is the same ability Sunhome Stalwart has always had in Forge Alliance. **Afterlife N** (11 cards): when the creature dies, you get N 1/1 **white and black** Spirit tokens with flying — two-coloured, so a "nonblack" removal spell cannot touch them, unlike the white Spirit a Doomed Traveler leaves. **Rampage N** (9 cards): when the creature becomes blocked it gets +N/+N until end of turn for each blocker *beyond the first*, so one blocker is nothing and three blockers against Rampage 3 is +6/+6. |
| Cast a creature with **bloodthirst** | 21 Commander-legal cards print `Bloodthirst N` (Bloodrage Vampire, Ghor-Clan Savage, Carnage Wurm and the rest). If **an opponent was dealt damage this turn**, the creature enters with N +1/+1 counters — so attack or burn first and cast it in your second main phase. Three things the wording decides: it has to be an *opponent* (a City of Brass pinging you does nothing), it has to be *damage* (a drain that makes them lose life is not damage, while an infect hit that gives poison is), and it has to be *this turn*. N comes from the card, not from how much damage it was. |
| **Fabricate**, **riot** and **unleash** | Three keywords that ask you something as the creature arrives; 43 Commander-legal cards print one of them. **Fabricate N** (Glint-Sleeve Artisan, Weaponcraft Enthusiast): a trigger once it is on the battlefield — put N +1/+1 counters on it, or create N 1/1 colourless Servo artifact creatures. All of one or all of the other, and if the creature is killed in response you get the Servos whatever you picked. **Riot** (Zhur-Taa Goblin, Rampaging Rendhorn): asked while the spell is resolving, so nobody can respond — a +1/+1 counter, or haste that it keeps. **Unleash** (Rakdos Cackler, Gore-House Chainwalker): the same moment, a +1/+1 counter or nothing; it **can't block while it has a +1/+1 counter on it**, from any source, and can again if the counter goes. In all three the first button is the counter. |
| Reanimate or blink a creature that **enters with counters** | It gets them. Modular (Arcbound Worker), vanishing (Calciderm), fading (Blastoderm), bloodthirst and every "enters with N counters" line apply however the creature reaches the battlefield — cast, returned by Zombify, put back by Cloudshift, or moved by hand at an automated table. A blinked creature comes back with the printed number, not the number it left with. Two exceptions, both by the rules or by a stated limit: an **X** is only the X you cast it for, so a reanimated Endless One has none and dies; and **riot** and **unleash** ask their question only of a creature you cast. |
| Hold a creature down, or draw off one that gets through | Two cards in Tidal Mind that only exist because combat now tells a script what happened in it. **Wall of Frost** ({1}{U}{U} 0/7 defender): whenever it blocks a creature, that creature **doesn't untap during its controller's next untap step** — so the turn it buys is two turns, not one. Attacking already tapped the creature, and it stays that way through its own untap step; the board shows **won't untap** on it, which is worth looking for before you plan a block around a creature that will not be there to make it. It holds down whatever it blocked, never a second attacker, and two Walls blocking the same creature do not hold it for two turns. **Ophidian** ({2}{U} 1/3): whenever it attacks and **isn't blocked**, you may draw a card — and if you do, it **assigns no combat damage this turn**. It stays an attacking creature; it simply deals nothing. The table asks after blockers are declared, which is the first moment anybody knows the answer: **Yes** takes the card, **No** keeps the one point of damage. Almost always take the card. The exception is the turn one damage wins the game, which is the only reason the card asks. |
| Make something happen **later** | Two cards schedule something instead of doing it now, and the table shows it: under the stack there is a **later** row with the step it is waiting for. **Thicket Basilisk** ({3}{G}{G} 2/4 in Delta Bloom) destroys whatever it blocks or whatever blocks it, **unless that creature is a Wall** — **at end of combat**, not at once, so the creature still deals its combat damage first and a 2/4 that survives it wins the exchange anyway. It is a deterrent more than a removal spell: nothing on the ground attacks into it twice. **Flickerwisp** ({1}{W}{W} 3/1 flying in Skyward Writ) exiles **another** target permanent on arrival and gives it back at the beginning of the next end step, under its owner's control. Three things it is good for: taking a blocker out of one combat, resetting an opponent's Journey to Nowhere so the creature under it comes straight back, and re-using one of your own arrival triggers. Killing the Wisp does **not** keep the card in exile — once the delay is scheduled it no longer belongs to the Wisp (CR 603.7d), which is the opposite of how a Journey works. |
| Take, keep and lose the **crown** | Two cards make you the **monarch** (CR 720): **Palace Sentinels** ({3}{W} 2/4 in Dawn Tithe) and **Thorn of the Black Rose** ({3}{B} 1/3 deathtouch in Tidal Mind). Whoever holds it draws an extra card at the beginning of **their own** end step — not anybody else's — and the seat strip shows **monarch** beside their name, for everybody. The catch is the other half of the rule: **any creature that deals you combat damage takes the crown**, so it goes to whoever can get through, and an unblockable creature takes it back every turn. Damage that never landed — a Fog, a Healing Salve's shield, a blocker that ate it — steals nothing. Over 660 games the crown changed hands 142 times and drew 74 cards, which is the honest summary of what it is in a duel: less a card engine than a reason to attack. While the engine is running the crown is the engine's to move; on a tabletop it is still a thing somebody presses, like everything else there. The computer plays the rule too: in a pod it sends its attacks at whoever holds the crown before whoever is closest to dying. |
| Win without dealing any damage to anybody's life total | **Blight Vector** does it with **poison**. Eighteen of its cards have **infect**, and infect changes what the damage becomes: a player takes that many **poison counters** instead of losing life, and a creature takes that many **`-1/-1` counters** instead of marked damage. **Ten poison eliminates a player** (CR 704.5c) whatever their life total says, and the seat strip shows a **poison** count as soon as anybody has one. Two things are worth knowing at the table. The counters on creatures are **permanent** — marked damage is wiped at the end of every turn and a counter never is — so blocking a 1/1 with infect costs your 3/3 a point of size for the rest of the game, which is why the deck's creatures are all 1/1s and why nobody wants to block them. And **Tainted Strike** ({B}, instant) puts infect on *any* creature until end of turn, including one of yours that is already huge and, in a pod, somebody else's: ten poison arrives a lot faster on a 5/5 than on an Elf. |
| Play a **Saga** | Two cards are Sagas: The Birth of Meletis in Skyward Writ and The Eldest Reborn in Hollow Tide. A Saga is an enchantment that reads itself out over three turns. It arrives with one lore counter and **chapter I happens immediately** — you do not wait a turn for it — and it gets another counter at the start of each of your own main phases, never on anybody else's turn. Each chapter goes on the stack like any other trigger, so an opponent can answer the chapter even though they cannot stop the counter. Once the last chapter has resolved the Saga is sacrificed and goes to your graveyard; the card shows **lore** counters so you can see which chapter is next. **The Birth of Meletis** finds a basic Plains for your **hand** (I), makes a 0/4 colorless artifact Wall with defender (II), then gains you 2 life (III). **The Eldest Reborn** makes each opponent sacrifice a creature **or planeswalker** of their choice (I), then discard a card (II), then puts a creature or planeswalker card from **any** graveyard onto the battlefield under your control (III). Nothing can be killed in response to a Saga except the Saga: a creature removal spell does not touch it, and in this pool only three cards destroy an enchantment. |
| **Foretell** a card | Two cards have it: **Behold the Multiverse** in Arc Tempest and **Saw It Coming** in both Arc Tempest and Tidal Mind. On your own turn, tap the card in hand → **Foretell** and pay {2}; the card goes into exile **face down**, and nobody else can see what it is — only that there is a card there. From your next turn onwards it is a play again, out of exile, for the smaller cost printed on it (**{1}{U}** on both). You cannot cast it on the turn you foretold it. The point is that it splits a four-mana spell across two turns, so you can hold up a counterspell without holding up the mana — which is the hardest thing in this pool to do and the one thing the computer genuinely cannot. Foretelling cannot be answered: no stack, nothing to respond to. |
| **Escape** a creature out of your graveyard | Two cards escape, and they are different kinds of card. **Phoenix of Ash** in Arc Tempest is a 2/2 flier with haste for {1}{R}{R} that pumps itself (`{2}{R}`: +2/+0) and comes back a 3/3, because it *escapes with a +1/+1 counter on it*. The line under it reads *Escape—{2}{R}{R}, Exile three other cards from your graveyard.* Once it has died, the card in your graveyard says **playable**: tap it and the table offers "Cast Phoenix of Ash from your graveyard (escape {2}{R}{R}, exiling 3)". Both halves of that are the cost. The three cards go the moment you cast it, before anybody can answer, and which three is the engine's choice — it spends the cards nothing else in your deck can use first, so a Think Twice down there is the last thing to go. **It is not flashback:** a Phoenix that escaped is an ordinary creature, so when it dies it is in the graveyard again, and it can escape again for three more cards. The graveyard is the limit, not the card. You need three *other* cards in there — three cards counting the Phoenix is not enough, and then the play is simply not offered. **Woe Strider** in Ashen Rite is the other kind: a {2}{B} 3/2 that arrives with a 0/1 Goat and has `{0}: Sacrifice another creature. Scry 1.` — a free sacrifice outlet for a deck with eight cards that read a creature dying, and one the opponent cannot answer by killing it, because it escapes for {3}{B}{B} and four other cards, as a 5/4 (it *escapes with two +1/+1 counters*), and arrives with a *new* Goat. It cannot eat itself: "another" is part of the cost, so the table never offers it. |
| Cast a seven-mana spell for one | Two cards have **delve**, both in Hollow Tide: **Gurmag Angler** (a {6}{B} 5/5) and **Treasure Cruise** ({7}{U}, draw three cards). Each card you exile from your own graveyard pays for {1} of the cost, so the Angler is a seven-mana creature on turn three and a one-mana creature once your graveyard is six deep. You do not choose the number: the table works out the fewest cards that make the spell payable and says so on the play — "Cast Gurmag Angler (delving 3)" — because your graveyard is also what your Think Twice and your Phoenix are waiting for, and spending it to save mana you were not going to use is the way to lose a long game. Delve only ever pays **generic** mana: seven Islands and a full graveyard still cannot cast the Angler, because nothing turns a card into a {B}. |
| Buy a creature back out of your graveyard for **one turn** | Two cards have **unearth**, and it is not a cast — which is the thing worth knowing at the table. **Dregscape Zombie** ({1}{B} 2/1 in Ashen Rite) reads *Unearth {B}*, and **Hellspark Elemental** ({1}{R} 3/1 trample haste in Kindle Grove) reads *Unearth {1}{R}*. In your own main phase, tap the card in your graveyard and the creature walks straight onto the battlefield with **haste**: nothing goes on the stack, so nobody can counter it and nothing that watches for spells being cast sees it. Then it is **exiled at the beginning of the end step**, so what you bought is one attack. In Ashen Rite that is the whole point: the Zombie attacks, and then a Vampire Aristocrat eats it before the exile and three Blood Artists drain for it — two mana for the body and one to buy it back. The *“or if it would leave the battlefield”* half is enforced too, which matters at the table: an unearthed creature that **dies** this turn is exiled instead of going to the graveyard, so you cannot buy the same body twice. The clause covers **any** way it would leave, not only dying, so an unearthed creature that an opponent Unsummons is exiled rather than handed back — which was a real gap once and is now closed.
| Have a creature **again**, as a Zombie copy of it | Four cards in **Dawn Tithe** can be spent out of your graveyard for a token copy of themselves. **Embalm** gives a white Zombie with no mana cost — **Sacred Cat** ({W} 1/1 lifelink, *Embalm {W}*) and **Angel of Sanctions** ({3}{W}{W} 3/4 flying, *Embalm {5}{W}*). **Eternalize** gives a **black Zombie 4/4** — **Adorned Pouncer** ({1}{W} 1/1 double strike, *Eternalize {3}{W}{W}*) and **Sunscourge Champion** ({2}{W} 2/3, *Eternalize—{2}{W}{W}, Discard a card*). The Champion's eternalize costs a **card from your hand** as well as the mana: tap it in your graveyard and the table asks which card to discard, and it is not offered while your hand is empty. Tap the card in your graveyard in your own main phase: it is **exiled as the cost**, so each card buys exactly one token and you cannot do it twice, and nothing goes on the stack to be countered. The token is a **copy**, which is the part worth knowing at the table — it keeps the card's abilities, so the Angel's token may exile another nonland permanent an opponent controls when it arrives (the table asks, as it does for the card itself) and hands it back when the token dies, and the Champion gains you life **equal to its power** each time — two as the printed 2/3, four as the 4/4 token. What changes is only what the keyword says: the colour, the Zombie type, no mana cost, and for eternalize the printed 4/4. A token that leaves the battlefield ceases to exist, so there is no third use.
| Cast a **second spell for free** off the top of your library | **Bloodbraid Elf** ({2}{R}{G} 3/2 haste in Kindle Grove) has **cascade**, and the table walks you through it: when you cast the Elf, cards come off the top of your library into **exile, face up**, until one of them is a **nonland card that costs less than four** — and then the bar says *"Bloodbraid Elf cascades into Lightning Bolt: you may cast it without paying its mana cost"*. The card is in **your exile** row with the playable badge on it: tap it and you cast it for nothing, choosing its targets and modes exactly as you would from hand. It can be countered, it rings every "whenever a player casts" trigger on the table, and the stack says **(free)** so your opponent can see it cost you nothing. **Decline** is the other answer, and it is the right one when what came up has no good target. Either way, everything exiled goes to the **bottom of your library in a random order** — that is what the keyword costs you, and it is why a cascade that walks past two lands is a worse library as well as a free spell. Two things the printed card does that this one does not reach: an **X** in the free spell's cost is nought (which is the real rule, CR 107.3b), and a *land* is never the hit however cheap it is. Measured: 20 cascades in 144 games, 1.95 cards off the library each, and the commonest hit a Llanowar Elves. |
| Cast one spell and get **several** | **Grapeshot** ({1}{R} sorcery in Arc Tempest) has **storm**: when you cast it, it is copied once for every spell cast before it this turn — by *anybody*, so an opponent's instant in your main phase counts too. One damage becomes four on the fourth spell of a turn, and the copies resolve before the original, each hitting the same target the original chose (which is the rule: the printed card lets you re-aim the copies and this engine does not offer it). The count is taken **as you cast it**, so an opponent answering it in the window afterwards does not hand you another copy. In practice this is a card for you rather than for the computer: measured over 848 turns of real games, 42% of turns hold no spell at all and only 3% reach three — and every Grapeshot the computer cast was the first spell of its turn, for one damage. Build a turn around it and it is a different card. |
| Throw a card away and **cast it instead** | **Fiery Temper** ({1}{R}{R} sorcery in Ashen Rite) has **madness {R}**. Discard it — to **Faithless Looting**, or at cleanup when you are over seven cards — and it does not go to your graveyard: it goes to **exile face up**, and the table stops to offer it to you for **{R}**, right then, whatever the step and whatever is on the stack. Three damage for one mana is the best rate in the pool, and the catch is the mana: if {R} is not available at the moment of the discard the engine does not even ask, and the card is simply discarded (it says so in the log rather than silently). Decline and it goes to the graveyard it was heading for. The computer opponent plays this badly and knows it: it will give the Temper up first when it has the mana spare, and in measured games it never once did — it spends its mana before it discards. |
| Buy **half a card** for half the mana | **Mulldrifter** ({4}{U} 2/2 flier in Tidal Mind) has **evoke {2}{U}**. The table offers it to you twice from the same hand: cast it for five and you draw two cards and keep a 2/2 flier, or cast it for three and you draw two cards and the Mulldrifter **sacrifices itself the moment it arrives**. The draw happens first either way — both abilities go on the stack together and the sacrifice sits underneath — so the cheap half is a Divination that costs you nothing but the body. The row says which is which: *"Cast Mulldrifter for its evoke cost ({2}{U}, sacrificed as it arrives)"*, and the stack says **(evoked)** so your opponent can see, before they spend a counterspell, that the creature is already on its way to the graveyard. The cheap cast is offered even on a turn you could not pay the printed five, which is the turn the card is really for. |
| Attack **now** and keep the card | **Mardu Scout** ({R}{R} 3/1 in Kindle Grove) has **dash {1}{R}**. Cast it for its dash cost instead — the same two mana on this card, but only one of them has to be red — and it arrives with haste, attacks the turn it lands, and goes back to your hand at the beginning of the end step — so it is the same card again next turn, for as long as the game lasts. Nothing can answer it on your opponent's turn, because it is not there: a removal spell has nothing to hit and a blocker has nothing to trade with. What you give up is the board — it never blocks, and it is never the creature you win with — which is what the printed {1}{R} is for when the game has stalled and a 3/1 blocker matters more than three damage. The row says which is which, and the stack says **(dashed)**. It sits beside the **Hellspark Elemental** in the same deck on purpose: both are three damage that does not stay, and the Hellspark pays for its second go with {1}{R} out of the graveyard where the Scout pays {R} out of your hand, every turn. |
| Cast a creature **as an Aura**, and get the creature back later | **Boon Satyr** ({1}{G}{G} 4/2 with flash in Verdant Guard) has **bestow {3}{G}{G}**. Cast it for three and it is a 4/2 you can play at the end of their turn; cast it for five and it is not a creature at all — it is an Aura on one of your creatures giving it **+4/+2**, and the moment that creature dies the Satyr **stands up as the 4/2** instead of going to the graveyard with it. That is the whole card: a pump spell that cannot be two-for-oned. While it is an Aura it cannot be hit by anything that answers creatures — a Day of Judgment sweeps the board and leaves it alone, and on the stack a "counter target creature spell" cannot be pointed at it, because a bestowed spell is an **Aura spell** and the stack says **(bestowed)** so both players can see it. The row asks you to pick the creature to enchant before it is cast, and it is only offered when you have one. |
| Buy the **second half of an attack** for one mana | **Skewer the Critics** ({2}{R} sorcery in Ashen Rite, three damage to any target) has **spectacle {R}**, and it is the only cheap cast in the pool you have to **earn**: the row appears on the card in your hand only once an opponent has lost life this turn — a creature got through, a Murderous Redcap arrived, a Blood Artist drained them — and until then the card simply costs three. So the row comes and goes mid-turn, and it says why it is there: *"Cast Skewer the Critics for its spectacle cost ({R}, because an opponent has lost life this turn)"*. Your own life does not count, and neither does poison: an infect hit replaces the damage with poison counters, so nobody lost any life and the row stays away. The stack says **(spectacle)**, which tells your opponent something about the turn as well as about the spell — three damage for one mana after an attack is the half of the turn they may not be able to race. Attack first, then look at your hand: that is the whole card. |
| Pay more and hit **everything** | **Mizzium Mortars** ({1}{R} sorcery in Ember Rush) has **overload {3}{R}{R}{R}**. For two mana it deals four damage to one creature you don't control — the removal a burn deck never had for a 4/4 blocker. For six it deals four damage to **every** creature you don't control, and yours are untouched. The row appears as soon as you can pay for it and says which it is: *"Cast Mizzium Mortars for its overload cost ({3}{R}{R}{R}, each instead of one)"*. The part worth knowing at the table is that the overloaded spell **targets nothing at all**: a ward costs nobody anything, a Willbender has nothing to bend, a protection trick or a Dive Down saves nothing, and the spell cannot fizzle. The only answer to it is a counterspell. It is four damage rather than "destroy", so a Wall of Frost shrugs it off — and the stack says **(overloaded)**, so the player holding the Counterspell knows which of the two they are looking at. |
| Save something up and spend it later | Four cards in Kindle Grove run on **energy**, which is not mana: it is a counter on *you*, it is never emptied between turns, and the table shows it beside your life as soon as you have any. **Aether Hub** arrives with one and taps for colourless, or for any colour by spending it. **Longtusk Cub** ({1}{G} 2/2) gives you two every time it connects, and two of them put a +1/+1 counter on it, so a Cub nobody blocks grows every turn on its own. **Bristling Hydra** ({2}{G}{G} 4/3) arrives with three, and three of them make it bigger **and give it hexproof until end of turn** — the one answer in this deck to a removal spell already on the stack. And **Harnessed Lightning** ({1}{R}) gives you three and then asks how much to spend: that much damage to a creature, so it is three damage on an empty pool and more when you have been saving. Every seat's energy is public, which matters at the table: somebody sitting on six of it is somebody whose Hydra you cannot kill. |
| Make a creature **permanently** bigger | Two cards grow once and stay grown, and the difference between them is one word of placement. **Fleecemane Lion** ({G}{W} 3/3 in Verdant Guard) has *monstrosity 1* for {3}{G}{W}: press it and the Lion takes a +1/+1 counter — which never wears off, unlike every other pump in the pool — and *while it is monstrous it has hexproof and indestructible*, which in this card pool means nothing left can answer it. The ability then **disappears**: "activate only if it isn't monstrous" is a restriction on the ability, so the table stops offering a button that would do nothing. **Aeromunculus** ({1}{G}{U} 2/3 flier in Delta Bloom) has *adapt 1* for {2}{G}{U}, which is the same growth with the condition written inside the effect instead — so the table **keeps** offering it, and paying a second time is legal and buys nothing. That is the printed card rather than a bug, and the computer opponent knows not to do it.
| Play a creature that **comes back by itself** | Three cards do it, and they are two keywords printed almost identically. **Undying** is on **Butcher Ghoul** ({1}{B} 1/1 in Blight Vector) and **Young Wolf** ({G} 1/1 in Rot Harvest): when the creature dies, *if it had no +1/+1 counter on it*, it comes straight back with one — so a 1/1 blocks, dies, and is a 2/2 on the battlefield again before anybody has priority. Kill it a second time and it stays dead, because the counter it is carrying is the same counter the ability asks about. **Persist** is the mirror: **Murderous Redcap** ({2}{B/R}{B/R} 1/1 in Ashen Rite — both coloured symbols are **hybrid**, so four Swamps cast it and so do four Mountains) deals damage equal to its power as it enters, dies, comes back with a −​1/−​1 counter — which makes it a 0/0 — deals nothing on the way in, and goes to the graveyard again on its own. The thing worth knowing at the table is that these creatures **really die**: a Blood Artist drains for them, a sacrifice outlet gets its value, and a Village Rites draws its two cards. Undying is not protection; it is a second body, and the first one is spent.
| Cast a card **the moment you draw it**, for one mana | Two cards have **miracle**: **Terminus** ({4}{W}{W} sorcery in Skyward Writ, miracle {W}) and **Thunderous Wrath** ({4}{R}{R} instant in Arc Tempest, miracle {R}). The offer appears in your draw step and **only for the first card you drew that turn**, so a Terminus drawn off a cantrip later in the turn is a five-mana sorcery again. Decline it and the card stays in your hand at its printed cost — the window does not come back. |
| Cast the same spell **twice, a turn apart** | Two cards have **rebound**: **Distortion Strike** ({U} sorcery in Tidal Mind) and **Staggershock** ({2}{R} instant in Arc Tempest). Cast from your hand, the card is exiled as it resolves instead of going to your graveyard, and your next upkeep offers the cast again for free. Only from your hand: a Staggershock cast *off* the rebound does not rebound a third time. |
| Trade a draw for a **card out of your graveyard** | Two cards have **dredge 3**: **Darkblast** ({B} instant in Blight Vector) and **Shambling Shell** ({1}{B}{G} 3/1 in Rot Harvest). Whenever you would draw, the table offers the dredge instead — mill three of your own cards and take the dredger back to your hand. It replaces the draw rather than adding to it, so the cost is this turn's card and three off the top of your library. |
| Pay one cost **several times over** | Two cards have **replicate**: **Pyromatics** ({1}{R} instant in Arc Tempest) and **Train of Thought** ({1}{U} sorcery in Hollow Tide). Each copy you want is the replicate cost again, and the table lists the prices it can actually afford as separate plays — so with six mana a Pyromatics ({1}{R}, replicate {1}{R}) offers one, two and three copies and charges for the one you tap. |
| Drain them **every time you cast a spell** | Two creatures have **extort**: **Basilica Guards** ({2}{W} 1/4 defender in Skyward Writ) and **Basilica Screecher** ({1}{B} 1/2 flier in Hollow Tide). Every spell you cast asks whether you want to pay {W/B} — one of either colour — and each payment costs each opponent a life and gives you one. It is asked **while the trigger resolves**, so the mana has to still be there after the spell it followed. |
| Pay for a spell **now** and cast it later | Two cards have **suspend**, both in Kindle Grove: **Rift Bolt** (suspend 1—{R}) and **Search for Tomorrow** (suspend 2—{G}). Pay the small cost on turn one and the card waits in exile with time counters on it; one comes off each of your upkeeps, and when the last one goes the spell is cast **free**. Public the whole time — both players can count the turns. |
| Keep the spell you just cast | Two cards have **buyback**: **Capsize** ({1}{U}{U} instant in Tidal Mind, buyback {3}) and **Whispers of the Muse** ({U} instant in Hollow Tide, buyback {5}). The dearer row is the same spell with the card returning to your hand instead of your graveyard — so a Capsize with six mana is a bounce you can cast again next turn, forever. Only on instants and sorceries: a permanent spell never reaches a graveyard to be saved from one. |
| Add to **every counter on the board** | Two cards **proliferate**: **Contagion Clasp** ({2} artifact in Blight Vector, `{4}`+tap) and **Steady Progress** ({2}{U} instant in Hollow Tide). You pick any number of permanents *and players* carrying counters, and each gets one more of **each kind it already has** — so a creature with a +1/+1 and a −1/−1 gets one of each, and a permanent with nothing on it is not even offered. Players are picked on their own seat strip, which says **Choose** rather than Target. |
| Pay for a creature **again** next upkeep | Two creatures have **echo**: **Mogg War Marshal** ({1}{R} in Ember Rush, echo {1}{R}) and **Yavimaya Granger** ({2}{G} in Kindle Grove, echo {2}{G}). The upkeep after it arrives, the table asks for the echo cost once — pay it and the creature is yours for good, decline and it is sacrificed. Worth declining on the Marshal, which leaves a Goblin behind either way; worth paying on the Granger, whose land is already in play. A cost you cannot afford is not offered at all: the creature simply goes, and the log says why. |
| Keep something whose rent **goes up** | **Mystic Remora** ({U} enchantment in Tidal Mind) has **cumulative upkeep {1}**: each of your upkeeps puts an age counter on it and then asks for {1} *for every counter on it*, so it is {1}, then {2}, then {3}. While it is out, every noncreature spell an opponent casts lets you draw **a card unless that player pays {4}**: the caster is asked first (**Don't pay** or **Pay {4}**, and not asked at all without the mana), and only if they do not pay are you asked whether to draw. The upkeep question is rebuilt at the new price each time — what the button says is what you are being charged. |
| Spend spare mana on a **bigger creature** | Two creatures have **level up**: **Student of Warfare** ({W} 1/1 in Dawn Tithe, level up {W}) and **Beastbreaker of Bala Ged** ({1}{G} 2/2 in Kindle Grove, level up {2}{G}). Tap it on your battlefield and the level-up row is there — **your own turn only**, at sorcery speed, as many times as you can pay. The counters change what the creature *is*: a Student at two is a 3/3 with first strike and at seven a 4/4 with double strike, and the card face shows the body it currently has. **A leveler in a list you paste** (Kargan Dragonlord, Coralhelm Commander and the other twenty-odd) is flagged: it plays as the creature it is with no level counters, and cannot be levelled yet — its bands are printed in a form the table does not read. Until this was checked it arrived already holding its top band's abilities, which was worse. |
| Play a huge creature that **does not stay** | Two creatures come with a countdown and shroud, so nothing in this pool can target them. **Calciderm** ({2}{W}{W} 5/5 in Forge Alliance) has **vanishing 4** and **Blastoderm** ({2}{G}{G} 5/5 in Kindle Grove) has **fading 3** — and despite the different numbers both give you **three** turns of a 5/5, because vanishing goes when the last counter is removed and fading when there is none left to remove. The counter is on the card face, so count it rather than the turns. A proliferate buys one more. When one of these does go, the log says which it was — *"Calciderm's last time counter is gone"* is the clock running out, and no such line means something answered it. |
| Cast something they **cannot answer** | Two cards have **split second**: **Sudden Shock** ({1}{R} instant in Arc Tempest, two damage) and **Krosan Grip** ({2}{G} instant in Blight Vector, destroy an artifact or enchantment). While one is on the stack nobody may cast a spell or activate anything but a mana ability — including you, which is the half people get wrong — so a hand tapped on in that window says *a spell with split second is on the stack* rather than going quietly grey. It is not uncounterable: a Chalice of the Void already on the battlefield counters it regardless. The window is not free and not always worth it: the Shock deals a damage less than the Lightning Strike beside it, and that damage measured as worth more than the keyword. |
| Swap a creature in **after blockers** | **Ninja of the Deep Hours** ({3}{U} 2/2 in Skyward Writ) has **ninjutsu {1}{U}**: once one of your creatures is through unblocked, pay {1}{U}, send that creature back to your **hand**, and the Ninja arrives tapped and attacking in its place — drawing you a card when it connects. You keep both cards, which is why the bar says "return" rather than "sacrifice". The only play in this pool that happens after blockers and still changes what damage lands, and the one card here worth *not* casting on turn two. |
| Get a **truce offer from the computer** | In a pod the bots now ask, not just answer. When your open board could kill one of them on a swing, that seat offers you a **truce until your next turn** — binding both ways, so it gives up attacking you as well as asking you to leave it alone. The offer appears on the action bar with **Agree** and **No deal**, and it blocks nothing: ignore it and carry on playing if you like. Two things worth knowing. The bots **keep** every deal they take, so an agreed truce is worth something. And they will usually **refuse** yours for the mirror of the same reason — a seat whose board can kill you has no reason to sign anything, which is exactly what a person would say. |
| Attack **three people at once** with one creature | **Blade of Selves** ({2} Equipment in Forge Alliance, equip {4}) gives the creature it is on **myriad**: whenever it attacks, a token copy of it arrives tapped and attacking each *other* opponent, and the copies are exiled at the end of combat. So one 4/4 swing becomes three, at three different players. Two things to know before you equip it. In a **two-player game it does nothing at all** — there is never an opponent other than the one you are attacking — so it is three mana and an equip cost for no effect. And the copies are copies of the **card**, not of the creature: Equipment and counters on the original do not come with them, so a Bonesplitter makes your Angel a 6/4 and leaves the copies 4/4. The copies also were never *declared* as attackers, which is why nothing of yours that triggers on attacking fires for them. |
| Cast a four-mana creature for **nothing** | **Frogmite** in Forge Alliance has **affinity for artifacts**: printed {4} for a 2/2, and **{1} less for every artifact you control**, counted the moment you look at it — so the row on the card changes as the board fills and goes back up the moment your artifacts are answered. Sixteen of this deck's sixty cards are artifacts, and the Frogmite is one itself, so it feeds the Ravager and the Etched Champion's metalcraft on the way past. The reduction only ever eats **generic** mana, which is why you will never see it make a coloured spell free. The floor is nothing rather than a refund: eight artifacts against a printed {4} take four off and the other four take nothing, so the table says what it actually did to the cost. And it never changes the card's **mana value** — a Chalice of the Void on four still counters a Frogmite you paid one mana for. |
| Have a creature **turn over** into something bigger | Two cards in Arc Tempest have a **second face on the back**, and they are not the modal lands you already know. **Delver of Secrets** is a {U} 1/1; at the beginning of each of your upkeeps it looks at the top card of your library and asks whether to reveal it, and if what you reveal is an instant or a sorcery it **transforms** into Insectile Aberration, a 3/2 with flying. You are only asked the question, never forced: declining leaves it a 1/1, and the reveal is the only thing that flips it. **Thing in the Ice** is a {1}{U} 0/4 with defender that arrives with four ice counters; every instant or sorcery you cast takes one off, and when the last one goes it becomes **Awoken Horror**, a 7/8 that returns *every* non-Horror creature to its owner's hand — yours included, so count your own board before you cast the fourth spell. Three things hold for both. A transformed permanent is the **same permanent**, not a new one: it keeps its damage, its counters and its summoning sickness, and the 0/4's defender is simply gone once it is a 7/8. The back face has no mana cost but its **mana value is the front's**, so a Chalice of the Void on two still answers Thing in the Ice. And a transformed creature that leaves the battlefield goes to the graveyard as its **front** face, which is the card you could bring back. |
| Grow a creature by **eating your own artifacts** | **Arcbound Ravager** ({2} 0/0 in Forge Alliance) has **modular 1** and "Sacrifice an artifact: put a +1/+1 counter on it" — the pool's only cost that spends an artifact, so a Bonesplitter that has done its job becomes permanent power. **Arcbound Worker** ({1} 0/0, modular 1) is the cheap version. Both are printed **0/0** and alive only because of their counter, so a −1/−1 from a Contagion Clasp kills them outright; and when either dies you may move its counters to another artifact creature — *may*, because the legal targets include your opponent's, so the bar offers **Choose nothing** beside the prompt and that is a real answer rather than a way out of it. |
| Take somebody's graveyard away | Three cards answer the graveyard, and they answer it three different ways. **Planar Void** in Blight Vector is a {B} enchantment: *whenever another card is put into a graveyard from anywhere, exile that card* — so while it is on the table nobody has a graveyard at all, including its own controller. No flashback, no escape, no delve, no Raise Dead, and a Lhurgoyf stays a 0/1. It is a trigger rather than a replacement, which is exactly how the card is printed: the card really does reach the graveyard and really is exiled afterwards, so a Blood Artist still sees the creature die. **Scavenging Ooze** in Delta Bloom is the patient version — {1}{G} for a 2/2, then {G} as often as you like to exile one card from any graveyard, and if it was a creature card the Ooze gets a +1/+1 counter and you gain a life. Point it at the card somebody is about to escape or delve with and it is removal and a clock at once. **Rest in Peace** in Skyward Writ is the third and the most absolute: {1}{W}, it exiles every graveyard as it arrives, and after that *a card or token that would be put into a graveyard from anywhere is exiled instead*. Tokens count: a Soldier token that would die is exiled, so it did not die either. The difference from the Void is one word and it matters at the table — “instead” means the card never reaches the graveyard, so a creature that would have died **did not die**: a Blood Artist drains for nothing, a Cruel Celebrant sees nothing, and a Gravedigger has nothing to look at. It is symmetrical and printed that way; Skyward Writ is simply the deck whose sixty cards never wanted a graveyard. In a **pod** that changes, because that deck's commander is Hanna, Ship's Navigator, who buys an artifact or enchantment back out of the graveyard this card has just turned off. |
| Work out why your creature is bigger than its card | Three creatures are **lords**: they change the other creatures of their own type. Stromkirk Captain in Ashen Rite gives other **Vampires** +1/+1 and first strike, Knight Exemplar in Skyward Writ gives other **Knights** +1/+1 and indestructible, and Imperious Perfect in Rot Harvest gives other **Elves** +1/+1. None of them pumps itself — "other" is printed on all three. The board always shows the current size, and it changes the instant the lord arrives or leaves, with nothing to click: a Knight with three damage on it that was surviving because of the Exemplar dies the moment the Exemplar does. |
| Attack with **three** creatures on purpose | Four cards pay you for the *shape* of an attack rather than for the creature making it, and all four decide on the attackers you **declared** — what happens to them afterwards does not change the trigger. **Firemane Avenger** ({2}{R}{W} 3/3 flier in Forge Alliance) has **battalion**: on any turn it and at least two other creatures attack, it throws three damage at anything and you gain three life. **Sunhome Stalwart** ({1}{W} 2/2 first strike, the same deck) has **mentor**: every time it attacks it puts a **permanent** +1/+1 counter on another attacking creature with less power — so a Soldier token that attacks beside it twice is a 3/3, and the table only ever offers you the creatures that are both attacking and smaller. **Goblin Wardriver** ({R}{R} 2/2 in Kindle Grove) has **battle cry**: every *other* attacker gets +1/+0 for the turn, which turns a board of medium creatures into a board of bad blocks. And **Topan Freeblade** ({1}{W} 2/2 vigilance in Verdant Guard) has **renown 1**: the first time it connects with a player it keeps a +1/+1 counter and is *renowned* forever after, so it attacks as a 2/2, comes back a 3/3 and is still untapped to block. Renown happens once — the card checks whether it is renowned already — and only on damage that actually takes life: a blocked swing, or one stopped by a Fog, gives it nothing. |
| Attack with **one** creature on purpose | **Guardians of Akrasa** in Skyward Writ is a 2/3 that cannot attack and has **exalted**: whenever exactly one creature you control attacks, *that* creature gets +1/+1 until end of turn. It is the number of attackers you **declared** that decides, not what is left in combat afterwards — so two attackers get nothing even if one of them is removed from combat before damage, and one attacker keeps the +1/+1 even if it is blocked by three creatures. The Guardians themselves are never the creature that grows, because a creature with defender never attacks. The pump goes on the stack as a trigger, so it resolves before blockers are declared and both players can see it coming. |
| Watch a creature grow itself | **Cloudfin Raptor** in Hollow Tide is a 0/1 flier for one mana with **evolve**: whenever another creature you control enters that has **greater power or greater toughness** than the Raptor, it gets a +1/+1 counter. Either one is enough — a 0/2 Fog Bank grows it on toughness alone — and once the Raptor is the biggest thing you control it stops growing. The condition is checked **twice**, which is worth knowing at the table: nothing goes on the stack at all when the creature that arrived is not bigger, and it is checked again when the trigger resolves, so killing or bouncing that creature in reply means no counter. The counters stay on the Raptor through anything that does not kill it. |
| Read a creature whose power is a **\*** | Two creatures are printed with a star instead of a number, and what it means is that their power is a count of something, read fresh every time anybody looks. Lhurgoyf in Rot Harvest counts the creature cards in *every* graveyard and its toughness is that plus one; Enigma Drake in Arc Tempest counts the instants and sorceries in *your* graveyard and keeps its printed toughness of 4. In hand the card still shows the star, because that is what the card says; on the battlefield the board shows the number it currently is. It changes with nothing announcing it — including downwards, if a graveyard gets exiled. |
| Send their removal somewhere else | Two cards change what a spell already on the stack is pointed at. **Willbender** in Tidal Mind is a morph: {3} face down, and {1}{U} to turn it up at the moment their removal is on the stack aimed at one of your creatures — then pick the spell, and pick where it goes instead. **Swerve** in Arc Tempest does the same for {U}{R} as an instant, for **any spell with a single target** — a burn spell aimed at your face can be aimed back at theirs, and an Aura on its way to your creature can be sent to one of theirs. Three things to know. The new target has to be legal **for their spell** — a "target creature" spell cannot be sent at a player, and if the one you pick is illegal the spell simply keeps the target it had rather than being countered. The spell has to have exactly **one** target. And the table will not offer you a spell with nowhere else to go: if the thing it is aimed at is the only legal target on the table, changing it would change nothing. And Willbender is printed "spell **or ability**", which it now does: an ability is a row in the stack list rather than a card, so you tap the row. Swerve is spells only, because that is what *it* says. |
| Choose a word rather than a card | Two cards ask something no card can answer. **Obelisk of Urd** in Rot Harvest asks for a **creature type**: it has convoke, so a board of creatures pays for it on turn three, and every creature you control of the type you name gets +2/+2 for as long as the Obelisk is out — including ones that arrive later, so an Imperious Perfect making Elf Warriors keeps feeding it. **Voice of All** in Skyward Writ asks for a **colour**: a 2/2 flier with protection from whichever colour you name, which against the two decks holding this pool's removal is a creature they cannot target, block, damage or kill in combat. The bar shows the words as buttons and one tap is the whole answer — nothing to confirm, nothing to count. Both ask **while the card is still resolving**, which is what "as this enters the battlefield" means: there is no moment where the Obelisk is on the battlefield with no type chosen, so a removal spell held for exactly that window does not exist. The thirteen types offered are the ones this pool actually contains in numbers (eight copies or more); the real card says "any creature type", and a table cannot draw several hundred buttons. |
| Copy one of your own triggers | **Strionic Resonator** in Rot Harvest is an artifact for {2}: `{2}`, tap it, and copy a triggered ability **you control** that is waiting on the stack. Abilities are the rows in the stack list, so you tap the row — the same gesture Squelch and Disallow use, except that this one is looking for *your* trigger rather than anybody's. The copy is put on the stack above the original, so it resolves first, and it is a copy rather than a second activation: nothing is cast, no cost is paid twice, and anything that watches for spells being cast does not see it. Two things are worth knowing. The Resonator is not offered at all unless there is a trigger of yours there to copy, which is the table refusing to let you waste it. And the copy keeps whatever the original was **pointed at** — the printed card says "you may choose new targets for the copy" and that half is not offered yet, so copying a Gravedigger's trigger aimed at a card the original already returned gets you one creature back rather than two, with the copy countered for having nothing left to point at. Copy the triggers with no targets (a Zulaport Cutthroat's drain, a Wall of Blossoms' card, a Lotleth Giant's damage) and that never comes up. |
| Say no to a **"you may"** | Some abilities ask before they act, because the card says "you may". Five cards that used to act without asking now ask, as printed: **Gravedigger** (return a creature card from your graveyard), **Goblin Arsonist** (1 damage when it dies), **Ninja of the Deep Hours** (draw a card when it hits a player), **Gelectrode** (untap when you cast an instant or sorcery) and **Yavimaya Granger** (search for a basic land). Anything the ability points at is chosen when it goes on the stack, as always; then, as it resolves, the table asks **Yes** or **No** in the card's own words. No means nothing happens and the ability is done. A copy made with Strionic Resonator is asked separately, so you can take one and leave the other. The computer opponent says Yes. |
| Answer what a permanent is **doing** | Two cards counter an ability on the stack rather than the permanent that made it, and that is a different thing: by the time an Icy Manipulator's tap or a Jace's loyalty ability is waiting to resolve, destroying the card does not stop it — an ability on the stack is its own object and does not care whether its source is still there (CR 113.7a). **Squelch** in Arc Tempest is {1}{U}: counter target **activated** ability, and draw a card. **Disallow** in Tidal Mind is {1}{U}{U}: counter target spell **or** ability, either kind. Abilities are the rows in the stack list, so you tap the row; there is no card to tap, because an ability is a thing a permanent is doing and not an object anybody owns. Two things follow from that. Neither card is castable with nothing there to point at, which is the table refusing to let you throw it away. And a cost that was already paid stays paid: countering an Icy Manipulator's tap does not untap the Icy Manipulator, because the tap was the price of putting the ability on the stack in the first place. |
| Split one spell's damage between two things | **Arc Lightning** in Arc Tempest is {2}{R}: three damage divided as you choose among one, two, or three targets. Tap the card, then tap a target once for each point you want it to take — the bar counts down what is left ("2 of 3 left") and shows what each target has so far, and the spell is cast the moment the last point is spent. Tapping a target you have already picked adds **another** point to it rather than dropping it, which is how all three go in one place; **Back** peels the last point off. Three things follow from the rules. Every target has to be assigned at least one, which is why it is "one, two, or three" and not "up to three" — there is no way to point it at something and give it nothing. The division is announced as the spell is cast, so both players can read it off the stack (`Arc Lightning → Grizzly Bears (2), you (1)`) before deciding whether to answer it. And if one of those targets is gone by the time it resolves, only *its* share is lost: the rest still lands, and nothing is re-divided. |
| Have a creature with **ward** targeted | One built-in creature has it: **Sedgemoor Witch** in Tidal Mind, whose ward is paid in **life** — *Ward—Pay 3 life*. When an opponent aims a spell or an ability at her, their spell stops on the stack and **they** are asked: pay the 3 life, or let it be countered. Both answers are offered, because declining is often right — the removal is answered either way, and it cost them the card. A ward paid in mana (*Ward {2}*) on a card from your own list works the same way, with the button naming the mana; one that asks for both (*Ward—{2}, Pay 2 life*) charges both. If they cannot produce the cost at all — not enough untapped mana, or life at or below the amount — they are not asked, and the log says the ward was not paid. (Dragonsguard Elite in Verdant Guard has **no** ward: it gets a +1/+1 counter whenever you cast or copy an instant or sorcery, and `{4}{G}{G}` doubles its counters.) It never triggers off its own controller's spells, so you can pump your own warded creature for free. |
| Turn a permanent face down | Tap it on the battlefield → **Turn face down**. Nobody else can read what it is, and at an automated table it stops being that card for the rules too: it is a **2/2 creature with no name, no colours and no abilities** (CR 707.2) until it is turned back up. A face-down Llanowar Elves taps for nothing, a face-down Glorious Anthem stops lifting the team, and a face-down land is not a land. Counters and pumps still apply to it — a +1/+1 counter makes it a 3/3 — and your opponent sees the 2/2 rather than a blank card. No card in the decks does this to itself yet; it is here as a move you can make. |
| Offer somebody a deal | **Deal** on the bottom bar: pick a player and one of three things to say to them — a truce until their next turn, or not attacking them this turn or next. They see it in those words with **Agree** and **No deal**, and once it is agreed both seat strips carry a badge for as long as it lasts. **Nothing enforces it.** You can attack them anyway; the log says you broke a deal, and their strip says **broke a deal** for the rest of the game. The computer's seats take a deal unless they can kill you right now, and keep every one they take unless a creature that must attack leaves them no choice. |
| Watch somebody else's game | Put their code in the **Join a table** box and press **Watch** instead of **Join**. You take no seat, it works mid-game, and you see both boards and neither hand. |
| Play another game | **Play again** on the game-over banner deals a fresh game at the same table, with the same decks and the engine still running — the winner of the last one goes second. **New game** beside it empties the table instead, for when somebody is changing decks. |
| Cast a spell with {X} in its cost | Tap it and pick X from the numbers offered — the list stops at what your mana covers, and it opens on the largest. X is chosen before the target, because that is when the rules choose it. |
| Pay a kicker | The kicked version is listed as its own play — "Cast Burst Lightning with kicker {4}" — and it only appears when you can pay for the whole thing. Choosing it *is* paying it. |
| Kick a **creature** | 64 Commander-legal creatures with a plain `Kicker {cost}` now play as printed (Citanul Woodreaders, Heartstabber Mosquito, Goblin Bushwhacker, Kor Sanctifiers, Academy Drake, Kavu Titan and the rest). The kicked version is its own play, the same way a kicked spell is. Two kinds: **"when it enters, if it was kicked"** puts an ability on the stack only if you paid — unkicked, nothing triggers and you are not asked for a target — and **"if it was kicked, it enters with N +1/+1 counters"** just arrives bigger (and with haste, flying or trample where the card says so, which it keeps). A kicked creature that is blinked or reanimated comes back unkicked. A creature whose kicked line the engine cannot read is not offered a kick at all, so you are never charged for one that would do nothing. |
| Kick a spell that says **"also"** or **"instead"** | Fifteen more kicker instants and sorceries play as printed, the Commander staples among them: **Into the Roil**, **Blink of an Eye** and **Whoosh!** bounce a permanent and, kicked, also draw a card; **Dismantling Blow** destroys and, kicked, draws two; **Explosive Growth** and **Might of Murasa** give +2/+2 or +3/+3, or kicked +5/+5 *instead* (not on top); **Field Research** draws two, or kicked three. The word on the card decides: without "instead" you get both halves in order, with it you get the second in place of the first. Not yet read, so not offered a kick: a kicked half that picks its own target (Jilt), and an "instead" that points at something different (Tear Asunder, Bloodchief's Thirst). |
| A trigger with an **"if"** in the middle | "When this enters, **if you control an artifact**, draw a card" and its relatives — 34 Commander-legal cards so far, among them the five Gatekeepers, Dragonmaster Outcast, Scute Mob, Emeria, the Sky Ruin, Arrogant Outlaw and Scholar of Stars. When the condition is false the ability **does not trigger at all**: nothing goes on the stack and you are not asked for a target. When it is true you see the ability on the stack as usual, and it is checked once more as it resolves, which is the rule. Read today: *an opponent lost life this turn*, *you control N or more lands / artifacts / creatures / Gates / Plains …*, *you control an artifact / an Island / a Dinosaur …*, and *there are N or more creature cards in your graveyard*. |
| **Raid**, **morbid**, **revolt** and "if you gained life" | The table now remembers four things about the turn, so the cards that ask about them work: **raid** ("if you attacked this turn" — Mardu Hordechief, Deadeye Tormentor), **morbid** ("if a creature died this turn" — Cackling Prowler, Deathreap Ritual), **revolt** ("if a permanent you controlled left the battlefield this turn" — Airdrop Aeronauts, Hidden Herbalists) and **"if you gained life this turn"** / "gained 4 or more" (Angelic Accord, Resplendent Angel, Crested Sunmare). What counts, exactly: an attack is a creature you *declared* as an attacker, so declaring none is not one; any creature dying counts for morbid, yours or theirs, tokens included, but an artifact being destroyed does not; revolt needs something *you* controlled to leave, by any route; life gained adds up across the turn. All four are forgotten when the turn ends. Also read: *you're the monarch*, *you have 10 or less life*, *an opponent has three or more poison counters*, *you control a creature with power 4 or greater* (ferocious) and *you control your commander* (lieutenant). 129 Commander-legal cards now carry one of these conditions. |
| An ability that triggers on **either of two things** | "Whenever Grave Titan enters **or attacks**, create two Zombies" is one printed ability with two triggers, and you get it on both: two Zombies when the Titan arrives and two more each time it attacks. The same for **attacks or blocks** (Howling Golem, Daemogoth Titan — once for the block, however many creatures it blocks) and **enters or leaves the battlefield** (Aven Riftwatcher, Mouser Foundry). Also newly read: "**Whenever a creature dies**" for anybody's creature (Moonlit Wake, Dross Harvester, Goblin Sharpshooter) and "**a creature an opponent controls dies**" for theirs only (Malakir Cullblade, Glissa, the Traitor). 72 Commander-legal cards have such a line read today; 279 print one, and the rest are waiting on an effect the engine does not read yet. |
| A creature that cares about **damage** | Three kinds, all automatic now. **"Whenever this is dealt damage"** (enrage — Ripjaw Raptor, Ranging Raptors, Fungusaur) fires every time damage lands on it, from anything, and it fires for the damage that **kills** it: a Raptor that takes lethal damage still draws its card. Several creatures hitting it in one combat is one hit, not several, because combat damage is dealt all at once. **"Whenever this deals damage to an opponent"** (Thieving Magpie, Looter il-Kor, Reef Pirates, and the Curiosity family of Auras) counts any damage and not only combat damage, so a Curiosity on a creature that pings draws a card per ping — but only damage to an **opponent**, and only when the creature itself dealt it; your burn spell is not your creature. **"Whenever a creature dealt damage by this dies this turn"** (Sengir Vampire, Predator Ooze, Rot Wolf) remembers what it has hit until the turn ends, so the Vampire grows when its victim dies later in the turn to something else entirely. Flicker either creature in between and the memory is gone: what comes back is a new creature. 45 Commander-legal cards have one of these lines read. |
| A card that cares when somebody **discards** or **cycles** | Both are watched now. **"Whenever an opponent discards a card"** (Megrim, Liliana's Caress, Geth's Grimoire) fires once per card, whatever made them discard — your Mind Rot, their own looter, or their hand being over seven at end of turn. **"Whenever you cycle or discard a card"** (Drake Haven, Hekma Sentinels, Archfiend of Ifnir) fires once per card too, and cycling a card counts **once**, not twice: cycling is a discard, so it is one event. **"Whenever you cycle a card"** (Drannith Healer, Lightning Rift for any player) is narrower — only cycling, so a card thrown away by a spell does nothing for it. And a card with its own **"When you cycle this"** (Krosan Tusker, the Sojourners, Decree of Silence) does its thing from the graveyard as you cycle it, on top of the card you draw. A discard at **end of turn for hand size** counts like any other, and it is the one time anybody gets to act that late: the turn pauses in its last step, the trigger goes on the stack, both players can respond, and only then does the turn end. If something in that pause leaves you over seven cards again, you discard again. Also newly read: **"attacks alone"** as a plain sentence (Reckless Ogre, and the "whenever a creature you control attacks alone" enchantments). 61 Commander-legal cards have one of these lines read. |
| An ability that costs **a card from your hand** | "**Discard a card**" in an ability's cost is read off the card now, on any deck you paste. Press the ability and the table asks which card — *tap a card in your hand to discard* — and that card is gone as you activate, before the ability resolves, because it is a cost and not an effect: if the ability is countered you do not get the card back. **Rummaging Goblin** reads "{T}, Discard a card: Draw a card"; **Noose Constrictor** and **Psychatog** read "Discard a card: … gets +1/+1 until end of turn"; **Waterfront Bouncer** reads "{U}, {T}, Discard a card: Return target creature to its owner's hand". With an empty hand the ability is not offered. It is a real discard, so a **madness** card paid this way is offered for its madness cost, and anything watching discards sees it. Where the ability makes **mana** — **Skirge Familiar** (Discard a card: Add {B}) — you press it yourself and the mana waits in your pool: the table never spends a card from your hand to pay for a spell on its own. The computer opponent pays with a land it has no use for or a madness card; it will give up a card it wanted only for an ability it can use once that turn, so it does not empty its hand into a Psychatog. Still unread: **two cards**, **a card at random**, and a card of a named kind (**a creature card**, **a land card**) — those abilities stay manual. |
| An ability paid for with **counters, energy, a Goblin, or the card itself** | Five more costs are read off the card now, so these abilities are buttons instead of things you do by hand. **Counters off the card:** Monoskelion arrives with a +1/+1 counter and spends it, with one mana, to deal 1 damage; Necrogen Censer spends charge counters; the fading creatures (Ancient Hydra, Jolting Merfolk) spend fade counters. The counter comes off as you activate, and with none left the ability is not offered. **Energy:** "Pay {E}" abilities — Minister of Inquiries, Bristling Hydra, Dynavolt Tower — are offered only while you have the energy. **The card itself, exiled:** Brittle Effigy and Hanged Executioner exile themselves as the cost, so the card is gone even if the ability is countered. **From the graveyard:** a card that says "Exile this card from your graveyard" in its cost — Dauntless Cathar, Bramble Wurm, Faerie Dreamthief — shows its ability on the card *in your graveyard*, and nowhere else. "Activate only as a sorcery" still applies there. **A creature of a named type:** "Sacrifice a Goblin" (Goblin Sledder, Arms Dealer, Skirk Prospector), "a Saproling", "another Zombie" — the table offers only creatures of that type, and "a Goblin" includes the card itself where "another Goblin" does not. "Sacrifice a Food / Treasure / Clue" works the same way. Where one of these makes **mana** (Workhorse, Skirk Prospector) you press it yourself and the mana waits in your pool; the table does not spend counters or creatures for you. Still manual: "Sacrifice a land" or a named land type, "Tap an untapped creature you control", and a number of counters you choose as you pay ("Remove X …"). |
| **Channel**: use a card from your hand without casting it | A card with a "Channel —" line can be discarded from your hand for that line's effect instead of being cast. Bamboo Grove Archer destroys a creature with flying for {4}{G}; Twinshot Sniper deals 2 damage for {1}{R}. The button is on the card **in your hand**, at any time you could cast an instant, and pressing it puts the card in your graveyard at once — it is the cost, so a countered Channel still costs you the card. The same card on the battlefield has no Channel button. 22 of the 38 Channel lines printed on legal cards are read; the rest have an effect the table cannot do yet (several of them an X in the cost) and stay manual. |
| Make and use **Food** and **Blood** tokens | Both are real tokens now, like Treasure and Clue. A **Food** is an artifact you can spend — {2}, tap it and sacrifice it — to gain 3 life. A **Blood** is one you spend — {1}, tap it, discard a card, sacrifice it — to draw a card; the table asks which card to discard, and does not offer the Blood while your hand is empty. Cards that make them (Bake into a Pie, Brandywine Farmer, Blood Servitor, Falkenrath Celebrants) do so automatically, cards that eat them ("Sacrifice a Food": Bog Naughty) offer only your Foods, and cards that watch them ("Whenever you sacrifice a Blood token": Gluttonous Guest) see it happen. 118 legal lines make a Food and 38 a Blood; a card is only fully automatic when its other lines read too. Map, Powerstone, Junk and Gold tokens are not written yet, and a card that makes one leaves that line to you. |
| Play a card **out of exile** that an effect turned over | Some red cards say "Exile the top card of your library. You may play that card this turn." The table does both halves now: the card goes face up into **your exile**, and for as long as the card says, it is a play like a card in your hand — tap it in your exile row. A spell costs what is printed on it and is cast at its usual time (an instant on anybody's turn, anything else in your own main phase); a **land** is your land for the turn, so you cannot play it if you have already played one. The play row says the deadline: *this turn only*, *until the end of your next turn*, or *until your next end step*. When the deadline passes the card simply stays in exile. Reckless Impulse and Wrenn's Resolve turn over two cards until the end of your next turn; Act on Impulse turns over three for this turn; Abbot of Keral Keep does it as it enters; Dark-Dweller Oracle does it for {1} and a sacrificed creature; Yasmin Khan taps for one until your next end step. The computer opponent casts these and plays what they turn over. **Not automatic yet:** "you may **cast**" (which never lets you play a land), anything "without paying its mana cost", "the top X cards", a choice of one card among several, and the rarer deadlines (until end of combat, until your next upkeep, for as long as it remains exiled) — those lines are left to you. |
| **Dig** through the top of your library | "Look at the top three cards of your library. Put one of them into your hand and the rest on the bottom of your library in any order." The table shows you those cards in a row of their own — only you can see them — and you **tap the one you are keeping**. That is the opposite of a scry, where you tap what you are getting rid of, so the row says which it is and the button reads *Take 1* rather than *Bottom 1*. The card you take goes to your hand (it is not a draw, so nothing that watches you draw sees it); everything else you looked at goes where the card says: the bottom of your library, or your graveyard. **With a card type** ("you may reveal a creature or land card from among them and put it into your hand"), you are shown all of the cards but only the ones of that type light up; you may take one or press *Take nothing*, and the one you take is shown to the whole table. If none of them is of the type you are still shown them, and you press *Done looking*. Anticipate, Glimpse the Future, Forbidden Alchemy and Blood Price work this way; so do Adventurous Impulse, Augur of Bolas as it enters, and Brightwood Tracker as an ability. Where a card says "in any order" the table keeps the cards in the order they were in; "in a random order" is shuffled for you. The computer opponent takes a land while it is short of them and otherwise the most expensive card on offer. **Not automatic yet:** "then put them back in any order", putting a card from among them onto the battlefield, a type the table does not read here (a creature type, "historic", "with power 2 or less"), "up to two", and "the top X cards". |
| A spell with an **additional cost** | Some spells say "As an additional cost to cast this spell, …". That cost is paid as you cast the spell, not when it resolves: nobody can respond to it, it is paid even if the spell is countered, and if you cannot pay it the spell is not offered at all (tap the card to see why). The table pays five of these for you. **Sacrifice a creature** (Village Rites, Bone Splinters) — tap the creature. **Sacrifice an artifact** (Kuldotha Rebirth, Shrapnel Blast) or **an artifact or creature** (Costly Plunder, Deadly Dispute, Artillerize) — the bar says which and only those light up. **Sacrifice a creature of a named type** (Goblin Grenade wants a Goblin). **Discard a card** (Big Score, Tormenting Voice, Thrill of Possibility) — tap the card in your hand to discard; the spell itself cannot be the card. **Pay life** (Withering Boon costs 3) — nothing to choose, the life is taken as you cast it, and you need more life than it costs. The computer opponent pays an artifact cost with a Treasure, Clue or Food before anything else and will not feed it a mana rock; it pays a discard with a land it no longer needs when it has one. **Not automatic yet:** discarding two cards or one at random, sacrificing a land or "a permanent", a choice between two costs ("sacrifice a creature or pay {3}{B}"), an optional cost ("you may collect evidence"), and costs paid from the graveyard or by revealing a card — a spell with one of those is left to you. |
| An effect that **measures what you sacrificed** | "Fling deals damage equal to the sacrificed creature's power to any target." When a spell or ability has you sacrifice a permanent **as its cost** and then counts something about it, the table remembers what that permanent was at the moment you gave it up: its power and toughness **with counters, Auras and pump spells included**, and its mana value. So a 2/4 under a Giant Growth is thrown for 5, not 2, even though the card in the graveyard says 2. It works for damage (Fling, Thud, Final Strike, Brion Stoutarm, Bosh, Iron Golem), cards drawn (Life's Legacy, Greater Good, Morbid Curiosity), life gained (Worthy Cause, Diamond Valley, Reckoner's Bargain), tokens made (Carrion), a creature shrunk (Call for Blood) and cards milled (Altar of Dementia). A token has mana value 0. A **copy** of such a spell deals the same amount as the original. The computer opponent pays these costs with its least valuable creature, as it pays every sacrifice, so its own Fling is usually a small one. **Not automatic yet:** searching by the sacrificed creature's mana value (Birthing Pod, Neoform, Eldritch Evolution), mana equal to it (Sacrifice, Burnt Offering), and any card where the sacrifice is something the effect does rather than a cost you pay ("you may sacrifice a creature. If you do, …") — those are left to you. |
| A card that cares when something is **sacrificed** | "**Whenever you sacrifice a permanent**" (Korvold, Juri), "…**a creature**" (Smothering Abomination, Body Dropper), "…**an artifact**" (Gleaming Geardrake), "…**a Clue**" (Tireless Tracker), "…**a Treasure**" (Captain Lannery Storm), and "**whenever a player sacrifices** a permanent" (Mayhem Devil, Mazirek) all work now. A sacrifice is the act of giving the permanent up, so it counts when you pay a cost with it, when an effect makes you choose one, when you **crack a Clue**, and when you **tap a Treasure for mana** — and it does not count when the creature is simply destroyed, even though it dies either way. A card that says "a permanent" sees its **own** sacrifice too: feed Korvold to an altar and you still draw. One that says "**another** permanent" does not. 55 Commander-legal cards have one of these lines read. |
| Play a land that **enters tapped** | The ten Guildgates and the five cycling lands (Barren Moor, Forgotten Cave, Lonely Sandbar, Secluded Steppe, Tranquil Thicket) arrive tapped: the land drop is spent this turn and the mana is there from your next one. The table plays them tapped for you; there is nothing to pay and nothing to choose. |
| A land that **enters tapped unless…** | The dual lands most Commander decks play now check their own condition as they arrive. **Check lands** (Clifftop Retreat: untapped if you control a Mountain or a Plains), **fast lands** (Blackcleave Cliffs: two or fewer other lands), **slow lands** (Deathcap Glade: two or more other lands), **bond lands** (Bountiful Promenade: two or more opponents, so untapped in a pod and tapped in a duel), **battle lands** (Canopy Vista: two or more *basic* lands — a Blood Crypt is a Swamp but not a basic land), and a handful of others (a player at 13 life or less, your opponents controlling eight lands, you controlling a planeswalker or a legendary creature). The land never counts itself. When a land would come in tapped, the play says so before you choose it: "Play Clifftop Retreat (enters tapped: you control a Mountain or a Plains)". **Shock lands** (the ten of them, Blood Crypt to Watery Grave, and The Black Gate, which asks the same) are offered twice: *untapped (pay 2 life)* and *tapped*. You need more than 2 life for the first. A shock land put onto the battlefield any other way — fetched from your library, say — comes in tapped, because the table cannot ask you about it there yet. The computer opponent plays the land that comes in untapped first, and pays for a shock land only when the extra mana casts something that turn and it has more than 10 life. **Not automatic yet:** "unless you control a Mount or Vehicle", the reveal-a-card lands (Temple of the Dragon Queen, Fortified Beachhead), Starting Town, and Multiversal Passage — those are left to you. |
| A permanent that **doesn't untap** during the untap step | Two kinds of card say this. An **Aura or Equipment** — Paralyzing Grasp, Dehydration, Bonds of Quicksilver, Shackles, Claustrophobia — holds the creature it is on down: if it is tapped it stays tapped through its controller's untap steps for as long as the Aura is on it (the Aura does not tap it; Claustrophobia's "tap enchanted creature" line is not automatic yet). A card that says it **of itself** — Basalt Monolith, Grim Monolith, Brass Man, Goblin Sharpshooter, Nettle Sentinel — stays tapped until something on the card or elsewhere untaps it (the Monoliths' {3} and {4}, Brass Man's upkeep payment, the Sharpshooter's "whenever a creature dies"). A creature that **loses all abilities** (Turn to Frog) loses this drawback too, as long as the drawback is its own. The computer opponent aims these Auras at your creatures, as it does a Pacifism. Not the same thing as "doesn't untap during its controller's **next** untap step", which holds a creature down once and is automatic already. |
| **Transforming cards that turn themselves over** | The Innistrad-style **werewolves** (Gatstaf Shepherd, Huntmaster of the Fells, Reckless Waif and about thirty more) turn over at the start of any upkeep if **no spells were cast** in the turn before, and turn back if **one player cast two or more**. The table keeps that count for you; one spell from each of two players is two spells but nobody cast two, so the back face stays. Cards with **"{cost}: Transform"** (Kessig Prowler) are activated like any other ability, and activating one twice in a row turns it over once, not back again, as the rules require. Cards that **pay at the start of the first main phase** to transform (Brigid, Ashling, Oko and the other Lorwyn legends) ask with the price on the button. **"When this creature transforms into …"** and **"enters or transforms into …"** triggers fire when the card turns over (Brigid's Kithkin, Huntmaster's Wolf and life), as do "if it's equipped" (Avacynian Missionaries) and "when it deals combat damage, transform it" (Uninvited Geist). Vildin-Pack Alpha turns over the **Werewolf that entered**, not itself. **Not automatic yet:** disturb, Sagas that return transformed, craft, "More Than Meets the Eye", and transforms with Phyrexian-mana costs. |
| **Board wipes and overload** | "Destroy all enchantments" (Tranquility), "Destroy all lands" (Armageddon), "Destroy all nonland permanents" (Planar Cleansing), "Destroy all artifacts, creatures, and enchantments" (Akroma's Vengeance), "Return all creatures to their owners' hands" (Evacuation), "Tap all creatures your opponents control", "Untap all creatures you control" and the rest of that family now resolve on their own, over exactly what they name — "you don't control" and "your opponents control" spare yours. **Overload** works from printed text: Vandalblast, Cyclonic Rift, Mizzium Mortars-style cards offer a second, dearer cast that hits **every** matching permanent instead of one target, as the card's reminder says. **Not automatic yet:** wipes with a colour ("all white permanents"), a size ("toughness 4 or greater") or another qualifier ("without flying", "attacking"), and overload spells whose "each" version the table cannot read (Street Spasm). |
| **Damage to every creature of a kind, and spells that get cheaper** | Burn that hits "each creature your opponents control" (Blazing Volley), "each nonartifact creature" (Whipflare), "each non-Pirate creature" (Fiery Cannonade), and overloaded Electrickery ("each creature you don't control") now resolves on its own; a version that adds "and each opponent" burns every opponent and never you. Spells that print "This spell costs {N} less to cast if …" or "… for each …" are priced by the table as you cast them, and the play row says why: Bone Picker after a creature died this turn, Ghoultree for the creature cards in your graveyard, Blasphemous Act for every creature on the battlefield, Deadly Alliance for your **party** (one each of Cleric, Rogue, Warrior and Wizard; a creature with two of those types fills one slot). **Not automatic yet:** a discount that depends on what the spell targets ("if it targets a tapped creature"), a coloured discount ("{U} less") and a cost increase ("costs {1} more"). |
| **Tribal hits, edicts on a hit, tutors to the top** | "Whenever a Ninja (Dinosaur, Vampire, …) you control deals combat damage to a player" fires only for that tribe; "an artifact creature you control" and "a creature you control with deathtouch" likewise. Rakish Heir's counter goes on the Vampire that connected. Cabal Slaver watches **anybody's** Goblin, and the player it hit discards. Cabal Executioner and Demon of Loathing make the player they hit sacrifice a creature of their choice. The Harbingers, Forerunners and Campus Guide find the card, shuffle, and put it on top. Goblin Piledriver and the Aurochs grow for each other attacking creature of their kind. **Not automatic yet:** "tap target creature defending player controls" (it would have to know which player is defending at a table of four), "a modified creature" and the other subject words with no filter. |
| **Counters a card keeps for itself** | Thallids gain a spore counter at each of your upkeeps and spend three for a Saproling. Aether Vial, the Mana Batteries, the Ascensions, the storage lands, the oil and verse counters and the rest place their own named counters as printed, for their other abilities to count or spend. Rumbling Slum hits every player at your upkeep, you included. **Not automatic yet:** keyword counters ("put a flying counter on it"), and counters the rules give a meaning of their own when a card places them outside their keyword (lore, stun, time, shield, level). |
| **Auras and Equipment with a catch** | "Equipped creature gets +2/+2 and can't block" (Copper Carapace), "… and attacks each combat if able" (Furor of the Bitten), "… and can't be blocked", "… and loses flying" (Colossus Hammer), "… and loses all abilities" (Mystic Subdual), "… and is every creature type", "… and has mountainwalk" now apply in full to the creature wearing them, and drop off when it is moved. Helm of the Gods and All That Glitters count your enchantments (and artifacts) as the board changes. **Not automatic yet:** a bonus that counts creatures ("for each creature you control" on an Aura or Equipment), and "protection from creatures". |
| **Bigger or better "as long as …"** | Creatures that change while something is true now do it on their own: Kird Ape with a Forest, Castle Raptors while untapped, delirium creatures with four card types in your graveyard, Mesa Lynx on the opponent's turn, hellbent with an empty hand, "as long as it's attacking", "as long as it's equipped / enchanted", "as long as you control an artifact / three or more artifacts", "as long as you have 30 or more life". The card's size and keywords on the table update the moment the condition flips. **Not automatic yet:** conditions about an opponent's board, and "as long as" lines that change something other than the card itself. |
| **Historic, colorless and Wizard spells** | "Whenever you cast a historic spell" (an artifact, a legendary spell or a Saga), "… a colorless spell", and "… an instant, sorcery, or Wizard spell" fire on exactly those casts. Tricks that print the duration first ("Until end of turn, target creature gets +1/+0 and gains indestructible") resolve like their "… until end of turn" twins. **Not automatic yet:** "a legendary spell" on its own, and the duration-first tricks whose rest is a quoted ability or a new base size. |
| **"If you cast it"** | Enters triggers that say "if you cast it" or "if you cast it from your hand" fire only when that is how the permanent arrived: a creature reanimated, flickered or put onto the battlefield by another card does not get the bonus. Enters triggers can also ask any of the "as long as" conditions above ("if you have no cards in hand", "if you control a Plains", …). **Not automatic yet:** many of the effects behind "if you cast it" (extra turns, copying spells, mass bounces with exceptions). |
| **Pump, then fight** | Epic Confrontation, Clear Shot, Rabid Gnaw, Ambuscade and the rest of "Target creature you control gets +X/+Y until end of turn. It fights / deals damage equal to its power to target creature you don't control" ask for both targets as you cast, then pump your creature **before** the damage, so the bonus counts. A fight is two-way, a bite one-way. **Not automatic yet:** the spellings that say "Then that creature …". |
| **Sacrifice a land (or a token, or anything)** | Abilities whose cost is "Sacrifice a land", "… a Forest", "… an artifact or land", "… a token", "… a permanent", "… a nontoken permanent", "… an enchantment", "… another artifact" or "… another creature or artifact" now work: press the ability and the table asks you to tap one of exactly the permanents that cost allows, in its own words ("tap a land to sacrifice"). The computer opponent does not use these costs on its own; it only sacrifices creatures and spare artifacts. **Not automatic yet:** costs that sacrifice two or more things ("Sacrifice two artifacts", "three Treasures"). |
| **Suspect: Barbed Servitor, Person of Interest, Convenient Target, It Doesn't Add Up** | A suspected creature has menace and can't block until it leaves the battlefield. "Suspect it" after a target means that target: It Doesn't Add Up suspects the creature it returned. |
| **Suspected conditions: Repeat Offender, Rubblebelt Braggart** | "If it's not suspected" and "If ~ is suspected" are checked as the ability resolves. Repeat Offender's ability suspects it the first time and gives it a +1/+1 counter after that. |
| **Collect evidence: Forensic Researcher, Izoni, Sample Collector** | Collect evidence N exiles cards from your graveyard whose mana values total N or more. The engine picks them, the biggest first so the fewest leave. An ability that costs it is not offered when your graveyard totals less. "You may collect evidence 4. If you do, …" does nothing more if you can't. |
| **Optional evidence: Extract a Confession, Vitu-Ghazi Inspector** | The cast with evidence is offered beside the plain one when your graveyard totals enough. It exiles the cards as the spell is cast, and "if evidence was collected" is true only for that cast. |
| **The initiative: Avenging Hunter, Goliath Paladin, Aarakocra Sneak, Passageway Seer** | Taking the initiative puts The Initiative and Undercity in your command zone and moves your marker into Secret Entrance. At the beginning of your upkeep you venture again; when two rooms are below, you are asked which. A creature that deals combat damage to you takes the initiative for its controller, who ventures too. The last room, Throne of the Dead Three, completes Undercity. |
| **Until your next turn: Hag of Inner Weakness, Azorius Arrester, Lyev Skyknight, Martial Law** | "Gets -2/-1", "can't attack or block" and the like "until your next turn" last through every other player's turn and end as your next turn begins. "Can't attack this turn" and "can't attack or block this turn" read too. |
| **Punishers: Bellowing Mauler, Hag of Ceaseless Torment, Painful Quandary** | Each player asked chooses to lose the life or to discard a card or sacrifice the permanent the card names. The other choice is offered only to a player who can make it, and a player who can't is not asked. |
| **Venture into the dungeon: Nadaar, Cloister Gargoyle and 19 more** | The first venture asks which dungeon: Lost Mine of Phandelver, Dungeon of the Mad Mage or Tomb of Annihilation. Each later one asks which room when two are below. Each room's ability goes on the stack. In Undercity, a venture into the dungeon moves down Undercity. A dungeon completed counts for "as long as you've completed a dungeon". |
| **Completing a dungeon: Varis, Silverymoon Ranger; Dungeon Crawler** | "Whenever you complete a dungeon" triggers as your last room resolves, and works from the graveyard where the card says so (Dungeon Crawler returns to your hand). An opponent's completion doesn't trigger yours. |
| **For each opponent: Darksteel Splicer, Inspired Sphinx, Eccentric Pestfinder** | "For each opponent" counts the opponents still in the game as the effect resolves. In a four-player pod that is three; a player who has left is not counted. |
| **At the next end step: Deathknell Kami, Krovikan Elementalist, Slave of Bolas, Hungry for More** | "Sacrifice it at the beginning of the next end step" goes on the stack at the next end step. It sacrifices what "it" was: the card itself, or the creature the ability targeted. Tokens with "trample, lifelink, and haste" get all three. |
| **Graveyard targets by colour or list** | "Target blue or red creature card from your graveyard" and "target artifact, enchantment, or legendary card" offer only cards that fit; anything else is refused as a target. |
| **Tanglesap, Vine Snare, Harmless Assault, Hunter's Ambush** | Combat damage from the creatures in the group when the spell resolves is prevented for the rest of the turn; creatures outside the group deal theirs. |
| **Argothian Pixies, Wall of Putrid Flesh, Tresserhorn Skyknight** | Damage to it from the named kind of source (artifact creatures, enchanted creatures, creatures with first strike) is prevented; damage from anything else is dealt normally. |
| **Dreadful Apathy, Cooped Up, Sigarda's Imprisonment; Jinxed Idol** | The Aura's ability exiles the creature it is on. Jinxed Idol's ability gives the Idol to the opponent you choose, permanently. |
| **Rapid Decay, Decompose, Scarab Feast, Arashin Sunshield** | "Up to N target cards from a single graveyard": all the cards you pick must come from one player's graveyard; picks from two graveyards are refused. |
| **Timetwister, Echo of Eons, Reminisce, Feldon's Cane** | The hand and/or graveyard go into the library, the library is shuffled, and then any cards are drawn. |
| **Elusive Spellfist, Cunning Survivor, Taigam's Strike** | The creature gets the bonus and can't be blocked for the rest of the turn. |
| **Elvish Vanguard, Village Cannibals, Wirewood Savage** | "Whenever another Elf enters" counts any player's Elf, not only yours. |
| **Skullcrack, Combust, Pinpoint Avalanche, Flaring Pain** | "Damage can't be prevented this turn" switches off every prevention shield and protection's prevention until the turn ends; Combust's "the damage can't be prevented" does so for its own damage only. Skullcrack's "players can't gain life this turn" means any life gain that turn does nothing. |
| **Aquamoeba, Windreaver, About Face, Transmutation** | "Switch power and toughness" swaps the creature's final numbers, after every pump and counter, until end of turn. Switching twice puts them back. A creature switched to 0 toughness dies. |
| **Riku of Two Reflections, Mirari** | When you cast an instant or sorcery you are asked whether to pay {1} (Mirari: {3}) to copy it. Paying taps the mana for you; the copy can be pointed at new targets. |
| **Terrarion, Relic of Sauron, Smokebraider, Flamebraider** | "Two mana in any combination of colors": when you tap it you pick the pair you want (two of one colour, or one each of two). |
| **Seismic Stomp, Falter, Magmatic Chasm, Deluge** | "Creatures without flying can't block this turn" applies to the creatures without flying on the battlefield when it resolves; a creature without flying that arrives afterwards can still block. |
| **Nether Traitor** | While it is in your graveyard, each time another creature of yours goes there from the battlefield you are offered to pay {B} to bring it back. |
| **Brave the Elements, Akroma's Blessing, Sudden Demise, Searing Rays** | You are asked to choose a color as the spell resolves; the rest of the spell then uses that color. |
| **Crimson Acolyte, Willow Priestess, Teroh's Vanguard** | "Gains protection from red until end of turn": until the turn ends the creature can't be targeted, blocked, enchanted or damaged by anything red. |
| **Galvanize, Huatli's Spurring, You're Not Alone** | The bigger version goes to the same target you chose for the smaller one: only one of the two happens, never both. |
| **Court of Ire, Court of Grace, Frost Bite, Scute Swarm** | "If …, … instead": the condition is checked as the ability resolves, and only one of the two happens. Court of Ire deals 7 to the same target instead of 2 while you're the monarch. |
| **Avatar of Hope, Avatar of Fury, Avatar of Might, Avatar of Will** | The cost shown and charged is {6} less whenever the printed condition holds as you cast it (3 or less life, an opponent with seven or more lands, and so on). |
| **Thopter Spy Network, Automated Assembly Line** | "Whenever one or more artifact creatures you control deal combat damage to a player" triggers once per player hit, as long as at least one artifact creature was among the creatures that hit them. |
| **The Meathook Massacre, Kodama of the South Tree, Phalanx Tactics** | "Each creature gets …" and "each other creature you control gets …" apply to every creature in that group as the ability resolves. Creatures that arrive later in the turn are not affected. |
| **Torrent of Fire, Boon of Boseiju, Audience with Trostani, Shinestriker** | Counts made as the spell resolves: the colours among your permanents (each colour once; lands and colorless permanents add none), the different names among your lands, or the highest mana value among your permanents, noncreatures included. |
| **Fortifying Draught, Defiling Daemogoth, Midnight Snack** | "The amount of life you gained this turn" is all the life you gained this turn up to the moment it resolves, including life the same card just gave you. An opponent's gains never count. |
| **Evangel of Heliod, Master of Waves, Jacked Rabbit, Termagant Swarm** | "Create a number of tokens equal to …" counts as the ability resolves. "Equal to its own power" uses its current power, or, if it has died, its power as it last was on the battlefield. |
| **Dreamstealer, Needle Specter** | When it deals combat damage to a player, that player discards as many cards as the damage dealt, choosing which. |
| **Mind Sludge, Mind Burst, Honden of Night's Reach, Rakdos's Return** | The number of cards to discard is counted as the spell or ability resolves (your Swamps, your Shrines, the X you paid). The player discarding chooses which cards; if they hold fewer, they discard their whole hand. |
| **Kindle, Flame Burst, Accumulated Knowledge** | Count the copies already in graveyards as the spell resolves; the copy being cast is still on the stack and does not count itself. |
| **"X is 2 plus the number of …": Price of Progress, Welding Sparks, Bloodtithe Harvester** | The amount is worked out as the spell or ability resolves, sums and doubles included. |
| **Blossom Prancer, Rosecot Knight** | If you take nothing from the cards you look at (or there is nothing to take), you get the consolation instead: Blossom Prancer's 4 life, Rosecot Knight's +1/+1 counter. |
| **Dockworker Drone, Parish-Blade Trainee, Kinsbaile Borderguard** | When it dies, its counters (all of them, of every kind it had) go onto the creature you target, or are counted for the tokens it makes. |
| **Ward of Lights, Cho-Manno's Blessing, Pentarch Ward** | You choose a colour as the Aura enters; the creature has protection from that colour, and other Auras of that colour fall off while this one stays. |
| **White Ward and the Ward cycle** | The creature gets protection from the colour, which knocks off every other Aura of that colour, but the Ward itself stays on. |
| **"As long as": the Alara blades, Jace's Phantasm, Thieves' Guild Enforcer, Dawnglade Regent** | Checked continuously: the bonus is there exactly while the condition holds (another multicolored permanent, an opponent's graveyard of eight, being the monarch, two cards drawn this turn) and gone the moment it does not. |
| **Playing a land: Burgeoning, Horn of Greed, Dirtcowl Wurm** | Trigger when a land is played from hand as the turn's land drop, not when an effect puts a land onto the battlefield. Burgeoning lets you put a land onto the battlefield whenever an opponent plays one. |
| **"Whenever a creature you control is dealt damage", equipped creature** | Triggers each time damage lands on a creature that fits, including damage that kills it. Combat damage from several creatures at once is one event. |
| **"Whenever you sacrifice an artifact or creature" and kin** | Triggers once for each permanent you sacrifice that fits, even one that is both an artifact and a creature. "A nontoken permanent" ignores Treasures and other tokens; "a land" only lands. |
| **Militia's Pride, Mardu Ascendancy** | Trigger only for a nontoken creature you attack with; tokens attacking (including the ones these make) do not trigger them. A token "exiled at end of combat" leaves after combat damage, before your second main phase. |
| **Tokens that enter attacking: Hero of Bladehold, Captain's Claws, Skyknight Vanguard** | The tokens come in tapped and already attacking the same player as the creature that made them. They were never declared as attackers, so "whenever a creature attacks" abilities don't trigger for them. |
| **"For as long as ~ remains tapped": Tawnos's Weaponry, Mana Leech, Rust Tick, the Couriers, Dungeon Geists** | The effect lasts past the end of the turn and ends the moment the artifact untaps or leaves (or, for Dungeon Geists, stops being yours). Cards that say "You may choose not to untap ~" let you keep it tapped at your untap step to hold the effect. |
| **Coven and other conditions: Candlegrove Witch, Sand Strangler, Desert's Hold, Sigarda, Champion of Light** | Checked as the ability resolves. Coven counts different powers among your creatures; a full party is a Cleric, Rogue, Warrior and Wizard; "a Desert or a Desert card in your graveyard" looks in both places. |
| **"… unless you attacked this turn": Chart a Course, Anthropological Mission** | The discard is asked only if the condition is false when it resolves. Attack first and cast Chart a Course after combat, and you just draw two. |
| **"Then …" sentences: Caldera Pyremaw, Recoil, Survival Cache, Hour of Promise** | Each sentence happens in the order printed. "Then if you have more life than an opponent, draw a card" checks your life after the sentence before it, so the life you just gained counts. |
| **Anthems that count: Call for Unity, Joraga Warcaller, Thorin, King of Durin's Folk** | Every creature the anthem names gets the bonus once per thing counted, and the count changes as the board does: a new counter on Call for Unity grows the whole team at once. |
| **Sizes counted in tokens: Academy Instructor** | "Gets +1/+0 for each Officer token you control" counts only tokens: a nontoken Officer does not count. "Each token" counts Treasures and other noncreature tokens too. |
| **Counters on each: Blech, Loafing Pest** | A +1/+1 or -1/-1 counter goes on each permanent the card names as it resolves: a colour, a keyword, tokens, or a list of creature types, any of which counts. |
| **Tokens in "all" and "each": Sengir Autocrat, Drudge Spell** | "Destroy all creature tokens" and "for each token you control" look at whether each permanent is a token. A bare "tokens" includes Treasures, Food and other noncreature tokens. |
| **Edicts of any kind: Anowon, the Ruin Sage, Demon's Disciple, Tribute to the Wild** | "Each opponent sacrifices a creature token" or "an artifact or creature": each player picks one of their own that fits. A player with nothing that fits sacrifices nothing. |
| **Sacrifice "a creature or artifact", "a token": Harvester Troll, Undercity Eliminator, Gastal Blockbuster** | You are asked first whether to sacrifice, then offered only what fits: either kind for "X or Y", only tokens for "a token", only that subtype for "a Vehicle". "Another" never offers the card itself. |
| **X/X tokens: Miming Slime, Tumbleweed Rising, Seed Guardian, Mystic Genesis** | The token's power and toughness are worked out as the spell or ability resolves, from whatever it names: your biggest creature's power, a count, the mana value of the spell it countered. If X is 0 the token is made and dies at once. |
| **That spell's mana value: Bounteous Kirin, Erratic Cyclops, Manaplasm, Spell Swindle** | A cast trigger measures the spell you cast, X included. A counterspell that says "where X is that spell's mana value" measures the spell it countered, as it was on the stack. "The amount of mana spent" is what was actually paid. |
| **Counted against another player: Bishop of the Bloodstained, Burden of Greed, Guiltfeeder, Elvish Berserker** | "Target opponent loses 1 life for each …" asks for the opponent, then counts as it resolves. "They control" and "their graveyard" count the targeted player's, and "defending player controls" the player being attacked. "For each creature blocking it" counts the blockers once they are declared. |
| **Colours, keywords and counters in "all" and "each": Perish, Whirlwind, Armorcraft Judge, Aven Gagglemaster** | "Destroy all green creatures" checks each creature's colour as the spell resolves. "Creatures with flying" checks the keyword, and "with a +1/+1 counter on it" the counter, so a creature that lost flying or its counter is not counted. |
| **Domain: Wayfaring Giant, Kavu Scout, Strength of Unity, Leyline Binding, Stratadon** | Counts the basic land types among your lands: Plains, Island, Swamp, Mountain and Forest, each once however many lands have it. Sizes change as your lands do, and costs are cheaper when you cast the spell. |
| **Incubate: Ichor Drinker, Converter Beast, Phyrexian Awakening, Merciless Repurposing** | You get an Incubator artifact token with that many +1/+1 counters. Pay {2} on it to transform it: it becomes a 0/0 Phyrexian artifact creature, so the counters make it N/N. |
| **Die-roll tables: Recruitment Drive, Hoarding Ogre, Chaos Channeler, Nothic** | The die is rolled as the ability resolves; the log says the number, and the row of the table it falls in happens. |
| **Manifest: Soul Summons, Mastery of the Unseen, Sultai Emissary, Qarsi High Priest** | The top card of your library becomes a face-down 2/2. If it is a creature card you can turn it face up any time you have priority by paying its mana cost (the **Turn face up** button); anything else stays a 2/2. |
| **Coin flips: Goblin Archaeologist, Skyclaw Thrash, Frenetic Efreet, Stitch in Time** | The coin is flipped as the ability resolves; the log says who won or lost the flip, and only the matching "If you win / lose the flip" part happens. |
| **Populate: Rootborn Defenses, Druid's Deliverance, Trostani's Summoner** | You choose one of your creature tokens and get a token copy of it. With no creature token, nothing happens. |
| **Amass: "Amass Orcs 2", "amass Zombies 3"** | If you have no Army, a 0/0 black Army token of that type is created; then your Army (the largest, if you have several) gets that many +1/+1 counters and becomes that creature type as well. |
| **Goad: "goad target creature", "goad each creature your opponents control"** | Until your next turn, a goaded creature must attack each combat, and must attack a player other than you if it can. The creature shows who goaded it. |
| **"Whenever you attack while creatures you control have total power 8 or greater": Kirk, Hologram Janeway, Una Chin-Riley, Tactical Officer** | Triggers when you declare attackers if your creatures' power adds up to 8 or more then. |
| **Phantoms and their kin: Phantom Centaur, Ugin's Conjurant, Phytohydra, Phyrexian Hydra** | Damage dealt to them is replaced as printed: a Phantom loses one +1/+1 counter for each source that would damage it, the Conjurant loses as many counters as the damage, Phytohydra grows by it, and Phyrexian Hydra takes -1/-1 counters instead. |
| **"Choose target creature.": Grave Strength, Drown in Filth, Strength of Solidarity, Nibelheim Aflame** | You pick the creature as you cast the spell, and the rest of the spell happens to that creature. |
| **The Ring tempts you: Bilbo, Retired Burglar, Enraged Huorn, Claim the Precious, Call of the Ring** | Each time, you choose one of your creatures as your Ring-bearer and the Ring (shown in your command zone) gains its next ability. The Ring-bearer is legendary and can't be blocked by creatures with greater power; from the second time it loots when it attacks, and from the fourth its combat damage to a player costs each opponent 3 more life. From the third, a creature that blocks the Ring-bearer is sacrificed at end of combat. Cards that say "Whenever the Ring tempts you" (Faramir, Gandalf, Nazgûl) trigger each time. |
| **Decayed Zombies: Falcon Abomination, No Way Out, Rotten Reunion, Ghoulish Procession** | The Zombie tokens can't block, and any that attacks is sacrificed at the end of combat, after dealing its damage. |
| **Name a creature type: Kindred Dominance, Distant Melody, Roar of the Crowd, Raise the Palisade** | As the spell resolves the table asks which creature type (your own deck's types first, then the ones on the table); the spell then counts, keeps or hits exactly that type. |
| **Connive on a target: Mob Lookout, Villainous Hideout, Scorpion, Seething Striker** | You pick one of your creatures; you draw, then discard, and if the discard was not a land that creature gets a +1/+1 counter. |
| **X mana of one colour: Sanctum Weaver, Lotus Blossom, Wirewood Channeler, Deathbloom Ritualist** | Tapping offers each colour; the amount is counted as you tap (enchantments you control, petal counters, Elves, creature cards in your graveyard, or the creature's power). |
| **Mana equal to power: Viridian Joiner, Marwyn, the Nurturer, Bighorner Rancher** | These tap for as much mana as the creature's power (or the greatest power among your creatures), counted as they tap. |
| **Firebending: Fire Sages, Uncle Iroh, Zuko, Exiled Prince** | Attacking adds red mana that lasts until the end of combat. |
| **Unblocked tricks: Floral Spuzzem, Farrel's Zealot, the Laccoliths, Keeper of Tresserhorn** | "If you do, ~ assigns no combat damage this turn" works: the creature stays attacking and deals no combat damage. |
| **Domain, formidable, cohort: Gaea's Might, Tribal Flames, Atarka Beastbreaker, Drana's Chosen** | Domain counts the basic land types among your lands; formidable abilities are offered once your creatures' total power is 8 or more; cohort abilities tap another Ally. |
| **Bloodrush and renew: Ghor-Clan Rampager, Rubblebelt Maaka, Adorned Crocodile** | Bloodrush is used from your hand (discarding the card) on an attacking creature; renew is used from your graveyard (exiling the card), at sorcery speed. |
| **Boast: Hagi Mob, Usher of the Fallen, Fearless Pup** | A boast ability can be used once each turn, and only in a turn its creature attacked. |
| **Exhaust and "Activate only once": Greenbelt Guardian, Keen Buccaneer, Camera Launcher** | These abilities can be used once per permanent; a permanent that leaves and comes back may use it again. |
| **Extra turns: Time Walk, Time Warp, Temporal Manipulation, Beacon of Tomorrows** | "Take an extra turn after this one" works, for you or a target player; several are taken newest first, and the turn order then resumes where it left off. |
| **Returns with haste: Grave Upheaval, Kami of Industry, Footsteps of the Goryo** | A creature returned "with haste" keeps it for as long as it stays; "exile/sacrifice it at the beginning of the next end step" now follows a return too. Fixed: "Return … It gains haste until end of turn" gives the haste to the creature (it went to the spell before). |
| **Suspend spells that come back: Arc Blade, Inspiring Refrain, Reality Strobe** | After resolving they go to exile with three time counters and are cast again when the last one comes off, as printed. |
| **Bolster: Abzan Skycaptain, Anafenza, Kin-Tree Spirit, Abzan Advantage** | Bolster N puts its counters on your creature with the least toughness (you choose between ties); "put a +1/+1 counter on a creature you control" lets you choose which. |
| **Can't attack or block alone: Ember Beast, Mogg Flunkies, Jackal Familiar** | These creatures can only attack, or block, together with another creature; a lone declaration is refused, and the bot keeps them home rather than sending them in alone. |
| **Life-gain replacements: Boon Reflection, Angel of Vitality, Tainted Remedy, Sulfuric Vortex** | "You gain twice that much life", "that much life plus 1", an opponent's gain becoming a loss, and "gains no life" now apply to every life gain, lifelink included. |
| **Keyword anthems and player hexproof: Empyrean Eagle, Leyline of Sanctity, Ivory Mask** | "Other creatures you control with flying get +1/+1" grows exactly the creatures that fly right now; "You have hexproof" keeps opponents' spells and abilities off you, and "You have shroud" keeps everyone's off. |
| **Equipment and Aura combat lines; anybody's attack: Sigil of Valor, Luminous Wake, Duelist's Heritage, Archon of Redemption** | "Equipped creature attacks alone", "enchanted creature attacks or blocks", "equipped creature blocks or becomes blocked", "one or more creatures attack", "a player attacks" and "~ or another creature you control with flying enters" now trigger. |
| **Untap watchers: inspired, Key to the City, Wake Thrasher; enchantment creature tokens** | "Whenever ~ becomes untapped" (also during the untap step, put on the stack in the upkeep) and "a permanent you control becomes untapped" now trigger; "enchantment creature token" makes a token that is both. |
| **Face-up watchers: Aphetto Runecaster, Aven Farseer, Bonethorn Valesk, Pine Walker** | "Whenever a permanent is turned face up" and "~ or another creature you control is turned face up" now trigger. |
| **Graveyard watchers: The Haunt of Hightower, Marionette Apprentice, Vat of Rebirth, Prowess of the Fair** | "A card is put into an opponent's graveyard from anywhere", "another creature or artifact you control is put into a graveyard from the battlefield" and "~ or another artifact you control" now trigger. |
| **Board tap and leave watchers: Gideon's Avenger, Magda, Ninth Bridge Patrol, Imperial Cosmographer** | "Whenever a creature an opponent controls becomes tapped", "a Dwarf you control becomes tapped", "another creature you control leaves the battlefield [without dying]" and "a token you control leaves" now trigger. |
| **Cast watchers: Reki, Matterbending Mage, The Circle of Loyalty** | "Whenever you cast a legendary spell", "a spell with {X} in its mana cost" and "a spell from exile" now trigger for exactly those spells. |
| **Explore watchers: Lurking Chupacabra, Wildgrowth Walker, Shadowed Caravel** | "Whenever a creature you control explores" triggers once for each explore, whether the revealed card was a land or not: Lurking Chupacabra shrinks an opponent's creature, Wildgrowth Walker gains you 3 life. |
| **Attack watchers: Argent Dais, Long-Range Sensor** | "Whenever two or more creatures attack" (anybody's) and "Whenever you attack a player" (not only planeswalkers) now trigger on the declaration. |
| **"For the first time each turn": Cleric of Life's Bond, Vanguard Seraph, Valiant Rescuer** | "Whenever you gain life for the first time each turn", the Valiant cards' "becomes the target of a spell or ability you control for the first time each turn", "attacks for the first time each turn" and the rest trigger once a turn, on the first such event. |
| **The Eldrazi shuffle and the Colossus: Kozilek, Ulamog, Blightsteel Colossus, Progenitus** | Kozilek, Butcher of Truth and Ulamog, the Infinite Gyre shuffle their owner's graveyard into the library whenever they reach a graveyard from anywhere (destroyed, milled or discarded). Blightsteel Colossus, Darksteel Colossus and Progenitus never reach the graveyard at all: they are shuffled into the library instead. "Whenever a land card is put into your graveyard from anywhere" (Skola Grovedancer, Slogurk) works too. |
| **Damage to players from any source: Niv-Mizzet, Visionary; Chandra's Spitfire; Farsight Mask** | "Whenever a source you control deals noncombat damage to an opponent" (burn spells included), "Whenever an opponent is dealt noncombat damage", "Whenever a source an opponent controls deals damage to you" and "Whenever you're dealt damage" now trigger, with "that many" as the damage. Niv-Mizzet draws two for a Shock to the face. |
| **"Your first instant or sorcery spell each turn": Aquatic Alchemist, Storm-Kiln Artist** | Counted among your instants and sorceries only: casting a creature first does not use it up, and the second instant of the turn does not trigger it again. |
| **Death triggers in a board wipe: Blood Artist, Zulaport Cutthroat, Harvester of Souls** | A creature with "whenever another creature dies" (or "a creature you control dies") that is destroyed in the same wipe as the others now sees every one of them go, as the rules say: Blood Artist in a Wrath with four other creatures drains five times, not once. And death triggers can now name a colour, "legendary", "nontoken", "a creature token", "an opponent controls", "you own", or "with power 4 or greater". |
| **Entry triggers with a colour, token or mana value: the Denizens, Anointer Priest, Arcbound Crusher** | "Whenever another white creature you control enters", "a colorless creature", "a legendary creature", "a creature token you control", "a creature with mana value 6 or greater enters" and "another artifact enters" (anybody's) now trigger for exactly what they name. |
| **"Player or battle" wordings: Aetherblade Agent, Jeska and Kamahl, Thorin** | Cards printed since battles were introduced say "deals combat damage to a player or battle" or "target opponent, battle, or planeswalker". They now work, with players and planeswalkers as the choices. Battles themselves are not playable yet (they wait on the card import's defense values), so none can be on the battlefield; a "battle card" in a graveyard is still a card and is left as printed. |
| **"That many" after a batch: Woodland Champion, Ingenious Artillerist** | "Whenever one or more tokens you control enter, put that many +1/+1 counters on Woodland Champion" counts the tokens that arrived together: three Saprolings, three counters. Ingenious Artillerist deals that much damage to each opponent for the artifacts that entered, and the same count works after "one or more creatures die". |
| **Bot: Chimeric Idol and other animations with a second clause** | An ability that taps your lands (or does anything else) and also turns its permanent into a creature is now treated as an animation by the bots: they press it only when there is an attack or a block to make, and never twice. Before, a bot could press Chimeric Idol's {0} ability over and over. |
| **"Whenever one or more … enter": Welcoming Vampire, Tocasia's Welcome** | Abilities that watch for one or more creatures, tokens, artifacts, enchantments or lands entering trigger once for everything that arrives together: a spell that makes three tokens is one trigger, not three. "Other", "nontoken", "you control", a creature type ("other Elves") and "with power 2 or less" / "mana value 3 or less" are honoured. |
| **Cards that are two characters: Falcon and Redwing, The Duras Sisters, David and Carol Marcus** | A card whose name is a pair or a crowd and says "When Cloak and Dagger enter" or "Whenever Bebop & Rocksteady attack or block" now has those abilities, the same as any other card. |
| **Mana doublers: Mana Flare, Heartbeat of Spring, Zendikar Resurgent, Mirari's Wake** | With a Mana Flare out, every land any player taps for mana makes one more of the same mana, in the auto-tapper, the dimmed pips and when tapped by hand; a dual land makes two of whichever colour you tap it for. Zendikar Resurgent and Mirari's Wake do it for your lands only, and Keeper of Progenitus only for Mountains, Forests and Plains. |
| **Upkeep taxes in life, and taxes that tap: Carnophage, Sangrophage, Vile Consumption** | "At the beginning of your upkeep, tap Carnophage unless you pay 1 life" asks you each upkeep: pay the life and it stays untapped, or decline and it is tapped (and kept). "Sacrifice … unless you pay 2 life" and "tap … unless you pay {3}" (Heavyweight Demolisher) work the same way, and a price you cannot pay is not asked. |
| **Abilities given to artifacts and enchantments: Kataki, Galazeth Prismari, Energy Flux** | "All artifacts have …", "Artifacts you control have …", "All enchantments have …" and "Other enchantments have …" now hand their ability to exactly those permanents. With Kataki, War's Wage out, each player is asked in their own upkeep to pay {1} for each artifact or sacrifice it. Galazeth Prismari's artifacts tap for mana for instants and sorceries. |
| **Kickers paid in a sacrifice or life: Vicious Offering, Final Flourish, Rushing River, Phyrexian Scuta** | "Kicker—Sacrifice a creature.", "Kicker—Sacrifice a land.", "Kicker—{2}{R}, Sacrifice a land." and "Kicker—Pay 3 life." are offered as a second cast when you have something to sacrifice (or the life to pay), and the table asks which permanent goes as you cast it. Vicious Offering kicked gives -5/-5 instead of -2/-2, Phyrexian Scuta kicked enters with two +1/+1 counters. |
| **Kicked halves that point back: Gift of Growth, Colossal Growth, Dauntless Unity** | A kicker or gift that adds to what the spell already does now works when it names the same thing again: "that creature also gains hexproof" (Shell Shield, Crumb and Get It), "those creatures get +2/+1 instead" (Dauntless Unity, Marsh Casualties), "they get +1/+1" (Savage Offensive), "Blooming Blast also deals 3 damage to that creature's controller". Gift of Growth kicked still untaps its creature and gives +4/+4 in place of +2/+2. The spell asks for the same targets kicked or not. |
| **More Aura hosts: Utopia Sprawl, Ossification, Aether Meltdown** | Auras that enchant "land you control", "basic land you control", a Forest, "artifact or creature", "creature or Vehicle" or a planeswalker now cast onto exactly those. Ossification, Dimensional Exile and Hardlight Containment attach and also exile an opponent's creature until the Aura leaves. |
| **Multikicker: Everflowing Chalice, Wolfbriar Elemental, Lightkeeper of Emeria** | Offered once for each number of kicks your mana can pay ("multikicker x1", "x2", ...). Everflowing Chalice enters with that many charge counters and taps for that much colourless, Wolfbriar Elemental makes that many Wolves, and so on. |
| **Double kicker: Archangel of Wrath, the Battlemages** | "Kicker {B} and/or {R}" is offered as four casts: neither kicker, either one, or both. Archangel of Wrath deals 2 damage if kicked and 2 more if kicked twice, and each Battlemage does what the kicker you paid says. Two "when this enters" abilities that both need targets now each ask you for theirs. |
| **Land tokens: Overlord of the Hauntwoods, Generated Horizons, Stable Wormhole** | "Everywhere" arrives tapped as a land of every basic land type and taps for any colour. A Planet token taps for any colour through its own ability, and a Forest token is a Forest. Overlord of the Balemurk returns only a non-Avatar creature (or a planeswalker) card. |
| **Impending: Overlord of the Mistmoors, Floodpits, Boilerbilges** | Offered twice: for its full cost as a creature, or for its impending cost. Cast for impending, it enters with its time counters and is not a creature (its enter ability still happens). One counter comes off at each of your end steps, and when the last is gone it becomes a creature. |
| **Gift (Bloomburrow): Into the Flood Maw, Mind Spiral, Nocturnal Hunger, Wildfire Howl** | A gift spell is offered twice: as printed, and "with gift" at no extra cost. With the gift, the opponent gets it first (draws a card, or gets a Fish, Food, Treasure or Octopus), then the spell does its "if the gift was promised" version. In a game with more than one opponent you choose who gets it. |
| **Kicker with its own targets** | A kicker spell whose kicked text points at something else ("If this spell was kicked, instead return target nonland permanent …", "… tap target creature an opponent controls") is offered as two casts. The kicked cast asks for the kicked targets, and the plain cast for the ordinary ones. "If this spell wasn't kicked, …" happens only on the plain cast. |
| **Champion (Changeling Titan, Wren's Run Packmaster, Boggart Mob)** | When it enters, you pick another creature of the named kind you control to exile (even one with hexproof), or pick none and it is sacrificed. When the champion leaves the battlefield, the exiled card comes back under its owner's control. |
| **Graft (Simic Initiate, Aquastrand Spider, Cytoplast Manipulator)** | The creature enters with its +1/+1 counters. Whenever another creature enters, you are asked whether to move one of them onto it. A moved counter is not "put" on the creature, so Hardened Scales and Doubling Season do not add to it. |
| **Typed equip: Blackblade Reforged, Dúnedain Blade, Commander's Plate** | "Equip legendary creature {3}", "Equip Human {1}", "Equip commander {3}" and the like are their own equip abilities, offered only onto a creature with that quality, beside the card's ordinary equip. |
| **"Partner with <name>"** | When a commander with "Partner with" enters, you choose a player, and that player may search their library for the named partner and put it into their hand. |
| **"Whenever this creature attacks a player, if no opponent has more life than that player"** | Fires only when the attack is at a player (not a planeswalker) who has at least as much life as each of your other opponents, checked as it triggers and again as it resolves. Guild Artisan's Treasures and Sword Coast Sailor's unblockability work on your commander. |
| **Backgrounds: "Commander creatures you own have …"** | A Background gives its ability or bonus to your commander on the battlefield, even while an opponent controls it, and to none of your other creatures. Flaming Fist, Candlekeep Sage, Far Traveler and Clan Crafter work in full; the rest work as far as their quoted ability does. |
| **Wild Growth, Utopia Sprawl, Crypt Ghast, Leyline of Abundance** | A land under Wild Growth (or Overgrowth, Wolfwillow Haven, Utopia Sprawl) makes its extra mana every time it is tapped for mana, whether you press it or the auto-tapper does: a Forest under Wild Growth is two green, and a dual land under it is one of its colours plus green. Crypt Ghast adds {B} to each Swamp you tap, Nissa {G} to each Forest, Leyline of Abundance {G} to each creature. The dimmed pips count it. |
| **Reflecting Pool, Mox Amber, Plaza of Heroes, Mithril Coat** | Reflecting Pool (and Naga Vitalist, Incubation Druid, Horizon of Progress, Cactus Preserve, Harvester Druid) taps for any type of mana a land you control could make, colourless included; another Reflecting Pool adds nothing. Mox Amber taps for a colour of a legendary creature or planeswalker you control, Plaza of Heroes for a colour of any legendary permanent you control. Mithril Coat and Mjolnir attach themselves only to a legendary creature you control. |
| **Idol of Oblivion: "Activate only if you created a token this turn"** | The ability is offered only on a turn you have made a token. |
| **The Great Henge: "{T}: Add {G}{G}. You gain 2 life."** | Tapping it adds the mana and gains the life at once, as a mana ability: nothing goes on the stack. |
| **Explore, Sensei's Divining Top** | "You may play an additional land this turn" lets you play one more land this turn. The Top draws you a card and then goes on top of your library. |
| **Vito, Sanguine Bond, Howling Mine, Rites of Flourishing** | "Whenever you gain life, target opponent loses that much life" takes exactly what you gained, each time you gain it (with Exquisite Blood it loops, one trigger at a time, so you can see each lap). Howling Mine and its kin give every player one more card in their own draw step (Font of Mythos two). Rites of Flourishing gives every player a second land drop on their own turns. |
| **Snarls, Choked Estuary, Port Town** | "You may reveal an Island or Swamp card from your hand. If you don't, it enters tapped": the reveal is made for you whenever you can, so the land enters untapped if you hold a card of either kind. When you don't, the land button says so before you play it: **enters tapped: no Island or Swamp card in your hand to reveal**. |
| **Authority of the Consuls, Thalia, Heretic Cathar, Blind Obedience** | Your opponents' creatures (and, for Thalia, nonbasic lands; for Blind Obedience, artifacts) enter tapped, however they arrive: cast, played, or put onto the battlefield. Yours are untouched. |
| **Grand Abolisher, Teferi, Time Raveler, Rule of Law, Deafening Silence, Dosan** | The table enforces the limit and says who set it: a card you may not cast is not offered, and its reason names the permanent (for example **Rule of Law: no more than one spell each turn**). Under Grand Abolisher an opponent can neither cast spells nor use abilities of their artifacts, creatures or enchantments during the Abolisher's controller's turn; under Teferi they cast only at sorcery speed. |
| **Kessig Wolf Run, Treasure Vault, Fiend Artisan: abilities with {X} in the cost** | Tapping the ability opens the same X picker a Fireball does, starting at the most you can pay (the land or artifact paying with its own {T} is not counted). Pick X, then the target; the X is paid with the rest of the cost and the log shows it, for example **(X=2)**. |
| **Silence, Orim's Chant** | For the rest of the turn the barred player's spells are not offered, and the reason says **you can't cast spells this turn**. Next turn it is gone. |
| **Mother of Runes, Gods Willing, Benevolent Bodyguard** | After you pick the creature, the table asks which colour as it resolves (white, blue, black, red or green), and the creature has protection from that colour until end of turn. |
| **Leyline of Anticipation, Vedalken Orrery, Yeva** | The spells they name are offered whenever you hold priority, on anyone's turn and with things on the stack, as if they had flash. Only your own Leyline counts for you. |
| **The Swords (Feast and Famine, Fire and Ice, and the rest)** | The equipped creature gets the bonus and protection from both colours, and the hit trigger does all of what it prints: Feast and Famine's discard and untap, Fire and Ice's 2 damage and card. |
| **Tribute to Hunger: "Target opponent sacrifices a creature. You gain life equal to that creature's toughness"** | The toughness of the creature they chose to sacrifice, as it was just before. |
| **Chastise, Sever Soul: "Destroy target creature. You gain life equal to its power"** | The creature's power as it last was, pumps included, even though it is gone by then; if it is still there, its power now. |
| **"Put an oil counter on target artifact you control"** | The oil (or charge) counter goes on the permanent you choose, for the cards that count them. |
| **Oil counters and other counters of a card's own: "~ enters with three oil counters on it"** | The counters are on it as it arrives (and -1/-1 counters shrink it); the card's own abilities spend or count them. |
| **Gust of Wind, Prehistoric Turtlesaurus: "if you control a creature with flying / with a +1/+1 counter on it"** | Checked against your creatures as you cast or activate (one keyword, a counter, or a size). |
| **Ghalta: "where X is the total power of creatures you control"** | The power of your creatures added up as the spell is cast or the effect happens ("with flying" and "other" where printed). |
| **Grisly Salvage: "Reveal the top five … You may put a creature or land card from among them into your hand"** | You choose at most one card of the kind printed; the rest go where the card says. |
| **Territory Culler: "… If you don't put the card into your hand, you may put it into your graveyard"** | When you don't take the card, or it isn't the kind the card wants, you're asked whether to put it into your graveyard (or on the bottom, where printed). |
| **Risen Reef: "… If you don't put the card onto the battlefield, put it into your hand"** | The top card you decline, or that is not the kind the card wants, goes where the card says: your hand or the bottom of your library. |
| **Kinship** | At your upkeep the table asks whether to reveal the top card of your library, but only when it shares a creature type with the card (changelings always do); revealing it gives the kinship bonus. |
| **Clash: "Clash with an opponent. If you win, …"** | You and the next opponent each see the top card of your library and choose whether to keep it on top or put it on the bottom. The higher mana value wins (a tie loses), and what the card does on a win, or "otherwise", happens then. **Not automatic yet:** choosing which opponent in a pod; it is always the next one in turn order. |
| **Battle Strain: "Whenever a creature blocks, …"** | Fires once for each blocking creature, and only for the side the card names ("a creature you control", "an opponent controls", "another"). |
| **Ankh of Mishra, Insolence: "deals 2 damage to that land's controller"** | Whoever controls the land that entered, or the enchanted creature that became tapped, takes the damage. |
| **Keyrunes, Monuments, Guardian Idol: "~ becomes a 2/2 … artifact creature until end of turn"** | Press the ability and the artifact is that creature, with the printed colours, creature type and keywords, until end of turn. It is still an artifact. |
| **Brokers Initiate, Dragonsoul Knight: "~ has base power and toughness 5/5 until end of turn"** | The same new body on the creature whose ability it is, until end of turn. |
| **Humble, Diminish, Mordenkainen's Polymorph: "has base power and toughness 0/1", "loses all abilities", "becomes a Dragon"** | The creature is that size until end of turn, with pumps still added on top, has no abilities if the card says so, and is the new creature type and colour where printed. The computer treats a small or blank body as removal and a big one as a gift. |
| **Lightning Volley, Resuscitate: "Until end of turn, creatures you control gain "…""** | Every creature you control as the spell resolves has the quoted ability until end of turn (Brawl's "all creatures" gives it to everyone's). A creature that arrives afterwards does not. |
| **Charming Prince, Despotic Scepter: "target creature you own"** | Only cards you own can be chosen, wherever they are on the battlefield: a creature of yours that an opponent took can be, and one you took from them cannot. |
| **Astral Slide, Carrion Imp: "You may exile target creature. If you do, …"** | You choose the target as the trigger goes on the stack and answer yes or no when it resolves. The second half happens only if the first one did something (a creature that was already tapped cannot be tapped again), and "that card" or "its mana value" means the card the first half moved. |
| **Supernatural Stamina, Banishing Knack: "Until end of turn, target creature gains "…""** | The creature you aim at has the quoted ability until end of turn: its own trigger (it comes back when it dies) or an ability on its row you can use (tap it to bounce a permanent), along with any bonus the card prints. **Not automatic yet:** the same grant after another sentence ("Untap that creature. It gains …"), or to several creatures. |
| **False Demise, Avacyn: "When … dies, return that card to the battlefield …"** | The creature that died comes back from the graveyard (tapped, or at the next end step, where the card says so), under its owner's control or yours, as printed. A card that leaves the graveyard first stays where it went. |
| **Flickerwisp, Voidwalk, Argent Sphinx: "Exile … Return it to the battlefield … at the beginning of the next end step"** | The card is exiled now and listed under **later** until the next end step (anybody's), when it comes back under its owner's control (or yours, where the card says so). A card that leaves exile before then stays where it went. **Not automatic yet:** the tapped return, and "the exiled cards" in the plural. |
| **Flame Wave: "… to target player or planeswalker and each creature that player or that planeswalker's controller controls"** | The player you aim at (or the planeswalker's controller) and each of their creatures, all at once. |
| **Blightning: "That player or that planeswalker's controller discards two cards."** | The player you aimed at, or the controller of the planeswalker you aimed at, is the one asked to discard. |
| **"Target player discards two cards at random"** | Hymn to Tourach, Mind Twist: the cards go from the target's hand at random, with no question asked. |
| **"Target player draws X cards"**, **"You gain X life and draw X cards"** | Braingeyser, Stroke of Genius, Sphinx's Revelation: the X you paid, drawn before anything that comes after it. |
| **"Target player loses X life", "You gain X life", "Target player mills X cards"** | X is the X you paid (or, on an enters ability, the X the permanent was cast for). **Not automatic yet:** a morph cost with {X} in it (Warbreak Trumpeter). |
| **"Search your library for an instant or sorcery card with mana value 1"**, **"a basic land card or Gate card"** | A search for exactly one mana value, or for either of two kinds of card, offers only those. |
| **Maze of Ith: "Untap target attacking creature. Prevent all combat damage that would be dealt to and dealt by that creature this turn."** | The attacker you choose is untapped and neither deals nor takes combat damage; the same for a creature that shields itself ("… dealt by ~ this turn"). |
| **"Create a 0/0 Fractal creature token. Put three +1/+1 counters on it."** | The counters go on the token just made, not on the card that made it. |
| **"Put X +1/+1 counters on target creature", "…, where X is the number of lands you control", "… for each creature card in your graveyard"** | The counters are the X you paid, or the count as the spell resolves. |
| **Creeping Tar Pit: "… It's still a land. It can't be blocked this turn."** | The land animates and is unblockable for the turn. |
| **Raging Ravine: "… creature with "Whenever this creature attacks, put a +1/+1 counter on it.""** | A creature land that grants itself an ability has it for as long as it is animated, and loses it at end of turn. **Not automatic yet:** Lavaclaw Reaches, Restless Spire, Wandering Fumarole, whose granted abilities are not read. |
| **"Target land you control becomes a 4/4 Elemental creature with haste until end of turn. It's still a land."** | Elemental Uprising, Clan Guildmage, Animate Land: the land you choose becomes that creature for the turn and keeps tapping for mana. |
| **"Enters with a +1/+1 counter on it for each other creature you control"** | Counted as it arrives: other creatures, creature cards in your graveyard, creatures that died this turn. |
| **"Enters with two +1/+1 counters on it if you attacked this turn"** | Raid, morbid, revolt and "if an opponent lost life this turn": the counters are there as it arrives when the turn has done the thing, and not otherwise. |
| **"Target nonartifact, nonblack creature"** | Terror and the rest: every negation in the list applies, so the black creature and the artifact creature cannot be chosen. |
| **"A creature card with power 2 or less"** | Searches and "look at the top N" digs that bound the card by power or toughness, as well as mana value, offer only the cards that fit. |
| **Discover N** | Trumpeting Carnosaur, the Hidden lands, Chimil: cards are exiled off the top until a nonland card of mana value N or less turns up; you may cast it for free, or decline and it goes to your hand. The rest go to the bottom. **Not automatic yet:** "discover X, where X is …". |
| **Mercenary tokens: "{T}: Target creature you control gets +1/+0 until end of turn. Activate only as a sorcery."** | A token whose quoted ability is two sentences gets both: the Mercenary pumps at sorcery speed only. |
| **"Gain control of target creature for as long as you control ~"**, "… as long as ~ remains on the battlefield", "… remains tapped" | Sower of Temptation, Dragonlord Silumgar, Master Thief: the creature is yours while the terms hold, and goes back the moment they fail: the source leaves, changes hands, or untaps. If the source is gone before the ability resolves, nothing changes hands. Helm of Possession and Willow Satyr stay tapped through your untap step while they hold something ("You may choose not to untap ~"), and untap otherwise. **Not automatic yet:** being asked, so you cannot untap one early to give the creature back. |
| **"Whenever a Dragon you control enters, you may pay {R}. If you do, return Spit Flame from your graveyard to your hand"** | An instant or sorcery whose trigger works from the graveyard asks when it fires and comes back on a yes. Punishing Fire too: "whenever an opponent gains life" now triggers. |
| **"Mill three cards. You may put a land card from among them into your hand"** | The cards are milled first; then you may take one of the right kind from among those cards. |
| **"Put a +1/+1 counter on each creature you control with a +1/+1 counter on it"**, "on enchanted creature" | Counters on every creature in the named set, or on the creature the Aura or Equipment is attached to. |
| **"Look at the top card of your library. If it's a land card, you may put it onto the battlefield"** | Asked only when the top card is of that kind; otherwise it stays on top. |
| **"That artifact's controller", "that enchantment"** | A later sentence can name the artifact, enchantment, land or planeswalker targeted earlier, or its controller. |
| **"Until end of turn, you don't lose this mana"** | The mana the effect added stays in the pool from step to step until the turn ends. |
| **Shield counters** | Damage or destruction that would hit the permanent removes a shield counter instead. |
| **Keyword counters ("a flying counter")** | A creature with a keyword counter has that keyword for as long as the counter stays. |
| **"Target attacking creature gets +1/+1 for each …", "target creature with flying loses flying"** | The same one-target vocabulary for counted pumps and keyword losses. |
| **"Another target attacking creature gains flying until end of turn"** | Keyword grants to any one target creature: attacking, another, with a counter, legendary, a tribe. |
| **"Whenever ~ phases in / phases out"** | The permanent's own triggers when it phases, including at the untap step and from the phased-out side. |
| **"That player loses half their life, rounded up"** | Half the life total as it resolves, rounded as printed. Also "that player sacrifices two permanents" and "loses that much life". |
| **"If you don't control an Ogre", "if you control the creature with the greatest power"** | Both conditions are checked against the battlefield when they come up; a tie for the greatest counts. |
| **"Draw a card if you control an artifact"** | A condition at the end of a sentence is checked when it resolves; nothing happens if it is false. |
| **"Each opponent sacrifices a creature with the greatest power"** | Each opponent sacrifices one of their own biggest (ties are their choice); the mana value form works the same way. |
| **"One or two target creatures"** | Choose one or two; the spell can't be cast with none, and needs at least one legal target to be cast at all. |
| **Phasing** | A permanent with phasing phases out at its controller's untap step and back in at the next one, alternating. Granted phasing works the same way. |
| **"Target opponent gets two poison counters", "each opponent gets a poison counter"** | Poison from a spell or ability, counted toward the ten-poison loss the same way toxic and infect are. |
| **"Whenever a creature you control becomes the target of a spell or ability an opponent controls"** | Fires for any of your permanents that match: tribe, counters and "instant or sorcery" are checked when it is targeted. "That player" is whoever targeted it. |
| **"You gain life equal to its toughness" on entries, deaths, attacks and hits** | Measured on the creature the trigger is about: live while it is on the battlefield, as it last was once it has died. |
| **Increment** | When you cast a spell that cost more mana than the creature's power or its toughness, the creature gets a +1/+1 counter. |
| **"Counter target spell an opponent controls" / "that targets you"** | Spell targets can name whose spell it is and what it is aimed at: "spell you control", "spell an opponent controls", "spell that targets you" and "spell that targets a permanent you control" each offer only those spells. |
| **Hellfire Mongrel, Lavaborn Muse, Paupers' Cage** | On each opponent's upkeep, they check that player's hand size; with few enough cards, the damage happens. |
| **"If there is no monarch", "if you have the initiative", "if no creatures are on the battlefield", hand-size checks** | Checked when the ability triggers and again when it resolves. |
| **"If it had counters on it" (Basri's Lieutenant, Chronozoa)** | Checked against the counters the creature had as it died. "Counters" with no kind means any counter. |
| **Bridge from Below and "if ~ is in your graveyard"** | These abilities work only while the card is in your graveyard: Bridge from Below makes a Zombie when your nontoken creature dies, and exiles itself when an opponent's creature dies. If the card leaves the graveyard before the ability resolves, nothing happens. |
| **"Legendary creature card", "noncreature, nonland card" and similar** | Card choices from a graveyard, a library or a hand that combine words ("artifact creature", "Zombie creature", "multicolored") offer only cards that are all of them. |
| **"With flying an opponent controls", "attacking or blocking … with flying", "power less than or equal to this creature's"** | Each of these target phrases offers exactly what it says. The power comparison uses both creatures' power right now. |
| **More target words** | "Target nontoken creature", "target non-Human creature", "target monocolored creature", "target face-down creature", "target nonattacking creature" and "target creature with a +1/+1 counter on it" offer only the creatures that fit, checked as they are right now. |
| **"Other than ~" and "green or white" targets** | "Target creature other than Faceless Butcher" can be any creature but the card itself. "Target green or white creature" offers creatures of either colour. |
| **Tidehollow Sculler and Mesmeric Fiend** | On entering, you look at the opponent's hand and exile a nonland card from it. When the creature leaves the battlefield, that card goes back to its owner's hand. Removing the creature before its entry ability resolves keeps the card exiled for good, as in paper. |
| **"Whenever a creature you control with … attacks" / "with a counter on it"** | Attack triggers can name the attacker: with a +1/+1 counter, with any counter, with flying, with power or toughness above or below a number. "With a counter on it" means any kind of counter. |
| **"That many" after a hit** | After "deals combat damage to a player", "you mill that many cards", "you and that player each draw that many cards", "target opponent loses that much life" and "it deals that much damage to each other opponent" all use the damage dealt. |
| **Phyrexian Mite tokens (toxic, quoted abilities on tokens)** | "Create a Phyrexian Mite … with toxic 1 and \"This creature can't block.\"" makes a token that cannot block and gives a poison counter when it hits a player. Tokens made "with" a quoted ability (the Pest's life gain on death) have that ability. |
| **Basic land types in card choices** | "Reveal a Goblin, Swamp or Mountain card" and "a Lesson, Saga, or Shrine card" now offer exactly those cards, the same as a card type does. |
| **State triggers ("When you control no Islands, sacrifice ~")** | Checked after every action. As soon as you control no Islands (or Swamps, artifacts, other creatures, and so on), the sacrifice goes on the stack, once, and the card leaves when it resolves. "When there are no creatures on the battlefield" counts every player's creatures. |
| **"Whenever a Samurai or Warrior you control attacks alone" / "a player casts their second spell each turn"** | The first fires when one creature of either type is the only attacker. The second fires on any player's second spell of the turn, counted for that player; the "an opponent" version ignores your own. |
| **Expend ("Whenever you expend 4")** | Counts the mana you spend casting spells each turn and fires when the total reaches the number, once per turn. Mana spent on activated abilities does not count. |
| **"Whenever ~ enters or deals combat damage to a player" / "a creature deals combat damage to you" / "a token you control enters"** | The first fires on entering and again on each hit. The second fires for the defending player when a creature hits them, not when it hits their planeswalker. The third fires for each token that enters under your control. |
| **"Whenever one or more other creatures die"** | Morbid Opportunist and its family fire once per batch of deaths, so a wrath counts as one. "Other" leaves the card itself out, but a Morbid Opportunist that dies in the wrath still sees the others go. "Nontoken", "you control" and "your opponents control" are checked against the creatures that died. |
| **"Whenever an opponent loses life"** | Exquisite Blood and its family fire whenever an opponent loses life, from damage or from "loses N life", and "that much" is the amount lost. Poison counters are not life loss. "Whenever you lose life" is the same for your own losses. |
| **"When enchanted creature becomes the target of a spell or ability" / "Whenever ~ blocks a creature with flying"** | An Aura such as Ice Cage goes when anything targets its creature, including another Aura being cast on it. "A spell" alone ignores abilities. A creature that rewards blocking a flier checks the attacker as the block is made. |
| **"Whenever you commit a crime"** | You commit a crime when a spell you cast or an ability you activate or put on the stack targets an opponent, something an opponent controls (a permanent, a spell or an ability), or a card in an opponent's graveyard. It fires once per spell or ability, however many of its targets count. "Whenever an opponent commits a crime" is the same from their side. |
| **"Whenever a creature attacks you [or a planeswalker you control]"** | Fires once for each creature attacking you, and with "or a planeswalker you control" also for each one attacking your planeswalkers. "Whenever an opponent attacks you" and "one or more creatures attack you" fire once per attack, however many creatures came. "With flying" and "with power 4 or greater" are checked on the attacker. |
| **"Whenever an artifact / enchantment / land is put into a graveyard from the battlefield"** | Fires when a permanent of that kind goes from play to a graveyard, whoever destroyed or sacrificed it. "You control" and "an opponent controls" are asked of who controlled it as it left; with neither, any player's counts. |
| **"Whenever enchanted creature is dealt damage / becomes tapped"** | An Aura that watches its creature fires when that creature is dealt damage (even damage that kills it) or becomes tapped, for example by attacking. The Aura's own "this enchantment becomes tapped" still means the Aura itself. |
| **"Whenever you discard one or more cards"** | Fires once per discard however many cards went (a "discard two cards" fires it once), where "whenever you discard a card" fires once per card. The opponent and any-player versions work the same way. |
| **Monstrosity, and damage dealt to a creature** | Monstrosity makes a creature monstrous for good: "When ~ becomes monstrous" fires as it does, "as long as ~ is monstrous" stays true even if its +1/+1 counters are removed, and the ability cannot be used again (two activations in response to each other grow it once). "Whenever ~ is dealt combat damage" fires only for combat damage; "Whenever a source deals damage to ~" fires for any damage. |
| **"Whenever you scry / surveil"** | Cards that care when you scry, surveil, or either, fire each time you do (once per scry, whatever you chose to move); an opponent's scry does not count. |
| **More trigger openings** | "Whenever ~ attacks and isn't blocked" (fires once blockers are declared and it was not blocked), "When ~ attacks", "When ~ blocks", "When ~ attacks or blocks", "At end of combat" (every turn's combat) and "… on your turn", and "Whenever a creature attacks" (anybody's). |
| **"You may pay N life. If you do / When you do, …"** | Asked as a question with "Decline" and "Pay 2 life"; paying takes the life before the effect happens, and the payment is not offered when you cannot pay it. With "When you do", the target is chosen after you pay. |
| **"Whenever you cast a spell that targets …"** | Cast triggers that care what the spell is aimed at now work: "a spell that targets a creature" (a creature on the battlefield), "… a creature you control", and "… an opponent or a creature an opponent controls". So does "a spell that's both red and white" (both colours, not either). |
| **Hand attacks on a hit** | "Whenever ~ deals combat damage to a player, that player reveals their hand. You choose a nonland card from it. That player discards that card" (and "look at that player's hand and choose a card from it", and "that player exiles that card"): you choose, from the hand of the player who was hit. |
| **Searching for a card by name** | "Search your library for a card named Gideon, Battle-Ready" and "search your library and/or graveyard for a card named …, reveal it, then put it into your hand" (the planeswalker-deck creatures that fetch their walker) offer only cards with exactly that name. |
| **Ravenous, and "X" on a creature's enter ability** | A ravenous creature enters with X +1/+1 counters, and draws you a card as it enters if X was 5 or more. An enter ability that says "if X is …" now means the X the creature was cast with; a creature that arrived any other way has an X of 0. |
| **Outlast and undaunted** | Outlast ("Outlast {1}{W}"): pay the cost and tap the creature to put a +1/+1 counter on it, only in your main phase with nothing on the stack. Undaunted: the spell costs {1} less for each opponent still in the game, so {3} less in a four-player pod and {1} less in a duel. |
| **Even more "*/*" creatures** | Sizes counted from any of these now work: "other creature cards in your graveyard", "noncreature, nonland cards in your graveyard", "nonbasic land cards in your opponents' graveyards", "artifact creatures you control", "untapped artifacts, creatures, and lands you control", "legendary creatures you control", "colorless creatures you control", "face-down creatures on the battlefield", "other Rats on the battlefield", "creatures named Plague Rats on the battlefield", "+1/+1 counters on creatures you control", "fade counters on it", "the highest mana value among cards in your graveyard", "the total number of cards in all players' hands". |
| **Flip cards** | The Kamigawa flip creatures (Budoka Pupil, Callow Jushi, Nezumi Shortfang and the rest) are cast as their upright half. When an effect says "flip it", the card becomes its other half (name, size and abilities) for as long as it stays on the battlefield, and it never flips back; it leaves as the card it was printed as. A flip card does not transform. Abilities whose cost names a legendary card with a comma in its name ("Remove a ki counter from Ichiga, Who Topples Oaks:") now read. **Not automatic yet:** most flip conditions ("if you control ten or more lands", "when you have 30 or more life") and "return it to the battlefield flipped". |
| **"Whenever ~ deals damage to a player / to a creature"** | "Deals damage to a player" now fires for damage to any player, its own controller included, and "that player" is the one hit. "Whenever ~ deals (combat) damage to a creature" fires once per creature it damages, and "that creature" is that creature: "destroy that creature (at end of combat)", "tap that creature and it doesn't untap during its controller's next untap step". A planeswalker is not a creature, and prevented damage is not dealt. A creature that dies in the same combat damage step still gets its "deals damage" and "deals combat damage" triggers: a 2/2 that trades with its blocker, or a trampler that dies while trampling over. |
| **Omen cards** | Dragons with an instant or sorcery beside them (the "Omen" cards) are offered twice from the hand, like an adventurer: as the creature, and as the Omen spell. An Omen that resolves is shuffled into its owner's library; one that is countered goes to the graveyard. |
| **Prepared creatures** | Creatures with a spell printed beside them (the "prepare" cards) are cast as the creature only. While one of yours is **prepared** (it says "enters prepared", or "becomes prepared" when its trigger or ability happens), the play list offers "Cast a copy of <spell> (prepared)": the copy is cast at the spell's own cost and timing, a sorcery only in your main phase with nothing on the stack. Casting it makes the creature unprepared; a creature that leaves the battlefield is no longer prepared. The board shows a "prepared" badge. **Not automatic yet:** cards whose data carries only the creature face (about 20), so they have no spell to copy; and some of the triggers that prepare a creature. |
| **More "*/*" creatures** | Creatures whose size is "equal to the number of green permanents you control", "… artifacts your opponents control", "… enchantment cards in all graveyards", "… your life total", "1 plus the number of …", or whose power is "your devotion to red", now have that size, recounted as the board changes. So do domain sizes ("the number of basic land types among lands you control"), "<Clerics / Elves / Forests> on the battlefield" (everyone's), "snow lands you control", and a toughness counted while the power is printed (People of the Woods). Also two counts added together (Dauntless Dourbark), "twice the number of" (Majestic Myriarch), "the greatest mana value among artifacts you control" (Karn, Legacy Reforged), "differently named lands" and "non-Wall creatures". **Not automatic yet:** sizes counting the live board in ways a printed card cannot say ("creatures you control with flying"). |
| **"Whenever you cast an instant spell"** | Cast triggers naming one card type ("an instant spell", "a sorcery spell", "a planeswalker spell") fire for that type only. |
| **Digging onto the battlefield** | "Look at the top seven cards of your library. Put up to two land cards from among them onto the battlefield tapped" (and "you may put a creature card from among them onto the battlefield", "… with mana value 3 or less …") asks you which of the cards that fit to put down; the rest go to the bottom. "You may reveal up to two artifact cards from among them and put them into your hand" works the same way. |
| **Equipment that attaches as it enters, and more** | "When this Equipment enters, attach it to target creature you control. That creature gains first strike until end of turn" (or "Untap that creature") attaches it and then does the rest to that same creature. |
| **Connive** | "It connives": you draw a card, then choose a card to discard (the one just drawn can be it). If you discard a nonland card, the creature gets a +1/+1 counter. Works on enters and attack triggers and on activated abilities. **Not automatic yet:** "connives X" and "whenever a creature you control connives". |
| **"You choose a … card from it"** | Hand attacks that name a mana value ("a nonland card from it with mana value 3 or less"), a list of types ("an artifact, instant, or sorcery card") or several exclusions ("a noncreature, nonland card", "a nonlegendary, nonland card") offer only the cards that fit. |
| **Basilisks** | "Whenever this creature blocks or becomes blocked by a (non-Wall / nonblack) creature, destroy that creature at end of combat" (Cockatrice, Rock Basilisk, Dread Specter, Venomous Dragonfly): the other creature is destroyed when combat ends, after damage, and only if it is still on the battlefield and of the kind the card names. |
| **"Costs {X} less, where X is your devotion / the greatest power"** | Ghalta the Unstoppable, Marshmist Titan, Drag to the Underworld and the like cost less by your devotion or by the greatest power among your creatures, counted as you cast them; the table offers them as soon as the reduced cost is affordable. |
| **"Exile a creature card from your graveyard" to cast** | Spells and creatures with this additional cost (Headless Skaab, Skaab Goliath) can be cast only while your graveyard holds enough creature cards; the cards are exiled as you cast it, chosen for you (cards with flashback or escape are kept back where possible). |
| **Three keywords at once** | "Target creature gets +2/+2 and gains flying, vigilance, and lifelink until end of turn", "Equipped creature has first strike, trample, and haste", "It gains trample, hexproof, and indestructible until end of turn" give every keyword in the list. |
| **"That creature" on a trigger about another creature** | "Whenever another creature you control enters, that creature gets +1/+1 until end of turn", "… put a +1/+1 counter on that creature", "Whenever a creature you control attacks, that creature gains flying" act on the creature that entered or attacked. "That creature deals damage …" on these triggers deals it from the creature, with its lifelink and its power (Warstorm Surge). |
| **"Defending player loses 1 life"** | Attack triggers like "defending player loses 1 life and you gain 1 life", "defending player discards a card", "defending player mills ten cards" and "defending player may draw a card" happen to the player being attacked. At a table of four that is one player, not every opponent, and any question ("which card to discard", "draw?") is asked of that player. |
| **Damage split across targets** | Spells like "deals 2 damage to any target and 1 damage to any other target", "deals 2 damage to each of two target creatures", "deals 1 damage to each of two targets" and "deals 2 damage to target creature and 2 damage to that creature's controller" ask for every target as they are cast, and each amount goes to its own target. The same target cannot be picked twice. |
| **"… to a player or planeswalker"** | "Whenever this creature deals combat damage to a player or planeswalker" now also triggers when it hits a planeswalker. A hit on a planeswalker still does not count as hitting a player: "… to a player" triggers do not fire, and it does not take the monarch's crown. If the damage to the planeswalker is prevented, nothing triggers. |
| **"… that player controls" and "defending player controls"** | "Whenever this creature deals combat damage to a player, destroy target artifact that player controls" offers only the permanents of the player it hit. "Whenever this creature attacks, tap target creature defending player controls" offers only the permanents of the player it is attacking. At a table of four, that is one player, not every opponent; for an Equipment, it is the player the equipped creature is attacking. |
| **Counter, then fight** | "Put a +1/+1 counter on target creature you control. Then it fights target creature an opponent controls" and "… Then that creature deals damage equal to its power to …" ask for both targets as they are cast; the counter (or pump) comes first, so it counts. If your creature is gone by the time the spell resolves, there is no fight and the other creature is untouched. |
| **"It fights target creature you don't control"** | Creatures whose own trigger says "it fights (up to one) target creature you don't control", or "you may have it fight …", ask for the other creature as the trigger goes on the stack; each deals damage equal to its power to the other. If the creature has left the battlefield before the trigger resolves, there is no fight. |
| **"You may have target creature get -2/-2"** | Triggers that say "you may have …" followed by get, discard, lose, mill, gain or sacrifice ("you may have target opponent discard a card", "you may have target player lose 2 life") now ask you first, and the effect happens only on a yes. |
| **"You may gain 3 life"** | Triggers and spells that say "you may gain N life" (or "you may gain life equal to …") now ask, and the life comes only on a yes. |
| **Modes that act, then ask** | A "choose one" spell whose mode does something and then asks you something ("deals 2 damage to target creature. Scry 1.", "Draw two cards, then discard a card.") now does the first part before asking, so the creature is already dead when you scry and the cards you drew can be the one you discard. **Not automatic yet:** the same kind of mode on a spell that lets you choose more than one mode (Artistic Refusal, Avengers Disassembled). |
| **A card from your hand to the bottom of your library** | "You may put a card from your hand on the bottom of your library. If you do, draw a card" asks whether, then which card. "Draw two cards, then put a card from your hand on the bottom of your library" draws first, so the cards you just drew are among the ones you can pick. With two cards, the second one you pick ends up at the very bottom. |
| **Two targets, two sentences** | Spells like "Target creature gets +2/+2 until end of turn. Another target creature gets -2/-2 until end of turn" ask for both targets as they are cast, and each sentence acts on its own. If one target has gone by the time it resolves, the other sentence still does exactly what it said to its own target. |
| **A "may" inside a spell** | "~ deals 3 damage to any target. You may discard a card. If you do, draw a card.": the damage happens, then you are asked; the draw comes only with the discard. The same works in a mode of a modal spell. |
| **Exiling itself** | "When this dies, you may exile it. If you do, …": the card leaves the graveyard and the rest follows. If the card is gone from the graveyard before the trigger resolves, nothing happens. A target in the second half is chosen as the trigger goes on the stack, before you are asked. |
| **Sacrifice, then "when you do"** | "You may sacrifice another creature. When you do, destroy target creature an opponent controls" asks first whether to sacrifice, then which creature (never itself), and only then for the target. Enchantments that "sacrifice it. When you do, …" as they enter do the second part once they have gone. |
| **"When you do"** | A trigger that says "you may pay {2}. When you do, target creature can't block this turn" first asks whether to pay. Only after paying does a second ability go on the stack and ask for its target, so opponents see the target only then and can answer it. Declining asks for nothing. |
| **Umbra armor** | When a creature wearing an Aura with umbra armor would be destroyed, by a spell or by lethal damage, the Aura is destroyed instead and the creature's damage is removed. A regeneration shield on the creature is used first and the Aura stays. "Can't be regenerated" does not stop umbra armor. |
| **Support, and freezing several** | "Support N" asks for up to N other creatures and puts a +1/+1 counter on each. "Tap up to two target creatures. Those creatures don't untap during their controller's next untap step" keeps every one of them tapped through that step. |
| **Detain** | "Detain target creature an opponent controls": until the detaining player's next turn, that permanent can't attack or block and none of its activated abilities can be activated, mana abilities included. Faith's Fetters-style Auras do the same but leave mana abilities working. |
| **Activation caps, stronger-only blockers, Arrest** | An ability that says "Activate no more than twice each turn" is offered twice a turn, then not again until the next. "Creatures with power less than this creature's power can't block it" is checked as blockers are offered. Arrest-style Auras ("can't attack or block, and its activated abilities can't be activated") also switch off the creature's mana abilities. |
| **Blocking several attackers** | A creature that "can block an additional creature each combat" (or "any number of creatures") may be named as the blocker of that many attackers. Its combat damage is split among them in the order they attacked: lethal to each in turn, and what is left to the last. The table's blocking screen still assigns one attacker per blocker; the engine and the computer accept more. |
| **More anthems** | Statics that reach the other side ("Creatures your opponents control get -1/-0"), only attacking creatures ("Attacking creatures you control get +1/+1"), only creatures with a +1/+1 counter ("... has trample"), or only on your turn ("During your turn, this creature has first strike") apply exactly while that holds. |
| **Cost changers** | Permanents that print "<kind> spells you cast cost {N} less to cast" (Goblin Electromancer's line, Goblin Warchief's, the Dragonlords') or "... cost {N} more" (Thalia's, Grand Arbiter's) change the generic part of what the table offers and charges, shown beside the printed cost. With no "you cast" the change applies to everyone, its controller included. Coloured changes ("cost {B} more") and counted ones ("for each ...") are not read yet. |
| **Tapping Auras and narrower hosts** | An Aura that says "When it enters, tap enchanted creature" taps its host as it arrives ("untap" untaps it). Auras that enchant only some creatures ("creature without flying", "tapped creature", "creature with power 3 or less", "legendary creature") are offered only those, and fall off a host that stops qualifying. |
| **Control Auras** | An Aura that says "You control enchanted creature" (Control Magic, Mind Control, Confiscate and the rest) moves its permanent to your side while it stays attached, summoning sick as any new arrival is. When the Aura leaves, loses its abilities or is moved onto something else, the permanent goes back to the player it was taken from. With two such Auras on one permanent, the newer one decides. The computer casts them on your creatures. |
| **Blocker limits and sea creatures** | A creature that "can't be blocked by more than one creature" (printed, or from an Aura or Equipment) refuses a second blocker, and a lure on it is met by exactly one. A creature that "can't attack unless defending player controls an Island" (or another basic land type) is offered as an attacker only at players who control one. |
| **Cipher** | As a spell with cipher resolves, you are asked (last, after its own questions) whether to encode it on a creature you control. Encoded, the card waits in exile; each time that creature deals combat damage to a player you are offered a free cast of a copy of it. The copy vanishes once it has resolved or if you decline, and the encoding ends if the creature or the card leaves. |
| **Prowl and freerunning** | After one of your creatures has dealt combat damage to a player this turn, a card with prowl is offered a second time for its prowl cost if that creature shared one of its creature types (a changeling shares them all), and a card with freerunning for its freerunning cost if that creature was an Assassin or a commander. Cards that do more "if its prowl cost was paid" do it only then. |
| **Prototype** | A card with prototype is offered a second time for its prototype cost. Cast that way it is the smaller creature its prototype names, in the prototype cost's colours; in any other zone, and when it is cast for its printed cost, it is the whole card. |
| **Blitz** | A creature with blitz is offered a second time for its blitz cost. Cast that way it has haste, is sacrificed at the next end step, and draws you a card when it dies, whether that is the sacrifice or something earlier. |
| **Awaken** | A spell with awaken is offered a second time for its awaken cost, asking for one more target: a land you control. The spell does what it says, and then that land becomes a 0/0 Elemental creature with haste and its +1/+1 counters, for good. It is still a land. |
| **Warp** | A card with warp is offered a second time for its warp cost. Cast that way, it is exiled at the next end step, and from your next turn on it is offered as a cast from exile for its printed cost. Cast for its printed cost, it stays. |
| **Encore** | A creature card with encore in your graveyard offers **Encore** at sorcery speed: pay the cost, exile the card, and get a hasty token copy for each opponent. Each copy must attack its own opponent that turn, and all of them are sacrificed at the next end step. |
| **Emerge** | A creature with emerge is offered a second time "for its emerge cost": you pick a creature to sacrifice, and its mana value comes off the generic part of the emerge cost. Only creatures that make the rest affordable are offered. |
| **Surge** | After you have cast another spell this turn, a card with surge is offered a second time for its surge cost. Cards that do more "if its surge cost was paid" (Reckless Bushwhacker, Crush of Tentacles) do it only when cast that way. |
| **Backup** | When a creature with backup enters, you pick a creature for its +1/+1 counters. If you pick another creature, it also gets the abilities printed below Backup until end of turn: keywords, triggered abilities and activated abilities alike. |
| **Conspire** | A spell with conspire is offered twice when you have two untapped creatures that share a colour with it: once as printed, and once "with conspire", which taps two of them (the engine picks the two weakest, before paying mana) and copies the spell. |
| **Enlist** | When a creature with enlist attacks, you may pick an untapped creature you control that is not attacking and not summoning sick. It taps, and the attacker gets its power until end of turn. Pick none to keep it back. |
| **Squad** | A creature with squad is offered once per extra payment your mana covers ("with squad x2"). When it enters, you get that many token copies of it. |
| **Casualty** | A spell with casualty N is offered twice when you control a creature with power N or greater: once as printed, and once "with casualty", which asks which creature to sacrifice as you cast it and then copies the spell. A copied creature spell becomes a token copy. |
| **Plot** | On your own turn, a card with plot offers **Plot** beside its cast: pay the plot cost and it goes face up into exile. On any later turn of yours it is offered as a cast from exile, free, at sorcery speed (an instant too). The computer plots only when the mana had nothing better to do. |
| **Conditional mana (Verges, Tainted lands, Temple of the False God)** | A mana ability that prints "Activate only if …" can be used, and is used by the auto-tapper, only while the condition holds: a Verge's second colour needs the right basic land type, a Tainted land needs a Swamp (or its type), Temple of the False God needs five lands, Spire of Industry's colours need an artifact. |
| **Lands that stay tapped** | Lands such as Cinder Marsh and Vec Townships tap for colourless freely, or for a colour at the price of staying tapped through your next untap step. Pick the colourless ability when you don't need the colour. |
| **Historic and creature types in card choices** | Effects that let you take "a historic card", "a Hero card", "a Human or artifact card" or "target Goblin card" now work: historic means an artifact, a legendary card or a Saga, and a changeling card counts as every creature type. |
| **Annihilator and wider edicts** | When a creature with annihilator attacks, the player it attacks sacrifices that many permanents of their choice. Edicts that name a count or a kind ("each opponent sacrifices two permanents", "each player sacrifices a land", "a nonland permanent") ask each player in turn, and offer only permanents of that kind. |
| **Sunburst and converge** | The engine counts the colours of mana you spend on a spell. A sunburst permanent enters with a +1/+1 counter per colour (a charge counter if it is not a creature), converge creatures enter with their printed counters per colour, and converge spells use the count as X. The engine picks which lands to tap and does not aim for more colours, so tap them yourself first (float the mana) to make sure every colour is spent. |
| **Exiling a card from an opponent's hand** | Castigate, Sin Collector, Intimidation Tactics and similar spells show you the target opponent's hand. You pick a card of the printed kind, and it goes to exile rather than their graveyard. |
| **Exert** | When a creature with "You may exert ~ as it attacks" attacks, you are asked whether to exert it. If you do, its "when you do" effect happens, and it won't untap during your next untap step. If the effect has a target, you choose it as the ability triggers, and it only takes effect if you exert. |
| **More blocking requirements** | Spells such as Compelled Duel pump a creature and make it one that must be blocked this turn. Avalanche Tusker's attack makes a creature the defending player controls block it. Lure itself, an Aura, makes every creature able to block the enchanted creature do so. |
| **Blocking requirements: Lure, provoke, "must be blocked if able"** | When you declare blockers, the engine checks requirements: a Lure-style attacker must be blocked by every creature able to block it; "must be blocked if able" needs at least one blocker; "blocks each combat if able" and a provoked or taunted creature must block. If your declaration could meet more of them by moving a creature (two, for a menace attacker), it is refused with the reason, such as "Grizzly Bears must block Test Lure if able". A creature that can't block that attacker (flying, for instance) is never required to. The computer obeys the same rules. |
| **Training and melee** | A creature with training gets a +1/+1 counter whenever it attacks alongside another attacker with greater power. A creature with melee gets +1/+1 until end of turn for each opponent attacked in that combat (players only, not planeswalkers). |
| **Dethrone** | A creature with dethrone gets a +1/+1 counter whenever it attacks the player with the most life or tied for the most. Attacking a planeswalker does not count, and life that changes after the attack is declared does not take the counter away. |
| **"Exile it instead" after damage** | Spells such as Anger of the Gods and Magma Spray exile any creature they damaged that would die this turn, whether it dies to the damage or to something else later in the turn. A creature the spell missed, or whose damage was prevented, dies normally. "A permanent dealt damage this way" also covers planeswalkers. |
| **"Reveal a <type> card or pay", and behold** | Spells such as Silvergill Adept cost their printed mana when you hold another card of the named creature type (it is revealed for you), and the extra mana otherwise. "Behold a Goblin or pay {2}" also counts a Goblin you control. |
| **Jump-start** | A jump-start instant or sorcery in your graveyard can be cast again by paying its mana cost and discarding another card from your hand; afterwards it is exiled. Cast from your hand it asks for no discard. |
| **Devour and Amplify** | As a creature with Devour N resolves, choose any number of your creatures to sacrifice; it enters with N +1/+1 counters for each. With Amplify N, choose cards in your hand that share a creature type with it to reveal (they stay in your hand); it enters with N counters for each. Only when the creature is cast. |
| **Scavenge and Reinforce** | Scavenge: from your graveyard, pay the cost and exile the card to put +1/+1 counters equal to its power on target creature, only when you could cast a sorcery. Reinforce N: from your hand, pay the cost and discard the card to put N +1/+1 counters on target creature, at any time you have priority. |
| **Afflict, Mobilize, Ingest** | Afflict N: when the creature becomes blocked, the defending player loses N life. Mobilize N: when it attacks, N 1/1 red Warrior tokens join the attack, tapped and attacking the same player, and are sacrificed at the next end step. Ingest: when it deals combat damage to a player, that player exiles the top card of their library. |
| **"Deals damage" and "is dealt damage" triggers** | "Whenever this creature deals damage" (to anything, combat or not) and "Whenever this creature is dealt damage" now work with "that much" or "that many": gain or lose that much life, draw that many cards, deal that much damage to any target or to you, create that many tokens. Combat damage counts once with its total: a creature blocked by two creatures triggers once for all the damage it was dealt. |
| **"That many" after combat damage** | "Whenever this creature deals combat damage to a player, draw that many cards" (and "you gain that much life", "that player mills that many cards", "create that many Treasure tokens", "put that many +1/+1 counters on it", "you get that many energy") uses the damage that actually landed: after prevention, and nothing when the creature was blocked. |
| **Creatures whose size is a count ("*/*")** | Tarmogoyf, Maro, Dungrove Elder, Crusader of Odric and the other "power and toughness are each equal to the number of …" creatures now play: their size updates as the count changes (card types in all graveyards, cards in your hand, lands, Forests, Swamps or a creature type you control, creatures you control or on the battlefield, artifacts you control, creature cards or cards in your graveyard). Permanents are counted by their printed type, so an animated land does not count as a creature. |
| **Bigger counts, investigate twice** | "Put five (up to ten) +1/+1 counters on target creature" now works as "two" and "three" did, and "Investigate twice" makes two Clues. Increasing Savagery and Secrets of the Key do their bigger version when cast with flashback. |
| **Animate Dead** | Target a creature card in any graveyard as you cast it. As it resolves the creature returns to the battlefield under your control with Animate Dead attached (and -1/-0). If Animate Dead leaves the battlefield, the creature is sacrificed; if the creature leaves, Animate Dead falls off. |
| **The One Ring and player protection** | Cast The One Ring and you have protection from everything until your next turn: no spell or ability can target you, and damage to you is prevented. Its tap adds a burden counter and draws a card for each burden counter, and each upkeep you lose 1 life per burden counter. Any card that counts "for each <kind> counter on" itself now works the same way. |
| **Glacial Chasm** | Each of your upkeeps it asks you to pay 2 life per age counter (2, then 4, then 6) or sacrifice it; paying is offered only if your life total covers it. While you control it, damage that would be dealt to you is prevented (your creatures still take damage), and your creatures can't attack, so combat is skipped. "Creatures you control can't block" and "can't attack or block" work the same way. |
| **"If this spell was cast from a graveyard"** | Spells that do more when cast with flashback (or any other cast from a graveyard) now check how they were cast: Plunder the Trollshaws draws two instead of one, and Sevinne's Reclamation cast from your graveyard copies itself, asking you for the copy's new target first. Cast from your hand, they do the ordinary thing. A copy is never itself "cast from a graveyard". |
| **Mox Diamond** | As Mox Diamond resolves you are asked for a land card from your hand. Discard one and it enters the battlefield; pick none, or have no land card, and it goes to your graveyard instead. Put onto the battlefield by another effect, it enters without asking. |
| **Chrome Mox** | As Chrome Mox enters you may exile a nonartifact, nonland card from your hand. It taps for one mana of any of that card's colours, and makes nothing if you exiled none or a colourless card. If the Mox leaves and comes back, it is a new Mox with nothing exiled. |
| **Necropotence** | Your draw step is skipped while you control it. Any card you discard is exiled instead of staying in your graveyard. Pay 1 life to exile the top card of your library face down (only you can see it); it goes to your hand at the start of your next end step. The bot takes a few cards a turn and keeps its life at 10 or more. |
| **Search your library and/or graveyard** (Finale of Devastation, Delivery Moogle) | You are asked which zone to search, library or graveyard, then which card to take from it. A library search shuffles your library afterwards; a graveyard search does not. Finale's +X/+X and haste apply when X is 10 or more. |
| **Sylvan Library** | At the start of your draw step you are asked whether to draw two more cards. If you do, you choose which of the cards drawn this turn go back on top of your library; each of the two you keep costs 4 life. With too little life to pay, you must put more back. |
| **Stun counters** | A permanent with a stun counter doesn't untap: the next time it would untap, in your untap step or from an effect, one stun counter comes off instead. "Tap target creature and put a stun counter on it" keeps that creature down through its controller's next untap step. |
| **"Sacrifice it unless you …"** (Balduvian Horde, Avatar of Discord, Quickling) | As it enters you are asked whether to pay the cost (discard, return a creature, and so on) or sacrifice it. The cost is offered only when you can pay it in full; otherwise it is sacrificed. |
| **Chain Lightning** | After it deals its 3 damage, the player it hit (or the controller of the creature it hit) is asked whether to pay {R}{R}. If they pay, they get a copy of it and choose its new target, and the copy makes the same offer to whoever it hits. |
| **Extra combats and Sphinx of the Second Sun** | "An additional combat phase (followed by an additional main phase)" runs right after the current phase, then the turn carries on where it was going. Sphinx of the Second Sun gives you an untap step, upkeep and draw after your second main phase, in the same turn. Added phases that haven't happened by the end of the turn are lost. |
| **Necromancy** | You can cast it at instant speed. As it enters, choose a creature card in any graveyard: it comes back under your control with Necromancy attached as an Aura. If Necromancy leaves, the creature is sacrificed. If you cast it when a sorcery couldn't have been cast, both are sacrificed at the end of that turn. |
| **Fact or Fiction** | The top five cards of the caster's library are shown to everyone. The next opponent chooses which go in the first pile; the rest are the second. The caster then picks a pile for their hand, and the other goes to the graveyard. In a pod, the opponent who splits is the next one in turn order. |
| **Path of Ancestry** | Taps for any colour in your commander's colour identity. When its mana pays for a creature that shares a creature type with your commander, you scry 1. That works when Path is tapped as you pay; mana tapped from it beforehand and left floating does not trigger the scry. |
| **Torment of Hailfire** (and Perforating Artist) | Each round, every opponent in turn chooses: lose 3 life, sacrifice a nonland permanent, or discard a card, and then which one. Only choices they can make are offered. Torment repeats this X times (up to 40), each round seeing what the last one left. |
| **Bolas's Citadel, Future Sight and casting from the top** | With Future Sight, Mystic Forge, Vizier of the Menagerie and the rest, the top card of your library can be cast if it is the kind the card names, at its normal cost and timing. Bolas's Citadel instead lets you cast it by paying life equal to its mana value, and you can always see your own top card (nobody else can). Lands on top can be played only by cards that say so. Elsha, Thundermane Dragon and other versions with an extra condition are not supported yet. |
| **Sacrificing several permanents** (Bolas's Citadel's ten, "Sacrifice two creatures") | Tap the permanents to sacrifice one at a time. The bar counts them ("3 of 10 chosen"), and tapping one again takes it back. The ability goes once you have picked as many as it asks for. It isn't offered when you have too few. AI opponents don't use these abilities. |
| **Teferi's Protection and phasing** | Your permanents phase out: they stay on the table, dimmed with a "phased out" badge, but count as not being there. They can't be targeted, attacked with or destroyed, and their abilities do nothing. They come back at the start of your next turn, before anything untaps, with their counters and attachments, and nothing triggers on their return. Until then your life total can't change: you don't lose or gain life, and you can't pay life for anything. Platinum Emperion keeps your life total fixed the same way while it is out. |
| **Emblems** | A planeswalker ability that gives you an emblem puts it in your command zone for the rest of the game. Its abilities keep working after the planeswalker is gone: anthems pump your creatures, including later ones, and its triggers fire. Emblems can't be removed or cast. An emblem with an ability you activate, or with text the engine can't read, is left for you to play by hand. |
| **Lords by colour and kind** ("Other green creatures you control get +1/+1", "Artifact creatures you control have flying") | The bonus goes to your creatures of that colour or kind and follows them as they change. A creature turned green or made an artifact gets it, and one that stops being green loses it. "Untapped creatures" lose the bonus while tapped. |
| **Ward and goad from Equipment, Auras and lords** | "Has ward {2}" from an Equipment, an Aura or a lord works like printed ward: an opponent targeting the creature has to pay or their spell or ability is countered. An Aura that goads makes the enchanted creature attack each combat, and it can't attack you, the Aura's controller, while there's another player to attack. |
| **"As long as you control …" bonuses** | A creature that gets a bonus "as long as you control another artifact", "… an opponent controls an Island" or "… you control two or more Wizards" has it exactly while that is true. "Another" never counts the creature itself. These are checked against the cards' printed types and colours, so a creature turned blue by an effect doesn't count as blue here. |
| **"Prevent all damage …" this turn** | Spells that prevent damage this turn work for their whole wording: to a target creature, by a target creature, by all creatures, to players in combat, or to you and your creatures. Prevented damage never happens: no life is lost, no damage is marked, and lifelink and deathtouch don't apply. The effect ends at the end of the turn. |
| **Muzzle, Gaseous Form, Dawn Elemental and Inner Sanctum** | Cards that always prevent damage, rather than for one turn, now do so for as long as they are on the battlefield. An Aura that prevents "all damage that would be dealt by enchanted creature" stops that creature dealing any damage, and one that prevents combat damage "to and dealt by enchanted creature" makes it useless in a fight but still lets a Bolt kill it. A creature that prevents "all damage that would be dealt to" itself shrugs off burn. "To creatures you control" protects only your creatures, not you, and "noncombat damage … to you and creatures you control" stops burn but not an attack. **Not automatic yet:** prevention from particular sources ("by artifact sources", "by creatures blocking it"). |
| **Harrow, Shard Volley, Fire Covenant's cousins: more additional costs** | Spells that ask you to "sacrifice a land", "sacrifice a permanent" or "sacrifice a nonland permanent" as you cast them (Harrow, Crop Rotation, Raze, Shard Volley, Angelic Purge, Rite of Oblivion) now work from a pasted deck: you pick what to sacrifice as you cast, and the spell is not offered when you have nothing of that kind. "Pay X life" spells (Bond of Agony, Hatred and a pasted Toxic Deluge) take the X you choose as you cast and pay it in life straight away. A pasted "all creatures get -X/-X" sweep picks its X the way the built-in Toxic Deluge does. **Not automatic yet:** costs with a choice ("sacrifice a creature or pay {3}"), several permanents at once ("sacrifice two creatures"), and "discard X cards". |
| **Creature lands: Mishra's Factory, Celestial Colonnade, Treetop Village and kin** | A land that pays to "become a 3/3 green Ape creature with trample until end of turn" now works from a pasted deck, however the line is worded: it becomes a creature of that size, colour and creature type, with those keywords, for the turn, and stays a land that can still tap for mana (tapping it for mana taps the creature too). "Artifact creature" lands (Mishra's Factory, Inkmoth Nexus) are artifacts while animated. "Target Assembly-Worker creature" and other typed targets ("destroy target Goblin creature") accept only creatures of that type, changelings included. **Not automatic yet:** lands that become a creature with a quoted ability (Raging Ravine, Spawning Pool, Lavaclaw Reaches) or with "can't be blocked" (Creeping Tar Pit), and the Llama. |
| **Reverberate, Swarm Intelligence and spell copies from a pasted deck** | "Copy target instant or sorcery spell. You may choose new targets for the copy." works on any card that prints it, spell or ability: you pick the spell as you cast or activate, and as it resolves you may point the copy somewhere else. "... spell you control" lets you pick only your own. Permanents that say "Whenever you cast an instant or sorcery spell, copy it" copy each of your own spells of that kind (never an opponent's), and "you may copy" asks first and asks about new targets only if you said yes. Copies are not cast, so they don't set off cast triggers. **Not automatic yet:** copying abilities, "your next instant or sorcery spell this turn", and copy triggers whose spell condition the table can't read ("from your library", "with hybrid mana"). |
| **Spells whose modes have names (Battle Menu, Impossible Choice)** | A "Choose one —" spell whose options are printed with a name in front ("• Attack — Create a 2/2 white Knight creature token") now works from a pasted deck. The name is shown with each option and does nothing else; the option does what follows the dash. **Not automatic yet:** Sieges ("choose Khans or Dragons" as it enters), Tiered spells with a cost per mode, and modal triggers ("At the beginning of your first main phase, choose one or more —"). |
| **"When this creature enters, choose one —" and other modal triggers** | Creatures and other permanents whose triggered ability says "choose one —" now work from a pasted deck. As the ability goes on the stack you are asked which option you want (the table shows each one as a button). Only options that can be used are offered: one that needs a target is left out when there is nothing to target. If only one option can be used it is picked for you, and if none can, the ability does nothing. After you choose, you pick targets if that option has any, and the stack shows the option you chose. **Not automatic yet:** "choose one or more" and "choose up to one" triggers, and options the table can't read (the whole ability then stays unread). |
| **Edicts in today's wording, and tucking to the bottom** | Cards whose current wording says a player "sacrifices a creature of their choice" (the wording Scryfall now gives every edict) work the same as the older "sacrifices a creature": the player sacrificing picks which. "Put target creature on the bottom of its owner's library" puts it on the bottom, where "on top of" already worked. **Not automatic yet:** a tuck with something after it ("… Its controller gains life equal to its toughness") and "target player sacrifices two creatures". |
| **"Destroy target creature that was dealt damage this turn"** | These finishers can only be pointed at a creature (or other permanent) that was actually dealt damage this turn, by anything: combat, a spell or an ability. Damage that was prevented doesn't count, since it was never dealt. A creature that was damaged and then regenerated still counts. The record clears at the end of the turn. |
| **Stealing permanents: Agent of Treachery, Threaten, Zealous Conscripts** | "Gain control of target creature" (or artifact, or any permanent) with no duration takes it for good: it moves to your side and stays there. The until-end-of-turn steal ("…until end of turn. Untap that creature. It gains haste until end of turn.") now also works on creatures' and planeswalkers' abilities, with a narrower target ("an opponent controls", "with mana value 3 or less"), on any permanent (Zealous Conscripts), and in Threaten's order ("Untap target creature and gain control of it until end of turn"). The permanent goes back to its owner's side as the turn ends. **Not automatic yet:** "for as long as you control …" (Sower of Temptation) and a bare "until end of turn" steal with no untap. |
| **Planeswalkers that "can be your commander"** | The line "<card> can be your commander." is a deck-building permission with no effect during play, and it no longer counts against a card as unread. The table already lets a deck name any card as its commander. **Not yet:** the one sorcery that prints it (Ashaya's Enduring Bond) still shows the line as unread. |
| **Ascend and the city's blessing** | A permanent with **ascend** gives its controller the city's blessing as soon as they control ten or more permanents (lands, tokens and creatures all count). An ascend instant or sorcery checks once, as it resolves. The blessing lasts for the rest of the game, even if you drop below ten, and a "city's blessing" badge appears next to your name. Cards that say "as long as you have the city's blessing" or "if you have the city's blessing" check for it. **Not automatic yet:** spells that say "If you have the city's blessing, … instead". |
| **"If you lost life this turn" and other turn checks** | Abilities that check what happened this turn now understand "if you lost life this turn", "if you gained or lost life this turn", "if an opponent (or a player) lost 3 or more life this turn", "if you didn't cast a spell this turn", "if you didn't attack with a creature this turn" and "if a creature died under your control this turn" (only your own creatures count for that one, unlike plain "if a creature died this turn"). Paying life counts as losing it; damage that became poison does not. |
| **Curses: Curse of Opulence, Curse of Verbosity, Curse of the Bloody Tome** | An Aura that says "Enchant player" is cast at a player and attaches to them. It stays as long as that player is in the game and goes to the graveyard when they leave. "At the beginning of enchanted player's upkeep" happens on that player's upkeep only. "Whenever enchanted player is attacked" happens once per attack on that player, and "each opponent attacking that player does the same" gives every other attacking player the same thing. "Whenever a creature attacks enchanted player" counts only creatures attacking that player, not their planeswalkers. Gold tokens work (sacrifice for one mana of any color, no tap needed). **Not automatic yet:** Curses that change what the enchanted player's creatures are or can do, and the "that attacking player may …" Curses. |
| **Phyrexian mana: Dismember, Gitaxian Probe, Mental Misstep, Birthing Pod** | A cost with Phyrexian symbols ({B/P}) can be paid with that colour of mana or 2 life per symbol. The table pays with mana when you have it and uses life only for the symbols your mana can't cover: Dismember with three Swamps costs no life, with one Swamp and a Mountain costs 2 life, and with just a Mountain costs 4. It never pays the life that would end the game; a spell you could only afford that way isn't offered. This works for activated abilities too. **Not yet:** choosing to pay life when you have the mana (to keep mana open), and the rare hybrid Phyrexian symbols ({G/U/P}). |
| **Spectral Procession, Beseech the Queen and other {2/W} costs** | A {2/W} symbol is two mana of any kind or one white. The table pays with the colour when it can and two generic for the rest, so Spectral Procession costs three Plains, or six Mountains, or a Plains and four Mountains. Each such symbol counts as 2 toward the card's mana value. |
| **Bestow creatures from any deck (Thassa's Emissary, Nyxborn Shieldmate, Hopeful Eidolon)** | A card with Bestow offers two ways to cast it: as a creature for its mana cost, or as an Aura for its bestow cost on a creature. As an Aura it gives the bonus printed on it, and when that creature leaves, it stays as a creature of its own. 31 of the 42 bestow cards work this way now. The rest, with a drawback or a granted ability in their bonus, are still partly manual. |
| **Reconfigure creatures (Lizard Blades, Acquisition Octopus and the other Kamigawa Equipment creatures)** | Reconfigure works like Equip: pay its cost at sorcery speed to attach it to another creature you control. While attached it gives its bonus and is not a creature. Pay the same cost again to unattach it and it is a creature again; it also comes off by itself if the creature it is on leaves. The computer opponent attaches them but never unattaches. |
| **Mounts with Saddle (Alacrian Jaguar, Bridled Bighorn, Gilded Ghoda and the other Outlaws Mounts)** | Saddle N is an ability on the Mount: in your main phase, tap other untapped creatures you control with total power N or more, and the Mount is saddled until end of turn. When it then attacks, its "attacks while saddled" ability triggers. Once a turn; the creatures you tap can be ones that just came in. The computer opponent saddles only with creatures that could not have attacked anyway. |
| **Leylines in your opening hand** | Leyline of the Void, of Sanctity, of the Meek and the rest go onto the battlefield on their own after everyone keeps, before the first turn. There is no option to keep one in hand yet. Some Leylines have a second line that is still manual (Leyline of Sanctity's "You have hexproof"); the card shows a badge for it. |
| **Attacking into Propaganda or Ghostly Prison** | Each creature you send at a player with one of these costs {2} (more with several). The engine pays it from your lands when you declare attackers, and never with the attacking creatures' own mana. If you cannot pay for everything you declared, the declaration is refused with the amount, and you declare fewer. Attacking that player's planeswalkers is not taxed. |
| **Snow costs: {S}** | A {S} symbol is one mana that must come from a snow permanent: a Snow-Covered Forest, a snow artifact, a snow creature that taps for mana. The table taps a snow source for it and saves your only land of a needed colour for that colour. Mana already floating in your pool never pays {S}, so tap snow lands yourself only for other costs. Cards that count how much snow mana was spent (Graven Lore) are not automatic yet. |
| **Thorn Elemental, Lone Wolf and other "as though it weren't blocked" creatures** | When one of these is blocked, the damage prompt shows an **As though unblocked** button beside it. Press it and all of its combat damage goes to the player or planeswalker it attacked, and none to the blockers. It is still blocked, so the blockers still deal their damage to it. Leave it off and the damage goes to the blockers as usual. The prompt appears even with a single blocker. Predatory Focus, Gurzigost's ability and Indomitable Might hand out the same button. Siege Behemoth, Proud Wildbonder and Garruk's ultimate are not automatic yet. |
| **Power Sink and counted soft counters** | "Counter target spell unless its controller pays {X}" asks for the X you cast it for. With X = 0 nothing is asked. "… pays {1} for each card in your graveyard" asks for the count at the moment it resolves. |
| **Powerstones and tapped tokens** | Tokens a card makes "tapped" arrive tapped. A Powerstone is an artifact token that taps for {C}. That mana can pay for artifact spells and for any ability, but not for other spells. |
| **Lairs and "sacrifice it unless …" lands** | Costs like "return a non-Lair land you control", "return an untapped Island you control" or "sacrifice two Swamps" offer only the permanents that match. If none match, the card is sacrificed. |
| **"If {U} was spent to cast it"** | These cards check which colours of mana actually paid for them. Mana of that colour spent on generic costs counts too. A permanent put onto the battlefield without being cast, or bounced and replayed by another effect, counts as having spent nothing. |
| **X pumps and pumps for several creatures** | "Target creature gets +X/+0" and "-X/-X" use the X you pay. "Up to two target creatures each get +1/+1" pumps every creature you pick, and you may pick fewer. |
| **Nykthos and devotion mana** | Nykthos, Shrine to Nyx and Nyx Lotus show one mana ability per colour; tap for a colour to add that much mana of it, equal to your devotion to it (mana symbols of that colour among your permanents' costs, hybrid counting once). Karametra's Acolyte adds green equal to your devotion to green, itself included. Nykthos's {2} ability is used by tapping it yourself; automatic payment does not use mana abilities that cost mana. |
| **Deflecting Swat, Bolt Bend and "choose new targets"** | "You may choose new targets for target spell or ability" (Deflecting Swat, Redirect): target a spell or ability that has a single target and somewhere else to go, and as it resolves pick the new target from the ones legal for that spell, or decline. "Change the target of target spell with a single target" (Bolt Bend, Misdirection) works as Willbender and Swerve do: pick the spell, then where it goes, as you cast it. Spells with several targets, or none, cannot be chosen. Redirects now also work on every card the engine reads, not only hand-written ones. |
| **Rhythm of the Wild** | Your creature spells can't be countered, and each nontoken creature you cast asks the riot question as it resolves: enter with a +1/+1 counter, or with haste. Creatures put onto the battlefield without being cast, and creatures that already ask a question as they enter, are not asked. |
| **Victimize** | Choose the two creature cards in your graveyard as you cast it. When it resolves you are asked which creature to sacrifice (no question when only one is possible); if you sacrificed one, both cards return to the battlefield tapped, and with no creature to sacrifice nothing returns. "Return two target creature cards from your graveyard to the battlefield" works on its own too. |
| **Myriad Landscape** | Sacrificing it asks you first for a basic land type (only the types your library still holds are offered), then for up to two basic lands of that type, which enter tapped. Lands of another type cannot be picked. Picking none is allowed. The computer opponent picks the type it has most of. |
| **Free casts from your hand** | Rishkar's Expertise and the rest of the Expertise cycle, Omnispell Adept and Maelstrom Archangel ask which card in your hand to cast for free, offering only the spells the card allows (never a land, and only up to the printed mana value). Pick one and you are then offered the cast with nothing to pay; pick none, or decline, and the card stays in your hand. The computer opponent picks its most expensive eligible card. |
| **Arcane Denial** | Counter target spell; at the beginning of the next turn's upkeep, the countered spell's controller is asked how many cards to draw (none, one or two), and you draw one. Both draws wait for that upkeep, whoever's turn it is. |
| **Mirkwood Bats and "whenever you create a token"** | Triggers that say "whenever you create a token" fire once for each token that enters under your control. Mirkwood Bats also fires for each token you sacrifice. A creature card entering, or an opponent's token, does not count. |
| **Recover** | Grim Harvest and the other Recover cards, while in your graveyard, ask you each time a creature goes from the battlefield to your graveyard. Pay the Recover cost to return the card to your hand; otherwise it is exiled. "Pay" is offered only when you can afford it, and the computer opponent pays when it can. An opponent's creature dying does not trigger it. |
| **Terastodon** | Terastodon destroys up to three noncreature permanents you pick, and each one that goes to a graveyard gives its controller a 3/3 green Elephant. One of your own lands gives you the Elephant. An indestructible target that survives gives nothing. |
| **Field of the Dead** | Field of the Dead makes a 2/2 Zombie whenever it or another land of yours enters, as long as you control lands with seven or more different names. A second Forest still counts as a land arriving. |
| **War Room** | War Room's draw costs life equal to the number of colours in your commanders' colour identity: 2 life under a blue-red commander, none under a colourless one. It is not offered when that would take your last life. |
| **Guardian Project** | Guardian Project draws you a card when a nontoken creature enters under your control, unless another creature you control or a creature card in your graveyard has the same name. |
| **Madness with X** | A card whose madness cost has an X its printed cost does not (Welcome to the Fold: printed {2}{U}{U}, madness {X}{U}{U}) can now be cast for its madness cost with any X the table offers. Before, the engine refused the X it had just offered. |
| **Urborg and Dryad of the Ilysian Grove** | Urborg, Tomb of Yawgmoth makes every land a Swamp, on every side of the table. Dryad of the Ilysian Grove makes your lands every basic land type. Those lands tap for the new colours when the table pays for you. **Not automatic yet:** tapping such a land by hand for a colour it only has from the effect. |
| **Electroduplicate** | Copies "except it has haste and 'At the beginning of the end step, sacrifice this token'" (Electroduplicate, and the same shape with "exile this permanent") arrive with haste. They are removed at the next end step by a trigger on the stack, like Kiki-Jiki's. |
| **Jeweled Lotus and Gilded Lotus** | "Add three mana of any one color" now pays as three mana of the colour needed when the table taps for you. Before, the auto-tapper counted Gilded Lotus as one mana. Jeweled Lotus's mana is offered only to cast your commander, and whatever the commander does not use is lost rather than left in your pool. |
| **"Sacrifice it at the next end step"** | Kiki-Jiki's hasty copy, Sneak Attack's creature from your hand, and the hasty token makers now clean up after themselves. Whatever the card just put onto the battlefield gets haste where the card says so. It is sacrificed (or exiled) by a trigger at the beginning of the next end step, which goes on the stack and can be answered. A permanent that has left or been blinked in the meantime is left alone. |
| **Token copies of a target** | "Create a token that's a copy of target creature you control" (Cackling Counterpart), "… of target creature, except it has haste" (Rite of Replication's single copy), "… except it isn't legendary" and "Create two tokens that are copies of target artifact you control" make the copies under your control, from the printed card plus the printed exceptions. **Not automatic yet:** copies with a quoted ability added, and Kiki-Jiki's "sacrifice it at the beginning of the next end step". |
| **Snapcaster Mage** | When Snapcaster Mage enters, the instant or sorcery you pick in your graveyard can be cast from there until end of turn for its own mana cost, and it is exiled afterwards. The option is gone next turn, or as soon as the card leaves the graveyard. |
| **"… instead if …" upgrades** | Spells with a second line such as "Threshold — Add {B}{B}{B}{B}{B} instead if there are seven or more cards in your graveyard" (Cabal Ritual), "Hellbent — … deals 5 damage instead if you have no cards in hand" or "Metalcraft — That creature gets +4/+4 …" check the condition as they resolve and do the stronger version when it holds, aimed at the same target you chose. **Not automatic yet:** upgrades that change what the spell targets (Epicenter). |
| **Mana Drain** | Mana Drain counters the spell, then gives you colourless mana equal to that spell's mana value at the start of your next main phase. Cast on an opponent's turn, that is your next turn's first main phase. Cast during your own first main phase or combat, it is this turn's second main phase. |
| **Force of Will and the pitch spells** | Force of Will, Force of Negation, Snapback and the other one-card pitch spells offer a second way to cast them: tap another card of the printed colour in your hand, which is exiled instead of paying mana (Force of Will also takes 1 life). Force of Negation's free cast is offered only on an opponent's turn. **Not automatic yet:** pitches of two cards (Sunscour, Soul Spike). |
| **The Pacts** | Pact of Negation, Slaughter Pact, Summoner's Pact, Intervention Pact and Pact of the Titan ask you at the start of your next upkeep: pay the printed cost, or lose the game. "Pay" is offered only when you can afford it and taps your mana when chosen. The computer opponent always pays when it can. A player who loses this way is shown as "out (a card's effect)". |
| **Draw at the next upkeep** | Spells that end "Draw a card at the beginning of the next turn's upkeep" (the Mirage and Ice Age cantrips) give you the card at the start of the next turn, whoever's turn it is, and only once. "At the beginning of your next upkeep, …" waits for your own turn. **Not automatic yet:** the same sentence on a permanent's enters trigger, and Pact of Negation's payment. |
| **"Spells can't be countered"** | While a permanent says "Creature spells you control can't be countered" (Rhythm of the Wild), "Noncreature spells you control …" or "Spells can't be countered", a matching spell stays on the stack when something tries to counter it, and the counterspell is still used up. **Not automatic yet:** Rhythm of the Wild's riot grant. |
| **Green Sun's Zenith and the Beacons** | A spell that ends "Shuffle ~ into its owner's library" goes back into its owner's library as it resolves, and the library is shuffled. A countered copy of the spell goes to the graveyard as usual, and one cast with flashback is still exiled. |
| **Natural Order and Chord of Calling** | Searches can name a colour ("a green creature card") and a bound of "mana value X or less", which is the X you cast the spell with. Only cards that fit are offered. Natural Order's additional cost takes only a green creature, and it is not offered without one. **Not automatic yet:** Green Sun's Zenith shuffling itself back into your library. |
| **Fabled Passage and Tectonic Edge** | Fabled Passage puts the basic land it finds onto the battlefield tapped, then untaps it if that makes four or more lands under your control. Tectonic Edge's destroy ability is offered only while an opponent controls four or more lands. Triggers that ask "if an opponent controls N or more creatures (or lands, or artifacts)" check each opponent the same way. |
| **Chaos Warp, and shuffling into a library** | "The owner of target permanent shuffles it into their library" and "Target creature's owner shuffles it into their library" put the card into its **owner's** library, even if someone else controls it, and shuffle that library. Chaos Warp goes on: the owner reveals the top card, and if it is a permanent card, it enters the battlefield under the owner's control; otherwise it stays on top. The Hellions, Cerulean Sphinx and Lembas shuffle themselves in the same way. |
| **Reveal the top cards, keep a kind** | Sylvan Messenger, Goblin Ringleader, Mulch, Garruk's +1 and the rest of "reveal the top N cards of your library; put all <kind> cards revealed this way into your hand and the rest on the bottom (or into your graveyard)" now resolve on their own. The kind can be a card type ("creature and land" means either) or a creature or basic land type, and a changeling counts as every creature type. The cards kept are shown to the table. The rest go to the bottom in the order they were revealed. **Not automatic yet:** "cards of the chosen type" and "the top X cards". |
| **"For each permanent destroyed this way"** | Bane of Progress gets a +1/+1 counter for each artifact and enchantment its sweep actually destroyed, on any side of the table. The same works for sweepers that then gain life, lose life or draw "for each creature destroyed this way". An indestructible permanent that survives is not counted. Gamble finds a card, puts it in your hand, then discards a card from your hand at random, which may be the card it found. "Put two +1/+1 counters on ~ for each …" counts the same way. **Not automatic yet:** "can't be regenerated" riders, and counts of only the creatures you controlled. |
| **Fellwar Stone and Exotic Orchard** | They tap for any colour that a land an opponent controls could make. Only those colours are offered, and the auto-tapper uses them the same way. Tapped lands still count. An opponent's Command Tower counts only for its own commander's colours, and two Orchards facing each other make nothing. A land that another effect has turned into a Swamp counts as able to make black. Colourless never counts. |
| **"If you've cast a spell this turn"** | Triggers that ask whether you have cast a spell this turn now check: "if you've cast a noncreature spell this turn" (Alicia Masters, H.E.R.B.I.E. and the other Treasure and surveil makers), "… a creature spell …", "if you've cast two or more spells this turn", and "if you haven't cast a spell this turn". They count spells you cast, not copies or lands played. **Not automatic yet:** "instant or sorcery spells" counts (Arclight Phoenix) and "as long as" versions of the same words. |
| **Mystic Sanctuary** | "When this land enters untapped, …" now triggers only when the land actually arrives untapped. Mystic Sanctuary, played beside three other Islands, offers to put an instant or sorcery from your graveyard back on top of your library. Tapping it for mana in response does not cancel the trigger. |
| **Esper Sentinel** | Esper Sentinel now triggers on each opponent's first noncreature spell each turn. A creature spell cast first does not use it up. The caster is asked whether to pay {X}, where X is the Sentinel's power when the question is asked; if they do not pay, the Sentinel's controller draws a card. |
| **Living Death and Windfall** | Living Death swaps every player's graveyard creatures for their battlefield creatures. The creatures that die in the swap stay in the graveyard. Windfall makes every player discard their hand and then draw as many cards as the largest hand discarded. |
| **Reanimate and Insurrection** | Reanimate ("Put target creature card from a graveyard onto the battlefield under your control") can take a creature from any graveyard, and you lose life equal to its mana value. Insurrection untaps every creature and gives you control of all of them, with haste, until end of turn. They go back to their owners when the turn ends. |
| **Entwine** | Modal spells with "Entwine {N}" now offer an extra row when you can afford it: "Cast … with entwine {N}" takes every mode at once. Without paying, you choose one mode as usual. **Not automatic yet:** entwine costs that are not mana, such as "Entwine—Sacrifice three lands". |
| **Offspring** | Creatures with "Offspring {N}" can be cast with the extra cost; the play row reads like a kicked cast. When one cast that way enters, you get a 1/1 token copy of it with the same abilities. **Not automatic yet:** if the creature leaves the battlefield before that trigger resolves, no token is made, although the rules would still make one. |
| **Embalm and eternalize** | Creatures with "Embalm" or "Eternalize" now offer that ability from your graveyard at sorcery speed. The card is exiled and you get a token copy: a white Zombie with no mana cost for embalm, or a black 4/4 Zombie for eternalize. The token keeps the card's other abilities. |
| **Transmute** | Dimir transmuters (Dimir House Guard, Muddle the Mixture and the rest) now offer "Transmute" from your hand at sorcery speed. Pay the cost, discard the card, and pick any card in your library with the same mana value. |
| **Backup** | A creature with "Backup N" now asks for a target as it enters and puts N +1/+1 counters on it. If you pick another creature, that creature also gets the backup creature's keywords (Deathtouch, Flying, First strike and so on) until end of turn. Since D927 a triggered or activated ability below Backup is handed on too; see the newer Backup row. |
| **Partner lines, and life for everyone** | A commander whose only unread line was "Partner", "Partner—Survivors", "Choose a Background" or "Doctor's companion" now counts as fully read. Those lines only decide which second commander a deck may have, and the deck builder already checks that. "Each player loses 2 life" and "Each player gains 3 life" now read, and they include you. **Not automatic yet:** "Partner with <name>", whose enter trigger fetches the named partner. |
| **More mana shapes** | "Add three {G}" and other amounts written as words now make that much mana. Gilded Lotus's "three mana of any one color" offers one button per colour, three of it each time. Jeska's Will's "Add {R} for each card in target opponent's hand" counts that player's hand. **Not automatic yet:** Castle Garenbrig and Jeweled Lotus, whose mana can only be spent on certain things: the table cannot yet pay for the land's own cost and use the mana in the same step. |
| **Akroma's Will and the Will cycle** | "Choose one. If you control a commander as you cast this spell, you may choose both" now offers both modes together only while your commander is on the battlefield. Akroma's Will's modes read, including "flying, vigilance, and double strike" and "protection from each color". **Not automatic yet:** Jeska's Will's modes (mana for each card in an opponent's hand, and playing exiled cards this turn). |
| **Tectonic Edge, Rakdos Charm and Homeward Path** | Tectonic Edge's ability is offered only while an opponent controls at least four more lands than you. Rakdos Charm's third mode makes each creature deal 1 damage to its own controller. Homeward Path gives every stolen creature back to its owner. |
| **Phyrexian Tower and Craterhoof Behemoth** | Phyrexian Tower's "{T}, Sacrifice a creature: Add {B}{B}" now works when you press it and pick the creature. It is never used automatically to pay for a spell. Craterhoof Behemoth and other team pumps "where X is …" count when the ability resolves, the Behemoth itself included. The bonus stays fixed for the turn, so creatures arriving later are not pumped. |
| **Mana abilities that cost mana: Cabal Coffers and the filter lands** | A land or artifact whose mana ability costs mana before the tap now works when you press it. Cabal Coffers ("{2}, {T}: Add {B} for each Swamp you control") pays its {2} from your other lands. Cascade Bluffs and the other filter lands turn one hybrid mana into the two-mana combination you pick. These are never used automatically to pay for a spell, so press them yourself first. |
| **Commands, Austere Command and Farewell** | "Choose two —" spells (Kolaghan's Command and the other Commands) now offer every pair of modes, and only pairs. "Choose one or more —" (Farewell) offers any combination. "Destroy all creatures with mana value 3 or less" and other mass effects limited by mana value, power or toughness now read. Typed team pumps such as "Non-Human creatures you control get +3/+3" pump the right creatures. **Not automatic yet:** Akroma's Will's "choose both if you control a commander" header, and "Each creature deals 1 damage to its controller" (Rakdos Charm). |
| **Lotus Cobra and Tireless Provisioner** | A trigger or spell that says "add one mana of any color" (Lotus Cobra's landfall) now asks which colour and adds it. The opponent bot picks the colour its hand needs most. Tireless Provisioner asks whether you want a Food or a Treasure. |
| **Mana for each thing you control** | Gaea's Cradle, Elvish Archdruid, Priest of Titania and Everflowing Chalice now tap for one mana per creature, Elf or charge counter. The amount is counted when you tap, and the table counts it when deciding what you can afford. With nothing to count, the source makes no mana and is not offered for paying. **Not automatic yet:** Cabal Coffers and other counted mana with an extra cost before the tap, and counts of cards in hand. |
| **Ophiomancer and Seedborn Muse** | "If you control no Snakes" and other "if you control no …" conditions now read, so Ophiomancer makes a Snake each upkeep only when you have none. Seedborn Muse untaps all your permanents during every other player's untap step. A permanent that "doesn't untap during its controller's next untap step" stays tapped through those, and waits for your own. |
| **Greatest power, and a target's mana value** | "Draw cards equal to the greatest power among creatures you control" (Rishkar's Expertise, Return of the Wildspeaker) now counts from your creatures as they are when the spell resolves, pumps included. Feed the Swarm makes you lose life equal to the destroyed permanent's mana value. **Not automatic yet:** life or damage equal to a removed creature's power or toughness, which depends on how it looked the moment it left. |
| **Ward beside other keywords, and taxes** | A creature printed "Flying, ward {2}" now has both its flying and its ward. Before, the whole line was skipped. Smothering Tithe and other "… unless that player pays {N}" triggers ask the player who drew or cast whether to pay. A player who cannot afford it is not asked, and the effect happens. **Not automatic yet:** "counter it unless that player pays" on a cast trigger, and taxes whose price is X. |
| **Choices made by another player** | When a card says another player "may" do something, that player is now asked, not you. This covers "Target player may draw a card", "Each opponent may …" (each one answers for themselves), "Its controller may draw a card" after a removal spell, and Fecundity ("that creature's controller may draw a card"). If the action itself asks a question, such as which land to put down, the same player answers it, and only after saying yes. |
| **Devotion and the Theros gods** | "Your devotion to black" now counts: the coloured mana symbols in the mana costs of your permanents. A hybrid symbol counts once, and generic mana never does. Gray Merchant drains by it, and gain-life, draw, damage and +X/+X effects can all use it. The Theros gods (Purphoros, Heliod, Erebos, Nylea, Athreos and the rest) are not creatures until your devotion reaches the number they print. Below it they are only enchantments, so they cannot attack or block. |
| **Lands from hand, graveyard cards to the top, drain and gain** | Sakura-Tribe Scout and the other "put a land card from your hand onto the battlefield" cards now ask which land; tap none to decline. It does not use your land drop. Elvish Piper's creature version works the same way. Academy Ruins and "put target … card from your graveyard on top of your library" move the card you aim at. Gray Merchant-style "You gain life equal to the life lost this way" gives back exactly what the opponents lost. **Not automatic yet:** Gray Merchant's devotion count, and "any number of target cards" to the top. |
| **Token anthems, team protection and tutors to the top** | Intangible Virtue ("Creature tokens you control get +1/+1 and have vigilance") now pumps your tokens and leaves your other creatures alone. Heroic Intervention gives every permanent you control hexproof and indestructible, lands and enchantments included. Vampiric Tutor and Worldly Tutor search, shuffle, then put the card you picked on top. Mental Misstep can target only a spell whose mana value is exactly 1. |
| **Death triggers that name a player** | Grave Pact ("each other player sacrifices a creature"), Massacre Wurm ("that player loses 2 life" when an opponent's creature dies) and "that creature's controller draws a card" now read. The player is the one whose creature died, so in a pod Massacre Wurm drains only the seat that lost the creature, and Grave Pact spares you. Ponder-style "put them back in any order" now tells the table the picks go back on top, so the bar asks you to tap every card in order. **Not automatic yet:** Fecundity, whose "may" is asked of another player, not of you. |
| **Free spells while you control a commander** | Fierce Guardianship, Deadly Rollick, Flawless Maneuver and Obscuring Haze show an extra row — "Cast … for its commander bonus (free, because you control a commander)" — while your commander is on the battlefield. Pick it to cast the spell for nothing. With your commander in the command zone the row is not offered. **Not automatic yet:** Deflecting Swat's "choose new targets for target spell or ability". |
| **Token and counter doublers** | Anointed Procession, Parallel Lives and Doubling Season now double the tokens you make (two of them make four times as many). Hardened Scales adds one +1/+1 counter, Corpsejack Menace and Branching Evolution double them, and Doubling Season doubles every kind of counter put on your permanents. With several at once, the extra counter is added before the doubling, so Hardened Scales plus Doubling Season turns one counter into four. They only affect your own permanents (Primal Vigor's affects everyone's creatures), and they stop working if the card loses its abilities. **Not yet:** Doubling Season does not double a planeswalker's starting loyalty, and a Saga's lore counters are never doubled. |
| **Brainstorm, Ponder, Wheel of Fortune** | **Brainstorm** draws three, then asks you for two cards from your hand to put back — **the first one you pick goes on top**. **Ponder** shows you the top three cards and asks you to pick all three in the order you want them, the first on top; then it asks whether to shuffle, and draws. **Wheel of Fortune** (and "each player discards their hand") throws away every player's hand and deals each player seven. |
| **"Target nonartifact creature" and the like** | Go for the Throat and every other "non-<type>" target — "nonartifact creature", "nonenchantment permanent", "noncreature artifact" — now point only at what they say. It is checked as the game stands: a creature that has become an artifact can no longer be chosen for Go for the Throat. |
| **The top of your library: Courser of Kruphix, Oracle of Mul Daya** | While one is out, **everybody can see the top card of that player's library**: its name appears beside "deck" on that player's strip, and your own shows up in a "Top of your library" row next to your exile. If it is a land, tap it there to play it as your land for the turn ("Play Forest from the top of your library"); only the top card can be played, and a spell on top stays where it is. When the card is played or drawn, the next one is revealed. |
| **Extra land drops; lands from your graveyard** | Azusa, Lost but Seeking (two extra land drops), Aesi, Oracle of Mul Daya and the other "You may play an additional land on each of your turns" cards now let you play more lands in a turn, for as long as they are on the battlefield. With Crucible of Worlds or Ramunap Excavator out, **tap a land in your graveyard** to play it as your land for the turn ("Play Forest from your graveyard"); spells in the graveyard stay where they are. **Not automatic yet:** Dryad of the Ilysian Grove's "lands you control are every basic land type". |
| **Cultivate, Kodama's Reach, and Path to Exile's land** | Cultivate and Kodama's Reach ask you for up to two basic lands: **the first one you pick goes onto the battlefield tapped, the second into your hand** — the prompt says so. If you take only one, it goes onto the battlefield. Path to Exile, Assassin's Trophy and Ghost Quarter now let **the player who lost the card** search their own library for a basic land: the question appears on their screen, not yours, and they may decline. |
| **Removal that gives the victim a token; "no maximum hand size"** | Beast Within, Generous Gift, Pongify and Rapid Hybridization now give the token to **whoever controlled the destroyed card**, not to you; Swan Song and An Offer You Can't Refuse give it to whoever cast the countered spell. Cards that say "target opponent creates …" or "each opponent creates …" give it to them. Pongify and Rapid Hybridization's "It can't be regenerated" works even with the token sentence after it. Reliquary Tower, Thought Vessel and the other "You have no maximum hand size" cards now stop the end-of-turn discard down to seven for as long as you control one. |
| **Costs that tap your other permanents** | More cards whose cost is "Tap an untapped … you control" now work: a Gate (Crackling Perimeter), a Desert, "two artifacts and/or creatures" (Adaptive Gemguard), and "**another** untapped creature" (Black Oak of Odunos), which never taps the card itself. Mana abilities with this cost work too — Birchlore Rangers' "Tap two untapped Elves you control: Add one mana of any color", and Holdout Settlement, Loam Dryad and Jaspera Sentinel's "{T}, Tap an untapped creature you control". **You press those yourself** — the automatic tapper never uses them, because it would be choosing which of your creatures to tap, and that could be an attacker you wanted. The table picks the creatures to tap the same way it does for crew: the weakest first. |
| **Lands that make mana only for the chosen creature type** | Unclaimed Territory, Secluded Courtyard and Pillar of Origins now work. The lands show up once per creature type when you play them — your own deck's types first, most common first — and the coloured mana they make can only be spent on a creature spell of that type (Secluded Courtyard: also on an ability of a creature of that type); otherwise they tap for colourless. The automatic tapper knows this and uses them only where they are allowed. **Not automatic yet:** Cavern of Souls (its "that spell can't be countered" part is the missing piece), and a changeling creature spell does not yet count as every type for these lands. |
| **"Of the chosen color" anthems, and spells of the chosen type or color** | Hall of Triumph and Heraldic Banner ("creatures you control of the chosen color get +1/+1", or +1/+0) now pump the right creatures, and a creature that *became* that colour counts — an Alloy Golem that chose green is green for Hall of Triumph. Vanquisher's Banner and Chronicle of Victory draw when you cast a creature spell of the chosen type; Diamond Mare and Prism Ring gain life on a spell of the chosen colour; Diamond Knight grows. Cards that watch **everybody's** spells of a colour — Curse of Wizardry, Jeweled Torque — work too. When the table picks for you, it names the colour your opponents play for these, so Curse of Wizardry never ends up cursing you. |
| **Lands and mana rocks that make "one mana of the chosen color"** | The Thriving lands (Thriving Grove and the rest), the Gates that "choose a color other than …", Uncharted Haven, Shimmerdrift Vale, Valgavoth's Lair, Night Market and the other "enters tapped, choose a color" lands, Coldsteel Heart, Sol Grail, Quirion Elves and Silhana Starfletcher now work. **A land shows up once per colour it can choose** — "Play Thriving Grove, choosing red" — so you pick the colour by picking the row; a Thriving land never offers its own colour, because it already makes that. A mana rock or creature asks as it resolves, like any other "as it enters, choose" card. Afterwards it taps only for that colour (a Thriving land for its own colour or the chosen one), and the mana pips at the bottom of the table light only those colours. A land put onto the battlefield some other way (fetched, or by an effect) gets the colour the table picks for you: the commonest colour among your own cards, never a colour the land is not allowed to choose. |
| **"As it enters, choose a creature type" (or a color)** | Cards like Adaptive Automaton, Rally the Ranks, Engineered Plague, Cover of Darkness, Alloy Golem and Order of the Stars now ask as they resolve, before anyone can respond. The list of creature types is the ones at your table — your own cards first, most common first, then any type on a battlefield or in a graveyard — rather than every type ever printed. The answer stays with the card: "creatures you control of the chosen type get +1/+1", "~ is the chosen type", "~ has protection from the chosen color" and "~ is the chosen color" all follow it, and a creature of that type that arrives later is included. If the card leaves the battlefield it forgets the answer and chooses again when it returns. **One thing to know:** if one of these cards is put onto the battlefield without being cast (reanimated, flickered, put in by an effect), the table picks for you — the type you have most of on the battlefield, or for a card that hurts a type, the type your opponents have most of. Obelisk of Urd and Voice of All work this way too now. **Not automatic yet:** mana "of the chosen color", "creatures of the chosen color get …", "whenever you cast a spell of the chosen type", and cost reductions for the chosen type. |
| **Partner commanders** | A pasted list can name **two commanders**: put both under the `Commander` header. They are kept as a pair when the cards allow it — both say **Partner**, each says **"Partner with"** the other, both share the same **"Partner—"** kind (Friends forever, Character select, Survivors), one says **"Choose a Background"** and the other is a **Background**, or one is a **Doctor's companion** and the other a **Time Lord Doctor**. Both start in the command zone, and **each one has its own tax**: casting the first a second time costs {2} more, while the other still costs what it says. **Twenty-one combat damage from one of them** knocks a player out; twenty from each does not. If the two cannot be paired, the second one is shuffled into the deck like any other card and the table says why. A third card under the header always goes into the deck. On a tabletop game the commander-damage button still counts per seat, not per partner. |
| **Classes; proliferate** | A Class's "{cost}: Level 2" and "Level 3" buttons work in your main phase, one level at a time, and each level's abilities switch on from that level and stay; a Class that leaves the battlefield comes back at level 1. Most Classes still have a line the table cannot read, so they are only partly automatic. **Proliferate** now adds only to real counters — it used to hand out a second regeneration shield and count "kicked" and "renowned" as counters. |
| **Spacecraft and Station** | A Spacecraft's **Station** button (in your main phase) asks you to tap another creature you control and puts that many charge counters on it — its power. Each STATION band's abilities and keywords switch on at its number and stay on above it, and at its last band a Spacecraft printed with a size becomes an artifact creature of that size. 19 of the 67 legal Spacecraft read whole; "When this Spacecraft enters" now reads everywhere. **Not automatic yet:** Spacecraft with a band line the table cannot read, and Planets. |
| **Level up, from a pasted deck** | Every leveler whose bands the table can read (16 of the 26 legal ones: Kargan Dragonlord, Brimstone Mage, Kabira Vindicator, Guul Draz Assassin and the rest) now levels up at sorcery speed for its printed cost and becomes each band's size, with its keywords, abilities and anthems — and only that band's: Brimstone Mage's bigger ping exists only at its level, and Kabira Vindicator's two anthems never stack. **Not automatic yet:** levelers with a band line the table cannot read (Hexdrinker's "protection from everything", Halimar Wavewatch's islandwalk), and Spacecraft (Station). |
| **A tribe attacking; blocked; "When you cast"** | "Whenever a Dragon you control attacks" (Atarka, Kolaghan, Utvara Hellkite) fires for that creature type only. "Whenever a creature you control becomes blocked" fires for your creature when it is blocked. "When you cast a creature spell" works like "Whenever". "When ~ enters or is turned face up" fires on either. **Not automatic yet:** "Whenever a permanent is turned face up" (any permanent), and "a Samurai or Warrior attacks alone". |
| **"Whenever one or more cards leave your graveyard"** | Fuming Effigy, Garrison Excavator and Chalk Outline ("… creature cards …") fire once each time cards leave your graveyard together — exiled by a Bojuka Bog, returned to your hand, reanimated, cast from there — however many went. Cards leaving an opponent's graveyard do not count, and the creature version waits for a creature card. |
| **"Whenever one or more +1/+1 counters are put on …"** | Benthic Biomancer, Dreamdrinker Vampire and the "on a creature you control" payoffs fire once each time counters go on — two counters from one effect is one trigger. Counters a creature enters with count. An opponent's creature getting counters does not fire "you control", and taking a counter off, or a regeneration shield, never fires anything. **Not automatic yet:** "Whenever **a** +1/+1 counter is put on" (once per counter). |
| **Cards that come back from the graveyard by themselves** | A card whose ability returns it from your graveyard — "Whenever a land you control enters, you may return this card from your graveyard to the battlefield tapped", "At the beginning of your upkeep, you may return this from your graveyard", "… you may pay {1}. If you do, return it to your hand" — now watches from the graveyard. The table asks its owner **Yes** or **No** (or whether to pay) when it happens. On the battlefield those abilities do nothing. **Not automatic yet:** returns with an extra rider ("It gains haste until end of turn", "with a finality counter on it"). |
| **"Whenever you attack with three or more creatures"; enters from anyone** | Chivalric Alliance, Armasaur Guide and the rest fire once per attack, and only when at least that many creatures were declared. "Whenever a creature enters" (Carnival of Souls), "Whenever an artifact enters", "Whenever a land enters" fire for anybody's, the card's own arrival included; "Whenever a creature an opponent controls enters" fires only for theirs. **Not automatic yet:** "deals combat damage to a player or planeswalker", and "whenever an artifact is put into a graveyard from the battlefield". |
| **Monstrosity and adapt from a pasted deck; taking a keyword away** | Any card printing "{cost}: Monstrosity N." or "{cost}: Adapt N." works as the keyword does: monstrosity puts its counters on once and the button then goes away; adapt stays offered but does nothing while the creature already has +1/+1 counters. Downdraft, Radjan Spirit and the like ("Target creature loses flying until end of turn") take the keyword off that creature for the turn. **Not automatic yet:** "Monstrosity X", and "When this creature becomes monstrous" triggers. |
| **Tap or untap; damage to you as well** | Twiddle, Puppet Strings, Elder Druid and Trickster Mage ("Tap or untap target creature") ask **Tap** or **Untap** as they resolve; the computer player taps your things and untaps its own. Char, Fireslinger, Brothers of Fire and Goblin Artillery deal their damage and then the damage to you, and if the target is gone by then, neither happens. **Not automatic yet:** "tap or untap" on two or more targets at once. |
| **Your whole team gains a keyword; graveyard hate** | "Creatures you control gain flying until end of turn", "… gain haste", "Other creatures you control gain …", "Attacking creatures gain first strike" give the keyword to the creatures there as it resolves (one that arrives later does not get it). Bojuka Bog, Tormod's Crypt, Nihil Spellbomb and the like ("Exile target player's graveyard", "Exile all cards from target player's graveyard"), "Exile each opponent's graveyard" and "Exile all graveyards" now empty the graveyard into exile. **Not automatic yet:** three or more keywords in one grant, and keywords the table does not run (banding). |
| **"Without flying", and the untap symbol** | "Tap target creature without flying", "Target creature without flying can't block this turn" and the rest offer only creatures that lack the keyword right now; give one flying in response and it is out of reach. Abilities whose cost is the **untap symbol** — Hateflayer, Farmstead Gleaner, Duergar Mine-Captain — show only while the card is tapped, untap it as you pay, and need a creature to have been yours since the turn began, exactly like {T}. **Not automatic yet:** snow mana ({S}) costs. |
| **Bring back a cheap creature, or bring yourself back** | "Return target creature card with mana value 3 or less from your graveyard to the battlefield" (and "… to your hand", and "permanent card", and "tapped") offers only the cards in your graveyard that fit. Creatures such as Bone Dragon and Advanced Stitchwing that say "{cost}: Return this from your graveyard to the battlefield (tapped)" show that button on the card in your graveyard. Exile the card in response and the ability does nothing. **Not automatic yet:** "with mana value X or less", "with total mana value", and returns that are triggered while the card sits in the graveyard ("At the beginning of your upkeep, return …"). |
| **"Target creature with power 2 or less"** | Removal and tricks with a size limit — Cruel Cut, Defeat, Complete Disregard, Reave Soul, Gallant Strike ("toughness 4 or greater"), Goblin Tunneler and the Pathmage family ("can't be blocked this turn") — offer only the creatures that fit, measured as they are right now: pump a creature out of range in response and the spell can no longer take it. "With power 3 or less an opponent controls" works whichever way round it is printed. **Not automatic yet:** "with power or toughness 2 or less". |
| **Auras and Equipment that act on their creature** | (The computer player no longer presses a free "Regenerate" again while the creature already has a shield.) "{G}: Regenerate enchanted creature" (Carapace, Blessing of Leeches), "{1}: Enchanted creature gets +1/+1 until end of turn" (Armor of Faith, Briar Shield) and "Equipped creature gains first strike until end of turn" now do it to the creature they are on. An Equipment on nothing does nothing. Moving an Equipment to another creature takes its own bonus with it, but what its ability already gave the first creature lasts until end of turn, as the rules say. **Not automatic yet:** "Exile enchanted creature" and "Destroy enchanted creature" as an Aura's own ability, and an Aura that is sacrificed to pay for its own ability (Carapace, Briar Shield) — the table cannot yet remember which creature it was on. |
| **"Activate only if …"** | Abilities with a condition at the end are offered only while it holds, and refused if you try anyway: Weathered Wayfarer (an opponent has more lands), Fool's Tome (no cards in hand), Bloodline Keeper (five Vampires), Caged Zombie (a creature died this turn), Gerrard Capashen (while attacking), cards that come back from your graveyard. **Threshold, Metalcraft, Hellbent, Delirium, Morbid, Ferocious and Corrupted** abilities that spell their condition out work the same way, Mox Opal included: it makes no mana until you have three artifacts. **Not automatic yet:** "creatures you control have total power 8 or greater", Tainted lands ("only if you control a Swamp" on a mana ability), and "Add {C} for each" mana. |
| **"If an opponent controls more lands than you"** | Catch-up cards check the board when their trigger goes off: "if an opponent controls more lands than you" (Knight of the White Orchid, Loyal Warhound), "if you control fewer creatures than an opponent", "if an opponent has more life than you" and "if you have more life than an opponent". In a pod it is enough that **one** opponent is ahead (or behind); players who have left the game do not count. **Not automatic yet:** the same comparison with artifacts, enchantments or cards in hand. |
| **Auras on lands** | Abundant Growth, Gift of Paradise and the Fields give the enchanted land their ability: it taps for any colour, or gains the printed activated ability. **Not automatic yet:** Wild Growth, Fertile Ground, Utopia Sprawl and Overgrowth ("whenever enchanted land is tapped for mana, … adds an additional …"). |
| **Lords, tribes and Slivers** | "Other Goblin creatures you control get +1/+1", "Elves you control have haste", "Creatures you control get +1/+1 and have trample" and "All Slivers have …" apply on their own. "All Slivers" includes your opponents' Slivers, as printed. A quoted ability ("Creatures you control have '{T}: Add {G}.'") is given to each creature, mana abilities included. **Not automatic yet:** Class levels, solved Cases and Spacecraft station bands are shown as not yet automated rather than switched on from the start. |
| **Every step a card names** | "At the beginning of each combat", "combat on each opponent's turn", "each player's draw step", "each opponent's draw step", "your second main phase" and "each player's precombat main phase" trigger on their own. **Not automatic yet:** "at the beginning of your next upkeep", which another effect schedules. |
| **Opponents' upkeeps, and curses on creatures** | "At the beginning of each opponent's upkeep" and "each opponent's end step" fire on their turns only. Auras that say "At the beginning of the upkeep of enchanted creature's controller" hit whoever controls that creature now. Stealing an enchanted creature keeps its Auras on it, as at a real table. **Not automatic yet:** "each opponent's draw step", "combat on each opponent's turn", curses that enchant a player. |
| **Command Tower and Arcane Signet** | Make only the colours in your commander's colour identity (its mana cost, its colours and the mana symbols in its rules text). Partners combine. In a game without a commander they make nothing, which is the rule. |
| **Cast triggers: whose turn, from where, kicked** | "Whenever you cast a spell during an opponent's turn", "your first spell during each opponent's turn", "a spell from your graveyard", "a spell from anywhere other than your hand" and "a kicked spell" now trigger on their own. **Not automatic yet:** "your first instant or sorcery spell each turn", "a creature spell that has an Adventure". |
| **Return to hand to pay** | "Return a land you control to its owner's hand" (Meloku, Quirion Ranger) and "Return this card to its owner's hand" (Gossamer Chains) are paid for you. The table returns a land you already tapped for mana first, so tapping a Forest and then returning it works the way it does at a real table. **Not automatic yet:** "a tapped creature", "snow lands", and the same cost on a mana ability. |
| **Discard a kind of card, or at random** | "Discard a creature card" (or a land card, an instant or sorcery card) offers only the cards in your hand that fit. "Discard a card at random" picks for you; nobody chooses, and a replay picks the same card. **Not automatic yet:** "Discard two cards" and "Discard a nonland card". |
| **Exile from your graveyard to pay** | Abilities that cost "Exile a creature card from your graveyard", "Exile two cards from your graveyard" or "Exile an instant or sorcery card from your graveyard" are offered whenever your graveyard has enough. The table picks the cards for you, spending cards with no second life (no flashback, no escape) first. **Not automatic yet:** "Exile X cards", "any number of cards", "a historic card", and the same cost on a mana ability. |
| **Descend** | "If you descended this turn" knows whether a permanent card (not a token, not an instant or sorcery) went to your graveyard this turn, from anywhere. "Descend 4" and "Descend 8" abilities switch on when four or eight permanent cards are in your graveyard. **Not automatic yet:** Molten Collapse's "choose both instead", and descend abilities whose effect the table cannot yet read. |
| **Cheaper for the right target** | "This spell costs {3} less to cast if it targets a tapped creature" is priced by the target you choose. When you can only afford the cheaper cast, the table offers only the targets that earn it. A permanent the cost uses another way (the creature you sacrifice, a Treasure, a creature tapped for the cost) is never also spent for the mana. **Not automatic yet:** "if it targets a creature that was dealt damage this turn", "a creature token", and other target conditions the table cannot yet read. |
| **Tap your creatures to pay** | Abilities that cost "Tap an untapped creature you control", "Tap two untapped creatures", "Tap an untapped Ally you control" or "Tap two untapped artifacts" are offered whenever you have enough, and the table taps your weakest ones for you (the card itself last). Summoning-sick creatures can pay. **Not automatic yet:** the same cost on a mana ability ("Tap an untapped creature you control: Add {G}"). |
| **Retrace** | Flame Jab, Raven's Crime and the other Shadowmoor and Eventide spells with "Retrace": the card in your **graveyard** is offered as a cast — its normal mana cost plus **discarding a land card** from your hand, which the table asks you to pick (only land cards are offered). It resolves as usual and goes back to your graveyard, ready to be retraced again. No land in hand, no offer. |
| **Disguise** | Cards with "Disguise {cost}" (Riftburst Hellion, Bolrac-Clan Basher, Forum Familiar and the rest of Murders at Karlov Manor's) can be cast **face down for {3}** as a 2/2 with **ward {2}**, the same way morph cards are, and turned face up any time you could pay the disguise cost. While it is face down, a spell or ability an opponent aims at it is countered unless they pay {2}; once it is face up the ward is gone and the card is itself. A face-down morph creature has no ward, as before. **Not automatic yet:** cloak (putting a card face down with ward from another effect). |
| **Affinity for things other than artifacts** | "Affinity for Plains" (Razor Golem), "for Islands" (Spire Golem), "for creatures", "for Equipment", "for Cats" and other creature types, "for historic permanents", "for outlaws" and "for tokens": the spell costs {1} less for each of those you control, counted at the moment you cast it, and the cast button says how much was taken off. Coloured mana in the cost is never reduced. **Not automatic yet:** affinity for things the table cannot count by type ("blue permanents"). |
| **Protection from things that are not colours** | "Protection from creatures" (Beloved Chaplain), "from artifacts", "from instants", "from Goblins" and other creature types (Foothill Guide, Baneslayer Angel's Demons and Dragons, Elite Inquisitor's Vampires, Werewolves and Zombies), "from multicolored", "from monocolored", "from snow" and "from everything" (Progenitus) now work the way protection from a colour always has: nothing with that quality can **damage** it, **enchant or equip** it, **block** it, or **target** it. Each is checked against what the other card is right now, so a land animated into a creature counts as a creature. **Not automatic yet:** protection with a condition ("from non-Spirit creatures", "from permanents with corruption counters on them") and protection from a chosen colour or player. |
| **Lands whose mana has strings attached** | "Spend this mana only to …": Ancient Ziggurat (creature spells), Mishra's Workshop (artifact spells), Haven of the Spirit Dragon (Dragon creature spells), lands and artifacts that pay only for abilities, for instants and sorceries, for noncreature spells, and so on. These lands **have no tap button** — the table taps them for you when you pay for something their mana is allowed to pay for, and only then, so a Ziggurat helps cast a creature and never a Lightning Bolt. If such a land makes more than the cost needs (Mishra's Workshop's three mana for a one-mana artifact), the extra is lost rather than left floating, because floating mana cannot remember what it was for. The faint "mana you could make" pips still count these lands. **Not automatic yet:** restrictions that are not about card types — "a multicolored spell" (Pillar of the Paruns), "colorless Eldrazi spells" (Eldrazi Temple), "a creature spell of the chosen type" (Cavern of Souls, Unclaimed Territory), "kicked spells", "costs that contain {X}" — those lines stay manual. |
| **Clones from a pasted deck** | Cards that say "You may have this enter as a copy of …": Stunt Double, Mirror Image, Clever Impersonator, Phyrexian Metamorph, Sculpting Steel, Copy Enchantment, Copy Artifact, Copy Land, Masterwork of Ingenuity, Glasspool Mimic, Malleable Impostor, Omni-Changeling and more. As the spell resolves the table asks which permanent to copy, offering only what the card allows — any creature, a creature **you** control, one an **opponent** controls, an artifact, an enchantment, a nonland permanent, an Equipment — and you can decline. The copy arrives as that card with its abilities and its entry trigger. The card's **exceptions** come with it: "it's a Shapeshifter Rogue in addition to its other types", "it isn't legendary", "it has flying" — and a clone of that clone copies those too, as the rules say. **Not automatic yet:** exceptions that add a quoted ability, change the name, add counters or depend on the copied card (Phantasmal Image, Spark Double, Mocking Doppelganger, Dack's Duplicate's dethrone), and copying when a clone enters some other way than being cast (returned from a graveyard or blinked) — it then arrives as itself. |
| **Day and night** | The Midnight Hunt werewolves (Bird Admirer, Reckless Stormseeker, Tavern Ruffian and the rest with **Daybound**). A game starts as neither. The first time a daybound card is on the battlefield **it becomes day**, and the top bar shows a **Day** or **Night** pill from then on (hover it for the rule). At the start of each turn, if the player whose turn just ended cast **no spells** during it, day becomes night; if they cast **two or more**, night becomes day. Only that player's spells count — spells other players cast at instant speed during their turn do not. By night every daybound card shows its werewolf side, and by day every one shows its human side, all at once and without using the stack. A daybound card that comes into play at night arrives already on its werewolf side. Cards that say "Whenever day becomes night or night becomes day" (Firmament Sage, Brimstone Vandal, Sunrise Cavalier) trigger on each change, and their "it becomes day as this enters" starts the clock. **Not automatic yet:** spells and abilities that say "it becomes night" or "it becomes day" (Into the Night, The Celestus, Tovolar), "if it's night" conditions, and Angel of Eternal Dawn's "it can't become night". |
| **Explore** | "When Merfolk Branchwalker enters, it explores." The table reveals the top card of your library. A **land** goes straight into your hand — nothing to choose. Anything else puts a **+1/+1 counter** on the creature, and the table asks you whether to put that card into your graveyard or leave it on top: tap it to bin it, or confirm to keep it. Works on entering (Merfolk Branchwalker, Brazen Buccaneers, Seekers' Squire and a dozen more), on dealing combat damage (Emperor's Vanguard), as an activated ability (Seeker of Sunlight, Tomb Robber, Legion Vanguard), and on Path of Discovery, where the creature that entered is the one that explores and gets the counter. With an empty library nothing happens. **Not automatic yet:** "explores, then it explores again" (Jadelight Ranger), "explores X times", "target creature explores", the cards that watch a creature explore (Wildgrowth Walker, Lurking Chupacabra), and the replacement on Topography Tracker. |
| Cycle a land from your hand | Tap it in hand: beside **Play**, it offers its cycling ability. It costs **one mana of the land's own colour** — {B} for Barren Moor, {R} for Forgotten Cave, and so on — and the card, and draws you another. (These cycled for {2} here until the cards were checked against their Oracle text; the printed cost is the coloured one.) |
| **Typecycling**: Mountaincycling, basic landcycling and the rest | "Mountaincycling {2}" is cycling that **searches** instead of drawing: pay {2}, discard the card from your hand, and pick a Mountain from your library to put into your hand; then your library is shuffled. Tap the card in hand and the cycling is offered beside casting it. Only cards of the printed kind light up — a Mountain for Mountaincycling, any **basic** land for basic landcycling (a Barren Moor is not one), an artifact land for artifact landcycling, a Wizard for Wizardcycling. You may also take nothing. It still counts as cycling, so Drannith Healer and the other cards that watch you cycle see it. 102 of the 103 legal cards with one of these are automatic (Hill Gigas, Ash Barrens, Fiery Fall, Twisted Abomination, Sojourner's Companion and the rest). **Not automatic yet:** Tectonic Reformation, which gives cycling to other cards. |
| Feed a creature to **Kalitas** | **Kalitas, Traitor of Ghet** ({2}{B}{B} 3/4 lifelink in Ashen Rite) exiles any nontoken creature an opponent controls that would die and leaves you a 2/2 black Zombie. Its third ability spends them: **{2}{B}, Sacrifice another Vampire or Zombie: put two +1/+1 counters on Kalitas.** The play lists only what may be fed to it — another Vampire or Zombie you control, never Kalitas itself — and is not offered when you have none. |
| Cast a spell that costs a creature | Two cards read **"As an additional cost to cast this spell, sacrifice a creature"**: **Bone Splinters** ({B} sorcery, destroy target creature, in Ashen Rite and Dawn Tithe) and **Village Rites** ({B} instant, draw two, in Ashen Rite). Tap it, then tap the creature to feed it — the cost is asked for before the target, the order the rules put them in. An **additional cost** is paid as the spell is cast, so the creature is in the graveyard before anybody may respond: it cannot be saved in reply, and killing it in response cannot deny the spell. And a cost you cannot pay is not one you may pay (CR 601.2h), so with no creature to feed it the spell is not offered at all — it reads *it asks for a creature to sacrifice, and you have none* rather than sitting on the stack waiting for one. |
| Pair two of your creatures | Two cards in Verdant Guard have **soulbond**: **Trusted Forcemage** ({2}{G} 2/2) and **Wolfir Silverheart** ({3}{G}{G} 4/4). As one of them arrives, the table asks which other unpaired creature of yours to pair it with — tap one, or decline. While they are paired **both** get the bonus, so a Silverheart next to a Grizzly Bears is an 8/8 and a 6/6. The pair also forms the other way round: with the soulbond creature already out, the next creature you play asks **Pair them?**. Two things worth knowing. The bonus is **rented** — kill either half and the other shrinks in the same instant, which is why a six-mana 4/4 making eight points of board is fair. And the pair breaks whenever the two stop being two creatures you control, including a **change of control**: an Act of Treason on half of a pair takes four points off the other one as well. A paired creature says **PAIR** on its corner and names its partner on its own sheet. |
| Give a creature an ability it was never printed with | **Tandem Lookout** ({2}{U} 2/1) in Skyward Writ has soulbond, and while it is paired **each of those creatures has "Whenever this creature deals damage to an opponent, draw a card"** — any damage, so a paired creature that taps to deal damage draws as well as one that attacks. The ability belongs to whichever creature is holding it, which is the whole decision: pair the Lookout with your flier and the *flier* draws, so a 2/2 nobody can block is suddenly a card a turn. A creature holding a borrowed ability lists it on its own sheet as **has draw a card**, because nothing in its own text box says so. It goes away the moment the pair breaks, but an ability already waiting to resolve still resolves. A pasted deck's Aura that says **Enchanted creature has "…"** works the same way. |
| Draw off a creature with **Ophidian Eye** | **Ophidian Eye** ({2}{U} Aura, flash) in Skyward Writ reads *Whenever enchanted creature deals damage to an opponent, you may draw a card.* It is the Eye's ability and not the creature's, which matters three ways: **you** draw, whoever controls the creature; a creature that has lost all its abilities still feeds it; and the table asks **Yes** or **No** each time. Any damage to an opponent counts, not only combat damage. Kill the Eye, or the creature under it, and the drawing stops. |
| Spend a token for mana, or for a card | Two decks make **artifact tokens that are meant to be used up**. **Pirate's Prize** ({3}{U}, Tidal Mind) draws two cards and leaves a **Treasure**: `{T}, Sacrifice this artifact: add one mana of any colour`. **Thraben Inspector** ({W} 1/2, Skyward Writ) arrives and **investigates**, which makes a **Clue**: `{2}, Sacrifice this artifact: draw a card`. Both are one-shot — using one puts it in the graveyard and it does not come back at your next untap. You do not have to spend a Treasure by hand: the table counts it as mana you can pay with, and it will **spend your lands first**, so a Treasure only goes when it is the only mana left. The Clue is a button you press when you have two mana spare and nothing better to do with them, which in a slow game is most turns. The one thing to watch: a Treasure is an artifact, so a Disenchant or a Naturalize can take it before you cash it. |
| Send the damage back | Two white instants **move** damage instead of stopping it. **Harm's Way** ({W}, in Forge Alliance): the next 2 damage headed at you or anything you control is dealt to a creature or player you pick instead. **Divine Deflection** ({X}{W}, in Skyward Writ): the same thing for X, so it scales. Both are one shield over your **whole side** — you and every permanent you control share the points, so four damage coming in from two attackers takes two off a Harm's Way and lets the other two through. And both pay out only what they actually stopped: a Divine Deflection for four that only ever meets one damage deals one. The redirected damage is a real hit from the **same source**, so a creature with protection from that colour shrugs it off and an infect source poisons with it. |
| Take a creature away | Journey to Nowhere, Banisher Priest and Banishing Light exile something *until they leave the battlefield*. The card holding it says what it is holding, and destroying it gives the card back to its owner. |
| Equip something | Tap the Equipment → **Equip**, then tap one of your creatures. Only on your own turn, and the creature it is already on is not offered. It stays on the battlefield when that creature dies. |
| Scry | The top cards appear in a row of their own, visible to you alone. Tap the ones to put on the bottom and confirm; what you leave stays on top. |
| Mulligan | At the start, **Mulligan** draws a fresh seven; keeping then asks which card goes to the bottom. |
| Something the engine does not know | Tap the card → **Move by hand**, and the tabletop's full move list is underneath. |
| Be asked at every step | The **skipping** toggle in the control bar. On by default, it passes for you whenever passing is your only legal move — which is most of a game. |

### Playing in tabletop mode

The table never decides anything for you, so a few actions are idioms rather than buttons. Tap any
card to see what you can do with it. The same list is in the game behind the **?** in the top bar,
so neither of you needs this page open while playing.

| At a real table | Here |
| --- | --- |
| Play a land, cast a creature | Tap the card in hand → **Play to battlefield** |
| Cast a spell and let it sit while they respond | Tap it in hand → **Cast (to the stack)**. It sits in the shared stack row where you can both see it. |
| It resolves | Tap it on the stack → **Resolves onto the battlefield**, or **Resolves and goes to the graveyard** for an instant or sorcery |
| They counter it | **You** move your own spell to the graveyard, the same as you would reach over and do yourself. Nobody can move a card off your side of the table. |
| Tap for mana | Tap the land → **Tap**. The table does not track mana; you pay it the way you do with cardboard. |
| Attack | Tap your attackers, say who they are attacking (the chat panel is there for this), then settle damage with the life buttons |
| A creature dies | Tap it → **Destroy (to graveyard)** |
| Commander damage | The **cmd** button on the opponent's row adds one at a time. At 21 the table ends the game by itself. |
| Put a counter on something | Tap it → **Add +1/+1** (or **Add loyalty** for a planeswalker) |
| Equip or enchant | Tap the aura or equipment → **Attach to…**, then tap what it goes on. It shows **ATT** and detaches by itself if that creature leaves. |
| Search your library | **Search deck** opens it to you and nobody else; **Shuffle** closes it again |
| Play my own deck | In the lobby: **Paste a list of your own** → paste the text → **Use this list**. See *Play with your own list*. |
| Make tokens | **Token** has the common ones. A token that leaves the battlefield disappears, as it should. |
| Take something back | **Undo** in the top bar puts the table back to just before the last move — one step, and only the host sees the button. It takes back whatever the engine or the computer's seats did in answer to that move as well, because that is what happened, and everybody is told in the chat that it was used. With nothing left to take back the button is simply gone. It restores the state exactly, so a card that was drawn and then taken back has still been seen by whoever drew it — the same as at a kitchen table, and the reason it is one step and the host's call. For anything further back, move the cards by hand; the log shows what actually happened. |

**The table rolls for who goes first**, in both modes, across every seated player including the
computer's seats. (It used to be whoever created the table, every time.) The log says who won it,
and a rematch gives the previous winner the second turn, the way a table does.

The turn counter and the **Pass turn** button are bookkeeping, not enforcement — you can act on
anybody's turn, which is what makes instants and responses work at all.

### Thirteen starter decks

**Ember Rush** (mono-red aggro), **Verdant Guard** (green-white midrange, and the one deck with
**two** planeswalkers in it now — Garruk Wildspeaker and **Nissa, Voice of Zendikar**, who makes a
0/1 Plant every turn and can put a +1/+1 counter on the whole board), **Tidal Mind**
(blue-black control, with counterspells, and **rebuilt** — six of its sixty slots at once, which is
the first change in its history that moved its record more than a point or two. Two **Thieving
Magpies** draw a card every time they connect, a **Sedgemoor Witch** makes a 1/1 for every instant
and sorcery in a deck still holding fifteen, two **Bloodthirsty Aerialists** grow off three
Nighthawks' lifelink, and a **Thorn of the Black Rose** takes the crown behind a 0/7 wall. What
left were its six least-cast cards. The deck that answered everything and killed nobody now wins
nearly three table turns sooner) and **Rot Harvest** (green-black, built on getting
creatures back out of the graveyard and on feeding them to sacrifice outlets, now with an
**Imperious Perfect** that taps for an Elf a turn to feed them with, an **Obelisk of Urd**
that names a creature type as it lands and makes every one of them +2/+2 — including the Elves the
Perfect has not made yet — and a **Strionic Resonator**, which copies one of its own triggers a
turn: a second Gravedigger's worth of creature, a second Wall of Blossoms' worth of cards, a second
drain off the same death — and which now offers the printed "you may choose new targets for the
copy", so the second Gravedigger's worth is a *second* creature rather than the same one), 60 cards each plus a commander, so a table can start with no setup at all. **Forge Alliance** (red-white) is the fifth:
a board of small creatures and a sword for one of them, with Balan — who pulls every Equipment you
control onto himself — as its commander. Its two newest cards are the pool's first `{X}{X}`
creatures: **Walking Ballista**, which is a creature on any curve, a mana sink on the turns the hand
is empty and the only removal here that costs no card, and **Hangarback Walker**, which grows
instead of shooting and leaves a flying Thopter for every counter when it dies — a board of small
creatures for the Loxodon Warhammer to pick up. **Ashen Rite** (black-red) is the first
deck whose costs are decisions: cycling lands that are a land early and a card late, spells with a
kicker you may pay for a bigger version of the same card, and removal whose cost is one of your own
creatures. Judith leads it, and makes every creature you lose a Shock on the way out. Eight of its creatures
are Vampires, which is more of one creature type than any other deck in the pool has, so it is also
where **Stromkirk Captain** lives: +1/+1 and first strike for the other eight, which turns a row of
0/1 Blood Artists into 1/2s that kill an attacker and take nothing back. Its newest card is a
**Fate Unraveler**, a 2/4 that takes a point off an opponent for every card they draw — the drain
plan attached to the one thing every deck does every turn, and the other half of the pool's new
draw trigger. Over 144 games it fires 75 times, and against the field the slot measures +5 on both
seed sets it was priced on.
**Skyward Writ** (white-blue) is the first deck whose plan is not to have the best
board: Walls that hold the ground and attack nowhere, two Counterspells and an Essence Scatter
because what beats it is a creature, a 2/3 that cannot attack and makes your lone flier bigger, a
flier that takes protection from whichever colour you name as it lands, and more fliers to win over
the top. Its newest card is **Ajani, Caller of the Pride**,
whose middle ability is the fastest clock in the pool: flying and double strike on a Serra Angel is
eight damage off a board that was holding the ground. Hanna leads it and buys an artifact or
enchantment back out of your graveyard once a turn. Its six Knights are the pool's second-deepest
tribe, and **Knight Exemplar** makes all of them +1/+1 and **indestructible** — with the caveat
that matters at the table: kill the Exemplar and they are mortal again immediately, including in
the middle of a combat somebody has already assigned damage in. **Hollow Tide** (blue-black) is the newest, and
the first deck in the pool that **does not care about your life total**: it wins by emptying your
library, which the engine has always enforced as a loss (CR 704.5b) and which nothing had ever tried
to do on purpose. Blockers that never attack, three counterspells and four removal spells to survive
the early turns, and then ten cards a swing from a Nemesis of Reason, ten a turn from Jace, or
eleven a connection from Mirko Vosk, who leads it. Its cheapest blocker is a **Cloudfin Raptor**,
a 0/1 for one mana that grows itself every time a bigger creature of yours arrives — which in this
deck is every creature it has. Its newest card is **Toxic Deluge**, in the Returned Centaur's old
slot: {2}{B} for "pay X life, all creatures get -X/-X", and the only card in the pool whose whole
text is a number you choose *while it is resolving*. It hits your own blockers too, so the number is
a real decision rather than a maximum — and against the field the slot measures three games of 240
either way, which is well inside the noise. It is in the deck because a mill deck with four removal
spells and no sweeper has no answer to a board it has already fallen behind. Beside it now sits a
**Chasm Skulker**, the first card in the pool that reads a *draw*: a 1/1 for three that takes a
+1/+1 counter every time you draw a card — the draw step, two Thought Scours, a Preordain, a
Divination, two Thieving Magpies and a Jace, Memory Adept — and leaves a 1/1 **islandwalker** for
every counter when it dies. Measured over 144 games it reaches the battlefield in about a third of
them and got as big as 13/13; against the field the slot is level, which is what a card that exists
to give a new rule something to read should be.

**And it does win that way, which somebody finally measured.** `mill.mjs` over 144 games: the deck
mills 22 cards a game, gets somebody's library to nought in **28% of its games**, and **40 of its
58 wins are empty libraries rather than damage**. The number that fixed it was the other one in the
same run — before a recent change the opponent's library was still at **24 on average** when the
game ended, which is a deck that is not short of mill but short of *turns*. A third Fog Bank for the
Essence Scatter (its fourth counterspell) measured +16 and +23 of 288 on two seed sets, and the
instrument then showed why: mill a game 18 → 22, the library at the end 24 → 20, mill wins 23 → 40.
One more blocker, and the plan got to finish.

**Arc Tempest** (red-blue) is the ninth, and it is the first deck here whose
creatures are paid for by its spells. Twenty-five of its sixty cards are instants and sorceries and
only seven are creatures, and every one of those seven reads the spells: Guttersnipe turns each cast
into two damage at the face, Young Pyromancer turns it into a 1/1, Gelectrode and Thermo-Alchemist
untap on each cast so their tap abilities become once-per-spell, and Monastery Swiftspear and
Stormchaser Mage get bigger. Enigma Drake is the one that does not wait for the rest: a 1/4 flier on
turn three whose power is however many instants and sorceries are in your graveyard by turn eight.
Its newest cards are **Swerve**, the only answer in these colours to a burn spell aimed at the
face — it aims it back — **Squelch**, two mana at instant speed that counters an activated
ability and draws a card, which is a cheap spell this deck's creatures all get paid for whether the
counter half matters or not, **Arc Lightning**, three damage split however you like among one,
two or three targets: the one card in the pool that kills two creatures without being a sweeper.
Adeliz, the Cinder Wind leads it and is the part a deck list cannot be — a 2/2 flier with haste that
is swinging for four the turn you cast two spells, and a Wizard herself, so the line works on an
empty board. It has no sweeper, no answer to a resolved noncreature permanent and no lifegain: it
expects to be the deck with the shorter clock, and against the two faster than it, to be the one
holding Counterspell.

**Dawn Tithe** (white-black) is the tenth and the newest, and it is the first deck here whose life
total goes **up** on purpose. Eight of the others measure the game in damage and one measures it in
cards; this one measures it in the gap between two life totals. Everything that enters the
battlefield — yours or theirs — gains it a life, and the gain is an *input*: Ajani's Pridemate grows
on the ground, Bloodthirsty Aerialist grows in the air, Blood Artist and Cruel Celebrant turn a
death into both totals moving at once, and Vraska's Contempt gains two life while it exiles the
thing that was killing you. Exsanguinate is the end of it — X from each opponent and X to you.
Kambal, Consul of Allocation leads it: an opponent's noncreature spell costs them two life and buys
you two, which is the one answer in these colours to the four decks whose plan is spells rather than
creatures. It has no sweeper, no counterspell and no haste, and its clock is two fliers that have to
survive a few turns — so against the fastest decks it is behind on the board and ahead on life,
which is the trade the whole list is built around.

**Delta Bloom** (green-blue) is the eleventh and the newest, and it is the first deck here whose
plan is its own **mana**. Every other list spends mana on a plan; this one's plan *is* the mana:
twenty-three lands — two more than anything else in the pool — nine things that make it faster than
a land does, and a top end nothing else here can reach on curve. Four of its eleven expensive cards
are X spells, which is the difference between this and Verdant Guard's ramp: a Mind Spring for seven
is a refill nothing else has, an Endless One is a creature as big as the mana, and a Hurricane ends a
game the board has already stalled — it hits its own controller too, which is why there is only one.
Tatyova, Benthic Druid leads it and turns the whole plan into a card draw engine: **every land you
play after her is a card and a life**, so the eighth land stops being the dead draw it is in every
other deck. **Explore** is the card that makes that a deck rather than a pile of ramp — one mana for
a card and *a second land this turn*, which with her out is two cards and two life. Its early turns
are the deliberate weakness: two Fog Banks, two Man-o'-Wars and three counterspells to survive to
turn six, and nothing at all that attacks before it.

**Blight Vector** (green-black) is the twelfth, and the only deck here that does not try to take
anybody's life total to nought. It wins with **poison**: eighteen of its sixty cards have **infect**,
so their damage is poison counters on a player and `-1/-1` counters on a creature, and **ten poison
ends the game** however much life you have left. Everything in it is small — four Glistener Elves,
four Ichorclaw Myrs, three Blight Mambas, three Plague Stingers — and the other half of the list is
there to make small creatures connect: six pump spells, two Tainted Strikes, a Loxodon Warhammer,
and Blossoming Defense for the removal spell aimed at the one creature that matters. Two things make
it frightening. `-1/-1` counters are **permanent** where marked damage is wiped at end of turn, so a
1/1 that trades blows with a 3/3 leaves a 1/1 behind for the rest of the game — and **Phyrexian
Crusader** has protection from red *and* white, which is where nearly all of this pool's cheap
removal lives. Skithiryx, the Blight Dragon leads it: a 4/4 flier with infect is four poison a swing
and regenerates for {B}{B}. Its weakness is the one the numbers show plainly — every creature in it
dies to one blocker, and it loses 3-21 to Ember Rush.

**Kindle Grove** (red-green) is the thirteenth, and it exists because a card had nowhere to live:
twelve decks covered every pair of colours but this one, which was invisible until Assault // Battery
turned up as a split card with a red half and a green half and no deck that could cast both. Red
kills a creature for one mana, green plays a bigger one for five, and the deck is those two in that
order — eight cheap interactive cards, four ways to reach five mana a turn early (two Llanowar
Elves, two Rampant Growths), and then Thragtusks, a Shivan Dragon, a Pelakka Wurm and a Gruul
Ragebeast. It is the only deck here whose removal is mostly **combat**: two Prey Upons and the
Ragebeast point your creature at theirs rather than pointing a spell at anything, which is the
red-green trade — the answer costs a creature instead of a card. Two cards are worth knowing at the
table. **Rancor** is +2/+0 and trample for one mana that **comes back to your hand** whenever it
goes to a graveyard **from the battlefield** — so killing the creature does not answer the Aura. It
does **not** come back if you are made to discard it or it is milled: the card says "from the
battlefield", and until D569 this table got that wrong and returned it from anywhere. The card that
answers it in play is a **Planar Void**, which exiles it on the way past; the bot cast the two
copies in this deck **139 times in the 64 games it drew one** — a count taken while it still
returned from a discard, so read it as roughly right rather than exact. And **Thragtusk** gains five as
it arrives and leaves a 3/3 behind when it *leaves* — exiled or bounced as well as killed — so a
removal spell spent on it trades a card for half a card and five life. **Ruric Thar, the Unbowed**
leads it, and he is a tax on the whole table including his own side: six damage to **whoever** casts
a noncreature spell, and every creature in play must attack each combat if able. Against the pool's
three control decks that is a good matchup — it beat Tidal Mind 20-4 before that deck was rebuilt and
15-9 after — and against Ember Rush it is a 10-14 underdog, because a six-mana commander is four
turns too slow for that one.

Each two-colour deck runs a pair or three of Guildgates: one mana of either colour, and they come in
tapped, and eight of the ten also run a pair of cycling lands. Any pairing works, including a deck
against itself. They are not the only decks you can play, though: see *Play with your own list*.

A note on what to expect from each: played against each other by the engine's own opponent, the
aggressive decks win more. Skyward Writ is the clearest case of the bot rather than the deck: it is
level with the field and loses to the two fastest decks there — holding mana for a counterspell is
half its plan and the bot cannot do it. A person plays it better. The same caveat applies twice over
to Arc Tempest: holding up Counterspell is half its plan against the fast decks, and the bot casts
it the turn it can afford it.

**That caveat is now a number rather than an impression.** `held-answers.mjs` counts every moment an
opponent had a spell on the stack and the deck held a counterspell, and says what happened — cast
it, answered the spell with a different card, could afford it and chose otherwise, was never
actually offered it, could not pay, or had nothing to point at. Over 144 games each, with the fix
below turned off:

| | windows | cast | **affordable, declined** | **could not pay** |
| --- | --- | --- | --- | --- |
| Tidal Mind | 229 | 7% | **0%** | **87%** |
| Arc Tempest | 151 | 12% | **3%** | **77%** |
| Skyward Writ | 218 | 30% | **0%** | **54%** |

It is not that the computer counters the wrong things. It is that it has already spent the mana: a
seat that taps out in its own main phase has none for the whole of your turn, because lands untap in
their own controller's untap step. Tidal Mind's Disallow was cast **4 times** in 144 games against
**118** moments it could not pay for.

**That is fixed now, and the fix does not make the decks stronger.** The bot keeps back the mana its
cheapest answer in hand needs, on its own turn only, and only when a play would actually take that
answer away — so Tidal Mind's windows read **44% cast and 41% could-not-pay** where they read 7% and
87%. Its record barely moves for it (the five counterspell decks gained one game between them across
288 each), because the turns it spends holding two mana up cost roughly what the counterspells buy.
What changes is that the deck now does the thing it is built to do, which is what you will notice
sitting across from it. If you would rather play against the old tapped-out version, that is
`reserveForAnswers: false` in the bot's options.

**And the judgement half turned out not to be a problem.** The worry was that a bot which can now
pay would spend its Counterspell on a Rampant Growth while the Shivan Dragon waited a turn. Over 432
games across the three decks it declined an affordable answer **13 times in 556 windows**, every one
of those 13 spent on another instant in the same window, and the spells it let through were cheaper
than the ones it countered rather than more expensive. So there is nothing here to fix, which is
also why it does not read as a cheat: it counters your creatures and lets your cantrips through.

**And it does not read your hand, which is now a measurement rather than a promise.** The card in
your opponent's hand never reaches your machine (that is the redaction above), but the computer
opponent runs on the server where the whole game state lives, so nothing stopped it peeking except
the code being written not to. Asked properly — the same position put to it twice, the second time
with every card it cannot see dealt out again, 8,945 decisions across 78 games — it chose a
**different move exactly 0 times**. Not one cast, attack, block or activation anywhere depends on
what you are holding, on either library's order, or on what is under a face-down creature. A
deliberate cheat was wired in to prove the test can catch one, and it showed up immediately. The
check now runs in the test suite, so a future version that peeks fails before it reaches you —
`claude/decisions-log.md`, D186.

**The decks are not all equally strong, and now there is a table of it.** Every deck against every
other, both seats, 288 games each (`SEEDS=12 SEED0=4400 node scripts/measure/deck-table.mjs`):

```
 74%  213-75   ember-rush
 69%  198-90   dawn-tithe
 64%  185-103  verdant-guard
 55%  158-130  kindle-grove
 53%  154-134  forge-alliance
 49%  141-147  arc-tempest
 45%  129-159  rot-harvest
 45%  129-159  skyward-writ
 43%  123-165  ashen-rite
 42%  120-168  hollow-tide
 40%  115-173  delta-bloom
 37%  107-181  tidal-mind
 33%  96-192   blight-vector
```

**One deck is clearly ahead, one is clearly second, and one is measurably short.** The spread is
forty-one points. Ember Rush is alone at 74% but no longer unchallenged — Dawn Tithe beats it 14-10
head to head — eleven decks sit between 33% and 69%, and the bottom is Blight Vector at 33%, four
points below the deck above it.

**Three rows moved, and every one of them has a named cause.** Arc Tempest, 42% to 49%, is one
**Thunderous Wrath** (D204). Skyward Writ, 50% to 45%, is one **Terminus** — a symmetric sweeper in
a deck of small white creatures, and the slot is still the first place to look if that deck needs
the games back. And Verdant Guard, 61% to 64%, did not change a card at all: it holds the pool's
other sweeper, Day of Judgment, and the bot stopped casting sweepers into boards it was winning
(D205). That rule is worth **+17 to Skyward Writ and +9 to Verdant Guard** here, which is the two
decks in the pool that hold a card it can fire on and nobody else — the rest of the table moved four
games or fewer. Read the order, not the numbers.

The run before this one priced the same two miracle cards with the bot casting every offer it was
given: Skyward Writ read **39%** there, and the paired probe said the Terminus slot cost 32 games
where it now costs 12 to 24. A slot and a bot rule measured in the same run cannot be told apart,
which is why they were measured in two.

Earlier runs of this table read "the bottom is a cluster now", "the spread is thirty-six points" and
"Verdant Guard and Dawn Tithe are level at 65%"; none of those is true any more, and the sentences
have been replaced rather than left standing — a published number that has been re-measured is worth
more corrected than defended.

The row before these read **Dawn Tithe, 65% to 69%**, which was the four embalm and eternalize cards
and the six they cost (D203); it is 69% still. Worth remembering beside the numbers above: a paired
probe of that swap wanted to call it *forty-seven* games rather than eleven, on a deck whose own
noise reads 55% and 62% for the same unchanged list on two seed sets.

**The run before this one also had one card in it, and the table could only see half of what the
card's own probe saw.** Verdant Guard gained a **Kitchen Finks** in place of a Pacifism (D190), and
its paired probe — the same list against itself, the card in and out, on two seed sets of 288 —
priced that swap at between fifteen and thirty games. The table moved it twelve, from 175-113 to
187-101, which is the same direction and *inside* the instrument's own ±20-game floor. So the
standings confirm the sign and cannot confirm the size: this is the one reading the paired probe
exists for, and the reason both numbers are published rather than the larger one.

**The run before this one had four new cards in it that the table could not see, which is worth saying out
loud.** Battalion, mentor, renown and battle cry went into four different decks (D188), and every
row of the thirteen moved inside the instrument's own ±20-game floor: the biggest move is Kindle
Grove at four games. Measured properly — each change probed against its own deck on the same seeds,
both arms — Forge Alliance's two cards are worth **9 and 36 games** of 288. Both readings are
honest and they are answering different questions: a paired probe compares one list against one
list, and this table is zero-sum across thirteen decks that changed at once. A four-deck pass is not
readable from the standings, and the standings are not the place to look for it.

**This run has one more bot rule in it than the last, and it is deliberately invisible.** The
computer used to pick an Equipment up and put it on a different creature that was no bigger — a
Basilisk Collar moved onto a Wall of Blossoms twenty-one times in 156 games, onto a Gravedigger
twelve, onto Llanowar Elves ten — which is mana spent for nothing. It does not do that any more.
The instrument behind it counts the whole pool's pointless plays at once rather than one card at a
time (`wasted-plays.mjs`), and the fix took the wasted equips from **124 to 36** while moving the
table by nothing: measured both ways on two seed sets, Forge Alliance and Rot Harvest read +5 and +5
on one and 0 and 0 on the other. What you notice across the table is a Bonesplitter that stays where
it is useful, not a stronger opponent — D184.

**Two rows moved for a reason, and neither of them is a card.** Ashen Rite gained **29 games of
288** (39% → 49%, fourth-worst to seventh) when the sacrifice-fodder fix stopped a Vampire
Aristocrat eating the engine it was standing on (D175), and Rot Harvest — the pool's only other deck
with repeatable sacrifice outlets — gained 13 in the same run. Then **Dawn Tithe gained 19** (58% →
65%, which is why it is second now) when the bot stopped casting its own Disenchant on its own
permanents (D180, found by following every creature a deck plays and noticing that 6% of Blight
Vector's were killed by its own Naturalize). Every other row in both runs moved inside this
instrument's own ±20-game noise floor — so the honest reading of the rest of the table is the
shape, not the rows. D177 and D180 have the full before-and-afters.

Every run of this table since the **mana-reservation rule** went in has had it on, and the run that
measured it both ways on the same seeds is the one worth quoting: the five decks that hold
counterspells moved **+1 between them** — Hollow Tide +4, Tidal Mind +2, Arc Tempest −1, Skyward
Writ −2, Delta Bloom −2. The rule is there so the decks do what they are built to do, not to make
them win more — see the window table above.

**The rest of this section is the history of that table, run by run, newest first.**

**The deck at the bottom was reshaped, and the reshape measured worse.** Blight Vector's own
instruments had been clear — it loses a race by a turn, 71% of the time to plain combat damage, and
it never gets more than **five** infect creatures onto the table — so four slots went in at once:
a fourth Blight Mamba and a fourth Plague Stinger, a second Loxodon Warhammer and a new Whispersilk
Cloak, for the two Blossoming Defenses, a Read the Bones and a Cystbearer. Probing the revert:
**+11 and +10** of 288, two arms of the same sign, so the old list is better. The equipment package
on its own measured **−3 and +23**. And the instrument chosen to judge the shape says why: the
reshaped deck got **12% more infect creatures into attack steps** and the widest board it ever had
was still five. It is not short of creatures to draw; it is short of creatures that are still there
next turn. The deck keeps its list, the Cloak was measured in a second deck and deleted, and the
next thing for this deck is an instrument rather than a third guess — D178.


**Six slots at once, which is what finally moved Tidal Mind.** Twelve single- and two-slot changes
had been priced against this deck and all twelve came back inside the instrument's own noise — the
same list measures 83, 64, 88 and 90 wins of 288 on four seed sets, so a twenty-game swing is what
the harness does when nothing has changed. The six-slot rebuild came back **+47 and +38 on two seed
sets**, and **split into two halves of three it vanishes again** (+8/+20 and +12/+19, both inside the
floor). What went in: two **Thieving Magpies**, a **Sedgemoor Witch**, two **Bloodthirsty Aerialists**
and a **Thorn of the Black Rose** — four fliers, a token engine and the crown, for the deck's six
least-cast cards. `killed-by.mjs` had asked for exactly this and confirms it got it: on the same 144
games the deck went **42-102 to 77-67**, and its **wins come on table turn 24.9 rather than 27.6**,
from the same comfortable 20-odd life. It was never close to losing the games it won; it just took
too long to end them. Two of the cuts had to be *relocated* rather than dropped, because nineteen of
this deck's forty-one slots were the pool's only copy of that card: the Twincast went to Arc Tempest
and the Phyrexian Arena to Ashen Rite. D167 has all of it.

**Tidal Mind was 27% in an earlier run rather than 22%, and one card did it.** The table had said
"the worst deck in the pool by sixteen points" three times without anybody acting on it, so that run
was the first where somebody did. `cast-counts` found the problem in one line: **Diabolic Tutor, cast in
8 of the 46 games it was in hand — 17%**, the deadest card in any deck in the pool. Four mana for a
card you then have to cast is a turn spent doing nothing, and a deck that spends turns doing nothing
against this field dies holding answers. A **third Vampire Nighthawk** in its place measured **+27 of
264** with nine matchups up, two level and none down, and it is the largest single slot change this
project has measured. **Six other candidates were priced and six did nothing**: a second Wind Drake
for the Mind Rot (+2), a third Man-o'-War for the Twincast (−5), Cancel for a Man-o'-War (−6), a
Swamp for an Omenspeaker (−19), a second Dirgur Nemesis (−2) and a **fourth** Nighthawk (−13). The
honest reading is that the rest of the list is not the problem: it is still the deck whose plan —
hold mana, answer the threat, win later — is the one the computer cannot pilot, and a person plays
it better than 27%.

**That run is also the twelfth deck's debut, and Blight Vector lands eleventh at 37%** — every row is 264
games rather than 240 because there is one more opponent, and the order is the order it has been for
four of these runs with the new row near the bottom. Three movements are worth naming rather than
leaving to be noticed: **Dawn Tithe is up five points** (57% to 62%), which is Palace Sentinels and
matches the +15 of 240 the paired probe measured for that slot; and **Blight Vector's own row understates it** — it beats Tidal Mind 15-9
and Arc Tempest 14-10 and loses 3-21 to Ember Rush, which is a deck with matchups rather than a deck
that is simply bad. What the row cannot show at all is the thing the deck is for: **80% of its games
put poison on somebody, and every one of its wins in the last measured run was a poison kill rather
than a damage kill.**

**That run is also the pool's first four two-faced cards, and the field did not move for them.**
Fire // Ice is in Arc Tempest, Wax // Wane in Verdant Guard, Merfolk Secretkeeper in Hollow Tide and
Garenbrig Carver in Delta Bloom — one card each, in place of one card each — and the spread is the
same 28%–78% it was before. Three of the four priced inside the duel floor and one above it: **Wax //
Wane is +19 of 264** in Verdant Guard, which is the only one of the four that is an improvement
rather than a free swap, and it is +19 *while never once casting the Wane half* — four enchantments
in twelve decks is a pool where "destroy target enchantment" has nothing to point at, so the card is
a one-mana +2/+2 and that is better than the Naturalize it replaced. Delta Bloom's +4 points
(45% → 47%) is the other movement worth naming, and it is the adventurer: the bot casts Shield's
Might and then casts the creature back out of exile 95% of the time, which is two cards in one slot
in a deck that wants bodies early.

**That run is the thirteenth deck's debut, and Kindle Grove lands fifth of thirteen at 59%** — every
row is 288 games rather than 264 because there is one more opponent, and the order above it is
unchanged. Its own row is the matchups rather than the total: it beats **Tidal Mind 20-4**, Ashen
Rite 19-5, Rot Harvest 17-7 and both mill decks, and it loses 10-14 to each of the three decks above
it. That is the deck working as written — a commander that costs the whole table six life per
noncreature spell is close to unanswerable for three control decks and four turns too slow against
the 76% aggro deck — and it is also the limit named in the deck's own write-up before it was
measured: the computer plays a deck of big creatures better than it plays a deck of answers, so
expect this row to read higher than a person would make it.

**Forge Alliance is four points lower in that run than in the one before it, and the change that
did it measured +9 and +8 of 264 on two other seed sets.** All three readings are inside the
eighteen-game floor, so the three metalcraft cards are **free rather than good** — and the −12 is
printed beside the two positives because a measurement at the floor is one the instruments cannot
resolve. What `deck-table` cannot show at all is whether the ability those cards are *for* was ever
live, and `metalcraft.mjs` can: Chrome Steed is a 4/4 on **56%** of the turns it is on the board, at
a mean of 2.6 artifacts.

**And the two modal cards before them moved nothing either**, which is what "free" looks like on a
table: Ashen Rite 44% to 42% and Blight Vector unchanged at 38%, against paired probes of +2 and −4
of 264 — the same two points, read twice. What the table cannot show is the thing those two cards
are for, and `halves-use` can: Hagra Mauling was cast as removal 30 times and played as a land 30
times over 660 games, and **all 30 of those land drops were made with no other land in hand**. It is
also the first card in the pool that `cast-counts` reads at **100%** — used in every game it was in
hand, because its worst case is a land.

The table before these four, for comparison: Ember Rush 77%, Forge Alliance 64%, Verdant Guard 63%,
Dawn Tithe 61%, Skyward Writ 58%, Ashen Rite 45%, Delta Bloom 45%, Arc Tempest 43%, Hollow Tide 41%,
Rot Harvest 38%, Blight Vector 37%, Tidal Mind 27%.

The eleven-deck table before that: Ember Rush 78%, Forge Alliance 67%, Verdant
Guard 63%, Dawn Tithe 57%, Skyward Writ 55%, Ashen Rite 46%, Delta Bloom 42%, Arc Tempest 40%,
Hollow Tide 38%, Rot Harvest 37%, Tidal Mind 27%.

**The eleventh deck's debut, kept because the note is still true:** Every row is 240
games rather than 216 because there is one more opponent, and every other deck moved by a point or
two in consequence — the field effect D108 found, for the third time, with the order unchanged apart
from the new row. The new deck's shape is in its matchups rather than its total: it is 12-12 with
both mill decks and beats the two grind decks (16-8, 15-7), and it loses **4-20 to Ember Rush** and
5-19 to the two white midrange decks. That is the deck working as written — nothing in it attacks
before turn six — and it is the clearest statement in the table of what the bottom of this pool
actually is: a deck that needs to survive to turn seven against a field with a 78% aggro deck in it.

The run before it was the two planeswalkers, and the two decks that got one were the two that
moved up.
Verdant Guard 52% → 61% (+18 games of 216) for Nissa, Voice of Zendikar, and Skyward Writ 50% → 53%
(+7) for Ajani, Caller of the Pride, on the same seeds as the run before. Both cards' paired probes
had called them free — Nissa at +15 and +5 of 270, Ajani at +1 and +5 — so this is the clearest case
yet of the thing the measurement README warns about: a reading at the floor is a reading the paired
probe cannot resolve, and the table found Nissa's the larger of the two. Verdant Guard is third now
rather than fourth; it is the same band as Dawn Tithe and well under Forge Alliance, with no matchup
worse than 20-4 against the deck at the bottom of the table. If the next change pushes it further,
it is the deck to look at.

**The same seeds were also run with Arc Lightning and the Strionic Resonator in and the two
planeswalkers out**, and that run came back 78/66/61/52/50/48/40/39/38/27 — the same order and
within a point of the ten-deck run above it on every row. Two cards whose paired probes said "free"
moved the table by nothing at all, which is the first time this project has had both instruments
agree on a *null* result.

The run before it was the first with **ten** decks in it, and it was the field effect D108 found
happening again on a bigger scale: every row is 216 games rather than 192 because there is one more
opponent, and nine decks that changed nothing at all moved by one to four points because the field
they are measured against changed. Read the order, not the numbers.

Dawn Tithe arrives at 62% and third, which is the second number it had. **The first version of the
list came in at 66%** — second in the pool, winning the four slowest matchups between 19-5 and
22-2, which is a matchup nobody enjoys from either side. Cutting the second Bloodthirsty Aerialist,
the second Vraska's Contempt and the Exsanguinate for two more one-mana lifegain spells and a third
Child of Night measured −14 and −14 over 270 paired duels on two seed sets, and the version above is
the one that measurement approved. What is left lopsided is Dawn Tithe against Tidal Mind (22-2),
Arc Tempest (20-4) and the two mill-and-grind decks (18-6 each) — and those four are the bottom of
this table against *everybody*: Ember Rush beats Tidal Mind 23-1. The deck is third; the bottom of
the table is the open problem, and it is a bot problem rather than a card problem.

The run before it was after the two cards that ask for a word, with nine decks, and it was the
quietest this table has ever been: nothing moved by more than two games in a hundred and ninety-two,
and the two decks that changed a card moved by one game and none — which is what it should look like
when both slot measurements say the change is free.

The run before it was after the two cards that counter an ability, and it was the clearest
demonstration of the caveat two paragraphs down. **Both decks that changed a card are the two this table says
nothing useful about.** Tidal Mind came back on *exactly* the same record as the run before — 57-135
to the game — with a card swapped, and Arc Tempest came back three points **down** after a swap its
own paired measurement scored at +2 and +4 on two other seed sets. Six games in a hundred and
ninety-two, on a third seed set, against a field where the other changed deck also moved: that is
what a row inside the noise floor looks like, and reading it as "the card was bad" would be reading
the instrument instead of the deck. Everything else moved by one game or none, Rot Harvest's row
being identical to the last run as well.

The run before it was after exalted and evolve, and **both decks that changed a card moved up**:
Skyward Writ from 48% to 51% for the Guardians of Akrasa, Hollow Tide from 35% to 40% for the
Cloudfin Raptor. The sharpest single move was the matchup where both cards were in play: Skyward
Writ beat Hollow Tide 14-10 before and lost it 10-14 after.

The run before that was after the two redirection cards, and it was the quietest refresh this table
has had: every row moved by three games or fewer and three did not move at all. Which is what it
should look like when both new slots measured as washes — a table that moved a lot there would have
meant the slot measurements were wrong.

The run before it was after the three tribal lords and the two new morphs. **Skyward Writ is up eight and
Ashen Rite up three**, which is both of the decks that got a card and both in the direction their
own slot measurement said (D130). The two decks that *lost* ground, Verdant Guard down five and
Forge Alliance down two, changed nothing at all: they are the two that beat Skyward Writ most
often, and a stronger Skyward Writ takes those games off them — 18-6 became 16-8, and 17-7 became
15-9. That is the caveat below happening in the same table as the change that caused it.

The run before this one was after the three lords, where the only record that moved was Rot
Harvest's, up five: the one deck whose cut was re-measured with a different card removed (D129).
Ashen Rite and Skyward Writ landed on identical totals to the run before that one, which was a
coincidence rather than a card doing nothing — several of their matchups moved by a game or two
each and the sums happened to come out the same.

The run before this one was the first with nine decks in it, and **not one of the other eight
changed a card** for it. Four of them still moved by three to six points — Skyward Writ up five,
Hollow Tide up two, Rot Harvest down three, Tidal Mind down six — and all of it was Arc Tempest's
own record against them. It beats Tidal Mind 19-5 and Rot Harvest 14-10, and loses to Ember Rush
and Forge Alliance 5-19 each. A deck of cheap removal and counterspells is a bad matchup for the
slowest decks in the pool and a hopeless one against the two fastest, which is the shape it was
built to have.

**Read the order, not the individual numbers.** Every deck's record here depends on all eight of
the others, so a deck moves when its opponents change even if it does not — and the row above is
the cleanest demonstration of that this table has produced, since nothing but the size of the field
changed. The previous clearest case was Hollow Tide falling eight points between one run and the
next, also without a card of its own changing. Row-to-row moves of a dozen games on a hundred and
ninety-two are inside the noise anyway. What a table like this is good for is the shape: two decks
clearly ahead, a long middle, and nothing unplayable at the bottom.

Some of that spread is the decks and some of it is the opponent: a burn deck with four Lightning
Bolts is the easiest thing in the pool for a one-ply search to pilot, and a control deck that wants
to hold mana up and answer the right spell is the hardest (see `claude/decisions-log.md`, D108 and
D110). **If you want an even game against the computer, give it Ember Rush or Forge Alliance and
take whichever deck you like; if you want an easy one, give it Tidal Mind or Hollow Tide.** Two
people playing each other can ignore all of this — these numbers are about how well the *bot*
pilots each deck, and the two decks it handles worst are the two a person gets the most out of.

Delta Bloom's Kiora's Follower is the clearest single example of that gap. "{T}: untap another
target permanent" is a card you untap a Guildgate with to hold up the Counterspell in your hand,
which is the one thing three separate measurements say this bot cannot do — so it presses the
ability about once in a hundred and twenty games, and only ever to pay for a spell it is casting
right now. Before the rule that asks what an untap *buys*, it pressed it 165 times in those games
and 29,432 with a second copy in the deck, because two of them untap each other for ever and the
board ends where it started (`claude/decisions-log.md`, D143). The card stays in the list for the
person playing it.

Tidal Mind is the deck most of this work has gone into and still the one at the bottom. Its
newest cards are the two that answer what a permanent is *doing* rather than the permanent:
**Disallow** counters a spell or an ability, either kind, and **Willbender** — a {3} face-down 2/2
that blocks on a turn it has nothing else to do, and a {1}{U} turn-up — now sends an ability
somewhere else as readily as a spell. A trick that is also a body, and the deck's whole plan is
answers.

Its newest card is **Chalice of the Void**, and it is the clearest case in this document of a card
the computer cannot use. For {X}{X} it enters with X charge counters and counters every spell —
yours as well as theirs — whose mana value is that number: on one, it is a wall in front of Ember
Rush's twenty-two one-drops and costs this deck four spells of its own. In a person's hands that is
a turn-two play that decides the game. The computer draws one copy of it out of sixty cards on about
its seventh turn and casts it then, which is after the spells it would have stopped, so over 240
measured games it moved *nothing at all* against the three fastest decks. If you play this deck
yourself, it is a different card.

Tidal Mind used to be the outlier at 25%, and what fixed it was not the obvious thing. Nothing in
the deck was dead — every card got cast in a majority of the games it was drawn — and the deck's
own counterspells were among its most-used cards. What it lacked was a way to *win* the games it
survived, so three counterspell copies became a second Fog Bank, a second Vampire Nighthawk and a
third Man-o'-War. That is worth nothing at all against the fastest deck in the pool and five to ten
games against every slower one. D114 has the whole measurement.

**It took one more pass to finish, and the useful part is how long it took.** Twelve further
changes were priced one and two slots at a time and every one of them came back inside the
measurement's own noise — a twenty-game swing on 288 duels is what the instrument does when nothing
has changed at all. Six slots at once came back **+47 and +38 on two seed sets**, and split into two
halves of three it vanished again. A deck that loses for want of a clock does not have a slot wrong
with it; it has a shape wrong with it, and a shape is not priceable one card at a time. D167 has it,
along with the reason the earlier passes were boxed in: nineteen of this deck's forty-one slots were
the pool's only copy of that card, so its deadest cards could not be cut without deleting a script's
only test. Two of them moved to decks that wanted them instead.

The decks share a pool of three hundred and thirty-three cards, which now includes a wrath, a
tapper, graveyard hate, a creature counterspell, a bounce spell, mana rocks and a bird that taps
for any colour — the engine's vocabulary is wider than the pool, so adding a card is usually a few
declarative lines rather than new rules. The newest three are the clearest example of both halves
of that: Hellrider ("whenever a creature you control attacks") needed the attack event widened so a
trigger can watch the whole board, while Ball Lightning and Cloudshift needed nothing new at all —
and Cloudshift blinking a creature in response to removal makes the spell miss, because a card that
leaves and comes back is a new object (CR 400.7).

The five after those exist for a different reason: **every keyword the engine enforces now has a
card that carries it.** First strike (Youthful Knight), menace (Boggart Brute), indestructible
(Darksteel Plate) and shroud (Robe of Mirrors) were all implemented and checked in the rules with
nothing in the pool to trigger them, and Night of Souls' Betrayal is the first card whose static
effect reaches across the table rather than down one side. Shroud is the one worth knowing as a
player: a creature with it cannot be targeted by **anybody**, you included — no pump, no targeted
equip, no rescue.

Four of them answer the half of the board nothing could touch, or answer an answer. **Naturalize**
and **Disenchant** destroy target artifact or enchantment, which is what a Pacifism on your
commander needed; destroying a Journey to Nowhere also gives the creature back. **Blossoming
Defense** and **Dive Down** cost one mana and give one of your own creatures +2/+2 or +0/+3 and
hexproof until end of turn — held up rather than cast, because the window they are for is while
somebody else's removal is on the stack. Cast then, the removal misses entirely.

Three of the newest are the ones that cost you something to play them. **City of Brass** deals you
a damage every time it becomes tapped — including when an opponent's Icy Manipulator taps it, which
is the half a "tapped for mana" rule would miss. **Mana Confluence** charges a life as a cost
instead, so it happens the moment you tap it and nothing can be done about it; at one life the
engine stops offering it, because a cost you cannot pay is not a cost you may pay. Both are tapped
last when the table pays for a spell on your behalf: it reaches for a basic before it reaches for
your life total. **Dark Confidant** reveals your top card each upkeep and charges you its mana
value, which over 120 measured games cost its controller 65 life and drew 50 cards.

The three newest are in for the rules rather than for the decks. **Lhurgoyf** is as big as the
graveyards are: its power is the number of creature cards in every graveyard at the table and its
toughness is that plus one, counted fresh every time anybody looks — so it grows when anything dies
anywhere, shrinks when a graveyard is exiled, and a Clone of it copies the *ability* rather than the
number. In Rot Harvest, a deck that feeds its own creatures to a Blood Artist, it tends to arrive as
a four-power attacker and keep going. **Mutavault** is a land that becomes
a 2/2 creature for {1} until end of turn and stays a land: it attacks, an anthem pumps it, it is
summoning-sick on the turn you play it, and it dies to a Doom Blade like anything else — and it taps
for {C} only, which in Ember Rush's deck of {R} costs is the price you pay for the body. Tap it for
mana and it cannot attack, which is the choice the card is. **Crimson Wisps** gives a creature haste
and makes it red, and draws a card; the colour matters against Paladin en-Vec's protection from red
and nowhere else in this pool.

**The six newest all belong to one deck, and five of them needed nothing new at all.** Arc Tempest's
creatures each read the spells you were casting anyway: **Guttersnipe** sends two damage at each
opponent per instant or sorcery, **Young Pyromancer** makes a 1/1 instead, **Gelectrode** untaps on
every cast so its "{T}: 1 damage to any target" becomes once-per-spell rather than once-per-turn,
**Stormchaser Mage** is prowess on a hasty flier, and **Adeliz, the Cinder Wind** — the deck's
commander — gives every Wizard you control +1/+1 until end of turn, herself included. All five are
the `spell-cast` trigger that has been in the engine since the first red deck, pointed at five
different things. The sixth is **Enigma Drake**, and it is the one that needed engine work: a
characteristic-defining power that counts one player's own graveyard, and that defines the power
while leaving the printed toughness alone.

### Seeing what is in a deck

Under every deck in the lobby and in the deck picker there is a **What's in it** line. It opens the
list: lands, creatures and spells, each sorted by cost, with the deck's colours, its commander and
a small curve across the top. It is shut until you ask, because the first thing on that screen
should still be "pick one and start" — and it is the quickest way to answer the question the deck
names cannot ("does this one have a sweeper in it?").

Cards are text rather than pictures here for the reason given further down: there is no card
artwork in this product, so a face is its name, cost, type line and rules text.

### Play with your own list

The decks above are what the engine has scripts for. They are not the limit of what you can sit down
and play: in the lobby, under your deck, there is **Paste a list of your own**. Paste the text you
already keep your deck in and press **Use this list**.

**Your browser keeps the last list you pasted.** Press *Paste a list of your own* again on any
table and there is a **Last list I pasted** button beside the box: one tap and the text is back.
It lives in this browser's storage and nowhere else — it survives a reload and a new table, it does
not follow you to another device or another browser, and private browsing simply never offers it.

It is deliberately relaxed about format. Counts can be `4`, `4x` or missing; set codes and collector
numbers (`Forest (M21) 262`) are thrown away; `Deck`, `Commander`, `Sideboard` and `Maybeboard`
headers are understood, the first card under `Commander` goes to the command zone (and a second one
with it, when the two are partners), and a sideboard is
left out with a note saying so. It is strict about size — 250 cards, 150 different names, 40 per line
— and a list it cannot read is **refused** rather than half-loaded, with the reason on screen.

What comes back is one line: how many cards it found, and how many of them the engine has no script
for. For example:

```
60 cards · 2 the engine does not know (Sol Ring, Dockside Extortionist) — tabletop only
```

Those two cards are **cardboard**: a card with a name and nothing else, which is exactly what it is
at a kitchen table. You move it by hand, and you read it off the card you are holding.

**That decides which of the two games you can start.** The tabletop plays anything, so it is always
offered. Arena mode is not: with one unreadable card in the deck, **Play with the rules engine** is
disabled and the table says which card and why, because an automated game containing a card the
engine cannot read is a game with a card nobody — engine or player — can do anything with. Paste a
list built out of the pool and the engine runs it like any built-in deck: the lobby says *every one
of them scripted*, and the cards play exactly as they do in the deck they came from.

Everybody at the table sees the name, the size and that unreadable count on your seat — never your
cards. It is there because the host is the one pressing Start, and a disabled button that does not
say whose deck is the problem explains nothing. **Play again** re-deals both lists.

Cards are drawn as text, not pictures. That is deliberate: there is no card artwork available (the
card table on the server has never been populated, and this environment cannot reach Scryfall), so
every card face is fully legible from its name, cost, type line, oracle text and power/toughness. If
images do arrive later, the face uses them automatically.

## Putting it on the VM

The table server is a new container behind the existing `v2` profile, so it does not start with a
plain `docker compose up -d`. **These are your commands to run, not mine** — I do not touch the VM.

```bash
# On the VM, in the deployed directory
docker compose --profile v2 up -d --build realtime
docker compose restart caddy        # picks up the new /socket.io route
docker compose logs -f realtime     # expect: "realtime listening"
```

Then `https://grimore.gg/react/play` works for both of you over the internet.

Two things worth setting once it is public:

```bash
# In the VM's .env — restricts who may open a table socket. Unset means any origin may.
SOCKET_ALLOWED_ORIGINS=https://grimore.gg,https://www.grimore.gg
```

**A caveat I have to be straight about:** the `Caddyfile` change is the one piece of this I could not
test, because there is no Docker daemon in my environment. If I got it wrong, Caddy refuses to start
and the whole site goes down with it — so run `docker compose restart caddy` while you can watch
`docker compose logs caddy`, and `git revert` the Caddyfile if it complains. Everything else here was
run end to end.

## When it does not work

| What you see | What it is |
| --- | --- |
| `Redis is not answering` on startup | Redis is not running. The command is in *Running it at home*. |
| `Port 5100 is already in use` | A server from last time. `lsof -i :5100`, or use `WEB_PORT=5101`. |
| The lobby loads but **Create table** does nothing | The browser cannot reach the table server. Usually the printed address is not reachable from that device — set `PLAY_HOST`. |
| The lobby loads from **port 3000**, lists nothing, and after eight seconds says *"took the connection but did not answer"* | You are at the wrong front door. See *Two front doors, and only one of them plays* below. |
| **Start** is refused with *"a table may hold at most 600 cards"* | Four seats share a 600-card table, so four pasted lists of more than **150** cards each cannot be dealt (#314). The paste accepts up to 250 because two people may play 250 each; the note under a pasted list says so when it is over 150. Trim the lists, or play with fewer seats. |
| Handshake fails with **403** | An origin is being refused. Either `SOCKET_ALLOWED_ORIGINS` does not list the address you are browsing from, or clear it to allow any. |
| `/api/auth/status` fails in the console | Expected. The table does not use `apps/api`; this is the rest of the SPA asking whether you are signed in. |
| A reload loses the game | It should not — your seat is held for two minutes and reclaimed automatically. Past that the seat is gone. |
| A change to the rules engine does not show up | Restart `scripts/play.mjs`, and that is all — it rebuilds the packages and the table server itself on the way up (two seconds when nothing changed). The web app hot-reloads from source; the table server runs from `dist/` and holds whatever it loaded at startup, so for three debugging sessions "the code is right and the server is old" looked exactly like a bug in the new code. It cannot now: restarting is rebuilding. |

### Two front doors, and only one of them plays

The legacy app serves this same SPA at `/react` whenever `apps/web/dist` exists — the
`reactDistPath` block in `server.js`. So **`http://localhost:3000/react/play` loads the Play
Realm**, and CLAUDE.md names port 3000 as where this project runs, which makes that the address
somebody is most likely to try.

It cannot play, and until #312 it did not say so. Driven with a real browser:

- the lobby renders completely, with the formats, the name field and Create table
- the socket opens to `ws://127.0.0.1:3000/socket.io/` and the **handshake succeeds**, because the
  legacy server runs its own Socket.IO on that path
- that instance has **no table handlers at all** (`grep -c "socket.on('pod:" server.js` is `0`), so
  nothing ever answers
- "Nobody has an open table right now" reads as an empty lobby rather than as a server that will
  never reply, and no connection warning appears, because the connection is fine

Pressing Create table now says:

> The server at this page's own address took the connection but did not answer. The table runs as
> its own process, so an address that serves this page is not necessarily the one that plays the
> game.

and the browser console carries the operator's version, naming `apps/realtime`, port 4100, and
`VITE_REALTIME_URL`.

**The address that plays is the one `scripts/play.mjs` prints** — port 5100 at home, or whatever the
reverse proxy serves in the compose deployment, where the table and the page share an origin on
purpose. Port 3000 serves the page and not the game.

**The VM does not have this problem, and that was checked rather than assumed.** `Caddyfile`
already splits the two: `handle /socket.io/*` goes to `realtime:3000` and everything else to
`app:3000`, so on the VM the page and the socket share an origin on purpose — exactly the shape the
client is written for. And `deploy-gcp.ps1` builds `apps/web` and copies `apps/web/dist` into the
bundle, so `/react` really is served there. The one prerequisite is the one this document already
gives above: `realtime` is behind the `v2` profile and does not start with a plain
`docker compose up`.

So the only broken door is **this one**: port 3000 reached directly, with no proxy in front. What to
do about that is a small deployment choice rather than a bug to fix from here — run
`scripts/play.mjs` and use the address it prints, put a local proxy in front that forwards
`/socket.io` to `apps/realtime` the way Caddy does (it cannot be the legacy server itself, whose own
Socket.IO already owns that path), or give the `/react` mount a realtime address. The failure is at
least legible now, which is what was actually missing.

### Finding a table

Two ways in, and the first one is new. **Open tables** in the lobby lists every table whose host
chose to list it, with the code, the format, how many of its seats are taken, and a **Join** or
**Watch** on each row — so the second player needs nothing from the first. A table is **unlisted by
default**: creating one offers *Just us* (shared by code only) and *Open table* (listed for anyone),
and the first is selected until you say otherwise, because a shared server that listed every game
as it was made would show strangers each other's tables. The server enforces the same rule from its
own side — a table is only ever listed while it is in its lobby *and* its host asked for it, so one
that has started, filled up or gone away is simply not in the list.

The code box is still there and still the way into an unlisted table. **Join** takes a seat;
**Watch** takes none and works mid-game.

## Proving it works

Four browser suites, one per way of playing. All need the stack running and Playwright available
(`npm i -D playwright`, or `PLAYWRIGHT_PATH=...`). Screenshots land in `e2e-shots/`.

**Nothing runs these for you.** `.github/workflows/ci.yml` has no browser job, and `pnpm v2:test`
filters to `./packages/*` and `./apps/*`, so `scripts/` is outside it by construction. They are a
manual step after any change to the table UI, the lobby, or a deck — which is why the one part of
them that *can* be gated now is: `customDeck.test.ts` checks that the pool still holds every card
the twenty pasted `LIST=` decks name, because that dependency fails silently and looks like a
broken pregame screen rather than a missing card (D262).

**Start the stack with the launcher, not by hand.** `scripts/play.mjs` sets `VITE_REALTIME_URL`, and
the browser needs it: there is deliberately no `/socket.io` proxy in `vite.config.ts`, so without
that variable the page opens a socket to the dev server and gets nothing. The suites then time out
waiting for the pregame screen, which looks like a broken table and is not.

```bash
PLAY_HOST=127.0.0.1 node scripts/play.mjs &   # both servers, with the variable set

# The counts below are what a clean run reports. The engine suites vary by a check or two between
# runs, because a check the game did not produce is **skipped and named** rather than failed (D302):
# arena has read 52/52 with 6 skips and 53/53 with 7 on the same commit. A number that moved is not
# a regression; a check that **failed** is.
node scripts/e2e-table.mjs      # two browsers, tabletop mode          — 76 checks
node scripts/e2e-arena.mjs      # two browsers, rules engine           — 52-53 checks, 6-7 named skips
node scripts/e2e-pod.mjs        # four browsers, a Commander pod       — 41 checks, 1 named skip
node scripts/e2e-solo.mjs       # one browser, against the computer    — 28 checks, 1 named skip
SOLO_POD=1 node scripts/e2e-solo.mjs   # one browser, a pod against three — 29 checks, 1 named skip
LIST=cascade node scripts/e2e-solo.mjs # a deck built to cascade, in a browser — 28 checks, 1 named skip
LIST=costs   node scripts/e2e-solo.mjs # a deck built to pay evoke, dash and bestow — 30 checks, 1 named skip

ARM=slow  node scripts/check-in-flight.mjs  # the in-flight marker, during a slow round trip — 9 checks
ARM=quick node scripts/check-in-flight.mjs  # and the same table on a fast one — 6 checks
node scripts/check-table-controls.mjs       # the d6, the engine hand-over, concede, reset, leave — 20 checks
node scripts/surface-coverage.mjs           # which controls no check presses (reads source, no server)
LIST=earned  node scripts/e2e-solo.mjs # a deck built for spectacle and overload — 29 checks, 1 named skip
LIST=graveyard node scripts/e2e-solo.mjs # a deck built to press a button in the graveyard — 31 checks, 1 named skip
LIST=miracle node scripts/e2e-solo.mjs # a deck whose first draw is often the card it is built around — 29 checks, 2 named skips
LIST=rebound node scripts/e2e-solo.mjs # a deck built to cast the same spell twice, a turn apart — 29 checks, 2 named skips
LIST=replicate node scripts/e2e-solo.mjs # a deck with the mana to pay one cost several times — 28 checks, 1 named skip
LIST=extort node scripts/e2e-solo.mjs  # a deck asked for mana every time it casts a spell — 28 checks, 1 named skip
LIST=suspend node scripts/e2e-solo.mjs # a deck that pays for a spell a turn before it casts it — 29 checks, 2 named skips
LIST=dredge node scripts/e2e-solo.mjs  # a deck that buys the same spell back every draw step — 30 checks, 1 named skip
LIST=buyback node scripts/e2e-solo.mjs # a deck that pays to keep the spell it just cast — 30 checks
LIST=proliferate node scripts/e2e-solo.mjs # a deck that poisons the computer and then picks it out of a list — 28 checks, 1 named skip
LIST=echo node scripts/e2e-solo.mjs    # a deck asked for mana in its own upkeep — 29 checks, 1 named skip
LIST=upkeep node scripts/e2e-solo.mjs  # a deck whose upkeep question gets dearer every turn — 30 checks
LIST=level node scripts/e2e-solo.mjs   # a deck with a creature that grows by being paid for — 29 checks, 1 named skip
LIST=vanish node scripts/e2e-solo.mjs  # a deck whose best creatures come with a countdown on them — 29 checks, 1 named skip
LIST=artifact node scripts/e2e-solo.mjs # a deck that pays its costs with spare artifacts — 28 checks, 1 named skip
LIST=blink node scripts/e2e-solo.mjs   # a deck whose end step asks which of your own creatures to blink — 29 checks, 1 named skip
LIST=soulbond node scripts/e2e-solo.mjs # a deck that pairs its creatures off, and the pair named on the card — 31 checks
```

Counts move by one or two between runs: a handful of checks only exist when the shuffle produced the
situation they are about (a block being called for, a counterspell being castable), and those are
reported rather than asserted when it did not. A failure is a failure; a different total is not.

The combat-arrow check is the subtlest member of that family, and it took two passes to get the
guard right. An *empty* attack declaration draws no arrow, so it used not to count as a swing; and
with auto-pass on, a **non-empty** attack against a defender with no legal block runs blockers,
damage and end of combat inside one applied action — the browser renders the board after all of
that, so there is no moment at which an arrow exists to be found. The arrow is now required only
when one was seen or the table is still sitting in a combat step, and a declaration that ran past
combat in one action is reported instead. `arena.test.ts` owns the deterministic version of the
overlay's claim.

Run them one at a time. They are real browsers playing real games, and three of them at once on one
machine starves the others — a suite that times out under that load looks exactly like a suite that
found something.

The same caution applies to `pnpm run v2:test`. On a small machine a full-workspace run sometimes
exits 1 with `[vitest-worker]: Timeout calling "onTaskUpdate"` while reporting every test passed:
that is the runner failing to reach its own reporter, not a failure. Read the test counts, and if
in doubt run the changed package's suite on its own (`pnpm --filter @grimore/rules-engine test`),
which has never shown it. Four mitigations were measured and none fixed it — the details are in
`packages/rules-engine/vitest.config.ts`.

Every suite also watches the browser console for React's own complaints and fails on them, which is
not the same check as "no uncaught errors": `pageerror` only fires for an exception nobody caught,
and a render loop is something React logs before carrying on. One was found the hard way — 7,555
copies of "Maximum update depth exceeded" in the dev server's log, and a pod that stopped answering
taps during combat because the page was re-rendering instead (see `claude/decisions-log.md`, D73).

The tabletop suite plays a complete game through the real UI — lobby, decks, opening hands, card
movement across every zone, tokens, auras, searching, turns, chat, a winner — and checks that
neither browser ever receives the other's hand. The Arena suite does the same with the engine
running, taking whatever the UI offers rather than a fixed sequence, so it plays whatever the
shuffle deals; it checks that the engine never refuses something the table offered, and has modes
for the cases the shuffle makes rare:

The solo suite plays its duel on a **pasted list** rather than a deck it picked: it writes Ember
Rush's own sixty cards out as text, pastes them into the lobby and plays the whole game under the
engine, which is how the paste path is proved rather than described. The tabletop suite pastes a
list with a card the engine has never scripted, checks the engine is refused and the tabletop is
not, then pastes one without it and plays the rest of its game on it.

The pod suite is the four-player one: four seats on one code, four opening hands at once, a
commander cast from the command zone and back in it after it died, attacks sent at more than one
opponent, a deal offered to another player and accepted on their table, a player conceding while the
other three carry on, and one survivor. `DECKS=` picks who plays what, in seat order.

```bash
DECKS=rot-harvest,tidal-mind,ember-rush,verdant-guard node scripts/e2e-pod.mjs
DECK_B=tidal-mind node scripts/e2e-arena.mjs     # counterspells, so the stack gets targeted
DECK_A=rot-harvest DECK_B=rot-harvest node scripts/e2e-arena.mjs   # graveyards and sacrifice outlets
DECK_A=arc-tempest DECK_B=arc-tempest node scripts/e2e-arena.mjs   # the spells deck, and a creature whose power is a *
DECK_A=skyward-writ DECK_B=hollow-tide node scripts/e2e-arena.mjs  # exalted one side, evolve the other
DECK_A=tidal-mind DECK_B=arc-tempest node scripts/e2e-arena.mjs    # the two cards that counter an ability
DECK_A=rot-harvest DECK_B=skyward-writ node scripts/e2e-arena.mjs  # a question whose answer is a word
DECK_A=dawn-tithe DECK_B=ember-rush node scripts/e2e-arena.mjs     # lifegain against the fastest deck
FORCE_MULLIGAN=1   node scripts/e2e-arena.mjs    # both players mulligan, whatever they drew
OPPONENT_DECK=rot-harvest node scripts/e2e-solo.mjs                # which deck the computer plays
SOLO_POD=1 node scripts/e2e-solo.mjs             # four seats, three of them the computer's
LIST=cascade node scripts/e2e-solo.mjs           # eight Bloodbraid Elves, pasted in as text
LIST=costs   node scripts/e2e-solo.mjs           # evoke, dash and bestow, all three pressed
LIST=earned  node scripts/e2e-solo.mjs           # spectacle and overload, the two odd rows
LIST=graveyard node scripts/e2e-solo.mjs         # embalm and eternalize, pressed in the graveyard
LIST=miracle node scripts/e2e-solo.mjs           # a miracle offered in the draw step, on a card in hand
LIST=rebound node scripts/e2e-solo.mjs           # a rebound offered a turn later, on a card in exile
LIST=replicate node scripts/e2e-solo.mjs         # one card offered at three prices, and the one tapped charged
LIST=extort node scripts/e2e-solo.mjs            # an optional cost paid in the middle of a resolution
LIST=suspend node scripts/e2e-solo.mjs           # a card exiled with time counters, and the free cast two turns later
LIST=dredge node scripts/e2e-solo.mjs            # a draw replaced by a mill, and the card it hands back
LIST=buyback node scripts/e2e-solo.mjs           # the dearer of two rows on one card, and the card coming home
LIST=proliferate node scripts/e2e-solo.mjs       # an answer with a player in it, tapped on the seat's own strip
LIST=echo node scripts/e2e-solo.mjs              # a question raised in the upkeep, and both of its answers
LIST=upkeep node scripts/e2e-solo.mjs            # the same question at two different prices, as it climbs
LIST=level node scripts/e2e-solo.mjs             # a row pressed on the battlefield, and the body the card face then shows
LIST=vanish node scripts/e2e-solo.mjs            # a counter on the card face, read at more than one number
LIST=artifact node scripts/e2e-solo.mjs          # the bar asking for an artifact rather than a creature
LIST=blink node scripts/e2e-solo.mjs             # a question about your own board, and the counter its answer pays for
LIST=soulbond node scripts/e2e-solo.mjs          # two prompts for one keyword, and the partner's name on the card
```

`LIST=cascade` is the one scenario in this list that changes the *deck* rather than the matchup, and
it is there because cascade cannot be reached by playing a normal game: one copy in a sixty-card
deck fires about once every seven games. So it pastes sixty cards built for the keyword — eight
Bloodbraid Elves, twenty-three lands, nothing else over three mana — through the same paste-a-list
path a player uses, and then **requires** the free cast that every other run only reports. It earned
its place immediately: it found a table that stopped dead on its own cascade offer, and a cascade
into Rancor that asked for a target the driver answered by pressing "Cast it" forty times. Both were
in the table rather than the rules, which is what a browser suite is for.

`LIST=costs` is the second of those scenarios and asks a wider question: **evoke, dash and bestow
each add a second row to a card already in your hand**, and the table is the only place the choice
between the two rows is made — the engine's own tests build the action by hand, so a row offered
wrongly, or a bestow that never asked which creature to enchant, would pass all 1173 of them. The
deck is six Mulldrifters, eight Mardu Scouts, six Boon Satyrs and twelve guildgates to cast them
with, and the run **requires all three rows to be pressed**.

What it needed that the cascade scenario did not is **more than one game**. Which of the three a
game reaches depends on what it draws and how long it lasts: three runs of the first version each
pressed a different *two* of them. So the scenario deals again — up to three games, through the
same "play again" button the rematch check presses — until all three have been taken.

The obvious alternative was tried and was worse, which is worth writing down: teaching the driver
to **prefer** the row that pays an alternative cost turned the run into a loop, because a dashed
Mardu Scout is back in your hand at the end of the turn. One run paid the dash cost twenty-one
times across three games and never cast the Mulldrifter at all. Random picking plus dealing again
reached all three in every run.

`LIST=earned` is the third, and it is about the two rows that behave unlike the other three.
**Spectacle's row appears mid-turn** — it is not on the card until an opponent has lost life this
turn, and it is gone again when the turn ends — so pressing it is a claim about a table that redraws
its own sheet while you are looking at it. **Overload's row has no targets at all**, so the table has
to send it the moment you choose it; a table that walked you through picking a creature would hang on
a question the engine refuses. The deck is mono-red: eight Skewer the Critics, eight Mizzium Mortars,
six Lightning Bolts, twelve Monastery Swiftspears, eight Sol Rings and eighteen Mountains, and the
run requires both rows.

Getting that deck right took four tries, and every one of them is a fact about the game rather than
about the harness:

- **Twelve Swiftspears and nothing else to earn it.** An attack lands in *combat*, so the spectacle
  row only exists in that turn's postcombat main phase — which is not where most casting happens. A
  run dealt three games and reached the row in none of them. Six Lightning Bolts earn it in the
  precombat main phase instead, and a Skewer in the same hand then shows both of its rows at once.
- **Twenty-four burn spells and no bodies.** Against Tidal Mind's Wall of Frost that is two decks
  that cannot close: one run passed **450 times without reaching a winner**. The list needed a clock
  — prowess creatures, which grow with every spell in it.
- **Then the clock overshot.** Three games in twenty-nine moves never saw a sixth land, so the
  overload row was never on the sheet: five spectacle presses across three runs and no overloads.
  One row wants a turn of combat behind it and the other wants six mana, and a game short enough for
  the first is too short for the second. **Eight Sol Rings** are what a player would add to a deck
  that means to overload on time — three Mountains and two rocks is {3}{R}{R}{R} on turn four — and
  an artifact spell is a noncreature spell, so each rock is a prowess trigger too.
- **And the opponent went back to Tidal Mind.** Changing it to Ember Rush was the first attempt at
  the stall, and it worked by making games about **six moves long** — too short for a row that needs
  a turn where damage has already landed, so one run of five games never pressed the spectacle row
  at all. The stall was the missing clock rather than the matchup. With the clock and the rocks in,
  Tidal Mind gives games of 36 to 59 moves that press both rows: **three runs out of three**, where
  Ember Rush managed three out of four. A required check that fails one run in four is not a check.

The deals are budgeted at **twelve games** rather than the three `LIST=costs` uses, for the reason
the runs showed: whichever row a shuffle happens to offer, the other is usually a deal away, and a
game under this list is short enough that a re-deal costs almost nothing.

Twelve rather than five is a later correction, and the two wrong guesses that came before it are
the useful part. The bullet above says three runs out of three; a fourth run went all five deals
without the spectacle row, which made it a check failing about **one run in four** — below the bar
that same bullet sets. The first explanation was that the row had become unreachable, because the
driver aims a targeted spell at a lit card and Tidal Mind nearly always holds one, so the burn
never goes at the player: **refuted** by three baseline re-runs that all reached the row, on deals
1, 3 and 4. The second was that aiming the burn at the face would make it reliable: built,
measured over three runs, and **reverted**, because one of those three failed with the row
unpressed across all five deals — burning the face leaves the blockers alive and closes the
*combat* route to the same condition, so it trades one source for another rather than adding one.
What is left is arithmetic. The deals the row was first pressed on (1, 3, 4, and more than 5) put
it near a 30% chance per shuffle; five deals miss 17% of the time and twelve miss 1.4%, about one
run in seventy. A bigger budget costs nothing except on exactly the run that would have been red.

`LIST=graveyard` is the fourth, and it is the first browser scenario that presses a button on a card
**in the graveyard**. Flashback and escape made that row a place with *casts* in it, and the driver
has walked it since — but embalm and eternalize are **activated abilities**, so nothing is cast,
nothing goes on the stack to be countered, and what arrives is a **token whose characteristics are
not the card's**. Unearth, the only other ability in the pool used from there, had never been pressed
outside the engine's own tests. The deck is mono-white — twenty Plains, eight Mind Stones, eight
Sacred Cats, eight Adorned Pouncers, eight Sunscourge Champions, four Angel of Sanctions and four
Soul Wardens — and the run requires an embalm, an eternalize, and a Zombie on the board that the card
it copied is not.

Two things about it are worth saying rather than hiding:

- **This list has to get its own creatures killed**, which is the opposite problem from every other
  scenario here. One- and two-mana bodies die in any combat the driver walks into, and against the
  default Tidal Mind they also die to two Doom Blades and a Murder — so the graveyard fills from both
  ends. Games run long (173 to 264 moves across three runs) because a deck of lifelinkers against a
  control deck is slow, and the Mind Stones are there so that eternalize's {4}{W}{W} and {5}{W}{W}
  are affordable before the game ends.
- **The eternalized 4/4 is reported, not required, and the reason is measured.** Three runs pressed
  the eternalize row every time and none of them ever had a 4/4 Zombie on the board *when the driver
  looked* — 32 token faces across the three, not one of them a 4/4. That is not the keyword failing.
  The opponent's whole turn runs inside the same write as the pass that resolved the ability, a 4/4 is
  the biggest thing on the board, and a token that is bounced ceases to exist rather than going to a
  hand. What proves the size instead is an engine test: the altered definition survives `viewFor` and
  `packView` with its 4/4 and its empty mana cost intact, beside the printed card in the same
  payload. The browser proves the button and the Zombie; the view test proves the size.

`LIST=miracle` is the fifth, and the only one whose scenario is a *window* rather than a row. The
offer is made in the **draw step**, on a card that is still in the hand it was just drawn into, and
it is gone the moment anything else happens on the turn — so there is no button to find later and
nothing on the board to read afterwards. What the run collects instead is the sentence the bar
showed, which carries the whole claim in one string:

```
took a free cast: Thunderous Wrath is the first card you drew this turn: you may cast it for {R} (miracle)
```

The deck is mono-red — twenty-four Mountains and **eight Thunderous Wraths** over four each of
Lightning Bolt, Shock and five one- and two-drops — because one copy in sixty is offered about once
every ninety first draws, which is not a scenario. Eight copies make a first draw a Wrath about one
turn in eight, and the runs bear it out: three runs, 26 of 26 checks each, with one of them needing
a second deal. Eight copies of a six-mana instant is not a deck anybody would build, and that is the
point — every one of them that gets cast is cast for {R} off the top.

Two things it found that nothing else would have. The driver cut the offer's prompt at eighty
characters for its log, and the prompt is 88, so the keyword's own name at the end of it was thrown
away and the scenario matched none of its own offers. And the driver's fallback for an offer with
several ways to cast it only ever looked in **exile**, where cascade and madness put the card and
where a miracle card never is.

`LIST=rebound` is the sixth, and the first whose claim spans **two turns**. A Staggershock is cast,
resolves, and goes to exile rather than to a graveyard; the opponent takes a whole turn; and the bar
comes back in the player's own upkeep offering a free cast of a card they no longer have. Nothing
else in this suite asks the table to keep a promise across a turn boundary. The deck is the same
mono-red shell `LIST=miracle` uses with eight Staggershocks in place of the Wraths, so the only
difference between the two runs is the keyword. Three runs, 26 to 27 checks each.

`LIST=replicate` is the seventh, and the only one whose subject is the **price list**. A card with
replicate is offered once per count the mana will cover, so one Pyromatics with eight mana up is
three or four rows at three or four prices — and what the run proves is that the row tapped is the
row charged. That is not a hypothetical: the bot sent the printed cast for forty-nine castings
before the count was carried through (D207), and nothing about it looked wrong. The deck is
twenty-eight Mountains and eight Pyromatics, with no curve on purpose so there is spare mana by turn
five. Three runs, 25 of 25 checks each; the driver picks a random row, so it took four games in two
of the three runs to press one.

`LIST=extort` is the eighth, and the only one whose subject is a **question with a price on its
answer**. An extort trigger asks its controller for {W/B} as it resolves, and the bar draws it as
the same two-word question a Voice of All asks for a colour — so what the run proves is that
pressing the paying word spent mana and took a life. Two things it forced: the driver used to press
the first word every time, which for this question is "Decline", so it picks at random now; and the
first version of the check passed on a run that declined every time, because the prompt's own text
contains both button labels. Three runs, 25 of 25 checks each.

`LIST=suspend` is the ninth, and the only one whose two required checks are **two turns apart**. A
Rift Bolt is suspended from the hand for {R} with two time counters on it; a counter comes off at
each of the caster's upkeeps; and when the last one goes the table offers the cast for free. The run
requires both ends — the suspend row pressed, and the cast arriving later — so a mechanic that
exiled the card and then forgot about it would fail rather than pass quietly. The deck is eight Rift
Bolts behind twenty-four Mountains. Three runs, 26 of 26 checks each. It also found the table
offering a **Decline** on an offer the rules do not let you decline, which is now omitted, and the
driver reports a missing Decline instead of pressing it.

`LIST=dredge` is the tenth, and the only one whose subject is a **draw**. A Darkblast is cast, it
lands in the graveyard, and from then on every one of this seat's draw steps stops the table to ask
whether to mill three and take it back instead of drawing. Both halves are required: the dredge
pressed, and a Darkblast cast *after* one was taken — because a prompt that appears and hands back a
card nobody then plays has proved the question rather than the keyword. The deck is eight Darkblasts
and twenty bodies behind twenty-four Swamps, because the spell needs a creature to point at on its
way to the graveyard. A third check reads the **standing answer** back off the bar beside the
question — the setting that stops a dredge card asking in every draw step for the rest of the game.
Three runs, 27 of 27 checks each.

`LIST=buyback` is the eleventh, and the only one where both rows are the **same spell**. A Capsize
is cast for {1}{U}{U}{3} rather than {1}{U}{U}, and what the extra three mana buys is the card
itself: it goes back to the hand it was cast from instead of to the graveyard. Both halves are
required — the dearer row pressed, and a Capsize cast again afterwards, which it could only be if
it came home. The deck is eight Capsizes and twenty-six Islands, because paying both halves takes
six lands. Three runs, 26 of 26 checks each.

Worth saying what the dredge scenario could not have proved by accident. The prompt's own sentence
carries both button labels — "Mill 3 Draw instead" — which is exactly the trap the extort check fell
into, so the check is anchored on the **driver's** report of which button it pressed rather than on
the text of the question. A run that declined every dredge records nothing.

`LIST=proliferate` is the twelfth, and the only one whose required answer is **not a card**. The deck
poisons the computer with sixteen infect creatures, asks the question with eight Contagion Clasps,
and affords the `{4}` with four Sol Rings; the check is that a *player* was chosen, by pressing the
button on their own seat strip — which says **Choose** rather than Target, because a proliferate does
not target. Three runs, 25 of 25 checks each, the question reached on the first or second deal.

It needed two things the table did not have, and neither was about this keyword. The battlefield
never badged a permanent `playable`, although every other zone a play comes from does — so the
Clasp's ability, an equip, a crew and a monstrosity were all invisible until somebody happened to tap
the card. And the driver had never once activated an ability of a permanent, because it only taps
what carries the badge. It can now, and **only when a scenario asks**: turned on for every run, it
cost `LIST=cascade` its free cast, because regenerating a River Boa for {G} spends the Forest the
four-mana Bloodbraid Elf wanted.

`LIST=echo` is the thirteenth, and the only one whose question is raised in a step the table passes
**straight through**. Every other prompt these runs press follows something the player did — a cast,
an activation, an attack. Echo arrives in the upkeep, before anybody has acted, which is the one
place auto-pass could swallow it: a table that passed priority past its own question would lose the
creature silently, and no engine test can see that because no engine test passes priority the way a
table does. Eight Mogg War Marshals, and **both** answers are required — paying taps two lands and
keeps a 1/1, refusing puts it in the graveyard and makes a Goblin on the way out. Three runs, 26 of
26 checks each.

`LIST=upkeep` is the fourteenth, and it exists for the **button** rather than the question. Cumulative
upkeep's price climbs — {1}, then {2}, then {3} — and the question is rebuilt on each asking, so a
table that re-rendered the first one would offer `Pay {1}` against a cost of `{2}`: the engine would
refuse the payment, the permanent would go, and the player would have no way to see why. Eight Mystic
Remoras, and the check is that **two different prices** were pressed in one run. Three runs, 27 of 27
then 26 of 26 twice — the damage-order check is one of the family that only exists when the shuffle
produced the situation it is about. The arithmetic itself is pinned by the engine's own tests, on a
board built by hand.

`LIST=level` is the fifteenth, and the only one whose required check is a **card face**. A Student of
Warfare is a 1/1 that becomes a 3/3 first striker at two level counters, and that growth is printed on
the card rather than layered on it — so the run presses the level-up row on a creature already on the
battlefield, and then reads `3/3` off the card's own face. The engine's tests read the same number out
of `characteristicsOf`, which is the right place to pin the arithmetic and the wrong place to find out
what a player sees: a table still drawing the printed 1/1 would have somebody block a 3/3 with a 2/2
and lose a creature to a number that was on screen the whole time. Eight Students, and this is the
first scenario that needs the driver's **battlefield abilities** turned on — off by default, because
the first version turned it on everywhere and `LIST=cascade` stopped casting Bloodbraid Elves. Three
runs, 26 of 26 each.

`LIST=vanish` is the sixteenth, and the only one whose subject is a **number going down**. A
Calciderm is a 5/5 with shroud that leaves after three of your turns, and the turns are counted by
time counters that come off in the upkeep — a step the table passes straight through. So two things
have to be true for the card to be playable at all, and neither is visible to an engine test: the
counter has to be **on the card face**, because a 5/5 that disappears without warning cannot be
planned around, and it has to **come down**, which only a game can show. The check is that the same
clock was read at more than one number — not that a label exists, and not that two labels exist,
because a Calciderm beside a Blastoderm shows `time 4` and `fade 3` on the first move of the game
with nothing having counted down. Four Calciderms and four Blastoderms; three runs, 26 of 26 each,
having read `fade 3, 2, 1` off one game and `time 4, 3, 2, 1` off another.

`LIST=artifact` is the seventeenth, and the only one whose subject is a **sentence**. One mode of the
bar carries three different costs — sacrifice a creature, return an unblocked attacker to your hand,
sacrifice an artifact — and the words it prints are the only thing on screen that says which. Over an
Arcbound Ravager the default wording is actively wrong: half the cards it lights are not creatures, so
"tap a creature to sacrifice" sends the player looking for one and leaves the bar apparently
unresponsive. The engine knows the cost and cannot know what was said about it, so the check is here.

It found more than it was built for. The first run stopped dead on turn three and sat there for two
thousand moves with a prompt open and nothing on screen able to answer it: a dying Arcbound Worker's
modular trigger asks for "up to one target artifact creature", and the choosing prompt had no button
on it at all — written when every trigger in the pool had a target it *had* to take. A board with
eight Arcbound creatures is the first one to reach it. The prompt now draws **Choose nothing**, and
the sentence under it reads "choose a target, or none" when the trigger says you may.

`LIST=blink` is the eighteenth, and the first whose question is about **your own board**. Every other
prompt in this suite points at the opponent — a removal trigger, a counterspell, a burn spell — so
the worst a wrong answer has ever done is waste a card. Soulherder's end step asks which of *your*
creatures to exile and bring back, and a wrong answer there costs a creature: a token blinked never
returns (CR 111.7) and counters, Auras and damage do not travel with what does (CR 400.7). So the
run checks the two halves an engine test cannot reach — that the question was asked in the ability's
own words, and that the counter its answer pays for arrived **on the card face** — and reports the
third when the shuffle produces it, which is the "Choose nothing" button being the right answer
because the only other creature was a token. Eight Soulherders, four Talrands for the tokens and
Man-o'-Wars and Omenspeakers for the arrivals worth re-running; 26 of 26, with the prompt answered in
the second game of three.

It also made the driver say what it answered. A choose-prompt used to come back as "aimed a trigger",
which is true of every trigger in the pool and useless to a scenario checking that a particular one
reached the table; it now carries the ability's own description, which is what the player reads.

Two of the checks are about how the table **looks** rather than what it does, which is new and
worth saying why. A card at this table leans towards the cursor with a foil sheen that follows it,
and the board has its own mana embers drifting behind it — and both are written as CSS variables a
pointer handler sets, so nothing that does not move a real pointer can see them. The browser suite
hovers a card and reads the variables back, which is the only honest way to check a thing whose
whole existence is in the browser.

The layers under them have their own suites: `packages/rules-engine` (1173 tests, including whole
games played out by bots that only ever send moves the engine offered them — four-seat Commander
pods as well as duels), `apps/web` (224 tests, the interaction reducer behind every prompt and the deck panel) and
`apps/realtime`
(43 tests against live Redis, including two socket clients playing to a finish, one person
playing the server, a deal struck with the server's own seat, and two players rematching on
decks they pasted in).

## What is not done

- **A pasted list is read out of the card table** (D459). Every name is looked up in
  `scryfall_cards` and compiled from its printed text; only a name the table does not have becomes
  **cardboard** (a name and nothing else, played by hand). On the VM this needs the production
  Scryfall import to have filled that table: until it has, a pasted list outside the starter decks
  is mostly cardboard. The import is one command, below, and running it is Nick's decision.

  On the VM, follow `claude/cutover-runbook.md` Step 4b: it must run **after** migration 0015,
  which adds the columns the import writes. Locally:

  ```bash
  # Download Scryfall's `oracle_cards` bulk file, copy the JSON to the machine, then:
  SCRYFALL_BULK_FILE=/path/to/oracle-cards.json node -e \
    "require('./scryfallService.js').downloadAndImportScryfallBulk(true).then(()=>process.exit(0))"
  ```
- **The engine reads cards from their printed text, and asks you what a card asks.** The thirteen
  starter decks' 348 cards are hand-written and fully automated; every other card is compiled from
  its rules text, 14,367 of them completely (see *Two ways to play*). It
  stops and asks for every decision those cards need: a spell's targets, a trigger's targets (CR 603.3d), a
  sacrifice paid as a cost, how big X is, a mode on a modal spell, how a divided quantity is spent
  among its targets (CR 601.2d), a number chosen *as a spell resolves* rather than as it is cast
  (Harnessed Lightning's energy), where a **copy** is pointed once it exists (Twincast, Strionic Resonator), and a
  decision made *while a card is resolving*. What a spell costs is a question about the board as
  well: a Goblin Electromancer takes {1} off yours and a Thalia puts {1} on everybody's, and the
  play sheet shows the change beside the printed cost rather than instead of it. That last one is what makes a tutor work: Rampant Growth and Diabolic Tutor open your
  library to you and nobody else, Mind Rot is answered by the player discarding rather than by
  whoever cast it, and Fleshbag Marauder asks each player in turn order. A modal spell shows up as
  one play per mode when you tap it — Selesnya Charm offers three, and Grim Discovery offers each
  half and both — and a mode whose target is not on the board is not offered at all.
- **Every layer of the rules' own ordering is in** (CR 613), which is the paragraph that used to say
  the opposite. Copy effects and characteristic-setting effects were the long-standing example of
  what `effects.ts` could not express honestly, and they are now cards: Clone copies a creature as
  it printed, Turn to Frog *sets* a creature to 1/1 with no abilities, Mutavault becomes a creature
  without stopping being a land, Crimson Wisps changes a creature's colour, and Lhurgoyf is as big
  as the graveyards are. What is left is dependency ordering between two effects that each change
  what the other applies to (CR 613.8), which no card in the pool needs. Anything still beyond the
  engine resolves by hand, and the log says it was not automated.
- **The computer opponent is not a strong player.** It attacks only where the trade is not a
  loss, swings with everything when that is lethal, blocks the biggest thing each creature can
  handle, casts the biggest spell it can afford and mulligans a hand with no land in it. It also
  **holds mana for the answer in its hand** — the cheapest one only, on its own turn, and only when
  the play it is giving up would leave the answer unpayable, which is `reserveForAnswers` in
  `bot.ts` and is on by default. Tidal Mind's entry under *Thirteen starter decks* above has the
  measured windows (44% cast against 41% could-not-pay, where they used to read 7% and 87%) and the
  switch that puts the old tapped-out version back. This paragraph said the opposite of all of it for a long time
  after it stopped being true — the document contradicted itself, which is a mistake a reader has
  no way to catch.
  What it does not do is think about the turn after this one: it will not hold a creature back to
  block, and it will not let you answer inside its own search. Neither is an undone feature — both
  were built, measured and reverted (D110, and the untapped-creature bonus that cost 26 games in
  400), because in this pool attacking is right. It plays a real game; it does not plan one.
  It is, however, **quick about it**: over 200 unsteered four-seat pods and 89,188 decisions, a
  decision takes **2ms at the median and 7.6ms on average**, with a 99th percentile of 65ms and one
  decision in ninety thousand over two seconds. So the wait at a table is the network rather than
  the opponent. Those are the numbers from the soak recorded as D96 rather than an
  impression, and the figures this paragraph used to carry matched no measurement at all.
- **No card images**, for the reason above.
- **A pod plays, and the pod *interface* is plain.** Four browsers play one to a survivor every
  test run — commanders cast from the command zone and taxed, attacks aimed at whichever opponent
  you choose, a conceding seat skipped by everything. What is missing is everything a pod is
  socially: three opponents are three strips above your own board, whose turn it is reads as a gold
  border rather than a layout, and the politics is three preset deals and a badge rather than a
  table you can talk at.
- **Watching is read-only about the game, and not about the table.** A watcher sees both boards,
  both graveyards, the stack and the log, with both hands as face-down counts, and is offered no
  moves at all. It **can** talk: the chat drawer is on a watcher's screen now, and the line it
  sends is marked `watching` by the server so the people playing can tell a spectator's "I'm
  responding to that" from an opponent's. That mark is the reason the drawer was worth adding
  rather than the other way round — the server had accepted a spectator's chat since the day
  watching was built, and with no name it arrived reading "Player".
- **Undo is one step, and the host's.** It puts the table back to before the last move, including
  anything the engine or the computer's seats did in answer to it, and the chat says it was used.
  What it is not is a rewind: there is no second step back, no undoing an undo, and no taking back
  something three moves ago — for that, move the cards by hand and read the log. It also cannot
  unsee: the state it restores is exact, so a card drawn and taken back has still been looked at.
- **Pod politics is half the pod's own business.** The table says what going at each player is
  walking into, sends the whole swing at one of them in a press, records a deal — three preset
  things you can say to another player, their answer, and a badge on whoever went back on one — and
  now **remembers what everybody has actually done to you, and what they have not**: each
  opponent's strip reads `hit you N` for the damage that player has dealt you over the whole game,
  combat and spells alike, and `spared you N` for the attacking power they could legally have aimed
  at you and sent somewhere else. The second needed the engine rather than the screen — a player who
  attacked somebody else looks exactly like a player who could not attack you, and the legality
  check that tells them apart happens when the attack is declared. So the political read is three
  things now: what somebody promised, what they did, and what they chose not to do. What the table does not do is enforce any of it,
  deliberately — a table where the software stops you breaking your word is a table where your word
  costs nothing. Anything said beyond those three sentences is still between the people at the
  table, in the chat panel or out loud.
- **Websocket only.** A network that blocks WebSockets cannot play, because the server has polling
  disabled. Rare, and it used to look like a table that never connects: there was no handler for a
  failed handshake at all, so the socket retried for ever behind a small pill reading `connecting`.
  **The table says it now** — after three failed attempts, about a second or two of real silence,
  the lobby reads *"Cannot reach the table at this page's own address. Either it is not running, or
  this network is blocking WebSockets — the table needs them and has no fallback"*, with the
  configured `VITE_REALTIME_URL` in place of the default when there is one. It deliberately does not
  guess which of the two it is: over a WebSocket-only handshake the client is not reliably handed
  the server's own reason, so a refused upgrade and a refused origin can arrive looking identical,
  and the raw error goes to the browser console for whoever is running the server. What is still not
  done is the fallback itself — polling stays off.
