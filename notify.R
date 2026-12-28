# Sends phone notifications about Red Line trains near NoMa.
#   Rscript notify.R         wait for the commute window, then update until it ends
#   Rscript notify.R --now   send one update right away
source("R/wmata.R")

# ---- Change these to suit your commute ----
DAYS <- 2:4                 # 1 is Monday, so Tuesday to Thursday
START <- "08:15"
END <- "09:00"
EVERY_MINUTES <- 5
DIRECTIONS <- c("Glenmont" = TO_GLENMONT, "Shady Grove" = TO_SHADY_GROVE)  # keep one or both
TIME_ZONE <- "America/New_York"
SITE <- "https://isthistheplace.github.io/WMATA-Train-Data/"
# --------------------------------------------

commute_window <- function(now) {
  day <- format(now, "%Y-%m-%d", tz = TIME_ZONE)
  list(
    commute_day = as.integer(format(now, "%u", tz = TIME_ZONE)) %in% DAYS,
    start = as.POSIXct(paste(day, START), tz = TIME_ZONE),
    end = as.POSIXct(paste(day, END), tz = TIME_ZONE)
  )
}

build_message <- function(circuits) {
  trains <- red_trains(positions_table(fetch_positions()), circuits)
  arrivals <- fetch_arrivals()
  mins <- lapply(DIRECTIONS, function(d) arrivals_toward(arrivals, d))
  lines <- Map(function(name, d) {
    paste0("To ", name, ": ", say_arrivals(mins[[name]]),
           "\nNearest train: ", describe_train(nearest_train(trains, d)))
  }, names(DIRECTIONS), DIRECTIONS)
  list(title = "Red Line at NoMa", body = paste(lines, collapse = "\n\n"))
}

send_push <- function(message, topic = Sys.getenv("NTFY_TOPIC")) {
  request("https://ntfy.sh") |>
    req_body_json(list(topic = topic, title = message$title, message = message$body,
                       tags = list("metro"), click = SITE)) |>
    req_timeout(15) |>
    req_perform()
  invisible()
}

main <- function(args = commandArgs(trailingOnly = TRUE)) {
  if (!nzchar(Sys.getenv("NTFY_TOPIC"))) stop("NTFY_TOPIC is not set. See the README.", call. = FALSE)
  if (!nzchar(Sys.getenv("WMATA_API_KEY"))) stop("WMATA_API_KEY is not set. See the README.", call. = FALSE)

  if ("--now" %in% args) {
    send_push(build_message(circuit_index(fetch_routes())))
    message("Sent one update.")
    return(invisible())
  }

  window <- commute_window(Sys.time())
  if (!window$commute_day || Sys.time() >= window$end) {
    message("Outside the commute window. Nothing to do.")
    return(invisible())
  }
  wait <- as.numeric(difftime(window$start, Sys.time(), units = "secs"))
  if (wait > 0) {
    message("Waiting until ", START, ".")
    Sys.sleep(wait)
  }

  circuits <- NULL
  sent <- 0
  while (Sys.time() < window$end) {
    began <- Sys.time()
    tryCatch({
      if (is.null(circuits)) circuits <- circuit_index(fetch_routes())
      send_push(build_message(circuits))
      sent <- sent + 1
      message(format(Sys.time(), "%H:%M", tz = TIME_ZONE), " sent")
    }, error = function(e) message(format(Sys.time(), "%H:%M", tz = TIME_ZONE), " failed: ", conditionMessage(e)))
    next_at <- began + EVERY_MINUTES * 60
    if (next_at >= window$end) break
    Sys.sleep(max(0, as.numeric(difftime(next_at, Sys.time(), units = "secs"))))
  }
  # A failed run makes GitHub email you
  if (!sent) stop("No update could be sent this morning.", call. = FALSE)
}

if (sys.nframe() == 0) main()
