// dictionary.js — перевод слова и его словарное определение.
// Оба источника бесплатные и не требуют ключей:
//   - MyMemory: перевод en -> ru
//   - dictionaryapi.dev: часть речи, определение, пример на английском

const translationCache = new Map();
const definitionCache = new Map();

export async function translateWord(word) {
  const key = word.toLowerCase();
  if (translationCache.has(key)) return translationCache.get(key);
  try {
    const res = await fetch(
      `https://api.mymemory.translated.net/get?q=${encodeURIComponent(word)}&langpair=en|ru`
    );
    const data = await res.json();
    const translation = data?.responseData?.translatedText || '—';
    translationCache.set(key, translation);
    return translation;
  } catch (e) {
    console.error('translateWord failed', e);
    return 'не удалось перевести';
  }
}

export async function lookupDefinition(word) {
  const key = word.toLowerCase().replace(/[^a-z']/g, '');
  if (!key) return null;
  if (definitionCache.has(key)) return definitionCache.get(key);
  try {
    const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(key)}`);
    if (!res.ok) {
      definitionCache.set(key, null);
      return null;
    }
    const data = await res.json();
    const entry = data?.[0];
    if (!entry) return null;

    const meaning = entry.meanings?.[0];
    const def = meaning?.definitions?.[0];
    const result = {
      phonetic: entry.phonetic || entry.phonetics?.find(p => p.text)?.text || '',
      partOfSpeech: meaning?.partOfSpeech || '',
      definition: def?.definition || '',
      example: def?.example || '',
    };
    definitionCache.set(key, result);
    return result;
  } catch (e) {
    console.error('lookupDefinition failed', e);
    return null;
  }
}
