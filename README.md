# Azure infrastructure with Bicep

Modular Bicep templates for a small two-network environment, written for a cloud computing assignment.

> These templates are checked with the Bicep compiler and linter. They have **not** been deployed
> from this revision, and CI never signs in to Azure.

## Architecture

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
  st1[("Storage account 1 (ZRS)")] -->|service endpoint| s1
  st2[("Storage account 2 (ZRS)")] -->|service endpoint| s2
  law["Log Analytics workspace"]
  i1 & i2 -->|Azure Monitor agent + data collection rule| law
  st1 & st2 -->|blob diagnostics| law
```

| File | Creates |
| --- | --- |
| `main.bicep` | Wires the modules together |
| `network/vnet.bicep` | Network security group, two VNets, subnets, peering |
| `compute/vm.bicep` | Two Ubuntu 22.04 VMs with NICs and public IPs |
| `storage/storage.bicep` | Two storage accounts, denied by default, TLS 1.2, no public blobs |
| `monitoring/monitor.bicep` | Workspace, diagnostic settings, agent and data collection rule |

## Security choices

- SSH key login only; password login is disabled.
- No inbound SSH rule unless you give a source address range.
- No secrets or keys in the repository.

## Check

```sh
bicep build main.bicep
bicep lint main.bicep
```

## Deploy

Deploying creates billable resources (VMs, public IPs, ZRS storage, log ingestion).

```sh
export SSH_PUBLIC_KEY="$(cat ~/.ssh/id_ed25519.pub)"
export SSH_SOURCE_PREFIX="<your-ip>/32"   # optional
az group create --name rg-bicep-demo --location eastus
az deployment group what-if --resource-group rg-bicep-demo --parameters main.bicepparam
az deployment group create  --resource-group rg-bicep-demo --parameters main.bicepparam
# when finished
az group delete --name rg-bicep-demo
```
