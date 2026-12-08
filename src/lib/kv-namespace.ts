/**
 * Upstash (Redis) のキーの頭に付ける「どのデプロイの値か」の区別。
 * 共有キャッシュ (`server/redis-swr-store.ts` の SWR_NAMESPACE) と回数制限
 * (`rate-limit.ts` の RL_NAMESPACE) が同じ値を使う。
 *
 * - プロジェクトの本番 URL (`VERCEL_PROJECT_PRODUCTION_URL`) で、本番とデモ
 *   (別プロジェクト) が同じ Upstash の DB を使っても混ざらないようにする
 * - 2026-12-08 精査 RA-2: **Vercel の preview でも `VERCEL_PROJECT_PRODUCTION_URL`
 *   には本番のドメインが入る。** 以前はこれだけで区別していたので、preview の
 *   ビルドが本番と同じキーへ書き込み、レビュー前のブランチが作った値が最長
 *   7 日、本番で配られ得た。本番以外のデプロイ (`VERCEL_ENV` が `production`
 *   以外) は `:<VERCEL_ENV>` を足して別のキーにする
 * - ⚠ **本番の値は変えない** (`VERCEL_ENV=production` は従来と 1 バイトも
 *   違わない)。変えると本番の共有キャッシュと回数制限の数が全部捨てられる。
 *   `VERCEL_ENV` の無い環境 (Vercel 以外・ローカルの `next dev`) も従来どおり
 *
 * `@/` を import しない純モジュール (check スクリプトが単体でコンパイルする)。
 * 検証: `node scripts/check-audit-2026-12-08-db-rules.mjs`
 */
export function kvNamespace(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const base = env.VERCEL_PROJECT_PRODUCTION_URL?.trim() || "local";
  const vercelEnv = env.VERCEL_ENV?.trim() ?? "";
  if (vercelEnv === "" || vercelEnv === "production") return base;
  return `${base}:${vercelEnv}`;
}
