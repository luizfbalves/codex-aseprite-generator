const path = require("path");

const CENTERED_ASSETS = new Set(["fx", "projectile", "impact", "spell"]);
const ACTOR_ASSETS = new Set(["player", "npc", "creature", "character", "summon", "prop"]);

function inferGrid(frames) {
  const count = Math.max(1, Math.floor(Number(frames || 1)));
  if (count === 4) return { rows: 2, cols: 2 };
  if (count === 5) return { rows: 1, cols: 5 };
  if (count === 6) return { rows: 2, cols: 3 };
  if (count === 9) return { rows: 3, cols: 3 };
  return { rows: 1, cols: count };
}

function inferAlign(jobRequest = {}) {
  const assetType = String(jobRequest.assetType || "").toLowerCase();
  const view = String(jobRequest.view || "").toLowerCase();

  if ((assetType === "player" || assetType === "npc") && view === "topdown") {
    return "feet";
  }

  if (CENTERED_ASSETS.has(assetType)) {
    return "center";
  }

  if (ACTOR_ASSETS.has(assetType)) {
    return "bottom";
  }

  return "center";
}

function inferComponentMode(jobRequest = {}) {
  const assetType = String(jobRequest.assetType || "").toLowerCase();
  if (assetType === "fx" || assetType === "impact" || assetType === "spell") {
    return "all";
  }
  return "largest";
}

function buildPromptDraft(jobRequest = {}, grid = inferGrid(jobRequest.frames)) {
  const frames = Math.max(1, Math.floor(Number(jobRequest.frames || 1)));
  const width = jobRequest.canvas?.width || 64;
  const height = jobRequest.canvas?.height || 64;
  const palette = Array.isArray(jobRequest.palette) && jobRequest.palette.length > 0
    ? ` Use this palette as visual guidance: ${jobRequest.palette.slice(0, 24).join(", ")}.`
    : "";

  return [
    `Create a ${frames}-frame ${jobRequest.assetType || "sprite"} ${jobRequest.action || "idle"} animation sheet in ${jobRequest.view || "3/4"} view.`,
    `The subject is: ${jobRequest.prompt}.`,
    `Use exactly ${grid.rows} rows and ${grid.cols} columns, equal-sized cells, for exactly ${frames} frames.`,
    `Each final frame is intended for a ${width}x${height} pixel Aseprite canvas.`,
    "Solid flat #FF00FF magenta background only; no gradients, no text, no labels, no UI, no borders between cells.",
    "Keep the same character or asset identity, same bounding box, and same pixel scale across every frame.",
    "The entire subject must fit fully inside each cell. No body part, weapon, tail, wing tip, orb, spark, smoke trail, or effect may cross a cell edge.",
    "Leave magenta margin on all four sides of every cell.",
    palette
  ].filter(Boolean).join("\n");
}

function buildWorkerPlan(job, jobsDir) {
  const request = job.request || {};
  const grid = inferGrid(request.frames);
  const outputDir = path.join(jobsDir, job.id);

  return {
    jobId: job.id,
    rows: grid.rows,
    cols: grid.cols,
    align: inferAlign(request),
    componentMode: inferComponentMode(request),
    sharedScale: true,
    expectedFrames: Math.max(1, Math.floor(Number(request.frames || 1))),
    outputDir,
    promptFile: path.join(outputDir, "prompt-draft.txt")
  };
}

function buildTemplateArtifacts(job, plan) {
  const width = job.request?.canvas?.width || 64;
  const height = job.request?.canvas?.height || 64;
  const durationMs = job.request?.durationMs || 100;
  const layerName = job.request?.import?.layerName || "AI Generated";
  const tagName = `AI ${job.request?.action || "animation"}`;

  return {
    frames: Array.from({ length: plan.expectedFrames }, (_, index) => (
      path.join(plan.outputDir, "frames", `frame-${String(index + 1).padStart(3, "0")}.png`)
    )),
    sheet: path.join(plan.outputDir, "sheet-transparent.png"),
    gif: path.join(plan.outputDir, "animation.gif"),
    durationMs,
    tagName,
    width,
    height,
    layerName
  };
}

module.exports = {
  buildPromptDraft,
  buildTemplateArtifacts,
  buildWorkerPlan,
  inferAlign,
  inferComponentMode,
  inferGrid
};
