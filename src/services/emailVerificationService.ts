import { EmailVerificationConfig } from '../types';
import { getStaffAuthHeaders } from '../lib/authSession';

export interface SendOtpResponse {
  success: boolean;
  emailSent?: boolean;
  message?: string;
  token?: string;
  warning?: string;
  error?: string;
}

export interface VerifyOtpResponse {
  verified: boolean;
  message?: string;
  error?: string;
}

export interface TestEmailResponse {
  success: boolean;
  message?: string;
  error?: string;
}

/**
 * Sends a 6-digit verification code to the guest's email via server-side SMTP/Brevo/Resend.
 * Never receives or stores plaintext OTPs in browser storage.
 */
export async function sendVerificationOtp(
  email: string,
  guestName?: string,
  emailConfig?: EmailVerificationConfig
): Promise<SendOtpResponse> {
  const cleanEmail = email.trim().toLowerCase();
  try {
    const safeEmailConfig = emailConfig
      ? {
          sender_email: emailConfig.sender_email,
          sender_name: emailConfig.sender_name,
        }
      : undefined;

    const res = await fetch('/api/auth/send-verification-otp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: cleanEmail,
        guestName: guestName?.trim(),
        emailConfig: safeEmailConfig,
      }),
    });

    const data = await res.json().catch(() => null);
    if (res.ok && data?.success) {
      if (data.token && typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem(`sms_otp_token_${cleanEmail}`, data.token);
      }
      return data;
    }

    return {
      success: false,
      emailSent: false,
      error:
        data?.error ||
        'Unable to send verification email right now. Please try Google Sign-In or verify server email configuration.',
    };
  } catch (err: any) {
    return {
      success: false,
      emailSent: false,
      error: err?.message || 'Network error while sending verification email.',
    };
  }
}

/**
 * Validates the 6-digit OTP entered by the guest strictly on the server
 */
export async function verifyOtp(email: string, code: string): Promise<VerifyOtpResponse> {
  const cleanEmail = email.trim().toLowerCase();
  const cleanCode = code.trim().replace(/\s+/g, '');

  let storedToken: string | undefined;
  if (typeof sessionStorage !== 'undefined') {
    storedToken = sessionStorage.getItem(`sms_otp_token_${cleanEmail}`) || undefined;
    sessionStorage.removeItem(`sms_otp_${cleanEmail}`);
  }

  try {
    const res = await fetch('/api/auth/verify-otp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: cleanEmail,
        code: cleanCode,
        token: storedToken,
      }),
    });

    const data = await res.json().catch(() => null);
    if (res.ok && data?.verified) {
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.removeItem(`sms_otp_token_${cleanEmail}`);
        sessionStorage.removeItem(`sms_otp_${cleanEmail}`);
      }
      return data;
    }

    return data || { verified: false, error: 'Incorrect verification code. Please try again.' };
  } catch (err: any) {
    return {
      verified: false,
      error: err?.message || 'Failed to verify code. Please try again.',
    };
  }
}

/**
 * Tests the Gmail SMTP / Brevo / Resend configuration from Admin Settings
 */
export async function testGmailConfiguration(params: {
  senderEmail?: string;
  gmailAppPassword?: string;
  testRecipientEmail: string;
  senderName?: string;
  brevoApiKey?: string;
  resendApiKey?: string;
}): Promise<TestEmailResponse> {
  try {
    const res = await fetch('/api/auth/test-email-config', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...getStaffAuthHeaders(),
      },
      body: JSON.stringify(params),
    });

    const data = await res.json();
    return data;
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Failed to test Gmail connection.',
    };
  }
}
