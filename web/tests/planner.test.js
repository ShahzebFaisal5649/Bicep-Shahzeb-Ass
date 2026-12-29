import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, writeFileSync, cpSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluate } from '../public/js/arm.js';
import { defaults, validate, toBicepparam, fromBicepparam, cidr } from '../public/js/params.js';
import { securityChecks, costNotes } from '../public/js/checks.js';

const { template } = JSON.parse(readFileSync(new URL('../public/data/template.json', import.meta.url), 'utf8'));
const KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleExampleExampleExampleExampleExample0 user@host';
const base = () => ({ ...defaults(template), sshPublicKey: KEY });
const run = (change = {}) => {
  const values = { ...base(), ...change };
  if (!values.location) delete values.location;
  return evaluate(template, values);
};
const count = (resources, type) => resources.filter(r => r.type === type).length;
const net = i => ({ name: `net${i}`, addressPrefix: `10.${i}.0.0/16`, infraPrefix: `10.${i}.0.0/24`, storagePrefix: `10.${i}.1.0/24` });

test('the default parameters produce the two network environment', () => {
  const r = run();
  assert.equal(count(r, 'Microsoft.Network/virtualNetworks'), 2);
  assert.equal(count(r, 'Microsoft.Network/virtualNetworks/virtualNetworkPeerings'), 2);
  assert.equal(count(r, 'Microsoft.Compute/virtualMachines'), 2);
  assert.equal(count(r, 'Microsoft.Network/publicIPAddresses'), 2);
  assert.equal(count(r, 'Microsoft.Storage/storageAccounts'), 2);
  assert.equal(count(r, 'Microsoft.OperationalInsights/workspaces'), 1);
  const nic = r.find(x => x.name === 'vm2-nic').properties.ipConfigurations[0].properties;
  assert.match(nic.subnet.id, /virtualNetworks\/vnet2\/subnets\/infra$/);
  assert.match(nic.publicIPAddress.id, /publicIPAddresses\/vm2-pip$/);
  assert.equal(validate(base()).length, 0);
});

test('parameters change what is created', () => {
  for (const n of [1, 3, 4]) {
    const r = run({ networks: Array.from({ length: n }, (_, i) => net(i)) });
    assert.equal(count(r, 'Microsoft.Compute/virtualMachines'), n);
    assert.equal(count(r, 'Microsoft.Network/virtualNetworks/virtualNetworkPeerings'), n * (n - 1));
    // Every ordered pair exactly once, never a network with itself.
    const pairs = r.filter(x => x.type.endsWith('virtualNetworkPeerings')).map(p => `${p.name.split('/')[0]}>${p.properties.remoteVirtualNetwork.id.split('/').pop()}`);
    assert.equal(new Set(pairs).size, n * (n - 1));
    assert.ok(pairs.every(p => p.split('>')[0] !== p.split('>')[1]));
  }
  const lean = run({ deployPublicIps: false, enableMonitoring: false, storageSku: 'Standard_LRS', tags: { env: 'test' } });
  assert.equal(count(lean, 'Microsoft.Network/publicIPAddresses'), 0);
  assert.equal(count(lean, 'Microsoft.OperationalInsights/workspaces'), 0);
  assert.equal(count(lean, 'Microsoft.Compute/virtualMachines/extensions'), 0);
  assert.equal(lean.find(x => x.type === 'Microsoft.Storage/storageAccounts').sku.name, 'Standard_LRS');
  assert.equal(lean.find(x => x.type === 'Microsoft.Compute/virtualMachines').tags.env, 'test');
});

test('security checks follow the resources', () => {
  const levels = change => Object.fromEntries(securityChecks(run(change)).map(c => [c.title, c.level]));
  assert.equal(levels()['SSH is closed to the internet'], 'pass');
  assert.equal(levels({ sshSourceAddressPrefix: '0.0.0.0/0' })['SSH is open to the whole internet'], 'high');
  assert.equal(levels({ sshSourceAddressPrefix: '203.0.0.0/8' })['SSH is open to a wide range'], 'warn');
  assert.equal(levels({ sshSourceAddressPrefix: '203.0.113.7/32' })['SSH is limited to a source range'], 'pass');
  assert.equal(levels({ deployPublicIps: false })['VMs may have no outbound internet'], 'warn');
  assert.equal(levels()['Storage is denied by default'], 'pass');
  assert.equal(levels()['Every subnet has a network security group'], 'pass');
  assert.ok(costNotes(run()).every(c => c.kind !== 'Check'), 'every resource type has a cost note');
});

test('bad settings are refused', () => {
  const fields = change => validate({ ...base(), ...change }).map(e => e.field);
  assert.deepEqual(fields({ adminUsername: 'admin' }), ['adminUsername']);
  assert.deepEqual(fields({ sshPublicKey: '-----BEGIN OPENSSH PRIVATE KEY-----' }), ['sshPublicKey']);
  assert.deepEqual(fields({ sshSourceAddressPrefix: '300.1.1.1/32' }), ['sshSourceAddressPrefix']);
  assert.deepEqual(fields({ logRetentionDays: 10 }), ['logRetentionDays']);
  assert.ok(fields({ networks: [net(0), { ...net(0), name: 'other' }] }).includes('networks.1.addressPrefix'));
  assert.ok(fields({ networks: [{ ...net(0), infraPrefix: '10.9.0.0/24' }] }).includes('networks.0.infraPrefix'));
  assert.ok(fields({ networks: [{ ...net(0), storagePrefix: '10.0.0.128/25' }] }).includes('networks.0.storagePrefix'));
  assert.ok(fields({ networks: [{ ...net(0), infraPrefix: '10.0.0.5/24' }] }).includes('networks.0.infraPrefix'));
  assert.equal(cidr('10.0.0.0/33'), null);
});

const changed = () => ({ ...base(), deployNatGateway: true, allowVmStorageAccess: true, autoShutdownTime: '1900', inboundRules: [{ name: 'https', port: '443', source: 'Internet' }], networks: [net(3), net(4)], deployPublicIps: false, storageSku: 'Standard_GRS', logRetentionDays: 90,
  tags: { env: 'test', 'cost centre': "o'brien ${x} \\ end" }, sshSourceAddressPrefix: '203.0.113.7/32' });

test('a parameter file round trips', () => {
  const values = changed();
  const { values: back, skipped } = fromBicepparam(template, toBicepparam(template, values));
  assert.deepEqual(skipped, []);
  assert.deepEqual(back, values);
  assert.ok(!toBicepparam(template, values, { keyFromEnvironment: true }).includes('AAAA'));
  assert.ok(!toBicepparam(template, base()).includes('param networks'), 'defaults are left out');
  assert.throws(() => fromBicepparam(template, 'hello'), /No parameters/);
});

// The real compiler has the last word on the files the planner writes. Set BICEP to its path.
test('the Bicep compiler accepts the files the planner writes', { skip: !process.env.BICEP && 'set BICEP to run' }, () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'planner-'));
  try {
    for (const f of ['main.bicep', 'network', 'compute', 'storage', 'monitoring', 'bicepconfig.json']) cpSync(join(root, f), join(dir, f), { recursive: true });
    for (const values of [base(), changed()]) {
      writeFileSync(join(dir, 'main.bicepparam'), toBicepparam(template, values));
      const out = JSON.parse(execFileSync(process.env.BICEP, ['build-params', join(dir, 'main.bicepparam'), '--stdout'], { encoding: 'utf8' }));
      const params = JSON.parse(out.parametersJson).parameters;
      for (const [name, p] of Object.entries(params)) assert.deepEqual(p.value, values[name], name);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const { reach } = await import('../public/js/reach.js');
const { replan, layout } = await import('../public/js/ipam.js');
const { diffResources } = await import('../public/js/diff.js');
const { adopt } = await import('../public/js/params.js');

const ask = (change, from, to, port = 22, sourceIp = '') => {
  const resources = run(change);
  const name = id => id.startsWith('store') ? `store:${resources.filter(r => r.type === 'Microsoft.Storage/storageAccounts')[Number(id.slice(5)) - 1].name}` : id;
  return reach(resources, { from, to: name(to), port, sourceIp }).verdict;
};

test('new options create their resources and nothing changes while they are off', () => {
  assert.equal(count(run(), 'Microsoft.Network/natGateways'), 0);
  assert.equal(count(run(), 'Microsoft.DevTestLab/schedules'), 0);
  const r = run({ deployNatGateway: true, autoShutdownTime: '1900', allowVmStorageAccess: true, inboundRules: [{ name: 'https', port: '443', source: 'Internet' }] });
  assert.equal(count(r, 'Microsoft.Network/natGateways'), 2);
  assert.equal(count(r, 'Microsoft.Network/publicIPAddresses'), 4);
  assert.equal(count(r, 'Microsoft.DevTestLab/schedules'), 2);
  const vnet = r.find(x => x.name === 'vnet2' && x.type === 'Microsoft.Network/virtualNetworks');
  assert.match(vnet.properties.subnets[0].properties.natGateway.id, /natGateways\/vnet2-nat$/);
  assert.equal(vnet.properties.subnets[0].properties.serviceEndpoints[0].service, 'Microsoft.Storage');
  const rule = r.find(x => x.type === 'Microsoft.Network/networkSecurityGroups').properties.securityRules[0];
  assert.deepEqual([rule.name, rule.properties.priority, rule.properties.destinationPortRange], ['allow-https', 1100, '443']);
  for (const a of r.filter(x => x.type === 'Microsoft.Storage/storageAccounts')) assert.equal(a.properties.networkAcls.virtualNetworkRules.length, 2);
});

test('reachability follows addresses, rules, peering and the storage firewall', () => {
  const https = { inboundRules: [{ name: 'https', port: '443', source: '203.0.113.0/24' }] };
  assert.equal(ask({}, 'internet', 'vm:vm1'), 'blocked');
  assert.equal(ask(https, 'internet', 'vm:vm1', 443, '203.0.113.9'), 'allowed');
  assert.equal(ask(https, 'internet', 'vm:vm1', 443, '198.51.100.9'), 'blocked');
  assert.equal(ask({ ...https, deployPublicIps: false }, 'internet', 'vm:vm1', 443, '203.0.113.9'), 'blocked');
  assert.equal(ask({}, 'vm:vm1', 'vm:vm2'), 'allowed');
  assert.equal(ask({}, 'vm:vm1', 'store1'), 'blocked');
  assert.equal(ask({ allowVmStorageAccess: true }, 'vm:vm1', 'store1'), 'allowed');
  assert.equal(ask({ allowVmStorageAccess: true }, 'vm:vm1', 'store2'), 'blocked');
  assert.equal(ask({}, 'internet', 'store1'), 'blocked');
  assert.equal(ask({ deployPublicIps: false }, 'vm:vm1', 'internet'), 'unsure');
  assert.equal(ask({ deployPublicIps: false, deployNatGateway: true }, 'vm:vm1', 'internet'), 'allowed');
  assert.equal(ask({}, 'internet', 'vm:vm1', 22, 'not an address'), 'unsure');
});

test('bad rules and shutdown times are refused, open admin ports are flagged', () => {
  const fields = change => validate({ ...base(), ...change }).map(e => e.field);
  assert.deepEqual(fields({ inboundRules: [{ name: 'ssh', port: '0', source: 'everyone' }] }), ['inboundRules.0.name', 'inboundRules.0.port', 'inboundRules.0.source']);
  assert.deepEqual(fields({ autoShutdownTime: '2460' }), ['autoShutdownTime']);
  const checks = securityChecks(run({ inboundRules: [{ name: 'db', port: '3300-3310', source: 'Internet' }] }));
  assert.ok(checks.some(c => c.level === 'high' && c.title === 'Port 3306 is open to the internet'));
});

test('address planning', () => {
  const nets = replan([net(5), net(6)], 26);
  assert.deepEqual(nets.map(n => n.storagePrefix), ['10.0.0.64/26', '10.1.0.64/26']);
  assert.equal(validate({ ...base(), networks: nets }).length, 0);
  const plan = layout(net(0));
  assert.equal(plan.next, '10.0.2.0/24');
  assert.equal(plan.free, 65536 - 512);
  assert.equal(plan.parts[0].usable, 251);
  assert.equal(layout({ addressPrefix: '10.0.0.0/23', infraPrefix: '10.0.0.0/24', storagePrefix: '10.0.1.0/24' }).next, null);
});

test('comparing designs and reading saved values', () => {
  const d = diffResources(run(), run({ deployPublicIps: false, storageSku: 'Standard_LRS' }));
  assert.equal(d.removed.length, 2);
  assert.ok(d.changed.some(c => c.fields.some(f => f.path === 'sku.name' && f.to === 'Standard_LRS')));
  assert.deepEqual(diffResources(run(), run()), { added: [], removed: [], changed: [] });
  const read = adopt(template, { networks: 'no', inboundRules: [{ name: 1 }], vmSize: 'Standard_B2ms', tags: { a: 1 }, extra: true });
  assert.deepEqual(read, { ...defaults(template), vmSize: 'Standard_B2ms' });
});
