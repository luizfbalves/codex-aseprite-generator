const fs = require("fs");
const http = require("http");

const host = process.env.ASEPRITE_BRIDGE_HOST || "127.0.0.1";
const port = Number(process.env.ASEPRITE_BRIDGE_PORT || 8787);
const action = process.argv[2];
const arg1 = process.argv[3];
const arg2 = process.argv[4];

function usage() {
  console.error([
    "Usage:",
    "  node bridge/job.js list",
    "  node bridge/job.js next",
    "  node bridge/job.js create <request-json-file>",
    "  node bridge/job.js status <job-id> <status-json-file>",
    "  node bridge/job.js event <job-id> <event-json-file>",
    "  node bridge/job.js artifacts <job-id> <artifacts-json-file>"
  ].join("\n"));
  process.exit(2);
}

function readJsonFile(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function requestJson(method, route, payload) {
  const body = payload === undefined ? null : JSON.stringify(payload);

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
        const parsed = text ? JSON.parse(text) : null;
        resolve({ statusCode: res.statusCode, body: parsed });
      });
    });

    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

async function main() {
  let response;

  if (action === "list") {
    response = await requestJson("GET", "/jobs");
  } else if (action === "next") {
    response = await requestJson("GET", "/jobs/next");
  } else if (action === "create" && arg1) {
    response = await requestJson("POST", "/jobs", readJsonFile(arg1));
  } else if (action === "status" && arg1 && arg2) {
    response = await requestJson("POST", `/jobs/${arg1}/status`, readJsonFile(arg2));
  } else if (action === "event" && arg1 && arg2) {
    response = await requestJson("POST", `/jobs/${arg1}/events`, readJsonFile(arg2));
  } else if (action === "artifacts" && arg1 && arg2) {
    response = await requestJson("POST", `/jobs/${arg1}/artifacts`, readJsonFile(arg2));
  } else {
    usage();
  }

  console.log(JSON.stringify(response.body, null, 2));
  process.exit(response.statusCode >= 400 ? 1 : 0);
}

main().catch(error => {
  console.error(error.message);
  process.exit(1);
});
