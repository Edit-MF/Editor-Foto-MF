// Teste de ponta a ponta com banco temporário. Rode: npm run teste
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mfs-teste-'));
Object.assign(process.env, { DATA_DIR: tmp, DB_FILE: path.join(tmp, 't.db'), ADMIN_EMAIL: 'lucas@teste.local', ADMIN_SENHA: 'Inicial-123', ADMIN_NOME: 'Lucas' });
const { app } = await import('./server.js');
const { q } = await import('./db.js');
const SEL = await import('./selecao.js');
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

// --- Seleção de fotos
ok(SEL.iniciaisDe('Ana & Pedro') === 'A&P' && SEL.iniciaisDe('Júlia e Caio') === 'J&C', 'Iniciais do casal para o nome dos arquivos (A&P)');
let rs = await lucas.post('/novo', { nome: 'Nina & Fábio', data_evento: '2026-12-12', pasta: 'D:\\Casamentos\\NF\\RAW' });
const lote = q.get("SELECT * FROM sel_lotes WHERE nome='Nina & Fábio'");
ok(lote && lote.status === 'aguardando' && lote.iniciais === 'N&F' && rs.loc.startsWith(`/lote/${lote.id}`), 'Cria o lote, que espera o computador');
ok(SEL.prazos(lote).previa === '2026-12-19' && SEL.prazos(lote).completa === '2027-01-26', 'Prazos da prévia (7 dias) e da completa (45 dias)');
ok((await fetch(base + '/api/selecao/trabalho')).status === 401, 'O computador sem chave é recusado');
rs = await lucas.post('/chave', {});
const chave = decodeURIComponent((rs.loc.match(/chave=([^&]+)/) || [])[1] || '');
ok(/^mfsel_/.test(chave) && (await lucas.get(rs.loc)).text.includes(chave), 'Master gera a chave do computador e a vê uma vez');
const api = (u, b) => fetch(base + '/api/selecao' + u, { method: b ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + chave, 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }).then((x) => x.json());
let tr = await api('/trabalho');
ok(tr.analisar.some((l) => l.id === lote.id && l.pasta.includes('NF')), 'O computador recebe o lote para analisar com a pasta');
await api(`/lotes/${lote.id}/progresso`, { status: 'analisando', total: 3, analisadas: 1 });
ok((await lucas.get(`/lote/${lote.id}`)).text.includes('1 de 3 fotos'), 'A página mostra o progresso da análise');
const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64');
await api(`/lotes/${lote.id}/fotos`, { fotos: [
  { arquivo: 'IMG_1.CR3', ordem: 1, estrelas: 5, motivo: 'Melhor do grupo de 2', grupo: 1, grupo_n: 2, miniatura: jpg },
  { arquivo: 'IMG_2.CR3', ordem: 2, estrelas: 3, motivo: 'Repetida', grupo: 1, grupo_n: 2, miniatura: jpg },
  { arquivo: '../IMG_3.CR3', ordem: 3, estrelas: 9, motivo: 'Fora de foco', grupo: 2, grupo_n: 1, miniatura: 'não é jpeg' }] });
await api(`/lotes/${lote.id}/progresso`, { status: 'selecao', total: 3, analisadas: 3 });
const fs3 = q.all('SELECT * FROM sel_fotos WHERE lote_id=? ORDER BY ordem', lote.id);
ok(fs3.length === 3 && fs3[2].arquivo === '..IMG_3.CR3' && fs3[2].estrelas === 3 && !fs3[2].thumb && fs3[0].thumb, 'Fotos recebidas: nome sem pasta, estrela inválida vira 3, miniatura só se for JPEG');
const pg = (await lucas.get(`/lote/${lote.id}?f=rep`)).text;
ok(pg.includes('IMG_1.CR3') && pg.includes('IMG_2.CR3') && !pg.includes('IMG_3.CR3'), 'Filtro de repetidas');
ok((await lucas.get(`/mini/${fs3[0].id}`)).status === 200 && (await anon.get(`/mini/${fs3[0].id}`)).status === 302, 'Miniatura só abre para quem entrou');
await lucas.post(`/foto/${fs3[1].id}`, { estrelas: '5' }, { 'x-sel': '1' });
ok(q.get('SELECT estrelas, mudou_por FROM sel_fotos WHERE id=?', fs3[1].id).estrelas === 5, 'A equipe muda as estrelas de uma foto');
await api(`/lotes/${lote.id}/fotos`, { fotos: [{ arquivo: 'IMG_2.CR3', ordem: 2, estrelas: 1 }] });
ok(q.get('SELECT estrelas FROM sel_fotos WHERE id=?', fs3[1].id).estrelas === 5, 'Nova análise não desfaz a estrela que a equipe mudou');
await lucas.post(`/lote/${lote.id}/aprovar`, { etapa: 'completa', incluir3: '1' });
const ap = q.get('SELECT * FROM sel_lotes WHERE id=?', lote.id);
ok(ap.status === 'aprovado' && ap.etapa === 'completa' && ap.incluir3 === 1 && ap.aprovado_por === 'Lucas', 'Aprovar marca a etapa, as de 3 estrelas e quem aprovou');
tr = await api('/trabalho');
const g = tr.gravar.find((l) => l.id === lote.id);
ok(g && g.fotos.length === 3 && g.fotos.find((f) => f.arquivo === 'IMG_2.CR3').estrelas === 5, 'O computador recebe as estrelas finais para gravar no Lightroom');
ok((await lucas.post(`/foto/${fs3[0].id}`, { estrelas: '1' })).status === 409, 'Depois de aprovado não muda estrela enquanto grava');
await api(`/lotes/${lote.id}/progresso`, { status: 'pronto', msg: 'Gravado' });
ok(q.get('SELECT status FROM sel_lotes WHERE id=?', lote.id).status === 'pronto', 'O computador avisa que terminou');

console.log(fails ? `\n${fails} teste(s) falharam` : '\nTodos os testes passaram ✔');
server.close(); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
process.exit(fails ? 1 : 0);
