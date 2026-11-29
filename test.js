// End-to-end test: node server.js  (in one terminal)   then   node test.js  (in another)
const B = process.env.BASE || 'http://localhost:3000';
let pass = 0, bad = 0;
const ok = (c, m) => { c ? pass++ : bad++; console.log((c ? 'PASS ' : 'FAIL ') + m); };
async function call(path, body, tok) {
  const r = await fetch(B + '/api' + path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { s: r.status, j: await r.json() };
}
(async () => {
  const menu = (await call('/menu')).j;
  ok(menu.length === 6 && menu[0].m.length === 12, 'menu loads: 6 restaurants x 12 dishes');
  const cust = (await call('/login', { role: 'cust', name: 'Asha' })).j.token;
  ok((await call('/login', { role: 'chef', name: 'Ravi', password: 'nope', rest: 'south' })).s === 401, 'wrong chef password rejected');
  const chef = (await call('/login', { role: 'chef', name: 'Ravi', password: 'chef123', rest: 'south' })).j.token;
  const chefN = (await call('/login', { role: 'chef', name: 'Meera', password: 'chef123', rest: 'north' })).j.token;
  const r1 = (await call('/login', { role: 'del', name: 'Sam', password: 'ride123' })).j.token;
  const r2 = (await call('/login', { role: 'del', name: 'Tom', password: 'ride123' })).j.token;

  ok((await call('/orders', { rest: 'south', mode: 'delivery', addr: '', items: [{ i: 0, q: 1 }] }, cust)).s === 400, 'delivery order without address rejected');
  const d = await call('/orders', { rest: 'south', mode: 'delivery', addr: '12 MG Road', items: [{ i: 0, q: 2 }, { i: 1, q: 1 }], price: 1 }, cust);
  const id = d.j.id;
  ok(d.s === 200 && d.j.total === 2 * 120 + 80, 'order placed; total computed by the SERVER (₹' + d.j.total + ')');

  ok((await call('/orders/' + id + '/cook', {}, chefN)).s === 403, "another restaurant's chef cannot touch the order");
  ok((await call('/orders/' + id + '/ready', {}, chef)).s === 409, 'cannot skip a step (ready before cook)');
  ok((await call('/orders/' + id + '/cook', {}, chef)).s === 200, 'chef accepts and cooks');
  ok((await call('/orders/' + id + '/cook', {}, chef)).s === 409, 'cannot accept twice');
  ok((await call('/orders/' + id + '/ready', {}, chef)).s === 200, 'chef marks ready');
  ok((await call('/orders', null, r1)).j.o.length === 1, 'rider sees the ready order');
  const [a, b] = await Promise.all([call('/orders/' + id + '/take', {}, r1), call('/orders/' + id + '/take', {}, r2)]);
  ok([a.s, b.s].sort().join() === '200,409', 'two riders race for it: exactly one wins (' + a.s + ' / ' + b.s + ')');
  const winner = a.s === 200 ? r1 : r2, loser = a.s === 200 ? r2 : r1;
  ok((await call('/orders/' + id + '/pick', {}, loser)).s === 409, 'losing rider cannot pick it up');
  ok((await call('/orders/' + id + '/pick', {}, winner)).s === 200, 'winner picks up');
  ok((await call('/orders/' + id + '/rate', { stars: 5 }, cust)).s === 409, 'cannot rate before delivery');
  ok((await call('/orders/' + id + '/drop', {}, winner)).s === 200, 'delivered');
  ok((await call('/orders/' + id + '/rate', { stars: 9 }, cust)).s === 400, 'rating of 9 rejected');
  ok((await call('/orders/' + id + '/rate', { stars: 4 }, cust)).s === 200, 'customer rates 4 stars');
  ok((await call('/orders/' + id + '/rate', { stars: 5 }, cust)).s === 409, 'cannot rate twice');
  ok((await call('/orders', null)).s === 401, 'no token = 401');
  // dine-in path
  const t = (await call('/orders', { rest: 'south', mode: 'dine', table: '5', items: [{ i: 2, q: 1 }] }, cust)).j.id;
  await call('/orders/' + t + '/cook', {}, chef); await call('/orders/' + t + '/ready', {}, chef);
  ok((await call('/orders/' + t + '/serve', {}, chef)).s === 200, 'dine-in order served to table (no rider)');
  // 30 customers ordering at once
  const many = await Promise.all(Array.from({ length: 30 }, (_, i) => call('/orders', { rest: 'north', mode: 'dine', table: String(i), items: [{ i: 0, q: 1 }] }, cust)));
  const ids = new Set(many.map(x => x.j.id));
  ok(ids.size === 30, '30 simultaneous orders get 30 unique ids');
  // live stream
  const ctl = new AbortController();
  const sse = await fetch(B + '/api/stream?token=' + chef, { signal: ctl.signal });
  const rd = sse.body.getReader(); await rd.read();
  call('/orders', { rest: 'south', mode: 'dine', table: '9', items: [{ i: 0, q: 1 }] }, cust);
  const msg = new TextDecoder().decode((await rd.read()).value);
  ok(msg.includes('update'), 'live stream pushes an update when an order arrives'); ctl.abort();
  console.log(`\n${pass} passed, ${bad} failed`); process.exit(bad ? 1 : 0);
})();
