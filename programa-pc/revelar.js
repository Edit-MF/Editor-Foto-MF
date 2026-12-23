// Revela o RAW e gera o JPG final sozinho, sem Lightroom, usando o RawTherapee (gratuito) escondido no computador.
// Estilo Monte Filmes (cor ou preto e branco), tamanho da entrega e nomes N&F1 (Prévia) ou N&F-1 (Fotos). O RAW nunca é alterado.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import sharp from 'sharp';
sharp.cache(false); // no Windows o cache do sharp segura o arquivo aberto e impede de trocá-lo
import { previas, corDaLuz } from './analise.js';
import { ganhos, ganhosPreset, ganhoNoTom, ESTILO, tabela, luzDoPreset } from './preset.js';
export { ganhos, ESTILO };
import { anguloParaEndireitar } from './nivelar.js';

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

// Mede a cor da cena na prévia da câmera
export async function medirCena(arquivo) {
  try {
    const buf = await fsp.readFile(arquivo);
    const p = /\.jpe?g$/i.test(arquivo) ? buf : previas(buf)[0];
    return p ? await corDaLuz(sharp(p)) : null;
  } catch { return null; }
}

// Mede quantos graus a foto está torta (horizonte, prédios, colunas) na prévia da câmera. 0 = deixa como está.
// O medidor lê uns 15% a menos que o real, então compensa. No RawTherapee, Degree positivo gira no sentido anti-horário, que é o que desfaz uma inclinação horária.
export async function medirInclinacao(arquivo) {
  try {
    const buf = await fsp.readFile(arquivo);
    const p = /\.jpe?g$/i.test(arquivo) ? buf : previas(buf)[0];
    if (!p) return 0;
    const r = await anguloParaEndireitar(p);
    return Math.round(r.graus * 1.15 * 10) / 10 || 0; // conferido em fotos reais no RawTherapee: Degree = +ângulo medido endireita
  } catch { return 0; }
}

// Curva que multiplica um canal por g (sem estourar)
const ganho = (g) => (Math.abs(g - 1) < 0.003 ? '0;' : g < 1 ? `1;0;0;0.5;${(0.5 * g).toFixed(4)};1;${g.toFixed(4)};`
  : `1;0;0;0.25;${(0.25 * g).toFixed(4)};0.5;${Math.min(0.96, 0.5 * g).toFixed(4)};1;1;`);

// Saturação por cor (eixo: matiz). Externa: verdes e azuis contidos. Interna: também baixa o amarelo/laranja do abajur (pele protegida pelo Vibrance)
const SAT_EXTERNA = '1;0.0;0.50;0.35;0.35;0.2;0.50;0.35;0.35;0.36;0.38;0.35;0.35;0.48;0.40;0.35;0.35;0.62;0.50;0.35;0.35;';
const SAT_INTERNA = '1;0.0;0.50;0.35;0.35;0.07;0.47;0.35;0.35;0.15;0.40;0.35;0.35;0.22;0.50;0.35;0.35;0.36;0.38;0.35;0.35;0.48;0.40;0.35;0.35;0.62;0.50;0.35;0.35;';

// Perfil .pp3 do estilo Monte Filmes. exp: luz em stops (-2 a +2). temp: cor de -30 (fria) a +30 (quente). pb: preto e branco.
export function perfil({ exp = 0, temp = 0, pb = false, lado = LADO.previa, cena = null, interna = ESTILO.interna, saturacao = ESTILO.saturacao, giro = 0 } = {}) {
  const luz = Math.max(-2, Math.min(2, Number(exp) || 0)), cor = Math.max(-30, Math.min(30, Number(temp) || 0));
  const gn = ganhos(cena, cor, interna);
  const linhas = [
    '[Version]', 'AppVersion=5.10', 'Version=349', '',
    '[Exposure]', 'Auto=false', `Compensation=${(0.15 + luz).toFixed(2)}`, 'Brightness=0', 'Contrast=4', `Saturation=${saturacao}`, 'Black=0',
    'HighlightCompr=58', 'HighlightComprThreshold=0', 'ShadowCompr=50', 'CurveMode=Standard', 'CurveMode2=Standard', `Curve=${curva(CURVA_MF)}`, 'Curve2=0;', '',
    '[HLRecovery]', 'Enabled=true', 'Method=Coloropp', '',
    '[Shadows & Highlights]', 'Enabled=true', 'Highlights=42', 'HighlightTonalWidth=75', `Shadows=${gn.interna ? 32 : 20}`, 'ShadowTonalWidth=30', 'Radius=40', 'Lab=false', '',
    '[Vibrance]', 'Enabled=true', `Pastels=${pb ? 0 : 4}`, `Saturated=${pb ? 0 : -10}`, 'PSThreshold=0;75;', 'ProtectSkins=true', 'AvoidColorShift=true', 'PastSatTog=true', '',
    // quente e natural: um pouco mais de vermelho, menos azul (meios-tons âmbar)
    '[RGB Curves]', 'Enabled=true', 'LumaMode=false',
    `rCurve=${pb ? '0;' : ganho(gn.r)}`, 'gCurve=0;', `bCurve=${pb ? '0;' : ganho(gn.b)}`, '',
    // verdes contidos (canal verde da saturação por cor do HSV)
    '[HSV Equalizer]', 'Enabled=true', 'HCurve=0;', `SCurve=${pb ? '0;' : gn.interna ? SAT_INTERNA : SAT_EXTERNA}`, 'VCurve=0;', '',
    ...giroPp3(giro),
    '[Sharpening]', 'Enabled=true', 'Method=usm', 'Radius=0.5', 'Amount=90', 'Threshold=20;80;2000;1200;', 'OnlyEdges=false', 'HalocontrolEnabled=false', '',
    '[PCVignette]', 'Enabled=true', 'Strength=-0.40', 'Feather=70', 'Roundness=50', '',
    '[Resize]', 'Enabled=true', 'Scale=1', 'AppliesTo=Cropped area', 'Method=Lanczos', 'DataSpecified=4', `Width=${lado}`, `Height=${lado}`, `LongEdge=${lado}`, `ShortEdge=${lado}`, 'AllowUpscaling=false', '',
    '[PostResizeSharpening]', 'Enabled=true', 'Contrast=15', 'Method=rld', 'Radius=0.5', 'Amount=150', 'Threshold=20;80;2000;1200;', 'OnlyEdges=false', 'HalocontrolEnabled=false', 'DeconvRadius=0.45', 'DeconvAmount=60', 'DeconvDamping=0', 'DeconvIterations=100', '',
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

// Tabela de cor do preset como imagem Hald (512×512, 64 tons por canal, 16 bits), que o RawTherapee aplica na revelação
export async function gravarHald(preset, destino, { pb = false } = {}) {
  const t = tabela(preset, 64, { pb }), px = Uint16Array.from(t, (v) => Math.round(v * 65535));
  await sharp(px, { raw: { width: 512, height: 512, channels: 3 } }).toColourspace('rgb16').png().toFile(destino);
  return destino;
}
// Perfil .pp3 de um preset do Lightroom. A revelação parte da cor da câmera (a mesma da miniatura do site), acerta branco e luz
// e aplica a tabela de cor do preset por cima.
export function perfilPreset({ preset, hald, exp = 0, temp = 0, luzAuto = 0, lado = LADO.previa, cena = null, giro = 0 } = {}) {
  const n = (k) => parseFloat(preset.crs[k]) || 0;
  const gn = ganhosPreset(cena, Math.max(-30, Math.min(30, Number(temp) || 0)));
  const canal = (g) => '1;' + Array.from({ length: 11 }, (_, i) => `${(i / 10).toFixed(2)};${ganhoNoTom(i / 10, g, gn.r > gn.b).toFixed(4)};`).join('');
  const luz = luzDoPreset(preset, luzAuto, Math.max(-2, Math.min(2, Number(exp) || 0)));
  return [
    '[Version]', 'AppVersion=5.10', 'Version=349', '',
    '[Exposure]', 'Auto=false', `Compensation=${luz.toFixed(2)}`, 'Brightness=0', 'Contrast=0', 'Saturation=0', 'Black=0',
    'HighlightCompr=58', 'HighlightComprThreshold=0', 'ShadowCompr=0', 'HistogramMatching=true', 'CurveFromHistogramMatching=false', 'Curve2=0;', '',
    '[HLRecovery]', 'Enabled=true', 'Method=Coloropp', '',
    '[RGB Curves]', 'Enabled=true', 'LumaMode=false', `rCurve=${canal(gn.r)}`, 'gCurve=0;', `bCurve=${canal(gn.b)}`, '',
    '[Film Simulation]', 'Enabled=true', `ClutFilename=${hald.replace(/\\/g, '/')}`, 'Strength=100', '',
    '[LensProfile]', `LcMode=${n('LensProfileEnable') ? 'lfauto' : 'none'}`, 'UseDistortion=true', 'UseVignette=true', 'UseCA=false', '',
    ...giroPp3(giro),
    '[Sharpening]', `Enabled=${n('Sharpness') > 0}`, 'Method=usm', `Radius=${(n('SharpenRadius') || 0.5).toFixed(2)}`, `Amount=${Math.round(n('Sharpness') * 2)}`, 'Threshold=20;80;2000;1200;', 'OnlyEdges=false', 'HalocontrolEnabled=false', '',
    '[Resize]', 'Enabled=true', 'Scale=1', 'AppliesTo=Cropped area', 'Method=Lanczos', 'DataSpecified=4', `Width=${lado}`, `Height=${lado}`, `LongEdge=${lado}`, `ShortEdge=${lado}`, 'AllowUpscaling=false', '',
    '[PostResizeSharpening]', 'Enabled=true', 'Contrast=15', 'Method=rld', 'Radius=0.5', 'Amount=150', 'Threshold=20;80;2000;1200;', 'OnlyEdges=false', 'HalocontrolEnabled=false', 'DeconvRadius=0.45', 'DeconvAmount=60', 'DeconvDamping=0', 'DeconvIterations=100', '',
    '[Color Management]', 'OutputProfile=RTv4_sRGB', 'OutputProfileIntent=Relative', 'OutputBPC=true', '',
  ].join('\n') + '\n';
}
const giroPp3 = (giro) => (Math.abs(giro) >= 0.3 ? ['[Rotation]', `Degree=${Number(giro).toFixed(1)}`, '', '[Common Properties for Transformations]', 'AutoFill=true', ''] : []);

// Grão de filme leve e quase imperceptível (mais nos meios-tons, nada nas luzes e sombras extremas). forca 1 = padrão Monte Filmes
export async function granular(origem, destino, forca = 1) {
  const img = sharp(await fsp.readFile(origem));
  const { data, info } = await img.clone().removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, w = Math.ceil(W / 1.6), h = Math.ceil(H / 1.6);
  // ruído em resolução menor e ampliado: o grão fica com ~1,5 px, como filme, e não como ruído digital
  const r = Buffer.alloc(w * h);
  let semente = 1234567;
  const aleat = () => { semente = (semente * 1103515245 + 12345) & 0x7fffffff; return semente / 0x7fffffff; };
  for (let i = 0; i < r.length; i++) r[i] = Math.max(0, Math.min(255, Math.round(128 + (aleat() + aleat() + aleat() - 1.5) * 60)));
  const ruido = await sharp(r, { raw: { width: w, height: h, channels: 1 } }).resize(W, H, { kernel: 'cubic' }).raw().toBuffer();
  const amp = 0.09 * forca;
  for (let i = 0, j = 0; i < data.length; i += 3, j++) {
    const y = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
    const peso = 1 - Math.abs(y - 128) / 140; // mais nos meios-tons
    const d = (ruido[j] - 128) * amp * (peso > 0 ? peso : 0);
    for (let c = 0; c < 3; c++) { const v = data[i + c] + d; data[i + c] = v < 0 ? 0 : v > 255 ? 255 : v; }
  }
  // grava num arquivo ao lado e troca (no Windows o sharp mantém o original aberto) e mantém o EXIF (data, câmera) para ligar a foto ao RAW
  const tmp = destino + '.tmp.jpg';
  await sharp(await fsp.readFile(origem)).composite([{ input: data, raw: { width: W, height: H, channels: 3 }, left: 0, top: 0 }]).keepExif().keepIccProfile().jpeg({ quality: 92, chromaSubsampling: '4:4:4' }).toFile(tmp);
  await fsp.rename(tmp, destino);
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
    const cena = ajustes.cena !== undefined ? ajustes.cena : await medirCena(arquivo);
    const giro = ajustes.giro !== undefined ? ajustes.giro : await medirInclinacao(arquivo);
    // Endireitar obriga a cortar um pouco as bordas. Regra do Lucas: o arquivo principal fica SEM corte (original intacto)
    // e a versão endireitada e cortada é uma cópia à parte, na subpasta Endireitadas, com "-endireitada" no nome.
    const torta = Math.abs(giro) >= 0.3;
    // o final "sRGB" do nome diz ao RawTherapee em que espaço de cor está a tabela
    const hald = ajustes.preset ? await gravarHald(ajustes.preset, path.join(pasta, 'preset_sRGB.png'), { pb: !!ajustes.pb }) : null;
    const forcaGrao = ajustes.grao ?? (ajustes.preset ? (parseFloat(ajustes.preset.crs.GrainAmount) || 0) / 10 : 1);
    const gerar = async (g, alvo) => {
      await fsp.writeFile(pp3, hald ? perfilPreset({ ...ajustes, cena, hald, giro: g }) : perfil({ ...ajustes, cena, giro: g }));
      const tmp = path.join(pasta, 'saida.jpg');
      await fsp.rm(tmp, { force: true });
      // -d: perfil padrão por baixo, -p: estilo Monte Filmes por cima, -j92: qualidade 92, -Y: sobrescreve, -c: arquivo (sempre por último)
      await rodar(cli, ['-q', '-Y', '-d', '-p', pp3, '-o', tmp, '-j92', '-js3', '-c', arquivo]);
      if (!fs.existsSync(tmp)) throw new Error('o RawTherapee não gerou o JPG');
      await fsp.mkdir(path.dirname(alvo), { recursive: true });
      if (!forcaGrao) await fsp.copyFile(tmp, alvo);
      else await granular(tmp, alvo, Math.min(3, forcaGrao));
    };
    await gerar(0, destino);
    if (torta && ajustes.info) {
      const copia = path.join(path.dirname(destino), 'Endireitadas', path.basename(destino, '.jpg') + '-endireitada.jpg');
      await gerar(giro, copia);
      ajustes.info.endireitada = copia; ajustes.info.giro = giro;
    }
    return destino;
  } finally { await fsp.rm(pasta, { recursive: true, force: true }).catch(() => {}); }
}

// O que veio da análise para esta foto: branco da cena, luz automática e o preset do lote
export const automatico = (f) => ({ preset: f.preset || null, luzAuto: f.luzAuto || 0, ...(f.cena?.rb ? { cena: f.cena } : {}) });

// Revela uma lista de fotos já em ordem: [{ arquivo, exp, temp, pb }] → N&F1.jpg, N&F2.jpg… em `saida`
export async function revelarLista(cli, fotos, { iniciais, etapa = 'previa', saida, simultaneas = 2, aoAvancar } = {}) {
  const lado = LADO[etapa === 'completa' ? 'completa' : 'previa'];
  const feitos = [], erros = [];
  let i = 0, prontas = 0;
  await Promise.all(Array.from({ length: Math.max(1, simultaneas) }, async () => {
    while (i < fotos.length) {
      const k = i++, f = fotos[k];
      const destino = path.join(saida, nomeFinal(iniciais, k + 1, etapa));
      const info = {}; try { await revelar(cli, f.arquivo, destino, { exp: f.exp, temp: f.temp, pb: !!f.pb, lado, info, ...automatico(f) }); feitos[k] = { ...f, jpg: destino, ...(info.endireitada ? { endireitada: info.endireitada, giro: info.giro } : {}) }; } catch (e) { erros.push({ ...f, erro: e.message }); }
      prontas++; if (aoAvancar) await aoAvancar(prontas, fotos.length);
    }
  }));
  return { feitos: feitos.filter(Boolean), erros };
}
