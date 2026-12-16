import { localPath, siteBase } from '../lib/sitePaths'

// Stable route identifiers keep links valid across reloads and builds.
const hashes = {
  "/inicio": "a0c4ea6670ac009ae31b57487fc1c6f021b69383b74b77a5b93670398b78b559",
  "/apostila": "2df623e580bf7456b4fd54ba457b7c720734206ff9493ce9a0d6d53ec5fa289a",
  "/simulados": "dafc1d0cb673478ddeb47017dffb37ab8b32df99d7cd8c57748bbd9460d9c1ba",
  "/historico": "historico",
  "/premium": "premium",
  "/biblioteca": "49291ef7c73676f7088cab50786f1bb053b4cc6e3d089b786b603c0bab192d15",
  "/administrador/apostilas": "517a675fd46066810b8f6b1a6a51f794e8ed261b94fefd1bc33302f7ef8fa007",
  "/administrador/simulados": "b3915f368c618a355940c6c4e45b0d05f2ec8adc1f6b13f85acfbabf022f0784",
  "/administrador/pagina": "7f3a1b9c4e8d2f6a0b5c9e1d3a7b4c2e8f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c",
  "/administrador/cupons": "36b25277bb0e54c0ddad903dad431edcb74654deda485540f9095d649a731c7d",
  "/administrador/tags": "d14eedf037c01e95bdfd97ca902eee6b08aabf9bcbd340ecfb72151f202f8347",
  "/administrador/reportadas": "9e4a7c2b1f8d3e6a5b0c4d9e2f1a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a",
  "/administrador/manutencao": "5f6e7d8c9b0a1f2e3d4c5b6a79887766554433221100ffeeddccbbaa99887766",
  "/administrador/cancelamentos": "3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d",
  "/admin": "419a772b9a350cef8e3bd345492b930f39ba25b603727a8febf56043123237f6",
  "/admin?section=apostilas": "bfe990ac920aed25740b0a8afd395987a1a84953d4ea11c4f689543b7ffaead5",
  "/admin?section=simulados": "8b9ad45091d762dbe1afcd65a9cb083628550767b564b6173d6d61c320ca03ab",
  "/admin?section=pagina": "c4e2d8a1b7f9035682a4e1c9d0b3f7a25689e0c1d2f3a4b5c6d7e8f9a0b1c2d3",
  "/admin?section=cupons": "2c2c091e876f63e8ef0c677ac4c3661081a0eeee0530e9ff5f0021d27ca2954a",
  "/admin?section=tags": "2633add16b8c3e2fa77df6e590adfc2955f2a5e9a9a07925cab689d92a3fda63",
  "/admin?section=reportadas": "7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b",
  "/admin?section=manutencao": "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f809",
  "/admin?section=cancelamentos": "8f7e6d5c4b3a291807f6e5d4c3b2a1908f7e6d5c4b3a291807f6e5d4c3b2a190"
}

const cleanPaths = {
  "/inicio": "",
  "/simulado": "simulado",
  "/simulados": "simulado",
  "/historico": "historico",
  "/premium": "premium",
  "/biblioteca": "biblioteca",
  "/apostila": "apostila",
  "/administrador/apostilas": "administrador/apostilas",
  "/administrador/simulados": "administrador/simulados",
  "/administrador/pagina": "administrador/pagina",
  "/administrador/cupons": "administrador/cupons",
  "/administrador/tags": "administrador/tags",
  "/administrador/reportadas": "administrador/reportadas",
  "/administrador/manutencao": "administrador/manutencao",
  "/administrador/cancelamentos": "administrador/cancelamentos",
}

export function routeUrl(path) {
  const simulado = path.match(/^\/simulado\/([^/?#]+)\/?$/)
  if (simulado) return `${siteBase}simulado/${encodeURIComponent(decodeURIComponent(simulado[1]))}`
  const reader = path.match(/^\/apostila#leitor\/([a-f0-9]{64})$/)
  if (reader) return siteBase + '#' + reader[1]
  if (Object.prototype.hasOwnProperty.call(cleanPaths, path)) {
    return `${siteBase}${cleanPaths[path]}`
  }
  return siteBase + '#' + (hashes[path] || hashes['/inicio'])
}

export function currentRoute() {
  const hash = window.location.hash.slice(1)
  const known = Object.keys(hashes).find(path => hashes[path] === hash)
  if (known) return known
  if (/^[a-f0-9]{64}$/.test(hash)) return '/apostila#leitor/' + hash
  const rawPath = localPath(window.location.pathname)
  const path = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') : rawPath
  return path + (path === '/admin' ? window.location.search : '') + (window.location.hash.startsWith('#leitor/') ? window.location.hash : '')
}

window.portalRouteUrl = routeUrl
window.portalCurrentRoute = currentRoute
