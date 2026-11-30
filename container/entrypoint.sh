#!/bin/sh
# MapLibre Native needs an X display for its GL context. Xvfb is started
# directly rather than through xvfb-run, whose start-up handshake hangs
# when it runs as a container's PID 1.
set -e
display=:99
rm -f /tmp/.X99-lock /tmp/.X11-unix/X99
Xvfb "$display" -screen 0 64x64x24 -nolisten tcp >/dev/null 2>&1 &
i=0
while [ ! -S /tmp/.X11-unix/X99 ]; do
  i=$((i + 1))
  if [ "$i" -gt 100 ]; then
    echo "Xvfb did not start" >&2
    exit 1
  fi
  sleep 0.1
done
export DISPLAY="$display"
exec node /app/server.mjs "$@"
