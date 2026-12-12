import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

const db = new PGlite()
const sql = path => readFile(new URL(`../supabase/migrations/${path}`, import.meta.url), 'utf8')
await db.exec(`
 create role anon; create role authenticated; create role service_role bypassrls;
 create schema auth; create table auth.users(id uuid primary key);
 create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
 create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('test.jwt',true),''),'{}')::jsonb$$;
 grant usage on schema auth to anon, authenticated; grant execute on function auth.uid(), auth.jwt() to anon, authenticated;
 create schema storage;
 create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
 create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);
 alter table storage.objects enable row level security;
 grant usage on schema storage to anon, authenticated;
 grant select on storage.objects to anon, authenticated;
`)
await db.exec((await sql('202610280001_initial_schema.sql')).replace('create extension if not exists pgcrypto;', ''))
await db.exec(await sql('202610280002_client_access.sql'))
await db.exec(`alter table public.simulados add column tags text[] not null default '{}'; grant all on all tables in schema public to anon, authenticated, service_role;`)
await db.exec(await sql('202611020001_stripe_access.sql'))
await db.exec('alter default privileges in schema public grant execute on functions to anon;')
await db.exec(await sql('202611210001_simulado_filters_and_semester.sql'))
await db.exec(await sql('202611210002_restrict_simulado_question_bank.sql'))
await db.exec(await sql('202612040001_multi_value_simulado_filters.sql'))
await db.exec(await sql('202612050001_question_banks.sql'))
await db.exec(await sql('202612110001_freemium_simulado_quota.sql'))
await db.exec(await sql('202612110002_server_coupons.sql'))
await db.exec(await sql('202612110003_coupon_remove_premium.sql'))
await db.exec(await sql('202612110004_security_hardening.sql'))
const user = '11111111-1111-4111-8111-111111111111'
const other = '22222222-2222-4222-8222-222222222222'
const ap = '33333333-3333-4333-8333-333333333333'
const sim = '44444444-4444-4444-8444-444444444444'
const order = '55555555-5555-4555-8555-555555555555'
const simOrder = '66666666-6666-4666-8666-666666666666'
await db.exec(`
 insert into auth.users values('${user}'),('${other}');
 insert into profiles(id) values('${user}'),('${other}');
 insert into apostilas(id,titulo,slug,status,pdf_path,preview_pdf_path,preco_centavos) values('${ap}','Apostila','apostila','publicado','private/full.pdf','preview/sample.pdf',1499);
 insert into simulados(id,titulo,slug,status,questoes,preco_centavos) values('${sim}','Simulado','simulado','publicado','[{"enunciado":"protegido"}]',999);
 insert into storage.objects(bucket_id,name) values('apostila-pdfs','private/full.pdf'),('apostila-pdfs','preview/sample.pdf');
 insert into stripe_checkout_orders(id,user_id,tipo,apostila_id,total_centavos,checkout_session_id) values('${order}','${user}','apostila','${ap}',1499,'cs_ap');
 insert into stripe_checkout_orders(id,user_id,tipo,simulado_id,total_centavos,checkout_session_id) values('${simOrder}','${user}','simulado','${sim}',999,'cs_sim');
`)
async function as(role, uid = '', jwt = '{}') {
  await db.exec(`reset role; set role ${role}; select set_config('test.uid','${uid}',false); select set_config('test.jwt','${jwt}',false);`)
}
async function value(query) { return Object.values((await db.query(query)).rows[0])[0] }
async function denied(query) { await assert.rejects(db.query(query)) }
await as('anon')
assert.equal(await value("select has_function_privilege('anon', 'public.get_simulado_question_bank(uuid)', 'execute')"), false)
assert.equal(await value('select count(*)::int from simulados'),1)
await denied('select questoes from simulados')
await denied('select pdf_path from apostilas')
await denied(`select get_simulado_questions('${sim}')`)
await denied(`select get_simulado_question_bank('${sim}')`)
await denied('select * from question_banks')
await as('authenticated',user)
assert.equal(await value('select has_premium_access()'),false)
await denied(`select get_simulado_questions('${sim}')`)
await denied(`select get_apostila_pdf('${ap}')`)
assert.equal(await value(`select get_apostila_pdf('${ap}',true)`),'preview/sample.pdf')
assert.equal(await value('select count(*)::int from storage.objects'),1)
await denied(`select fulfill_stripe_order('${order}','cs_ap','pi_ap',1499,'brl')`)
await denied(`insert into user_simulados(user_id,simulado_id) values('${user}','${sim}')`)
await denied('truncate user_simulados')
await denied('truncate stripe_checkout_orders cascade')
await denied(`insert into user_apostilas(user_id,apostila_id,origem) values('${user}','${ap}','forged')`)
await db.exec(`update profiles set metadata = '{"isPremium":true,"bibliotecaIds":["${ap}"]}' where id = '${user}'`)
assert.equal(await value('select has_premium_access()'),false)
await as('service_role')
await denied(`select fulfill_stripe_order('${order}','cs_ap','pi_ap',1,'brl')`)
await db.query(`select fulfill_stripe_order('${order}','cs_ap','pi_ap',1499,'brl')`)
await db.query(`select fulfill_stripe_order('${order}','cs_ap','pi_ap',1499,'brl')`)
await as('authenticated',user)
assert.equal(await value(`select get_apostila_pdf('${ap}')`),'private/full.pdf')
assert.equal(await value('select count(*)::int from user_apostilas'),1)
assert.equal(await value('select count(*)::int from storage.objects'),2)
await denied(`select get_simulado_questions('${sim}')`)
await as('authenticated',other)
await denied(`select get_apostila_pdf('${ap}')`)
assert.equal(await value('select count(*)::int from stripe_checkout_orders'),0)
await as('service_role')
await db.query(`select fulfill_stripe_order('${simOrder}','cs_sim','pi_sim',999,'brl')`)
await as('authenticated',user)
assert.equal((await value(`select get_simulado_questions('${sim}')`))[0].enunciado,'protegido')
await as('service_role')
await db.query(`select fulfill_stripe_order('${order}','cs_ap','pi_ap',1499,'brl',true)`)
await db.query(`select fulfill_stripe_order('${order}','cs_ap','pi_ap',1499,'brl')`)
await as('authenticated',user)
await denied(`select get_apostila_pdf('${ap}')`)
await as('service_role')
await db.query(`insert into subscriptions(user_id,plan_id,status,provider,provider_subscription_id,current_period_end) select '${other}',id,'active','stripe','sub_test',now()+interval '1 month' from plans where slug='materia-premium'`)
await as('authenticated',other)
assert.equal(await value('select has_premium_access()'),true)
assert.equal(await value(`select get_apostila_pdf('${ap}')`),'private/full.pdf')
assert.equal((await value(`select get_simulado_questions('${sim}')`)).length,1)
await as('service_role')
await db.exec(`update subscriptions set current_period_end = now()-interval '1 second' where provider_subscription_id='sub_test'`)
await as('authenticated',other)
assert.equal(await value('select has_premium_access()'),false)
await denied(`select get_simulado_questions('${sim}')`)
await as('service_role')
await db.exec(`update subscriptions set current_period_end = now()+interval '1 month', status='canceled' where provider_subscription_id='sub_test'`)
await as('authenticated',other)
assert.equal(await value('select has_premium_access()'),false)
await as('service_role')
await db.query(`select fulfill_stripe_order('${simOrder}','cs_sim','pi_sim',999,'brl',true)`)
await as('authenticated',user)
await denied(`select get_simulado_questions('${sim}')`)
await as('service_role')
await db.exec(`update profiles set tipo_usuario='admin' where id='${user}'; update simulados set status='rascunho' where id='${sim}';`)
await as('authenticated',user)
assert.equal((await value(`select get_simulado_questions('${sim}')`)).length,1)
assert.equal(await value(`select get_apostila_pdf('${ap}')`),'private/full.pdf')
await db.exec(`update simulados
  set questoes = '[{"enunciado":"q1","assunto":"A","metadata":{"bloco":" 1 "}},{"enunciado":"q2","assunto":"A","bloco":"2"},{"enunciado":"q3","assunto":"B","bloco":"3"},{"enunciado":"q4","assunto":"A","bloco":"3"}]',
    configuracao = '{"filtros":{"bloco":"1"}}', status = 'publicado'
  where id = '${sim}';`)
assert.equal(await value(`select quantidade_questoes from simulados where id='${sim}'`),1)
assert.equal((await value(`select get_simulado_question_bank('${sim}')`)).length,4)
assert.deepEqual((await value(`select get_simulado_questions('${sim}')`)).map(q => q.enunciado),['q1'])
await db.exec(`update simulados set configuracao = '{"filtros":{"bloco":["1","3"]}}' where id = '${sim}';`)
assert.equal(await value(`select quantidade_questoes from simulados where id='${sim}'`),3)
assert.deepEqual((await value(`select get_simulado_questions('${sim}')`)).map(q => q.enunciado),['q1','q3','q4'])
await db.exec(`update simulados set configuracao = '{"filtros":{"assunto":"A","bloco":["1","3"]}}' where id = '${sim}';`)
assert.equal(await value(`select quantidade_questoes from simulados where id='${sim}'`),2)
assert.deepEqual((await value(`select get_simulado_questions('${sim}')`)).map(q => q.enunciado),['q1','q4'])
await db.exec(`update simulados set configuracao = '{"filtros":{"bloco":[]}}' where id = '${sim}';`)
assert.equal(await value(`select quantidade_questoes from simulados where id='${sim}'`),4)
await db.exec(`update simulados set configuracao = '{"filtros":{"bloco":["1"]}}' where id = '${sim}';`)
assert.equal(await value(`select quantidade_questoes from simulados where id='${sim}'`),1)
await as('service_role')
await db.exec(`insert into subscriptions(user_id,plan_id,status,provider,provider_subscription_id,current_period_end)
  select '${other}',id,'active','stripe','sub_semestral',now()+interval '6 months'
  from plans where slug='materia-premium-semestral';`)
assert.equal(await value("select intervalo_quantidade from plans where slug='materia-premium-semestral'"),6)
assert.equal(await value("select preco_centavos from plans where slug='materia-premium-semestral'"),9999)
await as('authenticated',other)
assert.equal(await value('select has_premium_access()'),true)
assert.equal(await value(`select get_apostila_pdf('${ap}')`),'private/full.pdf')
assert.equal((await value(`select get_simulado_questions('${sim}')`)).length,1)
await denied(`select get_simulado_question_bank('${sim}')`)
assert.equal(await value('select count(*)::int from question_banks'), 0)
await denied(`insert into question_banks(id,questoes) values('FORGED','[]')`)
await as('authenticated', user)
await db.exec(`insert into question_banks(id,questoes) values('ANAC-01','[{"enunciado":"b1","bloco":"1"},{"enunciado":"b2","bloco":"2"},{"enunciado":"b3","bloco":"3"}]')`)
assert.equal(await value(`select quantidade_questoes from question_banks where id='ANAC-01'`), 3)
await db.exec(`update simulados set question_bank_id='ANAC-01', questoes='[]'::jsonb, configuracao='{"filtros":{"bloco":["1","3"]}}' where id='${sim}'`)
assert.equal(await value(`select quantidade_questoes from simulados where id='${sim}'`), 2)
assert.deepEqual((await value(`select get_simulado_questions('${sim}')`)).map(q => q.enunciado), ['b1', 'b3'])
assert.equal((await value(`select get_simulado_question_bank('${sim}')`)).length, 3)
await db.exec(`update question_banks set questoes='[{"enunciado":"b1","bloco":"1"},{"enunciado":"b2","bloco":"2"},{"enunciado":"b3","bloco":"3"},{"enunciado":"b4","bloco":"3"}]' where id='ANAC-01'`)
assert.equal(await value(`select quantidade_questoes from question_banks where id='ANAC-01'`), 4)
assert.equal(await value(`select quantidade_questoes from simulados where id='${sim}'`), 3)
await denied(`delete from question_banks where id='ANAC-01'`)
await as('authenticated', other)
assert.equal(await value('select count(*)::int from question_banks'), 0)
assert.deepEqual((await value(`select get_simulado_questions('${sim}')`)).map(q => q.enunciado), ['b1', 'b3', 'b4'])
await as('authenticated', user)
await db.exec(`insert into question_banks(id,questoes) values('TEMP-01','[]')`)
await db.exec(`delete from question_banks where id='TEMP-01'`)

// Freemium server-side quota tests (1 simulado every 60h, max 2 accumulated)
const freeStudent = '77777777-7777-4777-8777-777777777777'
await db.exec(`
  reset role;
  insert into auth.users values('${freeStudent}');
  insert into profiles(id) values('${freeStudent}');
  update question_banks
  set questoes = '[{"id":"q1","enunciado":"b1","comentario":"segredo","bloco":"1","metadata":{"Explicacao":"segredo","bloco":"1"}},{"id":"q2","enunciado":"b3","comentario":"segredo2","bloco":"3","metadata":{"Explicacao":"segredo2","bloco":"3"}}]'
  where id = 'ANAC-01';
`)
await as('anon')
await denied('select get_my_simulado_quota()')
await denied(`select start_simulado_attempt('${sim}')`)
await denied('select * from free_simulado_quotas')

await as('authenticated', freeStudent)
const initialQuota = await value('select get_my_simulado_quota()')
assert.equal(initialQuota.is_unlimited, false)
assert.equal(initialQuota.disponiveis, 2)
assert.equal(initialQuota.ultima_renovacao_ms, null)
await denied(`insert into free_simulado_quotas(user_id,disponiveis) values('${freeStudent}',2)`)

const attempt1 = await value(`select start_simulado_attempt('${sim}')`)
assert.equal(attempt1.questions.length, 2)
assert.equal(attempt1.questions[0].comentario, undefined)
assert.equal(attempt1.questions[0].metadata.Explicacao, undefined)
assert.equal(attempt1.quota.disponiveis, 1)
assert.ok(attempt1.quota.ms_para_proxima > 0)
await denied(`update free_simulado_quotas set disponiveis = 2 where user_id = '${freeStudent}'`)

const attempt2 = await value(`select start_simulado_attempt('${sim}')`)
assert.equal(attempt2.quota.disponiveis, 0)
await denied(`select start_simulado_attempt('${sim}')`)

await as('service_role')
await db.exec(`update free_simulado_quotas set ultima_renovacao_at = now() - interval '60 hours 1 minute' where user_id = '${freeStudent}'`)
await as('authenticated', freeStudent)
const after60h = await value('select get_my_simulado_quota()')
assert.equal(after60h.disponiveis, 1)
const attempt3 = await value(`select start_simulado_attempt('${sim}')`)
assert.equal(attempt3.quota.disponiveis, 0)

await as('service_role')
await db.exec(`update free_simulado_quotas set ultima_renovacao_at = now() - interval '120 hours 1 minute' where user_id = '${freeStudent}'`)
await as('authenticated', freeStudent)
const after120h = await value('select get_my_simulado_quota()')
assert.equal(after120h.disponiveis, 2)
assert.equal(after120h.ultima_renovacao_ms, null)

await as('authenticated', other)
const premiumAttempt = await value(`select start_simulado_attempt('${sim}')`)
assert.equal(premiumAttempt.quota.is_unlimited, true)
assert.equal(premiumAttempt.questions[0].comentario, 'segredo')
assert.equal(premiumAttempt.questions[0].metadata.Explicacao, 'segredo')

// Server-validated coupon tests (no default phantom coupons, limits/expiry enforced, real Premium grant)
const couponStudent = '88888888-8888-4888-8888-888888888888'
await db.exec(`
  reset role;
  insert into auth.users values('${couponStudent}');
  insert into profiles(id) values('${couponStudent}');
  insert into coupons(codigo,tipo,ativo,limite_total,metadata) values
    ('ESGOTADO','premium',true,1,'{"codigo":"ESGOTADO","tipo":"premium","limiteUsos":1,"usosAtuais":1,"ativoParaObter":true}'),
    ('DESATIVADO','premium',false,10,'{"codigo":"DESATIVADO","tipo":"premium","ativoParaObter":false}'),
    ('EXPIRADO','premium',true,10,'{"codigo":"EXPIRADO","tipo":"premium","expiraEmMs":1000,"ativoParaObter":true}'),
    ('ANAC30','premium',true,1,'{"codigo":"ANAC30","tipo":"premium","titulo":"30 dias grátis de Matéria Premium! (ANAC30)","duracaoDias":30,"limiteUsos":1,"usosAtuais":0,"ativoParaObter":true}');
`)
await as('anon')
await denied('select get_my_coupons()')
await denied(`select claim_coupon('ANAC30')`)
await denied('select * from user_coupons')

await as('authenticated', freeStudent)
assert.deepEqual(await value('select get_my_coupons()'), [])
assert.equal(await value('select has_premium_access()'), false)
await denied(`insert into user_coupons(user_id,codigo,tipo,titulo) values('${freeStudent}','FORGED','premium','Forged')`)
assert.equal((await value(`select claim_coupon('INEXISTENTE')`)).ok, false)
assert.equal((await value(`select claim_coupon('ESGOTADO')`)).ok, false)
assert.equal((await value(`select claim_coupon('DESATIVADO')`)).ok, false)
assert.equal((await value(`select claim_coupon('EXPIRADO')`)).ok, false)

const claimed = await value(`select claim_coupon('anac30')`)
assert.equal(claimed.ok, true)
assert.equal(claimed.codigo, 'ANAC30')
assert.equal(claimed.usado, false)
assert.equal((await value('select get_my_coupons()')).length, 1)
assert.equal((await value(`select claim_coupon('ANAC30')`)).ok, false)

await as('authenticated', couponStudent)
assert.equal((await value(`select claim_coupon('ANAC30')`)).ok, false)
await denied(`select activate_user_coupon('${claimed.id}')`)

await as('authenticated', freeStudent)
const activated = await value(`select activate_user_coupon('${claimed.id}')`)
assert.equal(activated.activated, true)
assert.equal(await value('select has_premium_access()'), true)
assert.equal((await value('select get_my_coupons()'))[0].usado, true)
await denied(`select activate_user_coupon('${claimed.id}')`)
const postCouponAttempt = await value(`select start_simulado_attempt('${sim}')`)
assert.equal(postCouponAttempt.quota.is_unlimited, true)
assert.equal(postCouponAttempt.questions[0].comentario, 'segredo')

// Coupon that removes Premium and returns account to Free plan
await db.exec(`
  reset role;
  insert into coupons(codigo,tipo,ativo,limite_total,metadata) values
    ('VOLTARFREE','remover_premium',true,5,'{"codigo":"VOLTARFREE","tipo":"remover_premium","titulo":"Voltar para o plano Grátis (VOLTARFREE)","limiteUsos":5,"usosAtuais":0,"ativoParaObter":true}');
`)
await as('authenticated', freeStudent)
const claimedRemove = await value(`select claim_coupon('VOLTARFREE')`)
assert.equal(claimedRemove.ok, true)
assert.equal(claimedRemove.tipo, 'remover_premium')
assert.equal(claimedRemove.acaoTexto, 'aplicar')
const removedRes = await value(`select activate_user_coupon('${claimedRemove.id}')`)
assert.equal(removedRes.activated, true)
assert.equal(removedRes.tipo, 'remover_premium')
assert.equal(await value('select has_premium_access()'), false)
const backToFreeAttempt = await value(`select start_simulado_attempt('${sim}')`)
assert.equal(backToFreeAttempt.quota.is_unlimited, false)
assert.equal(backToFreeAttempt.questions[0].comentario, undefined)

// Hardening tests (202612110004): anonymous JWT blocked, server-side sampling, personalized blocked for free, rate limit, profile trigger, Stripe protection
const bigBank = JSON.stringify(Array.from({ length: 30 }, (_, i) => ({
  id: `big-${i + 1}`, enunciado: `Questão ${i + 1}`, comentario: `Comentário ${i + 1}`, bloco: '1',
  metadata: { Enunciado: `Questão ${i + 1}`, Alternativa_Correta: 'A', Explicacao: `Comentário ${i + 1}`, bloco: '1' },
})))
await db.exec(`
  reset role;
  update question_banks set questoes = '${bigBank}'::jsonb where id = 'ANAC-01';
  update simulados set configuracao = '{"filtros":{"bloco":["1"]}}' where id = '${sim}';
  update free_simulado_quotas set disponiveis = 2, ultima_renovacao_at = null where user_id = '${freeStudent}';
  insert into coupons(codigo,tipo,ativo,limite_total,metadata) values
    ('VALIDO99','premium',true,5,'{"codigo":"VALIDO99","tipo":"premium","duracaoDias":30,"limiteUsos":5,"usosAtuais":0,"ativoParaObter":true}');
`)

// Anonymous JWT rejected even if role is authenticated
await as('authenticated', freeStudent, '{"is_anonymous":true}')
await denied(`select start_simulado_attempt_v2('${sim}', 'prova', null)`)
await denied(`select claim_coupon('VALIDO99')`)

// Server-side sampling caps at 20 per block (never leaks all 30) and blocks personalizado for Free user
await as('authenticated', freeStudent)
await denied(`select start_simulado_attempt_v2('${sim}', 'personalizado', 30)`)
const sampledFree = await value(`select start_simulado_attempt_v2('${sim}', 'prova', null)`)
assert.equal(sampledFree.questions.length, 20)
assert.equal(sampledFree.questions[0].comentario, undefined)

// Profile trigger prevents non-admin from changing status or uploading >256KB metadata
await db.exec(`update profiles set status = 'suspenso' where id = '${freeStudent}'`)
assert.equal(await value(`select status from profiles where id = '${freeStudent}'`), 'ativo')
await denied(`update profiles set metadata = jsonb_build_object('blob', repeat('a', 270000)) where id = '${freeStudent}'`)

// Rate-limit on claim_coupon blocks brute force after 5 invalid attempts (even when trying a valid code on 6th!)
await as('authenticated', couponStudent)
for (let i = 0; i < 4; i++) {
  assert.equal((await value(`select claim_coupon('ERRADO${i}')`)).ok, false)
}
const blockedValid = await value(`select claim_coupon('VALIDO99')`)
assert.equal(blockedValid.ok, false)
assert.match(blockedValid.error, /15 minutos/i)

// remover_premium does not cancel a paid Stripe subscription
await as('authenticated', other)
const stripeRemoveClaim = await value(`select claim_coupon('VOLTARFREE')`)
assert.equal(stripeRemoveClaim.ok, true)
await denied(`select activate_user_coupon('${stripeRemoveClaim.id}')`)

// grant_premium_days restricted to service_role and stacks +31 / +183 days accurately
await denied(`select grant_premium_days('${couponStudent}', 'materia-premium', 31, 'stripe', 'forged')`)
await as('service_role')
const end1 = await value(`select grant_premium_days('${couponStudent}', 'materia-premium', 31, 'stripe', 'sub_stack_1')`)
const end2 = await value(`select grant_premium_days('${couponStudent}', 'materia-premium-semestral', 183, 'stripe', 'sub_stack_2')`)
assert.ok(new Date(end2).getTime() - new Date(end1).getTime() >= 182 * 86400000)

await db.close()
console.log('Payment access tests passed: public catalog, private content, forged grants, purchases, isolation, idempotency, refunds, premium, expiry, freemium quota, server coupons and security hardening.')
