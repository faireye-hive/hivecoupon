# Inventário de textos para i18n

Os catálogos estão em `src/locales/`; inglês (`en`) é o idioma padrão e português do Brasil (`pt-BR`) também está disponível. Os IDs de tradução são nomes estáveis por contexto, em vez de frases como chave, para permitir ajustar uma tradução sem alterar a lógica. `src/i18n.js` fornece `t('secao.chave', { variavel })`, guarda a localidade selecionada e exporta `setLocale()`.

## Escopo incluído no catálogo

- Metadados, navegação, rótulos de pesquisa, ações, categorias e ordenação.
- Hero, feed, estados vazio/carregando/erro, filtro e visualização.
- Cards e detalhes da oferta: descontos, favoritos, votos, comentários, ações e mensagens.
- Formulários de login, publicação, respostas e respectivos placeholders, validações e estados de envio.
- Conteúdo lateral, rodapé, notificações e unidades de tempo.
- Erros de rede/API e mensagens do Hive Keychain.

## Onde procurar texto visível e acessível

- `index.html`: fallback inicial de `lang`, título e descrição SEO. `main.js` atualiza esses metadados com o catálogo selecionado durante a inicialização.
- `src/main.js`: templates da interface, atributos ARIA, placeholders, estado do feed, oferta/detalhe, comentários, notificações e rótulos dos botões já consultam o catálogo. Strings vindas da blockchain (título, descrição, loja, cupom, tags e conta) são conteúdo do usuário e não devem ser traduzidas automaticamente. Valores internos usados em filtros e no protocolo continuam canônicos; renderize seus rótulos com o catálogo.
- `src/hive.js`: erros do RPC/HAFSQL, login e Keychain consultam o catálogo. Mensagens livres devolvidas pelo nó ou pelo Keychain são externas e permanecem no idioma original.
- `src/style.css`: textos em `content` de pseudo-elementos, se adicionados, também são conteúdo localizável. Atualmente os estilos não definem cópia de interface.

## Próximos passos para adicionar outro idioma

1. Criar um arquivo de catálogo com tag BCP 47 e as mesmas chaves e variáveis.
2. Registrar o catálogo em `src/i18n.js` e incluir o novo idioma no controle de alternância do cabeçalho, usando `setLocale()`.
3. Manter os valores canônicos de categorias e filtros estáveis; traduzir apenas os rótulos exibidos.
4. Mover formatação de moeda e data para formatadores por localidade; moeda de uma oferta deve refletir a moeda publicada, não necessariamente o idioma da interface.
5. Rodar `npm run check:i18n` para validar chaves e interpoladores e `npm run build`.
