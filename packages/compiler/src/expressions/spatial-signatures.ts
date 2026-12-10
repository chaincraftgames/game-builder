// Argument layout of the spatial functions, shared by the compiler passes that must know which
// argument is the `pass` lambda (it rebinds `cell`) and which are positions.

export const SPATIAL_FUNCTIONS = ["distance", "reachable", "pathLength"] as const;
export type SpatialFunction = (typeof SPATIAL_FUNCTIONS)[number];

export function isSpatialFunction(fn: string): fn is SpatialFunction {
  return (SPATIAL_FUNCTIONS as readonly string[]).includes(fn);
}

/** Index of the `pass` argument, or undefined for a function that has none. */
export function passArgIndex(fn: string): number | undefined {
  if (fn === "reachable") return 4;
  if (fn === "pathLength") return 3;
  return undefined;
}

/** `from` and `to`, the first two arguments of every spatial function. */
export const POSITION_ARGS = [0, 1] as const;
