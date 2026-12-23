// Programa do Editor de foto Monte Filmes (roda no computador onde está o HD).
// Fica conversando com o site do Editor: quando a equipe cria um lote, lê a pasta, dá as estrelas e manda as miniaturas;
// quando a equipe aprova, grava as estrelas e a edição nos arquivos .xmp para o Lightroom. Nunca apaga nem move fotos.
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { listarFotos, medir, darEstrelas, RAW } from './analise.js';
import { gravar } from './xmp.js';
import sharp from 'sharp';
import { acharRawTherapee, revelarLista, revelar as revelarUma, automatico, LADO, pastaSaida, nomeFinal } from './revelar.js';
import { separarCenas } from './cenas.js';
import { limparPreset } from './preset.js';
import { prepararCameras, sincronizar } from './sincronizar.js';
import * as drive from './drive.js';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const lerConfig = () => {
  const f = path.join(aqui, 'config.txt');
  if (!fs.existsSync(f)) { console.log('\n⚠ Falta o arquivo config.txt. Copie config.txt.exemplo, renomeie para config.txt e cole a chave do site.\n'); process.exit(1); }
  const c = Object.fromEntries(fs.readFileSync(f, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')).trim().toUpperCase(), l.slice(l.indexOf('=') + 1).trim()]));
  return { portal: (c.PORTAL || '').replace(/\/+$/, ''), chave: c.CHAVE || '', simultaneas: Math.max(1, Math.min(8, Number(c.SIMULTANEAS) || Math.max(1, os.cpus().length - 1))), rawtherapee: c.RAWTHERAPEE || '', saida: c.SAIDA || '', trocar: (c.TROCAR || '').split('=>').map((x) => x.trim()), xmp: !/^(n|nao|não|0|false)$/i.test(c.XMP || 'sim') };
};
const CFG = lerConfig();
// Onde ficam os JPG: na pasta SAIDA do config.txt (ex.: D:\CLAUDE - EDITOR\ENTREGAS\19.12.2026_Luiza e Pedro\Prévia),
// ou, sem SAIDA, numa pasta Entrega dentro da pasta das fotos. Com SAIDA, nada é escrito na pasta das fotos originais.
const saidaDo = (lote, etapa) => (CFG.saida ? pastaSaida(path.join(CFG.saida, lote.pasta_drive || String(lote.nome || lote.id)), etapa) : pastaSaida(lote.pasta, etapa));
const hora = () => new Date().toLocaleTimeString('pt-BR');
const log = (...a) => console.log(`[${hora()}]`, ...a);

// Fala com o site por https (o fetch do Node desiste em 10 s e antivírus que inspeciona HTTPS, como o Avast, demora mais que isso).
// Espera até 60 s para conectar e tenta 3 vezes se a rede falhar.
function pedir(url, metodo, headers, corpo) {
  return new Promise((ok, falha) => {
    const req = https.request(url, { method: metodo, headers, timeout: 60_000 }, (res) => {
      const partes = [];
      res.on('data', (d) => partes.push(d));
      res.on('end', () => ok({ status: res.statusCode, texto: Buffer.concat(partes).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error('o site demorou demais para responder')));
    req.on('error', falha);
    if (corpo) req.write(corpo);
    req.end();
  });
}
async function api(caminho, corpo) {
  const dados = corpo ? JSON.stringify(corpo) : undefined;
  const headers = { authorization: 'Bearer ' + CFG.chave, 'content-type': 'application/json', ...(dados ? { 'content-length': Buffer.byteLength(dados) } : {}) };
  let ultimo;
  for (let t = 0; t < 3; t++) {
    try {
      const r = await pedir(CFG.portal + '/api/editor' + caminho, corpo ? 'POST' : 'GET', headers, dados);
      let j = {}; try { j = JSON.parse(r.texto); } catch {}
      if (r.status < 200 || r.status >= 300) throw Object.assign(new Error(j.erro || `o site respondeu ${r.status}`), { definitivo: true });
      return j;
    } catch (e) { if (e.definitivo) throw e; ultimo = e; await new Promise((f) => setTimeout(f, 2000 * (t + 1))); }
  }
  throw new Error('não consegui falar com o site: ' + (ultimo?.message || ultimo));
}

// Roda `fn` em várias fotos ao mesmo tempo (uma por núcleo do processador)
async function emParalelo(itens, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < itens.length) { const k = i++; await fn(itens[k], k); } }));
}

// Todas as pastas do lote: a pasta principal e as outras que o briefing pede para explorar (com todas as subpastas).
// Cada foto ganha um nome único: o caminho a partir da pasta principal, ou "pasta›…" para as pastas de fora.
const pastasDo = (lote) => [lote.pasta, ...(lote.pastas || [])].map((p) => String(p || '').trim()).filter(Boolean)
  .filter((p, i, a) => a.findIndex((q) => path.resolve(q).toLowerCase() === path.resolve(p).toLowerCase()) === i);
async function listarTudo(lote) {
  const vistos = new Set(), out = [], faltam = [];
  for (const raiz of pastasDo(lote)) {
    if (!fs.existsSync(raiz)) { faltam.push(raiz); continue; }
    for (const a of await listarFotos(raiz)) {
      const k = path.resolve(a).toLowerCase(); if (vistos.has(k)) continue; vistos.add(k);
      const rel = path.relative(lote.pasta, a);
      const nome = (rel.startsWith('..') || path.isAbsolute(rel) ? path.basename(raiz) + path.sep + path.relative(raiz, a) : rel).replace(/[\\/]/g, '›');
      out.push({ caminho: a, nome });
    }
  }
  return { fotos: out, faltam };
}

async function analisar(lote) {
  log(`📂 ${lote.nome}: lendo ${pastasDo(lote).join(' + ')} (todas as subpastas)`);
  if (!fs.existsSync(lote.pasta)) return api(`/lotes/${lote.id}/progresso`, { status: 'erro', msg: `Não encontrei a pasta ${lote.pasta} neste computador. Confira o endereço nos Detalhes do evento.` });
  const lista = await listarTudo(lote), arquivos = lista.fotos.map((x) => x.caminho);
  if (!arquivos.length) return api(`/lotes/${lote.id}/progresso`, { status: 'erro', msg: 'As pastas não têm fotos RAW nem JPG.' });
  await api(`/lotes/${lote.id}/progresso`, { status: 'analisando', total: arquivos.length, analisadas: 0, msg: '' });
  const fotos = lista.fotos.map((x, k) => ({ nome: x.nome, caminho: x.caminho, ordemNome: k }));
  let feitas = 0, ultimo = 0;
  await emParalelo(fotos, CFG.simultaneas, async (f) => {
    try { Object.assign(f, await medir(f.caminho)); } catch (e) { f.erro = String(e.message || e); }
    feitas++;
    if (Date.now() - ultimo > 4000 || feitas === fotos.length) { ultimo = Date.now(); await api(`/lotes/${lote.id}/progresso`, { status: 'analisando', total: fotos.length, analisadas: feitas }).catch(() => {}); log(`   ${feitas}/${fotos.length}`); }
  });
  // várias câmeras: acerta o horário de cada uma pela foto do relógio, para a ordem do dia ficar certa
  let sinc = '';
  if (lote.cameras?.length) {
    const porCaminho = new Map(fotos.map((f) => [f.caminho, f.quando]));
    const cams = await prepararCameras(lote.cameras, arquivos, async (a) => porCaminho.get(a) ?? null);
    const r = sincronizar(fotos, cams);
    sinc = 'Horário das câmeras: ' + r.join(' · ') + '.';
    log(`🕒 ${lote.nome}: ${r.join(' · ')}`);
  }
  // cada câmera (ou, sem câmera informada, cada pasta) vira uma página de seleção no site
  for (const f of fotos) if (!f.camera) { const partes = f.nome.split('›'); f.camera = partes.length > 1 ? partes[partes.length - 2] : ''; }
  darEstrelas(fotos);
  const cenas = separarCenas(fotos); // branco e luz iguais nas fotos da mesma cena
  for (let i = 0; i < fotos.length; i += 30) {
    await api(`/lotes/${lote.id}/fotos`, { fotos: fotos.slice(i, i + 30).map((f) => ({ arquivo: f.nome, camera: f.camera, ordem: f.ordem, estrelas: f.estrelas, motivo: f.motivo, grupo: f.grupo, grupo_n: f.grupo_n,
      nitidez: f.nitidez != null ? Math.round(f.nitidez) : null, luz: f.luz != null ? Math.round(f.luz) : null, tirada_em: f.quando ? new Date(f.quando).toISOString() : null, w: f.w, h: f.h, cena: f.cena, rb: f.branco?.rb, gb: f.branco?.gb, aj: f.branco?.aj, luz_auto: f.luz_auto, miniatura: f.miniatura, depois: f.depois, depois_pb: f.depois_pb })) });
  }
  const c = (n) => fotos.filter((f) => f.estrelas === n).length;
  const aviso = [`Li ${fotos.length} fotos em ${pastasDo(lote).length - lista.faltam.length} pasta(s), com todas as subpastas, e achei ${cenas} cena(s) de luz.`, lista.faltam.length ? `Não achei: ${lista.faltam.join(', ')}.` : '', sinc].filter(Boolean).join(' ');
  await api(`/lotes/${lote.id}/progresso`, { status: 'selecao', total: fotos.length, analisadas: fotos.length, msg: aviso });
  log(`✅ ${lote.nome}: ${c(5)} com 5 estrelas, ${c(3)} com 3, ${c(1)} com 1. Esperando a aprovação no site.`);
}

async function gravarLote(lote) {
  log(`✍️ ${lote.nome}: gravando estrelas${lote.etapa ? ` (${lote.etapa})` : ''}`);
  if (!fs.existsSync(lote.pasta)) return api(`/lotes/${lote.id}/progresso`, { status: 'erro', msg: `Não encontrei a pasta ${lote.pasta} neste computador.` });
  const porNome = new Map((await listarTudo(lote)).fotos.map((x) => [x.nome, x.caminho]));
  let estrelas = 0, editadas = 0, jpg = 0, faltam = 0;
  const revelar = [], preset = limparPreset(lote.preset); // null = estilo Monte Filmes
  for (const f of [...lote.fotos].sort((a, b) => (a.ordem ?? 0) - (b.ordem ?? 0))) {
    const arq = porNome.get(f.arquivo);
    if (!arq) { faltam++; continue; }
    if (!RAW.has(path.extname(arq).toLowerCase())) { jpg++; continue; }
    const editar = f.estrelas === 5 || (lote.incluir3 && f.estrelas === 3);
    if (editar) revelar.push({ arquivo: arq, nome: f.arquivo, limpar: f.limpar !== 0, areas: (() => { try { return JSON.parse(f.areas || '[]'); } catch { return []; } })(), exp: f.exp, temp: f.temp, pb: f.pb != null ? !!f.pb : lote.estilo === 'pb', preset, luzAuto: f.luz_auto, cena: f.rb ? { rb: f.rb, gb: f.gb, aj: f.aj } : null });
    if (!CFG.xmp) continue; // XMP=nao: não escreve nada ao lado dos RAW
    const r = await gravar(arq, f.estrelas, editar, { cor: f.cor, exp: f.exp, temp: f.temp, pb: f.pb != null ? !!f.pb : lote.estilo === 'pb', preset, luzAuto: f.luz_auto });
    estrelas++; if (r.editou) editadas++;
  }
  const pre = lote.iniciais || 'MF', previa = lote.etapa !== 'completa';
  // Revela os JPG finais sozinho com o RawTherapee, se estiver instalado
  const cli = acharRawTherapee(CFG.rawtherapee);
  if (cli && revelar.length) {
    const etapa = previa ? 'previa' : 'completa', saida = saidaDo(lote, etapa);
    const prog = (msg, k, t) => api(`/lotes/${lote.id}/progresso`, { status: 'aprovado', total: t, analisadas: k, msg }).catch(() => {});
    // apaga só os JPG que este programa gerou antes (L&P1.jpg…), para a pasta ficar igual à seleção de agora
    if (fs.existsSync(saida)) { const re = new RegExp(`^${pre.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${previa ? '' : '-'}\\d+\\.jpg$`, 'i'); for (const n of fs.readdirSync(saida)) if (re.test(n)) fs.rmSync(path.join(saida, n)); }
    log(`🎞 ${lote.nome}: revelando ${revelar.length} fotos em ${saida}`);
    const { feitos, erros } = await revelarLista(cli, revelar, { iniciais: pre, etapa, saida, simultaneas: Math.max(1, Math.min(3, Math.floor(os.cpus().length / 4))),
      aoAvancar: (k, t) => prog(`Editando: ${k} de ${t}`, k, t) });
    // limpeza: lixeira, tripé, fita zebrada… (pode ser desligada foto por foto no site)
    let limpas = 0, semLimpeza = '';
    let limpeza = null;
    try { limpeza = await import('./limpeza.js'); } catch (e) { semLimpeza = ' · limpeza indisponível: ' + e.message; }
    for (const [k, f] of feitos.entries()) {
      f.limpezas = f.endireitada ? `Horizonte torto (${Math.abs(f.giro)}°): o original está sem corte; cópia endireitada e cortada em Endireitadas · ` : '';
      if (limpeza && f.ceu !== false) {
        // céu claro: revela o mesmo RAW uma parada mais escura e mistura só no fundo (os noivos ficam como estão). Antes da limpeza, para a versão escura não trazer de volta tripé e pedestal
        try {
          if (await limpeza.fracaoClara(f.jpg) >= 0.03) {
            const esc = f.jpg.replace(/\.jpg$/i, '.escuro.jpg');
            await revelarUma(cli, f.arquivo, esc, { exp: (Number(f.exp) || 0) - 1, temp: f.temp, pb: !!f.pb, lado: LADO[etapa === 'completa' ? 'completa' : 'previa'], grao: 0, giro: 0, ...automatico(f) });
            const c = await limpeza.recuperarCeu(f.jpg, f.jpg, { escuro: esc });
            fs.rmSync(esc, { force: true });
            if (c.mudou) f.limpezas += 'Céu recuperado · ';
          }
        } catch (e) { log('⚠ céu de', path.basename(f.jpg), e.message); }
      }
      if (!limpeza || !f.limpar) { f.limpezas = f.limpezas.replace(/ · $/, ''); continue; }
      await prog(`Limpando: ${k + 1} de ${feitos.length}`, k + 1, feitos.length);
      try {
        // o que o programa acha sozinho + as áreas que a equipe marcou no site
        const sug = [...await limpeza.sugerir(f.jpg), ...(f.areas || []).map((caixa) => ({ nome: 'área marcada', caixa, exata: false }))];
        if (sug.length) { await limpeza.limpar(f.jpg, f.jpg, sug); f.limpezas = f.limpezas + 'Tirei: ' + [...new Set(sug.map((x) => x.nome))].join(', '); limpas++; }
      } catch (e) { log('⚠ limpeza de', path.basename(f.jpg), e.message); if (!semLimpeza) semLimpeza = ' · limpeza falhou em algumas fotos: ' + e.message; }
      f.limpezas = f.limpezas.replace(/ · $/, '');
    }
    // manda a miniatura do JPG final para a revisão no site
    for (let i = 0; i < feitos.length; i += 10) {
      const lote10 = await Promise.all(feitos.slice(i, i + 10).map(async (f) => ({ arquivo: f.nome, limpezas: f.limpezas,
        final: (await sharp(f.jpg).resize(1200, 1200, { fit: 'inside' }).jpeg({ quality: 80 }).toBuffer()).toString('base64') })));
      await api(`/lotes/${lote.id}/finais`, { fotos: lote10 });
    }
    const msg = `${feitos.length} fotos editadas${limpas ? `, ${limpas} com limpeza` : ''}. Revise abaixo e aprove para enviar ao drive. Os JPG estão em ${saida}.` + (erros.length ? ` · ${erros.length} foto(s) não revelaram: ${erros.slice(0, 3).map((e) => path.basename(e.arquivo)).join(', ')}.` : '') + semLimpeza;
    await api(`/lotes/${lote.id}/progresso`, { status: 'revisao', total: feitos.length, analisadas: feitos.length, msg });
    return log(`✅ ${lote.nome}: ${msg}`);
  }
  if (!cli) log('⚠ Não achei o RawTherapee: gravei só os .xmp para o Lightroom. Instale o RawTherapee para o programa editar sozinho.');
  const msg = `Estrelas gravadas em ${estrelas} fotos e edição Monte Filmes em ${editadas}. No Lightroom: selecione as fotos da pasta e use Metadados › Ler metadados dos arquivos. `
    + `Ao exportar ${previa ? 'a prévia (filtro 5 estrelas), salve na pasta "Prévia" com nomes ' + pre + '1, ' + pre + '2…' : 'a entrega completa, salve na pasta "Fotos" com nomes ' + pre + '-1, ' + pre + '-2…'}`
    + (jpg ? ` · ${jpg} foto(s) JPG não recebem estrelas automáticas.` : '') + (faltam ? ` · ${faltam} foto(s) não estavam mais na pasta.` : '');
  await api(`/lotes/${lote.id}/progresso`, { status: 'pronto', msg });
  log(`✅ ${lote.nome}: ${msg}`);
}

// Envia ao Google Drive os JPG aprovados: "19.12.2026_Luiza e Pedro/Prévia"
async function entregarLote(lote) {
  const previa = lote.etapa !== 'completa', saida = saidaDo(lote, previa ? 'previa' : 'completa'), pre = lote.iniciais || 'MF';
  if (!fs.existsSync(saida)) return api(`/lotes/${lote.id}/progresso`, { status: 'erro', msg: `Não achei a pasta ${saida}. Mande editar de novo.` });
  const num = (n) => Number(/(\d+)\.jpg$/i.exec(n)?.[1] || 0);
  const re = new RegExp(`^${pre.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${previa ? '' : '-'}\\d+\\.jpg$`, 'i');
  const arquivos = fs.readdirSync(saida).filter((n) => re.test(n)).sort((a, b) => num(a) - num(b)).map((n) => path.join(saida, n));
  if (!arquivos.length) return api(`/lotes/${lote.id}/progresso`, { status: 'erro', msg: 'Não há JPG editados para enviar. Mande editar de novo.' });
  log(`☁ ${lote.nome}: enviando ${arquivos.length} fotos para ${lote.pasta_drive}/${previa ? 'Prévia' : 'Fotos'}`);
  const r = await drive.entregar({ nomePasta: lote.pasta_drive, subpasta: previa ? 'Prévia' : 'Fotos', arquivos,
    aoAvancar: (k, t) => api(`/lotes/${lote.id}/progresso`, { status: 'entregar', total: t, analisadas: k, msg: `Enviando: ${k} de ${t}` }).catch(() => {}) });
  const msg = `${arquivos.length} fotos no drive, na pasta ${lote.pasta_drive}/${previa ? 'Prévia' : 'Fotos'}.`;
  await api(`/lotes/${lote.id}/progresso`, { status: 'entregue', total: arquivos.length, analisadas: arquivos.length, msg, link: r.link });
  log(`✅ ${lote.nome}: ${msg} ${r.link}`);
}

let ocupado = false;
async function ciclo() {
  if (ocupado) return; ocupado = true;
  try {
    const { analisar: a = [], gravar: g = [], entregar: e = [] } = await api('/trabalho');
    // TROCAR=D:\origem => H:\copia: lê as fotos da cópia em vez da pasta que está no site
    const [de, para] = CFG.trocar;
    if (de && para) for (const l of [...a, ...g, ...e]) { const t = (p) => (String(p || '').toLowerCase().startsWith(de.toLowerCase()) ? para + String(p).slice(de.length) : p); l.pasta = t(l.pasta); l.pastas = (l.pastas || []).map(t); }
    for (const l of e) await entregarLote(l).catch((err) => api(`/lotes/${l.id}/progresso`, { status: 'revisao', msg: 'Não consegui enviar ao drive: ' + err.message + ' Depois de resolver, clique de novo em Aprovar e enviar.' }).catch(() => {}));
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
