// Local buffer for the on-site edge agent (§23). Every packet is written to disk before it is sent, so a network or
// power loss never loses a reading. A delivered packet is removed; a packet the server refuses is kept under
// rejected/ for manual review; anything else stays pending and is replayed with the same packet ID, which the
// server deduplicates.
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SAFE_ID = /^[A-Za-z0-9_.-]{1,72}$/;

export function openSpool(dir) {
  const pending = join(dir, "pending"), rejected = join(dir, "rejected");
  mkdirSync(pending, { recursive: true });
  mkdirSync(rejected, { recursive: true });
  const file = (base, id) => {
    if (!SAFE_ID.test(id ?? "")) throw new Error("Packet ID must be 1-72 letters, digits, dot, dash or underscore.");
    return join(base, `${id}.json`);
  };
  return {
    /** Stores the packet; storing the same ID again keeps the first copy so a replay never changes the readings. */
    add(packet) {
      const target = file(pending, packet.packet_id);
      try { statSync(target); return false; } catch { /* new packet */ }
      const temp = `${target}.tmp`;
      writeFileSync(temp, JSON.stringify(packet));
      renameSync(temp, target);
      return true;
    },
    /** Pending packets, oldest first. */
    pending() {
      return readdirSync(pending).filter((name) => name.endsWith(".json"))
        .map((name) => ({ name, at: statSync(join(pending, name)).mtimeMs }))
        .sort((a, b) => a.at - b.at || a.name.localeCompare(b.name))
        .map(({ name }) => JSON.parse(readFileSync(join(pending, name), "utf8")));
    },
    delivered(id) { rmSync(file(pending, id), { force: true }); },
    rejected(id, reason) {
      const from = file(pending, id);
      writeFileSync(file(rejected, id), JSON.stringify({ ...JSON.parse(readFileSync(from, "utf8")), rejected_reason: String(reason ?? "").slice(0, 300) }));
      rmSync(from, { force: true });
    },
    rejectedCount() { return readdirSync(rejected).filter((name) => name.endsWith(".json")).length; },
  };
}

/**
 * Sends every pending packet once. `send` resolves to "delivered", "rejected" (with a reason) or "retry".
 * Stops at the first "retry" so packets keep their order when the link is down.
 */
export async function flushSpool(spool, send) {
  const result = { delivered: 0, rejected: 0, waiting: 0 };
  const queue = spool.pending();
  for (let i = 0; i < queue.length; i++) {
    const packet = queue[i];
    const outcome = await send(packet);
    if (outcome.status === "delivered") { spool.delivered(packet.packet_id); result.delivered++; }
    else if (outcome.status === "rejected") { spool.rejected(packet.packet_id, outcome.reason); result.rejected++; }
    else { result.waiting = queue.length - i; break; }
  }
  return result;
}
