CREATE TABLE IF NOT EXISTS event_capacity (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  capacity INTEGER NOT NULL CHECK (capacity > 0)
);
