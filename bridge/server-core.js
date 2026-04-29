const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const path = require("path");

const TERMINAL_STATUSES = new Set(["blocked", "done", "failed"]);
const VALID_STATUSES = new Set(["queued", "running", "generating", "processing", "importing", "blocked", "done", "failed"]);
const STATUS_PROGRESS = {
  queued: 5,
  running: 10,
  generating: 35,
  processing: 70,
  importing: 90,
  blocked: 100,
  done: 100,
  failed: 100
};

function nowIso() {
  return new Date().toISOString();
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function readJsonFile(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function writeJsonFile(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function makeJobId() {
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  return `job-${stamp}-${crypto.randomBytes(4).toString("hex")}`;
}

function normalizeJobRequest(input = {}) {
  const canvas = input.canvas || {};
  const importConfig = input.import || {};
  const frames = Math.max(1, Math.floor(Number(input.frames || 5)));
  const durationMs = Math.max(1, Math.floor(Number(input.durationMs || 100)));
  const width = Math.max(1, Math.floor(Number(canvas.width || 64)));
  const height = Math.max(1, Math.floor(Number(canvas.height || 64)));

  if (!input.prompt || String(input.prompt).trim() === "") {
    throw new Error("missing_prompt");
  }

  return {
    prompt: String(input.prompt).trim(),
    assetType: String(input.assetType || "creature"),
    action: String(input.action || "idle"),
    view: String(input.view || "3/4"),
    frames,
    durationMs,
    canvas: { width, height },
    palette: Array.isArray(input.palette) ? input.palette.slice(0, 256) : [],
    selection: input.selection || null,
    active: input.active || null,
    import: {
      mode: String(importConfig.mode || "new_layer_animation"),
      layerName: String(importConfig.layerName || "AI Generated")
    }
  };
}

function validateArtifacts(input = {}) {
  if (!Array.isArray(input.frames) || input.frames.length === 0) {
    throw new Error("missing_artifact_frames");
  }

  return {
    frames: input.frames.map(String),
    sheet: input.sheet ? String(input.sheet) : null,
    gif: input.gif ? String(input.gif) : null,
    durationMs: Math.max(1, Math.floor(Number(input.durationMs || 100))),
    tagName: String(input.tagName || "AI animation"),
    width: Math.max(1, Math.floor(Number(input.width || 64))),
    height: Math.max(1, Math.floor(Number(input.height || 64))),
    layerName: input.layerName ? String(input.layerName) : undefined
  };
}

function normalizeProgress(value, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return fallback;
  }
  return Math.max(0, Math.min(100, Math.floor(number)));
}

function makeEvent(status, phase, message, progress, level = "info") {
  return {
    at: nowIso(),
    level,
    status,
    phase,
    message,
    progress
  };
}

class JobStore {
  constructor(jobsDir) {
    this.jobsDir = jobsDir;
    ensureDir(this.jobsDir);
  }

  jobDir(id) {
    return path.join(this.jobsDir, id);
  }

  jobFile(id) {
    return path.join(this.jobDir(id), "job.json");
  }

  requestFile(id) {
    return path.join(this.jobDir(id), "request.json");
  }

  artifactsFile(id) {
    return path.join(this.jobDir(id), "artifacts.json");
  }

  create(request, source = "http") {
    const normalized = normalizeJobRequest(request);
    const id = makeJobId();
    const createdAt = nowIso();
    const job = {
      id,
      status: "queued",
      phase: "queued",
      message: "Waiting for Codex pipeline",
      progress: STATUS_PROGRESS.queued,
      events: [
        makeEvent("queued", "queued", "Waiting for Codex pipeline", STATUS_PROGRESS.queued)
      ],
      source,
      createdAt,
      updatedAt: createdAt,
      request: normalized,
      artifacts: null,
      error: null
    };

    ensureDir(this.jobDir(id));
    ensureDir(path.join(this.jobDir(id), "frames"));
    writeJsonFile(this.requestFile(id), normalized);
    this.save(job);
    return job;
  }

  save(job) {
    job.updatedAt = nowIso();
    writeJsonFile(this.jobFile(job.id), job);
    return job;
  }

  get(id) {
    const file = this.jobFile(id);
    if (!fs.existsSync(file)) {
      return null;
    }
    return readJsonFile(file);
  }

  list() {
    if (!fs.existsSync(this.jobsDir)) {
      return [];
    }

    return fs.readdirSync(this.jobsDir)
      .map(id => {
        try {
          return this.get(id);
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  nextQueued() {
    const job = this.list().find(item => item.status === "queued");
    if (!job) {
      return null;
    }

    job.status = "running";
    job.phase = "claimed";
    job.message = "Claimed by Codex pipeline";
    job.progress = STATUS_PROGRESS.running;
    job.events = job.events || [];
    job.events.push(makeEvent(job.status, job.phase, job.message, job.progress));
    return this.save(job);
  }

  updateStatus(id, patch = {}) {
    const job = this.get(id);
    if (!job) {
      throw new Error("job_not_found");
    }

    const status = String(patch.status || job.status);
    if (!VALID_STATUSES.has(status)) {
      throw new Error("invalid_status");
    }

    job.status = status;
    job.phase = patch.phase ? String(patch.phase) : status;
    job.message = patch.message ? String(patch.message) : job.message;
    job.progress = normalizeProgress(patch.progress, STATUS_PROGRESS[status] ?? job.progress ?? 0);
    job.error = patch.error ? String(patch.error) : (TERMINAL_STATUSES.has(status) ? job.error : null);
    job.events = job.events || [];
    job.events.push(makeEvent(
      job.status,
      job.phase,
      job.message,
      job.progress,
      patch.error ? "error" : "info"
    ));
    return this.save(job);
  }

  addEvent(id, event = {}) {
    const job = this.get(id);
    if (!job) {
      throw new Error("job_not_found");
    }

    job.events = job.events || [];
    const progress = normalizeProgress(event.progress, job.progress ?? STATUS_PROGRESS[job.status] ?? 0);
    const phase = event.phase ? String(event.phase) : job.phase;
    const message = event.message ? String(event.message) : job.message;
    const level = event.level ? String(event.level) : "info";
    job.progress = progress;
    job.phase = phase;
    job.message = message;
    job.events.push(makeEvent(job.status, phase, message, progress, level));
    return this.save(job);
  }

  setArtifacts(id, artifacts) {
    const job = this.get(id);
    if (!job) {
      throw new Error("job_not_found");
    }

    const normalized = validateArtifacts({
      ...artifacts,
      durationMs: artifacts.durationMs || job.request.durationMs,
      width: artifacts.width || job.request.canvas.width,
      height: artifacts.height || job.request.canvas.height,
      layerName: artifacts.layerName || job.request.import.layerName
    });

    job.artifacts = normalized;
    job.status = "importing";
    job.phase = "importing";
    job.message = "Importing approved frames into Aseprite";
    job.progress = STATUS_PROGRESS.importing;
    job.error = null;
    job.events = job.events || [];
    job.events.push(makeEvent(job.status, job.phase, job.message, job.progress));
    writeJsonFile(this.artifactsFile(id), normalized);
    return this.save(job);
  }
}

function sendJsonFrame(socket, payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  const header = [0x81];

  if (body.length < 126) {
    header.push(body.length);
  } else if (body.length < 65536) {
    header.push(126, (body.length >> 8) & 255, body.length & 255);
  } else {
    throw new Error("Payload too large");
  }

  socket.write(Buffer.concat([Buffer.from(header), body]));
}

function decodeFrame(buffer) {
  if (buffer.length < 2) return null;

  const opcode = buffer[0] & 0x0f;
  const masked = (buffer[1] & 0x80) !== 0;
  let length = buffer[1] & 0x7f;
  let offset = 2;

  if (length === 126) {
    if (buffer.length < 4) return null;
    length = buffer.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    throw new Error("Large frames are not supported");
  }

  const maskOffset = masked ? 4 : 0;
  if (buffer.length < offset + maskOffset + length) return null;

  let payload = buffer.subarray(offset + maskOffset, offset + maskOffset + length);
  if (masked) {
    const mask = buffer.subarray(offset, offset + 4);
    payload = Buffer.from(payload.map((byte, index) => byte ^ mask[index % 4]));
  }

  return {
    opcode,
    text: payload.toString("utf8"),
    consumed: offset + maskOffset + length
  };
}

function createBridge(options = {}) {
  const host = options.host || process.env.ASEPRITE_BRIDGE_HOST || "127.0.0.1";
  const port = Number(options.port !== undefined ? options.port : (process.env.ASEPRITE_BRIDGE_PORT || 8787));
  const jobsDir = options.jobsDir || process.env.ASEPRITE_BRIDGE_JOBS_DIR || path.resolve(process.cwd(), "jobs");
  const logger = options.logger || console;
  const store = new JobStore(jobsDir);
  const pending = new Map();
  const listeners = new Set();
  const sockets = new Set();
  let asepriteSocket = null;
  let nextId = 1;
  let connectedAt = null;

  function broadcast(payload) {
    for (const listener of listeners) {
      listener(payload);
    }

    if (asepriteSocket) {
      sendJsonFrame(asepriteSocket, payload);
    }
  }

  function pushJob(job) {
    broadcast({ type: "job.status", job });
  }

  function commandAseprite(command, params = {}, timeoutMs = 10000) {
    if (!asepriteSocket) {
      return Promise.reject(new Error("Aseprite is not connected"));
    }

    const id = String(nextId++);
    const payload = { type: "command", id, command, params };

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timed out waiting for Aseprite response to ${command}`));
      }, timeoutMs);

      pending.set(id, { resolve, reject, timeout });
      sendJsonFrame(asepriteSocket, payload);
    });
  }

  async function importJobArtifacts(job) {
    if (!job.artifacts) {
      throw new Error("missing_artifacts");
    }

    const params = {
      ...job.artifacts,
      jobId: job.id,
      layerName: job.artifacts.layerName || job.request.import.layerName,
      durationMs: job.artifacts.durationMs || job.request.durationMs,
      tagName: job.artifacts.tagName || `AI ${job.request.action}`,
      width: job.artifacts.width || job.request.canvas.width,
      height: job.artifacts.height || job.request.canvas.height
    };

    const response = await commandAseprite("animation.import_frames", params, 30000);
    if (!response.ok) {
      throw new Error(response.error || "aseprite_import_failed");
    }

    const done = store.updateStatus(job.id, {
      status: "done",
      phase: "done",
      message: "Imported into Aseprite"
    });
    pushJob(done);
    return done;
  }

  function handleWsMessage(text) {
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }

    if (message.type === "hello") {
      logger.log(`Aseprite connected: ${message.client || "unknown"}`);
      return;
    }

    if (message.type === "response" && pending.has(message.id)) {
      const entry = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(entry.timeout);
      entry.resolve(message);
      return;
    }

    if (message.type === "job.create") {
      try {
        const job = store.create(message.request || {}, "aseprite");
        sendJsonFrame(asepriteSocket, { type: "job.created", id: message.id, job });
        pushJob(job);
      } catch (error) {
        sendJsonFrame(asepriteSocket, {
          type: "job.create_failed",
          id: message.id,
          ok: false,
          error: error.message
        });
      }
    }
  }

  async function readJson(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      req.on("data", chunk => chunks.push(chunk));
      req.on("end", () => {
        if (chunks.length === 0) {
          resolve({});
          return;
        }

        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch (error) {
          reject(error);
        }
      });
      req.on("error", reject);
    });
  }

  function writeJson(res, status, payload) {
    const body = JSON.stringify(payload, null, 2);
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "content-length": Buffer.byteLength(body)
    });
    res.end(body);
  }

  function matchJobRoute(url) {
    const match = /^\/jobs\/([^/]+)\/(status|events|artifacts)$/.exec(url);
    if (!match) {
      return null;
    }
    return { id: match[1], action: match[2] };
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === "GET" && req.url === "/status") {
        writeJson(res, 200, {
          ok: true,
          asepriteConnected: Boolean(asepriteSocket),
          connectedAt,
          jobsDir
        });
        return;
      }

      if (req.method === "GET" && req.url === "/jobs") {
        writeJson(res, 200, { ok: true, jobs: store.list() });
        return;
      }

      if (req.method === "POST" && req.url === "/jobs") {
        const body = await readJson(req);
        const job = store.create(body, "http");
        pushJob(job);
        writeJson(res, 201, { ok: true, job });
        return;
      }

      if (req.method === "GET" && req.url === "/jobs/next") {
        const job = store.nextQueued();
        if (job) {
          pushJob(job);
        }
        writeJson(res, 200, { ok: true, job });
        return;
      }

      const jobRoute = matchJobRoute(req.url);
      if (req.method === "POST" && jobRoute?.action === "status") {
        const body = await readJson(req);
        const job = store.updateStatus(jobRoute.id, body);
        pushJob(job);
        writeJson(res, 200, { ok: true, job });
        return;
      }

      if (req.method === "POST" && jobRoute?.action === "events") {
        const body = await readJson(req);
        const job = store.addEvent(jobRoute.id, body);
        pushJob(job);
        writeJson(res, 200, { ok: true, job });
        return;
      }

      if (req.method === "POST" && jobRoute?.action === "artifacts") {
        const body = await readJson(req);
        const job = store.setArtifacts(jobRoute.id, body);
        pushJob(job);

        try {
          const imported = await importJobArtifacts(job);
          writeJson(res, 200, { ok: true, job: imported });
        } catch (error) {
          const failed = store.updateStatus(job.id, {
            status: "failed",
            phase: "import_failed",
            message: "Aseprite import failed",
            error: error.message
          });
          pushJob(failed);
          writeJson(res, 503, { ok: false, job: failed, error: error.message });
        }
        return;
      }

      if (req.method === "POST" && req.url === "/command") {
        const body = await readJson(req);
        if (!body.command) {
          writeJson(res, 400, { ok: false, error: "missing_command" });
          return;
        }

        const response = await commandAseprite(body.command, body.params || {}, body.timeoutMs);
        writeJson(res, response.ok ? 200 : 502, response);
        return;
      }

      writeJson(res, 404, { ok: false, error: "not_found" });
    } catch (error) {
      const status = error.message === "job_not_found" ? 404 : 400;
      writeJson(res, status, { ok: false, error: error.message });
    }
  });

  server.on("upgrade", (req, socket) => {
    if (req.headers.upgrade?.toLowerCase() !== "websocket") {
      socket.destroy();
      return;
    }

    const key = req.headers["sec-websocket-key"];
    const accept = crypto
      .createHash("sha1")
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");

    socket.write([
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "",
      ""
    ].join("\r\n"));

    if (asepriteSocket) {
      asepriteSocket.destroy();
    }

    asepriteSocket = socket;
    sockets.add(socket);
    connectedAt = nowIso();
    logger.log("Aseprite WebSocket connected");

    let buffer = Buffer.alloc(0);
    socket.on("data", chunk => {
      buffer = Buffer.concat([buffer, chunk]);

      while (buffer.length > 0) {
        const frame = decodeFrame(buffer);
        if (!frame) break;

        buffer = buffer.subarray(frame.consumed);
        if (frame.opcode === 0x8) {
          socket.end();
          break;
        }
        if (frame.opcode === 0x1) {
          handleWsMessage(frame.text);
        }
      }
    });

    socket.on("close", () => {
      sockets.delete(socket);
      if (asepriteSocket === socket) {
        asepriteSocket = null;
        connectedAt = null;
      }
    });
  });

  return {
    server,
    store,
    commandAseprite,
    sendJsonFrame,
    decodeFrame,
    onBroadcast(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    listen(callback) {
      return server.listen(port, host, callback);
    },
    close(callback) {
      for (const socket of sockets) {
        socket.destroy();
      }
      return server.close(callback);
    },
    get address() {
      const runtimeAddress = server.address();
      return {
        host,
        port: runtimeAddress && typeof runtimeAddress === "object" ? runtimeAddress.port : port
      };
    },
    get jobsDir() {
      return jobsDir;
    }
  };
}

module.exports = {
  JobStore,
  createBridge,
  decodeFrame,
  normalizeJobRequest,
  sendJsonFrame,
  validateArtifacts
};
