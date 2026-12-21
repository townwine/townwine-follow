import { useState, useEffect } from "react";
import {
  useLoaderData,
  useFetcher,
  type LoaderFunctionArgs,
  type ActionFunctionArgs,
} from "react-router";
import { authenticate } from "../shopify.server";
type Profile = { handle: string; name: string; alias: string };
type Config = { enabled: boolean; auto: boolean; handles: string[] };
async function profiles(
  admin: Awaited<ReturnType<typeof authenticate.admin>>["admin"],
) {
  const list: Profile[] = [];
  let cursor: string | null = null;
  do {
    const res: any = await (
      await admin.graphql(
        `#graphql
 query RecommendProfiles($after:String){metaobjects(type:"collector_profile",first:100,after:$after){pageInfo{hasNextPage endCursor}nodes{handle capabilities{publishable{status}} name:field(key:"display_name"){value} alias:field(key:"public_handle"){value} fallback:field(key:"customer_name"){value}}}}`,
        { variables: { after: cursor } },
      )
    ).json();
    const group = res.data?.metaobjects;
    if (!group || res.errors) throw Error();
    for (const p of group.nodes)
      if (p.capabilities?.publishable?.status === "ACTIVE")
        list.push({
          handle: p.handle,
          name: p.name?.value || p.fallback?.value || p.handle,
          alias: p.alias?.value || "",
        });
    cursor = group.pageInfo.hasNextPage ? group.pageInfo.endCursor : null;
  } while (cursor);
  return list;
}
export async function loader({ request }: LoaderFunctionArgs) {
  const { admin } = await authenticate.admin(request);
  const [list, res] = await Promise.all([
    profiles(admin),
    admin
      .graphql(
        `#graphql
 query RecommendedList{shop{metafield(namespace:"townwine",key:"home_collectors_v1"){value compareDigest}}}`,
      )
      .then((r) => r.json()),
  ]);
  if (!res.data?.shop) throw Error();
  const field = res.data.shop.metafield;
  const config: Config = field
    ? JSON.parse(field.value)
    : { enabled: true, auto: true, handles: [] };
  return { config, list, digest: field?.compareDigest || "" };
}
export async function action({ request }: ActionFunctionArgs) {
  const { admin } = await authenticate.admin(request);
  if (request.method !== "POST") throw new Response(null, { status: 405 });
  try {
    const form = await request.formData(),
      { enabled, auto, handles } = JSON.parse(String(form.get("config")));
    if (
      typeof enabled !== "boolean" ||
      typeof auto !== "boolean" ||
      !Array.isArray(handles) ||
      handles.length > 12 ||
      new Set(handles).size !== handles.length ||
      (enabled && !auto && !handles.length)
    )
      throw Error();
    const allowed = new Set((await profiles(admin)).map((p) => p.handle));
    if (handles.some((h) => !allowed.has(h)))
      return {
        ok: false,
        msg: "비공개 또는 삭제된 프로필을 목록에서 제외해 주세요.",
      };
    const id = (
      await (
        await admin.graphql(`#graphql
 query RecommendationShop{shop{id}}`)
      ).json()
    ).data?.shop.id;
    const saved = await (
      await admin.graphql(
        `#graphql
 mutation RecommendSave($input:[MetafieldsSetInput!]!){metafieldsSet(metafields:$input){metafields{compareDigest} userErrors{message}}}`,
        {
          variables: {
            input: [
              {
                ownerId: id,
                namespace: "townwine",
                key: "home_collectors_v1",
                type: "json",
                value: JSON.stringify({ enabled, auto, handles }),
                compareDigest: String(form.get("digest") || "") || null,
              },
            ],
          },
        },
      )
    ).json();
    if (!saved.data?.metafieldsSet?.metafields?.length) throw Error();
    return { ok: true, msg: "저장했습니다. 메인에서 확인해 주세요." };
  } catch {
    return {
      ok: false,
      msg: "저장하지 못했습니다. 새로고침 후 다시 시도해 주세요.",
    };
  }
}
export default function Picks() {
  const data = useLoaderData<typeof loader>(),
    f = useFetcher<typeof action>();
  const [base, setBase] = useState(data),
    [cfg, set] = useState(data.config),
    [q, search] = useState(""),
    [msg, say] = useState("");
  const busy = f.state !== "idle",
    dirty = JSON.stringify(base.config) !== JSON.stringify(cfg);
  useEffect(() => {
    if (!busy && f.data) {
      say(f.data.msg);
      if (f.data.ok) {
        setBase(data);
        set(data.config);
      }
    }
  }, [busy, f.data, data]);
  function update(change: Partial<Config>) {
    set({ ...cfg, ...change });
    say("");
  }
  function move(i: number, j: number) {
    const handles = [...cfg.handles];
    handles.splice(j, 0, ...handles.splice(i, 1));
    update({ handles, auto: false });
  }
  const results = data.list.filter((p) =>
    [p.name, p.alias, p.handle]
      .join(" ")
      .toLowerCase()
      .includes(q.trim().toLowerCase()),
  );
  return (
    <main className="pk">
      <style>{`.pk{max-width:920px;margin:auto;padding:24px 16px;color:#292925;font:14px/1.55 system-ui}.pk h1{font-size:23px;margin:0}.pk h2{font-size:16px;margin:0 0 12px}.pk header,.pk article,.pk footer{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.pk section,.pk footer{padding:18px;border:1px solid #ddd;border-radius:14px;background:white;margin-top:14px}.pk article{border-top:1px solid #eee;padding:10px 0}.pk strong{flex:1;min-width:95px;overflow-wrap:anywhere}.pk small{display:block;font-weight:400;color:#6a6863}.pk button,.pk input[type=search]{border:1px solid #d6d4d0;padding:7px 11px;border-radius:8px;background:white;cursor:pointer;font:inherit}.pk input[type=search]{width:100%;margin-bottom:12px;cursor:text}.pk button:disabled{opacity:.45;cursor:default}.pk .primary{background:#272723;color:white}.pk a{color:#38574c}.pk footer{position:sticky;bottom:0}.pk .cols{display:grid;grid-template-columns:1fr 1fr;gap:14px}.pk .results{max-height:460px;overflow:auto}.pk label{margin-right:16px}@media(max-width:680px){.pk .cols{display:block}}`}</style>
      <header>
        <strong>
          <h1>추천 컬렉터 관리</h1>
        </strong>
        <a target="_blank" rel="noreferrer" href="https://town.wine/">
          메인에서 확인하기 ↗
        </a>
      </header>
      <p>메인 › 취향이 통하는 컬렉터를 만나보세요</p>
      <section>
        <h2>홈 노출 설정</h2>
        <label>
          <input
            type="checkbox"
            checked={cfg.enabled}
            disabled={busy}
            onChange={(e) => update({ enabled: e.target.checked })}
          />{" "}
          메인에 표시
        </label>
        <label>
          <input
            type="checkbox"
            checked={cfg.auto}
            disabled={busy}
            onChange={(e) => update({ auto: e.target.checked })}
          />{" "}
          자동 추천
        </label>
        <p>
          {cfg.auto
            ? "전체 공개 컬렉터 중 팔로워가 많은 순으로 최대 6명이 표시됩니다. 직접 등록하면 등록한 사람만 추천합니다."
            : "등록한 컬렉터 중 팔로워가 많은 순으로 최대 6명이 보입니다. 동점일 때만 목록 순서를 따릅니다."}
        </p>
      </section>
      <div className="cols">
        <section>
          <h2>컬렉터 검색 · {results.length}명</h2>
          <input
            type="search"
            placeholder="이름 또는 아이디 검색"
            aria-label="컬렉터 검색"
            value={q}
            onChange={(e) => search(e.target.value)}
          />
          <div className="results">
            {results.map((p) => (
              <article key={p.handle}>
                <strong>
                  {p.name}
                  <small>{p.alias || p.handle}</small>
                </strong>
                <button
                  disabled={
                    busy ||
                    cfg.handles.includes(p.handle) ||
                    cfg.handles.length >= 12
                  }
                  onClick={() =>
                    update({ auto: false, handles: [...cfg.handles, p.handle] })
                  }
                >
                  {cfg.handles.includes(p.handle) ? "등록됨" : "＋ 등록"}
                </button>
              </article>
            ))}
          </div>
          {!results.length && <p>검색 결과가 없습니다.</p>}
          <small>새 프로필은 앱의 Collectors 메뉴에서 등록하세요.</small>
        </section>
        <section>
          <h2>추천 대상 · {cfg.handles.length} / 12</h2>
          {!cfg.handles.length && (
            <p>추천할 컬렉터를 검색하고 ＋ 등록을 누르세요.</p>
          )}
          {cfg.handles.map((h, i) => (
            <article key={h}>
              <span>{i + 1}</span>
              <strong>
                {data.list.find((p) => p.handle === h)?.name || "미공개 · " + h}
              </strong>
              <button
                aria-label="위로"
                disabled={busy || !i}
                onClick={() => move(i, i - 1)}
              >
                ↑
              </button>
              <button
                aria-label="아래로"
                disabled={busy || i === cfg.handles.length - 1}
                onClick={() => move(i, i + 1)}
              >
                ↓
              </button>
              <button
                disabled={busy}
                onClick={() =>
                  update({ handles: cfg.handles.filter((v) => v !== h) })
                }
              >
                제외
              </button>
            </article>
          ))}
          <small>화살표로 동점 순서를 정하세요. 추천에서 제외해도 프로필과 팔로워는 유지됩니다.</small>
        </section>
      </div>
      <footer>
        <strong role="status">
          {msg ||
            (!cfg.auto && cfg.enabled && !cfg.handles.length
              ? "한 명 이상 등록하거나 자동 추천을 켜세요."
              : dirty
                ? "저장 전 변경 사항이 있습니다."
                : cfg.enabled
                  ? cfg.auto
                    ? "자동 추천 중"
                    : "직접 추천 중"
                  : "비공개")}
        </strong>
        <button
          disabled={busy || !dirty}
          onClick={() => {
            set(base.config);
            say("");
          }}
        >
          변경 취소
        </button>
        <button
          className="primary"
          disabled={
            busy || !dirty || (cfg.enabled && !cfg.auto && !cfg.handles.length)
          }
          onClick={() =>
            f.submit(
              { config: JSON.stringify(cfg), digest: base.digest },
              { method: "post" },
            )
          }
        >
          추천 저장
        </button>
      </footer>
    </main>
  );
}
