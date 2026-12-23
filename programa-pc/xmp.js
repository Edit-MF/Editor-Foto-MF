// Grava as estrelas (e a edição Monte Filmes nas fotos escolhidas) no arquivo .xmp ao lado do RAW, que o Lightroom lê
// em Metadados › Ler metadados dos arquivos. O RAW nunca é alterado.
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { luzDoPreset } from './preset.js';

// Edição base Monte Filmes (teste): tirada das entregas do casamento N&F. Natural e quente, pretos suaves, verdes contidos.
export const EDICAO = {
  Version: '16.0', ProcessVersion: '15.4', HasSettings: 'True', AlreadyApplied: 'False',
  Exposure2012: '+0.15', Contrast2012: '+12', Highlights2012: '-35', Shadows2012: '+20', Whites2012: '+12', Blacks2012: '-8',
  Texture: '+5', Clarity2012: '+4', Dehaze: '+3', Vibrance: '+12', Saturation: '-4', IncrementalTemperature: '+6', IncrementalTint: '+2',
  HueAdjustmentOrange: '+3', HueAdjustmentYellow: '-8', HueAdjustmentGreen: '-12', HueAdjustmentBlue: '-5',
  SaturationAdjustmentRed: '-4', SaturationAdjustmentOrange: '-6', SaturationAdjustmentYellow: '-12', SaturationAdjustmentGreen: '-18',
  SaturationAdjustmentAqua: '-10', SaturationAdjustmentBlue: '-12', LuminanceAdjustmentOrange: '+6', LuminanceAdjustmentYellow: '+4',
  LuminanceAdjustmentGreen: '-6', LuminanceAdjustmentBlue: '-8', SplitToningShadowHue: '38', SplitToningShadowSaturation: '10',
  SplitToningHighlightHue: '45', SplitToningHighlightSaturation: '6', SplitToningBalance: '-10', GrainAmount: '8', GrainSize: '20', GrainFrequency: '50',
  PostCropVignetteAmount: '-6', PostCropVignetteMidpoint: '50', PostCropVignetteFeather: '70', ToneCurveName2012: 'Custom',
};
// Preto e branco Monte Filmes (teste)
export const PB = {
  Exposure2012: '+0.10', Contrast2012: '+22', Highlights2012: '-30', Shadows2012: '+12', Whites2012: '+15', Blacks2012: '-10', Clarity2012: '+8',
  ConvertToGrayscale: 'True', GrayMixerOrange: '+15', GrayMixerRed: '+5', GrayMixerYellow: '+5', GrayMixerGreen: '-10', GrayMixerBlue: '-15',
  GrainAmount: '14', GrainSize: '22', GrainFrequency: '50',
};
const CURVA = ['0, 14', '60, 58', '128, 132', '196, 200', '255, 250'];
const MARCA = 'Monte Filmes Editor';
const sinal = (n, casas = 0) => (n >= 0 ? '+' : '') + n.toFixed(casas);

// A edição de uma foto: o estilo (cor ou preto e branco) com os ajustes da equipe (luz em stops, cor de -20 fria a +20 quente)
// Com preset, vão todos os valores dele, mais a luz automática da cena. O branco fica como a câmera gravou (o Lightroom não aceita ajuste relativo em RAW).
export function edicaoPara({ exp = 0, temp = 0, pb = false, preset = null, luzAuto = 0 } = {}) {
  if (preset) {
    const p = { Version: '16.0', ProcessVersion: '15.4', ...preset.crs, HasSettings: 'True', AlreadyApplied: 'False' };
    p.Exposure2012 = sinal(luzDoPreset(preset, luzAuto, Math.max(-2, Math.min(2, Number(exp) || 0))), 2);
    if (Number(temp)) p.IncrementalTemperature = sinal(Math.max(-30, Math.min(30, Math.round(Number(temp)))));
    if (pb && p.ConvertToGrayscale !== 'True') for (const k of Object.keys(PB)) if (/Gray/.test(k)) p[k] = PB[k];
    return p;
  }
  const e = { ...EDICAO, ...(pb ? PB : {}) };
  const luz = Math.max(-2, Math.min(2, Number(exp) || 0)), cor = Math.max(-30, Math.min(30, Math.round(Number(temp) || 0)));
  e.Exposure2012 = sinal(parseFloat(e.Exposure2012) + luz, 2);
  if (!pb) e.IncrementalTemperature = sinal(parseFloat(EDICAO.IncrementalTemperature) + cor);
  return e;
}

export const sidecarDe = (arquivo) => arquivo.slice(0, -path.extname(arquivo).length) + '.xmp';
const seq = (tag, pts) => `
   <crs:${tag}>
    <rdf:Seq>
${pts.map((p) => `     <rdf:li>${p}</rdf:li>`).join('\n')}
    </rdf:Seq>
   </crs:${tag}>`;
const blocos = (preset) => (!preset ? seq('ToneCurvePV2012', CURVA) : [['ToneCurvePV2012', preset.curva], ['ToneCurvePV2012Red', preset.curvaR], ['ToneCurvePV2012Green', preset.curvaG], ['ToneCurvePV2012Blue', preset.curvaB]]
  .filter(([, c]) => c).map(([t, c]) => seq(t, c.map((p) => p.join(', ')))).join('') + (preset.look ? `
   <crs:Look>
    <rdf:Description crs:Name="${preset.look.nome}" crs:Amount="1" crs:UUID="${preset.look.uuid}" crs:Stubbed="true"/>
   </crs:Look>` : ''));
const attrs = (o, pre) => Object.entries(o).map(([k, v]) => `\n   ${pre}:${k}="${v}"`).join('');

export function xmpNovo(estrelas, editar, ajustes) {
  const ed = editar ? edicaoPara(ajustes) : null;
  return `<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="${MARCA}">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:xmp="http://ns.adobe.com/xap/1.0/"${editar ? '\n    xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"' : ''}
   xmp:Rating="${estrelas}"${ajustes?.cor ? `\n   xmp:Label="${ajustes.cor}"` : ''}${ed ? attrs(ed, 'crs') : ''}>${editar ? blocos(ajustes?.preset) : ''}
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
`;
}

// Já existe .xmp (o Lightroom ou a câmera gravou)? Só troca a nota e, se ainda não houver edição, coloca a Monte Filmes.
export function xmpAtualizado(txt, estrelas, editar, ajustes) {
  let s = txt;
  if (/xmp:Rating="[^"]*"/.test(s)) s = s.replace(/xmp:Rating="[^"]*"/, `xmp:Rating="${estrelas}"`);
  else if (/<xmp:Rating>[^<]*<\/xmp:Rating>/.test(s)) s = s.replace(/<xmp:Rating>[^<]*<\/xmp:Rating>/, `<xmp:Rating>${estrelas}</xmp:Rating>`);
  else { const ns = /xmlns:xmp=/.test(s) ? '' : ' xmlns:xmp="http://ns.adobe.com/xap/1.0/"'; s = s.replace(/<rdf:Description\b/, `<rdf:Description${ns} xmp:Rating="${estrelas}"`); }
  if (ajustes?.cor) {
    if (/xmp:Label="[^"]*"/.test(s)) s = s.replace(/xmp:Label="[^"]*"/, `xmp:Label="${ajustes.cor}"`);
    else if (/<xmp:Label>[^<]*<\/xmp:Label>/.test(s)) s = s.replace(/<xmp:Label>[^<]*<\/xmp:Label>/, `<xmp:Label>${ajustes.cor}</xmp:Label>`);
    else s = s.replace(/xmp:Rating="/, `xmp:Label="${ajustes.cor}" xmp:Rating="`);
  }
  const temEdicao = /crs:HasSettings="True"|crs:Exposure2012/.test(s);
  if (editar && !temEdicao) {
    const ns = /xmlns:crs=/.test(s) ? '' : '\n    xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"';
    s = s.replace(/<rdf:Description\b([^>]*?)(\/?)>/, (m, a, fecha) => `<rdf:Description${a}${ns}${attrs(edicaoPara(ajustes), 'crs')}>${blocos(ajustes?.preset)}${fecha ? '\n  </rdf:Description>' : ''}`);
  }
  return { texto: s, editou: editar && !temEdicao };
}

// Grava o .xmp de uma foto. Devolve { editou } (false quando já havia edição feita pela equipe no Lightroom, que é mantida).
// Um .xmp que este programa mesmo gravou (e o Lightroom ainda não mexeu) é refeito com os ajustes novos.
export async function gravar(arquivo, estrelas, editar, ajustes) {
  const sc = sidecarDe(arquivo);
  let atual = null;
  try { atual = await fs.readFile(sc, 'utf8'); } catch {}
  if (atual == null || atual.includes(`x:xmptk="${MARCA}"`)) { await fs.writeFile(sc, xmpNovo(estrelas, editar, ajustes)); return { editou: editar }; }
  const { texto, editou } = xmpAtualizado(atual, estrelas, editar, ajustes);
  if (texto !== atual) {
    await fs.copyFile(sc, sc + '.antes-da-selecao', constants.COPYFILE_EXCL).catch(() => {}); // guarda a versão original uma vez, por segurança
    await fs.writeFile(sc, texto);
  }
  return { editou };
}
