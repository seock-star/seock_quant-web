import { httpsCallable } from "firebase/functions";
import { functions } from "../firebase";

const memoryCache = new Map();
const pending = new Map();

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, stable(item)])
    );
  }
  return value;
}

export async function cachedCallable(
  name,
  payload,
  { ttlMs = 5 * 60 * 1000, persist = false, timeout } = {}
) {
  const key = `quant-cache:${name}:${JSON.stringify(stable(payload || {}))}`;
  const now = Date.now();
  const cached = memoryCache.get(key);
  if (cached && cached.expiresAt > now) return cached.value;
  if (persist) {
    try {
      const stored = JSON.parse(sessionStorage.getItem(key) || "null");
      if (stored?.expiresAt > now) {
        memoryCache.set(key, stored);
        return stored.value;
      }
    } catch {
      // Storage can be disabled; the request still works with memory deduplication.
    }
  }
  if (pending.has(key)) return pending.get(key);
  const request = httpsCallable(functions, name, timeout ? { timeout } : undefined);
  const promise = request(payload)
    .then((response) => {
      const entry = { value: response.data, expiresAt: Date.now() + ttlMs };
      memoryCache.set(key, entry);
      if (persist) {
        try { sessionStorage.setItem(key, JSON.stringify(entry)); } catch { /* noop */ }
      }
      return response.data;
    })
    .finally(() => pending.delete(key));
  pending.set(key, promise);
  return promise;
}

export function clearCallableCache(name = "") {
  [...memoryCache.keys()]
    .filter((key) => !name || key.includes(`:${name}:`))
    .forEach((key) => memoryCache.delete(key));
}
