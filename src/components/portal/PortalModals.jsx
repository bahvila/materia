import { useState } from 'react'
import { sitePath } from '../../lib/sitePaths'
import { LegacyButton } from '../ui/LegacyButton'
import { CloseModalButton, ConfirmationModal } from '../ui/LegacyModal'
import { callLegacy } from '../../legacy/legacyBridge'

const offerCards = [
  {
    id: 'gratis',
    buttonId: 'btn-plano-gratis',
    title: 'GRÁTIS',
    premiumTitle: false,
    price: '0,00',
    oldPrice: null,
    badge: null,
    cta: 'PLANO ATUAL',
    validity: '',
    checkoutArgs: null,
    features: [
      ['1 SIMULADO A CADA 60 HORAS\n(TETO DE 2 SIMULADOS)', true],
      ['GABARITO', true],
      ['QUESTÕES COMENTADAS', false],
      ['HISTÓRICO DE QUESTÕES', false],
      ['MODO SIMULADO PERSONALIZADO', false],
    ],
  },
  {
    id: 'mensal',
    buttonId: 'btn-plano-mensal',
    title: 'MENSAL',
    premiumTitle: true,
    price: '24,99',
    oldPrice: null,
    badge: null,
    cta: 'ESCOLHER PLANO',
    validity: 'VÁLIDO POR: 1 MÊS',
    checkoutArgs: ['Matéria Premium Mensal', '24,99', 'premium', 'mensal'],
    features: [
      ['SIMULADOS ILIMITADOS', true],
      ['GABARITO', true],
      ['QUESTÕES COMENTADAS', true],
      ['HISTÓRICO DE QUESTÕES', true],
      ['MODO SIMULADO PERSONALIZADO', true],
    ],
  },
  {
    id: 'semestral',
    buttonId: 'btn-plano-semestral',
    title: 'SEMESTRAL',
    premiumTitle: true,
    price: '99,99',
    oldPrice: '149,94',
    badge: '33% OFF',
    cta: 'ESCOLHER PLANO',
    validity: 'VÁLIDO POR: 6 MESES',
    checkoutArgs: ['Matéria Premium Semestral', '99,99', 'premium', 'semestral'],
    features: [
      ['SIMULADOS ILIMITADOS', true],
      ['GABARITO', true],
      ['QUESTÕES COMENTADAS', true],
      ['HISTÓRICO DE QUESTÕES', true],
      ['MODO SIMULADO PERSONALIZADO', true],
    ],
  },
]

export function PremiumPage() {
  return (
    <div className="premium-offers-page">
      <div className="premium-offers-grid">
        {offerCards.map((plan) => (
          <article key={plan.id} className={`premium-plan-card premium-plan-card--${plan.id}`}>
            <div className={`premium-plan-header${plan.premiumTitle ? ' is-gold' : ''}`}>
              <h2>{plan.title}</h2>
            </div>
            <div className="premium-plan-body">
              {plan.badge && <span className="premium-plan-ribbon">{plan.badge}</span>}
              <div className="premium-plan-price-wrap">
                {plan.oldPrice && <span className="premium-plan-old-price">{plan.oldPrice}</span>}
                <div className="premium-plan-price">
                  <span className="premium-plan-currency">R$</span>
                  <span className="premium-plan-amount">{plan.price}</span>
                </div>
              </div>
              <ul className="premium-plan-features">
                {plan.features.map(([label, included]) => (
                  <li key={label} className={included ? undefined : 'is-excluded'}>{label}</li>
                ))}
              </ul>
              <div className="premium-plan-footer">
                {plan.checkoutArgs ? (
                  <LegacyButton
                    id={plan.buttonId}
                    className="premium-plan-cta premium-plan-cta--highlight"
                    onLegacyClick="abrirCheckoutPagamento"
                    legacyArgs={plan.checkoutArgs}
                  >
                    {plan.cta}
                  </LegacyButton>
                ) : (
                  <button
                    id={plan.buttonId}
                    type="button"
                    className="premium-plan-cta is-current-plan"
                    disabled
                  >
                    {plan.cta}
                  </button>
                )}
                <span className="premium-plan-validity" aria-hidden={!plan.validity}>{plan.validity}</span>
              </div>
            </div>
          </article>
        ))}
      </div>

      <div id="premium-plan-current" className="premium-current-bar" hidden>
        <p id="premium-plan-current-name">Matéria Premium ativo</p>
        <LegacyButton className="btn-header-entrar" onLegacyClick="gerenciarAssinatura">Gerenciar assinatura</LegacyButton>
      </div>
    </div>
  )
}

export function SimulationConfigModal() {
  return (
    <div className="modal-marrom-padrao modal-config-simulado">
      <CloseModalButton modalId="modal-config-simulado" style={{ top: 18, right: 18, height: 32, padding: '0 12px' }} />
      <h2 id="titulo-config-modal" style={{ textAlign: 'center', margin: 0, fontSize: 28 }}>Simulado X</h2>
      <p className="modal-config-subtitulo">Simulados com blocos sorteiam até 20 questões por bloco, em sequência.</p>
      <div id="grid-modos-simulado" className="grid-modos-simulado">
        <div id="card-modo-prova" className="card-branco-modo">
          <div className="modo-card-body">
            <h3>Modo Prova</h3>
            <div className="modo-prova-conteudo">
              <div id="modo-prova-texto-padrao" className="modo-prova-texto-padrao">
                <p style={{ fontSize: 14, fontWeight: 500, marginTop: 0 }}>Simula as condições reais de um concurso.</p>
                <ul style={{ fontSize: 14, lineHeight: 1.9, paddingLeft: 20, marginBottom: 0 }}>
                  <li>Questões aleatórias</li>
                  <li id="txt-banca-tempo">Tempo de <strong>60 min</strong></li>
                  <li>Gabarito oculto</li>
                </ul>
              </div>
              <p id="modo-prova-texto-custom" className="modo-prova-texto-custom" hidden />
            </div>
          </div>
          <LegacyButton id="btn-iniciar-prova" className="btn-marrom modo-card-cta" onLegacyClick="iniciarExecucaoSimulado" legacyArgs={['banca']}>INICIAR</LegacyButton>
        </div>
        <div id="card-modo-personalizado" className="card-branco-modo">
          <div className="modo-card-body">
            <h3>Personalizado</h3>
            <div className="modo-personalizado-conteudo">
              <label className="modal-field-label" htmlFor="cfg-qtd-questoes">Quantidade de questões (simulados sem blocos)</label>
              <input className="modal-number-input" type="number" id="cfg-qtd-questoes" defaultValue="10" min="1" max="50" />
              <label className="modal-field-label" htmlFor="cfg-tempo-prova">Tempo de prova (minutos)</label>
              <input className="modal-number-input" type="number" id="cfg-tempo-prova" defaultValue="10" min="0" />
              <label className="modal-checkbox-label">
                <span>Gabarito instantâneo</span>
                <input type="checkbox" id="cfg-gabarito-imediato" defaultChecked />
              </label>
            </div>
          </div>
          <LegacyButton id="btn-iniciar-personalizado" className="btn-marrom modo-card-cta" onLegacyClick="iniciarExecucaoSimulado" legacyArgs={['personalizado']}>INICIAR</LegacyButton>
        </div>
      </div>
    </div>
  )
}

export function PaywallModal() {
  const switchModal = (target) => {
    callLegacy('fecharModal', 'modal-paywall')
    callLegacy(target)
  }
  return (
    <div className="modal-marrom-padrao modal-narrow modal-centered">
      <CloseModalButton modalId="modal-paywall" />
      <img src={sitePath('/assets/estrelas.png')} alt="" style={{ height: 42, marginBottom: 10 }} />
      <h2 style={{ margin: '0 0 10px' }}>Você concluiu as 20 páginas de teste!</h2>
      <p style={{ fontSize: 15, opacity: .9, lineHeight: 1.5, marginBottom: 25 }}>Para continuar a leitura das 119 páginas desta apostila, escolha como deseja desbloquear o material completo:</p>
      <div className="modal-action-stack">
        <LegacyButton className="btn-dourado-assinar modal-full-action" onClick={() => { callLegacy('fecharModal', 'modal-paywall'); callLegacy('abrirModal', 'modal-premium') }}>👑 Desbloquear Tudo com Matéria Premium (R$ 24,99)</LegacyButton>
        <LegacyButton className="btn-branco-acao" style={{ fontSize: 16 }} onClick={() => switchModal('fluxoClicarLerApostila')}>📘 Comprar Apenas Esta Apostila (R$ 14,99)</LegacyButton>
        <LegacyButton className="btn-verde-cupom" style={{ width: '100%', height: 46, fontWeight: 800, fontSize: 15, gap: 8 }} onClick={() => switchModal('fluxoUsarCupomNaApostila')}>🎟️ Usar Cupom de 100% de Desconto</LegacyButton>
      </div>
    </div>
  )
}

export function PaymentModal() {
  return (
    <div className="modal-marrom-padrao modal-payment modal-centered">
      <CloseModalButton modalId="modal-pagamento" />
      <h2 id="titulo-checkout-modal" style={{ margin: '0 0 8px' }}>Pagamento</h2>
      <p id="subtitulo-checkout-modal" style={{ fontSize: 14, opacity: .85, marginBottom: 20 }}>Assinatura ou pagamento único</p>
      <div className="card-branco-modo" style={{ textAlign: 'left', marginBottom: 20 }}>
        <div className="checkout-summary">
          <span id="item-checkout-nome">Apostila de Administração</span>
          <span id="item-checkout-valor">R$ 14,99</span>
        </div>
        <p>Você será direcionado ao Stripe para pagar com cartão. O acesso será liberado após a confirmação do pagamento.</p>
      </div>
      <LegacyButton id="btn-continuar-stripe" className="btn-dourado-assinar modal-full-action" onLegacyClick="concluirPagamentoCheckout">Continuar para o Stripe</LegacyButton>
    </div>
  )
}

export function AuthModal() {
  const [acceptedTerms, setAcceptedTerms] = useState(false)
  const termsUrl = sitePath('termos.html')
  const policyUrl = sitePath('privacidade.html')

  return (
    <div className="modal-marrom-padrao modal-auth modal-centered">
      <CloseModalButton modalId="modal-auth" />
      <img className="auth-modal-logo" src={sitePath('/assets/logo-materia.png')} alt="Matéria" />
      <h3 className="auth-modal-title">Entrar na Plataforma</h3>
      <p id="aviso-acao-pendente" className="auth-modal-description">Entre para sincronizar simulados, cupons e sua biblioteca.</p>
      <label className="auth-terms-checkbox" htmlFor="chk-aceite-termos-login">
        <input
          id="chk-aceite-termos-login"
          type="checkbox"
          checked={acceptedTerms}
          onChange={(event) => setAcceptedTerms(event.target.checked)}
        />
        <span>
          Li e aceito os{' '}
          <a href={termsUrl} target="_blank" rel="noopener noreferrer">Termos de Uso</a>
          {' '}e a{' '}
          <a href={policyUrl} target="_blank" rel="noopener noreferrer">Política de Privacidade</a>.
        </span>
      </label>
      <div className="auth-modal-actions">
        <LegacyButton
          id="btn-login-google"
          className="auth-action-button google-login-button"
          disabled={!acceptedTerms}
          onLegacyClick="loginComGoogle"
        >
          <img src="https://upload.wikimedia.org/wikipedia/commons/c/c1/Google_%22G%22_logo.svg" alt="" aria-hidden="true" />
          <span>Continuar com o Google</span>
        </LegacyButton>
      </div>
    </div>
  )
}

export function ProfileModal() {
  return (
    <div className="modal-marrom-padrao modal-profile">
      <CloseModalButton modalId="modal-profile" />
      <p className="profile-modal-eyebrow">Sua conta</p>
      <h3>Editar perfil</h3>
      <p className="profile-modal-description">Escolha como seu nome será exibido na plataforma.</p>
      <label className="profile-field-label" htmlFor="input-profile-name">Nome</label>
      <input id="input-profile-name" className="profile-name-input" type="text" maxLength="60" autoComplete="name" />
      <p id="profile-email" className="profile-email" />
      <LegacyButton className="profile-save-button" onLegacyClick="salvarPerfilUsuario">Salvar alterações</LegacyButton>
      <LegacyButton id="btn-solicitar-exclusao-conta" className="profile-delete-link" onLegacyClick="abrirFluxoExclusaoConta">Solicitar exclusão da conta</LegacyButton>
    </div>
  )
}

export function ConfirmAddModal() {
  return <ConfirmationModal modalId="modal-confirm-add" textId="texto-confirma-add" confirmLabel="SIM" onConfirm="confirmarAddSimulado">Adicionar simulado?</ConfirmationModal>
}

export function ConfirmRemoveSimulationModal() {
  return <ConfirmationModal modalId="modal-confirm-remove" textId="texto-confirma-remove" confirmLabel="SIM, REMOVER" onConfirm="confirmarRemoveSimulado">Remover simulado?</ConfirmationModal>
}

export function LogoutModal() {
  return <ConfirmationModal modalId="modal-confirm-logout" textId="texto-confirma-logout" cancelLabel="Cancelar" confirmLabel="Sair" cancelClassName="btn-texto-neutro" confirmClassName="btn-fundo-vermelho" onConfirm="confirmarLogout">Deseja sair da sua conta?</ConfirmationModal>
}

export function ConfirmCouponModal() {
  return <ConfirmationModal modalId="modal-confirm-cupom-apostila" textId="texto-confirma-cupom-apostila" confirmLabel="SIM, USAR CUPOM" onConfirm="confirmarResgateCupomNaApostila">Deseja usar seu cupom de 100% OFF para desbloquear esta apostila?</ConfirmationModal>
}
