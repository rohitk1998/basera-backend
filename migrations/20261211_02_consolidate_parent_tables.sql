-- Consolidate current one-to-one records. Run in a single transaction with old backend writers stopped.
LOCK TABLE public.users, public.listings IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  client_role text;
BEGIN
  IF to_regclass('public.verification_audit_log') IS NOT NULL THEN
    LOCK TABLE public.verification_audit_log IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT FROM public.verification_audit_log) THEN
      RAISE EXCEPTION 'Archive verification_audit_log before removing it';
    END IF;
  END IF;

  -- Parent table grants would expose newly added private fields via the data API.
  FOR client_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
    IF has_table_privilege(client_role, 'public.listings', 'SELECT, INSERT, UPDATE')
       OR has_table_privilege(client_role, 'public.users', 'SELECT, INSERT, UPDATE') THEN
      RAISE EXCEPTION 'Review data API grants on users and listings before merging private fields for role %', client_role;
    END IF;
  END LOOP;
END $$;

ALTER TABLE public.listings
  ADD COLUMN IF NOT EXISTS daily_rate integer CHECK (daily_rate BETWEEN 500 AND 100000),
  ADD COLUMN IF NOT EXISTS weekly_price integer CHECK (weekly_price IS NULL OR (weekly_price >= 0 AND weekly_price <= daily_rate * 7)),
  ADD COLUMN IF NOT EXISTS monthly_price integer CHECK (monthly_price IS NULL OR (monthly_price >= 0 AND monthly_price <= daily_rate * 30)),
  ADD COLUMN IF NOT EXISTS security_deposit integer CHECK (security_deposit IS NULL OR security_deposit BETWEEN 0 AND 500000),
  ADD COLUMN IF NOT EXISTS electricity_mode text CHECK (electricity_mode IS NULL OR electricity_mode IN ('included','per_unit','flat')),
  ADD COLUMN IF NOT EXISTS electricity_charge integer CHECK (electricity_charge IS NULL OR electricity_charge BETWEEN 0 AND 10000),
  ADD COLUMN IF NOT EXISTS cleaning_charge integer CHECK (cleaning_charge IS NULL OR cleaning_charge BETWEEN 0 AND 20000),
  ADD COLUMN IF NOT EXISTS extra_guest_fee integer CHECK (extra_guest_fee IS NULL OR extra_guest_fee BETWEEN 0 AND 10000),
  ADD COLUMN IF NOT EXISTS included_guests integer CHECK (included_guests IS NULL OR included_guests BETWEEN 1 AND 20),
  ADD COLUMN IF NOT EXISTS utilities_included text[] DEFAULT '{}' CHECK (utilities_included <@ ARRAY['water','electricity','wifi','gas','housekeeping']::text[]),
  ADD COLUMN IF NOT EXISTS buffer_days smallint DEFAULT 0 CHECK (buffer_days BETWEEN 0 AND 3),
  ADD COLUMN IF NOT EXISTS pricing_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS external_rating numeric(2,1) CHECK (external_rating BETWEEN 0 AND 5),
  ADD COLUMN IF NOT EXISTS external_rating_source text CHECK (external_rating_source IN ('google_maps', 'airbnb', 'booking', 'other')),
  ADD COLUMN IF NOT EXISTS external_review_count integer CHECK (external_review_count >= 0),
  ADD COLUMN IF NOT EXISTS external_url text CHECK (external_url ~* '^https://'),
  ADD COLUMN IF NOT EXISTS vetting_checked_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS vetting_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS guidebook_sections jsonb,
  ADD COLUMN IF NOT EXISTS guidebook_updated_at timestamptz;

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS guest_profile_visible boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS guest_profile_headline text,
  ADD COLUMN IF NOT EXISTS guest_profile_home_country text,
  ADD COLUMN IF NOT EXISTS guest_profile_work_status text,
  ADD COLUMN IF NOT EXISTS guest_profile_updated_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint
    WHERE conrelid = 'public.listings'::regclass AND conname = 'listings_pricing_electricity_charge_check'
  ) THEN
    ALTER TABLE public.listings ADD CONSTRAINT listings_pricing_electricity_charge_check
      CHECK (electricity_mode IS NULL OR electricity_mode = 'included' OR electricity_charge > 0);
  END IF;

  IF to_regclass('public.listing_pricing') IS NOT NULL THEN
    LOCK TABLE public.listing_pricing IN ACCESS EXCLUSIVE MODE;
    UPDATE public.listings AS parent SET
      daily_rate = child.daily_rate,
      weekly_price = child.weekly_price,
      monthly_price = child.monthly_price,
      security_deposit = child.security_deposit,
      electricity_mode = child.electricity_mode,
      electricity_charge = child.electricity_charge,
      cleaning_charge = child.cleaning_charge,
      extra_guest_fee = child.extra_guest_fee,
      included_guests = child.included_guests,
      utilities_included = child.utilities_included,
      buffer_days = child.buffer_days,
      pricing_updated_at = child.updated_at
    FROM public.listing_pricing AS child
    WHERE parent.id = child.listing_id;
  END IF;

  IF to_regclass('public.listing_vetting') IS NOT NULL THEN
    LOCK TABLE public.listing_vetting IN ACCESS EXCLUSIVE MODE;
    UPDATE public.listings AS parent SET
      external_rating = child.external_rating,
      external_rating_source = child.external_rating_source,
      external_review_count = child.external_review_count,
      external_url = child.external_url,
      vetting_checked_by = child.checked_by,
      vetting_checked_at = child.checked_at
    FROM public.listing_vetting AS child
    WHERE parent.id = child.listing_id;
  END IF;

  IF to_regclass('public.guidebooks') IS NOT NULL THEN
    LOCK TABLE public.guidebooks IN ACCESS EXCLUSIVE MODE;
    UPDATE public.listings AS parent SET
      guidebook_sections = child.sections,
      guidebook_updated_at = child.updated_at
    FROM public.guidebooks AS child
    WHERE parent.id = child.listing_id;
  END IF;

  IF to_regclass('public.guest_profiles') IS NOT NULL THEN
    LOCK TABLE public.guest_profiles IN ACCESS EXCLUSIVE MODE;
    UPDATE public.users AS parent SET
      guest_profile_visible = child.visible,
      guest_profile_headline = child.headline,
      guest_profile_home_country = child.home_country,
      guest_profile_work_status = child.work_status,
      guest_profile_updated_at = child.updated_at
    FROM public.guest_profiles AS child
    WHERE parent.id = child.user_id;
  END IF;
END $$;

DROP TABLE IF EXISTS public.verification_audit_log; -- lint:allow checked and consolidated in this transaction
DROP TABLE IF EXISTS public.listing_pricing; -- lint:allow checked and consolidated in this transaction
DROP TABLE IF EXISTS public.listing_vetting; -- lint:allow checked and consolidated in this transaction
DROP TABLE IF EXISTS public.guidebooks; -- lint:allow checked and consolidated in this transaction
DROP TABLE IF EXISTS public.guest_profiles; -- lint:allow checked and consolidated in this transaction
