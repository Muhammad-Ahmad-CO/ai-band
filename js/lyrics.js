// Turns one line of text (any script) into singable units ("syllables")
// and guesses a speech-synthesis language.

const LATIN_VOWELS = 'aeiouyáàâäãåéèêëíìîïóòôöõúùûüýÿæœ';
const CYR_VOWELS = 'аеёиоуыэюяіїє';
const VOWEL_RE = new RegExp(`[${LATIN_VOWELS}${CYR_VOWELS}]`, 'i');

const ROMAN_URDU_WORDS = new Set(
  ('hai hain mein main tum tu dil ki ka ke ko nahi nahin kya yaar pyar pyaar ho gaya gayi raat meri mera ' +
    'tera teri aur par se hum yeh ye woh wo jab kab bhi sab abhi zindagi aaj kal ishq mohabbat chai baarish ' +
    'barish shaadi khushi ghar dost jaan sanam kar raha rahi thi tha hoon hun apna apni sath saath chal chalo ' +
    'mehndi baraat dulha dulhan yaadein yaad garam thandi bohat bahut kuch kuchh phir dekho suno pagal')
    .split(' ')
);

function graphemes(str) {
  if (typeof Intl !== 'undefined' && Intl.Segmenter) {
    try {
      return Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(str), (s) => s.segment);
    } catch (_) {
      /* fall through */
    }
  }
  return Array.from(str);
}

const isCJK = (s) => /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]/.test(s);
const isArabicScript = (s) => /[\u0600-\u06ff\u0750-\u077f\ufb50-\ufdff\ufe70-\ufeff]/.test(s);
const isIndic = (s) => /[\u0900-\u0dff]/.test(s);
const hasVowelLetters = (s) => VOWEL_RE.test(s);

function splitLatinWord(word) {
  // naive but effective vowel-group syllabifier
  const re = new RegExp(
    `[^${LATIN_VOWELS}${CYR_VOWELS}]*[${LATIN_VOWELS}${CYR_VOWELS}]+(?:[^${LATIN_VOWELS}${CYR_VOWELS}]*$|[^${LATIN_VOWELS}${CYR_VOWELS}](?=[^${LATIN_VOWELS}${CYR_VOWELS}]))?`,
    'gi'
  );
  let parts = word.match(re);
  if (!parts || !parts.length) return [word];
  // keep leftover characters (e.g. trailing punctuation)
  const joined = parts.join('');
  if (joined.length < word.length) parts[parts.length - 1] += word.slice(joined.length);
  // merge silent trailing "e" (e.g. "house" -> "house", "time" -> "time")
  if (parts.length > 1) {
    const last = parts[parts.length - 1];
    if (/^[^aeiouy]*e[^a-z]*$/i.test(last) && !/^[^aeiouy]*[aeiouy]{2}/i.test(last) && last.length <= 3 && /^[a-z]+e/i.test(last) && !/le$/i.test(last)) {
      parts[parts.length - 2] += last;
      parts.pop();
    }
  }
  return parts;
}

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size).join(''));
  return out;
}

function vowelOf(text, fallbackIdx) {
  const t = text.toLowerCase();
  for (const ch of t) {
    if ('aáàâäãåæаяа'.includes(ch)) return 'a';
    if ('eéèêëэеёє'.includes(ch)) return 'e';
    if ('iíìîïyýÿиыіїй'.includes(ch)) return 'i';
    if ('oóòôöõœо'.includes(ch)) return 'o';
    if ('uúùûüую'.includes(ch)) return 'u';
  }
  return ['a', 'o', 'e', 'a', 'u'][fallbackIdx % 5];
}

function onsetOf(text) {
  const t = text.toLowerCase().replace(/^[^a-zа-я]+/, '');
  if (/^(sh|ch|s|z|f|j|c|x|ш|щ|ч|с|з|ф|ж)/.test(t)) return 'fric';
  if (/^(p|b|t|d|k|g|q|п|б|т|д|к|г)/.test(t)) return 'plos';
  return 'soft';
}

/**
 * @returns {{units: {text:string, word:number, vowel:string, onset:string, wordEnd:boolean}[], words:string[], lang:string, display:string}}
 */
export function analyzeLine(raw) {
  const line = (raw || '').replace(/\s+/g, ' ').trim();
  const words = line.length ? line.split(' ') : [];
  const units = [];
  words.forEach((w, wi) => {
    let parts;
    if (isCJK(w)) parts = graphemes(w).filter((g) => g.trim());
    else if (hasVowelLetters(w)) parts = splitLatinWord(w);
    else if (isArabicScript(w)) parts = chunk(graphemes(w), 2);
    else if (isIndic(w)) parts = chunk(graphemes(w), 1);
    else parts = chunk(graphemes(w), 2);
    if (!parts.length) parts = [w];
    parts.forEach((p, pi) => {
      units.push({
        text: p,
        word: wi,
        vowel: vowelOf(p, units.length),
        onset: onsetOf(p),
        wordEnd: pi === parts.length - 1,
      });
    });
  });
  return { units, words, lang: detectLang(line, words), display: line };
}

export function detectLang(line, words) {
  if (/[\u0600-\u06ff]/.test(line)) return /[ےںہٹڈڑ]/.test(line) ? 'ur-PK' : 'ar';
  if (/[\u0900-\u097f]/.test(line)) return 'hi-IN';
  if (/[\u3040-\u30ff]/.test(line)) return 'ja-JP';
  if (/[\uac00-\ud7af]/.test(line)) return 'ko-KR';
  if (/[\u4e00-\u9fff]/.test(line)) return 'zh-CN';
  if (/[\u0400-\u04ff]/.test(line)) return 'ru-RU';
  const lw = words.map((w) => w.toLowerCase().replace(/[^a-z]/g, ''));
  const hits = lw.filter((w) => ROMAN_URDU_WORDS.has(w)).length;
  if (hits >= 2 || (lw.length && hits / lw.length > 0.3)) return 'hi-IN'; // Roman Urdu / Hinglish
  return (typeof navigator !== 'undefined' && navigator.language) || 'en-US';
}

/** Very short lines get repeated so the phrase has enough notes to sound like a tune. */
export function expandForSinging(analysis, minUnits = 6) {
  const { units } = analysis;
  if (!units.length) return analysis;
  let out = units.slice();
  let reps = 1;
  while (out.length < minUnits && reps < 4) {
    const offset = out[out.length - 1].word + 1;
    out = out.concat(units.map((u) => ({ ...u, word: u.word + offset })));
    reps++;
  }
  return { ...analysis, units: out, repeats: reps };
}
