// Entry point: two peered VNets, one VM and one storage account in each, plus monitoring.
targetScope = 'resourceGroup'

param location string = resourceGroup().location
param adminUsername string = 'azureuser'
@description('SSH public key for the VM administrator.')
param sshPublicKey string
@description('CIDR allowed to SSH in, for example 203.0.113.7/32. Empty keeps SSH closed.')
param sshSourceAddressPrefix string = ''
param vmSize string = 'Standard_B2s'

var networks = [
  { name: 'vnet1', addressPrefix: '10.0.0.0/16', infraPrefix: '10.0.0.0/24', storagePrefix: '10.0.1.0/24' }
  { name: 'vnet2', addressPrefix: '10.1.0.0/16', infraPrefix: '10.1.0.0/24', storagePrefix: '10.1.1.0/24' }
]
var vmNames = ['vm1', 'vm2']
var storageNames = [
  'st${uniqueString(resourceGroup().id)}1'
  'st${uniqueString(resourceGroup().id)}2'
]

module network './network/vnet.bicep' = {
  name: 'network'
  params: {
    location: location
    networks: networks
    sshSourceAddressPrefix: sshSourceAddressPrefix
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
  }
}

module storage './storage/storage.bicep' = {
  name: 'storage'
  params: {
    location: location
    accountNames: storageNames
    subnetIds: network.outputs.storageSubnetIds
  }
}

module monitoring './monitoring/monitor.bicep' = {
  name: 'monitoring'
  params: {
    location: location
    vmNames: vmNames
    storageAccountNames: storageNames
  }
  dependsOn: [
    compute
    storage
  ]
}
