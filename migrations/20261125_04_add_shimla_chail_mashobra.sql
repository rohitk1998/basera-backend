-- Real, confirmed homestay destinations in Shimla district that were missing from the
-- places list entirely (only Kotkhai/Kufri/Narkanda/Pabbar Valley existed before this).
INSERT INTO discovery_places (name, district) VALUES
  ('Shimla', 'Shimla'),
  ('Chail', 'Shimla'),
  ('Mashobra', 'Shimla')
ON CONFLICT (name) DO NOTHING;
