// Looks at closed trades by category and grade. When a group has at least MIN closed trades and is losing on average,
// it produces a SUGGESTION. Ren never changes a rule by itself: Yorn decides. Fewer trades than MIN is noise.
const MIN = 10;
const f = n => Math.round(n * 100) / 100;

// rows: [{ category, grade, r }] where r is the result in R (win = reward, loss = -1)
function gradeSuggestions(rows) {
  const out = [], groups = new Map();
  const add = (key, r) => { if (!groups.has(key)) groups.set(key, []); groups.get(key).push(r); };
  for (const t of rows) { if (!t.grade || t.grade === 'unknown') continue; add(`${t.category || 'earlier rules'}|${t.grade}`, t.r); add(`all|${t.grade}`, t.r); }
  for (const [key, rs] of groups) {
    if (rs.length < MIN) continue;
    const avg = rs.reduce((a, b) => a + b, 0) / rs.length, wins = rs.filter(x => x > 0).length;
    if (avg >= 0) continue;
    const [category, grade] = key.split('|');
    const who = category === 'all' ? `Grade ${grade} setups` : `Grade ${grade} ${category} setups`;
    const fact = `${who}: ${rs.length} closed trades, ${Math.round((wins / rs.length) * 100)}% wins, ${f(avg)}R on average (negative).`;
    let advice;
    if (grade === 'C') advice = 'Suggestion: stop taking grade C. Set maxMissing to 1 in strategyConfig.js, or simply skip C setups.';
    else if (category === 'momentum' && grade === 'B') advice = 'Suggestion: stop taking B setups without a liquidity sweep.';
    else if (category === 'momentum') advice = `Suggestion: raise the momentum grade threshold (momentumGrade.${grade === 'B' ? 'b' : 'aPlus'} in strategyConfig.js) or tighten the momentum gates again, then re-test on candle data.`;
    else if (grade === 'B') advice = 'Suggestion: take only A+ for now, or find which missing confirmation the losers share.';
    else advice = 'Suggestion: even the strictest grade is losing. Check the stop width (maxRiskAtr1h), the costs, and run the backtester before trusting this category.';
    out.push({ group: key, grade, category, trades: rs.length, avgR: f(avg), message: `${fact} ${advice} It is your decision; I change nothing myself.` });
  }
  return out.sort((a, b) => a.avgR - b.avgR);
}

module.exports = { gradeSuggestions, MIN };
