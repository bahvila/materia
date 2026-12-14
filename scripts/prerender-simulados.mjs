import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'

const DIST_DIR = join(process.cwd(), 'dist')
const BASE_HTML_PATH = join(DIST_DIR, 'index.html')

function loadLocalEnv() {
  for (const filename of ['.env.local', '.env']) {
    const fullPath = join(process.cwd(), filename)
    if (!existsSync(fullPath)) continue
    const lines = readFileSync(fullPath, 'utf8').split(/\r?\n/)
    for (const line of lines) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
      if (!match || process.env[match[1]]) continue
      const value = match[2].replace(/^['"]|['"]$/g, '')
      process.env[match[1]] = value
    }
  }
}

function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function escapeXml(text) {
  return escapeHtml(text)
}

function resolveSiteOrigin() {
  if (process.env.VITE_SITE_ORIGIN) {
    return process.env.VITE_SITE_ORIGIN.replace(/\/+$/, '')
  }
  for (const candidate of [join(process.cwd(), 'public', 'CNAME'), join(process.cwd(), 'CNAME')]) {
    if (!existsSync(candidate)) continue
    const domain = readFileSync(candidate, 'utf8').trim().split(/\r?\n/)[0]?.trim()
    if (domain) return `https://${domain.replace(/^https?:\/\//i, '').replace(/\/+$/, '')}`
  }
  return 'https://materiaedu.com'
}

function resolveBasePath() {
  const raw = process.env.VITE_BASE_PATH || '/'
  const withLeading = raw.startsWith('/') ? raw : `/${raw}`
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`
}

function resolveCoverUrl(supabaseUrl, imagemPath) {
  const path = String(imagemPath || '').trim()
  if (!path) return ''
  if (/^https?:\/\//i.test(path)) return path
  const cleanBase = String(supabaseUrl || '').replace(/\/+$/, '')
  if (!cleanBase) return ''
  return `${cleanBase}/storage/v1/object/public/apostila-capas/${path.replace(/^\/+/, '')}`
}

async function fetchPublishedSimulados(supabaseUrl, publishableKey) {
  const endpoint = new URL('/rest/v1/simulados', supabaseUrl)
  endpoint.searchParams.set('status', 'eq.publicado')
  endpoint.searchParams.set(
    'select',
    'id,slug,titulo,descricao,imagem_path,duracao_minutos,quantidade_questoes,configuracao,updated_at',
  )
  endpoint.searchParams.set('order', 'updated_at.desc')

  const response = await fetch(endpoint, {
    headers: {
      apikey: publishableKey,
      Authorization: `Bearer ${publishableKey}`,
      Accept: 'application/json',
    },
  })
  if (!response.ok) {
    throw new Error(`Falha ao consultar simulados publicados (${response.status}).`)
  }
  const rows = await response.json()
  return Array.isArray(rows) ? rows : []
}

function buildSimuladoHtml(templateHtml, simulado, { origin, basePath, supabaseUrl }) {
  const pagina = simulado.configuracao?.pagina || {}
  const titulo = String(simulado.titulo || 'Simulado').trim()
  const descricao = String(simulado.descricao || '').trim()
  const seoTitle = descricao ? `${titulo} — ${descricao} | Matéria` : `${titulo} | Matéria`
  const paragrafos = String(pagina.texto_apresentacao || '')
    .split(/\r?\n\s*\r?\n|\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean)
  const seoDescription = (
    paragrafos[0]
    || `Pratique com o ${titulo}${descricao ? ` (${descricao})` : ''} online na Matéria, com gabarito comentado e questão de teste interativa.`
  ).slice(0, 160)

  const slug = encodeURIComponent(simulado.slug)
  const canonicalUrl = `${origin}${basePath}simulado/${slug}`
  const coverUrl = resolveCoverUrl(supabaseUrl, simulado.imagem_path)
  const topicos = Array.isArray(pagina.topicos_estudo) ? pagina.topicos_estudo : []
  const depoimentos = Array.isArray(pagina.depoimentos) ? pagina.depoimentos : []

  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'Course',
    name: descricao ? `${titulo} — ${descricao}` : titulo,
    description: seoDescription,
    url: canonicalUrl,
    ...(coverUrl ? { image: coverUrl } : {}),
    provider: {
      '@type': 'Organization',
      name: 'Matéria',
      url: origin,
    },
  }).replaceAll('</script>', '<\\/script>')

  const extraHeadTags = [
    `<meta property="og:type" content="website">`,
    `<meta property="og:url" content="${escapeHtml(canonicalUrl)}">`,
    ...(coverUrl ? [`<meta property="og:image" content="${escapeHtml(coverUrl)}">`] : []),
    `<script id="seo-jsonld-simulado" type="application/ld+json">${jsonLd}</script>`,
  ].join('\n    ')

  const topicosHtml = topicos.length
    ? `<h2>O que você vai estudar</h2><ul>${topicos.map((item) => {
      const label = typeof item === 'string'
        ? item
        : [item?.sigla, item?.descricao].filter(Boolean).join(': ')
      return label ? `<li>${escapeHtml(label)}</li>` : ''
    }).join('')}</ul>`
    : ''

  const depoimentosHtml = depoimentos.length
    ? `<section><h2>Depoimentos</h2>${depoimentos.map((dep) => {
      if (!dep?.texto) return ''
      return `<blockquote><p>${escapeHtml(dep.texto)}</p><footer>${escapeHtml(dep.nome || 'Estudante')}</footer></blockquote>`
    }).join('')}</section>`
    : ''

  const noscriptBody = `
      <main>
        <h1>${escapeHtml(titulo)}</h1>
        ${descricao ? `<p>${escapeHtml(descricao)}</p>` : ''}
        ${paragrafos.map((p) => `<p>${escapeHtml(p)}</p>`).join('')}
        ${topicosHtml}
        ${depoimentosHtml}
        <p>Ative o JavaScript para responder à questão de teste e iniciar o simulado.</p>
        <a href="${escapeHtml(`${basePath}privacidade.html`)}">Política de Privacidade</a> · <a href="${escapeHtml(`${basePath}termos.html`)}">Termos de Uso</a>
      </main>`

  return templateHtml
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtml(seoTitle)}</title>`)
    .replace(/<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i, `<meta name="description" content="${escapeHtml(seoDescription)}">`)
    .replace(/<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/i, `<meta property="og:title" content="${escapeHtml(seoTitle)}">`)
    .replace(/<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/i, `<meta property="og:description" content="${escapeHtml(seoDescription)}">`)
    .replace(/<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/i, `<link rel="canonical" href="${escapeHtml(canonicalUrl)}">`)
    .replace('</head>', `    ${extraHeadTags}\n  </head>`)
    .replace(/<noscript>[\s\S]*?<\/noscript>/i, `<noscript>${noscriptBody}\n    </noscript>`)
}

function buildSitemapXml(origin, basePath, simulados) {
  const today = new Date().toISOString().slice(0, 10)
  const urls = [
    { loc: `${origin}${basePath}`, lastmod: today, priority: '1.0' },
    ...simulados.map((sim) => ({
      loc: `${origin}${basePath}simulado/${encodeURIComponent(sim.slug)}`,
      lastmod: (sim.updated_at || today).slice(0, 10),
      priority: '0.9',
    })),
  ]

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((item) => `  <url>
    <loc>${escapeXml(item.loc)}</loc>
    <lastmod>${escapeXml(item.lastmod)}</lastmod>
    <priority>${item.priority}</priority>
  </url>`).join('\n')}
</urlset>
`
}

async function main() {
  if (!existsSync(BASE_HTML_PATH)) {
    console.warn('[prerender] dist/index.html não encontrado; pulando pré-renderização.')
    return
  }

  loadLocalEnv()
  const origin = resolveSiteOrigin()
  const basePath = resolveBasePath()
  const supabaseUrl = process.env.VITE_SUPABASE_URL
  const publishableKey = process.env.VITE_SUPABASE_PUBLISHABLE_KEY
  const templateHtml = readFileSync(BASE_HTML_PATH, 'utf8')

  let simulados = []
  if (supabaseUrl && publishableKey) {
    try {
      const rows = await fetchPublishedSimulados(supabaseUrl, publishableKey)
      simulados = rows.filter((row) => /^[a-z0-9][a-z0-9_-]*$/i.test(String(row.slug || '')))
      for (const simulado of simulados) {
        const dir = join(DIST_DIR, 'simulado', simulado.slug)
        mkdirSync(dir, { recursive: true })
        const html = buildSimuladoHtml(templateHtml, simulado, { origin, basePath, supabaseUrl })
        writeFileSync(join(dir, 'index.html'), html, 'utf8')
      }
      console.log(`[prerender] ${simulados.length} página(s) de simulado pré-renderizada(s).`)
    } catch (error) {
      console.warn(`[prerender] Aviso: não foi possível consultar o Supabase agora (${error.message}).`)
    }
  } else {
    console.log('[prerender] VITE_SUPABASE_URL/VITE_SUPABASE_PUBLISHABLE_KEY ausentes; gerando sitemap base.')
  }

  writeFileSync(join(DIST_DIR, 'sitemap.xml'), buildSitemapXml(origin, basePath, simulados), 'utf8')
  writeFileSync(
    join(DIST_DIR, 'robots.txt'),
    `User-agent: *\nAllow: /\nSitemap: ${origin}${basePath}sitemap.xml\n`,
    'utf8',
  )
}

main()
