CREATE TABLE IF NOT EXISTS organizer_notifications (
  reservation_id TEXT PRIMARY KEY REFERENCES reservations(id),
  status TEXT NOT NULL CHECK (status IN ('sending', 'sent', 'failed')),
  updated_at TEXT NOT NULL,
  error TEXT
);
