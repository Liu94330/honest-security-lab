(function () {
  'use strict';
  const engine = typeof module==='object' ? require('./analysis.js') : globalThis.Analysis;

  // Bins use UTC, include their left edge, and do not influence the rolling rules.
  function series(report, interval, reviews=new Map()) {
    if(![1,2,5,10,30,60].includes(interval)) throw new RangeError('分桶间隔无效');
    const {rows,alerts}=report;
    if(!rows.length) return [];
    const begin=rows[0].event.time, end=rows[rows.length-1].event.time;
    const width=Math.max(interval, Math.ceil((end-begin)/(90*60000)))*60000;
    const origin=Math.floor(begin/width)*width;
    const point=time=>Math.floor((time-origin)/width);
    const list=Array.from({length:point(end)+1},(_,i)=>({
      from:origin+i*width,until:origin+(i+1)*width,volume:0,matches:0,deny:0,pending:0
    }));
    for(const r of rows){
      const bin=list[point(r.event.time)];
      bin.volume++;
      if(r.hits.length) bin.matches++;
      if(r.action==='deny') bin.deny++;
    }
    for(const a of alerts){
      if(!reviews.has(a.id)) list[point(rows[a.first].event.time)].pending++;
    }
    return list;
  }

  // Separate a detection from the final simulated intervention. A rule which
  // observes without acting still counts toward detection.
  function classify(row,basis='all') {
    const yes=basis==='all' ? row.hits.length>0 :
      basis==='policy' ? row.action!=='allow' : row.hits.some(hit=>hit.rule===basis);
    if(row.event.truth==='normal') return yes?'fp':'tn';
    if(row.event.truth==='risk') return yes?'tp':'fn';
    return 'unknown';
  }
  const outcome=row=>classify(row);

  function summary(report) {
    const {rows,alerts,stats}=report;
    const normal=stats.all.fp+stats.all.tn, risk=stats.all.tp+stats.all.fn;
    const result={matched:0, groups:alerts.length, allow:0, limit:0, deny:0,
      fp:normal?stats.all.fp:null, fn:risk?stats.all.fn:null,
      policyFP:normal?stats.policy.fp:null, policyFN:risk?stats.policy.fn:null};
    for(const row of rows) {
      result[row.action]++;
      if(row.hits.length) result.matched++;
    }
    return result;
  }

  function impact(report, row, rule) {
    if(!row.hits.some(hit=>hit.rule===rule)) return null;
    const fallback=engine.decision(row.hits,report.config,rule);
    return {only:row.hits.length===1, shared:row.hits.length>1,
      changed:fallback!==row.action, fallback};
  }

  function contributions(report) {
    const counts={};
    for(const rule of Object.keys(report.stats)) {
      if(report.config[rule]) counts[rule]={only:0,shared:0,changed:0};
    }
    for(const row of report.rows) {
      for(const {rule} of row.hits) {
        const effect=impact(report,row,rule);
        counts[rule][effect.only?'only':'shared']++;
        if(effect.changed) counts[rule].changed++;
      }
    }
    return counts;
  }

  function select(report, filter={}) {
    const search=(filter.query||'').trim().toLowerCase();
    const result=[];
    for(let i=report.rows.length-1;i>=0;i--) {
      const row=report.rows[i], e=row.event;
      if(filter.range && (e.time<filter.range.from || e.time>=filter.range.until)) continue;
      if(filter.impact && impact(report,row,filter.impact.rule)?.[filter.impact.metric]!==true) continue;
      if(filter.kind && filter.kind!==e.kind) continue;
      if(filter.result && filter.result!==classify(row,filter.basis)) continue;
      if(filter.action && filter.action!==row.action) continue;
      if(filter.rule==='any' && !row.hits.length) continue;
      if(filter.rule && filter.rule!=='any' && !row.hits.some(h=>h.rule===filter.rule)) continue;
      if(search && ![e.client,e.user,e.path,String(e.code)].some(x=>x.toLowerCase().includes(search))) continue;
      result.push(i);
    }
    return result;
  }
  const api={series,select,outcome,classify,summary,impact,contributions};
  if(typeof module==='object') module.exports=api;
  else globalThis.Insights=api;
})();
