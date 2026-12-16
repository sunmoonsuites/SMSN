import { getStaffAuthHeaders, getStaffToken } from './authSession';

export type AdminDbAction = 'select' | 'insert' | 'upsert' | 'update' | 'delete';

export interface AdminDbFilter {
  col: string;
  op?: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'is' | 'in';
  val: any;
}

export interface AdminDbOrder {
  col: string;
  ascending?: boolean;
}

export interface AdminDbRequest {
  table: string;
  action: AdminDbAction;
  select?: string;
  filters?: AdminDbFilter[];
  order?: AdminDbOrder | AdminDbOrder[];
  limit?: number;
  payload?: any;
  onConflict?: string;
  single?: boolean;
  maybeSingle?: boolean;
}

export interface AdminDbResult<T = any> {
  ok: boolean;
  data?: T;
  fallbackAllowed: boolean;
  status?: number;
  error?: string;
}

export function hasStaffToken(): boolean {
  return Boolean(getStaffToken());
}

/**
 * Executes an authenticated server-side Supabase operation via POST /api/admin/db.
 * Automatically returns { fallbackAllowed: true } when no staff token is present,
 * when the backend service key is not configured (HTTP 503), or when offline,
 * while propagating genuine auth/validation errors (400/401/403).
 */
export async function adminDbAction<T = any>(
  req: AdminDbRequest
): Promise<AdminDbResult<T>> {
  if (!getStaffToken()) {
    return {
      ok: false,
      fallbackAllowed: true,
      error: 'No active staff session token.',
    };
  }

  try {
    const resp = await fetch('/api/admin/db', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getStaffAuthHeaders(),
      },
      body: JSON.stringify(req),
    });

    const ct = resp.headers.get('content-type') || '';
    const json = ct.includes('application/json')
      ? await resp.json().catch(() => null)
      : null;

    if (resp.ok && json?.success) {
      return {
        ok: true,
        data: json.data as T,
        fallbackAllowed: false,
        status: resp.status,
      };
    }

    const fallbackAllowed =
      resp.status === 503 && Boolean(json?.fallbackClientAllowed);

    return {
      ok: false,
      fallbackAllowed,
      status: resp.status,
      error: json?.error || `Server DB request failed (${resp.status})`,
    };
  } catch (err: any) {
    return {
      ok: false,
      fallbackAllowed: true,
      error: err?.message || 'Network error reaching admin DB proxy',
    };
  }
}
