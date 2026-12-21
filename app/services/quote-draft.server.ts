import {groupBuySuppliers,groupBuyTitle,parseGroupSchedule,shippingPolicy,refundPolicy} from './group-buy-details';
import {ownedDemand,demandSubmissionKey} from './demand-survey.server';
import {findCollectorProfileByCustomerId} from './collector-profiles.server';
import {createHash} from 'node:crypto';
import {prisma} from '../db.server';
import {productUrl} from './demand-product.server';
import {registrationCountries} from './demand-quote';
import {parseRegistrationInput} from './quote-preview.server';
import {readQuoteToken} from './quote-draft-token.server';
import {syncQuoteSheet, type SheetPayload} from './quote-sheet.server';
import {notifyQuoteRequestRegistered} from './quote-request-email.server';
import {publishQuoteToOnlineStore} from './quote-publication.server';
export type DraftAdmin={graphql:(query:string,options?:{variables?:Record<string,unknown>})=>Promise<Response>};
async function query(admin:DraftAdmin,q:string,variables:Record<string,unknown>={}){
 const r=await admin.graphql(q,{variables});const j=await r.json();if(!r.ok||j.errors?.length)throw new Error(j.errors?.map((e:{message:string})=>e.message).join(', ')||'Shopify 연결에 실패했습니다.');
 for(const v of Object.values(j.data||{}) as Array<{userErrors?:Array<{message:string}>}>)if(v?.userErrors?.length)throw new Error(v.userErrors.map(e=>e.message).join(', '));return j.data;
}
export function imageFileType(bytes:Uint8Array){
 const b=Buffer.from(bytes);if(b.length>10*1024*1024)throw new Error('이미지는 10MB 이하로 등록해 주세요.');
 if(b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return {mime:'image/png',ext:'png'};
 if(b[0]===255&&b[1]===216&&b[2]===255)return {mime:'image/jpeg',ext:'jpg'};
 if(b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP')return {mime:'image/webp',ext:'webp'};
 throw new Error('JPG·PNG·WEBP 이미지 파일을 선택해 주세요.');
}
async function uploadImage(admin:DraftAdmin,bytes:Uint8Array){
 const t=imageFileType(bytes);const d=await query(admin,'mutation($input:[StagedUploadInput!]!){stagedUploadsCreate(input:$input){stagedTargets{url resourceUrl parameters{name value}} userErrors{message}}}',{input:[{resource:'IMAGE',filename:'townwine-quote.'+t.ext,mimeType:t.mime,httpMethod:'POST',fileSize:String(bytes.length)}]});
 const target=d.stagedUploadsCreate.stagedTargets?.[0];if(!target||new URL(target.url).protocol!=='https:')throw new Error('이미지 업로드 주소를 받지 못했습니다.');
 const body=new FormData();for(const p of target.parameters)body.append(p.name,p.value);body.append('file',new Blob([Buffer.from(bytes)],{type:t.mime}),'townwine-quote.'+t.ext);
 const res=await fetch(target.url,{method:'POST',body,signal:AbortSignal.timeout(25000),redirect:'error'});if(!res.ok)throw new Error('이미지 업로드에 실패했습니다. 다시 시도해 주세요.');return target.resourceUrl as string;
}
const escape=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
function registrationSettings(form:FormData,date:string,customerNote:string){
 const linkType=String(form.get('linkType')||'').trim();
 const time=String(form.get('openTime')||'').trim();
 const limit=String(form.get('maxPerPerson')||'').trim();
 if(linkType&&!['오픈링크','비공개링크','개인링크'].includes(linkType))throw Error('링크 방식을 확인해 주세요.');
 if(limit&&(!/^[1-9][0-9]*$/.test(limit)||!Number.isSafeInteger(Number(limit))))throw Error('1인 최대 구매 수량은 1병 이상의 정수로 입력해 주세요.');
 const openAtKst=time?date+'T'+time+':00+09:00':'';
 const fields:{namespace:string,key:string,type:string,value:string}[]=[];
 function numberField(key:string,value:string){
  fields.push({namespace:'custom',key,type:'number_integer',value:String(Number(value))});
 }
 if(time){
  const today=new Date(Date.now()+9*3600000).toISOString().slice(0,10);
  // Shopify derives the year from the next occurrence of this month/day.
  const year=Number(today.slice(0,4))+Number(date.slice(5)<today.slice(5));
  if(!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(time)||Date.parse(openAtKst)<=Date.now()||Number(date.slice(0,4))!==year)
   throw Error('예약 시간은 한국시간 기준 현재 이후, 1년 이내로 지정해 주세요.');
  numberField('deal_open_month',date.slice(5,7));
  numberField('deal_open_day',date.slice(8));
  numberField('deal_open_hour',time.slice(0,2));
  numberField('deal_open_minute',time.slice(3));
  fields.push({namespace:'custom',key:'deal_open_at_kst',type:'single_line_text_field',value:openAtKst});
 }
 if(limit)numberField('max_per_person',limit);
 const note=linkType||time||limit?[
  '링크 방식: '+(linkType||'미지정'),
  '오픈 예약 (한국시간): '+date+' '+(time||'시간 미지정'),
  '1인 최대 구매 수량: '+(limit?limit+'병':'기본 설정'),
  customerNote?'추가 요청: '+customerNote:''
 ].filter(Boolean).join('\n'):customerNote;
 if(note)fields.push({namespace:'custom',key:'registration_memo',type:'multi_line_text_field',value:note});
 return {fields,note,linkType,openAtKst,maxPerPerson:limit?Number(limit):null};
}

export async function registerQuoteDraft(admin:DraftAdmin,shop:string,customerId:string,form:FormData){
 if(!/^\d+$/.test(customerId))throw new Error('로그인이 필요합니다.');
 const demandId=String(form.get('demandId')||'');
 if(demandId){const survey=await ownedDemand(shop,customerId,demandId);if(survey.productId)return {requestId:demandId.slice(0,12),productId:survey.productId,status:'DRAFT',duplicate:true,sheetStatus:'PENDING'};}
 const key=demandId?demandSubmissionKey(shop,demandId):String(form.get('submissionKey')||'');if(!/^[a-z0-9-]{20,80}$/i.test(key))throw new Error('페이지를 다시 열어 주세요.');
 const input=parseRegistrationInput(form);const signed=readQuoteToken(String(form.get('quoteToken')||''),shop,customerId,input,process.env.SHOPIFY_API_SECRET||'');
 if(form.get('confirmed')!=='on')throw new Error('상품 정보와 예상 판매가를 확인해 주세요.');
 const title=String(form.get('title')||'').trim(),customerNote=String(form.get('shippingNote')||'').trim();
 if(!title||title.length>240||customerNote.length>1000)throw new Error('와인명과 운영자에게 전할 내용을 확인해 주세요.');
 const schedule=parseGroupSchedule(String(form.get('openDate')||''),String(form.get('purchaseAt')||''));
 const {fields:settingsFields,note,linkType,openAtKst,maxPerPerson}=registrationSettings(form,schedule.openDate,customerNote);
 const source=String(form.get('url')||'').trim();let sourceUrl='';try{if(source)sourceUrl=productUrl(source).href;}catch{/* Manual quotes do not require a source URL. */}
 const file=form.get('imageFile');const bytes=file instanceof File&&file.size?new Uint8Array(await file.arrayBuffer()):null;
 if(bytes)imageFileType(bytes);
 let imageUrl=String(form.get('imageUrl')||'').trim();if(imageUrl)imageUrl=productUrl(imageUrl).href;
 if(!bytes&&!imageUrl)throw new Error('공구 썸네일로 사용할 라벨 확대 이미지를 등록해 주세요.');
 const items=[{title:String(form.get('itemTitle')||title).trim(),sourceUrl,input,quote:signed.quote,bytes,imageUrl}];
 const extras=JSON.parse(String(form.get('additionalItems')||'[]'));
 if(!Array.isArray(extras)||extras.length>9)throw new Error('한 공구에 최대 10개 상품을 등록할 수 있습니다.');
 for(let index=0;index<extras.length;index++){
  const item=extras[index], fields=new FormData();
  if(!item||typeof item!=='object')throw new Error('상품 정보를 확인해 주세요.');
  for(const [name,value] of Object.entries(item))if(typeof value==='string')fields.set(name,value);
  const itemInput=parseRegistrationInput(fields),token=readQuoteToken(String(item.quoteToken||''),shop,customerId,itemInput,process.env.SHOPIFY_API_SECRET||'');
  const itemTitle=String(item.title||'').trim();if(!itemTitle||itemTitle.length>200)throw new Error('상품명은 200자 이내로 입력해 주세요.');
  const itemSource=productUrl(String(item.url||'')).href;
  const upload=form.get('itemImage'+index),itemBytes=upload instanceof File&&upload.size?new Uint8Array(await upload.arrayBuffer()):null;
  if(itemBytes)imageFileType(itemBytes);
  const itemImage=item.imageUrl?productUrl(String(item.imageUrl)).href:'';
  if(!itemBytes&&!itemImage)throw new Error('각 상품의 썸네일을 등록해 주세요.');
  items.push({title:itemTitle,sourceUrl:itemSource,input:itemInput,quote:token.quote,bytes:itemBytes,imageUrl:itemImage});
 }
 if(!items[0].title||items[0].title.length>200)throw new Error('상품명은 200자 이내로 입력해 주세요.');
 const itemSnapshot=items.map(({bytes,...item})=>({...item,imageHash:bytes?createHash('sha256').update(bytes).digest('hex'):item.imageUrl}));
 const imageHash=bytes?createHash('sha256').update(bytes).digest('hex'):imageUrl;
 const payloadHash=createHash('sha256').update(JSON.stringify({title,note,schedule,sourceUrl,input,imageHash,...(extras.length?{items:itemSnapshot}:{})})).digest('hex');
 const id=createHash('sha256').update(shop+':'+customerId+':'+key).digest('hex');const handle='townwine-request-'+id.slice(0,32);
 let row=await prisma.quoteDraftRequest.findUnique({where:{id}});
 if(row&&row.payloadHash!==payloadHash)throw new Error('앞선 등록 요청과 내용이 다릅니다. 새 요청으로 다시 등록해 주세요.');
 if(!row){try{row=await prisma.quoteDraftRequest.create({data:{id,shop,customerId,payloadHash,handle,quoteJson:JSON.stringify({...signed.quote,...(extras.length?{items:itemSnapshot}:{})})}});}catch{row=await prisma.quoteDraftRequest.findUnique({where:{id}});if(!row)throw new Error('등록 요청 저장에 실패했습니다.');}}
 if(row.payloadHash!==payloadHash)throw new Error('동일한 요청으로 다시 시도해 주세요.');
 if(row.productId){if(demandId)await prisma.demandSurvey.update({where:{id:demandId},data:{productId:row.productId,status:'CONVERTED'}});try{await notifyQuoteRequestRegistered(id);}catch{console.error('[quote-request-email] notification pending',{requestId:id});}return {requestId:id.slice(0,12),productId:row.productId,status:'DRAFT',duplicate:true,sheetStatus:await syncQuoteSheet(id)};}
 const claim=await prisma.quoteDraftRequest.updateMany({where:{id,OR:[{status:{in:['PENDING','RETRY']}},{status:'PROCESSING',updatedAt:{lt:new Date(Date.now()-300000)}}]},data:{status:'PROCESSING',error:null}});
 if(!claim.count)throw new Error('초안 등록 처리 중입니다. 잠시 후 다시 확인해 주세요.');
 try{
  const collector=await findCollectorProfileByCustomerId(admin,customerId);if(!collector)throw new Error('마이페이지에서 컬렉터 프로필을 등록한 후 승인 요청을 보내주세요.');
  const customerData=await query(admin,'query($id:ID!){customer(id:$id){email}}',{id:'gid://shopify/Customer/'+customerId});
  const sheetPayload:SheetPayload={requestId:id,country:input.country,customerId,email:customerData.customer?.email||collector.fields.customerEmail,nickname:collector.fields.displayName,shippingNote:note,title:items[0].title,sourceUrl,createdAt:row.createdAt.toISOString(),input,quote:JSON.parse(row.quoteJson)};
  if(extras.length)sheetPayload.items=items.map((item,index)=>({...sheetPayload,requestId:createHash('sha256').update(id+':item:'+index).digest('hex'),title:item.title,sourceUrl:item.sourceUrl,country:item.input.country,input:item.input,quote:item.quote}));
  await prisma.quoteDraftRequest.update({where:{id},data:{sheetPayload:JSON.stringify(sheetPayload)}});
  const found=await query(admin,'query($handle:String!){productByHandle(handle:$handle){id status} shop{currencyCode}}',{handle});
  let product=found.productByHandle;
  if(!product){
   const quote=JSON.parse(row.quoteJson);const price=found.shop.currencyCode==='HKD'?quote.unitHkd:found.shop.currencyCode==='KRW'?quote.unitKrw:null;
   if(!price||!Number.isFinite(price))throw new Error('스토어 결제 통화를 확인해 주세요.');
   const procurementRegistration={title,sourceUrl,quantity:input.bottles,unitPrice:Number(price).toFixed(2),currency:found.shop.currencyCode};
   await prisma.quoteDraftRequest.update({where:{id},data:{procurementRegistration:JSON.stringify(procurementRegistration)}});
   const itemPrices=items.map(item=>{const amount=found.shop.currencyCode==='HKD'?item.quote.unitHkd:item.quote.unitKrw;if(!Number.isFinite(amount)||amount<=0)throw new Error('상품 판매가를 확인해 주세요.');return Number(amount).toFixed(2);});
   if(extras.length){const registrations=items.map((item,index)=>({title:item.title,sourceUrl:item.sourceUrl,quantity:item.input.bottles,unitPrice:itemPrices[index],currency:found.shop.currencyCode}));await prisma.quoteDraftRequest.update({where:{id},data:{procurementRegistration:JSON.stringify({...procurementRegistration,quantity:registrations.reduce((n,x)=>n+x.quantity,0),items:registrations})}});}
   for(const item of items)if(item.bytes)item.imageUrl=await uploadImage(admin,item.bytes);
   imageUrl=items[0].imageUrl;
   const collectorFields=quoteCollectorFields(collector);
   // This store currently has one active inventory location. Other stores must configure theirs explicitly.
   const locationId=process.env.QUOTE_INVENTORY_LOCATION_ID || (shop==='c106e6.myshopify.com'?'gid://shopify/Location/82876596514':'');
   if(!/^gid:\/\/shopify\/Location\/\d+$/.test(locationId))throw new Error('공구 재고 위치가 설정되지 않았습니다. 운영자에게 문의해 주세요.');
   const country=registrationCountries[input.country];
   const countries=[...new Set(items.map(item=>item.input.country))];
   const displayTitle=groupBuyTitle(items[0].title,collector.fields.displayName,schedule.openDate,items.length>1);
   if(displayTitle.length>255)throw Error('날짜와 컬렉터명을 포함한 제목은 255자 이내로 입력해 주세요.');
   const metadata={baseTitle:title,...schedule,linkType,openAtKst,maxPerPerson,customerId,collectorName:collector.fields.displayName,collectorHandle:collector.handle,country:input.country,sourceUrl,quantity:input.bottles,shippingNote:note,quote,requestId:id,...(extras.length?{items:itemSnapshot}: {})};
   const usedOptionNames=new Set<string>();
   const optionNames=items.map(item=>{const base=extras.length?item.title:'Default Title';let name=base,suffix=2;while(usedOptionNames.has(name))name=base+' (동일 상품 '+(suffix++)+')';usedOptionNames.add(name);return name;});
   const data=await query(admin,'mutation($input:ProductSetInput!){productSet(input:$input,synchronous:true){product{id status handle} userErrors{message}}}',{input:{
    title:displayTitle,handle,status:'DRAFT',productType:'Wine',vendor:countries.map(c=>groupBuySuppliers[c]).join(' / '),tags:['공구등록요청','승인대기',country,'customer-'+customerId],
    descriptionHtml:'<h2>'+escape(title)+'</h2>'+items.map(item=>'<h3>'+escape(item.title)+'</h3><p>750ml · 모집 수량 '+item.input.bottles+'병 · 배송센터: '+escape(registrationCountries[item.input.country])+'</p>').join(''),
    productOptions:[{name:extras.length?'상품':'Title',values:items.map((item,index)=>({name:optionNames[index]}))}],variants:items.map((item,index)=>({optionValues:[{optionName:extras.length?'상품':'Title',name:optionNames[index]}],price:itemPrices[index],inventoryPolicy:'DENY',inventoryItem:{tracked:true},inventoryQuantities:[{locationId,name:'available',quantity:item.input.bottles}],...(item.imageUrl?{file:{originalSource:item.imageUrl,contentType:'IMAGE',alt:item.title}}:{})})),
    metafields:[...collectorFields,...settingsFields,{namespace:'custom',key:'policy_shipping',type:'multi_line_text_field',value:shippingPolicy(countries)},{namespace:'custom',key:'policy_refund',type:'multi_line_text_field',value:refundPolicy(schedule.purchaseAtKst)},{namespace:'townwine',key:'registration_request',type:'json',value:JSON.stringify(metadata)},...(sourceUrl?[{namespace:'custom',key:'quote_source_url',type:'url',value:sourceUrl}]:[])],
    files:Array.from(new Map(items.filter(item=>item.imageUrl).map(item=>[item.imageUrl,{originalSource:item.imageUrl,contentType:'IMAGE',alt:item.title}])).values())
   }});product=data.productSet.product;
   if(!product?.id)throw new Error('초안 상품 생성 결과를 확인하지 못했습니다. 다시 시도해 주세요.');
   if(product.status!=='DRAFT')throw new Error('초안 상태를 확인하지 못했습니다. 운영자에게 문의해 주세요.');
  }
  await publishQuoteToOnlineStore(admin,product.id);
  await prisma.$transaction(async tx=>{
   await tx.quoteDraftRequest.update({where:{id},data:{status:'CREATED',productId:product.id}});
   if(demandId)await tx.demandSurvey.update({where:{id:demandId},data:{productId:product.id,status:'CONVERTED'}});
  });
  try{await notifyQuoteRequestRegistered(id);}catch{console.error('[quote-request-email] notification pending',{requestId:id});}
  return {requestId:id.slice(0,12),productId:product.id,status:product.status,duplicate:false,sheetStatus:await syncQuoteSheet(id)};
 }catch(e){await prisma.quoteDraftRequest.update({where:{id},data:{status:'RETRY',error:e instanceof Error?e.message:'등록 실패'}});throw e;}
}

export async function backfillQuoteSourceUrls(admin:DraftAdmin){
 let after:string|null=null;
 do{
  const data=await query(admin,'query($after:String){products(first:50,after:$after,query:"tag:공구등록요청"){nodes{id owner:metafield(namespace:"custom",key:"influencer_handle"){value} requester:metafield(namespace:"custom",key:"quote_requester_name"){value} source:metafield(namespace:"custom",key:"quote_source_url"){value} request:metafield(namespace:"townwine",key:"registration_request"){value}} pageInfo{hasNextPage endCursor}}}',{after});
  for(const product of data.products.nodes){
   if(!product.request?.value)continue;
   const savedRequest=JSON.parse(product.request.value);
   if(savedRequest.customerId){const collector=await findCollectorProfileByCustomerId(admin,savedRequest.customerId);if(collector){const fields=quoteCollectorFields(collector).filter(f=>!product.owner?.value||product.owner.value===collector.handle||f.key==='quote_requester_name');await query(admin,'mutation($metafields:[MetafieldsSetInput!]!){metafieldsSet(metafields:$metafields){userErrors{message}}}',{metafields:fields.map(f=>({...f,ownerId:product.id}))});}}
   if(product.source?.value)continue;
   let source='';try{const saved=JSON.parse(product.request.value);if(saved.sourceUrl)source=productUrl(saved.sourceUrl).href;}catch{continue;}
   if(source)await query(admin,'mutation($metafields:[MetafieldsSetInput!]!){metafieldsSet(metafields:$metafields){metafields{id} userErrors{message}}}',{metafields:[{ownerId:product.id,namespace:'custom',key:'quote_source_url',type:'url',value:source}]});
  }
  after=data.products.pageInfo.hasNextPage?data.products.pageInfo.endCursor:null;
 }while(after);
}

function quoteCollectorFields(collector:NonNullable<Awaited<ReturnType<typeof findCollectorProfileByCustomerId>>>){
 return Object.entries({quote_requester_name:collector.fields.displayName,collector_tag:collector.fields.displayName,influencer_handle:collector.handle,host_handle:collector.fields.publicHandle||collector.handle,host_name:collector.fields.displayName}).map(([key,value])=>({namespace:'custom',key,type:'single_line_text_field',value}));
}
