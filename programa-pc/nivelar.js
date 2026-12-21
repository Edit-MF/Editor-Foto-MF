// Acha foto com o horizonte torto e diz quantos graus girar para ficar reta.
// Olha as bordas da imagem: horizonte, mar, linhas de prédio, portas e colunas. Se a maioria das linhas "quase retas" está inclinada
// para o mesmo lado, é a câmera que estava torta. Só corrige quando tem certeza; fotos sem linhas claras ficam como estão.
import sharp from 'sharp';

const LIM = 6;          // procura inclinações de até 6 graus
const MIN_CORRIGIR = 0.5; // abaixo disso não vale girar
const MAX_CORRIGIR = 5;

// rgb cinza em w×h → { angulo (graus, + = a foto está girada no sentido horário), confianca }
export function inclinacao(cinza, w, h) {
  const bins = Math.round(LIM * 2 * 10) + 1; // passos de 0,1 grau
  const hist = new Float64Array(bins);
  let total = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = -cinza[i - w - 1] - 2 * cinza[i - 1] - cinza[i + w - 1] + cinza[i - w + 1] + 2 * cinza[i + 1] + cinza[i + w + 1];
      const gy = -cinza[i - w - 1] - 2 * cinza[i - w] - cinza[i - w + 1] + cinza[i + w - 1] + 2 * cinza[i + w] + cinza[i + w + 1];
      const m = Math.hypot(gx, gy);
      if (m < 60) continue; // só bordas fortes
      // direção da borda (perpendicular ao gradiente), em graus de -90 a 90
      let a = (Math.atan2(gy, gx) * 180) / Math.PI + 90;
      a = ((a + 90) % 180 + 180) % 180 - 90;
      // horizontal: perto de 0; vertical: perto de ±90 (a inclinação é a diferença para 90)
      let t = null;
      if (Math.abs(a) <= LIM) t = a;
      else if (a > 90 - LIM) t = a - 90;
      else if (a < -90 + LIM) t = a + 90;
      if (t == null) continue;
      hist[Math.max(0, Math.min(bins - 1, Math.round((t + LIM) * 10)))] += m;
      total += m;
    }
  }
  if (total < 1) return { angulo: 0, confianca: 0 };
  // suaviza (±0,3 grau) e pega o pico
  const s = new Float64Array(bins);
  for (let b = 0; b < bins; b++) { let v = 0; for (let k = -3; k <= 3; k++) v += (hist[b + k] || 0) * (4 - Math.abs(k)); s[b] = v; }
  let melhor = 0; for (let b = 1; b < bins; b++) if (s[b] > s[melhor]) melhor = b;
  const media = s.reduce((a, b) => a + b, 0) / bins;
  // quanto o pico se destaca do resto e quanta borda cai perto dele
  const destaque = media ? s[melhor] / media : 0;
  const perto = [...hist].slice(Math.max(0, melhor - 4), melhor + 5).reduce((a, b) => a + b, 0) / total;
  return { angulo: melhor / 10 - LIM, confianca: destaque, perto };
}

// Do arquivo (JPG da prévia da câmera) → graus para girar (positivo = girar no sentido anti-horário para endireitar), ou 0
export async function anguloParaEndireitar(jpg) {
  try {
    const { data, info } = await sharp(jpg).rotate().resize(1100, 1100, { fit: 'inside' }).greyscale().raw().toBuffer({ resolveWithObject: true });
    const r = inclinacao(data, info.width, info.height);
    if (r.confianca < 1.8 || r.perto < 0.04) return { graus: 0, ...r };
    if (Math.abs(r.angulo) < MIN_CORRIGIR || Math.abs(r.angulo) > MAX_CORRIGIR) return { graus: 0, ...r };
    return { graus: Math.round(r.angulo * 10) / 10, ...r };
  } catch { return { graus: 0, confianca: 0 }; }
}
