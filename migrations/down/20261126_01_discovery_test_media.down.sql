-- Drops the discovery media tables. DATA LOSS: every stored review and photo row. The storage objects in the
-- private 'discovery-media' bucket are NOT removed by this.
DROP TABLE IF EXISTS discovery_review;
DROP TABLE IF EXISTS discovery_photos;
