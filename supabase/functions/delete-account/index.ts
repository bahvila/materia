import { stripe, db, cors, userFor, check } from '../_shared/stripe.ts';

async function sha256Hex(value: string): Promise<string> {
  const encoded = new TextEncoder().encode(value.trim().toLowerCase());
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

Deno.serve(async (req) => {
  const headers = { ...cors(req), 'Content-Type': 'application/json' };
  if (req.method === 'OPTIONS') return new Response('ok', { headers });
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers });

  try {
    const user = await userFor(req);
    const body = await req.json().catch(() => ({}));
    const rawMotivos = Array.isArray(body?.motivos) ? body.motivos : [];
    const motivos = [...new Set(
      rawMotivos
        .map((m: unknown) => String(m || '').trim())
        .filter((m: string) => m.length > 0 && m.length <= 160),
    )].slice(0, 10);
    const detalhesRaw = typeof body?.detalhes === 'string' ? body.detalhes.trim().slice(0, 1000) : '';
    const detalhes = detalhesRaw || null;

    if (!motivos.length && !detalhes) {
      return Response.json(
        { error: 'Selecione pelo menos um motivo antes de confirmar a exclusão da conta.' },
        { status: 400, headers },
      );
    }

    const { data: profile } = check(
      await db.from('profiles').select('tipo_usuario, email').eq('id', user.id).maybeSingle(),
    );
    if (profile && ['admin', 'super_admin'].includes(String(profile.tipo_usuario || ''))) {
      return Response.json(
        { error: 'Contas administrativas não podem ser excluídas diretamente pelo portal.' },
        { status: 403, headers },
      );
    }

    // Identifica o plano atual antes de remover as assinaturas
    const nowIso = new Date().toISOString();
    const { data: activeSubs } = check(
      await db
        .from('subscriptions')
        .select('id, provider, provider_subscription_id, current_period_end, plans(slug)')
        .eq('user_id', user.id)
        .in('status', ['active', 'trialing'])
        .gt('current_period_end', nowIso),
    );

    let planoAnterior = 'Grátis';
    for (const sub of activeSubs || []) {
      const planSlug = Array.isArray(sub.plans) ? sub.plans[0]?.slug : (sub.plans as { slug?: string } | null)?.slug;
      if (sub.provider === 'stripe') {
        planoAnterior = planSlug === 'materia-premium-semestral' ? 'Semestral' : 'Mensal';
      } else if (planoAnterior === 'Grátis') {
        planoAnterior = 'Cupom Premium';
      }
      if (sub.provider === 'stripe' && sub.provider_subscription_id) {
        try {
          await stripe.subscriptions.cancel(String(sub.provider_subscription_id));
        } catch { /* assinatura já cancelada na Stripe */ }
      }
    }

    // Garante cancelamento de qualquer assinatura Stripe ativa/trialing vinculada ao customer
    const { data: customerRow } = check(
      await db
        .from('payment_customers')
        .select('provider_customer_id')
        .eq('user_id', user.id)
        .eq('provider', 'stripe')
        .maybeSingle(),
    );
    if (customerRow?.provider_customer_id) {
      for (const status of ['active', 'trialing'] as const) {
        try {
          const list = await stripe.subscriptions.list({
            customer: String(customerRow.provider_customer_id),
            status,
            limit: 10,
          });
          for (const sub of list.data || []) {
            if (sub.metadata?.application === 'materia') {
              await stripe.subscriptions.cancel(sub.id).catch(() => {});
            }
          }
        } catch { /* cliente ausente ou já removido na Stripe */ }
      }
    }

    // Preserva apenas cooldown anônimo de cota gratuita (hash SHA-256) se havia usos consumidos
    const emailParaHash = user.email || profile?.email || '';
    if (emailParaHash) {
      const { data: quotaRow } = check(
        await db
          .from('free_simulado_quotas')
          .select('disponiveis, ultima_renovacao_at')
          .eq('user_id', user.id)
          .maybeSingle(),
      );
      if (quotaRow && typeof quotaRow.disponiveis === 'number' && quotaRow.disponiveis < 2) {
        const emailHash = await sha256Hex(emailParaHash);
        await db.from('deleted_quota_cooldowns').upsert({
          email_hash: emailHash,
          disponiveis: Math.max(0, Math.min(2, quotaRow.disponiveis)),
          ultima_renovacao_at: quotaRow.ultima_renovacao_at || nowIso,
          updated_at: nowIso,
        }, { onConflict: 'email_hash' });
      }
    }

    // Remove definitivamente a conta do Supabase Auth (dispara cascade no perfil e dados pessoais)
    const { error: deleteErr } = await db.auth.admin.deleteUser(user.id);
    if (deleteErr) throw deleteErr;

    // Registra apenas os motivos, plano anterior e data/hora no histórico de cancelamentos
    check(
      await db.from('account_cancellations').insert({
        motivos,
        detalhes,
        plano_anterior: planoAnterior,
        deleted_at: new Date().toISOString(),
      }),
    );

    return Response.json({ ok: true }, { headers });
  } catch (error) {
    console.error('Falha ao excluir conta', error);
    const message = error instanceof Error ? error.message : 'Não foi possível excluir a conta.';
    return Response.json({ error: message }, { status: 400, headers });
  }
});
