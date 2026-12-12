/* Larco CRM · Fechamento do dia — roda na página do Qlik Cloud (logado).
   Puxa as vendas (NFs) do dia 1º do mês até o dia que fecha, o crédito dos clientes e os pedidos do SICOF, e leva para o CRM. */
(async () => {
  if (!/qlikcloud\.com/.test(location.host)) { alert('Abra o Qlik Cloud (logado) e clique de novo no Fechamento.'); return; }
  const qcon = async (appId) => {
    const r = await fetch('/api/v1/csrf-token', {credentials:'include'}); const tok = r.headers.get('qlik-csrf-token');
    const ws = new WebSocket('wss://' + location.host + '/app/' + appId + '?qlik-csrf-token=' + tok); let id = 0; const pend = {};
    ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend[m.id]) { pend[m.id](m); delete pend[m.id]; } };
    await new Promise((ok, ko) => { ws.onopen = ok; ws.onerror = ko; });
    const call = (handle, method, params) => new Promise(ok => { const i = ++id; pend[i] = ok; ws.send(JSON.stringify({jsonrpc:'2.0', id:i, handle, method, params})); });
    const d = await call(-1, 'OpenDoc', [appId]); if (d.error) throw new Error('Qlik: ' + JSON.stringify(d.error));
    return {ws, call, h: d.result.qReturn.qHandle};
  };
  const cube = async (c, dims, meas, zeros) => {
    const W = dims.length + meas.length;
    const o = await c.call(c.h, 'CreateSessionObject', [{qInfo:{qType:'x'}, qHyperCubeDef:{qDimensions:dims.map(f => ({qDef:{qFieldDefs:[f]}, qNullSuppression:true})), qMeasures:meas.map(m => ({qDef:{qDef:m}})), qSuppressZero:!zeros, qInitialDataFetch:[]}}]);
    const oh = o.result.qReturn.qHandle; const L = await c.call(oh, 'GetLayout', []);
    const N = L.result.qLayout.qHyperCube.qSize.qcy, H = Math.floor(10000 / W); let rows = [];
    for (let t = 0; t < N; t += H) { const p = await c.call(oh, 'GetHyperCubeData', ['/qHyperCubeDef', [{qTop:t, qLeft:0, qWidth:W, qHeight:Math.min(H, N - t)}]]);
      rows = rows.concat(p.result.qDataPages[0].qMatrix.map(r => r.map((x, i) => i < dims.length ? x.qText : x.qNum))); }
    return rows;
  };
  const hoje = new Date(new Date().toLocaleString('en-US', {timeZone:'America/Recife'}));
  const mais = n => { const d = new Date(hoje); d.setDate(d.getDate() + n); return d; };
  const br = d => String(d.getDate()).padStart(2,'0') + '/' + String(d.getMonth()+1).padStart(2,'0') + '/' + d.getFullYear();
  const isoD = d => d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
  let dia = mais(-1); if (dia.getDay() === 0) dia = mais(-2);           // de manhã: último dia de venda (domingo → sábado)
  if (hoje.getHours() >= 18 && hoje.getDay() !== 0) dia = mais(0);      // a partir das 18h: fecha o próprio dia
  // Confere o mês inteiro a cada fechamento: notas do dia 1º até o dia que fecha (corrige notas dobradas, canceladas e as que chegaram depois).
  const diasMes = []; for (let d = new Date(dia.getFullYear(), dia.getMonth(), 1); d <= dia; d.setDate(d.getDate() + 1)) diasMes.push(br(d));
  if (!confirm('Fechamento Larco\n\nVou puxar do Qlik as vendas de ' + diasMes[0].slice(0, 5) + ' a ' + br(dia) + ' (o mês todo é conferido de novo), o crédito dos clientes e os pedidos do SICOF, e levar para o CRM.\nNo CRM você vê a prévia antes de confirmar.\n\nContinuar?')) return;
  document.title = '⏳ Fechamento: puxando do Qlik…';
  try {
    const V = await qcon('ec02b78b-7ed3-4f9f-8500-8acd73707656');
    const S = '{<emissao={' + diasMes.map(x => '"' + x + '*"').join(',') + '}>}';
    const vr = await cube(V, ['numero','filial','cnpj_cpf','ProdutoVendas','Congenere','cif_fob','prz_med_rec','NomeComissionadoNF','nome_cliente','=Left(emissao,10)'],
      ['Sum(' + S + ' quantidade)', 'Sum(' + S + ' valor)', 'Sum(' + S + ' valor_frete)']);
    V.ws.close();
    const vendas = vr.filter(r => String(r[0] || '').trim() && r[0] !== '-').map(r => ({nf:String(r[0]).trim(), filial:r[1], cnpj:String(r[2]).replace(/\D/g,''), produto:r[3], congenere:r[4], frete_mod:r[5],
      prazo:+r[6] || 0, cart:r[7], nome:r[8], litros:r[10], valor:r[11], valor_frete:r[12] || 0, data:r[9]}));
    const P = await qcon('89c3c1fc-675a-4419-b184-66509545cc86');
    const lim = await cube(P, ['ClienteNomeNovo'], ['Sum(Aggr(Max(ClienteLimite),ClienteNomeNovo))', 'mLimiteDisponivel'], true);
    const map = await cube(P, ['@CLIENTECGC','ClienteNomeNovo'], ['1']);
    const Lm = {}; lim.forEach(r => Lm[r[0]] = {limite:isFinite(r[1]) ? r[1] : 0, disponivel:isFinite(r[2]) ? r[2] : 0});
    const credito = map.filter(r => Lm[r[1]] && r[0]).map(r => ({cnpj:String(r[0]).replace(/\D/g,''), grupo:r[1], limite:Lm[r[1]].limite, disponivel:Lm[r[1]].disponivel})).filter(x => x.cnpj.length >= 11);
    const F = '16,66,24,17,38,29,32,67', DS = [dia, hoje, mais(1), mais(2)].map(d => "'" + br(d) + "'").join(',');
    const PR = await cube(P, ['PEDIDO_DATAENTREGA','PEDIDO_CODFILIAL','PEDIDO_CLIENTECGC','PEDIDO_CODMATERIAL','PEDIDO_NUMERO','PEDIDO_SITUACAO'],
      ['Sum({<PEDIDO_CODFILIAL={' + F + '},PEDIDO_DATAENTREGA={' + DS + '}>}PEDIDO_VOLUME)', 'Sum({<PEDIDO_CODFILIAL={' + F + '},PEDIDO_DATAENTREGA={' + DS + '}>}PEDIDO_VOLUMEFATURADO)'], true);
    P.ws.close();
    const T = await qcon('74abd987-3cc5-4866-85e1-41d5ea67c7c9');
    const TR = await cube(T, ['Data_ent','filial','cpf_cgc','codmat','Base_retir','situacao'], ['Sum({<filial={' + F + '},Data_ent={' + DS + '}>}quantidade)']);
    T.ws.close();
    const sicof = PR.filter(r => r[6] > 0 || r[7] > 0).map(r => ({tipo:'P', data:r[0], filial:r[1], cnpj:r[2], material:String(r[3]).padStart(6,'0'), pedido:r[4], situacao:r[5], volume:r[6], faturado:r[7] || 0}))
      .concat(TR.filter(r => r[6] > 0).map(r => ({tipo:'T', data:r[0], filial:r[1], cnpj:r[2], material:String(r[3]).padStart(6,'0'), pedido:r[4], situacao:r[5], volume:r[6], faturado:0})));
    const nDia = vendas.filter(v => v.data === br(dia)).length;
    if (nDia < 100) { alert('O Qlik devolveu só ' + nDia + ' notas de ' + br(dia) + '. Confira se está logado e se a carga do Qlik já rodou.'); document.title = 'Qlik'; return; }
    window.name = 'LARCO_FECH:' + JSON.stringify({dia:isoD(dia), vendas, credito, sicof});
    location.href = 'https://hugolopes1989.github.io/larco-crm/';
  } catch(e) { alert('Erro ao puxar do Qlik: ' + e.message); document.title = 'Qlik'; }
})();
