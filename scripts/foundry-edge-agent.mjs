import { createInterface } from "node:readline";
import { connect } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

const { EOS_INSTRUMENT_URL, EOS_INSTRUMENT_ID, EOS_INSTRUMENT_TOKEN, EOS_INSTRUMENT_TCP_HOST, EOS_INSTRUMENT_TCP_PORT } = process.env;
const endpoint = new URL(EOS_INSTRUMENT_URL ?? "");
const local = ["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname);
if ((endpoint.protocol !== "https:" && !(local && endpoint.protocol === "http:"))
  || endpoint.pathname !== "/api/foundry/instruments" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
  || !/^[a-f0-9-]{36}$/i.test(EOS_INSTRUMENT_ID ?? "") || !/^[a-f0-9]{64}$/.test(EOS_INSTRUMENT_TOKEN ?? "")) {
  throw new Error("Set the instrument API URL, assigned device ID and device token.");
}
const port = Number(EOS_INSTRUMENT_TCP_PORT);
if (EOS_INSTRUMENT_TCP_HOST && (!Number.isInteger(port) || port < 1 || port > 65535)) {
  throw new Error("Set a valid port for the on-site TCP adapter.");
}

// Use a configured serial/vendor adapter that outputs one normalised JSON line per reading.
// The same envelope can also come from a vendor's on-site TCP gateway.
const source = EOS_INSTRUMENT_TCP_HOST ? connect({ host: EOS_INSTRUMENT_TCP_HOST, port }) : process.stdin;
const input = createInterface({ input: source, crlfDelay: Infinity });
async function deliver(packet) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${EOS_INSTRUMENT_TOKEN}` },
        body: JSON.stringify({ ...packet, device_id: EOS_INSTRUMENT_ID }),
        redirect: "error",
        signal: AbortSignal.timeout(10000)
      });
      if (response.ok) return true;
      if (response.status < 500 && response.status !== 429) {
        console.error(`Packet ${packet.packet_id} rejected (HTTP ${response.status}).`);
        return false;
      }
    } catch {
      // Transient connectivity or timeout. The next request keeps the same packet ID.
    }
    await delay(500 * 2 ** attempt);
  }
  console.error(`Packet ${packet.packet_id} could not be delivered. Replay this ID from the on-site source.`);
  return false;
}

for await (const line of input) {
  if (!line.trim()) continue;
  try {
    if (Buffer.byteLength(line) > 15000) throw new Error("over limit");
    const packet = JSON.parse(line);
    if (!packet || typeof packet !== "object" || !/^[A-Za-z0-9_.-]{1,72}$/.test(packet.packet_id ?? "")) {
      throw new Error("missing packet ID");
    }
    if (!(await deliver(packet))) process.exitCode = 1;
  } catch {
    console.error("Invalid instrument input line.");
    process.exitCode = 1;
  }
}
