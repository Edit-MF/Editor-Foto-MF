// Monte Filmes · Seleção de fotos (projeto à parte do app.montefilmes.com)
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { criarMaster } from './auth.js';
import { router as equipe } from './equipe.js';
import { router as selecao, api } from './selecao.js';

const aqui = path.dirname(fileURLToPath(import.meta.url));
export const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'" });
  next();
});
app.get('/saude', (_req, res) => res.send('ok'));
app.use(express.static(path.join(aqui, '..', 'public'), { maxAge: '7d' }));
app.use('/api/selecao', api); // o programa do computador (usa a chave, não o login)
app.use(express.urlencoded({ extended: false, limit: '100kb' }));
// Formulários só valem vindos deste mesmo site
app.use((req, res, next) => {
  if (req.method !== 'POST') return next();
  const o = req.get('origin') || req.get('referer') || '';
  try { if (new URL(o).host === req.get('host')) return next(); } catch {}
  res.status(403).send('Pedido recusado.');
});
app.use(equipe);
app.use(selecao);
app.use((_req, res) => res.status(404).send('Página não encontrada. <a href="/">Voltar</a>'));

criarMaster();
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const porta = Number(process.env.PORT) || 3000;
  app.listen(porta, () => console.log(`Seleção de fotos em http://localhost:${porta}`));
}
