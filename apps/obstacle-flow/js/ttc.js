/**
 * Time-to-collision from local visual expansion of obstacle clusters.
 * Returns null when evidence is insufficient (rotation-dominated, stationary, etc.).
 */

export function estimateSectorTtc(tracks, labels, sectorIndex, sectorCount, width, opts = {}) {
  const x0 = (sectorIndex / sectorCount) * width;
  const x1 = ((sectorIndex + 1) / sectorCount) * width;
  const pts = [];
  for (let i = 0; i < tracks.length; i += 1) {
    if (labels[i] !== "obstacle") continue;
    const tr = tracks[i];
    if (tr.x < x0 || tr.x >= x1) continue;
    if (!tr.history || tr.history.length < 3) continue;
    pts.push(tr);
  }
  if (pts.length < 3) return null;

  // Pairwise scale change among nearby points.
  const expansions = [];
  for (let i = 0; i < pts.length; i += 1) {
    for (let j = i + 1; j < pts.length; j += 1) {
      const a = pts[i];
      const b = pts[j];
      const ha = a.history[a.history.length - 1];
      const hb = b.history[b.history.length - 1];
      const ha0 = a.history[0];
      const hb0 = b.history[0];
      const dNow = Math.hypot(ha.x - hb.x, ha.y - hb.y);
      const dThen = Math.hypot(ha0.x - hb0.x, ha0.y - hb0.y);
      if (dThen < 4 || dNow < 4) continue;
      const dt = (ha.t - ha0.t) / 1000;
      if (dt < 0.05) continue;
      const s = dNow;
      const dsdt = (dNow - dThen) / dt;
      if (dsdt <= 0.15) continue; // need expansion
      const ttc = s / dsdt;
      if (ttc > 0 && ttc < 12) expansions.push(ttc);
    }
  }
  if (expansions.length < 2) return null;
  expansions.sort((a, b) => a - b);
  const med = expansions[Math.floor(expansions.length / 2)];
  // Translation evidence: mean flow in sector
  let flow = 0;
  let n = 0;
  for (const tr of pts) {
    if (tr.prevX == null) continue;
    flow += Math.hypot(tr.x - tr.prevX, tr.y - tr.prevY);
    n += 1;
  }
  const meanFlow = n ? flow / n : 0;
  if (meanFlow < (opts.minFlow ?? 0.8)) return null;
  return med;
}
