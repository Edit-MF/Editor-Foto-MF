// Entende o briefing da edição (texto livre ou ditado) e transforma em instruções para o programa do computador:
// pastas para explorar, câmeras com a foto do relógio, estilo, o que priorizar e o que evitar.
// Usa o Claude quando o servidor tem ANTHROPIC_API_KEY. Sem chave, a equipe preenche os campos à mão.
import Anthropic from '@anthropic-ai/sdk';
import { jsonSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/json-schema';

export const temClaude = () => !!process.env.ANTHROPIC_API_KEY;

const ESQUEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['pastas', 'cameras', 'estilo', 'prioridades', 'evitar', 'duvidas'],
  properties: {
    pastas: { type: 'array', items: { type: 'string' }, description: 'Endereços de pastas (Windows) que o programa deve explorar, além da pasta principal. Só os que o texto disser.' },
    cameras: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['nome', 'relogio', 'hora', 'pastas'],
        properties: {
          nome: { type: 'string', description: 'Nome da câmera ou de quem fotografou (ex.: Sony A7 III do Dan).' },
          relogio: { type: 'string', description: 'Nome do arquivo da foto do relógio tirada por esta câmera, ou vazio se o texto não disser.' },
          hora: { type: 'string', description: 'Hora que aparece no relógio dessa foto, no formato HH:MM:SS (ou HH:MM), ou vazio.' },
          pastas: { type: 'string', description: 'Pastas onde estão as fotos desta câmera, uma por linha, ou vazio.' },
        },
      },
    },
    estilo: { type: 'string', description: 'Como deve ser a cor e o estilo da edição deste evento, em uma ou duas frases.' },
    prioridades: { type: 'string', description: 'O que priorizar na seleção e na edição (momentos, pessoas, cenas), uma por linha.' },
    evitar: { type: 'string', description: 'O que evitar ou tirar (fotos, objetos, pessoas), uma por linha.' },
    duvidas: { type: 'array', items: { type: 'string' }, description: 'O que ficou faltando para o programa conseguir seguir o briefing (ex.: a hora do relógio da câmera 2).' },
  },
};

const SISTEMA = `Você ajuda a equipe da Monte Filmes, uma produtora de fotos de casamento, a preparar a seleção e a edição de um evento.
O fotógrafo escreve ou dita, em português e sem formato, como deve ser a edição: quais pastas do HD o programa deve explorar, quantas câmeras foram usadas, a foto do relógio tirada para sincronizar o horário das câmeras, o estilo, o que priorizar e o que evitar.
Extraia só o que o texto diz; não invente pastas, arquivos nem horários. Quando faltar algo de que o programa precisa (por exemplo o nome do arquivo da foto do relógio ou a hora que aparece nele), coloque em "duvidas", em frases curtas e simples, falando com o fotógrafo.
Escreva em português do Brasil, simples e direto.`;

export async function entenderBriefing(texto, contexto = {}) {
  if (!temClaude()) throw new Error('O entendimento automático do briefing ainda não está ligado no servidor.');
  const client = new Anthropic();
  const pedido = `Evento: ${contexto.nome || ''}${contexto.data ? ' em ' + contexto.data : ''}.\nPasta principal das fotos: ${contexto.pasta || '(não informada)'}.\n\nBriefing:\n${texto}`;
  const r = await client.messages.parse({
    model: 'claude-opus-5-5',
    max_tokens: 16000,
    output_config: { effort: 'medium', format: jsonSchemaOutputFormat(ESQUEMA) },
    system: SISTEMA,
    messages: [{ role: 'user', content: pedido }],
  });
  if (r.stop_reason === 'refusal') throw new Error('Não consegui entender este briefing. Preencha os campos à mão.');
  if (!r.parsed_output) throw new Error('A resposta veio incompleta. Tente de novo.');
  return r.parsed_output;
}
