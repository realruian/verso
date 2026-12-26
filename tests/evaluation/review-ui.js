'use strict';
(() => {
const elem = id => document.getElementById(id);
const hide = (id,hidden) => elem(id).hidden = hidden;
const show = (id,string) => elem(id).textContent = string;
const list = JSON.parse(elem('samples').textContent);
const pair=JSON.parse(elem('pair').textContent);
const names = {tech:'技术文档',news:'新闻报道',social:'社区评论',youtube:'视频字幕',ui:'界面短词',mixed:'多语混排'};
const issues = ['数字与单位','术语与专名','语义与否定','上下文','语气','漏译','格式'];
const resultNames = {baseline:'基线版更好',candidate:'候选版更好',equal:'两份都可以',neither:'都要改'};
const text = (tag, label) => {const item = document.createElement(tag); item.textContent = label; return item};
const titles = {read:['哪些细节容易译错？','从 600 条本地语料中挑出六类样本。先看原文和检查点，再按需展开上下文与参考译文。已有两份译文时，可切换到盲评。'],
  import:['先看译文，再揭晓版本','同一条原文会显示两份译文。每条都可以选一份，也可以判定两份都合格或都有问题。'],
  blind:['逐句判断译文','两版各有 15 条放在 A 位，顺序随机。判断仍可修改，揭晓后锁定。请在离开前完成评阅。'],
  result:['查看逐条判断','已揭晓版本。上下文、参考译文和各条判断均可展开核对。']};
let mode='read', index=0, run=null, loading=false, destination='read';
const buttons = [...document.querySelectorAll('#ratings button')];
const chips = issues.map(name=>{
  const label=text('label',''), input=document.createElement('input');
  input.type='checkbox'; input.value=name; label.append(input,' '+name); elem('reasons').append(label);
  input.onchange=()=>{if(mode==='blind')run[index].issues=chips.filter(e=>e.checked).map(e=>e.value)};
  return input;
});
const cats=Object.entries(names).map(([key,name])=>{
  const b=text('button',name);b.className='item';b.append(text('span',''));
  b.onclick=()=>{const start=list.findIndex(s=>s.category===key);go(start)};
  elem('groups').append(b);
  return {key,b};
});
for (const [i,row] of list.entries()) elem('picker').append(new Option(row.id,''+i));
function saveFile(filename, data) {
  const file=new Blob([JSON.stringify(data,null,2)+'\n'],{type:'application/json'});
  const link=text('a','');link.href=URL.createObjectURL(file);link.download=filename;
  document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}
function template() {
  saveFile('Verso-30.json',{format:'verso-review-1',rows:list.map(({id,source,title,before,after})=>({id,source,title,before,after,translation:null}))});
}
elem('template').onclick=template;elem('download').onclick=template;
function chosen() {return run.filter(x=>x.vote).length}
function sameTranslation(row) {
  const left=row.baseline.trim();
  return left.length>0 && left===row.candidate.trim();
}
function refresh() {
  const blind=mode==='blind', total=list.length;
  for(const {key,b} of cats){
    b.setAttribute('aria-current',String(list[index].category===key));
    const size=list.filter(r=>r.category===key).length;
    b.lastChild.textContent=blind?run.filter((r,i)=>r.vote&&list[i].category===key).length+' / '+size:size+' 条';
  }
  if(!blind) return;
  const rated=chosen(), done=rated===total;
  show('progressLabel','已评 '+rated+' / '+total);
  elem('reveal').disabled=!done;
  show('advance',done?'揭晓版本':'下一条未评');
  const current=run[index];
  show('note',done?'揭晓前仍可改变判断。':current.vote?'已记录这条判断。':'可以跳过，稍后再评。');
  for(const b of buttons)b.setAttribute('aria-pressed',String(b.dataset.vote===current.vote));
  for(const c of chips)c.checked=current.issues.includes(c.value);
}
function go(i, scroll=false) {
  const item=list[i];
  if(!item)return;
  index=i;
  const blind=mode==='blind',result=mode==='result';
  elem('back').disabled=!i;elem('forward').disabled=i===list.length-1;elem('picker').value=String(i);
  show('position',String(i+1).padStart(2,'0')+' / '+list.length);
  show('topic',names[item.category]+'　·　'+item.title);
  show('source',item.source);
  show('focus',item.focus+'。');
  show('before',item.before?'前文　'+item.before:'');hide('before',!item.before);
  show('after',item.after?'后文　'+item.after:'');hide('after',!item.after);
  elem('context').open=item.category==='youtube'||item.category==='ui';
  elem('reference').open=false;
  hide('reference',blind);
  show('translation',blind?'':item.reference);
  show('required',blind||!item.terms.length?'':'重点术语　'+item.terms.join('、'));
  hide('compare',!blind&&!result);
  for(const id of ['ratings','choice','reasons','nextLine'])hide(id,!blind);
  hide('voteLog',!result);hide('nextLow',!result||elem('low').disabled);
  if(blind||result){
    const row=run[i];
    for(const [id,code,letter] of [['left',row.a,'A'],['right',row.b,'B']]){
      show(id+'Title',result?(code==='baseline'?'基线版':'候选版')+' · '+letter:'译文 '+letter);
      const value=row[code];
      show(id,value.trim()?value:'未返回译文');
      elem(id).classList.toggle('missing',!value.trim());
    }
    show('voteLog',result?'本条判断　'+resultNames[winner(row)]+(row.issues.length?'　·　'+row.issues.join(' / '):''):'');
    const identical=sameTranslation(row),missing=!row.baseline.trim()&&!row.candidate.trim();
    show('choice',missing?'两份均未返回译文。':identical?'两份译文相同，是否合格？':'哪份译文更好？');
    for(const button of buttons)button.disabled=button.dataset.vote==='equal'?(!row.baseline.trim()||!row.candidate.trim()):
      button.dataset.vote==='neither'?false:identical||missing||!row[row[button.dataset.vote]].trim();
  }else{show('left','');show('right','');show('voteLog','')}
  refresh();
  if(scroll){elem('current').scrollIntoView({block:'start'});elem('current').focus({preventScroll:true})}
}
function switchMode(next) {
  if(loading)return;
  mode=next;document.body.dataset.mode=next;
  hide('embedded', !pair || next!=='read');
  const active=next==='blind'||next==='result';
  if(!active){
    run=null;
    for(const key of ['baseline','candidate'])elem(key).value='';
    for(const button of buttons)button.setAttribute('aria-pressed','false');
    for(const chip of chips)chip.checked=false;
    elem('reveal').disabled=true;
    show('progressLabel','');show('note','');
    show('error','');show('summary','');elem('stats').replaceChildren();
  }
  show('heading',titles[next][0]);show('description',titles[next][1]);
  hide('viewer',next==='import');hide('loadPane',next!=='import');hide('finished',next!=='result');
  hide('progress',next!=='blind');hide('reset',!active);hide('download',next!=='read');hide('confirm',true);
  document.querySelector('nav').hidden=active;
  elem('read').setAttribute('aria-pressed',String(next==='read'));
  elem('import').setAttribute('aria-pressed',String(next==='import'));
  go(next==='blind'?0:index);
  window.scrollTo(0,0);
}
function change(next) {
  if(loading||next===mode)return;
  if(run){destination=next;hide('confirm',false);elem('cancel').focus();return}
  switchMode(next);
}
elem('cancel').onclick=()=>{hide('confirm',true);elem('reset').focus()};
elem('discard').onclick=()=>{switchMode(destination);elem('read').focus()};
elem('reset').onclick=()=>change('read');
elem('read').onclick=()=>change('read');elem('import').onclick=()=>change('import');
elem('back').onclick=()=>go(index-1);elem('forward').onclick=()=>go(index+1);
elem('picker').onchange=e=>go(Number(e.target.value));
for(const b of buttons)b.onclick=()=>{if(mode!=='blind')return;run[index].vote=b.dataset.vote;refresh()};
function nextPending(){
  if(mode!=='blind')return;
  for(let step=1;step<=run.length;step++){
    const i=(index+step)%run.length;
    if(!run[i].vote){go(i,true);return}
  }
  reveal();
}
elem('advance').onclick=nextPending;
function winner(row){return row.vote==='a'||row.vote==='b'?row[row.vote]:row.vote}
function resultData(){
  const rows=run.map((row,i)=>({id:list[i].id,judgment:winner(row),issues:row.issues}));
  const counts=Object.fromEntries(Object.keys(resultNames).map(key=>[key,rows.filter(row=>row.judgment===key).length]));
  return {format:'verso-review-result-1',counts,identical:run.filter(sameTranslation).length,
    missing:{baseline:run.filter(r=>!r.baseline.trim()).length,candidate:run.filter(r=>!r.candidate.trim()).length},rows};
}
function needsFix(r){return ['baseline','neither'].includes(winner(r))||r.issues.length>0}
function reveal(){
  if(mode!=='blind'||chosen()!==run.length)return;
  const {counts,identical,missing}=resultData();
  elem('stats').replaceChildren(...Object.entries(counts).map(([k,n])=>{
    const el=text('div','');el.append(text('span',resultNames[k]),text('b',n));return el
  }));
  const flagged=run.filter(needsFix).length;
  show('summary','两份译文相同 '+identical+' 条。基线缺失 '+missing.baseline+' 条，候选版缺失 '+missing.candidate+' 条。优先复核候选版落后、两份都需改或有问题标签的 '+flagged+' 条。');
  elem('low').disabled=!flagged;show('low','查看待改样本（'+flagged+'）');
  switchMode('result');
}
elem('reveal').onclick=reveal;
elem('save').onclick=()=>{if(mode==='result')saveFile('Verso-30-评阅结果.json',resultData())};
elem('low').onclick=()=>{
  if(mode!=='result')return;
  const flagged=run.map((r,i)=>needsFix(r)?i:-1).filter(i=>i>=0);
  if(flagged.length)go(flagged.find(i=>i>index)??flagged[0],true);
};
async function readRows(file,label){
  const fail=message=>{throw new Error(label+'　'+message)};
  if(!file)fail('请先选择文件。');
  if(file.size>8*1024*1024)fail('文件超过 8 MB，请换用样本模板。');
  let parsed;
  try{parsed=JSON.parse((await file.text()).replace(/^\uFEFF/,''))}catch{fail('无法读取 JSON，请检查文件。')}
  const report=parsed?.mode==='live'&&Array.isArray(parsed.batches);
  if(!report&&!(parsed?.format==='verso-review-1'&&Array.isArray(parsed.rows)))fail('需要评测报告或本页的样本模板。');
  if(report&&parsed.batches.some(b=>!Array.isArray(b?.rows)))fail('评测报告缺少分组数据。');
  if(!report&&parsed.rows.length!==list.length)fail('样本模板应包含完整的 '+list.length+' 条记录。');
  const rows=report?parsed.batches.flatMap(b=>b.rows.map((row,i)=>({
    id:row?.id,source:row?.source,translation:row?.translation,title:b.title,
    before:b.rows[i-1]?.source??'',after:b.rows[i+1]?.source??''
  }))):parsed.rows;
  const ids=new Map();
  for(const r of rows){
    if(typeof r?.id!=='string'||ids.has(r.id))fail('存在缺失或重复的样本编号。');
    ids.set(r.id,r);
  }
  return list.map(s=>{
    const r=ids.get(s.id);
    if(!r||r.source!==s.source)fail(s.id+' 缺少原文或原文与样本不符。');
    if(r.title!==s.title||r.before!==s.before||r.after!==s.after)fail(s.id+' 的上下文与样本不符。');
    if(typeof r.translation!=='string')fail('请填写 '+s.id+' 的 translation 字段。');
    return r.translation;
  });
}
elem('start').onclick=async()=>{
  if(mode!=='import'||loading)return;
  loading=true;show('error','');
  const controls=['start','candidate','baseline','read','import'].map(elem);
  controls.forEach(n=>n.disabled=true);
  try{
    const left=await readRows(elem('baseline').files[0],'基线版');
    const right=await readRows(elem('candidate').files[0],'候选版');
    loadPair(left,right);
  }catch(error){show('error',error.message)}
  finally{loading=false;controls.forEach(n=>n.disabled=false)}
  if(run){for(const id of ['baseline','candidate'])elem(id).value='';switchMode('blind')}
};
function loadPair(left,right) {
    const sides=list.map((_,i)=>i%2===0);
    for(let i=sides.length-1;i>0;i--){
      const j=Math.floor(Math.random()*(i+1));
      [sides[i],sides[j]]=[sides[j],sides[i]];
    }
    run=list.map((_,i)=>({baseline:left[i],candidate:right[i],a:sides[i]?'baseline':'candidate',b:sides[i]?'candidate':'baseline',issues:[],vote:''}));
}
elem('tryPair').onclick=()=>{
  if(!pair||mode!=='read')return;
  loadPair(...pair);
  switchMode('blind');
};
elem('nextLow').onclick=elem('low').onclick;
elem('current').tabIndex=-1;
switchMode('read');
})();
