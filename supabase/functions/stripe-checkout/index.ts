import { stripe, db, siteUrl, routes, cors, userFor, check } from '../_shared/stripe.ts';
import Stripe from 'npm:stripe@18.5.0';

Deno.serve(async req => {
  const headers = { ...cors(req), 'Content-Type': 'application/json' };
  if (req.method === 'OPTIONS') return new Response('ok', { headers });
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers });
  try {
    const user = await userFor(req);
    const { tipo, contentId, plano = 'mensal' } = await req.json();
    if (tipo !== 'premium' && tipo !== 'apostila') throw new Error('Produto inválido.');
    if (tipo === 'premium' && !['mensal', 'semestral'].includes(plano)) throw new Error('Plano inválido.');
    const planSlugs = ['materia-premium', 'materia-premium-semestral'];
    const RENEW_WINDOW_MS = 32 * 24 * 60 * 60 * 1000;
    if (tipo === 'premium') {
      const { data: active } = check(await db.from('subscriptions').select('id,provider,current_period_end,plans!inner(slug)').eq('user_id',user.id).in('plans.slug',planSlugs).in('status',['active','trialing']).gt('current_period_end',new Date().toISOString()));
      const maxEndMs = (active || []).reduce((max, row) => Math.max(max, Date.parse(row.current_period_end || '') || 0), 0);
      const remainingMs = maxEndMs - Date.now();
      if (remainingMs > RENEW_WINDOW_MS) {
        const remainingDays = Math.ceil(remainingMs / (24 * 60 * 60 * 1000));
        return Response.json({
          code: 'PREMIUM_ACTIVE',
          error: `Você ainda tem ${remainingDays} dias de Matéria Premium. A renovação ou troca de plano é liberada quando faltarem no máximo 32 dias.`,
        }, { status: 409, headers });
      }
    }
    const table = tipo === 'premium' ? 'plans' : 'apostilas';
    let query = db.from(table).select('*');
    query = tipo === 'premium' ? query.eq('slug', plano === 'semestral' ? planSlugs[1] : planSlugs[0]).eq('ativo',true) : query.eq('id',contentId).eq('status','publicado');
    const { data: product } = check(await query.maybeSingle());
    if (!product) throw new Error('Este produto está indisponível para compra.');
    if (!Number.isInteger(product.preco_centavos) || product.preco_centavos <= 0) throw new Error('Este produto ainda não tem preço configurado.');
    const daysToAdd = tipo === 'premium' ? (plano === 'semestral' ? 183 : 31) : 0;
    if (tipo === 'apostila') {
      const access = db.from('user_apostilas').select('id').eq('user_id',user.id).eq('apostila_id',product.id).is('revoked_at',null)
        .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`);
      const { data: owned } = check(await access.limit(1));
      if (owned?.length) throw new Error('Você já tem acesso a este conteúdo. Atualize a página.');
    }
    const { data: existing } = check(await db.from('payment_customers').select('provider_customer_id').eq('user_id',user.id).eq('provider','stripe').maybeSingle());
    let customerId = existing?.provider_customer_id;
    let recreated = false;
    if (customerId) {
      try {
        const retrieved = await stripe.customers.retrieve(customerId);
        if ('deleted' in retrieved && retrieved.deleted) {
          customerId = undefined;
          recreated = true;
        }
      } catch (err) {
        if (err instanceof Stripe.errors.StripeInvalidRequestError && err.code === 'resource_missing') {
          customerId = undefined;
          recreated = true;
        } else {
          throw err;
        }
      }
    }
    if (!customerId) {
      const customer = await stripe.customers.create(
        { email: user.email, metadata: { user_id: user.id, application: 'materia' } },
        { idempotencyKey: recreated ? `materia-customer-${user.id}-${crypto.randomUUID()}` : `materia-customer-${user.id}` },
      );
      customerId = customer.id;
      check(await db.from('payment_customers').upsert({ user_id: user.id, provider: 'stripe', provider_customer_id: customerId }, { onConflict:'user_id,provider' }));
    }
    const { data: order } = check(await db.from('stripe_checkout_orders').insert({ user_id:user.id,tipo,total_centavos:product.preco_centavos,currency:'brl',
      ...(tipo === 'premium' ? { plan_id:product.id } : { apostila_id:product.id }) }).select('id').single());
    const session = await stripe.checkout.sessions.create({
      mode: tipo === 'premium' ? 'subscription' : 'payment', customer: customerId, client_reference_id:user.id,
      success_url:`${siteUrl()}/?checkout=success&session_id={CHECKOUT_SESSION_ID}#${tipo === 'apostila' ? routes.biblioteca : routes.simulados}`,
      cancel_url:`${siteUrl()}/?checkout=canceled#${tipo === 'apostila' ? routes.apostila : routes.simulados}`,
      metadata:{ order_id:order!.id, application:'materia', ...(tipo === 'premium' ? { days_to_add: String(daysToAdd), plan_slug: product.slug } : {}) }, payment_method_types:['card'],
      ...(tipo === 'premium' ? { subscription_data:{ metadata:{ application:'materia',user_id:user.id,plan_id:product.id,plan_slug:product.slug,days_to_add:String(daysToAdd) } } } : {}),
      line_items:[{ quantity:1, price_data:{ currency:'brl',unit_amount:product.preco_centavos,product_data:{ name:product.nome || product.titulo },
        ...(tipo === 'premium' ? { recurring:{ interval:'month' as const, interval_count:product.intervalo_quantidade } } : {}) } }],
    }, { idempotencyKey:`materia-checkout-${order!.id}` });
    check(await db.from('stripe_checkout_orders').update({ checkout_session_id:session.id }).eq('id',order!.id));
    return Response.json({ url:session.url }, { headers });
  } catch (error) {
    if (error instanceof Error && !(error instanceof Stripe.errors.StripeError)) {
      return Response.json({ error: error.message }, { status: 400, headers });
    }
    console.error('Falha ao criar checkout', error instanceof Stripe.errors.StripeError
      ? { type: error.type, code: error.code, requestId: error.requestId }
      : error);
    return Response.json({ error: 'O serviço de pagamento está indisponível no momento. Tente novamente.' }, { status: 502, headers });
  }
});
