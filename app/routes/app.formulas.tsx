import scriptSource from "../../deploy/quote-sheet-webhook.gs?raw";
import { useState } from "react";
import {
  useFetcher,
  useLoaderData,
  type ActionFunctionArgs,
  type LoaderFunctionArgs,
} from "react-router";
import { authenticate } from "../shopify.server";
import {
  historyFor,
  source,
  preview,
  publish,
} from "../services/quote-rules.server";
import {
  quoteCurrency,
  registrationCountries,
  type QuoteCountry,
} from "../services/demand-quote";
import {
  parseRegistrationInput,
  registrationRates,
} from "../services/quote-preview.server";
export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  return {
    scriptSource,
    items: (Object.keys(quoteCurrency) as QuoteCountry[]).map((country) => ({
      country,
      label: registrationCountries[country],
      currency: quoteCurrency[country],
      base: source(country),
      history: historyFor(session.shop, country),
    })),
  };
}
export async function action({ request }: ActionFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const f = await request.formData(),
    country = String(f.get("destination")) as QuoteCountry,
    code = String(f.get("code") || "").replace(/\r\n/g, "\n");
  const nonce = String(f.get("nonce"));
  try {
    if (
      request.method !== "POST" ||
      !Object.hasOwn(quoteCurrency, country) ||
      !code.trim() ||
      code.length > 8000
    )
      throw Error("국가와 입력한 수식을 확인하세요.");
    if (f.get("op") === "publish") {
      publish(session.shop, String(f.get("token")), code, country);
      return { nonce, done: true as const };
    }
    const input = parseRegistrationInput(f);
    const rates = await registrationRates(country);
    const result = preview(
      session.shop,
      input,
      rates,
      code,
      String(f.get("revision")),
    );
    return { nonce, test: result };
  } catch (e) {
    return {
      nonce,
      error:
        e instanceof Error && !("code" in e)
          ? e.message
          : "처리에 실패했습니다. 다시 시도하세요.",
    };
  }
}
const css = `
.qr{max-width:1140px;margin:auto;padding:24px;font:14px/1.55 system-ui,sans-serif;color:#272726;word-break:keep-all}
.qr *{box-sizing:border-box}
.qr h1,.qr h2{font-size:21px;margin:0 0 6px;letter-spacing:-.5px}
.qr h2{font-size:16px}
.qr .box{background:white;border:1px solid #ddd;border-radius:14px;padding:18px;min-width:0}
.qr .cols{display:grid;grid-template-columns:minmax(0,1.65fr) minmax(310px,1fr);gap:14px}
.qr p{margin:5px 0 12px;color:#626462}
.qr .row{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
.qr input:not([type=checkbox]),.qr select,.qr button{font:inherit;border-radius:8px;border:1px solid #bbb;background:white;color:inherit;min-width:0;max-width:100%;padding:8px 12px}
.qr button{cursor:pointer;font-weight:600}
.qr button:disabled{opacity:.55}
.qr .primary{background:#262626;color:#fff;border-color:#262626}
.qr .apply{background:#075f49;color:white;border:none;width:100%;margin-top:10px}
.qr textarea{display:block;resize:vertical;width:100%;height:520px;font:13px/1.7 ui-monospace,monospace;padding:12px;border-radius:9px;background:#fafafa;color:#222;border:1px solid #ccc;margin:12px 0;white-space:pre;overflow:auto}
.qr .fields{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:14px 0}
.qr .fields label{display:grid;gap:4px;min-width:0}
.qr table{width:100%;border-collapse:collapse;text-align:right;font-variant-numeric:tabular-nums;font-size:13px}
.qr th,.qr td{padding:6px 2px;border-bottom:1px solid #eee}
.qr tr>:first-child{text-align:left}
.qr summary{font-weight:600;cursor:pointer}
.qr .note{padding:10px;background:#e0f6ed;border-radius:8px;margin:12px 0}
.qr [role=alert]{background:#ffede6;color:#8e290a}
@media(max-width:850px){.qr{padding:12px}.qr .cols{grid-template-columns:1fr}.qr textarea{height:330px}}
`;
export default function Formulas() {
  const { items, scriptSource: original } = useLoaderData<typeof loader>();
  const [idx, select] = useState(0);
  const item = items[idx];
  return (
    <div className="qr">
      <style>{css}</style>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h1>견적 계산식 관리</h1>
        <a
          target="_blank"
          rel="noreferrer"
          href="https://town.wine/apps/townwine-follow/group-buy-registration"
        >
          사이트 반영 확인하기 ↗
        </a>
      </div>
      <details style={{marginBlock:16}}>
        <summary style={{cursor:"pointer",fontWeight:600}}>Apps Script 원본 보기</summary>
        <p>견적표 연동용 quote-sheet-webhook.gs · 읽기 전용 · {original.trimEnd().split("\n").length}줄</p>
        <p>앱 배포에 포함된 소스입니다. Google에서 직접 수정한 내용은 다를 수 있습니다. 국가별 견적 계산식은 아래 편집기에서 수정하세요.</p>
        <pre aria-label="Apps Script 원본" tabIndex={0} style={{maxHeight:"55vh",overflow:"auto",whiteSpace:"pre-wrap",overflowWrap:"anywhere",background:"#182029",color:"#f1f5fa",padding:16,borderRadius:10,font:"13px/1.65 monospace",userSelect:"text"}}>{original}</pre>
        <a download="quote-sheet-webhook.gs" href={"data:text/plain;charset=utf-8,"+encodeURIComponent(original)}>원본 파일 다운로드</a>
      </details>
      <p>
        공구 등록과 견적 미리보기의 새 계산에 적용됩니다. 기존 견적과 외부
        AppSheet는 유지됩니다.
      </p>
      <div className="row" style={{ margin: "16px 0" }}>
        {items.map((m, k) => (
          <button
            key={m.country}
            aria-pressed={k === idx}
            className={k === idx ? "primary" : ""}
            onClick={() => select(k)}
          >
            {m.label}
          </button>
        ))}
      </div>
      <Editor key={item.country} item={item} />
    </div>
  );
}
type Item = Awaited<ReturnType<typeof loader>>["items"][number];
function Editor({ item }: { item: Item }) {
  const { history, base, country, label, currency } = item;
  const current = history[0]?.code || base;
  const [code, setCode] = useState(current),
    [nonce, setNonce] = useState(0);
  const f = useFetcher<typeof action>();
  const busy = f.state !== "idle";
  const r = !busy && f.data?.nonce === String(nonce) ? f.data : null;
  const t = r?.test;
  const fmt = (x: number) =>
    x.toLocaleString("ko-KR", { maximumFractionDigits: 2 });
  const stamp = (date: string) =>
    new Date(date).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
  const dirty = code !== current;
  return (
    <f.Form
      method="post"
      onChange={() => setNonce((n) => n + 1)}
      onSubmit={(e) => {
        if (
          (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") ===
            "publish" &&
          !window.confirm(
            label +
              " 계산식을 운영에 적용할까요? 이후 신규 견적부터 반영됩니다.",
          )
        )
          e.preventDefault();
      }}
    >
      <input type="hidden" name="destination" value={country} />
      <input
        type="hidden"
        name="revision"
        value={history[0]?.id || "default"}
      />
      <input type="hidden" name="nonce" value={nonce} />
      {r?.done && (
        <div role="status" className="note">
          {label} 계산식을 운영에 적용했습니다.
        </div>
      )}
      <div className="cols">
        <section className="box">
          <h2>
            {label} 계산식 소스 {dirty ? "· 수정 중" : ""}
          </h2>
          <p>
            {history.length
              ? "최근 적용 " + stamp(history[0].date) + " (한국 시간)"
              : "기본 계산식 사용 중"}
          </p>
          <div className="row">
            <select
              aria-label="계산식 불러오기"
              value=""
              disabled={busy}
              onChange={(e) => {
                const x = e.target.value;
                if (x && (!dirty || confirm("작성 중인 내용을 바꿀까요?")))
                  setCode(x === "base" ? base : history[Number(x)].code);
              }}
            >
              <option value="">이전 계산식 불러오기</option>
              <option value="base">최초 기본식</option>
              {history.map((h, i) => (
                <option key={h.id} value={i}>
                  {i === 0 ? "현재 · " : ""}
                  {stamp(h.date)}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={busy || !dirty}
              onClick={() => {
                setCode(current);
                setNonce((n) => n + 1);
              }}
            >
              수정 취소
            </button>
          </div>
          <textarea
            name="code"
            aria-label="견적 계산식 소스"
            spellCheck={false}
            value={code}
            maxLength={8000}
            readOnly={busy}
            onChange={(e) => setCode(e.target.value)}
          />
          <details>
            <summary>수식 작성법과 항목 설명</summary>
            <p>
              줄 순서와 등호 왼쪽 이름을 유지하고 오른쪽만 수정하세요. 앞줄의
              값, 숫자, 사칙연산, 괄호, 비교, 조건 ? 참 : 거짓, min·max(값 두
              개), round·ceil·floor(값 한 개)를 지원합니다. 소수는 0.05처럼
              적습니다.
            </p>
            <p>
              price 병당 외화 상품가 · bottles 병 수 · shippingTotal 현지 배송비
              총액 · unit 입력 통화 환율 · usd, hkd, eur, gbp, jpy 외화 1단위당
              원화 · ukTax 영국 세금 · refund 독일 환급 · viaUK 영국 경유 ·
              confirmed FTA 확인 · euOrigin, usOrigin 원산지 조건
            </p>
            <p>
              goods 상품가 · taxableFreight 과세 운임 · shipping 국제 배송비 ·
              fee 구매 수수료 · bankFee 은행 수수료 · duty 관세 · liquor 주세 ·
              education 교육세 · vat 부가세 · platformRate 플랫폼 요율 ·
              platformFee 플랫폼 수수료 · krw 병당 원화 · unitHkd 병당 홍콩달러
            </p>
            <p>
              전체 금액은 krw × bottles입니다. 다른 국가로 이동하면 미적용 수정
              사항이 사라집니다. 복원도 이전 식을 불러온 뒤 미리보기와 운영
              적용을 거치세요.
            </p>
          </details>
        </section>
        <section className="box">
          <h2>적용 전 비교</h2>
          <p>
            예시 금액으로 현재 견적과 수정한 견적을 비교하세요. 미리보기로
            주문이 생성되지 않습니다.
          </p>
          <div className="fields">
            <label>
              입력 통화
              <select name="currency" defaultValue={currency}>
                <option>{currency}</option>
                {country === "HK" && <option>GBP</option>}
              </select>
            </label>
            <label>
              병당 상품가
              <input
                name="price"
                type="number"
                min="0.01"
                step="any"
                required
                defaultValue={
                  country === "JP" ? 12000 : country === "HK" ? 800 : 100
                }
              />
            </label>
            <label>
              병 수
              <input
                type="number"
                name="quantity"
                required
                min={1}
                max={10000}
                defaultValue={3}
              />
            </label>
            <label>
              현지 배송비 총액
              <input
                type="number"
                name="localShipping"
                min="0"
                step="any"
                required
                defaultValue={0}
              />
            </label>
            <label>
              원산지
              <select name="origin">
                <option value="OTHER">기타</option>
                <option value="EU">EU</option>
                <option value="US">미국</option>
              </select>
            </label>
            {country === "GB" && (
              <label>
                현지 세금
                <input
                  name="ukLocalTax"
                  type="number"
                  min={0}
                  step="any"
                  required
                  defaultValue={2.76}
                />
              </label>
            )}
          </div>
          {country === "HK" && (
            <p>
              <label>
                <input name="hkViaUk" type="checkbox" /> 영국 경유
              </label>
            </p>
          )}
          {country === "GB" && (
            <p>
              <label>
                <input name="ftaConfirmed" type="checkbox" /> FTA 확인
              </label>
            </p>
          )}
          {country === "DE" && (
            <p>
              <label>
                <input name="germanyVatRefund" type="checkbox" /> 부가세 환급
              </label>
            </p>
          )}
          <button className="primary" name="op" value="preview" disabled={busy}>
            {busy ? "처리 중…" : "미리보기"}
          </button>
          {r?.error && (
            <div role="alert" className="note">
              {r.error}
            </div>
          )}
          {t && (
            <>
              <p>환율 기준일 {t.after.fxDate}</p>
              <table>
                <thead>
                  <tr>
                    <th>항목</th>
                    <th>현재</th>
                    <th>수정 후</th>
                  </tr>
                </thead>
                <tbody>
                  {(
                    [
                      ["상품가", "goods"],
                      ["현지 배송", "localShipping"],
                      ["국제 배송", "internationalShipping"],
                      ["구매 수수료", "purchaseFee"],
                      ["은행 수수료", "bankFee"],
                      ["관세", "duty"],
                      ["주세", "liquor"],
                      ["교육세", "education"],
                      ["부가세", "vat"],
                      ["플랫폼", "platformFee"],
                      ["병당 원화", "unitKrw"],
                      ["병당 HKD", "unitHkd"],
                      ["합계 원화", "totalKrw"],
                    ] as const
                  ).map(([name, key]) => (
                    <tr key={key}>
                      <td>{name}</td>
                      <td>{fmt(t.before[key])}</td>
                      <td
                        style={
                          t.after[key] !== t.before[key]
                            ? { color: "#006647", fontWeight: 700 }
                            : {}
                        }
                      >
                        {fmt(t.after[key])}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="note">
                병당 차액 {fmt(t.after.unitKrw - t.before.unitKrw)}원
              </div>
              {dirty && (
                <>
                  <input type="hidden" name="token" value={t.token} />
                  <button
                    name="op"
                    value="publish"
                    className="apply"
                    disabled={busy}
                  >
                    {label} 계산식 운영 적용
                  </button>
                </>
              )}
            </>
          )}
        </section>
      </div>
    </f.Form>
  );
}
