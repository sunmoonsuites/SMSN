export interface SeoPageConfig {
  path: string;
  title: string;
  description: string;
  canonical: string;
  h1: string;
  primaryKeyword: string;
  secondaryKeywords: string[];
  badge: string;
  intro: string;
  highlights: string[];
  sections: {
    h2: string;
    h3?: string;
    paragraphs: string[];
    bullets?: string[];
  }[];
  nearbyPlaces: {
    name: string;
    distance: string;
    travelTime: string;
    purpose: string;
  }[];
  faqs: {
    question: string;
    answer: string;
  }[];
}

export const BASE_SITE_URL = 'https://sunmoonhotels.com';

export const ROUTE_SEO_META: Record<
  string,
  {
    title: string;
    description: string;
    ogTitle?: string;
    ogDescription?: string;
    twitterTitle?: string;
    twitterDescription?: string;
    canonical: string;
    h1: string;
    primaryKeyword: string;
    secondaryKeywords: string[];
  }
> = {
  '/': {
    title: 'Sun Moon Suites Noida | Premium Accommodation Near Medanta Hospital',
    description:
      'Book your comfortable stay at Sun Moon Suites, GT-20, Sector 117, Noida. Convenient accommodation for families, medical visitors and guests near Medanta Hospital.',
    ogTitle: 'Sun Moon Suites | Premium Stay in Noida',
    ogDescription:
      'Experience comfortable accommodation at Sun Moon Suites, Sector 117, Noida. Conveniently located near Medanta Hospital. Contact us for reservations.',
    twitterTitle: 'Sun Moon Suites | Premium Stay in Noida',
    twitterDescription:
      'Experience comfortable accommodation at Sun Moon Suites, Sector 117, Noida.',
    canonical: `${BASE_SITE_URL}/`,
    h1: 'Sun Moon Suites – Hotel in Sector 117 Noida',
    primaryKeyword: 'Hotel in Sector 117 Noida',
    secondaryKeywords: [
      'Hotels in Sector 117 Noida',
      'Best Hotel in Sector 117 Noida',
      'Boutique Hotel in Noida',
      'Hotel Near Medanta Hospital Noida',
      'Hotel Near Sector 76 Metro Station',
      'Sun Moon Suites Noida',
    ],
  },
  '/rooms': {
    title: 'Hotel Rooms in Sector 117 Noida | Deluxe & Family Suites – Sun Moon Suites',
    description:
      'Explore 30 air-conditioned hotel rooms and suites at Sun Moon Suites in Sector 117 Noida. Book Deluxe, Executive & Family rooms with free Wi-Fi & parking.',
    canonical: `${BASE_SITE_URL}/rooms`,
    h1: 'Hotel Rooms & Suites in Sector 117 Noida',
    primaryKeyword: 'Hotel Rooms in Noida',
    secondaryKeywords: [
      'Rooms in Sector 117 Noida',
      'Deluxe Room in Noida',
      'Executive Room in Noida',
      'Family Room in Noida',
      'Book Hotel Room Noida',
    ],
  },
  '/amenities': {
    title: 'Hotel with Parking, Free Wi-Fi & Lift in Noida | Sun Moon Suites',
    description:
      'Stay at Sun Moon Suites in Sector 117 Noida featuring AC rooms, elevator access across 3 floors, 100% power backup, free Wi-Fi, 24x7 front desk & parking.',
    canonical: `${BASE_SITE_URL}/amenities`,
    h1: 'Guest Amenities & Facilities at Sun Moon Suites Noida',
    primaryKeyword: 'Hotel with Parking in Noida',
    secondaryKeywords: [
      'Hotel with Free WiFi in Noida',
      'Hotel with Power Backup in Noida',
      'Hotel with AC Rooms in Noida',
      'Hotel with Lift in Noida',
      'Family Friendly Hotel in Noida',
    ],
  },
  '/offers': {
    title: 'Direct Hotel Booking Offers in Noida | Sun Moon Suites Sector 117',
    description:
      'Get the best direct room tariffs and zero booking fees at Sun Moon Suites in Sector 117 Noida. Special packages for corporate, family & medical stays.',
    canonical: `${BASE_SITE_URL}/offers`,
    h1: 'Direct Hotel Booking Offers in Sector 117 Noida',
    primaryKeyword: 'Hotel Room Booking Noida',
    secondaryKeywords: [
      'Book Hotel in Sector 117 Noida',
      'Affordable Hotel in Noida',
      'Business Hotel in Noida',
    ],
  },
  '/gallery': {
    title: 'Photos of Sun Moon Suites | Boutique Hotel in Sector 117 Noida',
    description:
      'View verified photos of rooms, suites, reception lobby, and guest facilities at Sun Moon Suites, located at GT-20, Sector 117, Noida.',
    canonical: `${BASE_SITE_URL}/gallery`,
    h1: 'Sun Moon Suites Sector 117 Noida – Property Photo Gallery',
    primaryKeyword: 'Sun Moon Suites Noida',
    secondaryKeywords: ['Sun Moon Suites Sector 117 Noida', 'Hotel Rooms in Noida'],
  },
  '/insights': {
    title: 'Noida Travel Insights, Local Events & Stay Guides | Sun Moon Suites',
    description:
      'Read local Noida travel tips, upcoming event guides, metro transit routes, and hospitality updates from Sun Moon Suites in Sector 117 Noida.',
    canonical: `${BASE_SITE_URL}/insights`,
    h1: 'Noida Travel Insights, Local Events & Hotel News',
    primaryKeyword: 'Noida Travel Tips & Local Events',
    secondaryKeywords: [
      'Hotel in Sector 117 Noida',
      'Medanta Hospital Noida Stay Guide',
      'Tivoli Lotus Court Wedding Guest Rooms',
      'Sector 76 Metro Station Noida Guide',
    ],
  },
  '/location': {
    title: 'Location & Directions to Sun Moon Suites | Sector 117 Noida',
    description:
      'Find directions to Sun Moon Suites at GT-20, Sector 117, Noida (201316). Convenient access to Sector 76 Metro, Medanta Hospital & Tivoli Lotus Court.',
    canonical: `${BASE_SITE_URL}/location`,
    h1: 'How to Reach Sun Moon Suites in Sector 117 Noida',
    primaryKeyword: 'Hotel Near Sector 117 Noida',
    secondaryKeywords: [
      'Hotel near Sector 116 Noida',
      'Hotel near Sector 76 Noida',
      'Hotel near Spectrum Metro Mall Noida',
    ],
  },
  '/contact': {
    title: 'Contact Sun Moon Suites Sector 117 Noida | 24x7 Reservation Desk',
    description:
      'Contact Sun Moon Suites at GT-20, Sector 117, Noida. Call +91 8586868442 or WhatsApp our 24x7 reception desk for room bookings and group enquiries.',
    canonical: `${BASE_SITE_URL}/contact`,
    h1: 'Contact Sun Moon Suites – Sector 117 Noida Reservation Desk',
    primaryKeyword: 'Book Hotel in Sector 117 Noida',
    secondaryKeywords: [
      'Sun Moon Suites Contact',
      'Hotel Booking in Noida',
      'Group Hotel Booking Noida',
    ],
  },
};

export const DEDICATED_LANDING_PAGES: Record<string, SeoPageConfig> = {
  '/hotel-in-sector-117-noida': {
    path: '/hotel-in-sector-117-noida',
    title: 'Best Hotel in Sector 117 Noida | Rooms & Booking – Sun Moon Suites',
    description:
      'Looking for a hotel in Sector 117 Noida? Stay at Sun Moon Suites (GT-20, Sector 117) with 30 AC rooms, lift, free Wi-Fi, power backup & free parking.',
    canonical: `${BASE_SITE_URL}/hotel-in-sector-117-noida`,
    h1: 'Best Hotel in Sector 117 Noida – Sun Moon Suites',
    primaryKeyword: 'Hotel in Sector 117 Noida',
    secondaryKeywords: [
      'Hotels in Sector 117 Noida',
      'Best Hotel in Sector 117 Noida',
      'Hotel Near Sector 117 Noida',
      'Rooms in Sector 117 Noida',
      'Stay in Sector 117 Noida',
      'Hotel near Sector 115 Noida',
      'Hotel near Sector 116 Noida',
      'Hotel near Sector 118 Noida',
      'Hotel near Sector 119 Noida',
      'Hotel near Sector 120 Noida',
      'Hotel near Sector 121 Noida',
      'Hotel near Sector 122 Noida',
      'Hotel near Sector 74 Noida',
      'Hotel near Sector 75 Noida',
      'Hotel near Sector 76 Noida',
      'Hotel near Sector 77 Noida',
      'Hotel near Sector 78 Noida',
    ],
    badge: 'GT-20, Sector 117, Noida • 30 Boutique Rooms',
    intro:
      'Located at GT-20, Sector 117, Noida (Uttar Pradesh 201316), Sun Moon Suites is a 30-room boutique hotel designed for families, corporate travelers, medical visitors, and event guests seeking a clean, peaceful, and well-connected stay in Central Noida.',
    highlights: [
      '30 Air-Conditioned Rooms Across 3 Floors with Elevator',
      'Free High-Speed Wi-Fi, 100% Power Backup & On-Site Parking',
      'Direct Booking with Zero Commission Fees',
    ],
    sections: [
      {
        h2: 'Comfortable Hotel Rooms in Sector 117 Noida',
        h3: 'Thoughtfully Equipped Deluxe, Executive & Family Accommodations',
        paragraphs: [
          'Finding a reliable hotel in Sector 117 Noida that balances comfort, hygiene, and transparent pricing is essential whether you are visiting for a single night or an extended stay. Sun Moon Suites offers 30 well-maintained rooms spread across three floors connected by a modern passenger lift.',
          'Every guest room includes climate-controlled air conditioning, comfortable bedding with fresh linen, a dedicated work desk for business travelers, a smart LED television, an electric tea/coffee kettle, and an attached bathroom with 24-hour hot and cold running water.',
        ],
        bullets: [
          'Deluxe & Super Deluxe Rooms ideal for solo business travelers and couples.',
          'Executive Rooms & spacious Family Suites suited for families and group stays.',
          'Standard check-in at 14:00 and check-out at 11:00 with 24x7 front desk support.',
          'Full diesel generator power backup ensuring uninterrupted AC and elevator operation.',
        ],
      },
      {
        h2: 'Convenient Stay for Nearby Central Noida Sectors',
        h3: 'Serving Guests Visiting Sectors 115–122 and Sectors 74–78 Noida',
        paragraphs: [
          'Residential societies and commercial hubs in Central Noida often have limited boutique hotel options inside their immediate neighborhood. Because Sun Moon Suites is situated right at GT-20 in Sector 117, it serves as a convenient accommodation choice for guests visiting relatives or attending business meetings across surrounding sectors.',
          'Travelers searching for a hotel near Sector 115 Noida, Sector 116, Sector 118, Sector 119, Sector 120, Sector 121, or Sector 122 can reach our property within 3 to 8 minutes by road. We are equally accessible for visitors looking for a hotel near Sector 74, Sector 75, Sector 76, Sector 77, and Sector 78 in Noida.',
        ],
      },
    ],
    nearbyPlaces: [
      {
        name: 'Tivoli Lotus Court Banquet (Sector 117)',
        distance: 'Approx. 0.8 km',
        travelTime: '2–3 mins drive',
        purpose: 'Ideal stay for wedding guests, family celebrations, and corporate events.',
      },
      {
        name: 'Sector 76 Metro Station (Aqua Line)',
        distance: 'Approx. 2.2 km',
        travelTime: '5 mins drive',
        purpose: 'Quick metro connectivity across Noida, Greater Noida, and Delhi NCR.',
      },
      {
        name: 'Spectrum Metro Mall (Sector 75)',
        distance: 'Approx. 2.5 km',
        travelTime: '5–6 mins drive',
        purpose: 'Shopping, dining, commercial offices, and entertainment.',
      },
      {
        name: 'Medanta Hospital Noida',
        distance: 'Short drive via Central Noida road network',
        travelTime: '5–10 mins drive',
        purpose: 'Peaceful accommodation for patient attendants, families, and visiting doctors.',
      },
      {
        name: 'Sector 51 Metro Station (Blue Line Interchange)',
        distance: 'Approx. 3.5 km',
        travelTime: '7–8 mins drive',
        purpose: 'Direct Blue Line metro link toward Connaught Place and New Delhi Railway Station.',
      },
    ],
    faqs: [
      {
        question: 'Where exactly is Sun Moon Suites located in Sector 117 Noida?',
        answer:
          'Sun Moon Suites is located at Plot GT-20, Sector 117, Noida, Uttar Pradesh 201316 (Google Maps Plus Code: H9FW+8F), just off the main Sector 117–76 corridor.',
      },
      {
        question: 'Does the hotel provide parking and elevator access?',
        answer:
          'Yes, Sun Moon Suites provides complimentary on-site parking under CCTV surveillance as well as elevator (lift) access to all three guest floors.',
      },
      {
        question: 'How can I book a room directly at Sun Moon Suites?',
        answer:
          'You can check availability and book directly on our website with zero commission fees, or call/WhatsApp our 24x7 reservation desk at +91 8586868442.',
      },
    ],
  },

  '/hotel-near-medanta-hospital-noida': {
    path: '/hotel-near-medanta-hospital-noida',
    title: 'Hotel Near Medanta Hospital Noida | Family Stay – Sun Moon Suites',
    description:
      'Convenient hotel near Medanta Hospital Noida in Sector 117. Peaceful AC rooms, elevator access, 24x7 front desk, power backup & parking at Sun Moon Suites.',
    canonical: `${BASE_SITE_URL}/hotel-near-medanta-hospital-noida`,
    h1: 'Hotel Near Medanta Hospital Noida – Peaceful Stay for Families & Attendants',
    primaryKeyword: 'Hotel Near Medanta Hospital Noida',
    secondaryKeywords: [
      'Hotels Near Medanta Hospital Noida',
      'Rooms Near Medanta Hospital Noida',
      'Stay Near Medanta Hospital Noida',
      'Hotel Room Near Medanta Hospital Noida',
      'Family Hotel Near Medanta Hospital Noida',
      'Accommodation Near Medanta Hospital Noida',
    ],
    badge: 'Medical Visitor & Family Friendly Stay • Sector 117 Noida',
    intro:
      'When accompanying a family member for medical consultations, diagnostic visits, or inpatient care at Medanta Hospital Noida, having a clean, quiet, and dependable place to rest nearby makes a meaningful difference. Sun Moon Suites at GT-20, Sector 117, Noida offers restful accommodation with 24x7 reception support.',
    highlights: [
      'Passenger Elevator (Lift) to All 3 Floors for Easy Mobility',
      'Quiet, Hygienic AC Rooms with 24-Hour Hot & Cold Water',
      '24x7 Front Desk Assistance, Power Backup & Free Parking',
    ],
    sections: [
      {
        h2: 'Thoughtful Accommodation Near Medanta Hospital Noida',
        h3: 'Designed for Patient Attendants, Visiting Families & Healthcare Professionals',
        paragraphs: [
          'Hospital visits often involve early-morning appointments, unpredictable schedules, and multi-day stays. Located in a calm residential-commercial pocket at GT-20, Sector 117, Noida, Sun Moon Suites provides a peaceful environment where patient attendants and family members can recharge.',
          'Our building is equipped with a modern passenger lift serving all three floors, making it convenient for senior citizens and guests carrying luggage. Every room is thoroughly sanitized prior to check-in and features air conditioning, fresh bed linen, an electric kettle for warm water or tea, and high-speed Wi-Fi.',
        ],
        bullets: [
          '24x7 front desk reception to assist with late-night arrivals or early check-outs.',
          'Passenger elevator access across all floors for elderly family members.',
          '100% power backup so air conditioning, lighting, and Wi-Fi remain uninterrupted.',
          'Flexible multi-day stay support and direct tariff rates with zero booking commission.',
        ],
      },
      {
        h2: 'Easy Road Connectivity & Everyday Convenience',
        h3: 'Quick Cab/Auto Access and Essential Amenities Nearby',
        paragraphs: [
          'From Sun Moon Suites in Sector 117, guests can easily book cabs, auto-rickshaws, or drive their own vehicles via well-maintained Central Noida sector roads. Free on-site parking is available right outside the property for families traveling by personal car from outstation cities in Uttar Pradesh, Delhi NCR, Haryana, or Uttarakhand.',
          'Note: Sun Moon Suites is an independent boutique hotel providing hospitality and lodging services only; we do not provide medical advice or clinical services.',
        ],
      },
    ],
    nearbyPlaces: [
      {
        name: 'Medanta Hospital Noida',
        distance: 'Central Noida corridor',
        travelTime: '5–10 mins drive',
        purpose: 'Quick commute for patient attendants, family members, and visiting doctors.',
      },
      {
        name: 'Sector 76 Metro Station (Aqua Line)',
        distance: 'Approx. 2.2 km',
        travelTime: '5 mins drive',
        purpose: 'Convenient metro transit for outstation relatives arriving in Noida.',
      },
      {
        name: 'Spectrum Metro Mall & Pharmacies (Sector 75)',
        distance: 'Approx. 2.5 km',
        travelTime: '5–6 mins drive',
        purpose: 'Easy access to dining, daily essentials, ATMs, and retail stores.',
      },
    ],
    faqs: [
      {
        question: 'Is there a lift (elevator) at Sun Moon Suites for elderly family members?',
        answer:
          'Yes, our 3-floor hotel building has a modern passenger elevator providing step-free access to all guest room floors.',
      },
      {
        question: 'Can patient attendants check in late at night or extend their stay?',
        answer:
          'Yes, our reception desk operates 24x7. Subject to room availability, our team is happy to assist families who need to extend their stay depending on hospital schedules.',
      },
      {
        question: 'Is parking available for families driving from outside Noida?',
        answer:
          'Yes, we offer free on-site parking with 24x7 CCTV surveillance at GT-20, Sector 117, Noida.',
      },
    ],
  },

  '/hotel-near-tivoli-lotus-court-noida': {
    path: '/hotel-near-tivoli-lotus-court-noida',
    title: 'Hotel Near Tivoli Lotus Court Noida | Wedding Guest Rooms',
    description:
      'Book wedding guest accommodation and group hotel rooms near Tivoli Lotus Court Noida at Sun Moon Suites, Sector 117. 30 AC rooms across 3 floors with parking.',
    canonical: `${BASE_SITE_URL}/hotel-near-tivoli-lotus-court-noida`,
    h1: 'Hotel Near Tivoli Lotus Court Noida – Wedding Guest & Group Accommodation',
    primaryKeyword: 'Hotel Near Tivoli Lotus Court Noida',
    secondaryKeywords: [
      'Hotels Near Tivoli Lotus Court',
      'Rooms Near Tivoli Lotus Court Noida',
      'Stay Near Tivoli Lotus Court Noida',
      'Wedding Guest Accommodation Noida',
      'Wedding Guest Rooms Noida',
      'Group Hotel Booking Noida',
      'Hotel for Wedding Guests Noida',
    ],
    badge: '2 Mins from Tivoli Lotus Court • 30 Rooms for Group Stays',
    intro:
      'Hosting a wedding, reception, ring ceremony, or family celebration in Central Noida? Situated at GT-20, Sector 117, Noida—just 2 minutes from Tivoli Lotus Court—Sun Moon Suites offers 30 air-conditioned rooms across three floors, making it an ideal venue for accommodating outstation wedding guests and family groups.',
    highlights: [
      '30 Rooms Across 3 Floors — Keep Your Entire Wedding Group Together',
      'Just 2–3 Minutes from Tivoli Lotus Court Banquet in Sector 117',
      'Dedicated Group Coordination, Lift Access & Free On-Site Parking',
    ],
    sections: [
      {
        h2: 'Seamless Wedding Guest Accommodation in Sector 117 Noida',
        h3: 'Keep Outstation Relatives & Friends Under One Roof',
        paragraphs: [
          'When families organize weddings or milestone celebrations at Tivoli Lotus Court or nearby banquet halls in Sector 117, Sector 116, and Sector 75, coordinating transport between distant hotels and the event venue can be stressful. Because Sun Moon Suites is located right in Sector 117, wedding guests can travel between their rooms and the banquet venue in just a couple of minutes.',
          'With 30 rooms spread across three elevator-connected floors—including Deluxe Rooms, Executive Suites, and multi-guest Family Rooms—hosts can comfortably allocate an entire floor or block of rooms for close relatives.',
        ],
        bullets: [
          'Well-lit rooms with full-length mirrors, wardrobe space, and spotless attached bathrooms for dressing up before events.',
          '100% power backup ensuring uninterrupted lighting, air conditioning, and hair/styling appliance usage.',
          '24x7 front desk reception to welcome guests returning from late-night wedding ceremonies.',
          'On-site ground-floor banquet/gathering space available for intimate pre-wedding functions or family meals.',
        ],
      },
      {
        h2: 'Group Hotel Booking Benefits at Sun Moon Suites',
        h3: 'Direct Block Tariffs & Dedicated Front Desk Support',
        paragraphs: [
          'Booking multiple rooms directly with our management team eliminates third-party OTA commissions and ensures smooth room allocation on arrival. Our front desk coordinates guest check-ins, luggage assistance, and parking for family cars and tourist vehicles.',
        ],
      },
    ],
    nearbyPlaces: [
      {
        name: 'Tivoli Lotus Court Banquet (Sector 117)',
        distance: 'Approx. 0.8 km',
        travelTime: '2–3 mins drive',
        purpose: 'Immediate proximity for wedding ceremonies, receptions, and family functions.',
      },
      {
        name: 'Sector 76 & Sector 51 Metro Stations',
        distance: '2.2 km – 3.5 km',
        travelTime: '5–8 mins drive',
        purpose: 'Easy arrival for wedding guests traveling from Delhi, Ghaziabad, and Greater Noida.',
      },
      {
        name: 'Spectrum Metro Mall (Sector 75)',
        distance: 'Approx. 2.5 km',
        travelTime: '5–6 mins drive',
        purpose: 'Last-minute wedding shopping, salons, gifting, and dining.',
      },
    ],
    faqs: [
      {
        question: 'How far is Sun Moon Suites from Tivoli Lotus Court in Noida?',
        answer:
          'Sun Moon Suites is located in the same sector (GT-20, Sector 117, Noida), just a 2 to 3 minute drive (approx. 800 meters) from Tivoli Lotus Court.',
      },
      {
        question: 'How many rooms can we book for a wedding group?',
        answer:
          'Our property has 30 air-conditioned rooms across 3 floors. You can book individual rooms, an entire floor, or full-property room blocks subject to date availability.',
      },
      {
        question: 'Can wedding guests check in or return late at night after the reception?',
        answer:
          'Yes, our reception desk and security operate 24x7 so guests attending late-night wedding functions can enter and rest comfortably at any hour.',
      },
    ],
  },

  '/hotel-near-sector-76-metro-noida': {
    path: '/hotel-near-sector-76-metro-noida',
    title: 'Hotel Near Sector 76 Metro Station & Spectrum Mall Noida',
    description:
      'Stay near Sector 76 Aqua Line Metro Station and Spectrum Metro Mall at Sun Moon Suites, Sector 117 Noida. Comfortable AC rooms with free Wi-Fi & parking.',
    canonical: `${BASE_SITE_URL}/hotel-near-sector-76-metro-noida`,
    h1: 'Hotel Near Sector 76 Metro Station & Spectrum Metro Mall Noida',
    primaryKeyword: 'Hotel Near Sector 76 Metro Station',
    secondaryKeywords: [
      'Hotel Near Sector 76 Metro Station Noida',
      'Hotels Near Sector 76 Metro Station',
      'Hotel Near Noida Sector 76 Metro',
      'Rooms Near Sector 76 Metro Station',
      'Hotel Near Spectrum Metro Mall Noida',
      'Hotels Near Spectrum Metro Mall',
      'Rooms Near Spectrum Metro Mall Noida',
    ],
    badge: '5 Mins from Sector 76 Metro & Spectrum Mall • Sector 117 Noida',
    intro:
      'For business travelers, corporate executives, and transit visitors arriving in Central Noida, staying close to the metro corridor saves valuable commute time. Located at GT-20, Sector 117, Noida, Sun Moon Suites is just a 5-minute drive from Sector 76 Metro Station (Aqua Line) and Spectrum Metro Mall in Sector 75.',
    highlights: [
      '5 Minutes from Sector 76 Aqua Line & 7 Minutes from Sector 51 Blue Line Metro',
      'High-Speed Free Fiber Wi-Fi & Dedicated In-Room Work Desks',
      'Quick Access to Spectrum Metro Mall, Corporate Hubs & Noida Expressway',
    ],
    sections: [
      {
        h2: 'Effortless Metro & Road Connectivity in Central Noida',
        h3: 'Close to Sector 76 Aqua Line, Sector 51 Blue Line & Spectrum Metro Mall',
        paragraphs: [
          'Travelers searching for a hotel near Sector 76 Metro Station Noida benefit from dual-line metro accessibility. Sector 76 Station connects directly along the Aqua Line toward Noida Sector 142, Knowledge Park, and Pari Chowk Expo Mart, while nearby Sector 51 Station provides seamless interchange to the Delhi Metro Blue Line toward Sector 62, Sector 18, and central New Delhi.',
          'Just 5 minutes away in Sector 75, Spectrum Metro Mall offers a major commercial, retail, and dining destination. Guests visiting offices or retail outlets at Spectrum Metro Mall can return to peaceful, sound-insulated boutique rooms at Sun Moon Suites in Sector 117.',
        ],
        bullets: [
          'Complimentary high-speed Wi-Fi and ergonomic work desks for remote work and video calls.',
          'Express check-in at 14:00, GST-compliant billing for corporate reimbursement, and 24x7 room service.',
          'Free on-site vehicle parking and easy cab availability at all hours.',
        ],
      },
    ],
    nearbyPlaces: [
      {
        name: 'Sector 76 Metro Station (Aqua Line)',
        distance: 'Approx. 2.2 km',
        travelTime: '5 mins drive',
        purpose: 'Direct Aqua Line metro access toward Greater Noida and Expo Mart.',
      },
      {
        name: 'Spectrum Metro Mall (Sector 75 Noida)',
        distance: 'Approx. 2.5 km',
        travelTime: '5–6 mins drive',
        purpose: 'Commercial offices, restaurants, shopping, and multiplex.',
      },
      {
        name: 'Sector 51 / Sector 52 Metro Interchange',
        distance: 'Approx. 3.5 km',
        travelTime: '7–8 mins drive',
        purpose: 'Blue Line metro connection to Delhi NCR and Noida Electronic City.',
      },
    ],
    faqs: [
      {
        question: 'How far is Sun Moon Suites from Sector 76 Metro Station in Noida?',
        answer:
          'Sun Moon Suites at GT-20, Sector 117, Noida is approximately 2.2 km (about a 5-minute drive or e-rickshaw ride) from Sector 76 Metro Station.',
      },
      {
        question: 'Do you provide GST invoices for corporate and business travelers?',
        answer:
          'Yes, Sun Moon Suites provides official GST-compliant tax invoices for corporate bookings and business travel reimbursements.',
      },
    ],
  },

  '/corporate-hotel-in-noida': {
    path: '/corporate-hotel-in-noida',
    title: 'Corporate & Business Hotel in Noida with GST Billing | Sun Moon Suites',
    description:
      'Book corporate hotel rooms in Sector 117 Noida at Sun Moon Suites. Free high-speed Wi-Fi, 100% power backup, ergonomic work desks, EP/CP/MAP/AP meal plans & GST tax invoices.',
    canonical: `${BASE_SITE_URL}/corporate-hotel-in-noida`,
    h1: 'Corporate & Business Hotel in Noida – Sun Moon Suites Sector 117',
    primaryKeyword: 'Corporate Hotel in Noida',
    secondaryKeywords: [
      'Business Hotel in Noida',
      'Hotel with GST Invoice in Noida',
      'Corporate Stay in Sector 117 Noida',
      'Long Stay Hotel in Noida',
      'Hotel Near Sector 62 Noida',
      'Hotel Near Sector 126 Noida Expressway',
      'Hotel Near Sector 142 Noida',
    ],
    badge: 'Corporate Stays • Official GST Tax Invoice • Sector 117 Noida',
    intro:
      'Designed for visiting executives, project teams, consultants, and corporate travelers working across Noida and Delhi NCR. Sun Moon Suites at GT-20, Sector 117, Noida delivers quiet work-ready rooms, high-speed fiber Wi-Fi, 100% DG power backup, flexible meal plans (EP/CP/MAP/AP), and official GST-compliant billing.',
    highlights: [
      '100% GST Tax Invoice Ready for Company Reimbursements',
      'Ergonomic Work Desk, Dual-Band Fiber Wi-Fi & 100% Power Backup',
      'Instant Prepaid Online Discount & Direct Zero-Commission Billing',
    ],
    sections: [
      {
        h2: 'Built for Productive Business Travel & Extended Corporate Stays',
        h3: 'Reliable Internet, Quiet Rooms & Flexible Meal Plans',
        paragraphs: [
          'Corporate travelers need consistency—fast check-in, uninterrupted Wi-Fi for video meetings, clean linen, and proper GST invoices without chasing customer support. At Sun Moon Suites in Sector 117, every room is equipped with an ergonomic study/work desk, high-speed wireless internet, climate-controlled air conditioning, and an electric tea/coffee maker.',
          'Depending on your stay dates, business guests can select Room Only (EP), Breakfast Included (CP), Half Board Breakfast + Dinner (MAP), or Full Board All Meals (AP) directly on our booking engine with transparent live tariffs.',
        ],
        bullets: [
          'Official B2B / GST tax invoice provided cleanly at checkout.',
          '100% automatic diesel generator backup so laptops, AC, and elevators stay live 24x7.',
          '5 minutes from Sector 76 Aqua Line Metro and 7 minutes from Sector 51 Blue Line interchange.',
          'Special multi-room and long-stay corporate tariff support via +91 8586868442.',
        ],
      },
      {
        h2: 'Seamless Access to Noida IT Parks & Commercial Hubs',
        h3: 'Connected to Sector 62, Sector 126, Sector 135, Sector 142 & Spectrum Mall',
        paragraphs: [
          'Staying in Central Noida at Sector 117 keeps your daily commute balanced across both ends of the city. Reach commercial offices at Spectrum Metro Mall (Sector 75) in 5 minutes, Sector 62 / Sector 63 corporate hubs in 12–15 minutes, and Noida Expressway IT corridors (Sectors 126, 132, 135, 142) swiftly by cab or Aqua Line Metro.',
        ],
      },
    ],
    nearbyPlaces: [
      {
        name: 'Spectrum Metro Mall Commercial Hub (Sector 75)',
        distance: 'Approx. 2.5 km',
        travelTime: '5–6 mins drive',
        purpose: 'Corporate offices, coworking centers, cafés, and business dining.',
      },
      {
        name: 'Sector 76 Aqua Line & Sector 51 Blue Line Metro',
        distance: '2.2 km – 3.5 km',
        travelTime: '5–8 mins drive',
        purpose: 'Direct metro commute to Sector 62, Sector 142, Greater Noida & New Delhi.',
      },
      {
        name: 'Noida Expressway IT Corridors (Sectors 126–142)',
        distance: '10–14 km',
        travelTime: '18–22 mins drive',
        purpose: 'Easy road & metro access for consulting teams and corporate visitors.',
      },
    ],
    faqs: [
      {
        question: 'Does Sun Moon Suites provide GST invoices with company GSTIN for corporate stays?',
        answer:
          'Yes, you can enter your Company Name and 15-digit GSTIN right during online checkout or at reception to receive an official GST-compliant tax invoice.',
      },
      {
        question: 'Is Wi-Fi and power backup reliable for remote work and video calls?',
        answer:
          'Yes, Sun Moon Suites provides complimentary high-speed dual-band Wi-Fi across all 30 rooms along with 100% DG power backup.',
      },
      {
        question: 'Are corporate long-stay or multi-room team bookings available?',
        answer:
          'Yes, corporate teams and long-stay guests can book directly on our website or contact our reservations desk at +91 8586868442 for customized multi-room arrangements.',
      },
    ],
  },

  '/hotel-near-india-expo-mart-greater-noida': {
    path: '/hotel-near-india-expo-mart-greater-noida',
    title: 'Hotel Near India Expo Mart Greater Noida | Direct Aqua Line Stay',
    description:
      'Attending exhibitions at India Expo Centre & Mart Greater Noida? Stay in peaceful Sector 117 Noida at Sun Moon Suites — 5 mins from Sector 76 Aqua Line Metro & affordable direct tariffs.',
    canonical: `${BASE_SITE_URL}/hotel-near-india-expo-mart-greater-noida`,
    h1: 'Hotel Near India Expo Mart Greater Noida – Sun Moon Suites Sector 117',
    primaryKeyword: 'Hotel Near India Expo Mart Greater Noida',
    secondaryKeywords: [
      'Hotels Near India Expo Centre and Mart',
      'Stay Near Expo Mart Greater Noida',
      'Hotel Near Knowledge Park 2 Metro',
      'Auto Expo Hotel Stay Noida',
      'Exhibition Hotel Stay in Noida',
      'Hotel Near Noida Expressway',
    ],
    badge: 'Direct Aqua Line Metro Link to Expo Mart • Sector 117 Noida',
    intro:
      'During major trade fairs, exhibitions, and conferences at India Expo Centre & Mart (Knowledge Park II, Greater Noida), hotels right outside the venue often surge sharply in price. Sun Moon Suites at GT-20, Sector 117, Noida gives exhibitors and visitors a calm, upscale 30-room stay just 5 minutes from Sector 76 Aqua Line Metro with direct rail access straight to Expo Mart.',
    highlights: [
      'Direct Aqua Line Metro Route from Sector 76 to Knowledge Park II (Expo Mart)',
      'Fair Direct Tariffs Without Exhibition Price Spikes + Prepaid Online Savings',
      '30 Rooms with Work Desks, GST Billing, Free Parking & 24x7 Reception',
    ],
    sections: [
      {
        h2: 'Smart Exhibition & Trade Fair Stay in Central Noida',
        h3: 'Avoid Traffic & Surge Pricing with Direct Aqua Line Metro Access',
        paragraphs: [
          'Sector 76 Metro Station on the Noida-Greater Noida Aqua Line is just 2.2 km (5 minutes) from Sun Moon Suites. Exhibitors, speakers, and delegates can board the Aqua Line directly to Knowledge Park II Metro Station—right beside India Expo Centre & Mart—skipping road congestion and parking queues.',
          'At the end of a long exhibition day, return to Central Noida where Spectrum Metro Mall, restaurants, pharmacies, and Delhi Blue Line Metro connectivity are all within 5 to 7 minutes of your hotel.',
        ],
        bullets: [
          'Comfortable Standard, Deluxe, Super Deluxe & Suite rooms for solo visitors or exhibitor teams.',
          'Complimentary high-speed Wi-Fi and 100% power backup for preparing evening presentations.',
          'Free CCTV-monitored on-site parking if arriving by personal or commercial car.',
          'Official GST tax invoices for trade fair and corporate travel expense claims.',
        ],
      },
    ],
    nearbyPlaces: [
      {
        name: 'Sector 76 Metro Station (Aqua Line to Expo Mart)',
        distance: 'Approx. 2.2 km',
        travelTime: '5 mins drive',
        purpose: 'Direct Aqua Line train toward Knowledge Park II / India Expo Mart.',
      },
      {
        name: 'India Expo Centre & Mart, Greater Noida',
        distance: 'Direct Aqua Line / Expressway link',
        travelTime: '25–30 mins transit',
        purpose: 'Major exhibitions, trade expos, conferences, and B2B conventions.',
      },
      {
        name: 'Spectrum Metro Mall (Sector 75 Noida)',
        distance: 'Approx. 2.5 km',
        travelTime: '5–6 mins drive',
        purpose: 'Evening dining, coffee shops, supermarkets, and ATMs.',
      },
    ],
    faqs: [
      {
        question: 'How do exhibitors travel from Sun Moon Suites to India Expo Mart Greater Noida?',
        answer:
          'You can take a 5-minute cab or e-rickshaw to Sector 76 Metro Station and travel directly on the Aqua Line to Knowledge Park II Metro Station right at India Expo Mart, or drive smoothly via the Noida-Greater Noida Expressway.',
      },
      {
        question: 'Can we book multiple rooms for an exhibitor team with GST billing?',
        answer:
          'Yes, our 30-room boutique property accommodates individual delegates and multi-room exhibitor teams with official GST tax invoices.',
      },
    ],
  },

  '/banquet-hall-in-sector-117-noida': {
    path: '/banquet-hall-in-sector-117-noida',
    title: 'Banquet Hall & Group Stay in Sector 117 Noida | Sun Moon Suites',
    description:
      'Host birthday parties, kitty parties, ring ceremonies & corporate meetings for up to 50 guests at Sun Moon Suites Ground Floor Banquet Hall in Sector 117 Noida with 30 rooms above.',
    canonical: `${BASE_SITE_URL}/banquet-hall-in-sector-117-noida`,
    h1: 'Banquet Hall & Group Stay in Sector 117 Noida – Sun Moon Suites',
    primaryKeyword: 'Banquet Hall in Sector 117 Noida',
    secondaryKeywords: [
      'Small Banquet Hall in Noida',
      'Birthday Party Venue in Sector 117 Noida',
      'Kitty Party Hall in Noida',
      'Corporate Meeting Hall in Noida',
      'Banquet with Rooms in Noida',
      'Roka & Ring Ceremony Venue Noida',
    ],
    badge: 'Up to 50 Guests • Ground Floor Banquet + 30 AC Rooms',
    intro:
      'Planning an intimate birthday celebration, kitty party, roka ceremony, family get-together, or corporate training workshop in Central Noida? Sun Moon Suites at GT-20, Sector 117, Noida combines a well-appointed Ground Floor Banquet Hall (for up to 50 guests) with 30 air-conditioned rooms upstairs connected by elevator.',
    highlights: [
      'Elegant Ground Floor Banquet Space for Up to 50 Guests',
      '30 AC Rooms Across 3 Lift-Connected Floors for Outstation Guests',
      '100% Power Backup, Tailored Catering Support & Free On-Site Parking',
    ],
    sections: [
      {
        h2: 'Intimate Celebrations & Corporate Meetings Under One Roof',
        h3: 'Ideal for Kitty Parties, Birthdays, Family Functions & Conferences',
        paragraphs: [
          'Large convention lawns are often oversized and expensive for gatherings of 20 to 50 people. Our ground-floor banquet hall at Sun Moon Suites in Sector 117 Noida is purposefully proportioned for warm, private events where guests enjoy attentive hospitality, comfortable seating, climate-controlled ambiance, and tailored catering options.',
          'For outstation relatives or out-of-town corporate attendees, having 30 boutique rooms directly above the banquet venue eliminates all late-night travel hassle.',
        ],
        bullets: [
          'Ground-floor step-free entry plus passenger lift access to all 3 guest room floors.',
          'Tailored menu and catering coordination for birthdays, kitty parties, and workshops.',
          'Uninterrupted 100% diesel generator power backup for lighting, audio, and air conditioning.',
          'Dedicated on-site guest parking and 24x7 front desk coordination.',
        ],
      },
    ],
    nearbyPlaces: [
      {
        name: 'Tivoli Lotus Court Banquet (Sector 117)',
        distance: 'Approx. 0.8 km',
        travelTime: '2–3 mins drive',
        purpose: 'Nearby grand wedding venue for guests staying at Sun Moon Suites.',
      },
      {
        name: 'Sector 76 Metro Station (Aqua Line)',
        distance: 'Approx. 2.2 km',
        travelTime: '5 mins drive',
        purpose: 'Convenient transit for invited guests arriving across Noida & NCR.',
      },
      {
        name: 'Spectrum Metro Mall (Sector 75)',
        distance: 'Approx. 2.5 km',
        travelTime: '5–6 mins drive',
        purpose: 'Nearby gifting, salons, and Central Noida landmark.',
      },
    ],
    faqs: [
      {
        question: 'What is the guest capacity of the Sun Moon Suites Banquet Hall in Sector 117 Noida?',
        answer:
          'Our ground floor banquet hall comfortably hosts intimate gatherings, birthday parties, kitty parties, family ceremonies, and corporate meetings for up to 50 guests.',
      },
      {
        question: 'Can we book both the banquet hall and guest rooms together?',
        answer:
          'Yes, you can combine our ground-floor banquet hall with rooms across our 30-room property for outstation relatives or corporate attendees.',
      },
    ],
  },
};

export function applyRouteSeoToDocument(pathname: string): void {
  if (typeof document === 'undefined') return;
  const normalized = pathname === '/' ? '/' : pathname.replace(/\/+$/, '').toLowerCase();

  // Dynamic article pages (/insights/:slug) manage their own title, description, and canonical tag
  if (normalized.startsWith('/insights/') && normalized !== '/insights') {
    return;
  }

  const landing = DEDICATED_LANDING_PAGES[normalized];
  const routeMeta = ROUTE_SEO_META[normalized] || ROUTE_SEO_META['/'];
  const meta = landing
    ? {
        title: landing.title,
        description: landing.description,
        ogTitle: landing.title,
        ogDescription: landing.description,
        twitterTitle: landing.title,
        twitterDescription: landing.description,
        canonical: landing.canonical,
      }
    : {
        title: routeMeta.title,
        description: routeMeta.description,
        ogTitle: routeMeta.ogTitle || routeMeta.title,
        ogDescription: routeMeta.ogDescription || routeMeta.description,
        twitterTitle: routeMeta.twitterTitle || routeMeta.ogTitle || routeMeta.title,
        twitterDescription: routeMeta.twitterDescription || routeMeta.ogDescription || routeMeta.description,
        canonical: routeMeta.canonical,
      };

  document.title = meta.title;

  const setMetaContent = (selector: string, content: string) => {
    const el = document.querySelector(selector);
    if (el) el.setAttribute('content', content);
  };

  setMetaContent('meta[name="description"]', meta.description);
  setMetaContent('meta[property="og:title"]', meta.ogTitle);
  setMetaContent('meta[property="og:description"]', meta.ogDescription);
  setMetaContent('meta[property="og:url"]', meta.canonical);
  setMetaContent('meta[name="twitter:title"]', meta.twitterTitle);
  setMetaContent('meta[name="twitter:description"]', meta.twitterDescription);

  const canonicalEl = document.querySelector('link[rel="canonical"]');
  if (canonicalEl) {
    canonicalEl.setAttribute('href', meta.canonical);
  }

  // Dynamic per-route WebPage & BreadcrumbList JSON-LD for search crawlers
  const routeSchemaId = 'sunmoon-route-jsonld';
  let routeScript = document.getElementById(routeSchemaId) as HTMLScriptElement | null;
  if (!routeScript) {
    routeScript = document.createElement('script');
    routeScript.id = routeSchemaId;
    routeScript.type = 'application/ld+json';
    document.head.appendChild(routeScript);
  }

  const routeBreadcrumbItems =
    normalized === '/'
      ? [
          {
            '@type': 'ListItem',
            position: 1,
            name: 'Sun Moon Suites Home',
            item: `${BASE_SITE_URL}/`,
          },
        ]
      : [
          {
            '@type': 'ListItem',
            position: 1,
            name: 'Sun Moon Suites Home',
            item: `${BASE_SITE_URL}/`,
          },
          {
            '@type': 'ListItem',
            position: 2,
            name: landing?.primaryKeyword || routeMeta.primaryKeyword || meta.title,
            item: meta.canonical,
          },
        ];

  routeScript.textContent = JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebPage',
        '@id': `${meta.canonical}#webpage`,
        url: meta.canonical,
        name: meta.title,
        description: meta.description,
        isPartOf: { '@id': `${BASE_SITE_URL}/#website` },
        about: { '@id': `${BASE_SITE_URL}/#hotel` },
        inLanguage: 'en-IN',
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: routeBreadcrumbItems,
      },
    ],
  }).replace(/</g, '\\u003c');
}

export interface DynamicRoomSchemaItem {
  name: string;
  description?: string;
  standardPrice: number;
  discountedPrice: number;
  prepaidDiscountPercent: number;
  isPrepaidActive: boolean;
  availableCount?: number;
}

/**
 * Dynamically injects/updates live room tariffs & Prepaid Online Discount offers
 * into Schema.org JSON-LD for Google, Search Engines, and AI search crawlers.
 */
export function syncDynamicRoomOffersSchema(rooms: DynamicRoomSchemaItem[]): void {
  if (typeof document === 'undefined' || !Array.isArray(rooms) || rooms.length === 0) return;

  const validRooms = rooms.filter((r) => r.discountedPrice > 0 || r.standardPrice > 0);
  if (validRooms.length === 0) return;

  const prices = validRooms.map((r) => (r.discountedPrice > 0 ? r.discountedPrice : r.standardPrice));
  const minPrice = Math.min(...prices);
  const maxPrice = Math.max(...prices);
  const priceRange =
    minPrice === maxPrice
      ? `INR ${minPrice}`
      : `INR ${minPrice} - INR ${maxPrice}`;

  const schemaPayload = {
    '@context': 'https://schema.org',
    '@type': ['Hotel', 'LodgingBusiness'],
    '@id': `${BASE_SITE_URL}/#hotel`,
    name: 'Sun Moon Suites',
    url: `${BASE_SITE_URL}/`,
    telephone: '+918586868442',
    numberOfRooms: 30,
    checkinTime: '14:00',
    checkoutTime: '11:00',
    currenciesAccepted: 'INR',
    paymentAccepted: 'Cash, Credit Card, Debit Card, UPI, NetBanking, Razorpay',
    address: {
      '@type': 'PostalAddress',
      streetAddress: 'GT-20, Sector 117',
      addressLocality: 'Noida',
      addressRegion: 'Uttar Pradesh',
      postalCode: '201316',
      addressCountry: 'IN',
    },
    geo: {
      '@type': 'GeoCoordinates',
      latitude: 28.5724,
      longitude: 77.3892,
    },
    priceRange,
    makesOffer: validRooms.map((room) => {
      const effectivePrice = room.discountedPrice > 0 ? room.discountedPrice : room.standardPrice;
      const hasDiscount = room.isPrepaidActive && room.standardPrice > effectivePrice && room.prepaidDiscountPercent > 0;
      const mealPlansSummary = 'Flexible Room Only (EP), Breakfast Included (CP), Half Board (MAP) & All Meals (AP) plans available based on stay dates.';
      return {
        '@type': 'Offer',
        name: hasDiscount
          ? `${room.name} (${room.prepaidDiscountPercent}% Off Prepaid Online)`
          : `${room.name} Direct Tariff`,
        description: hasDiscount
          ? `Book ${room.name} online via Razorpay to save ${room.prepaidDiscountPercent}% off the standard live rate of INR ${room.standardPrice}/night. ${mealPlansSummary}`
          : `${room.description || `Direct hotel room booking for ${room.name} at Sun Moon Suites Noida.`} ${mealPlansSummary}`,
        price: String(effectivePrice),
        priceCurrency: 'INR',
        availability:
          room.availableCount === 0
            ? 'https://schema.org/OutOfStock'
            : 'https://schema.org/InStock',
        url: `${BASE_SITE_URL}/rooms`,
        ...(hasDiscount
          ? {
              priceSpecification: [
                {
                  '@type': 'UnitPriceSpecification',
                  price: String(effectivePrice),
                  priceCurrency: 'INR',
                  priceType: 'https://schema.org/SalePrice',
                  unitText: 'NIGHT',
                },
                {
                  '@type': 'UnitPriceSpecification',
                  price: String(room.standardPrice),
                  priceCurrency: 'INR',
                  priceType: 'https://schema.org/ListPrice',
                  unitText: 'NIGHT',
                },
              ],
            }
          : {}),
        itemOffered: {
          '@type': 'HotelRoom',
          name: room.name,
          ...(room.description ? { description: room.description } : {}),
        },
      };
    }),
  };

  const scriptId = 'sunmoon-live-offers-jsonld';
  let scriptEl = document.getElementById(scriptId) as HTMLScriptElement | null;
  if (!scriptEl) {
    scriptEl = document.createElement('script');
    scriptEl.id = scriptId;
    scriptEl.type = 'application/ld+json';
    document.head.appendChild(scriptEl);
  }
  scriptEl.textContent = JSON.stringify(schemaPayload).replace(/</g, '\\u003c');
}

