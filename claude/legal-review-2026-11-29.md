# Grimore legal-exposure review (2026-11-29)

An engineer's issue-spotting pass over what Grimore ships, not legal advice. The policy pages
(Wizards' Fan Content Policy, Scryfall's API terms, Moxfield's and Archidekt's terms) could not be
fetched from the build environment, so every statement below about what a policy says is from
memory and should be checked against the current text before it is relied on.

## Fixed on `claude/fervent-einstein-3j5j49`

- **Moxfield access.** The deck fetch makes one request, identified as Grimore (or
  `MOXFIELD_USER_AGENT`), and nothing after it. Removed: the curl retry that impersonated Chrome on
  moxfield.com (fake Referer, Origin and Sec-Fetch headers), the ScraperAPI relay, and the
  rotating public-proxy fallback with its raw-socket fetcher. A refused fetch now tells the player
  to try later or paste the list. Removed the two root dev scripts that did the same
  (`dump_next_data.js`, `test_find_deck_list_structure.js`).
- **Request identity.** Outbound requests to Scryfall, MTGJSON, Moxfield and EDHREC say `Grimore/1.0`
  instead of a contact address on a domain Grimore does not own, and EDHREC is no longer fetched
  as a Chrome browser. `GRIMORE_USER_AGENT` can set a real contact later.
- **Proxy sheets.** Every printed card carries a "PROXY" band and "PLAYTEST PROXY - NOT FOR SALE"
  on the card itself, so the marks survive the cut. The image is shown whole (`contain`), so the
  artist and copyright lines are never cropped. The modal says the sheets are for playtesting,
  not sale, trade or sanctioned play.
- **"MTG Arena" wording.** User-facing labels say "Play Realm" / "Play" / "Playtest Table" instead
  of "Grimore MTG Arena", "Premium Arena" and "MTG Playtest Arena". Code identifiers are unchanged.
- **Disclaimers.** The React app (`/react`) now has the Fan Content Policy disclaimer on every page
  (it was only on the legacy home page), and both apps credit Scryfall for card data and images
  and disclose the TCGplayer affiliate links in the footer. The React deck price panel also
  discloses the affiliate link next to the buy buttons.
- **Deck takeover bug (not legal, found during the review).** Moxfield account import looked up
  existing decks across every player and reassigned a match to the importer. It now only matches
  the importer's own decks, and the update is limited to their decks as well.

## Nick's decisions

1. **Premium tier** (`billing.js`, currently off). From memory, the Fan Content Policy requires fan
   content to be free to access; ads, donations and Patreon are allowed. Gating the deck count or
   features behind payment is the part most likely to conflict.
2. **Proxy generator.** Now marked, but still the feature most likely to draw attention. Keep as is,
   or remove before beta.
3. **Moxfield arrangement.** Get written permission for the whitelisted access, especially for
   account import (up to 2,500 decks per username).
4. **Card Kingdom link** carries `partner=grimore`. Keep only if a Card Kingdom affiliate agreement
   exists.
5. **Privacy policy and terms.** None exist. Needed before beta (accounts, emails, passwords,
   sessions, Stripe scaffolding): a privacy policy, terms with a 13+ minimum age and a beta
   disclaimer. The wording should be Nick's or a lawyer's.
6. **Hard-coded admin emails.** `server.js` has a default list of admin Google emails used when
   `ADMIN_GOOGLE_EMAILS` is unset. Moving them to the VM's env only would keep personal addresses
   out of the repository; this touches admin access in production, so it was left alone.

## Not yet done

- Art crops (`art_crop`) are shown in a few legacy views without the artist's name. From memory,
  Scryfall asks that art crops credit the artist.

## Scripting the game itself

The question behind this review: does implementing Magic's rules and scripting every card break
Wizards' rules? In short, from memory and not legal advice:

- **Game rules and mechanics are not protected by copyright**; only their particular expression
  is. Your own engine code is your own work. The patent that once covered the trading card game
  method expired years ago.
- **What Wizards does own** is the names, logos and marks (Magic: The Gathering, MTG Arena, the mana
  symbols as a trademark set), the card art, and arguably the card text. Grimore uses those under
  the Fan Content Policy, which is a revocable permission, not a licence, and which (as remembered)
  requires the content to be free and clearly unofficial.
- **Forge, XMage, Cockatrice and untap.in** show the space is tolerated, not that it is permitted.
  The free ones that have lasted are non-commercial, unbranded and do not host the art themselves.
  The realistic risk is a cease-and-desist, and it rises with money (a premium tier), with branding
  that looks official ("Arena"), and with competing directly with Wizards' paid digital products.
- **Keeping the engine safe:** keep playing free, keep the unofficial disclaimer, use no Wizards
  logos, load card images from Scryfall rather than bundling them, and talk to an IP lawyer before
  turning on any paid tier.
