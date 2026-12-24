/* Absalam - Collect mentions (Book section). Fully offline, no AI, no API.
   Type a term -> every sentence in the book that mentions it (or an alias), de-duplicated into UNIQUE facts,
   each with all the pages where it appears.
   Needs absalam_book.js (build_book.py). Optional: absalam_vectors.js (build_vectors.py) to also merge
   sentences that MEAN the same thing but are worded differently. */
(function(){
 'use strict';
 var BOOK_SRC='absalam_book.js?v=26-17', VEC_SRC='absalam_vectors.js?v=26-17';

 /* Starter alias groups (all names of one thing). Add yours: window.ABS_ALIASES=[['a','b'],...] before this file loads. */
 var ALIASES=[
  ['transpyloric plane',"addison's plane",'plane of addison'],
  ['transtubercular plane','intertubercular plane'],
  ['supracristal plane','intercristal plane',"tuffier's line"],
  ['esophagus','oesophagus'],['gallbladder','gall bladder'],['hilum','hilus'],
  ['suprarenal gland','adrenal gland'],['islets of langerhans','pancreatic islets'],
  ['hypophysis cerebri','pituitary gland'],['epiphysis cerebri','pineal gland','pineal body'],
  ['vermiform appendix','appendix'],['caecum','cecum'],['foetus','fetus'],['haemorrhage','hemorrhage']
 ];
 if(window.ABS_ALIASES) ALIASES=ALIASES.concat(window.ABS_ALIASES);
 ALIASES=ALIASES.map(function(g){ return g.map(function(x){ return String(x).toLowerCase(); }); });

 var STOP={}; ('a an and are as at be been but by can for from had has have how if in into is it its of on or such than that the their then there these they this to was were what when where which while who why will with within without not no do does did also may more most other some any all each both between about over under after before during through via per vs i you your me my we our us he she his her them so'.split(' ')).forEach(function(w){ STOP[w]=1; });
 var BOOK=null, VEC=null, LAST=null;

 /* ---------- text tools ---------- */
 function stem(w){ if(w.length>5&&/ies$/.test(w)) return w.slice(0,-3)+'y'; if(w.length>4&&/(ch|sh|x|s|z)es$/.test(w)) return w.slice(0,-2); if(w.length>4&&/s$/.test(w)&&!/ss$/.test(w)) return w.slice(0,-1); return w; }
 function tok(s){ var o=[]; (String(s).toLowerCase().match(/[a-z0-9\u0600-\u06ff]+/g)||[]).forEach(function(w){ if(w.length<2||STOP[w]) return; o.push(stem(w)); }); return o; }
 function reEsc(s){ return s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'); }
 function esc(s){ return String(s).replace(/[&<>"]/g,function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]; }); }
 function sentences(text){
  var s=text.replace(/\b(e\.g|i\.e|fig|figs|vs|approx|cf|no|dr)\./gi,function(m){ return m.replace('.','\u0002'); });
  return s.replace(/([.!?])\s+(?=[A-Z0-9(])/g,'$1\u0001').split('\u0001').map(function(x){ return x.replace(/\u0002/g,'.').trim(); }).filter(Boolean);
 }
 function norm(t){ return String(t).toLowerCase().replace(/[\u2018\u2019]/g,"'").replace(/[\s\-]+/g,' ').replace(/^[^a-z0-9\u0600-\u06ff]+|[^a-z0-9\u0600-\u06ff+]+$/g,''); }
 /* singular and plural of the last word: kidney/kidneys, artery/arteries, villus/villi */
 function forms(t){
  var m=/^(.*?)([a-z]{3,})$/.exec(t); if(!m) return [t];
  var h=m[1], w=m[2], f=[w,w+'s',w+'es'];
  if(/ies$/.test(w)) f.push(w.slice(0,-3)+'y');
  else if(/[^aeiou]y$/.test(w)) f.push(w.slice(0,-1)+'ies');
  if(w.length>4&&/us$/.test(w)) f.push(w.slice(0,-2)+'i');
  else if(w.length>3&&/i$/.test(w)) f.push(w.slice(0,-1)+'us');
  if(w.length>3&&/s$/.test(w)&&!/(ss|us|is)$/.test(w)) f.push(w.slice(0,-1));
  if(w.length>5&&/(ch|sh|x|ss|us)es$/.test(w)) f.push(w.slice(0,-2));
  return f.map(function(x){ return h+x; });
 }
 function termList(term){
  var t=norm(term), same=forms(t), alts=[t], exact=[], part=[];
  ALIASES.forEach(function(g){
   var n=g.map(norm);
   if(n.some(function(x){ return same.indexOf(x)>=0; })) exact.push(n);
   else if(t.length>=5&&n.some(function(x){ return x.indexOf(t)>=0; })) part.push(n);
  });
  /* a general word ("plane", "gland") fits several groups: search only the word itself */
  (exact.length?exact:part.length===1?part:[]).forEach(function(g){ g.forEach(function(n){ if(alts.indexOf(n)<0) alts.push(n); }); });
  return alts;
 }
 function makeRe(alts){
  var list=[]; alts.forEach(function(a){ forms(a).forEach(function(x){ if(list.indexOf(x)<0) list.push(x); }); });
  list.sort(function(a,b){ return b.length-a.length; });
  var body=list.map(function(x){ return reEsc(x).replace(/ /g,'[\\s\\-]+').replace(/'/g,"['\u2019]"); }).join('|');
  return new RegExp('(^|[^a-z0-9])('+body+')(?![a-z0-9])','i');
 }
 /* sentences that differ in a number, a negation or a direction are never merged */
 var KEY=/^(\d.*|[a-z]+\d+|not|no|never|without|except|left|right|upper|lower|anterior|posterior|superior|inferior|medial|lateral|increase[sd]?|decrease[sd]?|stimulate[sd]?|inhibit(s|ed)?|sympathetic|parasympathetic|one|two|three|four|five|six|seven|eight|nine|ten|first|second|third|superiorly|inferiorly|anteriorly|posteriorly|medially|laterally|above|below|behind|front|artery|arteries|vein|veins)$/;
 function keyOf(t){ return (t.toLowerCase().match(/[a-z0-9]+/g)||[]).filter(function(w){ return KEY.test(w); }).sort().join(' '); }

 /* ---------- vectors (optional semantic merge) ---------- */
 function initVec(v){
  try{
   var bin=atob(v.q), n=bin.length, buf=new Int8Array(n);
   for(var i=0;i<n;i++) buf[i]=(bin.charCodeAt(i)<<24)>>24;
   var by={}; for(var r=0;r<v.c.length;r++){ (by[v.c[r]]=by[v.c[r]]||[]).push(r); }
   VEC={dim:v.dim,data:buf,c:v.c,s:v.s,e:v.e,by:by};
  }catch(e){ VEC=null; }
 }
 function cos(a,b){ var d=VEC.dim,x=a*d,y=b*d,s=0,D=VEC.data; for(var i=0;i<d;i++) s+=D[x+i]*D[y+i]; return s/16129; }

 /* ---------- collect: all mentions -> unique facts ---------- */
 function collect(term,chunks,opt){
  opt=opt||{}; var thr=opt.thr||0.6, tau=opt.tau||0.84, useVec=!!(opt.vec&&VEC);
  var alts=termList(term); if(norm(term).length<2||STOP[norm(term)]||!/[a-z0-9\u0600-\u06ff]/i.test(term)) return {groups:[],mentions:0,pages:0,terms:alts};
  var re=makeRe(alts);
  var qset={}; tok(alts.join(' ')).forEach(function(w){ qset[w]=1; });
  var items=[];
  chunks.forEach(function(c){
   var ss;
   if(useVec&&VEC.by[c.id]) ss=VEC.by[c.id].map(function(r){ return {t:c.t.slice(VEC.s[r],VEC.e[r]),row:r}; });
   else ss=sentences(c.t).map(function(t){ return {t:t,row:-1}; });
   ss.forEach(function(o,i){
    if(!re.test(o.t)) return;
    var text=o.t;
    if(/^(it|they|this|these|its|their|both|each|also|thus|hence|therefore)\b/i.test(o.t)&&i>0) text=ss[i-1].t+' '+o.t;
    push(text,o.row);
   });
   function push(text,row){
    var all=tok(text), core=all.filter(function(w){ return !qset[w]; }); if(core.length<3) core=all;
    var set={}; core.forEach(function(w){ set[w]=1; });
    items.push({t:text,key:keyOf(text),p:c.p,id:c.id,row:row,set:set,n:Object.keys(set).length});
   }
  });
  items.sort(function(a,b){ return b.t.length-a.t.length; });
  var groups=[];
  items.forEach(function(it){
   var best=null;
   for(var i=0;i<groups.length&&!best;i++){
    var g=groups[i], inter=0; for(var w in it.set) if(g.set[w]) inter++;
    var uni=it.n+g.n-inter, jac=uni?inter/uni:0, cont=inter/Math.max(1,Math.min(it.n,g.n));
    if(g.key!==it.key){ best=null; continue; }
    if(jac>=thr||(cont>=0.85&&Math.min(it.n,g.n)>=4)) best=g;
    else if(useVec&&it.row>=0&&g.row>=0&&cos(it.row,g.row)>=tau) best=g;
   }
   if(best){ if(it.t!==best.rep&&best.more.indexOf(it.t)<0) best.more.push(it.t); best.count++; if(best.pages.indexOf(it.p)<0) best.pages.push(it.p); }
   else groups.push({more:[],rep:it.t,key:it.key,set:it.set,n:it.n,row:it.row,pages:[it.p],count:1});
  });
  groups.forEach(function(g){ g.pages.sort(function(a,b){ return a-b; }); });
  groups.sort(function(a,b){ return a.pages[0]-b.pages[0]; });
  var pg={}; items.forEach(function(i){ pg[i.p]=1; });
  return {groups:groups,mentions:items.length,pages:Object.keys(pg).length,terms:alts,re:re};
 }

 /* ---------- loading ---------- */
 function loadScript(src,ok,bad){ var s=document.createElement('script'); s.src=src; s.async=true; s.onload=ok; s.onerror=function(){ try{s.remove();}catch(e){} bad&&bad(); }; document.head.appendChild(s); }
 function normBook(b){
  var arr=Array.isArray(b)?b:(b&&(b.chunks||b.paragraphs||b.pages))||[];
  return {book:(b&&b.book)||'Book',chunks:arr.map(function(c,i){ return {id:(c.id!=null?c.id:i),p:(c.p!=null?c.p:c.page!=null?c.page:'?'),t:String(c.t!=null?c.t:(c.text||''))}; }).filter(function(c){ return c.t; })};
 }
 function ensure(cb,fail){
  if(BOOK){ cb(); return; }
  function go(){
   if(!window.ABS_BOOK){ fail(); return; }
   BOOK=normBook(window.ABS_BOOK);
   if(!BOOK.chunks.length){ BOOK=null; fail(); return; }
   var done=false; function fin(){ if(done) return; done=true; if(window.ABS_VEC) initVec(window.ABS_VEC); cb(); }
   setTimeout(fin,4000);              /* vectors are optional: never block the screen */
   if(window.ABS_VEC) fin(); else loadScript(VEC_SRC,fin,fin);
  }
  if(window.ABS_BOOK) go(); else loadScript(BOOK_SRC,go,fail);
 }

 /* ---------- UI ---------- */
 var CSS='#abColWrap{position:fixed;inset:0;z-index:100000;background:var(--bg);color:var(--ink);font:400 15px/1.5 var(--ui,system-ui,sans-serif);display:flex;flex-direction:column;padding-top:var(--abs-top,env(safe-area-inset-top,0px))}'+
 '#abColWrap *{box-sizing:border-box}#abColTop{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--line)}#abColTop b{flex:1;font-size:15px}'+
 '#abColTop button{height:36px;min-width:36px;padding:0 10px;border:1px solid var(--line);border-radius:9px;background:var(--card);color:inherit;font:600 13px var(--ui,system-ui);cursor:pointer}'+
 '#abColBody{flex:1;overflow:auto;-webkit-overflow-scrolling:touch;padding:12px 12px calc(24px + var(--abs-bot,env(safe-area-inset-bottom,0px)));max-width:820px;width:100%;margin:0 auto}'+
 '#abColQ{width:100%;height:44px;border:1px solid var(--line);border-radius:11px;background:var(--card);color:inherit;padding:0 12px;font:15px var(--ui,system-ui)}'+
 '.abc-sum{margin:10px 0;font-size:13px;opacity:.9}.abc-card{border:1px solid var(--line);background:var(--card);border-radius:12px;padding:10px 12px;margin:10px 0}'+
 '.abc-card mark{background:#f4c95d;color:#1b1500;border-radius:3px;padding:0 2px}.abc-pgs{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:10px;font-size:12px}.abc-pg{height:30px;padding:0 12px;border:1px solid rgba(47,158,148,.55);border-radius:999px;background:rgba(47,158,148,.14);color:#2f9e94;font:600 12px var(--ui,system-ui);cursor:pointer}.abc-pg:active{background:#2f9e94;color:#fff}'+
 '.abc-n{opacity:.7}.abc-pop{position:absolute;inset:0;background:var(--bg);z-index:100001;display:none;flex-direction:column;padding-top:var(--abs-top,env(safe-area-inset-top,0px))}'+
 '.abc-ph{display:flex;align-items:center;gap:12px;padding:10px 12px;border-bottom:1px solid var(--line)}.abc-ph button{height:36px;padding:0 12px;border:1px solid var(--line);border-radius:9px;background:var(--card);color:inherit;font:600 13px var(--ui,system-ui)}'+
 '.abc-pb{flex:1;overflow:auto;-webkit-overflow-scrolling:touch;width:100%;max-width:820px;margin:0 auto;padding:6px 16px calc(32px + var(--abs-bot,env(safe-area-inset-bottom,0px)));font-size:16px;line-height:1.65;overflow-wrap:anywhere}'+
 '.abc-pb h4{margin:18px 0 6px;font-size:16px;color:#2f9e94}.abc-pb p{margin:0 0 10px}.abc-pb section+section{border-top:1px solid var(--line);margin-top:14px;padding-top:4px}'+
 '.abc-pb mark{background:#f4c95d;color:#1b1500;border-radius:3px;padding:0 2px}';
 function $(id){ return document.getElementById(id); }
 function open(){
  if($('abColWrap')) return;
  if(!$('abColCss')){ var st=document.createElement('style'); st.id='abColCss'; st.textContent=CSS; document.head.appendChild(st); }
  var w=document.createElement('div'); w.id='abColWrap';
  w.innerHTML='<div id="abColTop"><button id="abColX" aria-label="Close">\u2715</button><b>\ud83d\udcd6 Book \u00b7 collect mentions</b><button id="abColCopy">Copy all</button></div>'+
   '<div id="abColBody"><input id="abColQ" type="search" placeholder="Term, e.g. transpyloric plane" autocapitalize="off" autocomplete="off" spellcheck="false">'+
   '<div id="abColRes"><div class="abc-sum">Type a term to collect every mention, with repeated facts merged into one.</div></div></div><div class="abc-pop" id="abColPop"></div>';
  document.body.appendChild(w);
  var tm=null; $('abColQ').addEventListener('input',function(){ clearTimeout(tm); tm=setTimeout(run,300); });
  $('abColX').onclick=close;
  $('abColCopy').onclick=copyAll;
  $('abColRes').onclick=function(e){ var p=e.target.getAttribute&&e.target.getAttribute('data-p'); if(p) showPages(p); };
  $('abColPop').onclick=function(e){ if(e.target.getAttribute('data-close')) $('abColPop').style.display='none'; };
  document.addEventListener('keydown',onKey);
  ensure(function(){ var r=$('abColRes'); if(r&&!$('abColQ').value) r.innerHTML='<div class="abc-sum">'+esc(BOOK.book)+' \u00b7 '+BOOK.chunks.length+' paragraphs'+(VEC?' \u00b7 meaning-merge on':'')+'<br>Type a term to collect every mention, with repeated facts merged into one.</div>'; if($('abColQ').value) run(); },
   function(){ $('abColRes').innerHTML='<div class="abc-sum">Could not load absalam_book.js. Upload it next to index.html.</div>'; });
  setTimeout(function(){ try{ $('abColQ').focus(); }catch(e){} },100);
 }
 function onKey(e){ if(e.key!=='Escape'||!$('abColWrap')) return; var p=$('abColPop'); if(p.style.display==='flex') p.style.display='none'; else close(); }
 function close(){
  var w=$('abColWrap'); if(w) w.remove(); document.removeEventListener('keydown',onKey);
  try{ var b=document.querySelector('#modeSw button[data-mode="mcq"]'); if(b&&document.querySelector('#modeSw button[data-mode="book"].on')) b.click(); }catch(e){}
 }
 /* highlight on the raw text, then escape: a search like "amp" must not break "&amp;" */
 function mark(raw,re){
  if(!re) return esc(raw);
  var g=new RegExp(re.source,'gi'), m, out='', last=0;
  while((m=g.exec(raw))){ var a=m.index+m[1].length; out+=esc(raw.slice(last,a))+'<mark>'+esc(m[2])+'</mark>'; last=a+m[2].length; }
  return out+esc(raw.slice(last));
 }
 /* layout only: the book's words are unchanged, just split into headings and lines */
 function layout(text,re){
  var h='', num='';
  sentences(text).forEach(function(s){
   if(/^\d{1,2}\.$/.test(s)){ num+=s+' '; return; }
   var parts=(num+s).split(/\s*\u2014\s*/); num='';
   parts.forEach(function(x,i){
    if(!x) return;
    h+=(i<parts.length-1&&x.length<=70)?'<h4>'+mark(x,re)+'</h4>':'<p>'+mark(x,re)+'</p>';
   });
  });
  return h+(num?'<p>'+esc(num)+'</p>':'');
 }
 function showPages(spec){
  if(!BOOK) return; var pg=+spec, re=LAST&&LAST.re;
  var body=BOOK.chunks.filter(function(c){ return c.p===pg; }).map(function(c){ return '<section>'+layout(c.t,re)+'</section>'; }).join('')||'<p>No text for that page.</p>';
  var pop=$('abColPop');
  pop.innerHTML='<div class="abc-ph"><button data-close="1">\u2190 Back</button><b>Page '+pg+'</b></div><div class="abc-pb">'+body+'</div>';
  pop.style.display='flex'; pop.querySelector('.abc-pb').scrollTop=0;
  var first=pop.querySelector('mark'); if(first) first.scrollIntoView({block:'center'});
 }
 function copyAll(){
  if(!LAST||!LAST.groups.length) return;
  var txt=LAST.groups.map(function(g,i){ return (i+1)+'. '+(g.ctx?'['+g.ctx+'] ':'')+g.rep+' (p.'+g.pages.join(', ')+')'+g.more.map(function(m){ return '\n   - also: '+m; }).join(''); }).join('\n');
  function ok(){ var b=$('abColCopy'); if(b){ b.textContent='Copied \u2713'; setTimeout(function(){ if($('abColCopy')) $('abColCopy').textContent='Copy all'; },1400); } }
  try{ navigator.clipboard.writeText(txt).then(ok,function(){ legacy(txt); ok(); }); }catch(e){ legacy(txt); ok(); }
  function legacy(t){ var a=document.createElement('textarea'); a.value=t; document.body.appendChild(a); a.select(); try{ document.execCommand('copy'); }catch(e){} a.remove(); }
 }
 /* several words: paragraphs that hold every word, even far apart */
 function passages(term,chunks){
  var words=term.split(/\s+/).filter(function(w){ var n=norm(w); return n.length>=2&&!STOP[n]; });
  if(words.length<2) return null;
  var res=words.map(function(w){ return makeRe([norm(w)]); }), all=makeRe([norm(term)].concat(words.map(norm))), out=[];
  chunks.forEach(function(c){
   if(!res.every(function(x){ return x.test(c.t); })) return;
   var hit=sentences(c.t).filter(function(s){ return all.test(s); });
   out.push({rep:hit.join(' \u2026 '),more:[],pages:[c.p],count:1});
  });
  return {groups:out,re:all};
 }
 function run(){
  var term=($('abColQ')||{}).value||'', out=$('abColRes'); if(!out||!BOOK) return;
  if(!VEC&&window.ABS_VEC) initVec(window.ABS_VEC);   /* vectors may finish loading late */
  term=term.trim(); if(term.length<2||STOP[term.toLowerCase()]){ out.innerHTML='<div class="abc-sum">Type a medical term (at least 2 characters).</div>'; LAST=null; return; }
  var v=0.5, r=collect(term,BOOK.chunks,{thr:0.8-0.35*v,tau:0.92-0.22*v,vec:true}); LAST=r;
  var m=passages(term,BOOK.chunks);
  if(m&&m.groups.length){
   var seen={}; r.groups.forEach(function(g){ seen[g.rep]=1; });
   var extra=m.groups.filter(function(g){ return !r.groups.some(function(x){ return g.rep.indexOf(x.rep)>=0; }); });
   r={groups:r.groups.concat(extra),mentions:r.mentions,pages:r.pages,terms:r.terms,re:m.re,phrase:r.groups.length,extra:extra.length}; LAST=r;
  }
  if(!r.groups.length){ out.innerHTML='<div class="abc-sum">No mentions found for \u201c'+esc(term)+'\u201d.</div>'; return; }
  var h='<div class="abc-sum">'+(r.extra!=null?'<b>'+r.phrase+'</b> exact phrase results, then <b>'+r.extra+'</b> passages containing all your words':'<b>'+r.groups.length+' unique facts</b> from '+r.mentions+' mentions on '+r.pages+' pages')+(r.terms.length>1?'<br>Also searched: '+esc(r.terms.slice(1).join(', ')):'')+'</div>';
  r.groups.forEach(function(g){
   var t=mark(g.rep,r.re);
   h+='<div class="abc-card">'+(g.ctx?'<div class="abc-n" style="font-size:12px;margin-bottom:3px">\u21b3 after: '+esc(g.ctx)+'</div>':'')+t+(g.more.length?'<details style="margin-top:6px;font-size:13px"><summary>Other wordings ('+g.more.length+')</summary>'+g.more.map(function(m){ return '<p style="margin:6px 0">'+mark(m,r.re)+'</p>'; }).join('')+'</details>':'')+'<div class="abc-pgs">'+g.pages.map(function(p){ return '<button type="button" class="abc-pg" data-p="'+p+'">Open p.'+p+' \u2192</button>'; }).join('')+(g.count>1?'<span class="abc-n">stated '+g.count+'\u00d7</span>':'')+'</div></div>';
  });
  out.innerHTML=h;
 }
 window.absCollectOpen=open; window.absCollectClose=function(){ var w=$('abColWrap'); if(w){ w.remove(); document.removeEventListener('keydown',onKey); } };
 window.__ABC={collect:collect,tok:tok,sentences:sentences,initVec:initVec,normBook:normBook,termList:termList};
})();
