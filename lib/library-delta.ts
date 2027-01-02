/* Per-item library delta saves.
 *
 * A whole-catalog PUT (plus the base copy for merging) hits the body cap
 * early on large catalogs. The common save — same base version the
 * client loaded — only needs the items that changed. computeDelta diffs
 * base -> next per collection of items; applyDelta replays it onto the
 * stored library. If the stored version moved on, the server answers
 * 409 and the client falls back to the full three-way merge PUT, so a
 * delta can never fork or clobber another tab. Pure: no DOM/DB imports,
 * exercised directly by tests/fresh.test.mjs. */
import type { Library } from "./types";

export const DELTA_SECTIONS = [
  "photos", "collections", "presets", "publishQueue", "coverCrops",
  "sharedAlbums", "backups", "trash",
] as const;
export type DeltaSection = (typeof DELTA_SECTIONS)[number];

export type LibraryDelta = {
  baseVersion: number;
  catalogName?: string;
  sections: Partial<Record<DeltaSection, {
    upsert: Record<string, unknown>[];
    remove: string[];
    order?: string[];
  }>>;
};

const keyOf = (section: DeltaSection, item: any): string =>
  section === "coverCrops"
    ? `${item?.targetType}:${item?.targetId}`
    : String(item?.id ?? "");

const itemsOf = (lib: Library, section: DeltaSection): any[] =>
  (Array.isArray((lib as any)[section]) ? (lib as any)[section] : []);

/** Strip payloads the server never stores (data-URL srcs when a private
 *  pathname exists, smart previews) so deltas stay small. */
export function stripForWire(lib: Library): Library {
  const stripPhoto = (p: any) => {
    if (!p || typeof p !== "object") return p;
    const { smartPreview, ...rest } = p;
    if (rest.pathname && typeof rest.src === "string" && rest.src.startsWith("data:"))
      rest.src = `/api/photo?path=${encodeURIComponent(rest.pathname)}`;
    return rest;
  };
  return {
    ...lib,
    photos: itemsOf(lib, "photos").map(stripPhoto),
    trash: itemsOf(lib, "trash").map(stripPhoto),
  };
}

export function computeDelta(
  base: Library, next: Library, baseVersion: number,
): LibraryDelta {
  const b = stripForWire(base);
  const n = stripForWire(next);
  const delta: LibraryDelta = { baseVersion, sections: {} };
  if (b.catalogName !== n.catalogName) delta.catalogName = n.catalogName;
  for (const section of DELTA_SECTIONS) {
    const baseItems = itemsOf(b, section);
    const nextItems = itemsOf(n, section);
    const baseByKey = new Map(baseItems.map((it) => [keyOf(section, it), it]));
    const nextKeys = new Set(nextItems.map((it) => keyOf(section, it)));
    const upsert = nextItems.filter((it) => {
      const prev = baseByKey.get(keyOf(section, it));
      return !prev || JSON.stringify(prev) !== JSON.stringify(it);
    });
    const remove = baseItems
      .map((it) => keyOf(section, it))
      .filter((k) => k && !nextKeys.has(k));
    const orderChanged = baseItems.length !== nextItems.length
      || baseItems.some((it, i) => keyOf(section, it) !== keyOf(section, nextItems[i]));
    if (upsert.length || remove.length || orderChanged) {
      delta.sections[section] = {
        upsert, remove,
        ...(orderChanged ? { order: nextItems.map((it) => keyOf(section, it)) } : {}),
      };
    }
  }
  return delta;
}

export const deltaIsEmpty = (delta: LibraryDelta): boolean =>
  delta.catalogName === undefined
  && Object.values(delta.sections).every(
    (s) => !s || (!s.upsert.length && !s.remove.length && !s.order));

export function applyDelta(current: Library, delta: LibraryDelta): Library {
  const out: any = { ...current };
  if (typeof delta.catalogName === "string") out.catalogName = delta.catalogName;
  for (const section of DELTA_SECTIONS) {
    const change = delta.sections?.[section];
    if (!change) continue;
    const remove = new Set(Array.isArray(change.remove) ? change.remove.map(String) : []);
    const byKey = new Map<string, any>();
    for (const item of itemsOf(current, section)) {
      const k = keyOf(section, item);
      if (!remove.has(k)) byKey.set(k, item);
    }
    for (const item of Array.isArray(change.upsert) ? change.upsert : []) {
      const k = keyOf(section, item);
      if (k) byKey.set(k, item);
    }
    let items = [...byKey.values()];
    if (Array.isArray(change.order) && change.order.length) {
      const rank = new Map(change.order.map((k, i) => [String(k), i]));
      items = items.sort((x, y) =>
        (rank.get(keyOf(section, x)) ?? Number.MAX_SAFE_INTEGER)
        - (rank.get(keyOf(section, y)) ?? Number.MAX_SAFE_INTEGER));
    }
    out[section] = items;
  }
  return out as Library;
}

/** Rough wire size, so the client can choose delta vs full honestly. */
export const deltaBytes = (delta: LibraryDelta): number =>
  new TextEncoder().encode(JSON.stringify(delta)).length;

const SECTION_CAPS: Record<DeltaSection, number> = {
  photos: 10000, collections: 500, presets: 500, publishQueue: 1000,
  coverCrops: 1000, sharedAlbums: 200, backups: 100, trash: 2000,
};
/** Shape/cap validation for an untrusted delta before it is applied.
 *  Returns an error string, or "" when the delta is well-formed. */
export function validateDelta(delta: any): string {
  if (!delta || typeof delta !== "object") return "delta missing";
  if (!Number.isFinite(Number(delta.baseVersion))) return "baseVersion";
  if (delta.catalogName !== undefined &&
      (typeof delta.catalogName !== "string" || delta.catalogName.length > 120))
    return "catalogName";
  const sections = delta.sections;
  if (!sections || typeof sections !== "object" || Array.isArray(sections))
    return "sections";
  for (const [name, change] of Object.entries<any>(sections)) {
    if (!(DELTA_SECTIONS as readonly string[]).includes(name)) return `section ${name}`;
    if (!change || typeof change !== "object") return `section ${name}`;
    const cap = SECTION_CAPS[name as DeltaSection];
    const upsert = change.upsert ?? [];
    const remove = change.remove ?? [];
    const order = change.order;
    if (!Array.isArray(upsert) || upsert.length > cap) return `${name} upsert`;
    if (!Array.isArray(remove) || remove.length > cap) return `${name} remove`;
    if (order !== undefined && (!Array.isArray(order) || order.length > cap))
      return `${name} order`;
    const seen = new Set<string>();
    for (const item of upsert) {
      if (!item || typeof item !== "object" || Array.isArray(item)) return `${name} item`;
      const key = keyOf(name as DeltaSection, item);
      if (!key || key.length > 300 || seen.has(key)) return `${name} key`;
      seen.add(key);
    }
    for (const key of [...remove, ...(order || [])]) {
      if (typeof key !== "string" || !key || key.length > 300) return `${name} key`;
    }
  }
  return "";
}
