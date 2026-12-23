// Teste do Editor inteiro numa pasta, sem precisar do site:
//   node testar-pasta.js "D:\pasta\das\fotos" --iniciais "L&P" [--etapa previa|completa] [--estilo cor|pb] [--preset "C:\...\preset.xmp"] [--rawtherapee "C:\...\rawtherapee-cli.exe"]
// 1. Seleção: dá 5, 3 ou 1 estrela (as fotos não são alteradas).
// 2. Edição: revela as 5 estrelas no estilo Monte Filmes com o RawTherapee e grava os JPG em <pasta>\Entrega\Prévia (N&F1.jpg…).
// 3. Relatório: <pasta>\Entrega\relatorio.html com as estrelas e o antes e depois de cada foto.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { listarFotos, medir, darEstrelas } from './analise.js';
import { separarCenas } from './cenas.js';
import { lerPreset } from './preset.js';
import { acharRawTherapee, revelarLista, pastaSaida, LADO } from './revelar.js';

const args = process.argv.slice(2);
const opc = (nome, padrao) => { const i = args.indexOf('--' + nome); return i >= 0 && args[i + 1] ? args[i + 1] : padrao; };
const pasta = args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
if (!pasta) { console.log('Use: node testar-pasta.js "<pasta das fotos>" --iniciais "N&F"'); process.exit(1); }
const iniciais = opc('iniciais', 'MF'), etapa = opc('etapa', 'previa'), pb = opc('estilo', 'cor') === 'pb';
const preset = opc('preset') ? lerPreset(await fs.readFile(opc('preset'), 'utf8'), path.basename(opc('preset'))) : null;
const cli = acharRawTherapee(opc('rawtherapee', process.env.RAWTHERAPEE));
if (!cli) { console.log('⚠ Não achei o RawTherapee. Instale em https://rawtherapee.com/downloads ou use --rawtherapee "<caminho do rawtherapee-cli.exe>".'); process.exit(1); }
const n = Math.max(1, os.cpus().length - 1);
const t0 = Date.now(), seg = () => ((Date.now() - t0) / 1000).toFixed(0) + ' s';

console.log(`\n⭐ Teste do Editor de foto Monte Filmes\nPasta: ${pasta}\nRawTherapee: ${cli}\n`);
const arquivos = await listarFotos(pasta);
console.log(`1/3 Seleção: ${arquivos.length} fotos`);
const fotos = arquivos.map((a, k) => ({ nome: path.relative(pasta, a), caminho: a, ordemNome: k }));
let i = 0, feitas = 0;
await Promise.all(Array.from({ length: n }, async () => {
  while (i < fotos.length) { const f = fotos[i++]; try { Object.assign(f, await medir(f.caminho)); } catch (e) { f.erro = e.message; } if (++feitas % 10 === 0) console.log(`   ${feitas}/${fotos.length} (${seg()})`); }
}));
darEstrelas(fotos);
console.log(`   ${separarCenas(fotos)} cena(s) de luz`);
const conta = (e) => fotos.filter((f) => f.estrelas === e).length;
console.log(`   ${conta(5)} com 5 estrelas, ${conta(3)} com 3, ${conta(1)} com 1 (${seg()})`);

const escolhidas = fotos.filter((f) => f.estrelas === 5).sort((a, b) => a.ordem - b.ordem);
const saida = pastaSaida(pasta, etapa);
console.log(`2/3 Edição: revelando ${escolhidas.length} fotos em ${saida} (${LADO[etapa === 'completa' ? 'completa' : 'previa']} px)`);
const tRev = Date.now();
const { feitos, erros } = await revelarLista(cli, escolhidas.map((f) => ({ arquivo: f.caminho, nome: f.nome, pb, preset, luzAuto: f.luz_auto, cena: f.branco })), {
  iniciais, etapa, saida, simultaneas: Math.max(1, Math.min(3, Math.floor(os.cpus().length / 4))), aoAvancar: (k, t) => console.log(`   ${k}/${t} (${seg()})`),
});
const porFoto = ((Date.now() - tRev) / 1000 / Math.max(1, escolhidas.length)).toFixed(1);
for (const e of erros) console.log(`   ⚠ ${e.nome}: ${e.erro}`);

console.log('3/3 Relatório');
const jpgDe = new Map(feitos.map((f) => [f.nome, f.jpg]));
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const cards = [];
for (const f of [...fotos].sort((a, b) => a.ordem - b.ordem)) {
  const jpg = jpgDe.get(f.nome);
  let depois = '';
  if (jpg) depois = (await sharp(jpg).resize(480, 480, { fit: 'inside' }).jpeg({ quality: 74 }).toBuffer()).toString('base64');
  const info = jpg ? await sharp(jpg).metadata() : null;
  cards.push(`<figure class="e${f.estrelas}"><div class="par">`
    + (f.miniatura ? `<div><img src="data:image/jpeg;base64,${f.miniatura}" alt=""><span>Antes</span></div>` : '<div class="vazio">sem prévia</div>')
    + (depois ? `<div><img src="data:image/jpeg;base64,${depois}" alt=""><span>Depois</span></div>` : '')
    + `</div><figcaption><b>${'★'.repeat(f.estrelas)}${'☆'.repeat(5 - f.estrelas)}</b> ${esc(f.nome)}${jpg ? ` → <b>${esc(path.basename(jpg))}</b> (${info.width}×${info.height})` : ''}<br><small>${esc(f.motivo || f.erro || '')}</small></figcaption></figure>`);
}
const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Teste do Editor · ${esc(path.basename(pasta))}</title>
<style>body{margin:0;background:#111;color:#eee;font:15px/1.4 Montserrat,system-ui,sans-serif;padding:24px}h1{font:600 26px Lora,Georgia,serif;color:#d8b46a;margin:0 0 6px}
.res{color:#bbb;margin-bottom:20px}.grade{display:grid;grid-template-columns:repeat(auto-fill,minmax(420px,1fr));gap:18px}figure{margin:0;background:#1b1b1b;border-radius:12px;padding:10px}
figure.e5{outline:2px solid #d8b46a}.par{display:flex;gap:6px}.par div{flex:1;position:relative}.par img{width:100%;border-radius:6px;display:block}
.par span{position:absolute;left:6px;top:6px;background:#000a;padding:2px 8px;border-radius:10px;font-size:12px}figcaption{margin-top:8px;font-size:13px;word-break:break-all}figcaption b{color:#d8b46a}small{color:#999}</style></head><body>
<h1>Teste do Editor · ${esc(path.basename(pasta))}</h1>
<div class="res">${fotos.length} fotos · <b>${conta(5)}</b> com 5 estrelas · ${conta(3)} com 3 · ${conta(1)} com 1 · ${feitos.length} JPG da Prévia gerados (${porFoto} s por foto)${erros.length ? ` · ${erros.length} com erro` : ''} · tempo total ${seg()}</div>
<div class="grade">${cards.join('\n')}</div></body></html>`;
await fs.mkdir(path.dirname(saida), { recursive: true });
const rel = path.join(path.dirname(saida), 'relatorio.html');
await fs.writeFile(rel, html);
await fs.writeFile(path.join(path.dirname(saida), 'resumo.json'), JSON.stringify({ pasta, total: fotos.length, estrelas5: conta(5), estrelas3: conta(3), estrelas1: conta(1), gerados: feitos.map((f) => ({ raw: f.nome, jpg: path.basename(f.jpg) })), erros, segundosPorFoto: Number(porFoto), tempoTotal: seg(),
  fotos: fotos.map((f) => ({ nome: f.nome, estrelas: f.estrelas, motivo: f.motivo || f.erro || '' })) }, null, 2));
console.log(`\n✅ Pronto em ${seg()}. Relatório: ${rel}\n`);
