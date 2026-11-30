-- Split "Bahu - Gada Gushaini - Chhatri" into its real, separately-confirmed villages.
-- Bahu and Gushaini are confirmed census/tourism-documented places in Banjar tehsil, Kullu.
-- "Gada" most likely refers to the census village "Bala Gad" nearby; kept as "Gada" to match
-- what staff already call it. "Chhatri" could not be confirmed as a real place in this area
-- (the only "Chhatri" found anywhere is an unrelated Mandi-district tehsil) and is dropped.
-- No listings reference the combined name yet.
UPDATE discovery_places SET name = 'Bahu' WHERE name = 'Bahu - Gada Gushaini - Chhatri';

INSERT INTO discovery_places (name, district) VALUES
  ('Gushaini', 'Kullu'),
  ('Gada', 'Kullu')
ON CONFLICT (name) DO NOTHING;
