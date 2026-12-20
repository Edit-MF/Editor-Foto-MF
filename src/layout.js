import { html, raw } from './util.js';

const TEMA = `<script>try{var t=localStorage.getItem('tema');if(t==='gold'||t==='light')document.documentElement.classList.add(t)}catch(e){}</script>`;
const head = (titulo) => html`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${titulo} · Editor de foto Monte Filmes</title><meta name="robots" content="noindex"><link rel="icon" href="/icon-192.png"><link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Lora:ital,wght@0,400;0,600;1,400;1,500&family=Montserrat:wght@400;500;600&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/app.css?v=1">${raw(TEMA)}</head>`;

const avisos = (req) => html`${req.query?.ok ? html`<div class="alert ok" role="status">${String(req.query.ok).slice(0, 200)}</div>` : ''}${req.query?.erro ? html`<div class="alert erro" role="alert">${String(req.query.erro).slice(0, 200)}</div>` : ''}`;

const TROCA = `<script>(function(){var h=document.documentElement;function marca(){var c=h.classList.contains('gold')?'g':h.classList.contains('light')?'c':'e';document.querySelectorAll('.tt button').forEach(function(b){b.classList.toggle('on',b.classList.contains(c))})}
document.querySelectorAll('.tt button').forEach(function(b){b.addEventListener('click',function(){var t=b.dataset.t;h.classList.remove('gold','light');if(t!=='escuro')h.classList.add(t);try{localStorage.setItem('tema',t)}catch(e){}marca()})});marca();
document.querySelectorAll('form[data-confirm]').forEach(function(f){f.addEventListener('submit',function(e){if(!f.dataset.ok){e.preventDefault();var b=f.querySelector('button');b.textContent='Toque de novo para confirmar';f.dataset.ok=1}})})})();</script>`;

export const layout = (req, aba, titulo, corpo) => html`${head(titulo)}<body>
<header class="topo"><a class="marca" href="/"><span class="lg"><img class="lg-d" src="/logo-gold.png" alt="Monte Filmes"><img class="lg-c" src="/logo-dark.png" alt="Monte Filmes"></span><span class="mt">Monte Filmes<small>Editor de foto</small></span></a>
<nav class="nav" aria-label="Menu"><a href="/" class="${aba === 'lotes' ? 'on' : ''}">Lotes</a><a href="/galerias" class="${aba === 'galerias' ? 'on' : ''}">Galerias</a>${req.user.papel === 'master' ? html`<a href="/equipe" class="${aba === 'equipe' ? 'on' : ''}">Equipe</a>` : ''}</nav>
<div class="tt" aria-label="Tema"><button class="e" data-t="escuro" title="Escuro" aria-label="Tema escuro"></button><button class="g" data-t="gold" title="Gold" aria-label="Tema gold"></button><button class="c" data-t="light" title="Claro" aria-label="Tema claro"></button></div>
<div class="eu"><span class="av" title="${req.user.nome}">${String(req.user.nome || '?').trim().charAt(0).toUpperCase()}</span><form method="post" action="/sair"><button class="btn o xs">Sair</button></form></div></header>
<main class="main">${avisos(req)}${corpo}</main>${raw(TROCA)}</body></html>`.toString();

export const simples = (req, titulo, corpo) => html`${head(titulo)}<body><main class="entrar"><div class="card"><div class="lg lg-grande"><img class="lg-d" src="/logo-gold.png" alt="Monte Filmes"><img class="lg-c" src="/logo-dark.png" alt="Monte Filmes"></div>${avisos(req)}${corpo}</div></main></body></html>`.toString();
