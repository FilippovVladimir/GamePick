const memory = new Map();

export function readStored(key, fallback, area = "localStorage") {
  try {
    if (memory.has(key)) return memory.get(key);
    const value = window[area].getItem(key);
    return value === null ? fallback : JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function writeStored(key, value, area = "localStorage") {
  try {
    window[area].setItem(key, JSON.stringify(value));
    memory.delete(key);
    return true;
  } catch {
    memory.set(key, value);
    return false;
  }
}
