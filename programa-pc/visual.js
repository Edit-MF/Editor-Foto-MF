// "Depois" para a tela de Edição: aproxima o estilo Monte Filmes na miniatura (a edição de verdade vai no .xmp e é feita pelo Lightroom).
import sharp from 'sharp';

// Curva do estilo (pretos levantados, altas suaves), a mesma do preset
const PONTOS = [[0, 14], [60, 58], [128, 132], [196, 200], [255, 250]];
const CURVA = new Uint8Array(256).map((_, x) => {
  for (let i = 1; i < PONTOS.length; i++) { const [x0, y0] = PONTOS[i - 1], [x1, y1] = PONTOS[i]; if (x <= x1) return Math.round(y0 + ((x - x0) * (y1 - y0)) / (x1 - x0)); }
  return 250;
});
const lim = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);

// pipeline: sharp já girado e reduzido. pb: preto e branco. Devolve JPEG.
export async function depois(pipeline, { pb = false } = {}) {
  const { data, info } = await pipeline.clone().removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const out = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i += 3) {
    let r = data[i], g = data[i + 1], b = data[i + 2];
    if (pb) {
      // mistura com laranja/vermelho mais claros (pele bonita) e azul/verde mais escuros, como o preset
      const y = lim(0.36 * r + 0.52 * g + 0.12 * b + 0.08 * (r - b));
      const c = CURVA[Math.round(lim((y - 128) * 1.12 + 128))];
      r = c + 3; g = c + 1; b = c - 2;
    } else {
      // quente e natural: um pouco mais de vermelho, menos azul, verdes contidos
      const yv = 0.3 * r + 0.59 * g + 0.11 * b;
      r = r * 1.035 + 2; b = b * 0.94; g = g * 0.995;
      if (g > r && g > b) { r += (yv - r) * 0.18; g += (yv - g) * 0.18; b += (yv - b) * 0.18; }
      r = CURVA[Math.round(lim(r))]; g = CURVA[Math.round(lim(g))]; b = CURVA[Math.round(lim(b))];
    }
    out[i] = lim(r); out[i + 1] = lim(g); out[i + 2] = lim(b);
  }
  return sharp(out, { raw: { width: info.width, height: info.height, channels: 3 } }).jpeg({ quality: 74, mozjpeg: true }).toBuffer();
}
