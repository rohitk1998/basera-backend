-- Destructive: removes the assisted reservation ledger and delivery records.
-- Archive the records and reconcile any active reservations before using this file.
DROP TRIGGER IF EXISTS assisted_inventory_on_bookings ON bookings;
DROP TABLE IF EXISTS assisted_deliveries;
DROP TABLE IF EXISTS assisted_reservations;
DROP FUNCTION IF EXISTS assisted_inventory_guard();
ALTER TABLE inquiries DROP COLUMN IF EXISTS intake_channel;
