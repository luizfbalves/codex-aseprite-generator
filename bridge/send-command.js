const http = require("http");

const command = process.argv[2];
const params = process.argv[3] ? JSON.parse(process.argv[3]) : {};

if (!command) {
  console.error("Usage: node bridge/send-command.js <command> [jsonParams]");
  process.exit(2);
}

const body = JSON.stringify({ command, params });
const req = http.request({
  hostname: process.env.ASEPRITE_BRIDGE_HOST || "127.0.0.1",
  port: Number(process.env.ASEPRITE_BRIDGE_PORT || 8787),
  path: "/command",
  method: "POST",
  headers: {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body)
  }
}, res => {
  const chunks = [];
  res.on("data", chunk => chunks.push(chunk));
  res.on("end", () => {
    console.log(Buffer.concat(chunks).toString("utf8"));
    process.exit(res.statusCode >= 400 ? 1 : 0);
  });
});

req.on("error", error => {
  console.error(error.message);
  process.exit(1);
});

req.end(body);
