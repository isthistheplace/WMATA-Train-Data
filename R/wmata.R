# WMATA API calls, and the logic that works out where Red Line trains are.
library(httr2)

# Stations in order, from Shady Grove to Glenmont
STATIONS <- c(
  A15 = "Shady Grove", A14 = "Rockville", A13 = "Twinbrook", A12 = "North Bethesda",
  A11 = "Grosvenor-Strathmore", A10 = "Medical Center", A09 = "Bethesda",
  A08 = "Friendship Heights", A07 = "Tenleytown-AU", A06 = "Van Ness-UDC",
  A05 = "Cleveland Park", A04 = "Woodley Park", A03 = "Dupont Circle",
  A02 = "Farragut North", A01 = "Metro Center", B01 = "Gallery Place",
  B02 = "Judiciary Square", B03 = "Union Station", B35 = "NoMa",
  B04 = "Rhode Island Ave", B05 = "Brookland-CUA", B06 = "Fort Totten",
  B07 = "Takoma", B08 = "Silver Spring", B09 = "Forest Glen", B10 = "Wheaton",
  B11 = "Glenmont"
)
HOME <- match("B35", names(STATIONS))
TO_GLENMONT <- 1
TO_SHADY_GROVE <- -1

wmata_get <- function(path, ..., api_key = Sys.getenv("WMATA_API_KEY")) {
  if (!nzchar(api_key)) stop("WMATA_API_KEY is not set. See the README.", call. = FALSE)
  request("https://api.wmata.com") |>
    req_url_path_append(path) |>
    req_url_query(...) |>
    req_headers(api_key = api_key, .redact = "api_key") |>
    req_retry(max_tries = 3) |>
    req_timeout(15) |>
    req_perform() |>
    resp_body_json(check_type = FALSE)
}

# One column of a list of records. JSON null and missing fields become NA.
field <- function(records, name, type = character(1)) {
  vapply(records, function(r) {
    v <- r[[name]]
    if (is.null(v)) v <- NA
    as(v, class(type))
  }, type)
}

fetch_positions <- function() wmata_get("TrainPositions/TrainPositions", contentType = "json")$TrainPositions
fetch_routes <- function() wmata_get("TrainPositions/StandardRoutes", contentType = "json")$StandardRoutes
fetch_arrivals <- function() wmata_get("StationPrediction.svc/json/GetPrediction/B35")$Trains

# Every train in the system, one row each
positions_table <- function(records) {
  data.frame(
    train_id = field(records, "TrainId"),
    line = field(records, "LineCode"),
    destination = field(records, "DestinationStationCode"),
    direction_num = field(records, "DirectionNum", numeric(1)),
    circuit = field(records, "CircuitId", numeric(1)),
    cars = field(records, "CarCount", numeric(1)),
    seconds_there = field(records, "SecondsAtLocation", numeric(1)),
    service = field(records, "ServiceType")
  )
}

# Gives each Red Line track circuit a place on the line. 18.5 is halfway
# between the 18th and 19th stations. Names are circuit ids.
circuit_index <- function(routes) {
  red <- Filter(function(r) identical(r$LineCode, "RD"), routes)
  out <- lapply(red, function(route) {
    seq_num <- field(route$TrackCircuits, "SeqNum", numeric(1))
    ids <- field(route$TrackCircuits, "CircuitId", numeric(1))
    at <- match(field(route$TrackCircuits, "StationCode"), names(STATIONS))
    ord <- order(seq_num)
    ids <- ids[ord]
    at <- at[ord]
    stops <- which(!is.na(at))
    if (length(stops) < 2) return(NULL)
    setNames(approx(stops, at[stops], seq_along(at), rule = 2)$y, ids)
  })
  out <- unlist(out)
  if (!length(out)) stop("WMATA returned no Red Line track data.", call. = FALSE)
  out
}

# Red Line trains in service: `at` is the place on the line, `dir` the direction
red_trains <- function(positions, circuits) {
  t <- positions[positions$line %in% "RD" & positions$service %in% "Normal", ]
  t$at <- unname(circuits[as.character(t$circuit)])
  t <- t[!is.na(t$at), ]
  t$end <- match(t$destination, names(STATIONS))
  t$dir <- ifelse(!is.na(t$end) & abs(t$end - t$at) > 0.5, sign(t$end - t$at),
                  ifelse(t$direction_num %in% 1, TO_GLENMONT, TO_SHADY_GROVE))
  t
}

# The closest train that is still to leave NoMa and goes at least that far
nearest_train <- function(trains, dir) {
  gap <- (HOME - trains$at) * dir
  ok <- trains$dir == dir & gap > -0.04 &
    (is.na(trains$end) | (trains$end - HOME) * dir >= 0)
  trains <- trains[ok, ]
  trains[order(abs(HOME - trains$at)), ][seq_len(min(1, nrow(trains))), ]
}

describe_train <- function(train) {
  if (!nrow(train)) return("no train on its way yet")
  here <- round(train$at)
  if (abs(train$at - here) < 0.06) {
    if (here == HOME) return("at NoMa now")
    place <- paste("at", STATIONS[[here]])
  } else {
    from <- if (train$dir > 0) floor(train$at) else ceiling(train$at)
    place <- paste("between", STATIONS[[from]], "and", STATIONS[[from + train$dir]])
  }
  stops <- ceiling(abs(HOME - train$at) - 0.06)
  sprintf("%s, %d stop%s away", place, as.integer(stops), if (stops == 1) "" else "s")
}

# The station that a full or shortened name means, as its place on the line, or NA
station_named <- function(names) {
  letters_only <- function(x) gsub("[^a-z]", "", tolower(x))
  known <- letters_only(STATIONS)
  vapply(letters_only(names), function(w) {
    if (is.na(w) || nchar(w) < 4) return(NA_integer_)
    hit <- grep(paste0("^", paste(strsplit(w, "")[[1]], collapse = ".*")), known)
    if (length(hit)) hit[1] else NA_integer_
  }, integer(1), USE.NAMES = FALSE)
}

# Predicted arrivals at NoMa in one direction, soonest first ("BRD", "ARR", "4")
arrivals_toward <- function(records, dir) {
  records <- Filter(function(r) identical(r$Line, "RD") &&
                      grepl("^(BRD|ARR|[0-9]+)$", if (is.null(r$Min)) "" else r$Min), records)
  if (!length(records)) return(character())
  # The code is often missing, and names are shortened ("Shady Grv"). The platform
  # side (Group) is the last resort: single tracking puts both directions on one side.
  end <- match(field(records, "DestinationCode"), names(STATIONS))
  end <- ifelse(is.na(end), station_named(field(records, "DestinationName")), end)
  going <- ifelse(!is.na(end) & end != HOME, sign(end - HOME),
                  ifelse(field(records, "Group") %in% "1", TO_GLENMONT, TO_SHADY_GROVE))
  mins <- field(records, "Min")[going == dir]
  rank <- suppressWarnings(ifelse(mins == "BRD", -2, ifelse(mins == "ARR", -1, as.numeric(mins))))
  mins[order(rank)]
}

say_arrivals <- function(mins) {
  if (!length(mins)) return("no times listed")
  first <- switch(mins[1], BRD = "boarding", ARR = "arriving", paste(mins[1], "min"))
  later <- grep("^[0-9]+$", mins[-1], value = TRUE)
  if (length(later)) paste0(first, ", then ", later[1], " min") else first
}
