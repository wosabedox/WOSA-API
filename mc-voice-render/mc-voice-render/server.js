import http from "node:http";
import fs from "node:fs";
import crypto from "node:crypto";
import { WebSocketServer } from "ws";

process.on("uncaughtException", e => console.error(e)); // kaputte Nachrichten beenden den Server nicht
const page = fs.readFileSync(new URL("./public/index.html", import.meta.url));
const rooms = new Map();

// Ein Raum pro Code
class Room {
  mc = null; users = new Map(); pos = {}; pending = new Map(); timer = null;

  addMc(ws) {
    this.mc?.close();
    this.mc = ws;
    this.pending.clear();
    clearInterval(this.timer);
    this.timer = setInterval(() => this.command("testfor @a"), 500);
    ws.addEventListener("message", e => {
      const msg = JSON.parse(e.data);
      const id = msg.header?.requestId;
      if (!this.pending.has(id)) return;
      const name = this.pending.get(id);
      this.pending.delete(id);
      const body = msg.body;
      if (name === null) {               // Antwort auf testfor: wer ist da?
        const names = body.victim ?? [];
        for (const n of Object.keys(this.pos)) if (!names.includes(n)) delete this.pos[n];
        for (const n of names) this.command(`querytarget @a[name="${n}"]`, n);
      } else if (body.details) {         // Antwort auf querytarget: Position
        const p = JSON.parse(body.details)[0];
        if (p) this.pos[name] = { ...p.position, dim: p.dimension };
        this.broadcast();
      }
    });
    const end = () => {
      if (this.mc !== ws) return;
      clearInterval(this.timer);
      this.mc = null; this.pos = {};
      this.broadcast();
    };
    ws.addEventListener("close", end);
    ws.addEventListener("error", end);
    this.broadcast();
  }

  command(commandLine, name = null) {
    if (!this.mc) return;
    if (this.pending.size > 200) this.pending.clear();
    const requestId = crypto.randomUUID();
    this.pending.set(requestId, name);
    this.mc.send(JSON.stringify({
      header: { version: 1, requestId, messageType: "commandRequest", messagePurpose: "commandRequest" },
      body: { version: 1, commandLine, origin: { type: "player" } }
    }));
  }

  addUser(ws, name) {
    const id = crypto.randomUUID();
    const peers = [...this.users.keys()];
    this.users.set(id, { ws, name: (name || "?").slice(0, 32) });
    ws.send(JSON.stringify({ type: "welcome", id, peers }));
    this.broadcast();
    ws.addEventListener("message", e => {   // WebRTC-Signale weiterreichen
      const { to, signal } = JSON.parse(e.data);
      this.users.get(to)?.ws.send(JSON.stringify({ type: "signal", from: id, signal }));
    });
    const end = () => { if (this.users.delete(id)) this.broadcast(); };
    ws.addEventListener("close", end);
    ws.addEventListener("error", end);
  }

  broadcast() {
    const users = Object.fromEntries([...this.users].map(([id, u]) => [id, u.name]));
    const data = JSON.stringify({ type: "state", mc: !!this.mc, pos: this.pos, users });
    for (const u of this.users.values()) try { u.ws.send(data); } catch {}
  }
}

const server = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(page);
});
const wss = new WebSocketServer({ noServer: true, maxPayload: 100_000 });
server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, "http://localhost");
  const m = url.pathname.match(/^\/(mc|web)\/([A-Z0-9]{6})$/i);
  if (!m) return socket.destroy();
  wss.handleUpgrade(req, socket, head, ws => {
    const code = m[2].toUpperCase();
    if (!rooms.has(code)) rooms.set(code, new Room());
    const room = rooms.get(code);
    if (m[1].toLowerCase() === "mc") room.addMc(ws);
    else room.addUser(ws, url.searchParams.get("name"));
    ws.on("close", () => { if (!room.mc && !room.users.size) rooms.delete(code); });
  });
});
server.listen(process.env.PORT || 10000, "0.0.0.0");
