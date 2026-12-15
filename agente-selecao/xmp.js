// Grava as estrelas (e a edição Monte Filmes nas fotos escolhidas) no arquivo .xmp ao lado do RAW, que o Lightroom lê
// em Metadados › Ler metadados dos arquivos. O RAW nunca é alterado.
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';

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
const CURVA = ['0, 14', '60, 58', '128, 132', '196, 200', '255, 250'];

export const sidecarDe = (arquivo) => arquivo.slice(0, -path.extname(arquivo).length) + '.xmp';
const attrs = (o, pre) => Object.entries(o).map(([k, v]) => `\n   ${pre}:${k}="${v}"`).join('');

export function xmpNovo(estrelas, editar) {
  return `<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="Monte Filmes Selecao">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:xmp="http://ns.adobe.com/xap/1.0/"${editar ? '\n    xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"' : ''}
   xmp:Rating="${estrelas}"${editar ? attrs(EDICAO, 'crs') : ''}>${editar ? `
   <crs:ToneCurvePV2012>
    <rdf:Seq>
${CURVA.map((p) => `     <rdf:li>${p}</rdf:li>`).join('\n')}
    </rdf:Seq>
   </crs:ToneCurvePV2012>` : ''}
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
`;
}

// Já existe .xmp (o Lightroom ou a câmera gravou)? Só troca a nota e, se ainda não houver edição, coloca a Monte Filmes.
export function xmpAtualizado(txt, estrelas, editar) {
  let s = txt;
  if (/xmp:Rating="[^"]*"/.test(s)) s = s.replace(/xmp:Rating="[^"]*"/, `xmp:Rating="${estrelas}"`);
  else if (/<xmp:Rating>[^<]*<\/xmp:Rating>/.test(s)) s = s.replace(/<xmp:Rating>[^<]*<\/xmp:Rating>/, `<xmp:Rating>${estrelas}</xmp:Rating>`);
  else { const ns = /xmlns:xmp=/.test(s) ? '' : ' xmlns:xmp="http://ns.adobe.com/xap/1.0/"'; s = s.replace(/<rdf:Description\b/, `<rdf:Description${ns} xmp:Rating="${estrelas}"`); }
  const temEdicao = /crs:HasSettings="True"|crs:Exposure2012/.test(s);
  if (editar && !temEdicao) {
    const ns = /xmlns:crs=/.test(s) ? '' : '\n    xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"';
    s = s.replace(/<rdf:Description\b([^>]*?)(\/?)>/, (m, a, fecha) => `<rdf:Description${a}${ns}${attrs(EDICAO, 'crs')}>${`
   <crs:ToneCurvePV2012>
    <rdf:Seq>
${CURVA.map((p) => `     <rdf:li>${p}</rdf:li>`).join('\n')}
    </rdf:Seq>
   </crs:ToneCurvePV2012>`}${fecha ? '\n  </rdf:Description>' : ''}`);
  }
  return { texto: s, editou: editar && !temEdicao };
}

// Grava o .xmp de uma foto. Devolve { editou } (false quando já havia edição feita pela equipe, que é mantida)
export async function gravar(arquivo, estrelas, editar) {
  const sc = sidecarDe(arquivo);
  let atual = null;
  try { atual = await fs.readFile(sc, 'utf8'); } catch {}
  if (atual == null) { await fs.writeFile(sc, xmpNovo(estrelas, editar)); return { editou: editar }; }
  const { texto, editou } = xmpAtualizado(atual, estrelas, editar);
  if (texto !== atual) {
    await fs.copyFile(sc, sc + '.antes-da-selecao', constants.COPYFILE_EXCL).catch(() => {}); // guarda a versão original uma vez, por segurança
    await fs.writeFile(sc, texto);
  }
  return { editou };
}
