// Address arithmetic for the address planner.
import { cidr } from './params.js';

export const size = bits => 2 ** (32 - bits);
// Azure keeps five addresses of every subnet for itself.
export const usable = bits => Math.max(0, size(bits) - 5);
export const dotted = n => [n / 2 ** 24, n / 2 ** 16, n / 2 ** 8, n].map(v => Math.floor(v) % 256).join('.');
export const text = (first, bits) => `${dotted(first)}/${bits}`;

// The first aligned block of the given size inside `range` that overlaps nothing in `used`.
export function nextFree(range, used, bits) {
  if (bits < range.bits || bits > 32) return null;
  const step = size(bits);
  for (let first = range.first; first + step - 1 <= range.last;) {
    const hit = used.find(u => first <= u.last && u.first <= first + step - 1);
    if (!hit) return text(first, bits);
    first = Math.ceil((hit.last + 1) / step) * step;
  }
  return null;
}

// What a network's address space holds: its subnets in order, with the gaps between them.
export function layout(net) {
  const space = cidr(net.addressPrefix);
  if (!space) return null;
  const subnets = [['infra', net.infraPrefix], ['storage', net.storagePrefix]]
    .map(([name, prefix]) => ({ name, prefix, range: cidr(prefix) }))
    .filter(s => s.range && s.range.first >= space.first && s.range.last <= space.last)
    .sort((a, b) => a.range.first - b.range.first);
  const parts = [];
  let at = space.first;
  for (const s of subnets) {
    if (s.range.first > at) parts.push({ name: 'free', first: at, count: s.range.first - at });
    parts.push({ name: s.name, prefix: s.prefix, first: s.range.first, count: size(s.range.bits), usable: usable(s.range.bits) });
    at = Math.max(at, s.range.last + 1);
  }
  if (space.last >= at) parts.push({ name: 'free', first: at, count: space.last - at + 1 });
  const used = subnets.map(s => s.range);
  return { space, total: size(space.bits), parts, free: parts.filter(p => p.name === 'free').reduce((a, p) => a + p.count, 0), next: nextFree(space, used, Math.max(24, space.bits)) };
}

// Fresh, non-overlapping ranges for every network, keeping the names.
export function replan(networks, subnetBits = 24) {
  return networks.map((n, i) => {
    const space = cidr(`10.${i}.0.0/16`);
    const infra = nextFree(space, [], subnetBits);
    const storage = nextFree(space, [cidr(infra)], subnetBits);
    return { name: n.name, addressPrefix: `10.${i}.0.0/16`, infraPrefix: infra, storagePrefix: storage };
  });
}
