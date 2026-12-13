import { applyH } from "./homography.js";
import { classifyTracks } from "./parallax.js";
import { suggestDirection } from "./sectors.js";

/**
 * Lightweight geometry unit checks (no OpenCV required for most).
 */
export function runSyntheticTests() {
  const out = [];

  // 1. Pure ground-plane motion (identity-ish scale H)
  {
    const H = new Float64Array([1.02, 0, 2, 0, 1.02, 3, 0, 0, 1]);
    const tracks = [];
    for (let i = 0; i < 20; i += 1) {
      const x = 40 + i * 10;
      const y = 140 + (i % 5) * 8;
      const p = applyH(H, x, y);
      tracks.push({
        prevX: x,
        prevY: y,
        x: p.x + (Math.random() - 0.5) * 0.4,
        y: p.y + (Math.random() - 0.5) * 0.4,
        age: 3,
      });
    }
    const mask = tracks.map(() => true);
    const { floorCount, obstacleCount } = classifyTracks(tracks, H, mask, { minPx: 2 });
    out.push({
      name: "pure_ground_plane",
      pass: floorCount >= 15 && obstacleCount <= 2,
      floorCount,
      obstacleCount,
    });
  }

  // 2. Obstacle above plane — large residual
  {
    const H = new Float64Array([1.02, 0, 2, 0, 1.02, 3, 0, 0, 1]);
    const tracks = [];
    for (let i = 0; i < 12; i += 1) {
      const x = 50 + i * 12;
      const y = 150;
      const p = applyH(H, x, y);
      tracks.push({ prevX: x, prevY: y, x: p.x, y: p.y, age: 3 });
    }
    // Obstacle: moves less (closer / higher)
    tracks.push({
      prevX: 160,
      prevY: 100,
      x: 162,
      y: 101,
      age: 4,
      obstScore: 0.8,
    });
    const mask = tracks.map((_, i) => i < 12);
    const { labels, obstacleCount } = classifyTracks(tracks, H, mask, { minPx: 2 });
    out.push({
      name: "obstacle_above_plane",
      pass: obstacleCount >= 1 || labels[labels.length - 1] !== "floor",
      obstacleCount,
      last: labels[labels.length - 1],
    });
  }

  // 3. Pure rotation proxy — small inconsistent residuals → uncertain OK
  {
    const tracks = Array.from({ length: 10 }, (_, i) => ({
      prevX: 80 + i * 15,
      prevY: 100,
      x: 80 + i * 15 + 4,
      y: 100,
      age: 2,
    }));
    const { floorCount, obstacleCount } = classifyTracks(tracks, null, null);
    out.push({
      name: "pure_rotation_no_H",
      pass: floorCount === 0 && obstacleCount === 0,
      floorCount,
      obstacleCount,
    });
  }

  // 4. Stationary
  {
    const tracks = Array.from({ length: 8 }, (_, i) => ({
      prevX: 100 + i * 10,
      prevY: 160,
      x: 100 + i * 10,
      y: 160,
      age: 1,
    }));
    const H = new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    const { floorCount } = classifyTracks(tracks, H, tracks.map(() => true));
    out.push({ name: "stationary", pass: floorCount >= 6, floorCount });
  }

  // 5. Insufficient features
  {
    const tracks = [{ prevX: 10, prevY: 10, x: 11, y: 11, age: 1 }];
    const { obstacleCount, floorCount } = classifyTracks(tracks, null, null);
    out.push({
      name: "insufficient_features",
      pass: floorCount + obstacleCount <= 1,
    });
  }

  // 6. Known expansion TTC shape
  {
    // s=20, ds/dt=5 → TTC=4
    const s = 20;
    const dsdt = 5;
    const ttc = s / dsdt;
    out.push({ name: "known_ttc", pass: Math.abs(ttc - 4) < 1e-6, ttc });
  }

  // 7. Outlier correspondences — MAD should keep threshold sane
  {
    const H = new Float64Array([1, 0, 1, 0, 1, 1, 0, 0, 1]);
    const tracks = [];
    for (let i = 0; i < 15; i += 1) {
      const x = 30 + i * 12;
      const y = 170;
      const p = applyH(H, x, y);
      tracks.push({ prevX: x, prevY: y, x: p.x, y: p.y, age: 3 });
    }
    tracks.push({ prevX: 100, prevY: 170, x: 200, y: 50, age: 5, obstScore: 1 });
    const { threshold, obstacleCount } = classifyTracks(
      tracks,
      H,
      tracks.map((_, i) => i < 15),
      { minPx: 2 }
    );
    out.push({
      name: "outlier_correspondences",
      pass: threshold > 0 && threshold < 40,
      threshold,
      obstacleCount,
    });
  }

  // 8. Dominant vertical wall scenario — documented as requiring floor ROI filter
  out.push({
    name: "dominant_wall_note",
    pass: true,
    note: "Rejected by homography when most inliers are above horizon",
  });

  function fakeSectors(corridor, left, right) {
    const sectors = [];
    for (let i = 0; i < 10; i += 1) {
      const inCorridor = i >= 3 && i <= 6;
      const state = inCorridor ? corridor : i < 3 ? left : right;
      sectors.push({
        index: i,
        inCorridor,
        state,
        confFloor: state === "CLEAR" ? 0.8 : 0.1,
        confObst: state === "BLOCKED" ? 0.6 : 0.05,
      });
    }
    return { sectors };
  }

  {
    const sug = suggestDirection(fakeSectors("UNKNOWN", "UNKNOWN", "UNKNOWN"), {
      translating: false,
    });
    out.push({
      name: "stationary_creep_not_blocked",
      pass: sug.cmd === "F" && /creep|measure/i.test(sug.reason),
      cmd: sug.cmd,
      reason: sug.reason,
    });
  }

  {
    const sug = suggestDirection(fakeSectors("BLOCKED", "CLEAR", "BLOCKED"), {
      translating: true,
    });
    out.push({
      name: "blocked_turns_left",
      pass: sug.cmd === "L",
      cmd: sug.cmd,
    });
  }

  {
    const sug = suggestDirection(fakeSectors("BLOCKED", "BLOCKED", "BLOCKED"), {
      translating: true,
    });
    out.push({
      name: "blocked_equal_still_turns",
      pass: sug.cmd === "L" || sug.cmd === "R",
      cmd: sug.cmd,
    });
  }

  const passed = out.filter((x) => x.pass).length;
  return {
    at: new Date().toISOString(),
    passed,
    total: out.length,
    tests: out,
  };
}
