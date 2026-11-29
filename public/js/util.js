const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]);

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const requests = new Map();

export function api(url) {
  if (!requests.has(url)) {
    const request = fetch(url)
      .then((res) => {
        if (!res.ok) throw Object.assign(new Error(`${res.status} ${url}`), { status: res.status });
        return res.json();
      })
      .catch((err) => {
        requests.delete(url);
        throw err;
      });
    requests.set(url, request);
  }
  return requests.get(url);
}

// Pronunciation through the browser's own Chinese voice. Speak buttons stay hidden (via the
// `can-speak` class on <html>) on systems that have no Chinese voice installed.
const speech = typeof speechSynthesis === 'undefined' ? null : speechSynthesis;

function chineseVoice() {
  const voices = speech?.getVoices().filter((v) => /^zh/i.test(v.lang)) || [];
  return voices.find((v) => /CN|Hans/i.test(v.lang)) || voices[0] || null;
}

function updateSpeechSupport() {
  document.documentElement.classList.toggle('can-speak', Boolean(chineseVoice()));
}

export function initSpeech() {
  if (!speech) return;
  updateSpeechSupport();
  speech.addEventListener('voiceschanged', updateSpeechSupport);
  document.addEventListener('click', (e) => {
    const button = e.target.closest('[data-speak]');
    const voice = button && chineseVoice();
    if (!voice) return;
    e.preventDefault();
    speech.cancel();
    const utterance = new SpeechSynthesisUtterance(button.dataset.speak);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.rate = 0.8;
    speech.speak(utterance);
  });
}

export const speakButton = (text) =>
  `<button class="speak" type="button" data-speak="${esc(text)}" title="Hear it" aria-label="Hear ${esc(text)} pronounced">🔊</button>`;

export async function nextCharacter(ch) {
  try {
    const sets = await api('/api/sets');
    const all = sets.flatMap((set) => set.characters.map((c) => c.char));
    const i = all.indexOf(ch);
    return i > -1 ? all[(i + 1) % all.length] : null;
  } catch {
    return null;
  }
}
