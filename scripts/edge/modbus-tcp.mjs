// Read-only Modbus TCP adapter (§23): function 3 (read holding registers) and 4 (read input registers) only.
// It never writes a coil or register. ExtrusionOS does not control a press, furnace or oven and does not replace
// PLC interlocks, emergency stops or safety systems.
import { connect } from "node:net";

export function readRequest(transaction, unit, fn, address, quantity) {
  if (![3, 4].includes(fn)) throw new Error("Only read functions 3 and 4 are allowed.");
  if (!Number.isInteger(address) || address < 0 || address > 65535 || !Number.isInteger(quantity) || quantity < 1 || quantity > 125) {
    throw new Error("Register address or count is out of range.");
  }
  const frame = Buffer.alloc(12);
  frame.writeUInt16BE(transaction & 0xffff, 0);
  frame.writeUInt16BE(0, 2);
  frame.writeUInt16BE(6, 4);
  frame.writeUInt8(unit & 0xff, 6);
  frame.writeUInt8(fn, 7);
  frame.writeUInt16BE(address, 8);
  frame.writeUInt16BE(quantity, 10);
  return frame;
}

/** Parses a complete response; returns the register words or throws the device's exception. */
export function parseResponse(frame, transaction, fn, quantity) {
  if (frame.length < 9) throw new Error("Short Modbus response.");
  if (frame.readUInt16BE(0) !== (transaction & 0xffff) || frame.readUInt16BE(2) !== 0) throw new Error("Modbus response does not match the request.");
  const code = frame.readUInt8(7);
  if (code === (fn | 0x80)) throw new Error(`Modbus exception ${frame.readUInt8(8)}.`);
  if (code !== fn) throw new Error("Unexpected Modbus function in response.");
  const bytes = frame.readUInt8(8);
  if (bytes !== quantity * 2 || frame.length < 9 + bytes) throw new Error("Modbus response has the wrong register count.");
  return Array.from({ length: quantity }, (_, i) => frame.readUInt16BE(9 + i * 2));
}

export function readRegisters({ host, port = 502, unit = 1, fn = 3, address, quantity, timeoutMs = 3000, transaction = 1 }) {
  const request = readRequest(transaction, unit, fn, address, quantity);
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port });
    let data = Buffer.alloc(0);
    const done = (error, value) => { socket.destroy(); clearTimeout(timer); if (error) reject(error); else resolve(value); };
    const timer = setTimeout(() => done(new Error("Modbus device did not answer in time.")), timeoutMs);
    socket.on("connect", () => socket.write(request));
    socket.on("error", (error) => done(error));
    socket.on("data", (chunk) => {
      data = Buffer.concat([data, chunk]);
      if (data.length < 6) return;
      const expected = 6 + data.readUInt16BE(4);
      if (data.length < expected) return;
      try { done(null, parseResponse(data.subarray(0, expected), transaction, fn, quantity)); } catch (error) { done(error); }
    });
  });
}

/**
 * Turns register words into named readings. Map entries: { key, offset, type: "uint16"|"int16"|"uint32"|"float32", scale }.
 * 32-bit values are big-endian word order (high word first); state it in the device configuration if the device differs.
 */
export function decodeRegisters(words, map) {
  const readings = {};
  for (const entry of map) {
    const at = entry.offset;
    const need = ["uint32", "float32"].includes(entry.type) ? 2 : 1;
    if (!Number.isInteger(at) || at < 0 || at + need > words.length) throw new Error(`Register map entry ${entry.key} is outside the block read.`);
    const buf = Buffer.alloc(4);
    buf.writeUInt16BE(words[at], 0);
    if (need === 2) buf.writeUInt16BE(words[at + 1], 2);
    let raw;
    if (entry.type === "uint16") raw = buf.readUInt16BE(0);
    else if (entry.type === "int16") raw = buf.readInt16BE(0);
    else if (entry.type === "uint32") raw = buf.readUInt32BE(0);
    else if (entry.type === "float32") raw = buf.readFloatBE(0);
    else throw new Error(`Unknown register type for ${entry.key}.`);
    const scaled = raw * (entry.scale ?? 1);
    if (!Number.isFinite(scaled)) throw new Error(`Register ${entry.key} did not hold a number.`);
    readings[entry.key] = Math.round(scaled * 1000) / 1000;
  }
  return readings;
}
