-- ====================================================================
-- HARDENED ROW-LEVEL SECURITY (RLS) POLICIES FOR SUN MOON SUITES
-- Drops overly permissive USING (true) / WITH CHECK (true) policies
-- while preserving public catalog reads and website booking/enquiry submits.
-- ====================================================================

-- 1. PUBLIC CATALOG TABLES (Public Read, Authenticated Staff Write)
DO $$
DECLARE
  catalog_tbl TEXT;
BEGIN
  FOREACH catalog_tbl IN ARRAY ARRAY[
    'hotels',
    'hotel_settings',
    'room_categories',
    'rooms',
    'offers',
    'gallery',
    'restaurant_categories',
    'restaurant_items',
    'insights'
  ]
  LOOP
    IF to_regclass('public.' || catalog_tbl) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', catalog_tbl);
    END IF;
  END LOOP;
END $$;

-- hotels
DROP POLICY IF EXISTS "Allow all access to hotels" ON public.hotels;
DROP POLICY IF EXISTS "Staff full access hotels" ON public.hotels;
DROP POLICY IF EXISTS "Public read hotel info" ON public.hotels;
CREATE POLICY "Public read hotels" ON public.hotels FOR SELECT USING (true);
CREATE POLICY "Authenticated manage hotels" ON public.hotels FOR ALL
  USING (auth.role() = 'authenticated')
  WITH CHECK (auth.role() = 'authenticated');

-- hotel_settings
DROP POLICY IF EXISTS "Allow all access to hotel_settings" ON public.hotel_settings;
DROP POLICY IF EXISTS "Staff full access settings" ON public.hotel_settings;
DROP POLICY IF EXISTS "Public read hotel settings" ON public.hotel_settings;
CREATE POLICY "Public read hotel_settings" ON public.hotel_settings FOR SELECT USING (true);
CREATE POLICY "Authenticated manage hotel_settings" ON public.hotel_settings FOR ALL
  USING (auth.role() = 'authenticated')
  WITH CHECK (auth.role() = 'authenticated');

-- room_categories
DROP POLICY IF EXISTS "Allow all access to room_categories" ON public.room_categories;
DROP POLICY IF EXISTS "Staff manage room categories" ON public.room_categories;
DROP POLICY IF EXISTS "Public read active room categories" ON public.room_categories;
CREATE POLICY "Public read room_categories" ON public.room_categories FOR SELECT USING (true);
CREATE POLICY "Authenticated manage room_categories" ON public.room_categories FOR ALL
  USING (auth.role() = 'authenticated')
  WITH CHECK (auth.role() = 'authenticated');

-- rooms
DROP POLICY IF EXISTS "Allow all access to rooms" ON public.rooms;
DROP POLICY IF EXISTS "Staff manage rooms" ON public.rooms;
DROP POLICY IF EXISTS "Public read rooms" ON public.rooms;
CREATE POLICY "Public read rooms" ON public.rooms FOR SELECT USING (true);
CREATE POLICY "Authenticated manage rooms" ON public.rooms FOR ALL
  USING (auth.role() = 'authenticated')
  WITH CHECK (auth.role() = 'authenticated');

-- offers
DROP POLICY IF EXISTS "Allow all access to offers" ON public.offers;
DROP POLICY IF EXISTS "Staff manage offers" ON public.offers;
DROP POLICY IF EXISTS "Public read active offers" ON public.offers;
CREATE POLICY "Public read active offers" ON public.offers FOR SELECT
  USING (is_active = true OR auth.role() = 'authenticated');
CREATE POLICY "Authenticated manage offers" ON public.offers FOR ALL
  USING (auth.role() = 'authenticated')
  WITH CHECK (auth.role() = 'authenticated');

-- gallery
DROP POLICY IF EXISTS "Allow all access to gallery" ON public.gallery;
DROP POLICY IF EXISTS "Staff manage gallery" ON public.gallery;
DROP POLICY IF EXISTS "Public read gallery" ON public.gallery;
CREATE POLICY "Public read gallery" ON public.gallery FOR SELECT USING (true);
CREATE POLICY "Authenticated manage gallery" ON public.gallery FOR ALL
  USING (auth.role() = 'authenticated')
  WITH CHECK (auth.role() = 'authenticated');

-- restaurant_categories
DROP POLICY IF EXISTS "Allow all access to restaurant_categories" ON public.restaurant_categories;
DROP POLICY IF EXISTS "Staff manage restaurant categories" ON public.restaurant_categories;
DROP POLICY IF EXISTS "Public read active restaurant categories" ON public.restaurant_categories;
CREATE POLICY "Public read restaurant_categories" ON public.restaurant_categories FOR SELECT USING (true);
CREATE POLICY "Authenticated manage restaurant_categories" ON public.restaurant_categories FOR ALL
  USING (auth.role() = 'authenticated')
  WITH CHECK (auth.role() = 'authenticated');

-- restaurant_items
DROP POLICY IF EXISTS "Allow all access to restaurant_items" ON public.restaurant_items;
DROP POLICY IF EXISTS "Staff manage restaurant items" ON public.restaurant_items;
DROP POLICY IF EXISTS "Public read active restaurant items" ON public.restaurant_items;
CREATE POLICY "Public read restaurant_items" ON public.restaurant_items FOR SELECT USING (true);
CREATE POLICY "Authenticated manage restaurant_items" ON public.restaurant_items FOR ALL
  USING (auth.role() = 'authenticated')
  WITH CHECK (auth.role() = 'authenticated');

-- insights
DROP POLICY IF EXISTS "Allow all access to insights" ON public.insights;
CREATE POLICY "Public read published insights" ON public.insights FOR SELECT
  USING (is_published = true OR auth.role() = 'authenticated');
CREATE POLICY "Authenticated manage insights" ON public.insights FOR ALL
  USING (auth.role() = 'authenticated')
  WITH CHECK (auth.role() = 'authenticated');

-- 2. GUEST CHECKOUT & ENQUIRY TABLES (Controlled Website Insert, Staff-Only Read/Update/Delete)

-- guests (contains guest PII & government IDs - never publicly readable)
ALTER TABLE public.guests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Allow all access to guests" ON public.guests;
DROP POLICY IF EXISTS "Staff manage guests" ON public.guests;
DROP POLICY IF EXISTS "Public create guests" ON public.guests;
CREATE POLICY "Authenticated manage guests" ON public.guests FOR ALL
  USING (auth.role() = 'authenticated')
  WITH CHECK (auth.role() = 'authenticated');
CREATE POLICY "Website create guest profile" ON public.guests FOR INSERT
  WITH CHECK (length(trim(first_name)) > 0 AND length(trim(phone)) >= 6);

-- bookings
ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Allow all access to bookings" ON public.bookings;
DROP POLICY IF EXISTS "Staff manage bookings" ON public.bookings;
DROP POLICY IF EXISTS "Public create bookings" ON public.bookings;
DROP POLICY IF EXISTS "Public read own booking" ON public.bookings;
CREATE POLICY "Authenticated manage bookings" ON public.bookings FOR ALL
  USING (auth.role() = 'authenticated')
  WITH CHECK (auth.role() = 'authenticated');
CREATE POLICY "Website create booking" ON public.bookings FOR INSERT
  WITH CHECK (
    length(trim(guest_name)) > 0
    AND length(trim(guest_phone)) >= 6
    AND total_amount >= 0
  );

-- booking_rooms
ALTER TABLE public.booking_rooms ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Allow all access to booking_rooms" ON public.booking_rooms;
DROP POLICY IF EXISTS "Staff manage booking rooms" ON public.booking_rooms;
DROP POLICY IF EXISTS "Public create booking rooms" ON public.booking_rooms;
CREATE POLICY "Authenticated manage booking_rooms" ON public.booking_rooms FOR ALL
  USING (auth.role() = 'authenticated')
  WITH CHECK (auth.role() = 'authenticated');
CREATE POLICY "Website create booking_rooms" ON public.booking_rooms FOR INSERT
  WITH CHECK (booking_id IS NOT NULL AND rate_per_night >= 0);

-- enquiries
ALTER TABLE public.enquiries ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Allow all access to enquiries" ON public.enquiries;
DROP POLICY IF EXISTS "Staff manage enquiries" ON public.enquiries;
DROP POLICY IF EXISTS "Public create enquiries" ON public.enquiries;
CREATE POLICY "Authenticated manage enquiries" ON public.enquiries FOR ALL
  USING (auth.role() = 'authenticated')
  WITH CHECK (auth.role() = 'authenticated');
CREATE POLICY "Website submit enquiry" ON public.enquiries FOR INSERT
  WITH CHECK (
    length(trim(name)) > 0
    AND length(trim(message)) > 0
    AND status = 'New'
  );

-- leads & booking_intent_logs (if created)
DO $$
BEGIN
  IF to_regclass('public.leads') IS NOT NULL THEN
    ALTER TABLE public.leads ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS "Public full access to leads" ON public.leads;
    CREATE POLICY "Authenticated manage leads" ON public.leads FOR ALL
      USING (auth.role() = 'authenticated')
      WITH CHECK (auth.role() = 'authenticated');
    CREATE POLICY "Website create lead" ON public.leads FOR INSERT
      WITH CHECK (length(trim(name)) > 0);
  END IF;

  IF to_regclass('public.booking_intent_logs') IS NOT NULL THEN
    ALTER TABLE public.booking_intent_logs ENABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS "Allow all access to booking_intent_logs" ON public.booking_intent_logs;
    CREATE POLICY "Authenticated manage booking_intent_logs" ON public.booking_intent_logs FOR ALL
      USING (auth.role() = 'authenticated')
      WITH CHECK (auth.role() = 'authenticated');
    CREATE POLICY "Website insert booking_intent_logs" ON public.booking_intent_logs FOR INSERT
      WITH CHECK (length(trim(visitor_id)) > 0);
  END IF;
END $$;

-- 3. STRICT STAFF-ONLY FINANCIAL, CREDENTIAL & AUDIT TABLES
DO $$
DECLARE
  staff_tbl TEXT;
BEGIN
  FOREACH staff_tbl IN ARRAY ARRAY[
    'invoices',
    'invoice_items',
    'payments',
    'expense_categories',
    'expenses',
    'audit_logs',
    'profiles',
    'app_settings',
    'crm_bookings'
  ]
  LOOP
    IF to_regclass('public.' || staff_tbl) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', staff_tbl);
    END IF;
  END LOOP;
END $$;

DROP POLICY IF EXISTS "Allow all access to invoices" ON public.invoices;
DROP POLICY IF EXISTS "Staff manage invoices" ON public.invoices;
CREATE POLICY "Authenticated manage invoices" ON public.invoices FOR ALL
  USING (auth.role() = 'authenticated')
  WITH CHECK (auth.role() = 'authenticated');

DROP POLICY IF EXISTS "Allow all access to invoice_items" ON public.invoice_items;
DROP POLICY IF EXISTS "Staff manage invoice items" ON public.invoice_items;
CREATE POLICY "Authenticated manage invoice_items" ON public.invoice_items FOR ALL
  USING (auth.role() = 'authenticated')
  WITH CHECK (auth.role() = 'authenticated');

DROP POLICY IF EXISTS "Allow all access to payments" ON public.payments;
DROP POLICY IF EXISTS "Staff manage payments" ON public.payments;
CREATE POLICY "Authenticated manage payments" ON public.payments FOR ALL
  USING (auth.role() = 'authenticated')
  WITH CHECK (auth.role() = 'authenticated');

DROP POLICY IF EXISTS "Allow all access to expense_categories" ON public.expense_categories;
DROP POLICY IF EXISTS "Staff manage expense categories" ON public.expense_categories;
CREATE POLICY "Authenticated manage expense_categories" ON public.expense_categories FOR ALL
  USING (auth.role() = 'authenticated')
  WITH CHECK (auth.role() = 'authenticated');

DROP POLICY IF EXISTS "Allow all access to expenses" ON public.expenses;
DROP POLICY IF EXISTS "Staff manage expenses" ON public.expenses;
CREATE POLICY "Authenticated manage expenses" ON public.expenses FOR ALL
  USING (auth.role() = 'authenticated')
  WITH CHECK (auth.role() = 'authenticated');

DROP POLICY IF EXISTS "Allow all access to audit_logs" ON public.audit_logs;
DROP POLICY IF EXISTS "Staff manage audit logs" ON public.audit_logs;
CREATE POLICY "Authenticated manage audit_logs" ON public.audit_logs FOR ALL
  USING (auth.role() = 'authenticated')
  WITH CHECK (auth.role() = 'authenticated');

DROP POLICY IF EXISTS "Allow all access to profiles" ON public.profiles;
CREATE POLICY "Authenticated manage profiles" ON public.profiles FOR ALL
  USING (auth.role() = 'authenticated')
  WITH CHECK (auth.role() = 'authenticated');

DO $$
BEGIN
  IF to_regclass('public.app_settings') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Public full access to app_settings" ON public.app_settings;
    CREATE POLICY "Authenticated manage app_settings" ON public.app_settings FOR ALL
      USING (auth.role() = 'authenticated')
      WITH CHECK (auth.role() = 'authenticated');
  END IF;

  IF to_regclass('public.crm_bookings') IS NOT NULL THEN
    DROP POLICY IF EXISTS "Public full access to crm_bookings" ON public.crm_bookings;
    CREATE POLICY "Authenticated manage crm_bookings" ON public.crm_bookings FOR ALL
      USING (auth.role() = 'authenticated')
      WITH CHECK (auth.role() = 'authenticated');
  END IF;
END $$;

-- 4. ENCRYPTED SERVER-ONLY INTEGRATION SECRETS VAULT
-- Stores Razorpay, Gmail App Password, Yanolja API Key, Brevo/Resend & CRM Worker secrets
-- encrypted at rest (AES-256-GCM). Anon REST requests cannot read or write this table.
CREATE TABLE IF NOT EXISTS public.private_integration_secrets (
  id TEXT PRIMARY KEY,
  access_key_hash TEXT NOT NULL,
  encrypted_payload TEXT NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE public.private_integration_secrets ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Authenticated manage private_integration_secrets" ON public.private_integration_secrets;
CREATE POLICY "Authenticated manage private_integration_secrets"
  ON public.private_integration_secrets
  FOR ALL
  USING (auth.role() = 'authenticated')
  WITH CHECK (auth.role() = 'authenticated');

CREATE OR REPLACE FUNCTION public.get_integration_secrets_vault(
  p_id TEXT,
  p_access_hash TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_payload TEXT;
  v_stored_hash TEXT;
BEGIN
  IF p_id IS NULL OR p_id NOT IN ('primary', 'staff_auth') OR p_access_hash IS NULL OR length(trim(p_access_hash)) < 32 THEN
    RETURN NULL;
  END IF;

  SELECT access_key_hash, encrypted_payload
    INTO v_stored_hash, v_payload
    FROM public.private_integration_secrets
   WHERE id = p_id
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF auth.role() = 'service_role' OR v_stored_hash = trim(p_access_hash) THEN
    RETURN v_payload;
  END IF;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.upsert_integration_secrets_vault(
  p_id TEXT,
  p_access_hash TEXT,
  p_encrypted_payload TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing_hash TEXT;
BEGIN
  IF p_id IS NULL OR p_id NOT IN ('primary', 'staff_auth') THEN
    RETURN FALSE;
  END IF;
  IF p_access_hash IS NULL OR length(trim(p_access_hash)) < 32 THEN
    RETURN FALSE;
  END IF;
  IF p_encrypted_payload IS NULL OR length(trim(p_encrypted_payload)) = 0 THEN
    RETURN FALSE;
  END IF;

  SELECT access_key_hash
    INTO v_existing_hash
    FROM public.private_integration_secrets
   WHERE id = p_id
   LIMIT 1;

  IF FOUND THEN
    IF auth.role() <> 'service_role' AND auth.role() <> 'authenticated' AND v_existing_hash <> trim(p_access_hash) THEN
      RETURN FALSE;
    END IF;

    UPDATE public.private_integration_secrets
       SET encrypted_payload = p_encrypted_payload,
           access_key_hash = trim(p_access_hash),
           updated_at = now()
     WHERE id = p_id;
    RETURN TRUE;
  END IF;

  INSERT INTO public.private_integration_secrets (id, access_key_hash, encrypted_payload, updated_at)
  VALUES (p_id, trim(p_access_hash), p_encrypted_payload, now());

  RETURN TRUE;
END;
$$;

REVOKE ALL ON TABLE public.private_integration_secrets FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_integration_secrets_vault(TEXT, TEXT) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.upsert_integration_secrets_vault(TEXT, TEXT, TEXT) TO anon, authenticated, service_role;

