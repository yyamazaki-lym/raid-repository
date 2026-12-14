/**
 * 自動処理 (cron) の最終実行と成否の記録 (2026-10-01 監査 F-2) の検査。
 * 実行: `node scripts/check-cron-status.mjs`
 *
 *   1. 純関数 (src/lib/cron-status.ts): 失敗の連続回数・失敗以外で 0 に戻る・
 *      最後の成功 / 失敗の引き継ぎ・理由の切り詰め・壊れた保存値・通知は
 *      失敗に変わった最初の 1 回だけ・「止まっている」判定の境界
 *   2. 配線: src/app/api/cron/ の route **すべて**が CRON_JOBS に載っていて、
 *      認証で弾いた応答以外の `return NextResponse.json(` の直前で
 *      `recordCronRun("<自分の job>", …)` を呼ぶ (新しい cron の記録漏れを止める)
 *   3. 記録は best-effort (例外を route に漏らさない)、通知は既定 OFF で
 *      失敗に変わった最初の 1 回だけ。設定ダイアログに節がある
 */
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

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

const outDir = mkdtempSync(join(tmpdir(), "cron-status-check-"));
try {
  execFileSync(
    process.execPath,
    [
      "node_modules/typescript/bin/tsc",
      "src/lib/cron-status.ts",
      "--outDir", outDir,
      "--target", "es2022",
      "--module", "es2022",
      "--moduleResolution", "bundler",
      "--strict",
    ],
    { stdio: "inherit" },
  );
  for (const f of readdirSync(outDir)) {
    if (!f.endsWith(".js")) continue;
    const fp = join(outDir, f);
    writeFileSync(fp, readFileSync(fp, "utf8"));
  }
  const cs = await import(pathToFileURL(join(outDir, "cron-status.js")).href);

  console.log("1. 純関数");
  const t1 = "2026-10-01T00:00:00.000Z";
  const t2 = "2026-10-02T00:00:00.000Z";
  const t3 = "2026-10-03T00:00:00.000Z";
  const okRun = cs.nextCronStatus(null, { outcome: "ok" }, t1);
  check("初回の成功", okRun, {
    at: t1, outcome: "ok", reason: null, lastOkAt: t1,
    lastErrorAt: null, lastErrorReason: null, consecutiveErrors: 0,
  });
  const err1 = cs.nextCronStatus(okRun, { outcome: "error", reason: "discord api 401" }, t2);
  check("失敗: 回数 1、最後の成功を引き継ぐ", [err1.consecutiveErrors, err1.lastOkAt, err1.lastErrorAt, err1.reason], [1, t1, t2, "discord api 401"]);
  check("失敗に変わった最初の 1 回は通知する", cs.shouldAlertCron(err1), true);
  const err2 = cs.nextCronStatus(err1, { outcome: "error", reason: "discord api 401" }, t3);
  check("続けて失敗: 回数 2", err2.consecutiveErrors, 2);
  check("続けて失敗しても再通知しない", cs.shouldAlertCron(err2), false);
  const back = cs.nextCronStatus(err2, { outcome: "skipped", reason: "disabled" }, t3);
  check("失敗以外で回数 0、最後の失敗は残す", [back.consecutiveErrors, back.lastErrorAt, back.lastErrorReason, back.lastOkAt], [0, t3, "discord api 401", t3]);
  check("戻った回は通知しない", cs.shouldAlertCron(back), false);
  const again = cs.nextCronStatus(back, { outcome: "error", reason: "x" }, t3);
  check("また失敗に変わったら通知する", cs.shouldAlertCron(again), true);
  const long = cs.nextCronStatus(null, { outcome: "error", reason: "a".repeat(1000) }, t1);
  check("理由は上限で切り詰める", long.reason.length, cs.CRON_REASON_MAX);
  check("空白だけの理由は null", cs.nextCronStatus(null, { outcome: "ok", reason: "  \n " }, t1).reason, null);
  check("改行は空白 1 つに", cs.nextCronStatus(null, { outcome: "error", reason: "a\n\nb" }, t1).reason, "a b");
  check("保存値の往復", cs.parseCronStatus(JSON.stringify(err2)), err2);
  check("壊れた JSON は null", cs.parseCronStatus("{"), null);
  check("知らない outcome は null", cs.parseCronStatus(JSON.stringify({ ...err2, outcome: "weird" })), null);
  check("負の回数は 0 に", cs.parseCronStatus(JSON.stringify({ ...err2, consecutiveErrors: -3 })).consecutiveErrors, 0);
  check("未保存は null", cs.parseCronStatus(null), null);
  const base = Date.parse(t1);
  check("日次: 26 時間ちょうどはまだ", cs.isCronStale("import-discord", okRun, base + 26 * 3600e3), false);
  check("日次: 26 時間を過ぎたら止まっている", cs.isCronStale("import-discord", okRun, base + 26 * 3600e3 + 1), true);
  check("毎時: 2 時間 10 分を過ぎたら止まっている", cs.isCronStale("attendance-reminder", okRun, base + 130 * 60e3 + 1), true);
  check("毎時: 2 時間ならまだ", cs.isCronStale("attendance-reminder", okRun, base + 120 * 60e3), false);
  check("未実行は判定しない", cs.isCronStale("fflogs-sync", null, base), false);
  check("キーの形", cs.cronStatusKey("fflogs-sync"), "cron_status:fflogs-sync");
  check("全ジョブに間隔がある", cs.CRON_JOBS.every((j) => typeof cs.CRON_STALE_AFTER_MS[j] === "number"), true);

  // 2026-12-14 (監査 RJ-5): 認証で弾いた呼び出しの記録。
  console.log("   認証で弾いた呼び出し");
  check("キーは実行時の状態の接頭辞で始まる", cs.cronAuthFailureKey("fflogs-sync"), "cron_status:auth-failed:fflogs-sync");
  check(
    "ジョブの成否のキーと重ならない",
    cs.CRON_JOBS.map(cs.cronStatusKey).some((k) => cs.CRON_JOBS.map(cs.cronAuthFailureKey).includes(k)),
    false,
  );
  const refusedAt = { at: t2, kind: "unauthorized", bearer: true };
  check("保存値の往復", cs.parseCronAuthFailure(JSON.stringify(refusedAt)), refusedAt);
  check("余計な欄は捨てる", cs.parseCronAuthFailure(JSON.stringify({ ...refusedAt, header: "Bearer xxx" })), refusedAt);
  check("壊れた JSON は null", cs.parseCronAuthFailure("{"), null);
  check("知らない種類は null", cs.parseCronAuthFailure(JSON.stringify({ ...refusedAt, kind: "weird" })), null);
  check("時刻でなければ null", cs.parseCronAuthFailure(JSON.stringify({ ...refusedAt, at: "x" })), null);
  check("bearer は true だけを true に", cs.parseCronAuthFailure(JSON.stringify({ ...refusedAt, bearer: "yes" })).bearer, false);
  check("未保存は null", cs.parseCronAuthFailure(null), null);
  check(
    "ログ用の名前からジョブを引く (5 本)",
    ["cron/discord", "cron/fflogs-sync", "cron/snapshot-schedule", "cron/attendance-reminder", "cron/notify-native-schedule"].map(cs.cronJobFromRouteLabel),
    ["import-discord", "fflogs-sync", "snapshot-schedule", "attendance-reminder", "notify-native-schedule"],
  );
  check("知らない名前は null", [cs.cronJobFromRouteLabel("cron/unknown"), cs.cronJobFromRouteLabel("")], [null, null]);
  check("残す: 合言葉つきで合わない", cs.shouldRecordCronAuthFailure({ kind: "unauthorized", bearer: true, vercelCron: false }), true);
  check("残す: Vercel の cron の印つきで合わない", cs.shouldRecordCronAuthFailure({ kind: "unauthorized", bearer: false, vercelCron: true }), true);
  check("残さない: 何も付けずに開いただけ", cs.shouldRecordCronAuthFailure({ kind: "unauthorized", bearer: false, vercelCron: false }), false);
  check("残す: サーバーに合言葉が無い (誰が呼んでも)", cs.shouldRecordCronAuthFailure({ kind: "not-configured", bearer: false, vercelCron: false }), true);
  check("出す: 最後に通った実行より後", cs.isCronAuthFailureCurrent(refusedAt, okRun), true);
  check("出さない: その後に通った", cs.isCronAuthFailureCurrent(refusedAt, cs.nextCronStatus(okRun, { outcome: "ok" }, t3)), false);
  check("出さない: 同じ時刻 (後ではない)", cs.isCronAuthFailureCurrent({ ...refusedAt, at: t1 }, okRun), false);
  check("出す: 一度も通っていない", cs.isCronAuthFailureCurrent(refusedAt, null), true);
  check("出さない: 記録が無い", cs.isCronAuthFailureCurrent(null, okRun), false);
  check("記録は 10 分に 1 回まで", cs.CRON_AUTH_FAILURE_RECORD_INTERVAL_MS, 600_000);

  console.log("2. 配線 (cron の route すべて)");
  const routeDirs = readdirSync("src/app/api/cron").filter((d) =>
    statSync(join("src/app/api/cron", d)).isDirectory(),
  );
  check("route はすべて CRON_JOBS に載っている", routeDirs.filter((d) => !cs.CRON_JOBS.includes(d)), []);
  check("CRON_JOBS に route の無い名前が無い", cs.CRON_JOBS.filter((j) => !routeDirs.includes(j)), []);
  for (const dir of routeDirs) {
    const file = join("src/app/api/cron", dir, "route.ts");
    const src = readFileSync(file, "utf8");
    const lines = src.split("\n");
    const missing = [];
    lines.forEach((line, i) => {
      if (!/return NextResponse\.json\(/.test(line)) return;
      // 直前の文 (空行・コメントを飛ばして遡った最初の `;` で終わる文の塊)
      // に recordCronRun("<dir>" がある
      const window = lines.slice(Math.max(0, i - 30), i).join("\n");
      const lastStmtEnd = window.lastIndexOf("await recordCronRun(");
      const between = lastStmtEnd >= 0 ? window.slice(lastStmtEnd) : "";
      const ok =
        lastStmtEnd >= 0 &&
        new RegExp(`await recordCronRun\\(\\s*"${dir}"`).test(between) &&
        !/return /.test(between.slice(between.indexOf(";")));
      if (!ok) missing.push(`${dir}/route.ts:${i + 1}`);
    });
    check(`${dir}: 応答の直前で記録する`, missing, []);
    check(`${dir}: 認証で弾いた応答は記録しない`, /if \(denied\) return denied;/.test(src) && !/recordCronRun[\s\S]{0,80}if \(denied\)/.test(src), true);
    // 2026-12-14 (監査 RJ-5): 認証に渡す名前から、自分のジョブが引けること
    // (引けないと、弾いた呼び出しがどのジョブにも記録されない)。
    const label = /assertCronAuth\(req, "([^"]+)"\)/.exec(src)?.[1] ?? "";
    check(`${dir}: 認証に渡す名前が自分のジョブに当たる`, cs.cronJobFromRouteLabel(label), dir);
  }

  // 2026-12-14 (監査 RJ-5): 弾いた呼び出しの記録は、成否と通知に触れない。
  console.log("   認証で弾いた呼び出しの記録");
  {
    const auth = readFileSync("src/lib/server/cron-auth.ts", "utf8").replace(/\r\n/g, "\n");
    check(
      "401 と 503 の両方で予約する",
      [/noteRefusedCall\(routeLabel, "not-configured", hasBearerScheme, isVercelCron\);\n\s*return NextResponse\.json\(\{ error: "not configured" \}, \{ status: 503 \}\);/.test(auth), /noteRefusedCall\(routeLabel, "unauthorized", hasBearerScheme, isVercelCron\);\n\s*return NextResponse\.json\(\{ error: "unauthorized" \}, \{ status: 401 \}\);/.test(auth)],
      [true, true],
    );
    const note = auth.slice(auth.indexOf("function noteRefusedCall("), auth.indexOf("export function assertCronAuth("));
    check("応答の後に回す (401 / 503 を待たせない)", /after\(\(\) => recordCronAuthFailure\(job, \{ kind, bearer \}\)\);/.test(note), true);
    check("残す条件を通す", /if \(!job \|\| !shouldRecordCronAuthFailure\(\{ kind, bearer, vercelCron \}\)\) return;/.test(note), true);
    check("届いたヘッダの中身を渡さない", /authHeader|secret/.test(note.replace(/\/\*[\s\S]*?\*\//g, "")), false);
    const serverSrc = readFileSync("src/lib/server/cron-status.ts", "utf8").replace(/\r\n/g, "\n");
    const rec = serverSrc.slice(serverSrc.indexOf("export async function recordCronAuthFailure("));
    check("書く前に回数を絞る (ジョブごと)", /const gate = await checkRateLimit\(\s*"cron-auth-fail-record",\s*job,\s*1,\s*CRON_AUTH_FAILURE_RECORD_INTERVAL_MS,\s*\);\s*if \(!gate\.allowed\) return;/.test(rec), true);
    check("書くのは弾いた記録のキーだけ", /key: cronAuthFailureKey\(job\)/.test(rec) && !/cronStatusKey\(/.test(rec), true);
    check("成否と通知に触れない", /nextCronStatus|shouldAlertCron|discord\.com/.test(rec), false);
    check("全体を try/catch で包む", /\): Promise<void> \{\s*try \{/.test(rec) && /\} catch \(err\) \{\s*console\.warn\("\[cron-status\] auth failure record failed"/.test(rec), true);
    const sectionSrc = readFileSync("src/components/portal/settings/cron-status-section.tsx", "utf8");
    check("画面: 最後に通った実行より後のものだけ出す", /const refused = isCronAuthFailureCurrent\(authFailure, status\);/.test(sectionSrc) && /\{authFailure && refused \? \(/.test(sectionSrc), true);
    check("画面: 節のバッジには数えない", /const failing = [^\n]*\n\s*const stale = [^\n]*\n[\s\S]{0,200}const disabled = [^\n]*\n\s*const recorded = /.test(sectionSrc.replace(/\r\n/g, "\n")) && !/refused[\s\S]{0,40}\.length/.test(sectionSrc), true);
  }

  // 2026-12-14 (監査 RJ-8): 公開デモの FFLogs 同期は、失敗ではなく
  // 「何もせず終了」として記録する。
  {
    const sync = readFileSync("src/app/api/cron/fflogs-sync/route.ts", "utf8").replace(/\r\n/g, "\n");
    check(
      "fflogs-sync: 公開デモは同期の前に、何もせず終わった回として記録する",
      /if \(process\.env\.PUBLIC_DEMO_MODE === "true"\) \{\n(?:\s*\/\/.*\n)*\s*await recordCronRun\("fflogs-sync", "skipped", "public-demo"\);\n\s*return NextResponse\.json\(\{ ok: true, skipped: "demo" \}\);\n\s*\}/.test(sync) &&
        sync.indexOf('PUBLIC_DEMO_MODE === "true"') < sync.indexOf("await linkFflogsReportsToVideos(") &&
        sync.indexOf('PUBLIC_DEMO_MODE === "true"') > sync.indexOf('const denied = assertCronAuth(req, "cron/fflogs-sync");'),
      true,
    );
    check(
      "ほかの cron は公開デモでも止めない",
      routeDirs.filter((d) => d !== "fflogs-sync" && /PUBLIC_DEMO_MODE/.test(readFileSync(join("src/app/api/cron", d, "route.ts"), "utf8"))),
      [],
    );
    check("デモで止まった回は「設定で停止」の警告にしない", cs.isCronDisabledBySetting("fflogs-sync", cs.nextCronStatus(null, { outcome: "skipped", reason: "public-demo" }, t1)), false);
  }

  console.log("3. 記録と通知");
  const server = readFileSync("src/lib/server/cron-status.ts", "utf8");
  const body = server.slice(server.indexOf("export async function recordCronRun("));
  check("全体を try/catch で包む (route に例外を漏らさない)", /\): Promise<void> \{\s*try \{/.test(body) &&/\} catch \(err\) \{\s*console\.warn\("\[cron-status\] record failed"/.test(body), true);
  check("通知は失敗に変わった最初の 1 回だけ", /if \(!shouldAlertCron\(next\)\) return;/.test(body), true);
  check("通知は設定が \"true\" のときだけ (既定 OFF)", /if \(\(byKey\.get\(CRON_ALERT_ENABLED_KEY\) \?\? ""\) !== "true"\) return;/.test(body), true);
  check("メンションは付けない", /allowed_mentions: \{ parse: \[\] \}/.test(body), true);
  check("通知に timeout", /signal: AbortSignal\.timeout\(10_000\)/.test(body), true);
  const actions = readFileSync("src/lib/server/cron-status-actions.ts", "utf8");
  check("Server Action は admin のみ (2 本とも)", (actions.match(/const auth = await assertAdminResult\(\);\s*if \(!auth\.ok\) return/g) ?? []).length, 2);
  const dialog = readFileSync("src/components/portal/settings-dialog.tsx", "utf8");
  check("設定ダイアログに節がある", /<CronStatusSection open=\{open\} canEdit=\{canEdit\} \/>/.test(dialog), true);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`\n${failures} 件失敗`);
  process.exit(1);
}
console.log("\nすべて ok");
