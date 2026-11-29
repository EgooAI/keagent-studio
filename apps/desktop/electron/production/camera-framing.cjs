// Compare contrast throughout the central field, so one sharp corner cannot outweigh a blank wall.
function scoreView(pixels, width, height) {
  let edges = 0,
    flat = 0,
    poorlyLit = 0,
    brightness = 0,
    count = 0;
  for (let y = Math.floor(height * 0.2); y < height * 0.85; y++) {
    for (let x = Math.floor(width * 0.2); x < width * 0.8; x++) {
      const i = y * width + x;
      const value = pixels[i];
      const gradient =
        Math.abs(value - pixels[i - 1]) + Math.abs(value - pixels[i - width]);
      edges += Math.min(gradient, 60);
      flat += Number(gradient < 6);
      poorlyLit += Number(value < 32 || value > 244);
      brightness += value;
      count++;
    }
  }
  return (
    edges / count -
    65 * Math.max(0, flat / count - 0.4) -
    (48 * poorlyLit) / count -
    Math.abs(brightness / count - 136) / 10
  );
}
module.exports = { scoreView };
