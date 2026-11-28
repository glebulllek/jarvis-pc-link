(() => {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const STORE_KEY = 'jarvis-pcqwen-settings-v1';
  const CHAT_KEY = 'jarvis-pcqwen-chat-v1';
  // Четыре пресета лимита ответа. Четвёртый — максимум, который выдерживает
  // весь канал: PWA -> HTTPS -> релей (:8899) -> llama.cpp.
  const MODES = { 1: 1024, 2: 3072, 3: 6144, 4: 8144 };
  const DEFAULT_MODE = 4;
  const DEFAULTS = {
    endpoint: 'https://3b1e1c37f44a686f.jbppnb7unknu.opentunnel.xyz/v1/chat/completions',
    model: '/models/Qwen3-8B-abliterated-Q4_K_M.gguf',
    temperature: 0.7,
    mode: DEFAULT_MODE,
    maxTokens: MODES[DEFAULT_MODE],
    thinking: false,
    token: '',
    installPrompt: false,
  };

  const rawSettings = (() => {
    try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}'); } catch (_) { return {}; }
  })();
  let settings = normalizeSettings(load(STORE_KEY, DEFAULTS), rawSettings);
  let history = load(CHAT_KEY, []);
  let busy = false;

  function load(key, fallback) {
    const empty = () => Array.isArray(fallback) ? [] : { ...fallback };
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return empty();
      const parsed = JSON.parse(raw);
      if (Array.isArray(fallback)) {
        // История — массив. Ранее здесь всегда возвращался объект, из-за чего
        // history.push() падал до отправки запроса и PWA молча не работала.
        return Array.isArray(parsed) ? parsed : empty();
      }
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? { ...fallback, ...parsed }
        : empty();
    } catch (_) {
      return empty();
    }
  }

  function save(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  }

  function modeTokens(mode) {
    return MODES[Number(mode)] || 0;
  }

  function modeForTokens(value) {
    const n = Number(value);
    for (const [id, tokens] of Object.entries(MODES)) {
      if (n === tokens) return Number(id);
    }
    return 0;
  }

  function normalizeSettings(s, raw) {
    // Старые настройки сохраняли только maxTokens — режим восстанавливаем
    // по числу, чтобы установленная PWA не сбросила привычный лимит.
    const hasMode = raw && Object.prototype.hasOwnProperty.call(raw, 'mode');
    const explicit = hasMode ? Number(s.mode) : 0;
    const mode = modeTokens(explicit) ? explicit : modeForTokens(s.maxTokens);
    const tokens = modeTokens(mode) || Number(s.maxTokens) || MODES[DEFAULT_MODE];
    return { ...s, mode, maxTokens: tokens };
  }

  function healthUrl() {
    return settings.endpoint.replace(/\/v1\/chat\/completions\/?$/, '/health');
  }

  function authHeaders() {
    return settings.token ? { 'X-PCQWEN-TOKEN': settings.token } : {};
  }

  function addMessage(role, text) {
    const wrap = document.createElement('div');
    wrap.className = 'msg ' + role;
    const label = document.createElement('span');
    label.className = 'role';
    label.textContent = role === 'user' ? 'ЗАПРОС' : role === 'error' ? 'ОШИБКА' : 'QWEN / PC';
    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    bubble.textContent = text;
    wrap.append(label, bubble);
    $('#messages').appendChild(wrap);
    $('#messages').scrollTop = $('#messages').scrollHeight;
    return bubble;
  }

  function renderHistory() {
    $('#messages').innerHTML = '';
    if (!history.length) {
      const welcome = document.createElement('div');
      welcome.className = 'welcome';
      welcome.innerHTML = '<div class="welcome-mark">01</div>' +
        '<h1>Локальный канал открыт</h1>' +
        '<p>Запросы идут на llama.cpp вашего ПК через защищённый HTTPS-релей. Токен хранится только на этом устройстве.</p>';
      $('#messages').appendChild(welcome);
      return;
    }
    history.forEach((m) => addMessage(m.role, m.text));
  }

  function toast(text) {
    const el = $('#toast');
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  async function checkHealth() {
    const badge = $('#health');
    badge.className = 'health unknown';
    badge.querySelector('span').textContent = 'ПРОВЕРКА…';
    if (!settings.token) {
      badge.className = 'health offline';
      badge.querySelector('span').textContent = 'НУЖЕН ТОКЕН';
      return false;
    }
    try {
      const res = await fetch(healthUrl(), {
        cache: 'no-store', headers: authHeaders(),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      badge.className = 'health online';
      badge.querySelector('span').textContent = 'ПК ONLINE';
      return true;
    } catch (err) {
      badge.className = 'health offline';
      badge.querySelector('span').textContent = 'ПК OFFLINE';
      return false;
    }
  }

  async function ask(text) {
    const controller = new AbortController();
    // Режим 4 (8144 токенов) на этом ПК генерируется ~30 минут. Старые
    // 5 минут обрывали ответ раньше, чем ПК успевал его вернуть.
    const timer = setTimeout(() => controller.abort(), 7200000);
    try {
      const res = await fetch(settings.endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({
          model: settings.model,
          messages: [
            { role: 'system', content: 'Ты Джарвис, локальный помощник на ПК. Отвечай по-русски, коротко и по делу.' },
            // Последний user уже добавлен в историю перед вызовом ask(),
            // поэтому он не должен дублироваться в контексте запроса.
            ...history.slice(0, -1)
              .filter((m) => m.role === 'user' || m.role === 'assistant')
              .slice(-12)
              .map((m) => ({ role: m.role, content: m.text })),
            { role: 'user', content: text },
          ],
          temperature: Number(settings.temperature),
          max_tokens: Number(settings.maxTokens),
          stream: false,
          chat_template_kwargs: { enable_thinking: Boolean(settings.thinking) },
        }),
      });
      const data = await res.json();
      if (!res.ok && res.status !== 202) {
        throw new Error(data.error?.message || 'HTTP ' + res.status);
      }
      let payload = data;
      if (data.job_id) {
        // Релей не держит HTTP-соединение во время генерации: туннель рвёт его
        // через 300 с. Забираем готовый результат короткими опросами.
        const jobUrl = settings.endpoint.replace(
          /\/v1\/chat\/completions\/?$/, '/v1/jobs/' + encodeURIComponent(data.job_id));
        for (;;) {
          await new Promise((resolve) => setTimeout(resolve, 2000));
          const poll = await fetch(jobUrl, {
            cache: 'no-store', headers: authHeaders(), signal: controller.signal,
          });
          const state = await poll.json();
          if (state.status === 'done') { payload = state.result; break; }
          if (state.status === 'error') {
            throw new Error('Генерация на ПК: ' + (state.error || 'ошибка'));
          }
          if (state.status === 'not_found') {
            throw new Error('Задача не найдена на релее');
          }
        }
      }
      const message = payload.choices?.[0]?.message || {};
      const answer = message.content || '';
      if (!answer.trim()) {
        const reasoning = message.reasoning_content || '';
        throw new Error(reasoning.trim()
          ? 'Ответ пуст: лимит токенов съела цепочка рассуждений. Увеличьте Max tokens или отключите режим рассуждений.'
          : 'Пустой ответ модели');
      }
      return answer.trim();
    } finally {
      clearTimeout(timer);
    }
  }

  function setBusy(value) {
    busy = value;
    $('#sendBtn').disabled = value;
    $('#prompt').disabled = value;
  }

  $('#chatForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    const input = $('#prompt');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    input.style.height = 'auto';
    setBusy(true);
    addMessage('user', text);
    history.push({ role: 'user', text });
    save(CHAT_KEY, history);
    const bubble = addMessage('assistant', 'генерирую…');
    try {
      const answer = await ask(text);
      bubble.textContent = answer;
      history.push({ role: 'assistant', text: answer });
      save(CHAT_KEY, history);
      await checkHealth();
    } catch (err) {
      bubble.remove();
      const message = err.name === 'AbortError'
        ? 'Таймаут: ПК не ответил за 2 часа.'
        : 'Ошибка ПК: ' + (err.message || String(err));
      addMessage('error', message);
      history.push({ role: 'error', text: message });
      save(CHAT_KEY, history);
    } finally {
      setBusy(false);
      input.focus();
    }
  });

  $('#prompt').addEventListener('input', (e) => {
    e.target.style.height = 'auto';
    e.target.style.height = Math.min(e.target.scrollHeight, 180) + 'px';
  });

  // В textarea Enter по умолчанию добавляет перевод строки и НЕ отправляет
  // форму. Без этого обработчика подсказка «Enter — отправить» не работала:
  // пользователь видел ONLINE, но запрос до релея не уходил.
  $('#prompt').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    const form = $('#chatForm');
    if (typeof form.requestSubmit === 'function') {
      form.requestSubmit();
    } else {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    }
  });

  function syncSettingsForm() {
    $('#endpoint').value = settings.endpoint;
    $('#model').value = settings.model;
    $('#temperature').value = settings.temperature;
    $('#mode').value = String(settings.mode);
    $('#maxTokens').value = settings.maxTokens;
    $('#token').value = settings.token || '';
    $('#thinking').checked = Boolean(settings.thinking);
    $('#installPrompt').checked = Boolean(settings.installPrompt);
  }

  $('#settingsBtn').addEventListener('click', () => {
    syncSettingsForm();
    $('#settings').hidden = false;
  });
  $('#closeSettings').addEventListener('click', () => { $('#settings').hidden = true; });

  $('#mode').addEventListener('change', (event) => {
    const tokens = modeTokens(event.target.value);
    if (tokens) $('#maxTokens').value = tokens;
    else $('#maxTokens').focus();
  });

  $('#settingsForm').addEventListener('submit', (event) => {
    event.preventDefault();
    const mode = Number($('#mode').value);
    settings = {
      endpoint: $('#endpoint').value.trim().replace(/\/$/, ''),
      model: $('#model').value.trim(),
      temperature: Number($('#temperature').value),
      mode,
      maxTokens: modeTokens(mode) || Number($('#maxTokens').value),
      token: $('#token').value.trim(),
      thinking: $('#thinking').checked,
      installPrompt: $('#installPrompt').checked,
    };
    save(STORE_KEY, settings);
    $('#settings').hidden = true;
    toast('Настройки сохранены');
    checkHealth();
  });

  $('#testBtn').addEventListener('click', async () => {
    const ok = await checkHealth();
    toast(ok ? 'ПК доступен'
      : 'ПК недоступен: проверьте токен, адрес релея и llama.cpp');
  });

  $('#clearBtn').addEventListener('click', () => {
    history = [];
    save(CHAT_KEY, history);
    renderHistory();
    $('#settings').hidden = true;
    toast('Диалог очищен');
  });

  renderHistory();
  checkHealth();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  let deferredInstall = null;
  window.addEventListener('beforeinstallprompt', (event) => {
    if (!settings.installPrompt) return;
    event.preventDefault();
    deferredInstall = event;
    const button = document.createElement('button');
    button.className = 'ghost';
    button.textContent = 'УСТАНОВИТЬ';
    button.addEventListener('click', async () => {
      deferredInstall?.prompt();
      deferredInstall = null;
      button.remove();
    });
    $('.top-actions').prepend(button);
  });
})();
