const SUPABASE_URL = 'https://kfubvsqbqpfmkyzpoovu.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_BMBhwK8Utoa4eUiseUEMqg_j-9zK-i2';
let supabaseClient = null;
let supabaseTableAvailable = true;
const TRIAL_DURATION_MS = 60 * 1000;
const TRIAL_TEST_DURATION_MS = 60 * 1000;

function hasActiveSubscription(access, now = Date.now()) {
    return access?.subscription_status === 'active' &&
        (!access.current_period_end || Date.parse(access.current_period_end) > now);
}

function parseTrialStart(createdAt) {
    const registrationTime = createdAt instanceof Date
        ? createdAt.getTime()
        : Date.parse(createdAt);
    if (!Number.isFinite(registrationTime)) {
        throw new Error('Não foi possível verificar a data de cadastro da conta.');
    }
    return registrationTime;
}

function isTrialExpired(createdAt, now = Date.now(), durationMs = TRIAL_DURATION_MS) {
    const registrationTime = parseTrialStart(createdAt);
    return now >= registrationTime + durationMs;
}

function getTrialRemainingMs(createdAt, now = Date.now(), durationMs = TRIAL_DURATION_MS) {
    const registrationTime = parseTrialStart(createdAt);
    return Math.max(0, registrationTime + durationMs - now);
}

function getTrialSettings(user, access) {
    const query = new URLSearchParams(window.location.search);
    const testEmail = (query.get('trialTestEmail') || '').trim().toLowerCase();
    const matchesTestEmail = testEmail && testEmail === (user.email || '').trim().toLowerCase();

    if (query.get('trialTest') !== '1m' || !matchesTestEmail) {
        return {
            createdAt: access?.trial_started_at || user.created_at,
            durationMs: TRIAL_DURATION_MS,
            isSimulation: false,
            hasActiveSubscription: hasActiveSubscription(access)
        };
    }

    const storageKey = `capittofin_trial_test_started_1m_${user.id}`;
    let startedAt = Number(window.sessionStorage.getItem(storageKey));
    if (!Number.isFinite(startedAt) || startedAt <= 0) {
        startedAt = Date.now();
        window.sessionStorage.setItem(storageKey, String(startedAt));
    }
    return {
        createdAt: new Date(startedAt).toISOString(),
        durationMs: TRIAL_TEST_DURATION_MS,
        isSimulation: true,
        hasActiveSubscription: hasActiveSubscription(access)
    };
}

function formatTrialRemaining(milliseconds) {
    const totalSeconds = Math.ceil(milliseconds / 1000);
    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return `${days}d ${String(hours).padStart(2, '0')}h ${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
}

document.addEventListener('DOMContentLoaded', async function() {
    const loginScreen = document.getElementById('login-screen');
    const appShell = document.getElementById('app-shell');
    const authForm = document.getElementById('auth-form');
    const authStatus = document.getElementById('auth-status');
    const authSubmit = document.getElementById('auth-submit');
    const authModeToggle = document.getElementById('auth-mode-toggle');
    const authTitle = document.getElementById('auth-title');
    const authDescription = document.getElementById('auth-description');
    const authContent = document.getElementById('auth-content');
    const expiredTrialPanel = document.getElementById('trial-expired');
    const trialStatus = document.getElementById('trial-status');
    const checkoutLink = document.getElementById('subscription-checkout');
    const checkoutNotice = document.getElementById('checkout-notice');
    const trialCountdown = document.getElementById('trial-countdown');
    const trialRemaining = document.getElementById('trial-remaining');
    const trialCountdownLabel = document.getElementById('trial-countdown-label');
    let isSignUp = false;
    let trialCountdownTimer = null;
    let trialExpiryInProgress = false;

    function showAuthStatus(message, isError = false) {
        authStatus.textContent = message;
        authStatus.classList.toggle('error', isError);
    }

    const hasSupabaseSDK = window.supabase && window.supabase.createClient;
    const hasSupabaseConfig = !SUPABASE_URL.includes('SEU-PROJETO') && !SUPABASE_ANON_KEY.includes('COLE_');
    if (hasSupabaseSDK && hasSupabaseConfig) {
        supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    } else if (!hasSupabaseSDK) {
        showAuthStatus('Não foi possível carregar o serviço de autenticação. Verifique sua conexão.', true);
    } else {
        showAuthStatus('Configure SUPABASE_URL e SUPABASE_ANON_KEY no arquivo script.js para ativar o login.', true);
    }

    function showExpiredTrial() {
        clearInterval(trialCountdownTimer);
        trialCountdown.hidden = true;
        authContent.hidden = true;
        expiredTrialPanel.hidden = false;
        trialStatus.textContent = 'Seu acesso gratuito de 1 minuto terminou. Para continuar usando o app, assine o plano mensal.';
        checkoutLink.hidden = false;
        checkoutNotice.hidden = true;
    }

    async function waitForPaymentActivation(user) {
        showAuthStatus('Pagamento recebido. Aguardando a confirmação da InfinitePay...');

        for (let attempt = 0; attempt < 15; attempt += 1) {
            await new Promise(resolve => setTimeout(resolve, 2000));
            const { data, error } = await supabaseClient
                .from('capittofin_access')
                .select('trial_started_at, subscription_status, current_period_end')
                .eq('user_id', user.id)
                .maybeSingle();

            if (error) {
                throw new Error('Não foi possível verificar a confirmação do pagamento.');
            }
            if (hasActiveSubscription(data)) {
                const returnUrl = new URL(window.location.href);
                returnUrl.searchParams.delete('payment');
                window.history.replaceState({}, document.title, returnUrl);
                return data;
            }
        }

        return null;
    }

    async function expireTrialDuringSession() {
        if (trialExpiryInProgress) return;
        trialExpiryInProgress = true;
        clearInterval(trialCountdownTimer);

        let syncWarning = '';
        if (typeof window.capittoFlushSync === 'function') {
            try {
                const synced = await window.capittoFlushSync();
                if (!synced && supabaseTableAvailable) {
                    syncWarning = ' Não foi possível confirmar a sincronização; os dados locais foram mantidos.';
                }
            } catch (error) {
                console.error('Falha ao sincronizar antes de encerrar o teste:', error);
                syncWarning = ' Não foi possível confirmar a sincronização; os dados locais foram mantidos.';
            }
        }

        appShell.hidden = true;
        loginScreen.hidden = false;
        showExpiredTrial();
        if (syncWarning) trialStatus.textContent += syncWarning;
    }

    function startTrialCountdown(trialSettings) {
        function updateCountdown() {
            const remainingMs = getTrialRemainingMs(trialSettings.createdAt, Date.now(), trialSettings.durationMs);
            if (remainingMs <= 0) {
                trialRemaining.textContent = '0d 00h 00m 00s';
                expireTrialDuringSession();
                return false;
            }
            trialRemaining.textContent = formatTrialRemaining(remainingMs);
            return true;
        }

        trialCountdownLabel.textContent = trialSettings.isSimulation
            ? 'SIMULAÇÃO — Tempo restante do teste grátis:'
            : 'Tempo restante do teste grátis:';
        trialCountdown.hidden = false;
        if (!updateCountdown()) return;
        trialCountdownTimer = setInterval(updateCountdown, 1000);
    }

    async function signOutExpiredUser() {
        const button = document.getElementById('expired-logout');
        button.disabled = true;
        trialStatus.textContent = 'Saindo da conta...';
        try {
            const { error } = await supabaseClient.auth.signOut();
            if (error) throw error;
            window.location.reload();
        } catch (error) {
            trialStatus.textContent = error.message || 'Não foi possível sair da conta.';
            button.disabled = false;
        }
    }

    async function openApp(user) {
        let access = null;
        const { data: accessData, error: accessError } = await supabaseClient
            .from('capittofin_access')
            .select('trial_started_at, subscription_status, current_period_end')
            .eq('user_id', user.id)
            .maybeSingle();

        if (accessError) {
            const tableMissing = accessError.code === 'PGRST205' ||
                accessError.message?.includes('Could not find the table');
            if (!tableMissing) {
                showAuthStatus('Não foi possível verificar o acesso da conta. Tente novamente.', true);
                return;
            }
        } else {
            access = accessData;
        }

        const paymentReturn = new URLSearchParams(window.location.search).get('payment') === 'return';
        if (!accessError && paymentReturn && !hasActiveSubscription(access)) {
            try {
                access = await waitForPaymentActivation(user);
            } catch (error) {
                showAuthStatus(error.message || 'Não foi possível confirmar o pagamento.', true);
                return;
            }
        }

        let trialSettings;
        try {
            trialSettings = getTrialSettings(user, access);
            if (!trialSettings.hasActiveSubscription &&
                isTrialExpired(trialSettings.createdAt, Date.now(), trialSettings.durationMs)) {
                showExpiredTrial();
                if (paymentReturn) {
                    trialStatus.textContent = 'Ainda não recebemos a confirmação do pagamento. Aguarde alguns instantes e atualize esta página.';
                }
                return;
            }
        } catch (error) {
            showAuthStatus(error.message || 'Não foi possível verificar o período gratuito.', true);
            return;
        }

        showAuthStatus('Carregando seus dados...');
        const { data, error } = await supabaseClient
            .from('capittofin_data')
            .select('data')
            .eq('user_id', user.id)
            .maybeSingle();

        if (error) {
            const tableMissing = error.code === 'PGRST205' ||
                error.message?.includes('Could not find the table');
            if (tableMissing) {
                supabaseTableAvailable = false;
                document.getElementById('auth-user').textContent = user.email || '';
                const syncStatus = document.getElementById('sync-status');
                syncStatus.textContent = 'Modo local';
                syncStatus.title = 'Execute supabase.sql no Supabase para ativar a sincronização na nuvem.';
                loginScreen.hidden = true;
                appShell.hidden = false;
                initializeApp(user, null);
                if (!trialSettings.hasActiveSubscription) {
                    startTrialCountdown(trialSettings);
                }
                return;
            }
            showAuthStatus('Não foi possível carregar os dados. Confira a tabela e as políticas RLS no Supabase.', true);
            return;
        }

        document.getElementById('auth-user').textContent = user.email || '';
        loginScreen.hidden = true;
        appShell.hidden = false;
        initializeApp(user, data ? data.data : null);
        if (!trialSettings.hasActiveSubscription) {
            startTrialCountdown(trialSettings);
        }
    }

    authModeToggle.addEventListener('click', function() {
        isSignUp = !isSignUp;
        authTitle.textContent = isSignUp ? 'Criar conta' : 'Entrar';
        authDescription.textContent = isSignUp ? 'Cadastre seu e-mail para começar.' : 'Acesse seus dados financeiros.';
        authSubmit.textContent = isSignUp ? 'Criar conta' : 'Entrar';
        authModeToggle.textContent = isSignUp ? 'Já tenho uma conta' : 'Criar uma conta';
        document.getElementById('auth-password').autocomplete = isSignUp ? 'new-password' : 'current-password';
        showAuthStatus('');
    });
    document.getElementById('start-trial-cta').addEventListener('click', function() {
        if (!isSignUp) authModeToggle.click();
        document.getElementById('auth-email').focus();
        authForm.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    document.getElementById('expired-logout').addEventListener('click', signOutExpiredUser);

    checkoutLink.addEventListener('click', async function() {
        if (!supabaseClient || this.disabled) return;

        this.disabled = true;
        this.textContent = 'Preparando pagamento...';
        trialStatus.textContent = 'Aguarde enquanto preparamos o checkout seguro.';

        try {
            const { data, error } = await supabaseClient.functions.invoke('create-infinitepay-checkout');
            if (error) throw error;
            if (typeof data?.checkoutUrl !== 'string') {
                throw new Error('O checkout não retornou um link válido. Tente novamente.');
            }

            const checkoutUrl = new URL(data.checkoutUrl);
            if (checkoutUrl.protocol !== 'https:') {
                throw new Error('O link de pagamento recebido não é seguro.');
            }
            window.location.assign(checkoutUrl.toString());
        } catch (error) {
            console.error('Falha ao criar checkout InfinitePay:', error);
            trialStatus.textContent = error.message || 'Não foi possível iniciar o pagamento. Tente novamente.';
            this.disabled = false;
            this.textContent = 'Assinar agora';
        }
    });

    authForm.addEventListener('submit', async function(event) {
        event.preventDefault();
        if (!supabaseClient) {
            showAuthStatus('Configure SUPABASE_URL e SUPABASE_ANON_KEY no arquivo script.js para ativar o login.', true);
            return;
        }
        authSubmit.disabled = true;
        authSubmit.textContent = isSignUp ? 'Criando...' : 'Entrando...';

        try {
            const email = document.getElementById('auth-email').value.trim();
            const password = document.getElementById('auth-password').value;
            const result = isSignUp
                ? await supabaseClient.auth.signUp({ email, password })
                : await supabaseClient.auth.signInWithPassword({ email, password });

            if (result.error) throw result.error;

            if (isSignUp && !result.data.session) {
                showAuthStatus('Conta criada. Confirme seu e-mail e depois entre.');
            } else if (result.data.user) {
                await openApp(result.data.user);
            }
        } catch (error) {
            showAuthStatus(error.message || 'Não foi possível autenticar.', true);
        } finally {
            authSubmit.disabled = false;
            authSubmit.textContent = isSignUp ? 'Criar conta' : 'Entrar';
        }
    });

    document.getElementById('logout-btn').addEventListener('click', async function() {
        this.disabled = true;
        const synced = await window.capittoFlushSync();
        if (!synced && supabaseTableAvailable) {
            document.getElementById('sync-status').textContent = 'Falha ao salvar';
            this.disabled = false;
            return;
        }

        const { error } = await supabaseClient.auth.signOut();
        if (error) {
            document.getElementById('sync-status').textContent = 'Erro ao sair';
            this.disabled = false;
            return;
        }
        window.location.reload();
    });

    if (supabaseClient) {
        try {
            const { data, error } = await supabaseClient.auth.getSession();
            if (error) throw error;
            if (data.session) await openApp(data.session.user);
        } catch (error) {
            showAuthStatus(error.message || 'Não foi possível verificar sua sessão.', true);
        }
    }
});

function initializeApp(user, cloudData) {
        // Controle do Modal de Ajuda (?)
        const helpModal = document.getElementById('help-modal');
        document.getElementById('open-help').addEventListener('click', () => helpModal.classList.add('open'));
        document.getElementById('close-help').addEventListener('click', () => helpModal.classList.remove('open'));
        document.getElementById('btn-ok-help').addEventListener('click', () => helpModal.classList.remove('open'));
        helpModal.addEventListener('click', (e) => { if (e.target === helpModal) helpModal.classList.remove('open'); });

        const defaultMembers = ['Eu', 'Parceiro(a)'];
        const defaultMapped = [];
        const defaultReserva = { saved: 0, goal: 0 };

        let transactions = [];
        let mappedAccounts = [];
        let reservaData = defaultReserva;
        let familyMembers = defaultMembers;
        let pendingTitheAmount = 0;

        const LEGACY_STORAGE_KEYS = {
            transactions: 'capitto_fin_clean_v2',
            mapped: 'capitto_mapped_clean_v2',
            reserva: 'capitto_reserva_clean_v2',
            members: 'capitto_members_clean_v2'
        };
        const STORAGE_KEYS = Object.fromEntries(
            Object.entries(LEGACY_STORAGE_KEYS).map(([name, key]) => [name, `${key}_${user.id}`])
        );

        if (cloudData) {
            transactions = Array.isArray(cloudData.transactions) ? cloudData.transactions : [];
            mappedAccounts = Array.isArray(cloudData.mappedAccounts) ? cloudData.mappedAccounts : defaultMapped;
            reservaData = cloudData.reservaData || defaultReserva;
            familyMembers = Array.isArray(cloudData.familyMembers) ? cloudData.familyMembers : defaultMembers;
            localStorage.setItem('capittofin_legacy_migrated_v1', 'true');
        } else {
            try {
                const migrationKey = 'capittofin_legacy_migrated_v1';
                if (localStorage.getItem(migrationKey) !== 'true') {
                    Object.entries(LEGACY_STORAGE_KEYS).forEach(([name, legacyKey]) => {
                        const scopedKey = STORAGE_KEYS[name];
                        const legacyValue = localStorage.getItem(legacyKey);
                        if (localStorage.getItem(scopedKey) === null && legacyValue !== null) {
                            localStorage.setItem(scopedKey, legacyValue);
                        }
                    });
                    localStorage.setItem(migrationKey, 'true');
                }

                transactions = JSON.parse(localStorage.getItem(STORAGE_KEYS.transactions)) || [];
                mappedAccounts = JSON.parse(localStorage.getItem(STORAGE_KEYS.mapped)) || defaultMapped;
                reservaData = JSON.parse(localStorage.getItem(STORAGE_KEYS.reserva)) || defaultReserva;
                familyMembers = JSON.parse(localStorage.getItem(STORAGE_KEYS.members)) || defaultMembers;
            } catch (e) {
                transactions = [];
                mappedAccounts = defaultMapped;
                reservaData = defaultReserva;
                familyMembers = defaultMembers;
            }
        }

        let cloudSaveTimer = null;

        function getCurrentData() {
            return { transactions, mappedAccounts, reservaData, familyMembers };
        }

        async function syncCurrentData() {
            const syncStatus = document.getElementById('sync-status');
            if (!supabaseTableAvailable) {
                syncStatus.textContent = 'Modo local';
                return false;
            }
            syncStatus.textContent = 'Salvando...';
            try {
                const { error } = await supabaseClient
                    .from('capittofin_data')
                    .upsert({ user_id: user.id, data: getCurrentData(), updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
                if (error) throw error;
                syncStatus.textContent = 'Sincronizado';
                return true;
            } catch (error) {
                console.error('Falha ao sincronizar dados:', error);
                syncStatus.textContent = 'Não sincronizado';
                return false;
            }
        }

        function saveAllData() {
            try {
                localStorage.setItem(STORAGE_KEYS.transactions, JSON.stringify(transactions));
                localStorage.setItem(STORAGE_KEYS.mapped, JSON.stringify(mappedAccounts));
                localStorage.setItem(STORAGE_KEYS.reserva, JSON.stringify(reservaData));
                localStorage.setItem(STORAGE_KEYS.members, JSON.stringify(familyMembers));
            } catch (e) {
                return false;
            }

            clearTimeout(cloudSaveTimer);
            cloudSaveTimer = setTimeout(syncCurrentData, 500);
            return true;
        }

        window.capittoFlushSync = async function() {
            clearTimeout(cloudSaveTimer);
            return syncCurrentData();
        };

        document.getElementById('btn-export-data').addEventListener('click', function() {
            const backup = {
                app: 'CapittoFin 90 Dias',
                formatVersion: 1,
                exportedAt: new Date().toISOString(),
                transactions: transactions,
                mappedAccounts: mappedAccounts,
                reservaData: reservaData,
                familyMembers: familyMembers
            };

            const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            const date = new Date().toISOString().slice(0, 10);
            link.href = url;
            link.download = `backup-capittofin-${date}.json`;
            document.body.appendChild(link);
            link.click();
            link.remove();
            URL.revokeObjectURL(url);
        });

        document.getElementById('btn-import-data').addEventListener('click', function() {
            document.getElementById('backup-file-input').click();
        });

        document.getElementById('backup-file-input').addEventListener('change', function() {
            const file = this.files[0];
            if (!file) return;

            const reader = new FileReader();
            reader.onload = async function(event) {
                try {
                    const backup = JSON.parse(event.target.result);
                    if (!backup || backup.app !== 'CapittoFin 90 Dias' || !Array.isArray(backup.transactions) || !Array.isArray(backup.mappedAccounts) || !Array.isArray(backup.familyMembers) || !backup.reservaData) {
                        throw new Error('Formato inválido');
                    }

                    if (!confirm('Restaurar este backup substituirá os dados atuais deste aparelho. Deseja continuar?')) return;

                    transactions = backup.transactions;
                    mappedAccounts = backup.mappedAccounts;
                    reservaData = backup.reservaData;
                    familyMembers = backup.familyMembers;

                    if (!saveAllData() || !await window.capittoFlushSync()) throw new Error('Falha ao salvar');
                    alert('Backup restaurado com sucesso. O aplicativo será recarregado.');
                    window.location.reload();
                } catch (e) {
                    alert('Não foi possível restaurar o backup. Selecione um arquivo JSON gerado pelo próprio aplicativo.');
                } finally {
                    document.getElementById('backup-file-input').value = '';
                }
            };
            reader.readAsText(file);
        });

        // Gerenciar Membros da Família
        function saveMembers() {
            saveAllData();
        }

        function renderMembersUI() {
            const select = document.getElementById('member-select');
            const tagsList = document.getElementById('member-tags-list');
            const currentVal = select.value;

            select.innerHTML = '';
            tagsList.innerHTML = '';

            familyMembers.forEach((m, idx) => {
                const opt = document.createElement('option');
                opt.value = m;
                opt.innerText = m;
                select.appendChild(opt);

                const tag = document.createElement('span');
                tag.className = 'member-tag';
                tag.innerHTML = `${m} ${familyMembers.length > 1 ? `<button type="button" data-idx="${idx}" title="Remover">×</button>` : ''}`;
                tagsList.appendChild(tag);
            });

            if (familyMembers.includes(currentVal)) {
                select.value = currentVal;
            }

            tagsList.querySelectorAll('button').forEach(btn => {
                btn.addEventListener('click', function() {
                    const idx = parseInt(this.getAttribute('data-idx'), 10);
                    familyMembers.splice(idx, 1);
                    saveMembers();
                    renderMembersUI();
                    updateDashboard();
                });
            });
        }

        document.getElementById('btn-add-member').addEventListener('click', function() {
            const input = document.getElementById('new-member-name');
            const name = input.value.trim();
            if (name && !familyMembers.includes(name)) {
                familyMembers.push(name);
                saveMembers();
                renderMembersUI();
                updateDashboard();
                input.value = '';
            }
        });

        // Esconder forma de pagamento quando for Receita
        const typeSelect = document.getElementById('type');
        const paymentGroup = document.getElementById('payment-method-group');
        typeSelect.addEventListener('change', function() {
            paymentGroup.style.display = (this.value === 'income') ? 'none' : 'block';
        });

        // Navegação entre abas
        const tabBtns = document.querySelectorAll('.tab-btn');
        tabBtns.forEach(btn => {
            btn.addEventListener('click', function() {
                const targetId = this.getAttribute('data-tab');
                document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
                tabBtns.forEach(b => b.classList.remove('active'));
                
                document.getElementById(targetId).classList.add('active');
                this.classList.add('active');
                updateDashboard();
                renderTransactions();
                renderMappedTable();
                updateReservaUI();
            });
        });

        // Filtro de mês no painel
        document.getElementById('view-month').addEventListener('change', function() {
            updateDashboard();
            renderTransactions();
        });

        // Controles de recorrência
        const recurrenceSelect = document.getElementById('recurrence');
        const startMonthSelect = document.getElementById('start-month');
        const amountInput = document.getElementById('amount');

        function updateMonthVisibility() {
            const startMonth = startMonthSelect.value;
            document.getElementById('row-jan').style.display = (startMonth === '12') ? 'flex' : 'none';
            document.getElementById('row-feb').style.display = (startMonth === '12' || startMonth === '1') ? 'flex' : 'none';
        }

        function syncRecurringValues() {
            const baseAmount = amountInput.value;
            document.getElementById('amount-jan').value = baseAmount;
            document.getElementById('amount-feb').value = baseAmount;
        }

        recurrenceSelect.addEventListener('change', function() {
            document.getElementById('recurring-options').style.display = (this.value === 'recurring') ? 'block' : 'none';
            updateMonthVisibility();
            syncRecurringValues();
        });

        startMonthSelect.addEventListener('change', updateMonthVisibility);
        amountInput.addEventListener('input', syncRecurringValues);

        // Salvar lançamento + Incentivo Dízimo da Paz (10%)
        document.getElementById('transaction-form').addEventListener('submit', function(e) {
            e.preventDefault();
            const member = document.getElementById('member-select').value || familyMembers[0];
            const description = document.getElementById('desc').value;
            const type = document.getElementById('type').value;
            const method = (type === 'income') ? 'cash' : document.getElementById('payment-method').value;
            const amount = parseFloat(document.getElementById('amount').value);
            const startMonth = parseInt(startMonthSelect.value, 10);
            const recurrence = recurrenceSelect.value;
            const groupId = Date.now();

            transactions.push({
                id: groupId + 1,
                month: startMonth,
                member: member,
                description: description,
                type: type,
                method: method,
                amount: amount,
                isMapped: false
            });

            if (recurrence === 'recurring') {
                if (startMonth === 12 && document.getElementById('repeat-jan').checked) {
                    const janVal = parseFloat(document.getElementById('amount-jan').value);
                    transactions.push({
                        id: groupId + 2,
                        month: 1,
                        member: member,
                        description: description,
                        type: type,
                        method: method,
                        amount: !isNaN(janVal) ? janVal : amount,
                        isMapped: false
                    });
                }
                if ((startMonth === 12 || startMonth === 1) && document.getElementById('repeat-feb').checked) {
                    const febVal = parseFloat(document.getElementById('amount-feb').value);
                    transactions.push({
                        id: groupId + 3,
                        month: 2,
                        member: member,
                        description: description,
                        type: type,
                        method: method,
                        amount: !isNaN(febVal) ? febVal : amount,
                        isMapped: false
                    });
                }
            }

            saveAndRefresh();
            this.reset();
            paymentGroup.style.display = 'block';
            document.getElementById('recurring-options').style.display = 'none';

            // Se foi Receita, ativa o incentivo de 10%
            if (type === 'income' && amount > 0) {
                pendingTitheAmount = parseFloat((amount * 0.10).toFixed(2));
                const formattedIn = amount.toFixed(2).replace('.', ',');
                const formattedTithe = pendingTitheAmount.toFixed(2).replace('.', ',');
                document.getElementById('tithe-text').innerHTML = `<b>${member}</b> colocou <b>R$ ${formattedIn}</b> no bolso! Que tal mandar <b>10% (R$ ${formattedTithe})</b> agora para a Reserva de Paz?`;
                document.getElementById('btn-save-tithe').innerText = `Guardar R$ ${formattedTithe} na Reserva`;
                document.getElementById('tithe-banner').style.display = 'block';
                document.getElementById('tithe-banner').scrollIntoView({ behavior: 'smooth', block: 'center' });
            } else {
                alert('Lançamento salvo com sucesso!');
            }
        });

        // Botões do Banner Dízimo da Paz
        document.getElementById('btn-save-tithe').addEventListener('click', function() {
            if (pendingTitheAmount > 0) {
                reservaData.saved = parseFloat(((reservaData.saved || 0) + pendingTitheAmount).toFixed(2));
                saveAllData();
                inputSaved.value = reservaData.saved;
                updateReservaUI();
                updateDashboard();
                document.getElementById('tithe-banner').style.display = 'none';
                alert(`Parabéns! + R$ ${pendingTitheAmount.toFixed(2).replace('.', ',')} somados à sua Reserva de Paz! Lembre-se de transferir esse valor para o seu cofrinho no banco.`);
                pendingTitheAmount = 0;
            }
        });

        document.getElementById('btn-dismiss-tithe').addEventListener('click', function() {
            document.getElementById('tithe-banner').style.display = 'none';
            pendingTitheAmount = 0;
        });

        // Renderizar tabela editável de Compromissos Mapeados
        function saveMappedAccounts() {
            saveAllData();
        }

        function renderMappedTable() {
            const tbody = document.getElementById('mapped-tbody');
            tbody.innerHTML = '';

            if (mappedAccounts.length === 0) {
                tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; color:#777; padding:16px;">Nenhuma conta cadastrada ainda. Clique em "+ Adicionar Nova Linha" abaixo.</td></tr>';
                return;
            }

            mappedAccounts.forEach((item, index) => {
                const tr = document.createElement('tr');
                tr.innerHTML = `
                    <td><input type="text" class="table-input desc-input" value="${item.name}" placeholder="Ex: Aluguel, Fatura..." data-index="${index}" data-field="name"></td>
                    <td><input type="number" step="0.01" class="table-input num-input" value="${item.dec || ''}" placeholder="0,00" data-index="${index}" data-field="dec"></td>
                    <td><input type="number" step="0.01" class="table-input num-input" value="${item.jan || ''}" placeholder="0,00" data-index="${index}" data-field="jan"></td>
                    <td><input type="number" step="0.01" class="table-input num-input" value="${item.feb || ''}" placeholder="0,00" data-index="${index}" data-field="feb"></td>
                    <td><button type="button" class="delete-btn remove-mapped-btn" data-index="${index}">X</button></td>
                `;
                tbody.appendChild(tr);
            });

            tbody.querySelectorAll('.table-input').forEach(input => {
                input.addEventListener('input', function() {
                    const idx = parseInt(this.getAttribute('data-index'), 10);
                    const field = this.getAttribute('data-field');
                    if (field === 'name') {
                        mappedAccounts[idx].name = this.value;
                    } else {
                        const val = parseFloat(this.value);
                        mappedAccounts[idx][field] = isNaN(val) ? 0 : val;
                    }
                    saveMappedAccounts();
                });
            });

            tbody.querySelectorAll('.remove-mapped-btn').forEach(btn => {
                btn.addEventListener('click', function() {
                    const idx = parseInt(this.getAttribute('data-index'), 10);
                    mappedAccounts.splice(idx, 1);
                    saveMappedAccounts();
                    renderMappedTable();
                });
            });
        }

        document.getElementById('btn-add-mapped').addEventListener('click', function() {
            mappedAccounts.push({ id: Date.now(), name: '', dec: 0, jan: 0, feb: 0 });
            saveMappedAccounts();
            renderMappedTable();
        });

        document.getElementById('btn-import').addEventListener('click', function() {
            if (mappedAccounts.length === 0) {
                alert('Adicione pelo menos uma conta na tabela antes de sincronizar.');
                return;
            }

            transactions = transactions.filter(t => !t.isMapped);

            let counter = 1;
            mappedAccounts.forEach(item => {
                const label = item.name.trim() || 'Conta Mapeada';
                const isCredit = /fatura|nubank|mercado pago|infinitepay|spaylater|cart[aã]o|cr[eé]dito/i.test(label);
                const method = isCredit ? 'credit' : 'cash';

                if (item.dec > 0) {
                    transactions.push({ id: Date.now() + (counter++), month: 12, member: 'Casa', description: label, type: 'essential', method: method, amount: item.dec, isMapped: true });
                }
                if (item.jan > 0) {
                    transactions.push({ id: Date.now() + (counter++), month: 1, member: 'Casa', description: label, type: 'essential', method: method, amount: item.jan, isMapped: true });
                }
                if (item.feb > 0) {
                    transactions.push({ id: Date.now() + (counter++), month: 2, member: 'Casa', description: label, type: 'essential', method: method, amount: item.feb, isMapped: true });
                }
            });

            saveAndRefresh();
            alert('Tabela sincronizada com sucesso! Os valores já estão no Painel e nos Lançamentos.');
        });

        // Reserva de Paz + Medalhas + Dias de Paz
        const inputSaved = document.getElementById('input-reserva-saved');
        const inputGoal = document.getElementById('input-reserva-goal');

        function getEssentialMonthlyAverage() {
            const months = [12, 1, 2];
            let totals = [];
            months.forEach(m => {
                const sum = transactions
                    .filter(t => t.month === m && t.type === 'essential')
                    .reduce((acc, t) => acc + t.amount, 0);
                if (sum > 0) totals.push(sum);
            });
            if (totals.length === 0) return 0;
            return totals.reduce((a, b) => a + b, 0) / totals.length;
        }

        function updateReservaUI() {
            const saved = reservaData.saved || 0;
            const goal = reservaData.goal || 0;
            const pct = goal > 0 ? Math.min((saved / goal) * 100, 100) : 0;

            document.getElementById('reserva-saved-display').innerText = `R$ ${saved.toFixed(2).replace('.', ',')}`;
            document.getElementById('reserva-goal-display').innerText = `R$ ${goal.toFixed(2).replace('.', ',')}`;
            document.getElementById('reserva-pct-display').innerText = `${pct.toFixed(0)}%`;
            document.getElementById('reserva-progress').style.width = `${pct}%`;

            // Medalhas
            const medalIcon = document.getElementById('medal-icon');
            const medalTitle = document.getElementById('medal-title');
            const medalDesc = document.getElementById('medal-desc');

            if (pct >= 70) {
                medalIcon.innerText = '🏆';
                medalTitle.innerText = 'Nível 4: Mestre da Paz Financeira';
                medalDesc.innerText = 'Incrível! Sua família está blindada contra imprevistos com quase 3 meses garantidos.';
            } else if (pct >= 30) {
                medalIcon.innerText = '🚀';
                medalTitle.innerText = 'Nível 3: Tranquilidade em Construção';
                medalDesc.innerText = 'Excelente ritmo! Você já passou de 1 mês de segurança financeira.';
            } else if (pct >= 10) {
                medalIcon.innerText = '🛡️';
                medalTitle.innerText = 'Nível 2: Escudo Ativado';
                medalDesc.innerText = 'Muito bem! Você já tem reserva para cobrir imprevistos sem depender de cartão.';
            } else {
                medalIcon.innerText = '🌱';
                medalTitle.innerText = 'Nível 1: Semente Plantada';
                medalDesc.innerText = 'Continue guardando 10% de cada entrada para ativar seu escudo financeiro!';
            }

            // Dias de Paz
            const avgEssential = getEssentialMonthlyAverage();
            const dailyCost = avgEssential > 0 ? (avgEssential / 30) : (goal > 0 ? (goal / 90) : 0);
            const daysCovered = dailyCost > 0 ? Math.floor(saved / dailyCost) : 0;

            const peaceText = daysCovered === 1
                ? `🛡️ Sua Reserva de Paz já garante <strong>1 dia</strong> de contas essenciais pagas sem depender de ninguém.`
                : `🛡️ Sua Reserva de Paz já garante <strong>${daysCovered} dias</strong> de contas essenciais pagas sem depender de ninguém.`;

            document.getElementById('days-peace-dashboard').innerHTML = peaceText;
            document.getElementById('days-peace-reserva').innerHTML = `🛡️ Equivalente a <strong>${daysCovered} dias</strong> de contas essenciais cobertas.`;
        }

        if (reservaData.saved > 0) inputSaved.value = reservaData.saved;
        if (reservaData.goal > 0) inputGoal.value = reservaData.goal;
        updateReservaUI();

        function handleReservaInput() {
            reservaData.saved = parseFloat(inputSaved.value) || 0;
            reservaData.goal = parseFloat(inputGoal.value) || 0;
            saveAllData();
            updateReservaUI();
        }

        inputSaved.addEventListener('input', handleReservaInput);
        inputGoal.addEventListener('input', handleReservaInput);

        function saveAndRefresh() {
            saveAllData();
            updateDashboard();
            renderTransactions();
            updateReservaUI();
        }

        function getBadgeInfo(type) {
            if (type === 'income') return { label: 'Receita', cls: 'badge-income' };
            if (type === 'superfluous') return { label: 'Supérfluo', cls: 'badge-superfluous' };
            return { label: 'Essencial', cls: 'badge-essential' };
        }

        function renderTransactions() {
            const selectedMonth = parseInt(document.getElementById('view-month').value, 10);
            const tbody = document.getElementById('transaction-list');
            tbody.innerHTML = '';

            const filtered = transactions.filter(t => t.month === selectedMonth);

            filtered.forEach(t => {
                const badge = getBadgeInfo(t.type);
                const methodLabel = t.type === 'income' ? '-' : (t.method === 'credit' ? '<span class="badge badge-credit">Cartão</span>' : 'À Vista');
                const memberName = t.member || familyMembers[0];
                const tr = document.createElement('tr');
                tr.innerHTML = `
                    <td><span class="badge badge-member">${memberName}</span></td>
                    <td>${t.description}</td>
                    <td><span class="badge ${badge.cls}">${badge.label}</span></td>
                    <td>${methodLabel}</td>
                    <td>R$ ${t.amount.toFixed(2).replace('.', ',')}</td>
                    <td><button type="button" class="delete-btn" data-id="${t.id}">Excluir</button></td>
                `;
                tbody.appendChild(tr);
            });

            document.querySelectorAll('#transaction-list .delete-btn').forEach(btn => {
                btn.addEventListener('click', function() {
                    const id = parseInt(this.getAttribute('data-id'), 10);
                    transactions = transactions.filter(t => t.id !== id);
                    saveAndRefresh();
                });
            });
        }

        function updateDashboard() {
            const selectedMonth = parseInt(document.getElementById('view-month').value, 10);
            const daysInMonth = selectedMonth === 2 ? 28 : 31;
            const filtered = transactions.filter(t => t.month === selectedMonth);

            let income = 0, essential = 0, superfluous = 0, cashExp = 0, creditExp = 0;
            filtered.forEach(t => {
                if (t.type === 'income') {
                    income += t.amount;
                } else {
                    if (t.type === 'essential') essential += t.amount;
                    if (t.type === 'superfluous') superfluous += t.amount;
                    if (t.method === 'credit') {
                        creditExp += t.amount;
                    } else {
                        cashExp += t.amount;
                    }
                }
            });

            const totalExpenses = essential + superfluous;
            const balance = income - totalExpenses;

            const balanceEl = document.getElementById('total-balance');
            balanceEl.innerText = `R$ ${balance.toFixed(2).replace('.', ',')}`;
            balanceEl.className = balance < 0 ? 'value danger' : 'value';
            
            document.getElementById('total-superfluous').innerText = `R$ ${superfluous.toFixed(2).replace('.', ',')}`;
            document.getElementById('total-income').innerText = `R$ ${income.toFixed(2).replace('.', ',')}`;
            document.getElementById('total-expenses').innerText = `R$ ${totalExpenses.toFixed(2).replace('.', ',')}`;
            document.getElementById('total-cash').innerText = `R$ ${cashExp.toFixed(2).replace('.', ',')}`;
            document.getElementById('total-credit').innerText = `R$ ${creditExp.toFixed(2).replace('.', ',')}`;

            // Renderizar placar individual por membro da família
            const familyGrid = document.getElementById('family-stats-grid');
            familyGrid.innerHTML = '';

            familyMembers.forEach(member => {
                const memberIncomes = filtered.filter(t => t.type === 'income' && (t.member || familyMembers[0]) === member);
                const memberTotal = memberIncomes.reduce((acc, t) => acc + t.amount, 0);
                const dailyAvg30 = memberTotal / daysInMonth;
                const entriesCount = memberIncomes.length;
                const avgPerEntry = entriesCount > 0 ? (memberTotal / entriesCount) : 0;

                const card = document.createElement('div');
                card.className = 'member-stat-card';
                card.innerHTML = `
                    <h4><span>👤 ${member}</span> <span style="font-size:0.85rem; color:#444;">Total: R$ ${memberTotal.toFixed(2).replace('.', ',')}</span></h4>
                    <div class="daily-highlight">R$ ${dailyAvg30.toFixed(2).replace('.', ',')}<span style="font-size:0.8rem; font-weight:normal; color:#555;"> / dia (${daysInMonth}d)</span></div>
                    <small>${entriesCount} lançamento(s) de entrada • Média por dia lançado: <strong>R$ ${avgPerEntry.toFixed(2).replace('.', ',')}</strong></small>
                `;
                familyGrid.appendChild(card);
            });

            const alertPercent = income > 0 ? (superfluous / income) * 100 : 0;
            const progressBar = document.getElementById('budget-progress');
            progressBar.style.width = Math.min(alertPercent, 100) + '%';
            
            if (alertPercent > 20) {
                progressBar.style.backgroundColor = 'var(--danger)';
                document.getElementById('budget-text').innerText = 'Alerta: Gastos supérfluos acima de 20% da renda neste mês!';
            } else {
                progressBar.style.backgroundColor = 'var(--primary)';
                document.getElementById('budget-text').innerText = 'Controle de supérfluos dentro do esperado.';
            }
        }

        renderMembersUI();
        renderMappedTable();
        updateDashboard();
        renderTransactions();
        saveAllData();
    }
