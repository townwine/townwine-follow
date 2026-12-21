import { useState } from "react";
import {
  useLoaderData,
  useFetcher,
  type LoaderFunctionArgs,
  type ActionFunctionArgs,
} from "react-router";
import { authenticate } from "../shopify.server";
import {
  manage,
  readRegistry,
  adapters,
  countries,
} from "../services/merchant-admin.server";
import { COUNTRY_LABELS } from "../services/wine-search.server";
export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const { version, rows } = readRegistry(session.shop);
  return {
    version,
    countries,
    adapters,
    labels: COUNTRY_LABELS,
    rows: rows.map((m) => ({
      id: m.id,
      name: m.name,
      country: m.country,
      origin: m.origin || "",
      searchTemplate: m.searchTemplate || "",
      adapter: m.adapter || "",
      visible: m.visible,
      enabled: m.status === "enabled",
    })),
  };
}
export async function action({ request }: ActionFunctionArgs) {
  const { session } = await authenticate.admin(request);
  if (request.method !== "POST") throw new Response(null, { status: 405 });
  const form = await request.formData();
  try {
    return {
      ...(await manage(session.shop, form)),
      id: String(form.get("id") || ""),
      op: String(form.get("op")),
    };
  } catch {
    return {
      ok: false,
      message: "저장소에 연결하지 못했습니다. 다시 시도하세요.",
      id: String(form.get("id") || ""),
      op: "error",
    };
  }
}
const css = `
.merch{max-width:1120px;margin:auto;padding:24px;color:#252524;font:14px/1.55 system-ui,sans-serif;word-break:keep-all}
.merch *{box-sizing:border-box}
.merch header,.merch .tools,.merch .line{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.merch header,.merch .line{justify-content:space-between}
.merch h1,.merch h2{margin:0;font-size:21px;font-weight:680;letter-spacing:-.5px}
.merch h2{font-size:17px}
.merch p{margin:4px 0;color:#666}
.merch .box{background:white;padding:18px;border-radius:14px;margin-top:16px;box-shadow:0 1px 4px #0001;border:1px solid #dedede}
.merch input:not([type=checkbox]),.merch select,.merch button{font:inherit;color:inherit;background:white;border:1px solid #c8c8c8;padding:8px 10px;border-radius:8px;min-width:0;max-width:100%}
.merch button{font-weight:600;cursor:pointer}
.merch button:disabled{opacity:.5}
.merch button.primary{background:#262626;color:white;padding-inline:16px}
.merch button.danger{color:#ab2416}
.merch .fields{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:14px 0}
.merch .fields label{display:grid;gap:4px;min-width:0}
.merch .test{background:#f7f7f7;margin:14px 0;padding:12px;border-radius:10px}
.merch input[type=search],.merch .test input{flex:1;min-width:155px}
.merch .line{border-top:1px solid #eee;padding:13px 0}
.merch .store{flex:1;min-width:150px;overflow-wrap:anywhere}
.merch small{display:block;color:#686868;font-size:12px}
.merch .pill{font-size:12px;padding:3px 9px;background:#eee;border-radius:20px}
.merch .on{color:#075c46;background:#d8f5e8}
.merch .msg{border-radius:8px;padding:10px;margin:10px 0}
.merch .bad{background:#fff0e9;color:#912a0c}
@media(max-width:630px){.merch{padding:12px}.merch .fields{grid-template-columns:1fr}.merch .store{flex-basis:100%}}
`;
export default function Merchants() {
  const { version, rows, countries, labels, adapters } =
    useLoaderData<typeof loader>();
  const f = useFetcher<typeof action>();
  const [q, setQ] = useState(""),
    [filter, setFilter] = useState(""),
    [country, setCountry] = useState(""),
    [edit, setEdit] = useState<string | null>(null),
    [dismiss, setDismiss] = useState(false);
  const [editVersion,setEditVersion]=useState(version);
  const busy = f.state !== "idle",
    result = !busy && !dismiss ? f.data : null;
  const complete = result?.ok && result.op !== "test";
  const opened = edit !== null && !complete;
  const item = rows.find((r) => r.id === edit);
  const open = (id: string | null) => {
    setDismiss(true);
    setEditVersion(version);
    setEdit(id);
    window.scrollTo(0, 0);
  };
  const shown = rows.filter(
    (m) =>
      (!country || country === m.country) &&
      (!filter ||
        (filter === "hidden"
          ? !m.visible
          : filter === "auto"
            ? m.visible && m.enabled
            : m.visible && !m.enabled)) &&
      [m.name, m.origin, m.country, labels[m.country]]
        .join(" ")
        .toLowerCase()
        .includes(q.toLowerCase().trim()),
  );
  const options = countries.map((c) => (
    <option key={c} value={c}>
      {labels[c] || c}
    </option>
  ));
  const notice = result && (
    <div role="status" className={"msg " + (result.ok ? "on" : "bad")}>
      {result.message}
    </div>
  );
  return (
    <div className="merch">
      <style>{css}</style>
      <header>
        <div>
          <h1>시장가격 쇼핑몰 관리</h1>
          <p>
            전체 {rows.length}곳 · 노출 {rows.filter((m) => m.visible).length}곳
            · 자동 수집 {rows.filter((m) => m.enabled && m.visible).length}곳
          </p>
        </div>
        <div className="tools">
          <a
            href="https://town.wine/apps/townwine-follow/wine-search"
            target="_blank"
            rel="noreferrer"
          >
            사이트 반영 확인하기 ↗
          </a>
          {!opened && (
            <button className="primary" onClick={() => open("")}>
              쇼핑몰 추가
            </button>
          )}
        </div>
      </header>
      {!opened && notice}
      {opened ? (
        <f.Form
          method="post"
          key={edit}
          className="box"
          onChange={() => setDismiss(true)}
          onSubmit={(e) => {
            const op = (e.nativeEvent as SubmitEvent).submitter?.getAttribute(
              "value",
            );
            if (
              op === "delete" &&
              !window.confirm(
                item?.name +
                  " 쇼핑몰을 목록과 가격 검색에서 삭제할까요? 잠시 제외하려면 목록 노출을 꺼 주세요.",
              )
            ) {
              e.preventDefault();
              return;
            }
            setDismiss(false);
          }}
        >
          <input type="hidden" name="version" value={editVersion} />
          <input type="hidden" name="id" value={edit || ""} />
          <input type="hidden" name="confirm" value={edit || ""} />
          <header>
            <h2>{item ? "쇼핑몰 수정" : "쇼핑몰 추가"}</h2>
            <button type="button" disabled={busy} onClick={() => open(null)}>
              목록으로
            </button>
          </header>
          <div className="fields">
            <label>
              쇼핑몰 이름
              <input
                name="name"
                required
                maxLength={100}
                defaultValue={item?.name}
              />
            </label>
            <label>
              국가
              <select name="country" defaultValue={item?.country || "USA"}>
                {options}
              </select>
            </label>
            <label>
              기본 주소
              <input
                name="origin"
                type="url"
                required
                placeholder="https://shop.example.com"
                defaultValue={item?.origin}
              />
            </label>
            <label>
              자동 수집 방식
              <select name="adapter" defaultValue={item?.adapter || ""}>
                <option value="">링크만 제공</option>
                {adapters.map((a) => (
                  <option key={a}>{a}</option>
                ))}
              </select>
            </label>
            <label style={{ gridColumn: "1/-1" }}>
              검색 결과 링크 (선택)
              <input
                name="searchTemplate"
                placeholder="https://shop.example.com/search?q={query}"
                defaultValue={item?.searchTemplate}
              />
              <small>
                매장 링크에서 검색어가 들어갈 자리에 {"{query}"}를 입력하세요.
                자동 수집은 선택한 방식으로 실행합니다.
              </small>
            </label>
          </div>
          <div className="tools">
            <label>
              <input
                name="visible"
                type="checkbox"
                defaultChecked={item?.visible ?? true}
              />{" "}
              목록 노출
            </label>
            <label>
              <input
                name="enabled"
                type="checkbox"
                defaultChecked={item?.enabled}
              />{" "}
              자동 가격 수집
            </label>
          </div>
          <p>
            목록 노출을 끄면 가격 검색에서도 제외됩니다. 자동 수집은 해당
            쇼핑몰이 허용하는 경우에만 켜세요.
          </p>
          <div className="test">
            <div className="tools">
              <input
                name="query"
                aria-label="테스트 와인명"
                placeholder="판매 중인 와인의 영문명"
                maxLength={120}
              />
              <button name="op" value="test" disabled={busy}>
                연결 테스트
              </button>
            </div>
            <small>
              저장 전에 연결을 확인합니다. 수집 방식을 선택하면 실제 가격까지
              검사합니다.
            </small>
          </div>
          {notice}
          {busy && <p role="status">처리 중…</p>}
          <header>
            {item ? (
              <button
                className="danger"
                name="op"
                value="delete"
                formNoValidate
                disabled={busy}
              >
                삭제
              </button>
            ) : (
              <span />
            )}
            <button className="primary" name="op" value="save" disabled={busy}>
              저장
            </button>
          </header>
        </f.Form>
      ) : (
        <section className="box">
          <div className="tools">
            <input
              type="search"
              placeholder="쇼핑몰 이름 또는 주소 검색"
              aria-label="쇼핑몰 검색"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <select
              aria-label="국가"
              value={country}
              onChange={(e) => setCountry(e.target.value)}
            >
              <option value="">전체 국가</option>
              {options}
            </select>
            <select
              aria-label="노출 상태"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="">전체 상태</option>
              <option value="auto">자동 수집</option>
              <option value="manual">링크만</option>
              <option value="hidden">숨김</option>
            </select>
          </div>
          <p style={{ margin: "16px 0 8px" }}>{shown.length}곳</p>
          {shown.map((m) => (
            <div className="line" key={m.id}>
              <div className="store">
                <strong>{m.name}</strong>
                <small>
                  {labels[m.country] || m.country} · {m.origin || "주소 미등록"}
                </small>
              </div>
              <span className={"pill " + (m.visible ? "on" : "")}>
                {!m.visible ? "숨김" : m.enabled ? "자동 수집" : "링크만"}
              </span>
              <button onClick={() => open(m.id)}>수정</button>
            </div>
          ))}
          {!shown.length && <p>조건에 맞는 쇼핑몰이 없습니다.</p>}
        </section>
      )}
    </div>
  );
}
