// ---------------------------------------------------------------------------
// Grid shapes: the geometry behind the spatial expression functions.
//
// Imports nothing from the compiler (it sees only a grid's cell keys), so it can move to the
// runtime as a file move when an effect needs it. Only `square` exists; `shapeOf` is the seam
// where a grid's `gridShape` selects another shape.
// ---------------------------------------------------------------------------

import { createSquareShape } from "#compiler/expressions/shapes/square.js";

/** A 0-based cell. */
export interface ShapeCell {
  row: number;
  col: number;
}

/** `orthogonal` steps along edges; `any` also takes corners (on hex both mean hex adjacency). */
export type NeighbourMode = "orthogonal" | "any";

export interface GridShape {
  /** In-grid neighbours of `cell`, clockwise from up. */
  neighbours(cell: ShapeCell, mode: NeighbourMode): ShapeCell[];
  /** Steps between two cells on an empty board. */
  distance(a: ShapeCell, b: ShapeCell, mode: NeighbourMode): number;
}

/** What a shape needs to know about a grid: its cells keyed "row:col". */
export interface GridCells {
  cells?: Record<string, unknown>;
}

// A grid's keys never change after creation, so its shape is derived once per grid object.
const shapes = new WeakMap<object, GridShape>();

export function shapeOf(grid: GridCells): GridShape {
  let shape = shapes.get(grid);
  if (!shape) {
    let rows = 0;
    let cols = 0;
    for (const key of Object.keys(grid.cells ?? {})) {
      const [row, col] = key.split(":").map(Number);
      rows = Math.max(rows, row + 1);
      cols = Math.max(cols, col + 1);
    }
    shape = createSquareShape({ rows, cols });
    shapes.set(grid, shape);
  }
  return shape;
}

export function cellKeyOf(cell: ShapeCell): string {
  return `${cell.row}:${cell.col}`;
}
