// Limpeza das fotos: tira objetos que atrapalham (lixeira, tripé, fita zebrada, pessoa no fundo…) e completa o fundo.
// 1. sugerir(): acha sozinho objetos comuns que costumam sobrar (lixeira, tripé, pedestal de luz, fita zebrada). Só sugere.
// 2. limpar(): recebe as áreas aprovadas pela equipe (caixas), recorta o objeto exato (SlimSAM) e preenche o fundo (LaMa).
// Tudo roda no computador. Os modelos (cerca de 400 MB) são baixados uma vez para a pasta "modelos". O RAW nunca é alterado.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
sharp.cache(false); // no Windows o cache do sharp segura o arquivo aberto e impede de trocá-lo

const aqui = path.dirname(fileURLToPath(import.meta.url));
export const PASTA_MODELOS = process.env.MF_MODELOS || path.join(aqui, 'modelos');
const HF = 'https://huggingface.co';
const MODELOS = {
  'Carve/LaMa-ONNX': ['lama_fp32.onnx'],
  'Xenova/slimsam-77-uniform': ['config.json', 'preprocessor_config.json', 'onnx/vision_encoder_quantized.onnx', 'onnx/prompt_encoder_mask_decoder_quantized.onnx'],
  'Xenova/owlv2-base-patch16-ensemble': ['config.json', 'preprocessor_config.json', 'special_tokens_map.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model_quantized.onnx'],
};

// O que o programa procura sozinho e a confiança mínima de cada um (medido nas fotos do casamento Luiza e Pedro)
export const PROCURAR = [
  { rotulo: 'a trash can', nome: 'lixeira', min: 0.15 },
  { rotulo: 'a garbage bin', nome: 'lixeira', min: 0.45 },
  { rotulo: 'a wheelie bin', nome: 'lixeira', min: 0.2 },
  { rotulo: 'an LED video light', nome: 'luz de LED', min: 0.25 },
  { rotulo: 'an LED light panel on a stand', nome: 'luz de LED', min: 0.25 },
  // braço de quem segura a luz/lanterna entrando no quadro: só vale se encostar na borda da foto (nunca apaga braço de quem está no meio)
  { rotulo: 'an arm holding a flashlight', nome: 'braço com lanterna', min: 0.3, borda: true },
  { rotulo: 'a tripod', nome: 'tripé', min: 0.4 },
  { rotulo: 'a light stand', nome: 'pedestal de luz', min: 0.4 },
  { rotulo: 'yellow and black caution tape', nome: 'fita zebrada', min: 0.2 },
];

async function baixarModelos(aoAvisar = console.log) {
  for (const [repo, arquivos] of Object.entries(MODELOS)) for (const a of arquivos) {
    const destino = path.join(PASTA_MODELOS, ...repo.split('/'), ...a.split('/'));
    if (fs.existsSync(destino)) continue;
    aoAvisar(`⬇ Baixando o modelo de limpeza ${repo}/${a} (só na primeira vez)…`);
    await fsp.mkdir(path.dirname(destino), { recursive: true });
    const r = await fetch(`${HF}/${repo}/resolve/main/${a}`);
    if (!r.ok) throw new Error(`não consegui baixar ${repo}/${a} (${r.status})`);
    const tmp = destino + '.baixando';
    await fsp.writeFile(tmp, Buffer.from(await r.arrayBuffer()));
    await fsp.rename(tmp, destino);
  }
}

let _tf = null, _sam = null, _det = null, _lama = null;
async function tf() {
  if (_tf) return _tf;
  await baixarModelos();
  _tf = await import('@huggingface/transformers');
  _tf.env.localModelPath = PASTA_MODELOS.replace(/\\/g, '/') + '/';
  _tf.env.allowRemoteModels = false;
  return _tf;
}
async function sam() {
  if (_sam) return _sam;
  const t = await tf();
  _sam = { model: await t.SamModel.from_pretrained('Xenova/slimsam-77-uniform', { dtype: 'q8' }), proc: await t.AutoProcessor.from_pretrained('Xenova/slimsam-77-uniform') };
  return _sam;
}
async function lama() {
  if (_lama) return _lama;
  await baixarModelos();
  const ort = await import('onnxruntime-node');
  _lama = { ort, s: await ort.InferenceSession.create(path.join(PASTA_MODELOS, 'Carve', 'LaMa-ONNX', 'lama_fp32.onnx')) };
  return _lama;
}

const tmpJpg = async (img, lado = 1600) => {
  const t = await tf();
  const buf = await sharp(typeof img === 'string' ? await fsp.readFile(img) : img).rotate().resize(lado, lado, { fit: 'inside' }).jpeg({ quality: 90 }).toBuffer();
  return t.RawImage.fromBlob(new Blob([buf], { type: 'image/jpeg' }));
};

// Sugestões de limpeza numa foto (JPG revelado). Devolve [{ nome, confianca, caixa: [x0,y0,x1,y1] de 0 a 1 }]
export async function sugerir(jpg) {
  const t = await tf();
  if (!_det) _det = await t.pipeline('zero-shot-object-detection', 'Xenova/owlv2-base-patch16-ensemble', { dtype: 'q8' });
  const img = await tmpJpg(jpg);
  const achados = await _det(img, PROCURAR.map((p) => p.rotulo), { threshold: Math.min(...PROCURAR.map((p) => p.min)) });
  const out = [];
  for (const a of achados) {
    const p = PROCURAR.find((x) => x.rotulo === a.label);
    if (!p || a.score < p.min) continue;
    const c = [a.box.xmin / img.width, a.box.ymin / img.height, a.box.xmax / img.width, a.box.ymax / img.height].map((v) => Math.max(0, Math.min(1, v)));
    if (p.borda && !(c[0] < 0.03 || c[1] < 0.03 || c[2] > 0.97 || c[3] > 0.97)) continue;
    if (p.borda && (c[2] - c[0]) * (c[3] - c[1]) > 0.12) continue; // grande demais: provavelmente é gente, não um braço de canto
    // o mesmo objeto achado de novo (com outro nome ou só uma parte dele): junta as caixas
    const igual = out.find((o) => iou(o.caixa, c) > 0.3 || dentro(c, o.caixa) || dentro(o.caixa, c));
    if (igual) { igual.caixa = [Math.min(igual.caixa[0], c[0]), Math.min(igual.caixa[1], c[1]), Math.max(igual.caixa[2], c[2]), Math.max(igual.caixa[3], c[3])]; continue; }
    out.push({ nome: p.nome, confianca: Number(a.score.toFixed(2)), caixa: c });
  }
  // objetos finos (tripé, pedestal) e lixeiras saem melhor apagando a caixa toda, com uma pequena folga
  // tripé e pedestal: sobe um pouco a caixa para levar junto a câmera ou a luz que fica em cima
  return out.map((o) => ({ ...o, exata: false, caixa: [o.caixa[0] - 0.01, o.caixa[1] - (/tripé|pedestal|LED|braço/.test(o.nome) ? 0.08 : 0.01), o.caixa[2] + 0.01, o.caixa[3] + 0.01].map((v) => Math.max(0, Math.min(1, v))) }));
}
// b está quase todo dentro de a?
const dentro = (b, a) => { const x0 = Math.max(a[0], b[0]), y0 = Math.max(a[1], b[1]), x1 = Math.min(a[2], b[2]), y1 = Math.min(a[3], b[3]); return Math.max(0, x1 - x0) * Math.max(0, y1 - y0) > 0.8 * (b[2] - b[0]) * (b[3] - b[1]); };
const iou = (a, b) => {
  const x0 = Math.max(a[0], b[0]), y0 = Math.max(a[1], b[1]), x1 = Math.min(a[2], b[2]), y1 = Math.min(a[3], b[3]);
  const i = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i || 1);
};

// Máscara exata do objeto dentro da caixa (SlimSAM). W x H = tamanho da foto. Devolve Uint8Array (255 = apagar).
async function mascaraDe(jpg, W, H, caixa) {
  const { model, proc } = await sam();
  const img = await tmpJpg(jpg, 1024);
  const sx = img.width, sy = img.height;
  // a caixa vai como dois pontos: canto de cima (rótulo 2) e canto de baixo (rótulo 3)
  const inputs = await proc(img, { input_points: [[[[caixa[0] * sx, caixa[1] * sy], [caixa[2] * sx, caixa[3] * sy]]]], input_labels: [[[2, 3]]] });
  const out = await model(inputs);
  const masks = await proc.post_process_masks(out.pred_masks, inputs.original_sizes, inputs.reshaped_input_sizes);
  const scores = out.iou_scores.data;
  let melhor = 0; for (let i = 1; i < scores.length; i++) if (scores[i] > scores[melhor]) melhor = i;
  const m = masks[0]; // [1, 3, h, w]
  const [, , mh, mw] = m.dims;
  const dados = m.data.subarray(melhor * mh * mw, (melhor + 1) * mh * mw);
  const pequena = Buffer.alloc(mh * mw);
  for (let i = 0; i < pequena.length; i++) pequena[i] = dados[i] ? 255 : 0;
  // só vale dentro da caixa (com folga), para nunca apagar outra coisa
  const grande = await sharp(pequena, { raw: { width: mw, height: mh, channels: 1 } }).resize(W, H, { kernel: 'nearest' }).extractChannel(0).raw().toBuffer();
  const fx0 = Math.floor((caixa[0] - 0.01) * W), fy0 = Math.floor((caixa[1] - 0.01) * H), fx1 = Math.ceil((caixa[2] + 0.01) * W), fy1 = Math.ceil((caixa[3] + 0.01) * H);
  let n = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = y * W + x; if (x < fx0 || x > fx1 || y < fy0 || y > fy1) grande[i] = 0; else if (grande[i]) n++; }
  return { mascara: grande, n };
}

// Aumenta a máscara alguns pixels (pega a sombra e a borda do objeto)
async function engordar(m, W, H, px) {
  const r = Math.max(1, Math.round(px));
  return sharp(m, { raw: { width: W, height: H, channels: 1 } }).blur(r).threshold(8).extractChannel(0).raw().toBuffer();
}

// Preenche a área da máscara com LaMa, trabalhando num recorte quadrado em volta do objeto
async function preencher(rgb, W, H, mask, [x0, y0, x1, y1]) {
  const { ort, s } = await lama();
  const bw = x1 - x0, bh = y1 - y0;
  const lado = Math.min(Math.max(W, H), Math.max(512, Math.round(Math.max(bw, bh) * 2.2)));
  let cx = Math.round((x0 + x1) / 2 - lado / 2), cy = Math.round((y0 + y1) / 2 - lado / 2);
  const rw = Math.min(lado, W), rh = Math.min(lado, H);
  cx = Math.max(0, Math.min(W - rw, cx)); cy = Math.max(0, Math.min(H - rh, cy));
  const recorte = await sharp(rgb, { raw: { width: W, height: H, channels: 3 } }).extract({ left: cx, top: cy, width: rw, height: rh }).resize(512, 512, { fit: 'fill' }).raw().toBuffer();
  const mrec = await sharp(mask, { raw: { width: W, height: H, channels: 1 } }).extract({ left: cx, top: cy, width: rw, height: rh }).resize(512, 512, { fit: 'fill' }).extractChannel(0).raw().toBuffer();
  const N = 512 * 512, img = new Float32Array(3 * N), msk = new Float32Array(N);
  for (let i = 0; i < N; i++) { for (let c = 0; c < 3; c++) img[c * N + i] = recorte[i * 3 + c] / 255; msk[i] = mrec[i] > 127 ? 1 : 0; }
  const r = await s.run({ image: new ort.Tensor('float32', img, [1, 3, 512, 512]), mask: new ort.Tensor('float32', msk, [1, 1, 512, 512]) });
  const o = r[s.outputNames[0]].data;
  let max = 0; for (let i = 0; i < o.length; i += 97) if (o[i] > max) max = o[i];
  const k = max > 2 ? 1 : 255; // o modelo pode devolver 0–1 ou 0–255
  const saida = Buffer.alloc(N * 3);
  for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) saida[i * 3 + c] = Math.max(0, Math.min(255, Math.round(o[c * N + i] * k)));
  const cheio = await sharp(saida, { raw: { width: 512, height: 512, channels: 3 } }).resize(rw, rh, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer();
  // borda suave da máscara para a emenda não aparecer
  const suave = await sharp(mask, { raw: { width: W, height: H, channels: 1 } }).extract({ left: cx, top: cy, width: rw, height: rh }).blur(2).extractChannel(0).raw().toBuffer();
  for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
    const a = suave[y * rw + x] / 255; if (!a) continue;
    const gi = ((cy + y) * W + cx + x) * 3, li = (y * rw + x) * 3;
    for (let c = 0; c < 3; c++) rgb[gi + c] = Math.round(rgb[gi + c] * (1 - a) + cheio[li + c] * a);
  }
}

// Limpa uma foto: areas = [{ caixa: [x0,y0,x1,y1] de 0 a 1, exata: true (recorta o objeto) | false (apaga a caixa toda) }]
export async function limpar(entrada, saida, areas) {
  const base = sharp(await fsp.readFile(entrada)).rotate();
  const { data, info } = await base.clone().removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, rgb = Buffer.from(data);
  for (const a of areas) {
    const c = a.caixa;
    let m = null;
    if (a.exata !== false) { try { const r = await mascaraDe(entrada, W, H, c); if (process.env.MF_DEBUG) { console.log('mascara', r.n); await sharp(r.mascara, { raw: { width: W, height: H, channels: 1 } }).png().toFile(saida + '.mascara.png'); } if (r.n > 50) m = r.mascara; } catch (e) { console.log('⚠ recorte exato falhou, uso a caixa:', e.message); } }
    if (!m) {
      m = Buffer.alloc(W * H);
      const x0 = Math.floor(c[0] * W), y0 = Math.floor(c[1] * H), x1 = Math.ceil(c[2] * W), y1 = Math.ceil(c[3] * H);
      for (let y = y0; y < y1; y++) m.fill(255, y * W + x0, y * W + x1);
    }
    m = await engordar(m, W, H, Math.max(W, H) * 0.004);
    let x0 = W, y0 = H, x1 = 0, y1 = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (m[y * W + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (x1 > x0) await preencher(rgb, W, H, m, [x0, y0, x1 + 1, y1 + 1]);
  }
  // entrada e saída podem ser o mesmo arquivo: grava ao lado e troca, mantendo o EXIF
  const tmp = saida + '.tmp.jpg';
  await sharp(await fsp.readFile(entrada)).rotate().composite([{ input: rgb, raw: { width: W, height: H, channels: 3 }, left: 0, top: 0 }]).keepExif().keepIccProfile().jpeg({ quality: 92, chromaSubsampling: '4:4:4' }).toFile(tmp);
  await fsp.rename(tmp, saida);
}

// Céu e fundo claros demais. Escurecer o JPG deixa o céu estourado cinza e chapado, então o certo é usar uma SEGUNDA revelação do mesmo RAW,
// uma parada mais escura (`escuro`, caminho do JPG), e misturar só no fundo claro, usando a máscara dos noivos para não mexer neles.
// Devolve { mudou, fracao }. Sem `escuro` não faz nada.
export async function fracaoClara(jpg) {
  const { data } = await sharp(await fsp.readFile(jpg)).rotate().resize(300, 300, { fit: 'inside' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let n = 0; for (let p = 0; p < data.length; p += 3) if (data[p] * 0.299 + data[p + 1] * 0.587 + data[p + 2] * 0.114 > 215) n++;
  return n / (data.length / 3);
}
export async function recuperarCeu(entrada, saida, { forca = 1, escuro = null } = {}) {
  if (!escuro) return { mudou: false, fracao: 0 };
  const t = await tf();
  if (!_det) _det = await t.pipeline('zero-shot-object-detection', 'Xenova/owlv2-base-patch16-ensemble', { dtype: 'q8' });
  const buf = await fsp.readFile(entrada);
  const { data, info } = await sharp(buf).rotate().removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  const esc = await sharp(await fsp.readFile(escuro)).rotate().removeAlpha().resize(W, H, { fit: 'fill' }).raw().toBuffer();
  const img = await tmpJpg(buf);
  const achados = (await _det(img, ['a bride', 'a groom', 'a person'], { threshold: 0.2 })).filter((a) => (a.box.xmax - a.box.xmin) * (a.box.ymax - a.box.ymin) / (img.width * img.height) < 0.9);
  const caixas = [];
  for (const a of achados.sort((x, y) => y.score - x.score)) {
    const c = [a.box.xmin / img.width, a.box.ymin / img.height, a.box.xmax / img.width, a.box.ymax / img.height].map((v) => Math.max(0, Math.min(1, v)));
    if (!caixas.some((o) => iou(o, c) > 0.5 || dentro(c, o))) caixas.push(c);
  }
  const gente = Buffer.alloc(W * H);
  for (const c of caixas.slice(0, 6)) {
    try { const r = await mascaraDe(buf, W, H, c); if (r.n > 50) for (let i = 0; i < gente.length; i++) if (r.mascara[i]) gente[i] = 255; } catch { const x0 = Math.floor(c[0] * W), x1 = Math.ceil(c[2] * W); for (let y = Math.floor(c[1] * H); y < Math.ceil(c[3] * H); y++) gente.fill(255, y * W + x0, y * W + x1); }
  }
  const suave = await sharp(gente, { raw: { width: W, height: H, channels: 1 } }).blur(Math.max(2, W * 0.004)).extractChannel(0).raw().toBuffer();
  const out = Buffer.from(data);
  let claros = 0;
  for (let i = 0, p = 0; i < suave.length; i++, p += 3) {
    const y = data[p] * 0.299 + data[p + 1] * 0.587 + data[p + 2] * 0.114;
    const fundo = 1 - suave[i] / 255;
    if (fundo <= 0 || y < 150) continue;
    const s = Math.min(1, (y - 150) / 85); // 0 em 150, 1 em 235 ou mais
    if (y > 215 && fundo > 0.5) claros++;
    const w = forca * s * s * (3 - 2 * s) * fundo;
    for (let c = 0; c < 3; c++) out[p + c] = data[p + c] * (1 - w) + esc[p + c] * w;
  }
  const fracao = claros / (W * H);
  if (fracao < 0.03) return { mudou: false, fracao };
  const tmp = saida + '.tmp.jpg';
  await sharp(buf).rotate().composite([{ input: out, raw: { width: W, height: H, channels: 3 }, left: 0, top: 0 }]).keepExif().keepIccProfile().jpeg({ quality: 92, chromaSubsampling: '4:4:4' }).toFile(tmp);
  await fsp.rename(tmp, saida);
  return { mudou: true, fracao };
}
