// Events and communication screens (FS-13/36/48/78/86/127) on a replayed local database with synthetic records only
// (scripts/lib/fs-events-communication-seed.mjs). Prints the screen URLs.
// Usage: node --no-warnings --experimental-strip-types scripts/fs-events-communication-preview.mjs
import { createCommsBrowserFixture } from "./lib/fs-events-communication-browser-fixture.mjs";
import { commsScreens, seedComms } from "./lib/fs-events-communication-seed.mjs";

process.env.COMMS_FIXTURE_PORT ??= "4198";
const fx = await createCommsBrowserFixture();
await fx.start();
const data = await fx.run(() => seedComms(fx));
console.log(JSON.stringify({ base: fx.base, delivered: data.delivered, screens: commsScreens(fx, data) }, null, 2));
process.on("SIGINT", async () => { await fx.close(); process.exit(0); });
