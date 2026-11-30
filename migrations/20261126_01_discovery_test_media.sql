-- Google Places photos and reviews for discovered listings, kept permanently (no expiry). Photo and reviewer-avatar
-- bytes live in the private Supabase Storage bucket 'discovery-media'; these tables hold the paths and review text.
-- Idempotent. Also upgrades a database that still has the earlier discovery_test_* tables (renames them and drops
-- expires_at), so it is safe whether or not the temporary version was ever applied.
DO $$
BEGIN
  IF to_regclass('public.discovery_test_reviews') IS NOT NULL AND to_regclass('public.discovery_review') IS NULL THEN
    ALTER TABLE discovery_test_reviews RENAME TO discovery_review;
  END IF;
  IF to_regclass('public.discovery_test_photos') IS NOT NULL AND to_regclass('public.discovery_photos') IS NULL THEN
    ALTER TABLE discovery_test_photos RENAME TO discovery_photos;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS discovery_review (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id uuid NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  place_id text NOT NULL,
  position smallint NOT NULL,
  author_name text NOT NULL,
  author_uri text,
  author_avatar_path text,
  rating smallint,
  body text NOT NULL DEFAULT '',
  relative_time text,
  review_uri text,
  source text NOT NULL DEFAULT 'google_places',
  fetched_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (listing_id, position)
);

CREATE TABLE IF NOT EXISTS discovery_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id uuid NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  place_id text NOT NULL,
  position smallint NOT NULL,
  storage_path text NOT NULL,
  content_type text,
  bytes integer,
  source text NOT NULL DEFAULT 'google_places',
  fetched_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (listing_id, position)
);

DROP INDEX IF EXISTS discovery_test_reviews_expires_idx; -- lint:allow superseded temporary index
DROP INDEX IF EXISTS discovery_test_photos_expires_idx; -- lint:allow superseded temporary index
ALTER TABLE discovery_review DROP COLUMN IF EXISTS expires_at; -- lint:allow expiry removed, data is permanent
ALTER TABLE discovery_photos DROP COLUMN IF EXISTS expires_at; -- lint:allow expiry removed, data is permanent
