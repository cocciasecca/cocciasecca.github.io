import { readPreference, writePreference } from "./storage.js";

// Addresses and table layout are specific to the verified Nintendo US dump.
export const ROM_SHA1 = "77747840541bfc62a28a5957692a98c550bd6b2b";
const mode = 0xc0;
const type = 0xc1;
const music = 0xc2;
const renderMode = 0xbd;
const gameState = 0xa7;
const startLevel = 0x67;
const entryRow = 0xd5;
const table = 0x700;
const scores = 0x730;
const levels = 0x748;
const magic = 0x750;
const bootSignature = [0x12, 0x34, 0x56, 0x78, 0x9a];
const space = 0x2b;

export async function verifyROM(file) {
  if (file.size !== 40976) {
    throw new Error("Dimensione della ROM Nintendo NTSC non valida.");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const digest = await crypto.subtle.digest("SHA-1", bytes);
  const hash = Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
  if (hash !== ROM_SHA1) {
    throw new Error(
      "ROM incompatibile. Serve la versione Nintendo USA NTSC verificata.",
    );
  }
  return bytes;
}

function readTable(ram) {
  return Array.from(ram.slice(table, magic));
}

function scoreOf(bytes, row) {
  const index = scores - table + row * 3;
  return (bytes[index] << 16) | (bytes[index + 1] << 8) | bytes[index + 2];
}

export function commitRecord(records, ram, row, replayed = false) {
  const group = row & 4;
  if (!Number.isInteger(row) || row < 0 || row > 6 || (row & 3) === 3) {
    return records;
  }
  const incoming = readTable(ram);
  for (let i = 0; i < 3; i++) {
    const letter = incoming[row * 6 + i];
    if (letter < 1 || letter > 26) incoming[row * 6 + i] = 1;
  }
  incoming.fill(space, row * 6 + 3, row * 6 + 6);
  const rows = [group, group + 1, group + 2];
  const score = scoreOf(incoming, row);
  if (
    replayed && rows.some((index) =>
      score === scoreOf(records, index) &&
      incoming[levels - table + row] === records[levels - table + index] &&
      incoming.slice(row * 6, row * 6 + 6).every((byte, i) =>
        byte === records[index * 6 + i]
      )
    )
  ) {
    return records;
  }
  // The Nintendo routine gives a new score precedence in a tie.
  const position = rows.find((index) => score >= scoreOf(records, index));
  if (position === undefined) return records;

  const merged = records.slice();
  function copyRow(source, from, to) {
    for (
      const [offset, width] of [[0, 6], [scores - table, 3], [
        levels - table,
        1,
      ]]
    ) {
      merged.splice(
        offset + to * width,
        width,
        ...source.slice(offset + from * width, offset + (from + 1) * width),
      );
    }
  }
  for (let index = group + 2; index > position; index--) {
    copyRow(records, index - 1, index);
  }
  copyRow(incoming, row, position);
  return merged;
}

export class Cartridge {
  constructor(report) {
    this.report = report;
    this.records = this.readRecords();
    this.powerCycle();
  }

  readRecords() {
    const saved = readPreference("records", null);
    return Array.isArray(saved) && saved.length === magic - table &&
        saved.every((byte) =>
          Number.isInteger(byte) && byte >= 0 && byte <= 255
        )
      ? saved
      : null;
  }

  powerCycle() {
    this.records = this.readRecords() ?? this.records;
    this.booted = false;
    this.previousMode = -1;
    this.pendingRecord = null;
    this.replayedRecord = false;
    this.customLevel = null;
    this.previousMusic = null;
  }

  isLevelMenu(ram) {
    return this.booted && ram[mode] === 3 && ram[type] === 0;
  }

  restored(ram) {
    this.booted = bootSignature.every((byte, i) => ram[magic + i] === byte);
    this.previousMode = this.booted ? ram[mode] : -1;
    this.previousMusic = this.booted ? ram[music] : null;
    this.pendingRecord = ram[mode] === 4 && ram[renderMode] === 2
      ? ram[entryRow]
      : null;
    this.replayedRecord = this.pendingRecord !== null;
    this.records = this.readRecords() ?? this.records;
    this.customLevel = null;
    if (this.booted && this.records && this.pendingRecord === null) {
      ram.set(this.records, table);
    }
  }

  afterFrame(ram) {
    if (!this.booted) {
      if (!bootSignature.every((byte, i) => ram[magic + i] === byte)) return;
      this.booted = true;
      this.records ??= readTable(ram);
      ram.set(this.records, table);
      const savedMusic = readPreference("music", 0);
      if (Number.isInteger(savedMusic) && savedMusic >= 0 && savedMusic <= 3) {
        ram[music] = savedMusic;
      }
      this.previousMusic = ram[music];
    }

    const currentMode = ram[mode];
    if (
      this.previousMode === 3 && currentMode === 4 && ram[gameState] === 0 &&
      this.customLevel !== null
    ) {
      if (ram[type] === 0) ram[startLevel] = this.customLevel;
      this.customLevel = null;
    }
    if (currentMode !== 3) this.customLevel = null;
    if (currentMode === 4 && ram[renderMode] === 2) {
      this.pendingRecord = ram[entryRow];
    }
    if (
      this.previousMode === 4 && currentMode === 3 &&
      this.pendingRecord !== null
    ) {
      this.records = this.readRecords() ?? this.records;
      const updated = commitRecord(
        this.records,
        ram,
        this.pendingRecord,
        this.replayedRecord,
      );
      this.pendingRecord = null;
      this.replayedRecord = false;
      ram.set(updated, table);
      if (updated !== this.records) {
        this.records = updated;
        this.persist("records", updated);
      }
    }
    if (
      currentMode === 2 && ram[music] <= 3 && ram[music] !== this.previousMusic
    ) {
      this.previousMusic = ram[music];
      this.persist("music", this.previousMusic);
    }
    this.previousMode = currentMode;
  }

  persist(key, value) {
    try {
      writePreference(key, value);
    } catch {
      this.report("Il browser non ha potuto salvare le preferenze o i record.");
    }
  }
}
