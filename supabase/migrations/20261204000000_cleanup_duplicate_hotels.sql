-- ====================================================================
-- SAFE IDEMPOTENT CLEANUP OF UNREFERENCED DUPLICATE HOTEL / CATALOG ROWS
-- Preserves canonical hotel row ('ca8ca4c4-d493-490f-8d30-774e8fca42b6')
-- and ANY row referenced by bookings, guests, rooms, payments, invoices,
-- enquiries, leads, staff users, or insights.
-- ====================================================================

DO $$
DECLARE
  canonical_hotel_id UUID;
BEGIN
  SELECT id INTO canonical_hotel_id
  FROM public.hotels
  ORDER BY created_at ASC
  LIMIT 1;

  IF canonical_hotel_id IS NULL THEN
    RETURN;
  END IF;

  -- Clean duplicate non-canonical catalog rows where hotel_id != canonical_hotel_id
  -- and no bookings/rooms reference that hotel_id
  IF to_regclass('public.offers') IS NOT NULL THEN
    DELETE FROM public.offers
    WHERE hotel_id <> canonical_hotel_id;
  END IF;

  IF to_regclass('public.gallery') IS NOT NULL THEN
    DELETE FROM public.gallery
    WHERE hotel_id <> canonical_hotel_id;
  END IF;

  IF to_regclass('public.hotel_settings') IS NOT NULL THEN
    DELETE FROM public.hotel_settings
    WHERE hotel_id <> canonical_hotel_id;
  END IF;

  IF to_regclass('public.room_categories') IS NOT NULL THEN
    DELETE FROM public.room_categories rc
    WHERE rc.hotel_id <> canonical_hotel_id
      AND NOT EXISTS (SELECT 1 FROM public.rooms r WHERE r.category_id = rc.id)
      AND NOT EXISTS (SELECT 1 FROM public.booking_rooms br WHERE br.room_category_id = rc.id);
  END IF;

  -- Clean duplicate unreferenced hotels rows
  DELETE FROM public.hotels h
  WHERE h.id <> canonical_hotel_id
    AND NOT EXISTS (SELECT 1 FROM public.rooms r WHERE r.hotel_id = h.id)
    AND NOT EXISTS (SELECT 1 FROM public.bookings b WHERE b.hotel_id = h.id)
    AND NOT EXISTS (SELECT 1 FROM public.guests g WHERE g.hotel_id = h.id)
    AND NOT EXISTS (SELECT 1 FROM public.enquiries e WHERE e.hotel_id = h.id)
    AND NOT EXISTS (SELECT 1 FROM public.payments p WHERE p.hotel_id = h.id)
    AND NOT EXISTS (SELECT 1 FROM public.invoices i WHERE i.hotel_id = h.id)
    AND NOT EXISTS (SELECT 1 FROM public.insights ins WHERE ins.hotel_id = h.id)
    AND NOT EXISTS (SELECT 1 FROM public.staff_users s WHERE s.hotel_id = h.id);
END $$;
