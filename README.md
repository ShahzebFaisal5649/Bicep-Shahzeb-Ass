# Azure network with Bicep, and a planner for it

Modular Bicep templates for peered virtual networks with a Linux VM and a storage account in each, plus monitoring.
`web/` is a planner for them: draw the topology in 3D, change parameters, review the security settings and take a
`.bicepparam` file to deploy with. It never signs in to Azure or asks for credentials.

> The templates are checked with the Bicep compiler and linter. They have **not** been deployed to Azure from
> this revision, and CI never signs in to Azure.

## Default architecture

```mermaid
flowchart LR
  subgraph vnet1["vnet1 10.0.0.0/16"]
    i1["infra 10.0.0.0/24<br/>vm1 + public IP"]
    s1["storage 10.0.1.0/24"]
  end
  subgraph vnet2["vnet2 10.1.0.0/16"]
    i2["infra 10.1.0.0/24<br/>vm2 + public IP"]
    s2["storage 10.1.1.0/24"]
  end
  vnet1 <-->|peering| vnet2
  st1[("Storage account 1")] -->|service endpoint| s1
  st2[("Storage account 2")] -->|service endpoint| s2
  law["Log Analytics workspace"]
  i1 & i2 -->|Azure Monitor agent + data collection rule| law
  st1 & st2 -->|blob diagnostics| law
```

| File | Creates |
| --- | --- |
| `main.bicep` | Parameters, and wires the modules together |
| `network/vnet.bicep` | Network security group, VNets, subnets, full mesh peering |
| `compute/vm.bicep` | Ubuntu 22.04 VMs with NICs and optional public IPs |
| `storage/storage.bicep` | Storage accounts, denied by default, TLS 1.2, no public blobs |
| `monitoring/monitor.bicep` | Workspace, diagnostic settings, agent and data collection rule |

## Parameters

| Name | Default |
| --- | --- |
| `sshPublicKey` | required |
| `networks` | the two networks above (one to four) |
| `sshSourceAddressPrefix` | empty: SSH closed |
| `deployPublicIps` | `true` |
| `adminUsername` | `azureuser` |
| `vmSize` | `Standard_B2s` |
| `storageSku` | `Standard_ZRS` |
| `enableMonitoring`, `logRetentionDays` | `true`, `30` |
| `location` | the resource group's region |
| `tags` | none |

Without public IPs the VMs may have no outbound internet access; add a NAT gateway if they need it.

## Planner

```sh
cd web
npm start      # http://localhost:3000, no packages to install
npm test       # set BICEP=/path/to/bicep to also check generated files with the compiler
```

It works from the compiled templates (`web/public/data/template.json`). After changing any `.bicep` file run
`node web/scripts/build-template.mjs` (with `BICEP` set if the CLI is not on the path); CI fails if it is stale.

**Deploy to Vercel:** import the repository and set **Root Directory** to `web`. No build step, no environment variables.

The 3D view and checks are computed in the browser from your parameters. The checks and cost notes are rough
guidance, not an audit or a price quote. Azure does the real validation: run `what-if` before deploying.

## Check the templates

```sh
bicep build main.bicep
bicep lint main.bicep
```

## Deploy the templates

Deploying creates billable resources (VMs, disks, public IPs, storage, log ingestion).

```sh
export SSH_PUBLIC_KEY="$(cat ~/.ssh/id_ed25519.pub)"
export SSH_SOURCE_PREFIX="<your-ip>/32"   # optional
az group create --name rg-network --location eastus
az deployment group what-if --resource-group rg-network --parameters main.bicepparam
az deployment group create  --resource-group rg-network --parameters main.bicepparam
# when finished
az group delete --name rg-network
```
