export function isCustomerEmailDeliveryConfigured() {
  return Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM && process.env.APP_ORIGIN);
}

async function sendCustomerEmail({ email, subject, text }) {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!apiKey || !from) throw new Error('Customer email delivery is not configured.');
  if (typeof email !== 'string' || email.length > 320 || /[\r\n]/.test(email)) {
    throw new TypeError('Invalid customer email recipient.');
  }
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
      accept: 'application/json'
    },
    body: JSON.stringify({ from, to: [email], subject, text }),
    signal: AbortSignal.timeout(15000),
    redirect: 'error'
  });
  if (!response.ok) {
    // Do not log or return provider response bodies; they may contain private
    // delivery metadata. The API key is never included in a URL or response.
    throw new Error('Customer email provider rejected the message.');
  }
}

export async function sendCustomerVerificationEmail({ email, token }) {
  if (!process.env.APP_ORIGIN) throw new Error('Customer email delivery is not configured.');
  const link = new URL('/', process.env.APP_ORIGIN);
  link.hash = new URLSearchParams({ verify: token }).toString();
  await sendCustomerEmail({
    email,
    subject: 'Verify your DM Pilot account',
    text: `Welcome to DM Pilot. Verify your email address using this one-time link (valid for 30 minutes):\n\n${link.toString()}\n\nIf you did not create this account, you can ignore this email.`
  });
}

export async function sendCustomerPasswordResetEmail({ email, token }) {
  if (!process.env.APP_ORIGIN) throw new Error('Customer email delivery is not configured.');
  const link = new URL('/', process.env.APP_ORIGIN);
  link.hash = new URLSearchParams({ reset: token }).toString();
  await sendCustomerEmail({
    email,
    subject: 'Reset your DM Pilot password',
    text: `A password reset was requested for your DM Pilot account. Use this one-time link (valid for 30 minutes):\n\n${link.toString()}\n\nIf you did not request this, you can ignore this email.`
  });
}
