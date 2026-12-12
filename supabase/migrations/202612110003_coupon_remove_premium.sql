begin;

-- Suporte a cupons do tipo 'remover_premium', que cancelam o acesso Premium ativo e retornam a conta ao plano Grátis.
create or replace function public.get_my_coupons()
returns jsonb
language sql
stable
security definer
set search_path = '' as $$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', uc.id,
        'codigo', uc.codigo,
        'tipo', uc.tipo,
        'titulo', uc.titulo,
        'duracaoDias', uc.duracao_dias,
        'expira', case
          when uc.tipo = 'remover_premium' then 'Volta para o plano Grátis'
          when uc.duracao_dias is not null and uc.duracao_dias > 0 then uc.duracao_dias::text || ' dias de Premium'
          else 'Vitalício'
        end,
        'acaoTexto', case
          when uc.tipo = 'premium' then 'ativar'
          when uc.tipo = 'remover_premium' then 'aplicar'
          else 'usar'
        end,
        'usado', uc.ativado_at is not null,
        'ativadoEm', uc.ativado_at,
        'criadoEm', uc.created_at
      )
      order by uc.created_at desc
    ),
    '[]'::jsonb
  )
  from public.user_coupons uc
  where uc.user_id = auth.uid();
$$;

create or replace function public.claim_coupon(p_codigo text)
returns jsonb
language plpgsql
security definer
set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_code text := upper(regexp_replace(coalesce(p_codigo, ''), '[^a-zA-Z0-9]', '', 'g'));
  v_now timestamptz := now();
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
  if v_uid is null then
    raise exception 'Faça login para resgatar um cupom.' using errcode = '42501';
  end if;

  if v_code = '' then
    raise exception 'Informe um código de cupom válido.';
  end if;

  select * into v_coupon
  from public.coupons
  where upper(codigo) = v_code
  for update;

  if v_coupon.id is null then
    raise exception 'Código de cupom inválido.';
  end if;

  if not v_coupon.ativo or coalesce((v_coupon.metadata->>'ativoParaObter')::boolean, true) = false then
    raise exception 'Este cupom está desativado.';
  end if;

  v_expira_ms := nullif(v_coupon.metadata->>'expiraEmMs', '')::bigint;
  v_expira_at := coalesce(
    v_coupon.valid_until,
    case when v_expira_ms is not null then to_timestamp(v_expira_ms / 1000.0) else null end
  );
  if v_expira_at is not null and v_now > v_expira_at then
    raise exception 'Este cupom expirou.';
  end if;

  if v_coupon.valid_from is not null and v_now < v_coupon.valid_from then
    raise exception 'Este cupom ainda não está disponível.';
  end if;

  if exists (
    select 1 from public.user_coupons
    where user_id = v_uid and coupon_id = v_coupon.id
  ) then
    raise exception 'Você já adicionou este cupom à sua conta.';
  end if;

  v_limite := coalesce(v_coupon.limite_total, nullif(v_coupon.metadata->>'limiteUsos', '')::integer);
  v_usados_meta := coalesce(nullif(v_coupon.metadata->>'usosAtuais', '')::integer, 0);
  select count(*)::integer into v_usados_tabela
  from public.user_coupons
  where coupon_id = v_coupon.id;
  v_usados := greatest(v_usados_meta, v_usados_tabela);

  if v_limite is not null and v_usados >= v_limite then
    raise exception 'Este cupom está esgotado.';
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
begin
  if v_uid is null then
    raise exception 'Faça login para ativar seu cupom.' using errcode = '42501';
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
      and p.slug in ('materia-premium', 'materia-premium-semestral')
      and s.status in ('active', 'trialing');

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

revoke all on function public.get_my_coupons(), public.claim_coupon(text), public.activate_user_coupon(uuid) from public, anon;
grant execute on function public.get_my_coupons(), public.claim_coupon(text), public.activate_user_coupon(uuid) to authenticated;

commit;
