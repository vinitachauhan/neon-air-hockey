import dgram from 'node:dgram';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';

import express from 'express';
import { Server } from 'socket.io';

import { Room } from './game.js';

const FPS = 60;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no O/0 or I/1, so codes are easy to read
const CODE_LENGTH = 4;
const MAX_ROOMS = 20; // load test: 30 full rooms still ran at 60 updates/s on a desktop PC

const app = express();
app.disable('x-powered-by');
// On Vercel the CDN serves public/ and express.static/sendFile do not work,
// but "/" still comes here, so the page is read once and sent directly.
const publicDir = path.join(import.meta.dirname, 'public');
const indexHtml = readFileSync(path.join(publicDir, 'index.html'), 'utf8');
app.get('/', (req, res) => {
  res.set('Cache-Control', 'no-cache').type('html').send(indexHtml);
});
app.use(express.static(publicDir));

const server = createServer(app);
const io = new Server(server, { serveClient: false, maxHttpBufferSize: 10_000 });

const rooms = new Map(); // code -> Room
let loopTimer = null;

// ---------- Game loop (runs only while there are rooms) ----------
function startLoop() {
  if (loopTimer) return;
  let nextTick = performance.now();
  const tick = () => {
    for (const room of rooms.values()) {
      io.to(room.code).emit('state_update', room.snapshot(room.step()));
    }
    if (rooms.size === 0) {
      loopTimer = null;
      return;
    }
    const now = performance.now();
    nextTick += 1000 / FPS;
    if (now - nextTick > 100) nextTick = now; // running late: skip frames
    loopTimer = setTimeout(tick, Math.max(0, nextTick - now));
  };
  loopTimer = setTimeout(tick, 0);
}

// ---------- Rooms ----------
function newCode() {
  let code;
  do {
    code = Array.from({ length: CODE_LENGTH }, () =>
      CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function leaveRoom(socket) {
  const { room } = socket.data;
  if (!room) return;
  socket.data.room = null;
  socket.leave(room.code);
  const promoted = room.remove(socket.id);
  if (room.players.size === 0) rooms.delete(room.code); // last player left, close the room
  if (promoted) io.to(promoted.id).emit('player_assigned', promoted.assigned);
}

/** No code: new room. create=true (share link/reconnect) reopens a closed room. */
function joinRoom(socket, data) {
  let code = String(data?.code || '').trim().toUpperCase();
  if (code && (code.length !== CODE_LENGTH || [...code].some((c) => !CODE_CHARS.includes(c)))) {
    return { error: 'Invalid room code' };
  }

  leaveRoom(socket);
  if (!rooms.has(code)) {
    if (code && !data.create) return { error: 'No room found with this code' };
    if (rooms.size >= MAX_ROOMS) return { error: 'Server is full, please try again later' };
    code ||= newCode();
    rooms.set(code, new Room(code));
  }
  const room = rooms.get(code);
  socket.data.room = room;
  socket.join(code);
  startLoop();
  return { code, ...room.add(socket.id) };
}

// ---------- Client events ----------
io.on('connection', (socket) => {
  socket.on('join_game', (data, reply) => {
    const result = joinRoom(socket, data);
    if (typeof reply === 'function') reply(result);
  });

  socket.on('leave_game', () => leaveRoom(socket));

  socket.on('move_paddle', (data) => {
    if (Number.isFinite(data?.x) && Number.isFinite(data?.y)) {
      socket.data.room?.setTarget(socket.id, data.x, data.y);
    }
  });

  socket.on('restart_game', () => {
    const { room } = socket.data;
    if (room?.players.has(socket.id)) room.resetGame();
  });

  socket.on('disconnect', () => leaveRoom(socket));
});

// ---------- Start ----------
/** This computer's address on the local network. */
function lanIp() {
  return new Promise((resolve) => {
    const probe = dgram.createSocket('udp4');
    const done = (ip) => {
      probe.close();
      resolve(ip);
    };
    probe.on('error', () => done('127.0.0.1'));
    probe.connect(1, '10.255.255.255', () => done(probe.address().address)); // UDP: no packet is sent
  });
}

if (!process.env.VERCEL) {
  const port = Number(process.env.PORT) || 5000;
  server.listen(port, '0.0.0.0', async () => {
    console.log(`\n  Phone (same Wi-Fi): http://${await lanIp()}:${port}`);
    console.log(`  This computer:      http://localhost:${port}\n`);
  });
}

// Vercel runs this exported server itself
export default server;
