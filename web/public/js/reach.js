// "Can A reach B?" answered from the resources the templates would create: public addresses, subnet
// security rules (with Azure's default rules), peering, service endpoints and storage firewalls.
// It reasons about the network only, not about whether anything is listening or who is signed in.
import { cidr, portRange } from './params.js';

const of = (resources, type) => resources.filter(r => r.type === type);
const last = id => String(id).split('/').pop();
const subnetRef = id => /virtualNetworks\/([^/]+)\/subnets\/([^/]+)/.exec(id || '')?.slice(1);

export function endpoints(resources) {
  return {
    vms: of(resources, 'Microsoft.Compute/virtualMachines').map(r => r.name),
    stores: of(resources, 'Microsoft.Storage/storageAccounts').map(r => r.name),
  };
}

function machine(resources, name) {
  const vm = of(resources, 'Microsoft.Compute/virtualMachines').find(v => v.name === name);
  if (!vm) return null;
  const nic = of(resources, 'Microsoft.Network/networkInterfaces').find(n => n.name === last(vm.properties.networkProfile.networkInterfaces[0].id));
  const config = nic.properties.ipConfigurations[0].properties;
  const [net, subnetName] = subnetRef(config.subnet.id);
  const vnet = of(resources, 'Microsoft.Network/virtualNetworks').find(v => v.name === net);
  const subnet = vnet.properties.subnets.find(s => s.name === subnetName);
  return {
    name, net, subnetName, subnet,
    prefix: subnet.properties.addressPrefix,
    publicIp: !!config.publicIPAddress,
    nat: !!subnet.properties.natGateway,
  };
}

const peered = (resources, a, b) => of(resources, 'Microsoft.Network/virtualNetworks/virtualNetworkPeerings')
  .some(p => p.name.split('/')[0] === a && last(p.properties.remoteVirtualNetwork.id) === b && p.properties.allowVirtualNetworkAccess);

// The first inbound rule of the subnet's security group that matches, including Azure's default rules.
export function inboundRule(resources, subnet, source, port) {
  const nsgName = last(subnet.properties.networkSecurityGroup?.id || '');
  if (!nsgName) return { name: 'no security group', access: 'Allow', priority: 0 };
  const nsg = of(resources, 'Microsoft.Network/networkSecurityGroups').find(n => n.name === nsgName);
  const matchesSource = prefix => {
    if (prefix === '*') return true;
    if (source.internet) {
      if (prefix === 'Internet') return true;
      const range = cidr(prefix), ip = cidr(`${source.ip}/32`);
      return !!(range && ip && ip.first >= range.first && ip.first <= range.last);
    }
    if (prefix === 'VirtualNetwork') return true;
    const range = cidr(prefix), from = cidr(source.prefix);
    return !!(range && from && from.first >= range.first && from.last <= range.last);
  };
  const rules = [...nsg.properties.securityRules].filter(r => r.properties.direction === 'Inbound').sort((a, b) => a.properties.priority - b.properties.priority);
  for (const { name, properties: p } of rules) {
    const range = p.destinationPortRange === '*' ? { from: 1, to: 65535 } : portRange(p.destinationPortRange);
    if (range && port >= range.from && port <= range.to && matchesSource(p.sourceAddressPrefix)) return { name, access: p.access, priority: p.priority };
  }
  return source.internet ? { name: 'DenyAllInBound', access: 'Deny', priority: 65500 } : { name: 'AllowVnetInBound', access: 'Allow', priority: 65000 };
}

export function reach(resources, { from, to, port = 22, sourceIp = '' }) {
  const steps = [], path = [];
  const step = (state, title, detail) => steps.push({ state, title, detail });
  const done = (verdict, summary) => ({ verdict, summary, steps, path });
  const source = from === 'internet' ? null : machine(resources, from.slice(3));
  const target = to.startsWith('vm:') ? machine(resources, to.slice(3)) : null;
  const store = to.startsWith('store:') ? of(resources, 'Microsoft.Storage/storageAccounts').find(a => a.name === to.slice(6)) : null;
  if (from !== 'internet' && !source) return done('blocked', 'That machine is not part of this design.');
  if (to !== 'internet' && !target && !store) return done('blocked', 'That destination is not part of this design.');
  if (from === to) return done('unsure', 'Source and destination are the same machine.');
  if (from === 'internet' && to === 'internet') return done('unsure', 'Choose a machine or a storage account.');
  const ip = sourceIp.trim() || '198.51.100.10';
  if (from === 'internet' && !cidr(`${ip}/32`)) return done('unsure', 'Write the source as one IPv4 address, like 203.0.113.7.');
  if (target && (!Number.isInteger(port) || port < 1 || port > 65535)) return done('unsure', 'Ports run from 1 to 65535.');

  if (from === 'internet') {
    path.push('internet');
    if (store) {
      step('stop', 'Storage firewall', `${store.name} denies every network that is not listed. Internet addresses are not listed.`);
      path.push(`store:${store.name}`);
      return done('blocked', 'The internet cannot reach this storage account.');
    }
    if (!target.publicIp) {
      step('stop', 'No public address', `${target.name} has no public IP, so there is nothing on the internet to connect to. A NAT gateway only lets traffic out.`);
      path.push(`nsg:${target.net}`);
      return done('blocked', `The internet cannot reach ${target.name}.`);
    }
    step('ok', 'Public address', `${target.name} has a public IP address.`);
    path.push(`nsg:${target.net}`);
    const rule = inboundRule(resources, target.subnet, { internet: true, ip }, port);
    if (rule.access !== 'Allow') {
      step('stop', `Security group: ${rule.name}`, `Priority ${rule.priority} denies TCP ${port} from ${ip}.`);
      return done('blocked', `Port ${port} on ${target.name} is closed to ${ip}.`);
    }
    step('ok', `Security group: ${rule.name}`, `Priority ${rule.priority} allows TCP ${port} from ${ip}.`);
    path.push(`vm:${target.name}`);
    return done('allowed', `${ip} can open TCP ${port} on ${target.name}.`);
  }

  path.push(`vm:${source.name}`);
  if (to === 'internet') {
    if (source.nat) {
      step('ok', 'NAT gateway', `Traffic leaves through the NAT gateway of ${source.net} with its fixed address.`);
      path.push(`nat:${source.net}`, 'internet');
      return done('allowed', `${source.name} can reach the internet through the NAT gateway.`);
    }
    if (source.publicIp) {
      step('ok', 'Public address', `Traffic leaves with the public IP of ${source.name}. Default outbound rules allow it.`);
      path.push('internet');
      return done('allowed', `${source.name} can reach the internet.`);
    }
    step('maybe', 'No explicit way out', 'No public IP and no NAT gateway. Newer virtual networks have no default outbound access, so do not count on it.');
    path.push(`nsg:${source.net}`);
    return done('unsure', `${source.name} may have no internet access.`);
  }

  if (target) {
    if (source.net !== target.net) {
      path.push(`nsg:${source.net}`);
      if (!peered(resources, source.net, target.net) || !peered(resources, target.net, source.net)) {
        step('stop', 'Peering', `${source.net} and ${target.net} are not peered.`);
        return done('blocked', `${source.name} has no route to ${target.name}.`);
      }
      step('ok', 'Peering', `${source.net} and ${target.net} are peered both ways, so private addresses route between them.`);
    } else step('ok', 'Same network', `Both machines are in ${source.net}.`);
    path.push(`nsg:${target.net}`);
    const rule = inboundRule(resources, target.subnet, { prefix: source.prefix }, port);
    if (rule.access !== 'Allow') {
      step('stop', `Security group: ${rule.name}`, `Priority ${rule.priority} denies TCP ${port}.`);
      return done('blocked', `Port ${port} on ${target.name} is closed to ${source.name}.`);
    }
    step('ok', `Security group: ${rule.name}`, `Priority ${rule.priority} allows TCP ${port} from ${source.prefix}.`);
    path.push(`vm:${target.name}`);
    return done('allowed', `${source.name} can open TCP ${port} on ${target.name} over its private address.`);
  }

  const allowed = (store.properties.networkAcls.virtualNetworkRules || []).map(r => subnetRef(r.id).join('/'));
  const mine = `${source.net}/${source.subnetName}`;
  const endpoint = (source.subnet.properties.serviceEndpoints || []).some(e => e.service === 'Microsoft.Storage');
  path.push(`nsg:${source.net}`, `store:${store.name}`);
  if (allowed.includes(mine) && endpoint) {
    step('ok', 'Service endpoint', `${mine} has the Microsoft.Storage endpoint.`);
    step('ok', 'Storage firewall', `${store.name} lists ${mine}. Reading data still needs a key or a role assignment.`);
    return done('allowed', `${source.name} can reach ${store.name} on HTTPS.`);
  }
  step('stop', 'Storage firewall', `${store.name} only lists ${allowed.join(', ')}. ${source.name} is in ${mine}.`);
  return done('blocked', `${source.name} cannot reach ${store.name}.`);
}
