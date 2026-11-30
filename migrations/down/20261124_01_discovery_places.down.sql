-- DATA LOSS: drops the places list (and any places or districts added in admin since). Listings keep their destination text.
ALTER TABLE listings DROP CONSTRAINT IF EXISTS listings_discovery_destination_fk;
DROP TABLE IF EXISTS discovery_places;
