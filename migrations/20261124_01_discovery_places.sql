-- discovery_places: the one list of searchable places. Only the place and its district, nothing else.
-- (Search limits/schedules stay in discovery_settings; runs stay in discovery_jobs.)
CREATE TABLE IF NOT EXISTS discovery_places (
  id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name     text NOT NULL UNIQUE,
  district text
);

-- Seed: the places that used to be hardcoded in the web app. district is NULL where unsure; set it in admin.
INSERT INTO discovery_places (name, district) VALUES
  ('Manali','Kullu'), ('Dharamshala','Kangra'), ('McLeodganj','Kangra'), ('Kasol','Kullu'), ('Bir','Kangra'),
  ('Jibhi','Kullu'), ('Tirthan Valley','Kullu'), ('Naggar','Kullu'), ('Kullu','Kullu'), ('Dalhousie','Chamba'),
  ('Khajjiar','Chamba'), ('Palampur','Kangra'), ('Kufri','Shimla'), ('Manikaran','Kullu'), ('Tosh','Kullu'),
  ('Barot','Mandi'), ('Sangla','Kinnaur'), ('Kalpa','Kinnaur'), ('Kaza','Lahaul and Spiti'), ('Chamba','Chamba'),
  ('Narkanda','Shimla'), ('Kasauli','Solan'), ('Sethan','Kullu'), ('Pangi Valley','Chamba'), ('Sach Pass','Chamba'),
  ('Bahu - Gada Gushaini - Chhatri','Kullu'), ('Janjehli - Karsog - Chindi','Mandi'), ('Bharmour - Kugti Region','Chamba'),
  ('Pabbar Valley - Rohru - Chanshal Pass','Shimla'), ('Sainj Valley','Kullu'), ('Miyar Valley','Lahaul and Spiti'),
  ('Lahaul Region','Lahaul and Spiti'), ('Upper Kinnaur','Kinnaur'), ('Churah Region','Chamba'),
  ('Chota Bhangal & Bara Bhangal','Kangra'), ('Kotkhai - Apple Country','Shimla'), ('Rupi - Bhaba Region, Kinnaur','Kinnaur'),
  ('Thachi Valley', NULL)
ON CONFLICT (name) DO NOTHING;

-- Safety net: a place already used by a listing, job or settings row but not seeded above gets a row, so the FK below cannot fail.
INSERT INTO discovery_places (name)
SELECT DISTINCT btrim(d) FROM (
  SELECT discovery_destination AS d FROM listings
  UNION SELECT destination FROM discovery_jobs
  UNION SELECT destination FROM discovery_settings
) x
WHERE d IS NOT NULL AND btrim(d) <> ''
ON CONFLICT (name) DO NOTHING;

-- Every discovered listing is saved against a place in this table.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'listings_discovery_destination_fk') THEN
    ALTER TABLE listings ADD CONSTRAINT listings_discovery_destination_fk
      FOREIGN KEY (discovery_destination) REFERENCES discovery_places (name) ON UPDATE CASCADE;
  END IF;
END $$;
