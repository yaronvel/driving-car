/**
 * Debug overlays on the processed landscape frame.
 */

export const DEFAULT_LAYERS = {
  features: true,
  flow: true,
  predicted: false,
  residuals: true,
  sectors: true,
  ttc: true,
  direction: true,
  geometry: true,
};

export function drawDebug(ctx, frame, data, layers = DEFAULT_LAYERS) {
  const { width: w, height: h } = frame;
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  // Scale overlay canvas to match display; caller sets canvas size = frame size.
  if (ctx.canvas.width !== w || ctx.canvas.height !== h) {
    ctx.canvas.width = w;
    ctx.canvas.height = h;
  }
  ctx.drawImage(frame.canvas, 0, 0);

  const {
    tracks = [],
    labels = [],
    sectors = [],
    suggestion,
    geometry,
    H,
  } = data;

  if (layers.geometry && geometry) {
    // Horizon
    ctx.strokeStyle = "rgba(100,180,255,0.9)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, geometry.horizonY);
    ctx.lineTo(w, geometry.horizonY);
    ctx.stroke();
    // Floor band
    ctx.fillStyle = "rgba(60,180,120,0.12)";
    ctx.fillRect(0, geometry.floorY0, w, Math.max(0, h - geometry.floorY0));
    // Corridor
    if (geometry.centerCol != null) {
      ctx.strokeStyle = "rgba(255,220,80,0.85)";
      ctx.beginPath();
      ctx.moveTo(geometry.centerCol, 0);
      ctx.lineTo(geometry.centerCol, h);
      ctx.stroke();
      const hw = geometry.halfCorr || 20;
      ctx.fillStyle = "rgba(255,220,80,0.1)";
      ctx.fillRect(geometry.centerCol - hw, geometry.floorY0, hw * 2, h - geometry.floorY0);
    }
    // Distance markers
    if (geometry.markers) {
      ctx.fillStyle = "rgba(200,220,255,0.85)";
      ctx.font = "10px sans-serif";
      for (const m of geometry.markers) {
        if (m.y == null) continue;
        ctx.strokeStyle = "rgba(180,200,255,0.5)";
        ctx.beginPath();
        ctx.moveTo(0, m.y);
        ctx.lineTo(w, m.y);
        ctx.stroke();
        ctx.fillText(`${m.cm}cm`, 4, m.y - 2);
      }
    }
  }

  if (layers.sectors && sectors.length) {
    for (const s of sectors) {
      const color =
        s.state === "CLEAR"
          ? "rgba(40,200,100,0.22)"
          : s.state === "BLOCKED"
            ? "rgba(220,50,50,0.28)"
            : "rgba(180,180,40,0.18)";
      ctx.fillStyle = color;
      ctx.fillRect(s.x0, 0, s.x1 - s.x0, h);
      if (layers.ttc && s.ttc != null) {
        ctx.fillStyle = "#fff";
        ctx.font = "11px sans-serif";
        ctx.fillText(`TTC ${s.ttc.toFixed(1)}`, s.x0 + 3, 14);
      }
    }
  }

  for (let i = 0; i < tracks.length; i += 1) {
    const tr = tracks[i];
    const label = labels[i] || tr.label || "uncertain";
    if (layers.features) {
      ctx.beginPath();
      ctx.arc(tr.x, tr.y, 3, 0, Math.PI * 2);
      ctx.fillStyle =
        label === "floor" ? "#3dba8a" : label === "obstacle" ? "#e05555" : "#e0c040";
      ctx.fill();
    }
    if (layers.flow && tr.prevX != null) {
      ctx.strokeStyle = "rgba(255,255,255,0.7)";
      ctx.beginPath();
      ctx.moveTo(tr.prevX, tr.prevY);
      ctx.lineTo(tr.x, tr.y);
      ctx.stroke();
    }
    if (layers.predicted && tr.predX != null) {
      ctx.strokeStyle = "rgba(80,140,255,0.7)";
      ctx.beginPath();
      ctx.moveTo(tr.prevX, tr.prevY);
      ctx.lineTo(tr.predX, tr.predY);
      ctx.stroke();
    }
    if (layers.residuals && tr.predX != null && label !== "floor") {
      ctx.strokeStyle = "rgba(255,120,80,0.6)";
      ctx.beginPath();
      ctx.moveTo(tr.predX, tr.predY);
      ctx.lineTo(tr.x, tr.y);
      ctx.stroke();
    }
  }

  if (layers.direction && suggestion) {
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillRect(w / 2 - 50, h - 28, 100, 22);
    ctx.fillStyle = "#cfe8d9";
    ctx.font = "bold 14px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(suggestion.cmd || "S", w / 2, h - 12);
    ctx.textAlign = "left";
  }

  void H;
}
