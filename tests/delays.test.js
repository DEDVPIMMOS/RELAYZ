import { jest } from '@jest/globals';
import {
  randomDelayMs,
  isWithinSendWindow,
  buildSendSchedule,
  microVary,
} from '../src/utils/delays.js';

// Bornes par défaut (cf. delays.js) : 60-90s, fenêtre 9h-13h.
const MIN_MS = 60_000;
const MAX_MS = 90_000;
const START_HOUR = 9;
const END_HOUR = 13;

describe('randomDelayMs', () => {
  test('reste toujours dans [60s, 90s] sur 5000 tirages', () => {
    for (let i = 0; i < 5000; i++) {
      const d = randomDelayMs();
      expect(d).toBeGreaterThanOrEqual(MIN_MS);
      expect(d).toBeLessThanOrEqual(MAX_MS);
    }
  });

  test('produit de la variété (pas une constante)', () => {
    const set = new Set(Array.from({ length: 200 }, () => randomDelayMs()));
    expect(set.size).toBeGreaterThan(1);
  });
});

describe('isWithinSendWindow', () => {
  const at = (h) => new Date(2026, 4, 25, h, 30, 0); // 25 mai 2026, h:30

  test.each([
    [8, false],
    [9, true],
    [10, true],
    [12, true],
    [13, false],
    [0, false],
    [23, false],
  ])('heure %i → %s', (hour, expected) => {
    expect(isWithinSendWindow(at(hour))).toBe(expected);
  });

  test('borne basse incluse, borne haute exclue', () => {
    expect(isWithinSendWindow(new Date(2026, 4, 25, START_HOUR, 0, 0))).toBe(true);
    expect(isWithinSendWindow(new Date(2026, 4, 25, END_HOUR, 0, 0))).toBe(false);
  });
});

describe('buildSendSchedule', () => {
  test('renvoie exactement N timestamps', () => {
    expect(buildSendSchedule(0)).toHaveLength(0);
    expect(buildSendSchedule(1)).toHaveLength(1);
    expect(buildSendSchedule(50)).toHaveLength(50);
  });

  test('tous les envois tombent dans la fenêtre autorisée', () => {
    for (const d of buildSendSchedule(100)) {
      const h = d.getHours();
      expect(h).toBeGreaterThanOrEqual(START_HOUR);
      expect(h).toBeLessThan(END_HOUR);
    }
  });

  test('au sein d’une même journée, les écarts sont de 60-90s', () => {
    const sched = buildSendSchedule(30);
    for (let i = 1; i < sched.length; i++) {
      const gap = sched[i] - sched[i - 1];
      if (sched[i].getDate() !== sched[i - 1].getDate()) continue; // saut de jour
      expect(gap).toBeGreaterThanOrEqual(MIN_MS);
      expect(gap).toBeLessThanOrEqual(MAX_MS);
    }
  });
});

describe('microVary', () => {
  const samples = [
    'Salut Karim',                 // aucun motif à transformer (cas piège)
    'Hello Léa, dispo ?',
    'Yo, nouveau drop.',
    'Promo!!',
    '  espaces   multiples  ',
    '',
  ];

  test('ne renvoie JAMAIS une chaîne byte-identique à l’entrée', () => {
    for (const s of samples) {
      for (let i = 0; i < 200; i++) {
        expect(microVary(s)).not.toBe(s);
      }
    }
  });

  test('produit au moins 2 variantes distinctes, même sur un texte simple', () => {
    const out = new Set(Array.from({ length: 300 }, () => microVary('Salut Karim')));
    expect(out.size).toBeGreaterThanOrEqual(2);
  });

  test('renvoie toujours une string', () => {
    expect(typeof microVary('test')).toBe('string');
    expect(typeof microVary(undefined)).toBe('string');
  });
});
