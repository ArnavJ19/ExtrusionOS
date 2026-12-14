import { createInterface } from "node:readline";
import { connect } from "node:net";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { openSpool, flushSpool } from "./edge/spool.mjs";
import { csvPackets } from "./edge/csv-source.mjs";
import { decodeRegisters, readRegisters } from "./edge/modbus-tcp.mjs";

// On-site edge agent (§23). Reads one instrument, buffers every packet on disk, and sends it to ExtrusionOS.
// Sources (pick one):
//   default            one normalised JSON packet per line on stdin (a serial or vendor adapter pipes into it)
//   EOS_INSTRUMENT_TCP_HOST/PORT   the same JSON lines from a vendor's on-site TCP gateway
//   EOS_INSTRUMENT_CSV=<file>      a controlled CSV export (see scripts/edge/csv-source.mjs)
//   EOS_MODBUS_CONFIG=<file.json>  read-only Modbus TCP polling (see scripts/edge/modbus-tcp.mjs)
// OPC UA and MQTT are not built in: they need a vendor library and a commissioning decision (register D-17).
// This agent only reads. It never writes to a PLC and does not replace interlocks or safety systems.
const { EOS_INSTRUMENT_URL, EOS_INSTRUMENT_ID, EOS_INSTRUMENT_TOKEN, EOS_INSTRUMENT_TCP_HOST, EOS_INSTRUMENT_TCP_PORT,
  EOS_INSTRUMENT_CSV, EOS_MODBUS_CONFIG, EOS_SPOOL_DIR } = process.env;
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
const spool = openSpool(EOS_SPOOL_DIR || `.edge-spool-${EOS_INSTRUMENT_ID}`);

async function send(packet) {
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${EOS_INSTRUMENT_TOKEN}` },
      body: JSON.stringify({ ...packet, device_id: EOS_INSTRUMENT_ID }),
      redirect: "error",
      signal: AbortSignal.timeout(10000)
    });
    if (response.ok) return { status: "delivered" };
    if (response.status < 500 && response.status !== 429 && response.status !== 408) {
      return { status: "rejected", reason: `HTTP ${response.status}` };
    }
  } catch {
    // Transient connectivity or timeout: the packet stays in the spool with the same ID.
  }
  return { status: "retry" };
}

let flushing = false;
async function flush() {
  if (flushing) return;
  flushing = true;
  try {
    const result = await flushSpool(spool, send);
    if (result.rejected) { console.error(`${result.rejected} packet(s) refused; kept under rejected/ for review.`); process.exitCode = 1; }
    if (result.waiting) console.error(`${result.waiting} packet(s) waiting for the connection.`);
    return result;
  } finally { flushing = false; }
}

function accept(packet) {
  if (!packet || typeof packet !== "object" || !/^[A-Za-z0-9_.-]{1,72}$/.test(packet.packet_id ?? "")) throw new Error("missing packet ID");
  if (Buffer.byteLength(JSON.stringify(packet)) > 15000) throw new Error("over limit");
  spool.add(packet);
}

const replay = setInterval(() => { void flush(); }, 15000);
await flush();

if (EOS_INSTRUMENT_CSV) {
  const { packets, errors } = csvPackets(readFileSync(EOS_INSTRUMENT_CSV, "utf8"), EOS_INSTRUMENT_CSV);
  for (const error of errors) console.error(error);
  if (errors.length) process.exitCode = 1;
  for (const packet of packets) accept(packet);
  for (let attempt = 0; attempt < 6; attempt++) {
    const result = await flush();
    if (!result?.waiting) break;
    await delay(1000 * 2 ** attempt);
  }
  clearInterval(replay);
} else if (EOS_MODBUS_CONFIG) {
  const config = JSON.parse(readFileSync(EOS_MODBUS_CONFIG, "utf8"));
  const every = Math.max(5, Number(config.interval_s) || 60) * 1000;
  let transaction = 1;
  for (;;) {
    try {
      const words = await readRegisters({ ...config, transaction: transaction = (transaction % 65535) + 1 });
      const at = new Date();
      accept({ packet_id: `mb-${at.getTime()}`, measured_at: at.toISOString(), subject_kind: config.subject_kind,
        subject_id: config.subject_id, readings: decodeRegisters(words, config.map) });
      await flush();
    } catch (error) {
      console.error(`Modbus read failed: ${error instanceof Error ? error.message : "unknown error"}`);
    }
    await delay(every);
  }
} else {
  const source = EOS_INSTRUMENT_TCP_HOST ? connect({ host: EOS_INSTRUMENT_TCP_HOST, port }) : process.stdin;
  const input = createInterface({ input: source, crlfDelay: Infinity });
  for await (const line of input) {
    if (!line.trim()) continue;
    try {
      if (Buffer.byteLength(line) > 15000) throw new Error("over limit");
      accept(JSON.parse(line));
      await flush();
    } catch {
      console.error("Invalid instrument input line.");
      process.exitCode = 1;
    }
  }
  clearInterval(replay);
  await flush();
}
