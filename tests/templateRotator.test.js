import { pickTemplate, renderTemplate } from '../src/services/templateRotator.js';

describe('pickTemplate', () => {
  const templates = ['Message A {{prenom}}', 'Message B {{prenom}}', 'Message C {{prenom}}'];

  test('renvoie toujours un template de la liste', () => {
    for (let id = 0; id < 100; id++) {
      expect(templates).toContain(pickTemplate(templates, id));
    }
  });

  test('la rotation couvre tous les templates sur un éventail d’IDs', () => {
    const used = new Set();
    for (let id = 0; id < 100; id++) used.add(pickTemplate(templates, id));
    expect(used.size).toBe(templates.length);
  });

  test('fonctionne avec un seul template', () => {
    expect(pickTemplate(['unique {{prenom}}'], 7)).toBe('unique {{prenom}}');
  });

  test('lève une erreur si aucun template', () => {
    expect(() => pickTemplate([], 1)).toThrow();
    expect(() => pickTemplate(null, 1)).toThrow();
  });
});

describe('renderTemplate', () => {
  test('remplace {{prenom}} par la valeur', () => {
    const out = renderTemplate('Salut {{prenom}}, ça va ?', { prenom: 'Karim' });
    expect(out).toContain('Karim');
    expect(out).not.toContain('{{prenom}}');
  });

  test('remplace toutes les occurrences', () => {
    const out = renderTemplate('{{prenom}} {{prenom}}', { prenom: 'Léa' });
    expect(out).not.toContain('{{prenom}}');
    expect((out.match(/Léa/g) || []).length).toBe(2);
  });

  test('variable manquante → chaîne vide, pas de crash', () => {
    const out = renderTemplate('Hello {{prenom}}', {});
    expect(out).not.toContain('{{prenom}}');
  });

  test('applique une micro-variation (jamais byte-identique au texte substitué brut)', () => {
    const brut = 'Salut Karim';
    // renderTemplate passe par microVary → la sortie diffère du substitué brut.
    for (let i = 0; i < 50; i++) {
      expect(renderTemplate('Salut {{prenom}}', { prenom: 'Karim' })).not.toBe(brut);
    }
  });
});
