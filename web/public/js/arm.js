// Works out what a compiled Bicep template (ARM JSON) would create for a given set of parameters.
// Covers the language features these templates use. Azure does the real evaluation at deployment time.

function parse(src) {
  let i = 0;
  const ws = () => { while (src[i] === ' ') i++; };
  const expect = c => { ws(); if (src[i++] !== c) throw new Error(`Cannot read expression: ${src}`); };
  function value() {
    ws();
    let node;
    if (src[i] === "'") {
      let s = '';
      for (i++; ; i++) {
        if (i >= src.length) throw new Error(`Unterminated string: ${src}`);
        if (src[i] === "'") { if (src[i + 1] === "'") i++; else break; }
        s += src[i];
      }
      i++;
      node = { lit: s };
    } else if (/[-\d]/.test(src[i])) {
      const m = /^-?\d+/.exec(src.slice(i))[0];
      i += m.length;
      node = { lit: Number(m) };
    } else {
      const m = /^[A-Za-z_][\w]*/.exec(src.slice(i));
      if (!m) throw new Error(`Cannot read expression: ${src}`);
      i += m[0].length;
      expect('(');
      const args = [];
      ws();
      if (src[i] !== ')') do { args.push(value()); ws(); } while (src[i] === ',' && ++i);
      expect(')');
      node = { fn: m[0], args };
    }
    for (;;) {
      ws();
      if (src[i] === '.') {
        const m = /^[\w$]+/.exec(src.slice(++i))[0];
        i += m.length;
        node = { get: node, key: { lit: m } };
      } else if (src[i] === '[') {
        i++;
        const key = value();
        expect(']');
        node = { get: node, key };
      } else return node;
    }
  }
  return value();
}

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const format = (f, ...args) => f.replace(/\{(\d+)\}/g, (_, n) => String(args[n]));
const resourcePath = (type, names) => {
  const [provider, ...types] = type.split('/');
  return `/providers/${provider}/` + types.map((t, i) => `${t}/${names[i]}`).join('/');
};

const FUNCTIONS = {
  format, concat: (...a) => Array.isArray(a[0]) ? a.flat() : a.join(''),
  createArray: (...a) => a,
  createObject: (...a) => Object.fromEntries(Array.from({ length: a.length / 2 }, (_, i) => [a[2 * i], a[2 * i + 1]])),
  length: v => isObject(v) ? Object.keys(v).length : v.length,
  empty: v => v === null || v === undefined || (isObject(v) ? Object.keys(v).length === 0 : v.length === 0),
  range: (start, count) => Array.from({ length: count }, (_, i) => start + i),
  add: (a, b) => a + b, sub: (a, b) => a - b, mul: (a, b) => a * b, div: (a, b) => Math.trunc(a / b), mod: (a, b) => a % b,
  less: (a, b) => a < b, greater: (a, b) => a > b, lessOrEquals: (a, b) => a <= b, greaterOrEquals: (a, b) => a >= b,
  equals: (a, b) => JSON.stringify(a) === JSON.stringify(b), not: a => !a, and: (...a) => a.every(Boolean), or: (...a) => a.some(Boolean),
  true: () => true, false: () => false, null: () => null, json: v => JSON.parse(v), string: v => typeof v === 'string' ? v : JSON.stringify(v),
  union: (...a) => Array.isArray(a[0]) ? [...new Set(a.flat())] : Object.assign({}, ...a),
  toLower: s => s.toLowerCase(), toUpper: s => s.toUpperCase(),
  // Azure computes a 13 character hash from the resource group, so the real value is not known here.
  uniqueString: () => '<unique>',
  resourceGroup: () => ({ id: '/resourceGroups/<group>', location: '<resource group location>', name: '<group>' }),
  resourceId: (type, ...names) => resourcePath(type, names),
};

function evaluateDeployment(template, given, out, module) {
  const symbolic = !Array.isArray(template.resources);
  const declared = symbolic ? Object.entries(template.resources) : template.resources.map((r, i) => [r.name ?? i, r]);
  const params = new Map(), vars = new Map(), modules = new Map();
  const copies = [];

  function param(name) {
    if (!params.has(name)) {
      const def = template.parameters?.[name];
      if (!def) throw new Error(`Unknown parameter ${name}`);
      params.set(name, name in given ? given[name] : def.defaultValue !== undefined ? expand(def.defaultValue) : null);
    }
    return params.get(name);
  }
  function variable(name) {
    if (!vars.has(name)) {
      const loop = template.variables?.copy?.find(c => c.name === name);
      vars.set(name, loop ? iterate(loop.name, ev(loop.count), () => expand(loop.input)) : expand(template.variables[name]));
    }
    return vars.get(name);
  }
  function iterate(name, count, make) {
    return Array.from({ length: count }, (_, index) => {
      copies.push({ name, index });
      try { return make(index); } finally { copies.pop(); }
    });
  }

  function run(node) {
    if ('lit' in node) return node.lit;
    if (node.get) {
      const target = run(node.get), key = run(node.key);
      return target === null || target === undefined ? null : target[key] ?? null;
    }
    const { fn, args } = node;
    if (fn === 'if') return run(args[0]) ? run(args[1]) : run(args[2]);
    const v = args.map(run);
    if (fn === 'parameters') return param(v[0]);
    if (fn === 'variables') return variable(v[0]);
    if (fn === 'copyIndex') {
      const named = typeof v[0] === 'string';
      const frame = named ? copies.findLast(c => c.name === v[0]) : copies.at(-1);
      return frame.index + ((named ? v[1] : v[0]) || 0);
    }
    if (fn === 'reference') return outputsOf(v[0]);
    if (!(fn in FUNCTIONS)) throw new Error(`The viewer does not support the function ${fn}().`);
    return FUNCTIONS[fn](...v);
  }
  const ev = v => typeof v === 'string' && v.startsWith('[') && v.endsWith(']')
    ? (v.startsWith('[[') ? v.slice(1) : run(parse(v.slice(1, -1)))) : v;

  function expand(v) {
    if (Array.isArray(v)) return v.map(expand);
    if (!isObject(v)) return ev(v);
    const result = {};
    for (const [k, value] of Object.entries(v)) {
      if (k === 'copy' && Array.isArray(value)) {
        for (const c of value) result[c.name] = iterate(c.name, ev(c.count), () => expand(c.input));
      } else result[k] = expand(value);
    }
    return result;
  }

  // Deploy one module (once), on demand, so references to its outputs work in any order.
  function deploy(key) {
    if (modules.has(key)) return modules.get(key);
    const [, res] = declared.find(([k]) => k === key);
    let result = { skipped: true, outputs: {} };
    if (res.condition === undefined || ev(res.condition)) {
      const name = ev(res.name);
      const inner = Object.fromEntries(Object.entries(res.properties.parameters || {}).map(([k, p]) => [k, expand(p).value]));
      result = { outputs: evaluateDeployment(res.properties.template, inner, out, name) };
    }
    modules.set(key, result);
    return result;
  }
  function outputsOf(ref) {
    const found = declared.find(([k, r]) => r.type === 'Microsoft.Resources/deployments'
      && (k === ref || String(ref).endsWith(`/deployments/${ev(r.name)}`)));
    if (!found) throw new Error(`The viewer cannot resolve a reference to ${ref}.`);
    return { outputs: deploy(found[0]).outputs };
  }

  for (const [key, res] of declared) {
    if (res.existing) continue;
    if (res.type === 'Microsoft.Resources/deployments') { deploy(key); continue; }
    const make = () => {
      if (res.condition !== undefined && !ev(res.condition)) return;
      const { copy, condition, dependsOn, type, apiVersion, scope, name, ...body } = res;
      const full = String(ev(name));
      const target = scope === undefined ? null : ev(scope);
      out.push({ type, apiVersion, name: full, scope: target, module, symbol: symbolic ? key : null, ...expand(body) });
    };
    if (res.copy) iterate(res.copy.name, ev(res.copy.count), make); else make();
  }

  const outputs = {};
  for (const [k, o] of Object.entries(template.outputs || {}))
    outputs[k] = { value: o.copy ? iterate(k, ev(o.copy.count), () => expand(o.copy.input)) : expand(o.value) };
  return outputs;
}

export function evaluate(template, params) {
  const resources = [];
  evaluateDeployment(template, params, resources, 'main');
  return resources;
}
