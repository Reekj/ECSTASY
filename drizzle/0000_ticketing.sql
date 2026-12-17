CREATE TABLE event_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  registration_open INTEGER NOT NULL DEFAULT 0 CHECK (registration_open IN (0,1)),
  updated_at TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE reservations (
  id TEXT PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  token TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  phone TEXT NOT NULL UNIQUE,
  arrival_ack INTEGER NOT NULL CHECK(arrival_ack=1),
  privacy_ack INTEGER NOT NULL CHECK(privacy_ack=1),
  created_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','cancelled')),
  checked_in_at TEXT,
  checked_in_by TEXT,
  email_status TEXT NOT NULL DEFAULT 'pending' CHECK(email_status IN ('pending','sending','sent','failed','not_configured')),
  email_attempts INTEGER NOT NULL DEFAULT 0,
  email_updated_at TEXT,
  email_error TEXT,
  email_provider_id TEXT
);
--> statement-breakpoint
CREATE INDEX reservations_status_idx ON reservations(status,checked_in_at);
--> statement-breakpoint
CREATE TABLE rate_limits (
  bucket TEXT PRIMARY KEY,
  hits INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
