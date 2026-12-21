# Inventário de Acesso ao Data Warehouse (PostgreSQL)

**Gerado em:** 09/12/2026  
**Escopo:** Mapeamento completo das permissões efetivas da credencial configurada no **Farol Cordeiro Comercial** (`pg_class` / `has_table_privilege`), incluindo tabelas acessíveis, nível de acesso, volume de registros, cobertura temporal e principais objetos bloqueados.

---

## 1. Resumo Executivo

* **Total de objetos mapeados no banco** *(excluindo catálogos internos do PostgreSQL)*: **431** objetos em **29 schemas**.
* **Objetos acessíveis (`SELECT = true`):** **58** objetos distribuídos em **4 schemas**.
* **Objetos bloqueados (`SELECT = false`):** **373** objetos distribuídos em **25 schemas totalmente bloqueados** + bloqueios parciais em `comercial`, `stage_bitrix` e `stage_protheus`.

### Distribuição por Nível de Acesso

| Nível de Acesso | Qtd. Objetos | Onde está liberado |
| :--- | :---: | :--- |
| **Leitura e Escrita (`SELECT, INSERT, UPDATE, DELETE`)** | **3** | `comercial.pesquisa_nps`, `net._http_response`, `net.http_request_queue` |
| **Somente Leitura (`SELECT`)** | **55** | `comercial` (31), `stage_bitrix` (22), `stage_protheus` (2) |
| **Sem Acesso (`SELECT = false`)** | **373** | `comercial` (1), `stage_bitrix` (2), `stage_protheus` (51) e outros 25 schemas |

### Visão por Schema (Relevantes e Acessíveis)

| Schema                                                                                      | Total Objetos | Acesso `USAGE` |   Acessíveis (`SELECT`)    |      Com Escrita       |         Bloqueados          |
| :------------------------------------------------------------------------------------------ | :-----------: | :------------: | :------------------------: | :--------------------: | :-------------------------: |
| `comercial`                                                                                 |      33       |      Sim       |           **32**           | **1** (`pesquisa_nps`) | 1 (`contratos_operacional`) |
| `stage_bitrix`                                                                              |      24       |      Sim       |           **22**           |           0            |    2 (`*_stage_history`)    |
| `stage_protheus`                                                                            |      53       |      Sim       | **2** (`sd2010`, `se1010`) |           0            |             51              |
| `net`                                                                                       |       2       |      Sim       |           **2**            |           2            |              0              |
| `protheus_silver`                                                                           |       8       |      Não       |             0              |           0            |              8              |
| `financeiro`                                                                                |      14       |      Não       |             0              |           0            |             14              |
| `dp`                                                                                        |       1       |      Não       |             0              |           0            |              1              |
| `indicadores`                                                                               |      12       |      Não       |             0              |           0            |             12              |
| `integracao_gpm`                                                                            |       1       |      Não       |             0              |           0            |              1              |
| Demais schemas (sistema, `auth`, `bpms`, `ia`, `konstroi`, `prefect`, `public`, `ti`, etc.) |      283      |      Não       |             0              |           0            |             283             |

---

## 2. Tabelas e Visões Acessíveis — Schema `comercial` (32 de 33)

> **Legenda de Tipo:** `Tabela` = tabela física (`r`) · `MatView` = *Materialized View* (`m`) · `View` = visão dinâmica (`v`).

### 2.1 Faturamento, Contratos, Equipamentos e Metas (Protheus / Comercial)

| Objeto | Tipo | Nível de Acesso | Linhas | Colunas | Cobertura / Status | O que contém e observações |
| :--- | :---: | :--- | :---: | :---: | :--- | :--- |
| `comercial.protheus_gold_fato_itens_vendas` | MatView | Somente Leitura (`SELECT`) | 34.172 | 19 | `2020-01-02` a `2026-12-09` | Itens de NF enriquecidos (`fato_itens_vendas` + empresa, vendedor, cliente, produto e centro de custo). |
| `comercial.fato_itens_vendas` | Tabela | Somente Leitura (`SELECT`) | 34.131 | 24 | `2020-01-02` a `2026-12-09` | Fato de itens de NF do Protheus (apoio para cruzar `cod_vendedor` com `sd2010`). |
| `comercial.faturamento_bruto` | Tabela | Somente Leitura (`SELECT`) | **0** | 24 | Vazia | Tabela legada de faturamento bruto (vazia; o Farol lê faturamento ao vivo direto de `stage_protheus.sd2010`). |
| `comercial.protheus_gold_medicoes_pendentes` | MatView | Somente Leitura (`SELECT`) | 1.895 | 28 | Emissões `2023-07-14` a `2026-12-09` | **Atenção:** apesar do nome, consulta apenas `stage_protheus.zc0010` (**cabeçalho de contratos** — `valor_global`, `situacao`, `modalidade`, `dt_inicio`, `duracao`). **Não contém medições pendentes mensais (`zd1010`).** |
| `comercial.contratos_comercial` | Tabela | Somente Leitura (`SELECT`) | **0** | 27 | Vazia | Estrutura de contratos comerciais (`filial`, `nr_contrato`, `vlr_global`, `itens_json`, `equipamentos_json`), porém sem registros. |
| `comercial.equipamentos` | Tabela | Somente Leitura (`SELECT`) | 70 | 13 | Ativa | Equipamentos vinculados a contratos (Protheus `ZC5`: `zc5_nrcont`, `zc5_placa`, `zc5_perini`, `zc5_perfin`, `zc5_status`, `zc5_turno`). |
| `comercial.dim_bens` | Tabela | Somente Leitura (`SELECT`) | 1.577 | 18 | Ativa | Cadastro de bens/frota do Protheus (`ST9`: `cod_bem`, `nome_bem`, `placa_veiculo`, `numero_serie`, `cod_centro_custo`, `status_descricao`). |
| `comercial.dim_produtos_protheus` | Tabela | Somente Leitura (`SELECT`) | 428.623 | 9 | Ativa | Catálogo de produtos/serviços do Protheus (`SB1`). |
| `comercial.dim_clientes` | Tabela | Somente Leitura (`SELECT`) | 27.267 | 13 | Ativa | Cadastro de clientes Protheus (`SA1`: `cod_filial`, `cod_cliente`, `loja`, `nome_cliente`, `cnpj`, primeira/última compra, valor acumulado). |
| `comercial.dim_centro_custo` | Tabela | Somente Leitura (`SELECT`) | 17.437 | 6 | Ativa | Centros de custo por filial (`CTT`: `cod_centro_custo`, `nome_centro_custo`, `ativo`). |
| `comercial.dim_vendedor` | Tabela | Somente Leitura (`SELECT`) | 74 | 5 | Ativa | Vendedores do Protheus (`SA3`: `cod_vendedor`, `cod_filial`, `nome_vendedor`, `email_vendedor`). |
| `comercial.dim_meta_vendedores` | Tabela | Somente Leitura (`SELECT`) | 1.000 | 8 | `2023-01-01` a `2026-12-01` | Metas mensais por vendedor e unidade (`valor_meta`, `valor_meta_realista`, `valor_alvo`). |
| `comercial.indicador_unidade` | Tabela | Somente Leitura (`SELECT`) | 707 | 14 | `2023` a `2026` | Metas e realizados de indicadores por unidade (`zi0_*` / `zi1_*`). |

### 2.2 CRM, Funil, Backlog e Atividades (Bitrix24 — Camada `comercial`)

| Objeto | Tipo | Nível de Acesso | Linhas | Colunas | Cobertura / Status | O que contém e observações |
| :--- | :---: | :--- | :---: | :---: | :--- | :--- |
| `comercial.fato_negocios` | MatView | Somente Leitura (`SELECT`) | 10.743 | 19 | `2023-01-07` a `2026-12-08` | Negócios (deals) do Bitrix consolidados com campos customizados (`valor_negocio`, `situacao_negocio`, `id_etapa`, `id_motivo_perda`, `detalhamento_perda`, `escopo`, datas). |
| `comercial.relatorio_negocios` | MatView | Somente Leitura (`SELECT`) | 10.743 | 14 | Espelho de `fato_negocios` | Visão tabular pronta para relatório (`N.º Card`, `STATUS`, `Tipo de Contrato`, `Unidade`, `Executivo`, `Cliente`, `Equipamento`, `Valor Total Geral`). |
| `comercial.fato_itens_negocio` | MatView | Somente Leitura (`SELECT`) | 6.556 | 6 | Ativa | Produtos/equipamentos vinculados aos deals do Bitrix (`id_negocio`, `id_produto`, `quantidade`, `valor_unitario`, `valor_total_item`). |
| `comercial.fato_apropriacao_receita_mensal` | MatView | Somente Leitura (`SELECT`) | 4.472 | 10 | `2018-05` a `2026-12` | Apropriação pro-rata mensal de deals **Ganhos** no Bitrix (`receita_apropriada` por `ano`, `mes`, `numero_contrato`, `unidade_negocio`). Origem exclusivamente Bitrix. |
| `comercial.fato_atividades` | MatView | Somente Leitura (`SELECT`) | 13.593 | 15 | Ativa | Atividades do CRM Bitrix (`Ligação`, `E-mail`, `Tarefa`, `Fluxo Automático`, status e datas). |
| `comercial.fato_tempo_etapa_negocio` | MatView | Somente Leitura (`SELECT`) | 29.254 | 14 | Ativa | Histórico de passagens e tempo (`horas_na_etapa`, `dias_na_etapa`) em cada etapa de negócio. *(Lê `b_crm_deal_stage_history`, que está bloqueada na stage.)* |
| `comercial.fato_tempo_etapa_lead` | MatView | Somente Leitura (`SELECT`) | 1.395 | 13 | Ativa | Histórico de passagens e tempo por etapa de leads. *(Lê `b_crm_lead_stage_history`, que está bloqueada na stage.)* |
| `comercial.vw_fechamento_curto_prazo` | View | Somente Leitura (`SELECT`) | 57 | 10 | Ao vivo | Deals na etapa `Fechamento Curto Prazo - 1/2 Meses` do `Funil de vendas`, já com equipamentos agregados. |
| `comercial.dim_cliente` | MatView | Somente Leitura (`SELECT`) | 3.594 | 6 | Ativa | Empresas do Bitrix (`id_cliente`, `nome_cliente`, `segmento_atuacao`, `cidade`, `estado`). |
| `comercial.dim_produto` | MatView | Somente Leitura (`SELECT`) | 1.464 | 3 | Ativa | Catálogo de produtos/equipamentos usados em deals do Bitrix (`id_produto`, `nome_produto`, `categoria_produto`). |
| `comercial.dim_etapa_funil` | MatView | Somente Leitura (`SELECT`) | 59 | 5 | Ativa | Etapas e funis do Bitrix (`id_etapa`, `id_categoria_funil`, `nome_funil`, `nome_etapa`, `ordem`). |
| `comercial.dim_motivo_perda` | MatView | Somente Leitura (`SELECT`) | 24 | 2 | Ativa | Lista normalizada de motivos de perda (`id_motivo_perda`, `motivo_perda`). |
| `comercial.dim_tipo_contrato` | MatView | Somente Leitura (`SELECT`) | 4 | 2 | Ativa | Domínio de tipos de contrato do Bitrix (`UF_CRM_1757342596090`). |
| `comercial.dim_unidade` | MatView | Somente Leitura (`SELECT`) | 7 | 2 | Ativa | Domínio de unidades de negócio do Bitrix (`UF_CRM_1705060456626`). |
| `comercial.dim_usuario` | MatView | Somente Leitura (`SELECT`) | 743 | 5 | Ativa | Usuários do Bitrix (`id_usuario`, `nome_usuario`, `email`, `ativo`, `cargo`). |

### 2.3 Apoio, Pesquisa NPS e Controle

| Objeto | Tipo | Nível de Acesso | Linhas | Colunas | Cobertura / Status | O que contém e observações |
| :--- | :---: | :--- | :---: | :---: | :--- | :--- |
| `comercial.pesquisa_nps` | Tabela | **Leitura e Escrita (`SELECT, INSERT, UPDATE, DELETE`)** | 161 | 15 | `Abril 2026` a `Setembro 2026` | Respostas da Pesquisa NPS (`mes`, `unidade`, `empresa`, `cliente`, `nota`, `feedback`, `observacao`, `estrategico`). **Única tabela comercial com escrita liberada.** |
| `comercial.dim_calendario` | MatView | Somente Leitura (`SELECT`) | 2.192 | 7 | `2023-01-01` a `2028-12-31` | Dimensão calendário diária (`data`, `ano`, `mes`, `trimestre`, `dia_semana`, nomes). |
| `comercial.bot_conversa_perfil_cliente` | Tabela | Somente Leitura (`SELECT`) | **0** | 8 | Vazia | Estrutura de perfil de cliente para atendimento/BotConversa. |
| `comercial._controle_extracao` | Tabela | Somente Leitura (`SELECT`) | **0** | 4 | Vazia | Tabela de controle de extração incremental do schema `comercial`. |

---

## 3. Tabelas Acessíveis — Schema `stage_protheus` (2 de 53)

| Objeto | Tipo | Nível de Acesso | Linhas | Colunas | Cobertura | O que contém e observações |
| :--- | :---: | :--- | :---: | :---: | :--- | :--- |
| `stage_protheus.sd2010` | Tabela | Somente Leitura (`SELECT`) | 61.659 | 315 | `2013-04-01` a `2026-12-09` | **Itens de Notas Fiscais de Saída** do Protheus (espelho bruto do ERP). Fonte oficial de faturamento ao vivo no Farol (requer filtro `d_e_l_e_t_ <> '*'`, TES comerciais, CFOPs de receita e regras de expurgo). |
| `stage_protheus.se1010` | Tabela | Somente Leitura (`SELECT`) | 45.303 | 309 | `2008-11-04` a `2026-12-09` | **Contas a Receber** do Protheus (espelho bruto do ERP). Fonte oficial de títulos em aberto / inadimplência (`e1_saldo > 0`, `e1_vencto`, `e1_baixa`, `e1_ystacob`). |

---

## 4. Tabelas Acessíveis — Schema `stage_bitrix` (22 de 24)

Todas as 22 tabelas abaixo são **tabelas físicas (`r`)** com permissão **Somente Leitura (`SELECT`)** e atualização incremental ativa (watermarks observados até `09/12/2026` nas entidades principais):

| Tabela | Linhas | Colunas | O que contém |
| :--- | :---: | :---: | :--- |
| `stage_bitrix.b_crm_deal` | 10.743 | 52 | Negócios (deals) completos do CRM (`STAGE_ID`, `CATEGORY_ID`, `STAGE_SEMANTIC_ID`, `OPPORTUNITY`, `COMPANY_ID`, `ASSIGNED_BY_ID`, datas). |
| `stage_bitrix.b_crm_deal_uf` | 10.743 | 16 | Campos customizados (`UF_CRM_*`) dos deals usados nas análises comerciais (tipo contrato, unidade, motivo/detalhamento de perda, datas previstas). |
| `stage_bitrix.b_crm_company` | 3.594 | 54 | Empresas/clientes cadastrados no Bitrix. |
| `stage_bitrix.b_crm_company_uf` | 3.594 | 3 | Campos customizados de empresas (`UF_CRM_1770926051` — segmento de atuação). |
| `stage_bitrix.b_crm_contact` | 12.429 | 45 | Contatos vinculados às empresas e deals. |
| `stage_bitrix.b_crm_lead` | 801 | 54 | Leads do Bitrix (`STATUS_ID`, `STATUS_SEMANTIC_ID`, `OPPORTUNITY`, origem). |
| `stage_bitrix.b_crm_product_row` | 6.556 | 30 | Linhas de produtos/equipamentos vinculadas aos deals (`DEAL_ID`, `PRODUCT_NAME`, `QUANTITY`, `PRICE`). |
| `stage_bitrix.b_crm_act` | 37.323 | 40 | Atividades do CRM (ligações, e-mails, tarefas, prazos e conclusão). |
| `stage_bitrix.b_tasks` | 41.819 | 68 | Tarefas do Bitrix24 (responsável, criador, status, prazos e grupo). |
| `stage_bitrix.b_crm_status` | 817 | 12 | Dicionário de etapas e status do CRM (`STATUS_ID`, `NAME`, `CATEGORY_ID`, `SEMANTICS`). |
| `stage_bitrix.b_deal_category` | 6 | 5 | Cadastro dos funis/pipelines de negócios (`ID`, `NAME`). |
| `stage_bitrix.b_uf_enum_values` | 1.165 | 4 | Dicionário de valores de listas/enums dos campos `UF_CRM_*` (`ENTIDADE`, `FIELD_NAME`, `ITEM_ID`, `VALOR`). |
| `stage_bitrix.b_user` | 743 | 31 | Usuários/colaboradores do Bitrix (`NAME`, `LAST_NAME`, `EMAIL`, `ACTIVE`, `WORK_POSITION`). |
| `stage_bitrix.b_catalog_product` | 539 | 21 | Catálogo de produtos do Bitrix. |
| `stage_bitrix.b_product_section` | 96 | 6 | Seções/categorias de produtos do catálogo. |
| `stage_bitrix.b_deal_userfield` | 377 | 15 | Metadados dos campos customizados de Negócios. |
| `stage_bitrix.b_company_userfield` | 125 | 15 | Metadados dos campos customizados de Empresas. |
| `stage_bitrix.b_user_field` | 121 | 15 | Metadados gerais de campos customizados (`USER_TYPE_ID`, `LIST`). |
| `stage_bitrix._controle_extracao` | 12 | 4 | Controle de última sincronização (watermark) das 12 tabelas extraídas do Bitrix. |
| `stage_bitrix.b_deal_field` | 1 | 430 | Esquema/catálogo de todos os campos de Negócio (1 linha de referência). |
| `stage_bitrix.b_company_field` | 1 | 181 | Esquema/catálogo de todos os campos de Empresa (1 linha de referência). |
| `stage_bitrix.b_lead_field` | 1 | 135 | Esquema/catálogo de todos os campos de Lead (1 linha de referência). |

---

## 5. Schema `net` (Extensão HTTP Supabase — 2 de 2)

| Objeto | Tipo | Nível de Acesso | Linhas | Observação |
| :--- | :---: | :--- | :---: | :--- |
| `net._http_response` | Tabela | `SELECT, INSERT, UPDATE, DELETE` | 0 | Fila interna de respostas HTTP da extensão `pg_net`. |
| `net.http_request_queue` | Tabela | `SELECT, INSERT, UPDATE, DELETE` | 0 | Fila interna de requisições HTTP da extensão `pg_net`. |

---

## 6. Principais Objetos Bloqueados (`SELECT = false`)

Embora existam no DW, os objetos abaixo **não podem ser consultados diretamente** com a credencial atual:

### 6.1 Em `comercial` e `stage_bitrix`
* `comercial.contratos_operacional` (MatView, ~1.305 linhas estimadas) — contratos operacionais/saldo em aberto.
* `stage_bitrix.b_crm_deal_stage_history` (~29.238 linhas est.) e `stage_bitrix.b_crm_lead_stage_history` (~1.395 linhas est.) — *contorno ativo:* os dados já vêm consolidados em `comercial.fato_tempo_etapa_negocio` e `comercial.fato_tempo_etapa_lead`.

### 6.2 Em `stage_protheus` (51 tabelas bloqueadas)
As mais relevantes para a operação comercial e controladoria:
* **Medições e BDEs (Módulo de Locação):**
  * `zd1010` (~3.216 linhas est.) — **Cabeçalho de Medições** (contém todas as medições: pendentes, com pedido gerado e estornadas, via `zd1_status`, `zd1_pedido`, `zd1_pedmao`, `zd1_vlrtot`).
  * `zd2010` (~37.035 linhas est.) — Itens/apontamentos das medições.
  * `zd0010` (~67.949 linhas est.) e `zd5010` (~58.644 linhas est.) — BDEs importados / apontamentos operacionais.
* **Contratos e Pedidos de Venda:**
  * `zc0010` (~1.893 linhas est.) — Cabeçalho de contratos *(parcialmente espelhada em `comercial.protheus_gold_medicoes_pendentes`)*.
  * `zc2010` (~5.848 linhas est.) e `zc3010` (~6 linhas est.) — Itens e desdobramentos de contratos.
  * `sc5010` (~29.458 linhas est.) e `sc6010` (~59.378 linhas est.) — Cabeçalho e itens de **Pedidos de Venda** (elo entre Medição `zd1010` e Faturamento `sd2010`).
* **Notas, Cadastros e Fiscal:**
  * `sf2010` (cabeçalho NF saída), `sf4010` (TES — tipos de entrada/saída), `sft010` (livro fiscal).
  * `sa1010` (clientes), `sa3010` (vendedores), `ctt010` (centros de custo), `sb1010` (produtos), `st9010` (bens), `sed010` (naturezas), `se4010` (condições de pagamento), `sx3010` / `sx5010` (dicionário de dados/tabelas genéricas), `sys_company` (empresas/filiais).
* **Outros módulos bloqueados em `stage_protheus`:** compras/entrada (`sc7010`, `sd1010`, `sf1010`, `sa2010`, `se2010`), contabilidade (`ct1010`, `ct2010`, `cq0010`, `csc010`), folha/RH (`sra010`, `srd010`, `srj010`, `srv010`), manutenção de frota (`st6010`, `st7010`, `tqr010`, `tqy010`).

### 6.3 Outros Schemas Bloqueados Relevantes
* `protheus_silver` (8 MatViews): versões tratadas de `sa1`, `sa2`, `sc6`, `sd2`, `st9`, `zc0`, `zc2`, `zd0`.
* `integracao_gpm` (1 View): `cabecario_contratos`.
* `indicadores` (12 tabelas): módulo de gestão de indicadores e planos de ação.
* `financeiro` (14 objetos): contabilidade, contas a pagar, notas de entrada e folha.
* `dp` (1 MatView) e `silver_folha_pagamento` (3 objetos): folha CLT.
* Schemas internos/outros sistemas: `auth`, `bpms`, `cia_comercial`, `cia_mkt`, `cron`, `extensions`, `ia`, `konstroi` (78 tabelas), `pgmq`, `prefect`, `projetos_cordeiro`, `public` (Django/Malote/IM/Obj. Estratégicos), `realtime`, `_realtime`, `storage`, `supabase_functions`, `ti` (GLPI, empresas, parceiros), `tia_geral`, `vault`.

---

## 7. Recomendações de Liberação junto à TI

Para eliminar gargalos atuais do Farol Cordeiro Comercial e das conferências da RMR sem depender de planilhas manuais:

1. **Medições Pendentes ao vivo:** liberar `SELECT` em `stage_protheus.zd1010` (e idealmente `zd2010`), além de `sc5010` e `sc6010` para rastrear o fluxo `Medição -> Pedido -> NF`.
2. **Contratos e Saldo Operacional:** liberar `SELECT` em `comercial.contratos_operacional` (e/ou `stage_protheus.zc2010`).
3. **Dicionário Fiscal (TES):** liberar `SELECT` em `stage_protheus.sf4010` para consulta direta da descrição/regra fiscal das TES sem hardcode.
