import { randomUUID, createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { request as https } from "node:https";
import { resolve4 } from "node:dns/promises";
import { BlockList } from "node:net";
import seed from "../data/wine-merchants.json" with { type: "json" };
import { LOCATIONS } from "./wine-search.server";
import { searchMerchant } from "./wine-merchants.server";

type Merchant = (typeof seed)[number] & {
  visible?: boolean;
  managed?: boolean;
};
type Changes = { version: string; edits: Record<string, Merchant | null> };
export const adapters = Array.from(
  new Set([...seed.map((m) => m.adapter || ""), "bigcommerce-html"]),
)
  .filter(Boolean)
  .sort();
export const countries = Array.from(
  new Set([...LOCATIONS, ...seed.map((m) => m.country)]),
).sort();
function path(shop: string) {
  const db = process.env.DATABASE_URL;
  if (!shop || !db?.startsWith("file:/")) throw Error("storage");
  return join(
    dirname(db.slice(5).split("?")[0]),
    "merchants-" + createHash("sha256").update(shop).digest("hex") + ".json",
  );
}
function changes(shop: string): Changes {
  try {
    return JSON.parse(readFileSync(path(shop), "utf8"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    return { version: "initial", edits: {} };
  }
}
export function readRegistry(shop: string) {
  const { version, edits } = changes(shop);
  const map = new Map<string, Merchant>(
    seed.map((m) => [
      m.id,
      {
        ...m,
        visible:
          !!m.origin && (LOCATIONS as readonly string[]).includes(m.country),
      },
    ]),
  );
  for (const [id, m] of Object.entries(edits)) {
    if (m) map.set(id, m);
    else map.delete(id);
  }
  return { version, rows: [...map.values()] };
}
export function publicRegistry(shop: string) {
  const { version, rows } = readRegistry(shop);
  return {
    version: shop + ":" + version,
    rows: rows.filter((m) => m.visible && m.origin),
    safeFetch,
  };
}
const blocked = new BlockList();
for (const cidr of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/3",
]) {
  const [ip, bits] = cidr.split("/");
  blocked.addSubnet(ip, Number(bits));
}
function checkUrl(u: URL) {
  if (
    u.protocol !== "https:" ||
    u.port ||
    u.username ||
    u.password ||
    !/^([a-z0-9-]+\.)+[a-z]{2,63}$/.test(u.hostname)
  )
    throw Error("url");
}
// Pin the public address for each connection, including same-store redirects.
export const safeFetch: typeof fetch = async (input, init) => {
  const u = new URL(input instanceof Request ? input.url : String(input));
  checkUrl(u);
  const ips = await resolve4(u.hostname);
  if (!ips.length || ips.some((ip) => blocked.check(ip)))
    throw Error("address");
  return new Promise<Response>((resolve, reject) => {
    const req = https(
      {
        hostname: ips[0],
        servername: u.hostname,
        agent: false,
        path: u.pathname + u.search,
        signal: init?.signal || undefined,
        headers: {
          Host: u.hostname,
          Accept: "text/html,*/*",
          "User-Agent": "TownWine-Search/1.0 (+https://town.wine)",
        },
      },
      (res) => {
        const data: Buffer[] = [];
        let bytes = 0;
        res.on("error", reject);
        res.on("data", (b: Buffer) => {
          bytes += b.length;
          if (bytes > 3000000) res.destroy(Error("size"));
          else data.push(b);
        });
        res.on("end", () => {
          try {
            const headers = new Headers({
              "content-type": res.headers["content-type"] || "",
            });
            if (res.headers.location)
              headers.set("location", res.headers.location);
            resolve(
              new Response(Buffer.concat(data), {
                status: res.statusCode,
                headers,
              }),
            );
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
};
export async function manage(shop: string, form: FormData) {
  const get = (key: string) => String(form.get(key) || "").trim();
  const fail = (message: string) => ({ ok: false, message });
  const { version, rows } = readRegistry(shop);
  if (version !== get("version"))
    return fail("다른 변경 사항이 있습니다. 새로고침 후 다시 시도하세요.");
  const id = get("id"),
    prev = rows.find((m) => m.id === id),
    op = get("op");
  if ((id && !prev) || !["save", "test", "delete"].includes(op))
    return fail("판매처를 다시 선택하세요.");
  const edits = changes(shop).edits;
  if (op === "delete") {
    if (!prev || get("confirm") !== prev.id)
      return fail("삭제할 판매처를 확인하세요.");
    edits[id] = null;
  } else {
    const name = get("name"),
      country = get("country"),
      adapter = get("adapter"),
      searchTemplate = get("searchTemplate"),
      enabled = get("enabled") === "on",
      visible = get("visible") === "on";
    if (
      !name ||
      name.length > 100 ||
      !countries.includes(country) ||
      (adapter && !adapters.includes(adapter))
    )
      return fail("이름, 국가, 수집 방식을 확인하세요.");
    if (enabled && !adapter)
      return fail("자동 수집을 사용하려면 수집 방식을 선택하세요.");
    let origin: string;
    try {
      const u = new URL(get("origin"));
      checkUrl(u);
      if (u.pathname !== "/" || u.search || u.hash) throw Error();
      origin = u.origin;
    } catch {
      return fail("기본 주소는 https:// 로 시작하는 도메인만 입력하세요.");
    }
    if (searchTemplate) {
      try {
        const u = new URL(searchTemplate);
        checkUrl(u);
        if (
          u.origin !== origin ||
          searchTemplate.length > 1024 ||
          !searchTemplate.includes("{query}")
        )
          throw Error();
      } catch {
        return fail(
          "검색 링크는 기본 주소와 같은 도메인에 {query}를 포함해야 합니다.",
        );
      }
    }
    if (
      rows.some((m) => m.id !== id && m.origin === origin) &&
      prev?.origin !== origin
    )
      return fail("이미 등록된 도메인입니다.");
    const key = id || randomUUID();
    const row = {
      ...(prev?.origin === origin ? prev : {}),
      name,
      country,
      id: key,
      origin,
      searchTemplate,
      adapter: adapter || null,
      status: enabled ? "enabled" : "needs-review",
      visible,
      managed: true,
    } as Merchant;
    if (op === "test") {
      const q = get("query");
      if (q.length < 2 || q.length > 120)
        return fail("테스트할 와인명을 2~120자로 입력하세요.");
      try {
        if (!adapter) {
          const url = new URL(
            searchTemplate
              ? searchTemplate.replace("{query}", encodeURIComponent(q))
              : origin,
          );
          const r = await safeFetch(url, { signal: AbortSignal.timeout(9000) });
          if (!r.ok)
            return fail("연결 응답 " + r.status + " · 최종 주소를 확인하세요.");
          return {
            ok: true,
            message: "링크 연결 성공 · 가격 수집은 검사하지 않았습니다.",
          };
        }
        const result = await searchMerchant(
          row,
          { name: q, vintage: "2", location: country },
          safeFetch,
        );
        const first = result.offers[0];
        if (!first)
          return fail(
            "가격이 확인되지 않았습니다. 상품명, 재고와 수집 방식을 점검하세요.",
          );
        return {
          ok: true,
          message:
            "가격 확인 성공 · " +
            result.offers.length +
            "건 · " +
            first.currency +
            " " +
            first.price,
        };
      } catch {
        return fail(
          "연결하지 못했습니다. 주소, 접근 허용 여부와 수집 방식을 확인하세요.",
        );
      }
    }
    edits[key] = row;
  }
  const file = path(shop),
    next = { version: randomUUID(), edits };
  if (Buffer.byteLength(JSON.stringify(next)) > 2000000)
    return fail("저장 용량을 초과했습니다.");
  mkdirSync(dirname(file), { recursive: true });
  const tmp = file + "." + next.version;
  writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
  renameSync(tmp, file);
  return {
    ok: true,
    message: op === "delete" ? "삭제했습니다." : "저장했습니다.",
  };
}
