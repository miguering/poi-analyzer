/**
 * Pokémon GO rules. They are community observations, not official rules: one new
 * PokéStop per L17 cell, and gyms on reaching 2, 6 and 20 stops and gyms in the
 * L14.
 */
export const GYM_AT = [2, 6, 20] as const;
/**
 * Minimum distance observed between a Power Spot and any active stop or gym, whatever its cell.
 * Several can meet it: only up to two per L14 are active at once, and they rotate.
 */
export const POWERSPOT_MIN_M = 22;

export function gymsFor(count: number): number {
  return GYM_AT.filter((n) => count >= n).length;
}

/** How many stops are missing for the next gym; 0 if there will be no more. */
export function toNextGym(count: number): number {
  const next = GYM_AT.find((n) => count < n);
  return next === undefined ? 0 : next - count;
}
