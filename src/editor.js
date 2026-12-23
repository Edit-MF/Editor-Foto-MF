// Editor de foto Monte Filmes: seleciona E edita.
// 1. Seleção: o programa do computador (programa-pc/) lê a pasta do casamento no HD e dá 5, 3 ou 1 estrela (nada é apagado).
// 2. Edição: a equipe escolhe o estilo (Monte Filmes ou Preto e branco), compara antes e depois e ajusta luz e cor de cada foto.
// 3. Entrega: o computador revela os JPG (cor Monte Filmes e limpeza), a equipe revisa e aprova, e as fotos vão para o Google Drive.
//    O .xmp com estrelas e edição continua sendo gravado ao lado do RAW, para quem quiser abrir no Lightroom.
// Duas entregas: Prévia (até 7 dias depois do casamento) e Completa (até 45 dias).
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import sharp from 'sharp';
import { q, DATA_DIR } from './db.js';
import { html, raw, dmy, dmyHm, back } from './util.js';
import { precisaLogin } from './auth.js';
import { layout } from './layout.js';
import { criarRecuperacao } from './equipe.js';
import { lerPreset, limparPreset, tabela, aplicarTabela, ganhosPreset, luzDoPreset } from '../programa-pc/preset.js';
import { entenderBriefing, temClaude } from './briefing.js';

q.exec(`CREATE TABLE IF NOT EXISTS lotes(id INTEGER PRIMARY KEY, nome TEXT NOT NULL, iniciais TEXT DEFAULT '', data_evento TEXT, pasta TEXT NOT NULL,
  status TEXT DEFAULT 'aguardando', total INTEGER DEFAULT 0, analisadas INTEGER DEFAULT 0, msg TEXT DEFAULT '', etapa TEXT DEFAULT 'previa',
  incluir3 INTEGER DEFAULT 0, estilo TEXT DEFAULT 'cor', criado_por TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  selecionado_por TEXT, enviado_at TEXT, enviado_por TEXT, pronto_at TEXT);
CREATE TABLE IF NOT EXISTS fotos(id INTEGER PRIMARY KEY, lote_id INTEGER NOT NULL REFERENCES lotes(id) ON DELETE CASCADE, arquivo TEXT NOT NULL, ordem INTEGER DEFAULT 0,
  estrelas INTEGER DEFAULT 3, estrelas_auto INTEGER DEFAULT 3, motivo TEXT DEFAULT '', grupo INTEGER DEFAULT 0, grupo_n INTEGER DEFAULT 1,
  nitidez REAL, luz REAL, tirada_em TEXT, w INTEGER, h INTEGER, thumb TEXT, depois TEXT, depois_pb TEXT, mudou_por TEXT,
  exp REAL DEFAULT 0, temp INTEGER DEFAULT 0, pb INTEGER, editou_por TEXT, UNIQUE(lote_id, arquivo));
CREATE TABLE IF NOT EXISTS presets(id INTEGER PRIMARY KEY, nome TEXT NOT NULL UNIQUE, dados TEXT NOT NULL, versao INTEGER DEFAULT 1, ativo INTEGER DEFAULT 1,
  criado_por TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS fotos_lote ON fotos(lote_id, ordem);`);
// colunas novas: a edição de verdade (JPG revelado), limpeza e o link da entrega no drive
for (const [t, c] of [['fotos', 'final TEXT'], ['fotos', 'limpar INTEGER DEFAULT 1'], ['fotos', "limpezas TEXT DEFAULT ''"], ['lotes', 'link TEXT'], ['lotes', 'entregue_at TEXT'], ['lotes', 'aprovado_por TEXT'], ['lotes', 'local TEXT'], ['fotos', 'camera TEXT'], ['fotos', "areas TEXT DEFAULT ''"], ['lotes', "detalhes TEXT DEFAULT '{}'"],
  // branco e luz por cena, medidos pelo computador: número da cena, cor da luz da cena, ajuste fino da foto e exposição automática
  ['fotos', 'cena INTEGER'], ['fotos', 'rb REAL'], ['fotos', 'gb REAL'], ['fotos', 'aj REAL'], ['fotos', 'luz_auto REAL']]) {
  try { q.exec(`ALTER TABLE ${t} ADD COLUMN ${c}`); } catch {}
}

// Chave do computador definida no servidor (variável PC_CHAVE_HASH = sha256 da chave): liga o PC sem precisar do botão no site
if (/^[0-9a-f]{64}$/.test(process.env.PC_CHAVE_HASH || '')) q.run("INSERT INTO meta(k,v) VALUES('pc_chave_hash',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", process.env.PC_CHAVE_HASH);

const THUMBS = path.join(DATA_DIR, 'miniaturas');
fs.mkdirSync(THUMBS, { recursive: true });

export const STATUS = {
  briefing: ['Esperando o briefing', 'p-warn'], aguardando: ['Esperando o computador', 'p-m'], analisando: ['Selecionando', 'p-m'], selecao: ['Revise a seleção', 'p-warn'],
  edicao: ['Na edição', 'p-warn'], aprovado: ['Editando no computador', 'p-m'], revisao: ['Revise a edição', 'p-warn'],
  entregar: ['Enviando para o drive', 'p-m'], entregue: ['Entregue', 'p-ok'], pronto: ['Pronto no Lightroom', 'p-ok'], erro: ['Erro', 'p-bad'],
};
const ETAPA = { previa: 'Prévia', completa: 'Entrega completa' };
const ESTILO = { cor: 'Monte Filmes', pb: 'Preto e branco' };
// Estilo do lote: 'cor', 'pb' ou 'p7' (o preset de número 7, enviado pela equipe)
const presetDe = (estilo) => {
  const m = /^p(\d+)$/.exec(estilo || ''), x = m && q.get('SELECT * FROM presets WHERE id=?', Number(m[1]));
  if (!x) return null;
  let dados = null; try { dados = limparPreset(JSON.parse(x.dados)); } catch {}
  return dados && { ...x, dados };
};
const estilosPara = (l) => [...Object.entries(ESTILO), ...q.all('SELECT id, nome FROM presets WHERE ativo=1 OR id=? ORDER BY id', Number(String(l.estilo).slice(1)) || 0).map((p) => ['p' + p.id, p.nome])];
const diaMais = (d, n) => { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
export const prazos = (l) => (/^\d{4}-\d{2}-\d{2}$/.test(l.data_evento || '') ? { previa: diaMais(l.data_evento, 7), completa: diaMais(l.data_evento, 45) } : null);
// "Ana & Pedro" → "A&P" (nome das entregas: A&P-1.jpg na completa, A&P1.jpg na prévia)
export const iniciaisDe = (nome) => {
  const p = String(nome || '').split(/\s*(?:&|\be\b|,|\+)\s*/i).map((s) => s.trim()).filter(Boolean);
  return p.length >= 2 ? p.slice(0, 2).map((s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').charAt(0).toUpperCase()).join('&') : String(nome || '').trim().slice(0, 3).toUpperCase();
};
// Pasta do casal no drive: "19.12.2026_Luiza e Pedro"
export const nomePasta = (l) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(l.data_evento || ''); return (m ? `${m[3]}.${m[2]}.${m[1]}_` : '') + String(l.nome || '').replace(/[\\/:*?"<>|]/g, '').trim(); };
// Detalhes do evento: câmeras (com a foto do relógio para sincronizar o horário), observações e estilo
const MAX_CAM = 6;
export const detalhesDe = (l) => {
  let d = {}; try { d = JSON.parse(l.detalhes || '{}') || {}; } catch {}
  const cameras = (Array.isArray(d.cameras) ? d.cameras : []).slice(0, MAX_CAM).map((c) => ({ nome: String(c.nome || ''), relogio: String(c.relogio || ''), hora: String(c.hora || ''), pastas: String(c.pastas || '') }));
  const lista = (v) => (Array.isArray(v) ? v.map(String).filter(Boolean) : []);
  return { briefing: String(d.briefing || d.obs || ''), pastas: lista(d.pastas), cameras, estilo: String(d.estilo || ''), prioridades: String(d.prioridades || ''), evitar: String(d.evitar || ''), duvidas: lista(d.duvidas) };
};
const horaOk = (h) => /^\s*([01]?\d|2[0-3])\s*[:h]\s*[0-5]\d(\s*:\s*[0-5]\d)?\s*$/i.test(h);
const contagem = (lid, cam = '') => {
  const r = q.get(`SELECT COUNT(*) n, SUM(estrelas=5) c5, SUM(estrelas=3) c3, SUM(estrelas=1) c1, SUM(grupo_n>1) rep FROM fotos WHERE lote_id=?${cam ? ' AND camera=?' : ''}`, ...(cam ? [lid, cam] : [lid])) || {};
  return { n: r.n || 0, 5: r.c5 || 0, 3: r.c3 || 0, 1: r.c1 || 0, rep: r.rep || 0 };
};
// Cor de cada foto, como no Aftershoot/Lightroom: verde = prêmio (5★), azul = selecionada ok, amarelo = repetida, roxo = olhos fechados, vermelho = borrada.
// Grupo com mais de 5 fechadas (ou borradas): 2 delas viram selecionadas, porque podem ser fotos importantes ou artísticas.
const CORES_HEX = { verde: '#3fb950', azul: '#4493f8', amarelo: '#e3b341', roxo: '#a371f7', vermelho: '#f85149' };
export const COR_LR = { verde: 'Green', azul: 'Blue', amarelo: 'Yellow', roxo: 'Purple', vermelho: 'Red' };
export function coresDoLote(lid) {
  const fs = q.all('SELECT id, arquivo, estrelas, motivo, grupo, ordem FROM fotos WHERE lote_id=? ORDER BY ordem', lid);
  const cor = new Map(), grupos = new Map();
  for (const f of fs) {
    const m = f.motivo || '';
    const base = (!/pode estar/i.test(m) && /fora de foco|tremida|borrad/i.test(m)) ? 'vermelho' : /olhos fechados/i.test(m) ? 'roxo' : /repetida de/i.test(m) ? 'amarelo' : f.estrelas === 5 ? 'verde' : f.estrelas === 3 ? 'azul' : '';
    cor.set(f.id, base);
    if (f.grupo) (grupos.get(f.grupo) || grupos.set(f.grupo, []).get(f.grupo)).push(f);
  }
  for (const g of grupos.values()) {
    for (const defeito of ['vermelho', 'roxo']) {
      const l = g.filter((f) => cor.get(f.id) === defeito);
      if (l.length > 5) l.slice(0, 2).forEach((f) => cor.set(f.id, 'verde'));
    }
    // grupo de repetidas: pelo menos 2 selecionadas (a melhor em verde/azul e a primeira repetida sem defeito em azul)
    if (g.length > 1 && g.filter((f) => ['verde', 'azul'].includes(cor.get(f.id))).length < 2) {
      const prox = g.find((f) => cor.get(f.id) === 'amarelo'); if (prox) cor.set(prox.id, 'azul');
    }
  }
  return cor;
}
// Quais fotos entram na edição: as de 5 estrelas, e as de 3 se a equipe pediu
const naEdicao = (l) => `lote_id=${Number(l.id)} AND (estrelas=5${l.incluir3 ? ' OR estrelas=3' : ''})`;
const mudavel = (l) => !['aprovado', 'entregar'].includes(l.status);
const EM_EDICAO = ['edicao', 'aprovado', 'revisao', 'entregar', 'entregue', 'pronto'];
const limExp = (v) => Math.round(Math.max(-1.5, Math.min(1.5, Number(v) || 0)) * 10) / 10;
const limTemp = (v) => Math.max(-20, Math.min(20, Math.round(Number(v) || 0)));

// ---------- chave do computador ----------
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const chaveOk = (req) => {
  const h = q.get("SELECT v FROM meta WHERE k='pc_chave_hash'")?.v;
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '');
  if (!h || !m) return false;
  const a = Buffer.from(sha(m[1])), b = Buffer.from(h);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

// ======================= telas =======================
export const router = express.Router();
router.use(precisaLogin);
const pill = (st) => { const [t, k] = STATUS[st] || [st, 'p-m']; return raw(`<span class="pill ${k}">${t}</span>`); };
const loteOu404 = (req) => q.get('SELECT * FROM lotes WHERE id=?', Number(req.params.id) || 0);

// As três etapas no topo do lote
function passos(l, atual) {
  const feito = { selecao: EM_EDICAO.includes(l.status), edicao: ['entregar', 'entregue', 'pronto'].includes(l.status), entrega: ['entregue', 'pronto'].includes(l.status) };
  const pode = { selecao: true, edicao: EM_EDICAO.includes(l.status), entrega: false };
  const item = (k, n, t, href) => {
    const cls = `ps${atual === k ? ' on' : ''}${feito[k] ? ' ok' : ''}`;
    const dentro = html`<b>${feito[k] ? '✓' : n}</b><span>${t}</span>`;
    return pode[k] && atual !== k ? html`<a class="${cls}" href="${href}">${dentro}</a>` : html`<span class="${cls}"${atual === k ? raw(' aria-current="step"') : ''}>${dentro}</span>`;
  };
  return html`<nav class="passos" aria-label="Etapas">${item('selecao', 1, 'Seleção', `/lote/${l.id}`)}<i></i>${item('edicao', 2, 'Edição', `/lote/${l.id}/edicao`)}<i></i>${item('entrega', 3, 'Entrega', '')}</nav>`;
}
const topo = (l, titulo) => {
  const p = prazos(l);
  return html`<p class="sub" style="margin:0 0 8px"><a href="/">← Todos os lotes</a></p>
<div class="ed-topo"><div><div class="eyebrow">${l.nome}${l.local ? ` · ${l.local}` : ''}${p ? ` · Prévia até ${dmy(p.previa)} · Completa até ${dmy(p.completa)}` : ''}</div><h1>${titulo}</h1></div><div class="row" style="gap:8px">${pill(l.status)}<a class="btn o xs" href="/lote/${l.id}/detalhes">Briefing da edição</a></div></div>
${(() => { const d = detalhesDe(l); const t = [d.cameras.length ? `${d.cameras.length} câmera${d.cameras.length > 1 ? 's' : ''}: ${d.cameras.map((c) => c.nome || c.relogio).join(', ')}` : '', d.estilo ? 'Estilo: ' + d.estilo : '', d.prioridades ? 'Priorizar: ' + d.prioridades.replace(/\n+/g, '; ') : '', d.evitar ? 'Evitar: ' + d.evitar.replace(/\n+/g, '; ') : ''].filter(Boolean); return t.length ? html`<div class="ed-det sub">${t.map((x) => html`<div>${x}</div>`)}</div>` : ''; })()}
${l.msg ? html`<div class="alert${l.status === 'erro' ? ' erro' : ''}">${l.msg}</div>` : ''}`;
};

router.get('/', (req, res) => {
  const lotes = q.all('SELECT * FROM lotes ORDER BY id DESC LIMIT 100');
  const ag = q.get("SELECT v FROM meta WHERE k='pc_visto'")?.v;
  const online = ag && Date.now() - Number(ag) < 3 * 60e3;
  const nova = req.query.chave && req.user.papel === 'master' ? String(req.query.chave).replace(/[^\w-]/g, '').slice(0, 80) : '';
  res.send(layout(req, 'lotes', 'Lotes', html`
<div class="eyebrow">Editor de foto</div>
<h1>Selecionar e editar, <em>no estilo Monte Filmes.</em></h1>
<p class="sub" style="max-width:640px">O computador lê as fotos do HD, separa repetidas e ruins e dá 5, 3 ou 1 estrela. Você aprova a seleção, o computador edita (cor Monte Filmes e limpeza de lixeira, tripé…), você revisa e aprova, e as fotos vão para o drive de entrega. Nenhuma foto original é alterada.</p>
<div class="ed-como"><div><b>1</b>Seleção<small>você aprova</small></div><div><b>2</b>Edição<small>cor e limpeza, você revisa</small></div><div><b>3</b>Entrega<small>Google Drive</small></div></div>
<div class="ed-wrap">
<div class="card ed-novo"><h2>Novo lote</h2>
<form method="post" action="/novo">
<label class="fl" for="ed-nome">Nome do casal</label><input id="ed-nome" name="nome" required maxlength="80" placeholder="Ana &amp; Pedro" style="margin-bottom:14px">
<label class="fl" for="ed-data">Data do casamento</label><input id="ed-data" name="data_evento" type="date" style="margin-bottom:14px">
<label class="fl" for="ed-local">Local</label><input id="ed-local" name="local" maxlength="120" placeholder="Igreja, sítio, cidade" style="margin-bottom:14px">
<label class="fl" for="ed-pasta">Pasta das fotos no computador</label><input id="ed-pasta" name="pasta" required maxlength="300" placeholder="D:\\Casamentos 2026\\Ana e Pedro\\RAW" style="margin-bottom:6px">
<p class="sub" style="font-size:12px;margin:0 0 16px">Copie o endereço da pasta no Explorador de Arquivos (clique na barra de endereço e copie). Se o evento teve mais de uma câmera, use a pasta que tem todas elas. Depois de criar, você escreve ou fala o <b>briefing da edição</b> (pastas, câmeras, estilo).</p>
<button class="btn">Começar →</button></form></div>
<div class="card ed-pc"><h2>Computador</h2>
<p style="margin:0 0 10px">${online ? raw('<span class="pill p-ok">Conectado</span>') : raw('<span class="pill p-bad">Desligado</span>')} ${ag ? html`<small class="sub">visto ${dmyHm(new Date(Number(ag)).toISOString())}</small>` : ''}</p>
<p class="sub" style="font-size:13px;margin:0 0 12px">O programa roda no computador onde está o HD. Deixe-o aberto enquanto as fotos são selecionadas e gravadas.</p>
${nova ? html`<div class="alert" style="border-color:var(--gold)"><div><b>Chave nova do computador</b><br><code style="word-break:break-all;font-size:13px">${nova}</code><br><small class="sub">Cole no arquivo <b>config.txt</b> do programa. Ela só aparece agora.</small></div></div>` : ''}
${req.user.papel === 'master' ? html`<form method="post" action="/chave" data-confirm="1"><button class="btn o xs">Gerar chave do computador</button></form>` : ''}
</div></div>
<div class="card" style="margin-top:18px"><h2>Lotes</h2>
${lotes.length ? html`<div class="ed-lotes">${lotes.map((l) => { const c = contagem(l.id), p = prazos(l); return html`<a class="ed-lote" href="/lote/${l.id}${EM_EDICAO.includes(l.status) ? '/edicao' : ''}">
<div><b>${l.nome}</b><div class="sub" style="margin:2px 0 0;font-size:12px">${c.n || l.total} fotos${c.n ? html` · ${c[5]} com 5★` : ''}${p ? html` · Prévia até ${dmy(p.previa)}` : ''}</div></div>${pill(l.status)}</a>`; })}</div>`
  : html`<p class="sub" style="margin:0">Nenhum lote ainda. Crie o primeiro acima.</p>`}
</div>${raw(CSS)}${raw(JS)}`));
});

router.post('/novo', (req, res) => {
  const nome = String(req.body.nome || '').trim().slice(0, 80), pasta = String(req.body.pasta || '').trim().slice(0, 300);
  const data = /^\d{4}-\d{2}-\d{2}$/.test(req.body.data_evento || '') ? req.body.data_evento : null;
  if (!nome || !pasta) return back(res, '/', '', 'Preencha o nome do casal e a pasta.');
  const local = String(req.body.local || '').trim().slice(0, 120) || null;
  const r = q.run("INSERT INTO lotes(nome, iniciais, data_evento, pasta, criado_por, local, status) VALUES(?,?,?,?,?,?,'briefing')", nome, iniciaisDe(nome), data, pasta, req.user.nome, local);
  back(res, `/lote/${r.lastInsertRowid}/detalhes`, 'Lote criado. Fale ou escreva o briefing e clique em ▶ Iniciar operação.');
});

router.post('/chave', (req, res) => {
  if (req.user.papel !== 'master') return res.status(403).send('Só o master pode fazer isso.');
  const k = 'mfed_' + crypto.randomBytes(24).toString('base64url');
  q.run("INSERT INTO meta(k,v) VALUES('pc_chave_hash',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", sha(k));
  res.redirect('/?chave=' + encodeURIComponent(k));
});

// ---------- Briefing e detalhes do evento ----------
router.get('/lote/:id/detalhes', (req, res, next) => {
  const l = loteOu404(req); if (!l) return next();
  const d = detalhesDe(l), cams = [...d.cameras];
  while (cams.length < Math.min(MAX_CAM, Math.max(3, d.cameras.length + 1))) cams.push({ nome: '', relogio: '', hora: '', pastas: '' });
  const refaz = ['selecao', 'edicao', 'revisao', 'entregue', 'pronto', 'erro'].includes(l.status), ia = temClaude();
  res.send(layout(req, 'lotes', l.nome, html`
${topo(l, raw('Briefing <em>da edição.</em>'))}
<form method="post" action="/lote/${l.id}/detalhes" id="ed-briefing">
<div class="card"><h2>Como deve ser <em>esta edição?</em></h2>
<p class="sub" style="font-size:13px;margin:0 0 12px">Escreva ou fale do seu jeito, como explicaria para um editor: quais pastas e HDs olhar, quantas câmeras foram usadas e de quem, qual foto do relógio usar para acertar o horário (e a hora que aparece nela), o estilo, o que priorizar e o que evitar.</p>
<textarea id="db" name="briefing" rows="9" maxlength="6000" placeholder="Ex.: Casamento com 3 câmeras: a A7 III do Dan (pasta DAN a73, part 01 e part 02), a R6 da Ju (pasta JU) e o drone. Explore todas as pastas dentro de Fotos. A foto do relógio do Dan é a _A734711, marcando 15:42:10. Igreja com luz bem amarela, deixar a pele natural. Priorizar o noivo com a paisagem do Cristo e os avós. Evitar a cerimonialista e as fotos com olho fechado.">${d.briefing}</textarea>
<div class="row" style="gap:10px;margin-top:10px;flex-wrap:wrap">
<button type="button" class="btn o xs" id="ed-mic" hidden>🎙 Falar</button><span class="sub" id="ed-mic-st" style="font-size:12px"></span>
${ia ? html`<button class="btn xs" formaction="/lote/${l.id}/briefing">Entender o briefing →</button>` : ''}</div>
${ia ? html`<p class="sub" style="font-size:12px;margin:10px 0 0">Ao clicar em <b>Entender o briefing</b>, eu leio o texto e preencho os campos abaixo. Confira e salve.</p>`
  : html`<p class="sub" style="font-size:12px;margin:10px 0 0">O texto fica salvo para a equipe. Preencha os campos abaixo, que são o que o computador segue.</p>`}
${d.duvidas.length ? html`<div class="alert" style="margin-top:12px"><div><b>Faltou no briefing:</b>${d.duvidas.map((x) => html`<div>• ${x}</div>`)}</div></div>` : ''}
</div>

<div class="card" style="margin-top:18px"><h2>O que o computador <em>vai seguir</em></h2>
<label class="fl" for="dp">Pastas para explorar</label>
<p class="sub" style="font-size:12px;margin:0 0 6px">O computador olha a pasta principal e <b>todas as subpastas</b> dela. Se as fotos estiverem em outros lugares (outro HD, outra pasta), coloque um endereço por linha.</p>
<input name="pasta" maxlength="300" value="${l.pasta}" aria-label="Pasta principal" style="margin-bottom:8px">
<textarea id="dp" name="pastas" rows="2" maxlength="2000" placeholder="E:\\Casamento Luiza e Pedro\\Drone">${d.pastas.join('\n')}</textarea>

<h3 style="margin:20px 0 6px">Câmeras e horário</h3>
<p class="sub" style="font-size:12px;margin:0 0 12px">Cada câmera grava o próprio horário. Com a <b>foto do relógio</b> de cada uma e a <b>hora que aparece no relógio</b>, o computador acerta o horário e põe as fotos de todas as câmeras na ordem certa do dia (as fotos na mesma pasta da foto do relógio são daquela câmera).</p>
<div class="ed-cams">${cams.map((c, i) => html`<fieldset class="ed-cam"><legend>Câmera ${i + 1}</legend>
<div class="ed-2"><div><label class="fl" for="c${i}n">Nome</label><input id="c${i}n" name="cam${i}_nome" maxlength="60" value="${c.nome}" placeholder="${i === 0 ? 'Sony A7 III do Dan' : i === 1 ? 'Canon R6 da Ju' : 'Drone'}"></div>
<div><label class="fl" for="c${i}h">Hora no relógio</label><input id="c${i}h" name="cam${i}_hora" maxlength="8" value="${c.hora}" placeholder="${i === 0 ? '15:42:10' : ''}" inputmode="numeric"></div></div>
<label class="fl" for="c${i}r" style="margin-top:10px">Foto do relógio (nome do arquivo)</label><input id="c${i}r" name="cam${i}_relogio" maxlength="200" value="${c.relogio}" placeholder="${i === 0 ? '_A734711.ARW' : ''}">
<details${c.pastas ? raw(' open') : ''}><summary class="sub" style="font-size:12px;margin-top:8px;cursor:pointer">Fotos desta câmera em mais de uma pasta?</summary>
<label class="fl" for="c${i}p" style="margin-top:6px">Outras pastas desta câmera (uma por linha)</label><textarea id="c${i}p" name="cam${i}_pastas" rows="2" maxlength="600" placeholder="DAN a73 - part 02">${c.pastas}</textarea></details>
</fieldset>`)}</div>

<div class="ed-2" style="margin-top:18px">
<div><label class="fl" for="de">Estilo deste evento</label><textarea id="de" name="estilo" rows="3" maxlength="600" placeholder="Igreja com luz amarela forte, pele natural">${d.estilo}</textarea></div>
<div><label class="fl" for="dpr">Priorizar</label><textarea id="dpr" name="prioridades" rows="3" maxlength="1500" placeholder="Noivo com a paisagem do Cristo&#10;Fotos com os avós">${d.prioridades}</textarea></div>
<div><label class="fl" for="dev">Evitar</label><textarea id="dev" name="evitar" rows="3" maxlength="1500" placeholder="Cerimonialista&#10;Olhos fechados">${d.evitar}</textarea></div>
</div>
<p class="sub" style="font-size:12px;margin:10px 0 0">Estilo, Priorizar e Evitar aparecem no topo do lote para quem estiver selecionando e editando.</p>
</div>

<div class="card" style="margin-top:18px"><h2>Evento</h2>
<div class="ed-2"><div><label class="fl" for="dn">Nome do casal</label><input id="dn" name="nome" required maxlength="80" value="${l.nome}"></div>
<div><label class="fl" for="dd">Data</label><input id="dd" name="data_evento" type="date" value="${l.data_evento || ''}"></div>
<div><label class="fl" for="dl">Local</label><input id="dl" name="local" maxlength="120" value="${l.local || ''}" placeholder="Igreja, sítio, cidade"></div></div>
</div>
${refaz ? html`<p class="sub" style="font-size:12px;margin:14px 0 0">A seleção já foi feita. Se mudou pastas ou câmeras, clique em <b>Iniciar operação de novo</b> (as estrelas que você mudou continuam).</p>` : ''}
<div class="row" style="gap:10px;margin-top:14px;flex-wrap:wrap">${l.status === 'briefing' ? html`<button class="btn">▶ Iniciar operação</button><button class="btn o" name="so_salvar" value="1">Só salvar</button>`
  : refaz ? html`<button class="btn" name="refazer" value="1">▶ Iniciar operação de novo</button><button class="btn o">Só salvar</button>` : html`<button class="btn">Salvar</button>`}
<a class="btn o" href="/lote/${l.id}">Voltar ao lote</a></div>
</form>${raw(CSS)}${raw(JS)}${raw(JS_MIC)}`));
});

// Lê o formulário do briefing (sem gravar); devolve { erro } ou { campos, det }
function lerBriefing(l, b) {
  const txt = (v, n) => String(v || '').trim().slice(0, n);
  const cameras = [];
  for (let i = 0; i < MAX_CAM; i++) {
    const c = { nome: txt(b[`cam${i}_nome`], 60), relogio: txt(b[`cam${i}_relogio`], 200).replace(/^["']|["']$/g, ''), hora: txt(b[`cam${i}_hora`], 8), pastas: txt(b[`cam${i}_pastas`], 600) };
    if (!c.nome && !c.relogio && !c.hora && !c.pastas) continue;
    if (c.hora && !horaOk(c.hora)) return { erro: `Câmera ${i + 1}: escreva a hora assim: 15:42:10.` };
    if (!!c.relogio !== !!c.hora) return { erro: `Câmera ${i + 1}: preencha a foto do relógio e a hora que aparece nela.` };
    cameras.push(c);
  }
  const nome = txt(b.nome, 80) || l.nome, pasta = txt(b.pasta, 300) || l.pasta;
  const data = /^\d{4}-\d{2}-\d{2}$/.test(b.data_evento || '') ? b.data_evento : l.data_evento;
  const pastas = String(b.pastas || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean).slice(0, 12).map((s) => s.slice(0, 300));
  const det = { briefing: txt(b.briefing, 6000), pastas, cameras, estilo: txt(b.estilo, 600), prioridades: txt(b.prioridades, 1500), evitar: txt(b.evitar, 1500), duvidas: detalhesDe(l).duvidas };
  return { campos: { nome, pasta, data, local: txt(b.local, 120) || null }, det };
}
const gravarBriefing = (l, { campos, det }) => q.run('UPDATE lotes SET nome=?, iniciais=?, data_evento=?, local=?, pasta=?, detalhes=? WHERE id=?',
  campos.nome, campos.nome === l.nome ? l.iniciais : iniciaisDe(campos.nome), campos.data, campos.local, campos.pasta, JSON.stringify(det), l.id);

router.post('/lote/:id/detalhes', (req, res, next) => {
  const l = loteOu404(req); if (!l) return next();
  const r = lerBriefing(l, req.body);
  if (r.erro) return back(res, `/lote/${l.id}/detalhes`, '', r.erro);
  gravarBriefing(l, r);
  if (l.status === 'briefing' && req.body.so_salvar !== '1') {
    q.run("UPDATE lotes SET status='aguardando', msg='' WHERE id=?", l.id);
    return back(res, `/lote/${l.id}`, 'Operação iniciada. O computador já está buscando as fotos no HD; acompanhe aqui.');
  }
  if (req.body.refazer === '1' && ['selecao', 'edicao', 'revisao', 'entregue', 'pronto', 'erro'].includes(l.status)) {
    q.run("UPDATE lotes SET status='aguardando', total=0, analisadas=0, msg='' WHERE id=?", l.id);
    return back(res, `/lote/${l.id}`, 'Salvo. O computador vai refazer a seleção seguindo o briefing.');
  }
  back(res, `/lote/${l.id}/detalhes`, 'Briefing salvo.');
});

// "Entender o briefing": o Claude lê o texto e preenche pastas, câmeras, estilo, prioridades e o que falta
router.post('/lote/:id/briefing', async (req, res, next) => {
  const l = loteOu404(req); if (!l) return next();
  const r = lerBriefing(l, Object.fromEntries(Object.entries(req.body).filter(([k]) => !/^cam\d/.test(k)))); // as câmeras vêm do briefing
  if (r.erro) return back(res, `/lote/${l.id}/detalhes`, '', r.erro);
  if (!r.det.briefing) return back(res, `/lote/${l.id}/detalhes`, '', 'Escreva ou fale o briefing primeiro.');
  let e;
  try { e = await entenderBriefing(r.det.briefing, { nome: r.campos.nome, data: r.campos.data, pasta: r.campos.pasta }); }
  catch (err) { gravarBriefing(l, r); return back(res, `/lote/${l.id}/detalhes`, '', 'Salvei o texto, mas não consegui entender agora: ' + String(err.message || err).slice(0, 200)); }
  const s = (v, n) => String(v || '').trim().slice(0, n);
  const cams = (e.cameras || []).slice(0, MAX_CAM).map((c) => ({ nome: s(c.nome, 60), relogio: s(c.relogio, 200), hora: horaOk(c.hora || '') ? s(c.hora, 8) : '', pastas: s(c.pastas, 600) }));
  const det = { ...r.det,
    pastas: [...new Set([...r.det.pastas, ...(e.pastas || []).map((p) => s(p, 300)).filter(Boolean)])].slice(0, 12),
    cameras: cams.length ? cams : detalhesDe(l).cameras,
    estilo: s(e.estilo, 600) || r.det.estilo, prioridades: s(e.prioridades, 1500) || r.det.prioridades, evitar: s(e.evitar, 1500) || r.det.evitar,
    duvidas: (e.duvidas || []).map((x) => s(x, 200)).filter(Boolean).slice(0, 8) };
  gravarBriefing(l, { campos: r.campos, det });
  back(res, `/lote/${l.id}/detalhes`, 'Pronto, preenchi os campos a partir do briefing. Confira e clique em Salvar.');
});

// ---------- 1. Seleção ----------
const FILTROS = { todas: ['Todas', ''], 5: ['5 estrelas', 'AND estrelas=5'], 3: ['3 estrelas', 'AND estrelas=3'], 1: ['1 estrela', 'AND estrelas=1'], rep: ['Repetidas', 'AND grupo_n>1'] };
const POR_PAG = 120;
router.get('/lote/:id', (req, res, next) => {
  const l = loteOu404(req); if (!l) return next();
  const f = FILTROS[req.query.f] ? String(req.query.f) : 'todas', pg = Math.max(1, Number(req.query.p) || 1);
  // uma página de seleção por câmera (ou pasta): ?cam=Dan
  const cams = q.all("SELECT COALESCE(camera,'') camera, COUNT(*) n, SUM(estrelas=5) c5 FROM fotos WHERE lote_id=? GROUP BY 1 ORDER BY MIN(ordem)", l.id);
  const cam = cams.some((x) => x.camera && x.camera === req.query.cam) ? String(req.query.cam) : '';
  const c = contagem(l.id, cam);
  const fotos = q.all(`SELECT * FROM fotos WHERE lote_id=? ${cam ? 'AND camera=?' : ''} ${FILTROS[f][1]} ORDER BY ordem LIMIT ? OFFSET ?`, ...[l.id, ...(cam ? [cam] : []), POR_PAG, (pg - 1) * POR_PAG]);
  const nFiltro = f === 'todas' ? c.n : f === 'rep' ? c.rep : c[f];
  const pct = l.total ? Math.round((100 * l.analisadas) / l.total) : 0, trava = !mudavel(l);
  const url = (o) => `/lote/${l.id}?f=${o.f ?? f}${(o.cam ?? cam) ? '&cam=' + encodeURIComponent(o.cam ?? cam) : ''}${o.p > 1 ? '&p=' + o.p : ''}`;
  const tot = contagem(l.id);
  const cores = coresDoLote(l.id);
  res.send(layout(req, 'lotes', l.nome, html`
${topo(l, l.status === 'aguardando' || l.status === 'analisando' ? raw('Olhando foto <em>por foto.</em>') : raw('Sua seleção, <em>em estrelas.</em>'))}
${passos(l, 'selecao')}
${l.status === 'briefing' ? html`<div class="card"><p style="margin:0">Antes de começar, conte como deve ser esta edição.</p><p style="margin:12px 0 0"><a class="btn" href="/lote/${l.id}/detalhes">Escrever o briefing →</a></p></div>` : ''}
${l.status === 'aguardando' ? html`<div class="card"><p style="margin:0">Esperando o computador começar. Pasta: <b>${l.pasta}</b></p><p class="sub" style="font-size:13px">Deixe o programa aberto no computador onde está o HD.</p></div>` : ''}
${l.status === 'analisando' ? html`<div class="card"><div class="row" style="justify-content:space-between"><span>${l.analisadas} de ${l.total} fotos</span><b style="color:var(--gold)">${pct}%</b></div><div class="bar" style="margin-top:10px"><b style="width:${pct}%"></b></div><p class="sub" style="font-size:13px">Pode fechar esta página. As fotos aparecem aqui quando a seleção terminar.</p></div>` : ''}
${c.n && l.status !== 'analisando' ? html`
${cams.filter((x) => x.camera).length > 1 ? html`<nav class="ed-cam-tabs" aria-label="Câmeras e pastas"><a class="tab${!cam ? ' s' : ''}" href="${url({ cam: '', f: 'todas', p: 1 }).replace(/&cam=[^&]*/, '')}">Todas as câmeras <small>${tot.n} · ${tot[5]}★</small></a>${cams.filter((x) => x.camera).map((x) => html`<a class="tab${x.camera === cam ? ' s' : ''}" href="${url({ cam: x.camera, f: 'todas', p: 1 })}">${x.camera} <small>${x.n} · ${x.c5 || 0}★</small></a>`)}</nav>` : ''}
<nav class="ed-fil" aria-label="Filtrar">${Object.entries(FILTROS).map(([k, [t]]) => html`<a class="chip${k === f ? ' s' : ''}" href="${url({ f: k, p: 1 })}">${t} <b>${k === 'todas' ? c.n : k === 'rep' ? c.rep : c[k]}</b></a>`)}</nav>
<p class="sub" style="font-size:12px;margin:0 0 12px">${trava ? 'O computador está gravando. Dá para mudar de novo quando terminar.' : 'Toque nas estrelas para mudar. 5 = top, 3 = talvez, 1 = último caso.'}</p>
<div class="ed-grid">${fotos.map((x) => html`<figure class="ed-f${x.estrelas === 1 ? ' fraca' : ''}" id="f${x.id}">
<img src="/mini/${x.id}" alt="${x.arquivo}" loading="lazy" width="${x.w || 300}" height="${x.h || 200}">
<figcaption><div class="ed-nm">${cores.get(x.id) ? html`<i class="cor-p" style="background:${CORES_HEX[cores.get(x.id)]}" title="${cores.get(x.id)}"></i>` : ''}${x.arquivo}</div>${x.motivo ? html`<div class="ed-mot">${x.motivo}</div>` : ''}
<form method="post" action="/foto/${x.id}" class="ed-rate" data-sl>${[5, 3, 1].map((n) => html`<button name="estrelas" value="${n}" class="${x.estrelas === n ? 'on' : ''}" aria-pressed="${x.estrelas === n ? 'true' : 'false'}"${trava ? raw(' disabled') : ''}>${n} ★</button>`)}<input type="hidden" name="volta" value="${url({ p: pg })}#f${x.id}"></form>
</figcaption></figure>`)}</div>
${nFiltro > POR_PAG ? html`<div class="row" style="justify-content:center;margin:18px 0">${pg > 1 ? html`<a class="btn o xs" href="${url({ p: pg - 1 })}">← Anteriores</a>` : ''}<span class="sub">Página ${pg} de ${Math.ceil(nFiltro / POR_PAG)}</span>${pg * POR_PAG < nFiltro ? html`<a class="btn o xs" href="${url({ p: pg + 1 })}">Próximas →</a>` : ''}</div>` : ''}
${['selecao', 'edicao', 'revisao', 'entregue', 'pronto', 'erro'].includes(l.status) ? html`<div class="card ed-acao"><h2>Seleção pronta? <em>Aprove e vá para a edição.</em></h2>
<form method="post" action="/lote/${l.id}/selecionar">
<div class="ed-et">${Object.entries(ETAPA).map(([k, t]) => html`<label class="chip${l.etapa === k ? ' s' : ''}"><input type="radio" name="etapa" value="${k}"${l.etapa === k ? raw(' checked') : ''}> ${t}</label>`)}</div>
<label class="row" style="gap:10px;margin:6px 0 16px;font-size:14px"><input type="checkbox" name="incluir3" value="1"${l.incluir3 ? raw(' checked') : ''}> Editar também as de 3 estrelas (${tot[3]} fotos)</label>
<button class="btn">${l.status === 'selecao' ? 'Aprovar a seleção' : 'Atualizar a seleção'} de todas as câmeras (${tot[5]}${l.incluir3 ? ` + ${tot[3]}` : ''} fotos) →</button></form></div>` : ''}` : ''}
${raw(CSS)}${raw(JS)}`));
});

// Galerias: uma pasta por álbum no disco ("casal--album"). Na tela, tudo de um casal aparece junto num álbum só.
const bonito = (n) => String(n).replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const ORDEM_ALBUNS = ['preparacao', 'casal', 'cristo'];
const dirsGaleria = () => (fs.existsSync(GALERIA) ? fs.readdirSync(GALERIA).filter((n) => fs.statSync(path.join(GALERIA, n)).isDirectory()) : []);
const jpgsDe = (n) => fs.readdirSync(path.join(GALERIA, n)).filter((a) => /\.jpg$/.test(a)).sort();
// fotos de um nome: uma pasta com esse nome, ou todas as pastas "nome--*" (álbum único do casal)
function fotosDe(nome) {
  let albs = dirsGaleria().filter((n) => n === nome);
  if (!albs.length) albs = dirsGaleria().filter((n) => n.startsWith(nome + '--'));
  const pos = (n) => { const i = ORDEM_ALBUNS.findIndex((o) => n.includes(o)); return i < 0 ? 99 : i; };
  albs.sort((x, y) => pos(x) - pos(y) || x.localeCompare(y));
  const out = [];
  for (const alb of albs) for (const arq of jpgsDe(alb)) {
    const f = path.join(GALERIA, alb, arq);
    out.push({ alb, arq, secao: alb.includes('--') ? bonito(alb.split('--')[1]) : '', arquivo: f, v: Math.round(fs.statSync(f).mtimeMs / 1000), nome: `${alb.includes('--') ? alb.split('--')[1] + '/' : ''}${arq}` });
  }
  return out;
}
const urlF = (f, w) => `/galeria/${f.alb}/${f.arq}?v=${f.v}${w ? '&w=' + w : ''}`;
router.get('/galerias', (req, res) => {
  const casais = new Map();
  for (const n of dirsGaleria().sort()) {
    const casal = n.includes('--') ? n.split('--')[0] : n;
    if (!jpgsDe(n).length) continue;
    casais.set(casal, true);
  }
  const lista = [...casais.keys()].map((c) => ({ c, fs: fotosDe(c) })).filter((x) => x.fs.length);
  res.send(layout(req, 'galerias', 'Galerias', html`<div class="eyebrow">Galerias</div><h1>Uma galeria <em>por casal.</em></h1>
${lista.length ? html`<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:14px;margin-top:18px">${lista.map((x) => html`<a href="/galeria/${x.c}" style="text-decoration:none;color:inherit"><img src="${urlF(x.fs[0], 480)}" alt="" loading="lazy" decoding="async" style="width:100%;aspect-ratio:3/2;object-fit:cover;border-radius:10px;display:block;background:#222"><div style="margin-top:8px"><b>${bonito(x.c)}</b> <span class="sub">${x.fs.length} fotos</span></div></a>`)}</div>` : html`<p class="sub">Ainda não há galerias.</p>`}`));
});
router.get('/galeria/:nome', (req, res, next) => {
  const nome = nomeG(req.params.nome), fotos = nome ? fotosDe(nome) : [];
  if (!fotos.length) return next();
  const secoes = [...new Set(fotos.map((f) => f.secao))];
  res.send(layout(req, 'galerias', `Galeria ${nome}`, html`<h1><em>${bonito(nome)}</em></h1>
<div class="row" style="gap:10px;flex-wrap:wrap;margin:0 0 14px"><a class="btn" href="/galeria/${nome}/slides">▶ Ver em slides</a><a class="btn o" href="/galeria/${nome}/todas.zip">⬇ Baixar todas (.zip)</a><span class="sub">${fotos.length} fotos</span></div>
${secoes.length > 1 ? html`<nav class="row" style="gap:8px;flex-wrap:wrap;margin:0 0 14px">${secoes.map((sc, i) => html`<a class="chip" href="#s${i}">${sc || 'Fotos'}</a>`)}</nav>` : ''}
${secoes.map((sc, i) => html`${secoes.length > 1 ? html`<h2 id="s${i}" style="margin:22px 0 10px">${sc || 'Fotos'}</h2>` : ''}
<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px">${fotos.map((f, k) => ({ f, k })).filter((x) => x.f.secao === sc).map(({ f, k }) => html`<figure style="margin:0"><a href="/galeria/${nome}/slides?i=${k}"><img src="${urlF(f, 480)}" alt="${f.arq}" loading="lazy" decoding="async" width="480" height="320" style="width:100%;aspect-ratio:3/2;object-fit:cover;border-radius:8px;display:block;background:#222"></a><a class="btn o xs" style="width:100%;margin-top:5px;text-align:center" href="${urlF(f)}&baixar=1" download="${f.arq}">⬇ Baixar</a></figure>`)}</div>`)}
<p class="sub" style="font-size:12px;margin-top:14px">No iPhone: o arquivo vai para o app Arquivos. Para salvar nas Fotos, toque na foto e segure o dedo nela. O .zip também abre no app Arquivos.</p>`));
});
router.get('/galeria/:nome/slides', (req, res, next) => {
  const nome = nomeG(req.params.nome), fotos = nome ? fotosDe(nome) : [];
  if (!fotos.length) return next();
  const L = fotos.map((f) => ({ m: urlF(f, 1600), o: urlF(f) + '&baixar=1', s: f.secao }));
  res.type('html').send(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Slides ${nome}</title>
<style>html,body{margin:0;height:100%;background:#000;color:#fff;font-family:system-ui,sans-serif;overflow:hidden;-webkit-user-select:none;user-select:none}
#v{position:fixed;inset:0;display:flex;align-items:center;justify-content:center}#v img{max-width:100vw;max-height:100vh;max-height:100dvh;object-fit:contain;transition:opacity .25s}
#b{position:fixed;left:0;right:0;bottom:calc(env(safe-area-inset-bottom) + 14px);display:flex;gap:10px;justify-content:center;align-items:center;font-size:14px;opacity:.85}
#b button,#b a{background:rgba(255,255,255,.18);border:0;color:#fff;border-radius:20px;padding:10px 16px;font-size:15px;text-decoration:none}#c{min-width:70px;text-align:center}#t{position:fixed;top:calc(env(safe-area-inset-top) + 10px);left:0;right:0;text-align:center;font-size:13px;opacity:.7}</style></head><body>
<div id="t"></div><div id="v"><img id="i" alt=""></div><div id="b"><a href="/galeria/${nome}">▦</a><button id="p">◀</button><span id="c"></span><button id="n">▶</button><button id="a">⏸</button><a id="d" download>⬇</a></div>
<script>(function(){var L=${JSON.stringify(L)},k=Math.max(0,Math.min(L.length-1,+(new URLSearchParams(location.search).get('i'))||0)),play=true,t=null,i=document.getElementById('i'),c=document.getElementById('c'),tt=document.getElementById('t');
function pre(n){for(var j=1;j<=2;j++){var x=new Image();x.src=L[(n+j)%L.length].m}}
function ir(n){k=(n+L.length)%L.length;i.style.opacity=.25;i.src=L[k].m;c.textContent=(k+1)+' / '+L.length;tt.textContent=L[k].s;document.getElementById('d').href=L[k].o;pre(k)}
i.onload=function(){i.style.opacity=1};
function arma(){clearInterval(t);if(play)t=setInterval(function(){ir(k+1)},4000)}
document.getElementById('n').onclick=function(e){e.stopPropagation();ir(k+1);arma()};document.getElementById('p').onclick=function(e){e.stopPropagation();ir(k-1);arma()};
document.getElementById('d').onclick=function(e){e.stopPropagation()};
document.getElementById('a').onclick=function(e){e.stopPropagation();play=!play;this.textContent=play?'⏸':'▶▶';arma()};
document.getElementById('v').onclick=function(e){ir(e.clientX<innerWidth/3?k-1:k+1);arma()};
var x0=null;document.getElementById('v').addEventListener('touchstart',function(e){x0=e.touches[0].clientX},{passive:true});document.getElementById('v').addEventListener('touchend',function(e){if(x0==null)return;var d=e.changedTouches[0].clientX-x0;x0=null;if(Math.abs(d)>50){ir(d<0?k+1:k-1);arma();e.preventDefault()}});
document.onkeydown=function(e){if(e.key==='ArrowRight')ir(k+1);if(e.key==='ArrowLeft')ir(k-1)};
play=!new URLSearchParams(location.search).has('i');ir(k);arma()})()</script></body></html>`);
});
// ZIP sem compressão (JPG já é comprimido): cabeçalho local + dados de cada foto e diretório central no fim
function zipar(res, itens, nomeZip) {
  res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${nomeZip}"` });
  const central = []; let pos = 0;
  const enviar = (b) => { res.write(b); pos += b.length; };
  for (const it of itens) {
    const dados = fs.readFileSync(it.arquivo), nm = Buffer.from(it.nome), crc = zlib.crc32(dados);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(0, 8); h.writeUInt16LE(0, 10); h.writeUInt16LE(0x21, 12);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(dados.length, 18); h.writeUInt32LE(dados.length, 22); h.writeUInt16LE(nm.length, 26); h.writeUInt16LE(0, 28);
    central.push({ nm, crc, tam: dados.length, off: pos });
    enviar(h); enviar(nm); enviar(dados);
  }
  const ini = pos;
  for (const c of central) {
    const h = Buffer.alloc(46); h.writeUInt32LE(0x02014b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(20, 6); h.writeUInt16LE(0x0800, 8); h.writeUInt16LE(0, 10); h.writeUInt16LE(0, 12); h.writeUInt16LE(0x21, 14);
    h.writeUInt32LE(c.crc, 16); h.writeUInt32LE(c.tam, 20); h.writeUInt32LE(c.tam, 24); h.writeUInt16LE(c.nm.length, 28); h.writeUInt32LE(c.off, 42);
    enviar(h); enviar(c.nm);
  }
  const fim = Buffer.alloc(22); fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(central.length, 8); fim.writeUInt16LE(central.length, 10); fim.writeUInt32LE(pos - ini, 12); fim.writeUInt32LE(ini, 16);
  res.end(fim);
}
router.get('/galeria/:nome/todas.zip', (req, res, next) => {
  const nome = nomeG(req.params.nome), fotos = nome ? fotosDe(nome) : [];
  if (!fotos.length) return next();
  zipar(res, fotos.map((f) => ({ arquivo: f.arquivo, nome: f.nome })), `${nome}.zip`);
});
// foto original, ou versão leve (?w=480 miniatura, ?w=1600 tela) guardada em cache no disco
router.get('/galeria/:nome/:arq', async (req, res, next) => {
  const nome = nomeG(req.params.nome), arq = String(req.params.arq);
  if (!nome || !/^[\w-]+\.jpg$/.test(arq)) return next();
  const f = path.join(GALERIA, nome, arq); if (!fs.existsSync(f)) return next();
  const w = [480, 1600].includes(Number(req.query.w)) ? Number(req.query.w) : 0;
  const cabec = { 'Cache-Control': 'private, max-age=31536000, immutable' }; // o endereço muda (?v=) quando a foto é trocada
  if (req.query.baixar) cabec['Content-Disposition'] = `attachment; filename="${arq}"`;
  if (!w) return res.set(cabec).type('jpg').sendFile(f);
  try {
    const cache = path.join(DATA_DIR, 'galeria-cache', nome); fs.mkdirSync(cache, { recursive: true });
    const m = fs.statSync(f).mtimeMs, alvo = path.join(cache, `${w}-${Math.round(m)}-${arq}`);
    if (!fs.existsSync(alvo)) await sharp(fs.readFileSync(f)).rotate().resize(w, w, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: w > 600 ? 82 : 72, mozjpeg: true }).toFile(alvo);
    res.set(cabec).type('jpg').sendFile(alvo);
  } catch { res.set(cabec).type('jpg').sendFile(f); }
});
router.get('/mini/:id', async (req, res, next) => {
  const x = q.get('SELECT thumb, depois, depois_pb, final, rb, aj, luz_auto FROM fotos WHERE id=?', Number(req.params.id) || 0);
  const noPreset = /^(p\d+)(b?)$/.exec(req.query.v || '');
  let t = req.query.v === 'final' ? x?.final : req.query.v === 'depois' ? x?.depois : req.query.v === 'pb' ? x?.depois_pb : x?.thumb;
  if (!t || !/^[\w-]+\/[\w-]+\.jpg$/.test(t)) return next();
  if (noPreset) { const p = presetDe(noPreset[1]); if (!p) return next(); try { t = await previaPreset(x, p, !!noPreset[2]); } catch { return next(); } }
  res.set('Cache-Control', 'private, max-age=86400').type('jpg').sendFile(path.join(THUMBS, t));
});
// Miniatura com o visual do preset: a mesma tabela de cor, branco e luz que o computador usa no JPG final. Fica guardada em disco.
const TABELAS = new Map(), LADO_TAB = 33;
async function previaPreset(x, p, pb) {
  const origem = path.join(THUMBS, x.thumb), chave = sha(['calor-2', p.id, p.versao, pb, x.rb, x.aj, x.luz_auto, fs.statSync(origem).mtimeMs].join('|')).slice(0, 10);
  const nome = x.thumb.replace(/\.jpg$/, `-p${p.id}${pb ? 'b' : ''}-${chave}.jpg`), destino = path.join(THUMBS, nome);
  if (fs.existsSync(destino)) return nome;
  const kt = `${p.id}|${p.versao}|${pb}`;
  if (!TABELAS.has(kt)) { if (TABELAS.size >= 8) TABELAS.delete(TABELAS.keys().next().value); TABELAS.set(kt, tabela(p.dados, LADO_TAB, { pb })); }
  const { data, info } = await sharp(origem).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const g = ganhosPreset(x.rb ? { rb: x.rb, aj: x.aj } : null);
  const px = aplicarTabela(data, TABELAS.get(kt), LADO_TAB, { r: g.r, b: g.b, ev: luzDoPreset(p.dados, x.luz_auto) });
  const tmp = `${destino}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await sharp(px, { raw: { width: info.width, height: info.height, channels: 3 } }).jpeg({ quality: 76, mozjpeg: true }).toFile(tmp);
  fs.renameSync(tmp, destino);
  return nome;
}

const fotoOu404 = (req) => q.get('SELECT f.*, l.status FROM fotos f JOIN lotes l ON l.id=f.lote_id WHERE f.id=?', Number(req.params.id) || 0);
router.post('/foto/:id', (req, res, next) => {
  const x = fotoOu404(req); if (!x) return next();
  const n = Number(req.body.estrelas);
  if (![1, 3, 5].includes(n)) return res.status(400).send('Estrelas inválidas.');
  if (x.status === 'aprovado') return res.status(409).send('O computador está gravando este lote. Tente de novo quando terminar.');
  q.run('UPDATE fotos SET estrelas=?, mudou_por=? WHERE id=?', n, req.user.nome, x.id);
  if (req.get('x-sel') === '1') return res.json({ ok: true, ...contagem(x.lote_id) });
  const v = String(req.body.volta || '');
  res.redirect(v.startsWith(`/lote/${x.lote_id}?`) ? v : `/lote/${x.lote_id}`);
});

router.post('/lote/:id/selecionar', (req, res, next) => {
  const l = loteOu404(req); if (!l) return next();
  if (!['selecao', 'edicao', 'revisao', 'entregue', 'pronto', 'erro'].includes(l.status)) return back(res, `/lote/${l.id}`, '', 'A seleção ainda não terminou ou o computador está trabalhando.');
  const etapa = ETAPA[req.body.etapa] ? req.body.etapa : 'previa';
  q.run("UPDATE lotes SET status='edicao', etapa=?, incluir3=?, selecionado_por=?, msg='' WHERE id=?", etapa, req.body.incluir3 ? 1 : 0, req.user.nome, l.id);
  back(res, `/lote/${l.id}/edicao`, 'Seleção aprovada. Escolha o estilo e mande o computador editar.');
});

// ---------- 2. Edição ----------
const POR_PAG_ED = 60;
router.get('/lote/:id/edicao', (req, res, next) => {
  const l = loteOu404(req); if (!l) return next();
  if (!EM_EDICAO.includes(l.status)) return back(res, `/lote/${l.id}`, '', 'Primeiro aprove a seleção.');
  const pg = Math.max(1, Number(req.query.p) || 1), total = q.get(`SELECT COUNT(*) n FROM fotos WHERE ${naEdicao(l)}`).n;
  const fotos = q.all(`SELECT * FROM fotos WHERE ${naEdicao(l)} ORDER BY ordem LIMIT ? OFFSET ?`, POR_PAG_ED, (pg - 1) * POR_PAG_ED);
  const ajustadas = q.get(`SELECT COUNT(*) n FROM fotos WHERE ${naEdicao(l)} AND (exp!=0 OR temp!=0 OR pb IS NOT NULL)`).n;
  const trava = !mudavel(l), pbLote = l.estilo === 'pb', revisar = ['revisao', 'entregue', 'entregar'].includes(l.status);
  const pre = presetDe(l.estilo), master = req.user.papel === 'master', vCor = pre ? `p${pre.id}&r=${pre.versao}.2` : 'depois', vPb = pre ? `p${pre.id}b&r=${pre.versao}.2` : 'pb';
  const nCenas = q.get(`SELECT COUNT(DISTINCT cena) n FROM fotos WHERE ${naEdicao(l)}`).n, semCena = q.get(`SELECT COUNT(*) n FROM fotos WHERE ${naEdicao(l)} AND rb IS NULL`).n;
  const limpas = q.get(`SELECT COUNT(*) n FROM fotos WHERE ${naEdicao(l)} AND limpezas!='' AND limpar=1`).n;
  res.send(layout(req, 'lotes', `${l.nome} · Edição`, html`
${topo(l, revisar ? raw('Revise a edição <em>e aprove.</em>') : raw('A edição, <em>foto por foto.</em>'))}
${passos(l, 'edicao')}
<div class="card ed-estilo"><div><h2>Estilo do lote</h2><p class="sub" style="margin:0;font-size:13px">${ETAPA[l.etapa] || 'Prévia'} · ${total} fotos${ajustadas ? ` · ${ajustadas} com ajuste próprio` : ''}${nCenas ? ` · ${nCenas} cena${nCenas > 1 ? 's' : ''} de luz` : ''}</p></div>
<form method="post" action="/lote/${l.id}/estilo" class="ed-et">${estilosPara(l).map(([k, t]) => html`<button name="estilo" value="${k}" class="chip${l.estilo === k ? ' s' : ''}"${trava ? raw(' disabled') : ''}>${t}</button>`)}</form>
${master ? html`<details class="ed-pre"><summary>Adicionar um preset do Lightroom</summary>
<p class="sub">Escolha o arquivo .xmp do preset. Ele vira um estilo aqui, para qualquer lote. Enviar outro com o mesmo nome atualiza o estilo.</p>
<div class="row" style="gap:10px;flex-wrap:wrap"><input type="file" id="pre-arq" accept=".xmp" aria-label="Arquivo .xmp do preset"><button type="button" class="btn xs" id="pre-env" data-lote="${l.id}">Adicionar</button>
${pre?.ativo ? html`<form method="post" action="/presets/${pre.id}/tirar"><input type="hidden" name="lote" value="${l.id}"><button class="btn o xs">Tirar “${pre.nome}” da lista</button></form>` : ''}</div>
<p class="sub" id="pre-st" role="status"></p></details>` : ''}</div>
${pre ? html`<p class="sub" style="font-size:12px;margin:14px 0 0">Neste estilo, as cores vêm do preset. O computador acerta só o branco e a luz, iguais para a cena inteira, com um limite para não estourar o vestido nem passar do ponto no calor.${semCena ? ` ${semCena} foto(s) foram lidas antes desta função: para juntar por cena, clique em “Iniciar operação de novo” no briefing.` : ''}</p>` : ''}
<p class="sub" style="font-size:12px;margin:14px 0 12px">${revisar ? html`Este é o JPG editado de verdade${limpas ? `, com limpeza em ${limpas} fotos` : ''}. Arraste a linha para comparar. Mude luz, cor, P&B ou a limpeza nas que precisar e peça para refazer.` : 'Arraste a linha para comparar. O depois aqui é uma prévia rápida: a edição de verdade (com a limpeza) é feita pelo computador quando você mandar editar.'}</p>
<div class="ed-grid ed-grid-l">${fotos.map((x) => { const pb = x.pb != null ? !!x.pb : pbLote; return html`<figure class="ed-f ed-e" id="f${x.id}" data-id="${x.id}" data-cena="${x.cena || ''}" data-exp="${x.exp || 0}" data-temp="${x.temp || 0}" data-pb="${pb ? 1 : 0}" data-pbl="${pbLote ? 1 : 0}" data-pbm="${x.pb != null ? (x.pb ? 1 : 0) : ''}" data-areas="${areasLimpas(x.areas).length ? JSON.stringify(areasLimpas(x.areas)) : ''}" data-dc="/mini/${x.id}?v=${revisar && x.final ? 'final' : vCor}" data-dp="/mini/${x.id}?v=${revisar && x.final ? 'final' : vPb}">
<div class="cmp" style="--x:50%"><img src="/mini/${x.id}" alt="${x.arquivo}, antes" loading="lazy" width="${x.w || 300}" height="${x.h || 200}">
<div class="cmp-d"><img src="/mini/${x.id}?v=${revisar && x.final ? 'final' : pb ? vPb : vCor}" alt="${x.arquivo}, depois" loading="lazy" width="${x.w || 300}" height="${x.h || 200}"><span class="tint"></span></div>
<span class="cmp-l" aria-hidden="true"></span><em class="cmp-a">Antes</em><em class="cmp-b">Depois</em>
<input type="range" min="0" max="100" value="50" aria-label="Comparar antes e depois de ${x.arquivo}"></div>
<figcaption><div class="ed-nm">${x.arquivo} · ${'★'.repeat(x.estrelas)}${x.cena ? ` · Cena ${x.cena}` : ''}</div>
<div class="aj"><span>Luz</span><button type="button" data-a="exp" data-d="-0.1" aria-label="Menos luz"${trava ? raw(' disabled') : ''}>−</button><output data-o="exp"></output><button type="button" data-a="exp" data-d="0.1" aria-label="Mais luz"${trava ? raw(' disabled') : ''}>+</button></div>
<div class="aj"><span>Cor</span><button type="button" data-a="temp" data-d="-5" aria-label="Mais fria"${trava ? raw(' disabled') : ''}>Fria</button><output data-o="temp"></output><button type="button" data-a="temp" data-d="5" aria-label="Mais quente"${trava ? raw(' disabled') : ''}>Quente</button></div>
<div class="aj"><span>P&amp;B</span><button type="button" data-a="pb" class="tg${pb ? ' on' : ''}" aria-pressed="${pb ? 'true' : 'false'}"${trava ? raw(' disabled') : ''}>${pb ? 'Sim' : 'Não'}</button><button type="button" data-a="zerar" class="zr"${trava ? raw(' disabled') : ''}>Desfazer</button></div>
<div class="aj"><span>Ajuste</span><button type="button" data-a="copiar" class="cp"${trava ? raw(' disabled') : ''}>Copiar</button></div>
<div class="aj"><span>Tirar</span><button type="button" data-a="marcar"${trava ? raw(' disabled') : ''}>✂ Marcar área</button><button type="button" data-a="desmarcar" class="zr"${trava ? raw(' disabled') : ''}>Apagar marcas</button><small class="sub mk-n" style="grid-column:1/5;font-size:12px"></small></div>
${x.limpezas ? html`<div class="aj"><span>Limpo</span><button type="button" data-a="limpar" class="tg${x.limpar ? ' on' : ''}" aria-pressed="${x.limpar ? 'true' : 'false'}" data-l="${x.limpar ? 1 : 0}"${trava ? raw(' disabled') : ''}>${x.limpar ? 'Sim' : 'Não'}</button><small class="sub" style="grid-column:3/5;font-size:12px">${x.limpezas}</small></div>` : ''}
</figcaption></figure>`; })}</div>
<div class="ed-colar" id="ed-colar" data-lote="${l.id}" data-total="${total}" role="region" aria-label="Colar ajuste" hidden><div><b id="cl-nome"></b><small class="sub" id="cl-st" role="status">Toque em Colar nas fotos ou use os botões.</small></div>
<div class="cl-o"><label><input type="checkbox" value="luz" checked> Luz</label><label><input type="checkbox" value="cor" checked> Cor</label><label><input type="checkbox" value="pb"> P&amp;B</label></div>
<div class="cl-b"><button type="button" class="btn o xs" data-p="cena">Colar na cena</button><button type="button" class="btn o xs" data-p="todas">Colar em todas</button><button type="button" class="btn xs" data-p="fim">Pronto</button></div></div>
${total > POR_PAG_ED ? html`<div class="row" style="justify-content:center;margin:18px 0">${pg > 1 ? html`<a class="btn o xs" href="/lote/${l.id}/edicao?p=${pg - 1}">← Anteriores</a>` : ''}<span class="sub">Página ${pg} de ${Math.ceil(total / POR_PAG_ED)}</span>${pg * POR_PAG_ED < total ? html`<a class="btn o xs" href="/lote/${l.id}/edicao?p=${pg + 1}">Próximas →</a>` : ''}</div>` : ''}
${l.status === 'edicao' ? html`<div class="card ed-acao"><h2>Estilo certo? <em>Mande o computador editar.</em></h2>
<p class="sub" style="font-size:13px;margin:0 0 14px">O computador revela os ${total} RAW no estilo escolhido, limpa lixeira, tripé e fita zebrada e gera os JPG (${l.etapa === 'completa' ? '4500 px, nomes ' + l.iniciais + '-1…' : '4000 px, nomes ' + l.iniciais + '1…'}). Depois você revisa aqui antes de enviar.</p>
<form method="post" action="/lote/${l.id}/enviar"><button class="btn">Editar as ${total} fotos →</button></form></div>` : ''}
${l.status === 'aprovado' || l.status === 'entregar' ? html`<div class="card ed-acao"><h2>${l.status === 'aprovado' ? 'O computador está editando.' : 'Enviando para o drive.'}</h2><p class="sub" style="font-size:13px;margin:0">${l.total ? `${l.analisadas} de ${l.total}` : ''} Pode fechar esta página.</p></div>` : ''}
${l.status === 'revisao' ? html`<div class="card ed-acao"><h2>Edição aprovada? <em>Envie para o drive.</em></h2>
<p class="sub" style="font-size:13px;margin:0 0 14px">Mudou alguma foto? Clique em <b>Refazer</b> e o computador edita de novo com os seus ajustes. Tudo certo? As fotos vão para a pasta <b>${nomePasta(l)}</b> no drive de entrega.</p>
<div class="row" style="gap:10px;flex-wrap:wrap"><form method="post" action="/lote/${l.id}/enviar"><button class="btn o">Refazer com meus ajustes</button></form>
<form method="post" action="/lote/${l.id}/entregar"><button class="btn">Aprovar e enviar ao drive (${total} fotos) →</button></form></div></div>` : ''}
${l.status === 'entregue' ? html`<div class="card ed-acao"><h2>Entregue <em>no drive.</em></h2><p style="margin:0 0 12px">${l.link ? html`<a href="${l.link}" target="_blank" rel="noopener">Abrir a pasta ${nomePasta(l)} →</a>` : ''}</p>
<form method="post" action="/lote/${l.id}/reabrir"><button class="btn o xs">Editar de novo</button></form></div>` : ''}
${l.status === 'pronto' ? html`<div class="card ed-acao"><h2>Pronto no <em>Lightroom.</em></h2>
<form method="post" action="/lote/${l.id}/reabrir"><button class="btn o">Editar de novo</button></form></div>` : ''}
${raw(CSS)}${raw(JS)}${raw(JS_EDICAO)}`));
});

router.post('/lote/:id/estilo', (req, res, next) => {
  const l = loteOu404(req); if (!l) return next();
  if (!mudavel(l)) return back(res, `/lote/${l.id}/edicao`, '', 'O computador está gravando. Espere terminar.');
  const nomes = Object.fromEntries(estilosPara(l)), e = Object.hasOwn(nomes, req.body.estilo || '') ? req.body.estilo : 'cor';
  q.run('UPDATE lotes SET estilo=? WHERE id=?', e, l.id);
  q.run('UPDATE fotos SET pb=NULL WHERE lote_id=?', l.id); // o estilo novo vale para todas; o P&B de cada foto recomeça
  back(res, `/lote/${l.id}/edicao`, `Estilo: ${nomes[e]}.`);
});

// Preset do Lightroom enviado pelo site (o texto do .xmp vai no corpo do pedido)
router.post('/presets', express.text({ type: 'text/plain', limit: '3mb' }), (req, res) => {
  if (req.user.papel !== 'master') return res.status(403).json({ erro: 'Só o master adiciona presets.' });
  let p; try { p = lerPreset(req.body, req.query.nome); } catch (e) { return res.status(400).json({ erro: e.message }); }
  q.run('INSERT INTO presets(nome, dados, criado_por) VALUES(?,?,?) ON CONFLICT(nome) DO UPDATE SET dados=excluded.dados, versao=presets.versao+1, ativo=1', p.nome, JSON.stringify(p), req.user.nome);
  res.json({ ok: true, estilo: 'p' + q.get('SELECT id FROM presets WHERE nome=?', p.nome).id, nome: p.nome });
});
// Sai da lista de estilos; os lotes que já usam continuam com ele
router.post('/presets/:id/tirar', (req, res) => {
  if (req.user.papel !== 'master') return res.status(403).send('Só o master pode fazer isso.');
  q.run('UPDATE presets SET ativo=0 WHERE id=?', Number(req.params.id) || 0);
  back(res, `/lote/${Number(req.body.lote) || 0}/edicao`, 'Preset fora da lista. Os lotes que já usam continuam com ele.');
});

// Colar o ajuste de uma foto (luz, cor e/ou P&B) em outra, na cena inteira ou em todas as da edição
router.post('/lote/:id/colar', (req, res, next) => {
  const l = loteOu404(req); if (!l) return next();
  if (!mudavel(l)) return res.status(409).json({ erro: 'O computador está gravando este lote.' });
  const o = String(req.body.o || '').split(','), sets = [], vals = [];
  if (o.includes('luz')) { sets.push('exp=?'); vals.push(limExp(req.body.exp)); }
  if (o.includes('cor')) { sets.push('temp=?'); vals.push(limTemp(req.body.temp)); }
  if (o.includes('pb')) { sets.push('pb=?'); vals.push(req.body.pb === '1' ? 1 : 0); }
  const onde = req.body.para === 'todas' ? ['', []] : req.body.para === 'cena' ? [' AND cena=?', [Number(req.body.cena) || 0]] : [' AND id=?', [Number(req.body.foto) || 0]];
  if (!sets.length) return res.status(400).json({ erro: 'Escolha o que colar: luz, cor ou P&B.' });
  const r = q.run(`UPDATE fotos SET ${sets.join(', ')}, editou_por=? WHERE ${naEdicao(l)}${onde[0]}`, ...vals, req.user.nome, ...onde[1]);
  res.json({ ok: true, n: Number(r.changes) });
});

router.post('/foto/:id/edicao', (req, res, next) => {
  const x = fotoOu404(req); if (!x) return next();
  if (x.status === 'aprovado') return res.status(409).json({ erro: 'O computador está gravando este lote.' });
  const pb = req.body.pb === '1' ? 1 : req.body.pb === '0' ? 0 : null;
  const limpar = req.body.limpar === '0' ? 0 : 1;
  q.run('UPDATE fotos SET exp=?, temp=?, pb=?, limpar=?, editou_por=? WHERE id=?', limExp(req.body.exp), limTemp(req.body.temp), pb, limpar, req.user.nome, x.id);
  res.json({ ok: true });
});

// Áreas que o Lucas marcou para o computador tirar da foto: [[x0,y0,x1,y1],...] de 0 a 1
const areasLimpas = (txt) => { try { const a = JSON.parse(txt); if (!Array.isArray(a)) return []; return a.slice(0, 8).map((c) => (Array.isArray(c) && c.length === 4 ? c.map((v) => Math.max(0, Math.min(1, Number(v) || 0))) : null)).filter((c) => c && c[2] - c[0] > 0.005 && c[3] - c[1] > 0.005).map((c) => c.map((v) => Math.round(v * 1000) / 1000)); } catch { return []; } };
router.post('/foto/:id/areas', (req, res, next) => {
  const x = fotoOu404(req); if (!x) return next();
  if (x.status === 'aprovado') return res.status(409).json({ erro: 'O computador está gravando este lote.' });
  const a = areasLimpas(req.body.areas);
  q.run('UPDATE fotos SET areas=?, limpar=1, editou_por=? WHERE id=?', a.length ? JSON.stringify(a) : '', req.user.nome, x.id);
  res.json({ ok: true, areas: a });
});

router.post('/lote/:id/enviar', (req, res, next) => {
  const l = loteOu404(req); if (!l) return next();
  if (!['edicao', 'revisao'].includes(l.status)) return back(res, `/lote/${l.id}/edicao`, '', 'Este lote não está na edição.');
  q.run("UPDATE lotes SET status='aprovado', total=0, analisadas=0, enviado_at=CURRENT_TIMESTAMP, enviado_por=?, msg='' WHERE id=?", req.user.nome, l.id);
  back(res, `/lote/${l.id}/edicao`, 'O computador começou a editar. As fotos editadas aparecem aqui para você revisar.');
});
router.post('/lote/:id/entregar', (req, res, next) => {
  const l = loteOu404(req); if (!l) return next();
  if (l.status !== 'revisao') return back(res, `/lote/${l.id}/edicao`, '', 'Primeiro revise a edição.');
  q.run("UPDATE lotes SET status='entregar', total=0, analisadas=0, aprovado_por=?, msg='' WHERE id=?", req.user.nome, l.id);
  back(res, `/lote/${l.id}/edicao`, 'Aprovado. O computador está enviando as fotos para o drive.');
});
router.post('/lote/:id/reabrir', (req, res, next) => {
  const l = loteOu404(req); if (!l) return next();
  if (!['pronto', 'erro', 'entregue'].includes(l.status)) return back(res, `/lote/${l.id}/edicao`, '', 'Este lote ainda não terminou.');
  q.run("UPDATE lotes SET status='edicao', msg='' WHERE id=?", l.id);
  back(res, `/lote/${l.id}/edicao`, 'Pode editar de novo.');
});

// ======================= API do programa do computador =======================
export const api = express.Router();
api.use(express.json({ limit: '30mb' }));
api.use((req, res, next) => {
  if (!chaveOk(req)) return res.status(401).json({ erro: 'Chave do computador inválida. Gere uma nova na página Lotes.' });
  q.run("INSERT INTO meta(k,v) VALUES('pc_visto',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", String(Date.now()));
  next();
});
const loteDe = (req, res) => { const l = q.get('SELECT * FROM lotes WHERE id=?', Number(req.params.id) || 0); if (!l) res.status(404).json({ erro: 'Lote não encontrado' }); return l; };

// O que o computador tem para fazer: lotes para selecionar e lotes enviados para gravar no Lightroom
api.get('/trabalho', (_req, res) => {
  const analisar = q.all("SELECT id, nome, iniciais, pasta, data_evento, detalhes FROM lotes WHERE status IN ('aguardando','analisando') ORDER BY id")
    .map(({ detalhes, ...l }) => { const d = detalhesDe({ detalhes }); return { ...l, cameras: d.cameras, pastas: d.pastas }; });
  const lote = (l) => ({
    id: l.id, nome: l.nome, iniciais: l.iniciais, pasta: l.pasta, pastas: detalhesDe(l).pastas, etapa: l.etapa, incluir3: l.incluir3, estilo: l.estilo, preset: presetDe(l.estilo)?.dados || null, data_evento: l.data_evento, pasta_drive: nomePasta(l),
    fotos: (() => { const cores = coresDoLote(l.id); return q.all('SELECT id, arquivo, estrelas, ordem, exp, temp, pb, limpar, areas, rb, gb, aj, luz_auto FROM fotos WHERE lote_id=? ORDER BY ordem', l.id).map(({ id, ...f }) => ({ ...f, cor: COR_LR[cores.get(id)] || '' })); })(),
  });
  const gravar = q.all("SELECT * FROM lotes WHERE status='aprovado' ORDER BY id").map(lote);
  const entregar = q.all("SELECT * FROM lotes WHERE status='entregar' ORDER BY id").map(lote);
  res.json({ analisar, gravar, entregar });
});

// Galeria de fotos de teste (o computador manda JPG leves; a equipe vê no celular em /galeria/<nome>)
const GALERIA = path.join(DATA_DIR, 'galeria');
const nomeG = (v) => String(v || '').replace(/[^\w-]/g, '').slice(0, 40);
api.delete('/galeria/:nome', (req, res) => {
  const nome = nomeG(req.params.nome), dir = path.join(GALERIA, nome);
  if (!nome || !fs.existsSync(dir)) return res.status(404).json({ erro: 'Galeria não encontrada.' });
  fs.rmSync(dir, { recursive: true, force: true });
  res.json({ ok: true });
});
api.post('/galeria/:nome', (req, res) => {
  const nome = nomeG(req.params.nome); if (!nome) return res.status(400).json({ erro: 'Nome inválido.' });
  const dir = path.join(GALERIA, nome); fs.mkdirSync(dir, { recursive: true });
  let n = 0;
  for (const f of (Array.isArray(req.body.fotos) ? req.body.fotos.slice(0, 20) : [])) {
    const arq = nomeG(f.nome); const buf = typeof f.base64 === 'string' ? Buffer.from(f.base64, 'base64') : null;
    if (!arq || !buf || buf[0] !== 0xff || buf[1] !== 0xd8 || buf.length > 8_000_000) continue;
    fs.writeFileSync(path.join(dir, arq + '.jpg'), buf); n++;
  }
  res.json({ ok: true, salvas: n });
});
// O computador gera um link de recuperação (30 min, uso único) para quem ficou sem entrar; a pessoa cria a própria senha nele
api.post('/recuperar', (req, res) => {
  const t = criarRecuperacao(req.body.email);
  if (!t) return res.status(404).json({ erro: 'Pessoa não encontrada.' });
  res.json({ ok: true, caminho: `/recuperar/${t}` });
});
api.post('/lotes/:id/progresso', (req, res) => {
  const l = loteDe(req, res); if (!l) return;
  const st = ['analisando', 'selecao', 'revisao', 'entregue', 'pronto', 'erro'].includes(req.body.status) ? req.body.status : l.status;
  const link = /^https:\/\/drive\.google\.com\//.test(req.body.link || '') ? String(req.body.link).slice(0, 300) : l.link;
  q.run(`UPDATE lotes SET status=?, total=?, analisadas=?, msg=?, link=?${st === 'pronto' ? ', pronto_at=CURRENT_TIMESTAMP' : ''}${st === 'entregue' ? ', entregue_at=CURRENT_TIMESTAMP' : ''} WHERE id=?`, st,
    Math.max(0, Number(req.body.total ?? l.total) || 0), Math.max(0, Number(req.body.analisadas ?? l.analisadas) || 0), String(req.body.msg ?? '').slice(0, 500), link ?? null, l.id);
  res.json({ ok: true });
});

// Fotos analisadas (até 40 por vez), com as miniaturas em JPEG (base64): antes, depois e depois em P&B
api.post('/lotes/:id/fotos', (req, res) => {
  const l = loteDe(req, res); if (!l) return;
  const fotos = Array.isArray(req.body.fotos) ? req.body.fotos.slice(0, 40) : [];
  const dir = path.join(THUMBS, String(l.id)); fs.mkdirSync(dir, { recursive: true });
  const n5 = (v) => ([1, 3, 5].includes(Number(v)) ? Number(v) : 3), num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  const med = (v, a, b) => (v == null || !Number.isFinite(Number(v)) ? null : Math.max(a, Math.min(b, Number(v))));
  const salvar = (b64, nome) => {
    if (typeof b64 !== 'string' || b64.length > 600_000) return null;
    const buf = Buffer.from(b64, 'base64');
    if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
    fs.writeFileSync(path.join(dir, nome + '.jpg'), buf); return `${l.id}/${nome}.jpg`;
  };
  for (const f of fotos) {
    const arquivo = String(f.arquivo || '').replace(/[\\/]/g, '').slice(0, 200); if (!arquivo) continue;
    const h = sha(arquivo).slice(0, 24);
    q.run(`INSERT INTO fotos(lote_id, arquivo, ordem, estrelas, estrelas_auto, motivo, grupo, grupo_n, nitidez, luz, tirada_em, w, h, thumb, depois, depois_pb, camera, cena, rb, gb, aj, luz_auto) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(lote_id, arquivo) DO UPDATE SET ordem=excluded.ordem, camera=excluded.camera, estrelas=CASE WHEN fotos.mudou_por IS NULL THEN excluded.estrelas ELSE fotos.estrelas END,
      estrelas_auto=excluded.estrelas_auto, motivo=excluded.motivo, grupo=excluded.grupo, grupo_n=excluded.grupo_n, nitidez=excluded.nitidez, luz=excluded.luz,
      cena=excluded.cena, rb=excluded.rb, gb=excluded.gb, aj=excluded.aj, luz_auto=excluded.luz_auto, tirada_em=excluded.tirada_em, w=excluded.w, h=excluded.h, thumb=COALESCE(excluded.thumb, fotos.thumb), depois=COALESCE(excluded.depois, fotos.depois), depois_pb=COALESCE(excluded.depois_pb, fotos.depois_pb)`,
    l.id, arquivo, Number(f.ordem) || 0, n5(f.estrelas), n5(f.estrelas), String(f.motivo || '').slice(0, 120), Number(f.grupo) || 0, Math.max(1, Number(f.grupo_n) || 1),
    num(f.nitidez), num(f.luz), String(f.tirada_em || '').slice(0, 30) || null, Number(f.w) || null, Number(f.h) || null,
    salvar(f.miniatura, h), salvar(f.depois, h + '-d'), salvar(f.depois_pb, h + '-p'), String(f.camera || '').slice(0, 60) || null,
    med(f.cena, 1, 1e6), med(f.rb, 0.2, 5), med(f.gb, 0.2, 5), med(f.aj, 0.9, 1.1), med(f.luz_auto, -1, 1));
  }
  res.json({ ok: true, recebidas: fotos.length });
});

// As fotos editadas de verdade (miniatura do JPG final) e o que foi limpo em cada uma
api.post('/lotes/:id/finais', (req, res) => {
  const l = loteDe(req, res); if (!l) return;
  const fotos = Array.isArray(req.body.fotos) ? req.body.fotos.slice(0, 40) : [];
  const dir = path.join(THUMBS, String(l.id)); fs.mkdirSync(dir, { recursive: true });
  let n = 0;
  for (const f of fotos) {
    const arquivo = String(f.arquivo || '').replace(/[\\/]/g, '').slice(0, 200); if (!arquivo) continue;
    const b64 = typeof f.final === 'string' && f.final.length <= 900_000 ? Buffer.from(f.final, 'base64') : null;
    if (!b64 || b64[0] !== 0xff || b64[1] !== 0xd8) continue;
    const nome = `${sha(arquivo).slice(0, 24)}-f${Date.now().toString(36)}.jpg`;
    fs.writeFileSync(path.join(dir, nome), b64);
    const ant = q.get('SELECT final FROM fotos WHERE lote_id=? AND arquivo=?', l.id, arquivo)?.final;
    q.run('UPDATE fotos SET final=?, limpezas=? WHERE lote_id=? AND arquivo=?', `${l.id}/${nome}`, String(f.limpezas || '').slice(0, 200), l.id, arquivo);
    if (ant && /^[\w-]+\/[\w-]+\.jpg$/.test(ant)) fs.rm(path.join(THUMBS, ant), () => {});
    n++;
  }
  res.json({ ok: true, recebidas: n });
});

// ---------- visual ----------
const CSS = `<style>
.ed-cam-tabs{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 12px}.ed-cam-tabs .tab{border:1px solid var(--line);border-radius:12px;padding:8px 14px;text-decoration:none;color:inherit;font-weight:600;font-size:14px}.ed-cam-tabs .tab.s{border-color:var(--gold);background:color-mix(in srgb,var(--gold) 14%,transparent)}.ed-cam-tabs small{font-weight:400;opacity:.75;margin-left:4px}
.ed-det{margin:-6px 0 14px;font-size:13px;display:grid;gap:2px;white-space:pre-line}.ed-2{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px}.ed-cams{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:12px}.ed-cam{border:1px solid var(--line);border-radius:16px;padding:12px 14px;margin:0}.ed-cam legend{font-weight:700;padding:0 6px}textarea{width:100%;padding:12px 14px;border-radius:12px;border:1px solid var(--line);background:var(--bg2);color:var(--txt);font:15px Montserrat,sans-serif;resize:vertical}
.ed-wrap{display:flex;flex-wrap:wrap;gap:18px;margin-top:18px}.ed-novo{flex:999 1 420px}.ed-pc{flex:1 1 260px;align-self:flex-start}
.ed-como{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin:22px 0 4px;max-width:640px}
.ed-como div{border:1px solid var(--line);border-radius:16px;padding:12px 14px;font-weight:600;font-size:14px;background:color-mix(in srgb,var(--card) 70%,transparent)}
.ed-como b{display:inline-grid;place-items:center;width:24px;height:24px;border-radius:50%;margin-right:8px;background:linear-gradient(180deg,var(--gold2),var(--gold));color:#141210;font-size:12px}
.ed-como small{display:block;color:var(--mut);font-weight:400;font-size:12px;margin-top:4px}
.ed-lotes{display:flex;flex-direction:column}.ed-lote{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:14px 0;border-top:1px solid var(--line);color:inherit;text-decoration:none}
.ed-lote:first-child{border-top:0}.ed-lote .pill{flex:none}
.ed-topo{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-end;gap:12px;margin-bottom:14px}
.passos{display:flex;align-items:center;gap:8px;margin:0 0 20px}.passos i{flex:0 1 40px;height:1px;background:var(--line)}
@media(max-width:560px){.passos{gap:4px}.passos i{flex-basis:8px}.ps{padding:5px 10px 5px 5px;font-size:13px;gap:6px}.ps b{width:22px;height:22px}}
.ps{display:inline-flex;align-items:center;gap:8px;padding:6px 14px 6px 6px;border:1px solid var(--line);border-radius:999px;color:var(--mut);text-decoration:none;font-weight:600;font-size:14px}
.ps b{display:grid;place-items:center;width:26px;height:26px;border-radius:50%;border:1px solid var(--line);font-size:12px}
.ps.on{color:var(--txt);border-color:var(--gold)}.ps.on b,.ps.ok b{background:linear-gradient(180deg,var(--gold2),var(--gold));color:#141210;border-color:var(--gold)}.ps.ok{color:var(--txt)}
.ed-fil{display:flex;flex-wrap:wrap;margin-bottom:4px}.ed-fil .chip b{margin-left:6px;opacity:.75}
.ed-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:12px}.ed-grid-l{grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:16px}
.ed-f{margin:0;border:1px solid var(--line);border-radius:14px;overflow:hidden;background:var(--card);display:flex;flex-direction:column}
.ed-f img{width:100%;height:auto;aspect-ratio:3/2;object-fit:cover;display:block;background:rgba(127,127,127,.15)}
.ed-f.fraca>img{opacity:.55}.ed-f figcaption{padding:8px 10px 10px;display:flex;flex-direction:column;gap:6px}
.ed-nm{font-size:11px;color:var(--mut);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ed-mot{font-size:12px}
.ed-rate{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;margin-top:2px}
.ed-rate button,.aj button{min-height:40px;border-radius:10px;border:1px solid var(--line);background:none;color:var(--txt);font:600 13px Montserrat,sans-serif;cursor:pointer}
.ed-rate button.on,.aj button.on{background:linear-gradient(180deg,var(--gold2),var(--gold));color:#141210;border-color:var(--gold)}
button:disabled{cursor:default;opacity:.55}
.ed-acao{margin-top:22px}.ed-et{display:flex;flex-wrap:wrap}.ed-et input{position:absolute;opacity:0;pointer-events:none}.ed-et .chip{cursor:pointer}
.ed-estilo{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px}.ed-estilo h2{margin-bottom:4px}.ed-estilo .chip{margin-bottom:0}
/* antes e depois */
.cor-p{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:6px;vertical-align:middle}
.cmp{position:relative;overflow:hidden;touch-action:pan-y}
.cmp-d{position:absolute;inset:0;clip-path:inset(0 0 0 var(--x))}.cmp-d img{height:100%}
.cmp-d .tint{position:absolute;inset:0;mix-blend-mode:soft-light;pointer-events:none;opacity:0}
.cmp-l{position:absolute;top:0;bottom:0;left:var(--x);width:2px;margin-left:-1px;background:#fff;box-shadow:0 0 8px rgba(0,0,0,.5);pointer-events:none}
.cmp-l::after{content:'';position:absolute;top:50%;left:50%;width:30px;height:30px;margin:-15px 0 0 -15px;border-radius:50%;background:rgba(255,255,255,.92);box-shadow:0 2px 10px rgba(0,0,0,.35)}
.cmp em{position:absolute;top:8px;font:600 10px Montserrat,sans-serif;letter-spacing:.1em;text-transform:uppercase;font-style:normal;color:#fff;background:rgba(0,0,0,.45);padding:3px 7px;border-radius:99px;pointer-events:none}
.cmp-a{left:8px}.cmp-b{right:8px}
.cmp input{position:absolute;inset:0;width:100%;height:100%;opacity:0;margin:0;cursor:ew-resize;min-height:0}
.aj{display:grid;grid-template-columns:40px 64px 1fr 64px;align-items:center;gap:6px;font-size:13px}.aj span{color:var(--mut);font-weight:600}
.aj output{text-align:center;font-weight:600;font-variant-numeric:tabular-nums}
.ed-pre{flex-basis:100%;font-size:13px}.ed-pre summary{cursor:pointer;font-weight:600;min-height:32px}.ed-pre .sub{font-size:12px;margin:6px 0 10px}
.aj .cp{grid-column:2/5}.aj .cp.on{grid-column:2/5}
.ed-colar{position:sticky;bottom:12px;z-index:20;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px 18px;margin-top:16px;padding:12px 16px;border:1px solid var(--gold);border-radius:16px;background:var(--card);box-shadow:0 10px 30px rgba(0,0,0,.35)}
.ed-colar[hidden]{display:none}.ed-colar small{display:block;font-size:12px}.cl-o,.cl-b{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center}.cl-o label{display:inline-flex;align-items:center;gap:6px;min-height:40px;font-size:14px;font-weight:600}.cl-o input{width:18px;height:18px;min-height:0;margin:0;accent-color:var(--gold)}
.aj .tg{grid-column:2/3}.aj .zr{grid-column:3/5;font-size:12px;color:var(--mut)}
</style>`;
// Troca as estrelas sem recarregar a página (sem JS, o formulário funciona do mesmo jeito)
const JS = `<script>document.querySelectorAll('form[data-sl]').forEach(function(f){f.addEventListener('submit',function(e){var b=e.submitter;if(!b||!window.fetch)return;e.preventDefault();e.stopImmediatePropagation();
fetch(f.action,{method:'POST',headers:{'x-sel':'1','content-type':'application/x-www-form-urlencoded'},body:'estrelas='+b.value}).then(function(r){if(!r.ok)throw 0;
[].forEach.call(f.querySelectorAll('button'),function(x){var on=x===b;x.classList.toggle('on',on);x.setAttribute('aria-pressed',on)});f.closest('figure').classList.toggle('fraca',b.value==='1')}).catch(function(){f.submit()})},true)});
document.querySelectorAll('.ed-et input').forEach(function(i){i.addEventListener('change',function(){document.querySelectorAll('.ed-et .chip').forEach(function(c){var x=c.querySelector('input');if(x)c.classList.toggle('s',x.checked)})})});</script>`;
// Edição: comparar, ajustar luz/cor/P&B com prévia ao vivo e salvar sozinho
// Ditado do briefing pelo microfone (Chrome, Edge e Safari falam português)
const JS_MIC = `<script>(function(){var R=window.SpeechRecognition||window.webkitSpeechRecognition,b=document.getElementById('ed-mic'),st=document.getElementById('ed-mic-st'),t=document.getElementById('db');
if(!R||!b||!t)return;b.hidden=false;var r=null,base='';
b.addEventListener('click',function(){if(r){r.stop();return;}r=new R();r.lang='pt-BR';r.continuous=true;r.interimResults=true;base=t.value?t.value.replace(/\\s*$/,' '):'';
r.onresult=function(e){var fin='',par='';for(var i=0;i<e.results.length;i++){(e.results[i].isFinal?(fin+=e.results[i][0].transcript):(par+=e.results[i][0].transcript));}t.value=base+fin+par;};
r.onend=function(){r=null;b.textContent='🎙 Falar';st.textContent='';};r.onerror=function(e){st.textContent=e.error==='not-allowed'?'Libere o microfone no navegador.':'Não consegui ouvir. Tente de novo.';};
r.start();b.textContent='■ Parar';st.textContent='Ouvindo… pode falar.';});})();</script>`;
const JS_EDICAO = `<script>(function(){
function mostra(f){var e=+f.dataset.exp,t=+f.dataset.temp,pb=f.dataset.pb==='1',img=f.querySelector('.cmp-d img'),ti=f.querySelector('.tint');
img.style.filter='brightness('+(1+e*0.45).toFixed(2)+')';var s=pb?f.dataset.dp:f.dataset.dc;if(img.getAttribute('src')!==s)img.setAttribute('src',s);
ti.style.opacity=pb?0:Math.min(1,Math.abs(t)/20*0.9);ti.style.background=t>0?'#ff9a3c':'#3c8dff';
f.querySelector('[data-o=exp]').textContent=e===0?'0':(e>0?'+':'')+e.toFixed(1);f.querySelector('[data-o=temp]').textContent=t===0?'Neutra':t>0?'+'+t:''+t;
var b=f.querySelector('[data-a=pb]');b.classList.toggle('on',pb);b.setAttribute('aria-pressed',pb);b.textContent=pb?'Sim':'Não'}
var timers={};function salva(f){clearTimeout(timers[f.dataset.id]);timers[f.dataset.id]=setTimeout(function(){delete timers[f.dataset.id];
fetch('/foto/'+f.dataset.id+'/edicao',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:'exp='+f.dataset.exp+'&temp='+f.dataset.temp+'&pb='+(f.dataset.pbm||'')+'&limpar='+(f.dataset.lim||((f.querySelector('[data-a=limpar]')||{dataset:{l:'1'}}).dataset.l))}).catch(function(){})},400)}
var st=document.createElement('style');st.textContent='.mk{position:absolute;inset:0;z-index:5;cursor:crosshair;touch-action:none;display:none}.marca .mk{display:block}.mk i{position:absolute;border:2px solid #ff3b3b;background:rgba(255,59,59,.22)}';document.head.appendChild(st);
function areasDe(f){try{return JSON.parse(f.dataset.areas||'[]')}catch(e){return[]}}
function pinta(f){var m=f.querySelector('.mk'),a=areasDe(f);m.querySelectorAll('i').forEach(function(i){i.remove()});a.forEach(function(c){var i=document.createElement('i');i.style.left=c[0]*100+'%';i.style.top=c[1]*100+'%';i.style.width=(c[2]-c[0])*100+'%';i.style.height=(c[3]-c[1])*100+'%';m.appendChild(i)});
f.querySelector('.mk-n').textContent=a.length?a.length+' área(s) marcada(s): o computador tira na edição e preenche com o fundo.':'';f.classList.toggle('tem-mk',a.length>0)}
function salvaAreas(f){fetch('/foto/'+f.dataset.id+'/areas',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:'areas='+encodeURIComponent(f.dataset.areas||'[]')}).catch(function(){})}
function marcador(f){var c=f.querySelector('.cmp'),m=document.createElement('div');m.className='mk';c.appendChild(m);var ini=null,box=null;
m.addEventListener('pointerdown',function(e){e.preventDefault();m.setPointerCapture(e.pointerId);var r=m.getBoundingClientRect();ini=[(e.clientX-r.left)/r.width,(e.clientY-r.top)/r.height];box=document.createElement('i');m.appendChild(box)});
m.addEventListener('pointermove',function(e){if(!ini)return;var r=m.getBoundingClientRect(),x=Math.max(0,Math.min(1,(e.clientX-r.left)/r.width)),y=Math.max(0,Math.min(1,(e.clientY-r.top)/r.height));
box.style.left=Math.min(ini[0],x)*100+'%';box.style.top=Math.min(ini[1],y)*100+'%';box.style.width=Math.abs(x-ini[0])*100+'%';box.style.height=Math.abs(y-ini[1])*100+'%'});
m.addEventListener('pointerup',function(e){if(!ini)return;var r=m.getBoundingClientRect(),x=Math.max(0,Math.min(1,(e.clientX-r.left)/r.width)),y=Math.max(0,Math.min(1,(e.clientY-r.top)/r.height)),b=[Math.min(ini[0],x),Math.min(ini[1],y),Math.max(ini[0],x),Math.max(ini[1],y)];ini=null;
if(b[2]-b[0]>0.01&&b[3]-b[1]>0.01){var a=areasDe(f);a.push(b.map(function(v){return Math.round(v*1000)/1000}));f.dataset.areas=JSON.stringify(a);salvaAreas(f)}pinta(f)});pinta(f)}
// Copiar e colar: depois de copiar, o botão das outras fotos vira "Colar"
var cb=document.getElementById('ed-colar'),fonte=null;
function avisa(t){document.getElementById('cl-st').textContent=t}
function botoes(){document.querySelectorAll('.ed-e').forEach(function(x){var b=x.querySelector('[data-a=copiar]');b.textContent=!fonte?'Copiar':x===fonte.f?'Copiado':'Colar';b.classList.toggle('on',!!fonte&&x===fonte.f)})}
function copia(f){fonte={f:f,exp:f.dataset.exp,temp:f.dataset.temp,pb:f.dataset.pb,cena:f.dataset.cena};cb.hidden=false;document.getElementById('cl-nome').textContent='Ajuste de '+f.querySelector('.ed-nm').textContent.split(' · ')[0];
cb.querySelector('[data-p=cena]').hidden=!fonte.cena;avisa('Toque em Colar nas fotos ou use os botões.');botoes()}
function cola(para,f){var o=[].map.call(cb.querySelectorAll('.cl-o input:checked'),function(i){return i.value});if(!o.length){avisa('Marque o que colar: luz, cor ou P&B.');return}
var alvo=[].filter.call(document.querySelectorAll('.ed-e'),function(x){return para==='todas'||(para==='cena'?x.dataset.cena===fonte.cena:x===f)});
var pend=alvo.filter(function(x){var t=timers[x.dataset.id];clearTimeout(t);return !!t});avisa('Colando…');
fetch('/lote/'+cb.dataset.lote+'/colar',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({para:para,foto:f?f.dataset.id:'',cena:fonte.cena,o:o.join(','),exp:fonte.exp,temp:fonte.temp,pb:fonte.pb})}).then(function(r){return r.json()}).then(function(j){if(!j.ok)throw new Error(j.erro);
alvo.forEach(function(x){if(o.indexOf('luz')>=0)x.dataset.exp=fonte.exp;if(o.indexOf('cor')>=0)x.dataset.temp=fonte.temp;if(o.indexOf('pb')>=0){x.dataset.pb=fonte.pb;x.dataset.pbm=fonte.pb}mostra(x)});pend.forEach(salva);
avisa('Colado em '+j.n+(j.n===1?' foto.':' fotos.'))}).catch(function(e){pend.forEach(salva);avisa('Não colou: '+(e.message||'sem conexão')+'.')})}
var certeza=0;cb.querySelectorAll('[data-p]').forEach(function(b){b.addEventListener('click',function(){var p=b.dataset.p;
if(p==='fim'){fonte=null;cb.hidden=true;botoes();return}
if(p==='todas'&&Date.now()-certeza>4000){certeza=Date.now();avisa('Isso troca o ajuste das '+cb.dataset.total+' fotos. Toque de novo para confirmar.');return}
certeza=0;cola(p)})});
var pe=document.getElementById('pre-env');if(pe)pe.addEventListener('click',function(){var a=document.getElementById('pre-arq').files[0],st=document.getElementById('pre-st');if(!a){st.textContent='Escolha o arquivo .xmp primeiro.';return}
st.textContent='Enviando…';a.text().then(function(t){return fetch('/presets?nome='+encodeURIComponent(a.name),{method:'POST',headers:{'content-type':'text/plain'},body:t})}).then(function(r){return r.json()}).then(function(j){if(!j.ok)throw new Error(j.erro);
location.href='/lote/'+pe.dataset.lote+'/edicao?ok='+encodeURIComponent('Preset “'+j.nome+'” adicionado. Escolha-o em Estilo do lote.')}).catch(function(e){st.textContent='Não consegui adicionar: '+(e.message||'sem conexão')})});
document.querySelectorAll('.ed-e').forEach(function(f){mostra(f);marcador(f);var c=f.querySelector('.cmp');
c.querySelector('input').addEventListener('input',function(e){c.style.setProperty('--x',e.target.value+'%')});
f.querySelectorAll('.aj button').forEach(function(b){b.addEventListener('click',function(){var a=b.dataset.a;
if(a==='exp')f.dataset.exp=Math.max(-1.5,Math.min(1.5,Math.round((+f.dataset.exp+ +b.dataset.d)*10)/10));
if(a==='temp')f.dataset.temp=Math.max(-20,Math.min(20,+f.dataset.temp+ +b.dataset.d));
if(a==='pb'){f.dataset.pb=f.dataset.pb==='1'?'0':'1';f.dataset.pbm=f.dataset.pb}
if(a==='zerar'){f.dataset.exp=0;f.dataset.temp=0;f.dataset.pbm='';f.dataset.pb=f.dataset.pbl}
if(a==='marcar'){f.classList.toggle('marca');b.textContent=f.classList.contains('marca')?'✔ Pronto':'✂ Marcar área';return}
if(a==='desmarcar'){f.dataset.areas='';salvaAreas(f);pinta(f);return}
if(a==='copiar'){if(!fonte)copia(f);else if(fonte.f!==f)cola('foto',f);return}
if(a==='limpar'){var v=b.dataset.l==='1'?'0':'1';b.dataset.l=v;f.dataset.lim=v;b.classList.toggle('on',v==='1');b.setAttribute('aria-pressed',v==='1');b.textContent=v==='1'?'Sim':'Não'}
mostra(f);salva(f)})})})})();</script>`;
