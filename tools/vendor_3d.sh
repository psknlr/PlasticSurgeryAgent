#!/usr/bin/env bash
# Rebuild the vendored 3D files the workspace serves (plasticraft/api/static/vendor, .../models):
#  - three.js, from the npm package at a pinned version whose integrity npm records, bundled with the two add-ons the
#    studio uses (OrbitControls, RoomEnvironment) into one minified ES module by esbuild at a pinned version;
#  - the Lee Perry-Smith head scan and its maps (CC BY 3.0) from the three.js repository at the same release tag,
#    checked against the SHA-256 sums below.
# Needs node/npm and network access to the npm registry and raw.githubusercontent.com. Run from the repository root.
set -euo pipefail

THREE_VERSION=0.187.0
THREE_INTEGRITY="sha512-Qiu7R+Cmh8CstZsY1uJOSWnVlfo7ZtNLV7mF8Jltk3LB3AtDu9cRZlcnRKkAk8Y4z6KKw35z7Y7Urd7jWY8etA=="
ESBUILD_VERSION=0.28.2
TAG="r${THREE_VERSION#0.}"; TAG="${TAG%.0}"   # 0.187.0 → r187
SCAN_SUMS="402b8a8ac9f03232e6d64b5962929703a069daf99d3c49ac8eb0e48bedc9c576  LeePerrySmith.glb
e976d73b31407f8d0967412bf468019ed26a5d5a32cf5811aabff7e816458a65  Map-COL.jpg
cbb96b60e355b804d9b6c7338372d13ec8cc7adf664f50a00a3d32c66afd293a  Map-SPEC.jpg
36925e51ad9b324b94e8faf4692da1b4132809f2762bb8d5bd549ffd215d4ca6  Infinite-Level_02_Tangent_SmoothUV.jpg
7cf4da43a6ae6d32f7f7d063fe129a19468af6f4fe7c53b937f83959709fcb50  LeePerrySmith_License.txt"

root="$(pwd)"
vendor="$root/plasticraft/api/static/vendor/three"
models="$root/plasticraft/api/static/models/lee-perry-smith"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# three.js: the published tarball, checked against the integrity npm recorded for it
cd "$work"
npm pack "three@$THREE_VERSION" --silent >/dev/null
got="sha512-$(openssl dgst -sha512 -binary "three-$THREE_VERSION.tgz" | base64 -w0)"
[ "$got" = "$THREE_INTEGRITY" ] || { echo "three-$THREE_VERSION.tgz: integrity mismatch" >&2; exit 1; }
mkdir -p build/node_modules && tar -xzf "three-$THREE_VERSION.tgz" -C build/node_modules && mv build/node_modules/package build/node_modules/three
npm install --prefix tools --no-audit --no-fund --silent "esbuild@$ESBUILD_VERSION" >/dev/null
cat > build/entry.js <<'JS'
export * from "three";
export { OrbitControls } from "three/addons/controls/OrbitControls.js";
export { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
JS
(cd build && "$work/tools/node_modules/.bin/esbuild" entry.js --bundle --minify --format=esm --target=es2020 \
  --legal-comments=eof --log-level=warning --outfile="$vendor/three.min.js")
cp build/node_modules/three/LICENSE "$vendor/LICENSE"

# the scan, from the three.js repository at the same release
mkdir -p scan && cd scan
for f in LeePerrySmith.glb Map-COL.jpg Map-SPEC.jpg Infinite-Level_02_Tangent_SmoothUV.jpg LeePerrySmith_License.txt; do
  curl -sfL --retry 3 -o "$f" "https://raw.githubusercontent.com/mrdoob/three.js/$TAG/examples/models/gltf/LeePerrySmith/$f"
done
echo "$SCAN_SUMS" | sha256sum -c --quiet
mkdir -p "$models"
cp LeePerrySmith.glb Map-COL.jpg Map-SPEC.jpg Infinite-Level_02_Tangent_SmoothUV.jpg "$models/"
cp LeePerrySmith_License.txt "$models/LICENSE.txt"
echo "three.js $THREE_VERSION → $vendor/three.min.js ($(wc -c < "$vendor/three.min.js") bytes); scan → $models"
