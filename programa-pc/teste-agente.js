// Teste do programa de seleção com fotos de mentira (geradas aqui). Rode: npm run teste
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { listarFotos, medir, darEstrelas, maiorPrevia } from './analise.js';
import { gravar, xmpAtualizado, xmpNovo, sidecarDe } from './xmp.js';
import { segundosDe, atraso, prepararCameras, sincronizar } from './sincronizar.js';

let falhas = 0;
const ok = (c, m) => { console.log(`${c ? '✓' : '✗ FALHOU'}  ${m}`); if (!c) falhas++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-sel-'));

// Uma "cena" com detalhes (listras e círculos), nítida ou desfocada, com mais ou menos luz
const cena = async (semente, { blur = 0, luz = 1 } = {}) => {
  const W = 1200, H = 800, px = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = ((Math.sin((x + semente * 37) / 9) + Math.cos((y * (1 + semente % 3)) / 13)) * 60 + 128 + ((x * y + semente * 101) % 23)) * luz;
    const i = (y * W + x) * 3; px[i] = Math.max(0, Math.min(255, v + 20)); px[i + 1] = Math.max(0, Math.min(255, v)); px[i + 2] = Math.max(0, Math.min(255, v - 25));
  }
  let s = sharp(px, { raw: { width: W, height: H, channels: 3 } });
  if (blur) s = s.blur(blur);
  return s.jpeg({ quality: 90 }).toBuffer();
};
// RAW de mentira: lixo + miniatura pequena + prévia grande (como as câmeras fazem)
const rawFalso = async (jpg) => Buffer.concat([Buffer.from('FAKERAW\0'), Buffer.alloc(5000, 7), await sharp(jpg).resize(160).jpeg().toBuffer(), Buffer.alloc(3000, 1), jpg, Buffer.alloc(2000, 3)]);

const fotos = [
  ['IMG_001.CR3', await cena(1)], ['IMG_002.CR3', await cena(1, { blur: 0.35 })], ['IMG_003.CR3', await cena(1, { blur: 2 })], // rajada de 3
  ['IMG_004.CR3', await cena(5)], ['IMG_005.CR3', await cena(9, { blur: 12 })], // tremida
  ['IMG_006.CR3', await cena(13, { luz: 0.12 })], // muito escura
  ['IMG_007.CR3', await cena(17)], ['IMG_008.CR3', await cena(21)], ['IMG_009.JPG', await cena(25)],
];
for (const [n, j] of fotos) fs.writeFileSync(path.join(tmp, n), n.endsWith('.JPG') ? j : await rawFalso(j));
fs.writeFileSync(path.join(tmp, 'IMG_007.JPG'), fotos[6][1]); // RAW+JPG: fica só o RAW
fs.writeFileSync(path.join(tmp, 'leia.txt'), 'não é foto');

const lista = await listarFotos(tmp);
ok(lista.length === 9 && !lista.some((p) => p.endsWith('IMG_007.JPG')) && !lista.some((p) => p.endsWith('.txt')), 'Lista só as fotos e prefere o RAW quando há RAW+JPG');
const prev = maiorPrevia(fs.readFileSync(path.join(tmp, 'IMG_001.CR3')));
ok(prev && prev.length === fotos[0][1].length, 'Acha a prévia grande dentro do RAW (não a miniatura)');

const medidas = [];
for (const [k, p] of lista.entries()) medidas.push({ nome: path.basename(p), caminho: p, ordemNome: k, ...(await medir(p)) });
const m = Object.fromEntries(medidas.map((x) => [x.nome, x]));
ok(m['IMG_001.CR3'].nitidez > m['IMG_005.CR3'].nitidez * 5, 'Foto tremida tem nitidez bem menor');
ok(m['IMG_006.CR3'].luz < 28, 'Foto escura é medida como escura');
ok(Buffer.from(m['IMG_001.CR3'].miniatura, 'base64')[0] === 0xff && m['IMG_001.CR3'].w === 480, 'Gera miniatura JPEG de 480 px');
ok(['depois', 'depois_pb'].every((k) => Buffer.from(m['IMG_001.CR3'][k], 'base64')[0] === 0xff) && m['IMG_001.CR3'].depois !== m['IMG_001.CR3'].miniatura, 'Gera o depois (estilo Monte Filmes e P&B) para comparar');
// as três primeiras foram "tiradas juntas"
const t0 = Date.UTC(2026, 11, 12, 18);
medidas.forEach((x, i) => { x.quando = t0 + (i < 3 ? i * 400 : 60000 * i); });
darEstrelas(medidas);
ok(m['IMG_001.CR3'].estrelas >= 3 && m['IMG_001.CR3'].grupo_n === 3 && /Melhor do grupo/.test(m['IMG_001.CR3'].motivo), 'Na rajada, a mais nítida fica como a melhor do grupo');
ok(medidas.filter((x) => x.estrelas === 5).length >= 1, 'Pelo menos uma foto ganha 5 estrelas');
ok(m['IMG_002.CR3'].estrelas === 1 && m['IMG_003.CR3'].estrelas === 1 && /Repetida de IMG_001/.test(m['IMG_003.CR3'].motivo), 'As repetidas ficam com 1 estrela, sem apagar');
ok(m['IMG_005.CR3'].estrelas === 1 && /foco/.test(m['IMG_005.CR3'].motivo), 'Tremida fica com 1 estrela');
ok(m['IMG_006.CR3'].estrelas === 1 && /escura/i.test(m['IMG_006.CR3'].motivo), 'Escura demais fica com 1 estrela');
ok(medidas.every((x) => [1, 3, 5].includes(x.estrelas)), 'Toda foto recebe 5, 3 ou 1 estrela');

// .xmp para o Lightroom
const raw1 = path.join(tmp, 'IMG_001.CR3'), antes = fs.readFileSync(raw1);
await gravar(raw1, 5, true);
const x1 = fs.readFileSync(sidecarDe(raw1), 'utf8');
ok(/xmp:Rating="5"/.test(x1) && /crs:Exposure2012="\+0.15"/.test(x1) && /<rdf:li>0, 14<\/rdf:li>/.test(x1), 'Grava estrelas e a edição Monte Filmes no .xmp');
ok(fs.readFileSync(raw1).equals(antes), 'O arquivo RAW não é alterado');
await gravar(raw1, 3, true);
ok(/xmp:Rating="3"/.test(fs.readFileSync(sidecarDe(raw1), 'utf8')) && (fs.readFileSync(sidecarDe(raw1), 'utf8').match(/crs:Exposure2012/g) || []).length === 1, 'Gravar de novo só troca as estrelas (não duplica a edição)');
await gravar(raw1, 5, true, { exp: -0.3, temp: 8 });
const xa = fs.readFileSync(sidecarDe(raw1), 'utf8');
ok(/crs:Exposure2012="-0.15"/.test(xa) && /crs:IncrementalTemperature="\+14"/.test(xa) && !/ConvertToGrayscale/.test(xa), 'Grava os ajustes de luz e cor da foto no .xmp');
await gravar(raw1, 5, true, { pb: true });
ok(/crs:ConvertToGrayscale="True"/.test(fs.readFileSync(sidecarDe(raw1), 'utf8')), 'Foto em preto e branco vai com o P&B Monte Filmes');
const daEquipe = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" crs:HasSettings="True" crs:Exposure2012="-0.50"/></rdf:RDF></x:xmpmeta>';
const r2 = xmpAtualizado(daEquipe, 5, true);
ok(/xmp:Rating="5"/.test(r2.texto) && /crs:Exposure2012="-0.50"/.test(r2.texto) && !r2.editou && /xmlns:xmp=/.test(r2.texto), 'Se a equipe já editou no Lightroom, mantém a edição e só põe as estrelas');
const r3 = xmpAtualizado('<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Rating="2"/></rdf:RDF></x:xmpmeta>', 5, true);
ok(/xmp:Rating="5"/.test(r3.texto) && /crs:Exposure2012/.test(r3.texto) && /<\/rdf:Description>/.test(r3.texto) && r3.editou, 'Em .xmp sem edição, acrescenta a edição e fecha a tag certinho');

fs.rmSync(tmp, { recursive: true, force: true });
// Horário das câmeras
ok(segundosDe('15:42:10') === 56530 && segundosDe('9h05') === 32700 && segundosDe('25:00') === null, 'Lê a hora do relógio (15:42:10, 9h05)');
const T = (h, m, s2 = 0) => new Date(2026, 11, 19, h, m, s2).getTime();
ok(atraso(T(15, 40, 0), '15:42:10') === 130000 && atraso(T(0, 5), '23:55') === -600000, 'Calcula o atraso da câmera, inclusive perto da meia-noite');
{
  const arq = ['D:/C/DAN a73/_A1.ARW', 'D:/C/DAN a73/_A2.ARW', 'D:/C/JU r6/IMG_1.CR3', 'D:/C/JU r6/IMG_2.CR3', 'D:/C/DAN parte 2/_A9.ARW'];
  const q0 = { 'D:/C/DAN a73/_A1.ARW': T(15, 0), 'D:/C/DAN a73/_A2.ARW': T(16, 0), 'D:/C/JU r6/IMG_1.CR3': T(14, 10), 'D:/C/JU r6/IMG_2.CR3': T(15, 30), 'D:/C/DAN parte 2/_A9.ARW': T(17, 0) };
  const cams = await prepararCameras([
    { nome: 'Dan', relogio: '_A1.ARW', hora: '15:00:00', pastas: 'DAN parte 2' },
    { nome: 'Ju', relogio: 'img_1.cr3', hora: '15:10' },
    { nome: 'Drone', relogio: 'NAO_EXISTE.JPG', hora: '10:00' },
  ], arq, async (a) => q0[a]);
  const fts = arq.map((a) => ({ caminho: a, quando: q0[a] }));
  const r = sincronizar(fts, cams);
  const por = Object.fromEntries(fts.map((f) => [path.basename(f.caminho), f]));
  ok(por['IMG_2.CR3'].quando === T(16, 30) && por['_A2.ARW'].quando === T(16, 0) && por['_A9.ARW'].camera === 'Dan', 'Acerta o horário de cada câmera pela foto do relógio (e nas pastas extras)');
  ok(/Drone: não achei a foto do relógio/.test(r.join()) && /Ju: 2 fotos, adiantei 1 h/.test(r.join()), 'Avisa a câmera sem foto do relógio e quanto ajustou');
}

{
  const { perfil } = await import('./revelar.js');
  const { medirInclinacao } = await import('./revelar.js');
  ok(/\[Rotation\]\nDegree=-2\.0/.test(perfil({ giro: -2 })) && /AutoFill=true/.test(perfil({ giro: -2 })), 'Foto torta: o perfil gira e preenche as bordas');
  ok(!/\[Rotation\]/.test(perfil({ giro: 0.1 })), 'Foto reta fica sem giro');
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000"><rect width="1600" height="1000" fill="#889"/><rect y="500" width="1600" height="500" fill="#343"/><rect x="200" y="100" width="60" height="500" fill="#eee"/><rect x="1100" y="150" width="80" height="450" fill="#222"/></svg>';
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-niv-'));
  await sharp(Buffer.from(svg)).rotate(2, { background: '#889' }).jpeg().toFile(path.join(d, 'torta.jpg'));
  await sharp(Buffer.from(svg)).jpeg().toFile(path.join(d, 'reta.jpg'));
  const g = await medirInclinacao(path.join(d, 'torta.jpg'));
  ok(g < -1.5 && g > -2.8 && (await medirInclinacao(path.join(d, 'reta.jpg'))) === 0, 'Acha o horizonte torto (2°) e não mexe na foto reta');
}

{
  const n = xmpNovo(5, false, { cor: 'Green' });
  const u = xmpAtualizado('<x:xmpmeta><rdf:RDF><rdf:Description xmp:Rating="1" xmp:Label="Red"></rdf:Description></rdf:RDF></x:xmpmeta>', 3, false, { cor: 'Purple' }).texto;
  ok(/xmp:Label="Green"/.test(n) && /xmp:Label="Purple"/.test(u) && !/Red/.test(u), 'A cor vai para o .xmp (etiqueta do Lightroom)');
}

console.log(falhas ? `\n${falhas} teste(s) falharam` : '\nTodos os testes do programa passaram ✔');
process.exit(falhas ? 1 : 0);
