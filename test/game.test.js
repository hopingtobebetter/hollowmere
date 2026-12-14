const test = require("node:test");
const assert = require("node:assert/strict");
const { newRoom, addPlayer, roleDeck, advance, applyAction, viewRoom } = require("../game");

function setup(size) {
  const room = newRoom("ABCDE", "host", "request");
  for (let index = 0; index < size; index++) addPlayer(room, index === 0 ? "host" : `token${index}`, `Player ${index + 1}`);
  const online = new Set(room.players.map(player => player.token));
  const act = (type, values = {}, player = room.players[0], now = 1000) => applyAction(room, player.token, { phaseId: room.phaseId, type, ...values }, online, now);
  act("start");
  const role = key => room.players.find(player => player.role === key);
  const choose = (player, target) => act("choose", { value: target?.id ?? target }, player);
  const view = player => viewRoom(room, player?.token ?? null, online, 1000);
  const phase = () => advance(room, 2000);
  const nominate = (target, count = room.players.filter(player => player.alive).length) => {
    room.players.filter(player => player.alive && player !== target).slice(0, count).forEach(player => choose(player, target));
    phase();
  };
  return { room, online, act, phase, choose, role, view, nominate };
}

test("the 5–16 player deals have a village majority and add the correct roles", () => {
  assert.deepEqual(roleDeck(4), []);
  assert.deepEqual(roleDeck(17), []);
  for (let size = 5; size <= 16; size++) {
    const { room } = setup(size);
    const dealt = room.players.map(player => player.role).sort();
    assert.deepEqual(dealt, roleDeck(size).sort());
    assert.equal(dealt.filter(role => role === "wolf").length, size < 7 ? 1 : size < 11 ? 2 : size < 15 ? 3 : 4);
    assert.equal(dealt.includes("warden"), size >= 6);
    assert.equal(dealt.includes("tracker"), size >= 9);
  }
});

test("a five-player Seer gets one private clue containing one wolf and one living villager", () => {
  const { room, role, choose, view, phase } = setup(5);
  const seer = role("seer");
  const wolf = role("wolf");
  const prey = role("villager");
  assert.match(view(seer).me.role.description, /two living suspects/);
  assert.equal(view(seer).me.choice, null);
  assert.deepEqual(view(seer).me.reports, []);
  assert.throws(() => choose(seer, wolf), /can’t make/);

  choose(wolf, prey);
  phase();
  assert.equal(prey.alive, false);
  const reports = view(seer).me.reports;
  assert.equal(reports.length, 1);
  assert.equal(reports[0].round, 1);
  const names = Array.from(reports[0].text.matchAll(/“([^”]+)”/g), match => match[1]);
  assert.equal(names.length, 2);
  assert(names.includes(wolf.name));
  const otherName = names.find(name => name !== wolf.name);
  assert(room.players.some(player => player.name === otherName && player.role === "villager" && player.alive));
  for (const player of room.players.filter(player => player !== seer)) assert.deepEqual(view(player).me.reports, []);
  assert.equal(JSON.stringify(view()).includes(reports[0].text), false);

  phase();
  assert(view(seer).me.choice.targets.includes(wolf.id));
  phase();
  assert.equal(room.round, 2);
  assert.equal(view(seer).me.choice, null);
  phase();
  assert.equal(view(seer).me.reports.length, 1);
});

test("a five-player Seer who falls on the first night receives no clue", () => {
  const { role, choose, view, phase } = setup(5);
  const seer = role("seer");
  choose(role("wolf"), seer);
  phase();
  assert.equal(view(seer).me.alive, false);
  assert.deepEqual(view(seer).me.reports, []);
});

test("six-player games and existing five-player saves keep exact Seer checks", () => {
  for (const size of [5, 6]) {
    const { room, role, choose, view, phase } = setup(size);
    if (size === 5) delete room.twoSuspectClue;
    const seer = role("seer");
    const wolf = role("wolf");
    assert(view(seer).me.choice.targets.includes(wolf.id));
    choose(seer, wolf);
    phase();
    assert.equal(view(seer).me.reports[0].text, `${wolf.name} belongs to the Pack.`);
  }
});

test("night actions stay private and resolve together, with protection and visit reports", () => {
  const { room, role, choose, view, phase, act } = setup(9);
  const wolves = room.players.filter(player => player.role === "wolf");
  const protectedPlayer = role("villager");
  wolves.forEach(wolf => choose(wolf, protectedPlayer));
  choose(role("warden"), protectedPlayer);
  choose(role("seer"), wolves[0]);
  choose(role("tracker"), wolves[0]);
  act("chat", { text: "Our private plan" }, wolves[0]);

  assert.deepEqual(view(wolves[1]).me.pack, [wolves[0].name]);
  assert.equal(view(wolves[1]).packMessages[0].message, "Our private plan");
  assert.equal(view().me, null);
  assert.equal(view().players.every(player => player.role === null), true);
  for (const observer of [null, protectedPlayer, role("seer")]) assert.deepEqual(view(observer).packMessages, []);
  assert.throws(() => choose(wolves[0], wolves[1]), /option/);
  assert.throws(() => choose(protectedPlayer, wolves[0]), /can’t make/);
  assert.throws(() => choose(role("seer"), role("seer")), /option/);

  phase();
  assert.equal(room.phase, "discussion");
  assert.equal(protectedPlayer.alive, true);
  assert.match(view(role("warden")).me.reports[0].text, /protected/);
  assert.match(view(role("seer")).me.reports[0].text, /belongs to the Pack/);
  assert.equal(view(role("tracker")).me.reports[0].text, `${wolves[0].name} visited ${protectedPlayer.name}.`);
  assert.deepEqual(view(protectedPlayer).me.reports, []);
  assert.deepEqual(view(wolves[0]).packMessages, []);

  phase();
  phase();
  assert.equal(room.phase, "night");
  assert.throws(() => choose(role("warden"), protectedPlayer), /option/);
});

test("split pack votes cause no loss and produce no successful pack visit", () => {
  const { room, role, choose, phase } = setup(9);
  const wolves = room.players.filter(player => player.role === "wolf");
  choose(wolves[0], role("warden"));
  choose(wolves[1], role("villager"));
  choose(role("tracker"), wolves[0]);
  phase();
  assert(room.players.every(player => player.alive));
  assert.match(role("tracker").reports[0].text, /made no visit/);
});

test("an offline nomination stays counted, a majority goes to trial, and a tie spares", () => {
  const { room, online, nominate, role, choose, phase, act, view } = setup(5);
  const wolf = role("wolf");
  phase();
  phase();
  const [first, second, third] = room.players.filter(player => player !== wolf);
  choose(first, wolf);
  choose(second, wolf);
  online.delete(first.token);
  assert.equal(view().majority, 3);
  assert.equal(view().players.find(player => player.id === wolf.id).nominations, 2);
  choose(third, wolf);
  phase();
  assert.equal(room.phase, "defense");
  assert.throws(() => act("chat", { text: "Speech" }, first), /can’t send/);
  act("chat", { text: "I am innocent" }, wolf);
  assert.equal(view().messages[0].message, "I am innocent");
  phase();
  assert.throws(() => choose(wolf, "spare"), /can’t make/);
  choose(second, "spare");
  choose(third, "exile");
  phase();
  assert.equal(wolf.alive, true);
  assert.deepEqual(room.lastVerdict, { round: 1, name: wolf.name, exile: 1, spare: 1, abstained: 2 });

  phase();
  phase();
  nominate(wolf);
  phase();
  choose(second, "exile");
  phase();
  assert.equal(room.winner, "village");
  assert.equal(view().players.every(player => player.role), true);
  const endingPhaseId = room.phaseId;
  act("rematch");
  assert.equal(room.phase, "lobby");
  assert(room.phaseId > endingPhaseId);
  assert.equal(view().players.every(player => player.role === null && player.alive), true);
  assert.equal(room.events.length, 0);
  assert.equal(room.messages.length, 0);
});

test("the pack wins on parity, and fallen players cannot vote", () => {
  const { room, role, phase, choose, nominate } = setup(5);
  const villagers = room.players.filter(player => player.role === "villager");
  choose(role("wolf"), villagers[0]);
  phase();
  phase();
  assert.equal(villagers[0].alive, false);
  assert.throws(() => choose(villagers[0], role("wolf")), /can’t make/);
  nominate(villagers[1]);
  phase();
  choose(role("wolf"), "exile");
  phase();
  choose(role("wolf"), role("seer"));
  phase();
  assert.equal(room.winner, "pack");
  assert.equal(room.phase, "finished");
});

test("uncontested games draw, and a failed nomination creates no trial", () => {
  const { room, phase, choose } = setup(5);
  phase();
  phase();
  choose(room.players[0], room.players[1]);
  phase();
  assert.equal(room.phase, "night");
  assert.equal(room.accused, null);
  while (room.phase !== "finished" && room.round <= 12) phase();
  assert.equal(room.winner, "draw");
  assert.equal(room.round, 12);
});

test("a paused timer retains its time, and an old phase command cannot advance again", () => {
  const { room, online, act, phase } = setup(5);
  const phaseId = room.phaseId;
  act("pause", {}, room.players[0], 2000);
  assert.equal(room.deadline, null);
  assert.equal(room.pausedMs, 44000);
  act("resume", {}, room.players[0], 90000);
  assert.equal(room.deadline, 134000);
  phase();
  assert.throws(() => applyAction(room, "host", { phaseId, type: "advance" }, online, 100000), /phase changed/);
  assert.equal(room.phase, "discussion");
});
