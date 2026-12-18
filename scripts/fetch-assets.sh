#!/usr/bin/env bash
set -euo pipefail

# Pinned free-license 3D weapon GLB models (CC BY 4.0) & Poly Haven HDRI (CC0) — see CREDITS.md
CKTANG_SHA="c5910238755ce9fbd86d964fdfa9cf183ea67dd3"
BASE_RAW="https://raw.githubusercontent.com/cktang88/3d-fps/${CKTANG_SHA}/public/assets/models"

mkdir -p public/models public/env

fetch_if_missing() {
  local dst="$1"
  local url="$2"
  if [ ! -s "$dst" ]; then
    echo "Fetching $dst..."
    curl -fsSL "$url" -o "$dst"
  fi
}

fetch_if_missing "public/models/scarl.glb"  "${BASE_RAW}/fp/scarl.glb"
fetch_if_missing "public/models/mp5a5.glb"  "${BASE_RAW}/fp/mp5a5.glb"
fetch_if_missing "public/models/p226.glb"   "${BASE_RAW}/fp/p226.glb"
fetch_if_missing "public/models/m24.glb"    "${BASE_RAW}/fp/m24.glb"
fetch_if_missing "public/models/optics.glb" "${BASE_RAW}/weapons/optics.glb"
fetch_if_missing "public/env/studio_small_09_1k.hdr" "https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/1k/studio_small_09_1k.hdr"

sha256sum -c <<'SHA'
f57c2c8a5fce09b3a3454a14cd63d36b5c9eb7249d631981fd4a367f03a532df  public/models/scarl.glb
90f223cbd44a75463a09b5cefaa594cbc8a61276ce31ba0b0734c8735701e1da  public/models/mp5a5.glb
816f5aabef75c58d659728d3b8cac80ea4257475fc2dd325b00349b4fe3ab966  public/models/p226.glb
593badedbcb40e310e8f6328f39c0b52bbca02be4fce9a503e3e47b1c7c7f86d  public/models/m24.glb
67ea0a365d519c32ed00543f81240696bdf7675de4fb4ab43cd7fa1f9933a82f  public/models/optics.glb
e7cfda5f4e98e623db12b8bfd0184e048488e4855d9c83e2751fb44a32e80c45  public/env/studio_small_09_1k.hdr
SHA
echo "All 6 3D/HDRI assets verified!"
