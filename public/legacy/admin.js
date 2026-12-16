// Supabase é exposto pela camada de compatibilidade carregada pelo React.
        firebase.initializeApp({ provider: "supabase" });
        const db = firebase.firestore();
        const auth = firebase.auth();
        const adminSections = ['simulados', 'pagina', 'cupons', 'tags', 'reportadas', 'manutencao', 'cancelamentos'];
        const camposTaxonomia = ['dificuldade', 'assunto', 'subsecao', 'secao', 'capitulo', 'modulo', 'bloco'];
        const camposMultiplos = new Set(['bloco']);
        const COR_CARD_PADRAO = '#604b42';
        let bancoQuestoes = [];
        let bancoQuestoesLegado = [];
        let bancosQuestoesAdmin = [];
        let simuladosAdminCache = [];
        let configuracaoSimulado = {};
        let simuladoPaginaAtual = null;
        let questoesBancoPagina = [];
        let questoesFiltradasPagina = [];
        let questaoTesteSelecionada = null;
        let requisicaoPaginaSimulado = 0;
        let requisicaoOrigem = 0;
        let carregandoOrigem = false;
        let importandoCSV = false;
        let tagsAdmin = [];
        let conteudosTagsAdmin = [];
        let carregamentoTagsAdmin = 0;

        function validarCamposObrigatorios(campos) {
            const vazios = campos.filter(([id]) => {
                const campo = document.getElementById(id);
                const vazio = campo.type === 'file' ? !campo.files.length : !campo.value.trim();
                campo.setAttribute('aria-required', 'true');
                if (vazio) campo.setAttribute('aria-invalid', 'true');
                else campo.removeAttribute('aria-invalid');
                if (!campo.dataset.validacaoObrigatoria) {
                    const limparErro = () => {
                        const preenchido = campo.type === 'file' ? campo.files.length > 0 : Boolean(campo.value.trim());
                        if (preenchido) campo.removeAttribute('aria-invalid');
                    };
                    campo.addEventListener('input', limparErro);
                    campo.addEventListener('change', limparErro);
                    campo.dataset.validacaoObrigatoria = 'true';
                }
                return vazio;
            });
            if (!vazios.length) return true;
            mostrarToast('warning', `Preencha os campos obrigatórios: ${vazios.map(([, nome]) => nome).join(', ')}.`, { title: 'Campos não preenchidos' });
            document.getElementById(vazios[0][0]).focus();
            return false;
        }

        function definirStatus(id, mensagem = '', tipo = 'success') {
            const element = document.getElementById(id);
            if (!element) return;
            element.textContent = mensagem;
            element.dataset.statusType = tipo;
        }

        function sincronizarPortal(tipo) {
            try {
                if (tipo === 'apostilas') window.parent.carregarApostilasDoFirebase?.();
                if (tipo === 'simulados') window.parent.carregarSimuladosDoFirebase?.();
            } catch (error) {
                console.warn('Não foi possível sincronizar o catálogo do portal:', error);
            }
        }

        function secaoAdminAtual() {
            try {
                const parentMatch = (window.parent.portalCurrentRoute?.() || window.parent.location.pathname).match(/^\/administrador\/(simulados|pagina|cupons|tags|reportadas|manutencao|cancelamentos)/);
                if (parentMatch) return parentMatch[1];
            } catch (_) { /* iframe isolado: usa a query local */ }
            const querySection = new URLSearchParams((window.portalCurrentRoute?.() || window.location.search).split('?').pop()).get('section');
            return adminSections.includes(querySection) ? querySection : 'simulados';
        }

        function navegarAdmin(section, updateAddress = true) {
            const target = adminSections.includes(section) ? section : 'simulados';
            document.querySelectorAll('.admin-page').forEach(page => page.classList.remove('active'));
            document.querySelectorAll('.admin-nav-button').forEach(button => button.classList.toggle('active', button.dataset.adminSection === target));
            document.getElementById(`admin-page-${target}`)?.classList.add('active');
            if (target === 'tags') carregarTagsAdmin();
            if (target === 'simulados') carregarTagsFormularioAdmin('simulado');
            if (target === 'pagina') atualizarSelectSimuladosPagina();
            if (target === 'reportadas') carregarQuestoesReportadasAdmin();
            if (target === 'manutencao') carregarManutencaoAdmin();
            if (target === 'cancelamentos') carregarCancelamentosAdmin();
            if (updateAddress && window.parent === window) {
                window.history.pushState({}, '', window.portalRouteUrl(`/admin?section=${target}`));
            } else if (updateAddress) {
                try {
                    window.parent.history.pushState({ separador: 'administrador', adminSection: target }, '', window.parent.portalRouteUrl(`/administrador/${target}`));
                    window.parent.document.title = `${target.charAt(0).toUpperCase() + target.slice(1)} | Administrador | Matéria`;
                } catch (_) {
                    window.history.pushState({}, '', window.portalRouteUrl(`/admin?section=${target}`));
                }
            }
        }

        function fazerLoginAdmin() {
            if (!validarCamposObrigatorios([['adm-login-email', 'E-mail'], ['adm-login-senha', 'Senha']])) return;
            const email = document.getElementById('adm-login-email').value.trim();
            const senha = document.getElementById('adm-login-senha').value;
            if (!email || !senha) {
                mostrarToast('warning', 'Preencha o e-mail e a senha de administrador.', { title: 'Dados obrigatórios' });
                return;
            }
            auth.signInWithEmailAndPassword(email, senha)
                .then(() => {
                    document.getElementById('adm-login-senha').value = "";
                    mostrarToast('success', 'Autenticação concluída. Validando suas permissões.', { title: 'Login realizado' });
                })
                .catch(err => {
                    mostrarToast('error', `Verifique seu e-mail e senha. ${err.message || ''}`.trim(), { title: 'Erro ao autenticar' });
                });
        }

        function fazerLogoutAdmin() {
            auth.signOut()
                .then(() => mostrarToast('info', 'A sessão administrativa foi encerrada.', { title: 'Você saiu da conta' }))
                .catch(error => mostrarToast('error', error.message, { title: 'Erro ao encerrar sessão' }));
        }

        auth.onAuthStateChanged(async user => {
            const boxLogin = document.getElementById('box-login-admin');
            const boxLogado = document.getElementById('box-logado-admin');
            if (user) {
                const { data: perfil, error } = await window.supabase
                    .from('profiles')
                    .select('tipo_usuario')
                    .eq('id', user.uid)
                    .maybeSingle();
                const autorizado = !error && ['admin', 'super_admin'].includes(perfil?.tipo_usuario);
                if (!autorizado) {
                    boxLogin.style.display = 'none';
                    boxLogado.style.display = 'none';
                    document.querySelector('main').innerHTML = `
                        <section class="admin-access-denied">
                            <span>Área restrita</span>
                            <h2>Acesso administrativo não autorizado</h2>
                            <p>${error ? 'Não foi possível confirmar sua permissão agora.' : 'Sua conta continua conectada, mas não possui perfil de administrador.'}</p>
                        </section>`;
                    mostrarToast('error', error ? 'Não foi possível confirmar sua permissão.' : 'Sua conta não possui acesso administrativo.', { title: 'Acesso não autorizado' });
                    return;
                }
                boxLogin.style.display = 'none';
                boxLogado.style.display = 'flex';
                document.getElementById('label-email-admin').innerText = user.email;
                carregarListasAdmin();
                carregarBancosAdmin();
                carregarCuponsNoAdmin();
                carregarTagsAdmin();
                carregarTagsFormularioAdmin('simulado');
                carregarQuestoesReportadasAdmin();
                carregarManutencaoAdmin();
                carregarCancelamentosAdmin();
            } else {
                boxLogin.style.display = 'flex';
                boxLogado.style.display = 'none';
            }
        });

        function gerarSlug(texto) {
            return String(texto || '')
                .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
                .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        }

        function escaparHtml(texto) {
            return String(texto ?? '')
                .replaceAll('&', '&amp;')
                .replaceAll('<', '&lt;')
                .replaceAll('>', '&gt;')
                .replaceAll('"', '&quot;')
                .replaceAll("'", '&#39;');
        }

        async function carregarBancoQuestoes(id) {
            const { data, error } = await window.supabase.rpc('get_simulado_question_bank', { simulado_id: id });
            if (error) throw error;
            return data || [];
        }

        async function carregarQuestoesDoBanco(bankId) {
            const { data, error } = await window.supabase
                .from('question_banks')
                .select('questoes')
                .eq('id', bankId)
                .single();
            if (error) throw error;
            return data?.questoes || [];
        }

        async function selecionarBancoQuestoes() {
            const select = document.getElementById('adm-sim-banco');
            const token = ++requisicaoOrigem;
            carregandoOrigem = true;
            preencherFiltrosQuestoes();
            try {
                const questoes = select.value
                    ? await carregarQuestoesDoBanco(select.value)
                    : bancoQuestoesLegado;
                if (token === requisicaoOrigem) preencherFiltrosQuestoes(questoes);
            } catch (error) {
                if (token === requisicaoOrigem) {
                    select.value = '';
                    mostrarToast('error', error.message, { title: 'Erro ao carregar banco de questões' });
                }
            } finally {
                if (token === requisicaoOrigem) carregandoOrigem = false;
            }
        }

        function valorTaxonomia(questao, campo) {
            return String(questao[campo] ?? '').trim() || String(questao.metadata?.[campo] ?? '').trim();
        }

        function ordenarValoresTaxonomia(valores) {
            return [...valores].sort((a, b) => a.localeCompare(b, 'pt-BR', { numeric: true }));
        }

        function normalizarFiltroMultiplo(valor) {
            const lista = Array.isArray(valor) ? valor : (valor ? [valor] : []);
            return ordenarValoresTaxonomia(new Set(lista.map(item => String(item ?? '').trim()).filter(Boolean)));
        }

        function correspondeFiltro(questao, campo, valor) {
            const atual = valorTaxonomia(questao, campo);
            return Array.isArray(valor) ? valor.includes(atual) : atual === valor;
        }

        function filtrosSelecionados() {
            return Object.fromEntries(camposTaxonomia.flatMap(campo => {
                const elemento = document.getElementById(`filtro-col-${campo}`);
                if (!elemento) return [];
                if (camposMultiplos.has(campo)) {
                    const selecionados = ordenarValoresTaxonomia(
                        [...elemento.querySelectorAll('input[type="checkbox"]:checked')].map(input => input.value)
                    );
                    return selecionados.length ? [[campo, selecionados]] : [];
                }
                return elemento.value ? [[campo, elemento.value]] : [];
            }));
        }

        function atualizarResumoFiltroBloco() {
            const container = document.getElementById('filtro-col-bloco');
            const resumo = document.getElementById('filtro-col-bloco-resumo');
            const btnTodos = document.getElementById('btn-bloco-todos');
            const btnLimpar = document.getElementById('btn-bloco-limpar');
            if (!container || !resumo) return;
            const checkboxes = [...container.querySelectorAll('input[type="checkbox"]')];
            const selecionados = ordenarValoresTaxonomia(checkboxes.filter(input => input.checked).map(input => input.value));
            checkboxes.forEach(input => input.closest('.admin-checkbox-chip')?.classList.toggle('is-checked', input.checked));
            if (btnTodos) btnTodos.disabled = !checkboxes.length || selecionados.length === checkboxes.length;
            if (btnLimpar) btnLimpar.disabled = !selecionados.length;
            if (!checkboxes.length) {
                resumo.textContent = '';
                return;
            }
            resumo.textContent = selecionados.length
                ? `Ordem selecionada: ${selecionados.join(', ')}.`
                : 'Nenhum bloco marcado: todos os blocos do banco serão incluídos em ordem.';
        }

        function selecionarTodosBlocos(marcar) {
            document.querySelectorAll('#filtro-col-bloco input[type="checkbox"]').forEach(input => {
                input.checked = Boolean(marcar);
            });
            atualizarTotalQuestoes();
        }

        function atualizarTotalQuestoes() {
            const filtros = Object.entries(filtrosSelecionados());
            document.getElementById('adm-sim-qtd').value = bancoQuestoes.filter(questao =>
                filtros.every(([campo, valor]) => correspondeFiltro(questao, campo, valor))
            ).length;
            atualizarResumoFiltroBloco();
        }

        function preencherFiltrosQuestoes(questoes = [], filtrosSalvos = {}) {
            const valores = Object.fromEntries(camposTaxonomia.map(campo => [campo, new Set()]));
            questoes.forEach(questao => camposTaxonomia.forEach(campo => {
                const valor = valorTaxonomia(questao, campo);
                if (valor) valores[campo].add(valor);
            }));
            camposTaxonomia.forEach(campo => {
                const elemento = document.getElementById(`filtro-col-${campo}`);
                if (!elemento) return;
                if (camposMultiplos.has(campo)) {
                    const selecionados = normalizarFiltroMultiplo(filtrosSalvos[campo]);
                    selecionados.forEach(valor => valores[campo].add(valor));
                    const opcoes = ordenarValoresTaxonomia(valores[campo]);
                    elemento.replaceChildren();
                    if (!opcoes.length) {
                        const aviso = document.createElement('span');
                        aviso.className = 'admin-checkbox-empty';
                        aviso.textContent = 'Selecione um banco de questões ou importe um CSV com a coluna N para listar os blocos.';
                        elemento.appendChild(aviso);
                        return;
                    }
                    opcoes.forEach(valor => {
                        const label = document.createElement('label');
                        label.className = 'admin-checkbox-chip';
                        const input = document.createElement('input');
                        input.type = 'checkbox';
                        input.value = valor;
                        input.checked = selecionados.includes(valor);
                        label.classList.toggle('is-checked', input.checked);
                        const texto = document.createElement('span');
                        texto.textContent = valor;
                        label.append(input, texto);
                        elemento.appendChild(label);
                    });
                    return;
                }
                const salvo = Array.isArray(filtrosSalvos[campo]) ? (filtrosSalvos[campo][0] || '') : (filtrosSalvos[campo] || '');
                if (salvo) valores[campo].add(salvo);
                const opcoes = ordenarValoresTaxonomia(valores[campo]);
                elemento.replaceChildren(new Option('Todos', ''), ...opcoes.map(valor => new Option(valor, valor)));
                elemento.value = salvo;
            });
            bancoQuestoes = questoes;
            atualizarTotalQuestoes();
        }

        camposTaxonomia.forEach(campo => {
            document.getElementById(`filtro-col-${campo}`)?.addEventListener('change', atualizarTotalQuestoes);
        });
        preencherFiltrosQuestoes();

        function normalizarCorCard(valor) {
            const limpa = String(valor || '').trim();
            return /^#[0-9a-f]{6}$/i.test(limpa) ? limpa.toLowerCase() : COR_CARD_PADRAO;
        }

        function atualizarPreviewCorSimulado(cor) {
            const normalizada = normalizarCorCard(cor);
            const picker = document.getElementById('adm-sim-cor');
            const hexInput = document.getElementById('adm-sim-cor-hex');
            const preview = document.getElementById('adm-sim-cor-preview');
            if (picker && picker.value.toLowerCase() !== normalizada) picker.value = normalizada;
            if (hexInput && document.activeElement !== hexInput) hexInput.value = normalizada;
            if (preview) preview.style.background = `linear-gradient(90deg, ${normalizada} 36%, #fff 87%)`;
        }

        function restaurarCorPadraoSimulado() {
            const hexInput = document.getElementById('adm-sim-cor-hex');
            if (hexInput) hexInput.value = COR_CARD_PADRAO;
            atualizarPreviewCorSimulado(COR_CARD_PADRAO);
        }

        document.getElementById('adm-sim-cor')?.addEventListener('input', event => {
            const hexInput = document.getElementById('adm-sim-cor-hex');
            if (hexInput) hexInput.value = event.target.value;
            atualizarPreviewCorSimulado(event.target.value);
        });
        document.getElementById('adm-sim-cor-hex')?.addEventListener('input', event => {
            const texto = event.target.value.trim();
            if (/^#[0-9a-f]{6}$/i.test(texto)) atualizarPreviewCorSimulado(texto);
        });
        document.getElementById('adm-sim-cor-hex')?.addEventListener('blur', event => {
            const normalizada = normalizarCorCard(event.target.value);
            event.target.value = normalizada;
            atualizarPreviewCorSimulado(normalizada);
        });
        atualizarPreviewCorSimulado(COR_CARD_PADRAO);

        function novoSimulado() {
            requisicaoOrigem++;
            carregandoOrigem = false;
            bancoQuestoesLegado = [];
            configuracaoSimulado = {};
            const selectBanco = document.getElementById('adm-sim-banco');
            if (selectBanco) selectBanco.value = '';
            [...document.getElementById('adm-sim-tags').options].forEach(option => { option.selected = false; });
            document.getElementById('adm-sim-id').value = '';
            document.getElementById('adm-sim-titulo').value = '';
            const slugInput = document.getElementById('adm-sim-slug');
            if (slugInput) {
                slugInput.value = '';
                slugInput.dataset.manual = '';
            }
            document.getElementById('adm-sim-desc').value = '';
            document.getElementById('adm-sim-capa').value = '';
            document.getElementById('adm-sim-qtd').value = '0';
            document.getElementById('adm-sim-tempo').value = '60';
            restaurarCorPadraoSimulado();
            document.getElementById('adm-sim-modo-personalizado').checked = true;
            document.getElementById('adm-sim-texto-prova').value = '';
            document.getElementById('adm-sim-status').value = 'rascunho';
            preencherFiltrosQuestoes();
            definirStatus('status-sim');
            document.getElementById('adm-sim-titulo').focus();
        }

        function atualizarSugestaoSlugSimulado() {
            const id = document.getElementById('adm-sim-id')?.value;
            const slugInput = document.getElementById('adm-sim-slug');
            if (!slugInput || id || slugInput.dataset.manual === 'true') return;
            const titulo = document.getElementById('adm-sim-titulo')?.value.trim() || '';
            const desc = document.getElementById('adm-sim-desc')?.value.trim() || '';
            slugInput.value = gerarSlug([titulo, desc].filter(Boolean).join(' '));
        }

        document.getElementById('adm-sim-titulo')?.addEventListener('input', atualizarSugestaoSlugSimulado);
        document.getElementById('adm-sim-desc')?.addEventListener('input', atualizarSugestaoSlugSimulado);
        document.getElementById('adm-sim-slug')?.addEventListener('input', event => {
            event.target.dataset.manual = event.target.value.trim() ? 'true' : '';
        });

        async function salvarConfigSimulado() {
            if (carregandoOrigem) return mostrarToast('info', 'Aguarde o carregamento do banco de questões.');
            if (!validarCamposObrigatorios([
                ['adm-sim-tags', 'Tag do simulado'],
                ['adm-sim-titulo', 'Título do simulado'],
                ['adm-sim-desc', 'Descrição'],
                ['adm-sim-capa', 'URL da capa'],
                ['adm-sim-tempo', 'Tempo (min)'],
                ['adm-sim-status', 'Status'],
            ])) return;
            const id = document.getElementById('adm-sim-id').value;
            const titulo = document.getElementById('adm-sim-titulo').value.trim();
            const descricao = document.getElementById('adm-sim-desc').value.trim();
            const slug = gerarSlug(document.getElementById('adm-sim-slug').value)
                || gerarSlug([titulo, descricao].filter(Boolean).join(' '));
            if (!titulo || !slug) return mostrarToast('warning', 'Informe o título e o link (slug) do simulado.', { title: 'Campos obrigatórios' });

            const incluirModoPersonalizado = document.getElementById('adm-sim-modo-personalizado')?.checked !== false;
            const textoModoProva = (document.getElementById('adm-sim-texto-prova')?.value || '').trim();
            const corCard = normalizarCorCard(document.getElementById('adm-sim-cor')?.value);
            const questionBankId = document.getElementById('adm-sim-banco')?.value || null;
            const novaConfiguracao = {
                ...configuracaoSimulado,
                filtros: filtrosSelecionados(),
                incluir_modo_personalizado: incluirModoPersonalizado,
                texto_modo_prova: textoModoProva,
                cor_card: corCard,
            };
            const row = {
                tags: [...document.getElementById('adm-sim-tags').selectedOptions].map(option => option.value),
                titulo,
                slug,
                descricao: document.getElementById('adm-sim-desc').value.trim(),
                imagem_path: document.getElementById('adm-sim-capa').value.trim(),
                duracao_minutos: Number(document.getElementById('adm-sim-tempo').value) || 60,
                status: document.getElementById('adm-sim-status').value,
                question_bank_id: questionBankId,
                configuracao: novaConfiguracao,
                ...(questionBankId ? { questoes: [] } : (!id ? { questoes: [] } : {})),
                published_at: document.getElementById('adm-sim-status').value === 'publicado' ? new Date().toISOString() : null,
                updated_at: new Date().toISOString(),
            };
            const query = id
                ? window.supabase.from('simulados').update(row).eq('id', id).select('id').single()
                : window.supabase.from('simulados').insert(row).select('id').single();
            const { data, error } = await query;
            if (error) {
                const msg = error.code === '23505'
                    ? 'Já existe outro simulado usando esse link (slug). Escolha outro identificador.'
                    : error.message;
                return mostrarToast('error', msg, { title: 'Erro ao salvar simulado' });
            }
            configuracaoSimulado = novaConfiguracao;
            if (questionBankId) bancoQuestoesLegado = [];
            document.getElementById('adm-sim-id').value = data.id;
            document.getElementById('adm-sim-slug').value = slug;
            definirStatus('status-sim', 'Simulado salvo com sucesso.');
            mostrarToast('success', `O simulado “${titulo}” foi ${id ? 'atualizado' : 'criado'} com sucesso.`, { title: id ? 'Simulado atualizado' : 'Simulado criado' });
            await Promise.all([carregarListasAdmin(), carregarBancosAdmin(), carregarTagsAdmin()]);
            sincronizarPortal('simulados');
        }

        async function editarSimuladoNaCaixa(id) {
            const { data, error } = await window.supabase.from('simulados').select(window.materiaContent.simuladoColumns).eq('id', id).single();
            if (error) return mostrarToast('error', error.message, { title: 'Erro ao carregar simulado' });
            try {
                data.questoes = data.question_bank_id
                    ? await carregarQuestoesDoBanco(data.question_bank_id)
                    : await carregarBancoQuestoes(data.id);
            } catch (error) {
                return mostrarToast('error', error.message, { title: 'Erro ao carregar questões' });
            }
            requisicaoOrigem++;
            carregandoOrigem = false;
            configuracaoSimulado = data.configuracao || {};
            bancoQuestoesLegado = data.question_bank_id ? [] : (data.questoes || []);
            const selectBanco = document.getElementById('adm-sim-banco');
            if (selectBanco) {
                if (data.question_bank_id && ![...selectBanco.options].some(opt => opt.value === data.question_bank_id)) {
                    selectBanco.add(new Option(data.question_bank_id, data.question_bank_id));
                }
                selectBanco.value = data.question_bank_id || '';
            }
            await carregarTagsFormularioAdmin('simulado', data.tags || []);
            document.getElementById('adm-sim-id').value = data.id;
            document.getElementById('adm-sim-titulo').value = data.titulo;
            const slugInput = document.getElementById('adm-sim-slug');
            if (slugInput) {
                slugInput.value = data.slug || '';
                slugInput.dataset.manual = data.slug ? 'true' : '';
            }
            document.getElementById('adm-sim-desc').value = data.descricao || '';
            document.getElementById('adm-sim-capa').value = data.imagem_path || '';
            document.getElementById('adm-sim-qtd').value = (data.questoes || []).length;
            document.getElementById('adm-sim-tempo').value = data.duracao_minutos || 60;
            const corSalva = normalizarCorCard(data.configuracao?.cor_card);
            const hexInput = document.getElementById('adm-sim-cor-hex');
            if (hexInput) hexInput.value = corSalva;
            atualizarPreviewCorSimulado(corSalva);
            document.getElementById('adm-sim-modo-personalizado').checked = data.configuracao?.incluir_modo_personalizado !== false;
            document.getElementById('adm-sim-texto-prova').value = data.configuracao?.texto_modo_prova || '';
            document.getElementById('adm-sim-status').value = data.status || 'rascunho';
            preencherFiltrosQuestoes(data.questoes || [], data.configuracao?.filtros || {});
            if (Object.keys(filtrosSelecionados()).length > 0) {
                document.querySelector('.admin-filters')?.setAttribute('open', '');
            }
            window.scrollTo({ top: 0, behavior: 'smooth' });
            if (window.parent && window.parent !== window) {
                try {
                    window.parent.scrollTo({ top: 0, behavior: 'smooth' });
                } catch (_) {
                    // Ignora se estiver em origem diferente.
                }
            }
        }

        function renderizarListaBancosAdmin() {
            const lista = document.getElementById('lista-admin-bancos');
            const selectBanco = document.getElementById('adm-sim-banco');
            const datalist = document.getElementById('lista-ids-bancos');

            if (selectBanco) {
                const atual = selectBanco.dataset.preferred || selectBanco.value;
                delete selectBanco.dataset.preferred;
                selectBanco.replaceChildren(
                    new Option('Sem banco selecionado', ''),
                    ...bancosQuestoesAdmin.map(banco =>
                        new Option(`${banco.id} · ${banco.quantidade_questoes || 0} questões`, banco.id)
                    )
                );
                selectBanco.value = bancosQuestoesAdmin.some(banco => banco.id === atual) ? atual : '';
            }

            if (datalist) {
                datalist.replaceChildren(...bancosQuestoesAdmin.map(banco => {
                    const option = document.createElement('option');
                    option.value = banco.id;
                    return option;
                }));
            }

            if (!lista) return;
            lista.replaceChildren();
            if (!bancosQuestoesAdmin.length) {
                const vazio = document.createElement('p');
                vazio.style.color = '#777';
                vazio.textContent = 'Nenhum banco de questões cadastrado. Informe um ID acima e importe um CSV.';
                lista.appendChild(vazio);
                return;
            }

            bancosQuestoesAdmin.forEach(banco => {
                const vinculados = simuladosAdminCache.filter(sim => sim.question_bank_id === banco.id);
                const item = document.createElement('div');
                item.className = 'admin-bank-item';

                const meta = document.createElement('div');
                meta.className = 'admin-bank-meta';
                const titulo = document.createElement('strong');
                titulo.textContent = banco.id;
                const detalhe = document.createElement('span');
                const qtd = banco.quantidade_questoes || 0;
                const uso = vinculados.length
                    ? `vinculado a ${vinculados.length} simulado${vinculados.length > 1 ? 's' : ''}`
                    : 'sem simulados vinculados';
                detalhe.textContent = `${qtd} questões · ${uso}`;
                meta.append(titulo, detalhe);

                const acoes = document.createElement('div');
                acoes.className = 'admin-bank-actions';

                const btnUsar = document.createElement('button');
                btnUsar.type = 'button';
                btnUsar.className = 'admin-secondary-button';
                btnUsar.textContent = 'Atualizar CSV';
                btnUsar.onclick = () => usarBancoNaImportacao(banco.id);

                const btnExcluir = document.createElement('button');
                btnExcluir.type = 'button';
                btnExcluir.className = 'admin-danger-button';
                btnExcluir.textContent = 'Excluir';
                btnExcluir.onclick = () => excluirBancoQuestoes(banco.id);

                acoes.append(btnUsar, btnExcluir);
                item.append(meta, acoes);
                lista.appendChild(item);
            });
        }

        async function carregarBancosAdmin() {
            const lista = document.getElementById('lista-admin-bancos');
            const { data, error } = await window.supabase
                .from('question_banks')
                .select('id,quantidade_questoes,updated_at')
                .order('id');
            if (error) {
                bancosQuestoesAdmin = [];
                if (lista) {
                    lista.replaceChildren();
                    const p = document.createElement('p');
                    p.style.color = '#C9302C';
                    p.textContent = error.message;
                    lista.appendChild(p);
                }
                return;
            }
            bancosQuestoesAdmin = data || [];
            renderizarListaBancosAdmin();
        }

        function usarBancoNaImportacao(bankId) {
            const input = document.getElementById('adm-csv-bankid');
            if (!input) return;
            input.value = bankId;
            input.removeAttribute('aria-invalid');
            input.scrollIntoView({ behavior: 'smooth', block: 'center' });
            document.getElementById('adm-sim-csv')?.focus();
        }

        async function excluirBancoQuestoes(bankId) {
            const vinculados = simuladosAdminCache.filter(sim => sim.question_bank_id === bankId);
            if (vinculados.length) {
                mostrarToast(
                    'warning',
                    `Este banco está vinculado a ${vinculados.length} simulado(s). Troque o banco ou exclua esses simulados antes de removê-lo.`,
                    { title: 'Banco em uso' }
                );
                return;
            }
            const confirmado = await confirmarAcao({
                title: 'Excluir banco de questões?',
                message: `O banco “${bankId}” e todas as suas questões serão removidos permanentemente. Esta ação não pode ser desfeita.`,
                confirmLabel: 'Excluir banco',
                tone: 'danger'
            });
            if (!confirmado) return;
            const { error } = await window.supabase.from('question_banks').delete().eq('id', bankId);
            if (error) {
                const msg = error.code === '23503'
                    ? 'Este banco ainda está vinculado a um simulado cadastrado.'
                    : error.message;
                return mostrarToast('error', msg, { title: 'Erro ao excluir banco' });
            }
            const selectBanco = document.getElementById('adm-sim-banco');
            if (selectBanco && selectBanco.value === bankId) {
                selectBanco.value = '';
                preencherFiltrosQuestoes(bancoQuestoesLegado);
            }
            const inputCsv = document.getElementById('adm-csv-bankid');
            if (inputCsv && inputCsv.value.trim() === bankId) inputCsv.value = '';
            mostrarToast('success', `O banco “${bankId}” foi excluído.`, { title: 'Banco excluído' });
            await carregarBancosAdmin();
        }

        async function carregarListasAdmin() {
            const divSim = document.getElementById('lista-admin-simulados');

            const { data: simulados, error: erroSimulados } = await window.supabase
                .from('simulados').select('id,slug,titulo,descricao,imagem_path,duracao_minutos,status,quantidade_questoes,question_bank_id,configuracao').order('created_at', { ascending: false });
            simuladosAdminCache = simulados || [];
            if (erroSimulados) {
                divSim.innerHTML = `<p style="color:#C9302C;">${escaparHtml(erroSimulados.message)}</p>`;
            } else if (!simulados.length) {
                divSim.innerHTML = "<p style='color:#777;'>Nenhum simulado cadastrado. Use o formulário acima para criar o primeiro.</p>";
            } else {
                divSim.replaceChildren();
                simulados.forEach(simulado => {
                    const publicado = simulado.status === 'publicado';
                    const filtros = simulado.configuracao?.filtros || {};
                    const filtrosAtivos = Object.entries(filtros)
                        .filter(([, valor]) => Array.isArray(valor) ? valor.length : Boolean(valor))
                        .map(([campo, valor]) => `${campo}: ${Array.isArray(valor) ? valor.join(', ') : valor}`)
                        .join(' | ');
                    const modoResumo = simulado.configuracao?.incluir_modo_personalizado === false ? 'Somente Modo Prova' : '';
                    const bancoResumo = simulado.question_bank_id ? `Banco: ${simulado.question_bank_id}` : '';

                    const card = document.createElement('div');
                    card.style.cssText = `display:flex; justify-content:space-between; align-items:center; gap:12px; padding:12px; border:1px solid #ddd; border-radius:8px; margin-bottom:8px; background:${publicado ? '#fff' : '#f5f5f5'};`;

                    const info = document.createElement('div');
                    const slugPill = document.createElement('span');
                    slugPill.style.cssText = 'font-size:10px; background:#EBEBEB; padding:2px 6px; border-radius:4px; font-weight:700;';
                    slugPill.textContent = `/simulado/${simulado.slug}`;
                    info.append(slugPill, document.createElement('br'));

                    const tituloEl = document.createElement('strong');
                    tituloEl.style.fontSize = '15px';
                    tituloEl.textContent = simulado.titulo || '';
                    info.append(tituloEl);
                    if (simulado.descricao) {
                        const descEl = document.createElement('span');
                        descEl.style.color = '#555';
                        descEl.textContent = ` — ${simulado.descricao}`;
                        info.append(descEl);
                    }
                    info.append(document.createElement('br'));

                    const qtdEl = document.createElement('span');
                    qtdEl.style.cssText = 'font-size:11px; color:#555;';
                    qtdEl.textContent = `${simulado.quantidade_questoes || 0} questões`;
                    info.append(qtdEl);
                    if (bancoResumo) {
                        info.append(document.createTextNode(' · '));
                        const bancoEl = document.createElement('span');
                        bancoEl.style.cssText = 'font-size:11px; color:#46352E; font-weight:700;';
                        bancoEl.textContent = bancoResumo;
                        info.append(bancoEl);
                    }
                    if (modoResumo) {
                        info.append(document.createTextNode(' · '));
                        const modoEl = document.createElement('span');
                        modoEl.style.cssText = 'font-size:11px; color:#57433a; font-weight:700;';
                        modoEl.textContent = modoResumo;
                        info.append(modoEl);
                    }
                    if (filtrosAtivos) {
                        info.append(document.createTextNode(' · '));
                        const filtEl = document.createElement('span');
                        filtEl.style.fontSize = '11px';
                        filtEl.textContent = filtrosAtivos;
                        info.append(filtEl);
                    }
                    info.append(document.createElement('br'));

                    const statusEl = document.createElement('span');
                    statusEl.style.cssText = `font-size:11px; color:${publicado ? '#2E6F40' : '#C98219'}; font-weight:700;`;
                    statusEl.textContent = publicado ? '● Publicado' : `○ ${simulado.status}`;
                    info.append(statusEl);

                    const acoes = document.createElement('div');
                    acoes.style.cssText = 'display:flex; gap:6px; flex-wrap:wrap; justify-content:flex-end;';

                    const btnEditar = document.createElement('button');
                    btnEditar.type = 'button';
                    btnEditar.style.cssText = 'padding:6px 10px; border-radius:6px; border:1px solid var(--marrom-header); background:#fff; color:var(--marrom-header); cursor:pointer; font-weight:700; font-size:12px;';
                    btnEditar.textContent = 'Editar';
                    btnEditar.onclick = () => editarSimuladoNaCaixa(simulado.id);

                    const btnPagina = document.createElement('button');
                    btnPagina.type = 'button';
                    btnPagina.style.cssText = 'padding:6px 10px; border-radius:6px; border:1px solid #8b7469; background:#fbf9f7; color:var(--marrom-header); cursor:pointer; font-weight:700; font-size:12px;';
                    btnPagina.textContent = 'Editar página';
                    btnPagina.onclick = () => abrirEditorPaginaSimulado(simulado.id);

                    const btnPub = document.createElement('button');
                    btnPub.type = 'button';
                    btnPub.style.cssText = 'padding:6px 10px; border-radius:6px; border:1px solid #888; cursor:pointer; font-weight:700; font-size:12px;';
                    btnPub.textContent = publicado ? 'Despublicar' : 'Publicar';
                    btnPub.onclick = () => alternarPublicacaoSimulado(simulado.id, simulado.status);

                    const btnDel = document.createElement('button');
                    btnDel.type = 'button';
                    btnDel.style.cssText = 'padding:6px 10px; border-radius:6px; border:none; background:#C9302C; color:#fff; cursor:pointer; font-weight:700; font-size:12px;';
                    btnDel.textContent = 'Excluir';
                    btnDel.onclick = () => excluirSimulado(simulado.id, simulado.titulo);

                    acoes.append(btnEditar, btnPagina, btnPub, btnDel);
                    card.append(info, acoes);
                    divSim.appendChild(card);
                });
            }
            renderizarListaBancosAdmin();
            atualizarSelectSimuladosPagina();
        }

        async function alternarPublicacaoSimulado(id, statusAtual) {
            const novoStatus = statusAtual === 'publicado' ? 'rascunho' : 'publicado';
            const { error } = await window.supabase.from('simulados').update({
                status: novoStatus,
                published_at: novoStatus === 'publicado' ? new Date().toISOString() : null
            }).eq('id', id);
            if (error) return mostrarToast('error', error.message, { title: 'Erro ao atualizar simulado' });
            mostrarToast('success', `O simulado foi ${novoStatus === 'publicado' ? 'publicado' : 'movido para rascunho'}.`, { title: 'Status atualizado' });
            await carregarListasAdmin();
            sincronizarPortal('simulados');
        }

        async function excluirSimulado(id, titulo) {
            const confirmado = await confirmarAcao({
                title: 'Excluir simulado?',
                message: `O simulado “${titulo}” será removido permanentemente. Esta ação não pode ser desfeita.`,
                confirmLabel: 'Excluir simulado',
                tone: 'danger'
            });
            if (!confirmado) return;
            const { error } = await window.supabase.from('simulados').delete().eq('id', id);
            if (error) return mostrarToast('error', error.message, { title: 'Erro ao excluir simulado' });
            mostrarToast('success', `O simulado “${titulo}” foi excluído.`, { title: 'Simulado excluído' });
            if (document.getElementById('adm-sim-id').value === id) novoSimulado();
            await Promise.all([carregarListasAdmin(), carregarBancosAdmin(), carregarTagsAdmin()]);
            sincronizarPortal('simulados');
        }

        async function alternarVisibilidade(colecao, docId, estadoAtual) {
            try {
                await db.collection(colecao).doc(docId).update({ ativo: !estadoAtual });
                mostrarToast('success', `O item agora está ${estadoAtual ? 'oculto' : 'visível'} no site.`, { title: 'Visibilidade atualizada' });
                await carregarListasAdmin();
                sincronizarPortal(colecao);
            } catch (error) {
                mostrarToast('error', error.message, { title: 'Erro ao atualizar item' });
            }
        }

        async function excluirItemBanco(colecao, docId) {
            const nomes = { apostilas: 'apostila', cupons_sistema: 'cupom' };
            const nomeItem = nomes[colecao] || 'item';
            const confirmado = await confirmarAcao({
                title: `Excluir ${nomeItem}?`,
                message: `O ${nomeItem} “${docId}” será removido permanentemente. Esta ação não pode ser desfeita.`,
                confirmLabel: `Excluir ${nomeItem}`,
                tone: 'danger'
            });
            if (!confirmado) return;
            try {
                await db.collection(colecao).doc(docId).delete();
                mostrarToast('success', 'O item foi excluído permanentemente.', { title: 'Item excluído' });
                if (colecao === 'cupons_sistema') await carregarCuponsNoAdmin();
                else await carregarListasAdmin();
                sincronizarPortal(colecao);
            } catch (error) {
                mostrarToast('error', error.message, { title: 'Erro ao excluir item' });
            }
        }

function alternarCamposTipoCupomAdmin() {
            const tipo = document.getElementById('adm-cupom-tipo').value;
            document.getElementById('box-adm-cupom-cron2').style.display = (tipo === 'premium') ? 'block' : 'none';
            document.getElementById('box-adm-cupom-porcentagem').style.display = (tipo === 'apostila') ? 'block' : 'none';
        }

        async function salvarCupomAdmin() {
            if (!validarCamposObrigatorios([['adm-cupom-codigo', 'Código do cupom']])) return;
            const codigoRaw = document.getElementById('adm-cupom-codigo').value.trim().toUpperCase();
            const codigo = codigoRaw.replace(/[^A-Z0-9]/g, '').slice(0, 10);
            const tipo = document.getElementById('adm-cupom-tipo').value;
            const limiteInput = parseInt(document.getElementById('adm-cupom-limite').value);
            const cron1Input = parseInt(document.getElementById('adm-cupom-cron1').value);
            const cron2Input = parseInt(document.getElementById('adm-cupom-cron2').value);
            const descInput = parseInt(document.getElementById('adm-cupom-desconto').value);
            if (!codigo) {
                mostrarToast('warning', 'Digite um código alfanumérico de até 10 caracteres.', { title: 'Código inválido' });
                return;
            }

            const agoraMs = Date.now();
            const expiraEmMs = (!isNaN(cron1Input) && cron1Input > 0) ? (agoraMs + cron1Input * 86400000) : null;
            const duracaoDias = (tipo === 'premium' && !isNaN(cron2Input) && cron2Input > 0) ? cron2Input : null;
            const descontoPorcentagem = (tipo === 'apostila') ? Math.min(100, Math.max(1, descInput || 100)) : null;
            const limiteUsos = (!isNaN(limiteInput) && limiteInput > 0) ? limiteInput : null;
            const permitirMultiplosUsos = Boolean(document.getElementById('adm-cupom-multi-uso')?.checked);

            let tituloGerado = "";
            if (tipo === 'premium') {
                tituloGerado = duracaoDias ? `${duracaoDias} dias de Matéria Premium! (${codigo})` : `Matéria Premium Vitalício! (${codigo})`;
            } else if (tipo === 'remover_premium') {
                tituloGerado = `Voltar para o plano Grátis (${codigo})`;
            } else {
                tituloGerado = `${descontoPorcentagem}% de desconto em qualquer apostila! (${codigo})`;
            }

            try {
                await db.collection("cupons_sistema").doc(codigo).set({
                    codigo,
                    tipo,
                    titulo: tituloGerado,
                    criadoEmMs: agoraMs,
                    expiraEmMs,
                    duracaoDias,
                    descontoPorcentagem,
                    limiteUsos,
                    permitirMultiplosUsos,
                    usosAtuais: 0,
                    ativoParaObter: true
                });

                definirStatus('status-cupom-admin', `Cupom '${codigo}' criado com sucesso.`);
                mostrarToast('success', `O cupom ${codigo} foi criado e já está disponível.`, { title: 'Cupom criado' });
                document.getElementById('adm-cupom-codigo').value = "";
                const chkMulti = document.getElementById('adm-cupom-multi-uso');
                if (chkMulti) chkMulti.checked = false;
                await carregarCuponsNoAdmin();
            } catch (e) {
                mostrarToast('error', e.message || 'Não foi possível criar o cupom.', { title: 'Erro ao criar cupom' });
            }
        }

        async function carregarCuponsNoAdmin() {
            const divCupons = document.getElementById('lista-admin-cupons');
            if (!divCupons) return;

            const snap = await db.collection("cupons_sistema").get();
            if (snap.empty) {
                divCupons.innerHTML = "<p style='color:#777;'>Nenhum cupom cadastrado.</p>";
                return;
            }

            const agora = Date.now();
            divCupons.replaceChildren();
            snap.docs.forEach(doc => {
                const c = doc.data();
                const vencido = c.expiraEmMs && agora > c.expiraEmMs;
                const esgotado = c.limiteUsos && (c.usosAtuais || 0) >= c.limiteUsos;
                const podeObter = c.ativoParaObter !== false && !vencido && !esgotado;

                let textoCron1 = "Sem prazo (Cron. 1)";
                if (c.expiraEmMs) {
                    const diasRest = Math.ceil((c.expiraEmMs - agora) / 86400000);
                    textoCron1 = diasRest > 0 ? `Expira em ${diasRest} dia(s)` : `Expirado`;
                }

                let textoDetalhe = c.tipo === 'premium'
                    ? (c.duracaoDias ? `Cron. 2: ${c.duracaoDias} dias após ativar` : `Cron. 2: Vitalício`)
                    : c.tipo === 'remover_premium'
                        ? 'Remove Premium (volta ao Grátis)'
                        : `Desconto: ${c.descontoPorcentagem}% OFF`;

                let textoLimite = c.limiteUsos ? `${c.usosAtuais || 0}/${c.limiteUsos} usos` : `${c.usosAtuais || 0} usos (Ilimitado)`;
                let textoModoUso = c.permitirMultiplosUsos ? 'Vários usos/usuário' : '1 uso/usuário';

                const card = document.createElement('div');
                card.style.cssText = `display:flex; justify-content:space-between; align-items:center; padding:10px; border:1px solid #ddd; border-radius:8px; margin-bottom:8px; background:${podeObter ? '#fff' : '#f5f5f5'};`;

                const info = document.createElement('div');
                const codigoEl = document.createElement('strong');
                codigoEl.style.cssText = 'font-size:15px; color:var(--marrom-header);';
                codigoEl.textContent = c.codigo || '';
                const tituloEl = document.createElement('span');
                tituloEl.textContent = c.titulo || '';
                info.append(codigoEl, document.createTextNode(' — '), tituloEl, document.createElement('br'));

                const metaEl = document.createElement('span');
                metaEl.style.cssText = 'font-size:11px; color:#555; font-weight:600;';
                metaEl.textContent = `⏳ ${textoCron1} | ⚡ ${textoDetalhe} | 👥 ${textoLimite} | 🔁 ${textoModoUso}`;
                info.append(metaEl, document.createElement('br'));

                const statusEl = document.createElement('span');
                statusEl.style.cssText = `font-size:11px; color:${podeObter ? '#2E6F40' : '#C9302C'}; font-weight:700;`;
                statusEl.textContent = podeObter
                    ? '● Obtenção Ativa'
                    : `○ Obtenção Bloqueada (${vencido ? 'Tempo Esgotado' : esgotado ? 'Limite Atingido' : 'Desativado'})`;
                info.append(statusEl);

                const acoes = document.createElement('div');
                acoes.style.cssText = 'display:flex; gap:6px;';

                const btnToggle = document.createElement('button');
                btnToggle.type = 'button';
                btnToggle.style.cssText = 'padding:6px 10px; border-radius:6px; border:1px solid #888; cursor:pointer; font-weight:700; font-size:12px;';
                btnToggle.textContent = c.ativoParaObter !== false ? 'Desativar Obtenção' : 'Ativar Obtenção';
                btnToggle.onclick = () => alternarObtencaoCupom(c.codigo, c.ativoParaObter !== false);

                const btnDel = document.createElement('button');
                btnDel.type = 'button';
                btnDel.style.cssText = 'padding:6px 10px; border-radius:6px; border:none; background:#C9302C; color:#fff; cursor:pointer; font-weight:700; font-size:12px;';
                btnDel.textContent = 'Excluir';
                btnDel.onclick = () => excluirItemBanco('cupons_sistema', c.codigo);

                acoes.append(btnToggle, btnDel);
                card.append(info, acoes);
                divCupons.appendChild(card);
            });
        }

        async function alternarObtencaoCupom(codigo, estadoAtual) {
            try {
                await db.collection("cupons_sistema").doc(codigo).update({ ativoParaObter: !estadoAtual });
                mostrarToast('success', `A obtenção do cupom ${codigo} foi ${estadoAtual ? 'desativada' : 'ativada'}.`, { title: 'Cupom atualizado' });
                await carregarCuponsNoAdmin();
            } catch (error) {
                mostrarToast('error', error.message, { title: 'Erro ao atualizar cupom' });
            }
        }

        window.addEventListener('DOMContentLoaded', () => {
            carregarListasAdmin();
            carregarBancosAdmin();
            carregarCuponsNoAdmin();
        });

        navegarAdmin(secaoAdminAtual(), false);

        async function importarPlanilhaCSV() {
            if (importandoCSV) return;
            if (!validarCamposObrigatorios([['adm-csv-bankid', 'ID do banco de questões'], ['adm-sim-csv', 'Arquivo CSV']])) return;
            const input = document.getElementById('adm-sim-csv');
            const bankId = document.getElementById('adm-csv-bankid').value.trim();
            const mode = document.getElementById('adm-csv-mode').value;
            const encoding = document.getElementById('adm-csv-encoding').value;
            const status = document.getElementById('status-importacao-csv');
            if (!input.files.length || !bankId) return mostrarToast('warning', 'Informe o ID do banco de questões e selecione um arquivo CSV.', { title: 'Importação incompleta' });
            if (bankId.length > 120) return mostrarToast('warning', 'O ID do banco deve ter no máximo 120 caracteres.', { title: 'ID muito longo' });

            importandoCSV = true;
            try {
                status.innerText = 'Lendo e validando a planilha...';
                if (!window.Papa) throw new Error('O leitor de CSV não carregou. Atualize a página.');
                const arquivo = new TextDecoder(encoding, { fatal: true }).decode(await input.files[0].arrayBuffer());
                const { data: linhas, errors } = window.Papa.parse(arquivo, { skipEmptyLines: 'greedy' });
                const erroCSV = errors.find(error => error.code !== 'UndetectableDelimiter');
                if (erroCSV) throw new Error(`CSV inválido na linha ${(erroCSV.row ?? 0) + 1}.`);
                const temCabecalho = String(linhas[0]?.[0] ?? '').toLowerCase().includes('enunciado');
                const indiceBlocoCabecalho = temCabecalho
                    ? linhas[0].findIndex(campo => String(campo).trim().toLowerCase() === 'bloco')
                    : -1;
                const colunaBloco = indiceBlocoCabecalho >= 0 ? indiceBlocoCabecalho : 13;
                const { data: bancoExistente, error: loadError } = await window.supabase
                    .from('question_banks')
                    .select('id,updated_at,questoes')
                    .eq('id', bankId)
                    .maybeSingle();
                if (loadError) throw loadError;
                const novasQuestoes = linhas.flatMap((linha, index) => {
                    if (!String(linha[0] || '').trim()) return [];
                    if (index === 0 && temCabecalho) return [];
                    if (!String(linha[1] || '').trim()) throw new Error(`Informe a alternativa correta na linha ${index + 1}.`);
                    const legacy = {
                        Enunciado: String(linha[0] || '').trim(),
                        Alternativa_Correta: String(linha[1] || '').trim(),
                        Incorreta_1: String(linha[2] || '').trim(),
                        Incorreta_2: String(linha[3] || '').trim(),
                        Incorreta_3: String(linha[4] || '').trim(),
                        Incorreta_4: String(linha[5] || '').trim(),
                        Explicacao: String(linha[6] || '').trim(),
                        dificuldade: String(linha[7] || '').trim(),
                        assunto: String(linha[8] || '').trim(),
                        subsecao: String(linha[9] || '').trim(),
                        secao: String(linha[10] || '').trim(),
                        capitulo: String(linha[11] || '').trim(),
                        modulo: String(linha[12] || '').trim(),
                        bloco: String(linha[colunaBloco] ?? '').trim()
                    };
                    return [{
                        id: crypto.randomUUID(), enunciado: legacy.Enunciado, comentario: legacy.Explicacao,
                        dificuldade: legacy.dificuldade || null, assunto: legacy.assunto || null,
                        subsecao: legacy.subsecao || null, secao: legacy.secao || null,
                        capitulo: legacy.capitulo || null, modulo: legacy.modulo || null,
                        bloco: legacy.bloco || null, status: 'publicado', metadata: legacy
                    }];
                });
                if (!novasQuestoes.length) {
                    definirStatus('status-importacao-csv', 'Nenhuma questão válida encontrada.', 'warning');
                    mostrarToast('warning', 'O arquivo não contém questões válidas para importar.', { title: 'Nenhuma questão encontrada' });
                    return;
                }
                const bancoAtual = (mode === 'append' && bancoExistente) ? (bancoExistente.questoes || []) : [];
                const questoes = [...bancoAtual, ...novasQuestoes];
                const agora = new Date().toISOString();
                status.innerText = `Salvando ${questoes.length} questões no banco “${bankId}”...`;
                if (bancoExistente) {
                    const { data: saved, error } = await window.supabase
                        .from('question_banks')
                        .update({ questoes, updated_at: agora })
                        .eq('id', bankId)
                        .eq('updated_at', bancoExistente.updated_at)
                        .select('id')
                        .maybeSingle();
                    if (error) throw error;
                    if (!saved) throw new Error('O banco de questões foi alterado durante a importação. Tente novamente.');
                } else {
                    const { error } = await window.supabase
                        .from('question_banks')
                        .insert({ id: bankId, questoes, created_by: auth.currentUser?.uid || null, updated_at: agora });
                    if (error) throw error;
                }
                input.value = '';
                const selectBanco = document.getElementById('adm-sim-banco');
                const bancoSelecionadoAtual = selectBanco?.value || '';
                definirStatus('status-importacao-csv', `Banco “${bankId}” ${bancoExistente ? 'atualizado' : 'criado'}: ${novasQuestoes.length} questões importadas. Total: ${questoes.length}.`);
                mostrarToast('success', `Banco “${bankId}” salvo com ${questoes.length} questões.`, { title: 'Importação concluída' });
                await Promise.all([carregarListasAdmin(), carregarBancosAdmin()]);
                if (bancoSelecionadoAtual === bankId) {
                    preencherFiltrosQuestoes(questoes, filtrosSelecionados());
                }
                sincronizarPortal('simulados');
            } catch (error) {
                definirStatus('status-importacao-csv', error.message, 'error');
                mostrarToast('error', error.message, { title: 'Erro ao importar questões' });
            } finally {
                importandoCSV = false;
            }
        }
async function carregarTagsAdmin() {
    const tipo = document.getElementById('adm-tag-tipo').value;
    const token = ++carregamentoTagsAdmin;
    const conteudoSelect = document.getElementById('adm-tag-conteudo');
    const selecionado = conteudoSelect.value;
    document.getElementById('adm-tags-vincular').disabled = true;
    definirStatus('status-tags', 'Carregando tags...');
    try {
        const [tags, conteudos] = await Promise.all([
            window.supabase.from('content_tags').select('id,nome,tipo').eq('tipo', tipo).order('nome'),
            window.supabase.from(tipo === 'apostila' ? 'apostilas' : 'simulados').select('id,titulo,slug,descricao,tags').order('titulo'),
        ]);
        if (token !== carregamentoTagsAdmin) return;
        if (tags.error || conteudos.error) throw tags.error || conteudos.error;
        tagsAdmin = tags.data || [];
        conteudosTagsAdmin = conteudos.data || [];
        const lista = document.getElementById('lista-admin-tags');
        lista.replaceChildren();
        if (!tagsAdmin.length) lista.textContent = 'Nenhuma tag cadastrada para este tipo.';
        tagsAdmin.forEach(tag => {
            const item = document.createElement('div');
            item.className = 'admin-tag-row';
            const nome = document.createElement('input');
            nome.value = tag.nome;
            nome.maxLength = 80;
            nome.setAttribute('aria-label', `Nome da tag ${tag.nome}`);
            const editar = document.createElement('button');
            editar.className = 'admin-secondary-button';
            editar.textContent = 'Salvar';
            editar.onclick = () => alterarTagAdmin(tag, nome.value, item);
            const excluir = document.createElement('button');
            excluir.className = 'admin-secondary-button';
            excluir.textContent = 'Excluir';
            excluir.onclick = () => alterarTagAdmin(tag, null, item);
            item.append(nome, editar, excluir);
            lista.appendChild(item);
        });
        conteudoSelect.replaceChildren(new Option('Selecione...', ''));
        conteudosTagsAdmin.forEach(item => conteudoSelect.add(new Option(`${item.titulo} · ${item.descricao || item.slug}`, item.id)));
        if (!conteudosTagsAdmin.length) conteudoSelect.options[0].text = 'Nenhum conteúdo cadastrado';
        conteudoSelect.value = conteudosTagsAdmin.some(item => item.id === selecionado) ? selecionado : '';
        selecionarConteudoTagsAdmin();
        definirStatus('status-tags');
    } catch (error) {
        if (token !== carregamentoTagsAdmin) return;
        tagsAdmin = [];
        conteudosTagsAdmin = [];
        conteudoSelect.replaceChildren(new Option('Selecione...', ''));
        document.getElementById('adm-tags-opcoes').replaceChildren();
        definirStatus('status-tags', error.message || 'Erro ao carregar tags.', 'error');
    }
}

function selecionarConteudoTagsAdmin() {
    const item = conteudosTagsAdmin.find(row => row.id === document.getElementById('adm-tag-conteudo').value);
    const opcoes = document.getElementById('adm-tags-opcoes');
    opcoes.replaceChildren();
    tagsAdmin.forEach(tag => {
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.value = tag.nome;
        input.checked = Boolean(item?.tags?.includes(tag.nome));
        input.disabled = !item;
        label.append(input, document.createTextNode(tag.nome));
        opcoes.appendChild(label);
    });
    document.getElementById('adm-tags-vincular').disabled = !item;
}

async function criarTagAdmin() {
    const nome = document.getElementById('adm-tag-nome').value.trim().toUpperCase();
    if (!nome || nome.length > 80) return definirStatus('status-tags', 'Informe um nome com at\u00e9 80 caracteres.', 'error');
    const button = document.getElementById('adm-tag-criar');
    button.disabled = true;
    try {
        const { error } = await window.supabase.from('content_tags').insert({ nome, tipo: document.getElementById('adm-tag-tipo').value });
        if (error) throw error;
        document.getElementById('adm-tag-nome').value = '';
        await carregarTagsAdmin();
        definirStatus('status-tags', 'Tag criada com sucesso.');
    } catch (error) {
        definirStatus('status-tags', error.code === '23505' ? 'J\u00e1 existe uma tag com este nome para este tipo.' : error.message, 'error');
    } finally { button.disabled = false; }
}

async function salvarTagsConteudoAdmin() {
    const id = document.getElementById('adm-tag-conteudo').value;
    const tipo = document.getElementById('adm-tag-tipo').value;
    const item = conteudosTagsAdmin.find(row => row.id === id);
    if (!item) return;
    const tags = [...document.querySelectorAll('#adm-tags-opcoes input:checked')].map(input => input.value);
    // Keep any existing legacy tags that are not represented in the registry.
    const preservadas = (item.tags || []).filter(nome => !tagsAdmin.some(tag => tag.nome === nome));
    const button = document.getElementById('adm-tags-vincular');
    button.disabled = true;
    try {
        const { error } = await window.supabase.from(tipo === 'apostila' ? 'apostilas' : 'simulados')
            .update({ tags: [...new Set([...preservadas, ...tags])] }).eq('id', id).select('id').single();
        if (error) throw error;
        await carregarTagsAdmin();
        definirStatus('status-tags', 'Tags do conte\u00fado salvas.');
        sincronizarPortal(tipo === 'apostila' ? 'apostilas' : 'simulados');
    } catch (error) { definirStatus('status-tags', error.message, 'error'); }
    finally { button.disabled = !document.getElementById('adm-tag-conteudo').value; }
}
async function carregarTagsFormularioAdmin(tipo, selecionadas) {
    const select = document.getElementById(tipo === 'apostila' ? 'adm-ap-tags' : 'adm-sim-tags');
    if (!select) return;
    const token = String(Number(select.dataset.request || 0) + 1);
    select.dataset.request = token;
    const atuais = selecionadas || [...select.selectedOptions].map(option => option.value);
    select.disabled = true;
    try {
        const { data, error } = await window.supabase.from('content_tags').select('nome').eq('tipo', tipo).order('nome');
        if (select.dataset.request !== token) return;
        if (error) throw error;
        const nomes = [...new Set([...(data || []).map(tag => tag.nome), ...atuais])];
        select.replaceChildren();
        nomes.forEach(nome => select.add(new Option(nome, nome, false, atuais.includes(nome))));
        if (!nomes.length) {
            const option = new Option('Cadastre uma tag na aba Tags', '');
            option.disabled = true;
            select.add(option);
        }
        select.disabled = false;
        select.removeAttribute('aria-invalid');
    } catch (error) {
        if (select.dataset.request !== token) return;
        select.replaceChildren(new Option('Erro ao carregar tags. Reabra esta aba.', ''));
        definirStatus(tipo === 'apostila' ? 'status-ap' : 'status-sim', error.message, 'error');
    }
}
        async function alterarTagAdmin(tag, nome, linha) {
    const novoNome = nome === null ? null : nome.trim().toUpperCase();
    if (novoNome !== null && (!novoNome || novoNome.length > 80)) {
        return definirStatus('status-tags', 'Informe um nome com at\u00e9 80 caracteres.', 'error');
    }
    if (novoNome === null && !await confirmarAcao({
        title: 'Excluir tag?',
        message: `A tag "${tag.nome}" ser\u00e1 removida dos conte\u00fados vinculados. Os conte\u00fados ser\u00e3o mantidos.`,
        confirmLabel: 'Excluir tag', tone: 'danger',
    })) return;
    const controles = [...linha.querySelectorAll('input, button')];
    controles.forEach(element => { element.disabled = true; });
    try {
        const { error } = await window.supabase.rpc('manage_content_tag', { p_id: tag.id, p_nome: novoNome });
        if (error) throw error;
        const select = document.getElementById(tag.tipo === 'apostila' ? 'adm-ap-tags' : 'adm-sim-tags');
        const selecionadas = [...select.selectedOptions].map(option => option.value)
            .flatMap(valor => valor === tag.nome ? (novoNome === null ? [] : [novoNome]) : [valor]);
        await carregarTagsAdmin();
        await carregarTagsFormularioAdmin(tag.tipo, selecionadas);
        sincronizarPortal(tag.tipo === 'apostila' ? 'apostilas' : 'simulados');
        definirStatus('status-tags', novoNome === null ? 'Tag exclu\u00edda.' : 'Tag atualizada.');
    } catch (error) {
        definirStatus('status-tags', error.code === '23505' ? 'J\u00e1 existe uma tag com este nome para este tipo.' : error.message, 'error');
    } finally { controles.forEach(element => { element.disabled = false; }); }
}

/* =========================================================
   EDITOR DA PÁGINA PÚBLICA DO SIMULADO (SEO E CONTEÚDO)
   ========================================================= */
function urlPublicaSimulado(slug) {
    const cleanSlug = String(slug || '').trim();
    if (!cleanSlug) return '';
    try {
        const route = window.parent?.portalRouteUrl?.(`/simulado/${cleanSlug}`) || window.portalRouteUrl?.(`/simulado/${cleanSlug}`);
        if (route) return new URL(route, window.location.origin).href;
    } catch (_) { /* fallback abaixo */ }
    return new URL(`/simulado/${encodeURIComponent(cleanSlug)}`, window.location.origin).href;
}

function resolverCapaPublicaAdmin(imagemPath) {
    const path = String(imagemPath || '').trim();
    if (!path) return '';
    if (/^https?:\/\//i.test(path)) return path;
    try {
        return window.supabase.storage.from('apostila-capas').getPublicUrl(path).data?.publicUrl || path;
    } catch (_) {
        return path;
    }
}

function extrairQuestaoTesteSegura(questao) {
    if (!questao || typeof questao !== 'object') return null;
    const meta = questao.metadata && typeof questao.metadata === 'object' ? questao.metadata : {};
    const enunciado = String(questao.enunciado || meta.Enunciado || meta.enunciado || '').trim();
    const correta = String(questao.correta || meta.Alternativa_Correta || meta.Correta || meta.correta || '').trim();
    const incorretas = Array.isArray(questao.incorretas)
        ? questao.incorretas.map(item => String(item || '').trim()).filter(Boolean)
        : [
            meta.Incorreta_1 || meta.incorreta_1 || meta.Incorreta1,
            meta.Incorreta_2 || meta.incorreta_2 || meta.Incorreta2,
            meta.Incorreta_3 || meta.incorreta_3 || meta.Incorreta3,
            meta.Incorreta_4 || meta.incorreta_4 || meta.Incorreta4,
        ].map(item => String(item || '').trim()).filter(Boolean);
    const justificativa = String(
        questao.justificativa || questao.comentario || meta.Explicacao || meta.Justificativa || meta.justificativa || ''
    ).trim();
    if (!enunciado || !correta) return null;
    return {
        id: String(questao.id || '').trim(),
        enunciado,
        correta,
        incorretas,
        justificativa,
    };
}

function formatarHorasPadrao(minutos) {
    const total = Number(minutos) || 60;
    const horas = total / 60;
    if (Number.isInteger(horas)) return String(horas);
    return horas.toFixed(1).replace('.', ',');
}

function formatarTopicosParaEditor(topicos) {
    if (!Array.isArray(topicos)) return '';
    return topicos
        .map(item => {
            if (typeof item === 'string') return item.trim();
            if (!item || typeof item !== 'object') return '';
            const sigla = String(item.sigla || '').trim();
            const desc = String(item.descricao || '').trim();
            return sigla && desc ? `${sigla}: ${desc}` : (sigla || desc);
        })
        .filter(Boolean)
        .join('\n');
}

function lerTopicosDoEditor(texto) {
    return String(texto || '')
        .split(/\r?\n/)
        .map(linha => linha.trim())
        .filter(Boolean)
        .map(linha => {
            const idx = linha.indexOf(':');
            if (idx > 0 && idx <= 24) {
                return {
                    sigla: linha.slice(0, idx).trim(),
                    descricao: linha.slice(idx + 1).trim(),
                };
            }
            return { sigla: '', descricao: linha };
        });
}

function atualizarSelectSimuladosPagina(idPreferido = null) {
    const select = document.getElementById('adm-pag-simulado');
    if (!select) return;
    const atual = idPreferido ?? select.value;
    select.replaceChildren(
        new Option('Selecione um simulado...', ''),
        ...simuladosAdminCache.map(sim =>
            new Option(`${sim.titulo}${sim.descricao ? ` — ${sim.descricao}` : ''} (/simulado/${sim.slug})`, sim.id)
        )
    );
    if (atual && simuladosAdminCache.some(sim => sim.id === atual)) {
        select.value = atual;
    } else if (!atual) {
        select.value = '';
    }
}

async function abrirEditorPaginaSimulado(id) {
    navegarAdmin('pagina');
    atualizarSelectSimuladosPagina(id);
    await selecionarSimuladoPagina();
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

function atualizarPreviewQuestaoTeste() {
    const box = document.getElementById('adm-pag-questao-preview');
    const enunEl = document.getElementById('adm-pag-questao-preview-enunciado');
    const corretaEl = document.getElementById('adm-pag-questao-preview-correta');
    const justEl = document.getElementById('adm-pag-questao-preview-justificativa');
    if (!box) return;
    if (!questaoTesteSelecionada) {
        box.hidden = true;
        return;
    }
    box.hidden = false;
    enunEl.textContent = questaoTesteSelecionada.enunciado;
    corretaEl.textContent = `Correta: ${questaoTesteSelecionada.correta} (${questaoTesteSelecionada.incorretas.length} incorreta${questaoTesteSelecionada.incorretas.length === 1 ? '' : 's'})`;
    justEl.textContent = questaoTesteSelecionada.justificativa
        ? `Justificativa: ${questaoTesteSelecionada.justificativa}`
        : 'Sem justificativa cadastrada nesta questão.';
}

function renderizarOpcoesQuestaoTeste() {
    const select = document.getElementById('adm-pag-questao-select');
    const hint = document.getElementById('adm-pag-questao-hint');
    const busca = String(document.getElementById('adm-pag-questao-busca')?.value || '').trim().toLowerCase();
    if (!select) return;

    const origem = questoesFiltradasPagina.length ? questoesFiltradasPagina : questoesBancoPagina;
    const filtradas = busca
        ? origem.filter(q => {
            const texto = [
                q.id,
                q.enunciado || q.metadata?.Enunciado,
                q.bloco ?? q.metadata?.bloco,
                q.assunto ?? q.metadata?.assunto,
            ].join(' ').toLowerCase();
            return texto.includes(busca);
        })
        : origem;

    const limite = 200;
    const visiveis = filtradas.slice(0, limite);
    const idAtual = questaoTesteSelecionada?.id || '';
    if (idAtual && !visiveis.some(q => q.id === idAtual)) {
        const encontrada = questoesBancoPagina.find(q => q.id === idAtual);
        if (encontrada) visiveis.unshift(encontrada);
    }

    select.replaceChildren(new Option('Nenhuma questão de teste selecionada', ''));
    visiveis.forEach((q, idx) => {
        const enun = String(q.enunciado || q.metadata?.Enunciado || '').replace(/\s+/g, ' ').trim();
        const resumo = enun.length > 92 ? `${enun.slice(0, 92)}…` : enun;
        const bloco = valorTaxonomia(q, 'bloco');
        const prefixoBloco = bloco ? `[Bloco ${bloco}] ` : '';
        const idCurto = String(q.id || '').slice(0, 8);
        select.add(new Option(`#${idx + 1} ${prefixoBloco}${resumo} (${idCurto})`, q.id));
    });

    if (idAtual && [...select.options].some(opt => opt.value === idAtual)) {
        select.value = idAtual;
    } else {
        select.value = '';
    }

    if (hint) {
        if (!origem.length) {
            hint.textContent = 'Este simulado ainda não possui questões no banco vinculado.';
        } else if (filtradas.length > limite) {
            hint.textContent = `Mostrando ${limite} de ${filtradas.length} questões. Use o campo de busca acima para localizar uma questão específica.`;
        } else {
            hint.textContent = `${filtradas.length} questão(ões) disponível(is) para seleção.`;
        }
    }
}

function selecionarQuestaoTesteLista() {
    const select = document.getElementById('adm-pag-questao-select');
    const idInput = document.getElementById('adm-pag-questao-id');
    const id = select?.value || '';
    if (!id) {
        questaoTesteSelecionada = null;
        if (idInput) idInput.value = '';
        atualizarPreviewQuestaoTeste();
        return;
    }
    const encontrada = questoesBancoPagina.find(q => q.id === id);
    if (!encontrada) return;
    questaoTesteSelecionada = extrairQuestaoTesteSegura(encontrada);
    if (idInput) idInput.value = id;
    atualizarPreviewQuestaoTeste();
}

function aplicarIdQuestaoTesteManual() {
    const idInput = document.getElementById('adm-pag-questao-id');
    const id = String(idInput?.value || '').trim();
    if (!id) {
        limparQuestaoTestePagina();
        return;
    }
    const encontrada = questoesBancoPagina.find(q => String(q.id || '').trim() === id);
    if (!encontrada) {
        mostrarToast('warning', 'Nenhuma questão com este ID foi encontrada no banco vinculado a este simulado.', { title: 'ID não encontrado' });
        return;
    }
    questaoTesteSelecionada = extrairQuestaoTesteSegura(encontrada);
    renderizarOpcoesQuestaoTeste();
    atualizarPreviewQuestaoTeste();
    mostrarToast('success', 'Questão de teste selecionada pelo ID.', { title: 'Questão localizada' });
}

function limparQuestaoTestePagina() {
    questaoTesteSelecionada = null;
    const select = document.getElementById('adm-pag-questao-select');
    const idInput = document.getElementById('adm-pag-questao-id');
    if (select) select.value = '';
    if (idInput) idInput.value = '';
    atualizarPreviewQuestaoTeste();
}

async function selecionarSimuladoPagina() {
    const select = document.getElementById('adm-pag-simulado');
    const id = select?.value || '';
    const token = ++requisicaoPaginaSimulado;
    const resumoBox = document.getElementById('adm-pag-resumo');
    const editorBox = document.getElementById('adm-pag-editor');
    const urlInput = document.getElementById('adm-pag-url');
    const btnCopiar = document.getElementById('btn-pag-copiar-url');
    const btnAbrir = document.getElementById('btn-pag-abrir-url');
    definirStatus('status-pagina-sim');

    if (!id) {
        simuladoPaginaAtual = null;
        questoesBancoPagina = [];
        questoesFiltradasPagina = [];
        questaoTesteSelecionada = null;
        if (resumoBox) resumoBox.hidden = true;
        if (editorBox) editorBox.hidden = true;
        if (urlInput) urlInput.value = '';
        if (btnCopiar) btnCopiar.disabled = true;
        if (btnAbrir) btnAbrir.disabled = true;
        return;
    }

    definirStatus('status-pagina-sim', 'Carregando dados e banco de questões...');
    try {
        const { data, error } = await window.supabase
            .from('simulados')
            .select(window.materiaContent.simuladoColumns)
            .eq('id', id)
            .single();
        if (token !== requisicaoPaginaSimulado) return;
        if (error) throw error;

        let questoes = [];
        try {
            questoes = data.question_bank_id
                ? await carregarQuestoesDoBanco(data.question_bank_id)
                : await carregarBancoQuestoes(data.id);
        } catch (_) {
            questoes = [];
        }
        if (token !== requisicaoPaginaSimulado) return;

        simuladoPaginaAtual = data;
        questoesBancoPagina = questoes || [];
        const filtros = Object.entries(data.configuracao?.filtros || {})
            .filter(([, valor]) => Array.isArray(valor) ? valor.length : Boolean(valor));
        questoesFiltradasPagina = filtros.length
            ? questoesBancoPagina.filter(q => filtros.every(([campo, valor]) => correspondeFiltro(q, campo, valor)))
            : questoesBancoPagina;

        const urlPublica = urlPublicaSimulado(data.slug);
        if (urlInput) urlInput.value = urlPublica;
        if (btnCopiar) btnCopiar.disabled = false;
        if (btnAbrir) btnAbrir.disabled = false;

        const capaImg = document.getElementById('adm-pag-resumo-capa');
        const capaUrl = resolverCapaPublicaAdmin(data.imagem_path);
        if (capaImg) {
            capaImg.hidden = !capaUrl;
            if (capaUrl) capaImg.src = capaUrl;
            else capaImg.removeAttribute('src');
        }
        document.getElementById('adm-pag-resumo-titulo').textContent = data.titulo || '';
        document.getElementById('adm-pag-resumo-desc').textContent = data.descricao || 'Sem descrição cadastrada';
        document.getElementById('adm-pag-resumo-info').textContent = `${data.quantidade_questoes || 0} questões ativas · ${data.duracao_minutos || 60} min · Status: ${data.status}`;
        if (resumoBox) resumoBox.hidden = false;
        if (editorBox) editorBox.hidden = false;

        const pagina = data.configuracao?.pagina || {};
        const blocosDetectados = new Set(
            (questoesFiltradasPagina.length ? questoesFiltradasPagina : questoesBancoPagina)
                .map(q => valorTaxonomia(q, 'bloco'))
                .filter(Boolean)
        ).size;

        document.getElementById('adm-pag-apresentacao').value = pagina.texto_apresentacao || '';
        const inputTotal = document.getElementById('adm-pag-total-questoes');
        const inputBlocos = document.getElementById('adm-pag-blocos');
        const inputQtdProva = document.getElementById('adm-pag-questoes-prova');
        const inputHoras = document.getElementById('adm-pag-horas-prova');
        inputTotal.value = pagina.total_questoes_destaque ?? '';
        inputTotal.placeholder = `Padrão: ${data.quantidade_questoes || 0}`;
        inputBlocos.value = pagina.stat_blocos ?? '';
        inputBlocos.placeholder = `Padrão: ${blocosDetectados || 1}`;
        inputQtdProva.value = pagina.stat_questoes_prova ?? '';
        inputQtdProva.placeholder = `Padrão: ${blocosDetectados ? blocosDetectados * 20 : (data.quantidade_questoes || 20)}`;
        inputHoras.value = pagina.stat_horas_prova ?? '';
        inputHoras.placeholder = `Padrão: ${formatarHorasPadrao(data.duracao_minutos)}`;
        document.getElementById('adm-pag-topicos').value = formatarTopicosParaEditor(pagina.topicos_estudo);

        const buscaEl = document.getElementById('adm-pag-questao-busca');
        if (buscaEl) buscaEl.value = '';
        const idSalvo = String(pagina.questao_teste_id || pagina.questao_teste?.id || '').trim();
        const encontradaNoBanco = idSalvo ? questoesBancoPagina.find(q => q.id === idSalvo) : null;
        questaoTesteSelecionada = encontradaNoBanco
            ? extrairQuestaoTesteSegura(encontradaNoBanco)
            : extrairQuestaoTesteSegura(pagina.questao_teste);
        document.getElementById('adm-pag-questao-id').value = questaoTesteSelecionada?.id || idSalvo;
        renderizarOpcoesQuestaoTeste();
        atualizarPreviewQuestaoTeste();

        const depoimentos = Array.isArray(pagina.depoimentos) ? pagina.depoimentos : [];
        for (let i = 1; i <= 3; i++) {
            const dep = depoimentos[i - 1] || {};
            document.getElementById(`adm-pag-dep-nome-${i}`).value = dep.nome || '';
            document.getElementById(`adm-pag-dep-estrelas-${i}`).value = String(dep.estrelas || 5);
            document.getElementById(`adm-pag-dep-texto-${i}`).value = dep.texto || '';
        }
        definirStatus('status-pagina-sim');
    } catch (error) {
        if (token !== requisicaoPaginaSimulado) return;
        definirStatus('status-pagina-sim', error.message || 'Erro ao carregar página do simulado.', 'error');
        mostrarToast('error', error.message || 'Não foi possível carregar este simulado.', { title: 'Erro ao carregar' });
    }
}

async function salvarPaginaSimulado() {
    if (!simuladoPaginaAtual) {
        return mostrarToast('warning', 'Selecione um simulado antes de salvar a página.', { title: 'Simulado obrigatório' });
    }
    const id = simuladoPaginaAtual.id;
    const idManual = String(document.getElementById('adm-pag-questao-id')?.value || '').trim();
    if (idManual && (!questaoTesteSelecionada || questaoTesteSelecionada.id !== idManual)) {
        const encontrada = questoesBancoPagina.find(q => String(q.id || '').trim() === idManual);
        if (encontrada) {
            questaoTesteSelecionada = extrairQuestaoTesteSegura(encontrada);
        } else {
            return mostrarToast('warning', 'O ID informado para a questão de teste não foi encontrado no banco deste simulado.', { title: 'ID de questão inválido' });
        }
    }

    const depoimentos = [];
    for (let i = 1; i <= 3; i++) {
        const nome = document.getElementById(`adm-pag-dep-nome-${i}`)?.value.trim() || '';
        const estrelas = Math.min(5, Math.max(1, Number(document.getElementById(`adm-pag-dep-estrelas-${i}`)?.value) || 5));
        const texto = document.getElementById(`adm-pag-dep-texto-${i}`)?.value.trim() || '';
        if (nome || texto) depoimentos.push({ nome, estrelas, texto });
    }

    const pagina = {
        texto_apresentacao: (document.getElementById('adm-pag-apresentacao')?.value || '').trim(),
        total_questoes_destaque: (document.getElementById('adm-pag-total-questoes')?.value || '').trim(),
        stat_blocos: (document.getElementById('adm-pag-blocos')?.value || '').trim(),
        stat_questoes_prova: (document.getElementById('adm-pag-questoes-prova')?.value || '').trim(),
        stat_horas_prova: (document.getElementById('adm-pag-horas-prova')?.value || '').trim(),
        topicos_estudo: lerTopicosDoEditor(document.getElementById('adm-pag-topicos')?.value || ''),
        questao_teste_id: questaoTesteSelecionada?.id || '',
        questao_teste: questaoTesteSelecionada || null,
        depoimentos,
    };

    const novaConfiguracao = {
        ...(simuladoPaginaAtual.configuracao || {}),
        pagina,
    };

    definirStatus('status-pagina-sim', 'Salvando página do simulado...');
    const { error } = await window.supabase
        .from('simulados')
        .update({
            configuracao: novaConfiguracao,
            updated_at: new Date().toISOString(),
        })
        .eq('id', id)
        .select('id')
        .single();
    if (error) {
        definirStatus('status-pagina-sim', error.message, 'error');
        return mostrarToast('error', error.message, { title: 'Erro ao salvar página' });
    }

    simuladoPaginaAtual.configuracao = novaConfiguracao;
    if (document.getElementById('adm-sim-id')?.value === id) {
        configuracaoSimulado = novaConfiguracao;
    }
    definirStatus('status-pagina-sim', 'Página do simulado salva com sucesso.');
    mostrarToast('success', `Página de “${simuladoPaginaAtual.titulo}” atualizada com sucesso.`, { title: 'Página salva' });
    await carregarListasAdmin();
    sincronizarPortal('simulados');
}

async function copiarUrlPaginaSimulado() {
    const url = document.getElementById('adm-pag-url')?.value;
    if (!url) return;
    try {
        await navigator.clipboard.writeText(url);
        mostrarToast('success', 'Link copiado para a área de transferência.', { title: 'URL copiada' });
    } catch (_) {
        mostrarToast('info', url, { title: 'URL da página' });
    }
}

function abrirUrlPaginaSimulado() {
    const url = document.getElementById('adm-pag-url')?.value;
    if (!url) return;
    window.open(url, '_blank', 'noopener');
}

/* =========================================================
   QUESTÕES REPORTADAS (FILA E CORREÇÃO DIRETA NO BANCO)
   ========================================================= */
let questoesReportadasAdmin = [];
let questaoReportadaSelecionadaId = null;
let salvandoQuestaoReportada = false;

function atualizarBadgeReportadas(qtd) {
    const badge = document.getElementById('badge-admin-reportadas');
    if (!badge) return;
    const total = Number(qtd) || 0;
    badge.textContent = String(total);
    badge.hidden = total <= 0;
}

function extrairCamposQuestaoReportada(raw) {
    const q = raw && typeof raw === 'object' ? raw : {};
    const meta = q.metadata && typeof q.metadata === 'object' ? q.metadata : {};
    return {
        Enunciado: String(q.enunciado || meta.Enunciado || meta.enunciado || q.Enunciado || '').trim(),
        Alternativa_Correta: String(meta.Alternativa_Correta || meta.Correta || meta.correta || q.Alternativa_Correta || q.Correta || q.correta || '').trim(),
        Incorreta_1: String(meta.Incorreta_1 || meta.incorreta_1 || meta.Incorreta1 || q.Incorreta_1 || q.incorreta_1 || '').trim(),
        Incorreta_2: String(meta.Incorreta_2 || meta.incorreta_2 || meta.Incorreta2 || q.Incorreta_2 || q.incorreta_2 || '').trim(),
        Incorreta_3: String(meta.Incorreta_3 || meta.incorreta_3 || meta.Incorreta3 || q.Incorreta_3 || q.incorreta_3 || '').trim(),
        Incorreta_4: String(meta.Incorreta_4 || meta.incorreta_4 || meta.Incorreta4 || q.Incorreta_4 || q.incorreta_4 || '').trim(),
        Explicacao: String(q.comentario || meta.Explicacao || meta.Justificativa || meta.justificativa || q.Explicacao || '').trim(),
        dificuldade: String(q.dificuldade || meta.dificuldade || '').trim(),
        assunto: String(q.assunto || meta.assunto || '').trim(),
        subsecao: String(q.subsecao || meta.subsecao || '').trim(),
        secao: String(q.secao || meta.secao || '').trim(),
        capitulo: String(q.capitulo || meta.capitulo || '').trim(),
        modulo: String(q.modulo || meta.modulo || '').trim(),
        bloco: String(q.bloco ?? meta.bloco ?? '').trim(),
    };
}

function formatarDataCurtaReport(iso) {
    if (!iso) return '';
    try {
        return new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
    } catch (_) {
        return '';
    }
}

async function carregarQuestoesReportadasAdmin() {
    const listEl = document.getElementById('lista-admin-reportadas');
    const filtroEl = document.getElementById('adm-rep-filtro-status');
    const tituloEl = document.getElementById('adm-rep-titulo-lista');
    const contadorEl = document.getElementById('adm-rep-contador');
    const status = filtroEl?.value || 'aberto';

    const titulosPorStatus = {
        aberto: 'Questões em aberto',
        resolvido: 'Questões resolvidas',
        descartado: 'Reports descartados',
    };
    if (tituloEl) tituloEl.textContent = titulosPorStatus[status] || 'Questões reportadas';
    if (listEl) listEl.textContent = 'Carregando...';

    if (!window.materiaReports?.list) {
        if (listEl) listEl.textContent = 'Serviço de reports indisponível.';
        return;
    }

    try {
        const lista = await window.materiaReports.list(status);
        questoesReportadasAdmin = Array.isArray(lista) ? lista : [];
        if (status === 'aberto') {
            atualizarBadgeReportadas(questoesReportadasAdmin.length);
        } else {
            window.materiaReports.list('aberto')
                .then(abertas => atualizarBadgeReportadas(Array.isArray(abertas) ? abertas.length : 0))
                .catch(() => {});
        }
        if (contadorEl) {
            const n = questoesReportadasAdmin.length;
            contadorEl.textContent = `${n} ${n === 1 ? 'questão' : 'questões'}`;
        }
        renderizarListaQuestoesReportadas();
        if (questaoReportadaSelecionadaId && questoesReportadasAdmin.some(item => item.question_id === questaoReportadaSelecionadaId)) {
            selecionarQuestaoReportada(questaoReportadaSelecionadaId);
        } else {
            limparEditorQuestaoReportada();
        }
    } catch (error) {
        console.error('Erro ao carregar questões reportadas:', error);
        if (listEl) {
            listEl.textContent = error?.message || 'Não foi possível carregar as questões reportadas.';
        }
    }
}

function renderizarListaQuestoesReportadas() {
    const listEl = document.getElementById('lista-admin-reportadas');
    if (!listEl) return;
    listEl.replaceChildren();

    if (!questoesReportadasAdmin.length) {
        const vazio = document.createElement('p');
        vazio.className = 'card-description';
        vazio.textContent = 'Nenhuma questão encontrada neste filtro.';
        listEl.appendChild(vazio);
        return;
    }

    questoesReportadasAdmin.forEach((item) => {
        const campos = extrairCamposQuestaoReportada(item.question);
        const card = document.createElement('div');
        card.className = 'admin-report-item' + (item.question_id === questaoReportadaSelecionadaId ? ' is-selected' : '');
        card.tabIndex = 0;
        card.setAttribute('role', 'button');
        card.onclick = () => selecionarQuestaoReportada(item.question_id);
        card.onkeydown = (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                selecionarQuestaoReportada(item.question_id);
            }
        };

        const top = document.createElement('div');
        top.className = 'admin-report-item-top';

        const pill = document.createElement('span');
        pill.className = 'admin-report-count-pill';
        const total = Number(item.total_reports) || 1;
        pill.textContent = `${total} ${total === 1 ? 'report' : 'reports'}`;

        const source = document.createElement('span');
        source.className = 'admin-report-source';
        const origem = item.question_bank_id
            ? `Banco: ${item.question_bank_id}`
            : (item.simulado_titulo || item.simulado_slug || 'Origem não vinculada');
        const dataTxt = formatarDataCurtaReport(item.ultimo_report_em);
        source.textContent = dataTxt ? `${origem} · ${dataTxt}` : origem;
        top.append(pill, source);

        const stem = document.createElement('p');
        stem.className = 'admin-report-stem';
        stem.textContent = campos.Enunciado || `(Questão ${item.question_id})`;

        card.append(top, stem);

        if (Array.isArray(item.motivos) && item.motivos.length) {
            const chips = document.createElement('div');
            chips.className = 'admin-report-chips';
            item.motivos.slice(0, 4).forEach((m) => {
                const chip = document.createElement('span');
                chip.className = 'admin-report-chip';
                chip.textContent = `${m.motivo} (${m.count})`;
                chips.appendChild(chip);
            });
            card.appendChild(chips);
        }

        if (Array.isArray(item.comentarios) && item.comentarios.length && item.comentarios[0]?.detalhes) {
            const preview = document.createElement('p');
            preview.className = 'admin-report-comment-preview';
            preview.textContent = `“${item.comentarios[0].detalhes}”`;
            card.appendChild(preview);
        }

        listEl.appendChild(card);
    });
}

function limparEditorQuestaoReportada() {
    questaoReportadaSelecionadaId = null;
    const vazio = document.getElementById('adm-rep-editor-vazio');
    const form = document.getElementById('adm-rep-editor-form');
    if (vazio) vazio.hidden = false;
    if (form) form.hidden = true;
    definirStatus('status-reportadas', '');
}

function selecionarQuestaoReportada(questionId) {
    const item = questoesReportadasAdmin.find(entry => entry.question_id === questionId);
    if (!item) {
        limparEditorQuestaoReportada();
        return;
    }
    questaoReportadaSelecionadaId = questionId;
    renderizarListaQuestoesReportadas();

    const vazio = document.getElementById('adm-rep-editor-vazio');
    const form = document.getElementById('adm-rep-editor-form');
    if (vazio) vazio.hidden = true;
    if (form) form.hidden = false;

    const metaBox = document.getElementById('adm-rep-meta-resumo');
    if (metaBox) {
        metaBox.replaceChildren();
        const total = Number(item.total_reports) || 1;
        const linha1 = document.createElement('div');
        const b1 = document.createElement('strong');
        b1.textContent = `${total} ${total === 1 ? 'report registrado' : 'reports registrados'}`;
        linha1.append(b1, document.createTextNode(item.ultimo_report_em ? ` · Último em ${formatarDataCurtaReport(item.ultimo_report_em)}` : ''));

        const linha2 = document.createElement('div');
        const origem = item.question_bank_id
            ? `Banco de questões: ${item.question_bank_id}`
            : (item.simulado_titulo ? `Simulado: ${item.simulado_titulo}` : 'Origem não vinculada');
        linha2.textContent = `${origem} · ID: ${item.question_id}`;
        metaBox.append(linha1, linha2);
    }

    const motivosBox = document.getElementById('adm-rep-motivos-box');
    if (motivosBox) {
        motivosBox.replaceChildren();
        (item.motivos || []).forEach((m) => {
            const chip = document.createElement('span');
            chip.className = 'admin-report-chip';
            chip.textContent = `${m.motivo}: ${m.count}`;
            motivosBox.appendChild(chip);
        });
    }

    const comentariosBox = document.getElementById('adm-rep-comentarios-box');
    if (comentariosBox) {
        comentariosBox.replaceChildren();
        const comentarios = (item.comentarios || []).filter(c => c && c.detalhes);
        if (comentarios.length) {
            comentariosBox.hidden = false;
            const titulo = document.createElement('strong');
            titulo.textContent = 'Comentários enviados pelos estudantes';
            const ul = document.createElement('ul');
            comentarios.forEach((c) => {
                const li = document.createElement('li');
                const prefixo = c.motivo ? `[${c.motivo}] ` : '';
                li.textContent = `${prefixo}${c.detalhes}`;
                ul.appendChild(li);
            });
            comentariosBox.append(titulo, ul);
        } else {
            comentariosBox.hidden = true;
        }
    }

    const ausenteEl = document.getElementById('adm-rep-alerta-ausente');
    const camposWrap = document.getElementById('adm-rep-campos-edicao');
    const btnSalvar = document.getElementById('btn-adm-rep-salvar');
    const btnExcluir = document.getElementById('btn-adm-rep-excluir');
    const missing = item.question_missing === true;
    if (ausenteEl) ausenteEl.hidden = !missing;
    if (camposWrap) camposWrap.hidden = missing;
    if (btnSalvar) btnSalvar.disabled = missing;
    if (btnExcluir) btnExcluir.disabled = missing;

    const campos = extrairCamposQuestaoReportada(item.question);
    const setVal = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.value = val ?? '';
    };
    setVal('adm-rep-enunciado', campos.Enunciado);
    setVal('adm-rep-correta', campos.Alternativa_Correta);
    setVal('adm-rep-inc-1', campos.Incorreta_1);
    setVal('adm-rep-inc-2', campos.Incorreta_2);
    setVal('adm-rep-inc-3', campos.Incorreta_3);
    setVal('adm-rep-inc-4', campos.Incorreta_4);
    setVal('adm-rep-explicacao', campos.Explicacao);
    setVal('adm-rep-dificuldade', campos.dificuldade);
    setVal('adm-rep-assunto', campos.assunto);
    setVal('adm-rep-subsecao', campos.subsecao);
    setVal('adm-rep-secao', campos.secao);
    setVal('adm-rep-capitulo', campos.capitulo);
    setVal('adm-rep-modulo', campos.modulo);
    setVal('adm-rep-bloco', campos.bloco);
    definirStatus('status-reportadas', '');
}

async function salvarCorrecaoQuestaoReportada() {
    if (salvandoQuestaoReportada || !questaoReportadaSelecionadaId) return;
    const item = questoesReportadasAdmin.find(entry => entry.question_id === questaoReportadaSelecionadaId);
    if (!item) return;

    const getVal = (id) => (document.getElementById(id)?.value || '').trim();
    const questionData = {
        Enunciado: getVal('adm-rep-enunciado'),
        Alternativa_Correta: getVal('adm-rep-correta'),
        Incorreta_1: getVal('adm-rep-inc-1'),
        Incorreta_2: getVal('adm-rep-inc-2'),
        Incorreta_3: getVal('adm-rep-inc-3'),
        Incorreta_4: getVal('adm-rep-inc-4'),
        Explicacao: getVal('adm-rep-explicacao'),
        dificuldade: getVal('adm-rep-dificuldade'),
        assunto: getVal('adm-rep-assunto'),
        subsecao: getVal('adm-rep-subsecao'),
        secao: getVal('adm-rep-secao'),
        capitulo: getVal('adm-rep-capitulo'),
        modulo: getVal('adm-rep-modulo'),
        bloco: getVal('adm-rep-bloco'),
    };
    if (!questionData.Enunciado || !questionData.Alternativa_Correta) {
        mostrarToast('warning', 'Preencha pelo menos o Enunciado e a Alternativa correta.', { title: 'Campos obrigatórios' });
        return;
    }

    salvandoQuestaoReportada = true;
    definirStatus('status-reportadas', 'Salvando correção no banco de dados...');
    try {
        await window.materiaReports.resolve({
            questionId: item.question_id,
            questionBankId: item.question_bank_id || null,
            simuladoId: item.simulado_id || null,
            questionData,
            action: 'save',
        });
        definirStatus('status-reportadas', 'Questão corrigida no banco e report marcado como resolvido.');
        mostrarToast('success', 'A questão foi atualizada diretamente no banco de dados e o report foi resolvido.', { title: 'Questão corrigida' });
        questaoReportadaSelecionadaId = null;
        await carregarQuestoesReportadasAdmin();
        await carregarBancosAdmin();
        await carregarListasAdmin();
        sincronizarPortal('simulados');
    } catch (error) {
        console.error('Erro ao salvar correção da questão:', error);
        definirStatus('status-reportadas', error?.message || 'Erro ao salvar correção.', 'error');
        mostrarToast('error', error?.message || 'Não foi possível salvar a correção.', { title: 'Erro ao salvar' });
    } finally {
        salvandoQuestaoReportada = false;
    }
}

async function descartarQuestaoReportada() {
    if (salvandoQuestaoReportada || !questaoReportadaSelecionadaId) return;
    const item = questoesReportadasAdmin.find(entry => entry.question_id === questaoReportadaSelecionadaId);
    if (!item) return;

    salvandoQuestaoReportada = true;
    definirStatus('status-reportadas', 'Descartando report...');
    try {
        await window.materiaReports.resolve({
            questionId: item.question_id,
            questionBankId: item.question_bank_id || null,
            simuladoId: item.simulado_id || null,
            action: 'dismiss',
        });
        mostrarToast('info', 'Report descartado sem alterar a questão no banco.', { title: 'Report descartado' });
        questaoReportadaSelecionadaId = null;
        await carregarQuestoesReportadasAdmin();
    } catch (error) {
        console.error('Erro ao descartar report:', error);
        definirStatus('status-reportadas', error?.message || 'Erro ao descartar report.', 'error');
        mostrarToast('error', error?.message || 'Não foi possível descartar o report.', { title: 'Erro' });
    } finally {
        salvandoQuestaoReportada = false;
    }
}

async function excluirQuestaoReportada() {
    if (salvandoQuestaoReportada || !questaoReportadaSelecionadaId) return;
    const item = questoesReportadasAdmin.find(entry => entry.question_id === questaoReportadaSelecionadaId);
    if (!item) return;

    const confirmado = await confirmarAcao({
        title: 'Excluir questão do banco?',
        message: 'Esta ação removerá permanentemente a questão do banco de questões e atualizará os simulados vinculados.',
        confirmLabel: 'Excluir questão',
        tone: 'danger',
    });
    if (!confirmado) return;

    salvandoQuestaoReportada = true;
    definirStatus('status-reportadas', 'Removendo questão do banco...');
    try {
        await window.materiaReports.resolve({
            questionId: item.question_id,
            questionBankId: item.question_bank_id || null,
            simuladoId: item.simulado_id || null,
            action: 'delete',
        });
        mostrarToast('success', 'A questão foi removida do banco de dados e o report foi encerrado.', { title: 'Questão excluída' });
        questaoReportadaSelecionadaId = null;
        await carregarQuestoesReportadasAdmin();
        await carregarBancosAdmin();
        await carregarListasAdmin();
        sincronizarPortal('simulados');
    } catch (error) {
        console.error('Erro ao excluir questão reportada:', error);
        definirStatus('status-reportadas', error?.message || 'Erro ao excluir questão.', 'error');
        mostrarToast('error', error?.message || 'Não foi possível excluir a questão.', { title: 'Erro ao excluir' });
    } finally {
        salvandoQuestaoReportada = false;
    }
}

/* =========================================================
   MODO MANUTENÇÃO (AGENDAMENTO, AVISO E ATIVAÇÃO IMEDIATA)
   ========================================================= */
let estadoManutencaoAdmin = null;
let salvandoManutencaoAdmin = false;

function paraDatetimeLocalInput(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatarDataHoraBrAdmin(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.toLocaleDateString('pt-BR')} às ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
}

function formatarTituloPreviewManutencao(titulo) {
    const limpo = String(titulo || 'MATÉRIA EM MANUTENÇÃO').trim() || 'MATÉRIA EM MANUTENÇÃO';
    if (/^MAT[ÉE]RIA\s+EM\s+MANUTEN[ÇC][ÃA]O$/i.test(limpo)) {
        return 'MATÉRIA\nEM MANUTENÇÃO';
    }
    return limpo;
}

function atualizarPreviewTelaManutencao() {
    const titulo = document.getElementById('adm-manut-titulo')?.value || 'MATÉRIA EM MANUTENÇÃO';
    const subtitulo = document.getElementById('adm-manut-subtitulo')?.value || 'VOLTAMOS LOGO';
    const rodape = document.getElementById('adm-manut-rodape')?.value || 'agradecemos a compreensão';
    const elTitulo = document.getElementById('adm-manut-preview-titulo');
    const elSub = document.getElementById('adm-manut-preview-subtitulo');
    const elRod = document.getElementById('adm-manut-preview-rodape');
    if (elTitulo) elTitulo.textContent = formatarTituloPreviewManutencao(titulo);
    if (elSub) elSub.textContent = subtitulo;
    if (elRod) elRod.textContent = rodape;
}

function sincronizarManutencaoNoPortal() {
    try {
        window.parent?.carregarEstadoManutencao?.();
    } catch (_) { /* iframe isolado */ }
}

function renderizarStatusManutencaoAdmin(dados) {
    const card = document.getElementById('adm-manut-status-card');
    const pill = document.getElementById('adm-manut-status-pill');
    const desc = document.getElementById('adm-manut-status-desc');
    const badge = document.getElementById('badge-admin-manutencao');
    const info = dados || {};

    const inMaint = info.in_maintenance === true;
    const blocked = info.simulados_blocked === true;
    const scheduled = Boolean(info.maintenance_scheduled_at);
    const quando = formatarDataHoraBrAdmin(info.maintenance_scheduled_at);
    const bloqueioDesde = formatarDataHoraBrAdmin(info.block_starts_at);
    const horasAntes = Number(info.block_simulados_hours_before) || 0;

    if (badge) {
        if (inMaint) {
            badge.textContent = 'ON';
            badge.hidden = false;
        } else if (blocked || scheduled) {
            badge.textContent = '!';
            badge.hidden = false;
        } else {
            badge.hidden = true;
        }
    }

    if (!card || !pill || !desc) return;
    card.classList.remove('is-normal', 'is-notice', 'is-preblock', 'is-maintenance');

    if (inMaint) {
        card.classList.add('is-maintenance');
        pill.textContent = 'Manutenção ativa';
        desc.textContent = quando
            ? `Plataforma fechada para estudantes desde ${quando} (ou ativação manual). Somente administradores conseguem navegar e testar.`
            : 'Plataforma fechada para estudantes (ativação manual). Somente administradores conseguem navegar e testar.';
    } else if (blocked) {
        card.classList.add('is-preblock');
        pill.textContent = 'Bloqueio antecipado ativo';
        desc.textContent = quando
            ? `Novos simulados estão bloqueados para estudantes desde ${bloqueioDesde || 'agora'}. A manutenção completa começará em ${quando}.`
            : 'Novos simulados estão temporariamente bloqueados para estudantes.';
    } else if (scheduled) {
        card.classList.add('is-notice');
        pill.textContent = 'Manutenção agendada';
        desc.textContent = horasAntes > 0
            ? `Agendada para ${quando}. Novos simulados serão bloqueados ${horasAntes}h antes (${bloqueioDesde}).`
            : `Agendada para ${quando} (sem bloqueio antecipado antes desse horário).`;
    } else {
        card.classList.add('is-normal');
        pill.textContent = 'Plataforma normal';
        desc.textContent = 'Nenhuma manutenção ativa ou agendada no momento.';
    }
}

async function carregarManutencaoAdmin() {
    if (!window.materiaMaintenance?.getStatus) return;
    try {
        const dados = await window.materiaMaintenance.getStatus();
        estadoManutencaoAdmin = dados || null;
        renderizarStatusManutencaoAdmin(dados);

        const dataHoraEl = document.getElementById('adm-manut-datahora');
        const horasEl = document.getElementById('adm-manut-horas-antes');
        const avisoEl = document.getElementById('adm-manut-aviso-inicio');
        const tituloEl = document.getElementById('adm-manut-titulo');
        const subEl = document.getElementById('adm-manut-subtitulo');
        const rodEl = document.getElementById('adm-manut-rodape');

        if (dataHoraEl) dataHoraEl.value = paraDatetimeLocalInput(dados?.maintenance_scheduled_at);
        if (horasEl) horasEl.value = String(dados?.block_simulados_hours_before ?? 2);
        if (avisoEl) avisoEl.value = dados?.home_notice_text || '';
        if (tituloEl) tituloEl.value = dados?.maintenance_title || 'MATÉRIA EM MANUTENÇÃO';
        if (subEl) subEl.value = dados?.maintenance_subtitle || 'VOLTAMOS LOGO';
        if (rodEl) rodEl.value = dados?.maintenance_footer || 'agradecemos a compreensão';
        atualizarPreviewTelaManutencao();
    } catch (error) {
        console.error('Erro ao carregar configurações de manutenção:', error);
        definirStatus('status-manutencao', error?.message || 'Não foi possível carregar o status da manutenção.', 'error');
    }
}

function lerCamposManutencaoAdmin() {
    const rawDate = (document.getElementById('adm-manut-datahora')?.value || '').trim();
    const horasAntes = Math.max(0, Math.min(168, parseInt(document.getElementById('adm-manut-horas-antes')?.value || '0', 10) || 0));
    const homeNoticeText = (document.getElementById('adm-manut-aviso-inicio')?.value || '').trim();
    const maintenanceTitle = (document.getElementById('adm-manut-titulo')?.value || '').trim() || 'MATÉRIA EM MANUTENÇÃO';
    const maintenanceSubtitle = (document.getElementById('adm-manut-subtitulo')?.value || '').trim() || 'VOLTAMOS LOGO';
    const maintenanceFooter = (document.getElementById('adm-manut-rodape')?.value || '').trim() || 'agradecemos a compreensão';

    let maintenanceScheduledAt = null;
    if (rawDate) {
        const parsed = new Date(rawDate);
        if (Number.isNaN(parsed.getTime())) {
            throw new Error('Informe uma data e hora válidas para a manutenção.');
        }
        maintenanceScheduledAt = parsed.toISOString();
    }

    return {
        maintenanceScheduledAt,
        blockSimuladosHoursBefore: horasAntes,
        homeNoticeText,
        maintenanceTitle,
        maintenanceSubtitle,
        maintenanceFooter,
    };
}

async function salvarAgendamentoManutencaoAdmin() {
    if (salvandoManutencaoAdmin || !window.materiaMaintenance?.save) return;
    let campos;
    try {
        campos = lerCamposManutencaoAdmin();
    } catch (err) {
        mostrarToast('warning', err.message, { title: 'Data inválida' });
        return;
    }

    if (!campos.maintenanceScheduledAt) {
        mostrarToast('warning', 'Escolha o dia e a hora da manutenção para agendar (ou use "Ativar modo manutenção agora").', { title: 'Data obrigatória' });
        document.getElementById('adm-manut-datahora')?.focus();
        return;
    }

    salvandoManutencaoAdmin = true;
    definirStatus('status-manutencao', 'Salvando agendamento de manutenção...');
    try {
        const atualizado = await window.materiaMaintenance.save({
            maintenanceActive: false,
            ...campos,
        });
        estadoManutencaoAdmin = atualizado;
        renderizarStatusManutencaoAdmin(atualizado);
        definirStatus('status-manutencao', 'Agendamento e aviso salvos com sucesso.');
        mostrarToast('success', 'Manutenção programada e aviso da tela inicial atualizados.', { title: 'Agendamento salvo' });
        sincronizarManutencaoNoPortal();
    } catch (error) {
        console.error('Erro ao agendar manutenção:', error);
        definirStatus('status-manutencao', error?.message || 'Erro ao salvar agendamento.', 'error');
        mostrarToast('error', error?.message || 'Não foi possível salvar o agendamento.', { title: 'Erro' });
    } finally {
        salvandoManutencaoAdmin = false;
    }
}

async function ativarManutencaoAgoraAdmin() {
    if (salvandoManutencaoAdmin || !window.materiaMaintenance?.save) return;
    const confirmado = await confirmarAcao({
        title: 'Ativar modo manutenção agora?',
        message: 'A plataforma exibirá a tela de manutenção imediatamente para todos os visitantes e estudantes. Administradores continuarão com acesso normal.',
        confirmLabel: 'Ativar manutenção',
        tone: 'danger',
    });
    if (!confirmado) return;

    let campos;
    try {
        campos = lerCamposManutencaoAdmin();
    } catch (_) {
        campos = {
            maintenanceScheduledAt: null,
            blockSimuladosHoursBefore: 0,
            homeNoticeText: '',
            maintenanceTitle: 'MATÉRIA EM MANUTENÇÃO',
            maintenanceSubtitle: 'VOLTAMOS LOGO',
            maintenanceFooter: 'agradecemos a compreensão',
        };
    }

    salvandoManutencaoAdmin = true;
    definirStatus('status-manutencao', 'Ativando modo manutenção...');
    try {
        const atualizado = await window.materiaMaintenance.save({
            ...campos,
            maintenanceActive: true,
        });
        estadoManutencaoAdmin = atualizado;
        renderizarStatusManutencaoAdmin(atualizado);
        definirStatus('status-manutencao', 'Modo manutenção ativado imediatamente.');
        mostrarToast('warning', 'A plataforma agora está em modo manutenção para o público.', { title: 'Manutenção ativa' });
        sincronizarManutencaoNoPortal();
    } catch (error) {
        console.error('Erro ao ativar manutenção:', error);
        definirStatus('status-manutencao', error?.message || 'Erro ao ativar manutenção.', 'error');
        mostrarToast('error', error?.message || 'Não foi possível ativar a manutenção.', { title: 'Erro' });
    } finally {
        salvandoManutencaoAdmin = false;
    }
}

async function encerrarManutencaoAdmin() {
    if (salvandoManutencaoAdmin || !window.materiaMaintenance?.save) return;
    salvandoManutencaoAdmin = true;
    definirStatus('status-manutencao', 'Encerrando manutenção e reabrindo plataforma...');
    try {
        const maintenanceTitle = (document.getElementById('adm-manut-titulo')?.value || '').trim() || 'MATÉRIA EM MANUTENÇÃO';
        const maintenanceSubtitle = (document.getElementById('adm-manut-subtitulo')?.value || '').trim() || 'VOLTAMOS LOGO';
        const maintenanceFooter = (document.getElementById('adm-manut-rodape')?.value || '').trim() || 'agradecemos a compreensão';
        const atualizado = await window.materiaMaintenance.save({
            maintenanceActive: false,
            maintenanceScheduledAt: null,
            blockSimuladosHoursBefore: 0,
            homeNoticeText: '',
            maintenanceTitle,
            maintenanceSubtitle,
            maintenanceFooter,
        });
        estadoManutencaoAdmin = atualizado;
        renderizarStatusManutencaoAdmin(atualizado);
        const dataHoraEl = document.getElementById('adm-manut-datahora');
        const avisoEl = document.getElementById('adm-manut-aviso-inicio');
        if (dataHoraEl) dataHoraEl.value = '';
        if (avisoEl) avisoEl.value = '';
        definirStatus('status-manutencao', 'Plataforma reaberta ao público e agendamento limpo.');
        mostrarToast('success', 'A manutenção foi encerrada e a plataforma voltou ao normal.', { title: 'Plataforma online' });
        sincronizarManutencaoNoPortal();
    } catch (error) {
        console.error('Erro ao encerrar manutenção:', error);
        definirStatus('status-manutencao', error?.message || 'Erro ao encerrar manutenção.', 'error');
        mostrarToast('error', error?.message || 'Não foi possível encerrar a manutenção.', { title: 'Erro' });
    } finally {
        salvandoManutencaoAdmin = false;
    }
}

/* =========================================================
   CANCELAMENTOS DE CONTA (HISTÓRICO DE EXCLUSÕES E MOTIVOS)
   ========================================================= */
async function carregarCancelamentosAdmin() {
    const listEl = document.getElementById('lista-admin-cancelamentos');
    const resumoEl = document.getElementById('adm-canc-resumo-motivos');
    const totalEl = document.getElementById('adm-canc-total');
    if (listEl) listEl.textContent = 'Carregando...';

    if (!window.materiaAccount?.listCancellations) {
        if (listEl) listEl.textContent = 'Serviço de cancelamentos indisponível.';
        return;
    }

    try {
        const lista = await window.materiaAccount.listCancellations();
        const registros = Array.isArray(lista) ? lista : [];
        if (totalEl) {
            const n = registros.length;
            totalEl.textContent = `${n} ${n === 1 ? 'exclusão' : 'exclusões'}`;
        }

        if (resumoEl) {
            resumoEl.replaceChildren();
            const contagem = new Map();
            registros.forEach((item) => {
                (Array.isArray(item.motivos) ? item.motivos : []).forEach((m) => {
                    const chave = String(m || '').trim();
                    if (chave) contagem.set(chave, (contagem.get(chave) || 0) + 1);
                });
            });
            const ordenados = [...contagem.entries()].sort((a, b) => b[1] - a[1]);
            if (!ordenados.length) {
                const vazio = document.createElement('span');
                vazio.className = 'card-description';
                vazio.textContent = 'Nenhum cancelamento de conta registrado até o momento.';
                resumoEl.appendChild(vazio);
            } else {
                ordenados.forEach(([motivo, qtd]) => {
                    const chip = document.createElement('span');
                    chip.className = 'admin-report-chip';
                    chip.textContent = `${motivo} (${qtd})`;
                    resumoEl.appendChild(chip);
                });
            }
        }

        if (!listEl) return;
        listEl.replaceChildren();
        if (!registros.length) {
            const p = document.createElement('p');
            p.className = 'card-description';
            p.textContent = 'Nenhuma exclusão de conta registrada.';
            listEl.appendChild(p);
            return;
        }

        registros.forEach((item) => {
            const card = document.createElement('div');
            card.className = 'admin-cancellation-item';

            const top = document.createElement('div');
            top.className = 'admin-cancellation-top';

            const dataEl = document.createElement('span');
            dataEl.className = 'admin-cancellation-date';
            dataEl.textContent = formatarDataHoraBrAdmin(item.deleted_at) || 'Data indisponível';

            const plano = String(item.plano_anterior || 'Grátis');
            const planoEl = document.createElement('span');
            planoEl.className = 'admin-cancellation-plan' + (plano !== 'Grátis' ? ' is-paid' : '');
            planoEl.textContent = `Plano: ${plano}`;
            top.append(dataEl, planoEl);
            card.appendChild(top);

            const motivos = Array.isArray(item.motivos) ? item.motivos : [];
            if (motivos.length) {
                const chips = document.createElement('div');
                chips.className = 'admin-report-chips';
                motivos.forEach((m) => {
                    const chip = document.createElement('span');
                    chip.className = 'admin-report-chip';
                    chip.textContent = String(m);
                    chips.appendChild(chip);
                });
                card.appendChild(chips);
            }

            if (item.detalhes && String(item.detalhes).trim()) {
                const comment = document.createElement('p');
                comment.className = 'admin-report-comment-preview';
                comment.textContent = `“${String(item.detalhes).trim()}”`;
                card.appendChild(comment);
            }

            listEl.appendChild(card);
        });
    } catch (error) {
        console.error('Erro ao carregar cancelamentos de conta:', error);
        if (listEl) listEl.textContent = error?.message || 'Não foi possível carregar os cancelamentos.';
    }
}
