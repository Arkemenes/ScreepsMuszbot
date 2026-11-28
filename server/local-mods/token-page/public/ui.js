(() => {
  'use strict';

  const SIGNIN_PATH = '/api/auth/signin';
  const TOKENS_API_PATH = '/account/tokens/api';
  const REVOKE_API_PATH = '/account/tokens/api/revoke';

  let sessionToken = null;
  let sessionEpoch = 0;
  let clearTextIssuedToken = null;
  let requestQueue = Promise.resolve();

  const sessionControls = document.getElementById('session-controls');
  const sessionUserLabel = document.getElementById('session-user-label');
  const signoutBtn = document.getElementById('signout-btn');
  const globalNotice = document.getElementById('global-notice');

  const authSection = document.getElementById('auth-section');
  const authError = document.getElementById('auth-error');
  const signinForm = document.getElementById('signin-form');
  const signinEmailInput = document.getElementById('signin-email');
  const signinPasswordInput = document.getElementById('signin-password');
  const signinSubmitBtn = document.getElementById('signin-submit-btn');

  const tokensWorkspace = document.getElementById('tokens-workspace');
  const createError = document.getElementById('create-error');
  const createTokenForm = document.getElementById('create-token-form');
  const tokenDescriptionInput = document.getElementById('token-description');
  const tokenProfileSelect = document.getElementById('token-profile');
  const createSubmitBtn = document.getElementById('create-submit-btn');

  const issuedTokenPanel = document.getElementById('issued-token-panel');
  const issuedTokenValue = document.getElementById('issued-token-value');
  const copyTokenBtn = document.getElementById('copy-token-btn');
  const dismissTokenBtn = document.getElementById('dismiss-token-btn');
  const copyFeedback = document.getElementById('copy-feedback');

  const refreshTokensBtn = document.getElementById('refresh-tokens-btn');
  const listFeedback = document.getElementById('list-feedback');
  const tokensLoadingState = document.getElementById('tokens-loading-state');
  const tokensErrorState = document.getElementById('tokens-error-state');
  const tokensErrorText = document.getElementById('tokens-error-text');
  const retryLoadBtn = document.getElementById('retry-load-btn');
  const tokensEmptyState = document.getElementById('tokens-empty-state');
  const tokensList = document.getElementById('tokens-list');

  function setNotice(el, message, isError) {
    if (!el) return;
    if (!message) {
      el.textContent = '';
      el.hidden = true;
      return;
    }
    el.textContent = message;
    el.classList.toggle('notice-error', Boolean(isError));
    el.classList.toggle('notice-info', !isError);
    el.hidden = false;
  }

  function clearIssuedTokenDisplay() {
    clearTextIssuedToken = null;
    if (issuedTokenValue) {
      issuedTokenValue.textContent = '';
    }
    if (copyFeedback) {
      copyFeedback.textContent = '';
      copyFeedback.hidden = true;
    }
    if (issuedTokenPanel) {
      issuedTokenPanel.hidden = true;
    }
  }

  function showIssuedTokenOnce(rawToken) {
    clearIssuedTokenDisplay();
    if (typeof rawToken !== 'string' || !rawToken) {
      return;
    }
    clearTextIssuedToken = rawToken;
    issuedTokenValue.textContent = rawToken;
    issuedTokenPanel.hidden = false;
  }

  function clearTokensDomList() {
    while (tokensList.firstChild) {
      tokensList.removeChild(tokensList.firstChild);
    }
  }

  function setListingViewState(state, errorMessage) {
    tokensLoadingState.hidden = state !== 'loading';
    tokensErrorState.hidden = state !== 'error';
    tokensEmptyState.hidden = state !== 'empty';
    tokensList.hidden = state !== 'list';
    tokensList.setAttribute('aria-busy', state === 'loading' ? 'true' : 'false');

    if (state === 'error') {
      tokensErrorText.textContent = errorMessage || 'Não foi possível carregar os tokens.';
    }
  }

  function clearSessionAndResetUI(reasonMessage, isError) {
    sessionToken = null;
    sessionEpoch += 1;
    clearIssuedTokenDisplay();
    clearTokensDomList();

    if (signinPasswordInput) {
      signinPasswordInput.value = '';
    }
    if (createTokenForm) {
      createTokenForm.reset();
    }

    setNotice(createError, '', false);
    setNotice(listFeedback, '', false);
    setListingViewState('empty');
    tokensEmptyState.hidden = true;

    sessionControls.hidden = true;
    sessionUserLabel.textContent = 'Sessão ativa';
    tokensWorkspace.hidden = true;
    authSection.hidden = false;

    if (reasonMessage) {
      setNotice(globalNotice, reasonMessage, Boolean(isError));
    } else {
      setNotice(globalNotice, '', false);
    }
  }

  function isSameOriginTokensApiUrl(targetPath) {
    try {
      const resolved = new URL(targetPath, window.location.origin);
      if (resolved.origin !== window.location.origin) {
        return false;
      }
      return (
        resolved.pathname === TOKENS_API_PATH ||
        resolved.pathname.startsWith(TOKENS_API_PATH + '/')
      );
    } catch (_err) {
      return false;
    }
  }

  function enqueueApiCall(taskFn) {
    const run = requestQueue.then(taskFn, taskFn);
    requestQueue = run.catch(() => {});
    return run;
  }

  function performTokensApiRequest(path, options = {}) {
    return enqueueApiCall(async () => {
      const callEpoch = sessionEpoch;
      if (!sessionToken) {
        clearSessionAndResetUI('Sessão encerrada. Faça login novamente.', true);
        const err = new Error('UNAUTHENTICATED');
        err.code = 'UNAUTHENTICATED';
        throw err;
      }

      if (!isSameOriginTokensApiUrl(path)) {
        const err = new Error('INVALID_API_PATH');
        err.code = 'INVALID_API_PATH';
        throw err;
      }

      const headers = new Headers();
      headers.set('Accept', 'application/json');
      if (options.body !== undefined) {
        headers.set('Content-Type', 'application/json');
      }
      headers.set('X-Token', sessionToken);

      const response = await fetch(path, {
        method: options.method || 'GET',
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        credentials: 'same-origin',
        cache: 'no-store',
      });

      if (callEpoch !== sessionEpoch) {
        const err = new Error('SESSION_RESET');
        err.code = 'SESSION_RESET';
        throw err;
      }

      if (response.status === 401) {
        clearSessionAndResetUI('Sessão expirada ou não autorizada (HTTP 401). Entre novamente.', true);
        const err = new Error('UNAUTHORIZED');
        err.code = 'UNAUTHORIZED';
        err.status = 401;
        throw err;
      }

      const rotatedToken = response.headers.get('X-Token');
      if (rotatedToken && rotatedToken.trim()) {
        sessionToken = rotatedToken.trim();
      }

      let payload = null;
      const contentType = response.headers.get('Content-Type') || '';
      if (contentType.includes('application/json')) {
        try {
          payload = await response.json();
        } catch (_err) {
          payload = null;
        }
      } else {
        try {
          const text = await response.text();
          payload = text ? JSON.parse(text) : null;
        } catch (_err) {
          payload = null;
        }
      }

      return {
        ok: response.ok,
        status: response.status,
        data: payload,
      };
    });
  }

  function formatProfileLabel(profile) {
    if (profile === 'read') {
      return 'Leitura (read) — Memory e segmentos';
    }
    if (profile === 'write') {
      return 'Escrita + Leitura (write) — Memory e segmentos';
    }
    if (profile === 'existing') {
      return 'Existente (existing) — Memory e segmentos';
    }
    return String(profile || 'existing');
  }

  function createTokenListItem(item) {
    const li = document.createElement('li');
    li.className = 'token-item';

    const tokenId = item && item.id !== undefined && item.id !== null ? String(item.id) : '';
    const descriptionText =
      item && typeof item.description === 'string' && item.description.trim()
        ? item.description.trim()
        : 'Sem descrição';
    const maskedTokenText =
      item && typeof item.token === 'string' && item.token
        ? item.token
        : '••••••••';
    const profileValue =
      item && typeof item.profile === 'string' ? item.profile : 'existing';

    const mainRow = document.createElement('div');
    mainRow.className = 'token-row-main';

    const meta = document.createElement('div');
    meta.className = 'token-meta';

    const titleLine = document.createElement('div');
    titleLine.className = 'token-title-line';

    const descSpan = document.createElement('span');
    descSpan.className = 'token-description';
    descSpan.textContent = descriptionText;

    const badgeSpan = document.createElement('span');
    badgeSpan.className =
      profileValue === 'write'
        ? 'token-profile-badge token-profile-write'
        : 'token-profile-badge';
    badgeSpan.textContent = formatProfileLabel(profileValue);

    titleLine.appendChild(descSpan);
    titleLine.appendChild(badgeSpan);

    const maskedLine = document.createElement('div');
    maskedLine.className = 'token-masked-line';

    const keyLabel = document.createElement('span');
    keyLabel.textContent = 'Chave:';

    const maskedCode = document.createElement('code');
    maskedCode.className = 'token-masked-value';
    maskedCode.textContent = maskedTokenText;

    maskedLine.appendChild(keyLabel);
    maskedLine.appendChild(maskedCode);

    meta.appendChild(titleLine);
    meta.appendChild(maskedLine);

    const revokeTriggerBtn = document.createElement('button');
    revokeTriggerBtn.type = 'button';
    revokeTriggerBtn.className = 'btn btn-danger-outline';
    revokeTriggerBtn.textContent = 'Revogar';
    revokeTriggerBtn.setAttribute(
      'aria-label',
      'Revogar token ' + descriptionText
    );

    mainRow.appendChild(meta);
    mainRow.appendChild(revokeTriggerBtn);

    const confirmBar = document.createElement('div');
    confirmBar.className = 'token-confirm-bar';
    confirmBar.hidden = true;

    const confirmText = document.createElement('p');
    confirmText.className = 'token-confirm-text';
    confirmText.textContent =
      'Confirmar revogação permanente deste token? O acesso a Memory e segmentos será interrompido.';

    const confirmActions = document.createElement('div');
    confirmActions.className = 'token-confirm-actions';

    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'btn btn-danger';
    confirmBtn.textContent = 'Confirmar revogação';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-secondary';
    cancelBtn.textContent = 'Cancelar';

    confirmActions.appendChild(confirmBtn);
    confirmActions.appendChild(cancelBtn);
    confirmBar.appendChild(confirmText);
    confirmBar.appendChild(confirmActions);

    revokeTriggerBtn.addEventListener('click', () => {
      revokeTriggerBtn.hidden = true;
      confirmBar.hidden = false;
      confirmBtn.focus();
    });

    cancelBtn.addEventListener('click', () => {
      confirmBar.hidden = true;
      revokeTriggerBtn.hidden = false;
      revokeTriggerBtn.focus();
    });

    confirmBtn.addEventListener('click', async () => {
      if (!tokenId) {
        setNotice(listFeedback, 'Identificador do token ausente para revogação.', true);
        return;
      }

      confirmBtn.disabled = true;
      cancelBtn.disabled = true;
      setNotice(listFeedback, '', false);

      try {
        const res = await performTokensApiRequest(REVOKE_API_PATH, {
          method: 'POST',
          body: { id: item.id },
        });

        if (res.status === 404) {
          if (li.parentNode === tokensList) {
            tokensList.removeChild(li);
          }
          if (!tokensList.children.length) {
            setListingViewState('empty');
          }
          setNotice(
            listFeedback,
            'Token não encontrado (HTTP 404). Ele já havia sido revogado ou removido.',
            true
          );
          return;
        }

        if (!res.ok || !res.data || res.data.ok !== 1) {
          confirmBtn.disabled = false;
          cancelBtn.disabled = false;
          setNotice(
            listFeedback,
            'Não foi possível revogar o token. Tente novamente.',
            true
          );
          return;
        }

        if (li.parentNode === tokensList) {
          tokensList.removeChild(li);
        }
        if (!tokensList.children.length) {
          setListingViewState('empty');
        }
        setNotice(listFeedback, 'Token revogado com sucesso.', false);
      } catch (err) {
        if (err && (err.code === 'UNAUTHORIZED' || err.code === 'UNAUTHENTICATED' || err.code === 'SESSION_RESET')) {
          return;
        }
        confirmBtn.disabled = false;
        cancelBtn.disabled = false;
        setNotice(
          listFeedback,
          'Erro de comunicação ao tentar revogar o token.',
          true
        );
      }
    });

    li.appendChild(mainRow);
    li.appendChild(confirmBar);
    return li;
  }

  async function loadTokensList() {
    setListingViewState('loading');
    refreshTokensBtn.disabled = true;
    retryLoadBtn.disabled = true;

    try {
      const res = await performTokensApiRequest(TOKENS_API_PATH, {
        method: 'GET',
      });

      if (!res.ok || !res.data || res.data.ok !== 1 || !Array.isArray(res.data.tokens)) {
        setListingViewState('error', 'Não foi possível carregar a lista de tokens.');
        return;
      }

      clearTokensDomList();
      const tokens = res.data.tokens;
      if (tokens.length === 0) {
        setListingViewState('empty');
        return;
      }

      for (const tokenItem of tokens) {
        tokensList.appendChild(createTokenListItem(tokenItem));
      }
      setListingViewState('list');
    } catch (err) {
      if (err && (err.code === 'UNAUTHORIZED' || err.code === 'UNAUTHENTICATED' || err.code === 'SESSION_RESET')) {
        return;
      }
      setListingViewState('error', 'Falha ao consultar os tokens. Verifique sua conexão e tente novamente.');
    } finally {
      refreshTokensBtn.disabled = false;
      retryLoadBtn.disabled = false;
    }
  }

  signinForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    setNotice(authError, '', false);
    setNotice(globalNotice, '', false);

    const emailValue = signinEmailInput.value.trim();
    const passwordValue = signinPasswordInput.value;

    if (!emailValue || !passwordValue) {
      setNotice(authError, 'Preencha usuário/e-mail e senha para continuar.', true);
      return;
    }

    signinSubmitBtn.disabled = true;
    signinEmailInput.disabled = true;
    signinPasswordInput.disabled = true;

    try {
      const result = await enqueueApiCall(async () => {
        const response = await fetch(SIGNIN_PATH, {
          method: 'POST',
          headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            email: emailValue,
            password: passwordValue,
          }),
          credentials: 'same-origin',
          cache: 'no-store',
        });

        let payload = null;
        try {
          payload = await response.json();
        } catch (_err) {
          payload = null;
        }
        return {
          ok: response.ok,
          status: response.status,
          headerToken: response.headers.get('X-Token'),
          data: payload,
        };
      });

      signinPasswordInput.value = '';

      const receivedToken =
        (result.data && typeof result.data.token === 'string' && result.data.token.trim()) ||
        (typeof result.headerToken === 'string' && result.headerToken.trim()) ||
        '';

      if (!result.ok || !result.data || result.data.ok !== 1 || !receivedToken) {
        setNotice(
          authError,
          'Não foi possível autenticar. Verifique suas credenciais e tente novamente.',
          true
        );
        return;
      }

      sessionToken = receivedToken;
      sessionEpoch += 1;
      clearIssuedTokenDisplay();

      sessionUserLabel.textContent = 'Sessão: ' + emailValue;
      sessionControls.hidden = false;
      authSection.hidden = true;
      tokensWorkspace.hidden = false;

      await loadTokensList();
    } catch (_err) {
      signinPasswordInput.value = '';
      setNotice(
        authError,
        'Falha de conexão ao autenticar. Tente novamente.',
        true
      );
    } finally {
      signinSubmitBtn.disabled = false;
      signinEmailInput.disabled = false;
      signinPasswordInput.disabled = false;
    }
  });

  createTokenForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    setNotice(createError, '', false);
    setNotice(listFeedback, '', false);

    clearIssuedTokenDisplay();

    const descriptionValue = tokenDescriptionInput.value.trim();
    const profileValue = tokenProfileSelect.value;

    if (!descriptionValue) {
      setNotice(createError, 'Informe uma descrição para o novo token.', true);
      tokenDescriptionInput.focus();
      return;
    }

    if (profileValue !== 'read' && profileValue !== 'write') {
      setNotice(createError, 'Selecione um perfil válido (read ou write).', true);
      tokenProfileSelect.focus();
      return;
    }

    createSubmitBtn.disabled = true;
    tokenDescriptionInput.disabled = true;
    tokenProfileSelect.disabled = true;

    try {
      const res = await performTokensApiRequest(TOKENS_API_PATH, {
        method: 'POST',
        body: {
          profile: profileValue,
          description: descriptionValue,
        },
      });

      if (!res.ok || !res.data || res.data.ok !== 1 || typeof res.data.token !== 'string' || !res.data.token) {
        setNotice(
          createError,
          'A emissão do token não pôde ser confirmada. Nenhuma nova tentativa automática foi feita; atualize a lista antes de tentar emitir novamente.',
          true
        );
        return;
      }

      tokenDescriptionInput.value = '';
      showIssuedTokenOnce(res.data.token);
      await loadTokensList();
    } catch (err) {
      if (err && (err.code === 'UNAUTHORIZED' || err.code === 'UNAUTHENTICATED' || err.code === 'SESSION_RESET')) {
        return;
      }
      setNotice(
        createError,
        'Resultado incerto ao emitir o token. Por segurança, não repetimos a criação automaticamente; atualize a lista para verificar se a chave foi criada.',
        true
      );
    } finally {
      createSubmitBtn.disabled = false;
      tokenDescriptionInput.disabled = false;
      tokenProfileSelect.disabled = false;
    }
  });

  copyTokenBtn.addEventListener('click', async () => {
    if (!clearTextIssuedToken) {
      return;
    }
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(clearTextIssuedToken);
      } else {
        const range = document.createRange();
        range.selectNodeContents(issuedTokenValue);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        document.execCommand('copy');
        selection.removeAllRanges();
      }
      copyFeedback.textContent = 'Chave copiada para a área de transferência.';
      copyFeedback.hidden = false;
    } catch (_err) {
      copyFeedback.textContent = 'Não foi possível copiar automaticamente. Selecione e copie o código manualmente.';
      copyFeedback.hidden = false;
    }
  });

  dismissTokenBtn.addEventListener('click', () => {
    clearIssuedTokenDisplay();
  });

  refreshTokensBtn.addEventListener('click', () => {
    setNotice(listFeedback, '', false);
    loadTokensList();
  });

  retryLoadBtn.addEventListener('click', () => {
    setNotice(listFeedback, '', false);
    loadTokensList();
  });

  signoutBtn.addEventListener('click', () => {
    clearSessionAndResetUI('Sessão encerrada com segurança.', false);
    signinEmailInput.focus();
  });

  function handlePageExit() {
    clearIssuedTokenDisplay();
    sessionToken = null;
    sessionEpoch += 1;
  }

  window.addEventListener('pagehide', handlePageExit);
  window.addEventListener('beforeunload', handlePageExit);
})();
