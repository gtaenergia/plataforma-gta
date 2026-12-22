import fs from "node:fs";
import path from "node:path";
import { createPool, type VercelPool } from "@vercel/postgres";
import { getDbUrl } from "../tasks/postgres-store";
import { notificar } from "./store";
import { users } from "../users/store";
import { assistenteHabilitado } from "../assistente/config";
import { propostaIaHabilitada } from "@/lib/proposta-ia/config";
import { getConhecimentoStore } from "../assistente/conhecimento-store";

/**
 * A assistente está ligada e a base de conhecimento já tem um arquivo ativo.
 * O sino chama `processarNovidades` a cada minuto para cada pessoa logada:
 * o "sim" fica guardado para sempre e o "não" vale por 5 minutos, para a
 * conferência não virar uma consulta ao banco por minuto e por pessoa.
 */
let baseComArquivos: { valor: boolean; ate: number } | null = null;
async function baseDeConhecimentoComArquivos(): Promise<boolean> {
  if (!assistenteHabilitado()) return false;
  if (baseComArquivos && (baseComArquivos.valor || Date.now() < baseComArquivos.ate)) return baseComArquivos.valor;
  const valor = (await getConhecimentoStore().indice()).length > 0;
  baseComArquivos = { valor, ate: Date.now() + 5 * 60 * 1000 };
  return valor;
}

/**
 * Anúncio de novidade da plataforma: cada feature entregue ganha uma entrada
 * aqui, e `processarNovidades()` a envia (uma única vez, para todos os
 * usuários ativos) na primeira chamada após o deploy. `slug` é o identificador
 * estável que evita reenvio — nunca reutilize um slug já publicado.
 */
export interface Novidade {
  slug: string;
  titulo: string;
  mensagem: string;
  link: string;
  /**
   * Para o que entra desligado e depende de configuração: enquanto devolver
   * `false`, a novidade espera — e sai na primeira vez em que o recurso estiver
   * de fato na tela. Anunciar antes seria avisar de um botão que ninguém vê.
   */
  disponivel?: () => boolean | Promise<boolean>;
}

export const NOVIDADES: Novidade[] = [
  {
    slug: "sair-de-todos-os-aparelhos-2026-12",
    titulo: "Minha conta: sair de todos os aparelhos",
    mensagem:
      "Minha conta ganhou o botão Sair de todos os aparelhos. Use-o se perder o celular ou se tiver deixado a conta aberta em outro computador: os demais aparelhos perdem o acesso, sem que seja preciso trocar a senha, e só voltam com um novo login. O aparelho em uso continua conectado. As notificações nos aparelhos desconectados também param e voltam no login seguinte. Os administradores podem fazer o mesmo por outra pessoa em Gerenciar usuários, pelo botão Encerrar sessões.",
    link: "/conta",
  },
  {
    slug: "documentos-na-assistente-2026-12",
    titulo: "Assistente: os documentos de Documentos entram na consulta",
    mensagem:
      "A assistente passou a ler os documentos de Documentos. Cada documento enviado (PDF, imagem, Word, Excel, PowerPoint ou texto) tem o conteúdo lido automaticamente e passa a ser consultado nas respostas: pergunte, por exemplo, o que diz um procedimento ou quais campos um modelo pede. Os documentos que já estavam lá também são lidos. Trocar o arquivo faz a leitura de novo, e excluir o documento o tira da assistente. Os administradores veem o texto lido, pedem para ler de novo ou tiram um documento da assistente em Painel do administrador, Conhecimento da assistente.",
    link: "/documentos",
    disponivel: assistenteHabilitado,
  },
  {
    slug: "numeracao-unica-propostas-2026-12",
    titulo: "Propostas: numeração única e exclusão de conversas",
    mensagem:
      "O número das propostas (o final da referência, como em GTA-2026-CLIENTE-SPDA-042) passou a seguir uma contagem única no ano para todas as propostas, feitas pela Proposta com IA ou por qualquer configurador. Assim o mesmo número nunca sai duas vezes, nem quando duas pessoas montam propostas ao mesmo tempo. O configurador mostra o próximo número ao abrir e o confirma quando a proposta é salva pela primeira vez. Na Proposta com IA, quem abriu a conversa, ou um administrador, pode excluí-la pela lixeira na lista Conversas recentes ou no topo da conversa; as mensagens, os arquivos e o rascunho da proposta saem junto (o rascunho que foi para o configurador continua em Propostas). Proposta que está em Aprovações não é excluída: exclua antes a aprovação.",
    link: "/nova/proposta-ia",
  },
  {
    slug: "proposta-ia-conversa-2026-12",
    titulo: "Novidade: Proposta com IA em forma de conversa",
    mensagem:
      "A Proposta com IA virou uma conversa. Em Nova proposta, abra o cartão Proposta com IA, descreva o que a proposta precisa ter e anexe os arquivos pelo botão + (fotos, plantas, faturas, Word, Excel, DWG, ZIP e outros, até 25 MB cada). A conversa pergunta o que falta; quando o serviço tem configurador, pergunta se você quer usá-lo e já o abre preenchido, ou segue redigindo na própria conversa. O documento aparece ao lado e pode ganhar fotos e gráficos. Quando estiver pronto, a conversa pergunta se pode enviar e manda para Aprovações. A conversa fica guardada e é de toda a equipe: qualquer pessoa continua de onde parou, inclusive depois do envio — cada mudança vira uma revisão nova na aprovação. O título da conversa é a referência da proposta, e ela também abre pelo Abrir conversa em Propostas e em Aprovações.",
    link: "/nova/proposta-ia",
    disponivel: propostaIaHabilitada,
  },
  {
    slug: "assistente-conhecimento-2026-12",
    titulo: "Assistente: base de conhecimento da GTA",
    mensagem:
      "A assistente passou a consultar a base de conhecimento da GTA: arquivos com procedimentos, regras e informações da empresa, mantidos pelos administradores. Pergunte, por exemplo, como a GTA faz um procedimento que esteja na base; quando a resposta vier de um desses arquivos, ela diz de qual. Os administradores cadastram e editam os arquivos no Painel do administrador, em Conhecimento da assistente.",
    link: "/",
    // Sai quando a base tiver o primeiro arquivo ativo: antes disso não haveria o que perguntar.
    disponivel: baseDeConhecimentoComArquivos,
  },
  {
    slug: "tarefas-anexos-2026-12",
    titulo: "Novidade: anexos nas tarefas",
    mensagem:
      "As tarefas agora guardam arquivos: plantas, fotos de campo, ART, laudos e protocolos. Na página da tarefa, use Anexar arquivo (no computador, também dá para arrastar os arquivos para o quadro); as fotos aparecem em miniatura e os demais arquivos em lista, para abrir ou baixar. Também é possível escolher os arquivos já na criação da tarefa. Cada arquivo pode ter até 4 MB, e as fotos grandes são reduzidas automaticamente no envio. Na lista de tarefas, um clipe mostra quantos anexos cada uma tem. Quem enviou o arquivo, ou um administrador, pode excluí-lo.",
    link: "/tarefas",
  },
  {
    slug: "instalar-aplicativo-2026-12",
    titulo: "Plataforma como aplicativo no celular",
    mensagem:
      "A plataforma pode ser instalada no celular como um aplicativo, sem loja e sem cadastro. Abra a plataforma no navegador do celular e toque em Instalar aplicativo, no menu do usuário (canto superior direito). Ela ganha um ícone na tela inicial, abre em tela cheia e recebe as atualizações sozinha. No Android, a instalação é feita com um toque; no iPhone, pelo Safari, e é ela que permite receber as notificações.",
    link: "/",
  },
  {
    slug: "assistente-fornecedores-2026-12",
    titulo: "Assistente: cadastro de fornecedores",
    mensagem:
      "O assistente passou a cadastrar fornecedores. Peça, por exemplo, \"cadastre o fornecedor Solar Distribuidora, de Goiânia, que vende material solar e cabos; o vendedor é o Lucas, (62) 99999-1234\". Ele mostra um cartão com os dados, e o fornecedor só é gravado quando você clica em Cadastrar fornecedor.",
    link: "/fornecedores",
    disponivel: assistenteHabilitado,
  },
  {
    slug: "assistente-conversas-e-contatos-2026-12",
    titulo: "Assistente: conversas anteriores e cadastro de contatos",
    mensagem:
      "As conversas com o assistente agora ficam guardadas na sua conta. O botão Conversas, no alto do painel, lista as anteriores, da mais recente para a mais antiga: é só clicar para reabrir e continuar, ou usar o ícone de lixeira para excluir. Cada pessoa vê apenas as próprias conversas. O assistente também passou a cadastrar contatos do CRM: peça, por exemplo, \"cadastre o contato Joana, gerente da Padaria Modelo, telefone (62) 98888-1111\". Ele mostra um cartão com os dados, e o contato só é gravado quando você clica em Cadastrar contato.",
    link: "/",
    disponivel: assistenteHabilitado,
  },
  {
    slug: "documentos-internos-2026-12",
    titulo: "Documentos: modelos e documentos internos",
    mensagem:
      "No menu do usuário (canto superior direito), Documentos reúne os modelos e documentos internos da GTA para baixar, como a procuração, as apresentações e os modelos de proposta. Eles ficam separados por categoria, e a pesquisa acha um documento pelo nome. Qualquer pessoa da equipe pode enviar um documento, escolher a categoria ou criar uma nova, e trocar o arquivo pela versão atualizada.",
    link: "/documentos",
  },
  {
    slug: "assistente-acesso-e-tarefas-2026-12",
    titulo: "Assistente: mais dados e criação de tarefas",
    mensagem:
      "O assistente passou a consultar o histórico do Expediente sem o limite de um mês (por exemplo, as horas do semestre), o detalhe de cada tarefa (comentários, metas e horas gastas), as tarefas e os contatos do CRM, os orçamentos em Aprovações e a equipe. Cada pessoa continua vendo pelo assistente só o que vê nas telas; o Financeiro segue de fora. Ele também prepara tarefas: peça, por exemplo, \"crie uma tarefa para revisar o memorial até sexta\", confira o cartão e clique em Criar tarefa. A tarefa só é criada com esse clique.",
    link: "/tarefas",
    disponivel: assistenteHabilitado,
  },
  {
    slug: "proposta-em-pdf-2026-12",
    titulo: "Proposta em PDF",
    mensagem:
      "Ao lado de Gerar .docx, todos os configuradores e a Proposta com IA passam a ter o botão Gerar PDF. Ele abre a janela de impressão com a proposta pronta: escolha Salvar como PDF. A proposta fica registrada no histórico, como no .docx.",
    link: "/",
  },
  {
    slug: "nome-de-quem-saiu-2026-12",
    titulo: "Nome de quem saiu da equipe",
    mensagem:
      "Quando alguém é desativado ou excluído da plataforma, as tarefas, metas e horas dessa pessoa passam a mostrar o nome dela com a marca (Desativado), em vez do e-mail.",
    link: "/tarefas",
  },
  {
    slug: "proposta-ia-anexo-na-alteracao-2026-12",
    titulo: "Proposta com IA: arquivos no pedido de alteração",
    mensagem:
      "Na tela de alterações da Proposta com IA, o pedido agora pode levar arquivos: use o botão Anexar arquivo para enviar fotos, plantas ou PDFs junto com o que precisa mudar. O arquivo é considerado nessa alteração e nas seguintes, e aparece na conversa ao lado do pedido. O limite continua de 10 anexos por proposta, somando os do formulário.",
    link: "/nova/proposta-ia",
    disponivel: propostaIaHabilitada,
  },
  {
    slug: "proposta-ia-configurador-2026-12",
    titulo: "Proposta com IA: serviços com configurador",
    mensagem:
      "Na Proposta com IA, os serviços que têm configurador próprio (energia solar, subestação, SPDA, QGBT e outros) agora seguem para ele, que calcula o preço pela regra da plataforma. Na energia solar, anexe a fatura de energia do cliente: o histórico de consumo, o município, a ligação, a distribuidora e a tarifa são lidos, e o configurador Solar abre preenchido, com o dimensionamento, a simulação de geração, a economia, o retorno do investimento e o gráfico no documento. Confira os dados lidos antes de seguir. Uma proposta solar já redigida como texto pode ser levada ao configurador pelo botão Levar para o configurador, na própria proposta.",
    link: "/nova/proposta-ia",
    disponivel: propostaIaHabilitada,
  },
  {
    slug: "proposta-ia-2026-12",
    titulo: "Novidade: proposta com IA",
    mensagem:
      "A tela Nova proposta ganhou o cartão Proposta com IA, o primeiro da lista. Ele serve para qualquer serviço, inclusive os que não têm configurador: preencha o cliente, o engenheiro responsável, o tipo de serviço (da lista ou digitado), o valor, o prazo e as condições de pagamento, descreva o trabalho e anexe fotos, plantas ou PDFs. O texto da proposta (objeto, escopo e condições gerais) é redigido no padrão da GTA e aparece na própria tela, como o documento final. Se estiver bom, gere a proposta; se não, peça as alterações em linguagem comum e acompanhe a prévia sendo refeita. O valor é sempre o informado no formulário, e a proposta segue o caminho de todas as outras: histórico, envio para aprovação e retorno ao CRM. Confira o texto antes de enviar ao cliente.",
    link: "/nova/proposta-ia",
    disponivel: propostaIaHabilitada,
  },
  {
    slug: "expediente-fim-de-semana-2026-12",
    titulo: "Corrigido: horas do fim de semana no painel da equipe",
    mensagem:
      "Como os horários são flexíveis, as horas que faltaram na semana podem ser completadas no sábado ou no domingo. As horas lançadas no fim de semana sem meta entravam no total, mas não apareciam em nenhum dia do painel Toda a equipe nem do relatório da semana em PDF. Agora sábado e domingo aparecem sempre que alguém tiver horas neles, e o painel ganhou a coluna Total, com as horas de cada pessoa de segunda a domingo.",
    link: "/expediente",
  },
  {
    slug: "assistente-2026-12",
    titulo: "Novidade: assistente da plataforma",
    mensagem:
      "A plataforma ganhou um assistente. O botão redondo no canto inferior direito de qualquer tela abre uma conversa em que é possível perguntar, em linguagem comum, sobre o que está registrado: tarefas atrasadas, metas e horas do Expediente, negociações, clientes, propostas, fornecedores e preços de materiais. Ele também explica como usar a plataforma e onde fica cada coisa. O assistente só consulta: não cria nem altera nada, e respeita o que cada pessoa pode ver. Como toda resposta automática, pode errar: confira o que for importante na tela correspondente.",
    link: "/",
    disponivel: assistenteHabilitado,
  },
  {
    slug: "fornecedores-cadastro-2026-12",
    titulo: "Novidade: cadastro de fornecedores",
    mensagem:
      "A plataforma ganhou a tela Fornecedores, para guardar os contatos de quem fornece materiais e equipamentos elétricos. Cada fornecedor tem o que ele fornece (por categoria), a cidade, o site, os contatos — com botões para ligar, abrir o WhatsApp e enviar e-mail direto da lista, também no celular —, as condições comerciais e o passo a passo para pedir cotação. A busca acha por nome, material, cidade ou contato. Todos podem consultar, cadastrar e corrigir; a exclusão fica com o administrador. Para abrir, use o menu do usuário, no canto superior direito (junto de Calendário e Ajuda), ou o cartão Fornecedores na tela inicial.",
    link: "/fornecedores",
  },
  {
    slug: "ajuda-manuais-2026-12",
    titulo: "Ajuda: manuais da plataforma para baixar",
    mensagem:
      "O menu do usuário, no canto superior direito, ganhou o item Ajuda. Nele ficam os manuais da plataforma em PDF, para baixar, e os guias Como precificar de cada serviço. Os administradores enviam e atualizam os manuais pela própria tela.",
    link: "/ajuda",
  },
  {
    slug: "expediente-lancamentos-no-dia-e-relatorios-2026-12",
    titulo: "Expediente: lançamentos dentro de Metas do dia e relatórios guardados",
    mensagem:
      "O Expediente foi reorganizado. A aba Lançamentos saiu: as horas agora são lançadas em Metas do dia, no próprio dia a que pertencem. Depois da lista de metas ficam Registrar tempo (cronômetro, no dia de hoje, ou lançamento manual, no dia aberto na tela) e Lançamentos do dia, com edição, exclusão e a opção de retomar uma atividade. Para lançar horas em outra data, abra esse dia. E a aba Relatórios passou a gerar o relatório da semana em PDF: o botão Gerar relatório atual cria o arquivo com a situação do momento, e a lista Relatórios gerados guarda os anteriores para baixar de novo. Quem acompanha a equipe gera o relatório da equipe ali mesmo, sem precisar trocar o filtro de pessoa. As horas detalhadas, com filtros e exportação em CSV, continuam na mesma aba, logo abaixo.",
    link: "/expediente",
  },
  {
    slug: "tarefas-historico-de-metas-2026-12",
    titulo: "Tarefas: histórico das metas do Expediente",
    mensagem:
      "A página de cada tarefa passou a mostrar as metas do Expediente vinculadas a ela, da mais recente para a mais antiga: quem lançou, em que dia, o resultado (Completo, Parcial, Não realizado ou Pendente), as horas apontadas e a observação. O total de horas apontadas nas metas aparece no topo da lista, e cada meta leva ao dia dela no Expediente. Cada pessoa vê as próprias metas; quem acompanha a equipe vê as de todos.",
    link: "/tarefas",
  },
  {
    slug: "expediente-tarefa-da-meta-2026-12",
    titulo: "Expediente: troca da tarefa da meta e pergunta ao concluir",
    mensagem:
      "Em Expediente → Metas do dia, o lápis de cada meta passou a abrir a edição com a descrição e a tarefa vinculada: agora é possível trocar a tarefa também pela tela do dia. A troca vale inclusive para a meta que já tem horas apontadas, no dia e no planejamento da semana; nesse caso, as horas passam para a nova tarefa. E, ao marcar uma meta como Completo, a plataforma pergunta se a tarefa vinculada também deve ser marcada como Concluída. Se ainda houver trabalho na tarefa, basta escolher Agora não.",
    link: "/expediente",
  },
  {
    slug: "expediente-editar-meta-planejamento-2026-12",
    titulo: "Expediente: edição das metas no planejamento da semana",
    mensagem:
      "Em Expediente → Semana → Planejar a semana, cada meta incluída passou a ter o ícone de lápis, que abre a edição. Nela é possível corrigir a descrição, trocar a tarefa vinculada e alterar o último dia da meta de vários dias; com o campo Até vazio, a meta volta a ser de um dia só. A tarefa de uma meta que já tem horas apontadas não pode ser trocada.",
    link: "/expediente?visao=semana",
  },
  {
    slug: "expediente-mais-livre-2026-12",
    titulo: "Expediente: encerramento livre e metas de vários dias",
    mensagem:
      "O Expediente ficou mais simples. O expediente pode ser encerrado a qualquer momento: nada mais é exigido antes, e a meta sem resultado aparece como pendente. O motivo ao mudar uma meta de dia ou cancelá-la passou a ser um texto livre e opcional, assim como a observação e o plano de ação das metas parciais ou não realizadas. A plataforma deixou de considerar a jornada de trabalho no Expediente, e o encaminhamento (reprogramar ou aguardar terceiro) foi retirado: nenhuma meta é criada sozinha ao encerrar o dia. E agora uma meta pode durar mais de um dia: ao incluí-la, preencha o campo Até; ela aparece em todos os dias do período, recebe horas em qualquer um deles e o resultado é indicado no último dia. O período também pode ser alterado depois, pelo ícone de calendário da meta.",
    link: "/expediente",
  },
  {
    slug: "expediente-exportar-pdf-2026-11",
    titulo: "Novidade: a semana do Expediente em PDF",
    mensagem:
      "Em Expediente → Metas do dia, a visão Semana ganhou o botão Exportar PDF. O arquivo mostra as metas planejadas na semana e a situação de cada uma até o momento da geração — concluída, parcial, não realizada, cancelada, levada para outra semana, pendente, em andamento ou prevista —, com as horas apontadas, as observações, os planos de ação, as metas não planejadas e as alterações no planejamento. Quem acompanha a equipe também pode exportar pelo painel Toda a equipe: o PDF começa com o resumo da equipe e traz cada pessoa em sua própria página.",
    link: "/expediente?visao=semana",
  },
  {
    slug: "expediente-metas-do-dia-2026-11",
    titulo: "Novidade: Expediente, com as metas do dia",
    mensagem:
      "Apontamentos passa a se chamar Expediente e ganha a aba Metas do dia, que substitui a planilha de controle de demanda enviada no grupo. No primeiro dia útil, monte a semana em Semana → Planejar a semana e envie o planejamento: ele vira a referência da semana. Até o fim do dia do envio (ou da segunda-feira, se o envio for antes), o planejamento ainda pode ser ajustado livremente; depois disso, mudar uma meta de dia pede o motivo — e cancelar uma meta pede sempre. As horas são lançadas na própria meta, com o cronômetro iniciado nela, e a tarefa, o cliente e a categoria vêm da meta; o lançamento sem meta continua permitido. Ao fim do dia, indique o que foi realizado de cada meta — o que ficar parcial ou não realizado pede observação e plano de ação, e a meta reprogramada aparece sozinha no dia escolhido — e encerre o expediente. Planejamento e encerramento chegam a quem acompanha a equipe, no sino e no celular.",
    link: "/expediente",
  },
  {
    slug: "tarefas-verificacao-2026-11",
    titulo: "Tarefas: a conclusão agora passa por verificação",
    mensagem:
      "Marcar uma tarefa como Concluída não a tira mais da lista de ativas: ela passa a aguardar verificação, e o prazo dela para de correr. Quem verifica — administradores e quem tem a permissão de verificar tarefas — é avisado, confere a entrega e a encerra como Concluída (verificada), que faz o que a antiga Concluída fazia. Se faltar algo, a tarefa pode ser devolvida ao responsável, que é avisado; o motivo é opcional e, quando informado, fica registrado nos comentários. As tarefas que já estavam concluídas foram consideradas verificadas.",
    link: "/tarefas",
  },
  {
    slug: "crm-clientes-2026-08",
    titulo: "CRM: a aba Empresas voltou a se chamar Clientes",
    mensagem:
      "Mesmo cadastro, mesmo lugar no CRM — só o nome mudou, para o que a GTA sempre usou. A ficha continua sendo o resumo do cliente: negociações abertas, quanto já se fechou e com quem falar. Links e favoritos antigos (Empresas ou o Clientes de Operações) redirecionam sozinhos, e os configuradores de proposta seguem preenchendo o cliente a partir do mesmo cadastro.",
    link: "/crm/clientes",
  },
  {
    slug: "crm-campos-personalizados-2026-08",
    titulo: "CRM: campos personalizados na negociação",
    mensagem:
      "O que a negociação de engenharia carrega e a genérica não tem — potência, distribuidora, classe de tensão, número da UC — agora tem lugar próprio, em vez de virar texto solto em observações. Em Configurações → Campos personalizados dá para criar campos de texto, número, data e escolha, e definir a obrigatoriedade de dois jeitos: sempre, ou só para entrar numa etapa do funil. Quem tentar avançar sem preencher recebe o nome do campo que falta, com o atalho para corrigir.",
    link: "/crm/configuracoes/campos",
  },
  {
    slug: "crm-cobranca-diaria-2026-08",
    titulo: "CRM: o aviso da manhã",
    mensagem:
      "Todo dia útil, às 7h, quem tiver tarefa atrasada ou negociação em aberto sem próximo passo agendado recebe um aviso — um só, com o resumo, no sino e no celular. É a disciplina que faz o funil andar: negociação sem próxima tarefa é negociação esquecendo de existir.",
    link: "/crm/tarefas",
  },
  {
    slug: "crm-relatorios-2026-08",
    titulo: "CRM: relatórios no ar",
    mensagem:
      "Pipeline por etapa, conversões com os motivos de perda, negociações por origem, desempenho por responsável, produtos e atividades — com filtro de período, funil e responsável. Em Relatórios, dentro do CRM. Duas mudanças junto: mexer em funil, fontes, motivos e produtos passou a exigir a permissão “Configurar o CRM”, e só o responsável (ou um administrador) pode excluir uma negociação, porque a exclusão leva o histórico junto.",
    link: "/crm/relatorios",
  },
  {
    slug: "crm-ponte-operacoes-2026-08",
    titulo: "CRM e Operações conversando: pedido de proposta com retorno automático",
    mensagem:
      "Quem abre a negociação quase nunca é quem monta a proposta. Agora, na ficha da negociação, “Pedir proposta” cria a tarefa em Operações já preenchida — com o serviço, a duração, o responsável indicado pelo motor de capacidade e tudo o que a engenharia precisa saber. Quando a proposta é gerada, e de novo quando é aprovada, o valor volta sozinho para a negociação e quem pediu é avisado. Para funcionar, vincule cada produto a um serviço em Configurações → Produtos e serviços.",
    link: "/crm/negociacoes",
  },
  {
    slug: "proposta-mao-de-obra-2026-08",
    titulo: "Novidade: proposta de Fornecimento de Mão de Obra",
    mensagem:
      "A conta da calculadora de mão de obra agora vira proposta: monte a equipe por função e hora, acrescente materiais, ferramentas e equipamentos, e gere o .docx no padrão da plataforma. O preço sai do custo com imposto e margem; a relação de materiais entra na proposta automaticamente. No card “Fornecimento de Mão de Obra”, em Nova proposta.",
    link: "/nova/mao-de-obra",
  },
  {
    slug: "crm-tarefas-2026-08",
    titulo: "CRM: agenda de tarefas por negociação",
    mensagem:
      "Agende ligação, e-mail, visita, reunião, tarefa, almoço ou WhatsApp em qualquer negociação em andamento — na tela de Tarefas do CRM ou direto na ficha. A agenda separa atrasadas, de hoje e próximas; concluir ou adiar é um clique, e tudo entra no histórico da negociação. Quem recebe uma tarefa de outra pessoa é avisado no sino.",
    link: "/crm/tarefas",
  },
  {
    slug: "crm-funil-negociacoes-2026-08",
    titulo: "CRM: funil, negociações, contatos e configurações no ar",
    mensagem:
      "O CRM deixou de ser esqueleto: crie negociações e acompanhe-as no quadro do funil (arraste entre etapas), registre contatos, vincule produtos e mantenha o histórico de cada negociação — toda perda pede motivo. Em Configurações, monte seus funis, fontes, motivos de perda e o catálogo de produtos.",
    link: "/crm/funil",
  },
  {
    slug: "crm-dois-em-um-2026-08",
    titulo: "A plataforma agora tem duas ferramentas",
    mensagem:
      "O que você já usava passa a se chamar Operações — propostas, aprovações, tarefas e apontamentos, sem nenhuma mudança. Ao lado dele nasce o CRM, com funil de vendas, negociações, contatos e empresas. Troque de ferramenta pelo seletor ao lado do logo. O cadastro de Clientes virou Empresas e agora fica no CRM.",
    link: "/crm",
  },
  {
    slug: "proposta-registrada-2026-08",
    titulo: "Novidade: registrar proposta feita fora da plataforma",
    mensagem:
      "A proposta específica demais para caber num configurador agora entra no histórico: escolha o serviço, informe cliente e valor e, se quiser, anexe o PDF para mandar à aprovação. Em Propostas, no botão “Registrar proposta pronta”.",
    link: "/propostas/registrar",
  },
  {
    slug: "calendario-tarefas-2026-08",
    titulo: "Novidade: calendário de prazos",
    mensagem: "Veja os prazos das suas tarefas distribuídos no mês, com prioridade e situação, e alterne para a visão da equipe. Fica em Calendário, no menu do perfil.",
    link: "/calendario",
  },
  {
    slug: "capacidade-equipe-2026-08",
    titulo: "Tarefas: indicação de responsável e prazo calculado",
    mensagem: "Ao abrir uma tarefa, escolha a categoria e o tipo de demanda: a plataforma traz a duração média, indica os responsáveis com disponibilidade e calcula a data de entrega de cada um. Um clique preenche responsável e prazo operacional. O catálogo de demandas e a jornada de trabalho são cadastrados por um administrador em Planejamento e capacidade.",
    link: "/tarefas",
  },
  {
    slug: "precos-materiais-2026-08",
    titulo: "Preços de materiais em um lugar só",
    mensagem: "Novo card em Nova proposta: revise o custo unitário dos materiais à mão ou por planilha (baixa preenchida, você atualiza e importa). Ao montar um orçamento, a plataforma avisa se algum material DAQUELA lista está com preço vencido.",
    link: "/precos",
  },
  {
    slug: "carregador-nbr5410-2026-08",
    titulo: "Carregador: dimensionamento corrigido pela NBR 5410",
    mensagem: "O disjuntor passa a cobrir a corrente de projeto (era menor que ela em todos os casos), a queda trifásica usa a fórmula certa, e a lista de materiais escala com o número de pontos. Orçamentos de carregador mudam de valor.",
    link: "/nova/carregador",
  },
  {
    slug: "solar-fio-b-lei-14300-2026-08",
    titulo: "Solar: payback segue a rampa da Lei 14.300",
    mensagem: "O percentual do Fio B agora acompanha o ano-calendário da lei (60% em 2026, 75% em 2027, 90% em 2028) em vez de um valor fixo. Muda o payback de sistemas com muita injeção — monofásicos e superdimensionados.",
    link: "/nova/solar",
  },
  {
    slug: "solar-cabe-no-telhado-2026-08",
    titulo: "Solar: quantos painéis cabem no telhado",
    mensagem: "Informe as medidas da água e o configurador diz quantos módulos cabem, compara com o que o consumo pede e gera um PNG com o desenho e as cotas para anexar à proposta.",
    link: "/nova/solar",
  },
  {
    slug: "solar-avisos-tecnicos-2026-08",
    titulo: "Solar: avisos técnicos no dimensionamento",
    mensagem: "O configurador agora avisa quando o sistema passa de microgeração, quando a potência não combina com o tipo de ligação e quando o consumo não justifica o investimento — antes de a proposta sair.",
    link: "/nova/solar",
  },
  {
    slug: "admin-armazenamento-2026-08",
    titulo: "Novidade: painel de armazenamento",
    mensagem: "Administradores agora veem quanto o banco e os arquivos estão ocupando — e qual tabela ou pasta está puxando o espaço. Fica no menu do perfil, em Armazenamento.",
    link: "/admin/armazenamento",
  },
  {
    slug: "design-consistente-2026-08",
    titulo: "Plataforma com visual mais uniforme",
    mensagem: "Avisos, erros, títulos e tabelas agora seguem o mesmo padrão em todas as telas — e os textos secundários ficaram mais legíveis, principalmente no tema claro.",
    link: "/",
  },
  {
    slug: "apontamentos-virada-meia-noite-2026-08",
    titulo: "Corrigido: apontamento que vira a meia-noite",
    mensagem: "Plantão das 23h à 1h agora pode ser lançado normalmente — o sistema entende que o fim é no dia seguinte e avisa a duração antes de salvar.",
    link: "/apontamentos",
  },
  {
    // Texto atualizado após a aba ser renomeada de "Tracker" para
    // "Apontamentos". O slug NÃO muda: onde a notificação já saiu, ela não
    // reenvia; onde ainda não saiu, sai já com o nome certo.
    slug: "tracker-2026-08",
    titulo: "Novidade: Apontamentos (registro de horas)",
    mensagem: "Cronômetro ou lançamento manual, vinculado a uma tarefa ou avulso. Nova aba \"Apontamentos\" no menu.",
    link: "/apontamentos",
  },
  {
    slug: "foto-perfil-2026-07",
    titulo: "Novidade: foto de perfil",
    mensagem: "Agora você pode adicionar (ou trocar) sua foto de perfil em Minha conta.",
    link: "/conta",
  },
  {
    slug: "tarefas-filtro-atraso-2026-07",
    titulo: "Novidade: filtro Em atraso nas Tarefas",
    mensagem: "Agora dá pra filtrar as tarefas com prazo vencido direto no dropdown de status.",
    link: "/tarefas",
  },
  {
    slug: "tarefas-clique-linha-2026-07",
    titulo: "Novidade: abrir a tarefa clicando na linha",
    mensagem: "Não precisa mais acertar o nome da tarefa — clique em qualquer ponto da linha para expandir.",
    link: "/tarefas",
  },
  {
    slug: "solar-microinversor-2026-07",
    titulo: "Novidade: Solar agora monta sistema com microinversor",
    mensagem: "Escolha o microinversor (W × módulos) e o configurador calcula a quantidade, a potência CA total, os ramais e a lista de materiais.",
    link: "/nova/solar",
  },
  {
    slug: "solar-lista-materiais-kits-2026-07",
    titulo: "Novidade: lista de materiais do Solar mais enxuta",
    mensagem: "Os itens miúdos viraram kits (fixação, cabeamento, proteção, aterramento, acabamento) — bem menos linhas para ajustar antes de cotar.",
    link: "/nova/solar",
  },
  {
    slug: "lista-materiais-nao-reseta-2026-07",
    titulo: "Corrigido: a lista de materiais não apaga mais o que você escreve",
    mensagem: "Depois de editar a lista, mexer em qualquer campo apagava suas alterações. Agora a lista editada é preservada — e avisa se o dimensionamento mudou depois.",
    link: "/nova/solar",
  },
  {
    slug: "aprovacoes-reabrir-2026-07",
    titulo: "Novidade: dá para desfazer uma aprovação",
    mensagem: "Aprovou ou cancelou por engano? O botão \"Reabrir para revisão\" devolve o orçamento, com o motivo registrado no histórico.",
    link: "/aprovacoes",
  },
  {
    slug: "solar-micro-livre-2026-07",
    titulo: "Novidade: microinversor com entrada livre",
    mensagem: "Agora dá para digitar a potência do microinversor (opção \"Outra...\") e fixar a quantidade à mão — o cálculo vira sugestão, não trava.",
    link: "/nova/solar",
  },
  {
    slug: "mobile-area-de-toque-2026-07",
    titulo: "Novidade: plataforma mais confortável no celular",
    mensagem: "Botões, filtros e seletores ganharam área de toque maior no celular — menos toque errado. No computador nada mudou.",
    link: "/",
  },
  {
    slug: "login-continuar-conectado-2026-07",
    titulo: "Novidade: continuar conectado",
    mensagem: "A plataforma agora mantém você logado por até 30 dias. Em computador compartilhado, desmarque \"Continuar conectado\" ao entrar.",
    link: "/conta",
  },
  {
    slug: "solar-micro-kw-telhados-2026-07",
    titulo: "Novidade: microinversor em kW e novas estruturas",
    mensagem: "O microinversor agora é escolhido em kW (3 a 25) e a sugestão já mostra quantas unidades. Estruturas de fixação atualizadas (shingle, telha, colonial, laje, solo e mais).",
    link: "/nova/solar",
  },
  /*
   * Este é o único anúncio da lista que muda o que o CLIENTE paga. Vai
   * primeiro e sozinho no assunto, porque descobrir uma mudança de preço por
   * um orçamento mais caro é a pior forma de descobrir.
   */
  {
    slug: "equipe-responsavel-preco-2026-08",
    titulo: "Atenção: as horas da GTA passam a entrar em quatro orçamentos",
    mensagem:
      "Ao gerar uma proposta de carregador, QGBT, rede de média tensão ou execução de subestação, apontar quem executa e quem elaborou faz o preço SUBIR — as horas entram no custo antes do Fator K. Nos outros oito serviços o preço não muda: as horas só aparecem no detalhamento e na margem. O acréscimo é zero enquanto o custo por hora de cada pessoa não estiver cadastrado em Planejamento e capacidade.",
    link: "/",
  },
  {
    slug: "detalhamento-preco-proposta-2026-08",
    titulo: "Novidade: o preço da proposta, destrinchado",
    mensagem:
      "Ao montar uma proposta você vê a conta inteira aberta: faturamento da GTA separado do que é repasse (o kit solar, o equipamento), cada parcela de custo com nome, imposto, lucro e margem. Serve para decidir se o trabalho vale a pena antes de mandar — nada disso vai para o documento do cliente. Visível para quem tem permissão financeira.",
    link: "/",
  },
  {
    slug: "diagrama-unifilar-carregador-ev-2026-12",
    titulo: "Novidade: diagrama unifilar do carregador veicular",
    mensagem:
      "O configurador de carregador veicular agora gera um diagrama unifilar em SVG com todos os componentes do circuito: disjuntor, DR (tipo conforme NBR 17019), DPS, condutores, eletroduto e aterramento dedicado. Basta clicar em \"Diagrama unifilar\" depois de dimensionar — o arquivo SVG baixa automaticamente e pode ser impresso como PDF.",
    link: "/nova/carregador",
  },
];

interface NovidadeStore {
  /** Tenta reservar o slug; true = ninguém enviou ainda (e agora é sua vez). */
  reservar(slug: string): Promise<boolean>;
}

class JsonNovidadeStore implements NovidadeStore {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private file: string) {}

  private readAll(): string[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return Array.isArray(parsed) ? (parsed as string[]) : [];
    } catch {
      return [];
    }
  }
  private writeAll(slugs: string[]): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(slugs, null, 2), "utf8");
    fs.renameSync(tmp, this.file);
  }
  reservar(slug: string): Promise<boolean> {
    const run = this.queue.then(() => {
      const atuais = this.readAll();
      if (atuais.includes(slug)) return false;
      this.writeAll([...atuais, slug]);
      return true;
    });
    this.queue = run.catch(() => false);
    return run;
  }
}

class PostgresNovidadeStore implements NovidadeStore {
  private pool: VercelPool;
  private ready: Promise<void> | null = null;
  constructor() {
    this.pool = createPool({ connectionString: getDbUrl() });
  }
  private ensureSchema(): Promise<void> {
    if (!this.ready) {
      this.ready = this.pool.sql`
        CREATE TABLE IF NOT EXISTS novidades_enviadas (
          slug text PRIMARY KEY,
          enviado_em timestamptz NOT NULL
        )
      `
        .then(() => undefined)
        .catch((e) => {
          this.ready = null;
          throw e;
        });
    }
    return this.ready;
  }
  async reservar(slug: string): Promise<boolean> {
    await this.ensureSchema();
    // ON CONFLICT DO NOTHING: se duas requisições concorrentes chegarem aqui,
    // só uma ganha a linha (e portanto só uma dispara o broadcast).
    const { rowCount } = await this.pool.sql`
      INSERT INTO novidades_enviadas (slug, enviado_em) VALUES (${slug}, ${new Date().toISOString()})
      ON CONFLICT (slug) DO NOTHING
    `;
    return (rowCount ?? 0) > 0;
  }
}

const g = globalThis as unknown as { __gtaNovidadeStore?: NovidadeStore };

function getNovidadeStore(): NovidadeStore {
  if (!g.__gtaNovidadeStore) {
    g.__gtaNovidadeStore = getDbUrl()
      ? new PostgresNovidadeStore()
      : new JsonNovidadeStore(path.join(process.cwd(), "data", "novidades-enviadas.json"));
  }
  return g.__gtaNovidadeStore;
}

/**
 * Envia as novidades ainda não publicadas para todos os usuários ativos.
 * Best-effort e idempotente — seguro de chamar a cada requisição.
 */
export async function processarNovidades(): Promise<void> {
  try {
    const store = getNovidadeStore();
    for (const novidade of NOVIDADES) {
      // Antes de reservar: a novidade que ainda espera não pode ser dada por enviada.
      if (novidade.disponivel && !(await novidade.disponivel())) continue;
      const minhaVez = await store.reservar(novidade.slug);
      if (!minhaVez) continue;
      const ativos = (await (await users()).list()).filter((u) => u.active);
      await Promise.all(
        ativos.map((u) =>
          notificar({ paraEmail: u.email, tipo: "novidade", titulo: novidade.titulo, mensagem: novidade.mensagem, link: novidade.link })
        )
      );
    }
  } catch (e) {
    console.error("Novidades: falha ao processar —", e);
  }
}
