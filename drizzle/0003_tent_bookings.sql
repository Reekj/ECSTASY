CREATE TABLE IF NOT EXISTS tent_bookings (
  token TEXT PRIMARY KEY,
  payment_reference TEXT NOT NULL UNIQUE,
  tent_number INTEGER UNIQUE CHECK (tent_number BETWEEN 1 AND 9999),
  ticket_reference TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL,
  whatsapp_opt_in INTEGER NOT NULL CHECK (whatsapp_opt_in IN (0, 1)),
  offer_name TEXT NOT NULL,
  instructions TEXT NOT NULL,
  amount_kobo INTEGER NOT NULL CHECK (amount_kobo >= 5000),
  status TEXT NOT NULL CHECK (status IN ('initializing','pending','paid','checkout_failed','review')),
  checkout_url TEXT,
  created_at TEXT NOT NULL,
  paid_at TEXT,
  email_status TEXT NOT NULL DEFAULT 'pending',
  whatsapp_status TEXT NOT NULL DEFAULT 'pending',
  email_updated_at TEXT,
  whatsapp_updated_at TEXT
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS tent_bookings_status ON tent_bookings(status);
