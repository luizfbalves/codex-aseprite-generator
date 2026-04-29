const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const test = require("node:test");

const { createBridge } = require("./server-core");
const { runOnce } = require("./worker");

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

test("worker dry-run claims a queued job and writes Codex handoff files", async () => {
  const jobsDir = tempJobsDir("aseprite-worker");
  const bridge = createBridge({
    host: "127.0.0.1",
    port: 0,
    jobsDir,
    logger: { log() {} }
  });

  await new Promise(resolve => bridge.listen(resolve));
  const { port } = bridge.address;
  const oldPort = process.env.ASEPRITE_BRIDGE_PORT;

  try {
    process.env.ASEPRITE_BRIDGE_PORT = String(port);

    const created = await requestJson(port, "POST", "/jobs", {
      prompt: "slime knight idle animation",
      assetType: "creature",
      action: "idle",
      view: "3/4",
      frames: 5,
      durationMs: 100,
      canvas: { width: 64, height: 64 }
    });
    assert.equal(created.statusCode, 201);

    const result = await runOnce();
    assert.ok(result);
    assert.equal(result.plan.rows, 1);
    assert.equal(result.plan.cols, 5);

    const jobDir = path.join(jobsDir, created.body.job.id);
    assert.ok(fs.existsSync(path.join(jobDir, "worker-plan.json")));
    assert.ok(fs.existsSync(path.join(jobDir, "prompt-draft.txt")));
    assert.ok(fs.existsSync(path.join(jobDir, "status-generating.json")));
    assert.ok(fs.existsSync(path.join(jobDir, "status-processing.json")));
    assert.ok(fs.existsSync(path.join(jobDir, "blocked-qc-template.json")));
    assert.ok(fs.existsSync(path.join(jobDir, "artifacts-template.json")));

    const plan = JSON.parse(fs.readFileSync(path.join(jobDir, "worker-plan.json"), "utf8"));
    assert.equal(plan.expectedFrames, 5);
    assert.equal(plan.align, "bottom");

    const updated = await requestJson(port, "GET", "/jobs");
    const job = updated.body.jobs.find(item => item.id === created.body.job.id);
    assert.equal(job.status, "running");
    assert.equal(job.phase, "manual_generation_required");
    assert.equal(job.progress, 30);
    assert.ok(job.events.some(event => event.phase === "prompt_planned"));
  } finally {
    if (oldPort === undefined) {
      delete process.env.ASEPRITE_BRIDGE_PORT;
    } else {
      process.env.ASEPRITE_BRIDGE_PORT = oldPort;
    }
    await new Promise(resolve => bridge.close(resolve));
  }
});
