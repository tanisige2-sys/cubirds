'use strict';
// キューバーズ (Cubirds) オンライン対戦サーバー
// Node.js 標準機能のみ。`node server.js` で起動。PORT環境変数対応。
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---- 鳥データ: 名前 / 小さい群れ / 大きい群れ / 総数 / 色 ----
const SPECIES = [
  { id: 'flamingo', name: 'フラミンゴ', small: 2, large: 3, total: 7,  color: '#f78fb3' },
  { id: 'owl',      name: 'フクロウ',   small: 3, large: 4, total: 10, color: '#a29bfe' },
  { id: 'toucan',   name: 'オオハシ',   small: 3, large: 4, total: 10, color: '#fdcb6e' },
  { id: 'duck',     name: 'カモ',       small: 4, large: 6, total: 13, color: '#55efc4' },
  { id: 'parrot',   name: 'オウム',     small: 4, large: 6, total: 13, color: '#81ecec' },
  { id: 'magpie',   name: 'カササギ',   small: 5, large: 7, total: 17, color: '#74b9ff' },
  { id: 'warbler',  name: 'ヨシキリ',   small: 6, large: 9, total: 20, color: '#b2bec3' },
  { id: 'robin',    name: 'コマドリ',   small: 6, large: 9, total: 20, color: '#ff7675' },
];
const SP = Object.fromEntries(SPECIES.map(s => [s.id, s]));

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function buildDeck() {
  const d = [];
  for (const s of SPECIES) for (let i = 0; i < s.total; i++) d.push(s.id);
  return shuffle(d);
}
function drawCards(room, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    if (room.deck.length === 0) {
      if (room.discard.length === 0) break;
      room.deck = shuffle(room.discard.splice(0));
      room.log.push('山札をリシャッフルしました');
    }
    out.push(room.deck.pop());
  }
  return out;
}
function countBy(arr) {
  const m = {};
  for (const x of arr) m[x] = (m[x] || 0) + 1;
  return m;
}
function checkWin(collection) {
  const c = countBy(collection);
  const kinds = Object.keys(c).length;
  const threePlus = Object.values(c).filter(v => v >= 3).length;
  return kinds >= 7 || threePlus >= 2;
}

// ---- ルーム管理 ----
const rooms = new Map();
function newCode() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  } while (rooms.has(code));
  return code;
}
function makePlayer(name) {
  return { token: crypto.randomBytes(12).toString('hex'), name, hand: [], collection: [] };
}
function makeRoom(hostName) {
  const code = newCode();
  const host = makePlayer(hostName);
  const room = {
    code, hostToken: host.token, players: [host],
    status: 'lobby', // lobby | playing | finished
    deck: [], discard: [], rows: [[], [], [], []],
    turn: 0, phase: 'place', // place | draw | flock
    winner: null, log: [],
  };
  rooms.set(code, room);
  return room;
}
function startGame(room) {
  room.deck = buildDeck();
  room.discard = [];
  room.rows = [[], [], [], []];
  for (const p of room.players) { p.hand = []; p.collection = []; }
  for (const p of room.players) p.hand = drawCards(room, 8);
  for (let r = 0; r < 4; r++) room.rows[r] = drawCards(room, 3);
  for (const p of room.players) p.collection = drawCards(room, 1);
  room.turn = 0;
  room.phase = 'place';
  room.winner = null;
  room.status = 'playing';
  room.log = ['ゲーム開始！'];
}

// ---- 手番アクション ----
function err(msg) { return { error: msg }; }

function doPlace(room, player, species, rowIdx, side) {
  if (room.phase !== 'place') return err('今は配置できません');
  if (!SP[species]) return err('鳥の種類が不正です');
  if (rowIdx < 0 || rowIdx > 3 || !['left', 'right'].includes(side)) return err('列の指定が不正です');
  const count = player.hand.filter(c => c === species).length;
  if (count === 0) return err('その鳥は手札にありません');
  player.hand = player.hand.filter(c => c !== species);
  const row = room.rows[rowIdx];
  const placed = Array(count).fill(species);
  let captured = [];
  if (side === 'right') {
    const anchor = row.lastIndexOf(species); // 最も近い同種
    if (anchor >= 0 && anchor < row.length - 1) captured = row.splice(anchor + 1);
    room.rows[rowIdx] = row.concat(placed);
  } else {
    const anchor = row.indexOf(species); // 最も近い同種
    if (anchor > 0) captured = row.splice(0, anchor);
    room.rows[rowIdx] = placed.concat(row);
  }
  if (captured.length > 0) {
    player.hand.push(...captured);
    room.log.push(`${player.name} が ${SP[species].name} を置いて ${captured.length} 枚を挟んで獲得`);
    room.phase = 'flock';
  } else {
    room.log.push(`${player.name} が ${SP[species].name} を ${count} 枚置きました`);
    room.phase = 'draw';
  }
  // 補充: その列の鳥が1種類だけなら、2種類以上になるまで出した側に補充
  const r = room.rows[rowIdx];
  while (r.length > 0 && new Set(r).size < 2) {
    const c = drawCards(room, 1);
    if (c.length === 0) break;
    if (side === 'right') r.push(c[0]); else r.unshift(c[0]);
  }
  return { ok: true };
}

function doDrawChoice(room, player, take) {
  if (room.phase !== 'draw') return err('今は引けません');
  if (take) {
    const c = drawCards(room, 2);
    player.hand.push(...c);
    room.log.push(`${player.name} は山札から ${c.length} 枚引きました`);
  }
  room.phase = 'flock';
  return { ok: true };
}

function doFlock(room, player, species) {
  if (room.phase !== 'flock') return err('今は群れを公開できません');
  if (!SP[species]) return err('鳥の種類が不正です');
  const sp = SP[species];
  const count = player.hand.filter(c => c === species).length;
  if (count < sp.small) return err('群れの枚数が足りません');
  const keep = count >= sp.large ? 2 : 1;
  player.hand = player.hand.filter(c => c !== species);
  for (let i = 0; i < keep; i++) player.collection.push(species);
  for (let i = keep; i < count; i++) room.discard.push(species);
  room.log.push(`${player.name} が ${sp.name} の群れを公開し、コレクションに ${keep} 枚加えました`);
  return endTurn(room, player);
}

function endTurn(room, player) {
  if (checkWin(player.collection)) {
    room.status = 'finished';
    room.winner = player.name;
    room.log.push(`🏆 ${player.name} の勝利！`);
    return { ok: true };
  }
  if (player.hand.length === 0) {
    for (const p of room.players) {
      room.discard.push(...p.hand);
      p.hand = drawCards(room, 8);
    }
    room.log.push('手番プレイヤーの手札が0枚になったため、全員手札を引き直しました。同じプレイヤーがもう一度手番を行います');
    room.phase = 'place';
    return { ok: true };
  }
  room.turn = (room.turn + 1) % room.players.length;
  room.phase = 'place';
  return { ok: true };
}

function doEndTurn(room, player) {
  if (room.phase !== 'flock') return err('今は手番を終えられません');
  room.log.push(`${player.name} は群れを公開せず手番を終えました`);
  return endTurn(room, player);
}

// ---- クライアント向け状態（他人の手札は枚数だけ） ----
function publicState(room, viewerToken) {
  return {
    code: room.code,
    status: room.status,
    winner: room.winner,
    deckCount: room.deck.length,
    discardCount: room.discard.length,
    rows: room.rows,
    turn: room.turn,
    phase: room.phase,
    species: SPECIES,
    log: room.log.slice(-30),
    players: room.players.map((p, i) => ({
      name: p.name,
      isHost: p.token === room.hostToken,
      isYou: p.token === viewerToken,
      isTurn: room.status === 'playing' && i === room.turn,
      handCount: p.hand.length,
      hand: p.token === viewerToken ? p.hand : undefined,
      collection: p.collection,
    })),
  };
}

// ---- SSE ----
const sseClients = new Map(); // code -> Set<res>
function broadcast(room) {
  const set = sseClients.get(room.code);
  if (!set) return;
  for (const entry of set) {
    try { entry.res.write(`data: ${JSON.stringify(publicState(room, entry.token))}\n\n`); } catch (_) {}
  }
}

// ---- HTTP ----
const INDEX = path.join(__dirname, 'public', 'index.html');
function sendJson(res, code, obj) {
  if (res.headersSent || res.writableEnded) return;
  const body = JSON.stringify(obj);
  try {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(body);
  } catch (_) {}
}
function readBody(req) {
  return new Promise(resolve => {
    let b = '';
    req.on('data', c => { b += c; if (b.length > 100000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch (_) { resolve({}); } });
  });
}
function getRoomPlayer(body) {
  const room = rooms.get((body.code || '').toUpperCase());
  if (!room) return { error: 'ルームが見つかりません' };
  const idx = room.players.findIndex(p => p.token === body.token);
  if (idx < 0) return { error: 'プレイヤーが見つかりません' };
  return { room, player: room.players[idx], idx };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      let html;
      try { html = fs.readFileSync(INDEX); }
      catch (_) { html = fs.readFileSync(path.join(__dirname, 'index.html')); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }
    if (req.method === 'GET' && url.pathname === '/events') {
      const room = rooms.get((url.searchParams.get('code') || '').toUpperCase());
      const token = url.searchParams.get('token') || '';
      if (!room || !room.players.some(p => p.token === token)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(`data: ${JSON.stringify(publicState(room, token))}\n\n`);
      if (!sseClients.has(room.code)) sseClients.set(room.code, new Set());
      const entry = { res, token };
      sseClients.get(room.code).add(entry);
      const hb = setInterval(() => { try { res.write(': hb\n\n'); } catch (_) {} }, 25000);
      req.on('close', () => { clearInterval(hb); sseClients.get(room.code)?.delete(entry); });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/state') {
      const { room, player, error } = getRoomPlayer({ code: url.searchParams.get('code'), token: url.searchParams.get('token') });
      if (error) return sendJson(res, 404, { error });
      return sendJson(res, 200, publicState(room, player.token));
    }
    if (req.method === 'POST' && url.pathname === '/api/create') {
      const body = await readBody(req);
      const name = String(body.name || '').trim().slice(0, 16);
      if (!name) return sendJson(res, 400, { error: '名前を入力してください' });
      const room = makeRoom(name);
      return sendJson(res, 200, { code: room.code, token: room.hostToken });
    }
    if (req.method === 'POST' && url.pathname === '/api/join') {
      const body = await readBody(req);
      const name = String(body.name || '').trim().slice(0, 16);
      const room = rooms.get((body.code || '').toUpperCase());
      if (!name) return sendJson(res, 400, { error: '名前を入力してください' });
      if (!room) return sendJson(res, 404, { error: 'ルームが見つかりません' });
      if (room.status !== 'lobby') return sendJson(res, 400, { error: 'ゲームは既に始まっています' });
      if (room.players.length >= 5) return sendJson(res, 400, { error: '満員です' });
      const p = makePlayer(name);
      room.players.push(p);
      room.log.push(`${name} が参加しました`);
      broadcast(room);
      return sendJson(res, 200, { code: room.code, token: p.token });
    }
    if (req.method === 'POST' && url.pathname === '/api/start') {
      const body = await readBody(req);
      const { room, error } = getRoomPlayer(body);
      if (error) return sendJson(res, 404, { error });
      if (body.token !== room.hostToken) return sendJson(res, 403, { error: 'ホストだけが開始できます' });
      if (room.players.length < 2) return sendJson(res, 400, { error: '2人以上で開始してください' });
      startGame(room);
      broadcast(room);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/api/action') {
      const body = await readBody(req);
      const { room, player, idx, error } = getRoomPlayer(body);
      if (error) return sendJson(res, 404, { error });
      if (room.status !== 'playing') return sendJson(res, 400, { error: 'ゲーム中ではありません' });
      if (idx !== room.turn) return sendJson(res, 400, { error: 'あなたの手番ではありません' });
      let result;
      switch (body.type) {
        case 'place': result = doPlace(room, player, body.species, Number(body.row), body.side); break;
        case 'draw': result = doDrawChoice(room, player, !!body.take); break;
        case 'flock': result = doFlock(room, player, body.species); break;
        case 'endTurn': result = doEndTurn(room, player); break;
        default: result = err('不明なアクションです');
      }
      if (result.error) return sendJson(res, 400, result);
      broadcast(room);
      return sendJson(res, 200, { ok: true });
    }
    res.writeHead(404); res.end('not found');
  } catch (e) {
    console.error(e);
    try { sendJson(res, 500, { error: 'サーバーエラー' }); } catch (_) {}
  }
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Cubirds server listening on port ${PORT}`));
