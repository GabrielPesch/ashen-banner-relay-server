// Ashen Banner — Zero-Dependency WebSocket PvP 1v1 Relay Server for Deno Deploy (100% Free Tier)
// Deploy: https://dash.deno.com -> New Playground / GitHub repo -> paste this file -> instant wss:// URL!

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // Excludes ambiguous 0/O/1/I
const MAX_PAYLOAD_BYTES = 524288; // 512 KB cap per message
const ROOM_IDLE_TTL_MS = 30 * 60 * 1000;

interface Room {
  code: string;
  host: WebSocket;
  guest: WebSocket | null;
  lastActivity: number;
}

const rooms = new Map<string, Room>();

function generateCode(): string {
  for (let attempt = 0; attempt < 20; attempt++) {
    let suffix = "";
    for (let i = 0; i < 4; i++) {
      suffix += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
    }
    const code = `ASH-${suffix}`;
    if (!rooms.has(code)) return code;
  }
  return `ASH-${Date.now().toString(36).slice(-4).toUpperCase()}`;
}

function sendJson(ws: WebSocket | null, payload: Record<string, unknown>): void {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    // Ignore closed socket writes
  }
}

function cleanupStaleRooms(): void {
  const now = Date.now();
  for (const [code, room] of rooms.entries()) {
    if (now - room.lastActivity > ROOM_IDLE_TTL_MS || room.host.readyState === WebSocket.CLOSED) {
      rooms.delete(code);
    }
  }
}

Deno.serve((req: Request): Response => {
  const upgrade = req.headers.get("upgrade") || "";
  if (upgrade.toLowerCase() !== "websocket") {
    cleanupStaleRooms();
    return new Response(
      JSON.stringify({
        service: "ashen-banner-pvp-relay",
        status: "ok",
        active_rooms: rooms.size,
      }),
      {
        status: 200,
        headers: {
          "content-type": "application/json",
          "access-control-allow-origin": "*",
        },
      },
    );
  }

  const { socket, response } = Deno.upgradeWebSocket(req);
  let myRoom: Room | null = null;
  let myRole: "host" | "guest" | null = null;

  socket.onmessage = (ev: MessageEvent) => {
    if (typeof ev.data !== "string" || ev.data.length > MAX_PAYLOAD_BYTES) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(ev.data);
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
      const room: Room = { code, host: socket, guest: null, lastActivity: Date.now() };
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
  };

  socket.onclose = () => {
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
  };

  return response;
});
