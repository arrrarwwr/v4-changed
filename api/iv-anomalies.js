const {fetchTicker, ivAnomalies} = require("./_shared");
module.exports = async (req,res) => {
  try {
    const b = req.body || {};
    let rows = [];
    for(const t of b.tickers || ["AAPL"]){
      rows.push(...await fetchTicker(t, {maxDays:b.maxDays || 30, strikeLimit:b.strikeLimit || 30}));
    }
    res.status(200).json({
      realData:true,
      count:rows.length,
      results:ivAnomalies(rows).slice(0,b.limit || 50),
      note:"IV anomalies compare neighboring strikes."
    });
  } catch(e){ res.status(500).json({error:e.message || String(e)}); }
};