import {useEffect,useRef,useState} from 'react';
import {useFetcher,type ActionFunctionArgs} from 'react-router';

type NoticeField = {value:string;compareDigest:string}|null;
type NoticeProduct = {id:string;title:string;policy_shipping:NoticeField;policy_refund:NoticeField};
const noticeKeys = ['policy_shipping','policy_refund'] as const;
export async function action({request}:ActionFunctionArgs){
  const {admin}=await authenticate.admin(request);
  const form=await request.formData();
  const id=String(form.get('id'));
  if(!/^gid:\/\/shopify\/Product\/\d+$/.test(id)) return {error:'상품을 다시 선택하세요.'};
  const saving=form.get('mode')==='save';
  try {
    if(saving){
      const fields=noticeKeys.filter(key=>form.has(key)).map(key=>({ownerId:id,namespace:'custom',key,type:'multi_line_text_field',value:String(form.get(key)),compareDigest:form.get(key+'Digest')||null}));
      if(!fields.length||fields.some(f=>!f.value.trim())) return {error:'안내 내용을 입력하세요. 전체 삭제는 상품의 메타필드에서 가능합니다.'};
      const res=await admin.graphql('mutation SaveNotices($fields:[MetafieldsSetInput!]!){metafieldsSet(metafields:$fields){userErrors{message} metafields{key value compareDigest}}}',{variables:{fields}});
      const result=(await res.json()).data?.metafieldsSet;
      if(!result||result.userErrors.length)return {error:result?.userErrors?.[0]?.message||'저장하지 못했습니다.'};
      return {saved:true,id,fields:result.metafields};
    }
    const res=await admin.graphql('query Notices($id:ID!){product(id:$id){id title policy_shipping:metafield(namespace:"custom",key:"policy_shipping"){value compareDigest} policy_refund:metafield(namespace:"custom",key:"policy_refund"){value compareDigest}}}',{variables:{id}});
    const product=(await res.json()).data?.product as NoticeProduct;
    return product?{product}:{error:'상품을 찾지 못했습니다.'};
  }catch{return {error:'요청 실패. 권한과 최신 상품 내용을 확인하세요.'}}
}
import {backfillQuoteSourceUrls} from "../services/quote-draft.server";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import {
  ensureCollectorMetaobjectDefinition,
  listCollectorProfiles,
} from "../services/collector-profiles.server";
import { ensureProductMetafieldDefinitions } from "../services/product-metafield-definitions.server";
import {
  getUpcomingDealAdminSnapshots,
  processDueOpenAlerts,
} from "../services/open-alert.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);

  try {
    const [result, collectorDefinitionResult, collectorProfiles, upcomingDeals, processedAlerts] =
      await Promise.all([
      ensureProductMetafieldDefinitions(admin).then(async result=>{await backfillQuoteSourceUrls(admin);return result;}),
      ensureCollectorMetaobjectDefinition(admin),
      listCollectorProfiles(admin),
      getUpcomingDealAdminSnapshots({
        admin,
        shop: session.shop,
        limit: 12,
      }),
      processDueOpenAlerts({
        admin,
        shop: session.shop,
      }),
    ]);

    return {
      metafieldsReady: true,
      collectorDefinitionReady: true,
      collectorDefinitionResult,
      collectorProfileCount: collectorProfiles.length,
      upcomingDeals,
      processedAlerts,
      ...result,
    };
  } catch (error) {
    console.error("[custom-data] failed to ensure product metafield definitions", {
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });

    return {
      metafieldsReady: false,
      collectorDefinitionReady: false,
      collectorDefinitionResult: {
        created: false,
        updated: false,
      },
      collectorProfileCount: 0,
      createdKeys: [],
      updatedKeys: [],
      totalDefinitions: 0,
      upcomingDeals: [],
      processedAlerts: {
        ok: false,
        processedProductCount: 0,
        sentCount: 0,
        cleanedCount: 0,
      },
    };
  }
};

export default function Index() {
  const data = useLoaderData<typeof loader>();

  return (
    <s-page heading="TownWine Follow">
      <NoticeEditor />
      <s-section heading="앱 연결 완료">
        <s-paragraph>
          개발 스토어와 앱 서버 연결은 정상입니다. 이 앱은 홈 인플루언서
          팔로우, App Proxy, 상품 업데이트 webhook 테스트용으로 사용됩니다.
        </s-paragraph>
      </s-section>
      <s-section heading="현재 준비된 기능">
        <s-unordered-list>
          <s-list-item>스토어프론트 App Proxy follow / unfollow / status</s-list-item>
          <s-list-item>상품 상세 커스텀 메타필드 자동 보장</s-list-item>
          <s-list-item>상품 예약 오픈 월/일/시/분 입력 및 실제 오픈 일시 자동 계산</s-list-item>
          <s-list-item>예정 공구 오픈 알림 신청 및 고객별 메일 발송</s-list-item>
          <s-list-item>팔로우 / 오픈 알림 메일 공통 템플릿 관리</s-list-item>
          <s-list-item>실고객 기반 컬렉터 메타오브젝트 등록 / 수정</s-list-item>
          <s-list-item>상품 update webhook 수신</s-list-item>
          <s-list-item>인플루언서 handle 기준 팔로워 매칭</s-list-item>
        </s-unordered-list>
      </s-section>
      <s-section heading="컬렉터 프로필">
        <s-paragraph>
          {data.collectorDefinitionReady
            ? `collector_profile 정의 연결 완료 · 등록된 컬렉터 ${data.collectorProfileCount}명`
            : "컬렉터 메타오브젝트 정의를 아직 확인하지 못했습니다."}
        </s-paragraph>
        <s-paragraph>
          앱 상단의 `Collectors` 탭에서 실제 가입 고객을 선택해 컬렉터
          프로필을 등록할 수 있습니다.
        </s-paragraph>
      </s-section>
      <s-section heading="상품 어드민 입력 필드">
        <s-paragraph>
          {data.metafieldsReady
            ? `상품 관리자에서 편집 가능한 메타필드 ${data.totalDefinitions}개를 확인했습니다.`
            : "메타필드 정의 보장 중 오류가 있어 재시도가 필요합니다."}
        </s-paragraph>
        {data.metafieldsReady ? (
          <s-paragraph>
            생성 {data.createdKeys.length}개, 업데이트 {data.updatedKeys.length}개
          </s-paragraph>
        ) : null}
      </s-section>
      <s-section heading="예정 공구 연동 현황">
        <s-paragraph>
          예약 오픈 상품 {data.upcomingDeals.length}개가 앱과 연동되어 있습니다.
        </s-paragraph>
        <s-paragraph>
          이번 로드에서 처리한 오픈 알림 메일 {data.processedAlerts.sentCount}건
        </s-paragraph>
        {data.upcomingDeals.length ? (
          <s-unordered-list>
            {data.upcomingDeals.map((deal) => (
              <s-list-item key={deal.productId}>
                {deal.title} · {deal.openAtKst} · 알림 {deal.subscriberCount}명
              </s-list-item>
            ))}
          </s-unordered-list>
        ) : (
          <s-paragraph>
            상품 메타필드에 공구 오픈 월/일/시/분을 입력한 상품이 아직 없습니다.
          </s-paragraph>
        )}
      </s-section>
      <s-section heading="다음 단계">
        <s-paragraph>
          예약 상품 오픈 시점에 맞춘 고객 알림까지 자동화하려면 별도 스케줄러나
          워커를 붙이는 것이 가장 안전합니다.
        </s-paragraph>
        <s-paragraph>
          메일 문구는 상단의 <code>Email templates</code> 탭에서 스토어별 공통 템플릿으로 수정할 수 있습니다.
        </s-paragraph>
      </s-section>
    </s-page>
  );
}

function NoticeEditor(){
 const api=useFetcher<typeof action>();
 const [p,setP]=useState<NoticeProduct>();
 const [draft,setDraft]=useState({policy_shipping:'',policy_refund:''});
 const [msg,say]=useState('');
 const [color,setColor]=useState('#a02c39');
 const [url,setUrl]=useState('');
 const refs=useRef<Record<string,HTMLTextAreaElement|null>>({});
 const busy=api.state!=='idle';
 const changed=noticeKeys.filter(k=>draft[k]!== (p?.[k]?.value||''));
 useEffect(()=>{
  const d=api.data;if(!d)return;
  if(d.error){say(d.error);return}
  if(d.product){const item=d.product;setP(item);setDraft({policy_shipping:item.policy_shipping?.value||'',policy_refund:item.policy_refund?.value||''});say('')}
  if(d.saved){setP(prev=>{if(!prev||prev.id!==d.id)return prev;const next={...prev};for(const f of d.fields)for(const k of noticeKeys)if(f.key===k)next[k]=f;return next});say('상품에 저장했습니다.')}
 },[api.data]);
 async function choose(){
  try{const picked=await (window as any).shopify.resourcePicker({type:'product',multiple:false,filter:{variants:false}});if(picked?.[0]){say('');setUrl('');api.submit({id:picked[0].id,mode:'load'},{method:'post'})}}catch{say('상품 선택기를 열 수 없습니다.')}
 }
 function save(){if(!p)return;const data=new FormData();data.set('id',p.id);data.set('mode','save');for(const k of changed){data.set(k,draft[k]);data.set(k+'Digest',p[k]?.compareDigest||'')}say('');api.submit(data,{method:'post'})}
 const button={background:'white',color:'#303030',border:'1px solid #bbb',borderRadius:8,padding:'7px 12px',cursor:'pointer'};
 return <s-section heading="안내사항 · 배송 / 환불">
 <button type="button" style={button} disabled={busy||!!changed.length} onClick={choose}>상품 선택</button> {p?.title}
 {p&&<fieldset disabled={busy} style={{border:0,padding:0,margin:'16px 0'}}>
 <p>한 줄에서 문구를 선택하고 서식 버튼을 누르세요. 링크는 주소를 입력한 후 적용하세요.</p>
 <div style={{display:'flex',gap:10,alignItems:'center',flexWrap:'wrap',marginTop:8}}><label>글자색 <input type="color" value={color} onChange={e=>setColor(e.target.value)}/></label><input type="url" aria-label="링크 주소" style={{...button,flex:1,cursor:'text'}} placeholder="https://town.wine" value={url} onChange={e=>setUrl(e.target.value)}/></div>
 {noticeKeys.map(k=>{
 function wrap(kind:string){const t=refs.current[k]!;const a=t.selectionStart,b=t.selectionEnd,s=t.value.slice(a,b);if(!s||s.includes('\n'))return say('한 줄에서 적용할 문구를 선택하세요.');let value='**'+s+'**';if(kind==='color')value='[color='+color+']'+s+'[/color]';if(kind==='link'){try{const u=new URL(url);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||s.includes(']'))throw Error();value='['+s+']('+u.href.replaceAll('(','%28').replaceAll(')','%29')+')'}catch{return say('웹 주소와 링크 문구를 확인하세요.')}}setDraft({...draft,[k]:t.value.slice(0,a)+value+t.value.slice(b)});say('');requestAnimationFrame(()=>{t.focus();t.setSelectionRange(a,a+value.length)})}
 return <div key={k} style={{marginTop:16}}><div style={{display:'flex',gap:6,alignItems:'center',flexWrap:'wrap'}}><strong>{k==='policy_shipping'?'배송':'환불'}</strong>
 {([['bold','굵게'],['color','색 적용'],['link','새 탭 링크 ↗']] as const).map(([id,label])=><button type="button" key={id} style={{...button,color:id==='color'?color:'#303030',fontWeight:id==='bold'?700:400}} onMouseDown={e=>e.preventDefault()} onClick={()=>wrap(id)}>{label}</button>)}</div>
 <textarea aria-label={k==='policy_shipping'?'배송':'환불'} ref={t=>{refs.current[k]=t}} rows={6} style={{...button,width:'100%',boxSizing:'border-box',marginTop:6,cursor:'text',font:'inherit',lineHeight:1.6}} value={draft[k]} onChange={e=>{setDraft({...draft,[k]:e.target.value});say('')}}/></div>})}
 <button type="button" style={{...button,background:'#282828',color:'white',opacity:changed.length?1:0.5}} disabled={!changed.length} onClick={save}>안내사항 저장</button> <button type="button" style={button} onClick={()=>{setDraft({policy_shipping:p.policy_shipping?.value||'',policy_refund:p.policy_refund?.value||''});say('')}}>되돌리기</button></fieldset>}
 <div role="status">{busy?'처리 중…':msg}</div></s-section>
}
