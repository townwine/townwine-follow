import type { LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { normalizeInfluencerHandle as normalize } from "../services/follow.server";
import { prisma } from "../db.server";
const cache = new Map<
  string,
  { expires: number; counts: Record<string, number> }
>();
export async function loader({ request }: LoaderFunctionArgs) {
  const { admin, session } = await authenticate.public.appProxy(request);
  if (!admin || !session) return Response.json({}, { status: 401 });
  const shop = session.shop.trim().toLowerCase();
  const hit = cache.get(shop);
  if (hit && hit.expires > Date.now())
    return Response.json({ counts: hit.counts });
  const counts: Record<string, number> = Object.create(null);
  const groups = new Map<string, Set<string>[]>();
  const people = new Map<string, Set<string>>();
  let cursor: string | null = null;
  do {
    const res: any = await (
      await admin.graphql(
        `#graphql
 query HomeRankProfiles($after:String){metaobjects(type:"collector_profile",first:100,after:$after){pageInfo{hasNextPage endCursor}nodes{handle capabilities{publishable{status}} name:field(key:"display_name"){value} alias:field(key:"public_handle"){value}}}}`,
        { variables: { after: cursor } },
      )
    ).json();
    if (!res.data?.metaobjects || res.errors)
      return Response.json({}, { status: 502 });
    const group = res.data.metaobjects;
    for (const p of group.nodes) {
      if (p.capabilities?.publishable?.status !== "ACTIVE") continue;
      const ids = new Set<string>();
      people.set(p.handle, ids);
      for (const key of new Set<string>(
        [p.handle, p.alias?.value, p.name?.value]
          .filter(Boolean)
          .map(normalize),
      )) {
        if (key) groups.set(key, [...(groups.get(key) || []), ids]);
      }
    }
    cursor = group.pageInfo.hasNextPage ? group.pageInfo.endCursor : null;
  } while (cursor);
  const rows = await prisma.followSubscription.findMany({
    where: { shop },
    select: { influencerHandle: true, influencerName: true, customerId: true },
  });
  for (const row of rows) {
    for (const key of [row.influencerHandle, row.influencerName]) {
      if (key)
        for (const ids of groups.get(normalize(key)) || [])
          ids.add(row.customerId);
    }
  }
  for (const [h, ids] of people) counts[h] = ids.size;
  cache.set(shop, { expires: Date.now() + 60000, counts });
  return Response.json({ counts });
}
