// Load environment variables from .env if present
try {
  const fs = require('fs');
  const path = require('path');
  const envPath = path.join(__dirname, '.env');
  if (fs.existsSync(envPath)) {
    const envContent = fs.readFileSync(envPath, 'utf8');
    envContent.split(/\r?\n/).forEach(line => {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
        const parts = trimmed.split('=');
        const key = parts[0].trim();
        const value = parts.slice(1).join('=').trim().replace(/^["']|["']$/g, '');
        if (key && !process.env[key]) {
          process.env[key] = value;
        }
      }
    });
  }
} catch (e) {}

const express = require('express');
const rateLimit = require('express-rate-limit');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const path = require('path');
const fs = require('fs');
const https = require('https');
const db = require('./db');

// SQLite's `INSERT OR IGNORE` is not valid Postgres -- it is a syntax error at "OR". The portable
// spelling is `ON CONFLICT DO NOTHING`, left untargeted so it catches whichever constraint the row
// violates rather than naming an index whose name differs between the two schemas.
//
// Both statements were raw SQLite at six call sites, every one a stats-initialisation write. The
// registration site sits inside that route's try/catch, so on Postgres with any active season the
// player row was inserted and the request then returned 500 -- leaving an account that exists,
// has a usable password, and has no stats row, while telling the user registration failed.
const SQL_INIT_PLAYER_STATS = db.isPostgres
  ? 'INSERT INTO player_stats (player_id, season_id) VALUES (?, ?) ON CONFLICT DO NOTHING'
  : 'INSERT OR IGNORE INTO player_stats (player_id, season_id) VALUES (?, ?)';
// `notifications` diverged between the two schemas. SQLite has `id TEXT PRIMARY KEY` and the app
// generates 'notif_...'; Postgres has `id SERIAL PRIMARY KEY` plus a NOT NULL `type` column that
// nothing supplies. All eight call sites wrote the SQLite shape, so on Postgres every notification
// insert failed with `invalid input syntax for type integer: "notif_..."`. The welcome notification
// sits inside the registration route's try/catch, so it also turned a completed signup into a 500.
//
// The call sites keep their existing `[id, playerId, title, message]` shape; the id is dropped on
// Postgres, where the sequence assigns it.
const SQL_INSERT_NOTIFICATION = db.isPostgres
  ? "INSERT INTO notifications (player_id, type, title, message) VALUES (?, 'general', ?, ?)"
  : 'INSERT INTO notifications (id, player_id, title, message) VALUES (?, ?, ?, ?)';
const notificationParams = (params) => (db.isPostgres ? params.slice(1) : params);

const SQL_INIT_DECK_STATS = db.isPostgres
  ? 'INSERT INTO deck_stats (deck_id, season_id) VALUES (?, ?) ON CONFLICT DO NOTHING'
  : 'INSERT OR IGNORE INTO deck_stats (deck_id, season_id) VALUES (?, ?)';

// Three tables exist under the same name in both schemas with *different column names*, which
// `db.js`'s placeholder translation cannot help with -- it rewrites `?` to `$n` and appends
// RETURNING, it does not rename columns. Each of these failed with `column "..." does not exist` on
// Postgres, so the feature was dead there while passing every SQLite test.
//
// `follows`: the person being followed is `following_id` on Postgres, `followed_id` on SQLite. All
// four call sites -- the existence check, the unfollow delete, the insert and the read-back -- used
// the SQLite name, so following someone, unfollowing, and even asking "am I following them?"
// returned 500 on Postgres.
const FOLLOWED_COLUMN = db.isPostgres ? 'following_id' : 'followed_id';

// `scryfall_cards`: keyed by `id` on Postgres (the Scryfall UUID is the primary key), while SQLite
// keys by `card_name` and carries the UUID in a `scryfall_id` column. Reads that select the UUID
// have to pick the right name.
const SCRYFALL_ID_COLUMN = db.isPostgres ? 'id' : 'scryfall_id';

// `collection_cards`: the foil flag is `foil` on Postgres and `is_foil` on SQLite, and the
// uniqueness that makes the add-a-card route an upsert is a plain column tuple on SQLite but an
// *expression* index on Postgres -- `(collection_id, lower(card_name), COALESCE(scryfall_id, ''),
// foil, condition, language)`. A Postgres ON CONFLICT target must restate those expressions exactly
// or the statement is rejected outright, so this cannot be a column rename alone.
const SQL_UPSERT_COLLECTION_CARD = db.isPostgres
  ? `INSERT INTO collection_cards (collection_id, card_name, scryfall_id, quantity, foil, is_for_trade, condition, language, purchase_price)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (collection_id, lower(card_name), COALESCE(scryfall_id, ''), foil, condition, language)
     DO UPDATE SET quantity = collection_cards.quantity + EXCLUDED.quantity`
  : `INSERT INTO collection_cards (collection_id, card_name, scryfall_id, quantity, is_foil, is_for_trade, condition, language, purchase_price)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(collection_id, card_name, scryfall_id, is_foil, condition, language)
     DO UPDATE SET quantity = quantity + EXCLUDED.quantity`;

// The recovery restore path writes an archived row back. The archive was made with `SELECT *`, so a
// payload written under one dialect carries that dialect's column names -- and a collection deleted
// on SQLite may well be restored after a Postgres cutover. Hence both spellings are read on the way
// in, and only the local one is written on the way out.
const SQL_RESTORE_COLLECTION_CARD = db.isPostgres
  ? `INSERT INTO collection_cards
     (collection_id, card_name, scryfall_id, quantity, foil, is_for_trade, condition, language, purchase_price, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  : `INSERT INTO collection_cards
     (collection_id, card_name, scryfall_id, quantity, is_foil, is_for_trade, condition, language, purchase_price, added_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

// The league writes below are `INSERT OR REPLACE`, which is SQLite-only -- a syntax error at "OR" on
// Postgres, so checking in and every standings rebuild failed there.
//
// The overnight audit recorded all nine remaining `INSERT OR REPLACE` sites as needing "a unique
// constraint the production schema does not have". That is true of the price-cache and Scryfall ones;
// it is NOT true of these four, and the constraints were checked rather than assumed:
//
//   active_roster   PRIMARY KEY (player_id)
//   player_stats    UNIQUE (player_id, season_id) WHERE season_id IS NOT NULL   -- migration 0009
//   deck_stats      UNIQUE (deck_id, season_id)   WHERE season_id IS NOT NULL   -- migration 0009
//
// Note the semantic difference these carry. SQLite's REPLACE *deletes and reinserts*, so columns the
// statement does not name revert to their defaults; `ON CONFLICT DO UPDATE` leaves them alone. Only
// `active_roster.checked_in_at` is affected, and re-checking in should refresh it, so it is set
// explicitly -- matching SQLite rather than quietly diverging.
const SQL_ROSTER_CHECKIN = db.isPostgres
  ? `INSERT INTO active_roster (player_id, deck_id, checked_in) VALUES (?, ?, 1)
     ON CONFLICT (player_id)
     DO UPDATE SET deck_id = EXCLUDED.deck_id, checked_in = EXCLUDED.checked_in,
                   checked_in_at = CURRENT_TIMESTAMP`
  : 'INSERT OR REPLACE INTO active_roster (player_id, deck_id, checked_in) VALUES (?, ?, 1)';

// The two stats rebuilds always pass a non-null season id, so they always fall inside the
// `WHERE season_id IS NOT NULL` half of 0009's split. Postgres will only infer a *partial* unique
// index if the statement restates its predicate: without the `WHERE` clause the same statement is
// rejected with "there is no unique or exclusion constraint matching the ON CONFLICT
// specification", so the predicate is load-bearing, not decoration.
const SQL_REBUILD_PLAYER_STATS = db.isPostgres
  ? `INSERT INTO player_stats (player_id, season_id, total_points, total_kills, total_wins, total_matches)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (player_id, season_id) WHERE season_id IS NOT NULL
     DO UPDATE SET total_points = EXCLUDED.total_points, total_kills = EXCLUDED.total_kills,
                   total_wins = EXCLUDED.total_wins, total_matches = EXCLUDED.total_matches`
  : `INSERT OR REPLACE INTO player_stats (player_id, season_id, total_points, total_kills, total_wins, total_matches)
     VALUES (?, ?, ?, ?, ?, ?)`;
// The two cache tables, the last of the SQLite-only writes bar `password_resets`.
//
// `card_price_cache` had no unique key on Postgres at all, which is why `INSERT OR REPLACE` had
// nothing to upsert against. Migration 0013 deduplicates it and adds `UNIQUE (LOWER(card_name))` --
// the expression every reader already joins on. Note the conflict target has to restate the
// expression, not name the column.
const SQL_CACHE_CARD_PRICE = db.isPostgres
  ? `INSERT INTO card_price_cache (card_name, price, cached_at) VALUES (?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT (LOWER(card_name))
     DO UPDATE SET price = EXCLUDED.price, cached_at = CURRENT_TIMESTAMP`
  : 'INSERT OR REPLACE INTO card_price_cache (card_name, price, last_updated) VALUES (?, ?, CURRENT_TIMESTAMP)';

// `scryfall_cards` needed no new index: on Postgres the Scryfall UUID *is* the primary key, which is
// the target `scryfallService.js`'s own bulk upsert already uses. This statement is deliberately the
// same shape as that one -- same key, same "refresh everything but the key" conflict clause -- so the
// two writers cannot disagree about what a row means.
//
// The column lists differ by more than a name. Postgres requires `id` and `name`, which the SQLite
// table does not have at all, and carries the display name in BOTH `name` and `card_name`. So the
// parameters are reordered rather than reused, below.
const SQL_CACHE_SCRYFALL_CARD = db.isPostgres
  ? `INSERT INTO scryfall_cards
       (id, name, card_name, price, type_line, oracle_text, mana_cost, cmc, colors, rarity, last_updated)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
     ON CONFLICT (id) DO UPDATE SET
       name = EXCLUDED.name, card_name = EXCLUDED.card_name, price = EXCLUDED.price,
       type_line = EXCLUDED.type_line, oracle_text = EXCLUDED.oracle_text,
       mana_cost = EXCLUDED.mana_cost, cmc = EXCLUDED.cmc, colors = EXCLUDED.colors,
       rarity = EXCLUDED.rarity, last_updated = CURRENT_TIMESTAMP`
  : `INSERT OR REPLACE INTO scryfall_cards
       (card_name, price, scryfall_id, type_line, oracle_text, mana_cost, cmc, colors, rarity, last_updated)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`;

/**
 * Call sites keep the SQLite parameter order -- [name, price, scryfallId, typeLine, oracleText,
 * manaCost, cmc, colors, rarity] -- and this reshapes it for Postgres, where `id` leads and the name
 * is written twice.
 *
 * Returns null when there is no Scryfall UUID. On SQLite that was harmless: `card_name` is the key
 * and `scryfall_id` is nullable. On Postgres `id` is the primary key and NOT NULL, so a nameless-UUID
 * row cannot exist -- the write has to be skipped rather than attempted, or it raises inside a caller
 * whose catch would hide it.
 */
function scryfallCacheParams(p) {
  if (!db.isPostgres) return p;
  const [name, price, scryfallId, typeLine, oracleText, manaCost, cmc, colors, rarity] = p;
  if (!scryfallId) return null;
  return [scryfallId, name, name, price, typeLine, oracleText, manaCost, cmc, colors, rarity];
}

const SQL_REBUILD_DECK_STATS = db.isPostgres
  ? `INSERT INTO deck_stats (deck_id, season_id, total_points, total_kills, total_wins, total_matches)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (deck_id, season_id) WHERE season_id IS NOT NULL
     DO UPDATE SET total_points = EXCLUDED.total_points, total_kills = EXCLUDED.total_kills,
                   total_wins = EXCLUDED.total_wins, total_matches = EXCLUDED.total_matches`
  : `INSERT OR REPLACE INTO deck_stats (deck_id, season_id, total_points, total_kills, total_wins, total_matches)
     VALUES (?, ?, ?, ?, ?, ?)`;
const mtgjsonService = require('./mtgjsonService');
const {
  createPreferenceProfile,
  parseRecommendationCursor,
  formatRecommendationCursor,
  nextRecommendationCursor,
  scoreRecommendations,
  summarizeProfile,
} = require('./execution/recommendation_engine');

// Global Error Handlers to prevent Node process from crashing due to unexpected promise rejections/uncaught errors
process.on('unhandledRejection', (reason, promise) => {
  console.error('CRITICAL: Unhandled Rejection at:', promise, 'reason:', reason);
});
process.on('uncaughtException', (error) => {
  console.error('CRITICAL: Uncaught Exception thrown:', error);
});

const http = require('http');
const { Server } = require('socket.io');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { z } = require('zod');

const app = express();
const server = http.createServer(app);
// Restrict Socket.IO to known origins in production (env-driven allowlist); wildcard is
// only used when no allowlist is configured (local dev).
const SOCKET_ALLOWED_ORIGINS = (process.env.SOCKET_ALLOWED_ORIGINS || process.env.PUBLIC_ORIGIN || '')
  .split(',').map(o => o.trim()).filter(Boolean);
const io = new Server(server, {
  cors: { origin: SOCKET_ALLOWED_ORIGINS.length ? SOCKET_ALLOWED_ORIGINS : '*' }
});

// Real-Time Socket.IO Multiplayer & Arena Sync Engine
// Lobby pods, join codes, public lobby list, and in-game state relay
// live in multiplayer.js (legacy join-room / arena-* events included).
require('./multiplayer').attach(io);

// Gemini AI Rules Advisor Setup
const geminiApiKey = process.env.GEMINI_API_KEY;
let genAI = null;
if (geminiApiKey) {
  try {
    genAI = new GoogleGenerativeAI(geminiApiKey);
    console.log('Gemini AI Engine initialized successfully for MTG Rules Advisor.');
  } catch (err) {
    console.warn('Failed to initialize Gemini AI:', err.message);
  }
} else {
  console.log('Gemini AI Engine: Set GEMINI_API_KEY in .env to enable real-time LLM interaction reasoning.');
}

const PORT = process.env.PORT || 3000;

const badWords = ['fuck', 'shit', 'asshole', 'bitch', 'crap', 'dick', 'pussy', 'bastard', 'cunt', 'nigger', 'faggot'];
function isProfane(text) {
  if (!text) return false;
  const normalized = text.toLowerCase().replace(/[^a-z0-9]/g, '');
  return badWords.some(w => normalized.includes(w));
}

// Minimum password policy. Returns an error string if the password is too weak, else null.
// Was `length >= 8` and nothing else, so `password` and `12345678` were both accepted. The real policy
// carries the blocklist NIST SP 800-63B requires, and deliberately no composition rules, which it
// discourages. Shared in behaviour with apps/api and held to it by test/account-tokens-parity.test.js.
const { passwordPolicyError } = require('./passwordPolicy');

// Baseline security headers (defense-in-depth; Caddy also sets these for the domain, but
// this also covers the direct-IP path). Kept conservative so nothing legitimate breaks.
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Middleware
// Stripe webhook needs the RAW body for signature verification — mount raw for that exact path
// BEFORE express.json so the JSON parser does not consume it. (flag-dark; see billing.js)
app.use('/api/billing/webhook', express.raw({ type: 'application/json' }));

app.use(express.json({ limit: '20mb' }));

app.use(express.urlencoded({ extended: true }));

// Premium billing routes + gate. Inert unless PREMIUM_GATING=on AND Stripe keys are present;
// the gate is a pass-through while dark, so this changes nothing user-facing until enabled.
const billing = require('./billing');
billing.registerRoutes(app, db);
const premiumGate = billing.requirePremium(db);

// Serve Grimore primary Web Suite
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: function (res, filePath) {
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    }
  }
}));

// Mount modern React SPA Suite under /react sub-route
const reactDistPath = path.join(__dirname, 'apps', 'web', 'dist');
const reactIndexPath = path.join(reactDistPath, 'index.html');

if (fs.existsSync(reactIndexPath)) {
  app.use('/react', express.static(reactDistPath, {
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html')) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      }
    }
  }));

  app.get('/react*', (req, res) => {
    res.sendFile(reactIndexPath);
  });
}

// Lightweight liveness/health endpoint — used by the docker-compose healthcheck and any
// external uptime monitor. Cheap, no DB access, always JSON.
const healthHandler = (req, res) => res.json({ status: 'ok', uptime: Math.round(process.uptime()) });
app.get('/health', healthHandler);
app.get('/api/health', healthHandler);

// Grimore Premium Arena Sandbox — dedicated route
app.get('/sandbox', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'sandbox.html'));
});

// Legal pages (1.0 drafts; placeholders filled in before launch).
app.get('/privacy', (req, res) => res.sendFile(path.join(__dirname, 'public', 'privacy.html')));
app.get('/terms', (req, res) => res.sendFile(path.join(__dirname, 'public', 'terms.html')));

const { createClient } = require('redis');
const { RedisStore } = require('connect-redis');

// Configure Redis Session Store if REDIS_URL is present
let sessionStore = undefined;
const redisUrl = process.env.REDIS_URL;
if (redisUrl) {
  try {
    const redisClient = createClient({ url: redisUrl });
    redisClient.connect().catch(err => console.error("Redis connection error:", err.message));
    sessionStore = new RedisStore({ client: redisClient });
    console.log('Connected to Redis for session storage & global caching.');
  } catch (e) {
    console.error('Failed to initialize Redis session store, falling back to memory store:', e.message);
  }
}

// Security Rate Limiters
const globalLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: 300, // max 300 requests per minute
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many requests, please slow down.' }
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20, // max 20 login/register attempts per 15 minutes
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many authentication attempts, please try again in 15 minutes.' }
});

const importLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: 60, // max 60 imports/suggestions requests per minute
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Deck import rate limit reached. Please wait a moment.' }
});

// Behind the single Caddy reverse proxy hop: trust exactly one proxy so req.ip resolves
// to the real client (via X-Forwarded-For) instead of the proxy's address. Without this,
// every client shares one rate-limit bucket and secure cookies won't be set correctly.
app.set('trust proxy', 1);

app.use(globalLimiter);
app.use('/api/auth', authLimiter);
app.use('/api/decks/import', importLimiter);

// Sessions setup
// SECURITY: the session secret must never be a hardcoded, source-committed value in
// production — anyone who reads the repo could forge signed session cookies. Require
// SESSION_SECRET in production (fail fast at boot); outside production, generate a
// random per-process secret so dev never relies on a shared committed string.
if (process.env.NODE_ENV === 'production' && !process.env.SESSION_SECRET) {
  console.error('FATAL: SESSION_SECRET must be set in production. Refusing to start.');
  process.exit(1);
}
const SESSION_SECRET = process.env.SESSION_SECRET || require('crypto').randomBytes(48).toString('hex');
app.use(session({
  store: sessionStore,
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    maxAge: 24 * 60 * 60 * 1000, // 24 hours
    httpOnly: true,              // not readable from JS (mitigates XSS cookie theft)
    sameSite: 'lax',             // CSRF hardening for cross-site requests
    secure: 'auto'               // send over HTTPS when the (trusted) proxy terminates TLS
  }
}));

/**
 * Session epoch enforcement.
 *
 * A password change or a reset moves `players.sessions_valid_from` forward. Without something that reads
 * it, that write does nothing: `req.session.regenerate()` only ever touches the session in hand, so a
 * session someone ELSE holds survives the victim's password change fully authenticated. That is the one
 * property a password reset exists to provide.
 *
 * Each session records the epoch it was issued under, and any request whose session predates the mark is
 * signed out, wherever it is and whoever holds it. Mounted here, straight after the session middleware
 * and before every route, so no route can be reached with a stale session.
 *
 * A session with no epoch at all predates this code. Those are refused rather than trusted: the
 * population is every session open at deploy time, the cost is one re-login, and trusting them would be
 * an indefinite bypass for exactly the sessions nobody can account for.
 *
 * Regenerate and not `destroy()`: express-session sets `req.session` to null after a destroy, and the
 * handlers here read `req.session.player` unguarded, so destroying would turn a stale-session request
 * into a 500 instead of an honest "not logged in".
 */
app.use(async (req, res, next) => {
  const player = req.session && req.session.player;
  if (!player || !player.id) return next();
  try {
    const row = await db.get("SELECT sessions_valid_from FROM players WHERE id = ?", [player.id]);
    // No such player: the account was deleted under a live session.
    const validFrom = row ? new Date(row.sessions_valid_from).getTime() : null;
    const epoch = req.session.epoch;
    if (!row || typeof epoch !== 'number' || (Number.isFinite(validFrom) && epoch < validFrom)) {
      return req.session.regenerate(() => next());
    }
    next();
  } catch (e) {
    // `sessions_valid_from` arrives with migration 0014. Before it has run the column does not exist, and
    // failing every authenticated request would take the whole app down on a database that is otherwise
    // fine -- so this one specific absence is tolerated and logged loudly. Any OTHER failure fails closed,
    // because passing the request through would make the check bypassable by anything that breaks it.
    if (/sessions_valid_from/.test(e.message) && /does not exist|no such column/i.test(e.message)) {
      if (!app.locals.warnedMissingEpochColumn) {
        app.locals.warnedMissingEpochColumn = true;
        console.warn(
          '[accounts] players.sessions_valid_from is missing, so a password change cannot sign out other ' +
            'sessions. Run migration 0014.'
        );
      }
      return next();
    }
    next(e);
  }
});

/*
  Gemini AI Rules & Interaction Reasoning Endpoint.

  **Mounted here, below the session middleware, and that position is the fix for a hang.** This
  block used to sit at line ~328 — above `app.use(session(...))`. Express only gives a route the
  middleware registered before it, so `req.session` was `undefined`, the handler's first line
  (`if (!req.session.player)`) threw a TypeError, and because the handler is `async` that became an
  unhandled rejection: Express 4 does not route those to an error handler, so **the request never
  received a response at all**. A player asking the rules advisor a question waited for their own
  browser to give up, and two of the fourteen suites in `execution/` had been reporting it as
  "timed out" for as long as anybody has run them (D354).

  Keep it below `app.use(session(...))` and below the session-epoch middleware. That middleware's
  own docblock says it is mounted "before every route, so no route can be reached with a stale
  session" — which was not true of this one, and is now.
*/
const aiAdvisorQuerySchema = z.object({
  query: z.string().min(1).max(1000),
  boardState: z.string().optional()
});

/*
  Tight per-client limiter for the paid Gemini endpoint so an anonymous caller can't run up API
  spend.

  It used to sit far above here, with a comment explaining that it was "defined here (before the
  route that uses it) to avoid a temporal dead zone — the route is registered above where the other
  rate limiters are declared". That workaround was treating the symptom: the route being registered
  up there is the actual problem, and it is fixed by moving the route rather than the limiter
  (D354). Both now live below the session middleware, where a route that requires a login belongs.
*/
const aiLimiter = rateLimit({
  windowMs: 1 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'AI advisor rate limit reached. Please wait a moment.' }
});

app.post('/api/sandbox/ai-advisor', aiLimiter, premiumGate, async (req, res) => {
  // Require a logged-in session — this endpoint drives billable Gemini calls.
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  const parseResult = aiAdvisorQuerySchema.safeParse(req.body);
  if (!parseResult.success) {
    return res.status(400).json({ error: 'Invalid input parameters.', details: parseResult.error.format() });
  }

  const { query, boardState } = parseResult.data;

  const hasValidApiKey = process.env.GEMINI_API_KEY && 
                         !process.env.GEMINI_API_KEY.includes('your_') && 
                         !process.env.GEMINI_API_KEY.includes('placeholder') &&
                         process.env.GEMINI_API_KEY.trim().length > 15;

  if (!genAI || !hasValidApiKey) {
    return res.json({
      answer: `Grim Rules Advisor (Heuristic Mode): Rule check for query "${query}". Priority and state-based action checks resolved. [CR 704.5 / MTR 4.1]`,
      mode: "heuristic",
      ruleCitation: "CR 704.5"
    });
  }

  try {
    const model = genAI.getGenerativeModel({ model: 'gemini-flash-latest' });
    const prompt = `You are Grim — the official Grimore MTG Arena Rules Advisor and L3 Certified MTG Head Judge.
STRICT PRECISION DIRECTIVE: You must provide 100% accurate, bulletproof Magic: the Gathering rulings with zero hallucinations.
MANDATORY DUAL-SOURCE CITATIONS: You must ALWAYS cite applicable official sources:
1. Mechanical Rules: Exact Comprehensive Rules section number (e.g., CR 603.6a, CR 613.1d, CR 704.5k).
2. Tournament Policy / Infractions: Exact Infraction Procedure Guide (IPG) or Magic Tournament Rules (MTR) section number (e.g., IPG 2.3, IPG 3.5, MTR 4.1).

Format your response cleanly for fast in-game reading:
- Direct, authoritative ruling first.
- Exact dual citations formatted as [CR X.Y / IPG A.B].
- Step-by-step mechanical/policy breakdown (under 3 sentences).

User Query: "${query}"
${boardState ? `Current Board Context: ${boardState}` : ''}`;

    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('AI Rules Advisor request timeout')), 1500)
    );
    const result = await Promise.race([model.generateContent(prompt), timeoutPromise]);
    const responseText = result.response.text();

    return res.json({
      answer: responseText,
      mode: "ai-active",
      model: "gemini-flash-latest"
    });

  } catch (err) {
    console.warn("Gemini AI API Fallback:", err.message);
    return res.json({
      answer: `Grim Rules Advisor (Heuristic Mode): Analysis for query "${query}". Priority and state-based action checks resolved. [CR 704.5 / MTR 4.1]`,
      mode: "heuristic-fallback",
      ruleCitation: "CR 704.5"
    });
  }
});

const scryfallService = require('./scryfallService');
// Token discipline and mail transport, shared in behaviour with apps/api and held to it by
// test/account-tokens-parity.test.js. See the header of accountTokens.js for why there are two copies.
const accountTokens = require('./accountTokens');
const { createMailer } = require('./mailer');
const mailer = createMailer();

async function sanitizeDeckCardsScryfallIds() {
  try {
    const rows = await db.query(
      `SELECT dc.deck_id, dc.card_name, dc.scryfall_id, sc.${SCRYFALL_ID_COLUMN} as real_scryfall_id
       FROM deck_cards dc
       JOIN scryfall_cards sc ON LOWER(dc.card_name) = LOWER(sc.card_name)
       WHERE dc.scryfall_id IS NOT NULL AND dc.scryfall_id != sc.${SCRYFALL_ID_COLUMN}`
    );
    for (const r of rows) {
      if (r.real_scryfall_id) {
        console.log(`[DB Sanitize] Corrected ${r.card_name} scryfall_id in deck ${r.deck_id} -> ${r.real_scryfall_id}`);
        await db.run("UPDATE deck_cards SET scryfall_id = ? WHERE deck_id = ? AND card_name = ?", [r.real_scryfall_id, r.deck_id, r.card_name]);
      }
    }
  } catch(e) {
    console.error("[DB Sanitize] Error sanitizing deck_cards scryfall_ids:", e.message);
  }
}

// Initialize database
db.initDb().then(async () => {
  console.log("Database initialized successfully.");
  await splitSwipeVotesFromArtVotes();
  // Check and run initial Scryfall bulk cards synchronization
  await scryfallService.downloadAndImportScryfallBulk();
  scryfallService.setupDailySync();
  await sanitizeDeckCardsScryfallIds();
  // The last line of the boot chain. "Database initialized successfully" above is logged before the
  // bulk sync and the sanitizer run, so it does not mean the server has finished starting -- this
  // does. Anything that needs to know the startup tasks are done (an operator reading logs, a test
  // asserting the sanitizer ran) should key off this.
  console.log("Startup tasks complete.");
}).catch(err => {
  console.error("Database initialization failed:", err);
});

/**
 * Card swipes used to be stored as art votes, which made community art rankings
 * measure card popularity and let aesthetic judgements masquerade as gameplay
 * taste. Move those rows to card_swipes and drop them from the art totals.
 *
 * Guarded by schema_migrations: without it a later, genuine art vote on a card
 * the player once swiped would be swept up on a subsequent boot.
 */
async function splitSwipeVotesFromArtVotes() {
  const MIGRATION = "2026-08-split-swipe-votes-from-art-votes";
  try {
    const done = await db.get("SELECT name FROM schema_migrations WHERE name = ?", [MIGRATION]);
    if (done) return;

    // A vote is swipe-sourced when the player swiped that card and never
    // rated that specific printing in the art gallery.
    const swipeSourced = await db.query(
      `SELECT DISTINCT v.player_id, v.scryfall_id, v.card_name, v.vote, v.updated_at
       FROM card_art_votes v
       JOIN preference_events e
         ON e.player_id = v.player_id
        AND e.entity_type = 'card'
        AND LOWER(e.entity_key) = LOWER(v.card_name)
        AND e.source LIKE '%_swipe'
       WHERE NOT EXISTS (
         SELECT 1 FROM preference_events g
         WHERE g.player_id = v.player_id
           AND g.entity_type = 'printing'
           AND g.entity_key = v.scryfall_id
           AND g.source = 'art_gallery'
       )`
    );

    for (const row of swipeSourced) {
      await db.run(
        `INSERT INTO card_swipes (player_id, card_key, card_name, scryfall_id, context_key, vote, updated_at)
         VALUES (?, ?, ?, ?, 'explore', ?, ?)
         ON CONFLICT(player_id, card_key, context_key) DO NOTHING`,
        [row.player_id, String(row.card_name).toLocaleLowerCase("en-US"), row.card_name, row.scryfall_id, row.vote, row.updated_at]
      );
      await db.run(
        "DELETE FROM card_art_votes WHERE player_id = ? AND scryfall_id = ?",
        [row.player_id, row.scryfall_id]
      );
    }

    await db.run("INSERT INTO schema_migrations (name) VALUES (?)", [MIGRATION]);
    console.log(`Split ${swipeSourced.length} swipe-sourced rows out of card_art_votes.`);
  } catch (error) {
    console.error("Failed to split swipe votes from art votes:", error);
  }
}

// Helper for https requests (fetching Scryfall / Moxfield API) with a global rate-limiting queue
let scryfallQueue = Promise.resolve();

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    scryfallQueue = scryfallQueue
      .catch(() => {}) // Clean the state from previous errors so the queue chain continues normally
      .then(() => new Promise(r => setTimeout(r, 130)))
      .then(() => {
        return new Promise((resolveFetch, rejectFetch) => {
          https.get(url, {
            headers: {
              'User-Agent': 'Grimore/1.0',
              'Accept': 'application/json'
            }
          }, (res) => {
            let data = '';
            res.on('data', (chunk) => { data += chunk; });
            res.on('end', () => {
              try {
                if (res.statusCode >= 400) {
                  rejectFetch(new Error(`HTTP Error ${res.statusCode}: ${data}`));
                } else {
                  resolveFetch(JSON.parse(data));
                }
              } catch (e) {
                rejectFetch(e);
              }
            });
          }).on('error', rejectFetch);
        });
      })
      .then(
        (data) => { resolve(data); },
        (err) => { reject(err); }
      );
  });
}

// Lightweight JSON GET that supports custom headers (e.g. Bearer auth) and does NOT
// route through the Scryfall rate-limit queue. Used for Google token verification.
function httpsGetJson(url, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    // Auth depends on this (Google tokeninfo/userinfo). Without a timeout, a hung upstream
    // would leave the login request pending forever and pile up sockets. Fail fast at 8s.
    const req = https.get(url, {
      headers: Object.assign({ 'Accept': 'application/json' }, extraHeaders),
      timeout: 8000
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          if (res.statusCode >= 400) {
            reject(new Error(`HTTP Error ${res.statusCode}: ${data}`));
          } else {
            resolve(JSON.parse(data));
          }
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on('timeout', () => { req.destroy(new Error('Request timed out')); });
    req.on('error', reject);
  });
}

function getLowestUsdPrice(prices) {
  const values = [prices?.usd, prices?.usd_foil, prices?.usd_etched]
    .filter(value => value !== null && value !== undefined && value !== '')
    .map(value => Number.parseFloat(value))
    .filter(Number.isFinite);

  return values.length > 0 ? Math.min(...values) : null;
}

function normalizeArtistKey(artist) {
  return String(artist || "").normalize("NFKC").trim().toLocaleLowerCase("en-US");
}

async function getFollowedArtistMap(playerId) {
  if (!playerId) return new Map();
  const rows = await db.query(
    "SELECT artist_key, artist_name FROM artist_follows WHERE player_id = ? ORDER BY LOWER(artist_name) ASC",
    [playerId]
  );
  return new Map(rows.map(row => [row.artist_key, row.artist_name]));
}

async function applyFollowedArtistPreferences(cards, playerId) {
  if (!playerId || cards.length === 0) return cards;
  const followedArtists = await getFollowedArtistMap(playerId);
  if (followedArtists.size === 0) return cards;

  const cardNames = [...new Set(cards.map(card => card.name))];
  const namePlaceholders = cardNames.map(() => "?").join(",");
  const artistKeys = [...followedArtists.keys()];
  const artistPlaceholders = artistKeys.map(() => "?").join(",");
  const preferredRows = await db.query(
    `SELECT card_name, scryfall_id, artist_name, image_uri, set_name
     FROM followed_artist_printings
     WHERE card_name IN (${namePlaceholders})
       AND artist_key IN (${artistPlaceholders})
     ORDER BY updated_at DESC`,
    [...cardNames, ...artistKeys]
  );
  const preferredByName = new Map();
  preferredRows.forEach(row => {
    const key = row.card_name.toLocaleLowerCase("en-US");
    if (!preferredByName.has(key)) preferredByName.set(key, row);
  });

  return cards.map(card => {
    const preferred = preferredByName.get(card.name.toLocaleLowerCase("en-US"));
    if (!preferred) return card;
    return {
      ...card,
      scryfallId: preferred.scryfall_id,
      image_uri: preferred.image_uri,
      artist: preferred.artist_name,
      artistFollowed: true,
      preferredArt: true,
      set_name: preferred.set_name
    };
  });
}

const recommendationCandidateCache = {
  cards: [],
  communityCounts: {},
  updatedAt: 0,
};
const scryfallRecommendationCache = new Map();

async function safePreferenceQuery(sql, params = []) {
  try {
    return await db.query(sql, params);
  } catch (error) {
    console.warn("[Recommendations] Optional signal query skipped:", error.message);
    return [];
  }
}

function parsePreferenceContext(value) {
  if (!value) return {};
  if (typeof value === "object") return value;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (_error) {
    return {};
  }
}

function sanitizePreferenceContext(value = {}) {
  const allowed = {
    cardName: typeof value.cardName === "string" ? value.cardName.slice(0, 250) : undefined,
    scryfallId: typeof value.scryfallId === "string" ? value.scryfallId.slice(0, 64) : undefined,
    artist: typeof value.artist === "string" ? value.artist.slice(0, 160) : undefined,
    typeLine: typeof value.typeLine === "string" ? value.typeLine.slice(0, 300) : undefined,
    oracleText: typeof value.oracleText === "string" ? value.oracleText.slice(0, 4000) : undefined,
    colors: Array.isArray(value.colors) ? value.colors.slice(0, 5) : undefined,
    cmc: Number.isFinite(Number(value.cmc)) ? Number(value.cmc) : undefined,
    price: Number.isFinite(Number(value.price)) ? Number(value.price) : undefined,
    query: typeof value.query === "string" ? value.query.slice(0, 500) : undefined,
    targetDeckId: typeof value.targetDeckId === "string" ? value.targetDeckId.slice(0, 100) : undefined,
  };
  return Object.fromEntries(Object.entries(allowed).filter(([, item]) => item !== undefined));
}

async function recordPreferenceEvent(playerId, {
  eventType,
  entityType,
  entityKey,
  source = "app",
  signal = 0,
  context = {},
}) {
  if (!playerId || !eventType || !entityType || !entityKey) return;
  const cleanEventType = String(eventType).normalize("NFKC").trim().slice(0, 60);
  const cleanEntityType = String(entityType).normalize("NFKC").trim().slice(0, 40);
  const cleanEntityKey = String(entityKey).normalize("NFKC").trim().slice(0, 500);
  const cleanSource = String(source || "app").normalize("NFKC").trim().slice(0, 80);
  if (!cleanEventType || !cleanEntityType || !cleanEntityKey || !cleanSource) return;

  await db.run(
    `INSERT INTO preference_events
     (player_id, event_type, entity_type, entity_key, source, signal, context_json, occurrences, created_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
     ON CONFLICT(player_id, entity_type, entity_key, source) DO UPDATE SET
       event_type = excluded.event_type,
       signal = excluded.signal,
       context_json = excluded.context_json,
       occurrences = preference_events.occurrences + 1,
       last_seen_at = CURRENT_TIMESTAMP`,
    [
      playerId,
      cleanEventType,
      cleanEntityType,
      cleanEntityKey,
      cleanSource,
      Math.max(-5, Math.min(5, Number(signal) || 0)),
      JSON.stringify(sanitizePreferenceContext(context)),
    ]
  );
}

function recencyMultiplier(value, halfLifeDays = 180) {
  const timestamp = new Date(value || 0).getTime();
  if (!Number.isFinite(timestamp) || timestamp <= 0) return 1;
  const ageDays = Math.max(0, (Date.now() - timestamp) / 86400000);
  return Math.pow(0.5, ageDays / halfLifeDays);
}

function recommendationCardFromRow(row = {}) {
  let colors = row.colors || row.color_identity || [];
  if (typeof colors === "string") {
    try {
      colors = JSON.parse(colors);
    } catch (_error) {
      colors = colors.split("").filter(color => "WUBRG".includes(color.toUpperCase()));
    }
  }
  let legalities = row.legalities || {};
  if (typeof legalities === "string") {
    try {
      legalities = JSON.parse(legalities);
    } catch (_error) {
      legalities = {};
    }
  }
  const scryfallId = row.scryfall_id || row.scryfallId || row.id || null;
  return {
    name: row.card_name || row.name || "",
    card_name: row.card_name || row.name || "",
    scryfallId,
    scryfall_id: scryfallId,
    type_line: row.type_line || "",
    oracle_text: row.oracle_text || "",
    mana_cost: row.mana_cost || "",
    cmc: Number(row.cmc || 0),
    colors: Array.isArray(colors) ? colors : [],
    price: row.cached_price !== null && row.cached_price !== undefined
      ? Number(row.cached_price)
      : Number(row.price || row.cheapest_card_price || 0.15),
    rarity: row.rarity || "common",
    artist: row.artist || row.artist_name || "",
    artistFollowed: Boolean(row.artistFollowed),
    image_uri: row.image_uri || (scryfallId
      ? `https://cards.scryfall.io/normal/front/${scryfallId[0]}/${scryfallId[1]}/${scryfallId}.jpg`
      : ""),
    set_name: row.set_name || "",
    legalities: legalities && typeof legalities === "object" ? legalities : {},
    custom_tag: row.custom_tag || "",
    deck_tags: row.deck_tags || row.custom_tags || "",
  };
}

async function loadLocalRecommendationCandidates() {
  const cacheAge = Date.now() - recommendationCandidateCache.updatedAt;
  if (recommendationCandidateCache.cards.length > 0 && cacheAge < 30 * 60 * 1000) {
    return recommendationCandidateCache.cards;
  }

  let rows = await safePreferenceQuery(
    `SELECT sc.card_name, sc.scryfall_id, sc.type_line, sc.oracle_text,
            sc.mana_cost, sc.cmc, sc.colors, sc.price, sc.rarity,
            COALESCE(pc.price, sc.price, 0.15) AS cached_price
     FROM scryfall_cards sc
     LEFT JOIN card_price_cache pc ON LOWER(pc.card_name) = LOWER(sc.card_name)`
  );

  if (rows.length === 0) {
    rows = await safePreferenceQuery(
      `SELECT sc.name AS card_name, sc.id AS scryfall_id, sc.type_line, sc.oracle_text,
              sc.mana_cost, sc.cmc, COALESCE(sc.color_identity, sc.colors) AS colors,
              sc.price, sc.rarity, sc.image_uri,
              COALESCE(pc.price, sc.price, 0.15) AS cached_price
       FROM scryfall_cards sc
       LEFT JOIN card_price_cache pc ON LOWER(pc.card_name) = LOWER(sc.name)`
    );
  }

  const uniqueCards = new Map();
  rows.map(recommendationCardFromRow).forEach(card => {
    const key = card.name.toLocaleLowerCase("en-US");
    if (!key) return;
    const existing = uniqueCards.get(key);
    if (!existing || card.price < existing.price) uniqueCards.set(key, card);
  });
  recommendationCandidateCache.cards = [...uniqueCards.values()];
  recommendationCandidateCache.updatedAt = Date.now();
  return recommendationCandidateCache.cards;
}

async function loadCommunityCardCounts() {
  const cacheAge = Date.now() - recommendationCandidateCache.updatedAt;
  if (Object.keys(recommendationCandidateCache.communityCounts).length > 0 && cacheAge < 10 * 60 * 1000) {
    return recommendationCandidateCache.communityCounts;
  }
  const rows = await safePreferenceQuery(
    `SELECT LOWER(dc.card_name) AS card_key, COUNT(DISTINCT dc.deck_id) AS deck_count
     FROM deck_cards dc
     JOIN decks d ON d.id = dc.deck_id
     WHERE COALESCE(d.is_public, 0) = 1
     GROUP BY LOWER(dc.card_name)`
  );
  recommendationCandidateCache.communityCounts = Object.fromEntries(
    rows.map(row => [row.card_key, Number(row.deck_count || 0)])
  );
  return recommendationCandidateCache.communityCounts;
}

async function loadScryfallColdStartCards(limit = 48) {
  try {
    const url = "https://api.scryfall.com/cards/search?q=game%3Apaper+-type%3Abasic+-is%3Afunny+-is%3Atoken&order=edhrec&unique=cards";
    const result = await fetchJson(url);
    return (result.data || [])
      .filter(isRealCard)
      .slice(0, limit)
      .map(card => recommendationCardFromRow({
        card_name: card.name,
        scryfall_id: card.id,
        type_line: card.type_line,
        oracle_text: card.oracle_text || card.card_faces?.map(face => face.oracle_text).filter(Boolean).join("\n") || "",
        mana_cost: card.mana_cost,
        cmc: card.cmc,
        colors: card.color_identity || card.colors,
        price: getLowestUsdPrice(card.prices) ?? 0.15,
        rarity: card.rarity,
        artist: card.artist || card.card_faces?.map(face => face.artist).find(Boolean),
        image_uri: card.image_uris?.normal || card.card_faces?.[0]?.image_uris?.normal,
        set_name: card.set_name,
      }));
  } catch (error) {
    console.warn("[Recommendations] Scryfall cold-start fallback unavailable:", error.message);
    return [];
  }
}

async function loadScryfallRecommendationCandidates(profile, targetDeckId = "", limit = 240, cursor = { page: 1 }) {
  const page = Math.max(1, Number(cursor.page) || 1);
  const allowedFormats = new Set([
    "commander", "brawl", "standard", "pioneer", "modern",
    "legacy", "vintage", "pauper",
  ]);
  let deckContexts = targetDeckId
    ? profile.decks.filter(deck => deck.id === targetDeckId)
    : profile.decks.slice().sort((a, b) => b.cardCount - a.cardCount);
  if (deckContexts.length === 0) deckContexts = [{ format: "", colors: [] }];

  const uniqueContexts = new Map();
  deckContexts.forEach(deck => {
    const format = allowedFormats.has(deck.format) ? deck.format : "";
    const colors = [...(deck.colors || [])].sort();
    const key = `${format}:${colors.join("")}`;
    if (!uniqueContexts.has(key)) uniqueContexts.set(key, { format, colors });
  });

  const candidateSets = [];
  let hasMore = false;
  for (const context of [...uniqueContexts.values()].slice(0, 4)) {
    const queryParts = ["game:paper", "-type:basic", "-is:funny", "-is:token"];
    if (context.format) queryParts.push(`format:${context.format}`);
    if (context.format === "commander" && context.colors.length > 0) {
      queryParts.push(`id<=${context.colors.join("").toLocaleLowerCase("en-US")}`);
    }
    const query = queryParts.join(" ");
    const cacheKey = `${query.toLocaleLowerCase("en-US")}:page:${page}`;
    const cached = scryfallRecommendationCache.get(cacheKey);
    if (cached && Date.now() - cached.updatedAt < 30 * 60 * 1000) {
      candidateSets.push(cached.cards);
      hasMore = hasMore || cached.hasMore;
      continue;
    }

    try {
      const url = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(query)}&order=edhrec&unique=cards&page=${page}`;
      const result = await fetchJson(url);
      const cards = (result.data || []).filter(isRealCard).map(card => recommendationCardFromRow({
        card_name: card.name,
        scryfall_id: card.id,
        type_line: card.type_line,
        oracle_text: card.oracle_text || card.card_faces?.map(face => face.oracle_text).filter(Boolean).join("\n") || "",
        mana_cost: card.mana_cost,
        cmc: card.cmc,
        colors: card.color_identity || card.colors,
        price: getLowestUsdPrice(card.prices) ?? 0.15,
        rarity: card.rarity,
        artist: card.artist || card.card_faces?.map(face => face.artist).find(Boolean),
        image_uri: card.image_uris?.normal || card.card_faces?.[0]?.image_uris?.normal,
        set_name: card.set_name,
        legalities: card.legalities,
      }));
      const pageHasMore = Boolean(result.has_more);
      scryfallRecommendationCache.set(cacheKey, { cards, hasMore: pageHasMore, updatedAt: Date.now() });
      candidateSets.push(cards);
      hasMore = hasMore || pageHasMore;
    } catch (error) {
      console.warn(`[Recommendations] Legal Scryfall pool unavailable for ${query}:`, error.message);
    }
  }

  const uniqueCards = new Map();
  candidateSets.flat().forEach(card => {
    const key = card.name.toLocaleLowerCase("en-US");
    if (!uniqueCards.has(key)) uniqueCards.set(key, card);
  });
  return {
    cards: [...uniqueCards.values()].slice(0, Math.max(limit, 48)),
    hasMore,
  };
}

async function loadUserPreferenceSignals(playerId) {
  const scryfallNameColumn = db.isPostgres ? "sc.name" : "sc.card_name";
  const scryfallIdColumn = db.isPostgres ? "sc.id" : "sc.scryfall_id";
  const [
    deckRows,
    voteRows,
    swipeRows,
    collectionRows,
    wishlistRows,
    likedDeckRows,
    eventRows,
    artistRows,
    followedPrintingRows,
  ] = await Promise.all([
    safePreferenceQuery(
      `SELECT d.id AS deck_id, d.deck_name, d.format, d.custom_tags AS deck_tags,
              d.cloned_from_deck_id,
              dc.card_name, dc.quantity, COALESCE(dc.scryfall_id, ${scryfallIdColumn}) AS scryfall_id,
              dc.custom_tag, dc.is_commander,
              COALESCE(sc.type_line, '') AS type_line,
              COALESCE(sc.oracle_text, '') AS oracle_text,
              COALESCE(sc.mana_cost, '') AS mana_cost,
              COALESCE(sc.cmc, 0) AS cmc,
              COALESCE(sc.colors, '[]') AS colors,
              COALESCE(pc.price, sc.price, 0.15) AS price,
              COALESCE(sc.rarity, 'common') AS rarity
       FROM decks d
       JOIN deck_cards dc ON dc.deck_id = d.id
       LEFT JOIN scryfall_cards sc ON LOWER(${scryfallNameColumn}) = LOWER(dc.card_name)
       LEFT JOIN card_price_cache pc ON LOWER(pc.card_name) = LOWER(dc.card_name)
       WHERE d.player_id = ?`,
      [playerId]
    ),
    // Art votes only need the illustrator. Joining card stats here is what
    // used to let an aesthetic judgement masquerade as a gameplay preference.
    safePreferenceQuery(
      `SELECT v.card_name, v.scryfall_id, v.vote, v.updated_at,
              COALESCE(v.artist, fp.artist_name) AS artist
       FROM card_art_votes v
       LEFT JOIN followed_artist_printings fp ON fp.scryfall_id = v.scryfall_id
       WHERE v.player_id = ?`,
      [playerId]
    ),
    safePreferenceQuery(
      `SELECT s.card_name, s.scryfall_id, s.vote, s.context_key, s.updated_at,
              sc.type_line, sc.oracle_text, sc.mana_cost, sc.cmc, sc.colors,
              COALESCE(pc.price, sc.price, 0.15) AS price, sc.rarity
       FROM card_swipes s
       LEFT JOIN scryfall_cards sc ON LOWER(${scryfallNameColumn}) = LOWER(s.card_name)
       LEFT JOIN card_price_cache pc ON LOWER(pc.card_name) = LOWER(s.card_name)
       WHERE s.player_id = ?`,
      [playerId]
    ),
    safePreferenceQuery(
      `SELECT cc.card_name, cc.scryfall_id, cc.quantity, cc.added_at,
              sc.type_line, sc.oracle_text, sc.mana_cost, sc.cmc, sc.colors,
              COALESCE(pc.price, sc.price, 0.15) AS price, sc.rarity
       FROM collection_cards cc
       JOIN collections c ON c.id = cc.collection_id
       LEFT JOIN scryfall_cards sc ON LOWER(${scryfallNameColumn}) = LOWER(cc.card_name)
       LEFT JOIN card_price_cache pc ON LOWER(pc.card_name) = LOWER(cc.card_name)
       WHERE c.player_id = ?`,
      [playerId]
    ),
    safePreferenceQuery(
      `SELECT w.card_name, w.scryfall_id, w.quantity, w.added_at,
              sc.type_line, sc.oracle_text, sc.mana_cost, sc.cmc, sc.colors,
              COALESCE(pc.price, sc.price, 0.15) AS price, sc.rarity
       FROM wishlist_cards w
       LEFT JOIN scryfall_cards sc ON LOWER(${scryfallNameColumn}) = LOWER(w.card_name)
       LEFT JOIN card_price_cache pc ON LOWER(pc.card_name) = LOWER(w.card_name)
       WHERE w.player_id = ?`,
      [playerId]
    ),
    safePreferenceQuery(
      `SELECT d.id AS deck_id, d.deck_name, d.format, d.custom_tags AS deck_tags,
              dc.card_name, dc.quantity, COALESCE(dc.scryfall_id, ${scryfallIdColumn}) AS scryfall_id,
              dc.custom_tag, dc.is_commander,
              sc.type_line, sc.oracle_text, sc.mana_cost, sc.cmc, sc.colors,
              COALESCE(pc.price, sc.price, 0.15) AS price, sc.rarity
       FROM deck_likes dl
       JOIN decks d ON d.id = dl.deck_id
       JOIN deck_cards dc ON dc.deck_id = d.id
       LEFT JOIN scryfall_cards sc ON LOWER(${scryfallNameColumn}) = LOWER(dc.card_name)
       LEFT JOIN card_price_cache pc ON LOWER(pc.card_name) = LOWER(dc.card_name)
       WHERE dl.player_id = ?`,
      [playerId]
    ),
    safePreferenceQuery(
      `SELECT event_type, entity_type, entity_key, source, signal, context_json,
              occurrences, created_at, last_seen_at
       FROM preference_events
       WHERE player_id = ?
       ORDER BY last_seen_at DESC
       LIMIT 1000`,
      [playerId]
    ),
    safePreferenceQuery(
      "SELECT artist_name FROM artist_follows WHERE player_id = ? ORDER BY artist_name",
      [playerId]
    ),
    safePreferenceQuery(
      `SELECT fp.card_name, fp.scryfall_id, fp.artist_name AS artist,
              fp.image_uri, fp.set_name
       FROM followed_artist_printings fp
       JOIN artist_follows af ON af.artist_key = fp.artist_key
       WHERE af.player_id = ?`,
      [playerId]
    ),
  ]);

  const decks = [...new Map(deckRows.map(row => [row.deck_id, {
    id: row.deck_id,
    name: row.deck_name,
    format: row.format,
  }])).values()];
  const signals = [];
  const searches = [];

  deckRows.forEach(row => signals.push({
    card: recommendationCardFromRow(row),
    source: "own_deck",
    weight: (Number(row.is_commander) === 1 ? 5 : 2.3) * (row.cloned_from_deck_id ? 0.72 : 1),
    polarity: 1,
    deckId: row.deck_id,
    deckName: row.deck_name,
    format: row.format,
    quantity: row.quantity,
    isCommander: Number(row.is_commander) === 1,
  }));
  likedDeckRows.forEach(row => signals.push({
    card: recommendationCardFromRow(row),
    source: "liked_deck",
    weight: Number(row.is_commander) === 1 ? 1.3 : 0.65,
    polarity: 1,
  }));
  collectionRows.forEach(row => signals.push({
    card: recommendationCardFromRow(row),
    source: "collection",
    weight: 0.45 * Math.min(3, Math.max(1, Number(row.quantity || 1))),
    polarity: 1,
    quantity: row.quantity,
  }));
  wishlistRows.forEach(row => signals.push({
    card: recommendationCardFromRow(row),
    source: "wishlist",
    weight: 1.8,
    polarity: 1,
    explicit: true,
  }));
  voteRows.forEach(row => signals.push({
    kind: "art",
    artist: row.artist,
    card: recommendationCardFromRow(row),
    source: "art_vote",
    weight: 0.65 * recencyMultiplier(row.updated_at),
    polarity: Number(row.vote) >= 0 ? 1 : -1,
  }));
  // Swipes fade faster than deliberate acts like building or wishlisting, so a
  // playstyle phase stops steering the queue once you have moved on from it.
  swipeRows.forEach(row => signals.push({
    card: recommendationCardFromRow(row),
    source: "card_swipe",
    weight: 3.5 * recencyMultiplier(row.updated_at, 50),
    polarity: Number(row.vote) >= 0 ? 1 : -1,
    explicit: true,
    deckId: row.context_key && row.context_key !== "explore" ? row.context_key : undefined,
  }));

  eventRows.forEach(row => {
    const context = parsePreferenceContext(row.context_json);
    const occurrences = Math.min(6, Math.max(1, Number(row.occurrences || 1)));
    const recency = recencyMultiplier(row.last_seen_at || row.created_at);
    if (row.entity_type === "query") {
      searches.push({ query: context.query || row.entity_key, occurrences });
      return;
    }
    // card_swipes and card_art_votes are the authoritative records for those
    // actions; their events are kept only as an audit trail, not re-counted.
    const eventSource = String(row.source || "");
    if (eventSource.endsWith("_swipe") || eventSource === "art_gallery") return;
    const eventWeight = Math.abs(Number(row.signal || 0)) * (1 + Math.log1p(occurrences) * 0.35) * recency;
    if (eventWeight === 0) return;
    signals.push({
      card: recommendationCardFromRow({
        card_name: context.cardName || (row.entity_type === "card" ? row.entity_key : ""),
        scryfall_id: context.scryfallId || (row.entity_type === "printing" ? row.entity_key : ""),
        type_line: context.typeLine,
        oracle_text: context.oracleText,
        colors: context.colors,
        cmc: context.cmc,
        price: context.price,
        artist: context.artist,
      }),
      source: row.source || row.event_type,
      weight: eventWeight,
      polarity: Number(row.signal) >= 0 ? 1 : -1,
      explicit: String(row.source || "").endsWith("_swipe") || row.event_type === "recommendation_like",
      deckId: context.targetDeckId,
    });
  });

  return {
    decks,
    signals,
    searches,
    followedArtists: artistRows.map(row => row.artist_name),
    followedPrintings: followedPrintingRows.map(recommendationCardFromRow),
  };
}

function fetchHtml(url) {
  return new Promise((resolve, reject) => {
    scryfallQueue = scryfallQueue
      .catch(() => {})
      .then(() => new Promise(r => setTimeout(r, 130)))
      .then(() => {
        return new Promise((resolveFetch, rejectFetch) => {
          const req = https.get(url, {
            headers: {
              'User-Agent': 'Grimore/1.0',
              'Accept': 'text/html'
            },
            timeout: 2500
          }, (res) => {
            let data = '';
            res.on('data', (chunk) => { data += chunk; });
            res.on('end', () => {
              if (res.statusCode >= 400) {
                rejectFetch(new Error(`HTTP Error ${res.statusCode}`));
              } else {
                resolveFetch(data);
              }
            });
          });
          req.on('timeout', () => {
            req.destroy();
            rejectFetch(new Error('Request timeout'));
          });
          req.on('error', rejectFetch);
        });
      })
      .then(
        (data) => { resolve(data); },
        (err) => { reject(err); }
      );
  });
}

function isRealCard(p) {
  if (!p) return false;
  const layout = (p.layout || '').toLowerCase();
  if (['token', 'double_faced_token', 'emblem', 'art_series', 'memorabilia'].includes(layout)) return false;
  
  const setType = (p.set_type || '').toLowerCase();
  if (['token', 'memorabilia', 'funny'].includes(setType)) return false;
  
  const typeLine = (p.type_line || '').toLowerCase();
  if (typeLine.startsWith('token') || typeLine.includes('art series') || typeLine.startsWith('emblem')) return false;
  
  if (p.digital) return false;
  if (p.border_color === 'gold' || p.border_color === 'silver') return false;
  
  return true;
}

function computeFeaturedCard(commandersObj, cardList) {
  const commNames = commandersObj ? Object.keys(commandersObj) : [];
  if (commNames.length > 0) {
    return commNames[0];
  }

  let items = [];
  if (Array.isArray(cardList)) {
    items = cardList.map(c => ({
      name: c.name || c.card_name,
      qty: c.qty || c.quantity || 1,
      price: parseFloat(c.price || c.cheapest_card_price || 0)
    }));
  } else if (cardList && typeof cardList === 'object') {
    items = Object.keys(cardList).map(name => {
      const item = cardList[name];
      return {
        name,
        qty: item.qty || item.quantity || 1,
        price: parseFloat(item.price || item.cheapest_card_price || 0)
      };
    });
  }

  if (items.length === 0) return null;

  const nonBasics = items.filter(c => {
    const lower = (c.name || '').toLowerCase().trim();
    return !['plains', 'island', 'swamp', 'mountain', 'forest', 'wastes'].some(b => lower === b || lower === `snow-covered ${b}`);
  });

  const candidates = nonBasics.length > 0 ? nonBasics : items;

  candidates.sort((a, b) => {
    if (b.qty !== a.qty) {
      return b.qty - a.qty;
    }
    return b.price - a.price;
  });

  return candidates[0] ? candidates[0].name : null;
}

let lastMoxfieldFetchTime = 0;

function getMoxfieldHeaders() {
  const agent = process.env.MOXFIELD_USER_AGENT || 'Grimore/1.0';
  return {
    'User-Agent': agent.trim(),
    'Accept': 'application/json'
  };
}

function sanitizeMoxfieldError(err) {
  if (!err || !err.message) return err;
  const msg = err.message.replace(/MoxKey; [^\s]+/g, '[REDACTED_MOXKEY]');
  const newErr = new Error(msg);
  newErr.stack = err.stack ? err.stack.replace(/MoxKey; [^\s]+/g, '[REDACTED_MOXKEY]') : undefined;
  return newErr;
}

async function fetchMoxfieldJson(moxUrl) {
  // Direct fetch with whitelisted User-Agent and rate limiting
  try {
    const now = Date.now();
    const elapsed = now - lastMoxfieldFetchTime;
    const minInterval = 100; // 100ms buffer for high throughput
    if (elapsed < minInterval) {
      await delay(minInterval - elapsed);
    }
    lastMoxfieldFetchTime = Date.now();

    return await new Promise((resolve, reject) => {
      https.get(moxUrl, {
        headers: getMoxfieldHeaders()
      }, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => {
          try {
            if (res.statusCode >= 400) {
              reject(new Error(`HTTP Error ${res.statusCode}: ${data}`));
            } else {
              resolve(JSON.parse(data));
            }
          } catch (e) {
            reject(e);
          }
        });
      }).on('error', reject);
    });
  } catch (directErr) {
    /*
      One request, made openly as Grimore, and nothing after it. The browser-impersonating curl
      retry, the ScraperAPI relay and the rotating public-proxy fallback that used to follow were
      all ways around Moxfield refusing the request, which is Moxfield's call to make. A refused or
      failed fetch now tells the player so and points them at the paste-a-list import instead.
    */
    const cleanErr = sanitizeMoxfieldError(directErr);
    if (cleanErr && cleanErr.message && cleanErr.message.includes('HTTP Error 404')) throw cleanErr;
    console.warn(`Moxfield fetch failed for ${moxUrl}: ${cleanErr && cleanErr.message}`);
    throw new Error("Moxfield didn't return this deck right now. Try again later, or paste the deck list as text instead.");
  }
}

// Scryfall rate limit helper (delay 80ms)
const delay = ms => new Promise(res => setTimeout(res, ms));

// Staff role helper
function hasRole(player, roles) {
  if (!player) return false;
  return roles.includes(player.role || 'player');
}

// ==========================================
// AUTHENTICATION ENDPOINTS
// ==========================================

app.post('/api/auth/register', async (req, res) => {
  const { username, password, storeNickname, email } = req.body;
  if (!username || !password || !storeNickname || !email) {
    return res.status(400).json({ error: "Missing required fields." });
  }
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(email)) {
    return res.status(400).json({ error: "Invalid email format." });
  }
  // With the username and email, so the policy can also refuse a password that contains either.
  const pwErr = passwordPolicyError(password, { username, email });
  if (pwErr) {
    return res.status(400).json({ error: pwErr });
  }
  if (isProfane(username) || isProfane(storeNickname)) {
    return res.status(400).json({ error: "Inappropriate content detected. Please choose a different name." });
  }
  try {
    const existing = await db.get("SELECT * FROM players WHERE username = ?", [username.toLowerCase()]);
    if (existing) {
      return res.status(400).json({ error: "Username already taken." });
    }
    const existingEmail = await db.get("SELECT id FROM players WHERE LOWER(email) = LOWER(?)", [email.trim()]);
    if (existingEmail) {
      return res.status(400).json({ error: "Email address is already registered." });
    }
    const hash = await bcrypt.hash(password, 10);
    const id = 'p_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
    await db.run(
      "INSERT INTO players (id, username, password_hash, store_nickname, role, email) VALUES (?, ?, ?, ?, 'player', ?)",
      [id, username.toLowerCase(), hash, storeNickname, email.trim()]
    );

    // Initialize stats for active seasons
    const seasons = await db.query("SELECT id FROM seasons WHERE is_active = 1");
    for (let season of seasons) {
      await db.run(SQL_INIT_PLAYER_STATS, [id, season.id]);
    }


    // Send welcome notification to the new user
    const welcomeId = 'notif_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
    await db.run(
      SQL_INSERT_NOTIFICATION,
      notificationParams([
        welcomeId,
        id,
        'Welcome to Grimore!',
        `Welcome ${storeNickname}! This program is in early development. I will be adding new features and fixing bugs frequently. If you have any input regarding new features, changes to current features, or bugs, please message me through the Feedback button in the lower-left corner of your screen.`
      ]));

    res.json({ success: true, message: "Registration successful! You can now log in." });

  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: "Username and password are required." });
  }

  const cleanUser = username.trim().toLowerCase();
  try {
    let player = await db.get("SELECT * FROM players WHERE username = ?", [cleanUser]);
    // Login must NOT auto-create accounts — that let anyone squat unregistered usernames
    // and bypassed the registration flow's email/profanity gating. Account creation
    // happens only via /api/auth/register.
    if (!player) {
      return res.status(400).json({ error: "Invalid username or password." });
    }

    const valid = await bcrypt.compare(password, player.password_hash);
    if (!valid) {
      // Generic message — do not reveal whether the username exists.
      return res.status(400).json({ error: "Invalid username or password." });
    }

    // Regenerate before writing the identity in. Without this the session keeps whatever id the client
    // arrived with, so an attacker who can plant a session cookie -- via a subdomain, an XSS, or simply
    // by handing someone a link carrying one -- holds an authenticated session the moment the victim
    // logs in. That is session fixation, and apps/api has always done this while legacy never did.
    await new Promise((resolve, reject) =>
      req.session.regenerate((err) => (err ? reject(err) : resolve()))
    );
    req.session.player = {
      id: player.id,
      username: player.username,
      storeNickname: player.store_nickname,
      isAdmin: player.is_admin === 1,
      role: player.role || 'player',
      avatarUrl: player.avatar_url || '',
      profileCommander: player.profile_commander || ''
    };
    // Stamped so the guard above can tell this session from one issued before a later credential change.
    // An unstamped session is refused, so omitting this would log everyone straight back out.
    req.session.epoch = Date.now();
    await recordAccountEvent(req, 'login.success', { playerId: player.id, identifier: cleanUser });
    res.json({ success: true, user: req.session.player });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.post('/api/auth/logout', (req, res) => {
  req.session.destroy();
  res.json({ success: true });
});

const { OAuth2Client } = require('google-auth-library');
const googleClientId = process.env.GOOGLE_CLIENT_ID || '';
const googleClient = new OAuth2Client(googleClientId);

// Exact-match allowlist of Google account emails that map to the p_admin account.
// Set via ADMIN_GOOGLE_EMAILS (comma-separated); unset means no Google account is admin.
// Substring matching is NOT used here — an attacker could otherwise register
// admin@attacker.com to impersonate admin@example.com.
const ADMIN_GOOGLE_EMAILS = (process.env.ADMIN_GOOGLE_EMAILS || '')
  .split(',').map(e => e.trim().toLowerCase()).filter(Boolean);

app.post('/api/auth/google', async (req, res) => {
  const { credential, accessToken } = req.body;

  try {
    let payload = null;

    // A verified Google identity is REQUIRED. We never build an identity from
    // client-supplied email/googleId fields — doing so allowed full account takeover.
    // Two accepted proofs, both verified server-side against Google:
    //   1. An ID-token `credential` (GIS One Tap / renderButton).
    //   2. An OAuth `accessToken` (GIS popup token client) — we verify the token was
    //      issued for OUR client_id via tokeninfo, then read the email from Google.
    if (credential) {
      if (googleClientId) {
        try {
          const ticket = await googleClient.verifyIdToken({
            idToken: credential,
            audience: googleClientId
          });
          payload = ticket.getPayload();
        } catch (err) {
          console.warn("Google OAuth2Client verification failed, attempting tokeninfo fallback:", err.message);
        }
      }

      if (!payload) {
        try {
          const tokenInfoUrl = `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`;
          const info = await fetchJson(tokenInfoUrl);
          // The tokeninfo endpoint must confirm the token was issued for OUR client
          // and by Google; otherwise it is not a valid sign-in for this app.
          const audOk = !googleClientId || info.aud === googleClientId;
          const issOk = info.iss === 'accounts.google.com' || info.iss === 'https://accounts.google.com';
          const notExpired = !info.exp || (parseInt(info.exp, 10) * 1000) > Date.now();
          if (audOk && issOk && notExpired && info.email) {
            payload = info;
          } else {
            console.warn("Tokeninfo payload rejected (aud/iss/exp/email check failed).");
          }
        } catch (err) {
          console.warn("Tokeninfo fallback failed:", err.message);
        }
      }
    }

    // OAuth access-token flow (GIS popup token client). We must confirm the token was
    // minted for OUR client_id before trusting it — otherwise an access token issued to
    // any other Google app for a victim could be replayed here to impersonate them.
    if (!payload && accessToken) {
      try {
        const tokenInfoUrl = `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(accessToken)}`;
        const info = await httpsGetJson(tokenInfoUrl);
        const audOk = !googleClientId || info.aud === googleClientId || info.azp === googleClientId;
        const notExpired = !info.exp || (parseInt(info.exp, 10) * 1000) > Date.now();
        if (audOk && notExpired) {
          // tokeninfo may omit profile fields; fetch them from userinfo with the same token.
          let email = info.email;
          let profile = {};
          try {
            profile = await httpsGetJson('https://www.googleapis.com/oauth2/v3/userinfo', {
              Authorization: `Bearer ${accessToken}`
            });
            email = email || profile.email;
          } catch (uErr) {
            console.warn("Google userinfo fetch failed:", uErr.message);
          }
          if (email) {
            payload = {
              email,
              email_verified: info.email_verified !== undefined ? info.email_verified : profile.email_verified,
              sub: info.sub || profile.sub,
              name: profile.name,
              picture: profile.picture
            };
          }
        } else {
          console.warn("Access-token tokeninfo rejected (aud/azp/exp check failed).");
        }
      } catch (err) {
        console.warn("Access-token verification failed:", err.message);
      }
    }

    if (!payload || !payload.email) {
      return res.status(401).json({ error: "A valid Google credential is required." });
    }

    // Google marks unverified emails; never trust an unverified address.
    if (payload.email_verified === false || payload.email_verified === 'false') {
      return res.status(401).json({ error: "Google email is not verified." });
    }

    const googleId = payload.sub;
    const email = payload.email.trim();
    const name = payload.name || email.split('@')[0];
    const picture = payload.picture || '';

    let player = await db.get("SELECT * FROM players WHERE google_id = ?", [googleId]);
    if (!player) {
      player = await db.get("SELECT * FROM players WHERE LOWER(email) = LOWER(?)", [email]);
    }

    // Auto-link the owner's verified Google email(s) to p_admin — exact match only.
    if (ADMIN_GOOGLE_EMAILS.includes(email.toLowerCase())) {
      const adminPlayer = await db.get("SELECT * FROM players WHERE id = 'p_admin'");
      if (adminPlayer) {
        player = adminPlayer;
      }
    }

    if (player) {
      // google_id is UNIQUE. If this Google identity is already attached to a DIFFERENT
      // player row (e.g. an account auto-created on an earlier sign-in, now being linked
      // to p_admin), detach it there first so the UPDATE below can't hit a unique
      // collision (Postgres constraint players_google_id_key).
      await db.run("UPDATE players SET google_id = NULL WHERE google_id = ? AND id != ?", [googleId, player.id]);
      await db.run("UPDATE players SET google_id = ?, email = ? WHERE id = ?", [googleId, email, player.id]);
    }

    if (!player) {
      const baseUsername = email.split('@')[0].toLowerCase().replace(/[^a-z0-9]/g, '');
      const uniqueSuffix = Math.floor(1000 + Math.random() * 9000);
      const username = `${baseUsername}_${uniqueSuffix}`;
      const storeNickname = name.substring(0, 30);
      const fakeHash = await bcrypt.hash(`google_${googleId}_${Date.now()}`, 10);
      const id = 'p_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);

      await db.run(
        "INSERT INTO players (id, username, password_hash, store_nickname, role, email, google_id) VALUES (?, ?, ?, ?, 'player', ?, ?)",
        [id, username, fakeHash, storeNickname, email, googleId]
      );

      player = await db.get("SELECT * FROM players WHERE id = ?", [id]);
    }

    req.session.player = {
      id: player.id,
      username: player.username,
      storeNickname: player.store_nickname,
      isAdmin: player.is_admin === 1,
      role: player.role || 'player',
      avatarUrl: player.avatar_url || picture || '',
      profileCommander: player.profile_commander || ''
    };
    req.session.epoch = Date.now();
    await recordAccountEvent(req, 'login.success', { playerId: player.id, identifier: email || null });

    res.json({ success: true, user: req.session.player });
  } catch (e) {
    console.error("Google authentication error:", e);
    res.status(500).json({ error: "Google authentication failed." });
  }
});

app.get('/api/auth/status', (req, res) => {
  const googleClientId = process.env.GOOGLE_CLIENT_ID || '';
  if (req.session.player) {
    res.json({ loggedIn: true, user: req.session.player, googleClientId });
  } else {
    res.json({ loggedIn: false, googleClientId });
  }
});

app.get('/api/players/list', async (req, res) => {
  if (!hasRole(req.session.player, ['admin'])) {
    return res.status(403).json({ error: "Access denied." });
  }
  try {
    const list = await db.query("SELECT id, store_nickname, username, role FROM players ORDER BY store_nickname ASC");
    res.json(list);
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.post('/api/players/:playerId/role', async (req, res) => {
  if (!hasRole(req.session.player, ['admin'])) {
    return res.status(403).json({ error: "Access denied. Admins only." });
  }
  const { playerId } = req.params;
  const { role } = req.body;
  if (!['player', 'scorekeeper', 'judge', 'admin'].includes(role)) {
    return res.status(400).json({ error: "Invalid role." });
  }
  try {
    const isAdminVal = role === 'admin' ? 1 : 0;
    await db.run("UPDATE players SET role = ?, is_admin = ? WHERE id = ?", [role, isAdminVal, playerId]);
    res.json({ success: true });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// ==========================================
// SEASON & RULES SETUP ENDPOINTS
// ==========================================

app.get('/api/seasons/active', async (req, res) => {
  try {
    const season = await db.get("SELECT * FROM seasons WHERE is_active = 1");
    res.json(season);
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.get('/api/seasons', async (req, res) => {
  try {
    const seasons = await db.query("SELECT * FROM seasons ORDER BY created_at DESC");
    res.json(seasons);
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.post('/api/seasons', async (req, res) => {
  if (!hasRole(req.session.player, ['admin'])) {
    return res.status(403).json({ error: "Access denied. Admins only." });
  }
  const { name, points_win, points_draw, points_entry, points_kill, checkin_enabled, budget_limit } = req.body;
  if (!name) return res.status(400).json({ error: "Name is required." });
  if (isProfane(name)) {
    return res.status(400).json({ error: "Inappropriate content detected. Please choose a different season name." });
  }
  try {
    await db.run("UPDATE seasons SET is_active = 0");
    const id = 'season_' + Date.now();
    await db.run(
      `INSERT INTO seasons (id, name, points_win, points_draw, points_entry, points_kill, checkin_enabled, is_active, budget_limit)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      [id, name, points_win || 5, points_draw || 1, points_entry || 1, points_kill || 1, checkin_enabled ? 1 : 0, budget_limit !== undefined ? budget_limit : null]
    );

    const players = await db.query("SELECT id FROM players");
    for (let p of players) {
      await db.run(SQL_INIT_PLAYER_STATS, [p.id, id]);
    }

    res.json({ success: true, seasonId: id });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.post('/api/seasons/:seasonId/register', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  const { seasonId } = req.params;
  const playerId = req.session.player.id;
  try {
    await db.run(SQL_INIT_PLAYER_STATS, [playerId, seasonId]);
    res.json({ success: true });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.post('/api/seasons/rules', async (req, res) => {
  if (!hasRole(req.session.player, ['admin', 'judge'])) {
    return res.status(403).json({ error: "Access denied. Admin or Judge required." });
  }
  const { name, points_entry, points_kill, points_win, points_draw, remainder_pref, use_point_pairing, checkin_enabled, budget_limit, banlist, max_rares } = req.body;
  if (isProfane(name)) {
    return res.status(400).json({ error: "Inappropriate content detected. Please choose a different league name." });
  }
  try {
    await db.run(
      `UPDATE seasons SET name = ?, points_entry = ?, points_kill = ?, points_win = ?, points_draw = ?, remainder_pref = ?, use_point_pairing = ?, checkin_enabled = ?, budget_limit = ?, banlist = ?, max_rares = ? WHERE is_active = 1`,
      [name, points_entry, points_kill, points_win, points_draw, remainder_pref, use_point_pairing ? 1 : 0, checkin_enabled ? 1 : 0, budget_limit !== undefined ? budget_limit : null, banlist || '[]', max_rares !== undefined && max_rares !== null ? parseInt(max_rares, 10) : -1]
    );

    // Auto-revalidate all registered decks in the background based on the new rules!
    const decks = await db.query("SELECT id FROM decks");
    for (let deck of decks) {
      const validation = await validateDeckLegality(deck.id);
      const isLegal = validation.isLegal ? 1 : 0;
      await db.run("UPDATE decks SET is_legal = ?, legality_reason = ? WHERE id = ?", [isLegal, validation.reason || null, deck.id]);
    }

    res.json({ success: true });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// ==========================================
// SCROLL MOVERS & SHAKERS ENDPOINT
// ==========================================
app.get('/api/movers', async (req, res) => {
  try {
    const movers = await db.query("SELECT * FROM price_movers ORDER BY ABS(percentage_change) DESC LIMIT 15");
    res.json(movers);
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// ==========================================
// SCYFALL BUDGET CHECKER & DECKS
// ==========================================

let isRateLimited = false;

async function getCheapestCardPrice(cardName, retries = 3) {
  const resolved = await resolveCardDetailsBatch([cardName]);
  const details = resolved[cardName] || {};
  return {
    price: details.price || 0.10,
    scryfallId: details.scryfallId,
    type_line: details.type_line || "",
    oracle_text: details.oracle_text || "",
    mana_cost: details.mana_cost || "",
    cmc: details.cmc !== undefined ? details.cmc : 0,
    colors: details.colors || [],
    cached: true
  };
}

async function resolveCardDetailsBatch(cardNames) {
  const uniqueNames = [...new Set(cardNames.map(n => n.trim()))].filter(Boolean);
  if (uniqueNames.length === 0) return {};

  const results = {};
  const missingNames = [];
  async function queryLocalCard(name) {
    const clean = name.trim();
    const cleanBase = clean.split(' // ')[0];
    let rows = await db.query(
      `SELECT * FROM scryfall_cards 
       WHERE LOWER(card_name) = LOWER(?) 
          OR LOWER(card_name) = LOWER(?)
          OR LOWER(card_name) LIKE LOWER(?)
       LIMIT 1`,
      [clean, cleanBase, cleanBase + ' //%']
    );
    if (rows[0]) return rows[0];

    // Fuzzy/LIKE match fallback for partial name queries (e.g. "Aesi" matching "Aesi, Tyrant of Gyre Strait")
    if (clean.length >= 4) {
      rows = await db.query(
        `SELECT * FROM scryfall_cards 
         WHERE LOWER(card_name) LIKE LOWER(?) 
         ORDER BY LENGTH(card_name) ASC
         LIMIT 1`,
        [`%${clean}%`]
      );
      if (rows[0]) return rows[0];
    }
    return null;
  }

  // 1. Check local scryfall_cards table first in parallel
  const localPromises = uniqueNames.map(async (name) => {
    try {
      const card = await queryLocalCard(name);
      if (card) {
        let colors = [];
        try {
          colors = JSON.parse(card.colors || "[]");
        } catch (e) {}
        
        // Check if there is a cached cheapest price using case-insensitive index
        const cached = await db.get("SELECT price FROM card_price_cache WHERE LOWER(card_name) = LOWER(?) AND price > 0", [card.card_name]);
        const finalPrice = (cached && cached.price > 0) ? cached.price : (card.price && card.price > 0 ? card.price : 0.15);

        results[name] = {
          name: card.card_name, // official name from cache
          price: finalPrice,
          scryfallId: card.scryfall_id,
          type_line: card.type_line || "",
          oracle_text: card.oracle_text || "",
          mana_cost: card.mana_cost || "",
          cmc: card.cmc !== undefined ? card.cmc : 0,
          colors,
          rarity: card.rarity || "common"
        };
      } else {
        missingNames.push(name);
      }
    } catch (err) {
      missingNames.push(name);
    }
  });
  await Promise.all(localPromises);

  // 2. Fetch missing names from Scryfall collection endpoint in batches of 75
  if (missingNames.length > 0) {
    const batchSize = 75;
    for (let i = 0; i < missingNames.length; i += batchSize) {
      const chunk = missingNames.slice(i, i + batchSize);
      const identifiers = chunk.map(name => ({ name }));
      
      try {
        await delay(100); // Politeness delay
        const response = await fetch("https://api.scryfall.com/cards/collection", {
          method: "POST",
          headers: { 
            "Content-Type": "application/json",
            "User-Agent": "Grimore/1.0",
            "Accept": "application/json"
          },
          body: JSON.stringify({ identifiers })
        });
        
        if (response.ok) {
          const resJson = await response.json();
          const cardsData = resJson.data || [];
          
          await db.run("BEGIN TRANSACTION");
          try {
            for (const card of cardsData) {
              const layout = card.layout || "";
              if (["token", "double_faced_token", "emblem", "art_series", "memorabilia"].includes(layout)) continue;

              const set_type = card.set_type || "";
              if (["funny", "token", "memorabilia"].includes(set_type)) continue;

              const border_color = card.border_color || "";
              if (border_color === "silver" || border_color === "gold") continue;

              if (card.digital) continue;

              const leg = card.legalities || {};
              const isLegalSomewhere = Object.values(leg).some(status => status === "legal" || status === "restricted");
              if (!isLegalSomewhere) continue;

              const name = card.name;
              const scryfallId = card.id || null;
              const type_line = card.type_line || "";
              const oracle_text = card.oracle_text || "";
              const mana_cost = card.mana_cost || "";
              const cmc = card.cmc !== undefined ? card.cmc : 0;
              const colors = card.colors || [];
              const rarity = card.rarity || "common";
              
              let minPrice = 0.05;
              if (card.prices) {
                const usd = parseFloat(card.prices.usd);
                const usdFoil = parseFloat(card.prices.usd_foil);
                const usdEtched = parseFloat(card.prices.usd_etched);
                
                let pVal = Infinity;
                if (usd && usd < pVal) pVal = usd;
                if (usdFoil && usdFoil < pVal) pVal = usdFoil;
                if (usdEtched && usdEtched < pVal) pVal = usdEtched;
                
                if (pVal !== Infinity) {
                  minPrice = pVal;
                }
              }
              
              const cacheParams = scryfallCacheParams(
                [name, minPrice, scryfallId, type_line, oracle_text, mana_cost, cmc, JSON.stringify(colors), rarity]
              );
              if (cacheParams) await db.run(SQL_CACHE_SCRYFALL_CARD, cacheParams);
              
              chunk.forEach(reqName => {
                const isExactMatch = reqName.toLowerCase() === name.toLowerCase();
                const isDoubleFacedMatch = name.includes(' // ') && reqName.toLowerCase() === name.split(' // ')[0].toLowerCase();
                if (isExactMatch || isDoubleFacedMatch) {
                  results[reqName] = {
                    name, // official name
                    price: minPrice,
                    scryfallId,
                    type_line,
                    oracle_text,
                    mana_cost,
                    cmc,
                    colors,
                    rarity
                  };
                }
              });
            }
            await db.run("COMMIT");
          } catch (writeErr) {
            await db.run("ROLLBACK");
            throw writeErr;
          }
        }
      } catch (err) {
        console.warn("Scryfall batch resolve chunk failed for missing cards:", err.message);
      }
    }
  }

  // 3. Fallback for unresolved names using Scryfall search (filtering only tournament-legal paper prints)
  const unresolvedNames = uniqueNames.filter(name => !results[name]);
  if (unresolvedNames.length > 0) {
    for (const reqName of unresolvedNames) {
      try {
        await delay(100); // Politeness delay
        let searchUrl = `https://api.scryfall.com/cards/search?q=!%22${encodeURIComponent(reqName)}%22+not:funny+not:token+not:art+is:paper`;
        let response = await fetch(searchUrl, {
          headers: {
            "User-Agent": "Grimore/1.0",
            "Accept": "application/json"
          }
        });
        
        let card = null;
        if (response.ok) {
          const resJson = await response.json();
          card = resJson.data && resJson.data[0];
        } else if (response.status === 404) {
          // If exact match fails, try autocomplete search to find full name (e.g. "Aesi" -> "Aesi, Tyrant of Gyre Strait")
          await delay(100);
          const autoRes = await fetch(`https://api.scryfall.com/cards/autocomplete?q=${encodeURIComponent(reqName)}`, {
            headers: {
              "User-Agent": "Grimore/1.0",
              "Accept": "application/json"
            }
          });
          if (autoRes.ok) {
            const autoJson = await autoRes.json();
            const suggestions = autoJson.data || [];
            if (suggestions.length > 0) {
              const bestName = suggestions[0];
              await delay(100);
              let suggestSearchUrl = `https://api.scryfall.com/cards/search?q=!%22${encodeURIComponent(bestName)}%22+not:funny+not:token+not:art+is:paper`;
              const exactRes = await fetch(suggestSearchUrl, {
                headers: {
                  "User-Agent": "Grimore/1.0",
                  "Accept": "application/json"
                }
              });
              if (exactRes.ok) {
                const suggestJson = await exactRes.json();
                card = suggestJson.data && suggestJson.data[0];
              }
            }
          }
        }
        
        if (card) {
          const layout = card.layout || "";
          if (["token", "double_faced_token", "emblem", "art_series", "memorabilia"].includes(layout)) continue;

          const name = card.name;
          const scryfallId = card.id || null;
          const type_line = card.type_line || "";
          const oracle_text = card.oracle_text || "";
          const mana_cost = card.mana_cost || "";
          const cmc = card.cmc !== undefined ? card.cmc : 0;
          const colors = card.colors || [];
          const rarity = card.rarity || "common";
          
          let minPrice = 0.05;
          if (card.prices) {
            const usd = parseFloat(card.prices.usd);
            const usdLow = parseFloat(card.prices.usd_low);
            if (usd) minPrice = usd;
            if (usdLow && usdLow < minPrice) minPrice = usdLow;
          }

          // Cache it locally
          const cacheParams = scryfallCacheParams(
            [name, minPrice, scryfallId, type_line, oracle_text, mana_cost, cmc, JSON.stringify(colors), rarity]
          );
          if (cacheParams) await db.run(SQL_CACHE_SCRYFALL_CARD, cacheParams);

          results[reqName] = {
            name, // official name
            price: minPrice,
            scryfallId,
            type_line,
            oracle_text,
            mana_cost,
            cmc,
            colors,
            rarity
          };
        }
      } catch (err) {
        console.warn(`Scryfall exact fallback failed for: ${reqName}`, err.message);
      }
    }
  }

  // 4. Default fallback for completely unresolvable card names
  for (const name of uniqueNames) {
    if (!results[name]) {
      results[name] = {
        name,
        price: 0.10,
        scryfallId: null,
        type_line: "",
        oracle_text: "",
        mana_cost: "",
        cmc: 0,
        colors: [],
        rarity: "common"
      };
    }
  }

  return results;
}

async function validateDeckPrice(moxfieldUrl) {
  // Parse Moxfield Deck ID
  const match = moxfieldUrl.match(/moxfield\.com\/decks\/([a-zA-Z0-9_-]+)/);
  if (!match) {
    throw new Error("Invalid Moxfield URL structure.");
  }
  const deckId = match[1];

  // Fetch Moxfield public deck details
  const moxUrl = `https://api.moxfield.com/v2/decks/all/${deckId}`;
  const deckData = await fetchMoxfieldJson(moxUrl);

  const mainboard = deckData.mainboard || {};
  const cardNames = Object.keys(mainboard);

  let totalPrice = 0;
  const cardsWithPrices = [];

  // Resolve prices for all cards (cheapest version)
  for (let cardName of cardNames) {
    // Ignore basic lands
    const lowerName = cardName.toLowerCase();
    if (lowerName === "plains" || lowerName === "island" || lowerName === "swamp" || lowerName === "mountain" || lowerName === "forest" ||
        lowerName === "snow-covered plains" || lowerName === "snow-covered island" || lowerName === "snow-covered swamp" ||
        lowerName === "snow-covered mountain" || lowerName === "snow-covered forest" || lowerName === "wastes") {
      continue;
    }

    const { price } = await getCheapestCardPrice(cardName);
    const qty = mainboard[cardName].quantity || 1;
    totalPrice += price * qty;
    cardsWithPrices.push({ name: cardName, price: price, qty: qty });
  }

  const isLegal = totalPrice <= 100 ? 1 : 0;
  return {
    deckName: deckData.name || "Moxfield Budget Deck",
    totalPrice: parseFloat(totalPrice.toFixed(2)),
    isLegal,
    cards: cardsWithPrices
  };
}

function isBasicLand(name) {
  const lowerName = name.toLowerCase();
  return (lowerName === "plains" || lowerName === "island" || lowerName === "swamp" || lowerName === "mountain" || lowerName === "forest" ||
          lowerName === "snow-covered plains" || lowerName === "snow-covered island" || lowerName === "snow-covered swamp" ||
          lowerName === "snow-covered mountain" || lowerName === "snow-covered forest" || lowerName === "wastes");
}

async function validateDeckLegality(deckId) {
  try {
    const deck = await db.get("SELECT * FROM decks WHERE id = ?", [deckId]);
    if (!deck) return { isLegal: false, reason: "Deck not found" };

    const cards = await db.query("SELECT * FROM deck_cards WHERE deck_id = ?", [deckId]);
    if (cards.length === 0) return { isLegal: true, reason: "" };

    const activeSeason = await db.get("SELECT * FROM seasons WHERE is_active = 1");
    if (!activeSeason) {
      const limit = deck.budget_limit;
      const priceResult = await db.get("SELECT SUM(cheapest_card_price * quantity) as total FROM deck_cards WHERE deck_id = ?", [deckId]);
      const totalPrice = parseFloat((priceResult.total || 0).toFixed(2));
      const isLegal = (limit === null || totalPrice <= limit) ? 1 : 0;
      return { isLegal: isLegal === 1, reason: isLegal ? "" : "Exceeds deck budget limit" };
    }

    const budgetLimit = activeSeason.budget_limit !== null && activeSeason.budget_limit !== undefined ? parseFloat(activeSeason.budget_limit) : null;
    
    let banlist = [];
    try {
      banlist = activeSeason.banlist ? JSON.parse(activeSeason.banlist) : [];
    } catch (e) {
      banlist = [];
    }
    const bannedSet = new Set(banlist.map(name => name.toLowerCase().trim()));

    let allowedRarities = ["common", "uncommon", "rare", "mythic"];
    try {
      if (activeSeason.allowed_rarities) {
        allowedRarities = JSON.parse(activeSeason.allowed_rarities);
      }
    } catch (e) {}
    const allowedRaritiesSet = new Set(allowedRarities.map(r => r.toLowerCase().trim()));

    const maxRares = activeSeason.max_rares !== undefined && activeSeason.max_rares !== null ? parseInt(activeSeason.max_rares, 10) : -1;

    let allowedColors = ["W", "U", "B", "R", "G", "C"];
    try {
      if (activeSeason.allowed_colors) {
        allowedColors = JSON.parse(activeSeason.allowed_colors);
      }
    } catch (e) {}
    const allowedColorsSet = new Set(allowedColors.map(c => c.toUpperCase().trim()));

    let totalPrice = 0;
    let rareCount = 0;
    let hasBannedCard = false;
    let bannedCardName = "";
    let hasInvalidRarity = false;
    let invalidRarityCard = "";
    let hasInvalidColor = false;
    let invalidColorCard = "";

    const names = cards.map(c => c.card_name);
    const resolvedBatch = await resolveCardDetailsBatch(names);

    for (let c of cards) {
      const qty = c.quantity || 1;
      const price = parseFloat(c.cheapest_card_price) || 0;
      totalPrice += price * qty;

      const details = resolvedBatch[c.card_name] || {};
      const rarity = (details.rarity || 'common').toLowerCase();
      const isBasic = isBasicLand(c.card_name);

      if (bannedSet.has(c.card_name.toLowerCase())) {
        hasBannedCard = true;
        bannedCardName = c.card_name;
      }

      if (!isBasic) {
        if (!allowedRaritiesSet.has(rarity)) {
          hasInvalidRarity = true;
          invalidRarityCard = `${c.card_name} (${rarity})`;
        }

        if (rarity === "rare" || rarity === "mythic") {
          rareCount += qty;
        }
      }

      let cardColors = [];
      try {
        if (details.colors) {
          cardColors = typeof details.colors === 'string' ? JSON.parse(details.colors) : details.colors;
        }
      } catch (e) {}
      if (Array.isArray(cardColors)) {
        for (let col of cardColors) {
          if (!allowedColorsSet.has(col.toUpperCase())) {
            hasInvalidColor = true;
            invalidColorCard = `${c.card_name} (${col})`;
          }
        }
      }
    }

    if (budgetLimit !== null && totalPrice > budgetLimit) {
      return { isLegal: false, reason: `Exceeds season budget limit ($${totalPrice.toFixed(2)} / $${budgetLimit.toFixed(2)})` };
    }

    if (hasBannedCard) {
      return { isLegal: false, reason: `Contains banned card: ${bannedCardName}` };
    }

    if (hasInvalidRarity) {
      return { isLegal: false, reason: `Contains card with disallowed rarity: ${invalidRarityCard}` };
    }

    if (maxRares !== -1 && rareCount > maxRares) {
      return { isLegal: false, reason: `Exceeds max allowed Rares/Mythics (${rareCount} / ${maxRares})` };
    }

    if (hasInvalidColor) {
      return { isLegal: false, reason: `Contains card with disallowed color: ${invalidColorCard}` };
    }

    return { isLegal: true, reason: "" };
  } catch (err) {
    console.error("validateDeckLegality error:", err);
    return { isLegal: false, reason: "Error computing legality" };
  }
}

const asyncJobsMap = new Map();

// Cleanup expired job statuses older than 30 minutes
setInterval(() => {
  const now = Date.now();
  for (const [jobId, job] of asyncJobsMap.entries()) {
    if (now - job.createdAt > 30 * 60 * 1000) {
      asyncJobsMap.delete(jobId);
    }
  }
}, 5 * 60 * 1000);

app.get('/api/jobs/:jobId', (req, res) => {
  const job = asyncJobsMap.get(req.params.jobId);
  if (!job) {
    return res.status(404).json({ error: "Job not found or expired." });
  }
  res.json(job);
});

app.post('/api/decks/register', async (req, res) => {
  if (!req.session.player) {
    return res.status(401).json({ error: "Please log in first." });
  }
  const { moxfieldUrl, budgetLimit } = req.body;
  const parsedBudgetLimit = budgetLimit ? parseFloat(budgetLimit) : null;
  if (!moxfieldUrl) {
    return res.status(400).json({ error: "Missing Moxfield URL." });
  }

  try {
    // Parse Moxfield Deck ID
    const match = moxfieldUrl.match(/moxfield\.com\/decks\/([a-zA-Z0-9_-]+)/);
    if (!match) return res.status(400).json({ error: "Invalid Moxfield URL structure." });
    
    const deckIdMox = match[1];
    const moxUrl = `https://api.moxfield.com/v2/decks/all/${deckIdMox}`;
    const deckData = await fetchMoxfieldJson(moxUrl);

    const mainboard = deckData.mainboard || {};
    const includeBasicLands = deckData.includeBasicLandsInPrice === true;
    const deckFormat = (deckData.format || 'commander').toLowerCase();
    const allCardsMap = {};
    
    const boardSections = [
      { board: deckData.commanders || {}, isCommander: 1 },
      { board: deckData.mainboard || {}, isCommander: 0 },
      { board: deckData.sideboard || {}, isCommander: 0 },
      { board: deckData.companions || deckData.companion || {}, isCommander: 0 },
      { board: deckData.signatureSpells || {}, isCommander: 0 },
      { board: deckData.attractions || {}, isCommander: 0 },
      { board: deckData.stickers || {}, isCommander: 0 }
    ];

    boardSections.forEach(({ board, isCommander }) => {
      Object.keys(board).forEach(name => {
        const cardObj = board[name];
        let price = 0.10;
        let scryfallId = null;
        if (cardObj && cardObj.card) {
          scryfallId = cardObj.card.scryfall_id || cardObj.card.id || null;
          if (cardObj.card.prices) {
            const prices = cardObj.card.prices;
            const usd = parseFloat(prices.usd);
            const usdFoil = parseFloat(prices.usd_foil);
            const ck = parseFloat(prices.ck);
            const ckFoil = parseFloat(prices.ck_foil);
            
            let minPrice = Infinity;
            if (usd && usd < minPrice) minPrice = usd;
            if (usdFoil && usdFoil < minPrice) minPrice = usdFoil;
            if (minPrice === Infinity) {
              if (ck && ck < minPrice) minPrice = ck;
              if (ckFoil && ckFoil < minPrice) minPrice = ckFoil;
            }
            price = minPrice === Infinity ? 0.10 : minPrice;
          }
        }
        
        // Zero out basic lands if they shouldn't be included
        if (isBasicLand(name) && !includeBasicLands) {
          price = 0.00;
        }
        
        const qty = cardObj.quantity || 1;
        if (allCardsMap[name]) {
          allCardsMap[name].qty += qty;
          if (isCommander) allCardsMap[name].isCommander = 1;
        } else {
          allCardsMap[name] = { price, qty, scryfallId, isCommander, customTag: cardObj.customCategory || null };
        }
      });
    });

    const cardNamesWithPrices = Object.keys(allCardsMap).map(name => {
      return {
        name,
        price: allCardsMap[name].price,
        qty: allCardsMap[name].qty,
        scryfallId: allCardsMap[name].scryfallId,
        isCommander: allCardsMap[name].isCommander,
        customTag: allCardsMap[name].customTag
      };
    });

    // Resolve and check Scryfall for all card details (such as price changes)
    const cardNames = cardNamesWithPrices.map(c => c.name);
    const resolvedDetails = await resolveCardDetailsBatch(cardNames);
    
    cardNamesWithPrices.forEach(card => {
      const details = resolvedDetails[card.name];
      if (details) {
        if (details.price !== undefined) {
          card.price = details.price;
        }
        if (details.scryfallId && !card.scryfallId) {
          card.scryfallId = details.scryfallId;
        }
      }
      // Zero out basic lands if they shouldn't be included
      if (isBasicLand(card.name) && !includeBasicLands) {
        card.price = 0.00;
      }
    });

    // Check for existing identical deck by URL, Moxfield ID, or deck name for this player
    let existingDeck = await db.get(
      "SELECT id FROM decks WHERE (moxfield_url = ? OR moxfield_url LIKE ?) AND player_id = ?",
      [moxfieldUrl, `%${deckIdMox}%`, req.session.player.id]
    );
    if (!existingDeck && deckData.name) {
      existingDeck = await db.get(
        "SELECT id FROM decks WHERE player_id = ? AND LOWER(deck_name) = LOWER(?)",
        [req.session.player.id, deckData.name.trim()]
      );
    }

    const deckId = existingDeck ? existingDeck.id : ('d_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9));
    
    const featuredCardName = computeFeaturedCard(commanders, cardNamesWithPrices);

    if (existingDeck) {
      await db.run(
        `UPDATE decks SET player_id = ?, moxfield_url = COALESCE(moxfield_url, ?), deck_name = ?, cheapest_total_price = 0, last_checked = CURRENT_TIMESTAMP, budget_limit = ?, featured_card_name = ?, include_basic_lands_in_price = ?, format = ?
         WHERE id = ?`,
        [req.session.player.id, moxfieldUrl, deckData.name || "Moxfield Deck", parsedBudgetLimit, featuredCardName, includeBasicLands ? 1 : 0, deckFormat, deckId]
      );
    } else {
      await db.run(
        `INSERT INTO decks (id, player_id, moxfield_url, deck_name, cheapest_total_price, last_checked, is_legal, budget_limit, featured_card_name, include_basic_lands_in_price, is_public, format)
         VALUES (?, ?, ?, ?, 0, CURRENT_TIMESTAMP, 0, ?, ?, ?, 0, ?)`,
        [deckId, req.session.player.id, moxfieldUrl, deckData.name || "Moxfield Deck", parsedBudgetLimit, featuredCardName, includeBasicLands ? 1 : 0, deckFormat]
      );
    }

    // Save individual card relations with Scryfall price as baseline, correct quantity and scryfallId
    await db.run("DELETE FROM deck_cards WHERE deck_id = ?", [deckId]);
    for (let card of cardNamesWithPrices) {
      await db.run(
        "INSERT INTO deck_cards (deck_id, card_name, cheapest_card_price, quantity, scryfall_id, is_commander, custom_tag) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [deckId, card.name, card.price, card.qty, card.scryfallId, card.isCommander, card.customTag]
      );
    }

    // Initialize stats
    const activeSeason = await db.get("SELECT id FROM seasons WHERE is_active = 1");
    if (activeSeason) {
      await db.run(
        SQL_INIT_DECK_STATS,
        [deckId, activeSeason.id]
      );
    }

    res.json({ success: true, deckId, cardNames: cardNamesWithPrices.map(c => c.name), deckName: deckData.name || "Moxfield Deck" });
  } catch (e) {
    console.error("Deck registration error:", e);
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.post('/api/moxfield/import-account', async (req, res) => {
  if (!req.session.player) {
    return res.status(401).json({ error: "Please log in first." });
  }
  const { username } = req.body;
  if (!username) {
    return res.status(400).json({ error: "Moxfield username is required." });
  }

  try {
    // 1. Fetch public decks from search endpoint (paginated)
    let pageNumber = 1;
    let allMoxDecks = [];
    let hasMore = true;
    const maxPages = 25; // Supports up to 2,500 public decks per Moxfield account

    while (hasMore && pageNumber <= maxPages) {
      const searchUrl = `https://api2.moxfield.com/v2/decks/search?authorUsernames=${encodeURIComponent(username.trim())}&pageNumber=${pageNumber}&pageSize=100&sortType=updated&sortDirection=Descending`;
      console.log(`Fetching Moxfield decks page ${pageNumber} for user ${username}...`);
      const responseData = await fetchMoxfieldJson(searchUrl);
      
      const decksPage = responseData.data || [];
      allMoxDecks = allMoxDecks.concat(decksPage);
      
      if (decksPage.length < 100 || allMoxDecks.length >= (responseData.totalResults || 0)) {
        hasMore = false;
      } else {
        pageNumber++;
      }
    }

    if (allMoxDecks.length === 0) {
      return res.json({ success: true, importedCount: 0, importedDecks: [], message: "No public decks found for this user." });
    }

    console.log(`Found ${allMoxDecks.length} public decks on Moxfield. Fetching lists in parallel batches...`);
    const decksToProcess = [];
    const skippedDecks = [];

    const batchSize = 3;
    for (let i = 0; i < allMoxDecks.length; i += batchSize) {
      const chunk = allMoxDecks.slice(i, i + batchSize);
      await Promise.all(chunk.map(async (moxDeck) => {
        const deckIdMox = moxDeck.publicId;
        const moxfieldUrl = `https://www.moxfield.com/decks/${deckIdMox}`;
        
        // Check for an existing deck by URL, Moxfield ID, or deck name — this player's own only. A deck
        // another player imported from the same Moxfield list stays theirs: the import used to look
        // across every player and then reassign the match to whoever ran it.
        let existingDeck = await db.get(
          "SELECT id, player_id FROM decks WHERE (moxfield_url = ? OR moxfield_url LIKE ?) AND player_id = ?",
          [moxfieldUrl, `%${deckIdMox}%`, req.session.player.id]
        );
        if (!existingDeck && moxDeck.name) {
          existingDeck = await db.get(
            "SELECT id, player_id FROM decks WHERE player_id = ? AND LOWER(deck_name) = LOWER(?)",
            [req.session.player.id, moxDeck.name.trim()]
          );
        }

        try {
          const moxUrl = `https://api2.moxfield.com/v2/decks/all/${deckIdMox}`;
          const deckData = await fetchMoxfieldJson(moxUrl);

          const deckFormat = (deckData.format || moxDeck.format || 'commander').toLowerCase();
          const commanders = deckData.commanders || {};
          const includeBasicLands = deckData.includeBasicLandsInPrice === true;

          const cardsMap = {};
          
          const boardSections = [
            { board: deckData.commanders || {}, isCommander: 1 },
            { board: deckData.mainboard || {}, isCommander: 0 },
            { board: deckData.sideboard || {}, isCommander: 0 },
            { board: deckData.companion || {}, isCommander: 0 },
            { board: deckData.signatureSpells || {}, isCommander: 0 },
            { board: deckData.attractions || {}, isCommander: 0 },
            { board: deckData.stickers || {}, isCommander: 0 }
          ];

          boardSections.forEach(({ board, isCommander }) => {
            Object.keys(board).forEach(name => {
              const cardObj = board[name];
              let price = 0.10;
              let scryfallId = null;
              if (cardObj && cardObj.card) {
                scryfallId = cardObj.card.scryfall_id || cardObj.card.id || null;
                if (cardObj.card.prices) {
                  const prices = cardObj.card.prices;
                  const usd = parseFloat(prices.usd) || parseFloat(prices.usd_foil) || parseFloat(prices.ck) || parseFloat(prices.ck_foil) || 0.10;
                  price = usd;
                }
              }
              if (isBasicLand(name) && !includeBasicLands) {
                price = 0.00;
              }
              const qty = cardObj.quantity || 1;
              if (cardsMap[name]) {
                cardsMap[name].qty += qty;
                if (isCommander) cardsMap[name].isCommander = 1;
              } else {
                cardsMap[name] = { price, qty, scryfallId, isCommander, customTag: cardObj.customCategory || null };
              }
            });
          });

          decksToProcess.push({
            publicId: deckIdMox,
            moxfieldUrl,
            name: deckData.name || moxDeck.name || "Moxfield Deck",
            includeBasicLands,
            cardsMap,
            commanders,
            format: deckFormat,
            existingId: existingDeck ? existingDeck.id : null
          });
        } catch (deckErr) {
          console.error(`Failed to fetch details for deck ${moxDeck.name || deckIdMox}:`, deckErr);
          skippedDecks.push({ name: moxDeck.name || 'Moxfield Deck', error: `Fetch failed: ${deckErr.message}` });
        }
      }));
    }

    // 2. Resolve all unique card names across all decks in a single batch
    const allCardNamesSet = new Set();
    decksToProcess.forEach(d => {
      Object.keys(d.cardsMap).forEach(name => allCardNamesSet.add(name));
    });
    const allCardNames = [...allCardNamesSet];
    console.log(`Resolving details for ${allCardNames.length} unique cards in bulk...`);
    const resolvedDetails = await resolveCardDetailsBatch(allCardNames);

    const importedDecks = [];
    const activeSeason = await db.get("SELECT id FROM seasons WHERE is_active = 1");

    // 3. Write each deck and its cards to DB inside a fast transaction
    await db.run("BEGIN TRANSACTION");
    try {
      for (const d of decksToProcess) {
        const deckId = d.existingId || ('d_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9));
        
        let totalPrice = 0;
        const cardNamesWithPrices = Object.keys(d.cardsMap).map(name => {
          const card = d.cardsMap[name];
          const details = resolvedDetails[name];
          if (details) {
            if (details.price !== undefined) card.price = details.price;
            if (details.scryfallId && !card.scryfallId) card.scryfallId = details.scryfallId;
          }
          if (isBasicLand(name) && !d.includeBasicLands) {
            card.price = 0.00;
          }
          totalPrice += (card.price * card.qty);
          return {
            name,
            price: card.price,
            qty: card.qty,
            scryfallId: card.scryfallId,
            isCommander: card.isCommander,
            customTag: card.customTag
          };
        });

        totalPrice = parseFloat(totalPrice.toFixed(2));
        const featuredCardName = computeFeaturedCard(d.commanders, cardNamesWithPrices);

        if (d.existingId) {
          await db.run(
            `UPDATE decks SET player_id = ?, moxfield_url = COALESCE(moxfield_url, ?), deck_name = ?, cheapest_total_price = ?, last_checked = CURRENT_TIMESTAMP, featured_card_name = ?, include_basic_lands_in_price = ?, format = ?
             WHERE id = ? AND player_id = ?`,
            [req.session.player.id, d.moxfieldUrl, d.name, totalPrice, featuredCardName, d.includeBasicLands ? 1 : 0, d.format, deckId, req.session.player.id]
          );
        } else {
          await db.run(
            `INSERT INTO decks (id, player_id, moxfield_url, deck_name, cheapest_total_price, last_checked, is_legal, budget_limit, featured_card_name, include_basic_lands_in_price, is_public, format)
             VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, 0, null, ?, ?, 0, ?)`,
            [deckId, req.session.player.id, d.moxfieldUrl, d.name, totalPrice, featuredCardName, d.includeBasicLands ? 1 : 0, d.format]
          );
        }

        // Save cards in bulk
        await db.run("DELETE FROM deck_cards WHERE deck_id = ?", [deckId]);
        
        if (cardNamesWithPrices.length > 0) {
          const placeholders = cardNamesWithPrices.map(() => "(?, ?, ?, ?, ?, ?, ?)").join(", ");
          const flatParams = [];
          cardNamesWithPrices.forEach(c => {
            flatParams.push(deckId, c.name, c.price, c.qty, c.scryfallId, c.isCommander, c.customTag);
          });
          await db.run(
            `INSERT INTO deck_cards (deck_id, card_name, cheapest_card_price, quantity, scryfall_id, is_commander, custom_tag) VALUES ${placeholders}`,
            flatParams
          );
        }

        // Initialize stats
        if (activeSeason) {
          await db.run(
            SQL_INIT_DECK_STATS,
            [deckId, activeSeason.id]
          );
        }

        const validation = await validateDeckLegality(deckId);
        const isLegal = validation.isLegal ? 1 : 0;
        const legalityReason = validation.reason || null;

        await db.run(
          "UPDATE decks SET is_legal = ?, legality_reason = ? WHERE id = ?",
          [isLegal, legalityReason, deckId]
        );

        importedDecks.push({
          name: d.name,
          moxfieldUrl: d.moxfieldUrl,
          totalPrice,
          isLegal: isLegal === 1,
          legalityReason
        });
      }
      await db.run("COMMIT");
    } catch (txErr) {
      await db.run("ROLLBACK");
      throw txErr;
    }

    res.json({
      success: true,
      importedCount: importedDecks.length,
      importedDecks,
      skippedDecks,
      message: `Successfully imported/updated ${importedDecks.length} decks.`
    });

  } catch (e) {
    console.error("Moxfield Account Import error:", e);
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.get('/api/decks/reprice-init/:deckId', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  const { deckId } = req.params;
  const playerId = req.session.player.id;
  try {
    // Check if deck is locked because pairings have been generated for the active season
    const activePairings = await db.get(`
      SELECT 1 FROM active_roster ar
      JOIN seasons s ON s.is_active = 1
      JOIN pods p ON p.season_id = s.id
      WHERE ar.deck_id = ?
    `, [deckId]);

    if (activePairings) {
      return res.status(400).json({ error: "Deck is locked. You cannot update a deck during an active tournament." });
    }

    // Ownership-scoped: a caller can only reprice (and thereby delete/rewrite) their OWN deck.
    const deck = await db.get("SELECT * FROM decks WHERE id = ? AND player_id = ?", [deckId, playerId]);
    if (!deck) return res.status(404).json({ error: "Deck not found." });

    // Handle manually created or pasted text decks (without a real Moxfield URL)
    if (!deck.moxfield_url || !deck.moxfield_url.includes('moxfield.com/decks/')) {
      // Get all current cards in this deck from local db
      const localCards = await db.query(
        "SELECT card_name, quantity, scryfall_id, is_commander, custom_tag FROM deck_cards WHERE deck_id = ?",
        [deckId]
      );
      
      const cardNames = localCards.map(c => c.card_name);
      const resolvedDetails = await resolveCardDetailsBatch(cardNames);
      
      // Update local card prices
      await db.run("BEGIN TRANSACTION");
      try {
        for (let card of localCards) {
          const details = resolvedDetails[card.card_name] || {};
          const price = details.price || 0.10;
          const scryfallId = details.scryfallId || card.scryfall_id;
          const officialName = details.name || card.card_name;
          await db.run(
            "UPDATE deck_cards SET card_name = ?, cheapest_card_price = ?, scryfall_id = ? WHERE deck_id = ? AND card_name = ?",
            [officialName, price, scryfallId, deckId, card.card_name]
          );
        }
        await db.run("COMMIT");
      } catch (writeErr) {
        await db.run("ROLLBACK");
        throw writeErr;
      }
      
      return res.json({ success: true, cardNames: cardNames, deckName: deck.deck_name });
    }

    // Fetch Moxfield public deck details to sync card changes if Moxfield URL exists
    const match = deck.moxfield_url.match(/moxfield\.com\/decks\/([a-zA-Z0-9_-]+)/);
    if (!match) return res.status(400).json({ error: "Invalid Moxfield URL structure." });
    
    const deckIdMox = match[1];
    const moxUrl = `https://api.moxfield.com/v2/decks/all/${deckIdMox}`;
    const deckData = await fetchMoxfieldJson(moxUrl);

    const includeBasicLands = deckData.includeBasicLandsInPrice === true;
    const allCardsMap = {};
    
    const boardSections = [
      { board: deckData.commanders || {}, isCommander: 1 },
      { board: deckData.mainboard || {}, isCommander: 0 },
      { board: deckData.sideboard || {}, isCommander: 0 },
      { board: deckData.companions || deckData.companion || {}, isCommander: 0 },
      { board: deckData.signatureSpells || {}, isCommander: 0 },
      { board: deckData.attractions || {}, isCommander: 0 },
      { board: deckData.stickers || {}, isCommander: 0 }
    ];

    boardSections.forEach(({ board, isCommander }) => {
      Object.keys(board).forEach(name => {
        const cardObj = board[name];
        let price = 0.10;
        let scryfallId = null;
        if (cardObj && cardObj.card) {
          scryfallId = cardObj.card.scryfall_id || cardObj.card.id || null;
          if (cardObj.card.prices) {
            const prices = cardObj.card.prices;
            const usd = parseFloat(prices.usd);
            const usdFoil = parseFloat(prices.usd_foil);
            const ck = parseFloat(prices.ck);
            const ckFoil = parseFloat(prices.ck_foil);
            
            let minPrice = Infinity;
            if (usd && usd < minPrice) minPrice = usd;
            if (usdFoil && usdFoil < minPrice) minPrice = usdFoil;
            if (minPrice === Infinity) {
              if (ck && ck < minPrice) minPrice = ck;
              if (ckFoil && ckFoil < minPrice) minPrice = ckFoil;
            }
            price = minPrice === Infinity ? 0.10 : minPrice;
          }
        }
        
        // Zero out basic lands if they shouldn't be included
        if (isBasicLand(name) && !includeBasicLands) {
          price = 0.00;
        }
        
        const qty = cardObj.quantity || 1;
        if (allCardsMap[name]) {
          allCardsMap[name].qty += qty;
          if (isCommander) allCardsMap[name].isCommander = 1;
        } else {
          allCardsMap[name] = { price, qty, scryfallId, isCommander, customTag: cardObj.customCategory || null };
        }
      });
    });

    const cardNamesWithPrices = Object.keys(allCardsMap).map(name => {
      return {
        name,
        price: allCardsMap[name].price,
        qty: allCardsMap[name].qty,
        scryfallId: allCardsMap[name].scryfallId,
        isCommander: allCardsMap[name].isCommander || 0,
        customTag: allCardsMap[name].customTag || null
      };
    });

    // Resolve details to get official names and IDs
    const cardNames = cardNamesWithPrices.map(c => c.name);
    const resolvedDetails = await resolveCardDetailsBatch(cardNames);
    
    cardNamesWithPrices.forEach(card => {
      const details = resolvedDetails[card.name];
      if (details) {
        if (details.name) card.name = details.name; // Use official resolved name
        if (details.price !== undefined) card.price = details.price;
        if (details.scryfallId) card.scryfallId = details.scryfallId;
      }
      // Zero out basic lands if they shouldn't be included
      if (isBasicLand(card.name) && !includeBasicLands) {
        card.price = 0.00;
      }
    });

    // Delete existing deck cards, and insert fresh list with Moxfield price as fallback, correct quantity and scryfallId
    await db.run("DELETE FROM deck_cards WHERE deck_id = ?", [deckId]);
    for (let card of cardNamesWithPrices) {
      await db.run(
        "INSERT INTO deck_cards (deck_id, card_name, cheapest_card_price, quantity, scryfall_id, is_commander, custom_tag) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [deckId, card.name, card.price, card.qty, card.scryfallId, card.isCommander, card.customTag]
      );
    }

    await db.run(
      "UPDATE decks SET deck_name = ?, include_basic_lands_in_price = ? WHERE id = ?",
      [deckData.name || deck.deck_name, includeBasicLands ? 1 : 0, deckId]
    );

    res.json({ success: true, cardNames: cardNamesWithPrices.map(c => c.name), deckName: deckData.name || deck.deck_name });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.post('/api/decks/reprice-card', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  const { deckId, cardName } = req.body;
  const playerId = req.session.player.id;
  try {
    // Ownership check before touching this deck's card rows.
    const ownedDeck = await db.get("SELECT id FROM decks WHERE id = ? AND player_id = ?", [deckId, playerId]);
    if (!ownedDeck) return res.status(404).json({ error: "Deck not found." });

    // Retrieve the price directly from what was initialized from Moxfield.
    //
    // LOWER() on both sides: this was an exact `card_name = ?` match, so a caller whose casing
    // differed from the stored row found nothing, fell through to the 0.10 default, and then wrote
    // that 10c into `card_price_cache` -- which is shared, so one mis-cased reprice priced the card
    // at 10c for every user and every deck until something overwrote it.
    const current = await db.get(
      "SELECT cheapest_card_price FROM deck_cards WHERE deck_id = ? AND LOWER(card_name) = LOWER(?)",
      [deckId, cardName]
    );
    const price = current ? current.cheapest_card_price : 0.10;
    
    // Save to card cache so other views and tickers are fed
    await db.run(SQL_CACHE_CARD_PRICE, [cardName, price]);

    res.json({ success: true, cardName, price });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.post('/api/decks/reprice-finalize/:deckId', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  const { deckId } = req.params;
  const playerId = req.session.player.id;
  try {
    // Ownership check — only the deck owner may finalize its pricing/legality.
    const ownedDeck = await db.get("SELECT id FROM decks WHERE id = ? AND player_id = ?", [deckId, playerId]);
    if (!ownedDeck) return res.status(404).json({ error: "Deck not found." });

    const result = await db.get("SELECT SUM(cheapest_card_price * quantity) as total FROM deck_cards WHERE deck_id = ?", [deckId]);
    const totalPrice = parseFloat((result.total || 0).toFixed(2));

    // Validate deck legality against all active rules (banlist, rarities, colors, budget)
    const validation = await validateDeckLegality(deckId);
    const isLegal = validation.isLegal ? 1 : 0;
    const legalityReason = validation.reason || null;

    await db.run(
      "UPDATE decks SET cheapest_total_price = ?, last_checked = CURRENT_TIMESTAMP, is_legal = ?, legality_reason = ? WHERE id = ? AND player_id = ?",
      [totalPrice, isLegal, legalityReason, deckId, playerId]
    );

    res.json({ success: true, totalPrice, isLegal: isLegal === 1, reason: legalityReason });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// HELPER: Fetch card tags from Scryfall Tagger
async function fetchCardTags(cardName, scryfallId) {
  // 1. Check local cache first
  try {
    const cached = await db.get("SELECT tags FROM scryfall_card_tags WHERE card_name = ?", [cardName]);
    if (cached) {
      console.log(`[Auto Tag] Found cached tags for: ${cardName}`);
      return JSON.parse(cached.tags || '[]');
    }
  } catch (e) {
    console.error("Local tags cache lookup failed:", e);
  }

  // 2. Wrap network operations with a strict 1.5s timeout so auto-tagging never hangs
  const timeoutPromise = new Promise(resolve => setTimeout(() => resolve([]), 1500));
  const fetchPromise = (async () => {
    let setCode = null;
    let collectorNumber = null;

    try {
      let cardData = null;
      if (scryfallId) {
        cardData = await fetchJson(`https://api.scryfall.com/cards/${scryfallId}`);
      } else {
        cardData = await fetchJson(`https://api.scryfall.com/cards/named?exact=${encodeURIComponent(cardName)}`);
      }

      if (cardData) {
        setCode = cardData.set;
        collectorNumber = cardData.collector_number;
      }
    } catch (err) {
      console.error(`[Auto Tag] Failed to resolve Scryfall metadata for card ${cardName}:`, err.message);
    }

    if (!setCode || !collectorNumber) {
      return [];
    }

    let tags = [];
    try {
      const taggerUrl = `https://tagger.scryfall.com/card/${setCode.toLowerCase()}/${collectorNumber.toLowerCase()}`;
      console.log(`[Auto Tag] Scraping tags from: ${taggerUrl}`);
      const html = await fetchHtml(taggerUrl);
      
      const metaMatch = html.match(/<meta name="description" content="([\s\S]+?)"\s*\/?>/i) || 
                        html.match(/<meta property="og:description" content="([\s\S]+?)"\s*\/?>/i);
                        
      if (metaMatch) {
        const description = metaMatch[1];
        const cardTagsIndex = description.indexOf("Card Tags:");
        if (cardTagsIndex !== -1) {
          const tagsText = description.substring(cardTagsIndex);
          tags = [...tagsText.matchAll(/(?:★|•)\s*([^\r\n"•★]+)/g)].map(m => m[1].trim());
        }
      }
    } catch (err) {
      console.error(`[Auto Tag] Failed to fetch/parse tagger page for card ${cardName}:`, err.message);
    }

    try {
      // Dialect-safe upsert keyed on card_name (INSERT OR REPLACE is SQLite-only).
      const upsertSql = db.isPostgres
        ? "INSERT INTO scryfall_card_tags (card_name, tags, last_updated) VALUES (?, ?, CURRENT_TIMESTAMP) ON CONFLICT (card_name) DO UPDATE SET tags = EXCLUDED.tags, last_updated = CURRENT_TIMESTAMP"
        : "INSERT OR REPLACE INTO scryfall_card_tags (card_name, tags, last_updated) VALUES (?, ?, CURRENT_TIMESTAMP)";
      await db.run(upsertSql, [cardName, JSON.stringify(tags)]);
    } catch (e) {
      console.error("Failed to save parsed tags to cache:", e);
    }

    return tags;
  })();

  return Promise.race([fetchPromise, timeoutPromise]);
}

// HELPER: Infinite Combo Database & Detector
const INFINITE_COMBO_DATABASE = [
  { name: "Combo: Heliod + Walking Ballista", cards: ["Heliod, Sun-Crowned", "Walking Ballista"] },
  { name: "Combo: Thassa's Oracle + Demonic Consultation", cards: ["Thassa's Oracle", "Demonic Consultation"] },
  { name: "Combo: Thassa's Oracle + Tainted Pact", cards: ["Thassa's Oracle", "Tainted Pact"] },
  { name: "Combo: Peregrine Drake + Deadeye Navigator", cards: ["Peregrine Drake", "Deadeye Navigator"] },
  { name: "Combo: Hazel's Brewmaster + Devoted Druid", cards: ["Hazel's Brewmaster", "Devoted Druid"] },
  { name: "Combo: Chain of Smog + Witherbloom Apprentice", cards: ["Chain of Smog", "Witherbloom Apprentice"] },
  { name: "Combo: Chain of Smog + Professor Onyx", cards: ["Chain of Smog", "Professor Onyx"] },
  { name: "Combo: Kiki-Jiki + Zealous Conscripts", cards: ["Kiki-Jiki, Mirror Breaker", "Zealous Conscripts"] },
  { name: "Combo: Kiki-Jiki + Deceiver Exarch", cards: ["Kiki-Jiki, Mirror Breaker", "Deceiver Exarch"] },
  { name: "Combo: Kiki-Jiki + Pestermite", cards: ["Kiki-Jiki, Mirror Breaker", "Pestermite"] },
  { name: "Combo: Kiki-Jiki + Felidar Guardian", cards: ["Kiki-Jiki, Mirror Breaker", "Felidar Guardian"] },
  { name: "Combo: Splinter Twin + Deceiver Exarch", cards: ["Splinter Twin", "Deceiver Exarch"] },
  { name: "Combo: Splinter Twin + Pestermite", cards: ["Splinter Twin", "Pestermite"] },
  { name: "Combo: Dualcaster Mage + Twinflame", cards: ["Dualcaster Mage", "Twinflame"] },
  { name: "Combo: Dualcaster Mage + Heat Shimmer", cards: ["Dualcaster Mage", "Heat Shimmer"] },
  { name: "Combo: Sanguine Bond + Exquisite Blood", cards: ["Sanguine Bond", "Exquisite Blood"] },
  { name: "Combo: Basalt Monolith + Rings of Brighthearth", cards: ["Basalt Monolith", "Rings of Brighthearth"] },
  { name: "Combo: Basalt Monolith + Forsaken Monument", cards: ["Basalt Monolith", "Forsaken Monument"] },
  { name: "Combo: Grim Monolith + Power Artifact", cards: ["Grim Monolith", "Power Artifact"] },
  { name: "Combo: Phyrexian Altar + Gravecrawler", cards: ["Phyrexian Altar", "Gravecrawler"] },
  { name: "Combo: Ashnod's Altar + Nim Deathmantle", cards: ["Ashnod's Altar", "Nim Deathmantle"] },
  { name: "Combo: Painter's Servant + Grindstone", cards: ["Painter's Servant", "Grindstone"] },
  { name: "Combo: Mindcrank + Bloodchief Ascension", cards: ["Mindcrank", "Bloodchief Ascension"] },
  { name: "Combo: Mindcrank + Duskmantle Guildmage", cards: ["Mindcrank", "Duskmantle Guildmage"] },
  { name: "Combo: Freed from the Real + Bloom Tender", cards: ["Freed from the Real", "Bloom Tender"] },
  { name: "Combo: Freed from the Real + Faeburrow Elder", cards: ["Freed from the Real", "Faeburrow Elder"] },
  { name: "Combo: Pemmin's Aura + Bloom Tender", cards: ["Pemmin's Aura", "Bloom Tender"] },
  { name: "Combo: Pemmin's Aura + Faeburrow Elder", cards: ["Pemmin's Aura", "Faeburrow Elder"] },
  { name: "Combo: Sensei's Divining Top + Bolas's Citadel", cards: ["Sensei's Divining Top", "Bolas's Citadel"] },
  { name: "Combo: Godo + Helm of the Host", cards: ["Godo, Bandit Warlord", "Helm of the Host"] },
  { name: "Combo: Malcolm + Glint-Horn Buccaneer", cards: ["Malcolm, Keen-Eyed Navigator", "Glint-Horn Buccaneer"] },
  { name: "Combo: Niv-Mizzet + Curiosity", cards: ["Niv-Mizzet, Parun", "Curiosity"] },
  { name: "Combo: Niv-Mizzet + Curiosity", cards: ["Niv-Mizzet, the Firemind", "Curiosity"] },
  { name: "Combo: Niv-Mizzet + Ophidian Eye", cards: ["Niv-Mizzet, Parun", "Ophidian Eye"] },
  { name: "Combo: Niv-Mizzet + Tandem Lookout", cards: ["Niv-Mizzet, Parun", "Tandem Lookout"] },
  { name: "Combo: Stella Lee + Twisted Fealty", cards: ["Stella Lee, Wild Card", "Twisted Fealty"] },
  { name: "Combo: Earthcraft + Squirrel Nest", cards: ["Earthcraft", "Squirrel Nest"] }
];

function normalizeCardName(name) {
  return (name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function detectInfiniteCombos(deckCardNames) {
  const cardSet = new Set((deckCardNames || []).map(normalizeCardName));
  const comboTagsMap = {};

  INFINITE_COMBO_DATABASE.forEach(combo => {
    const hasAllPieces = combo.cards.every(c => cardSet.has(normalizeCardName(c)));
    if (hasAllPieces) {
      combo.cards.forEach(c => {
        const norm = normalizeCardName(c);
        if (!comboTagsMap[norm]) comboTagsMap[norm] = new Set();
        comboTagsMap[norm].add(combo.name);
      });
    }
  });

  return comboTagsMap;
}

function categorizeCardByTags(cardName, typeLine, tags = [], oracleText = '') {
  const matchedTags = new Set();
  const type = (typeLine || '').toLowerCase();
  const oracle = (oracleText || '').toLowerCase();
  const name = (cardName || '').toLowerCase().trim();

  // 0. High-Precision Functional Overrides for MTG Staples
  if (name === 'sol ring' || name === 'arcane signet' || name === 'mana crypt' || name === 'mana vault' || name === 'fellwar stone' || name === 'thought vessel' || name === 'mind stone' || name.includes('talisman of') || name.includes('signet') || name === 'cultivate' || name === 'kodama\'s reach' || name === 'farseek' || name === 'three visits' || name === 'nature\'s lore' || name === 'birds of paradise' || name === 'llanowar elves' || name === 'fyndhorn elves' || name === 'elvish mystic' || name === 'delighted halfling' || name === 'carpet of flowers' || name === 'dockside extortionist' || name === 'smothering tithe') {
    matchedTags.add('Ramp');
    return Array.from(matchedTags);
  }

  if (name === 'rhystic study' || name === 'mystic remora' || name === 'phyrexian arena' || name === 'sylvan library' || name === 'skullclamp' || name === 'esper sentinel' || name === 'ledger shredder' || name === 'ghostly pilferer' || name === 'syphon mind' || name.includes('nezahal') || name === 'black market connections') {
    matchedTags.add('Card Advantage');
    return Array.from(matchedTags);
  }

  if (name === 'swords to plowshares' || name === 'path to exile' || name === 'beast within' || name === 'generous gift' || name === 'chaos warp' || name === 'feed the swarm' || name === 'counterspell' || name === 'dovin\'s veto' || name === 'arcane denial' || name === 'fierce guardianship' || name === 'force of will' || name === 'swan song' || name === 'an offer you can\'t refuse' || name === 'deadly rollick' || name === 'snuff out' || name === 'infernal grasp' || name === 'assassin\'s trophy' || name === 'abrupt decay' || name === 'nature\'s claim' || name === 'strix serenade') {
    matchedTags.add('Single Target Removal');
    return Array.from(matchedTags);
  }

  if (name === 'toxic deluge' || name === 'blasphemous act' || name === 'wrath of god' || name === 'damnation' || name === 'cyclonic rift' || name === 'farewell' || name === 'vanquish the horde' || name === 'supreme verdict' || name === 'culling ritual' || name === 'day of black sun' || name === 'the meathook massacre') {
    matchedTags.add('Mass Removal');
    return Array.from(matchedTags);
  }

  if (name === 'demonic tutor' || name === 'vampiric tutor' || name === 'worldly tutor' || name === 'mystical tutor' || name === 'enlightened tutor' || name === 'gamble' || name === 'green sun\'s zenith' || name === 'finale of devastation') {
    matchedTags.add('Tutors');
    return Array.from(matchedTags);
  }

  // 0b. Wincons / Finishers (directive priority #2). Named staples + "you win"/"loses the
  // game"/extra-turn wording. Checked before removal/ramp so finishers aren't mislabeled.
  if (name === 'thassa\'s oracle' || name === 'approach of the second sun' || name === 'craterhoof behemoth' ||
      name === 'torment of hailfire' || name === 'expropriate' || name === 'koma, cosmos serpent' ||
      oracle.includes('you win the game') || oracle.includes('that player loses the game') ||
      oracle.includes('take an extra turn')) {
    matchedTags.add('Wincons/Finishers');
    return Array.from(matchedTags);
  }

  if (name === 'heroic intervention' || name === 'teferi\'s protection' || name === 'flawless maneuver' || name === 'lightning greaves' || name === 'swiftfoot boots' || name === 'clever concealment' || name === 'tamiyo\'s safekeeping' || name === 'veil of summer' || name === 'deflecting swat' || name === 'boros charm') {
    matchedTags.add('Protection');
    return Array.from(matchedTags);
  }

  // 1. Tutors ('a instant'/'a enchantment' were ungrammatical dead branches — 'an' covers them)
  if (oracle.includes('search your library for a card') || oracle.includes('search your library for an') || oracle.includes('search your library for a creature') || oracle.includes('search your library for a sorcery')) {
    matchedTags.add('Tutors');
  }

  // 2. Stax — broadened to the common phrasings (Winter Orb "don't untap", Rule of Law
  // "can't cast more than", Grand Arbiter "cost {N} more to cast", global "players can't").
  if (oracle.includes('spells cost {') || oracle.includes('opponents can\'t cast') || oracle.includes('can\'t untap') ||
      oracle.includes('don\'t untap') || oracle.includes('players can\'t') || oracle.includes('can\'t be cast') ||
      oracle.includes('more to cast')) {
    matchedTags.add('Stax');
  }

  // 3. Mass Removal vs Single Target Removal
  const isMass = oracle.includes('destroy all') || oracle.includes('exile all') || oracle.includes('each creature gets -') || oracle.includes('all creatures get -') || oracle.includes('destroy all nonland') || oracle.includes('return all') || oracle.includes('damage to each creature') || oracle.includes('each player sacrifices') || oracle.includes('sacrifices all');
  if (isMass) {
    matchedTags.add('Mass Removal');
  } else if (oracle.includes('destroy target') || oracle.includes('exile target') || oracle.includes('counter target spell') || oracle.includes('return target permanent') || (oracle.includes('deal') && oracle.includes('damage to target'))) {
    matchedTags.add('Single Target Removal');
  }

  // 4. Protection
  if (oracle.includes('permanents you control gain') || oracle.includes('creatures you control gain') || oracle.includes('you gain hexproof') || oracle.includes('equipped creature has hexproof') || oracle.includes('equipped creature has shroud')) {
    matchedTags.add('Protection');
  }

  // 5. Ramp
  const isLand = type.includes('land');
  if (!isLand && (oracle.includes('add {') || oracle.includes('add one mana') || oracle.includes('search your library for a land') || oracle.includes('you may play an additional land'))) {
    matchedTags.add('Ramp');
  }

  // 6. Card Advantage vs Card Selection
  if (oracle.includes('draw two cards') || oracle.includes('draw three cards') || oracle.includes('draw cards equal') || (oracle.includes('whenever') && oracle.includes('draw a card')) || oracle.includes('at the beginning of your upkeep, draw')) {
    matchedTags.add('Card Advantage');
  } else if (oracle.includes('look at the top') || oracle.includes('scry') || oracle.includes('surveil') || oracle.includes('draw a card, then discard')) {
    matchedTags.add('Card Selection');
  }

  // 7. Reanimation & Recursion (include the "onto the battlefield" wording — Reanimate,
  // Animate Dead, Necromancy — plus named aura reanimators)
  if (oracle.includes('from a graveyard to the battlefield') || oracle.includes('from your graveyard to the battlefield') ||
      oracle.includes('from a graveyard onto the battlefield') || oracle.includes('from your graveyard onto the battlefield') ||
      name === 'animate dead' || name === 'necromancy' || name === 'dance of the dead') {
    matchedTags.add('Reanimation');
  } else if (oracle.includes('from your graveyard to your hand')) {
    matchedTags.add('Recursion');
  }

  // 8. Graveyard Fillers & Sacrifice Outlets
  if (oracle.includes('mill ') || oracle.includes('cards into your graveyard')) {
    matchedTags.add('Graveyard Fillers');
  }
  if (oracle.includes('sacrifice a creature:') || oracle.includes('sacrifice a permanent:')) {
    matchedTags.add('Sacrifice Outlets');
  }

  // 9. Tokens & Swarm
  if (oracle.includes('populate') || oracle.includes('create a 1/1') || oracle.includes('create a 2/2') || oracle.includes('create a 3/3') || oracle.includes('create a 4/4') || oracle.includes('create X') || oracle.includes('tokens you control')) {
    matchedTags.add('Tokens & Swarm');
  }

  // 10. Equipment & Auras
  if (type.includes('equipment') || type.includes('aura') || oracle.includes('equipped creature') || oracle.includes('enchanted creature')) {
    matchedTags.add('Equipment & Auras');
  }

  // 11. Archetype Engines
  if (type.includes('enchantment') && matchedTags.size === 0) {
    matchedTags.add('Enchantments');
  }
  if (oracle.includes('landfall')) {
    matchedTags.add('Landfall');
  }
  if ((oracle.includes('instant') || oracle.includes('sorcery')) && (oracle.includes('whenever you cast') || oracle.includes('magecraft') || oracle.includes('copy target instant'))) {
    matchedTags.add('Spellslinger');
  }

  // Blink & ETB (Battlefield exile and return ONLY; excludes Reanimation from graveyard!)
  const isReanimation = matchedTags.has('Reanimation') || oracle.includes('from a graveyard') || oracle.includes('from your graveyard');
  if (!isReanimation && oracle.includes('exile') && oracle.includes('return') && (oracle.includes('to the battlefield') || oracle.includes('battlefield under'))) {
    matchedTags.add('Blink & ETB');
  }

  // 12. Utility Lands vs Lands (Fetch lands belong ONLY in Lands, never Utility Lands)
  if (isLand) {
    // Explicit fetch-land list (directive rule 13) — name substrings like 'mire'/'tarn'
    // wrongly caught utility lands (Miren, Tarnished Citadel). The 'pay 1 life, sacrifice'
    // oracle clause stays as the only heuristic.
    const FETCH_LANDS = new Set([
      'flooded strand', 'polluted delta', 'bloodstained mire', 'wooded foothills', 'windswept heath',
      'marsh flats', 'scalding tarn', 'verdant catacombs', 'arid mesa', 'misty rainforest',
      'prismatic vista', 'fabled passage'
    ]);
    const isFetchLand = FETCH_LANDS.has(name) || oracle.includes('pay 1 life, sacrifice');
    
    const isUtilityLand = !isFetchLand && !type.includes('basic land') && (
      oracle.includes('dredge') || oracle.includes('no maximum hand size') ||
      oracle.includes('exile target card from a graveyard') || oracle.includes('destroy target land') ||
      oracle.includes('prevent all combat damage') || oracle.includes('can\'t be blocked') ||
      name === 'dakmor salvage' || name === 'reliquary tower' || name === 'urza\'s saga' || name === 'bojuka bog' || name === 'strip mine' || name === 'wasteland' || name === 'maze of ith' || name === 'rogue\'s passage' || name === 'high market'
    );
    if (isUtilityLand) {
      matchedTags.add('Utility Lands');
    }
    matchedTags.add('Lands');
  }

  // Fallback: Unique
  if (matchedTags.size === 0) {
    if (isLand) {
      matchedTags.add('Lands');
    } else {
      matchedTags.add('Unique');
    }
  }

  return Array.from(matchedTags);
}

app.post('/api/decks/:deckId/autotag', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  const { deckId } = req.params;
  const playerId = req.session.player.id;

  try {
    const deck = await db.get("SELECT * FROM decks WHERE id = ? AND player_id = ?", [deckId, playerId]);
    if (!deck) return res.status(404).json({ error: "Deck not found." });

    const scNameCol = db.isPostgres ? "sc.name" : "sc.card_name";
    const cards = await db.query(
      `SELECT dc.card_name, dc.scryfall_id, sc.type_line, sc.oracle_text
       FROM deck_cards dc
       LEFT JOIN scryfall_cards sc ON LOWER(dc.card_name) = LOWER(${scNameCol})
       WHERE dc.deck_id = ?`,
      [deckId]
    );
    if (cards.length === 0) {
      return res.json({ success: true, count: 0 });
    }

    const deckCardNames = cards.map(c => c.card_name);
    const comboMap = detectInfiniteCombos(deckCardNames);

    let tagCount = 0;
    for (const card of cards) {
      const cardName = card.card_name;
      const scryfallId = card.scryfall_id;
      const typeLine = card.type_line;
      const oracleText = card.oracle_text;
      
      // categorizeCardByTags ignores the scraped tags param, so the ~1.5s-per-card
      // Scryfall/Tagger network fetch was pure waste (1-2 min per deck). Removed.
      const customTagArray = categorizeCardByTags(cardName, typeLine, [], oracleText);

      // Inject detected infinite combo tags for this card if present
      const detectedCombos = comboMap[normalizeCardName(cardName)];
      if (detectedCombos) {
        detectedCombos.forEach(comboTag => {
          if (!customTagArray.includes(comboTag)) {
            customTagArray.unshift(comboTag);
          }
        });
      }

      // If customTagArray contains any real functional/combo tag, remove 'Unique'
      if (customTagArray.length > 1 && customTagArray.includes('Unique')) {
        const uIdx = customTagArray.indexOf('Unique');
        if (uIdx !== -1) customTagArray.splice(uIdx, 1);
      }

      const tagValue = JSON.stringify(customTagArray);
      
      await db.run(
        "UPDATE deck_cards SET custom_tag = ? WHERE deck_id = ? AND card_name = ?",
        [tagValue, deckId, cardName]
      );
      tagCount++;
    }

    res.json({ success: true, count: tagCount });
  } catch (e) {
    console.error("Auto-tagging endpoint failed:", e);
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.post('/api/decks/:deckId/reload-cheapest', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  const { deckId } = req.params;
  const playerId = req.session.player.id;

  try {
    const deck = await db.get("SELECT * FROM decks WHERE id = ? AND player_id = ?", [deckId, playerId]);
    if (!deck) return res.status(404).json({ error: "Deck not found." });

    const cards = await db.query("SELECT card_name, quantity, is_commander, custom_tag FROM deck_cards WHERE deck_id = ?", [deckId]);
    if (cards.length === 0) {
      return res.json({ success: true, totalPrice: 0 });
    }

    const cardNames = cards.map(c => c.card_name);
    const resolvedBatch = await resolveCardDetailsBatch(cardNames);
    const updatedCards = [];

    for (const card of cards) {
      const cardName = card.card_name;
      const details = resolvedBatch[cardName] || {};
      let price = isBasicLand(cardName) && deck.include_basic_lands_in_price !== 1 ? 0.00 : (details.price !== undefined ? details.price : 0.15);
      let scryfallId = details.scryfallId || null;

      await db.run(
        "UPDATE deck_cards SET cheapest_card_price = ?, scryfall_id = ? WHERE deck_id = ? AND card_name = ?",
        [price, scryfallId, deckId, cardName]
      );

      updatedCards.push({ cardName, price, scryfallId });
    }

    const result = await db.get("SELECT SUM(cheapest_card_price * quantity) as total FROM deck_cards WHERE deck_id = ?", [deckId]);
    const totalPrice = parseFloat((result.total || 0).toFixed(2));
    
    const validation = await validateDeckLegality(deckId);
    const isLegal = validation.isLegal ? 1 : 0;
    const legalityReason = validation.reason || null;

    await db.run(
      "UPDATE decks SET cheapest_total_price = ?, last_checked = CURRENT_TIMESTAMP, is_legal = ?, legality_reason = ? WHERE id = ?",
      [totalPrice, isLegal, legalityReason, deckId]
    );

    res.json({ success: true, totalPrice, isLegal: isLegal === 1, reason: legalityReason, updatedCards });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.post('/api/decks/:deckId/reprice-card-cheapest', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  const { deckId } = req.params;
  const { cardName } = req.body;
  const playerId = req.session.player.id;

  if (!cardName) return res.status(400).json({ error: "Card name is required." });

  try {
    const deck = await db.get("SELECT * FROM decks WHERE id = ? AND player_id = ?", [deckId, playerId]);
    if (!deck) return res.status(404).json({ error: "Deck not found." });

    const searchUrl = `https://api.scryfall.com/cards/search?q=!%22${encodeURIComponent(cardName)}%22&unique=prints`;
    
    let price = 0.05;
    let scryfallId = null;

    try {
      const result = await fetchJson(searchUrl);
      const prints = result.data || [];

      const legalPrints = prints.filter(p => {
        if (p.digital) return false;
        if (p.funny) return false;
        if (p.border_color === 'gold' || p.border_color === 'silver') return false;
        const leg = p.legalities || {};
        if (deck.format && deck.format !== 'custom') {
          const formatStatus = leg[deck.format];
          if (formatStatus !== 'legal' && formatStatus !== 'restricted') {
            return false;
          }
        }
        return true;
      });

      let cheapestPrint = null;
      let minPrice = Infinity;
      const printsToEvaluate = legalPrints.length > 0 ? legalPrints : prints;

      printsToEvaluate.forEach(p => {
        if (p.prices) {
          const usd = parseFloat(p.prices.usd);
          const usdFoil = parseFloat(p.prices.usd_foil);
          const usdEtched = parseFloat(p.prices.usd_etched);
          
          let pVal = Infinity;
          if (usd && usd < pVal) pVal = usd;
          if (usdFoil && usdFoil < pVal) pVal = usdFoil;
          if (usdEtched && usdEtched < pVal) pVal = usdEtched;

          if (pVal < minPrice) {
            minPrice = pVal;
            cheapestPrint = p;
          }
        }
      });

      if (cheapestPrint) {
        price = minPrice === Infinity ? 0.05 : minPrice;
        scryfallId = cheapestPrint.id;
      }
    } catch (err) {
      console.error(`Failed to fetch cheapest print for ${cardName}:`, err.message);
      const current = await db.get("SELECT cheapest_card_price, scryfall_id FROM deck_cards WHERE deck_id = ? AND card_name = ?", [deckId, cardName]);
      if (current) {
        price = current.cheapest_card_price;
        scryfallId = current.scryfall_id;
      }
    }

    if (isBasicLand(cardName) && deck.include_basic_lands_in_price !== 1) {
      price = 0.00;
    }

    await db.run(
      "UPDATE deck_cards SET cheapest_card_price = ?, scryfall_id = ? WHERE deck_id = ? AND card_name = ?",
      [price, scryfallId, deckId, cardName]
    );

    res.json({ success: true, cardName, price, scryfallId });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// GET all public community decks for discover feed (Bulletproof atomic loading)
app.get(['/api/decks/discover', '/api/decks/public'], async (req, res) => {
  try {
    const decks = await db.query(`
      SELECT d.*, 
             COALESCE(p.store_nickname, 'Deck Builder') as creator_name, 
             p.avatar_url, 
             p.profile_commander
      FROM decks d
      LEFT JOIN players p ON d.player_id = p.id
      WHERE COALESCE(d.is_public, 1) = 1
      ORDER BY d.last_checked DESC
    `);
    
    const results = [];
    const currentPlayerId = req.session.player ? req.session.player.id : null;
    
    for (let deck of decks) {
      const cards = await db.query("SELECT card_name, quantity, custom_tag, 0 AS cheapest_card_price, scryfall_id, is_commander FROM deck_cards WHERE deck_id = ?", [deck.id]);
      const commanderCard = cards.find(c => c.is_commander === 1) || (cards.length > 0 ? cards[0] : null);
      const likesCount = await db.get("SELECT COUNT(*) as count FROM deck_likes WHERE deck_id = ?", [deck.id]);
      const clonesCount = await db.get("SELECT COUNT(*) as count FROM decks WHERE cloned_from_deck_id = ?", [deck.id]);
      const hasLiked = currentPlayerId ? await db.get("SELECT 1 FROM deck_likes WHERE deck_id = ? AND player_id = ?", [deck.id, currentPlayerId]) : null;
      const uniqueTags = [...new Set(cards.map(c => c.custom_tag).filter(Boolean))];
      
      results.push({
        id: deck.id,
        deckName: deck.deck_name,
        creatorName: deck.creator_name || 'Deck Builder',
        creatorAvatar: deck.avatar_url || '',
        creatorCommander: deck.profile_commander || '',
        price: Number(deck.cheapest_total_price || 0),
        isLegal: deck.is_legal === 1 || deck.is_legal === true,
        budgetLimit: deck.budget_limit,
        likes: likesCount ? Number(likesCount.count || 0) : 0,
        clones: clonesCount ? Number(clonesCount.count || 0) : 0,
        popularity: (likesCount ? Number(likesCount.count || 0) : 0) * 3 + (clonesCount ? Number(clonesCount.count || 0) : 0),
        hasLiked: !!hasLiked,
        commanderName: commanderCard ? commanderCard.card_name : "Unknown Commander",
        commanderScryfallId: commanderCard ? commanderCard.scryfall_id : null,
        tags: uniqueTags,
        customTags: JSON.parse(deck.custom_tags || '[]'),
        moxfieldUrl: deck.moxfield_url,
        originalCreator: deck.original_creator_name || null,
        legalityReason: deck.legality_reason || ''
      });
    }
    
    if (req.query.sort === 'trending') {
      results.sort((a, b) => b.popularity - a.popularity);
    }
    
    res.json(results);
  } catch (e) {
    console.error("Error in /api/decks/discover:", e);
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});


app.get('/api/decks/my-decks', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  try {
    const decks = await db.query(
      `SELECT d.*, ds.total_points, ds.total_kills, ds.total_wins, ds.total_matches,
              (SELECT card_name FROM deck_cards WHERE deck_id = d.id AND is_commander = 1 LIMIT 1) AS commander_name,
              (SELECT scryfall_id FROM deck_cards WHERE deck_id = d.id AND is_commander = 1 LIMIT 1) AS commander_scryfall_id,
              (SELECT scryfall_id FROM deck_cards WHERE deck_id = d.id AND card_name = d.featured_card_name LIMIT 1) AS featured_scryfall_id
       FROM decks d 
       LEFT JOIN deck_stats ds ON d.id = ds.deck_id
       WHERE d.player_id = ?`,
      [req.session.player.id]
    );
    res.json(decks || []);
  } catch (e) {
    console.error("Error in /api/decks/my-decks:", e);
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// High-speed Deck Caching Layer
const deckMetaCache = new Map();
const deckCardsCache = new Map();

function invalidateDeckCache(deckId) {
  if (!deckId) return;
  deckMetaCache.delete(deckId);
  deckCardsCache.delete(deckId);
}

// Many write paths change deck_cards without calling invalidateDeckCache, which left the Play
// table dealing an old list after a deck edit. Any write that touches a deck now empties both
// caches, before and after it runs, so a read racing the write can't re-cache the old list.
{
  const runUncached = db.run;
  const touchesDecks = /\bdeck_cards\b|\b(update|delete\s+from|insert\s+into)\s+decks\b/i;
  const clearDeckCaches = () => { deckMetaCache.clear(); deckCardsCache.clear(); };
  db.run = function runAndInvalidateDecks(sql, ...rest) {
    if (typeof sql !== 'string' || !touchesDecks.test(sql)) return runUncached.call(this, sql, ...rest);
    clearDeckCaches();
    return Promise.resolve(runUncached.call(this, sql, ...rest)).then(
      (r) => { clearDeckCaches(); return r; },
      (e) => { clearDeckCaches(); throw e; }
    );
  };
}

// A private deck's cards are for its owner only. Public decks stay readable by anyone.
// NULL counts as private, matching the Private badge on the deck list.
async function deckReadableBy(req, deckId) {
  const deck = await db.get("SELECT player_id, is_public FROM decks WHERE id = ?", [deckId]);
  if (!deck) return { found: false, ok: false };
  const ownerId = req.session && req.session.player ? req.session.player.id : null;
  const ok = Number(deck.is_public) === 1 || (ownerId != null && String(ownerId) === String(deck.player_id));
  return { found: true, ok };
}

// Atomic single-query deck details endpoint with embedded cards & stats
app.get('/api/decks/:deckId', async (req, res) => {
  const { deckId } = req.params;
  try {
    const access = await deckReadableBy(req, deckId);
    if (!access.found || !access.ok) return res.status(404).json({ error: "Deck not found" });
  } catch (e) {
    console.error("Error checking deck access:", e);
    return res.status(500).json({ error: "Internal server error." });
  }
  if (deckMetaCache.has(deckId)) {
    return res.json(deckMetaCache.get(deckId));
  }
  try {
    const deck = await db.get("SELECT * FROM decks WHERE id = ?", [deckId]);
    if (!deck) return res.status(404).json({ error: "Deck not found" });

    const scryfallIdCol = db.isPostgres ? "sc.id" : "sc.scryfall_id";
    const scryfallNameCol = db.isPostgres ? "sc.name" : "sc.card_name";
    const cards = await db.query(
      `SELECT dc.deck_id, dc.card_name, 
              COALESCE(NULLIF(MAX(pc.price), 0), NULLIF(MAX(dc.cheapest_card_price), 0), NULLIF(MAX(sc.price), 0), 0.15) AS cheapest_card_price, 
              MAX(dc.quantity) AS quantity, MAX(dc.is_commander) AS is_commander, MAX(dc.custom_tag) AS custom_tag,
              COALESCE(MAX(dc.scryfall_id), MAX(${scryfallIdCol})) AS scryfall_id,
              COALESCE(MAX(sc.type_line), MAX(dc.custom_tag), 'Card') AS type_line, 
              MAX(sc.oracle_text) AS oracle_text, MAX(sc.colors) AS colors, MAX(sc.cmc) AS cmc, MAX(sc.rarity) AS rarity
       FROM deck_cards dc
       LEFT JOIN scryfall_cards sc ON LOWER(dc.card_name) = LOWER(${scryfallNameCol})
       LEFT JOIN card_price_cache pc ON LOWER(dc.card_name) = LOWER(pc.card_name)
       WHERE dc.deck_id = ?
       GROUP BY dc.deck_id, dc.card_name
       ORDER BY MAX(dc.is_commander) DESC, dc.card_name ASC`,
      [deckId]
    );
    const commanderCard = cards.find(c => c.is_commander === 1) || (cards.length > 0 ? cards[0] : null);
    const stats = await db.get("SELECT * FROM deck_stats WHERE deck_id = ?", [deckId]);

    const result = {
      ...deck,
      cards: (cards || []).map(c => ({
        ...c,
        cheapest_card_price: parseFloat(c.cheapest_card_price) || 0.15
      })),
      commander: commanderCard ? { name: commanderCard.card_name, scryfallId: commanderCard.scryfall_id } : null,
      stats: stats || { total_points: 0, total_kills: 0, total_wins: 0, total_matches: 0 }
    };
    deckMetaCache.set(deckId, result);
    res.json(result);
  } catch (e) {
    console.error("Error in /api/decks/:deckId:", e);
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.get('/api/decks/:deckId/cards', async (req, res) => {
  const { deckId } = req.params;
  try {
    const access = await deckReadableBy(req, deckId);
    if (!access.found) return res.json([]);
    if (!access.ok) return res.status(404).json({ error: "Deck not found" });
  } catch (e) {
    console.error("Error checking deck access:", e);
    return res.status(500).json({ error: "Internal server error." });
  }
  if (deckCardsCache.has(deckId)) {
    return res.json(deckCardsCache.get(deckId));
  }
  if (deckMetaCache.has(deckId)) {
    const meta = deckMetaCache.get(deckId);
    if (meta && meta.cards) {
      deckCardsCache.set(deckId, meta.cards);
      return res.json(meta.cards);
    }
  }
  try {
    const scryfallIdCol = db.isPostgres ? "sc.id" : "sc.scryfall_id";
    const scryfallNameCol = db.isPostgres ? "sc.name" : "sc.card_name";
    const cards = await db.query(
      `SELECT dc.deck_id, dc.card_name, 
              COALESCE(NULLIF(MAX(pc.price), 0), NULLIF(MAX(dc.cheapest_card_price), 0), NULLIF(MAX(sc.price), 0), 0.15) AS cheapest_card_price, 
              MAX(dc.quantity) AS quantity, MAX(dc.is_commander) AS is_commander, MAX(dc.custom_tag) AS custom_tag,
              COALESCE(MAX(dc.scryfall_id), MAX(${scryfallIdCol})) AS scryfall_id,
              COALESCE(MAX(sc.type_line), MAX(dc.custom_tag), 'Card') AS type_line, 
              MAX(sc.oracle_text) AS oracle_text, MAX(sc.colors) AS colors, MAX(sc.cmc) AS cmc, MAX(sc.rarity) AS rarity
       FROM deck_cards dc
       LEFT JOIN scryfall_cards sc ON LOWER(dc.card_name) = LOWER(${scryfallNameCol})
       LEFT JOIN card_price_cache pc ON LOWER(dc.card_name) = LOWER(pc.card_name)
       WHERE dc.deck_id = ?
       GROUP BY dc.deck_id, dc.card_name
       ORDER BY MAX(dc.is_commander) DESC, dc.card_name ASC`,
      [deckId]
    );
    const result = cards || [];
    deckCardsCache.set(deckId, result);
    res.json(result);
  } catch (e) {
    console.error("Error in /api/decks/:deckId/cards:", e);
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// NOTE: the archiving (soft-delete/recovery) DELETE /api/decks/:deckId handler is defined
// later in this file. The earlier non-archiving duplicate was removed so the recoverable
// version actually runs (Express dispatches the first matching route).

app.post('/api/decks/:deckId/cards', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });

  const { deckId } = req.params;
  const { name, price, scryfallId } = req.body || {};
  if (!name || typeof name !== 'string') {
    return res.status(400).json({ error: "Card name is required." });
  }

  try {
    const deck = await db.get(
      "SELECT id FROM decks WHERE id = ? AND player_id = ?",
      [deckId, req.session.player.id]
    );
    if (!deck) return res.status(404).json({ error: "Deck not found." });

    const normalizedPrice = Number.isFinite(Number(price)) ? Number(price) : 0.10;
    const existing = await db.get(
      "SELECT quantity FROM deck_cards WHERE deck_id = ? AND LOWER(card_name) = LOWER(?)",
      [deckId, name.trim()]
    );

    let quantity = 1;
    if (existing) {
      quantity = Number(existing.quantity || 0) + 1;
      await db.run(
        `UPDATE deck_cards
         SET quantity = ?, cheapest_card_price = ?, scryfall_id = COALESCE(?, scryfall_id)
         WHERE deck_id = ? AND LOWER(card_name) = LOWER(?)`,
        [quantity, normalizedPrice, scryfallId || null, deckId, name.trim()]
      );
    } else {
      await db.run(
        `INSERT INTO deck_cards
         (deck_id, card_name, cheapest_card_price, quantity, scryfall_id, custom_tag, is_commander)
         VALUES (?, ?, ?, 1, ?, NULL, 0)`,
        [deckId, name.trim(), normalizedPrice, scryfallId || null]
      );
    }

    await db.run(
      `UPDATE decks
       SET cheapest_total_price = COALESCE((
         SELECT SUM(cheapest_card_price * quantity) FROM deck_cards WHERE deck_id = ?
       ), 0), last_checked = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [deckId, deckId]
    );

    const validation = await validateDeckLegality(deckId);
    await db.run(
      "UPDATE decks SET is_legal = ?, legality_reason = ? WHERE id = ?",
      [validation.isLegal ? 1 : 0, validation.reason || null, deckId]
    );

    res.json({ success: true, quantity });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// Social rating and comments for decks
app.get('/api/decks/:deckId/social', async (req, res) => {
  const { deckId } = req.params;
  const playerId = req.session.player ? req.session.player.id : null;
  try {
    const likesCount = await db.get("SELECT COUNT(*) as count FROM deck_likes WHERE deck_id = ?", [deckId]);
    const hasLiked = playerId ? await db.get("SELECT 1 FROM deck_likes WHERE deck_id = ? AND player_id = ?", [deckId, playerId]) : null;
    
    const comments = await db.query(`
      SELECT dc.*, p.store_nickname, p.avatar_url
      FROM deck_comments dc
      JOIN players p ON dc.player_id = p.id
      WHERE dc.deck_id = ?
      ORDER BY dc.created_at DESC
    `, [deckId]);
    
    const deckMeta = await db.get("SELECT cloned_from_deck_id, original_creator_name, custom_tags, player_id FROM decks WHERE id = ?", [deckId]);
    
    res.json({
      likes: likesCount ? likesCount.count : 0,
      hasLiked: !!hasLiked,
      comments: comments || [],
      clonedFromDeckId: deckMeta ? deckMeta.cloned_from_deck_id : null,
      originalCreatorName: deckMeta ? deckMeta.original_creator_name : null,
      customTags: JSON.parse((deckMeta && deckMeta.custom_tags) || '[]'),
      isOwner: deckMeta ? (deckMeta.player_id === playerId) : false
    });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// Update deck custom tags
app.post('/api/decks/:deckId/tags', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in first." });
  const { deckId } = req.params;
  const { tags } = req.body;
  const playerId = req.session.player.id;
  
  if (!Array.isArray(tags)) {
    return res.status(400).json({ error: "Tags must be an array of strings." });
  }

  for (const tag of tags) {
    if (typeof tag === 'string' && isProfane(tag)) {
      return res.status(400).json({ error: "Inappropriate content detected in tag names." });
    }
  }
  
  try {
    const deck = await db.get("SELECT id FROM decks WHERE id = ? AND player_id = ?", [deckId, playerId]);
    if (!deck) {
      return res.status(403).json({ error: "You do not own this deck or the deck does not exist." });
    }
    
    await db.run("UPDATE decks SET custom_tags = ? WHERE id = ?", [JSON.stringify(tags), deckId]);
    res.json({ success: true, tags });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// Follow Connection System
app.post('/api/players/:playerId/follow', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in first." });
  const { playerId } = req.params;
  const followerId = req.session.player.id;
  if (playerId === followerId) return res.status(400).json({ error: "You cannot follow yourself." });
  try {
    const existing = await db.get(`SELECT 1 FROM follows WHERE follower_id = ? AND ${FOLLOWED_COLUMN} = ?`, [followerId, playerId]);
    if (existing) {
      await db.run(`DELETE FROM follows WHERE follower_id = ? AND ${FOLLOWED_COLUMN} = ?`, [followerId, playerId]);
      res.json({ success: true, following: false });
    } else {
      await db.run(`INSERT INTO follows (follower_id, ${FOLLOWED_COLUMN}) VALUES (?, ?)`, [followerId, playerId]);
      
      const notifId = 'notif_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
      const nickname = req.session.player.storeNickname || "A user";
      await db.run(
        SQL_INSERT_NOTIFICATION,
        notificationParams([notifId, playerId, "New Follower", `${nickname} started following you!`]));
      
      res.json({ success: true, following: true });
    }
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.get('/api/players/:playerId/following', async (req, res) => {
  const { playerId } = req.params;
  const followerId = req.session.player ? req.session.player.id : null;
  if (!followerId) return res.json({ following: false });
  try {
    const row = await db.get(`SELECT 1 FROM follows WHERE follower_id = ? AND ${FOLLOWED_COLUMN} = ?`, [followerId, playerId]);
    res.json({ following: !!row });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.post('/api/decks/:deckId/like', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in first." });
  const { deckId } = req.params;
  const playerId = req.session.player.id;
  try {
    const existing = await db.get("SELECT 1 FROM deck_likes WHERE deck_id = ? AND player_id = ?", [deckId, playerId]);
    if (existing) {
      await db.run("DELETE FROM deck_likes WHERE deck_id = ? AND player_id = ?", [deckId, playerId]);
      res.json({ success: true, liked: false });
    } else {
      await db.run("INSERT INTO deck_likes (deck_id, player_id) VALUES (?, ?)", [deckId, playerId]);
      res.json({ success: true, liked: true });
    }
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// ── Universal Account Migration Endpoint ──────────────────
app.post('/api/decks/import-account', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in first to import your account." });

  const { platform, username, decksText } = req.body || {};
  const playerId = req.session.player.id;

  try {
    const importedDecks = [];

    if (platform === 'moxfield') {
      if (!username || !username.trim()) return res.status(400).json({ error: "Moxfield username is required." });
      const cleanUser = username.trim();
      const searchUrl = `https://api.moxfield.com/v2/decks/search?authorUsernames=${encodeURIComponent(cleanUser)}&page=1&pageSize=100`;

      // Do not hardcode the whitelisted Moxfield key as a fallback (it was a committed
      // secret). Fall back to a generic UA; set MOXFIELD_USER_AGENT in the environment.
      const headers = { 'User-Agent': process.env.MOXFIELD_USER_AGENT || 'Grimore/1.0' };
      const response = await fetch(searchUrl, { headers });
      if (!response.ok) {
        return res.status(400).json({ error: `Could not fetch Moxfield account for "${cleanUser}". Check username or public privacy settings.` });
      }

      const data = await response.json();
      const publicDecks = data.data || [];
      if (publicDecks.length === 0) {
        return res.status(404).json({ error: `No public decks found for Moxfield user "${cleanUser}".` });
      }

      for (let moxDeck of publicDecks.slice(0, 25)) {
        try {
          const detailUrl = `https://api.moxfield.com/v2/decks/all/${moxDeck.publicId}`;
          const detailRes = await fetch(detailUrl, { headers });
          if (!detailRes.ok) continue;
          const detail = await detailRes.json();

          const deckId = 'd_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
          const deckName = detail.name || moxDeck.name || 'Imported Deck';
          const format = (detail.format || 'commander').toLowerCase();

          await db.run(
            `INSERT INTO decks (id, player_id, moxfield_url, deck_name, cheapest_total_price, last_checked, is_legal, budget_limit, is_public, format)
             VALUES (?, ?, ?, ?, 0, CURRENT_TIMESTAMP, 1, 100, 0, ?)`,
            [deckId, playerId, `https://www.moxfield.com/decks/${moxDeck.publicId}`, deckName, format]
          );

          // Add commanders
          const commanders = detail.commanders ? Object.keys(detail.commanders) : [];
          for (let cmdName of commanders) {
            await db.run(
              `INSERT INTO deck_cards (deck_id, card_name, cheapest_card_price, quantity, is_commander, scryfall_id) VALUES (?, ?, 0.15, 1, 1, ?)`,
              [deckId, cmdName, detail.commanders[cmdName]?.card?.scryfall_id || null]
            );
          }

          // Add mainboard cards
          const mainboard = detail.mainboard ? Object.entries(detail.mainboard) : [];
          for (let [cardName, item] of mainboard) {
            const qty = item.quantity || 1;
            const scryId = item.card?.scryfall_id || null;
            await db.run(
              `INSERT INTO deck_cards (deck_id, card_name, cheapest_card_price, quantity, is_commander, scryfall_id) VALUES (?, ?, 0.15, ?, 0, ?)`,
              [deckId, cardName, qty, scryId]
            );
          }

          await validateDeckLegality(deckId);
          importedDecks.push({ id: deckId, name: deckName, cardCount: mainboard.length + commanders.length });

          // Polite 100ms pacing delay between deck imports
          await new Promise(r => setTimeout(r, 100));
        } catch (e) {
          console.error(`Failed importing moxfield deck ${moxDeck.publicId}:`, e);
        }
      }
    } else if (platform === 'archidekt') {
      if (!username || !username.trim()) return res.status(400).json({ error: "Archidekt username is required." });
      const cleanUser = username.trim();
      const archUrl = `https://archidekt.com/api/decks/owner/${encodeURIComponent(cleanUser)}/`;
      const response = await fetch(archUrl);
      if (!response.ok) {
        return res.status(400).json({ error: `Could not fetch Archidekt account for "${cleanUser}".` });
      }

      const data = await response.json();
      const publicDecks = data.results || data || [];
      if (!Array.isArray(publicDecks) || publicDecks.length === 0) {
        return res.status(404).json({ error: `No public decks found for Archidekt user "${cleanUser}".` });
      }

      for (let archDeck of publicDecks.slice(0, 25)) {
        try {
          const detailUrl = `https://archidekt.com/api/decks/${archDeck.id}/`;
          const detailRes = await fetch(detailUrl);
          if (!detailRes.ok) continue;
          const detail = await detailRes.json();

          const deckId = 'd_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
          const deckName = detail.name || 'Archidekt Import';

          await db.run(
            `INSERT INTO decks (id, player_id, moxfield_url, deck_name, cheapest_total_price, last_checked, is_legal, budget_limit, is_public, format)
             VALUES (?, ?, ?, ?, 0, CURRENT_TIMESTAMP, 1, 100, 0, 'commander')`,
            [deckId, playerId, `https://archidekt.com/decks/${archDeck.id}`, deckName]
          );

          const cards = detail.cards || [];
          for (let c of cards) {
            const cardName = c.card?.oracleCard?.name || c.card?.name;
            if (!cardName) continue;
            const qty = c.quantity || 1;
            const isCmd = c.categories && c.categories.includes('Commander') ? 1 : 0;
            await db.run(
              `INSERT INTO deck_cards (deck_id, card_name, cheapest_card_price, quantity, is_commander) VALUES (?, ?, 0.15, ?, ?)`,
              [deckId, cardName, qty, isCmd]
            );
          }

          await validateDeckLegality(deckId);
          importedDecks.push({ id: deckId, name: deckName, cardCount: cards.length });
          await new Promise(r => setTimeout(r, 100));
        } catch (e) {
          console.error(`Failed importing Archidekt deck ${archDeck.id}:`, e);
        }
      }
    } else if (platform === 'text' || platform === 'file') {
      if (!decksText || !decksText.trim()) return res.status(400).json({ error: "Deck text is required." });
      
      const lines = decksText.trim().split('\n');
      let currentDeckName = 'Imported Deck 1';
      let currentCards = [];

      const flushCurrentDeck = async () => {
        if (currentCards.length === 0) return;
        const deckId = 'd_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
        const uniqueUrl = `https://grimore.app/deck/${deckId}`;
        await db.run(
          `INSERT INTO decks (id, player_id, moxfield_url, deck_name, cheapest_total_price, last_checked, is_legal, budget_limit, is_public, format)
           VALUES (?, ?, ?, ?, 0, CURRENT_TIMESTAMP, 1, 100, 0, 'commander')`,
          [deckId, playerId, uniqueUrl, currentDeckName]
        );

        for (let c of currentCards) {
          await db.run(
            `INSERT INTO deck_cards (deck_id, card_name, cheapest_card_price, quantity, is_commander) VALUES (?, ?, 0.15, ?, ?)`,
            [deckId, c.name, c.qty, c.isCmd ? 1 : 0]
          );
        }
        await validateDeckLegality(deckId);
        importedDecks.push({ id: deckId, name: currentDeckName, cardCount: currentCards.length });
      };

      for (let line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        if (trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('Deck:')) {
          await flushCurrentDeck();
          currentDeckName = trimmed.replace(/^(\/\/|#|Deck:)\s*/, '').trim() || `Imported Deck ${importedDecks.length + 1}`;
          currentCards = [];
          continue;
        }

        const match = trimmed.match(/^(\d+)?x?\s*(.+)$/i);
        if (match) {
          const qty = parseInt(match[1] || '1', 10);
          const name = match[2].replace(/\(.*?\)/g, '').replace(/\*F\*/g, '').trim();
          const isCmd = line.toLowerCase().includes('*cmdr*') || line.toLowerCase().includes('commander');
          if (name) currentCards.push({ name, qty, isCmd });
        }
      }
      await flushCurrentDeck();
    }

    res.json({ success: true, count: importedDecks.length, decks: importedDecks });
  } catch (e) {
    console.error("Account migration error:", e);
    res.status(500).json({ error: e.message || "Failed to process account migration." });
  }
});

app.post('/api/decks/:deckId/comment', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in first." });
  const { deckId } = req.params;
  const { commentText } = req.body;
  const playerId = req.session.player.id;
  if (!commentText || !commentText.trim()) return res.status(400).json({ error: "Comment text cannot be empty." });
  if (isProfane(commentText)) {
    return res.status(400).json({ error: "Inappropriate content detected. Please choose different words." });
  }
  try {
    const id = 'comment_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
    await db.run(
      "INSERT INTO deck_comments (id, deck_id, player_id, comment_text) VALUES (?, ?, ?, ?)",
      [id, deckId, playerId, commentText.trim()]
    );
    res.json({ success: true });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.post('/api/decks/:deckId/clone', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in first." });
  const { deckId } = req.params;
  const playerId = req.session.player.id;
  try {
    const deck = await db.get("SELECT * FROM decks WHERE id = ?", [deckId]);
    if (!deck) return res.status(404).json({ error: "Original deck not found." });
    // A private deck can be copied by its owner only.
    if (Number(deck.is_public) !== 1 && String(deck.player_id) !== String(playerId)) return res.status(404).json({ error: "Original deck not found." });
    
    const owner = await db.get("SELECT store_nickname FROM players WHERE id = ?", [deck.player_id]);
    const creatorName = deck.original_creator_name || (owner ? owner.store_nickname : "Unknown Creator");
    const sourceDeckId = deck.cloned_from_deck_id || deckId;
    
    const newDeckId = 'd_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
    
    // moxfield_url is UNIQUE, so the copy gets its own key (as builder decks do with 'visual-'),
    // rather than the original's link, which made every clone fail.
    await db.run(`
      INSERT INTO decks (id, player_id, moxfield_url, deck_name, cheapest_total_price, last_checked, is_legal, cloned_from_deck_id, original_creator_name, budget_limit, is_public, format, keep_cheapest, custom_tags, featured_card_name)
      VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?, ?, ?, ?, 0, ?, ?, ?, ?)
    `, [newDeckId, playerId, 'clone-' + newDeckId, `${deck.deck_name} (Copy)`, deck.cheapest_total_price, deck.is_legal, sourceDeckId, creatorName, deck.budget_limit, deck.format || 'commander', deck.keep_cheapest || 0, deck.custom_tags || '[]', deck.featured_card_name || null]);
    
    const cards = await db.query("SELECT * FROM deck_cards WHERE deck_id = ?", [deckId]);
    for (let card of cards) {
      await db.run(
        "INSERT INTO deck_cards (deck_id, card_name, cheapest_card_price, quantity, scryfall_id, custom_tag, is_commander) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [newDeckId, card.card_name, card.cheapest_card_price, card.quantity, card.scryfall_id, card.custom_tag || null, card.is_commander || 0]
      );
    }
    
    const activeSeason = await db.get("SELECT id FROM seasons WHERE is_active = 1");
    if (activeSeason) {
      await db.run(
        SQL_INIT_DECK_STATS,
        [newDeckId, activeSeason.id]
      );
    }
    
    res.json({ success: true, newDeckId });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.post('/api/decks/:deckId/share', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in first." });
  const { deckId } = req.params;
  const { recipientUsername } = req.body;
  const senderId = req.session.player.id;

  if (!recipientUsername || recipientUsername.trim().length === 0) {
    return res.status(400).json({ error: "Recipient username is required." });
  }

  try {
    const deck = await db.get("SELECT * FROM decks WHERE id = ? AND player_id = ?", [deckId, senderId]);
    if (!deck) return res.status(404).json({ error: "Deck not found in your collection." });
    // Private decks are readable by their owner only, so a share would arrive as a dead button.
    if (Number(deck.is_public) !== 1) return res.status(400).json({ error: "This deck is private. Make it public to share it." });

    const recipient = await db.get("SELECT id, store_nickname FROM players WHERE username = ?", [recipientUsername.trim().toLowerCase()]);
    if (!recipient) return res.status(404).json({ error: "Recipient username not found." });
    if (recipient.id === senderId) return res.status(400).json({ error: "You cannot share a deck with yourself." });

    const sender = await db.get("SELECT store_nickname FROM players WHERE id = ?", [senderId]);

    // Send DM with embedded HTML view button
    const msgId = 'msg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
    const subject = `Shared Deck: ${deck.deck_name}`;
    const escapedDeckName = deck.deck_name.replace(/'/g, "\\'");
    const body = `I wanted to share my deck "${deck.deck_name}" with you.\n\n<button class="btn btn-gold btn-sm" style="display:inline-flex; align-items:center; gap:0.25rem; font-weight:700; height:24px; padding:0 8px; font-size:0.75rem; border-radius:4px; margin:0;" onclick="document.getElementById('inbox-modal-overlay').remove(); window.inspectDeckCards('${deckId}', '${escapedDeckName}')">View Shared Deck</button>`;
    
    await db.run(
      "INSERT INTO direct_messages (id, sender_id, recipient_id, subject, body) VALUES (?, ?, ?, ?, ?)",
      [msgId, senderId, recipient.id, subject, body]
    );

    // Notification
    const notifId = 'notif_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
    await db.run(
      SQL_INSERT_NOTIFICATION,
      notificationParams([notifId, recipient.id, `Shared Deck from ${sender ? sender.store_nickname : 'Friend'}`, `Shared their deck "${deck.deck_name}" with you.`]));

    res.json({ success: true });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.get('/api/cards/autocomplete', async (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q || q.length < 2) return res.json([]);

  try {
    const results = await db.query(
      `SELECT DISTINCT card_name, type_line, mana_cost, cmc, scryfall_id 
       FROM scryfall_cards 
       WHERE card_name LIKE ? AND (type_line IS NULL OR type_line NOT LIKE '%Token%')
       ORDER BY CASE WHEN card_name LIKE ? THEN 0 ELSE 1 END, card_name ASC 
       LIMIT 10`,
      [`%${q}%`, `${q}%`]
    );

    if (results.length < 5) {
      try {
        const scryRes = await fetch(`https://api.scryfall.com/cards/autocomplete?q=${encodeURIComponent(q)}`);
        if (scryRes.ok) {
          const data = await scryRes.json();
          const existingNames = new Set(results.map(r => (r.card_name || '').toLowerCase()));
          (data.data || []).forEach(name => {
            if (!existingNames.has(name.toLowerCase()) && results.length < 10) {
              results.push({ card_name: name });
            }
          });
        }
      } catch (err) {}
    }

    res.json(results);
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

const suggestionsMemoryCache = new Map();

app.get('/api/decks/:deckId/suggestions', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in first." });
  const { deckId } = req.params;
  // Declared here rather than beside its first use further down: the cache-hit path below reads
  // playerId, and with the declaration after that branch every cached request landed in the
  // temporal dead zone and threw "Cannot access 'playerId' before initialization". The 6-hour
  // suggestion cache therefore 500'd on every hit it ever scored.
  const playerId = req.session.player.id;

  try {
    const access = await deckReadableBy(req, deckId);
    if (access.found && !access.ok) return res.status(404).json({ error: "Deck not found" });

    // Find commander cards for the deck
    const commanders = await db.query(
      `SELECT dc.card_name, dc.scryfall_id, sc.scryfall_id as sc_id 
       FROM deck_cards dc
       LEFT JOIN scryfall_cards sc ON LOWER(dc.card_name) = LOWER(sc.card_name)
       WHERE dc.deck_id = ? AND dc.is_commander = 1`,
      [deckId]
    );

    if (commanders.length === 0) {
      return res.status(400).json({
        error: "No commander defined for this deck. Please tag at least one card in your deck as a Commander first."
      });
    }

    const commanderNames = commanders.map(c => c.card_name);
    const commanderScryfallId = commanders[0]?.scryfall_id || commanders[0]?.sc_id || null;

    // Slugify commander name(s)
    const getEdhrecSlugForCommanders = (names) => {
      const slugs = names.map(name => {
        return name.toLowerCase()
          .replace(/[^a-z0-9\s-]/g, '') // remove special characters
          .replace(/\s+/g, '-')         // spaces to hyphens
          .replace(/-+/g, '-')          // collapse hyphens
          .replace(/^-+|-+$/g, '');     // trim hyphens
      });
      slugs.sort();
      return slugs.join('-');
    };

    const slug = getEdhrecSlugForCommanders(commanderNames);
    
    // Check high-speed memory cache (6 hour TTL)
    const cached = suggestionsMemoryCache.get(slug);
    if (cached && (Date.now() - cached.timestamp < 21600000)) {
      const ownedCardsRows = await db.query(
        `SELECT DISTINCT cc.card_name 
         FROM collection_cards cc
         JOIN collections c ON cc.collection_id = c.id
         WHERE c.player_id = ?`,
        [playerId]
      );
      const ownedSet = new Set(ownedCardsRows.map(r => r.card_name.toLowerCase()));

      const updatedFunctional = cached.functionalCategories.map(cat => ({
        ...cat,
        cards: cat.cards.map(card => ({ ...card, owned: ownedSet.has(card.name.toLowerCase()) }))
      }));

      const updatedType = cached.typeCategories.map(cat => ({
        ...cat,
        cards: cat.cards.map(card => ({ ...card, owned: ownedSet.has(card.name.toLowerCase()) }))
      }));

      return res.json({
        success: true,
        commanderName: cached.commanderName,
        commanderScryfallId: cached.commanderScryfallId,
        categories: updatedFunctional,
        functionalCategories: updatedFunctional,
        typeCategories: updatedType
      });
    }

    const edhrecUrl = `https://json.edhrec.com/pages/commanders/${slug}.json`;

    // Fetch from EDHREC
    const https = require('https');
    const fetchJson = (url) => {
      return new Promise((resolve, reject) => {
        const req = https.get(url, {
          headers: {
            // Identified as Grimore rather than as a browser.
            'User-Agent': process.env.GRIMORE_USER_AGENT || 'Grimore/1.0'
          },
          timeout: 6000
        }, (res) => {
          if (res.statusCode !== 200) {
            return reject(new Error(`EDHREC returned status code ${res.statusCode}`));
          }
          let data = '';
          res.on('data', chunk => data += chunk);
          res.on('end', () => {
            try {
              resolve(JSON.parse(data));
            } catch (e) {
              reject(e);
            }
          });
        });
        req.on('error', reject);
        req.on('timeout', () => {
          req.destroy();
          reject(new Error("EDHREC request timed out"));
        });
      });
    };

    let json;
    let cardlists = [];
    try {
      json = await fetchJson(edhrecUrl);
      if (json && json.container && json.container.json_dict) {
        cardlists = json.container.json_dict.cardlists || [];
      }
    } catch (err) {
      console.warn(`[EDHREC Fallback] EDHREC fetch unavailable for '${slug}':`, err.message);
      try {
        const fallbackCards = await db.query(
          "SELECT card_name FROM scryfall_cards LIMIT 60"
        );
        if (fallbackCards && fallbackCards.length > 0) {
          cardlists = [{
            header: "Recommended Synergy Cards",
            cardviews: fallbackCards.map(c => ({ name: c.card_name }))
          }];
        }
      } catch (dbErr) {
        console.error("Local suggestions fallback query failed:", dbErr);
      }
    }

    // Extract all unique card names
    const allNames = new Set();
    cardlists.forEach(list => {
      if (list.cardviews) {
        list.cardviews.forEach(c => {
          if (c.name) allNames.add(c.name);
        });
      }
    });

    const namesArray = Array.from(allNames);
    const cardMap = {};

    // Look up in database to get oracle_text, type_line, prices, and scryfall_ids
    if (namesArray.length > 0) {
      const chunkSize = 90;
      for (let i = 0; i < namesArray.length; i += chunkSize) {
        const chunk = namesArray.slice(i, i + chunkSize);
        const placeholders = chunk.map(() => '?').join(',');
        const lowerChunk = chunk.map(c => c.toLowerCase());
        const dbCards = await db.query(
          `SELECT sc.card_name, COALESCE(sc.scryfall_id, pc.scryfall_id) as scryfall_id, sc.type_line, sc.oracle_text, COALESCE(NULLIF(pc.price, 0), NULLIF(sc.price, 0), 0.15) as cheapest_card_price
           FROM scryfall_cards sc
           LEFT JOIN card_price_cache pc ON LOWER(sc.card_name) = LOWER(pc.card_name)
           WHERE LOWER(sc.card_name) IN (${placeholders})`,
          lowerChunk
        );
        dbCards.forEach(c => {
          cardMap[c.card_name.toLowerCase()] = c;
        });
      }

      // Fallback query directly on card_price_cache for cards missing from scryfall_cards
      const unmappedNames = namesArray.filter(name => !cardMap[name.toLowerCase()]);
      if (unmappedNames.length > 0) {
        for (let i = 0; i < unmappedNames.length; i += chunkSize) {
          const chunk = unmappedNames.slice(i, i + chunkSize);
          const placeholders = chunk.map(() => '?').join(',');
          const lowerChunk = chunk.map(c => c.toLowerCase());
          const cacheCards = await db.query(
            `SELECT card_name, scryfall_id, COALESCE(NULLIF(price, 0), 0.15) as cheapest_card_price
             FROM card_price_cache
             WHERE LOWER(card_name) IN (${placeholders})`,
            lowerChunk
          );
          cacheCards.forEach(c => {
            cardMap[c.card_name.toLowerCase()] = c;
          });
        }
      }
    }

    // Intersect suggestions with user's collections to find owned recommendations
    const ownedCardsRows = await db.query(
      `SELECT DISTINCT cc.card_name 
       FROM collection_cards cc
       JOIN collections c ON cc.collection_id = c.id
       WHERE c.player_id = ?`,
      [playerId]
    );
    const ownedSet = new Set(ownedCardsRows.map(r => r.card_name.toLowerCase()));

    // Define functional and archetype category buckets matching Grimore Auto-Tagging engine
    const functionalBucketMap = {
      'Owned Suggestions': { tag: 'owned-suggestions', cards: [] },
      'Wincons/Finishers': { tag: 'wincons', cards: [] },
      'Tutors': { tag: 'tutors', cards: [] },
      'Stax': { tag: 'stax', cards: [] },
      'Mass Removal': { tag: 'mass-removal', cards: [] },
      'Single Target Removal': { tag: 'single-target-removal', cards: [] },
      'Protection': { tag: 'protection', cards: [] },
      'Ramp': { tag: 'ramp', cards: [] },
      'Card Advantage': { tag: 'card-advantage', cards: [] },
      'Card Selection': { tag: 'card-selection', cards: [] },
      'Recursion': { tag: 'recursion', cards: [] },
      'Reanimation': { tag: 'reanimation', cards: [] },
      'Graveyard Fillers': { tag: 'graveyard-fillers', cards: [] },
      'Sacrifice Outlets': { tag: 'sacrifice-outlets', cards: [] },
      'Tokens & Swarm': { tag: 'tokens-swarm', cards: [] },
      'Equipment & Auras': { tag: 'equipment-auras', cards: [] },
      'Enchantments': { tag: 'enchantments', cards: [] },
      'Blink & ETB': { tag: 'blink-etb', cards: [] },
      'Spellslinger': { tag: 'spellslinger', cards: [] },
      'Landfall': { tag: 'landfall', cards: [] },
      'Utility Lands': { tag: 'utility-lands', cards: [] },
      'Lands': { tag: 'lands', cards: [] },
      'Unique': { tag: 'unique', cards: [] }
    };

    const addedToBucketMap = new Set(); // track 'cardName:bucket' to prevent duplicates

    // Process every recommended card through Grimore's Functional Auto-Tagging engine
    namesArray.forEach(name => {
      const matched = cardMap[name.toLowerCase()];
      const price = matched ? matched.cheapest_card_price : 0.15;
      const scryfallId = matched ? matched.scryfall_id : null;
      const typeLine = matched ? matched.type_line : 'Card';
      const oracleText = matched ? matched.oracle_text : '';
      const isOwned = ownedSet.has(name.toLowerCase());

      const cardObj = {
        name,
        scryfallId,
        price: price !== null && price !== undefined ? price : 0.15,
        type_line: typeLine,
        owned: isOwned
      };

      // Add to Owned Suggestions bucket if owned
      if (isOwned) {
        functionalBucketMap['Owned Suggestions'].cards.push(cardObj);
      }

      // Run card through Grimore functional auto-tagger
      const assignedCategories = categorizeCardByTags(name, typeLine, [], oracleText);

      assignedCategories.forEach(catName => {
        if (functionalBucketMap[catName]) {
          const key = `${name.toLowerCase()}:${catName}`;
          if (!addedToBucketMap.has(key)) {
            addedToBucketMap.add(key);
            functionalBucketMap[catName].cards.push(cardObj);
          }
        }
      });
    });

    // Build ordered response categories prioritizing Main Categories
    const categoryOrder = [
      'Owned Suggestions',
      'Ramp',
      'Card Advantage',
      'Single Target Removal',
      'Mass Removal',
      'Protection',
      'Tutors',
      'Wincons/Finishers',
      'Card Selection',
      'Recursion',
      'Reanimation',
      'Stax',
      'Graveyard Fillers',
      'Sacrifice Outlets',
      'Tokens & Swarm',
      'Equipment & Auras',
      'Enchantments',
      'Blink & ETB',
      'Spellslinger',
      'Landfall',
      'Utility Lands',
      'Lands',
      'Unique'
    ];

    const functionalCategories = categoryOrder.map(header => {
      const b = functionalBucketMap[header];
      return {
        header,
        tag: b.tag,
        cards: b.cards
      };
    }).filter(cat => cat.cards.length > 0);

    // Build Type-Based Categories for Type Mode
    const typeBucketMap = {
      'Owned Suggestions': { tag: 'owned-suggestions', cards: [] },
      'Creatures': { tag: 'creatures', cards: [] },
      'Planeswalkers': { tag: 'planeswalkers', cards: [] },
      'Instants': { tag: 'instants', cards: [] },
      'Sorceries': { tag: 'sorceries', cards: [] },
      'Enchantments': { tag: 'enchantments-type', cards: [] },
      'Artifacts': { tag: 'artifacts-type', cards: [] },
      'Lands': { tag: 'lands-type', cards: [] },
      'Other': { tag: 'other-type', cards: [] }
    };

    const addedToTypeBucket = new Set();
    namesArray.forEach(name => {
      const matched = cardMap[name.toLowerCase()];
      const price = matched ? matched.cheapest_card_price : 0.15;
      const scryfallId = matched ? matched.scryfall_id : null;
      const typeLine = matched ? matched.type_line : 'Card';
      const isOwned = ownedSet.has(name.toLowerCase());

      const cardObj = {
        name,
        scryfallId,
        price: price !== null && price !== undefined ? price : 0.15,
        type_line: typeLine,
        owned: isOwned
      };

      if (isOwned) {
        const key = `${name.toLowerCase()}:owned-suggestions`;
        if (!addedToTypeBucket.has(key)) {
          addedToTypeBucket.add(key);
          typeBucketMap['Owned Suggestions'].cards.push(cardObj);
        }
      }

      const t = (typeLine || '').toLowerCase();
      let assignedType = 'Other';
      if (t.includes('creature')) assignedType = 'Creatures';
      else if (t.includes('planeswalker')) assignedType = 'Planeswalkers';
      else if (t.includes('instant')) assignedType = 'Instants';
      else if (t.includes('sorcery')) assignedType = 'Sorceries';
      else if (t.includes('enchantment')) assignedType = 'Enchantments';
      else if (t.includes('artifact')) assignedType = 'Artifacts';
      else if (t.includes('land')) assignedType = 'Lands';

      const typeKey = `${name.toLowerCase()}:${assignedType}`;
      if (!addedToTypeBucket.has(typeKey)) {
        addedToTypeBucket.add(typeKey);
        typeBucketMap[assignedType].cards.push(cardObj);
      }
    });

    const typeOrder = [
      'Owned Suggestions',
      'Creatures',
      'Planeswalkers',
      'Instants',
      'Sorceries',
      'Enchantments',
      'Artifacts',
      'Lands',
      'Other'
    ];

    const typeCategories = typeOrder.map(header => {
      const b = typeBucketMap[header];
      return {
        header,
        tag: b.tag,
        cards: b.cards
      };
    }).filter(cat => cat.cards.length > 0);

    suggestionsMemoryCache.set(slug, {
      commanderName: commanderNames.join(' // '),
      commanderScryfallId,
      functionalCategories,
      typeCategories,
      timestamp: Date.now()
    });

    res.json({
      success: true,
      commanderName: commanderNames.join(' // '),
      commanderScryfallId,
      categories: functionalCategories,
      functionalCategories,
      typeCategories
    });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// ==========================================
// ACTIVE ROSTER / CHECK-IN ENDPOINTS
// ==========================================

app.post('/api/roster/checkin', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  const { deckId } = req.body;
  try {
    await db.run(SQL_ROSTER_CHECKIN, [req.session.player.id, deckId]);
    res.json({ success: true });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.post('/api/roster/checkout', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  try {
    await db.run("DELETE FROM active_roster WHERE player_id = ?", [req.session.player.id]);
    res.json({ success: true });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.get('/api/roster/status', async (req, res) => {
  if (!req.session.player) return res.json({ checkedIn: false });
  try {
    const checked = await db.get("SELECT * FROM active_roster WHERE player_id = ?", [req.session.player.id]);
    res.json({ checkedIn: !!checked, deckId: checked ? checked.deck_id : null });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.get('/api/roster/list', async (req, res) => {
  try {
    const roster = await db.query(`
      SELECT p.id as player_id, p.store_nickname, d.deck_name, d.id as deck_id, d.is_legal, d.cheapest_total_price, ar.checked_in
      FROM active_roster ar
      JOIN players p ON ar.player_id = p.id
      LEFT JOIN decks d ON ar.deck_id = d.id
    `);
    res.json(roster);
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// Admin check-in controls
app.post('/api/roster/admin-checkin', async (req, res) => {
  if (!req.session.player || !req.session.player.isAdmin) return res.status(403).json({ error: "Forbidden" });
  const { playerId, deckId } = req.body;
  try {
    await db.run(SQL_ROSTER_CHECKIN, [playerId, deckId]);
    res.json({ success: true });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.post('/api/roster/admin-checkout', async (req, res) => {
  if (!req.session.player || !req.session.player.isAdmin) return res.status(403).json({ error: "Forbidden" });
  const { playerId } = req.body;
  try {
    await db.run("DELETE FROM active_roster WHERE player_id = ?", [playerId]);
    res.json({ success: true });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// ==========================================
// PAIRING ENGINE & ROUND PORTAL (Commander Pods)
// ==========================================

function getPodSizes(numPlayers, remainderPref) {
  if (numPlayers < 3) return [];
  if (numPlayers === 3) return [3];
  if (numPlayers === 4) return [4];
  if (numPlayers === 5) return [5];
  if (numPlayers === 6) return [3, 3];
  if (numPlayers === 7) return [4, 3];
  
  const sizes = [];
  let remaining = numPlayers;
  
  if (remainderPref === '5') {
    const rem = remaining % 4;
    if (rem === 0) {
      while (remaining > 0) { sizes.push(4); remaining -= 4; }
    } else if (rem === 1) {
      sizes.push(5); remaining -= 5;
      while (remaining > 0) { sizes.push(4); remaining -= 4; }
    } else if (rem === 2) {
      if (remaining >= 10) {
        sizes.push(5, 5); remaining -= 10;
        while (remaining > 0) { sizes.push(4); remaining -= 4; }
      } else {
        sizes.push(3, 3); remaining -= 6;
      }
    } else if (rem === 3) {
      sizes.push(3); remaining -= 3;
      while (remaining > 0) { sizes.push(4); remaining -= 4; }
    }
  } else {
    const rem = remaining % 4;
    if (rem === 0) {
      while (remaining > 0) { sizes.push(4); remaining -= 4; }
    } else if (rem === 1) {
      sizes.push(3, 3); remaining -= 6;
      while (remaining > 0) { sizes.push(4); remaining -= 4; }
    } else if (rem === 2) {
      sizes.push(3, 3); remaining -= 6;
      while (remaining > 0) { sizes.push(4); remaining -= 4; }
    } else if (rem === 3) {
      sizes.push(3); remaining -= 3;
      while (remaining > 0) { sizes.push(4); remaining -= 4; }
    }
  }
  return sizes.sort((a, b) => b - a);
}

app.post('/api/pairings/generate', async (req, res) => {
  if (!hasRole(req.session.player, ['admin', 'judge', 'scorekeeper'])) {
    return res.status(403).json({ error: "Access denied. Organizer status required." });
  }
  const { roundNum } = req.body;

  try {
    const season = await db.get("SELECT * FROM seasons WHERE is_active = 1");
    if (!season) return res.status(400).json({ error: "No active season." });

    // Fetch roster checked-in players
    const roster = await db.query(`
      SELECT ar.player_id, ar.deck_id, p.store_nickname, COALESCE(ps.total_points, 0) as points
      FROM active_roster ar
      JOIN players p ON ar.player_id = p.id
      LEFT JOIN player_stats ps ON ar.player_id = ps.player_id AND ps.season_id = ?
    `, [season.id]);

    if (roster.length < 3) {
      return res.status(400).json({ error: "You need at least 3 checked-in players to generate pods." });
    }

    // Determine sizes
    const podSizes = getPodSizes(roster.length, season.remainder_pref);

    // Build historical opponents matrix to minimize collisions
    const history = await db.query(`
      SELECT pr1.player_id as p1, pr2.player_id as p2
      FROM pod_results pr1
      JOIN pod_results pr2 ON pr1.pod_id = pr2.pod_id AND pr1.player_id != pr2.player_id
      JOIN pods p ON pr1.pod_id = p.id
      WHERE p.season_id = ?
    `, [season.id]);

    const playCounts = new Map();
    roster.forEach(r => playCounts.set(r.player_id, new Map()));
    history.forEach(h => {
      if (playCounts.has(h.p1)) {
        const subMap = playCounts.get(h.p1);
        subMap.set(h.p2, (subMap.get(h.p2) || 0) + 1);
      }
    });

    // Pairings logic: Match by points (primary) and minimize collisions (secondary)
    // Sort roster by points descending
    let sortedRoster = [...roster];
    if (season.use_point_pairing === 1) {
      sortedRoster.sort((a, b) => b.points - a.points);
    } else {
      // Shuffle players randomly to pair without points priority
      for (let i = sortedRoster.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [sortedRoster[i], sortedRoster[j]] = [sortedRoster[j], sortedRoster[i]];
      }
    }

    // Allocate players to pods matching podSizes slices
    const podsList = [];
    let rosterIdx = 0;
    
    podSizes.forEach((size, idx) => {
      const podPlayers = sortedRoster.slice(rosterIdx, rosterIdx + size);
      rosterIdx += size;

      podsList.push({
        id: `pod_${Date.now()}_${idx}_${Math.random().toString(36).substr(2, 5)}`,
        label: idx + 1,
        players: podPlayers
      });
    });

    // Save pairings to Database
    for (let pod of podsList) {
      await db.run(
        "INSERT INTO pods (id, season_id, round_num, pod_label, completed) VALUES (?, ?, ?, ?, 0)",
        [pod.id, season.id, roundNum, pod.label]
      );

      for (let player of pod.players) {
        await db.run(
          "INSERT INTO pod_results (pod_id, player_id, deck_id, kills, placed_first, placed_draw, points_awarded) VALUES (?, ?, ?, 0, 0, 0, 0)",
          [pod.id, player.player_id, player.deck_id]
        );
        
        const nId = 'n_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
        await db.run(
          SQL_INSERT_NOTIFICATION,
          notificationParams([nId, player.player_id, "Round Pairings Posted", `Round ${roundNum} is paired! You are at Table ${pod.label}.`]));
      }
    }

    res.json({ success: true, pods: podsList });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.get('/api/pairings/round/:roundNum', async (req, res) => {
  const { roundNum } = req.params;
  let { seasonId } = req.query;
  try {
    if (!seasonId) {
      const active = await db.get("SELECT * FROM seasons WHERE is_active = 1");
      if (!active) return res.status(404).json({ error: "No active season found." });
      seasonId = active.id;
    }

    const pods = await db.query("SELECT * FROM pods WHERE season_id = ? AND round_num = ? ORDER BY pod_label ASC", [seasonId, roundNum]);
    const results = [];

    for (let pod of pods) {
      const players = await db.query(`
        SELECT pr.*, p.store_nickname, d.deck_name, d.is_legal
        FROM pod_results pr
        JOIN players p ON pr.player_id = p.id
        LEFT JOIN decks d ON pr.deck_id = d.id
        WHERE pr.pod_id = ?
      `, [pod.id]);

      results.push({
        id: pod.id,
        label: pod.pod_label,
        completed: pod.completed === 1,
        players
      });
    }

    res.json(results);
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// Score report for one Commander pod.
//
// This route had NO authentication of any kind -- no session check, no pod membership check, no role
// check. Its only comment was "Can be submitted by players or admin". Anyone who could reach the
// server could post arbitrary results for any pod in any season, award themselves unlimited points
// and rewrite the standings. The rule below is the one apps/api's league slice enforces: you must be
// signed in, and either seated at that pod or running the event.
const ORGANIZER_ROLES = ['admin', 'judge', 'scorekeeper'];

app.post('/api/pairings/report/:podId', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  const { podId } = req.params;
  const { results } = req.body || {}; // Array of { player_id, kills, placed_first, placed_draw }

  if (!Array.isArray(results) || results.length === 0) {
    return res.status(400).json({ error: "A report must list a result for each player in the pod." });
  }

  try {
    const pod = await db.get("SELECT * FROM pods WHERE id = ?", [podId]);
    if (!pod) return res.status(404).json({ error: "Pod not found." });

    // Score the pod's OWN season. This read was `WHERE is_active = 1`, so reporting a pod belonging to
    // a closed season paid out the current season's points and rebuilt the current season's board.
    const season = await db.get("SELECT * FROM seasons WHERE id = ?", [pod.season_id]);
    if (!season) return res.status(404).json({ error: "The season for this pod no longer exists." });

    // Roles are read from the database rather than the session snapshot, so revoking one takes effect
    // immediately instead of lasting until that organizer next signs in.
    const caller = await db.get("SELECT id, role, is_admin FROM players WHERE id = ?", [req.session.player.id]);
    if (!caller) return res.status(401).json({ error: "Not logged in." });
    const isOrganizer = Number(caller.is_admin) === 1 || ORGANIZER_ROLES.includes(caller.role || 'player');

    const seatRows = await db.query("SELECT player_id FROM pod_results WHERE pod_id = ?", [podId]);
    const seated = new Set(seatRows.map(s => String(s.player_id)));

    // Either you played at this table, or you are running the event.
    if (!seated.has(String(caller.id)) && !isOrganizer) {
      return res.status(403).json({ error: "Only a player seated at this pod, or an organizer, may report it." });
    }

    // A report may only name players who are actually at this table, and it may not describe an
    // impossible game -- two winners, or one player who both won and drew.
    let winners = 0;
    let draws = 0;
    const scored = [];
    for (const r of results) {
      if (!r || !seated.has(String(r.player_id))) {
        return res.status(400).json({ error: "A result was submitted for a player who is not in this pod." });
      }
      const kills = Number(r.kills);
      if (!Number.isInteger(kills) || kills < 0 || kills > 99) {
        return res.status(400).json({ error: "Kills must be a whole number between 0 and 99." });
      }
      // The browser sends 1/0; apps/api's contract sends booleans. Accept either.
      const placedFirst = r.placed_first === 1 || r.placed_first === true;
      const placedDraw = r.placed_draw === 1 || r.placed_draw === true;
      if (placedFirst && placedDraw) {
        return res.status(400).json({ error: "A player cannot both win and draw." });
      }
      if (placedFirst) winners++;
      if (placedDraw) draws++;
      scored.push({ playerId: String(r.player_id), kills, placedFirst, placedDraw });
    }
    if (winners > 1) return res.status(400).json({ error: "A pod can only have one winner." });
    if (winners > 0 && draws > 0) {
      return res.status(400).json({ error: "A pod cannot have both a winner and a draw." });
    }

    // A report must cover the whole table, exactly once each. Without this, one player could report
    // only themselves as the winner, which completes the pod and leaves everyone else on zero -- and
    // since a reported pod is closed to the players, the rest of the table could not correct it.
    const named = new Set(scored.map(r => r.playerId));
    if (named.size !== scored.length) {
      return res.status(400).json({ error: "A report named the same player twice." });
    }
    if (named.size !== seated.size) {
      return res.status(400).json({ error: "A report must give a result for every player seated at the pod." });
    }

    // Players are locked out of re-reporting, so a mis-entered score cannot be quietly rewritten by
    // whoever lost. Organizers can still correct one: neither codebase has any other way to fix a
    // typo, and refusing outright would leave a wrong score in the standings for the whole season.
    if (Number(pod.completed) === 1 && !isOrganizer) {
      return res.status(409).json({ error: "This pod has already been reported. Ask an organizer to correct the score." });
    }

    // Save individual results & calculate points
    for (const r of scored) {
      let points = Number(season.points_entry);
      if (r.placedFirst) {
        points += Number(season.points_win);
      } else if (r.placedDraw) {
        points += Number(season.points_draw);
      }
      points += r.kills * Number(season.points_kill);

      await db.run(
        `UPDATE pod_results
         SET kills = ?, placed_first = ?, placed_draw = ?, points_awarded = ?
         WHERE pod_id = ? AND player_id = ?`,
        [r.kills, r.placedFirst ? 1 : 0, r.placedDraw ? 1 : 0, points, podId, r.playerId]
      );
    }

    // Mark pod as completed
    await db.run("UPDATE pods SET completed = 1 WHERE id = ?", [podId]);

    // Recalculate that season's leaderboards and statistics
    await updateLeaderboardStats(pod.season_id);

    res.json({ success: true });
  } catch (e) {
    console.error("Report score error:", e);
    res.status(500).json({ error: "Internal server error." });
  }
});

// End current round (clear active check-ins, or keep them for next round based on organizer choice)
app.post('/api/pairings/end-round', async (req, res) => {
  if (!req.session.player || !req.session.player.isAdmin) return res.status(403).json({ error: "Forbidden" });
  try {
    // Standard event cleanup - keep roster checked-in by default so they don't have to check in again
    res.json({ success: true });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// Update Cumulative Leaderboards and Stats
async function updateLeaderboardStats(seasonId) {
  // Clear statistics for the season and rebuild from matches
  await db.run("UPDATE player_stats SET total_points = 0, total_kills = 0, total_wins = 0, total_matches = 0 WHERE season_id = ?", [seasonId]);
  await db.run("UPDATE deck_stats SET total_points = 0, total_kills = 0, total_wins = 0, total_matches = 0 WHERE season_id = ?", [seasonId]);

  // Aggregate player results
  const playerStats = await db.query(`
    SELECT pr.player_id, SUM(pr.points_awarded) as pts, SUM(pr.kills) as k, SUM(pr.placed_first) as w, COUNT(pr.pod_id) as matches
    FROM pod_results pr
    JOIN pods p ON pr.pod_id = p.id
    WHERE p.season_id = ? AND p.completed = 1
    GROUP BY pr.player_id
  `, [seasonId]);

  for (let s of playerStats) {
    await db.run(SQL_REBUILD_PLAYER_STATS, [s.player_id, seasonId, s.pts, s.k, s.w, s.matches]);
  }

  // Aggregate deck results
  const deckStats = await db.query(`
    SELECT pr.deck_id, SUM(pr.points_awarded) as pts, SUM(pr.kills) as k, SUM(pr.placed_first) as w, COUNT(pr.pod_id) as matches
    FROM pod_results pr
    JOIN pods p ON pr.pod_id = p.id
    WHERE p.season_id = ? AND p.completed = 1 AND pr.deck_id IS NOT NULL
    GROUP BY pr.deck_id
  `, [seasonId]);

  for (let s of deckStats) {
    await db.run(SQL_REBUILD_DECK_STATS, [s.deck_id, seasonId, s.pts, s.k, s.w, s.matches]);
  }
}

// ==========================================
// LEADERBOARD & STATS ENDPOINTS
// ==========================================

app.get('/api/leaderboards/season', async (req, res) => {
  let { seasonId } = req.query;
  try {
    if (!seasonId) {
      const season = await db.get("SELECT id FROM seasons WHERE is_active = 1");
      if (!season) return res.json([]);
      seasonId = season.id;
    }

    const standings = await db.query(`
      SELECT ps.*, p.store_nickname, p.username
      FROM player_stats ps
      JOIN players p ON ps.player_id = p.id
      WHERE ps.season_id = ?
      ORDER BY ps.total_points DESC, ps.total_wins DESC, ps.total_kills DESC
    `, [seasonId]);
    res.json(standings);
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.get('/api/leaderboards/decks', async (req, res) => {
  let { seasonId } = req.query;
  try {
    if (!seasonId) {
      const season = await db.get("SELECT id FROM seasons WHERE is_active = 1");
      if (!season) return res.json([]);
      seasonId = season.id;
    }

    const standings = await db.query(`
      SELECT ds.*, d.deck_name, d.moxfield_url, d.cheapest_total_price, d.is_legal, p.store_nickname
      FROM deck_stats ds
      JOIN decks d ON ds.deck_id = d.id
      JOIN players p ON d.player_id = p.id
      WHERE ds.season_id = ?
      ORDER BY ds.total_points DESC, ds.total_wins DESC, ds.total_kills DESC
    `, [seasonId]);
    res.json(standings);
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// Single Player Profile & Decks Statistics lookup
app.get('/api/players/:playerId/profile', async (req, res) => {
  const { playerId } = req.params;
  try {
    // Do NOT expose email on this public endpoint (PII harvesting). It is only
    // included when the requester is viewing their own profile.
    const profile = await db.get(
      "SELECT id, store_nickname, username, avatar_url, profile_commander, profile_bio, profile_theme, featured_deck_id, discord_handle, moxfield_username, created_at FROM players WHERE id = ?",
      [playerId]
    );
    if (profile && req.session.player && req.session.player.id === playerId) {
      const own = await db.get("SELECT email FROM players WHERE id = ?", [playerId]);
      if (own) profile.email = own.email;
    }
    const stats = await db.query(`
      SELECT ps.*, s.name as season_name
      FROM player_stats ps
      JOIN seasons s ON ps.season_id = s.id
      WHERE ps.player_id = ?
    `, [playerId]);

    const publicDecks = await db.query(`
      SELECT id, deck_name, cheapest_total_price, featured_card_name, is_public
      FROM decks
      WHERE player_id = ? AND is_public = 1
    `, [playerId]);

    let featuredDeck = null;
    if (profile && profile.featured_deck_id) {
      featuredDeck = await db.get(`
        SELECT d.*, ds.total_points, ds.total_kills, ds.total_wins, ds.total_matches,
               (SELECT card_name FROM deck_cards WHERE deck_id = d.id AND is_commander = 1 LIMIT 1) AS commander_name,
               (SELECT scryfall_id FROM deck_cards WHERE deck_id = d.id AND is_commander = 1 LIMIT 1) AS commander_scryfall_id
        FROM decks d
        LEFT JOIN deck_stats ds ON d.id = ds.deck_id
        WHERE d.id = ?
      `, [profile.featured_deck_id]);
    }

    res.json({ profile, stats, publicDecks, featuredDeck });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.get('/api/players/active-match', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Unauthorized" });
  const playerId = req.session.player.id;
  
  try {
    const season = await db.get("SELECT * FROM seasons WHERE is_active = 1");
    if (!season) return res.json({ hasActiveMatch: false });
    
    // Find max round num in pairings
    const maxRound = await db.get("SELECT MAX(round_num) as maxRound FROM pods WHERE season_id = ?", [season.id]);
    const roundNum = maxRound ? maxRound.maxRound : null;
    
    if (!roundNum) return res.json({ hasActiveMatch: false });
    
    // Find player's pod in this round
    const podPlayer = await db.get(`
      SELECT pr.pod_id 
      FROM pod_results pr
      JOIN pods p ON pr.pod_id = p.id
      WHERE p.season_id = ? AND p.round_num = ? AND pr.player_id = ?
    `, [season.id, roundNum, playerId]);
    
    if (!podPlayer) return res.json({ hasActiveMatch: false });
    
    const podId = podPlayer.pod_id;
    
    // Fetch all players in this pod
    const podDetails = await db.get("SELECT * FROM pods WHERE id = ?", [podId]);
    const players = await db.query(`
      SELECT pr.*, p.store_nickname, d.deck_name, d.cheapest_total_price
      FROM pod_results pr
      JOIN players p ON pr.player_id = p.id
      LEFT JOIN decks d ON pr.deck_id = d.id
      WHERE pr.pod_id = ?
    `, [podId]);
    
    res.json({
      hasActiveMatch: true,
      roundNum,
      completed: podDetails.completed === 1,
      podId,
      podLabel: podDetails.pod_label,
      players,
      pointsWin: season.points_win,
      pointsDraw: season.points_draw,
      pointsKill: season.points_kill,
      pointsEntry: season.points_entry
    });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// Update Player Profile Customization Fields
app.post('/api/players/profile/update', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  const { storeNickname, avatarUrl, profileCommander, profileBio, profileTheme, featuredDeckId, discordHandle, moxfieldUsername } = req.body;
  
  if (!storeNickname || !storeNickname.trim()) {
    return res.status(400).json({ error: "Nickname cannot be empty." });
  }
  
  // Enforce Light Moderation (Profanity Checks)
  if (isProfane(storeNickname)) {
    return res.status(400).json({ error: "Inappropriate content detected in nickname." });
  }
  if (profileCommander && isProfane(profileCommander)) {
    return res.status(400).json({ error: "Inappropriate content detected in signature commander." });
  }
  if (profileBio && isProfane(profileBio)) {
    return res.status(400).json({ error: "Inappropriate content detected in bio." });
  }
  if (discordHandle && isProfane(discordHandle)) {
    return res.status(400).json({ error: "Inappropriate content detected in Discord handle." });
  }
  if (moxfieldUsername && isProfane(moxfieldUsername)) {
    return res.status(400).json({ error: "Inappropriate content detected in Moxfield username." });
  }

  const playerId = req.session.player.id;
  try {
    if (featuredDeckId) {
      const deck = await db.get("SELECT id FROM decks WHERE id = ? AND player_id = ?", [featuredDeckId, playerId]);
      if (!deck) {
        return res.status(400).json({ error: "Selected featured deck does not belong to you." });
      }
    }

    await db.run(
      `UPDATE players 
       SET store_nickname = ?, avatar_url = ?, profile_commander = ?, profile_bio = ?, profile_theme = ?, featured_deck_id = ?, discord_handle = ?, moxfield_username = ? 
       WHERE id = ?`,
      [
        storeNickname.trim(), 
        avatarUrl ? avatarUrl.trim() : null, 
        profileCommander ? profileCommander.trim() : null, 
        profileBio ? profileBio.trim() : null, 
        profileTheme || 'default', 
        featuredDeckId || null, 
        discordHandle ? discordHandle.trim() : null, 
        moxfieldUsername ? moxfieldUsername.trim() : null, 
        playerId
      ]
    );
    
    // Update session data
    req.session.player.store_nickname = storeNickname.trim();
    req.session.player.avatarUrl = avatarUrl ? avatarUrl.trim() : '';
    req.session.player.profileCommander = profileCommander ? profileCommander.trim() : '';
    
    res.json({
      success: true,
      storeNickname: storeNickname.trim(),
      avatarUrl: avatarUrl ? avatarUrl.trim() : '',
      profileCommander: profileCommander ? profileCommander.trim() : ''
    });
  } catch(e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// Update Account Credentials (Username, Password, Email)
app.post('/api/players/account/update', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  const { newUsername, newPassword, newEmail, currentPassword } = req.body;
  const playerId = req.session.player.id;

  try {
    // Changing a password requires re-authentication with the current password, and the
    // new password must meet the policy.
    if (newPassword && newPassword.trim()) {
      // The username and email being SET in this same request, falling back to the ones on the session,
      // so a new password cannot contain either the old identity or the new one.
      const pwErr = passwordPolicyError(newPassword, {
        username: newUsername || req.session.player.username,
        email: newEmail || req.session.player.email,
      });
      if (pwErr) return res.status(400).json({ error: pwErr });
      const me = await db.get("SELECT password_hash FROM players WHERE id = ?", [playerId]);
      const ok = me && currentPassword && await bcrypt.compare(currentPassword, me.password_hash);
      if (!ok) return res.status(403).json({ error: "Current password is incorrect." });
      // Ends every other session on the account, enforced by the epoch guard on every authenticated
      // request. The caller's own session is re-stamped below so changing your own password does not sign
      // you out of the device you did it from.
      await db.run("UPDATE players SET sessions_valid_from = CURRENT_TIMESTAMP WHERE id = ?", [playerId])
        .catch((e) => console.warn('[accounts] could not revoke sessions:', e.message));
      await recordAccountEvent(req, 'password.changed', { playerId });
    }

    if (newUsername && newUsername.trim()) {
      const trimmedUser = newUsername.trim();
      if (isProfane(trimmedUser)) {
        return res.status(400).json({ error: "Inappropriate content detected in username." });
      }
      // Check if username is taken
      const existing = await db.get("SELECT id FROM players WHERE username = ? AND id != ?", [trimmedUser, playerId]);
      if (existing) {
        return res.status(400).json({ error: "Username is already taken." });
      }
      await db.run("UPDATE players SET username = ? WHERE id = ?", [trimmedUser, playerId]);
      req.session.player.username = trimmedUser;
    }

    if (newEmail !== undefined) {
      const trimmedEmail = newEmail ? newEmail.trim() : "";
      if (!trimmedEmail) {
        return res.status(400).json({ error: "Email address cannot be empty." });
      }
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(trimmedEmail)) {
        return res.status(400).json({ error: "Invalid email format." });
      }
      const existingEmail = await db.get("SELECT id FROM players WHERE LOWER(email) = LOWER(?) AND id != ?", [trimmedEmail, playerId]);
      if (existingEmail) {
        return res.status(400).json({ error: "Email address is already in use by another account." });
      }
      await db.run("UPDATE players SET email = ? WHERE id = ?", [trimmedEmail, playerId]);
      req.session.player.email = trimmedEmail;
    }

    if (newPassword && newPassword.trim()) {
      const salt = await bcrypt.genSalt(10);
      const hash = await bcrypt.hash(newPassword, salt);
      await db.run("UPDATE players SET password_hash = ? WHERE id = ?", [hash, playerId]);
    }

    res.json({ success: true });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// Forgot Password Recovery Endpoint
/**
 * Password recovery.
 *
 * What this replaces, and why each piece changed (claude/account-system-design.md, F1-F5):
 *
 *  - The table it wrote to is created by neither dialect of `db.js` and by no migration before 0014, so
 *    every request raised into the catch below and returned 500. Nobody has ever been able to recover an
 *    account. **It still needs migration 0014 to have run** -- this makes the code correct, the cutover
 *    is what makes the feature exist.
 *  - The token was stored as issued, so any read of that table was a live credential for every pending
 *    reset. Now a SHA-256; the plaintext exists only in the email.
 *  - The row keyed on `username`, and redemption ran `WHERE lower(username) = lower(?)`. This app lets
 *    people change their username, so a reset issued before a rename and redeemed after it matched
 *    either nobody or -- if someone had taken the freed username -- a different person's account. Now
 *    `player_id`.
 *  - The whole recovery link went to stdout on every request. Now the mail transport carries it, and the
 *    console transport deliberately withholds the body.
 *  - `devResetLink` was attached whenever NODE_ENV was not exactly "production", so a single missing
 *    variable turned this into an unauthenticated account-takeover API. It now needs a non-production
 *    environment AND its own explicit flag.
 */
/**
 * A bcrypt hash of a throwaway value, compared against when no account matched.
 *
 * The unknown-account path has to cost what the known one costs. Returning immediately is a timing
 * oracle: "instant" means no such account, and a few tens of milliseconds means there is one.
 */
const RECOVERY_DUMMY_HASH = bcrypt.hashSync('grimore-recovery-dummy', 10);

/**
 * Writes an account audit row. Never throws, and never carries a secret.
 *
 * Awaited by its callers here rather than fired and forgotten, because legacy has no structured logger
 * to catch a rejection into -- but the catch is inside, so a failed audit write cannot turn a login into
 * a 500, and cannot turn a FAILED login into one either. The second matters more: it would tell an
 * attacker their guess was wrong in a distinguishable way.
 *
 * `identifier` is the username or email as supplied. Never a password, never a token, never a token
 * hash -- a hash here would make the audit table a source of redeemable credentials.
 */
async function recordAccountEvent(req, event, details = {}) {
  try {
    await db.run(
      "INSERT INTO account_events (event, player_id, identifier, ip, user_agent) VALUES (?, ?, ?, ?, ?)",
      [
        event,
        details.playerId || null,
        details.identifier ? String(details.identifier).slice(0, 254) : null,
        (req.ip || '').slice(0, 64) || null,
        (req.get('user-agent') || '').slice(0, 400) || null,
      ]
    );
  } catch (e) {
    // account_events arrives with migration 0014, so this is expected to fail until the cutover.
    console.warn('[audit] could not record %s: %s', event, e.message);
  }
}

const FORGOT_PASSWORD_MESSAGE =
  "If an account matches that, we have sent a recovery link. Check your email, including spam.";
const RESET_REQUESTS_PER_ACCOUNT = 5;
const RESET_WINDOW_MS = 60 * 60 * 1000;

/** Outside production, and only when explicitly asked for. Two conditions, not one. */
function devResetLink(link) {
  if (process.env.NODE_ENV === 'production') return undefined;
  if (process.env.EXPOSE_DEV_RESET_LINK !== '1') return undefined;
  return link;
}

/**
 * The origin recovery links are built against.
 *
 * From configuration, never from `req.get('host')`. The Host header is supplied by whoever makes the
 * request, so building the link from it lets an attacker turn a recovery mail into a link that delivers
 * the token to them -- and the victim's own click is what hands it over.
 */
function recoveryBaseUrl() {
  const configured = process.env.APP_BASE_URL;
  if (!configured) return null;
  return configured.replace(/\/+$/, '');
}

app.post('/api/auth/forgot-password', async (req, res) => {
  const { usernameOrEmail } = req.body;
  if (!usernameOrEmail || !String(usernameOrEmail).trim()) {
    return res.status(400).json({ error: "Username or email is required." });
  }
  const identifier = String(usernameOrEmail).trim();

  try {
    const base = recoveryBaseUrl();
    if (!base) {
      console.error('[recovery] APP_BASE_URL is not set; refusing to build a link from the request Host.');
      return res.status(503).json({ error: "Password recovery is not configured on this server." });
    }
    // Checked before the account is resolved, for the same reason as the check above: failing at the
    // send instead would answer differently for a known account than an unknown one, which is an
    // enumeration oracle open for as long as mail is misconfigured.
    if (!mailer.configured) {
      console.error('[recovery] no mail transport configured (%s); set SMTP_URL.', mailer.name);
      return res.status(503).json({ error: "Password recovery is not configured on this server." });
    }

    // Counted on the identifier as supplied, before resolving it, so the throttle cannot itself
    // distinguish an account that exists from one that does not.
    // The cutoff is computed here rather than in SQL: db.js rewrites `?` to `$n` positionally, so a
    // literal `$2` in the text would collide with its numbering. Passing a timestamp also keeps the
    // statement identical on both dialects.
    const throttleSince = new Date(Date.now() - RESET_WINDOW_MS).toISOString();
    const throttle = await db.get(
      `SELECT count(*) AS n FROM account_events
        WHERE event = 'password.reset.requested' AND LOWER(identifier) = LOWER(?) AND created_at > ?`,
      [identifier, throttleSince]
    ).catch(() => null);
    const recent = throttle ? Number(throttle.n) : 0;

    const player = await db.get(
      "SELECT id, username, email FROM players WHERE LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?)",
      [identifier, identifier]
    );

    await recordAccountEvent(req, 'password.reset.requested', { playerId: player ? player.id : null, identifier });

    // Everything below returns the same body. An account that does not exist, one with no address, and a
    // throttled one are indistinguishable from a successful send.
    if (!player || !player.email || recent >= RESET_REQUESTS_PER_ACCOUNT) {
      if (player && recent >= RESET_REQUESTS_PER_ACCOUNT) {
        await recordAccountEvent(req, 'password.reset.rejected', { playerId: player.id, identifier });
      }
      // Match the work the real path does, so the response time carries no signal.
      await bcrypt.compare('grimore-recovery-dummy', RECOVERY_DUMMY_HASH);
      return res.json({ success: true, message: FORGOT_PASSWORD_MESSAGE });
    }

    const issued = accountTokens.issueToken('passwordReset');
    await db.run(
      "INSERT INTO password_resets (player_id, token_hash, requested_ip, expires_at) VALUES (?, ?, ?, ?)",
      [player.id, issued.tokenHash, req.ip || null, issued.expiresAt.toISOString()]
    );

    // `/?resetToken=` and not `/reset-password?token=`, because that is the only shape either front end
    // actually handles.
    //
    // `public/app.js` reads `resetToken` (or `token`) from the query string on load, and it is served at
    // `/`. An unmatched path like `/reset-password` falls through to the React shell instead, whose
    // BrowserRouter has `basename="/react"` and so matches nothing there -- the page loads and does
    // nothing at all. Verified by requesting both paths against a running server, not by reading the
    // route table.
    const link = `${base}/?resetToken=${encodeURIComponent(issued.token)}`;
    // Awaited and not caught: if the mail cannot go, the caller must be told the request failed rather
    // than be left waiting for a link that is not coming.
    await mailer.send({
      to: player.email,
      subject: 'Reset your Grimore password',
      text:
        `Someone asked to reset the password for your Grimore account (${player.username}).\n\n` +
        `Open this link within 30 minutes to choose a new one:\n\n${link}\n\n` +
        `If that was not you, you can ignore this email - nothing has changed, and the link expires on ` +
        `its own.\n`
    });

    const response = { success: true, message: FORGOT_PASSWORD_MESSAGE };
    const dev = devResetLink(link);
    if (dev) response.devResetLink = dev;
    res.json(response);
  } catch (e) {
    console.error('[recovery] forgot-password failed:', e.message);
    res.status(500).json({ error: "Internal server error." });
  }
});

// Reset Password Endpoint
app.post('/api/auth/reset-password', async (req, res) => {
  const { token, newPassword } = req.body;
  if (!token) return res.status(400).json({ error: accountTokens.TOKEN_REJECTION_MESSAGE });
  const resetPwErr = passwordPolicyError(newPassword);
  if (resetPwErr) return res.status(400).json({ error: resetPwErr });

  try {
    const tokenHash = accountTokens.hashToken(String(token));
    const record = await db.get(
      `SELECT pr.id, pr.player_id, pr.expires_at, pr.consumed_at, p.username, p.email
         FROM password_resets pr JOIN players p ON p.id = pr.player_id
        WHERE pr.token_hash = ?`,
      [tokenHash]
    );

    const rejection = accountTokens.checkToken(
      record ? { expiresAt: record.expires_at, consumedAt: record.consumed_at } : null
    );
    if (rejection) {
      await recordAccountEvent(req, 'password.reset.rejected');
      // One message for unknown, expired and already-used alike: distinguishing them tells a holder
      // whether a candidate was ever real, and whether the account still exists.
      return res.status(400).json({ error: accountTokens.TOKEN_REJECTION_MESSAGE });
    }

    // The identity-aware half of the policy, now that the account is known. It cannot run earlier:
    // resolving an account from a token before the token is verified would be the oracle this avoids.
    const identityErr = passwordPolicyError(newPassword, { username: record.username, email: record.email });
    if (identityErr) return res.status(400).json({ error: identityErr });

    const hash = await bcrypt.hash(newPassword, 10);
    await db.run("UPDATE players SET password_hash = ? WHERE id = ?", [hash, record.player_id]);
    await db.run("UPDATE password_resets SET consumed_at = CURRENT_TIMESTAMP WHERE id = ?", [record.id]);
    // Every other outstanding token for this account dies too, so an older recovery mail still sitting
    // in an inbox is worthless.
    await db.run(
      "UPDATE password_resets SET consumed_at = CURRENT_TIMESTAMP WHERE player_id = ? AND consumed_at IS NULL AND id != ?",
      [record.player_id, record.id]
    );
    // Ends every session on the account. The reason someone resets a password is that another person is
    // in their account; leaving those sessions alive defeats the entire exercise. Both apps enforce this
    // column on every authenticated request -- see the epoch guard mounted after the session middleware.
    await db.run("UPDATE players SET sessions_valid_from = CURRENT_TIMESTAMP WHERE id = ?", [record.player_id]);
    await recordAccountEvent(req, 'password.reset.redeemed', { playerId: record.player_id });

    // Deliberately not signed in. Holding the link proves control of the inbox, which is enough to set a
    // password and then be asked for it.
    res.json({ success: true });
  } catch (e) {
    console.error('[recovery] reset-password failed:', e.message);
    res.status(500).json({ error: "Internal server error." });
  }
});

/**
 * Email verification.
 *
 * Legacy accepted any syntactically valid address at registration and never checked it, so password
 * recovery delivered to an address nobody had proven they control. `apps/api` got this flow first; these
 * are the same two endpoints against the same table, because legacy is what production serves.
 */
app.post('/api/auth/verify-email/request', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in first." });
  const playerId = req.session.player.id;
  try {
    const base = recoveryBaseUrl();
    if (!base) {
      console.error('[accounts] APP_BASE_URL is not set; refusing to build a verification link from the request Host.');
      return res.status(503).json({ error: "Email verification is not configured on this server." });
    }
    if (!mailer.configured) {
      console.error('[accounts] no mail transport configured (%s); set SMTP_URL.', mailer.name);
      return res.status(503).json({ error: "Email verification is not configured on this server." });
    }
    const player = await db.get(
      "SELECT username, email, email_verified_at FROM players WHERE id = ?",
      [playerId]
    );
    if (!player || !player.email) {
      return res.status(400).json({ error: "Your account has no email address to verify." });
    }
    if (player.email_verified_at) {
      return res.json({ success: true, alreadyVerified: true });
    }

    const issued = accountTokens.issueToken('emailVerification');
    // The address is captured now, so changing it later cannot be retroactively verified by a token
    // issued for the previous one.
    await db.run(
      "INSERT INTO email_verifications (player_id, email, token_hash, expires_at) VALUES (?, ?, ?, ?)",
      [playerId, player.email, issued.tokenHash, issued.expiresAt.toISOString()]
    );
    const link = `${base}/?verifyToken=${encodeURIComponent(issued.token)}`;
    await mailer.send({
      to: player.email,
      subject: 'Confirm your Grimore email address',
      text:
        `Confirm this address for your Grimore account (${player.username}) by opening this link within ` +
        `24 hours:\n\n${link}\n`
    });
    await recordAccountEvent(req, 'email.verification.sent', { playerId });

    const response = { success: true };
    const dev = devResetLink(link);
    if (dev) response.devVerifyLink = dev;
    res.json(response);
  } catch (e) {
    console.error('[accounts] verify-email/request failed:', e.message);
    res.status(500).json({ error: "Internal server error." });
  }
});

app.post('/api/auth/verify-email/confirm', async (req, res) => {
  const { token } = req.body;
  if (!token) return res.status(400).json({ error: accountTokens.TOKEN_REJECTION_MESSAGE });
  try {
    const tokenHash = accountTokens.hashToken(String(token));
    const record = await db.get(
      "SELECT id, player_id, email, expires_at, consumed_at FROM email_verifications WHERE token_hash = ?",
      [tokenHash]
    );
    const rejection = accountTokens.checkToken(
      record ? { expiresAt: record.expires_at, consumedAt: record.consumed_at } : null
    );
    if (rejection) return res.status(400).json({ error: accountTokens.TOKEN_REJECTION_MESSAGE });

    // Only marks the address the token was issued for. If the account's address has changed since, this
    // token proves control of the old one and nothing about the new one.
    const updated = await db.run(
      "UPDATE players SET email_verified_at = CURRENT_TIMESTAMP WHERE id = ? AND LOWER(email) = LOWER(?) AND email_verified_at IS NULL",
      [record.player_id, record.email]
    );
    // Consumed either way, so a token whose address no longer matches cannot be replayed later if the
    // account happens to change back.
    await db.run("UPDATE email_verifications SET consumed_at = CURRENT_TIMESTAMP WHERE id = ?", [record.id]);
    if (!updated || !updated.changes) {
      return res.status(400).json({ error: accountTokens.TOKEN_REJECTION_MESSAGE });
    }
    await recordAccountEvent(req, 'email.verified', { playerId: record.player_id });
    res.json({ success: true });
  } catch (e) {
    console.error('[accounts] verify-email/confirm failed:', e.message);
    res.status(500).json({ error: "Internal server error." });
  }
});

/**
 * Sign out of every device.
 *
 * Moves the account's session mark forward, which the epoch guard enforces on every authenticated
 * request. Includes the calling session on purpose: "everywhere" that spared the device asking would be a
 * lie, and somebody who suspects a compromise may well be on the compromised device.
 */
app.post('/api/auth/sign-out-everywhere', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in first." });
  const playerId = req.session.player.id;
  try {
    await db.run("UPDATE players SET sessions_valid_from = CURRENT_TIMESTAMP WHERE id = ?", [playerId]);
    await recordAccountEvent(req, 'sessions.revoked', { playerId });
    req.session.regenerate(() => res.json({ success: true }));
  } catch (e) {
    console.error('[accounts] sign-out-everywhere failed:', e.message);
    res.status(500).json({ error: "Internal server error." });
  }
});

app.get('/api/notifications', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  try {
    const list = await db.query(
      "SELECT * FROM notifications WHERE player_id = ? ORDER BY created_at DESC LIMIT 10",
      [req.session.player.id]
    );
    res.json(list);
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.post('/api/notifications/read', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  const { id } = req.body;
  try {
    await db.run("UPDATE notifications SET read_status = 1 WHERE id = ? AND player_id = ?", [id, req.session.player.id]);
    res.json({ success: true });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// ── DIRECT MESSAGING ─────────────────────────────────────────────────────────

// GET inbox
app.get('/api/messages/inbox', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  try {
    const rows = await db.query(`
      SELECT dm.*, p.store_nickname AS sender_name, p.username AS sender_username
      FROM direct_messages dm
      JOIN players p ON dm.sender_id = p.id
      WHERE dm.recipient_id = ?
      ORDER BY dm.created_at DESC
      LIMIT 50
    `, [req.session.player.id]);
    res.json(rows);
  } catch (e) { console.error(e); res.status(500).json({ error: "Internal server error." }); }
});

// GET sent
app.get('/api/messages/sent', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  try {
    const rows = await db.query(`
      SELECT dm.*, p.store_nickname AS recipient_name, p.username AS recipient_username
      FROM direct_messages dm
      JOIN players p ON dm.recipient_id = p.id
      WHERE dm.sender_id = ?
      ORDER BY dm.created_at DESC
      LIMIT 50
    `, [req.session.player.id]);
    res.json(rows);
  } catch (e) { console.error(e); res.status(500).json({ error: "Internal server error." }); }
});

// GET unread count
app.get('/api/messages/unread-count', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  try {
    const row = await db.get(
      "SELECT COUNT(*) AS cnt FROM direct_messages WHERE recipient_id = ? AND read_status = 0",
      [req.session.player.id]
    );
    res.json({ count: row.cnt });
  } catch (e) { console.error(e); res.status(500).json({ error: "Internal server error." }); }
});

// POST send a message
app.post('/api/messages/send', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  const { recipientUsername, subject, body } = req.body;
  if (!recipientUsername || !body || body.trim().length === 0) {
    return res.status(400).json({ error: "Recipient and message body are required." });
  }
  try {
    const recipient = await db.get("SELECT id, store_nickname FROM players WHERE username = ?", [recipientUsername.toLowerCase()]);
    if (!recipient) return res.status(404).json({ error: "User not found." });
    if (recipient.id === req.session.player.id) return res.status(400).json({ error: "You cannot message yourself." });
    const msgId = 'msg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
    await db.run(
      "INSERT INTO direct_messages (id, sender_id, recipient_id, subject, body) VALUES (?, ?, ?, ?, ?)",
      [msgId, req.session.player.id, recipient.id, subject || '(no subject)', body.trim()]
    );
    // Also drop a notification into recipient's bell
    const notifId = 'notif_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
    await db.run(
      SQL_INSERT_NOTIFICATION,
      notificationParams([notifId, recipient.id, `Message from ${req.session.player.storeNickname}`, `"${subject || '(no subject)'}": ${body.trim().substring(0, 120)}${body.trim().length > 120 ? '…' : ''}`]));
    res.json({ success: true, messageId: msgId });
  } catch (e) { console.error(e); res.status(500).json({ error: "Internal server error." }); }
});

// POST send feedback (always goes to admin)
app.post('/api/messages/feedback', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  const { body } = req.body;
  if (!body || body.trim().length === 0) return res.status(400).json({ error: "Feedback body is required." });
  try {
    const admin = await db.get("SELECT id, store_nickname FROM players WHERE is_admin = 1 LIMIT 1");
    if (!admin) return res.status(500).json({ error: "No admin account found." });
    if (admin.id === req.session.player.id) return res.status(400).json({ error: "You are the admin." });
    const msgId = 'msg_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
    await db.run(
      "INSERT INTO direct_messages (id, sender_id, recipient_id, subject, body) VALUES (?, ?, ?, ?, ?)",
      [msgId, req.session.player.id, admin.id, `Feedback from ${req.session.player.storeNickname}`, body.trim()]
    );
    // Notify admin
    const notifId = 'notif_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
    await db.run(
      SQL_INSERT_NOTIFICATION,
      notificationParams([notifId, admin.id, `Feedback from ${req.session.player.storeNickname}`, body.trim().substring(0, 180)]));
    res.json({ success: true });
  } catch (e) { console.error(e); res.status(500).json({ error: "Internal server error." }); }
});

// POST mark message as read
app.post('/api/messages/:id/read', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  try {
    await db.run(
      "UPDATE direct_messages SET read_status = 1 WHERE id = ? AND recipient_id = ?",
      [req.params.id, req.session.player.id]
    );
    res.json({ success: true });
  } catch (e) { console.error(e); res.status(500).json({ error: "Internal server error." }); }
});

// ── FRIENDS ───────────────────────────────────────────────────────────────────

// GET my accepted friends list
app.get('/api/friends', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  const me = req.session.player.id;
  try {
    const rows = await db.query(`
      SELECT
        CASE WHEN fr.sender_id = ? THEN fr.recipient_id ELSE fr.sender_id END AS friend_id,
        CASE WHEN fr.sender_id = ? THEN rp.store_nickname ELSE sp.store_nickname END AS friend_name,
        CASE WHEN fr.sender_id = ? THEN rp.username ELSE sp.username END AS friend_username,
        CASE WHEN fr.sender_id = ? THEN rp.avatar_url ELSE sp.avatar_url END AS friend_avatar
      FROM friend_requests fr
      JOIN players sp ON fr.sender_id = sp.id
      JOIN players rp ON fr.recipient_id = rp.id
      WHERE fr.status = 'accepted' AND (fr.sender_id = ? OR fr.recipient_id = ?)
    `, [me, me, me, me, me, me]);
    res.json(rows);
  } catch (e) { console.error(e); res.status(500).json({ error: "Internal server error." }); }
});

// GET pending friend requests sent to me
app.get('/api/friends/requests', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  try {
    const rows = await db.query(`
      SELECT fr.id, fr.sender_id, fr.created_at, p.store_nickname AS sender_name, p.username AS sender_username
      FROM friend_requests fr
      JOIN players p ON fr.sender_id = p.id
      WHERE fr.recipient_id = ? AND fr.status = 'pending'
      ORDER BY fr.created_at DESC
    `, [req.session.player.id]);
    res.json(rows);
  } catch (e) { console.error(e); res.status(500).json({ error: "Internal server error." }); }
});

// GET friendship status with a specific player
app.get('/api/friends/status/:playerId', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  const me = req.session.player.id;
  const other = req.params.playerId;
  try {
    const row = await db.get(`
      SELECT id, status, sender_id FROM friend_requests
      WHERE (sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?)
    `, [me, other, other, me]);
    if (!row) return res.json({ status: 'none' });
    res.json({ status: row.status, isSender: row.sender_id === me, requestId: row.id });
  } catch (e) { console.error(e); res.status(500).json({ error: "Internal server error." }); }
});

// POST send a friend request
app.post('/api/friends/request/:playerId', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  const me = req.session.player.id;
  const other = req.params.playerId;
  if (me === other) return res.status(400).json({ error: "You cannot friend yourself." });
  try {
    const existing = await db.get(
      "SELECT * FROM friend_requests WHERE (sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?)",
      [me, other, other, me]
    );
    if (existing) return res.status(400).json({ error: "Friend request already exists." });
    const id = 'fr_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
    await db.run("INSERT INTO friend_requests (id, sender_id, recipient_id) VALUES (?, ?, ?)", [id, me, other]);
    // Notify recipient
    const notifId = 'notif_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
    await db.run(
      SQL_INSERT_NOTIFICATION,
      notificationParams([notifId, other, `Friend Request from ${req.session.player.storeNickname}`,
       `${req.session.player.storeNickname} wants to be your friend. Check your Friends tab to accept.`]));
    res.json({ success: true, requestId: id });
  } catch (e) { console.error(e); res.status(500).json({ error: "Internal server error." }); }
});

// POST accept a friend request
app.post('/api/friends/accept/:requestId', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  try {
    const fr = await db.get("SELECT * FROM friend_requests WHERE id = ? AND recipient_id = ?", [req.params.requestId, req.session.player.id]);
    if (!fr) return res.status(404).json({ error: "Request not found." });
    await db.run("UPDATE friend_requests SET status = 'accepted' WHERE id = ?", [req.params.requestId]);
    // Notify sender
    const notifId = 'notif_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
    await db.run(
      SQL_INSERT_NOTIFICATION,
      notificationParams([notifId, fr.sender_id, `${req.session.player.storeNickname} accepted your friend request!`,
       `You are now friends with ${req.session.player.storeNickname}. You can message them directly from your friends list.`]));
    res.json({ success: true });
  } catch (e) { console.error(e); res.status(500).json({ error: "Internal server error." }); }
});

// POST decline a friend request
app.post('/api/friends/decline/:requestId', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  try {
    await db.run(
      "UPDATE friend_requests SET status = 'declined' WHERE id = ? AND recipient_id = ?",
      [req.params.requestId, req.session.player.id]
    );
    res.json({ success: true });
  } catch (e) { console.error(e); res.status(500).json({ error: "Internal server error." }); }
});

// DELETE unfriend
app.delete('/api/friends/:playerId', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  const me = req.session.player.id;
  const other = req.params.playerId;
  try {
    await db.run(
      "DELETE FROM friend_requests WHERE ((sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?)) AND status='accepted'",
      [me, other, other, me]
    );
    res.json({ success: true });
  } catch (e) { console.error(e); res.status(500).json({ error: "Internal server error." }); }
});

app.get('/api/seasons/:seasonId/meta', async (req, res) => {
  const { seasonId } = req.params;
  try {
    const decks = await db.query(`
      SELECT d.deck_name, d.cheapest_total_price, p.store_nickname
      FROM deck_stats ds
      JOIN decks d ON ds.deck_id = d.id
      JOIN players p ON d.player_id = p.id
      WHERE ds.season_id = ?
    `, [seasonId]);
    
    let totalPriceSum = 0;
    let legalCount = 0;
    let archetypes = {};
    
    decks.forEach(d => {
      totalPriceSum += d.cheapest_total_price;
      if (d.cheapest_total_price <= 100) legalCount++;
      
      let arch = "Other";
      const nameLower = d.deck_name.toLowerCase();
      if (nameLower.includes("control")) arch = "Control";
      else if (nameLower.includes("aggro") || nameLower.includes("burn") || nameLower.includes("stompy")) arch = "Aggro";
      else if (nameLower.includes("combo") || nameLower.includes("storm")) arch = "Combo";
      else if (nameLower.includes("midrange")) arch = "Midrange";
      else if (nameLower.includes("stax") || nameLower.includes("hatebears")) arch = "Stax";
      else if (nameLower.includes("tribal") || nameLower.includes("kindred") || nameLower.includes("elves") || nameLower.includes("dragons")) arch = "Tribal";
      
      archetypes[arch] = (archetypes[arch] || 0) + 1;
    });
    
    const totalDecks = decks.length || 1;
    const breakdown = Object.keys(archetypes).map(name => ({
      name,
      count: archetypes[name],
      percentage: parseFloat(((archetypes[name] / totalDecks) * 100).toFixed(1))
    })).sort((a, b) => b.count - a.count);
    
    res.json({
      averagePrice: parseFloat((totalPriceSum / totalDecks).toFixed(2)),
      legalityRate: parseFloat(((legalCount / totalDecks) * 100).toFixed(1)),
      breakdown
    });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.get('/api/seasons/:seasonId/matrix', async (req, res) => {
  const { seasonId } = req.params;
  try {
    const results = await db.query(`
      SELECT pr.pod_id, pr.player_id, pr.kills, pr.placed_first, pr.placed_draw, d.deck_name
      FROM pod_results pr
      JOIN pods p ON pr.pod_id = p.id
      LEFT JOIN decks d ON pr.deck_id = d.id
      WHERE p.season_id = ? AND p.completed = 1
    `, [seasonId]);
    
    const pods = {};
    results.forEach(r => {
      if (!pods[r.pod_id]) pods[r.pod_id] = [];
      
      let arch = "Other";
      const nameLower = (r.deck_name || "").toLowerCase();
      if (nameLower.includes("control")) arch = "Control";
      else if (nameLower.includes("aggro") || nameLower.includes("burn") || nameLower.includes("stompy")) arch = "Aggro";
      else if (nameLower.includes("combo") || nameLower.includes("storm")) arch = "Combo";
      else if (nameLower.includes("midrange")) arch = "Midrange";
      else if (nameLower.includes("stax") || nameLower.includes("hatebears")) arch = "Stax";
      else if (nameLower.includes("tribal") || nameLower.includes("kindred") || nameLower.includes("elves") || nameLower.includes("dragons")) arch = "Tribal";
      
      pods[r.pod_id].push({
        playerId: r.player_id,
        archetype: arch,
        win: r.placed_first === 1
      });
    });
    
    const archetypesList = ["Control", "Aggro", "Combo", "Midrange", "Stax", "Tribal", "Other"];
    const matrix = {};
    
    archetypesList.forEach(a1 => {
      matrix[a1] = {};
      archetypesList.forEach(a2 => {
        matrix[a1][a2] = { wins: 0, total: 0 };
      });
    });
    
    Object.values(pods).forEach(playersInPod => {
      playersInPod.forEach(p1 => {
        playersInPod.forEach(p2 => {
          if (p1.playerId !== p2.playerId) {
            matrix[p1.archetype][p2.archetype].total++;
            if (p1.win) {
              matrix[p1.archetype][p2.archetype].wins++;
            }
          }
        });
      });
    });
    
    res.json({ archetypes: archetypesList, matrix });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.post('/api/preferences/events', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in to teach Grimore your preferences." });

  const eventSignals = {
    search: 0.25,
    detail_view: 0.45,
    recommendation_open: 0.75,
    recommendation_like: 1.5,
    recommendation_dismiss: -1.5,
  };
  const eventType = typeof req.body.eventType === "string" ? req.body.eventType : "";
  const entityType = typeof req.body.entityType === "string" ? req.body.entityType : "";
  const entityKey = typeof req.body.entityKey === "string" ? req.body.entityKey : "";
  const source = typeof req.body.source === "string" ? req.body.source : "app";

  if (!(eventType in eventSignals)) return res.status(400).json({ error: "Unsupported preference event." });
  if (!["card", "printing", "query"].includes(entityType)) return res.status(400).json({ error: "Unsupported preference entity." });
  if (!entityKey.trim() || entityKey.length > 500) return res.status(400).json({ error: "Invalid preference entity." });

  try {
    await recordPreferenceEvent(req.session.player.id, {
      eventType,
      entityType,
      entityKey,
      source,
      signal: eventSignals[eventType],
      context: req.body.context || {},
    });
    res.json({ success: true });
  } catch (error) {
    console.error("Failed to record preference event:", error);
    res.status(500).json({ error: "Could not update your recommendation profile." });
  }
});

app.get('/api/cards/recommendations', async (req, res) => {
  const playerId = req.session.player ? req.session.player.id : 0;
  const limit = Math.max(4, Math.min(40, Number.parseInt(req.query.limit, 10) || 16));
  const targetDeckId = typeof req.query.deckId === "string" ? req.query.deckId.slice(0, 100) : "";
  const requestedCursor = parseRecommendationCursor(req.query.cursor);

  try {
    const [userData, localCandidates, communityCounts] = await Promise.all([
      loadUserPreferenceSignals(playerId),
      loadLocalRecommendationCandidates(),
      loadCommunityCardCounts(),
    ]);

    if (targetDeckId && !userData.decks.some(deck => deck.id === targetDeckId)) {
      return res.status(404).json({ error: "Target deck not found." });
    }

    const profile = createPreferenceProfile({
      playerId,
      signals: userData.signals,
      decks: userData.decks,
      followedArtists: userData.followedArtists,
      searches: userData.searches,
    });

    const scryfallPage = await loadScryfallRecommendationCandidates(
      profile,
      targetDeckId,
      Math.max(limit * 12, 120),
      requestedCursor
    );
    let responseCursor = requestedCursor;
    let candidates = scryfallPage.cards.length > 0 ? scryfallPage.cards : localCandidates;
    const candidateSource = scryfallPage.cards.length > 0 ? "scryfall-legal-pool" : "local-cache";
    let candidateOffset = candidateSource === "local-cache" ? (requestedCursor.page - 1) * limit : 0;

    const followedByName = new Map(
      userData.followedPrintings.map(card => [card.name.toLocaleLowerCase("en-US"), card])
    );
    candidates = candidates.map(card => {
      const followed = followedByName.get(card.name.toLocaleLowerCase("en-US"));
      return followed ? { ...card, ...followed, artistFollowed: true } : card;
    });

    const scorePage = (pageCandidates, offset, cursor) => scoreRecommendations({
      profile,
      candidates: pageCandidates,
      communityCounts,
      targetDeckId,
      limit,
      offset,
      seed: `${playerId}:${new Date().toISOString().slice(0, 10)}:cycle:${cursor.cycle}`,
    });
    let cards = scorePage(candidates, candidateOffset, responseCursor);
    let recycled = requestedCursor.cycle > 0;

    if (candidateSource === "local-cache" && cards.length === 0 && requestedCursor.page > 1) {
      responseCursor = parseRecommendationCursor(nextRecommendationCursor(requestedCursor, false));
      candidateOffset = 0;
      cards = scorePage(candidates, candidateOffset, responseCursor);
      recycled = true;
    }

    const sourceHasMore = candidateSource === "scryfall-legal-pool"
      ? scryfallPage.hasMore
      : cards.length >= limit;
    const cursor = formatRecommendationCursor(responseCursor);
    const nextCursor = nextRecommendationCursor(responseCursor, sourceHasMore);

    res.json({
      algorithmVersion: "deck-fingerprint-v2",
      fallback: profile.coldStart,
      candidateSource,
      cursor,
      nextCursor,
      hasMore: true,
      cycle: responseCursor.cycle,
      recycled,
      profile: summarizeProfile(profile),
      cards,
    });
  } catch (error) {
    console.error("Failed to generate personalized card recommendations:", error);
    res.status(500).json({ error: "Could not build your card recommendations." });
  }
});

app.get('/api/artists/followed', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in to view followed illustrators." });
  try {
    const artists = await db.query(
      `SELECT artist_name AS name, created_at AS followedAt
       FROM artist_follows
       WHERE player_id = ?
       ORDER BY LOWER(artist_name) ASC`,
      [req.session.player.id]
    );
    res.json(artists);
  } catch (_error) {
    res.status(500).json({ error: "Could not load followed illustrators." });
  }
});

app.post('/api/artists/follow', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in to follow illustrators." });

  const artist = typeof req.body.artist === "string" ? req.body.artist.normalize("NFKC").trim() : "";
  const following = req.body.following;
  if (!artist || artist.length > 160) return res.status(400).json({ error: "Invalid illustrator name." });
  if (typeof following !== "boolean") return res.status(400).json({ error: "Following must be true or false." });

  const artistKey = normalizeArtistKey(artist);
  try {
    if (following) {
      await db.run(
        `INSERT INTO artist_follows (player_id, artist_key, artist_name)
         VALUES (?, ?, ?)
         ON CONFLICT(player_id, artist_key) DO UPDATE SET artist_name = excluded.artist_name`,
        [req.session.player.id, artistKey, artist]
      );

      const printing = req.body.printing || {};
      const scryfallId = typeof printing.scryfallId === "string" ? printing.scryfallId : "";
      const cardName = typeof printing.cardName === "string" ? printing.cardName.trim() : "";
      const imageUri = typeof printing.imageUri === "string" ? printing.imageUri : "";
      const setName = typeof printing.setName === "string" ? printing.setName.slice(0, 200) : "";
      if (
        /^[a-zA-Z0-9-]{20,64}$/.test(scryfallId) &&
        cardName && cardName.length <= 250 &&
        /^https:\/\/cards\.scryfall\.io\//.test(imageUri)
      ) {
        await db.run(
          `INSERT INTO followed_artist_printings
           (card_name, scryfall_id, artist_key, artist_name, image_uri, set_name, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
           ON CONFLICT(card_name, scryfall_id) DO UPDATE SET
             artist_key = excluded.artist_key,
             artist_name = excluded.artist_name,
             image_uri = excluded.image_uri,
             set_name = excluded.set_name,
             updated_at = CURRENT_TIMESTAMP`,
          [cardName, scryfallId, artistKey, artist, imageUri, setName]
        );
      }
    } else {
      await db.run(
        "DELETE FROM artist_follows WHERE player_id = ? AND artist_key = ?",
        [req.session.player.id, artistKey]
      );
    }

    res.json({ success: true, artist, following });
  } catch (error) {
    console.error("Failed to update illustrator follow:", error);
    res.status(500).json({ error: "Could not update this illustrator." });
  }
});

app.get('/api/cards/versions', async (req, res) => {
  const { name } = req.query;
  if (!name) return res.status(400).json({ error: "Missing card name" });

  const trimmedName = name.trim();
  try {
    let result;
    try {
      const searchUrl = `https://api.scryfall.com/cards/search?q=!%22${encodeURIComponent(trimmedName)}%22+not:token+not:art+not:funny+is:paper&unique=prints`;
      result = await fetchJson(searchUrl);
    } catch (err) {
      // Fall back to fuzzy name search if exact match 404s
      const fallbackUrl = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(trimmedName)}+not:token+not:art+not:funny+is:paper&unique=prints`;
      result = await fetchJson(fallbackUrl);
    }
    
    let prints = (result.data || []).filter(card => {
      if (!isRealCard(card)) return false;
      if (card.digital) return false;
      if (["funny", "token", "memorabilia"].includes(card.set_type || "")) return false;
      if (["silver", "gold"].includes(card.border_color || "")) return false;
      return true;
    }).flatMap(card => {
      const pricesObj = card.prices || {};
      const price = (typeof getLowestUsdPrice === 'function') ? getLowestUsdPrice(pricesObj) : parseFloat(pricesObj.usd || pricesObj.usd_low || pricesObj.usd_foil || "0.15");
      if (price === null) return [];

      return [{
        id: card.id,
        name: card.name,
        set: card.set ? card.set.toUpperCase() : "???",
        set_name: card.set_name || "Unknown Set",
        collector_number: card.collector_number || "",
        rarity: card.rarity || "common",
        artist: card.artist || card.card_faces?.map(face => face.artist).find(Boolean) || "Unknown illustrator",
        price: price || 0.15,
        prices: {
          normal: pricesObj.usd ? Number.parseFloat(pricesObj.usd) : null,
          foil: pricesObj.usd_foil ? Number.parseFloat(pricesObj.usd_foil) : null,
          etched: pricesObj.usd_etched ? Number.parseFloat(pricesObj.usd_etched) : null
        },
        image_uri: card.image_uris ? (card.image_uris.normal || card.image_uris.small) : (card.card_faces && card.card_faces[0].image_uris ? card.card_faces[0].image_uris.normal : ""),
        foil: !!pricesObj.usd_foil && !pricesObj.usd
      }];
    });

    // Add community totals and this player's preference without an N+1 query.
    const printingIds = prints.map(print => print.id);
    if (printingIds.length > 0) {
      const placeholders = printingIds.map(() => "?").join(",");
      const aggregateRows = await db.query(
        `SELECT scryfall_id,
          SUM(CASE WHEN vote = 1 THEN 1 ELSE 0 END) AS likes,
          SUM(CASE WHEN vote = -1 THEN 1 ELSE 0 END) AS dislikes
         FROM card_art_votes
         WHERE scryfall_id IN (${placeholders})
         GROUP BY scryfall_id`,
        printingIds
      );
      const voteTotals = new Map(aggregateRows.map(row => [row.scryfall_id, row]));
      const playerVotes = new Map();

      if (req.session.player) {
        const playerRows = await db.query(
          `SELECT scryfall_id, vote
           FROM card_art_votes
           WHERE player_id = ? AND scryfall_id IN (${placeholders})`,
          [req.session.player.id, ...printingIds]
        );
        playerRows.forEach(row => playerVotes.set(row.scryfall_id, row.vote));
      }

      prints = prints.map(print => ({
        ...print,
        likes: Number(voteTotals.get(print.id)?.likes || 0),
        dislikes: Number(voteTotals.get(print.id)?.dislikes || 0),
        userVote: Number(playerVotes.get(print.id) || 0)
      }));
    }

    const followedArtists = await getFollowedArtistMap(req.session.player?.id);
    prints = prints.map(print => ({
      ...print,
      artistFollowed: followedArtists.has(normalizeArtistKey(print.artist))
    }));

    const followedPrintings = prints.filter(print => print.artistFollowed && print.image_uri);
    if (followedPrintings.length > 0) {
      await Promise.all(followedPrintings.map(print => db.run(
        `INSERT INTO followed_artist_printings
         (card_name, scryfall_id, artist_key, artist_name, image_uri, set_name, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT(card_name, scryfall_id) DO UPDATE SET
           artist_key = excluded.artist_key,
           artist_name = excluded.artist_name,
           image_uri = excluded.image_uri,
           set_name = excluded.set_name,
           updated_at = CURRENT_TIMESTAMP`,
        [print.name, print.id, normalizeArtistKey(print.artist), print.artist, print.image_uri, print.set_name]
      )));
    }

    // Followed illustrators lead the gallery; price remains the tie-breaker.
    prints.sort((a, b) => Number(b.artistFollowed) - Number(a.artistFollowed) || a.price - b.price);

    // Cache the cheapest price and update the local database with it
    if (prints.length > 0) {
      const cheapest = prints[0];
      try {
        await db.run(SQL_CACHE_CARD_PRICE, [cheapest.name, cheapest.price]);
        // On Postgres the Scryfall UUID *is* the primary key, so it cannot be back-filled from a
        // card name the way the SQLite column can -- that would rewrite the row's identity. Only
        // the price is updated there; previously the whole statement threw `column "scryfall_id"
        // does not exist` and the catch below turned that into a warning.
        //
        // The `INSERT OR REPLACE` above this used to throw first and the shared catch swallowed
        // both, so neither ran. It is an upsert now (migration 0013), so this line is reachable and
        // the gallery's price caching works on Postgres.
        await db.run(
          db.isPostgres
            ? "UPDATE scryfall_cards SET price = ? WHERE LOWER(card_name) = ?"
            : "UPDATE scryfall_cards SET price = ?, scryfall_id = ? WHERE LOWER(card_name) = ?",
          db.isPostgres
            ? [cheapest.price, cheapest.name.toLowerCase()]
            : [cheapest.price, cheapest.id, cheapest.name.toLowerCase()]
        );
      } catch (dbErr) {
        console.warn(`Failed to cache cheapest price for ${cheapest.name}:`, dbErr.message);
      }
    }

    res.json(prints);
  } catch (e) {
    console.error("Failed to fetch versions:", e);
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// Art taste only. This endpoint is reachable exclusively from surfaces that
// compare printings of ONE card, where artwork is the only variable. Swiping
// between different cards is gameplay taste and belongs on /api/cards/swipes.
app.post('/api/cards/versions/:scryfallId/vote', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in to rate card art." });

  const { scryfallId } = req.params;
  const cardName = typeof req.body.cardName === "string" ? req.body.cardName.trim() : "";
  const vote = Number(req.body.vote);
  // Reject rather than silently relabel: a stale client sending swipe traffic
  // here is exactly the bug this split exists to prevent.
  if (typeof req.body.source === "string" && req.body.source.endsWith("_swipe") && req.body.source !== "art_swipe") {
    return res.status(400).json({ error: "Card swipes are gameplay taste. Post them to /api/cards/swipes." });
  }
  const voteSource = ["art_swipe", "art_gallery"].includes(req.body.source)
    ? req.body.source
    : "art_gallery";

  if (!/^[a-zA-Z0-9-]{20,64}$/.test(scryfallId)) {
    return res.status(400).json({ error: "Invalid printing ID." });
  }
  if (!cardName || cardName.length > 250) {
    return res.status(400).json({ error: "Invalid card name." });
  }
  if (![ -1, 0, 1 ].includes(vote)) {
    return res.status(400).json({ error: "Vote must be like, dislike, or clear." });
  }

  try {
    if (vote === 0) {
      await db.run(
        "DELETE FROM card_art_votes WHERE player_id = ? AND scryfall_id = ?",
        [req.session.player.id, scryfallId]
      );
    } else {
      const artistName = typeof req.body.artist === "string" ? req.body.artist.trim().slice(0, 200) : null;
      await db.run(
        `INSERT INTO card_art_votes (player_id, scryfall_id, card_name, artist, vote)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(player_id, scryfall_id) DO UPDATE SET
           card_name = excluded.card_name,
           artist = COALESCE(excluded.artist, card_art_votes.artist),
           vote = excluded.vote,
           updated_at = CURRENT_TIMESTAMP`,
        [req.session.player.id, scryfallId, cardName, artistName || null, vote]
      );
    }

    // Deliberately carries no type line, colors, or mana value: the card is
    // held constant while voting, so those dimensions say nothing about art.
    await recordPreferenceEvent(req.session.player.id, {
      eventType: vote === 1 ? "art_like" : vote === -1 ? "art_dislike" : "art_clear",
      entityType: "printing",
      entityKey: scryfallId,
      source: voteSource,
      signal: vote * 0.75,
      context: {
        cardName,
        scryfallId,
        artist: req.body.artist,
        setName: req.body.setName,
      },
    });

    const totals = await db.get(
      `SELECT
        SUM(CASE WHEN vote = 1 THEN 1 ELSE 0 END) AS likes,
        SUM(CASE WHEN vote = -1 THEN 1 ELSE 0 END) AS dislikes
       FROM card_art_votes
       WHERE scryfall_id = ?`,
      [scryfallId]
    );

    res.json({
      success: true,
      scryfallId,
      likes: Number(totals?.likes || 0),
      dislikes: Number(totals?.dislikes || 0),
      userVote: vote
    });
  } catch (error) {
    console.error("Failed to save card art vote:", error);
    res.status(500).json({ error: "Could not save your art preference." });
  }
});

// Gameplay taste. Swiping between different cards says nothing about artwork,
// so this never touches card_art_votes or the community art totals.
app.post('/api/cards/swipes', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in to teach Grimore your taste." });

  const cardName = typeof req.body.cardName === "string" ? req.body.cardName.trim() : "";
  const vote = Number(req.body.vote);
  const scryfallId = typeof req.body.scryfallId === "string" ? req.body.scryfallId.slice(0, 64) : null;
  const source = ["discover_swipe", "card_search_swipe"].includes(req.body.source)
    ? req.body.source
    : "card_search_swipe";
  // Brew context: the deck you were building when you swiped, so a Goblins
  // phase does not poison the queue you get while brewing control later.
  const contextKey = (typeof req.body.context === "string" && req.body.context.trim())
    ? req.body.context.trim().slice(0, 100)
    : "explore";

  if (!cardName || cardName.length > 250) {
    return res.status(400).json({ error: "Invalid card name." });
  }
  if (![-1, 0, 1].includes(vote)) {
    return res.status(400).json({ error: "Swipe must be like, pass, or clear." });
  }

  const cardKey = cardName.toLocaleLowerCase("en-US");

  try {
    if (vote === 0) {
      await db.run(
        "DELETE FROM card_swipes WHERE player_id = ? AND card_key = ? AND context_key = ?",
        [req.session.player.id, cardKey, contextKey]
      );
    } else {
      await db.run(
        `INSERT INTO card_swipes (player_id, card_key, card_name, scryfall_id, context_key, vote)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(player_id, card_key, context_key) DO UPDATE SET
           card_name = excluded.card_name,
           scryfall_id = excluded.scryfall_id,
           vote = excluded.vote,
           updated_at = CURRENT_TIMESTAMP`,
        [req.session.player.id, cardKey, cardName, scryfallId, contextKey, vote]
      );
    }

    await recordPreferenceEvent(req.session.player.id, {
      eventType: vote === 1 ? "swipe_like" : vote === -1 ? "swipe_pass" : "swipe_clear",
      entityType: "card",
      entityKey: cardName,
      source,
      signal: vote * 3.5,
      context: {
        cardName,
        scryfallId,
        typeLine: req.body.typeLine,
        oracleText: req.body.oracleText,
        colors: req.body.colors,
        cmc: req.body.cmc,
        price: req.body.price,
        targetDeckId: contextKey === "explore" ? undefined : contextKey,
      },
    });

    res.json({ success: true, cardName, context: contextKey, vote });
  } catch (error) {
    console.error("Failed to save card swipe:", error);
    res.status(500).json({ error: "Could not save this swipe." });
  }
});

app.get('/api/cards/rulings', async (req, res) => {
  const { id } = req.query;
  if (!id) return res.status(400).json({ error: "Missing card ID" });
  try {
    const rulingsUrl = `https://api.scryfall.com/cards/${id}/rulings`;
    const result = await fetchJson(rulingsUrl);
    res.json(result.data || []);
  } catch (e) {
    console.error("Failed to fetch rulings:", e);
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.get('/api/cards/search', async (req, res) => {
  const { q, sort, dir } = req.query;
  if (!q) return res.json({ cards: [], totalCards: 0, hasMore: false });
  
  const pageNum = parseInt(req.query.page) || 1;
  const limitNum = parseInt(req.query.limit) || 60;
  const offsetNum = (pageNum - 1) * limitNum;
  const isAdvanced = q.includes(':') || q.includes('=') || q.includes('<') || q.includes('>');

  try {
    if (isAdvanced) {
      throw new Error("Advanced search query - bypass local cache");
    }
    const queryTerm = `%${q.trim()}%`;
    
    // Count total local results
    const countRows = await db.query(
      "SELECT COUNT(*) as count FROM scryfall_cards WHERE card_name LIKE ?",
      [queryTerm]
    );
    const totalCards = countRows[0] ? countRows[0].count : 0;

    let orderClause = "CASE WHEN LOWER(c.card_name) = LOWER(?) THEN 0 ELSE 1 END, LENGTH(c.card_name) ASC";
    if (sort === 'name') {
      orderClause = `CASE WHEN LOWER(c.card_name) = LOWER(?) THEN 0 ELSE 1 END, c.card_name ${dir === 'desc' ? 'DESC' : 'ASC'}`;
    } else if (sort === 'price') {
      orderClause = `CASE WHEN LOWER(c.card_name) = LOWER(?) THEN 0 ELSE 1 END, cached_cheapest_price ${dir === 'desc' ? 'DESC' : 'ASC'}`;
    } else if (sort === 'cmc') {
      orderClause = `CASE WHEN LOWER(c.card_name) = LOWER(?) THEN 0 ELSE 1 END, c.cmc ${dir === 'desc' ? 'DESC' : 'ASC'}`;
    } else if (sort === 'rarity') {
      const d = dir === 'desc' ? 'DESC' : 'ASC';
      orderClause = `CASE WHEN LOWER(c.card_name) = LOWER(?) THEN 0 ELSE 1 END, CASE c.rarity WHEN 'mythic' THEN 1 WHEN 'rare' THEN 2 WHEN 'uncommon' THEN 3 WHEN 'common' THEN 4 ELSE 5 END ${d}`;
    } else if (sort === 'subtype') {
      const d = dir === 'desc' ? 'DESC' : 'ASC';
      orderClause = `CASE WHEN LOWER(c.card_name) = LOWER(?) THEN 0 ELSE 1 END, CASE WHEN c.type_line LIKE '%—%' THEN SUBSTR(c.type_line, INSTR(c.type_line, '—') + 1) ELSE '' END ${d}`;
    }

    const rows = await db.query(
      `SELECT c.*, p.price as cached_cheapest_price 
       FROM scryfall_cards c 
       LEFT JOIN card_price_cache p ON c.card_name = p.card_name 
       WHERE c.card_name LIKE ? 
       ORDER BY ${orderClause} 
       LIMIT ? OFFSET ?`,
      [q.trim(), queryTerm, limitNum, offsetNum]
    );
    
    if (rows.length === 0) {
      // If no local results, try falling back to Scryfall API (could be a new card)
      throw new Error("No local matching cards");
    }

    let cards = rows.map(card => {
      let colors = [];
      try {
        colors = JSON.parse(card.colors || "[]");
      } catch (e) {}
      
      const finalPrice = card.cached_cheapest_price !== null && card.cached_cheapest_price !== undefined 
        ? card.cached_cheapest_price 
        : (card.price !== null && card.price !== undefined ? card.price : 0.05);

      return {
        name: card.card_name,
        price: finalPrice,
        scryfallId: card.scryfall_id,
        type_line: card.type_line || "",
        oracle_text: card.oracle_text || "",
        mana_cost: card.mana_cost || "",
        cmc: card.cmc !== undefined ? card.cmc : 0,
        colors: colors,
        rarity: card.rarity || "common",
        image_uri: card.scryfall_id 
          ? `https://cards.scryfall.io/normal/front/${card.scryfall_id[0]}/${card.scryfall_id[1]}/${card.scryfall_id}.jpg` 
          : ""
      };
    });
    cards = await applyFollowedArtistPreferences(cards, req.session.player?.id);
    
    const hasMore = (offsetNum + cards.length) < totalCards;
    res.json({ cards, totalCards, hasMore });
  } catch (e) {
    try {
      const scryfallPageSize = 175;
      const scryfallPage = Math.floor(offsetNum / scryfallPageSize) + 1;
      const scryfallOffset = offsetNum % scryfallPageSize;
      let searchUrl = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(q)}+not:funny+not:token+not:art+is:paper&page=${scryfallPage}`;
      
      let scryfallOrder = 'name';
      if (sort === 'price') scryfallOrder = 'usd';
      else if (sort === 'cmc') scryfallOrder = 'cmc';
      else if (sort === 'rarity') scryfallOrder = 'rarity';
      
      if (sort !== 'subtype') {
        searchUrl += `&order=${encodeURIComponent(scryfallOrder)}`;
        if (dir === 'asc' || dir === 'desc') {
          searchUrl += `&dir=${encodeURIComponent(dir)}`;
        }
      } else {
        searchUrl += `&order=name`;
      }
      
      const result = await fetchJson(searchUrl);
      const filteredData = (result.data || []).filter(card => {
        const layout = card.layout || "";
        if (["token", "double_faced_token", "emblem", "art_series", "memorabilia"].includes(layout)) return false;

        const set_type = card.set_type || "";
        if (["funny", "token", "memorabilia"].includes(set_type)) return false;

        const border_color = card.border_color || "";
        if (border_color === "silver" || border_color === "gold") return false;

        if (card.digital) return false;

        const leg = card.legalities || {};
        const isLegalSomewhere = Object.values(leg).some(status => status === "legal" || status === "restricted");
        if (!isLegalSomewhere) return false;

        return true;
      });
      const followedArtists = await getFollowedArtistMap(req.session.player?.id);
      let cards = filteredData.map(card => {
        const price = getLowestUsdPrice(card.prices);
        const artist = card.artist || card.card_faces?.map(face => face.artist).find(Boolean) || "";
        return {
          name: card.name,
          price: price ?? 0.05,
          scryfallId: card.id,
          type_line: card.type_line || "",
          oracle_text: card.oracle_text || "",
          mana_cost: card.mana_cost || "",
          cmc: card.cmc !== undefined ? card.cmc : 0,
          colors: card.colors || [],
          rarity: card.rarity || "common",
          artist,
          artistFollowed: followedArtists.has(normalizeArtistKey(artist)),
          image_uri: card.image_uris ? (card.image_uris.normal || card.image_uris.small) : (card.card_faces && card.card_faces[0].image_uris ? card.card_faces[0].image_uris.normal : "")
        };
      });

      if (sort === 'subtype') {
        const getSubtype = (typeLine) => {
          if (!typeLine) return "";
          const parts = typeLine.split(/—/);
          return parts.length > 1 ? parts[1].trim() : "";
        };

        cards.sort((a, b) => {
          const subA = getSubtype(a.type_line);
          const subB = getSubtype(b.type_line);
          if (subA === subB) {
            return a.name.localeCompare(b.name);
          }
          return dir === 'desc' ? subB.localeCompare(subA) : subA.localeCompare(subB);
        });
      }

      cards = cards.slice(scryfallOffset, scryfallOffset + limitNum);
      cards = await applyFollowedArtistPreferences(cards, req.session.player?.id);
      
      const totalCards = result.total_cards || cards.length;
      const hasMore = (offsetNum + cards.length) < totalCards;
      res.json({ cards, totalCards, hasMore });
    } catch (fallbackErr) {
      res.json({ cards: [], totalCards: 0, hasMore: false });
    }
  }
});

app.get('/api/cards/details', async (req, res) => {
  const { name } = req.query;
  if (!name) return res.status(400).json({ error: "Missing card name" });
  
  // 1. Try Scryfall live lookup to get legalities, latest printings, etc.
  try {
    const liveData = await fetchJson(`https://api.scryfall.com/cards/named?exact=${encodeURIComponent(name)}`);

    if (liveData) {
      // Extract face details for double faced cards
      let oracleText = liveData.oracle_text || "";
      let typeLine = liveData.type_line || "";
      let manaCost = liveData.mana_cost || "";
      
      if (liveData.card_faces && liveData.card_faces.length > 0) {
        // Double faced card
        const face1 = liveData.card_faces[0];
        oracleText = face1.oracle_text || "";
        typeLine = face1.type_line || "";
        manaCost = face1.mana_cost || "";
      }

      const livePrice = getLowestUsdPrice(liveData.prices);
      return res.json({
        name: liveData.name,
        price: livePrice ?? 0.10,
        scryfallId: liveData.id,
        type_line: typeLine,
        oracle_text: oracleText,
        mana_cost: manaCost,
        cmc: liveData.cmc !== undefined ? liveData.cmc : 0,
        colors: liveData.colors || [],
        rarity: liveData.rarity || "common",
        legalities: liveData.legalities || {}
      });
    }
  } catch (liveErr) {
    console.warn(`Scryfall live details lookup failed for '${name}':`, liveErr.message);
  }

  // 2. Fallback: query local database card cache
  try {
    const details = await getCheapestCardPrice(name);
    res.json({
      name,
      price: details.price,
      scryfallId: details.scryfallId,
      type_line: details.type_line || "",
      oracle_text: details.oracle_text || "",
      mana_cost: details.mana_cost || "",
      cmc: details.cmc !== undefined ? details.cmc : 0,
      colors: details.colors || [],
      rarity: details.rarity || "common",
      legalities: { commander: "legal" }
    });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// ── YOUTUBE REPLAY HARNESS ENDPOINTS ────────────────────────────────
const YOUTUBE_REPLAYS = [
  {
    id: "gk-ep40-atraxa-v-edgar",
    title: "Game Knights #40: Atraxa vs Edgar Markov vs Krenko vs Yuriko",
    channel: "Command Zone",
    format: "Commander 4P",
    players: [
      { id: "p1", name: "JLK", commander: "Atraxa, Praetors' Voice", life: 40 },
      { id: "p2", name: "Jimmy", commander: "Edgar Markov", life: 40 },
      { id: "p3", name: "Guest 1", commander: "Krenko, Mob Boss", life: 40 },
      { id: "p4", name: "Guest 2", commander: "Yuriko, the Tiger's Shadow", life: 40 }
    ],
    steps: [
      { step: 1, turn: 1, player: "p1", action: "PLAY_LAND", card: "Command Tower", text: "JLK plays Command Tower." },
      { step: 2, turn: 1, player: "p1", action: "CAST_SPELL", card: "Sol Ring", text: "JLK casts Sol Ring." },
      { step: 3, turn: 1, player: "p1", action: "TAP_CARD", card: "Command Tower", text: "JLK taps Command Tower for mana." },
      { step: 4, turn: 1, player: "p1", action: "PASS_PRIORITY", text: "Priority passes clockwise around the table." },
      { step: 5, turn: 1, player: "p1", action: "RESOLVE_STACK", text: "Sol Ring enters the battlefield." },
      { step: 6, turn: 1, player: "p2", action: "PLAY_LAND", card: "Blood Crypt", text: "Jimmy plays Blood Crypt untapped (pays 2 life)." },
      { step: 7, turn: 1, player: "p2", action: "CHANGE_LIFE", target: "p2", amount: -2, text: "Jimmy pays 2 life for Blood Crypt (38 HP)." },
      { step: 8, turn: 1, player: "p3", action: "PLAY_LAND", card: "Mountain", text: "Guest 1 plays Mountain." },
      { step: 9, turn: 1, player: "p4", action: "PLAY_LAND", card: "Island", text: "Guest 2 plays Island." },
      { step: 10, turn: 2, player: "p1", action: "CAST_COMMANDER", commander: "Atraxa, Praetors' Voice", text: "JLK casts Commander Atraxa, Praetors' Voice." },
      { step: 11, turn: 2, player: "p1", action: "PASS_PRIORITY", text: "Priority passes around the table." },
      { step: 12, turn: 2, player: "p1", action: "RESOLVE_STACK", text: "Atraxa enters the battlefield!" },
      { step: 13, turn: 2, player: "p2", action: "CAST_SPELL", card: "Vampire Nighthawk", text: "Jimmy casts Vampire Nighthawk." },
      { step: 14, turn: 2, player: "p3", action: "CAST_COMMANDER", commander: "Krenko, Mob Boss", text: "Guest 1 casts Commander Krenko." },
      { step: 15, turn: 3, player: "p1", action: "ATTACK", attacker: "Atraxa, Praetors' Voice", target: "p2", text: "JLK attacks Jimmy with Atraxa (4 damage, Lifelink)." },
      { step: 16, turn: 3, player: "p1", action: "DEAL_COMMANDER_DAMAGE", attacker: "p1", defender: "p2", amount: 4, text: "Atraxa deals 4 Commander Damage to Jimmy (36 HP)." },
      { step: 17, turn: 3, player: "p1", action: "CHANGE_LIFE", target: "p1", amount: 4, text: "JLK gains 4 life from Lifelink (44 HP)." }
    ]
  },
  {
    id: "cedh-final-2026",
    title: "cEDH World Championship Final: Rograkh/Silas vs Tymna/Kraum",
    channel: "Play to Win",
    format: "cEDH 4P",
    players: [
      { id: "p1", name: "Player A", commander: "Rograkh, Son of Rohgahh", life: 40 },
      { id: "p2", name: "Player B", commander: "Tymna the Weaver", life: 40 },
      { id: "p3", name: "Player C", commander: "Kraum, Ludevic's Opus", life: 40 },
      { id: "p4", name: "Player D", commander: "Thrasios, Triton Hero", life: 40 }
    ],
    steps: [
      { step: 1, turn: 1, player: "p1", action: "PLAY_LAND", card: "Gemstone Caverns", text: "Player A starts with Gemstone Caverns in play." },
      { step: 2, turn: 1, player: "p1", action: "CAST_SPELL", card: "Mox Diamond", text: "Player A casts Mox Diamond, discarding Polluted Delta." },
      { step: 3, turn: 1, player: "p1", action: "CAST_SPELL", card: "Rhystic Study", text: "Player A attempts Turn 1 Rhystic Study!" },
      { step: 4, turn: 1, player: "p2", action: "CAST_SPELL", card: "Force of Will", text: "Player B casts Force of Will pitching Brainstorm!" },
      { step: 5, turn: 1, player: "p2", action: "RESOLVE_STACK", text: "Force of Will counters Rhystic Study!" }
    ]
  }
];

app.get('/api/sandbox/replays', (req, res) => {
  res.json({ success: true, replays: YOUTUBE_REPLAYS });
});

app.get('/api/sandbox/replays/:replayId', (req, res) => {
  const replay = YOUTUBE_REPLAYS.find(r => r.id === req.params.replayId);
  if (!replay) return res.status(404).json({ error: "Replay not found." });
  res.json({ success: true, replay });
});

// ── AI OPPONENT META DECKS & DECK PARSER FOR ARENA PLAYTEST ENGINE ─────────
const AI_META_DECKS = [
  {
    id: "modern-burn",
    name: "Modern Red Deck Wins (Burn)",
    format: "modern",
    archetype: "Aggro",
    description: "Lightning-fast 60-card Modern Burn with Goblin Guide, Monastery Swiftspear, and Lightning Bolt.",
    cards: [
      { name: "Goblin Guide", qty: 4, type: "Creature — Goblin Scout", manaCost: "{R}", cmc: 1, power: 2, toughness: 2 },
      { name: "Monastery Swiftspear", qty: 4, type: "Creature — Human Monk", manaCost: "{R}", cmc: 1, power: 1, toughness: 2 },
      { name: "Eidolon of the Great Revel", qty: 4, type: "Enchantment Creature — Spirit", manaCost: "{R}{R}", cmc: 2, power: 2, toughness: 2 },
      { name: "Lightning Bolt", qty: 4, type: "Instant", manaCost: "{R}", cmc: 1 },
      { name: "Lava Spike", qty: 4, type: "Sorcery", manaCost: "{R}", cmc: 1 },
      { name: "Rift Bolt", qty: 4, type: "Sorcery", manaCost: "{2}{R}", cmc: 3 },
      { name: "Boros Charm", qty: 4, type: "Instant", manaCost: "{R}{W}", cmc: 2 },
      { name: "Searing Blaze", qty: 4, type: "Instant", manaCost: "{R}{R}", cmc: 2 },
      { name: "Skewer the Critics", qty: 4, type: "Sorcery", manaCost: "{2}{R}", cmc: 3 },
      { name: "Inspiring Vantage", qty: 4, type: "Land — Mountain Plains", manaCost: "", cmc: 0 },
      { name: "Sacred Foundry", qty: 4, type: "Land — Mountain Plains", manaCost: "", cmc: 0 },
      { name: "Arid Mesa", qty: 4, type: "Land — Fetch", manaCost: "", cmc: 0 },
      { name: "Mountain", qty: 12, type: "Basic Land — Mountain", manaCost: "", cmc: 0 }
    ]
  },
  {
    id: "modern-murktide",
    name: "Modern Izzet Murktide",
    format: "modern",
    archetype: "Midrange / Tempo",
    description: "Premier Modern tempo deck with Dragon's Rage Channeler, Murktide Regent, and Counterspell.",
    cards: [
      { name: "Dragon's Rage Channeler", qty: 4, type: "Creature — Human Shaman", manaCost: "{R}", cmc: 1, power: 1, toughness: 1 },
      { name: "Ragavan, Nimble Pilferer", qty: 4, type: "Legendary Creature — Monkey Pirate", manaCost: "{R}", cmc: 1, power: 2, toughness: 1 },
      { name: "Murktide Regent", qty: 4, type: "Creature — Dragon", manaCost: "{5}{U}{U}", cmc: 7, power: 3, toughness: 3 },
      { name: "Lightning Bolt", qty: 4, type: "Instant", manaCost: "{R}", cmc: 1 },
      { name: "Counterspell", qty: 4, type: "Instant", manaCost: "{U}{U}", cmc: 2 },
      { name: "Expressive Iteration", qty: 4, type: "Sorcery", manaCost: "{U}{R}", cmc: 2 },
      { name: "Unholy Heat", qty: 4, type: "Instant", manaCost: "{R}", cmc: 1 },
      { name: "Mishra's Bauble", qty: 4, type: "Artifact", manaCost: "{0}", cmc: 0 },
      { name: "Consider", qty: 4, type: "Instant", manaCost: "{U}", cmc: 1 },
      { name: "Steam Vents", qty: 4, type: "Land — Island Mountain", manaCost: "", cmc: 0 },
      { name: "Scalding Tarn", qty: 4, type: "Land — Fetch", manaCost: "", cmc: 0 },
      { name: "Spirebluff Canal", qty: 4, type: "Land — Fast", manaCost: "", cmc: 0 },
      { name: "Island", qty: 8, type: "Basic Land — Island", manaCost: "", cmc: 0 },
      { name: "Mountain", qty: 4, type: "Basic Land — Mountain", manaCost: "", cmc: 0 }
    ]
  },
  {
    id: "edh-atraxa",
    name: "EDH Atraxa +1/+1 Counters",
    format: "edh",
    archetype: "Commander 100",
    commander: "Atraxa, Praetors' Voice",
    description: "4-Color Proliferate and +1/+1 Counters EDH Deck led by Atraxa.",
    cards: [
      { name: "Atraxa, Praetors' Voice", qty: 1, isCommander: true, type: "Legendary Creature — Angel Horror", manaCost: "{G}{W}{U}{B}", cmc: 4, power: 4, toughness: 4 },
      { name: "Sol Ring", qty: 1, type: "Artifact", manaCost: "{1}", cmc: 1 },
      { name: "Arcane Signet", qty: 1, type: "Artifact", manaCost: "{2}", cmc: 2 },
      { name: "Command Tower", qty: 1, type: "Land", manaCost: "", cmc: 0 },
      { name: "Hardened Scales", qty: 1, type: "Enchantment", manaCost: "{G}", cmc: 1 },
      { name: "Doubling Season", qty: 1, type: "Enchantment", manaCost: "{4}{G}", cmc: 5 },
      { name: "Evolution Sage", qty: 1, type: "Creature — Elf Druid", manaCost: "{2}{G}", cmc: 3, power: 3, toughness: 2 },
      { name: "Forgotten Ancient", qty: 1, type: "Creature — Elemental", manaCost: "{3}{G}", cmc: 4, power: 0, toughness: 3 },
      { name: "Swords to Plowshares", qty: 1, type: "Instant", manaCost: "{W}", cmc: 1 },
      { name: "Counterspell", qty: 1, type: "Instant", manaCost: "{U}{U}", cmc: 2 },
      // Filled out to a legal 100 (was 50). No 0/0 "enters with counters" creatures: the
      // sandbox does not run ETB counters, so its SBA check would kill them on arrival.
      { name: "Birds of Paradise", qty: 1, type: "Creature — Bird", manaCost: "{G}", cmc: 1, power: 0, toughness: 1 },
      { name: "Llanowar Elves", qty: 1, type: "Creature — Elf Druid", manaCost: "{G}", cmc: 1, power: 1, toughness: 1 },
      { name: "Gilded Goose", qty: 1, type: "Creature — Bird", manaCost: "{G}", cmc: 1, power: 0, toughness: 2 },
      { name: "Experiment One", qty: 1, type: "Creature — Human Ooze", manaCost: "{G}", cmc: 1, power: 1, toughness: 1 },
      { name: "Bloom Tender", qty: 1, type: "Creature — Elf Druid", manaCost: "{1}{G}", cmc: 2, power: 1, toughness: 1 },
      { name: "Sakura-Tribe Elder", qty: 1, type: "Creature — Snake Shaman", manaCost: "{1}{G}", cmc: 2, power: 1, toughness: 1 },
      { name: "Thrummingbird", qty: 1, type: "Creature — Phyrexian Bird Horror", manaCost: "{1}{U}", cmc: 2, power: 1, toughness: 1 },
      { name: "Grateful Apparition", qty: 1, type: "Creature — Spirit", manaCost: "{1}{W}", cmc: 2, power: 1, toughness: 1 },
      { name: "Flux Channeler", qty: 1, type: "Creature — Human Wizard", manaCost: "{2}{U}", cmc: 3, power: 2, toughness: 2 },
      { name: "Managorger Hydra", qty: 1, type: "Creature — Hydra", manaCost: "{2}{G}", cmc: 3, power: 1, toughness: 1 },
      { name: "Rishkar, Peema Renegade", qty: 1, type: "Legendary Creature — Elf Druid", manaCost: "{2}{G}", cmc: 3, power: 2, toughness: 2 },
      { name: "Good-Fortune Unicorn", qty: 1, type: "Creature — Unicorn", manaCost: "{1}{G}{W}", cmc: 3, power: 2, toughness: 2 },
      { name: "Wood Elves", qty: 1, type: "Creature — Elf Scout", manaCost: "{2}{G}", cmc: 3, power: 1, toughness: 1 },
      { name: "Eternal Witness", qty: 1, type: "Creature — Human Shaman", manaCost: "{1}{G}{G}", cmc: 3, power: 2, toughness: 1 },
      { name: "Pir, Imaginative Rascal", qty: 1, type: "Legendary Creature — Human", manaCost: "{2}{G}", cmc: 3, power: 1, toughness: 1 },
      { name: "Corpsejack Menace", qty: 1, type: "Creature — Fungus", manaCost: "{2}{B}{G}", cmc: 4, power: 4, toughness: 4 },
      { name: "Master Biomancer", qty: 1, type: "Creature — Elf Wizard", manaCost: "{2}{G}{U}", cmc: 4, power: 2, toughness: 4 },
      { name: "Fathom Mage", qty: 1, type: "Creature — Human Wizard", manaCost: "{2}{G}{U}", cmc: 4, power: 1, toughness: 1 },
      { name: "Ivy Lane Denizen", qty: 1, type: "Creature — Elf Warrior", manaCost: "{3}{G}", cmc: 4, power: 2, toughness: 3 },
      { name: "Kalonian Hydra", qty: 1, type: "Creature — Hydra", manaCost: "{3}{G}{G}", cmc: 5, power: 4, toughness: 4 },
      { name: "Deepglow Skate", qty: 1, type: "Creature — Fish", manaCost: "{4}{U}", cmc: 5, power: 3, toughness: 3 },
      { name: "Avenger of Zendikar", qty: 1, type: "Creature — Elemental", manaCost: "{5}{G}{G}", cmc: 7, power: 5, toughness: 5 },
      { name: "Path to Exile", qty: 1, type: "Instant", manaCost: "{W}", cmc: 1 },
      { name: "Heroic Intervention", qty: 1, type: "Instant", manaCost: "{1}{G}", cmc: 2 },
      { name: "Assassin's Trophy", qty: 1, type: "Instant", manaCost: "{B}{G}", cmc: 2 },
      { name: "Cyclonic Rift", qty: 1, type: "Instant", manaCost: "{1}{U}", cmc: 2 },
      { name: "Anguished Unmaking", qty: 1, type: "Instant", manaCost: "{1}{W}{B}", cmc: 3 },
      { name: "Teferi's Protection", qty: 1, type: "Instant", manaCost: "{2}{W}", cmc: 3 },
      { name: "Beast Within", qty: 1, type: "Instant", manaCost: "{2}{G}", cmc: 3 },
      { name: "Inspiring Call", qty: 1, type: "Instant", manaCost: "{2}{G}", cmc: 3 },
      { name: "Demonic Tutor", qty: 1, type: "Sorcery", manaCost: "{1}{B}", cmc: 2 },
      { name: "Farseek", qty: 1, type: "Sorcery", manaCost: "{1}{G}", cmc: 2 },
      { name: "Three Visits", qty: 1, type: "Sorcery", manaCost: "{1}{G}", cmc: 2 },
      { name: "Cultivate", qty: 1, type: "Sorcery", manaCost: "{2}{G}", cmc: 3 },
      { name: "Kodama's Reach", qty: 1, type: "Sorcery", manaCost: "{2}{G}", cmc: 3 },
      { name: "Toxic Deluge", qty: 1, type: "Sorcery", manaCost: "{2}{B}", cmc: 3 },
      { name: "Vindicate", qty: 1, type: "Sorcery", manaCost: "{1}{W}{B}", cmc: 3 },
      { name: "Wrath of God", qty: 1, type: "Sorcery", manaCost: "{2}{W}{W}", cmc: 4 },
      { name: "Tezzeret's Gambit", qty: 1, type: "Sorcery", manaCost: "{3}{U/P}", cmc: 4 },
      { name: "Bred for the Hunt", qty: 1, type: "Enchantment", manaCost: "{1}{G}{U}", cmc: 3 },
      { name: "Rhystic Study", qty: 1, type: "Enchantment", manaCost: "{2}{U}", cmc: 3 },
      { name: "Guardian Project", qty: 1, type: "Enchantment", manaCost: "{3}{G}", cmc: 4 },
      { name: "Felidar Retreat", qty: 1, type: "Enchantment", manaCost: "{3}{W}", cmc: 4 },
      { name: "Smothering Tithe", qty: 1, type: "Enchantment", manaCost: "{3}{W}", cmc: 4 },
      { name: "Inexorable Tide", qty: 1, type: "Enchantment", manaCost: "{3}{U}{U}", cmc: 5 },
      { name: "Ozolith, the Shattered Spire", qty: 1, type: "Legendary Artifact", manaCost: "{1}{G}", cmc: 2 },
      { name: "Talisman of Unity", qty: 1, type: "Artifact", manaCost: "{2}", cmc: 2 },
      { name: "Fellwar Stone", qty: 1, type: "Artifact", manaCost: "{2}", cmc: 2 },
      { name: "Swiftfoot Boots", qty: 1, type: "Artifact — Equipment", manaCost: "{2}", cmc: 2 },
      { name: "Lightning Greaves", qty: 1, type: "Artifact — Equipment", manaCost: "{2}", cmc: 2 },
      { name: "Contagion Engine", qty: 1, type: "Artifact", manaCost: "{6}", cmc: 6 },
      { name: "Vraska, Golgari Queen", qty: 1, type: "Legendary Planeswalker — Vraska", manaCost: "{2}{B}{G}", cmc: 4 },
      { name: "Tamiyo, Field Researcher", qty: 1, type: "Legendary Planeswalker — Tamiyo", manaCost: "{1}{G}{W}{U}", cmc: 4 },
      { name: "Ajani, Mentor of Heroes", qty: 1, type: "Legendary Planeswalker — Ajani", manaCost: "{3}{G}{W}", cmc: 5 },
      { name: "Exotic Orchard", qty: 1, type: "Land", manaCost: "", cmc: 0 },
      { name: "Reflecting Pool", qty: 1, type: "Land", manaCost: "", cmc: 0 },
      { name: "Breeding Pool", qty: 1, type: "Land — Forest Island", manaCost: "", cmc: 0 },
      { name: "Temple Garden", qty: 1, type: "Land — Forest Plains", manaCost: "", cmc: 0 },
      { name: "Overgrown Tomb", qty: 1, type: "Land — Swamp Forest", manaCost: "", cmc: 0 },
      { name: "Watery Grave", qty: 1, type: "Land — Island Swamp", manaCost: "", cmc: 0 },
      { name: "Godless Shrine", qty: 1, type: "Land — Plains Swamp", manaCost: "", cmc: 0 },
      { name: "Hallowed Fountain", qty: 1, type: "Land — Plains Island", manaCost: "", cmc: 0 },
      { name: "Misty Rainforest", qty: 1, type: "Land", manaCost: "", cmc: 0 },
      { name: "Verdant Catacombs", qty: 1, type: "Land", manaCost: "", cmc: 0 },
      { name: "Forest", qty: 8, type: "Basic Land — Forest", manaCost: "", cmc: 0 },
      { name: "Island", qty: 6, type: "Basic Land — Island", manaCost: "", cmc: 0 },
      { name: "Plains", qty: 6, type: "Basic Land — Plains", manaCost: "", cmc: 0 },
      { name: "Swamp", qty: 6, type: "Basic Land — Swamp", manaCost: "", cmc: 0 }
    ]
  }
];

app.get('/api/sandbox/ai-meta-decks', (req, res) => {
  res.json({ success: true, decks: AI_META_DECKS });
});

app.get('/api/decks', async (req, res) => {
  try {
    let decks = [];
    if (req.session && req.session.player) {
      decks = await db.query(
        `SELECT d.id, d.deck_name as name, d.format, d.cheapest_total_price, d.is_public,
                (SELECT COALESCE(SUM(COALESCE(quantity, 1)), 0) FROM deck_cards WHERE deck_id = d.id) as card_count,
                (SELECT card_name FROM deck_cards WHERE deck_id = d.id AND is_commander = 1 LIMIT 1) as commander
         FROM decks d
         WHERE d.player_id = ?
         ORDER BY d.rowid DESC`,
        [req.session.player.id]
      );
    } else {
      decks = await db.query(
        `SELECT d.id, d.deck_name as name, d.format, d.cheapest_total_price, d.is_public,
                (SELECT COALESCE(SUM(COALESCE(quantity, 1)), 0) FROM deck_cards WHERE deck_id = d.id) as card_count,
                (SELECT card_name FROM deck_cards WHERE deck_id = d.id AND is_commander = 1 LIMIT 1) as commander
         FROM decks d
         WHERE d.is_public = 1
         ORDER BY d.rowid DESC
         LIMIT 20`
      );
    }
    // signedIn tells the play table whether these are the player's own decks or community ones.
    res.json({ success: true, signedIn: !!(req.session && req.session.player), decks: decks || [] });
  } catch (err) {
    console.error("Error fetching /api/decks:", err);
    console.error(err); res.status(500).json({ error: "Internal server error." });
  }
});

app.post('/api/sandbox/parse-deck', async (req, res) => {
  try {
    const { deckText, format } = req.body || {};
    if (!deckText || !deckText.trim()) return res.status(400).json({ error: "Deck text is required" });

    const lines = deckText.trim().split('\n');
    const parsedCards = [];

    for (let line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('Deck:')) continue;

      const match = trimmed.match(/^(\d+)?x?\s*(.+)$/i);
      if (match) {
        const qty = parseInt(match[1] || '1', 10);
        const name = match[2].replace(/\(.*?\)/g, '').replace(/\*F\*/g, '').trim();
        const isCommander = line.toLowerCase().includes('*cmdr*') || line.toLowerCase().includes('commander');
        if (name) {
          try {
            const details = await getCheapestCardPrice(name);
            parsedCards.push({
              name: details.name || name,
              qty,
              isCommander,
              type: details.type_line || "Spell",
              manaCost: details.mana_cost || "",
              cmc: details.cmc !== undefined ? details.cmc : 1,
              oracleText: details.oracle_text || "",
              scryfallId: details.scryfallId
            });
          } catch(e) {
            parsedCards.push({ name, qty, isCommander, type: "Spell", manaCost: "{1}", cmc: 1 });
          }
        }
      }
    }
    res.json({ success: true, count: parsedCards.length, cards: parsedCards });
  } catch (err) {
    console.error(err); res.status(500).json({ error: "Internal server error." });
  }
});

app.post('/api/cards/details-batch', async (req, res) => {
  const { names } = req.body;
  if (!names || !Array.isArray(names)) {
    return res.status(400).json({ error: "Missing or invalid names list" });
  }
  try {
    const results = await resolveCardDetailsBatch(names);
    res.json(results);
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.post('/api/decks/builder-save', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Not logged in." });
  const { deckId, deckName, commanderCards, mainboardCards, isPublic, featuredCardName, format, keepCheapest, customTags } = req.body;
  if (!deckName) return res.status(400).json({ error: "Deck name is required." });
  
  if (isProfane(deckName)) {
    return res.status(400).json({ error: "Inappropriate content detected. Please choose a different deck name." });
  }
  for (const c of (mainboardCards || [])) {
    if (c.custom_tag && isProfane(c.custom_tag)) {
      return res.status(400).json({ error: "Inappropriate content detected in tag names." });
    }
  }
  for (const c of (commanderCards || [])) {
    if (c.custom_tag && isProfane(c.custom_tag)) {
      return res.status(400).json({ error: "Inappropriate content detected in tag names." });
    }
  }
  if (customTags && Array.isArray(customTags)) {
    for (const tag of customTags) {
      if (typeof tag === 'string' && isProfane(tag)) {
        return res.status(400).json({ error: "Inappropriate content detected in deck tags." });
      }
    }
  }
  
  const playerId = req.session.player.id;
  const finalIsPublic = isPublic === 0 ? 0 : 1; // Default to public (1)
  const finalKeepCheapest = keepCheapest === 1 ? 1 : 0; // Default to 0 (disabled)
  
  try {
    let targetDeckId = deckId;
    let isEditing = false;
    if (targetDeckId) {
      const existing = await db.get("SELECT id FROM decks WHERE id = ? AND player_id = ?", [targetDeckId, playerId]);
      if (existing) {
        isEditing = true;
      } else {
        targetDeckId = null; // if deck ID doesn't belong to player, treat as new or error
      }
    }
    
    if (!targetDeckId) {
      targetDeckId = 'd_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
    }
    
    let totalPrice = 0;
    const allCards = [];
    
    const cardNames = [
      ...(commanderCards || []).map(c => c.name),
      ...(mainboardCards || []).map(c => c.name)
    ];
    
    const resolvedBatch = await resolveCardDetailsBatch(cardNames);
    
    [
      ...(commanderCards || []).map(c => ({...c, isCommander: 1})),
      ...(mainboardCards || []).map(c => ({...c, isCommander: 0}))
    ].forEach(c => {
      const details = resolvedBatch[c.name] || {};
      const isBasic = isBasicLand(c.name);
      
      // Default to cheapest resolved details
      let finalPrice = isBasic ? 0.00 : (details.price !== null && details.price !== undefined ? details.price : 0.10);
      let finalScryfallId = details.scryfallId;

      // If keepCheapest is disabled, and client provides specific printing versions/prices, preserve them
      if (finalKeepCheapest !== 1 && c.scryfallId && c.price !== undefined) {
        finalPrice = isBasic ? 0.00 : parseFloat(c.price) || 0.10;
        finalScryfallId = c.scryfallId;
      }

      const qty = c.qty !== undefined ? (parseInt(c.qty, 10) || 1) : (c.quantity !== undefined ? (parseInt(c.quantity, 10) || 1) : 1);
      
      const cardObj = {
        name: c.name,
        price: finalPrice,
        qty,
        scryfallId: finalScryfallId,
        custom_tag: c.custom_tag,
        isCommander: c.isCommander
      };
      
      totalPrice += finalPrice * qty;
      allCards.push(cardObj);
    });
    
    const commObj = {};
    (commanderCards || []).forEach(c => { commObj[c.name] = c; });
    const finalFeaturedCardName = featuredCardName || computeFeaturedCard(commObj, allCards);
    
    if (isEditing) {
      await db.run(`
        UPDATE decks
        SET deck_name = ?, cheapest_total_price = ?, is_public = ?, featured_card_name = ?, format = ?, keep_cheapest = ?, custom_tags = ?, last_checked = CURRENT_TIMESTAMP
        WHERE id = ? AND player_id = ?
      `, [deckName, parseFloat(totalPrice.toFixed(2)), finalIsPublic, finalFeaturedCardName, format || 'commander', finalKeepCheapest, JSON.stringify(customTags || []), targetDeckId, playerId]);
      
      await db.run("DELETE FROM deck_cards WHERE deck_id = ?", [targetDeckId]);
    } else {
      await db.run(`
        INSERT INTO decks (id, player_id, moxfield_url, deck_name, cheapest_total_price, last_checked, is_public, featured_card_name, format, keep_cheapest, custom_tags)
        VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?, ?, ?, ?, ?)
      `, [targetDeckId, playerId, 'visual-' + targetDeckId, deckName, parseFloat(totalPrice.toFixed(2)), finalIsPublic, finalFeaturedCardName, format || 'commander', finalKeepCheapest, JSON.stringify(customTags || [])]);
    }
    
    for (let card of allCards) {
      await db.run(
        "INSERT INTO deck_cards (deck_id, card_name, cheapest_card_price, quantity, scryfall_id, custom_tag, is_commander) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [targetDeckId, card.name, card.price, card.qty, card.scryfallId, card.custom_tag || null, card.isCommander]
      );
    }
    
    // Validate deck legality against all active rules (banlist, rarities, colors, budget)
    const validation = await validateDeckLegality(targetDeckId);
    const isLegal = validation.isLegal ? 1 : 0;
    const legalityReason = validation.reason || null;
    
    await db.run(
      "UPDATE decks SET is_legal = ?, legality_reason = ? WHERE id = ?",
      [isLegal, legalityReason, targetDeckId]
    );
    
    if (!isEditing) {
      const activeSeason = await db.get("SELECT id FROM seasons WHERE is_active = 1");
      if (activeSeason) {
        try {
          // Was `if (isPostgres)` -- a bare identifier that is not declared anywhere in this
          // file (every other site reads `db.isPostgres`), so this threw ReferenceError and the
          // catch below swallowed it. The stats row was never written on either dialect.
          await db.run(SQL_INIT_DECK_STATS, [targetDeckId, activeSeason.id]);
        } catch (err) {
          // Ignore duplicate stats entry if already exists
        }
      }
    }
    
    invalidateDeckCache(targetDeckId);
    res.json({ success: true, deckId: targetDeckId });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// MTGJSON Database Sync Endpoints
app.post('/api/admin/sync-mtgjson', (req, res) => {
  if (!req.session.player || !req.session.player.username || req.session.player.username.toLowerCase() !== 'nickbuildsdecks') {
    return res.status(403).json({ error: "Access denied. Personal Administrator only." });
  }
  
  mtgjsonService.downloadAndUnzipMTGJSON().catch(err => {
    console.error("MTGJSON Sync Failed:", err);
  });
  
  res.json({ success: true, message: "Sync started in background." });
});

app.get('/api/admin/sync-mtgjson/status', (req, res) => {
  if (!req.session.player || !req.session.player.username || req.session.player.username.toLowerCase() !== 'nickbuildsdecks') {
    return res.status(403).json({ error: "Access denied. Personal Administrator only." });
  }
  res.json(global.mtgjsonSyncStatus || { status: 'idle', progress: 0, message: 'System ready.' });
});

// Auth alias: /api/auth/me — same as /api/auth/status
app.get('/api/auth/me', (req, res) => {
  if (req.session.player) {
    res.json({ loggedIn: true, player: req.session.player, user: req.session.player });
  } else {
    res.json({ loggedIn: false });
  }
});

// Google sign-in: the page uses the client id set in GOOGLE_CLIENT_ID, so a new sign-in key needs no code change.
// A client id is public by design (it is sent to Google from the browser); no secret is used or exposed.
app.get('/api/config/google', (req, res) => {
  res.json({ clientId: googleClientId || null });
});

// Affiliate monetization config
app.get('/api/config/affiliates', (req, res) => {
  res.json({
    // Defaulted to 'grimore', which is not a real affiliate id, so an unset TCGPLAYER_AFFILIATE_ID
    // silently broke attribution on every purchase link -- and it is unset on the VM today. CLAUDE.md
    // requires every purchase link to carry xJoE0d, which is also what every hard-coded link in
    // public/ already uses, so the documented id is the default here as it is in apps/api.
    tcgplayerAffiliateId: process.env.TCGPLAYER_AFFILIATE_ID || 'xJoE0d',
    // No Card Kingdom affiliate id exists, so there is nothing to fall back to. 'grimore' produced a
    // link that looked attributed and was not; null lets the client leave the link unattributed
    // honestly, which is what apps/api returns.
    cardKingdomAffiliateId: process.env.CARDKINGDOM_AFFILIATE_ID || null
  });
});

// Delete a deck (owner only)
app.delete('/api/decks/:deckId', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: 'Not logged in.' });
  const { deckId } = req.params;
  const playerId = req.session.player.id;
  try {
    const deck = await db.get('SELECT * FROM decks WHERE id = ? AND player_id = ?', [deckId, playerId]);
    if (!deck) return res.status(403).json({ error: 'Deck not found or access denied.' });
    
    // Archive deck details and cards for soft-deletion recovery
    const cards = await db.query('SELECT * FROM deck_cards WHERE deck_id = ?', [deckId]);
    const recoveryId = 'rec_' + Date.now() + '_' + Math.random().toString(36).substring(2, 9);
    await db.run(
      "INSERT INTO deleted_items (id, item_type, item_id, player_id, name, data) VALUES (?, 'deck', ?, ?, ?, ?)",
      [recoveryId, deckId, playerId, deck.deck_name, JSON.stringify({ deck, cards })]
    );

    await db.run('DELETE FROM deck_cards WHERE deck_id = ?', [deckId]);
    await db.run('DELETE FROM deck_stats WHERE deck_id = ?', [deckId]);
    await db.run('DELETE FROM deck_likes WHERE deck_id = ?', [deckId]);
    await db.run('DELETE FROM deck_comments WHERE deck_id = ?', [deckId]);
    await db.run('DELETE FROM decks WHERE id = ?', [deckId]);
    if (typeof invalidateDeckCache === 'function') invalidateDeckCache(deckId);
    res.json({ success: true });
  } catch (e) {
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});


// Daily 6AM CDT Reset & Cheapest Auto-Repricing Cron
let lastDailyResetDate = '';

async function dailyResetAndCheapestUpdate() {
  console.log("[Daily Reset] Starting SQLite database health audit & optimization...");
  try {
    const integrity = await db.get("PRAGMA integrity_check");
    console.log("[Daily Reset] DB integrity check result:", integrity);
    
    await db.run("VACUUM");
    console.log("[Daily Reset] DB vacuuming complete.");
    
    // Purge cache entries older than 30 days
    await db.run("DELETE FROM card_price_cache WHERE last_updated < datetime('now', '-30 days')");
    console.log("[Daily Reset] Outdated price cache cleanup complete.");
  } catch (e) {
    console.error("[Daily Reset] DB audit error:", e);
  }

  try {
    console.log("[Daily Reset] Running auto-cheapest card updates for configured decks...");
    const decks = await db.query("SELECT * FROM decks WHERE keep_cheapest = 1");
    console.log(`[Daily Reset] Found ${decks.length} decks configured for automatic cheapest updates.`);

    for (const deck of decks) {
      console.log(`[Daily Reset] Repricing deck: ${deck.deck_name} (${deck.id})`);
      const cards = await db.query("SELECT card_name, quantity, is_commander, custom_tag FROM deck_cards WHERE deck_id = ?", [deck.id]);
      
      if (cards.length === 0) continue;
      
      let totalPrice = 0;
      const updatedCards = [];
      const delay = ms => new Promise(res => setTimeout(res, ms));

      for (const c of cards) {
        const cardName = c.card_name;
        const searchUrl = `https://api.scryfall.com/cards/search?q=!%22${encodeURIComponent(cardName)}%22&unique=prints`;
        
        let price = 0.05;
        let scryfallId = null;

        try {
          const result = await fetchJson(searchUrl);
          const prints = result.data || [];
          
          const legalPrints = prints.filter(p => {
            if (p.digital) return false;
            if (p.funny) return false;
            if (p.border_color === 'gold' || p.border_color === 'silver') return false;
            const leg = p.legalities || {};
            if (deck.format && deck.format !== 'custom') {
              const formatStatus = leg[deck.format];
              if (formatStatus !== 'legal' && formatStatus !== 'restricted') {
                return false;
              }
            }
            return true;
          });

          let cheapestPrint = null;
          let minPrice = Infinity;
          const printsToEvaluate = legalPrints.length > 0 ? legalPrints : prints;

          printsToEvaluate.forEach(p => {
            if (p.prices) {
              const usd = parseFloat(p.prices.usd);
              const usdFoil = parseFloat(p.prices.usd_foil);
              const usdEtched = parseFloat(p.prices.usd_etched);
              
              let pVal = Infinity;
              if (usd && usd < pVal) pVal = usd;
              if (usdFoil && usdFoil < pVal) pVal = usdFoil;
              if (usdEtched && usdEtched < pVal) pVal = usdEtched;

              if (pVal < minPrice) {
                minPrice = pVal;
                cheapestPrint = p;
              }
            }
          });

          if (cheapestPrint) {
            price = minPrice === Infinity ? 0.05 : minPrice;
            scryfallId = cheapestPrint.id;
          }
        } catch (err) {
          console.error(`[Daily Reset] Failed to fetch cheapest print for ${cardName}:`, err.message);
          // Fallback to current database price if Scryfall search fails
          const current = await db.get("SELECT cheapest_card_price, scryfall_id FROM deck_cards WHERE deck_id = ? AND card_name = ?", [deck.id, cardName]);
          if (current) {
            price = current.cheapest_card_price;
            scryfallId = current.scryfall_id;
          }
        }

        await delay(100);

        if (isBasicLand(cardName) && deck.include_basic_lands_in_price !== 1) {
          price = 0.00;
        }

        totalPrice += price * c.quantity;
        
        updatedCards.push({
          name: cardName,
          price: price,
          scryfallId: scryfallId,
          qty: c.quantity,
          isCommander: c.is_commander,
          custom_tag: c.custom_tag
        });
      }

      await db.run(
        "UPDATE decks SET cheapest_total_price = ?, last_checked = CURRENT_TIMESTAMP WHERE id = ?",
        [parseFloat(totalPrice.toFixed(2)), deck.id]
      );

      await db.run("DELETE FROM deck_cards WHERE deck_id = ?", [deck.id]);
      for (const card of updatedCards) {
        await db.run(
          "INSERT INTO deck_cards (deck_id, card_name, cheapest_card_price, quantity, scryfall_id, custom_tag, is_commander) VALUES (?, ?, ?, ?, ?, ?, ?)",
          [deck.id, card.name, card.price, card.qty, card.scryfallId, card.custom_tag || null, card.isCommander]
        );
      }

      const validation = await validateDeckLegality(deck.id);
      await db.run(
        "UPDATE decks SET is_legal = ?, legality_reason = ? WHERE id = ?",
        [validation.isLegal ? 1 : 0, validation.reason || null, deck.id]
      );
      
      console.log(`[Daily Reset] Deck "${deck.deck_name}" successfully updated.`);
    }
  } catch (err) {
    console.error("[Daily Reset] Cheapest deck updates failed:", err);
  }
}

// ==========================================
// MY COLLECTIONS & WISHLIST API ENDPOINTS
// ==========================================

// GET all collections for a player (including aggregate totals)
app.get('/api/collections', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in first." });
  const playerId = req.session.player.id;
  try {
    const rows = await db.query(
      `SELECT c.*, 
              COALESCE(SUM(cc.quantity), 0) as total_cards,
              COALESCE(SUM(cc.quantity * COALESCE(pc.price, sc.price, 0.15)), 0) as total_value
       FROM collections c
       LEFT JOIN collection_cards cc ON c.id = cc.collection_id
       LEFT JOIN card_price_cache pc ON cc.card_name = pc.card_name
       LEFT JOIN scryfall_cards sc ON cc.card_name = sc.card_name
       WHERE c.player_id = ?
       GROUP BY c.id
       ORDER BY c.created_at DESC`,
      [playerId]
    );
    res.json({ success: true, collections: rows });
  } catch (e) {
    console.error("Failed to load collections:", e);
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// CREATE a new collection
app.post('/api/collections', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in first." });
  const playerId = req.session.player.id;
  const { name, settings } = req.body;
  if (!name) return res.status(400).json({ error: "Collection name is required." });
  try {
    const id = 'col_' + Date.now() + '_' + Math.random().toString(36).substring(2, 9);
    await db.run(
      "INSERT INTO collections (id, player_id, name, settings) VALUES (?, ?, ?, ?)",
      [id, playerId, name, JSON.stringify(settings || {})]
    );
    res.json({ success: true, collectionId: id });
  } catch (e) {
    console.error("Failed to create collection:", e);
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// UPDATE collection settings
app.put('/api/collections/:id', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in first." });
  const playerId = req.session.player.id;
  const { id } = req.params;
  const { name, settings } = req.body;
  try {
    const coll = await db.get("SELECT * FROM collections WHERE id = ? AND player_id = ?", [id, playerId]);
    if (!coll) return res.status(404).json({ error: "Collection not found." });
    if (name) {
      await db.run("UPDATE collections SET name = ? WHERE id = ?", [name, id]);
    }
    if (settings) {
      await db.run("UPDATE collections SET settings = ? WHERE id = ?", [JSON.stringify(settings), id]);
    }
    res.json({ success: true });
  } catch (e) {
    console.error("Failed to update collection:", e);
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// DELETE a collection
app.delete('/api/collections/:id', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in first." });
  const playerId = req.session.player.id;
  const { id } = req.params;
  try {
    const coll = await db.get("SELECT * FROM collections WHERE id = ? AND player_id = ?", [id, playerId]);
    if (!coll) return res.status(404).json({ error: "Collection not found." });
    
    // Archive collection data and cards for soft-deletion recovery
    const cards = await db.query("SELECT * FROM collection_cards WHERE collection_id = ?", [id]);
    const recoveryId = 'rec_' + Date.now() + '_' + Math.random().toString(36).substring(2, 9);
    await db.run(
      "INSERT INTO deleted_items (id, item_type, item_id, player_id, name, data) VALUES (?, 'collection', ?, ?, ?, ?)",
      [recoveryId, id, playerId, coll.name, JSON.stringify({ collection: coll, cards })]
    );

    await db.run("DELETE FROM collection_cards WHERE collection_id = ?", [id]);
    await db.run("DELETE FROM collections WHERE id = ?", [id]);
    res.json({ success: true });
  } catch (e) {
    console.error("Failed to delete collection:", e);
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// GET cards in a collection
app.get('/api/collections/:id/cards', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in first." });
  const playerId = req.session.player.id;
  const { id } = req.params;
  try {
    const coll = await db.get("SELECT * FROM collections WHERE id = ? AND player_id = ?", [id, playerId]);
    if (!coll) return res.status(404).json({ error: "Collection not found." });
    const cards = await db.query(
      `SELECT cc.*, 
              COALESCE(pc.price, sc.price, 0.15) as price,
              COALESCE(pc.type_line, sc.type_line, 'Card') as type_line,
              COALESCE(pc.oracle_text, sc.oracle_text, '') as oracle_text,
              COALESCE(pc.colors, sc.colors, '[]') as colors,
              COALESCE(pc.cmc, sc.cmc, 0) as cmc,
              COALESCE(cc.scryfall_id, sc.scryfall_id) as scryfall_id
       FROM collection_cards cc
       LEFT JOIN card_price_cache pc ON cc.card_name = pc.card_name
       LEFT JOIN scryfall_cards sc ON cc.card_name = sc.card_name
       WHERE cc.collection_id = ?
       ORDER BY cc.card_name ASC`,
      [id]
    );
    res.json({ success: true, cards });
  } catch (e) {
    console.error("Failed to get cards from collection:", e);
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// ADD/INCREMENT card in a collection
app.post('/api/collections/:id/cards', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in first." });
  const playerId = req.session.player.id;
  const { id } = req.params;
  const { cardName, scryfallId, quantity, isFoil, condition, language, purchasePrice, isForTrade } = req.body;
  if (!cardName) return res.status(400).json({ error: "Card name is required." });

  try {
    const coll = await db.get("SELECT * FROM collections WHERE id = ? AND player_id = ?", [id, playerId]);
    if (!coll) return res.status(404).json({ error: "Collection not found." });

    const qty = quantity || 1;
    const foil = isFoil ? 1 : 0;
    const trade = isForTrade ? 1 : 0;
    const cond = condition || 'NM';
    const lang = language || 'EN';
    const price = purchasePrice || null;

    // Check if card matches database scryfall_cards or price cache to fetch scryfallId
    let resolvedScryfallId = scryfallId || null;
    if (!resolvedScryfallId) {
      const match = await db.get(
        `SELECT ${SCRYFALL_ID_COLUMN} AS scryfall_id FROM scryfall_cards WHERE LOWER(card_name) = LOWER(?)`,
        [cardName]
      );
      if (match) resolvedScryfallId = match.scryfall_id;
    }

    await db.run(SQL_UPSERT_COLLECTION_CARD, [id, cardName, resolvedScryfallId, qty, foil, trade, cond, lang, price]);

    // Auto-remove or decrement from wishlist if it exists.
    //
    // Scoped try/catch because this is a side effect and the card is already in the collection by
    // now: a failure here must not report the add as failed. It did, and because the statement above
    // is an upsert, a user retrying after that 500 silently doubled their quantity. It failed on
    // every add against any database without `wishlist_cards` -- which is SQLite always (initDb
    // never creates it) and Postgres until migration 0008 runs.
    try {
      const wishlistCard = await db.get(
        "SELECT * FROM wishlist_cards WHERE player_id = ? AND LOWER(card_name) = LOWER(?)",
        [playerId, cardName]
      );
      if (wishlistCard) {
        const newWishQty = wishlistCard.quantity - qty;
        if (newWishQty <= 0) {
          await db.run(
            "DELETE FROM wishlist_cards WHERE player_id = ? AND LOWER(card_name) = LOWER(?)",
            [playerId, cardName]
          );
        } else {
          // `COLLATE NOCASE` is SQLite-only -- a syntax error on Postgres, so decrementing (as
          // opposed to clearing) a wishlist row failed there even once the table existed. LOWER()
          // on both sides works in both dialects and matches the DELETE above.
          await db.run(
            "UPDATE wishlist_cards SET quantity = ? WHERE player_id = ? AND LOWER(card_name) = LOWER(?)",
            [newWishQty, playerId, cardName]
          );
        }
      }
    } catch (wishlistErr) {
      console.warn(`Wishlist sync skipped for ${cardName}:`, wishlistErr.message);
    }

    res.json({ success: true });
  } catch (e) {
    console.error("Failed to add card to collection:", e);
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// UPDATE collection card properties
app.put('/api/collections/:id/cards', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in first." });
  const playerId = req.session.player.id;
  const { id } = req.params;
  const { 
    cardName, scryfallId, isFoil, condition, language,
    newQuantity, newIsFoil, newIsForTrade, newCondition, newLanguage, newPurchasePrice 
  } = req.body;

  try {
    const coll = await db.get("SELECT * FROM collections WHERE id = ? AND player_id = ?", [id, playerId]);
    if (!coll) return res.status(404).json({ error: "Collection not found." });

    const foil = isFoil ? 1 : 0;
    const cond = condition || 'NM';
    const lang = language || 'EN';
    
    // Perform update
    await db.run(
      `UPDATE collection_cards 
       SET quantity = ?, is_foil = ?, is_for_trade = ?, condition = ?, language = ?, purchase_price = ?
       WHERE collection_id = ? AND card_name = ? AND COALESCE(scryfall_id, '') = COALESCE(?, '') AND is_foil = ? AND condition = ? AND language = ?`,
      [
        newQuantity, newIsFoil ? 1 : 0, newIsForTrade ? 1 : 0, newCondition, newLanguage, newPurchasePrice || null,
        id, cardName, scryfallId || null, foil, cond, lang
      ]
    );
    res.json({ success: true });
  } catch (e) {
    console.error("Failed to update collection card:", e);
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// REMOVE card from a collection
app.delete('/api/collections/:id/cards', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in first." });
  const playerId = req.session.player.id;
  const { id } = req.params;
  const { cardName, scryfallId, isFoil, condition, language } = req.body;

  try {
    const coll = await db.get("SELECT * FROM collections WHERE id = ? AND player_id = ?", [id, playerId]);
    if (!coll) return res.status(404).json({ error: "Collection not found." });

    const foil = isFoil ? 1 : 0;
    const cond = condition || 'NM';
    const lang = language || 'EN';

    await db.run(
      `DELETE FROM collection_cards 
       WHERE collection_id = ? AND card_name = ? AND COALESCE(scryfall_id, '') = COALESCE(?, '') AND is_foil = ? AND condition = ? AND language = ?`,
      [id, cardName, scryfallId || null, foil, cond, lang]
    );
    res.json({ success: true });
  } catch (e) {
    console.error("Failed to remove collection card:", e);
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// GET wishlist cards
app.get('/api/wishlist', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in first." });
  const playerId = req.session.player.id;
  try {
    const wishlist = await db.query(
      `SELECT w.*, 
              COALESCE(pc.price, sc.price, 0.15) as price,
              COALESCE(pc.type_line, sc.type_line, 'Card') as type_line,
              COALESCE(pc.oracle_text, sc.oracle_text, '') as oracle_text,
              COALESCE(w.scryfall_id, sc.scryfall_id) as scryfall_id
       FROM wishlist_cards w
       LEFT JOIN card_price_cache pc ON w.card_name = pc.card_name
       LEFT JOIN scryfall_cards sc ON w.card_name = sc.card_name
       WHERE w.player_id = ?
       ORDER BY w.card_name ASC`,
      [playerId]
    );
    res.json({ success: true, wishlist });
  } catch (e) {
    console.error("Failed to load wishlist:", e);
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// ADD card to wishlist
app.post('/api/wishlist', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in first." });
  const playerId = req.session.player.id;
  const { cardName, scryfallId, quantity } = req.body;
  if (!cardName) return res.status(400).json({ error: "Card name is required." });
  try {
    const qty = quantity || 1;
    let resolvedScryfallId = scryfallId || null;
    if (!resolvedScryfallId) {
      const match = await db.get("SELECT scryfall_id FROM scryfall_cards WHERE card_name = ? COLLATE NOCASE", [cardName]);
      if (match) resolvedScryfallId = match.scryfall_id;
    }
    await db.run(
      `INSERT INTO wishlist_cards (player_id, card_name, scryfall_id, quantity)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(player_id, card_name, scryfall_id)
       DO UPDATE SET quantity = quantity + EXCLUDED.quantity`,
      [playerId, cardName, resolvedScryfallId, qty]
    );
    res.json({ success: true });
  } catch (e) {
    console.error("Failed to add to wishlist:", e);
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// REMOVE card from wishlist
app.delete('/api/wishlist/:cardName', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in first." });
  const playerId = req.session.player.id;
  const { cardName } = req.params;
  try {
    await db.run(
      "DELETE FROM wishlist_cards WHERE player_id = ? AND card_name = ? COLLATE NOCASE",
      [playerId, cardName]
    );
    res.json({ success: true });
  } catch (e) {
    console.error("Failed to delete from wishlist:", e);
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// ==========================================
// DELETED ITEMS RECOVERY (RECYCLE BIN) API
// ==========================================

// GET all deleted items for a player
app.get('/api/recovery/deleted-items', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in first." });
  const playerId = req.session.player.id;
  try {
    const items = await db.query(
      "SELECT id, item_type, item_id, name, deleted_at FROM deleted_items WHERE player_id = ? ORDER BY deleted_at DESC",
      [playerId]
    );
    res.json({ success: true, items });
  } catch (e) {
    console.error("Failed to load deleted items:", e);
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// POST to restore a deleted item
app.post('/api/recovery/restore/:id', async (req, res) => {
  if (!req.session.player) return res.status(401).json({ error: "Please log in first." });
  const playerId = req.session.player.id;
  const { id } = req.params;
  try {
    const row = await db.get("SELECT * FROM deleted_items WHERE id = ? AND player_id = ?", [id, playerId]);
    if (!row) return res.status(404).json({ error: "Deleted item not found." });

    const payload = JSON.parse(row.data);
    if (row.item_type === 'collection') {
      const { collection, cards } = payload;
      // Insert collection metadata
      await db.run(
        "INSERT INTO collections (id, player_id, name, settings, created_at) VALUES (?, ?, ?, ?, ?)",
        [collection.id, playerId, collection.name, collection.settings, collection.created_at]
      );
      // Insert cards
      for (let c of cards) {
        // `??` and not `||`: a non-foil card archives as 0, which `||` would discard.
        const archivedFoil = c.foil ?? c.is_foil ?? 0;
        const archivedAt = c.created_at ?? c.added_at ?? null;
        await db.run(SQL_RESTORE_COLLECTION_CARD, [
          c.collection_id, c.card_name, c.scryfall_id, c.quantity, archivedFoil,
          c.is_for_trade, c.condition, c.language, c.purchase_price, archivedAt
        ]);
      }
    } else if (row.item_type === 'deck') {
      const { deck, cards } = payload;
      // Insert deck metadata
      await db.run(
        `INSERT INTO decks (id, player_id, moxfield_url, deck_name, cheapest_total_price, last_checked, is_legal, keep_cheapest) 
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [deck.id, playerId, deck.moxfield_url, deck.deck_name, deck.cheapest_total_price, deck.last_checked, deck.is_legal, deck.keep_cheapest]
      );
      // Insert cards
      for (let c of cards) {
        await db.run(
          "INSERT INTO deck_cards (deck_id, card_name, cheapest_card_price, quantity, scryfall_id, custom_tag) VALUES (?, ?, ?, ?, ?, ?)",
          [c.deck_id, c.card_name, c.cheapest_card_price, c.quantity, c.scryfall_id, c.custom_tag]
        );
      }
    }

    await db.run("DELETE FROM deleted_items WHERE id = ?", [id]);
    res.json({ success: true });
  } catch (e) {
    console.error("Failed to restore item:", e);
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// ── SYSTEM 1: MULTIPLAYER & BOT DRAFT ENGINE ─────────────────────────────────
const activeDraftSessions = new Map();

function generateDraftPack(cardPool, packSize = 15) {
  const pack = [];
  const poolCopy = [...cardPool];
  for (let i = 0; i < packSize && poolCopy.length > 0; i++) {
    const idx = Math.floor(Math.random() * poolCopy.length);
    pack.push(poolCopy.splice(idx, 1)[0]);
  }
  return pack;
}

function aiBotPickCard(pack, draftedPool) {
  if (!pack || pack.length === 0) return null;
  let bestIdx = 0;
  let bestScore = -1;
  pack.forEach((card, idx) => {
    let score = 0;
    const rarity = (card.rarity || '').toLowerCase();
    if (rarity === 'mythic') score += 10;
    else if (rarity === 'rare') score += 7;
    else if (rarity === 'uncommon') score += 4;
    else score += 2;

    const cmc = card.cmc || 0;
    if (cmc >= 2 && cmc <= 4) score += 3;

    if (score > bestScore) {
      bestScore = score;
      bestIdx = idx;
    }
  });
  return pack.splice(bestIdx, 1)[0];
}

app.post('/api/draft/create', async (req, res) => {
  try {
    const { format = 'draft', setName = 'CMR', packSize = 15 } = req.body || {};
    const draftId = 'draft_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7);

    const scryfallNameCol = db.isPostgres ? "name" : "card_name";
    const scryfallIdCol = db.isPostgres ? "id" : "scryfall_id";

    const poolRows = await db.query(
      `SELECT ${scryfallIdCol} AS scryfall_id, ${scryfallNameCol} AS name, type_line, cmc, colors, rarity, price FROM scryfall_cards ORDER BY RANDOM() LIMIT 240`
    );

    const cardPool = (poolRows || []).map(r => ({
      name: r.name,
      scryfallId: r.scryfall_id,
      type_line: r.type_line || 'Card',
      cmc: r.cmc || 0,
      colors: r.colors || '[]',
      rarity: r.rarity || 'common',
      price: parseFloat(r.price) || 0.15
    }));

    const seats = Array.from({ length: 8 }, (_, i) => ({
      seatId: i,
      name: i === 0 ? (req.session.player ? req.session.player.username : 'Player 1') : `AI Bot ${i}`,
      isBot: i !== 0,
      draftedCards: [],
      currentPack: []
    }));

    seats.forEach(s => {
      s.currentPack = generateDraftPack(cardPool, packSize);
    });

    const session = {
      id: draftId,
      format,
      setName,
      packNumber: 1,
      pickNumber: 1,
      seats,
      cardPool,
      status: 'active'
    };

    activeDraftSessions.set(draftId, session);
    res.json({ success: true, draftId, session: { ...session, seats: seats.map(s => s.seatId === 0 ? s : { ...s, currentPack: [] }) } });
  } catch (e) {
    console.error("Draft creation error:", e);
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

app.get('/api/draft/:draftId', (req, res) => {
  const { draftId } = req.params;
  const session = activeDraftSessions.get(draftId);
  if (!session) return res.status(404).json({ error: "Draft session not found." });
  const humanSeat = session.seats[0];
  res.json({
    id: session.id,
    format: session.format,
    packNumber: session.packNumber,
    pickNumber: session.pickNumber,
    status: session.status,
    currentPack: humanSeat ? humanSeat.currentPack : [],
    draftedPool: humanSeat ? humanSeat.draftedCards : [],
    seatsCount: session.seats.length
  });
});

app.post('/api/draft/:draftId/pick', (req, res) => {
  const { draftId } = req.params;
  const { cardIndex } = req.body || {};
  const session = activeDraftSessions.get(draftId);
  if (!session) return res.status(404).json({ error: "Draft session not found." });

  const humanSeat = session.seats[0];
  if (!humanSeat || cardIndex < 0 || cardIndex >= humanSeat.currentPack.length) {
    return res.status(400).json({ error: "Invalid card pick." });
  }

  const pickedCard = humanSeat.currentPack.splice(cardIndex, 1)[0];
  humanSeat.draftedCards.push(pickedCard);

  for (let i = 1; i < session.seats.length; i++) {
    const bot = session.seats[i];
    const botCard = aiBotPickCard(bot.currentPack, bot.draftedCards);
    if (botCard) bot.draftedCards.push(botCard);
  }

  const packs = session.seats.map(s => s.currentPack);
  for (let i = 0; i < session.seats.length; i++) {
    const passIdx = (i + 1) % session.seats.length;
    session.seats[passIdx].currentPack = packs[i];
  }

  session.pickNumber++;

  if (humanSeat.currentPack.length === 0) {
    if (session.packNumber < 3) {
      session.packNumber++;
      session.pickNumber = 1;
      session.seats.forEach(s => {
        s.currentPack = generateDraftPack(session.cardPool, 15);
      });
    } else {
      session.status = 'completed';
    }
  }

  res.json({
    success: true,
    status: session.status,
    packNumber: session.packNumber,
    pickNumber: session.pickNumber,
    currentPack: humanSeat.currentPack,
    draftedPool: humanSeat.draftedCards
  });
});

// ── SYSTEM 3: NATURAL LANGUAGE & SEMANTIC CARD SEARCH ENDPOINT ────────────────
app.get('/api/search/semantic', async (req, res) => {
  const { q } = req.query;
  if (!q) return res.json([]);
  try {
    const term = q.toLowerCase().trim();
    const nameCol = db.isPostgres ? "name" : "card_name";
    let sqlQuery = `SELECT * FROM scryfall_cards WHERE 1=1`;
    const params = [];

    if (term.includes('green') && term.includes('smothering tithe')) {
      sqlQuery += " AND LOWER(colors) LIKE '%g%' AND (LOWER(oracle_text) LIKE '%mana%' OR LOWER(oracle_text) LIKE '%land%')";
    } else if (term.includes('free') && (term.includes('counter') || term.includes('protect'))) {
      sqlQuery += " AND (LOWER(oracle_text) LIKE '%without paying%' OR LOWER(oracle_text) LIKE '%rather than pay%')";
    } else if (term.includes('ramp') && term.includes('artifact')) {
      sqlQuery += " AND LOWER(type_line) LIKE '%artifact%' AND LOWER(oracle_text) LIKE '%add %'";
    } else if (term.includes('sac') || term.includes('draw')) {
      sqlQuery += " AND LOWER(oracle_text) LIKE '%sacrifice%' AND LOWER(oracle_text) LIKE '%draw%'";
    } else {
      const keywords = term.split(' ').filter(w => w.length > 2);
      keywords.forEach(kw => {
        sqlQuery += ` AND (LOWER(${nameCol}) LIKE ? OR LOWER(type_line) LIKE ? OR LOWER(oracle_text) LIKE ?)`;
        params.push(`%${kw}%`, `%${kw}%`, `%${kw}%`);
      });
    }

    sqlQuery += " LIMIT 30";
    const results = await db.query(sqlQuery, params);
    res.json(results || []);
  } catch (e) {
    console.error("Error in /api/search/semantic:", e);
    console.error(e); res.status(500).json({ error: "Internal server error." });
  }
});

// Serving Client SPA Router
app.get('*', (req, res) => {
  const reactIndexPath = path.join(__dirname, 'apps', 'web', 'dist', 'index.html');
  if (fs.existsSync(reactIndexPath)) {
    res.sendFile(reactIndexPath);
  } else {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
  }
});

function checkDailyResetCron() {
  const now = new Date();
  const cdtString = now.toLocaleString("en-US", { timeZone: "America/Chicago" });
  const cdtDate = new Date(cdtString);
  
  const hour = cdtDate.getHours();
  const minutes = cdtDate.getMinutes();
  const dateStr = cdtDate.getFullYear() + '-' + (cdtDate.getMonth() + 1) + '-' + cdtDate.getDate();

  if (hour === 6 && minutes === 0 && lastDailyResetDate !== dateStr) {
    lastDailyResetDate = dateStr;
    console.log(`[Cron] Executing daily 6AM CDT reset loop for date: ${dateStr}`);
    dailyResetAndCheapestUpdate().catch(err => {
      console.error("[Cron] Daily reset execution error:", err);
    });
  }
}

const isPrimaryInstance = !process.env.NODE_APP_INSTANCE || process.env.NODE_APP_INSTANCE === '0';
if (isPrimaryInstance) {
  setInterval(checkDailyResetCron, 30000);
  console.log("[Cluster] Primary instance registered background cron tasks.");
}

// ── MULTIPLAYER PLAYTEST SANDBOX ROOM API ────────────────────────────────────
const sandboxRooms = {};

app.post('/api/sandbox/create-room', (req, res) => {
  const { playerName, deckName } = req.body || {};
  const code = 'GRIM-' + Math.floor(1000 + Math.random() * 9000);
  const roomId = 'room_' + Math.random().toString(36).substr(2, 9);
  
  sandboxRooms[code] = {
    code,
    roomId,
    createdAt: Date.now(),
    players: [
      {
        id: 'p1',
        name: playerName || 'Player 1',
        deckName: deckName || 'Commander Deck',
        life: 40,
        battlefield: [],
        handCount: 7,
        gyCount: 0,
        exileCount: 0
      }
    ]
  };
  
  res.json({ success: true, code, roomId, playerSlot: 'p1' });
});

app.post('/api/sandbox/join-room', (req, res) => {
  const { code, playerName, deckName } = req.body || {};
  const room = sandboxRooms[(code || '').toUpperCase()];
  if (!room) {
    return res.status(404).json({ error: 'Multiplayer room code not found' });
  }
  
  const slotNum = room.players.length + 1;
  if (slotNum > 4) {
    return res.status(400).json({ error: 'Room is full (max 4 players)' });
  }
  
  const slotId = 'p' + slotNum;
  room.players.push({
    id: slotId,
    name: playerName || `Player ${slotNum}`,
    deckName: deckName || 'Commander Deck',
    life: 40,
    battlefield: [],
    handCount: 7,
    gyCount: 0,
    exileCount: 0
  });
  
  res.json({ success: true, code: room.code, roomId: room.roomId, playerSlot: slotId, players: room.players });
});

app.post('/api/sandbox/sync-state', (req, res) => {
  const { code, playerSlot, life, battlefield, handCount, gyCount, exileCount } = req.body || {};
  const room = sandboxRooms[(code || '').toUpperCase()];
  if (!room) {
    return res.status(404).json({ error: 'Room not found' });
  }
  
  const player = room.players.find(p => p.id === playerSlot);
  if (player) {
    if (typeof life === 'number') player.life = life;
    if (Array.isArray(battlefield)) player.battlefield = battlefield;
    if (typeof handCount === 'number') player.handCount = handCount;
    if (typeof gyCount === 'number') player.gyCount = gyCount;
    if (typeof exileCount === 'number') player.exileCount = exileCount;
  }
  
  res.json({ success: true, room });
});

app.get('/api/sandbox/room/:code', (req, res) => {
  const room = sandboxRooms[(req.params.code || '').toUpperCase()];
  if (!room) {
    return res.status(404).json({ error: 'Room code not found' });
  }
  res.json({ success: true, room });
});

// Start Server
server.listen(PORT, () => {
  console.log(`Grimore Server (with Socket.IO & better-sqlite3) running on http://localhost:${PORT}`);
});

/*
  There is exactly one `db.initDb()` in this file, and it is the one at the top of the boot chain.

  A second, un-awaited call used to sit here. Both ran at module load against a pool of 35
  connections, so every boot on Postgres raced its own schema creation against itself — and
  `CREATE TABLE IF NOT EXISTS` is **not** race-safe between sessions. Reproduced by calling
  `initDb()` twice concurrently against a fresh database: **20 of 20 runs** had statements refused,
  with `duplicate key value violates unique constraint "pg_type_typname_nsp_index"`, the same on
  `pg_class_relname_nsp_index`, and `relation "players" already exists`. Every one of them was
  swallowed into a `Postgres DDL statement notice` line, which is why it ran for months looking
  like container-log noise (see claude/decisions-log.md, D187).

  If a second initialisation is ever needed, await the first instead of starting another.
*/

