-- Deploy the host-only access check and claim approval code before applying.
LOCK TABLE public.listings IN SHARE MODE;

DO $$
BEGIN
  IF to_regclass('public.property_members') IS NOT NULL THEN
    LOCK TABLE public.property_members IN ACCESS EXCLUSIVE MODE;

    IF EXISTS (
      SELECT 1
      FROM public.property_members AS member
      JOIN public.listings AS listing ON listing.id = member.listing_id
      WHERE member.revoked_at IS NULL
        AND listing.host_id IS DISTINCT FROM member.user_id
    ) THEN
      RAISE EXCEPTION 'Active property members without matching listing hosts must be resolved before dropping property_members';
    END IF;
  END IF;
END $$;

DROP TABLE IF EXISTS public.property_members; -- lint:allow redundant access table after host-only deployment
