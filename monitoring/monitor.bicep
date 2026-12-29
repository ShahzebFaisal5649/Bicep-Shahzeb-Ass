// Log Analytics workspace, diagnostic settings and the Azure Monitor agent.
param location string
param vmNames array
param storageAccountNames array
param retentionInDays int = 30
param tags object = {}
param workspaceName string = 'law-${uniqueString(resourceGroup().id)}'

resource workspace 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: workspaceName
  location: location
  tags: tags
  properties: {
    sku: {
      name: 'PerGB2018'
    }
    retentionInDays: retentionInDays
  }
}

resource vms 'Microsoft.Compute/virtualMachines@2024-03-01' existing = [
  for name in vmNames: {
    name: name
  }
]

resource accounts 'Microsoft.Storage/storageAccounts@2023-05-01' existing = [
  for name in storageAccountNames: {
    name: name
  }
]

resource blobServices 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' existing = [
  for i in range(0, length(storageAccountNames)): {
    parent: accounts[i]
    name: 'default'
  }
]

resource vmDiagnostics 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = [
  for (name, i) in vmNames: {
    scope: vms[i]
    name: '${name}-diag'
    properties: {
      workspaceId: workspace.id
      metrics: [
        {
          category: 'AllMetrics'
          enabled: true
        }
      ]
    }
  }
]

resource blobDiagnostics 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = [
  for (name, i) in storageAccountNames: {
    scope: blobServices[i]
    name: '${name}-diag'
    properties: {
      workspaceId: workspace.id
      metrics: [
        {
          category: 'Transaction'
          enabled: true
        }
      ]
      logs: [
        for category in ['StorageRead', 'StorageWrite', 'StorageDelete']: {
          category: category
          enabled: true
        }
      ]
    }
  }
]

// The agent collects nothing until a data collection rule is associated with the VM.
resource rule 'Microsoft.Insights/dataCollectionRules@2022-06-01' = {
  name: 'dcr-linux'
  location: location
  tags: tags
  kind: 'Linux'
  properties: {
    dataSources: {
      syslog: [
        {
          name: 'syslog'
          streams: ['Microsoft-Syslog']
          facilityNames: ['auth', 'authpriv', 'daemon', 'syslog']
          logLevels: ['Warning', 'Error', 'Critical', 'Alert', 'Emergency']
        }
      ]
      performanceCounters: [
        {
          name: 'perf'
          streams: ['Microsoft-Perf']
          samplingFrequencyInSeconds: 60
          counterSpecifiers: [
            '\\Processor(*)\\% Processor Time'
            '\\Memory(*)\\% Used Memory'
            '\\Logical Disk(*)\\% Used Space'
          ]
        }
      ]
    }
    destinations: {
      logAnalytics: [
        {
          name: 'workspace'
          workspaceResourceId: workspace.id
        }
      ]
    }
    dataFlows: [
      {
        streams: ['Microsoft-Syslog', 'Microsoft-Perf']
        destinations: ['workspace']
      }
    ]
  }
}

resource agents 'Microsoft.Compute/virtualMachines/extensions@2024-03-01' = [
  for (name, i) in vmNames: {
    parent: vms[i]
    name: 'AzureMonitorLinuxAgent'
    location: location
    tags: tags
    properties: {
      publisher: 'Microsoft.Azure.Monitor'
      type: 'AzureMonitorLinuxAgent'
      typeHandlerVersion: '1.0'
      autoUpgradeMinorVersion: true
      enableAutomaticUpgrade: true
    }
  }
]

resource associations 'Microsoft.Insights/dataCollectionRuleAssociations@2022-06-01' = [
  for (name, i) in vmNames: {
    scope: vms[i]
    name: 'dcra-${name}'
    properties: {
      dataCollectionRuleId: rule.id
    }
  }
]
