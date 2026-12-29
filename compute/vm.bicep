// One Ubuntu VM per subnet id, with SSH key login only.
param location string
param subnetIds array
param vmNames array
param adminUsername string
@description('SSH public key, for example the contents of id_ed25519.pub.')
param sshPublicKey string
param vmSize string
param deployPublicIps bool = true
param autoShutdownTime string = ''
param tags object = {}

resource publicIps 'Microsoft.Network/publicIPAddresses@2023-11-01' = [
  for name in vmNames: if (deployPublicIps) {
    name: '${name}-pip'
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

resource nics 'Microsoft.Network/networkInterfaces@2023-11-01' = [
  for (name, i) in vmNames: {
    name: '${name}-nic'
    location: location
    tags: tags
    properties: {
      ipConfigurations: [
        {
          name: 'ipconfig1'
          properties: {
            privateIPAllocationMethod: 'Dynamic'
            subnet: {
              id: subnetIds[i]
            }
            publicIPAddress: deployPublicIps
              ? {
                  id: publicIps[i].id
                }
              : null
          }
        }
      ]
    }
  }
]

resource vms 'Microsoft.Compute/virtualMachines@2024-03-01' = [
  for (name, i) in vmNames: {
    name: name
    location: location
    tags: tags
    identity: {
      type: 'SystemAssigned' // used by the Azure Monitor agent
    }
    properties: {
      hardwareProfile: {
        vmSize: vmSize
      }
      osProfile: {
        computerName: name
        adminUsername: adminUsername
        linuxConfiguration: {
          disablePasswordAuthentication: true
          ssh: {
            publicKeys: [
              {
                path: '/home/${adminUsername}/.ssh/authorized_keys'
                keyData: sshPublicKey
              }
            ]
          }
        }
      }
      storageProfile: {
        imageReference: {
          publisher: 'Canonical'
          offer: '0001-com-ubuntu-server-jammy'
          sku: '22_04-lts-gen2'
          version: 'latest'
        }
        osDisk: {
          createOption: 'FromImage'
          managedDisk: {
            storageAccountType: 'Standard_LRS'
          }
        }
      }
      networkProfile: {
        networkInterfaces: [
          {
            id: nics[i].id
          }
        ]
      }
    }
  }
]

// Stops and deallocates each VM once a day, so it is not billed overnight.
resource shutdowns 'Microsoft.DevTestLab/schedules@2018-09-15' = [
  for (name, i) in vmNames: if (!empty(autoShutdownTime)) {
    name: 'shutdown-computevm-${name}'
    location: location
    tags: tags
    properties: {
      status: 'Enabled'
      taskType: 'ComputeVmShutdownTask'
      dailyRecurrence: {
        time: autoShutdownTime
      }
      timeZoneId: 'UTC'
      notificationSettings: {
        status: 'Disabled'
      }
      targetResourceId: vms[i].id
    }
  }
]
