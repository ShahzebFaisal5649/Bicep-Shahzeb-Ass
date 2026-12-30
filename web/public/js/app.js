// The planner: parameter form, 3D topology, and the review tabs.
import { evaluate } from './arm.js';
import { adopt, defaults, fits, validate, toBicepparam, fromBicepparam } from './params.js';
import { securityChecks, costNotes } from './checks.js';
import { createScene, topology } from './scene.js';
import { endpoints, reach } from './reach.js';
import { layout, replan, dotted } from './ipam.js';
import { diffResources } from './diff.js';
import { report } from './report.js';
import { PRESETS } from './presets.js';

const STORE = 'bicep-planner', DESIGNS = 'bicep-planner-designs';
const $ = id => document.getElementById(id);

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false));
  return el;
}
function toast(message) {
  const t = $('toast');
  t.textContent = message;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), 3200);
}
const copy = async (value, what) => {
  try { await navigator.clipboard.writeText(value); toast(`${what} copied.`); }
  catch { toast('Copying is blocked by the browser. Select the text and copy it.'); }
};
const download = (name, content, type = 'text/plain') => {
  const url = URL.createObjectURL(new Blob([content], { type }));
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
const store = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } };
const load = key => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const short = t => t.split('/').slice(1).join('/');
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

let template, sources, values, scene, resources = [], errors = [], selected = null, tab = 'checks';
let keyFromEnvironment = false;
let question = { from: 'internet', to: '', port: 22, sourceIp: '' }, answer = null;
let compareWith = 'defaults', planBits = 24;
let past = [], future = [], recorded = null, recordTimer = 0;

const encode = v => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(v)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const decode = s => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))));

// ---- parameter form, built from the template's own parameter definitions
const LABELS = { location: 'Region', adminUsername: 'Administrator name', sshPublicKey: 'SSH public key', sshSourceAddressPrefix: 'Allow SSH from', vmSize: 'VM size', networks: 'Networks', deployPublicIps: 'Public IP addresses', deployNatGateway: 'NAT gateway', allowVmStorageAccess: 'VMs may reach their storage', inboundRules: 'Other inbound rules', autoShutdownTime: 'Daily shutdown (UTC, HHMM)', storageSku: 'Storage redundancy', enableMonitoring: 'Monitoring', logRetentionDays: 'Keep logs (days)', tags: 'Tags' };
const GROUPS = [['Network', ['networks', 'sshSourceAddressPrefix', 'inboundRules', 'deployPublicIps', 'deployNatGateway']], ['Machines', ['adminUsername', 'sshPublicKey', 'vmSize', 'autoShutdownTime']], ['Data and logs', ['storageSku', 'allowVmStorageAccess', 'enableMonitoring', 'logRetentionDays']], ['Deployment', ['location', 'tags']]];
const SUGGEST = { location: ['eastus', 'westeurope', 'uksouth', 'centralindia', 'southeastasia', 'uaenorth'], vmSize: ['Standard_B2s', 'Standard_B2ms', 'Standard_D2s_v5', 'Standard_D4s_v5'], autoShutdownTime: ['1700', '1900', '2200'] };
const PLACEHOLDER = { location: 'same as the resource group', sshSourceAddressPrefix: 'closed, or 203.0.113.7/32', autoShutdownTime: 'never, or 1900' };

function field(name) {
  const def = template.parameters[name];
  const help = def.metadata?.description;
  const id = `f-${name}`;
  const wrap = (control, extra) => h('div', { class: 'field', 'data-field': name },
    h('label', { for: id }, LABELS[name] || name), control, h('p', { class: 'error', 'data-error': name }), extra, help && h('small', null, help));

  if (name === 'networks') return networksField(help);
  if (name === 'inboundRules') return rulesField(help);
  if (name === 'tags') {
    const box = h('textarea', { id, rows: 3, spellcheck: false, placeholder: 'environment=test\nowner=platform', value: Object.entries(values.tags).map(([k, v]) => `${k}=${v}`).join('\n'),
      oninput: () => { values.tags = Object.fromEntries(box.value.split('\n').map(l => l.trim()).filter(Boolean).map(l => { const at = l.indexOf('='); return at < 0 ? [l, ''] : [l.slice(0, at).trim(), l.slice(at + 1).trim()]; })); changed(); } });
    return wrap(box);
  }
  if (name === 'sshPublicKey') {
    const box = h('textarea', { id, rows: 3, spellcheck: false, placeholder: 'ssh-ed25519 AAAA... you@laptop', value: values[name],
      oninput: () => {
        if (/PRIVATE KEY/.test(box.value)) { box.value = ''; toast('That is a private key. It was removed. Paste the .pub file instead.'); }
        values[name] = box.value.trim();
        changed();
      } });
    return wrap(box, h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: keyFromEnvironment, onchange: e => { keyFromEnvironment = e.target.checked; changed(); } }), 'Read it from SSH_PUBLIC_KEY instead of writing it in the file'));
  }
  if (def.type === 'bool') return h('div', { class: 'field', 'data-field': name },
    h('label', { class: 'switch' }, h('input', { id, type: 'checkbox', role: 'switch', checked: values[name], onchange: e => { values[name] = e.target.checked; changed(); } }), h('i', { 'aria-hidden': 'true' }), LABELS[name] || name),
    help && h('small', null, help));
  if (def.allowedValues) {
    const select = h('select', { id, onchange: () => { values[name] = select.value; changed(); } }, def.allowedValues.map(v => h('option', { value: v }, v)));
    select.value = values[name];
    return wrap(select);
  }
  if (def.type === 'int') return wrap(h('input', { id, type: 'number', min: def.minValue, max: def.maxValue, value: values[name], oninput: e => { values[name] = e.target.value === '' ? NaN : Number(e.target.value); changed(); } }));
  const list = SUGGEST[name] && h('datalist', { id: `${id}-list` }, SUGGEST[name].map(v => h('option', { value: v })));
  return wrap(h('input', { id, type: 'text', value: values[name], placeholder: PLACEHOLDER[name] || '', spellcheck: false, autocomplete: 'off', list: list ? `${id}-list` : undefined,
    oninput: e => { values[name] = e.target.value.trim(); changed(); } }), list);
}

const cell = (list, i, k, label, item) => h('label', null, h('span', null, label),
  h('input', { type: 'text', value: item[k], spellcheck: false, autocomplete: 'off', 'data-input': `${list}.${i}.${k}`, oninput: e => { item[k] = e.target.value.trim(); changed(); } }),
  h('p', { class: 'error', 'data-error': `${list}.${i}.${k}` }));

function networksField(help) {
  const rows = values.networks.map((net, i) => h('fieldset', { class: 'net' },
    h('legend', null, `Network ${i + 1}`),
    values.networks.length > 1 && h('button', { type: 'button', class: 'remove', 'aria-label': `Remove network ${i + 1}`, onclick: () => { values.networks.splice(i, 1); form(); changed(); } }, 'Remove'),
    [['name', 'Name'], ['addressPrefix', 'Address space'], ['infraPrefix', 'Infra subnet'], ['storagePrefix', 'Storage subnet']].map(([k, label]) => cell('networks', i, k, label, net))));
  return h('div', { class: 'field', 'data-field': 'networks' }, h('small', null, help), rows,
    h('button', { type: 'button', class: 'btn add', disabled: values.networks.length >= template.parameters.networks.maxLength, onclick: addNetwork }, 'Add a network'));
}

function rulesField(help) {
  const add = (name, port) => {
    let n = name;
    for (let i = 2; values.inboundRules.some(r => r.name === n); i++) n = `${name}${i}`;
    values.inboundRules.push({ name: n, port, source: 'Internet' });
    form();
    changed();
  };
  const full = values.inboundRules.length >= template.parameters.inboundRules.maxLength;
  return h('div', { class: 'field', 'data-field': 'inboundRules' }, h('span', { class: 'title' }, LABELS.inboundRules), h('small', null, help),
    values.inboundRules.map((rule, i) => h('fieldset', { class: 'net' },
      h('legend', null, `Rule ${i + 1}`),
      h('button', { type: 'button', class: 'remove', 'aria-label': `Remove rule ${i + 1}`, onclick: () => { values.inboundRules.splice(i, 1); form(); changed(); } }, 'Remove'),
      [['name', 'Name'], ['port', 'Port'], ['source', 'From']].map(([k, label]) => cell('inboundRules', i, k, label, rule)))),
    h('div', { class: 'row' }, [['https', '443'], ['http', '80'], ['custom', '8080']].map(([name, port]) =>
      h('button', { type: 'button', class: 'chip', disabled: full, onclick: () => add(name, port) }, `Add ${name === 'custom' ? 'another port' : name.toUpperCase()}`))));
}

function addNetwork() {
  const used = new Set(values.networks.map(n => Number(n.addressPrefix.split('.')[1])));
  const names = new Set(values.networks.map(n => n.name.toLowerCase()));
  let octet = 0, number = 1;
  while (used.has(octet)) octet++;
  while (names.has(`vnet${number}`)) number++;
  values.networks.push({ name: `vnet${number}`, addressPrefix: `10.${octet}.0.0/16`, infraPrefix: `10.${octet}.0.0/24`, storagePrefix: `10.${octet}.1.0/24` });
  form();
  changed();
}

function form() {
  const el = $('params');
  const scroll = el.scrollTop;
  el.replaceChildren(
    h('div', { class: 'file-tools' },
      h('button', { type: 'button', class: 'btn', onclick: () => $('import').click() }, 'Open .bicepparam'),
      h('button', { type: 'button', class: 'btn', onclick: () => { replace(defaults(template), false); toast('Back to the template defaults.'); } }, 'Defaults'),
      h('input', { id: 'import', type: 'file', accept: '.bicepparam,.txt', hidden: true, onchange: importFile })),
    ...GROUPS.map(([title, names]) => h('section', null, h('h2', null, title), names.filter(n => n in template.parameters).map(field))),
    // Anything added to the template later still gets a field.
    Object.keys(template.parameters).filter(n => !GROUPS.some(g => g[1].includes(n))).map(field));
  el.scrollTop = scroll;
  showErrors();
}

function replace(next, fromEnvironment = keyFromEnvironment) {
  values = next;
  keyFromEnvironment = fromEnvironment;
  selected = null;
  form();
  changed();
}

async function importFile(e) {
  const file = e.target.files[0];
  if (!file) return;
  try {
    if (file.size > 100000) throw new Error('That file is too large to be a parameter file.');
    const out = fromBicepparam(template, await file.text());
    replace(out.values);
    toast(out.skipped.length ? `Opened. Not read: ${out.skipped.join(', ')}.` : 'Parameter file opened.');
  } catch (err) { toast(err.message); }
  e.target.value = '';
}

function showErrors() {
  document.querySelectorAll('[data-error]').forEach(el => {
    el.textContent = errors.filter(e => e.field === el.dataset.error).map(e => e.message).join(' ');
    el.previousElementSibling?.setAttribute('aria-invalid', el.textContent ? 'true' : 'false');
  });
}

// ---- undo and redo
const snapshot = () => JSON.stringify({ values, keyFromEnvironment });
function record() {
  clearTimeout(recordTimer);
  recordTimer = 0;
  const now = snapshot();
  if (now === recorded) return;
  if (recorded !== null) { past.push(recorded); if (past.length > 100) past.shift(); future = []; }
  recorded = now;
  historyButtons();
}
function historyButtons() {
  $('undo').disabled = !past.length && !recordTimer;
  $('redo').disabled = !future.length;
}
function travel(back) {
  if (recordTimer) record();
  const from = back ? past : future;
  if (!from.length) return;
  (back ? future : past).push(recorded);
  recorded = from.pop();
  const state = JSON.parse(recorded);
  values = state.values;
  keyFromEnvironment = state.keyFromEnvironment;
  form();
  changed(false);
  historyButtons();
}

// ---- recalculate
const evaluated = v => {
  const given = { ...v };
  // Empty means "use the template default" for the region, and a placeholder keeps the key out of the picture.
  if (!given.location) delete given.location;
  given.sshPublicKey = '<your public key>';
  return evaluate(template, given);
};

function changed(remember = true) {
  errors = validate(values);
  showErrors();
  const blocked = $('blocked');
  if (errors.length) {
    blocked.hidden = false;
    blocked.textContent = `${plural(errors.length, 'problem')} to fix. The picture shows your last working settings. ${errors[0].message}`;
  } else {
    blocked.hidden = true;
    resources = evaluated(values);
    scene?.update(topology(resources));
    selected = selected && resources.find(r => r.type === selected.type && r.name === selected.name) || null;
    $('summary').textContent = `${resources.length} resources, ${plural(values.networks.length, 'network')}`;
    store(STORE, { values, keyFromEnvironment });
    if (answer) ask();
  }
  if (remember) {
    clearTimeout(recordTimer);
    recordTimer = setTimeout(record, 600);
    historyButtons();
  }
  drawTab();
}

// ---- tabs
const TABS = [['checks', 'Checks'], ['reach', 'Reach'], ['addresses', 'Addresses'], ['changes', 'Compare'], ['resource', 'Resources'], ['cost', 'Cost'], ['output', 'Deploy']];

function sourceOf(resource) {
  const file = { main: 'main.bicep', network: 'network/vnet.bicep', compute: 'compute/vm.bicep', storage: 'storage/storage.bicep', monitoring: 'monitoring/monitor.bicep' }[resource.module];
  const lines = sources[file]?.split('\n') || [];
  const starts = lines.flatMap((l, i) => l.startsWith('resource ') && l.includes(`'${resource.type}@`) && !l.includes(' existing ') ? [i] : []);
  // NAT public addresses and VM public addresses share a type; pick the block that names this one.
  const start = starts.find(i => resource.name.includes('-nat') ? lines[i].includes('nat') : !lines[i].includes('nat')) ?? starts[0];
  if (start === undefined) return { file, code: sources[file] || '' };
  const end = lines.findIndex((l, i) => i > start && (l === '}' || l === ']'));
  return { file, code: lines.slice(start, end + 1).join('\n') };
}

function resourceTab() {
  const list = h('ul', { class: 'resources' }, resources.map(r => h('li', null, h('button', { type: 'button', 'aria-pressed': r === selected ? 'true' : 'false',
    onclick: () => { selected = r === selected ? null : r; drawTab(); } }, h('b', null, r.name), h('span', null, short(r.type))))));
  if (!selected) return [h('p', { class: 'note' }, 'Everything these parameters create. Pick one here or in the picture.'), list];
  const { type, apiVersion, name, module, symbol, ...body } = selected;
  const source = sourceOf(selected);
  return [
    h('button', { type: 'button', class: 'chip', onclick: () => { selected = null; drawTab(); } }, 'All resources'),
    h('h3', null, name), h('p', { class: 'note' }, `${type}, API ${apiVersion}`),
    h('h4', null, 'Resolved settings'), h('pre', null, JSON.stringify(body, (k, v) => v === null ? undefined : v, 2)),
    h('h4', null, `Source: ${source.file}`), h('pre', null, source.code),
  ];
}

function checksTab() {
  const checks = securityChecks(resources);
  const count = level => checks.filter(c => c.level === level).length;
  const words = { high: 'Fix', warn: 'Review', info: 'Note', pass: 'OK' };
  return [
    h('p', { class: 'score' }, h('b', { class: count('high') ? 'high' : count('warn') ? 'warn' : 'pass' }, count('high') + count('warn')), ` to look at, ${count('pass')} passed`),
    h('ul', { class: 'checks' }, checks.map((c, i) => h('li', { class: c.level, style: `--i:${i}` }, h('em', null, words[c.level]), h('div', null, h('b', null, c.title), h('p', null, c.detail))))),
    h('p', { class: 'note' }, 'Rough guidance on the settings these templates control. It is not a security audit.'),
  ];
}

function ask() {
  answer = reach(resources, question);
  scene?.trace(answer.path, answer.verdict);
}
function reachTab() {
  const { vms, stores } = endpoints(resources);
  const froms = [['internet', 'The internet'], ...vms.map(n => [`vm:${n}`, n])];
  const tos = [...vms.map(n => [`vm:${n}`, n]), ...stores.map((n, i) => [`store:${n}`, `storage account ${i + 1}`]), ['internet', 'The internet']];
  if (!froms.some(f => f[0] === question.from)) question.from = 'internet';
  if (!tos.some(t => t[0] === question.to)) question.to = tos[0]?.[0] || 'internet';
  const pick = (id, label, options, key) => {
    const select = h('select', { id, onchange: () => { question[key] = select.value; answer = null; scene?.trace([]); drawTab(); } }, options.map(([v, t]) => h('option', { value: v }, t)));
    select.value = question[key];
    return h('div', { class: 'field' }, h('label', { for: id }, label), select);
  };
  const vmTarget = question.to.startsWith('vm:');
  return [
    h('p', { class: 'note' }, 'Ask whether one thing can reach another. The answer follows public addresses, security group rules, peering and the storage firewall, and is drawn in the picture.'),
    h('form', { onsubmit: e => { e.preventDefault(); if (errors.length) return toast('Fix the settings first.'); ask(); drawTab(); if (matchMedia('(max-width:1100px)').matches) $('view').scrollIntoView({ behavior: 'smooth' }); } },
      pick('r-from', 'From', froms, 'from'),
      question.from === 'internet' && h('div', { class: 'field' }, h('label', { for: 'r-ip' }, 'Source address'), h('input', { id: 'r-ip', type: 'text', value: question.sourceIp, placeholder: '198.51.100.10', autocomplete: 'off', oninput: e => { question.sourceIp = e.target.value; answer = null; } })),
      pick('r-to', 'To', tos, 'to'),
      vmTarget && h('div', { class: 'field' }, h('label', { for: 'r-port' }, 'TCP port'), h('input', { id: 'r-port', type: 'number', min: 1, max: 65535, value: question.port, oninput: e => { question.port = Number(e.target.value); answer = null; } })),
      h('button', { type: 'submit', class: 'btn primary', id: 'r-test' }, 'Test the path')),
    answer && h('div', { class: `verdict ${answer.verdict}`, role: 'status' }, h('em', null, { allowed: 'Reachable', blocked: 'Blocked', unsure: 'Uncertain' }[answer.verdict]), h('b', null, answer.summary)),
    answer && h('ol', { class: 'steps' }, answer.steps.map(s => h('li', { class: s.state }, h('b', null, s.title), h('p', null, s.detail)))),
    answer && h('p', { class: 'note' }, 'Network rules only. It does not know whether a service is listening on the port.'),
  ];
}

function addressesTab() {
  return [
    h('p', { class: 'note' }, 'How each address space is used. Azure keeps five addresses of every subnet for itself.'),
    values.networks.map((net, i) => {
      const plan = layout(net);
      if (!plan) return h('p', { class: 'error' }, `${net.name}: the address space is not a valid range.`);
      // Blocks are drawn on a log scale so that a /24 inside a /16 can still be seen.
      const weight = p => Math.log2(p.count) ** 2;
      const sum = plan.parts.reduce((a, p) => a + weight(p), 0);
      return h('section', { class: 'space' },
        h('h3', null, `${net.name}  ${net.addressPrefix}`),
        h('div', { class: 'bar', role: 'img', 'aria-label': `${plan.parts.filter(p => p.name !== 'free').length} subnets, ${plan.free.toLocaleString('en-US')} addresses free` },
          plan.parts.map(p => h('span', { class: p.name, style: `flex:${weight(p) / sum}` }, p.name))),
        h('table', null, h('tbody', null, plan.parts.map(p => h('tr', null, h('th', null, p.name), h('td', null, p.prefix || `from ${dotted(p.first)}`), h('td', null, p.usable === undefined ? `${p.count.toLocaleString('en-US')} free` : `${p.usable.toLocaleString('en-US')} usable`))))),
        h('p', { class: 'note' }, plan.next ? `Next free block for another subnet: ${plan.next}` : 'No room for another subnet of the same size.'),
        errors.filter(e => e.field.startsWith(`networks.${i}.`)).map(e => h('p', { class: 'error' }, e.message)));
    }),
    h('h3', null, 'Re-plan every network'),
    h('p', { class: 'note' }, 'Gives each network its own 10.x.0.0/16 with two subnets of the size you pick. Names are kept. Undo brings the old ranges back.'),
    h('div', { class: 'row' },
      h('select', { id: 'bits', 'aria-label': 'Subnet size', onchange: e => { planBits = Number(e.target.value); } }, [22, 23, 24, 25, 26, 27].map(b => h('option', { value: b, selected: b === planBits }, `/${b}, ${(2 ** (32 - b) - 5).toLocaleString('en-US')} usable`))),
      h('button', { type: 'button', class: 'btn', id: 'replan', onclick: () => { values.networks = replan(values.networks, planBits); form(); changed(); toast('Address ranges re-planned.'); } }, 'Re-plan')),
  ];
}

const designs = () => {
  const list = load(DESIGNS);
  return Array.isArray(list) ? list.filter(d => typeof d?.name === 'string' && d.values) : [];
};
function changesTab() {
  const saved = designs();
  if (compareWith !== 'defaults' && !saved.some(d => d.name === compareWith)) compareWith = 'defaults';
  const chosen = saved.find(d => d.name === compareWith);
  const base = chosen ? adopt(template, chosen.values) : defaults(template);
  const broken = validate(base).length;
  const d = !broken && !errors.length ? diffResources(evaluated(base), resources) : null;
  const name = h('input', { id: 'design-name', type: 'text', maxLength: 40, placeholder: 'Name, for example Before review', autocomplete: 'off' });
  const select = h('select', { id: 'compare', onchange: e => { compareWith = e.target.value; drawTab(); } }, h('option', { value: 'defaults' }, 'Template defaults'), saved.map(x => h('option', { value: x.name }, x.name)));
  select.value = compareWith;
  const list = (title, items, render) => items.length ? [h('h4', null, `${title} (${items.length})`), h('ul', { class: 'diff' }, items.map(render))] : null;
  return [
    h('h3', null, 'Saved designs'),
    h('form', { class: 'row', onsubmit: e => {
      e.preventDefault();
      const label = name.value.trim();
      if (!label || label === 'defaults') return toast('Give the design a name.');
      const { sshPublicKey, ...rest } = values;
      const next = [{ name: label, at: new Date().toISOString(), values: rest }, ...saved.filter(x => x.name !== label)].slice(0, 30);
      if (!store(DESIGNS, next)) return toast('This browser does not allow saving.');
      compareWith = label;
      toast(`Saved "${label}" on this device, without the SSH key.`);
      drawTab();
    } }, name, h('button', { type: 'submit', class: 'btn', id: 'save-design' }, 'Save current')),
    h('div', { class: 'field' }, h('label', { for: 'compare' }, 'Compare the current design with'), select),
    h('div', { class: 'row' },
      chosen && h('button', { type: 'button', class: 'btn', onclick: () => { replace({ ...adopt(template, chosen.values), sshPublicKey: values.sshPublicKey }); toast(`Opened "${chosen.name}".`); } }, 'Open it'),
      chosen && h('button', { type: 'button', class: 'btn', onclick: () => { store(DESIGNS, saved.filter(x => x !== chosen)); compareWith = 'defaults'; drawTab(); toast('Design deleted.'); } }, 'Delete it'),
      saved.length > 0 && h('button', { type: 'button', class: 'btn', onclick: () => download('bicep-planner-designs.json', JSON.stringify(saved, null, 2), 'application/json') }, 'Export all'),
      h('button', { type: 'button', class: 'btn', onclick: () => $('designs-file').click() }, 'Import'),
      h('input', { id: 'designs-file', type: 'file', accept: '.json', hidden: true, onchange: importDesigns })),
    broken > 0 && h('p', { class: 'error' }, 'That design no longer passes validation, so it cannot be compared.'),
    errors.length > 0 && h('p', { class: 'note' }, 'Fix the current settings to see the comparison.'),
    d && h('p', { class: 'score' }, h('b', null, d.added.length + d.removed.length + d.changed.length), ` resource differences: ${d.added.length} added, ${d.removed.length} removed, ${d.changed.length} changed`),
    d && [
      list('Added', d.added, r => h('li', { class: 'add' }, h('b', null, r.name), h('span', null, short(r.type)))),
      list('Removed', d.removed, r => h('li', { class: 'gone' }, h('b', null, r.name), h('span', null, short(r.type)))),
      list('Changed', d.changed, r => h('li', { class: 'mod' }, h('b', null, r.name), h('span', null, short(r.type)),
        h('dl', null, r.fields.slice(0, 8).map(f => [h('dt', null, f.path.replace(/^properties\./, '')), h('dd', null, `${f.from ?? 'not set'} to ${f.to ?? 'not set'}`)])),
        r.fields.length > 8 && h('span', null, `and ${r.fields.length - 8} more settings`))),
      h('p', { class: 'note' }, 'Compares what the two parameter sets would create. For what is really in Azure, run what-if.'),
    ],
  ];
}
async function importDesigns(e) {
  const file = e.target.files[0];
  if (!file) return;
  try {
    if (file.size > 500000) throw new Error('large');
    const read = JSON.parse(await file.text());
    const good = (Array.isArray(read) ? read : []).filter(d => typeof d?.name === 'string' && d.name && d.name !== 'defaults' && d.values && typeof d.values === 'object')
      .map(d => ({ name: d.name.slice(0, 40), at: String(d.at || ''), values: Object.fromEntries(Object.entries(d.values).filter(([k, v]) => k !== 'sshPublicKey' && k in template.parameters && fits(k, v, defaults(template)[k]))) }));
    if (!good.length) throw new Error('none');
    store(DESIGNS, [...good, ...designs().filter(x => !good.some(g => g.name === x.name))].slice(0, 30));
    toast(`Imported ${plural(good.length, 'design')}.`);
    drawTab();
  } catch { toast('That file does not hold saved designs.'); }
  e.target.value = '';
}

function costTab() {
  return [
    h('p', { class: 'note' }, 'Rough guidance on what bills, not a quote. Prices depend on region, agreement and use, so none are shown here.'),
    h('ul', { class: 'costs' }, costNotes(resources).map(c => h('li', null, h('em', { class: c.kind === 'No charge' ? 'free' : c.kind === 'Main cost' ? 'main' : '' }, c.kind),
      h('div', null, h('b', null, `${c.count} x ${short(c.type)}`), h('p', null, c.note))))),
    h('p', null, h('a', { href: 'https://azure.microsoft.com/pricing/calculator/', target: '_blank', rel: 'noreferrer' }, 'Price it in the Azure calculator')),
  ];
}

const parameterFile = () => toBicepparam(template, values, { keyFromEnvironment });

function outputTab() {
  if (errors.length) return [h('p', { class: 'note' }, 'Fix these before a file is produced:'), h('ul', null, errors.map(e => h('li', null, `${e.field}: ${e.message}`)))];
  const file = parameterFile();
  const region = values.location || 'eastus';
  const env = file.includes('readEnvironmentVariable') ? 'export SSH_PUBLIC_KEY="$(cat ~/.ssh/id_ed25519.pub)"\n' : '';
  const commands = `${env}az group create --name rg-network --location ${/^[a-z0-9]+$/.test(region) ? region : 'eastus'}\naz deployment group what-if --resource-group rg-network --parameters main.bicepparam\naz deployment group create --resource-group rg-network --parameters main.bicepparam\n# removes everything and stops the charges\naz group delete --name rg-network`;
  return [
    h('h3', null, 'main.bicepparam'),
    h('pre', { id: 'bicepparam' }, file),
    h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn primary', onclick: () => { download('main.bicepparam', file); toast('Saved main.bicepparam.'); } }, 'Download'),
      h('button', { type: 'button', class: 'btn', onclick: () => copy(file, 'Parameter file') }, 'Copy')),
    h('h3', null, 'Then, in your own terminal'),
    h('p', { class: 'untested' }, h('strong', null, 'Not test deployed. '), 'These templates compile and pass the linter, but this version has not been deployed to Azure. Try it in a throwaway resource group first, check the result, and delete the group before using it for real work or a client.'),
    h('p', { class: 'note' }, 'Put the file next to main.bicep. Deploying creates billable resources; you sign in with the Azure CLI, never here.'),
    h('pre', null, commands),
    h('button', { type: 'button', class: 'btn', onclick: () => copy(commands, 'Commands') }, 'Copy commands'),
  ];
}

function drawTab() {
  $('tabs').replaceChildren(...TABS.map(([key, label]) => h('button', { type: 'button', role: 'tab', id: `tab-${key}`, 'aria-selected': key === tab ? 'true' : 'false', onclick: () => openTab(key) }, label)));
  const panel = $('tabpanel');
  // Redrawing while someone types in this panel would take the caret away.
  if (panel.contains(document.activeElement) && /^(text|number)$/.test(document.activeElement.type)) return;
  const view = { checks: checksTab, reach: reachTab, addresses: addressesTab, changes: changesTab, resource: resourceTab, cost: costTab, output: outputTab }[tab]();
  const fresh = panel.dataset.tab !== tab;
  panel.dataset.tab = tab;
  panel.replaceChildren(h('div', { class: fresh ? 'enter' : '' }, view));
}
function openTab(key) {
  if (tab === 'reach' && key !== 'reach') { answer = null; scene?.trace([]); }
  tab = key;
  document.activeElement?.blur?.();
  drawTab();
  $('tabpanel').scrollTop = 0;
}

function saveImage() {
  const url = scene?.snapshot();
  if (!url) return toast('There is no 3D picture to save in this browser.');
  h('a', { href: url, download: 'network-topology.png' }).click();
  toast('Saved the picture.');
}
function saveReport() {
  if (errors.length) return toast('Fix the settings before making a report.');
  download('network-design-report.html', report({ values, resources, checks: securityChecks(resources), costs: costNotes(resources), parameterFile: parameterFile(), image: scene?.snapshot(), date: new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) }), 'text/html');
  toast('Saved the design report. Open it to read or print.');
}

// ---- start
function fromLink() {
  if (!location.hash.startsWith('#p=')) return null;
  let shared = null;
  try { shared = decode(location.hash.slice(3)); } catch { toast('That link could not be read.'); }
  history.replaceState(null, '', location.pathname);
  // A shared link never carries a key; keep the one already saved here.
  return shared && { ...adopt(template, shared), sshPublicKey: load(STORE)?.values?.sshPublicKey || '' };
}

async function start() {
  const data = await (await fetch('/data/template.json')).json();
  ({ template, sources } = data);
  const saved = load(STORE);
  values = fromLink() || adopt(template, saved?.values);
  keyFromEnvironment = saved?.keyFromEnvironment === true;
  form();
  changed(false);
  recorded = snapshot();
  historyButtons();

  $('preset').append(...PRESETS.map(p => h('option', { value: p.id }, p.name)));
  $('preset').onchange = e => {
    const preset = PRESETS.find(p => p.id === e.target.value);
    e.target.value = '';
    if (!preset) return;
    replace({ ...defaults(template), ...structuredClone(preset.values), sshPublicKey: values.sshPublicKey });
    toast(`Loaded: ${preset.name}. Undo brings your settings back.`);
  };
  $('undo').onclick = () => travel(true);
  $('redo').onclick = () => travel(false);
  addEventListener('keydown', e => {
    if (!(e.ctrlKey || e.metaKey) || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
    const k = e.key.toLowerCase();
    if (k === 'z') { e.preventDefault(); travel(!e.shiftKey); } else if (k === 'y') { e.preventDefault(); travel(false); }
  });
  addEventListener('hashchange', () => { const next = fromLink(); if (next) { replace(next); toast('Opened the shared settings.'); } });
  $('report').onclick = saveReport;
  $('png').onclick = saveImage;
  $('share').onclick = () => {
    const { sshPublicKey, ...rest } = values;
    copy(`${location.origin}${location.pathname}#p=${encode(rest)}`, 'Link (without your SSH key)');
  };
  $('about-open').onclick = () => $('about').showModal();
  for (const link of document.querySelectorAll('[data-jump]')) link.onclick = e => { e.preventDefault(); $(link.dataset.jump).scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }); };

  let hint = $('hint').textContent;
  scene = await createScene($('stage'), r => { selected = resources.find(x => x.type === r.type && x.name === r.name) || r; openTab('resource'); },
    label => { $('hint').textContent = label || hint; });
  if (scene.flat) {
    hint = 'This browser cannot draw 3D, so the parts are listed. Select one to inspect it.';
    $('hint').textContent = hint;
    for (const id of ['top-view', 'reset-view', 'png']) $(id).hidden = true;
  }
  scene.update(topology(resources));
  if (answer) ask();
  document.body.dataset.ready = scene.flat ? 'flat' : '3d';

  $('reset-view').onclick = () => { scene.plan(false); scene.reset(); $('top-view').setAttribute('aria-pressed', 'false'); };
  $('top-view').onclick = () => { const on = $('top-view').getAttribute('aria-pressed') !== 'true'; $('top-view').setAttribute('aria-pressed', on); scene.plan(on); };
}

start().catch(e => {
  console.error(e);
  $('tabpanel').textContent = 'The templates could not be loaded. Reload the page to try again.';
});
