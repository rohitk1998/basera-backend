-- Split "Chota Bhangal & Bara Bhangal" into two: they're physically distinct valleys with very
-- different realistic homestay supply. Chota Bhangal (Rajgundha etc, near Bir) is accessible
-- and has real, growing homestay listings; Bara Bhangal is a remote trek-only village (no road
-- access) with near-zero bookable supply. No listings reference the combined name yet.
UPDATE discovery_places SET name = 'Chota Bhangal' WHERE name = 'Chota Bhangal & Bara Bhangal';

INSERT INTO discovery_places (name, district) VALUES ('Bara Bhangal', 'Kangra')
ON CONFLICT (name) DO NOTHING;
