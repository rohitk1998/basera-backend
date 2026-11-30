-- Rohru (confirmed real town, 31.20N 77.75E) and Chanshal Pass (confirmed real pass,
-- ~48km from Rohru) are genuinely separate from the broader Pabbar Valley. No listings
-- reference the combined name yet.
UPDATE discovery_places SET name = 'Pabbar Valley' WHERE name = 'Pabbar Valley - Rohru - Chanshal Pass';

INSERT INTO discovery_places (name, district) VALUES
  ('Rohru', 'Shimla'),
  ('Chanshal Pass', 'Shimla')
ON CONFLICT (name) DO NOTHING;
