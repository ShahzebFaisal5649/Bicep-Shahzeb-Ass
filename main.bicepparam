using './main.bicep'

// Read from the environment so no key or address is committed.
param sshPublicKey = readEnvironmentVariable('SSH_PUBLIC_KEY', '')
param sshSourceAddressPrefix = readEnvironmentVariable('SSH_SOURCE_PREFIX', '')
