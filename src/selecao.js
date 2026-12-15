// ⭐ Seleção de fotos: o programa do computador (agente-selecao/) lê a pasta do casamento no HD, dá 5, 3 ou 1 estrela
// (nada é apagado), manda as miniaturas para cá, a equipe revisa e aprova, e o programa grava as estrelas e a edição
// para o Lightroom. Duas entregas: Prévia (5 estrelas, até 7 dias depois do casamento) e Completa (até 45 dias).
// Projeto à parte do app.montefilmes.com: só a equipe com login entra; gerar a chave do computador é só do master.
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { q, DATA_DIR } from './db.js';
import { html, raw, dmy, dmyHm, back } from './util.js';
import { precisaLogin } from './auth.js';
import { layout } from './layout.js';

for (const sql of [
  `CREATE TABLE IF NOT EXISTS sel_lotes(id INTEGER PRIMARY KEY, nome TEXT NOT NULL, iniciais TEXT DEFAULT '', data_evento TEXT, pasta TEXT NOT NULL,
    status TEXT DEFAULT 'aguardando', total INTEGER DEFAULT 0, analisadas INTEGER DEFAULT 0, msg TEXT DEFAULT '', etapa TEXT DEFAULT '',
    incluir3 INTEGER DEFAULT 0, criado_por TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, aprovado_at TEXT, aprovado_por TEXT, pronto_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS sel_fotos(id INTEGER PRIMARY KEY, lote_id INTEGER NOT NULL, arquivo TEXT NOT NULL, ordem INTEGER DEFAULT 0,
    estrelas INTEGER DEFAULT 3, estrelas_auto INTEGER DEFAULT 3, motivo TEXT DEFAULT '', grupo INTEGER DEFAULT 0, grupo_n INTEGER DEFAULT 1,
    nitidez REAL, luz REAL, tirada_em TEXT, w INTEGER, h INTEGER, thumb TEXT, mudou_por TEXT, UNIQUE(lote_id, arquivo))`,
  'CREATE INDEX IF NOT EXISTS sel_fotos_lote ON sel_fotos(lote_id, ordem)',
]) q.run(sql);

const THUMBS = path.join(DATA_DIR, 'selecao');
fs.mkdirSync(THUMBS, { recursive: true });

export const STATUS = {
  aguardando: ['Esperando o computador', 'p-m'], analisando: ['Analisando', 'p-m'], selecao: ['Sua aprovação', 'p-warn'],
  aprovado: ['Aprovado · gravando', 'p-m'], pronto: ['Pronto no Lightroom', 'p-ok'], erro: ['Erro', 'p-bad'],
};
const ETAPA = { previa: 'Prévia', completa: 'Entrega completa' };
const diaMais = (d, n) => { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
export const prazos = (l) => (/^\d{4}-\d{2}-\d{2}$/.test(l.data_evento || '') ? { previa: diaMais(l.data_evento, 7), completa: diaMais(l.data_evento, 45) } : null);
// "Ana & Pedro" → "A&P" (padrão de nome das entregas: A&P-1.jpg na completa, A&P1.jpg na prévia)
export const iniciaisDe = (nome) => {
  const p = String(nome || '').split(/\s*(?:&|\be\b|,|\+)\s*/i).map((s) => s.trim()).filter(Boolean);
  return p.length >= 2 ? p.slice(0, 2).map((s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').charAt(0).toUpperCase()).join('&') : String(nome || '').trim().slice(0, 3).toUpperCase();
};
const negado = (res) => res.status(403).send('Você não tem acesso a esta área.');
const contagem = (lid) => {
  const r = q.get(`SELECT COUNT(*) n, SUM(estrelas=5) c5, SUM(estrelas=3) c3, SUM(estrelas=1) c1, SUM(grupo_n>1) rep FROM sel_fotos WHERE lote_id=?`, lid) || {};
  return { n: r.n || 0, 5: r.c5 || 0, 3: r.c3 || 0, 1: r.c1 || 0, rep: r.rep || 0 };
};

// ---------- chave do computador (o programa usa para falar com o portal) ----------
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const chaveOk = (req) => {
  const h = q.get("SELECT v FROM meta WHERE k='sel_agente_hash'")?.v;
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '');
  if (!h || !m) return false;
  const a = Buffer.from(sha(m[1])), b = Buffer.from(h);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

// ======================= telas da equipe =======================
export const router = express.Router();
router.use(precisaLogin);

const estrelasSvg = (n) => raw(`<span class="sl-st" aria-label="${n} estrela${n === 1 ? '' : 's'}">${'★'.repeat(n)}<i>${'★'.repeat(5 - n)}</i></span>`);
const pill = (st) => { const [t, k] = STATUS[st] || [st, 'p-m']; return raw(`<span class="pill ${k}">${t}</span>`); };

router.get('/', (req, res) => {
  const lotes = q.all('SELECT * FROM sel_lotes ORDER BY id DESC LIMIT 100');
  const ag = q.get("SELECT v FROM meta WHERE k='sel_agente_visto'")?.v;
  const online = ag && Date.now() - Number(ag) < 3 * 60e3;
  const nova = req.query.chave && req.user.papel === 'master' ? String(req.query.chave).replace(/[^\w-]/g, '').slice(0, 80) : '';
  res.send(layout(req, 'lotes', 'Lotes', html`
<div class="eyebrow">Seleção e edição</div>
<h1>Um novo casamento <em>começa aqui.</em></h1>
<p class="sub" style="max-width:620px">O computador lê as fotos do HD, separa repetidas e ruins e dá 5, 3 ou 1 estrela. Nenhuma foto é apagada. Você revisa, aprova, e as estrelas e a edição vão para o Lightroom.</p>
<div class="sl-wrap">
<div class="card sl-novo"><h2>Novo lote</h2>
<form method="post" action="/novo">
<label class="fl" for="sl-nome">Nome do casal</label><input id="sl-nome" name="nome" required maxlength="80" placeholder="Ana &amp; Pedro" style="margin-bottom:14px">
<label class="fl" for="sl-data">Data do casamento</label><input id="sl-data" name="data_evento" type="date" style="margin-bottom:14px">
<label class="fl" for="sl-pasta">Pasta das fotos no computador</label><input id="sl-pasta" name="pasta" required maxlength="300" placeholder="D:\\Casamentos 2026\\Ana e Pedro\\RAW" style="margin-bottom:6px">
<p class="sub" style="font-size:12px;margin:0 0 16px">Copie o endereço da pasta no Explorador de Arquivos (clique na barra de endereço e copie).</p>
<button class="btn">Começar seleção →</button></form></div>
<div class="card sl-pc"><h2>Computador</h2>
<p style="margin:0 0 10px">${online ? raw('<span class="pill p-ok">Conectado</span>') : raw('<span class="pill p-bad">Desligado</span>')} ${ag ? html`<small class="sub">visto ${dmyHm(new Date(Number(ag)).toISOString())}</small>` : ''}</p>
<p class="sub" style="font-size:13px;margin:0 0 12px">O programa de seleção roda no computador onde está o HD. Deixe-o aberto enquanto as fotos são analisadas.</p>
${nova ? html`<div class="alert" style="border-color:var(--gold);margin-bottom:12px"><div><b>Chave nova do computador</b><br><code style="word-break:break-all;font-size:13px">${nova}</code><br><small class="sub">Cole no arquivo <b>config.txt</b> do programa. Ela só aparece agora.</small></div></div>` : ''}
${req.user.papel === 'master' ? html`<form method="post" action="/chave" data-confirm="Gerar uma chave nova? A antiga para de funcionar."><button class="btn o xs">🔑 Gerar chave do computador</button></form>` : ''}
</div></div>
<div class="card" style="margin-top:18px"><h2>Lotes</h2>
${lotes.length ? html`<div class="sl-lotes">${lotes.map((l) => { const c = contagem(l.id), p = prazos(l); return html`<a class="sl-lote" href="/lote/${l.id}">
<div><b>${l.nome}</b><div class="sub" style="margin:2px 0 0;font-size:12px">${c.n || l.total} fotos${p ? html` · Prévia até ${dmy(p.previa)} · Completa até ${dmy(p.completa)}` : ''}</div></div>${pill(l.status)}</a>`; })}</div>`
  : html`<p class="sub" style="margin:0">Nenhum lote ainda. Crie o primeiro acima.</p>`}
</div>${raw(CSS)}`));
});

router.post('/novo', (req, res) => {
  const nome = String(req.body.nome || '').trim().slice(0, 80), pasta = String(req.body.pasta || '').trim().slice(0, 300);
  const data = /^\d{4}-\d{2}-\d{2}$/.test(req.body.data_evento || '') ? req.body.data_evento : null;
  if (!nome || !pasta) return back(res, '/', '', 'Preencha o nome do casal e a pasta.');
  const r = q.run('INSERT INTO sel_lotes(nome, iniciais, data_evento, pasta, criado_por) VALUES(?,?,?,?,?)', nome, iniciaisDe(nome), data, pasta, req.user.nome);
  back(res, `/lote/${r.lastInsertRowid}`, 'Lote criado. O computador começa a analisar assim que estiver ligado.');
});

router.post('/chave', (req, res) => {
  if (req.user.papel !== 'master') return negado(res);
  const k = 'mfsel_' + crypto.randomBytes(24).toString('base64url');
  q.run("INSERT INTO meta(k,v) VALUES('sel_agente_hash',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", sha(k));
  res.redirect('/?chave=' + encodeURIComponent(k));
});

const FILTROS = { todas: ['Todas', ''], 5: ['5 estrelas', 'AND estrelas=5'], 3: ['3 estrelas', 'AND estrelas=3'], 1: ['1 estrela', 'AND estrelas=1'], rep: ['Repetidas', 'AND grupo_n>1'] };
const POR_PAG = 120;
router.get('/lote/:id', (req, res, next) => {
  const l = q.get('SELECT * FROM sel_lotes WHERE id=?', Number(req.params.id) || 0); if (!l) return next();
  const f = FILTROS[req.query.f] ? String(req.query.f) : 'todas', c = contagem(l.id), pg = Math.max(1, Number(req.query.p) || 1);
  const fotos = q.all(`SELECT * FROM sel_fotos WHERE lote_id=? ${FILTROS[f][1]} ORDER BY ordem LIMIT ? OFFSET ?`, l.id, POR_PAG, (pg - 1) * POR_PAG);
  const nFiltro = f === 'todas' ? c.n : f === 'rep' ? c.rep : c[f];
  const p = prazos(l), pct = l.total ? Math.round((100 * l.analisadas) / l.total) : 0;
  const url = (o) => `/lote/${l.id}?f=${o.f ?? f}${o.p > 1 ? '&p=' + o.p : ''}`;
  res.send(layout(req, 'lotes', l.nome, html`
<p class="sub" style="margin:0 0 8px"><a href="/">← Todos os lotes</a></p>
<div class="sl-topo"><div><div class="eyebrow">${l.nome}${p ? ` · Prévia até ${dmy(p.previa)} · Completa até ${dmy(p.completa)}` : ''}</div>
<h1>${l.status === 'aguardando' || l.status === 'analisando' ? raw('Olhando foto <em>por foto.</em>') : raw('Sua seleção, <em>em estrelas.</em>')}</h1></div>${pill(l.status)}</div>
${l.msg ? html`<div class="alert" style="margin-bottom:16px${l.status === 'erro' ? ';border-color:var(--bad)' : ''}"><div>${l.msg}</div></div>` : ''}
${l.status === 'aguardando' ? html`<div class="card"><p style="margin:0">Esperando o computador começar. Pasta: <b>${l.pasta}</b></p><p class="sub" style="font-size:13px">Deixe o programa de seleção aberto no computador onde está o HD.</p></div>` : ''}
${l.status === 'analisando' ? html`<div class="card"><div class="row" style="justify-content:space-between"><span>${l.analisadas} de ${l.total} fotos</span><b style="color:var(--gold)">${pct}%</b></div><div class="bar" style="margin-top:10px"><b style="width:${pct}%"></b></div><p class="sub" style="font-size:13px">Pode fechar esta página. As fotos aparecem aqui quando a análise terminar.</p></div>` : ''}
${c.n && l.status !== 'analisando' ? html`
<nav class="sl-fil" aria-label="Filtrar">${Object.entries(FILTROS).map(([k, [t]]) => html`<a class="chip${k === f ? ' s' : ''}" href="${url({ f: k, p: 1 })}">${t} <b>${k === 'todas' ? c.n : k === 'rep' ? c.rep : c[k]}</b></a>`)}</nav>
<p class="sub" style="font-size:12px;margin:0 0 12px">${l.status === 'aprovado' ? 'Seleção aprovada: o computador está gravando as estrelas. Dá para mudar de novo quando terminar.' : 'Toque nas estrelas de uma foto para mudar. 5 = top, 3 = talvez, 1 = último caso.'}</p>
<div class="sl-grid">${fotos.map((x) => html`<figure class="sl-f${x.estrelas === 1 ? ' fraca' : ''}" id="f${x.id}">
<img src="/mini/${x.id}" alt="${x.arquivo}" loading="lazy" width="${x.w || 300}" height="${x.h || 200}">
<figcaption><div class="sl-nm">${x.arquivo}</div>${x.motivo ? html`<div class="sl-mot">${x.motivo}</div>` : ''}
<form method="post" action="/foto/${x.id}" class="sl-rate" data-sl>${[5, 3, 1].map((n) => html`<button name="estrelas" value="${n}" class="${x.estrelas === n ? 'on' : ''}" aria-pressed="${x.estrelas === n ? 'true' : 'false'}" ${l.status === 'aprovado' ? 'disabled' : ''}>${n} ★</button>`)}<input type="hidden" name="volta" value="${url({ p: pg })}#f${x.id}"></form>
</figcaption></figure>`)}</div>
${nFiltro > POR_PAG ? html`<div class="row" style="justify-content:center;margin:18px 0">${pg > 1 ? html`<a class="btn o xs" href="${url({ p: pg - 1 })}">← Anteriores</a>` : ''}<span class="sub" style="margin:0">Página ${pg} de ${Math.ceil(nFiltro / POR_PAG)}</span>${pg * POR_PAG < nFiltro ? html`<a class="btn o xs" href="${url({ p: pg + 1 })}">Próximas →</a>` : ''}</div>` : ''}
${l.status === 'selecao' || l.status === 'pronto' || l.status === 'erro' ? html`<div class="card sl-aprova"><h2>Aprovar e mandar para o Lightroom</h2>
<form method="post" action="/lote/${l.id}/aprovar">
<div class="sl-et">${Object.entries(ETAPA).map(([k, t]) => html`<label class="chip${(l.etapa || 'previa') === k ? ' s' : ''}"><input type="radio" name="etapa" value="${k}" ${(l.etapa || 'previa') === k ? 'checked' : ''}> ${t}${p ? ` · até ${dmy(p[k])}` : ''}</label>`)}</div>
<label class="row" style="gap:8px;margin:6px 0 14px;font-size:14px"><input type="checkbox" name="incluir3" value="1" ${l.incluir3 ? 'checked' : ''}> Incluir as de 3 estrelas na edição (para a entrega completa)</label>
<p class="sub" style="font-size:13px;margin:0 0 14px">O computador grava as estrelas de todas as fotos e a edição Monte Filmes nas escolhidas. No Lightroom: selecione as fotos e use <b>Metadados › Ler metadados dos arquivos</b>. Nada é apagado.</p>
<button class="btn">Aprovar seleção (${c[5]}${l.incluir3 ? ` + ${c[3]}` : ''} fotos)</button></form></div>` : ''}` : ''}
${raw(CSS)}${raw(JS)}`));
});

router.get('/mini/:id', (req, res, next) => {
  const x = q.get('SELECT thumb FROM sel_fotos WHERE id=?', Number(req.params.id) || 0);
  if (!x?.thumb || !/^[\w-]+\/[\w-]+\.jpg$/.test(x.thumb)) return next();
  res.set('Cache-Control', 'private, max-age=86400').type('jpg').sendFile(path.join(THUMBS, x.thumb));
});

router.post('/foto/:id', (req, res, next) => {
  const x = q.get('SELECT f.id, f.lote_id, l.status FROM sel_fotos f JOIN sel_lotes l ON l.id=f.lote_id WHERE f.id=?', Number(req.params.id) || 0); if (!x) return next();
  const n = Number(req.body.estrelas);
  if (![1, 3, 5].includes(n)) return res.status(400).send('Estrelas inválidas.');
  if (x.status === 'aprovado') return res.status(409).send('Este lote já foi aprovado e está sendo gravado.');
  q.run('UPDATE sel_fotos SET estrelas=?, mudou_por=? WHERE id=?', n, req.user.nome, x.id);
  if (req.get('x-sel') === '1') return res.json({ ok: true, ...contagem(x.lote_id) });
  const v = String(req.body.volta || '');
  res.redirect(v.startsWith(`/lote/${x.lote_id}?`) ? v : `/lote/${x.lote_id}`);
});

router.post('/lote/:id/aprovar', (req, res, next) => {
  const l = q.get('SELECT * FROM sel_lotes WHERE id=?', Number(req.params.id) || 0); if (!l) return next();
  if (!['selecao', 'pronto', 'erro'].includes(l.status)) return back(res, `/lote/${l.id}`, '', 'A análise ainda não terminou.');
  const etapa = ETAPA[req.body.etapa] ? req.body.etapa : 'previa';
  q.run("UPDATE sel_lotes SET status='aprovado', etapa=?, incluir3=?, aprovado_at=CURRENT_TIMESTAMP, aprovado_por=?, msg='' WHERE id=?", etapa, req.body.incluir3 ? 1 : 0, req.user.nome, l.id);
  back(res, `/lote/${l.id}`, 'Seleção aprovada. O computador vai gravar as estrelas e a edição para o Lightroom.');
});

// ======================= API do programa do computador =======================
export const api = express.Router();
api.use(express.json({ limit: '25mb' }));
api.use((req, res, next) => {
  if (!chaveOk(req)) return res.status(401).json({ erro: 'Chave do computador inválida. Gere uma nova na página Lotes.' });
  q.run("INSERT INTO meta(k,v) VALUES('sel_agente_visto',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", String(Date.now()));
  next();
});
const loteDe = (req, res) => { const l = q.get('SELECT * FROM sel_lotes WHERE id=?', Number(req.params.id) || 0); if (!l) res.status(404).json({ erro: 'Lote não encontrado' }); return l; };

// O que o computador tem para fazer: lotes para analisar e lotes aprovados para gravar no Lightroom
api.get('/trabalho', (_req, res) => {
  const analisar = q.all("SELECT id, nome, iniciais, pasta, data_evento FROM sel_lotes WHERE status IN ('aguardando','analisando') ORDER BY id");
  const gravar = q.all("SELECT id, nome, iniciais, pasta, etapa, incluir3 FROM sel_lotes WHERE status='aprovado' ORDER BY id")
    .map((l) => ({ ...l, fotos: q.all('SELECT arquivo, estrelas FROM sel_fotos WHERE lote_id=? ORDER BY ordem', l.id) }));
  res.json({ analisar, gravar });
});

api.post('/lotes/:id/progresso', (req, res) => {
  const l = loteDe(req, res); if (!l) return;
  const st = ['analisando', 'selecao', 'pronto', 'erro'].includes(req.body.status) ? req.body.status : l.status;
  q.run(`UPDATE sel_lotes SET status=?, total=?, analisadas=?, msg=?${st === 'pronto' ? ', pronto_at=CURRENT_TIMESTAMP' : ''} WHERE id=?`, st,
    Math.max(0, Number(req.body.total ?? l.total) || 0), Math.max(0, Number(req.body.analisadas ?? l.analisadas) || 0), String(req.body.msg ?? '').slice(0, 500), l.id);
  res.json({ ok: true });
});

// Lote de fotos analisadas (até 40 por vez), com a miniatura em JPEG (base64)
api.post('/lotes/:id/fotos', (req, res) => {
  const l = loteDe(req, res); if (!l) return;
  const fotos = Array.isArray(req.body.fotos) ? req.body.fotos.slice(0, 40) : [];
  const dir = path.join(THUMBS, String(l.id)); fs.mkdirSync(dir, { recursive: true });
  const n5 = (v) => ([1, 3, 5].includes(Number(v)) ? Number(v) : 3), num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  for (const f of fotos) {
    const arquivo = String(f.arquivo || '').replace(/[\\/]/g, '').slice(0, 200); if (!arquivo) continue;
    let thumb = null;
    if (typeof f.miniatura === 'string' && f.miniatura.length < 600_000) {
      const buf = Buffer.from(f.miniatura, 'base64');
      if (buf[0] === 0xff && buf[1] === 0xd8) { const nm = sha(arquivo).slice(0, 24); fs.writeFileSync(path.join(dir, nm + '.jpg'), buf); thumb = `${l.id}/${nm}.jpg`; }
    }
    q.run(`INSERT INTO sel_fotos(lote_id, arquivo, ordem, estrelas, estrelas_auto, motivo, grupo, grupo_n, nitidez, luz, tirada_em, w, h, thumb) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(lote_id, arquivo) DO UPDATE SET ordem=excluded.ordem, estrelas=CASE WHEN sel_fotos.mudou_por IS NULL THEN excluded.estrelas ELSE sel_fotos.estrelas END,
      estrelas_auto=excluded.estrelas_auto, motivo=excluded.motivo, grupo=excluded.grupo, grupo_n=excluded.grupo_n, nitidez=excluded.nitidez, luz=excluded.luz,
      tirada_em=excluded.tirada_em, w=excluded.w, h=excluded.h, thumb=COALESCE(excluded.thumb, sel_fotos.thumb)`,
    l.id, arquivo, Number(f.ordem) || 0, n5(f.estrelas), n5(f.estrelas), String(f.motivo || '').slice(0, 120), Number(f.grupo) || 0, Math.max(1, Number(f.grupo_n) || 1),
    num(f.nitidez), num(f.luz), String(f.tirada_em || '').slice(0, 30) || null, Number(f.w) || null, Number(f.h) || null, thumb);
  }
  res.json({ ok: true, recebidas: fotos.length });
});

// ---------- visual (segue o portal: cartões, chips e dourado) ----------
const CSS = `<style>
.sl-wrap{display:flex;flex-wrap:wrap;gap:18px;margin-top:18px}.sl-novo{flex:999 1 420px;min-width:0}.sl-pc{flex:1 1 260px;min-width:0;align-self:flex-start}
.sl-lotes{display:flex;flex-direction:column}.sl-lote{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:14px 0;border-top:1px solid var(--line);color:inherit;text-decoration:none}
.sl-lote:first-child{border-top:0}.sl-lote .pill{white-space:nowrap;flex:none}.sl-rate button:disabled{cursor:default;opacity:.6}.sl-topo{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-end;gap:12px;margin-bottom:16px}
.sl-fil{display:flex;flex-wrap:wrap;margin-bottom:4px}.sl-fil .chip b{margin-left:6px;opacity:.75}
.sl-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:12px}
.sl-f{margin:0;border:1px solid var(--line);border-radius:14px;overflow:hidden;background:var(--card);display:flex;flex-direction:column}
.sl-f img{width:100%;height:auto;aspect-ratio:3/2;object-fit:cover;display:block;background:rgba(127,127,127,.15)}
.sl-f.fraca img{opacity:.55}.sl-f figcaption{padding:8px 10px 10px;display:flex;flex-direction:column;gap:4px}
.sl-nm{font-size:11px;color:var(--mut);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.sl-mot{font-size:12px}
.sl-rate{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;margin-top:4px}
.sl-rate button{min-height:40px;border-radius:10px;border:1px solid var(--line);background:none;color:var(--txt);font:600 13px Montserrat,sans-serif;cursor:pointer}
.sl-rate button.on{background:linear-gradient(180deg,var(--gold2),var(--gold));color:var(--bg);border-color:var(--gold)}
.sl-aprova{margin-top:22px}.sl-et{display:flex;flex-wrap:wrap}.sl-et input{position:absolute;opacity:0;pointer-events:none}.sl-et .chip{cursor:pointer}
.sl-st{color:var(--gold);letter-spacing:1px}.sl-st i{font-style:normal;opacity:.25}
</style>`;
// Troca as estrelas sem recarregar a página (sem JS, o formulário funciona do mesmo jeito)
const JS = `<script>document.querySelectorAll('form[data-sl]').forEach(function(f){f.addEventListener('submit',function(e){var b=e.submitter;if(!b||!window.fetch)return;e.preventDefault();e.stopImmediatePropagation();
fetch(f.action,{method:'POST',headers:{'x-sel':'1','content-type':'application/x-www-form-urlencoded'},body:'estrelas='+b.value}).then(function(r){if(!r.ok)throw 0;
[].forEach.call(f.querySelectorAll('button'),function(x){var on=x===b;x.classList.toggle('on',on);x.setAttribute('aria-pressed',on)});f.closest('figure').classList.toggle('fraca',b.value==='1')}).catch(function(){f.submit()})},true)});
document.querySelectorAll('.sl-et input').forEach(function(i){i.addEventListener('change',function(){document.querySelectorAll('.sl-et .chip').forEach(function(c){c.classList.toggle('s',c.contains(i)&&i.checked||c.querySelector('input').checked)})})});</script>`;
