// The planner: parameter form, topology, and the inspector, checks, cost and output tabs.
import { evaluate } from './arm.js';
import { defaults, validate, toBicepparam, fromBicepparam } from './params.js';
import { securityChecks, costNotes } from './checks.js';
import { createScene, topology } from './scene.js';

const STORE = 'bicep-planner';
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
const download = (name, content) => {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/plain' }));
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

let template, sources, values, scene, resources = [], errors = [], selected = null, tab = 'checks';
let keyFromEnvironment = false;

const encode = v => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(v)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const decode = s => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))));

// Accept saved or shared values only where they have the same shape as the template's.
function adopt(saved) {
  const next = defaults(template);
  if (!saved || typeof saved !== 'object') return next;
  for (const [name, fallback] of Object.entries(next)) {
    const v = saved[name];
    if (v === undefined || typeof v !== typeof fallback || Array.isArray(v) !== Array.isArray(fallback) || v === null) continue;
    if (name === 'networks' && (v.length < 1 || v.length > 4 || v.some(n => ['name', 'addressPrefix', 'infraPrefix', 'storagePrefix'].some(k => typeof n?.[k] !== 'string')))) continue;
    next[name] = v;
  }
  return next;
}

// ---- parameter form, built from the template's own parameter definitions
const LABELS = { location: 'Region', adminUsername: 'Administrator name', sshPublicKey: 'SSH public key', sshSourceAddressPrefix: 'Allow SSH from', vmSize: 'VM size', networks: 'Networks', deployPublicIps: 'Public IP addresses', storageSku: 'Storage redundancy', enableMonitoring: 'Monitoring', logRetentionDays: 'Keep logs (days)', tags: 'Tags' };
const GROUPS = [['Network', ['networks', 'sshSourceAddressPrefix', 'deployPublicIps']], ['Machines', ['adminUsername', 'sshPublicKey', 'vmSize']], ['Data and logs', ['storageSku', 'enableMonitoring', 'logRetentionDays']], ['Deployment', ['location', 'tags']]];
const SUGGEST = { location: ['eastus', 'westeurope', 'uksouth', 'centralindia', 'southeastasia', 'uaenorth'], vmSize: ['Standard_B2s', 'Standard_B2ms', 'Standard_D2s_v5', 'Standard_D4s_v5'] };

function field(name) {
  const def = template.parameters[name];
  const help = def.metadata?.description;
  const id = `f-${name}`;
  const wrap = (control, extra) => h('div', { class: 'field', 'data-field': name },
    h('label', { for: id }, LABELS[name] || name), control, extra, help && h('small', null, help), h('p', { class: 'error', 'data-error': name }));

  if (name === 'networks') return networksField(help);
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
  const placeholder = name === 'location' ? 'same as the resource group' : name === 'sshSourceAddressPrefix' ? 'closed, or 203.0.113.7/32' : '';
  return wrap(h('input', { id, type: 'text', value: values[name], placeholder, spellcheck: false, autocomplete: 'off', list: list ? `${id}-list` : undefined,
    oninput: e => { values[name] = e.target.value.trim(); changed(); } }), list);
}

function networksField(help) {
  const rows = values.networks.map((net, i) => h('fieldset', { class: 'net' },
    h('legend', null, `Network ${i + 1}`),
    values.networks.length > 1 && h('button', { type: 'button', class: 'remove', 'aria-label': `Remove network ${i + 1}`, onclick: () => { values.networks.splice(i, 1); form(); changed(); } }, 'Remove'),
    [['name', 'Name'], ['addressPrefix', 'Address space'], ['infraPrefix', 'Infra subnet'], ['storagePrefix', 'Storage subnet']].map(([k, label]) => h('label', null, h('span', null, label),
      h('input', { type: 'text', value: net[k], spellcheck: false, 'data-input': `networks.${i}.${k}`, oninput: e => { net[k] = e.target.value.trim(); changed(); } }),
      h('p', { class: 'error', 'data-error': `networks.${i}.${k}` })))));
  return h('div', { class: 'field', 'data-field': 'networks' }, h('small', null, help), rows,
    h('button', { type: 'button', class: 'btn add', disabled: values.networks.length >= template.parameters.networks.maxLength, onclick: addNetwork }, 'Add a network'));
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
      h('button', { type: 'button', class: 'btn', onclick: () => { values = defaults(template); keyFromEnvironment = false; form(); changed(); toast('Back to the template defaults.'); } }, 'Defaults'),
      h('input', { id: 'import', type: 'file', accept: '.bicepparam,.txt', hidden: true, onchange: importFile })),
    ...GROUPS.map(([title, names]) => h('section', null, h('h2', null, title), names.filter(n => n in template.parameters).map(field))),
    // Anything added to the template later still gets a field.
    Object.keys(template.parameters).filter(n => !GROUPS.some(g => g[1].includes(n))).map(field));
  el.scrollTop = scroll;
  showErrors();
}

async function importFile(e) {
  const file = e.target.files[0];
  if (!file) return;
  try {
    if (file.size > 100000) throw new Error('That file is too large to be a parameter file.');
    const out = fromBicepparam(template, await file.text());
    values = out.values;
    form();
    changed();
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

// ---- recalculate
function changed() {
  errors = validate(values);
  showErrors();
  const blocked = $('blocked');
  if (errors.length) {
    blocked.hidden = false;
    blocked.textContent = `${errors.length} problem${errors.length > 1 ? 's' : ''} to fix. The picture shows your last working settings. ${errors[0].message}`;
  } else {
    blocked.hidden = true;
    const given = { ...values };
    // Empty means "use the template default" for the region, and placeholders keep the key out of the picture.
    if (!given.location) delete given.location;
    given.sshPublicKey ||= '<your public key>';
    resources = evaluate(template, given);
    scene?.update(topology(resources));
    selected = selected && resources.find(r => r.type === selected.type && r.name === selected.name) || null;
    $('summary').textContent = `${resources.length} resources, ${values.networks.length} network${values.networks.length > 1 ? 's' : ''}`;
    try { localStorage.setItem(STORE, JSON.stringify({ values, keyFromEnvironment })); } catch { /* storage may be off */ }
  }
  drawTab();
}

// ---- tabs
const TABS = [['checks', 'Checks'], ['resource', 'Resources'], ['cost', 'Cost'], ['output', 'Deploy']];

function sourceOf(resource) {
  const file = { main: 'main.bicep', network: 'network/vnet.bicep', compute: 'compute/vm.bicep', storage: 'storage/storage.bicep', monitoring: 'monitoring/monitor.bicep' }[resource.module];
  const lines = sources[file]?.split('\n') || [];
  const start = lines.findIndex(l => l.startsWith('resource ') && l.includes(`'${resource.type}@`) && !l.includes(' existing '));
  if (start < 0) return { file, code: sources[file] || '' };
  let end = lines.findIndex((l, i) => i > start && (l === '}' || l === ']'));
  return { file, code: lines.slice(start, end + 1).join('\n') };
}

function resourceTab() {
  const short = t => t.split('/').slice(1).join('/');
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

function costTab() {
  return [
    h('p', { class: 'note' }, 'Rough guidance on what bills, not a quote. Prices depend on region, agreement and use, so none are shown here.'),
    h('ul', { class: 'costs' }, costNotes(resources).map(c => h('li', null, h('em', { class: c.kind === 'No charge' ? 'free' : c.kind === 'Main cost' ? 'main' : '' }, c.kind),
      h('div', null, h('b', null, `${c.count} x ${c.type.split('/').slice(1).join('/')}`), h('p', null, c.note))))),
    h('p', null, h('a', { href: 'https://azure.microsoft.com/pricing/calculator/', target: '_blank', rel: 'noreferrer' }, 'Price it in the Azure calculator')),
  ];
}

function outputTab() {
  if (errors.length) return [h('p', { class: 'note' }, 'Fix these before a file is produced:'), h('ul', null, errors.map(e => h('li', null, `${e.field}: ${e.message}`)))];
  const file = toBicepparam(template, values, { keyFromEnvironment });
  const region = values.location || 'eastus';
  const env = file.includes('readEnvironmentVariable') ? 'export SSH_PUBLIC_KEY="$(cat ~/.ssh/id_ed25519.pub)"\n' : '';
  const commands = `${env}az group create --name rg-network --location ${/^[a-z0-9]+$/.test(region) ? region : 'eastus'}\naz deployment group what-if --resource-group rg-network --parameters main.bicepparam\naz deployment group create --resource-group rg-network --parameters main.bicepparam\n# removes everything and stops the charges\naz group delete --name rg-network`;
  return [
    h('h3', null, 'main.bicepparam'),
    h('pre', { id: 'bicepparam' }, file),
    h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn primary', onclick: () => { download('main.bicepparam', file); toast('Saved main.bicepparam.'); } }, 'Download'),
      h('button', { type: 'button', class: 'btn', onclick: () => copy(file, 'Parameter file') }, 'Copy')),
    h('h3', null, 'Then, in your own terminal'),
    h('p', { class: 'note' }, 'Put the file next to main.bicep. Deploying creates billable resources; you sign in with the Azure CLI, never here.'),
    h('pre', null, commands),
    h('button', { type: 'button', class: 'btn', onclick: () => copy(commands, 'Commands') }, 'Copy commands'),
  ];
}

function drawTab() {
  $('tabs').replaceChildren(...TABS.map(([key, label]) => h('button', { type: 'button', role: 'tab', 'aria-selected': key === tab ? 'true' : 'false', onclick: () => { tab = key; drawTab(); $('tabpanel').scrollTop = 0; } }, label)));
  const panel = $('tabpanel');
  const view = { checks: checksTab, resource: resourceTab, cost: costTab, output: outputTab }[tab]();
  const fresh = panel.dataset.tab !== tab;
  panel.dataset.tab = tab;
  panel.replaceChildren(h('div', { class: fresh ? 'enter' : '' }, view));
}

// ---- start
async function start() {
  const data = await (await fetch('/data/template.json')).json();
  ({ template, sources } = data);
  let saved;
  try {
    if (location.hash.startsWith('#p=')) saved = { values: decode(location.hash.slice(3)) };
    else saved = JSON.parse(localStorage.getItem(STORE));
  } catch { toast('The saved settings could not be read, so the defaults are shown.'); }
  values = adopt(saved?.values);
  if (location.hash.startsWith('#p=')) {
    // A shared link never carries a key; keep the one already saved here.
    try { values.sshPublicKey = JSON.parse(localStorage.getItem(STORE))?.values.sshPublicKey || ''; } catch { values.sshPublicKey = ''; }
    history.replaceState(null, '', location.pathname);
  }
  keyFromEnvironment = saved?.keyFromEnvironment === true;
  form();
  changed();
  scene = await createScene($('stage'), r => { selected = r; tab = 'resource'; drawTab(); $('tabpanel').scrollTop = 0; },
    label => { $('hint').textContent = label || 'Drag to turn, scroll or pinch to zoom, select a part to inspect it.'; });
  scene.update(topology(resources));

  $('reset-view').onclick = () => { scene.reset(); $('top-view').setAttribute('aria-pressed', 'false'); scene.plan(false); };
  $('top-view').onclick = e => { const on = e.target.getAttribute('aria-pressed') !== 'true'; e.target.setAttribute('aria-pressed', on); scene.plan(on); };
  $('share').onclick = () => {
    const { sshPublicKey, ...rest } = values;
    copy(`${location.origin}${location.pathname}#p=${encode(rest)}`, 'Link (without your SSH key)');
  };
  $('about-open').onclick = () => $('about').showModal();
}

start().catch(e => {
  console.error(e);
  $('tabpanel').textContent = 'The templates could not be loaded. Reload the page to try again.';
});
