// Read-only release check: exercise the mapper against the same public Hub
// endpoint passed into the production container build.
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText, file);
const base = process.env.NEXT_PUBLIC_HUB_API;
if (!base) throw new Error('NEXT_PUBLIC_HUB_API is required for the live catalogue smoke check');
const {getCatalog} = require('../lib/catalog.ts');
const rows = value => Array.isArray(value) ? value : value && typeof value === 'object'
  ? Object.entries(value).filter(([key]) => /^(0|[1-9]\d*)$/.test(key)).map(([, row]) => row) : [];
const amount = value => {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value.trim()))) return undefined;
  const n=Number(value); return Number.isFinite(n) ? n : undefined;
};
const usable = row => {
  const regular=amount(row?.regular_price), effective=amount(row?.effective_price);
  return row?.currency_code==='KES' && regular !== undefined && regular > 0 && effective !== undefined && effective >= 0 && effective <= regular;
};
async function get(path) {
  const response=await fetch(`${base}${path}`,{headers:{Accept:'application/json'}});
  if (!response.ok) throw new Error(`Hub ${path} returned HTTP ${response.status}`);
  return response.json();
}
(async () => {
  const first=await get('/products?per_page=200');
  if (!Array.isArray(first.data) || !first.data.length) throw new Error('Hub catalogue returned no products');
  const pages=Number(first.last_page ?? 1);
  if (!Number.isInteger(pages) || pages < 1 || pages > 20) throw new Error('Unexpected catalogue pagination');
  const all=[...first.data];
  for(let page=2;page<=pages;page++) {
    const next=await get(`/products?per_page=200&page=${page}`);
    if(!Array.isArray(next.data)) throw new Error('Invalid Hub catalogue page');
    all.push(...next.data);
  }
  const parent=all.find(p=>p.product_type!=='variable' && rows(p.prices).some(r=>r?.product_variant_id===null && usable(r)));
  if(!parent) throw new Error('No priced simple product is available to verify the live catalogue mapping');
  const expectedParent=rows(parent.prices).find(r=>r?.product_variant_id===null && usable(r));
  let selected;
  for (const product of all.filter(p=>p.product_type==='variable')) {
    const response=await get(`/products/${product.id}/variants`);
    if(!Array.isArray(response.data)) throw new Error('Invalid Hub variant response');
    const variant=response.data.find(v=>v.is_active && rows(v.prices).some(usable));
    if(variant) {selected={product,variant,price:rows(variant.prices).find(usable)}; break;}
  }
  if(!selected) throw new Error('No active priced variant is available to verify the live catalogue mapping');
  const catalog=await getCatalog();
  const mappedParent=catalog.find(p=>p.slug===parent.slug);
  if(!mappedParent || mappedParent.prices?.KES!==amount(expectedParent.effective_price)) throw new Error('Mapped parent does not match the Hub effective KES price');
  const mappedVariant=catalog.find(p=>p.slug===`${selected.product.slug}--v${selected.variant.id}`);
  if(!mappedVariant || mappedVariant.prices?.KES!==amount(selected.price.effective_price)) throw new Error('Mapped variant does not match the Hub effective KES price');
  console.log(`Live parent and variant mapping passed for ${catalog.length} catalogue entries.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
