import { parseContactBlock, normalizePhone } from '../src/services/contactImporter.js';

describe('normalizePhone', () => {
  test.each([
    ['0612345678', '33612345678'],     // national FR → international
    ['+33612345678', '33612345678'],   // + retiré
    ['0033612345678', '33612345678'],  // 00 retiré
    ['33612345678', '33612345678'],    // déjà international
    ['+33 6 12 34 56 78', '33612345678'], // espaces nettoyés
    ['06.12.34.56.78', '33612345678'], // points nettoyés
  ])('%s → %s', (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });

  test.each([
    ['', null],
    ['abc', null],
    ['12', null],          // trop court
    [null, null],
    [undefined, null],
  ])('invalide %s → null', (input, expected) => {
    expect(normalizePhone(input)).toBe(expected);
  });
});

describe('parseContactBlock', () => {
  test('parse les formats espace / point-virgule / virgule', () => {
    const raw = [
      'Karim 0612345678',
      'Léa;+33687654321',
      'Mehdi, 0788991122',
    ].join('\n');
    const { contacts, errors } = parseContactBlock(raw);
    expect(errors).toHaveLength(0);
    expect(contacts).toEqual([
      { prenom: 'Karim', numero: '33612345678' },
      { prenom: 'Léa', numero: '33687654321' },
      { prenom: 'Mehdi', numero: '33788991122' },
    ]);
  });

  test('gère les prénoms composés', () => {
    const { contacts } = parseContactBlock('Jean Pierre 0612345678');
    expect(contacts[0]).toEqual({ prenom: 'Jean Pierre', numero: '33612345678' });
  });

  test('remonte les lignes invalides en erreurs sans planter', () => {
    const { contacts, errors } = parseContactBlock('justuntoken\nKarim 0612345678\nfoo bar baz');
    expect(contacts).toContainEqual({ prenom: 'Karim', numero: '33612345678' });
    expect(errors.length).toBeGreaterThanOrEqual(1);
  });

  test('ignore les lignes vides', () => {
    const { contacts } = parseContactBlock('\n\nKarim 0612345678\n\n');
    expect(contacts).toHaveLength(1);
  });
});
