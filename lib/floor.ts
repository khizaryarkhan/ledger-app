/**
 * The "floor" login: a shared tablet or a machine operator who only works the Floor station.
 * The control is requireOrg(): it refuses this role on every route except those that pass
 * { allowFloor: true } (tests/floor-boundary.test.ts lists them). Middleware only keeps the
 * browser on these pages. Client- and Edge-safe: no imports.
 */

export const FLOOR_ROLE = "floor";
export const FLOOR_HOME = "/floor";

/** The only pages a floor login may open. */
export function isFloorPage(path: string): boolean {
  return path === FLOOR_HOME || path.startsWith("/print/weigh-out/");
}
