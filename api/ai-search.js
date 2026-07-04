const {runScan, parseAI} = require("./_shared");
module.exports = async (req,res) => {
  try { res.status(200).json(await runScan(parseAI((req.body||{}).query, (req.body||{}).tickers))); }
  catch(e){ res.status(500).json({error:e.message || String(e)}); }
};