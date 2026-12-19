// Entrega no Google Drive. O login é feito pela equipe no navegador (OAuth do Google); o programa nunca vê a senha.
// Precisa do arquivo google-cliente.json (Credenciais › ID do cliente OAuth › App para computador › Baixar JSON) nesta pasta.
// O acesso pedido é só "drive.file": o programa enxerga apenas as pastas e fotos que ele mesmo criou.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { exec } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const aqui = path.dirname(fileURLToPath(import.meta.url));
export const ARQ_CLIENTE = path.join(aqui, 'google-cliente.json');
const ARQ_TOKEN = path.join(aqui, 'google-token.json');
const ESCOPO = 'https://www.googleapis.com/auth/drive.file';
const API = 'https://www.googleapis.com/drive/v3', UP = 'https://www.googleapis.com/upload/drive/v3';

function cliente() {
  if (!fs.existsSync(ARQ_CLIENTE)) throw new Error('Falta o arquivo google-cliente.json na pasta do programa.');
  const j = JSON.parse(fs.readFileSync(ARQ_CLIENTE, 'utf8'));
  const c = j.installed || j.web;
  if (!c?.client_id) throw new Error('O google-cliente.json não é de "App para computador".');
  return c;
}
export const conectado = () => fs.existsSync(ARQ_TOKEN);

// Abre o navegador para a equipe entrar na conta do drive de entrega e autorizar. Guarda só o token.
export async function conectar() {
  const c = cliente();
  const verif = crypto.randomBytes(32).toString('base64url');
  const desafio = crypto.createHash('sha256').update(verif).digest('base64url');
  const estado = crypto.randomBytes(12).toString('hex');
  const { codigo, volta } = await new Promise((ok, falha) => {
    const srv = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname !== '/') { res.writeHead(404).end(); return; }
      const certo = u.searchParams.get('state') === estado && u.searchParams.get('code');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(certo ? '<h2>Drive conectado ✔</h2><p>Pode fechar esta aba e voltar para o programa.</p>' : '<h2>Não deu certo</h2><p>Feche e tente de novo.</p>');
      srv.close();
      certo ? ok({ codigo: u.searchParams.get('code'), volta: `http://127.0.0.1:${srv.address()?.port ?? porta}/` }) : falha(new Error(u.searchParams.get('error') || 'login cancelado'));
    });
    let porta;
    srv.listen(0, '127.0.0.1', () => {
      porta = srv.address().port;
      const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
        client_id: c.client_id, redirect_uri: `http://127.0.0.1:${porta}/`, response_type: 'code', scope: ESCOPO,
        access_type: 'offline', prompt: 'consent', state: estado, code_challenge: desafio, code_challenge_method: 'S256',
      });
      console.log('\nAbrindo o navegador para entrar no Google. Se não abrir, copie este endereço:\n' + url + '\n');
      const abrir = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
      exec(abrir, () => {});
    });
    setTimeout(() => { srv.close(); falha(new Error('o login demorou demais (10 min)')); }, 10 * 60_000).unref();
  });
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({
    code: codigo, client_id: c.client_id, client_secret: c.client_secret || '', redirect_uri: volta, grant_type: 'authorization_code', code_verifier: verif }) });
  const t = await r.json();
  if (!t.refresh_token) throw new Error('o Google não devolveu a autorização: ' + (t.error_description || t.error || r.status));
  await fsp.writeFile(ARQ_TOKEN, JSON.stringify({ refresh_token: t.refresh_token }), { mode: 0o600 });
  return true;
}

let acesso = null;
async function token() {
  if (acesso && acesso.expira > Date.now() + 60_000) return acesso.token;
  if (!conectado()) throw new Error('O drive de entrega ainda não foi conectado. Rode "conectar-drive.bat".');
  const c = cliente(), { refresh_token } = JSON.parse(fs.readFileSync(ARQ_TOKEN, 'utf8'));
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ refresh_token, client_id: c.client_id, client_secret: c.client_secret || '', grant_type: 'refresh_token' }) });
  const t = await r.json();
  if (!t.access_token) throw new Error('o acesso ao drive expirou: rode "conectar-drive.bat" de novo (' + (t.error || r.status) + ')');
  acesso = { token: t.access_token, expira: Date.now() + (t.expires_in || 3000) * 1000 };
  return acesso.token;
}
async function g(url, opts = {}) {
  for (let tent = 0; ; tent++) {
    const r = await fetch(url, { ...opts, headers: { authorization: 'Bearer ' + await token(), ...(opts.headers || {}) } });
    if (r.ok) return r.status === 204 ? null : r.json();
    if (tent < 4 && (r.status === 429 || r.status >= 500)) { await new Promise((ok) => setTimeout(ok, 1000 * 2 ** tent)); continue; }
    throw new Error(`Google Drive respondeu ${r.status}: ${(await r.text()).slice(0, 200)}`);
  }
}
const aspas = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

// Acha (ou cria) uma pasta pelo nome dentro de `pai` ('root' = Meu Drive)
export async function pasta(nome, pai = 'root') {
  const q = `name='${aspas(nome)}' and mimeType='application/vnd.google-apps.folder' and '${pai}' in parents and trashed=false`;
  const r = await g(`${API}/files?` + new URLSearchParams({ q, fields: 'files(id,webViewLink)', spaces: 'drive' }));
  if (r.files?.length) return r.files[0];
  return g(`${API}/files?fields=id,webViewLink`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: nome, mimeType: 'application/vnd.google-apps.folder', parents: [pai] }) });
}
async function existentes(pai) {
  const nomes = new Set(); let pageToken;
  do {
    const r = await g(`${API}/files?` + new URLSearchParams({ q: `'${pai}' in parents and trashed=false`, fields: 'nextPageToken,files(name)', pageSize: '1000', ...(pageToken ? { pageToken } : {}) }));
    for (const f of r.files || []) nomes.add(f.name);
    pageToken = r.nextPageToken;
  } while (pageToken);
  return nomes;
}
// Envio em partes (resumable): aguenta arquivos grandes e internet instável
async function enviarArquivo(arquivo, pai) {
  const dados = await fsp.readFile(arquivo);
  const ini = await fetch(`${UP}/files?uploadType=resumable`, { method: 'POST', headers: { authorization: 'Bearer ' + await token(), 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': 'image/jpeg', 'x-upload-content-length': String(dados.length) },
    body: JSON.stringify({ name: path.basename(arquivo), parents: [pai] }) });
  if (!ini.ok) throw new Error(`não consegui começar o envio de ${path.basename(arquivo)} (${ini.status})`);
  const url = ini.headers.get('location');
  for (let tent = 0; ; tent++) {
    const r = await fetch(url, { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: dados }).catch((e) => ({ ok: false, status: 0, e }));
    if (r.ok) return;
    if (tent >= 4) throw new Error(`falhou o envio de ${path.basename(arquivo)} (${r.status})`);
    await new Promise((ok) => setTimeout(ok, 1500 * 2 ** tent));
  }
}

// Entrega: cria "19.12.2026_Luiza e Pedro/Prévia" (ou /Fotos), envia os JPG que ainda não estão lá e devolve o link da pasta do casal (qualquer pessoa com o link pode ver)
export async function entregar({ nomePasta, subpasta, arquivos, aoAvancar }) {
  const casal = await pasta(nomePasta);
  const destino = await pasta(subpasta, casal.id);
  const ja = await existentes(destino.id);
  const faltam = arquivos.filter((a) => !ja.has(path.basename(a)));
  let i = 0, feitos = 0;
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (i < faltam.length) { const a = faltam[i++]; await enviarArquivo(a, destino.id); feitos++; if (aoAvancar) await aoAvancar(feitos, faltam.length); }
  }));
  await g(`${API}/files/${casal.id}/permissions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role: 'reader', type: 'anyone' }) }).catch(() => {});
  const info = await g(`${API}/files/${casal.id}?fields=webViewLink`);
  return { link: info.webViewLink, enviados: feitos, jaEstavam: arquivos.length - faltam.length };
}

// Nome da pasta do casal: "dd.mm.aaaa_Nome do casal"
export const nomeDaPasta = (dataEvento, nome) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dataEvento || '');
  const limpo = String(nome || 'Casal').replace(/[\\/:*?"<>|]/g, '').trim();
  return (m ? `${m[3]}.${m[2]}.${m[1]}_` : '') + limpo;
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === 'conectar') {
  conectar().then(() => console.log('\n✅ Drive de entrega conectado. Pode fechar esta janela.\n')).catch((e) => { console.log('\n⚠ ' + e.message + '\n'); process.exitCode = 1; });
}
