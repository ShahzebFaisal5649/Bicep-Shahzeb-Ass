// Storage accounts, each reachable only from its own subnet.
param location string
param accountNames array
param subnetIds array
param skuName string = 'Standard_ZRS'
param tags object = {}

resource accounts 'Microsoft.Storage/storageAccounts@2023-05-01' = [
  for (name, i) in accountNames: {
    name: name
    location: location
    tags: tags
    sku: {
      name: skuName
    }
    kind: 'StorageV2'
    properties: {
      accessTier: 'Hot'
      supportsHttpsTrafficOnly: true
      minimumTlsVersion: 'TLS1_2'
      allowBlobPublicAccess: false
      networkAcls: {
        bypass: 'AzureServices'
        defaultAction: 'Deny'
        virtualNetworkRules: [
          {
            id: subnetIds[i]
            action: 'Allow'
          }
        ]
      }
    }
  }
]
