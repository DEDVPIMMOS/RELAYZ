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
 * Vrai si `date` tombe dans la fenêtre d'envoi [START_HOUR, END_HOUR[ (heure
 * locale du serveur). Sert de garde-fou au scheduler : même si des messages
 * en retard (rattrapage, retries) deviennent "dus" hors fenêtre, on ne les
 * envoie qu'aux heures autorisées — buildSendSchedule ne protège que la
 * planification, pas l'envoi réel.
 */
export function isWithinSendWindow(date = new Date()) {
  const h = date.getHours();
  return h >= START_HOUR && h < END_HOUR;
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

/**
 * Micro-variation pour éviter que deux messages soient strictement identiques
 * (fingerprinting Meta). C'est un jitter secondaire : la rotation de templates
 * (templateRotator) reste le mécanisme principal.
 *
 * Garantie : la sortie n'est JAMAIS byte-identique à l'entrée. On applique une
 * transformation naturelle au hasard, puis un repli (toggle d'espace final,
 * invisible à l'affichage) si la transformation n'a rien changé.
 */
export function microVary(text) {
  const input = String(text ?? '');

  // 1. Transformation naturelle, appliquée si le motif est présent (sinon no-op).
  const transforms = [
    (s) => s,                          // identité — la diversité vient de l'étape 2
    (s) => s.replace(/\s{2,}/g, ' '),  // normalise les espaces multiples
    (s) => s.replace(/\.+$/, ''),      // retire le(s) point(s) final
    (s) => s.replace(/!+$/, '.'),      // ! final → .
    (s) => s.replace(/\.+$/, '…'),     // point final → points de suspension
    (s) => s.replace(/,\s/, ', '),     // normalise l'espace après virgule
  ];
  const out = transforms[Math.floor(Math.random() * transforms.length)](input).trimEnd();

  // 2. Différenciateur universel à faible visibilité : 0 à 2 espaces finals.
  //    Garantit deux choses, pour TOUT texte (même sans ponctuation à varier) :
  //      - la sortie n'est jamais byte-identique à l'entrée ;
  //      - au moins deux variantes distinctes sont possibles d'un appel à l'autre.
  //    Note : c'est un jitter secondaire ; le mécanisme anti-ban principal reste
  //    la rotation de templates + personnalisation {{prenom}} (templateRotator).
  const spaces = ['', ' ', '  '];
  let candidate;
  do {
    candidate = out + spaces[Math.floor(Math.random() * spaces.length)];
  } while (candidate === input);
  return candidate;
}
