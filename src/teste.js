// Teste de ponta a ponta com banco temporário. Rode: npm run teste
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfs-teste-'));
Object.assign(process.env, { DATA_DIR: tmp, DB_FILE: path.join(tmp, 't.db'), ADMIN_EMAIL: 'lucas@teste.local', ADMIN_SENHA: 'Inicial-123', ADMIN_NOME: 'Lucas' });
const { app } = await import('./server.js');
const { q } = await import('./db.js');
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
let fails = 0;
const ok = (c, msg) => { console.log(`${c ? '✓' : '✗ FALHOU'}  ${msg}`); if (!c) fails++; };

class Cliente {
  jar = {};
  get cookie() { return Object.entries(this.jar).map(([k, v]) => `${k}=${v}`).join('; '); }
  async req(method, url, body, extra = {}) {
    const headers = { cookie: this.cookie, origin: base, ...extra };
    let b; if (body) { b = new URLSearchParams(body); headers['content-type'] = 'application/x-www-form-urlencoded'; }
    const r = await fetch(base + url, { method, headers, body: b, redirect: 'manual' });
    for (const sc of r.headers.getSetCookie()) { const [kv, ...at] = sc.split(';'); const i = kv.indexOf('='); const k = kv.slice(0, i), v = kv.slice(i + 1); if (!v || at.some((a) => /max-age=0/i.test(a))) delete this.jar[k]; else this.jar[k] = v; }
    return { status: r.status, loc: r.headers.get('location') || '', text: await r.text() };
  }
  get = (u) => this.req('GET', u);
  post = (u, b, x) => this.req('POST', u, b, x);
}
const lucas = new Cliente(), ana = new Cliente(), anon = new Cliente();

// --- Login e equipe
ok((await anon.get('/')).loc === '/entrar', 'Sem login vai para a tela de entrar');
ok((await anon.post('/entrar', { email: 'lucas@teste.local', senha: 'errada' })).status === 401, 'Senha errada é recusada');
let r = await lucas.post('/entrar', { email: 'lucas@teste.local', senha: 'Inicial-123' });
ok(r.loc === '/senha', 'Primeiro acesso pede para criar a senha');
ok((await lucas.get('/')).loc === '/senha', 'Sem criar a senha não entra');
ok((await lucas.post('/senha', { nova: 'curta', conf: 'curta' })).loc.includes('erro='), 'Senha curta é recusada');
r = await lucas.post('/senha', { nova: 'Senha-Nova-456', conf: 'Senha-Nova-456' });
ok(r.loc.startsWith('/?ok=') && (await lucas.get('/')).status === 200, 'Cria a senha e entra');
ok(!q.get("SELECT senha FROM usuarios WHERE email='lucas@teste.local'").senha.includes('Senha-Nova'), 'A senha não fica guardada em texto');
ok((await lucas.req('POST', '/novo', { nome: 'X', pasta: 'D:\\x' }, { origin: 'https://site-estranho.com' })).status === 403, 'Formulário vindo de outro site é recusado');
await lucas.post('/equipe', { nome: 'Ana', email: 'ana@teste.local', senha: 'Provisoria-1' });
ok(q.get("SELECT papel, trocar_senha FROM usuarios WHERE email='ana@teste.local'")?.papel === 'equipe', 'Master cadastra uma pessoa da equipe');
await ana.post('/entrar', { email: 'ana@teste.local', senha: 'Provisoria-1' });
await ana.post('/senha', { nova: 'Ana-Senha-789', conf: 'Ana-Senha-789' });
ok((await ana.get('/')).status === 200, 'A equipe entra com a própria senha');
ok((await ana.get('/equipe')).status === 403, 'Só o master vê a página Equipe');
ok((await ana.post('/chave', {})).status === 403, 'Só o master gera a chave do computador');
const anaId = q.get("SELECT id FROM usuarios WHERE email='ana@teste.local'").id;
await lucas.post(`/equipe/${anaId}/ativo`, {});
ok((await ana.get('/')).loc === '/entrar', 'Pessoa desativada sai na hora');
await lucas.post(`/equipe/${anaId}/ativo`, {});
await lucas.post('/sair', {});
ok((await lucas.get('/')).loc === '/entrar', 'Sair encerra a sessão');
await lucas.post('/entrar', { email: 'lucas@teste.local', senha: 'Senha-Nova-456' });

// --- 1. Seleção
const ED = await import('./editor.js');
ok(ED.iniciaisDe('Ana & Pedro') === 'A&P' && ED.iniciaisDe('Júlia e Caio') === 'J&C', 'Iniciais do casal para o nome dos arquivos (A&P)');
let rs = await lucas.post('/novo', { nome: 'Nina & Fábio', data_evento: '2026-12-12', pasta: 'D:\\Casamentos\\NF\\RAW' });
let lote = q.get("SELECT * FROM lotes WHERE nome='Nina & Fábio'");
ok(lote && lote.status === 'briefing' && lote.iniciais === 'N&F' && rs.loc.startsWith(`/lote/${lote.id}/detalhes`), 'Cria o lote e pede o briefing antes do computador começar');
rs = await lucas.post(`/lote/${lote.id}/detalhes`, { nome: 'Nina & Fábio', pasta: 'D:\\Casamentos\\NF\\RAW', briefing: 'Explore todas as pastas' });
lote = q.get("SELECT * FROM lotes WHERE nome='Nina & Fábio'");
ok(lote.status === 'aguardando' && rs.loc === `/lote/${lote.id}` || rs.loc.startsWith(`/lote/${lote.id}?`), 'Salvar o briefing libera o computador para começar');
ok(ED.prazos(lote).previa === '2026-12-19' && ED.prazos(lote).completa === '2027-01-26', 'Prazos da prévia (7 dias) e da completa (45 dias)');
ok((await fetch(base + '/api/editor/trabalho')).status === 401, 'O computador sem chave é recusado');
rs = await lucas.post('/chave', {});
const chave = decodeURIComponent((rs.loc.match(/chave=([^&]+)/) || [])[1] || '');
ok(/^mfed_/.test(chave) && (await lucas.get(rs.loc)).text.includes(chave), 'Master gera a chave do computador e a vê uma vez');
const api = (u, b) => fetch(base + '/api/editor' + u, { method: b ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + chave, 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }).then((x) => x.json());
let tr = await api('/trabalho');
ok(tr.analisar.some((l) => l.id === lote.id && l.pasta.includes('NF')), 'O computador recebe o lote para selecionar, com a pasta');
await api(`/lotes/${lote.id}/progresso`, { status: 'analisando', total: 4, analisadas: 1 });
ok((await lucas.get(`/lote/${lote.id}`)).text.includes('1 de 4 fotos'), 'A página mostra o progresso');
const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
await api(`/lotes/${lote.id}/fotos`, { fotos: [
  { arquivo: 'IMG_1.CR3', ordem: 1, estrelas: 5, motivo: 'Melhor do grupo de 2', grupo: 1, grupo_n: 2, miniatura: jpg, depois: jpg, depois_pb: jpg },
  { arquivo: 'IMG_2.CR3', ordem: 2, estrelas: 3, motivo: 'Repetida', grupo: 1, grupo_n: 2, miniatura: jpg, depois: jpg, depois_pb: jpg },
  { arquivo: '../IMG_3.CR3', ordem: 3, estrelas: 9, motivo: 'Fora de foco', grupo: 2, grupo_n: 1, miniatura: 'não é jpeg' },
  { arquivo: 'IMG_4.CR3', ordem: 4, estrelas: 1, motivo: 'Muito escura', grupo: 3, grupo_n: 1, miniatura: jpg }] });
await api(`/lotes/${lote.id}/progresso`, { status: 'selecao', total: 4, analisadas: 4 });
const fs4 = q.all('SELECT * FROM fotos WHERE lote_id=? ORDER BY ordem', lote.id);
ok(fs4.length === 4 && fs4[2].arquivo === '..IMG_3.CR3' && fs4[2].estrelas === 3 && !fs4[2].thumb && fs4[0].thumb && fs4[0].depois && fs4[0].depois_pb, 'Fotos recebidas com antes, depois e P&B; nome sem pasta; estrela inválida vira 3');
const pg = (await lucas.get(`/lote/${lote.id}?f=rep`)).text;
ok(pg.includes('IMG_1.CR3') && pg.includes('IMG_2.CR3') && !pg.includes('IMG_3.CR3'), 'Filtro de repetidas');
ok((await lucas.get(`/mini/${fs4[0].id}?v=depois`)).status === 200 && (await anon.get(`/mini/${fs4[0].id}`)).status === 302, 'Miniaturas só abrem para quem entrou');
await lucas.post(`/foto/${fs4[1].id}`, { estrelas: '5' }, { 'x-sel': '1' });
ok(q.get('SELECT estrelas FROM fotos WHERE id=?', fs4[1].id).estrelas === 5, 'A equipe muda as estrelas de uma foto');
await api(`/lotes/${lote.id}/fotos`, { fotos: [{ arquivo: 'IMG_2.CR3', ordem: 2, estrelas: 1 }] });
ok(q.get('SELECT estrelas FROM fotos WHERE id=?', fs4[1].id).estrelas === 5, 'Nova seleção não desfaz a estrela que a equipe mudou');
ok((await lucas.get(`/lote/${lote.id}/edicao`)).loc.includes('erro='), 'A edição só abre depois da seleção');

// --- 2. Edição
rs = await lucas.post(`/lote/${lote.id}/selecionar`, { etapa: 'previa' });
let l2 = q.get('SELECT * FROM lotes WHERE id=?', lote.id);
ok(l2.status === 'edicao' && l2.etapa === 'previa' && rs.loc.startsWith(`/lote/${lote.id}/edicao`), 'Aprovar a seleção leva para a edição');
let ed = (await lucas.get(`/lote/${lote.id}/edicao`)).text;
ok(ed.includes('IMG_1.CR3') && ed.includes('IMG_2.CR3') && !ed.includes('IMG_4.CR3') && ed.includes('Depois'), 'A edição mostra as de 5 estrelas, com antes e depois');
await lucas.post(`/foto/${fs4[0].id}/edicao`, { exp: '0.4', temp: '10', pb: '' });
await lucas.post(`/foto/${fs4[1].id}/edicao`, { exp: '9', temp: '-99', pb: '1' });
const a1 = q.get('SELECT exp, temp, pb FROM fotos WHERE id=?', fs4[0].id), a2 = q.get('SELECT exp, temp, pb FROM fotos WHERE id=?', fs4[1].id);
ok(a1.exp === 0.4 && a1.temp === 10 && a1.pb === null && a2.exp === 1.5 && a2.temp === -20 && a2.pb === 1, 'Ajustes de luz, cor e P&B por foto (com limites)');
await lucas.post(`/foto/${fs4[0].id}/areas`, { areas: JSON.stringify([[0.955, 0.77, 1, 1], [0.9, 0.9, 0.9, 0.9], [-1, 0, 2, 0.5]]) });
ok(q.get('SELECT areas FROM fotos WHERE id=?', fs4[0].id).areas === '[[0.955,0.77,1,1],[0,0,1,0.5]]', 'Áreas marcadas para tirar da foto (descarta as inválidas e limita a 0–1)');
{
  const { coresDoLote, COR_LR } = await import('./editor.js');
  const c = coresDoLote(lote.id);
  ok(c.size > 0 && [...c.values()].every((v) => ['', 'verde', 'azul', 'amarelo', 'roxo', 'vermelho'].includes(v)) && COR_LR.roxo === 'Purple', 'Cada foto recebe uma cor (verde, azul, amarelo, roxo, vermelho)');
}
{
  const jpg = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAA//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64').toString('base64');
  const r = await api('/galeria/teste-1', { fotos: [{ nome: 'Cristo-01', base64: jpg }, { nome: 'ruim', base64: 'AAAA' }] });
  const pg = await lucas.get('/galeria/teste-1');
  ok(r.salvas === 1 && pg.text.includes('/galeria/teste-1/Cristo-01.jpg'), 'Galeria de fotos de teste para ver no celular');
  ok((await lucas.get('/galerias')).text.includes('/galeria/teste-1'), 'A área Galerias lista os álbuns de cada casal');
  ok((await lucas.get('/galeria/teste-1/slides')).text.includes('/galeria/teste-1/Cristo-01.jpg'), 'Slides da galeria passam sozinhos');
  const zt = lucas.get ? await lucas.get('/galeria/teste-1/todas.zip') : null;
  ok(zt && zt.status === 200 && /^PK/.test(zt.text.slice(0, 2)), 'Baixar a galeria inteira em .zip');
  ok((await lucas.get('/galeria/teste-1/Cristo-01.jpg?baixar=1')).status === 200, 'Baixar uma foto');
  ok((await lucas.get('/galeria/teste-1/Cristo-01.jpg?w=480')).status === 200, 'Miniatura leve da galeria (em cache)');
  const apagou = await fetch(base + '/api/editor/galeria/teste-1', { method: 'DELETE', headers: { authorization: 'Bearer ' + chave } }).then((x) => x.json());
  ok(apagou.ok && (await lucas.get('/galeria/teste-1')).status === 404, 'Apagar uma galeria');
}
{
  const eq = q.get("SELECT id FROM usuarios WHERE papel!='master' AND ativo=1");
  if (eq) { const r = await lucas.post(`/equipe/${eq.id}/senha`, { senha: 'provisoria-123' }); ok(q.get('SELECT trocar_senha t FROM usuarios WHERE id=?', eq.id).t === 1, 'O master redefine a senha de quem é da equipe'); }
}
{
  const rc = await api('/recuperar', { email: 'lucas@teste.local' });
  ok(rc.ok && /^\/recuperar\/[\w-]+$/.test(rc.caminho) && (await api('/recuperar', { email: 'ninguem@x.com' })).erro, 'Link de recuperação de acesso (uso único)');
}
await lucas.post(`/lote/${lote.id}/estilo`, { estilo: 'pb' });
ok(q.get('SELECT estilo FROM lotes WHERE id=?', lote.id).estilo === 'pb' && q.get('SELECT pb FROM fotos WHERE id=?', fs4[1].id).pb === null, 'Estilo do lote em Preto e branco vale para todas');
// Preset do Lightroom enviado pelo site
{
  const { default: sharp } = await import('sharp');
  const foto = (await sharp({ create: { width: 60, height: 40, channels: 3, background: { r: 90, g: 150, b: 70 } } }).jpeg().toBuffer()).toString('base64');
  await api(`/lotes/${lote.id}/fotos`, { fotos: [{ arquivo: 'IMG_1.CR3', ordem: 1, estrelas: 5, miniatura: foto, cena: 1, rb: 1.2, gb: 1.1, aj: 1.01, luz_auto: 0.2 }, { arquivo: 'IMG_2.CR3', ordem: 2, estrelas: 5, miniatura: foto, cena: 2, rb: 0.95, gb: 1, aj: 9, luz_auto: 7 }] });
  const lim = q.get('SELECT aj, luz_auto FROM fotos WHERE id=?', fs4[1].id);
  ok(q.get('SELECT cena FROM fotos WHERE id=?', fs4[0].id).cena === 1 && lim.aj === 1.1 && lim.luz_auto === 1, 'Guarda a cena, o branco e a luz automática de cada foto (com limites)');
  const xmp = (sat) => `<x:xmpmeta><rdf:RDF><rdf:Description xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" crs:Exposure2012="+0.10" crs:Saturation="${sat}"><crs:Name><rdf:Alt><rdf:li xml:lang="x-default">Preset de teste</rdf:li></rdf:Alt></crs:Name></rdf:Description></rdf:RDF></x:xmpmeta>`;
  const envia = async (c, corpo, origem = base) => { const x = await fetch(base + '/presets?nome=a.xmp', { method: 'POST', headers: { cookie: c.cookie, origin: origem, 'content-type': 'text/plain' }, body: corpo, redirect: 'manual' }); let j = {}; try { j = await x.json(); } catch {} return { status: x.status, ...j }; };
  await ana.post('/entrar', { email: 'ana@teste.local', senha: 'provisoria-123' }); await ana.post('/senha', { nova: 'Ana-Senha-790', conf: 'Ana-Senha-790' });
  ok((await envia(ana, xmp('-20'))).status === 403 && (await envia(lucas, xmp('-20'), 'https://outro.com')).status === 403 && (await envia(lucas, 'nada')).status === 400, 'Só o master envia preset, só deste site, e só arquivo de preset');
  const e = await envia(lucas, xmp('-80'));
  await lucas.post(`/lote/${lote.id}/estilo`, { estilo: e.estilo });
  ok(e.ok && q.get('SELECT estilo FROM lotes WHERE id=?', lote.id).estilo === e.estilo && (await lucas.get(`/lote/${lote.id}/edicao`)).text.includes('Preset de teste'), 'O preset vira um estilo do lote');
  const cor = async () => { const x = await fetch(`${base}/mini/${fs4[0].id}?v=${e.estilo}`, { headers: { cookie: lucas.cookie } }); const { data } = await sharp(Buffer.from(await x.arrayBuffer())).raw().toBuffer({ resolveWithObject: true }); return Math.max(...data.subarray(0, 3)) - Math.min(...data.subarray(0, 3)); };
  const fraca = await cor(); const e2 = await envia(lucas, xmp('0')); const forte = await cor();
  ok(fraca < 40 && forte > 60 && e2.estilo === e.estilo, 'A prévia mostra as cores do preset, e enviar de novo atualiza o mesmo estilo');
  await lucas.post(`/lote/${lote.id}/estilo`, { estilo: 'p999' });
  ok(q.get('SELECT estilo FROM lotes WHERE id=?', lote.id).estilo === 'cor', 'Preset que não existe é ignorado');
  await lucas.post(`/lote/${lote.id}/estilo`, { estilo: e.estilo });
  await lucas.post(`/lote/${lote.id}/enviar`, {});
  const tp = (await api('/trabalho')).gravar.find((l) => l.id === lote.id);
  ok(tp.preset?.crs.Saturation === '0' && tp.fotos[0].rb === 1.2 && tp.fotos[0].luz_auto === 0.2, 'O computador recebe o preset, o branco e a luz da cena');
  ok((await lucas.post(`/lote/${lote.id}/colar`, { para: 'todas', o: 'luz', exp: '1' })).status === 409, 'Não cola ajuste com o computador gravando');
  q.run("UPDATE lotes SET status='edicao' WHERE id=?", lote.id);
  const antes = q.get('SELECT exp, temp, pb FROM fotos WHERE id=?', fs4[1].id);
  await lucas.post(`/lote/${lote.id}/colar`, { para: 'cena', cena: '2', o: 'cor', exp: '1', temp: '15', pb: '1' });
  const d1 = q.get('SELECT temp FROM fotos WHERE id=?', fs4[0].id), d2 = q.get('SELECT exp, temp, pb FROM fotos WHERE id=?', fs4[1].id);
  ok(d1.temp === 10 && d2.temp === 15 && d2.exp === antes.exp && d2.pb === antes.pb, 'Colar na cena muda só aquela cena e só o que foi marcado');
  const tudo = JSON.parse((await lucas.post(`/lote/${lote.id}/colar`, { para: 'todas', o: 'luz', exp: '0.4' })).text);
  ok(tudo.n === 2 && q.get('SELECT exp FROM fotos WHERE id=?', fs4[3].id).exp === 0, 'Colar em todas só alcança as fotos da edição');
  await lucas.post(`/presets/${e.estilo.slice(1)}/tirar`, { lote: lote.id });
  ok((await lucas.get(`/lote/${lote.id}/edicao`)).text.includes('Preset de teste') && q.get('SELECT ativo FROM presets').ativo === 0, 'Preset tirado da lista continua nos lotes que já usam');
}
await lucas.post(`/lote/${lote.id}/estilo`, { estilo: 'cor' });
await lucas.post(`/lote/${lote.id}/selecionar`, { etapa: 'completa', incluir3: '1' });
ed = (await lucas.get(`/lote/${lote.id}/edicao`)).text;
ok(ed.includes('..IMG_3.CR3') && q.get('SELECT incluir3 FROM lotes WHERE id=?', lote.id).incluir3 === 1, 'Incluir as de 3 estrelas na edição');

// --- 3. Lightroom
await lucas.post(`/lote/${lote.id}/enviar`, {});
ok(q.get('SELECT status, enviado_por FROM lotes WHERE id=?', lote.id).enviado_por === 'Lucas', 'Mandar para o Lightroom registra quem mandou');
tr = await api('/trabalho');
const g = tr.gravar.find((l) => l.id === lote.id);
const g1 = g?.fotos.find((f) => f.arquivo === 'IMG_1.CR3');
ok(g && g.fotos.length === 4 && g.estilo === 'cor' && g.incluir3 === 1 && g1.exp === 0.4 && g1.temp === 10, 'O computador recebe estrelas, estilo e ajustes de cada foto');
ok((await lucas.post(`/foto/${fs4[0].id}`, { estrelas: '1' })).status === 409 && (await lucas.post(`/foto/${fs4[0].id}/edicao`, { exp: '1' })).status === 409, 'Enquanto grava, nada muda');
await api(`/lotes/${lote.id}/progresso`, { status: 'pronto', msg: 'Gravado' });
ok(q.get('SELECT status FROM lotes WHERE id=?', lote.id).status === 'pronto', 'O computador avisa que terminou');
await lucas.post(`/lote/${lote.id}/reabrir`, {});
ok(q.get('SELECT status FROM lotes WHERE id=?', lote.id).status === 'edicao', 'Dá para editar de novo depois de pronto');

// --- 4. Revisão da edição e entrega no drive
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
await lucas.post(`/lote/${lote.id}/enviar`, {});
ok(q.get('SELECT status FROM lotes WHERE id=?', lote.id).status === 'aprovado', 'Mandar editar põe o lote para o computador');
ok((await lucas.post(`/lote/${lote.id}/entregar`, {})).loc.includes('erro='), 'Não dá para entregar antes de revisar');
await api(`/lotes/${lote.id}/finais`, { fotos: [{ arquivo: 'IMG_1.CR3', final: JPG, limpezas: 'Tirei: lixeira' }] });
await api(`/lotes/${lote.id}/progresso`, { status: 'revisao', msg: 'Revise' });
const f1 = q.get("SELECT final, limpezas FROM fotos WHERE lote_id=? AND arquivo='IMG_1.CR3'", lote.id);
ok(f1.final && f1.limpezas === 'Tirei: lixeira', 'O computador manda a foto editada e o que limpou');
ed = (await lucas.get(`/lote/${lote.id}/edicao`)).text;
ok(ed.includes('Aprovar e enviar ao drive') && ed.includes('Tirei: lixeira') && ed.includes('2026_Nina'), 'A revisão mostra a edição, a limpeza e a pasta do drive');
await lucas.post(`/foto/${fs4[0].id}/edicao`, { limpar: '0' });
ok(q.get('SELECT limpar FROM fotos WHERE id=?', fs4[0].id).limpar === 0, 'Dá para desligar a limpeza de uma foto');
await lucas.post(`/lote/${lote.id}/entregar`, {});
ok(q.get('SELECT status, aprovado_por FROM lotes WHERE id=?', lote.id).aprovado_por === 'Lucas', 'Aprovar a edição registra quem aprovou');
tr = await api('/trabalho');
const en = tr.entregar.find((l) => l.id === lote.id);
ok(en && /^\d{2}\.\d{2}\.\d{4}_Nina/.test(en.pasta_drive), 'O computador recebe o lote para entregar, com a pasta data_casal');
await api(`/lotes/${lote.id}/progresso`, { status: 'entregue', link: 'https://evil.example/x' });
ok(q.get('SELECT link FROM lotes WHERE id=?', lote.id).link === null, 'Só aceita link do Google Drive');
await api(`/lotes/${lote.id}/progresso`, { status: 'entregue', link: 'https://drive.google.com/drive/folders/abc' });
ok((await lucas.get(`/lote/${lote.id}/edicao`)).text.includes('drive.google.com/drive/folders/abc'), 'Depois de entregue, mostra o link da pasta');

// --- 5. Detalhes do evento (câmeras e horário)
rs = await lucas.post('/novo', { nome: 'Bia e Caio', data_evento: '2026-11-07', local: 'Sítio Bela Vista', pasta: 'D:\\BC' });
const lb = q.get("SELECT * FROM lotes WHERE nome='Bia e Caio'");
ok(lb.local === 'Sítio Bela Vista' && rs.loc.startsWith(`/lote/${lb.id}/detalhes`), 'Novo lote guarda o local e abre os detalhes do evento');
ok((await lucas.post(`/lote/${lb.id}/detalhes`, { nome: 'Bia e Caio', cam0_nome: 'Dan', cam0_relogio: '_A1.ARW', cam0_hora: '99:99' })).loc.includes('erro='), 'Recusa hora do relógio inválida');
await lucas.post(`/lote/${lb.id}/detalhes`, { nome: 'Bia e Caio', local: 'Sítio Bela Vista', cam0_nome: 'Dan', cam0_relogio: '_A1.ARW', cam0_hora: '15:42:10', cam1_nome: 'Ju', cam1_relogio: 'IMG_1.CR3', cam1_hora: '15:40', briefing: '3 câmeras, drone sem relógio', estilo: 'pele natural', evitar: 'cerimonialista', pastas: 'E:\\Drone\nF:\\Backup' });
const pd = (await lucas.get(`/lote/${lb.id}/detalhes`)).text;
ok(pd.includes('value="_A1.ARW"') && pd.includes('3 câmeras, drone sem relógio') && pd.includes('Estilo: pele natural') && pd.includes('Evitar: cerimonialista'), 'Mostra o briefing, as câmeras e o que evitar');
tr = await api('/trabalho');
const ab = tr.analisar.find((l) => l.id === lb.id);
ok(ab && ab.cameras.length === 2 && ab.cameras[0].hora === '15:42:10' && !('detalhes' in ab), 'O computador recebe as câmeras com a foto do relógio');
ok(ab.pastas.length === 2 && ab.pastas[1] === 'F:\\Backup', 'O computador recebe as outras pastas para explorar');
rs = await lucas.post(`/lote/${lb.id}/briefing`, { nome: 'Bia e Caio', briefing: 'explore tudo' });
ok(rs.loc.includes('erro=') && q.get('SELECT detalhes FROM lotes WHERE id=?', lb.id).detalhes.includes('explore tudo'), 'Sem o Claude ligado, guarda o texto do briefing e avisa');

// --- 6. Uma página de seleção por câmera
await api(`/lotes/${lb.id}/fotos`, { fotos: [{ arquivo: 'DAN›_A1.ARW', camera: 'Dan', ordem: 1, estrelas: 5 }, { arquivo: 'DAN›_A2.ARW', camera: 'Dan', ordem: 3, estrelas: 3 }, { arquivo: 'JU›IMG_1.CR3', camera: 'Ju', ordem: 2, estrelas: 5 }] });
await api(`/lotes/${lb.id}/progresso`, { status: 'selecao', total: 3, analisadas: 3 });
const pj = (await lucas.get(`/lote/${lb.id}?cam=Ju`)).text;
ok(pj.includes('Todas as câmeras') && pj.includes('JU›IMG_1.CR3') && !pj.includes('DAN›_A1.ARW'), 'Cada câmera tem a sua página de seleção');
ok((await lucas.get(`/lote/${lb.id}`)).text.includes('DAN›_A2.ARW'), 'Todas as câmeras juntas na ordem do dia');

console.log(fails ? `\n${fails} teste(s) falharam` : '\nTodos os testes passaram ✔');
server.close(); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
process.exit(fails ? 1 : 0);
