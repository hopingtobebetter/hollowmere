const byId = id => document.getElementById(id);
const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, character => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);
const randomToken = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), number => number.toString(16).padStart(2, "0")).join("");
const path = location.pathname;
const watch = path === "/screen";
const normalizeCode = code => String(code ?? "").trim().toUpperCase();
let code = normalizeCode(new URLSearchParams(location.search).get("room"));
let latest;
let roomError = "";
let ready = false;
let busy = false;
let roleHidden = false;
let deadlineAt = null;
let inviteChoice = null;
const openDetails = new Set();
let networkHosts = [];
const requestId = randomToken();

function read(key) {
  for (const area of ["localStorage", "sessionStorage"]) {
    try {
      const value = window[area].getItem(`hollowmere-${key}`);
      if (value) return value;
    } catch { /* Storage may be blocked in a private browser. */ }
  }
  return "";
}

function store(key, value) {
  for (const area of ["localStorage", "sessionStorage"]) {
    try {
      window[area].setItem(`hollowmere-${key}`, value);
      return true;
    } catch { /* Try storage scoped to this tab. */ }
  }
  return false;
}

const savedToken = read("token");
const token = /^[a-f0-9]{32}$/.test(savedToken) ? savedToken : randomToken();
const savedSeat = watch || store("token", token);
const socket = io("/hollowmere", { auth: watch ? {} : { token } });
const names = { night: "Night", discussion: "Village discussion", nomination: "Nominations", defense: "The defense", verdict: "The verdict" };
const nextLabels = { night: "Bring on dawn", discussion: "Open nominations", nomination: "Close nominations", defense: "Open the verdict", verdict: "Count verdicts" };
const durationLabels = { night: "Night", discussion: "Discussion", nomination: "Nominations", defense: "Defense", verdict: "Verdict" };

function joinUrl(roomCode) {
  return `/join?room=${encodeURIComponent(roomCode)}`;
}

function screenUrl(roomCode) {
  return `/screen?room=${encodeURIComponent(roomCode)}`;
}

function notice(message) {
  byId("notice").textContent = message;
  byId("notice").hidden = !message;
}

function connectionStatus() {
  const connection = byId("connection");
  const status = !socket.connected ? "Connecting to the server. Keep the host device running." :
    code && !ready && !roomError ? "Opening the room…" :
    !savedSeat ? "This browser blocks storage. Keep this tab open to keep your seat." : "";
  connection.textContent = status;
  connection.hidden = !status;
}

function update(id, html) {
  const section = byId(id);
  if (section.dataset.markup === html) return;
  const active = document.activeElement;
  const focusedId = section.contains(active) ? active.id : "";
  const selection = focusedId && typeof active.selectionStart === "number" ? [active.selectionStart, active.selectionEnd] : null;
  const chatChannel = section.querySelector("#chat-form")?.dataset.channel;
  const drafts = new Map(Array.from(section.querySelectorAll("input[id], #settings-form input"))
    .filter(input => !input.readOnly && input.type !== "checkbox" && input.value !== input.defaultValue)
    .map(input => [input.id || input.name, input.value]));
  const oldLog = section.querySelector("#chat-log");
  const oldScroll = oldLog?.scrollTop ?? 0;
  const atBottom = !oldLog || oldLog.scrollHeight - oldScroll - oldLog.clientHeight < 50;
  section.dataset.markup = html;
  section.innerHTML = html;
  for (const input of section.querySelectorAll("input[id], #settings-form input")) {
    const key = input.id || input.name;
    if (key === "chat-text" && section.querySelector("#chat-form")?.dataset.channel !== chatChannel) continue;
    if (drafts.has(key)) input.value = drafts.get(key);
  }
  const log = section.querySelector("#chat-log");
  if (log) log.scrollTop = atBottom ? log.scrollHeight : oldScroll;
  if (focusedId) {
    const focused = byId(focusedId);
    focused?.focus({ preventScroll: true });
    if (selection && focused?.setSelectionRange) focused.setSelectionRange(...selection);
  }
}

function setState(state) {
  if (state.code !== code) return;
  if (latest?.phaseId !== state.phaseId) notice("");
  if (state.phase === "lobby") roleHidden = false;
  latest = state;
  ready = true;
  roomError = "";
  deadlineAt = state.deadline === null ? null : performance.now() + state.deadline - state.now;
  if (state.host || state.me) store("room", code);
  render();
}

function subscribe() {
  if (!code || !socket.connected) return render();
  const connection = socket.id;
  socket.timeout(5000).emit("room:subscribe", { code, watch }, (error, response) => {
    if (socket.id !== connection) return;
    if (response?.ok) return setState(response.state);
    roomError = response?.error || "The room couldn’t be loaded. Try again.";
    ready = false;
    render();
  });
}

function request(event, data, onSuccess) {
  if (busy) return;
  if (!socket.connected) return notice("Wait for the server to reconnect and try again.");
  busy = true;
  notice("");
  socket.timeout(6000).emit(event, data, (error, response) => {
    busy = false;
    if (!response?.ok) return notice(response?.error || "No reply from the server. Check the current room before retrying.");
    onSuccess?.(response);
  });
}

function act(type, data, onSuccess) {
  if (!ready || !latest) return;
  request("room:action", { code, phaseId: latest.phaseId, type, ...data }, onSuccess);
}

socket.on("connect", subscribe);
socket.on("disconnect", () => { ready = false; render(); });
socket.on("connect_error", connectionStatus);
socket.on("room:state", state => { if (socket.connected) setState(state); });
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  if (!socket.connected) socket.connect();
  else subscribe();
});

function createForm() {
  const previousRoom = read("room");
  return `<section class="cover">
    <div class="cover-copy"><span class="eyebrow">A local game of Werewolf</span><h1>Hollowmere</h1>
    <p>By night, the pack hunts. By day, the village decides who to trust.</p>
    <div class="cover-meta"><span>5–16 players</span><span>Local Wi-Fi</span><span>Phone &amp; PC</span></div></div>
  </section>
  <div class="entry-grid">
    <section class="panel entry-panel"><h2>Join a room</h2><p>Enter the code from the host or scan their invite.</p>
      <form id="find-form"><label for="find-code">Room code</label><div class="inline-field"><input id="find-code" name="code" class="code-input" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="5" minlength="5" placeholder="A7K2P" required><button type="submit">Find room</button></div></form>
      ${previousRoom ? `<a class="text-link" href="${joinUrl(previousRoom)}">Return to ${escapeHtml(previousRoom)}</a>` : ""}
    </section>
    <section class="panel entry-panel"><h2>Host a game</h2><p>Open a lobby and share a link with the group.</p>
      <form id="create-form"><label for="create-name">Your name</label><div class="inline-field"><input id="create-name" name="name" autocomplete="nickname" maxlength="24" placeholder="Nickname" required value="${escapeHtml(read("name"))}"><button type="submit">Create room</button></div>
      <label class="checkbox"><input id="host-plays" name="play" type="checkbox" checked> Take a seat as a player</label></form>
    </section>
  </div>`;
}

function entry(phase) {
  if (!code && watch) return `<section class="panel entry-card"><h1>Open the public screen</h1>
    <form id="find-form"><label for="find-code">Room code</label><div class="inline-field"><input id="find-code" name="code" class="code-input" autocomplete="off" autocapitalize="characters" maxlength="5" minlength="5" required><button type="submit">Watch room</button></div></form></section>`;
  if (!code) return createForm();
  if (roomError) return `<section class="panel entry-card"><h1>Room unavailable</h1><p>${escapeHtml(roomError)}</p><div class="button-row"><a class="button secondary" href="/">Home</a><button data-local="retry">Try again</button></div></section>`;
  if (!phase) return `<section class="panel entry-card"><h1>Opening ${escapeHtml(code)}</h1><p>Looking for the room on this server.</p></section>`;
  if (phase !== "lobby") return `<section class="panel entry-card"><span class="eyebrow">Room ${escapeHtml(code)}</span><h1>The game is underway</h1><p>You can watch the board and join from this page when the host opens the next lobby.</p><a class="button" href="${screenUrl(code)}">Watch on the public screen</a></section>`;
  return `<section class="panel entry-card"><span class="eyebrow">Room ${escapeHtml(code)}</span><h1>Take your seat</h1><p>Choose the name the village will see.</p>
  <form id="join-form"><label for="join-name">Your name</label><input id="join-name" name="name" autocomplete="nickname" maxlength="24" placeholder="Nickname" value="${escapeHtml(read("name"))}" required><button type="submit">Join game</button></form></section>`;
}

function clock() {
  const clock = byId("clock");
  if (!clock || !latest) return;
  const ms = latest.pausedMs ?? Math.max(0, deadlineAt - performance.now());
  const seconds = Math.ceil(ms / 1000);
  clock.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  clock.classList.toggle("low", latest.pausedMs === null && seconds <= 10);
}

function phasePanel(state) {
  const alive = state.players.filter(player => player.alive).length;
  const defendant = state.players.find(player => player.id === state.accused);
  const headings = { lobby: "Gather the village", finished: { village: "The Village wins", pack: "The Pack wins", draw: "The village holds" }[state.winner] };
  const descriptions = {
    lobby: "Everyone takes a seat on their own device.",
    night: "Keep your screen private while night actions play out.",
    discussion: state.events.at(-1)?.text ?? "Share what you know and decide who you trust.",
    nomination: `A nomination needs ${state.majority} ${state.majority === 1 ? "vote" : "votes"} to bring a player to trial.`,
    defense: `${defendant?.name} has the floor.`,
    verdict: `Should ${defendant?.name} be exiled? The accused sits out this vote.`,
    finished: state.winner === "draw" ? "Neither side prevailed before the final dawn." : "The village can see every role.",
  };
  const label = { lobby: `Room ${state.code}`, night: `Night ${state.round}`, finished: "Game over" }[state.phase] ?? `Day ${state.round}`;
  const count = state.phase === "lobby" ? `${state.players.length}/${state.maximum} seated` : `${alive}/${state.players.length} alive`;
  return `<div><span class="eyebrow">${label}${watch ? " · Public screen" : ""}</span><h1>${headings[state.phase] ?? names[state.phase]}</h1><p>${escapeHtml(descriptions[state.phase])}</p></div>
    <div class="phase-meta"><span class="status-pill">${count}</span>${state.deadline !== null || state.pausedMs !== null ? `<div class="phase-clock"><span id="clock" aria-label="Time remaining"></span><small>${state.pausedMs === null ? "Time left" : "Paused"}</small></div>` : ""}</div>`;
}

function characterSheet(state) {
  const me = state.me;
  if (!me?.role) return "";
  const { role, pack, reports, choice, alive } = me;
  if (roleHidden) return `<div class="section-heading"><h2>Character sheet</h2><button class="secondary" data-local="role">Reveal role</button></div>`;
  const options = state.phase === "verdict" ? [["exile", "Exile"], ["spare", "Spare"], ["skip", "Abstain"]] : choice?.targets.map(id => [id, state.players.find(player => player.id === id).name]);
  const title = { nomination: "Name a suspect", verdict: "Cast your verdict", night: role.ability }[state.phase];
  const action = choice ? `<div class="choice" aria-labelledby="choice-title"><h3 id="choice-title">${title}</h3>
    <p class="muted">${choice.value ? "Choice saved. You can change it until this phase closes." : "Pick an option. You can change it until this phase closes."}</p>
    <div class="choices">${[...options, ...(state.phase !== "verdict" ? [["skip", state.phase === "night" ? "Skip tonight" : "Abstain"]] : [])].map(([value, label]) =>
      `<button id="choice-${value}" class="option" data-action="choose" data-value="${value}" aria-pressed="${choice.value === value}" ${ready ? "" : "disabled"}>${escapeHtml(label)}${choice.value === value ? " <span aria-hidden=\"true\">✓</span>" : ""}</button>`).join("")}</div></div>` : "";
  return `<div class="section-heading"><span class="eyebrow">Private character sheet</span><button class="quiet" data-local="role">Hide role</button></div>
    <div class="role-heading"><h2>${role.name}</h2><span class="team ${role.team}">${role.team === "pack" ? "The Pack" : "The Village"}</span></div>
    <p>${role.description}</p><p class="objective">${role.team === "pack" ? "Reach parity with the Village." : "Find and exile every werewolf."}</p>
    ${role.team === "pack" ? `<p class="pack-allies">${pack.length ? `Packmates · ${pack.map(escapeHtml).join(", ")}` : "You are the only werewolf."}</p>` : ""}
    ${!alive ? '<p class="state-callout">You’ve fallen. You can still watch the village.</p>' : ""}${action}
    ${reports.length ? `<div class="reports"><h3>Private reports</h3><ul>${[...reports].reverse().map(report => `<li><span>Night ${report.round}</span>${escapeHtml(report.text)}</li>`).join("")}</ul></div>` : ""}`;
}

function invite(state) {
  const addresses = [...new Set([location.hostname, ...networkHosts])];
  const loopback = ["localhost", "127.0.0.1", "[::1]", "0.0.0.0"];
  const host = inviteChoice ?? (loopback.includes(location.hostname) ? addresses.find(address => !loopback.includes(address)) : location.hostname);
  const url = new URL(joinUrl(state.code), location.origin);
  if (host) url.hostname = host;
  const options = addresses.filter(address => !loopback.includes(address));
  return `<section class="panel invite"><div class="invite-content"><span class="eyebrow">Invite the group</span><h2 class="pin">${state.code}</h2>
    <p>${host ? "Scan the QR code or open this link on the same Wi-Fi." : "Use the host’s Wi-Fi address with this room code. The server window lists Wi-Fi links when it can find them."}</p>
    ${options.length > 1 ? `<label for="invite-host">Wi-Fi address</label><select id="invite-host">${options.map(address => `<option ${address === host ? "selected" : ""}>${escapeHtml(address)}</option>`).join("")}</select>` : ""}
    ${host ? `<input id="invite-url" aria-label="Player invite link" value="${escapeHtml(url.href)}" readonly><button class="secondary" data-local="copy">Copy invite link</button>` : ""}
    ${!watch ? `<a class="text-link" href="${screenUrl(state.code)}" target="_blank" rel="noopener">Open TV view ↗</a>` : ""}</div>
    ${host ? `<img class="qr" width="150" height="150" src="/api/qr?text=${encodeURIComponent(url.href)}" alt="Scan to join room ${state.code}">` : ""}</section>`;
}

function roster(state) {
  const canEdit = state.phase === "lobby" && state.host;
  return `<section class="panel"><div class="section-heading"><h2>Villagers</h2><span class="muted">${state.players.length} seated</span></div>
    ${state.players.length ? `<ul class="roster">${state.players.map(player => `<li>
    <span class="avatar" aria-hidden="true">${escapeHtml(Array.from(player.name)[0]?.toUpperCase())}</span>
    <span class="player-name">${escapeHtml(player.name)}${player.id === state.me?.id ? " <small>· you</small>" : ""}
    <small class="player-detail">${player.role ? escapeHtml(player.role) : ""}${player.alive ? (player.online ? "" : " · Offline") : " · Fallen"}</small></span>
    ${state.phase === "nomination" && player.alive ? `<span class="votes" aria-label="${player.nominations} nominations">${player.nominations}</span>` : ""}
    ${canEdit ? `<button class="quiet small" aria-label="Remove ${escapeHtml(player.name)}" data-local="remove" data-id="${player.id}" ${ready ? "" : "disabled"}>Remove</button>` : ""}
    </li>`).join("")}</ul>` : '<p class="muted">No players have joined yet.</p>'}</section>`;
}

function hostPanel(state) {
  if (!state.host) {
    return state.me && !state.hostOnline ? `<section class="panel"><h2>Host is offline</h2><button class="secondary" data-action="claim" ${ready ? "" : "disabled"}>Take host controls</button></section>` : "";
  }
  const lobby = state.phase === "lobby";
  const finished = state.phase === "finished";
  const canStart = state.players.length >= state.minimum && state.players.every(player => player.online);
  const transferTargets = state.players.filter(player => player.online && player.id !== state.me?.id);
  let controls;
  if (lobby) {
    const reason = state.players.length < state.minimum ? `At least ${state.minimum} players are needed to start.` : "Wait for offline players or remove their seats.";
    controls = `<button data-action="start" ${ready && canStart ? "" : "disabled"}>Deal roles &amp; start</button>
      ${canStart ? "" : `<p class="muted">${reason}</p>`}
      ${state.me ? "" : `<form id="seat-form"><label for="seat-name">Play in this room</label><div class="inline-field"><input id="seat-name" name="name" maxlength="24" autocomplete="nickname" value="${escapeHtml(read("name"))}" placeholder="Nickname" required><button class="secondary" type="submit">Take a seat</button></div></form>`}
      <details id="settings-details" ${openDetails.has("settings-details") ? "open" : ""}><summary>Phase timers</summary><form id="settings-form">
      <div class="settings-grid">${Object.entries(state.settings).map(([phase, seconds]) => `<label>${durationLabels[phase]}<input type="number" name="${phase}" min="10" max="300" required value="${seconds}" aria-label="${durationLabels[phase]} seconds"></label>`).join("")}</div><button class="secondary" type="submit">Save timers</button></form></details>`;
  } else if (finished) {
    controls = '<button data-action="rematch">Set up rematch</button><p class="muted">Keep this room code and roster, then deal fresh roles.</p>';
  } else {
    controls = `<div class="button-row"><button class="secondary" data-action="${state.pausedMs === null ? "pause" : "resume"}" ${ready ? "" : "disabled"}>${state.pausedMs === null ? "Pause timer" : "Resume timer"}</button><button class="secondary" data-action="advance" ${ready ? "" : "disabled"}>${nextLabels[state.phase]}</button></div>`;
  }
  return `<section class="panel host-panel"><h2>Host controls</h2>${controls}
    ${transferTargets.length ? `<details id="transfer-details" ${openDetails.has("transfer-details") ? "open" : ""}><summary>Hand off host controls</summary><form id="transfer-form"><label for="next-host">New host</label><div class="inline-field"><select id="next-host" name="player" required>${transferTargets.map(player => `<option value="${player.id}">${escapeHtml(player.name)}</option>`).join("")}</select><button type="submit" class="secondary">Transfer</button></div></form></details>` : ""}</section>`;
}

function chatPanel(state) {
  if (state.phase === "lobby") return "";
  const pack = state.chat === "pack" && !roleHidden;
  const messages = pack ? state.packMessages : state.messages;
  const canChat = ready && (pack || state.chat === "village");
  if (!messages.length && !canChat) return "";
  return `<section class="panel chat"><h2>${pack ? "Pack chat" : "Village chat"}</h2>
    ${messages.length ? `<ol class="chat-log" id="chat-log" aria-label="Chat messages" tabindex="0">${messages.map(item => `<li><strong>${escapeHtml(item.name)}</strong> <span>${escapeHtml(item.message)}</span></li>`).join("")}</ol>` : '<p class="muted">No messages yet.</p>'}
    ${canChat ? `<form id="chat-form" data-channel="${pack ? "pack" : "village"}"><label class="sr-only" for="chat-text">Message</label><div class="inline-field"><input id="chat-text" name="text" autocomplete="off" placeholder="${pack ? "Message the pack" : "Message the village"}" required maxlength="280"><button class="secondary" type="submit">Send</button></div></form>` : ""}</section>`;
}

function logPanel(state) {
  if (!state.events.length) return "";
  const verdict = state.lastVerdict;
  return `<section class="panel"><h2>Village record</h2>${verdict ? `<p class="verdict"><strong>Last trial · ${escapeHtml(verdict.name)}</strong><br>${verdict.exile} exile · ${verdict.spare} spare · ${verdict.abstained} abstain</p>` : ""}
    <ol class="timeline">${[...state.events].reverse().map(event => `<li>${escapeHtml(event.text)}</li>`).join("")}</ol></section>`;
}

function render() {
  connectionStatus();
  const showRoom = latest && (watch || latest.me || latest.host);
  byId("landing").hidden = Boolean(showRoom);
  byId("room").hidden = !showRoom;
  byId("room-chip").hidden = !code;
  byId("room-chip").textContent = code;
  if (!showRoom) return update("landing", entry(latest?.phase));
  byId("room").classList.toggle("watch", watch);
  byId("phase").dataset.phase = latest.phase;
  update("phase", phasePanel(latest));
  clock();
  const sheet = characterSheet(latest);
  byId("sheet").hidden = !sheet;
  update("sheet", sheet);
  if (latest.phase === "lobby") {
    update("room-main", invite(latest) + hostPanel(latest));
    const deck = latest.deck.length ? `<section class="panel"><h2>Roles in the deal</h2><p>${latest.deck.join(" · ")}</p></section>` : "";
    update("room-side", roster(latest) + deck);
  } else {
    update("room-main", hostPanel(latest) + chatPanel(latest) + logPanel(latest));
    update("room-side", roster(latest));
  }
}

function join(name) {
  request("room:join", { code, name }, response => {
    store("name", name);
    setState(response.state);
  });
}

document.addEventListener("submit", event => {
  const form = event.target;
  if (form.method === "dialog") return;
  event.preventDefault();
  const data = new FormData(form);
  switch (form.id) {
    case "find-form": return location.assign((watch ? screenUrl : joinUrl)(normalizeCode(data.get("code"))));
    case "create-form": return request("room:create", { name: data.get("name"), play: data.has("play"), requestId }, response => {
      if (data.get("name")) store("name", data.get("name"));
      code = response.state.code;
      history.replaceState(null, "", joinUrl(code));
      setState(response.state);
    });
    case "join-form":
    case "seat-form": return join(data.get("name"));
    case "settings-form": return act("settings", { settings: Object.fromEntries([...data].map(([phase, value]) => [phase, Number(value)])) }, () => {
      byId("settings-form")?.reset();
      notice("Phase timers saved.");
    });
    case "transfer-form": return act("transfer", { playerId: data.get("player") });
    case "chat-form": {
      const text = data.get("text");
      return act("chat", { text }, () => {
        const input = byId("chat-text");
        if (input?.value === text) input.value = "";
      });
    }
  }
});

document.addEventListener("change", event => {
  if (event.target.id === "invite-host") {
    inviteChoice = event.target.value;
    render();
  }
  if (event.target.id === "host-plays") {
    byId("create-name").disabled = !event.target.checked;
    byId("create-name").required = event.target.checked;
  }
});

document.addEventListener("toggle", event => {
  if (event.target.tagName !== "DETAILS" || !event.target.isConnected) return;
  if (event.target.open) openDetails.add(event.target.id);
  else openDetails.delete(event.target.id);
}, true);

document.addEventListener("click", async event => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.id === "open-rules") return byId("rules").showModal();
  if (button.dataset.action) return act(button.dataset.action, { value: button.dataset.value });
  switch (button.dataset.local) {
    case "retry": return subscribe();
    case "role": roleHidden = !roleHidden; return render();
    case "remove": {
      const player = latest.players.find(member => member.id === button.dataset.id);
      if (player && confirm(`Remove ${player.name} from the lobby?`)) act("remove", { playerId: player.id });
      return;
    }
    case "copy": {
      const input = byId("invite-url");
      try {
        if (!navigator.clipboard) throw Error("Clipboard unavailable");
        await navigator.clipboard.writeText(input.value);
        notice("Invite link copied.");
      } catch {
        input.focus();
        input.select();
        notice("The link is selected. Copy it with your browser’s menu.");
      }
    }
  }
});

fetch("/api/network").then(response => response.json()).then(({ addresses }) => {
  networkHosts = Array.isArray(addresses) ? addresses : [];
  render();
}).catch(() => {});
setInterval(clock, 250);
render();
