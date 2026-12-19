const prefix = "cocciasecca.tetris-nes.v1";

export function readPreference(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(`${prefix}.${key}`)) ?? fallback;
  } catch {
    return fallback;
  }
}

export function writePreference(key, value) {
  localStorage.setItem(`${prefix}.${key}`, JSON.stringify(value));
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(prefix, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("save");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function accessSlot(value) {
  const db = await openDatabase();
  const writing = value !== undefined;
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(
        "save",
        writing ? "readwrite" : "readonly",
      );
      const store = transaction.objectStore("save");
      const request = writing ? store.put(value, "slot") : store.get("slot");
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("Operazione annullata."));
    });
  } finally {
    db.close();
  }
}
