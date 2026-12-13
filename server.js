const http = require("http");
const fs = require("fs");
const path = require("path");
const { WebSocketServer } = require("ws");

const PORT = process.env.PORT || 3000;
const GRID_SIZE = 50;
const TEAMS = ["Gialla", "Blu", "Rossa"];
const TEAM_COLORS = {
  Gialla: "#facc15",
  Blu: "#3b82f6",
  Rossa: "#ef4444"
};
const RESPAWN_SECONDS = 5;
const POWER_SECONDS = 8;
const MIN_PLAYERS_TO_START = 2;

const server = http.createServer((req, res) => {
  const cleanUrl = (req.url || "/").split("?")[0];
  if (cleanUrl === "/" || cleanUrl === "/index.html") {
    const htmlPath = path.join(__dirname, "index.html");
    fs.readFile(htmlPath, "utf8", (err, content) => {
      if (err) {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Errore nel caricamento di index.html");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(content);
    });
    return;
  }
  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Non trovato");
});

const wss = new WebSocketServer({ server });

let nextPlayerId = 1;
let nextGhostId = 1;
let sessionStarted = false;

const players = new Map();
const ghosts = [];
const coins = [];
const triangles = [];

function randomFreeCell(avoidSet = new Set()) {
  for (let i = 0; i < 300; i++) {
    const x = Math.floor(Math.random() * GRID_SIZE);
    const y = Math.floor(Math.random() * GRID_SIZE);
    const key = `${x},${y}`;
    if (!avoidSet.has(key)) {
      return { x, y };
    }
  }
  return {
    x: Math.floor(Math.random() * GRID_SIZE),
    y: Math.floor(Math.random() * GRID_SIZE)
  };
}

function occupiedKeys() {
  const set = new Set();
  for (const p of players.values()) {
    if (p.alive) set.add(`${p.x},${p.y}`);
  }
  for (const g of ghosts) {
    set.add(`${g.x},${g.y}`);
  }
  for (const c of coins) {
    set.add(`${c.x},${c.y}`);
  }
  for (const t of triangles) {
    set.add(`${t.x},${t.y}`);
  }
  return set;
}

function spawnGhost() {
  const pos = randomFreeCell(occupiedKeys());
  ghosts.push({
    id: nextGhostId++,
    x: pos.x,
    y: pos.y,
    dir: { x: 0, y: 0 },
    moveCooldown: 0
  });
}

function spawnCoin() {
  const pos = randomFreeCell(occupiedKeys());
  coins.push({
    id: Math.random().toString(36).slice(2, 9),
    x: pos.x,
    y: pos.y
  });
}

function spawnTriangle() {
  const pos = randomFreeCell(occupiedKeys());
  triangles.push({
    id: Math.random().toString(36).slice(2, 9),
    x: pos.x,
    y: pos.y
  });
}

function initWorld() {
  ghosts.length = 0;
  coins.length = 0;
  triangles.length = 0;
  nextGhostId = 1;
  for (let i = 0; i < 4; i++) spawnGhost();
  for (let i = 0; i < 12; i++) spawnCoin();
  for (let i = 0; i < 3; i++) spawnTriangle();
}

function startSessionForAll() {
  sessionStarted = true;
  initWorld();
  const used = new Set();
  for (const p of players.values()) {
    const pos = randomFreeCell(used);
    used.add(`${pos.x},${pos.y}`);
    p.x = pos.x;
    p.y = pos.y;
    p.dir = { x: 0, y: 0 };
    p.alive = true;
    p.respawnAt = 0;
    p.powerUntil = 0;
    p.score = 0;
    p.helpedCount = 0;
  }
  broadcastEvent("Tutti i giocatori sono pronti: la sessione è iniziata!");
}

function checkSessionReadiness() {
  if (players.size < MIN_PLAYERS_TO_START) {
    sessionStarted = false;
    return;
  }
  const allConfirmed = Array.from(players.values()).every((p) => p.confirmed);
  if (allConfirmed && !sessionStarted) {
    startSessionForAll();
  } else if (!allConfirmed && sessionStarted) {
    sessionStarted = false;
    broadcastEvent("Nuovo giocatore in attesa di conferma: si resta in lista finché tutti confermano.");
  }
}

function getTeamCounts() {
  const counts = { Gialla: 0, Blu: 0, Rossa: 0 };
  for (const p of players.values()) {
    if (counts[p.team] !== undefined) {
      counts[p.team]++;
    }
  }
  return counts;
}

function getLobbyList() {
  const list = [];
  for (const p of players.values()) {
    list.push({
      id: p.id,
      name: p.name,
      team: p.team,
      color: TEAM_COLORS[p.team],
      confirmed: p.confirmed,
      alive: p.alive,
      powered: p.powerUntil > Date.now(),
      score: p.score
    });
  }
  return list;
}

function sendEvent(player, text) {
  if (!player || !player.ws || player.ws.readyState !== 1) return;
  player.ws.send(JSON.stringify({ type: "event", text }));
}

function broadcastEvent(text) {
  const msg = JSON.stringify({ type: "event", text });
  for (const p of players.values()) {
    if (p.ws && p.ws.readyState === 1) {
      p.ws.send(msg);
    }
  }
}

function killPlayer(target, reasonText) {
  if (!target || !target.alive) return;
  target.alive = false;
  target.powerUntil = 0;
  target.respawnAt = Date.now() + RESPAWN_SECONDS * 1000;
  sendEvent(target, reasonText);
}

function revivePlayer(target) {
  const pos = randomFreeCell(occupiedKeys());
  target.x = pos.x;
  target.y = pos.y;
  target.alive = true;
  target.respawnAt = 0;
  target.powerUntil = 0;
  sendEvent(target, "Sei tornato in gioco!");
}

function broadcastState() {
  const now = Date.now();
  const totalPlayers = players.size;
  const confirmedCount = Array.from(players.values()).filter((p) => p.confirmed).length;
  const activeSession = totalPlayers >= MIN_PLAYERS_TO_START && confirmedCount === totalPlayers && sessionStarted;

  const payload = {
    type: "state",
    room: "Stanza Unica",
    sessionStarted: activeSession,
    totalPlayers,
    confirmedCount,
    gridSize: GRID_SIZE,
    teams: TEAMS,
    teamColors: TEAM_COLORS,
    teamCounts: getTeamCounts(),
    lobby: getLobbyList(),
    players: Array.from(players.values()).map((p) => ({
      id: p.id,
      name: p.name,
      team: p.team,
      color: TEAM_COLORS[p.team],
      x: p.x,
      y: p.y,
      alive: p.alive,
      confirmed: p.confirmed,
      powered: p.powerUntil > now,
      powerLeft: p.powerUntil > now ? Math.ceil((p.powerUntil - now) / 1000) : 0,
      respawnLeft: !p.alive && p.respawnAt > now ? Math.ceil((p.respawnAt - now) / 1000) : 0,
      score: p.score,
      helpedCount: p.helpedCount
    })),
    ghosts: ghosts.map((g) => ({ id: g.id, x: g.x, y: g.y })),
    coins,
    triangles
  };

  const encoded = JSON.stringify(payload);
  for (const p of players.values()) {
    if (p.ws && p.ws.readyState === 1) {
      p.ws.send(encoded);
    }
  }
}

function stepSimulation() {
  const now = Date.now();

  if (!sessionStarted) {
    broadcastState();
    return;
  }

  for (const p of players.values()) {
    if (!p.alive && p.respawnAt > 0 && now >= p.respawnAt) {
      revivePlayer(p);
    }
  }

  for (const p of players.values()) {
    if (!p.alive || !p.confirmed) continue;
    if (p.dir.x === 0 && p.dir.y === 0) continue;

    const nx = Math.max(0, Math.min(GRID_SIZE - 1, p.x + p.dir.x));
    const ny = Math.max(0, Math.min(GRID_SIZE - 1, p.y + p.dir.y));
    p.x = nx;
    p.y = ny;

    const coinIdx = coins.findIndex((c) => c.x === p.x && c.y === p.y);
    if (coinIdx !== -1) {
      coins.splice(coinIdx, 1);
      p.score += 10;
      spawnGhost();
      spawnCoin();
      broadcastEvent(`${p.name} (${p.team}) ha preso una moneta: è apparso un nuovo fantasma!`);
    }

    const triIdx = triangles.findIndex((t) => t.x === p.x && t.y === p.y);
    if (triIdx !== -1) {
      triangles.splice(triIdx, 1);
      p.powerUntil = now + POWER_SECONDS * 1000;
      p.score += 25;
      spawnTriangle();
      sendEvent(p, `Hai preso il triangolo! Per ${POWER_SECONDS}s puoi mangiare i giocatori avversari.`);
    }

    for (const mate of players.values()) {
      if (mate.id === p.id || !mate.alive || !mate.confirmed) continue;
      if (mate.team === p.team && mate.x === p.x && mate.y === p.y) {
        if (now - p.lastHelpAt > 2500) {
          p.lastHelpAt = now;
          p.helpedCount += 1;
          p.score += 5;
          if (mate.powerUntil > 0 && mate.powerUntil > p.powerUntil) {
            p.powerUntil = Math.max(p.powerUntil, now + 4000);
          }
          sendEvent(p, `Hai aiutato il compagno ${mate.name} della squadra ${p.team}!`);
          sendEvent(mate, `Il compagno ${p.name} della squadra ${p.team} ti ha aiutato!`);
        }
      }
    }

    for (const other of players.values()) {
      if (other.id === p.id || !other.alive || !other.confirmed) continue;
      if (other.team !== p.team && other.x === p.x && other.y === p.y) {
        const pPowered = p.powerUntil > now;
        const otherPowered = other.powerUntil > now;

        if (pPowered && !otherPowered) {
          p.score += 50;
          killPlayer(other, `Sei stato mangiato da ${p.name} (${p.team})! Rientrerai tra ${RESPAWN_SECONDS}s.`);
          sendEvent(p, `Hai mangiato l'avversario ${other.name} (${other.team})!`);
        } else if (otherPowered && !pPowered) {
          other.score += 50;
          killPlayer(p, `Hai provato a sfidare ${other.name} (${other.team}) senza triangolo! Rientrerai tra ${RESPAWN_SECONDS}s.`);
          sendEvent(other, `Hai mangiato l'avversario ${p.name} (${p.team})!`);
        } else if (pPowered && otherPowered) {
          p.powerUntil = 0;
          other.powerUntil = 0;
          p.x = Math.max(0, Math.min(GRID_SIZE - 1, p.x - p.dir.x));
          p.y = Math.max(0, Math.min(GRID_SIZE - 1, p.y - p.dir.y));
        } else {
          p.x = Math.max(0, Math.min(GRID_SIZE - 1, p.x - p.dir.x));
          p.y = Math.max(0, Math.min(GRID_SIZE - 1, p.y - p.dir.y));
          sendEvent(p, "Devi mangiare prima un triangolo per poter mangiare i giocatori avversari!");
        }
      }
    }
  }

  const dirs = [
    { x: 1, y: 0 },
    { x: -1, y: 0 },
    { x: 0, y: 1 },
    { x: 0, y: -1 }
  ];

  for (const g of ghosts) {
    g.moveCooldown = (g.moveCooldown + 1) % 2;
    if (g.moveCooldown !== 0) continue;

    if (Math.random() < 0.35 || (g.dir.x === 0 && g.dir.y === 0)) {
      g.dir = dirs[Math.floor(Math.random() * dirs.length)];
    }

    const gx = Math.max(0, Math.min(GRID_SIZE - 1, g.x + g.dir.x));
    const gy = Math.max(0, Math.min(GRID_SIZE - 1, g.y + g.dir.y));
    g.x = gx;
    g.y = gy;

    for (const p of players.values()) {
      if (!p.alive || !p.confirmed) continue;
      if (p.x === g.x && p.y === g.y) {
        killPlayer(p, `Sei stato mangiato da un fantasma! Rientrerai tra ${RESPAWN_SECONDS}s.`);
      }
    }
  }

  broadcastState();
}

initWorld();

wss.on("connection", (ws) => {
  const id = nextPlayerId++;
  const startPos = randomFreeCell(occupiedKeys());
  const defaultTeam = TEAMS[(id - 1) % TEAMS.length];

  const player = {
    id,
    ws,
    name: `Giocatore_${id}`,
    team: defaultTeam,
    confirmed: false,
    alive: true,
    x: startPos.x,
    y: startPos.y,
    dir: { x: 0, y: 0 },
    score: 0,
    helpedCount: 0,
    powerUntil: 0,
    respawnAt: 0,
    lastHelpAt: 0
  };

  players.set(id, player);
  checkSessionReadiness();

  ws.send(JSON.stringify({ type: "welcome", playerId: id, gameName: "Mangia_Fantasmi" }));
  broadcastEvent(`${player.name} è entrato nella lista (squadra ${player.team}).`);
  broadcastState();

  ws.on("message", (raw) => {
    let data;
    try {
      data = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (data.type === "setName" && typeof data.name === "string") {
      const clean = data.name.trim().slice(0, 18);
      if (clean.length > 0) {
        player.name = clean;
        broadcastState();
      }
    } else if (data.type === "setTeam" && TEAMS.includes(data.team)) {
      player.team = data.team;
      broadcastEvent(`${player.name} ha scelto la squadra ${player.team}.`);
      broadcastState();
    } else if (data.type === "confirmPresence") {
      player.confirmed = true;
      player.dir = { x: 0, y: 0 };
      broadcastEvent(`${player.name} (${player.team}) ha confermato la propria presenza.`);
      checkSessionReadiness();
      broadcastState();
    } else if (data.type === "move" && typeof data.dx === "number" && typeof data.dy === "number") {
      if (!sessionStarted) return;
      const dx = data.dx > 0 ? 1 : data.dx < 0 ? -1 : 0;
      const dy = data.dy > 0 ? 1 : data.dy < 0 ? -1 : 0;
      if (dx !== 0 && dy !== 0) {
        if (Math.abs(data.dx) >= Math.abs(data.dy)) {
          player.dir = { x: dx, y: 0 };
        } else {
          player.dir = { x: 0, y: dy };
        }
      } else {
        player.dir = { x: dx, y: dy };
      }
    }
  });

  ws.on("close", () => {
    const leavingName = player.name;
    players.delete(id);
    broadcastEvent(`${leavingName} ha lasciato la stanza.`);
    checkSessionReadiness();
    broadcastState();
  });
});

setInterval(stepSimulation, 180);

server.listen(PORT, () => {
  console.log(`Mangia_Fantasmi in ascolto sulla porta ${PORT}`);
});
