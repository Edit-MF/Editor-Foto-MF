// Preset do Lightroom (.xmp) como estilo do Editor: lê o arquivo, e transforma o visual dele numa tabela de cor (LUT).
// A mesma tabela é usada na prévia do site e no JPG final, então o que a equipe vê é o que sai.
// Este arquivo é usado pelo site (src/editor.js) e pelo programa do computador; não depende de nenhum pacote.
//
// A conversão é uma aproximação: o Lightroom não publica as contas dele. As forças foram conferidas com pares antes/depois
// do próprio Aftershoot (noiva no corredor). Textura, claridade e correção de lente não cabem numa tabela de cor e vão só para o .xmp (o Lightroom aplica); nitidez e grão têm equivalentes em revelar.js.

const CHAVE = /^[A-Za-z][A-Za-z0-9]{1,45}$/, VALOR = /^[\w .,+-]{0,60}$/;
// Dados do cadastro do preset e o que é de cada foto (corte, giro): não fazem parte do estilo
const FORA = /^(PresetType|Cluster|UUID|Supports|Requires|ShowIn|CameraModelRestriction|Copyright|ContactInfo|Crop|HasCrop|Perspective|Upright|AlreadyApplied|RawFileName|Temperature$|Tint$|Incremental)/;
const CURVAS = { curva: 'ToneCurvePV2012', curvaR: 'ToneCurvePV2012Red', curvaG: 'ToneCurvePV2012Green', curvaB: 'ToneCurvePV2012Blue' };
const desfaz = (s) => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[e]);

const pontos = (v) => {
  const p = (Array.isArray(v) ? v : []).map((q) => (Array.isArray(q) ? q.map(Number) : [])).filter((q) => q.length === 2 && q.every((n) => Number.isFinite(n) && n >= 0 && n <= 255)).slice(0, 32).sort((a, b) => a[0] - b[0]);
  const u = p.filter((q, i) => !i || q[0] > p[i - 1][0]);
  return u.length >= 2 ? u : null;
};
// Confere um preset que veio de fora (arquivo, banco ou site): só passam nomes e valores simples, que podem ir para o .xmp sem risco
export function limparPreset(p) {
  if (!p || typeof p !== 'object' || !p.crs) return null;
  const crs = {};
  for (const [k, v] of Object.entries(p.crs).slice(0, 250)) if (CHAVE.test(k) && !FORA.test(k) && VALOR.test(String(v))) crs[k] = String(v);
  const r = { nome: String(p.nome || 'Preset').replace(/[<>"&\x00-\x1f]/g, '').trim().slice(0, 60) || 'Preset', crs };
  for (const k of Object.keys(CURVAS)) { const c = pontos(p[k]); if (c) r[k] = c; }
  if (p.look && VALOR.test(p.look.nome || '') && /^[0-9A-F]{32}$/i.test(p.look.uuid || '')) r.look = { nome: p.look.nome, uuid: p.look.uuid };
  return r;
}

// Lê o texto de um .xmp de preset. Dá erro com uma explicação se não for um preset do Lightroom.
export function lerPreset(txt, nomeArquivo = '') {
  const s = String(txt || '');
  if (!/<rdf:Description\b/.test(s) || !/camera-raw-settings/.test(s)) throw new Error('Este arquivo não é um preset .xmp do Lightroom.');
  const look = /<crs:Look>([\s\S]*?)<\/crs:Look>/.exec(s)?.[1] || '';
  const corpo = s.replace(/<crs:Look>[\s\S]*?<\/crs:Look>/g, ''); // o perfil (Adobe Color) tem os próprios valores: não misturar
  const crs = {};
  for (const m of corpo.matchAll(/\bcrs:(\w+)="([^"]*)"/g)) crs[m[1]] = desfaz(m[2]);
  for (const m of corpo.matchAll(/<crs:(\w+)>([^<]*)<\/crs:\1>/g)) crs[m[1]] ??= desfaz(m[2].trim());
  const p = { crs, nome: desfaz(/<crs:Name>[\s\S]*?<rdf:li[^>]*>([^<]*)</.exec(corpo)?.[1] || '') || String(nomeArquivo).replace(/\.xmp$/i, '') };
  for (const [k, tag] of Object.entries(CURVAS)) {
    const bloco = new RegExp(`<crs:${tag}>([\\s\\S]*?)</crs:${tag}>`).exec(corpo)?.[1];
    if (bloco) p[k] = [...bloco.matchAll(/<rdf:li>\s*([\d.]+)\s*,\s*([\d.]+)\s*<\/rdf:li>/g)].map((m) => [Number(m[1]), Number(m[2])]);
  }
  p.look = { nome: /crs:Name="([^"]*)"/.exec(look)?.[1] || '', uuid: /crs:UUID="([^"]*)"/.exec(look)?.[1] || '' };
  const limpo = limparPreset(p);
  if (!Object.keys(limpo.crs).some((k) => /2012$|^(Hue|Saturation|Luminance)Adjustment|^SplitToning|^ColorGrade|^Parametric/.test(k)) && !limpo.curva) throw new Error('O preset não tem ajustes de luz nem de cor.');
  return limpo;
}

// ---------- contas de cor ----------
const lim = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const suave = (a, b, x) => { const t = lim((x - a) / (b - a)); return t * t * (3 - 2 * t); };
export const linear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
export const gama = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
const luma = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const morro = (x, c, l) => { const d = (x - c) / l; return Math.exp(-d * d); };

// Curva suave que passa por todos os pontos e nunca volta para trás (cúbica monotônica), de 0 a 1
export function curvaSuave(pts) {
  const x = pts.map((p) => p[0] / 255), y = pts.map((p) => p[1] / 255), n = x.length;
  const d = [], m = [];
  for (let i = 0; i < n - 1; i++) d.push((y[i + 1] - y[i]) / (x[i + 1] - x[i]));
  for (let i = 0; i < n; i++) m.push(i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i]));
  return (v) => {
    if (v <= x[0]) return y[0]; if (v >= x[n - 1]) return y[n - 1];
    let i = 0; while (v > x[i + 1]) i++;
    const h = x[i + 1] - x[i], t = (v - x[i]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * y[i] + (t3 - 2 * t2 + t) * h * m[i] + (3 * t2 - 2 * t3) * y[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}

function hsv(r, g, b) {
  const M = Math.max(r, g, b), m = Math.min(r, g, b), c = M - m;
  if (c < 1e-6) return [0, 0, M];
  const h = M === r ? ((g - b) / c + 6) % 6 : M === g ? (b - r) / c + 2 : (r - g) / c + 4;
  return [h * 60, c / M, M];
}
function rgb(h, s, v) {
  const f = (n) => { const k = (n + (((h % 360) + 360) % 360) / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  return [f(5), f(3), f(1)];
}
const CORES = [['Red', 0], ['Orange', 30], ['Yellow', 60], ['Green', 120], ['Aqua', 180], ['Blue', 230], ['Purple', 270], ['Magenta', 315]];
// Mistura os ajustes das duas cores vizinhas do matiz
function porMatiz(valores, h) {
  for (let i = 0; i < CORES.length; i++) {
    const a = CORES[i][1], b = i + 1 < CORES.length ? CORES[i + 1][1] : 360;
    if (h >= a && h < b) { const t = suave(a, b, h); return valores[i] * (1 - t) + valores[(i + 1) % CORES.length] * t; }
  }
  return valores[0];
}

// Calibração da câmera: gira e satura os primários sem mexer no que é neutro (branco e cinza ficam iguais)
function calibracao(n) {
  const col = [['Red', 0, 1], ['Green', 120, 1], ['Blue', 240, 1]].map(([k, h0, sinal]) => {
    const h = h0 + sinal * n(k + 'Hue') * 0.05, s = 1 + n(k + 'Saturation') * 0.005;
    const c = rgb(h, 1, 1), y = luma(...c), y0 = luma(...rgb(h0, 1, 1));
    return c.map((v) => (y + (v - y) * s) * (y0 / y));
  });
  const m = [0, 1, 2].map((i) => { const l = col.map((c) => c[i]), soma = l[0] + l[1] + l[2]; return l.map((v) => v / soma); });
  return (r, g, b) => m.map((l) => l[0] * r + l[1] * g + l[2] * b);
}

// Devolve a função de cor do preset: (r, g, b) de 0 a 1, já com branco e exposição acertados → [r, g, b]
export function visualDo(preset, { pb = false } = {}) {
  const p = preset.crs, n = (k) => { const v = parseFloat(p[k]); return Number.isFinite(v) ? v : 0; };
  const cinza = pb || p.ConvertToGrayscale === 'True';
  // Luz: painel Básico e curva por regiões
  const s1 = (n('ParametricShadowSplit') || 25) / 100, s2 = (n('ParametricMidtoneSplit') || 50) / 100, s3 = (n('ParametricHighlightSplit') || 75) / 100;
  const curva = preset.curva ? curvaSuave(preset.curva) : (v) => v;
  const canais = ['curvaR', 'curvaG', 'curvaB'].map((k) => (preset[k] && !cinza ? curvaSuave(preset[k]) : (v) => v));
  const tom = (x) => {
    let y = x + (n('Contrast2012') / 100) * 0.12 * Math.sin(2 * Math.PI * (x - 0.5)) * (x > 0 && x < 1 ? 1 : 0);
    y += (n('Highlights2012') / 100) * 0.075 * morro(x, 0.78, 0.2) + (n('Whites2012') / 100) * 0.075 * suave(0.55, 1, x);
    y += (n('Shadows2012') / 100) * 0.09 * morro(x, 0.25, 0.16) * suave(0, 0.08, x) + (n('Blacks2012') / 100) * 0.075 * morro(x, 0.1, 0.14) * suave(0, 0.1, x);
    y = lim(y);
    // as pontas ficam no lugar, como na curva paramétrica do Lightroom
    const q = suave(0, s1 / 2, y) * (1 - suave((1 + s3) / 2, 1, y));
    y += 0.10 * q * ((n('ParametricShadows') / 100) * morro(y, s1 / 2, s1 * 0.8) + (n('ParametricDarks') / 100) * morro(y, (s1 + s2) / 2, 0.19)
      + (n('ParametricLights') / 100) * morro(y, (s2 + s3) / 2, 0.19) + (n('ParametricHighlights') / 100) * morro(y, (s3 + 1) / 2, (1 - s3) * 0.8));
    return lim(curva(lim(y)));
  };
  // guarda a curva pronta (1024 passos) e garante que ela nunca inverte claros e escuros
  const T = new Float64Array(1025); for (let i = 0; i <= 1024; i++) T[i] = Math.max(i ? T[i - 1] : 0, tom(i / 1024));
  const t = (v) => { const k = lim(v) * 1024, i = Math.min(1023, k | 0); return T[i] + (T[i + 1] - T[i]) * (k - i); };

  const cal = calibracao(n);
  const dH = CORES.map(([c]) => n('HueAdjustment' + c) * 0.3), dS = CORES.map(([c]) => n('SaturationAdjustment' + c) / 100), dL = CORES.map(([c]) => n('LuminanceAdjustment' + c) / 100);
  const mix = CORES.map(([c]) => n('GrayMixer' + c) / 100);
  const sat = n('Saturation') / 100, vib = n('Vibrance') / 100;
  // Tonalização: cor nas sombras, meios, altas e geral. O equilíbrio positivo empurra a fronteira para as sombras.
  const tinta = (h, s) => { const c = rgb(h, 1, 1), y = luma(...c); return c.map((v) => ((v - y) * s) / 100 * 0.22); };
  const eq = lim(0.5 - n('SplitToningBalance') / 250), largo = 0.15 + ((p.ColorGradeBlending == null ? 50 : n('ColorGradeBlending')) / 100) * 0.35;
  const tSom = tinta(n('SplitToningShadowHue'), n('SplitToningShadowSaturation')), tAlt = tinta(n('SplitToningHighlightHue'), n('SplitToningHighlightSaturation'));
  const tMeio = tinta(n('ColorGradeMidtoneHue'), n('ColorGradeMidtoneSat')), tGer = tinta(n('ColorGradeGlobalHue'), n('ColorGradeGlobalSat'));

  return (r0, g0, b0) => {
    let r = r0, g = g0, b = b0;
    if (cinza) {
      const [h, s] = hsv(r, g, b);
      // sem mistura própria no preset: pele (laranja e vermelho) mais clara, azul e verde mais escuros, como o P&B Monte Filmes
      const m = p.ConvertToGrayscale === 'True' ? porMatiz(mix, h) : porMatiz([0.05, 0.15, 0.05, -0.1, -0.1, -0.15, -0.05, 0], h);
      r = g = b = t(lim(gama(luma(linear(r), linear(g), linear(b))) * (1 + m * s)));
    } else {
      [r, g, b] = cal(linear(r), linear(g), linear(b)).map((v) => gama(lim(v)));
      r = canais[0](t(r)); g = canais[1](t(g)); b = canais[2](t(b));
      let [h, s, v] = hsv(r, g, b);
      if (s > 0) {
        const forca = suave(0, 0.12, s); // cores quase neutras (vestido, parede) não recebem o ajuste por cor
        const lumi = porMatiz(dL, h) * forca, novoS = lim(s * (1 + porMatiz(dS, h)) * (1 + sat) * (1 + vib * (1 - s) * 0.8));
        const y0 = luma(r, g, b);
        h += porMatiz(dH, h) * forca;
        [r, g, b] = rgb(h, novoS, v);
        // girar e saturar não pode clarear nem escurecer: volta à luz de antes e aplica só a luminância pedida
        const k = (y0 * (1 + lumi * 0.5 * s)) / Math.max(1e-4, luma(r, g, b));
        const M = Math.max(r, g, b), kk = Math.min(k, 1 / Math.max(1e-4, M));
        r *= kk; g *= kk; b *= kk;
      }
    }
    const y = luma(r, g, b), wS = 1 - suave(eq - largo, eq + largo, y), wA = 1 - wS, wM = 4 * y * (1 - y);
    const pe = suave(0, 0.06, y) * (1 - suave(0.94, 1, y)); // preto e branco puros não ganham cor
    const c = (v, i) => lim(v + pe * (tSom[i] * wS + tAlt[i] * wA + tMeio[i] * wM + tGer[i]));
    return [c(r, 0), c(g, 1), c(b, 2)];
  };
}

// Tabela N×N×N do preset (vermelho varia primeiro), de 0 a 1
export function tabela(preset, N, opts) {
  const f = visualDo(preset, opts), out = new Float32Array(N * N * N * 3);
  let i = 0;
  for (let b = 0; b < N; b++) for (let g = 0; g < N; g++) for (let r = 0; r < N; r++) { const c = f(r / (N - 1), g / (N - 1), b / (N - 1)); out[i++] = c[0]; out[i++] = c[1]; out[i++] = c[2]; }
  return out;
}

// Aplica branco (ganhos r e b), exposição (stops) e a tabela nos pixels RGB de 8 bits. Usada na prévia do site.
export function aplicarTabela(px, tab, N, { r = 1, b = 1, ev = 0 } = {}) {
  const out = Buffer.alloc(px.length), e = 2 ** ev;
  // clarear sem estourar: a parte alta encosta no branco aos poucos
  const entrada = (g) => Float32Array.from({ length: 256 }, (_, i) => { const v = linear(i / 255) * e; return ganhoNoTom(lim(gama(e > 1 && v > 0.6 ? 0.6 + 0.4 * (1 - Math.exp(-(v - 0.6) / 0.4)) : v)), g, r > b) * (N - 1); });
  const E = [entrada(r), entrada(1), entrada(b)], N3 = N * 3, NN3 = N * N * 3;
  for (let i = 0; i + 2 < px.length; i += 3) {
    const x = E[0][px[i]], y = E[1][px[i + 1]], z = E[2][px[i + 2]];
    const xi = Math.min(N - 2, x | 0), yi = Math.min(N - 2, y | 0), zi = Math.min(N - 2, z | 0), fx = x - xi, fy = y - yi, fz = z - zi;
    const o = xi * 3 + yi * N3 + zi * NN3;
    for (let c = 0; c < 3; c++) {
      const q = o + c;
      const a = (tab[q] * (1 - fx) + tab[q + 3] * fx) * (1 - fy) + (tab[q + N3] * (1 - fx) + tab[q + N3 + 3] * fx) * fy;
      const d = (tab[q + NN3] * (1 - fx) + tab[q + NN3 + 3] * fx) * (1 - fy) + (tab[q + NN3 + N3] * (1 - fx) + tab[q + NN3 + N3 + 3] * fx) * fy;
      out[i + c] = Math.round((a * (1 - fz) + d * fz) * 255);
    }
  }
  return out;
}

// ---------- branco e luz automáticos ----------
export const ESTILO = { interna: null, alvoInterna: 1.09, saturacao: -6 };
// Ganhos de cor por canal: luz quente (interna) é puxada para perto do neutro, mantendo um pouco do clima; luz de dia ganha só um leve calor
// cena: { rb, aj } — rb é a cor da luz da cena; aj aproxima esta foto das outras da mesma cena
// interna: quanto tirar do amarelo na luz quente (0 = deixa como a câmera, 1 = quase neutro); null = automático pela cor da luz
export function ganhos(cena, temp = 0, interna = ESTILO.interna) {
  const ajuste = 1 + (Number(temp) || 0) / 100; // ajuste da equipe: +10 = 10% mais quente
  const rb = cena?.rb || 1;
  const INTERNA = 1.10;
  // escolha do Lucas (teste Luiza e Pedro): luz bem amarela (rb 1,39) = opção B (0,35); luz quente moderada (rb 1,17) = opção C (0,6)
  const forca = interna ?? Math.max(0.35, Math.min(0.6, 0.6 - ((rb - 1.17) / (1.39 - 1.17)) * 0.25));
  let c = rb > INTERNA ? Math.pow(ESTILO.alvoInterna / rb, forca) : 1.06; // c < 1 esfria, c > 1 aquece
  c *= ajuste * (Number(cena?.aj) || 1);
  return { r: Math.sqrt(c), b: 1 / Math.sqrt(c), interna: rb > INTERNA };
}
// Branco no estilo de um preset: o "meio-termo" escolhido pelo Lucas, perto da metade do calor que o Aftershoot dá.
// Cena que já é bem amarela (abajur) esquenta menos.
export const CALOR = 0.24;
export function ganhosPreset(cena, temp = 0) {
  const g = ganhos(cena, temp), rb = cena?.rb || 1;
  const k = Math.sqrt(1 + CALOR * (g.interna ? 1 - 0.75 * suave(1.15, 1.5, rb) : 0.4));
  // tira mais azul do que põe vermelho: fica creme, e não rosado
  return { r: g.r * k ** 0.6, b: g.b / k ** 1.4, interna: g.interna };
}
// Ganho num canal (0 a 1). Ao esquentar, some aos poucos perto do branco, para o vestido e as luzes não ficarem amarelos nem rosados
export const ganhoNoTom = (v, g, quente) => lim(v * (1 + (g - 1) * (quente ? 1 - suave(0.72, 0.98, v) : 1)));

// Exposição total num preset: a do preset + a automática da cena + a da equipe. O automático nunca passa de +0,75 no total.
export const TETO_LUZ = 0.75;
export const luzDoPreset = (preset, auto = 0, exp = 0) => {
  const base = parseFloat(preset.crs.Exposure2012) || 0, a = Number(auto) || 0;
  return (a > 0 ? Math.max(base, Math.min(TETO_LUZ, base + a)) : base + a) + (Number(exp) || 0);
};
