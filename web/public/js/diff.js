// What would differ between two sets of resources: added, removed and changed settings.
const key = r => `${r.type}|${r.name}`;
const IGNORE = new Set(['type', 'name', 'module', 'symbol', 'apiVersion', 'scope']);

function flatten(value, path, out) {
  if (value !== null && typeof value === 'object' && Object.keys(value).length) {
    for (const [k, v] of Object.entries(value)) flatten(v, path ? `${path}.${k}` : k, out);
  } else if (value !== null && value !== undefined && !(typeof value === 'object' && !Object.keys(value).length)) out.set(path, typeof value === 'object' ? JSON.stringify(value) : String(value));
  return out;
}
const fields = r => flatten(Object.fromEntries(Object.entries(r).filter(([k]) => !IGNORE.has(k))), '', new Map());

export function diffResources(before, after) {
  const old = new Map(before.map(r => [key(r), r])), now = new Map(after.map(r => [key(r), r]));
  const added = after.filter(r => !old.has(key(r))), removed = before.filter(r => !now.has(key(r)));
  const changed = [];
  for (const r of after) {
    const was = old.get(key(r));
    if (!was) continue;
    const a = fields(was), b = fields(r);
    const list = [...new Set([...a.keys(), ...b.keys()])].filter(k => a.get(k) !== b.get(k)).map(path => ({ path, from: a.get(path), to: b.get(path) }));
    if (list.length) changed.push({ name: r.name, type: r.type, fields: list });
  }
  return { added, removed, changed };
}
