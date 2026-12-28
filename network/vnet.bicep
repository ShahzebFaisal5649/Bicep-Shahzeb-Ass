// Two peered virtual networks, each with an 'infra' and a 'storage' subnet.
param location string
param networks array
@description('CIDR allowed to reach the VMs over SSH. Empty means no inbound SSH rule at all.')
param sshSourceAddressPrefix string = ''

resource nsg 'Microsoft.Network/networkSecurityGroups@2023-11-01' = {
  name: 'nsg-infra'
  location: location
  properties: {
    securityRules: empty(sshSourceAddressPrefix)
      ? []
      : [
          {
            name: 'allow-ssh'
            properties: {
              priority: 1000
              direction: 'Inbound'
              access: 'Allow'
              protocol: 'Tcp'
              sourceAddressPrefix: sshSourceAddressPrefix
              sourcePortRange: '*'
              destinationAddressPrefix: '*'
              destinationPortRange: '22'
            }
          }
        ]
  }
}

resource vnets 'Microsoft.Network/virtualNetworks@2023-11-01' = [
  for net in networks: {
    name: net.name
    location: location
    properties: {
      addressSpace: {
        addressPrefixes: [net.addressPrefix]
      }
      subnets: [
        {
          name: 'infra'
          properties: {
            addressPrefix: net.infraPrefix
            networkSecurityGroup: {
              id: nsg.id
            }
          }
        }
        {
          name: 'storage'
          properties: {
            addressPrefix: net.storagePrefix
            serviceEndpoints: [
              {
                service: 'Microsoft.Storage'
              }
            ]
          }
        }
      ]
    }
  }
]

// Peering is one directional, so create both directions.
resource peerings 'Microsoft.Network/virtualNetworks/virtualNetworkPeerings@2023-11-01' = [
  for i in range(0, 2): {
    parent: vnets[i]
    name: 'peering-to-${networks[1 - i].name}'
    properties: {
      allowVirtualNetworkAccess: true
      allowForwardedTraffic: true
      remoteVirtualNetwork: {
        id: vnets[1 - i].id
      }
    }
  }
]

output infraSubnetIds array = [for i in range(0, 2): '${vnets[i].id}/subnets/infra']
output storageSubnetIds array = [for i in range(0, 2): '${vnets[i].id}/subnets/storage']
