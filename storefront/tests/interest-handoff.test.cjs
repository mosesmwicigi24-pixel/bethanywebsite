/* CommonJS matches the storefront’s existing Node test harness. */
/* eslint-disable @typescript-eslint/no-require-imports */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

require.extensions['.ts'] = (module, file) => module._compile(
  ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022},
  }).outputText,
  file,
);

process.env.NEXT_PUBLIC_HUB_API = 'https://example.invalid/api/v1';
const { saveInterestForHandoff, whatsappCartHref } = require('../lib/interest.ts');
const { upsertInterestCart } = require('../lib/hub.ts');
const { SITE } = require('../lib/site.ts');
const { NEEMA_HANDOFF_WHATSAPP, websiteHandoffHref } = require('../lib/neemaHandoffMessage.ts');
const token = 'BH-LABTEST1';
const items = [{slug:'test-item', quantity:2}];

test('only the official WhatsApp destination receives a verified cart reference', () => {
  const href = whatsappCartHref(SITE.whatsapp + '?text=I+need+a+quote%3F', token);
  assert.equal(new URL(href).searchParams.get('text'), 'I need a quote? Cart BH-LABTEST1.');
  assert.equal(whatsappCartHref('https://example.invalid/redirect', token), null);
  assert.equal(whatsappCartHref('https://wa.me/11111111111', token), null);
  assert.equal(whatsappCartHref(SITE.whatsapp, 'not-a-cart'), null);
});

test('storefront requires the exact live cart acknowledgement before sharing', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.deepEqual(JSON.parse(options.body), {token,items});
    return Response.json({ok:true,resumable:true,token});
  });
  assert.equal(await saveInterestForHandoff({token,items}), token);
  for (const ack of [
    {ok:false,resumable:true,token},
    {ok:true,resumable:false,token},
    {ok:true,resumable:true,token:'BH-DIFFER01'},
    {},
  ]) {
    request.mock.mockImplementation(async () => Response.json(ack));
    assert.equal(await saveInterestForHandoff({token,items}), null);
  }
  request.mock.mockImplementation(async () => { throw new Error('Hub unavailable'); });
  assert.equal(await saveInterestForHandoff({token,items}), null);
});

test('Hub write response must identify the exact cart and give its status', async (t) => {
  const cart = {token,status:'active_cart'};
  const payload = {token,items,channel:'web'};
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({interest_cart:cart}));
  assert.deepEqual(await upsertInterestCart(payload), cart);
  request.mock.mockImplementation(async () => Response.json({interest_cart:{...cart,token:'BH-DIFFER01'}}));
  assert.equal(await upsertInterestCart(payload), null);
  request.mock.mockImplementation(async () => Response.json({interest_cart:{token}}));
  assert.equal(await upsertInterestCart(payload), null);
  request.mock.mockImplementation(async () => Response.json(null,{status:503}));
  assert.equal(await upsertInterestCart(payload), null);
});

test('website handoff goes to Neema with one code and no cart or internal reference', () => {
  const short = 'EQ-K4M7-R9DX-2Q6H';
  const url = new URL(websiteHandoffHref(short));
  assert.equal(NEEMA_HANDOFF_WHATSAPP, 'https://wa.me/254785490805');
  assert.equal(url.origin + url.pathname, NEEMA_HANDOFF_WHATSAPP);
  const [greeting, code, ...rest] = url.searchParams.get('text').split('\n');
  assert.match(greeting, /continue my website enquiry/);
  assert.equal(code, short);
  assert.deepEqual(rest, []);
  assert.equal(websiteHandoffHref('EQ-K4M7-R9DX-2Q6'), null);
  assert.equal(websiteHandoffHref('EQ-K4M7-R9DX-2Q6H\nextra'), null);
  assert.equal(websiteHandoffHref(short + '\n'), null);
  assert.equal(websiteHandoffHref('ENQ-0123456789ABCDEF'), null);
});

test('staggered rollout accepts a legacy proof and routes it to the same line', () => {
  const legacy = 'BHWEB-' + 'a'.repeat(32) + '.' + 'b'.repeat(64);
  const url = new URL(websiteHandoffHref(legacy));
  assert.equal(url.pathname, '/254785490805');
  assert.equal(url.searchParams.get('text').split('\n').at(-1), legacy);
});
