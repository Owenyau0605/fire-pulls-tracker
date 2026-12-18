#!/usr/bin/env bash
# One sales check: read ONE-POS, save new sales to the site, publish, then send alerts.
# Alerts go out only after the push worked, so a retry never sends one twice.
set -e
pushed=0
for try in 1 2 3; do
  git fetch -q origin main
  git reset -q --hard origin/main
  node watcher/check.js
  git add index.html watcher/state.json
  if git diff --cached --quiet; then break; fi
  git commit -q -m "$(cat watcher/.out/message.txt)"
  if git push -q origin HEAD:main; then echo "Saved."; pushed=1; break; fi
  echo "The site was changed at the same moment, trying again."
  if [ "$try" = 3 ]; then exit 1; fi
  sleep 5
done
if [ "$pushed" = 1 ]; then
  gh api -X POST "repos/$GITHUB_REPOSITORY/pages/builds" --silent || echo "Pages will publish on its own."
fi
node watcher/check.js --notify
