export async function api(path, data = {}) {
  const res = await fetch("/api/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await res.json();
  if (!res.ok) {
    const error = Error(result.error || "Could not connect");
    error.status = res.status;
    throw error;
  }
  return result;
}
export class MatchLink {
  constructor(session, handlers) {
    Object.assign(this, session, handlers);
    this.peers = new Map();
    this.roster = [];
    this.attempt = 0;
  }
  async refreshIce() {
    const key = "relay:" + this.id;
    let cached;
    try {
      cached = JSON.parse(sessionStorage.getItem(key));
    } catch {}
    if (cached?.until > Date.now() + 60000) {
      this.ice = cached.settings;
      return;
    }
    try {
      this.ice = await api("rooms/" + this.code + "/ice");
      if (
        this.ice.iceServers.some((s) =>
          [s.urls].flat().some((u) => /^turns?:/.test(u)),
        )
      ) {
        try {
          sessionStorage.setItem(
            key,
            JSON.stringify({
              until: Date.now() + 50 * 60000,
              settings: this.ice,
            }),
          );
        } catch {}
      }
    } catch {
      this.ice = { iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }] };
    }
    for (const { pc } of this.peers.values()) {
      try {
        pc.setConfiguration(this.ice);
      } catch {}
    }
  }
  async open() {
    await this.refreshIce();
    if (this.closed) return;
    this.iceTimer = setInterval(() => this.refreshIce(), 50 * 60000);
    this.connect();
    this.retry = setInterval(() => this.reconcile(), 3000);
  }
  connect() {
    if (this.closed) return;
    const url = new URL("/api/rooms/" + this.code + "/socket", location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = (this.ws = new WebSocket(url));
    ws.onopen = () => {
      this.attempt = 0;
      this.status("Connected");
    };
    ws.onmessage = (e) => {
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      if (msg.kind === "roster") {
        this.roster = msg.members;
        this.hostId = msg.members.find((p) => p.host)?.id;
        this.onRoster(msg);
        this.reconcile();
      }
      if (msg.kind === "signal")
        this.signal(msg).catch(() => this.remove(msg.from));
    };
    ws.onclose = (e) => {
      if (this.closed) return;
      this.status("Reconnecting");
      this.lost();
      for (const k of this.peers.keys()) this.remove(k);
      if ([4003, 4004].includes(e.code)) {
        this.closed = true;
        clearInterval(this.retry);
        clearInterval(this.iceTimer);
        this.ended(e.reason);
        return;
      }
      this.timer = setTimeout(
        async () => {
          try {
            await api("rooms/" + this.code + "/session");
            this.connect();
          } catch (err) {
            if ([401, 403, 404, 410].includes(err.status)) {
              this.ended(err.message);
              this.close();
            } else this.connect();
          }
        },
        Math.min(8000, 800 * 2 ** this.attempt++),
      );
    };
  }
  sendControl(msg) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(msg));
  }
  reconcile() {
    if (this.ws?.readyState !== 1) return;
    for (const [id, v] of this.peers)
      if (
        !this.roster.some((p) => p.id === id && p.online) ||
        v.pc.connectionState === "failed" ||
        (v.ch?.readyState !== "open" && Date.now() - v.since > 20000)
      )
        this.remove(id);
    if (this.host)
      for (const p of this.roster)
        if (!p.host && p.online && !this.peers.has(p.id))
          this.offer(p.id).catch(() => this.remove(p.id));
  }
  make(id) {
    const pc = new RTCPeerConnection(this.ice),
      v = { pc, since: Date.now(), pending: [] };
    this.peers.set(id, v);
    pc.onconnectionstatechange = () => this.peerState?.(id, this.peerStatus(id));
    pc.oniceconnectionstatechange = () =>
      this.peerState?.(id, this.peerStatus(id));
    pc.onicecandidate = (e) => {
      if (e.candidate)
        this.sendControl({
          kind: "signal",
          to: id,
          candidate: e.candidate.toJSON(),
        });
    };
    pc.ondatachannel = (e) => this.attach(id, v, e.channel);
    return v;
  }
  attach(id, v, ch) {
    v.ch = ch;
    ch.onopen = () => {
      this.peerState?.(id, this.peerStatus(id));
      this.connected(id);
    };
    ch.onmessage = (e) => {
      if (
        typeof e.data !== "string" ||
        e.data.length > (this.host ? 2000 : 500000)
      )
        return;
      const t = Date.now();
      if (!v.window || t - v.window > 1000) {
        v.window = t;
        v.count = 0;
      }
      if (++v.count > (this.host ? 40 : 240)) return;
      try {
        const msg = JSON.parse(e.data);
        if (!this.host && msg.kind === "fieldPart") {
          if (
            !Number.isInteger(msg.index) ||
            !Number.isInteger(msg.total) ||
            msg.total < 1 ||
            msg.total > 100 ||
            typeof msg.text !== "string" ||
            msg.text.length > 8000
          )
            return;
          if (msg.index === 0) v.parts = [];
          if (v.parts?.length !== msg.index) return;
          v.parts.push(msg.text);
          if (v.parts.length === msg.total) {
            const data = JSON.parse(v.parts.join(""));
            v.parts = null;
            this.message(id, data);
          }
        } else this.message(id, msg);
      } catch {}
    };
    ch.onclose = () => {
      if (this.peers.get(id) === v) {
        this.peerState?.(id, this.peerStatus(id));
        this.remove(id);
        this.peerLost(id);
      }
    };
  }
  async offer(id) {
    const v = this.make(id);
    this.attach(id, v, v.pc.createDataChannel("fieldline"));
    await v.pc.setLocalDescription(await v.pc.createOffer());
    this.sendControl({
      kind: "signal",
      to: id,
      description: v.pc.localDescription,
    });
  }
  async signal(msg) {
    const id = msg.from;
    let v = this.peers.get(id);
    if (
      !this.host &&
      msg.description?.type === "offer" &&
      v?.pc.remoteDescription
    ) {
      this.remove(id);
      v = null;
    }
    if (!v) v = this.make(id);
    const pc = v.pc;
    if (msg.description) {
      await pc.setRemoteDescription(msg.description);
      for (const c of v.pending) await pc.addIceCandidate(c);
      v.pending = [];
      if (!this.host) {
        await pc.setLocalDescription(await pc.createAnswer());
        this.sendControl({
          kind: "signal",
          to: id,
          description: pc.localDescription,
        });
      }
    } else if (msg.candidate) {
      if (pc.remoteDescription) await pc.addIceCandidate(msg.candidate);
      else if (v.pending.length < 64) v.pending.push(msg.candidate);
    }
  }
  send(id, data) {
    const ch = this.peers.get(id)?.ch;
    if (ch?.readyState !== "open" || ch.bufferedAmount >= 256000) return false;
    const raw = JSON.stringify(data);
    if (raw.length <= 12000) {
      ch.send(raw);
      return true;
    }
    if (!this.host || raw.length > 800000) return false;
    const total = Math.ceil(raw.length / 8000);
    for (let index = 0; index < total; index++)
      ch.send(
        JSON.stringify({
          kind: "fieldPart",
          index,
          total,
          text: raw.slice(index * 8000, (index + 1) * 8000),
        }),
      );
    return true;
  }
  async usage() {
    const totals = { direct: 0, relay: 0, unknown: 0, upload: 0, download: 0 };
    await Promise.all(
      [...this.peers.values()].map(async ({ pc }) => {
        try {
          const stats = await pc.getStats();
          const reports = [...stats.values()];
          const transport = reports.find(
            (r) => r.type === "transport" && r.selectedCandidatePairId,
          );
          const pair =
            stats.get(transport?.selectedCandidatePairId) ||
            reports.find(
              (r) =>
                r.type === "candidate-pair" &&
                r.nominated &&
                r.state === "succeeded",
            );
          if (!pair) {
            totals.unknown++;
            return;
          }
          const relay = [pair.localCandidateId, pair.remoteCandidateId].some(
            (id) => stats.get(id)?.candidateType === "relay",
          );
          totals[relay ? "relay" : "direct"]++;
          totals.upload += pair.bytesSent || 0;
          totals.download += pair.bytesReceived || 0;
        } catch {
          totals.unknown++;
        }
      }),
    );
    return totals;
  }
  peerStatus(id) {
    const v = this.peers.get(id);
    if (!v) return null;
    return {
      channel: v.ch?.readyState || "connecting",
      connection: v.pc.connectionState || "new",
      ice: v.pc.iceConnectionState || "new",
    };
  }
  remove(id) {
    const v = this.peers.get(id);
    if (!v) return;
    this.peers.delete(id);
    v?.pc.close();
    this.peerState?.(id, null);
  }
  close() {
    try {
      sessionStorage.removeItem("relay:" + this.id);
    } catch {}
    this.closed = true;
    clearInterval(this.iceTimer);
    clearInterval(this.retry);
    clearTimeout(this.timer);
    this.ws?.close();
    for (const id of this.peers.keys()) this.remove(id);
  }
}
