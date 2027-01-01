import nodemailer from 'nodemailer';

function getTransport() {
  const host = process.env.SMTP_HOST;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASSWORD;
  const port = Number(process.env.SMTP_PORT || 587);
  if (!host || !user || !pass || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Customer email delivery is not configured.');
  }
  return nodemailer.createTransport({
    host,
    port,
    secure: process.env.SMTP_SECURE === 'true' || port === 465,
    auth: { user, pass },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
    tls: { minVersion: 'TLSv1.2' }
  });
}

export async function sendCustomerVerificationEmail({ email, token }) {
  if (!process.env.APP_ORIGIN || !process.env.SMTP_FROM) {
    throw new Error('Customer email delivery is not configured.');
  }
  const link = new URL('/', process.env.APP_ORIGIN);
  link.hash = new URLSearchParams({ verify: token }).toString();
  const transport = getTransport();
  await transport.sendMail({
    from: process.env.SMTP_FROM,
    to: email,
    subject: 'Verify your DM Pilot account',
    text: `Welcome to DM Pilot. Verify your email address using this one-time link (valid for 30 minutes):\n\n${link.toString()}\n\nIf you did not create this account, you can ignore this email.`
  });
}

export async function sendCustomerPasswordResetEmail({ email, token }) {
  if (!process.env.APP_ORIGIN || !process.env.SMTP_FROM) {
    throw new Error('Customer email delivery is not configured.');
  }
  const link = new URL('/', process.env.APP_ORIGIN);
  link.hash = new URLSearchParams({ reset: token }).toString();
  const transport = getTransport();
  await transport.sendMail({
    from: process.env.SMTP_FROM,
    to: email,
    subject: 'Reset your DM Pilot password',
    text: `A password reset was requested for your DM Pilot account. Use this one-time link (valid for 30 minutes):\n\n${link.toString()}\n\nIf you did not request this, you can ignore this email.`
  });
}
