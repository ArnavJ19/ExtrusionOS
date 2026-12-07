// Shop floor operation and safety screens (FS-33/34/35/59/60/87) on a replayed local database with synthetic records
// only (scripts/lib/fs-shop-floor-seed.mjs): three presses, operator PINs and a badge, help calls waiting / on the way /
// resolved, a near-miss, a first-aid case with a corrective action and a photo, a closed property-damage case, permits,
// today's failed furnace check, PPE issues and a refused offline entry. Prints the screen URLs.
// Usage: node --experimental-strip-types scripts/fs-shop-floor-preview.mjs
import { createShopFloorBrowserFixture } from "./lib/fs-shop-floor-browser-fixture.mjs";
import { seedShopFloor, shopFloorScreens } from "./lib/fs-shop-floor-seed.mjs";

process.env.SHOP_FLOOR_FIXTURE_PORT ??= "4197";
const fx = await createShopFloorBrowserFixture();
await fx.start();
const data = await fx.run(() => seedShopFloor(fx));
console.log(JSON.stringify({ base: fx.base, badge: data.badge, screens: shopFloorScreens(fx, data) }, null, 2));
process.on("SIGINT", async () => { await fx.close(); process.exit(0); });
