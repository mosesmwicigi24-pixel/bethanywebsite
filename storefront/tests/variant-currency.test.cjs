const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText, file);
process.env.NEXT_PUBLIC_HUB_API = 'https://example.invalid/api/v1';
const { getCatalog, clearCatalogMemo } = require('../lib/catalog.ts');
const { priceFor, oldPriceFor, needsVariantSelection } = require('../lib/products.ts');
const { buildOnlineOrder, submitOnlineOrder } = require('../lib/hub.ts');
const { cartPrices } = require('../lib/cartPricing.ts');
const { claimCheckout, clearCheckoutClaim, CART_STORAGE_KEY, CART_GENERATION_KEY, writeCartIfCurrent, readCart, mutateStoredCart } = require('../lib/checkoutGuard.ts');
const row = (currency_code, regular_price, sale_price = null) => ({ currency_code, regular_price: String(regular_price), sale_price: sale_price === null ? null : String(sale_price), effective_price: sale_price === null ? regular_price : sale_price, product_variant_id: 1 });
const product = { id: 1, slug: 'collar', sku: 'A', product_type: 'variable', status: 'active', is_producible: false, translations: [{language_code:'en',name:'Collar'}] };
const variants = [
  { id: 11, product_id: 1, sku: 'A-8', variant_name: '8 inch', is_active: true, prices: [row('KES', 1000, 900), row('USD', 10, 9), row('ZMW', 140, 126)] },
  { id: 12, product_id: 1, sku: 'A-10', variant_name: '10 inch', is_active: true, prices: [row('KES', 2000), row('USD', 20), row('ZMW', 280)] },
  { id: 13, product_id: 1, sku: 'A-12', variant_name: '12 inch', is_active: true, prices: [row('KES', 1500)] },
];

test('variant rows and sale prices remain authoritative in each currency; missing rows are never guessed', async () => {
  global.fetch = async (url) => ({ok: true, json: async () => String(url).includes('/variants') ? {data: variants} : {data: [product], last_page: 1}});
  clearCatalogMemo();
  const catalog = await getCatalog();
  const p = catalog.find(x => x.slug === 'collar');
  const discounted = catalog.find(x => x.slug === 'collar--v11');
  const missing = catalog.find(x => x.slug === 'collar--v13');
  assert.deepEqual(discounted.prices, {KES:900, USD:9, ZMW:126});
  assert.deepEqual(discounted.oldPrices, {KES:1000, USD:10, ZMW:140});
  assert.equal(priceFor(discounted, 'ZMW'), 126);
  assert.equal(oldPriceFor(discounted, 'ZMW'), 140);
  assert.equal(priceFor(missing, 'USD'), undefined);
  assert.equal(priceFor(missing, 'ZMW'), undefined);
  assert.equal(missing.price, 1500);
  assert.deepEqual(p.prices, {KES:900, USD:9, ZMW:126});
  assert.equal(needsVariantSelection(p), true);
  assert.equal(needsVariantSelection(discounted), false);
  const draft = buildOnlineOrder([{key:'k', slug:discounted.slug, qty:2}], {currency:'ZMW',countryCode:'ZM',firstName:'A',lastName:'B',phone:'123',deliveryMethod:'pickup',paymentMethod:'card',resolve: (slug) => catalog.find(x => x.slug === slug)});
  assert.equal(draft.items[0].unit_price, 126);
  assert.equal(draft.items[0].variant_id, 11);
  const resolve = slug => catalog.find(x => x.slug === slug);
  assert.deepEqual(cartPrices([{slug: discounted.slug, qty: 2}, {slug:'collar--v12',qty:1}], resolve), {KES: 3800, USD: 38, ZMW: 532});
  assert.deepEqual(cartPrices([{slug: discounted.slug, qty: 1}, {slug:missing.slug,qty:1}], resolve), {KES: 2400});
  assert.deepEqual(cartPrices([{slug:'removed-variant',qty:1}], resolve), {});
});

test('checkout never fabricates confirmation on rejection or unknown outcome', async () => {
  const draft = {country_code:'KE',customer:{first_name:'A',last_name:'B',phone:'1'},checkout:{delivery_method:'pickup',payment_method:'card'},items:[]};
  global.fetch = async (_url, opts) => {
    assert.equal(JSON.parse(opts.body).client_request_id, 'stable-id');
    return {ok:false,status:422};
  };
  assert.deepEqual(await submitOnlineOrder(draft, 'stable-id'), {status:'rejected'});
  global.fetch = async () => { throw Error('timeout'); };
  assert.deepEqual(await submitOnlineOrder(draft, 'stable-id'), {status:'unknown'});
  global.fetch = async () => ({ok:true,json:async()=>({order:{order_number:'BH-1',total_amount:'126.00',currency_code:'ZMW'}})});
  const confirmed = await submitOnlineOrder(draft, 'stable-id');
  assert.equal(confirmed.status, 'confirmed');
  assert.equal(confirmed.total, 126);
  assert.equal(confirmed.currency, 'ZMW');
  for (const invalid of [null, '', ' ', 'not-a-number', -1]) {
    global.fetch = async () => ({ok:true,json:async()=>({order:{order_number:'BH-1',total_amount:invalid,currency_code:'ZMW'}})});
    assert.equal((await submitOnlineOrder(draft, 'stable-id')).status, 'unknown');
  }
});


test('pending checkout persists across reload, rejection permits a retry, and an old cart cannot be resent', () => {
  const data = new Map();
  const storage = {getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key)};
  const cart = [{key:'k',slug:'collar--v11',qty:1}];
  storage.setItem(CART_STORAGE_KEY, JSON.stringify(cart));
  assert.deepEqual(readCart(storage, 'initial'), cart); // old saved carts migrate
  assert.equal(claimCheckout(storage, 'initial', cart, 'attempt-1'), 'claimed');
  // A reconstructed page shares durable storage and must not send again.
  assert.equal(claimCheckout(storage, 'initial', structuredClone(cart), 'attempt-2'), 'pending');
  // After a definite rejection, retrying the unchanged cart is allowed.
  clearCheckoutClaim(storage);
  assert.equal(claimCheckout(storage, 'initial', cart, 'attempt-3'), 'claimed');
  // After a confirmed order has durably cleared the cart, a stale tab is blocked.
  storage.removeItem(CART_STORAGE_KEY);
  storage.setItem(CART_GENERATION_KEY, 'new-generation');
  clearCheckoutClaim(storage);
  assert.equal(writeCartIfCurrent(storage, 'initial', cart), false);
  // Even a stale check/write race that writes after rotation cannot revive it.
  storage.setItem(CART_STORAGE_KEY, JSON.stringify({generation:'initial', items:cart}));
  assert.equal(readCart(storage, 'new-generation'), null);
  assert.equal(claimCheckout(storage, 'initial', cart, 'attempt-4'), 'stale');
});


test('effective sale price is taken from the hub for future, active and expired windows', async () => {
  const scheduled = [
    {...row('KES', 1000, 800), effective_price:1000, sale_start_date:'2099-01-01'},
    {...row('USD', 10, 8), effective_price:8, sale_start_date:'2020-01-01', sale_end_date:'2099-01-01'},
    {...row('ZMW', 140, 112), effective_price:140, sale_end_date:'2020-01-01'},
  ];
  global.fetch = async (url) => ({ok:true,json:async()=> String(url).includes('/variants') ? {data:[{...variants[0],prices:scheduled}]} : {data:[product],last_page:1}});
  clearCatalogMemo();
  const item = (await getCatalog()).find(x => x.slug === 'collar--v11');
  assert.deepEqual(item.prices, {KES:1000, USD:8, ZMW:140});
  assert.deepEqual(item.oldPrices, {USD:10});
  delete scheduled[0].effective_price;
  clearCatalogMemo();
  const missing = (await getCatalog()).find(x => x.slug === 'collar--v11');
  assert.equal(priceFor(missing, 'KES'), undefined);
});


test('a failed variant fetch cannot turn a variable product into a purchasable simple product', async () => {
  global.fetch = async (url) => String(url).includes('/variants')
    ? {ok:false,status:503}
    : {ok:true,json:async()=>({data:[{...product,prices:[row('KES',1000)]}],last_page:1})};
  clearCatalogMemo();
  const catalog = await getCatalog();
  assert.equal(catalog.find(x => x.slug === 'collar'), undefined);
});


test('a second tab cannot mutate a cart while a checkout claim is pending', async () => {
  const data = new Map();
  const storage = {getItem:key => data.get(key) ?? null, setItem:(key,value) => data.set(key,value), removeItem:key => data.delete(key)};
  const cart = [{slug:'collar--v11',qty:1}];
  writeCartIfCurrent(storage, 'initial', cart);
  let pending = null;
  const coordinate = async action => action({pending,setPending:id => {pending=id}});
  const {claimCoordinatedCheckout,clearCoordinatedCheckoutClaim} = require('../lib/checkoutGuard.ts');
  assert.equal(await coordinate(g=>claimCoordinatedCheckout(storage,g,'initial',cart,'checkout-1')),'claimed');
  const blocked = await mutateStoredCart(storage, coordinate, 'initial', cart, items => [...items, {slug:'collar--v12',qty:1}]);
  assert.equal(blocked.status, 'pending');
  assert.deepEqual(readCart(storage, 'initial'), cart);
  await assert.rejects(coordinate(g=>clearCoordinatedCheckoutClaim(storage,g,'another-id')));
  await coordinate(g=>clearCoordinatedCheckoutClaim(storage,g,'checkout-1'));
  const updated = await mutateStoredCart(storage, coordinate, 'initial', cart, items => [...items, {slug:'collar--v12',qty:1}]);
  assert.equal(updated.status, 'updated');
  assert.equal(readCart(storage, 'initial').length, 2);
});

test('an explicit zero promotional effective price is valid only with a positive regular price', async () => {
  const free = {...row('KES',1000,0),effective_price:0};
  const invalid = {...row('USD',0),effective_price:0};
  global.fetch = async (url) => ({ok:true,json:async()=> String(url).includes('/variants') ? {data:[{...variants[0],prices:[free,invalid]}]} : {data:[product],last_page:1}});
  clearCatalogMemo();
  const catalog = await getCatalog();
  const item = catalog.find(x => x.slug === 'collar--v11');
  assert.equal(priceFor(item,'KES'),0);
  assert.equal(oldPriceFor(item,'KES'),1000);
  assert.equal(priceFor(item,'USD'),undefined);
  assert.deepEqual(cartPrices([{slug:item.slug,qty:2}], slug => catalog.find(x=>x.slug===slug)), {KES:0});
});

test('a variant currency row cannot supply a missing parent product price', async () => {
  const parent = {...product, product_type:'simple', prices:[
    {...row('KES', 1000),product_variant_id:null},
    {...row('USD', 1),product_variant_id:77},
  ]};
  global.fetch = async () => ({ok:true,json:async()=>({data:[parent],last_page:1})});
  clearCatalogMemo();
  const item = (await getCatalog()).find(x=>x.slug==='collar');
  assert.equal(priceFor(item,'KES'),1000);
  assert.equal(priceFor(item,'USD'),undefined);
});

test('quote preview is read-only, uses the exact final draft and fails closed on malformed totals', async () => {
  const {previewOnlineOrder} = require('../lib/hub.ts');
  const draft = {country_code:'KE',customer:{first_name:'A',last_name:'B',phone:'1'},checkout:{delivery_method:'pickup',payment_method:'card'},items:[{slug:'collar',variant_id:11,quantity:2}]};
  const quote = {currency_code:'KES',lines:[{slug:'collar',product_id:1,product_name:'Collar',variant_name:'8 inch',sku:'A-8',variant_id:11,quantity:2,regular_unit_price:1000,effective_unit_price:900,tax_amount:0,total_price:1800}],subtotal:2000,discount_amount:200,tax_amount:0,total_amount:1800,prices_include_tax:true,shipping_amount:0,shipping_fee_note:'Shipping confirmed later',expires_at:'2099-01-01T00:00:00Z'};
  let sent;
  global.fetch = async (_url,opts) => { sent = JSON.parse(opts.body); return {ok:true,json:async()=>({quote,quote_token:'opaque-signed-quote'})}; };
  const result = await previewOnlineOrder(draft);
  assert.equal(sent.preview,true);
  assert.equal(sent.client_request_id,undefined);
  assert.equal(result.total,1800);
  assert.equal(result.lines[0].effective,900);
  assert.equal(result.token,'opaque-signed-quote');
  for (const bad of [null, '', 'NaN', -1]) {
    global.fetch = async () => ({ok:true,json:async()=>({quote:{...quote,total_amount:bad},quote_token:'q'})});
    assert.equal(await previewOnlineOrder(draft),null);
  }
  global.fetch = async () => ({ok:true,json:async()=>({quote:{...quote,lines:[{...quote.lines[0],variant_id:12}]},quote_token:'q'})});
  assert.equal(await previewOnlineOrder(draft),null);
  global.fetch = async () => { throw Error('offline'); };
  assert.equal(await previewOnlineOrder(draft),null);
});

test('submission binds reviewed quote and reports price change without inventing an order', async () => {
  const draft = {country_code:'KE',customer:{first_name:'A',last_name:'B',phone:'1'},checkout:{delivery_method:'pickup',payment_method:'card'},items:[{slug:'collar',variant_id:11,quantity:2}]};
  global.fetch = async (_url,opts) => {
    const sent = JSON.parse(opts.body);
    assert.equal(sent.quote_token,'opaque-signed-quote');
    assert.equal(sent.client_request_id,'attempt-1');
    assert.equal(sent.preview,undefined);
    return {ok:false,status:422,json:async()=>({code:'PRICE_CHANGED'})};
  };
  assert.deepEqual(await submitOnlineOrder(draft,'attempt-1','opaque-signed-quote'),{status:'price_changed'});
  global.fetch = async () => { throw Error('response lost'); };
  assert.deepEqual(await submitOnlineOrder(draft,'attempt-1','opaque-signed-quote'),{status:'unknown'});
});

test('duplicate checkout needs an explicit confirmation on the same request', async () => {
  const draft = {country_code:'KE',customer:{first_name:'A',last_name:'B',phone:'1'},checkout:{delivery_method:'pickup',payment_method:'card'},items:[{slug:'collar',variant_id:11,quantity:2}]};
  const confirmationToken = '1798440000.' + 'a'.repeat(64);
  global.fetch = async (_url, opts) => {
    assert.equal(JSON.parse(opts.body).duplicate_confirmation, undefined);
    return {ok:false,status:409,json:async()=>({code:'POSSIBLE_DUPLICATE_ORDER',confirmation_token:confirmationToken})};
  };
  assert.deepEqual(await submitOnlineOrder(draft,'attempt-1','quote'), {status:'duplicate_order',confirmationToken});
  global.fetch = async (_url, opts) => {
    const sent = JSON.parse(opts.body);
    assert.equal(sent.client_request_id, 'attempt-1');
    assert.equal(sent.duplicate_confirmation, confirmationToken);
    return {ok:true,json:async()=>({order:{order_number:'BH-2',total_amount:'1000',currency_code:'KES'}})};
  };
  assert.equal((await submitOnlineOrder(draft,'attempt-1','quote',confirmationToken)).status, 'confirmed');
  global.fetch = async () => ({ok:false,status:409,json:async()=>({code:'POSSIBLE_DUPLICATE_ORDER',confirmation_token:'bad'})});
  assert.equal((await submitOnlineOrder(draft,'attempt-1','quote')).status,'unknown');
});

test('quote refuses missing authoritative product identity', async () => {
  const {previewOnlineOrder} = require('../lib/hub.ts');
  const draft = {country_code:'KE',customer:{first_name:'A',last_name:'B',phone:'1'},checkout:{delivery_method:'pickup',payment_method:'card'},items:[{slug:'collar',variant_id:11,quantity:2}]};
  const line = {slug:'collar',product_id:1,product_name:'Collar',variant_name:'8 inch',sku:'A-8',variant_id:11,quantity:2,regular_unit_price:1000,effective_unit_price:900,tax_amount:0,total_price:1800};
  const quote = {currency_code:'KES',lines:[line],subtotal:2000,discount_amount:200,tax_amount:0,total_amount:1800,prices_include_tax:true,shipping_amount:0,shipping_fee_note:null,expires_at:'2099-01-01T00:00:00Z'};
  for (const bad of [{product_id:null},{product_name:''},{variant_name:undefined}]) {
    global.fetch=async()=>({ok:true,json:async()=>({quote:{...quote,lines:[{...line,...bad}]},quote_token:'q'})});
    assert.equal(await previewOnlineOrder(draft),null);
  }
  global.fetch=async()=>({ok:true,json:async()=>({quote,quote_token:'q'})});
  const result=await previewOnlineOrder(draft);
  assert.equal(result.lines[0].productName,'Collar');
  assert.equal(result.lines[0].variantName,'8 inch');
  assert.equal(result.lines[0].sku,'A-8');
  assert.equal(result.shippingNote,'Pickup');
});

test('a timed-out IDB open cannot run a late cart mutation', async () => {
  const {coordinateCart} = require('../lib/checkoutGuard.ts');
  const oldIDB = global.indexedDB, oldSetTimeout = global.setTimeout, oldClearTimeout = global.clearTimeout;
  let fire, called = false, closed = false;
  const open = {result:{close(){closed=true;}}};
  global.indexedDB = {open:()=>open};
  global.setTimeout = fn => {fire=fn;return 1};
  global.clearTimeout = () => {};
  try {
    const result = coordinateCart(() => {called=true;});
    fire();
    await assert.rejects(result,/timed out/);
    open.onsuccess();
    assert.equal(called,false);
    assert.equal(closed,true);
  } finally {
    global.indexedDB = oldIDB;
    global.setTimeout = oldSetTimeout;
    global.clearTimeout = oldClearTimeout;
  }
});

test('a timed-out queued IDB request cannot run a late cart mutation', async () => {
  const {coordinateCart} = require('../lib/checkoutGuard.ts');
  const oldIDB=global.indexedDB, oldSetTimeout=global.setTimeout, oldClearTimeout=global.clearTimeout;
  let fire, called=false, aborted=false, closed=false;
  const request={};
  const tx={objectStore:()=>({get:()=>request}),abort(){aborted=true;}};
  const open={result:{transaction:()=>tx,close(){closed=true;}}};
  global.indexedDB={open:()=>open};
  global.setTimeout=fn=>{fire=fn;return 1};
  global.clearTimeout=()=>{};
  try {
    const result=coordinateCart(()=>{called=true;});
    open.onsuccess();
    fire();
    await assert.rejects(result,/timed out/);
    request.onsuccess();
    assert.equal(called,false);
    assert.equal(aborted,true);
    assert.equal(closed,true);
  } finally {
    global.indexedDB=oldIDB;
    global.setTimeout=oldSetTimeout;
    global.clearTimeout=oldClearTimeout;
  }
});

test('only identified pre-controller throttling permits clearing its fresh attempt', async () => {
  const {claimCoordinatedCheckout,clearCoordinatedCheckoutClaim} = require('../lib/checkoutGuard.ts');
  const draft={country_code:'KE',customer:{first_name:'A',last_name:'B',phone:'1'},checkout:{delivery_method:'pickup',payment_method:'card'},items:[]};
  const data=new Map();
  const storage={getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value),removeItem:key=>data.delete(key)};
  writeCartIfCurrent(storage,'initial',[]);
  let pending=null;
  const guard={get pending(){return pending},setPending:id=>{pending=id}};
  assert.equal(claimCoordinatedCheckout(storage,guard,'initial',[],'fresh'),'claimed');
  global.fetch=async()=>({ok:false,status:429,json:async()=>({code:'CHECKOUT_THROTTLED',retry_after_seconds:21})});
  assert.deepEqual(await submitOnlineOrder(draft,'fresh','token'),{status:'rate_limited',retryAfterSeconds:21});
  assert.throws(()=>clearCoordinatedCheckoutClaim(storage,guard,'different'));
  assert.equal(pending,'fresh');
  clearCoordinatedCheckoutClaim(storage,guard,'fresh');
  assert.equal(pending,null);
  assert.equal(claimCoordinatedCheckout(storage,guard,'initial',[],'ambiguous'),'claimed');
  global.fetch=async()=>({ok:false,status:429,json:async()=>({message:'Too many requests'})});
  assert.equal((await submitOnlineOrder(draft,'ambiguous','token')).status,'unknown');
  global.fetch=async()=>({ok:false,status:429,json:async()=>({code:'OTHER_THROTTLE'})});
  assert.equal((await submitOnlineOrder(draft,'ambiguous','token')).status,'unknown');
  global.fetch=async()=>({ok:false,status:429,json:async()=>{throw Error('invalid body')}});
  assert.equal((await submitOnlineOrder(draft,'ambiguous','token')).status,'unknown');
  assert.equal(claimCoordinatedCheckout(storage,guard,'initial',[],'replacement'),'pending');
  assert.equal(pending,'ambiguous');
});

test('numeric-keyed Hub price collections preserve variant and parent prices without guessing', async () => {
  const parent = {...product, product_type:'simple', slug:'simple', prices:{
    0:{...row('KES',1000),product_variant_id:null},
    2:{...row('USD',10),product_variant_id:null},
    4:{...row('ZMW',140),product_variant_id:77},
    other:{...row('ZMW',999),product_variant_id:null},
  }};
  const sparse = {...variants[0], prices:{0:row('KES',1000,900),2:row('USD',10,9),5:row('ZMW',140,126),bad:{currency_code:'USD'}}};
  global.fetch=async url=>({ok:true,json:async()=>String(url).includes('/variants')?{data:[sparse]}:{data:[product,parent],last_page:1}});
  clearCatalogMemo();
  const catalog=await getCatalog();
  const item=catalog.find(x=>x.slug==='collar--v11');
  assert.deepEqual(item.prices,{KES:900,USD:9,ZMW:126});
  assert.deepEqual(item.oldPrices,{KES:1000,USD:10,ZMW:140});
  const simple=catalog.find(x=>x.slug==='simple');
  assert.deepEqual(simple.prices,{KES:1000,USD:10});
  assert.equal(priceFor(simple,'ZMW'),undefined);
  assert.equal(catalog.find(x=>x.slug==='collar').variants[0].prices.ZMW,126);
});

test('malformed money values never become valid prices, including accidental free prices', async () => {
  for (const bad of [false, true, '', '   ', 'not-a-price', {}, [], Infinity, NaN]) {
    for (const field of ['regular_price','effective_price']) {
      const price = {...row('KES',1000),[field]:bad};
      global.fetch=async url=>({ok:true,json:async()=>String(url).includes('/variants')?{data:[{...variants[0],prices:[price]}]}:{data:[product],last_page:1}});
      clearCatalogMemo();
      const item=(await getCatalog()).find(x=>x.slug==='collar--v11');
      assert.equal(priceFor(item,'KES'),undefined,`${field}: ${String(bad)}`);
    }
  }
  const malformedParent={...product,product_type:'simple',slug:'simple-missing-owner',prices:[{currency_code:'KES',regular_price:'1000',effective_price:'900'}]};
  global.fetch=async()=>({ok:true,json:async()=>({data:[malformedParent],last_page:1})});
  clearCatalogMemo();
  const item=(await getCatalog()).find(x=>x.slug==='simple-missing-owner');
  assert.equal(priceFor(item,'KES'),undefined);
});
