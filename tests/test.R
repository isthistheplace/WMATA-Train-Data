# Checks the logic on made-up data, with no key or network. Run: Rscript tests/test.R
source("R/wmata.R")
source("notify.R")

# 10 circuits between stations. Track 1 runs to Glenmont, track 2 uses ids from 2000.
n <- length(STATIONS)
route <- function(track) list(LineCode = "RD", TrackNum = track, TrackCircuits = rev(lapply(
  0:((n - 1) * 10), function(i) list(SeqNum = i, CircuitId = track * 1000 + i,
    StationCode = if (i %% 10 == 0) names(STATIONS)[i / 10 + 1]))))
circuits <- circuit_index(list(route(1), route(2), list(LineCode = "BL", TrackCircuits = list())))
circuit <- function(track, at) track * 1000 + (at - 1) * 10
stopifnot(all.equal(unname(circuits[as.character(circuit(1, HOME))]), HOME),
          all.equal(unname(circuits[as.character(circuit(2, 5.5))]), 5.5))

train <- function(id, at, dir, dest, line = "RD", service = "Normal") list(
  TrainId = id, LineCode = line, DestinationStationCode = dest, DirectionNum = if (dir > 0) 1 else 2,
  CircuitId = circuit(if (dir > 0) 1 else 2, at), CarCount = 8, SecondsAtLocation = 0, ServiceType = service)
raw <- list(
  train("far", HOME - 5, 1, "B11"),
  train("near", HOME - 1.5, 1, "B11"),
  train("passed", HOME + 0.5, 1, "B11"),
  train("short", HOME - 1, 1, "B03"),           # ends before NoMa
  train("yard", HOME - 0.5, 1, "B11", service = "NoPassengers"),
  train("west", HOME + 3, -1, "A15"),
  train("unknown", HOME + 8, -1, NULL),
  train("blank", HOME, 1, NULL, line = NULL))
trains <- red_trains(positions_table(raw), circuits)
east <- nearest_train(trains, TO_GLENMONT)
west <- nearest_train(trains, TO_SHADY_GROVE)
stopifnot(east$train_id == "near", west$train_id == "west",
          describe_train(east) == "between Judiciary Square and Union Station, 2 stops away",
          describe_train(west) == "at Fort Totten, 3 stops away",
          describe_train(trains[0, ]) == "no train on its way yet",
          nrow(red_trains(positions_table(list()), circuits)) == 0)

due <- list(list(Line = "RD", Min = "12", DestinationCode = "B11", Group = "1"),
            list(Line = "RD", Min = "ARR", DestinationCode = "B11", Group = "1"),
            list(Line = "RD", Min = "4", DestinationCode = "A15", Group = "2"),
            list(Line = "--", Min = "", DestinationCode = NULL, Group = "2"),
            list(Line = "RD", Min = "---", DestinationCode = NULL, Group = "2"))
stopifnot(say_arrivals(arrivals_toward(due, TO_GLENMONT)) == "arriving, then 12 min",
          say_arrivals(arrivals_toward(due, TO_SHADY_GROVE)) == "4 min",
          say_arrivals(arrivals_toward(list(), 1)) == "no times listed")

# Single tracking: no codes, and both directions on one platform side
single <- list(list(Line = "RD", Min = "3", DestinationName = "Shady Grv", Group = "1"),
               list(Line = "RD", Min = "5", DestinationName = "Glenmont", Group = "1"),
               list(Line = "RD", Min = "9", DestinationName = "Train", Group = "2"))
stopifnot(arrivals_toward(single, TO_GLENMONT) == "5",
          identical(arrivals_toward(single, TO_SHADY_GROVE), c("3", "9")))

# 8:15 in New York is 13:15 UTC in winter and 12:15 UTC in summer
utc <- function(x) as.POSIXct(x, tz = "UTC")
stopifnot(commute_window(utc("2026-12-29 12:00"))$start == utc("2026-12-29 13:15"),
          commute_window(utc("2027-06-29 11:00"))$start == utc("2027-06-29 12:15"),
          commute_window(utc("2026-12-29 12:00"))$commute_day,
          !commute_window(utc("2026-12-28 12:00"))$commute_day,
          !commute_window(utc("2027-01-01 12:00"))$commute_day)

fetch_positions <- function() raw
fetch_arrivals <- function() due
cat(build_message(circuits)$body, "\n\nAll checks passed\n")
