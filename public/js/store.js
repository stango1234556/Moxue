// localStorage can be unavailable (private mode, blocked storage), so every access is guarded.

const DEFAULT_SETTINGS = { size: 0.032, style: 'brush', grid: 'mi', mode: 'trace' };
const GRADE_RANK = { 优: 3, 良: 2, 可: 1 };

function read(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value ? { ...fallback, ...JSON.parse(value) } : { ...fallback };
  } catch {
    return { ...fallback };
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

export const getSettings = () => read('moxue.settings', DEFAULT_SETTINGS);

export const saveSettings = (patch) => write('moxue.settings', { ...getSettings(), ...patch });

export const getProgress = () => read('moxue.progress', {});

export function saveResult(ch, grade, mode) {
  const progress = getProgress();
  const prev = progress[ch] || { best: null, sessions: 0, modes: {} };
  const isBetter = !prev.best || GRADE_RANK[grade] > GRADE_RANK[prev.best];

  progress[ch] = {
    best: isBetter ? grade : prev.best,
    lastGrade: grade,
    sessions: prev.sessions + 1,
    modes: { ...prev.modes, [mode]: true },
    last: Date.now(),
  };
  write('moxue.progress', progress);
  return progress[ch];
}
