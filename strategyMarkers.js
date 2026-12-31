// SQL fragments that tell trades of different engines apart, by the strategy name stored in their context.
const DONCHIAN = `context LIKE '%"strategy":"donchian%'`;
const TRACKED = `(context LIKE '%"strategy":"playbook-v%' OR ${DONCHIAN})`;       // counts toward limits, journal and reviews
const FIXED_TARGET = `(context IS NULL OR context NOT LIKE '%"strategy":"donchian%')`; // has a take profit to watch

module.exports = { TRACKED, FIXED_TARGET };
