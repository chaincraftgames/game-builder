import { cellKeyOf } from "#compiler/expressions/shapes/index.js";
import type { GridShape, NeighbourMode, ShapeCell } from "#compiler/expressions/shapes/index.js";

/**
 * Breadth-first search from one cell, resumable layer by layer. A cell that fails `canPass` is
 * still reached (it gets a step count) but never expanded through; `from` is always expanded.
 * `canPass` runs lazily, when a cell's layer is expanded, so a search to depth k never tests
 * the cells it only reaches at depth k.
 */
export class PathSearch {
  private readonly counts = new Map<string, number>();
  // Cells discovered at `depth` that have not been expanded yet.
  private frontier: ShapeCell[];
  private depth = 0;

  constructor(
    private readonly shape: GridShape,
    from: ShapeCell,
    private readonly mode: NeighbourMode,
    private readonly canPass: (cell: ShapeCell) => boolean,
  ) {
    this.counts.set(cellKeyOf(from), 0);
    this.frontier = [from];
  }

  /** Shortest step count per "row:col" discovered so far. */
  get stepCounts(): ReadonlyMap<string, number> {
    return this.counts;
  }

  /** Discovers every cell within `depth` steps, continuing from where the search stopped. */
  extendTo(depth: number): void {
    while (this.depth + 1 <= depth && this.frontier.length > 0) this.expandLayer();
  }

  /** Steps to `target`, searching only as deep as needed; undefined when it takes more than `budget`. */
  stepsTo(target: ShapeCell, budget = Infinity): number | undefined {
    const key = cellKeyOf(target);
    while (!this.counts.has(key) && this.depth + 1 <= budget && this.frontier.length > 0) {
      this.expandLayer();
    }
    const steps = this.counts.get(key);
    return steps !== undefined && steps <= budget ? steps : undefined;
  }

  private expandLayer(): void {
    const next: ShapeCell[] = [];
    for (const cell of this.frontier) {
      if (this.depth > 0 && !this.canPass(cell)) continue;
      for (const neighbour of this.shape.neighbours(cell, this.mode)) {
        const key = cellKeyOf(neighbour);
        if (this.counts.has(key)) continue;
        this.counts.set(key, this.depth + 1);
        next.push(neighbour);
      }
    }
    this.frontier = next;
    this.depth++;
  }
}
