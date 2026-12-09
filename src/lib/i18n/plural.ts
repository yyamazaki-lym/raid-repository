/**
 * 英語の辞書用: 数に合わせて単数形 / 複数形の語を返す (2026-12-09 監査 RI-12)。
 *
 * `${n} pulls` と書くと 1 件のとき「1 pulls」になる。`${n} ${plural(n, "pull")}` と書く。
 * 複数形が `s` を足すだけでない語は 3 つ目に渡す (`plural(n, "match", "matches")`)。
 * 以前は `dict/logs.ts` の中だけにあり、ほかの辞書は書き分けていなかった。
 *
 * `@/` を import しない純モジュール (辞書と同じ)。
 */
export function plural(n: number, one: string, many: string = `${one}s`): string {
  return n === 1 ? one : many;
}
