-- Best-effort revert: puts discovery_places.district back to NULL. The original mixed
-- Mandi/Kullu tagging on individual listings.disc_district rows is not recoverable.
UPDATE discovery_places SET district = NULL WHERE name = 'Thachi Valley';
