#!/usr/bin/env bash
# Run from the repository root. Each invocation uses new output so earlier results remain available.
set -euo pipefail
out=${1:?usage: bash tools/face_video/adaptive_bench.sh NEW_DIR}
mkdir "$out"
bench=tools/face_video
export OPENBLAS_NUM_THREADS=1
node --test demo/js/sweep.test.mjs | tee "$out/tests.txt"
for seed in 101 202; do
  d="$out/$seed"
  node "$bench/synthetic_turn.mjs" "$d" "$seed" 53
  for mode in video adaptive_phone adaptive_small adaptive_desktop finest; do
    case "$mode" in
      video) opts=();;
      finest) opts=(--finest --look 30);;
      *) opts=(--adaptive "${mode#adaptive_}");;
    esac
    node "$bench/run.mjs" "$d" "${opts[@]}" | tee "$d/$mode.log"
  done
  python "$bench/profile_slices.py" "$d" video adaptive_phone adaptive_small adaptive_desktop finest | tee "$d/slices.ndjson"
done
python "$bench/score_repeat.py" "$out/101" "$out/202" video adaptive_phone adaptive_small adaptive_desktop finest | tee "$out/repeat.ndjson"
