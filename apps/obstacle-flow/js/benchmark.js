/**
 * 30s no-motor vision benchmarks for three configs.
 */

export async function runBenchmark(runFrameOnce, setConfig, onProgress) {
  const configs = [
    { name: "320x240 / 120", procWidth: 320, procHeight: 240, maxFeatures: 120 },
    { name: "320x240 / 80", procWidth: 320, procHeight: 240, maxFeatures: 80 },
    { name: "240x180 / 50", procWidth: 240, procHeight: 180, maxFeatures: 50 },
  ];
  const results = [];

  for (const cfg of configs) {
    setConfig(cfg);
    const times = [];
    const tEnd = performance.now() + 30000;
    let frames = 0;
    onProgress?.(`Benchmark ${cfg.name}…`);
    while (performance.now() < tEnd) {
      const dt = await runFrameOnce();
      if (dt != null) {
        times.push(dt);
        frames += 1;
      }
      await new Promise((r) => setTimeout(r, 0));
    }
    times.sort((a, b) => a - b);
    const avg = times.length ? times.reduce((s, x) => s + x, 0) / times.length : 0;
    const p95 = times.length
      ? times[Math.min(times.length - 1, Math.floor(times.length * 0.95))]
      : 0;
    const fps = frames / 30;
    results.push({ ...cfg, frames, avgMs: avg, p95Ms: p95, fps });
  }

  // Recommend highest feature config that sustains ~8+ FPS and p95 < 150ms
  let recommended = results[results.length - 1];
  for (const r of results) {
    if (r.fps >= 8 && r.p95Ms < 150) recommended = r;
  }

  return {
    at: new Date().toISOString(),
    results,
    recommended: recommended.name,
  };
}

export function downloadJson(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}
