/**
 * Classic-script port of wall_flow_v3.py (estimate + --plot arrows).
 * Attaches self.wallFlowEstimate(cv, grayA, grayB) -> { pngBytes: Uint8Array, text: string }
 */
(function (root) {
  function createPrinter() {
    const lines = [];
    return {
      print: function () {
        lines.push(Array.prototype.slice.call(arguments).join(" "));
      },
      text: function () {
        return lines.join("\n");
      },
    };
  }

  function wideSearch(cv, a, b) {
    const h = a.rows;
    const w = a.cols;
    const smallW = Math.round((w * 2) / 3);
    const smallH = Math.round((h * 2) / 3);
    const x = new cv.Mat();
    const y = new cv.Mat();
    cv.resize(a, x, new cv.Size(smallW, smallH), 0, 0, cv.INTER_AREA);
    cv.resize(b, y, new cv.Size(smallW, smallH), 0, 0, cv.INTER_AREA);
    const corners = new cv.Mat();
    // Match Python: goodFeaturesToTrack(..., blockSize=5) with no mask.
    cv.goodFeaturesToTrack(x, corners, 80, 0.002, 18, new cv.Mat(), 5);
    const pairs = [];
    for (let i = 0; i < corners.rows; i++) {
      const u = Math.round(corners.data32F[i * 2]);
      const v = Math.round(corners.data32F[i * 2 + 1]);
      const i0 = Math.max(0, u - 23);
      const j0 = Math.max(0, v - 23);
      const i1 = Math.min(x.cols, u + 24);
      const j1 = Math.min(x.rows, v + 24);
      const patch = x.roi(new cv.Rect(i0, j0, Math.max(1, i1 - i0), Math.max(1, j1 - j0)));
      const mean = new cv.Mat();
      const std = new cv.Mat();
      cv.meanStdDev(patch, mean, std);
      const sdev = std.data64F ? std.data64F[0] : std.data32F[0];
      mean.delete();
      std.delete();
      if (sdev < 2) {
        patch.delete();
        continue;
      }
      const scores = new cv.Mat();
      cv.matchTemplate(y, patch, scores, cv.TM_CCOEFF_NORMED);
      const mm = cv.minMaxLoc(scores);
      scores.delete();
      patch.delete();
      if (mm.maxVal >= 0.72) {
        pairs.push([u, v, u + mm.maxLoc.x - i0, v + mm.maxLoc.y - j0]);
      }
    }
    corners.delete();
    x.delete();
    y.delete();
    if (pairs.length < 6) return null;
    const sx = w / smallW;
    const sy = h / smallH;
    const pArr = [];
    const qArr = [];
    for (let k = 0; k < pairs.length; k++) {
      const p = pairs[k];
      pArr.push(p[0] * sx, p[1] * sy);
      qArr.push(p[2] * sx, p[3] * sy);
    }
    return {
      p: cv.matFromArray(pairs.length, 1, cv.CV_32FC2, pArr),
      q: cv.matFromArray(pairs.length, 1, cv.CV_32FC2, qArr),
      n0: pairs.length,
    };
  }

  function track(cv, a, b, wide) {
    let p;
    let guess = null;
    let n0 = 0;
    if (wide) {
      const ws = wideSearch(cv, a, b);
      if (!ws) return null;
      p = ws.p;
      guess = ws.q;
      n0 = ws.n0;
    } else {
      p = new cv.Mat();
      cv.goodFeaturesToTrack(a, p, 300, 0.01, 10, new cv.Mat(), 5);
      n0 = p.rows;
      if (n0 < 6) {
        p.delete();
        return null;
      }
    }

    const q = guess ? guess : new cv.Mat();
    const status = new cv.Mat();
    const err = new cv.Mat();
    const win = new cv.Size(25, 25);
    const termType = (cv.TERM_CRITERIA_COUNT || 1) | (cv.TERM_CRITERIA_EPS || 2);
    const criteria = new cv.TermCriteria(termType, 30, 0.01);
    const maxLevel = wide ? 1 : 3;
    // OpenCV.js exposes OPTFLOW_USE_INITIAL_FLOW (=4); required for wide-search guesses.
    const useInit = typeof cv.OPTFLOW_USE_INITIAL_FLOW === "number" ? cv.OPTFLOW_USE_INITIAL_FLOW : 4;
    const flags = wide ? useInit : 0;
    cv.calcOpticalFlowPyrLK(a, b, p, q, status, err, win, maxLevel, criteria, flags);

    // Match Python: when wide, seed reverse LK with a copy of p + USE_INITIAL_FLOW.
    const back = wide ? p.clone() : new cv.Mat();
    const rev = new cv.Mat();
    const err2 = new cv.Mat();
    cv.calcOpticalFlowPyrLK(b, a, q, back, rev, err2, win, maxLevel, criteria, wide ? useInit : 0);
    err2.delete();

    const keptP = [];
    const keptQ = [];
    for (let i = 0; i < p.rows; i++) {
      if (!status.data[i] || !rev.data[i]) continue;
      const px = p.data32F[i * 2];
      const py = p.data32F[i * 2 + 1];
      const qx = q.data32F[i * 2];
      const qy = q.data32F[i * 2 + 1];
      const bx = back.data32F[i * 2];
      const by = back.data32F[i * 2 + 1];
      if (Math.hypot(bx - px, by - py) >= 1.5) continue;
      if (qx < 0 || qy < 0 || qx >= a.cols || qy >= a.rows) continue;
      keptP.push(px, py);
      keptQ.push(qx, qy);
    }
    status.delete();
    err.delete();
    back.delete();
    rev.delete();
    p.delete();
    if (!guess) q.delete();
    else guess.delete();

    const n = keptP.length / 2;
    if (n < Math.max(6, 0.2 * n0)) return null;
    return {
      x: cv.matFromArray(n, 1, cv.CV_32FC2, keptP),
      y: cv.matFromArray(n, 1, cv.CV_32FC2, keptQ),
      pointsX: chunkPairs(keptP),
      pointsY: chunkPairs(keptQ),
      n: n,
    };
  }

  function chunkPairs(arr) {
    const out = [];
    for (let i = 0; i < arr.length; i += 2) out.push([arr[i], arr[i + 1]]);
    return out;
  }

  function similarity(xArr, yArr) {
    const n = xArr.length;
    let mx = 0,
      my = 0,
      nx = 0,
      ny = 0;
    for (let i = 0; i < n; i++) {
      mx += xArr[i][0];
      my += xArr[i][1];
      nx += yArr[i][0];
      ny += yArr[i][1];
    }
    mx /= n;
    my /= n;
    nx /= n;
    ny /= n;
    let numRe = 0,
      numIm = 0,
      den = 0;
    for (let i = 0; i < n; i++) {
      const ax = xArr[i][0] - mx;
      const ay = xArr[i][1] - my;
      const bx = yArr[i][0] - nx;
      const by = yArr[i][1] - ny;
      numRe += ax * bx + ay * by;
      numIm += ax * by - ay * bx;
      den += ax * ax + ay * ay;
    }
    const d = Math.max(1e-9, den);
    const re = numRe / d;
    const im = numIm / d;
    return { re: re, im: im, abs: Math.hypot(re, im) };
  }

  function hullArea(cv, pointsMat) {
    const hull = new cv.Mat();
    cv.convexHull(pointsMat, hull, false, true);
    const area = cv.contourArea(hull);
    hull.delete();
    return area;
  }

  function det3(H) {
    return (
      H.doubleAt(0, 0) *
        (H.doubleAt(1, 1) * H.doubleAt(2, 2) - H.doubleAt(1, 2) * H.doubleAt(2, 1)) -
      H.doubleAt(0, 1) *
        (H.doubleAt(1, 0) * H.doubleAt(2, 2) - H.doubleAt(1, 2) * H.doubleAt(2, 0)) +
      H.doubleAt(0, 2) *
        (H.doubleAt(1, 0) * H.doubleAt(2, 1) - H.doubleAt(1, 1) * H.doubleAt(2, 0))
    );
  }

  function fit(cv, a, b) {
    const modes = [false, true];
    const dbg = [];
    for (let mi = 0; mi < modes.length; mi++) {
      const wide = modes[mi];
      let pair = null;
      try {
        pair = track(cv, a, b, wide);
      } catch (e) {
        dbg.push((wide ? "wide" : "lk") + ":track-throw:" + (e && e.message ? e.message : e));
        continue;
      }
      if (!pair) {
        dbg.push((wide ? "wide" : "lk") + ":track-null");
        continue;
      }
      dbg.push((wide ? "wide" : "lk") + ":track-n=" + pair.n);
      const x = pair.x;
      const y = pair.y;
      const n = pair.n;

      const hm = new cv.Mat();
      let H = null;
      try {
        const method = typeof cv.RANSAC === "number" ? cv.RANSAC : 8;
        const Hh = cv.findHomography(x, y, method, 3.0, hm);
        if (Hh && !Hh.empty() && Hh.rows === 3) {
          const inliers = cv.countNonZero(hm);
          if (inliers >= Math.max(12, 0.55 * n)) {
            const xi = [];
            const yi = [];
            const xp = [];
            const yp = [];
            for (let i = 0; i < n; i++) {
              if (!hm.data[i]) continue;
              xi.push(x.data32F[i * 2], x.data32F[i * 2 + 1]);
              yi.push(y.data32F[i * 2], y.data32F[i * 2 + 1]);
              xp.push([x.data32F[i * 2], x.data32F[i * 2 + 1]]);
              yp.push([y.data32F[i * 2], y.data32F[i * 2 + 1]]);
            }
            const nin = xi.length / 2;
            if (nin >= 6) {
              const xm = cv.matFromArray(nin, 1, cv.CV_32FC2, xi);
              const ym = cv.matFromArray(nin, 1, cv.CV_32FC2, yi);
              const cov = Math.min(hullArea(cv, xm), hullArea(cv, ym)) / (a.rows * a.cols);
              let denMin = Infinity;
              for (let c = 0; c < 4; c++) {
                const cx = c & 1 ? a.cols : 0;
                const cy = c & 2 ? a.rows : 0;
                denMin = Math.min(
                  denMin,
                  cx * Hh.doubleAt(2, 0) + cy * Hh.doubleAt(2, 1) + Hh.doubleAt(2, 2)
                );
              }
              const det = det3(Hh);
              dbg.push(
                (wide ? "wide" : "lk") +
                  ":H inliers=" +
                  inliers +
                  " cov=" +
                  cov.toFixed(3) +
                  " denMin=" +
                  denMin.toFixed(3) +
                  " det=" +
                  det.toFixed(3)
              );
              if (cov > 0.12 && denMin > 0.25 && det > 0) {
                x.delete();
                y.delete();
                hm.delete();
                return { wide: wide, x: xm, y: ym, H: Hh, pointsX: xp, pointsY: yp };
              }
              xm.delete();
              ym.delete();
            } else {
              dbg.push((wide ? "wide" : "lk") + ":H nin<6");
            }
          } else {
            dbg.push((wide ? "wide" : "lk") + ":H few-inliers=" + inliers + "/" + n);
          }
          Hh.delete();
        } else {
          dbg.push((wide ? "wide" : "lk") + ":H empty");
        }
      } catch (e) {
        dbg.push((wide ? "wide" : "lk") + ":H-throw:" + (e && e.message ? e.message : e));
      }
      hm.delete();

      // Python uses estimateAffinePartial2D; many opencv.js builds only ship estimateAffine2D.
      // Either is fine here — we only need the RANSAC inlier mask (M itself is unused later).
      const estFn =
        typeof cv.estimateAffinePartial2D === "function"
          ? cv.estimateAffinePartial2D.bind(cv)
          : typeof cv.estimateAffine2D === "function"
            ? cv.estimateAffine2D.bind(cv)
            : null;
      if (estFn) {
        const mask = new cv.Mat();
        const method = typeof cv.RANSAC === "number" ? cv.RANSAC : 8;
        const thresh = wide ? 6 : 2;
        let M = null;
        try {
          M = estFn(x, y, mask, method, thresh);
        } catch (e) {
          M = null;
        }
        if (M && !M.empty() && cv.countNonZero(mask) >= Math.max(6, 0.55 * n)) {
          const xi = [];
          const yi = [];
          const xp = [];
          const yp = [];
          for (let i = 0; i < n; i++) {
            if (!mask.data[i]) continue;
            xi.push(x.data32F[i * 2], x.data32F[i * 2 + 1]);
            yi.push(y.data32F[i * 2], y.data32F[i * 2 + 1]);
            xp.push([x.data32F[i * 2], x.data32F[i * 2 + 1]]);
            yp.push([y.data32F[i * 2], y.data32F[i * 2 + 1]]);
          }
          const nin = xi.length / 2;
          if (nin >= 6) {
            let minX = Infinity,
              maxX = -Infinity,
              minY = Infinity,
              maxY = -Infinity;
            for (let i = 0; i < nin; i++) {
              minX = Math.min(minX, xp[i][0]);
              maxX = Math.max(maxX, xp[i][0]);
              minY = Math.min(minY, xp[i][1]);
              maxY = Math.max(maxY, xp[i][1]);
            }
            const spread = Math.hypot(maxX - minX, maxY - minY);
            dbg.push(
              (wide ? "wide" : "lk") +
                ":affine nin=" +
                nin +
                " spread=" +
                spread.toFixed(1) +
                " need=" +
                (0.25 * Math.max(a.rows, a.cols)).toFixed(1)
            );
            if (spread >= 0.25 * Math.max(a.rows, a.cols)) {
              const xm = cv.matFromArray(nin, 1, cv.CV_32FC2, xi);
              const ym = cv.matFromArray(nin, 1, cv.CV_32FC2, yi);
              x.delete();
              y.delete();
              mask.delete();
              M.delete();
              return { wide: wide, x: xm, y: ym, H: null, pointsX: xp, pointsY: yp };
            }
          }
        } else {
          dbg.push(
            (wide ? "wide" : "lk") +
              ":affine fail M=" +
              !!(M && !M.empty()) +
              " inliers=" +
              (M && !M.empty() ? cv.countNonZero(mask) : 0)
          );
        }
        mask.delete();
        if (M) M.delete();
      } else {
        // Last resort: JS RANSAC similarity (same DOF as estimateAffinePartial2D).
        const sim = ransacSimilarity(pair.pointsX, pair.pointsY, wide ? 6 : 2);
        if (sim && sim.pointsX.length >= Math.max(6, 0.55 * n)) {
          const nin = sim.pointsX.length;
          let minX = Infinity,
            maxX = -Infinity,
            minY = Infinity,
            maxY = -Infinity;
          for (let i = 0; i < nin; i++) {
            minX = Math.min(minX, sim.pointsX[i][0]);
            maxX = Math.max(maxX, sim.pointsX[i][0]);
            minY = Math.min(minY, sim.pointsX[i][1]);
            maxY = Math.max(maxY, sim.pointsX[i][1]);
          }
          if (Math.hypot(maxX - minX, maxY - minY) >= 0.25 * Math.max(a.rows, a.cols)) {
            const xi = [];
            const yi = [];
            for (let i = 0; i < nin; i++) {
              xi.push(sim.pointsX[i][0], sim.pointsX[i][1]);
              yi.push(sim.pointsY[i][0], sim.pointsY[i][1]);
            }
            const xm = cv.matFromArray(nin, 1, cv.CV_32FC2, xi);
            const ym = cv.matFromArray(nin, 1, cv.CV_32FC2, yi);
            x.delete();
            y.delete();
            return { wide: wide, x: xm, y: ym, H: null, pointsX: sim.pointsX, pointsY: sim.pointsY };
          }
        }
      }

      x.delete();
      y.delete();
    }
    throw new Error("Unknown: too few consistent, well-spaced matches. [" + dbg.join(" | ") + "]");
  }

  /** RANSAC similarity (scale+rot+translate) when OpenCV affine helpers are missing. */
  function ransacSimilarity(ptsX, ptsY, thresh) {
    const n = ptsX.length;
    if (n < 6) return null;
    let best = null;
    const iters = Math.min(400, 40 * n);
    for (let it = 0; it < iters; it++) {
      const i0 = (Math.random() * n) | 0;
      let i1 = (Math.random() * n) | 0;
      if (i1 === i0) i1 = (i0 + 1) % n;
      const s = similarity([ptsX[i0], ptsX[i1]], [ptsY[i0], ptsY[i1]]);
      if (s.abs < 1e-6) continue;
      const mx = (ptsX[i0][0] + ptsX[i1][0]) / 2;
      const my = (ptsX[i0][1] + ptsX[i1][1]) / 2;
      const nx = (ptsY[i0][0] + ptsY[i1][0]) / 2;
      const ny = (ptsY[i0][1] + ptsY[i1][1]) / 2;
      const inX = [];
      const inY = [];
      for (let i = 0; i < n; i++) {
        const dx = ptsX[i][0] - mx;
        const dy = ptsX[i][1] - my;
        const px = s.re * dx - s.im * dy + nx;
        const py = s.im * dx + s.re * dy + ny;
        if (Math.hypot(px - ptsY[i][0], py - ptsY[i][1]) <= thresh) {
          inX.push(ptsX[i]);
          inY.push(ptsY[i]);
        }
      }
      if (!best || inX.length > best.pointsX.length) {
        best = { pointsX: inX, pointsY: inY };
      }
    }
    return best;
  }

  function direction(r) {
    return r < 0.99 ? "CLOSER" : r > 1.01 ? "FARTHER" : "WITHIN 1%";
  }

  function fmtSigned(v, digits) {
    const t = Number(v).toFixed(digits);
    return Number(v) >= 0 ? "+" + t : t;
  }

  function estimate(cv, grayA, grayB) {
    const P = createPrinter();
    const print = P.print;

    if (grayA.rows !== grayB.rows || grayA.cols !== grayB.cols) {
      throw new Error("Use photos with the same dimensions and orientation.");
    }
    const h0 = grayA.rows;
    const w0 = grayA.cols;
    const ratio = Math.min(1, 960 / Math.max(h0, w0));
    const W = Math.round(w0 * ratio);
    const L = Math.round(h0 * ratio);
    if (Math.min(W, L) < 64) throw new Error("Images too small");

    const a = new cv.Mat();
    const b = new cv.Mat();
    cv.resize(grayA, a, new cv.Size(W, L), 0, 0, cv.INTER_AREA);
    cv.resize(grayB, b, new cv.Size(W, L), 0, 0, cv.INTER_AREA);

    const fitted = fit(cv, a, b);
    const wide = fitted.wide;
    const H = fitted.H;
    const pointsX = fitted.pointsX;
    const pointsY = fitted.pointsY;
    fitted.x.delete();
    fitted.y.delete();

    print((wide ? "Wide search + LK" : "LK") + " - " + pointsX.length + " inliers");

    const center = [(W - 1) / 2, (L - 1) / 2];
    const s = similarity(pointsX, pointsY);
    if (s.abs < 1e-6) {
      a.delete();
      b.delete();
      if (H) H.delete();
      throw new Error("Degenerate scale");
    }

    let shift;
    if (!H) {
      print("Similarity fallback: insufficient support for a reliable homography.");
      let mx = 0,
        my = 0,
        nx = 0,
        ny = 0;
      const n = pointsX.length;
      for (let i = 0; i < n; i++) {
        mx += pointsX[i][0];
        my += pointsX[i][1];
        nx += pointsY[i][0];
        ny += pointsY[i][1];
      }
      mx /= n;
      my /= n;
      nx /= n;
      ny /= n;
      const dx = center[0] - mx;
      const dy = center[1] - my;
      shift = [
        s.re * dx - s.im * dy + nx - center[0],
        s.im * dx + s.re * dy + ny - center[1],
      ];
    } else {
      print("Homography: regional scale sampled at matched points.");
      const src = cv.matFromArray(1, 1, cv.CV_32FC2, [center[0], center[1]]);
      const dst = new cv.Mat();
      cv.perspectiveTransform(src, dst, H);
      shift = [dst.data32F[0] - center[0], dst.data32F[1] - center[1]];
      src.delete();
      dst.delete();
    }

    const sx = shift[0] * (w0 / W);
    const sy = shift[1] * (h0 / L);
    print(
      "Image X " +
        fmtSigned(sx, 2) +
        " px   " +
        (Math.abs(shift[0]) < 1 ? "small" : shift[0] > 0 ? "right" : "left")
    );
    print(
      "Image Y " +
        fmtSigned(sy, 2) +
        " px   " +
        (Math.abs(shift[1]) < 1 ? "small" : shift[1] > 0 ? "down" : "up")
    );
    print("Fitted size change (approximate) " + fmtSigned((s.abs - 1) * 100, 2) + "%");
    print(
      "Image roll " +
        fmtSigned((Math.atan2(s.im, s.re) * 180) / Math.PI, 2) +
        " deg (positive clockwise)"
    );
    print("Regional linear size change");

    const regions = {};
    const defs = [
      ["Left", 0, false],
      ["Right", 0, true],
      ["Top", 1, false],
      ["Bottom", 1, true],
    ];
    for (let d = 0; d < defs.length; d++) {
      const name = defs[d][0];
      const axis = defs[d][1];
      const side = defs[d][2];
      const u = [];
      const v = [];
      for (let i = 0; i < pointsX.length; i++) {
        if (pointsX[i][axis] >= center[axis] === side) {
          u.push(pointsX[i]);
          v.push(pointsY[i]);
        }
      }
      let spread = 0;
      if (u.length) {
        let min0 = Infinity,
          max0 = -Infinity,
          min1 = Infinity,
          max1 = -Infinity;
        for (let i = 0; i < u.length; i++) {
          min0 = Math.min(min0, u[i][0]);
          max0 = Math.max(max0, u[i][0]);
          min1 = Math.min(min1, u[i][1]);
          max1 = Math.max(max1, u[i][1]);
        }
        spread = Math.hypot(max0 - min0, max1 - min1);
      }
      if (u.length < 4 || spread < 0.1 * Math.min(W, L)) {
        print("  " + (name + "      ").slice(0, 6) + " unknown (" + u.length + " points)");
        continue;
      }
      let value;
      if (!H) {
        value = similarity(u, v).abs;
      } else {
        const vals = [];
        const detH = det3(H);
        for (let i = 0; i < u.length; i++) {
          const den =
            u[i][0] * H.doubleAt(2, 0) + u[i][1] * H.doubleAt(2, 1) + H.doubleAt(2, 2);
          const j = detH / Math.pow(den, 3);
          if (j > 0) vals.push(Math.sqrt(j));
        }
        vals.sort(function (a, b) {
          return a - b;
        });
        value = vals.length ? vals[Math.floor(vals.length / 2)] : 1;
      }
      regions[name] = value;
      print(
        "  " +
          (name + "      ").slice(0, 6) +
          " " +
          fmtSigned((value - 1) * 100, 2) +
          "% (" +
          u.length +
          " points)"
      );
    }

    const cues = [
      ["Yaw", "Left", "Right"],
      ["Pitch", "Top", "Bottom"],
    ];
    for (let c = 0; c < cues.length; c++) {
      const axis = cues[c][0];
      const lo = cues[c][1];
      const hi = cues[c][2];
      if (regions[lo] != null && regions[hi] != null) {
        const diff = 100 * (regions[hi] - regions[lo]);
        const cue = Math.abs(diff) > 2 ? "possible tilt or parallax" : "weak gradient";
        print(
          axis +
            " cue (" +
            hi +
            "-" +
            lo +
            ") " +
            fmtSigned(diff, 2) +
            " percentage points, " +
            cue
        );
      } else {
        print(axis + " cue unknown");
      }
    }

    const r = 1 / s.abs;
    print(
      "Front-facing wall, fixed orientation and zoom only: " +
        direction(r) +
        " (" +
        fmtSigned((r - 1) * 100, 2) +
        "% distance)"
    );
    if (!H) {
      print("Depth confidence LOW. Physical motion unknown.");
    } else {
      print("Depth confidence LOW. Supply camera intrinsics for physical pose candidates.");
    }

    const bgr = new cv.Mat();
    cv.cvtColor(a, bgr, cv.COLOR_GRAY2BGR);
    const color = new cv.Scalar(0, 230, 255, 255);
    const lineType = cv.LINE_AA || 16;
    for (let i = 0; i < pointsX.length; i++) {
      const x0 = Math.round(pointsX[i][0]);
      const y0 = Math.round(pointsX[i][1]);
      const x1 = Math.round(pointsY[i][0]);
      const y1 = Math.round(pointsY[i][1]);
      // Some opencv.js builds omit arrowedLine — draw shaft + tip manually.
      if (typeof cv.arrowedLine === "function") {
        cv.arrowedLine(bgr, new cv.Point(x0, y0), new cv.Point(x1, y1), color, 1, lineType, 0, 0.25);
      } else {
        cv.line(bgr, new cv.Point(x0, y0), new cv.Point(x1, y1), color, 1, lineType, 0);
        const dx = x1 - x0;
        const dy = y1 - y0;
        const len = Math.hypot(dx, dy) || 1;
        const tip = Math.max(4, 0.25 * len);
        const ux = dx / len;
        const uy = dy / len;
        const px = -uy;
        const py = ux;
        const ax = Math.round(x1 - tip * ux + 0.5 * tip * px);
        const ay = Math.round(y1 - tip * uy + 0.5 * tip * py);
        const bx = Math.round(x1 - tip * ux - 0.5 * tip * px);
        const by = Math.round(y1 - tip * uy - 0.5 * tip * py);
        cv.line(bgr, new cv.Point(x1, y1), new cv.Point(ax, ay), color, 1, lineType, 0);
        cv.line(bgr, new cv.Point(x1, y1), new cv.Point(bx, by), color, 1, lineType, 0);
      }
    }
    const rgba = new cv.Mat();
    cv.cvtColor(bgr, rgba, cv.COLOR_BGR2RGBA);
    const plotRgba = new Uint8Array(rgba.rows * rgba.cols * 4);
    plotRgba.set(rgba.data);
    const outW = rgba.cols;
    const outH = rgba.rows;
    rgba.delete();
    bgr.delete();

    a.delete();
    b.delete();
    if (H) H.delete();

    return { plotRgba: plotRgba, width: outW, height: outH, text: P.text() };
  }

  root.wallFlowEstimate = estimate;
})(typeof self !== "undefined" ? self : globalThis);
