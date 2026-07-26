import { Store } from './store.js';
import { translateWord, lookupDefinition } from './dictionary.js';
import { askBot } from './bot.js';

// -------------------------------------------------------------------------
// Глобальные диагностические перехватчики — любая ошибка должна быть видна
// пользователю, а не тихо проглатываться (это была причина бага "не расшифровать").
// -------------------------------------------------------------------------
window.addEventListener('error', (e) => {
  console.error('window error:', e.error || e.message);
  setStatus('Ошибка: ' + (e.error?.message || e.message));
});
window.addEventListener('unhandledrejection', (e) => {
  console.error('unhandled rejection:', e.reason);
  setStatus('Ошибка: ' + (e.reason?.message || e.reason));
});

function setStatus(text) {
  const el = document.getElementById('statusLine');
  if (el) el.textContent = text;
}

// -------------------------------------------------------------------------
// Проверка контекста запуска. import() модулей и WebAssembly требуют
// «безопасного контекста» (https/localhost). Если приложение открыто как
// file://, честно предупреждаем сразу, а не после непонятной ошибки.
// -------------------------------------------------------------------------
if (location.protocol === 'file:') {
  setStatus('Открой это приложение по обычному https-адресу (не как локальный файл) — иначе браузер блокирует загрузку модели распознавания. См. README.md.');
}

// -------------------------------------------------------------------------
// Вкладки
// -------------------------------------------------------------------------
const tabs = document.querySelectorAll('.tab-btn');
const screens = document.querySelectorAll('.screen');
tabs.forEach(btn => {
  btn.addEventListener('click', () => {
    tabs.forEach(b => b.classList.remove('active'));
    screens.forEach(s => s.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById('screen-' + btn.dataset.tab).classList.add('active');
    if (btn.dataset.tab === 'vocab') renderVocabScreen();
    if (btn.dataset.tab === 'settings') renderSettingsScreen();
  });
});

// -------------------------------------------------------------------------
// Экран «Видео»: загрузка, распознавание речи, подсветка слов
// -------------------------------------------------------------------------
const fileInput = document.getElementById('fileInput');
const uploadZone = document.getElementById('uploadZone');
const stage = document.getElementById('stage');
const video = document.getElementById('video');
const subtitleLine = document.getElementById('subtitleLine');
const sprocketsTop = document.getElementById('sprocketsTop');
const sprocketsBottom = document.getElementById('sprocketsBottom');
const transcribeBtn = document.getElementById('transcribeBtn');
const review = document.getElementById('review');
const reviewSub = document.getElementById('reviewSub');
const reviewList = document.getElementById('reviewList');
const againBtn = document.getElementById('againBtn');
const popup = document.getElementById('popup');

for (let i = 0; i < 18; i++) {
  sprocketsTop.appendChild(document.createElement('span'));
  sprocketsBottom.appendChild(document.createElement('span'));
}

const STOPWORDS = new Set(['the','a','an','and','or','but','in','on','at','to','of','is','was','were','be','it','this','that','i','you','he','she','they','we']);

let words = [];          // [{word, start, end}]
let session = [];        // слова, разобранные за текущий просмотр
let activeIdx = -1;
let rafId = null;
let transcriberPromise = null;
let lastClicked = null;  // {word, translation} — контекст для бота

function known() {
  const stored = Store.getKnownWords();
  return new Set([...STOPWORDS, ...stored]);
}

fileInput.addEventListener('change', () => {
  const file = fileInput.files[0];
  if (!file) return;
  video.src = URL.createObjectURL(file);
  stage.style.display = 'block';
  uploadZone.style.display = 'none';
  review.style.display = 'none';
  words = [];
  subtitleLine.innerHTML = '';
  setStatus('видео загружено — жми «Расшифровать речь»');
});

// Несколько CDN на случай, если один из них недоступен в сети пользователя —
// это была вторая причина "не расшифровать" из прошлой версии.
async function loadTransformers() {
  const cdns = [
    'https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.2',
    'https://unpkg.com/@xenova/transformers@2.17.2',
    'https://esm.sh/@xenova/transformers@2.17.2',
  ];
  let lastErr;
  for (const url of cdns) {
    try {
      const lib = await import(/* @vite-ignore */ url);
      lib.env.allowLocalModels = false;
      // без COOP/COEP заголовков SharedArrayBuffer недоступен — явно просим
      // однопоточный WASM, чтобы избежать ошибки инициализации потоков
      if (lib.env.backends?.onnx?.wasm) {
        lib.env.backends.onnx.wasm.numThreads = 1;
      }
      return lib;
    } catch (e) {
      console.error('CDN недоступен:', url, e);
      lastErr = e;
    }
  }
  throw new Error('не удалось загрузить библиотеку распознавания ни с одного CDN — проверь интернет: ' + (lastErr?.message || lastErr));
}

transcribeBtn.addEventListener('click', async () => {
  const file = fileInput.files[0];
  if (!file) return;
  transcribeBtn.disabled = true;

  try {
    setStatus('извлекаю звуковую дорожку…');
    const arrayBuf = await file.arrayBuffer();
    const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    let decoded;
    try {
      decoded = await audioCtx.decodeAudioData(arrayBuf.slice(0));
    } catch (e) {
      throw new Error('браузер не смог декодировать звук из этого видео. Попробуй файл .mp4 со звуком AAC или .webm — не все контейнеры/кодеки поддерживаются напрямую.');
    }

    setStatus('привожу звук к формату Whisper (16кГц, моно)…');
    const targetRate = 16000;
    const length = Math.max(1, Math.ceil(decoded.duration * targetRate));
    const offline = new OfflineAudioContext(1, length, targetRate);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    const samples = rendered.getChannelData(0);

    if (!transcriberPromise) {
      setStatus('загружаю библиотеку распознавания…');
      const { pipeline } = await loadTransformers();
      setStatus('загружаю модель Whisper (один раз, ~40 МБ, дальше кешируется)…');
      transcriberPromise = pipeline('automatic-speech-recognition', 'Xenova/whisper-tiny.en', {
        progress_callback: (d) => {
          if (d.status === 'progress') {
            setStatus(`загружаю модель: ${Math.round(d.progress)}%`);
          }
        },
      });
    }
    const transcriber = await transcriberPromise;

    setStatus('распознаю речь и слова — это может занять минуту-две…');
    const output = await transcriber(samples, {
      return_timestamps: 'word',
      chunk_length_s: 30,
      stride_length_s: 5,
    });

    words = (output.chunks || [])
      .map(c => ({
        word: (c.text || '').trim(),
        start: c.timestamp[0],
        end: c.timestamp[1] ?? (c.timestamp[0] + 0.4),
      }))
      .filter(w => w.word.length > 0);

    if (!words.length) {
      setStatus('не нашлось распознанных слов — возможно, в ролике нет речи на английском в этом фрагменте.');
      return;
    }

    renderSubtitleLine();
    setStatus(`готово — распознано слов: ${words.length}`);
  } catch (err) {
    console.error(err);
    setStatus('не получилось распознать: ' + (err.message || err));
  } finally {
    transcribeBtn.disabled = false;
  }
});

function renderSubtitleLine() {
  const knownSet = known();
  subtitleLine.innerHTML = '';
  words.forEach((w, i) => {
    const span = document.createElement('span');
    const clean = w.word.toLowerCase().replace(/[^\w']/g, '');
    span.className = 'word ' + (knownSet.has(clean) ? '' : 'unknown');
    span.textContent = w.word;
    span.addEventListener('click', (e) => onWordClick(w.word, i, e));
    subtitleLine.appendChild(span);
  });
}

video.addEventListener('play', () => tick());
video.addEventListener('pause', () => { if (rafId) cancelAnimationFrame(rafId); });
video.addEventListener('ended', () => { if (rafId) cancelAnimationFrame(rafId); showReview(); });

function tick() {
  const t = video.currentTime;
  const idx = words.findIndex(w => t >= w.start && t < w.end);
  if (idx !== activeIdx) {
    activeIdx = idx;
    [...subtitleLine.children].forEach((el, i) => {
      el.classList.toggle('active', i === idx);
      el.classList.toggle('past', i < idx);
    });
    if (idx >= 0) subtitleLine.children[idx]?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }
  rafId = requestAnimationFrame(tick);
}

// восстанавливает окружающую фразу вокруг слова — по паузам >0.6с между словами
function sentenceAround(idx) {
  if (idx < 0 || !words.length) return '';
  let start = idx, end = idx;
  while (start > 0 && words[start].start - words[start - 1].end < 0.6) start--;
  while (end < words.length - 1 && words[end + 1].start - words[end].end < 0.6) end++;
  return words.slice(start, end + 1).map(w => w.word).join(' ');
}

async function onWordClick(word, idx, evt) {
  video.pause();
  const rect = evt.currentTarget.getBoundingClientRect();
  popup.style.left = rect.left + 'px';
  popup.style.top = rect.top + 'px';
  popup.style.display = 'block';
  popup.innerHTML = `<div class="en">${word}</div><div class="ru">…</div>`;

  const [translation, def] = await Promise.all([translateWord(word), lookupDefinition(word)]);

  popup.innerHTML = `
    <div class="en">${word}</div>
    <div class="ru">${translation}</div>
    ${def?.definition ? `<div class="def">${def.definition}</div>` : ''}
    <button id="knowBtn">Уже знаю ✓</button>
    <button id="closeBtn" style="margin-left:6px">Закрыть</button>
  `;
  document.getElementById('knowBtn').onclick = () => {
    Store.addKnownWord(word);
    renderSubtitleLine();
    popup.style.display = 'none';
  };
  document.getElementById('closeBtn').onclick = () => popup.style.display = 'none';

  const key = word.toLowerCase();
  if (!session.some(s => s.word.toLowerCase() === key)) {
    session.push({ word, translation, definition: def?.definition || '' });
  }
  Store.upsertVocabEntry({ word, translation, definition: def?.definition || '' });

  lastClicked = { word, translation, sentence: sentenceAround(idx) };
  updateBotContextHint();
}

function showReview() {
  review.style.display = 'block';
  reviewSub.textContent = session.length
    ? `Слов за просмотр: ${session.length}`
    : 'За этот просмотр ты не разобрал ни одного слова.';
  reviewList.innerHTML = '';
  session.forEach(s => {
    const row = document.createElement('div');
    row.className = 'card';
    row.innerHTML = `<div class="en">${s.word}</div><div class="ru">${s.translation}</div>`;
    reviewList.appendChild(row);
  });
}

againBtn.addEventListener('click', () => {
  review.style.display = 'none';
  session = [];
  video.currentTime = 0;
  activeIdx = -1;
});

// -------------------------------------------------------------------------
// Экран «Бот»
// -------------------------------------------------------------------------
const chatLog = document.getElementById('chatLog');
const chatInput = document.getElementById('chatInput');
const chatSend = document.getElementById('chatSend');
const botContextHint = document.getElementById('botContextHint');

function updateBotContextHint() {
  if (!botContextHint) return;
  botContextHint.textContent = lastClicked
    ? `Контекст: «${lastClicked.sentence || lastClicked.word}» → ${lastClicked.word} = ${lastClicked.translation}`
    : 'Контекст появится, как только ты тапнешь по слову в видео.';
}

function addChatMessage(text, from) {
  const div = document.createElement('div');
  div.className = 'msg ' + from;
  div.textContent = text;
  chatLog.appendChild(div);
  chatLog.scrollTop = chatLog.scrollHeight;
}

async function sendChat() {
  const text = chatInput.value.trim();
  if (!text) return;
  chatInput.value = '';
  addChatMessage(text, 'user');
  addChatMessage('…', 'bot-loading');

  const settings = Store.getSettings();
  const context = {
    lastWord: lastClicked?.word,
    lastTranslation: lastClicked?.translation,
    sentence: lastClicked?.sentence,
  };

  const answer = await askBot(text, context, settings);
  chatLog.removeChild(chatLog.lastChild);
  addChatMessage(answer, 'bot');
}

chatSend.addEventListener('click', sendChat);
chatInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendChat(); });
updateBotContextHint();

// -------------------------------------------------------------------------
// Экран «Слова»
// -------------------------------------------------------------------------
function renderVocabScreen() {
  const list = document.getElementById('vocabList');
  const vocab = Store.getVocab().sort((a, b) => b.addedAt - a.addedAt);
  const knownSet = Store.getKnownWords();
  list.innerHTML = '';

  if (!vocab.length) {
    list.innerHTML = '<div class="empty">Пока пусто — разбирай слова во время просмотра, они появятся здесь.</div>';
    return;
  }

  vocab.forEach(v => {
    const isKnown = knownSet.has(v.word.toLowerCase());
    const row = document.createElement('div');
    row.className = 'card';
    row.innerHTML = `
      <div>
        <div class="en">${v.word}</div>
        <div class="ru">${v.translation}${v.definition ? ' · ' + v.definition : ''}</div>
      </div>
      <button class="chip ${isKnown ? 'chip-known' : ''}" data-word="${v.word}">${isKnown ? 'выучено' : 'учу'}</button>
    `;
    row.querySelector('button').addEventListener('click', (e) => {
      Store.addKnownWord(v.word);
      renderVocabScreen();
    });
    list.appendChild(row);
  });
}

// -------------------------------------------------------------------------
// Экран «Настройки»
// -------------------------------------------------------------------------
function renderSettingsScreen() {
  const s = Store.getSettings();
  document.getElementById('providerSelect').value = s.provider;
  document.getElementById('apiKeyInput').value = s.apiKey;
  document.getElementById('modelInput').value = s.model;
  document.getElementById('endpointInput').value = s.endpoint;
}

document.getElementById('saveSettingsBtn').addEventListener('click', () => {
  Store.setSettings({
    provider: document.getElementById('providerSelect').value,
    apiKey: document.getElementById('apiKeyInput').value.trim(),
    model: document.getElementById('modelInput').value.trim(),
    endpoint: document.getElementById('endpointInput').value.trim(),
  });
  const status = document.getElementById('settingsStatus');
  status.textContent = 'Сохранено.';
  setTimeout(() => (status.textContent = ''), 2000);
});

document.getElementById('clearDataBtn').addEventListener('click', () => {
  if (confirm('Удалить весь прогресс (известные слова, словарь, ключ бота)? Это необратимо.')) {
    Store.clearAll();
    renderVocabScreen();
    renderSettingsScreen();
    document.getElementById('settingsStatus').textContent = 'Данные удалены.';
  }
});

// -------------------------------------------------------------------------
// Service worker для офлайн-работы оболочки приложения
// -------------------------------------------------------------------------
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(e => console.error('sw register failed', e));
}
