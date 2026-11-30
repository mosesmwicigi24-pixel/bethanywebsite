/* CommonJS matches the existing Node test harness and its TypeScript loader. */
/* eslint-disable @typescript-eslint/no-require-imports */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText, file);
process.env.NEXT_PUBLIC_HUB_API = 'https://example.invalid/api/v1';
const {getCatalog, clearCatalogMemo} = require('../lib/catalog.ts');
const {buildOnlineOrder, previewOnlineOrder, submitOnlineOrder} = require('../lib/hub.ts');
const {readCart, writeCartIfCurrent, CART_GENERATION_KEY} = require('../lib/checkoutGuard.ts');
const {customMeasurementState} = require('../lib/measurementRules.ts');

test('legacy empty sheet cannot be ordered, while an explicitly configured empty profile can', () => {
  assert.deepEqual(customMeasurementState([], [], null, undefined, {}), {missing:[], unavailable:true, valid:false});
  assert.equal(customMeasurementState([], ['men'], null, undefined, {}).valid, false);
  assert.equal(customMeasurementState([], ['men'], 'men', undefined, {}).valid, false);
  assert.deepEqual(customMeasurementState([], ['men'], 'men', 'a'.repeat(64), {}), {missing:[], unavailable:false, valid:true});
  const fields = [{name:'Neck',required:true}];
  assert.equal(customMeasurementState(fields, [], null, undefined, {}).valid, false);
  assert.equal(customMeasurementState(fields, [], null, undefined, {Neck:'15'}).valid, true);
});

test('only the explicit pre-write stale-sheet code permits safe cart recovery', async () => {
  const draft = {country_code:'KE',customer:{first_name:'A',last_name:'B',phone:'1'},checkout:{delivery_method:'pickup',payment_method:'mpesa'},items:[]};
  let notified = false;
  global.fetch = async () => ({ok:false,status:409,json:async()=>({code:'MEASUREMENT_SHEET_CHANGED'})});
  assert.equal(await previewOnlineOrder(draft, () => { notified = true; }), null);
  assert.equal(notified,true);
  assert.deepEqual(await submitOnlineOrder(draft,'request'),{status:'measurement_sheet_changed'});
  global.fetch = async () => ({ok:false,status:409,json:async()=>({code:'OTHER_CONFLICT'})});
  notified = false;
  assert.equal(await previewOnlineOrder(draft, () => { notified = true; }), null);
  assert.equal(notified,false);
  assert.deepEqual(await submitOnlineOrder(draft,'request'),{status:'unknown'});
});

test('public catalogue preserves separate profiles and versions on parent and variants, including configured empty sheets', async () => {
  const profiles = {men: [{name:'Neck',unit:'Inches',required:true}], ladies: []};
  const versions = {men:'a'.repeat(64), ladies:'b'.repeat(64)};
  const product = {id:1, slug:'cassock', sku:'C', product_type:'variable', status:'active', is_producible:true, measurement_profiles:profiles, measurement_profile_versions:versions, translations:[{language_code:'en',name:'Cassock'}]};
  const variant = {id:3, product_id:1, sku:'C-3', variant_name:'Small', is_active:true, prices:[]};
  global.fetch = async url => ({ok:true, json:async () => String(url).includes('/variants') ? {data:[variant]} : {data:[product],last_page:1}});
  clearCatalogMemo();
  const catalogue = await getCatalog();
  for (const slug of ['cassock','cassock--v3']) {
    const item = catalogue.find(p => p.slug === slug);
    assert.deepEqual(item.measurementProfiles, profiles);
    assert.deepEqual(item.measurementProfileVersions, versions);
  }
});

test('cart reload and quote preserve profile, version and independent measurement snapshots; legacy line remains unchanged', async () => {
  const map = new Map([[CART_GENERATION_KEY,'generation']]);
  const storage = {getItem:k => map.get(k) ?? null, setItem:(k,v) => map.set(k,v), removeItem:k => map.delete(k)};
  const items = [
    {key:'a',slug:'cassock',qty:1,measurements:{Neck:'15'},measurement_profile:'men',measurement_profile_version:'a'.repeat(64)},
    {key:'b',slug:'cassock',qty:1,measurements:{},measurement_profile:'ladies',measurement_profile_version:'b'.repeat(64)},
    {key:'old',slug:'cassock',qty:1,measurements:{Chest:'42'}},
  ];
  assert.equal(writeCartIfCurrent(storage,'generation',items), true);
  assert.deepEqual(readCart(storage,'generation'), items);
  const draft = buildOnlineOrder(items,{currency:'KES',countryCode:'KE',firstName:'A',lastName:'B',phone:'1',deliveryMethod:'pickup',paymentMethod:'mpesa',resolve:() => undefined});
  assert.equal(draft.items[1].requires_production,true);
  let sent;
  global.fetch = async (_url, options) => { sent = JSON.parse(options.body); return {ok:false}; };
  await previewOnlineOrder(draft);
  assert.equal(sent.items[0].measurement_profile,'men');
  assert.equal(sent.items[0].measurement_profile_version,'a'.repeat(64));
  assert.deepEqual(sent.items[0].measurements,{Neck:'15'});
  assert.equal(sent.items[1].measurement_profile,'ladies');
  assert.deepEqual(sent.items[1].measurements,{});
  assert.deepEqual(sent.items[2].measurements,{Chest:'42'});
  assert.equal('measurement_profile' in sent.items[2],false);
});
