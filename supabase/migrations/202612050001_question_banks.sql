begin;

create table if not exists public.question_banks (
  id text primary key check (
    nullif(btrim(id), '') is not null
    and btrim(id) = id
    and char_length(id) <= 120
  ),
  questoes jsonb not null default '[]'::jsonb check (jsonb_typeof(questoes) = 'array'),
  quantidade_questoes integer not null default 0,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.question_banks enable row level security;

drop policy if exists question_banks_admin_all on public.question_banks;
create policy question_banks_admin_all on public.question_banks
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

revoke all on public.question_banks from public, anon, authenticated;
grant select, insert, update, delete on public.question_banks to authenticated;
grant all on public.question_banks to service_role;

alter table public.simulados
  add column if not exists question_bank_id text references public.question_banks(id) on delete restrict;

create index if not exists idx_simulados_question_bank_id
  on public.simulados(question_bank_id);

grant select(question_bank_id) on public.simulados to anon, authenticated;

create or replace function public.count_question_bank_questions()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.quantidade_questoes := jsonb_array_length(coalesce(new.questoes, '[]'::jsonb));
  return new;
end;
$$;

revoke all on function public.count_question_bank_questions() from public, anon, authenticated;

drop trigger if exists count_question_bank_questions on public.question_banks;
create trigger count_question_bank_questions
before insert or update of questoes, quantidade_questoes on public.question_banks
for each row execute function public.count_question_bank_questions();

create or replace function public.sync_simulados_from_question_bank()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.simulados
  set quantidade_questoes = jsonb_array_length(
    public.filter_simulado_questions(coalesce(new.questoes, '[]'::jsonb), configuracao->'filtros')
  )
  where question_bank_id = new.id;
  return new;
end;
$$;

revoke all on function public.sync_simulados_from_question_bank() from public, anon, authenticated;

drop trigger if exists sync_simulados_from_question_bank on public.question_banks;
create trigger sync_simulados_from_question_bank
after update of questoes on public.question_banks
for each row execute function public.sync_simulados_from_question_bank();

create or replace function public.count_filtered_simulado_questions()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  source_questions jsonb;
begin
  if new.question_bank_id is not null then
    select coalesce(qb.questoes, '[]'::jsonb)
    into source_questions
    from public.question_banks qb
    where qb.id = new.question_bank_id;
  else
    source_questions := coalesce(new.questoes, '[]'::jsonb);
  end if;

  new.quantidade_questoes := jsonb_array_length(
    public.filter_simulado_questions(coalesce(source_questions, '[]'::jsonb), new.configuracao->'filtros')
  );
  return new;
end;
$$;

drop trigger if exists count_filtered_simulado_questions on public.simulados;
create trigger count_filtered_simulado_questions
before insert or update of questoes, question_bank_id, configuracao, quantidade_questoes on public.simulados
for each row execute function public.count_filtered_simulado_questions();

create or replace function public.get_simulado_question_bank(simulado_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  item public.simulados;
  bank_questions jsonb;
begin
  if not public.is_admin() then
    raise exception 'Acesso restrito a administradores' using errcode = '42501';
  end if;
  select * into item from public.simulados where id = simulado_id;
  if item.id is null then
    return '[]'::jsonb;
  end if;
  if item.question_bank_id is not null then
    select coalesce(qb.questoes, '[]'::jsonb) into bank_questions
    from public.question_banks qb
    where qb.id = item.question_bank_id;
    return coalesce(bank_questions, '[]'::jsonb);
  end if;
  return coalesce(item.questoes, '[]'::jsonb);
end;
$$;

revoke all on function public.get_simulado_question_bank(uuid) from public, anon;
grant execute on function public.get_simulado_question_bank(uuid) to authenticated;

create or replace function public.get_simulado_questions(identifier text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  item public.simulados;
  source_questions jsonb;
begin
  select * into item from public.simulados where id::text = identifier or slug = identifier limit 1;
  if item.id is null or (item.status <> 'publicado' and not public.is_admin()) then
    raise exception 'Simulado indisponível';
  end if;
  if not public.can_access_simulado(item.id) then
    raise exception 'Adquira este simulado ou assine o Premium' using errcode = '42501';
  end if;
  if item.question_bank_id is not null then
    select coalesce(qb.questoes, '[]'::jsonb) into source_questions
    from public.question_banks qb
    where qb.id = item.question_bank_id;
  else
    source_questions := coalesce(item.questoes, '[]'::jsonb);
  end if;
  return public.filter_simulado_questions(coalesce(source_questions, '[]'::jsonb), item.configuracao->'filtros');
end;
$$;

commit;
