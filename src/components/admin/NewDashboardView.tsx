import React, { useEffect, useState, useMemo } from 'react';
import { Hotel, StaffUser, Booking, Room, DashboardStats } from '../../types';
import { getDashboardStats } from '../../services/reportsService';
import { getBookings } from '../../services/bookingService';
import { getRooms } from '../../services/roomsService';
import { formatINR, formatDate, getTodayLocalDateStr } from '../../lib/utils';
import { LoadingSpinner } from '../common/LoadingSpinner';
import {
  Sparkles,
  LayoutDashboard,
  ConciergeBell,
  CalendarDays,
  Grid3X3,
  BedDouble,
  Users,
  LogIn,
  LogOut,
  IndianRupee,
  Clock,
  RefreshCw,
  PlusCircle,
  CheckCircle2,
  AlertTriangle,
  Search,
  Filter,
  ArrowUpRight,
  TrendingUp,
  ShieldAlert,
  Layers,
  Phone,
  Calendar,
  ChevronRight,
  Wrench,
  Brush,
} from 'lucide-react';

interface NewDashboardViewProps {
  hotel: Hotel | null;
  currentUser?: StaffUser | null;
  onNavigateTab: (tab: any) => void;
  onOpenNewBooking: () => void;
}

export const NewDashboardView: React.FC<NewDashboardViewProps> = ({
  hotel,
  currentUser,
  onNavigateTab,
  onOpenNewBooking,
}) => {
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [selectedFloorFilter, setSelectedFloorFilter] = useState<'all' | 1 | 2 | 3>('all');
  const [selectedRoomStatusFilter, setSelectedRoomStatusFilter] = useState<string>('all');
  const [activityTab, setActivityTab] = useState<'arrivals' | 'departures' | 'recent'>('arrivals');
  const [searchQuery, setSearchQuery] = useState('');

  const todayStr = getTodayLocalDateStr();

  const loadData = async (silent = false) => {
    if (!hotel?.id) return;
    if (!silent) setIsLoading(true);
    else setIsRefreshing(true);

    try {
      const [statsData, bookingsData, roomsData] = await Promise.all([
        getDashboardStats(hotel.id),
        getBookings(hotel.id),
        getRooms(hotel.id),
      ]);

      setStats(statsData);
      setBookings(bookingsData);
      setRooms(roomsData);
    } catch (err) {
      console.error('Error loading New Dashboard data:', err);
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [hotel?.id]);

  // Real-time calculations
  const totalRoomsCount = rooms.length || 30;
  const occupiedCount = rooms.filter((r) => r.status === 'Occupied').length;
  const availableCount = rooms.filter((r) => r.status === 'Available').length;
  const cleaningCount = rooms.filter((r) => r.status === 'Cleaning').length;
  const maintenanceCount = rooms.filter((r) => r.status === 'Maintenance' || r.status === 'Out of Order').length;

  const occupancyRate = totalRoomsCount > 0 ? Math.round((occupiedCount / totalRoomsCount) * 100) : 0;

  // Filtered rooms
  const filteredRooms = useMemo(() => {
    return rooms.filter((r) => {
      const matchesFloor = selectedFloorFilter === 'all' || r.floor === selectedFloorFilter;
      const matchesStatus =
        selectedRoomStatusFilter === 'all' ||
        (selectedRoomStatusFilter === 'available' && r.status === 'Available') ||
        (selectedRoomStatusFilter === 'occupied' && r.status === 'Occupied') ||
        (selectedRoomStatusFilter === 'cleaning' && r.status === 'Cleaning') ||
        (selectedRoomStatusFilter === 'maintenance' &&
          (r.status === 'Maintenance' || r.status === 'Out of Order'));
      return matchesFloor && matchesStatus;
    });
  }, [rooms, selectedFloorFilter, selectedRoomStatusFilter]);

  // Map room ID to active in-house booking
  const roomBookingMap = useMemo(() => {
    const map = new Map<string, Booking>();
    bookings.forEach((b) => {
      if (b.status === 'Checked-In' && b.booking_rooms) {
        b.booking_rooms.forEach((br) => {
          if (br.room_id) {
            map.set(br.room_id, b);
          }
        });
      }
    });
    return map;
  }, [bookings]);

  // Today's arrivals and departures
  const todayArrivals = useMemo(() => {
    return bookings.filter(
      (b) =>
        b.check_in_date === todayStr &&
        (b.status === 'Confirmed' || b.status === 'Pending')
    );
  }, [bookings, todayStr]);

  const todayDepartures = useMemo(() => {
    return bookings.filter(
      (b) => b.check_out_date === todayStr && b.status === 'Checked-In'
    );
  }, [bookings, todayStr]);

  const recentBookings = useMemo(() => {
    return bookings.slice(0, 10);
  }, [bookings]);

  const displayedList = useMemo(() => {
    let list: Booking[] = [];
    if (activityTab === 'arrivals') list = todayArrivals;
    else if (activityTab === 'departures') list = todayDepartures;
    else list = recentBookings;

    if (!searchQuery.trim()) return list;

    const query = searchQuery.toLowerCase().trim();
    return list.filter(
      (b) =>
        b.guest_name?.toLowerCase().includes(query) ||
        b.booking_reference?.toLowerCase().includes(query) ||
        b.guest_phone?.includes(query) ||
        b.booking_rooms?.some((br) => br.room?.room_number?.includes(query))
    );
  }, [activityTab, todayArrivals, todayDepartures, recentBookings, searchQuery]);

  if (isLoading) {
    return (
      <div className="py-20 flex flex-col items-center justify-center">
        <LoadingSpinner message="Opening New Dashboard Workspace..." />
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-12 animate-fade-in">
      {/* 1. Header Banner */}
      <div className="relative overflow-hidden rounded-2xl bg-gradient-to-r from-stone-900 via-stone-800 to-amber-950 p-6 sm:p-8 text-white shadow-xl border border-amber-900/40">
        <div className="absolute top-0 right-0 -mt-8 -mr-8 w-64 h-64 rounded-full bg-amber-500/10 blur-3xl pointer-events-none" />

        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold tracking-wide uppercase bg-amber-500/20 text-amber-300 border border-amber-400/30">
                <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                New Dashboard • Active
              </span>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                30-Room Live Sync
              </span>
            </div>

            <h1 className="text-2xl sm:text-3xl font-serif font-bold tracking-tight text-white">
              {hotel?.name || 'Sun Moon Suites'}
            </h1>
            <p className="text-stone-300 text-xs sm:text-sm max-w-2xl leading-relaxed">
              Step-by-step custom operations workspace. Purana dashboard bilkul safe hai aur yahan hum aapke naye features step by step add karte chalenge.
            </p>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap shrink-0">
            <button
              type="button"
              onClick={() => loadData(true)}
              disabled={isRefreshing}
              className="px-3.5 py-2 rounded-xl bg-stone-800/90 hover:bg-stone-700 text-stone-200 border border-stone-700 text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer shadow-xs active:scale-95"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-amber-400' : ''}`} />
              <span>{isRefreshing ? 'Refreshing...' : 'Refresh Data'}</span>
            </button>

            <button
              type="button"
              onClick={onOpenNewBooking}
              className="px-4 py-2 rounded-xl bg-gradient-to-r from-amber-600 to-amber-700 hover:from-amber-500 hover:to-amber-600 text-white text-xs font-bold flex items-center gap-2 transition-all shadow-md active:scale-95 cursor-pointer"
            >
              <PlusCircle className="w-4 h-4" />
              <span>+ New Reservation</span>
            </button>
          </div>
        </div>
      </div>

      {/* 2. Top Operational KPI Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 sm:gap-4">
        {/* Card 1: Occupancy Rate */}
        <div className="p-4 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 shadow-2xs space-y-2">
          <div className="flex items-center justify-between text-stone-500 dark:text-stone-400">
            <span className="text-[11px] font-bold uppercase tracking-wider">Occupancy</span>
            <TrendingUp className="w-4 h-4 text-amber-600" />
          </div>
          <div className="flex items-baseline gap-1.5">
            <span className="text-2xl font-bold font-serif text-stone-900 dark:text-stone-100">
              {occupancyRate}%
            </span>
            <span className="text-[11px] text-stone-500">
              ({occupiedCount}/{totalRoomsCount})
            </span>
          </div>
          <div className="w-full bg-stone-100 dark:bg-stone-800 rounded-full h-1.5 overflow-hidden">
            <div
              className="bg-amber-600 h-1.5 rounded-full transition-all duration-500"
              style={{ width: `${Math.min(100, occupancyRate)}%` }}
            />
          </div>
        </div>

        {/* Card 2: Today Arrivals */}
        <div
          onClick={() => onNavigateTab('frontdesk')}
          className="p-4 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 shadow-2xs space-y-2 cursor-pointer hover:border-amber-400 transition-colors group"
        >
          <div className="flex items-center justify-between text-stone-500 dark:text-stone-400">
            <span className="text-[11px] font-bold uppercase tracking-wider">Arrivals Today</span>
            <LogIn className="w-4 h-4 text-emerald-600 group-hover:translate-x-0.5 transition-transform" />
          </div>
          <div className="flex items-baseline justify-between">
            <span className="text-2xl font-bold font-serif text-stone-900 dark:text-stone-100">
              {todayArrivals.length}
            </span>
            <span className="text-[10px] text-emerald-600 font-semibold flex items-center gap-0.5">
              Check-ins <ArrowUpRight className="w-3 h-3" />
            </span>
          </div>
          <p className="text-[10px] text-stone-400 truncate">Scheduled for today</p>
        </div>

        {/* Card 3: Today Departures */}
        <div
          onClick={() => onNavigateTab('frontdesk')}
          className="p-4 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 shadow-2xs space-y-2 cursor-pointer hover:border-amber-400 transition-colors group"
        >
          <div className="flex items-center justify-between text-stone-500 dark:text-stone-400">
            <span className="text-[11px] font-bold uppercase tracking-wider">Departures Today</span>
            <LogOut className="w-4 h-4 text-rose-500 group-hover:translate-x-0.5 transition-transform" />
          </div>
          <div className="flex items-baseline justify-between">
            <span className="text-2xl font-bold font-serif text-stone-900 dark:text-stone-100">
              {todayDepartures.length}
            </span>
            <span className="text-[10px] text-rose-600 font-semibold flex items-center gap-0.5">
              Check-outs <ArrowUpRight className="w-3 h-3" />
            </span>
          </div>
          <p className="text-[10px] text-stone-400 truncate">Due out today</p>
        </div>

        {/* Card 4: In-House Guests */}
        <div className="p-4 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 shadow-2xs space-y-2">
          <div className="flex items-center justify-between text-stone-500 dark:text-stone-400">
            <span className="text-[11px] font-bold uppercase tracking-wider">In-House Guests</span>
            <Users className="w-4 h-4 text-blue-600" />
          </div>
          <div className="flex items-baseline justify-between">
            <span className="text-2xl font-bold font-serif text-stone-900 dark:text-stone-100">
              {stats?.currentGuestsCount || 0}
            </span>
            <span className="text-[10px] text-stone-500">Staying now</span>
          </div>
          <p className="text-[10px] text-stone-400 truncate">Across {occupiedCount} rooms</p>
        </div>

        {/* Card 5: Available Rooms */}
        <div
          onClick={() => onNavigateTab('rooms')}
          className="p-4 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 shadow-2xs space-y-2 cursor-pointer hover:border-emerald-400 transition-colors group"
        >
          <div className="flex items-center justify-between text-stone-500 dark:text-stone-400">
            <span className="text-[11px] font-bold uppercase tracking-wider">Available Rooms</span>
            <BedDouble className="w-4 h-4 text-emerald-600 group-hover:scale-110 transition-transform" />
          </div>
          <div className="flex items-baseline justify-between">
            <span className="text-2xl font-bold font-serif text-emerald-600 dark:text-emerald-400">
              {availableCount}
            </span>
            <span className="text-[10px] text-emerald-600 font-semibold">Ready</span>
          </div>
          <p className="text-[10px] text-stone-400 truncate">Clean &amp; Vacant</p>
        </div>

        {/* Card 6: Today's Revenue */}
        <div
          onClick={() => onNavigateTab('payments')}
          className="p-4 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-800 shadow-2xs space-y-2 cursor-pointer hover:border-amber-400 transition-colors group"
        >
          <div className="flex items-center justify-between text-stone-500 dark:text-stone-400">
            <span className="text-[11px] font-bold uppercase tracking-wider">Today Collection</span>
            <IndianRupee className="w-4 h-4 text-amber-700 dark:text-amber-400" />
          </div>
          <div className="flex items-baseline justify-between">
            <span className="text-xl sm:text-2xl font-bold font-serif text-stone-900 dark:text-stone-100">
              {formatINR(stats?.todayRevenue || 0)}
            </span>
          </div>
          <p className="text-[10px] text-stone-400 truncate">Payments captured</p>
        </div>
      </div>

      {/* 3. Interactive 30-Room Live Floor Grid */}
      <div className="bg-white dark:bg-stone-900 rounded-2xl border border-stone-200 dark:border-stone-800 p-5 sm:p-6 shadow-xs space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-stone-100 dark:border-stone-800">
          <div>
            <h2 className="text-base font-serif font-bold text-stone-900 dark:text-stone-100 flex items-center gap-2">
              <Grid3X3 className="w-4 h-4 text-amber-700" />
              Live 30-Room Floor Grid
            </h2>
            <p className="text-xs text-stone-500 dark:text-stone-400">
              Instant snapshot of 30 rooms across 3 floors (101-110, 201-210, 301-310).
            </p>
          </div>

          {/* Floor & Status Filter Tabs */}
          <div className="flex items-center gap-2 flex-wrap">
            {/* Floor Filter */}
            <div className="inline-flex rounded-lg bg-stone-100 dark:bg-stone-800 p-1 text-xs">
              {(
                [
                  { id: 'all', label: 'All Floors' },
                  { id: 1, label: 'Floor 1 (101-110)' },
                  { id: 2, label: 'Floor 2 (201-210)' },
                  { id: 3, label: 'Floor 3 (301-310)' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setSelectedFloorFilter(f.id)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                    selectedFloorFilter === f.id
                      ? 'bg-white dark:bg-stone-700 text-stone-900 dark:text-white shadow-2xs font-semibold'
                      : 'text-stone-600 dark:text-stone-300 hover:text-stone-900'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {/* Status Quick Legend / Filter */}
            <div className="inline-flex rounded-lg bg-stone-100 dark:bg-stone-800 p-1 text-xs">
              {(
                [
                  { id: 'all', label: `All (${rooms.length})` },
                  { id: 'available', label: `Avail (${availableCount})`, color: 'text-emerald-600' },
                  { id: 'occupied', label: `Occupied (${occupiedCount})`, color: 'text-blue-600' },
                  { id: 'cleaning', label: `Cleaning (${cleaningCount})`, color: 'text-amber-600' },
                  { id: 'maintenance', label: `Maint (${maintenanceCount})`, color: 'text-rose-600' },
                ] as const
              ).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSelectedRoomStatusFilter(s.id)}
                  className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                    selectedRoomStatusFilter === s.id
                      ? 'bg-white dark:bg-stone-700 text-stone-900 dark:text-white shadow-2xs font-bold'
                      : 'text-stone-600 dark:text-stone-400 hover:text-stone-900'
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* 30-Room Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-10 gap-2.5">
          {filteredRooms.map((room) => {
            const activeBooking = roomBookingMap.get(room.id);
            const isAvailable = room.status === 'Available';
            const isOccupied = room.status === 'Occupied';
            const isCleaning = room.status === 'Cleaning';
            const isMaintenance = room.status === 'Maintenance' || room.status === 'Out of Order';

            return (
              <div
                key={room.id}
                onClick={() => onNavigateTab('rooms')}
                className={`p-3 rounded-xl border text-left transition-all duration-150 cursor-pointer hover:shadow-md relative group ${
                  isAvailable
                    ? 'bg-emerald-50/70 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-800/60 hover:border-emerald-400'
                    : isOccupied
                    ? 'bg-blue-50/70 dark:bg-blue-950/20 border-blue-200 dark:border-blue-800/60 hover:border-blue-400'
                    : isCleaning
                    ? 'bg-amber-50/70 dark:bg-amber-950/20 border-amber-200 dark:border-amber-800/60 hover:border-amber-400'
                    : 'bg-rose-50/70 dark:bg-rose-950/20 border-rose-200 dark:border-rose-800/60 hover:border-rose-400'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold font-mono text-stone-900 dark:text-stone-100">
                    {room.room_number}
                  </span>
                  <span
                    className={`w-2 h-2 rounded-full ${
                      isAvailable
                        ? 'bg-emerald-500'
                        : isOccupied
                        ? 'bg-blue-500'
                        : isCleaning
                        ? 'bg-amber-500 animate-pulse'
                        : 'bg-rose-500'
                    }`}
                  />
                </div>

                <div className="mt-1">
                  <p className="text-[10px] text-stone-500 dark:text-stone-400 truncate">
                    {room.category?.name || 'Deluxe'}
                  </p>
                  <p
                    className={`text-[10px] font-semibold tracking-wide uppercase truncate mt-0.5 ${
                      isAvailable
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : isOccupied
                        ? 'text-blue-700 dark:text-blue-400'
                        : isCleaning
                        ? 'text-amber-700 dark:text-amber-400'
                        : 'text-rose-700 dark:text-rose-400'
                    }`}
                  >
                    {room.status}
                  </p>
                </div>

                {activeBooking && (
                  <div className="mt-1 pt-1 border-t border-stone-200/50 dark:border-stone-700/50">
                    <p className="text-[9px] text-stone-700 dark:text-stone-300 font-medium truncate">
                      👤 {activeBooking.guest_name}
                    </p>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* 4. Today's Movement & Recent Activity */}
      <div className="bg-white dark:bg-stone-900 rounded-2xl border border-stone-200 dark:border-stone-800 p-5 sm:p-6 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-stone-100 dark:border-stone-800">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setActivityTab('arrivals')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer flex items-center gap-1.5 ${
                activityTab === 'arrivals'
                  ? 'bg-amber-800 text-white shadow-2xs'
                  : 'bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300 hover:bg-stone-200'
              }`}
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>Today's Arrivals ({todayArrivals.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setActivityTab('departures')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer flex items-center gap-1.5 ${
                activityTab === 'departures'
                  ? 'bg-amber-800 text-white shadow-2xs'
                  : 'bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300 hover:bg-stone-200'
              }`}
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Today's Departures ({todayDepartures.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setActivityTab('recent')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer flex items-center gap-1.5 ${
                activityTab === 'recent'
                  ? 'bg-amber-800 text-white shadow-2xs'
                  : 'bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300 hover:bg-stone-200'
              }`}
            >
              <Calendar className="w-3.5 h-3.5" />
              <span>Recent Bookings ({recentBookings.length})</span>
            </button>
          </div>

          {/* Search bar */}
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-stone-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search guest or ref..."
              className="pl-8 pr-3 py-1.5 rounded-lg bg-stone-50 dark:bg-stone-800 border border-stone-200 dark:border-stone-700 text-xs text-stone-800 dark:text-stone-200 placeholder-stone-400 focus:outline-none focus:ring-1 focus:ring-amber-500 w-44 sm:w-56"
            />
          </div>
        </div>

        {/* Bookings Table / List */}
        {displayedList.length === 0 ? (
          <div className="py-12 text-center text-stone-400 space-y-2">
            <CheckCircle2 className="w-8 h-8 mx-auto text-stone-300 dark:text-stone-600" />
            <p className="text-sm font-medium">No bookings found for this view.</p>
            <p className="text-xs">
              {activityTab === 'arrivals'
                ? 'No arrivals scheduled for today.'
                : activityTab === 'departures'
                ? 'No departures scheduled for today.'
                : 'No recent reservations.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-stone-200 dark:border-stone-800 text-stone-500 dark:text-stone-400 font-semibold uppercase text-[10px] tracking-wider">
                  <th className="py-2.5 px-3">Ref #</th>
                  <th className="py-2.5 px-3">Guest</th>
                  <th className="py-2.5 px-3">Room</th>
                  <th className="py-2.5 px-3">Dates</th>
                  <th className="py-2.5 px-3">Amount</th>
                  <th className="py-2.5 px-3">Payment</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100 dark:divide-stone-800">
                {displayedList.map((booking) => {
                  const isPaid = booking.payment_status === 'Paid';
                  return (
                    <tr
                      key={booking.id}
                      className="hover:bg-stone-50 dark:hover:bg-stone-800/50 transition-colors"
                    >
                      <td className="py-2.5 px-3 font-mono font-medium text-amber-800 dark:text-amber-400">
                        {booking.booking_reference || booking.id.slice(0, 8)}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-stone-900 dark:text-stone-100">
                          {booking.guest_name}
                        </div>
                        {booking.guest_phone && (
                          <div className="text-[10px] text-stone-400 flex items-center gap-1">
                            <Phone className="w-2.5 h-2.5" />
                            {booking.guest_phone}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 font-mono">
                        {booking.booking_rooms?.[0]?.room?.room_number ? (
                          <span className="px-2 py-0.5 rounded bg-stone-100 dark:bg-stone-800 font-bold">
                            Rm {booking.booking_rooms[0].room.room_number}
                          </span>
                        ) : (
                          <span className="text-stone-400 italic">Not Assigned</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-stone-600 dark:text-stone-300">
                        <div>
                          {formatDate(booking.check_in_date)} → {formatDate(booking.check_out_date)}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 font-semibold text-stone-900 dark:text-stone-100">
                        {formatINR(booking.total_amount)}
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            isPaid
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                              : 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                          }`}
                        >
                          {booking.payment_status || 'Pending'}
                        </span>
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            booking.status === 'Checked-In'
                              ? 'bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300'
                              : booking.status === 'Confirmed'
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                              : booking.status === 'Cancelled'
                              ? 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300'
                              : 'bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300'
                          }`}
                        >
                          {booking.status}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        <button
                          type="button"
                          onClick={() => onNavigateTab('reservations')}
                          className="px-2.5 py-1 rounded bg-stone-100 hover:bg-stone-200 dark:bg-stone-800 dark:hover:bg-stone-700 text-stone-700 dark:text-stone-300 text-[11px] font-medium transition-colors cursor-pointer"
                        >
                          View Details
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 5. Next-Gen PMS Development Workspace Card */}
      <div className="rounded-2xl border-2 border-dashed border-amber-300 dark:border-amber-800/80 bg-gradient-to-r from-amber-50/70 via-stone-50 to-amber-50/70 dark:from-amber-950/20 dark:via-stone-900 dark:to-amber-950/20 p-6 sm:p-7 space-y-4">
        <div className="flex items-start gap-4">
          <div className="p-3 rounded-xl bg-amber-500/10 text-amber-700 dark:text-amber-400 shrink-0 border border-amber-400/30">
            <Sparkles className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h3 className="font-serif font-bold text-base sm:text-lg text-stone-900 dark:text-stone-100">
              New Dashboard Workspace Initialized &amp; Active!
            </h3>
            <p className="text-xs sm:text-sm text-stone-600 dark:text-stone-300 max-w-3xl leading-relaxed">
              Yeh naya dashboard bilkul clean aur modular structure ke sath tayar hai. Aapka purana dashboard aur baki sabhi PMS features bilkul untouched hain. Ab aap mujhe step-by-step bata sakte hain ki yahan kaunse features, custom widgets ya specific function jodna chahte hain!
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
          <div className="p-3 rounded-xl bg-white dark:bg-stone-800 border border-stone-200 dark:border-stone-700 space-y-1">
            <span className="text-[10px] font-bold text-amber-700 dark:text-amber-400 uppercase tracking-wider">
              Step 1 Ready
            </span>
            <p className="text-xs font-semibold text-stone-800 dark:text-stone-200">
              Custom Widgets &amp; Quick Cards
            </p>
            <p className="text-[11px] text-stone-500">
              Shift handover notes, quick cash counter tally, daily night audit.
            </p>
          </div>

          <div className="p-3 rounded-xl bg-white dark:bg-stone-800 border border-stone-200 dark:border-stone-700 space-y-1">
            <span className="text-[10px] font-bold text-amber-700 dark:text-amber-400 uppercase tracking-wider">
              Step 2 Ready
            </span>
            <p className="text-xs font-semibold text-stone-800 dark:text-stone-200">
              Instant 1-Click Front Desk Actions
            </p>
            <p className="text-[11px] text-stone-500">
              Direct express check-in, Aadhaar scan upload, express checkout billing.
            </p>
          </div>

          <div className="p-3 rounded-xl bg-white dark:bg-stone-800 border border-stone-200 dark:border-stone-700 space-y-1">
            <span className="text-[10px] font-bold text-amber-700 dark:text-amber-400 uppercase tracking-wider">
              Step 3 Ready
            </span>
            <p className="text-xs font-semibold text-stone-800 dark:text-stone-200">
              WhatsApp &amp; Guest Communications
            </p>
            <p className="text-[11px] text-stone-500">
              Automatic booking confirmation, invoice send via WhatsApp, Wi-Fi password.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
