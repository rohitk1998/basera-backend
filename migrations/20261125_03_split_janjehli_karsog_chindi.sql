-- Split the combined "Janjehli - Karsog - Chindi" entry into three separate places.
-- Janjehli (Thunag tehsil) sits ~19km from Karsog (Karsog tehsil); Chindi is ~13km from
-- Karsog town in the same tehsil. No listings reference the combined name yet.
UPDATE discovery_places SET name = 'Karsog' WHERE name = 'Janjehli - Karsog - Chindi';

INSERT INTO discovery_places (name, district) VALUES
  ('Janjehli', 'Mandi'),
  ('Chindi', 'Mandi')
ON CONFLICT (name) DO NOTHING;
