# Osprey Packages development container

This repository shares the single Linux CI image `ghcr.io/nimblesite/osprey-devcontainer:amd64`, built from the `shared` stage of [Nimblesite/osprey/.devcontainer/Dockerfile](https://github.com/Nimblesite/osprey/blob/main/.devcontainer/Dockerfile) and shared across `osprey`, `osprey-packages`, `osprey-native`, `osprey-examples`, and `perception`. Nothing is installed after the container starts.

## Open it

With Docker, VS Code, and the Dev Containers extension installed, open the repository and select **Dev Containers: Reopen in Container**. Give the Docker VM at least 4 CPUs, 12 GB of memory, and 64 GB of disk.

The checkout is mounted at `/workspace` as user `vscode`. Build artifacts (`target/`) and `scripts/node_modules` live in Docker volumes so container and host builds never mix. The container runs `linux/amd64` to match GitHub Actions and the released `linux-x64` Osprey compiler and `deslop` archives.

## Run CI checks

```sh
make ci
make _lint
make _release-proofs
make _registry-infra-check
```

Set `GH_TOKEN` on the host before opening the container (or run `gh auth login` inside it) for targets that read the GitHub API (such as `make _issue-graph`).

## Change a tool

All shared Linux tools live in `Nimblesite/osprey`'s `scripts/ci/install-tools.sh` and `.devcontainer/Dockerfile` (`shared` stage). Remove `osprey-packages-*` Docker volumes to reset cached build outputs.
