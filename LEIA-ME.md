# Monte Filmes · Seleção de fotos

Projeto à parte do app.montefilmes.com. Usa só o mesmo visual (fontes Lora e Montserrat, cores e temas Escuro, Gold e Claro, logo).

## Como funciona
1. A equipe cria um **lote** no site: nome do casal, data e a pasta das fotos no HD.
2. O **programa do computador** (`agente-selecao/`) lê a pasta, acha repetidas, tremidas, escuras e estouradas e dá **5, 3 ou 1 estrela**. Nada é apagado.
3. A equipe revisa no site (computador ou celular), troca estrelas e **aprova** a Prévia (7 dias) ou a Entrega completa (45 dias).
4. O programa grava as estrelas e a edição Monte Filmes em `.xmp` ao lado de cada RAW. No Lightroom: **Metadados › Ler metadados dos arquivos**.

## Rodar o site
- Node 22.13 ou mais novo. `npm install` e `npm start`.
- Variáveis: `ADMIN_EMAIL`, `ADMIN_SENHA` (primeiro acesso, pede troca de senha), `ADMIN_NOME`, `PORT`, `DATA_DIR` (onde ficam o banco e as miniaturas).
- Com Docker: o `Dockerfile` já está pronto; guarde `/data` num volume.

## Testes
- Site: `npm run teste`
- Programa do computador: `cd agente-selecao && npm install && npm run teste`

## Presets
`presets/` tem os presets de teste do Lightroom (Base e Preto e branco), tirados das entregas.
