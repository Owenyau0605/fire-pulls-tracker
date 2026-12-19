#!/usr/bin/env bash
# One run of the sales bot on GitHub (.github/workflows/sales.yml). Needs TZ=Asia/Hong_Kong.
#
#   loop.sh once    one check, then stop ("Run workflow" button)
#   loop.sh         check every minute while the shop is open (12:00-20:00), see below
#
# GitHub often starts scheduled runs hours late or skips them, so this does not count on a run starting
# on time. Any run that starts from 06:00 waits for 12:00, then checks every minute. GitHub stops a run
# after 6 hours, so a run hands over to a fresh one after about 5 hours (it starts the next run itself,
# with no schedule involved) and the last one stops at 20:00, with one more check at 20:10 for sales
# made at closing.
#
#   loop.sh plan [HH:MM]   print what a run starting now (or at HH:MM today) would do; changes nothing
set -e
here=$(cd "$(dirname "$0")" && pwd)
CYCLE=${CYCLE:-$here/cycle.sh}
MAX=${MAX:-$(( 5 * 3600 + 15 * 60 ))}   # longest one run keeps going

mode=$1
now=$(date +%s)
if [ "$mode" = plan ] && [ -n "$2" ]; then now=$(date -d "today $2" +%s); fi
early=$(date -d 'today 06:00' +%s)
open=$(date -d 'today 12:00' +%s)
close=$(date -d 'today 20:00' +%s)
hm() { date -d "@$1" +%H:%M; }

if [ "$mode" = once ] || [ "$now" -lt "$early" ] || [ "$now" -ge "$close" ]; then
  what=once
else
  what=loop
  stop=$(( now + MAX )); if [ "$stop" -gt "$close" ]; then stop=$close; fi
  begin=$now; if [ "$begin" -lt "$open" ]; then begin=$open; fi
  if [ "$begin" -gt "$stop" ]; then begin=$stop; fi
fi

if [ "$mode" = plan ]; then
  if [ "$what" = once ]; then echo "$(hm "$now"): one check, then stop"; exit 0; fi
  msg="$(hm "$now"): "
  if [ "$begin" -gt "$now" ]; then msg+="wait until $(hm "$begin"), "; fi
  if [ "$begin" -lt "$stop" ]; then msg+="check every minute until $(hm "$stop"), "; fi
  if [ "$stop" -lt "$close" ]; then msg+="start the next run"; else msg+="last check at 20:10"; fi
  echo "$msg"; exit 0
fi

if [ "$what" = once ]; then bash "$CYCLE"; exit 0; fi

if [ "$begin" -gt "$now" ]; then
  echo "Shop opens at 12:00, waiting until $(hm "$begin")."
  sleep $(( begin - $(date +%s) ))
fi
while [ "$(date +%s)" -lt "$stop" ]; do
  started=$(date +%s)
  bash "$CYCLE" || echo "This check failed, trying again next minute."
  wait=$(( 60 - ($(date +%s) - started) ))
  if [ "$wait" -gt 0 ]; then sleep "$wait"; fi
done

if [ "$stop" -lt "$close" ]; then
  echo "Handing over to a fresh run."
  gh workflow run sales.yml --repo "$GITHUB_REPOSITORY" --ref main -f keep_going=true \
    || echo "Could not start the next run; the next scheduled start will pick up."
else
  sleep 600
  bash "$CYCLE" || echo "The closing check failed."
  echo "Done for today."
fi
