-- Split the combined "Bharmour - Kugti Region" entry into two separate, independently
-- searchable places. No listings reference the combined name yet, so this is a plain
-- rename + insert, not a data migration.
UPDATE discovery_places SET name = 'Bharmour' WHERE name = 'Bharmour - Kugti Region';

INSERT INTO discovery_places (name, district) VALUES ('Kugti', 'Chamba')
ON CONFLICT (name) DO NOTHING;
