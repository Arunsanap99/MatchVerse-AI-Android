export const digits = (text: string) => text.replace(/[^0-9]/g, '').slice(0, 6);
export const validCode = (value: string) => /^[0-9]{6}$/.test(value);

// Privacy-safe notices: never claim an OTP was definitively delivered based on HTTP 200 alone,
// and never leak whether an email is already registered or linked to Google.
export const PRIVACY_SAFE_SIGNUP_NOTICE =
  'If this email is eligible for verification, check Inbox and Spam/Junk for a 6-digit code (expires in 10 minutes). Already have an account? Sign In, use Forgot Password, or continue with Google.';

export const PRIVACY_SAFE_RESEND_NOTICE =
  'If this email is eligible for verification, a new email was requested. Check Inbox and Spam/Junk (codes expire in 10 minutes). If nothing arrives, wait a few minutes or continue with Google.';

export const PRIVACY_SAFE_RECOVERY_NOTICE =
  'If an email-based account exists for this address, a recovery email was requested. Check Inbox and Spam/Junk (codes expire in 10 minutes). Google-linked accounts should continue with Google.';

export const UNCONFIRMED_SIGNIN_NOTICE =
  'Your email is not verified yet. Enter the latest 6-digit code from your email, tap Resend Verification Email, or use Forgot Password.';

export interface SignUpOutcome {
  error: string | null;
  needsEmailConfirmation: boolean;
  notice?: string;
}

/**
 * Maps Supabase signUp responses into a consistent, privacy-safe UI outcome across
 * new emails, existing verified emails, unverified emails, and Google-linked accounts.
 * Supabase returns HTTP 200 with identities: [] for duplicate emails when confirmations
 * are enabled and sends no signup OTP — returning the same neutral confirmation screen
 * prevents user enumeration while still offering Sign In, Forgot Password, and Resend.
 */
export function classifySignUpOutcome(input: {
  error: unknown;
  hasSession: boolean;
  identitiesCount: number | null;
}): SignUpOutcome {
  if (input.error) {
    return {
      error: authMessage(input.error),
      needsEmailConfirmation: false,
    };
  }
  if (input.hasSession) {
    return {
      error: null,
      needsEmailConfirmation: false,
    };
  }
  // Both new emails (identitiesCount >= 1) and obfuscated existing/Google emails (identitiesCount === 0)
  // intentionally receive the exact same privacy-safe notice and confirmation screen.
  return {
    error: null,
    needsEmailConfirmation: true,
    notice: PRIVACY_SAFE_SIGNUP_NOTICE,
  };
}
export function authMessage(error: unknown) {
  const { code, status, message } = (error ?? {}) as {
    code?: string;
    status?: number;
    message?: string;
  };
  const msg = typeof message === 'string' ? message.toLowerCase() : '';
  if (
    status === 429 ||
    code === 'over_email_send_rate_limit' ||
    code === 'over_request_rate_limit' ||
    msg.includes('rate limit')
  )
    return 'Email rate limit reached. Please wait a few minutes before requesting another code, or continue with Google.';
  if (
    msg.includes('error sending confirmation email') ||
    msg.includes('error sending recovery email') ||
    msg.includes('error sending magic link') ||
    msg.includes('error sending email') ||
    msg.includes('smtp') ||
    msg.includes('email provider')
  ) {
    return 'Verification email could not be sent by the mail server right now. Please try again later or continue with Google.';
  }
  switch (code) {
    case 'invalid_credentials':
      return 'Email or password did not match. If you used Google, continue with Google or use Forgot password to set a password.';
    case 'email_not_confirmed':
      return 'Verify your email before signing in.';
    case 'email_address_invalid':
      return 'Enter a valid email address.';
    case 'otp_expired':
    case 'otp_disabled':
      return 'This code is invalid or expired. Use the latest email or request a new code.';
    case 'weak_password':
      return 'Choose a stronger password with letters, numbers and symbols.';
    case 'same_password':
      return 'Choose a different password from your current one.';
    case 'email_address_not_authorized':
      return 'Email delivery to this address is unavailable. Please contact support.';
    case 'signup_disabled':
    case 'email_provider_disabled':
      return 'Email sign-up is temporarily unavailable. Please continue with Google.';
    case 'user_already_exists':
      return 'Try signing in or use Forgot password.';
    default:
      if (status && status >= 500) {
        return 'The authentication service is temporarily unavailable. Please try again shortly or continue with Google.';
      }
      return 'Could not complete this request. Check your connection and try again.';
  }
}
