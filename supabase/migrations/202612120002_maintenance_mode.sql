-- Modo manutenção agendado e manual + bloqueio antecipado de novos simulados
-- Migração 100% aditiva e não destrutiva.
begin;

create table if not exists public.platform_settings (
  id text primary key default 'global' check (id = 'global'),
  maintenance_active boolean not null default false,
  maintenance_scheduled_at timestamptz null,
  block_simulados_hours_before integer not null default 0 check (block_simulados_hours_before >= 0 and block_simulados_hours_before <= 168),
  home_notice_text text not null default '' check (char_length(home_notice_text) <= 2000),
  maintenance_title text not null default 'MATÉRIA EM MANUTENÇÃO' check (char_length(maintenance_title) <= 120),
  maintenance_subtitle text not null default 'VOLTAMOS LOGO' check (char_length(maintenance_subtitle) <= 120),
  maintenance_footer text not null default 'agradecemos a compreensão' check (char_length(maintenance_footer) <= 240),
  updated_at timestamptz not null default now(),
  updated_by uuid null references public.profiles(id) on delete set null
);

insert into public.platform_settings (id)
values ('global')
on conflict (id) do nothing;

alter table public.platform_settings enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'platform_settings'
      and policyname = 'platform_settings_public_read'
  ) then
    create policy platform_settings_public_read on public.platform_settings
      for select to anon, authenticated
      using (true);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'platform_settings'
      and policyname = 'platform_settings_admin_write'
  ) then
    create policy platform_settings_admin_write on public.platform_settings
      for all to authenticated
      using (public.is_admin())
      with check (public.is_admin());
  end if;
end $$;

revoke all on public.platform_settings from public, anon, authenticated;
grant select on public.platform_settings to anon, authenticated;
grant insert, update on public.platform_settings to authenticated;
grant all on public.platform_settings to service_role;

-- Retorna o estado atual de manutenção calculado pelo relógio real do servidor
create or replace function public.get_maintenance_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_cfg public.platform_settings;
  v_block_starts_at timestamptz := null;
  v_in_maintenance boolean := false;
  v_simulados_blocked boolean := false;
  v_has_notice boolean := false;
  v_phase text := 'normal';
begin
  select * into v_cfg from public.platform_settings where id = 'global' limit 1;

  if v_cfg.id is null then
    return jsonb_build_object(
      'maintenance_active', false,
      'maintenance_scheduled_at', null,
      'block_simulados_hours_before', 0,
      'block_starts_at', null,
      'home_notice_text', '',
      'maintenance_title', 'MATÉRIA EM MANUTENÇÃO',
      'maintenance_subtitle', 'VOLTAMOS LOGO',
      'maintenance_footer', 'agradecemos a compreensão',
      'in_maintenance', false,
      'simulados_blocked', false,
      'has_notice', false,
      'phase', 'normal',
      'server_now_ms', floor(extract(epoch from v_now) * 1000)::bigint,
      'updated_at', v_now
    );
  end if;

  if v_cfg.maintenance_scheduled_at is not null then
    v_block_starts_at := v_cfg.maintenance_scheduled_at - make_interval(hours => greatest(0, coalesce(v_cfg.block_simulados_hours_before, 0)));
  end if;

  v_in_maintenance := coalesce(v_cfg.maintenance_active, false)
    or (v_cfg.maintenance_scheduled_at is not null and v_now >= v_cfg.maintenance_scheduled_at);

  v_simulados_blocked := v_in_maintenance
    or (v_block_starts_at is not null and v_now >= v_block_starts_at);

  v_has_notice := nullif(btrim(coalesce(v_cfg.home_notice_text, '')), '') is not null
    and (v_cfg.maintenance_scheduled_at is not null or v_in_maintenance);

  if v_in_maintenance then
    v_phase := 'maintenance';
  elsif v_simulados_blocked then
    v_phase := 'pre_block';
  elsif v_cfg.maintenance_scheduled_at is not null or v_has_notice then
    v_phase := 'notice';
  else
    v_phase := 'normal';
  end if;

  return jsonb_build_object(
    'maintenance_active', coalesce(v_cfg.maintenance_active, false),
    'maintenance_scheduled_at', v_cfg.maintenance_scheduled_at,
    'block_simulados_hours_before', greatest(0, coalesce(v_cfg.block_simulados_hours_before, 0)),
    'block_starts_at', v_block_starts_at,
    'home_notice_text', coalesce(v_cfg.home_notice_text, ''),
    'maintenance_title', coalesce(nullif(btrim(v_cfg.maintenance_title), ''), 'MATÉRIA EM MANUTENÇÃO'),
    'maintenance_subtitle', coalesce(nullif(btrim(v_cfg.maintenance_subtitle), ''), 'VOLTAMOS LOGO'),
    'maintenance_footer', coalesce(nullif(btrim(v_cfg.maintenance_footer), ''), 'agradecemos a compreensão'),
    'in_maintenance', v_in_maintenance,
    'simulados_blocked', v_simulados_blocked,
    'has_notice', v_has_notice,
    'phase', v_phase,
    'server_now_ms', floor(extract(epoch from v_now) * 1000)::bigint,
    'updated_at', v_cfg.updated_at
  );
end;
$$;

revoke all on function public.get_maintenance_status() from public;
grant execute on function public.get_maintenance_status() to anon, authenticated;

-- Admin salva ou encerra a manutenção / agendamento
create or replace function public.admin_save_maintenance_settings(
  p_maintenance_active boolean default false,
  p_maintenance_scheduled_at timestamptz default null,
  p_block_simulados_hours_before integer default 0,
  p_home_notice_text text default '',
  p_maintenance_title text default 'MATÉRIA EM MANUTENÇÃO',
  p_maintenance_subtitle text default 'VOLTAMOS LOGO',
  p_maintenance_footer text default 'agradecemos a compreensão'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_hours integer := greatest(0, least(168, coalesce(p_block_simulados_hours_before, 0)));
  v_notice text := left(btrim(coalesce(p_home_notice_text, '')), 2000);
  v_title text := coalesce(nullif(left(btrim(coalesce(p_maintenance_title, '')), 120), ''), 'MATÉRIA EM MANUTENÇÃO');
  v_subtitle text := coalesce(nullif(left(btrim(coalesce(p_maintenance_subtitle, '')), 120), ''), 'VOLTAMOS LOGO');
  v_footer text := coalesce(nullif(left(btrim(coalesce(p_maintenance_footer, '')), 240), ''), 'agradecemos a compreensão');
begin
  if not public.is_admin() then
    raise exception 'Acesso restrito a administradores' using errcode = '42501';
  end if;

  insert into public.platform_settings (
    id,
    maintenance_active,
    maintenance_scheduled_at,
    block_simulados_hours_before,
    home_notice_text,
    maintenance_title,
    maintenance_subtitle,
    maintenance_footer,
    updated_at,
    updated_by
  ) values (
    'global',
    coalesce(p_maintenance_active, false),
    p_maintenance_scheduled_at,
    v_hours,
    v_notice,
    v_title,
    v_subtitle,
    v_footer,
    now(),
    v_uid
  )
  on conflict (id) do update set
    maintenance_active = excluded.maintenance_active,
    maintenance_scheduled_at = excluded.maintenance_scheduled_at,
    block_simulados_hours_before = excluded.block_simulados_hours_before,
    home_notice_text = excluded.home_notice_text,
    maintenance_title = excluded.maintenance_title,
    maintenance_subtitle = excluded.maintenance_subtitle,
    maintenance_footer = excluded.maintenance_footer,
    updated_at = excluded.updated_at,
    updated_by = excluded.updated_by;

  return public.get_maintenance_status();
end;
$$;

revoke all on function public.admin_save_maintenance_settings(boolean, timestamptz, integer, text, text, text, text) from public, anon;
grant execute on function public.admin_save_maintenance_settings(boolean, timestamptz, integer, text, text, text, text) to authenticated;

-- Atualiza start_simulado_attempt_v2 para bloquear novos simulados durante a janela pré-manutenção e manutenção (apenas admins podem iniciar)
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
  v_maint jsonb;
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

  if not public.is_admin() then
    v_maint := public.get_maintenance_status();
    if coalesce((v_maint->>'in_maintenance')::boolean, false) then
      raise exception 'A plataforma está em manutenção no momento. Voltamos logo!' using errcode = '42501';
    end if;
    if coalesce((v_maint->>'simulados_blocked')::boolean, false) then
      raise exception 'Novos simulados estão temporariamente pausados devido à manutenção programada da plataforma.' using errcode = '42501';
    end if;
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

commit;
