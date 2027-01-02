# Fire Pulls Tracker

Sales and stock tracker for Fire Pulls TCG, a Pokémon card pack business selling from a rented mini-box at
The Giant Box in Hong Kong. All money is HK$. Live site: https://owenyau0605.github.io/fire-pulls-tracker/
(GitHub Pages, deployed from `main`). This repo is **public**: never commit passwords, emails, the ntfy topic or
other private details.

The owner checks the site on their phone and asks Claude (from any device) for changes. Keep replies short and plain.

## Files

- `index.html`: the whole tracker in one file: page, styles, script and data.
- `img/`: product photos. `PHOTO` in index.html maps product id → photo file.
- `watcher/check.js`: the ONE-POS sales check (see below). `watcher/settings.json`: its settings.
  `watcher/state.json`: which sales were already alerted today. The workflow writes this file; don't edit it by hand.
- `.github/workflows/sales.yml`: runs the check on GitHub's servers every minute, 12:00–20:00 Hong Kong time (`watcher/cycle.sh` is one check).

## Changing the tracker

1. `git pull --rebase` first. The sales bot commits to `main` all day.
2. Edit `index.html`, then commit and push to `main` (if this session may only push a branch, open a pull request and tell
   the owner to merge it; the site only changes once it is on `main`). The site updates about a minute later. Pages already open
   reload by themselves when `savedAt` changes.

The data is JSON inside `<script type="application/json" id="state">{"v":1,"savedAt":…}</script>`.
**Whenever the data changes, set `savedAt` to the current time in ms (`Date.now()`) and keep it directly after
`"v":1,`**, because the page's refresh script matches `id="state">{"v":1,"savedAt":(\d+)`. Edit the JSON with a
small Node script, not by hand: it is one long line.

Data shape:
- `budget` 5000, `start` "2026-12-01", `rent` 640 a month (mini-box rent).
- `rentPaid`: `{"2026-12":"2026-12-01"}`, rent month → date paid. Rent is never taken off automatically: add a month only
  when the owner says they paid it.
- `cashedOut`: total taken out of ONE-POS so far. The bot updates it. It only splits the Cash box: ONE-POS = all sales −
  `cashedOut`, bank = cash − ONE-POS + `bankExtra`. It never changes cash or profit.
- `bankExtra` 5: HK$5 of the owner's own money sitting in the business bank (checked against the real balance on Dec 28).
- `products`: `{id, name, lang, ppb (packs per box), price (selling price per pack or per box), unit?: "box"}`.
  Sealed boxes sold whole have `unit:"box"` and `ppb:1`. One set can be sold both ways: `m6a` (box) and `m6ap`
  (packs from an opened box), or `m2a` (packs) and `m2ab` (box).
  Raw single cards have `unit:"card"`, `ppb:1`, a name ending in " Raw" (`ar` = "AR Raw") and no photo; a buy's `boxes` is
  then the number of cards. ONE-POS names with "raw" plus the id ("AR Raw", "Raw AR") match them.
- `tx` buy: `{id, date, type:"buy", pid, boxes, amount (HK$ paid), ord (order number), stocked (date put on the shelf), pending?: true (ordered, not arrived), price? (selling price at the time, when the product's price has changed since), note?}`.
  Sales use up the oldest buy of a product first, and each sale's profit uses that buy's cost.
  Buys with the same `ord` show together as "Order N" on the stock shelf.
- `tx` sale: `{id, date, type:"sale", pid, packs (quantity), amount, note:"Giant Box POS", pos?}`. `pos` is the
  ONE-POS sale key the bot uses to avoid adding a sale twice. Never change or reuse it.

Adding a product means updating, in index.html: the product in the data, `PHOTO` (plus a photo in `img/`), and the
full-name map that appears twice (search for `M6a 30th Celebration`). If its ONE-POS item name does not start with
the product id, also add it to `map` in `watcher/settings.json`.

Rules the owner asked for:
- Cash-outs ("Refund 退款" rows with a minus total) and the shop's HK$5 cash-out fee never count in cash, sales or profit.
- All sales are labelled "Giant Box POS".
- The page is view-only. No edit buttons, product settings or delete buttons; the owner asks Claude instead.
- Theme is black and gold. The day chart and stock shelf stay on white panels.
- Day chart: the dotted "Daily average" line counts days from the start up to yesterday, plus today only after 20:00
  Hong Kong time, so today is a race against the past average.
- When a shipment arrives, remove `pending` from its buys. Order dates show as "Bought …" and "Stocked …".

## Sales bot (ONE-POS → site → phone)

`watcher/check.js` signs in to The Giant Box's ONE-POS (`https://www.one-pos.com/thegiantbox/`), reads every sale
since `allTimeFrom`, and adds to `index.html` any sale at or after `from` that the tracker does not have yet
(matched by `pos`). It then sends one ntfy alert for today's new sales. It also sends a "Not added to tracker" alert
for item names it can't match.

Login and alert topic come from repository secrets `ONEPOS_EMAIL`, `ONEPOS_PASSWORD` and `NTFY_TOPIC`
(Settings → Secrets and variables → Actions). Only the owner sets them. Never print, log or commit them.

Item name → product: `map` in `watcher/settings.json` (exact name) first, then the first word of the item name =
product id. For a set sold as both boxes and packs, "box"/"pack" in the name decides, otherwise the price.

Run a check now: Actions tab → "Sales check" → Run workflow, or `gh workflow run sales.yml`.
Locally (needs the three secrets as env vars, and TZ=Asia/Hong_Kong): `node watcher/check.js --list` lists today's
sales and changes nothing.
