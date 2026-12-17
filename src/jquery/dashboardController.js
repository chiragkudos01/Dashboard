
import DOMPurify from 'dompurify';
import { connectTasks } from '../database/tasks.js';
import { getById } from './dom.js';
import { mountStatusPicker } from './statusPicker.js';

export function initializeDashboard(root) {
const document=root.ownerDocument,window=document.defaultView;
const $=id=>getById(root,id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const clean=h=>DOMPurify.sanitize(h,{ALLOWED_TAGS:['b','strong','i','em','u','s','strike','a','img','ul','ol','li','p','div','br','hr','pre','code','blockquote','h2','h3'],ALLOWED_ATTR:['href','src','alt']});
const money=n=>new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR',maximumFractionDigits:2}).format(n||0);
const iso=d=>d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
const categoryFilterKey=t=>{const c=(t.cat||'').trim();return c?'category:'+c.toLowerCase():'uncategorized'};
const days=d=>Math.round((new Date(d+'T00:00')-new Date(iso(new Date())+'T00:00'))/864e5);
const near=d=>days(d)>=0&&days(d)<=3;
const reminderText=(task,item)=>{
  const n=days(item.date),when=n<0?`overdue (due ${-n} day${n<-1?'s':''} ago)`:n===0?'due today':`due in ${n} day${n===1?'':'s'}`;
  return item.type==='project'?`${task.name} project ${n<0?'is ':''}${when}`:`${task.name} project has ${item.title} ${when}`;
};
const mark=(s,overdue=false)=>`<span class="due${overdue?' overdue':''}" role="img" aria-label="${s}" title="${s}"></span>`;
const due=t=>{
  if(t.status==='Closed')return'';
  if(t.duedate&&days(t.duedate)<0)return mark('Project overdue',true);
  if((t.subs||[]).some(s=>!s.done&&s.date&&days(s.date)<0))return mark('Subtask overdue',true);
  if(near(t.duedate)){const n=days(t.duedate);return mark(n?`Due in ${n} day${n>1?'s':''}`:'Due today')}
  return(t.subs||[]).some(s=>!s.done&&near(s.date))?mark('Subtask due soon'):'';
};
const HUES=[265,25,195,330,215,0,45,295,175,240];
const nextHue=m=>HUES.find(h=>![...m.values()].includes(h))??(m.size*137)%360;
function hues(){
  const m=new Map(),list=tasks.filter(t=>t.cat).sort((a,b)=>a.id<b.id?-1:1);
  for(const t of list){const k=t.cat.toLowerCase();if(t.hue!=null&&!m.has(k))m.set(k,+t.hue)}
  for(const t of list){const k=t.cat.toLowerCase();if(!m.has(k))m.set(k,nextHue(m))}
  return m;
}
const categoryHue=(c,hue)=>hue??hues().get(c.toLowerCase())??nextHue(hues());
const tag=(c,hue)=>c?`class="tag" style="--h:${categoryHue(c,hue)}"`:'';
const canon=v=>{v=v.trim();return tasks.find(t=>(t.cat||'').toLowerCase()===v.toLowerCase())?.cat||v};
const SH={'Pending':45,'Discovery':265,'In progress':215,'On hold':25,'Closed':150};
const statusOf=t=>Object.hasOwn(SH,t?.status)?t.status:'Pending';
const stTag=t=>`class="tag" style="--h:${SH[statusOf(t)]}"`;
const statusPicker=mountStatusPicker(root,{colors:SH,statusTag:status=>stTag({status}),escape:esc});
const dueText=d=>d?'Due '+new Date(d+'T00:00').toLocaleDateString('en-IN',{dateStyle:'medium'}):'No due date';
let tasks=[],month=new Date(),editing=null,filter='',reminderItems=[],reminderIndex=0,reminderSignature='',reminderTimer=null,reminderTransitionTimer=null;
month.setDate(1);
const dateDisplay=value=>value?`${value.slice(8,10)}/${value.slice(5,7)}/${value.slice(0,4)}`:'dd/mm/yyyy';
function setDateField(input,value){
  input.value=value||'';
  const field=input.closest('.date-field');
  if(field){
    field.classList.toggle('empty',!input.value);
    field.querySelector('.date-display').textContent=dateDisplay(input.value);
  }
}
function syncDateField(event){
  if(event.target.matches('.date-field input[type="date"]')){
    const field=event.target.closest('.date-field');
    field.classList.toggle('empty',!event.target.value);
    field.querySelector('.date-display').textContent=dateDisplay(event.target.value);
  }
}
function openDatePicker(event){
  const input=event.target.closest('.date-field input[type="date"]');
  if(!input||typeof input.showPicker!=='function')return;
  event.preventDefault();
  input.focus({preventScroll:true});
  input.showPicker();
}
root.addEventListener('input',syncDateField);
root.addEventListener('change',syncDateField);
root.addEventListener('pointerdown',openDatePicker);
function reminderButton(item,next=false){
  const text=reminderText(item.task,item),overdue=days(item.date)<0;
  return `<button type="button" class="reminder" data-reminder-id="${esc(item.task.id)}"${item.type==='subtask'?` data-reminder-sub-id="${esc(item.id)}"`:''} aria-label="${esc(text)}"${next?' aria-hidden="true" tabindex="-1"':''}><svg class="reminder-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 22a2 2 0 0 0 2-2h-4a2 2 0 0 0 2 2Zm6-6v-5a6 6 0 0 0-4.5-5.82V4a1.5 1.5 0 0 0-3 0v1.18A6 6 0 0 0 6 11v5l-2 2v1h16v-1l-2-2Z"/></svg>${overdue?mark('Overdue',true):''}<span class="reminder-date ${overdue?'overdue':''}">${esc(text)}</span></button>`;
}
function showReminder(){
  const current=reminderItems[reminderIndex];
  const next=reminderItems[(reminderIndex+1)%reminderItems.length];
  $('reminders').hidden=false;
  $('reminders').innerHTML=reminderItems.length>1
    ?`<div class="reminder-track">${reminderButton(current)}${reminderButton(next,true)}</div>`
    :reminderButton(current);
}
function advanceReminder(){
  const track=$('reminders').querySelector('.reminder-track');
  if(!track)return;
  track.classList.add('scrolling');
  const duration=window.matchMedia('(prefers-reduced-motion: reduce)').matches?0:600;
  reminderTransitionTimer=window.setTimeout(()=>{
    reminderIndex=(reminderIndex+1)%reminderItems.length;
    reminderTransitionTimer=null;
    showReminder();
  },duration);
}
function updateReminders(items){
  const signature=JSON.stringify(items.map(({task,type,id,title,date})=>[task.id,task.name,type,id,title,date]));
  reminderItems=items;
  if(signature===reminderSignature)return;
  reminderSignature=signature;
  reminderIndex=0;
  if(reminderTimer!==null){window.clearInterval(reminderTimer);reminderTimer=null}
  if(reminderTransitionTimer!==null){window.clearTimeout(reminderTransitionTimer);reminderTransitionTimer=null}
  if(!items.length){
    $('reminders').innerHTML='';
    $('reminders').hidden=true;
    return;
  }
  showReminder();
  if(items.length>1)reminderTimer=window.setInterval(advanceReminder,6000);
}
const ready=connectTasks({
  onTasks:loaded=>{tasks=loaded;render()}
}).catch(error=>{
  console.error('Task data could not be loaded.',error);
  throw error;
});
ready.catch(()=>{});

function render(){
  const reminders=tasks.flatMap(task=>{
    if(statusOf(task)==='Closed')return [];
    const dueItems=[
      ...(task.duedate?[{type:'project',date:task.duedate}]:[]),
      ...(task.subs||[]).filter(item=>!item.done&&item.date).map(item=>({type:'subtask',id:item.id,title:item.title||item.text||'Subtask',date:item.date}))
    ];
    return dueItems.filter(item=>days(item.date)<=7).map(item=>({...item,task}));
  }).sort((a,b)=>a.date.localeCompare(b.date)||a.task.name.localeCompare(b.task.name));
  updateReminders(reminders);

  const names=new Map();
  for(const t of tasks){const c=(t.cat||'').trim();names.set(categoryFilterKey(t),c||'No category')}
  if(!names.has(filter))filter='';
  $('filter').innerHTML='<option value="">All project categories</option>'+[...names].map(([k,n])=>`<option value="${esc(k)}">${esc(n)}</option>`).join('');
  $('filter').value=filter;
  
  
  $('month').textContent=month.toLocaleDateString('en-IN',{month:'long',year:'numeric'});
  const y=month.getFullYear(),m=month.getMonth(),today=iso(new Date());
  let h=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(d=>`<div class="dow">${d}</div>`).join('');
  const lead=month.getDay(),daysInMonth=new Date(y,m+1,0).getDate();
  for(let i=0;i<Math.ceil((lead+daysInMonth)/7)*7;i++){
    const n=i-lead+1;
    if(n<1||n>daysInMonth){h+='<div class="blank"></div>';continue}
    const d=iso(new Date(y,m,n));
    const entries=[];
    tasks.filter(t=>!filter||categoryFilterKey(t)===filter).forEach(t=>{
      const projectDate=t.duedate||t.date;
      if(projectDate===d)entries.push({type:'project',task:t,title:t.name});
      if(statusOf(t)!=='Closed')for(const sub of t.subs||[]){
        if(!sub.done&&sub.date===d)entries.push({type:'subtask',task:t,title:sub.title||sub.text||'Subtask',sub});
      }
    });
    h+=`<div class="day ${d===today?'today':''}" data-d="${d}"><button class="num" aria-label="Add task on ${d}">${n}</button><ul class="t">`+
      entries.map(entry=>{
        const t=entry.task;
        const label=entry.type==='subtask'?`${entry.title} - ${t.name}`:entry.title;
        const subMark=entry.type==='subtask'
          ? days(entry.sub.date)<0?mark('Subtask overdue',true):mark(days(entry.sub.date)===0?'Subtask due today':`Subtask due in ${days(entry.sub.date)} day${days(entry.sub.date)>1?'s':''}`)
          :'';
        return `<li><button ${tag(t.cat,t.hue)} data-id="${esc(t.id)}"${entry.type==='subtask'?` data-sub-id="${esc(entry.sub.id)}"`:''} title="${esc((t.cat||'No label')+', '+money(t.price)+(t.paid?', Paid':''))}">${esc(label)}${entry.type==='project'?due(t):subMark}</button></li>`;
      }).join('')+'</ul></div>';
  }
  $('cal').innerHTML=h;
  renderList();
}

function view(p){
  $('calview').hidden=p;$('projview').hidden=!p;
  $('vc').setAttribute('aria-pressed',!p);$('vp').setAttribute('aria-pressed',p);
}
function layout(c){
  $('list').className=c;$('g').setAttribute('aria-pressed',c==='grid');$('l').setAttribute('aria-pressed',c==='rows');
  try{localStorage.setItem('layout',c)}catch(e){}
}
function showLinks(){
  $('links').innerHTML=[...$('ed').querySelectorAll('a[href^="http"]')].map(a=>`<div><a href="${esc(a.href)}" target="_blank" rel="noopener">${esc(a.href)}</a></div>`).join('');
}
let subs=[];
function richToolbar(label='Description'){
  return `<div class="rich-tools" role="toolbar" aria-label="${label} formatting"><button type="button" data-rich-command="undo" aria-label="Undo">↶</button><button type="button" data-rich-command="redo" aria-label="Redo">↷</button><select data-rich-block aria-label="Text style"><option value="p">Paragraph</option><option value="h2">Heading 2</option><option value="h3">Heading 3</option><option value="blockquote">Quote</option><option value="pre">Code block</option></select><button type="button" data-rich-command="bold" aria-label="Bold"><b>B</b></button><button type="button" data-rich-command="italic" aria-label="Italic"><i>I</i></button><button type="button" data-rich-command="underline" aria-label="Underline"><u>U</u></button><button type="button" data-rich-command="strikeThrough" aria-label="Strikethrough"><s>S</s></button><button type="button" data-rich-command="formatBlock" data-rich-value="pre" aria-label="Code block">&lt;&gt;</button><button type="button" data-rich-command="insertHorizontalRule" aria-label="Horizontal rule">―</button><button type="button" data-rich-command="insertUnorderedList" aria-label="Bulleted list">• List</button><button type="button" data-rich-command="insertOrderedList" aria-label="Numbered list">1. List</button><button type="button" data-rich-link-toggle>Link</button><button type="button" data-rich-image-open>Image</button><input type="file" accept="image/*" data-rich-image hidden><span class="rich-link" hidden><input type="url" data-rich-url placeholder="https://"><button type="button" data-rich-link-insert>Insert link</button></span></div>`;
}
function subRichEditor(desc){
  return `<div class="rich-editor-shell">${richToolbar('Subtask description')}<div class="rich-editor-content" data-rich-editor data-sub-editor data-f="desc" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Subtask description" data-placeholder="Description">${clean(desc||'')}</div></div>`;
}
function projectRichEditor(desc){
  return `<div class="rich-editor-shell">${richToolbar('Project description')}<div class="rich-editor-content" data-rich-editor data-project-editor contenteditable="true" role="textbox" aria-multiline="true" aria-label="Project description" data-placeholder="Write the details here…">${clean(desc||'')}</div></div>`;
}
function subRichPreview(desc){
  return `<div class="sub-description-preview" data-sub-description tabindex="0" role="button" aria-label="Edit subtask description">${clean(desc||'')||'<span class="sub-desc-placeholder">Click to add a description</span>'}</div>`;
}
$('ed-tools').innerHTML=richToolbar('Project description');
$('sdesc-tools').innerHTML=richToolbar('Subtask description');
function renderSubs(){
  const readonly=editing?.accessRole==='viewer';
  const previewEditable=viewing&&!readonly;
  $('splus').hidden=readonly;
  $('sub-divider').hidden=!subs.length;
  $('subs').innerHTML=[...subs].sort((a,b)=>b.date.localeCompare(a.date)).map(s=>`<details class="item" data-id="${esc(s.id)}" ${opened.has(s.id)?'open':''}><summary><span ${readonly?'':'data-subtitle tabindex="0" title="Click to edit"'}>${esc(s.title||s.text||'Untitled')}</span> ${!s.done&&s.date&&days(s.date)<0?mark('Subtask overdue',true):!s.done&&near(s.date)?mark('Due soon'):''}<span class="pill ${s.done?'closed':''}">${s.done?'Closed':'In progress'}</span><small>${dueText(s.date)}</small></summary>${readonly?`<div class="sub-readonly">${clean(s.desc||'')}<small>Due date: ${esc(s.date||'Not set')}</small></div>`:`<div class="sub">${previewEditable?subRichPreview(s.desc):subRichEditor(s.desc)}<label class="sdue"><span>Due date</span><span class="date-field ${s.date?'':'empty'}"><input type="date" lang="en-GB" data-f="date" value="${esc(s.date)}"><span class="date-display" aria-hidden="true">${dateDisplay(s.date)}</span></span></label><label class="sstatus"><span>Status</span><select data-f="done" aria-label="Status"><option value="">In progress</option><option value="1" ${s.done?'selected':''}>Closed</option></select></label><button type="button" data-rm>Remove</button></div>`}<small class="sub-created">Created date ${s.createdAt?new Date(s.createdAt).toLocaleDateString('en-GB'):'not recorded'}</small></details>`).join('');
  $('subs').querySelectorAll('.item').forEach(el=>el.ontoggle=()=>opened[el.open?'add':'delete'](el.dataset.id));
}
const opened=new Set();
function addSub(){
  const title=$('stext').value.trim(),desc=clean($('sdesc').innerHTML);if(!title&&!$('sdesc').textContent.trim()&&!$('sdesc').querySelector('img'))return;
  subs.push({id:Date.now().toString(36)+Math.random().toString(36).slice(2,6),createdAt:Date.now(),date:$('sdate').value,title:title||'Untitled',desc,done:!!$('sstat').value});
  $('stext').value=$('sdesc').innerHTML=$('sstat').value='';form(false);renderSubs();persist();
}
$('sadd').onclick=addSub;
function form(show){$('sform').hidden=!show;$('splus').querySelector('.feedback-icon').textContent=show?'×':'+'}
$('splus').onclick=e=>{
  e.preventDefault();
  const show=$('sform').hidden;
  form(show);
  if(show)$('stext').focus();else $('stext').value=$('sdesc').innerHTML=$('sstat').value='';
};
$('stext').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();addSub()}};
const sub=el=>subs.find(s=>s.id===el.closest('.item').dataset.id);
function editSubTitle(title){
 if(editing?.accessRole==='viewer')return;
  const item=title.closest('.item'),s=sub(title),previous=s.title||s.text||'Untitled';
  item.open=true;opened.add(s.id);
  const input=document.createElement('input');
  input.className='sub-title-editor';input.value=previous;input.setAttribute('aria-label','Subtask title');
  input.onmousedown=e=>{e.preventDefault();e.stopPropagation()};
  input.onclick=e=>{e.preventDefault();e.stopPropagation()};
  input.onkeydown=e=>{
    if(e.key==='Enter'){e.preventDefault();e.stopPropagation();input.blur()}
    if(e.key==='Escape'){e.preventDefault();e.stopPropagation();input.dataset.cancel='true';input.blur()}
  };
  input.onblur=()=>{
    if(input.dataset.cancel!=='true'){s.title=input.value.trim()||'Untitled';s.text='';persist()}
    opened.add(s.id);renderSubs();
  };
  title.replaceWith(input);input.focus();input.select();
}
function editSubDescription(preview){
  if(editing?.accessRole==='viewer')return;
  const s=sub(preview),wrapper=document.createElement('div');
  wrapper.innerHTML=subRichEditor(s.desc);
  const editor=wrapper.firstElementChild;
  preview.replaceWith(editor);
  const field=editor.querySelector('[data-sub-editor]');
  field.focus();
  const caret=document.createRange();
  caret.selectNodeContents(field);caret.collapse(false);
  const selection=getSelection();
  selection.removeAllRanges();selection.addRange(caret);
  richRanges.set(field,caret.cloneRange());
}
function editProjectTitle(title){
  if(editing?.accessRole==='viewer')return;
  const original=editing.name,input=document.createElement('input');
  input.className='inline-project-title';
  input.value=original;
  input.maxLength=120;
  input.setAttribute('aria-label','Project title');
  input.onkeydown=e=>{
    if(e.key==='Enter'){e.preventDefault();e.stopPropagation();input.blur()}
    if(e.key==='Escape'){e.preventDefault();e.stopPropagation();input.dataset.cancel='true';input.blur()}
  };
  input.onblur=()=>{
    const name=input.dataset.cancel==='true'?original:input.value.trim()||original;
    editing.name=name;
    const heading=document.createElement('h2');
    heading.id='dtitle';heading.dataset.e='name';heading.tabIndex=0;
    heading.title='Click to edit project title';heading.textContent=name;
    input.replaceWith(heading);
    if(name!==original)persist();
  };
  title.replaceWith(input);input.focus();input.select();
}
function editProjectDescription(preview){
  if(editing?.accessRole==='viewer')return;
  preview.classList.remove('clamp');
  preview.innerHTML=projectRichEditor(editing.body||'');
  $('more').hidden=true;
  const editor=preview.querySelector('[data-project-editor]');
  editor.focus();
  const caret=document.createRange();
  caret.selectNodeContents(editor);caret.collapse(false);
  const selection=getSelection();
  selection.removeAllRanges();selection.addRange(caret);
  richRanges.set(editor,caret.cloneRange());
}
$('subs').oninput=e=>{
  const f=e.target.dataset.f;if(!f)return;
  const s=sub(e.target);
  if(f==='done'){s.done=!!e.target.value;renderSubs();persist()}
  else if(f==='desc')s.desc=clean(e.target.innerHTML);
  else{
    s[f]=e.target.value;const item=e.target.closest('.item'),head=item.querySelector('summary');
    if(f==='date'){head.querySelector('small').textContent=dueText(s.date);head.querySelector('.due')?.remove();if(!s.done&&s.date&&days(s.date)<0)head.querySelector('span').insertAdjacentHTML('afterend',mark('Subtask overdue',true));else if(!s.done&&near(s.date))head.querySelector('span').insertAdjacentHTML('afterend',mark('Due soon'))}
  }
};
$('subs').onfocusout=e=>{if(e.target.matches('[data-sub-editor]'))persist()};
$('sdesc').onkeydown=e=>{if(e.key==='Enter'&&e.ctrlKey){e.preventDefault();addSub()}};
$('subs').onkeydown=e=>{
  if((e.key==='Enter'||e.key===' ')&&e.target.matches('[data-subtitle],[data-sub-description]')){
    e.preventDefault();
    e.stopPropagation();
    if(e.target.matches('[data-subtitle]'))editSubTitle(e.target);
    else editSubDescription(e.target);
  }
};
$('subs').onclick=e=>{
  const description=e.target.closest('[data-sub-description]');
  if(description){e.preventDefault();e.stopPropagation();editSubDescription(description);return}
  const title=e.target.closest('[data-subtitle]');
  if(title){
    e.preventDefault();e.stopPropagation();
    editSubTitle(title);return;
  }
  const b=e.target.closest('[data-rm]');if(b){const s=sub(b);subs=subs.filter(x=>x!==s);renderSubs();persist()}
};
function focusSubtask(id){
  if(!id)return;
  requestAnimationFrame(()=>{
    const item=[...$('subs').querySelectorAll('.item')].find(el=>el.dataset.id===id);
    if(!item)return;
    item.open=true;
    opened.add(id);
    item.scrollIntoView({block:'center',behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
    item.classList.remove('sub-focus');
    void item.offsetWidth;
    item.classList.add('sub-focus');
    window.setTimeout(()=>item.classList.remove('sub-focus'),1800);
  });
}
function open(t,subtaskId){
  editing=t;
  subs=(t?.subs||[]).map(s=>({...s}));
  setDateField($('sdate'),'');$('stext').value=$('sdesc').innerHTML=$('sstat').value='';opened.clear();if(subtaskId)opened.add(subtaskId);form(false);renderSubs();
  $('dtitle').textContent=t?'Edit task':'New task';
  for(const f of['name','cat','price'])$(f).value=t?.[f]??'';
  $('paid').checked=!!t?.paid;
  root.querySelectorAll('.menu').forEach(m=>m.hidden=true);
  const created=t?.date||iso(new Date());
  const creatorName=t?.creatorName||root.dataset.userName||'Unknown user';
  $('createdDate').innerHTML=`Task is created by <strong>${esc(creatorName)}</strong> on ${created.split('-').reverse().join('/')}`;
  statusPicker.set(statusOf(t));
  setDateField($('duedate'),t?(t.duedate||''):iso(new Date()));
  $('ed').innerHTML=clean(t?.body||'');
  richRanges.delete($('ed'));richRanges.delete($('sdesc'));
  root.querySelectorAll('[data-rich-command]').forEach(b=>b.removeAttribute('aria-pressed'));
  $('err').textContent='';
  $('del').hidden=!t;$('del').textContent='Delete';
  showLinks();$('vdel').textContent='Delete';
  $('vdel').hidden=!t||t.accessRole!=='owner';
  if(!$('dlg').open)$('dlg').showModal();
  setMode(!!t);
  focusSubtask(subtaskId);
}
let viewing=false,queue=Promise.resolve();
function setMode(v){
  viewing=v;
  const readonly=v&&editing?.accessRole==='viewer';
  $('form').hidden=v;$('foot').hidden=v||readonly;$('view').hidden=$('side').hidden=!v;
  if(v)$('side').append($('fbh'));else $('fb').insertBefore($('fbh'),$('sform'));
  $('del').hidden=!editing||editing.accessRole!=='owner';
  $('vdel').hidden=!editing||editing.accessRole!=='owner';
  $('wrap').className=v?'read':'';
  $('dtitle').textContent=v?editing.name:editing?'Edit task':'New task';
  if(v){fill();renderSubs()}else{$('dtitle').removeAttribute('title');renderSubs();$('name').focus()}
}
function measure(){if($('vbody').className==='clamp')$('more').hidden=$('vbody').scrollHeight<=$('vbody').clientHeight+2}
function linkify(el){
  const walk=document.createTreeWalker(el,NodeFilter.SHOW_TEXT),nodes=[];
  while(walk.nextNode())if(!walk.currentNode.parentElement.closest('a'))nodes.push(walk.currentNode);
  for(const n of nodes){
    const parts=n.data.split(/(https?:\/\/[^\s<>]+)/);if(parts.length<2)continue;
    n.replaceWith(...parts.map((p,i)=>{if(!(i%2))return p;const a=document.createElement('a');a.href=a.textContent=p;return a}));
  }
}
function renderViewLabels(){
  const status=statusOf(editing),category=editing.cat||'',categoryStyle=category?`style="--h:${categoryHue(category,editing.hue)}"`:'';
  const editControls=editing.accessRole==='viewer'?'':'data-inline-status';
  const categoryControl=editing.accessRole==='viewer'?'':'data-inline-category';
  $('vlabels').innerHTML=
    `<div class="vlabel"><span class="vlabel-title">Project status</span><button type="button" class="vlabel-button vstatus" ${editControls} aria-haspopup="menu" aria-expanded="false" style="--h:${SH[status]}" aria-label="Project status"><span class="vlabel-dot"></span>${esc(status)}</button></div>`+
    `<div class="vlabel"><span class="vlabel-title">Project category</span><button type="button" class="vlabel-button vcategory" ${categoryControl} ${categoryStyle}>${esc(category||'+ Add category')}</button></div>`;
}
function renderViewMeta(){
  const canEdit=editing.accessRole!=='viewer';
  const fmt=d=>new Date(d+'T00:00').toLocaleDateString('en-IN',{dateStyle:'medium'});
  const priceAttrs=canEdit?'data-inline-price role="button" tabindex="0" aria-label="Edit project price"':'';
  const dateAttrs=canEdit?'data-inline-duedate role="button" tabindex="0" aria-label="Edit project due date"':'';
  $('vmeta').innerHTML=
    `<span class="price-pill" ${priceAttrs}>${money(editing.price)}</span>`+
    `<label class="paid-toggle"><input type="checkbox" data-inline-paid ${editing.paid?'checked':''} ${canEdit?'':'disabled'}> Paid</label>`+
    `<span ${dateAttrs}>${editing.duedate?'Due '+fmt(editing.duedate)+due({duedate:editing.duedate,status:editing.status}):'+ Add due date'}</span>`;
}
function editInlineStatus(button){
  const label=button.closest('.vlabel');
  let menu=label.querySelector('.inline-status-menu');
  if(menu){
    menu.remove();button.setAttribute('aria-expanded','false');return;
  }
  menu=document.createElement('div');
  menu.className='inline-status-menu';
  menu.setAttribute('role','menu');
  menu.innerHTML=Object.keys(SH).map(status=>
    `<button type="button" role="menuitemradio" aria-checked="${status===statusOf(editing)}" data-inline-status-option="${esc(status)}"><span class="tag" style="--h:${SH[status]}">${esc(status)}</span></button>`
  ).join('');
  label.append(menu);
  button.setAttribute('aria-expanded','true');
  menu.querySelector('[aria-checked="true"]').focus();
}
function editInlineCategory(button){
  const wrapper=document.createElement('div');
  wrapper.className='inline-category';
  const input=document.createElement('input');
  input.className='vlabel-button vcategory';
  input.value=editing.cat||'';
  input.maxLength=40;
  input.setAttribute('aria-label','Project category');
  input.setAttribute('aria-expanded','true');
  input.style.setProperty('--h',editing.cat?categoryHue(editing.cat,editing.hue):0);
  const menu=document.createElement('div');
  menu.className='inline-category-menu';
  menu.setAttribute('role','listbox');
  wrapper.append(input,menu);
  button.replaceWith(wrapper);
  const renderOptions=()=>{
    const query=input.value.trim().toLowerCase();
    const categories=[...new Set(tasks.map(task=>(task.cat||'').trim()).filter(Boolean))];
    const matches=categories.filter(category=>category.toLowerCase().includes(query));
    const exact=categories.some(category=>category.toLowerCase()===query);
    menu.innerHTML=matches.map(category=>
      `<button type="button" role="option" data-inline-category-option="${esc(category)}">${esc(category)}</button>`
    ).join('');
    if(query&&!exact)menu.insertAdjacentHTML('beforeend',`<button type="button" role="option" data-inline-category-option="${esc(input.value.trim())}">Add “${esc(input.value.trim())}”</button>`);
    if(!menu.childElementCount)menu.innerHTML='<span class="inline-category-empty">No categories</span>';
  };
  const commit=()=>{
    if(input.dataset.cancel==='true'){renderViewLabels();return}
    const category=canon(input.value);
    if(category!==(editing.cat||'')){
      const known=hues();
      editing.cat=category;
      if(category)editing.hue=known.get(category.toLowerCase())??nextHue(known);
      persist();
    }
    renderViewLabels();
  };
  input.oninput=renderOptions;
  input.onfocus=renderOptions;
  input.onkeydown=e=>{
    if(e.key==='ArrowDown'){e.preventDefault();menu.querySelector('[data-inline-category-option]')?.focus()}
    if(e.key==='Enter'){e.preventDefault();commit()}
    if(e.key==='Escape'){e.preventDefault();input.dataset.cancel='true';input.blur()}
  };
  input.onblur=e=>{
    if(menu.contains(e.relatedTarget))return;
    commit();
  };
  input.focus();input.select();
  renderOptions();
}
function chooseInlineCategory(option){
  const wrapper=option.closest('.inline-category'),input=wrapper.querySelector('input');
  input.value=option.dataset.inlineCategoryOption;
  input.dataset.cancel='';
  input.focus();
  input.blur();
}
function chooseInlineStatus(option){
  editing.status=option.dataset.inlineStatusOption;
  renderViewMeta();
  persist();
  renderViewLabels();
}
function editInlinePrice(chip){
  const input=document.createElement('input');
  input.type='number';input.min='0';input.step='any';input.value=editing.price??0;
  input.className='inline-meta-input';input.setAttribute('aria-label','Project price');
  input.onkeydown=e=>{
    if(e.key==='Enter'){e.preventDefault();input.blur()}
    if(e.key==='Escape'){e.preventDefault();input.dataset.cancel='true';input.blur()}
  };
  input.onblur=()=>{
    if(input.dataset.cancel==='true'){renderViewMeta();return}
    if(!input.checkValidity()){input.reportValidity();input.focus();return}
    const price=input.value===''?0:Number(input.value);
    if(price!==Number(editing.price||0)){editing.price=price;persist()}
    renderViewMeta();
  };
  chip.replaceWith(input);
  input.focus();input.select();
}
function editInlineDueDate(chip){
  const field=document.createElement('span');
  field.className=`date-field inline-meta-date${editing.duedate?'':' empty'}`;
  const input=document.createElement('input');
  input.type='date';input.lang='en-GB';input.value=editing.duedate||'';
  input.setAttribute('aria-label','Project due date');
  const display=document.createElement('span');
  display.className='date-display';display.setAttribute('aria-hidden','true');
  display.textContent=input.value?dateDisplay(input.value):'+ Add due date';
  field.append(input,display);
  let committed=false;
  const finish=()=>{
    if(committed)return;
    committed=true;
    if(input.value!==editing.duedate){editing.duedate=input.value;renderViewMeta();persist()}
    else renderViewMeta();
  };
  input.onchange=finish;
  input.onblur=finish;
  input.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();committed=true;renderViewMeta()}};
  chip.replaceWith(field);
  input.focus();
  if(typeof input.showPicker==='function')input.showPicker();
}
function fill(){
  const t=editing,b=$('vbody');
  $('dtitle').title=t.accessRole==='viewer'?'':'Click to edit project title';
  const client=(t.client||'').trim();
  $('vclient').hidden=!client;
  $('vclient').textContent=client?'for '+client:'';
  renderViewLabels();
  renderViewMeta();
  b.innerHTML=clean(t.body||'')||'<p>No description yet.</p>';linkify(b);
  b.querySelectorAll('a').forEach(a=>{a.target='_blank';a.rel='noopener'});
  b.querySelectorAll('img').forEach(i=>i.onload=measure);
  b.className='clamp';$('more').textContent='Show more';measure();
}
let sharingTask=null,projectShares=[];
function renderShareList(){
  $('shareList').innerHTML=projectShares.length
    ?projectShares.map(share=>`<div class="share-entry"><span>${esc(share.username)} <small>${esc(share.role)}</small></span><button type="button" data-unshare="${esc(share.userId)}" aria-label="Remove access for ${esc(share.username)}">Remove</button></div>`).join('')
    :'<p class="share-empty">This project has not been shared.</p>';
}
async function openShareDialog(task){
  sharingTask=task;
  $('shareEmail').value='';
  $('shareRole').value='viewer';
  $('shareErr').textContent='';
  try{
    const store=await ready;
    projectShares=await store.getShares(sharingTask.id);
    renderShareList();
    $('shareDlg').showModal();
  }catch(error){$('err').textContent='Could not load sharing settings: '+error.message}
}
async function addProjectShare(){
  const email=$('shareEmail').value.trim();
  if(!email){$('shareErr').textContent='Enter the email address for the account.';return}
  try{
    projectShares=await(await ready).shareByEmail(sharingTask.id,email,$('shareRole').value);
    $('shareEmail').value='';
    $('shareErr').textContent='Project shared successfully.';
    renderShareList();
  }catch(error){$('shareErr').textContent='Sharing changes were not saved: '+error.message}
}
$('shareClose').onclick=$('shareDone').onclick=()=>$('shareDlg').close();
$('shareAdd').onclick=addProjectShare;
$('shareList').onclick=e=>{
  const button=e.target.closest('[data-unshare]');
  if(!button||!sharingTask)return;
  (async()=>{
    try{
      projectShares=await(await ready).removeShare(sharingTask.id,button.dataset.unshare);
      $('shareErr').textContent='Project access removed.';
      renderShareList();
    }catch(error){$('shareErr').textContent='Access could not be removed: '+error.message}
  })();
};
function persist(){
  if(!viewing||!editing||editing.accessRole==='viewer')return;
  const t={...editing,subs:subs.map(s=>({...s})),updated:Date.now()};
  if(new Blob([t.body||'',JSON.stringify(t.subs)]).size>200000){$('err').textContent='This task is too large to save. Shorten a description or remove an image.';return}
  editing=t;
  queue=queue.then(async()=>{await(await ready).set(t);$('err').textContent=''}).catch(()=>{$('err').textContent='The change was not saved. Try again.'});
}
$('more').onclick=()=>{const c=$('vbody').className==='clamp';$('vbody').className=c?'':'clamp';$('more').textContent=c?'Show less':'Show more'};
$('x').onclick=()=>$('dlg').close();
function editField(e){
  if(!viewing||editing?.accessRole==='viewer'||e.target.closest('a,#more,.rich-editor-shell')||String(getSelection()))return;
  const el=e.target.closest('[data-e]');if(!el)return;
  e.preventDefault();
  if(el.dataset.e==='name'){editProjectTitle(el);return}
  if(el.dataset.e==='ed'){editProjectDescription(el);return}
  const f=el.dataset.e;open(editing);setMode(false);$(f).focus();
}
$('dlg').addEventListener('click',editField);
$('dlg').addEventListener('keydown',e=>{if(e.key==='Enter')editField(e)});
root.addEventListener('click',e=>{
  const statusOption=e.target.closest('[data-inline-status-option]');
  if(statusOption){chooseInlineStatus(statusOption);return}
  const statusMenu=root.querySelector('.inline-status-menu');
  if(statusMenu&&!e.target.closest('.inline-status-menu,[data-inline-status]')){
    statusMenu.closest('.vlabel').querySelector('[data-inline-status]')?.setAttribute('aria-expanded','false');
    statusMenu.remove();
  }
  const categoryOption=e.target.closest('[data-inline-category-option]');
  if(categoryOption){chooseInlineCategory(categoryOption);return}
  const price=e.target.closest('[data-inline-price]');
  if(price){e.preventDefault();editInlinePrice(price);return}
  const dueDate=e.target.closest('[data-inline-duedate]');
  if(dueDate){e.preventDefault();editInlineDueDate(dueDate);return}
  const status=e.target.closest('[data-inline-status]');
  if(status){e.preventDefault();editInlineStatus(status);return}
  const category=e.target.closest('[data-inline-category]');
  if(category){e.preventDefault();editInlineCategory(category);return}
  const categoryWrapper=root.querySelector('.inline-category');
  if(categoryWrapper&&!categoryWrapper.contains(e.target))categoryWrapper.querySelector('input').blur();
});
root.addEventListener('change',e=>{
  if(!e.target.matches('[data-inline-paid]'))return;
  editing.paid=e.target.checked;
  persist();
});
root.addEventListener('keydown',e=>{
  const meta=e.target.closest('[data-inline-price],[data-inline-duedate]');
  if(meta&&(e.key==='Enter'||e.key===' ')){e.preventDefault();meta.click();return}
  const statusButton=e.target.closest('[data-inline-status]');
  if(statusButton&&e.key==='ArrowDown'){e.preventDefault();editInlineStatus(statusButton);return}
  const statusOption=e.target.closest('[data-inline-status-option]');
  if(statusOption){
    const options=[...statusOption.closest('.inline-status-menu').querySelectorAll('[data-inline-status-option]')];
    const index=options.indexOf(statusOption);
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      e.preventDefault();options[(index+(e.key==='ArrowDown'?1:-1)+options.length)%options.length].focus();
    }else if(e.key==='Escape'){
      e.preventDefault();
      const menu=statusOption.closest('.inline-status-menu'),button=menu.closest('.vlabel').querySelector('[data-inline-status]');
      menu.remove();button.setAttribute('aria-expanded','false');button.focus();
    }
    return;
  }
  const categoryOption=e.target.closest('[data-inline-category-option]');
  if(categoryOption){
    const options=[...categoryOption.closest('.inline-category-menu').querySelectorAll('[data-inline-category-option]')];
    const index=options.indexOf(categoryOption);
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      e.preventDefault();options[(index+(e.key==='ArrowDown'?1:-1)+options.length)%options.length].focus();
    }else if(e.key==='Enter'){e.preventDefault();chooseInlineCategory(categoryOption)}
    else if(e.key==='Escape'){e.preventDefault();categoryOption.closest('.inline-category').querySelector('input').focus()}
  }
});
function values(f){const m=new Map();for(const t of tasks){const v=(t[f]||'').trim();if(v&&!m.has(v.toLowerCase()))m.set(v.toLowerCase(),v)}return m}
root.querySelectorAll('.combo').forEach(box=>{
  const input=box.querySelector('input'),menu=box.querySelector('.menu'),f=input.id;
  const show=q=>{
    const list=[...values(f)].filter(([k])=>k.includes(q)).map(([,v])=>v).sort();
    menu.innerHTML=list.map(v=>`<div class="opt"><button type="button" data-v="${esc(v)}"><span ${f==='cat'?tag(v):''}>${esc(v)}</span></button><button type="button" data-del="${esc(v)}" aria-label="Remove ${esc(v)}">×</button></div>`).join('')||'<p>Type to add a new one.</p>';
    menu.hidden=false;
  };
  input.onfocus=input.onclick=()=>show('');
  input.oninput=()=>show(input.value.trim().toLowerCase());
  box.addEventListener('focusout',e=>{if(!box.contains(e.relatedTarget))menu.hidden=true});
  input.onkeydown=e=>{if(e.key==='Escape'&&!menu.hidden){e.preventDefault();menu.hidden=true}};
  menu.onmousedown=e=>e.preventDefault();
  menu.onclick=async e=>{
    const b=e.target.closest('button');if(!b)return;
    if(b.dataset.v!==undefined){input.value=b.dataset.v;menu.hidden=true;return}
    const k=b.dataset.del.toLowerCase(),hit=tasks.filter(t=>(t[f]||'').trim().toLowerCase()===k);
    if(b.textContent==='×'){b.textContent=`Remove from ${hit.length}?`;return}
    try{
      const store=await ready;await queue;
      for(const t of hit)await store.set({...t,[f]:''});
      tasks=tasks.map(t=>hit.some(h=>h.id===t.id)?{...t,[f]:''}:t);
      if(editing&&(editing[f]||'').trim().toLowerCase()===k)editing={...editing,[f]:''};
      if(input.value.trim().toLowerCase()===k)input.value='';
      render();show('');
    }catch(x){$('err').textContent='That value was not removed. Try again.'}
  };
});

$('subs').onchange=persist;

const richRanges=new WeakMap();
const keep=()=>{
  const s=getSelection();if(!s.rangeCount)return;
  const target=s.anchorNode.nodeType===Node.ELEMENT_NODE?s.anchorNode:s.anchorNode.parentElement;
  const editor=target?.closest('[data-rich-editor]');
  if(editor)richRanges.set(editor,s.getRangeAt(0).cloneRange());
  if(editor)marks(editor);
};
function marks(editor){editor.closest('.rich-editor-shell').querySelectorAll('[data-rich-command]').forEach(b=>{if(['bold','italic','underline','strikeThrough','insertUnorderedList','insertOrderedList'].includes(b.dataset.richCommand))b.setAttribute('aria-pressed',document.queryCommandState(b.dataset.richCommand));else b.removeAttribute('aria-pressed')})}
document.addEventListener('selectionchange',keep);
function restoreRich(editor){
  editor.focus();
  const saved=richRanges.get(editor);
  if(saved){const selection=getSelection();selection.removeAllRanges();selection.addRange(saved)}
}
root.addEventListener('input',e=>{
  if(e.target.matches('[data-project-editor]')&&editing)editing.body=clean(e.target.innerHTML);
});
root.addEventListener('focusout',e=>{
  if(e.target.matches('[data-project-editor]'))persist();
});
function richEditorFor(toolbar){
  return toolbar.closest('.rich-editor-shell')?.querySelector('[data-rich-editor]');
}
root.addEventListener('mousedown',e=>{
  const toolbar=e.target.closest('.rich-tools');
  if(!toolbar)return;
  if(e.target.closest('button'))e.preventDefault();
  if(e.target.matches('[data-rich-block]')){
    const editor=richEditorFor(toolbar),selection=getSelection();
    if(editor&&selection.rangeCount&&editor.contains(selection.anchorNode))richRanges.set(editor,selection.getRangeAt(0).cloneRange());
  }
});
root.addEventListener('click',e=>{
  const button=e.target.closest('.rich-tools button');
  if(!button)return;
  const toolbar=button.closest('.rich-tools'),editor=richEditorFor(toolbar);
  if(!editor)return;
  e.preventDefault();
  if(button.dataset.richCommand){
    restoreRich(editor);
    document.execCommand(button.dataset.richCommand,false,button.dataset.richValue||null);
    marks(editor);
  }else if(button.hasAttribute('data-rich-link-toggle')){
    const link=toolbar.querySelector('.rich-link');
    link.hidden=false;link.querySelector('[data-rich-url]').focus();
  }else if(button.hasAttribute('data-rich-link-insert')){
    let url=toolbar.querySelector('[data-rich-url]').value.trim();
    if(!url)return;
    if(!/^https?:\/\//i.test(url))url='https://'+url;
    restoreRich(editor);
    const text=String(getSelection())||url;
    document.execCommand('insertHTML',false,`<a href="${esc(url)}">${esc(text)}</a>`);
    toolbar.querySelector('[data-rich-url]').value='';
    toolbar.querySelector('.rich-link').hidden=true;
    if(editor===$('ed'))showLinks();
  }else if(button.hasAttribute('data-rich-image-open')){
    toolbar.querySelector('[data-rich-image]').click();
  }
});
root.addEventListener('change',e=>{
  if(e.target.matches('[data-rich-block]')){
    const editor=richEditorFor(e.target.closest('.rich-tools'));
    if(editor){restoreRich(editor);document.execCommand('formatBlock',false,e.target.value)}
    return;
  }
  if(!e.target.matches('[data-rich-image]'))return;
  const file=e.target.files[0],editor=richEditorFor(e.target.closest('.rich-tools'));
  if(file&&editor)addImage(file,editor);
  e.target.value='';
});
root.addEventListener('paste',e=>{
  const editor=e.target.closest('[data-rich-editor]');
  if(!editor)return;
  e.preventDefault();
  const image=[...e.clipboardData.files].find(file=>file.type.startsWith('image/'));
  if(image)addImage(image,editor);
  else document.execCommand('insertText',false,e.clipboardData.getData('text/plain'));
});
root.addEventListener('keydown',e=>{
  if(e.key!==' ')return;
  const editor=e.target.closest('[data-rich-editor]');
  const selection=getSelection();
  if(!editor||!selection.rangeCount||!selection.isCollapsed)return;
  const caret=selection.getRangeAt(0),prefix=caret.cloneRange();
  prefix.selectNodeContents(editor);prefix.setEnd(caret.startContainer,caret.startOffset);
  let line='';
  const visit=node=>{
    if(node.nodeType===Node.TEXT_NODE){
      const parts=node.data.split(/\r?\n/);
      line+=parts.shift();
      for(const part of parts)line=part;
      return;
    }
    for(const child of node.childNodes||[]){
      if(child.nodeName==='BR'){line='';continue}
      const block=['P','DIV','LI','BLOCKQUOTE'].includes(child.nodeName);
      if(block)line='';
      visit(child);
    }
  };
  visit(prefix.cloneContents());
  const marker=line.trim();
  if(!['-','*','1.'].includes(marker)||line!==marker)return;
  e.preventDefault();
  for(let i=0;i<marker.length;i++)document.execCommand('delete');
  document.execCommand(marker==='1.'?'insertOrderedList':'insertUnorderedList');
});
async function addImage(f,editor){
  try{
    const img=await createImageBitmap(f),k=Math.min(1,800/Math.max(img.width,img.height));
    const c=document.createElement('canvas');c.width=img.width*k;c.height=img.height*k;
    const x=c.getContext('2d');x.fillStyle='#fff';x.fillRect(0,0,c.width,c.height);x.drawImage(img,0,0,c.width,c.height);
    restoreRich(editor);
    document.execCommand('insertImage',false,c.toDataURL('image/jpeg',.72));
    if(editor===$('ed'))showLinks();
  }catch(e){$('err').textContent='That image could not be read. Try a JPG or PNG.'}
}
$('ed').oninput=showLinks;

$('save').onclick=async()=>{
  addSub();
  const name=$('name').value.trim(),date=editing?.date||iso(new Date()),body=clean($('ed').innerHTML);
  if(!name){$('err').textContent='Enter a task name.';return}
  if(new Blob([body,JSON.stringify(subs)]).size>200000){$('err').textContent='The description is too large. Remove an image and save again.';return}
  const t={id:editing?.id||Date.now().toString(36)+Math.random().toString(36).slice(2,7),name,date,body,client:editing?.client||'',cat:canon($('cat').value),price:+$('price').value||0,paid:$('paid').checked,updated:Date.now(),subs,duedate:$('duedate').value,status:$('pstat').value};
  const known=hues();t.hue=known.get(t.cat.toLowerCase())??nextHue(known);
  $('save').disabled=true;
  try{
    await(await ready).set(t);
    month=new Date(date+'T00:00');month.setDate(1);
    open(tasks.find(saved=>saved.id===t.id)||t);render();
  }catch(e){$('err').textContent='The task was not saved. Check your connection and edit access, then try again.'}
  $('save').disabled=false;
};
$('del').onclick=$('vdel').onclick=async e=>{
  const b=e.currentTarget;
  if(editing?.accessRole!=='owner')return;
  if(b.textContent==='Delete'){b.textContent='Confirm delete';return}
  try{await queue;await(await ready).del(editing.id);$('dlg').close();render()}catch(e){$('err').textContent='The task was not deleted. Try again.'}
};
$('cancel').onclick=()=>editing?open(editing):$('dlg').close();
$('new').onclick=()=>open(null);
$('reminders').onclick=e=>{
  const button=e.target.closest('[data-reminder-id]');
  if(button){const task=tasks.find(item=>item.id===button.dataset.reminderId);if(task)open(task,button.dataset.reminderSubId||undefined)}
};
$('cal').onclick=e=>{
  const b=e.target.closest('[data-id]'),d=e.target.closest('[data-d]');
  if(b)open(tasks.find(t=>t.id===b.dataset.id),b.dataset.subId||undefined);else if(d)open(null);
};
$('list').onclick=e=>{
  const toggle=e.target.closest('[data-project-menu-toggle]');
  if(toggle){
    const menu=toggle.parentElement.querySelector('.project-menu');
    const show=menu.hidden;
    closeProjectMenus();
    menu.hidden=!show;
    toggle.setAttribute('aria-expanded',show);
    return;
  }
  const share=e.target.closest('[data-share-project]');
  if(share){
    const task=tasks.find(t=>t.id===share.dataset.shareProject);
    closeProjectMenus();
    if(task)openShareDialog(task);
    return;
  }
  const b=e.target.closest('[data-p]');
  if(b)open(tasks.find(t=>t.id===b.dataset.p));
};
function closeProjectMenus(){
  root.querySelectorAll('.project-actions').forEach(actions=>{
    const menu=actions.querySelector('.project-menu'),button=actions.querySelector('[data-project-menu-toggle]');
    if(menu)menu.hidden=true;
    if(button)button.setAttribute('aria-expanded','false');
  });
}
root.addEventListener('click',e=>{
  if(!e.target.closest('[data-project-menu-toggle],.project-menu'))closeProjectMenus();
});
function renderList(){
  const sel=$('fcat').value,cats=values('cat');
  $('fcat').innerHTML='<option value="">All categories</option>'+[...cats].map(([k,v])=>`<option value="${esc(k)}">${esc(v)}</option>`).join('');
  $('fcat').value=cats.has(sel)?sel:'';
  const eta=$('feta').value,cat=$('fcat').value,stat=$('fstat').value,ed=$('fedit').value;
  const fit=d=>{const n=days(d);return eta==='over'?n<0:n>=0&&n<=+eta};
  const rows=tasks.map(t=>{
    let hits=[];
    if(eta&&eta!=='none'&&statusOf(t)!=='Closed')hits=[{title:'Project',date:t.duedate},...(t.subs||[]).filter(s=>!s.done).map(s=>({title:s.title||s.text||'Subtask',date:s.date}))].filter(x=>x.date&&fit(x.date)).sort((a,b)=>a.date.localeCompare(b.date));
    return{t,hits};
  }).filter(({t,hits})=>(!eta||(eta==='none'?!t.duedate:hits.length))&&(!cat||(t.cat||'').toLowerCase()===cat)&&(!stat||statusOf(t)===stat)&&(ed===''||days(iso(new Date(t.updated)))>=-ed))
  .sort((a,b)=>a.hits.length&&b.hits.length?a.hits[0].date.localeCompare(b.hits[0].date):b.t.updated-a.t.updated);
  $('list').innerHTML=rows.map(({t,hits})=>{
    const hasApplicableDue=statusOf(t)!=='Closed'&&(
      (!!t.duedate&&near(t.duedate))||
      (t.subs||[]).some(sub=>!sub.done&&!!sub.date&&near(sub.date))
    );
    return `<article class="p${hasApplicableDue?' due-applicable':''}"><button class="p-main" data-p="${esc(t.id)}"><h2>${esc(t.name)}</h2><span><span ${stTag(t)}>${statusOf(t)}</span>${cat?` <span ${tag(t.cat)}>${esc(t.cat)}</span>`:''}</span><strong class="p-price price-pill">${money(t.price)}${t.paid?' · Paid':''}</strong><span class="pdate">Task is created by <strong>${esc(t.creatorName||'Unknown user')}</strong> on ${new Date(t.date+'T00:00').toLocaleDateString('en-GB')}</span>${hits.map(x=>`<span class="pdate">${esc(x.title)}: ${dueText(x.date)}</span>`).join('')}${eta==='none'?'<span class="pdate">No due date</span>':''}${ed!==''?`<span class="pdate">Edited ${new Date(t.updated).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short'})}</span>`:''}</button>${t.accessRole==='owner'?`<div class="project-actions"><button type="button" class="project-menu-toggle" data-project-menu-toggle="${esc(t.id)}" aria-label="More options for ${esc(t.name)}" aria-haspopup="menu" aria-expanded="false" title="More options">⋯</button><div class="project-menu" role="menu" hidden><button type="button" role="menuitem" data-share-project="${esc(t.id)}">Share project</button></div></div>`:''}</article>`;
  }).join('')||(tasks.length?'<p>No projects match these filters.</p>':'<p>No projects.</p>');
}
['feta','fcat','fstat','fedit'].forEach(id=>$(id).onchange=renderList);
$('fclear').onclick=()=>{for(const id of['feta','fcat','fstat','fedit'])$(id).value='';renderList()};
$('filter').onchange=e=>{filter=e.target.value;render()};
$('prev').onclick=()=>{month.setMonth(month.getMonth()-1);render()};
$('next').onclick=()=>{month.setMonth(month.getMonth()+1);render()};
$('now').onclick=()=>{month=new Date();month.setDate(1);render()};
$('vc').onclick=()=>view(false);$('vp').onclick=()=>view(true);
$('g').onclick=()=>layout('grid');$('l').onclick=()=>layout('rows');
const themeRoot=document.documentElement,sys=window.matchMedia('(prefers-color-scheme: dark)');
let mode;try{mode=localStorage.getItem('theme')}catch(e){}
function paint(){
  const dark=themeRoot.dataset.theme?themeRoot.dataset.theme==='dark':sys.matches;
  $('day').setAttribute('aria-pressed',!dark);$('night').setAttribute('aria-pressed',dark);
}
function theme(v){
  mode=v;
  if(v==='light'||v==='dark')themeRoot.dataset.theme=v;else delete themeRoot.dataset.theme;
  try{localStorage.setItem('theme',v)}catch(e){}
  paint();
}
$('day').onclick=()=>theme(mode==='light'?'system':'light');
$('night').onclick=()=>theme(mode==='dark'?'system':'dark');
sys.addEventListener('change',paint);
const themeObserver=new MutationObserver(paint);
themeObserver.observe(themeRoot,{attributeFilter:['data-theme']});
if(mode==='light'||mode==='dark')theme(mode);else paint();
let saved;try{saved=localStorage.getItem('layout')}catch(e){}
view(false);layout(saved==='rows'?'rows':'grid');render();
return()=>{
  if(reminderTimer!==null)window.clearInterval(reminderTimer);
  if(reminderTransitionTimer!==null)window.clearTimeout(reminderTransitionTimer);
  document.removeEventListener('selectionchange',keep);
  root.removeEventListener('input',syncDateField);
  root.removeEventListener('change',syncDateField);
  root.removeEventListener('pointerdown',openDatePicker);
  sys.removeEventListener('change',paint);
  themeObserver.disconnect();
  statusPicker.destroy();
  ready.then(store=>store.unsubscribe?.()).catch(()=>{});
};
}
