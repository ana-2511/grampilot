// Subscriptions through Razorpay or Stripe (whichever is configured in .env).
import { cfg, get, run, hmacHex, safeEqual } from './core.js';
import { AppError, log } from './service.js';

export const billingProvider = () =>
  cfg.razorpay.keyId && cfg.razorpay.keySecret ? 'razorpay' : cfg.stripe.secret ? 'stripe' : null;

function setPlan(userId, plan, provider, subId) {
  const u = get('SELECT * FROM users WHERE id=?', Number(userId));
  if (!u || u.plan === 'owner') return;
  run('UPDATE users SET plan=?, plan_until=NULL, sub_provider=?, sub_id=? WHERE id=?', plan, provider, subId, u.id);
  log(u.id, 'billing', plan === 'free' ? 'Subscription ended. Back on the Free plan.' : `Subscription active: ${plan}`);
}
function endSubscription(provider, subId) {
  const u = get('SELECT id FROM users WHERE sub_provider=? AND sub_id=?', provider, subId);
  if (u) setPlan(u.id, 'free', null, null);
}

export async function createCheckout(user, plan) {
  if (!['starter', 'pro'].includes(plan)) throw new AppError('Choose the Starter or Pro plan.');
  const provider = billingProvider();
  if (!provider) throw new AppError('Payments are not set up yet. Please contact us to upgrade.', 503);

  if (provider === 'razorpay') {
    const planId = cfg.razorpay.plans[plan];
    if (!planId) throw new AppError('This plan is not available yet.', 503);
    const r = await fetch('https://api.razorpay.com/v1/subscriptions', {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(`${cfg.razorpay.keyId}:${cfg.razorpay.keySecret}`).toString('base64'),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ plan_id: planId, total_count: 60, customer_notify: 1, notes: { user_id: String(user.id), plan } }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.short_url) throw new AppError('Could not start checkout: ' + (j.error?.description || r.status), 502);
    return { url: j.short_url };
  }

  const price = cfg.stripe.prices[plan];
  if (!price) throw new AppError('This plan is not available yet.', 503);
  const r = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.stripe.secret}` },
    body: new URLSearchParams({
      mode: 'subscription',
      'line_items[0][price]': price,
      'line_items[0][quantity]': '1',
      success_url: `${cfg.baseUrl}/app#billing`,
      cancel_url: `${cfg.baseUrl}/app#billing`,
      client_reference_id: String(user.id),
      customer_email: user.email,
      'metadata[plan]': plan,
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.url) throw new AppError('Could not start checkout: ' + (j.error?.message || r.status), 502);
  return { url: j.url };
}

/** Both handlers return true when the signature was valid. Unsigned requests change nothing. */
export function razorpayWebhook(raw, signature) {
  const secret = cfg.razorpay.webhookSecret;
  if (!secret || !signature || !safeEqual(hmacHex(secret, raw), signature)) return false;
  const ev = JSON.parse(raw);
  const sub = ev.payload?.subscription?.entity;
  if (!sub) return true;
  if (['subscription.activated', 'subscription.charged'].includes(ev.event)) {
    if (sub.notes?.user_id && ['starter', 'pro'].includes(sub.notes.plan)) setPlan(sub.notes.user_id, sub.notes.plan, 'razorpay', sub.id);
  } else if (['subscription.cancelled', 'subscription.halted', 'subscription.completed', 'subscription.expired'].includes(ev.event)) {
    endSubscription('razorpay', sub.id);
  }
  return true;
}

export function stripeWebhook(raw, header) {
  const secret = cfg.stripe.webhookSecret;
  const parts = Object.fromEntries(String(header || '').split(',').map((p) => p.split('=')));
  if (!secret || !parts.t || !parts.v1 || !safeEqual(hmacHex(secret, `${parts.t}.${raw}`), parts.v1)) return false;
  if (Math.abs(Date.now() / 1000 - Number(parts.t)) > 300) return false; // replayed
  const ev = JSON.parse(raw), o = ev.data?.object || {};
  if (ev.type === 'checkout.session.completed' && o.client_reference_id && ['starter', 'pro'].includes(o.metadata?.plan)) {
    setPlan(o.client_reference_id, o.metadata.plan, 'stripe', o.subscription);
  } else if (ev.type === 'customer.subscription.deleted') {
    endSubscription('stripe', o.id);
  }
  return true;
}
