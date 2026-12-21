CREATE TABLE IF NOT EXISTS tent_whatsapp_sessions (
  booking_token TEXT PRIMARY KEY REFERENCES tent_bookings(token),
  sender_id TEXT NOT NULL,
  last_message_at INTEGER NOT NULL
);
