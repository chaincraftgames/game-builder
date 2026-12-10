import { shapeOf } from "../index.js";
import { createSquareShape } from "../square.js";
import { PathSearch } from "../path-search.js";
import type { ShapeCell } from "../index.js";

const cells = (rows: number, cols: number) => {
  const out: Record<string, null> = {};
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) out[`${r}:${c}`] = null;
  return out;
};
const keys = (list: ShapeCell[]) => list.map((c) => `${c.row}:${c.col}`);

describe("square shape", () => {
  const shape = createSquareShape({ rows: 3, cols: 4 });

  it("lists orthogonal neighbours clockwise from up", () => {
    expect(keys(shape.neighbours({ row: 1, col: 1 }, "orthogonal"))).toEqual(["0:1", "1:2", "2:1", "1:0"]);
  });

  it("lists all eight neighbours clockwise from up in any mode", () => {
    expect(keys(shape.neighbours({ row: 1, col: 1 }, "any"))).toEqual([
      "0:1", "0:2", "1:2", "2:2", "2:1", "2:0", "1:0", "0:0",
    ]);
  });

  it("leaves out cells beyond the edges", () => {
    expect(keys(shape.neighbours({ row: 0, col: 0 }, "orthogonal"))).toEqual(["0:1", "1:0"]);
    expect(keys(shape.neighbours({ row: 2, col: 3 }, "any"))).toEqual(["1:3", "2:2", "1:2"]);
  });

  it("measures Manhattan and Chebyshev distance", () => {
    expect(shape.distance({ row: 0, col: 0 }, { row: 2, col: 3 }, "orthogonal")).toBe(5);
    expect(shape.distance({ row: 0, col: 0 }, { row: 2, col: 3 }, "any")).toBe(3);
    expect(shape.distance({ row: 2, col: 3 }, { row: 2, col: 3 }, "any")).toBe(0);
  });
});

describe("shapeOf", () => {
  it("takes the grid's bounds from its cell keys", () => {
    const shape = shapeOf({ cells: cells(2, 3) });
    expect(keys(shape.neighbours({ row: 1, col: 2 }, "any"))).toEqual(["0:2", "1:1", "0:1"]);
  });

  it("returns the same shape for the same grid", () => {
    const grid = { cells: cells(2, 2) };
    expect(shapeOf(grid)).toBe(shapeOf(grid));
  });
});

describe("PathSearch", () => {
  const shape = createSquareShape({ rows: 5, cols: 5 });
  const origin = { row: 0, col: 0 };
  const search = (canPass: (cell: ShapeCell) => boolean = () => true) =>
    new PathSearch(shape, origin, "orthogonal", canPass);
  const counts = (s: PathSearch) => Object.fromEntries(s.stepCounts);

  it("counts the shortest steps to each cell within the depth", () => {
    const s = search();
    s.extendTo(2);
    expect(counts(s)).toEqual({ "0:0": 0, "0:1": 1, "1:0": 1, "0:2": 2, "1:1": 2, "2:0": 2 });
  });

  it("matches a fresh search to the same depth after resuming", () => {
    const resumed = search();
    resumed.extendTo(2);
    resumed.extendTo(4);
    const fresh = search();
    fresh.extendTo(4);
    expect(counts(resumed)).toEqual(counts(fresh));
  });

  it("evaluates canPass only for the layers a resumed search adds", () => {
    const tested: string[] = [];
    const s = search((cell) => {
      tested.push(`${cell.row}:${cell.col}`);
      return true;
    });
    s.extendTo(2);
    expect(tested.sort()).toEqual(["0:1", "1:0"]);
    tested.length = 0;
    s.extendTo(4);
    // Only depth 2 and 3 cells are expanded; the depth 1 cells are not tested again.
    expect(tested.every((key) => shape.distance(origin, { row: +key[0], col: +key[2] }, "orthogonal") >= 2)).toBe(true);
    expect(tested.length).toBeGreaterThan(0);
  });

  it("never tests the start with canPass", () => {
    const tested: string[] = [];
    search((cell) => (tested.push(`${cell.row}:${cell.col}`), true)).extendTo(3);
    expect(tested).not.toContain("0:0");
  });

  it("records a cell that fails canPass without expanding through it", () => {
    const s = search((cell) => !(cell.row === 0 && cell.col === 1));
    s.extendTo(2);
    expect(s.stepCounts.get("0:1")).toBe(1);
    expect(s.stepCounts.get("0:2")).toBeUndefined(); // 0:1 is not expanded, so the straight route is closed
    expect(s.stepCounts.get("1:1")).toBe(2);
    s.extendTo(4);
    expect(s.stepCounts.get("0:2")).toBe(4); // reached around, not through
  });

  it("stops searching once the target is found", () => {
    const tested: string[] = [];
    const s = search((cell) => (tested.push(`${cell.row}:${cell.col}`), true));
    expect(s.stepsTo({ row: 0, col: 2 })).toBe(2);
    expect(tested.sort()).toEqual(["0:1", "1:0"]);
  });

  it("returns undefined beyond the budget and finds it later with a larger one", () => {
    const s = search();
    expect(s.stepsTo({ row: 2, col: 2 }, 3)).toBeUndefined();
    expect(s.stepsTo({ row: 2, col: 2 }, 4)).toBe(4);
  });

  it("returns undefined for a target it can never reach", () => {
    const s = search((cell) => cell.col !== 1);
    expect(s.stepsTo({ row: 0, col: 3 })).toBeUndefined();
  });
});
