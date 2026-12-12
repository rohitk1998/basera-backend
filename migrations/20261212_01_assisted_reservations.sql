CREATE TABLE IF NOT EXISTS assisted_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inquiry_id uuid NOT NULL UNIQUE REFERENCES inquiries(id),
  listing_id uuid NOT NULL REFERENCES listings(id),
  reference text NOT NULL UNIQUE DEFAULT ('AR-' || upper(replace(gen_random_uuid()::text, '-', ''))),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  status text NOT NULL CHECK (status IN ('offered','accepted','confirmed','completed','cancelled','declined')),
  check_in date NOT NULL,
  check_out date NOT NULL CHECK (check_out > check_in),
  expires_at timestamptz NOT NULL,
  operator_name text NOT NULL,
  operator_contact text NOT NULL,
  operator_email text,
  authority_evidence text NOT NULL,
  operator_terms_evidence text NOT NULL,
  commission_agreement_evidence text NOT NULL,
  commission_bps integer NOT NULL DEFAULT 300 CHECK (commission_bps = 300),
  accommodation_paise integer NOT NULL CHECK (accommodation_paise > 0),
  deposit_paise integer NOT NULL DEFAULT 0 CHECK (deposit_paise >= 0),
  terms text NOT NULL,
  accepted_at timestamptz,
  confirmed_at timestamptz,
  external_confirmation text,
  deposit_evidence text,
  completed_at timestamptz,
  completion_evidence text,
  commission_due_paise integer GENERATED ALWAYS AS (
    CASE WHEN completed_at IS NOT NULL THEN round(accommodation_paise::numeric * commission_bps / 10000)::integer END
  ) STORED,
  invoiced_at timestamptz,
  invoice_reference text,
  paid_at timestamptz,
  payment_reference text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status NOT IN ('accepted','confirmed','completed') OR accepted_at IS NOT NULL),
  CHECK (status NOT IN ('confirmed','completed') OR (
    confirmed_at IS NOT NULL AND nullif(btrim(external_confirmation), '') IS NOT NULL
    AND (deposit_paise = 0 OR nullif(btrim(deposit_evidence), '') IS NOT NULL))),
  CHECK (status <> 'completed' OR (completed_at IS NOT NULL AND completion_evidence IS NOT NULL)),
  CHECK (invoiced_at IS NULL OR (completed_at IS NOT NULL AND invoice_reference IS NOT NULL)),
  CHECK (paid_at IS NULL OR (invoiced_at IS NOT NULL AND payment_reference IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS assisted_reservations_listing_dates ON assisted_reservations (listing_id, check_in, check_out)
  WHERE status IN ('accepted','confirmed','completed');

CREATE TABLE IF NOT EXISTS assisted_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inquiry_id uuid NOT NULL REFERENCES inquiries(id),
  reservation_id uuid REFERENCES assisted_reservations(id),
  recipient_role text NOT NULL CHECK (recipient_role IN ('guest','operator')),
  recipient text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('email','whatsapp','call')),
  purpose text NOT NULL CHECK (purpose IN ('outreach','offer','confirmation','closure')),
  version integer NOT NULL DEFAULT 0,
  message text NOT NULL,
  status text NOT NULL CHECK (status IN ('draft','sending','submitted','failed','confirmed')),
  error text,
  attempts integer NOT NULL DEFAULT 0,
  provider_id text,
  actor_id uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS assisted_deliveries_inquiry ON assisted_deliveries (inquiry_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS assisted_notice_delivery_once ON assisted_deliveries
  (reservation_id, version, recipient_role, channel, purpose) WHERE purpose <> 'outreach';

ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS intake_channel text NOT NULL DEFAULT 'website'
  CHECK (intake_channel IN ('website','phone','whatsapp'));

ALTER TABLE assisted_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE assisted_deliveries ENABLE ROW LEVEL SECURITY;

-- Both paths use the existing booking advisory lock before inspecting inventory.
CREATE OR REPLACE FUNCTION assisted_inventory_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  listing uuid;
  arrival date;
  departure date;
  buffer integer;
  assisted_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'bookings' THEN
    IF NEW.status NOT IN ('requested','host_review','offered','awaiting_payment','confirmed','approved','checked_in','checked_out','disputed','completed') THEN
      RETURN NEW;
    END IF;
    -- Lifecycle changes within the same occupancy class do not take additional inventory.
    IF TG_OP = 'UPDATE' AND (
      OLD.status IN ('awaiting_payment','confirmed','approved','checked_in','checked_out','disputed','completed')
      OR (OLD.status IN ('requested','host_review','offered') AND NEW.status IN ('requested','host_review','offered'))
    ) AND NEW.listing_id = OLD.listing_id AND NEW.move_in = OLD.move_in
      AND COALESCE(NEW.actual_move_out, NEW.move_out) <= COALESCE(OLD.actual_move_out, OLD.move_out) THEN
      RETURN NEW;
    END IF;
    listing := NEW.listing_id;
    arrival := NEW.move_in;
    departure := COALESCE(NEW.actual_move_out, NEW.move_out);
  ELSE
    IF NEW.status NOT IN ('accepted','confirmed') THEN RETURN NEW; END IF;
    IF NOT (TG_OP = 'UPDATE' AND OLD.status = 'confirmed') AND NEW.expires_at <= clock_timestamp() THEN
      RAISE EXCEPTION USING ERRCODE = '23P01', MESSAGE = 'The accepted offer expired.';
    END IF;
    listing := NEW.listing_id;
    arrival := NEW.check_in;
    departure := NEW.check_out;
    assisted_id := NEW.id;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext(listing::text));
  SELECT greatest(0, least(3, coalesce((to_jsonb(l)->>'buffer_days')::integer, 0)))
    INTO buffer FROM listings l WHERE l.id = listing;
  buffer := coalesce(buffer, 0);

  IF EXISTS (
    SELECT 1 FROM assisted_reservations a
    WHERE a.listing_id = listing AND a.id IS DISTINCT FROM assisted_id
      AND (a.status IN ('confirmed','completed') OR (a.status = 'accepted' AND a.expires_at > clock_timestamp()))
      AND a.check_in < departure + buffer AND a.check_out > arrival - buffer
  ) OR EXISTS (
    SELECT 1 FROM listing_calendar_blocks c
    WHERE c.listing_id = listing AND c.starts_on < departure + buffer AND c.ends_on > arrival - buffer
  ) OR (assisted_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM bookings b WHERE b.listing_id = listing
      AND (b.status IN ('awaiting_payment','confirmed','approved','checked_in','checked_out','disputed','completed')
        OR (b.status IN ('requested','host_review','offered') AND b.hold_expires_at > clock_timestamp()))
      AND b.move_in < departure + buffer AND COALESCE(b.actual_move_out, b.move_out) > arrival - buffer
  )) THEN
    RAISE EXCEPTION USING ERRCODE = '23P01', MESSAGE = 'These dates are no longer available.';
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE TRIGGER assisted_inventory_on_reservations
  BEFORE INSERT OR UPDATE OF status, listing_id, check_in, check_out ON assisted_reservations
  FOR EACH ROW EXECUTE FUNCTION assisted_inventory_guard();
CREATE OR REPLACE TRIGGER assisted_inventory_on_bookings
  BEFORE INSERT OR UPDATE OF status, listing_id, move_in, move_out, actual_move_out ON bookings
  FOR EACH ROW EXECUTE FUNCTION assisted_inventory_guard();
