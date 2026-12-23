// SPDX-License-Identifier: MIT
// One column means samples, two or more mean x followed by series.
// Each row keeps its input order, including repeated and decreasing x.
export class Samples {
  labels: string[] = [];
  rows: number[][] = [];
  xmin = Infinity;
  xmax = -Infinity;
  ymin = Infinity;
  ymax = -Infinity;
  private columns = 0;
  private lines = 0;
  private tail = "";

  push(chunk: string, done = false) {
    const lines = (this.tail + chunk).split("\n");
    this.tail = done ? "" : lines.pop()!;
    if (this.tail.length > 65536) throw Error("Line too long");
    for (const line of lines) this.read(line.trim());
  }

  private read(line: string) {
    this.lines++;
    if (!line || line.startsWith("#")) return;
    const fields = line.includes(",") ? line.split(",").map((s) => s.trim()) : line.split(/\s+/);
    const values = fields.map((field) => (field === "" ? NaN : Number(field)));
    if (!this.columns) {
      this.columns = fields.length;
      if (this.columns > 7) throw Error("Use one x column and up to six series");
      const header = values.every(Number.isNaN) && fields.every(Boolean);
      this.labels = header ? fields : fields.map((_, i) => (i === 0 ? "x" : "y" + i));
      if (this.columns === 1) this.labels = ["Sample", header ? fields[0]! : "Value"];
      if (this.columns === 2 && !header) this.labels[1] = "y";
      if (header) return;
    }
    if (fields.length !== this.columns || !values.every(Number.isFinite))
      throw Error(
        "Line " +
          this.lines +
          " · expected " +
          this.columns +
          " numeric " +
          (this.columns === 1 ? "value" : "columns"),
      );
    if (this.rows.length >= 100000) throw Error("Stopped after 100,000 samples");
    if (this.columns === 1) values.unshift(this.rows.length + 1);
    this.xmin = Math.min(this.xmin, values[0]!);
    this.xmax = Math.max(this.xmax, values[0]!);
    for (let j = 1; j < values.length; j++) {
      this.ymin = Math.min(this.ymin, values[j]!);
      this.ymax = Math.max(this.ymax, values[j]!);
    }
    this.rows.push(values);
  }
}

export function ticks(min: number, max: number, intervals: number) {
  const span = max - min;
  if (span === 0) return [min];
  const rough = span / Math.max(1, intervals);
  const unit = Math.pow(10, Math.floor(Math.log10(rough)));
  const step = ([1, 2, 5, 10].find((n) => n * unit >= rough) ?? 10) * unit;
  if (!step || !Number.isFinite(step) || Math.abs(min / step) > 1e15) return [min, max];
  const start = Math.ceil(min / step - 1e-10);
  const end = Math.floor(max / step + 1e-10);
  const result = [];
  for (let i = start; i <= end; i++) result.push(Number((i * step).toPrecision(14)));
  return result.length > 1 ? result : [min, max];
}
