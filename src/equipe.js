// Entrar, sair, trocar senha e a equipe (o master cadastra quem pode usar)
import express from 'express';
import { q } from './db.js';
import { html, back } from './util.js';
import { layout, simples } from './layout.js';
import { precisaLogin, soMaster, entrar, sair, usuarioDa, confereSenha, hashSenha, senhaFraca, bloqueado, errou, acertou } from './auth.js';

export const router = express.Router();

router.get('/entrar', (req, res) => {
  if (usuarioDa(req)) return res.redirect('/');
  res.send(simples(req, 'Entrar', html`<h1 style="text-align:center;font-size:30px">Seleção de <em>fotos</em></h1>
<p class="sub" style="text-align:center;margin:0 0 22px">Acesso da equipe Monte Filmes</p>
<form method="post" action="/entrar"><label class="fl" for="em">E-mail</label><input id="em" name="email" type="email" autocomplete="username" required style="margin-bottom:14px">
<label class="fl" for="se">Senha</label><input id="se" name="senha" type="password" autocomplete="current-password" required style="margin-bottom:20px">
<button class="btn" style="width:100%">Entrar</button></form>`));
});
router.post('/entrar', (req, res) => {
  const ip = req.ip;
  if (bloqueado(ip)) return res.status(429).send(simples(req, 'Entrar', html`<p>Muitas tentativas. Espere 15 minutos.</p><a class="btn o" href="/entrar">Voltar</a>`));
  const u = q.get('SELECT * FROM usuarios WHERE email=? AND ativo=1', String(req.body.email || '').trim());
  if (!u || !confereSenha(req.body.senha, u.senha)) { errou(ip); return res.status(401).send(simples({ query: { erro: 'E-mail ou senha incorretos.' } }, 'Entrar', html`<a class="btn o" href="/entrar" style="width:100%">Tentar de novo</a>`)); }
  acertou(ip); entrar(req, res, u);
  res.redirect(u.trocar_senha ? '/senha' : '/');
});
router.post('/sair', (req, res) => { sair(req, res); res.redirect('/entrar'); });

router.get('/senha', precisaLogin, (req, res) => {
  res.send(simples(req, 'Senha', html`<h1 style="font-size:28px">Crie sua <em>senha</em></h1><p class="sub">Use pelo menos 8 caracteres.</p>
<form method="post" action="/senha"><label class="fl" for="n1">Nova senha</label><input id="n1" name="nova" type="password" autocomplete="new-password" required minlength="8" style="margin-bottom:14px">
<label class="fl" for="n2">Repita a senha</label><input id="n2" name="conf" type="password" autocomplete="new-password" required minlength="8" style="margin-bottom:20px">
<button class="btn" style="width:100%">Salvar</button></form>`));
});
router.post('/senha', precisaLogin, (req, res) => {
  const { nova, conf } = req.body;
  const erro = senhaFraca(nova) || (nova !== conf ? 'As senhas não são iguais.' : '');
  if (erro) return back(res, '/senha', '', erro);
  q.run('UPDATE usuarios SET senha=?, trocar_senha=0 WHERE id=?', hashSenha(nova), req.user.id);
  back(res, '/', 'Senha salva.');
});

router.get('/equipe', precisaLogin, soMaster, (req, res) => {
  const us = q.all('SELECT * FROM usuarios ORDER BY ativo DESC, nome');
  res.send(layout(req, 'equipe', 'Equipe', html`<div class="eyebrow">Equipe</div><h1>Quem pode <em>entrar.</em></h1>
<div class="card" style="margin:18px 0"><h2>Adicionar pessoa</h2><form method="post" action="/equipe" class="eq-form">
<div><label class="fl" for="nm">Nome</label><input id="nm" name="nome" required maxlength="60"></div>
<div><label class="fl" for="em">E-mail</label><input id="em" name="email" type="email" required maxlength="120"></div>
<div><label class="fl" for="sp">Senha provisória</label><input id="sp" name="senha" required minlength="8" maxlength="80"></div>
<div style="align-self:end"><button class="btn">Adicionar</button></div></form>
<p class="sub" style="font-size:13px;margin:10px 0 0">A pessoa cria a própria senha no primeiro acesso.</p></div>
<div class="card"><table><tr><th>Nome</th><th>E-mail</th><th>Acesso</th><th></th></tr>
${us.map((u) => html`<tr><td>${u.nome}</td><td>${u.email}</td><td>${u.papel === 'master' ? 'Master' : u.ativo ? 'Equipe' : 'Desativado'}</td>
<td>${u.papel !== 'master' ? html`<form method="post" action="/equipe/${u.id}/ativo"><button class="btn o xs">${u.ativo ? 'Desativar' : 'Reativar'}</button></form>` : ''}</td></tr>`)}</table></div>
<style>.eq-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px}</style>`));
});
router.post('/equipe', precisaLogin, soMaster, (req, res) => {
  const nome = String(req.body.nome || '').trim().slice(0, 60), email = String(req.body.email || '').trim().toLowerCase().slice(0, 120);
  const erro = !nome || !/^\S+@\S+\.\S+$/.test(email) ? 'Preencha nome e e-mail.' : senhaFraca(req.body.senha) || (q.get('SELECT 1 FROM usuarios WHERE email=?', email) ? 'Este e-mail já está cadastrado.' : '');
  if (erro) return back(res, '/equipe', '', erro);
  q.run('INSERT INTO usuarios(nome, email, senha, trocar_senha) VALUES(?,?,?,1)', nome, email, hashSenha(req.body.senha));
  back(res, '/equipe', `${nome} pode entrar agora.`);
});
router.post('/equipe/:id/ativo', precisaLogin, soMaster, (req, res) => {
  const u = q.get("SELECT * FROM usuarios WHERE id=? AND papel!='master'", Number(req.params.id) || 0);
  if (!u) return back(res, '/equipe', '', 'Pessoa não encontrada.');
  q.run('UPDATE usuarios SET ativo=? WHERE id=?', u.ativo ? 0 : 1, u.id);
  if (u.ativo) q.run('DELETE FROM sessoes WHERE usuario_id=?', u.id);
  back(res, '/equipe', u.ativo ? `${u.nome} não entra mais.` : `${u.nome} pode entrar de novo.`);
});
