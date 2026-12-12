begin;

-- 1. Bloqueio de sessões anônimas nas ações autenticadas (reforço no servidor).
create or replace function public.is_authenticated_non_anonymous()
returns boolean
language sql
stable
set search_path = '' as $$
  select auth.uid() is not null
    and coalesce((auth.jwt()->>'is_anonymous')::boolean, false) = false;
$$;

revoke all on function public.is_authenticated_non_anonymous() from public, anon;
grant execute on function public.is_authenticated_non_anonymous() to authenticated;

-- 2. Proteção das colunas privilegiadas e limite de tamanho de metadata em profiles.
create or replace function public.protect_profile_privileged_columns()
returns trigger
language plpgsql
security definer
set search_path = '' as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    new.tipo_usuario := old.tipo_usuario;
    new.status := old.status;
  end if;
  if octet_length(coalesce(new.metadata, '{}'::jsonb)::text) > 262144 then
    raise exception 'Os dados do perfil excederam o tamanho máximo permitido.' using errcode = '22023';
  end if;
  return new;
end;
$$;

revoke all on function public.protect_profile_privileged_columns() from public, anon, authenticated;

create trigger protect_profile_privileged_columns
before update on public.profiles
for each row execute function public.protect_profile_privileged_columns();

-- 3. Sorteio e limite de questões no servidor (impede vazamento do banco inteiro em 1 tentativa).
create or replace function public.sample_simulado_questions(questions jsonb, max_questions integer default 20)
returns jsonb
language plpgsql
volatile
set search_path = '' as $$
declare
  v_limit integer := greatest(1, least(200, coalesce(max_questions, 20)));
  v_has_blocks boolean;
  v_result jsonb;
begin
  select exists(
    select 1
    from jsonb_array_elements(coalesce(questions, '[]'::jsonb)) as q
    where nullif(btrim(coalesce(q->>'bloco', q->'metadata'->>'bloco', '')), '') is not null
  ) into v_has_blocks;

  if v_has_blocks then
    with parsed as (
      select
        q,
        btrim(coalesce(q->>'bloco', q->'metadata'->>'bloco', '')) as bloco
      from jsonb_array_elements(coalesce(questions, '[]'::jsonb)) as q
      where nullif(btrim(coalesce(q->>'bloco', q->'metadata'->>'bloco', '')), '') is not null
    ),
    ranked as (
      select
        q,
        bloco,
        row_number() over (partition by bloco order by random()) as rn
      from parsed
    )
    select coalesce(
      jsonb_agg(
        q
        order by
          case when bloco ~ '^\d+$' then lpad(bloco, 10, '0') else bloco end,
          rn
      ),
      '[]'::jsonb
    )
    into v_result
    from ranked
    where rn <= 20;

    return coalesce(v_result, '[]'::jsonb);
  end if;

  select coalesce(jsonb_agg(q), '[]'::jsonb)
  into v_result
  from (
    select q
    from jsonb_array_elements(coalesce(questions, '[]'::jsonb)) as q
    order by random()
    limit v_limit
  ) sampled;

  return coalesce(v_result, '[]'::jsonb);
end;
$$;

revoke all on function public.sample_simulado_questions(jsonb, integer) from public, anon, authenticated;

-- 4. start_simulado_attempt_v2 com bloqueio de anônimos, validação de modo e sorteio no servidor.
create or replace function public.start_simulado_attempt_v2(
  identifier text,
  p_modo text default 'prova',
  p_qtd integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  item public.simulados;
  source_questions jsonb;
  filtered_questions jsonb;
  sampled_questions jsonb;
  v_unlimited boolean;
  v_is_personalizado boolean := lower(coalesce(p_modo, 'prova')) = 'personalizado';
  v_target_count integer;
  v_row public.free_simulado_quotas;
  v_disp integer := 2;
  v_last timestamptz := null;
  v_elapsed_sec double precision := 0;
  v_interval_sec constant double precision := 216000; -- 60 horas
  v_gained integer := 0;
  v_ms_next bigint := 0;
begin
  if not public.is_authenticated_non_anonymous() then
    raise exception 'Entre com sua conta Google para iniciar este simulado.' using errcode = '42501';
  end if;

  select * into item from public.simulados where id::text = identifier or slug = identifier limit 1;
  if item.id is null or (item.status <> 'publicado' and not public.is_admin()) then
    raise exception 'Simulado indisponível';
  end if;

  if item.question_bank_id is not null then
    select coalesce(qb.questoes, '[]'::jsonb) into source_questions
    from public.question_banks qb
    where qb.id = item.question_bank_id;
  else
    source_questions := coalesce(item.questoes, '[]'::jsonb);
  end if;

  filtered_questions := public.filter_simulado_questions(coalesce(source_questions, '[]'::jsonb), item.configuracao->'filtros');
  if jsonb_array_length(filtered_questions) = 0 then
    raise exception 'Este simulado ainda não possui questões cadastradas.';
  end if;

  v_unlimited := public.can_access_simulado(item.id);
  if v_is_personalizado and not v_unlimited then
    raise exception 'O Modo Simulado Personalizado é exclusivo para assinantes Matéria Premium.' using errcode = '42501';
  end if;
  if v_is_personalizado and coalesce((item.configuracao->>'incluir_modo_personalizado')::boolean, true) = false then
    raise exception 'Este simulado permite apenas o Modo Prova.' using errcode = '42501';
  end if;

  if v_unlimited then
    v_target_count := case
      when v_is_personalizado then greatest(1, least(100, coalesce(p_qtd, 10)))
      else greatest(1, least(100, coalesce(nullif(item.configuracao->>'questoes_banca', '')::integer, 20)))
    end;
    sampled_questions := public.sample_simulado_questions(filtered_questions, v_target_count);
    return jsonb_build_object(
      'questions', sampled_questions,
      'quota', jsonb_build_object(
        'is_unlimited', true,
        'disponiveis', 2,
        'ultima_renovacao_ms', null,
        'ms_para_proxima', 0
      )
    );
  end if;

  insert into public.free_simulado_quotas(user_id, disponiveis, ultima_renovacao_at, updated_at)
  values (v_uid, 2, null, v_now)
  on conflict (user_id) do nothing;

  select * into v_row
  from public.free_simulado_quotas
  where user_id = v_uid
  for update;

  v_disp := greatest(0, least(2, v_row.disponiveis));
  v_last := v_row.ultima_renovacao_at;

  if v_disp < 2 then
    if v_last is null or v_last > v_now then
      v_last := v_now;
    else
      v_elapsed_sec := extract(epoch from (v_now - v_last));
      v_gained := floor(v_elapsed_sec / v_interval_sec)::integer;
      if v_gained > 0 then
        v_disp := least(2, v_disp + v_gained);
        if v_disp >= 2 then
          v_last := null;
        else
          v_last := v_last + make_interval(secs => v_gained * v_interval_sec);
        end if;
      end if;
    end if;
  end if;

  if v_disp <= 0 then
    raise exception 'Você atingiu o limite de 2 simulados do plano grátis. Aguarde a renovação ou assine o Matéria Premium.' using errcode = '42501';
  end if;

  v_disp := v_disp - 1;
  if v_last is null then
    v_last := v_now;
  end if;

  update public.free_simulado_quotas
  set disponiveis = v_disp,
      ultima_renovacao_at = v_last,
      updated_at = v_now
  where user_id = v_uid;

  v_ms_next := greatest(0, ceil((v_interval_sec - extract(epoch from (v_now - v_last))) * 1000)::bigint);
  v_target_count := greatest(1, least(80, coalesce(nullif(item.configuracao->>'questoes_banca', '')::integer, 20)));
  sampled_questions := public.sample_simulado_questions(filtered_questions, v_target_count);

  return jsonb_build_object(
    'questions', public.strip_question_explanations(sampled_questions),
    'quota', jsonb_build_object(
      'is_unlimited', false,
      'disponiveis', v_disp,
      'ultima_renovacao_ms', floor(extract(epoch from v_last) * 1000)::bigint,
      'ms_para_proxima', v_ms_next
    )
  );
end;
$$;

revoke all on function public.start_simulado_attempt_v2(text, text, integer) from public, anon;
grant execute on function public.start_simulado_attempt_v2(text, text, integer) to authenticated;

create or replace function public.start_simulado_attempt(identifier text)
returns jsonb
language sql
security definer
set search_path = '' as $$
  select public.start_simulado_attempt_v2(identifier, 'prova', null);
$$;

revoke all on function public.start_simulado_attempt(text) from public, anon;
grant execute on function public.start_simulado_attempt(text) to authenticated;

-- 5. Rate-limit anti-força-bruta em claim_coupon (máx. 5 tentativas inválidas a cada 15 min por conta).
create table if not exists public.coupon_claim_attempts (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  attempted_at timestamptz not null default now()
);

create index if not exists coupon_claim_attempts_user_time_idx
  on public.coupon_claim_attempts(user_id, attempted_at desc);

alter table public.coupon_claim_attempts enable row level security;
revoke all on public.coupon_claim_attempts from public, anon, authenticated;
grant all on public.coupon_claim_attempts to service_role;

create or replace function public.claim_coupon(p_codigo text)
returns jsonb
language plpgsql
security definer
set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_code text := upper(regexp_replace(coalesce(p_codigo, ''), '[^a-zA-Z0-9]', '', 'g'));
  v_now timestamptz := now();
  v_recent_failures integer := 0;
  v_coupon public.coupons;
  v_expira_ms bigint;
  v_expira_at timestamptz;
  v_limite integer;
  v_usados_meta integer;
  v_usados_tabela integer;
  v_usados integer;
  v_duracao integer;
  v_titulo text;
  v_inserted public.user_coupons;
begin
  if not public.is_authenticated_non_anonymous() then
    raise exception 'Entre com sua conta Google para resgatar um cupom.' using errcode = '42501';
  end if;

  if v_code = '' then
    return jsonb_build_object('ok', false, 'error', 'Informe um código de cupom válido.');
  end if;

  delete from public.coupon_claim_attempts
  where user_id = v_uid and attempted_at < v_now - interval '15 minutes';

  select count(*)::integer into v_recent_failures
  from public.coupon_claim_attempts
  where user_id = v_uid and attempted_at >= v_now - interval '15 minutes';

  if v_recent_failures >= 5 then
    return jsonb_build_object('ok', false, 'error', 'Muitas tentativas inválidas de cupom. Aguarde 15 minutos e tente novamente.');
  end if;

  select * into v_coupon
  from public.coupons
  where upper(codigo) = v_code
  for update;

  if v_coupon.id is null then
    insert into public.coupon_claim_attempts(user_id, attempted_at) values (v_uid, v_now);
    return jsonb_build_object('ok', false, 'error', 'Código de cupom inválido.');
  end if;

  if not v_coupon.ativo or coalesce((v_coupon.metadata->>'ativoParaObter')::boolean, true) = false then
    insert into public.coupon_claim_attempts(user_id, attempted_at) values (v_uid, v_now);
    return jsonb_build_object('ok', false, 'error', 'Este cupom está desativado.');
  end if;

  v_expira_ms := nullif(v_coupon.metadata->>'expiraEmMs', '')::bigint;
  v_expira_at := coalesce(
    v_coupon.valid_until,
    case when v_expira_ms is not null then to_timestamp(v_expira_ms / 1000.0) else null end
  );
  if v_expira_at is not null and v_now > v_expira_at then
    insert into public.coupon_claim_attempts(user_id, attempted_at) values (v_uid, v_now);
    return jsonb_build_object('ok', false, 'error', 'Este cupom expirou.');
  end if;

  if v_coupon.valid_from is not null and v_now < v_coupon.valid_from then
    insert into public.coupon_claim_attempts(user_id, attempted_at) values (v_uid, v_now);
    return jsonb_build_object('ok', false, 'error', 'Este cupom ainda não está disponível.');
  end if;

  if exists (
    select 1 from public.user_coupons
    where user_id = v_uid and coupon_id = v_coupon.id
  ) then
    return jsonb_build_object('ok', false, 'error', 'Você já adicionou este cupom à sua conta.');
  end if;

  v_limite := coalesce(v_coupon.limite_total, nullif(v_coupon.metadata->>'limiteUsos', '')::integer);
  v_usados_meta := coalesce(nullif(v_coupon.metadata->>'usosAtuais', '')::integer, 0);
  select count(*)::integer into v_usados_tabela
  from public.user_coupons
  where coupon_id = v_coupon.id;
  v_usados := greatest(v_usados_meta, v_usados_tabela);

  if v_limite is not null and v_usados >= v_limite then
    insert into public.coupon_claim_attempts(user_id, attempted_at) values (v_uid, v_now);
    return jsonb_build_object('ok', false, 'error', 'Este cupom está esgotado.');
  end if;

  v_duracao := case
    when v_coupon.tipo = 'premium' then nullif(v_coupon.metadata->>'duracaoDias', '')::integer
    else null
  end;

  v_titulo := coalesce(
    nullif(btrim(v_coupon.metadata->>'titulo'), ''),
    case
      when v_coupon.tipo = 'remover_premium' then
        'Voltar para o plano Grátis (' || v_coupon.codigo || ')'
      when v_coupon.tipo = 'premium' and v_duracao is not null and v_duracao > 0 then
        v_duracao::text || ' dias de Matéria Premium (' || v_coupon.codigo || ')'
      when v_coupon.tipo = 'premium' then
        'Matéria Premium Vitalício (' || v_coupon.codigo || ')'
      else
        v_coupon.codigo
    end
  );

  insert into public.user_coupons (
    user_id, coupon_id, codigo, tipo, titulo, duracao_dias, expira_em
  ) values (
    v_uid, v_coupon.id, v_coupon.codigo, v_coupon.tipo, v_titulo, v_duracao, v_expira_at
  )
  returning * into v_inserted;

  update public.coupons
  set metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('usosAtuais', v_usados + 1),
      updated_at = v_now
  where id = v_coupon.id;

  return jsonb_build_object(
    'ok', true,
    'id', v_inserted.id,
    'codigo', v_inserted.codigo,
    'tipo', v_inserted.tipo,
    'titulo', v_inserted.titulo,
    'duracaoDias', v_inserted.duracao_dias,
    'expira', case
      when v_inserted.tipo = 'remover_premium' then 'Volta para o plano Grátis'
      when v_inserted.duracao_dias is not null and v_inserted.duracao_dias > 0 then v_inserted.duracao_dias::text || ' dias de Premium'
      else 'Vitalício'
    end,
    'acaoTexto', case
      when v_inserted.tipo = 'premium' then 'ativar'
      when v_inserted.tipo = 'remover_premium' then 'aplicar'
      else 'usar'
    end,
    'usado', false
  );
end;
$$;

-- 6. activate_user_coupon: exige conta não anônima e protege assinaturas pagas do Stripe no remover_premium.
create or replace function public.activate_user_coupon(p_user_coupon_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_uc public.user_coupons;
  v_plan_id uuid;
  v_current_end timestamptz;
  v_start timestamptz;
  v_end timestamptz;
  v_removed_count integer := 0;
  v_has_stripe_sub boolean := false;
begin
  if not public.is_authenticated_non_anonymous() then
    raise exception 'Entre com sua conta Google para ativar seu cupom.' using errcode = '42501';
  end if;

  select * into v_uc
  from public.user_coupons
  where id = p_user_coupon_id and user_id = v_uid
  for update;

  if v_uc.id is null then
    raise exception 'Cupom não encontrado na sua conta.';
  end if;

  if v_uc.ativado_at is not null then
    raise exception 'Este cupom já foi utilizado.';
  end if;

  if v_uc.tipo = 'remover_premium' then
    update public.subscriptions s
    set status = 'canceled',
        canceled_at = v_now,
        current_period_end = least(coalesce(s.current_period_end, v_now), v_now),
        updated_at = v_now,
        metadata = coalesce(s.metadata, '{}'::jsonb) || jsonb_build_object('removed_by_coupon', v_uc.codigo)
    from public.plans p
    where s.plan_id = p.id
      and s.user_id = v_uid
      and s.provider <> 'stripe'
      and p.slug in ('materia-premium', 'materia-premium-semestral')
      and s.status in ('active', 'trialing');

    get diagnostics v_removed_count = row_count;

    select exists(
      select 1
      from public.subscriptions s
      join public.plans p on p.id = s.plan_id
      where s.user_id = v_uid
        and s.provider = 'stripe'
        and p.slug in ('materia-premium', 'materia-premium-semestral')
        and s.status in ('active', 'trialing')
        and s.current_period_end > v_now
    ) into v_has_stripe_sub;

    if v_removed_count = 0 and v_has_stripe_sub then
      raise exception 'Sua assinatura ativa é gerenciada pelo Stripe. Use "Gerenciar assinatura" para cancelar a cobrança recorrente.';
    end if;

    if v_uc.coupon_id is not null then
      insert into public.coupon_redemptions (coupon_id, user_id)
      values (v_uc.coupon_id, v_uid);
    end if;

    update public.user_coupons
    set ativado_at = v_now
    where id = v_uc.id;

    return jsonb_build_object(
      'activated', true,
      'tipo', 'remover_premium',
      'codigo', v_uc.codigo
    );
  end if;

  if v_uc.tipo <> 'premium' then
    raise exception 'Este tipo de cupom não pode ser ativado diretamente.';
  end if;

  select id into v_plan_id
  from public.plans
  where slug = 'materia-premium'
  limit 1;

  if v_plan_id is null then
    raise exception 'Plano Matéria Premium indisponível no sistema.';
  end if;

  select max(s.current_period_end) into v_current_end
  from public.subscriptions s
  join public.plans p on p.id = s.plan_id
  where s.user_id = v_uid
    and p.slug in ('materia-premium', 'materia-premium-semestral')
    and s.status in ('active', 'trialing')
    and s.current_period_end > v_now;

  v_start := greatest(v_now, coalesce(v_current_end, v_now));
  if v_uc.duracao_dias is not null and v_uc.duracao_dias > 0 then
    v_end := v_start + make_interval(days => v_uc.duracao_dias);
  else
    v_end := v_start + interval '100 years';
  end if;

  insert into public.subscriptions (
    user_id, plan_id, status, provider, provider_subscription_id,
    current_period_start, current_period_end, metadata
  ) values (
    v_uid,
    v_plan_id,
    'active',
    'coupon',
    'coupon:' || v_uc.id::text,
    v_now,
    v_end,
    jsonb_build_object(
      'coupon_code', v_uc.codigo,
      'coupon_id', v_uc.coupon_id,
      'user_coupon_id', v_uc.id,
      'duracao_dias', v_uc.duracao_dias
    )
  );

  if v_uc.coupon_id is not null then
    insert into public.coupon_redemptions (coupon_id, user_id)
    values (v_uc.coupon_id, v_uid);
  end if;

  update public.user_coupons
  set ativado_at = v_now
  where id = v_uc.id;

  return jsonb_build_object(
    'activated', true,
    'tipo', 'premium',
    'codigo', v_uc.codigo,
    'expiresAt', v_end
  );
end;
$$;

-- 7. Soma segura de dias de Matéria Premium (+31 dias Mensal / +183 dias Semestral) para webhook Stripe.
create or replace function public.grant_premium_days(
  p_user_id uuid,
  p_plan_slug text,
  p_days integer,
  p_provider text,
  p_provider_sub_id text,
  p_order_id uuid default null
)
returns timestamptz
language plpgsql
security definer
set search_path = '' as $$
declare
  v_now timestamptz := now();
  v_plan_id uuid;
  v_current_end timestamptz;
  v_start timestamptz;
  v_end timestamptz;
  v_existing_end timestamptz;
begin
  if p_days is null or p_days <= 0 or p_days > 366 then
    raise exception 'Quantidade de dias inválida.';
  end if;

  select current_period_end into v_existing_end
  from public.subscriptions
  where provider = p_provider and provider_subscription_id = p_provider_sub_id;

  if v_existing_end is not null then
    return v_existing_end;
  end if;

  select id into v_plan_id
  from public.plans
  where slug = p_plan_slug
  limit 1;

  if v_plan_id is null then
    raise exception 'Plano não encontrado.';
  end if;

  select max(s.current_period_end) into v_current_end
  from public.subscriptions s
  join public.plans p on p.id = s.plan_id
  where s.user_id = p_user_id
    and p.slug in ('materia-premium', 'materia-premium-semestral')
    and s.status in ('active', 'trialing')
    and s.current_period_end > v_now;

  v_start := greatest(v_now, coalesce(v_current_end, v_now));
  v_end := v_start + make_interval(days => p_days);

  insert into public.subscriptions (
    user_id, plan_id, status, provider, provider_subscription_id,
    current_period_start, current_period_end, metadata
  ) values (
    p_user_id,
    v_plan_id,
    'active',
    p_provider,
    p_provider_sub_id,
    v_now,
    v_end,
    jsonb_build_object(
      'days_added', p_days,
      'stripe_order_id', p_order_id
    )
  );

  return v_end;
end;
$$;

revoke all on function public.grant_premium_days(uuid, text, integer, text, text, uuid) from public, anon, authenticated;
grant execute on function public.grant_premium_days(uuid, text, integer, text, text, uuid) to service_role;

revoke all on function public.claim_coupon(text), public.activate_user_coupon(uuid) from public, anon;
grant execute on function public.claim_coupon(text), public.activate_user_coupon(uuid) to authenticated;

commit;
