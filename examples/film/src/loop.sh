#!/usr/bin/env bash
# Makes the silent loop at the top of the README from the first scenes: loop.sh out.webp [width] [fps] [quality]
# Its end fades into its beginning. Needs ffmpeg and img2webp.
set -euo pipefail
out=$1 width=${2:-1600} fps=${3:-30} quality=${4:-65}
length=7.55 fade=0.35
work=$(mktemp -d)
trap 'rm -r "$work"' EXIT
bun "$(dirname "$0")/render.tsx" "$work/film.mkv" --until "$length"
ffmpeg -v error -i "$work/film.mkv" -filter_complex "
  [0]split[all][start];
  [all]trim=start=$fade,setpts=PTS-STARTPTS[main];
  [start]trim=end=$fade,setpts=PTS-STARTPTS[head];
  [main][head]xfade=duration=$fade:offset=$(bc <<< "$length - 2 * $fade"),fps=$fps,scale=$width:-2:flags=lanczos" "$work/%04d.png" </dev/null
img2webp -loop 0 -min_size -d $((1000 / fps)) -lossy -q "$quality" -m 4 "$work"/*.png -o "$out"
