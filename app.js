const KEY='nazo-planner-v1';
let db=JSON.parse(localStorage.getItem(KEY)||'{"shows":[],"routes":{}}');
const $=s=>document.querySelector(s), esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function save(){localStorage.setItem(KEY,JSON.stringify(db));render()}
function venueKey(s){return s.trim().toLocaleLowerCase()}
function render(){
 $('#candidateList').innerHTML=db.shows.map((s,i)=>`<article class="card"><strong>${esc(s.title)}</strong><div class="sub">${esc(s.venue)} ・ ${s.from}〜${s.to}<br>${esc(s.sessions.map(x=>x.date+' '+x.time).join('、'))} ・ ${s.duration}分</div><button class="delete" data-del="${i}">削除</button></article>`).join('')||'<p class="hint">候補はまだありません。</p>';
 $('#candidateList').querySelectorAll('[data-del]').forEach(b=>b.onclick=()=>{db.shows.splice(+b.dataset.del,1);save()});
 const venues=[...new Map(db.shows.map(s=>[venueKey(s.venue),s])).values()];const pairs=[];
 venues.forEach((a,i)=>venues.slice(i+1).forEach(b=>{pairs.push([a,b]);pairs.push([b,a])}));
 $('#routes').innerHTML=pairs.map(([a,b])=>{const k=venueKey(a.venue)+'>'+venueKey(b.venue),v=db.routes[k]??'';return `<div class="route"><div><strong>${esc(a.venue)} → ${esc(b.venue)}</strong><a class="map" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(a.address||a.venue)}&destination=${encodeURIComponent(b.address||b.venue)}&travelmode=transit">Googleマップでルート確認 ↗</a></div><label><input type="number" min="0" inputmode="numeric" placeholder="分" value="${esc(v)}" data-route="${esc(k)}"></label></div>`}).join('')||'<p class="hint">候補を2会場以上登録すると、会場間の移動時間を入力できます。</p>';
 $('#routes').querySelectorAll('[data-route]').forEach(inp=>inp.onchange=()=>{const v=inp.value.trim();if(v)db.routes[inp.dataset.route]=+v;else delete db.routes[inp.dataset.route];localStorage.setItem(KEY,JSON.stringify(db))});
}
$('#candidateForm').onsubmit=e=>{e.preventDefault();const f=new FormData(e.target),from=f.get('from'),to=f.get('to');if(to<from){alert('開催最終日は初日以降の日付にしてください。');return}const sessions=String(f.get('sessions')).split(/[\n,、]+/).map(x=>x.trim()).filter(Boolean).map(x=>{const m=x.match(/^(\d{4}-\d\d-\d\d)\s+((?:[01]\d|2[0-3]):[0-5]\d)$/);return m?{date:m[1],time:m[2]}:null});if(!sessions.length||sessions.some(x=>!x)||sessions.some(x=>x.date<from||x.date>to)){alert('公演日は開催期間内の日付を「2027-01-03 10:00」の形式で入力してください。');return}db.shows.push({title:f.get('title').trim(),venue:f.get('venue').trim(),address:f.get('address').trim(),from,to,sessions,duration:+f.get('duration')});e.target.reset();e.target.duration.value=100;save()};
function mins(t){const [h,m]=t.split(':').map(Number);return h*60+m}function fmt(m){return `${String(Math.floor(m/60)).padStart(2,'0')}:${String(m%60).padStart(2,'0')}`}
function route(a,b){if(venueKey(a)===venueKey(b))return 0;const k=venueKey(a)+'>'+venueKey(b);return db.routes[k]??null}
$('#planBtn').onclick=()=>{const date=$('#planDate').value;if(!date){$('#results').innerHTML='<p class="warn">参加する日付を選んでください。</p>';return}
 const sessions=db.shows.flatMap((s,si)=>s.sessions.filter(x=>x.date===date).map((x,ti)=>({id:si+':'+ti,showId:si,title:s.title,venue:s.venue,address:s.address,start:mins(x.time),end:mins(x.time)+s.duration,duration:s.duration})));
 if(sessions.length<3){$('#results').innerHTML='<p class="warn">この日に開催する公演枠が3つ以上必要です（現在 '+sessions.length+' 枠）。候補の開催期間・開始時刻を確認してください。</p>';return}
 const plans=[],missing=new Set(),seen=new Set();
 for(const a of sessions)for(const b of sessions)for(const c of sessions){if(new Set([a.showId,b.showId,c.showId]).size<3)continue;for(const order of [[a,b,c],[a,c,b],[b,a,c],[b,c,a],[c,a,b],[c,b,a]]){const signature=order.map(x=>x.id).join('|');if(seen.has(signature))continue;seen.add(signature);let ok=true,travel=[];for(let i=0;i<2;i++){const t=route(order[i].venue,order[i+1].venue);if(t===null){missing.add(order[i].venue+' → '+order[i+1].venue);ok=false;break}travel.push(t)}if(!ok)continue;
 const lunchAfter=[0,1].find(i=>order[i].end+travel[i]+60<=order[i+1].start);if(lunchAfter===undefined)continue;
 const moveMinutes=travel.reduce((sum,n)=>sum+n,0),showMinutes=order.reduce((sum,x)=>sum+x.duration,0),elapsed=order[2].end-order[0].start,nonShowMinutes=elapsed-showMinutes;
 plans.push({order,travel,lunchAfter,moveMinutes,nonShowMinutes});}}
 if(!plans.length){$('#results').innerHTML=missing.size?`<p class="warn">日程を組むには、まず会場間の移動時間を入力してください：${[...missing].slice(0,8).map(esc).join('、')}${missing.size>8?' ほか':''}</p>`:'<p class="warn">移動時間と昼休憩（移動とは別に60分）を含めて回れる組み合わせがありません。開始時刻や候補を見直してください。</p>';return}
 const renderPlan=(p,index,rank)=>{const o=p.order,html=[];for(let i=0;i<3;i++){html.push(`<div class="step"><div class="clock">${fmt(o[i].start)}</div><div><strong>${esc(o[i].title)}</strong><div class="sub">${esc(o[i].venue)} ・ ${fmt(o[i].start)}〜${fmt(o[i].end)}（${o[i].duration}分）</div></div></div>`);if(i<2){const arrive=o[i].end+p.travel[i];html.push(`<div class="sub">移動 ${p.travel[i]}分：${esc(o[i].venue)} → ${esc(o[i+1].venue)}（${fmt(o[i].end)}〜${fmt(arrive)}）</div>`);let freeAt=arrive;if(p.lunchAfter===i){html.push(`<div class="lunch">昼休憩 60分（${fmt(arrive)}〜${fmt(arrive+60)}）</div>`);freeAt+=60}const wait=o[i+1].start-freeAt;if(wait>0)html.push(`<div class="sub wait">待ち時間 ${wait}分</div>`)}}
 return `<article class="result"><strong>${rank}位　${index}</strong><div class="metrics"><span>🚶 移動 ${p.moveMinutes}分</span><span>⏱ 公演を除く ${p.nonShowMinutes}分</span></div>${html.join('')}</article>`};
 const byMove=[...plans].sort((a,b)=>a.moveMinutes-b.moveMinutes||a.nonShowMinutes-b.nonShowMinutes||a.order[2].end-b.order[2].end).slice(0,3);
 const byTime=[...plans].sort((a,b)=>a.nonShowMinutes-b.nonShowMinutes||a.moveMinutes-b.moveMinutes||a.order[2].end-b.order[2].end).slice(0,3);
 $('#results').innerHTML=`<h2>${date} のプラン比較</h2><p class="hint">「公演を除く」は最初の公演開始から最後の公演終了までから、3公演の上演時間だけを引いた合計です。移動・昼休憩・待ち時間を含みます。</p><h2>移動が少ない順</h2>${byMove.map((p,i)=>renderPlan(p,i+1,'移動')).join('')}<h2>公演を除く所要時間が短い順</h2>${byTime.map((p,i)=>renderPlan(p,i+1,'時間')).join('')}<p class="sub">昼休憩は1公演目の後を優先し、難しい場合は2公演目の後に配置しています。分数は登録した移動時間を使っています。</p>`;
};
if('serviceWorker'in navigator)navigator.serviceWorker.register('./sw.js');render();
