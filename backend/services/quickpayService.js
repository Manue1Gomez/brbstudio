const crypto = require('crypto');

const API_BASE_URL = 'https://quickpayph.com';
const REQUEST_TIMEOUT_MS = 15_000;
const CHECKOUT_ID_PATTERN = /^cs_[A-Za-z0-9_-]{1,60}$/;
const CHECKOUT_STATUSES = new Set(['open', 'paid', 'expired']);

function isConfigured() {
  return Boolean(process.env.QUICKPAY_SECRET_KEY);
}

function getWebhookSecret() {
  return process.env.QUICKPAY_WEBHOOK_SECRET || null;
}

function isValidDeeplink(value) {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return !['javascript:', 'data:', 'file:', 'vbscript:'].includes(url.protocol);
  } catch {
    return false;
  }
}

function validateCheckout(checkout, expectedAmountCents, expectedChannel) {
  let checkoutUrl = null;
  try {
    checkoutUrl = typeof checkout?.url === 'string' ? new URL(checkout.url) : null;
  } catch {
    checkoutUrl = null;
  }

  if (
    !CHECKOUT_ID_PATTERN.test(checkout?.id || '') ||
    !Number.isSafeInteger(checkout?.amount) ||
    checkout.amount !== expectedAmountCents ||
    checkout.currency !== 'PHP' ||
    !CHECKOUT_STATUSES.has(checkout.status) ||
    !checkoutUrl ||
    checkoutUrl.protocol !== 'https:' ||
    checkoutUrl.username ||
    checkoutUrl.password
  ) {
    throw new Error('QuickPay returned an invalid checkout response.');
  }

  if (expectedChannel) {
    const invalidFields = [];
    const deeplink = checkout.qr?.deeplink;
    const hasDeeplink = deeplink !== undefined && deeplink !== null && deeplink !== '';
    if (checkout.qr?.channel !== expectedChannel) invalidFields.push('qr.channel');
    if (typeof checkout.qr?.emv !== 'string' || !checkout.qr.emv.trim()) invalidFields.push('qr.emv');
    if (typeof checkout.qr?.image !== 'string' || !checkout.qr.image.trim()) invalidFields.push('qr.image');
    if (hasDeeplink && !isValidDeeplink(deeplink)) invalidFields.push('qr.deeplink');
    if (invalidFields.length) {
      throw new Error(`QuickPay returned an invalid GCash payment response (${invalidFields.join(', ')}).`);
    }
  }

  return checkout;
}

async function request(path, { method = 'GET', body, idempotencyKey } = {}) {
  const secretKey = process.env.QUICKPAY_SECRET_KEY;
  if (!secretKey) throw new Error('QUICKPAY_SECRET_KEY is not configured.');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${secretKey}`,
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal,
    });

    let data;
    try {
      data = await response.json();
    } catch {
      if (!response.ok) {
        const error = new Error(`QuickPay request failed with HTTP ${response.status}.`);
        error.status = response.status;
        throw error;
      }
      throw new Error('QuickPay returned an unreadable response.');
    }

    if (!response.ok) {
      const code = typeof data?.error === 'string' ? ` (${data.error})` : '';
      const error = new Error(`QuickPay request failed with HTTP ${response.status}${code}.`);
      error.status = response.status;
      error.code = data?.error;
      throw error;
    }

    return data;
  } finally {
    clearTimeout(timeout);
  }
}

async function createCheckout({
  amountCents,
  reference,
  description,
  successUrl,
  cancelUrl,
  metadata,
  idempotencyKey,
  channel,
}) {
  const checkout = await request('/api/v1/checkouts', {
    method: 'POST',
    idempotencyKey,
    body: {
      amount: amountCents,
      reference,
      description,
      ...(successUrl ? { success_url: successUrl } : {}),
      ...(cancelUrl ? { cancel_url: cancelUrl } : {}),
      metadata,
      ...(channel ? { channel } : {}),
    },
  });

  return validateCheckout(checkout, amountCents, channel);
}

async function getCheckout(checkoutId, expectedAmountCents) {
  if (!CHECKOUT_ID_PATTERN.test(checkoutId || '')) {
    throw new Error('Invalid QuickPay checkout ID.');
  }

  const checkout = await request(`/api/v1/checkouts/${encodeURIComponent(checkoutId)}`);
  return validateCheckout(checkout, expectedAmountCents, checkout?.qr ? 'gcash' : undefined);
}

function verifyWebhookSignature(rawBody, header, secret, now = Date.now()) {
  if (!Buffer.isBuffer(rawBody) || typeof header !== 'string' || !secret) return false;

  const parts = new Map(
    header.split(',').map((part) => {
      const separator = part.indexOf('=');
      return separator < 0
        ? ['', '']
        : [part.slice(0, separator).trim(), part.slice(separator + 1).trim()];
    })
  );
  const timestampText = parts.get('t');
  const signature = parts.get('v1');
  if (!/^\d+$/.test(timestampText || '') || !/^[a-f0-9]{64}$/i.test(signature || '')) return false;

  const timestamp = Number(timestampText);
  if (!Number.isSafeInteger(timestamp) || Math.abs(now / 1000 - timestamp) > 300) return false;

  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${timestampText}.`)
    .update(rawBody)
    .digest();
  const supplied = Buffer.from(signature, 'hex');

  return expected.length === supplied.length && crypto.timingSafeEqual(expected, supplied);
}

module.exports = {
  isConfigured,
  getWebhookSecret,
  createCheckout,
  getCheckout,
  verifyWebhookSignature,
};
