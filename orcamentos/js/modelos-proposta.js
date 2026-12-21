/* Modelos Oficiais de Proposta Comercial (Bitrix24) – Grupo Cordeiro */
(function (global) {
  "use strict";

  const MODELOS = {
    MENSAL: {
      id: "MENSAL",
      nome: "Modelo Mensal (Contrato)",
      tituloPdf: "PROPOSTA COMERCIAL – LOCAÇÃO MENSAL",
      subtitulo: "Contrato contínuo com franquia mensal de horas",
      condicoesPadrao:
        "1. Valores em reais (R$), válidos até a data indicada em Dados da proposta.\n" +
        "2. Faturamento mensal conforme medição das horas disponibilizadas e franquia contratada.\n" +
        "3. Mobilização e desmobilização faturadas conforme condições acordadas entre as partes.\n" +
        "4. Horas extras (sábados, domingos e feriados) serão apuradas conforme tabela vigente.\n" +
        "5. A locação segue o contrato comercial padrão do Grupo Cordeiro."
    },
    SPOT: {
      id: "SPOT",
      nome: "Modelo Spot (Obra / Diária)",
      tituloPdf: "PROPOSTA COMERCIAL – LOCAÇÃO SPOT",
      subtitulo: "Atendimento pontual para parada, obra ou operação específica",
      condicoesPadrao:
        "1. Valores em reais (R$), válidos até a data indicada em Dados da proposta.\n" +
        "2. Atendimento em modalidade Spot, sujeito à disponibilidade de frota no ato do aceite.\n" +
        "3. Franquia mínima e diárias extras apuradas conforme boletim diário de operação (BDO).\n" +
        "4. Condições de acesso, solo, isolamento de área e licenças são de responsabilidade do contratante.\n" +
        "5. Cancelamento após mobilização implica cobrança integral de mob/desmob."
    },
    CHAMADO: {
      id: "CHAMADO",
      nome: "Modelo Chamado (Emergencial / Evento)",
      tituloPdf: "PROPOSTA COMERCIAL – ATENDIMENTO POR CHAMADO",
      subtitulo: "Acionamento sob demanda e atendimento técnico especializado",
      condicoesPadrao:
        "1. Valores em reais (R$), válidos até a data indicada em Dados da proposta.\n" +
        "2. Atendimento por chamado técnico com contagem de horas a partir da saída da base.\n" +
        "3. Faturamento por evento/chamado concluído, mediante assinatura do BDO em campo.\n" +
        "4. Acionamentos noturnos, em finais de semana ou feriados seguem os adicionais de hora extra.\n" +
        "5. Prazo de atendimento conforme janela operacional confirmada no card do Bitrix24."
    }
  };

  function getModelo(id) {
    return MODELOS[id] || MODELOS.MENSAL;
  }

  function listarModelos() {
    return [MODELOS.MENSAL, MODELOS.SPOT, MODELOS.CHAMADO];
  }

  global.GCModelosProposta = {
    MODELOS,
    getModelo,
    listarModelos
  };
})(window);
