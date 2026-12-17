// Ashen Banner — Lightweight Node.js WebSocket PvP 1v1 Relay Server
// Ready for Render.com / Railway / Fly.io (Free Tier) OR local testing:
//   npm install && npm start   ->  ws://127.0.0.1:8787

import http from "node:http";
import { WebSocketServer, WebSocket } from "ws";

const PORT = Number(process.env.PORT || 8787);
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const MAX_PAYLOAD_BYTES = 524288; // 512 KB
const ROOM_IDLE_TTL_MS = 30 * 60 * 1000;

const rooms = new Map();

function generateCode() {
  for (let i = 0; i < 20; i++) {
    let suffix = "";
    for (let j = 0; j < 4; j++) {
      suffix += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
    }
    const code = `ASH-${suffix}`;
    if (!rooms.has(code)) return code;
  }
  return `ASH-${Date.now().toString(36).slice(-4).toUpperCase()}`;
}

function sendJson(ws, payload) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    // ignore
  }
}

function cleanupStaleRooms() {
  const now = Date.now();
  for (const [code, room] of rooms.entries()) {
    if (now - room.lastActivity > ROOM_IDLE_TTL_MS || room.host.readyState === WebSocket.CLOSED) {
      rooms.delete(code);
    }
  }
}

const server = http.createServer((req, res) => {
  cleanupStaleRooms();
  res.writeHead(200, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(
    JSON.stringify({
      service: "ashen-banner-pvp-relay",
      status: "ok",
      active_rooms: rooms.size,
    }),
  );
});

const wss = new WebSocketServer({ server, maxPayload: MAX_PAYLOAD_BYTES });

wss.on("connection", (socket) => {
  let myRoom = null;
  let myRole = null;

  socket.on("message", (raw) => {
    const text = typeof raw === "string" ? raw : raw.toString("utf8");
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }

    const op = String(msg.op || "");
    if (op === "ping") {
      if (myRoom) myRoom.lastActivity = Date.now();
      sendJson(socket, { op: "pong" });
      return;
    }

    if (op === "create") {
      cleanupStaleRooms();
      const code = generateCode();
      const room = { code, host: socket, guest: null, lastActivity: Date.now() };
      rooms.set(code, room);
      myRoom = room;
      myRole = "host";
      sendJson(socket, { op: "created", code });
      return;
    }

    if (op === "join") {
      cleanupStaleRooms();
      const code = String(msg.code || "").trim().toUpperCase();
      const room = rooms.get(code);
      if (!room || room.host.readyState !== WebSocket.OPEN) {
        sendJson(socket, { op: "error", reason: `Sala '${code}' não encontrada ou já encerrada.` });
        return;
      }
      if (room.guest && room.guest.readyState === WebSocket.OPEN) {
        sendJson(socket, { op: "error", reason: `Sala '${code}' já está cheia (1v1).` });
        return;
      }
      room.guest = socket;
      room.lastActivity = Date.now();
      myRoom = room;
      myRole = "guest";
      sendJson(socket, { op: "joined", code });
      sendJson(room.host, { op: "peer_joined" });
      return;
    }

    if (op === "msg" && myRoom && myRole) {
      myRoom.lastActivity = Date.now();
      const target = myRole === "host" ? myRoom.guest : myRoom.host;
      sendJson(target, {
        op: "msg",
        type: String(msg.type || ""),
        data: msg.data ?? {},
      });
    }
  });

  socket.on("close", () => {
    if (!myRoom || !myRole) return;
    if (myRole === "host") {
      sendJson(myRoom.guest, { op: "peer_left" });
      rooms.delete(myRoom.code);
    } else if (myRole === "guest" && myRoom.guest === socket) {
      myRoom.guest = null;
      sendJson(myRoom.host, { op: "peer_left" });
    }
    myRoom = null;
    myRole = null;
  });
});

server.listen(PORT, () => {
  console.log(`[Ashen Banner Relay] Listening on ws://0.0.0.0:${PORT}`);
});
