// Starting points. Each one only changes parameters of main.bicep.
const net = (name, i) => ({ name, addressPrefix: `10.${i}.0.0/16`, infraPrefix: `10.${i}.0.0/24`, storagePrefix: `10.${i}.1.0/24` });

export const PRESETS = [
  { id: 'default', name: 'Two peered networks (template default)', values: {} },
  { id: 'dev', name: 'One development machine', values: { networks: [net('dev', 0)], storageSku: 'Standard_LRS', enableMonitoring: false, autoShutdownTime: '1900' } },
  { id: 'web', name: 'Web front end and data network', values: { networks: [net('web', 0), net('data', 1)], inboundRules: [{ name: 'https', port: '443', source: 'Internet' }], allowVmStorageAccess: true } },
  { id: 'private', name: 'Private: no public addresses', values: { deployPublicIps: false, deployNatGateway: true, allowVmStorageAccess: true } },
  { id: 'hub', name: 'Four peered networks', values: { networks: [net('hub', 0), net('apps', 1), net('data', 2), net('test', 3)] } },
];
