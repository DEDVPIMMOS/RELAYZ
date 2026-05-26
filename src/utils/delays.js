import 'dotenv/config';

const MIN = Number(process.env.DELAY_MIN_SECONDS) || 60;
const MAX = Number(process.env.DELAY_MAX_SECONDS) || 90;
const START_HOUR = Number(process.env.SEND_WINDOW_START_HOUR) || 9;
const END_HOUR = Number(process.env.SEND_WINDOW_END_HOUR) || 13;

export function randomDelayMs() {
  const sec = Math.floor(Math.random() * (MAX - MIN + 1)) + MIN;
  return sec * 1000;
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Étale N envois sur la fenêtre du matin (par défaut 9h-13h).
 * Renvoie un tableau de Date (timestamps prévus), espacés de 60-90s aléatoires,
 * démarrant à START_HOUR si on est avant, sinon dans 1 minute.
 */
export function buildSendSchedule(count, baseDate = new Date()) {
  const schedule = [];
  let cursor = new Date(baseDate);

  const todayStart = new Date(cursor);
  todayStart.setHours(START_HOUR, 0, 0, 0);
  if (cursor < todayStart) cursor = todayStart;

  for (let i = 0; i < count; i++) {
    // Si on dépasse la fenêtre du jour, on passe au lendemain START_HOUR.
    const endOfWindow = new Date(cursor);
    endOfWindow.setHours(END_HOUR, 0, 0, 0);
    if (cursor >= endOfWindow) {
      cursor = new Date(cursor);
      cursor.setDate(cursor.getDate() + 1);
      cursor.setHours(START_HOUR, 0, 0, 0);
    }
    schedule.push(new Date(cursor));
    cursor = new Date(cursor.getTime() + randomDelayMs());
  }
  return schedule;
}

/** Petite variation de typo : ajoute parfois un espace, change la ponctuation, etc. */
export function microVary(text) {
  const variants = [
    (s) => s,
    (s) => s.replace(/\.$/, ''),
    (s) => s.replace(/!$/, '.'),
    (s) => s.replace(/\s+/g, ' ').trim(),
    (s) => s + ' ',
  ];
  const pick = variants[Math.floor(Math.random() * variants.length)];
  return pick(text);
}
