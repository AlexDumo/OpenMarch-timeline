#!/bin/bash
# usage: rec-lanes.sh <tag before|after> <dots> <lane:snareId>... ; records each lane, copies mp4 to /mnt/ssd/crab-reverse/noleg/rec/<tag>-<lane>.mp4
tag=$1; dots=$2; shift 2
mkdir -p /mnt/ssd/crab-reverse/noleg/rec
cd /mnt/ssd/worktrees/t3/OpenMarch/no-leg-switch-9093c7aec1428c2d
flag=--no-build; [ -n "${BUILD:-}" ] && flag=""  # BUILD=1: build the app before the first lane
for lane in "$@"; do
  name=${lane%%:*}; id=${lane##*:}
  echo "{\"follow\": $id, \"mode\": \"third\", \"seconds\": 356, \"clip\": \"$tag-$name\"}" > /mnt/ssd/crab-reverse/noleg/scen/config.json
  TIMEOUT=1500 ~/om-capture/capture /mnt/ssd/crab-reverse/noleg/scen/noleg-3d.mjs --repo . --dots "$dots" $flag --name "noleg-$tag-$name" > /mnt/ssd/crab-reverse/noleg/rec/$tag-$name.log 2>&1
  out=$(grep -o "/mnt/ssd/om-capture/runs/[^ ]*" /mnt/ssd/crab-reverse/noleg/rec/$tag-$name.log | tail -1)
  flag=--no-build
  cp "$out/$tag-$name.mp4" /mnt/ssd/crab-reverse/noleg/rec/ 2>/dev/null && echo "$name ok $(grep 'play clicked' $out/*.log /mnt/ssd/crab-reverse/noleg/rec/$tag-$name.log 2>/dev/null | head -1)" || echo "$name FAILED ($out)"
done
