// Security checks and cost notes, run over the resources the templates would create.
import { cidr, portRange } from './params.js';

const of = (resources, type) => resources.filter(r => r.type === type);
const names = list => list.map(r => r.name).join(', ');

export function securityChecks(resources) {
  const checks = [];
  const add = (level, title, detail) => checks.push({ level, title, detail });

  const rules = of(resources, 'Microsoft.Network/networkSecurityGroups').flatMap(n => n.properties.securityRules || []);
  const ssh = rules.filter(r => r.properties.access === 'Allow' && r.properties.destinationPortRange === '22').map(r => r.properties.sourceAddressPrefix);
  if (!ssh.length) add('pass', 'SSH is closed to the internet', 'No inbound SSH rule is created. Use the serial console or Bastion, or set a source range.');
  for (const source of ssh) {
    const range = cidr(source);
    if (['*', 'Internet'].includes(source) || range?.bits === 0) add('high', 'SSH is open to the whole internet', `Port 22 accepts connections from ${source}. Limit it to your own address.`);
    else if (range && range.bits < 24) add('warn', 'SSH is open to a wide range', `${source} covers ${(2 ** (32 - range.bits)).toLocaleString('en-US')} addresses. A /32 is one address.`);
    else add('pass', 'SSH is limited to a source range', `Port 22 accepts connections from ${source} only.`);
  }

  for (const rule of rules.filter(r => r.name !== 'allow-ssh' && r.properties.access === 'Allow')) {
    const { sourceAddressPrefix: source, destinationPortRange: port } = rule.properties;
    const range = portRange(port), open = ['*', 'Internet'].includes(source) || cidr(source)?.bits === 0;
    const admin = range && [22, 3389, 1433, 3306, 5432, 27017, 6379].find(p => p >= range.from && p <= range.to);
    if (admin && open) add('high', `Port ${admin} is open to the internet`, `Rule ${rule.name} accepts ${port} from ${source}.`);
    else if (open && !['80', '443'].includes(port)) add('warn', `Rule ${rule.name} is open to the internet`, `Port ${port} accepts connections from ${source}. Narrow the source if it is not a public service.`);
    else add('info', `Inbound port ${port} is allowed`, `Rule ${rule.name}, from ${source}.`);
  }

  const vms = of(resources, 'Microsoft.Compute/virtualMachines');
  const passwordOk = vms.filter(v => v.properties.osProfile.linuxConfiguration?.disablePasswordAuthentication !== true);
  if (passwordOk.length) add('high', 'Password sign-in is allowed', `On ${names(passwordOk)}.`);
  else if (vms.length) add('pass', 'SSH keys only', 'Password sign-in is disabled on every VM.');

  const subnets = of(resources, 'Microsoft.Network/virtualNetworks').flatMap(v => v.properties.subnets.map(s => ({ ...s, vnet: v.name })));
  const open = subnets.filter(s => !s.properties.networkSecurityGroup);
  if (open.length) add('warn', 'Subnets without a network security group', open.map(s => `${s.vnet}/${s.name}`).join(', '));
  else add('pass', 'Every subnet has a network security group', `${subnets.length} subnets.`);

  const accounts = of(resources, 'Microsoft.Storage/storageAccounts');
  const storage = [
    [a => a.properties.networkAcls?.defaultAction !== 'Deny', 'Storage accepts any network', 'Storage is denied by default', 'Only the storage subnet and trusted Azure services get in.'],
    [a => a.properties.allowBlobPublicAccess !== false, 'Anonymous blob access is possible', 'No anonymous blob access', 'Containers cannot be made public.'],
    [a => a.properties.supportsHttpsTrafficOnly !== true || a.properties.minimumTlsVersion !== 'TLS1_2', 'Old or unencrypted connections allowed', 'HTTPS with TLS 1.2 or newer', 'Plain HTTP and older TLS are refused.'],
  ];
  for (const [fails, badTitle, goodTitle, detail] of storage) {
    const failing = accounts.filter(fails);
    if (failing.length) add('high', badTitle, names(failing));
    else if (accounts.length) add('pass', goodTitle, detail);
  }
  if (accounts.some(a => a.sku.name === 'Standard_LRS')) add('warn', 'Storage is kept in one data centre', 'Standard_LRS survives a disk failure, not the loss of a zone.');

  const attached = of(resources, 'Microsoft.Network/networkInterfaces').filter(n => n.properties.ipConfigurations[0].properties.publicIPAddress).length;
  const nat = of(resources, 'Microsoft.Network/natGateways').length;
  if (attached) add('info', `${attached} VM${attached > 1 ? 's have' : ' has'} a public IP address`, 'Each can be addressed from the internet. Only rules in the security group decide what gets in.');
  else if (vms.length && !nat) add('warn', 'VMs may have no outbound internet', 'Without a public IP, add a NAT gateway if the VMs must download updates or send monitoring data. Newer virtual networks have no default outbound access.');
  if (nat) add('pass', 'Outbound traffic goes through a NAT gateway', 'VMs share a fixed outbound address and nothing can open a connection in through it.');
  else if (vms.length && attached) add('info', 'No NAT gateway', 'Outbound traffic leaves through each VM\'s own public IP address.');
  if (vms.length && !of(resources, 'Microsoft.DevTestLab/schedules').length) add('info', 'VMs run around the clock', 'Set a daily shutdown time if they are only needed in working hours.');
  if (accounts.length && accounts.every(a => (a.properties.networkAcls.virtualNetworkRules || []).length < 2)) add('info', 'The VMs cannot reach the storage accounts', 'Only the storage subnet is allowed in, and no VM is in it. Turn on storage access for VMs if they need it.');

  if (of(resources, 'Microsoft.OperationalInsights/workspaces').length) add('pass', 'Logs and metrics are collected', 'VMs and blob storage send data to a Log Analytics workspace.');
  else add('warn', 'Monitoring is off', 'Nothing records sign-ins, storage access or performance.');
  if (vms.length) add('info', 'Not covered by these templates', 'Backup, patch scheduling, Bastion, private endpoints and Azure Policy.');
  const order = { high: 0, warn: 1, info: 2, pass: 3 };
  return checks.sort((a, b) => order[a.level] - order[b.level]);
}

// What bills and what drives the bill. Deliberately no prices: they vary by region, agreement and time.
const COSTS = {
  'Microsoft.Compute/virtualMachines': ['Main cost', 'Charged for each hour a VM is allocated, according to its size. Deallocating stops this charge. The managed OS disk is billed separately, even while stopped.'],
  'Microsoft.Network/publicIPAddresses': ['Hourly', 'A Standard public IP is charged for each hour it exists.'],
  'Microsoft.Storage/storageAccounts': ['Usage', 'Charged by data stored and by operations. For the same data, LRS is cheapest, then ZRS, then GRS.'],
  'Microsoft.OperationalInsights/workspaces': ['Usage', 'Charged by gigabytes ingested, and for keeping data beyond the included retention period. Often the surprise on a bill.'],
  'Microsoft.Network/virtualNetworks/virtualNetworkPeerings': ['Traffic', 'Peering is charged per gigabyte moved between the networks.'],
  'Microsoft.Network/virtualNetworks': ['No charge', 'The network itself is free.'],
  'Microsoft.Network/networkSecurityGroups': ['No charge', 'Rules are free.'],
  'Microsoft.Network/networkInterfaces': ['No charge', 'Interfaces are free.'],
  'Microsoft.Insights/diagnosticSettings': ['Feeds logs', 'No charge itself; the data it sends is billed by the workspace.'],
  'Microsoft.Insights/dataCollectionRules': ['Feeds logs', 'No charge itself; what it collects is billed by the workspace.'],
  'Microsoft.Insights/dataCollectionRuleAssociations': ['No charge', 'Links a rule to a VM.'],
  'Microsoft.Compute/virtualMachines/extensions': ['No charge', 'The monitoring agent is free; its data is not.'],
  'Microsoft.Network/natGateways': ['Hourly', 'Charged for each hour the gateway exists and for each gigabyte it processes.'],
  'Microsoft.DevTestLab/schedules': ['No charge', 'Deallocates the VM daily, which stops its hourly charge until you start it again.'],
};
const RANK = ['Main cost', 'Hourly', 'Usage', 'Traffic', 'Feeds logs', 'No charge'];
export function costNotes(resources) {
  const counts = new Map();
  for (const r of resources) counts.set(r.type, (counts.get(r.type) || 0) + 1);
  return [...counts].map(([type, count]) => {
    const [kind, note] = COSTS[type] || ['Check', 'Look this type up in the pricing calculator.'];
    return { type, count, kind, note };
  }).sort((a, b) => RANK.indexOf(a.kind) - RANK.indexOf(b.kind) || a.type.localeCompare(b.type));
}
