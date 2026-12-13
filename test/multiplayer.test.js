const test = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { mkdtempSync, readdirSync, unlinkSync, rmdirSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { createGameServer } = require("../server");

// Use the same Socket.IO bundle served to browsers. Node 18 uses Engine.IO's WebSocket library.
globalThis.WebSocket ??= require(require.resolve("ws", { paths: [path.dirname(require.resolve("engine.io"))] }));
// Socket.IO probes browser storage during import. Provide its expected server-side absence.
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: undefined });
const connectClient = require(path.join(path.dirname(require.resolve("socket.io")), "../client-dist/socket.io.js"));
const key = () => randomBytes(16).toString("hex");

test("live rooms keep 16 seats, control the game, and recover private state after a restart", { timeout: 15000 }, async context => {
  const directory = mkdtempSync(path.join(tmpdir(), "hollowmere-test-"));
  let time = 1000;
  let game;
  let origin;
  const connections = new Set();
  context.after(async () => {
    for (const socket of connections) socket.close();
    if (game) await game.close();
    for (const file of readdirSync(directory)) unlinkSync(path.join(directory, file));
    rmdirSync(directory);
  });

  async function startServer() {
    game = createGameServer({ directory, now: () => time });
    game.server.listen(0, "127.0.0.1");
    await once(game.server, "listening");
    origin = `http://127.0.0.1:${game.server.address().port}`;
  }

  async function client(token = key()) {
    const socket = connectClient(`${origin}/hollowmere`, { auth: { token }, transports: ["websocket"], reconnection: false, forceNew: true });
    connections.add(socket);
    socket.on("room:state", state => { socket.snapshot = state; });
    await Promise.race([once(socket, "connect"), once(socket, "connect_error").then(([error]) => { throw error; })]);
    return socket;
  }

  const emit = (socket, event, data) => socket.timeout(2000).emitWithAck(`room:${event}`, data);
  await startServer();
  const hostToken = key();
  const host = await client(hostToken);
  const create = { requestId: key(), play: false };
  const created = await emit(host, "create", create);
  const { code } = created.state;
  assert.equal(created.state.me, null);
  assert.equal((await emit(host, "create", create)).state.code, code);
  assert.equal((await fetch(`${origin}/join?room=${code}`)).status, 200);
  assert.equal((await fetch(`${origin}/screen?room=${code}`)).status, 200);
  const qr = await fetch(`${origin}/api/qr?text=${encodeURIComponent(`${origin}/join?room=${code}`)}`);
  assert.match(qr.headers.get("content-type"), /^image\/svg\+xml/);

  const tokens = Array.from({ length: 16 }, () => key());
  const seats = await Promise.all(tokens.map(token => client(token)));
  const joins = await Promise.all(seats.map((socket, index) => emit(socket, "join", { code, name: `Villager ${index + 1}` })));
  assert(joins.every(reply => reply.ok));
  const extra = await client();
  assert.match((await emit(extra, "join", { code, name: "Overflow" })).error, /full/);
  const watch = await client(tokens[0]);
  const publicRoom = () => emit(watch, "subscribe", { code, watch: true });
  assert.equal((await publicRoom()).state.players.length, 16);

  const action = (socket, type, payload = {}) => emit(socket, "action", { code, phaseId: socket.snapshot.phaseId, type, ...payload });
  assert.match((await action(seats[0], "start")).error, /Only the host/);
  assert.match((await action(watch, "start")).error, /Join this room/);
  assert.equal((await action(host, "start")).ok, true);
  assert.equal((await publicRoom()).state.phase, "night");
  assert.equal(watch.snapshot.players.every(player => player.role === null), true);
  assert.equal(watch.snapshot.me, null);
  const privateViews = await Promise.all(seats.map(socket => emit(socket, "subscribe", { code })));
  const wolfIndex = privateViews.findIndex(reply => reply.state.me.role.team === "pack");
  const seerIndex = privateViews.findIndex(reply => reply.state.me.role.name === "Seer");
  const wolfId = privateViews[wolfIndex].state.me.id;
  assert.equal((await action(seats[wolfIndex], "chat", { text: "Our plan" })).ok, true);
  assert.equal((await action(seats[seerIndex], "choose", { value: wolfId })).ok, true);
  assert.deepEqual((await publicRoom()).state.packMessages, []);
  assert.deepEqual((await emit(seats[seerIndex], "subscribe", { code })).state.packMessages, []);
  assert.equal((await action(host, "pause")).ok, true);

  for (const socket of connections) socket.close();
  await game.close();
  time += 100000;
  await startServer();
  const restored = await client(tokens[seerIndex]);
  const restoredView = (await emit(restored, "subscribe", { code })).state;
  assert.equal(restoredView.me.role.name, "Seer");
  assert.equal(restoredView.me.choice.value, wolfId);
  assert.equal(restoredView.phase, "night");
  assert.equal(restoredView.deadline, null);
  assert.equal(restoredView.pausedMs, 45000);
  assert.equal(restoredView.hostOnline, false);
  assert.equal((await action(restored, "claim")).ok, true);
  assert.equal((await action(restored, "resume")).ok, true);
  time += 45001;
  const atDawn = (await emit(restored, "subscribe", { code })).state;
  assert.equal(atDawn.phase, "discussion");
  assert.match(atDawn.me.reports[0].text, /belongs to the Pack/);
  assert.equal(atDawn.deadline, time + 90000);
  const late = await client();
  assert.match((await emit(late, "join", { code, name: "Late arrival" })).error, /started/);
});
