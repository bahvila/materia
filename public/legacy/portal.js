/* =========================================================
           1. CONEXÃO SUPABASE E ESTADO GLOBAL
           ========================================================= */

        firebase.initializeApp({ provider: "supabase" });
        const db = firebase.firestore();
        const auth = firebase.auth();
        const provider = new firebase.auth.GoogleAuthProvider();

        // Variáveis em memória sincronizadas com o Supabase
        let usuarioAtual = null; // { uid, nome, email }
        let perfilFirestore = {
            tipoUsuario: 'aluno',
            isPremium: false,
            bibliotecaIds: [],
            simuladosAdicionados: [],
            progressoPaginas: {},
            cotaSimulados: null,
        };
        const COTA_SIMULADOS_MAX = 2;
        const COTA_SIMULADOS_RENOVACAO_MS = 60 * 60 * 60 * 1000; // 60 horas

        function usuarioEhPremium() {
            return perfilFirestore.isPremium === true;
        }
        window.usuarioEhPremium = usuarioEhPremium;

        function usuarioEhAdmin() {
            return ['admin', 'super_admin'].includes(perfilFirestore.tipoUsuario);
        }

        let estadoManutencao = null;
        let offsetRelogioManutencaoMs = 0;

        function agoraServidorManutencaoMs() {
            return Date.now() + offsetRelogioManutencaoMs;
        }

        function formatarDataHoraManutencao(iso) {
            if (!iso) return '';
            const data = new Date(iso);
            if (Number.isNaN(data.getTime())) return '';
            const dia = data.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
            const hora = data.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
            return `${dia} às ${hora}`;
        }

        function avaliarEstadoManutencaoAtual() {
            if (!estadoManutencao) {
                return {
                    inMaintenance: false,
                    simuladosBlocked: false,
                    hasScheduled: false,
                    hasHomeNotice: false,
                    scheduledAt: null,
                    blockStartsAt: null,
                    hoursBefore: 0,
                    homeNoticeText: '',
                    title: 'MATÉRIA EM MANUTENÇÃO',
                    subtitle: 'VOLTAMOS LOGO',
                    footer: 'agradecemos a compreensão',
                };
            }
            const now = agoraServidorManutencaoMs();
            const scheduledAt = estadoManutencao.maintenance_scheduled_at || null;
            const scheduledMs = scheduledAt ? Date.parse(scheduledAt) : NaN;
            const hasScheduled = Number.isFinite(scheduledMs);
            const hoursBefore = Math.max(0, Number(estadoManutencao.block_simulados_hours_before) || 0);
            const blockStartsMs = hasScheduled ? scheduledMs - hoursBefore * 3600000 : NaN;
            const inMaintenance = estadoManutencao.maintenance_active === true || (hasScheduled && now >= scheduledMs);
            const simuladosBlocked = inMaintenance || (hasScheduled && hoursBefore > 0 && now >= blockStartsMs);
            const homeNoticeText = String(estadoManutencao.home_notice_text || '').trim();
            const hasHomeNotice = Boolean(homeNoticeText) && (hasScheduled || inMaintenance);
            return {
                inMaintenance,
                simuladosBlocked,
                hasScheduled,
                hasHomeNotice,
                scheduledAt: hasScheduled ? scheduledAt : null,
                blockStartsAt: Number.isFinite(blockStartsMs) ? new Date(blockStartsMs).toISOString() : null,
                hoursBefore,
                homeNoticeText,
                title: String(estadoManutencao.maintenance_title || 'MATÉRIA EM MANUTENÇÃO').trim() || 'MATÉRIA EM MANUTENÇÃO',
                subtitle: String(estadoManutencao.maintenance_subtitle || 'VOLTAMOS LOGO').trim() || 'VOLTAMOS LOGO',
                footer: String(estadoManutencao.maintenance_footer || 'agradecemos a compreensão').trim() || 'agradecemos a compreensão',
            };
        }

        function novosSimuladosBloqueadosPorManutencao() {
            if (usuarioEhAdmin()) return false;
            return avaliarEstadoManutencaoAtual().simuladosBlocked;
        }

        function avisarBloqueioManutencaoSimulado() {
            const info = avaliarEstadoManutencaoAtual();
            const quando = formatarDataHoraManutencao(info.scheduledAt);
            const msg = quando
                ? `Novos simulados estão temporariamente pausados porque a plataforma entrará em manutenção em ${quando}.`
                : 'Novos simulados estão temporariamente pausados devido à manutenção da plataforma.';
            mostrarToast('warning', msg, { title: 'Manutenção programada', duration: 7500 });
        }

        function formatarTituloManutencao(titulo) {
            const limpo = String(titulo || 'MATÉRIA EM MANUTENÇÃO').trim();
            if (/^MAT[ÉE]RIA\s+EM\s+MANUTEN[ÇC][ÃA]O$/i.test(limpo)) {
                return 'MATÉRIA\nEM MANUTENÇÃO';
            }
            return limpo;
        }

        function aplicarEstadoManutencaoNaInterface() {
            const info = avaliarEstadoManutencaoAtual();
            const ehAdmin = usuarioEhAdmin();

            // 1. Faixa cinza de ponta a ponta na tela Início
            const homeBand = document.getElementById('home-maintenance-notice');
            const homeContent = document.getElementById('home-maintenance-notice-content');
            if (homeBand && homeContent) {
                if (info.hasHomeNotice) {
                    homeContent.replaceChildren();
                    info.homeNoticeText
                        .split(/\n+/)
                        .map(linha => linha.trim())
                        .filter(Boolean)
                        .forEach(paragrafo => {
                            const p = document.createElement('p');
                            p.textContent = paragrafo;
                            homeContent.appendChild(p);
                        });
                    homeBand.hidden = false;
                } else {
                    homeBand.hidden = true;
                    homeContent.replaceChildren();
                }
            }

            // 2. Faixa compacta no topo de Meus Simulados
            const lobbyNotice = document.getElementById('lobby-maintenance-notice');
            if (lobbyNotice) {
                const mostrarNoLobby = info.simuladosBlocked || info.hasHomeNotice || info.hasScheduled;
                if (mostrarNoLobby) {
                    lobbyNotice.replaceChildren();
                    lobbyNotice.classList.toggle('is-blocked', info.simuladosBlocked);
                    const titulo = document.createElement('strong');
                    const corpo = document.createElement('span');
                    const quando = formatarDataHoraManutencao(info.scheduledAt);
                    if (info.inMaintenance) {
                        titulo.textContent = 'Plataforma em manutenção';
                        corpo.textContent = ehAdmin
                            ? 'Modo manutenção ativo. Como administrador, você continua podendo iniciar simulados para testes.'
                            : 'A plataforma está em manutenção no momento.';
                    } else if (info.simuladosBlocked) {
                        titulo.textContent = quando
                            ? `Novos simulados pausados — manutenção em ${quando}`
                            : 'Novos simulados temporariamente pausados para manutenção';
                        corpo.textContent = ehAdmin
                            ? 'Apenas administradores podem iniciar novos simulados neste período. Estudantes com simulado em andamento conseguem concluir normalmente.'
                            : 'Quem já está com um simulado em andamento pode concluir normalmente. Novos simulados voltarão após a manutenção.';
                    } else {
                        titulo.textContent = quando
                            ? `Aviso de manutenção programada (${quando})`
                            : 'Aviso de manutenção programada';
                        corpo.textContent = info.homeNoticeText || (
                            info.hoursBefore > 0
                                ? `O início de novos simulados será pausado ${info.hoursBefore}h antes do horário da manutenção.`
                                : 'A plataforma passará por manutenção programada em breve.'
                        );
                    }
                    lobbyNotice.append(titulo, corpo);
                    lobbyNotice.hidden = false;
                } else {
                    lobbyNotice.hidden = true;
                    lobbyNotice.replaceChildren();
                }
            }

            // 3. Banner no topo visível apenas para administradores
            const adminBanner = document.getElementById('admin-maintenance-banner');
            const adminBannerText = document.getElementById('admin-maintenance-banner-text');
            if (adminBanner && adminBannerText) {
                if (ehAdmin && (info.inMaintenance || info.simuladosBlocked)) {
                    const quando = formatarDataHoraManutencao(info.scheduledAt);
                    adminBannerText.textContent = info.inMaintenance
                        ? 'Modo manutenção ATIVO — somente administradores conseguem navegar na plataforma.'
                        : `Bloqueio pré-manutenção ATIVO${quando ? ` (manutenção em ${quando})` : ''} — somente administradores podem iniciar novos simulados.`;
                    adminBanner.hidden = false;
                } else {
                    adminBanner.hidden = true;
                }
            }

            // 4. Tela full-screen de manutenção (bloqueia apenas não-admins)
            const screen = document.getElementById('maintenance-screen');
            if (screen) {
                const bloquearTela = info.inMaintenance && !ehAdmin;
                if (bloquearTela) {
                    const titleEl = document.getElementById('maintenance-screen-title');
                    const subtitleEl = document.getElementById('maintenance-screen-subtitle');
                    const footerEl = document.getElementById('maintenance-screen-footer');
                    if (titleEl) titleEl.textContent = formatarTituloManutencao(info.title);
                    if (subtitleEl) subtitleEl.textContent = info.subtitle;
                    if (footerEl) footerEl.textContent = info.footer;
                    screen.hidden = false;
                    document.body.classList.add('is-maintenance-locked');
                } else {
                    screen.hidden = true;
                    document.body.classList.remove('is-maintenance-locked');
                }
            }
        }

        function abrirPainelManutencaoAdmin() {
            if (!usuarioEhAdmin()) return;
            mudarSeparador('administrador');
            window.setTimeout(() => {
                const frame = document.getElementById('admin-legacy-frame');
                if (frame?.contentWindow?.navegarAdmin) {
                    frame.contentWindow.navegarAdmin('manutencao');
                }
            }, 120);
        }

        async function carregarEstadoManutencao() {
            if (!window.materiaMaintenance?.getStatus) return;
            try {
                const dados = await window.materiaMaintenance.getStatus();
                if (dados && typeof dados === 'object') {
                    estadoManutencao = dados;
                    if (typeof dados.server_now_ms === 'number' && Number.isFinite(dados.server_now_ms)) {
                        offsetRelogioManutencaoMs = dados.server_now_ms - Date.now();
                    }
                } else {
                    estadoManutencao = null;
                }
                aplicarEstadoManutencaoNaInterface();
            } catch (error) {
                console.warn('Não foi possível consultar estado de manutenção:', error);
            }
        }
        window.carregarEstadoManutencao = carregarEstadoManutencao;

        if (!window.__portalMaintenancePollingBound) {
            window.__portalMaintenancePollingBound = true;
            window.setInterval(() => {
                carregarEstadoManutencao();
            }, 60000);
            window.setInterval(() => {
                if (estadoManutencao) aplicarEstadoManutencaoNaInterface();
            }, 15000);
            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState === 'visible') carregarEstadoManutencao();
            });
        }

        function urlIconeCadeado() {
            const linkCss = document.querySelector('link[data-legacy-page="portal"]');
            try {
                if (linkCss?.href) return new URL('../assets/icone-cadeado.png', linkCss.href).href;
            } catch (_) { /* fallback abaixo */ }
            return '/assets/icone-cadeado.png';
        }

        function avisarRecursoPremium(mensagem = 'Esta é uma ferramenta exclusiva para assinantes Matéria Premium.') {
            mostrarToast('warning', mensagem, { title: 'Recurso Premium' });
        }
        window.avisarRecursoPremium = avisarRecursoPremium;

        function calcularEstadoCotaSimulados(cotaRaw, agora = Date.now()) {
            let disponiveis = typeof cotaRaw?.disponiveis === 'number' && Number.isFinite(cotaRaw.disponiveis)
                ? Math.max(0, Math.min(COTA_SIMULADOS_MAX, Math.floor(cotaRaw.disponiveis)))
                : COTA_SIMULADOS_MAX;
            let ultimaRenovacaoMs = typeof cotaRaw?.ultimaRenovacaoMs === 'number' && Number.isFinite(cotaRaw.ultimaRenovacaoMs)
                ? cotaRaw.ultimaRenovacaoMs
                : null;
            let mudou = false;

            if (disponiveis >= COTA_SIMULADOS_MAX) {
                if (ultimaRenovacaoMs !== null) mudou = true;
                return { disponiveis: COTA_SIMULADOS_MAX, ultimaRenovacaoMs: null, msParaProxima: 0, mudou };
            }

            if (!ultimaRenovacaoMs || ultimaRenovacaoMs > agora) {
                ultimaRenovacaoMs = agora;
                mudou = true;
            } else {
                const decorrido = agora - ultimaRenovacaoMs;
                const ganhos = Math.floor(decorrido / COTA_SIMULADOS_RENOVACAO_MS);
                if (ganhos > 0) {
                    disponiveis = Math.min(COTA_SIMULADOS_MAX, disponiveis + ganhos);
                    ultimaRenovacaoMs = disponiveis >= COTA_SIMULADOS_MAX
                        ? null
                        : ultimaRenovacaoMs + ganhos * COTA_SIMULADOS_RENOVACAO_MS;
                    mudou = true;
                }
            }

            const msParaProxima = disponiveis >= COTA_SIMULADOS_MAX
                ? 0
                : Math.max(0, COTA_SIMULADOS_RENOVACAO_MS - (agora - ultimaRenovacaoMs));
            return { disponiveis, ultimaRenovacaoMs, msParaProxima, mudou };
        }

        function formatarTempoRenovacaoCota(ms) {
            if (ms >= 60 * 60 * 1000) {
                const horas = Math.ceil(ms / (60 * 60 * 1000));
                return horas === 1 ? '1 hora' : `${horas} horas`;
            }
            const minutos = Math.max(1, Math.ceil(ms / 60000));
            return minutos === 1 ? '1 minuto' : `${minutos} minutos`;
        }

        function obterCotaSimuladosAtual({ persistirSeRenovou = false } = {}) {
            const estado = calcularEstadoCotaSimulados(perfilFirestore.cotaSimulados);
            if (estado.mudou) {
                const novaCota = {
                    disponiveis: estado.disponiveis,
                    ultimaRenovacaoMs: estado.ultimaRenovacaoMs,
                };
                perfilFirestore.cotaSimulados = novaCota;
                if (persistirSeRenovou && usuarioAtual) {
                    atualizarDadosUsuarioNoFirestore({ cotaSimulados: novaCota });
                }
            }
            return estado;
        }

        async function consumirUmSimuladoCota() {
            if (usuarioEhPremium()) return;
            const agora = Date.now();
            const estado = calcularEstadoCotaSimulados(perfilFirestore.cotaSimulados, agora);
            const novosDisponiveis = Math.max(0, estado.disponiveis - 1);
            const novaCota = {
                disponiveis: novosDisponiveis,
                ultimaRenovacaoMs: novosDisponiveis >= COTA_SIMULADOS_MAX
                    ? null
                    : (estado.ultimaRenovacaoMs || agora),
            };
            await atualizarDadosUsuarioNoFirestore({ cotaSimulados: novaCota });
            atualizarIndicadorCotaSimulados();
        }

        function atualizarIndicadorCotaSimulados() {
            const box = document.getElementById('box-cota-simulados');
            const labelCota = document.getElementById('label-cota-simulados');
            const labelRenova = document.getElementById('label-cota-renovacao');
            if (!box || !labelCota || !labelRenova) return;

            if (usuarioEhPremium()) {
                box.hidden = true;
                return;
            }
            box.hidden = false;
            const estado = obterCotaSimuladosAtual({ persistirSeRenovou: true });
            const sufixo = estado.disponiveis === 1 ? 'simulado' : 'simulados';
            labelCota.textContent = `Você tem: ${estado.disponiveis} ${sufixo}`;
            if (estado.disponiveis >= COTA_SIMULADOS_MAX) {
                labelRenova.hidden = true;
                labelRenova.textContent = '';
            } else {
                labelRenova.hidden = false;
                labelRenova.textContent = `Renova 1 em: ${formatarTempoRenovacaoCota(estado.msParaProxima)}`;
            }
        }

        if (!window.__portalCotaInterval) {
            window.__portalCotaInterval = window.setInterval(() => {
                atualizarIndicadorCotaSimulados();
            }, 60000);
        }
        let historicoProvas = [];
        let acaoPendentePosLogin = null;
        let checkoutAtual = null;

        const IDS_CUPONS_LEGADO_IGNORADOS = new Set(['cupom-100-apostila', 'cupom-1mes-premium']);

        function filtrarCuponsValidos(lista) {
            return (Array.isArray(lista) ? lista : []).filter(
                c => c && !IDS_CUPONS_LEGADO_IGNORADOS.has(String(c.id || ''))
            );
        }

        const apostilaPadraoAdmin = {
            id: "admin-default",
            titulo: "Administração",
            subtitulo: "Fundamentos - gestão - estratégia",
            ano: "2026",
            preco: "14,99",
            capaUrl: "capa apostila de administração.jpg",
            pdfUrl: "apostilaadministração.pdf",
            descricao: `<p><strong>Seja muito bem-vindo(a) à nossa apostila de Fundamentos da Administração!</strong></p>
                        <p>Você já parou para pensar em como as grandes empresas conseguem coordenar milhares de funcionários em diferentes países para lançar um produto no mercado exatamente no mesmo dia? Ou como um pequeno empreendedor de bairro consegue organizar suas finanças, gerir seu estoque e encantar seus clientes para não fechar as portas? Por trás de todo o sucesso (ou fracasso) de qualquer iniciativa humana que envolva recursos limitados e objetivos a serem alcançados, existe uma ciência e uma arte chamada Administração.</p>
                        <p>Este material didático foi cuidadosamente desenvolvido para introduzir você, estudante ou profissional em formação, ao fascinante universo corporativo. A Administração não se resume a burocracia ou planilhas complexas; ela trata, essencialmente, da tomada de decisão, da liderança de pessoas e da busca implacável por transformar recursos em resultados reais para a sociedade.</p>`
        };

        /* =========================================================
           2. SINCRONIZAÇÃO DO USUÁRIO COM O SUPABASE
           ========================================================= */
        async function carregarOuCriarPerfilFirestore(user) {
            const docRef = db.collection("usuarios").doc(user.uid);
            try {
                const doc = await docRef.get();
                if (doc.exists) {
                    const dados = doc.data();
                    perfilFirestore = {
                        nome: dados.nome || user.displayName || "USUÁRIO",
                        email: dados.email || user.email || "",
                        tipoUsuario: dados.tipoUsuario || 'aluno',
                        isPremium: dados.isPremium || false,
                        planoAssinado: dados.planoAssinado || null,
                        premiumExpiraEm: dados.premiumExpiraEm || null,
                        possuiAssinaturaStripe: dados.possuiAssinaturaStripe === true,
                        bibliotecaIds: dados.bibliotecaIds || [],
                        simuladosComprados: dados.simuladosComprados || [],
                        simuladosAdicionados: dados.simuladosAdicionados || [],
                        progressoPaginas: dados.progressoPaginas || {},
                        cupons: filtrarCuponsValidos(dados.cupons),
                        cotaSimulados: dados.cotaSimulados || null
                    };
                } else {
                    perfilFirestore = {
                        nome: user.displayName || "USUÁRIO",
                        email: user.email || "",
                        tipoUsuario: 'aluno',
                        isPremium: false,
                        bibliotecaIds: [],
                        simuladosAdicionados: [],
                        progressoPaginas: {},
                        cupons: [],
                        cotaSimulados: null,
                        criadoEm: firebase.firestore.FieldValue.serverTimestamp()
                    };
                    await docRef.set(perfilFirestore);
                }

                try {
                    const pendenteRaw = localStorage.getItem(CHAVE_ACEITE_TERMOS_PENDENTE);
                    if (pendenteRaw) {
                        const pendente = JSON.parse(pendenteRaw);
                        if (pendente?.termsVersion && perfilFirestore.termsVersion !== pendente.termsVersion) {
                            await atualizarDadosUsuarioNoFirestore({
                                termsVersion: pendente.termsVersion,
                                termsAcceptedAt: pendente.termsAcceptedAt || new Date().toISOString(),
                            });
                        }
                        localStorage.removeItem(CHAVE_ACEITE_TERMOS_PENDENTE);
                    }
                } catch (_) {
                    // Ignora indisponibilidade de storage local.
                }
            } catch (e) {
                console.error("Erro ao sincronizar perfil com Supabase:", e);
            }

            await carregarHistoricoDoFirestore();
            await carregarSimuladoEmAndamento(user.uid);
            if (usuarioAtual && perfilFirestore.nome) {
                usuarioAtual.nome = String(perfilFirestore.nome).trim().split(' ')[0].toUpperCase();
            }
            atualizarEstadoCabecalho();
            renderizarMeusCupons();
            renderizarBibliotecaAluno();
            renderizarListaSimulados();
            renderizarSimuladosSalvosNoLobby();
            aplicarEstadoManutencaoNaInterface();
        }

        async function atualizarDadosUsuarioNoFirestore(novosCampos) {
            Object.assign(perfilFirestore, novosCampos);
            if (!usuarioAtual) return;
            try {
                await db.collection("usuarios").doc(usuarioAtual.uid).set(novosCampos, { merge: true });
            } catch (e) {
                console.error("Erro ao atualizar dados do usuário no Supabase:", e);
            }
        }

        async function carregarHistoricoDoFirestore() {
            if (!usuarioAtual) {
                historicoProvas = [];
                renderizarColunaHistorico();
                return;
            }
            try {
                const snap = await db.collection("usuarios").doc(usuarioAtual.uid)
                    .collection("historico")
                    .orderBy("timestamp", "desc")
                    .limit(15)
                    .get();
                historicoProvas = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
            } catch (e) {
                console.error("Erro ao buscar histórico do Supabase:", e);
                historicoProvas = [];
            }
            renderizarColunaHistorico();
        }

        /* =========================================================
           3. NAVEGAÇÃO, AUTENTICAÇÃO E CUPONS
           ========================================================= */
        function mudarSeparador(id) {
            document.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));
            document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
            
            document.getElementById(id).classList.add('active');
            document.querySelectorAll('.nav-btn').forEach(btn => {
                const legacyTarget = btn.getAttribute('onclick') || '';
                if (btn.dataset.section === id || legacyTarget.includes(id)) btn.classList.add('active');
            });
            
            document.getElementById('popover-cupons').classList.remove('active');

            if (id === 'apostila') {
                document.querySelectorAll('.subview-apostila').forEach(v => v.classList.remove('active'));
                document.getElementById('sub-catalogo').classList.add('active');
            }
            if (id === 'simulados') {
                document.querySelectorAll('.view-simulado').forEach(v => v.classList.remove('active'));
                voltarParaLobbySimulado();
            }
            if (id === 'biblioteca') {
                renderizarBibliotecaAluno();
            }
        }

        function abrirModal(id) {
            if (id === 'modal-premium') {
                atualizarModalPremium();
                mudarSeparador('premium');
                return;
            }
            document.getElementById(id)?.classList.add('active');
        }
        function fecharModal(id) { document.getElementById(id)?.classList.remove('active'); }

        function exigirLoginPrimeiro(callbackAcao) {
            if (usuarioAtual) {
                callbackAcao();
            } else {
                acaoPendentePosLogin = callbackAcao;
                abrirModal('modal-auth');
            }
        }

        const VERSAO_TERMOS_ATUAL = '2026-12-13';
        const CHAVE_ACEITE_TERMOS_PENDENTE = 'materia.pending-terms-acceptance';

        function loginComGoogle() {
            const chkTermos = document.getElementById('chk-aceite-termos-login');
            if (chkTermos && !chkTermos.checked) {
                mostrarToast('warning', 'Para entrar, marque que você leu e aceita os Termos de Uso e a Política de Privacidade.', { title: 'Aceite obrigatório' });
                chkTermos.focus();
                return;
            }
            try {
                localStorage.setItem(CHAVE_ACEITE_TERMOS_PENDENTE, JSON.stringify({
                    termsVersion: VERSAO_TERMOS_ATUAL,
                    termsAcceptedAt: new Date().toISOString(),
                }));
            } catch (_) {
                // Storage indisponível não impede o login.
            }
            auth.signInWithPopup(provider).then(() => {
                fecharModal('modal-auth');
                mostrarToast('success', 'Sua conta Google foi conectada e seus dados serão sincronizados.', { title: 'Login realizado' });
            }).catch(err => {
                console.error("Erro no login com Google:", err);
                mostrarToast('error', err.message || 'Não foi possível autenticar com o Google. Verifique a configuração do provedor.', { title: 'Falha no login' });
            });
        }

        function fecharPopoversCabecalho() {
            const popUsuario = document.getElementById('popover-usuario');
            const btnUsuario = document.getElementById('btn-usuario-topo');
            const popCupons = document.getElementById('popover-cupons');
            popUsuario?.classList.remove('active');
            btnUsuario?.setAttribute('aria-expanded', 'false');
            popCupons?.classList.remove('active');
        }

        function togglePopoverUsuario() {
            const popover = document.getElementById('popover-usuario');
            const botao = document.getElementById('btn-usuario-topo');
            if (!popover) return;
            const aberto = popover.classList.toggle('active');
            botao?.setAttribute('aria-expanded', String(aberto));
            document.getElementById('popover-cupons')?.classList.remove('active');
        }

        if (!window.__portalPopoversListenerBound) {
            window.__portalPopoversListenerBound = true;
            document.addEventListener('pointerdown', (event) => {
                const target = event.target;
                const popCupons = document.getElementById('popover-cupons');
                const btnCupons = document.getElementById('btn-cupom-topo');
                if (
                    popCupons?.classList.contains('active')
                    && !popCupons.contains(target)
                    && !btnCupons?.contains(target)
                ) {
                    popCupons.classList.remove('active');
                }

                const popUsuario = document.getElementById('popover-usuario');
                const btnUsuario = document.getElementById('btn-usuario-topo');
                if (
                    popUsuario?.classList.contains('active')
                    && !popUsuario.contains(target)
                    && !btnUsuario?.contains(target)
                ) {
                    popUsuario.classList.remove('active');
                    btnUsuario?.setAttribute('aria-expanded', 'false');
                }
            });
            document.addEventListener('keydown', (event) => {
                if (event.key === 'Escape') fecharPopoversCabecalho();
            });
            window.addEventListener('blur', fecharPopoversCabecalho);
        }

        function abrirPerfilUsuario() {
            document.getElementById('popover-usuario')?.classList.remove('active');
            const input = document.getElementById('input-profile-name');
            const email = document.getElementById('profile-email');
            const btnExcluir = document.getElementById('btn-solicitar-exclusao-conta');
            if (input) input.value = perfilFirestore.nome || usuarioAtual?.nome || '';
            if (email) email.innerText = perfilFirestore.email || usuarioAtual?.email || '';
            if (btnExcluir) btnExcluir.hidden = usuarioEhAdmin();
            abrirModal('modal-profile');
            window.setTimeout(() => input?.focus(), 50);
        }

        async function salvarPerfilUsuario() {
            const input = document.getElementById('input-profile-name');
            const nome = input?.value.trim();
            if (!nome) {
                mostrarToast('warning', 'Digite um nome válido antes de salvar.', { title: 'Nome obrigatório' });
                input?.focus();
                return;
            }
            try {
                await atualizarDadosUsuarioNoFirestore({ nome });
                usuarioAtual.nome = nome.split(' ')[0].toUpperCase();
                atualizarEstadoCabecalho();
                fecharModal('modal-profile');
                mostrarToast('success', 'Seu nome foi atualizado com sucesso.', { title: 'Perfil salvo' });
            } catch (error) {
                console.error('Erro ao atualizar perfil:', error);
                mostrarToast('error', 'Não foi possível atualizar seu nome. Tente novamente.', { title: 'Erro ao salvar perfil' });
            }
        }

        function abrirPlanoUsuario() {
            document.getElementById('popover-usuario')?.classList.remove('active');
            abrirModal('modal-premium');
        }

        let excluindoContaAtual = false;

        async function abrirFluxoExclusaoConta() {
            if (!usuarioAtual) return;
            if (usuarioEhAdmin()) {
                mostrarToast('warning', 'Contas administrativas não podem ser excluídas diretamente pelo portal.', { title: 'Ação indisponível' });
                return;
            }
            fecharModal('modal-profile');
            const continuar = await confirmarAcao({
                title: 'Excluir conta permanentemente?',
                message: 'A exclusão da sua conta é permanente e não pode ser desfeita. Você perderá seus simulados salvos, histórico de questões, cupons e qualquer assinatura ativa será cancelada imediatamente.',
                confirmLabel: 'Continuar',
                cancelLabel: 'Cancelar',
            });
            if (!continuar) return;

            document.querySelectorAll('#lista-motivos-exclusao input[name="motivo-exclusao"]').forEach(el => {
                el.checked = false;
            });
            const boxOutro = document.getElementById('box-outro-motivo-exclusao');
            const txtOutro = document.getElementById('textarea-outro-motivo-exclusao');
            if (boxOutro) boxOutro.hidden = true;
            if (txtOutro) txtOutro.value = '';
            const btnConfirmar = document.getElementById('btn-confirmar-excluir-conta');
            if (btnConfirmar) {
                btnConfirmar.disabled = false;
                btnConfirmar.textContent = 'Excluir conta';
            }
            abrirModal('modal-excluir-conta');
        }

        function alternarCampoOutroMotivoExclusao() {
            const chkOutro = document.getElementById('chk-outro-motivo-exclusao');
            const boxOutro = document.getElementById('box-outro-motivo-exclusao');
            const txtOutro = document.getElementById('textarea-outro-motivo-exclusao');
            if (!chkOutro || !boxOutro) return;
            const marcado = chkOutro.checked;
            boxOutro.hidden = !marcado;
            if (marcado) {
                window.setTimeout(() => txtOutro?.focus(), 40);
            } else if (txtOutro) {
                txtOutro.value = '';
            }
        }

        function fecharModalExcluirConta() {
            if (excluindoContaAtual) return;
            fecharModal('modal-excluir-conta');
        }

        async function confirmarExclusaoConta() {
            if (excluindoContaAtual || !usuarioAtual) return;
            if (!window.materiaAccount?.deleteAccount) {
                mostrarToast('error', 'Serviço de exclusão de conta indisponível no momento.', { title: 'Erro' });
                return;
            }
            const motivos = Array.from(
                document.querySelectorAll('#lista-motivos-exclusao input[name="motivo-exclusao"]:checked')
            ).map(el => el.value);
            const detalhes = (document.getElementById('textarea-outro-motivo-exclusao')?.value || '').trim();

            if (!motivos.length && !detalhes) {
                mostrarToast('warning', 'Selecione pelo menos um motivo antes de confirmar a exclusão.', { title: 'Motivo obrigatório' });
                return;
            }

            const btnConfirmar = document.getElementById('btn-confirmar-excluir-conta');
            excluindoContaAtual = true;
            if (btnConfirmar) {
                btnConfirmar.disabled = true;
                btnConfirmar.textContent = 'Excluindo...';
            }

            try {
                const uidExcluido = usuarioAtual.uid;
                await window.materiaAccount.deleteAccount({ motivos, detalhes });
                limparEstadoMemoriaSimuladoEmAndamento();
                limparSimuladoEmAndamentoLocal(uidExcluido);
                fecharModal('modal-excluir-conta');
                try {
                    await auth.signOut();
                } catch (_) { /* sessão já invalidada no servidor */ }
                mudarSeparador('inicio');
                mostrarToast(
                    'info',
                    'Sua conta foi excluída permanentemente. Agradecemos pelo tempo conosco e pelo seu feedback.',
                    { title: 'Conta excluída', duration: 8000 }
                );
            } catch (error) {
                console.error('Erro ao excluir conta:', error);
                mostrarToast(
                    'error',
                    error?.message || 'Não foi possível excluir sua conta agora. Tente novamente.',
                    { title: 'Erro ao excluir conta' }
                );
            } finally {
                excluindoContaAtual = false;
                if (btnConfirmar) {
                    btnConfirmar.disabled = false;
                    btnConfirmar.textContent = 'Excluir conta';
                }
            }
        }

        function logout() {
            document.getElementById('popover-usuario')?.classList.remove('active');
            abrirModal('modal-confirm-logout');
        }

        async function confirmarLogout() {
            fecharModal('modal-confirm-logout');
            try {
                await auth.signOut();
                mostrarToast('info', 'Sua sessão foi encerrada com segurança.', { title: 'Você saiu da conta' });
            } catch (error) {
                console.error('Erro ao sair da conta:', error);
                mostrarToast('error', 'Não foi possível sair da conta. Tente novamente.', { title: 'Erro ao encerrar sessão' });
            }
        }

        auth.onAuthStateChanged(async user => {
            if (user) {
                const primeiroNome = user.displayName ? user.displayName.split(' ')[0].toUpperCase() : 'USUÁRIO';
                usuarioAtual = { uid: user.uid, nome: primeiroNome, email: user.email || "" };
                await carregarOuCriarPerfilFirestore(user);
                verificarRetornoPagamento();

                if (acaoPendentePosLogin) {
                    const acao = acaoPendentePosLogin;
                    acaoPendentePosLogin = null;
                    acao();
                }
            } else {
                usuarioAtual = null;
                perfilFirestore = {
                    tipoUsuario: 'aluno',
                    isPremium: false,
                    bibliotecaIds: [],
                    simuladosAdicionados: [],
                    progressoPaginas: {},
                    cupons: [],
                    cotaSimulados: null
                };
                historicoProvas = [];
                limparEstadoMemoriaSimuladoEmAndamento();
                atualizarEstadoCabecalho();
                renderizarMeusCupons();
                renderizarBibliotecaAluno();
                renderizarListaSimulados();
                renderizarSimuladosSalvosNoLobby();
                renderizarColunaHistorico();
                aplicarEstadoManutencaoNaInterface();
            }
        });

        function diasRestantesPremium() {
            if (!perfilFirestore.isPremium || !perfilFirestore.premiumExpiraEm) return 0;
            const ms = Date.parse(perfilFirestore.premiumExpiraEm) - Date.now();
            return ms > 0 ? Math.ceil(ms / 86400000) : 0;
        }

        function podeAssinarOuTrocarPlano() {
            if (!perfilFirestore.isPremium) return true;
            if (!perfilFirestore.premiumExpiraEm) return false;
            return diasRestantesPremium() <= 32;
        }

        function atualizarModalPremium() {
            const isPremium = perfilFirestore.isPremium === true;
            const slugAtivo = perfilFirestore.planoAssinado?.slug || '';
            const podeTrocar = podeAssinarOuTrocarPlano();
            const diasRest = diasRestantesPremium();
            const btnGratis = document.getElementById('btn-plano-gratis');
            const btnMensal = document.getElementById('btn-plano-mensal');
            const btnSemestral = document.getElementById('btn-plano-semestral');

            const configurarBotaoPlano = (botao, ehAtual, textoPadrao) => {
                if (!botao) return;
                const bloqueadoPorJanela = isPremium && !podeTrocar;
                if (bloqueadoPorJanela) {
                    botao.textContent = ehAtual ? 'PLANO ATUAL' : 'DISPONÍVEL EM BREVE';
                    botao.disabled = true;
                    botao.classList.toggle('is-current-plan', ehAtual);
                    botao.classList.remove('premium-plan-cta--highlight');
                } else {
                    botao.textContent = textoPadrao;
                    botao.disabled = false;
                    botao.classList.remove('is-current-plan');
                    botao.classList.add('premium-plan-cta--highlight');
                }
            };

            if (btnGratis) {
                btnGratis.textContent = isPremium ? 'PLANO GRATUITO' : 'PLANO ATUAL';
                btnGratis.disabled = true;
                btnGratis.classList.toggle('is-current-plan', !isPremium);
            }
            const btnDetalheGratis = document.getElementById('btn-detalhe-plano-gratis');
            if (btnDetalheGratis) {
                btnDetalheGratis.textContent = isPremium ? 'PLANO GRATUITO' : 'PLANO ATUAL';
                btnDetalheGratis.disabled = true;
                btnDetalheGratis.classList.toggle('is-current-plan', !isPremium);
            }
            configurarBotaoPlano(btnMensal, isPremium && slugAtivo !== 'materia-premium-semestral', 'ESCOLHER PLANO');
            configurarBotaoPlano(btnSemestral, isPremium && slugAtivo === 'materia-premium-semestral', 'ESCOLHER PLANO');
            configurarBotaoPlano(document.getElementById('btn-detalhe-plano-mensal'), isPremium && slugAtivo !== 'materia-premium-semestral', 'ESCOLHER PLANO');
            configurarBotaoPlano(document.getElementById('btn-detalhe-plano-semestral'), isPremium && slugAtivo === 'materia-premium-semestral', 'ESCOLHER PLANO');

            const currentBox = document.getElementById('premium-plan-current');
            const currentName = document.getElementById('premium-plan-current-name');
            const btnGerenciar = currentBox?.querySelector('button');
            if (currentBox) currentBox.hidden = !isPremium;
            if (currentName) {
                const nomeBase = perfilFirestore.planoAssinado?.nome || 'Matéria Premium ativo';
                const sufixoDias = diasRest > 0 && diasRest < 3650
                    ? ` · ${diasRest} ${diasRest === 1 ? 'dia restante' : 'dias restantes'}`
                    : '';
                currentName.textContent = `${nomeBase}${sufixoDias}`;
            }
            if (btnGerenciar) btnGerenciar.hidden = !perfilFirestore.possuiAssinaturaStripe;

            if (isPremium && !podeTrocar && checkoutAtual?.tipo === 'premium' && document.getElementById('modal-pagamento')?.classList.contains('active')) {
                fecharModal('modal-pagamento');
                mudarSeparador('premium');
            }
        }

        function atualizarEstadoCabecalho() {
            atualizarModalPremium();
            const isPremium = perfilFirestore.isPremium === true;
            const isAdmin = ['admin', 'super_admin'].includes(perfilFirestore.tipoUsuario);
            window.portalAdminAuthorized = isAdmin;
            if (isAdmin && window.portalCurrentRoute().startsWith('/administrador/')) mudarSeparador('administrador', false);
            document.getElementById('btn-banner-premium').style.display = isPremium ? 'none' : 'block';
            document.getElementById('badge-voce-premium').style.display = isPremium ? 'inline-flex' : 'none';
            const cadeadoHistorico = document.getElementById('icone-cadeado-historico');
            if (cadeadoHistorico) cadeadoHistorico.hidden = isPremium;
            const navHistorico = document.getElementById('nav-historico');
            if (navHistorico) navHistorico.classList.toggle('is-locked', !isPremium);
            atualizarIndicadorCotaSimulados();

            document.getElementById('btn-entrar-topo').style.display = usuarioAtual ? 'none' : 'inline-flex';
            document.getElementById('btn-usuario-topo').style.display = usuarioAtual ? 'inline-flex' : 'none';
            if (usuarioAtual) {
                document.getElementById('label-nome-usuario').innerText = usuarioAtual.nome;
                const plano = perfilFirestore.planoAssinado?.nome || (perfilFirestore.isPremium ? 'Premium' : 'Gratuito');
                const labelPlano = document.getElementById('label-plano-usuario');
                if (labelPlano) labelPlano.innerText = plano;
            }
            const adminButton = document.getElementById('nav-administrador');
            if (adminButton) adminButton.style.display = isAdmin && usuarioAtual ? '' : 'none';
            if (!isAdmin && document.getElementById('administrador')?.classList.contains('active')) {
                mudarSeparador('inicio');
            }
        }

        /* SISTEMA DE CUPONS (100% FIRESTORE) */
        function togglePopoverCupons() {
            const pop = document.getElementById('popover-cupons');
            if (!pop) return;
            const aberto = pop.classList.toggle('active');
            if (aberto) {
                document.getElementById('popover-usuario')?.classList.remove('active');
                document.getElementById('btn-usuario-topo')?.setAttribute('aria-expanded', 'false');
            }
            renderizarMeusCupons();
        }

        function alternarAbaCupom(aba) {
            document.getElementById('tab-btn-inserir').classList.toggle('active', aba === 'inserir');
            document.getElementById('tab-btn-meus').classList.toggle('active', aba === 'meus');
            document.getElementById('conteudo-cupom-inserir').style.display = (aba === 'inserir') ? 'flex' : 'none';
            document.getElementById('conteudo-cupom-meus').style.display = (aba === 'meus') ? 'flex' : 'none';
            if (aba === 'meus') renderizarMeusCupons();
        }

        let processandoCupom = false;
        async function confirmarCodigoCupom() {
            if (processandoCupom) return;
            const input = document.getElementById('input-codigo-cupom');
            const codigo = (input?.value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
            if (!codigo) {
                mostrarToast('warning', 'Digite um código de cupom para confirmar.', { title: 'Código obrigatório' });
                return;
            }

            exigirLoginPrimeiro(async () => {
                if (!window.materiaPayments?.claimCoupon) {
                    mostrarToast('error', 'Validação de cupons no servidor indisponível.', { title: 'Cupom indisponível' });
                    return;
                }
                processandoCupom = true;
                try {
                    const cupomRecebido = await window.materiaPayments.claimCoupon(codigo);
                    try {
                        perfilFirestore.cupons = filtrarCuponsValidos(await window.materiaPayments.listCoupons());
                    } catch (_) {
                        perfilFirestore.cupons = [cupomRecebido, ...filtrarCuponsValidos(perfilFirestore.cupons)];
                    }
                    if (input) input.value = '';
                    alternarAbaCupom('meus');
                    mostrarToast('success', `O cupom ${codigo} foi adicionado à sua conta.`, { title: 'Cupom recebido' });
                } catch (error) {
                    mostrarToast('warning', error?.message || 'Não foi possível validar este código de cupom.', { title: 'Cupom indisponível' });
                } finally {
                    processandoCupom = false;
                }
            });
        }

        function renderizarMeusCupons() {
            const container = document.getElementById('lista-meus-cupons-DOM');
            if (!container) return;
            container.replaceChildren();
            if (!usuarioAtual) {
                const p = document.createElement('p');
                p.style.cssText = 'text-align:center; font-size:13px; color:#666;';
                p.textContent = 'Faça login para visualizar seus cupons salvos na nuvem.';
                container.appendChild(p);
                return;
            }

            const disponiveis = filtrarCuponsValidos(perfilFirestore.cupons).filter(c => !c.usado && c.tipo !== 'apostila');
            if (disponiveis.length === 0) {
                const p = document.createElement('p');
                p.style.cssText = 'text-align:center; font-size:13px; color:#666;';
                p.textContent = 'Nenhum cupom disponível no momento.';
                container.appendChild(p);
                return;
            }
            disponiveis.forEach(c => {
                const card = document.createElement('div');
                card.className = 'card-meu-cupom';
                const titulo = document.createElement('h5');
                titulo.textContent = c.titulo || c.codigo || 'Cupom';
                const expira = document.createElement('div');
                expira.className = 'expira-texto';
                expira.textContent = `benefício: ${c.expira || 'Matéria Premium'}`;
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'btn-usar-cupom-full';
                btn.textContent = c.acaoTexto || 'ativar';
                btn.onclick = () => executarAcaoCupom(c.id);
                card.append(titulo, expira, btn);
                container.appendChild(card);
            });
        }

let aguardandoEscolherApostilaParaCupom = false;
        let idCupomPendenteParaApostila = null;

        function cancelarModoEscolhaCupom() {
            aguardandoEscolherApostilaParaCupom = false;
            idCupomPendenteParaApostila = null;
            const banner = document.getElementById('banner-escolha-apostila-cupom');
            if (banner) banner.style.display = 'none';
        }

        function abrirPopoverCupomPelaApostila() {
            const pop = document.getElementById('popover-cupons');
            pop.classList.add('active');
            alternarAbaCupom('meus');
            renderizarMeusCupons();
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }

        function verificarSeEstaNaPaginaDetalheApostila() {
            const abaApostilaAtiva = document.getElementById('apostila').classList.contains('active');
            const subDetalheAtiva = document.getElementById('sub-detalhe').classList.contains('active');
            return abaApostilaAtiva && subDetalheAtiva;
        }

        async function executarAcaoCupom(idCupom) {
            if (processandoCupom) return;
            const lista = filtrarCuponsValidos(perfilFirestore.cupons);
            const cupom = lista.find(c => c.id === idCupom);
            if (!cupom) return;

            document.getElementById('popover-cupons')?.classList.remove('active');

            if (cupom.tipo === 'premium' || cupom.tipo === 'remover_premium') {
                if (!window.materiaPayments?.activateCoupon) {
                    mostrarToast('error', 'Ativação de cupons no servidor indisponível.', { title: 'Erro ao ativar cupom' });
                    return;
                }
                processandoCupom = true;
                try {
                    await window.materiaPayments.activateCoupon(cupom.id);
                    if (usuarioAtual) {
                        await carregarOuCriarPerfilFirestore({
                            uid: usuarioAtual.uid,
                            displayName: usuarioAtual.nome,
                            email: usuarioAtual.email,
                        });
                    }
                    if (cupom.tipo === 'remover_premium') {
                        mostrarToast('info', 'Seu acesso Matéria Premium foi removido. Sua conta voltou para o plano Grátis.', { title: 'Plano atualizado' });
                    } else {
                        mostrarToast('success', 'Seu acesso Matéria Premium foi ativado com sucesso!', { title: 'Cupom ativado' });
                    }
                } catch (error) {
                    mostrarToast('warning', error?.message || 'Não foi possível aplicar este cupom.', { title: 'Cupom não aplicado' });
                } finally {
                    processandoCupom = false;
                }
            } else {
                // Cupom de Apostila Grátis
                idCupomPendenteParaApostila = idCupom;

                if (verificarSeEstaNaPaginaDetalheApostila()) {
                    // Já está na página de uma apostila -> abre o pop-up de confirmação direto para ela
                    abrirPopupConfirmacaoCupomApostila();
                } else {
                    // Não está na página da apostila -> leva para o catálogo para o aluno escolher uma
                    aguardandoEscolherApostilaParaCupom = true;
                    mudarSeparador('apostila');
                    const banner = document.getElementById('banner-escolha-apostila-cupom');
                    if (banner) banner.style.display = 'flex';
                }
            }
        }

        function abrirPopupConfirmacaoCupomApostila() {
            document.getElementById('texto-confirma-cupom-apostila').innerText = 
                `Deseja usar seu cupom de 100% de desconto na apostila de\n"${apostilaSelecionada.titulo}"?`;
            abrirModal('modal-confirm-cupom-apostila');
        }

        async function confirmarResgateCupomNaApostila() {
            fecharModal('modal-confirm-cupom-apostila');
            mostrarToast('info', 'Este cupom precisa ser validado pelo servidor antes de liberar o acesso.');
        }

        /* =========================================================
           4. APOSTILAS, CHECKOUT, PAYWALL E LEITOR DE PDF
           ========================================================= */
        let catalogoApostilas = [];
        let apostilaSelecionada = null;
        let filtroApostilaAtivo = "";

        async function carregarApostilasDoFirebase() { /* Apostilas desativadas; tela preservada nos arquivos. */ }

        function executarBuscaInicial() {
            const inputHome = document.getElementById('input-busca-home');
            const termo = (inputHome?.value || '').trim();
            mudarSeparador('simulados');
            abrirCatalogoSimulados();
            const inputCat = document.getElementById('input-busca-catalogo-simulado');
            if (inputCat) {
                inputCat.value = termo;
                renderizarListaSimulados();
            }
        }
        document.getElementById('input-busca-home')?.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') executarBuscaInicial();
        });

        function togglePopoverFiltroApostila() {
            document.getElementById('popover-filtro-apostila').classList.toggle('active');
        }

        function aplicarTagApostila(tag) {
            filtroApostilaAtivo = tag;
            document.getElementById('texto-chip-apostila').innerText = tag;
            document.getElementById('chip-filtro-apostila').style.display = 'inline-flex';
            document.getElementById('popover-filtro-apostila')?.classList.remove('active');
            renderizarCatalogoApostilas();
        }

        function limparFiltroApostila() {
            filtroApostilaAtivo = "";
            document.getElementById('input-pesquisa-apostila').value = "";
            document.getElementById('chip-filtro-apostila').style.display = 'none';
            renderizarCatalogoApostilas();
        }

        let filtroSimuladoAtivo = '';
        function textoCatalogo(valor) {
            return String(valor || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
        }
        function tagsCatalogo(item, fallback) {
            const tags = Array.isArray(item.tags) ? item.tags : String(item.tags || '').split(',');
            return [...new Set([item.categoria, ...tags].map(tag => String(tag || '').trim()).filter(Boolean))].concat(item.categoria || tags.some(tag => String(tag).trim()) ? [] : [fallback]);
        }
        function renderizarTagsCatalogo(id, tags, selecionada, selecionar) {
            const container = document.getElementById(id);
            if (!container) return;
            container.replaceChildren();
            ['', ...new Set(tags.filter(Boolean))].forEach(tag => {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'catalog-tag';
                button.textContent = tag || 'Todas os filtros';
                button.setAttribute('aria-pressed', String(tag === selecionada));
                button.onclick = () => selecionar(tag);
                container.appendChild(button);
            });
        }

        function renderizarCatalogoApostilas() {
            const grid = document.getElementById('grid-catalogo-apostilas');
            renderizarTagsCatalogo('catalog-tags-apostilas', catalogoApostilas.flatMap(ap => tagsCatalogo(ap, ap.titulo)), filtroApostilaAtivo, tag => tag ? aplicarTagApostila(tag) : limparFiltroApostila());
            const termo = textoCatalogo(document.getElementById('input-pesquisa-apostila').value);
            
            const filtradas = catalogoApostilas.filter(ap => 
                (!filtroApostilaAtivo || textoCatalogo([ap.titulo, ap.subtitulo, ...tagsCatalogo(ap, ap.titulo)].join(' ')).includes(textoCatalogo(filtroApostilaAtivo))) && textoCatalogo([ap.titulo, ap.subtitulo, ...tagsCatalogo(ap, ap.titulo)].join(' ')).includes(termo)
            );

            grid.innerHTML = filtradas.map(ap => `
                <div class="card-apostila" onclick="abrirDetalheApostilaPorId('${ap.id}', false)">
                    <img src="${ap.capaUrl || 'capa apostila de administração.jpg'}" onerror="this.onerror=null; this.src='capa apostila de administração_2.jpg';" alt="${ap.titulo}">
                    <h3>${ap.titulo}</h3>
                    <p>${ap.subtitulo}</p>
                </div>
            `).join('');
        }

        function renderizarBibliotecaAluno() { /* Apostilas desativadas; tela preservada nos arquivos. */ }

        function abrirDetalheApostilaPorId(idApostila, isVindoDaBiblioteca) { /* Apostilas desativadas; tela preservada nos arquivos. */ }

        function voltarParaCatalogo() {
            document.querySelectorAll('.subview-apostila').forEach(v => v.classList.remove('active'));
            document.getElementById('sub-catalogo').classList.add('active');
        }

        function irParaSimuladoDaApostila() {
            mudarSeparador('simulados');
        }

        function fluxoClicarLerApostila() {
            const jaNaBiblioteca = (perfilFirestore.bibliotecaIds || []).includes(apostilaSelecionada.id);
            const temAcessoLiberado = perfilFirestore.isPremium === true || jaNaBiblioteca;

            if (temAcessoLiberado) {
                // Se for Premium ou já comprou/resgatou, abre o PDF completo direto sem barreira!
                iniciarLeituraPDF(false);
            } else {
                exigirLoginPrimeiro(() => {
                    abrirCheckoutPagamento(`Apostila: ${apostilaSelecionada.titulo}`, apostilaSelecionada.preco || '14,99', 'apostila');
                });
            }
        }

        function fluxoClicarTeste20Paginas() {
            exigirLoginPrimeiro(() => {
                iniciarLeituraPDF(true);
            });
        }

        function fluxoUsarCupomNaApostila() {
            exigirLoginPrimeiro(() => {
                const listaCupons = [...(perfilFirestore.cupons || [])];
                const cupomApostila = listaCupons.find(c => c.tipo === 'apostila' && !c.usado);
                if (cupomApostila) {
                    idCupomPendenteParaApostila = cupomApostila.id;
                    abrirPopupConfirmacaoCupomApostila();
                } else {
                    abrirPopoverCupomPelaApostila();
                }
            });
        }

        function abrirCheckoutPagamento(nomeItem, valorItem, tipoItem, plano) {
            if (tipoItem === 'premium' && !podeAssinarOuTrocarPlano()) {
                mostrarToast('info', `Você ainda tem ${diasRestantesPremium()} dias de Matéria Premium. A renovação ou troca de plano é liberada quando faltarem no máximo 32 dias.`, { title: 'Plano ativo' });
                return;
            }
            fecharModal('modal-premium');
            checkoutAtual = { nome: nomeItem, valor: valorItem, tipo: tipoItem, plano, contentId: tipoItem === 'apostila' ? apostilaSelecionada.id : null };
            document.getElementById('item-checkout-nome').innerText = nomeItem;
            document.getElementById('item-checkout-valor').innerText = `R$ ${valorItem}`;
            document.getElementById('subtitulo-checkout-modal').textContent = tipoItem === 'premium'
                ? `Adiciona ${plano === 'semestral' ? '183 dias' : '31 dias'} de Matéria Premium. Cancele quando quiser em Gerenciar assinatura.`
                : 'Pagamento único';
            abrirModal('modal-pagamento');
        }

        let pagamentoEmAndamento = false;
        async function concluirPagamentoCheckout() {
            if (pagamentoEmAndamento || !checkoutAtual) return;
            const pedido = checkoutAtual;
            exigirLoginPrimeiro(async () => {
                if (pedido.tipo === 'premium' && !podeAssinarOuTrocarPlano()) {
                    fecharModal('modal-pagamento');
                    mostrarToast('info', `Você ainda tem ${diasRestantesPremium()} dias de Matéria Premium. A renovação ou troca de plano é liberada quando faltarem no máximo 32 dias.`, { title: 'Plano ativo' });
                    return;
                }
                pagamentoEmAndamento = true;
                const botao = document.getElementById('btn-continuar-stripe');
                if (botao) botao.disabled = true;
                try { await window.materiaPayments.checkout(pedido.tipo, pedido.contentId, pedido.plano); }
                catch (error) {
                    if (error.code === 'PREMIUM_ACTIVE' && usuarioAtual) {
                        await carregarOuCriarPerfilFirestore({ uid: usuarioAtual.uid, displayName: usuarioAtual.nome, email: usuarioAtual.email });
                        mostrarToast('info', error.message, { title: 'Plano ativo' });
                        fecharModal('modal-pagamento');
                        return;
                    }
                    mostrarToast('error', error.message, { title: 'Pagamento não iniciado' });
                }
                finally {
                    pagamentoEmAndamento = false;
                    if (botao) botao.disabled = false;
                }
            });
        }
        function gerenciarAssinatura() {
            exigirLoginPrimeiro(async () => {
                try { await window.materiaPayments.portal(); }
                catch (error) { mostrarToast('error', error.message, { title: 'Assinatura' }); }
            });
        }
        async function verificarRetornoPagamento() {
            const params = new URLSearchParams(window.location.search);
            const status = params.get('checkout');
            if (!status || !usuarioAtual) return;
            params.delete('checkout'); params.delete('session_id');
            window.history.replaceState(null, '', window.location.pathname + (params.size ? '?' + params : '') + window.location.hash);
            if (status === 'canceled') return mostrarToast('info', 'Pagamento cancelado. Nenhuma compra foi confirmada.');
            mostrarToast('info', 'Aguardando a confirmação do pagamento pelo Stripe.');
            for (let i = 0; i < 8; i++) {
                await new Promise(resolve => setTimeout(resolve, 1500));
                if (!usuarioAtual) return;
                await carregarOuCriarPerfilFirestore({ uid: usuarioAtual.uid, displayName: usuarioAtual.nome, email: usuarioAtual.email });
            }
            await carregarApostilasDoFirebase();
            mostrarToast('info', 'Permissões atualizadas. Se o pagamento estiver pendente, atualize a página em alguns instantes.');
        }
        /* MOTOR DO LEITOR DE PDF (COM PROGRESSO DE PÁGINA NO FIRESTORE) */
        let pdfDoc = null, pageNum = 1;
        let pageIsRendering = false, pageNumIsPending = null, modoAmostraGratis = false;
        const scale = 3, canvas = document.getElementById('pdf-render'), ctx = canvas.getContext('2d');

        async function gerarHashApostila(id) {
            const bytes = new TextEncoder().encode(`apostila:${id}`);
            const digest = await crypto.subtle.digest('SHA-256', bytes);
            return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
        }

        async function restaurarApostilaPeloHash() { /* Apostilas desativadas; tela preservada nos arquivos. */ }

        async function iniciarLeituraPDF(apenasTeste20Paginas) {
            const idAtual = apostilaSelecionada.id || "admin-default";
            const hashLeitor = await gerarHashApostila(idAtual);
            window.history.replaceState(window.history.state, '', window.portalRouteUrl(`/apostila#leitor/${hashLeitor}`));

            let arquivoAutorizado;
            try { arquivoAutorizado = await window.materiaPayments.pdf(idAtual, apenasTeste20Paginas); }
            catch (error) { mostrarToast('warning', error.message, { title: 'Acesso à apostila' }); return; }

            modoAmostraGratis = apenasTeste20Paginas;
            document.getElementById('aviso-modo-teste').style.display = modoAmostraGratis ? 'inline-block' : 'none';
            
            pageNum = (perfilFirestore.progressoPaginas && perfilFirestore.progressoPaginas[idAtual]) ? perfilFirestore.progressoPaginas[idAtual] : 1;
            if (modoAmostraGratis && pageNum > 20) pageNum = 1;

            document.querySelectorAll('.subview-apostila').forEach(v => v.classList.remove('active'));
            document.getElementById('sub-leitor').classList.add('active');

            const arquivoPDFOriginal = arquivoAutorizado;
            let arquivoPDF = arquivoPDFOriginal;
            try {
                const urlPDF = new URL(arquivoPDFOriginal, window.location.href);
                const ambienteLocal = ['localhost', '127.0.0.1'].includes(window.location.hostname);
                if (ambienteLocal && urlPDF.hostname === 'bahvila.userguilhermeavila05.workers.dev') {
                    arquivoPDF = `/pdf-origin${urlPDF.pathname}${urlPDF.search}`;
                }
            } catch (e) {
                console.error('URL do PDF inválida:', e);
            }
            pdfjsLib.getDocument(arquivoPDF).promise.then(doc => {
                pdfDoc = doc;
                document.getElementById('page-count').textContent = doc.numPages;
                renderizarPaginaPDF(pageNum);
            }).catch(err => {
                console.error("Erro no PDF:", err);
                mostrarToast('error', 'Não foi possível carregar esta apostila. Verifique o arquivo e tente novamente.', { title: 'Erro ao abrir apostila' });
            });
        }

        function renderizarPaginaPDF(num) {
            pageIsRendering = true;
            pdfDoc.getPage(num).then(page => {
                const viewport = page.getViewport({ scale });
                canvas.height = viewport.height;
                canvas.width = viewport.width;
                page.render({ canvasContext: ctx, viewport }).promise.then(() => {
                    pageIsRendering = false;
                    if (pageNumIsPending !== null) {
                        renderizarPaginaPDF(pageNumIsPending);
                        pageNumIsPending = null;
                    }
                }).catch(err => {
                    pageIsRendering = false;
                    console.error('Erro ao desenhar a página do PDF:', err);
                });
                document.getElementById('page-num').textContent = num;

                // Salva a página atual do aluno no Firestore
                if (usuarioAtual && apostilaSelecionada) {
                    const mapaPaginas = { ...(perfilFirestore.progressoPaginas || {}), [apostilaSelecionada.id]: num };
                    atualizarDadosUsuarioNoFirestore({ progressoPaginas: mapaPaginas });
                }
            }).catch(err => {
                pageIsRendering = false;
                console.error('Erro ao obter a página do PDF:', err);
            });
        }

        function mudarPaginaPDF(direcao) {
            if (!pdfDoc) return;
            if (direcao === -1 && pageNum <= 1) return;

            if (direcao === 1 && modoAmostraGratis && pageNum >= 20) {
                abrirModal('modal-paywall');
                return;
            }
            if (direcao === 1 && pageNum >= pdfDoc.numPages) return;

            pageNum += direcao;
            if (pageIsRendering) pageNumIsPending = pageNum;
            else renderizarPaginaPDF(pageNum);
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }

        function fecharLeitorPDF() {
            window.history.replaceState(window.history.state, '', window.portalRouteUrl('/apostila'));
            document.querySelectorAll('.subview-apostila').forEach(v => v.classList.remove('active'));
            document.getElementById('sub-detalhe').classList.add('active');
        }

        /* =========================================================
           5. SIMULADOS (CATÁLOGO, LOBBY, EXECUÇÃO E GABARITO)
           ========================================================= */
        let listaSimuladosDisponiveis = [];
        let simuladoPendente = null;
        let idSimuladoParaRemover = null;
        let simuladoAtivoNome = "Administração";
        let simuladoAtivoId = "administracao-geral";
        let simuladoAtivoMetadata = { questoes_banca: 20, tempo_banca: 60, incluirModoPersonalizado: true, textoModoProva: '' };
        let listaQuestoes = [];
        let questaoAtualIndex = 0;
        let respostasUsuario = [];
        let configSimulado = { questoes: 20, tempo: 3600, feedback: false, minutosOriginais: 60 };
        let relogioIntervalo = null;
        let tempoSegundos = 0;
        const letrasAlternativas = ['A', 'B', 'C', 'D', 'E'];
        const CHAVE_OCULTAR_DICA_TECLADO = 'materia.ocultar-dica-teclado-prova';
        let simuladoEmAndamento = null;
        let syncProgressoTimer = null;
        let finalizandoSimulado = false;
        let questaoRevisaoAtualIndex = 0;
        let contextoReportQuestao = null;
        let enviandoReportQuestao = false;

        function construirSnapshotQuestaoReport(q) {
            if (!q || typeof q !== 'object') return {};
            return {
                id: q.id || '',
                Enunciado: q.Enunciado || q.enunciado || '',
                Alternativa_Correta: q.Alternativa_Correta || q.Correta || q.correta || '',
                Incorreta_1: q.Incorreta_1 || q.incorreta_1 || q.Incorreta1 || '',
                Incorreta_2: q.Incorreta_2 || q.incorreta_2 || q.Incorreta2 || '',
                Incorreta_3: q.Incorreta_3 || q.incorreta_3 || q.Incorreta3 || '',
                Incorreta_4: q.Incorreta_4 || q.incorreta_4 || q.Incorreta4 || '',
                Explicacao: q.Explicacao || q.comentario || q.Justificativa || q.justificativa || '',
                dificuldade: q.dificuldade || '',
                assunto: q.assunto || '',
                subsecao: q.subsecao || '',
                secao: q.secao || '',
                capitulo: q.capitulo || '',
                modulo: q.modulo || '',
                bloco: q.bloco ?? '',
            };
        }

        function abrirModalReportarQuestao(origem = 'prova') {
            exigirLoginPrimeiro(() => {
                let questao = null;
                if (origem === 'revisao') {
                    questao = respostasUsuario[questaoRevisaoAtualIndex]?.questaoOriginal
                        || listaQuestoes[questaoRevisaoAtualIndex]
                        || null;
                } else {
                    questao = listaQuestoes[questaoAtualIndex]
                        || respostasUsuario[questaoAtualIndex]?.questaoOriginal
                        || null;
                }
                if (!questao) {
                    mostrarToast('warning', 'Nenhuma questão selecionada para reportar.', { title: 'Reportar questão' });
                    return;
                }
                const questionId = String(questao.id || '').trim();
                if (!questionId) {
                    mostrarToast('error', 'Não foi possível identificar esta questão para envio do report.', { title: 'Erro ao reportar' });
                    return;
                }
                contextoReportQuestao = {
                    questionId,
                    simuladoIdentifier: simuladoAtivoMetadata?.uuid || simuladoAtivoId || null,
                    snapshot: construirSnapshotQuestaoReport(questao),
                };
                const selectMotivo = document.getElementById('select-motivo-report');
                const textarea = document.getElementById('textarea-detalhes-report');
                const btnConfirmar = document.getElementById('btn-confirmar-report');
                if (selectMotivo) selectMotivo.value = '';
                if (textarea) {
                    textarea.value = '';
                    textarea.placeholder = 'Detalhes adicionais (opcional)...';
                }
                if (btnConfirmar) {
                    btnConfirmar.disabled = false;
                    btnConfirmar.textContent = 'CONFIRMAR';
                }
                abrirModal('modal-reportar-questao');
            });
        }

        function aoAlterarMotivoReport() {
            const selectMotivo = document.getElementById('select-motivo-report');
            const textarea = document.getElementById('textarea-detalhes-report');
            if (!selectMotivo || !textarea) return;
            if (selectMotivo.value === 'Outro') {
                textarea.placeholder = 'Escreva o motivo do report (opcional)...';
                textarea.focus();
            } else {
                textarea.placeholder = 'Detalhes adicionais (opcional)...';
            }
        }

        function fecharModalReportarQuestao() {
            if (enviandoReportQuestao) return;
            contextoReportQuestao = null;
            fecharModal('modal-reportar-questao');
        }

        async function confirmarReportarQuestao() {
            if (enviandoReportQuestao || !contextoReportQuestao) return;
            if (!window.materiaReports?.submit) {
                mostrarToast('error', 'Serviço de report indisponível no momento.', { title: 'Erro ao reportar' });
                return;
            }
            const selectMotivo = document.getElementById('select-motivo-report');
            const textarea = document.getElementById('textarea-detalhes-report');
            const btnConfirmar = document.getElementById('btn-confirmar-report');
            const motivo = selectMotivo?.value.trim() || null;
            const detalhes = textarea?.value.trim() || null;

            enviandoReportQuestao = true;
            if (btnConfirmar) {
                btnConfirmar.disabled = true;
                btnConfirmar.textContent = 'ENVIANDO...';
            }
            try {
                const res = await window.materiaReports.submit({
                    questionId: contextoReportQuestao.questionId,
                    simuladoIdentifier: contextoReportQuestao.simuladoIdentifier,
                    motivo,
                    detalhes,
                    snapshot: contextoReportQuestao.snapshot,
                });
                contextoReportQuestao = null;
                fecharModal('modal-reportar-questao');
                if (res?.already_reported) {
                    mostrarToast(
                        'success',
                        'Você já reportou esta questão e ela segue em análise. Obrigado por contribuir com a melhoria da plataforma!',
                        { title: 'Report registrado' }
                    );
                } else {
                    mostrarToast(
                        'success',
                        'Obrigado por contribuir com a melhoria da plataforma! Nossa equipe analisará esta questão.',
                        { title: 'Questão reportada' }
                    );
                }
            } catch (error) {
                console.error('Erro ao reportar questão:', error);
                mostrarToast(
                    'error',
                    error?.message || 'Não foi possível enviar o report agora. Tente novamente.',
                    { title: 'Erro ao reportar' }
                );
            } finally {
                enviandoReportQuestao = false;
                if (btnConfirmar) {
                    btnConfirmar.disabled = false;
                    btnConfirmar.textContent = 'CONFIRMAR';
                }
            }
        }

        function chaveStorageSimuladoAtivo(uid = usuarioAtual?.uid) {
            return uid ? `materia.simulado-ativo.${uid}` : null;
        }

        function formatarRelogioSegundos(seg) {
            const total = Math.max(0, Math.floor(Number(seg) || 0));
            const m = Math.floor(total / 60);
            const s = total % 60;
            return `${m < 10 ? '0' + m : m}:${s < 10 ? '0' + s : s}`;
        }

        function calcularSegundosRestantes(ativo = simuladoEmAndamento) {
            if (!ativo) return 0;
            if (!ativo.endsAt) return null;
            return Math.max(0, Math.ceil((ativo.endsAt - Date.now()) / 1000));
        }

        function textoBadgeEmAndamento(ativo = simuladoEmAndamento) {
            if (!ativo) return '';
            const restantes = calcularSegundosRestantes(ativo);
            if (restantes === null) return 'EM ANDAMENTO · LIVRE';
            return `EM ANDAMENTO ${formatarRelogioSegundos(restantes)}`;
        }

        function mostrarNotificacaoAtalhosTeclado() {
            const ehDesktop = typeof window.matchMedia === 'function'
                && window.matchMedia('(min-width: 701px) and (hover: hover)').matches;
            if (!ehDesktop) return;
            try {
                if (window.localStorage.getItem(CHAVE_OCULTAR_DICA_TECLADO) === '1') return;
            } catch (_) { /* modo privado restrito */ }
            mostrarToast(
                'info',
                'Use 1–5 ou A–E para marcar, Enter para avançar e ← → para navegar entre as questões.',
                {
                    title: 'Atalhos de teclado',
                    duration: 9000,
                    action: {
                        label: 'Não mostrar mais',
                        onClick: () => {
                            try {
                                window.localStorage.setItem(CHAVE_OCULTAR_DICA_TECLADO, '1');
                            } catch (_) { /* ignora erro de armazenamento */ }
                        },
                    },
                }
            );
        }

        function lerSimuladoEmAndamentoLocal(uid = usuarioAtual?.uid) {
            const chave = chaveStorageSimuladoAtivo(uid);
            if (!chave) return null;
            try {
                const raw = window.localStorage.getItem(chave);
                if (!raw) return null;
                const parsed = JSON.parse(raw);
                if (!parsed || !parsed.simuladoId || !Array.isArray(parsed.questoes) || !parsed.questoes.length) {
                    return null;
                }
                return parsed;
            } catch (_) {
                return null;
            }
        }

        function salvarSimuladoEmAndamentoLocal(ativo = simuladoEmAndamento, uid = usuarioAtual?.uid) {
            const chave = chaveStorageSimuladoAtivo(uid);
            if (!chave || !ativo) return;
            try {
                window.localStorage.setItem(chave, JSON.stringify(ativo));
            } catch (_) { /* ignora quota excedida no localStorage */ }
        }

        function limparSimuladoEmAndamentoLocal(uid = usuarioAtual?.uid) {
            const chave = chaveStorageSimuladoAtivo(uid);
            if (!chave) return;
            try {
                window.localStorage.removeItem(chave);
            } catch (_) { /* ignora */ }
        }

        function pararTickerSimuladoEmAndamento() {
            if (relogioIntervalo) {
                clearInterval(relogioIntervalo);
                relogioIntervalo = null;
            }
        }

        function limparEstadoMemoriaSimuladoEmAndamento() {
            pararTickerSimuladoEmAndamento();
            if (syncProgressoTimer) {
                clearTimeout(syncProgressoTimer);
                syncProgressoTimer = null;
            }
            simuladoEmAndamento = null;
        }

        function payloadConfiguracaoTentativa(ativo = simuladoEmAndamento) {
            if (!ativo) return {};
            return {
                simuladoSlug: ativo.simuladoId,
                simuladoNome: ativo.simuladoNome,
                configSimulado: ativo.configSimulado,
                startedAt: ativo.startedAt,
                endsAt: ativo.endsAt,
                questaoAtualIndex: ativo.questaoAtualIndex,
                questoes: ativo.questoes,
                updatedAt: ativo.updatedAt,
            };
        }

        function normalizarTentativaServidor(row) {
            if (!row) return null;
            const cfg = row.configuracao && typeof row.configuracao === 'object' ? row.configuracao : {};
            const questoes = Array.isArray(cfg.questoes) ? cfg.questoes : [];
            if (!questoes.length) return null;
            const simCatalogo = listaSimuladosDisponiveis.find(
                item => item.uuid === row.simulado_id || item.id === cfg.simuladoSlug
            );
            const simuladoId = cfg.simuladoSlug || simCatalogo?.id || row.simulado_id;
            const startedAt = typeof cfg.startedAt === 'number'
                ? cfg.startedAt
                : (row.started_at ? Date.parse(row.started_at) : Date.now());
            const duracao = Number(row.duracao_segundos) || Number(cfg.configSimulado?.tempo) || 0;
            const endsAt = cfg.endsAt === null
                ? null
                : (typeof cfg.endsAt === 'number' ? cfg.endsAt : (duracao > 0 ? startedAt + duracao * 1000 : null));
            return {
                attemptId: row.id || null,
                simuladoId,
                simuladoUuid: row.simulado_id || simCatalogo?.uuid || null,
                simuladoNome: cfg.simuladoNome || simCatalogo?.nome || 'Simulado',
                modo: row.modo || 'prova',
                configSimulado: cfg.configSimulado || {
                    questoes: row.total_questoes || questoes.length,
                    tempo: duracao,
                    feedback: false,
                    minutosOriginais: Math.round(duracao / 60),
                },
                startedAt,
                endsAt,
                questaoAtualIndex: Math.max(0, Math.min(questoes.length - 1, Number(cfg.questaoAtualIndex) || 0)),
                questoes,
                respostas: Array.isArray(row.respostas) ? row.respostas : [],
                updatedAt: typeof cfg.updatedAt === 'number' ? cfg.updatedAt : startedAt,
            };
        }

        async function enviarProgressoSimuladoParaServidor(ativo = simuladoEmAndamento) {
            if (!ativo?.attemptId || !window.materiaAttempts?.updateProgress) return;
            try {
                await window.materiaAttempts.updateProgress(ativo.attemptId, {
                    configuracao: payloadConfiguracaoTentativa(ativo),
                    respostas: ativo.respostas || [],
                });
            } catch (e) {
                console.warn('Falha ao sincronizar progresso do simulado:', e);
            }
        }

        function agendarSyncSimuladoEmAndamento({ imediato = false } = {}) {
            if (!simuladoEmAndamento) return;
            simuladoEmAndamento.questaoAtualIndex = questaoAtualIndex;
            simuladoEmAndamento.respostas = respostasUsuario;
            simuladoEmAndamento.updatedAt = Date.now();
            salvarSimuladoEmAndamentoLocal(simuladoEmAndamento);
            if (!simuladoEmAndamento.attemptId || !window.materiaAttempts?.updateProgress) return;
            if (syncProgressoTimer) {
                clearTimeout(syncProgressoTimer);
                syncProgressoTimer = null;
            }
            if (imediato) {
                enviarProgressoSimuladoParaServidor(simuladoEmAndamento);
                return;
            }
            const snapshot = simuladoEmAndamento;
            syncProgressoTimer = setTimeout(() => {
                syncProgressoTimer = null;
                if (simuladoEmAndamento && simuladoEmAndamento.attemptId === snapshot.attemptId) {
                    enviarProgressoSimuladoParaServidor(simuladoEmAndamento);
                }
            }, 450);
        }

        function atualizarVisoresSimuladoEmAndamento() {
            if (!simuladoEmAndamento) {
                pararTickerSimuladoEmAndamento();
                return;
            }
            const restantes = calcularSegundosRestantes(simuladoEmAndamento);
            const visor = document.getElementById('visor-relogio-prova');
            if (visor && document.getElementById('sim-view-prova')?.classList.contains('active')) {
                if (restantes === null) {
                    visor.innerText = 'LIVRE';
                } else {
                    tempoSegundos = restantes;
                    visor.innerText = formatarRelogioSegundos(restantes);
                }
            }
            const textoBadge = textoBadgeEmAndamento(simuladoEmAndamento);
            document.querySelectorAll('[data-em-andamento-badge]').forEach(el => {
                if (el.dataset.emAndamentoBadge === simuladoEmAndamento.simuladoId) {
                    el.textContent = textoBadge;
                }
            });
            if (restantes !== null && restantes <= 0) {
                pararTickerSimuladoEmAndamento();
                const naTelaProva = document.getElementById('simulados')?.classList.contains('active')
                    && document.getElementById('sim-view-prova')?.classList.contains('active');
                if (naTelaProva) {
                    finalizarSimulado();
                } else {
                    finalizarTentativaExpirada();
                }
            }
        }

        function garantirTickerSimuladoEmAndamento() {
            pararTickerSimuladoEmAndamento();
            if (!simuladoEmAndamento) return;
            atualizarVisoresSimuladoEmAndamento();
            if (!simuladoEmAndamento || simuladoEmAndamento.endsAt === null) return;
            relogioIntervalo = setInterval(() => {
                atualizarVisoresSimuladoEmAndamento();
            }, 1000);
        }

        async function encerrarSimuladoEmAndamento({ status = 'finalizado', totalAcertos = 0, nota = null, respostas = [] } = {}) {
            const ativoAnterior = simuladoEmAndamento;
            limparEstadoMemoriaSimuladoEmAndamento();
            limparSimuladoEmAndamentoLocal();
            renderizarSimuladosSalvosNoLobby();
            renderizarListaSimulados();
            if (ativoAnterior?.attemptId && window.materiaAttempts?.finish) {
                try {
                    await window.materiaAttempts.finish(ativoAnterior.attemptId, {
                        status,
                        totalAcertos,
                        nota,
                        respostas,
                    });
                } catch (e) {
                    console.warn('Falha ao finalizar tentativa no servidor:', e);
                }
            }
        }

        async function finalizarTentativaExpirada({ silencioso = false } = {}) {
            if (!simuladoEmAndamento || finalizandoSimulado) return;
            finalizandoSimulado = true;
            try {
                const ativo = simuladoEmAndamento;
                const questoes = ativo.questoes || [];
                const respostas = Array.isArray(ativo.respostas) ? [...ativo.respostas] : [];
                let totalAcertos = 0;
                questoes.forEach((q, i) => {
                    if (!respostas[i]) {
                        const opcoes = [
                            { texto: q.Alternativa_Correta || q.Correta || q.correta, tipo: 'correta' },
                            { texto: q.Incorreta_1 || q.incorreta_1, tipo: 'incorreta' },
                            { texto: q.Incorreta_2 || q.incorreta_2, tipo: 'incorreta' },
                            { texto: q.Incorreta_3 || q.incorreta_3, tipo: 'incorreta' },
                            { texto: q.Incorreta_4 || q.incorreta_4, tipo: 'incorreta' }
                        ].filter(a => a.texto && a.texto.trim() !== '');
                        respostas[i] = { questaoOriginal: q, respondida: false, acertou: false, indiceEscolhido: null, ordemExibida: opcoes };
                    }
                    if (respostas[i].respondida && respostas[i].acertou) totalAcertos++;
                });
                const notaNumerica = questoes.length ? Number(((totalAcertos / questoes.length) * 10).toFixed(1)) : 0;
                await encerrarSimuladoEmAndamento({
                    status: 'finalizado',
                    totalAcertos,
                    nota: notaNumerica,
                    respostas,
                });
                if (usuarioAtual && usuarioEhPremium() && questoes.length) {
                    try {
                        const hoje = new Date().toLocaleDateString('pt-BR');
                        const notaBase10 = notaNumerica.toFixed(1).replace('.', ',');
                        await db.collection('usuarios').doc(usuarioAtual.uid).collection('historico').add({
                            data: hoje,
                            timestamp: firebase.firestore.FieldValue.serverTimestamp(),
                            titulo: ativo.simuladoNome,
                            simuladoId: ativo.simuladoId,
                            qtdQuestoes: questoes.length,
                            tempoMinutos: ativo.configSimulado?.minutosOriginais || 0,
                            notaFormatada: `${notaBase10}/10`,
                            respostasSalvas: respostas,
                            questoesSalvas: questoes,
                        });
                        await carregarHistoricoDoFirestore();
                    } catch (e) {
                        console.error('Erro ao salvar histórico de simulado expirado:', e);
                    }
                }
                if (!silencioso) {
                    mostrarToast(
                        'info',
                        `O tempo do simulado “${ativo.simuladoNome}” acabou e ele foi encerrado automaticamente.`,
                        { title: 'Tempo encerrado' }
                    );
                }
            } finally {
                finalizandoSimulado = false;
            }
        }

        async function carregarSimuladoEmAndamento(uid) {
            if (!uid) {
                limparEstadoMemoriaSimuladoEmAndamento();
                return;
            }
            const local = lerSimuladoEmAndamentoLocal(uid);
            let servidor = null;
            let servidorConsultado = false;
            if (window.materiaAttempts?.loadActive) {
                try {
                    const row = await window.materiaAttempts.loadActive(uid);
                    servidorConsultado = true;
                    servidor = normalizarTentativaServidor(row);
                } catch (e) {
                    console.warn('Não foi possível consultar tentativa em andamento no Supabase:', e);
                }
            }

            let escolhido = null;
            if (servidor) {
                const mesmoLocal = local && (
                    (local.attemptId && local.attemptId === servidor.attemptId)
                    || (!local.attemptId && local.simuladoId === servidor.simuladoId && Math.abs((local.startedAt || 0) - servidor.startedAt) < 15000)
                );
                if (mesmoLocal && (local.updatedAt || 0) > (servidor.updatedAt || 0)) {
                    escolhido = { ...servidor, questaoAtualIndex: local.questaoAtualIndex, respostas: local.respostas, updatedAt: local.updatedAt };
                } else {
                    escolhido = servidor;
                }
            } else if (servidorConsultado) {
                if (local && !local.attemptId) {
                    escolhido = local;
                } else {
                    limparSimuladoEmAndamentoLocal(uid);
                }
            } else if (local) {
                escolhido = local;
            }

            simuladoEmAndamento = escolhido;
            if (!simuladoEmAndamento) {
                pararTickerSimuladoEmAndamento();
                return;
            }

            salvarSimuladoEmAndamentoLocal(simuladoEmAndamento, uid);
            const restantes = calcularSegundosRestantes(simuladoEmAndamento);
            if (restantes !== null && restantes <= 0) {
                await finalizarTentativaExpirada();
                return;
            }
            if (servidor && local && simuladoEmAndamento.updatedAt > servidor.updatedAt) {
                enviarProgressoSimuladoParaServidor(simuladoEmAndamento);
            }
            garantirTickerSimuladoEmAndamento();
        }

        async function registrarNovoSimuladoEmAndamento(modo) {
            const startedAt = Date.now();
            const duracaoSegundos = Number(configSimulado.tempo) || 0;
            const endsAt = duracaoSegundos > 0 ? startedAt + duracaoSegundos * 1000 : null;
            const simCatalogo = listaSimuladosDisponiveis.find(item => item.id === simuladoAtivoId);
            const simuladoUuid = simuladoAtivoMetadata?.uuid || simCatalogo?.uuid || null;

            simuladoEmAndamento = {
                attemptId: null,
                simuladoId: simuladoAtivoId,
                simuladoUuid,
                simuladoNome: simuladoAtivoNome,
                modo: modo || 'prova',
                configSimulado: { ...configSimulado },
                startedAt,
                endsAt,
                questaoAtualIndex: 0,
                questoes: listaQuestoes,
                respostas: respostasUsuario,
                updatedAt: startedAt,
            };
            salvarSimuladoEmAndamentoLocal(simuladoEmAndamento);
            garantirTickerSimuladoEmAndamento();
            renderizarSimuladosSalvosNoLobby();
            renderizarListaSimulados();

            if (usuarioAtual?.uid && simuladoUuid && window.materiaAttempts?.start) {
                try {
                    const created = await window.materiaAttempts.start({
                        userId: usuarioAtual.uid,
                        simuladoUuid,
                        modo: modo || 'prova',
                        totalQuestoes: listaQuestoes.length,
                        duracaoSegundos,
                        configuracao: payloadConfiguracaoTentativa(simuladoEmAndamento),
                        respostas: respostasUsuario,
                    });
                    if (created?.id && simuladoEmAndamento && simuladoEmAndamento.startedAt === startedAt) {
                        simuladoEmAndamento.attemptId = created.id;
                        salvarSimuladoEmAndamentoLocal(simuladoEmAndamento);
                    }
                } catch (e) {
                    console.warn('Não foi possível registrar tentativa em andamento no Supabase:', e);
                }
            }
        }

        function retomarSimuladoEmAndamento() {
            if (!simuladoEmAndamento) return;
            const restantes = calcularSegundosRestantes(simuladoEmAndamento);
            if (restantes !== null && restantes <= 0) {
                finalizarTentativaExpirada();
                return;
            }
            simuladoAtivoId = simuladoEmAndamento.simuladoId;
            simuladoAtivoNome = simuladoEmAndamento.simuladoNome || simuladoAtivoNome;
            const simCatalogo = listaSimuladosDisponiveis.find(item => item.id === simuladoAtivoId);
            if (simCatalogo) simuladoAtivoMetadata = simCatalogo;
            configSimulado = { ...simuladoEmAndamento.configSimulado };
            listaQuestoes = simuladoEmAndamento.questoes || [];
            respostasUsuario = Array.isArray(simuladoEmAndamento.respostas) ? simuladoEmAndamento.respostas : [];
            const indice = Math.max(0, Math.min(listaQuestoes.length - 1, Number(simuladoEmAndamento.questaoAtualIndex) || 0));

            fecharModal('modal-config-simulado');
            document.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));
            document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
            document.getElementById('simulados')?.classList.add('active');
            document.querySelectorAll('.nav-btn[data-section="simulados"]').forEach(b => b.classList.add('active'));
            document.querySelectorAll('.view-simulado').forEach(v => v.classList.remove('active'));
            document.getElementById('sim-view-prova')?.classList.add('active');

            mostrarQuestaoProva(indice);
            garantirTickerSimuladoEmAndamento();
            mostrarNotificacaoAtalhosTeclado();
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }

        async function verificarOuRetomarSimuladoEmAndamento(idClicado) {
            if (!simuladoEmAndamento) return 'livre';
            const restantes = calcularSegundosRestantes(simuladoEmAndamento);
            if (restantes !== null && restantes <= 0) {
                await finalizarTentativaExpirada();
                return 'livre';
            }
            if (idClicado && simuladoEmAndamento.simuladoId === idClicado) {
                retomarSimuladoEmAndamento();
                return 'retomado';
            }
            const nomeAtivo = simuladoEmAndamento.simuladoNome || 'outro simulado';
            mostrarToast(
                'warning',
                `Você já tem “${nomeAtivo}” em andamento. Finalize ou desista dele antes de iniciar outro.`,
                {
                    title: 'Simulado em andamento',
                    duration: 7000,
                    action: {
                        label: 'Continuar simulado',
                        onClick: () => retomarSimuladoEmAndamento(),
                    },
                }
            );
            return 'bloqueado';
        }

        function aplicarEstadoEmAndamentoNoCard(button, infoContainer, simId, nomeSim) {
            const ativo = Boolean(simuladoEmAndamento && simuladoEmAndamento.simuladoId === simId);
            button.classList.toggle('is-in-progress', ativo);
            const existente = infoContainer.querySelector('.simulado-status-badge');
            if (existente) existente.remove();
            if (!ativo) return false;
            const badge = document.createElement('span');
            badge.className = 'simulado-status-badge';
            badge.dataset.emAndamentoBadge = simId;
            badge.textContent = textoBadgeEmAndamento(simuladoEmAndamento);
            infoContainer.appendChild(badge);
            button.setAttribute('aria-label', `Continuar simulado em andamento: ${nomeSim}`);
            return true;
        }

        if (!window.__portalSimuladoSyncListenersBound) {
            window.__portalSimuladoSyncListenersBound = true;
            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState === 'hidden' && simuladoEmAndamento) {
                    agendarSyncSimuladoEmAndamento({ imediato: true });
                } else if (document.visibilityState === 'visible' && simuladoEmAndamento) {
                    atualizarVisoresSimuladoEmAndamento();
                }
            });
            window.addEventListener('pagehide', () => {
                if (simuladoEmAndamento) {
                    agendarSyncSimuladoEmAndamento({ imediato: true });
                }
            });
        }

        async function carregarSimuladosDoFirebase() {
            try {
                const snap = await db.collection("simulados_info").get();
                if (!snap.empty) {
                    // Mostra apenas os simulados que não estão ocultos pelo Admin
                    listaSimuladosDisponiveis = snap.docs
                        .map(doc => ({ id: doc.id, ...doc.data() }))
                        .filter(sim => sim.ativo !== false);
                } else {
                    listaSimuladosDisponiveis = [];
                }
                renderizarListaSimulados();
                renderizarSimuladosSalvosNoLobby();
                if (slugSimuladoPendente) {
                    const slugParaAbrir = slugSimuladoPendente;
                    slugSimuladoPendente = null;
                    abrirDetalheSimuladoPorSlug(slugParaAbrir, { updateHistory: false });
                }
            } catch (e) {
                console.error("Erro ao carregar simulados do banco:", e);
            }
        }

        function extrairAreaAssunto(nomeOriginal) {
            let partes = (nomeOriginal || "Simulado").split(/[:\-]/);
            let area = partes[0].trim();
            let assunto = partes.length > 1 ? partes.slice(1).join('-').trim() : "";
            let areaLimpa = area.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, '');
            return { area, assunto, areaLimpa };
        }

        function abrirCatalogoSimulados() {
            document.querySelectorAll('.view-simulado').forEach(v => v.classList.remove('active'));
            document.getElementById('sim-view-catalogo').classList.add('active');
            renderizarListaSimulados();
        }

        function voltarParaLobbySimulado() {
            document.querySelectorAll('.view-simulado').forEach(v => v.classList.remove('active'));
            document.getElementById('sim-view-lobby').classList.add('active');
            atualizarIndicadorCotaSimulados();
            renderizarSimuladosSalvosNoLobby();
        }

        function abrirTelaHistorico() {
            document.querySelectorAll('.view-simulado').forEach(v => v.classList.remove('active'));
            document.getElementById('sim-view-historico').classList.add('active');
            carregarHistoricoDoFirestore();
        }

        function renderizarListaSimulados() {
            const container = document.getElementById('grid-catalogo-simulados');
            if (!container) return;

            const termo = (document.getElementById('input-busca-catalogo-simulado').value || "").toLowerCase();
            renderizarTagsCatalogo('catalog-tags-simulados', listaSimuladosDisponiveis.flatMap(sim => tagsCatalogo(sim, extrairAreaAssunto(sim.nome).area)), filtroSimuladoAtivo, tag => { filtroSimuladoAtivo = tag; renderizarListaSimulados(); });
            const filtrados = listaSimuladosDisponiveis.filter(sim => (!filtroSimuladoAtivo || tagsCatalogo(sim, extrairAreaAssunto(sim.nome).area).includes(filtroSimuladoAtivo)) && textoCatalogo([sim.nome, ...tagsCatalogo(sim, '')].join(' ')).includes(textoCatalogo(termo)));
            
            container.replaceChildren(...filtrados.map(sim => {
                const info = extrairAreaAssunto(sim.nome);
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'catalog-card-simulado';
                if (sim.corCard) button.style.setProperty('--simulado-cor', sim.corCard);
                const label = document.createElement('span');
                label.className = 'info';
                const titulo = document.createElement('strong');
                const descricao = document.createElement('span');
                titulo.textContent = sim.tituloVisivel || info.area;
                descricao.textContent = sim.descricaoVisivel || info.assunto;
                label.append(titulo, descricao);
                const emAndamento = aplicarEstadoEmAndamentoNoCard(button, label, sim.id, sim.nome);
                button.append(label);
                if (sim.capaUrl) {
                    const capa = new Image();
                    capa.alt = '';
                    capa.src = sim.capaUrl;
                    capa.onerror = () => capa.remove();
                    button.append(capa);
                }
                button.onclick = () => {
                    if (emAndamento) {
                        retomarSimuladoEmAndamento();
                        return;
                    }
                    abrirDetalheSimulado(sim);
                };
                return button;
            }));
            if (!filtrados.length) container.innerHTML = '<p class="catalog-empty">Nenhum simulado encontrado para esta busca.</p>';
        }

        let simuladoDetalhe = null;
        let slugSimuladoPendente = null;
        let estadoQuestaoTesteDetalhe = null;
        const seoPadraoInicial = {
            title: document.title,
            description: document.querySelector('meta[name="description"]')?.getAttribute('content') || '',
            ogTitle: document.querySelector('meta[property="og:title"]')?.getAttribute('content') || '',
            ogDescription: document.querySelector('meta[property="og:description"]')?.getAttribute('content') || '',
            canonical: document.querySelector('link[rel="canonical"]')?.getAttribute('href') || window.location.origin + '/',
        };

        function definirMetaTag(seletor, atributo, nome, conteudo) {
            let el = document.querySelector(seletor);
            if (!el) {
                el = document.createElement('meta');
                el.setAttribute(atributo, nome);
                document.head.appendChild(el);
            }
            el.setAttribute('content', conteudo);
        }

        function definirCanonical(href) {
            let link = document.querySelector('link[rel="canonical"]');
            if (!link) {
                link = document.createElement('link');
                link.setAttribute('rel', 'canonical');
                document.head.appendChild(link);
            }
            link.setAttribute('href', href);
        }

        function atualizarSeoSimulado(sim) {
            if (!sim) return;
            const pagina = sim.pagina || {};
            const tituloBase = sim.tituloVisivel || sim.nome || 'Simulado';
            const descCurta = sim.descricaoVisivel || '';
            const tituloSeo = descCurta ? `${tituloBase} — ${descCurta} | Matéria` : `${tituloBase} | Matéria`;
            const paragrafoIntro = String(pagina.texto_apresentacao || '').split(/\r?\n/).map(p => p.trim()).find(Boolean);
            const descSeo = (paragrafoIntro || `Pratique com o ${tituloBase}${descCurta ? ` (${descCurta})` : ''} online na Matéria, com gabarito comentado e questão de teste interativa.`).slice(0, 160);
            const urlCanonica = new URL(window.portalRouteUrl ? window.portalRouteUrl(`/simulado/${sim.id}`) : `/simulado/${encodeURIComponent(sim.id)}`, window.location.origin).href;

            document.title = tituloSeo;
            definirMetaTag('meta[name="description"]', 'name', 'description', descSeo);
            definirMetaTag('meta[property="og:title"]', 'property', 'og:title', tituloSeo);
            definirMetaTag('meta[property="og:description"]', 'property', 'og:description', descSeo);
            definirMetaTag('meta[property="og:url"]', 'property', 'og:url', urlCanonica);
            definirMetaTag('meta[property="og:type"]', 'property', 'og:type', 'website');
            if (sim.capaUrl) {
                definirMetaTag('meta[property="og:image"]', 'property', 'og:image', new URL(sim.capaUrl, window.location.origin).href);
            }
            definirCanonical(urlCanonica);

            let jsonLd = document.getElementById('seo-jsonld-simulado');
            if (!jsonLd) {
                jsonLd = document.createElement('script');
                jsonLd.id = 'seo-jsonld-simulado';
                jsonLd.type = 'application/ld+json';
                document.head.appendChild(jsonLd);
            }
            jsonLd.textContent = JSON.stringify({
                '@context': 'https://schema.org',
                '@type': 'Course',
                name: descCurta ? `${tituloBase} — ${descCurta}` : tituloBase,
                description: descSeo,
                url: urlCanonica,
                ...(sim.capaUrl ? { image: new URL(sim.capaUrl, window.location.origin).href } : {}),
                provider: {
                    '@type': 'Organization',
                    name: 'Matéria',
                    url: window.location.origin,
                },
            });
        }

        function restaurarSeoPadrao() {
            definirMetaTag('meta[name="description"]', 'name', 'description', seoPadraoInicial.description);
            definirMetaTag('meta[property="og:title"]', 'property', 'og:title', seoPadraoInicial.ogTitle);
            definirMetaTag('meta[property="og:description"]', 'property', 'og:description', seoPadraoInicial.ogDescription);
            definirCanonical(seoPadraoInicial.canonical);
            document.getElementById('seo-jsonld-simulado')?.remove();
        }
        window.restaurarSeoPadrao = restaurarSeoPadrao;

        function formatarHorasSimulado(minutos) {
            const total = Number(minutos) || 60;
            const horas = total / 60;
            return Number.isInteger(horas) ? String(horas) : horas.toFixed(1).replace('.', ',');
        }

        function embaralharDeterministico(itens, sementeTexto) {
            const lista = [...itens];
            let seed = 2166136261;
            const texto = String(sementeTexto || 'materia');
            for (let i = 0; i < texto.length; i++) {
                seed ^= texto.charCodeAt(i);
                seed = Math.imul(seed, 16777619);
            }
            for (let i = lista.length - 1; i > 0; i--) {
                seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
                const j = seed % (i + 1);
                [lista[i], lista[j]] = [lista[j], lista[i]];
            }
            return lista;
        }

        function desenharQuestaoTesteDetalhe() {
            const container = document.getElementById('sim-detalhe-teste-alternativas');
            const dicaEl = document.getElementById('sim-detalhe-teste-dica');
            const gabaritoEl = document.getElementById('sim-detalhe-teste-gabarito');
            const corretaEl = document.getElementById('sim-detalhe-teste-correta');
            const justificativaEl = document.getElementById('sim-detalhe-teste-justificativa');
            if (!container || !estadoQuestaoTesteDetalhe) return;

            const estado = estadoQuestaoTesteDetalhe;
            container.replaceChildren();
            let letraCorreta = 'A';

            estado.opcoes.forEach((alt, idx) => {
                if (alt.correta) letraCorreta = letrasAlternativas[idx] || String(idx + 1);
                const row = document.createElement('div');
                row.className = 'sim-landing-test-row';

                const letra = document.createElement('div');
                letra.className = 'sim-landing-test-letter';
                letra.textContent = `${letrasAlternativas[idx] || (idx + 1)})`;

                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'sim-landing-test-option-btn';
                btn.textContent = alt.texto;
                if (estado.respondida) {
                    btn.disabled = true;
                    if (alt.correta) btn.classList.add('is-correct');
                    else if (estado.indiceEscolhido === idx) btn.classList.add('is-incorrect');
                } else {
                    btn.onclick = () => responderQuestaoTesteDetalhe(idx);
                }

                row.append(letra, btn);
                container.appendChild(row);
            });

            if (dicaEl) dicaEl.hidden = estado.respondida;
            if (gabaritoEl) gabaritoEl.hidden = !estado.respondida;
            if (estado.respondida) {
                if (corretaEl) corretaEl.textContent = `Alternativa correta: ${letraCorreta}`;
                if (justificativaEl) justificativaEl.textContent = estado.justificativa || 'Gabarito comentado indisponível para esta questão.';
            }
        }

        function renderizarQuestaoTesteDetalhe(questaoTeste) {
            const secao = document.getElementById('sim-detalhe-teste-secao');
            const enunciadoEl = document.getElementById('sim-detalhe-teste-enunciado');
            if (!secao || !enunciadoEl) return;

            const enunciado = String(questaoTeste?.enunciado || '').trim();
            const correta = String(questaoTeste?.correta || '').trim();
            const incorretas = Array.isArray(questaoTeste?.incorretas)
                ? questaoTeste.incorretas.map(item => String(item || '').trim()).filter(Boolean)
                : [];
            if (!enunciado || !correta) {
                estadoQuestaoTesteDetalhe = null;
                secao.hidden = true;
                return;
            }

            const opcoesBase = [
                { texto: correta, correta: true },
                ...incorretas.slice(0, 4).map(texto => ({ texto, correta: false })),
            ];
            estadoQuestaoTesteDetalhe = {
                id: questaoTeste.id || enunciado.slice(0, 24),
                opcoes: embaralharDeterministico(opcoesBase, questaoTeste.id || enunciado),
                justificativa: String(questaoTeste.justificativa || '').trim(),
                respondida: false,
                indiceEscolhido: null,
            };
            enunciadoEl.textContent = enunciado;
            secao.hidden = false;
            desenharQuestaoTesteDetalhe();
        }

        function responderQuestaoTesteDetalhe(idx) {
            if (!estadoQuestaoTesteDetalhe || estadoQuestaoTesteDetalhe.respondida) return;
            estadoQuestaoTesteDetalhe.respondida = true;
            estadoQuestaoTesteDetalhe.indiceEscolhido = idx;
            desenharQuestaoTesteDetalhe();
        }

        function reiniciarQuestaoTesteDetalhe() {
            if (!estadoQuestaoTesteDetalhe) return;
            estadoQuestaoTesteDetalhe.respondida = false;
            estadoQuestaoTesteDetalhe.indiceEscolhido = null;
            desenharQuestaoTesteDetalhe();
        }

        function abrirDetalheSimulado(sim, { updateHistory = true } = {}) {
            if (!sim) return;
            simuladoDetalhe = sim;
            const pagina = sim.pagina || {};

            document.querySelectorAll('.tab-content').forEach(tab => tab.classList.remove('active'));
            document.getElementById('simulados')?.classList.add('active');
            document.querySelectorAll('.nav-btn').forEach(btn => {
                btn.classList.toggle('active', btn.dataset.section === 'simulados');
            });
            document.querySelectorAll('.view-simulado').forEach(view => view.classList.remove('active'));
            document.getElementById('sim-view-detalhe')?.classList.add('active');

            const tituloEl = document.getElementById('sim-detalhe-titulo');
            const descEl = document.getElementById('sim-detalhe-descricao');
            if (tituloEl) tituloEl.textContent = sim.tituloVisivel || sim.nome || 'Simulado';
            if (descEl) {
                descEl.textContent = sim.descricaoVisivel || '';
                descEl.hidden = !sim.descricaoVisivel;
            }

            const capa = document.getElementById('sim-detalhe-capa');
            if (capa) {
                capa.hidden = !sim.capaUrl;
                capa.alt = sim.tituloVisivel || sim.nome || '';
                if (sim.capaUrl) capa.src = sim.capaUrl;
                else capa.removeAttribute('src');
            }

            const introEl = document.getElementById('sim-detalhe-apresentacao');
            if (introEl) {
                introEl.replaceChildren();
                const textoIntro = String(pagina.texto_apresentacao || '').trim();
                const paragrafos = textoIntro
                    ? textoIntro.split(/\r?\n\s*\r?\n|\r?\n/).map(p => p.trim()).filter(Boolean)
                    : [];
                if (paragrafos.length) {
                    paragrafos.forEach(texto => {
                        const p = document.createElement('p');
                        p.textContent = texto;
                        introEl.appendChild(p);
                    });
                } else {
                    const p = document.createElement('p');
                    p.textContent = `Pratique com o ${sim.tituloVisivel || sim.nome} com questões organizadas para testar seus conhecimentos, conferir o gabarito e identificar os assuntos que precisam de mais atenção.`;
                    introEl.appendChild(p);
                }
            }

            const blocosFiltro = Array.isArray(sim.filtros?.bloco)
                ? sim.filtros.bloco.length
                : (sim.filtros?.bloco ? 1 : 0);
            const totalQuestoesTexto = String(pagina.total_questoes_destaque || '').trim() || String(sim.questoes_banca || 0);
            const blocosTexto = String(pagina.stat_blocos || '').trim() || String(blocosFiltro || 1);
            const questoesProvaTexto = String(pagina.stat_questoes_prova || '').trim() || String(blocosFiltro ? blocosFiltro * 20 : (sim.questoes_banca || 20));
            const horasProvaTexto = String(pagina.stat_horas_prova || '').trim() || formatarHorasSimulado(sim.tempo_banca);

            const totalEl = document.getElementById('sim-detalhe-total-questoes');
            const blocosEl = document.getElementById('sim-detalhe-stat-blocos');
            const qtdProvaEl = document.getElementById('sim-detalhe-stat-questoes');
            const horasEl = document.getElementById('sim-detalhe-stat-horas');
            if (totalEl) totalEl.textContent = totalQuestoesTexto;
            if (blocosEl) blocosEl.textContent = blocosTexto;
            if (qtdProvaEl) qtdProvaEl.textContent = questoesProvaTexto;
            if (horasEl) horasEl.textContent = horasProvaTexto;

            const topicosSecao = document.getElementById('sim-detalhe-topicos-secao');
            const topicosLista = document.getElementById('sim-detalhe-topicos');
            const topicos = Array.isArray(pagina.topicos_estudo) ? pagina.topicos_estudo : [];
            if (topicosSecao && topicosLista) {
                topicosLista.replaceChildren();
                const validos = topicos.filter(item =>
                    typeof item === 'string'
                        ? item.trim()
                        : (String(item?.sigla || '').trim() || String(item?.descricao || '').trim())
                );
                topicosSecao.hidden = !validos.length;
                validos.forEach(item => {
                    const li = document.createElement('li');
                    if (typeof item === 'string') {
                        const idx = item.indexOf(':');
                        if (idx > 0 && idx <= 24) {
                            const code = document.createElement('strong');
                            code.className = 'sim-topic-code';
                            code.textContent = item.slice(0, idx).trim();
                            li.append(code, `: ${item.slice(idx + 1).trim()}`);
                        } else {
                            li.textContent = item.trim();
                        }
                    } else {
                        const sigla = String(item.sigla || '').trim();
                        const desc = String(item.descricao || '').trim();
                        if (sigla) {
                            const code = document.createElement('strong');
                            code.className = 'sim-topic-code';
                            code.textContent = sigla;
                            li.append(code, desc ? `: ${desc}` : '');
                        } else {
                            li.textContent = desc;
                        }
                    }
                    topicosLista.appendChild(li);
                });
            }

            renderizarQuestaoTesteDetalhe(pagina.questao_teste);

            const depSecao = document.getElementById('sim-detalhe-depoimentos-secao');
            const depGrid = document.getElementById('sim-detalhe-depoimentos-grid');
            const depoimentos = (Array.isArray(pagina.depoimentos) ? pagina.depoimentos : [])
                .filter(dep => dep && (String(dep.nome || '').trim() || String(dep.texto || '').trim()))
                .slice(0, 3);
            if (depSecao && depGrid) {
                depGrid.replaceChildren();
                depSecao.hidden = !depoimentos.length;
                depoimentos.forEach(dep => {
                    const card = document.createElement('article');
                    card.className = 'sim-landing-testimonial-card';

                    const top = document.createElement('div');
                    top.className = 'sim-landing-testimonial-top';
                    const nome = document.createElement('strong');
                    nome.className = 'sim-landing-testimonial-name';
                    nome.textContent = dep.nome || 'Estudante';

                    const nota = Math.min(5, Math.max(1, Number(dep.estrelas) || 5));
                    const stars = document.createElement('span');
                    stars.className = 'sim-landing-testimonial-stars';
                    stars.setAttribute('aria-label', `${nota} de 5 estrelas`);
                    for (let i = 1; i <= 5; i++) {
                        const s = document.createElement('span');
                        s.textContent = '★';
                        if (i > nota) s.className = 'is-empty';
                        stars.appendChild(s);
                    }
                    top.append(nome, stars);

                    const texto = document.createElement('p');
                    texto.className = 'sim-landing-testimonial-text';
                    texto.textContent = dep.texto || '';

                    card.append(top, texto);
                    depGrid.appendChild(card);
                });
            }

            atualizarModalPremium();
            atualizarSeoSimulado(sim);

            if (updateHistory && window.portalRouteUrl) {
                const dest = window.portalRouteUrl(`/simulado/${sim.id}`);
                if (window.location.pathname + window.location.search + window.location.hash !== dest) {
                    window.history.pushState({ separador: 'simulados', simuladoSlug: sim.id }, '', dest);
                }
            }
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }

        async function abrirDetalheSimuladoPorSlug(slug, { updateHistory = false } = {}) {
            const cleanSlug = decodeURIComponent(String(slug || '').trim());
            if (!cleanSlug) return;
            const emCache = listaSimuladosDisponiveis.find(s => s.id === cleanSlug || s.uuid === cleanSlug);
            if (emCache) {
                abrirDetalheSimulado(emCache, { updateHistory });
                return;
            }
            slugSimuladoPendente = cleanSlug;
            try {
                const doc = await db.collection('simulados_info').doc(cleanSlug).get();
                if (doc.exists) {
                    const dados = { id: doc.id, ...doc.data() };
                    if (dados.ativo !== false) {
                        slugSimuladoPendente = null;
                        abrirDetalheSimulado(dados, { updateHistory });
                        return;
                    }
                }
                if (listaSimuladosDisponiveis.length > 0) {
                    slugSimuladoPendente = null;
                    mostrarToast('warning', 'Este simulado não foi encontrado ou não está publicado.', { title: 'Simulado indisponível' });
                    abrirCatalogoSimulados();
                }
            } catch (e) {
                console.error('Erro ao carregar simulado pelo slug:', e);
            }
        }
        window.abrirDetalheSimuladoPorSlug = abrirDetalheSimuladoPorSlug;

        function voltarDoDetalheParaCatalogo() {
            restaurarSeoPadrao();
            if (window.portalRouteUrl) {
                const baseSimulados = window.portalRouteUrl('/simulados');
                if (window.location.pathname.includes('/simulado/')) {
                    window.history.pushState({ separador: 'simulados' }, '', baseSimulados);
                }
            }
            abrirCatalogoSimulados();
        }

        function criarEntradaSimuladoSalvo(sim) {
            const info = extrairAreaAssunto(sim.nome);
            return {
                nome: sim.nome,
                id: sim.id,
                area: sim.tituloVisivel || info.area,
                assunto: sim.descricaoVisivel || info.assunto,
                areaLimpa: info.areaLimpa,
            };
        }

        function obterConjuntoSimuladosMesmaTag(sim, listaJaSalvos = []) {
            const tagsDoSimulado = (Array.isArray(sim?.tags) ? sim.tags : String(sim?.tags || '').split(','))
                .map(t => String(t || '').trim())
                .filter(Boolean);
            if (!tagsDoSimulado.length) return null;

            const idsJaSalvos = new Set((listaJaSalvos || []).map(item => item.id));
            idsJaSalvos.add(sim.id);

            let melhorConjunto = null;
            for (const tag of tagsDoSimulado) {
                const tagNorm = textoCatalogo(tag);
                if (!tagNorm) continue;
                const doMesmoConjunto = listaSimuladosDisponiveis.filter(item => {
                    const tagsItem = (Array.isArray(item.tags) ? item.tags : String(item.tags || '').split(','))
                        .map(t => textoCatalogo(t))
                        .filter(Boolean);
                    return tagsItem.includes(tagNorm);
                });
                const faltantes = doMesmoConjunto.filter(item => !idsJaSalvos.has(item.id));
                if (faltantes.length > 0 && (!melhorConjunto || doMesmoConjunto.length > melhorConjunto.todos.length)) {
                    melhorConjunto = {
                        tag,
                        todos: doMesmoConjunto,
                        faltantes,
                    };
                }
            }
            return melhorConjunto;
        }

        function iniciarSimuladoDoDetalhe() {
            if (!simuladoDetalhe) return;
            const sim = simuladoDetalhe;
            const aviso = document.getElementById('aviso-acao-pendente');
            if (!usuarioAtual && aviso) {
                aviso.textContent = `Entre na sua conta para iniciar "${sim.tituloVisivel || sim.nome}" e salvar seu desempenho.`;
            }
            exigirLoginPrimeiro(async () => {
                if (aviso) aviso.textContent = 'Entre para sincronizar simulados, cupons e sua biblioteca.';
                if (!listaSimuladosDisponiveis.length) {
                    await carregarSimuladosDoFirebase();
                }

                const simAtual = listaSimuladosDisponiveis.find(
                    item => item.id === sim.id || (sim.uuid && item.uuid === sim.uuid)
                ) || sim;
                const listaAntes = perfilFirestore.simuladosAdicionados || [];
                const conjunto = obterConjuntoSimuladosMesmaTag(simAtual, listaAntes);
                let adicionarTodosDoConjunto = false;

                if (conjunto && conjunto.faltantes.length > 0) {
                    const qtdFaltantes = conjunto.faltantes.length;
                    const totalConjunto = conjunto.todos.length;
                    adicionarTodosDoConjunto = await confirmarAcao({
                        title: `Adicionar também todos os simulados do conjunto “${conjunto.tag}” em Meus simulados?`,
                        message: `Encontramos mais ${qtdFaltantes} ${qtdFaltantes === 1 ? 'simulado' : 'simulados'} com a tag ${conjunto.tag} (${totalConjunto} no total). Deseja adicionar todos ao seu painel?`,
                        confirmLabel: 'Sim, adicionar todos',
                        cancelLabel: 'Apenas este',
                    });
                }

                const listaAtual = perfilFirestore.simuladosAdicionados || [];
                const paraAdicionar = adicionarTodosDoConjunto && conjunto
                    ? [simAtual, ...conjunto.faltantes].sort((a, b) =>
                        String(a.nome || '').localeCompare(String(b.nome || ''), 'pt-BR', { numeric: true })
                    )
                    : [simAtual];

                const idsExistentes = new Set(listaAtual.map(s => s.id));
                const novasEntradas = paraAdicionar
                    .filter(item => item && !idsExistentes.has(item.id))
                    .map(criarEntradaSimuladoSalvo);

                if (novasEntradas.length > 0) {
                    try {
                        const simuladosAdicionados = [...listaAtual, ...novasEntradas];
                        await db.collection('usuarios').doc(usuarioAtual.uid).set({ simuladosAdicionados }, { merge: true });
                        perfilFirestore.simuladosAdicionados = simuladosAdicionados;
                        if (adicionarTodosDoConjunto) {
                            filtroSimuladoSalvoAtivo = '';
                            const buscaSalvos = document.getElementById('input-busca-simulados-salvos');
                            if (buscaSalvos) buscaSalvos.value = '';
                        }
                        renderizarSimuladosSalvosNoLobby();
                        if (adicionarTodosDoConjunto && conjunto) {
                            mostrarToast(
                                'success',
                                `Todos os ${conjunto.todos.length} simulados do conjunto “${conjunto.tag}” foram adicionados em Meus simulados.`,
                                { title: 'Conjunto adicionado' }
                            );
                        }
                    } catch (error) {
                        console.error('Erro ao adicionar simulado automaticamente:', error);
                        mostrarToast(
                            'error',
                            error?.message || 'Não foi possível salvar os simulados em Meus simulados. Tente novamente.',
                            { title: 'Erro ao salvar simulados' }
                        );
                    }
                }
                fluxoClicarSimuladoParaConfigurar(simAtual.nome, simAtual.id);
            });
        }

        function adicionarSimuladoDoDetalhe() {
            iniciarSimuladoDoDetalhe();
        }

        function pedirAdicionarSimulado(nome, id) {
            exigirLoginPrimeiro(() => {
                const info = extrairAreaAssunto(nome);
                simuladoPendente = { nome, id, area: info.area, assunto: info.assunto, areaLimpa: info.areaLimpa };
                document.getElementById('texto-confirma-add').innerText = `Adicionar simulado de\n${info.area}: ${info.assunto}?`;
                abrirModal('modal-confirm-add');
            });
        }

        let adicionandoSimulado = false;
        async function confirmarAddSimulado() {
            if (adicionandoSimulado || !simuladoPendente || !usuarioAtual) return;
            const simulado = simuladoPendente;
            const uid = usuarioAtual.uid;
            const listaAtual = perfilFirestore.simuladosAdicionados || [];
            adicionandoSimulado = true;
            try {
                if (!listaAtual.some(s => s.id === simulado.id)) {
                    const simuladosAdicionados = [...listaAtual, simulado];
                    await db.collection('usuarios').doc(uid).set({ simuladosAdicionados }, { merge: true });
                    if (usuarioAtual?.uid !== uid) return;
                    perfilFirestore.simuladosAdicionados = simuladosAdicionados;
                    mostrarToast('success', `O simulado “${simulado.nome}” foi adicionado ao seu painel.`, { title: 'Simulado adicionado' });
                } else {
                    mostrarToast('info', 'Este simulado já está disponível no seu painel.', { title: 'Simulado já adicionado' });
                }
                fecharModal('modal-confirm-add');
                voltarParaLobbySimulado();
            } catch (error) {
                mostrarToast('error', error.message, { title: 'Erro ao adicionar simulado' });
            } finally {
                adicionandoSimulado = false;
            }
        }

        let filtroSimuladoSalvoAtivo = '';
        function renderizarSimuladosSalvosNoLobby() {
            const container = document.getElementById('container-simulado-criado');
            if (!container) return;

            const todos = perfilFirestore.simuladosAdicionados || [];
            const tagsDoSalvo = sim => tagsCatalogo(listaSimuladosDisponiveis.find(item => item.id === sim.id) || {}, sim.area || extrairAreaAssunto(sim.nome).area);
            renderizarTagsCatalogo('catalog-tags-salvos', todos.flatMap(tagsDoSalvo), filtroSimuladoSalvoAtivo, tag => { filtroSimuladoSalvoAtivo = tag; renderizarSimuladosSalvosNoLobby(); });
            const termo = textoCatalogo(document.getElementById('input-busca-simulados-salvos')?.value);
            const salvos = todos.filter(sim => (!filtroSimuladoSalvoAtivo || tagsDoSalvo(sim).includes(filtroSimuladoSalvoAtivo)) && textoCatalogo([sim.nome, sim.area, sim.assunto, ...tagsDoSalvo(sim)].join(' ')).includes(termo));
            if (salvos.length === 0) {
                container.innerHTML = '<p class="catalog-empty">' + (todos.length ? 'Nenhum simulado encontrado para esta busca.' : 'Você ainda não adicionou simulados. Clique em Novo simulado + para escolher.') + '</p>';
                return;
            }

            container.innerHTML = salvos.map(() => {
                return `
                <div class="catalog-saved-item">
                    <button type="button" class="catalog-card-simulado" aria-label="Iniciar simulado">
                        <img alt="">
                        <span class="info"><strong></strong><span></span></span>
                    </button>
                    <button type="button" class="btn-excluir-lateral" title="Excluir" aria-label="Remover simulado">
                        <svg viewBox="0 0 24 24"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>
                    </button>
                </div>`;
            }).join('');
            container.querySelectorAll('.catalog-card-simulado').forEach((button, index) => {
                const sim = salvos[index];
                const detalheSim = listaSimuladosDisponiveis.find(item => item.id === sim.id);
                if (detalheSim?.corCard) button.style.setProperty('--simulado-cor', detalheSim.corCard);
                const imagem = button.querySelector('img');
                const capa = detalheSim?.capaUrl;
                if (capa) {
                    imagem.onerror = () => imagem.remove();
                    imagem.src = capa;
                } else imagem.remove();
                button.querySelector('strong').textContent = sim.area;
                button.querySelector('.info span').textContent = sim.assunto;
                button.setAttribute('aria-label', `Iniciar simulado: ${sim.nome}`);
                aplicarEstadoEmAndamentoNoCard(button, button.querySelector('.info'), sim.id, sim.nome);
                button.onclick = () => fluxoClicarSimuladoParaConfigurar(sim.nome, sim.id);
            });
            container.querySelectorAll('.btn-excluir-lateral').forEach((button, index) => {
                const sim = salvos[index];
                button.onclick = event => pedirRemoverSimulado(event, sim.id, sim.area, sim.assunto);
            });
        }

        function pedirRemoverSimulado(event, idSimulado, area, assunto) {
            event.stopPropagation();
            if (simuladoEmAndamento && simuladoEmAndamento.simuladoId === idSimulado) {
                mostrarToast(
                    'warning',
                    'Este simulado está em andamento. Finalize ou desista dele antes de removê-lo do painel.',
                    {
                        title: 'Simulado em andamento',
                        action: {
                            label: 'Continuar simulado',
                            onClick: () => retomarSimuladoEmAndamento(),
                        },
                    }
                );
                return;
            }
            idSimuladoParaRemover = idSimulado;
            document.getElementById('texto-confirma-remove').innerText = `Remover simulado de\n${area}: ${assunto}?`;
            abrirModal('modal-confirm-remove');
        }

        async function confirmarRemoveSimulado() {
            if (!idSimuladoParaRemover || !usuarioAtual) return;
            const novaLista = (perfilFirestore.simuladosAdicionados || []).filter(s => s.id !== idSimuladoParaRemover);
            try {
                await db.collection('usuarios').doc(usuarioAtual.uid).set({ simuladosAdicionados: novaLista }, { merge: true });
                perfilFirestore.simuladosAdicionados = novaLista;
                idSimuladoParaRemover = null;
                fecharModal('modal-confirm-remove');
                renderizarSimuladosSalvosNoLobby();
                mostrarToast('success', 'O simulado foi removido do seu painel.', { title: 'Simulado removido' });
            } catch (error) {
                mostrarToast('error', 'Não foi possível remover o simulado. Tente novamente.', { title: 'Erro ao remover simulado' });
                console.error('Erro ao remover simulado:', error);
            }
        }

        function aplicarEstadoBotaoModalModo(botao, bloqueado, labelBloqueado) {
            if (!botao) return;
            botao.classList.toggle('btn-premium-lock-cta', bloqueado);
            if (bloqueado) {
                botao.replaceChildren();
                const img = document.createElement('img');
                img.src = urlIconeCadeado();
                img.alt = 'Recurso Premium';
                img.className = 'icone-cadeado-btn';
                botao.appendChild(img);
                botao.setAttribute('aria-label', labelBloqueado);
            } else {
                botao.textContent = 'INICIAR';
                botao.removeAttribute('aria-label');
            }
        }

        function usuarioTemAcessoIlimitadoSimulados() {
            return usuarioEhPremium() || ['admin', 'super_admin'].includes(perfilFirestore.tipoUsuario);
        }

        async function sincronizarCotaSimuladosDoServidor() {
            if (!usuarioAtual || !window.materiaPayments?.simuladoQuota) return;
            try {
                const cotaServidor = await window.materiaPayments.simuladoQuota();
                if (cotaServidor) {
                    perfilFirestore.cotaSimulados = {
                        disponiveis: cotaServidor.disponiveis,
                        ultimaRenovacaoMs: cotaServidor.ultimaRenovacaoMs,
                    };
                    atualizarIndicadorCotaSimulados();
                }
            } catch (_) { /* mantém cota local se RPC ainda não estiver disponível */ }
        }

        function fluxoClicarSimuladoParaConfigurar(nomeClicado, idClicado) {
            if (nomeClicado) simuladoAtivoNome = nomeClicado;
            if (idClicado) simuladoAtivoId = idClicado;

            exigirLoginPrimeiro(async () => {
                const statusAndamento = await verificarOuRetomarSimuladoEmAndamento(simuladoAtivoId);
                if (statusAndamento !== 'livre') return;
                if (novosSimuladosBloqueadosPorManutencao()) {
                    avisarBloqueioManutencaoSimulado();
                    return;
                }

                document.getElementById('titulo-config-modal').innerText = simuladoAtivoNome;
                
                try {
                    let doc = await db.collection("simulados_info").doc(simuladoAtivoId).get();
                    if (doc.exists) {
                        simuladoAtivoMetadata = doc.data();
                    } else {
                        simuladoAtivoMetadata = { questoes_banca: 20, tempo_banca: 60, incluirModoPersonalizado: true, textoModoProva: '' };
                    }
                } catch (e) {
                    simuladoAtivoMetadata = { questoes_banca: 20, tempo_banca: 60, incluirModoPersonalizado: true, textoModoProva: '' };
                }

                if (!simuladoAtivoMetadata.uuid) {
                    mostrarToast('error', 'Simulado indisponível.', { title: 'Acesso ao simulado' });
                    return;
                }

                await sincronizarCotaSimuladosDoServidor();

                const tempoProvaEl = document.getElementById('txt-banca-tempo');
                if (tempoProvaEl) tempoProvaEl.innerHTML = `Tempo de <strong>${simuladoAtivoMetadata.tempo_banca || 60} min</strong>`;

                const textoCustomizado = String(simuladoAtivoMetadata.textoModoProva || '').trim();
                const textoPadraoEl = document.getElementById('modo-prova-texto-padrao');
                const textoCustomEl = document.getElementById('modo-prova-texto-custom');
                if (textoPadraoEl && textoCustomEl) {
                    textoCustomEl.textContent = textoCustomizado;
                    textoCustomEl.hidden = !textoCustomizado;
                    textoPadraoEl.hidden = Boolean(textoCustomizado);
                }

                const incluirPersonalizado = simuladoAtivoMetadata.incluirModoPersonalizado !== false;
                const gridModos = document.getElementById('grid-modos-simulado');
                const cardPersonalizado = document.getElementById('card-modo-personalizado');
                if (cardPersonalizado) cardPersonalizado.hidden = !incluirPersonalizado;
                if (gridModos) gridModos.classList.toggle('modo-unico', !incluirPersonalizado);

                const isPremium = usuarioEhPremium();
                const acessoIlimitado = usuarioTemAcessoIlimitadoSimulados();
                const cotaAtual = obterCotaSimuladosAtual({ persistirSeRenovou: true });
                const semCota = !acessoIlimitado && cotaAtual.disponiveis <= 0;
                aplicarEstadoBotaoModalModo(
                    document.getElementById('btn-iniciar-prova'),
                    semCota,
                    'Limite de simulados gratuitos atingido. Recurso ilimitado para assinantes Matéria Premium.'
                );
                aplicarEstadoBotaoModalModo(
                    document.getElementById('btn-iniciar-personalizado'),
                    !isPremium,
                    'Modo Simulado Personalizado exclusivo para assinantes Matéria Premium.'
                );

                const conteudoProva = document.querySelector('#modal-config-simulado .modo-prova-conteudo');
                if (conteudoProva) conteudoProva.scrollTop = 0;

                abrirModal('modal-config-simulado');
            });
        }

        function blocoDaQuestao(questao) {
            return String(questao.bloco ?? questao.metadata?.bloco ?? '').trim();
        }

        function sortearQuestoes(questoes, limite) {
            const sorteadas = [...questoes];
            const total = Math.min(limite, sorteadas.length);
            for (let i = 0; i < total; i++) {
                const j = i + Math.floor(Math.random() * (sorteadas.length - i));
                [sorteadas[i], sorteadas[j]] = [sorteadas[j], sorteadas[i]];
            }
            return sorteadas.slice(0, total);
        }

        function selecionarQuestoesDaProva(questoes, quantidade) {
            const blocos = new Map();
            for (const questao of questoes) {
                const bloco = blocoDaQuestao(questao);
                if (!bloco) continue;
                if (!blocos.has(bloco)) blocos.set(bloco, []);
                blocos.get(bloco).push(questao);
            }
            if (!blocos.size) return sortearQuestoes(questoes, quantidade);

            return [...blocos.keys()]
                .sort((a, b) => a.localeCompare(b, 'pt-BR', { numeric: true }))
                .flatMap(bloco => sortearQuestoes(blocos.get(bloco), 20));
        }

        function tituloQuestao(questao, index) {
            const bloco = blocoDaQuestao(questao);
            const titulo = `Questão ${index + 1}`;
            if (!bloco) return titulo;
            return `${titulo} · ${/^bloco\b/i.test(bloco) ? bloco : `Bloco ${bloco}`}`;
        }

        async function iniciarExecucaoSimulado(modo) {
            const statusAndamento = await verificarOuRetomarSimuladoEmAndamento(simuladoAtivoId);
            if (statusAndamento !== 'livre') return;
            if (novosSimuladosBloqueadosPorManutencao()) {
                fecharModal('modal-config-simulado');
                avisarBloqueioManutencaoSimulado();
                return;
            }
            if (modo === 'personalizado' && simuladoAtivoMetadata.incluirModoPersonalizado === false) {
                return;
            }
            if (modo === 'personalizado' && !usuarioEhPremium()) {
                avisarRecursoPremium('O Modo Simulado Personalizado é uma ferramenta exclusiva para assinantes Matéria Premium.');
                return;
            }
            if (!usuarioTemAcessoIlimitadoSimulados()) {
                const cota = obterCotaSimuladosAtual({ persistirSeRenovou: true });
                if (cota.disponiveis <= 0) {
                    avisarRecursoPremium(`Você atingiu o limite de 2 simulados do plano grátis. Renova 1 em ${formatarTempoRenovacaoCota(cota.msParaProxima)}. Assine o Matéria Premium para fazer simulados ilimitados.`);
                    return;
                }
            }
            fecharModal('modal-config-simulado');

            if (modo === 'banca' || modo === 'prova') {
                const qBanca = simuladoAtivoMetadata.questoes_banca || 20;
                const tBanca = simuladoAtivoMetadata.tempo_banca || 60;
                configSimulado = { questoes: qBanca, tempo: tBanca * 60, feedback: false, minutosOriginais: tBanca };
            } else {
                const qtd = parseInt(document.getElementById('cfg-qtd-questoes').value) || 10;
                const min = parseInt(document.getElementById('cfg-tempo-prova').value) || 0;
                const fbk = document.getElementById('cfg-gabarito-imediato').checked;
                configSimulado = { questoes: qtd, tempo: min * 60, feedback: fbk, minutosOriginais: min };
            }

            document.querySelectorAll('.view-simulado').forEach(v => v.classList.remove('active'));
            document.getElementById('sim-view-prova').classList.add('active');
            document.getElementById('titulo-questao-prova').textContent = '';
            document.getElementById('enunciado-questao-prova').innerText = "Carregando questões do simulado...";
            document.getElementById('lista-alternativas-prova').innerHTML = "";
            respostasUsuario = [];

            try {
                let todas = [];
                if (window.materiaPayments?.startSimulado) {
                    const modoServidor = modo === 'personalizado' ? 'personalizado' : 'prova';
                    const tentativa = await window.materiaPayments.startSimulado(simuladoAtivoId, modoServidor, configSimulado.questoes);
                    todas = tentativa.questions || [];
                    if (tentativa.quota && !tentativa.quota.isUnlimited) {
                        perfilFirestore.cotaSimulados = {
                            disponiveis: tentativa.quota.disponiveis,
                            ultimaRenovacaoMs: tentativa.quota.ultimaRenovacaoMs,
                        };
                        atualizarIndicadorCotaSimulados();
                    }
                } else {
                    // Fallback para ambientes de teste sem RPC start_simulado_attempt
                    let snapshot = await db.collection(simuladoAtivoId).get();
                    todas = snapshot.docs.map(doc => doc.data());

                    if (todas.length === 0) {
                        let snapGeral = await db.collection("questoes").where("simuladoId", "==", simuladoAtivoId).get();
                        todas = snapGeral.docs.map(doc => doc.data());
                    }

                    if (todas.length > 0 && !usuarioTemAcessoIlimitadoSimulados()) {
                        await consumirUmSimuladoCota();
                    }
                }

                if (todas.length === 0) {
                    mostrarToast('warning', 'Este simulado ainda não possui questões cadastradas.', { title: 'Simulado indisponível' });
                    voltarParaLobbySimulado();
                    return;
                }

                listaQuestoes = selecionarQuestoesDaProva(todas, configSimulado.questoes);
            } catch (e) {
                console.error("Erro ao carregar questões:", e);
                const msg = e?.message || 'Não foi possível carregar as questões do simulado.';
                if (/limite/i.test(msg)) {
                    avisarRecursoPremium(msg);
                    await sincronizarCotaSimuladosDoServidor();
                } else {
                    mostrarToast('error', msg, { title: 'Erro ao iniciar simulado' });
                }
                voltarParaLobbySimulado();
                return;
            }
            mostrarQuestaoProva(0);
            await registrarNovoSimuladoEmAndamento(modo);
            iniciarCronometroProva();
            mostrarNotificacaoAtalhosTeclado();
        }

        function desenharPaginacaoTopoProva() {
            const container = document.getElementById('barra-paginacao-prova');
            const scrollAnterior = container.scrollLeft;
            container.innerHTML = listaQuestoes.map((_, i) => {
                let classe = "quadrado-num";
                if (i === questaoAtualIndex) classe += " atual";
                else if (respostasUsuario[i] && respostasUsuario[i].respondida && configSimulado.feedback) {
                    classe += respostasUsuario[i].acertou ? " verde" : " vermelho";
                } else if (respostasUsuario[i] && respostasUsuario[i].respondida) {
                    classe += " cinza";
                }
                return `<button type="button" class="${classe}" aria-label="Questão ${i + 1}" ${i === questaoAtualIndex ? 'aria-current="step"' : ''} onclick="mostrarQuestaoProva(${i})">${i + 1}</button>`;
            }).join('');
            container.scrollLeft = scrollAnterior;
            const atual = container.querySelector('.atual');
            if (!atual) return;
            const limite = container.getBoundingClientRect();
            const posicao = atual.getBoundingClientRect();
            if (posicao.left < limite.left + 8) {
                container.scrollLeft += posicao.left - limite.left - 8;
            } else if (posicao.right > limite.right - 8) {
                container.scrollLeft += posicao.right - limite.right + 8;
            }
        }

        function mostrarQuestaoProva(index) {
            questaoAtualIndex = index;
            desenharPaginacaoTopoProva();

            const q = listaQuestoes[index];
            document.getElementById('titulo-questao-prova').textContent = tituloQuestao(q, index);
            document.getElementById('enunciado-questao-prova').innerText = q.Enunciado || q.enunciado || "Enunciado indisponível.";
            
            if (!respostasUsuario[index]) {
                let opcoes = [
                    { texto: q.Alternativa_Correta || q.Correta || q.correta, tipo: 'correta' },
                    { texto: q.Incorreta_1 || q.incorreta_1 || q.Incorreta1, tipo: 'incorreta' },
                    { texto: q.Incorreta_2 || q.incorreta_2 || q.Incorreta2, tipo: 'incorreta' },
                    { texto: q.Incorreta_3 || q.incorreta_3 || q.Incorreta3, tipo: 'incorreta' },
                    { texto: q.Incorreta_4 || q.incorreta_4 || q.Incorreta4, tipo: 'incorreta' }
                ].filter(alt => alt.texto && alt.texto.trim() !== "");

                opcoes.sort(() => Math.random() - 0.5);
                respostasUsuario[index] = {
                    questaoOriginal: q,
                    respondida: false,
                    acertou: false,
                    indiceEscolhido: null,
                    textoEscolhido: null,
                    ordemExibida: opcoes
                };
            }

            const estado = respostasUsuario[index];
            const containerAlts = document.getElementById('lista-alternativas-prova');
            containerAlts.replaceChildren();

            estado.ordemExibida.forEach((alt, i) => {
                let classeBtn = "btn-alternativa-borda";
                let desativado = false;

                if (estado.respondida) {
                    if (!configSimulado.feedback) {
                        if (estado.indiceEscolhido === i) classeBtn += " selecionada";
                    } else {
                        desativado = true;
                        if (alt.tipo === 'correta') classeBtn += " correta";
                        else if (estado.indiceEscolhido === i && !estado.acertou) classeBtn += " incorreta";
                    }
                }

                const linha = document.createElement('div');
                linha.className = 'item-alternativa-linha';
                const letra = document.createElement('div');
                letra.className = 'letra-fora';
                letra.textContent = `${letrasAlternativas[i]})`;
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = classeBtn;
                btn.disabled = desativado;
                btn.textContent = alt.texto;
                btn.onclick = () => assinalarAlternativa(i);
                linha.append(letra, btn);
                containerAlts.appendChild(linha);
            });

            const btnAvancar = document.getElementById('btn-avancar-questao');
            if (index + 1 === listaQuestoes.length) {
                btnAvancar.innerHTML = `Finalizar<br><span style="font-size:24px;">✔</span>`;
            } else {
                btnAvancar.innerHTML = `Próximo<br><span>▶</span>`;
            }
            if (simuladoEmAndamento && simuladoEmAndamento.simuladoId === simuladoAtivoId) {
                agendarSyncSimuladoEmAndamento();
            }
        }

        function assinalarAlternativa(idx) { 
            const estado = respostasUsuario[questaoAtualIndex]; 
            estado.respondida = true; 
            estado.indiceEscolhido = idx; 
            estado.textoEscolhido = estado.ordemExibida[idx].texto; 
            estado.acertou = (estado.ordemExibida[idx].tipo === 'correta'); 
            mostrarQuestaoProva(questaoAtualIndex); 
        }

        function navegarQuestaoAnterior() {
            if (questaoAtualIndex > 0) mostrarQuestaoProva(questaoAtualIndex - 1);
        }

        function avancarOuFinalizarSimulado() {
            if (questaoAtualIndex + 1 < listaQuestoes.length) {
                mostrarQuestaoProva(questaoAtualIndex + 1);
            } else {
                finalizarSimulado();
            }
        }

        let confirmandoFinalizacaoTeclado = false;
        async function confirmarFinalizacaoPeloTeclado() {
            if (confirmandoFinalizacaoTeclado) return;
            confirmandoFinalizacaoTeclado = true;
            try {
                const respondidas = respostasUsuario.filter(r => r && r.respondida).length;
                const total = listaQuestoes.length;
                const confirmado = await confirmarAcao({
                    title: 'Finalizar simulado?',
                    message: `Você respondeu ${respondidas} de ${total} ${total === 1 ? 'questão' : 'questões'}. Deseja encerrar a prova e ver o gabarito?`,
                    confirmLabel: 'Finalizar',
                    cancelLabel: 'Continuar revisando',
                });
                if (confirmado) finalizarSimulado();
            } finally {
                confirmandoFinalizacaoTeclado = false;
            }
        }

        if (!window.__portalProvaKeyListenerBound) {
            window.__portalProvaKeyListenerBound = true;
            document.addEventListener('keydown', (event) => {
                if (event.ctrlKey || event.metaKey || event.altKey) return;
                const abaSimuladosAtiva = document.getElementById('simulados')?.classList.contains('active');
                const viewProvaAtiva = document.getElementById('sim-view-prova')?.classList.contains('active');
                if (!abaSimuladosAtiva || !viewProvaAtiva || !listaQuestoes.length) return;
                if (document.querySelector('.modal-overlay.active, .materia-confirm-backdrop, [role="alertdialog"]:not([hidden])')) return;
                const alvo = event.target;
                if (alvo && (alvo.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(alvo.tagName))) return;

                const tecla = event.key;
                const idxNumero = ['1', '2', '3', '4', '5'].indexOf(tecla);
                const idxLetra = ['a', 'b', 'c', 'd', 'e'].indexOf(String(tecla || '').toLowerCase());
                const idxAlternativa = idxNumero >= 0 ? idxNumero : idxLetra;

                if (idxAlternativa >= 0) {
                    const estado = respostasUsuario[questaoAtualIndex];
                    if (!estado || idxAlternativa >= estado.ordemExibida.length) return;
                    if (estado.respondida && configSimulado.feedback) return;
                    event.preventDefault();
                    assinalarAlternativa(idxAlternativa);
                    return;
                }

                if (tecla === 'Enter') {
                    event.preventDefault();
                    if (questaoAtualIndex + 1 < listaQuestoes.length) {
                        mostrarQuestaoProva(questaoAtualIndex + 1);
                    } else {
                        confirmarFinalizacaoPeloTeclado();
                    }
                    return;
                }

                if (tecla === 'ArrowRight') {
                    event.preventDefault();
                    if (questaoAtualIndex + 1 < listaQuestoes.length) {
                        mostrarQuestaoProva(questaoAtualIndex + 1);
                    }
                    return;
                }

                if (tecla === 'ArrowLeft') {
                    event.preventDefault();
                    navegarQuestaoAnterior();
                }
            });
        }

        function iniciarCronometroProva() {
            const visor = document.getElementById('visor-relogio-prova');
            if (configSimulado.tempo <= 0 || (simuladoEmAndamento && simuladoEmAndamento.endsAt === null)) {
                pararTickerSimuladoEmAndamento();
                if (visor) visor.innerText = "LIVRE";
                return;
            }
            if (simuladoEmAndamento) {
                garantirTickerSimuladoEmAndamento();
                return;
            }
            pararTickerSimuladoEmAndamento();
            tempoSegundos = configSimulado.tempo;
            atualizarTextoRelogio(visor);

            relogioIntervalo = setInterval(() => {
                tempoSegundos--;
                atualizarTextoRelogio(visor);
                if (tempoSegundos <= 0) {
                    pararTickerSimuladoEmAndamento();
                    finalizarSimulado();
                }
            }, 1000);
        }

        function atualizarTextoRelogio(visor) {
            if (!visor) return;
            visor.innerText = formatarRelogioSegundos(tempoSegundos);
        }

        async function abandonarSimulado() {
            const avisoCota = usuarioTemAcessoIlimitadoSimulados()
                ? ''
                : ' No plano grátis, o uso já iniciado não é devolvido.';
            const confirmado = await confirmarAcao({
                title: 'Desistir do simulado?',
                message: `Seu progresso nesta tentativa será perdido e você voltará para a tela de simulados.${avisoCota}`,
                confirmLabel: 'Desistir',
                tone: 'danger'
            });
            if (confirmado) {
                await encerrarSimuladoEmAndamento({ status: 'abandonado', respostas: respostasUsuario });
                voltarParaLobbySimulado();
            }
        }

        /* =========================================================
           6. GABARITO E HISTÓRICO (SALVO NO FIRESTORE)
           ========================================================= */
        async function finalizarSimulado() {
            if (finalizandoSimulado) return;
            finalizandoSimulado = true;
            try {
                pararTickerSimuladoEmAndamento();

                let totalAcertos = 0;
                listaQuestoes.forEach((q, i) => {
                    if (!respostasUsuario[i]) {
                        let opcoes = [
                            { texto: q.Alternativa_Correta || q.Correta || q.correta, tipo: 'correta' },
                            { texto: q.Incorreta_1 || q.incorreta_1, tipo: 'incorreta' },
                            { texto: q.Incorreta_2 || q.incorreta_2, tipo: 'incorreta' },
                            { texto: q.Incorreta_3 || q.incorreta_3, tipo: 'incorreta' },
                            { texto: q.Incorreta_4 || q.incorreta_4, tipo: 'incorreta' }
                        ].filter(a => a.texto && a.texto.trim() !== "");
                        respostasUsuario[i] = { questaoOriginal: q, respondida: false, acertou: false, indiceEscolhido: null, ordemExibida: opcoes };
                    }
                    if (respostasUsuario[i].respondida && respostasUsuario[i].acertou) totalAcertos++;
                });

                const hoje = new Date().toLocaleDateString('pt-BR');
                const notaNumerica = listaQuestoes.length ? Number(((totalAcertos / listaQuestoes.length) * 10).toFixed(1)) : 0;
                const notaBase10 = notaNumerica.toFixed(1).replace('.', ',');
                await encerrarSimuladoEmAndamento({
                    status: 'finalizado',
                    totalAcertos,
                    nota: notaNumerica,
                    respostas: respostasUsuario,
                });

                const novoRegisto = {
                    data: hoje,
                    timestamp: firebase.firestore.FieldValue.serverTimestamp(),
                    titulo: simuladoAtivoNome,
                    simuladoId: simuladoAtivoId,
                    qtdQuestoes: listaQuestoes.length,
                    tempoMinutos: configSimulado.minutosOriginais || 10,
                    notaFormatada: `${notaBase10}/10`,
                    respostasSalvas: respostasUsuario,
                    questoesSalvas: listaQuestoes
                };

                if (usuarioAtual && usuarioEhPremium()) {
                    try {
                        await db.collection("usuarios").doc(usuarioAtual.uid).collection("historico").add(novoRegisto);
                        await carregarHistoricoDoFirestore();
                    } catch (e) {
                        console.error("Erro ao salvar histórico no Firestore:", e);
                    }
                }

                abrirRevisaoModal(respostasUsuario, totalAcertos, listaQuestoes.length);
            } finally {
                finalizandoSimulado = false;
            }
        }

        function abrirRevisaoModal(respostas, acertos, total) {
            const barraBlocos = document.getElementById('barra-blocos-resultado');
            barraBlocos.innerHTML = respostas.map((r, i) => {
                const classeCor = r.respondida ? (r.acertou ? "verde" : "vermelho") : "vermelho";
                return `<div class="quadrado-num ${classeCor}" onclick="inspecionarQuestaoNoResultado(${i})">${i + 1}</div>`;
            }).join('');

            document.getElementById('nota-final-resultado').innerText = `${acertos}/${total}`;
            inspecionarQuestaoNoResultado(0);
            
            document.querySelectorAll('.view-simulado').forEach(v => v.classList.remove('active'));
            document.getElementById('sim-view-resultado').classList.add('active');
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }

        function inspecionarQuestaoNoResultado(index) {
            questaoRevisaoAtualIndex = index;
            const r = respostasUsuario[index];
            const q = r.questaoOriginal;
            let letraCorreta = "A";

            const painelEsq = document.getElementById('revisao-questao-esquerda');
            painelEsq.replaceChildren();
            const h2 = document.createElement('h2');
            h2.style.cssText = 'margin:0 0 12px 0; font-size:24px;';
            h2.textContent = tituloQuestao(q, index);
            const enunciadoEl = document.createElement('p');
            enunciadoEl.style.cssText = 'font-size:14.5px; line-height:1.6; margin-bottom:20px;';
            enunciadoEl.textContent = q.Enunciado || q.enunciado || '';
            painelEsq.append(h2, enunciadoEl);

            r.ordemExibida.forEach((alt, i) => {
                let classe = "btn-alternativa-borda";
                if (alt.tipo === 'correta') {
                    classe += " correta";
                    letraCorreta = letrasAlternativas[i];
                } else if (r.respondida && r.indiceEscolhido === i && !r.acertou) {
                    classe += " incorreta";
                }

                const linha = document.createElement('div');
                linha.className = 'item-alternativa-linha';
                const letra = document.createElement('div');
                letra.className = 'letra-fora';
                letra.textContent = `${letrasAlternativas[i]})`;
                const textoAlt = document.createElement('div');
                textoAlt.className = classe;
                textoAlt.style.cursor = 'default';
                textoAlt.textContent = alt.texto;
                linha.append(letra, textoAlt);
                painelEsq.appendChild(linha);
            });

            document.getElementById('revisao-letra-correta').innerText = `Alternativa correta: ${letraCorreta}`;
            const boxJustificativa = document.getElementById('revisao-texto-justificativa');
            if (boxJustificativa) {
                if (usuarioEhPremium()) {
                    boxJustificativa.classList.remove('is-locked');
                    boxJustificativa.innerText = q.Explicacao || q.Justificativa || q.justificativa || "Gabarito comentado indisponível.";
                } else {
                    boxJustificativa.classList.add('is-locked');
                    boxJustificativa.replaceChildren();
                    const p = document.createElement('p');
                    p.className = 'justificativa-locked-text';
                    p.textContent = 'Questões comentadas são exclusivas para assinantes Matéria Premium.';
                    const btn = document.createElement('button');
                    btn.type = 'button';
                    btn.className = 'btn-premium-lock-cta justificativa-lock-btn';
                    btn.setAttribute('aria-label', 'Questões comentadas exclusivas para assinantes Matéria Premium');
                    const img = document.createElement('img');
                    img.src = urlIconeCadeado();
                    img.alt = 'Recurso Premium';
                    img.className = 'icone-cadeado-btn';
                    btn.appendChild(img);
                    btn.onclick = () => avisarRecursoPremium('As questões comentadas são uma ferramenta exclusiva para assinantes Matéria Premium.');
                    boxJustificativa.append(p, btn);
                }
            }
        }

        function sairDoResultadoParaHistorico() {
            if (usuarioEhPremium()) {
                abrirTelaHistorico();
            } else {
                voltarParaLobbySimulado();
            }
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }

        async function refazerMesmoSimulado() {
            const statusAndamento = await verificarOuRetomarSimuladoEmAndamento(simuladoAtivoId);
            if (statusAndamento !== 'livre') return;
            if (novosSimuladosBloqueadosPorManutencao()) {
                avisarBloqueioManutencaoSimulado();
                return;
            }
            if (!usuarioTemAcessoIlimitadoSimulados()) {
                const cota = obterCotaSimuladosAtual({ persistirSeRenovou: true });
                if (cota.disponiveis <= 0) {
                    avisarRecursoPremium(`Você atingiu o limite de 2 simulados do plano grátis. Renova 1 em ${formatarTempoRenovacaoCota(cota.msParaProxima)}. Assine o Matéria Premium para fazer simulados ilimitados.`);
                    return;
                }
                if (window.materiaPayments?.startSimulado) {
                    try {
                        const tentativa = await window.materiaPayments.startSimulado(simuladoAtivoId);
                        if (tentativa.quota && !tentativa.quota.isUnlimited) {
                            perfilFirestore.cotaSimulados = {
                                disponiveis: tentativa.quota.disponiveis,
                                ultimaRenovacaoMs: tentativa.quota.ultimaRenovacaoMs,
                            };
                            atualizarIndicadorCotaSimulados();
                        }
                        if (tentativa.questions?.length) {
                            listaQuestoes = tentativa.questions;
                        }
                    } catch (error) {
                        const msg = error?.message || 'Não foi possível reiniciar o simulado.';
                        if (/limite/i.test(msg)) {
                            avisarRecursoPremium(msg);
                            await sincronizarCotaSimuladosDoServidor();
                        } else {
                            mostrarToast('error', msg, { title: 'Erro ao refazer simulado' });
                        }
                        return;
                    }
                } else {
                    await consumirUmSimuladoCota();
                }
            }
            listaQuestoes = selecionarQuestoesDaProva(listaQuestoes, configSimulado.questoes || listaQuestoes.length);
            respostasUsuario = [];
            document.querySelectorAll('.view-simulado').forEach(v => v.classList.remove('active'));
            document.getElementById('sim-view-prova').classList.add('active');
            mostrarQuestaoProva(0);
            await registrarNovoSimuladoEmAndamento(configSimulado.feedback ? 'personalizado' : 'prova');
            iniciarCronometroProva();
            mostrarNotificacaoAtalhosTeclado();
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }

        function renderizarColunaHistorico() {
            const container = document.getElementById('container-cards-historico');
            if (!container) return;

            if (!usuarioEhPremium()) {
                container.replaceChildren();
                const card = document.createElement('div');
                card.className = 'historico-locked-card';
                const titulo = document.createElement('h3');
                titulo.textContent = 'Histórico de Questões';
                const desc = document.createElement('p');
                desc.textContent = 'Acompanhe seu histórico de simulados e desempenho detalhado sendo assinante Matéria Premium.';
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'btn-premium-lock-cta historico-lock-btn';
                btn.setAttribute('aria-label', 'Histórico exclusivo para assinantes Matéria Premium');
                const img = document.createElement('img');
                img.src = urlIconeCadeado();
                img.alt = 'Recurso Premium';
                img.className = 'icone-cadeado-btn';
                btn.appendChild(img);
                btn.onclick = () => avisarRecursoPremium('O Histórico de Questões é uma ferramenta exclusiva para assinantes Matéria Premium.');
                card.append(titulo, desc, btn);
                container.appendChild(card);
                return;
            }

            if (historicoProvas.length === 0) {
                container.replaceChildren();
                const vazio = document.createElement('p');
                vazio.style.cssText = 'grid-column: 1/-1; color:#666;';
                vazio.textContent = 'Nenhum simulado realizado ainda na sua conta.';
                container.appendChild(vazio);
                return;
            }

            container.replaceChildren();
            historicoProvas.forEach((item, idx) => {
                const card = document.createElement('div');
                card.className = 'card-item-historico';
                card.title = 'Clique para abrir o Gabarito desta prova';
                card.onclick = () => reabrirGabaritoDoHistorico(idx);

                const dataEl = document.createElement('div');
                dataEl.className = 'hist-data';
                dataEl.textContent = item.data || '';

                const tituloEl = document.createElement('h4');
                tituloEl.textContent = item.titulo || 'Simulado';

                const linha = document.createElement('div');
                linha.className = 'hist-linha-dados';
                const esq = document.createElement('div');
                esq.className = 'hist-info-esq';
                esq.append(
                    document.createTextNode(`${item.qtdQuestoes || 0} Questões`),
                    document.createElement('br'),
                    document.createTextNode(`${item.tempoMinutos || 0} Minutos`)
                );
                const dir = document.createElement('div');
                dir.className = 'hist-nota-dir';
                dir.textContent = item.notaFormatada || '';
                linha.append(esq, dir);

                const btnRefazer = document.createElement('button');
                btnRefazer.type = 'button';
                btnRefazer.className = 'btn-hist-refazer';
                btnRefazer.textContent = 'Refazer';
                btnRefazer.onclick = (event) => {
                    event.stopPropagation();
                    refazerAPartirDoHistorico(idx);
                };

                card.append(dataEl, tituloEl, linha, btnRefazer);
                container.appendChild(card);
            });
        }

        function reabrirGabaritoDoHistorico(idx) {
            const item = historicoProvas[idx];
            if (!item || !item.respostasSalvas) return;
            respostasUsuario = item.respostasSalvas;
            listaQuestoes = item.questoesSalvas;
            const acertos = respostasUsuario.filter(r => r && r.acertou).length;
            abrirRevisaoModal(respostasUsuario, acertos, listaQuestoes.length);
        }

        function refazerAPartirDoHistorico(idx) {
            const item = historicoProvas[idx];
            if (!item || !item.questoesSalvas) {
                fluxoClicarSimuladoParaConfigurar();
                return;
            }
            listaQuestoes = [...item.questoesSalvas];
            refazerMesmoSimulado();
        }



        // Inicialização Unificada
        carregarEstadoManutencao();
        window.addEventListener('DOMContentLoaded', () => {
            carregarApostilasDoFirebase();
            carregarSimuladosDoFirebase();
            carregarEstadoManutencao();
        });
        // Routing is managed by src/legacy/portalNavigation.js.
