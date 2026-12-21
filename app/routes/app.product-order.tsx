import { useState, useEffect } from "react";
import {
  useSearchParams,
  useNavigation,
  useLoaderData,
  useFetcher,
  type LoaderFunctionArgs,
  type ActionFunctionArgs,
} from "react-router";
import { authenticate } from "../shopify.server";
type Item = { id: string; title: string; image: string };
const namespace = "townwine";
const pages = [
  {
    id: "home",
    name: "메인",
    area: "메인 › 진행 중 공구",
    note: "재고가 있는 진행 중 공구만 표시됩니다.",
    path: "/",
  },
  {
    id: "deals",
    name: "진행 중인 공구",
    area: "진행 중인 공구 › 최신순",
    note: "진행 중인 공구 목록의 기본 순서를 설정합니다.",
    path: "/pages/deals-latest-20260529",
  },
  {
    id: "permanent",
    name: "상시판매 와인",
    area: "상시판매 와인 › 최신순",
    note: "‘상시판매’ 태그가 있는 상품만 표시됩니다.",
    path: "/pages/deals-latest-20260529?permanent=1",
  },
];

const valid = (ids: string[]) =>
  Array.isArray(ids) &&
  ids.length <= 200 &&
  new Set(ids).size === ids.length &&
  ids.every((id) => typeof id === "string" && /^\d{1,20}$/.test(id));
export async function loader({ request }: LoaderFunctionArgs) {
  const { admin } = await authenticate.admin(request);
  const page =
    pages.find((p) => p.id === new URL(request.url).searchParams.get("view")) ||
    pages[0];
  const result = await (
    await admin.graphql(
      `#graphql
 query TWOrderConfig($key:String!){shop{id selected:metafield(namespace:"townwine",key:$key){value compareDigest} metafield(namespace:"townwine",key:"listing_order_v1"){value compareDigest}}}`,
      { variables: { key: "listing_order_" + page.id } },
    )
  ).json();
  if (!result.data?.shop)
    throw new Response("정렬 설정을 읽지 못했습니다.", { status: 502 });
  const field = result.data.shop.selected ?? result.data.shop.metafield;
  const ids: string[] = field ? JSON.parse(field.value) : [];
  if (!valid(ids)) throw new Response("정렬 데이터 확인 필요", { status: 409 });
  const items: Item[] = [];
  if (ids.length) {
    const data = await (
      await admin.graphql(
        `#graphql
 query TWOrderProducts($ids:[ID!]!){nodes(ids:$ids){... on Product{id title featuredImage{url(transform:{maxWidth:100})}}}}`,
        { variables: { ids: ids.map((id) => "gid://shopify/Product/" + id) } },
      )
    ).json();
    if (!data.data?.nodes)
      throw new Response("상품을 불러오지 못했습니다.", { status: 502 });
    ids.forEach((id, i) => {
      const p = data.data.nodes[i] as any;
      items.push({
        id,
        title: p?.title || "삭제되었거나 조회할 수 없는 상품 #" + id,
        image: p?.featuredImage?.url || "",
      });
    });
  }
  return {
    page,
    items,
    digest: result.data.shop.selected?.compareDigest || "",
  };
}
export async function action({ request }: ActionFunctionArgs) {
  const { admin } = await authenticate.admin(request);
  if (request.method !== "POST") throw new Response(null, { status: 405 });
  try {
    const form = await request.formData(),
      ids = JSON.parse(String(form.get("ids")));
    const page = pages.find((p) => p.id === form.get("page"));
    if (!page) throw Error();
    const key = "listing_order_" + page.id;
    if (!valid(ids))
      return { ok: false, message: "중복 없이 200개까지 정렬할 수 있습니다." };
    const shop = (
      await (
        await admin.graphql(`#graphql
 query TWOrderShop{shop{id}}`)
      ).json()
    ).data?.shop;
    if (!shop) throw Error();
    const res = await (
      await admin.graphql(
        `#graphql
 mutation TWOrderSave($input:[MetafieldsSetInput!]!){metafieldsSet(metafields:$input){metafields{compareDigest} userErrors{code message}}}`,
        {
          variables: {
            input: [
              {
                ownerId: shop.id,
                namespace,
                key,
                type: "json",
                value: JSON.stringify(ids),
                compareDigest: String(form.get("digest") || "") || null,
              },
            ],
          },
        },
      )
    ).json();
    const saved = res.data?.metafieldsSet;
    if (!saved?.metafields?.length || saved.userErrors.length)
      return {
        ok: false,
        message:
          "저장 실패 · " +
          (saved?.userErrors?.[0]?.message ||
            "새로고침 후 다시 시도해 주세요."),
      };
    return {
      ok: true,
      message: "저장했습니다. 사이트에서 새로고침해 확인하세요.",
    };
  } catch {
    return {
      ok: false,
      message: "저장하지 못했습니다. 새로고침 후 다시 시도해 주세요.",
    };
  }
}
export default function ProductOrder() {
  const { page } = useLoaderData<typeof loader>();
  return <PageEditor key={page.id} />;
}
function PageEditor() {
  const [params, setParams] = useSearchParams();
  const navigation = useNavigation();
  const initial = useLoaderData<typeof loader>(),
    f = useFetcher<typeof action>();
  const [base, setBase] = useState(initial),
    [items, setItems] = useState(initial.items),
    [drag, setDrag] = useState(-1),
    [msg, say] = useState("");
  const page = initial.page;
  const busy = f.state !== "idle" || navigation.state !== "idle";
  useEffect(() => {
    if (!busy && f.data) {
      say(f.data.message);
      if (f.data.ok) {
        setBase(initial);
        setItems(initial.items);
      }
    }
  }, [busy, f.data, initial]);
  const ids = (a: Item[]) => JSON.stringify(a.map((x) => x.id));
  const dirty = ids(items) !== ids(base.items);
  function change(next: Item[]) {
    if (!busy) {
      setItems(next);
      say("");
    }
  }
  function move(i: number, j: number) {
    if (i < 0 || j < 0 || j >= items.length || i === j) return;
    const next = [...items];
    next.splice(j, 0, ...next.splice(i, 1));
    change(next);
  }
  async function add() {
    try {
      const picked = await (window as any).shopify.resourcePicker({
        type: "product",
        multiple: true,
        filter: {
          ...(page.id === "permanent" ? { query: "tag:상시판매" } : {}),
          variants: false,
          draft: false,
          archived: false,
        },
      });
      if (!picked?.length) return;
      const chosen: Item[] = picked.map((p: any) => ({
        id: p.id.split("/").pop(),
        title: p.title,
        image: p.images?.[0]?.originalSrc || "",
      }));
      const next = [
        ...chosen,
        ...items.filter((x) => !chosen.some((y) => y.id === x.id)),
      ];
      if (next.length > 200) return say("최대 200개까지 추가할 수 있습니다.");
      change(next);
    } catch {
      say("상품 검색창을 열지 못했습니다.");
    }
  }
  return (
    <main className="tw-rank">
      <style>{`.tw-rank{max-width:880px;margin:auto;padding:24px 14px;color:#292723;font:14px/1.55 system-ui}.tw-rank h1{font-size:23px;margin:0}.tw-rank p{margin:8px 0 18px;color:#60605c}.tw-rank section{border:1px solid #deded9;border-radius:14px;background:white;overflow:hidden}.tw-rank header,.tw-rank article,.tw-rank footer,.tw-rank aside{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.tw-rank header,.tw-rank article,.tw-rank footer{padding:14px}.tw-rank article{border-top:1px solid #ecece8;cursor:grab}.tw-rank article:hover{background:#f9f8f5}.tw-rank img{object-fit:contain;border-radius:6px}.tw-rank strong{flex:1;min-width:135px;overflow-wrap:anywhere}.tw-rank button{font:inherit;font-size:13px;cursor:pointer;background:white;border:1px solid #d5d5d3;border-radius:8px;padding:6px 11px}.tw-rank button:disabled{opacity:.42;cursor:default}.tw-rank button.primary{background:#272724;color:white}.tw-rank footer{border-top:1px solid #ddd;position:sticky;bottom:0;background:white}.tw-rank a{color:#38574c}.tw-rank aside{margin-top:16px;gap:18px}.tw-rank small{color:#666}`}</style>
      <h1>상품 순서 정렬</h1>
      <p>
        순서를 변경할 페이지를 선택하세요. 각 페이지의 순서는 따로 저장됩니다.
      </p>
      <nav
        aria-label="정렬할 페이지"
        style={{ display: "flex", gap: 6, flexWrap: "wrap" }}
      >
        {pages.map((p) => (
          <button
            key={p.id}
            aria-pressed={page.id === p.id}
            className={page.id === p.id ? "primary" : ""}
            disabled={busy}
            onClick={() => {
              if (page.id === p.id) return;
              if (dirty) {
                say("순서를 저장하거나 변경 취소 후 페이지를 이동하세요.");
                return;
              }
              const q = new URLSearchParams(params);
              q.set("view", p.id);
              setParams(q);
            }}
          >
            {p.name}
          </button>
        ))}
      </nav>
      <aside
        style={{
          justifyContent: "space-between",
          background: "#eef5f1",
          padding: "14px 16px",
          borderRadius: 12,
          marginBottom: 14,
        }}
      >
        <div>
          <small>현재 편집 중</small>
          <div style={{ fontWeight: 700, fontSize: 17 }}>{page.area}</div>
          {page.note}
        </div>
        <a
          target="_blank"
          rel="noreferrer"
          href={"https://town.wine" + page.path}
        >
          {page.name} 페이지 보기 ↗
        </a>
      </aside>
      <section>
        <header>
          <strong>상단 노출 상품 · {items.length}</strong>
          <button disabled={busy} onClick={add}>
            ＋ 상품 검색 및 추가
          </button>
        </header>
        {!items.length && (
          <div
            style={{
              padding: "36px 16px",
              textAlign: "center",
              background: "#fafaf8",
            }}
          >
            상단에 보여줄 상품을 검색해 추가하세요.
            <br />
            여러 상품을 한 번에 선택할 수 있습니다.
          </div>
        )}
        {items.map((x, i) => (
          <article
            key={x.id}
            draggable={!busy}
            onDragStart={(e) => {
              setDrag(i);
              e.dataTransfer.setData("text/plain", x.id);
            }}
            onDragEnd={() => setDrag(-1)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              move(drag, i);
              setDrag(-1);
            }}
          >
            <span>⠿　{i + 1}</span>
            {x.image && (
              <img
                draggable={false}
                src={x.image}
                alt=""
                width="38"
                height="50"
              />
            )}
            <strong>{x.title}</strong>
            <button disabled={busy || !i} onClick={() => move(i, 0)}>
              맨 위로
            </button>
            <button
              aria-label={x.title + " 위로"}
              disabled={busy || !i}
              onClick={() => move(i, i - 1)}
            >
              ↑
            </button>
            <button
              aria-label={x.title + " 아래로"}
              disabled={busy || i === items.length - 1}
              onClick={() => move(i, i + 1)}
            >
              ↓
            </button>
            <button
              disabled={busy}
              onClick={() => change(items.filter((y) => y.id !== x.id))}
            >
              고정 해제
            </button>
          </article>
        ))}
      </section>
      <footer>
        <strong role="status">
          {busy
            ? "저장 중…"
            : msg ||
              (dirty
                ? "저장 전 변경 사항이 있습니다."
                : "드래그하거나 화살표로 순서를 조정하세요.")}
        </strong>
        <button disabled={busy || !dirty} onClick={() => change(base.items)}>
          변경 취소
        </button>
        <button
          className="primary"
          disabled={busy || !dirty}
          onClick={() =>
            f.submit(
              { page: page.id, ids: ids(items), digest: base.digest },
              { method: "post" },
            )
          }
        >
          {page.name} 순서 저장
        </button>
      </footer>
      <p>
        고정 해제한 상품은 기존 정렬로 돌아갑니다. 상품 자체는 삭제되지
        않습니다. 판매량순은 그대로 유지됩니다.
      </p>
    </main>
  );
}
