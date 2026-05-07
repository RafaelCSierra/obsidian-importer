# Obsidian Vault Importer — Foundry VTT

Importa notas Markdown de um vault do Obsidian para dentro do Foundry VTT v13 como **Journal Entries**, com suporte a wikilinks, frontmatter YAML, embeds de imagem e callouts (incluindo segredos do GM como páginas só-GM).

## Recursos

- **Drag-and-drop de pasta** — arrasta a pasta do vault no botão "Importar Obsidian" no header da aba Journal
- **Hierarquia preservada** — pastas do vault viram folders no Foundry
- **Wikilinks** `[[Página]]` e `[[Página|Alias]]` viram links clicáveis (`@UUID`) entre journals
- **Frontmatter YAML** — `subtitulo`, `aliases`, `lema` viram cabeçalho da página; tudo é guardado em `flags.obsidian-importer.frontmatter`
- **Embeds de imagem** `![[arquivo.png|200]]` — imagens são enviadas para `worlds/<world>/obsidian-importer/imagens/` e referenciadas no HTML
- **Callouts Obsidian** `> [!warning]+ 🔒 Segredo` — callouts viram blockquotes estilizados; segredos do GM viram páginas separadas com ownership só-GM
- **Re-importação idempotente** — match por `flags.obsidian-importer.sourcePath` preserva o id do journal (wikilinks de outros journals continuam funcionando)
- **Pt-BR + EN** em paridade

## Instalação

1. Copie a pasta `obsidian-importer/` para `<UserData>/Data/modules/` do Foundry
2. Reinicie o Foundry, abra o seu mundo dnd5e
3. **Game Settings → Manage Modules**, habilite "Obsidian Vault Importer", **Save**
4. Abra a aba **Journal** na sidebar — botão "Importar Obsidian" aparece no header

## Uso

1. Clique em "Importar Obsidian"
2. **Step 1 (Vault)** — Clique em "Selecionar pasta do vault" e escolha a pasta raiz do seu vault
3. **Step 2 (Configurar)** — Marque/desmarque pastas a importar, ajuste opções (sobrescrever, importar imagens, segredos GM, frontmatter header)
4. **Step 3 (Resultado)** — Aguarde a barra de progresso; um sumário lista journals criados/atualizados + avisos

## Configurações

- **Nome padrão da pasta raiz** — default "Obsidian Vault"
- **Segredos do GM como páginas separadas** — default ON; callouts `[!warning]` com 🔒 ou "segredo" viram páginas com ownership restrita
- **Renderizar frontmatter como cabeçalho** — default ON; mostra `subtitulo` e `aliases` no topo da página
- **Estratégia de wikilink ambíguo** — `preferSameFolder` (default) ou `alphabetical`

## Compatibilidade

- Foundry VTT v13
- Sistema D&D 5e v4.0+ (recomendado, mas o módulo só usa Journal API)

## Limitações conhecidas

- Renomear uma nota no Obsidian muda o `sourcePath` e cria duplicata na re-importação
- Block refs `[[Nota#^bloco]]` não são suportados pelo Foundry — viram link simples + warning
- Transclusão de notas inteiras `![[outra.md]]` vira link wikilink simples
- Plugins customizados (Dataview, Templater) são ignorados — o conteúdo é tratado como Markdown padrão

## Licença

MIT.
