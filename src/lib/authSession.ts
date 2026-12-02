export interface MemoryStaffUser {
  id: string;
  name: string;
  email: string;
  role: 'Owner / Super Admin' | 'Manager' | 'Front Desk' | 'Housekeeping' | 'Accountant';
  phone?: string;
  avatar?: string;
  active?: boolean;
  lastActive?: string;
  permissions?: {
    dashboard: boolean;
    bookings: boolean;
    rooms: boolean;
    guests: boolean;
    billing: boolean;
    analytics: boolean;
    settings: boolean;
    crm?: boolean;
    staffManagement?: boolean;
  };
}

let staffBearerToken: string | null = null;
let currentStaffUser: MemoryStaffUser | null = null;
let trackerBearerToken: string | null = null;

export function setStaffSession(token: string | null, user: MemoryStaffUser | null): void {
  staffBearerToken = token ? token.trim() : null;
  currentStaffUser = user || null;
  if (typeof window !== 'undefined') {
    try {
      localStorage.removeItem('pms_staff_user');
    } catch {
      // Ignore storage access failures
    }
  }
}

export function getStaffToken(): string | null {
  return staffBearerToken;
}

export function getCurrentStaffUser(): MemoryStaffUser | null {
  return currentStaffUser;
}

export function clearStaffSession(): void {
  staffBearerToken = null;
  currentStaffUser = null;
  if (typeof window !== 'undefined') {
    try {
      localStorage.removeItem('pms_staff_user');
    } catch {
      // Ignore storage access failures
    }
  }
}

export function getStaffAuthHeaders(): Record<string, string> {
  return staffBearerToken ? { Authorization: `Bearer ${staffBearerToken}` } : {};
}

export function setTrackerToken(token: string | null): void {
  trackerBearerToken = token ? token.trim() : null;
  if (typeof window !== 'undefined') {
    try {
      sessionStorage.removeItem('sms_tracker_auth_session');
    } catch {
      // Ignore storage access failures
    }
  }
}

export function getTrackerToken(): string | null {
  return trackerBearerToken;
}

export function clearTrackerToken(): void {
  trackerBearerToken = null;
  if (typeof window !== 'undefined') {
    try {
      sessionStorage.removeItem('sms_tracker_auth_session');
    } catch {
      // Ignore storage access failures
    }
  }
}

export function getTrackerAuthHeaders(): Record<string, string> {
  if (trackerBearerToken) {
    return { Authorization: `Bearer ${trackerBearerToken}` };
  }
  return getStaffAuthHeaders();
}
