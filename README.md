# WMATA-Train-Data
DC Transit System API queries

Tracks DC Metro Red Line trains and tells you on Telegram where they are relative to NoMa, Tuesday to Thursday from 8:15 to 9:00 am. Each morning you get one message, which is then edited every minute.

| File | What it does |
| --- | --- |
| `notify.R` | Sends the notifications. Days, times and directions are at the top. |
| `trains.R` | Prints where every Red Line train is now. |
| `R/wmata.R` | WMATA API calls and location logic. |
| `docs/` | The website: arrivals at every station, a live map of all six lines, alerts and favorites. |
| `server/worker.js` | The website's server, which keeps the WMATA key private. |
| `.github/workflows/notify.yml` | Runs `notify.R` on schedule. |

## Set up notifications

1. Get a free [WMATA API key](https://developer.wmata.com/signup).
2. In Telegram, message [@BotFather](https://t.me/BotFather), send `/newbot` and follow the steps. It gives you a bot token. Keep it secret.
3. Open your new bot and tap **Start**. Bots can't message you until you do.
4. Open `https://api.telegram.org/bot<TOKEN>/getUpdates` in a browser, with your token in place of `<TOKEN>`. Your chat ID is the number after `"chat":{"id":`.
5. In this repository, go to **Settings > Secrets and variables > Actions** and add `WMATA_API_KEY`, `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`.
6. Go to **Actions > Red Line notifications > Run workflow** to send yourself a test. Set the minutes above 0 to watch it update. Without the Telegram secrets, the update only shows in the run's log.

## Set up the website

The website is at https://isthistheplace.github.io/WMATA-Train-Data/. GitHub Pages publishes it from the `main` branch, root folder. Visitors don't need a WMATA key: a small Cloudflare Worker, `metro-live`, adds it and answers only this website. The key is that Worker's `WMATA_API_KEY` secret, set under **Settings > Variables and Secrets** in Cloudflare. Add `?demo` to the address to see sample trains.

## Run it yourself

Put `WMATA_API_KEY=...`, `TELEGRAM_BOT_TOKEN=...` and `TELEGRAM_CHAT_ID=...` in `~/.Renviron`, or in Codespaces secrets, and restart R. Never commit them.

    Rscript trains.R
    Rscript notify.R --now
    Rscript tests/test.R

## Good to know

- Train locations are track circuits, not GPS, so places between stations are approximate.
- GitHub can start scheduled jobs late or skip them, and turns schedules off after 60 days without activity in the repository. If that happens, turn it back on in the Actions tab.

Not affiliated with WMATA.
