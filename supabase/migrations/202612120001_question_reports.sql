-- Sistema de reporte e correção de questões pelo painel administrativo
-- Migração 100% aditiva e não destrutiva.
begin;

create table if not exists public.question_reports (
  id uuid primary key default gen_random_uuid(),
  question_id text not null check (nullif(btrim(question_id), '') is not null and char_length(question_id) <= 120),
  question_bank_id text null references public.question_banks(id) on delete set null,
  simulado_id uuid null references public.simulados(id) on delete set null,
  simulado_slug text null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  motivo text null check (motivo is null or char_length(motivo) <= 120),
  detalhes text null check (detalhes is null or char_length(detalhes) <= 500),
  question_snapshot jsonb not null default '{}'::jsonb,
  status text not null default 'aberto' check (status in ('aberto', 'resolvido', 'descartado')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  resolved_at timestamptz null,
  resolved_by uuid null references public.profiles(id) on delete set null
);

-- 1 report aberto por aluno por questão (anti-spam)
create unique index if not exists idx_question_reports_unique_open
  on public.question_reports (question_id, user_id)
  where status = 'aberto';

create index if not exists idx_question_reports_status_question
  on public.question_reports (status, question_id, created_at desc);

create index if not exists idx_question_reports_bank
  on public.question_reports (question_bank_id);

alter table public.question_reports enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'question_reports'
      and policyname = 'question_reports_admin_all'
  ) then
    create policy question_reports_admin_all on public.question_reports
      for all to authenticated
      using (public.is_admin())
      with check (public.is_admin());
  end if;
end $$;

revoke all on public.question_reports from public, anon, authenticated;
grant select, insert, update, delete on public.question_reports to authenticated;
grant all on public.question_reports to service_role;

-- Aluno reporta uma questão (com proteção anti-spam de 1 report aberto por usuário/questão)
create or replace function public.report_question(
  p_question_id text,
  p_simulado_identifier text default null,
  p_motivo text default null,
  p_detalhes text default null,
  p_snapshot jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_qid text := nullif(btrim(coalesce(p_question_id, '')), '');
  v_motivo text := nullif(left(btrim(coalesce(p_motivo, '')), 120), '');
  v_detalhes text := nullif(left(btrim(coalesce(p_detalhes, '')), 500), '');
  v_sim public.simulados;
  v_bank_id text := null;
  v_sim_id uuid := null;
  v_sim_slug text := null;
  v_existing_id uuid := null;
  v_snapshot jsonb := case when p_snapshot is not null and jsonb_typeof(p_snapshot) = 'object' then p_snapshot else '{}'::jsonb end;
begin
  if v_uid is null then
    raise exception 'Faça login para reportar uma questão.' using errcode = '42501';
  end if;

  if v_qid is null or char_length(v_qid) > 120 then
    raise exception 'Identificador da questão inválido.' using errcode = '22023';
  end if;

  if nullif(btrim(coalesce(p_simulado_identifier, '')), '') is not null then
    select * into v_sim
    from public.simulados s
    where s.slug = btrim(p_simulado_identifier)
       or s.id::text = btrim(p_simulado_identifier)
    limit 1;

    if v_sim.id is not null then
      v_sim_id := v_sim.id;
      v_sim_slug := v_sim.slug;
      v_bank_id := v_sim.question_bank_id;
    else
      v_sim_slug := left(btrim(p_simulado_identifier), 120);
    end if;
  end if;

  -- Caso o banco ainda não tenha sido encontrado, procura pelo question_id em question_banks
  if v_bank_id is null then
    select qb.id into v_bank_id
    from public.question_banks qb
    where exists (
      select 1
      from jsonb_array_elements(coalesce(qb.questoes, '[]'::jsonb)) elem
      where elem->>'id' = v_qid
    )
    limit 1;
  end if;

  -- Fallback: procura em simulados.questoes (legado) se ainda não achou simulado
  if v_bank_id is null and v_sim_id is null then
    select s.id, s.slug into v_sim_id, v_sim_slug
    from public.simulados s
    where exists (
      select 1
      from jsonb_array_elements(coalesce(s.questoes, '[]'::jsonb)) elem
      where elem->>'id' = v_qid
    )
    limit 1;
  end if;

  select qr.id into v_existing_id
  from public.question_reports qr
  where qr.question_id = v_qid
    and qr.user_id = v_uid
    and qr.status = 'aberto'
  limit 1;

  if v_existing_id is not null then
    update public.question_reports
    set motivo = coalesce(v_motivo, motivo),
        detalhes = coalesce(v_detalhes, detalhes),
        question_bank_id = coalesce(question_bank_id, v_bank_id),
        simulado_id = coalesce(simulado_id, v_sim_id),
        simulado_slug = coalesce(simulado_slug, v_sim_slug),
        updated_at = now()
    where id = v_existing_id;

    return jsonb_build_object(
      'ok', true,
      'already_reported', true,
      'report_id', v_existing_id
    );
  end if;

  insert into public.question_reports (
    question_id,
    question_bank_id,
    simulado_id,
    simulado_slug,
    user_id,
    motivo,
    detalhes,
    question_snapshot,
    status
  ) values (
    v_qid,
    v_bank_id,
    v_sim_id,
    v_sim_slug,
    v_uid,
    v_motivo,
    v_detalhes,
    v_snapshot,
    'aberto'
  )
  returning id into v_existing_id;

  return jsonb_build_object(
    'ok', true,
    'already_reported', false,
    'report_id', v_existing_id
  );
end;
$$;

revoke all on function public.report_question(text, text, text, text, jsonb) from public, anon;
grant execute on function public.report_question(text, text, text, text, jsonb) to authenticated;

-- Admin lista questões reportadas agrupadas por questão + contagem + questão viva no banco
create or replace function public.admin_list_reported_questions(p_status text default 'aberto')
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_status text := coalesce(nullif(btrim(p_status), ''), 'aberto');
  v_result jsonb := '[]'::jsonb;
begin
  if not public.is_admin() then
    raise exception 'Acesso restrito a administradores' using errcode = '42501';
  end if;

  with grouped as (
    select
      qr.question_id,
      count(*)::int as total_reports,
      max(qr.created_at) as ultimo_report_em,
      min(qr.created_at) as primeiro_report_em,
      max(qr.resolved_at) as resolvido_em,
      (array_agg(qr.question_bank_id order by qr.created_at desc) filter (where qr.question_bank_id is not null))[1] as question_bank_id,
      (array_agg(qr.simulado_id order by qr.created_at desc) filter (where qr.simulado_id is not null))[1] as simulado_id,
      (array_agg(qr.simulado_slug order by qr.created_at desc) filter (where qr.simulado_slug is not null))[1] as simulado_slug,
      (array_agg(qr.question_snapshot order by qr.created_at desc))[1] as question_snapshot,
      coalesce(
        (
          select jsonb_agg(jsonb_build_object('motivo', m.motivo, 'count', m.qtd) order by m.qtd desc, m.motivo asc)
          from (
            select coalesce(nullif(btrim(r2.motivo), ''), 'Sem motivo informado') as motivo, count(*)::int as qtd
            from public.question_reports r2
            where r2.question_id = qr.question_id
              and (v_status = 'todos' or r2.status = v_status)
            group by 1
          ) m
        ),
        '[]'::jsonb
      ) as motivos,
      coalesce(
        (
          select jsonb_agg(
            jsonb_build_object(
              'motivo', r3.motivo,
              'detalhes', r3.detalhes,
              'created_at', r3.created_at
            )
            order by r3.created_at desc
          )
          from (
            select r4.motivo, r4.detalhes, r4.created_at
            from public.question_reports r4
            where r4.question_id = qr.question_id
              and (v_status = 'todos' or r4.status = v_status)
              and nullif(btrim(coalesce(r4.detalhes, '')), '') is not null
            order by r4.created_at desc
            limit 10
          ) r3
        ),
        '[]'::jsonb
      ) as comentarios
    from public.question_reports qr
    where v_status = 'todos' or qr.status = v_status
    group by qr.question_id
  ),
  enriched as (
    select
      g.*,
      coalesce(
        (
          select qb.id
          from public.question_banks qb
          where (g.question_bank_id is not null and qb.id = g.question_bank_id)
            and exists (
              select 1 from jsonb_array_elements(coalesce(qb.questoes, '[]'::jsonb)) elem
              where elem->>'id' = g.question_id
            )
          limit 1
        ),
        (
          select qb2.id
          from public.question_banks qb2
          where exists (
            select 1 from jsonb_array_elements(coalesce(qb2.questoes, '[]'::jsonb)) elem
            where elem->>'id' = g.question_id
          )
          limit 1
        ),
        g.question_bank_id
      ) as resolved_bank_id,
      (
        select s.titulo
        from public.simulados s
        where s.id = g.simulado_id
        limit 1
      ) as simulado_titulo
    from grouped g
  ),
  with_live as (
    select
      e.*,
      coalesce(
        (
          select elem
          from public.question_banks qb,
               lateral jsonb_array_elements(coalesce(qb.questoes, '[]'::jsonb)) elem
          where qb.id = e.resolved_bank_id
            and elem->>'id' = e.question_id
          limit 1
        ),
        (
          select elem
          from public.simulados s,
               lateral jsonb_array_elements(coalesce(s.questoes, '[]'::jsonb)) elem
          where (e.simulado_id is not null and s.id = e.simulado_id)
            and elem->>'id' = e.question_id
          limit 1
        )
      ) as live_question
    from enriched e
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'question_id', w.question_id,
        'total_reports', w.total_reports,
        'ultimo_report_em', w.ultimo_report_em,
        'primeiro_report_em', w.primeiro_report_em,
        'resolvido_em', w.resolvido_em,
        'question_bank_id', w.resolved_bank_id,
        'simulado_id', w.simulado_id,
        'simulado_slug', w.simulado_slug,
        'simulado_titulo', w.simulado_titulo,
        'motivos', w.motivos,
        'comentarios', w.comentarios,
        'question_missing', (w.live_question is null),
        'question', coalesce(w.live_question, w.question_snapshot)
      )
      order by w.total_reports desc, w.ultimo_report_em desc
    ),
    '[]'::jsonb
  )
  into v_result
  from with_live w;

  return v_result;
end;
$$;

revoke all on function public.admin_list_reported_questions(text) from public, anon;
grant execute on function public.admin_list_reported_questions(text) to authenticated;

-- Admin edita a questão direto no banco (ou exclui / descarta o report)
create or replace function public.admin_update_reported_question(
  p_question_id text,
  p_question_bank_id text default null,
  p_simulado_id uuid default null,
  p_question_data jsonb default null,
  p_action text default 'save'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_qid text := nullif(btrim(coalesce(p_question_id, '')), '');
  v_action text := coalesce(nullif(btrim(p_action), ''), 'save');
  v_bank_id text := nullif(btrim(coalesce(p_question_bank_id, '')), '');
  v_sim_id uuid := p_simulado_id;
  v_found_in text := null;
  v_existing_questions jsonb;
  v_updated_questions jsonb;
  v_enunciado text;
  v_correta text;
  v_inc1 text;
  v_inc2 text;
  v_inc3 text;
  v_inc4 text;
  v_explicacao text;
  v_dificuldade text;
  v_assunto text;
  v_subsecao text;
  v_secao text;
  v_capitulo text;
  v_modulo text;
  v_bloco text;
begin
  if not public.is_admin() then
    raise exception 'Acesso restrito a administradores' using errcode = '42501';
  end if;

  if v_qid is null then
    raise exception 'Identificador da questão obrigatório.' using errcode = '22023';
  end if;

  if v_action not in ('save', 'delete', 'dismiss') then
    raise exception 'Ação inválida.' using errcode = '22023';
  end if;

  if v_action = 'dismiss' then
    update public.question_reports
    set status = 'descartado',
        resolved_at = now(),
        resolved_by = v_uid,
        updated_at = now()
    where question_id = v_qid
      and status = 'aberto';

    return jsonb_build_object('ok', true, 'action', 'dismiss');
  end if;

  -- Localizar banco (question_banks) ou simulado legado que contém a questão
  if v_bank_id is not null then
    select qb.questoes into v_existing_questions
    from public.question_banks qb
    where qb.id = v_bank_id
      and exists (
        select 1 from jsonb_array_elements(coalesce(qb.questoes, '[]'::jsonb)) elem
        where elem->>'id' = v_qid
      );
    if v_existing_questions is not null then
      v_found_in := 'bank';
    end if;
  end if;

  if v_found_in is null then
    select qb.id, qb.questoes into v_bank_id, v_existing_questions
    from public.question_banks qb
    where exists (
      select 1 from jsonb_array_elements(coalesce(qb.questoes, '[]'::jsonb)) elem
      where elem->>'id' = v_qid
    )
    limit 1;
    if v_existing_questions is not null then
      v_found_in := 'bank';
    end if;
  end if;

  if v_found_in is null then
    select s.id, s.questoes into v_sim_id, v_existing_questions
    from public.simulados s
    where (v_sim_id is null or s.id = v_sim_id)
      and exists (
        select 1 from jsonb_array_elements(coalesce(s.questoes, '[]'::jsonb)) elem
        where elem->>'id' = v_qid
      )
    limit 1;
    if v_existing_questions is not null then
      v_found_in := 'simulado';
    end if;
  end if;

  if v_found_in is null then
    -- Fallback: procura em qualquer simulado caso p_simulado_id não tenha batido
    select s.id, s.questoes into v_sim_id, v_existing_questions
    from public.simulados s
    where exists (
      select 1 from jsonb_array_elements(coalesce(s.questoes, '[]'::jsonb)) elem
      where elem->>'id' = v_qid
    )
    limit 1;
    if v_existing_questions is not null then
      v_found_in := 'simulado';
    end if;
  end if;

  if v_found_in is null then
    raise exception 'Questão não encontrada no banco de dados (pode já ter sido removida ou reimportada com outro ID).' using errcode = 'P0002';
  end if;

  if v_action = 'delete' then
    select coalesce(jsonb_agg(elem order by ord), '[]'::jsonb)
    into v_updated_questions
    from jsonb_array_elements(coalesce(v_existing_questions, '[]'::jsonb)) with ordinality as t(elem, ord)
    where elem->>'id' <> v_qid;
  else
    if p_question_data is null or jsonb_typeof(p_question_data) <> 'object' then
      raise exception 'Dados da questão inválidos.' using errcode = '22023';
    end if;

    v_enunciado := btrim(coalesce(p_question_data->>'Enunciado', p_question_data->>'enunciado', ''));
    v_correta := btrim(coalesce(p_question_data->>'Alternativa_Correta', p_question_data->>'correta', ''));
    v_inc1 := btrim(coalesce(p_question_data->>'Incorreta_1', ''));
    v_inc2 := btrim(coalesce(p_question_data->>'Incorreta_2', ''));
    v_inc3 := btrim(coalesce(p_question_data->>'Incorreta_3', ''));
    v_inc4 := btrim(coalesce(p_question_data->>'Incorreta_4', ''));
    v_explicacao := btrim(coalesce(p_question_data->>'Explicacao', p_question_data->>'comentario', ''));
    v_dificuldade := nullif(btrim(coalesce(p_question_data->>'dificuldade', '')), '');
    v_assunto := nullif(btrim(coalesce(p_question_data->>'assunto', '')), '');
    v_subsecao := nullif(btrim(coalesce(p_question_data->>'subsecao', '')), '');
    v_secao := nullif(btrim(coalesce(p_question_data->>'secao', '')), '');
    v_capitulo := nullif(btrim(coalesce(p_question_data->>'capitulo', '')), '');
    v_modulo := nullif(btrim(coalesce(p_question_data->>'modulo', '')), '');
    v_bloco := nullif(btrim(coalesce(p_question_data->>'bloco', '')), '');

    if v_enunciado = '' or v_correta = '' then
      raise exception 'Enunciado e Alternativa Correta são obrigatórios.' using errcode = '22023';
    end if;

    select coalesce(
      jsonb_agg(
        case
          when elem->>'id' = v_qid then
            elem || jsonb_build_object(
              'enunciado', v_enunciado,
              'comentario', v_explicacao,
              'dificuldade', v_dificuldade,
              'assunto', v_assunto,
              'subsecao', v_subsecao,
              'secao', v_secao,
              'capitulo', v_capitulo,
              'modulo', v_modulo,
              'bloco', v_bloco,
              'metadata', coalesce(elem->'metadata', '{}'::jsonb) || jsonb_build_object(
                'Enunciado', v_enunciado,
                'Alternativa_Correta', v_correta,
                'Incorreta_1', v_inc1,
                'Incorreta_2', v_inc2,
                'Incorreta_3', v_inc3,
                'Incorreta_4', v_inc4,
                'Explicacao', v_explicacao,
                'dificuldade', coalesce(v_dificuldade, ''),
                'assunto', coalesce(v_assunto, ''),
                'subsecao', coalesce(v_subsecao, ''),
                'secao', coalesce(v_secao, ''),
                'capitulo', coalesce(v_capitulo, ''),
                'modulo', coalesce(v_modulo, ''),
                'bloco', coalesce(v_bloco, '')
              )
            )
          else elem
        end
        order by ord
      ),
      '[]'::jsonb
    )
    into v_updated_questions
    from jsonb_array_elements(coalesce(v_existing_questions, '[]'::jsonb)) with ordinality as t(elem, ord);
  end if;

  if v_found_in = 'bank' then
    update public.question_banks
    set questoes = v_updated_questions,
        updated_at = now()
    where id = v_bank_id;
  else
    update public.simulados
    set questoes = v_updated_questions,
        updated_at = now()
    where id = v_sim_id;
  end if;

  update public.question_reports
  set status = 'resolvido',
      question_bank_id = coalesce(question_bank_id, v_bank_id),
      resolved_at = now(),
      resolved_by = v_uid,
      updated_at = now()
  where question_id = v_qid
    and status = 'aberto';

  return jsonb_build_object(
    'ok', true,
    'action', v_action,
    'target', v_found_in,
    'question_bank_id', v_bank_id,
    'simulado_id', v_sim_id
  );
end;
$$;

revoke all on function public.admin_update_reported_question(text, text, uuid, jsonb, text) from public, anon;
grant execute on function public.admin_update_reported_question(text, text, uuid, jsonb, text) to authenticated;

commit;
