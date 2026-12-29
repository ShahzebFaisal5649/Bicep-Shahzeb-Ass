// Fully peered virtual networks, each with an 'infra' and a 'storage' subnet.
param location string
param networks array
@description('CIDR allowed to reach the VMs over SSH. Empty means no inbound SSH rule at all.')
param sshSourceAddressPrefix string = ''
param inboundRules array = []
param deployNatGateway bool = false
param allowVmStorageAccess bool = false
param tags object = {}

var sshRules = empty(sshSourceAddressPrefix)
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

var extraRules = [
  for (rule, i) in inboundRules: {
    name: 'allow-${rule.name}'
    properties: {
      priority: 1100 + (i * 10)
      direction: 'Inbound'
      access: 'Allow'
      protocol: 'Tcp'
      sourceAddressPrefix: rule.source
      sourcePortRange: '*'
      destinationAddressPrefix: '*'
      destinationPortRange: rule.port
    }
  }
]

resource nsg 'Microsoft.Network/networkSecurityGroups@2023-11-01' = {
  name: 'nsg-infra'
  location: location
  tags: tags
  properties: {
    securityRules: concat(sshRules, extraRules)
  }
}

resource natIps 'Microsoft.Network/publicIPAddresses@2023-11-01' = [
  for net in networks: if (deployNatGateway) {
    name: '${net.name}-nat-pip'
    location: location
    tags: tags
    sku: {
      name: 'Standard'
    }
    properties: {
      publicIPAllocationMethod: 'Static'
    }
  }
]

resource natGateways 'Microsoft.Network/natGateways@2023-11-01' = [
  for (net, i) in networks: if (deployNatGateway) {
    name: '${net.name}-nat'
    location: location
    tags: tags
    sku: {
      name: 'Standard'
    }
    properties: {
      idleTimeoutInMinutes: 4
      publicIpAddresses: [
        {
          id: natIps[i].id
        }
      ]
    }
  }
]

resource vnets 'Microsoft.Network/virtualNetworks@2023-11-01' = [
  for (net, i) in networks: {
    name: net.name
    location: location
    tags: tags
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
            natGateway: deployNatGateway
              ? {
                  id: natGateways[i].id
                }
              : null
            serviceEndpoints: allowVmStorageAccess
              ? [
                  {
                    service: 'Microsoft.Storage'
                  }
                ]
              : []
          }
        }
        {
          name: 'storage'
          properties: {
            addressPrefix: net.storagePrefix
            networkSecurityGroup: {
              id: nsg.id
            }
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

// Peering is one directional, so create one for every ordered pair of networks. Azure allows one
// peering change on a network at a time, so they are created one by one.
@batchSize(1)
resource peerings 'Microsoft.Network/virtualNetworks/virtualNetworkPeerings@2023-11-01' = [
  for i in range(0, length(networks) * (length(networks) - 1)): {
    parent: vnets[i / (length(networks) - 1)]
    name: 'peering-to-${networks[i % (length(networks) - 1) < i / (length(networks) - 1) ? i % (length(networks) - 1) : i % (length(networks) - 1) + 1].name}'
    properties: {
      allowVirtualNetworkAccess: true
      allowForwardedTraffic: true
      remoteVirtualNetwork: {
        id: vnets[i % (length(networks) - 1) < i / (length(networks) - 1) ? i % (length(networks) - 1) : i % (length(networks) - 1) + 1].id
      }
    }
  }
]

output infraSubnetIds array = [for i in range(0, length(networks)): '${vnets[i].id}/subnets/infra']
output storageSubnetIds array = [for i in range(0, length(networks)): '${vnets[i].id}/subnets/storage']
