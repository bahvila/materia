import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { PortalHeader } from '../components/portal/PortalHeader'
import { PremiumPage } from '../components/portal/PortalModals'
import { portalModalComponents } from '../components/portal/portalComponentRegistry'
import { navigatePortal, sectionFromPath } from './portalNavigation'
import { currentRoute, routeUrl } from './hashedRoutes'
import { sitePath } from '../lib/sitePaths'
import { installSupabaseFirebaseAdapter } from '../lib/supabaseFirebaseAdapter'
import { ToastProvider } from '../components/feedback/ToastProvider'
import { installToastBridge } from '../lib/toast'
import { SystemConfirmProvider } from '../components/feedback/SystemConfirmProvider'
import { installSystemConfirmBridge } from '../lib/systemConfirm'
import { PortalPrivacy } from '../components/portal/PortalPrivacy'

function mountPortalComponents(container) {
  const roots = []
  const mount = (element, Component) => {
    if (!element) return
    const root = createRoot(element)
    roots.push(root)
    flushSync(() => root.render(<Component />))
  }

  mount(container.querySelector('header'), PortalHeader)
  mount(container.querySelector('#premium'), PremiumPage)
  Object.entries(portalModalComponents).forEach(([id, Component]) => {
    mount(container.querySelector(`#${id}`), Component)
  })

  return roots
}

export function LegacyPage({ page }) {
  const [markup, setMarkup] = useState('')
  const [error, setError] = useState('')
  const containerRef = useRef(null)

  useEffect(() => {
    let active = true
    let script
    let stylesheet
    let adminResizeObserver
    let componentRoots = []

    async function mountLegacyPage() {
      try {
        const legacyVersion = import.meta.env.VITE_LEGACY_VERSION
        const legacyQuery = legacyVersion ? `?v=${encodeURIComponent(legacyVersion)}` : ''
        const response = await fetch(sitePath(`legacy/${page}.html${legacyQuery}`), { cache: 'no-cache' })
        if (!response.ok) throw new Error(`Falha ao carregar ${page}.html`)
        const html = (await response.text())
          .replaceAll('"/assets/', `"${sitePath('assets/')}`)
          .replaceAll('"/privacidade.html"', `"${sitePath('privacidade.html')}"`)
          .replaceAll('"/termos.html"', `"${sitePath('termos.html')}"`)
        if (!active) return

        stylesheet = document.createElement('link')
        stylesheet.rel = 'stylesheet'
        stylesheet.href = sitePath(`legacy/${page}.css${legacyQuery}`)
        stylesheet.dataset.legacyPage = page
        document.head.appendChild(stylesheet)
        flushSync(() => setMarkup(html))

        requestAnimationFrame(() => {
          if (!active) return
          installToastBridge()
          installSystemConfirmBridge()
          installSupabaseFirebaseAdapter()
          if (page === 'portal' && containerRef.current) {
            componentRoots = mountPortalComponents(containerRef.current)
            const initialSection = sectionFromPath()
            navigatePortal(initialSection, {
              container: containerRef.current,
              historyMode: 'none',
            })
            window.mudarSeparador = (section, updateAddress = true) => navigatePortal(section, {
              container: containerRef.current,
              historyMode: updateAddress ? 'push' : 'none',
            })
          }
          if (page === 'admin') {
            window.history.replaceState(window.history.state, '', routeUrl(currentRoute()))
            const frame = window.frameElement
            if (frame?.id === 'admin-legacy-frame') {
              const resizeFrame = () => {
                frame.style.height = `${document.body.offsetHeight}px`
              }
              adminResizeObserver = new ResizeObserver(resizeFrame)
              adminResizeObserver.observe(document.body, { box: 'border-box' })
              resizeFrame()
            }
          }
          script = document.createElement('script')
          script.src = sitePath(`legacy/${page}.js${legacyQuery}`)
          script.dataset.legacyPage = page
          script.onload = () => {
            if (page === 'portal') {
              window.mudarSeparador = (section, updateAddress = true) => navigatePortal(section, {
                container: containerRef.current,
                historyMode: updateAddress ? 'push' : 'none',
              })
              navigatePortal(sectionFromPath(), { container: containerRef.current, historyMode: 'none' })
              if (window.firebase) {
                window.carregarSimuladosDoFirebase?.()
              }
            }
          }
          document.body.appendChild(script)
        })
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : 'Falha ao carregar a página')
      }
    }

    mountLegacyPage()
    const handleHistoryNavigation = () => {
      if (page === 'portal' && containerRef.current) {
        navigatePortal(sectionFromPath(), { container: containerRef.current, historyMode: 'none' })
      } else if (page === 'admin') {
        const section = new URLSearchParams(currentRoute().split('?')[1] || '').get('section') || 'simulados'
        window.navegarAdmin?.(section, false)
      }
    }
    window.addEventListener('popstate', handleHistoryNavigation)
    window.addEventListener('hashchange', handleHistoryNavigation)
    return () => {
      active = false
      window.removeEventListener('popstate', handleHistoryNavigation)
      window.removeEventListener('hashchange', handleHistoryNavigation)
      adminResizeObserver?.disconnect()
      script?.remove()
      componentRoots.forEach((root) => root.unmount())
      stylesheet?.remove()
    }
  }, [page])

  if (error) return <p style={{ padding: 24 }}>{error}</p>
  return (
    <>
      <ToastProvider />
      <SystemConfirmProvider />
      <div className={page === 'portal' ? 'portal-page' : undefined}>
        <div ref={containerRef} className={page === 'portal' ? 'portal-content' : undefined} dangerouslySetInnerHTML={{ __html: markup }} />
        {page === 'portal' && markup && <PortalPrivacy />}
      </div>
    </>
  )
}
