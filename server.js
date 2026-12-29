"use strict";

const { createApp } = require("./server/app");
const { settings } = require("./server/config");
const { migrate } = require("./server/db");

async function main() {
  await migrate();
  createApp().listen(settings.port, () => {
    console.log(`Yiro hazır: http://localhost:${settings.port}/ui/`);
  });
}

main().catch((err) => {
  console.error("Sunucu başlatılamadı:", err);
  process.exit(1);
});
