-- Rupi Valley and Bhaba Valley are two separate treks within the Rupi-Bhaba Wildlife
-- Sanctuary, reached from different trailheads (Chaura vs. Kafnu). No listings reference
-- the combined name yet.
UPDATE discovery_places SET name = 'Rupi Valley' WHERE name = 'Rupi - Bhaba Region, Kinnaur';

INSERT INTO discovery_places (name, district) VALUES ('Bhaba Valley', 'Kinnaur')
ON CONFLICT (name) DO NOTHING;
