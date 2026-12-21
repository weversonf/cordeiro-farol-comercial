
/* Movimento: feedback visual quando um valor muda. Bloco isolado: só adiciona e remove as classes de
   animação .mudou e .novo (estilos no bloco "Movimento" do CSS). Não altera valores, textos, regras
   de negócio nem o funcionamento do painel; com "reduzir movimento" ativo, não faz nada. */
(function(){
  "use strict";
  if(!("MutationObserver" in window))return;
  var reduzir=window.matchMedia?window.matchMedia("(prefers-reduced-motion: reduce)"):{matches:false};
  function carregando(){return !!document.getElementById("carregando");}
  /* Abertura: a entrada das colunas roda uma vez, quando a tela de carregamento sai; depois disso
     <html class="aberto"> desliga a entrada e a troca de aba fica instantânea. */
  (function(){
    var raiz=document.documentElement;
    function marcar(){setTimeout(function(){raiz.classList.add("aberto");},900);}
    if(!carregando()){marcar();return;}
    var mo=new MutationObserver(function(){if(!carregando()){mo.disconnect();marcar();}});
    mo.observe(document.body,{childList:true,subtree:true});
  })();
  function animar(el,cls){
    if(!el||reduzir.matches)return;
    el.classList.remove(cls);void el.offsetWidth;el.classList.add(cls);
    clearTimeout(el["_mov_"+cls]);
    el["_mov_"+cls]=setTimeout(function(){el.classList.remove(cls);},1100);
  }
  // Mostrador: os números trocam direto, sem animação (contador mecânico retirado em 19/10)
  // M2 · Indicador de faixa: cursor na régua do mostrador, na posição da faixa de horas escolhida
  (function(){
    var pv=document.getElementById("preview"),sel=document.getElementById("f-horas"),hp=document.getElementById("hprev-v");
    if(!pv||!sel)return;
    function posicionar(){
      var n=sel.options.length,i=sel.selectedIndex;if(n<1||i<0){pv.removeAttribute("data-faixa");return;}
      var f=n>1?i/(n-1):0;
      pv.style.setProperty("--faixa",f.toFixed(4));
      pv.setAttribute("data-faixa",(sel.options[i].textContent||"").replace(/\s*\/\s*mês/i,"").trim());
      if(f>.5)pv.setAttribute("data-faixa-lado","esq");else pv.removeAttribute("data-faixa-lado");
    }
    sel.addEventListener("change",posicionar);
    if(hp)new MutationObserver(posicionar).observe(hp,{childList:true,characterData:true,subtree:true});
    new MutationObserver(posicionar).observe(sel,{childList:true});
    posicionar();
  })();
  // M3 · Contador −/+: o número desliza na direção do passo (só nos botões; a digitação não anima)
  ["f-qtd","f-prazo"].forEach(function(id){
    var ip=document.getElementById(id);if(!ip)return;var ant=ip.value;
    ip.addEventListener("input",function(e){
      var v=Number(ip.value),a=Number(ant);ant=ip.value;
      if(e.isTrusted||reduzir.matches||!isFinite(v)||!isFinite(a)||v===a)return;
      ip.classList.remove("sobe","desce");animar(ip,v>a?"sobe":"desce");
    });
    ip.addEventListener("change",function(){ant=ip.value;});
  });
  // M6 · Sublinhado da aba ativa: posição e largura medidas da aba selecionada
  (function(){
    var tabs=document.getElementById("tabs");if(!tabs)return;
    function medir(semTransicao){
      var at=tabs.querySelector('.tab[aria-selected="true"]');if(!at){tabs.classList.remove("ind");return;}
      var r=at.getBoundingClientRect(),rt=tabs.getBoundingClientRect();
      if(semTransicao||!tabs.classList.contains("ind"))tabs.classList.add("sem-transicao");
      tabs.style.setProperty("--ind-x",(r.left-rt.left+tabs.scrollLeft)+"px");
      tabs.style.setProperty("--ind-w",r.width+"px");
      tabs.classList.add("ind");
      if(tabs.classList.contains("sem-transicao")){void tabs.offsetWidth;requestAnimationFrame(function(){tabs.classList.remove("sem-transicao");});}
    }
    new MutationObserver(function(){medir(false);}).observe(tabs,{childList:true,subtree:true,attributes:true,attributeFilter:["aria-selected"]});
    window.addEventListener("resize",function(){medir(true);});
    if(document.fonts&&document.fonts.ready)document.fonts.ready.then(function(){medir(true);});
    medir(true);
  })();
  // M7 · Janelas a partir do botão: o centro do botão que abriu a janela vira o ponto de partida dela
  document.addEventListener("click",function(e){
    var b=e.target.closest&&e.target.closest("button");if(!b||b.closest("dialog"))return;
    var r=b.getBoundingClientRect(),raiz=document.documentElement;
    raiz.style.setProperty("--dlg-dx",Math.round(r.left+r.width/2-innerWidth/2)+"px");
    raiz.style.setProperty("--dlg-dy",Math.round(r.top+r.height/2-innerHeight/2)+"px");
    if(!reduzir.matches)raiz.classList.add("dlg-de-botao");
  },true);
  // Orçamento: só a linha recém-incluída (ou duplicada) acende; a faixa do total pulsa quando o total muda
  var corpo=document.getElementById("q-body");
  if(corpo){
    var conhecidos=null,totalAnt=null,posAntes=null;
    // M8 · Remover ou duplicar item: guarda a posição das linhas antes da troca para que as outras deslizem
    corpo.addEventListener("click",function(e){
      if(reduzir.matches||!e.target.closest||!e.target.closest("[data-del],[data-dup]"))return;
      posAntes={};
      corpo.querySelectorAll("tr.item[data-id]").forEach(function(tr){posAntes[tr.getAttribute("data-id")]=tr.getBoundingClientRect().top;});
    },true);
    new MutationObserver(function(){
      var linhas=corpo.querySelectorAll("tr.item[data-id]"),atuais={},novos=[],comuns=0;
      var qtdAnt=conhecidos?Object.keys(conhecidos).length:0;
      for(var i=0;i<linhas.length;i++){
        var id=linhas[i].getAttribute("data-id");atuais[id]=true;
        if(conhecidos&&conhecidos[id])comuns++;else novos.push(linhas[i]);
      }
      var tot=corpo.querySelector("tfoot tr.total:not(.contract)"),big=tot&&tot.querySelector(".big"),tTxt=big?big.textContent:null;
      if(conhecidos&&!carregando()){
        // troca de orçamento (nenhuma linha em comum) não acende nada
        if(novos.length&&(comuns>0||(qtdAnt===0&&novos.length<=3)))novos.forEach(function(tr){animar(tr,"novo");});
        if(tot&&totalAnt!==null&&tTxt!==totalAnt)animar(tot,"mudou");
      }
      if(posAntes){
        var pa=posAntes;posAntes=null;
        for(var j=0;j<linhas.length;j++){
          var lid=linhas[j].getAttribute("data-id"),dy=pa[lid]!==undefined?pa[lid]-linhas[j].getBoundingClientRect().top:0;
          if(Math.abs(dy)>1&&linhas[j].animate)linhas[j].querySelectorAll("td").forEach(function(td){
            td.animate([{translate:"0 "+dy+"px"},{translate:"0 0"}],{duration:300,easing:"cubic-bezier(.2,.8,.25,1)"});
          });
        }
      }
      conhecidos=atuais;totalAnt=tTxt;
    }).observe(corpo,{childList:true});
  }
})();
/* Cabeçalho: etiqueta "Orçamento atual" (cliente, itens e total mensal). Só copia o que o orçamento já mostra
   (#q-count e a faixa do total); na aba Proposta, o nome vem do campo Cliente enquanto é digitado. */
(function(){
  "use strict";
  var cap=document.getElementById("orc-atual"),qc=document.getElementById("q-count"),qb=document.getElementById("q-body");
  if(!cap||!qc||!qb||!("MutationObserver" in window))return;
  var cli=document.getElementById("orc-cli"),it=document.getElementById("orc-it"),tot=document.getElementById("orc-tot");
  var pc=document.getElementById("p-cliente"),pp=document.getElementById("p-prop");
  var reduzir=window.matchMedia?window.matchMedia("(prefers-reduced-motion: reduce)"):{matches:false},ultimoTotal=null;
  function atualizar(){
    var t=(qc.textContent||"").trim();
    if(!t){cap.hidden=true;return;}
    var cs=qc.querySelector(".cli"),pri=qc.firstElementChild,nome=cs?cs.textContent.trim():"",itens=pri&&pri!==cs?pri.textContent.trim():t;
    if(!nome&&pp&&!pp.hidden&&pc)nome=pc.value.trim();
    var big=qb.querySelector("tfoot tr.total:not(.contract) .big"),total=big?big.textContent:"—";
    cli.textContent=nome||"Sem cliente";cli.title=nome||"";
    it.textContent=itens;tot.textContent=total;cap.hidden=false;
    if(ultimoTotal!==null&&total!==ultimoTotal&&!reduzir.matches&&!document.getElementById("carregando")){
      cap.classList.remove("mudou");void cap.offsetWidth;cap.classList.add("mudou");
      clearTimeout(cap._mov);cap._mov=setTimeout(function(){cap.classList.remove("mudou");},900);
    }
    ultimoTotal=total;
  }
  new MutationObserver(atualizar).observe(qc,{childList:true,characterData:true,subtree:true});
  new MutationObserver(atualizar).observe(qb,{childList:true});
  if(pc)pc.addEventListener("input",atualizar);
  atualizar();
})();


/* U1 · Barra fixa de preço no celular: repete o número principal do mostrador e aciona o botão
   "+ Adicionar ao orçamento" existente (a regra de adicionar continua num lugar só). Aparece na aba Simulador
   enquanto a bancada "Montar item" está na tela e o mostrador não está. */
(function(){
  "use strict";
  var barra=document.getElementById("barra-preco"),pv=document.getElementById("preview"),add=document.getElementById("btn-add");
  var bancada=document.querySelector("#p-sim .filtros"),aviso=document.getElementById("pv-aviso");
  if(!barra||!pv||!add||!bancada)return;
  var rot=document.getElementById("bp-rot"),num=document.getElementById("bp-num"),bAdd=document.getElementById("bp-add");
  var estreita=window.matchMedia("(max-width:720px)");
  function copiar(){
    var tot=document.getElementById("pv-tot-row"),comMdo=tot&&!tot.hidden;
    if(add.disabled){
      barra.classList.add("bloq");rot.textContent="Para adicionar";num.textContent=(aviso&&aviso.textContent.trim())||"—";
    }else{
      barra.classList.remove("bloq");
      rot.textContent=comMdo?"Total mensal do conjunto":"Subtotal mensal";
      num.textContent=(comMdo?document.getElementById("pv-tot"):document.getElementById("pv-mes")).textContent;
    }
    bAdd.disabled=add.disabled;
    barra.classList.toggle("spot",pv.classList.contains("spot"));
  }
  function posicionar(){
    var on=false;
    if(estreita.matches&&!document.getElementById("carregando")){
      var rb=bancada.getBoundingClientRect(),rp=pv.getBoundingClientRect(),ra=add.getBoundingClientRect(),h=innerHeight;
      var bancadaNaTela=rb.height>0&&rb.top<h&&rb.bottom>0;
      var mostradorNaTela=rp.top<h-76&&ra.bottom>0;
      on=bancadaNaTela&&!mostradorNaTela;
    }
    barra.classList.toggle("on",on);
    document.body.classList.toggle("com-barra",on);
  }
  var pedido=0;function agendar(){if(!pedido)pedido=requestAnimationFrame(function(){pedido=0;posicionar();});}
  bAdd.addEventListener("click",function(){add.click();});
  new MutationObserver(copiar).observe(pv,{childList:true,characterData:true,subtree:true,attributes:true,attributeFilter:["class","hidden"]});
  new MutationObserver(copiar).observe(add,{attributes:true,attributeFilter:["disabled"]});
  if(aviso)new MutationObserver(copiar).observe(aviso,{childList:true,characterData:true,subtree:true});
  // reavalia ao rolar, ao redimensionar, quando a bancada muda de altura (campos que aparecem/somem),
  // quando a aba muda (seções com hidden) e quando a tela de carregamento sai
  addEventListener("scroll",agendar,{passive:true});addEventListener("resize",agendar);
  if("ResizeObserver" in window)new ResizeObserver(agendar).observe(bancada);
  document.querySelectorAll('section[role="tabpanel"]').forEach(function(sec){
    new MutationObserver(agendar).observe(sec,{attributes:true,attributeFilter:["hidden"]});
  });
  new MutationObserver(agendar).observe(document.body,{childList:true});
  copiar();posicionar();
})();
/* U4 · Sombra na coluna presa só quando a tabela já rolou para o lado */
(function(){
  var t=document.getElementById("std-table"),w=t&&t.parentElement;if(!w)return;
  w.addEventListener("scroll",function(){w.classList.toggle("rolou",w.scrollLeft>2);},{passive:true});
})();


