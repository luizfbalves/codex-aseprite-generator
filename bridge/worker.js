const fs = require("fs");
const http = require("http");
const path = require("path");

const {
  buildPromptDraft,
  buildTemplateArtifacts,
  buildWorkerPlan
} = require("./pipeline-contract");

const once = process.argv.includes("--once");

function config() {
  return {
    host: process.env.ASEPRITE_BRIDGE_HOST || "127.0.0.1",
    port: Number(process.env.ASEPRITE_BRIDGE_PORT || 8787),
    pollMs: Number(process.env.ASEPRITE_WORKER_POLL_MS || 3000)
  };
}

function requestJson(method, route, payload) {
  const body = payload === undefined ? null : JSON.stringify(payload);
  const { host, port } = config();

  return new Promise((resolve, reject) => {
    const req = http.request({
      host,
      port,
      path: route,
      method,
      headers: body ? {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(body)
      } : undefined
    }, res => {
      const chunks = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let parsed = null;
        try {
          parsed = text ? JSON.parse(text) : null;
        } catch (error) {
          reject(error);
          return;
        }
        resolve({ statusCode: res.statusCode, body: parsed });
      });
    });

    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

function writeJsonFile(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

async function getJobsDir() {
  const response = await requestJson("GET", "/status");
  if (response.statusCode >= 400 || !response.body?.jobsDir) {
    throw new Error("Unable to discover bridge jobsDir");
  }
  return response.body.jobsDir;
}

async function sendStatus(jobId, payload) {
  const response = await requestJson("POST", `/jobs/${jobId}/status`, payload);
  if (response.statusCode >= 400) {
    throw new Error(response.body?.error || `status_update_failed_${response.statusCode}`);
  }
  return response.body.job;
}

async function sendEvent(jobId, payload) {
  const response = await requestJson("POST", `/jobs/${jobId}/events`, payload);
  if (response.statusCode >= 400) {
    throw new Error(response.body?.error || `event_update_failed_${response.statusCode}`);
  }
  return response.body.job;
}

async function prepareJob(job, jobsDir) {
  const plan = buildWorkerPlan(job, jobsDir);
  const outputDir = plan.outputDir;
  const framesDir = path.join(outputDir, "frames");
  const prompt = buildPromptDraft(job.request, { rows: plan.rows, cols: plan.cols });
  const artifactsTemplate = buildTemplateArtifacts(job, plan);

  ensureDir(outputDir);
  ensureDir(framesDir);

  writeJsonFile(path.join(outputDir, "worker-plan.json"), plan);
  fs.writeFileSync(plan.promptFile, `${prompt}\n`);
  writeJsonFile(path.join(outputDir, "status-generating.json"), {
    status: "generating",
    phase: "image_generation",
    message: "Generating raw sprite sheet with Codex image pipeline",
    progress: 35
  });
  writeJsonFile(path.join(outputDir, "status-processing.json"), {
    status: "processing",
    phase: "postprocess",
    message: "Running generate2dsprite post-processing and QC",
    progress: 70
  });
  writeJsonFile(path.join(outputDir, "blocked-qc-template.json"), {
    status: "blocked",
    phase: "qc_failed",
    message: "QC failed; artifacts were not imported into Aseprite.",
    error: "replace_with_qc_reason",
    progress: 100
  });
  writeJsonFile(path.join(outputDir, "artifacts-template.json"), artifactsTemplate);

  await sendEvent(job.id, {
    phase: "worker_claimed",
    message: "Local Codex worker prepared job workspace",
    progress: 18,
    worker: { mode: "codex-assisted" }
  });
  await sendEvent(job.id, {
    phase: "prompt_planned",
    message: `Prompt draft and ${plan.rows}x${plan.cols} processing plan written`,
    progress: 24,
    worker: { mode: "codex-assisted" }
  });
  const updated = await sendStatus(job.id, {
    status: "running",
    phase: "manual_generation_required",
    message: "Worker is waiting for Codex to generate, postprocess, QC, and submit artifacts",
    progress: 30
  });

  return { job: updated, plan, prompt, artifactsTemplate };
}

async function claimNextJob() {
  const response = await requestJson("GET", "/jobs/next");
  if (response.statusCode >= 400) {
    throw new Error(response.body?.error || `claim_failed_${response.statusCode}`);
  }
  return response.body.job;
}

async function runOnce() {
  const jobsDir = await getJobsDir();
  const job = await claimNextJob();
  if (!job) {
    return null;
  }
  return prepareJob(job, jobsDir);
}

async function main() {
  const { host, port, pollMs } = config();
  console.log(`Codex Aseprite worker polling http://${host}:${port} every ${pollMs}ms`);

  while (true) {
    try {
      const result = await runOnce();
      if (result) {
        console.log(`Prepared ${result.job.id}: ${result.plan.rows}x${result.plan.cols}, prompt ${result.plan.promptFile}`);
      }
    } catch (error) {
      console.error(`Worker error: ${error.message}`);
    }

    if (once) {
      break;
    }

    await new Promise(resolve => setTimeout(resolve, pollMs));
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  prepareJob,
  requestJson,
  runOnce
};
