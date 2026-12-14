// Variables used by Scriptable.
// icon-color: deep-blue; icon-glyph: chart-line;

const DEFAULT_ORIGIN = '';
const SETTINGS_KEY = 'crypto-portfolio-pro.v16.connection';
const SETUP_DEVICE_KEY = 'crypto-portfolio-pro.v16.setup-device';
const SETUP_TICKET = '';
const REFRESH_MS = 5 * 60 * 1000;
const eur = new Intl.NumberFormat('sk-SK', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const percentage = new Intl.NumberFormat('sk-SK', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 });
const share = new Intl.NumberFormat('sk-SK', { style: 'percent', maximumFractionDigits: 0 });
const syncTime = new Intl.DateTimeFormat('sk-SK', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const isNumber = value => typeof value === 'number' && Number.isFinite(value);
const money = value => isNumber(value) ? eur.format(value) : '—';
const relative = value => isNumber(value) ? percentage.format(value / 100) : '—';
const signed = (value, formatter) => `${isNumber(value) && value > 0 ? '+' : ''}${formatter(value)}`;

function validPortfolio(data) {
  return typeof data?.source === 'string' && data.source.length > 0 && data.currency === 'EUR' && Number.isSafeInteger(data.timestamp) &&
    Number.isFinite(new Date(data.timestamp).getTime()) &&
    (data.totalValue === null || isNumber(data.totalValue)) && typeof data.stale === 'boolean' &&
    typeof data.costBasisComplete === 'boolean' && Array.isArray(data.history) && Array.isArray(data.assets) &&
    data.assets.every(asset => /^[A-Z0-9_]{1,16}(?:\.[A-Z0-9]{1,5})?$/.test(asset?.symbol ?? '') && isNumber(asset.quantity));
}

function settings() {
  if (!Keychain.contains(SETTINGS_KEY)) return null;
  try { return JSON.parse(Keychain.get(SETTINGS_KEY)); } catch { return null; }
}

async function activateConnection() {
  if (!Keychain.contains(SETUP_DEVICE_KEY)) Keychain.set(SETUP_DEVICE_KEY, UUID.string().toLowerCase());
  const request = new Request(`${DEFAULT_ORIGIN}/widget-setup`);
  request.method = 'POST';
  request.headers = { Accept: 'application/json', Authorization: `Bearer ${SETUP_TICKET}`, 'X-Widget-Device': Keychain.get(SETUP_DEVICE_KEY) };
  request.timeoutInterval = 10;
  request.onRedirect = () => null;
  const { token } = await request.loadJSON();
  const status = request.response?.statusCode;
  if (status === 409 || status === 410 || status === 401) throw new Error('setup_invalid');
  if (status !== 200 || !/^[0-9a-f]{64}$/.test(token ?? '')) throw new Error('setup_unavailable');
  const connection = { origin: DEFAULT_ORIGIN, token };
  Keychain.set(SETTINGS_KEY, JSON.stringify(connection));
  Keychain.remove(SETUP_DEVICE_KEY);
  return connection;
}

function normalizeOrigin(text) {
  const url = text.trim().toLowerCase().replace(/\/$/, '');
  return /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(url) ? url : null;
}

function cachedFile() {
  const file = FileManager.local();
  return { file, path: file.joinPath(file.cacheDirectory(), 'crypto-portfolio-v16.json') };
}

function clearCache() {
  try {
    const { file, path } = cachedFile();
    if (file.fileExists(path)) file.remove(path);
  } catch { /* The widget can run without local caching. */ }
}

async function requestPortfolio(connection) {
  const request = new Request(`${connection.origin}/portfolio`);
  request.headers = { Accept: 'application/json', Authorization: `Bearer ${connection.token}` };
  request.timeoutInterval = 10;
  request.onRedirect = () => null;
  let data;
  try { data = await request.loadJSON(); }
  catch { throw new Error('unavailable'); }
  const status = request.response?.statusCode;
  if (status === 401 || status === 403) throw new Error('unauthorized');
  if (data?.error === 'revolut_not_configured') throw new Error('revolut_not_configured');
  if (data?.error === 'exchange_not_configured' || data?.error === 'invalid_exchange') throw new Error('exchange_not_configured');
  if (status !== 200 || !validPortfolio(data)) throw new Error('unavailable');
  return data;
}

async function loadPortfolio(connection) {
  if (!connection) return { notice: 'Nastav pripojenie' };
  try {
    const data = await requestPortfolio(connection);
    if (!data.stale) {
      try {
        const { file, path } = cachedFile();
        file.writeString(path, JSON.stringify({ origin: connection.origin, data }));
      } catch { /* Caching is optional. */ }
    }
    return { data };
  } catch (error) {
    if (error.message === 'unauthorized') {
      clearCache();
      return { notice: 'Skontroluj token' };
    }
    if (error.message === 'revolut_not_configured') return { notice: 'Čakám na Revolut X' };
    if (error.message === 'exchange_not_configured') return { notice: 'Skontroluj Worker' };
    try {
      const { file, path } = cachedFile();
      const saved = file.fileExists(path) ? JSON.parse(file.readString(path)) : null;
      if (saved?.origin === connection.origin && validPortfolio(saved.data)) return { data: { ...saved.data, stale: true } };
    } catch { /* A damaged cache is discarded. */ }
    return { notice: 'Údaje nedostupné' };
  }
}

async function configureConnection() {
  const previous = settings();
  const alert = new Alert();
  alert.title = 'Pripojiť portfólio';
  alert.message = 'Zadaj adresu Workera a token widgetu.';
  alert.addTextField('https://…workers.dev', previous?.origin ?? DEFAULT_ORIGIN);
  alert.addSecureTextField('Token widgetu');
  alert.addAction('Uložiť');
  alert.addCancelAction('Zrušiť');
  if (await alert.presentAlert() !== 0) return previous;

  const origin = normalizeOrigin(alert.textFieldValue(0));
  const token = alert.textFieldValue(1).trim();
  if (!origin || !/^[0-9a-f]{64}$/.test(token)) {
    await message('Skontroluj URL a token', 'Zadaj HTTPS adresu a celý token widgetu.');
    return previous;
  }
  const connection = { origin, token };
  try { await requestPortfolio(connection); }
  catch (error) {
    await message('Spojenie sa nepodarilo overiť',error.message==='unauthorized'?'Skontroluj token widgetu.':'Skontroluj adresu a sieť. Pôvodné nastavenia zostali zachované.');
    return previous;
  }
  clearCache();
  Keychain.set(SETTINGS_KEY, JSON.stringify(connection));
  return connection;
}

async function message(title, body) {
  const alert = new Alert();
  alert.title = title;
  alert.message = body;
  alert.addAction('OK');
  await alert.presentAlert();
}



// V17.1 • Scriptable / iPhone
const PAPER='#F9F6EB', MUTED='#B2BFC4', NIGHT='#0A1116', GOLD='#F9C879';
const palette=[GOLD,'#94BCFF','#C69AF9','#60D5C9','#FFA18B','#DFDBB4'];
const tone=n=>!isNumber(n)||n===0?PAPER:n>0?'#64F2BF':'#FF9186';
const delta=(n,p)=>signed(n,money)+(isNumber(p)?'   '+signed(p,relative):'');
const gain=d=>isNumber(d.profitLoss)?delta(d.profitLoss,d.profitLossPercent):
 d.empty?'Bez pozícií':d.valuationComplete===false?'Chýba cena v EUR':'Neúplná nákupná cena';
const clock=d=>syncTime.format(d.timestamp);
const old=d=>d.stale||Date.now()-d.timestamp>30*60000;
const weight=a=>isNumber(a.allocationPercent)?share.format(a.allocationPercent/100):'—';
const positions=d=>d.assets.slice().sort((a,b)=>(b.currentValue??-1)-(a.currentValue??-1));
const hidden=()=>typeof args!=='undefined' && String(args.widgetParameter||'').trim().toLowerCase()==='private';

function surface(w,h,lock){
 const c=new DrawContext();
 c.size=new Size(w,h); c.opaque=!lock; c.respectScreenScale=true;
 function rect(x,y,width,height,color,alpha=1){
   c.setFillColor(new Color(color,alpha)); c.fillRect(new Rect(x,y,width,height));
 }
 function dot(x,y,r,color,alpha=1){
   c.setFillColor(new Color(color,alpha)); c.fillEllipse(new Rect(x-r,y-r,2*r,2*r));
 }
 function trace(points,color,width,alpha=1){
   const path=new Path();
   path.move(new Point(...points[0]));
   for(let j=1;j<points.length;j++)path.addLine(new Point(...points[j]));
   if(!width)path.closeSubpath();
   c.addPath(path);
   if(width){c.setStrokeColor(new Color(color,alpha)); c.setLineWidth(width); c.strokePath()}
   else {c.setFillColor(new Color(color,alpha)); c.fillPath()}
 }
 function label(value,x,y,width,size,color=PAPER,bold=false,right=false){
   const str=String(value);
   let em=0;
   for(const ch of str) em+=/[ .,:·\u00a0\u202f]/.test(ch) ? .32 :/[MW%@]/.test(ch) ? .99 :/[A-ZÁÉÍÓÚÝČŠŽĎŤŇ]/.test(ch) ? .76:/[iljt]/.test(ch) ? .38:.655;
   const s=Math.min(size,width/(em+.09));
   c.setFont(bold?Font.boldSystemFont(s):Font.mediumSystemFont(s));
   c.setTextColor(new Color(lock?'#FFFFFF':color,lock&&color===MUTED ? .8:1));
   if(right)c.setTextAlignedRight();else c.setTextAlignedLeft();
   const top=y+(size-s)*.55;
   c.drawTextInRect(str,new Rect(x,top,width,Math.min(h-top,s*1.36+1)));
 }
 if(!lock)rect(0,0,w,h,NIGHT);
 return {c,w,h,lock,rect,dot,trace,label};
}

function dial(g,assets,x,y,r){
 const {trace,dot}=g, tau=2*Math.PI;
 const point=(a,k)=>[x+Math.sin(a*tau)*k,y-Math.cos(a*tau)*k];
 const arc=(a,b,k,width,color,alpha=1)=>{
   const n=Math.max(2,Math.ceil((b-a)*120));
   trace(Array.from({length:n+1},(_,i)=>point(a+(b-a)*i/n,k)),color,width,alpha);
 };
 arc(0,1,r,4,MUTED,.19);
 let start=0;
 const slices=assets.slice(0,3).map((a,i)=>({...a,color:palette[i]}));
 const rest=assets.slice(3).filter(a=>a.allocationPercent>0);
 if(rest.length)slices.push({symbol:rest.length===1?rest[0].symbol:'+'+rest.length,allocationPercent:rest.reduce((n,a)=>n+a.allocationPercent,0),color:palette[3]});
 const visible=slices.filter(a=>a.allocationPercent>0);
 visible.forEach(a=>{
   if(!(a.allocationPercent>0))return;
   const end=Math.min(1,start+a.allocationPercent/100);
   const gap=visible.length===1?0:Math.min(.006,(end-start)*.16);
   if(end>start)arc(start+gap,end-gap,r,4,a.color);
   start=end;
 });
 for(let i=0;i<48;i++)trace([point(i/48,r+4),point(i/48,r+(i%4?5.5:7))],PAPER,i%4 ? .6:1,i%4 ? .34:.86);
 // The same slice determines both the arc and its key.
 if(!visible.length)g.label('—',x-6,y-8,14,13,MUTED);
 const step=visible.length===4?10.5:13;
 visible.forEach((a,i)=>{
   const cy=y+(i-(visible.length-1)/2)*step;
   const size=Math.min(visible.length===4?8.3:10.4,33/(a.symbol.length*.79));
   const left=x-(a.symbol.length*size*.69+9)/2;
   dot(left+2.6,cy,2.55,a.color);
   g.label(a.symbol,left+9,cy-size*.61,Math.min(35,x+22-left-9),size,PAPER,true);
 });
}

function samples(d){
 const map=new Map();
 for(const a of d.history)if(isNumber(a?.timestamp)&&a.timestamp>=d.timestamp-86400000&&a.timestamp<=d.timestamp&&isNumber(a.totalValue))map.set(a.timestamp,a.totalValue);
 if(isNumber(d.totalValue))map.set(d.timestamp,d.totalValue);
 return Array.from(map).sort((a,b)=>a[0]-b[0]);
}
function plot(g,d,x,y,w,h){
 const {lock,trace,dot,label,rect}=g, rows=samples(d);
 if(rows.length<2){label(d.empty?'Bez pozícií':'Zbieram históriu',x,y+h/2-5,w,lock?8:11,MUTED);return}
 const first=rows[0][0], last=rows[rows.length-1], vals=rows.map(a=>a[1]);
 const lo=Math.min(...vals),hi=Math.max(...vals),span=Math.max(hi-lo,.01);
 const col=lock?'#FFFFFF':tone(d.change24h??(last[1]-vals[0]));
 const pad=lock?2:6, bottom=y+h, inner=h-2*pad;
 const points=rows.map(([t,v])=>[x+pad+(t-first)/(last[0]-first)*(w-2*pad),y+h/2-((v-lo)-(hi-lo)/2)*inner/span]);
 if(!lock){
   for(let i=0;i<=12;i++){
     const px=x+pad+(w-2*pad)*i/12;
     for(let j=0;j<=4;j++)dot(px,y+pad+inner*j/4,i%3 ? .55:.85,MUTED,i%3 ? .23:.43);
   }
   for(let i=0;i<w;i+=5)rect(x+i,points[0][1],2,.65,PAPER,.38);
 }
 // Nested contours taper towards the baseline, leaving the true series intact.
 trace([...points,[lastX(points),bottom],[points[0][0],bottom]],col,0,lock ? .14:.05);
 if(!lock)for(let i=1;i<=12;i++){
   const k=i/13;
   trace(points.map(([a,b])=>[a,b+(bottom-b)*k]),col,.72,.44*(1-k));
 }
 trace(points,col,lock?1.18:1.9);
 const [a,b]=points[points.length-1];
 if(!lock){dot(a,b,5.6,col,.24);dot(a,b,3.8,NIGHT)}
 dot(a,b,lock?1.75:2.55,col);
}
function lastX(p){return p[p.length-1][0]}

function render(result,family,width){
 const lock=family==='accessoryRectangular', small=family==='small', large=family==='large'||family==='extraLarge';
 const w=lock?width:small?158:338,h=lock?70:large?354:158;
 const g=surface(w,h,lock), {c,label,rect,dot,trace}=g;
 const d=result.data, x=lock?3:small?14:18, body=w-2*x;
 const done=()=>c.getImage();
 const stale=d&&old(d), privacy=hidden();
 if(!d){
   label('PORTFÓLIO',x,lock?4:18,body,lock?9:12,GOLD,true);
   label(result.notice||'Bez dát',x,lock?23:52,body,lock?13:19,PAPER,true);
   label('Otvoriť v Scriptable',x,lock?47:88,body,lock?9:11,MUTED);
   return done();
 }
 const assets=positions(d), pct=isNumber(d.profitLossPercent)?signed(d.profitLossPercent,relative):'—';
 const amount=privacy?'•••• €':money(d.totalValue), pnl=privacy?pct:gain(d);
 const time=clock(d);
 if(lock){
   label(stale?'STARÉ DÁTA':'PORTFÓLIO',x,0,body-35,8.5,PAPER,true);
   label(time,w-36,0,33,8.6,MUTED,false,true);
   label(amount,x,10,body,21.5,PAPER,true);
   label(pnl,x,35,body,10.2,PAPER,true);
   const compact=assets.length>0&&assets.length<=2&&assets.every(a=>a.symbol.length<=5&&isNumber(a.allocationPercent));
   plot(g,d,x,49,body-(compact?48:0),18);
   if(compact)assets.forEach((a,i)=>label(a.symbol+' '+weight(a),w-49,48+9*i+(assets.length===1?4:0),46,7.8,MUTED,true,true));
   return done();
 }
 const status=stale?'STARÉ DÁTA':'PORTFÓLIO';
 dot(x+3,22,2.75,stale?GOLD:'#64F2BF');
 label(status,x+11,15,small?83:123,10,stale?GOLD:MUTED,true);
 label(time,small?w-x-35:149,15,small?35:49,10,MUTED,false,true);
 label(amount,x,small?34:30,small?body:218,small?26:36,PAPER,true);
 label(pnl,x,small?69:75,small?body:218,small?11.8:14,tone(d.profitLoss),true);
 if(small){
   plot(g,d,x-2,91,body+4,32);
   label('24 h',x,129,28,10,MUTED,true);
   label(signed(d.change24hPercent,relative),x+30,128,body-30,11.5,tone(d.change24h),true,true);
   return done();
 }
 dial(g,assets,283,53,29);
 if(!large){
   plot(g,d,x-3,100,203,45);
   label('24 h',231,102,89,10,MUTED,true,true);
   label(signed(d.change24hPercent,relative),226,116,94,18,tone(d.change24h),true,true);
   return done();
 }
 label('Zmena za 24 h',x,106,100,11,MUTED);
 label(privacy?signed(d.change24hPercent,relative):delta(d.change24h,d.change24hPercent),122,105,198,12,tone(d.change24h),true,true);
 plot(g,d,x-4,128,body+8,78);
 const rows=samples(d);
 if(rows.length>1){
   const vs=rows.map(a=>a[1]);
   label(privacy?clock({timestamp:rows[0][0]}):'Min  '+money(Math.min(...vs)),x,211,146,10,MUTED);
   label(privacy?time:'Max  '+money(Math.max(...vs)),174,211,146,10,MUTED,false,true);
 }
 rect(x,233,body,.7,MUTED,.3);
 label('POZÍCIE'+(assets.length>3?'   +'+(assets.length-3):''),x,242,104,10,MUTED,true);
 label('HODNOTA',126,242,78,10,MUTED,true,true);
 label('ZISK / STRATA',211,242,109,10,MUTED,true,true);
 if(!assets.length)label('Bez pozícií',x,273,body,14,PAPER);
 assets.slice(0,3).forEach((a,i)=>{
   const y=262+i*25;
   dot(x+4,y+8,3.6,palette[i]);
   label(a.symbol,x+15,y,58,12.5,PAPER,true);
   label(weight(a),94,y+1,36,10,MUTED);
   label(privacy?'••••':money(a.currentValue),131,y,73,12,PAPER,true,true);
   label(privacy?signed(a.profitLossPercent,relative):delta(a.profitLoss,a.profitLossPercent),211,y,109,11.5,tone(a.profitLoss),true,true);
 });
 return done();
}

// The refresh target doubles as a monochrome allocation dial.
function refreshDial(data){
 const g=surface(30,42,true);
 const polar=(t,r)=>[15+Math.sin(t*2*Math.PI)*r,21-Math.cos(t*2*Math.PI)*r];
 const a=data&&positions(data)[0];
 const fraction=isNumber(a?.allocationPercent)?Math.max(0,Math.min(1,a.allocationPercent/100)):null;
 for(let i=0;i<36;i++){
   const lit=fraction===null?i%3===0:i<Math.round(36*fraction);
   g.trace([polar(i/36,lit?10.6:12),polar(i/36,14)],'#FFFFFF',lit?1.26:.85,lit?1:.44);
 }
 return g.c.getImage();
}

function makeWidget(result,family='accessoryRectangular'){
 const widget=new ListWidget();
 widget.setPadding(0,0,0,0);
 widget.url=URLScheme.forRunningScript();
 widget.refreshAfterDate=new Date(Date.now()+REFRESH_MS);
 const d=result.data;
 if(family==='accessoryInline'||family==='accessoryCircular'){
   const value=!d?result.notice:(old(d)?'! ':'')+(hidden()?'•••• €':money(d.totalValue));
   const perf=d?signed(d.profitLossPercent,relative):'';
   if(family==='accessoryInline')widget.addText(value+'   '+perf);
   else {
     widget.addSpacer();
     for(const line of [value,perf]){
       const t=widget.addText(line); t.font=Font.boldSystemFont(12);
       t.lineLimit=1;t.minimumScaleFactor=.52;t.centerAlignText();
     }
     widget.addSpacer();
   }
   return widget;
 }
 if(family!=='accessoryRectangular'){
   widget.backgroundColor=new Color(NIGHT);
   const img=widget.addImage(render(result,family));
   img.centerAlignImage();img.applyFittingContentMode();
   return widget;
 }
 widget.addAccessoryWidgetBackground=false;
 const row=widget.addStack();
 row.centerAlignContent();
 const canRefresh=typeof row.setAction==='function'&&parseInt(Device.systemVersion(),10)>=17;
 const width=canRefresh?126:158;
 const img=row.addImage(render(result,family,width));
 img.imageSize=new Size(width,70);img.centerAlignImage();img.applyFittingContentMode();
 if(canRefresh){
   row.spacing=2;
   const refresh=row.addStack();
   refresh.size=new Size(30,42);refresh.centerAlignContent();
   refresh.backgroundImage=refreshDial(d);
   refresh.addSpacer();
   const icon=refresh.addText('↻');icon.font=Font.mediumSystemFont(15);icon.textColor=new Color('#FFFFFF');
   refresh.addSpacer();
   refresh.setAction('Obnoviť',{id:'refresh-portfolio'});
 }
 return widget;
}

const unit=n=>isNumber(n)?n.toLocaleString('sk-SK',{minimumFractionDigits:2,maximumFractionDigits:10})+' €':'—';
async function showOverview(connection,result){
 const table=new UITable();
 let busy=false;
 function row(h,action){
   const r=new UITableRow();r.height=h;r.backgroundColor=new Color(NIGHT);
   r.dismissOnSelect=false;
   if(action)r.onSelect=async()=>{
     if(busy)return;
     busy=true;
     try{await action()}finally{busy=false}
   };
   table.addRow(r);return r;
 }
 function cell(r,title,sub,color=PAPER,size=15,right=false){
   const t=r.addText(title,sub||'');
   t.titleColor=new Color(color);t.subtitleColor=new Color(MUTED);
   t.titleFont=Font.boldSystemFont(size);t.subtitleFont=Font.mediumSystemFont(12);
   if(right)t.rightAligned();return t;
 }
 async function refresh(){
   result=await loadPortfolio(connection);populate();table.reload();
 }
 function populate(){
   table.removeAllRows();
   const d=result.data;
   if(d){
     const top=row(166);
     top.addImage(render(result,'medium')).widthWeight=100;

     cell(row(53),old(d)?'Staré dáta':'Posledná aktualizácia',new Date(d.timestamp).toLocaleString('sk-SK'),old(d)?GOLD:MUTED,13);
     const summary=row(59);
     cell(summary,money(d.totalCost),'Nákupná cena');
     cell(summary,delta(d.change24h,d.change24hPercent),'Zmena hodnoty za 24 h',tone(d.change24h),14,true);
     const samples24=samples(d);
     if(samples24.length>1){
       const vs=samples24.map(a=>a[1]);
       const range=row(55);
       cell(range,money(Math.min(...vs)),'Minimum za obdobie');
       cell(range,money(Math.max(...vs)),'Maximum za obdobie',PAPER,15,true);
     }
     cell(row(54),'Pozície','Ťuknutím zobrazíš detail',GOLD,16);
     for(const [i,a] of positions(d).entries()){
       const item=row(62,async()=>message(a.symbol+'   '+weight(a),[
          'Množstvo   '+(a.quantityExact??a.quantity),
          'Aktuálna cena   '+unit(a.currentPrice),
          'Priemerný nákup   '+unit(a.averageEntryPrice),
          'Hodnota   '+money(a.currentValue),
          'Zisk / strata   '+delta(a.profitLoss,a.profitLossPercent)
       ].join('\n\n')));
       cell(item,a.symbol,weight(a),palette[i%palette.length]).widthWeight=32;
       cell(item,money(a.currentValue),delta(a.profitLoss,a.profitLossPercent),tone(a.profitLoss),16,true).widthWeight=68;
     }
   }else cell(row(74),'Portfólio',result.notice,GOLD,21);
   cell(row(52,refresh),'↻   Obnoviť údaje','',PAPER);
   cell(row(52,async()=>{connection=await configureConnection();await refresh()}),'Pripojenie','',PAPER);
   cell(row(65,async()=>message('Súkromný widget','V nastaveniach konkrétneho widgetu zadaj do poľa Parameter slovo private. Na ploche sa skryjú sumy v eurách. Po otvorení Scriptable uvidíš celý prehľad.')),'Súkromie','Ako skryť sumy na ploche',MUTED);
   cell(row(52,async()=>{
     const a=new Alert(); a.title='Veľkosť widgetu';
     const views=['accessoryRectangular','small','medium','large'];
     for(const v of ['Zamknutá obrazovka','Malý','Stredný','Veľký'])a.addAction(v);
     a.addCancelAction('Zrušiť');
     const i=await a.presentSheet();
     if(i<0)return;
     const w=makeWidget(result,views[i]);
     const method=['presentAccessoryRectangular','presentSmall','presentMedium','presentLarge'][i];
     if(typeof w[method]==='function')await w[method]();
   }),'Veľkosti widgetu','',MUTED);
   if(connection)cell(row(63,async()=>{
     const a=new Alert();a.title='Odpojiť iPhone?';
     a.message='Vymaže sa lokálny token aj vyrovnávacia pamäť. Odpoja sa aj ostatné widgety s týmto pripojením.';
     a.addDestructiveAction('Odpojiť');a.addCancelAction('Zrušiť');
     if(await a.presentAlert()!==0)return;
     if(Keychain.contains(SETTINGS_KEY))Keychain.remove(SETTINGS_KEY);
     clearCache();connection=null;await refresh();
   }),'Odpojiť','',tone(-1));
 }
 populate();await table.present();
}

async function main() {
  let connection = settings();
  let notice;
  if (config.runsInApp && !connection) {
    if (SETUP_TICKET) {
      try { connection = await activateConnection(); }
      catch (error) {
        notice = error.message === 'setup_invalid' ? 'Kód už nie je platný' : 'Skús znova spustiť skript.';
      }
    } else connection = await configureConnection();
  }
  const result = notice ? { notice } : await loadPortfolio(connection);
  if (config.runsInWidget) Script.setWidget(makeWidget(result, config.widgetFamily));
  else if (config.runsInApp) await showOverview(connection, result);
  Script.complete();
}

await main();
