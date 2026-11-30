-- Thachi (the tehsil under this valley) sits in Mandi district per HP_LOCATIONS/HP_DISTRICTS,
-- but discovery_places seeded it with district=NULL and past discovery runs even tagged some of
-- its listings disc_district='Kullu' by mistake (Thachi's location bias circle sits near the
-- Kullu/Mandi border). Fix both so "Thachi Valley" stops sitting alone outside every district group.
UPDATE discovery_places SET district = 'Mandi' WHERE name = 'Thachi Valley' AND district IS NULL;

UPDATE listings
SET disc_district = 'Mandi'
WHERE is_discovered = true
  AND discovery_destination = 'Thachi Valley'
  AND disc_district IS DISTINCT FROM 'Mandi';
