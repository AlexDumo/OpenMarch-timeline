#!/bin/bash
# usage: overlay.sh <mp4> <t1> <t2>: crops the playback overlay at two video times, side by side, for calibration
f=$1; o=/mnt/ssd/crab-reverse/noleg/rec/$(basename $f .mp4)-ov.png
ffmpeg -loglevel error -y -ss $2 -i $f -frames:v 1 -vf "crop=260:40:200:955" /tmp/claude-1000/ov1.png
ffmpeg -loglevel error -y -ss $3 -i $f -frames:v 1 -vf "crop=260:40:200:955" /tmp/claude-1000/ov2.png
ffmpeg -loglevel error -y -i /tmp/claude-1000/ov1.png -i /tmp/claude-1000/ov2.png -filter_complex vstack,scale=520:-1 $o; echo $o
