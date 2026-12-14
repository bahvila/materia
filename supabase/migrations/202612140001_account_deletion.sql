-- Exclusão permanente de conta pelo usuário, log anônimo de motivos para o painel admin
-- e proteção contra reset infinito de cota gratuita ao apagar e recriar conta.
begin;

-- 1. Ajusta FKs financeiras para permitir excluir o perfil mantendo o histórico contábil com user_id NULL.
do $$
declare
  v_table text;
  v_constraint text;
begin
  foreach v_table in array array['orders', 'payments', 'stripe_checkout_orders'] loop
    if to_regclass('public.' || v_table) is not null then
      select c.conname into v_constraint
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
      where n.nspname = 'public'
        and t.relname = v_table
        and c.contype = 'f'
        and (
          select array_agg(a.attname::text order by a.attname)
          from unnest(c.conkey) k
          join pg_attribute a on a.attrelid = t.oid and a.attnum = k
        ) = array['user_id'];

      if v_constraint is not null then
        execute format('alter table public.%I drop constraint %I', v_table, v_constraint);
      end if;

      execute format('alter table public.%I alter column user_id drop not null', v_table);
      execute format(
        'alter table public.%I add constraint %I foreign key (user_id) references public.profiles(id) on delete set null',
        v_table,
        v_table || '_user_id_fkey'
      );
    end if;
  end loop;
end $$;

-- 2. Registro de cancelamentos de conta e motivos para análise no painel administrativo (sem PII).
create table if not exists public.account_cancellations (
  id uuid primary key default gen_random_uuid(),
  motivos text[] not null default '{}',
  detalhes text null check (detalhes is null or char_length(detalhes) <= 1000),
  plano_anterior text not null default 'Grátis' check (char_length(plano_anterior) <= 60),
  deleted_at timestamptz not null default now()
);

create index if not exists account_cancellations_deleted_at_idx
  on public.account_cancellations (deleted_at desc);

alter table public.account_cancellations enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'account_cancellations'
      and policyname = 'account_cancellations_admin_read'
  ) then
    create policy account_cancellations_admin_read on public.account_cancellations
      for select to authenticated
      using (public.is_admin());
  end if;
end $$;

revoke all on public.account_cancellations from public, anon, authenticated;
grant select on public.account_cancellations to authenticated;
grant all on public.account_cancellations to service_role;

-- 3. Guarda apenas hash SHA-256 do e-mail com o restante das 60h caso uma conta gratuita seja excluída e recriada.
create table if not exists public.deleted_quota_cooldowns (
  email_hash text primary key check (char_length(email_hash) = 64),
  disponiveis integer not null default 2 check (disponiveis >= 0 and disponiveis <= 2),
  ultima_renovacao_at timestamptz null,
  updated_at timestamptz not null default now()
);

alter table public.deleted_quota_cooldowns enable row level security;
revoke all on public.deleted_quota_cooldowns from public, anon, authenticated;
grant all on public.deleted_quota_cooldowns to service_role;

create or replace function public.restore_deleted_quota_cooldown()
returns trigger
language plpgsql
security definer
set search_path = '' as $$
declare
  v_email text;
  v_hash text;
  v_saved public.deleted_quota_cooldowns;
begin
  select nullif(btrim(email), '') into v_email
  from public.profiles
  where id = new.user_id;

  if v_email is null then
    v_email := nullif(btrim(coalesce(auth.jwt()->>'email', '')), '');
  end if;

  if v_email is null then
    return new;
  end if;

  v_hash := encode(sha256(convert_to(lower(v_email), 'UTF8')), 'hex');

  select * into v_saved
  from public.deleted_quota_cooldowns
  where email_hash = v_hash
  for update;

  if v_saved.email_hash is not null then
    if v_saved.disponiveis < new.disponiveis then
      new.disponiveis := v_saved.disponiveis;
      new.ultima_renovacao_at := v_saved.ultima_renovacao_at;
    end if;
    delete from public.deleted_quota_cooldowns where email_hash = v_hash;
  end if;

  return new;
end;
$$;

revoke all on function public.restore_deleted_quota_cooldown() from public, anon, authenticated;

drop trigger if exists restore_deleted_quota_cooldown on public.free_simulado_quotas;
create trigger restore_deleted_quota_cooldown
before insert on public.free_simulado_quotas
for each row execute function public.restore_deleted_quota_cooldown();

-- 4. RPC administrativa para listar cancelamentos no painel.
create or replace function public.admin_list_account_cancellations()
returns jsonb
language plpgsql
stable
security definer
set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Acesso restrito a administradores' using errcode = '42501';
  end if;

  return coalesce(
    (
      select jsonb_agg(
        jsonb_build_object(
          'id', ac.id,
          'motivos', coalesce(to_jsonb(ac.motivos), '[]'::jsonb),
          'detalhes', ac.detalhes,
          'plano_anterior', ac.plano_anterior,
          'deleted_at', ac.deleted_at
        )
        order by ac.deleted_at desc
      )
      from (
        select id, motivos, detalhes, plano_anterior, deleted_at
        from public.account_cancellations
        order by deleted_at desc
        limit 250
      ) ac
    ),
    '[]'::jsonb
  );
end;
$$;

revoke all on function public.admin_list_account_cancellations() from public, anon;
grant execute on function public.admin_list_account_cancellations() to authenticated;

commit;
