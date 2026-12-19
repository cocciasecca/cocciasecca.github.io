import { Cartridge, ROM_SHA1, verifyROM } from "./cartridge.js";
import { accessSlot, readPreference, writePreference } from "./storage.js";

const { NES, Controller } = globalThis.jsnes;
const engine = "jsnes@3.1.0";
const frameDuration = 1000 / 60.098;
const sampleRate = 48000;
const $ = (id) => document.getElementById(id);
const canvas = $("game");
const screen = $("screen");
const context = canvas.getContext("2d", { alpha: false });
const image = context.createImageData(256, 240);
const pixels = new Uint32Array(image.data.buffer);
const audioLeft = new Float32Array(1024);
const audioRight = new Float32Array(1024);
const audioSources = new Set();

const controls = [
  ["UP", "Su", "ArrowUp", 12],
  ["DOWN", "Giù", "ArrowDown", 13],
  ["LEFT", "Sinistra", "ArrowLeft", 14],
  ["RIGHT", "Destra", "ArrowRight", 15],
  ["A", "A", "KeyX", 0],
  ["B", "B", "KeyZ", 1],
  ["START", "Start", "Enter", 9],
  ["SELECT", "Select", "ShiftRight", 8],
  ["save", "Save State", "KeyK"],
  ["load", "Load State", "KeyL"],
];
const defaults = Object.fromEntries(controls.map(([id, , code]) => [id, code]));
const bindingButtons = new Map();
const held = new Set();
const report = (message) => {
  $("status").textContent = message;
};
const cartridge = new Cartridge(report);
const validLevel = (value) =>
  Number.isInteger(value) && value >= 0 && value <= 29;
const storedLevel = readPreference("customLevel", 18);
const storedBindings = readPreference("bindings", {});
const storedCodes = controls.map(([id]) => storedBindings[id]);
const bindings =
  storedCodes.every((code) => typeof code === "string" && code) &&
    new Set(storedCodes).size === controls.length
    ? Object.fromEntries(
      controls.map(([id], index) => [id, storedCodes[index]]),
    )
    : { ...defaults };

let nes;
let rom;
let slot;
let busy = false;
let crashed = false;
let lastFrame;
let customPulse = 0;
let nextAudioTime = 0;
let audioContext;
let audioLength = 0;

function showControls() {
  $("save").disabled = !nes || !cartridge.booted || busy || crashed;
  $("load").disabled = !nes || !cartridge.booted || !compatible(slot) || busy;
  $("reset").disabled = !nes || busy;
  $("sound").disabled = !nes;
  $("custom").disabled = !nes || busy || crashed ||
    !cartridge.isLevelMenu(nes.cpu.mem);
}

function compatible(value) {
  return value?.format === 1 && value.engine === engine &&
    value.rom === ROM_SHA1 && value.state;
}

function showSlot() {
  const date = new Date(slot?.savedAt);
  $("slot").textContent = compatible(slot) && Number.isFinite(date.valueOf())
    ? `Ultimo salvataggio: ${date.toLocaleString("it-IT")}`
    : slot
    ? "Slot incompatibile"
    : "Slot vuoto";
  showControls();
}

function createNES() {
  return new NES({
    sampleRate,
    onFrame(buffer) {
      for (let i = 0; i < pixels.length; i++) {
        pixels[i] = 0xff000000 | buffer[i];
      }
    },
    onAudioSample(left, right) {
      if (
        audioContext?.state !== "running" || audioLength === audioLeft.length
      ) return;
      audioLeft[audioLength] = left;
      audioRight[audioLength++] = right;
    },
  });
}

function clearAudio() {
  for (const source of audioSources) source.stop();
  audioSources.clear();
  nextAudioTime = 0;
  audioLength = 0;
}

async function enableAudio() {
  const Audio = globalThis.AudioContext ?? globalThis.webkitAudioContext;
  if (!Audio) return;
  try {
    audioContext ??= new Audio();
    await audioContext.resume();
    $("sound").setAttribute(
      "aria-pressed",
      String(audioContext.state === "running"),
    );
  } catch {
    report("Premi Audio per attivare il suono.");
  }
}

function queueAudio() {
  if (!audioLength || audioContext?.state !== "running") return;
  const now = audioContext.currentTime;
  if (nextAudioTime < now) nextAudioTime = now + 0.045;
  if (nextAudioTime - now > 0.12) return;
  const buffer = audioContext.createBuffer(2, audioLength, sampleRate);
  buffer.getChannelData(0).set(audioLeft.subarray(0, audioLength));
  buffer.getChannelData(1).set(audioRight.subarray(0, audioLength));
  const source = audioContext.createBufferSource();
  source.buffer = buffer;
  source.connect(audioContext.destination);
  source.onended = () => {
    source.disconnect();
    audioSources.delete(source);
  };
  source.start(nextAudioTime);
  audioSources.add(source);
  nextAudioTime += buffer.duration;
}

function pollControls() {
  const pad = Array.from(navigator.getGamepads?.() ?? []).find((item) =>
    item?.mapping === "standard"
  );
  for (const [id, , , button] of controls) {
    if (button === undefined) continue;
    const axis = id === "LEFT" || id === "RIGHT" ? pad?.axes[0] : pad?.axes[1];
    const axisPressed = button >= 12 &&
      (button % 2 === 0 ? axis < -0.5 : axis > 0.5);
    const pressed =
      (id === "START" && customPulse > 0 && customPulse % 6 >= 3) ||
      held.has(bindings[id]) ||
      pad?.buttons[button]?.pressed || axisPressed;
    const index = Controller[`BUTTON_${id}`];
    if (pressed) nes.buttonDown(1, index);
    else nes.buttonUp(1, index);
  }
  if (customPulse > 0) customPulse--;
}

function tick(time) {
  requestAnimationFrame(tick);
  if (!nes || crashed || document.hidden) return;
  lastFrame ??= time - frameDuration;
  if (time - lastFrame < frameDuration) return;
  let frames = Math.min(4, Math.floor((time - lastFrame) / frameDuration));
  if (time - lastFrame > frameDuration * 5) {
    lastFrame = time - frames * frameDuration;
  }
  try {
    const wasBooted = cartridge.booted;
    while (frames-- > 0) {
      lastFrame += frameDuration;
      audioLength = 0;
      pollControls();
      nes.frame();
      cartridge.afterFrame(nes.cpu.mem);
      if (cartridge.customLevel === null) customPulse = 0;
      else if (customPulse === 0) {
        cartridge.customLevel = null;
        report("CUSTOM non avviato. Riprova dalla selezione livelli A-Type.");
      }
      queueAudio();
    }
    context.putImageData(image, 0, 0);
    if (cartridge.booted !== wasBooted) showControls();
    $("custom").disabled = busy || !cartridge.isLevelMenu(nes.cpu.mem);
  } catch (error) {
    crashed = true;
    clearAudio();
    showControls();
    report(`Errore dell’emulatore. Premi Reset. ${error.message}`);
  }
}

async function openROM(event) {
  const input = event.currentTarget;
  const file = input.files[0];
  input.value = "";
  if (!file || busy) return;
  busy = true;
  showControls();
  void enableAudio();
  try {
    const bytes = await verifyROM(file);
    const next = createNES();
    next.loadROM(bytes);
    rom = bytes;
    nes = next;
    restartTiming();
    cartridge.powerCycle();
    $("cartridge").hidden = true;
    report("ROM Nintendo USA verificata.");
    canvas.focus();
  } catch (error) {
    report(error.message);
  } finally {
    busy = false;
    showControls();
  }
}

function restartTiming() {
  crashed = false;
  lastFrame = undefined;
  customPulse = 0;
  held.clear();
  clearAudio();
}

async function save() {
  if (!nes || !cartridge.booted || busy || crashed) return;
  busy = true;
  showControls();
  try {
    const value = {
      format: 1,
      engine,
      rom: ROM_SHA1,
      savedAt: new Date().toISOString(),
      state: nes.toJSON(),
    };
    await accessSlot(value);
    slot = value;
    report("Stato salvato.");
  } catch (error) {
    report(`Salvataggio non riuscito. ${error.message}`);
  } finally {
    busy = false;
    showSlot();
  }
}

async function load() {
  if (!nes || !cartridge.booted || busy) return;
  busy = true;
  showControls();
  try {
    const value = await accessSlot();
    if (!compatible(value)) throw new Error("Slot mancante o incompatibile.");
    const next = createNES();
    next.loadROM(rom);
    next.fromJSON(value.state);
    cartridge.restored(next.cpu.mem);
    nes = next;
    restartTiming();
    slot = value;
    report("Stato caricato.");
  } catch (error) {
    report(`Caricamento non riuscito. ${error.message}`);
  } finally {
    busy = false;
    showSlot();
  }
}

function settingsChanged() {
  for (const [id, button] of bindingButtons) button.textContent = bindings[id];
  try {
    writePreference("bindings", bindings);
  } catch {
    report("Il browser non ha potuto salvare i tasti.");
  }
}

function bindKeys() {
  for (const [id, label] of controls) {
    const field = document.createElement("label");
    field.textContent = label;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = bindings[id];
    let capturing = false;
    button.addEventListener("click", () => {
      capturing = true;
      button.textContent = "Premi un tasto";
    });
    button.addEventListener("blur", () => {
      capturing = false;
      button.textContent = bindings[id];
    });
    button.addEventListener("keydown", (event) => {
      if (!capturing) return;
      event.stopPropagation();
      if (event.code === "Tab") {
        capturing = false;
        button.textContent = bindings[id];
        return;
      }
      event.preventDefault();
      if (
        !event.code || event.metaKey || event.ctrlKey || event.altKey ||
        event.repeat
      ) return;
      const swapped = Object.keys(bindings).find((key) =>
        bindings[key] === event.code
      );
      if (event.code !== "Escape") {
        if (swapped) bindings[swapped] = bindings[id];
        bindings[id] = event.code;
        settingsChanged();
      }
      capturing = false;
      button.textContent = bindings[id];
    });
    bindingButtons.set(id, button);
    field.append(button);
    $("bindings").append(field);
  }
}

$("rom").addEventListener("change", openROM);
$("replace").addEventListener("change", openROM);
$("save").addEventListener("click", save);
$("load").addEventListener("click", load);
$("reset").addEventListener("click", () => {
  if (!nes || busy) return;
  nes.reset();
  cartridge.powerCycle();
  restartTiming();
  report("Console riavviata.");
  canvas.focus();
  showControls();
});
$("sound").addEventListener("click", async () => {
  if (audioContext?.state === "running") {
    clearAudio();
    await audioContext.suspend();
    $("sound").setAttribute("aria-pressed", "false");
  } else {
    await enableAudio();
  }
});
$("fullscreen").addEventListener("click", async () => {
  try {
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      await (document.exitFullscreen ?? document.webkitExitFullscreen).call(
        document,
      );
    } else {
      const enter = screen.requestFullscreen ?? screen.webkitRequestFullscreen;
      if (!enter) throw new Error("Fullscreen unavailable");
      await enter.call(screen);
      canvas.focus();
    }
  } catch {
    report("Schermo intero indisponibile in questo browser.");
  }
});
$("level").value = validLevel(storedLevel) ? storedLevel : 18;
$("level").addEventListener("change", () => {
  const input = $("level");
  if (input.reportValidity() && validLevel(input.valueAsNumber)) {
    cartridge.persist("customLevel", input.valueAsNumber);
  }
});
$("custom").addEventListener("click", () => {
  const input = $("level");
  if (
    !nes || busy || !cartridge.isLevelMenu(nes.cpu.mem) ||
    !input.reportValidity() || !validLevel(input.valueAsNumber)
  ) return;
  held.clear();
  canvas.focus();
  cartridge.customLevel = input.valueAsNumber;
  cartridge.persist("customLevel", input.valueAsNumber);
  customPulse = 119;
});
$("defaults").addEventListener("click", () => {
  held.clear();
  Object.assign(bindings, defaults);
  settingsChanged();
});
addEventListener("keydown", (event) => {
  if (
    !nes || event.defaultPrevented || event.ctrlKey || event.metaKey ||
    event.altKey ||
    event.target.closest?.(
      "input, button, summary, select, textarea, [contenteditable]",
    )
  ) return;
  const action = controls.find(([id]) => bindings[id] === event.code)?.[0];
  if (!action) return;
  event.preventDefault();
  if (action === "save" || action === "load") {
    if (!event.repeat) void (action === "save" ? save() : load());
  } else {
    held.add(event.code);
  }
});
addEventListener("keyup", (event) => held.delete(event.code));
addEventListener("blur", () => held.clear());
document.addEventListener("visibilitychange", () => {
  held.clear();
  lastFrame = undefined;
  clearAudio();
});
bindKeys();
requestAnimationFrame(tick);
accessSlot().then((value) => {
  slot = value;
  showSlot();
}).catch(() => report("Archivio IndexedDB non disponibile."));
