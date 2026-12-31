'use strict';

/* MKW historical records, v27.0. Uses only ranking.json; no external calculation services. */
const MKWRecords = (() => {
  const MODES = ['all', 'FFA', '2v2', '3v3', '4v4', '6v6'];
  const SIZE = {FFA:1, '2v2':2, '3v3':3, '4v4':4, '6v6':6};
  const DAY = 86400000, WEEK = 7 * DAY, WINDOW = 52 * WEEK;
  const TOP_N = 12;

  function dateUTC(y, m, d) {
    const t = Date.UTC(+y, +m - 1, +d);
    const v = new Date(t);
    return v.getUTCFullYear() === +y && v.getUTCMonth() === +m - 1 && v.getUTCDate() === +d ? t : null;
  }
  function parseDate(value) {
    const m = String(value ?? '').match(/(20\d{2})[-/](\d{1,2})[-/](\d{1,2})/);
    return m ? dateUTC(...m.slice(1)) : null;
  }
  function eventStart(event) {
    return parseDate(event.start_iso || event.event_date_start || event.date);
  }
  function eventEnd(event, start) {
    const explicit = parseDate(event.end_iso || event.event_date_end || event.end_date);
    if (explicit !== null) return Math.max(start, explicit);
    // E.g. 2026/10/31～11/01; support year or month rollover.
    const raw = String(event.date ?? '');
    const tail = raw.split(/[～〜]|\s+[–—-]\s+|\s+to\s+/i)[1];
    if (!tail) return start;
    const full = parseDate(tail);
    if (full !== null) return Math.max(start, full);
    const md = tail.match(/^\s*(\d{1,2})\s*[/月-]\s*(\d{1,2})/);
    const s = new Date(start);
    if (md) {
      let t = dateUTC(s.getUTCFullYear(), md[1], md[2]);
      if (t !== null && t < start) t = dateUTC(s.getUTCFullYear()+1, md[1], md[2]);
      return t !== null && t >= start ? t : start;
    }
    const dd = tail.match(/^\s*(\d{1,2})\s*日?\s*$/);
    if (dd) {
      let t = dateUTC(s.getUTCFullYear(), s.getUTCMonth()+1, dd[1]);
      if (t !== null && t < start) {
        const next = new Date(Date.UTC(s.getUTCFullYear(),s.getUTCMonth()+1,1));
        t = dateUTC(next.getUTCFullYear(),next.getUTCMonth()+1,dd[1]);
      }
      return t !== null && t >= start ? t : start;
    }
    return start;
  }
  function mondayOnOrBefore(t) {
    const day = new Date(t).getUTCDay();
    return t - ((day+6)%7)*DAY;
  }
  function dateLabel(t) {
    if (!Number.isFinite(t)) return '—';
    const d = new Date(t);
    return [d.getUTCFullYear(),String(d.getUTCMonth()+1).padStart(2,'0'),String(d.getUTCDate()).padStart(2,'0')].join('/');
  }
  function displayName(name) {
    return String(name ?? '').trim().replace(/［非公開］/g,'［MKC未登録］') || '［名称未登録］';
  }
  function resultText(value) {
    return value && typeof value === 'object' ? String(value.result ?? value.label ?? value.text ?? '') : String(value ?? '');
  }
  function resultParts(value) {
    const raw = resultText(value);
    const label = raw.split('/')[0].trim();
    // Keep this parser consistent with the existing ranking application's result culture.
    const placement = label.match(/^(\d+)(?:st|nd|rd|th|位)(?:\s*[-–]\s*(\d+)(?:st|nd|rd|th|位))?/i);
    const stage = (label.match(/\((SF|QF|[1-9]R|Finalist|Semifinalists)\)/i) || label.match(/^(SF|QF|[1-9]R|Finalist|Semifinalists)$/i) || [])[1] || '';
    const match = raw.match(/\/\s*(\d+)\s*pt/i);
    const points = match ? Number(match[1]) : 0;
    const absent = /^A\s*(?:\/|$)/i.test(raw);
    const unconfirmed = /unconfirmed|未確定/i.test(raw);
    return {place:placement ? +placement[1] : null, stage:stage.toUpperCase(), points, absent, unconfirmed};
  }
  function isPlayed(p) {
    return !p.absent && !p.unconfirmed && (p.place !== null || ['FINALIST','SF','SEMIFINALISTS','QF','4R','3R','2R','1R'].includes(p.stage));
  }
  function isFinalist(p, mode) {
    if (p.absent || p.unconfirmed || ['SF','QF','SEMIFINALISTS'].includes(p.stage) || /^[1-9]R$/.test(p.stage)) return false;
    if (p.stage === 'FINALIST') return true;
    return p.place !== null && p.place >= 1 && p.place <= 24/SIZE[mode] && p.points > 0;
  }
  function medal(p, mode) {
    // Tied actual placements use the recorded placement (1st/2nd/3rd); elimination rounds never count.
    if (p.absent || p.unconfirmed || ['SF','QF','SEMIFINALISTS'].includes(p.stage) || /^[1-9]R$/.test(p.stage)) return 0;
    return p.place !== null && p.place >= 1 && p.place <= 3 ? p.place : 0;
  }
  function prepare(data) {
    if (!data || !Array.isArray(data.events) || !Array.isArray(data.players)) throw new Error('ranking.json の形式が不正です。');
    if (!data.events.length) throw new Error('大会データがありません。');
    const allPeriods = ['全期間','通算','all','alltime','all-time','all years','すべて','全','全年度'];
    const periodFilter = String(data.filter_year ?? '').trim().toLowerCase();
    const modeFilter = String(data.filter_mode ?? '').trim().toLowerCase();
    if (periodFilter && !allPeriods.includes(periodFilter)) throw new Error('全期間の ranking.json が必要です。');
    if (modeFilter && !['全形式','all','すべて','全','all formats'].includes(modeFilter)) throw new Error('全形式の ranking.json が必要です。');
    const events = data.events.map((event,i) => {
      const start = eventStart(event);
      if (start === null || !Object.keys(SIZE).includes(event.mode)) throw new Error('大会の開催日または形式が不正です：' + (event.name ?? i));
      return {...event,i,start,end:eventEnd(event,start)};
    }).sort((a,b) => a.start-b.start || String(a.id??'').localeCompare(String(b.id??''),'en',{numeric:true}) || String(a.name??'').localeCompare(String(b.name??''),'ja') || a.i-b.i);
    if (new Set(events.filter(e=>e.id!=null).map(e=>String(e.id))).size !== events.filter(e=>e.id!=null).length)
      throw new Error('大会IDが重複しています。ranking.json を確認してください。');
    const readPopulation = (rows, label) => rows.map((p,sourceIndex) => {
      if (!p || !Array.isArray(p.results) || p.results.length !== events.length) throw new Error(label+'の大会結果数が一致しません：'+displayName(p?.name));
      return {name:displayName(p.name), sourceIndex, results:p.results.map(resultParts)};
    });
    const players = readPopulation(data.players,'選手');
    const teams = Array.isArray(data.teams6v6) ? readPopulation(data.teams6v6,'チーム') : [];
    const lastEnd = Math.max(...events.map(e=>e.end));
    // Do not extend a historical record beyond the export's date. If absent, use the last known completion date.
    const asOf = parseDate(data.updated) ?? lastEnd;
    return {events, players, teams, asOf, updated:String(data.updated??''), teamMissing:!Array.isArray(data.teams6v6)};
  }
  function selectEvents(model, mode) { return model.events.filter(e=>mode==='all'||e.mode===mode); }

  function statsFor(population, events) {
    return population.map(p => {
      let played=0, points=0, finalists=0, gold=0, silver=0, bronze=0;
      const medalEvents={gold:[],silver:[],bronze:[]};
      for (const e of events) {
        const r=p.results[e.i];
        points+=r.points;
        if (isPlayed(r)) played++;
        if (isFinalist(r,e.mode)) finalists++;
        const m=medal(r,e.mode);
        if (m===1) {gold++;medalEvents.gold.push(e);}
        else if (m===2) {silver++;medalEvents.silver.push(e);}
        else if (m===3) {bronze++;medalEvents.bronze.push(e);}
      }
      return {name:p.name, sourceIndex:p.sourceIndex, played, points, finalists, gold, silver, bronze, total:gold+silver+bronze, medalEvents};
    });
  }
  function streakFor(population, events) {
    return population.map(p => {
      let run=[], bestEvents=[];
      for (const e of events) {
        if (medal(p.results[e.i],e.mode)===1) {
          run.push(e);
          // On an equal best, retain the most recent occurrence.
          if (run.length>=bestEvents.length) bestEvents=[...run];
        } else {run=[];}
      }
      const best=bestEvents.length;
      return {name:p.name,sourceIndex:p.sourceIndex,value:best,bestStart:bestEvents[0]??null,bestEnd:bestEvents.at(-1)??null,bestEvents,ongoing:run.length===best && best>0};
    }).filter(r=>r.value>=2);
  }

  // Efficient rolling-point replay: apply only the events entering/leaving the window.
  function rollingAccumulator(population, events) {
    const scores = new Float64Array(population.length);
    const contributions = new Map();
    for(const e of events) contributions.set(e.i, Float64Array.from(population,p=>p.results[e.i].points));
    let active = new Set();
    const change=(id,sign)=>{
      const values=contributions.get(id);
      for(let i=0;i<scores.length;i++) scores[i]+=values[i]*sign;
    };
    return {
      scores,
      setVisible(completed) {
        const anchor = completed.reduce((latest,e)=>Math.max(latest,e.start),-Infinity);
        const next = new Set(completed.filter(e=>contributions.has(e.i)&&e.start>anchor-WINDOW).map(e=>e.i));
        for(const id of active) if(!next.has(id)) change(id,-1);
        for(const id of next) if(!active.has(id)) change(id,1);
        active=next;
        return scores;
      }
    };
  }
  function historicalRanking(model, players=model.players, pointEvents=model.events) {
    // The date window always uses all known events, even when the point population
    // is 6v6 teams. Only the selected pointEvents contribute to their scores.
    const {events,asOf}=model;
    const peaks = players.map(p=>({name:p.name,sourceIndex:p.sourceIndex,value:0,peakDate:null}));
    // Snapshot after every completed tournament / group of simultaneous completions.
    // The rolling cutoff is always anchored to the latest start date, as on index.html.
    const byEnd=[...events].filter(e=>e.end<=asOf).sort((a,b)=>a.end-b.end||a.start-b.start||a.i-b.i);
    const replay=rollingAccumulator(players,pointEvents);
    const completed=[];
    for(let i=0;i<byEnd.length;) {
      const end=byEnd[i].end;
      while(i<byEnd.length && byEnd[i].end===end) completed.push(byEnd[i++]);
      const scores=replay.setVisible(completed);
      for(let j=0;j<players.length;j++) {
        if(scores[j]>peaks[j].value) {peaks[j].value=scores[j];peaks[j].peakDate=end;}
      }
    }
    // Monday 00:00 JST: events ending on that day are not yet completed.
    const weeks=players.map(p=>({name:p.name,sourceIndex:p.sourceIndex,totalWeeks:0,current:0,longest:0,currentStart:null,bestStart:null,bestEnd:null,ongoing:false,periods:[]}));
    const weekly=rollingAccumulator(players,pointEvents);
    const known=[];
    let nextEvent=0, snapshots=0, lastMonday=null;
    const pointEventIds=new Set(pointEvents.map(e=>e.i));
    const firstPointEvent=byEnd.find(e=>pointEventIds.has(e.i));
    if(firstPointEvent) {
      const firstMonday=mondayOnOrBefore(firstPointEvent.end)+WEEK;
      const finalMonday=mondayOnOrBefore(asOf);
      for(let monday=firstMonday;monday<=finalMonday;monday+=WEEK){
        while(nextEvent<byEnd.length && byEnd[nextEvent].end<monday) known.push(byEnd[nextEvent++]);
        const scores=weekly.setVisible(known);
        let highest=0;
        for (const value of scores) if(value>highest) highest=value;
        snapshots++;lastMonday=monday;
        for(let j=0;j<weeks.length;j++){
          const r=weeks[j];
          if(highest>0 && scores[j]===highest){
            r.totalWeeks++;
            if(!r.current) {
              r.currentStart=monday;
              r.periods.push({start:monday,end:monday,weeks:0});
            }
            r.current++;
            const currentPeriod=r.periods[r.periods.length-1];
            currentPeriod.end=monday;
            currentPeriod.weeks++;
            if(r.current>=r.longest){r.longest=r.current;r.bestStart=r.currentStart;r.bestEnd=monday;}
          } else {r.current=0;r.currentStart=null;}
        }
      }
    }
    for(const r of weeks) r.ongoing=r.current>0;
    return {peaks,weeks,snapshots,lastMonday};
  }

  function compute(data) {
    const model=prepare(data);
    const medals={};
    const streaks={};
    for(const mode of MODES) {
      const events=selectEvents(model,mode);
      medals[mode]={events,players:statsFor(model.players,events),teams:mode==='6v6'?statsFor(model.teams,events):[]};
      streaks[mode]=streakFor(mode==='6v6'?model.teams:model.players,events);
    }
    // Apply the 70% participation requirement independently to each event selection.
    const rates={};
    for(const mode of [...MODES,'6v6-team']){
      const isTeam=mode==='6v6-team';
      const group=medals[isTeam?'6v6':mode];
      const eventCount=group.events.length;
      const minimum=Math.ceil(eventCount*7/10);
      const rows=isTeam?group.teams:group.players;
      const eligible=eventCount>0?rows.filter(r=>r.played>=minimum):[];
      rates[mode]={eventCount,minimum,eligible};
    }
    const {minimum,eligible}=rates.all;
    return {model,medals,streaks,rates,minimum,eligible,history:historicalRanking(model),teamHistory:historicalRanking(model,model.teams,medals['6v6'].events)};
  }

  function nameCompare(a,b) {return a.name.localeCompare(b.name,'ja',{numeric:true,sensitivity:'base'}) || a.sourceIndex-b.sourceIndex;}
  function ranked(rows, compare, tie) {
    const sorted=[...rows].sort((a,b)=>compare(a,b)||nameCompare(a,b));
    let currentRank=0;
    return sorted.map((r,i)=>{
      if(i===0||!tie(r,sorted[i-1])) currentRank=i+1;
      return {...r,rank:currentRank};
    });
  }
  function rankValue(rows) {return ranked(rows.filter(r=>r.value>0),(a,b)=>b.value-a.value,(a,b)=>a.value===b.value);}
  function rankRate(rows, field) {
    return ranked(rows.filter(r=>r.played>0).map(r=>({...r,numerator:r[field],value:r[field]/r.played})),
      (a,b)=>b.numerator*a.played-a.numerator*b.played,
      (a,b)=>a.numerator*b.played===b.numerator*a.played);
  }
  // A player must have a confirmed first place in EVERY individual format.
  // The all-format stats already use the existing medal rules, including tied winners.
  // Use sourceIndex instead of display name so different players cannot be conflated.
  function allFormatChampionIds(allPlayerStats) {
    return new Set(allPlayerStats.filter(r=>{
      const formats=new Set(r.medalEvents.gold.map(e=>e.mode));
      return MODES.slice(1).every(mode=>formats.has(mode));
    }).map(r=>r.sourceIndex));
  }
  // Keep the first twelve, plus explicitly included records in their true rank order.
  // Additional players tied at the original 12th-place boundary remain expandable.
  function visibleAndTies(rows,include=()=>false) {
    const last=rows[Math.min(TOP_N,rows.length)-1];
    const initial=rows.filter((r,i)=>i<TOP_N||include(r));
    const included=new Set(initial);
    return {initial,extra:last?rows.slice(TOP_N).filter(r=>r.rank===last.rank&&!included.has(r)):[]};
  }
  return {MODES,SIZE,TOP_N,DAY,WEEK,WINDOW,parseDate,dateLabel,prepare,compute,rankValue,rankRate,visibleAndTies,allFormatChampionIds,medal,isFinalist,resultParts};
})();

/* Player analysis — browser-side equivalent of the supplied Python generator. */
const MKWPlayerAnalysis = (() => {
  const R=MKWRecords;
  const FORMATS=R.MODES.slice(1);
  const periods=model=>{
    const years=[...new Set(model.events.map(e=>new Date(e.start).getUTCFullYear()).filter(y=>y>=2027))].sort((a,b)=>a-b);
    return [{id:'rolling',label:'52週ランキング'},{id:'all',label:'All season'},{id:'2025-2026season',label:'2025-2026season'},...years.map(y=>({id:y+'season',label:y+'season'}))];
  };
  function selectedEvents(model,period){
    const latest=Math.max(...model.events.map(e=>e.start));
    return model.events.filter(e=>{
      const year=new Date(e.start).getUTCFullYear();
      if(period==='all')return true;
      if(period==='rolling')return e.start>latest-R.WINDOW;
      if(period==='2025-2026season')return e.start>=Date.UTC(2025,10,1)&&e.start<=Date.UTC(2026,11,31);
      return period===year+'season'&&year>=2027;
    });
  }
  // Period labels are inclusive tournament START-date selection windows.
  function periodTitle(model,period,label){
    if(period!=='all'&&period!=='rolling')return label;
    const starts=model.events.map(e=>e.start);
    if(!starts.length)return label;
    const last=Math.max(...starts);
    const first=period==='rolling'?last-R.WINDOW+R.DAY:Math.min(...starts);
    const short=period==='rolling'?'52週':label;
    return short+'（'+R.dateLabel(first)+'～'+R.dateLabel(last)+'）';
  }
  const resultText=x=>x&&typeof x==='object'?String(x.result??x.label??x.text??''):String(x??'');
  const stageOf=label=>(label.match(/\((SF|QF|[1-9]R|Finalist|Semifinalists)\)/i)||label.match(/^(SF|QF|[1-9]R|Finalist|Semifinalists)\b/i)||[])[1]?.toUpperCase()||'';
  const placeOf=label=>Number((label.match(/^(\d+)(?:st|nd|rd|th|位)/i)||[])[1])||null;
  function ordinal(n){
    if(!Number.isFinite(n)||n<=0)return '—';
    return n+((n%100>=10&&n%100<=20)?'th':({1:'st',2:'nd',3:'rd'}[n%10]||'th'));
  }
  const sortName=(a,b)=>a.name.localeCompare(b.name,'ja',{numeric:true,sensitivity:'base'})||a.sourceIndex-b.sourceIndex;
  function assignRanks(rows,score,key){
    const ordered=[...rows].sort((a,b)=>score(b)-score(a)||sortName(a,b));
    let prior=null,rank=0;
    ordered.forEach((row,i)=>{const val=score(row);if(i===0||val!==prior)rank=i+1;prior=val;key(row,rank);});
    return ordered;
  }
  function analyze(data,model,period){
    const events=selectedEvents(model,period);
    const rows=[];
    for(const player of model.players){
      const formats=Object.fromEntries(FORMATS.map(m=>[m,0]));
      const formatParts={...formats};
      let participations=0,wins=0,runnerUps=0,finalists=0;
      const entries=[],absences=[];
      for(const e of events){
        const raw=resultText(data.players[player.sourceIndex].results[e.i]);
        const label=raw.split('/')[0].trim(), stage=stageOf(label), place=placeOf(label);
        const points=Number((raw.match(/\b(\d[\d,]*)\s*pts?\b/i)||[])[1]?.replace(/,/g,'')||0);
        formats[e.mode]+=points;
        // Explicit absences appear in the results image only, never in stats or radar highlights.
        // Unknown/unconfirmed results remain excluded; they are not assumed to be absences.
        if(!raw.trim()||/^[-—]$/.test(raw.trim())||/unconfirmed|未確定/i.test(raw))continue;
        const eventName=String(e.name??'大会名不明');
        const type=/^MKB/i.test(eventName)?0:/summit/i.test(eventName)?1:2;
        if(/^A\s*(?:\/|$)/i.test(raw)){
          absences.push({event:e,eventName:eventName.replace(/^MKB\s+/i,''),points:0,display:'A',priority:900000,type,badge:'',resultLabel:'A'});
          continue;
        }
        participations++;formatParts[e.mode]++;
        const eliminated=['SF','QF','SEMIFINALISTS'].includes(stage)||/^[1-9]R$/.test(stage);
        const finalist=!eliminated&&(stage==='FINALIST'||(place!==null&&place<=24/R.SIZE[e.mode]&&points>0));
        if(finalist){finalists++;if(place===1)wins++;else if(place===2)runnerUps++;}
        const display=eliminated?(stage==='SEMIFINALISTS'?'SF':stage):place!==null?ordinal(place):stage==='FINALIST'?'Finalist':'—';
        const priority=eliminated?({SF:100,SEMIFINALISTS:100,QF:200,'4R':300,'3R':400,'2R':500,'1R':600}[stage]||900000):place??(stage==='FINALIST'?25:900000);
        const badge=eliminated?'':stage==='FINALIST'?'other':place===1?'first':place===2?'second':place===3?'third':finalist?'other':'';
        entries.push({event:e,eventName:eventName.replace(/^MKB\s+/i,''),points,display,priority,type,badge,resultLabel:eliminated?display:label.replace(/Semifinalists/ig,'SF')});
      }
      const points=Object.values(formats).reduce((a,b)=>a+b,0);
      if(!points&&!participations)continue;
      entries.sort((a,b)=>b.points-a.points||a.priority-b.priority||FORMATS.indexOf(a.event.mode)-FORMATS.indexOf(b.event.mode)||a.type-b.type||a.event.start-b.event.start||a.event.i-b.event.i);
      const history=[...entries,...absences].sort((a,b)=>b.event.start-a.event.start||b.event.end-a.event.end||a.event.i-b.event.i);
      rows.push({name:player.name,sourceIndex:player.sourceIndex,points,participations,wins,runnerUps,finalists,formats,formatParts,formatRanks:{},highlights:entries.slice(0,8),history});
    }
    const ranked=assignRanks(rows,r=>r.points,(r,n)=>r.rank=n);
    for(const mode of FORMATS)assignRanks(rows,r=>r.formats[mode],(r,n)=>r.formatRanks[mode]=n);
    return {rows:ranked,eventCount:events.length};
  }
  const COLORS={bg:'#101d36',accent:'#3577ED',card:'#f6f8fd',alt:'#eaf0fa',ink:'#152c4d',muted:'#476185',points:'#2454a0',line:'#2670d1',rule:'#d3dfef'};
  const BADGES={first:['#fff0bc','#765309'],second:['#deefff','#245b8b'],third:['#f5e6d4','#815322'],other:['#f1e7fa','#66517e']};
  const fmt=n=>Number(n).toLocaleString('ja-JP');
  const pts=n=>fmt(n)+' pts';
  function draw(canvas,row,periodLabel,updated){
    const W=1500,H=1000;
    canvas.width=W;canvas.height=H;
    const ctx=canvas.getContext('2d');
    if(!ctx)throw new Error('Canvasに対応したブラウザが必要です。');
    // The browser uses local Japanese fonts; no external images or web fonts.
    const fonts='"Yu Gothic","YuGothic","Meiryo","Noto Sans CJK JP","Noto Sans JP",system-ui,sans-serif';
    const font=(size,bold=true)=>{ctx.font=(bold?'700 ':'400 ')+size+'px '+fonts;};
    const measure=(t,size,bold=true)=>{font(size,bold);return ctx.measureText(t).width;};
    function fit(t,max,size,min=12,bold=true){for(let s=size;s>min;s--)if(measure(t,s,bold)<=max)return s;return min;}
    function ellipsis(t,max,size,bold=true){
      if(measure(t,size,bold)<=max)return t;
      const chars=Array.from(t);while(chars.length&&measure(chars.join('')+'…',size,bold)>max)chars.pop();
      return chars.join('')+'…';
    }
    function text(t,x,y,size,color=COLORS.ink,align='left',bold=true){
      font(size,bold);ctx.textAlign=align;ctx.textBaseline='middle';ctx.fillStyle=color;ctx.fillText(t,x,y);
    }
    function fitted(t,x,y,max,size,color,align='left',bold=true,min=12){
      const s=fit(t,max,size,min,bold);text(ellipsis(t,max,s,bold),x,y,s,color,align,bold);
    }
    function rect(x,y,w,h,r,fill){
      ctx.beginPath();ctx.moveTo(x+r,y);ctx.lineTo(x+w-r,y);ctx.quadraticCurveTo(x+w,y,x+w,y+r);
      ctx.lineTo(x+w,y+h-r);ctx.quadraticCurveTo(x+w,y+h,x+w-r,y+h);
      ctx.lineTo(x+r,y+h);ctx.quadraticCurveTo(x,y+h,x,y+h-r);ctx.lineTo(x,y+r);ctx.quadraticCurveTo(x,y,x+r,y);ctx.closePath();
      ctx.fillStyle=fill;ctx.fill();
    }
    function line(x1,y1,x2,y2,color=COLORS.rule,width=2){ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.strokeStyle=color;ctx.lineWidth=width;ctx.stroke();}
    function polygon(points,fill,stroke,width=2){
      ctx.beginPath();points.forEach(([x,y],i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));ctx.closePath();
      if(fill){ctx.fillStyle=fill;ctx.fill();}
      if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=width;ctx.lineJoin='round';ctx.stroke();}
    }
    ctx.fillStyle=COLORS.bg;ctx.fillRect(0,0,W,H);ctx.fillStyle=COLORS.accent;ctx.fillRect(0,0,W,14);
    const title='マリオカートワールド 24p大規模大会 '+periodLabel.replace(/ランキング$/,'');
    const mode='全形式';
    let titleSize=44;while(titleSize>20&&measure(title,titleSize)+measure(mode,titleSize)+54>1416)titleSize--;
    const tw=measure(title,titleSize),bw=measure(mode,titleSize)+36;
    text(title,42,56,titleSize,'#f5f8ff');rect(42+tw+18,27,bw,60,10,COLORS.accent);text(mode,42+tw+18+bw/2,57,titleSize,'#fff','center');
    rect(28,106,628,282,20,COLORS.card);rect(28,404,628,518,20,COLORS.card);rect(674,106,798,816,20,COLORS.card);
    text('PLAYER NAME / RANK',54,139,25,COLORS.muted);
    const rank=ordinal(row.rank),separator=' / ';
    let ns=75;
    while(ns>24&&measure(row.name,ns)+measure(separator,Math.round(ns*.72),false)+measure(rank,Math.round(ns*.88))+12>576)ns--;
    const rs=Math.round(ns*.88),ss=Math.round(ns*.72);
    const nw=Math.max(80,576-measure(separator,ss,false)-measure(rank,rs)-12);
    const displayName=ellipsis(row.name,nw,ns);
    text(displayName,54,211,ns);let x=54+measure(displayName,ns)+8;
    text(separator,x,215,ss,'#8da0bd','left',false);x+=measure(separator,ss,false);
    text(rank,x,213,rs);
    line(52,291,632,291);
    const stats=[['出場大会',fmt(row.participations),106],['優勝',fmt(row.wins),76],['準優勝',fmt(row.runnerUps),88],['決勝進出',fmt(row.finalists),110],['総獲得ポイント',pts(row.points),200]];
    let left=52;
    stats.forEach(([cap,val,w],i)=>{
      if(i===4)line(left,301,left,375);
      fitted(cap,left+w/2,311,w-8,18,COLORS.muted,'center',true,13);
      fitted(val,left+w/2,350,w-8,29,COLORS.points,'center',true,14);
      left+=w;
    });
    text('主な大会成績',53,433,31);line(52,458,632,458);
    row.highlights.forEach((e,i)=>{
      const y=466+i*56;
      if(i%2)rect(43,y-3,598,54,8,COLORS.alt);
      text(R.dateLabel(e.event.start),53,y+27,17,'#334d70','left',false);
      fitted(e.eventName,163,y+25,259,21,COLORS.ink,'left',true,17);
      const badge=BADGES[e.badge];
      if(badge)rect(439,y+5,73,41,8,badge[0]);
      fitted(e.display,475.5,y+25,67,23,badge?badge[1]:'#1b2638','center',true,15);
      fitted(pts(e.points),630,y+27,111,21,COLORS.points,'right',true,15);
    });
    if(!row.highlights.length)text('対象期間の大会成績はありません。',53,505,24,COLORS.muted);
    text('形式別獲得ポイント',704,141,34);line(704,175,1442,175);
    const cx=1073,cy=620,base=8000,angles=FORMATS.map((_,i)=>(-90+i*72)*Math.PI/180);
    let radius=310;
    angles.forEach((a,i)=>{
      const f=Math.max(1,row.formats[FORMATS[i]]/base),dx=Math.cos(a)*f,dy=Math.sin(a)*f;
      if(dx>1e-9)radius=Math.min(radius,(1453-cx)/dx);else if(dx< -1e-9)radius=Math.min(radius,(cx-693)/-dx);
      if(dy>1e-9)radius=Math.min(radius,(900-cy)/dy);else if(dy< -1e-9)radius=Math.min(radius,(cy-187)/-dy);
    });
    const point=(a,f)=>[cx+Math.cos(a)*radius*f,cy+Math.sin(a)*radius*f];
    for(let i=1;i<=4;i++)polygon(angles.map(a=>point(a,i/4)),null,'#c9d8eb',2);
    for(const a of angles){const [px,py]=point(a,1);line(cx,cy,px,py,'#b8cae0');}
    const vertices=angles.map((a,i)=>point(a,row.formats[FORMATS[i]]/base));
    polygon(vertices,'rgba(47,125,225,0.247)',COLORS.line,7);
    for(const [px,py] of vertices){ctx.beginPath();ctx.arc(px,py,8,0,2*Math.PI);ctx.fillStyle='#fff';ctx.fill();ctx.strokeStyle=COLORS.line;ctx.lineWidth=4;ctx.stroke();}
    for(let i=1;i<=4;i++){if(radius<90&&i%2)continue;const [,y]=point(angles[0],i/4);text(fmt(i*2000),cx-12,y,18,COLORS.muted,'right',false);}
    const position=[[cx-(row.formats.FFA>base?135:0),184],[1374,380],[1364,779],[782,779],[772,380]];
    FORMATS.forEach((m,i)=>{
      const [px,py]=position[i];
      text(m,px,py+17,31,COLORS.ink,'center');
      fitted(pts(row.formats[m]),px,py+55,192,28,COLORS.points,'center',true,15);
      fitted('出場 '+fmt(row.formatParts[m])+'大会 / '+(row.formatParts[m]?ordinal(row.formatRanks[m]):'—'),px,py+86,192,19,COLORS.muted,'center',true,12);
    });
    const url='ランキング詳細は https://mkw-bit.github.io/mkw-ranking を参照してください。';
    fitted(url,40,944,1420,18,'#b7c9e4','left',false,13);
    const disclaimer='MKCentralおよびMKBとは関係なく、両団体の運営・公認・協賛によるものではありません。';
    const timestamp=String(updated||'').replace(/^(\d{4})-(\d{2})-(\d{2})/,'$1/$2/$3').replace(/\s*\+0900$/,'（JST）');
    const dateText=timestamp?'データ更新：'+timestamp:'';
    const dateSize=dateText?fit(dateText,640,24,16,false):24;
    const dateWidth=dateText?measure(dateText,dateSize,false)+20:0;
    fitted(disclaimer,40,973,1420-dateWidth,18,'#96aecf','left',false,12);
    if(dateText)text(dateText,1460,973,dateSize,'#b7c9e4','right',false);
  }
  // A long career history is split at a fixed row count to keep each PNG
  // legible and well within mobile browser canvas-size limits.
  const RESULT_PAGE_SIZE=40;
  function resultsPage(row,requested=0){
    const history=row.history||[];
    const totalPages=Math.max(1,Math.ceil(history.length/RESULT_PAGE_SIZE));
    const p=Number.isFinite(requested)?Math.floor(requested):0;
    const page=Math.max(0,Math.min(p,totalPages-1));
    const offset=page*RESULT_PAGE_SIZE;
    return {page,totalPages,offset,total:history.length,entries:history.slice(offset,offset+RESULT_PAGE_SIZE)};
  }
  function eventDateRange(e){
    const start=R.dateLabel(e.start),end=R.dateLabel(e.end);
    return start===end?start:start+'～'+(start.slice(0,4)===end.slice(0,4)?end.slice(5):end);
  }
  function drawResults(canvas,row,periodLabel,updated,requestedPage=0){
    const page=resultsPage(row,requestedPage);
    const W=1400,rowH=55,bodyTop=350;
    const tableBottom=bodyTop+Math.max(1,page.entries.length)*rowH+14;
    const H=tableBottom+96;
    canvas.width=W;canvas.height=H;
    const ctx=canvas.getContext('2d');
    if(!ctx)throw new Error('Canvasに対応したブラウザが必要です。');
    const fonts='"Yu Gothic","YuGothic","Meiryo","Noto Sans CJK JP","Noto Sans JP",system-ui,sans-serif';
    const font=(s,bold=true)=>{ctx.font=(bold?'700 ':'400 ')+s+'px '+fonts;};
    const measure=(t,s,bold=true)=>{font(s,bold);return ctx.measureText(String(t)).width;};
    function text(t,x,y,s,color=COLORS.ink,align='left',bold=true){
      font(s,bold);ctx.fillStyle=color;ctx.textAlign=align;ctx.textBaseline='middle';ctx.fillText(String(t),x,y);
    }
    function fitted(t,x,y,max,s,color=COLORS.ink,align='left',bold=true,min=15){
      const value=String(t);
      while(s>min&&measure(value,s,bold)>max)s--;
      const chars=Array.from(value);
      let shown=value;
      if(measure(shown,s,bold)>max){
        while(chars.length&&measure(chars.join('')+'…',s,bold)>max)chars.pop();
        shown=chars.join('')+'…';
      }
      text(shown,x,y,s,color,align,bold);
    }
    function rect(x,y,w,h,r,fill){
      ctx.beginPath();ctx.moveTo(x+r,y);ctx.lineTo(x+w-r,y);ctx.quadraticCurveTo(x+w,y,x+w,y+r);
      ctx.lineTo(x+w,y+h-r);ctx.quadraticCurveTo(x+w,y+h,x+w-r,y+h);
      ctx.lineTo(x+r,y+h);ctx.quadraticCurveTo(x,y+h,x,y+h-r);
      ctx.lineTo(x,y+r);ctx.quadraticCurveTo(x,y,x+r,y);ctx.closePath();
      ctx.fillStyle=fill;ctx.fill();
    }
    function line(x1,y1,x2,y2,color=COLORS.rule,width=2){
      ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.strokeStyle=color;ctx.lineWidth=width;ctx.stroke();
    }
    ctx.fillStyle=COLORS.bg;ctx.fillRect(0,0,W,H);
    ctx.fillStyle=COLORS.accent;ctx.fillRect(0,0,W,14);
    const title='マリオカートワールド 24p大規模大会 '+periodLabel.replace(/ランキング$/,'');
    fitted(title,40,54,1172,40,'#f5f8ff','left',true,22);
    rect(1232,26,128,54,9,COLORS.accent);text('全形式',1296,53,28,'#fff','center');
    // The same rank and points as the selected radar image, not a separate ranking.
    rect(28,96,1344,140,18,COLORS.card);
    text('PLAYER NAME / RANK',54,123,23,COLORS.muted);
    fitted(row.name+' / '+ordinal(row.rank),54,181,738,55,COLORS.ink,'left',true,24);
    line(832,120,832,214);line(1054,120,1054,214);
    text('出場大会',943,133,21,COLORS.muted,'center');
    fitted(fmt(row.participations)+'大会',943,183,198,39,COLORS.points,'center',true,21);
    text('総獲得ポイント',1206,133,21,COLORS.muted,'center');
    fitted(pts(row.points),1206,183,266,39,COLORS.points,'center',true,21);
    // Retain final placements; elimination rounds show only the stage; explicit absences show A / 0 pts.
    rect(28,252,1344,tableBottom-252,18,COLORS.card);
    text('大会結果一覧',54,281,32,COLORS.ink);
    // Compact, colour-matched legend to the right of the result-table title.
    const legend=[
      {label:'優勝',badge:BADGES.first},{label:'準優勝',badge:BADGES.second},
      {label:'3位',badge:BADGES.third},{label:'Finalist',badge:BADGES.other},
      {label:'SF：準決勝'},{label:'QF：準々決勝'},{label:'A：欠場'}
    ];
    const legendLeft=54+measure('大会結果一覧',32)+28,legendRight=1344;
    let legendSize=23,legendGap=16;
    const legendWidths=()=>legend.map(item=>measure(item.label,legendSize)+(item.badge?24:0));
    let widths=legendWidths(),legendWidth=()=>widths.reduce((a,b)=>a+b,0)+legendGap*(legend.length-1);
    while(legendSize>15&&legendWidth()>legendRight-legendLeft){legendSize--;widths=legendWidths();}
    if(legendWidth()>legendRight-legendLeft)legendGap=8;
    let lx=legendRight-legendWidth();
    legend.forEach((item,i)=>{
      const w=widths[i];
      if(item.badge){
        rect(lx,264,w,34,7,item.badge[0]);
        text(item.label,lx+w/2,281,legendSize,item.badge[1],'center');
      }else{
        text(item.label,lx,281,legendSize,COLORS.muted);
      }
      lx+=w+legendGap;
    });
    line(54,306,1344,306);
    const labelY=329;
    text('開催日',54,labelY,21,COLORS.muted);
    text('大会名',322,labelY,21,COLORS.muted);
    text('形式',813,labelY,21,COLORS.muted,'center');
    text('成績',1002,labelY,21,COLORS.muted,'center');
    text('Points',1344,labelY,21,COLORS.muted,'right');
    line(54,346,1344,346);
    page.entries.forEach((entry,i)=>{
      const y=bodyTop+i*rowH;
      if(i%2)rect(44,y+1,1312,rowH-2,7,COLORS.alt);
      fitted(eventDateRange(entry.event),54,y+rowH/2,250,23,COLORS.muted,'left',false,17);
      fitted(String(entry.eventName??'大会名不明'),322,y+rowH/2,427,27,COLORS.ink,'left',true,17);
      fitted(entry.event.mode,813,y+rowH/2,95,24,COLORS.ink,'center',true,17);
      const badge=BADGES[entry.badge];
      if(badge)rect(907,y+6,190,rowH-12,8,badge[0]);
      fitted(entry.resultLabel||entry.display,1002,y+rowH/2,180,25,badge?badge[1]:COLORS.ink,'center',true,15);
      fitted(pts(entry.points),1344,y+rowH/2,216,26,COLORS.points,'right',true,18);
    });
    if(!page.entries.length)text('対象期間の大会成績はありません。',54,bodyTop+rowH/2,23,COLORS.muted);
    const updatedText=String(updated||'').replace(/^(\d{4})-(\d{2})-(\d{2})/,'$1/$2/$3').replace(/\s*\+0900$/,'（JST）');
    const pageInfo=page.totalPages>1?((page.offset+1)+'～'+(page.offset+page.entries.length)+' / '+fmt(page.total)+'大会　('+ (page.page+1)+' / '+page.totalPages+')'):'';
    const pageInfoWidth=pageInfo?measure(pageInfo,19)+24:0;
    fitted('ランキング詳細は https://mkw-bit.github.io/mkw-ranking/ を参照してください。',40,tableBottom+20,1320-pageInfoWidth,18,'#b7c9e4','left',false,14);
    if(pageInfo)text(pageInfo,1360,tableBottom+20,19,'#b7c9e4','right');
    fitted('MKCentralおよびMKBとは関係なく、両団体の運営・公認・協賛によるものではありません。',40,tableBottom+47,1320,18,'#96aecf','left',false,13);
    if(updatedText)fitted('データ更新：'+updatedText,1360,tableBottom+74,1320,23,'#b7c9e4','right',false,16);
    return page;
  }
  return {periods,selectedEvents,periodTitle,analyze,ordinal,draw,drawResults,resultsPage,eventDateRange};
})();

// Export calculation helpers for offline verification without requiring a DOM.
if(typeof module!=='undefined' && module.exports) module.exports={...MKWRecords,PlayerAnalysis:MKWPlayerAnalysis};
if(typeof document!=='undefined') {
  (() => {
    const $=id=>document.getElementById(id);
    const {dateLabel,MODES,rankValue,rankRate,visibleAndTies}=MKWRecords;
    const num=n=>Number(n).toLocaleString('ja-JP');
    function element(tag,cls='',text){
      const el=document.createElement(tag);
      if(cls) el.className=cls;
      if(text!==undefined) el.textContent=String(text);
      return el;
    }
    const modeName=mode=>mode==='all'?'全形式':mode;
    let report=null, rawData=null, category='medals';
    let grandSlamIds=new Set();
    const tabs=[...document.querySelectorAll('.record-tab')];
    const tabKeys=new Set(tabs.map(b=>b.dataset.category));
    const tabFromHash=()=>{const key=window.location.hash.slice(1);return tabKeys.has(key)?key:'medals';};
    const pointsDialog=$('points-dialog');

    // Same point matrix as the existing index.html / app.js; shared site CSS.
    function renderPoints(){
      const finalFFA=[1800,1200,1080,800,800,800,720,720,720,720,720,720,540,540,540,540,540,540,540,540,540,540,540,540];
      const modes=['FFA','2v2','3v3','4v4','6v6'];
      const table=element('table','points-grid points-all');
      const thead=element('thead'),hr=element('tr');
      ['順位',...modes].forEach(s=>hr.append(element('th','',s)));
      thead.append(hr);table.append(thead);
      const tbody=element('tbody');
      for(let rank=1;rank<=24;rank++){
        const tr=element('tr');tr.append(element('td','',rank+'位'));
        for(const mode of modes){
          const size=MKWRecords.SIZE[mode];
          const points=rank*size<=24?finalFFA.slice((rank-1)*size,rank*size).reduce((a,b)=>a+b,0)/size:null;
          tr.append(element('td','num',points===null?'—':num(points)));
        }
        tbody.append(tr);
      }
      for(const [round,points] of [['SF',360],['QF',180],['4R',90],['3R',45],['2R',25],['1R',10]]){
        const tr=element('tr','elimination-row');tr.append(element('td','',round));
        for(const _ of modes)tr.append(element('td','num',num(points)));
        tbody.append(tr);
      }
      table.append(tbody);$('points-table').replaceChildren(table);
    }
    renderPoints();
    $('close-points').addEventListener('click',()=>pointsDialog.close());
    pointsDialog.addEventListener('click',event=>{if(event.target===pointsDialog)pointsDialog.close();});

    // Native modal: keyboard dismissal, focus trapping, and restoration.
    const rulesDialog=$('rules-dialog');
    $('open-rules').addEventListener('click',()=>{if(!rulesDialog.open)rulesDialog.showModal();});
    $('close-rules').addEventListener('click',()=>rulesDialog.close());
    rulesDialog.addEventListener('click',event=>{if(event.target===rulesDialog)rulesDialog.close();});

    // Scroll to the selected format, leaving the full sticky navigation visible.
    for(const mode of MODES){
      $('jump-'+mode).addEventListener('click',()=>{
        const target=$('format-'+mode);
        if(!target)return;
        const top=target.getBoundingClientRect().top+window.scrollY-$('record-sticky-nav').getBoundingClientRect().height-10;
        const behavior=window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth';
        window.scrollTo({top:Math.max(0,top),behavior});
      });
    }


    function status(text){$('record-status').textContent=text;$('record-status').hidden=!text;}
    function alert(text){$('record-alert').textContent=text;$('record-alert').hidden=!text;}
    let eventListId=0;
    function card({title,kind='プレイヤー',accent='blue',rows,valueHeading='Record',format=r=>num(r.value),detailHeading=null,detail=null,extraClass='',detailNumeric=false,note='',eventsFor=null,showPoints=false,showGrandSlam=false}){
      const section=element('article','record-card '+extraClass);
      section.dataset.accent=accent;
      const head=element('div','record-card-head'+(note?' record-head-with-note':''));
      head.append(element('h3','',title));
      if(note)head.append(element('span','record-card-note',note));
      if(showPoints){
        const button=element('button','record-points-button','Points配点表');
        button.type='button';
        button.setAttribute('aria-haspopup','dialog');button.setAttribute('aria-controls','points-dialog');
        button.addEventListener('click',()=>{if(!pointsDialog.open)pointsDialog.showModal();});
        head.append(button);
      }
      if(kind==='チーム' && category!=='teams')head.append(element('span','record-unit','Team'));
      section.append(head);
      if(!rows.length){section.append(element('p','record-empty','該当する記録はありません。'));return section;}
      const scroll=element('div','record-scroll');
      const table=element('table','record-table'+(detailHeading?' record-table-with-detail':'')+(detailNumeric?' record-table-numeric-detail':''));
      table.setAttribute('aria-label',title);
      const thead=element('thead'), hr=element('tr');
      hr.append(element('th','record-rank','Rank'),element('th','',kind==='チーム'?'Team Name':'Player Name'),element('th','num',valueHeading));
      if(detailHeading) hr.append(element('th',detailNumeric?'num':'',detailHeading));
      thead.append(hr);
      const tbody=element('tbody');
      const {initial,extra}=visibleAndTies(rows,r=>showGrandSlam&&grandSlamIds.has(r.sourceIndex));
      function row(r,i){
        const tr=element('tr',(r.rank===1?'record-first':'')+(eventsFor?' record-main-row'+(i%2?' record-alt-row':''):''));
        const name=element('td','record-name');
        let expandedRow=null;
        if(eventsFor){
          const button=element('button','record-medal-name',r.name);
          button.type='button';
          button.setAttribute('aria-expanded','false');
          // The star follows the whole name/expand button, including its triangle.
          name.append(button);
          if(showGrandSlam&&grandSlamIds.has(r.sourceIndex)){
            const star=element('span','record-grand-slam-star','☆');
            star.title='全形式制覇（FFA・2v2・3v3・4v4・6v6）';
            star.setAttribute('role','img');
            star.setAttribute('aria-label','全形式制覇');
            name.append(star);
          }
          expandedRow=element('tr','record-medal-detail');
          const id='record-medal-events-'+(++eventListId);
          expandedRow.id=id;
          expandedRow.hidden=true;
          button.setAttribute('aria-controls',id);
          const cell=element('td');cell.setAttribute('colspan','3');
          const list=element('ul','record-medal-events');
          for(const e of [...eventsFor(r)].reverse()){
            const li=element('li');
            // The most recent matching tournament is first.
            li.append(element('span','record-medal-event-name',String(e.name??'大会名不明')),
                      element('span','record-medal-event-date',dateLabel(e.start)===dateLabel(e.end)?dateLabel(e.start):dateLabel(e.start)+'～'+(dateLabel(e.start).slice(0,4)===dateLabel(e.end).slice(0,4)?dateLabel(e.end).slice(5):dateLabel(e.end))));
            list.append(li);
          }
          cell.append(list);expandedRow.append(cell);
          button.addEventListener('click',()=>{
            const opened=button.getAttribute('aria-expanded')==='true';
            expandedRow.hidden=opened;
            button.setAttribute('aria-expanded',String(!opened));
          });
        } else {name.textContent=r.name;}
        tr.append(element('td','record-rank',r.rank),name,element('td','record-value',format(r)));
        if(detailHeading){
          const td=element('td',detailNumeric?'record-value':'record-detail');
          const content=detail(r);
          if(typeof content==='string')td.textContent=content;
          else if(content)td.append(content);
          tr.append(td);
        }
        return expandedRow?[tr,expandedRow]:[tr];
      }
      // Reinsert tied rows in their true rank order, not after any forced-in
      // Grand Slam players. Reusing nodes preserves opened tournament details.
      const initialSet=new Set(initial),extraSet=new Set(extra),rowNodes=new Map();
      function renderRows(showTies){
        const displayed=rows.filter(r=>initialSet.has(r)||(showTies&&extraSet.has(r)));
        const nodes=displayed.flatMap((r,i)=>{
          if(!rowNodes.has(r))rowNodes.set(r,row(r,i));
          const group=rowNodes.get(r);
          if(eventsFor)group[0].classList.toggle('record-alt-row',i%2===1);
          return group;
        });
        tbody.replaceChildren(...nodes);
      }
      renderRows(false);
      table.append(thead,tbody);scroll.append(table);section.append(scroll);
      if(extra.length){
        const more=element('button','record-expand','12番目と同率の'+extra.length+'件を表示');
        more.type='button';more.setAttribute('aria-expanded','false');
        more.addEventListener('click',()=>{
          const open=more.getAttribute('aria-expanded')==='true';
          renderRows(!open);
          more.setAttribute('aria-expanded',String(!open));
          more.textContent=open?'12番目と同率の'+extra.length+'件を表示':'同率の追加表示を閉じる';
        });
        section.append(more);
      }
      return section;
    }
    const fromStat=(rows,key)=>rankValue(rows.map(r=>({...r,value:r[key]})));
    const countCard=(title,rows,key,accent,kind='プレイヤー')=>{
      const showGrandSlam=key==='gold'&&kind==='プレイヤー';
      return card({title,kind,accent,rows:fromStat(rows,key),valueHeading:'回数',format:r=>num(r.value)+'回',
        extraClass:'record-medal-card',eventsFor:r=>r.medalEvents[key],showGrandSlam,
        note:showGrandSlam?'※ ☆マークは全形式制覇Player':''});
    };
    function ongoingDetail(text,ongoing) {
      const el=element('span','',text);
      if(ongoing) el.append(element('span','record-ongoing','継続中'));
      return el;
    }
    function dateRange(start,end){
      if(!Number.isFinite(start)||!Number.isFinite(end)) return '—';
      return start===end?dateLabel(start):dateLabel(start)+' – '+dateLabel(end);
    }
    function listDetail(lines){
      const el=element('div','record-detail-lines');
      lines.forEach(line=>el.append(line));
      return el;
    }
    function streakDetail(r){
      const lines=r.bestEvents.map((e,i)=>{
        const line=element('span','record-detail-line');
        const name=element('span','record-event-name',String(e.name??'大会名不明'));
        if(r.ongoing && i===r.bestEvents.length-1)name.append(element('span','record-ongoing','継続中'));
        const start=dateLabel(e.start), end=dateLabel(e.end);
        const dates=start===end?start:start+'～'+(start.slice(0,4)===end.slice(0,4)?end.slice(5):end);
        line.append(name,element('span','record-event-date',dates));
        return line;
      });
      return listDetail(lines);
    }
    function allPeriodsDetail(r){
      return listDetail(r.periods.map((p,i)=>{
        const line=element('span','record-detail-line',dateRange(p.start,p.end)+'（'+num(p.weeks)+'週）');
        if(r.ongoing&&i===r.periods.length-1)line.append(element('span','record-ongoing','継続中'));
        return line;
      }));
    }
    function triple(cards,label){
      const scroll=element('div','record-triple-scroll');
      scroll.setAttribute('role','region');scroll.setAttribute('aria-label',label);scroll.tabIndex=0;
      const row=element('div','record-triple');row.append(...cards);scroll.append(row);
      return scroll;
    }
    function tournamentCards(mode){
      const {medals,rates}=report;
      const isTeam=mode==='6v6-team', group=medals[isTeam?'6v6':mode];
      const rows=isTeam?group.teams:group.players, kind=isTeam?'チーム':'プレイヤー';
      const title=(isTeam?'6v6チーム':modeName(mode))+'　';
      const {eventCount,minimum,eligible}=rates[mode];
      const note=eventCount>0
        ?'※ 対象大会の70%以上に出場（'+num(minimum)+'大会以上）'
        :'※ 対象大会の70%以上に出場（対象大会なし）';
      return [
        card({title:title+(isTeam?'通算獲得Points':'獲得Points'),kind,showPoints:true,rows:fromStat(rows,'points'),valueHeading:'Points',format:r=>num(r.value)}),
        card({title:title+'大会出場数',kind,rows:fromStat(rows,'played'),valueHeading:'大会数',format:r=>num(r.value)+'大会',detailHeading:'出場率',detailNumeric:true,detail:r=>(100*r.played/eventCount).toFixed(1)+'%'}),
        card({title:title+'決勝進出率',kind,rows:rankRate(eligible.filter(r=>r.finalists>0),'finalists'),valueHeading:'割合',format:r=>(100*r.value).toFixed(1)+'%',detailHeading:'決勝 / 出場',detailNumeric:true,detail:r=>num(r.numerator)+' / '+num(r.played),note}),
        countCard(title+'優勝回数',rows,'gold','gold',kind),
        countCard(title+'準優勝回数',rows,'silver','silver',kind),
        countCard(title+'3位回数',rows,'bronze','bronze',kind)
      ];
    }
    function rankingCards(history,kind='プレイヤー'){
      const title=kind==='チーム'?'6v6チーム　':'';
      return [
        card({title:title+'通算1位週数',kind,rows:rankValue(history.weeks.map(r=>({...r,value:r.totalWeeks}))),valueHeading:'週数',format:r=>num(r.value)+'週',detailHeading:'達成期間',detail:allPeriodsDetail}),
        card({title:title+'最長連続1位週数',kind,rows:rankValue(history.weeks.map(r=>({...r,value:r.longest}))),valueHeading:'週数',format:r=>num(r.value)+'週',detailHeading:'達成期間',detail:r=>ongoingDetail(dateRange(r.bestStart,r.bestEnd),r.ongoing&&r.current===r.longest)}),
        card({title:title+'歴代最高52週Points',kind,rows:rankValue(history.peaks),valueHeading:'Points',format:r=>num(r.value),detailHeading:'達成日',detail:r=>dateLabel(r.peakDate)})
      ];
    }
    // Personal analysis tab: one cached calculation per selected period.
    let playerInitialized=false, playerRows=[], chosenPlayer=null, currentPlayer=null;
    let playerView='radar', resultPage=0;
    const playerCache=new Map();
    const playerPeriods=new Map();
    function preparePlayerTab(){
      if(playerInitialized)return;
      playerInitialized=true;
      const periodSelect=$('player-period');
      for(const p of MKWPlayerAnalysis.periods(report.model)){
        playerPeriods.set(p.id,p.label);
        const opt=element('option','',p.label);opt.value=p.id;periodSelect.append(opt);
      }
      periodSelect.value='rolling';
      periodSelect.addEventListener('change',reloadPlayerPeriod);
      $('player-search').addEventListener('input',filterPlayers);
      $('player-select').addEventListener('change',()=>{
        chosenPlayer=$('player-select').value;
        resultPage=0;
        paintPlayer();
      });
      for(const view of ['radar','results']){
        $('player-view-'+view).addEventListener('click',()=>{
          if(playerView!==view){playerView=view;resultPage=0;paintPlayer();}
        });
      }
      $('player-results-prev').addEventListener('click',()=>{if(resultPage>0){resultPage--;paintPlayer();}});
      $('player-results-next').addEventListener('click',()=>{if(currentPlayer&&resultPage+1<MKWPlayerAnalysis.resultsPage(currentPlayer,resultPage).totalPages){resultPage++;paintPlayer();}});
      $('player-download').addEventListener('click',()=>{
        if(!currentPlayer)return;
        const name=Array.from(currentPlayer.name).slice(0,80).join('').replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').replace(/[. ]+$/,'')||'player';
        const page=MKWPlayerAnalysis.resultsPage(currentPlayer,resultPage);
        const suffix=playerView==='results'?'_大会結果一覧'+(page.totalPages>1?'_'+String(page.page+1).padStart(2,'0')+'of'+String(page.totalPages).padStart(2,'0'):''):'';
        const filename='MKW_'+(playerPeriods.get(periodSelect.value)||'All season')+'_'+String(currentPlayer.rank).padStart(3,'0')+'_'+name+suffix+'.png';
        $('player-canvas').toBlob(blob=>{
          if(!blob){playerMessage('画像を保存できませんでした。再試行してください。');return;}
          const url=URL.createObjectURL(blob);
          const link=element('a');link.href=url;link.download=filename;
          document.body.append(link);link.click();link.remove();
          window.setTimeout(()=>URL.revokeObjectURL(url),2000);
        },'image/png');
      });
      $('player-zoom').addEventListener('click',()=>{
        const button=$('player-zoom'),zoomed=button.getAttribute('aria-pressed')==='true';
        button.setAttribute('aria-pressed',String(!zoomed));
        button.textContent=zoomed?'画像を拡大':'全体表示';
        $('player-canvas-scroll').classList.toggle('is-zoomed',!zoomed);
        if(zoomed)$('player-canvas-scroll').scrollLeft=0;
      });
      reloadPlayerPeriod();
    }
    function reloadPlayerPeriod(){
      resultPage=0;
      const key=$('player-period').value;
      if(!playerCache.has(key))playerCache.set(key,MKWPlayerAnalysis.analyze(rawData,report.model,key));
      // Rank cutoff, including any players tied for 300th place.
      playerRows=playerCache.get(key).rows.filter(r=>r.rank<=300);
      filterPlayers();
    }
    function filterPlayers(){
      const query=$('player-search').value.trim().normalize('NFKC').toLocaleLowerCase('ja-JP');
      const norm=v=>v.normalize('NFKC').toLocaleLowerCase('ja-JP');
      const matching=playerRows.filter(r=>norm(r.name).includes(query));
      // Exact matches appear first, and matching candidates retain their actual overall rank.
      if(query)matching.sort((a,b)=>Number(norm(b.name)===query)-Number(norm(a.name)===query)||a.rank-b.rank);
      const select=$('player-select');
      select.replaceChildren();
      for(const row of matching){
        const opt=element('option','',MKWPlayerAnalysis.ordinal(row.rank)+' | '+row.name+' | '+num(row.points)+' pts');
        opt.value=String(row.sourceIndex);select.append(opt);
      }
      if(!matching.some(r=>String(r.sourceIndex)===chosenPlayer)){
        chosenPlayer=matching.length?String(matching[0].sourceIndex):null;
        resultPage=0;
      }
      if(chosenPlayer!==null)select.value=chosenPlayer;
      select.disabled=!matching.length;
      paintPlayer();
    }
    function playerMessage(message){const el=$('player-analysis-status');el.textContent=message;el.hidden=!message;}
    function paintPlayer(){
      const canvas=$('player-canvas'),scroll=$('player-canvas-scroll');
      const row=playerRows.find(r=>String(r.sourceIndex)===chosenPlayer);
      currentPlayer=null;
      $('player-download').disabled=true;
      $('player-results-pages').hidden=true;
      for(const view of ['radar','results'])$('player-view-'+view).setAttribute('aria-pressed',String(playerView===view));
      scroll.classList.toggle('is-results',playerView==='results');
      if(!row){
        scroll.hidden=true;
        playerMessage(playerRows.length?'上位300位内に一致するプレイヤーが見つかりません。':'対象期間の大会成績はありません。');
        return;
      }
      try{
        const key=$('player-period').value;
        const label=playerPeriods.get(key)||'All season';
        const titleLabel=MKWPlayerAnalysis.periodTitle(report.model,key,label);
        if(playerView==='results'){
          const page=MKWPlayerAnalysis.drawResults(canvas,row,titleLabel,report.model.updated,resultPage);
          resultPage=page.page;
          $('player-results-pages').hidden=page.totalPages<=1;
          $('player-results-prev').disabled=page.page===0;
          $('player-results-next').disabled=page.page+1>=page.totalPages;
          $('player-results-page-label').textContent=(page.page+1)+' / '+page.totalPages+' ページ';
          canvas.setAttribute('aria-label',row.name+' '+titleLabel+' 大会結果一覧、出場'+num(row.participations)+'大会、総獲得 '+num(row.points)+' Points。'+page.entries.map(e=>MKWPlayerAnalysis.eventDateRange(e.event)+' '+e.eventName+' '+e.event.mode+' '+e.resultLabel+' '+num(e.points)+' Points').join('。'));
        }else{
          MKWPlayerAnalysis.draw(canvas,row,titleLabel,report.model.updated);
          canvas.setAttribute('aria-label',row.name+' '+titleLabel+' '+MKWPlayerAnalysis.ordinal(row.rank)+' 総獲得 '+num(row.points)+' Points、出場'+row.participations+'大会、優勝'+row.wins+'回、準優勝'+row.runnerUps+'回、決勝進出'+row.finalists+'回。'+MODES.slice(1).map(m=>m+' '+num(row.formats[m])+' Points').join('、'));
        }
        currentPlayer=row;scroll.hidden=false;$('player-download').disabled=false;
        playerMessage('');
      }catch(error){
        console.error(error);scroll.hidden=true;
        playerMessage('画像を描画できませんでした。ブラウザのCanvas対応をご確認ください。');
      }
    }
    function render(){
      if(!report)return;
      const {model,medals,streaks,history,teamHistory}=report;
      const grid=$('record-grid');
      grid.replaceChildren();
      grid.hidden=category==='player';
      $('record-player-panel').hidden=category!=='player';
      grid.className='record-grid record-'+category+' record-stack';
      alert('');
      $('record-panel').setAttribute('aria-labelledby','tab-'+category);
      if(category==='medals'){
        grid.append(element('p','record-swipe','各形式の表は左右にスクロールできます ⇄'));
        for(const mode of MODES){
          const title=modeName(mode);
          const section=element('section','record-format-section');
          section.id='format-'+mode;
          const head=element('div','record-format-head');
          head.append(element('h3','',title),element('span','',num(medals[mode].events.length)+'大会'));
          section.append(head,triple(tournamentCards(mode),title+'の大会成績'));
          grid.append(section);
        }
      } else if(category==='streaks'){
        if(model.teamMissing)alert('6v6のチームデータがないため、6v6の連覇記録は集計できません。');
        grid.append(element('p','record-swipe','表は左右にスクロールできます ⇄'));
        const cards=MODES.map(mode=>card({title:modeName(mode)+(mode==='6v6'?' チーム連覇':'連続優勝'),kind:mode==='6v6'?'チーム':'プレイヤー',accent:'gold',rows:rankValue(streaks[mode]),valueHeading:'連覇',format:r=>num(r.value)+'連覇',detailHeading:'大会名 / 大会日',detail:streakDetail}));
        grid.append(triple(cards,'連覇記録'));
      } else if(category==='ranking'){
        grid.append(element('p','record-swipe','表は左右にスクロールできます ⇄'));
        grid.append(triple(rankingCards(history),'ランキング記録'));
      } else if(category==='player'){
        preparePlayerTab();
      } else if(category==='teams'){
        if(model.teamMissing)alert('ranking.json に6v6チームデータがないため、6v6チーム成績を集計できません。');
        grid.append(element('p','record-swipe','表は左右にスクロールできます ⇄'));
        grid.append(triple([...tournamentCards('6v6-team'),...rankingCards(teamHistory,'チーム')],'6v6チーム成績'));
      }
      status('');
    }
    function activate(next,focus=false,{writeHash=true,scroll=true}={}){
      if(!tabKeys.has(next))next='medals';
      const changed=category!==next;
      category=next;
      for(const b of tabs){
        const selected=b.dataset.category===category;
        b.setAttribute('aria-selected',String(selected));b.tabIndex=selected?0:-1;
        if(selected&&focus)b.focus({preventScroll:true});
      }
      $('record-format-jumps').hidden=category!=='medals';
      $('record-panel').setAttribute('aria-labelledby','tab-'+category);
      if(writeHash&&window.location.hash!=='#'+category){
        window.history.pushState(null,'','#'+category);
      }
      if(changed)render();
      // A tab selected far down the page should start at the top of its content.
      if(scroll&&$('record-nav-anchor').getBoundingClientRect().top<0){
        $('record-nav-anchor').scrollIntoView({block:'start',behavior:'instant'});
      }
    }
    function syncAddress(){
      const next=tabFromHash();
      if(next!==category)activate(next,false,{writeHash:false});
    }
    window.addEventListener('popstate',syncAddress);
    window.addEventListener('hashchange',syncAddress);
    activate(tabFromHash(),false,{writeHash:false,scroll:false});
    for(const button of tabs){
      button.addEventListener('click',()=>activate(button.dataset.category));
      button.addEventListener('keydown',e=>{
        const k=e.key,i=tabs.indexOf(button);
        let j=null;
        if(k==='ArrowRight')j=(i+1)%tabs.length;
        else if(k==='ArrowLeft')j=(i+tabs.length-1)%tabs.length;
        else if(k==='Home')j=0;
        else if(k==='End')j=tabs.length-1;
        if(j!==null){e.preventDefault();activate(tabs[j].dataset.category,true);}
      });
    }
    async function start(){
      try{
        const res=await fetch('./ranking.json',{cache:'no-store'});
        if(!res.ok)throw new Error('HTTP '+res.status);
        rawData=await res.json();
        report=MKWRecords.compute(rawData);
        grandSlamIds=MKWRecords.allFormatChampionIds(report.medals.all.players);
        $('record-events').textContent=num(report.model.events.length)+'大会';
        $('record-players').textContent=num(report.model.players.length)+'名';
        $('record-teams').textContent=report.model.teamMissing?'—':num(report.model.teams.length)+'チーム';
        $('record-updated').textContent='データ更新：'+(report.model.updated.replace(/\s*\+0900$/,'（JST）')||dateLabel(report.model.asOf));
        render();
      }catch(error){
        console.error(error);status('');
        alert('記録の読み込みに失敗しました。ranking.json が同じ階層にあるか確認してください。詳細：'+error.message);
      }
    }
    start();
  })();
}
