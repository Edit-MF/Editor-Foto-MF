// Acha os rostos e avisa quando os olhos parecem fechados (ou olhando para baixo). Roda no próprio computador, sem internet.
// Nunca reprova sozinho: olho fechado pode ser proposital (beijo, abraço, emoção). Só impede a foto de ganhar 5 estrelas sem a equipe conferir.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const aqui = path.dirname(fileURLToPath(import.meta.url));
const pasta = (p) => path.join(aqui, 'node_modules', ...p.split('/'));
let human = null, falhou = false;

async function carregar() {
  if (human || falhou) return human;
  try {
    const H = createRequire(import.meta.url)(pasta('@vladmandic/human/dist/human.node-wasm.js'));
    // o Human busca os modelos com fetch: deixa ele ler os arquivos locais
    const original = globalThis.fetch;
    globalThis.fetch = async (u, o) => {
      const s = String(u);
      if (!s.startsWith('file://')) return original(u, o);
      return new Response(fs.readFileSync(new URL(s)), { status: 200, headers: { 'content-type': s.endsWith('.json') ? 'application/json' : 'application/octet-stream' } });
    };
    const url = (p) => 'file:///' + pasta(p).replace(/\\/g, '/').replace(/^\/+/, '') + '/';
    const h = new H.Human({
      backend: 'wasm', wasmPath: url('@tensorflow/tfjs-backend-wasm/dist'), modelBasePath: url('@vladmandic/human/models'), debug: false,
      face: { enabled: true, detector: { maxDetected: 12, minConfidence: 0.4, rotation: false }, mesh: { enabled: true }, iris: { enabled: false }, emotion: { enabled: false }, description: { enabled: false }, antispoof: { enabled: false }, liveness: { enabled: false } },
      body: { enabled: false }, hand: { enabled: false }, object: { enabled: false }, gesture: { enabled: false }, segmentation: { enabled: false },
    });
    await h.load();
    human = h;
  } catch (e) { falhou = true; console.log('⚠ Detector de olhos indisponível neste computador:', e.message); }
  return human;
}

// Abertura do olho (EAR): ~0,3 aberto, abaixo de 0,2 fechado ou olhando para baixo
const abertura = (m, [a, b, c, d, e, f]) => {
  const dist = (i, j) => Math.hypot(m[i][0] - m[j][0], m[i][1] - m[j][1]);
  return (dist(b, f) + dist(c, e)) / (2 * dist(a, d));
};
const OLHO_E = [33, 160, 158, 133, 153, 144], OLHO_D = [362, 385, 387, 263, 373, 380];
export const FECHADO = 0.2;

// rgb: Buffer RGB de largura w e altura h (de preferência ~1600 px). Devolve { rostos, olhosFechados } ou null se o detector não estiver disponível.
export async function olhar(rgb, w, h) {
  const hm = await carregar();
  if (!hm) return null;
  const t = hm.tf.tensor(new Int32Array(rgb), [1, h, w, 3], 'int32');
  try {
    const r = await hm.detect(t);
    const rostos = r.face.filter((f) => f.mesh && f.mesh.length >= 400 && f.box[2] >= 40).sort((a, b) => b.box[2] * b.box[3] - a.box[2] * a.box[3]);
    if (!rostos.length) return { rostos: 0, olhosFechados: false };
    // olha o rosto principal (o maior) e os que têm quase o mesmo tamanho dele
    const principais = rostos.filter((f) => f.box[2] >= rostos[0].box[2] * 0.8);
    const fechados = principais.filter((f) => Math.max(abertura(f.mesh, OLHO_E), abertura(f.mesh, OLHO_D)) < FECHADO);
    return { rostos: rostos.length, olhosFechados: fechados.length > 0 };
  } finally { t.dispose(); }
}
