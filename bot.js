// bot.js — «простенький AI-бот», который понимает контекст просмотра
// (текущее предложение, последнее разобранное слово, его перевод и
// определение) и отвечает простым языком.
//
// Два режима:
//  1. Офлайн (по умолчанию, работает сразу без единого ключа) —
//     набор шаблонов + словарные данные. Честно ограниченный, но
//     покрывает типичные вопросы новичка: "что значит это слово",
//     "почему тут -ing", "как переводится фраза" и т.п.
//  2. Онлайн (если в Настройках указан свой API-ключ OpenAI или
//     Anthropic) — вопрос с контекстом уходит напрямую в выбранный
//     API, ответ настоящей модели показывается как есть.

import { translateWord, lookupDefinition } from './dictionary.js';

function detectTenseHint(word) {
  const w = word.toLowerCase();
  if (/ing$/.test(w)) return 'Окончание -ing обычно означает длящееся действие (Present/Past Continuous) или герундий — форму глагола, которая ведёт себя как существительное.';
  if (/ed$/.test(w)) return 'Окончание -ed чаще всего означает прошедшее время (Past Simple) или причастие прошедшего времени (Past Participle) у правильных глаголов.';
  if (/^(will|shall)$/.test(w)) return 'Это модальный глагол будущего времени — после него идёт основной глагол без "to".';
  if (/^(have|has|had)$/.test(w)) return 'Это вспомогательный глагол для перфектных времён (Present/Past Perfect) — показывает, что действие уже завершено к какому-то моменту.';
  if (/^(is|am|are|was|were|be|been|being)$/.test(w)) return 'Это форма глагола "быть" (to be) — часто используется как вспомогательный глагол в Continuous и пассивном залоге.';
  return null;
}

const MODALS_EXPLAIN = {
  can: 'способность или разрешение ("умею" / "можно")',
  could: 'вежливая просьба или способность в прошлом',
  may: 'разрешение или вероятность',
  might: 'слабая вероятность ("может быть")',
  must: 'уверенность или обязанность ("должен")',
  should: 'совет ("стоило бы")',
  would: 'вежливая просьба или гипотетическое действие',
};

function classifyQuestion(text) {
  const t = text.toLowerCase();
  if (/что знач|перевод|как перевод/.test(t)) return 'translate';
  if (/врем|tense|почему -?ing|почему -?ed/.test(t)) return 'tense';
  if (/произнош|как читается|звучит/.test(t)) return 'pronunciation';
  if (/пример|предложени/.test(t)) return 'example';
  if (/грамматик|почему так|объясни/.test(t)) return 'grammar';
  return 'general';
}

/**
 * Достаёт из вопроса конкретное английское слово, если оно там есть,
 * иначе использует последнее слово, по которому кликнул пользователь.
 */
function extractTargetWord(text, fallbackWord) {
  const match = text.match(/[A-Za-z']{2,}/g);
  if (match && match.length) {
    // берём самое длинное английское слово из вопроса — обычно это и есть предмет вопроса
    return match.sort((a, b) => b.length - a.length)[0];
  }
  return fallbackWord;
}

async function answerOffline(question, context) {
  const kind = classifyQuestion(question);
  const targetWord = extractTargetWord(question, context.lastWord);

  if (!targetWord) {
    return 'Тапни по любому слову в субтитрах или спроси про конкретное английское слово — я подскажу.';
  }

  const [translation, def] = await Promise.all([
    translateWord(targetWord),
    lookupDefinition(targetWord),
  ]);

  const modalNote = MODALS_EXPLAIN[targetWord.toLowerCase()];
  const tenseNote = detectTenseHint(targetWord);

  switch (kind) {
    case 'translate':
      return `«${targetWord}» переводится как «${translation}».` +
        (def?.definition ? ` По-английски это значит: ${def.definition}.` : '');

    case 'tense':
      if (tenseNote) return tenseNote;
      if (modalNote) return `«${targetWord}» — модальный глагол, выражает ${modalNote}.`;
      return `У «${targetWord}» нет явного признака времени в самой форме слова — время обычно понятно по вспомогательному глаголу рядом с ним.`;

    case 'pronunciation':
      return def?.phonetic
        ? `Произношение «${targetWord}»: ${def.phonetic}`
        : `Транскрипции для «${targetWord}» не нашлось в словаре — попробуй прогнать через встроенный синтезатор речи телефона.`;

    case 'example':
      return def?.example
        ? `Пример из словаря: "${def.example}" — а переводится «${targetWord}» как «${translation}».`
        : `Готового примера для «${targetWord}» в словаре нет, но переводится оно как «${translation}».`;

    case 'grammar':
      return [
        modalNote && `Это модальный глагол: выражает ${modalNote}.`,
        tenseNote,
        def?.partOfSpeech && `Часть речи: ${def.partOfSpeech}.`,
        `Перевод: «${translation}».`,
      ].filter(Boolean).join(' ');

    default:
      return [
        `«${targetWord}» — «${translation}»` + (def?.partOfSpeech ? ` (${def.partOfSpeech})` : '') + '.',
        def?.definition && `Значение по-английски: ${def.definition}.`,
        'Спроси конкретнее — про перевод, время, произношение или пример — отвечу подробнее.',
      ].filter(Boolean).join(' ');
  }
}

async function answerOnline(question, context, settings) {
  const sentenceContext = context.sentence
    ? `Текущая фраза в видео: "${context.sentence}".`
    : '';
  const wordContext = context.lastWord
    ? `Последнее разобранное слово: "${context.lastWord}"${context.lastTranslation ? ` (перевод: ${context.lastTranslation})` : ''}.`
    : '';

  const systemPrompt =
    'Ты — простой и дружелюбный помощник по изучению английского языка внутри приложения ' +
    '«Слово·Кадр». Пользователь смотрит видео на английском и разбирает незнакомые слова. ' +
    'Отвечай ПРОСТЫМ языком, по-русски, коротко (2-4 предложения), без лишних вступлений. ' +
    'Если вопрос касается конкретного слова — объясняй перевод, грамматику или употребление ' +
    'именно в контексте фразы из видео, если он есть.\n' +
    sentenceContext + ' ' + wordContext;

  if (settings.provider === 'openai') {
    const res = await fetch(settings.endpoint || 'https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.apiKey}`,
      },
      body: JSON.stringify({
        model: settings.model || 'gpt-4o-mini',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: question },
        ],
        max_tokens: 300,
      }),
    });
    if (!res.ok) throw new Error(`OpenAI API вернул ошибку ${res.status}`);
    const data = await res.json();
    return data.choices?.[0]?.message?.content?.trim() || 'Пустой ответ от модели.';
  }

  if (settings.provider === 'anthropic') {
    const res = await fetch(settings.endpoint || 'https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': settings.apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: settings.model || 'claude-haiku-4-5-20251001',
        max_tokens: 300,
        system: systemPrompt,
        messages: [{ role: 'user', content: question }],
      }),
    });
    if (!res.ok) throw new Error(`Anthropic API вернул ошибку ${res.status}`);
    const data = await res.json();
    return data.content?.[0]?.text?.trim() || 'Пустой ответ от модели.';
  }

  throw new Error('Неизвестный провайдер бота');
}

/**
 * @param {string} question - вопрос пользователя (можно по-русски)
 * @param {{lastWord?: string, lastTranslation?: string, sentence?: string}} context
 * @param {object} settings - из Store.getSettings()
 */
export async function askBot(question, context, settings) {
  if (settings?.provider && settings.provider !== 'none' && settings.apiKey) {
    try {
      return await answerOnline(question, context, settings);
    } catch (e) {
      console.error('онлайн-бот не ответил, переключаюсь на офлайн-режим', e);
      const offline = await answerOffline(question, context);
      return `(не удалось достучаться до онлайн-модели: ${e.message}, отвечаю в офлайн-режиме)\n${offline}`;
    }
  }
  return answerOffline(question, context);
}
