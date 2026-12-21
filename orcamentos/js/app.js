(async function(){
"use strict";

/* ============ Utilitários ============ */
const $=(s,r=document)=>r.querySelector(s);
const $$=(s,r=document)=>Array.from(r.querySelectorAll(s));
const esc=s=>String(s==null?"":s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const BRL=new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"});
const fmt=v=>BRL.format(v);                           // valores internos em reais, com a precisão total da planilha; só a exibição usa 2 casas (GC-19)
const fmtN=(n,d=2)=>Number(n).toLocaleString("pt-BR",{minimumFractionDigits:d,maximumFractionDigits:d});
const vr=x=>x||0;                                     // valor ausente na base = 0 (sem arredondar)
const norm=s=>String(s).normalize("NFD").replace(/[̀-ͯ]/g,"").toLowerCase();
const uid=()=>Math.random().toString(36).slice(2,9);
const clamp=(v,min,max,def,int)=>{let n=Number(String(v).replace(",","."));if(!isFinite(n))n=def;if(int)n=Math.round(n);return Math.min(max,Math.max(min,n));};
const dtFmt=ts=>new Date(ts).toLocaleString("pt-BR",{day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit"});
const dFmt=ts=>new Date(ts).toLocaleDateString("pt-BR");
// Preenche logo no cabecalho caso nao tenha src definido (v01)
const logoTopEl = document.getElementById("logo-top");
if (logoTopEl && !logoTopEl.getAttribute("src") && typeof LOGO_NAVY !== "undefined") logoTopEl.src = LOGO_NAVY;
/* Orçamento guardado no navegador (localStorage). Com login (05/11), uma chave por conta Microsoft:
   "gc_precos_v2:" + homeAccountId (fixo, não muda se o e-mail mudar). Quem entra depois no mesmo navegador não vê o
   orçamento de outra conta, e quem volta encontra o seu como deixou ("Sair" não apaga). Sem login (serve.py, uso
   local), a chave de sempre. A conta já é conhecida quando o orçamento é lido: o login vem antes da base. */
const LS_KEY="gc_precos_v2";
const chaveEstado=()=>LOGIN.ativo&&LOGIN.conta&&LOGIN.conta.homeAccountId?LS_KEY+":"+LOGIN.conta.homeAccountId:LS_KEY;
const lsGet=()=>{try{return JSON.parse(localStorage.getItem(chaveEstado())||"null");}catch(e){return null;}};
const lsSet=o=>{try{localStorage.setItem(chaveEstado(),JSON.stringify(o));}catch(e){}};

/* ============ Base de preços: data/db.json (gerado pelo ETL) ou /api/db (servidor novo, com login) ============ */
const DB_URL="./data/db.json",API_DB="./api/db",SCHEMA_V="1.0";
const API_ME="./api/me",API_CUSTOS="./api/custos";   // perfil e custos da Controladoria (02/11)
const CAMPOS_DB=["versao_schema","meta","ufs","tipos","horas","margens","grupos","registros","mdo_adicional"];
/* Erro de leitura da base: "message" é o motivo resumido exibido no aviso (sem caminhos, comandos ou dados
   da planilha); "tecnico" é o detalhe para quem mantém o painel e vai só para o console do navegador.
   "extra" pode trocar o título do aviso (titulo) e o texto do botão (botao). */
const erroBase=(msg,tecnico,extra)=>Object.assign(new Error(msg),{amigavel:true,tecnico},extra);

/* ============ Login (passo 6 do Plano 2) ============
   O painel pergunta ao servidor se há login (/api/config):
     • 404: é o serve.py (sem login). Lê ./data/db.json, como antes;
     • 200: é o servidor novo. Entra com a conta Microsoft (MSAL, fluxo de redirecionamento com PKCE) e lê
       /api/db com o token no cabeçalho Authorization. Só o 404 abre sem login: qualquer outro erro mostra aviso.
   O token fica só com o MSAL, no sessionStorage da aba (fechou a aba, ele some). Este código não grava o
   token nem o mostra no console. Quem decide o acesso é o servidor, que confere o token a cada pedido. */
const MSAL_URL="https://cdn.jsdelivr.net/npm/@azure/msal-browser@4.30.0/lib/msal-browser.min.js";
const MSAL_SRI="sha384-RGxxfG5yRS8DLU7ZJ8OoLhbV/BsJFHyPuMVHrTLbpj3t5Z15LnviJmaznKY/a7LZ";   // o navegador recusa um arquivo diferente
const MARCA_RELOGIN="gc_login_refeito";   // sessionStorage: um novo login por 401 só uma vez, sem ciclo
const ssGet=k=>{try{return sessionStorage.getItem(k);}catch(e){return null;}};
const ssSet=(k,v)=>{try{if(v==null)sessionStorage.removeItem(k);else sessionStorage.setItem(k,v);}catch(e){}};
const LOGIN={verificado:false,ativo:false,cfg:null,app:null,conta:null};
const ESPERA_SEM_FIM=()=>new Promise(()=>{});   // a página está indo para a Microsoft
const ERROS_INTERACAO=["interaction_required","login_required","consent_required","no_tokens_found","no_account_error"];
const nomeConta=()=>LOGIN.ativo&&LOGIN.conta?String(LOGIN.conta.name||LOGIN.conta.username||"").trim().slice(0,80):"";
/* E-mail do executivo na proposta (03/11): o da conta Microsoft (username), quando é um e-mail */
const emailConta=()=>{const u=LOGIN.ativo&&LOGIN.conta?String(LOGIN.conta.username||"").trim():"";return EMAIL_OK.test(u)?u.slice(0,120):"";};
const EMAIL_OK=/^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/* E-mail longo na proposta (04/11): se não couber na coluna, quebra antes do "@" e, em último caso, nos pontos;
   nunca passa da margem nem quebra no meio de uma palavra quando há outro lugar para quebrar */
const emailQuebravel=e=>esc(e).replace(/@/g,"<wbr>@").replace(/\./g,".<wbr>");
function quebraEmailPdf(e,larg,medir,dividir){
  if(medir(e)<=larg)return [e];
  const i=e.indexOf("@");
  if(i>0){const a=e.slice(0,i),b=e.slice(i);if(medir(a)<=larg&&medir(b)<=larg)return [a,b];}
  return dividir(e);
}
async function lerConfigLogin(){
  let r;
  try{r=await fetch("./api/config",{cache:"no-store"});}
  catch(e){
    if(location.protocol==="file:")return null;   // o aviso de arquivo aberto direto vem da leitura da base
    throw erroBase("Não foi possível acessar o servidor do painel. Verifique sua conexão e clique em Recarregar base.","falha ao acessar /api/config: "+e.message);
  }
  if(r.status===404)return null;
  if(!r.ok)throw erroBase("O servidor do painel não respondeu como esperado. Tente de novo em alguns minutos.",`erro HTTP ${r.status} em /api/config`);
  let c=null;try{c=await r.json();}catch(e){}
  if(!c||!c.clientId||!c.tenantId||!c.scope)throw erroBase("O servidor do painel não respondeu como esperado. Avise quem mantém o painel.","/api/config sem clientId, tenantId ou scope");
  return c;
}
let msalCarregando=null;
function carregarMsal(){
  if(window.msal&&window.msal.PublicClientApplication)return Promise.resolve(window.msal);
  if(msalCarregando)return msalCarregando;
  return msalCarregando=new Promise((ok,no)=>{
    const s=document.createElement("script");
    s.src=MSAL_URL;s.integrity=MSAL_SRI;s.crossOrigin="anonymous";s.referrerPolicy="no-referrer";
    const falhou=()=>{s.remove();msalCarregando=null;no(erroBase("Não foi possível carregar o login. Verifique sua conexão e clique em Tentar de novo.","falha ao baixar o MSAL de "+MSAL_URL,{titulo:"Login não carregado",botao:"Tentar de novo"}));};
    s.onload=()=>window.msal&&window.msal.PublicClientApplication?ok(window.msal):falhou();
    s.onerror=falhou;
    document.head.appendChild(s);
  });
}
async function prepararLogin(){
  if(!LOGIN.verificado){LOGIN.cfg=await lerConfigLogin();LOGIN.verificado=true;}
  if(!LOGIN.cfg||LOGIN.ativo)return;
  const msal=await carregarMsal(),cfg=LOGIN.cfg;
  if(!LOGIN.app){
    const app=new msal.PublicClientApplication({
      auth:{clientId:cfg.clientId,authority:"https://login.microsoftonline.com/"+cfg.tenantId,
            redirectUri:location.origin+"/",postLogoutRedirectUri:location.origin+"/",navigateToLoginRequestUrl:false},
      cache:{cacheLocation:"sessionStorage"}
    });
    await app.initialize();
    LOGIN.app=app;
  }
  let res=null;
  try{res=await LOGIN.app.handleRedirectPromise();}
  catch(e){throw erroBase("Não foi possível entrar com sua conta Microsoft. Clique em Tentar de novo.","login: "+(e&&(e.errorCode||e.name)),{titulo:"Login não concluído",botao:"Tentar de novo"});}
  const conta=(res&&res.account)||LOGIN.app.getActiveAccount()||LOGIN.app.getAllAccounts()[0]||null;
  if(!conta){await LOGIN.app.loginRedirect({scopes:[cfg.scope]});return ESPERA_SEM_FIM();}
  LOGIN.app.setActiveAccount(conta);
  LOGIN.conta=conta;LOGIN.ativo=true;
}
async function obterToken(renovar){
  try{return (await LOGIN.app.acquireTokenSilent({scopes:[LOGIN.cfg.scope],account:LOGIN.conta,forceRefresh:!!renovar})).accessToken;}
  catch(e){
    const msal=window.msal||{};
    if((msal.InteractionRequiredAuthError&&e instanceof msal.InteractionRequiredAuthError)||(e&&ERROS_INTERACAO.includes(e.errorCode))){
      await LOGIN.app.acquireTokenRedirect({scopes:[LOGIN.cfg.scope],account:LOGIN.conta});return ESPERA_SEM_FIM();
    }
    throw erroBase("Não foi possível confirmar seu login. Clique em Tentar de novo. Se continuar, feche esta aba e abra o painel de novo.","token: "+(e&&(e.errorCode||e.name)),{botao:"Tentar de novo"});
  }
}
async function pedirBaseComLogin(forcar,renovar){
  const token=await obterToken(renovar);
  try{return await fetch(API_DB+(forcar?"?atualizar=1":""),{cache:"no-store",headers:{Authorization:"Bearer "+token}});}
  catch(e){throw erroBase("Não foi possível acessar o servidor do painel. Verifique sua conexão e clique em Recarregar base.","falha ao acessar "+API_DB+": "+e.message);}
}
async function buscarBaseComLogin(forcar){
  let r=await pedirBaseComLogin(forcar,false);
  if(r.status===401)r=await pedirBaseComLogin(forcar,true);   // token recusado: renova uma vez
  if(r.status===401){
    if(ssGet(MARCA_RELOGIN))throw erroBase("Não foi possível confirmar seu acesso. Feche esta aba e abra o painel de novo; se continuar, avise quem mantém o painel.","401 em "+API_DB+" logo depois de um login novo",{titulo:"Acesso não confirmado",botao:"Tentar de novo"});
    ssSet(MARCA_RELOGIN,"1");
    await LOGIN.app.loginRedirect({scopes:[LOGIN.cfg.scope],account:LOGIN.conta});return ESPERA_SEM_FIM();
  }
  if(r.status===403)throw erroBase("Sua conta não tem acesso a este painel. Peça acesso à Controladoria.","403 em "+API_DB,{titulo:"Sem acesso ao painel",botao:"Tentar de novo"});
  if(r.status===503)throw erroBase("O servidor ainda não tem uma base de preços válida. Tente de novo em alguns minutos; se continuar, avise quem mantém o painel.","503 em "+API_DB);
  if(!r.ok)throw erroBase("O servidor não conseguiu entregar a base de preços. Tente de novo em alguns minutos.",`erro HTTP ${r.status} ao ler ${API_DB}`);
  ssSet(MARCA_RELOGIN,null);
  // Recarga pedida com a planilha com erro: o servidor devolve a base anterior e avisa por este cabeçalho.
  if(forcar&&DB&&r.headers.get("X-Base-Recarga")==="falhou")throw erroBase("A planilha nova tem erro. Avise quem mantém a planilha.","X-Base-Recarga: falhou");
  let d;try{d=await r.json();}catch(e){throw erroBase("A base de preços está corrompida ou incompleta. Avise quem mantém o painel.",API_DB+" não é um JSON válido");}
  const prob=checarBase(d);if(prob)throw prob;
  return d;
}
function checarBase(d){
  if(!d||typeof d!=="object"||Array.isArray(d))return erroBase("A base de preços está corrompida ou incompleta. Avise quem mantém o painel.","o conteúdo não é um objeto JSON");
  if(d.versao_schema!==SCHEMA_V)return erroBase("A base de preços está em um formato diferente do esperado pelo painel. Avise quem mantém o painel.",`versao_schema "${d.versao_schema}" diferente da esperada (${SCHEMA_V})`);
  const falta=CAMPOS_DB.filter(k=>!(k in d));if(falta.length)return erroBase("A base de preços está incompleta. Avise quem mantém o painel.","campos ausentes: "+falta.join(", "));
  if(!d.ufs.length||!d.tipos.length||!d.horas.length||!Object.keys(d.margens).length||!Object.keys(d.registros).length)return erroBase("A base de preços está vazia. Avise quem mantém o painel.","a base não tem preços");
  return null;
}
async function buscarBase(forcar){
  await prepararLogin();
  if(LOGIN.ativo){
    try{
      const d=await buscarBaseComLogin(forcar);
      if(window.GCOffline)await window.GCOffline.salvarBaseCache(d,"api");
      return d;
    }catch(e){
      if(!forcar&&window.GCOffline){
        const cached=await window.GCOffline.lerBaseCache();
        if(cached&&cached.data&&!checarBase(cached.data))return cached.data;
      }
      throw e;
    }
  }
  let r;
  try{r=await fetch(DB_URL+"?t="+Date.now(),{cache:"no-store"});}
  catch(e){
    if(window.GCOffline){
      const cached=await window.GCOffline.lerBaseCache();
      if(cached&&cached.data&&!checarBase(cached.data))return cached.data;
    }
    throw location.protocol==="file:"
      ?erroBase("O painel foi aberto direto pelo arquivo. Abra o painel pelo endereço do servidor.","file://: o navegador bloqueia a leitura de "+DB_URL+"; use python serve.py")
      :erroBase("Não foi possível acessar o servidor do painel. Verifique sua conexão e clique em Recarregar base.","falha ao acessar "+DB_URL+": "+e.message);
  }
  if(!r.ok)throw r.status===404
    ?erroBase("A base de preços não foi encontrada no servidor. Avise quem mantém o painel.",DB_URL+" não encontrado; rode python -m etl.gerar_db")
    :erroBase("O servidor não conseguiu entregar a base de preços. Tente de novo em alguns minutos.",`erro HTTP ${r.status} ao ler ${DB_URL}`);
  let d;try{d=await r.json();}catch(e){throw erroBase("A base de preços está corrompida ou incompleta. Avise quem mantém o painel.",DB_URL+" não é um JSON válido");}
  const prob=checarBase(d);if(prob)throw prob;
  if(window.GCOffline)await window.GCOffline.salvarBaseCache(d,"local");
  return d;
}

/* ============ Aviso de base não carregada ============
   Abertura sem base: o aviso não fecha até a base carregar (nada é calculado nem gravado no navegador).
   Recarga com falha: o painel continua com a base atual e o aviso pode ser fechado. */
const dlgBase=$("#dlg-base");
let avisoObrigatorio=false,tentarDeNovo=null;
function avisoBase(e,obrigatorio){
  console.warn("Base de preços não carregada:",e&&e.tecnico?e.tecnico:e);
  avisoObrigatorio=obrigatorio;
  $("#dlg-base-t").textContent=e&&e.titulo?e.titulo:obrigatorio?"Base de preços não carregada":"Base de preços não recarregada";
  // Avisos com título próprio (login e acesso) não falam da base de preços: ficam só o título e o motivo (02/11)
  $("#dlg-base-msg").innerHTML=(obrigatorio
    ?(e&&e.titulo?"":"<p>O painel não conseguiu carregar a base de preços.</p>")
    :`<p>O painel não conseguiu carregar a base nova e continua usando a base atual (<strong>${esc(DB.meta.versao)}</strong>).</p>`);
  // motivo resumido e o que fazer (sem caminhos, comandos ou dados da planilha)
  $("#dlg-base-motivo").textContent=e&&e.amigavel?e.message:"Ocorreu um erro inesperado ao carregar a base de preços. Clique em Recarregar base; se continuar, avise quem mantém o painel.";
  $("#dlg-base-fechar").hidden=obrigatorio;
  const b=$("#dlg-base-recarregar");b.disabled=false;b.textContent=e&&e.botao?e.botao:"Recarregar base";
  if(!dlgBase.open)dlgBase.showModal();
  b.focus();
  return obrigatorio?new Promise(ok=>{tentarDeNovo=ok;}):Promise.resolve();
}
function fecharAvisoBase(){avisoObrigatorio=false;if(dlgBase.open)dlgBase.close();}
dlgBase.addEventListener("cancel",e=>{if(avisoObrigatorio)e.preventDefault();});
dlgBase.addEventListener("close",()=>{if(avisoObrigatorio)dlgBase.showModal();});
$("#dlg-base-fechar").addEventListener("click",fecharAvisoBase);
$("#dlg-base-recarregar").addEventListener("click",()=>{
  const b=$("#dlg-base-recarregar");b.disabled=true;b.textContent=b.textContent==="Tentar de novo"?"Tentando…":"Recarregando…";
  if(avisoObrigatorio){const ok=tentarDeNovo;tentarDeNovo=null;if(ok)ok();}
  else recarregarBase();
});

const BASE={carregadaEm:null};
let DB,abriuComFalha=false;
for(;;){
  try{DB=await buscarBase(abriuComFalha);break;}   // depois de uma falha, o servidor novo confere a planilha na hora
  catch(e){
    abriuComFalha=true;
    const ld=$("#carregando");if(ld)ld.innerHTML="<div><strong>Base de preços não carregada</strong></div>";
    await avisoBase(e,true);   // espera o clique em "Recarregar base" e tenta de novo
  }
}
fecharAvisoBase();
BASE.carregadaEm=Date.now();
/* Valores padrão tirados da própria base (sem listas fixas) */
const padroes=()=>({tipo:DB.tipos[0],uf:DB.ufs[0],horas:DB.horas[0],margem:Object.keys(DB.margens)[0]});
const isMdo=n=>Object.values(DB.mdo_adicional||{}).some(b=>b&&Object.prototype.hasOwnProperty.call(b,n));
const fmtPct=p=>p==null?"—":Number(p).toLocaleString("pt-BR",{maximumFractionDigits:2})+"%";
const SUPORTE_GRUPO="Itens de suporte (preço manual)";
const SUPORTE=["Tenda","Banheiro químico","Gerador","Torre de iluminação","Carro de apoio","Ajudante","Motorista extra","Operador extra"];
/* Item de suporte fora da lista: o vendedor digita o nome, que vale só para aquele item do orçamento e para a proposta.
   O nome não entra na lista acima, não aparece em outros orçamentos e é limpo ao adicionar ou trocar de orçamento. */
const SUPORTE_OUTRO="Outro item de suporte",SUPORTE_LISTA=SUPORTE.concat([SUPORTE_OUTRO]),NOME_SUPORTE_MAX=60;
const PALETA=["#2F64B0","#179077","#7357C2","#A88A0C","#C04E6E","#5E8A1E","#2A8FB0","#C2662D","#4F5FA8","#9B5A2E"];
const COR_MDO="#8C3A72",COR_NEUTRA="#7A859E";
const corGrupo=g=>{const i=Object.keys(DB.grupos).indexOf(g);return i<0?COR_NEUTRA:PALETA[i%PALETA.length];};
const corItem=it=>it.manual?COR_NEUTRA:(isMdo(it.equip)?COR_MDO:corGrupo(groupOf(it.equip)));
const groupOf=name=>{if(SUPORTE_LISTA.includes(name))return SUPORTE_GRUPO;for(const g in DB.grupos)if(DB.grupos[g].includes(name))return g;return "";};
const allGroups=()=>Object.keys(DB.grupos).filter(g=>DB.grupos[g].length).concat([SUPORTE_GRUPO]);

/* ============ Abas ============
   Perfil único (decisão de 19/10): o painel é só do executivo de vendas.
   Revisto em 02/11: com login, a Controladoria (máster) vê também a aba Custos. O perfil vem do servidor (/api/me),
   nunca do navegador; quem decide o acesso aos custos é o servidor, a cada pedido a /api/custos. */
const TABS=["sim","tab","premissas","prop"];
const TAB_LABEL={sim:"Simulador",tab:"Tabela padrão",premissas:"Premissas",prop:"Proposta",custos:"Custos"};

/* ============ Perfil (02/11): Controladoria (máster) ou executivo de vendas ============
   Em ambiente local sem /api/me, permite alternar visão Executivo vs Controladoria/Diretoria via #sel-perfil-local. */
const PERFIL={master:false};
async function lerPerfil(){
  if(!LOGIN.ativo){
    const salvo=localStorage.getItem("gc_perfil_local");
    return salvo==="controladoria";
  }
  try{
    const r=await fetch(API_ME,{cache:"no-store",headers:{Authorization:"Bearer "+await obterToken(false)}});
    if(!r.ok)return false;
    const d=await r.json();
    return !!d&&d.perfil==="controladoria";
  }catch(e){console.warn("Perfil:",e&&(e.tecnico||e.name));return false;}
}
PERFIL.master=await lerPerfil();
if(PERFIL.master)TABS.push("custos");
const selPerfilEl=$("#sel-perfil-local");
if(selPerfilEl){
  selPerfilEl.hidden=!!LOGIN.ativo;
  selPerfilEl.value=PERFIL.master?"controladoria":"executivo";
}

/* ============ Estado persistido ============ */
/* Texto padrão das Condições comerciais (revisão de 03/11: a data fica em "Dados da proposta", e os valores por hora
   são explicados pela nota das etiquetas). Vale para orçamentos novos; os salvos guardam o texto deles. */
const TERMOS="Valores em reais (R$), válidos até a data indicada em Dados da proposta.\nA locação segue o contrato comercial firmado entre as partes.";
/* Antes eram premissas editáveis na aba Premissas, que saiu do painel. Ficam fixas até a definição (fixas ou vindas da planilha). */
const ALERTA_TABELA_DIAS=30;      // alerta de tabela possivelmente desatualizada
const VALIDADE_PADRAO_DIAS=15;    // validade padrão de uma proposta nova
const saved=lsGet()||{};
/* Com login (05/11): a chave antiga, que era a mesma para todas as contas deste navegador, é apagada sem ser lida,
   para nenhuma conta herdar o orçamento de outra. Na primeira vez, cada conta começa pelo orçamento de exemplo. */
if(chaveEstado()!==LS_KEY){try{localStorage.removeItem(LS_KEY);}catch(e){}}
let S={
  quotes:Array.isArray(saved.quotes)?saved.quotes:[],
  currentId:saved.currentId||null
};
/* Segurança (10/11): os campos numéricos dos itens salvos no navegador entram no HTML do painel e da proposta.
   Ao abrir, cada um volta a ser um número válido (ou o padrão), e o id do item só aceita letras e números,
   para um texto gravado no lugar de um número nunca virar HTML. Valores válidos não mudam. */
function sanearItem(it){
  const num=(v,def)=>typeof v==="number"&&isFinite(v)?v:def;
  if(typeof it.id!=="string"||!/^[A-Za-z0-9_-]{1,32}$/.test(it.id))it.id=uid();
  it.qtd=num(it.qtd,1);it.prazo=num(it.prazo,12);it.manualPreco=num(it.manualPreco,0);
  it.horas=num(it.horas,padroes().horas);
  if(it.prazoUn!=="dias")it.prazoUn="meses";
  if(window.GCPremissas)it.premissas=window.GCPremissas.sanearPremissas(it.premissas);
  if(!["padrao","pct","valor"].includes(it.margemModo))it.margemModo="padrao";
}
const estadoAntesDeSanear=JSON.stringify(S.quotes);
S.quotes=S.quotes.filter(q=>q&&typeof q==="object");
S.quotes.forEach(q=>{
  q.itens=Array.isArray(q.itens)?q.itens.filter(it=>it&&typeof it==="object"):[];
  q.itens.forEach(sanearItem);
  if(q.validade!=null&&!(typeof q.validade==="number"&&isFinite(q.validade)))q.validade=VALIDADE_PADRAO_DIAS;
});
const saneado=JSON.stringify(S.quotes)!==estadoAntesDeSanear;   // gravado de novo logo abaixo, junto com a limpeza
/* Executivo responsável: com login, o nome da conta entra nos orçamentos novos e pode ser editado (pergunta 5, 27/10) */
function newQuote(){return {id:uid(),cliente:"",exec:nomeConta(),email:emailConta(),validade:VALIDADE_PADRAO_DIAS,obs:"",termos:TERMOS,modelo:"MENSAL",ocultarDetalhes:false,itens:[],criado:Date.now(),crm:""};}
function baseItem(o){
  const prem=window.GCPremissas?window.GCPremissas.defaultPremissas():{};
  return Object.assign({id:uid(),manual:false},padroes(),{comFuel:true,comMdo:true,auxProp:false,qtd:1,prazo:12,prazoUn:"meses",manualPreco:0,margemModo:"padrao",margemCustomPct:null,valorNegociadoUnit:null,valorNegociadoTipo:"vh",premissas:prem},o);
}
function criarExemplo(){
  const q=newQuote();
  q.cliente="Cliente de exemplo";q.exec=nomeConta()||"Executivo de exemplo";
  q.obs="Escopo de exemplo: içamento e movimentação de carga em obra, 12 meses.";
  // Exemplo montado com itens da própria base: 1º item de cada um dos dois primeiros grupos, 1ª função de mão de obra e 1 item de suporte.
  const gs=Object.keys(DB.grupos),pd=padroes(),letras=Object.keys(DB.margens);
  const k0=pd.tipo+"|"+pd.uf+"|"+pd.horas+"|"+pd.margem,mdo0=Object.keys((DB.mdo_adicional||{})[k0]||{})[0];
  q.itens=[];
  if(gs[0])q.itens.push(baseItem({equip:DB.grupos[gs[0]][0],group:gs[0],qtd:1,exemplo:true}));
  if(gs[1])q.itens.push(baseItem({equip:DB.grupos[gs[1]][0],group:gs[1],tipo:DB.tipos[1]||pd.tipo,horas:DB.horas[1]||pd.horas,margem:letras[1]||pd.margem,qtd:2,prazo:3,exemplo:true}));
  if(mdo0)q.itens.push(baseItem({equip:mdo0,group:"",qtd:2,exemplo:true}));
  q.itens.push(baseItem({equip:SUPORTE[2],group:SUPORTE_GRUPO,manual:true,manualPreco:4800,qtd:1,exemplo:true}));
  return q;
}
/* Estado mínimo com a base carregada: um orçamento aberto (cria o orçamento de exemplo quando não há nenhum salvo). */
function prepararEstado(){
  if(!S.quotes.length)S.quotes=[criarExemplo()];
  if(!S.quotes.some(q=>q.id===S.currentId))S.currentId=S.quotes[0].id;
}
prepararEstado();
/* Com login, todo orçamento salvo com o "Executivo responsável" vazio recebe o nome da conta ao abrir o painel
   (decisão de 27/10). Se o vendedor apagar o nome, ele volta na próxima abertura. Nome preenchido não muda. */
if(nomeConta())S.quotes.forEach(q=>{if(!String(q.exec||"").trim())q.exec=nomeConta();});
/* E-mail do executivo (03/11): mesma regra do nome, com o e-mail da conta */
if(emailConta())S.quotes.forEach(q=>{if(!String(q.email||"").trim())q.email=emailConta();});
let quote=S.quotes.find(q=>q.id===S.currentId)||S.quotes[0];S.currentId=quote.id;
let saveT=null;
function persist(){
  clearTimeout(saveT);
  saveT=setTimeout(()=>{
    lsSet({quotes:S.quotes,currentId:S.currentId});
    if(window.GCOffline&&quote)window.GCOffline.salvarOrcamento(quote);
  },250);
}
/* Aprovação, auditoria e perfis de gerente e diretoria foram retirados do painel.
   A versão das propostas (sempre v1) também foi retirada, assim como o período da mão de obra e as horas extras dos itens.
   O regime (Export/Emergencial) e a operação 24h também saíram dos itens e das premissas,
   e o histórico do combustível de referência saiu do painel.
   O perfil da Controladoria, a aba Premissas (BDI, alerta e validade gravados no navegador) e o aviso de perfis simulados
   também saíram: um BDI salvo por versões anteriores não pode continuar sendo aplicado sem nenhuma tela que o mostre.
   Remove do navegador o que versões anteriores gravaram sobre eles, sem perder os itens.
   Histórico de orçamentos (03/11): a lista de orçamentos salvos saiu do simulador. O navegador guarda só o orçamento
   em andamento; os outros que versões anteriores guardaram são apagados ao abrir (o registro oficial é o PDF). */
function limparEstadoRetirado(){
  const camposQ=["status","justificativa","pendHash","pendTs","aprovadoHash","aprovadoPor","recusadoHash","decisoes","versao"];
  let mudou=["audit","fuelHist","perfil","hintOff","params"].some(k=>k in saved);
  if(S.quotes.length>1){S.quotes=[quote];S.currentId=quote.id;mudou=true;}
  S.quotes.forEach(q=>camposQ.forEach(k=>{if(k in q){delete q[k];mudou=true;}}));
  const camposItem=["periodo","heSS","heSab","heDom","regime","op24"];
  S.quotes.forEach(q=>(q.itens||[]).forEach(it=>camposItem.forEach(k=>{if(k in it){delete it[k];mudou=true;}})));
  return mudou;
}
if(limparEstadoRetirado()||saneado)persist();

/* ============ Cálculo (funções puras, valores em reais, sem arredondamento: igual à planilha) ============ */
const PRECO_INVALIDO="Produto com preço inválido";   // célula de preço vazia na planilha
// Linhas auxiliares de mão de obra: só referência, não entram no cálculo do preço.
const AUX_MDO=[["Vr MDO Noturna","vmn"],["Vr MDO Hora Extra Seg-Sex","vhs"],["Vr MDO Hora Extra Sáb","vhb"],["Vr MDO Hora Extra Dom","vhd"]];
const prazoMeses=x=>x.prazoUn==="dias"?x.prazo/30:x.prazo;
const recOf=it=>{const k=it.tipo+"|"+it.uf+"|"+it.horas+"|"+it.margem,b=DB.registros[k],m=(DB.mdo_adicional||{})[k];return (b&&b[it.equip])||(m&&m[it.equip])||null;};
/* Horas previstas do cliente por dia: faixas de até 200 h/mês são divididas por 20 dias úteis e as demais por 30 dias.
   A flag de regime só aparece quando a conta dá exatamente 10h (ADM padrão) ou 24h; nas demais faixas não há flag. Não muda o preço. */
const DIAS_UTEIS=20,DIAS_CORRIDOS=30,LIMITE_DIAS_UTEIS=200;
const REGIME_ADM=10,REGIME_24H=24;
const diasDoMes=horas=>horas<=LIMITE_DIAS_UTEIS?DIAS_UTEIS:DIAS_CORRIDOS;
const horasPrevistas=horas=>horas/diasDoMes(horas);
const ehRegime=(horas,regime)=>Math.abs(horasPrevistas(horas)-regime)<1e-9;   // tolerância para as casas decimais da divisão
const rotuloRegime=(horas,palavra="Regime")=>`${palavra} ${Number(horasPrevistas(horas)).toLocaleString("pt-BR",{maximumFractionDigits:2})}h${ehRegime(horas,REGIME_ADM)?" (ADM padrão)":""}`;
const temFlagRegime=horas=>ehRegime(horas,REGIME_ADM)||ehRegime(horas,REGIME_24H);
/* Regime no texto que vai para o cliente (Anexo da proposta e resumo copiado, 03/11): horas por dia, sem a sigla
   interna. No painel, a etiqueta continua "Regime 10h (ADM padrão)" e "Regime 24h". */
const regimeCliente=horas=>`regime de ${Number(horasPrevistas(horas)).toLocaleString("pt-BR",{maximumFractionDigits:2})} h/dia${ehRegime(horas,REGIME_ADM)?" (horário administrativo)":""}`;
const classeRegime=horas=>ehRegime(horas,REGIME_24H)?"warn":"neutral";
let EXIBIR_LIQUIDO=false;
const fmtImp=(v,prem)=>fmt(window.GCPremissas?window.GCPremissas.aplicarImposto(v,prem,EXIBIR_LIQUIDO):v);
function priceItem(it,ov){
  const x=ov?Object.assign({},it,ov):it;
  let base;
  if(x.manual){
    const unit=vr(x.manualPreco),mensal=unit*x.qtd;
    base={ok:unit>0,manual:true,vh:null,unit,mensal,contrato:mensal*prazoMeses(x),pct:null,rec:null};
  }else{
    const rec=recOf(x);
    if(!rec||rec.vt===undefined)return {ok:false,invalido:true};
    const hasEq=rec.ve!==undefined;
    const cEq=hasEq?(x.comFuel?"ve":"vsc"):null;
    const cMdo=(x.comMdo||!hasEq)?"vm":null;
    if([cEq,cMdo].some(c=>c&&rec[c]===undefined))return {ok:false,invalido:true};
    const eq=cEq?rec[cEq]:0;
    const mdo=cMdo?rec[cMdo]:0;
    const vh=vr(eq)+vr(mdo);
    const unit=vh*x.horas, mensal=unit*x.qtd;
    const pct=DB.margens[x.margem];
    base={ok:true,manual:false,vh,unit,mensal,contrato:mensal*prazoMeses(x),pct,rec,hasEq,eq:vr(eq),mdo:vr(mdo)};
  }
  if(ov&&ov.margem&&!ov.margemModo)x.margemModo="padrao";
  return window.GCPremissas?window.GCPremissas.calcularAjustesItem(base,x,DB):base;
}
const totals=q=>q.itens.reduce((a,it)=>{
  const r=priceItem(it);
  if(r.ok){
    const mesBruto=r.mensal+(r.heMes||0);
    const fLiq=window.GCPremissas?window.GCPremissas.aplicarImposto(1,it.premissas,true):1-0.1633;
    a.mes+=mesBruto;
    a.ctr+=r.contrato;
    a.mob+=(r.mobTotal||0);
    a.mesLiq+=mesBruto*fLiq;
    a.ctrLiq+=r.contrato*fLiq;
    a.impMes+=mesBruto*(1-fLiq);
  }
  return a;
},{mes:0,ctr:0,mob:0,mesLiq:0,ctrLiq:0,impMes:0});
/* Margens do orçamento (03/11, uso interno do simulador): só por equipamento. A mão de obra adicional e os itens de
   suporte (preço manual) não entram. Valor da margem = subtotal mensal × % da margem ("Lucro % sobre Fat. Bruto" da
   Composição). Margem global: em R$, a soma dos valores de margem dos equipamentos (era a média até o ajuste de 03/11); em %, essa soma ÷ a soma
   dos subtotais. Calculadas na hora: não são gravadas e nunca entram na proposta, no PDF nem no resumo copiado. */
const ehEquipamento=it=>!it.manual&&!it.mdoAdicional&&!isMdo(it.equip);
function margemItem(it,margem){   // margem: outra letra, para o comparativo (sem ela, vale a do item)
  const r=priceItem(it,margem?{margem}:null);
  return r.ok?{subtotal:r.mensal,pct:r.pct,valor:r.mensal*r.pct/100}:null;
}
function margemGlobal(itens,troca){   // troca: {id, margem}, um equipamento com outra margem e os demais como estão
  if(!itens.length)return null;
  let soma=0,base=0;
  for(const it of itens){
    const m=margemItem(it,troca&&troca.id===it.id?troca.margem:null);
    if(!m)return null;   // preço inválido na margem pedida
    soma+=m.valor;base+=m.subtotal;
  }
  return {soma,pct:base?soma/base*100:0};
}
const limparCrm=v=>String(v||"").replace(/[^A-Za-z0-9-]/g,"").slice(0,30);   // nº do card no CRM: letras, números e hífen
const slug=s=>norm(s||"").replace(/[^a-z0-9]+/g,"-").replace(/^-+|-+$/g,"")||"proposta";

/* ============ Infra de interface ============ */
const toastEl=$("#toast");let tt=null;
function fieldErr(el,msg){clearErr(el);el.setAttribute("aria-invalid","true");const p=document.createElement("div");p.className="err";p.id="err-"+(el.id||uid());p.setAttribute("role","alert");p.textContent=msg;el.insertAdjacentElement("afterend",p);el.setAttribute("aria-describedby",p.id);el.focus();el.addEventListener("input",()=>clearErr(el),{once:true});}
function clearErr(el){el.removeAttribute("aria-invalid");el.removeAttribute("aria-describedby");const n=el.nextElementSibling;if(n&&n.classList.contains("err"))n.remove();}
function fecharToast(){clearTimeout(tt);toastEl.classList.remove("show");}
function toast(m,k,acao){
  toastEl.textContent="";
  const msg=document.createElement("span");msg.className="toast-msg";msg.textContent=m;toastEl.appendChild(msg);
  if(acao){const b=document.createElement("button");b.type="button";b.className="toast-acao";b.textContent=acao.rotulo;b.addEventListener("click",()=>{fecharToast();acao.fn();});toastEl.appendChild(b);}
  toastEl.className="toast show"+(k?" "+k:"")+(acao?" com-acao":"");
  clearTimeout(tt);tt=setTimeout(fecharToast,acao?7000:4200);
}
/* Com ação, o aviso pausa enquanto o mouse ou o foco estão nele */
toastEl.addEventListener("mouseenter",()=>clearTimeout(tt));
toastEl.addEventListener("focusin",()=>clearTimeout(tt));
toastEl.addEventListener("mouseleave",()=>{if(toastEl.classList.contains("show")){clearTimeout(tt);tt=setTimeout(fecharToast,2500);}});
/* "Ver orçamento" só aparece quando o quadro Orçamento está fora da tela */
function acaoVerOrcamento(){
  const pn=$("#painel-orc");if(!pn)return null;
  const r=pn.getBoundingClientRect();
  if(r.top<innerHeight-120&&r.bottom>120)return null;
  return {rotulo:"Ver orçamento",fn:()=>{
    const suave=!(window.matchMedia&&matchMedia("(prefers-reduced-motion: reduce)").matches);
    pn.scrollIntoView({behavior:suave?"smooth":"auto",block:"start"});
    $("#orc-titulo").focus({preventScroll:true});
  }};
}
function askConfirm(msg,yes){
  return new Promise(res=>{
    const d=$("#dlg");
    if(!d.showModal){res(true);return;}
    $("#dlg-msg").textContent=msg;$("#dlg-yes").textContent=yes||"Confirmar";
    let done=false;const fin=v=>{if(done)return;done=true;if(d.open)d.close();res(v);};
    $("#dlg-yes").onclick=()=>fin(true);$("#dlg-no").onclick=()=>fin(false);d.oncancel=()=>fin(false);
    d.showModal();
  });
}
const libs={};
/* PDF da proposta (03/11): jsPDF com a extensão de tabelas (o html2canvas saiu: o PDF não é mais uma foto da folha).
   Mudou um endereço aqui, muda também em SCRIPTS_EXTERNOS (backend/app.py). */
const LIB={pdf:"https://cdnjs.cloudflare.com/ajax/libs/jspdf/4.2.1/jspdf.umd.min.js",tabela:"https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/5.0.9/jspdf.plugin.autotable.min.js"};
function loadLib(url){
  if(libs[url])return libs[url];
  return libs[url]=new Promise((ok,no)=>{const s=document.createElement("script");s.src=url;s.onload=ok;s.onerror=()=>{delete libs[url];no(new Error("lib"));};document.head.appendChild(s);});
}
const MIME={pdf:"application/pdf"};
function baixarNoNavegador(filename,data){
  const ext=(String(filename).split(".").pop()||"").toLowerCase();
  const blob=data instanceof Blob?data:new Blob([data],{type:MIME[ext]||"application/octet-stream"});
  const url=URL.createObjectURL(blob),a=document.createElement("a");
  a.href=url;a.download=filename;a.style.display="none";document.body.appendChild(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),60000);
}
async function saveFile(filename,data){
  let d=null;
  try{d=window.claude&&window.claude.use?await window.claude.use("downloads"):null;}catch(e){}
  if(d){
    try{await d.save({filename,data});toast("Arquivo salvo: "+filename,"success");return true;}
    catch(e){if(e&&e.code==="declined")return false;}
  }
  try{baixarNoNavegador(filename,data);toast("Download iniciado: "+filename,"success");return true;}
  catch(e){toast("Não foi possível baixar o arquivo. Verifique se o navegador permite downloads deste site e tente de novo.","error");return false;}
}

/* ============ Topo, banners, abas ============ */
let tab="sim";
function renderTop(){
  $("#chip-tabela").innerHTML=`<span>${esc(DB.meta.versao)}</span>`;$("#chip-tabela").title="Planilha atualizada em "+dFmt(Date.parse(DB.meta.atualizado_em));
  const nome=nomeConta(),u=$("#usuario");u.hidden=!LOGIN.ativo;
  $("#usuario-nome").textContent=nome;$("#usuario-nome").title=LOGIN.ativo&&LOGIN.conta.username?LOGIN.conta.username:nome;
}
/* Sair: encerra a sessão Microsoft neste navegador e volta para a tela de login */
$("#btn-sair").addEventListener("click",()=>{
  if(!LOGIN.ativo)return;
  $("#btn-sair").disabled=true;
  LOGIN.app.logoutRedirect({account:LOGIN.conta,postLogoutRedirectUri:location.origin+"/"}).catch(e=>{
    $("#btn-sair").disabled=false;console.warn("Sair:",e&&(e.errorCode||e.name));
    toast("Não foi possível sair agora. Tente de novo.","error");
  });
});
function renderBanners(){
  const out=[];
  const age=(Date.now()-Date.parse(DB.meta.atualizado_em))/864e5;
  if(age>ALERTA_TABELA_DIAS)out.push(`<div class="banner warn" role="alert"><span><strong>Tabela possivelmente desatualizada.</strong> Última atualização há ${Math.floor(age)} dias (limite de ${ALERTA_TABELA_DIAS}). Confirme a vigência antes de enviar propostas.</span></div>`);
  $("#banners").innerHTML=out.join("");
}
function renderTabs(){
  if(!TABS.includes(tab))tab="sim";
  $("#tabs").innerHTML=TABS.map(t=>`<button type="button" class="tab" role="tab" id="t-${t}" aria-selected="${t===tab}" aria-controls="p-${t}" tabindex="${t===tab?0:-1}" data-t="${t}">${t==="tab"?'<span>Tabela<span class="tab-ext"> padrão</span></span>':TAB_LABEL[t]}</button>`).join("");
  TABS.forEach(t=>{$("#p-"+t).hidden=t!==tab;});
}
$("#tabs").addEventListener("click",e=>{const b=e.target.closest(".tab");if(b){tab=b.dataset.t;renderAll();}});
$("#tabs").addEventListener("keydown",e=>{
  if(e.key!=="ArrowRight"&&e.key!=="ArrowLeft")return;
  const a=TABS;let i=(a.indexOf(tab)+(e.key==="ArrowRight"?1:-1)+a.length)%a.length;tab=a[i];renderAll();$("#t-"+tab).focus();
});

/* ============ Simulador: controles ============ */
/* Estado inicial da bancada (11/11): nada escolhido (equipamento, tipo de contratação, horas/mês e margem), por isso o
   mostrador não mostra preço ao abrir. Depois de cada inclusão no orçamento, a bancada volta a este estado.
   O estado, a quantidade, o prazo e as condições de preço começam com o padrão de sempre. */
const U={};
let editingId=null;
function estadoInicialU(){
  editingId=null;
  Object.keys(U).forEach(k=>delete U[k]);
  const prem=window.GCPremissas?window.GCPremissas.defaultPremissas():{};
  Object.assign(U,{tipo:null,uf:padroes().uf,horas:null,margem:null,margemModo:"padrao",margemCustomPct:15,valorNegociadoUnit:0,valorNegociadoTipo:"vh",premissas:prem,mdoAd:false,mdoSel:{},equip:null,grupo:"Todos",busca:"",comFuel:true,comMdo:true,auxProp:false,qtd:1,prazo:12,prazoUn:"meses",manualPreco:0,manualNome:""});
}
estadoInicialU();
const comboU=()=>!!(U.tipo&&U.horas&&U.margem);   // tipo, horas/mês e margem escolhidos
/* O que falta escolher para o mostrador ter preço (texto do motivo do botão bloqueado). Item de suporte só precisa do item. */
function faltaU(){
  if(!U.equip)return "Escolha o equipamento ou item.";
  if(isManual(U.equip))return "";
  const f=[[U.tipo,"o tipo de contratação"],[U.horas,"as horas/mês"],[U.margem,"a margem"]].filter(([v])=>!v).map(([,t])=>t);
  return f.length?"Escolha "+(f.length>1?f.slice(0,-1).join(", ")+" e "+f[f.length-1]:f[0])+".":"";
}
const isManual=n=>SUPORTE_LISTA.includes(n);
const isOutro=()=>U.equip===SUPORTE_OUTRO;
const nomeOutro=()=>U.manualNome.trim().slice(0,NOME_SUPORTE_MAX);
function limparNomeOutro(){U.manualNome="";$("#f-manual-nome").value="";}
function itemFromU(){
  const pd=isManual(U.equip)?padroes():{};
  const premClone=JSON.parse(JSON.stringify(U.premissas||{}));
  return baseItem({equip:isOutro()?nomeOutro():U.equip,group:groupOf(U.equip),manual:isManual(U.equip),tipo:U.tipo||pd.tipo,uf:U.uf,horas:U.horas||pd.horas,margem:U.margem||pd.margem,margemModo:U.margemModo||"padrao",margemCustomPct:U.margemCustomPct,valorNegociadoUnit:U.valorNegociadoUnit,valorNegociadoTipo:U.valorNegociadoTipo,premissas:premClone,comFuel:U.comFuel,comMdo:U.comMdo,auxProp:auxPropU(),qtd:U.qtd,prazo:U.prazo,prazoUn:U.prazoUn,manualPreco:U.manualPreco});
}
const UF_NOME={CE:"Ceará (CE)",PA:"Pará (PA)"};
function buildSimStatic(){
  $("#seg-tipo").innerHTML=DB.tipos.map(t=>`<button type="button" data-tipo="${t}" aria-pressed="false">${t==="CONTRATO"?"Contrato":"Spot"}<small>${t==="CONTRATO"?"preço mensal fixo":"locação avulsa"}</small></button>`).join("");
  $("#f-uf").innerHTML=DB.ufs.map(u=>`<option value="${esc(u)}">${esc(UF_NOME[u]||u)}</option>`).join("");
  $("#f-horas").innerHTML=DB.horas.map(h=>`<option value="${h}">${h} h/mês</option>`).join("");
}
function syncInputs(){
  $("#f-uf").value=U.uf;$("#f-horas").value=U.horas==null?"":String(U.horas);
  $("#f-fuel").checked=U.comFuel;$("#f-mdo").checked=U.comMdo;$("#f-aux-prop").checked=!!U.auxProp;
  $("#f-qtd").value=U.qtd;$("#f-prazo").value=U.prazo;$("#f-manual").value=U.manualPreco;$("#f-manual-nome").value=U.manualNome;
  $("#f-busca").value=U.busca;
  $("#f-margem-pct").value=U.margemCustomPct!=null?U.margemCustomPct:15;
  $("#f-valor-neg").value=U.valorNegociadoUnit||"";
  $("#f-valor-neg-tipo").value=U.valorNegociadoTipo||"vh";
  const p=U.premissas||{};
  $("#f-mob-val").value=p.mobValor||0;$("#f-desmob-val").value=p.desmobValor||0;
  $("#f-mob-isentar").checked=!!p.mobIsentar;$("#f-desmob-isentar").checked=!!p.desmobIsentar;
  $("#f-he-sab-pct").value=p.heSabPct!=null?p.heSabPct:50;
  $("#f-he-dom-pct").value=p.heDomPct!=null?p.heDomPct:100;
  $("#f-he-fer-pct").value=p.heFerPct!=null?p.heFerPct:100;
  $("#f-he-sab-h").value=p.heSabHoras||0;$("#f-he-dom-h").value=p.heDomHoras||0;$("#f-he-fer-h").value=p.heFerHoras||0;
}
function renderSeg(){
  $$("#seg-tipo button").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.tipo===U.tipo)));
  // Contrato: o botão já diz "preço mensal fixo", então a dica só aparece no Spot
  const dica=$("#hint-tipo");
  dica.textContent=U.tipo==="SPOT"?"Spot: locação avulsa, com valor por hora maior. Antes de usar, confirme que o cliente não tem contrato.":"";
  dica.hidden=U.tipo!=="SPOT";
}
function renderMargens(){
  const letters=Object.keys(DB.margens);
  $("#f-margem").innerHTML=letters.map(l=>{
    const sub=fmtPct(DB.margens[l]);   // % da margem visível para todos (GC-28)
    return `<button type="button" data-m="${l}" aria-pressed="${U.margem===l}"><span class="letter">${esc(l)}</span><span class="pct">${sub}</span></button>`;
  }).join("");
}
function renderChips(){
  const sel=$("#sel-grupo");if(!sel)return;
  const groups=["Todos"].concat(allGroups());
  sel.innerHTML=groups.map(g=>`<option value="${esc(g)}"${U.grupo===g?" selected":""}>${esc(g==="Todos"?"Todas as categorias":g.replace(" (preço manual)",""))}</option>`).join("");
}
function renderEquip(){
  const q=norm(U.busca.trim()),gs=U.grupo==="Todos"?allGroups():[U.grupo];
  let html="",cards="",first=null,found=false,total=0;
  gs.forEach(g=>{
    const list=(g===SUPORTE_GRUPO?SUPORTE_LISTA:(DB.grupos[g]||[])).filter(n=>!q||norm(n).includes(q));
    if(!list.length)return;
    total+=list.length;
    const cor=g===SUPORTE_GRUPO?COR_NEUTRA:corGrupo(g);
    html+=`<optgroup label="${esc(g)}">`+list.map(n=>{if(!first)first=n;if(n===U.equip)found=true;return `<option value="${esc(n)}"${n===U.equip?" selected":""}>${esc(n)}</option>`;}).join("")+"</optgroup>";
    cards+=`<div class="eq-grp"><div class="eq-grp-t"><span class="swatch" style="background:${cor}" aria-hidden="true"></span>${esc(g.replace(" (preço manual)",""))}</div>`
      +list.map(n=>`<button type="button" class="eq-opt" role="option" data-eq="${esc(n)}" aria-selected="${n===U.equip}"><span>${esc(n)}</span>${n===U.equip?`<span class="eq-chk" aria-hidden="true">✓</span>`:""}</button>`).join("")
      +`</div>`;
  });
  const sel=$("#f-equip"),lista=$("#eq-lista"),cnt=$("#eq-count");
  if(cnt)cnt.textContent=total===1?"1 item":`${total} itens`;
  if(!html){
    sel.innerHTML=`<option disabled>Nenhum item encontrado.</option>`;
    if(lista)lista.innerHTML=`<p class="hint" style="padding:14px;text-align:center">Nenhum item encontrado. Mude a busca ou a categoria.</p>`;
    return;
  }
  sel.innerHTML=html;
  if(lista)lista.innerHTML=cards;
  if(!found&&first&&U.equip){
    U.equip=first;sel.value=first;
    if(lista)renderEquip();
  }
}
/* Valores auxiliares de mão de obra do equipamento escolhido (exatamente como na planilha).
   A flag vale por item e só com mão de obra incluída. */
function comMdoU(rec){return U.comMdo||(!!rec&&rec.ve===undefined);}   // equipamento sem "Vr Equip." tem sempre mão de obra
function auxPropU(){
  if(isManual(U.equip)||!U.auxProp)return false;
  return comMdoU(recOf({tipo:U.tipo,uf:U.uf,horas:U.horas,margem:U.margem,equip:U.equip}));
}
function renderAux(){
  const box=$("#aux-mdo"),rec=isManual(U.equip)?null:recOf({tipo:U.tipo,uf:U.uf,horas:U.horas,margem:U.margem,equip:U.equip});
  box.hidden=!rec;if(!rec)return;
  $("#aux-ref").textContent=`${U.equip}, ${U.tipo==="SPOT"?"Spot":"Contrato"}, ${U.uf}, ${U.horas} h/mês, margem ${U.margem}`;
  $("#aux-tab").innerHTML=AUX_MDO.map(([l,c])=>`<tr><td>${l}</td><td class="r">${rec[c]===undefined?"—":fmtN(rec[c],2)}</td></tr>`).join("");
  const cb=$("#f-aux-prop"),ok=comMdoU(rec);
  cb.disabled=!ok;cb.checked=ok&&U.auxProp;
}
function renderHorasPrevistas(){
  const reg=$("#hprev-reg");
  if(U.horas==null){$("#hprev-v").textContent="Selecione Horas/mês";reg.hidden=true;reg.textContent="";$("#hprev-calc").textContent="Converte a franquia mensal em horas/dia (ADM 10h ou 24h).";return;}
  $("#hprev-v").textContent=fmtN(horasPrevistas(U.horas),2)+" h/dia";
  reg.hidden=!temFlagRegime(U.horas);
  reg.textContent=rotuloRegime(U.horas);
  reg.className="pill "+classeRegime(U.horas);
  const dias=diasDoMes(U.horas);
  $("#hprev-calc").textContent=`Calculado: ${U.horas} h/mês ÷ ${dias} ${dias===DIAS_UTEIS?"dias úteis":"dias"}.`;
}
/* Contador de quantidade e prazo: unidade marcada, limite do prazo pela unidade (120 meses ou 365 dias),
   botões − e + no limite e a conversão de dias em meses que o cálculo usa (dias ÷ 30). */
function renderQtdPrazo(){
  $("#f-prazo").max=U.prazoUn==="dias"?3650:120;
  $$("#seg-prazo-un button").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.v===U.prazoUn)));
  $$(".ct-btn").forEach(b=>{
    const el=$("#"+b.dataset.alvo),v=b.dataset.alvo==="f-qtd"?U.qtd:U.prazo;
    b.setAttribute("aria-disabled",String(Number(b.dataset.passo)<0?v<=Number(el.min):v>=Number(el.max)));
  });
  const c=$("#prazo-conv");c.hidden=U.prazoUn!=="dias";
  if(!c.hidden){const m=U.prazo/30;c.textContent=`${U.prazo} ${U.prazo===1?"dia conta":"dias contam"} como ${m.toLocaleString("pt-BR",{maximumFractionDigits:2})} ${m>=2?"meses":"mês"} no contrato.`;}
}
function renderInclusosSim(){
  const host=$("#inclusos-lista");if(!host||!window.GCPremissas)return;
  const inc=U.premissas.inclusos||{};
  host.innerHTML=window.GCPremissas.INCLUSOS_PADRAO.map(o=>`<label class="check"><input type="checkbox" data-inc="${o.key}" ${inc[o.key]?"checked":""}> ${esc(o.label)}</label>`).join("");
}
function renderMargemCustomUI(r){
  $$("#seg-margem-modo button").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.mm===U.margemModo)));
  $("#mc-pct-wrap").hidden=U.margemModo!=="pct";
  $("#mc-val-wrap").hidden=U.margemModo!=="valor";
  const imp=$("#mc-impacto");
  if(!r||!r.ok||r.manual||U.margemModo==="padrao"){
    imp.hidden=true;imp.classList.remove("alerta");return;
  }
  const cmp=r.comparativo||{};
  const dA=cmp.deltaVsA_pp||0,dB=cmp.deltaVsB_pp||0;
  imp.hidden=false;
  imp.classList.toggle("alerta",r.pct<0);
  imp.innerHTML=`Margem real: <strong>${fmtPct(r.pct)}</strong> (${fmt(r.valorMargemReal)}/mês) · vs A: <b>${dA>=0?"+":""}${fmtN(dA,2)} p.p.</b> · vs B: <b>${dB>=0?"+":""}${fmtN(dB,2)} p.p.</b>`;
}
function updatePreview(){
  renderAux();renderHorasPrevistas();renderQtdPrazo();
  renderMdoAd();atualizarResumoMdo();renderInclusosSim();
  const man=isManual(U.equip);
  $("#manual-wrap").hidden=!man;
  $("#outro-wrap").hidden=!isOutro();
  const probe=man?null:recOf({tipo:U.tipo,uf:U.uf,horas:U.horas,margem:U.margem,equip:U.equip});
  const mdoOnly=!man&&probe&&probe.ve===undefined;
  ["f-fuel","f-mdo"].forEach(id=>{$("#"+id).disabled=man||mdoOnly;});
  const pv=$("#preview");pv.className="preview "+(man?"":(U.tipo==="SPOT"?"spot":"contrato"));
  const falta=faltaU(),r=falta?{ok:false}:priceItem(itemFromU());
  renderMargemCustomUI(r);
  const impTag=$("#pv-imp-tag");if(impTag)impTag.textContent=EXIBIR_LIQUIDO?"(Líquido)":"";
  const btn=$("#btn-add"),btnCancel=$("#btn-cancel-edit");
  btn.textContent=editingId?"Salvar alterações":"+ Adicionar ao orçamento";
  if(btnCancel)btnCancel.hidden=!editingId;
  $("#pv-aviso").classList.toggle("preco-invalido",!!r.invalido);
  const semNome=isOutro()&&!nomeOutro();
  if(!r.ok||semNome){
    ["pv-vh","pv-mes","pv-ctr"].forEach(i=>{$("#"+i).textContent="—";});
    $("#pv-mob-row").hidden=true;
    $("#pv-imp-row").hidden=true;
    $("#pv-liq-row").hidden=true;
    ["he-sab-vh","he-dom-vh","he-fer-vh"].forEach(i=>{const el=$("#"+i);if(el)el.textContent="—";});
    $("#pv-aviso").textContent=falta||(semNome?"Informe o nome do item.":man?"Informe o valor mensal por unidade.":PRECO_INVALIDO);
    btn.disabled=true;
  }else{
    const mesBruto=r.mensal+(r.heMes||0);
    const aliq=U.premissas&&typeof U.premissas.aliquotaImpostoPct==="number"?U.premissas.aliquotaImpostoPct:16.33;
    const impVal=mesBruto*(aliq/100);
    const mesLiq=mesBruto-impVal;
    $("#pv-vh").textContent=r.vh==null?"—":fmtImp(r.vh,U.premissas);
    $("#pv-mes").textContent=fmtImp(mesBruto,U.premissas);
    $("#pv-ctr").textContent=fmtImp(r.contrato,U.premissas);
    $("#pv-imp-row").hidden=false;
    $("#pv-imp-pct").textContent=fmtN(aliq,2);
    $("#pv-imp-val").textContent=fmt(impVal);
    $("#pv-liq-row").hidden=false;
    $("#pv-liq-lab").textContent=EXIBIR_LIQUIDO?"Bruto (c/ imp.)":"Líquido (s/ imp.)";
    $("#pv-liq-val").textContent=fmt(EXIBIR_LIQUIDO?mesBruto:mesLiq);
    $("#pv-mob-row").hidden=!(r.mobTotal>0);
    if(r.mobTotal>0)$("#pv-mob").textContent=fmtImp(r.mobTotal,U.premissas);
    if(r.heDetalhe){
      $("#he-sab-vh").textContent=fmtImp(r.heDetalhe.heSabVh,U.premissas)+"/h";
      $("#he-dom-vh").textContent=fmtImp(r.heDetalhe.heDomVh,U.premissas)+"/h";
      $("#he-fer-vh").textContent=fmtImp(r.heDetalhe.heFerVh,U.premissas)+"/h";
    }
    $("#pv-aviso").textContent="";
    btn.disabled=false;
  }
  const fx=$("#faixas");
  if(man){fx.innerHTML=`<p class="hint">Itens de suporte não têm faixas de horas.</p>`;return;}
  fx.innerHTML=`<table><thead><tr><th>Faixa</th><th class="r">R$/hora</th><th class="r">Mensal</th></tr></thead><tbody>`+DB.horas.map(h=>{
    const x=U.equip&&U.tipo&&U.margem?priceItem(itemFromU(),{horas:h}):{ok:false};   // sem escolha: "—"
    const valores=x.invalido?`<td class="r preco-invalido" colspan="2">${PRECO_INVALIDO}</td>`:`<td class="r">${x.ok?fmtImp(x.vh,U.premissas):"—"}</td><td class="r">${x.ok?fmtImp(x.mensal,U.premissas):"—"}</td>`;
    return `<tr${h===U.horas?' style="font-weight:700"':""}><td>${h} h/mês</td>${valores}</tr>`;
  }).join("")+"</tbody></table>";
}
function renderSimUI(){buildSimIfNeeded();renderSeg();renderMargens();renderChips();renderEquip();syncInputs();updatePreview();}
let simBuilt=false;function buildSimIfNeeded(){if(!simBuilt){buildSimStatic();simBuilt=true;}}

/* ============ Mão de obra adicional (Fase 3b) ============
   Os valores vêm sempre da combinação escolhida acima: tipo, estado, horas/mês e MARGEM
   (cada margem tem um valor próprio na planilha). Cada função tem pessoas e prazo próprios,
   escolhidos na janela #dlg-mdo; o prazo inicial de uma função é o prazo da bancada. */
const chaveU=()=>U.tipo+"|"+U.uf+"|"+U.horas+"|"+U.margem;
const funcoesMdo=()=>Object.keys((DB.mdo_adicional||{})[chaveU()]||{});
const novaSelMdo=()=>({qtd:0,prazo:U.prazo,prazoUn:U.prazoUn});
const prazoTxt=x=>`${x.prazo} ${x.prazo===1?(x.prazoUn==="dias"?"dia":"mês"):x.prazoUn}`;
const maxPrazo=un=>un==="dias"?3650:120;
function itemMdo(n,sel){
  return baseItem({equip:n,group:"",manual:false,tipo:U.tipo,uf:U.uf,horas:U.horas,margem:U.margem,comFuel:true,comMdo:true,qtd:sel.qtd,prazo:sel.prazo||U.prazo,prazoUn:sel.prazoUn||U.prazoUn,mdoAdicional:true});
}
function mdoSelecionados(){
  if(!U.mdoAd)return [];
  return funcoesMdo().filter(n=>U.mdoSel[n]&&U.mdoSel[n].qtd>0).map(n=>{const it=itemMdo(n,U.mdoSel[n]);return {it,r:priceItem(it)};}).filter(x=>x.r.ok);
}
/* Resumo na estação 3: uma linha por função escolhida (pessoas, prazo e valor mensal). */
function renderMdoAd(){
  $$("#seg-mdo-ad button").forEach(b=>b.setAttribute("aria-pressed",String((b.dataset.v==="sim")===U.mdoAd)));
  const box=$("#mdo-ad-resumo");box.hidden=!U.mdoAd;
  const ul=$("#mdo-ad-itens");
  if(!U.mdoAd){ul.innerHTML="";return;}
  const sel=mdoSelecionados();
  ul.innerHTML=sel.length?sel.map(({it,r})=>`<li data-nome="${esc(it.equip)}"><span class="nm">${esc(it.equip)}</span><span class="det">${esc(it.qtd)} ${it.qtd===1?"pessoa":"pessoas"}, ${esc(prazoTxt(it))}</span><span class="mes">${fmt(r.mensal)}/mês</span></li>`).join("")
    :`<li class="vazio">${funcoesMdo().length?"As funções escolhidas não têm valor nesta combinação. Edite a seleção.":"Sem mão de obra adicional para esta combinação."}</li>`;
}
function atualizarResumoMdo(){
  const sel=mdoSelecionados(),mes=sel.reduce((a,x)=>a+x.r.mensal,0),eq=faltaU()?{ok:false}:priceItem(itemFromU());
  $("#pv-mdo-row").hidden=!sel.length;$("#pv-tot-row").hidden=!sel.length;
  $("#pv-mdo").textContent=fmt(mes);$("#pv-tot").textContent=fmt(mes+(eq.ok?eq.mensal:0));
  $("#btn-add-mdo").hidden=!sel.length;
  const info=$("#btn-add-info");info.hidden=!sel.length;
  info.textContent=sel.length?`Inclui ${sel.length} ${sel.length===1?"função":"funções"} de mão de obra adicional.`:"";
}
function adicionarMdo(){
  const sel=mdoSelecionados();
  sel.forEach(({it})=>{quote.itens.push(it);});
  U.mdoAd=false;U.mdoSel={};
  return sel.length;
}

/* Janela de seleção: trabalha num rascunho; só "Confirmar" grava em U.mdoSel.
   "Cancelar" e Esc descartam o rascunho e mantêm a seleção anterior. */
const dlgMdo=$("#dlg-mdo");let rascMdo=null;
function abrirJanelaMdo(pre){
  rascMdo={};
  if(U.mdoAd)Object.entries(U.mdoSel).forEach(([n,s])=>{rascMdo[n]={...s};});
  if(pre)Object.entries(pre).forEach(([n,s])=>{rascMdo[n]={...(rascMdo[n]||novaSelMdo()),...s};});
  renderJanelaMdo();
  if(dlgMdo.showModal){if(!dlgMdo.open)dlgMdo.showModal();}else dlgMdo.setAttribute("open","");
  const alvo=$("#mdo-tab-corpo tr.on [data-campo=\"qtd\"]")||$("#mdo-tab-corpo [data-campo=\"qtd\"]");   // foco na primeira função escolhida
  if(alvo)alvo.focus();
}
const rascSel=n=>rascMdo[n]||(rascMdo[n]=novaSelMdo());
function renderJanelaMdo(){
  $("#mdo-ad-ref").textContent=comboU()?`Valores para ${U.tipo==="SPOT"?"Spot":"Contrato"}, ${U.uf}, ${U.horas} h/mês e margem ${U.margem}. Informe quantas pessoas e por quanto tempo em cada função.`
    :"Escolha o tipo de contratação, as horas/mês e a margem na bancada para ver as funções e os valores.";
  const nomes=funcoesMdo(),bloco=(DB.mdo_adicional||{})[chaveU()]||{};
  $("#mdo-vazio").hidden=!!nomes.length;$("#mdo-quadro").hidden=!nomes.length;
  $("#mdo-tab-corpo").innerHTML=nomes.map(n=>{
    const s=rascMdo[n]||novaSelMdo(),rec=bloco[n],un=s.prazoUn,nm=esc(n);
    return `<tr data-nome="${nm}"><th scope="row" class="nm">${nm}</th>`
      +`<td class="r vh" data-l="Valor/hora">${rec&&rec.vm!==undefined?fmt(rec.vm):"—"}</td>`
      +`<td class="r" data-l="Pessoas"><input type="number" inputmode="numeric" min="0" max="99" step="1" value="${s.qtd}" data-campo="qtd" aria-label="Pessoas: ${nm}"></td>`
      +`<td class="r" data-l="Prazo"><input type="number" inputmode="numeric" min="1" max="${maxPrazo(un)}" step="1" value="${s.prazo}" data-campo="prazo" aria-label="Prazo: ${nm}"></td>`
      +`<td data-l="Unidade"><div class="seg ct-un" role="group" aria-label="Unidade do prazo: ${nm}"><button type="button" data-campo="prazoUn" data-v="meses" aria-pressed="${un==="meses"}">meses</button><button type="button" data-campo="prazoUn" data-v="dias" aria-pressed="${un==="dias"}">dias</button></div></td>`
      +`<td class="r calc" data-l="Subtotal mensal"></td></tr>`;
  }).join("");
  atualizarJanelaMdo();
}
function atualizarJanelaMdo(){
  let tot=0,qtd=0;
  $$("#mdo-tab-corpo tr").forEach(tr=>{
    const n=tr.dataset.nome,s=rascMdo[n]||novaSelMdo(),r=s.qtd>0?priceItem(itemMdo(n,s)):null,on=!!(r&&r.ok);
    tr.classList.toggle("on",on);
    tr.querySelector(".calc").innerHTML=on?`${fmt(r.mensal)}<small>total do contrato ${fmt(r.contrato)}</small>`:"—";
    if(on){tot+=r.mensal;qtd++;}
  });
  $("#mdo-dlg-qtd").textContent=qtd?`${qtd} ${qtd===1?"função selecionada":"funções selecionadas"}`:"Nenhuma função selecionada";
  $("#mdo-dlg-tot").textContent=qtd?`${fmt(tot)}/mês`:"—";
}
function campoMdo(e,final){
  const el=e.target.closest("[data-campo]"),tr=e.target.closest("tr[data-nome]");if(!el||!tr||!rascMdo)return;
  const s=rascSel(tr.dataset.nome),c=el.dataset.campo;
  if(c==="qtd"){s.qtd=clamp(el.value,0,99,0,true);if(final)el.value=s.qtd;}
  else if(c==="prazo"){s.prazo=clamp(el.value,1,maxPrazo(s.prazoUn),1,true);if(final)el.value=s.prazo;}
  atualizarJanelaMdo();
}
/* Unidade do prazo na janela: seletor meses | dias (o mesmo da bancada); o prazo respeita o limite da unidade. */
$("#mdo-tab-corpo").addEventListener("click",e=>{
  const b=e.target.closest('button[data-campo="prazoUn"]'),tr=e.target.closest("tr[data-nome]");if(!b||!tr||!rascMdo)return;
  const s=rascSel(tr.dataset.nome);
  s.prazoUn=b.dataset.v==="dias"?"dias":"meses";
  tr.querySelectorAll('button[data-campo="prazoUn"]').forEach(x=>x.setAttribute("aria-pressed",String(x.dataset.v===s.prazoUn)));
  const ip=tr.querySelector('[data-campo="prazo"]');ip.max=maxPrazo(s.prazoUn);
  s.prazo=clamp(s.prazo,1,maxPrazo(s.prazoUn),1,true);ip.value=s.prazo;
  atualizarJanelaMdo();
});
$("#mdo-tab-corpo").addEventListener("input",e=>campoMdo(e,false));
$("#mdo-tab-corpo").addEventListener("change",e=>campoMdo(e,true));
$("#mdo-confirmar").addEventListener("click",()=>{
  const sel={};
  Object.entries(rascMdo||{}).forEach(([n,s])=>{if(s.qtd>0)sel[n]={qtd:s.qtd,prazo:s.prazo,prazoUn:s.prazoUn};});
  U.mdoSel=sel;U.mdoAd=Object.keys(sel).length>0;
  dlgMdo.close();
  const n=mdoSelecionados().length;
  if(n)toast(`${n} ${n===1?"função":"funções"} de mão de obra adicional ${n===1?"selecionada":"selecionadas"}.`);
});
$("#mdo-cancelar").addEventListener("click",()=>dlgMdo.close());
dlgMdo.addEventListener("close",()=>{rascMdo=null;renderMdoAd();atualizarResumoMdo();});
$("#seg-mdo-ad").addEventListener("click",async e=>{
  const b=e.target.closest("button");if(!b)return;
  if(b.dataset.v==="sim"){abrirJanelaMdo();return;}
  const nSel=Object.keys(U.mdoSel).length;
  if(U.mdoAd&&nSel&&!(await askConfirm(nSel===1?"Remover a função de mão de obra adicional selecionada?":`Remover as ${nSel} funções de mão de obra adicional selecionadas?`,nSel===1?"Remover função":"Remover funções")))return;
  U.mdoAd=false;U.mdoSel={};renderMdoAd();atualizarResumoMdo();
});
$("#btn-mdo-editar").addEventListener("click",()=>abrirJanelaMdo());
$("#btn-add-mdo").addEventListener("click",()=>{
  const n=adicionarMdo();if(!n)return;
  persist();renderQuote();
  limparBancada();
  toast(`${n} ${n===1?"função":"funções"} de mão de obra adicional ${n===1?"adicionada":"adicionadas"} ao orçamento.`,"success",acaoVerOrcamento());
});

/* Depois de incluir no orçamento (11/11): a bancada volta ao estado inicial (nada escolhido, mostrador sem preço).
   O foco vai para a lista de equipamentos, sem rolar a página, porque o botão "+ Adicionar" fica bloqueado. */
function limparBancada(){
  estadoInicialU();
  renderSimUI();
  const lista=$("#f-equip");if(lista&&lista.offsetParent)lista.focus({preventScroll:true});
}
/* Eventos do simulador */
$("#seg-tipo").addEventListener("click",e=>{const b=e.target.closest("button");if(!b)return;U.tipo=b.dataset.tipo;renderSeg();updatePreview();});
$("#f-margem").addEventListener("click",e=>{const b=e.target.closest("button");if(!b)return;U.margem=b.dataset.m;renderMargens();updatePreview();});
$("#sel-grupo").addEventListener("change",e=>{U.grupo=e.target.value;renderEquip();updatePreview();});
$("#eq-lista").addEventListener("click",e=>{
  const b=e.target.closest(".eq-opt[data-eq]");if(!b)return;
  U.equip=b.dataset.eq;$("#f-equip").value=U.equip;
  renderEquip();updatePreview();
});
$("#f-busca").addEventListener("input",e=>{U.busca=e.target.value;renderEquip();updatePreview();});
$("#f-equip").addEventListener("change",e=>{U.equip=e.target.value;updatePreview();});
$("#f-uf").addEventListener("change",e=>{U.uf=e.target.value;updatePreview();});
$("#f-horas").addEventListener("change",e=>{U.horas=Number(e.target.value);updatePreview();});
$("#f-fuel").addEventListener("change",e=>{U.comFuel=e.target.checked;updatePreview();});
$("#f-mdo").addEventListener("change",e=>{U.comMdo=e.target.checked;updatePreview();});
$("#f-aux-prop").addEventListener("change",e=>{U.auxProp=e.target.checked;});
$("#f-qtd").addEventListener("input",e=>{U.qtd=clamp(e.target.value,1,999,1,true);updatePreview();});
$("#f-prazo").addEventListener("input",e=>{U.prazo=clamp(e.target.value,1,U.prazoUn==="dias"?3650:120,1,true);updatePreview();});
$("#seg-prazo-un").addEventListener("click",e=>{
  const b=e.target.closest("button");if(!b||b.dataset.v===U.prazoUn)return;
  U.prazoUn=b.dataset.v;U.prazo=clamp(U.prazo,1,U.prazoUn==="dias"?3650:120,1,true);
  syncInputs();updatePreview();
});
// Margem Personalizada
$("#seg-margem-modo").addEventListener("click",e=>{
  const b=e.target.closest("button");if(!b)return;
  U.margemModo=b.dataset.mm;
  if(U.margemModo==="pct"&&!$("#f-margem-pct").value)$("#f-margem-pct").value=U.margemCustomPct||15;
  updatePreview();
});
$("#f-margem-pct").addEventListener("input",e=>{U.margemCustomPct=clamp(e.target.value,-50,90,15,false);updatePreview();});
$("#f-valor-neg").addEventListener("input",e=>{U.valorNegociadoUnit=clamp(e.target.value,0,1e7,0,false);updatePreview();});
$("#f-valor-neg-tipo").addEventListener("change",e=>{U.valorNegociadoTipo=e.target.value;updatePreview();});
// Mob / Desmob e Horas Extras
$("#f-mob-val").addEventListener("input",e=>{U.premissas.mobValor=clamp(e.target.value,0,1e7,0,false);updatePreview();});
$("#f-desmob-val").addEventListener("input",e=>{U.premissas.desmobValor=clamp(e.target.value,0,1e7,0,false);updatePreview();});
$("#f-mob-isentar").addEventListener("change",e=>{U.premissas.mobIsentar=e.target.checked;updatePreview();});
$("#f-desmob-isentar").addEventListener("change",e=>{U.premissas.desmobIsentar=e.target.checked;updatePreview();});
[["f-he-sab-pct","heSabPct",300],["f-he-dom-pct","heDomPct",300],["f-he-fer-pct","heFerPct",300]].forEach(([id,k,mx])=>{
  $("#"+id).addEventListener("input",e=>{U.premissas[k]=clamp(e.target.value,0,mx,0,false);updatePreview();});
});
[["f-he-sab-h","heSabHoras"],["f-he-dom-h","heDomHoras"],["f-he-fer-h","heFerHoras"]].forEach(([id,k])=>{
  $("#"+id).addEventListener("input",e=>{U.premissas[k]=clamp(e.target.value,0,720,0,true);updatePreview();});
});
$("#inclusos-lista").addEventListener("change",e=>{
  const k=e.target.dataset.inc;if(!k)return;
  U.premissas.inclusos[k]=e.target.checked;
});
/* Ao sair do campo, mostra o valor que vale (o digitado fora do limite é ajustado). */
$("#f-qtd").addEventListener("change",e=>{e.target.value=U.qtd;});
$("#f-prazo").addEventListener("change",e=>{e.target.value=U.prazo;});
/* − e +: mudam o campo e disparam o mesmo evento da digitação. Segurar o botão repete o passo;
   pelo teclado (Enter ou Espaço) é um passo por vez. */
function passoCt(b){
  if(b.getAttribute("aria-disabled")==="true")return false;
  const el=$("#"+b.dataset.alvo),mn=Number(el.min),mx=Number(el.max);
  const v=clamp(Number(el.value)+Number(b.dataset.passo),mn,mx,mn,true);
  if(String(v)===el.value)return false;
  el.value=v;el.dispatchEvent(new Event("input",{bubbles:true}));
  return true;
}
let ctRep=null;const ctParar=()=>{clearTimeout(ctRep);clearInterval(ctRep);ctRep=null;};
$$(".ct-btn").forEach(b=>{
  b.addEventListener("pointerdown",e=>{
    if(e.button!==0)return;
    e.preventDefault();ctParar();passoCt(b);
    ctRep=setTimeout(()=>{ctRep=setInterval(()=>{if(!passoCt(b))ctParar();},70);},420);
  });
  ["pointerup","pointerleave","pointercancel"].forEach(t=>b.addEventListener(t,ctParar));
  b.addEventListener("click",e=>{if(e.detail===0)passoCt(b);});
});
$("#f-manual").addEventListener("input",e=>{U.manualPreco=clamp(e.target.value,0,10000000,0,false);updatePreview();});
$("#f-manual-nome").addEventListener("input",e=>{U.manualNome=e.target.value;updatePreview();});
$("#btn-add").addEventListener("click",()=>{
  const it=itemFromU(),r=priceItem(it);
  if(isOutro()&&!nomeOutro()){toast("Informe o nome do item.","error");$("#f-manual-nome").focus();return;}
  if(!r.ok){toast(it.manual?"Informe o valor mensal por unidade.":PRECO_INVALIDO,"error");return;}
  const eraEdicao=editingId;
  if(eraEdicao){
    const idx=quote.itens.findIndex(x=>x.id===eraEdicao);
    if(idx>=0){
      it.id=eraEdicao;
      it.exemplo=false;
      quote.itens[idx]=it;
    }else{
      quote.itens.push(it);
    }
  }else{
    quote.itens.push(it);
  }
  if(window.GCOffline&&(it.margemModo!=="padrao"||(r.comparativo&&Math.abs(r.comparativo.deltaReaisVsTabela)>0.01))){
    window.GCOffline.registrarAuditoria({
      usuario:nomeConta()||(PERFIL.master?"Controladoria":"Executivo"),
      equipamento:it.equip,
      campo:it.margemModo==="valor"?"Valor negociado":it.margemModo==="pct"?"Margem livre (%)":"Premissas customizadas",
      valor_anterior:`Tabela ${it.margem} (${fmtPct(r.pctTabela)})`,
      valor_novo:`${fmtPct(r.pct)} · ${fmt(r.mensal)}/mês`,
      impacto_margem_pp:r.comparativo?Number(r.comparativo.deltaVsA_pp.toFixed(2)):0,
      impacto_reais:r.comparativo?Number(r.comparativo.deltaReaisVsTabela.toFixed(2)):0
    });
  }
  const n=eraEdicao?0:adicionarMdo();
  persist();renderQuote();
  limparBancada();
  toast(eraEdicao?`Item atualizado: ${it.equip}.`:(n?"Adicionados ao orçamento: ":"Adicionado ao orçamento: ")+it.equip+(n?` e ${n} ${n===1?"função":"funções"} de mão de obra adicional`:"")+".","success",acaoVerOrcamento());
});
$("#btn-cancel-edit").addEventListener("click",()=>{limparBancada();toast("Edição cancelada.","info");});
function editarItem(id){
  const it=quote.itens.find(x=>x.id===id);if(!it)return;
  editingId=it.id;
  if(it.manual){
    U.grupo=SUPORTE_GRUPO;U.busca="";
    if(SUPORTE_LISTA.includes(it.equip)){U.equip=it.equip;U.manualNome="";}
    else{U.equip=SUPORTE_OUTRO;U.manualNome=it.equip;}
  }else{
    U.grupo="Todos";U.busca="";U.equip=it.equip;
  }
  U.tipo=it.tipo;U.uf=it.uf;U.horas=it.horas;U.margem=it.margem;
  U.margemModo=it.margemModo||"padrao";
  U.margemCustomPct=it.margemCustomPct!=null?it.margemCustomPct:15;
  U.valorNegociadoUnit=it.valorNegociadoUnit||0;
  U.valorNegociadoTipo=it.valorNegociadoTipo||"vh";
  U.comFuel=it.comFuel;U.comMdo=it.comMdo;U.auxProp=!!it.auxProp;
  U.qtd=it.qtd;U.prazo=it.prazo;U.prazoUn=it.prazoUn||"meses";
  U.manualPreco=it.manualPreco||0;
  U.premissas=JSON.parse(JSON.stringify(it.premissas||(window.GCPremissas?window.GCPremissas.defaultPremissas():{})));
  U.mdoAd=false;U.mdoSel={};
  renderSimUI();
  const filt=$("#p-sim .filtros");if(filt)filt.scrollIntoView({behavior:"smooth",block:"start"});
  toast(`Editando: ${it.equip}. Ajuste os parâmetros e clique em "Salvar alterações".`,"info");
}

/* ============ Orçamento ============ */
let scenOpen=false;
/* Linha abaixo do nome do item: uma etiqueta de tipo (mão de obra adicional, preço manual ou Contrato/Spot),
   a etiqueta de regime (horas previstas do cliente) só nos itens de 10h (ADM padrão) ou 24h e as demais condições em texto corrido. */
function pillsFor(it,r){
  const p=[],cond=[];
  const tipo=it.tipo==="SPOT"?"Spot":"Contrato";
  if(it.manual)p.push(`<span class="pill neutral">Preço manual</span>`);
  else{
    if(isMdo(it.equip)){p.push(`<span class="pill mdo">Mão de obra adicional</span>`);cond.push(tipo);}
    else p.push(`<span class="pill ${it.tipo==="SPOT"?"spot":"contrato"}">${tipo}</span>`);
    if(temFlagRegime(it.horas))p.push(`<span class="pill ${classeRegime(it.horas)}">${rotuloRegime(it.horas)}</span>`);
    cond.push(`${esc(it.uf)}, ${esc(it.horas)} h/mês`);
    if(it.margemModo==="valor")cond.push(`negociado (margem real ${fmtPct(r.pct)})`);
    else if(it.margemModo==="pct")cond.push(`margem livre (${fmtPct(r.pct)})`);
    else cond.push(`margem ${esc(it.margem)} (${fmtPct(DB.margens[it.margem])})`);
    const hasEq=r.rec&&r.rec.ve!==undefined;
    if(!it.comFuel&&hasEq)cond.push("sem combustível");
    if(!it.comMdo&&hasEq)cond.push("sem mão de obra");
    if(r.mobTotal>0)cond.push(`Mob/Desmob ${fmtImp(r.mobTotal,it.premissas)}`);
    else if(it.premissas&&(it.premissas.mobIsentar||it.premissas.desmobIsentar))cond.push("Mob/Desmob isenta");
    if(r.heMes>0)cond.push(`HE ${fmtImp(r.heMes,it.premissas)}/mês`);
    if(it.auxProp)cond.push("Valores auxiliares na proposta");
  }
  if(cond.length)p.push(`<span class="item-cond">${cond.join(", ")}</span>`);
  if(it.exemplo)p.push(`<span class="item-ex">exemplo</span>`);
  return p.join("");
}
const qtdItens=n=>`${n} ${n===1?"item":"itens"}`;
function renderContagem(){
  $("#q-count").innerHTML=`<span>${qtdItens(quote.itens.length)}</span>`+(quote.cliente?`<span class="cli">${esc(quote.cliente)}</span>`:"");
}
const SVG_EDIT=`<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>`;
const SVG_DUP=`<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`;
const SVG_DEL=`<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>`;
function renderKpiStrip(){
  const strip=$("#kpi-strip");if(!strip)return;
  const t=totals(quote),n=quote.itens.length;
  const mes=EXIBIR_LIQUIDO?t.mesLiq:t.mes,ctr=EXIBIR_LIQUIDO?t.ctrLiq:t.ctr;
  const mg=PERFIL.master?margemGlobal(quote.itens.filter(ehEquipamento)):null;
  strip.innerHTML=`
    <div class="stat"><span class="stat-k">Itens no Orçamento</span><strong class="stat-v">${n} ${n===1?"item":"itens"}</strong><span class="stat-sub">${esc(quote.cliente||"Sem cliente")}</span></div>
    <div class="stat"><span class="stat-k">Mensal (${EXIBIR_LIQUIDO?"Líquido":"Bruto"})</span><strong class="stat-v good">${fmt(mes)}</strong><span class="stat-sub">${EXIBIR_LIQUIDO?"Bruto: "+fmt(t.mes):"Líquido: "+fmt(t.mesLiq)}</span></div>
    <div class="stat"><span class="stat-k">Total do Contrato</span><strong class="stat-v accent">${fmt(ctr)}</strong><span class="stat-sub">${t.mob>0?"Inclui Mob/Desmob "+fmt(t.mob):"Soma dos prazos"}</span></div>
    <div class="stat"><span class="stat-k">Impostos Estimados</span><strong class="stat-v">${fmt(t.impMes)}</strong><span class="stat-sub">${EXIBIR_LIQUIDO?"Descontados na exibição":"Embutidos no bruto"}</span></div>
    ${PERFIL.master?`<div class="stat"><span class="stat-k">Margem Global</span><strong class="stat-v">${mg?fmtPct(mg.pct):"—"}</strong><span class="stat-sub">${mg?fmt(mg.soma)+"/mês":"Equipamentos"}</span></div>`
      :`<div class="stat"><span class="stat-k">Modelo de Proposta</span><strong class="stat-v">${esc((quote.modelo||"MENSAL"))}</strong><span class="stat-sub">${esc(quote.crm?"Bitrix24 #"+quote.crm:"Sem card vinculado")}</span></div>`}`;
}
function renderQuote(){
  renderContagem();renderKpiStrip();
  const body=$("#q-body");
  if(!quote.itens.length){
    body.innerHTML=`<div class="empty"><strong>Nenhum item no orçamento</strong><p>Escolha um equipamento em “Montar item” e clique em “+ Adicionar ao orçamento”.</p></div>`;
  }else{
    const t=totals(quote);
    const rows=quote.itens.map(it=>{
      const r=priceItem(it);
      const cls=it.manual?"manual":(it.tipo==="SPOT"?"spot":"contrato");
      let h=`<tr class="item ${cls}" data-id="${esc(it.id)}"><td class="first" data-l="Item"><div class="item-name"><span class="swatch" style="background:${corItem(it)}" aria-hidden="true"></span>${esc(it.equip)}</div><div class="item-sub">${r.ok?pillsFor(it,r):`<span class="pill danger">${r.invalido?PRECO_INVALIDO:"Sem preço na base atual"}</span>`}</div></td>`;
      h+=`<td class="r" data-l="Qtd"><input class="qty" type="number" min="1" max="999" step="1" value="${esc(it.qtd)}" data-qty="${esc(it.id)}" aria-label="Quantidade de ${esc(it.equip)}"></td>`;
      h+=`<td class="r" data-l="Valor/hora">${r.ok&&r.vh!=null?fmtImp(r.vh,it.premissas):"—"}</td><td class="r" data-l="Mensal por unidade">${r.ok?fmtImp(r.unit,it.premissas):"—"}</td><td class="r" data-l="Subtotal mensal">${r.ok?fmtImp(r.mensal+(r.heMes||0),it.premissas):"—"}</td><td class="r" data-l="Total do contrato (${prazoTxt(it)})">${r.ok?fmtImp(r.contrato,it.premissas):"—"}</td>`;
      h+=`<td class="r actions-cell" data-l=""><button type="button" class="icon-btn" data-edit="${esc(it.id)}" title="Editar" aria-label="Editar ${esc(it.equip)}">${SVG_EDIT}</button><button type="button" class="icon-btn" data-dup="${esc(it.id)}" title="Duplicar" aria-label="Duplicar ${esc(it.equip)}">${SVG_DUP}</button><button type="button" class="icon-btn del" data-del="${esc(it.id)}" title="Remover" aria-label="Remover ${esc(it.equip)}">${SVG_DEL}</button></td></tr>`;
      return h;
    }).join("");
    const totMesExibido=EXIBIR_LIQUIDO?t.mesLiq:t.mes;
    const totCtrExibido=EXIBIR_LIQUIDO?t.ctrLiq:t.ctr;
    body.innerHTML=`<div class="table-wrap"><table class="cards-m"><thead><tr><th>Item</th><th class="r">Qtd</th><th class="r">Valor/hora</th><th class="r">Mensal por unidade</th><th class="r">Subtotal mensal</th><th class="r">Total do contrato</th><th></th></tr></thead><tbody>${rows}</tbody><tfoot><tr class="total"><td colspan="4" class="sp">Total mensal do orçamento${EXIBIR_LIQUIDO?" (Líquido)":" (Bruto)"}</td><td class="r big">${fmt(totMesExibido)}</td><td class="sp"></td><td class="sp"></td></tr><tr class="total contract"><td colspan="4" class="sp">Total do contrato (somando os prazos de cada item${t.mob>0?", inclui Mob/Desmob":""})</td><td class="sp"></td><td class="r">${fmt(totCtrExibido)}</td><td class="sp"></td></tr><tr><td colspan="4" class="sp" style="font-size:12.5px;color:var(--text-dim)">Impostos estimados no mensal: <strong>${fmt(t.impMes)}</strong> · ${EXIBIR_LIQUIDO?`Bruto: <strong>${fmt(t.mes)}</strong>`:`Líquido s/ impostos: <strong>${fmt(t.mesLiq)}</strong>`}</td><td colspan="3" class="sp"></td></tr></tfoot></table></div>`;
  }
  renderScen();renderMargensOrcamento();
}
$("#q-body").addEventListener("click",e=>{
  const ed=e.target.closest("[data-edit]"),del=e.target.closest("[data-del]"),dup=e.target.closest("[data-dup]");
  if(ed){editarItem(ed.dataset.edit);return;}
  if(del){if(editingId===del.dataset.del)limparBancada();quote.itens=quote.itens.filter(i=>i.id!==del.dataset.del);persist();renderQuote();return;}
  if(dup){const it=quote.itens.find(i=>i.id===dup.dataset.dup);if(it){quote.itens.splice(quote.itens.indexOf(it)+1,0,Object.assign({},it,{id:uid(),exemplo:false}));persist();renderQuote();}return;}
});
$("#q-body").addEventListener("change",e=>{
  const q=e.target.closest("[data-qty]");if(!q)return;
  const it=quote.itens.find(i=>i.id===q.dataset.qty);if(!it)return;
  it.qtd=clamp(q.value,1,999,1,true);persist();renderQuote();
});
$("#btn-clear").addEventListener("click",async()=>{
  if(!quote.itens.length)return;
  const n=quote.itens.length;
  if(await askConfirm(n===1?"Limpar o item deste orçamento? Não é possível desfazer.":`Limpar os ${n} itens deste orçamento? Não é possível desfazer.`,"Limpar itens")){quote.itens=[];persist();renderQuote();}
});
/* Um orçamento por vez (03/11): o novo substitui o atual. Pede confirmação quando o atual tem itens ou dados preenchidos. */
$("#btn-new").addEventListener("click",async()=>{
  const n=quote.itens.length,temDados=n>0||["cliente","crm","obs"].some(k=>String(quote[k]||"").trim());
  if(temDados&&!(await askConfirm(`Começar um novo orçamento? O orçamento atual (${qtdItens(n)}) será apagado. Não é possível desfazer.`,"Novo orçamento")))return;
  const q=newQuote();S.quotes=[q];quote=q;S.currentId=q.id;limparNomeOutro();persist();renderAll();toast("Novo orçamento criado.","success");
});
$("#btn-scen").addEventListener("click",()=>{scenOpen=!scenOpen;$("#btn-scen").setAttribute("aria-expanded",String(scenOpen));$("#q-scen").hidden=!scenOpen;renderScen();});

function renderScen(){
  const box=$("#q-scen");box.hidden=!scenOpen;if(!scenOpen)return;
  if(!quote.itens.length){box.innerHTML=`<p class="hint">Adicione itens para comparar as margens.</p>`;return;}
  const cur=totals(quote);
  box.innerHTML=`<h4 style="margin:0;font-size:16px">Comparar margens</h4><p class="hint">Recalcula todos os itens da tabela padrão com a margem indicada. Os itens de suporte (preço manual) não mudam.</p><div class="scen-grid">`+Object.keys(DB.margens).map(l=>{
    let mes=0,ctr=0;
    quote.itens.forEach(it=>{
      const r=it.manual?priceItem(it):priceItem(it,{margem:l});
      if(!r.ok)return;mes+=r.mensal;ctr+=r.contrato;
    });
    const on=quote.itens.filter(i=>!i.manual).every(i=>i.margem===l);
    const diff=mes-cur.mes,semDif=fmt(Math.abs(diff))===fmt(0);   // compara pelo valor exibido, sem alterar os valores
    return `<div class="scen-card${on?" on":""}"><strong>Margem ${esc(l)}</strong> <span class="pct">${fmtPct(DB.margens[l])}</span>${on?` <span class="pill good">Atual</span>`:""}<div class="t">${fmt(mes)}<small> /mês</small></div><div class="hint" style="margin:0">total do contrato ${fmt(ctr)}</div><div class="hint" style="margin:4px 0 0">${semDif?"Igual ao atual":fmt(Math.abs(diff))+(diff>0?" a mais":" a menos")}</div></div>`;
  }).join("")+"</div>";
}
/* Margens do orçamento (03/11): no lugar da lista de orçamentos salvos, que saiu do simulador. Uso interno do
   simulador, para o executivo de vendas e a Controladoria; só por equipamento (ver margemItem e margemGlobal).
   Comparativo: em cada coluna, a margem global se só aquele equipamento estivesse com a margem da coluna (com o preço
   dessa margem na planilha); os demais equipamentos ficam como estão. */
const fmtPct2=p=>fmtN(p,2)+"%";
function renderMargensOrcamento(){
  const box=$("#q-margens"),letras=Object.keys(DB.margens);
  const equips=quote.itens.filter(ehEquipamento),itens=equips.filter(it=>priceItem(it).ok),invalidos=equips.length-itens.length;
  // Layout de 04/11: painel próprio, com o cabeçalho do Orçamento (título, linha de apoio e o selo à direita)
  let h=`<div class="q-head mg-cab"><div><h3 id="mg-titulo">Margens do orçamento</h3><div class="count">Só por equipamento: a mão de obra adicional e os itens de suporte não entram.</div></div><span class="restrito" id="mg-restrito">Uso interno, não vai para a proposta</span></div>`;
  if(!itens.length){box.innerHTML=h+`<div class="mg-rodape"><p class="hint" id="mg-vazio">Adicione equipamentos ao orçamento para ver as margens.</p></div>`;return;}
  const g=margemGlobal(itens);
  // comparativo (ajuste da crítica, 03/11): em destaque, a diferença em pontos percentuais para a margem global atual;
  // embaixo, a margem global com a troca. O sinal (+/−) vai no texto, a cor só reforça.
  const global=x=>{
    if(!x)return `<span class="hint">${PRECO_INVALIDO}</span>`;
    const dif=x.pct-g.pct,igual=fmtN(Math.abs(dif))===fmtN(0);
    const rot=igual?"Igual":(dif>0?"+":"−")+fmtN(Math.abs(dif))+" p.p.";
    return `<span class="mg-cmp"><span class="mg-dif ${igual?"igual":dif>0?"mais":"menos"}">${rot}</span><span class="mg-abs">${fmt(x.soma)} <span class="pct">(${fmtPct2(x.pct)})</span></span></span>`;
  };
  // Mesma tabela do Orçamento (de borda a borda; no celular, cartões). Sem "Subtotal mensal": o valor está no
  // Orçamento, logo acima, e a linha do mesmo item acende ao passar o mouse. Cabeçalho numa linha só.
  h+=`<div class="table-wrap"><table class="cards-m mg-tab"><thead><tr><th>Equipamento</th><th class="r">Margem</th><th class="r">Valor da margem</th>${letras.map(l=>`<th class="r" data-margem="${esc(l)}">Com ${esc(l)} (${fmtPct(DB.margens[l])})</th>`).join("")}</tr></thead><tbody>`;
  h+=itens.map(it=>{
    const m=margemItem(it);
    return `<tr class="item ${it.tipo==="SPOT"?"spot":"contrato"}" data-id="${esc(it.id)}"><td class="first" data-l="Equipamento"><div class="item-name"><span class="swatch" style="background:${corItem(it)}" aria-hidden="true"></span>${esc(it.equip)}</div><div class="item-sub sub">${it.tipo==="SPOT"?"Spot":"Contrato"}, ${esc(it.horas)} h/mês, ${esc(it.qtd)} ${it.qtd===1?"unidade":"unidades"}</div></td><td class="r" data-l="Margem">${esc(it.margem)} (${fmtPct(m.pct)})</td><td class="r" data-l="Valor da margem">${fmt(m.valor)}</td>`+
      letras.map(l=>{
        const rot=`data-margem="${esc(l)}" data-l="Margem global com ${esc(l)} (${fmtPct(DB.margens[l])})"`;
        return l===it.margem?`<td class="r atual" ${rot}><span class="pill good">Atual</span></td>`:`<td class="r" ${rot}>${global(margemGlobal(itens,{id:it.id,margem:l}))}</td>`;
      }).join("")+`</tr>`;
  }).join("");
  // Margem global: a soma da coluna "Valor da margem", na faixa de total da tabela, embaixo dessa coluna
  h+=`</tbody><tfoot><tr class="total contract mg-total" id="mg-global"><td class="sp" colspan="2">Margem global</td><td class="r mg-val"><strong>${fmt(g.soma)}</strong> <span class="pct">(${fmtPct2(g.pct)})</span></td><td class="sp" colspan="${letras.length}"></td></tr></tfoot></table></div>`;
  h+=`<div class="mg-rodape"><p class="hint mg-colunas">Nas colunas “Com A, B…”: a margem global se só aquele equipamento estiver com essa margem.</p>`;
  if(invalidos)h+=`<p class="hint" id="mg-invalidos">${invalidos===1?"1 equipamento com preço inválido não entra":invalidos+" equipamentos com preço inválido não entram"} na conta.</p>`;
  h+=`<details class="mg-como"><summary>Como calculamos</summary><p class="hint">Em R$, a soma dos valores de margem dos equipamentos. Em %, essa soma dividida pela soma dos subtotais mensais.</p></details></div>`;
  box.innerHTML=h;
}
/* Mesmo equipamento nas duas tabelas (03/11): passar o mouse ou o foco numa linha realça a outra, para separar
   linhas iguais (ex.: duas Empilhadeiras 3t com a mesma margem) */
function realcarPar(id){
  document.querySelectorAll("#painel-orc tr.par,#q-margens tr.par").forEach(tr=>tr.classList.remove("par"));
  if(id)document.querySelectorAll(`#q-body tr.item[data-id="${CSS.escape(id)}"],#q-margens tr[data-id="${CSS.escape(id)}"]`).forEach(tr=>tr.classList.add("par"));
}
// Orçamento e Margens são painéis separados desde 04/11: o realce vale nos dois
["#painel-orc","#q-margens"].forEach(sel=>{
  ["mouseover","focusin"].forEach(ev=>$(sel).addEventListener(ev,e=>{const tr=e.target.closest("tr[data-id]");realcarPar(tr&&tr.dataset.id);}));
  $(sel).addEventListener("mouseleave",()=>realcarPar(null));
});

/* ============ Tabela padrão ============ */
let stdBuilt=false;
function renderStd(){
  if(!stdBuilt){
    $("#s-tipo").innerHTML=DB.tipos.map(t=>`<option value="${t}">${t==="CONTRATO"?"Contrato":"Spot"}</option>`).join("");
    $("#s-uf").innerHTML=DB.ufs.map(u=>`<option value="${esc(u)}">${esc(UF_NOME[u]||u)}</option>`).join("");
    stdBuilt=true;
  }
  const keepM=$("#s-margem").value;
  $("#s-margem").innerHTML=Object.keys(DB.margens).map(l=>`<option value="${l}">${l} (${fmtPct(DB.margens[l])})</option>`).join("");
  if(keepM&&DB.margens[keepM]!==undefined)$("#s-margem").value=keepM;
  const tipo=$("#s-tipo").value,uf=$("#s-uf").value,m=$("#s-margem").value,q=norm($("#s-busca").value.trim());
  const tb=$("#std-table");tb.className="std t-"+tipo.toLowerCase();
  let h=`<thead><tr><th>Equipamento</th>${DB.horas.map(x=>`<th class="r">${x} h</th>`).join("")}</tr></thead><tbody>`;
  Object.keys(DB.grupos).forEach(g=>{
    const list=DB.grupos[g].filter(n=>!q||norm(n).includes(q));if(!list.length)return;
    h+=`<tr class="grp"><td colspan="${DB.horas.length+1}"><span class="grp-nome"><span class="swatch" style="background:${corGrupo(g)}"></span>${esc(g)}</span></td></tr>`;
    list.forEach(n=>{
      h+=`<tr><td class="eq">${esc(n)}</td>`+DB.horas.map(hh=>{
        const b=DB.registros[tipo+"|"+uf+"|"+hh+"|"+m],rec=b&&b[n];
        return rec&&rec.vt!==undefined?`<td class="r cell"><button type="button" data-eq="${esc(n)}" data-h="${hh}" title="Levar ao Simulador">${fmt(rec.vt)}</button></td>`:`<td class="r preco-invalido">${PRECO_INVALIDO}</td>`;
      }).join("")+"</tr>";
    });
  });
  const nomesMdo=[];
  DB.horas.forEach(hh=>Object.keys((DB.mdo_adicional||{})[tipo+"|"+uf+"|"+hh+"|"+m]||{}).forEach(n=>{if(!nomesMdo.includes(n))nomesMdo.push(n);}));
  const listaMdo=nomesMdo.filter(n=>!q||norm(n).includes(q));
  if(listaMdo.length){
    h+=`<tr class="grp"><td colspan="${DB.horas.length+1}"><span class="swatch" style="background:${COR_MDO}"></span>${esc((DB.titulos&&DB.titulos.mdo_adicional)||"Mão de obra adicional")}</td></tr>`;
    listaMdo.forEach(n=>{
      h+=`<tr><td class="eq">${esc(n)}</td>`+DB.horas.map(hh=>{
        const b=(DB.mdo_adicional||{})[tipo+"|"+uf+"|"+hh+"|"+m],rec=b&&b[n];
        return rec&&rec.vt!==undefined?`<td class="r cell"><button type="button" data-mdo-fn="${esc(n)}" data-h="${hh}" title="Levar ao Simulador como mão de obra adicional">${fmt(rec.vt)}</button></td>`:`<td class="r preco-invalido">${PRECO_INVALIDO}</td>`;
      }).join("")+"</tr>";
    });
  }
  tb.innerHTML=h+"</tbody>";
}
["s-tipo","s-uf","s-margem"].forEach(id=>$("#"+id).addEventListener("change",renderStd));
$("#s-busca").addEventListener("input",renderStd);
$("#std-table").addEventListener("click",e=>{
  const f=e.target.closest("button[data-mdo-fn]");
  if(f){
    U.tipo=$("#s-tipo").value;U.uf=$("#s-uf").value;U.margem=$("#s-margem").value;U.horas=Number(f.dataset.h);
    const fn=f.dataset.mdoFn,atual=U.mdoAd&&U.mdoSel[fn];
    tab="sim";renderAll();
    abrirJanelaMdo({[fn]:{qtd:Math.max(1,(atual&&atual.qtd)||0)}});return;
  }
  const b=e.target.closest("button[data-eq]");if(!b)return;
  U.tipo=$("#s-tipo").value;U.uf=$("#s-uf").value;U.margem=$("#s-margem").value;U.horas=Number(b.dataset.h);U.equip=b.dataset.eq;U.grupo="Todos";U.busca="";
  tab="sim";renderAll();toast("Aberto no Simulador: "+U.equip+".");
});

/* ============ Proposta ============ */
function condText(it,r){
  if(it.manual)return `Preço mensal por unidade, prazo de ${prazoTxt(it)}`;
  const rec=r.rec||{},hasEq=rec.ve!==undefined,p=[`${it.horas} h/mês`];
  if(hasEq)p.push(it.comFuel?"com combustível":"sem combustível");
  if(hasEq)p.push(it.comMdo?"com mão de obra":"sem mão de obra");
  if(temFlagRegime(it.horas))p.push(regimeCliente(it.horas));
  p.push(`prazo de ${prazoTxt(it)}`);
  return p.join(", ");
}
/* Subtotais da proposta (mensal e contrato), somando o total da proposta.
   Equipamento: Vr Equip. × horas × qtd. Mão de obra do equipamento: o restante do mensal do item.
   Mão de obra adicional e itens de apoio (preço manual): o mensal inteiro do item. */
function subtotais(q){
  const s={eq:[0,0],mdo:[0,0],mdoAd:[0,0],apoio:[0,0],he:[0,0],mob:[0,0]};
  q.itens.forEach(it=>{
    const r=priceItem(it);if(!r.ok)return;
    const f=window.GCPremissas?window.GCPremissas.aplicarImposto(1,it.premissas,EXIBIR_LIQUIDO):1;
    const meses=prazoMeses(it),soma=(k,mensal)=>{s[k][0]+=mensal*f;s[k][1]+=mensal*meses*f;};
    if(it.manual)soma("apoio",r.mensal);
    else if(it.mdoAdicional||!r.hasEq)soma("mdoAd",r.mensal);
    else{
      const eq=Math.min(r.mensal,r.eq*it.horas*it.qtd);
      soma("eq",eq);soma("mdo",Math.max(0,r.mensal-eq));
    }
    if(r.heMes>0)soma("he",r.heMes);
    if(r.mobTotal>0)s.mob[1]+=r.mobTotal*f;
  });
  return s;
}
/* Conteúdo da proposta reunido uma vez só (03/11): a folha na tela (sheetHTML) e o PDF (pdfProposta)
   desenham o mesmo conteúdo, então os dois nunca divergem.
   Etiquetas de cada item: "Vr Equip." e "Vr MDO" com os valores da planilha usados no item
   (sem combustível → "Vr Equip. SEM Combustível"; sem mão de obra → 0,00). Item de suporte não tem etiquetas.
   Subtotais (mensal e contrato), somando o total da proposta: ver subtotais().
   Ajustes da crítica do PDF (03/11): "Total do contrato" de cada item e subtotais só das categorias que existem
   na proposta (equipamento, mão de obra, mão de obra adicional e itens de suporte). */
function conteudoProposta(q){
  const t=totals(q),val=Date.now()+(q.validade||VALIDADE_PADRAO_DIAS)*864e5,itens=[];
  const tem={eq:false,mdo:false,mdoAd:false,apoio:false};
  const modelo=window.GCModelosProposta?window.GCModelosProposta.getModelo(q.modelo):{id:"MENSAL",tituloPdf:"Proposta comercial"};
  const ocultar=!!q.ocultarDetalhes;
  q.itens.forEach(it=>{
    const r=priceItem(it);if(!r.ok)return;
    if(it.manual)tem.apoio=true;
    else if(it.mdoAdicional||!r.hasEq)tem.mdoAd=true;
    else{tem.eq=true;if(it.comMdo)tem.mdo=true;}
    let esp;
    const extras=[];
    if(r.mobTotal>0&&!ocultar)extras.push(`Mob/Desmob ${fmtImp(r.mobTotal,it.premissas)}`);
    else if(it.premissas&&(it.premissas.mobIsentar||it.premissas.desmobIsentar))extras.push("Mob/Desmob isenta");
    if(r.heMes>0&&!ocultar)extras.push(`HE estimada ${fmtImp(r.heMes,it.premissas)}/mês`);
    if(it.premissas&&it.premissas.inclusos&&window.GCPremissas){
      const incTxt=window.GCPremissas.INCLUSOS_PADRAO.filter(o=>it.premissas.inclusos[o.key]).map(o=>o.label).join(", ");
      if(incTxt)extras.push("Incluso: "+incTxt);
    }
    if(!it.manual&&r.rec){
      const c=[`Franquia de ${it.horas} h/mês`];
      if(r.rec.ve!==undefined)c.push(it.comFuel?"com combustível":"sem combustível",it.comMdo?"com mão de obra":"sem mão de obra");
      if(temFlagRegime(it.horas))c.push(regimeCliente(it.horas));
      esp=`${c.join(", ")}, prazo de ${prazoTxt(it)}.`+(extras.length?" "+extras.join("; ")+".":"");
    }
    else esp=`Item de suporte com preço mensal por unidade, prazo de ${prazoTxt(it)}.`+(extras.length?" "+extras.join("; ")+".":"");
    const valores=(ocultar||it.manual)?[]:(r.hasEq?[["Vr Equip.",r.eq]]:[]).concat([["Vr MDO",r.mdo]]);
    const aux=(!ocultar&&it.auxProp&&!it.manual&&r.rec)?AUX_MDO.filter(([,c])=>r.rec[c]!==undefined).map(([l,c])=>[l,r.rec[c]]):[];
    const fator=window.GCPremissas?window.GCPremissas.aplicarImposto(1,it.premissas,EXIBIR_LIQUIDO):1;
    itens.push({n:itens.length+1,nome:it.equip,tipo:it.manual?"":(it.tipo==="SPOT"?"Spot":"Contrato"),spot:it.tipo==="SPOT",
      valores,qtd:it.qtd,vh:r.vh!=null?r.vh*fator:null,unit:r.unit*fator,mensal:(r.mensal+(r.heMes||0))*fator,ctr:r.contrato*fator,esp,aux});
  });
  const s=subtotais(q);
  const temHe=s.he[0]>0,temMob=s.mob[1]>0;
  const linhas=[["eq","Equipamento"],["mdo","Mão de obra"],["mdoAd","Mão de obra adicional"],["apoio","Itens de suporte"],["he","Horas extras estimadas"],["mob","Mobilização / Desmobilização"]]
    .filter(([k])=>k==="he"?temHe:k==="mob"?temMob:tem[k]);
  const totMes=EXIBIR_LIQUIDO?t.mesLiq:t.mes;
  const totCtr=EXIBIR_LIQUIDO?t.ctrLiq:t.ctr;
  return {emitida:dFmt(Date.now()),crm:limparCrm(q.crm),cliente:(q.cliente||"").trim(),validaAte:dFmt(val),
    exec:(q.exec||"").trim(),email:(q.email||"").trim(),escopo:q.obs||"",termos:q.termos||"",itens,
    modeloTitulo:modelo.tituloPdf,modeloNome:modelo.nome,ocultarDetalhes:ocultar,
    regimeFiscal:EXIBIR_LIQUIDO?"Valores líquidos (sem impostos)":"Valores brutos (com impostos)",
    subtotais:ocultar?[]:linhas.map(([k,l])=>[l,s[k][0],s[k][1]]),total:{mes:totMes,ctr:totCtr},
    temEtiquetas:itens.some(i=>i.valores.length)};
}
const AUX_TITULO="Valores auxiliares de mão de obra (R$/h)";
const ACEITE=["Nome","Cargo","Data","Assinatura"];   // campos do aceite do cliente, em duas colunas
const ACEITE_TEXTO="De acordo com os itens, valores e condições desta proposta.";
const NOTA_ETIQUETAS="Vr Equip. (equipamento) + Vr MDO (mão\u00a0de\u00a0obra) = Valor/hora, em R$/h.";   // espaço fixo: "(mão de obra)" não se divide

/* Medidas da folha da proposta, em pt (a folha na tela usa as mesmas × 4/3, em px).
   Escala de texto: 17 (título), 10,5 (seções e total), 9 (texto e tabelas) e 8 (texto de apoio: datas, cabeçalhos
   de tabela, Contrato/Spot, etiquetas, notas, aceite e rodapé). */
const FOLHA={larg:595.28-2*42,pad:4,ar:6,gap:22,par:400};   // ar: respiro à esquerda de cada coluna de valores
/* Largura dos números com as medidas da Inter do PDF (milésimos do tamanho da letra; "d" = qualquer algarismo).
   As colunas de valores têm a largura do maior valor, e o quadro dos subtotais fica exatamente embaixo de
   "Subtotal mensal" e "Total do contrato". */
const INTER_NUM={normal:{R:644,$:642," ":281," ":281,".":288,",":288,"—":1000,d:648},
  semi:{R:652,$:650," ":252," ":252,".":319,",":319,"—":1000,d:647}};
const largNum=(s,pt,semi)=>{const m=INTER_NUM[semi?"semi":"normal"];return Array.from(String(s)).reduce((a,ch)=>a+(m[ch]??m.d),0)/1000*pt;};
function colunasProposta(c){
  const larg=(vals,min,ar)=>Math.ceil(Math.max(min,...vals)+2*FOLHA.pad+1+(ar??FOLHA.ar));
  const corpo=v=>largNum(fmt(v),9),total=v=>largNum(fmt(v),10.5,true);
  // mínimos: largura dos cabeçalhos a 8 pt ("Mensal por unidade" quebra em duas linhas)
  const w={n:20,qtd:larg(c.itens.map(i=>largNum(i.qtd,9)),17,0),vh:larg(c.itens.map(i=>i.vh!=null?corpo(i.vh):0),42),
    unit:larg(c.itens.map(i=>corpo(i.unit)),44),
    mensal:larg(c.itens.map(i=>corpo(i.mensal)).concat(c.subtotais.map(s=>corpo(s[1])),[total(c.total.mes)]),48),
    ctr:larg(c.itens.map(i=>corpo(i.ctr)).concat(c.subtotais.map(s=>corpo(s[2])),[total(c.total.ctr)]),48)};
  w.desc=FOLHA.larg-w.n-w.qtd-w.vh-w.unit-w.mensal-w.ctr;
  w.rot=Math.max(w.vh+w.unit,128);   // rótulos dos subtotais: a partir da coluna Valor/hora (ou antes, se faltar espaço)
  w.meta=w.desc+w.qtd+w.vh-2*FOLHA.pad;   // linha de Contrato/Spot e etiquetas: passa embaixo de Qtd e Valor/hora
  return w;
}
const px=pt=>(pt*4/3).toFixed(1)+"px";
function subtotaisHTML(c,w){
  return `<table class="subt" style="width:${px(w.rot+w.mensal+w.ctr)}"><colgroup><col><col style="width:${px(w.mensal)}"><col style="width:${px(w.ctr)}"></colgroup>`
    +`<thead><tr><th></th><th class="r">Total mensal</th><th class="r">Total do contrato</th></tr></thead><tbody>`
    +c.subtotais.map(([l,m,ct])=>`<tr><td>${l}</td><td class="r">${fmt(m)}</td><td class="r">${fmt(ct)}</td></tr>`).join("")
    +`<tr class="total"><td>Total da proposta</td><td class="r">${fmt(c.total.mes)}</td><td class="r">${fmt(c.total.ctr)}</td></tr></tbody></table>`;
}
function sheetHTML(q){
  const c=conteudoProposta(q),w=colunasProposta(c);
  const vtags=l=>l.map(([r,v])=>`<span class="vtag">${esc(r)}<b>${fmtN(v,2)}</b></span>`).join("");
  const rows=c.itens.map(i=>`<tr><td>${i.n}</td><td><strong>${esc(i.nome)}</strong>`
    +(i.tipo||i.valores.length?`<div class="vtags" style="width:${px(w.meta)}">${i.tipo?`<span class="tipo ${i.spot?"s":"c"}">${i.tipo}</span>`:""}${vtags(i.valores)}</div>`:"")
    +`</td><td class="r">${i.qtd}</td><td class="r">${i.vh!=null?fmt(i.vh):"—"}</td><td class="r">${fmt(i.unit)}</td><td class="r">${fmt(i.mensal)}</td><td class="r">${fmt(i.ctr)}</td></tr>`).join("");
  const annex=c.itens.map(i=>`<tr><td>${i.n}</td><td><strong>${esc(i.nome)}</strong></td><td>${esc(i.esp)}`
    +(i.aux.length?`<div class="aux-l">${AUX_TITULO}</div><div class="vtags">${vtags(i.aux)}</div>`:"")+`</td></tr>`).join("");
  const cols=[w.n,null,w.qtd,w.vh,w.unit,w.mensal,w.ctr].map(v=>v?`<col style="width:${px(v)}">`:"<col>").join("");
  return `<div class="sheet" id="sheet">
    <div class="sh"><img class="sl" src="${LOGO_NAVY}" alt="Grupo Cordeiro"><div class="ttl"><b>${esc(c.modeloTitulo||"Proposta comercial")}</b><span class="emitida">Emitida em ${c.emitida} · ${esc(c.regimeFiscal)}</span>${c.crm?`<span class="crm">Referência Bitrix24: ${esc(c.crm)}</span>`:""}</div></div>
    <h4>Dados da proposta</h4>
    <div class="kv dados"><div><span>Cliente</span><strong>${esc(c.cliente||"—")}</strong></div><div><span>Executivo de vendas</span>${esc(c.exec||"—")}${c.email?`<em class="email">${emailQuebravel(c.email)}</em>`:""}</div><div><span>Válida até</span>${c.validaAte}</div></div>
    ${c.escopo?`<h4>Escopo e observações</h4><p class="terms">${esc(c.escopo)}</p>`:""}
    <h4>Itens da proposta</h4>
    <table class="itens"><colgroup>${cols}</colgroup><thead><tr><th>#</th><th>Item</th><th class="r">Qtd</th><th class="r">Valor/hora</th><th class="r">Mensal por unidade</th><th class="r">Subtotal mensal</th><th class="r">Total do contrato</th></tr></thead><tbody>${rows||'<tr><td colspan="7">Nenhum item.</td></tr>'}</tbody></table>
    <div class="fecho">${c.temEtiquetas?`<p class="nota">${NOTA_ETIQUETAS}</p>`:""}${subtotaisHTML(c,w)}</div>
    <h4>Condições comerciais</h4><p class="terms">${esc(c.termos)}</p>
    <h4>Aceite do cliente</h4>
    <p class="terms aceite-txt">${ACEITE_TEXTO}</p>
    <div class="aceite">${ACEITE.map(l=>`<div><i></i><span>${l}</span></div>`).join("")}</div>
    <h4>Anexo: especificação dos itens</h4>
    <table class="anexo"><colgroup><col style="width:${px(w.n)}"><col style="width:${px(118)}"><col></colgroup><thead><tr><th>#</th><th>Item</th><th>Especificação</th></tr></thead><tbody>${annex||'<tr><td colspan="3">—</td></tr>'}</tbody></table>
    <p class="fim">Proposta comercial${c.cliente?" para "+esc(c.cliente):""}</p>
    <div class="foot"><p><strong>${EMPRESA.nome}</strong><span>${EMPRESA.telefone}</span></p>${EMPRESA.enderecos.map(e=>`<p><strong>${esc(e.rotulo)}</strong>${e.linhas.map(l=>`<span>${esc(l)}</span>`).join("")}</p>`).join("")}</div>
  </div>`;
}

/* ============ PDF da proposta (03/11) ============
   Texto real desenhado pelo jsPDF, com as tabelas da extensão jspdf-autotable, em A4 com margens de 15 mm.
   O texto pode ser selecionado e pesquisado. A quebra de página acontece só entre linhas das tabelas, o cabeçalho
   da tabela se repete na página seguinte (com o título da seção e "(continuação)"), os subtotais e o aceite nunca
   se dividem, e toda página leva os dados da empresa e "Página X de N".
   Ordem: Dados, Escopo, Itens e subtotais, Condições comerciais, Aceite do cliente e, por último, o Anexo.
   Medidas em pt; a folha na tela usa as mesmas × 4/3 (px). */
const PDF_COR={marinho:[31,50,93],tinta:[23,32,58],cinza:[79,90,117],linha:[217,222,234],suave:[242,244,249],branco:[255,255,255],
  amarelo:[245,196,0],contrato:[[227,237,249],[47,98,163]],spot:[[253,239,217],[158,85,9]]};
/* A Inter do PDF é recortada: um caractere que ela não tem perde o acento (ex.: ǵ → g) ou vira "?",
   em vez de sair como um quadrado vazio. */
function textoPdf(s){
  const tem=c=>FONTE_PDF.faixas.some(([a,b])=>c>=a&&c<=b);
  return Array.from(String(s==null?"":s).replace(/\r\n?/g,"\n").replace(/\t/g," ").normalize("NFC")).map(ch=>{
    const c=ch.codePointAt(0);if(c===10||tem(c))return ch;
    const base=ch.normalize("NFD").replace(/[̀-ͯ]/g,"");
    return base&&Array.from(base).every(x=>tem(x.codePointAt(0)))?base:"?";
  }).join("");
}
function pdfProposta(q){
  const c=conteudoProposta(q),w=colunasProposta(c),T=textoPdf,{jsPDF}=window.jspdf;
  const doc=new jsPDF({unit:"pt",format:"a4",compress:true});
  doc.addFileToVFS("Inter-400.ttf",FONTE_PDF.normal);doc.addFont("Inter-400.ttf","Inter","normal");
  doc.addFileToVFS("Inter-600.ttf",FONTE_PDF.semi);doc.addFont("Inter-600.ttf","Inter","bold");
  doc.setLineHeightFactor(1.35);
  const W=doc.internal.pageSize.getWidth(),H=doc.internal.pageSize.getHeight();
  const M=42,LARG=W-2*M,TOPO=42,FIM=H-82,P=FOLHA.pad,GAP=FOLHA.gap;   // FIM: limite do conteúdo; abaixo dele fica o rodapé (3 linhas desde 04/11)
  const cor=k=>PDF_COR[k];
  const fonte=(peso,tam,k)=>{doc.setFont("Inter",peso);doc.setFontSize(tam);doc.setTextColor(...cor(k||"tinta"));};
  const linha=(k,l)=>{doc.setDrawColor(...cor(k));doc.setLineWidth(l);};
  let y=TOPO;
  const caber=h=>{if(y+h>FIM){doc.addPage();y=TOPO;}};
  const titulo=(t,yy)=>{fonte("bold",10.5,"marinho");doc.text(T(t),M,yy+10.5);};
  const secao=(t,junto)=>{caber(20+(junto||0));titulo(t,y);y+=20;};
  const paragrafo=(texto,largura)=>{
    fonte("normal",9,"tinta");
    doc.splitTextToSize(T(texto),largura||FOLHA.par).forEach(l=>{caber(12.15);doc.text(l,M,y+9);y+=12.15;});
  };
  // Título com texto: até 6 linhas, os dois ficam juntos na mesma página; mais que isso, o título leva 2 linhas junto
  const secaoTexto=(t,texto)=>{
    fonte("normal",9,"tinta");const n=doc.splitTextToSize(T(texto),FOLHA.par).length;
    secao(t,(n<=6?n:2)*12.15);paragrafo(texto);
  };
  // Pares "rótulo valor" em linha, quebrando na largura dada (etiquetas e valores auxiliares). Devolve o nº de linhas.
  const fluxo=(pares,x0,larg,y0,desenhar,inicio)=>{
    let x=x0+(inicio||0),yy=y0,n=1;
    pares.forEach(([r,v])=>{
      fonte("normal",8,"cinza");const wr=doc.getTextWidth(r)+3;fonte("bold",8,"tinta");const wv=doc.getTextWidth(v);
      if(x>x0&&x+wr+wv>x0+larg){x=x0;yy+=11;n++;}
      if(desenhar){fonte("normal",8,"cinza");doc.text(r,x,yy);fonte("bold",8,"tinta");doc.text(v,x+wr,yy);}
      x+=wr+wv+10;
    });
    return n;
  };
  const tabela={theme:"plain",margin:{top:TOPO,bottom:H-FIM,left:M,right:M},showHead:"everyPage",rowPageBreak:"avoid",
    styles:{font:"Inter",fontStyle:"normal",fontSize:9,textColor:cor("tinta"),cellPadding:{top:6,bottom:6,left:P,right:P},
      lineColor:cor("linha"),lineWidth:{bottom:.6},valign:"top",overflow:"linebreak"},
    headStyles:{fontStyle:"bold",fontSize:8,textColor:cor("cinza"),fillColor:cor("suave"),valign:"bottom"}};
  // Página seguinte de uma tabela: o título da seção com "(continuação)" acima do cabeçalho repetido
  const continuacao=t=>{const p0=doc.getCurrentPageInfo().pageNumber;
    return {margin:Object.assign({},tabela.margin,{top:TOPO+20}),
      didDrawPage:()=>{if(doc.getCurrentPageInfo().pageNumber>p0)titulo(t+" (continuação)",TOPO);}};};

  // Cabeçalho: logo (mesma imagem e proporção da folha), título, emissão e CRM
  const img=doc.getImageProperties(LOGO_NAVY),lh=40,lw=lh*img.width/img.height;
  doc.addImage(LOGO_NAVY,"PNG",M,y,lw,lh);
  fonte("bold",14,"marinho");doc.text(T(c.modeloTitulo||"Proposta comercial"),W-M,y+15,{align:"right"});
  fonte("normal",8,"cinza");doc.text(T("Emitida em "+c.emitida+" · "+c.regimeFiscal),W-M,y+29,{align:"right"});
  if(c.crm)doc.text(T("Referência Bitrix24: "+c.crm),W-M,y+40,{align:"right"});
  y+=lh+12;linha("marinho",2);doc.line(M,y,W-M,y);y+=21;

  // Dados da proposta (04/11): três blocos lado a lado, quem recebe, quem atende e até quando vale, com o rótulo em
  // cima do valor. O e-mail fica embaixo do nome do executivo, com a largura inteira da coluna; se não couber,
  // quebra antes do "@" (nunca no meio de uma palavra) e nunca passa da margem.
  secao("Dados da proposta");
  const blocos=[{rot:"Cliente",larg:.31,linhas:[[c.cliente||"—","bold"]]},
    {rot:"Executivo de vendas",larg:.48,linhas:[[c.exec||"—","normal"]],email:c.email},
    {rot:"Válida até",larg:.21,linhas:[[c.validaAte,"normal"]]}];
  let xb=M,alt=0;
  blocos.forEach((b,i)=>{
    const lb=LARG*b.larg-(i<blocos.length-1?14:0);let yy=y;
    fonte("normal",8,"cinza");doc.text(T(b.rot),xb,yy+8);yy+=13;
    b.linhas.forEach(([v,peso])=>{fonte(peso,9,"tinta");const ls=doc.splitTextToSize(T(v),lb);doc.text(ls,xb,yy+9);yy+=ls.length*12.15;});
    if(b.email){
      fonte("normal",9,"tinta");const ls=quebraEmailPdf(T(b.email),lb,t=>doc.getTextWidth(t),t=>doc.splitTextToSize(t,lb));
      doc.text(ls,xb,yy+9);
      if(EMAIL_OK.test(b.email))doc.link(xb,yy+1,Math.max(...ls.map(l=>doc.getTextWidth(l))),ls.length*12.15,{url:"mailto:"+b.email});
      yy+=ls.length*12.15;
    }
    alt=Math.max(alt,yy-y);xb+=LARG*b.larg;
  });
  y+=alt+3;
  if(c.escopo){y+=GAP-3;secaoTexto("Escopo e observações",c.escopo);}

  // Itens da proposta: colunas de valores com a largura do maior valor
  y+=GAP;secao("Itens da proposta",48);
  const pares=c.itens.map(i=>i.valores.map(([r,v])=>[r,fmtN(v,2)]));
  fonte("bold",8,"tinta");
  const selo=c.itens.map(i=>i.tipo?doc.getTextWidth(i.tipo)+10:0);
  const metaLinhas=c.itens.map((i,k)=>i.tipo||i.valores.length?fluxo(pares[k],0,w.meta,0,false,selo[k]?selo[k]+8:0):0);
  doc.autoTable(Object.assign({},tabela,continuacao("Itens da proposta"),{startY:y,
    columnStyles:{0:{cellWidth:w.n},1:{cellWidth:w.desc},2:{cellWidth:w.qtd,halign:"right"},3:{cellWidth:w.vh,halign:"right"},
      4:{cellWidth:w.unit,halign:"right"},5:{cellWidth:w.mensal,halign:"right"},6:{cellWidth:w.ctr,halign:"right"}},
    head:[["#","Item","Qtd","Valor/hora","Mensal por unidade","Subtotal mensal","Total do contrato"]],
    body:c.itens.length?c.itens.map(i=>[i.n,T(i.nome),i.qtd,i.vh!=null?T(fmt(i.vh)):"—",T(fmt(i.unit)),T(fmt(i.mensal)),T(fmt(i.ctr))])
      :[[{content:"Nenhum item.",colSpan:7}]],
    didParseCell:d=>{
      if(d.section==="head"&&d.column.index>=2)d.cell.styles.halign="right";
      if(d.section==="body"&&d.column.index===1&&c.itens.length){
        d.cell.styles.fontStyle="bold";
        const n=metaLinhas[d.row.index];   // espaço da linha de Contrato/Spot e etiquetas
        if(n)d.cell.styles.cellPadding={top:6,bottom:6+4+11*n,left:P,right:P};
      }
    },
    didDrawCell:d=>{
      if(d.section!=="body"||d.column.index!==1||!c.itens.length||!metaLinhas[d.row.index])return;
      const k=d.row.index,i=c.itens[k],x0=d.cell.x+P,yb=d.cell.y+d.cell.height-6-11*metaLinhas[k]+7.5;
      if(i.tipo){   // Contrato em azul e Spot em laranja, como no painel
        const [fundo,texto]=PDF_COR[i.spot?"spot":"contrato"];
        doc.setFillColor(...fundo);doc.roundedRect(x0,yb-8.4,selo[k],11.5,5.75,5.75,"F");
        fonte("bold",8,"tinta");doc.setTextColor(...texto);doc.text(i.tipo,x0+5,yb);
      }
      fluxo(pares[k],x0,w.meta,yb,true,selo[k]?selo[k]+8:0);
    }}));
  y=doc.lastAutoTable.finalY;

  // Subtotais e total, exatamente embaixo de "Subtotal mensal" e "Total do contrato", com a nota das etiquetas
  // à esquerda. O quadro inteiro fica na mesma página; o total é a faixa azul com filete amarelo.
  const sw=w.rot+w.mensal+w.ctr,sx=M+LARG-sw;
  fonte("normal",8,"cinza");const nota=c.temEtiquetas?doc.splitTextToSize(T(NOTA_ETIQUETAS),Math.min(sx-M-16,220)):[];
  y+=14;caber(26+c.subtotais.length*24+38);
  if(nota.length){fonte("normal",8,"cinza");doc.text(nota,M,y+16);}
  doc.autoTable(Object.assign({},tabela,{startY:y,pageBreak:"avoid",tableWidth:sw,margin:{top:TOPO,bottom:H-FIM,left:sx,right:M},
    styles:Object.assign({},tabela.styles,{cellPadding:{top:6,bottom:6,left:P,right:P}}),
    columnStyles:{0:{cellWidth:w.rot,cellPadding:{top:6,bottom:6,left:8,right:P}},1:{cellWidth:w.mensal,halign:"right"},2:{cellWidth:w.ctr,halign:"right"}},
    head:[["","Total mensal","Total do contrato"]],
    body:c.subtotais.map(([l,m,ct])=>[T(l),T(fmt(m)),T(fmt(ct))]).concat([["Total da proposta",T(fmt(c.total.mes)),T(fmt(c.total.ctr))]]),
    didParseCell:d=>{
      if(d.section==="head"&&d.column.index>0)d.cell.styles.halign="right";
      if(d.section==="body"&&d.row.index===c.subtotais.length)Object.assign(d.cell.styles,{fillColor:cor("marinho"),textColor:cor("branco"),
        fontStyle:"bold",fontSize:10.5,lineWidth:0,cellPadding:{top:11,bottom:10,left:d.column.index?P:8,right:P}});
    },
    didDrawCell:d=>{
      if(d.section==="body"&&d.row.index===c.subtotais.length){linha("amarelo",2.5);doc.line(d.cell.x,d.cell.y+1.25,d.cell.x+d.cell.width,d.cell.y+1.25);}
    }}));
  y=doc.lastAutoTable.finalY;

  // Condições comerciais
  y+=GAP;secaoTexto("Condições comerciais",c.termos);

  // Aceite do cliente: título, frase, quatro campos, sempre juntos (antes do Anexo, junto do total e das condições)
  fonte("normal",9,"tinta");const frase=doc.splitTextToSize(T(ACEITE_TEXTO),FOLHA.par);
  y+=GAP;caber(20+frase.length*12.15+8+2*36);secao("Aceite do cliente");paragrafo(ACEITE_TEXTO);y+=8;
  const cw=(LARG-24)/2;
  for(let i=0;i<ACEITE.length;i+=2){
    [ACEITE[i],ACEITE[i+1]].forEach((r,j)=>{
      const x=M+j*(cw+24);linha("cinza",.6);doc.line(x,y+18,x+cw,y+18);fonte("normal",8,"cinza");doc.text(r,x,y+29);
    });
    y+=36;
  }

  // Anexo: especificação de cada item (e os valores auxiliares de mão de obra, quando marcados)
  y+=GAP;secao("Anexo: especificação dos itens",44);
  const larguraEsp=LARG-w.n-118-2*P;
  const auxPares=c.itens.map(i=>i.aux.map(([r,v])=>[T(r),fmtN(v,2)]));
  const auxLinhas=auxPares.map(p=>p.length?fluxo(p,0,larguraEsp,0,false):0);
  doc.autoTable(Object.assign({},tabela,continuacao("Anexo: especificação dos itens"),{startY:y,
    columnStyles:{0:{cellWidth:w.n},1:{cellWidth:118,fontStyle:"bold"}},
    head:[["#","Item","Especificação"]],
    body:c.itens.length?c.itens.map(i=>[i.n,T(i.nome),T(i.esp)]):[[{content:"—",colSpan:3}]],
    didParseCell:d=>{
      const n=c.itens.length?auxLinhas[d.row.index]:0;
      if(d.section==="body"&&d.column.index===2&&n)d.cell.styles.cellPadding={top:6,bottom:6+15+11*n,left:P,right:P};
    },
    didDrawCell:d=>{
      const n=c.itens.length?auxLinhas[d.row.index]:0;
      if(d.section!=="body"||d.column.index!==2||!n)return;
      const y0=d.cell.y+d.cell.height-6-11*n-4;
      fonte("normal",8,"cinza");doc.text(T(AUX_TITULO),d.cell.x+P,y0);
      fluxo(auxPares[d.row.index],d.cell.x+P,d.cell.width-2*P,y0+12,true);
    }}));
  y=doc.lastAutoTable.finalY;

  // Fecho: "Proposta para …" só no fim
  // (o espaço entre o fim do conteúdo e o filete do rodapé pode ser usado, para ele nunca ir sozinho para outra página)
  fonte("normal",8,"cinza");const fim=doc.splitTextToSize(T("Proposta comercial"+(c.cliente?" para "+c.cliente:"")),LARG);
  const altFim=fim.length*11,folga=12;
  if(y+10+altFim>FIM+folga){doc.addPage();y=TOPO;}
  const yFim=Math.min(y+18,FIM+folga-altFim);fonte("normal",8,"cinza");doc.text(fim,W-M,yFim+8,{align:"right"});

  // Rodapé de todas as páginas (04/11): papel timbrado em colunas, cada uma com o rótulo em azul-marinho em cima:
  // empresa e telefone (com link), Matriz e Complexo Logístico; "Página X de N" à direita. O filete azul-marinho fino
  // fecha a página como o filete do cabeçalho a abre.
  const total=doc.getNumberOfPages(),tel="tel:"+EMPRESA.telefone.replace(/[^\d+]/g,"");
  const colunas=[{rotulo:EMPRESA.nome,linhas:[EMPRESA.telefone],tel:true}].concat(EMPRESA.enderecos);
  for(let p=1;p<=total;p++){
    doc.setPage(p);const yf=H-62;linha("marinho",.75);doc.line(M,yf,W-M,yf);
    let x=M;
    colunas.forEach(col=>{
      fonte("bold",8,"marinho");doc.text(T(col.rotulo),x,yf+13);let larg=doc.getTextWidth(T(col.rotulo));
      fonte("normal",8,"cinza");
      col.linhas.forEach((l,i)=>{doc.text(T(l),x,yf+23+i*10);larg=Math.max(larg,doc.getTextWidth(T(l)));});
      if(col.tel)doc.link(x,yf+15,doc.getTextWidth(T(col.linhas[0])),10,{url:tel});
      x+=larg+24;
    });
    fonte("normal",8,"cinza");doc.text(`Página ${p} de ${total}`,W-M,yf+13,{align:"right"});
  }
  doc.setProperties({title:T("Proposta comercial"+(c.cliente?" para "+c.cliente:"")),subject:c.crm?T("Referência "+c.crm):"",
    author:EMPRESA.nome,creator:"Orçamentos de Locação"});
  doc.setLanguage("pt-BR");
  doc.viewerPreferences({DisplayDocTitle:true});   // o leitor de PDF mostra o título, não o nome do arquivo
  return doc;
}
function propBlock(){
  const r=[];
  if(!quote.itens.length)r.push("Adicione itens ao orçamento.");
  if(quote.itens.some(it=>priceItem(it).invalido))r.push("Remova os itens com preço inválido do orçamento.");
  if(!quote.cliente.trim())r.push("Informe o cliente.");
  if(!limparCrm(quote.crm))r.push("Informe o número do card no CRM.");
  const email=String(quote.email||"").trim();
  if(!email)r.push("Informe o e-mail do executivo.");
  else if(!EMAIL_OK.test(email))r.push("Informe um e-mail válido do executivo.");
  return r;
}
function updatePropBlock(){
  const r=propBlock();
  $("#p-block").innerHTML=r.length?`<div class="blocked" role="status"><strong>Para gerar a proposta:</strong><ul style="margin:6px 0 0;padding-left:18px">${r.map(x=>`<li>${esc(x)}</li>`).join("")}</ul></div>`:"";
  $("#btn-pdf").disabled=r.length>0;$("#btn-copy").disabled=r.length>0;
}
function renderSheet(){$("#sheet-host").innerHTML=sheetHTML(quote);}
const PROP_FIELDS=[["p-cliente","cliente"],["p-crm","crm"],["p-exec","exec"],["p-email","email"],["p-obs","obs"],["p-termos","termos"]];
function buildModelosSelect(){
  const sel=$("#p-modelo");if(!sel||sel.options.length||!window.GCModelosProposta)return;
  sel.innerHTML=window.GCModelosProposta.listarModelos().map(m=>`<option value="${esc(m.id)}">${esc(m.nome)}</option>`).join("");
}
function renderProposal(){
  buildModelosSelect();
  PROP_FIELDS.forEach(([id,k])=>{const el=$("#"+id);if(document.activeElement!==el)el.value=quote[k]||"";});
  const v=$("#p-validade");if(document.activeElement!==v)v.value=quote.validade;
  const mod=$("#p-modelo");if(mod)mod.value=quote.modelo||"MENSAL";
  const oc=$("#p-ocultar-detalhes");if(oc)oc.checked=!!quote.ocultarDetalhes;
  renderSheet();updatePropBlock();
}
$("#p-modelo").addEventListener("change",e=>{quote.modelo=e.target.value;persist();renderSheet();});
$("#btn-aplicar-modelo").addEventListener("click",()=>{
  if(!window.GCModelosProposta)return;
  const m=window.GCModelosProposta.getModelo(quote.modelo);
  quote.termos=m.condicoesPadrao;
  $("#p-termos").value=quote.termos;
  persist();renderSheet();
  toast("Cláusulas do "+m.nome+" aplicadas.","success");
});
$("#p-ocultar-detalhes").addEventListener("change",e=>{quote.ocultarDetalhes=e.target.checked;persist();renderSheet();});
$("#btn-buscar-crm").addEventListener("click",async()=>{
  const id=limparCrm($("#p-crm").value);
  if(!id){toast("Informe o nº do card no Bitrix24.","error");$("#p-crm").focus();return;}
  const btn=$("#btn-buscar-crm");btn.disabled=true;btn.textContent="Buscando…";
  try{
    const r=await fetch("/api/orcamentos-bitrix?id="+encodeURIComponent(id),{cache:"no-store"});
    const d=await r.json();
    if(!r.ok||!d.ok)throw new Error(d.error||"Não foi possível consultar o Bitrix24.");
    if(d.cliente)quote.cliente=d.cliente;
    if(d.exec)quote.exec=d.exec;
    if(d.email)quote.email=d.email;
    persist();renderProposal();renderContagem();
    toast(`Card #${id} importado do Bitrix24.`,"success");
  }catch(e){
    toast(e.message||"Configure BITRIX_WEBHOOK_URL no .env e rode pelo serve.py.","error");
  }finally{btn.disabled=false;btn.textContent="Buscar card";}
});
PROP_FIELDS.forEach(([id,k])=>$("#"+id).addEventListener("input",e=>{
  if(k==="crm"){const v=limparCrm(e.target.value);if(v!==e.target.value)e.target.value=v;}
  quote[k]=e.target.value;persist();renderSheet();updatePropBlock();renderContagem();}));
$("#p-validade").addEventListener("input",e=>{quote.validade=clamp(e.target.value,1,90,VALIDADE_PADRAO_DIAS,true);persist();renderSheet();});
$("#btn-copy").addEventListener("click",async()=>{
  const t=totals(quote),num=(quote.cliente||"").trim(),crm=limparCrm(quote.crm);
  const totMes=EXIBIR_LIQUIDO?t.mesLiq:t.mes,totCtr=EXIBIR_LIQUIDO?t.ctrLiq:t.ctr;
  const regTxt=EXIBIR_LIQUIDO?"Valores líquidos (s/ impostos)":"Valores brutos (c/ impostos)";
  const lines=[`Proposta${num?" para "+num:""}${crm?", Bitrix24 #"+crm:""} (${regTxt})`,""]
    .concat(quote.itens.map(it=>{const r=priceItem(it);return r.ok?`- ${it.qtd}x ${it.equip}: ${fmtImp(r.mensal+(r.heMes||0),it.premissas)}/mês (${condText(it,r)}${r.mobTotal>0?", Mob/Desmob "+fmtImp(r.mobTotal,it.premissas):""})`:"";}).filter(Boolean),
    ["",`Total mensal: ${fmt(totMes)}`,`Total do contrato: ${fmt(totCtr)}`,`Válida até ${dFmt(Date.now()+quote.validade*864e5)}`,"","Grupo Cordeiro · Somos a solução!"]);
  const txt=lines.join("\n");
  try{await navigator.clipboard.writeText(txt);toast("Resumo copiado.","success");}
  catch(e){const ta=document.createElement("textarea");ta.value=txt;document.body.appendChild(ta);ta.select();let ok=false;try{ok=document.execCommand("copy");}catch(x){}ta.remove();toast(ok?"Resumo copiado.":"Não foi possível copiar o resumo. Selecione o texto da proposta e copie com Ctrl+C.",ok?"success":"error");}
});
$("#btn-pdf").addEventListener("click",async()=>{
  if(propBlock().length)return;
  const btn=$("#btn-pdf");btn.disabled=true;btn.textContent="Gerando PDF…";
  try{
    await loadLib(LIB.pdf);await loadLib(LIB.tabela);   // a extensão de tabelas se liga ao jsPDF já carregado
    const pdf=pdfProposta(quote);
    const crm=limparCrm(quote.crm),name=`Proposta_${crm?crm+"_":""}${slug(quote.cliente)}.pdf`;
    await saveFile(name,pdf.output("arraybuffer"));
  }catch(e){console.warn("PDF da proposta:",e&&e.message);toast("Não foi possível gerar o PDF. Verifique a conexão com a internet e tente de novo.","error");}
  finally{btn.textContent="Baixar PDF";updatePropBlock();}
});

/* ============ Custos por equipamento (Controladoria, 02/11) ============
   Só aparece para o perfil Controladoria (máster). Os custos vêm de /api/custos, que confere o login e a função de
   aplicativo a cada pedido, e ficam só em memória nesta aba do navegador: nada vai para o localStorage, para o
   orçamento nem para a proposta. Os subtotais são os da planilha: o painel nunca soma os custos. Valores em R$/mês.
   Custos com vigência diferente da base de preços: a tabela de custos da planilha atual tem erro, e o servidor
   manteve os anteriores (decisão de 02/11); a aba avisa. */
const CUSTOS_V="1.0";
const CUSTOS={dados:null,erro:null,carregando:false,geracao:0,item:null};
const erroCustos=msg=>Object.assign(new Error(msg),{amigavel:true});
async function pedirCustos(renovar){
  const token=await obterToken(renovar);
  try{return await fetch(API_CUSTOS,{cache:"no-store",headers:{Authorization:"Bearer "+token}});}
  catch(e){throw erroCustos("Não foi possível acessar o servidor do painel. Verifique sua conexão e clique em Tentar de novo.");}
}
async function buscarCustos(){
  let r=await pedirCustos(false);
  if(r.status===401)r=await pedirCustos(true);   // token recusado: renova uma vez
  if(r.status===401)throw erroCustos("Não foi possível confirmar seu acesso. Saia e entre de novo; se continuar, avise quem mantém o painel.");
  if(r.status===403)throw Object.assign(erroCustos("Sua conta não tem acesso aos custos. A aba Custos foi fechada."),{semAcesso:true});
  if(r.status===503)throw erroCustos("A planilha não tem uma tabela de custos válida. Avise quem mantém a planilha.");
  if(!r.ok)throw erroCustos("O servidor não conseguiu entregar os custos. Tente de novo em alguns minutos.");
  let d=null;try{d=await r.json();}catch(e){}
  if(!d||d.versao_custos!==CUSTOS_V||!d.meta||!Array.isArray(d.blocos)||!d.itens||typeof d.itens!=="object")
    throw erroCustos("Os custos vieram num formato diferente do esperado pelo painel. Avise quem mantém o painel.");
  return d;
}
/* "Recarregar base": os custos são buscados de novo (agora, se a aba estiver aberta; senão, ao abrir a aba). */
function invalidarCustos(){CUSTOS.geracao++;CUSTOS.dados=null;CUSTOS.erro=null;CUSTOS.carregando=false;}
function carregarCustos(){
  if(CUSTOS.carregando)return;
  CUSTOS.carregando=true;CUSTOS.erro=null;
  const geracao=++CUSTOS.geracao;
  let semAcesso=false;
  buscarCustos().then(d=>{if(geracao===CUSTOS.geracao)CUSTOS.dados=d;},e=>{
    if(geracao!==CUSTOS.geracao)return;
    if(!(e&&e.amigavel))console.error(e);
    CUSTOS.erro=e&&e.amigavel?e.message:"Não foi possível carregar os custos. Tente de novo.";
    if(e&&e.semAcesso){   // o servidor decide: sem a função de aplicativo, a aba sai
      semAcesso=true;PERFIL.master=false;
      const i=TABS.indexOf("custos");if(i>=0)TABS.splice(i,1);
      if(tab==="custos")tab="sim";
      toast(e.message,"error");
    }
  }).finally(()=>{
    if(geracao!==CUSTOS.geracao)return;
    CUSTOS.carregando=false;
    if(tab==="custos"||semAcesso)renderAll();
  });
}
/* ============ Ajuda (01/12): manuais do painel numa janela, pelo botão Ajuda do topo ============
   Manual do consultor para todos; manual da planilha de preços só para a Controladoria (máster). Com login, os dois vêm do
   servidor (/api/manuais/*), que confere o login e, no da planilha, a função de aplicativo; pelo serve.py (sem login), só o
   do consultor, como arquivo. O texto fica em manuais/*.html (conteúdo do repositório, sem scripts). */
const AJUDA={atual:"consultor",html:{}};
const dlgAjuda=$("#dlg-ajuda"),ajCorpo=$("#aj-corpo");
const erroAjuda=m=>Object.assign(new Error(m),{amigavel:true});
async function pedirManual(nome,renovar){
  const url=LOGIN.ativo?"./api/manuais/"+nome:"./manuais/"+nome+".html";
  const opc={cache:"no-store"};
  if(LOGIN.ativo)opc.headers={Authorization:"Bearer "+await obterToken(renovar)};
  try{return await fetch(url,opc);}
  catch(e){throw erroAjuda("Não foi possível abrir o manual. Verifique sua conexão e tente de novo.");}
}
async function buscarManual(nome){
  let r=await pedirManual(nome,false);
  if(r.status===401&&LOGIN.ativo)r=await pedirManual(nome,true);   // token recusado: renova uma vez
  if(r.status===401)throw erroAjuda("Não foi possível confirmar seu acesso. Saia e entre de novo; se continuar, avise quem mantém o painel.");
  if(r.status===403)throw Object.assign(erroAjuda("Sua conta não tem acesso a este manual."),{semAcesso:true});
  if(!r.ok)throw erroAjuda("O manual não está disponível agora. Tente de novo em alguns minutos.");
  return r.text();
}
function marcarManual(){
  const seg=$("#aj-seg");seg.hidden=!PERFIL.master;
  if(!PERFIL.master)AJUDA.atual="consultor";
  $$("#aj-seg button").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.manual===AJUDA.atual)));
}
async function mostrarManual(nome){
  AJUDA.atual=nome;marcarManual();
  if(!AJUDA.html[nome]){
    ajCorpo.innerHTML=`<p class="aj-msg" role="status">Carregando o manual…</p>`;
    try{AJUDA.html[nome]=await buscarManual(nome);}
    catch(e){
      if(!(e&&e.amigavel))console.error(e);
      if(e&&e.semAcesso&&nome!=="consultor"){PERFIL.master=false;toast(e.message,"error");return mostrarManual("consultor");}
      if(AJUDA.atual===nome)ajCorpo.innerHTML=`<p class="aj-msg" role="alert">${esc(e&&e.amigavel?e.message:"Não foi possível abrir o manual. Tente de novo.")}</p>`;
      return;
    }
  }
  if(AJUDA.atual!==nome)return;   // outra escolha chegou antes
  ajCorpo.innerHTML=AJUDA.html[nome];
  ajCorpo.scrollTop=0;
}
$("#btn-ajuda").addEventListener("click",()=>{
  marcarManual();
  if(dlgAjuda.showModal){if(!dlgAjuda.open)dlgAjuda.showModal();}else dlgAjuda.setAttribute("open","");
  mostrarManual(AJUDA.atual);
  ajCorpo.focus({preventScroll:true});
});
$("#aj-fechar").addEventListener("click",()=>dlgAjuda.close());
$("#aj-seg").addEventListener("click",e=>{const b=e.target.closest("button[data-manual]");if(b&&b.dataset.manual!==AJUDA.atual)mostrarManual(b.dataset.manual);});
/* Índice do manual: rola até a seção dentro da janela, sem mudar o endereço da página */
ajCorpo.addEventListener("click",e=>{
  const b=e.target.closest(".man-ir[data-alvo]");if(!b)return;
  const alvo=document.getElementById(b.dataset.alvo);if(!alvo)return;
  alvo.scrollIntoView({block:"start",behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth"});
});
const dataCurta=iso=>{const t=Date.parse(iso);return isNaN(t)?"":new Date(t).toLocaleDateString("pt-BR");};
/* Valores em R$, como no resto do painel; texto da planilha (ex.: "Variável") aparece como texto, sem parecer número */
const valorCusto=c=>typeof c.valor==="number"?fmt(c.valor):(c.valor_texto!=null?esc(c.valor_texto):"—");
/* Bloco sem nenhum valor na planilha (nem custo nem subtotal): vira uma linha só */
const blocoVazio=bl=>bl.subtotal==null&&bl.custos.every(c=>c.valor==null&&c.valor_texto==null);
/* Textos em caixa alta da planilha (03/11): nome do bloco e classificação só com a primeira letra maiúscula, sem
   perder estados e siglas de UF ("CUSTOS PESSOAL CEARÁ" → "Custos pessoal Ceará", "OUTROS CE" → "outros CE").
   O nome original continua em data-bloco. */
const ESTADOS=["Acre","Alagoas","Amapá","Amazonas","Bahia","Ceará","Distrito Federal","Espírito Santo","Goiás","Maranhão",
  "Mato Grosso do Sul","Mato Grosso","Minas Gerais","Pará","Paraíba","Paraná","Pernambuco","Piauí","Rio de Janeiro","Rio Grande do Norte",
  "Rio Grande do Sul","Rondônia","Roraima","Santa Catarina","São Paulo","Sergipe","Tocantins"];
const SIGLAS_UF=new Set("AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO".split(" "));
function textoPlanilha(t){
  let s=String(t).split(" ").map(p=>SIGLAS_UF.has(p)?p:p.toLocaleLowerCase("pt-BR")).join(" ");
  s=s.charAt(0).toLocaleUpperCase("pt-BR")+s.slice(1);
  for(const e of ESTADOS)s=s.replace(new RegExp(`(?<!\\p{L})${e.toLocaleLowerCase("pt-BR")}(?!\\p{L})`,"giu"),e);
  return s;
}
/* Datas dos custos e da base em uso: custos mais antigos = tabela de custos com erro na planilha atual;
   custos mais novos = a planilha mudou depois que o painel abriu (a base de preços em uso é a anterior) */
function avisoVigenciaCustos(d){
  const tc=Date.parse(d.meta.atualizado_em),tb=DB&&DB.meta?Date.parse(DB.meta.atualizado_em):NaN;
  if(isNaN(tc)||isNaN(tb)||tc===tb)return "";
  if(tc<tb)return `<div class="blocked custos-aviso" role="status" id="custos-desatualizados">Os custos são de ${esc(dataCurta(d.meta.atualizado_em))}: a tabela de custos da planilha atual tem erro, por isso aparecem os custos da versão anterior. Avise quem mantém a planilha.</div>`;
  return `<div class="blocked custos-aviso" role="status" id="custos-base-desatualizada">A planilha foi atualizada depois que o painel abriu. Clique em Recarregar base para ver os preços e os custos da mesma versão.</div>`;
}
function renderCustos(){
  const alvo=$("#custos-corpo");
  if(!CUSTOS.dados&&!CUSTOS.erro){
    alvo.innerHTML=`<div class="empty" role="status"><strong>Carregando custos…</strong></div>`;
    carregarCustos();return;
  }
  if(!CUSTOS.dados){
    alvo.innerHTML=`<div class="empty" role="alert" id="custos-erro"><strong>Custos indisponíveis</strong><p>${esc(CUSTOS.erro)}</p><p><button type="button" class="btn" id="custos-tentar">Tentar de novo</button></p></div>`;
    return;
  }
  const d=CUSTOS.dados,itens=Object.keys(d.itens);
  if(!itens.includes(CUSTOS.item))CUSTOS.item=itens[0]||null;
  // um seletor só, com os equipamentos agrupados pelo grupo da planilha (na ordem da planilha)
  const grupos=[...new Set(itens.map(n=>d.itens[n].grupo))];
  let h=`<p class="custos-meta"><span id="custos-vigencia">${esc(d.meta.versao)}</span>.</p>`;
  h+=avisoVigenciaCustos(d);
  // telas largas (03/11): seletor e resumo numa coluna lateral fixa, ao lado dos blocos
  h+=`<div class="custos-grade"><div class="custos-lado" id="custos-lado">`;
  h+=`<div class="field custos-equip"><label for="c-equip">Equipamento</label><select id="c-equip">`
    +grupos.map(g=>`<optgroup label="${esc(g)}">`+itens.filter(n=>d.itens[n].grupo===g)
      .map(n=>`<option value="${esc(n)}"${n===CUSTOS.item?" selected":""}>${esc(n)}</option>`).join("")+`</optgroup>`).join("")
    +`</select></div>`;
  if(!CUSTOS.item){alvo.innerHTML=h+`</div></div><div class="empty"><strong>Nenhum equipamento com custos</strong></div>`;return;}
  const eq=d.itens[CUSTOS.item],blocos=d.blocos.filter(b=>eq.blocos[b]);
  // resumo: nome do equipamento com a cor do grupo e o subtotal de cada bloco, copiado da planilha (nada é somado)
  h+=`<section class="custos-resumo" aria-labelledby="custos-eq-nome"><div class="custos-eq"><span class="swatch" style="background:${corGrupo(eq.grupo)}" aria-hidden="true"></span>`
    +`<h3 id="custos-eq-nome">${esc(CUSTOS.item)}</h3><span class="custos-eq-grupo">${esc(eq.grupo)}</span></div>`
    +`<ul class="custos-subtotais" id="custos-subtotais" aria-label="Subtotais da planilha">`
    +blocos.map((b,i)=>{
      const bl=eq.blocos[b],vazio=blocoVazio(bl),sem=bl.subtotal==null;
      const nota=vazio?"sem valores na Composição de Custos":sem?"subtotal vazio na Composição de Custos":"";
      return `<li${sem?' class="sem-subtotal"':""} data-bloco="${esc(b)}"><button type="button" class="custos-ir" data-ir="${i}">${esc(textoPlanilha(b))}</button>`
        +`<span class="v">${sem?"—":fmt(bl.subtotal)}</span>${nota?`<span class="nota">${nota}</span>`:""}</li>`;
    }).join("")+`</ul></section></div>`;
  h+=`<div class="custos-blocos">`+blocos.map((b,i)=>{
    const bl=eq.blocos[b];
    if(blocoVazio(bl))
      return `<section class="custos-b vazio" id="custos-b-${i}" data-bloco="${esc(b)}"><h4 class="custos-bloco">${esc(textoPlanilha(b))}</h4><p class="custos-vazio">Sem valores na Composição de Custos.</p></section>`;
    const linhas=bl.custos.map(c=>`<tr><td class="custo">${esc(c.custo)}</td><td>${c.classificacao!=null?`<span class="pill neutral">${esc(textoPlanilha(c.classificacao))}</span>`:"—"}</td>`
      +`<td class="r${typeof c.valor!=="number"&&c.valor_texto!=null?" texto":""}">${valorCusto(c)}</td></tr>`).join("");
    return `<section class="custos-b" id="custos-b-${i}" data-bloco="${esc(b)}"><h4 class="custos-bloco">${esc(textoPlanilha(b))}</h4><div class="table-wrap"><table class="std custos-tab" data-bloco="${esc(b)}">`
      +`<thead><tr><th scope="col">Custo</th><th scope="col">Classificação</th><th scope="col" class="r">Valor por mês</th></tr></thead>`
      +`<tbody>${linhas}</tbody><tfoot><tr class="subtotal"><td colspan="2">Subtotal</td><td class="r">${bl.subtotal!=null?fmt(bl.subtotal):"—"}</td></tr></tfoot></table></div>`
      +`<p class="custos-volta"><button type="button" class="custos-topo">Voltar ao resumo</button></p></section>`;
  }).join("")+`</div></div>`;
  alvo.innerHTML=h;
}
$("#p-custos").addEventListener("click",e=>{
  const ir=e.target.closest(".custos-ir");
  if(ir){   // leva ao bloco, sem mudar o endereço da página
    const alvo=document.getElementById("custos-b-"+ir.dataset.ir);
    if(alvo){const suave=!(window.matchMedia&&matchMedia("(prefers-reduced-motion: reduce)").matches);alvo.scrollIntoView({behavior:suave?"smooth":"auto",block:"start"});}
    return;
  }
  if(e.target.closest(".custos-topo")){   // telas estreitas: volta ao seletor e ao resumo, no topo da aba
    const suave=!(window.matchMedia&&matchMedia("(prefers-reduced-motion: reduce)").matches);
    $("#custos-lado").scrollIntoView({behavior:suave?"smooth":"auto",block:"start"});
    return;
  }
  if(e.target.closest("#custos-tentar")){CUSTOS.erro=null;renderCustos();}
});
$("#p-custos").addEventListener("change",e=>{if(e.target.id==="c-equip"){CUSTOS.item=e.target.value;renderCustos();$("#c-equip").focus();}});

/* ============ Premissas & Auditoria + Offline-First + RBAC ============ */
function alvoPremissasAtual(){
  const sel=$("#pr-alvo");const v=sel?sel.value:"sim";
  if(v==="sim")return {tipo:"sim",item:U.equip?itemFromU():null,prem:U.premissas,nome:U.equip||"Item em montagem"};
  const it=quote.itens.find(i=>i.id===v);
  return it?{tipo:"quote",item:it,prem:it.premissas,nome:it.equip}:{tipo:"sim",item:null,prem:U.premissas,nome:"Item em montagem"};
}
function renderPremissasImpacto(){
  const box=$("#pr-impacto");if(!box)return;
  const alvo=alvoPremissasAtual();
  if(!alvo.item){box.innerHTML="<p class=\"hint\">Selecione um equipamento no Simulador ou escolha um item do orçamento para simular o impacto das premissas.</p>";return;}
  const r=priceItem(alvo.item);
  if(!r.ok){box.innerHTML="<p class=\"hint\">Defina as condições do item (Tipo, Horas/mês e Margem) para visualizar o comparativo.</p>";return;}
  const cmp=r.comparativo||{pctA:15,pctB:10,pctReal:r.pct||0,deltaVsA_pp:0,deltaVsB_pp:0,deltaReaisVsTabela:0};
  box.innerHTML=`<strong>Impacto na margem (${esc(alvo.nome)})</strong>
    <div class="prem-cmp-grid">
      <div class="prem-card"><small>Margem A (Ref.)</small><strong>${fmtPct(cmp.pctA)}</strong></div>
      <div class="prem-card"><small>Margem B (Ref.)</small><strong>${fmtPct(cmp.pctB)}</strong></div>
      <div class="prem-card"><small>Margem Atual</small><strong>${fmtPct(cmp.pctReal)}</strong><span class="delta ${cmp.deltaVsA_pp<0?"neg":"pos"}">${cmp.deltaVsA_pp>=0?"+":""}${fmtN(cmp.deltaVsA_pp,2)} p.p. vs A</span></div>
      <div class="prem-card"><small>Ajuste Mensal</small><strong>${fmtImp(r.mensal,alvo.prem)}</strong><span class="delta ${cmp.deltaReaisVsTabela<0?"neg":"pos"}">${cmp.deltaReaisVsTabela>=0?"+":""}${fmt(cmp.deltaReaisVsTabela)}</span></div>
    </div>`;
}
async function renderAuditoria(){
  const panel=$("#panel-auditoria"),resumo=$("#auditoria-resumo"),lista=$("#auditoria-lista");
  if(!panel||!lista)return;
  panel.hidden=!PERFIL.master;
  if(!PERFIL.master)return;
  const rows=window.GCOffline?await window.GCOffline.listarAuditoria(100):[];
  const totalDesc=rows.reduce((a,r)=>a+(r.impacto_reais<0?Math.abs(r.impacto_reais):0),0);
  const pend=rows.filter(r=>r.sync_status!=="synced").length;
  resumo.innerHTML=`<strong>${rows.length}</strong> registros de auditoria · Descontos acumulados: <strong>${fmt(totalDesc)}</strong> · Pendentes de sincronização: <strong>${pend}</strong>`;
  if(!rows.length){lista.innerHTML="<p class=\"hint\">Nenhuma alteração de premissa ou desconto registrado ainda.</p>";return;}
  lista.innerHTML=`<table class="cards-m"><thead><tr><th>Data/Hora</th><th>Usuário</th><th>Equipamento</th><th>Alteração</th><th>Antes → Depois</th><th class="r">Impacto</th><th>Status</th></tr></thead><tbody>`+rows.map(r=>`<tr><td>${esc(dtFmt(r.ts))}</td><td>${esc(r.usuario||"—")}</td><td><strong>${esc(r.equipamento||"—")}</strong></td><td>${esc(r.campo||"—")}</td><td>${esc(r.valor_anterior||"")} → ${esc(r.valor_novo||"")}</td><td class="r">${r.impacto_reais>=0?"+":""}${fmt(r.impacto_reais||0)} (${r.impacto_margem_pp>=0?"+":""}${fmtN(r.impacto_margem_pp||0,2)} p.p.)</td><td><span class="pill ${r.sync_status==="synced"?"good":"neutral"}">${r.sync_status==="synced"?"Sincronizado":"Pendente"}</span></td></tr>`).join("")+"</tbody></table>";
}
function renderPremissasTab(){
  const sel=$("#pr-alvo");if(!sel)return;
  const cur=sel.value||"sim";
  sel.innerHTML=`<option value="sim">Item atual no Simulador${U.equip?" ("+esc(U.equip)+")":""}</option>`+quote.itens.filter(i=>!i.manual).map(i=>`<option value="${esc(i.id)}">${esc(i.equip)} (${esc(i.tipo)}, ${esc(i.horas)}h)</option>`).join("");
  if(Array.from(sel.options).some(o=>o.value===cur))sel.value=cur;
  const alvo=alvoPremissasAtual();const p=alvo.prem||window.GCPremissas.defaultPremissas();
  $("#pr-fuel").value=p.combustivelDescontoPct||0;
  $("#pr-alim").value=p.alimentacaoMes||0;
  $("#pr-oper").value=p.operadorMes||0;
  $("#pr-mdo").value=p.mdoAjusteMes||0;
  $("#pr-imp").value=p.aliquotaImpostoPct!=null?p.aliquotaImpostoPct:16.33;
  renderPremissasImpacto();
  renderAuditoria();
}
$("#pr-alvo").addEventListener("change",renderPremissasTab);
["pr-fuel","pr-alim","pr-oper","pr-mdo","pr-imp"].forEach(id=>{
  $("#"+id).addEventListener("input",()=>{
    const alvo=alvoPremissasAtual();const p=alvo.prem;
    p.combustivelDescontoPct=clamp($("#pr-fuel").value,-100,200,0,false);
    p.alimentacaoMes=clamp($("#pr-alim").value,-1e6,1e6,0,false);
    p.operadorMes=clamp($("#pr-oper").value,-1e6,1e6,0,false);
    p.mdoAjusteMes=clamp($("#pr-mdo").value,-1e6,1e6,0,false);
    p.aliquotaImpostoPct=clamp($("#pr-imp").value,0,60,16.33,false);
    renderPremissasImpacto();
  });
});
$("#btn-pr-aplicar").addEventListener("click",async()=>{
  const alvo=alvoPremissasAtual();
  if(alvo.tipo==="quote")persist();else updatePreview();
  if(window.GCOffline){
    await window.GCOffline.registrarAuditoria({
      usuario:nomeConta()||(PERFIL.master?"Controladoria":"Executivo"),
      equipamento:alvo.nome,
      campo:"Premissas de custo",
      valor_anterior:"Padrão",
      valor_novo:`Comb ${alvo.prem.combustivelDescontoPct}%, Alim ${fmt(alvo.prem.alimentacaoMes)}, Oper ${fmt(alvo.prem.operadorMes)}, MDO ${fmt(alvo.prem.mdoAjusteMes)}`,
      impacto_margem_pp:0,
      impacto_reais:alvo.prem.alimentacaoMes+alvo.prem.operadorMes+alvo.prem.mdoAjusteMes
    });
    await window.GCOffline.salvarPremissasItem(alvo.item?alvo.item.id:"sim",alvo.prem);
  }
  renderAll();
  toast("Premissas aplicadas e registradas no histórico.","success");
});
$("#btn-pr-reset").addEventListener("click",()=>{
  const alvo=alvoPremissasAtual();
  Object.assign(alvo.prem,window.GCPremissas.defaultPremissas());
  if(alvo.tipo==="quote")persist();
  renderPremissasTab();
  toast("Premissas restauradas para o padrão.","success");
});
$("#btn-sync-now").addEventListener("click",async()=>{
  if(!window.GCOffline)return;
  const res=await window.GCOffline.sincronizarPendentes();
  renderAuditoria();
  toast(res.pending?`${res.synced} sincronizados, ${res.pending} pendentes (sem endpoint central configurado).`:"Tudo sincronizado.","success");
});
$("#btn-imposto").addEventListener("click",()=>{
  EXIBIR_LIQUIDO=!EXIBIR_LIQUIDO;
  const b=$("#btn-imposto");
  b.setAttribute("aria-pressed",String(EXIBIR_LIQUIDO));
  b.textContent=EXIBIR_LIQUIDO?"Líquido":"Bruto";
  renderAll();
});
if(selPerfilEl){
  selPerfilEl.addEventListener("change",e=>{
    PERFIL.master=e.target.value==="controladoria";
    localStorage.setItem("gc_perfil_local",e.target.value);
    const idx=TABS.indexOf("custos");
    if(PERFIL.master&&idx<0)TABS.push("custos");
    if(!PERFIL.master&&idx>=0){TABS.splice(idx,1);if(tab==="custos")tab="sim";}
    renderAll();
  });
}
if(window.GCOffline){
  const atualizarChipSync=st=>{
    const chip=$("#chip-sync"),lab=$("#sync-label");if(!chip||!lab)return;
    chip.classList.remove("online","offline","pending");
    if(!st.online){chip.classList.add("offline");lab.textContent="Offline"+(st.pendentes?` (${st.pendentes})`:"");}
    else if(st.pendentes>0){chip.classList.add("pending");lab.textContent=`Aguardando sync (${st.pendentes})`;}
    else{chip.classList.add("online");lab.textContent="Online";}
    const syncTxt=st.syncedAt?dtFmt(st.syncedAt):"nunca";
    chip.title=`Última sincronização da base: ${syncTxt}`+(st.desatualizada?" (Base em cache desatualizada!)":"");
  };
  window.GCOffline.onStatusChange(atualizarChipSync);
  window.GCOffline.getStatus().then(atualizarChipSync);
}

/* ============ Render geral e início ============ */
let abaMostrada=null;
function renderAll(){
  if(tab!==abaMostrada){if(abaMostrada!==null)fecharToast();abaMostrada=tab;}
  renderTop();renderBanners();renderTabs();renderKpiStrip();
  const qMarg=$("#q-margens");if(qMarg&&!PERFIL.master)qMarg.hidden=true;
  if(tab==="sim"){renderSimUI();renderQuote();}
  else if(tab==="tab")renderStd();
  else if(tab==="premissas")renderPremissasTab();
  else if(tab==="prop")renderProposal();
  else if(tab==="custos")renderCustos();
}
/* ============ Recarregar base (sem recarregar a página) ============ */
function ajustarSelecao(){
  const aj=[],pd=padroes();
  if(U.tipo!=null&&!DB.tipos.includes(U.tipo)){U.tipo=null;aj.push("tipo");}
  if(!DB.ufs.includes(U.uf)){U.uf=pd.uf;aj.push("estado");}
  if(U.horas!=null&&!DB.horas.includes(U.horas)){U.horas=null;aj.push("faixa de horas");}
  if(U.margem!=null&&DB.margens[U.margem]===undefined){U.margem=null;aj.push("margem");}
  if(U.grupo!=="Todos"&&!allGroups().includes(U.grupo)){U.grupo="Todos";aj.push("filtro de grupo");}
  if(U.equip!=null&&!isManual(U.equip)&&!groupOf(U.equip)){U.equip=null;aj.push("equipamento");}
  return aj;
}
async function recarregarBase(){
  const btns=$$(".js-recarregar");btns.forEach(b=>{b.disabled=true;});
  try{
    const novo=await buscarBase(true),antes=DB.meta&&DB.meta.gerado_em;   // servidor novo: ?atualizar=1
    Object.keys(DB).forEach(k=>delete DB[k]);Object.assign(DB,novo);
    BASE.carregadaEm=Date.now();
    prepararEstado();quote=S.quotes.find(q=>q.id===S.currentId)||S.quotes[0];
    simBuilt=false;stdBuilt=false;
    invalidarCustos();   // custos da Controladoria: buscados de novo, da mesma leitura da planilha
    const aj=ajustarSelecao();
    persist();
    renderAll();
    fecharAvisoBase();
    const msg=antes===DB.meta.gerado_em?"A base já estava atualizada.":"Base recarregada: "+DB.meta.versao+".";
    toast(msg+(aj.length?" Algumas escolhas não existem na base nova e foram desmarcadas: "+aj.join(", ")+".":""),"success");
  }catch(e){
    avisoBase(e,false);   // a base atual continua em uso; o aviso permite fechar ou tentar de novo
  }finally{btns.forEach(b=>{b.disabled=false;});}
}
$$(".js-recarregar").forEach(b=>b.addEventListener("click",recarregarBase));

const ic=document.createElement("link");ic.rel="icon";ic.type="image/png";ic.href=FAVICON;document.head.appendChild(ic);
renderAll();
const ld=$("#carregando");if(ld)ld.remove();
if(abriuComFalha)toast("Base carregada: "+DB.meta.versao+".","success");
})().catch(e=>{
  console.error(e);
  const ld=document.getElementById("carregando");
  if(ld)ld.innerHTML="<div><strong>Não foi possível iniciar o painel.</strong><span>Recarregue a página. Se continuar, avise quem mantém o painel.</span></div>";   // o detalhe técnico fica só no console
});

