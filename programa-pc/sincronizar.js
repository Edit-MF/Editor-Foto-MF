// Sincroniza o horário das câmeras do evento.
// Para cada câmera a equipe informa a "foto do relógio" (uma foto de um relógio ou celular tirada com aquela câmera)
// e a hora que aparece nela. A diferença entre essa hora e a hora gravada pela câmera é o atraso da câmera.
// Todas as fotos da mesma pasta da foto do relógio (ou das pastas informadas) recebem a mesma correção,
// e assim as fotos das várias câmeras ficam na ordem certa do dia.
import path from 'node:path';

const DIA = 24 * 3600e3;
const norm = (s) => String(s || '').normalize('NFC').toLowerCase();

// "14:05", "14:05:30", "14h05" → segundos do dia; null se inválido
export function segundosDe(hora) {
  const m = /^\s*(\d{1,2})\s*[:h]\s*(\d{2})(?:\s*:\s*(\d{2}))?\s*$/i.exec(String(hora || ''));
  if (!m || +m[1] > 23 || +m[2] > 59 || +(m[3] || 0) > 59) return null;
  return +m[1] * 3600 + +m[2] * 60 + +(m[3] || 0);
}

// Atraso (ms) de uma câmera: hora certa (do relógio) menos a hora que a câmera gravou, no intervalo de ±12 h.
// quandoCamera vem do EXIF em hora local do computador (o exifr lê a data sem fuso), então comparamos na hora local.
export function atraso(quandoCamera, horaRelogio) {
  const s = segundosDe(horaRelogio);
  if (s == null || !Number.isFinite(quandoCamera)) return null;
  const d = new Date(quandoCamera);
  const meiaNoite = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  let dif = meiaNoite + s * 1000 - quandoCamera;
  if (dif > DIA / 2) dif -= DIA; else if (dif < -DIA / 2) dif += DIA;
  return Math.round(dif);
}

// Acha o arquivo da foto do relógio na lista (pelo nome do arquivo ou pelo fim do caminho)
export function acharArquivo(arquivos, nome) {
  const n = norm(nome).replace(/\\/g, '/').trim();
  if (!n) return null;
  return arquivos.find((a) => norm(a).replace(/\\/g, '/').endsWith('/' + n)) || arquivos.find((a) => norm(path.basename(a)) === n) || null;
}

// cameras: [{ nome, relogio, hora, pastas }] → [{ nome, atraso, pastas: [prefixos], erro }]
// lerQuando(arquivo) → ms da foto (EXIF) ou null
export async function prepararCameras(cameras, arquivos, lerQuando) {
  const out = [];
  for (const c of cameras || []) {
    if (!c || !c.relogio) continue;
    const nome = c.nome || c.relogio;
    const arq = acharArquivo(arquivos, c.relogio);
    if (!arq) { out.push({ nome, erro: `não achei a foto do relógio "${c.relogio}"` }); continue; }
    const q = await lerQuando(arq).catch(() => null);
    const a = atraso(q, c.hora);
    if (a == null) { out.push({ nome, erro: q == null ? `a foto ${path.basename(arq)} não tem horário gravado` : `hora do relógio inválida ("${c.hora}")` }); continue; }
    const extras = String(c.pastas || '').split(/[\n;]+/).map((s) => s.trim()).filter(Boolean);
    out.push({ nome, atraso: a, pastas: [path.dirname(arq), ...extras].map((p) => norm(p).replace(/\\/g, '/').replace(/\/+$/, '')) });
  }
  return out;
}

// A câmera de uma foto: a pasta mais específica que contém a foto (pasta da foto do relógio ou uma das pastas informadas)
export function cameraDa(arquivo, cams) {
  const a = norm(arquivo).replace(/\\/g, '/');
  let melhor = null, tam = -1;
  for (const c of cams) {
    if (c.erro) continue;
    for (const p of c.pastas) {
      const dentro = p.includes('/') ? a.startsWith(p + '/') : a.split('/').slice(0, -1).includes(p);
      if (dentro && p.length > tam) { melhor = c; tam = p.length; }
    }
  }
  return melhor;
}

// Corrige f.quando de cada foto ({ caminho, quando }) e devolve um resumo por câmera
export function sincronizar(fotos, cams) {
  const n = new Map();
  for (const f of fotos) {
    const c = cameraDa(f.caminho, cams);
    if (!c) continue;
    if (Number.isFinite(f.quando)) f.quando += c.atraso;
    f.camera = c.nome;
    n.set(c.nome, (n.get(c.nome) || 0) + 1);
  }
  return cams.map((c) => (c.erro ? `${c.nome}: ${c.erro}` : `${c.nome}: ${n.get(c.nome) || 0} fotos, ${fmt(c.atraso)}`));
}

const fmt = (ms) => {
  if (Math.abs(ms) < 1000) return 'no horário certo';
  const s = Math.round(Math.abs(ms) / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return `${ms > 0 ? 'adiantei' : 'atrasei'} ${h ? h + ' h ' : ''}${m ? m + ' min ' : ''}${r ? r + ' s' : ''}`.trim();
};
