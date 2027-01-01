/* CommonJS test harness, with fictional gateway and catalogue responses. */
/* eslint-disable @typescript-eslint/no-require-imports */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

require.extensions['.ts'] = (module, file) => module._compile(
  ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022},
  }).outputText, file,
);

const calls = { catalogue: 0, providers: 0, transport: [] };
let central = async () => Response.json({reply: "The fictional kettle is available for enquiry.", handled_by: "ai"});
let prepareSession = async (sid) => `scoped-${sid}`;
const { publicProductContext } = require('../lib/neema.ts');
const load = Module._load;

// Route imports its normal dependencies. Replace only boundaries with fictional
// implementations, so these tests exercise POST and its actual provider decision.
Module._load = function(request, parent, isMain) {
  if (request === '@/lib/catalog') return {
    getCatalog: async () => { calls.catalogue++; return []; },
  };
  if (request === '@/lib/hub') return {};
  if (request === '@/lib/llm') return {
    chatChain: () => [{name: 'fictional-provider'}],
    providerChat: async (_cfg, _messages, _tools, final) => {
      calls.providers++;
      return {toolCalls: [], content: final ? JSON.stringify({message: 'Independent fallback'}) : 'Draft'};
    },
  };
  if (request === '@/lib/vid') return {getOrCreateVid: async () => 'fictional-visitor'};
  if (request === '@/lib/neemaHandoffServer') return {
    durableHandoffEnabled: () => true,
    webSession: (...args) => prepareSession(...args),
  };
  if (request.startsWith('@/')) {
    return load.call(this, path.resolve(__dirname, '..', request.slice(2)) + '.ts', parent, isMain);
  }
  return load.call(this, request, parent, isMain);
};
function loadRoute(url, key) {
  delete require.cache[require.resolve('../app/api/neema/route.ts')];
  if (url) process.env.NEEMA_AGENT_URL = url; else delete process.env.NEEMA_AGENT_URL;
  if (key) process.env.NEEMA_AGENT_KEY = key; else delete process.env.NEEMA_AGENT_KEY;
  return require('../app/api/neema/route.ts').POST;
}
const POST = loadRoute('https://fictional-neema.invalid/chat', 'fictional-key');
let seq = 0;
const routeCall = async (pageContext, handler = POST) => {
  const sid = 'fictional-' + ++seq;
  const req = new Request('https://storefront.invalid/api/neema', {
    method: 'POST', headers: {'content-type':'application/json'},
    body: JSON.stringify({sessionId:sid, messages:[{role:'user',content:'How much is this?'}], pageContext}),
  });
  const res = await handler(req);
  assert.equal(res.status, 200);
  return {sid, reply: await res.json()};
};
const reset = () => {
  calls.catalogue = calls.providers = 0;
  calls.transport = [];
  prepareSession = async (sid) => `scoped-${sid}`;
  central = async () => Response.json({reply: "The fictional kettle is available for enquiry.", handled_by: "ai"});
  global.fetch = async (url, options) => {
    calls.transport.push({url: String(url), body: JSON.parse(options.body), headers: options.headers});
    return central(url, options);
  };
};

test('public product identifiers are bounded and never include identity or cart fields', () => {
  assert.deepEqual(publicProductContext({
    productSlug:'silver-kettle', variantSku:'KTL-S', ref:'a1b2c3',
    visitor_id:'evil-id', external_id:'someone-else', items:[{sku:'NOT-ALLOWED'}],
  }), {product_slug:'silver-kettle',variant_sku:'KTL-S',ref:'A1B2C3'});
  assert.deepEqual(publicProductContext({productSlug:'../../secret',variantSku:'KTL-S',ref:'BHWEB-private'}), {});
  assert.deepEqual(publicProductContext({productSlug:'kettle',variantSku:'bad\nSKU'}), {product_slug:'kettle'});
  assert.deepEqual(publicProductContext(), {});
});

test('central request forwards public product context with the existing scoped session', async () => {
  reset();
  const {sid, reply} = await routeCall({productSlug:'silver-kettle',variantSku:'KTL-S',ref:'a1b2c3'});
  assert.deepEqual(calls.transport[0].body, {
    session_id:'scoped-'+sid, message:'How much is this?', visitor_id:'fictional-visitor',
    product_slug:'silver-kettle', variant_sku:'KTL-S', ref:'A1B2C3',
  });
  assert.equal(calls.transport.length, 1);
  assert.equal(calls.providers, 0);
  assert.match(reply.message, /fictional kettle/);
});

test('human-owned text and empty hold never launch models, catalogue cards or upsell', async () => {
  reset();
  central = async () => Response.json({handled_by:'human',reply:'Human reply from the team.',
    products:[{slug:'wrong'}], actions:[{type:'shop',label:'Buy something'}]});
  let {reply} = await routeCall({productSlug:'silver-kettle'});
  assert.equal(reply.message, 'Human reply from the team.');
  assert.equal(reply.display, 'human');
  assert.equal(reply.handoff.required, true);
  assert.deepEqual(reply.products, []);
  assert.deepEqual(reply.actions, []);
  central = async () => Response.json({handled_by:'human',reply:''});
  ({reply} = await routeCall({productSlug:'silver-kettle'}));
  assert.equal(reply.display, 'notice');
  assert.match(reply.message, /team is reviewing/);
  assert.equal(calls.transport.length, 2);
  assert.equal(calls.providers, 0);
  assert.equal(calls.catalogue, 0);
});

test('intentional AI silence is blank and has no extra provider or synthetic sales action', async () => {
  reset();
  central = async () => Response.json({handled_by:'ai',reply:'',products:[{slug:'irrelevant'}]});
  const {reply} = await routeCall({});
  assert.equal(reply.display, 'silent');
  assert.equal(reply.message, '');
  assert.deepEqual(reply.products, []);
  assert.deepEqual(reply.actions, []);
  assert.equal(calls.transport.length, 1);
  assert.equal(calls.providers, 0);
  assert.equal(calls.catalogue, 0);
});

test('ambiguous post-send outcomes hold safely without duplicate providers', async () => {
  for (const scenario of [
    async () => { throw new DOMException('Timeout', 'TimeoutError'); },
    async () => Response.json({}, {status:500}),
    async () => new Response('not JSON', {status:200}),
    async () => Response.json({handled_by:'ai'}),
    async () => Response.json({reply:''}),
  ]) {
    reset();
    central = scenario;
    const {reply} = await routeCall({productSlug:'silver-kettle'});
    assert.equal(reply.display, 'notice');
    assert.equal(reply.handoff.required, true);
    assert.equal(reply.actions[0].type, 'whatsapp');
    assert.deepEqual(reply.products, []);
    assert.equal(calls.transport.length, 1);
    assert.equal(calls.providers, 0);
    assert.equal(calls.catalogue, 0);
  }
});

test('central absent or session preparation failed before send can still use independent fallback', async () => {
  reset();
  const standalone = loadRoute(undefined, undefined);
  let {reply} = await routeCall({}, standalone);
  assert.equal(reply.message, 'Independent fallback');
  assert.equal(calls.transport.length, 0);
  assert.equal(calls.providers, 2);
  reset();
  prepareSession = async () => { throw new Error('fictional local session failure'); };
  ({reply} = await routeCall({}, POST));
  assert.equal(reply.message, 'Independent fallback');
  assert.equal(calls.transport.length, 0);
  assert.equal(calls.providers, 2);
});
