-- Concede permissões explícitas de tabela para anon e authenticated em ambientes
-- criados do zero via `supabase db push`, preservando todas as travas de RLS e
-- restrições de coluna (simulados.questoes e apostilas.pdf_path).

begin;

grant usage on schema public to anon, authenticated;

-- Leitura pública de catálogo (RLS restringe o que é visível)
grant select on public.plans to anon, authenticated;
grant select on public.content_tags to anon, authenticated;

-- Perfil e dados do próprio usuário (RLS restringe a id = auth.uid() ou is_admin())
grant select, insert, update on public.profiles to authenticated;
grant select, insert, update, delete on public.reading_progress to authenticated;
grant select, insert, update, delete on public.attempts to authenticated;

-- Tabelas de leitura pelo usuário / escrita apenas via service_role (RLS restringe)
grant select on public.subscriptions to authenticated;
grant select on public.user_apostilas to authenticated;
grant select on public.orders to authenticated;
grant select on public.order_items to authenticated;
grant select on public.payments to authenticated;
grant select on public.payment_customers to authenticated;
grant select on public.admin_audit_logs to authenticated;

-- Escrita administrativa via painel (RLS restringe exclusivamente a public.is_admin())
grant insert, update, delete on public.plans to authenticated;
grant insert, update, delete on public.content_tags to authenticated;
grant select, insert, update, delete on public.coupons to authenticated;
grant insert, update, delete on public.simulados to authenticated;
grant insert, update, delete on public.apostilas to authenticated;

-- Sequências (se houver)
grant usage, select on all sequences in schema public to authenticated;

commit;
