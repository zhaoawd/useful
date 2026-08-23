import { createHash, randomUUID } from "node:crypto";

export function sha256(...parts) {
  const h = createHash("sha256");
  for (const p of parts) h.update(typeof p === "string" ? p : Buffer.from(p ?? ""));
  return h.digest("hex");
}

export function sha256File(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

/** 稳定序列化：对象按 key 排序，供哈希使用。 */
export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

export function newId(prefix) {
  return `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
}

export function nowIso() {
  return new Date().toISOString();
}
