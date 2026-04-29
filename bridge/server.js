const { createBridge } = require("./server-core");

const bridge = createBridge();

bridge.listen(() => {
  const { host, port } = bridge.address;
  console.log(`Aseprite bridge listening on http://${host}:${port}`);
  console.log(`Job store: ${bridge.jobsDir}`);
});
