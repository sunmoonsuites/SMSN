import { getSupabase } from '../lib/supabase';
import { adminDbAction, hasStaffToken } from '../lib/adminDbProxy';
import { getStaffAuthHeaders } from '../lib/authSession';
import { Booking, BookingStatus, Hotel, Room, RoomCategory } from '../types';
import { logAction } from './auditService';
import { findOrCreateGuest } from './guestsService';
import {
  generateBookingRef,
  calculateNights,
  calculateGST,
  getTodayLocalDateStr,
  getNextDayLocalDateStr,
} from '../lib/utils';
import { updateRoomStatus, getRoomCategories, getRooms, DEFAULT_ROOM_CATEGORIES } from './roomsService';
import {
  getEffectiveRoomPrice,
  getStoredLocalConfig,
  DEFAULT_BOOKING_ENGINE_CONFIG,
  normalizeBookingEngineConfig,
} from './hotelService';
import { emitPMSNotification } from './notificationService';

export interface YanoljaMealPlanOption {
  planKey: string;
  code: 'EP' | 'CP' | 'MAP' | 'AP' | 'MEAL';
  label: string;
  shortLabel: string;
  ratePerNight: number;
  regularRatePerNight: number;
  subtotal: number;
  tax: number;
  total: number;
  gstRate: number;
  roomTypeUnkid?: string;
  roomRateUnkid?: string;
  offerTitle?: string;
  specialDiscount?: string;
  cancellationPolicy?: string;
  isNonRefundable?: boolean;
  mealPlan?: {
    breakfast?: boolean;
    lunch?: boolean;
    dinner?: boolean;
  };
}

export interface AvailabilityResult {
  categoryId: string;
  category: RoomCategory;
  availableRoomCount: number;
  availableRooms: Room[];
  ratePerNight: number;
  regularRatePerNight?: number;
  totalNights: number;
  subtotal: number;
  tax: number;
  total: number;
  gstRate?: number;
  yanoljaRoomTypeUnkid?: string;
  yanoljaRoomRateUnkid?: string;
  yanoljaSynced?: boolean;
  yanoljaOfferTitle?: string;
  yanoljaSpecialDiscount?: string;
  yanoljaCancellationPolicy?: string;
  yanoljaIsNonRefundable?: boolean;
  yanoljaMealPlan?: {
    breakfast?: boolean;
    lunch?: boolean;
    dinner?: boolean;
  };
  mealPlanOptions?: YanoljaMealPlanOption[];
  selectedMealPlanLabel?: string;
}

function getLocalBookings(hotelId: string): Booking[] {
  try {
    const saved = localStorage.getItem('sunmoon_local_bookings');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) {
        // Purge legacy sample mock bookings ('book-sample-01', 'book-sample-02', etc.)
        const cleaned = parsed.filter(
          (b: any) =>
            (!b.hotel_id || b.hotel_id === hotelId) &&
            !b.id?.startsWith('book-sample-') &&
            b.booking_reference !== 'SM-98421' &&
            b.booking_reference !== 'SM-81273'
        );
        if (cleaned.length !== parsed.length) {
          localStorage.setItem('sunmoon_local_bookings', JSON.stringify(cleaned));
        }
        return cleaned;
      }
    }
  } catch {
    // Ignore storage issues
  }
  return [];
}

function saveLocalBooking(booking: Booking) {
  try {
    const saved = localStorage.getItem('sunmoon_local_bookings');
    const list: Booking[] = saved ? JSON.parse(saved) : [];
    const idx = list.findIndex((b) => b.id === booking.id || b.booking_reference === booking.booking_reference);
    if (idx >= 0) {
      list[idx] = booking;
    } else {
      list.unshift(booking);
    }
    localStorage.setItem('sunmoon_local_bookings', JSON.stringify(list.slice(0, 200)));
  } catch {
    // Ignore storage issues
  }
}

interface BookingOverride {
  status?: BookingStatus;
  checked_in_at?: string;
  checked_out_at?: string;
  cancellation_reason?: string;
  assigned_room_id?: string;
  id_type?: string;
  id_number?: string;
}

function getBookingOverrides(): Record<string, BookingOverride> {
  try {
    const raw = localStorage.getItem('sunmoon_booking_overrides');
    if (raw) return JSON.parse(raw);
  } catch {
    // Ignore
  }
  return {};
}

function saveBookingOverride(bookingId: string, override: BookingOverride) {
  try {
    const current = getBookingOverrides();
    current[bookingId] = { ...(current[bookingId] || {}), ...override };
    localStorage.setItem('sunmoon_booking_overrides', JSON.stringify(current));

    // Also update if present in sunmoon_local_bookings
    const saved = localStorage.getItem('sunmoon_local_bookings');
    if (saved) {
      const list: Booking[] = JSON.parse(saved);
      const updated = list.map((b) => {
        if (b.id === bookingId) {
          const nextRooms = b.booking_rooms ? [...b.booking_rooms] : [];
          if (override.assigned_room_id) {
            if (nextRooms.length > 0) {
              nextRooms[0] = { ...nextRooms[0], room_id: override.assigned_room_id };
            } else {
              nextRooms.push({
                id: `br-${Date.now()}`,
                booking_id: b.id,
                room_id: override.assigned_room_id,
                rate_per_night: b.total_room_charges || 1500,
                created_at: new Date().toISOString(),
              });
            }
          }
          return {
            ...b,
            ...(override.status ? { status: override.status } : {}),
            ...(override.checked_in_at ? { checked_in_at: override.checked_in_at } : {}),
            ...(override.checked_out_at ? { checked_out_at: override.checked_out_at } : {}),
            ...(override.cancellation_reason ? { cancellation_reason: override.cancellation_reason } : {}),
            booking_rooms: nextRooms,
          };
        }
        return b;
      });
      localStorage.setItem('sunmoon_local_bookings', JSON.stringify(updated));
    }
  } catch {
    // Ignore
  }
}

function enrichBookingRecord(
  b: Booking,
  roomsMap: Map<string, Room>,
  overrides: Record<string, BookingOverride>
): Booking {
  const ov = overrides[b.id];
  const enriched: Booking = { ...b };

  if (ov) {
    if (ov.status) enriched.status = ov.status;
    if (ov.checked_in_at) enriched.checked_in_at = ov.checked_in_at;
    if (ov.checked_out_at) enriched.checked_out_at = ov.checked_out_at;
    if (ov.cancellation_reason) enriched.cancellation_reason = ov.cancellation_reason;
  }

  // Ensure guest object is always populated from guest_name / guest_phone if guest relation is null
  const nameStr = (enriched.guest_name || '').trim();
  const nameParts = nameStr ? nameStr.split(' ') : ['Guest'];
  const fallbackFirstName = nameParts[0] || 'Guest';
  const fallbackLastName = nameParts.slice(1).join(' ') || '';

  if (!enriched.guest || !enriched.guest.first_name) {
    enriched.guest = {
      id: enriched.guest_id || `guest-${enriched.id}`,
      hotel_id: enriched.hotel_id,
      first_name: fallbackFirstName,
      last_name: fallbackLastName,
      phone: enriched.guest_phone || '',
      email: enriched.guest_email || '',
      id_type: (ov?.id_type as any) || enriched.guest?.id_type || 'Aadhaar',
      id_number: ov?.id_number || enriched.guest?.id_number || '',
      total_stays: 1,
      total_spent: enriched.total_amount || 0,
      created_at: enriched.created_at,
      updated_at: enriched.updated_at,
    };
  } else if (ov?.id_type || ov?.id_number) {
    enriched.guest = {
      ...enriched.guest,
      ...(ov.id_type ? { id_type: ov.id_type as any } : {}),
      ...(ov.id_number ? { id_number: ov.id_number } : {}),
    };
  }

  // Ensure booking_rooms and room object are linked
  const nextRooms = enriched.booking_rooms ? [...enriched.booking_rooms] : [];
  const targetRoomId = ov?.assigned_room_id || nextRooms[0]?.room_id;

  if (targetRoomId) {
    const matchedRoom = roomsMap.get(targetRoomId);
    if (nextRooms.length > 0) {
      nextRooms[0] = {
        ...nextRooms[0],
        room_id: targetRoomId,
        room: matchedRoom || nextRooms[0].room,
      };
    } else {
      nextRooms.push({
        id: `br-${enriched.id}`,
        booking_id: enriched.id,
        room_id: targetRoomId,
        rate_per_night: enriched.total_room_charges || 1500,
        room: matchedRoom,
        created_at: enriched.created_at,
      });
    }
  }
  enriched.booking_rooms = nextRooms;

  return enriched;
}

// Production bookings: Zero mock bookings by default
export const SAMPLE_DEFAULT_BOOKINGS: Booking[] = [];

export interface LiveYanoljaRateEntry {
  roomName?: string;
  available?: number;
  rate?: number;
  regularRate?: number;
  offerTitle?: string;
  specialDiscount?: string;
  cancellationPolicy?: string;
  isNonRefundable?: boolean;
  mealPlan?: { breakfast?: boolean; lunch?: boolean; dinner?: boolean };
  roomTypeUnkid?: string;
  roomRateUnkid?: string;
  synced?: boolean;
}

export function detectMealPlanInfo(
  roomName?: string,
  mealPlan?: { breakfast?: boolean; lunch?: boolean; dinner?: boolean }
): {
  code: 'EP' | 'CP' | 'MAP' | 'AP' | 'MEAL';
  label: string;
  shortLabel: string;
} {
  const name = String(roomName || '').trim();
  const hasBreakfast = Boolean(mealPlan?.breakfast);
  const hasLunch = Boolean(mealPlan?.lunch);
  const hasDinner = Boolean(mealPlan?.dinner);

  if (
    (hasBreakfast && hasLunch && hasDinner) ||
    /(?:^|[\s\-_/])ap(?:$|[\s\-_/])|full\s*board|all\s*meals/i.test(name)
  ) {
    return {
      code: 'AP',
      label: 'All Meals (AP)',
      shortLabel: 'Breakfast + Lunch + Dinner (AP)',
    };
  }
  if (
    (hasBreakfast && (hasLunch || hasDinner)) ||
    /(?:^|[\s\-_/])map(?:$|[\s\-_/])|half\s*board/i.test(name)
  ) {
    const secondMeal = hasLunch && !hasDinner ? 'Lunch' : 'Dinner';
    return {
      code: 'MAP',
      label: `Breakfast + ${secondMeal} (MAP)`,
      shortLabel: `Breakfast + ${secondMeal} (MAP)`,
    };
  }
  if (
    hasBreakfast ||
    /(?:^|[\s\-_/])cp(?:$|[\s\-_/])|with\s*breakfast|breakfast\s*included/i.test(name)
  ) {
    return {
      code: 'CP',
      label: 'With Breakfast (CP)',
      shortLabel: 'Breakfast Included (CP)',
    };
  }
  return {
    code: 'EP',
    label: 'Room Only (EP)',
    shortLabel: 'Room Only (EP)',
  };
}

export function normalizeRoomCategoryMatchKey(name: string): string {
  return String(name || '')
    .toLowerCase()
    .replace(/[\s\-_]+(ep|cp|map|ap)\b/gi, '')
    .replace(/\brooms?\b/gi, '')
    .replace(/\bsuites\b/gi, 'suite')
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

export function matchYanoljaEntryForCategory(
  categoryName: string,
  availabilityMap: Record<string, LiveYanoljaRateEntry>
): LiveYanoljaRateEntry | undefined {
  const rawCatName = String(categoryName || '').toLowerCase().trim();
  const cleanCatName = normalizeRoomCategoryMatchKey(categoryName);
  if (availabilityMap[rawCatName]) return availabilityMap[rawCatName];
  if (cleanCatName && availabilityMap[cleanCatName]) return availabilityMap[cleanCatName];
  const sortedEntries = Object.entries(availabilityMap).sort(
    ([a], [b]) => b.length - a.length
  );
  return sortedEntries.find(
    ([k]) =>
      k === cleanCatName ||
      (cleanCatName && (k.includes(cleanCatName) || cleanCatName.includes(k))) ||
      (rawCatName && (k.includes(rawCatName) || rawCatName.includes(k)))
  )?.[1];
}

let cachedLiveRates: {
  key: string;
  expiresAt: number;
  data: Record<string, LiveYanoljaRateEntry>;
} | null = null;

/**
 * Fetches today's live room tariffs from eZee/Yanolja inbuilt link for display on
 * Homepage Room Cards & SEO structured data, without blocking initial render.
 */
export async function fetchLiveYanoljaRoomRates(
  hotel?: Partial<Hotel> | null
): Promise<Record<string, LiveYanoljaRateEntry>> {
  const localHotel = hotel || getStoredLocalConfig();
  const engineCfg = normalizeBookingEngineConfig(
    localHotel?.booking_engine_config,
    localHotel?.booking_rules
  );

  const activeMode = engineCfg.mode || 'yanolja_link_inbuilt';
  const isLinkInbuiltActive =
    engineCfg.is_enabled !== false &&
    activeMode !== 'local_only' &&
    (activeMode === 'yanolja_link_inbuilt' ||
      activeMode === 'builtin' ||
      activeMode === 'yanolja_redirect' ||
      (activeMode === 'yanolja_api' && !engineCfg?.yanolja_api_key?.trim()));

  if (!isLinkInbuiltActive) {
    return {};
  }

  const bookingUrl =
    engineCfg?.yanolja_booking_url?.trim() || 'https://letsbook.me/booking/sunmoonsuites';
  const checkInDate = getTodayLocalDateStr();
  const checkOutDate = getNextDayLocalDateStr(checkInDate);
  const cacheKey = `${bookingUrl}:${checkInDate}`;

  if (cachedLiveRates && cachedLiveRates.key === cacheKey && cachedLiveRates.expiresAt > Date.now()) {
    return cachedLiveRates.data;
  }

  const map: Record<string, LiveYanoljaRateEntry> = {};
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const query = new URLSearchParams({
      bookingUrl,
      checkIn: checkInDate,
      checkOut: checkOutDate,
      adults: '2',
      children: '0',
    });
    const resp = await fetch(`/api/yanolja/link-availability?${query.toString()}`, {
      signal: controller.signal,
      cache: 'no-store',
    });
    clearTimeout(timer);
    const ct = resp.headers.get('content-type') || '';
    if (resp.ok && ct.includes('application/json')) {
      const linkData = await resp.json();
      const rooms = Array.isArray(linkData?.rooms) ? linkData.rooms : [];
      rooms.forEach((item: any) => {
        const rawRoomName = String(item?.roomName || '').toLowerCase().trim();
        const rawRoomType = String(item?.roomType || '').toLowerCase().trim();
        const avail = Number(item?.availableRooms ?? -1);
        const stayPricePreTax = Number(item?.discountedStayPrice || item?.stayPrice || 0);
        const rate = Number(item?.perNightRate || 0) || (stayPricePreTax > 0 ? Math.round(stayPricePreTax) : 0);
        const regPreTax = Number(item?.stayPrice || 0);
        const regularRate = Number(item?.regularPerNightRate || 0) || (regPreTax > 0 ? Math.round(regPreTax) : 0);

        const entry: LiveYanoljaRateEntry = {
          roomName: item?.roomName ? String(item.roomName).trim() : undefined,
          available: avail >= 0 ? avail : undefined,
          rate: rate > 0 ? rate : undefined,
          regularRate: regularRate > 0 ? regularRate : undefined,
          offerTitle: item?.offerTitle ? String(item.offerTitle).trim() : undefined,
          specialDiscount: item?.specialDiscount ? String(item.specialDiscount).trim() : undefined,
          cancellationPolicy: item?.cancellationPolicy
            ? String(item.cancellationPolicy).trim()
            : undefined,
          isNonRefundable: Boolean(item?.isNonRefundable),
          mealPlan: item?.mealPlan
            ? {
                breakfast: Boolean(item.mealPlan.breakfast),
                lunch: Boolean(item.mealPlan.lunch),
                dinner: Boolean(item.mealPlan.dinner),
              }
            : undefined,
          roomTypeUnkid: item?.roomTypeUnkid ? String(item.roomTypeUnkid) : undefined,
          roomRateUnkid: item?.roomRateUnkid ? String(item.roomRateUnkid) : undefined,
          synced: true,
        };

        const assignLowest = (key: string) => {
          if (!key) return;
          const existing = map[key];
          if (!existing || ((entry.rate ?? Infinity) > 0 && (entry.rate ?? Infinity) < (existing.rate ?? Infinity))) {
            map[key] = entry;
          }
        };

        [rawRoomName, rawRoomType].forEach((candidate) => {
          if (!candidate) return;
          assignLowest(candidate);
          const clean = normalizeRoomCategoryMatchKey(candidate);
          if (clean) assignLowest(clean);
        });
      });

      if (Object.keys(map).length > 0) {
        cachedLiveRates = {
          key: cacheKey,
          expiresAt: Date.now() + 2 * 60 * 1000,
          data: map,
        };
      }
    }
  } catch {
    // Non-blocking fallback to database base_price
  }
  return map;
}

/**
 * Real availability calculation against actual Supabase records or local state.
 * Prevents double-booking by checking date overlap with active reservations.
 */
export async function checkRoomAvailability(
  hotelId: string,
  checkInDate: string,
  checkOutDate: string,
  adults: number = 2,
  children: number = 0
): Promise<AvailabilityResult[]> {
  const categories = await getRoomCategories(hotelId, true);
  const allRooms = await getRooms(hotelId);
  const nights = calculateNights(checkInDate, checkOutDate);

  const bookedRoomIds = new Set<string>();
  const bookedCategoryCounts: Record<string, number> = {};

  const supabase = getSupabase();
  if (supabase) {
    try {
      const { data: overlappingBookings } = await supabase
        .from('bookings')
        .select('id, status, booking_rooms(room_id, category_id)')
        .eq('hotel_id', hotelId)
        .in('status', ['Confirmed', 'Checked-In'])
        .lt('check_in_date', checkOutDate)
        .gt('check_out_date', checkInDate);

      overlappingBookings?.forEach((b: any) => {
        b.booking_rooms?.forEach((br: any) => {
          if (br.room_id) bookedRoomIds.add(br.room_id);
          if (br.category_id) bookedCategoryCounts[br.category_id] = (bookedCategoryCounts[br.category_id] || 0) + 1;
        });
      });
    } catch {
      // Supabase query failed or table not migrated yet
    }
  }

  // Also check local bookings
  getLocalBookings(hotelId).forEach((b) => {
    if (
      ['Confirmed', 'Checked-In'].includes(b.status) &&
      b.check_in_date < checkOutDate &&
      b.check_out_date > checkInDate
    ) {
      b.booking_rooms?.forEach((br) => {
        if (br.room_id) bookedRoomIds.add(br.room_id);
      });
    }
  });

  // Optional Yanolja / eZee Live Availability Sync (Inbuilt letsbook.me Link or REST API)
  const localHotel = getStoredLocalConfig();
  const engineCfg = normalizeBookingEngineConfig(
    localHotel?.booking_engine_config,
    localHotel?.booking_rules
  );
  const yanoljaAvailabilityMap: Record<string, LiveYanoljaRateEntry[]> = {};

  const activeMode = engineCfg.mode || 'yanolja_link_inbuilt';
  const isLinkInbuiltActive =
    engineCfg.is_enabled !== false &&
    activeMode !== 'local_only' &&
    (activeMode === 'yanolja_link_inbuilt' ||
      activeMode === 'builtin' ||
      (activeMode === 'yanolja_api' && !engineCfg?.yanolja_api_key?.trim()));

  const normalizeRoomKey = (name: string) => normalizeRoomCategoryMatchKey(name);

  const pushYanoljaPlan = (key: string, entry: LiveYanoljaRateEntry) => {
    if (!key) return;
    if (!yanoljaAvailabilityMap[key]) {
      yanoljaAvailabilityMap[key] = [];
    }
    const uid = entry.roomRateUnkid || `${entry.roomName || ''}:${entry.rate || 0}`;
    const alreadyExists = yanoljaAvailabilityMap[key].some(
      (p) => (p.roomRateUnkid || `${p.roomName || ''}:${p.rate || 0}`) === uid
    );
    if (!alreadyExists) {
      yanoljaAvailabilityMap[key].push(entry);
    }
  };

  if (isLinkInbuiltActive) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 9000);
      const query = new URLSearchParams({
        bookingUrl:
          engineCfg?.yanolja_booking_url?.trim() || 'https://letsbook.me/booking/sunmoonsuites',
        checkIn: checkInDate,
        checkOut: checkOutDate,
        adults: String(adults || 2),
        children: String(children || 0),
      });
      const resp = await fetch(`/api/yanolja/link-availability?${query.toString()}`, {
        signal: controller.signal,
        cache: 'no-store',
      });
      clearTimeout(timer);
      const ct = resp.headers.get('content-type') || '';
      if (resp.ok && ct.includes('application/json')) {
        const linkData = await resp.json();
        const rooms = Array.isArray(linkData?.rooms) ? linkData.rooms : [];
        const stayNights = Math.max(1, nights);
        rooms.forEach((item: any) => {
          const rawRoomName = String(item?.roomName || '').toLowerCase().trim();
          const rawRoomType = String(item?.roomType || '').toLowerCase().trim();
          const avail = Number(item?.availableRooms ?? -1);
          const fallbackStayPreTax = Number(item?.discountedStayPrice || item?.stayPrice || 0);
          const rate =
            Number(item?.perNightRate || 0) ||
            (fallbackStayPreTax > 0 ? Math.round(fallbackStayPreTax / stayNights) : 0);
          const fallbackRegularPreTax = Number(item?.stayPrice || 0);
          const regularRate =
            Number(item?.regularPerNightRate || 0) ||
            (fallbackRegularPreTax > 0 ? Math.round(fallbackRegularPreTax / stayNights) : 0);

          const entry: LiveYanoljaRateEntry = {
            roomName: item?.roomName ? String(item.roomName).trim() : undefined,
            available: avail >= 0 ? avail : undefined,
            rate: rate > 0 ? rate : undefined,
            regularRate: regularRate > 0 ? regularRate : undefined,
            offerTitle: item?.offerTitle ? String(item.offerTitle).trim() : undefined,
            specialDiscount: item?.specialDiscount
              ? String(item.specialDiscount).trim()
              : undefined,
            cancellationPolicy: item?.cancellationPolicy
              ? String(item.cancellationPolicy).trim()
              : undefined,
            isNonRefundable: Boolean(item?.isNonRefundable),
            mealPlan: item?.mealPlan
              ? {
                  breakfast: Boolean(item.mealPlan.breakfast),
                  lunch: Boolean(item.mealPlan.lunch),
                  dinner: Boolean(item.mealPlan.dinner),
                }
              : undefined,
            roomTypeUnkid: item?.roomTypeUnkid ? String(item.roomTypeUnkid) : undefined,
            roomRateUnkid: item?.roomRateUnkid ? String(item.roomRateUnkid) : undefined,
            synced: true,
          };

          [rawRoomName, rawRoomType].forEach((candidate) => {
            if (!candidate) return;
            pushYanoljaPlan(candidate, entry);
            const clean = normalizeRoomKey(candidate);
            if (clean) {
              pushYanoljaPlan(clean, entry);
            }
          });
        });
      }
    } catch (e) {
      console.warn('Yanolja inbuilt link availability fallback to local database:', e);
    }
  } else if (
    engineCfg?.is_enabled &&
    engineCfg.mode === 'yanolja_api' &&
    engineCfg.yanolja_hotel_code?.trim() &&
    engineCfg.yanolja_api_key?.trim()
  ) {
    try {
      const apiBase =
        engineCfg.yanolja_api_endpoint?.trim() ||
        'https://live.ipms247.com/booking/reservation_api/listing.php';
      const query = new URLSearchParams({
        request_type: 'RoomList',
        HotelCode: engineCfg.yanolja_hotel_code.trim(),
        APIKey: engineCfg.yanolja_api_key.trim(),
        check_in_date: checkInDate,
        check_out_date: checkOutDate,
        number_adults: String(adults || 2),
        number_children: String(children || 0),
      });
      const resp = await fetch(`${apiBase}?${query.toString()}`);
      if (resp.ok) {
        const yData = await resp.json();
        const roomList = Array.isArray(yData) ? yData : yData?.RoomList || [];
        roomList.forEach((item: any) => {
          const rawName = String(item?.Room_Name || item?.Roomtype_Name || '').toLowerCase().trim();
          const cleanName = normalizeRoomKey(rawName);
          const avail = Number(item?.min_ava_rooms ?? item?.Available_Rooms ?? -1);
          const rate = Number(
            item?.room_rates_info?.avg_per_night_without_tax ?? item?.Base_Price ?? 0
          );
          if (rawName) {
            const entry: LiveYanoljaRateEntry = {
              roomName: String(item?.Room_Name || item?.Roomtype_Name || '').trim(),
              available: avail >= 0 ? avail : undefined,
              rate: rate > 0 ? rate : undefined,
              roomRateUnkid: item?.Room_Rate_Unkid ? String(item.Room_Rate_Unkid) : undefined,
              synced: true,
            };
            pushYanoljaPlan(rawName, entry);
            if (cleanName) {
              pushYanoljaPlan(cleanName, entry);
            }
          }
        });
      }
    } catch (e) {
      console.warn('Yanolja API availability check fallback to database:', e);
    }
  }

  const results: AvailabilityResult[] = [];
  const sortedYanoljaEntries = Object.entries(yanoljaAvailabilityMap).sort(
    ([a], [b]) => b.length - a.length
  );

  for (const cat of categories) {
    const categoryRooms = allRooms.filter((r) => r.category_id === cat.id);
    const availableRooms = categoryRooms.filter((r) => !bookedRoomIds.has(r.id));
    let count =
      availableRooms.length > 0
        ? availableRooms.length
        : Math.max(1, 10 - (bookedCategoryCounts[cat.id] || 0));

    const rawCatName = cat.name.toLowerCase().trim();
    const cleanCatName = normalizeRoomKey(cat.name);

    const matchedPlansRaw =
      yanoljaAvailabilityMap[rawCatName] ||
      yanoljaAvailabilityMap[cleanCatName] ||
      sortedYanoljaEntries.find(
        ([k]) =>
          k === cleanCatName ||
          (cleanCatName && (k.includes(cleanCatName) || cleanCatName.includes(k))) ||
          k.includes(rawCatName) ||
          rawCatName.includes(k)
      )?.[1] ||
      [];

    const { effectivePrice, isInauguralActive } = getEffectiveRoomPrice(cat);

    // Build sorted mealPlanOptions when eZee returns one or more plans
    const seenPlanKeys = new Set<string>();
    const mealPlanOptions: YanoljaMealPlanOption[] = [];

    if (!isInauguralActive && matchedPlansRaw.length > 0) {
      const sortedRaw = [...matchedPlansRaw].sort(
        (a, b) => (a.rate ?? Infinity) - (b.rate ?? Infinity)
      );
      sortedRaw.forEach((planEntry, idx) => {
        const planRate = planEntry.rate || effectivePrice;
        const planRegularRate =
          planEntry.regularRate || Number(cat.base_price || planRate);
        const planMeta = detectMealPlanInfo(planEntry.roomName, planEntry.mealPlan);
        const dedupKey = planEntry.roomRateUnkid || `${planMeta.code}:${planRate}`;
        if (seenPlanKeys.has(dedupKey)) return;
        seenPlanKeys.add(dedupKey);

        const planSubtotal = planRate * nights;
        const planGst = calculateGST(
          planSubtotal,
          engineCfg.gst_rate_below_7500,
          engineCfg.gst_rate_above_7500,
          engineCfg.gst_threshold_amount,
          engineCfg.gst_slabs,
          planRate
        );

        mealPlanOptions.push({
          planKey: planEntry.roomRateUnkid || `${planMeta.code}-${idx}`,
          code: planMeta.code,
          label: planMeta.label,
          shortLabel: planMeta.shortLabel,
          ratePerNight: planRate,
          regularRatePerNight: planRegularRate,
          subtotal: planSubtotal,
          tax: planGst.tax,
          total: planGst.total,
          gstRate: planGst.rate,
          roomTypeUnkid: planEntry.roomTypeUnkid,
          roomRateUnkid: planEntry.roomRateUnkid,
          offerTitle: planEntry.offerTitle,
          specialDiscount: planEntry.specialDiscount,
          cancellationPolicy: planEntry.cancellationPolicy,
          isNonRefundable: planEntry.isNonRefundable,
          mealPlan: planEntry.mealPlan,
        });
      });
    }

    const matchedYanolja =
      [...matchedPlansRaw].sort((a, b) => (a.rate ?? Infinity) - (b.rate ?? Infinity))[0];

    if (matchedYanolja?.available !== undefined) {
      count = matchedYanolja.available;
    }

    const primaryPlan = mealPlanOptions[0];
    const finalRate =
      !isInauguralActive && (primaryPlan?.ratePerNight || matchedYanolja?.rate)
        ? (primaryPlan?.ratePerNight || matchedYanolja?.rate!)
        : effectivePrice;
    const hasYanoljaOffer = !isInauguralActive && Boolean(matchedYanolja?.synced);
    const regularRatePerNight =
      hasYanoljaOffer && (primaryPlan?.regularRatePerNight || matchedYanolja?.regularRate)
        ? (primaryPlan?.regularRatePerNight || matchedYanolja?.regularRate!)
        : Number(cat.base_price || finalRate);
    const subtotal = primaryPlan ? primaryPlan.subtotal : finalRate * nights;
    const gstCalc = primaryPlan
      ? { tax: primaryPlan.tax, total: primaryPlan.total, rate: primaryPlan.gstRate }
      : calculateGST(
          subtotal,
          engineCfg.gst_rate_below_7500,
          engineCfg.gst_rate_above_7500,
          engineCfg.gst_threshold_amount,
          engineCfg.gst_slabs,
          finalRate
        );

    results.push({
      categoryId: cat.id,
      category: cat,
      availableRoomCount: count,
      availableRooms,
      ratePerNight: finalRate,
      regularRatePerNight,
      totalNights: nights,
      subtotal,
      tax: gstCalc.tax,
      total: gstCalc.total,
      gstRate: gstCalc.rate,
      yanoljaRoomTypeUnkid: primaryPlan?.roomTypeUnkid || matchedYanolja?.roomTypeUnkid,
      yanoljaRoomRateUnkid: primaryPlan?.roomRateUnkid || matchedYanolja?.roomRateUnkid,
      yanoljaSynced: Boolean(matchedYanolja?.synced),
      yanoljaOfferTitle: hasYanoljaOffer ? (primaryPlan?.offerTitle || matchedYanolja?.offerTitle) : undefined,
      yanoljaSpecialDiscount: hasYanoljaOffer
        ? (primaryPlan?.specialDiscount || matchedYanolja?.specialDiscount)
        : undefined,
      yanoljaCancellationPolicy: hasYanoljaOffer
        ? (primaryPlan?.cancellationPolicy || matchedYanolja?.cancellationPolicy)
        : undefined,
      yanoljaIsNonRefundable: hasYanoljaOffer
        ? (primaryPlan?.isNonRefundable ?? matchedYanolja?.isNonRefundable)
        : undefined,
      yanoljaMealPlan: hasYanoljaOffer ? (primaryPlan?.mealPlan || matchedYanolja?.mealPlan) : undefined,
      mealPlanOptions: mealPlanOptions.length > 0 ? mealPlanOptions : undefined,
      selectedMealPlanLabel: primaryPlan?.shortLabel,
    });
  }

  return results;
}

export interface CreateBookingParams {
  hotelId: string;
  guestName: string;
  guestEmail: string;
  guestPhone: string;
  checkInDate: string;
  checkOutDate: string;
  adults: number;
  children: number;
  categoryId?: string;
  categoryName?: string;
  yanoljaRoomTypeUnkid?: string;
  yanoljaRoomRateUnkid?: string;
  roomId?: string;
  ratePerNight: number;
  source?: 'Website' | 'Walk-in' | 'Phone' | 'OTA';
  promoCode?: string;
  discountAmount?: number;
  specialRequests?: string;
  paymentStatus?: 'Pending' | 'Partial' | 'Paid';
  paidAmount?: number;
  paymentReference?: string;
  paymentProofToken?: string;
}

async function syncBookingToYanoljaApi(
  params: CreateBookingParams,
  bookingRef: string,
  totalAmount: number
): Promise<{ synced: boolean; yanoljaBookingId?: string }> {
  const localHotel = getStoredLocalConfig();
  const engineCfg = normalizeBookingEngineConfig(localHotel?.booking_engine_config);
  if (engineCfg?.is_enabled === false || engineCfg?.mode === 'local_only') {
    return { synced: false };
  }

  const activeMode = engineCfg?.mode || 'yanolja_link_inbuilt';

  // 1. Inbuilt letsbook.me Link Internal Booking Processing
  if (
    activeMode === 'yanolja_link_inbuilt' ||
    (activeMode === 'yanolja_api' && !engineCfg?.yanolja_api_key?.trim())
  ) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      const resp = await fetch('/api/yanolja/link-book', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          bookingUrl:
            engineCfg?.yanolja_booking_url?.trim() || 'https://letsbook.me/booking/sunmoonsuites',
          checkInDate: params.checkInDate,
          checkOutDate: params.checkOutDate,
          adults: params.adults,
          children: params.children,
          guestName: params.guestName,
          guestEmail: params.guestEmail,
          guestPhone: params.guestPhone,
          specialRequests: params.specialRequests,
          categoryName: params.categoryName,
          roomTypeUnkid: params.yanoljaRoomTypeUnkid,
          roomRateUnkid: params.yanoljaRoomRateUnkid,
          ratePerNight: params.ratePerNight,
          totalAmount,
          paidAmount: params.paidAmount ?? 0,
          paymentStatus: params.paymentStatus || 'Pending',
          paymentReference: params.paymentReference || '',
          paymentProofToken: params.paymentProofToken || '',
          promoCode: params.promoCode || '',
          bookingReference: bookingRef,
        }),
      });
      clearTimeout(timer);
      const ct = resp.headers.get('content-type') || '';
      if (resp.ok && ct.includes('application/json')) {
        const resJson = await resp.json();
        if (resJson?.success && resJson?.yanoljaBookingId) {
          return { synced: true, yanoljaBookingId: String(resJson.yanoljaBookingId) };
        }
      }
    } catch (err) {
      console.warn('Yanolja inbuilt link booking sync skipped:', err);
    }
    return { synced: false };
  }

  // 2. Direct REST API Key Mode (if API Key provided)
  if (
    activeMode === 'yanolja_api' &&
    engineCfg.yanolja_hotel_code?.trim() &&
    engineCfg.yanolja_api_key?.trim()
  ) {
    try {
      const apiBase =
        engineCfg.yanolja_api_endpoint?.trim() ||
        'https://live.ipms247.com/booking/reservation_api/listing.php';
      const nameParts = params.guestName.trim().split(' ');
      const firstName = nameParts[0] || 'Guest';
      const lastName = nameParts.slice(1).join(' ') || 'Guest';

      const payload = new URLSearchParams({
        request_type: 'InsertBooking',
        HotelCode: engineCfg.yanolja_hotel_code.trim(),
        APIKey: engineCfg.yanolja_api_key.trim(),
        check_in_date: params.checkInDate,
        check_out_date: params.checkOutDate,
        First_Name: firstName,
        Last_Name: lastName,
        Email_Address: params.guestEmail.trim(),
        Mobile_No: params.guestPhone.trim(),
        booking_reference: bookingRef,
        total_amount: String(totalAmount),
        payment_type: params.paymentReference ? 'Prepaid_Razorpay' : 'Pay_At_Hotel',
        payment_id: params.paymentReference || '',
      });

      await fetch(`${apiBase}?${payload.toString()}`, { method: 'POST' });
      return { synced: true };
    } catch (err) {
      console.warn('Yanolja InsertBooking sync queued/skipped:', err);
    }
  }

  return { synced: false };
}

/**
 * Creates a real booking in Supabase, linking or registering the guest record
 * and assigning room to prevent overlapping reservations.
 */
export async function createBooking(
  params: CreateBookingParams
): Promise<{ success: boolean; booking?: Booking; error?: string }> {
  // 1. Prefer server-verified booking endpoint (/api/bookings/create)
  try {
    const srvResp = await fetch('/api/bookings/create', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getStaffAuthHeaders(),
      },
      body: JSON.stringify(params),
    });
    const ct = srvResp.headers.get('content-type') || '';
    const srvJson = ct.includes('application/json')
      ? await srvResp.json().catch(() => null)
      : null;

    if (srvResp.ok && srvJson?.success && srvJson.booking) {
      const created = srvJson.booking as Booking;
      await syncBookingToYanoljaApi(
        params,
        created.booking_reference,
        Number(created.total_amount || 0)
      );
      return { success: true, booking: created };
    }

    // Do NOT fall back to direct client DB insert if server explicitly rejected request (e.g. invalid payment proof)
    if (srvResp.status !== 503 && !srvJson?.fallbackClientAllowed && srvJson?.error) {
      return { success: false, error: srvJson.error };
    }
  } catch {
    // Server offline/unreachable — fall back cleanly below
  }

  const supabase = getSupabase();
  if (!supabase) return { success: false, error: 'Database configuration required' };

  try {
    const nights = calculateNights(params.checkInDate, params.checkOutDate);
    const roomCharges = params.ratePerNight * nights;
    const discount = params.discountAmount || 0;
    const effectivePromoCode = params.promoCode || null;
    const taxableAmount = Math.max(0, roomCharges - discount);
    const netPerRoomPerNight = nights > 0 ? (taxableAmount / nights) : params.ratePerNight;
    const localHotel = getStoredLocalConfig();
    const engineCfg = normalizeBookingEngineConfig(
      localHotel?.booking_engine_config,
      localHotel?.booking_rules
    );
    const { tax } = calculateGST(
      taxableAmount,
      engineCfg.gst_rate_below_7500,
      engineCfg.gst_rate_above_7500,
      engineCfg.gst_threshold_amount,
      engineCfg.gst_slabs,
      netPerRoomPerNight
    );
    const totalAmount = taxableAmount + tax;

    // 1. Find or create guest record
    const nameParts = params.guestName.trim().split(' ');
    const firstName = nameParts[0] || 'Guest';
    const lastName = nameParts.slice(1).join(' ') || '';

    const guest = await findOrCreateGuest(params.hotelId, {
      first_name: firstName,
      last_name: lastName,
      email: params.guestEmail,
      phone: params.guestPhone,
    });

    // 2. Select room if not explicitly provided
    let assignedRoomId = params.roomId;
    if (!assignedRoomId && params.categoryId) {
      // Find an available room for this category
      const { data: booked } = await supabase
        .from('bookings')
        .select('booking_rooms(room_id)')
        .eq('hotel_id', params.hotelId)
        .in('status', ['Confirmed', 'Checked-In'])
        .lt('check_in_date', params.checkOutDate)
        .gt('check_out_date', params.checkInDate);

      const bookedIds = new Set<string>();
      booked?.forEach((b: any) => {
        b.booking_rooms?.forEach((br: any) => {
          if (br.room_id) bookedIds.add(br.room_id);
        });
      });

      const { data: availableRooms } = await supabase
        .from('rooms')
        .select('id')
        .eq('hotel_id', params.hotelId)
        .eq('category_id', params.categoryId)
        .not('status', 'in', '("Out of Order","Maintenance")');

      const freeRoom = availableRooms?.find((r) => !bookedIds.has(r.id));
      if (freeRoom) {
        assignedRoomId = freeRoom.id;
      }
    }

    const bookingRef = generateBookingRef();

    // 3. Insert into bookings table
    const { data: booking, error: bookErr } = await supabase
      .from('bookings')
      .insert([
        {
          hotel_id: params.hotelId,
          booking_reference: bookingRef,
          guest_id: guest?.id && !guest.id.startsWith('local-') ? guest.id : null,
          guest_name: params.guestName.trim(),
          guest_email: params.guestEmail.trim(),
          guest_phone: params.guestPhone.trim(),
          check_in_date: params.checkInDate,
          check_out_date: params.checkOutDate,
          adults: params.adults,
          children: params.children,
          status: 'Confirmed' as BookingStatus,
          source: params.source || 'Website',
          total_room_charges: roomCharges,
          tax_amount: tax,
          discount_amount: discount,
          total_amount: totalAmount,
          paid_amount: params.paidAmount ?? 0,
          payment_status: params.paymentStatus || 'Pending',
          promo_code: effectivePromoCode,
          special_requests: params.paymentReference
            ? `${params.specialRequests ? params.specialRequests + ' | ' : ''}Razorpay Payment ID: ${params.paymentReference}`
            : params.specialRequests || null,
        },
      ])
      .select()
      .single();

    if (bookErr) throw bookErr;

    // 4. Insert booking_rooms record
    const { error: roomLinkErr } = await supabase.from('booking_rooms').insert([
      {
        booking_id: booking.id,
        room_id: assignedRoomId || null,
        category_id: params.categoryId || null,
        rate_per_night: params.ratePerNight,
      },
    ]);

    if (roomLinkErr) console.warn('Could not link room:', roomLinkErr);

    await syncBookingToYanoljaApi(params, bookingRef, totalAmount);

    await logAction(
      params.hotelId,
      `New Booking Created (${bookingRef}) for ${params.guestName}`,
      'Booking',
      booking.id,
      { ref: bookingRef, total: totalAmount }
    );

    return { success: true, booking: booking as Booking };
  } catch (err: any) {
    console.warn('Database booking insert failed or pending migration, saving locally:', err);
    const nights = calculateNights(params.checkInDate, params.checkOutDate);
    const roomCharges = params.ratePerNight * nights;
    const discount = params.discountAmount || 0;
    const effectivePromoCode = params.promoCode || undefined;
    const taxableAmount = Math.max(0, roomCharges - discount);
    const netPerRoomPerNight = nights > 0 ? (taxableAmount / nights) : params.ratePerNight;
    const localHotelFallback = getStoredLocalConfig();
    const engineCfgFallback = normalizeBookingEngineConfig(
      localHotelFallback?.booking_engine_config,
      localHotelFallback?.booking_rules
    );
    const { tax } = calculateGST(
      taxableAmount,
      engineCfgFallback.gst_rate_below_7500,
      engineCfgFallback.gst_rate_above_7500,
      engineCfgFallback.gst_threshold_amount,
      engineCfgFallback.gst_slabs,
      netPerRoomPerNight
    );
    const totalAmount = taxableAmount + tax;
    const bookingRef = generateBookingRef();

    await syncBookingToYanoljaApi(params, bookingRef, totalAmount);

    const fallbackBooking: Booking = {
      id: `local-book-${Date.now()}`,
      hotel_id: params.hotelId,
      booking_reference: bookingRef,
      guest_name: params.guestName.trim(),
      guest_email: params.guestEmail.trim(),
      guest_phone: params.guestPhone.trim(),
      check_in_date: params.checkInDate,
      check_out_date: params.checkOutDate,
      adults: params.adults,
      children: params.children,
      status: 'Confirmed' as BookingStatus,
      source: params.source || 'Website',
      total_room_charges: roomCharges,
      tax_amount: tax,
      discount_amount: discount,
      total_amount: totalAmount,
      paid_amount: params.paidAmount ?? 0,
      payment_status: params.paymentStatus || 'Pending',
      promo_code: effectivePromoCode,
      special_requests: params.paymentReference
        ? `${params.specialRequests ? params.specialRequests + ' | ' : ''}Razorpay Payment ID: ${params.paymentReference}`
        : params.specialRequests || undefined,
      booking_rooms: [
        {
          id: `local-br-${Date.now()}`,
          booking_id: `local-book-${Date.now()}`,
          room_id: params.roomId || 'room-1001',
          category_id: params.categoryId || 'cat-deluxe-01',
          rate_per_night: params.ratePerNight,
          category: DEFAULT_ROOM_CATEGORIES[0],
          created_at: new Date().toISOString(),
        },
      ],
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    saveLocalBooking(fallbackBooking);
    return { success: true, booking: fallbackBooking };
  }
}

export async function getBookings(
  hotelId: string,
  options: {
    status?: BookingStatus;
    search?: string;
    limit?: number;
  } = {}
): Promise<Booking[]> {
  const localList = getLocalBookings(hotelId);
  const overrides = getBookingOverrides();
  const allRooms = await getRooms(hotelId);
  const roomsMap = new Map<string, Room>();
  allRooms.forEach((r) => roomsMap.set(r.id, r));

  const supabase = getSupabase();
  let rawList: Booking[] = [];
  let loadedFromProxy = false;

  if (hasStaffToken()) {
    const proxyRes = await adminDbAction<Booking[]>({
      table: 'bookings',
      action: 'select',
      select: '*, booking_rooms(*, room:rooms(*), category:room_categories(*)), guest:guests(*)',
      filters: [{ col: 'hotel_id', op: 'eq', val: hotelId }],
      order: { col: 'created_at', ascending: false },
    });
    if (proxyRes.ok && Array.isArray(proxyRes.data)) {
      loadedFromProxy = true;
      if (proxyRes.data.length > 0) {
        const dbBookings = proxyRes.data;
        const dbRefs = new Set(dbBookings.map((b) => b.booking_reference));
        rawList = [...localList.filter((l) => !dbRefs.has(l.booking_reference)), ...dbBookings];
      }
    }
  }

  if (!loadedFromProxy && supabase) {
    try {
      const { data, error } = await supabase
        .from('bookings')
        .select('*, booking_rooms(*, room:rooms(*), category:room_categories(*)), guest:guests(*)')
        .eq('hotel_id', hotelId)
        .order('created_at', { ascending: false });

      if (!error && data && data.length > 0) {
        const dbBookings = data as Booking[];
        const dbRefs = new Set(dbBookings.map((b) => b.booking_reference));
        rawList = [...localList.filter((l) => !dbRefs.has(l.booking_reference)), ...dbBookings];
      }
    } catch {
      // Fall through to local fallback
    }
  }

  if (rawList.length === 0) {
    rawList = [...localList];
  }

  // Enrich all bookings with local overrides, fallback guest info, and room objects
  let list = rawList.map((b) => enrichBookingRecord(b, roomsMap, overrides));

  if (options.status) {
    list = list.filter((b) => b.status === options.status);
  }
  if (options.search?.trim()) {
    const s = options.search.trim().toLowerCase();
    list = list.filter((b) => {
      const gName = `${b.guest?.first_name || ''} ${b.guest?.last_name || ''} ${b.guest_name || ''}`.toLowerCase();
      const gPhone = `${b.guest?.phone || ''} ${b.guest_phone || ''}`.toLowerCase();
      const bRef = (b.booking_reference || '').toLowerCase();
      return gName.includes(s) || gPhone.includes(s) || bRef.includes(s);
    });
  }
  if (options.limit) {
    list = list.slice(0, options.limit);
  }
  return list;
}

export async function getFrontDeskOperations(hotelId: string, targetDateStr?: string): Promise<{
  arrivals: Booking[];
  departures: Booking[];
  inHouse: Booking[];
}> {
  const today = targetDateStr || new Date().toISOString().split('T')[0];

  try {
    const allBookings = await getBookings(hotelId);

    const arrivals = allBookings.filter(
      (b) => b.check_in_date === today && (b.status === 'Confirmed' || b.status === 'Pending')
    );

    const departures = allBookings.filter(
      (b) => b.check_out_date === today && b.status === 'Checked-In'
    );

    const inHouse = allBookings.filter((b) => b.status === 'Checked-In');

    return {
      arrivals,
      departures,
      inHouse,
    };
  } catch (err) {
    console.error('Error fetching front desk operations:', err);
    return { arrivals: [], departures: [], inHouse: [] };
  }
}

export async function checkInBooking(
  bookingId: string,
  hotelId: string,
  assignedRoomId?: string,
  idType?: string,
  idNumber?: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const checkedInAt = new Date().toISOString();

    // 1. Find existing booking info for logging & room assignment
    const allBookings = await getBookings(hotelId);
    const existingBooking = allBookings.find((b) => b.id === bookingId);
    const targetRoomId = assignedRoomId || existingBooking?.booking_rooms?.[0]?.room_id;
    const guestDisplayName =
      existingBooking?.guest_name ||
      (existingBooking?.guest
        ? `${existingBooking.guest.first_name} ${existingBooking.guest.last_name || ''}`.trim()
        : 'Guest');

    // 2. Always persist check-in override locally first (instant & 100% reliable)
    saveBookingOverride(bookingId, {
      status: 'Checked-In',
      checked_in_at: checkedInAt,
      assigned_room_id: targetRoomId,
      id_type: idType,
      id_number: idNumber,
    });

    // 3. Update physical room status to Occupied
    if (targetRoomId) {
      await updateRoomStatus(
        targetRoomId,
        hotelId,
        'Assigned Room',
        'Occupied',
        `Checked in: ${guestDisplayName}`
      );
    }

    // 4. Sync with backend proxy / Supabase if connected
    const supabase = getSupabase();
    if (!bookingId.startsWith('local-') && !bookingId.startsWith('book-sample-')) {
      let syncedViaProxy = false;
      if (hasStaffToken()) {
        const bRes = await adminDbAction({
          table: 'bookings',
          action: 'update',
          filters: [{ col: 'id', op: 'eq', val: bookingId }],
          payload: { status: 'Checked-In', checked_in_at: checkedInAt },
        });
        if (bRes.ok) {
          syncedViaProxy = true;
          if (assignedRoomId) {
            const existingBrId = existingBooking?.booking_rooms?.[0]?.id;
            if (existingBrId && !existingBrId.startsWith('local-') && !existingBrId.startsWith('br-')) {
              await adminDbAction({
                table: 'booking_rooms',
                action: 'update',
                filters: [{ col: 'id', op: 'eq', val: existingBrId }],
                payload: { room_id: assignedRoomId },
              });
            } else {
              await adminDbAction({
                table: 'booking_rooms',
                action: 'update',
                filters: [{ col: 'booking_id', op: 'eq', val: bookingId }],
                payload: { room_id: assignedRoomId },
              });
            }
          }
          if (
            existingBooking?.guest_id &&
            !existingBooking.guest_id.startsWith('local-') &&
            !existingBooking.guest_id.startsWith('guest-') &&
            (idType || idNumber)
          ) {
            const updates: any = {};
            if (idType) updates.id_type = idType;
            if (idNumber) updates.id_number = idNumber;
            await adminDbAction({
              table: 'guests',
              action: 'update',
              filters: [{ col: 'id', op: 'eq', val: existingBooking.guest_id }],
              payload: updates,
            });
          }
        }
      }

      if (!syncedViaProxy && supabase) {
        try {
          await supabase
            .from('bookings')
            .update({
              status: 'Checked-In',
              checked_in_at: checkedInAt,
            })
            .eq('id', bookingId);

          if (assignedRoomId) {
            const existingBrId = existingBooking?.booking_rooms?.[0]?.id;
            if (existingBrId && !existingBrId.startsWith('local-') && !existingBrId.startsWith('br-')) {
              await supabase
                .from('booking_rooms')
                .update({ room_id: assignedRoomId })
                .eq('id', existingBrId);
            } else {
              await supabase
                .from('booking_rooms')
                .update({ room_id: assignedRoomId })
                .eq('booking_id', bookingId);
            }
          }

          if (
            existingBooking?.guest_id &&
            !existingBooking.guest_id.startsWith('local-') &&
            !existingBooking.guest_id.startsWith('guest-') &&
            (idType || idNumber)
          ) {
            const updates: any = {};
            if (idType) updates.id_type = idType;
            if (idNumber) updates.id_number = idNumber;
            await supabase.from('guests').update(updates).eq('id', existingBooking.guest_id);
          }
        } catch (dbErr) {
          console.warn('Supabase check-in sync skipped; persisted locally:', dbErr);
        }
      }
    }

    try {
      await logAction(
        hotelId,
        `Checked-In Booking ${existingBooking?.booking_reference || bookingId} (${guestDisplayName})`,
        'Booking',
        bookingId
      );
    } catch {}

    const matchedRoomNum =
      existingBooking?.booking_rooms?.[0]?.room?.room_number ||
      (targetRoomId ? targetRoomId.replace('room-10', '1').replace('room-20', '2').replace('room-30', '3').replace('room-', '') : 'Assigned');

    await emitPMSNotification({
      id: `notif-checkin-${bookingId}-${Date.now()}`,
      type: 'checkin',
      title: `New Guest Check-In • Room ${matchedRoomNum}`,
      message: `${guestDisplayName} (Ref: ${existingBooking?.booking_reference || bookingId}) checked in successfully.`,
      targetTab: 'frontdesk',
      meta: {
        roomNumber: matchedRoomNum,
        guestName: guestDisplayName,
        bookingRef: existingBooking?.booking_reference || bookingId,
      },
    });

    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message || 'Check-in failed' };
  }
}

export async function checkOutBooking(
  bookingId: string,
  hotelId: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const checkedOutAt = new Date().toISOString();
    const allBookings = await getBookings(hotelId);
    const existingBooking = allBookings.find((b) => b.id === bookingId);
    const roomId = existingBooking?.booking_rooms?.[0]?.room_id;
    const guestDisplayName =
      existingBooking?.guest_name ||
      (existingBooking?.guest
        ? `${existingBooking.guest.first_name} ${existingBooking.guest.last_name || ''}`.trim()
        : 'Guest');

    // 1. Always persist check-out override locally first
    saveBookingOverride(bookingId, {
      status: 'Checked-Out',
      checked_out_at: checkedOutAt,
    });

    // 2. Update room status to 'Cleaning' for housekeeping
    if (roomId) {
      await updateRoomStatus(
        roomId,
        hotelId,
        'Room',
        'Cleaning',
        `Guest checked out: ${guestDisplayName}`
      );
    }

    // 3. Sync with backend proxy / Supabase if connected
    const supabase = getSupabase();
    if (!bookingId.startsWith('local-') && !bookingId.startsWith('book-sample-')) {
      let syncedViaProxy = false;
      if (hasStaffToken()) {
        const bRes = await adminDbAction({
          table: 'bookings',
          action: 'update',
          filters: [{ col: 'id', op: 'eq', val: bookingId }],
          payload: { status: 'Checked-Out', checked_out_at: checkedOutAt },
        });
        if (bRes.ok) {
          syncedViaProxy = true;
          if (
            existingBooking?.guest_id &&
            !existingBooking.guest_id.startsWith('local-') &&
            !existingBooking.guest_id.startsWith('guest-')
          ) {
            const gRes = await adminDbAction<{ total_stays?: number; total_spent?: number } | null>({
              table: 'guests',
              action: 'select',
              select: 'total_stays,total_spent',
              filters: [{ col: 'id', op: 'eq', val: existingBooking.guest_id }],
              maybeSingle: true,
            });
            if (gRes.ok && gRes.data) {
              await adminDbAction({
                table: 'guests',
                action: 'update',
                filters: [{ col: 'id', op: 'eq', val: existingBooking.guest_id }],
                payload: {
                  total_stays: (gRes.data.total_stays || 0) + 1,
                  total_spent: (gRes.data.total_spent || 0) + Number(existingBooking.total_amount || 0),
                },
              });
            }
          }
        }
      }

      if (!syncedViaProxy && supabase) {
        try {
          await supabase
            .from('bookings')
            .update({
              status: 'Checked-Out',
              checked_out_at: checkedOutAt,
            })
            .eq('id', bookingId);

          if (
            existingBooking?.guest_id &&
            !existingBooking.guest_id.startsWith('local-') &&
            !existingBooking.guest_id.startsWith('guest-')
          ) {
            const { data: guest } = await supabase
              .from('guests')
              .select('total_stays, total_spent')
              .eq('id', existingBooking.guest_id)
              .maybeSingle();

            if (guest) {
              await supabase
                .from('guests')
                .update({
                  total_stays: (guest.total_stays || 0) + 1,
                  total_spent: (guest.total_spent || 0) + Number(existingBooking.total_amount || 0),
                })
                .eq('id', existingBooking.guest_id);
            }
          }
        } catch (dbErr) {
          console.warn('Supabase check-out sync skipped; persisted locally:', dbErr);
        }
      }
    }

    try {
      await logAction(
        hotelId,
        `Checked-Out Booking ${existingBooking?.booking_reference || bookingId} (${guestDisplayName})`,
        'Booking',
        bookingId
      );
    } catch {}

    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message || 'Check-out failed' };
  }
}

export async function cancelBooking(
  bookingId: string,
  hotelId: string,
  reason?: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const cancelReason = reason || 'Cancelled by guest / front desk';
    const allBookings = await getBookings(hotelId);
    const existingBooking = allBookings.find((b) => b.id === bookingId);
    const roomId = existingBooking?.booking_rooms?.[0]?.room_id;

    // 1. Always persist cancellation locally first
    saveBookingOverride(bookingId, {
      status: 'Cancelled',
      cancellation_reason: cancelReason,
    });

    // 2. Release room back to Available if it was assigned
    if (roomId) {
      await updateRoomStatus(roomId, hotelId, 'Room', 'Available', 'Booking cancelled');
    }

    // 3. Sync with backend proxy / Supabase if connected
    const supabase = getSupabase();
    if (!bookingId.startsWith('local-') && !bookingId.startsWith('book-sample-')) {
      let syncedViaProxy = false;
      if (hasStaffToken()) {
        const bRes = await adminDbAction({
          table: 'bookings',
          action: 'update',
          filters: [{ col: 'id', op: 'eq', val: bookingId }],
          payload: {
            status: 'Cancelled',
            cancellation_reason: cancelReason,
          },
        });
        if (bRes.ok) syncedViaProxy = true;
      }

      if (!syncedViaProxy && supabase) {
        try {
          await supabase
            .from('bookings')
            .update({
              status: 'Cancelled',
              cancellation_reason: cancelReason,
            })
            .eq('id', bookingId);
        } catch (dbErr) {
          console.warn('Supabase cancel sync skipped; persisted locally:', dbErr);
        }
      }
    }

    try {
      await logAction(
        hotelId,
        `Cancelled Booking ${existingBooking?.booking_reference || bookingId}`,
        'Booking',
        bookingId,
        { reason: cancelReason }
      );
    } catch {}

    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message || 'Cancellation failed' };
  }
}
