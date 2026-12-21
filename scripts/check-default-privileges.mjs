/**
 * schema.sql の 0 章 (既定の権限、2026-12-21、RH-2) の作りを固定する検査。
 * 実行: `node scripts/check-default-privileges.mjs`
 *
 * Supabase は、新しいプロジェクトでは public に作った表・シーケンス・関数へ anon /
 * authenticated / service_role の権限を自動で付けなくなった。schema.sql は「自動で付く」
 * 前提で、要らない所だけを REVOKE している。新しいプロジェクト (fork) でも今と同じ
 * 権限になるよう、表を作る前に既定の権限をそろえる。
 *
 * 今ある DB では何も変わらないこと (同じ既定がすでに入っている / 既定はこれから作る
 * ものにだけ効く) と、新しいプロジェクトで今と同じ権限になることは、PGlite で
 * 古いプロジェクト・新しいプロジェクトの見本を流して確かめた (PR に結果を残した)。
 * ここでは、その前提が崩れないことを見る:
 *   1. 0 章が、表・シーケンス・関数のどれより前にある (後ろにあると、先に作ったものに付かない)
 *   2. 3 種類の既定を、今までと同じロールと権限で足す。FOR ROLE を付けない (流すロールの既定)
 *   3. 「ON ALL TABLES」のような、今ある表へまとめて付ける書き方をしない
 *      (REVOKE した秘密の表へ付け直してしまう)
 *   4. 秘密の表の REVOKE は 0 章の後ろに残っている
 */
import { readFileSync } from "node:fs";

let failures = 0;
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    console.log(`  ok   ${name}`);
  } else {
    failures += 1;
    console.log(`  FAIL ${name}\n       expected: ${e}\n       actual:   ${a}`);
  }
}

const raw = readFileSync("supabase/schema.sql", "utf8").replace(/\r\n/g, "\n");
/** コメントを落とす (説明の文に書き方の例が出てくるので、コードだけを見る)。 */
const code = raw.replace(/^\s*--.*$/gm, "");

console.log("1. 0 章の置き場所");
const blockStart = code.indexOf("DO $default_privileges$");
const blockEnd = code.lastIndexOf("GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;");
const firstCreate = code.search(/\bCREATE\s+(OR\s+REPLACE\s+)?(TABLE|FUNCTION|SEQUENCE|VIEW|MATERIALIZED\s+VIEW)\b/i);
check("0 章 (既定の権限) がある", blockStart >= 0 && blockEnd > blockStart, true);
check("0 章は、表・シーケンス・関数のどれより前", blockEnd >= 0 && firstCreate > blockEnd, true);

console.log("\n2. 足す既定");
const block = blockStart >= 0 ? code.slice(blockStart, blockEnd + 80) : "";
const adp = [...block.matchAll(/ALTER DEFAULT PRIVILEGES([^;]*);/g)].map((m) => m[1].replace(/\s+/g, " ").trim());
check("表: SELECT / INSERT / UPDATE / DELETE を 3 つのロールへ", adp.includes("IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO anon, authenticated, service_role"), true);
check("シーケンス: USAGE / SELECT を 3 つのロールへ", adp.includes("IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO anon, authenticated, service_role"), true);
check("関数: EXECUTE を 3 つのロールへ", adp.includes("IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role"), true);
check("ALTER DEFAULT PRIVILEGES は 0 章の 3 つだけ", (code.match(/ALTER DEFAULT PRIVILEGES/g) ?? []).length, 3);
check("FOR ROLE を付けない (流すロールの既定にする)", /ALTER DEFAULT PRIVILEGES\s+FOR\s+ROLE/i.test(code), false);
check("既定が前からあったかを NOTICE で出す (デプロイのログで確かめる)", /RAISE NOTICE '\[grants\] public の表の既定の権限 \(anon\): %'/.test(block), true);

console.log("\n3. 今ある表・関数へまとめて付けない");
check("「ON ALL TABLES / SEQUENCES / FUNCTIONS / ROUTINES IN SCHEMA」を使わない", /\bON\s+ALL\s+(TABLES|SEQUENCES|FUNCTIONS|ROUTINES)\s+IN\s+SCHEMA\b/i.test(code), false);

console.log("\n4. 秘密の表の REVOKE は 0 章の後ろに残る");
for (const t of ["secrets", "api_keys"]) {
  const at = code.search(new RegExp(`REVOKE ALL ON TABLE public\\.${t} FROM anon, authenticated;`));
  check(`${t}: anon / authenticated から外す REVOKE が 0 章の後ろにある`, at > blockEnd, true);
}

if (failures > 0) {
  console.log(`\n${failures} 件失敗`);
  process.exit(1);
}
console.log("\nすべて ok");
