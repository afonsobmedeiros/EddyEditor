const SHARED_GLOBALS = [
  { label: '$gameParty', detail: 'Game_Party', info: 'Party atual (ouro, itens, membros)', type: 'variable' },
  { label: '$gameActors', detail: 'Game_Actors', info: 'Todos os personagens do jogo', type: 'variable' },
  { label: '$gameMap', detail: 'Game_Map', info: 'Mapa atual, eventos e tiles', type: 'variable' },
  { label: '$gamePlayer', detail: 'Game_Player', info: 'Jogador no mapa', type: 'variable' },
  { label: '$gameSwitches', detail: 'Game_Switches', info: 'Switches globais (.value(id), .setValue(id, bool))', type: 'variable' },
  { label: '$gameVariables', detail: 'Game_Variables', info: 'Variáveis globais (.value(id), .setValue(id, val))', type: 'variable' },
  { label: '$gameMessage', detail: 'Game_Message', info: 'Fila de mensagens e escolhas', type: 'variable' },
  { label: '$gameSystem', detail: 'Game_System', info: 'Configurações do sistema e save', type: 'variable' },
  { label: '$dataActors', detail: 'Actor[]', info: 'Banco de dados de Actors', type: 'constant' },
  { label: '$dataItems', detail: 'Item[]', info: 'Banco de dados de Itens', type: 'constant' },
  { label: '$dataSkills', detail: 'Skill[]', info: 'Banco de dados de Skills', type: 'constant' },
  { label: '$dataSystem', detail: 'System', info: 'Dados de data/System.json', type: 'constant' },
  { label: 'PluginManager', detail: 'Static', info: 'Gerenciador de plugins e parâmetros', type: 'class' },
  { label: 'SceneManager', detail: 'Static', info: 'Gerenciador de cenas (push, goto, pop)', type: 'class' },
  { label: 'DataManager', detail: 'Static', info: 'Carregamento de banco de dados e saves', type: 'class' },
  { label: 'AudioManager', detail: 'Static', info: 'BGM, BGS, ME e SE', type: 'class' },
  { label: 'Window_Base', detail: 'Class', info: 'Classe base de todas as janelas', type: 'class' },
  { label: 'Scene_Map', detail: 'Class', info: 'Cena principal do mapa', type: 'class' },
  { label: 'Scene_Battle', detail: 'Class', info: 'Cena de batalha', type: 'class' },
];

const MZ_ONLY = [
  { label: 'PluginManager.registerCommand', detail: 'MZ API', info: 'Registra comando de plugin no RPG Maker MZ', type: 'method', apply: 'PluginManager.registerCommand(pluginName, "commandName", (args) => {\n  \n});' },
  { label: '@target MZ', detail: 'MZ Header', info: 'Declara compatibilidade com RPG Maker MZ', type: 'snippet' },
  { label: '@command', detail: 'MZ Header', info: 'Declara um Plugin Command no cabeçalho MZ', type: 'snippet' },
  { label: '@arg', detail: 'MZ Header', info: 'Declara um argumento de Plugin Command no MZ', type: 'snippet' },
  { label: 'new Rectangle', detail: 'MZ Window', info: 'Retângulo usado no initialize(rect) de Window_Base no MZ', type: 'class', apply: 'new Rectangle(0, 0, Graphics.boxWidth, Graphics.boxHeight)' },
];

const MV_ONLY = [
  { label: 'Game_Interpreter.prototype.pluginCommand', detail: 'MV API', info: 'Hook clássico de Plugin Command no RPG Maker MV', type: 'method' },
  { label: 'Window_Base.prototype.initialize', detail: 'MV Window', info: 'Assinatura MV: initialize(x, y, width, height)', type: 'method' },
];

export function activate(ctx) {
  let projectInfo = { engine: 'unknown', hasIndex: false, switches: [], variables: [], gameTitle: '' };

  async function refreshInfo() {
    try {
      projectInfo = await ctx.api.fetch('/info');
    } catch {}
  }

  refreshInfo();

  // 1. Register contextual autocomplete for JavaScript files
  ctx.editor.registerCompletionProvider(['javascript'], async ({ lineBeforeCursor }) => {
    const items = [...SHARED_GLOBALS];

    if (projectInfo.engine === 'mz') items.push(...MZ_ONLY);
    else if (projectInfo.engine === 'mv') items.push(...MV_ONLY);
    else items.push(...MZ_ONLY, ...MV_ONLY);

    // Dynamic switch ID/name suggestions inside $gameSwitches.value( / setValue(
    if (/\$gameSwitches\.(?:value|setValue)\(\s*\d*$/.test(lineBeforeCursor)) {
      return projectInfo.switches.map((s) => ({
        label: `${s.id} /* ${s.name} */`,
        apply: String(s.id),
        detail: `Switch #${s.id}`,
        info: s.name,
        type: 'constant',
        boost: 20,
      }));
    }

    // Dynamic variable ID/name suggestions inside $gameVariables.value( / setValue(
    if (/\$gameVariables\.(?:value|setValue)\(\s*\d*$/.test(lineBeforeCursor)) {
      return projectInfo.variables.map((v) => ({
        label: `${v.id} /* ${v.name} */`,
        apply: String(v.id),
        detail: `Variable #${v.id}`,
        info: v.name,
        type: 'constant',
        boost: 20,
      }));
    }

    return items;
  });

  // 2. Live Preview in a dedicated Editor Tab
  async function openLivePreview() {
    await refreshInfo();
    if (!projectInfo.hasIndex) {
      ctx.ui.notify('index.html do projeto RPG Maker não encontrado na raiz do workspace.');
      return;
    }

    if (!projectInfo.previewUrl) {
      ctx.ui.notify('Servidor de Live Preview do RPG Maker não pôde ser iniciado.');
      return;
    }

    const gameUrl = projectInfo.previewUrl;

    ctx.ui.openViewTab({
      id: 'rpgmaker-live-preview',
      title: `RPG Maker (${projectInfo.engine.toUpperCase()}): ${projectInfo.gameTitle || 'Preview'}`,
      icon: 'play',
      render(container) {
        container.innerHTML = `
          <div style="display:flex;flex-direction:column;height:100%;background:var(--bg-editor);color:var(--text-primary);">
            <div style="display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--border);background:var(--bg-panel);">
              <strong>RPG Maker ${projectInfo.engine.toUpperCase()} Preview</strong>
              <span style="opacity:0.75;font-size:12px;">${projectInfo.gameTitle || 'Projeto'}</span>
              <div style="flex:1"></div>
              <button id="rm-reload" type="button" class="icon-btn">↻ Reload</button>
            </div>
            <iframe id="rm-frame" src="${gameUrl}" style="flex:1;width:100%;border:0;background:#000;"></iframe>
          </div>
        `;
        const frame = container.querySelector('#rm-frame');
        container.querySelector('#rm-reload')?.addEventListener('click', () => {
          frame.src = gameUrl + (gameUrl.includes('?') ? '&' : '?') + '_t=' + Date.now();
        });
      },
    });
  }

  ctx.ui.registerCommand({
    id: 'live-preview',
    title: 'RPG Maker: Open Live Preview',
    subtitle: 'Abre o jogo RPG Maker MV/MZ em uma aba do editor',
    run: () => openLivePreview(),
  });
}
