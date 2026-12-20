# Plugin Eddy — RPG Maker MV / MZ Studio (`rpgmaker`)

Plugin 100% isolado para desenvolvimento de jogos e plugins **RPG Maker MV e MZ** no **EddyEditor**.

## Funcionalidades
- **Detecção automática de versão (`auto`):** identifica `Game.rpgproject` (MV) ou `game.rmmzproject` (MZ), com opção de override manual (`auto | mv | mz`) em **Configurações → Plugins**.
- **Autocomplete Contextual (via `ctx.editor.registerCompletionProvider`):**
  - Globais e classes do engine (`$gameParty`, `$gameSwitches`, `$gameVariables`, `PluginManager`, `SceneManager`, `Window_Base`, etc.) ajustados para MV ou MZ.
  - Leitura dinâmica de `data/System.json` para sugerir IDs e nomes reais de **Switches** e **Variáveis** ao digitar `$gameSwitches.value(` ou `$gameVariables.value(`.
- **Live Preview em Aba:** executa o jogo HTML5/PixiJS nativamente em uma aba do Eddy pela Paleta de Comandos (**`RPG Maker: Open Live Preview`**).

## Instalação
```bash
eddy plugin install ./plugins/eddy-plugin-rpgmaker --scope global
```
