const assert = require("assert");
const path = require("path");
const test = require("node:test");

const {
  buildPromptDraft,
  buildTemplateArtifacts,
  buildWorkerPlan,
  inferAlign,
  inferComponentMode,
  inferGrid
} = require("./pipeline-contract");

test("infers common animation grids", () => {
  assert.deepEqual(inferGrid(4), { rows: 2, cols: 2 });
  assert.deepEqual(inferGrid(5), { rows: 1, cols: 5 });
  assert.deepEqual(inferGrid(6), { rows: 2, cols: 3 });
  assert.deepEqual(inferGrid(9), { rows: 3, cols: 3 });
  assert.deepEqual(inferGrid(7), { rows: 1, cols: 7 });
});

test("infers alignment and component mode from asset context", () => {
  assert.equal(inferAlign({ assetType: "player", view: "topdown" }), "feet");
  assert.equal(inferAlign({ assetType: "projectile", view: "side" }), "center");
  assert.equal(inferAlign({ assetType: "creature", view: "3/4" }), "bottom");
  assert.equal(inferComponentMode({ assetType: "impact" }), "all");
  assert.equal(inferComponentMode({ assetType: "creature" }), "largest");
});

test("builds prompt draft with generate2dsprite constraints", () => {
  const prompt = buildPromptDraft({
    prompt: "slime knight idle",
    assetType: "creature",
    action: "idle",
    view: "3/4",
    frames: 5,
    canvas: { width: 64, height: 64 },
    palette: ["#000000", "#FFFFFF"]
  }, { rows: 1, cols: 5 });

  assert.match(prompt, /#FF00FF/);
  assert.match(prompt, /exactly 1 rows and 5 columns/);
  assert.match(prompt, /same pixel scale/);
  assert.match(prompt, /No body part/);
  assert.match(prompt, /#000000, #FFFFFF/);
});

test("builds worker plan and artifact template paths", () => {
  const job = {
    id: "job-test",
    request: {
      prompt: "fireball",
      assetType: "projectile",
      action: "projectile",
      view: "side",
      frames: 5,
      durationMs: 80,
      canvas: { width: 32, height: 32 },
      import: { layerName: "AI Generated" }
    }
  };
  const jobsDir = "/tmp/jobs";
  const plan = buildWorkerPlan(job, jobsDir);
  const artifacts = buildTemplateArtifacts(job, plan);

  assert.equal(plan.rows, 1);
  assert.equal(plan.cols, 5);
  assert.equal(plan.align, "center");
  assert.equal(plan.componentMode, "largest");
  assert.equal(plan.promptFile, path.join(jobsDir, "job-test", "prompt-draft.txt"));
  assert.equal(artifacts.frames.length, 5);
  assert.equal(artifacts.durationMs, 80);
  assert.equal(artifacts.width, 32);
});
