(() => {
  'use strict';
  const {esc,icon,heading,modal,close,toast}=UI;
  const find=selector=>document.querySelector(selector);
  const num=n=>n.toLocaleString('en-US');
  function rate(x) {
    if(x==null) return '—';
    const pct=100*x, rounded=pct.toFixed(1);
    // One event in the largest accepted sample is 0.005%, not zero.
    const nearEnd=x>0 && x<1 && (rounded==='0.0' || rounded==='100.0');
    return (nearEnd?pct.toFixed(3):rounded)+'%';
  }
  const stamp=t=>new Date(t).toISOString().replace('T',' ').replace('Z','');
  const hhmm=t=>stamp(t).split(' ')[1].slice(0,5);
  const clock=t=>stamp(t).split(' ')[1].slice(0,8);
  const button=(a,label,symbol='',cls='',v='')=>`<button type="button" data-act="${a}" data-v="${esc(v)}" class="btn ${cls}">${symbol?icon(symbol,17):''}${esc(label)}</button>`;
  const tag=(text,tone='gray')=>`<span class="badge ${tone}">${esc(text)}</span>`;
  const options=(map,val)=>Object.entries(map).map(([k,label])=>`<option value="${esc(k)}" ${k===val?'selected':''}>${esc(label)}</option>`).join('');
  const blank=label=>`<div class="empty">${icon('layers',30)}<span>${esc(label)}</span></div>`;
  const table=(heads,body,style='')=>`<div class="tablewrap ${style}"><table><thead><tr>${heads.map(h=>`<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
  const pages={
    overview:['防御总览','dashboard'], alerts:['告警复核','bell'],events:['事件明细','list'],
    rules:['规则与策略','adjust'], lab:['场景评测','flask'], plan:['迁移工作台','layers'], probe:['算法验证','key']
  };
  const rules={
    login:['登录失败聚集','同一来源的失败登录次数','次','lock','red'],
    account:['多来源登录失败','同一账户失败登录的不同来源数','个','user','purple'],
    traffic:['请求突增','同一来源的请求数','次','activity','orange'],
    error:['服务错误率升高','同一路径中返回 5xx 的请求占比','%','alert','blue']
  };
  const ruleNames=Object.fromEntries(Object.entries(rules).map(([k,v])=>[k,v[0]]));
  const bases={all:'任意规则命中',policy:'模拟限流或拒绝',...ruleNames};
  const impacts={only:'独立命中',shared:'共同命中',changed:'关闭后决策改变'};
  const decisions={allow:'允许',limit:'限流',deny:'拒绝'};
  const tones={allow:'green',limit:'orange',deny:'red'};
  const reviewNames={open:'待复核',benign:'正常波动',watch:'继续观察',follow:'需跟进'};
  const reviewColors={open:'orange',benign:'green',watch:'blue',follow:'red'};
  const matrix={fp:'误报',fn:'漏报',tp:'真阳性',tn:'真阴性',unknown:'未标注'};
  const labels={normal:'正常',risk:'风险',unknown:'未标注'};
  const scope=(a)=>tag(decisions[a],tones[a]);
  let page='overview', source='mix', config=Analysis.initial(), events=LabData.create(source);
  let report=Analysis.run(events,config), interval=1, diagnostics=null;
  let filter={}, offset=0, pendingFile=null, binList=[], fileEpoch=0, verifyEpoch=0, checks={};
  const reviews=new Map();
  const countOpen=()=>report.alerts.length-reviews.size;
  const scene=()=>LabData.scenes.find(s=>s.id===source);
  const sourceName=()=>scene()?.title || (source==='csv'?'本地 CSV':'暂无数据');
  const multiDate=()=>report.rows.length && stamp(report.rows[0].event.time).slice(0,10)!==stamp(report.rows.at(-1).event.time).slice(0,10);
  const short=t=>multiDate()?stamp(t).slice(0,19):clock(t);
  const rangeLabel=()=>{
    if(!report.rows.length) return '选择演练场景或导入本地 CSV';
    const a=report.rows[0].event.time,b=report.rows.at(-1).event.time;
    return stamp(a).slice(0,19)+' – '+short(b)+' UTC';
  };
  const isPqc=()=>page==='plan'||page==='probe';

  function frame(){
    const navLink=k=>`<button data-act="nav" data-v="${k}" ${page===k?'aria-current="page"':''}>${icon(pages[k][1],19)}<span>${pages[k][0]}</span>${k==='alerts'&&countOpen()?`<b>${num(countOpen())}</b>`:''}</button>`;
    find('#nav').innerHTML=`<div class="brand"><img src="src/emblem.svg" width="37" height="41" alt=""><div>老实人实验室<small>DEFENSE LAB</small></div></div>
      <div class="nav-group">应用层防御</div>${['overview','alerts','events','rules','lab'].map(navLink).join('')}
      <div class="nav-group">后量子迁移</div>${navLink('plan')}${navLink('probe')}
      <div class="nav-end">
        <div class="sandbox">${icon('shield',22)}<strong>离线沙盒</strong><p>仅模拟决策，不干预真实流量</p>
          <svg width="200" height="46" viewBox="0 0 200 55" preserveAspectRatio="none" aria-hidden="true">${Array.from({length:11},(_,i)=>`<path d="M-4 ${18+3*i} Q40 ${-6+6*i} 89 ${26+i} T210 ${2+5*i}"/>`).join('')}</svg>
        </div>
        <button data-act="clear">${icon('trash',17)}清除数据</button>
      </div>`;
    find('#top').innerHTML=`<div class="row"><button class="bare menu" data-act="menu" aria-label="导航菜单">${icon('panel',19)}</button><span class="crumb">${isPqc()?'后量子迁移':'应用层防御'} ${icon('next',14)}</span><strong>${pages[page][0]}</strong></div>
      <div class="row"><span class="offline"><i></i>本机离线</span><span class="divider"></span><button class="bare" data-act="help">${icon('book',17)}使用指南</button></div>`;
  }

  function go(next,params={}){
    page=next; filter=params; offset=0;
    document.body.classList.remove('nav-open');
    close(); refresh(); window.scrollTo(0,0);
  }
  function replaceData(id,items,info=null) {
    const next=Analysis.run(items,config);
    source=id; events=items; diagnostics=info; report=next;
    reviews.clear(); interval=1;
    go('overview');
  }
  function refresh(){
    frame();
    document.title=pages[page][0]+' · 老实人实验室';
    const render={overview,alerts:reviewPage,events:eventPage,rules:rulesPage,lab:scores,plan:()=>Desk.render(),probe:probePage};
    find('#view').innerHTML=render[page]();
    const chart=find('#trend');
    observer.disconnect();
    if(chart){draw(chart);observer.observe(chart);}
  }
  UI.refresh=refresh;

  function datasetControls(){
    return `<div class="chooser"><button class="btn" data-act="choose" aria-expanded="false">${icon('layers',17)}${sourceName()} ${icon('down',15)}</button>
      <div class="popup" hidden>${LabData.scenes.map(s=>`<button data-act="scene" data-v="${s.id}">${s.title} ${source===s.id?icon('check',16):''}</button>`).join('')}</div></div>
      ${button('import','导入 CSV','upload','primary')}`;
  }

  // Compact histograms use the same time buckets as the large trend chart.
  function mini(values){
    const size=24;
    const v=Array(size).fill(0);
    values.forEach((n,j)=>{v[Math.floor(j*size/values.length)]+=n;});
    const max=Math.max(...v,1);
    return `<svg width="96" height="34" viewBox="0 0 96 34" class="mini" aria-hidden="true">${v.map((n,i)=>{
      const h=2+30*n/max;
      return `<rect rx="1.2" x="${i*4}" y="${34-h}" width="2.7" height="${h}" opacity="${.26+.68*n/max}"/>`;
    }).join('')}</svg>`;
  }

  function overview(){
    const totals=Insights.summary(report);
    binList=Insights.series(report,interval,reviews);
    const cards=[
      ['事件总数','activity','blue',events.length,'volume','all'],
      ['规则命中','alert','orange',totals.matched,'matches','matched'],
      ['模拟拒绝','deny','red',totals.deny,'deny','denied'],
      ['待复核告警','bell','purple',countOpen(),'pending','open']
    ];
    const header=heading('防御总览',`${source?tag(scene()?'合成演练':'本地数据','blue'):''} ${icon('calendar',15)} ${rangeLabel()}`,datasetControls());
    if(!events.length) return header+`<section class="panel pad stack">${blank('没有事件。可选择合成场景，也可导入脱敏的本地 CSV。')}<div class="center">${button('scene','加载混合流量演练','play','primary','mix')}</div></section>`;
    return header+`<div class="stack">
      ${diagnostics?`<div class="notice between">已导入 ${num(events.length)} 条，跳过 ${num(diagnostics.skipped)} 条。${report.unordered?'已按时间稳定排序。':''} <button class="link" data-act="issues">查看导入报告</button></div>`:''}
      <div class="grid4 kpis">${cards.map(([title,symbol,tone,n,k,v])=>`<button class="panel kpi ${tone}" data-act="kpi" data-v="${v}">
        <span><i class="symbol">${icon(symbol,18)}</i>${title}</span><div><strong>${num(n)}</strong>${mini(binList.map(b=>b[k]))}</div>
      </button>`).join('')}</div>
      <div class="plots">
        <section class="panel plot">
          <div class="between"><h2>事件时间线</h2><div class="row">
          <div class="keyset"><span><i></i>全部事件</span><span><i></i>规则命中</span></div>
          <select class="compact" id="interval" aria-label="时间线分桶">${options({'1':'1 分钟','2':'2 分钟','5':'5 分钟','10':'10 分钟','30':'30 分钟','60':'60 分钟'},String(interval))}</select></div></div>
          <div id="trend" tabindex="0" role="group" aria-label="按左右键查看时间段，回车过滤该段事件"></div>
          ${binList[0].until-binList[0].from>interval*60000?`<p class="small muted">跨度较大，实际分桶为 ${num((binList[0].until-binList[0].from)/60000)} 分钟</p>`:''}
        </section>
        <section class="panel distribution"><div class="between"><h2>模拟决策分布</h2><button class="bare muted" title="调整策略" aria-label="调整策略" data-act="nav" data-v="rules">${icon('adjust',18)}</button></div>${donut(totals)}</section>
      </div>
      <section class="panel"><div class="panel-head between"><h2>最近告警 <small>${num(report.alerts.length)}</small></h2>
        <button class="link" data-act="nav" data-v="alerts">查看全部 ${icon('arrow',16)}</button></div>
        ${alertTable(sortedAlerts().slice(0,5))}</section>
    </div>`;
  }

  function donut(counts){
    let start=0;
    const keys=Object.keys(decisions);
    const rings=keys.map(a=>{
      const pct=100*counts[a]/events.length;
      const arc=pct?`<circle cx="60" cy="60" r="50" pathLength="100" stroke-dasharray="${pct} 100" stroke-dashoffset="${-start}" class="${a}"/>`:'';
      start+=pct;
      return arc;
    }).join('');
    return `<div class="ring"><svg width="145" height="145" viewBox="0 0 120 120">${rings}</svg><div><b>${num(events.length)}</b><span>总决策</span></div></div>
      <div class="slices">${keys.map(a=>`<button data-act="slice" data-v="${a}"><span><i class="${a}"></i>${decisions[a]}</span><strong>${num(counts[a])}</strong><span>${rate(counts[a]/events.length)}</span></button>`).join('')}</div>`;
  }


  function draw(chart){
    const width=chart.clientWidth,height=chart.clientHeight;
    if(!width||!height||!binList.length) return;
    const left=34, right=width-14, base=height-30, top=14;
    const end=binList.length-1;
    const max=Math.max(4,...binList.map(b=>b.volume));
    const tick=Math.ceil(max/4/(max>80?10:max>20?5:1))*(max>80?10:max>20?5:1);
    const x=i=>end?left+i*(right-left)/end:(left+right)/2;
    const y=n=>base-n*(base-top)/(tick*4);
    const count=Math.min(Math.max(1,Math.floor((right-left)/(multiDate()?148:76))),end);
    const labels=Array.from({length:count+1},(_,k)=>{
      const i=count?Math.round(end*k/count):0,t=binList[i].from;
      const fmt=multiDate()?stamp(t).split(' ')[0]+' '+hhmm(t):hhmm(t);
      return `<text x="${x(i)}" y="${height-6}" text-anchor="${!end?'middle':!k?'start':k===count?'end':'middle'}">${fmt}</text>`;
    });
    const lines=['volume','matches'].map((key,j)=>{
      const points=binList.map((b,i)=>[x(i),y(b[key])]);
      const line=points.slice(1).reduce((s,[b,v],i)=>{
        const [a,u]=points[i], dx=(b-a)*.36;
        return s+` C${a+dx} ${u} ${b-dx} ${v} ${b} ${v}`;
      },'M'+points[0].join(' '));
      const color=j?'#f49931':'#3068ef';
      return `<defs><linearGradient x2="0" y2="1" id="area${j}"><stop stop-color="${color}" stop-opacity=".25"/><stop offset="1" stop-color="${color}" stop-opacity=".02"/></linearGradient></defs>
        <path fill="url(#area${j})" d="${line} L${x(end)} ${base} H${x(0)}Z"/>
        <path d="${line}" stroke="${color}" stroke-width="2.5" fill="none" stroke-linecap="round"/>
        ${points.filter((p,i)=>!end || binList[i].volume===max).map(p=>`<circle r="4" cx="${p[0]}" cy="${p[1]}" fill="${color}" stroke="#fff" stroke-width="2"/>`).join('')}`;
    }).join('');
    chart.innerHTML=`<svg width="100%" height="100%">${[0,1,2,3,4].map(i=>`<path d="M${left} ${y(tick*i)} H${right}" stroke="#dfe6f1" stroke-dasharray="4 4"/><text x="${left-11}" y="${y(tick*i)+4}" text-anchor="end">${tick*i}</text>`).join('')}${labels.join('')}${lines}</svg>
      <div id="cursor" hidden></div><div id="tip" hidden></div>`;
    let index=0;
    const move=i=>{
      index=Math.min(end,Math.max(0,i));
      const b=binList[index], xx=x(index), tip=find('#tip'),cursor=find('#cursor');
      tip.hidden=cursor.hidden=false;
      cursor.style.left=xx+'px';
      tip.innerHTML=`${stamp(b.from).slice(0,16)} UTC<br>事件 ${num(b.volume)}　命中 ${num(b.matches)}<br>点击查看该时段`;
      tip.style.left=Math.max(0,Math.min(width-tip.offsetWidth,xx+12))+'px';
    };
    const indexAt=e=>Math.round((e.clientX-chart.getBoundingClientRect().left-left)*end/(right-left));
    chart.onpointermove=e=>move(indexAt(e));
    chart.onpointerleave=chart.onblur=()=>{
      if(chart.isConnected) chart.querySelector('#cursor').hidden=chart.querySelector('#tip').hidden=true;
    };
    chart.onclick=e=>{move(indexAt(e));go('events',{range:binList[index]});};
    chart.onkeydown=e=>{
      if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();move(index+(e.key==='ArrowLeft'?-1:1));}
      if(e.key==='Enter') go('events',{range:binList[index]});
    };
  }
  const observer=new ResizeObserver(entries=>{if(find('#trend')===entries[0].target) draw(entries[0].target);});
  const sortedAlerts=()=>report.alerts.slice().sort((a,b)=>b.last-a.last);
  const status=a=>reviews.get(a.id)||'open';
  const ruleIcon=k=>`<i class="symbol ${rules[k][4]}">${icon(rules[k][3],16)}</i>`;
  function alertTable(items){
    if(!items.length) return blank(report.alerts.length?'没有符合筛选条件的告警':'当前没有规则命中，仍可能存在漏报');
    return table(['最后命中 · UTC','告警规则','关联对象','命中次数','规则动作','复核状态',''],items.map(a=>`<tr data-act="alert" data-v="${a.id}">
      <td class="mono">${short(report.rows[a.last].event.time)}</td>
      <td><div class="row">${ruleIcon(a.rule)}<strong>${ruleNames[a.rule]}</strong></div></td>
      <td class="mono cut">${esc(a.group)}</td><td>${num(a.count)}</td><td>${scope(config[a.rule].action)}</td>
      <td>${tag(reviewNames[status(a)],reviewColors[status(a)])}</td><td><button class="link" aria-label="复核第 ${a.id+1} 组告警" data-act="alert" data-v="${a.id}">详情 ${icon('next',14)}</button></td></tr>`).join(''),'alert-list');
  }
  const selector=(key,label,opts)=>`<select data-filter="${key}" aria-label="${label}">${options({'':label,...opts},filter[key]||'')}</select>`;
  const search=placeholder=>`<label class="search">${icon('search',17)}<input id="query" type="search" autocomplete="off" spellcheck="false" aria-label="${placeholder}" placeholder="${placeholder}" maxlength="256" value="${esc(filter.query)}"></label>`;
  const reset=()=>`<button class="link" data-act="reset">重置筛选</button>`;
  function pager(list,render){
    const size=12;
    return render(list.slice(offset,offset+size))+`<div class="pager between">
      <span>共 ${num(list.length)} 条</span><div class="row">
      <button class="btn sm" data-act="turn" data-v="-12" ${offset?'':'disabled'} aria-label="上一页">${icon('prev',15)}</button>
      ${1+offset/size} / ${Math.max(1,Math.ceil(list.length/size))}
      <button class="btn sm" data-act="turn" data-v="12" ${offset+size>=list.length?'disabled':''} aria-label="下一页">${icon('next',15)}</button>
      </div></div>`;
  }
  function filteredTable(){
    if(page==='alerts') {
      const list=sortedAlerts().filter(a=>(!filter.rule || a.rule===filter.rule) &&
        (!filter.state || status(a)===filter.state) && a.group.toLowerCase().includes((filter.query||'').trim().toLowerCase()));
      return pager(list,alertTable);
    }
    return pager(Insights.select(report,filter),indexes=>{
      if(!indexes.length) return blank('没有符合条件的事件');
      return table(['时间 · UTC','类型','来源 / 账户','路径','结果','规则命中','模拟决策','标签',''],indexes.map(i=>{
        const {event:e,hits,action}=report.rows[i];
        return `<tr data-act="event" data-v="${i}"><td class="mono">${short(e.time)}</td><td>${e.kind==='login'?'登录':'请求'}</td>
          <td class="cut">${esc(e.client)}<div class="small muted">${esc(e.user)||'—'}</div></td><td class="mono cut">${esc(e.path)}</td>
          <td>${resultText(e)}</td><td>${hits.map(h=>ruleNames[h.rule]).join('<br>')||'—'}</td><td>${scope(action)}</td>
          <td>${labels[e.truth]}</td><td><button class="link" aria-label="事件 #${e.id} 详情" data-act="event" data-v="${i}">详情</button></td></tr>`;
      }).join(''),'event-list');
    });
  }
  const resultText=e=>e.code+(e.kind==='login'?(e.outcome==='fail'?' · 失败':' · 成功'):'');
  function reviewPage(){
    return heading('告警复核',sourceName()+' · 同规则、同对象的相邻命中间隔小于 '+config.window+' 分钟时合并。',button('nav','调整规则','adjust','','rules'))+
      `<section class="panel"><div class="filters row pad">${search('搜索关联对象')}${selector('rule','全部规则',ruleNames)}${selector('state','全部状态',reviewNames)}${reset()}</div>
      <div id="results">${filteredTable()}</div></section><p class="note">复核结论仅保留在本次会话中，不会改动样本标签或模拟决策。</p>`;
  }
  function eventPage(){
    const basis=filter.basis||'all';
    return heading('事件明细',sourceName()+' · '+rangeLabel(),datasetControls())+`<section class="panel">
      <div class="filters row pad">${search('来源、账户、路径或状态码')}${selector('kind','全部类型',{request:'请求',login:'登录'})}
      ${selector('rule','全部规则',{any:'任意命中',...ruleNames})}${selector('action','全部决策',decisions)}
      ${selector('result',basis==='all'?'检测结果':'评估结果',matrix)}${reset()}</div>
      ${basis!=='all'?`<div class="notice between">结果按「${bases[basis]}」计算。${button('nav','返回评测','prev','sm','lab')}</div>`:''}
      ${filter.impact?`<div class="notice between">${ruleNames[filter.impact.rule]} · ${impacts[filter.impact.metric]}。仍使用原规则计算。${button('nav','返回评测','prev','sm','lab')}</div>`:''}
      ${filter.range?`<div class="notice">已选时段 [${stamp(filter.range.from)}, ${stamp(filter.range.until)}) UTC</div>`:''}
      <div id="results">${filteredTable()}</div></section>
      <p class="note">按时间倒序展示。结果依据「${bases[basis]}」与样本标签计算，筛选不会改变原始窗口。</p>`;
  }

  function explanation({rule,total,value,reason='hit'}){
    if(reason==='disabled') return '此规则已关闭，不参与模拟决策。';
    if(reason==='no_user') return '未提供账户代号，不能按账户统计不同来源。';
    if(reason==='success') return '当前登录成功。该规则只标记失败登录。';
    if(reason==='not_5xx') return '当前请求未返回 5xx，只进入该路径的请求总量。';
    if(reason==='insufficient') return `此路径仅有 ${total} 条请求，未达到 ${config.minimum} 条的最低样本数。`;
    const op=reason==='hit'?'≥':'<';
    const n=config[rule].n;
    switch(rule){
      case 'login':return `同一来源 ${total} 次登录中，失败 ${value} 次 ${op} ${n} 次`;
      case 'account':return `同一账户 ${total} 次登录中，失败来源 ${value} 个 ${op} ${n} 个`;
      case 'traffic':return `同一来源请求 ${value} 次 ${op} ${n} 次`;
      case 'error':return `样本 ${total} ≥ ${config.minimum}，5xx 占比 ${value}/${total} ${op} ${n}%（约 ${rate(value/total)}，按原始分数判定）`;
    }
  }

  function impactNote(row,rule){
    const effect=Insights.impact(report,row,rule);
    if(!effect) return '';
    const detection=effect.only?'此事件将不再命中':'其他规则仍会命中';
    return `<p class="small muted">若只关闭此规则，${detection}，模拟决策${effect.changed?'改为':'仍为'}「${decisions[effect.fallback]}」。</p>`;
  }

  function eventDetail(index) {
    const row=report.rows[index], {event:e,hits,action}=row;
    const results=Analysis.explain(report,index);
    const basis=filter.basis||'all';
    const facts=[['来源',e.client],['账户',e.user||'—'],['路径',e.path],['类型与结果',(e.kind==='login'?'登录':'请求')+' · '+resultText(e)],
      ['样本标签',labels[e.truth]],['检测结果',matrix[Insights.outcome(row)]]];
    if(basis!=='all'||(hits.length && action==='allow')) {
      const key=basis==='all'?'policy':basis;
      facts.push([bases[key]+' · 评估',matrix[Insights.classify(row,key)]]);
    }
    const notes=hits.length
      ? (action==='allow'?'命中规则设为允许，仅记录观察结果。':'多条规则同时命中时，依次优先选择拒绝、限流、允许。')
      : '本条未命中，默认模拟允许。未命中不能排除风险。';
    modal('事件详情 · #'+e.id,`<div class="stack"><div class="between"><span class="mono">${stamp(e.time)} UTC</span>${scope(action)}</div>
      <div class="facts">${facts.map(([k,v])=>`<p>${k}<b>${esc(v)}</b></p>`).join('')}</div>
      <div><h3>模拟决策依据 · ${config.window} 分钟窗口</h3>
      <p class="small muted">(${stamp(e.time-config.window*60000)}, ${stamp(e.time)}] UTC</p></div>
      ${results.map(r=>`<div class="panel pad"><div class="between"><strong>${ruleNames[r.rule]}</strong>
        ${r.reason==='hit'?`<div class="row">${scope(config[r.rule].action)}<button class="link" data-act="evidence" data-v="${index}/${r.rule}">复核证据 ${icon('next',14)}</button></div>`:tag(r.reason==='disabled'?'已关闭':'未命中')}</div>
        <p>${esc(explanation(r))}</p>${impactNote(row,r.rule)}</div>`).join('')}
      <div class="notice">${notes} 所有动作只给事件打标。</div></div>`);
  }
  function detail(id,index,skip=0){
    const a=report.alerts[id], i=index??a.last, row=report.rows[i];
    const h=row.hits.find(h=>h.alertId===id);
    const evidence=Analysis.evidence(report,i,a.rule).reverse();
    const when=row.event.time;
    const draft=find('#reviewState')?.value||status(a);
    const input=`<div class="row"><select id="reviewState" aria-label="人工复核状态">${options(reviewNames,draft)}</select>${button('review','保存复核','check','primary',id)}</div>`;
    const pages=`<div class="row">${skip?button('e-page','上一页','','sm',[id,i,skip-8]):''}${skip+8<evidence.length?button('e-page','下一页','','sm',[id,i,skip+8]):''}</div>`;
    modal('告警复核 · '+ruleNames[a.rule],`<div class="stack">
      <div class="between"><div class="row">${ruleIcon(a.rule)} <b class="mono wrap">${esc(a.group)}</b> ${scope(config[a.rule].action)}</div>${input}</div>
      <div class="between"><p>共 ${num(a.count)} 次命中 · ${short(report.rows[a.first].event.time)} – ${short(report.rows[a.last].event.time)} UTC</p>
        <div class="row">${a.first!==i?button('e-page','首次命中','','sm',[id,a.first,0]):''}${a.last!==i?button('e-page','最近命中','','sm',[id,a.last,0]):''}</div></div>
      <div class="notice"><strong>${explanation(h)}</strong><p class="small">窗口 (${stamp(when-config.window*60000)}, ${stamp(when)}] UTC，含当前事件 #${row.event.id}。本条最终模拟${decisions[row.action]}。</p></div>
      <div class="between"><h3>窗口证据 · ${skip+1}–${Math.min(skip+8,evidence.length)} / ${evidence.length}</h3>${pages}</div>
      ${table(['编号','时间 · UTC','来源','账户','路径','结果','标签'],evidence.slice(skip,skip+8).map(e=>`<tr><td>${e.id}</td><td class="mono">${short(e.time)}</td><td class="cut">${esc(e.client)}</td><td class="cut">${esc(e.user)||'—'}</td><td class="cut">${esc(e.path)}</td><td>${resultText(e)}</td><td>${labels[e.truth]}</td></tr>`).join(''))}
      <p class="small muted">命中只说明达到统计阈值。共享出口、输错密码、重试或服务故障都可能产生相似记录。复核适用于本组告警。</p></div>`,'wide');
  }


  function rulesPage(draft=config){
    const number=(name,n,max)=>`<input type="number" name="${name}" min="1" max="${max}" value="${n}" required>`;
    return heading('规则与策略','先用当前事件预览效果，确认后才更新模拟结果。',button('nav','查看场景评测','chart','','lab'))+
    `<form id="policy" autocomplete="off" class="stack">
      <section class="panel pad stack"><h2>窗口设置</h2><div class="grid2">
      <label class="field">滑动窗口（分钟）${number('window',draft.window,1440)}</label>
      <label class="field">错误率最低请求数（每条路径）${number('minimum',draft.minimum,20000)}</label></div>
      <p class="muted small">窗口左开右闭，包含当前事件，排除恰好早一个窗口的事件。同一毫秒按输入顺序逐条计算。</p></section>
      <section class="panel"><div class="panel-head between"><h2>检测规则</h2>${tag('仅模拟','blue')}</div>
      ${Object.entries(rules).map(([k,[title,desc,unit]])=>`<div class="rule-form">
        <label class="switch"><input aria-label="启用${title}" type="checkbox" name="on-${k}" ${draft[k].on?'checked':''}><span></span></label>
        <div><h3>${title}</h3><p class="small muted">${desc}。${{login:'成功不清零。',account:'跳过空账户。',traffic:'登录单独统计。',error:'仅对当前 5xx 生效。'}[k]}</p></div>
        <label class="field">阈值 ≥（${unit}）${number(k,draft[k].n,k==='error'?100:20000)}</label>
        <label class="field">命中动作<select name="act-${k}">${options(decisions,draft[k].action)}</select></label>
      </div>`).join('')}</section>
      <div class="notice">默认允许。多规则同时触发时，拒绝优先于限流，限流优先于允许。选择「允许」仍记录规则命中，可在场景评测中比较检测与干预效果。限流与拒绝只作标记，不会改变后续输入。</div>
      <div class="between"><span class="muted small">预览不会改变复核记录。离开本页会舍弃未应用的修改。</span><div class="row">${button('defaults','填入默认值','refresh')}<button class="btn primary" type="submit">${icon('chart',17)}应用并重算</button></div></div>
    </form>`;
  }
  function readConfig(form){
    const fields=new FormData(form);
    const next={window:Number(fields.get('window')),minimum:Number(fields.get('minimum'))};
    for(const key of Object.keys(rules)){
      next[key]={on:fields.has('on-'+key),n:Number(fields.get(key)),action:fields.get('act-'+key)};
    }
    return next;
  }
  function changes(next){
    const lines=[];
    function add(label,before,after,unit=''){
      if(before!==after) lines.push(`${label}　${before} → ${after}${unit}`);
    }
    add('滑动窗口',config.window,next.window,' 分钟');
    add('错误率最低样本数',config.minimum,next.minimum,' 条');
    for(const [k,[label,,unit]] of Object.entries(rules)){
      const show=s=>`${s.on?'开启':'关闭'} · ≥ ${s.n} ${unit} · ${decisions[s.action]}`;
      add(label,show(config[k]),show(next[k]));
    }
    return lines;
  }
  function previewRules(form){
    const next=readConfig(form);
    const edits=changes(next);
    const draft=Analysis.run(events,next);
    const old=Insights.summary(report), after=Insights.summary(draft);
    const {tp,fp,tn,fn,unknown}=report.stats.all;
    const metrics={matched:'命中事件',groups:'告警组',limit:'模拟限流',deny:'模拟拒绝',
      fp:'检测误报',fn:'检测漏报',policyFP:'策略误报',policyFN:'策略漏报'};
    const value=n=>n==null?'—':num(n);
    const rows=Object.entries(metrics).map(([key,title])=>{
      const diff=old[key]===null?null:after[key]-old[key];
      return `<tr><td>${title}</td><td>${value(old[key])}</td><td><strong>${value(after[key])}</strong></td>
        <td>${diff?tag((diff>0?'+':'')+num(diff),'blue'):value(diff)}</td></tr>`;
    }).join('');
    const actionChanges=draft.rows.reduce((n,r,i)=>n+Number(report.rows[i].action!==r.action),0);
    const resetText=edits.length && reviews.size
      ? `确认后将清空 ${num(reviews.size)} 组复核结果。` : '';
    modal('规则变更预览',`<div class="stack preview-rules">
      <div class="notice">${edits.map(line=>`<p>${esc(line)}</p>`).join('')||'参数与当前配置相同。'}</div>
      ${events.length?`<div class="between"><b>${sourceName()} · ${num(events.length)} 条事件</b>${tag(num(actionChanges)+' 条模拟决策变化','blue')}</div>
        ${table(['指标','当前','预览','变化'],rows)}
        <p class="small muted">正常 ${num(tn+fp)} 条，风险 ${num(tp+fn)} 条，未标注 ${num(unknown)} 条。没有正常样本或风险样本时，对应的误报或漏报显示为「—」。检测看是否命中，策略看是否模拟限流或拒绝。</p>`:
        '<p>当前没有事件，无法对比效果。可以先应用配置，之后再载入样本。</p>'}
      <div class="between"><span class="small">${resetText||'预览尚未生效。'}</span>
        <div class="row">${button('close','返回修改')}${button('apply','确认应用','check','primary')}</div></div>
      </div>`);
    // Bind confirmation to this exact snapshot. Closing the dialog releases the draft.
    find('#overlay [data-act="apply"]').addEventListener('click',()=>{
      if(edits.length) reviews.clear();
      config=next; report=draft;
      go('overview');
      toast('已重算 '+num(events.length)+' 条事件');
    },{once:true});
  }

  function contributionPanel(){
    if(!events.length) return '';
    const counts=Insights.contributions(report);
    const rows=Object.entries(counts).map(([rule,values])=>{
      const cells=Object.entries(impacts).map(([metric,label])=>{
        const n=values[metric];
        return `<td>${n?`<button class="link" data-act="impact" data-v="${rule}/${metric}" aria-label="${ruleNames[rule]}，${label}，${n} 条">${num(n)}</button>`:'0'}</td>`;
      }).join('');
      return `<tr><td><strong>${ruleNames[rule]}</strong> ${config[rule].on?scope(config[rule].action):tag('已关闭')}</td>${cells}</tr>`;
    }).join('');
    return `<section class="panel contribution"><div class="panel-head between"><h2>单条规则的作用</h2>${tag('含未标注事件','blue')}</div>
      ${table(['规则与动作',...Object.values(impacts)],rows,'scores')}
      <div class="pad small muted">点击数字查看事件。前两列计数区分单独命中和共同命中。同一事件可出现在多行。最后一列假设只关闭该行规则，统计最终模拟动作会改变的事件，不改动当前配置。</div></section>`;
  }

  function scores(){
    const stat=report.stats;
    const normal=stat.all.fp+stat.all.tn, risk=stat.all.tp+stat.all.fn;
    const cols=['评估口径','TP 真阳','FP 误报','TN 真阴','FN 漏报','精确率','召回率','误报率','漏报率'];
    function cells(key,s){
      const counts=['tp','fp','tn','fn'].map(result=>{
        if((result==='fp' && !normal) || (result==='fn' && !risk)) return '<td>—</td>';
        const link=s[result] && (result==='fp'||result==='fn');
        return `<td>${link?`<button class="link" data-act="inspect" data-v="${key}/${result}" aria-label="${bases[key]}，查看 ${s[result]} 条${matrix[result]}">${num(s[result])}</button>`:num(s[result])}</td>`;
      });
      return counts.join('')+[s.precision,s.recall,s.fpr,s.fnr].map(n=>`<td>${rate(n)}</td>`).join('');
    }
    const scoreTable=table(cols,Object.entries(bases).map(([k,label])=>`<tr><td><strong>${label}</strong> ${config[k]?.on===false?tag('已关闭'):''}</td>${cells(k,stat[k])}</tr>`).join(''),'scores');
    const cases=LabData.scenes.map(s=>{
      const r=Analysis.run(LabData.create(s.id),config);
      const s0=r.stats.all;
      return `<tr><td><b>${s.title}</b><p class="muted small scenario-summary">${s.summary}</p></td><td>${num(r.rows.length)}</td><td>${s0.tp}</td><td>${s0.fp+s0.tn?s0.fp:'—'}</td><td>${s0.tp+s0.fn?s0.fn:'—'}</td><td>${rate(s0.recall)}</td><td>${button('scene','演练','play','sm',s.id)}</td></tr>`;
    }).join('');
    return heading('场景评测','用已应用的规则复算所有合成样本。标签来自演练设定或导入文件。',button('nav','调整规则','adjust','','rules'))+
      `<div class="stack"><section class="panel">
        <div class="panel-head between"><h2>${sourceName()} · 事件级效果</h2><div class="row">${stat.all.fp?button('kpi','查看误报','','sm','fp'):''}${stat.all.fn?button('kpi','查看漏报','','sm','fn'):''}</div></div>
        ${diagnostics?.quality.conflicts?`<div class="notice warn between">导入样本存在 ${num(diagnostics.quality.conflicts)} 组标签冲突。请核对后再解读评测结果。${button('issues','查看导入报告','','sm')}</div>`:''}
        ${events.length>stat.all.unknown?scoreTable:blank('没有带标签的事件，无法计算检测效果')}
        <div class="pad small muted">正常 ${num(normal)} 条，风险 ${num(risk)} 条，排除未标注 ${num(stat.all.unknown)} 条。点击误报或漏报数字可核对事件。各行均评估全部已标注事件，单条规则的漏报也包含它不处理的事件类型。缺少对应样本或分母为零显示「—」。</div>
      </section>${contributionPanel()}<section class="panel"><div class="panel-head between"><h2>合成场景对照</h2>${tag('窗口 '+config.window+' 分钟','blue')}</div>
      ${table(['场景与观察点','总事件','命中风险','误报','漏报','召回率',''],cases,'scenarios')}</section>
      <div class="notice">精确率 = TP / (TP + FP)，召回率 = TP / (TP + FN)，误报率 = FP / (FP + TN)，漏报率 = FN / (FN + TP)。没有真实业务基线时，演练数值不能作为站点防护承诺。</div></div>`;
  }
  function probePage(){
    const statusMap={idle:['尚未验证','gray'],busy:['验证中','blue'],unavailable:['未实现','orange'],passed:['本次通过','green'],failed:['验证失败','red']};
    const running=Object.values(checks).includes('busy');
    return heading('算法验证','只调用当前宿主的 Web Crypto 接口，临时密钥留在本次进程中。',
      `<button class="btn primary" data-act="probe" ${running?'disabled':''}>${icon('play',16)}${running?'验证中':'运行浏览器验证'}</button>`)+
      `<div class="stack"><div class="notice warn">实验性 API 仅验证一次本地往返，不代表协议互通、安全认证或生产接入。不会更新资产状态。</div>
      <div class="grid2">${Probe.algorithms.map((alg,j)=>{
        const s=checks[alg]||(Probe.available(globalThis.crypto?.subtle,alg)?'idle':'unavailable');
        return `<section class="panel pad stack"><div class="between"><i class="symbol blue">${icon(j?'edit':'key',21)}</i>${tag(...statusMap[s])}</div>
          <h2>${alg}</h2><h3>${j?'数字签名 · 签名与验签':'密钥建立 · 封装与解封'}</h3>
          <p>${j?'签名固定的合成消息，原消息应通过验签，另一条消息应被拒绝。用于验证消息来源与完整性，不提供消息保密。':'用临时公钥封装，再由配对私钥解封。检查两端得到的共享秘密是否一致，不处理业务正文。'}</p>
          <p class="muted small">${{idle:'通用方法可见，算法支持尚待实测。',unavailable:'当前浏览器缺少所需方法或不支持该算法，无替代实现。',passed:'本次往返满足预期，页面仅保留结果状态。',failed:'宿主调用错误或结果不符，不视为通过。',busy:'正在调用浏览器原生接口。'}[s]}</p></section>`;
      }).join('')}</div>
      <section class="panel pad stack"><h2>独立的 Node.js 验证</h2><p>在项目根目录执行以下命令，可查看本机运行时版本及临时自检结果。浏览器与 Node.js 的算法支持情况可能不同。</p><code>node src/probe.js</code>
      <p class="muted">验证只输出版本和状态，不导出密钥、签名、共享秘密或密文。通过自检不表示已迁移站点或启用 TLS。</p></section>
      <section class="panel pad stack"><h2>准备下一阶段互操作联测</h2><p>现有对称加密负责内容保护。应分别核对密钥交付、签名信任链、设备版本、协议约束、失败处理与回退，在隔离环境中评估成熟实现。密码迁移无法替代流量控制、身份校验或恢复演练。</p><div>${button('nav','打开迁移工作台','layers','','plan')}</div></section></div>`;
  }
  async function verify(){
    const token=++verifyEpoch;
    const host=globalThis.crypto?.subtle;
    for(const a of Probe.algorithms) checks[a]='busy';
    refresh();
    for(const a of Probe.algorithms) {
      const state=await Probe.testHost(host,a);
      if(token!==verifyEpoch) return;
      checks[a]=state;
      if(page==='probe') refresh();
    }
  }
  function issueList(result){
    const {duplicates,conflicts,firstConflict,anonymous,unknown,unordered}=result.quality;
    const notes=[];
    if(unordered) notes.push('发现乱序，按时间稳定排序，同一时刻保留输入顺序。');
    if(duplicates) notes.push(`有 ${num(duplicates)} 条额外的重复记录，全部保留计数，可能放大聚集程度。`);
    if(conflicts) notes.push(`${num(conflicts)} 组相同元数据同时标为正常和风险，例如第 ${firstConflict[0]} 行与第 ${firstConflict[1]} 行。保留原标签参与评测，请先核对标签冲突。`);
    if(anonymous) notes.push(`${num(anonymous)} 条登录缺少账户，仅参与按来源统计。`);
    if(unknown) notes.push(`${num(unknown)} 条未标注事件参与窗口统计，不计入误报与漏报。`);
    return `<div class="notice ${result.skipped||duplicates||conflicts?'warn':''}">有效 ${num(result.events.length)} 条，跳过 ${num(result.skipped)} 条。${result.skipped>15?'仅列出前 15 个问题。':''}
      ${notes.map(note=>`<p>${note}</p>`).join('')}</div>
      ${result.errors.length?`<ul>${result.errors.map(m=>`<li>${esc(m)}</li>`).join('')}</ul>`:''}`;
  }
  function importDialog(){
    pendingFile=null;
    modal('导入本地 CSV',`<div class="stack"><p>仅选择已脱敏的请求和登录元数据。文件留在本机，导入前先检查有效行和跳过原因。</p>
      <label class="upload">${icon('upload',24)}<strong>选择 CSV 文件</strong><span class="small muted">UTF-8 · 最多 2 MiB / 20,000 条记录</span><input type="file" id="csv" accept=".csv,text/csv" aria-label="选择 CSV 文件"></label>
      <div id="preview" class="stack" role="status"></div>
      <details><summary>查看格式与样例</summary><div class="stack"><code>time,kind,client,user,path,code,outcome,truth<br>2026-01-01T09:00:00Z,login,c1,u1,/login,401,fail,risk</code>
      <p>保留八列表头。时间必须含时区，来源和账户使用别名。路径去掉参数。login 填 ok 或 fail，request 留空。truth 可填 normal、risk、unknown 或留空。</p>
      <p>可在文件选择器中打开项目内的 examples/events.csv。完整字段约束见 README.md。</p></div></details></div>`);
  }
  async function loadFile(input){
    const picked=input.files[0];
    if(!picked) return;
    const id=++fileEpoch;
    pendingFile=null;
    const preview=find('#preview');
    preview.textContent='正在本地检查…';
    try{
      if(picked.size>LabData.MAX_BYTES) throw Error('文件超过 2 MiB。');
      const bytes=await picked.arrayBuffer();
      if(id!==fileEpoch || !preview.isConnected) return;
      let text;
      try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
      catch{throw Error('请将文件保存为 UTF-8 后重试。');}
      const result=LabData.parseCSV(text);
      result.quality=LabData.quality(result.events);
      preview.innerHTML=issueList(result)+(result.events.length?
        `<p>确认后替换当前事件并清空复核，保留规则配置。</p>${button('accept','确认导入有效记录','check','primary')}`:
        '<p>没有有效记录，原数据保持不变。</p>');
      if(result.events.length) pendingFile=result;
    } catch(e) {
      if(id===fileEpoch) preview.textContent='未导入。'+(e instanceof DOMException?'文件读取失败。':e.message);
    } finally {input.value='';}
  }
  function confirmBox(title,text,act,value='',label='确认'){
    modal(title,`<div class="stack"><p>${esc(text)}</p><div class="row end">${button('close','取消')}${button(act,label,'','primary',value)}</div></div>`);
  }
  function guide(){
    modal('使用指南',`<div class="stack"><div class="notice">老实人实验室提供离线防御演练。限流与拒绝只改变模拟标签，页面不接收或拦截站点流量。</div>
      <h3>01　选取数据</h3><p>总览默认载入混合流量演练。使用场景菜单切换样本，或选择本机脱敏 CSV。刷新将重载合成样本。</p>
      <h3>02　沿时间线复核证据</h3><p>点击图中时段或决策分布筛选事件。进入告警详情，检查窗口内记录并标注复核状态。时间统一为 UTC。</p>
      <h3>03　比较策略</h3><p>在规则与策略调整阈值，在场景评测查看误报、漏报。共享出口或后端故障也可能产生告警，请勿把异常直接认定为攻击。</p>
      <h3>04　评估后量子迁移</h3><p>在迁移工作台录入资产代号和依赖，在算法验证检查当前浏览器。无需输入任何凭据。两项工作与日志分析独立。</p>
      <p class="muted small">使用侧栏的清除数据可清空当前记录。详情、限制和发布条件见项目根目录的 README.md 与 RELEASE-CHECKLIST.md。</p></div>`);
  }


  function syncFilters() {
    offset=0;
    find('#results').innerHTML=filteredTable();
  }

  function action(a,v,element){
    if(a.startsWith('desk-')) return Desk.act(a,v);
    switch(a) {
      case 'nav': return go(v);
      case 'close': return close();
      case 'menu':
        return document.body.classList.toggle(innerWidth>900?'collapsed':'nav-open');
      case 'help':return guide();
      case 'choose':{
        const popup=find('.popup');
        popup.hidden=!popup.hidden; element.setAttribute('aria-expanded',String(!popup.hidden));
        return;
      }
      case 'scene':
        if(source==='csv'||reviews.size) return confirmBox('切换演练','当前事件和复核结果会被新场景替换。已应用的规则和迁移资产将保留。','load-scene',v,'切换');
        return replaceData(v,LabData.create(v));
      case 'load-scene':return replaceData(v,LabData.create(v));
      case 'kpi':
        if(v==='open') return go('alerts',{state:'open'});
        return go('events',({matched:{rule:'any'},denied:{action:'deny'},fp:{result:'fp'},fn:{result:'fn'}})[v]);
      case 'slice':return go('events',{action:v});
      case 'impact':{
        const [rule,metric]=v.split('/');
        return go('events',{impact:{rule,metric}});
      }
      case 'inspect':{
        const [basis,result]=v.split('/');
        return go('events',{basis,result});
      }
      case 'reset':return go(page);
      case 'turn':offset+=Number(v);find('#results').innerHTML=filteredTable();return;
      case 'alert':return detail(+v);
      case 'e-page':return detail(...v.split(',').map(Number));
      case 'review':{
        const s=find('#reviewState').value;
        if(s==='open') reviews.delete(+v);
        else reviews.set(+v,s);
        offset=0;
        close(); refresh();toast('已更新本组复核状态');return;
      }
      case 'event':return eventDetail(+v);
      case 'evidence':{
        const [i,k]=v.split('/');
        return detail(report.rows[i].hits.find(hit=>hit.rule===k).alertId,+i);
      }
      case 'defaults':find('#view').innerHTML=rulesPage(Analysis.initial());toast('已填入默认参数，应用后生效');return;
      case 'probe':return verify();
      case 'import':return importDialog();
      case 'issues':return modal('导入报告',issueList(diagnostics));
      case 'accept':{
        if(!pendingFile) return;
        const selected=pendingFile;
        pendingFile=null;
        return replaceData('csv',selected.events,selected);
      }
      case 'clear':
        return modal('清除本地数据',`<div class="stack"><p>清除本页内存中的事件、导入报告、筛选和复核状态。原文件保持不变。若选择全部清除，还将移除迁移资产和验证结果，并还原规则。</p>
          <div class="row end">${button('close','取消')}${button('erase','仅清除事件','','','events')}${button('erase','全部清除','trash','danger','all')}</div></div>`);
      case 'erase':
        if(v==='all'){ Desk.reset(); verifyEpoch++; checks={}; config=Analysis.initial(); }
        replaceData('',[]);
        toast(v==='all'?'已清除事件和迁移数据':'已清除事件与复核状态');
        return;
    }
  }
  function hideChoices(){
    const popup=find('.popup');
    if(popup){popup.hidden=true;find('[data-act=choose]').setAttribute('aria-expanded','false');}
  }
  document.addEventListener('click',e=>{
    const element=e.target.closest('[data-act]');
    if(element?.dataset.act!=='choose') hideChoices();
    if(!element || (element.form && element.type==='submit')) return;
    action(element.dataset.act,element.dataset.v||'',element);
  });
  document.addEventListener('submit',e=>{
    e.preventDefault();
    if(e.target.id.startsWith('desk-')) return Desk.submit(e.target);
    if(e.target.id==='policy') previewRules(e.target);
  });
  document.addEventListener('input',e=>{
    if(e.target.id==='query'){filter.query=e.target.value;syncFilters();}
  });
  document.addEventListener('change',e=>{
    const t=e.target;
    if(t.id==='csv') loadFile(t);
    if(t.id==='interval'){interval=Number(t.value);refresh();}
    if(t.dataset.filter){filter[t.dataset.filter]=t.value;syncFilters();}
  });
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'){hideChoices();document.body.classList.remove('nav-open');}
  });
  find('#overlay').addEventListener('close',()=>{
    if(!find('#overlay').open){
      find('#overlay').replaceChildren();
      fileEpoch++;
      pendingFile=null;
    }
  });
  // A page placed in the back/forward cache must not resurface session data.
  window.addEventListener('pagehide',()=>{
    close(); pendingFile=null; fileEpoch++; verifyEpoch++;
    config=Analysis.initial(); checks={}; Desk.reset(); replaceData('',[]);
  });
  refresh();
})();
