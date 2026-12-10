import type { GridShape, NeighbourMode, ShapeCell } from "./index.js";

// Clockwise from up (toward row 0); the even indices are the orthogonal directions.
const DIRECTIONS: readonly (readonly [dRow: number, dCol: number])[] = [
  [-1, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
  [1, 0],
  [1, -1],
  [0, -1],
  [-1, -1],
];

export function createSquareShape(bounds: { rows: number; cols: number }): GridShape {
  return {
    neighbours(cell: ShapeCell, mode: NeighbourMode): ShapeCell[] {
      const out: ShapeCell[] = [];
      DIRECTIONS.forEach(([dRow, dCol], index) => {
        if (mode === "orthogonal" && index % 2 !== 0) return;
        const row = cell.row + dRow;
        const col = cell.col + dCol;
        if (row >= 0 && row < bounds.rows && col >= 0 && col < bounds.cols) out.push({ row, col });
      });
      return out;
    },

    distance(a: ShapeCell, b: ShapeCell, mode: NeighbourMode): number {
      const dRow = Math.abs(a.row - b.row);
      const dCol = Math.abs(a.col - b.col);
      return mode === "orthogonal" ? dRow + dCol : Math.max(dRow, dCol);
    },
  };
}
