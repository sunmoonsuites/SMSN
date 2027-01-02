import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Hotel, LandmarkItem } from '../../types';
import { DEFAULT_LANDMARKS_LIST } from '../../services/hotelService';
import { formatFullHotelAddress } from '../../lib/utils';
import { MapPin, Navigation, Train, Building, Plane, Car, ShoppingBag } from 'lucide-react';
import { ShareWebsiteActions } from './ShareWebsiteActions';

interface LocationSectionProps {
  hotel: Hotel | null;
}

const getLandmarkIcon = (type?: string) => {
  switch (type?.toLowerCase()) {
    case 'hospital':
      return <Building className="w-4 h-4 text-amber-700" aria-hidden="true" />;
    case 'metro':
    case 'train':
      return <Train className="w-4 h-4 text-amber-700" aria-hidden="true" />;
    case 'mall':
    case 'shopping':
      return <ShoppingBag className="w-4 h-4 text-amber-700" aria-hidden="true" />;
    case 'airport':
      return <Plane className="w-4 h-4 text-amber-700" aria-hidden="true" />;
    case 'transit':
    case 'car':
      return <Car className="w-4 h-4 text-amber-700" aria-hidden="true" />;
    default:
      return <Building className="w-4 h-4 text-amber-700" aria-hidden="true" />;
  }
};

export const LocationSection: React.FC<LocationSectionProps> = ({ hotel }) => {
  const [shouldLoadMap, setShouldLoadMap] = useState(false);

  const city = hotel?.city || 'Noida';
  const fullAddress = formatFullHotelAddress(
    hotel?.address,
    hotel?.city,
    hotel?.state,
    hotel?.pincode
  );
  const plusCode = hotel?.plus_code || 'H9FW+8F';
  const hotelName = hotel?.name || 'Sun Moon Suites';

  const mapsUrl =
    hotel?.google_maps_url ||
    `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
      `${hotelName} ${fullAddress}`
    )}`;

  const connectivity: LandmarkItem[] =
    hotel?.landmarks_list && hotel.landmarks_list.length > 0
      ? hotel.landmarks_list
      : DEFAULT_LANDMARKS_LIST;

  const embedUrl = `https://www.google.com/maps?q=${encodeURIComponent(
    `${hotelName}, ${fullAddress}`
  )}&t=&z=16&ie=UTF8&output=embed`;

  return (
    <section id="location" className="py-20 bg-white border-b border-stone-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="text-center max-w-2xl mx-auto mb-14 space-y-3">
          <span className="text-xs uppercase tracking-widest text-amber-800 font-bold">
            Prime {city} Location
          </span>
          <h2 className="font-serif text-3xl sm:text-4xl font-bold text-stone-900 tracking-tight">
            How to Reach Us
          </h2>
          <p className="text-sm text-stone-600 leading-relaxed">
            Situated at {fullAddress}, offering peaceful surroundings while staying minutes from key transit routes, healthcare, and commercial centers.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Address & Connectivity Card */}
          <div className="lg:col-span-5 space-y-6">
            <div className="p-6 bg-stone-50 rounded-2xl border border-stone-200 space-y-4">
              <div className="flex items-start gap-3">
                <div className="p-2.5 bg-amber-100 rounded-lg text-amber-800 shrink-0 mt-0.5">
                  <MapPin className="w-5 h-5" aria-hidden="true" />
                </div>
                <div>
                  <h3 className="font-serif font-bold text-stone-900 text-lg">Hotel Address</h3>
                  <p className="text-sm text-stone-600 leading-relaxed mt-1">
                    {fullAddress}, India<br />
                    {plusCode && <span className="text-stone-600 font-mono text-xs">Plus Code: {plusCode}</span>}
                  </p>
                </div>
              </div>

              <div className="pt-2 space-y-2.5">
                <a
                  href={mapsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full py-2.5 px-4 bg-stone-900 hover:bg-amber-800 text-white text-xs uppercase tracking-wider font-semibold rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer shadow-xs"
                >
                  <Navigation className="w-3.5 h-3.5" aria-hidden="true" />
                  Open in Google Maps
                </a>
                <ShareWebsiteActions variant="card" />
              </div>
            </div>

            {/* Distance Highlights */}
            <div className="space-y-3">
              <h3 className="text-xs uppercase font-bold tracking-wider text-stone-700">
                Key Transit &amp; Landmarks
              </h3>
              <div className="space-y-2">
                {connectivity.map((item) => (
                  <div
                    key={item.id}
                    className="p-3 bg-stone-50/75 rounded-xl border border-stone-200/80 flex items-start justify-between gap-3 text-xs"
                  >
                    <div className="flex items-start gap-2.5">
                      <div className="mt-0.5">{getLandmarkIcon(item.iconType)}</div>
                      <div>
                        <span className="font-semibold text-stone-900">{item.title}</span>
                        <p className="text-[11px] text-stone-600 mt-0.5">{item.desc}</p>
                      </div>
                    </div>
                    <span className="font-bold text-amber-900 bg-amber-100/80 px-2 py-0.5 rounded shrink-0">
                      {item.time}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* User-Triggered Interactive Map Card (Zero third-party crawler block or redirect warnings) */}
          <div
            className="lg:col-span-7 rounded-2xl overflow-hidden border border-stone-200 shadow-sm h-96 sm:h-[450px] relative bg-stone-900 flex items-center justify-center"
          >
            {shouldLoadMap ? (
              <iframe
                title={`Hotel Location Map ${city}`}
                width="100%"
                height="100%"
                style={{ border: 0 }}
                loading="lazy"
                allowFullScreen
                referrerPolicy="no-referrer-when-downgrade"
                src={embedUrl}
              />
            ) : (
              <>
                <img
                  src="/assets/hero-hotel-mobile.webp"
                  alt={`${hotelName} exterior in Sector 117 Noida`}
                  width={1080}
                  height={720}
                  loading="lazy"
                  className="absolute inset-0 w-full h-full object-cover opacity-35"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-stone-950/90 via-stone-950/70 to-stone-900/60" />
                <div className="relative z-10 text-center p-6 sm:p-8 max-w-md space-y-4">
                  <div className="w-12 h-12 rounded-full bg-amber-500/20 border border-amber-400/40 flex items-center justify-center mx-auto">
                    <MapPin className="w-6 h-6 text-amber-300" aria-hidden="true" />
                  </div>
                  <div className="space-y-1.5">
                    <p className="font-serif font-bold text-white text-xl">
                      {hotelName}
                    </p>
                    <p className="text-xs sm:text-sm text-stone-200 leading-relaxed">
                      {fullAddress}
                    </p>
                    <p className="text-[11px] font-mono text-amber-300">
                      Plus Code: {plusCode} &middot; 28.5724, 77.3892
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                    <button
                      type="button"
                      onClick={() => setShouldLoadMap(true)}
                      className="px-5 py-2.5 bg-amber-700 hover:bg-amber-800 text-white text-xs uppercase tracking-wider font-semibold rounded-lg shadow-sm transition-colors cursor-pointer"
                    >
                      Load Interactive Map
                    </button>
                    <a
                      href={mapsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-5 py-2.5 bg-white/10 hover:bg-white/20 border border-white/25 text-white text-xs uppercase tracking-wider font-semibold rounded-lg transition-colors inline-flex items-center gap-1.5"
                    >
                      <Navigation className="w-3.5 h-3.5 text-amber-300" aria-hidden="true" />
                      <span>Open Google Maps</span>
                    </a>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>

        {/* Local Noida Stay & Neighborhood Guides (Visible & Crawlable Internal Linking Hub) */}
        <div className="mt-14 pt-10 border-t border-stone-200 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
            <div className="space-y-1">
              <p className="text-xs uppercase tracking-widest text-amber-800 font-bold">
                Central Noida Area Guides
              </p>
              <h3 className="font-serif text-xl sm:text-2xl font-bold text-stone-900">
                Explore {hotelName} Near Key Noida Destinations
              </h3>
            </div>
            <p className="text-xs text-stone-600 max-w-md">
              Serving Sectors 115–122, Sectors 74–78, Sectors 50–51, Noida Expressway IT corridors, and Greater Noida Expo Mart.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 text-xs">
            <Link
              to="/hotel-in-sector-117-noida"
              className="p-4 bg-stone-50 hover:bg-amber-50/70 border border-stone-200 hover:border-amber-600 rounded-xl transition-colors space-y-1"
            >
              <span className="font-serif font-bold text-sm text-stone-900 block">
                Hotel in Sector 117 Noida
              </span>
              <span className="text-stone-600 block">
                30 AC rooms with elevator, Wi-Fi &amp; free parking
              </span>
            </Link>
            <Link
              to="/hotel-near-medanta-hospital-noida"
              className="p-4 bg-stone-50 hover:bg-amber-50/70 border border-stone-200 hover:border-amber-600 rounded-xl transition-colors space-y-1"
            >
              <span className="font-serif font-bold text-sm text-stone-900 block">
                Near Medanta Hospital Noida
              </span>
              <span className="text-stone-600 block">
                Peaceful lift-connected stay for families &amp; attendants
              </span>
            </Link>
            <Link
              to="/hotel-near-tivoli-lotus-court-noida"
              className="p-4 bg-stone-50 hover:bg-amber-50/70 border border-stone-200 hover:border-amber-600 rounded-xl transition-colors space-y-1"
            >
              <span className="font-serif font-bold text-sm text-stone-900 block">
                Near Tivoli Lotus Court
              </span>
              <span className="text-stone-600 block">
                2 mins away · 30-room wedding guest blocks
              </span>
            </Link>
            <Link
              to="/hotel-near-sector-76-metro-noida"
              className="p-4 bg-stone-50 hover:bg-amber-50/70 border border-stone-200 hover:border-amber-600 rounded-xl transition-colors space-y-1"
            >
              <span className="font-serif font-bold text-sm text-stone-900 block">
                Near Sector 76 Metro &amp; Mall
              </span>
              <span className="text-stone-600 block">
                5 mins to Aqua Line Metro &amp; Spectrum Mall
              </span>
            </Link>
            <Link
              to="/corporate-hotel-in-noida"
              className="p-4 bg-stone-50 hover:bg-amber-50/70 border border-stone-200 hover:border-amber-600 rounded-xl transition-colors space-y-1"
            >
              <span className="font-serif font-bold text-sm text-stone-900 block">
                Corporate Hotel in Noida
              </span>
              <span className="text-stone-600 block">
                Work desks, fiber Wi-Fi &amp; official GST invoices
              </span>
            </Link>
            <Link
              to="/hotel-near-india-expo-mart-greater-noida"
              className="p-4 bg-stone-50 hover:bg-amber-50/70 border border-stone-200 hover:border-amber-600 rounded-xl transition-colors space-y-1"
            >
              <span className="font-serif font-bold text-sm text-stone-900 block">
                Near India Expo Mart
              </span>
              <span className="text-stone-600 block">
                Direct Aqua Line link for trade fair delegates
              </span>
            </Link>
            <Link
              to="/banquet-hall-in-sector-117-noida"
              className="p-4 bg-stone-50 hover:bg-amber-50/70 border border-stone-200 hover:border-amber-600 rounded-xl transition-colors space-y-1"
            >
              <span className="font-serif font-bold text-sm text-stone-900 block">
                Banquet Hall Sector 117 Noida
              </span>
              <span className="text-stone-600 block">
                Up to 50 guests + 30 boutique rooms under one roof
              </span>
            </Link>
            <Link
              to="/rooms"
              className="p-4 bg-stone-900 hover:bg-amber-800 border border-stone-900 text-white rounded-xl transition-colors space-y-1"
            >
              <span className="font-serif font-bold text-sm text-amber-300 block">
                View All Rooms &amp; Tariffs
              </span>
              <span className="text-stone-300 block">
                Standard, Deluxe, Super Deluxe &amp; Suite Rooms
              </span>
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
};
