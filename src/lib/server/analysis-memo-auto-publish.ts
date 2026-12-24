import "server-only";
import {
  ANALYSIS_MEMO_APPROVAL_KEY,
  AUTO_PUBLISH_REVIEWER,
  parseAnalysisMemoApproval,
  type AnalysisMemoContent,
} from "@/lib/analysis-memo";
import { readAppSettingStrict } from "@/lib/supabase/app-settings";
import { createSupabaseServiceRoleClient } from "@/lib/supabase/server";
import { announceAnalysisMemo } from "./analysis-memo-notify";

/**
 * 届いた分析メモの自動の公開 (2026-12-23)。
 *
 * 公開するかどうかを決めるのは、**ポータルの設定** (設定 → 外部連携) と、ここの
 * 確かめだけ。送る側 (外部の AI) は選べない — 口に「公開する」の欄や引数を足さない
 * こと。設定が無ければ自動で公開する (オーナーの決定)。
 *
 * 自動のときも、次のものは公開せず、承認待ちの下書きのまま残す:
 *
 * - 文にメンバーの名前に当たる語がある・確かめられなかった
 * - 同じ対象のメモを、管理者が前に却下・取り下げ・削除している (断ったものを、少し
 *   書き換えた送り直しで戻さない。削除も対象の日の行を残すので、ここで分かる)
 * - 公開中のメモを管理者が直している (置き換えると、直した文が消える)
 * - 設定や前のメモを読めない (分からないときは、見せない側に倒す)
 *
 * 失敗しても投げない。下書きは保存済みなので、管理者が画面で承認できる。
 */
export async function autoPublishAnalysisMemo(input: {
  id: string;
  categoryId: string;
  kind: string;
  subject: string;
  content: AnalysisMemoContent;
  contentHash: string;
  /** 文の中のメンバーの名前。null = 確かめられなかった。 */
  names: readonly string[] | null;
}): Promise<{ published: boolean; heldBecause: string | null }> {
  const hold = (reason: string) => ({ published: false, heldBecause: reason });
  const setting = await readAppSettingStrict(ANALYSIS_MEMO_APPROVAL_KEY);
  if (!setting.ok) return hold("the publishing setting could not be read");
  if (parseAnalysisMemoApproval(setting.value) === "manual") return { published: false, heldBecause: null };
  if (input.names === null || input.names.length > 0) return hold("the text may contain member names");

  try {
    const supabase = createSupabaseServiceRoleClient();
    const { data: past, error: pastError } = await supabase
      .from("analysis_memos")
      .select("status, archived_reason, edited")
      .eq("category_id", input.categoryId)
      .eq("kind", input.kind)
      .eq("subject_key", input.subject)
      .in("status", ["approved", "archived"]);
    if (pastError) throw new Error(pastError.message);
    const rows = (past ?? []) as { status: string; archived_reason: string | null; edited: boolean }[];
    if (rows.some((r) => r.archived_reason === "rejected" || r.archived_reason === "withdrawn")) {
      return hold("an earlier memo for this subject was rejected, withdrawn or deleted");
    }
    if (rows.some((r) => r.status === "approved" && r.edited)) {
      return hold("an admin edited the published memo for this subject");
    }
    const { data, error } = await supabase.rpc("approve_analysis_memo", {
      p_id: input.id,
      p_expected_hash: input.contentHash,
      p_title: input.content.title,
      p_summary: input.content.summary,
      p_findings: input.content.findings,
      p_body: input.content.body,
      p_edited: false,
      p_reviewer_id: AUTO_PUBLISH_REVIEWER,
    });
    if (error || data !== "ok") throw new Error(error?.message ?? `approve_analysis_memo: ${String(data)}`);
    announceAnalysisMemo(input.id);
    return { published: true, heldBecause: null };
  } catch (err) {
    console.warn("[analysis-memos] 自動で公開できない (下書きのまま残す):", err);
    return hold("it could not be published automatically");
  }
}
