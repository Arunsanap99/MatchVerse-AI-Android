export const digits = (text: string) => text.replace(/[^0-9]/g, '').slice(0, 6);
export const validCode = (value: string) => /^[0-9]{6}$/.test(value);
export function authMessage(error: unknown) {
  const { code, status } = (error ?? {}) as { code?: string; status?: number };
  if (status === 429 || code === 'over_email_send_rate_limit')
    return 'Too many requests. Please wait before requesting another email.';
  switch (code) {
    case 'invalid_credentials':
      return 'Email or password did not match. If you used Google, continue with Google or use Forgot password to set a password.';
    case 'email_not_confirmed':
      return 'Verify your email before signing in.';
    case 'otp_expired':
    case 'otp_disabled':
      return 'This code is invalid or expired. Use the latest email or request a new code.';
    case 'weak_password':
      return 'Choose a stronger password with letters, numbers and symbols.';
    case 'same_password':
      return 'Choose a different password from your current one.';
    case 'email_address_not_authorized':
      return 'Email delivery to this address is unavailable. Please contact support.';
    case 'user_already_exists':
      return 'Try signing in or use Forgot password.';
    default:
      return 'Could not complete this request. Check your connection and try again.';
  }
}
