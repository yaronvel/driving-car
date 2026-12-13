export function applyH(H, x, y) {
  const X = H[0] * x + H[1] * y + H[2];
  const Y = H[3] * x + H[4] * y + H[5];
  const Z = H[6] * x + H[7] * y + H[8];
  if (Math.abs(Z) < 1e-9) return { x, y };
  return { x: X / Z, y: Y / Z };
}
