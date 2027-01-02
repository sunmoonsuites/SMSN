import type { GSTSlab } from '../types';
export { resolveZeroEgressImageUrl, resolveZeroEgressImageUrls } from './mediaUtils';

/**
 * Utility functions for Hotel Management System & Website
 */

export function formatINR(amount: number): string {
  if (isNaN(amount) || amount === null || amount === undefined) return '₹0';
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount);
}

export function formatDate(dateStr?: string | null): string {
  if (!dateStr) return '-';
  const trimmed = String(dateStr).trim();
  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    return `${isoMatch[3]}-${isoMatch[2]}-${isoMatch[1]}`;
  }
  try {
    const d = new Date(trimmed);
    if (isNaN(d.getTime())) return trimmed;
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    return `${dd}-${mm}-${yyyy}`;
  } catch {
    return trimmed;
  }
}

export function formatDateTime(dateStr?: string | null): string {
  if (!dateStr) return '-';
  try {
    const d = new Date(dateStr);
    if (isNaN(d.getTime())) return formatDate(dateStr);
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    const timePart = d.toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
    });
    return `${dd}-${mm}-${yyyy}, ${timePart}`;
  } catch {
    return formatDate(dateStr);
  }
}

export function getTodayLocalDateStr(): string {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getNextDayLocalDateStr(baseDateStr?: string): string {
  let d: Date;
  if (baseDateStr && /^\d{4}-\d{2}-\d{2}$/.test(baseDateStr)) {
    const [y, m, day] = baseDateStr.split('-').map(Number);
    d = new Date(y, m - 1, day);
  } else {
    d = new Date();
  }
  d.setDate(d.getDate() + 1);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function calculateNights(checkIn: string, checkOut: string): number {
  if (!checkIn || !checkOut) return 1;
  const start = new Date(checkIn);
  const end = new Date(checkOut);
  const diffTime = end.getTime() - start.getTime();
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
  return diffDays > 0 ? diffDays : 1;
}

export function generateBookingRef(): string {
  const datePart = new Date().toISOString().slice(2, 7).replace('-', '');
  const randomPart = Math.floor(1000 + Math.random() * 9000);
  return `BK-${datePart}-${randomPart}`;
}

export function generateInvoiceNumber(): string {
  const year = new Date().getFullYear();
  const randomPart = Math.floor(1000 + Math.random() * 9000);
  return `INV-${year}-${randomPart}`;
}

export const DEFAULT_GST_SLABS: GSTSlab[] = [
  { id: 'slab-1', condition: 'upto', price: 7500, rate: 5 },
  { id: 'slab-2', condition: 'above', price: 7500, rate: 18 },
];

/**
 * Matches the applicable GST tax percentage based on per-room-per-night tariff
 * and configured custom dynamic slabs (Upto / Below / Above).
 * Evaluates net nightly tariff after all offers/discounts.
 */
export function matchGSTRate(
  perRoomPerNightTariff: number,
  slabs?: GSTSlab[],
  fallbackBelowRate = 5,
  fallbackAboveRate = 18,
  fallbackThreshold = 7500
): number {
  if (Array.isArray(slabs) && slabs.length > 0) {
    // Slabs with 'upto' or 'below' evaluated in ascending price order
    const uptoOrBelowSlabs = slabs
      .filter((s) => s && (s.condition === 'upto' || s.condition === 'below'))
      .sort((a, b) => Number(a.price) - Number(b.price));

    for (const slab of uptoOrBelowSlabs) {
      const price = Number(slab.price) || 0;
      const rate = typeof slab.rate === 'number' ? slab.rate : Number(slab.rate) || 0;
      if (slab.condition === 'upto' && perRoomPerNightTariff <= price) {
        return rate;
      }
      if (slab.condition === 'below' && perRoomPerNightTariff < price) {
        return rate;
      }
    }

    // Slabs with 'above' evaluated in descending price order
    const aboveSlabs = slabs
      .filter((s) => s && s.condition === 'above')
      .sort((a, b) => Number(b.price) - Number(a.price));

    for (const slab of aboveSlabs) {
      const price = Number(slab.price) || 0;
      const rate = typeof slab.rate === 'number' ? slab.rate : Number(slab.rate) || 0;
      if (perRoomPerNightTariff > price) {
        return rate;
      }
    }

    // If tariff exceeds all 'upto'/'below' slabs but no 'above' condition triggered
    if (aboveSlabs.length > 0) {
      const lowestAbove = aboveSlabs[aboveSlabs.length - 1];
      return typeof lowestAbove?.rate === 'number' ? lowestAbove.rate : fallbackAboveRate;
    }
    const highestUptoOrBelow = uptoOrBelowSlabs[uptoOrBelowSlabs.length - 1];
    if (highestUptoOrBelow && typeof highestUptoOrBelow.rate === 'number') {
      return perRoomPerNightTariff > fallbackThreshold ? fallbackAboveRate : highestUptoOrBelow.rate;
    }
  }

  // Standard fallback
  return perRoomPerNightTariff > fallbackThreshold ? fallbackAboveRate : fallbackBelowRate;
}

export function calculateGST(
  amount: number,
  customBelow7500Rate = 5,
  customAbove7500Rate = 18,
  threshold = 7500,
  slabs?: GSTSlab[],
  perRoomPerNightTariff?: number
): { rate: number; tax: number; total: number } {
  // CRITICAL RULE: In hotel hospitality billing, GST rate is governed by Per-Room-Per-Night tariff,
  // NOT by total booking amount (e.g. 10 rooms @ ₹1,500/night = ₹15,000 total, but 5% GST applies because ₹1,500 <= ₹7,500).
  // AND all discounts/offers are subtracted from Room Tariff first to get the net per-room-per-night price for slab matching.
  const tariffForSlab =
    typeof perRoomPerNightTariff === 'number' && perRoomPerNightTariff >= 0
      ? perRoomPerNightTariff
      : amount;

  const rate = matchGSTRate(
    tariffForSlab,
    slabs,
    customBelow7500Rate,
    customAbove7500Rate,
    threshold
  );
  const tax = Math.round((amount * rate) / 100);
  return {
    rate,
    tax,
    total: amount + tax,
  };
}

export const DEFAULT_HOTEL_PHONE = '+91 8586868442';
export const DEFAULT_HOTEL_WHATSAPP = '918586868442';

/**
 * Returns a guaranteed clean, validated phone number, replacing any legacy demo number
 */
export function getCleanHotelPhone(rawPhone?: string | null): string {
  if (!rawPhone || rawPhone.includes('98765')) {
    return DEFAULT_HOTEL_PHONE;
  }
  return rawPhone;
}

/**
 * Returns a guaranteed clean, validated WhatsApp number in international format (e.g., 918586868442),
 * replacing any legacy demo number
 */
export function getCleanHotelWhatsApp(rawWhatsApp?: string | null): string {
  if (!rawWhatsApp || rawWhatsApp.includes('98765')) {
    return DEFAULT_HOTEL_WHATSAPP;
  }
  const digits = rawWhatsApp.replace(/\D/g, '');
  if (!digits || digits.includes('98765') || digits.length < 10) {
    return DEFAULT_HOTEL_WHATSAPP;
  }
  return digits.length === 10 ? `91${digits}` : digits;
}

/**
 * Formats the complete hotel postal address without duplicating city, state, or pincode
 * if the stored street address already includes them.
 */
export function formatFullHotelAddress(
  address?: string | null,
  city?: string | null,
  state?: string | null,
  pincode?: string | null
): string {
  const base = (address || 'GT-20, Sector 117').trim();
  const c = (city || 'Noida').trim();
  const s = (state || 'Uttar Pradesh').trim();
  const p = (pincode || '201316').trim();
  const lower = base.toLowerCase();

  const parts = [base];
  if (c && !lower.includes(c.toLowerCase())) parts.push(c);
  if (s && !lower.includes(s.toLowerCase())) parts.push(s);
  const joined = parts.join(', ');
  if (p && !joined.toLowerCase().includes(p.toLowerCase())) {
    return `${joined} — ${p}`;
  }
  return joined;
}

export function getInitialHotelFast(): any {
  let localConfig: Record<string, any> = {};
  try {
    const raw =
      typeof window !== 'undefined'
        ? localStorage.getItem('pms_dynamic_website_config') ||
          localStorage.getItem('sunmoon_hotel_cms_config_v1')
        : null;
    if (raw) localConfig = JSON.parse(raw);
  } catch {
    // ignore
  }

  const effectiveSlabs =
    (Array.isArray(localConfig?.booking_engine_config?.gst_slabs) && localConfig.booking_engine_config.gst_slabs.length > 0)
      ? localConfig.booking_engine_config.gst_slabs
      : (Array.isArray(localConfig?.booking_rules?.gst_slabs) && localConfig.booking_rules.gst_slabs.length > 0)
        ? localConfig.booking_rules.gst_slabs
        : DEFAULT_GST_SLABS;

  return {
    id: localConfig.id || 'ca8ca4c4-d493-490f-8d30-774e8fca42b6',
    name: localConfig.name || 'Sun Moon Suites',
    tagline: localConfig.tagline || 'Modern Hospitality & Comfort in Noida',
    description:
      localConfig.description ||
      'Experience attentive hospitality at our 30-room hotel in Sector 117, Noida. Featuring well-appointed rooms across three floors, dedicated dining, and premier connectivity to the Noida Expressway.',
    address: localConfig.address || 'GT-20, Sector 117, Noida, Uttar Pradesh 201316',
    city: localConfig.city || 'Noida',
    state: localConfig.state || 'Uttar Pradesh',
    country: localConfig.country || 'India',
    pincode: localConfig.pincode || '201316',
    phone: getCleanHotelPhone(localConfig.phone),
    email: localConfig.email || 'sunmoonsuites@gmail.com',
    whatsapp: getCleanHotelWhatsApp(localConfig.whatsapp),
    gstin: localConfig.gstin || '09AAACH7409R1ZZ',
    total_rooms: localConfig.total_rooms || 30,
    latitude: localConfig.latitude ?? 28.5724,
    longitude: localConfig.longitude ?? 77.3892,
    google_maps_url:
      localConfig.google_maps_url ||
      'https://www.google.com/maps/search/?api=1&query=Sun+Moon+Suites+GT-20+Sector+117+Noida+Uttar+Pradesh+201316',
    plus_code: localConfig.plus_code || 'H9FW+8F',
    check_in_time: localConfig.check_in_time || '14:00',
    check_out_time: localConfig.check_out_time || '11:00',
    currency: 'INR',
    currency_symbol: '₹',
    hero_config: localConfig.hero_config || {
      badge: 'Sector 117, Noida • 30 Boutique Rooms',
      heading: 'Modern Comfort & Tranquility in Noida',
      description:
        'Experience attentive hospitality at our 30-room hotel in Sector 117, Noida. Featuring well-appointed rooms across three floors, dedicated dining, and premier connectivity to the Noida Expressway.',
      image_url:
        '/assets/mirrored/exterior---facade-sun-moon-suites-front-facade---muxpinlk.webp',
      highlight1: '100% Verified Reservations',
      highlight2: 'Best Direct Tariff Guaranteed',
      highlight3: 'Zero Booking Fees',
    },
    ...localConfig,
    booking_engine_config: {
      is_enabled: true,
      mode: 'yanolja_link_inbuilt',
      yanolja_booking_url: 'https://letsbook.me/booking/sunmoonsuites',
      yanolja_hotel_code: '63594',
      prepaid_discount_enabled: true,
      prepaid_discount_percent: 5,
      ...(localConfig.booking_engine_config || {}),
      gst_slabs: effectiveSlabs,
    },
    booking_rules: {
      ...(localConfig.booking_rules || {}),
      gst_slabs: effectiveSlabs,
    },
  };
}

