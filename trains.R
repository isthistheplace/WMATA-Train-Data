# Prints where every Red Line train is now. Run: source("trains.R")
source("R/wmata.R")

positions <- positions_table(fetch_positions())   # every line
red <- red_trains(positions, circuit_index(fetch_routes()))
red$toward <- ifelse(red$dir == TO_GLENMONT, "Glenmont", "Shady Grove")
red$nearest_station <- unname(STATIONS[round(red$at)])
red <- red[order(red$toward, red$at), ]
print(red[c("train_id", "toward", "nearest_station", "cars", "seconds_there")], row.names = FALSE)
