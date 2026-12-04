#!/usr/bin/env bash
# osprey-pkg is a host binary, so it ships through GitHub Releases, Homebrew and Scoop
# [PACKAGE-RELEASED-OSPREY] (#83). Writes Formula/osprey-pkg.rb and bucket/osprey-pkg.json from the
# release's SHA256SUMS and commits each through the GitHub contents API.
# Usage: publish-taps.sh <tag> <SHA256SUMS>   (GH_TOKEN: contents:write on the tap and the bucket)
set -euo pipefail
tag=$1 sums=$2
version=${tag#v}
base="https://github.com/Nimblesite/osprey-packages/releases/download/$tag"
sum() { awk -v f="osprey-pkg-$tag-$1" '$2 == f { print $1 }' "$sums" | grep -E '^[0-9a-f]{64}$'; }
mac=$(sum darwin-arm64.tar.gz) linux=$(sum linux-x64.tar.gz) win=$(sum win32-x64.zip)

formula=$(cat <<RUBY
class OspreyPkg < Formula
  desc "Osprey package manager client"
  homepage "https://packages.ospreylang.dev"
  version "$version"
  license "MIT"

  on_macos do
    on_arm do
      url "$base/osprey-pkg-$tag-darwin-arm64.tar.gz"
      sha256 "$mac"
    end
  end

  on_linux do
    on_intel do
      url "$base/osprey-pkg-$tag-linux-x64.tar.gz"
      sha256 "$linux"
    end
  end

  def install
    bin.install "osprey-pkg"
  end

  test do
    assert_match "commands: ", pipe_output("#{bin}/osprey-pkg", "help")
  end
end
RUBY
)

manifest=$(jq -n --arg v "$version" --arg u "$base/osprey-pkg-$tag-win32-x64.zip" --arg h "$win" --arg d "osprey-pkg-$tag-win32-x64" '{
  version: $v, description: "Osprey package manager client", homepage: "https://packages.ospreylang.dev", license: "MIT",
  architecture: { "64bit": { url: $u, hash: $h, extract_dir: $d } }, bin: ["osprey-pkg.exe"],
  checkver: { github: "https://github.com/Nimblesite/osprey-packages" },
  autoupdate: { architecture: { "64bit": {
    url: "https://github.com/Nimblesite/osprey-packages/releases/download/v$version/osprey-pkg-v$version-win32-x64.zip",
    extract_dir: "osprey-pkg-v$version-win32-x64" } } } }')

put() { # repo path content
  local sha
  sha=$(gh api "repos/$1/contents/$2" --jq .sha 2>/dev/null || true)
  gh api -X PUT "repos/$1/contents/$2" -f message="osprey-pkg $tag" -f content="$(printf '%s\n' "$3" | base64 | tr -d '\n')" ${sha:+-f sha="$sha"} --jq .commit.sha
}
put Nimblesite/homebrew-tap Formula/osprey-pkg.rb "$formula"
put Nimblesite/scoop-bucket bucket/osprey-pkg.json "$manifest"
