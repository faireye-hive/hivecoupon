# CUpom

Site de ofertas e cupons da comunidade Hive, criado com Vite. Ofertas e votos são publicados como operações `custom_json` identificadas por `cupom_offers`; comentários novos usam o próprio ID curto da oferta como `custom_id`. A chave `app` dentro do JSON continua indicando o formato `cupom_comments`. As operações são assinadas localmente pelo Hive Keychain.

IDs novos são curtos e tipados: ofertas usam `of-` seguido de 12 caracteres aleatórios e comentários usam `cm-` seguido de 12 caracteres. `parentId` referencia o `commentId` pai; IDs UUID já publicados continuam válidos. Como o Hive limita o `custom_id` a 32 caracteres, UUIDs antigos usam o formato compacto sem hífens como `custom_id`.

## Personalizar configurações

Edite [`src/config.json`](src/config.json) para ajustar os nós RPC, o endereço HAFSQL, os IDs e versão do formato `custom_json`, a paginação, a moeda, as cores, os ícones, o tamanho e o arredondamento dos botões, as lojas e categorias exibidas.

- `ui.theme` define as cores principais da interface.
- `ui.buttons` define a altura mínima e o arredondamento dos botões principais.
- `ui.icons` contém os caminhos SVG dos ícones usados na interface. Cada tela referencia um nome, como `plus`, `search` ou `game`; edite o desenho associado para personalizar esse ícone.
- Os textos dos botões continuam nos catálogos `src/locales/`, para que a personalização visual não misture idiomas.

- `customJson.offersId` (`cupom_offers`) identifica ofertas e votos.
- `customJson.commentsId` (`cupom_comments`) é o identificador do formato dos comentários antigos; comentários novos usam o ID curto da oferta como `custom_id`.
- `customJson.version` precisa continuar `1` para manter compatibilidade com os dados já publicados.

Trocar os IDs altera quais operações o site encontra. Mantenha os valores atuais para continuar lendo as publicações existentes.

## Desenvolvimento local

```sh
npm ci
npm run dev
```

## Publicação

O GitHub Actions compila o site e publica `dist/` no GitHub Pages sempre que há um push para `main`. A configuração do Vite usa a base `/hivecoupon/` para o endereço do projeto:

`https://faireye-hive.github.io/hivecoupon/`

O login precisa da extensão Hive Keychain habilitada em um navegador compatível. A leitura pública das operações usa HAFSQL.
