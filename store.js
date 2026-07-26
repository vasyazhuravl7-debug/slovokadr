// store.js — вся работа с постоянным хранилищем приложения.
// В отличие от прошлой версии (одноразовый HTML-артефакт), это
// самостоятельное приложение — localStorage тут уместен и это то,
// что делает прогресс не «сгорающим» при перезагрузке страницы.

const KEYS = {
  KNOWN_WORDS: 'sk_known_words',
  VOCAB: 'sk_vocab',          // все слова, которые когда-либо разбирали
  SETTINGS: 'sk_settings',    // настройки бота (провайдер/ключ/модель)
};

function safeParse(json, fallback) {
  try {
    const v = JSON.parse(json);
    return v ?? fallback;
  } catch {
    return fallback;
  }
}

export const Store = {
  getKnownWords() {
    return new Set(safeParse(localStorage.getItem(KEYS.KNOWN_WORDS), []));
  },
  setKnownWords(set) {
    localStorage.setItem(KEYS.KNOWN_WORDS, JSON.stringify([...set]));
  },
  addKnownWord(word) {
    const s = this.getKnownWords();
    s.add(word.toLowerCase());
    this.setKnownWords(s);
    return s;
  },

  getVocab() {
    // [{word, translation, definition, addedAt, timesReviewed}]
    return safeParse(localStorage.getItem(KEYS.VOCAB), []);
  },
  upsertVocabEntry(entry) {
    const vocab = this.getVocab();
    const key = entry.word.toLowerCase();
    const existing = vocab.find(v => v.word.toLowerCase() === key);
    if (existing) {
      Object.assign(existing, entry, {
        timesReviewed: (existing.timesReviewed || 0) + 1,
      });
    } else {
      vocab.push({ ...entry, addedAt: Date.now(), timesReviewed: 1 });
    }
    localStorage.setItem(KEYS.VOCAB, JSON.stringify(vocab));
    return vocab;
  },
  removeVocabEntry(word) {
    const vocab = this.getVocab().filter(v => v.word.toLowerCase() !== word.toLowerCase());
    localStorage.setItem(KEYS.VOCAB, JSON.stringify(vocab));
    return vocab;
  },

  getSettings() {
    return safeParse(localStorage.getItem(KEYS.SETTINGS), {
      provider: 'none',   // 'none' | 'openai' | 'anthropic'
      apiKey: '',
      model: '',
      endpoint: '',
    });
  },
  setSettings(settings) {
    localStorage.setItem(KEYS.SETTINGS, JSON.stringify(settings));
  },

  clearAll() {
    Object.values(KEYS).forEach(k => localStorage.removeItem(k));
  },
};
