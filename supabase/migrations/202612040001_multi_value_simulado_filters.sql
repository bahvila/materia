begin;

create or replace function public.filter_simulado_questions(questions jsonb, filters jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(question order by position), '[]'::jsonb)
  from jsonb_array_elements(coalesce(questions, '[]'::jsonb)) with ordinality as q(question, position)
  where not exists (
    select 1
    from jsonb_each(case when jsonb_typeof(filters) = 'object' then filters else '{}'::jsonb end) as f(field, raw_value)
    where field in ('dificuldade', 'assunto', 'subsecao', 'secao', 'capitulo', 'modulo', 'bloco')
      and (
        (
          jsonb_typeof(raw_value) in ('string', 'number')
          and nullif(btrim(raw_value #>> '{}'), '') is not null
          and coalesce(nullif(btrim(question->>field), ''), nullif(btrim(question->'metadata'->>field), ''))
              is distinct from btrim(raw_value #>> '{}')
        )
        or (
          jsonb_typeof(raw_value) = 'array'
          and exists (
            select 1
            from jsonb_array_elements_text(raw_value) as v(val)
            where nullif(btrim(v.val), '') is not null
          )
          and not exists (
            select 1
            from jsonb_array_elements_text(raw_value) as v(val)
            where nullif(btrim(v.val), '') is not null
              and coalesce(nullif(btrim(question->>field), ''), nullif(btrim(question->'metadata'->>field), ''))
                  = btrim(v.val)
          )
        )
      )
  );
$$;

update public.simulados
set quantidade_questoes = jsonb_array_length(public.filter_simulado_questions(questoes, configuracao->'filtros'))
where quantidade_questoes is distinct from
  jsonb_array_length(public.filter_simulado_questions(questoes, configuracao->'filtros'));

commit;
