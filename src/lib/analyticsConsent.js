export const GA_MEASUREMENT_ID = import.meta.env.VITE_GA_MEASUREMENT_ID || 'G-K5HFTY5P0C'
export const CONSENT_STORAGE_KEY = 'materia.cookie-consent.v1'

const GA_SCRIPT_ID = 'materia-ga4-script'

export function getCookieConsent() {
  try {
    const value = window.localStorage.getItem(CONSENT_STORAGE_KEY)
    if (value === 'all' || value === 'essential') return value
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
  return null
}

function clearGaCookies() {
  if (typeof document === 'undefined') return
  const names = document.cookie
    .split(';')
    .map((entry) => entry.split('=')[0].trim())
    .filter((name) => name === '_ga' || name === '_gid' || name === '_gat' || name.startsWith('_ga_'))

  const host = window.location.hostname
  const domains = ['', host, `.${host}`]
  const hostParts = host.split('.')
  if (hostParts.length > 2) {
    domains.push(`.${hostParts.slice(-2).join('.')}`)
  }

  for (const name of names) {
    for (const domain of domains) {
      const domainAttr = domain ? `; domain=${domain}` : ''
      document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/${domainAttr}`
    }
  }
}

export function disableGoogleAnalytics() {
  if (typeof window === 'undefined' || !GA_MEASUREMENT_ID) return
  window[`ga-disable-${GA_MEASUREMENT_ID}`] = true
  clearGaCookies()
}

export function enableGoogleAnalytics() {
  if (typeof window === 'undefined' || typeof document === 'undefined' || !GA_MEASUREMENT_ID) return
  window[`ga-disable-${GA_MEASUREMENT_ID}`] = false

  if (document.getElementById(GA_SCRIPT_ID)) return

  window.dataLayer = window.dataLayer || []
  window.gtag = function gtag() {
    window.dataLayer.push(arguments)
  }
  window.gtag('js', new Date())
  window.gtag('config', GA_MEASUREMENT_ID, { anonymize_ip: true })

  const script = document.createElement('script')
  script.id = GA_SCRIPT_ID
  script.async = true
  script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(GA_MEASUREMENT_ID)}`
  document.head.appendChild(script)
}

export function setCookieConsent(choice) {
  const normalized = choice === 'all' ? 'all' : 'essential'
  try {
    window.localStorage.setItem(CONSENT_STORAGE_KEY, normalized)
  } catch {
    // Still apply choice for the current page visit.
  }
  if (normalized === 'all') {
    enableGoogleAnalytics()
  } else {
    disableGoogleAnalytics()
  }
  return normalized
}

export function initAnalyticsFromConsent() {
  const choice = getCookieConsent()
  if (choice === 'all') {
    enableGoogleAnalytics()
  } else {
    disableGoogleAnalytics()
  }
  return choice
}
