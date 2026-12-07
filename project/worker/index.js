const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const randomCode = (n) =>
  Array.from(
    crypto.getRandomValues(new Uint8Array(n)),
    (b) => alphabet[b % 32],
  ).join("");
const json = (data, status = 200, headers = {}) =>
  Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...headers,
    },
  });
const fail = (message, status = 400) => json({ error: message }, status);
const digest = async (s) =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)),
    ),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
const lifetime = 26 * 3600000;
const grace = 90000;
function roomCookie(code, secret, protocol) {
  return (
    "fl_session=" +
    secret +
    "; Path=/api/rooms/" +
    code +
    "/; HttpOnly; SameSite=Strict; Max-Age=93600" +
    (protocol === "https:" ? "; Secure" : "")
  );
}
const modes = [
  "Race",
  "Tag",
  "Infection Tag",
  "Capture the Flag",
  "Mission",
  "Traitor",
  "Cops and Robbers",
];
async function body(req) {
  if (!req.headers.get("content-type")?.startsWith("application/json"))
    throw Error("Expected JSON");
  const reader = req.body?.getReader();
  if (!reader) throw Error("Missing body");
  let size = 0,
    chunks = [];
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 50000) {
      await reader.cancel();
      throw Error("Too large");
    }
    chunks.push(value);
  }
  return JSON.parse(await new Blob(chunks).text());
}
export async function iceSettings(token, request = fetch) {
  const stun = { urls: "stun:stun.cloudflare.com:3478" };
  if (!token) return { iceServers: [stun] };
  try {
    const response = await request("https://turnix.io/api/v1/credentials/ice", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ttl: 3600 }),
      signal: AbortSignal.timeout(5000),
    });
    if (response.ok) {
      const { iceServers } = await response.json();
      const relays = Array.isArray(iceServers)
        ? iceServers.flatMap((server) => {
            const urls = [server?.urls]
              .flat()
              .filter(
                (url) => typeof url === "string" && /^turns?:/i.test(url),
              );
            return urls.length &&
              typeof server.username === "string" &&
              typeof server.credential === "string"
              ? [
                  {
                    urls,
                    username: server.username,
                    credential: server.credential,
                  },
                ]
              : [];
          })
        : [];
      return { iceServers: [stun, ...relays] };
    }
  } catch {}
  return { iceServers: [stun] };
}
export default {
  async fetch(req, env) {
    const u = new URL(req.url),
      path = u.pathname;
    if (path === "/api/config" && req.method === "GET")
      return json({ arcgisKey: env.ARCGIS_BROWSER_KEY || "" });
    const socket = req.headers.get("Upgrade")?.toLowerCase() === "websocket";
    if (
      req.headers.get("Origin") !== u.origin ||
      !(req.method === "POST" || (req.method === "GET" && socket))
    )
      return fail("Request rejected", 403);
    const ip = req.headers.get("CF-Connecting-IP") || "local";
    const gate = path === "/api/rooms" ? env.ENTRY_LIMIT : env.ROOM_LIMIT;
    if (!(await gate.limit({ key: ip })).success)
      return fail("Too many requests. Try again shortly.", 429);
    const create = path === "/api/rooms" && req.method === "POST";
    const match = path.match(
      /^\/api\/rooms\/([A-HJ-NP-Z2-9]{12})\/(join|preview|socket|ice|session|leave)$/,
    );
    if (!create && !match) return fail("Room unavailable", 404);
    const code = create ? randomCode(12) : match[1],
      action = create ? "create" : match[2];
    if (socket !== (action === "socket")) return fail("Invalid request");
    const result = await env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(
      new Request(u.origin + "/" + action + "?room=" + code, req),
    );
    if (action !== "ice" || !result.ok) return result;
    return json(
      await iceSettings(env.TURN_KEYS_API_TOKEN || env.TURNIX_API_TOKEN),
    );
  },
};
export class Room {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }
  clients() {
    return this.ctx.getWebSockets();
  }
  emit(data, clients = this.clients()) {
    const payload = JSON.stringify(data);
    for (const s of clients) {
      try {
        s.send(payload);
      } catch {}
    }
  }
  async save(r) {
    await this.ctx.storage.put("room", r);
    await this.ctx.storage.setAlarm(Math.min(r.expires, r.until || Infinity));
  }
  async fetch(req) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const u = new URL(req.url),
        a = u.pathname.slice(1),
        code = u.searchParams.get("room");
      let r = await this.ctx.storage.get("room");
      if (
        r &&
        (r.expires <= Date.now() || (r.until && r.until <= Date.now()))
      ) {
        await this.drop();
        r = null;
      }
      if (a !== "create" && !r) return fail("Room unavailable", 404);
      let input = {};
      if (["create", "join"].includes(a))
        try {
          input = await body(req);
        } catch {
          return fail("Invalid request");
        }
      if (a === "preview")
        return json({ mode: r.mode, count: r.members.length, phase: r.phase });
      if (a === "create" || a === "join") {
        if (a === "join" && r.until)
          return fail("Host reconnecting. Try again shortly.", 409);
        if (a === "create" && r) return fail("Try again", 409);
        if (
          typeof input?.name !== "string" ||
          !input.name.trim() ||
          input.name.trim().length > 24
        )
          return fail("Enter a name of 1–24 characters");
        if (a === "create") {
          if (!modes.includes(input.mode)) return fail("Choose a game");
          r = {
            mode: input.mode,
            phase: "lobby",
            members: [],
            expires: Date.now() + lifetime,
            until: Date.now() + grace,
          };
        } else if (r.phase !== "lobby" || r.members.length >= 128)
          return fail("Room is full or has started", 409);
        const secret = randomCode(48),
          m = {
            id: crypto.randomUUID(),
            name: input.name.trim(),
            hash: await digest(secret),
            host: a === "create",
            ready: a === "create",
          };
        r.members.push(m);
        await this.save(r);
        this.roster(r);
        return json({ code, id: m.id, host: m.host, mode: r.mode }, 200, {
          "Set-Cookie": roomCookie(code, secret, u.protocol),
        });
      }
      const token = req.headers
        .get("Cookie")
        ?.match(/(?:^|;\s*)fl_session=([A-Z2-9]{48})(?:;|$)/)?.[1];
      const hash = token ? await digest(token) : "",
        m = r.members.find(
          (p) =>
            p.hash === hash ||
            (a === "session" &&
              p.host &&
              p.resumeUntil > Date.now() &&
              p.resumeHash === hash),
        );
      if (!m) return fail("Join this room again", 403);
      if (a === "leave") {
        if (m.host) await this.drop();
        else {
          r.members = r.members.filter((p) => p.id !== m.id);
          await this.save(r);
          for (const ws of this.ctx.getWebSockets(m.id))
            ws.close(4003, "Left the room");
          this.roster(r);
        }
        return json({ left: true }, 200, {
          "Set-Cookie":
            "fl_session=; Max-Age=0; HttpOnly; SameSite=Strict; Path=/api/rooms/" +
            code +
            "/",
        });
      }
      if (a === "session") {
        const identity = { id: m.id, host: m.host, mode: r.mode, code };
        if (!m.host) return json(identity);
        const next = randomCode(48);
        m.resumeHash = m.hash;
        m.resumeUntil = Date.now() + 15000;
        m.hash = await digest(next);
        await this.save(r);
        return json(identity, 200, {
          "Set-Cookie": roomCookie(code, next, u.protocol),
        });
      }
      if (a === "ice") {
        if (m.lastIce && Date.now() - m.lastIce < 15000)
          return fail("Try again shortly", 429);
        m.lastIce = Date.now();
        await this.save(r);
        return json({ authorized: true });
      }
      const old = this.ctx.getWebSockets(m.id);
      const pair = new WebSocketPair(),
        s = pair[1];
      this.ctx.acceptWebSocket(s, [m.id]);
      s.serializeAttachment({
        id: m.id,
        host: m.host,
        start: Date.now(),
        count: 0,
      });
      for (const prev of old) prev.close(1000, "Reconnected");
      if (m.host) {
        r.until = 0;
        await this.save(r);
      }
      this.roster(r);
      return new Response(null, { status: 101, webSocket: pair[0] });
    });
  }
  roster(r) {
    const ids = new Set(
      this.clients()
        .filter((s) => s.readyState === 1)
        .map((s) => s.deserializeAttachment().id),
    );
    this.emit({
      kind: "roster",
      phase: r.phase,
      until: r.until,
      members: r.members.map(({ id, name, host, ready }) => ({
        id,
        name,
        host,
        ready,
        online: ids.has(id),
      })),
    });
  }
  async webSocketMessage(s, raw) {
    if (typeof raw !== "string" || raw.length > 24000) {
      s.close(1009, "Message too large");
      return;
    }
    const at = s.deserializeAttachment();
    if (Date.now() - at.start > 10000) {
      at.start = Date.now();
      at.count = 0;
    }
    at.count++;
    s.serializeAttachment(at);
    if (at.count > (at.host ? 5000 : 120)) {
      s.close(1008, "Rate limit");
      return;
    }
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    const r = await this.ctx.storage.get("room");
    if (!r) return;
    const m = r.members.find((p) => p.id === at.id);
    if (!m) return;
    if (m.host && !at.host) {
      at.host = true;
      s.serializeAttachment(at);
    }
    if (msg.kind === "signal") {
      const to = r.members.find((p) => p.id === msg.to);
      if (!to || to.host === m.host) return;
      const d = msg.description,
        c = msg.candidate;
      if (
        d &&
        d.type === (m.host ? "offer" : "answer") &&
        typeof d.sdp === "string"
      )
        this.emit(
          {
            kind: "signal",
            from: m.id,
            description: { type: d.type, sdp: d.sdp },
          },
          this.ctx.getWebSockets(to.id),
        );
      else if (
        c &&
        typeof c.candidate === "string" &&
        c.candidate.length < 2048
      )
        this.emit(
          {
            kind: "signal",
            from: m.id,
            candidate: {
              candidate: c.candidate,
              sdpMid: c.sdpMid,
              sdpMLineIndex: c.sdpMLineIndex,
            },
          },
          this.ctx.getWebSockets(to.id),
        );
      return;
    }
    if (
      msg.kind === "ready" &&
      r.phase === "lobby" &&
      typeof msg.value === "boolean" &&
      m.ready !== msg.value
    ) {
      if (m.readyAt && Date.now() - m.readyAt < 750) return;
      m.ready = msg.value;
      m.readyAt = Date.now();
    } else if (
      m.host &&
      msg.kind === "phase" &&
      ["lobby", "play", "results"].includes(msg.value)
    )
      r.phase = msg.value;
    else if (m.host && msg.kind === "kick" && msg.id !== m.id) {
      r.members = r.members.filter((p) => p.id !== msg.id);
      for (const ws of this.ctx.getWebSockets(msg.id))
        ws.close(4003, "Removed by host");
    } else return;
    await this.save(r);
    this.roster(r);
  }
  async webSocketClose(s) {
    const id = s.deserializeAttachment()?.id,
      r = await this.ctx.storage.get("room");
    if (!r) return;
    if (
      this.ctx.getWebSockets(id).some((ws) => ws !== s && ws.readyState === 1)
    )
      return;
    if (r.members.find((p) => p.id === id)?.host) {
      r.until = Date.now() + grace;
      await this.save(r);
    }
    this.roster(r);
  }
  async webSocketError(s) {
    await this.webSocketClose(s);
  }
  async drop() {
    for (const s of this.clients()) s.close(4004, "Room expired");
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }
  async alarm() {
    const r = await this.ctx.storage.get("room");
    if (!r || r.expires <= Date.now() || (r.until && r.until <= Date.now()))
      await this.drop();
    else await this.save(r);
  }
}
