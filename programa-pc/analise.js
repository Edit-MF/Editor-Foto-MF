// Análise das fotos: tira a prévia JPEG de dentro do RAW, mede nitidez e luz, acha repetidas e dá 5, 3 ou 1 estrela.
// Nada é apagado nem movido: só lemos os arquivos.
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { depois } from './visual.js';
import exifr from 'exifr';
import { olhar } from './olhos.js';

export const RAW = new Set(['.cr2', '.cr3', '.nef', '.arw', '.raf', '.dng', '.orf', '.rw2', '.pef', '.srw']);
export const JPG = new Set(['.jpg', '.jpeg']);
export const ehFoto = (nome) => { const e = path.extname(nome).toLowerCase(); return RAW.has(e) || JPG.has(e); };

// Lista as fotos da pasta e de todas as subpastas (até 12 níveis), em ordem de nome
export async function listarFotos(pasta) {
  const out = [];
  const anda = async (dir, nivel) => {
    for (const d of await fs.readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, d.name);
      if (d.isDirectory() && nivel < 12 && !/^(\.|editadas$|entrega$)/i.test(d.name)) await anda(p, nivel + 1);
      else if (d.isFile() && ehFoto(d.name)) out.push(p);
    }
  };
  await anda(pasta, 0);
  // se houver RAW e JPG com o mesmo nome (RAW+JPG na câmera), fica só o RAW
  const raws = new Set(out.filter((p) => RAW.has(path.extname(p).toLowerCase())).map((p) => p.slice(0, -path.extname(p).length).toLowerCase()));
  return out.filter((p) => RAW.has(path.extname(p).toLowerCase()) || !raws.has(p.slice(0, -path.extname(p).length).toLowerCase()))
    .sort((a, b) => a.localeCompare(b, 'pt-BR', { numeric: true }));
}

// Fim de um JPEG que começa em `ini` (segue os blocos até os dados da imagem e procura o marcador final)
function fimJpeg(buf, ini) {
  let i = ini + 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) return -1;
    const m = buf[i + 1];
    if (m === 0xd9) return i + 2;
    if (m === 0xff) { i++; continue; }
    if (m >= 0xd0 && m <= 0xd7) { i += 2; continue; }
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) return -1;
    i += 2 + len;
    if (m === 0xda) { // dados da imagem: termina no primeiro FF que não é 00 nem reinício
      while (i + 1 < buf.length) {
        if (buf[i] === 0xff) { const n = buf[i + 1]; if (n === 0xd9) return i + 2; if (n !== 0x00 && !(n >= 0xd0 && n <= 0xd7) && n !== 0xff) break; }
        i++;
      }
    }
  }
  return -1;
}
// As prévias JPEG guardadas dentro do arquivo RAW (toda câmera grava uma para mostrar no visor), da maior para a menor
export function previas(buf) {
  const achadas = [];
  for (let i = buf.indexOf(0xff); i >= 0 && i < buf.length - 3; i = buf.indexOf(0xff, i + 1)) {
    if (buf[i + 1] !== 0xd8 || buf[i + 2] !== 0xff) continue;
    const f = fimJpeg(buf, i);
    if (f > i) { achadas.push([i, f]); if (f - i > 300_000) i = f - 1; }
  }
  return achadas.sort((a, b) => (b[1] - b[0]) - (a[1] - a[0])).map(([a, b]) => buf.subarray(a, b));
}
export const maiorPrevia = (buf) => previas(buf)[0] || null;
// A maior prévia que dá para abrir (no Canon CR2 o próprio RAW também começa como JPEG, de 14 bits, e é pulado)
async function previaQueAbre(buf) {
  for (const p of previas(buf)) { try { const meta = await sharp(p).metadata(); if (meta.width >= 160) return { previa: p, meta }; } catch {} }
  return null;
}

const GIRO = { 3: 180, 6: 90, 8: 270 };
// Cor da luz: rb = vermelho/azul e gb = verde/azul dos meios-tons (1,0 neutro; acima de 1,1 é luz quente de abajur/tungstênio)
export async function corDaLuz(img) {
  const { data } = await img.resize(200, 200, { fit: 'inside' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let r = 0, g = 0, b = 0;
  for (let i = 0; i < data.length; i += 3) { const y = (data[i] + data[i + 1] + data[i + 2]) / 3; if (y > 40 && y < 225) { r += data[i]; g += data[i + 1]; b += data[i + 2]; } }
  return b ? { rb: r / b, gb: g / b } : null;
}
// Mede uma foto: nitidez (variação do contorno), luz (média e áreas estouradas/escuras), assinatura para repetidas e miniatura
export async function medir(arquivo) {
  const buf = await fs.readFile(arquivo);
  const ext = path.extname(arquivo).toLowerCase();
  const achada = JPG.has(ext) ? { previa: buf, meta: await sharp(buf).metadata() } : await previaQueAbre(buf);
  if (!achada) throw new Error('sem prévia dentro do arquivo');
  const { previa, meta } = achada;
  let ex = {};
  try { ex = (await exifr.parse(buf, { pick: ['DateTimeOriginal', 'SubSecTimeOriginal', 'Orientation'], translateValues: false })) || {}; } catch {}
  // A prévia do RAW às vezes vem sem a rotação: usa a do RAW
  const giro = meta.orientation && meta.orientation > 1 ? null : GIRO[ex.Orientation] || 0;
  const base = () => (giro === null ? sharp(previa).rotate() : sharp(previa).rotate(giro));

  // nitidez: em blocos de 8x8, a energia dos contornos dividida pelo contraste do bloco, nos 4 blocos mais nítidos.
  // Assim uma foto escura ou com neblina, mas em foco, não parece tremida; e o fundo desfocado não pesa.
  const { data: g, info } = await base().resize(1024, 1024, { fit: 'inside' }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height;
  const blocos = [];
  const B = 8;
  for (let by = 0; by < B; by++) for (let bx = 0; bx < B; bx++) {
    let s = 0, s2 = 0, gs = 0, gs2 = 0, n = 0;
    for (let y = Math.max(1, (by * H) / B | 0); y < Math.min(H - 1, ((by + 1) * H) / B | 0); y += 1) for (let x = Math.max(1, (bx * W) / B | 0); x < Math.min(W - 1, ((bx + 1) * W) / B | 0); x += 1) {
      const i = y * W + x, l = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - W] - g[i + W];
      s += l; s2 += l * l; gs += g[i]; gs2 += g[i] * g[i]; n++;
    }
    if (!n) continue;
    const vg = gs2 / n - (gs / n) ** 2;
    if (vg >= 30) blocos.push((s2 / n - (s / n) ** 2) / (vg + 50));
  }
  blocos.sort((a, b) => b - a);
  const top = blocos.slice(0, 4);
  const nitidez = top.length ? top.reduce((a, b) => a + b, 0) / top.length : 0;
  // rostos e olhos fechados (no rosto principal)
  let rosto = null;
  try { const r = await base().resize(1600, 1600, { fit: 'inside' }).removeAlpha().raw().toBuffer({ resolveWithObject: true }); rosto = await olhar(r.data, r.info.width, r.info.height); } catch {}
  // luz
  let soma = 0, alto = 0, baixo = 0;
  for (let i = 0; i < g.length; i++) { soma += g[i]; if (g[i] >= 250) alto++; else if (g[i] <= 6) baixo++; }
  const luz = soma / g.length, estourado = alto / g.length, escuro = baixo / g.length;
  // tom que 95% da foto não passa: mostra se já há vestido, parede ou céu quase brancos
  const hist = new Uint32Array(256); for (let i = 0; i < g.length; i++) hist[g[i]]++;
  let alta = 0; for (let n = 0; alta < 255 && (n += hist[alta]) < g.length * 0.95;) alta++;
  const tomLuz = await corDaLuz(base());
  // assinatura (dHash 16x16) para achar repetidas
  const { data: d } = await base().resize(17, 16, { fit: 'fill' }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const bits = [];
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) bits.push(d[y * 17 + x] > d[y * 17 + x + 1] ? 1 : 0);
  const p480 = base().resize(480, 480, { fit: 'inside' });
  const mini = await p480.clone().jpeg({ quality: 72, mozjpeg: true }).toBuffer({ resolveWithObject: true });
  const [cor, pb] = await Promise.all([depois(p480), depois(p480, { pb: true })]);
  const dt = ex.DateTimeOriginal instanceof Date ? ex.DateTimeOriginal.getTime() + (Number(`0.${ex.SubSecTimeOriginal || 0}`) * 1000 || 0) : null;
  return { nitidez, rostos: rosto?.rostos ?? null, olhosFechados: !!rosto?.olhosFechados, luz, alta, rb: tomLuz?.rb ?? null, gb: tomLuz?.gb ?? null, estourado, escuro, hash: bits, quando: dt, w: mini.info.width, h: mini.info.height, miniatura: mini.data.toString('base64'), depois: cor.toString('base64'), depois_pb: pb.toString('base64') };
}

const dist = (a, b) => { let n = 0; for (let i = 0; i < a.length; i++) n += a[i] !== b[i]; return n; };
const mediana = (v) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 0; };
const rank = (v) => { const s = [...v].sort((a, b) => a - b); return (x) => (s.length < 2 ? 0.5 : s.filter((y) => y < x).length / (s.length - 1)); };

// Dá as estrelas a partir das medidas: { nome, ...medir() } → { estrelas, motivo, grupo, grupo_n }
// 5 = top (cerca de 1 em cada 4 boas), 3 = talvez, 1 = último caso (fora de foco, luz ruim, repetida sobrando)
export function darEstrelas(fotos, opts = {}) {
  // Entrega típica da Monte Filmes: 1.200 a 1.500 fotos de um casamento de ~12 mil (cerca de 11%). alvo = quantas 5 estrelas se quer no total
  const FRAC = opts.fracao ?? 0.12;
  const PCT5 = opts.pct5 ?? 0.5, SEG = opts.segundos ?? 8, PARECIDA = opts.parecida ?? 64;
  const ok = fotos.filter((f) => !f.erro);
  ok.sort((a, b) => (a.quando != null && b.quando != null ? a.quando - b.quando : 0) || a.ordemNome - b.ordemNome);
  const med = mediana(ok.map((f) => f.nitidez)), rN = rank(ok.map((f) => Math.log1p(f.nitidez)));
  for (const f of ok) {
    const luzRuim = f.luz < 28 || (f.luz < 45 && f.rostos === 0) ? 'Muito escura ou sem ninguém (foto acidental?)' : f.luz > 232 || f.estourado > 0.3 ? 'Estourada' : '';
    // muito borrada = 1 estrela; só suspeita (neblina, fundo liso, pouca luz) = no máximo 3, para a equipe conferir
    const tremida = f.nitidez < med * 0.15 ? 'Fora de foco ou tremida' : '';
    f.foco = !tremida && f.nitidez < med * 0.45;
    f.ruim = luzRuim || tremida;
    const pLuz = Math.min(1, Math.abs(f.luz - 120) / 120) * 0.5 + f.estourado + f.escuro * 0.3;
    f.nota = rN(Math.log1p(f.nitidez)) * 0.75 + (1 - Math.min(1, pLuz)) * 0.25;
  }
  // grupos de repetidas: fotos seguidas, tiradas quase juntas e parecidas
  let grupo = 0;
  ok.forEach((f, i) => {
    const a = ok[i - 1];
    const junta = a && (f.quando != null && a.quando != null ? f.quando - a.quando <= SEG * 1000 : true);
    // parecida com a foto anterior ou com a primeira do grupo (cobre rajadas em que a pose vai mudando aos poucos)
    const primeira = a && ok.find((x) => x.grupo === a.grupo);
    f.grupo = a && junta && (dist(f.hash, a.hash) <= PARECIDA || dist(f.hash, primeira.hash) <= PARECIDA) ? a.grupo : ++grupo;
  });
  const porGrupo = new Map();
  for (const f of ok) (porGrupo.get(f.grupo) || porGrupo.set(f.grupo, []).get(f.grupo)).push(f);
  const lideres = [];
  for (const g of porGrupo.values()) {
    g.sort((a, b) => (!!a.ruim - !!b.ruim) || b.nota - a.nota);
    g.forEach((f, k) => { f.grupo_n = g.length; f.pos = k; });
    if (g.length > 1) g.slice(1).forEach((f, k) => { f.estrelas = k === 0 && !f.ruim && (g[0].olhosFechados || g[0].foco) ? 3 : 1; f.motivo = `Repetida de ${g[0].nome}` + (f.ruim ? ` · ${f.ruim.toLowerCase()}` : ''); });
    lideres.push(g[0]);
  }
  const boas = lideres.filter((f) => !f.ruim).sort((a, b) => b.nota - a.nota);
  const n5 = Math.max(1, Math.min(boas.length, opts.alvo ?? (opts.pct5 != null ? Math.round(boas.length * PCT5) : Math.round(ok.length * FRAC))));
  boas.forEach((f, k) => { f.estrelas = k < n5 ? 5 : 3; f.motivo = f.grupo_n > 1 ? `Melhor do grupo de ${f.grupo_n}` : k < n5 ? 'Nítida e com boa luz' : ''; });
  // olhos fechados: nunca reprova (pode ser proposital), só não dá 5 estrelas sem a equipe conferir
  for (const f of ok) if (f.foco && !f.ruim) { if (f.estrelas === 5) f.estrelas = 3; f.motivo = 'Pode estar fora de foco: confira' + (f.motivo ? ` · ${f.motivo.toLowerCase()}` : ''); }
  for (const f of ok) if (f.olhosFechados && !f.ruim) { if (f.estrelas === 5) f.estrelas = 3; f.motivo = 'Olhos fechados ou olhando para baixo: confira' + (f.motivo ? ` · ${f.motivo.toLowerCase()}` : ''); }
  lideres.filter((f) => f.ruim).forEach((f) => { f.estrelas = 1; f.motivo = f.ruim; });
  ok.forEach((f, i) => { f.ordem = i + 1; });
  for (const f of fotos) if (f.erro) { f.estrelas = 3; f.motivo = 'Não consegui abrir: confira no Lightroom'; f.grupo = ++grupo; f.grupo_n = 1; f.ordem = 999999; }
  return fotos;
}
