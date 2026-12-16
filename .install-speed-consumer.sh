# #11640 consumer proof: this repository builds against @tangle-network/sandbox whose optional peers are listed only
# in peerDependenciesMeta (agent-container PR 27018), compared with the same published SDK as it is.
# Usage: bash consumer.sh '<build command>' ['<build command>' ...]
set -u
SDKV=1.0.1114
NPMJS=https://registry.npmjs.org/
X=$HOME/p11640c
rm -rf "$HOME/p11640c"
mkdir -p "$X/new"
(cd "$X" && npm pack --registry="$NPMJS" "@tangle-network/sandbox@$SDKV" > pack.out 2>&1) || { cat "$X/pack.out"; exit 3; }
cp "$X/tangle-network-sandbox-$SDKV.tgz" "$X/sandbox-old.tgz"
tar xzf "$X/sandbox-old.tgz" -C "$X/new"
node -e "const fs=require('fs'),f='$X/new/package/package.json',j=JSON.parse(fs.readFileSync(f));console.log('PEERS_REMOVED',Object.keys(j.peerDependencies||{}).join(','),'META_KEPT',Object.keys(j.peerDependenciesMeta||{}).join(','));delete j.peerDependencies;fs.writeFileSync(f,JSON.stringify(j,null,2))"
tar czf "$X/sandbox-new.tgz" -C "$X/new" package
cp package.json "$X/package.json.orig"
cp pnpm-lock.yaml "$X/pnpm-lock.yaml.orig"
[ -f pnpm-workspace.yaml ] && cp pnpm-workspace.yaml "$X/pnpm-workspace.yaml.orig"
echo "ENV at=$(date -u +%FT%TZ) repo=$(git remote get-url origin 2>/dev/null) head=$(git rev-parse HEAD) node=$(node -v) pnpm=$(pnpm -v)"
scope() { # what pnpm linked beside each installed copy of the SDK
  for d in node_modules/.pnpm/@tangle-network+sandbox@*; do
    [ -d "$d" ] || continue
    echo "SCOPE $1 $(basename "$d"): $(ls "$d/node_modules" | grep -v '^@tangle-network$' | tr '\n' ' ')$(ls "$d/node_modules/@tangle-network" 2> /dev/null | sed 's/^/@tangle-network\//' | tr '\n' ' ')"
  done
}
builds() { # label
  local rc=0
  for c in "${CMDS[@]}"; do
    local t0
    t0=$(date +%s)
    bash -c "$c" > "$X/$1-build.log" 2>&1
    local r=$?
    echo "BUILD $1 [$c] exit=$r s=$(($(date +%s) - t0))"
    [ $r -eq 0 ] || { tail -n 25 "$X/$1-build.log"; rc=$r; }
  done
  return $rc
}
use() { # label tgz: point every copy of the SDK at the tarball, then install
  cp "$X/package.json.orig" package.json
  cp "$X/pnpm-lock.yaml.orig" pnpm-lock.yaml
  # pnpm 10 takes overrides from pnpm-workspace.yaml when it has them
  if [ -f "$X/pnpm-workspace.yaml.orig" ]; then
    cp "$X/pnpm-workspace.yaml.orig" pnpm-workspace.yaml
    if grep -q '^overrides:' pnpm-workspace.yaml; then
      sed -i "s|^overrides:|overrides:\n  '@tangle-network/sandbox': file:$2|" pnpm-workspace.yaml
    else
      printf "overrides:\n  '@tangle-network/sandbox': file:%s\n" "$2" >> pnpm-workspace.yaml
    fi
  fi
  node -e "
    const fs=require('fs'),j=JSON.parse(fs.readFileSync('package.json')),spec='file:$2';
    for (const k of ['dependencies','devDependencies','optionalDependencies']) if (j[k]?.['@tangle-network/sandbox']) j[k]['@tangle-network/sandbox']=spec;
    j.pnpm=j.pnpm||{};j.pnpm.overrides={...(j.pnpm.overrides||{}),'@tangle-network/sandbox':spec};
    fs.writeFileSync('package.json',JSON.stringify(j,null,2));"
  local t0
  t0=$(date +%s)
  pnpm install --no-frozen-lockfile > "$X/$1-install.log" 2>&1
  local r=$?
  echo "INSTALL $1 exit=$r s=$(($(date +%s) - t0))"
  [ $r -eq 0 ] || tail -n 25 "$X/$1-install.log"
  return $r
}
CMDS=("$@")
scope pinned
builds pinned
echo "RESULT pinned rc=$?"
use old "$X/sandbox-old.tgz" && { scope old; builds old; }
echo "RESULT old rc=$?"
use new "$X/sandbox-new.tgz" && { scope new; builds new; }
echo "RESULT new rc=$?"
cp "$X/package.json.orig" package.json
cp "$X/pnpm-lock.yaml.orig" pnpm-lock.yaml
[ -f "$X/pnpm-workspace.yaml.orig" ] && cp "$X/pnpm-workspace.yaml.orig" pnpm-workspace.yaml
echo "P11640C DONE at=$(date -u +%FT%TZ)"
