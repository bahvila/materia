import { useEffect, useState } from 'react'
import { sitePath } from '../../lib/sitePaths'
import {
  getCookieConsent,
  initAnalyticsFromConsent,
  setCookieConsent,
} from '../../lib/analyticsConsent'

export function PortalPrivacy() {
  const [visible, setVisible] = useState(() => getCookieConsent() === null)
  const policyUrl = sitePath('privacidade.html')
  const termsUrl = sitePath('termos.html')

  useEffect(() => {
    initAnalyticsFromConsent()
  }, [])

  function handleConsent(choice) {
    setCookieConsent(choice)
    setVisible(false)
  }

  return (
    <footer className="portal-privacy">
      <nav className="portal-privacy-links" aria-label="Documentos legais">
        <a href={policyUrl}>Política de Privacidade</a>
        <span aria-hidden="true">·</span>
        <a href={termsUrl}>Termos de Uso</a>
      </nav>
      {visible && (
        <div className="portal-privacy-notice" role="region" aria-label="Aviso de cookies e privacidade">
          <p>
            Usamos cookies essenciais para o funcionamento da plataforma e cookies analíticos (Google Analytics) para melhorar sua experiência de estudo. Saiba mais em nossa{' '}
            <a href={policyUrl}>Política de Privacidade</a>.
          </p>
          <div className="portal-privacy-actions">
            <button
              type="button"
              id="btn-cookies-essenciais"
              className="portal-privacy-btn portal-privacy-btn--outline"
              onClick={() => handleConsent('essential')}
            >
              Apenas essenciais
            </button>
            <button
              type="button"
              id="btn-cookies-todos"
              className="portal-privacy-btn portal-privacy-btn--solid"
              onClick={() => handleConsent('all')}
            >
              Aceitar todos
            </button>
          </div>
        </div>
      )}
    </footer>
  )
}
