// Entry point: peered virtual networks, one VM and one storage account in each, plus monitoring.
targetScope = 'resourceGroup'

@description('One virtual network with an infra and a storage subnet.')
type networkConfig = {
  name: string
  addressPrefix: string
  infraPrefix: string
  storagePrefix: string
}

@description('An extra inbound allow rule on the network security group.')
type inboundRule = {
  name: string
  port: string
  source: string
}

@description('Region for every resource.')
param location string = resourceGroup().location

@description('Administrator user name on the VMs.')
@minLength(1)
@maxLength(32)
param adminUsername string = 'azureuser'

@description('SSH public key for the VM administrator.')
param sshPublicKey string

@description('CIDR allowed to SSH in, for example 203.0.113.7/32. Empty keeps SSH closed.')
param sshSourceAddressPrefix string = ''

@description('Size of each virtual machine.')
param vmSize string = 'Standard_B2s'

@description('One to four networks. Each gets a VM and a storage account, and all are peered with each other.')
@minLength(1)
@maxLength(4)
param networks networkConfig[] = [
  { name: 'vnet1', addressPrefix: '10.0.0.0/16', infraPrefix: '10.0.0.0/24', storagePrefix: '10.0.1.0/24' }
  { name: 'vnet2', addressPrefix: '10.1.0.0/16', infraPrefix: '10.1.0.0/24', storagePrefix: '10.1.1.0/24' }
]

@description('Give each VM a public IP address.')
param deployPublicIps bool = true

@description('Redundancy of the storage accounts.')
@allowed(['Standard_LRS', 'Standard_ZRS', 'Standard_GRS'])
param storageSku string = 'Standard_ZRS'

@description('Create the Log Analytics workspace, diagnostic settings and monitoring agents.')
param enableMonitoring bool = true

@description('Days that logs are kept.')
@minValue(30)
@maxValue(730)
param logRetentionDays int = 30

@description('Put a NAT gateway on each infra subnet so VMs have a fixed, outbound-only route to the internet.')
param deployNatGateway bool = false

@description('Let each VM subnet reach the storage account in its own network. Off keeps storage reachable from the storage subnet only.')
param allowVmStorageAccess bool = false

@description('Extra inbound ports to open, for example HTTPS. Empty adds no rules.')
@maxLength(10)
param inboundRules inboundRule[] = []

@description('Daily VM shutdown time in UTC as HHMM, for example 1900. Empty leaves the VMs running.')
@maxLength(4)
param autoShutdownTime string = ''

@description('Tags applied to every resource that supports them.')
param tags object = {}

var vmNames = [for i in range(0, length(networks)): 'vm${i + 1}']
var storageNames = [for i in range(0, length(networks)): 'st${uniqueString(resourceGroup().id)}${i + 1}']

module network './network/vnet.bicep' = {
  name: 'network'
  params: {
    location: location
    networks: networks
    sshSourceAddressPrefix: sshSourceAddressPrefix
    inboundRules: inboundRules
    deployNatGateway: deployNatGateway
    allowVmStorageAccess: allowVmStorageAccess
    tags: tags
  }
}

module compute './compute/vm.bicep' = {
  name: 'compute'
  params: {
    location: location
    subnetIds: network.outputs.infraSubnetIds
    vmNames: vmNames
    adminUsername: adminUsername
    sshPublicKey: sshPublicKey
    vmSize: vmSize
    deployPublicIps: deployPublicIps
    autoShutdownTime: autoShutdownTime
    tags: tags
  }
}

module storage './storage/storage.bicep' = {
  name: 'storage'
  params: {
    location: location
    accountNames: storageNames
    subnetIds: network.outputs.storageSubnetIds
    vmSubnetIds: allowVmStorageAccess ? network.outputs.infraSubnetIds : []
    skuName: storageSku
    tags: tags
  }
}

module monitoring './monitoring/monitor.bicep' = if (enableMonitoring) {
  name: 'monitoring'
  params: {
    location: location
    vmNames: vmNames
    storageAccountNames: storageNames
    retentionInDays: logRetentionDays
    tags: tags
  }
  dependsOn: [
    compute
    storage
  ]
}
