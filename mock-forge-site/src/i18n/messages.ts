export type Messages = {
  meta: {
    title: string;
    description: string;
  };
  brand: {
    name: string;
  };
  nav: {
    product: string;
    features: string;
    how: string;
    screenshots: string;
    download: string;
  };
  hero: {
    headline: string;
    sub: string;
    ctaPrimary: string;
    ctaSecondary: string;
  };
  demo: {
    alt: string;
    caption: string;
  };
  product: {
    title: string;
    sub: string;
    points: { title: string; body: string }[];
  };
  twoWay: {
    title: string;
    sub: string;
    responseTitle: string;
    responseBody: string;
    requestTitle: string;
    requestBody: string;
    evidenceAlt: string;
    evidenceCaption: string;
    details: { title: string; body: string }[];
  };
  evidence: {
    title: string;
    sub: string;
    imageAlt: string;
    imageCaption: string;
    details: { title: string; body: string }[];
  };
  screenshots: {
    title: string;
    sub: string;
    items: { title: string; caption: string; file: string }[];
    placeholderHint: string;
  };
  features: {
    title: string;
    sub: string;
    items: { title: string; body: string }[];
  };
  how: {
    title: string;
    sub: string;
    steps: { title: string; body: string }[];
  };
  download: {
    title: string;
    sub: string;
    windows: string;
    mac: string;
    windowsOptionsLabel: string;
    macOptionsLabel: string;
    macAppleSilicon: string;
    macIntel: string;
    brewHint: string;
    unavailable: string;
    copied: string;
  };
  openSource: {
    title: string;
    body: string;
  };
  footer: {
    mit: string;
  };
};

/** Conteúdo do site — apenas português. */
export const messages: Messages = {
  meta: {
    title: 'Mock Forge — Mock server visual para APIs e apps mobile',
    description:
      'Mock de response e mock de request no mesmo app: responda localmente ou altere a chamada e encaminhe pro backend real. Offline, open source e sem cadastro.',
  },
  brand: {
    name: 'Mock Forge',
  },
  nav: {
    product: 'Visão geral',
    features: 'Recursos',
    how: 'Como funciona',
    screenshots: 'Interface',
    download: 'Download',
  },
  hero: {
    headline: 'Simule APIs com controle total do tráfego.',
    sub: 'Um mock server visual que mocka os dois sentidos: a resposta que volta pro app e a requisição que sai dele. Intercepte chamadas HTTP, altere um campo e encaminhe pro backend real — ou responda localmente, sem depender do backend.',
    ctaPrimary: 'Baixar agora',
    ctaSecondary: 'Conhecer o produto',
  },
  demo: {
    alt: 'Demonstração do MockForge: editor de mocks, tráfego capturado, device espelhado com logcat e analytics, e pareamento via QR code',
    caption: 'Mock de request e response, tráfego ao vivo, logcat com analytics e pareamento sem cabo — tudo no mesmo app.',
  },
  product: {
    title: 'Do tráfego real ao mock em poucos cliques',
    sub: 'Veja as requisições ao vivo, configure quando o mock deve responder e defina exatamente o que volta — status, headers e body.',
    points: [
      {
        title: 'Inspeção em tempo real',
        body: 'Acompanhe método, path, headers e body enquanto o app ou o cliente HTTP conversa com o MockForge.',
      },
      {
        title: 'Regras de matching',
        body: 'Combine path, query, headers e campos do body para o mock entrar em ação só quando a chamada fizer sentido.',
      },
      {
        title: 'Mock nos dois sentidos',
        body: 'Mocke a resposta, mocke a requisição — ou os dois na mesma rota, cada um com suas variantes e regras. É o diferencial do MockForge: a maioria das ferramentas só faz um dos lados.',
      },
    ],
  },
  twoWay: {
    title: 'Mock de response e mock de request, no mesmo app',
    sub: 'Quase toda ferramenta de mock só controla o que volta. O MockForge controla também o que sai: você altera a chamada no caminho e o backend real responde de verdade.',
    responseTitle: 'Mock Response — o que volta',
    responseBody:
      'A chamada bate na rota e o MockForge responde localmente, sem tocar no backend: status, headers, body, delay e variantes por regra de matching. Toda vez que o endpoint é chamado, volta a resposta mockada.',
    requestTitle: 'Mock Request — o que sai',
    requestBody:
      'A mesma interação, outro lado: o app faz a chamada real, o MockForge altera só o que você marcou — um atributo do body, um header — e encaminha pro backend de verdade. A resposta é real; só o request foi mockado.',
    evidenceAlt:
      'Editor do MockForge mostrando a aba Request de uma rota POST /checkout com mock de request ligado, alterando total e coupon em modo merge',
    evidenceCaption:
      'Na prática: o app envia o checkout com o total real, o MockForge sobrescreve só total e coupon (modo merge, campo a campo) e encaminha. Todo o resto do payload chega intacto no backend.',
    details: [
      {
        title: 'Merge campo a campo',
        body: 'Marque exatamente quais campos do JSON e quais headers entram no override. O restante da chamada original é preservado — ou substitua body e headers por completo, se preferir.',
      },
      {
        title: 'Variantes com regras',
        body: 'Várias variantes de request e de response na mesma rota, escolhidas por regras de header, query ou campo do body. Ex.: só alterar o total quando o cupom for X.',
      },
      {
        title: 'Independentes, combináveis',
        body: 'Ligue e desligue cada lado separadamente: só response, só request, os dois juntos ou passthrough total — por rota, no mesmo ambiente.',
      },
    ],
  },
  evidence: {
    title: 'Evidência avançada: a tela e o que aconteceu nela, no mesmo vídeo',
    sub: 'Grave o device espelhado ao lado de uma timeline ao vivo — analytics disparados, endpoints chamados, erros e deep links, cada um no seu instante. É a prova que o time de produto e o de QA conseguem ler sem abrir o logcat.',
    imageAlt:
      'Vídeo de evidência avançada do MockForge: tela do app à esquerda e timeline à direita com eventos de analytics e endpoints, parâmetros item a item',
    imageCaption:
      'Um frame real de evidência: à esquerda a tela, à direita a timeline com selos por tipo — ANALYTICS em roxo com parâmetros chave=valor item a item, ENDPOINT com método, status e selo de mock. Você escolhe o que entra (analytics, endpoints, erros, deep links), filtra por texto e grava em 720p ou 1080p.',
    details: [
      {
        title: 'Compare duas evidências',
        body: 'Coloque duas gravações lado a lado, sincronizadas pelo tempo relativo, e veja destacados os eventos que só aparecem de um lado — ex.: o analytics que dispara no Android e não no iOS.',
      },
      {
        title: 'Arquivo .mockforge',
        body: 'Salve só o vídeo para compartilhar em qualquer lugar, ou o pacote .mockforge com vídeo e timeline estruturada juntos. Quem abre no MockForge ganha a timeline e a comparação, não só o vídeo — dois cliques no arquivo já importam.',
      },
      {
        title: 'Feita para rajadas',
        body: 'Vários eventos no mesmo instante não se atropelam: a timeline cadencia a entrada preservando o timestamp real de cada disparo, com indicador de quantos aguardam.',
      },
    ],
  },
  screenshots: {
    title: 'Interface pensada para o dia a dia',
    sub: 'Tráfego, editor de mocks e ambientes no mesmo lugar — pronto para o fluxo de desenvolvimento.',
    items: [
      {
        title: 'Monitor de tráfego',
        caption: 'Visualize requisições e respostas que passam pelo proxy.',
        file: 'traffic.png',
      },
      {
        title: 'Editor de mocks',
        caption: 'Ajuste matching e payload da resposta lado a lado.',
        file: 'mock-editor.png',
      },
      {
        title: 'Mock de request',
        caption: 'Altere só os campos marcados e encaminhe pro backend real.',
        file: 'request-mock.png',
      },
    ],
    placeholderHint: '',
  },
  features: {
    title: 'Tudo o que você precisa no fluxo de mock',
    sub: 'Além da captura e do editor, o MockForge cobre o restante do ciclo de desenvolvimento local.',
    items: [
      {
        title: 'MockServer embutido',
        body: 'Suba e pare o servidor local com um clique. Runtime incluso, porta configurável, sem depender de nuvem.',
      },
      {
        title: 'Mock de request + response',
        body: 'Os dois sentidos na mesma rota, com variantes e regras independentes — não só a resposta, como na maioria das ferramentas.',
      },
      {
        title: 'Ambientes versionáveis',
        body: 'Salve configurações em JSON, exporte e compartilhe com o time sem fricção.',
      },
      {
        title: 'Integração com Android',
        body: 'Túnel ADB para devices físicos e emuladores, com URLs prontas para colar no app.',
      },
      {
        title: 'Evidência avançada',
        body: 'Grave a tela do device ao lado da timeline de analytics, endpoints e erros, compare duas evidências e compartilhe o pacote .mockforge.',
      },
      {
        title: 'Pronto para IA (MCP)',
        body: 'Conecte assistentes compatíveis com MCP para consultar e editar ambientes e rotas.',
      },
    ],
  },
  how: {
    title: 'Comece em três passos',
    sub: 'Sem cadastro e sem configuração pesada. Instale, aponte o app e comece a simular.',
    steps: [
      {
        title: 'Instale',
        body: 'Baixe o instalador para Windows ou macOS. No Mac, o Homebrew também permite instalar e atualizar com um comando.',
      },
      {
        title: 'Inicie o servidor',
        body: 'Abra o MockForge, escolha a porta e inicie. Use as URLs locais, de emulador ou da rede.',
      },
      {
        title: 'Capture e simule',
        body: 'Envie tráfego do seu app, selecione uma chamada e transforme em mock — refine matching e resposta até ficar pronto.',
      },
    ],
  },
  download: {
    title: 'Download',
    sub: 'Escolha Windows ou macOS. No Mac, você pode baixar o DMG do seu chip ou instalar pelo Homebrew.',
    windows: 'Windows',
    mac: 'macOS',
    windowsOptionsLabel: 'Opções para Windows',
    macOptionsLabel: 'Opções para macOS',
    macAppleSilicon: 'Apple Silicon',
    macIntel: 'Intel',
    brewHint: 'Instalação via Homebrew (Apple Silicon e Intel):',
    unavailable:
      'A release ainda está sendo gerada. Os downloads ficam disponíveis assim que o build terminar.',
    copied: 'Copiado',
  },
  openSource: {
    title: 'Código aberto',
    body: 'MockForge é open source sob licença MIT: use e adapte. Sem conta, sem telemetria obrigatória e com controle total na sua máquina.',
  },
  footer: {
    mit: 'Licença MIT',
  },
};
