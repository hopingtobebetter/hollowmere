const { randomInt, randomUUID } = require("node:crypto");

const MIN_PLAYERS = 5;
const MAX_PLAYERS = 16;
const MAX_NIGHTS = 12;
const SKIP = "skip";
const DURATIONS = { night: 45, discussion: 90, nomination: 30, defense: 25, verdict: 25 };
const VERDICTS = ["exile", "spare", SKIP];
const ROLES = {
  wolf: {
    name: "Werewolf", team: "pack", ability: "Choose the pack’s prey",
    description: "Each night, vote for someone outside the pack to attack. The target with the most pack votes is attacked. If the top vote is tied, nobody is attacked.",
  },
  seer: {
    name: "Seer", team: "village", ability: "Read an allegiance",
    description: "Choose another living player each night. At dawn, your sheet tells you whether they belong to the Village or the Pack.",
  },
  warden: {
    name: "Warden", team: "village", ability: "Protect a player",
    description: "Shelter a living player, including yourself, from the pack’s attack. You can’t shelter the same person two nights in a row.",
  },
  tracker: {
    name: "Tracker", team: "village", ability: "Follow a player",
    description: "Follow another player. At dawn, you’ll learn who they visited, if anyone. A wolf only visits when its choice becomes the pack’s target.",
  },
  villager: {
    name: "Villager", team: "village", ability: "Listen and vote by day",
    description: "Read the town’s stories and look for contradictions. You have a vote at every nomination and every trial you aren’t on.",
  },
};

const TWO_SUSPECT_SEER = {
  ...ROLES.seer,
  ability: "Receive a two-suspect clue",
  description: "If you survive the first night, your sheet names two living suspects at dawn. Exactly one is a Werewolf. You receive one vision per game.",
};

class GameError extends Error {}

function requireGame(condition, message) {
  if (!condition) throw new GameError(message);
}

function cleanText(value, limit) {
  return typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().replace(/\s+/gu, " ").slice(0, limit) : "";
}

function newRoom(code, host, requestId) {
  return {
    code, host, requestId, players: [], settings: { ...DURATIONS }, phase: "lobby", phaseId: 0,
    deadline: null, pausedMs: null, round: 0, accused: null, winner: null,
    choices: {}, events: [], messages: [], packMessages: [], lastVerdict: null, twoSuspectClue: false,
  };
}

function addPlayer(room, token, rawName) {
  requireGame(room.phase === "lobby", "This game has started. Watch on the public screen or wait for a rematch.");
  requireGame(room.players.length < MAX_PLAYERS, "This room is full.");
  const name = cleanText(rawName, 24);
  requireGame(name, "Enter a name to take a seat.");
  requireGame(!room.players.some(player => player.name.toLowerCase() === name.toLowerCase()), "That name is already taken.");
  room.players.push({ id: randomUUID(), token, name, role: null, alive: true, reports: [], lastGuard: null });
}

function roleDeck(count) {
  if (count < MIN_PLAYERS || count > MAX_PLAYERS) return [];
  const deck = Array(Math.floor((count + 1) / 4)).fill("wolf");
  deck.push("seer");
  if (count >= 6) deck.push("warden");
  if (count >= 9) deck.push("tracker");
  return deck.concat(Array(count - deck.length).fill("villager"));
}

function changePhase(room, phase, now) {
  room.phase = phase;
  room.phaseId++;
  room.deadline = room.settings[phase] ? now + room.settings[phase] * 1000 : null;
  room.pausedMs = null;
  room.choices = {};
}

function announce(room, text) {
  room.events.push({ key: room.events.length + 1, round: room.round, text });
}

function startRound(room, connected, now, pick = randomInt) {
  const deck = roleDeck(room.players.length);
  requireGame(deck.length, `Seat ${MIN_PLAYERS} to ${MAX_PLAYERS} players before starting.`);
  requireGame(room.players.every(player => connected.has(player.token)), "Wait for offline players to return or remove their seats.");
  for (let end = deck.length - 1; end > 0; end--) {
    const index = pick(end + 1);
    [deck[index], deck[end]] = [deck[end], deck[index]];
  }
  room.players.forEach((player, index) => { player.role = deck[index]; });
  room.twoSuspectClue = room.players.length === MIN_PLAYERS;
  room.round = 1;
  announce(room, "The village has gone dark. Night 1 begins.");
  changePhase(room, "night", now);
}

function living(room) {
  return room.players.filter(player => player.alive);
}

function optionTargets(room, player) {
  if (!player?.alive) return [];
  const eligible = living(room);
  if (room.phase === "nomination") return eligible.filter(target => target.id !== player.id);
  if (room.phase !== "night") return [];
  switch (player.role) {
    case "wolf": return eligible.filter(target => target.role !== "wolf");
    case "warden": return eligible.filter(target => target.id !== player.lastGuard);
    case "seer":
    case "tracker": return eligible.filter(target => target.id !== player.id);
    default: return [];
  }
}

function mayChoose(room, player) {
  if (!player?.alive) return false;
  if (room.phase === "verdict") return player.id !== room.accused;
  if (room.phase === "night" && room.twoSuspectClue && player.role === "seer") return false;
  return room.phase === "nomination" || (room.phase === "night" && player.role !== "villager");
}

function chatChannel(room, player) {
  if (!player?.alive) return null;
  if (room.phase === "night" && player.role === "wolf") return "pack";
  if (room.phase === "discussion" || room.phase === "nomination") return "village";
  if (room.phase === "defense" && room.accused === player.id) return "village";
  return null;
}

function countChoices(values) {
  const counts = {};
  for (const value of values) {
    if (value && value !== SKIP) counts[value] = (counts[value] || 0) + 1;
  }
  return counts;
}

function soleLeader(counts) {
  const ranking = Object.entries(counts).sort((first, second) => second[1] - first[1]);
  return ranking[0] && ranking[0][1] !== ranking[1]?.[1] ? ranking[0][0] : null;
}

function eliminate(room, player, reason) {
  player.alive = false;
  announce(room, `${player.name} ${reason}. Their role was ${ROLES[player.role].name}.`);
}

function finishIfWon(room, now) {
  const players = living(room);
  const wolves = players.filter(player => player.role === "wolf").length;
  if (!wolves) room.winner = "village";
  else if (wolves * 2 >= players.length) room.winner = "pack";
  else return false;
  changePhase(room, "finished", now);
  return true;
}

function resolveNight(room, now) {
  const players = living(room);
  const targetOf = player => players.find(target => target.id === room.choices[player?.id]);
  const wolves = players.filter(player => player.role === "wolf");
  const preyId = soleLeader(countChoices(wolves.map(wolf => room.choices[wolf.id])));
  const prey = players.find(player => player.id === preyId);
  const warden = players.find(player => player.role === "warden");
  const protectedPlayer = targetOf(warden);
  const seer = players.find(player => player.role === "seer");
  const checked = room.twoSuspectClue ? null : targetOf(seer);
  const tracker = players.find(player => player.role === "tracker");
  const followed = targetOf(tracker);

  if (checked) {
    const allegiance = ROLES[checked.role].team === "pack" ? "the Pack" : "the Village";
    seer.reports.push({ round: room.round, text: `${checked.name} belongs to ${allegiance}.` });
  }
  if (followed) {
    let visited = targetOf(followed);
    if (followed.role === "wolf" && visited?.id !== preyId) visited = null;
    const text = visited ? `${followed.name} visited ${visited.name}.` : `${followed.name} made no visit.`;
    tracker.reports.push({ round: room.round, text });
  }
  if (warden) {
    warden.lastGuard = protectedPlayer?.id ?? null;
    if (protectedPlayer && prey === protectedPlayer) {
      warden.reports.push({ round: room.round, text: `Your shelter protected ${protectedPlayer.name} from the pack.` });
    }
  }
  if (prey && prey !== protectedPlayer) eliminate(room, prey, "was lost overnight");
  else announce(room, "Dawn breaks. Everyone survived the night.");
  if (room.twoSuspectClue && room.round === 1 && seer?.alive) {
    const villagers = players.filter(player => player.alive && player !== seer && player.role !== "wolf");
    const suspects = [wolves[0], villagers[randomInt(villagers.length)]];
    if (randomInt(2)) suspects.reverse();
    const [first, second] = suspects;
    seer.reports.push({ round: room.round, text: `Your suspects are “${first.name}” and “${second.name}”. Exactly one is a Werewolf.` });
  }
  if (!finishIfWon(room, now)) changePhase(room, "discussion", now);
}

function beginNight(room, now) {
  room.accused = null;
  if (room.round >= MAX_NIGHTS) {
    room.winner = "draw";
    announce(room, `Neither side prevailed after ${MAX_NIGHTS} nights.`);
    return changePhase(room, "finished", now);
  }
  room.round++;
  announce(room, `Night ${room.round} begins.`);
  changePhase(room, "night", now);
}

function advance(room, now) {
  switch (room.phase) {
    case "night": return resolveNight(room, now);
    case "discussion": return changePhase(room, "nomination", now);
    case "nomination": {
      const counts = countChoices(Object.values(room.choices));
      const nominee = Object.keys(counts).find(id => counts[id] >= majority(room));
      if (!nominee) {
        announce(room, "No nomination received a majority. The village moves on without a trial.");
        return beginNight(room, now);
      }
      room.accused = nominee;
      announce(room, `${room.players.find(player => player.id === nominee).name} has been called to trial.`);
      return changePhase(room, "defense", now);
    }
    case "defense": return changePhase(room, "verdict", now);
    case "verdict": {
      const { exile = 0, spare = 0 } = countChoices(Object.values(room.choices));
      const defendant = room.players.find(player => player.id === room.accused);
      const abstained = living(room).length - 1 - exile - spare;
      room.lastVerdict = { round: room.round, name: defendant.name, exile, spare, abstained };
      if (exile > spare) eliminate(room, defendant, "was exiled by the village");
      else announce(room, `The village spared ${defendant.name}.`);
      room.accused = null;
      if (!finishIfWon(room, now)) beginNight(room, now);
      return;
    }
    default: throw new GameError("There is no phase to advance.");
  }
}

function majority(room) {
  return Math.floor(living(room).length / 2) + 1;
}

function applyAction(room, token, data, connected, now) {
  requireGame(data.phaseId === room.phaseId, "The phase changed. Check the current screen and try again.");
  const player = room.players.find(member => member.token === token);
  if (data.type === "claim") {
    requireGame(player && !connected.has(room.host), "Host controls are available only while the host is offline.");
    room.host = token;
    return;
  }
  if (data.type === "choose") {
    requireGame(mayChoose(room, player), "You can’t make a choice during this phase.");
    const options = room.phase === "verdict" ? VERDICTS : [SKIP, ...optionTargets(room, player).map(target => target.id)];
    requireGame(options.includes(data.value), "That option isn’t available.");
    room.choices[player.id] = data.value;
    return;
  }
  if (data.type === "chat") {
    const channel = chatChannel(room, player);
    const message = cleanText(data.text, 280);
    requireGame(channel && message, "You can’t send that message during this phase.");
    const log = channel === "pack" ? room.packMessages : room.messages;
    const previous = [...log].reverse().find(item => item.author === player.id);
    requireGame(!previous || now - previous.at >= 650, "Give others a moment before sending another message.");
    log.push({ id: randomUUID(), author: player.id, name: player.name, message, at: now, round: room.round });
    if (log.length > 80) log.shift();
    return;
  }

  requireGame(token && token === room.host, "Only the host can do that.");
  if (data.type === "start") {
    requireGame(room.phase === "lobby", "The game has already started.");
    return startRound(room, connected, now);
  }
  if (data.type === "rematch") {
    requireGame(room.phase === "finished", "You can set up a rematch once the game is over.");
    const fresh = newRoom(room.code, room.host, room.requestId);
    fresh.phaseId = room.phaseId + 1;
    fresh.settings = room.settings;
    fresh.players = room.players.map(({ id, name, token }) => ({ id, name, token, role: null, alive: true, reports: [], lastGuard: null }));
    Object.assign(room, fresh);
    return;
  }
  if (data.type === "transfer") {
    const nextHost = room.players.find(member => member.id === data.playerId && connected.has(member.token));
    requireGame(nextHost && nextHost.token !== token, "Choose a different player who is online.");
    room.host = nextHost.token;
    return;
  }
  if (data.type === "remove" || data.type === "settings") {
    requireGame(room.phase === "lobby", "You can change the lobby before the game starts.");
    if (data.type === "remove") {
      const seat = room.players.find(member => member.id === data.playerId);
      requireGame(seat, "That seat has already been removed.");
      room.players = room.players.filter(member => member !== seat);
      return;
    }
    const settings = Object.fromEntries(Object.keys(DURATIONS).map(phase => [phase, data.settings?.[phase]]));
    requireGame(Object.values(settings).every(seconds => Number.isInteger(seconds) && seconds >= 10 && seconds <= 300), "Use 10 to 300 seconds for each phase.");
    room.settings = settings;
    return;
  }
  requireGame(room.deadline !== null || room.pausedMs !== null, "There is no active phase.");
  switch (data.type) {
    case "advance": return advance(room, now);
    case "pause":
      requireGame(room.deadline !== null, "The timer is already paused.");
      room.pausedMs = Math.max(0, room.deadline - now);
      room.deadline = null;
      return;
    case "resume":
      requireGame(room.pausedMs !== null, "The timer is already running.");
      room.deadline = now + room.pausedMs;
      room.pausedMs = null;
      return;
    default: throw new GameError("That action isn’t available.");
  }
}

function viewRoom(room, token, connected, now) {
  const player = room.players.find(member => member.token === token);
  const role = player?.role;
  const roleCard = role === "seer" && room.twoSuspectClue ? TWO_SUSPECT_SEER : role && ROLES[role];
  const host = token !== null && token === room.host;
  const hostOnline = connected.has(room.host);
  const counts = room.phase === "nomination" ? countChoices(Object.values(room.choices)) : {};
  const choice = mayChoose(room, player) ? {
    value: room.choices[player.id] ?? null,
    targets: room.phase === "verdict" ? [] : optionTargets(room, player).map(target => target.id),
  } : null;
  return {
    code: room.code, settings: room.settings, phase: room.phase, phaseId: room.phaseId,
    deadline: room.deadline, pausedMs: room.pausedMs, now, round: room.round, winner: room.winner,
    accused: room.accused, events: room.events, lastVerdict: room.lastVerdict,
    minimum: MIN_PLAYERS, maximum: MAX_PLAYERS, majority: majority(room), host, hostOnline,
    hostName: room.players.find(member => member.token === room.host)?.name ?? "Facilitator",
    players: room.players.map(member => ({
      id: member.id, name: member.name, alive: member.alive, online: connected.has(member.token),
      role: !member.alive || room.phase === "finished" ? ROLES[member.role].name : null,
      nominations: counts[member.id] ?? 0,
    })),
    me: player ? { id: player.id, alive: player.alive, role: roleCard, reports: player.reports, choice,
      pack: role === "wolf" ? room.players.filter(member => member.role === "wolf" && member !== player).map(member => member.name) : [],
    } : null,
    deck: roleDeck(room.players.length).map(key => ROLES[key].name),
    messages: room.messages, chat: chatChannel(room, player),
    packMessages: role === "wolf" && player.alive && room.phase === "night" ? room.packMessages : [],
  };
}

module.exports = { GameError, requireGame, newRoom, addPlayer, roleDeck, advance, applyAction, viewRoom };
