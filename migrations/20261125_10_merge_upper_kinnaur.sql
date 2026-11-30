-- "Upper Kinnaur" was never a distinct place: its 10 onboarded listings' real coordinates
-- (disc_lat/disc_lng) sit 0.5-1.6km from Kalpa's own centre for 9 of them, and ~4.4km from
-- Sangla's centre for the 10th -- i.e. the same homestays "Kalpa" and "Sangla" already find,
-- surfaced a second time under a broader regional label. Reassign each listing to whichever
-- of the two real places it's actually closest to, then drop the redundant entry.
UPDATE listings
SET discovery_destination = (
  CASE WHEN
    -- haversine distance (km) to Sangla < distance to Kalpa
    2 * 6371 * asin(sqrt(
      power(sin(radians(31.4231 - disc_lat) / 2), 2) +
      cos(radians(disc_lat)) * cos(radians(31.4231)) * power(sin(radians(78.2547 - disc_lng) / 2), 2)
    )) < (
    2 * 6371 * asin(sqrt(
      power(sin(radians(31.5398 - disc_lat) / 2), 2) +
      cos(radians(disc_lat)) * cos(radians(31.5398)) * power(sin(radians(78.2587 - disc_lng) / 2), 2)
    ))
  THEN 'Sangla' ELSE 'Kalpa' END
), disc_district = 'Kinnaur'
WHERE is_discovered = true AND discovery_destination = 'Upper Kinnaur' AND disc_lat IS NOT NULL AND disc_lng IS NOT NULL;

DELETE FROM discovery_places WHERE name = 'Upper Kinnaur';
