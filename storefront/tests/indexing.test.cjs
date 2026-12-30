/* eslint-disable @typescript-eslint/no-require-imports -- Node CommonJS test loader for TypeScript. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText, file);
process.env.NEXT_PUBLIC_HUB_API = 'https://example.invalid/api/v1';
const {clearCatalogMemo, getCatalog, getIndexableCatalog, getPublicProductBySlug} = require('../lib/catalog.ts');
const {resolveLegacySlug} = require('../lib/slug-redirects.ts');
const variable = {id: 1, slug: 'example-variable', sku: 'VAR', product_type: 'variable', status: 'active', translations: [{language_code:'en',name:'Example variable'}]};
const simple = {...variable, id: 2, slug: 'example-simple', product_type: 'simple'};
const response = data => ({ok: true, json: async () => data});

test('published variable with no active options has an enquiry page but is absent from sellable catalog', async () => {
  global.fetch = async url => response(String(url).includes('/variants') ? {data: []} : {data:[variable,simple], last_page:1});
  clearCatalogMemo();
  assert.equal((await getCatalog()).some(p => p.slug === variable.slug), false);
  const publicProduct = await getPublicProductBySlug(variable.slug);
  assert.equal(publicProduct.enquiryOnly, true);
  assert.deepEqual(publicProduct.prices, {});
  assert.equal((await getIndexableCatalog()).some(p => p.slug === variable.slug), true);
  assert.equal(await getPublicProductBySlug('unpublished-slug'), null);
});

test('incomplete Hub pages cannot produce an authoritative sitemap or false 404', async () => {
  global.fetch = async url => String(url).includes('&page=2') ? {ok: false} : response({data:[simple],last_page:2});
  clearCatalogMemo();
  assert.equal((await getCatalog()).some(p => p.slug === simple.slug), true);
  await assert.rejects(getIndexableCatalog(), /pages unavailable/);
  await assert.rejects(getPublicProductBySlug('missing'), /pages unavailable/);
});

test('failed variant request is not evidence of zero active variants', async () => {
  global.fetch = async url => String(url).includes('/variants') ? {ok: false} : response({data:[variable,simple],last_page:1});
  clearCatalogMemo();
  assert.equal((await getCatalog()).some(p => p.slug === variable.slug), false);
  await assert.rejects(getIndexableCatalog(), /variants unavailable/);
  await assert.rejects(getPublicProductBySlug(variable.slug), /variants unavailable/);
});

test('legacy mapping resolves only to a verified live product, preserves restored slugs and follows old variants', () => {
  const live = new Set(['holy-communion-bread-1000pcs','pectoral-cross-1','anointing-horn','cincture-rope','the-carry-along-bible']);
  const exists = slug => live.has(slug);
  assert.equal(resolveLegacySlug('1000-pieces-of-bread',exists),'holy-communion-bread-1000pcs');
  assert.equal(resolveLegacySlug('pectoral-cross-gold',exists),'pectoral-cross-1');
  assert.equal(resolveLegacySlug('horn-ixoynzqg8',exists),'anointing-horn');
  assert.equal(resolveLegacySlug('cincture-rope-537ou8q5z--v17',exists),'cincture-rope');
  assert.equal(resolveLegacySlug('the-carry-along-bible-9co393v3r--v78',exists),'the-carry-along-bible');
  assert.equal(resolveLegacySlug('random-unrelated-article',exists),null);
  live.add('pectoral-cross-gold');
  assert.equal(resolveLegacySlug('pectoral-cross-gold',exists),null);
});
