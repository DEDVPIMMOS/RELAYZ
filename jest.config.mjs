// Jest en ESM natif (le projet est "type":"module").
// transform: {} → pas de Babel, Node exécute l'ESM directement
// (lancé via `node --experimental-vm-modules`, cf. script "test").
export default {
  testEnvironment: 'node',
  transform: {},
  testMatch: ['**/tests/**/*.test.js'],
  // pg garde parfois un timer interne ouvert : on force la sortie proprement.
  forceExit: true,
  clearMocks: true,
};
