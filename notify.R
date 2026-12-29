# Sends phone notifications about Red Line trains near NoMa.
# Each run sends one Telegram message, then keeps editing it with the latest times.
#   Rscript notify.R         wait for the commute window, then update until it ends
#   Rscript notify.R --live=3   start now and keep updating for 3 minutes
#   Rscript notify.R --now   print one update right away, and send it if Telegram is set up
source("R/wmata.R")

# ---- Change these to suit your commute ----
DAYS <- 2:4                 # 1 is Monday, so Tuesday to Thursday
START <- "08:15"
END <- "09:00"
EVERY_MINUTES <- 1           # edits are silent; only the first message alerts you
DIRECTIONS <- c("Glenmont" = TO_GLENMONT, "Shady Grove" = TO_SHADY_GROVE)  # keep one or both
TIME_ZONE <- "America/New_York"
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
  updated <- paste("Updated", sub("^0", "", format(Sys.time(), "%I:%M %p", tz = TIME_ZONE)))
  list(title = "Red Line at NoMa", body = paste(c(lines, updated), collapse = "\n\n"))
}

telegram <- function(method, ...) {
  token <- trimws(Sys.getenv("TELEGRAM_BOT_TOKEN"))
  request("https://api.telegram.org") |>
    req_url_path(paste0("/bot", token, "/", method)) |>
    req_body_json(list(chat_id = trimws(Sys.getenv("TELEGRAM_CHAT_ID")), ...)) |>
    req_error(body = function(resp) resp_body_json(resp, check_type = FALSE)$description) |>
    req_timeout(15) |>
    req_perform() |>
    resp_body_json(check_type = FALSE)
}

# Sends a new message, or edits the one with this id. Returns the message id.
send_push <- function(message, id = NULL) {
  text <- paste0(message$title, "\n\n", message$body)
  if (!is.null(id)) {
    edited <- tryCatch({
      telegram("editMessageText", message_id = id, text = text)
      TRUE
    }, error = function(e) {
      why <- conditionMessage(e)
      if (grepl("message is not modified", why)) return(TRUE)
      if (grepl("message to edit not found|message can't be edited", why)) return(FALSE)
      stop(e)
    })
    if (edited) return(id)
  }
  telegram("sendMessage", text = text)$result$message_id
}

# Sends one message and keeps it up to date until the end time
run_updates <- function(end) {
  circuits <- NULL
  id <- NULL
  while (Sys.time() < end) {
    began <- Sys.time()
    clock <- function() format(Sys.time(), "%H:%M", tz = TIME_ZONE)
    tryCatch({
      if (is.null(circuits)) circuits <- circuit_index(fetch_routes())
      new_id <- send_push(build_message(circuits), id)
      message(clock(), if (identical(new_id, id)) " edited" else " sent")
      id <- new_id
    }, error = function(e) message(clock(), " failed: ", conditionMessage(e)))
    next_at <- began + EVERY_MINUTES * 60
    if (next_at >= end) break
    Sys.sleep(max(0, as.numeric(difftime(next_at, Sys.time(), units = "secs"))))
  }
  # A failed run makes GitHub email you
  if (is.null(id)) stop("No update could be sent.", call. = FALSE)
}

main <- function(args = commandArgs(trailingOnly = TRUE)) {
  has_telegram <- all(nzchar(Sys.getenv(c("TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"))))
  if (!nzchar(Sys.getenv("WMATA_API_KEY"))) stop("WMATA_API_KEY is not set. See the README.", call. = FALSE)

  if ("--now" %in% args) {
    update <- build_message(circuit_index(fetch_routes()))
    cat(update$title, "\n\n", update$body, "\n\n", sep = "")
    if (has_telegram) send_push(update)
    message(if (has_telegram) "Sent one update." else "The Telegram secrets are not set, so nothing was sent.")
    return(invisible())
  }
  if (!has_telegram) stop("TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID must both be set. See the README.", call. = FALSE)

  live <- as.numeric(sub("^--live=", "", grep("^--live=[0-9]+$", args, value = TRUE)))
  if (length(live)) return(run_updates(Sys.time() + min(live[1], 60) * 60))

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

  run_updates(window$end)
}

if (sys.nframe() == 0) main()
