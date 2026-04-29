const assert = require("assert");
const crypto = require("crypto");
const http = require("http");
const net = require("net");
const os = require("os");
const path = require("path");
const test = require("node:test");

const {
  createBridge,
  decodeFrame,
  normalizeJobRequest,
  sendJsonFrame
} = require("./server-core");

function tempJobsDir(name) {
  return path.join(os.tmpdir(), `${name}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`);
}

function requestJson(port, method, route, body) {
  const payload = body === undefined ? null : JSON.stringify(body);

  return new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1",
      port,
      path: route,
      method,
      headers: payload ? {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(payload)
      } : undefined
    }, res => {
      const chunks = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({
          statusCode: res.statusCode,
          body: text ? JSON.parse(text) : null
        });
      });
    });
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function makeMaskedFrame(payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  const mask = crypto.randomBytes(4);
  const header = [0x81];

  if (body.length < 126) {
    header.push(0x80 | body.length);
  } else {
    header.push(0x80 | 126, (body.length >> 8) & 255, body.length & 255);
  }

  const masked = Buffer.from(body.map((byte, index) => byte ^ mask[index % 4]));
  return Buffer.concat([Buffer.from(header), mask, masked]);
}

function connectFakeAseprite(port) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString("base64");
    const socket = net.connect(port, "127.0.0.1");
    let handshake = "";
    let upgraded = false;
    let buffer = Buffer.alloc(0);
    const messages = [];
    const connectTimeout = setTimeout(() => {
      socket.destroy();
      reject(new Error("Timed out connecting fake Aseprite websocket"));
    }, 1000);

    socket.on("connect", () => {
      socket.write([
        "GET / HTTP/1.1",
        "Host: 127.0.0.1",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Key: ${key}`,
        "Sec-WebSocket-Version: 13",
        "",
        ""
      ].join("\r\n"));
    });

    socket.on("data", chunk => {
      if (!upgraded) {
        handshake += chunk.toString("binary");
        const marker = handshake.indexOf("\r\n\r\n");
        if (marker === -1) return;

        upgraded = true;
        const rest = Buffer.from(handshake.slice(marker + 4), "binary");
        if (rest.length > 0) buffer = Buffer.concat([buffer, rest]);
        socket.write(makeMaskedFrame({ type: "hello", client: "fake-aseprite" }));
        clearTimeout(connectTimeout);
        resolve({
          socket,
          messages,
          send(payload) {
            socket.write(makeMaskedFrame(payload));
          },
          nextMessage(timeoutMs = 250) {
            return new Promise((resolveMessage, rejectMessage) => {
              const existing = messages.shift();
              if (existing) {
                resolveMessage(existing);
                return;
              }

              const timeout = setTimeout(() => {
                clearInterval(interval);
                rejectMessage(new Error("Timed out waiting for websocket message"));
              }, timeoutMs);
              const interval = setInterval(() => {
                const message = messages.shift();
                if (message) {
                  clearInterval(interval);
                  clearTimeout(timeout);
                  resolveMessage(message);
                }
              }, 5);
            });
          },
          async nextCommand(timeoutMs = 1000) {
            const startedAt = Date.now();
            while (Date.now() - startedAt < timeoutMs) {
              let message;
              try {
                message = await this.nextMessage(100);
              } catch {
                continue;
              }
              if (message.type === "command") {
                return message;
              }
            }
            throw new Error("Timed out waiting for command frame");
          }
        });
      } else {
        buffer = Buffer.concat([buffer, chunk]);
      }

      while (upgraded && buffer.length > 0) {
        const frame = decodeFrame(buffer);
        if (!frame) break;
        buffer = buffer.subarray(frame.consumed);
        messages.push(JSON.parse(frame.text));
      }
    });

    socket.on("error", reject);
  });
}

test("websocket frame helpers round-trip unmasked server payloads", () => {
  let written = Buffer.alloc(0);
  const socket = {
    write(chunk) {
      written = Buffer.concat([written, chunk]);
    }
  };

  sendJsonFrame(socket, { type: "ping", ok: true });
  const frame = decodeFrame(written);
  assert.equal(frame.opcode, 1);
  assert.deepEqual(JSON.parse(frame.text), { type: "ping", ok: true });
  assert.equal(frame.consumed, written.length);
});

test("normalizes job requests with defaults", () => {
  const job = normalizeJobRequest({ prompt: "slime idle" });
  assert.equal(job.prompt, "slime idle");
  assert.equal(job.frames, 5);
  assert.equal(job.durationMs, 100);
  assert.deepEqual(job.canvas, { width: 64, height: 64 });
  assert.equal(job.import.layerName, "AI Generated");
});

test("http job lifecycle claims queued jobs and persists status", async () => {
  const bridge = createBridge({
    host: "127.0.0.1",
    port: 0,
    jobsDir: tempJobsDir("aseprite-jobs"),
    logger: { log() {} }
  });

  await new Promise(resolve => bridge.listen(resolve));
  const { port } = bridge.address;

  try {
    const created = await requestJson(port, "POST", "/jobs", {
      prompt: "slime knight idle animation",
      assetType: "creature",
      action: "idle",
      frames: 5
    });
    assert.equal(created.statusCode, 201);
    assert.equal(created.body.job.status, "queued");

    const next = await requestJson(port, "GET", "/jobs/next");
    assert.equal(next.statusCode, 200);
    assert.equal(next.body.job.id, created.body.job.id);
    assert.equal(next.body.job.status, "running");

    const status = await requestJson(port, "POST", `/jobs/${created.body.job.id}/status`, {
      status: "processing",
      message: "Cleaning magenta background"
    });
    assert.equal(status.statusCode, 200);
    assert.equal(status.body.job.status, "processing");
    assert.equal(status.body.job.message, "Cleaning magenta background");
    assert.equal(status.body.job.progress, 70);
    assert.ok(status.body.job.events.length >= 3);

    const event = await requestJson(port, "POST", `/jobs/${created.body.job.id}/events`, {
      phase: "qc",
      message: "Checking edge touch",
      progress: 82
    });
    assert.equal(event.statusCode, 200);
    assert.equal(event.body.job.phase, "qc");
    assert.equal(event.body.job.progress, 82);
    assert.equal(event.body.job.events.at(-1).message, "Checking edge touch");
  } finally {
    await new Promise(resolve => bridge.close(resolve));
  }
});

test("artifacts endpoint imports frames through connected Aseprite socket", async () => {
  const bridge = createBridge({
    host: "127.0.0.1",
    port: 0,
    jobsDir: tempJobsDir("aseprite-import"),
    logger: { log() {} }
  });

  await new Promise(resolve => bridge.listen(resolve));
  const { port } = bridge.address;
  const fake = await connectFakeAseprite(port);

  try {
    const created = await requestJson(port, "POST", "/jobs", {
      prompt: "five frame fireball loop",
      assetType: "projectile",
      action: "projectile",
      view: "side",
      frames: 5,
      canvas: { width: 64, height: 64 }
    });

    const artifactPromise = requestJson(port, "POST", `/jobs/${created.body.job.id}/artifacts`, {
      frames: [
        "/tmp/frame-001.png",
        "/tmp/frame-002.png",
        "/tmp/frame-003.png",
        "/tmp/frame-004.png",
        "/tmp/frame-005.png"
      ],
      sheet: "/tmp/sheet-transparent.png",
      gif: "/tmp/animation.gif",
      durationMs: 100,
      tagName: "AI projectile",
      width: 64,
      height: 64
    });

    const command = await fake.nextCommand();
    assert.equal(command.type, "command");
    assert.equal(command.command, "animation.import_frames");
    assert.equal(command.params.frames.length, 5);

    fake.send({
      type: "response",
      id: command.id,
      ok: true,
      result: { frames: 5 }
    });

    const response = await artifactPromise;
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.job.status, "done");
  } finally {
    fake.socket.end();
    await new Promise(resolve => bridge.close(resolve));
  }
});
