# Play Realm: first playtest checklist

These are the things that could not be checked without the real server, real card art and real people. Run through them once the VM is up, before inviting playtesters.

## 1. Automated test against the real server (5 minutes)

On the VM or a local machine running `server.js`:

```bash
BASE_URL=http://localhost:3000 REAL_ART=1 SHOTS=1 npm run test:playrealm
```

Every step should pass. Then look at the screenshots in `execution/playrealm_e2e/out/`: this is the first time the layout is seen with real Scryfall art.

Also run the Python master suite, whose server-endpoint steps could not run without a server:

```bash
python execution/verify_master_suite_orchestrator.py
```

## 2. Solo game with real art (10 minutes)

Log in and start a game with one of your own decks, not a preset.

- Card art loads on the battlefield, in the hand, in the command zone and in the zone viewers.
- Battlefield cards are readable at your normal screen size without hovering.
- Double-faced cards show the back face in the hover preview and flip from the right-click menu.
- Tokens from the Tokens drawer search come back with art.
- Your deck's tokens show up under "Made by your deck".

## 3. Two real players over the internet (15 minutes)

Two people on different networks, ideally one on a laptop and one on a tablet.

- Create a pod, join with the code, and both pick decks.
- Each player plays lands and creatures; the other sees them within a second.
- Attack, and have the defender declare a block. The attacker should see "Waiting for ... to declare blockers" and no damage dialog. Both boards should agree afterwards.
- Pass turns several times; both players should agree on whose turn and which phase it is.
- Send chat messages; the unread dot shows on the rail Chat button.
- Close one player's tab mid-game and reopen it. Note what happens: reconnecting to a running game has not been tested.

## 4. Commander pod (3 or 4 players)

- All plates, command zones and piles fit at the players' screen sizes.
- Commander damage table updates when a commander deals combat damage.
- Turn order rotates through every seat.

## 5. Feel

Ask playtesters specifically about:

- Drag smoothness and whether cards land where they expect.
- Animation speed (too slow or too fast).
- Sound volume (Settings drawer).
- Whether the AI's turn is too fast to follow.
- Anything they could not find. The `?` key lists the controls.
