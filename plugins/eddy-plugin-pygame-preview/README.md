# Plugin Eddy — Pygame Live Preview (`pygame-preview`)

Plugin 100% isolado que executa jogos **Pygame** em modo headless (`SDL_VIDEODRIVER=dummy`) e renderiza o output interativo diretamente dentro de uma aba do **EddyEditor** (Linux e Windows).

## Como usar
1. Instale o plugin: `eddy plugin install ./plugins/eddy-plugin-pygame-preview --scope global`
2. Abra qualquer arquivo `.py` com Pygame no Eddy.
3. Abra a Paleta de Comandos (`Ctrl+Shift+P`) e execute **`Pygame: Preview Active File`**.
4. Clique sobre a tela do jogo na aba para enviar eventos de teclado e mouse diretamente ao Pygame.
