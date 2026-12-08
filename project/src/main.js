import "./style.css";
import QRCode from "qrcode";
import {
  modes,
  defaults,
  forms,
  objective,
  startGame,
  action,
  tick,
  snapshot,
  inside,
} from "./rules.js";
import { MatchLink, api } from "./network.js";
import { mountMap, parks } from "./map.js";
const $ = (s) => document.querySelector(s),
  app = $("#app"),
  safe = (v) =>
    String(v ?? "").replace(
      /[<>&"']/g,
      (c) =>
        ({
          "<": "&lt;",
          ">": "&gt;",
          "&": "&amp;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
const read = (k) => {
    try {
      return JSON.parse(sessionStorage[k]);
    } catch {
      return null;
    }
  },
  save = (k, v) => {
    try {
      sessionStorage[k] = JSON.stringify(v);
    } catch {}
  };
let draft = read("field") || defaults("Race"),
  ses = read("session"),
  game = ses?.host ? read("match") : null,
  viewState = null,
  link,
  roster = [],
  phase = "lobby",
  waiting = 0,
  syncing = false,
  syncIds = new Set(),
  ackIds = new Set(),
  snapCache = {},
  watch = null,
  pos = null,
  locTime = 0,
  locStatus = "Location off",
  board,
  gen = 0,
  paintKey = "",
  lastClock = performance.now(),
  lastSend = 0,
  editTool = "boundary",
  parkList = [],
  errTimer,
  online = false;
const route = () => location.hash.slice(1).split("?")[0] || "/",
  go = (path) => {
    if (route() === path) render();
    else location.hash = path;
  };
function note(t) {
  const n = $("#notice");
  n.textContent = t;
  n.hidden = false;
  clearTimeout(errTimer);
  errTimer = setTimeout(() => (n.hidden = true), 4700);
}
function loc() {
  if (!navigator.geolocation) {
    note("Location is unavailable in this browser.");
    return;
  }
  if (watch !== null) {
    if (Date.now() - locTime < 30000) {
      if (pos) board?.center(pos);
      return;
    }
    navigator.geolocation.clearWatch(watch);
    watch = null;
  }
  locStatus = "Locating…";
  watch = navigator.geolocation.watchPosition(
    (x) => {
      const first = !pos;
      pos = [x.coords.longitude, x.coords.latitude];
      locTime = Date.now();
      locStatus = "GPS ±" + Math.round(x.coords.accuracy) + " m";
      if (first) board?.center(pos);
      updateMap();
    },
    (e) => {
      locStatus = e.code === 1 ? "Location blocked" : "Location unavailable";
      note(locStatus + ". Check browser permissions and try again.");
      navigator.geolocation.clearWatch(watch);
      watch = null;
    },
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 },
  );
}
const btn = (id, label, cl = "") =>
    '<button id="' + id + '" class="' + cl + '">' + safe(label) + "</button>",
  bind = (id, fn) => {
    const x = document.getElementById(id);
    if (x)
      x.onclick = async () => {
        try {
          await fn();
        } catch (e) {
          note(e.message);
        }
      };
  };
const title = (over, h, body = "") =>
  '<div class="intro"><small>' +
  safe(over) +
  "</small><h1>" +
  safe(h) +
  "</h1>" +
  (body ? "<p>" + safe(body) + "</p>" : "") +
  "</div>";
const field = (label, el) => "<label>" + safe(label) + el + "</label>",
  input = (id, value, type = "text", attrs = "") =>
    '<input id="' +
    id +
    '" type="' +
    type +
    '" value="' +
    safe(value) +
    '" ' +
    attrs +
    ">",
  select = (id, opts, v) =>
    '<select id="' +
    id +
    '">' +
    opts
      .map(
        (o) =>
          "<option " +
          (o === v ? "selected" : "") +
          ">" +
          safe(o) +
          "</option>",
      )
      .join("") +
    "</select>";
function updateMap() {
  if (route() === "/host/field") board?.draw(draft, pos);
  if (route() === "/play" && viewState)
    board?.draw(viewState, pos, viewState.marks);
  const gps = $("#gps");
  if (gps) gps.textContent = locStatus;
}
function peerLabel(p) {
  if (p.host) return "Host";
  if (!p.online) return "Offline";
  const state = link?.peerStatus(p.id);
  if (state?.channel === "open") return p.ready ? "Ready" : "Connected · Mark ready";
  if (state?.connection === "failed" || state?.ice === "failed")
    return p.ready ? "Ready · Connection failed" : "Connection failed";
  if (p.ready) return "Ready · Connecting…";
  return "Joining · Connecting…";
}
function startBlock(active) {
  const minimum = draft.mode === "Traitor" ? 3 : 2;
  if (active.length < minimum)
    return `Need at least ${minimum} connected players (currently ${active.length}).`;
  const unready = active.filter((p) => !p.host && !p.ready);
  const disconnected = active.filter(
    (p) => !p.host && link?.peerStatus(p.id)?.channel !== "open",
  );
  const names = (items) => items.map((p) => p.name).join(", ");
  if (unready.length && disconnected.length)
    return `${names(unready)} must mark ready; ${names(disconnected)} must connect.`;
  if (unready.length) return `${names(unready)} must mark ready.`;
  if (disconnected.length)
    return `${names(disconnected)} are ready, but their game connection is still connecting.`;
  if (draft.mode === "Traitor" && draft.initial >= active.length / 2)
    return "Start with fewer traitors than civilians.";
  return "All players are ready and connected.";
}
async function mapHere(id, click) {
  const n = gen,
    el = $(id);
  try {
    const v = await mountMap(
      el,
      pos || (route() === "/play" ? viewState : draft)?.boundary?.[0]?.[0],
      click,
    );
    if (n !== gen) {
      v?.destroy();
      return;
    }
    board = v;
    updateMap();
  } catch (e) {
    if (el.isConnected) el.textContent = e.message;
  }
}
function stopLocation() {
  if (watch !== null) navigator.geolocation.clearWatch(watch);
  watch = null;
  pos = null;
  locTime = 0;
  locStatus = "Location off";
}
async function leaveRoom() {
  if (ses) await api("rooms/" + ses.code + "/leave");
  clearRoom();
  go("/");
}
function clearRoom() {
  link?.close();
  link = null;
  ses = null;
  game = null;
  viewState = null;
  roster = [];
  snapCache = {};
  ackIds.clear();
  phase = "lobby";
  online = false;
  syncing = false;
  waiting = 0;
  sessionStorage.removeItem("session");
  sessionStorage.removeItem("match");
  stopLocation();
  $("#connection").textContent = "";
}
function freeze() {
  lastClock = performance.now();
  if (ses?.host && game) {
    syncing = true;
    syncIds = new Set(
      roster.filter((p) => !p.host && p.online).map((p) => p.id),
    );
    ackIds.clear();
    save("match", game);
  }
}
async function connect(s) {
  ses = s;
  save("session", s);
  link = new MatchLink(s, {
    status: (t) => {
      online = t === "Connected";
      $("#connection").textContent = t;
    },
    ended: (t) => {
      clearRoom();
      go("/");
      note(t);
    },
    lost: () => {
      online = false;
      freeze();
      if (route() === "/play") render();
    },
    peerLost: () => {
      if (!s.host) {
        viewState = null;
        if (route() === "/play") render();
      }
    },
    peerState: () => {
      if (route() === "/lobby" || route() === "/host/lobby") render();
    },
    connected: (id) => {
      if (s.host) {
        if (game) publish(id, true);
        else link.send(id, { kind: "setup", c: draft });
      }
    },
    onRoster: (r) => {
      const prev = phase;
      roster = r.members;
      phase = r.phase;
      waiting = r.until;
      if (syncing && s.host)
        syncIds = new Set(
          roster
            .filter((p) => p.online && !p.host && game?.players[p.id])
            .map((p) => p.id),
        );
      if (s.host && game && phase === "lobby" && !game.outcome) {
        link.sendControl({ kind: "phase", value: "play" });
      }
      if (!s.host && phase === "lobby" && prev !== "lobby") {
        viewState = null;
        go("/lobby");
      }
      if (
        route() === "/lobby" ||
        route() === "/host/lobby" ||
        (route() === "/play" && waiting)
      )
        render();
    },
    message: (id, msg) => {
      if (!msg || typeof msg !== "object") return;
      if (s.host) {
        if (msg.kind === "ack" && msg.epoch === game?.epoch) ackIds.add(id);
        if (msg.kind === "action" && game && online && !syncing && !waiting) {
          action(game, id, msg.a);
        }
        return;
      }
      if (id !== link.hostId) return;
      if (msg.kind === "setup") {
        draft = msg.c;
        if (route() === "/lobby") render();
      }
      if (msg.kind === "state") {
        const newMatch = viewState?.epoch !== msg.v.epoch;
        const marks = msg.full ? {} : { ...viewState?.marks };
        for (const [key, mark] of Object.entries(msg.v.marks))
          if (mark) marks[key] = mark;
          else delete marks[key];
        viewState = {
          ...viewState,
          ...msg.v,
          marks,
          zones: draft.zones,
          boundary: draft.boundary,
        };
        if (newMatch || msg.sync)
          link.send(id, { kind: "ack", epoch: viewState.epoch });
        if (viewState.outcome) {
          if (route() !== "/results") go("/results");
        } else if (route() !== "/play") go("/play");
        else refreshPlay();
      }
    },
  });
  await link.open();
}
function publish(id, force = false) {
  const peer = link.peers.get(id),
    previous = snapCache[id] || {};
  const v = snapshot(game, id, previous, force);
  snapCache[id] = v.marks;
  v.paused ||= syncing || waiting > 0;
  if (id === ses.id) {
    viewState = v;
    return;
  }
  if (!peer) return;
  const full = force || peer.fieldEpoch !== game.epoch || !peer.lastMarks;
  if (full) {
    if (!link.send(id, { kind: "setup", c: game.c })) return;
    peer.fieldEpoch = game.epoch;
  }
  delete v.boundary;
  delete v.zones;
  const marks = v.marks,
    rosterKey = JSON.stringify(v.players);
  if (!full) {
    v.marks = Object.fromEntries(
      Object.entries(marks).filter(([key, m]) => peer.lastMarks[key] !== m),
    );
    for (const key of Object.keys(peer.lastMarks))
      if (!marks[key]) v.marks[key] = null;
    if (peer.rosterKey === rosterKey) delete v.players;
  }
  if (link.send(id, { kind: "state", v, sync: syncing, full })) {
    peer.lastMarks = marks;
    peer.rosterKey = rosterKey;
  }
}
function broadcast() {
  if (!game || !ses?.host) return;
  for (const id of Object.keys(game.players))
    if (id === ses.id || link.peers.get(id)?.ch?.readyState === "open")
      publish(id);
  if (game.outcome && phase !== "results") {
    phase = "results";
    link.sendControl({ kind: "phase", value: "results" });
    go("/results");
  } else refreshPlay();
  save("match", game);
}
function act(a) {
  if (!online || waiting || viewState?.paused) {
    note("Waiting for play to resume");
    return;
  }
  if (a.type !== "vote") {
    if (!pos || Date.now() - locTime > 30000) {
      loc();
      note("Waiting for a recent location. Check GPS and try again.");
      return;
    }
    if (viewState && !inside(pos, viewState.boundary)) {
      note("Move inside the play boundary to take this action.");
      return;
    }
    const fix = { type: "position", pos };
    if (ses.host) action(game, ses.id, fix);
    else link.send(link.hostId, { kind: "action", a: fix });
  }
  if (ses.host) {
    action(game, ses.id, a);
    broadcast();
  } else link.send(link.hostId, { kind: "action", a });
}
setInterval(() => {
  const now = performance.now(),
    dt = Math.min((now - lastClock) / 1000, 2);
  lastClock = now;
  if (!ses || !link || !online) return;
  if (ses.host && game && !game.outcome) {
    if (
      syncing &&
      roster.length &&
      [...syncIds].every(
        (id) => !roster.some((p) => p.id === id && p.online) || ackIds.has(id),
      )
    )
      syncing = false;
    if (!waiting && !syncing) tick(game, dt);
  }
  if (
    (game || viewState) &&
    pos &&
    Date.now() - locTime < 30000 &&
    now - lastSend >=
      (roster.length < 24 ? 1000 : roster.length < 64 ? 3000 : 5500)
  ) {
    const a = { type: "position", pos };
    if (ses.host && game) action(game, ses.id, a);
    else link.send(link.hostId, { kind: "action", a });
    lastSend = now;
  }
  if (ses.host && game && !game.outcome) broadcast();
  else if (ses.host && game?.outcome && phase !== "results") broadcast();
}, 1000);
function lobby(host) {
  app.innerHTML =
    title(
      host ? "Host lobby" : "Private lobby",
      draft.mode || ses.mode,
      draft.areaName,
    ) +
    '<div class="columns"><section class="panel"><h2>Players <em>' +
    roster.length +
    " / 128</em></h2>" +
    roster
      .map(
        (p) =>
          '<div class="row"><b>' +
          safe(p.name) +
          "</b><span>" +
          peerLabel(p) +
          "</span>" +
          (host && !p.host
            ? '<button class="mini kick" data-id="' + p.id + '">Remove</button>'
            : "") +
          "</div>",
      )
      .join("") +
    (host
      ? btn("start", "Start match", "primary")
      : btn(
          "ready",
          roster.find((x) => x.id === ses.id)?.ready
            ? "Mark unready"
            : "Ready to play",
          "primary",
        )) +
    (host
      ? '<p class="lobby-status">' +
        safe(startBlock(roster.filter((p) => p.online))) +
        "</p>"
      : "") +
    '</section><section class="panel"><h2>Room invite</h2><canvas id="qr"></canvas><p class="code">' +
    safe(ses.code) +
    "</p>" +
    btn("copy", "Copy invite link") +
    '</section></div><div class="actions">' +
    btn("loc", "Enable location") +
    (ses.host ? btn("settings", "Edit match settings") : "") +
    btn("exit", "Leave room") +
    "</div>";
  const invite =
    location.origin + location.pathname + "#/join?room=" + ses.code;
  QRCode.toCanvas($("#qr"), invite, { width: 145, margin: 1 }).catch(() => {});
  bind("copy", async () => {
    await navigator.clipboard.writeText(invite);
    note("Invite link copied");
  });
  bind("ready", () =>
    link.sendControl({
      kind: "ready",
      value: !roster.find((p) => p.id === ses.id)?.ready,
    }),
  );
  bind("loc", loc);
  bind("exit", leaveRoom);
  bind("settings", () => go("/host/settings"));
  document
    .querySelectorAll(".kick")
    .forEach(
      (b) =>
        (b.onclick = () =>
          link.sendControl({ kind: "kick", id: b.dataset.id })),
    );
  bind("start", () => {
    const active = roster.filter((p) => p.online);
    const reason = startBlock(active);
    if (reason !== "All players are ready and connected.") throw Error(reason);
    game = startGame(draft, active);
    syncing = false;
    snapCache = {};
    link.sendControl({ kind: "phase", value: "play" });
    lastClock = performance.now();
    broadcast();
    go("/play");
  });
}
function refreshPlay() {
  if (route() !== "/play" || !viewState) return;
  const v = viewState,
    k = JSON.stringify([
      v.epoch,
      v.me.role,
      v.me.state,
      v.me.carry,
      v.me.visited,
      v.meeting,
      v.voted,
      v.restricted,
      v.paused,
      online,
      waiting,
    ]);
  if (k !== paintKey) {
    render();
    return;
  }
  const targetSelect = $("#target");
  if (targetSelect) {
    const members = v.players.filter(
        (p) => p.id !== ses.id && p.state === "Active",
      ),
      key = members.map((p) => p.id).join();
    if (targetSelect.dataset.key !== key) {
      const selected = targetSelect.value;
      targetSelect.replaceChildren(
        ...members.map((p) => new Option(p.name, p.id)),
      );
      if (members.some((p) => p.id === selected)) targetSelect.value = selected;
      targetSelect.dataset.key = key;
    }
  }
  const tm = $("#timer");
  if (tm) {
    const sec = Math.max(
      0,
      Math.floor(
        v.duration === "Timed" ? v.minutes * 60 - v.elapsed : v.elapsed,
      ),
    );
    tm.textContent =
      Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0");
  }
  const direction = $("#direction");
  if (direction)
    direction.textContent = Object.values(v.marks)
      .filter((m) => m.bearing)
      .map((m) => "Signal " + m.bearing)
      .join(" · ");
  const st = $("#fieldstatus");
  if (st)
    st.textContent =
      !online || waiting
        ? "Match suspended"
        : v.paused
          ? "Paused"
          : pos && !inside(pos, v.boundary)
            ? "Outside the field"
            : v.me.state;
  updateMap();
}
function play() {
  const v = viewState;
  if (!v) {
    paintKey = "";
    app.innerHTML = title(
      "Live game",
      waiting ? "Match suspended" : "Connecting to host…",
      waiting
        ? "The host has 90 seconds to return."
        : "Waiting for your connection to the host.",
    );
    return;
  }
  const active = v.me.state === "Active";
  const canTag =
    active &&
    (v.mode === "Capture the Flag" ||
      ["Tagger", "Infected", "Seeker", "Traitor", "Cop"].includes(v.me.role));
  const canCheck =
    v.me.state === "Captured" ||
    (active &&
      (v.mode === "Race" ||
        v.mode === "Capture the Flag" ||
        ["Robber", "Hider", "Civilian"].includes(v.me.role)));
  const canVote = active && v.meeting;
  paintKey = JSON.stringify([
    v.epoch,
    v.me.role,
    v.me.state,
    v.me.carry,
    v.me.visited,
    v.meeting,
    v.voted,
    v.restricted,
    v.paused,
    online,
    waiting,
  ]);
  app.innerHTML =
    '<div class="gamehead"><div><small>' +
    safe(v.mode) +
    "</small><h1>" +
    safe(v.me.role) +
    '</h1></div><b id="timer"></b></div><div id="map" class="map live"></div><section class="panel controls"><div class="row"><b id="fieldstatus"></b><button class="mini" id="gps">Enable location</button></div><p>' +
    safe(objective(v)) +
    '</p><p id="direction"></p>' +
    (canTag || canVote
      ? field("Player", '<select id="target"></select>')
      : "") +
    '<div class="actions">' +
    (v.meeting
      ? canVote
        ? btn("vote", v.voted ? "Vote recorded" : "Cast vote", "primary")
        : ""
      : (canCheck ? btn("check", "Check in", "primary") : "") +
        (canTag
          ? btn(
              "tag",
              v.me.role === "Traitor" ? "Eliminate player" : "Tag player",
            )
          : "") +
        (v.mode === "Traitor" && active
          ? btn("meeting", "Call meeting")
          : "")) +
    (ses.host ? btn("manage", "Host controls") : "") +
    "</div></section>";
  const target = () => $("#target")?.value;
  bind("check", () => act({ type: "check" }));
  bind("gps", loc);
  bind("tag", () => act({ type: "tag", target: target() }));
  bind("meeting", () => act({ type: "meeting" }));
  bind("vote", () => act({ type: "vote", target: target() }));
  bind("manage", () => go("/host/game"));
  mapHere("#map");
  refreshPlay();
}
function showTransport() {
  link.usage().then((u) => {
    const el = $("#transport");
    if (el)
      el.textContent =
        u.direct +
        " direct · " +
        u.relay +
        " relayed · " +
        u.unknown +
        " negotiating · " +
        (u.upload / 1024).toFixed(0) +
        " KiB sent · " +
        (u.download / 1024).toFixed(0) +
        " KiB received";
  });
}
setInterval(() => {
  if (route() === "/host/game" && link && $("#transport")) showTransport();
}, 3000);
function render() {
  gen++;
  board?.destroy();
  board = null;
  const path = route();
  if (ses && !ses.host && path.startsWith("/host")) {
    go(viewState ? "/play" : "/lobby");
    return;
  }
  if (
    ses &&
    game &&
    ["/host/field", "/host/settings", "/host/review"].includes(path)
  ) {
    go("/host/game");
    return;
  }
  if (
    ["/lobby", "/host/lobby", "/play", "/host/game", "/results"].includes(
      path,
    ) &&
    !ses
  ) {
    go("/");
    return;
  }
  if (path === "/") {
    app.innerHTML =
      '<section class="hero"><div class="atlas" aria-hidden="true"></div><div class="heroCopy"><small>FIELDLINE / OUTDOOR GAMES</small><h1>The field<br>is yours<span>.</span></h1><p>Turn your surroundings into a game for your crew.</p><div class="actions">' +
      btn("host", "Host a game", "primary") +
      btn("join", "Join a room", "light") +
      "</div></div></section>" +
      title("Game library", "Choose your game") +
      '<div class="cards">' +
      Object.entries(modes)
        .map(
          ([m, v]) =>
            '<button class="card" data-mode="' +
            m +
            '"><i>' +
            v.icon +
            "</i><strong>" +
            m +
            "</strong><p>" +
            safe(v.text) +
            "</p><span>↗</span></button>",
        )
        .join("") +
      "</div>";
    bind("host", () => go("/host"));
    bind("join", () => go("/join"));
    document.querySelectorAll(".card").forEach(
      (b) =>
        (b.onclick = () => {
          if (ses) {
            go(game || viewState ? "/play" : "/lobby");
            return;
          }
          draft = defaults(b.dataset.mode);
          save("field", draft);
          go("/host/field");
        }),
    );
    return;
  }
  if (path === "/host") {
    if (ses) {
      go(game || viewState ? "/play" : "/lobby");
      return;
    }
    app.innerHTML =
      title("Host a game", "Pick a mode") +
      '<div class="cards">' +
      Object.entries(modes)
        .map(
          ([m, v]) =>
            '<button class="card" data-mode="' +
            m +
            '"><i>' +
            v.icon +
            "</i><strong>" +
            m +
            "</strong><p>" +
            v.text +
            "</p></button>",
        )
        .join("") +
      "</div>";
    document.querySelectorAll(".card").forEach(
      (b) =>
        (b.onclick = () => {
          draft = defaults(b.dataset.mode);
          save("field", draft);
          editTool = "boundary";
          go("/host/field");
        }),
    );
    return;
  }
  if (path === "/host/field") {
    fieldPage();
    return;
  }
  if (path === "/host/settings") {
    settings();
    return;
  }
  if (path === "/host/review") {
    app.innerHTML =
      title("Review field", draft.mode, draft.areaName) +
      '<form class="panel"><p>' +
      draft.zones.length +
      " objective zones · " +
      draft.minutes +
      " minute match</p>" +
      field(
        "Your display name",
        input(
          "name",
          "",
          "text",
          'maxlength="24" required autocomplete="nickname"',
        ),
      ) +
      '<button class="primary">Create private room</button></form>';
    submit(async () => {
      const s = await api("rooms", {
        name: $("#name").value,
        mode: draft.mode,
      });
      save("field", draft);
      await connect(s);
      go("/host/lobby");
    });
    return;
  }
  if (path === "/join") {
    const code =
      new URLSearchParams(location.hash.split("?")[1]).get("room") || "";
    app.innerHTML =
      title(
        "Join your crew",
        "Join a room",
        "Enter the code shared by your host.",
      ) +
      '<form class="panel">' +
      field(
        "Room code",
        input(
          "code",
          code,
          "text",
          'required maxlength="16" autocomplete="off" autocapitalize="characters"',
        ),
      ) +
      btn("preview", "Check room") +
      '<p id="roominfo"></p>' +
      field(
        "Your display name",
        input(
          "name",
          "",
          "text",
          'required maxlength="24" autocomplete="nickname"',
        ),
      ) +
      '<p>Your host uses your location during play. Your role determines what teammates and opponents see.</p><button class="primary">Join lobby</button></form>';
    const room = () => $("#code").value.replace(/[-\s]/g, "").toUpperCase();
    $("#preview").type = "button";
    const preview = async () => {
      const r = await api("rooms/" + room() + "/preview");
      $("#roominfo").textContent = r.mode + " · " + r.count + " players";
    };
    bind("preview", preview);
    if (code) preview().catch((e) => note(e.message));
    submit(async () => {
      if (ses) {
        if (ses.code === room()) {
          go("/lobby");
          return;
        }
        clearRoom();
      }
      const s = await api("rooms/" + room() + "/join", {
        name: $("#name").value,
      });
      draft = defaults(s.mode);
      await connect(s);
      go("/lobby");
    });
    return;
  }
  if (path.includes("lobby")) {
    if (game || viewState) {
      go(viewState?.outcome || game?.outcome ? "/results" : "/play");
      return;
    }
    lobby(ses.host);
    return;
  }
  if (path === "/play") {
    play();
    return;
  }
  if (path === "/host/game" && ses.host && game) {
    app.innerHTML =
      title("Host controls", game.c.mode) +
      '<section class="panel"><p id="transport">Checking peer connections…</p></section><section class="panel actions">' +
      btn("pause", game.paused ? "Resume match" : "Pause match", "primary") +
      btn("back", "Player map") +
      btn("end", "End match") +
      "</section>";
    showTransport();
    bind("pause", () => {
      game.paused = !game.paused;
      broadcast();
      render();
    });
    bind("back", () => go("/play"));
    bind("end", () => {
      if (confirm("Finish this match for everyone?")) {
        game.outcome = "Match ended by host";
        broadcast();
      }
    });
    return;
  }
  if (path === "/results" && (viewState || game)) {
    stopLocation();
    const v = viewState || snapshot(game, ses.id);
    app.innerHTML =
      title("Match results", v.outcome || "Match complete", v.mode) +
      '<section class="panel"><h2>Scoreboard</h2>' +
      v.players
        .sort((a, b) => b.score - a.score)
        .map(
          (p) =>
            '<div class="row"><b>' +
            safe(p.name) +
            "</b><span>" +
            p.score +
            " pts</span></div>",
        )
        .join("") +
      '</section><div class="actions">' +
      (ses.host ? btn("again", "Return to lobby", "primary") : "") +
      btn("exit", "Leave room") +
      "</div>";
    bind("again", () => {
      game = null;
      viewState = null;
      snapCache = {};
      sessionStorage.removeItem("match");
      link.sendControl({ kind: "phase", value: "lobby" });
      go("/host/lobby");
    });
    bind("exit", leaveRoom);
    return;
  }
  go("/");
}
function submit(fn) {
  $("form").onsubmit = async (e) => {
    e.preventDefault();
    const b = e.submitter;
    if (b) b.disabled = true;
    try {
      await fn();
    } catch (err) {
      note(err.message);
    } finally {
      if (b) b.disabled = false;
    }
  };
}
function fieldPage() {
  const kinds = modes[draft.mode].zones;
  if (!kinds.includes(editTool)) editTool = "boundary";
  app.innerHTML =
    title(
      draft.mode,
      "Set the field",
      "Tap the map to place boundary corners, then add the objectives for your game.",
    ) +
    '<div class="columns fieldgrid"><div id="map" class="map"></div><section class="panel">' +
    field("Map tool", select("tool", ["boundary", ...kinds], editTool)) +
    field(
      "Zone radius (meters)",
      input("radius", 25, "number", 'min="5" max="1000"'),
    ) +
    '<div class="actions">' +
    btn("loc", "Find me") +
    btn("undo", "Undo last") +
    "</div>" +
    field(
      "Search US parks",
      input("park", "", "search", 'placeholder="Park name"'),
    ) +
    btn("find", "Find parks") +
    '<div id="parks"></div><p id="summary"></p>' +
    btn("next", "Match settings", "primary") +
    "</section></div>";
  const paint = () => {
    save("field", draft);
    updateMap();
    $("#summary").textContent =
      (draft.boundary[0]?.length || 0) +
      " boundary points · " +
      draft.zones.length +
      " objectives";
  };
  $("#tool").onchange = (e) => (editTool = e.target.value);
  bind("loc", loc);
  bind("undo", () => {
    if (editTool === "boundary") {
      if (draft.areaName !== "Custom field") {
        draft.boundary = [];
        draft.areaName = "Custom field";
      } else draft.boundary[0]?.pop();
    } else draft.zones.pop();
    paint();
  });
  bind("find", async () => {
    const name = $("#park").value.trim();
    if (!name && !pos) throw Error("Enter a park name or enable location");
    parkList = await parks(name, pos);
    $("#parks").innerHTML =
      parkList
        .map(
          (p, i) =>
            '<button class="park" data-i="' +
            i +
            '">' +
            safe(p.attributes.NAME) +
            "</button>",
        )
        .join("") || "No parks found";
    document.querySelectorAll(".park").forEach(
      (b) =>
        (b.onclick = () => {
          const f = parkList[b.dataset.i];
          if (
            !f.geometry?.rings?.length ||
            JSON.stringify(f.geometry.rings).length > 250000
          ) {
            note("Choose a smaller park or draw its playable area.");
            return;
          }
          draft.boundary = f.geometry.rings;
          draft.areaName = f.attributes.NAME;
          board?.center(draft.boundary[0][0]);
          paint();
        }),
    );
  });
  mapHere("#map", (p) => {
    if (editTool === "boundary") {
      if (!draft.boundary.length) draft.boundary = [[]];
      draft.boundary[0].push(p);
      draft.areaName = "Custom field";
    } else {
      if (!inside(p, draft.boundary)) {
        note("Place the objective inside the field");
        return;
      }
      if (draft.zones.length >= 128) {
        note("The field already has 128 zones");
        return;
      }
      draft.zones.push({
        id: crypto.randomUUID(),
        kind: editTool,
        pos: p,
        radius: Math.min(1000, Math.max(5, Number($("#radius").value) || 25)),
      });
    }
    paint();
  });
  paint();
  bind("next", () => {
    if ((draft.boundary[0]?.length || 0) < 3)
      throw Error("Set a boundary with at least three corners");
    for (const k of kinds)
      if (!draft.zones.some((z) => z.kind === k))
        throw Error("Add a " + k + " zone");
    go("/host/settings");
  });
}
function settings() {
  const c = draft,
    roles = modes[c.mode].roles;
  app.innerHTML =
    title(c.mode, "Match settings") +
    '<form class="panel"><div class="fields">' +
    field(
      "End condition",
      select(
        "duration",
        c.mode === "Tag" ? ["Timed"] : ["Timed", "Objective only"],
        c.duration,
      ),
    ) +
    field(
      "Match minutes",
      input("minutes", c.minutes, "number", 'required min="5" max="1440"'),
    ) +
    (roles.length > 1
      ? field(
          "Tag distance (meters)",
          input("range", c.range, "number", 'required min="1" max="100"'),
        )
      : "") +
    (roles.length > 1 && c.mode !== "Capture the Flag"
      ? field(
          "Starting " + roles[0] + " count",
          input("initial", c.initial, "number", 'required min="1" max="127"'),
        )
      : "") +
    (c.mode === "Tag"
      ? field(
          "Swap immunity (seconds)",
          input("immunity", c.immunity, "number", 'required min="0" max="60"'),
        )
      : "") +
    (["Capture the Flag", "Cops and Robbers"].includes(c.mode)
      ? field(
          "Captures to win",
          input("quota", c.quota, "number", 'required min="1" max="100"'),
        ) +
        field(
          "Jail time (seconds)",
          input("jail", c.jail, "number", 'required min="5" max="3600"'),
        )
      : "") +
    (c.mode === "Race"
      ? field(
          "Checkpoint order",
          select("order", ["Sequential", "Any order"], c.order),
        )
      : "") +
    "</div><h2>Map visibility</h2>" +
    Object.entries(c.visibility)
      .map(([k, v], i) =>
        field(k.replace(">", " sees "), select("vis" + i, forms, v)),
      )
      .join("") +
    '<button class="primary">' +
    (ses ? "Save settings" : "Review game") +
    "</button></form>";
  submit(() => {
    for (const k of [
      "minutes",
      "initial",
      "range",
      "quota",
      "jail",
      "immunity",
    ])
      if ($("#" + k)) c[k] = Number($("#" + k).value);
    for (const k of ["order", "duration"])
      if ($("#" + k)) c[k] = $("#" + k).value;
    Object.keys(c.visibility).forEach(
      (k, i) => (c.visibility[k] = $("#vis" + i).value),
    );
    save("field", c);
    if (ses) {
      for (const p of roster)
        if (!p.host) link.send(p.id, { kind: "setup", c });
      go("/host/lobby");
    } else go("/host/review");
  });
}
window.addEventListener("hashchange", render);
if (ses) {
  freeze();
  api("rooms/" + ses.code + "/session")
    .then(async (s) => {
      await connect(s);
      if (game) {
        viewState = snapshot(game, ses.id);
        go(game.outcome ? "/results" : "/play");
      } else if (!location.hash || route() === "/") go("/lobby");
      else render();
    })
    .catch((e) => {
      clearRoom();
      go("/");
      note(e.message);
    });
} else render();
