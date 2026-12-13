const express = require("express");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");
const { createHash, randomInt } = require("node:crypto");
const QRCode = require("qrcode");
const { Server } = require("socket.io");
const { GameError, requireGame, newRoom, addPlayer, advance, applyAction, viewRoom } = require("./game");

const CODE = /^[A-HJ-NP-Z2-9]{5}$/;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const TOKEN = /^[a-f0-9]{32}$/;
const ASSETS = path.join(__dirname, "public");

function networkAddresses() {
  try {
    const addresses = Object.values(os.networkInterfaces()).flat();
    return [...new Set(addresses.filter(address => address?.family === "IPv4" && !address.internal).map(address => address.address))];
  } catch {
    return [];
  }
}

function openRooms(directory) {
  const rooms = new Map();
  fs.mkdirSync(directory, { recursive: true });
  for (const file of fs.readdirSync(directory)) {
    const code = path.basename(file, ".json");
    if (!file.endsWith(".json") || !CODE.test(code)) continue;
    try {
      const room = JSON.parse(fs.readFileSync(path.join(directory, file), "utf8"));
      if (room.code !== code || !Array.isArray(room.players) || typeof room.phaseId !== "number") throw Error("room format is invalid");
      rooms.set(code, room);
    } catch (error) {
      console.error(`Could not restore room ${code}: ${error.message}`);
      rooms.set(code, null);
    }
  }

  function save(room) {
    const file = path.join(directory, `${room.code}.json`);
    const pending = `${file}.tmp`;
    const fd = fs.openSync(pending, "w", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(room));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(pending, file);
    rooms.set(room.code, room);
  }

  function createCode() {
    let code;
    do {
      code = Array.from({ length: 5 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
    } while (rooms.has(code));
    return code;
  }

  return { rooms, save, createCode };
}

function createGameServer({ directory = path.join(__dirname, "data", "rooms"), now = Date.now } = {}) {
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, { maxHttpBufferSize: 12_000 });
  const storage = openRooms(directory);
  const namespace = io.of("/hollowmere");

  app.disable("x-powered-by");
  app.use((_request, response, next) => {
    response.set({
      "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self' ws: wss:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    });
    next();
  });
  app.get(["/", "/join", "/screen"], (_request, response) => response.sendFile(path.join(ASSETS, "index.html")));
  app.get("/api/network", (_request, response) => response.json({ addresses: networkAddresses() }));
  app.get("/api/qr", async (request, response) => {
    const target = request.query.text;
    if (typeof target !== "string" || !/^https?:\/\/[a-z0-9.:[\]-]+\/join\?room=[A-HJ-NP-Z2-9]{5}$/i.test(target)) {
      return response.status(400).send("Invalid invite link");
    }
    try {
      const image = await QRCode.toString(target, { type: "svg", margin: 3, width: 216 });
      response.type("image/svg+xml").send(image);
    } catch {
      response.status(500).send("Could not create QR code");
    }
  });
  app.use(express.static(ASSETS, { index: false }));

  function clients(code) {
    const ids = namespace.adapter.rooms.get(code) ?? [];
    return Array.from(ids, id => namespace.sockets.get(id)).filter(Boolean);
  }

  function connected(clientsInRoom) {
    return new Set(clientsInRoom.map(socket => socket.data.viewer).filter(Boolean));
  }

  function broadcast(room) {
    if (!room) return;
    const subscriptions = clients(room.code);
    const online = connected(subscriptions);
    const time = now();
    for (const socket of subscriptions) socket.emit("room:state", viewRoom(room, socket.data.viewer, online, time));
  }

  function settle(room, time) {
    if (!room || room.deadline === null || room.deadline > time) return room;
    const updated = structuredClone(room);
    advance(updated, time);
    storage.save(updated);
    broadcast(updated);
    return updated;
  }

  function findRoom(code, time = now()) {
    const room = typeof code === "string" && CODE.test(code) && storage.rooms.get(code);
    requireGame(room, "That room code wasn’t found.");
    return settle(room, time);
  }

  function attach(socket, room, viewer, ack) {
    const previous = socket.data.code;
    if (previous && previous !== room.code) socket.leave(previous);
    socket.data.code = room.code;
    socket.data.viewer = viewer;
    socket.join(room.code);
    if (previous && previous !== room.code) broadcast(storage.rooms.get(previous));
    ack({ ok: true, state: viewRoom(room, viewer, connected(clients(room.code)), now()) });
    broadcast(room);
  }

  namespace.on("connection", socket => {
    const credential = socket.handshake.auth?.token;
    const token = typeof credential === "string" && TOKEN.test(credential)
      ? createHash("sha256").update(credential).digest("hex") : null;

    function handle(event, action) {
      socket.on(event, (body, ack) => {
        if (typeof ack !== "function") return;
        try {
          action(body && typeof body === "object" ? body : {}, ack);
        } catch (error) {
          if (error instanceof GameError) return ack({ ok: false, error: error.message });
          console.error(error);
          ack({ ok: false, error: "The server couldn’t save that change. Please try again." });
        }
      });
    }

    handle("room:subscribe", ({ code, watch }, ack) => {
      const room = findRoom(code);
      attach(socket, room, watch === true ? null : token, ack);
    });

    handle("room:create", ({ requestId, play, name }, ack) => {
      requireGame(token && typeof requestId === "string" && TOKEN.test(requestId), "Reload the page and try again.");
      let room = [...storage.rooms.values()].find(candidate => candidate?.requestId === requestId);
      if (room) {
        requireGame(room.host === token || room.players.some(player => player.token === token), "Create a new room from the home page.");
      } else {
        room = newRoom(storage.createCode(), token, requestId);
        if (play === true) addPlayer(room, token, name);
        storage.save(room);
      }
      attach(socket, settle(room, now()), token, ack);
    });

    handle("room:join", ({ code, name }, ack) => {
      requireGame(token, "Reload the page and try again.");
      let room = findRoom(code);
      if (!room.players.some(player => player.token === token)) {
        room = structuredClone(room);
        addPlayer(room, token, name);
        storage.save(room);
      }
      attach(socket, room, token, ack);
    });

    handle("room:action", (data, ack) => {
      requireGame(token && socket.data.viewer === token && socket.data.code === data.code, "Join this room to take part.");
      const time = now();
      const room = findRoom(data.code, time);
      const updated = structuredClone(room);
      applyAction(updated, token, data, connected(clients(room.code)), time);
      storage.save(updated);
      ack({ ok: true });
      broadcast(updated);
    });

    socket.on("disconnect", () => broadcast(storage.rooms.get(socket.data.code)));
  });

  const timer = setInterval(() => {
    const time = now();
    for (const room of storage.rooms.values()) {
      try {
        settle(room, time);
      } catch (error) {
        console.error(`Could not advance room ${room.code}: ${error.message}`);
      }
    }
  }, 500);
  timer.unref();

  return { server, close: () => { clearInterval(timer); return io.close(); } };
}

if (require.main === module) {
  const port = Number(process.env.PORT ?? 3002);
  const { server } = createGameServer();
  server.on("error", error => {
    console.error(error.code === "EADDRINUSE" ? `Port ${port} is in use. Set PORT to use a different port.` : error.message);
    process.exitCode = 1;
  });
  server.listen(port, "0.0.0.0", () => {
    const actualPort = server.address().port;
    console.log(`Hollowmere on this device: http://localhost:${actualPort}/`);
    const addresses = networkAddresses();
    for (const address of addresses) {
      console.log(`Hollowmere on Wi-Fi:       http://${address}:${actualPort}/`);
      console.log(`Player join page:          http://${address}:${actualPort}/join`);
    }
    if (!addresses.length) console.log(`On Wi-Fi, open http://HOST-IP:${actualPort}/ using this device’s Wi-Fi IP.`);
  });
}

module.exports = { createGameServer };
