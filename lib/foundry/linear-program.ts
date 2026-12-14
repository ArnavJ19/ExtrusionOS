/**
 * Small dense two-phase simplex for the foundry charge advisor (tens of variables, tens of rows).
 * Minimises c·x subject to rows of the form a·x (<=|>=|=) rhs and x >= 0. Bland's rule prevents cycling.
 */
export type LpRow = { coef: number[]; rel: "<=" | ">=" | "="; rhs: number };
export type LpResult = { status: "optimal"; x: number[]; objective: number } | { status: "infeasible" | "unbounded" };

const EPS = 1e-9;

export function solveLinearProgram(c: number[], rows: LpRow[]): LpResult {
  const n = c.length;
  const norm = rows.map((r) => r.rhs < 0
    ? { coef: r.coef.map((v) => -v), rel: (r.rel === "<=" ? ">=" : r.rel === ">=" ? "<=" : "=") as LpRow["rel"], rhs: -r.rhs }
    : r);
  const m = norm.length;
  const slackCount = norm.filter((r) => r.rel !== "=").length;
  const artCount = norm.filter((r) => r.rel !== "<=").length;
  const width = n + slackCount + artCount;
  const T: number[][] = [];
  const basis: number[] = [];
  const artificial = new Set<number>();
  let s = n, a = n + slackCount;
  for (const r of norm) {
    const row = new Array(width + 1).fill(0);
    r.coef.forEach((v, j) => { row[j] = v; });
    row[width] = r.rhs;
    if (r.rel === "<=") { row[s] = 1; basis.push(s++); }
    else {
      if (r.rel === ">=") row[s++] = -1;
      row[a] = 1; artificial.add(a); basis.push(a++);
    }
    T.push(row);
  }

  const pivot = (pr: number, pc: number) => {
    const p = T[pr][pc];
    for (let j = 0; j <= width; j++) T[pr][j] /= p;
    for (let i = 0; i < m; i++) {
      if (i === pr || Math.abs(T[i][pc]) < EPS) continue;
      const f = T[i][pc];
      for (let j = 0; j <= width; j++) T[i][j] -= f * T[pr][j];
    }
    basis[pr] = pc;
  };

  const run = (cost: number[], allowed: (j: number) => boolean): "optimal" | "unbounded" => {
    for (let guard = 0; guard < 5000; guard++) {
      let enter = -1;
      for (let j = 0; j < width && enter < 0; j++) {
        if (!allowed(j) || basis.includes(j)) continue;
        let reduced = cost[j];
        for (let i = 0; i < m; i++) reduced -= cost[basis[i]] * T[i][j];
        if (reduced < -EPS) enter = j;
      }
      if (enter < 0) return "optimal";
      let leave = -1, best = Infinity;
      for (let i = 0; i < m; i++) {
        if (T[i][enter] <= EPS) continue;
        const ratio = T[i][width] / T[i][enter];
        if (ratio < best - EPS || (Math.abs(ratio - best) <= EPS && basis[i] < basis[leave])) { best = ratio; leave = i; }
      }
      if (leave < 0) return "unbounded";
      pivot(leave, enter);
    }
    return "unbounded";
  };

  const phase1 = new Array(width).fill(0);
  artificial.forEach((j) => { phase1[j] = 1; });
  run(phase1, () => true);
  const infeasibility = basis.reduce((sum, b, i) => sum + (artificial.has(b) ? T[i][width] : 0), 0);
  if (infeasibility > 1e-6) return { status: "infeasible" };
  for (let i = 0; i < m; i++) {
    if (!artificial.has(basis[i])) continue;
    const j = T[i].findIndex((v, k) => k < width && !artificial.has(k) && Math.abs(v) > EPS);
    if (j >= 0) pivot(i, j);
  }
  const phase2 = new Array(width).fill(0);
  c.forEach((v, j) => { phase2[j] = v; });
  if (run(phase2, (j) => !artificial.has(j)) === "unbounded") return { status: "unbounded" };
  const x = new Array(n).fill(0);
  basis.forEach((b, i) => { if (b < n) x[b] = T[i][width]; });
  return { status: "optimal", x, objective: c.reduce((sum, v, j) => sum + v * x[j], 0) };
}
