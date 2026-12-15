// Canvas-drawn symbols shared by the map layers.

/** Own loco symbol (no picture known, or it did not load). */
export function locoSymbol(size = 128) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d"), k = size / 96;
  g.scale(k, k);
  g.fillStyle = "#1b262b"; g.strokeStyle = "#fff"; g.lineWidth = 6;
  g.beginPath(); g.arc(48, 48, 43, 0, 7); g.fill(); g.stroke();
  g.fillStyle = "#ffd27f"; g.fillRect(22, 30, 52, 30);
  g.fillStyle = "#1b262b"; g.fillRect(28, 35, 14, 10); g.fillRect(54, 35, 14, 10);
  g.fillStyle = "#fff";
  g.beginPath(); g.arc(34, 66, 6, 0, 7); g.arc(62, 66, 6, 0, 7); g.fill();
  return g.getImageData(0, 0, size, size);
}
