const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const GRID_SIZE = 50;
const CELL = 12;
const PORT = 3000;
const COLORS = { giallo: '#ffe600', blu: '#00e5ff', rosso: '#ff1e8a' };

function buildGrid() {
  const g = Array.from({ length: GRID_SIZE }, () => Array(GRID_SIZE).fill('.'));
  const minX = 6, maxX = 43, minY = 8, maxY = 41, r = 8;
  const cs = [[minX + r, minY + r], [maxX - r, minY + r], [minX + r, maxY - r], [maxX - r, maxY - r]];
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const inLeft = x < minX + r, inRight = x > maxX - r;
      const inTop = y < minY + r, inBot = y > maxY - r;
      let onArc = false;
      for (const [cx, cy] of cs) {
        if ((inLeft || inRight) && (inTop || inBot)) {
          const d = Math.hypot(x - cx, y - cy);
          if (d >= r - 0.8 && d <= r + 0.65) onArc = true;
        }
      }
      const straightH = (!inLeft && !inRight) && (y === minY || y === maxY);
      const straightV = (!inTop && !inBot) && (x === minX || x === maxX);
      if (onArc || straightH || straightV) g[y][x] = '#';
    }
  }
  for (let y = 21; y <= 28; y++) {
    g[y][minX] = 'P';
    g[y][maxX] = 'E';
  }
  return g;
}

const grid = buildGrid();
function walkable(x, y) {
  if (x < 0 || x >= GRID_SIZE || y < 0 || y >= GRID_SIZE) return true;
  return grid[y][x] !== '#';
}
function rnd() {
  for (let i = 0; i < 300; i++) {
    const gx = 9 + Math.floor(Math.random() * 32);
    const gy = 11 + Math.floor(Math.random() * 28);
    if (grid[gy][gx] === '.') return { gx, gy };
  }
  return { gx: 25, gy: 25 };
}

let coins = [], triangle = null, vuln = 0, tick = 0, nextId = 1;
function spawnCoins() {
  coins = [];
  for (let gy = 11; gy <= 38; gy += 4) {
    for (let gx = 9; gx <= 40; gx += 4) {
      if (grid[gy][gx] === '.') {
        coins.push({ id: gx + '_' + gy, gx, gy, x: gx * CELL + CELL / 2, y: gy * CELL + CELL / 2, active: true });
      }
    }
  }
  triangle = null;
}

const ghosts = [1, 2, 3, 4].map((id, i) => ({
  id, gx: i % 2 ? 31 : 18, gy: i < 2 ? 16 : 33,
  x: (i % 2 ? 31 : 18) * CELL + CELL / 2, y: (i < 2 ? 16 : 33) * CELL + CELL / 2,
  dir: { x: i % 2 ? -1 : 1, y: 0 }, alive: true, rt: 0
}));
spawnCoins();

const players = new Map();
const server = http.createServer((req, res) => {
  if (req.url === '/' || req.url.startsWith('/?')) {
    fs.readFile(path.join(__dirname, 'index.html'), (e, d) => {
      if (e) { res.writeHead(500); res.end('Errore'); return; }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(d);
    });
    return;
  }
  res.writeHead(404); res.end('Not found');
});

const wss = new WebSocketServer({ server });
wss.on('connection', (ws) => {
  const id = nextId++, sp = rnd();
  const p = {
    id, name: 'Giocatore ' + id, team: 'giallo', color: COLORS.giallo,
    gx: sp.gx, gy: sp.gy, x: sp.gx * CELL + CELL / 2, y: sp.gy * CELL + CELL / 2,
    lastShift: null, score: 0, ghostsEaten: 0, alive: false,
    input: { up: false, down: false, left: false, right: false }
  };
  players.set(ws, p);
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw.toString()); } catch { return; }
    if (m.type === 'join') {
      const pos = rnd();
      p.name = String(m.name || 'Giocatore').trim().slice(0, 16) || 'Giocatore';
      p.team = COLORS[m.team] ? m.team : 'giallo';
      p.color = COLORS[p.team];
      p.gx = pos.gx; p.gy = pos.gy; p.x = pos.gx * CELL + CELL / 2; p.y = pos.gy * CELL + CELL / 2;
      p.lastShift = null; p.score = 0; p.ghostsEaten = 0; p.alive = true;
    } else if (m.type === 'input' && p.alive) {
      p.input = { up: !!m.up, down: !!m.down, left: !!m.left, right: !!m.right };
    }
  });
  ws.on('close', () => players.delete(ws));
});

function moveEnt(ent, dx, dy, spd) {
  let nx = ent.gx + dx * spd, ny = ent.gy + dy * spd, sh = null;
  if (nx >= GRID_SIZE) { nx = 0; sh = 'right'; }
  else if (nx < 0) { nx = GRID_SIZE - 1; sh = 'left'; }
  if (ny >= GRID_SIZE) { ny = 0; sh = sh || 'right'; }
  else if (ny < 0) { ny = GRID_SIZE - 1; sh = sh || 'left'; }
  const cx = Math.max(0, Math.min(GRID_SIZE - 1, Math.round(nx)));
  const cy = Math.max(0, Math.min(GRID_SIZE - 1, Math.round(ny)));
  if (walkable(cx, cy)) {
    const cell = grid[cy][cx];
    if (cell === 'E' && dx > 0) { ent.gx = 7; ent.gy = cy; ent.lastShift = 'right'; }
    else if (cell === 'P' && dx < 0) { ent.gx = GRID_SIZE - 8; ent.gy = cy; ent.lastShift = 'left'; }
    else { ent.gx = nx; ent.gy = ny; if (sh) ent.lastShift = sh; }
    ent.x = ent.gx * CELL + CELL / 2; ent.y = ent.gy * CELL + CELL / 2;
  }
}

setInterval(() => {
  tick++;
  if (vuln > 0) vuln--;
  const alive = Array.from(players.entries()).filter(([, p]) => p.alive);
  for (const [, p] of alive) {
    let dx = 0, dy = 0;
    if (p.input.left) dx -= 1; if (p.input.right) dx += 1;
    if (p.input.up) dy -= 1; if (p.input.down) dy += 1;
    if (dx || dy) { const l = Math.hypot(dx, dy); moveEnt(p, dx / l, dy / l, 0.45); }
    for (const c of coins) {
      if (c.active && Math.hypot(p.gx - c.gx, p.gy - c.gy) < 1.1) { c.active = false; p.score += 10; }
    }
    if (triangle && Math.hypot(p.gx - triangle.gx, p.gy - triangle.gy) < 1.4) {
      triangle = null; vuln = 360; p.score += 50; spawnCoins();
    }
  }
  if (!coins.some(c => c.active) && !triangle && alive.length > 0) {
    const pos = rnd();
    triangle = { gx: pos.gx, gy: pos.gy, x: pos.gx * CELL + CELL / 2, y: pos.gy * CELL + CELL / 2 };
  }
  const v = vuln > 0;
  for (const g of ghosts) {
    if (!g.alive) {
      if (--g.rt <= 0) { const pos = rnd(); g.gx = pos.gx; g.gy = pos.gy; g.x = pos.gx * CELL + CELL / 2; g.y = pos.gy * CELL + CELL / 2; g.alive = true; }
      continue;
    }
    let tgt = null, bd = 1e9;
    for (const [, p] of alive) {
      const d = Math.hypot(p.gx - g.gx, p.gy - g.gy);
      if (d < bd) { bd = d; tgt = p; }
    }
    let gdx = g.dir.x, gdy = g.dir.y;
    if (tgt) {
      const vx = tgt.gx - g.gx, vy = tgt.gy - g.gy, dist = Math.hypot(vx, vy) || 1;
      gdx = v ? -vx / dist : vx / dist; gdy = v ? -vy / dist : vy / dist;
    }
    moveEnt(g, gdx, gdy, v ? 0.22 : 0.30);
    g.dir = { x: gdx, y: gdy };
    for (const [ws, p] of alive) {
      if (!p.alive) continue;
      if (Math.hypot(p.gx - g.gx, p.gy - g.gy) < 1.15) {
        if (v) { g.alive = false; g.rt = 150; p.ghostsEaten++; p.score += 100; }
        else { p.alive = false; if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'gameover', score: p.score, ghostsEaten: p.ghostsEaten })); }
      }
    }
  }
  const payload = JSON.stringify({
    type: 'state', tick, gridSize: GRID_SIZE, cell: CELL, grid, coins, triangle, vulnerable: v, ghosts,
    players: Array.from(players.values()).map(p => ({
      id: p.id, name: p.name, team: p.team, color: p.color, x: p.x, y: p.y,
      lastShift: p.lastShift, score: p.score, ghostsEaten: p.ghostsEaten, alive: p.alive
    }))
  });
  for (const [ws] of players.entries()) if (ws.readyState === ws.OPEN) ws.send(payload);
}, 33);

server.listen(PORT, () => console.log('Server avviato su http://localhost:' + PORT));
