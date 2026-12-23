# Editor de foto Monte Filmes

Seleciona e edita as fotos dos casamentos no estilo Monte Filmes. É um projeto à parte do app.montefilmes.com e usa só o mesmo visual dele: as fontes Lora e Montserrat, as cores, os temas Escuro, Gold e Claro e a logo.

## Como funciona
1. **Seleção.** A equipe cria um lote no site com o nome do casal, a data e a pasta das fotos no HD. O programa do computador (`programa-pc/`) lê a pasta, acha as repetidas, tremidas, escuras e estouradas e dá **5, 3 ou 1 estrela**. Nenhuma foto é apagada. A equipe revisa no computador ou no celular, troca estrelas se quiser e escolhe a Prévia (7 dias) ou a Entrega completa (45 dias).
2. **Edição.** A equipe escolhe o estilo do lote (Monte Filmes ou Preto e branco), compara o antes e o depois de cada foto e ajusta luz, cor e P&B foto por foto.
3. **Lightroom.** O programa grava as estrelas e a edição de cada foto em `.xmp`, ao lado do RAW. No Lightroom, é só usar **Metadados › Ler metadados dos arquivos** e exportar. Se alguém já editou uma foto no Lightroom, essa edição é mantida.

## Rodar o site
- Precisa do Node 22.13 ou mais novo. Rode `npm install` e depois `npm start`.
- Variáveis:
  - `ADMIN_EMAIL` e `ADMIN_SENHA`: o primeiro acesso, que pede a troca da senha.
  - `ADMIN_NOME`, `PORT`.
  - `DATA_DIR`: onde ficam o banco e as miniaturas.
- Com Docker, o `Dockerfile` já está pronto. Guarde `/data` num volume.

## Programa do computador
Veja `programa-pc/LEIA-ME.txt`. No Windows, é só dar dois cliques em `iniciar-agente.bat`.

## Testes
- Site: `npm run teste`
- Programa: `cd programa-pc && npm install && npm run teste`

## Presets
**Usar um preset do Lightroom como estilo.** Na Edição, o master abre **Adicionar um preset do Lightroom** e escolhe o `.xmp`. Ele vira um estilo do lote. As cores ficam fixas, como no preset, e o programa acerta só o branco e a luz, iguais para as fotos da mesma cena (`programa-pc/cenas.js`), sem clarear demais. A prévia e o JPG final usam a mesma tabela de cor (`programa-pc/preset.js`). É uma aproximação do Lightroom: textura e claridade só vão no `.xmp`. Os presets ficam no banco, e não neste repositório.

Para testar numa pasta: `node programa-pc/testar-pasta.js "<pasta>" --preset "<arquivo.xmp>"`.

A pasta `presets/` tem os presets de teste do Lightroom (Base e Preto e branco), tirados das entregas.
