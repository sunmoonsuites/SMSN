import {
  getStaffList,
  createStaffUser as createStaffAuth,
  updateStaffStatus as updateStatusAuth,
  signIn,
  signUpInitialAdmin,
  signOut as supabaseSignOut,
  requestPasswordResetEmail,
  updateAuthUserPassword,
} from './authService';
import { StaffUser, StaffRole } from '../types';
import { logAction } from './auditService';
import {
  clearStaffSession,
  getStaffAuthHeaders,
  MemoryStaffUser,
  setStaffSession,
} from '../lib/authSession';

const LOCAL_STORAGE_STAFF_KEY = 'pms_custom_staff_users';

function purgeLegacyLocalStaffCredentials(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(LOCAL_STORAGE_STAFF_KEY);
    localStorage.removeItem('pms_staff_user');
    sessionStorage.removeItem('pms_staff_user');
  } catch {
    // ignore
  }
}

function mapServerRoleToUiRole(role?: string): MemoryStaffUser['role'] {
  switch (String(role || '').toUpperCase()) {
    case 'SUPER ADMIN':
      return 'Owner / Super Admin';
    case 'ADMIN':
      return 'Manager';
    case 'HOUSEKEEPING':
      return 'Housekeeping';
    case 'ACCOUNTS':
      return 'Accountant';
    default:
      return 'Front Desk';
  }
}

function getPermissionsForUiRole(uiRole: MemoryStaffUser['role']) {
  const isOwner = uiRole === 'Owner / Super Admin';
  const isManager = uiRole === 'Manager';
  const isAdmin = isOwner || isManager;
  return {
    dashboard: true,
    bookings: isAdmin || uiRole === 'Front Desk',
    rooms: isAdmin || uiRole === 'Front Desk' || uiRole === 'Housekeeping',
    guests: isAdmin || uiRole === 'Front Desk',
    billing: isAdmin || uiRole === 'Accountant' || uiRole === 'Front Desk',
    analytics: isAdmin || uiRole === 'Accountant',
    settings: isOwner || isManager,
    crm: isAdmin || uiRole === 'Front Desk',
    staffManagement: isOwner || isManager,
  };
}

export function mapServerUserToMemoryUser(user: any): MemoryStaffUser {
  const uiRole = mapServerRoleToUiRole(user?.role);
  return {
    id: String(user?.id || `staff-${Date.now()}`),
    name: String(user?.full_name || user?.name || user?.email || 'Staff Member'),
    email: String(user?.email || '').toLowerCase(),
    role: uiRole,
    phone: user?.phone || '',
    active: user?.is_active !== false,
    lastActive: new Date().toISOString(),
    permissions: getPermissionsForUiRole(uiRole),
  };
}

export async function getStaffSetupStatus(): Promise<{
  initialized: boolean;
  envPasscodeConfigured: boolean;
}> {
  purgeLegacyLocalStaffCredentials();
  try {
    const res = await fetch('/api/staff/setup-status', { cache: 'no-store' });
    if (res.ok) {
      return await res.json();
    }
  } catch {
    // ignore
  }
  return { initialized: true, envPasscodeConfigured: false };
}

export async function claimInitialAdminAccount(params: {
  email: string;
  fullName: string;
  password: string;
}): Promise<{ success: boolean; user?: StaffUser; error?: string }> {
  purgeLegacyLocalStaffCredentials();
  try {
    const res = await fetch('/api/staff/claim-admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data?.success && data?.token && data?.user) {
      setStaffSession(data.token, mapServerUserToMemoryUser(data.user));
      return { success: true, user: data.user };
    }
    return {
      success: false,
      error: data?.error || 'Could not initialize admin access.',
    };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Network error.' };
  }
}

export async function exchangeSupabaseTokenForStaffSession(
  accessToken: string
): Promise<{ success: boolean; user?: StaffUser; error?: string }> {
  purgeLegacyLocalStaffCredentials();
  try {
    const res = await fetch('/api/staff/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ supabaseAccessToken: accessToken }),
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data?.success && data?.token && data?.user) {
      setStaffSession(data.token, mapServerUserToMemoryUser(data.user));
      return { success: true, user: data.user };
    }
    return { success: false, error: data?.error || 'Unauthorized session.' };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Session exchange failed.' };
  }
}

export async function verifyServerStaffSession(): Promise<MemoryStaffUser | null> {
  const headers = getStaffAuthHeaders();
  if (!headers.Authorization) return null;
  try {
    const res = await fetch('/api/staff/session', { headers, cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      if (data?.authenticated && data?.user) {
        return mapServerUserToMemoryUser(data.user);
      }
    }
  } catch {
    // ignore
  }
  return null;
}

export async function getStaffUsers(hotelId: string): Promise<StaffUser[]> {
  purgeLegacyLocalStaffCredentials();
  try {
    const res = await fetch('/api/staff/users', {
      headers: { ...getStaffAuthHeaders() },
      cache: 'no-store',
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data?.users)) {
        return data.users;
      }
    }
  } catch {
    // fallback to Supabase profiles roster if available
  }

  const remoteStaff = await getStaffList(hotelId);
  return remoteStaff || [];
}

export interface CreateStaffParams {
  hotel_id: string;
  email: string;
  full_name: string;
  phone?: string;
  role: StaffRole;
  is_active?: boolean;
  password?: string;
}

export async function createStaffUser(
  arg1: string | CreateStaffParams,
  arg2?: string,
  arg3?: string,
  arg4?: StaffRole,
  arg5?: string,
  arg6?: string
): Promise<{ success: boolean; error?: string }> {
  const params: CreateStaffParams =
    typeof arg1 === 'object'
      ? arg1
      : {
          email: arg1,
          password: arg2 || '',
          full_name: arg3 || '',
          role: arg4 || 'FRONT DESK',
          phone: arg5 || '',
          hotel_id: arg6 || 'default-hotel-id',
          is_active: true,
        };

  const cleanPass = String(params.password || '').trim();
  if (cleanPass.length < 6) {
    return { success: false, error: 'A staff password of at least 6 characters is required.' };
  }

  try {
    const res = await fetch('/api/staff/users', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getStaffAuthHeaders(),
      },
      body: JSON.stringify({
        hotel_id: params.hotel_id,
        email: params.email.trim().toLowerCase(),
        full_name: params.full_name.trim(),
        phone: params.phone?.trim() || '',
        role: params.role,
        is_active: params.is_active ?? true,
        password: cleanPass,
      }),
    });

    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.success) {
      return { success: false, error: data?.error || 'Failed to create staff account.' };
    }

    // Attempt Supabase Auth sync silently if connected
    try {
      await createStaffAuth(
        params.email.trim().toLowerCase(),
        cleanPass,
        params.full_name.trim(),
        params.role,
        params.phone || '',
        params.hotel_id || 'default-hotel-id'
      );
    } catch {
      // Non-blocking
    }

    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Network error creating staff account.' };
  }
}

export async function updateStaffUser(
  profileId: string,
  hotelId: string,
  data: { is_active?: boolean; full_name?: string; role?: StaffRole; password?: string }
): Promise<{ success: boolean; error?: string }> {
  try {
    const res = await fetch(`/api/staff/users/${encodeURIComponent(profileId)}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        ...getStaffAuthHeaders(),
      },
      body: JSON.stringify(data),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body?.success) {
      return { success: false, error: body?.error || 'Failed to update staff account.' };
    }

    if (data.is_active !== undefined) {
      try {
        await updateStatusAuth(profileId, data.is_active, hotelId);
      } catch {
        // Non-blocking
      }
    }
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to update staff account.' };
  }
}

export async function deleteStaffUser(profileId: string): Promise<{ success: boolean; error?: string }> {
  try {
    const res = await fetch(`/api/staff/users/${encodeURIComponent(profileId)}`, {
      method: 'DELETE',
      headers: { ...getStaffAuthHeaders() },
    });
    const body = await res.json().catch(() => null);
    return { success: Boolean(res.ok && body?.success), error: body?.error };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Failed to delete staff account.' };
  }
}

export async function updateStaffStatus(
  profileId: string,
  isActive: boolean,
  hotelId: string
): Promise<{ success: boolean; error?: string }> {
  return updateStaffUser(profileId, hotelId, { is_active: isActive });
}

export async function signInStaff(
  email: string,
  password: string,
  _hotelId?: string
): Promise<{ success: boolean; user?: StaffUser; error?: string }> {
  purgeLegacyLocalStaffCredentials();
  const cleanEmail = email.trim().toLowerCase();
  const cleanPassword = password;

  if (!cleanEmail || !cleanPassword) {
    return { success: false, error: 'Please enter both email address and password.' };
  }

  // 1. Verify against server-side salted scrypt password store
  try {
    const res = await fetch('/api/staff/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: cleanEmail, password: cleanPassword }),
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data?.success && data?.token && data?.user) {
      setStaffSession(data.token, mapServerUserToMemoryUser(data.user));
      return { success: true, user: data.user };
    }
    if (res.status === 403 || res.status === 400) {
      return { success: false, error: data?.error || 'Authentication failed.' };
    }
  } catch {
    // Fall through to Supabase Auth check if reachable
  }

  // 2. Try Supabase Auth and exchange JWT for server session token
  const res = await signIn(cleanEmail, cleanPassword);
  if (res.success && res.profile) {
    const { getSupabase } = await import('../lib/supabase');
    const sb = getSupabase();
    const { data: sessionData } = (await sb?.auth.getSession()) || { data: { session: null } };
    if (sessionData?.session?.access_token) {
      const exchanged = await exchangeSupabaseTokenForStaffSession(sessionData.session.access_token);
      if (exchanged.success && exchanged.user) {
        return exchanged;
      }
    }
  }

  return {
    success: false,
    error: 'Invalid email or password. Please check your login credentials.',
  };
}

export async function createFirstSuperAdmin(
  hotelId: string,
  email: string,
  password: string,
  fullName: string,
  _phone?: string
): Promise<{ success: boolean; user?: StaffUser; error?: string }> {
  const claimRes = await claimInitialAdminAccount({ email, fullName, password });
  if (claimRes.success) return claimRes;

  const res = await signUpInitialAdmin(email, password, fullName, hotelId);
  return {
    success: res.success,
    user: res.profile,
    error: res.error,
  };
}

export async function signOut(): Promise<void> {
  const headers = getStaffAuthHeaders();
  if (headers.Authorization) {
    try {
      await fetch('/api/staff/logout', { method: 'POST', headers });
    } catch {
      // ignore
    }
  }
  clearStaffSession();
  purgeLegacyLocalStaffCredentials();
  await supabaseSignOut();
}

export async function requestStaffPasswordReset(
  email: string,
  hotelId: string = 'default-hotel-id'
): Promise<{
  success: boolean;
  sentViaSupabase: boolean;
  staffName?: string;
  message?: string;
  error?: string;
}> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    return {
      success: false,
      sentViaSupabase: false,
      error: 'Please enter a valid staff email address.',
    };
  }

  const redirectUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/PMS?reset_password=true&email=${encodeURIComponent(cleanEmail)}`
      : undefined;

  const supaRes = await requestPasswordResetEmail(cleanEmail, redirectUrl);

  try {
    await logAction(
      hotelId,
      `Password Reset Requested for ${cleanEmail}`,
      'StaffAuth',
      cleanEmail,
      { email: cleanEmail, supabaseDispatched: supaRes.sentViaSupabase }
    );
  } catch {
    // Non-blocking audit log
  }

  if (supaRes.success) {
    return {
      success: true,
      sentViaSupabase: true,
      message: `Password reset link has been sent to ${cleanEmail}. Please check your inbox (and spam folder).`,
    };
  }

  return {
    success: false,
    sentViaSupabase: false,
    error:
      supaRes.error ||
      'No active staff account found or Supabase Auth could not dispatch the reset email.',
  };
}

export async function completeStaffPasswordReset(
  email: string,
  newPassword: string,
  hotelId: string = 'default-hotel-id'
): Promise<{ success: boolean; message?: string; error?: string }> {
  const cleanEmail = email.trim().toLowerCase();
  const trimmedPassword = newPassword.trim();

  if (trimmedPassword.length < 6) {
    return {
      success: false,
      error: 'New password must be at least 6 characters long.',
    };
  }

  const supaUpdate = await updateAuthUserPassword(trimmedPassword);
  const targetEmail = (supaUpdate.email || cleanEmail).toLowerCase();

  if (!supaUpdate.success) {
    return {
      success: false,
      error:
        supaUpdate.error ||
        'Could not update password. Please use a valid recovery link or verify your staff email address.',
    };
  }

  try {
    await logAction(
      hotelId,
      `Staff Password Reset Completed (${targetEmail})`,
      'StaffAuth',
      targetEmail,
      { email: targetEmail }
    );
  } catch {
    // Ignore
  }

  return {
    success: true,
    message: 'Your password has been updated. You can now sign in with your new password.',
  };
}

export { signUpInitialAdmin };
