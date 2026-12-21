import type {LoaderFunctionArgs} from "react-router";
import {authenticate} from "../shopify.server";
import {getFollowersForInfluencerAliases} from "../services/follow.server";
import {listCollectorProfiles} from "../services/collector-profiles.server";
export async function loader({request}:LoaderFunctionArgs){
 const {admin,session}=await authenticate.public.appProxy(request);
 if(!admin||!session)return Response.json({},{status:401});
 const handles=new URL(request.url).searchParams.getAll("handle").slice(0,12);
 const profiles=await listCollectorProfiles(admin);
 const counts:Record<string,number>={};
 for(const p of profiles){
  if(p.status!=="ACTIVE"||!handles.includes(p.handle))continue;
  const aliases=[p.handle,p.fields.publicHandle,p.fields.displayName].filter(Boolean);
  counts[p.handle]=(await getFollowersForInfluencerAliases({shop:session.shop,aliases})).length;
 }
 return Response.json({counts},{headers:{"Cache-Control":"private, max-age=30"}});
}
