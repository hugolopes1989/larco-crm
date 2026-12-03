/* Larco CRM · Atualiza SICOF — roda na página do Qlik Cloud (logado). Devolve as linhas para o CRM. */
async function larcoExtrair() {
  const qcon = async (appId) => {
    const r = await fetch('/api/v1/csrf-token', {credentials:'include'});
    const tok = r.headers.get('qlik-csrf-token');
    const ws = new WebSocket(`wss://${location.host}/app/${appId}?qlik-csrf-token=${tok}`);
    let id = 0; const pend = {};
    ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend[m.id]) { pend[m.id](m); delete pend[m.id]; } };
    await new Promise((ok, ko) => { ws.onopen = ok; ws.onerror = ko; });
    const call = (handle, method, params) => new Promise(ok => { const i = ++id; pend[i] = ok; ws.send(JSON.stringify({jsonrpc:'2.0', id:i, handle, method, params})); });
    const d = await call(-1, 'OpenDoc', [appId]);
    if (d.error) throw new Error('Qlik: ' + JSON.stringify(d.error));
    return {ws, call, h: d.result.qReturn.qHandle};
  };
  const qcube = async (c, dims, meas) => {
    const W = dims.length + meas.length;
    const o = await c.call(c.h, 'CreateSessionObject', [{qInfo:{qType:'x'}, qHyperCubeDef:{qDimensions:dims.map(f => ({qDef:{qFieldDefs:[f]}})), qMeasures:meas.map(m => ({qDef:{qDef:m}})), qInitialDataFetch:[]}}]);
    const oh = o.result.qReturn.qHandle;
    const L = await c.call(oh, 'GetLayout', []);
    const N = L.result.qLayout.qHyperCube.qSize.qcy, H = Math.floor(10000 / W); let rows = [];
    for (let t = 0; t < N; t += H) {
      const p = await c.call(oh, 'GetHyperCubeData', ['/qHyperCubeDef', [{qTop:t, qLeft:0, qWidth:W, qHeight:Math.min(H, N - t)}]]);
      rows = rows.concat(p.result.qDataPages[0].qMatrix.map(r => r.map((x, i) => i < dims.length ? x.qText : x.qNum)));
    }
    return rows;
  };
  // datas: dia útil anterior (domingo → sábado), hoje e amanhã, no fuso de Recife
  const hoje = new Date(new Date().toLocaleString('en-US', {timeZone:'America/Recife'}));
  const fmt = d => String(d.getDate()).padStart(2,'0') + '/' + String(d.getMonth()+1).padStart(2,'0') + '/' + d.getFullYear();
  const mais = n => { const d = new Date(hoje); d.setDate(d.getDate() + n); return d; };
  let ant = mais(-1); if (ant.getDay() === 0) ant = mais(-2);
  const F = '16,66,24,17,38,29,32,67', DS = [ant, hoje, mais(1)].map(d => `'${fmt(d)}'`).join(',');
  const p = await qcon('89c3c1fc-675a-4419-b184-66509545cc86');
  const PR = await qcube(p, ['PEDIDO_DATAENTREGA','PEDIDO_CODFILIAL','PEDIDO_CLIENTECGC','PEDIDO_CODMATERIAL','PEDIDO_NUMERO','PEDIDO_SITUACAO'],
    [`Sum({<PEDIDO_CODFILIAL={${F}},PEDIDO_DATAENTREGA={${DS}}>}PEDIDO_VOLUME)`, `Sum({<PEDIDO_CODFILIAL={${F}},PEDIDO_DATAENTREGA={${DS}}>}PEDIDO_VOLUMEFATURADO)`]);
  p.ws.close();
  const t = await qcon('74abd987-3cc5-4866-85e1-41d5ea67c7c9');
  const TR = await qcube(t, ['Data_ent','filial','cpf_cgc','codmat','Base_retir','situacao'], [`Sum({<filial={${F}},Data_ent={${DS}}>}quantidade)`]);
  t.ws.close();
  return PR.filter(r => r[6] > 0 || r[7] > 0).map(r => ({tipo:'P', data:r[0], filial:r[1], cnpj:r[2], material:String(r[3]).padStart(6,'0'), pedido:r[4], situacao:r[5], volume:r[6], faturado:r[7] || 0}))
    .concat(TR.filter(r => r[6] > 0).map(r => ({tipo:'T', data:r[0], filial:r[1], cnpj:r[2], material:String(r[3]).padStart(6,'0'), pedido:r[4], situacao:r[5], volume:r[6], faturado:0})));
}
