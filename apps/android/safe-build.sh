#!/usr/bin/env bash
# Runs build.sh under a thermal guard: low priority, limited cores, and the whole build is frozen
# (SIGSTOP) in a run/idle duty cycle and whenever the CPU package reaches LIMIT_C, resuming once it cools below RESUME_C.
#   CORES=0 LIMIT_C=85 RESUME_C=72 ./safe-build.sh install
set -uo pipefail
cd "$(dirname "$0")"
CORES="${CORES:-0}"; LIMIT_C="${LIMIT_C:-85}"; RESUME_C="${RESUME_C:-72}"
# Duty cycle: run RUN_S seconds, then freeze for IDLE_S, so turbo bursts never accumulate heat.
RUN_S="${RUN_S:-0.04}"; IDLE_S="${IDLE_S:-0.06}"
SENSOR=""
for h in /sys/class/hwmon/hwmon*; do
  [ "$(cat "$h/name" 2>/dev/null)" = coretemp ] && SENSOR="$h/temp1_input" && break
done
temp() { if [ -n "$SENSOR" ]; then echo $(( $(cat "$SENSOR") / 1000 )); else echo 0; fi; }

echo "guard: cores=$CORES limit=${LIMIT_C}°C start=$(temp)°C"
setsid nice -n 19 taskset -c "$CORES" ./build.sh "$@" & PID=$!
PGID=$PID; MAX=0; PAUSES=0
while kill -0 "$PID" 2>/dev/null; do
  t=$(temp); (( t > MAX )) && MAX=$t
  if (( t >= LIMIT_C )); then
    kill -STOP -- -"$PGID" 2>/dev/null; PAUSES=$((PAUSES+1))
    while (( $(temp) >= RESUME_C )); do sleep 0.2; done
    kill -CONT -- -"$PGID" 2>/dev/null
  fi
  sleep "$RUN_S"
  kill -STOP -- -"$PGID" 2>/dev/null; sleep "$IDLE_S"; kill -CONT -- -"$PGID" 2>/dev/null
done
wait "$PID"; RC=$?
echo "guard: exit=$RC peak=${MAX}°C pauses=$PAUSES end=$(temp)°C"
exit $RC
