(() => {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const STORE_KEY = 'jarvis-pcqwen-settings-v1';
  const CHAT_KEY = 'jarvis-pcqwen-chat-v1';
  const DEFAULTS = {
    endpoint: 'https://3b1e1c37f44a686f.jbppnb7unknu.opentunnel.xyz/v1/chat/completions',
    model: '/models/Qwen3-8B-abliterated-Q4_K_M.gguf',
    temperature: 0.7,
    maxTokens: 1024,
    thinking: false,
    token: '',
    installPrompt: false,
  };

  let settings = load(STORE_KEY, DEFAULTS);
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
    const timer = setTimeout(() => controller.abort(), 300000);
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
      if (!res.ok) throw new Error(data.error?.message || 'HTTP ' + res.status);
      const message = data.choices?.[0]?.message || {};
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
        ? 'Таймаут: ПК не ответил за 5 минут.'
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

  $('#settingsForm').addEventListener('submit', (event) => {
    event.preventDefault();
    settings = {
      endpoint: $('#endpoint').value.trim().replace(/\/$/, ''),
      model: $('#model').value.trim(),
      temperature: Number($('#temperature').value),
      maxTokens: Number($('#maxTokens').value),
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
