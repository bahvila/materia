import { sitePath } from './sitePaths'
import { requireSupabase, supabase } from './supabaseClient'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const APOSTILA_COLUMNS = 'id,titulo,slug,subtitulo,descricao,capa_path,preco_centavos,moeda,ano,categoria,tags,total_paginas,paginas_gratis,status,destaque,created_by,created_at,updated_at,published_at'
const SIMULADO_COLUMNS = 'id,titulo,slug,descricao,imagem_path,categoria,tags,nivel,duracao_minutos,quantidade_questoes,question_bank_id,is_premium,status,configuracao,created_by,created_at,updated_at,published_at'

class DocumentSnapshot {
  constructor(id, value) {
    this.id = id
    this.value = value
    this.exists = Boolean(value)
  }

  data() {
    return this.value
  }
}

class QuerySnapshot {
  constructor(rows = []) {
    this.docs = rows.map((row) => new DocumentSnapshot(row.id, row.data))
    this.size = this.docs.length
    this.empty = this.docs.length === 0
  }

  forEach(callback) {
    this.docs.forEach(callback)
  }
}

function throwIfError(error) {
  if (error) throw error
}

function centsFromLegacyPrice(value) {
  if (typeof value === 'number') return Math.round(value * 100)
  const normalized = String(value || '0').replace(/\./g, '').replace(',', '.')
  return Math.round((Number.parseFloat(normalized) || 0) * 100)
}

function legacyPriceFromCents(value) {
  return ((value || 0) / 100).toFixed(2).replace('.', ',')
}

function storagePublicUrl(bucket, path) {
  if (!path || /^https?:\/\//i.test(path)) return path || ''
  return requireSupabase().storage.from(bucket).getPublicUrl(path).data.publicUrl
}

async function pdfUrl(path) {
  if (!path || /^https?:\/\//i.test(path)) return path || ''
  const { data } = await requireSupabase().storage.from('apostila-pdfs').createSignedUrl(path, 3600)
  return data?.signedUrl || ''
}

async function apostilaFromRow(row) {
  return {
    id: row.id,
    titulo: row.titulo,
    subtitulo: row.subtitulo || '',
    descricao: row.descricao || '',
    preco: legacyPriceFromCents(row.preco_centavos),
    capaUrl: storagePublicUrl('apostila-capas', row.capa_path),
    pdfUrl: '',
    ano: row.ano ? String(row.ano) : '',
    categoria: row.categoria || '',
    tags: row.tags || [],
    ativo: row.status === 'publicado',
    status: row.status,
  }
}

function apostilaToRow(value) {
  const slug = value.slug || String(value.titulo || 'apostila')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  return {
    titulo: value.titulo,
    slug,
    subtitulo: value.subtitulo || '',
    descricao: value.descricao || '',
    preco_centavos: centsFromLegacyPrice(value.preco),
    capa_path: value.capaUrl || value.capa_path || '',
    pdf_path: value.pdfUrl || value.pdf_path || '',
    preview_pdf_path: value.previewPdfPath || null,
    ano: Number.parseInt(value.ano, 10) || null,
    categoria: value.categoria || null,
    tags: value.tags || [],
    status: value.ativo === false ? 'arquivado' : (value.status || 'publicado'),
    updated_at: new Date().toISOString(),
  }
}

function simuladoFromRow(row) {
  const config = row.configuracao || {}
  return {
    id: row.slug || row.id,
    uuid: row.id,
    colecaoQuestoes: row.slug || row.id,
    tituloVisivel: row.titulo,
    tags: row.tags || [],
    descricaoVisivel: row.descricao || '',
    nome: row.descricao ? `${row.titulo}: ${row.descricao}` : row.titulo,
    capaUrl: storagePublicUrl('apostila-capas', row.imagem_path),
    questoes_banca: row.quantidade_questoes ?? row.questoes?.length ?? config.questoes_banca ?? 20,
    tempo_banca: row.duracao_minutos || config.tempo_banca || 60,
    questionBankId: row.question_bank_id || null,
    filtros: config.filtros || {},
    incluirModoPersonalizado: config.incluir_modo_personalizado !== false,
    textoModoProva: typeof config.texto_modo_prova === 'string' ? config.texto_modo_prova : '',
    corCard: /^#[0-9a-f]{6}$/i.test(config.cor_card || '') ? config.cor_card : '#604b42',
    pagina: config.pagina && typeof config.pagina === 'object' ? config.pagina : {},
    ativo: row.status === 'publicado',
    isPremium: row.is_premium,
  }
}

function simuladoToRow(value, documentId) {
  const slug = value.colecaoQuestoes || value.id || documentId
  const titulo = value.tituloVisivel || value.titulo || value.nome?.split(':')[0]?.trim() || slug
  return {
    slug,
    titulo,
    tags: value.tags || [],
    descricao: value.descricaoVisivel || value.descricao || '',
    imagem_path: value.capaUrl || value.imagem_path || '',
    duracao_minutos: value.tempo_banca || value.duracao_minutos || 60,
    quantidade_questoes: value.questoes_banca || value.quantidade_questoes || 20,
    is_premium: value.isPremium || false,
    status: value.ativo === false ? 'arquivado' : 'publicado',
    configuracao: {
      ...(value.configuracao || {}),
      filtros: value.filtros || {},
      ...(value.incluirModoPersonalizado !== undefined ? { incluir_modo_personalizado: Boolean(value.incluirModoPersonalizado) } : {}),
      ...(value.textoModoProva !== undefined ? { texto_modo_prova: String(value.textoModoProva || '').trim() } : {}),
      ...(value.corCard !== undefined ? { cor_card: String(value.corCard || '#604b42').trim() } : {}),
      ...(value.pagina !== undefined ? { pagina: value.pagina } : {}),
    },
    updated_at: new Date().toISOString(),
  }
}

function questionFromRow(row) {
  return {
    id: row.id,
    ...(row.metadata || {}),
    Enunciado: row.enunciado,
    Explicacao: row.comentario || row.metadata?.Explicacao || '',
    dificuldade: row.dificuldade || '',
    assunto: row.assunto || '',
    subsecao: row.subsecao || '',
    secao: row.secao || '',
    capitulo: row.capitulo || '',
    modulo: row.modulo || '',
    bloco: row.bloco ?? row.metadata?.bloco ?? '',
  }
}

function questionToStored(value, id = crypto.randomUUID()) {
  return {
    id,
    enunciado: value.Enunciado || value.enunciado || '',
    comentario: value.Explicacao || value.comentario || '',
    dificuldade: value.dificuldade || null,
    assunto: value.assunto || null,
    subsecao: value.subsecao || null,
    secao: value.secao || null,
    capitulo: value.capitulo || null,
    modulo: value.modulo || null,
    bloco: value.bloco || null,
    status: value.ativo === false ? 'arquivado' : 'publicado',
    metadata: value,
  }
}

function matchesQuestionFilters(question, filters = []) {
  return filters.every(([field, operator, value]) => {
    if (field === 'simuladoId' || operator !== '==') return true
    return questionFromRow(question)[field] === value
  })
}

function couponFromRow(row) {
  return {
    id: row.id,
    codigo: row.codigo,
    tipo: row.tipo,
    valor: row.valor,
    ativoParaObter: row.ativo,
    ativo: row.ativo,
    titulo: row.metadata?.titulo || row.codigo,
    expira: row.valid_until || 'nunca',
    ...(row.metadata || {}),
  }
}

function couponToRow(value, documentId) {
  return {
    codigo: String(value.codigo || documentId || '').toUpperCase(),
    tipo: value.tipo || 'percentual',
    valor: value.valor || 0,
    limite_total: value.limiteUsos ?? value.limite_total ?? null,
    ativo: value.ativoParaObter ?? value.ativo ?? true,
    valid_from: value.valid_from || null,
    valid_until: value.expiraEmMs ? new Date(value.expiraEmMs).toISOString() : (value.valid_until || null),
    metadata: value,
    updated_at: new Date().toISOString(),
  }
}

function normalizeQuota(data) {
  if (!data || typeof data !== 'object') return null
  return {
    isUnlimited: data.is_unlimited === true,
    disponiveis: typeof data.disponiveis === 'number' ? data.disponiveis : 2,
    ultimaRenovacaoMs: typeof data.ultima_renovacao_ms === 'number' ? data.ultima_renovacao_ms : null,
    msParaProxima: typeof data.ms_para_proxima === 'number' ? data.ms_para_proxima : 0,
  }
}

async function profileSnapshot(userId) {
  const client = requireSupabase()
  const results = await Promise.all([
    client.from('profiles').select('*').eq('id', userId).maybeSingle(),
    client.from('user_apostilas').select('apostila_id,expires_at').eq('user_id', userId).is('revoked_at', null),
    client.from('reading_progress').select('apostila_id,pagina_atual').eq('user_id', userId),
    client.from('subscriptions').select('id,provider,status,current_period_end,plans(nome,slug)').eq('user_id', userId).in('status', ['active', 'trialing']),
    client.from('user_simulados').select('simulado_id').eq('user_id', userId).is('revoked_at', null),
    client.rpc('has_premium_access'),
  ])
  results.forEach(result => throwIfError(result.error))
  const [{ data: profile }, { data: accesses }, { data: progress }, { data: subscriptions }, { data: simulados }, { data: isPremium }] = results
  if (!profile) return null
  let serverQuota = null
  try {
    const quotaResult = await client.rpc('get_my_simulado_quota')
    if (!quotaResult.error && quotaResult.data) serverQuota = normalizeQuota(quotaResult.data)
  } catch { /* fallback para metadata se a migração ainda não foi executada */ }
  let serverCoupons = []
  try {
    const couponsResult = await client.rpc('get_my_coupons')
    if (!couponsResult.error && Array.isArray(couponsResult.data)) serverCoupons = couponsResult.data
  } catch { /* sem cupons até a migração ser executada */ }
  const progressoPaginas = Object.fromEntries((progress || []).map((item) => [item.apostila_id, item.pagina_atual]))
  const activeSubscriptions = (subscriptions || []).filter((item) =>
    ['materia-premium', 'materia-premium-semestral'].includes(item.plans?.slug) && new Date(item.current_period_end) > new Date()
  )
  activeSubscriptions.sort((a, b) => new Date(b.current_period_end) - new Date(a.current_period_end))
  const activeSubscription = activeSubscriptions[0] || null
  const possuiAssinaturaStripe = activeSubscriptions.some((item) => item.provider === 'stripe')
  return {
    nome: profile.nome,
    email: profile.email,
    tipoUsuario: profile.tipo_usuario,
    isPremium,
    planoAssinado: activeSubscription?.plans || null,
    premiumExpiraEm: activeSubscription?.current_period_end || null,
    possuiAssinaturaStripe,
    bibliotecaIds: (accesses || []).filter(item => !item.expires_at || new Date(item.expires_at) > new Date()).map((item) => item.apostila_id),
    simuladosComprados: (simulados || []).map(item => item.simulado_id),
    simuladosAdicionados: profile.metadata?.simuladosAdicionados || [],
    progressoPaginas,
    cupons: serverCoupons,
    historico: profile.metadata?.historico || [],
    cotaSimulados: serverQuota || profile.metadata?.cotaSimulados || null,
  }
}

async function saveProfile(userId, values, merge = true) {
  const client = requireSupabase()
  let existingProfile = null
  if (merge) {
    const { data, error } = await client
      .from('profiles')
      .select('id,nome,email,metadata')
      .eq('id', userId)
      .maybeSingle()
    throwIfError(error)
    existingProfile = data || null
  }
  const currentMeta = existingProfile?.metadata && typeof existingProfile.metadata === 'object'
    ? existingProfile.metadata
    : {}
  const metadata = {
    simuladosAdicionados: values.simuladosAdicionados ?? currentMeta.simuladosAdicionados ?? [],
    historico: values.historico ?? currentMeta.historico ?? [],
    cotaSimulados: values.cotaSimulados !== undefined ? values.cotaSimulados : (currentMeta.cotaSimulados ?? null),
  }
  const nowIso = new Date().toISOString()
  if (existingProfile) {
    const patch = {
      metadata,
      updated_at: nowIso,
    }
    if (values.nome !== undefined) patch.nome = values.nome
    if (values.email !== undefined) patch.email = values.email
    const { error } = await client.from('profiles').update(patch).eq('id', userId)
    throwIfError(error)
  } else {
    const row = {
      id: userId,
      nome: values.nome ?? null,
      email: values.email ?? null,
      metadata,
      updated_at: nowIso,
    }
    const { error } = await client.from('profiles').upsert(row, { onConflict: 'id' })
    throwIfError(error)
  }

  if (values.progressoPaginas) {
    const rows = Object.entries(values.progressoPaginas)
      .filter(([apostilaId]) => UUID_PATTERN.test(apostilaId))
      .map(([apostilaId, pagina]) => ({ user_id: userId, apostila_id: apostilaId, pagina_atual: pagina, last_read_at: nowIso }))
    if (rows.length) throwIfError((await client.from('reading_progress').upsert(rows, { onConflict: 'user_id,apostila_id' })).error)
  }
  return { id: userId, metadata }
}

async function findSimulado(identifier, withQuestions = false) {
  const client = requireSupabase()
  let query = client.from('simulados').select(SIMULADO_COLUMNS)
  query = UUID_PATTERN.test(identifier) ? query.eq('id', identifier) : query.eq('slug', identifier)
  const { data, error } = await query.maybeSingle()
  throwIfError(error)
  if (data && withQuestions) data.questoes = await storedQuestions(data.id)
  return data
}

async function storedQuestions(identifier) {
  const { data, error } = await requireSupabase().rpc('get_simulado_questions', { identifier })
  throwIfError(error)
  return data || []
}

async function ensureSimulado(identifier) {
  const existing = await findSimulado(identifier, true)
  if (existing) return existing
  const title = identifier.replace(/^simulado[-_]?/i, '').split(/[-_]/).filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(' ') || 'Simulado'
  const { data, error } = await requireSupabase().from('simulados').insert({
    slug: identifier,
    titulo: title,
    descricao: 'Simulado Completo',
    status: 'publicado',
  }).select(SIMULADO_COLUMNS).single()
  throwIfError(error)
  return data
}

async function saveSimuladoQuestions(simulado, questions) {
  const { error } = await requireSupabase().from('simulados').update({
    questoes: questions,
    quantidade_questoes: questions.length,
    updated_at: new Date().toISOString(),
  }).eq('id', simulado.id)
  throwIfError(error)
}

async function findStoredQuestion(collectionName, questionId) {
  if (collectionName !== 'questoes') {
    const simulado = await findSimulado(collectionName, true)
    const question = (simulado?.questoes || []).find((item) => item.id === questionId)
    return { simulado, question }
  }

  const { data, error } = await requireSupabase().from('simulados').select('id,slug')
  throwIfError(error)
  for (const simulado of data || []) {
    simulado.questoes = await storedQuestions(simulado.id)
    const question = (simulado.questoes || []).find((item) => item.id === questionId)
    if (question) return { simulado, question }
  }
  return { simulado: null, question: null }
}

async function listQuestions(collectionName, filters = [], limitValue) {
  const client = requireSupabase()
  let rows = []
  if (collectionName === 'questoes') {
    const simuladoFilter = filters.find(([field, operator]) => field === 'simuladoId' && operator === '==')
    if (simuladoFilter) {
      rows = await storedQuestions(simuladoFilter[2])
    } else {
      const result = await client.from('simulados').select('id')
      throwIfError(result.error)
      rows = (await Promise.all((result.data || []).map(simulado => storedQuestions(simulado.id)))).flat()
    }
  } else {
    rows = await storedQuestions(collectionName)
  }
  rows = rows.filter((question) => matchesQuestionFilters(question, filters))
  return rows.slice(0, limitValue || rows.length).map(questionFromRow)
}

class CollectionReference {
  constructor(name, options = {}) {
    this.name = name
    this.filters = options.filters || []
    this.limitValue = options.limitValue || null
    this.order = options.order || null
    this.parentUserId = options.parentUserId || null
  }

  doc(id) {
    return new DocumentReference(this.name, id, { parentUserId: this.parentUserId })
  }

  where(field, operator, value) {
    return new CollectionReference(this.name, { ...this, filters: [...this.filters, [field, operator, value]] })
  }

  limit(value) {
    return new CollectionReference(this.name, { ...this, limitValue: value })
  }

  orderBy(field, direction = 'asc') {
    return new CollectionReference(this.name, { ...this, order: [field, direction] })
  }

  async get() {
    const client = requireSupabase()
    let values = []
    if (this.name === 'apostilas') {
      let query = client.from('apostilas').select(APOSTILA_COLUMNS).order('created_at', { ascending: false })
      if (this.limitValue) query = query.limit(this.limitValue)
      const { data, error } = await query
      throwIfError(error)
      values = await Promise.all((data || []).map(apostilaFromRow))
    } else if (this.name === 'simulados_info') {
      let query = client.from('simulados').select(SIMULADO_COLUMNS).order('created_at', { ascending: false })
      if (this.limitValue) query = query.limit(this.limitValue)
      const { data, error } = await query
      throwIfError(error)
      values = (data || []).map(simuladoFromRow)
    } else if (this.name === 'cupons_sistema') {
      let query = client.from('coupons').select('*').order('created_at', { ascending: false })
      if (this.limitValue) query = query.limit(this.limitValue)
      const { data, error } = await query
      throwIfError(error)
      values = (data || []).map(couponFromRow)
    } else if (this.name === 'historico' && this.parentUserId) {
      const profile = await profileSnapshot(this.parentUserId)
      values = [...(profile?.historico || [])]
      if (this.order?.[0] === 'timestamp') values.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)))
      values = values.slice(0, this.limitValue || values.length)
    } else {
      values = await listQuestions(this.name, this.filters, this.limitValue)
    }
    return new QuerySnapshot(values.map((value) => ({ id: value.id || crypto.randomUUID(), data: value })))
  }

  async add(value) {
    const client = requireSupabase()
    if (this.name === 'apostilas') {
      const { data, error } = await client.from('apostilas').insert(apostilaToRow(value)).select('id').single()
      throwIfError(error)
      return this.doc(data.id)
    }
    if (this.name === 'historico' && this.parentUserId) {
      const profile = await profileSnapshot(this.parentUserId)
      const record = { id: crypto.randomUUID(), ...value }
      await saveProfile(this.parentUserId, { historico: [record, ...(profile?.historico || [])].slice(0, 50) })
      return this.doc(record.id)
    }
    if (this.name === 'questoes') {
      throw new Error('Informe o simulado da questão; questões agora pertencem diretamente a um simulado.')
    }
    const simulado = await ensureSimulado(this.name)
    const question = questionToStored(value)
    await saveSimuladoQuestions(simulado, [...(simulado.questoes || []), question])
    return this.doc(question.id)
  }
}

class DocumentReference {
  constructor(collectionName, id, options = {}) {
    this.collectionName = collectionName
    this.id = id
    this.parentUserId = options.parentUserId || null
  }

  collection(name) {
    return new CollectionReference(name, { parentUserId: this.id })
  }

  async get() {
    const client = requireSupabase()
    if (this.collectionName === 'usuarios') return new DocumentSnapshot(this.id, await profileSnapshot(this.id))
    if (this.collectionName === 'apostilas') {
      const { data, error } = await client.from('apostilas').select(APOSTILA_COLUMNS).eq('id', this.id).maybeSingle()
      throwIfError(error)
      return new DocumentSnapshot(this.id, data ? await apostilaFromRow(data) : null)
    }
    if (this.collectionName === 'simulados_info') {
      const data = await findSimulado(this.id)
      return new DocumentSnapshot(this.id, data ? simuladoFromRow(data) : null)
    }
    if (this.collectionName === 'cupons_sistema') {
      const { data, error } = await client.from('coupons').select('*').eq('codigo', this.id.toUpperCase()).maybeSingle()
      throwIfError(error)
      return new DocumentSnapshot(data?.id || this.id, data ? couponFromRow(data) : null)
    }
    const { question } = await findStoredQuestion(this.collectionName, this.id)
    return new DocumentSnapshot(this.id, question ? questionFromRow(question) : null)
  }

  async set(value, options = {}) {
    const client = requireSupabase()
    if (this.collectionName === 'usuarios') return saveProfile(this.id, value, options.merge)
    if (this.collectionName === 'simulados_info') {
      const existing = await findSimulado(this.id)
      const row = simuladoToRow(value, this.id)
      if (existing) row.id = existing.id
      const { error } = await client.from('simulados').upsert(row, { onConflict: existing ? 'id' : 'slug' })
      throwIfError(error)
      return
    }
    if (this.collectionName === 'cupons_sistema') {
      const { error } = await client.from('coupons').upsert(couponToRow(value, this.id), { onConflict: 'codigo' })
      throwIfError(error)
      return
    }
    if (this.collectionName === 'apostilas') {
      const { error } = await client.from('apostilas').upsert({ id: this.id, ...apostilaToRow(value) })
      throwIfError(error)
      return
    }
    if (this.collectionName === 'questoes') {
      throw new Error('Informe o simulado da questão; questões agora pertencem diretamente a um simulado.')
    }
    const simulado = await ensureSimulado(this.collectionName)
    const questions = [...(simulado.questoes || [])]
    const index = questions.findIndex((item) => item.id === this.id)
    const question = questionToStored(value, this.id)
    if (index >= 0) questions[index] = question
    else questions.push(question)
    await saveSimuladoQuestions(simulado, questions)
  }

  async update(value) {
    const current = await this.get()
    if (!current.exists) throw new Error(`Registro não encontrado: ${this.id}`)
    if (this.collectionName === 'apostilas') {
      const row = apostilaToRow({ ...current.data(), ...value })
      // Public snapshots deliberately omit PDF locations. Metadata edits must preserve them.
      if (!Object.hasOwn(value, 'pdfUrl') && !Object.hasOwn(value, 'pdf_path')) delete row.pdf_path
      if (!Object.hasOwn(value, 'previewPdfPath')) delete row.preview_pdf_path
      const { error } = await requireSupabase().from('apostilas').update(row).eq('id', this.id)
      throwIfError(error)
      return
    }
    return this.set({ ...current.data(), ...value }, { merge: true })
  }

  async delete() {
    const client = requireSupabase()
    const table = this.collectionName === 'apostilas' ? 'apostilas'
      : this.collectionName === 'simulados_info' ? 'simulados'
        : this.collectionName === 'cupons_sistema' ? 'coupons' : null
    if (!table) {
      const { simulado } = await findStoredQuestion(this.collectionName, this.id)
      if (!simulado) return
      await saveSimuladoQuestions(simulado, (simulado.questoes || []).filter((item) => item.id !== this.id))
      return
    }
    const field = this.collectionName === 'simulados_info' ? (UUID_PATTERN.test(this.id) ? 'id' : 'slug')
      : this.collectionName === 'cupons_sistema' ? 'codigo' : 'id'
    const { error } = await client.from(table).delete().eq(field, field === 'codigo' ? this.id.toUpperCase() : this.id)
    throwIfError(error)
  }
}

function mapAuthUser(user) {
  if (!user) return null
  return {
    ...user,
    uid: user.id,
    displayName: user.user_metadata?.full_name || user.user_metadata?.name || user.email?.split('@')[0] || null,
  }
}

function createAuthAdapter() {
  const client = requireSupabase()
  const adapter = {
    currentUser: null,
    async signInWithPopup() {
      const width = 520
      const height = 680
      const left = Math.max(0, window.screenX + (window.outerWidth - width) / 2)
      const top = Math.max(0, window.screenY + (window.outerHeight - height) / 2)
      const popup = window.open(
        'about:blank',
        'materia-google-login',
        `popup=yes,width=${width},height=${height},left=${Math.round(left)},top=${Math.round(top)}`,
      )
      if (!popup) throw new Error('O navegador bloqueou a janela de login do Google. Permita popups para este site.')
      popup.document.title = 'Entrar com Google'

      const { data, error } = await client.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: `${window.location.origin}${sitePath('?oauth_popup=google')}`,
          skipBrowserRedirect: true,
        },
      })
      if (error || !data?.url) {
        popup.close()
        throw error || new Error('O Supabase não retornou a URL de autenticação do Google.')
      }
      popup.location.replace(data.url)

      return new Promise((resolve, reject) => {
        let finished = false
        let closedWindowCheck
        let timeout
        let authListener
        const finish = (callback) => {
          if (finished) return
          finished = true
          clearInterval(closedWindowCheck)
          clearTimeout(timeout)
          authListener?.subscription.unsubscribe()
          callback()
        }
        const { data: listener } = client.auth.onAuthStateChange((_event, session) => {
          if (!session?.user) return
          popup.close()
          finish(() => resolve({ user: mapAuthUser(session.user), session }))
        })
        authListener = listener
        closedWindowCheck = setInterval(async () => {
          if (!popup.closed) return
          const { data: sessionData } = await client.auth.getSession()
          if (sessionData.session?.user) {
            finish(() => resolve({ user: mapAuthUser(sessionData.session.user), session: sessionData.session }))
          } else {
            finish(() => reject(new Error('A janela de login do Google foi fechada antes da autenticação.')))
          }
        }, 500)
        timeout = setTimeout(() => {
          popup.close()
          finish(() => reject(new Error('O login com Google excedeu o tempo limite.')))
        }, 120_000)
      })
    },
    async signInWithEmailAndPassword(email, password) {
      const { data, error } = await client.auth.signInWithPassword({ email, password })
      throwIfError(error)
      return data
    },
    async signOut() {
      const { error } = await client.auth.signOut()
      throwIfError(error)
    },
    onAuthStateChanged(callback) {
      let lastNotifiedUid = undefined
      const notify = (user, force = false) => {
        const mapped = mapAuthUser(user)
        const nextUid = mapped?.uid || null
        adapter.currentUser = mapped
        if (!force && nextUid === lastNotifiedUid) return
        lastNotifiedUid = nextUid
        callback(mapped)
      }
      client.auth.getUser().then(({ data }) => {
        notify(data.user)
      })
      const { data } = client.auth.onAuthStateChange((event, session) => {
        if (event === 'TOKEN_REFRESHED' && (session?.user?.id || null) === lastNotifiedUid) return
        notify(session?.user, event === 'SIGNED_OUT')
      })
      return () => data.subscription.unsubscribe()
    },
  }
  return adapter
}

async function openStripeSession(name, body, failureMessage) {
  const { data, error } = await supabase.functions.invoke(name, { body })
  if (error) {
    const detail = await error.context?.json?.().catch(() => null)
    const status = error.context?.status
    const message = status === 401
      ? 'Sua sessão expirou. Entre novamente para continuar.'
      : detail?.error || failureMessage
    throw Object.assign(new Error(message), { code: detail?.code })
  }
  if (!data?.url) throw new Error(failureMessage)
  window.location.assign(data.url)
}

export function installSupabaseFirebaseAdapter() {
  if (!supabase) return false
  if (window.opener && new URLSearchParams(window.location.search).get('oauth_popup') === 'google') {
    const closeAuthenticatedPopup = (session) => {
      if (session?.user) window.setTimeout(() => window.close(), 150)
    }
    supabase.auth.getSession().then(({ data }) => closeAuthenticatedPopup(data.session))
    supabase.auth.onAuthStateChange((_event, session) => closeAuthenticatedPopup(session))
  }
  const authAdapter = createAuthAdapter()
  const options = { projectId: new URL(import.meta.env.VITE_SUPABASE_URL).hostname.split('.')[0], provider: 'supabase' }
  function auth() { return authAdapter }
  auth.GoogleAuthProvider = class GoogleAuthProvider {}
  window.firebase = {
    initializeApp: () => window.firebase,
    app: () => ({ options }),
    firestore: Object.assign(() => ({ collection: (name) => new CollectionReference(name) }), {
      FieldValue: { serverTimestamp: () => new Date().toISOString() },
    }),
    auth,
  }
  window.supabase = supabase
  window.materiaPayments = {
    async checkout(tipo, contentId, plano) {
      await openStripeSession('stripe-checkout', { tipo, contentId, plano }, 'O serviço de pagamento não respondeu. Tente novamente.')
    },
    async portal() {
      await openStripeSession('stripe-portal', {}, 'Não foi possível abrir sua assinatura. Tente novamente.')
    },
    async access(tipo, id) {
      const { data, error } = await supabase.rpc(tipo === 'apostila' ? 'can_access_apostila' : 'can_access_simulado', { content_id: id })
      throwIfError(error)
      return data === true
    },
    async simuladoQuota() {
      const { data, error } = await supabase.rpc('get_my_simulado_quota')
      throwIfError(error)
      return normalizeQuota(data)
    },
    async startSimulado(identifier, modo = 'prova', qtd = null) {
      let result = await supabase.rpc('start_simulado_attempt_v2', { identifier, p_modo: modo, p_qtd: qtd })
      if (result.error && /start_simulado_attempt_v2/i.test(result.error.message || '')) {
        result = await supabase.rpc('start_simulado_attempt', { identifier })
      }
      throwIfError(result.error)
      return {
        questions: (result.data?.questions || []).map(questionFromRow),
        quota: normalizeQuota(result.data?.quota),
      }
    },
    async listCoupons() {
      const { data, error } = await supabase.rpc('get_my_coupons')
      throwIfError(error)
      return Array.isArray(data) ? data : []
    },
    async claimCoupon(codigo) {
      const { data, error } = await supabase.rpc('claim_coupon', { p_codigo: codigo })
      throwIfError(error)
      if (data?.ok === false) throw new Error(data.error || 'Código de cupom inválido.')
      return data
    },
    async activateCoupon(userCouponId) {
      const { data, error } = await supabase.rpc('activate_user_coupon', { p_user_coupon_id: userCouponId })
      throwIfError(error)
      return data
    },
    async pdf(id, preview = false) {
      const { data, error } = await supabase.rpc('get_apostila_pdf', { content_id: id, preview })
      throwIfError(error)
      if (!data) throw new Error(preview ? 'A amostra desta apostila ainda não está disponível.' : 'PDF indisponível.')
      return pdfUrl(data)
    },
  }
  window.materiaAttempts = {
    async loadActive(userId) {
      if (!userId) return null
      const { data, error } = await supabase
        .from('attempts')
        .select('id,simulado_id,modo,status,total_questoes,duracao_segundos,configuracao,respostas,started_at')
        .eq('user_id', userId)
        .eq('status', 'em_andamento')
        .order('started_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      throwIfError(error)
      return data || null
    },
    async start({ userId, simuladoUuid, modo, totalQuestoes, duracaoSegundos, configuracao, respostas }) {
      if (!userId || !simuladoUuid) return null
      const nowIso = new Date().toISOString()
      await supabase
        .from('attempts')
        .update({ status: 'abandonado', finished_at: nowIso })
        .eq('user_id', userId)
        .eq('status', 'em_andamento')
      const { data, error } = await supabase
        .from('attempts')
        .insert({
          user_id: userId,
          simulado_id: simuladoUuid,
          modo: modo || 'banca',
          status: 'em_andamento',
          total_questoes: Number(totalQuestoes) || 0,
          duracao_segundos: Number(duracaoSegundos) || 0,
          configuracao: configuracao || {},
          respostas: Array.isArray(respostas) ? respostas : [],
          started_at: nowIso,
        })
        .select('id,started_at')
        .single()
      throwIfError(error)
      return data || null
    },
    async updateProgress(attemptId, { configuracao, respostas }) {
      if (!attemptId) return
      const payload = {}
      if (configuracao !== undefined) payload.configuracao = configuracao
      if (respostas !== undefined) payload.respostas = respostas
      const { error } = await supabase
        .from('attempts')
        .update(payload)
        .eq('id', attemptId)
        .eq('status', 'em_andamento')
      throwIfError(error)
    },
    async finish(attemptId, { status = 'finalizado', totalAcertos = 0, nota = null, respostas = [] } = {}) {
      if (!attemptId) return
      const { error } = await supabase
        .from('attempts')
        .update({
          status,
          total_acertos: Number(totalAcertos) || 0,
          nota: typeof nota === 'number' && Number.isFinite(nota) ? nota : null,
          respostas: Array.isArray(respostas) ? respostas : [],
          finished_at: new Date().toISOString(),
        })
        .eq('id', attemptId)
      throwIfError(error)
    },
  }
  window.materiaReports = {
    async submit({ questionId, simuladoIdentifier = null, motivo = null, detalhes = null, snapshot = {} }) {
      const { data, error } = await supabase.rpc('report_question', {
        p_question_id: String(questionId || ''),
        p_simulado_identifier: simuladoIdentifier || null,
        p_motivo: motivo || null,
        p_detalhes: detalhes || null,
        p_snapshot: snapshot && typeof snapshot === 'object' ? snapshot : {},
      })
      throwIfError(error)
      return data || { ok: true, already_reported: false }
    },
    async list(status = 'aberto') {
      const { data, error } = await supabase.rpc('admin_list_reported_questions', {
        p_status: status || 'aberto',
      })
      throwIfError(error)
      return Array.isArray(data) ? data : []
    },
    async resolve({ questionId, questionBankId = null, simuladoId = null, questionData = null, action = 'save' }) {
      const { data, error } = await supabase.rpc('admin_update_reported_question', {
        p_question_id: String(questionId || ''),
        p_question_bank_id: questionBankId || null,
        p_simulado_id: simuladoId || null,
        p_question_data: questionData || null,
        p_action: action || 'save',
      })
      throwIfError(error)
      return data || { ok: true }
    },
  }
  window.materiaMaintenance = {
    async getStatus() {
      const { data, error } = await supabase.rpc('get_maintenance_status')
      if (error) {
        if (/get_maintenance_status/i.test(error.message || '')) return null
        throw error
      }
      return data || null
    },
    async save({
      maintenanceActive = false,
      maintenanceScheduledAt = null,
      blockSimuladosHoursBefore = 0,
      homeNoticeText = '',
      maintenanceTitle = 'MATÉRIA EM MANUTENÇÃO',
      maintenanceSubtitle = 'VOLTAMOS LOGO',
      maintenanceFooter = 'agradecemos a compreensão',
    } = {}) {
      const { data, error } = await supabase.rpc('admin_save_maintenance_settings', {
        p_maintenance_active: Boolean(maintenanceActive),
        p_maintenance_scheduled_at: maintenanceScheduledAt || null,
        p_block_simulados_hours_before: Math.max(0, Math.min(168, Number(blockSimuladosHoursBefore) || 0)),
        p_home_notice_text: String(homeNoticeText || ''),
        p_maintenance_title: String(maintenanceTitle || 'MATÉRIA EM MANUTENÇÃO'),
        p_maintenance_subtitle: String(maintenanceSubtitle || 'VOLTAMOS LOGO'),
        p_maintenance_footer: String(maintenanceFooter || 'agradecemos a compreensão'),
      })
      throwIfError(error)
      return data || null
    },
  }
  window.materiaAccount = {
    async deleteAccount({ motivos = [], detalhes = '' } = {}) {
      const { data, error } = await supabase.functions.invoke('delete-account', {
        body: { motivos, detalhes },
      })
      if (error) {
        const detail = await error.context?.json?.().catch(() => null)
        const status = error.context?.status
        const message = status === 401
          ? 'Sua sessão expirou. Entre novamente para excluir sua conta.'
          : detail?.error || 'Não foi possível excluir sua conta agora. Tente novamente.'
        throw new Error(message)
      }
      if (data?.error) throw new Error(data.error)
      return data || { ok: true }
    },
    async listCancellations() {
      const { data, error } = await supabase.rpc('admin_list_account_cancellations')
      throwIfError(error)
      return Array.isArray(data) ? data : []
    },
  }
  window.materiaContent = { simuladoColumns: SIMULADO_COLUMNS, questions: storedQuestions }
  return true
}

