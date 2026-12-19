// Programa do Editor de foto Monte Filmes (roda no computador onde está o HD).
// Fica conversando com o site do Editor: quando a equipe cria um lote, lê a pasta, dá as estrelas e manda as miniaturas;
// quando a equipe aprova, grava as estrelas e a edição nos arquivos .xmp para o Lightroom. Nunca apaga nem move fotos.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { listarFotos, medir, darEstrelas, RAW } from './analise.js';
import { gravar } from './xmp.js';
import { acharRawTherapee, revelarLista, pastaSaida } from './revelar.js';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const lerConfig = () => {
  const f = path.join(aqui, 'config.txt');
  if (!fs.existsSync(f)) { console.log('\n⚠ Falta o arquivo config.txt. Copie config.txt.exemplo, renomeie para config.txt e cole a chave do site.\n'); process.exit(1); }
  const c = Object.fromEntries(fs.readFileSync(f, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')).trim().toUpperCase(), l.slice(l.indexOf('=') + 1).trim()]));
  return { portal: (c.PORTAL || '').replace(/\/+$/, ''), chave: c.CHAVE || '', simultaneas: Math.max(1, Math.min(8, Number(c.SIMULTANEAS) || Math.max(1, os.cpus().length - 1))), rawtherapee: c.RAWTHERAPEE || '' };
};
const CFG = lerConfig();
const hora = () => new Date().toLocaleTimeString('pt-BR');
const log = (...a) => console.log(`[${hora()}]`, ...a);

async function api(caminho, corpo) {
  const r = await fetch(CFG.portal + '/api/editor' + caminho, {
    method: corpo ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + CFG.chave, 'content-type': 'application/json' }, body: corpo ? JSON.stringify(corpo) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.erro || `o site respondeu ${r.status}`);
  return j;
}

// Roda `fn` em várias fotos ao mesmo tempo (uma por núcleo do processador)
async function emParalelo(itens, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < itens.length) { const k = i++; await fn(itens[k], k); } }));
}

async function analisar(lote) {
  log(`📂 ${lote.nome}: lendo ${lote.pasta}`);
  if (!fs.existsSync(lote.pasta)) return api(`/lotes/${lote.id}/progresso`, { status: 'erro', msg: `Não encontrei a pasta ${lote.pasta} neste computador. Confira o endereço e crie o lote de novo.` });
  const arquivos = await listarFotos(lote.pasta);
  if (!arquivos.length) return api(`/lotes/${lote.id}/progresso`, { status: 'erro', msg: 'A pasta não tem fotos RAW nem JPG.' });
  await api(`/lotes/${lote.id}/progresso`, { status: 'analisando', total: arquivos.length, analisadas: 0, msg: '' });
  const fotos = arquivos.map((a, k) => ({ nome: path.relative(lote.pasta, a).replace(/[\\/]/g, '›'), caminho: a, ordemNome: k }));
  let feitas = 0, ultimo = 0;
  await emParalelo(fotos, CFG.simultaneas, async (f) => {
    try { Object.assign(f, await medir(f.caminho)); } catch (e) { f.erro = String(e.message || e); }
    feitas++;
    if (Date.now() - ultimo > 4000 || feitas === fotos.length) { ultimo = Date.now(); await api(`/lotes/${lote.id}/progresso`, { status: 'analisando', total: fotos.length, analisadas: feitas }).catch(() => {}); log(`   ${feitas}/${fotos.length}`); }
  });
  darEstrelas(fotos);
  for (let i = 0; i < fotos.length; i += 30) {
    await api(`/lotes/${lote.id}/fotos`, { fotos: fotos.slice(i, i + 30).map((f) => ({ arquivo: f.nome, ordem: f.ordem, estrelas: f.estrelas, motivo: f.motivo, grupo: f.grupo, grupo_n: f.grupo_n,
      nitidez: f.nitidez != null ? Math.round(f.nitidez) : null, luz: f.luz != null ? Math.round(f.luz) : null, tirada_em: f.quando ? new Date(f.quando).toISOString() : null, w: f.w, h: f.h, miniatura: f.miniatura, depois: f.depois, depois_pb: f.depois_pb })) });
  }
  const c = (n) => fotos.filter((f) => f.estrelas === n).length;
  await api(`/lotes/${lote.id}/progresso`, { status: 'selecao', total: fotos.length, analisadas: fotos.length, msg: '' });
  log(`✅ ${lote.nome}: ${c(5)} com 5 estrelas, ${c(3)} com 3, ${c(1)} com 1. Esperando a aprovação no site.`);
}

async function gravarLote(lote) {
  log(`✍️ ${lote.nome}: gravando estrelas${lote.etapa ? ` (${lote.etapa})` : ''}`);
  if (!fs.existsSync(lote.pasta)) return api(`/lotes/${lote.id}/progresso`, { status: 'erro', msg: `Não encontrei a pasta ${lote.pasta} neste computador.` });
  const porNome = new Map((await listarFotos(lote.pasta)).map((a) => [path.relative(lote.pasta, a).replace(/[\\/]/g, '›'), a]));
  let estrelas = 0, editadas = 0, jpg = 0, faltam = 0;
  const revelar = [];
  for (const f of [...lote.fotos].sort((a, b) => (a.ordem ?? 0) - (b.ordem ?? 0))) {
    const arq = porNome.get(f.arquivo);
    if (!arq) { faltam++; continue; }
    if (!RAW.has(path.extname(arq).toLowerCase())) { jpg++; continue; }
    const editar = f.estrelas === 5 || (lote.incluir3 && f.estrelas === 3);
    if (editar) revelar.push({ arquivo: arq, exp: f.exp, temp: f.temp, pb: f.pb != null ? !!f.pb : lote.estilo === 'pb' });
    const r = await gravar(arq, f.estrelas, editar, { exp: f.exp, temp: f.temp, pb: f.pb != null ? !!f.pb : lote.estilo === 'pb' });
    estrelas++; if (r.editou) editadas++;
  }
  const pre = lote.iniciais || 'MF', previa = lote.etapa !== 'completa';
  // Revela os JPG finais sozinho com o RawTherapee, se estiver instalado
  const cli = acharRawTherapee(CFG.rawtherapee);
  if (cli && revelar.length) {
    const etapa = previa ? 'previa' : 'completa', saida = pastaSaida(lote.pasta, etapa);
    log(`🎞 ${lote.nome}: revelando ${revelar.length} fotos em ${saida}`);
    const { feitos, erros } = await revelarLista(cli, revelar, { iniciais: pre, etapa, saida, simultaneas: Math.max(1, Math.min(3, Math.floor(os.cpus().length / 4))),
      aoAvancar: (k, t) => api(`/lotes/${lote.id}/progresso`, { status: 'gravando', total: t, analisadas: k, msg: `Revelando os JPG: ${k} de ${t}` }).catch(() => {}) });
    const msg = `${feitos.length} JPG prontos na pasta ${saida}, com nomes ${pre}${previa ? '' : '-'}1, ${pre}${previa ? '' : '-'}2… e estilo Monte Filmes.` + (erros.length ? ` · ${erros.length} foto(s) não revelaram: ${erros.slice(0, 3).map((e) => path.basename(e.arquivo)).join(', ')}.` : '') + ` Estrelas também gravadas em ${estrelas} fotos para o Lightroom.`;
    await api(`/lotes/${lote.id}/progresso`, { status: 'pronto', msg });
    return log(`✅ ${lote.nome}: ${msg}`);
  }
  const msg = `Estrelas gravadas em ${estrelas} fotos e edição Monte Filmes em ${editadas}. No Lightroom: selecione as fotos da pasta e use Metadados › Ler metadados dos arquivos. `
    + `Ao exportar ${previa ? 'a prévia (filtro 5 estrelas), salve na pasta "Prévia" com nomes ' + pre + '1, ' + pre + '2…' : 'a entrega completa, salve na pasta "Fotos" com nomes ' + pre + '-1, ' + pre + '-2…'}`
    + (jpg ? ` · ${jpg} foto(s) JPG não recebem estrelas automáticas.` : '') + (faltam ? ` · ${faltam} foto(s) não estavam mais na pasta.` : '');
  await api(`/lotes/${lote.id}/progresso`, { status: 'pronto', msg });
  log(`✅ ${lote.nome}: ${msg}`);
}

let ocupado = false;
async function ciclo() {
  if (ocupado) return; ocupado = true;
  try {
    const { analisar: a = [], gravar: g = [] } = await api('/trabalho');
    for (const l of g) await gravarLote(l).catch((e) => api(`/lotes/${l.id}/progresso`, { status: 'erro', msg: 'Erro ao gravar: ' + e.message }).catch(() => {}));
    for (const l of a) await analisar(l).catch((e) => api(`/lotes/${l.id}/progresso`, { status: 'erro', msg: 'Erro na análise: ' + e.message }).catch(() => {}));
  } catch (e) { log('⚠', e.message); } finally { ocupado = false; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!/^https?:\/\//.test(CFG.portal)) { console.log('\n⚠ Coloque o endereço do site do Editor no config.txt (linha PORTAL=...).\n'); process.exit(1); }
  if (!CFG.chave) { console.log('\n⚠ Cole a chave do site no config.txt (linha CHAVE=...).\n'); process.exit(1); }
  console.log(`\n⭐ Editor de foto Monte Filmes\nSite: ${CFG.portal}\nDeixe esta janela aberta. Para fechar, feche a janela.\n`);
  await ciclo();
  setInterval(ciclo, 15000);
}
