export const modes = {
  Race: {
    icon: "↗",
    text: "Find every checkpoint and finish the course first.",
    roles: ["Runner"],
    zones: ["Checkpoint"],
  },
  Tag: {
    icon: "⇄",
    text: "Pass the tag and spend the least time as It.",
    roles: ["Tagger", "Runner"],
    zones: [],
  },
  "Infection Tag": {
    icon: "✳",
    text: "Grow the infected team or survive until time runs out.",
    roles: ["Infected", "Survivor"],
    zones: [],
  },
  "Capture the Flag": {
    icon: "⚑",
    text: "Bring their flag home. Defend your own territory.",
    roles: ["Amber", "Teal"],
    zones: [
      "Amber territory",
      "Teal territory",
      "Amber flag",
      "Teal flag",
      "Amber jail",
      "Teal jail",
    ],
  },
  Mission: {
    icon: "◎",
    text: "Reach the mission sites before the seekers find your team.",
    roles: ["Seeker", "Hider"],
    zones: ["Mission site"],
  },
  Traitor: {
    icon: "◐",
    text: "Complete tasks, compare stories and vote out the traitors.",
    roles: ["Traitor", "Civilian"],
    zones: ["Task site"],
  },
  "Cops and Robbers": {
    icon: "◇",
    text: "Carry loot from the vault to the drop. Keep your crew free.",
    roles: ["Cop", "Robber"],
    zones: ["Vault", "Drop", "Jail"],
  },
};
export const forms = ["Exact", "Heatmap", "Direction", "Hidden"];
export function objective(v) {
  const p = v.me;
  if (p.state === "Captured")
    return "Walk to your jail and check in to start your release timer.";
  if (p.state === "Jailed")
    return (
      "In jail · " +
      Math.max(0, Math.ceil(p.release - v.elapsed)) +
      " seconds until release"
    );
  if (!alive(p))
    return "You are out of this round. Follow the match until results.";
  if (v.mode === "Tag")
    return p.role === "Tagger"
      ? "Get within tag range, choose a runner, and tap Tag player."
      : "Stay clear of the taggers. Each second as a runner earns a point.";
  if (v.mode === "Infection Tag")
    return p.role === "Infected"
      ? "Tag nearby survivors to bring them onto your team."
      : "Stay uninfected until the clock runs out.";
  if (v.mode === "Race")
    return (
      "Visit the checkpoints and tap Check in at each one. " +
      p.visited.length +
      " of " +
      v.zones.length +
      " completed."
    );
  if (v.mode === "Capture the Flag")
    return p.carry
      ? "Return to your territory and check in to score."
      : "Check in at the opposing flag. Tag opponents outside their territory.";
  if (v.mode === "Cops and Robbers")
    return p.role === "Cop"
      ? "Guard the vault. Tag nearby robbers to send them to jail."
      : p.carry
        ? "Check in at a drop zone to deliver your loot."
        : "Check in at a vault to take loot, or at the jail to free your crew.";
  if (v.restricted)
    return "Leave the mission site. Your radar and tagging resume outside the site.";
  if (v.mode === "Mission")
    return p.role === "Hider"
      ? "Check in at mission sites with your team."
      : "Find and tag all hiders. Stay outside mission sites.";
  return p.role === "Traitor"
    ? "Eliminate nearby civilians and survive the vote."
    : "Check in at task sites or vote out the traitors.";
}
export function defaults(mode) {
  const roles = modes[mode].roles,
    visibility = {};
  for (const a of roles)
    for (const b of roles)
      visibility[a + ">" + b] =
        mode === "Traitor"
          ? "Hidden"
          : mode === "Infection Tag" && a === "Infected" && b === "Survivor"
            ? "Heatmap"
            : "Exact";
  return {
    mode,
    minutes: 15,
    range: 15,
    immunity: 10,
    jail: 45,
    quota: 3,
    order: "Sequential",
    duration: "Timed",
    tag: "Manual",
    initial: 1,
    visibility,
    boundary: [],
    zones: [],
    areaName: "Custom field",
  };
}
export const dist = (a, b) =>
  Math.hypot(
    (a[0] - b[0]) * 111195 * Math.cos(((a[1] + b[1]) * Math.PI) / 360),
    (a[1] - b[1]) * 111195,
  );
export function inside(p, rings) {
  if (!p) return false;
  let result = false;
  for (const ring of rings)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [x, y] = ring[i],
        [u, v] = ring[j];
      if (y > p[1] !== v > p[1] && p[0] < ((u - x) * (p[1] - y)) / (v - y) + x)
        result = !result;
    }
  return result;
}
export function startGame(c, members) {
  const ids = members.map((m) => m.id);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  const roles = modes[c.mode].roles,
    players = {};
  ids.forEach((id, i) => {
    let index = i < Math.min(ids.length - 1, c.initial) ? 0 : 1;
    if (c.mode === "Capture the Flag") index = i % 2;
    players[id] = {
      id,
      name: members.find((m) => m.id === id).name,
      role: roles[index] || roles[0],
      score: 0,
      visited: [],
      pos: null,
      state: "Active",
      carry: null,
      immune: 0,
      release: 0,
      last: 0,
    };
  });
  return {
    c,
    players,
    elapsed: 0,
    paused: false,
    outcome: "",
    meeting: null,
    teamScore: {},
    events: [],
    epoch: crypto.randomUUID(),
  };
}
const list = (g) => Object.values(g.players),
  alive = (p) => p.state === "Active",
  zoneAt = (p, z) => p.pos && dist(p.pos, z.pos) <= z.radius;
function record(g, t) {
  g.events.push(t);
  if (g.events.length > 16) g.events.shift();
}
function finishChecks(g) {
  const p = list(g),
    m = g.c.mode;
  if (m === "Infection Tag" && p.every((x) => x.role === "Infected"))
    g.outcome = "Infected win";
  if (m === "Mission" && !p.some((x) => x.role === "Hider" && alive(x)))
    g.outcome = "Seekers win";
  if (m === "Traitor") {
    const t = p.filter((x) => alive(x) && x.role === "Traitor").length,
      c = p.filter((x) => alive(x) && x.role === "Civilian").length;
    if (!t) g.outcome = "Civilians win";
    else if (t > c) g.outcome = "Traitors win";
  }
  if (
    m === "Cops and Robbers" &&
    p.filter((x) => x.role === "Robber").every((x) => x.state === "Jailed")
  )
    g.outcome = "Cops win";
}
export function tick(g, seconds) {
  if (g.paused || g.outcome) return;
  g.elapsed += seconds;
  if (g.meeting && g.elapsed >= g.ballotEnd) closeBallot(g);
  for (const p of list(g)) {
    if (p.state === "Jailed" && p.release <= g.elapsed) {
      p.state = "Active";
      p.immune = g.elapsed + g.c.immunity;
    }
    if (g.c.mode === "Tag" && p.role === "Runner") p.score += seconds;
  }
  if (g.c.duration === "Timed" && g.elapsed >= g.c.minutes * 60) {
    const m = g.c.mode;
    if (m === "Infection Tag") g.outcome = "Survivors win";
    else if (m === "Cops and Robbers") g.outcome = "Cops win";
    else if (m === "Mission") g.outcome = "Seekers win";
    else if (m === "Traitor") g.outcome = "Civilians win";
    else {
      const teams = m === "Capture the Flag",
        rows = teams
          ? modes[m].roles.map((role) => ({
              name: role,
              score: g.teamScore[role] || 0,
            }))
          : list(g);
      const top = Math.max(...rows.map((p) => Math.floor(p.score))),
        winners = rows.filter((p) => Math.floor(p.score) === top);
      g.outcome = winners.length === 1 ? winners[0].name + " wins" : "Draw";
    }
  }
}
function closeBallot(g) {
  const votes = {};
  for (const id of Object.values(g.meeting)) votes[id] = (votes[id] || 0) + 1;
  const top = Math.max(...Object.values(votes)),
    leaders = Object.keys(votes).filter((id) => votes[id] === top);
  if (leaders.length === 1) {
    g.players[leaders[0]].state = "Eliminated";
    record(g, g.players[leaders[0]].name + " was voted out");
  } else record(g, "No majority. Everyone stays.");
  g.meeting = null;
  finishChecks(g);
}
export function action(g, id, a) {
  const p = g.players[id],
    c = g.c,
    m = c.mode,
    now = g.elapsed;
  if (!p || !a || g.paused || g.outcome) return;
  if (a.type === "position") {
    if (
      !Array.isArray(a.pos) ||
      a.pos.length !== 2 ||
      !a.pos.every(Number.isFinite) ||
      Math.abs(a.pos[0]) > 180 ||
      Math.abs(a.pos[1]) > 90
    )
      return;
    p.pos = a.pos;
    p.last = Date.now();
    return;
  }
  if (g.meeting) {
    if (
      a.type === "vote" &&
      alive(p) &&
      alive(g.players[a.target] || {}) &&
      !Object.hasOwn(g.meeting, id)
    ) {
      g.meeting[id] = a.target;
      if (Object.keys(g.meeting).length >= list(g).filter(alive).length)
        closeBallot(g);
    }
    return;
  }
  if (!p.pos || Date.now() - p.last > 30000 || !inside(p.pos, c.boundary))
    return;
  const near = c.zones.filter((z) => zoneAt(p, z)),
    has = (k) => near.find((z) => z.kind === k);
  if (a.type === "check") {
    if (p.state === "Captured" && (has("Jail") || has(p.role + " jail"))) {
      p.state = "Jailed";
      p.release = now + c.jail;
      finishChecks(g);
      return;
    }
    if (!alive(p)) return;
    if (
      m === "Race" ||
      (m === "Mission" && p.role === "Hider") ||
      (m === "Traitor" && p.role === "Civilian")
    ) {
      const k = modes[m].zones[0],
        all = c.zones.filter((z) => z.kind === k),
        hits = near.filter((z) => z.kind === k && !p.visited.includes(z.id));
      for (const z of hits) {
        if (
          m === "Race" &&
          c.order === "Sequential" &&
          all[p.visited.length]?.id !== z.id
        )
          continue;
        p.visited.push(z.id);
        p.score++;
      }
      if (m === "Race" && p.visited.length === all.length)
        g.outcome = p.name + " wins";
      if (
        m === "Mission" &&
        all.every((z) =>
          list(g).some((x) => x.role === "Hider" && x.visited.includes(z.id)),
        )
      )
        g.outcome = "Hiders win";
      if (
        m === "Traitor" &&
        list(g)
          .filter((x) => x.role === "Civilian" && alive(x))
          .every((x) => x.visited.length === all.length)
      )
        g.outcome = "Civilians win";
    }
    if (
      m === "Capture the Flag" ||
      (m === "Cops and Robbers" && p.role === "Robber")
    ) {
      const flag =
          m === "Capture the Flag"
            ? p.role === "Amber"
              ? "Teal flag"
              : "Amber flag"
            : "Vault",
        drop = m === "Capture the Flag" ? p.role + " territory" : "Drop";
      if (p.carry && has(drop)) {
        p.carry = null;
        p.score++;
        g.teamScore[p.role] = (g.teamScore[p.role] || 0) + 1;
        record(g, p.name + " scored");
        if (g.teamScore[p.role] >= c.quota) g.outcome = p.role + " team wins";
      } else if (
        !p.carry &&
        has(flag) &&
        !list(g).some((x) => x.carry === has(flag).id)
      )
        p.carry = has(flag).id;
      if (m === "Cops and Robbers" && has("Jail"))
        for (const x of list(g))
          if (x.state === "Jailed") {
            x.state = "Active";
            x.immune = now + c.immunity;
          }
    }
    return;
  }
  if (!alive(p)) return;
  if (m === "Traitor" && a.type === "meeting" && now >= (g.nextMeeting || 0)) {
    g.meeting = {};
    g.ballotEnd = now + 45;
    g.nextMeeting = now + 60;
    return;
  }
  const q = g.players[a.target];
  if (
    a.type !== "tag" ||
    !q ||
    !alive(q) ||
    q.role === p.role ||
    !q.pos ||
    Date.now() - q.last > 30000 ||
    q.immune > now ||
    dist(p.pos, q.pos) > c.range ||
    !inside(q.pos, c.boundary)
  )
    return;
  if (m === "Tag" && p.role === "Tagger") {
    p.role = "Runner";
    q.role = "Tagger";
    p.immune = now + c.immunity;
  } else if (m === "Infection Tag" && p.role === "Infected")
    q.role = "Infected";
  else if (
    m === "Mission" &&
    p.role === "Seeker" &&
    !c.zones.some((z) => zoneAt(p, z) || zoneAt(q, z))
  )
    q.state = "Found";
  else if (m === "Traitor" && p.role === "Traitor" && now >= (p.nextTag || 0)) {
    q.state = "Eliminated";
    p.nextTag = now + 30;
  } else if (
    (m === "Cops and Robbers" && p.role === "Cop") ||
    (m === "Capture the Flag" &&
      !c.zones.some((z) => z.kind === q.role + " territory" && zoneAt(q, z)))
  ) {
    q.state = "Captured";
    q.carry = null;
  } else return;
  finishChecks(g);
}
export function snapshot(g, id, previous = {}, force = false) {
  const p = g.players[id],
    c = g.c,
    all = list(g),
    marks = {},
    now = Date.now(),
    size = all.length;
  const restricted =
    c.mode === "Mission" &&
    p.role === "Seeker" &&
    c.zones.some((z) => zoneAt(p, z));
  for (const q of restricted ? [] : all) {
    const level = c.visibility[p.role + ">" + q.role] || "Hidden";
    if (q.id === id || !q.pos || now - q.last > 30000 || level === "Hidden")
      continue;
    const interval =
      level === "Direction"
        ? 5500
        : size >= 64
          ? 5500
          : level === "Heatmap" || size >= 24
            ? 3000
            : 1000;
    const old = previous[q.id];
    if (!force && old?.level === level && now - old.at < interval) {
      marks[q.id] = old;
      continue;
    }
    const mark = { level, at: now };
    if (level === "Exact") {
      mark.pos = q.pos;
      mark.name = q.name;
    }
    if (level === "Heatmap")
      mark.pos = q.pos.map((n) => Math.round(n * 1000) / 1000);
    if (level === "Direction" && p.pos) {
      const dx = (q.pos[0] - p.pos[0]) * Math.cos((p.pos[1] * Math.PI) / 180),
        dy = q.pos[1] - p.pos[1];
      mark.bearing = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][
        (Math.round((Math.atan2(dx, dy) * 4) / Math.PI) + 8) % 8
      ];
    }
    marks[q.id] = mark;
  }
  return {
    restricted,
    mode: c.mode,
    epoch: g.epoch,
    me: { ...p },
    marks,
    elapsed: g.elapsed,
    minutes: c.minutes,
    duration: c.duration,
    paused: g.paused,
    outcome: g.outcome,
    meeting: !!g.meeting,
    voted: !!g.meeting?.[id],
    zones: c.zones,
    boundary: c.boundary,
    teamScore: g.teamScore,
    events: g.events,
    players: all.map((q) => ({
      id: q.id,
      name: q.name,
      state: q.state,
      score: Math.floor(q.score),
    })),
  };
}
