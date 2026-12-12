-- Permite configurar cupons que um mesmo usuário pode obter várias vezes
-- (cada obtenção conta como 1 uso no limite total do cupom).
begin;

-- Remove a trava de unicidade (user_id, coupon_id) da tabela user_coupons;
-- a regra de uso único vs. múltiplos usos passa a ser aplicada atomicamente em claim_coupon() sob FOR UPDATE.
do $$
declare
  v_constraint text;
begin
  select c.conname into v_constraint
  from pg_constraint c
  join pg_class t on t.oid = c.conrelid
  join pg_namespace n on n.oid = t.relnamespace
  where n.nspname = 'public'
    and t.relname = 'user_coupons'
    and c.contype = 'u'
    and (
      select array_agg(a.attname::text order by a.attname)
      from unnest(c.conkey) k
      join pg_attribute a on a.attrelid = t.oid and a.attnum = k
    ) = array['coupon_id', 'user_id'];

  if v_constraint is not null then
    execute format('alter table public.user_coupons drop constraint %I', v_constraint);
  end if;
end $$;

create index if not exists user_coupons_user_coupon_idx
  on public.user_coupons(user_id, coupon_id);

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
  v_multi_uso boolean := false;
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

  v_multi_uso := coalesce((v_coupon.metadata->>'permitirMultiplosUsos')::boolean, false);

  if not v_multi_uso and exists (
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

revoke all on function public.claim_coupon(text) from public, anon;
grant execute on function public.claim_coupon(text) to authenticated;

commit;
