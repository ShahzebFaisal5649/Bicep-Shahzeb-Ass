// Zone redundant storage accounts, each reachable only from its own subnet.
param location string
param accountNames array
param subnetIds array

resource accounts 'Microsoft.Storage/storageAccounts@2023-05-01' = [
  for (name, i) in accountNames: {
    name: name
    location: location
    sku: {
      name: 'Standard_ZRS'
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
