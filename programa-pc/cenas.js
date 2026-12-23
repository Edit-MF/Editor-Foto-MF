// Branco e luz por cena: junta as fotos seguidas da mesma câmera com luz parecida e usa uma correção só,
// para fotos vizinhas não saírem com tons diferentes. A medida é a do meio (mediana): uma foto estranha não puxa o resto.
const mediana = (v) => { const s = v.filter(Number.isFinite).sort((a, b) => a - b); return s.length ? s[s.length >> 1] : null; };
const entre = (v, a, b) => Math.max(a, Math.min(b, v));

const PAUSA = 6 * 60_000; // mais de 6 minutos sem fotografar começa outra cena
const COR = 0.09;         // a cor da luz mudou uns 9% (ex.: do quarto para a varanda)
const LUZ = 1.1;          // a luz mudou mais de um stop

// Quanto clarear ou escurecer, em stops, somado à exposição do preset. Só vai meio caminho até o ideal, para manter o clima da foto.
//   alta: o tom de 95% dos pixels; se já é quase branco (vestido, parede, contraluz), quase não clareia
export function luzAutomatica({ luz, alta }) {
  if (!Number.isFinite(luz)) return 0;
  let ev = entre(0.5 * Math.log2(165 / Math.max(8, luz)), -0.45, 0.5);
  if (ev > 0 && Number.isFinite(alta)) ev = Math.min(ev, Math.max(0, 2.2 * Math.log2(250 / Math.max(1, alta))));
  if (luz < 40) ev = Math.min(ev, 0.25); // noite: não vira dia
  return ev;
}

// fotos: [{ quando, camera, rb, gb, luz, alta }]. Preenche f.cena (número), f.branco { rb, gb, aj } e f.luz_auto
export function separarCenas(fotos) {
  const boas = fotos.filter((f) => !f.erro && Number.isFinite(f.rb));
  const cams = new Map();
  for (const f of boas) { const k = f.camera || ''; (cams.get(k) || cams.set(k, []).get(k)).push(f); }
  const cenas = [];
  for (const l of cams.values()) {
    l.sort((a, b) => (a.quando ?? 0) - (b.quando ?? 0) || (a.ordemNome ?? 0) - (b.ordemNome ?? 0));
    let c = null;
    l.forEach((f, i) => {
      const a = l[i - 1], muda = (x) => {
        const u = c.slice(-7);
        return Math.abs(Math.log(x.rb / mediana(u.map((y) => y.rb)))) > COR || Math.abs(Math.log2(Math.max(4, x.luz) / Math.max(4, mediana(u.map((y) => y.luz))))) > LUZ;
      };
      const parou = a && a.quando != null && f.quando != null && f.quando - a.quando > PAUSA;
      // a luz só mudou de verdade se a próxima foto também mudou; uma sozinha é só um enquadramento diferente
      if (!c || parou || (muda(f) && (!l[i + 1] || muda(l[i + 1])))) cenas.push(c = []);
      c.push(f);
    });
  }
  cenas.sort((a, b) => (a[0].quando ?? 0) - (b[0].quando ?? 0));
  cenas.forEach((c, k) => {
    const rb = mediana(c.map((f) => f.rb)), gb = mediana(c.map((f) => f.gb)), luz = mediana(c.map((f) => f.luz)), alta = mediana(c.map((f) => f.alta));
    const ev = luzAutomatica({ luz, alta });
    for (const f of c) {
      f.cena = k + 1;
      // cada foto só varia um pouco em volta da cena: até 3% na cor e 0,07 stop na luz
      f.branco = { rb, gb, aj: entre(Math.sqrt(rb / f.rb), 0.97, 1.03) };
      f.luz_auto = ev + entre(0.3 * Math.log2(Math.max(4, luz) / Math.max(4, f.luz)), -0.07, 0.07);
    }
  });
  return cenas.length;
}
