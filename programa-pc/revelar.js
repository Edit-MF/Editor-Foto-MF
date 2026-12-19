// Revela o RAW e gera o JPG final sozinho, sem Lightroom, usando o RawTherapee (gratuito) escondido no computador.
// Estilo Monte Filmes (cor ou preto e branco), tamanho da entrega e nomes N&F1 (Prévia) ou N&F-1 (Fotos). O RAW nunca é alterado.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

// Tamanho do lado maior em cada etapa (medido na entrega do casamento N&F)
export const LADO = { previa: 4000, completa: 4500 };
// Nome do arquivo final: Prévia "N&F1.jpg", Fotos "N&F-1.jpg"
export const nomeFinal = (iniciais, n, etapa) => `${iniciais || 'MF'}${etapa === 'completa' ? '-' : ''}${n}.jpg`;
// Pasta de saída dentro da pasta do lote (a análise não entra nela)
export const pastaSaida = (pastaLote, etapa) => path.join(pastaLote, 'Entrega', etapa === 'completa' ? 'Fotos' : 'Prévia');

// Acha o rawtherapee-cli: config RAWTHERAPEE=, depois as pastas de instalação, depois o PATH
export function acharRawTherapee(configurado) {
  const exe = process.platform === 'win32' ? 'rawtherapee-cli.exe' : 'rawtherapee-cli';
  if (configurado) {
    const c = fs.existsSync(configurado) && fs.statSync(configurado).isDirectory() ? path.join(configurado, exe) : configurado;
    if (fs.existsSync(c)) return c;
  }
  if (process.platform === 'win32') {
    for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')].filter(Boolean)) {
      const raiz = path.join(base, 'RawTherapee');
      if (!fs.existsSync(raiz)) continue;
      if (fs.existsSync(path.join(raiz, exe))) return path.join(raiz, exe);
      const versoes = fs.readdirSync(raiz).filter((d) => fs.existsSync(path.join(raiz, d, exe))).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
      if (versoes.length) return path.join(raiz, versoes[0], exe);
    }
  }
  for (const d of (process.env.PATH || '').split(path.delimiter)) if (d && fs.existsSync(path.join(d, exe))) return path.join(d, exe);
  return null;
}

// Curva no formato do RawTherapee (spline, pontos de 0 a 1)
const curva = (pts) => '1;' + pts.map(([x, y]) => `${(x / 255).toFixed(4)};${(y / 255).toFixed(4)};`).join('');
// A mesma curva do preset do Lightroom: pretos levantados (piso 14), altas suaves
const CURVA_MF = [[0, 14], [60, 58], [128, 132], [196, 200], [255, 250]];

// Perfil .pp3 do estilo Monte Filmes. exp: luz em stops (-2 a +2). temp: cor de -30 (fria) a +30 (quente). pb: preto e branco.
export function perfil({ exp = 0, temp = 0, pb = false, lado = LADO.previa } = {}) {
  const luz = Math.max(-2, Math.min(2, Number(exp) || 0)), cor = Math.max(-30, Math.min(30, Number(temp) || 0));
  const quente = (6 + cor) / 100; // o "+6" de temperatura do preset, mais o ajuste da equipe
  const linhas = [
    '[Version]', 'AppVersion=5.10', 'Version=349', '',
    '[Exposure]', 'Auto=false', `Compensation=${(0.15 + luz).toFixed(2)}`, 'Brightness=0', 'Contrast=12', 'Saturation=-4', 'Black=0',
    'HighlightCompr=35', 'HighlightComprThreshold=0', 'ShadowCompr=50', 'CurveMode=Standard', 'CurveMode2=Standard', `Curve=${curva(CURVA_MF)}`, 'Curve2=0;', '',
    '[HLRecovery]', 'Enabled=true', 'Method=Coloropp', '',
    '[Shadows & Highlights]', 'Enabled=true', 'Highlights=30', 'HighlightTonalWidth=70', 'Shadows=20', 'ShadowTonalWidth=30', 'Radius=40', 'Lab=false', '',
    '[Vibrance]', 'Enabled=true', `Pastels=${pb ? 0 : 14}`, `Saturated=${pb ? 0 : 4}`, 'PSThreshold=0;75;', 'ProtectSkins=true', 'AvoidColorShift=true', 'PastSatTog=true', '',
    // quente e natural: um pouco mais de vermelho, menos azul (meios-tons âmbar)
    '[RGB Curves]', 'Enabled=true', 'LumaMode=false',
    `rCurve=${pb ? '0;' : curva([[0, 0], [128, 128 + 255 * quente * 0.35], [255, 255]])}`, 'gCurve=0;',
    `bCurve=${pb ? '0;' : curva([[0, 2], [128, 128 - 255 * quente * 0.55], [255, 250]])}`, '',
    // verdes contidos (canal verde da saturação por cor do HSV)
    '[HSV Equalizer]', 'Enabled=true', 'HCurve=0;', `SCurve=${pb ? '0;' : '1;0.0;0.50;0.35;0.35;0.2;0.50;0.35;0.35;0.36;0.37;0.35;0.35;0.55;0.50;0.35;0.35;'}`, 'VCurve=0;', '',
    '[Sharpening]', 'Enabled=true', 'Method=usm', 'Radius=0.5', 'Amount=150', 'Threshold=20;80;2000;1200;', 'OnlyEdges=false', 'HalocontrolEnabled=false', '',
    '[PCVignette]', 'Enabled=true', 'Strength=-0.25', 'Feather=70', 'Roundness=50', '',
    '[Resize]', 'Enabled=true', 'Scale=1', 'AppliesTo=Cropped area', 'Method=Lanczos', 'DataSpecified=4', `Width=${lado}`, `Height=${lado}`, `LongEdge=${lado}`, `ShortEdge=${lado}`, 'AllowUpscaling=false', '',
    '[PostResizeSharpening]', 'Enabled=true', 'Contrast=15', 'Method=rld', 'Radius=0.5', 'Amount=150', 'Threshold=20;80;2000;1200;', 'OnlyEdges=false', 'HalocontrolEnabled=false', 'DeconvRadius=0.45', 'DeconvAmount=100', 'DeconvDamping=0', 'DeconvIterations=100', '',
    '[Color Management]', 'OutputProfile=RTv4_sRGB', 'OutputProfileIntent=Relative', 'OutputBPC=true', '',
  ];
  if (pb) linhas.push(
    // preto e branco: laranja e vermelho mais claros (pele bonita), azul e verde mais escuros, mais contraste
    '[Black & White]', 'Enabled=true', 'Method=ChannelMixer', 'Auto=false', 'ComplementaryColors=true', 'Setting=RGB-Rel', 'Filter=None', 'Algorithm=SP',
    'MixerRed=115', 'MixerOrange=125', 'MixerYellow=105', 'MixerGreen=80', 'MixerCyan=90', 'MixerMagenta=100', 'MixerPurple=100', 'MixerBlue=75',
    'GammaRed=0', 'GammaGreen=0', 'GammaBlue=0', 'BeforeCurveMode=Standard', 'AfterCurveMode=Standard', 'BeforeCurve=0;', 'AfterCurve=0;', '',
  );
  return linhas.join('\n') + '\n';
}

const rodar = (cmd, args) => new Promise((ok, falha) => {
  execFile(cmd, args, { windowsHide: true, maxBuffer: 8 << 20, timeout: 10 * 60_000 }, (e, so, se) => (e ? falha(new Error((se || so || e.message).toString().trim().split(/\r?\n/).slice(-3).join(' '))) : ok(so)));
});

// Revela um RAW (ou JPG) para `destino` (.jpg). Devolve o caminho gravado.
export async function revelar(cli, arquivo, destino, ajustes = {}) {
  await fsp.mkdir(path.dirname(destino), { recursive: true });
  const pasta = await fsp.mkdtemp(path.join(os.tmpdir(), 'mf-revelar-'));
  try {
    const pp3 = path.join(pasta, 'monte-filmes.pp3');
    await fsp.writeFile(pp3, perfil(ajustes));
    const tmp = path.join(pasta, 'saida.jpg');
    // -d: perfil padrão por baixo, -p: estilo Monte Filmes por cima, -j92: qualidade 92, -Y: sobrescreve, -c: arquivo (sempre por último)
    await rodar(cli, ['-q', '-Y', '-d', '-p', pp3, '-o', tmp, '-j92', '-js3', '-c', arquivo]);
    if (!fs.existsSync(tmp)) throw new Error('o RawTherapee não gerou o JPG');
    await fsp.copyFile(tmp, destino);
    return destino;
  } finally { await fsp.rm(pasta, { recursive: true, force: true }).catch(() => {}); }
}

// Revela uma lista de fotos já em ordem: [{ arquivo, exp, temp, pb }] → N&F1.jpg, N&F2.jpg… em `saida`
export async function revelarLista(cli, fotos, { iniciais, etapa = 'previa', saida, simultaneas = 2, aoAvancar } = {}) {
  const lado = LADO[etapa === 'completa' ? 'completa' : 'previa'];
  const feitos = [], erros = [];
  let i = 0, prontas = 0;
  await Promise.all(Array.from({ length: Math.max(1, simultaneas) }, async () => {
    while (i < fotos.length) {
      const k = i++, f = fotos[k];
      const destino = path.join(saida, nomeFinal(iniciais, k + 1, etapa));
      try { await revelar(cli, f.arquivo, destino, { exp: f.exp, temp: f.temp, pb: !!f.pb, lado }); feitos[k] = { ...f, jpg: destino }; } catch (e) { erros.push({ ...f, erro: e.message }); }
      prontas++; if (aoAvancar) await aoAvancar(prontas, fotos.length);
    }
  }));
  return { feitos: feitos.filter(Boolean), erros };
}
