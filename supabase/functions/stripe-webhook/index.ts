import Stripe from 'npm:stripe@18.5.0';
import { stripe, db, check, syncSubscription } from '../_shared/stripe.ts';

async function resolvePaymentIntentFromInvoice(invoiceRef: string | Stripe.Invoice | null | undefined): Promise<string | null> {
  const invoiceId = typeof invoiceRef === 'string' ? invoiceRef : invoiceRef?.id;
  if (!invoiceId) return null;
  try {
    const payments = await stripe.invoicePayments.list({ invoice: invoiceId, limit: 3 });
    for (const item of payments.data || []) {
      const pi = item.payment?.payment_intent;
      if (typeof pi === 'string' && pi) return pi;
      if (pi && typeof pi === 'object' && pi.id) return pi.id;
    }
  } catch { /* fallback para campo legado */ }
  try {
    const invoice = await stripe.invoices.retrieve(invoiceId) as Stripe.Invoice & { payment_intent?: string | Stripe.PaymentIntent | null };
    if (typeof invoice.payment_intent === 'string' && invoice.payment_intent) return invoice.payment_intent;
    if (invoice.payment_intent && typeof invoice.payment_intent === 'object' && invoice.payment_intent.id) return invoice.payment_intent.id;
  } catch { /* sem payment_intent */ }
  return null;
}

async function resolveSubscriptionFromCharge(charge: Stripe.Charge): Promise<string | null> {
  const legacyInvoice = (charge as Stripe.Charge & { invoice?: string | Stripe.Invoice | null }).invoice;
  let invoiceId = typeof legacyInvoice === 'string' ? legacyInvoice : legacyInvoice?.id || null;

  const intentId = typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id || null;
  if (!invoiceId && intentId) {
    try {
      const list = await stripe.invoicePayments.list({
        payment: { type: 'payment_intent', payment_intent: intentId },
        limit: 1,
      });
      const inv = list.data?.[0]?.invoice;
      invoiceId = typeof inv === 'string' ? inv : inv?.id || null;
    } catch { /* ignora erro de listagem */ }
  }

  if (!invoiceId) return null;
  const invoice = await stripe.invoices.retrieve(invoiceId) as Stripe.Invoice & { subscription?: string | Stripe.Subscription | null };
  const sub = invoice.parent?.subscription_details?.subscription ?? invoice.subscription;
  if (typeof sub === 'string' && sub) return sub;
  if (sub && typeof sub === 'object' && sub.id) return sub.id;
  return null;
}

async function revokeSubscriptionById(subscriptionId: string) {
  const sub = await stripe.subscriptions.retrieve(subscriptionId);
  const { data: dbRow } = check(await db.from('subscriptions').select('id').eq('provider', 'stripe').eq('provider_subscription_id', subscriptionId).maybeSingle());
  if (sub.metadata?.application !== 'materia' && !dbRow) return;

  if (!['canceled', 'incomplete_expired'].includes(sub.status)) {
    try {
      await stripe.subscriptions.cancel(subscriptionId);
    } catch { /* assinatura já cancelada na Stripe */ }
  }
  const nowIso = new Date().toISOString();
  check(await db.from('subscriptions').update({
    status: 'canceled',
    canceled_at: nowIso,
    updated_at: nowIso,
  }).eq('provider', 'stripe').eq('provider_subscription_id', subscriptionId));
}

async function revokeChargeAccess(charge: Stripe.Charge) {
  const intentId = typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id || null;
  if (intentId) {
    const { data: order } = check(await db.from('stripe_checkout_orders').select('*').eq('payment_intent_id', intentId).maybeSingle());
    if (order) {
      check(await db.rpc('fulfill_stripe_order', {
        order_uuid: order.id,
        session_id: order.checkout_session_id,
        intent_id: intentId,
        amount: order.total_centavos,
        currency_code: order.currency,
        refund: true,
      }));
    }
  }

  const subscriptionId = await resolveSubscriptionFromCharge(charge);
  if (subscriptionId) {
    await revokeSubscriptionById(subscriptionId);
  }
}

Deno.serve(async req => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status:405 });
  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(await req.text(), req.headers.get('stripe-signature') || '', Deno.env.get('STRIPE_WEBHOOK_SECRET')!, undefined, Stripe.createSubtleCryptoProvider());
  } catch { return new Response('Invalid signature', { status:400 }); }
  try {
    const { data: processed } = check(await db.from('payment_webhook_events').select('status').eq('provider','stripe').eq('provider_event_id',event.id).maybeSingle());
    if (processed?.status === 'processed') return Response.json({ received:true });
    if (['checkout.session.completed','checkout.session.async_payment_succeeded'].includes(event.type)) {
      const session = await stripe.checkout.sessions.retrieve((event.data.object as Stripe.Checkout.Session).id);
      if (session.metadata?.application === 'materia' && session.payment_status === 'paid') {
        const { data: order } = check(await db.from('stripe_checkout_orders').select('*').eq('id',session.metadata.order_id).single());
        if (order!.user_id !== session.client_reference_id) throw new Error('User mismatch');
        let refunded = false;
        let resolvedIntentId: string | null = session.payment_intent ? String(session.payment_intent) : null;
        if (!resolvedIntentId && session.invoice) {
          resolvedIntentId = await resolvePaymentIntentFromInvoice(session.invoice);
        }
        if (resolvedIntentId) {
          const intent = await stripe.paymentIntents.retrieve(resolvedIntentId, { expand:['latest_charge'] });
          const charge = intent.latest_charge as Stripe.Charge | null;
          refunded = Boolean(charge?.refunded);
        }
        check(await db.rpc('fulfill_stripe_order',{ order_uuid:order!.id,session_id:session.id,intent_id:resolvedIntentId,amount:session.amount_total,currency_code:session.currency,refund:refunded }));
        if (session.subscription) {
          if (refunded) {
            await revokeSubscriptionById(String(session.subscription));
          } else {
            const daysToAdd = Number(session.metadata?.days_to_add || 0) || undefined;
            await syncSubscription(String(session.subscription), { daysToAdd });
          }
        }
      }
    } else if (event.type.startsWith('customer.subscription.')) {
      await syncSubscription((event.data.object as Stripe.Subscription).id);
    } else if (['invoice.paid','invoice.payment_failed'].includes(event.type)) {
      const invoice = event.data.object as Stripe.Invoice;
      const subscription = invoice.parent?.subscription_details?.subscription;
      if (subscription) await syncSubscription(String(subscription));
    } else if (event.type === 'charge.refunded') {
      const charge = await stripe.charges.retrieve((event.data.object as Stripe.Charge).id);
      if (charge.refunded || (charge.amount > 0 && charge.amount_refunded >= charge.amount)) {
        await revokeChargeAccess(charge);
      }
    } else if (event.type === 'charge.dispute.created') {
      const dispute = event.data.object as Stripe.Dispute;
      const chargeId = typeof dispute.charge === 'string' ? dispute.charge : dispute.charge?.id;
      if (chargeId) {
        const charge = await stripe.charges.retrieve(chargeId);
        await revokeChargeAccess(charge);
      }
    }
    check(await db.from('payment_webhook_events').upsert({ provider:'stripe',provider_event_id:event.id,event_type:event.type,payload:event,status:'processed',processed_at:new Date().toISOString() },{ onConflict:'provider,provider_event_id' }));
    return Response.json({ received:true });
  } catch {
    // Non-2xx instructs Stripe to retry. Never acknowledge a failed grant.
    console.error('Stripe event processing failed',event.id,event.type);
    return new Response('Processing failed', { status:500 });
  }
});
