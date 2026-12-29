// Parameter values, validation, and reading and writing .bicepparam files.

export const RESERVED_USERS = ['admin', 'administrator', 'root', 'user', 'test', 'guest', 'owner', 'support', 'console', 'sql', 'sys', 'adm', '1', '123', 'a', 'actuser', 'user1', 'user2', 'user3', 'user4', 'user5', 'admin1', 'admin2', 'test1', 'test2', 'test3', 'aspnet', 'backup', 'david', 'john', 'server', 'support_388945a0'];

export function cidr(text) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(String(text).trim());
  if (!m) return null;
  const octets = m.slice(1, 5).map(Number), bits = Number(m[5]);
  if (octets.some(o => o > 255) || bits > 32) return null;
  const address = octets.reduce((a, o) => a * 256 + o, 0);
  const size = 2 ** (32 - bits);
  const first = Math.floor(address / size) * size;
  return { first, last: first + size - 1, bits, exact: first === address };
}
const overlaps = (a, b) => a.first <= b.last && b.first <= a.last;
const inside = (a, b) => a.first >= b.first && a.last <= b.last;

export const PUBLIC_KEY = /^(ssh-rsa|ssh-ed25519) [A-Za-z0-9+/]+={0,3}( [^\r\n]*)?$/;

export const RULE_SOURCES = ['*', 'Internet', 'VirtualNetwork'];

export function portRange(text) {
  const m = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(String(text).trim());
  if (!m) return null;
  const from = Number(m[1]), to = Number(m[2] ?? m[1]);
  return from >= 1 && to <= 65535 && from <= to ? { from, to } : null;
}

const has = (list, keys) => list.every(n => keys.every(k => typeof n?.[k] === 'string'));
// Whether a value read from a file, a link or storage has the shape the template expects.
export function fits(name, value, fallback) {
  if (value === undefined || value === null || typeof value !== typeof fallback || Array.isArray(value) !== Array.isArray(fallback)) return false;
  if (name === 'networks') return value.length >= 1 && value.length <= 4 && has(value, ['name', 'addressPrefix', 'infraPrefix', 'storagePrefix']);
  if (name === 'inboundRules') return value.length <= 10 && has(value, ['name', 'port', 'source']);
  if (name === 'tags') return Object.values(value).every(v => typeof v === 'string');
  return true;
}

// Values saved by an older version, or typed into a link, keep the defaults wherever they do not fit.
export function adopt(template, saved) {
  const next = defaults(template);
  if (!saved || typeof saved !== 'object') return next;
  for (const [name, fallback] of Object.entries(next)) if (fits(name, saved[name], fallback)) next[name] = structuredClone(saved[name]);
  return next;
}

export function defaults(template) {
  return Object.fromEntries(Object.entries(template.parameters).map(([name, def]) => {
    const v = def.defaultValue;
    const computed = typeof v === 'string' && v.startsWith('[');
    return [name, computed || v === undefined ? '' : structuredClone(v)];
  }));
}

// Errors that would make the deployment fail. Returns [{ field, message }].
export function validate(values) {
  const errors = [];
  const bad = (field, message) => errors.push({ field, message });
  const key = values.sshPublicKey.trim();
  if (key && !PUBLIC_KEY.test(key)) bad('sshPublicKey', 'Paste one public key line starting with ssh-rsa or ssh-ed25519.');
  const user = values.adminUsername;
  if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(user)) bad('adminUsername', 'Use lower case letters, numbers, dashes or underscores, starting with a letter.');
  else if (RESERVED_USERS.includes(user)) bad('adminUsername', `Azure does not allow "${user}" as an administrator name.`);
  if (values.sshSourceAddressPrefix && !cidr(values.sshSourceAddressPrefix) && !['*', 'Internet'].includes(values.sshSourceAddressPrefix))
    bad('sshSourceAddressPrefix', 'Write the range like 203.0.113.7/32.');
  if (!/^Standard_[A-Za-z0-9_]+$/.test(values.vmSize)) bad('vmSize', 'VM sizes look like Standard_B2s.');
  const days = values.logRetentionDays;
  if (!Number.isInteger(days) || days < 30 || days > 730) bad('logRetentionDays', 'Keep logs for 30 to 730 days.');

  const nets = values.networks;
  const parsed = nets.map((n, i) => {
    const at = `networks.${i}`;
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}[A-Za-z0-9_]$/.test(n.name)) bad(`${at}.name`, 'Names are 2 to 64 letters, numbers, dots, dashes or underscores.');
    if (nets.findIndex(o => o.name.toLowerCase() === n.name.toLowerCase()) !== i) bad(`${at}.name`, 'Each network needs its own name.');
    const ranges = {};
    for (const field of ['addressPrefix', 'infraPrefix', 'storagePrefix']) {
      const r = cidr(n[field]);
      if (!r) bad(`${at}.${field}`, 'Write the range like 10.0.0.0/24.');
      else if (!r.exact) bad(`${at}.${field}`, 'The address must be the first one in its range.');
      else if (r.bits < 8 || r.bits > 29) bad(`${at}.${field}`, 'Azure accepts /8 to /29.');
      else ranges[field] = r;
    }
    const { addressPrefix: vnet, infraPrefix: a, storagePrefix: b } = ranges;
    if (vnet && a && !inside(a, vnet)) bad(`${at}.infraPrefix`, `Outside the network range ${n.addressPrefix}.`);
    if (vnet && b && !inside(b, vnet)) bad(`${at}.storagePrefix`, `Outside the network range ${n.addressPrefix}.`);
    if (a && b && overlaps(a, b)) bad(`${at}.storagePrefix`, 'Overlaps the infra subnet.');
    return vnet;
  });
  parsed.forEach((a, i) => parsed.slice(0, i).forEach((b, j) => {
    if (a && b && overlaps(a, b)) bad(`networks.${i}.addressPrefix`, `Overlaps ${nets[j].name}. Peered networks cannot share addresses.`);
  }));
  const rules = values.inboundRules || [];
  if (rules.length > 10) bad('inboundRules', 'Ten extra rules at most.');
  rules.forEach((r, i) => {
    const at = `inboundRules.${i}`;
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,60}$/.test(r.name)) bad(`${at}.name`, 'Use letters, numbers, dashes or underscores.');
    else if (r.name.toLowerCase() === 'ssh' || rules.findIndex(o => o.name.toLowerCase() === r.name.toLowerCase()) !== i) bad(`${at}.name`, 'Each rule needs its own name, other than "ssh".');
    if (!portRange(r.port)) bad(`${at}.port`, 'A port from 1 to 65535, or a range like 8000-8100.');
    const range = cidr(r.source);
    if (!RULE_SOURCES.includes(r.source) && !(range && range.exact)) bad(`${at}.source`, 'Write a range like 203.0.113.0/24, or Internet.');
  });
  const stop = values.autoShutdownTime || '';
  if (stop && !/^([01]\d|2[0-3])[0-5]\d$/.test(stop)) bad('autoShutdownTime', 'Four digits, 24-hour UTC, for example 1900.');
  for (const [k, v] of Object.entries(values.tags)) {
    if (!k || k.length > 512 || /[<>%&\\?/]/.test(k) || String(v).length > 256) bad('tags', `"${k}" is not a valid tag.`);
  }
  return errors;
}

// ---- .bicepparam
const literal = (v, indent = '') => {
  if (typeof v === 'string') return `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t').replace(/\$\{/g, '\\${')}'`;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  const inner = `${indent}  `;
  if (Array.isArray(v)) return v.length ? `[\n${v.map(x => inner + literal(x, inner)).join('\n')}\n${indent}]` : '[]';
  const entries = Object.entries(v);
  return entries.length
    ? `{\n${entries.map(([k, x]) => `${inner}${/^[A-Za-z_]\w*$/.test(k) ? k : literal(k)}: ${literal(x, inner)}`).join('\n')}\n${indent}}`
    : '{}';
};

// Only values that differ from the template defaults are written.
export function toBicepparam(template, values, { keyFromEnvironment = false } = {}) {
  const base = defaults(template);
  const lines = ["using './main.bicep'", ''];
  const key = values.sshPublicKey.trim();
  lines.push(key && !keyFromEnvironment ? `param sshPublicKey = ${literal(key)}` : "param sshPublicKey = readEnvironmentVariable('SSH_PUBLIC_KEY', '')");
  for (const name of Object.keys(template.parameters)) {
    if (name === 'sshPublicKey' || JSON.stringify(values[name]) === JSON.stringify(base[name])) continue;
    lines.push(`param ${name} = ${literal(values[name])}`);
  }
  return lines.join('\n') + '\n';
}

// Reads literal values from a .bicepparam file. Expressions (such as readEnvironmentVariable) are skipped.
export function fromBicepparam(template, text) {
  const src = String(text);
  let i = 0;
  const skip = () => { const m = /^(?:\s|,|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/.exec(src.slice(i)); i += m[0].length; };
  const take = re => { const m = re.exec(src.slice(i)); if (m) i += m[0].length; return m; };
  const string = () => {
    let s = '';
    for (i++; i < src.length && src[i] !== "'"; i++) {
      if (src[i] === '\\') { const c = src[++i]; s += { n: '\n', r: '\r', t: '\t' }[c] ?? c; } else s += src[i];
    }
    i++;
    return s;
  };
  const value = depth => {
    if (depth > 8) throw new Error('The file is nested too deeply.');
    skip();
    if (src[i] === "'") return string();
    let m;
    if ((m = take(/^-?\d+/))) return Number(m[0]);
    if ((m = take(/^(true|false)\b/))) return m[0] === 'true';
    if (src[i] === '[') {
      const list = [];
      for (i++, skip(); src[i] !== ']'; skip()) { if (i >= src.length) throw new Error('A list is not closed.'); list.push(value(depth + 1)); }
      i++;
      return list;
    }
    if (src[i] === '{') {
      const entries = [];
      for (i++, skip(); src[i] !== '}'; skip()) {
        const key = src[i] === "'" ? string() : take(/^[A-Za-z_]\w*/)?.[0];
        skip();
        if (key === undefined || src[i++] !== ':') throw new Error('An object in the file could not be read.');
        entries.push([key, value(depth + 1)]);
      }
      i++;
      return Object.fromEntries(entries);
    }
    throw new Error('expression');
  };
  const values = defaults(template), skipped = [];
  let found = 0;
  const lines = /^[ \t]*param[ \t]+([A-Za-z_]\w*)[ \t]*=/gm;
  for (let m; (m = lines.exec(src));) {
    const name = m[1];
    i = lines.lastIndex;
    if (!(name in values)) { skipped.push(name); continue; }
    try {
      const v = value(0);
      if (!fits(name, v, values[name])) { skipped.push(name); continue; }
      values[name] = v;
      found++;
      lines.lastIndex = i;
    } catch (e) {
      if (e.message !== 'expression') throw e;
      skipped.push(name);
    }
  }
  if (!found && !skipped.length) throw new Error('No parameters found. Choose a .bicepparam file for main.bicep.');
  return { values, skipped };
}
