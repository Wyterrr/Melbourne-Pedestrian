export class SpatialGrid<T> {
  private readonly cellSize: number;
  private readonly invCellSize: number;
  private readonly cells = new Map<string, T[]>();

  constructor(cellSizeDeg = 0.0005) {
    this.cellSize = cellSizeDeg;
    this.invCellSize = 1 / cellSizeDeg;
  }

  private cellKey(cx: number, cy: number): string {
    return `${cx}:${cy}`;
  }

  insertPoint(lon: number, lat: number, item: T): void {
    const cx = Math.floor(lon * this.invCellSize);
    const cy = Math.floor(lat * this.invCellSize);
    const key = this.cellKey(cx, cy);
    let bucket = this.cells.get(key);
    if (!bucket) {
      bucket = [];
      this.cells.set(key, bucket);
    }
    bucket.push(item);
  }

  insertBBox(
    minLon: number,
    maxLon: number,
    minLat: number,
    maxLat: number,
    item: T
  ): void {
    const x0 = Math.floor(minLon * this.invCellSize);
    const x1 = Math.floor(maxLon * this.invCellSize);
    const y0 = Math.floor(minLat * this.invCellSize);
    const y1 = Math.floor(maxLat * this.invCellSize);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const key = this.cellKey(cx, cy);
        let bucket = this.cells.get(key);
        if (!bucket) {
          bucket = [];
          this.cells.set(key, bucket);
        }
        bucket.push(item);
      }
    }
  }

  queryPoint(lon: number, lat: number, padDeg = 0): T[] {
    const x0 = Math.floor((lon - padDeg) * this.invCellSize);
    const x1 = Math.floor((lon + padDeg) * this.invCellSize);
    const y0 = Math.floor((lat - padDeg) * this.invCellSize);
    const y1 = Math.floor((lat + padDeg) * this.invCellSize);

    if (x0 === x1 && y0 === y1) {
      return this.cells.get(this.cellKey(x0, y0)) ?? [];
    }

    const seen = new Set<T>();
    const results: T[] = [];
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const bucket = this.cells.get(this.cellKey(cx, cy));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const item = bucket[i];
          if (!seen.has(item)) {
            seen.add(item);
            results.push(item);
          }
        }
      }
    }
    return results;
  }

  clear(): void {
    this.cells.clear();
  }
}
