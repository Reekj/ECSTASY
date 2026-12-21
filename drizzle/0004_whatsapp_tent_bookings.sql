CREATE TABLE IF NOT EXISTS tent_manual_payments (
  booking_token TEXT PRIMARY KEY REFERENCES tent_bookings(token),
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 100),
  verified_reference TEXT UNIQUE,
  verified_at TEXT,
  verified_by TEXT,
  CHECK (
    (verified_reference IS NULL AND verified_at IS NULL AND verified_by IS NULL)
    OR (verified_reference IS NOT NULL AND verified_at IS NOT NULL AND verified_by IS NOT NULL)
  )
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS tent_bookings_ticket_reference ON tent_bookings(ticket_reference,created_at);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS confirm_manual_tent_payment
AFTER UPDATE OF verified_reference ON tent_manual_payments
WHEN OLD.verified_reference IS NULL AND NEW.verified_reference IS NOT NULL
BEGIN
  -- Reserve a contiguous range. Paystack also allocates after the end of all paid ranges.
  UPDATE tent_bookings SET status='paid', paid_at=NEW.verified_at,
    tent_number=(SELECT COALESCE(MAX(b.tent_number+COALESCE(m.quantity,1)-1),0)+1
      FROM tent_bookings b LEFT JOIN tent_manual_payments m ON b.token=m.booking_token)
  WHERE token=NEW.booking_token AND status='pending' AND tent_number IS NULL;
END;
