// =============================================================================
// relayz — helper de validation Zod
// =============================================================================
// Renvoie un middleware Express qui :
//   - parse req.body avec le schema fourni
//   - en cas d'invalide → 400 avec issues flatten()
//   - en cas de valide → remplace req.body par les données parsées (typées,
//     coerced, stripped) avant d'appeler next()
// =============================================================================

export function validateBody(schema) {
  return (req, res, next) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'validation',
        issues: parsed.error.flatten(),
      });
    }
    req.body = parsed.data;
    return next();
  };
}
