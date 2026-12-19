// Login da equipe: senha com scrypt, sessão com token aleatório (só o hash fica no banco)
import crypto from 'node:crypto';
import { q } from './db.js';

const DIAS = 30, COOKIE = 'mfs';
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

export const hashSenha = (senha) => { const sal = crypto.randomBytes(16); return `s1$${sal.toString('hex')}$${crypto.scryptSync(String(senha), sal, 32).toString('hex')}`; };
export const confereSenha = (senha, guardada) => {
  const [v, sal, h] = String(guardada || '').split('$'); if (v !== 's1' || !sal || !h) return false;
  const a = crypto.scryptSync(String(senha), Buffer.from(sal, 'hex'), 32), b = Buffer.from(h, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
export const senhaFraca = (s) => (String(s || '').length < 8 ? 'A senha precisa ter pelo menos 8 caracteres.' : '');

// Cria o master de ADMIN_EMAIL com a senha provisória ADMIN_SENHA (pede troca da senha no primeiro login).
// Se esse e-mail já existe, não mexe nele; trocar ADMIN_EMAIL no servidor acrescenta um master novo.
export function criarMaster() {
  const email = process.env.ADMIN_EMAIL, senha = process.env.ADMIN_SENHA;
  if (!email || !senha) { if (!q.get("SELECT 1 FROM usuarios WHERE papel='master'")) console.log('⚠ Defina ADMIN_EMAIL e ADMIN_SENHA para criar o primeiro acesso.'); return; }
  if (q.get('SELECT 1 FROM usuarios WHERE email=?', email)) return;
  q.run("INSERT INTO usuarios(nome, email, senha, papel, trocar_senha) VALUES(?,?,?,'master',1)", process.env.ADMIN_NOME || 'Lucas', email, hashSenha(senha));
  console.log('Primeiro acesso criado para', email);
}

const cookies = (req) => Object.fromEntries(String(req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
const segura = (req) => req.secure || req.headers['x-forwarded-proto'] === 'https';

export function entrar(req, res, usuario) {
  const token = crypto.randomBytes(32).toString('base64url');
  q.run('INSERT INTO sessoes(token, usuario_id, expira) VALUES(?,?,?)', sha(token), usuario.id, Date.now() + DIAS * 864e5);
  q.run('DELETE FROM sessoes WHERE expira < ?', Date.now());
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DIAS * 86400}${segura(req) ? '; Secure' : ''}`);
}
export function sair(req, res) {
  const t = cookies(req)[COOKIE]; if (t) q.run('DELETE FROM sessoes WHERE token=?', sha(t));
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}
export function usuarioDa(req) {
  const t = cookies(req)[COOKIE]; if (!t) return null;
  return q.get('SELECT u.* FROM sessoes s JOIN usuarios u ON u.id=s.usuario_id WHERE s.token=? AND s.expira>? AND u.ativo=1', sha(t), Date.now()) || null;
}
export const precisaLogin = (req, res, next) => {
  req.user = usuarioDa(req);
  if (!req.user) return res.redirect('/entrar');
  if (req.user.trocar_senha && req.path !== '/senha') return res.redirect('/senha');
  next();
};
export const soMaster = (req, res, next) => (req.user?.papel === 'master' ? next() : res.status(403).send('Só o master pode fazer isso.'));

// Tentativas de login: até 8 erradas a cada 15 minutos por IP
const erros = new Map();
export const bloqueado = (ip) => { const e = erros.get(ip); return e && e.n >= 8 && Date.now() - e.t < 15 * 60e3; };
export const errou = (ip) => { const e = erros.get(ip); erros.set(ip, e && Date.now() - e.t < 15 * 60e3 ? { n: e.n + 1, t: e.t } : { n: 1, t: Date.now() }); };
export const acertou = (ip) => erros.delete(ip);
