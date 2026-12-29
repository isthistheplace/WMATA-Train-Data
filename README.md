# WMATA-Train-Data
DC Transit System API queries

Tracks DC Metro Red Line trains and sends phone notifications about where they are relative to NoMa, Tuesday to Thursday from 8:15 to 9:00 am.

| File | What it does |
| --- | --- |
| `notify.R` | Sends the notifications. Days, times and directions are at the top. |
| `trains.R` | Prints where every Red Line train is now. |
| `R/wmata.R` | WMATA API calls and location logic. |
| `docs/` | The live map website, for GitHub Pages. |
| `.github/workflows/notify.yml` | Runs `notify.R` on schedule. |

## Set up notifications

1. Get a free [WMATA API key](https://developer.wmata.com/signup).
2. Install the [ntfy](https://ntfy.sh) app and subscribe to a topic with a long, random name. Anyone who knows the name can read it.
3. In this repository, go to **Settings > Secrets and variables > Actions** and add `WMATA_API_KEY` and `NTFY_TOPIC`.
4. Go to **Actions > Red Line notifications > Run workflow** to send yourself a test. Without `NTFY_TOPIC`, the update only shows in the run's log.

## Set up the website

Go to **Settings > Pages**, choose **Deploy from a branch**, then `main` and `/docs`. The site asks for your WMATA key, saves it in your browser and sends it only to WMATA. Add `?demo` to the address to see sample trains.

## Run it yourself

Put `WMATA_API_KEY=...` and `NTFY_TOPIC=...` in `~/.Renviron`, or in Codespaces secrets, and restart R. Never commit them.

    Rscript trains.R
    Rscript notify.R --now
    Rscript tests/test.R

## Good to know

- Train locations are track circuits, not GPS, so places between stations are approximate.
- GitHub can start scheduled jobs late or skip them, and turns schedules off after 60 days without activity in the repository. If that happens, turn it back on in the Actions tab.

Not affiliated with WMATA.
