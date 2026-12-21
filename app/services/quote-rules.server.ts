import { createHash, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  calculateDemandQuote,
  quoteCurrency,
  type QuoteCountry,
  type QuoteInput,
  type QuoteRates,
} from "./demand-quote";

const agency = "max(gross * 0.05, 8000) + (gross > 1000000 ? 25000 : 0)";
const standard = {
  goods: "gross",
  baseGoods: "goods",
  localCost: "local",
  fta: "0",
  bankFee: "0",
  above: "baseGoods / usd > 150",
};
const rules = {
  HK: {
    ...standard,
    taxableFreight: "min(13 * usd, gross <= 200000 ? 22000 : 27800)",
    shipping: "22000",
    fee: agency,
    bankFee: "viaUK ? (gross + local) * 0.02 : 0",
  },
  US: {
    ...standard,
    taxableFreight: "min(12.3 * usd, gross < 200000 ? 18500 : 47500)",
    shipping: "23000",
    fee: agency,
    fta: "usOrigin && confirmed && price > 150",
  },
  FR: {
    ...standard,
    goods: "gross / 1.2",
    taxableFreight: "min(14.92 * eur, goods < 200000 ? 18500 : 43800)",
    fta: "euOrigin && confirmed && goods / usd > 150",
    fee: "goods * 0.1 + 9000 + ((fta || (!euOrigin && goods / usd > 150)) ? goods * 0.02 : 0)",
    shipping: "11.9 * eur + (fta ? 3 * eur : 0) + 5.5 * eur",
  },
  DE: {
    ...standard,
    goods: "(net + net * 0.04 + 3) * eur",
    baseGoods: "net * eur",
    taxableFreight: "min(20.24 * usd, gross < 200000 ? 18500 : 48400)",
    fta: "euOrigin && confirmed && gross / usd > 150",
    shipping: "round(2 * 3.75 * eur) + 4900 + 10000 + (fta ? gross * 0.02 : 0)",
    fee: "0",
    above: "gross / usd >= 150",
  },
  GB: {
    ...standard,
    goods: "(price - ukTax) / 1.2 * gbp",
    localCost: "local + ukTax * gbp",
    taxableFreight: "min(12 * eur, goods < 200000 ? 18500 : 48600)",
    fta: "confirmed",
    fee: "goods * 0.1 + 10000 + (goods / usd > 150 ? goods * 0.02 : 0)",
    shipping: "12 * gbp + (fta ? 3 * eur : 0) + 5.5 * gbp",
  },
  JP: {
    ...standard,
    taxableFreight: "min(19.2 * usd, gross < 200000 ? 15500 : 30000)",
    shipping:
      "round(500 * jpy) + round(320 * jpy) + 3235 + round(200 * jpy) + 3000",
    fee: agency + " + gross * 0.02",
  },
};
export function source(country: QuoteCountry) {
  const expr = {
    gross: "price * unit",
    local: "shippingTotal / bottles * unit",
    ...(country === "DE" ? { net: "refund ? price / 1.19 : price" } : {}),
    ...rules[country],
    taxBase: "baseGoods + taxableFreight",
    duty: "above && !fta ? round(taxBase * 0.15) : 0",
    liquor: "round((taxBase + duty) * 0.3)",
    education: "round(liquor * 0.1)",
    vat: "above ? round((taxBase + duty + liquor + education) * 0.1) : 0",
    subtotal:
      "goods + localCost + duty + liquor + education + vat + shipping + fee",
    platformRate: country === "HK" ? "0.04" : "0.06",
    platformFee: "round(subtotal * platformRate + 2.35 * hkd)",
    raw: "subtotal + platformFee + bankFee",
    krw: "ceil(raw / 100) * 100",
    actualPlatformFee: ["DE", "JP"].includes(country)
      ? "round(krw * platformRate + 2.35 * hkd)"
      : "krw * platformRate + 2.35 * hkd",
    unitHkd: country === "US" ? "krw / hkd" : "round(krw / hkd * 100) / 100",
  };
  return Object.entries(expr)
    .map(([key, x]) => key + " = " + x)
    .join("\n");
}
// A bounded numeric grammar. No JavaScript execution, property access or external calls.
const precedence: Record<string, number> = {
  "||": 1,
  "&&": 2,
  "==": 3,
  "!=": 3,
  ">": 4,
  "<": 4,
  ">=": 4,
  "<=": 4,
  "+": 5,
  "-": 5,
  "*": 6,
  "/": 6,
};
function expression(text: string, v: Record<string, number>) {
  const tokens =
    text.match(/\d+(?:\.\d+)?|[A-Za-z][A-Za-z0-9]*|>=|<=|==|!=|&&|\|\||\S/g) ||
    [];
  if (tokens.length > 160) throw Error("한 줄에 연산이 너무 많습니다.");
  let pos = 0;
  const need = (t: string) => {
    if (tokens[pos++] !== t) throw Error(t + " 기호가 필요합니다.");
  };
  function parse(level = 0, active = true): number {
    const t = tokens[pos++];
    let a: number;
    if (!t) throw Error("식을 완성해 주세요.");
    if (t === "(") {
      a = parse(0, active);
      need(")");
    } else if (t === "!" || t === "-") {
      const x = parse(7, active);
      a = t === "!" ? Number(!x) : -x;
    } else if (/^\d/.test(t)) a = Number(t);
    else if (Object.hasOwn(v, t)) a = v[t];
    else if (["min", "max", "round", "floor", "ceil"].includes(t)) {
      need("(");
      const x = parse(0, active);
      if (t === "min" || t === "max") {
        need(",");
        const y = parse(0, active);
        a = t === "min" ? Math.min(x, y) : Math.max(x, y);
      } else
        a =
          t === "round"
            ? Math.round(x)
            : t === "ceil"
              ? Math.ceil(x)
              : Math.floor(x);
      need(")");
    } else throw Error("알 수 없는 항목 " + t);
    while (
      Object.hasOwn(precedence, tokens[pos]) &&
      precedence[tokens[pos]] >= level
    ) {
      const op = tokens[pos++],
        b = parse(
          precedence[op] + 1,
          active && !((op === "&&" && !a) || (op === "||" && a)),
        );
      switch (op) {
        case "+":
          a += b;
          break;
        case "-":
          a -= b;
          break;
        case "*":
          a *= b;
          break;
        case "/":
          if (active && !b) throw Error("0으로 나눌 수 없습니다.");
          a /= b;
          break;
        case ">":
          a = +(a > b);
          break;
        case "<":
          a = +(a < b);
          break;
        case ">=":
          a = +(a >= b);
          break;
        case "<=":
          a = +(a <= b);
          break;
        case "==":
          a = +(a === b);
          break;
        case "!=":
          a = +(a !== b);
          break;
        case "&&":
          a = +(!!a && !!b);
          break;
        case "||":
          a = +(!!a || !!b);
      }
    }
    if (!level && tokens[pos] === "?") {
      pos++;
      const yes = parse(0, active && !!a);
      need(":");
      const no = parse(0, active && !a);
      a = a ? yes : no;
    }
    return a;
  }
  const result = parse();
  if (pos !== tokens.length || !Number.isFinite(result))
    throw Error("수식 또는 숫자를 확인하세요.");
  return result;
}
export function compute(
  i: QuoteInput,
  rates: QuoteRates,
  code: string,
  version: string,
) {
  const old = calculateDemandQuote(i, rates);
  if (!code || code === source(i.country)) return old;
  const fx = (k: keyof Omit<QuoteRates, "date">) => rates.KRW / rates[k];
  const v: Record<string, number> = {
    price: i.bottlePrice,
    bottles: i.bottles,
    shippingTotal: i.localShipping,
    ukTax: i.ukLocalTax,
    confirmed: +i.ftaConfirmed,
    refund: +i.germanyVatRefund,
    viaUK: Number(!!i.hkViaUk),
    euOrigin: +(i.origin === "EU"),
    usOrigin: +(i.origin === "US"),
    unit: fx(old.currency),
    usd: fx("USD"),
    hkd: fx("HKD"),
    eur: fx("EUR"),
    jpy: fx("JPY"),
    gbp: fx("GBP"),
  };
  const fields = source(i.country)
    .split("\n")
    .map((x) => x.split(" ")[0]);
  const lines = code.trim().split(/\r?\n/);
  if (lines.length !== fields.length || code.length > 8000)
    throw Error("기본식의 줄 수와 항목 순서를 유지하세요.");
  fields.forEach((key, k) => {
    const m = lines[k].match(/^\s*(\w+)\s*=\s*(.+)$/);
    if (!m || m[1] !== key)
      throw Error(k + 1 + "행은 " + key + " = 로 시작해야 합니다.");
    try {
      const x = expression(m[2], v);
      if (
        x < 0 ||
        x > 1e15 ||
        (["fta", "above"].includes(key) && ![0, 1].includes(x)) ||
        (key === "platformRate" && x > 1) ||
        (key === "krw" &&
          (!Number.isSafeInteger(x) ||
            x < 1 ||
            !Number.isSafeInteger(x * i.bottles))) ||
        (key === "unitHkd" && x <= 0)
      )
        throw Error("계산 결과 범위를 확인하세요.");
      v[key] = x;
    } catch (e) {
      throw Error(k + 1 + "행 " + key + " · " + (e as Error).message);
    }
  });
  return {
    ...old,
    version,
    country: i.country,
    fta: !!v.fta,
    taxBase: v.taxBase,
    platformRate: v.platformRate,
    rawSalePrice: v.raw,
    actualPlatformFee: v.actualPlatformFee,
    bankFee: v.bankFee,
    goods: v.goods,
    localShipping: v.localCost,
    taxableFreight: v.taxableFreight,
    duty: v.duty,
    liquor: v.liquor,
    education: v.education,
    vat: v.vat,
    internationalShipping: v.shipping,
    purchaseFee: v.fee,
    platformFee: v.platformFee,
    unitKrw: v.krw,
    unitHkd: v.unitHkd,
    totalKrw: v.krw * i.bottles,
  };
}
type Entry = { id: string; date: string; code: string };
function file(shop: string, c: QuoteCountry) {
  const db = process.env.DATABASE_URL;
  if (!shop || !Object.hasOwn(quoteCurrency, c) || !db?.startsWith("file:/"))
    throw Error("견적 설정 저장소를 확인하세요.");
  return join(
    dirname(db.slice(5).split("?")[0]),
    "quote-" +
      createHash("sha256").update(shop).digest("hex") +
      "-" +
      c +
      ".json",
  );
}
export function historyFor(shop: string, c: QuoteCountry): Entry[] {
  try {
    return JSON.parse(readFileSync(file(shop, c), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw Error("견적 설정을 불러오지 못했습니다.");
  }
}
export function activeQuote(shop: string, i: QuoteInput, rates: QuoteRates) {
  const current = historyFor(shop, i.country)[0];
  if (!current) return calculateDemandQuote(i, rates);
  try {
    return compute(i, rates, current.code, current.id);
  } catch {
    throw Error(
      "견적 계산 조건을 확인해 주세요. 문제가 계속되면 운영자에게 문의하세요.",
    );
  }
}
const previews = new Map<
  string,
  {
    shop: string;
    country: QuoteCountry;
    code: string;
    revision: string;
    expires: number;
  }
>();
export function preview(
  shop: string,
  i: QuoteInput,
  rates: QuoteRates,
  code: string,
  revision: string,
) {
  const country = i.country,
    history = historyFor(shop, country);
  if ((history[0]?.id || "default") !== revision)
    throw Error("다른 변경 사항이 있습니다. 새로고침하세요.");
  if (!code.trim()) throw Error("수식을 입력하세요.");
  const before = activeQuote(shop, i, rates),
    after = compute(i, rates, code, "preview");
  for (const price of [1, 149, 150, 151, 1000, 100000])
    for (const flag of [true, false]) {
      compute(
        {
          ...i,
          bottlePrice: price,
          ukLocalTax: 0,
          bottles: flag ? 1 : 6,
          localShipping: flag ? 0 : 30,
          ftaConfirmed: flag,
          hkViaUk: flag,
          germanyVatRefund: flag,
          origin: flag ? (country === "US" ? "US" : "EU") : "OTHER",
        },
        rates,
        code,
        "preview",
      );
    }
  const token = randomUUID();
  for (const [k, p] of previews) if (p.expires < Date.now()) previews.delete(k);
  if (previews.size >= 200) previews.delete(previews.keys().next().value!);
  previews.set(token, {
    shop,
    country,
    code,
    revision,
    expires: Date.now() + 600000,
  });
  return { before, after, token };
}
export function publish(
  shop: string,
  token: string,
  code: string,
  country: QuoteCountry,
) {
  const test = previews.get(token);
  if (
    !test ||
    test.shop !== shop ||
    test.country !== country ||
    test.expires < Date.now() ||
    test.code !== code
  )
    throw Error("다시 미리보기를 실행하세요.");
  const history = historyFor(shop, country);
  if ((history[0]?.id || "default") !== test.revision)
    throw Error("먼저 저장된 변경 사항이 있습니다. 새로고침하세요.");
  const path = file(shop, country),
    id = randomUUID(),
    tmp = path + "." + id;
  writeFileSync(
    tmp,
    JSON.stringify(
      [{ id, date: new Date().toISOString(), code }, ...history].slice(0, 11),
    ),
    { flag: "wx", mode: 0o600 },
  );
  renameSync(tmp, path);
  previews.delete(token);
}
