// Offline stand-in for the Grimore server, used by the Play Realm browser tests
// when no real server is running. Serves public/, fixture decks and a fixture
// replay, and mounts the real multiplayer.js Socket.IO module. It touches no
// database, sessions or secrets.
const path = require('path');
const ROOT = path.resolve(__dirname, '..', '..');
const express = require(path.join(ROOT, 'node_modules/express'));
const { metaDecks, replays } = require('./fixtures');

function start(port = 0) {
  const app = express();
  app.use(express.json());
  app.get('/api/sandbox/ai-meta-decks', (req, res) => res.json({ success: true, decks: metaDecks }));
  app.get('/api/decks', (req, res) => res.json({ decks: [] }));
  app.get('/api/sandbox/replays', (req, res) => res.json({ success: true, replays }));
  app.get('/api/sandbox/replays/:id', (req, res) => { const r = replays.find(x => x.id === req.params.id); r ? res.json({ success: true, replay: r }) : res.status(404).json({}); });
  app.post('/api/sandbox/ai-advisor', (req, res) => res.json({ success: true, answer: 'Stub answer.' }));
  app.use(express.static(path.join(ROOT, 'public')));
  app.get('/sandbox', (req, res) => res.sendFile(path.join(ROOT, 'public/sandbox.html')));
  const http = require('http').createServer(app);
  const { Server } = require(path.join(ROOT, 'node_modules/socket.io'));
  require(path.join(ROOT, 'multiplayer.js')).attach(new Server(http));
  return new Promise(resolve => http.listen(port, () => resolve({
    url: `http://localhost:${http.address().port}`,
    close: () => new Promise(r => { if (http.closeAllConnections) http.closeAllConnections(); http.close(r); }),
  })));
}

module.exports = { start };
if (require.main === module) start(+process.env.PORT || 3311).then(s => console.log('Play Realm stub server on', s.url));
