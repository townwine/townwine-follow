import test from 'node:test';
import assert from 'node:assert/strict';
import {getInventorySnapshots} from '../app/services/inventory.server.ts';
const title = "2026.12.11 EUROLIFE24(아이추워님 pick) - Domaine de la Pierre Gravee Vouvray 'Inspirations' 2023";
const id = 'gid://shopify/ProductVariant/68214756409634';
const product = {id:'gid://shopify/Product/15500493521186',handle:'2026-12-11-imfreezing-2',title};
const variant = {id,legacyResourceId:'68214756409634',inventoryPolicy:'DENY',inventoryQuantity:255,availableForSale:true,inventoryItem:{tracked:true},product};
async function snapshot(lines, target=variant) {
  const calls=[];
  const admin={graphql:async (query,options)=>{
    calls.push(query);
    if(query.includes('InventoryVariants'))return Response.json({data:{nodes:[target]}});
    assert.match(query,/currentQuantity\s+title\s+variantTitle/);
    const second=Boolean(options.variables.after);
    return Response.json({data:{orders:{nodes:[{lineItems:{nodes:second?lines.slice(1):lines.slice(0,1)}}],pageInfo:{hasNextPage:!second,endCursor:second?null:'page-2'}}}});
  }};
  const [result]=await getInventorySnapshots({admin,variantIds:[id]});
  assert.equal(calls.length,3);
  return result;
}
const line=(quantity,extra={})=>({title,variantTitle:null,currentQuantity:quantity,variant:null,...extra});
test('combines live and disconnected sales across pages without SKU dependence',async()=>{
 const result=await snapshot([line(2,{variant:{id}}),line(343)]);
 assert.equal(result.soldCount,345);
 assert.equal(result.remainingInventory,255);
 assert.equal(result.totalInventory,600);
 assert.equal(result.soldCountPending,false);
});
test('does not double count linked lines, refunded quantities, or other variants',async()=>{
 const result=await snapshot([line(2,{variant:{id}}),line(0),line(8,{variant:{id:'gid://shopify/ProductVariant/999'}}),line(10,{variantTitle:'Magnum'}),line(11,{title:title+' other'})]);
 assert.equal(result.soldCount,2);
});
test('default variant title is equivalent to absent title for verified single variant',async()=>{
 assert.equal((await snapshot([line(2,{variant:{id}}),line(343,{variantTitle:'Default Title'})])).soldCount,345);
});
test('renaming a product or handle preserves sales only for the original IDs', async () => {
  const lines = [line(35,{variant:{id},title:'new name'}),line(336)];
  for (const change of [{title:'new name'},{title:'새 상품명',handle:'new-url'}]) {
    assert.equal((await snapshot(lines,{...variant,product:{...product,...change}})).soldCount,371);
  }
  const other = 'gid://shopify/ProductVariant/999';
  assert.equal((await snapshot(lines,{...variant,product:{...product,id:'gid://shopify/Product/999'}})).soldCount,35);
  assert.equal((await snapshot(lines,{...variant,id:other})).soldCount,0);
});
test('shipping month label preserves historical sales and available stock', async () => {
  const target = {...variant, inventoryQuantity:229, product:{...product,title:title+' [1월 발송]'}};
  const result = await snapshot([line(35,{variant:{id}}),line(336)], target);
  assert.equal(result.soldCount,371);
  assert.equal(result.totalInventory,600);
});
