const TOKEN = process.env.MARKETDATA_TOKEN || "";
const BASE = "https://api.marketdata.app/v1";

function hasToken(){ return !!TOKEN; }
function num(x,d=0){ const v=Number(x); return Number.isFinite(v)?v:d; }
function clamp(x,lo=0,hi=100){ return Math.max(lo,Math.min(hi,x)); }
function dateFromTs(x){ if(!x) return ""; return new Date(Number(x)*1000).toISOString().slice(0,10); }

async function md(path, params={}){
  if(!TOKEN) throw new Error("Missing MARKETDATA_TOKEN in Vercel Environment Variables.");
  const url = new URL(BASE + path);
  for (const [k,v] of Object.entries(params)){
    if(v !== undefined && v !== null && v !== "") url.searchParams.set(k,v);
  }
  const r = await fetch(url, {headers:{Authorization:`Bearer ${TOKEN}`, Accept:"application/json"}});
  if(!(r.status >= 200 && r.status < 300)){
    throw new Error(`MarketData ${r.status}: ${await r.text()}`);
  }
  if(r.status === 204) return {s:"no_data"};
  return await r.json();
}

function arr(data,key,i,def=null){
  const v=data?.[key];
  return Array.isArray(v) ? (v[i] ?? def) : def;
}

function normalizeChain(data,ticker){
  const symbols = data.optionSymbol || [];
  const rows = [];
  for(let i=0;i<symbols.length;i++){
    const bid=num(arr(data,"bid",i));
    const ask=num(arr(data,"ask",i));
    let mid=num(arr(data,"mid",i));
    const last=num(arr(data,"last",i));
    if(mid<=0) mid = bid>0 && ask>0 ? (bid+ask)/2 : last;

    const type=String(arr(data,"side",i,"")).toLowerCase();
    const strike=num(arr(data,"strike",i));
    const underlyingPrice=num(arr(data,"underlyingPrice",i));
    const intrinsic=num(arr(data,"intrinsicValue",i));

    rows.push({
      ticker: arr(data,"underlying",i,ticker) || ticker,
      symbol: arr(data,"optionSymbol",i,""),
      expiration: dateFromTs(arr(data,"expiration",i)),
      days: num(arr(data,"dte",i)),
      type,
      strike,
      bid,
      ask,
      last,
      mid: Number(mid.toFixed(4)),
      spreadPct: mid>0 && ask>=bid ? Number((((ask-bid)/mid)*100).toFixed(2)) : 999,
      volume: Math.round(num(arr(data,"volume",i))),
      openInterest: Math.round(num(arr(data,"openInterest",i))),
      iv: num(arr(data,"iv",i)),
      delta: num(arr(data,"delta",i)),
      gamma: num(arr(data,"gamma",i)),
      theta: num(arr(data,"theta",i)),
      vega: num(arr(data,"vega",i)),
      underlyingPrice,
      intrinsic,
      isItm: !!arr(data,"inTheMoney",i,false),
      breakeven: Number((type==="call" ? strike+mid : strike-mid).toFixed(2))
    });
  }
  return rows;
}

async function fetchTicker(ticker, opts={}){
  const params = {
    expiration: "all",
    range: opts.itmOnly ? "itm" : "all",
    nonstandard: false
  };
  if(opts.optionType) params.side = opts.optionType;
  if(opts.maxDays) params.to = new Date(Date.now()+Number(opts.maxDays)*86400000).toISOString().slice(0,10);
  if(opts.strikeLimit) params.strikeLimit = opts.strikeLimit;
  if(opts.minOpenInterest) params.minOpenInterest = opts.minOpenInterest;
  if(opts.minVolume) params.minVolume = opts.minVolume;
  if(opts.maxSpreadPct) params.maxBidAskSpreadPct = opts.maxSpreadPct;

  const data = await md(`/options/chain/${encodeURIComponent(ticker)}/`, params);
  if(data.s === "error") throw new Error(data.errmsg || "MarketData error");
  if(data.s === "no_data") return [];
  return normalizeChain(data, ticker);
}

function score(row, targetMovePct){
  const mid=num(row.mid), spread=num(row.spreadPct,999), delta=Math.abs(num(row.delta));
  const iv=num(row.iv), volume=num(row.volume), oi=num(row.openInterest), days=num(row.days);

  let liquidity = 100 - clamp(spread*2.5,0,55);
  liquidity += Math.min(15, Math.log10(volume+1)*5);
  liquidity += Math.min(15, Math.log10(oi+1)*4);
  liquidity = clamp(liquidity);

  let bad = 0;
  if(spread>15) bad += 25;
  if(volume<50) bad += 15;
  if(oi<100) bad += 15;
  if(delta<0.15) bad += 25;
  if(days<=2) bad += 15;
  if(iv>1.5) bad += 10;

  let value = 55;
  if(delta>0) value += clamp(35 - (mid/delta)*3, -35, 35);
  value -= clamp(iv*7,0,25);
  value = clamp(value);

  let pnl = null;
  if(targetMovePct){
    const target = row.type==="call" ? row.underlyingPrice*(1+targetMovePct/100) : row.underlyingPrice*(1-targetMovePct/100);
    const intrinsicTarget = row.type==="call" ? Math.max(0,target-row.strike) : Math.max(0,row.strike-target);
    pnl = Number(((intrinsicTarget-mid)*100).toFixed(2));
  }

  const warnings=[];
  if(spread>15) warnings.push("wide spread");
  if(volume<50) warnings.push("low volume");
  if(oi<100) warnings.push("low OI");
  if(delta<0.15) warnings.push("lotto delta");
  if(days<=2) warnings.push("short DTE");
  if(iv>1.5) warnings.push("very high IV");

  return {
    ...row,
    dealScore: Number(clamp(liquidity*.35 + value*.35 + (100-bad)*.30).toFixed(1)),
    badContractScore: clamp(bad),
    estimatedPnlAtTarget: pnl,
    warnings: warnings.join(", ") || "clean enough"
  };
}

function filterRows(rows,f){
  return rows.filter(r =>
    !(f.optionType && r.type !== f.optionType) &&
    !(f.maxPremium != null && r.mid > f.maxPremium) &&
    !(f.minPremium != null && r.mid < f.minPremium) &&
    !(f.minDelta != null && Math.abs(r.delta) < f.minDelta) &&
    !(f.minOpenInterest != null && r.openInterest < f.minOpenInterest) &&
    !(f.minVolume != null && r.volume < f.minVolume) &&
    !(f.maxSpreadPct != null && r.spreadPct > f.maxSpreadPct) &&
    !(f.itmOnly && !r.isItm) &&
    !(f.maxDays != null && r.days > f.maxDays)
  );
}

async function runScan(body){
  const tickers = body.tickers || ["AAPL"];
  let rows = [];
  for(const t of tickers){
    rows.push(...await fetchTicker(t, {
      optionType: body.optionType,
      maxDays: body.maxDays,
      itmOnly: body.itmOnly,
      strikeLimit: body.strikeLimit,
      minOpenInterest: body.minOpenInterest,
      minVolume: body.minVolume,
      maxSpreadPct: body.maxSpreadPct
    }));
  }
  rows = filterRows(rows.map(r=>score(r, body.targetMovePct)), body)
    .sort((a,b)=>b.dealScore-a.dealScore);

  return {
    realData: hasToken(),
    count: rows.length,
    results: rows.slice(0, body.limit || 50),
    note: "MarketData free/trial data may be delayed and credit-limited."
  };
}

function parseAI(query,tickers){
  const q = String(query||"").toLowerCase();
  const f = {tickers: tickers || ["AAPL"], limit:50, strikeLimit:20, maxDays:30};
  if(q.includes("put")) f.optionType="put";
  if(q.includes("call")) f.optionType="call";
  if(q.includes("in the money") || q.includes("itm")) f.itmOnly=true;
  if(q.includes("20 cent") || q.includes("20 cents") || q.includes("$0.20") || q.includes(".20")){
    f.maxPremium=.25; f.minPremium=.10;
  }
  if(q.includes("$20")) f.maxPremium=20;
  if(q.includes("cheap") && f.maxPremium == null) f.maxPremium=1;
  if(q.includes("open interest") || q.includes(" oi")) f.minOpenInterest=100;
  if(q.includes("volume")) f.minVolume=50;
  if(q.includes("tight spread")) f.maxSpreadPct=15;
  if(q.includes("delta")) f.minDelta=.25;
  return f;
}

function ivAnomalies(rows){
  const groups = {};
  for(const r of rows){
    const k = `${r.ticker}|${r.expiration}|${r.type}`;
    (groups[k] ||= []).push(r);
  }
  const out = [];
  for(const g of Object.values(groups)){
    g.sort((a,b)=>a.strike-b.strike);
    for(let i=1;i<g.length-1;i++){
      const neighbor = (num(g[i-1].iv)+num(g[i+1].iv))/2;
      const gap = num(g[i].iv)-neighbor;
      if(Math.abs(gap)>=.15){
        out.push({...g[i], ivAnomaly:Number(gap.toFixed(3)), anomalyType:gap<0?"cheap IV vs neighbors":"expensive IV vs neighbors"});
      }
    }
  }
  return out.sort((a,b)=>Math.abs(b.ivAnomaly)-Math.abs(a.ivAnomaly));
}

module.exports={hasToken, runScan, parseAI, fetchTicker, ivAnomalies};
