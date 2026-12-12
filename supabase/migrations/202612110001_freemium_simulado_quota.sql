begin;

-- Controle seguro no servidor da cota gratuita: 1 simulado a cada 60 horas, teto de 2 acumulados.
create table if not exists public.free_simulado_quotas (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  disponiveis integer not null default 2 check (disponiveis between 0 and 2),
  ultima_renovacao_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.free_simulado_quotas enable row level security;

create policy free_simulado_quotas_own_read
  on public.free_simulado_quotas
  for select
  to authenticated
  using (user_id = auth.uid());

revoke all on public.free_simulado_quotas from public, anon, authenticated;
grant select on public.free_simulado_quotas to authenticated;
grant all on public.free_simulado_quotas to service_role;

create or replace function public.strip_question_explanations(questions jsonb)
returns jsonb
language sql
immutable
set search_path = '' as $$
  select coalesce(
    jsonb_agg(
      (q - 'comentario')
      || case
           when jsonb_typeof(q->'metadata') = 'object' then
             jsonb_build_object(
               'metadata',
               (q->'metadata') - 'Explicacao' - 'Justificativa' - 'justificativa' - 'comentario'
             )
           else '{}'::jsonb
         end
    ),
    '[]'::jsonb
  )
  from jsonb_array_elements(coalesce(questions, '[]'::jsonb)) as q;
$$;

revoke all on function public.strip_question_explanations(jsonb) from public, anon, authenticated;

create or replace function public.get_my_simulado_quota()
returns jsonb
language plpgsql
stable
security definer
set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_row public.free_simulado_quotas;
  v_disp integer := 2;
  v_last timestamptz := null;
  v_elapsed_sec double precision := 0;
  v_interval_sec constant double precision := 216000; -- 60 horas
  v_gained integer := 0;
  v_ms_next bigint := 0;
begin
  if v_uid is null then
    return jsonb_build_object(
      'is_unlimited', false,
      'disponiveis', 2,
      'ultima_renovacao_ms', null,
      'ms_para_proxima', 0
    );
  end if;

  if public.is_admin() or public.has_premium_access() then
    return jsonb_build_object(
      'is_unlimited', true,
      'disponiveis', 2,
      'ultima_renovacao_ms', null,
      'ms_para_proxima', 0
    );
  end if;

  select * into v_row from public.free_simulado_quotas where user_id = v_uid;
  if found then
    v_disp := greatest(0, least(2, v_row.disponiveis));
    v_last := v_row.ultima_renovacao_at;
  end if;

  if v_disp >= 2 then
    return jsonb_build_object(
      'is_unlimited', false,
      'disponiveis', 2,
      'ultima_renovacao_ms', null,
      'ms_para_proxima', 0
    );
  end if;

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

  if v_disp < 2 and v_last is not null then
    v_ms_next := greatest(0, ceil((v_interval_sec - extract(epoch from (v_now - v_last))) * 1000)::bigint);
  end if;

  return jsonb_build_object(
    'is_unlimited', false,
    'disponiveis', v_disp,
    'ultima_renovacao_ms', case when v_last is null then null else floor(extract(epoch from v_last) * 1000)::bigint end,
    'ms_para_proxima', v_ms_next
  );
end;
$$;

create or replace function public.start_simulado_attempt(identifier text)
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
  v_unlimited boolean;
  v_row public.free_simulado_quotas;
  v_disp integer := 2;
  v_last timestamptz := null;
  v_elapsed_sec double precision := 0;
  v_interval_sec constant double precision := 216000; -- 60 horas
  v_gained integer := 0;
  v_ms_next bigint := 0;
begin
  if v_uid is null then
    raise exception 'Faça login para iniciar este simulado' using errcode = '42501';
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
  if v_unlimited then
    return jsonb_build_object(
      'questions', filtered_questions,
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

  return jsonb_build_object(
    'questions', public.strip_question_explanations(filtered_questions),
    'quota', jsonb_build_object(
      'is_unlimited', false,
      'disponiveis', v_disp,
      'ultima_renovacao_ms', floor(extract(epoch from v_last) * 1000)::bigint,
      'ms_para_proxima', v_ms_next
    )
  );
end;
$$;

revoke all on function public.get_my_simulado_quota(), public.start_simulado_attempt(text) from public, anon;
grant execute on function public.get_my_simulado_quota(), public.start_simulado_attempt(text) to authenticated;

commit;
