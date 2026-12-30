export const digits = (text: string) => text.replace(/[^0-9]/g, '').slice(0, 6);
export const validCode = (value: string) => /^[0-9]{6}$/.test(value);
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
