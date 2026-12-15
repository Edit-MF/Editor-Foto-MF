// HTML com escape automático: html`...${valor}...` escapa tudo, raw() marca o que já é HTML
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Raw(String(s ?? ''));
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const part = (v) => (v instanceof Raw ? v.s : Array.isArray(v) ? v.map(part).join('') : esc(v));
export function html(strings, ...vals) {
  let out = '';
  strings.forEach((s, i) => { out += s + (i < vals.length ? part(vals[i]) : ''); });
  return new Raw(out);
}
export const dmy = (iso) => { if (!iso) return '—'; const d = String(iso).slice(0, 10).split('-'); return d.length === 3 ? `${d[2]}/${d[1]}/${d[0]}` : iso; };
export const dmyHm = (iso) => { if (!iso) return '—'; const d = new Date(iso.includes('T') || iso.includes('Z') ? iso : iso.replace(' ', 'T') + 'Z'); return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' }); };
// Volta para a página com um aviso (?ok=... ou ?erro=...)
export const back = (res, to, ok, erro) => { const [p, h] = to.split('#'); res.redirect(`${p}${p.includes('?') ? '&' : '?'}${ok ? 'ok=' + encodeURIComponent(ok) : 'erro=' + encodeURIComponent(erro)}${h ? '#' + h : ''}`); };
