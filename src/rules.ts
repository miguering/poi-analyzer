/**
 * Reglas de Pokémon GO. Son observaciones de la comunidad, no reglas oficiales:
 * una poképarada nueva por celda L17, y gimnasios al llegar a 2, 6 y 20 paradas
 * y gimnasios en la L14.
 */
export const GYM_AT = [2, 6, 20] as const;
/** Distancia mínima observada entre un nodo energético y cualquier parada o gimnasio. */
export const POWERSPOT_MIN_M = 22;

export function gymsFor(count: number): number {
  return GYM_AT.filter((n) => count >= n).length;
}

/** Cuántas paradas faltan para el siguiente gimnasio; 0 si ya no habrá más. */
export function toNextGym(count: number): number {
  const next = GYM_AT.find((n) => count < n);
  return next === undefined ? 0 : next - count;
}
