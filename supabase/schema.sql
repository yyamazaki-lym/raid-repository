-- ============================================================
-- Raid Repository — Supabase schema (Phase 2)
-- ============================================================
-- Single-tenant: each raid group runs their own Supabase + Vercel.
--
-- 権限 (RLS):
--   - 読み取りは、アプリがギルドのメンバーと確かめた authenticated だけ
--     (1 章の `is_portal_member()`)。公開デモ (`app.public_demo`) だけ anon にも開く (7-0)
--   - 書き込みは、確認が新しいメンバー / admin だけ
--     (`is_portal_verified_member()` / `is_portal_admin()`)
--   - ポリシーを張らない表は service role (サーバー) だけが読み書きする
--
-- 適用: main に入ると GitHub Actions (`deploy-database.yml` /
-- `deploy-database-demo.yml`) が psql で流す。手で流すなら
-- Supabase Dashboard → SQL Editor → New query → Run。
-- Idempotent: safe to re-run.
-- ============================================================

-- ---- 0. 既定の権限 (2026-12-21、RH-2) ------------------------------------
--
-- Supabase は、新しいプロジェクトでは public に作った表・シーケンス・関数へ
-- anon / authenticated / service_role の権限を自動で付けなくなった (Data API を
-- opt-in にする変更。今あるプロジェクトは自動で付くまま)。この schema は「自動で
-- 付く」前提で書いていて、要らない所だけを下で REVOKE している (例: secrets・
-- api_keys は anon / authenticated から外し、service role だけが触る)。
--
-- 新しいプロジェクト (fork) に流しても今の本番と同じ権限になるよう、表を作る前に
-- 既定の権限を今までと同じにそろえる。下の REVOKE はそのまま効く。
--
-- 今ある DB では何も変わらない: 同じ既定がすでに入っている (下の NOTICE で
-- 「前からある」と出る)。仮に無くても、既定の権限はこれから作るものにだけ効き、
-- 今ある表・関数の権限は変えない。FOR ROLE を付けないので、この schema を流す
-- ロール (= 表を作るロール) の既定になる。
DO $default_privileges$
DECLARE
  had boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM pg_default_acl d
    JOIN pg_namespace n ON n.oid = d.defaclnamespace
    WHERE n.nspname = 'public'
      AND d.defaclrole = (SELECT oid FROM pg_roles WHERE rolname = current_user)
      AND d.defaclobjtype = 'r'
      AND d.defaclacl::text LIKE '%anon=%'
  ) INTO had;
  RAISE NOTICE '[grants] public の表の既定の権限 (anon): %',
    CASE WHEN had THEN '前からある' ELSE '無かったので足す' END;
END $default_privileges$;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;

-- ---- 1. Helpers --------------------------------------------------------

-- ⚠ `SET search_path` を固定する (2026-09-09、Supabase lint
-- `function_search_path_mutable`)。トリガー関数は呼び出し元のロールの
-- search_path で走るため、固定しないと同名の関数・型を先に解決される
-- (`now()` を差し替えられる) 余地が残る。この関数は SECURITY INVOKER だが、
-- 全テーブルの updated_at を書く共通経路なので閉じておく。
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END $$;

-- 2026-10-07 セキュリティ精査 H-1 / H-2: RLS の「メンバーか」「admin か」。
--
-- それまでの RLS は「authenticated のトークンを持っていること」と、トークンの
-- `is_admin` / `discord_id` しか見ていなかった。ギルドの確認はアプリのログイン
-- 処理 (/auth/callback) と proxy にしか無いので、
-- - H-1: Supabase Auth に直接ログインした人 (メールで新規登録した人・ギルド外の
--   Discord アカウント) も authenticated になり、本番の SELECT (`USING (true)`)
--   で全メンバーのデータを読めた
-- - H-2: kick された人・ロールを外された元 admin は、サイトを通らずに手元の
--   refresh token でトークンを取り直すと、古い app_metadata (is_admin: true 等)
--   のまま RLS を通り続けた
--
-- そこで RLS では次を要求する。app_metadata は service role (アプリのログイン
-- 処理と proxy の再確認) しか書けないので、本人は偽れない。
-- - 読み取り (`is_portal_member`): `discord_guild_member` が true で `discord_id`
--   がある (= アプリがギルドのメンバーと確かめた)。ギルド外の人は印を持たない
-- - 書き込み (`is_portal_verified_member` / `is_portal_admin`): それに加えて
--   `discord_member_verified_at` (最後にギルドを確かめた時刻) が 72 時間以内。
--   サイトを通らずに手元のトークンを取り直し続ける元 admin も、72 時間で書けなく
--   なる。72 時間はアプリの確認の上限 (`membership-revalidation.ts` の
--   RLS_WRITE_FRESHNESS_MS。hard TTL はこれを超えないよう抑えてある) と同じ
--
-- ⚠ 読み取りに鮮度を求めない理由 (PR のレビューで検出): ブラウザの supabase-js
-- はトークンを Supabase Auth から直接取り直す (proxy を通らない) ので、開いた
-- ままのタブでは確認の時刻が更新されない。読み取りに鮮度を求めると、72 時間
-- サイトへのリクエストが無かったタブの再取得が**エラーにならず 0 行**になり、
-- 正規のメンバーの画面が黙って空になる。書き込みはエラーとして見えるので、
-- 鮮度を求めてもページを開き直せば直る。
-- 残るもの: kick された元メンバーは、サイトに来ないまま手元のトークンで読み
-- 続けられる (サイトに来た時点で印は false に書き戻される)。
--
-- 失効を見つけたとき (proxy の再確認・ログイン処理) は、アプリが
-- `discord_guild_member` / `is_admin` を false に書き戻す。
--
-- 時刻が壊れた値でも例外で文全体を落とさないよう plpgsql で false に倒す。
-- ポリシーからは `(SELECT public.is_portal_member())` の形で呼ぶ (文ごとに
-- 1 回だけ評価。lint auth_rls_initplan と同じ理由)。
CREATE OR REPLACE FUNCTION public.is_portal_member()
RETURNS boolean
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT coalesce(
    (auth.jwt() -> 'app_metadata' ->> 'discord_guild_member') = 'true'
      AND coalesce(auth.jwt() -> 'app_metadata' ->> 'discord_id', '') <> '',
    false
  )
$$;

CREATE OR REPLACE FUNCTION public.is_portal_verified_member()
RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE
  verified text;
BEGIN
  IF NOT public.is_portal_member() THEN
    RETURN false;
  END IF;
  verified := auth.jwt() -> 'app_metadata' ->> 'discord_member_verified_at';
  IF verified IS NULL THEN
    RETURN false;
  END IF;
  RETURN verified::timestamptz > now() - interval '72 hours';
EXCEPTION WHEN others THEN
  RETURN false;
END $$;

CREATE OR REPLACE FUNCTION public.is_portal_admin()
RETURNS boolean
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT public.is_portal_verified_member()
     AND coalesce((auth.jwt() -> 'app_metadata' ->> 'is_admin') = 'true', false)
$$;

-- ポリシーの中で authenticated が呼ぶ。anon は呼ばない (本番の anon には
-- ポリシーが無く、公開デモの anon は USING (true) の読み取りだけ)。
REVOKE EXECUTE ON FUNCTION public.is_portal_member() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.is_portal_verified_member() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.is_portal_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_portal_member() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_portal_verified_member() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_portal_admin() TO authenticated, service_role;

-- ---- 2. categories -----------------------------------------------------

CREATE TABLE IF NOT EXISTS public.categories (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug        text NOT NULL UNIQUE,
  name        text NOT NULL,
  status      text NOT NULL DEFAULT '未着手'
              CHECK (status IN ('未着手','練習中','クリア済','休止中')),
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Idempotent CHECK widening — recreate the constraint so re-running this
-- file after the original three-value version expands it to four values.
ALTER TABLE public.categories
  DROP CONSTRAINT IF EXISTS categories_status_check;
ALTER TABLE public.categories
  ADD CONSTRAINT categories_status_check
  CHECK (status IN ('未着手','練習中','クリア済','休止中'));
-- Phase 3 additions: external spreadsheet URLs (added later via migration).
ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS loot_sheet_url               text,
  ADD COLUMN IF NOT EXISTS mitigation_sheet_url         text,
  -- 2026-08-30: 軽減表の「層タブ」手動登録 (JSON 配列 [{label,gid}])。
  -- 公開設定によっては pubhtml / htmlview からワークシート一覧を取得
  -- できない (取得できても Google のマークアップ変更で壊れる) ため、
  -- admin が層ごとの gid を登録できる経路を正とし、自動検出は補助に
  -- 落とす。空 / NULL なら従来どおり自動検出のみ。
  ADD COLUMN IF NOT EXISTS mitigation_sheet_tabs        text,
  -- 2026-08-30: 軽減表のチェックボックス列に付ける名前。見出しがアイコン
  -- 画像だけの列は CSV に文字が出ないため自動では名前を付けられない。
  -- 形は {"<gid>": {"<列番号>": "堅陣"}} (層ごとに列構成が違うため gid 別)。
  ADD COLUMN IF NOT EXISTS mitigation_column_labels     text,
  -- 2026-08-30: 練習ログの取り込み難易度フィルタ。FFLogs の difficulty は
  -- コンテンツ種別で値が変わる (零式とノーマルで別値) が、公開された
  -- 対応表が無いため **観測値をそのまま使う**: 取り込み済みの difficulty を
  -- 画面に出し、admin が「これ未満は入れない」を数値で決める。NULL = 無効。
  ADD COLUMN IF NOT EXISTS fflogs_min_difficulty        integer,
  -- Phase 4: per-category Discord channels for the daily auto-import job.
  ADD COLUMN IF NOT EXISTS discord_strategy_channel_id  text,
  ADD COLUMN IF NOT EXISTS discord_video_channel_id     text,
  -- Phase 4.1: per-category pause toggle for the Discord import.
  ADD COLUMN IF NOT EXISTS discord_import_enabled       boolean NOT NULL DEFAULT true,
  -- Phase 4.4: first-clear timestamp. Manually editable via the category
  -- dialog, and also auto-populated when a video link with "クリア" / "clear"
  -- in the title first appears (manual add or Discord import) AND this field
  -- is still NULL. Once set, never auto-overwritten — only manual edits.
  ADD COLUMN IF NOT EXISTS first_clear_at               timestamptz,
  -- Phase 8 (1.9.7): expected FFLogs zone IDs for this content. When set,
  -- the FFLogs auto-link feature only matches reports whose zone.id is in
  -- this array — eliminates wrong-content matches when multiple raids
  -- happen on the same date. Empty / NULL = fall back to fuzzy bilingual
  -- group matching. Find zone IDs from any FFLogs report URL of that
  -- content (the report's zone field in the API response).
  ADD COLUMN IF NOT EXISTS expected_fflogs_zone_ids      integer[],
  -- Phase 9 (TODO #17, 1.9 (2026-04-28)): optional background image URL
  -- shown behind each card on /category. Free-form `text` URL — http(s)
  -- only at the UI layer (`safeHref`). NULL = no background image (default).
  ADD COLUMN IF NOT EXISTS background_image_url          text,
  -- 2026-09-03: 背景画像を **カードのどの位置で見せるか** (焦点)。カードは
  -- 横長で画像は object-cover で切り取られるため、既定の中央固定では
  -- 「出したい部分が切れる」(実機要望)。CSS の object-position に渡す
  -- 0-100 の % で保持する。NULL = 50 (中央) なので既存行の見た目は不変。
  -- style に入る値なので値域は下の CHECK でも縛る (整数 0-100 のみ)。
  ADD COLUMN IF NOT EXISTS background_pos_x              smallint,
  ADD COLUMN IF NOT EXISTS background_pos_y              smallint,
  -- Phase 10 (TODO #19, 2.0 (2026-04-28)): per-category Discord role gating.
  -- When NULL or empty array, the category is visible to all guild members.
  -- When non-empty, only users whose `auth.users.app_metadata.discord_roles`
  -- contains at least one of these IDs can see / open the category.
  -- Role IDs are Discord snowflakes (text) fetched via the bot from
  -- `GET /guilds/{id}/roles` and selected in the category edit dialog.
  -- NOTE (2026-06-11 audit): this gating is APPLICATION-LAYER ONLY (a UI
  -- show/hide convenience), NOT a security boundary. SELECT is open to anon
  -- on every table (single-tenant trust model, see file header), so anyone
  -- with the public anon key can read role-gated categories' rows + child
  -- content directly via REST/Realtime, bypassing the app-layer filter. Do
  -- NOT store group-internal secrets in role-gated categories. Making this a
  -- real boundary requires RLS role conditions (a partial walk-back of the
  -- "SELECT open to anon" design).
  ADD COLUMN IF NOT EXISTS required_role_ids             text[],
  -- Phase 11 (TODO #26, 2.1 (2026-04-29)): free-form 説明文 (description)。
  -- 例: 「絶バハムート討滅戦 — TODO」「LH 級零式 — 8 月から練習開始」。
  -- カテゴリ詳細ページのヘッダー下に短文として表示。
  ADD COLUMN IF NOT EXISTS description                   text,
  -- Phase 11 (TODO #25, 2.1 (2026-04-29)): 手動入力のクリアまでの累計時間。
  -- 動画 duration_seconds が NULL のままで自動計算が成立しない場合の
  -- 上書き値。`Hourglass` 表示は `manual_time_to_clear_seconds ?? 自動計算`
  -- の優先度で参照する。
  ADD COLUMN IF NOT EXISTS manual_time_to_clear_seconds  integer,
  -- Phase 12 (TODO #45, 2.1 (2026-04-29)): FFLogs auto-link 用カスタム
  -- マッチワード。CONTENT_GROUPS の標準キーワード (例: 「ライトヘビー級」
  -- 「M3S」「LH 級」) でも分類できないユーザー独自の report タイトル
  -- (例: 「4 層しょーか」「LH しょか」「練習会」) を強制マッチさせる
  -- ためのエスケープ弁。配列内のいずれかの文字列が report の
  -- title / zoneName に含まれていれば、cross-group reject を override
  -- して score=0 (確信マッチ) として扱う。部分一致 + 大文字小文字無視。
  -- 空配列 / NULL = 従来挙動。
  ADD COLUMN IF NOT EXISTS fflogs_match_keywords         text[],
  -- Phase 13 (2.1 (2026-05-13)): Discord 取り込みフィルタキーワード。
  -- カテゴリごとに kind 別 (video / strategy) で別配列。Discord メッセージ本文
  -- (m.content) または抽出 URL のどちらかに、配列内のいずれかが (大小無視・
  -- 部分一致) 含まれている投稿だけを取り込む OR マッチ。
  -- 空配列 / NULL = フィルタ無効 = 従来通り全件取り込み (後方互換)。
  -- video ch では「クリア / 軽減 / 解説」、strategy ch では「軽減 / ロット /
  -- 動き」など、ch ごとのノイズ排除のために用途を分けて使う。
  ADD COLUMN IF NOT EXISTS discord_video_filter_keywords    text[],
  ADD COLUMN IF NOT EXISTS discord_strategy_filter_keywords text[],
  -- Phase 14 (2.x, 2026-05-13): 攻略リンクのサムネイル表示 ON/OFF。
  -- false (default) で従来通り / 既存挙動と同じカードレイアウト。
  -- true にすると category_links.thumbnail_url が NULL でない攻略リンクの
  -- カード上部に og:image / YouTube oEmbed thumbnail を表示する。
  -- カテゴリ単位設定 (全閲覧者で共有)。動画 (kind=video) には影響しない。
  ADD COLUMN IF NOT EXISTS show_strategy_thumbnails boolean NOT NULL DEFAULT false,
  -- Phase 17 (2026-05-13): カテゴリカードから category 詳細を開いた時に
  -- 最初に着地する SubTab。カテゴリごとに「軽減表 / ロット / 攻略情報 /
  -- 動画 / マクロ」のいずれかを既定にできる。default は従来挙動の mitigation。
  ADD COLUMN IF NOT EXISTS default_tab text NOT NULL DEFAULT 'mitigation',
  -- Phase 17 (2026-05-13): SubTabs の表示 ON/OFF と任意ラベル上書き。構造は
  --   `{<tabId>: {enabled?: boolean, label?: string|null}}`
  -- key 未指定 / object 未指定 → enabled=true、label はデフォルトを使用
  -- (後方互換)。空 jsonb (= '{}') が default なので新規カテゴリは従来通り
  -- 全タブ表示 + デフォルトラベルになる。
  ADD COLUMN IF NOT EXISTS tab_config jsonb NOT NULL DEFAULT '{}'::jsonb;

-- ---- W-33 ① (2026-09-07): 難易度軸と進行モデルを名前から切り離す --------
--
-- 練習ログはこれまで **カテゴリ名の文字列マッチ**だけで挙動を決めていた
-- (`isUltimateContent` → フェーズ管理 / `isSavageContent` → 4 層構成)。
-- 8.0「白銀のワンダラー」(2027-01) はノーマルと零式の中間の新難易度が入り、
-- 2026-09 時点で **正式名称が未発表** (調査ノート第 4 回 5-2)。名前が
-- 分からないものは辞書に足せないので、新難易度のカテゴリを作った瞬間に
-- 表示が崩れる。
--
-- 対策は **enum を増やさず設定値で吸収する** (調査ノートの W-33 の判断):
--   difficulty_label … 表示用の自由記述 (「零式」「絶」「新難易度 (仮)」)。
--                      空なら従来どおり名前から推測して出す。
--   progress_model   … 'auto' (名前から推測 = 従来) / 'floors' / 'phases'。
-- 8.0 の名前が判明したら content-groups.ts の辞書に足せば 'auto' で通る。
ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS difficulty_label text,
  ADD COLUMN IF NOT EXISTS progress_model text NOT NULL DEFAULT 'auto';

ALTER TABLE public.categories
  DROP CONSTRAINT IF EXISTS categories_progress_model_check;
ALTER TABLE public.categories
  ADD CONSTRAINT categories_progress_model_check
  CHECK (progress_model IN ('auto','floors','phases'));

ALTER TABLE public.categories
  DROP CONSTRAINT IF EXISTS categories_difficulty_label_sane;
ALTER TABLE public.categories
  ADD CONSTRAINT categories_difficulty_label_sane
  CHECK (
    difficulty_label IS NULL
    OR (char_length(difficulty_label) <= 24 AND difficulty_label !~ '[[:cntrl:]]')
  ) NOT VALID;

-- default_tab の値域を新規追加時に絞っておく (今後タブが増えたら CHECK を
-- 拡張する)。既存行 ('mitigation' default) は当該制約を満たす。
ALTER TABLE public.categories
  DROP CONSTRAINT IF EXISTS categories_default_tab_check;
ALTER TABLE public.categories
  ADD CONSTRAINT categories_default_tab_check
  CHECK (default_tab IN ('mitigation','loot','strategy','videos','macros','logs'));

-- 背景画像の焦点 (2026-09-03) は 0-100 の整数のみ。NULL は「未設定 = 中央」。
ALTER TABLE public.categories
  DROP CONSTRAINT IF EXISTS categories_background_pos_check;
ALTER TABLE public.categories
  ADD CONSTRAINT categories_background_pos_check
  CHECK (
    (background_pos_x IS NULL OR background_pos_x BETWEEN 0 AND 100)
    AND (background_pos_y IS NULL OR background_pos_y BETWEEN 0 AND 100)
  ) NOT VALID;

-- 2026-12-23 (L-27): 位置が 0・0 (左上) で入った行を、**一度だけ**「未設定 = 中央」へ戻す。
--
-- 9/3 からこの日まで、画面が「未設定」を 0・0 と読んでいて、コンテンツの編集を保存する
-- たびに、位置を決めていない行へ 0・0 が入っていた。わざと左上にした行とは見分けが
-- 付かないので、横も縦もちょうど 0 の行を全部戻す (利用者の決定)。
--
-- 直した後は 0・0 をわざと選べるので、流すのは 1 回だけにする。印は列のコメントに
-- 持つ (app_settings に置くと「全データ初期化」で消え、次の適用でもう一度戻してしまう)。
DO $$
DECLARE
  c_done CONSTANT text := '2026-12-23: 0・0 の行を未設定へ戻した (L-27)';
  v_note text;
  v_rows integer;
BEGIN
  SELECT col_description(a.attrelid, a.attnum) INTO v_note
    FROM pg_attribute a
   WHERE a.attrelid = 'public.categories'::regclass
     AND a.attname = 'background_pos_x';
  IF strpos(coalesce(v_note, ''), c_done) > 0 THEN
    RETURN;
  END IF;

  UPDATE public.categories
     SET background_pos_x = NULL, background_pos_y = NULL
   WHERE background_pos_x = 0 AND background_pos_y = 0;
  GET DIAGNOSTICS v_rows = ROW_COUNT;

  EXECUTE format('COMMENT ON COLUMN public.categories.background_pos_x IS %L', c_done);
  RAISE NOTICE '[bg-pos] 左上 (0・0) で入っていた % 行を、未設定 (中央) へ戻しました', v_rows;
END $$;

-- 2026-10-02: 動画を取り込む YouTube の再生リスト (実機要望)。
-- 限定公開の動画はチャンネルの動画一覧・検索に出ない (YouTube ヘルプの公開
-- 設定の表) が、再生リストには載る。admin が登録した再生リストを毎晩の
-- 取り込み (Discord 取り込みと同じ cron) と設定の「今すぐ取り込む」で
-- YouTube Data API から読む (`src/lib/server/youtube-playlist-import.ts`、
-- `YOUTUBE_API_KEY`)。値は再生リスト ID (`PL…`) の配列で、URL からの
-- 切り出しと形の検査は `src/lib/youtube-playlist.ts`。NULL = 取り込まない。
-- 上限の 10 は `YOUTUBE_PLAYLIST_MAX` と同じ値。
ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS youtube_playlist_ids text[];

ALTER TABLE public.categories
  DROP CONSTRAINT IF EXISTS categories_youtube_playlist_ids_sane;
ALTER TABLE public.categories
  ADD CONSTRAINT categories_youtube_playlist_ids_sane
  CHECK (
    youtube_playlist_ids IS NULL
    OR cardinality(youtube_playlist_ids) <= 10
  ) NOT VALID;

-- NOTE: category_links / schedule_past_sessions の logs_url_source ALTER
-- は、それぞれ該当 CREATE TABLE 直後に移動済 (新規 fork で table 未作成
-- 時に ALTER が失敗するのを回避、TODO #8 fix, 2.1 (2026-05-01))。

CREATE INDEX IF NOT EXISTS categories_sort_order_idx
  ON public.categories(sort_order);

DROP TRIGGER IF EXISTS set_updated_at_categories ON public.categories;
CREATE TRIGGER set_updated_at_categories
  BEFORE UPDATE ON public.categories
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---- 2b. category_links (strategy links + videos) ----------------------

CREATE TABLE IF NOT EXISTS public.category_links (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id uuid NOT NULL REFERENCES public.categories(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('strategy','video')),
  title       text NOT NULL,
  url         text NOT NULL,
  description text,
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Phase 4.1: track origin so the UI can mark Discord-imported entries.
ALTER TABLE public.category_links
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'manual'
    CHECK (source IN ('manual','discord'));

-- 2026-10-02: YouTube の再生リストから取り込んだ動画は source = 'youtube'。
-- 上の列の CHECK は列と一緒に作られた名前の無い制約なので、名前を決め打ち
-- せずに「source 列だけを参照する CHECK」を pg_constraint の conkey (参照
-- している列の番号) で探して外し、名前を付けて足し直す。本番 / demo / fork
-- で自動の名前が違っていても、制約の書き出し形に関係なく置き換わる。
-- `logs_url_source` は別の列なので巻き込まない。
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT con.conname
      FROM pg_constraint con
      JOIN pg_attribute att
        ON att.attrelid = con.conrelid
       AND att.attnum = ANY (con.conkey)
     WHERE con.conrelid = 'public.category_links'::regclass
       AND con.contype = 'c'
       AND att.attname = 'source'
       AND cardinality(con.conkey) = 1
  LOOP
    EXECUTE format('ALTER TABLE public.category_links DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE public.category_links
  ADD CONSTRAINT category_links_source_check
  CHECK (source IN ('manual','discord','youtube'));

-- Phase 4.3: optional secondary URL — used by videos to link to the
-- corresponding FFLogs report (or any related external page).
ALTER TABLE public.category_links
  ADD COLUMN IF NOT EXISTS logs_url text;

-- Phase 4.5: video duration in seconds. Auto-fetched from YouTube on
-- insert (HTML scrape) or manually filled. Used to compute the
-- cumulative "practice time" total per category.
ALTER TABLE public.category_links
  ADD COLUMN IF NOT EXISTS duration_seconds integer;

-- Phase 4.6: original post timestamp distinct from `created_at`
-- (which is the row insert time). Discord-imported rows store the
-- message timestamp here; YouTube-sourced rows fall back to the
-- video's upload date. Used by first-clear detection so a single
-- batch import doesn't end up giving every category the same date.
ALTER TABLE public.category_links
  ADD COLUMN IF NOT EXISTS posted_at timestamptz;

-- 2.1 (2026-04-30) TODO #47: per-link favorite flag. Lets the videos page
-- expose a "★お気に入りのみ" filter and a star toggle on each card.
-- Strategy links don't surface this in the UI yet but the column lives
-- on the shared table for symmetry.
ALTER TABLE public.category_links
  ADD COLUMN IF NOT EXISTS is_favorite boolean NOT NULL DEFAULT false;

-- Phase 8.1 (1.9.10): track whether category_links.logs_url was set by
-- automated FFLogs sync ('auto') or by manual user edit ('manual'). This
-- lets the sync re-run safely: only 'auto' values are wiped before
-- re-matching, while user-curated 'manual' overrides are preserved.
ALTER TABLE public.category_links
  ADD COLUMN IF NOT EXISTS logs_url_source text NOT NULL DEFAULT 'manual';
ALTER TABLE public.category_links
  DROP CONSTRAINT IF EXISTS category_links_logs_url_source_check;
ALTER TABLE public.category_links
  ADD CONSTRAINT category_links_logs_url_source_check
  CHECK (logs_url_source IN ('auto','manual'));

-- Phase 14 (2.x, 2026-05-13): 攻略リンクのサムネイル URL。
-- 新規追加時に server-side で og:image (kind=strategy のみ) または YouTube
-- oEmbed の thumbnail_url を取得して保存。NULL のままでも登録は妨げない
-- (Discord cron 取り込み・既存行は backfill しない)。video の表示は従来通り
-- youtubeThumbnailUrl(ytId) を使うので、このカラムは現状 strategy 用。
ALTER TABLE public.category_links
  ADD COLUMN IF NOT EXISTS thumbnail_url text;

-- Phase 15 (2.x, 2026-05-13): kind=image を追加。攻略タブで画像
-- (Supabase Storage アップロード or 外部 URL) を直接貼れるようにするための拡張。
-- インライン CHECK 制約 (CREATE TABLE 時に postgres が自動命名) を一旦
-- 落として、image を含む新制約で再定義する冪等パターン。既存行の値は
-- ('strategy','video') のみなので、新制約適用時の violate は発生しない。
-- Phase 16 (2026-05-13): kind=gphoto も追加 (Google フォト共有アルバム展開)。
ALTER TABLE public.category_links
  DROP CONSTRAINT IF EXISTS category_links_kind_check;
ALTER TABLE public.category_links
  ADD CONSTRAINT category_links_kind_check
  CHECK (kind IN ('strategy','video','image','gphoto'));

CREATE INDEX IF NOT EXISTS category_links_category_kind_idx
  ON public.category_links(category_id, kind, sort_order);

-- 2026-07-12 監査 B-1: kind 先頭の複合 index。TOP 描画の
-- buildSessionVideoLinkMap (kind='video' + posted_at 範囲 or IS NULL) と
-- 日次 fflogs-sync の対象抽出 (kind='video' + logs_url IS NULL) は
-- category_id で絞らないため、上の (category_id, kind, ...) 複合では効かず
-- 最大成長テーブルを seq scan していた。`.or(and(gte,lte),is.null)` は
-- BitmapOr で範囲枝 / NULL 枝の両方に本 index が使える。
CREATE INDEX IF NOT EXISTS category_links_kind_posted_at_idx
  ON public.category_links(kind, posted_at);
-- 2026-10-01 監査 (cron / DB の Low): FFLogs 同期のリンク段は毎回
-- 「auto で付いた logs_url を消す」UPDATE (`logs_url_source = 'auto' AND
-- logs_url IS NOT NULL`) を走らせ、毎晩この表を全件走査していた。対象行
-- だけの部分索引にする (manual / 未リンクの行は載らないので小さい)。
CREATE INDEX IF NOT EXISTS category_links_auto_logs_idx
  ON public.category_links(id)
  WHERE logs_url_source = 'auto' AND logs_url IS NOT NULL;

-- 2026-10-01 監査 U-7: コンテンツとリンクの文字列に上限を付ける。画面の
-- maxLength・Server Action の検査・DB の CHECK の三層とも上限が無く、巨大な
-- 貼り付けで一覧の行・RSC の転送量・Realtime の配信が膨らんだ。値は
-- `src/lib/text-limits.ts` と同じ (`scripts/check-text-limits.mjs` が突き合わせる)。
-- 自動取り込み (Discord / Google フォト) は保存前に切り詰める。
-- NOT VALID なので既存行は検査しない (書き換えもしない)。
ALTER TABLE public.categories
  DROP CONSTRAINT IF EXISTS categories_text_sane;
ALTER TABLE public.categories
  ADD CONSTRAINT categories_text_sane
  CHECK (
    char_length(name) <= 200
    AND (description IS NULL OR char_length(description) <= 4000)
  ) NOT VALID;
ALTER TABLE public.category_links
  DROP CONSTRAINT IF EXISTS category_links_text_sane;
ALTER TABLE public.category_links
  ADD CONSTRAINT category_links_text_sane
  CHECK (
    char_length(title) <= 1000
    AND char_length(url) <= 4096
    AND (description IS NULL OR char_length(description) <= 4000)
  ) NOT VALID;

-- A-5.1 (2026-06-13): (category_id, kind, url) の UNIQUE 制約。
-- Discord cron 取り込みの dedupe が SELECT→INSERT で非原子的なため、
-- cron × 手動「Import now」の競合で同一 URL が二重挿入され得た
-- (discord-import.ts を upsert(onConflict, ignoreDuplicates) に変更して
-- 原子的に冪等化する。その土台となる制約)。
-- ⚠ UNIQUE は NOT VALID にできず、既存重複があると ADD CONSTRAINT が失敗する。
--   先に重複を 1 行へ圧縮する (各グループで最小 ctid を残す。重複行は
--   category_id/kind/url が同一なので、どの行を残しても参照内容は変わらない)。
--   制約適用後は重複が発生し得ないため、この DELETE は再デプロイ時には 0 行
--   (= 冪等な no-op)。本番では適用時に 1 行のみ圧縮 (asphodelos の手動二重登録)。
DELETE FROM public.category_links a
  USING public.category_links b
 WHERE a.category_id = b.category_id
   AND a.kind        = b.kind
   AND a.url         = b.url
   AND a.ctid        > b.ctid;
ALTER TABLE public.category_links
  DROP CONSTRAINT IF EXISTS category_links_category_kind_url_key;
ALTER TABLE public.category_links
  ADD CONSTRAINT category_links_category_kind_url_key
  UNIQUE (category_id, kind, url);

DROP TRIGGER IF EXISTS set_updated_at_category_links ON public.category_links;
CREATE TRIGGER set_updated_at_category_links
  BEFORE UPDATE ON public.category_links
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---- 2c. category_gphoto_albums (Phase 16, 2026-05-13) ----------------
-- Google フォト共有アルバム URL を 1 件貼ると、アルバム内の全画像を
-- server-side scrape で `lh3.googleusercontent.com` 直リンクとして抽出し、
-- 個別の category_links 行 (kind='gphoto') に展開する。アルバム単位の
-- メタ (タイトル / 最終同期日 / 共有元 URL) はこのテーブルで保持し、
-- 子の category_links 行は gphoto_album_id で参照する。ON DELETE CASCADE
-- でアルバム削除時に子行を一括消去できる。直リンク 1 枚貼り
-- (lh3.googleusercontent.com 直接) は gphoto_album_id=NULL の単独行で扱う。
CREATE TABLE IF NOT EXISTS public.category_gphoto_albums (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id     uuid NOT NULL REFERENCES public.categories(id) ON DELETE CASCADE,
  share_url       text NOT NULL,
  title           text,
  image_count     integer NOT NULL DEFAULT 0,
  last_synced_at  timestamptz,
  sort_order      integer NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS category_gphoto_albums_category_idx
  ON public.category_gphoto_albums(category_id, sort_order);

DROP TRIGGER IF EXISTS set_updated_at_category_gphoto_albums
  ON public.category_gphoto_albums;
CREATE TRIGGER set_updated_at_category_gphoto_albums
  BEFORE UPDATE ON public.category_gphoto_albums
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 子の category_links に album 参照列を追加 (NULL 可)。
-- ON DELETE CASCADE: アルバム削除で子行を 1 query で一括消去する。
ALTER TABLE public.category_links
  ADD COLUMN IF NOT EXISTS gphoto_album_id uuid
    REFERENCES public.category_gphoto_albums(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS category_links_gphoto_album_idx
  ON public.category_links(gphoto_album_id)
  WHERE gphoto_album_id IS NOT NULL;

-- ---- 2d. category_discord_blocklist (2026-06-15) ----------------------
-- Discord 自動取り込み (cron / 手動「Discord 取込」) で **skip する URL** の
-- リスト。動画/攻略リンクを「削除」しても dedup は URL の在不在だけを見るため
-- (discord-import.ts §3)、Discord メッセージが残る限り次の取り込みで復活する。
-- ここに URL を登録すると取り込み処理 (service role) が当該 URL を除外する。
--
-- これは公開コンテンツではない運用情報なので、汎用 RLS ループ (第 7 章、SELECT
-- を anon に全開) には **入れず**、secrets と同様に当章で個別 policy を張る
-- (read/write 共に is_admin claim のみ、anon deny)。取り込み処理は service role
-- で読むため RLS をバイパスする。
CREATE TABLE IF NOT EXISTS public.category_discord_blocklist (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id uuid NOT NULL REFERENCES public.categories(id) ON DELETE CASCADE,
  url         text NOT NULL,
  reason      text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- 同一カテゴリへの同一 URL の重複登録を防ぐ。再デプロイ安全のため
-- DROP IF EXISTS → ADD の対で書く (2b の UNIQUE と同型)。
ALTER TABLE public.category_discord_blocklist
  DROP CONSTRAINT IF EXISTS category_discord_blocklist_category_url_key;
ALTER TABLE public.category_discord_blocklist
  ADD CONSTRAINT category_discord_blocklist_category_url_key
  UNIQUE (category_id, url);

-- 2026-07-12 監査 B-4: 単独 (category_id) index は UNIQUE(category_id, url)
-- の先頭列が包含するため冗長 — 削除 (過去デプロイ分の掃除、再適用は no-op)。
DROP INDEX IF EXISTS public.category_discord_blocklist_category_idx;

ALTER TABLE public.category_discord_blocklist ENABLE ROW LEVEL SECURITY;

-- read/write 共に admin (is_admin claim) のみ。anon は TO 句に含めないので
-- policy にマッチせず 0 行 = deny。service role は RLS bypass = 取り込み処理は
-- 影響を受けない。is_admin 検査式は category_links 等 (第 7 章) と同一。
-- 2026-07-12 監査 B-3: `auth.jwt()` を `(SELECT auth.jwt() ...)` に包み
-- per-row → per-statement 評価 (initPlan キャッシュ、Supabase lint
-- auth_rls_initplan と同型)。意味は等価。
DROP POLICY IF EXISTS category_discord_blocklist_admin_select
  ON public.category_discord_blocklist;
CREATE POLICY category_discord_blocklist_admin_select
  ON public.category_discord_blocklist
  FOR SELECT TO authenticated
  USING ((SELECT public.is_portal_admin()));

DROP POLICY IF EXISTS category_discord_blocklist_admin_insert
  ON public.category_discord_blocklist;
CREATE POLICY category_discord_blocklist_admin_insert
  ON public.category_discord_blocklist
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_portal_admin()));

DROP POLICY IF EXISTS category_discord_blocklist_admin_delete
  ON public.category_discord_blocklist;
CREATE POLICY category_discord_blocklist_admin_delete
  ON public.category_discord_blocklist
  FOR DELETE TO authenticated
  USING ((SELECT public.is_portal_admin()));

-- ---- 3. loot -----------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.loot_items (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id  uuid NOT NULL REFERENCES public.categories(id) ON DELETE CASCADE,
  name         text NOT NULL,
  slot         text,
  sort_order   integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS loot_items_category_idx
  ON public.loot_items(category_id, sort_order);

DROP TRIGGER IF EXISTS set_updated_at_loot_items ON public.loot_items;
CREATE TRIGGER set_updated_at_loot_items
  BEFORE UPDATE ON public.loot_items
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.loot_entries (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  loot_item_id  uuid NOT NULL REFERENCES public.loot_items(id) ON DELETE CASCADE,
  player_name   text NOT NULL,
  status        text NOT NULL DEFAULT '未定'
                CHECK (status IN ('次優先','辞退','取得済','未定')),
  note          text,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS loot_entries_item_idx
  ON public.loot_entries(loot_item_id);

DROP TRIGGER IF EXISTS set_updated_at_loot_entries ON public.loot_entries;
CREATE TRIGGER set_updated_at_loot_entries
  BEFORE UPDATE ON public.loot_entries
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---- 4. mitigation -----------------------------------------------------

CREATE TABLE IF NOT EXISTS public.mitigation_phases (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id  uuid NOT NULL REFERENCES public.categories(id) ON DELETE CASCADE,
  name         text NOT NULL,
  sort_order   integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mitigation_phases_category_idx
  ON public.mitigation_phases(category_id, sort_order);

CREATE TABLE IF NOT EXISTS public.mitigation_entries (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phase_id     uuid NOT NULL REFERENCES public.mitigation_phases(id) ON DELETE CASCADE,
  time_label   text,
  mechanic     text NOT NULL,
  player_name  text,
  skill        text,
  note         text,
  sort_order   integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mitigation_entries_phase_idx
  ON public.mitigation_entries(phase_id, sort_order);

DROP TRIGGER IF EXISTS set_updated_at_mitigation_entries ON public.mitigation_entries;
CREATE TRIGGER set_updated_at_mitigation_entries
  BEFORE UPDATE ON public.mitigation_entries
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---- 5. strategy docs -------------------------------------------------

CREATE TABLE IF NOT EXISTS public.strategy_docs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id     uuid NOT NULL REFERENCES public.categories(id) ON DELETE CASCADE,
  title           text,
  body_md         text NOT NULL DEFAULT '',
  updated_by_name text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS strategy_docs_category_idx
  ON public.strategy_docs(category_id);

DROP TRIGGER IF EXISTS set_updated_at_strategy_docs ON public.strategy_docs;
CREATE TRIGGER set_updated_at_strategy_docs
  BEFORE UPDATE ON public.strategy_docs
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---- 5b. app_settings (shared key/value across all members) -----------

CREATE TABLE IF NOT EXISTS public.app_settings (
  key        text PRIMARY KEY,
  value      text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS set_updated_at_app_settings ON public.app_settings;
CREATE TRIGGER set_updated_at_app_settings
  BEFORE UPDATE ON public.app_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---- 5c-2. schedule_session_memos (per-date shared notes) ------------
-- Free-form notes attached to a particular session (keyed by rawDate
-- so the same key joins both live character-sheets data and the
-- snapshot table). Multiple memos per date, all visible to every
-- viewer (read は authenticated 全員。公開デモのみ anon も)。
-- 書込は所有者モデル (2026-09-09、7a-2): 非 admin は `author_user_id` が
-- 自分の行だけを INSERT / UPDATE / DELETE でき、admin は全行を触れる。
-- 例外として所有者不明 (`author_user_id IS NULL`、2026-09-09 より前の行) は
-- メンバー全員が DELETE だけできる (L-18 のユーザー決定)。
-- 2026-10-01: 以前ここに残っていた「所有者カラムを持たない共有メモ /
-- 全員編集可」は 7a-2 の所有者化より前の説明だった (監査 Info-1)。

CREATE TABLE IF NOT EXISTS public.schedule_session_memos (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  raw_date    text NOT NULL,
  body        text NOT NULL,
  author_name text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS schedule_session_memos_date_idx
  ON public.schedule_session_memos(raw_date, created_at);

-- TODO #92 / 2026-08-05 監査 M-1 (2026-09-09 にユーザー決定で保留解除):
-- **メモに所有者を持たせる。**
--
-- それまでは 7a-2 の member policy が `USING (true)` で、**非 admin メンバー
-- 1 人が PostgREST 直叩き 1 リクエストで全メモを削除・改竄できた**
-- (`DELETE /rest/v1/schedule_session_memos?id=neq.<uuid>`。ローカル PG16 で
-- 3 件全消しを実測再現)。UI は 1 件ずつしか消せないので誰がやったかも残らない。
-- Supabase の advisor も同じ箇所を `rls_policy_always_true` として警告した。
--
-- ⚠ **`author_name` は所有者ではない。** あれは localStorage 由来の表示名で、
-- 誰でも好きな名前を書ける。所有者判定に使ってはいけない。
--
-- ⚠ 値は **Discord ID** (`app_metadata.discord_id`)。この repo の本人判定は
-- 全部これで、7a の出欠 self-row policy と同じキーになる。
--
-- ⚠ DEFAULT に **subquery は書けない**ので `auth.jwt()` を直接呼ぶ
-- (ポリシー側は `(SELECT auth.jwt())` に包む — lint auth_rls_initplan)。
-- これで client は列を送らなくても自分の ID が入る。送ってきた場合も
-- INSERT の WITH CHECK が自分の ID 以外を弾く。
ALTER TABLE public.schedule_session_memos
  ADD COLUMN IF NOT EXISTS author_user_id text
  DEFAULT (auth.jwt() -> 'app_metadata' ->> 'discord_id');
-- ⚠ **既存行は NULL のまま**。埋め戻しはしない — `author_name` から
-- 推測すると別人の物を渡す危険がある。NULL の行は **編集も削除も admin
-- だけ** (2026-10-02 のユーザー決定で、L-18 で開けていた「削除はログイン
-- 済みメンバーなら誰でも」を閉じた。監査 S-10。下の 7a-2 参照)。
CREATE INDEX IF NOT EXISTS schedule_session_memos_author_idx
  ON public.schedule_session_memos(author_user_id);

-- 2026-07-12 監査 B-5: 本テーブルは 7a-2 の member policy で **非 admin の
-- authenticated 全員が INSERT/UPDATE 可能** なのに length CHECK が無く、
-- PostgREST 直叩きで巨大 body / 異常 author_name を注入できた
-- (category_macros / recruitment_templates の監査 #253 と同クラスの残存)。
-- body はメモ本文で改行を含むため長さのみ、author_name は単一行の表示名
-- なので制御文字も弾く。
--
-- ⚠ NOT VALID は既存行の一括検証をスキップするだけで、その行を **次に
-- UPDATE する時には CHECK が効く**。違反 legacy 行が残っていると
-- 無関係なカラムだけの UPDATE (例: update_native_placeholder_raid_times の
-- memo raw_date 同期) が失敗し RPC 全体を abort しうる。ADD の前に
-- 一回きりの丸め cleanup を入れる (A-5.1 の dedupe DELETE と同じ先例。
-- 通常は WHERE で 0 行 = 冪等 no-op、違反行があるときだけ丸める)。
UPDATE public.schedule_session_memos
   SET body = left(body, 4000)
 WHERE char_length(body) > 4000;
UPDATE public.schedule_session_memos
   SET author_name = left(regexp_replace(author_name, '[[:cntrl:]]', '', 'g'), 100)
 WHERE char_length(author_name) > 100 OR author_name ~ '[[:cntrl:]]';
ALTER TABLE public.schedule_session_memos
  DROP CONSTRAINT IF EXISTS schedule_session_memos_text_sane;
-- 2026-10-01 監査 S-3: raw_date にも長さと制御文字の制約を足す。非 admin
-- メンバーが自分名義で INSERT できる列なのに制約が無く、数 MB の raw_date を
-- 入れると全員の TOP (SSR の全件取得) と Realtime の配信が膨らんだ。
-- 実際の値は `YYYY/MM/DD(曜) HH:MM~HH:MM` で 30 字弱。
-- ⚠ body / author_name と違って既存行を切り詰めない — raw_date は日程と
-- メモを結ぶキーで、切ると結び付きが外れる。NOT VALID なので既存行は
-- そのまま残り、新しい書き込みだけを検査する。
ALTER TABLE public.schedule_session_memos
  ADD CONSTRAINT schedule_session_memos_text_sane
  CHECK (
    char_length(body) <= 4000
    AND char_length(author_name) <= 100
    AND author_name !~ '[[:cntrl:]]'
    AND char_length(raw_date) <= 64
    AND raw_date !~ '[[:cntrl:]]'
  ) NOT VALID;

-- 2026-09-07 (UI-3): 重要度。日付メモが平坦な時系列で「今夜必ず直すこと」と
-- 「参考情報」が同じ見た目で並んでいたので、3 段階のラベルを付けて並び替え /
-- 絞り込みできるようにする (調査ノート第 4 回 8-3 UI-3)。
--
-- 既定は 'none' (未設定)。既存メモに後から 'medium' を割り当てると、ただの
-- 連絡が全部「注意」の色で並んで色の意味が薄れる。重要度は付けたい人が
-- 付けるものにして、付いていないメモは今までと同じ見た目のままにする。
ALTER TABLE public.schedule_session_memos
  ADD COLUMN IF NOT EXISTS severity text NOT NULL DEFAULT 'none';
-- 想定外の値が入った行があれば既定へ丸めてから CHECK を張る (text_sane の
-- 先例と同じ順。通常は 0 行 = 冪等 no-op)。
UPDATE public.schedule_session_memos
   SET severity = 'none'
 WHERE severity NOT IN ('none', 'major', 'medium', 'minor');
ALTER TABLE public.schedule_session_memos
  DROP CONSTRAINT IF EXISTS schedule_session_memos_severity_valid;
ALTER TABLE public.schedule_session_memos
  ADD CONSTRAINT schedule_session_memos_severity_valid
  CHECK (severity IN ('none', 'major', 'medium', 'minor')) NOT VALID;

DROP TRIGGER IF EXISTS set_updated_at_schedule_session_memos
  ON public.schedule_session_memos;
CREATE TRIGGER set_updated_at_schedule_session_memos
  BEFORE UPDATE ON public.schedule_session_memos
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 2026-10-02 監査 S-3 の残り: **1 人が 1 つの日付に作れるメモは 10 件まで**
-- (ユーザー決定)。非 admin メンバーが自分名義で INSERT できる表なので、
-- 1 人が大量に入れると全員の TOP (SSR の全件取得) と Realtime の配信が
-- 膨らむ。RLS では行数を縛れないのでトリガーで弾く。値は
-- `src/lib/memo-permissions.ts` の `MEMO_PER_DATE_LIMIT` と同じ
-- (`scripts/check-memo-permissions.mjs` が突き合わせる)。
--
-- - **作るときだけ** 数える。日付の付け替え (`update_native_placeholder_raid_times`
--   が予定の日時の変更に合わせて raw_date をまとめて書き換える) を止めない
-- - 所有者不明の行 (author_user_id IS NULL。移行前の行・seed・メンバー削除で
--   外した行) は数えない
-- - 同時に投げられた INSERT で 1 件越えないよう、同じ人・同じ日付の作成は
--   トランザクションの間だけ 1 件ずつにする (advisory lock)
-- - 弾くときは `memo_limit_per_date` を返す。画面はこの語で見分けて説明を
--   出す (`schedule-memos-client.ts`)
--
-- 2026-10-07 セキュリティ精査 M-3 / S-11 の迂回: 上の「作るときだけ」を、
-- ブラウザから直接書いた UPDATE (PostgREST の authenticated) にも広げる。
-- 画面は本文・表示名・重要度しか書き換えないが、REST を直接叩くと
-- - 作ったメモの日付を付け替えて、1 つの日付に 11 件以上並べられた
-- - どの日程にも無い日付で 10 件ずつ作り続けられ、全員の TOP が膨らんだ
-- - admin が所有者 (author_user_id) を他人に付け替えられた (S-11 の迂回)
-- ので、ブラウザからの書き込みに限って
-- - 所有者の付け替えは拒否する (`memo_author_immutable`)
-- - 日付を付け替えたら、移った先の日付で 10 件の確認をする
-- - 1 人あたりの総数 300 件・本文の合計 20 万字を超える作成・書き換えは拒否する
--   (`memo_limit_total`。値は `memo-permissions.ts` と同じ)
-- 予定の日時の変更に合わせて日付をまとめて書き換える関数
-- (`update_native_placeholder_raid_times`、SECURITY DEFINER = current_user が
-- 関数の所有者) と、データの取り込み (service role) は従来どおり対象外。
--
-- 2026-12-08 精査 RB-2: ブラウザからの書き込みでは **作成日時 (`created_at`)
-- を DB が決める。** メモは作成日時の古い順に並ぶので、REST を直接叩いて
-- `created_at` を 1970 年などにすると、どうでもよいメモを先頭に固定できた。
-- INSERT は now() に置き換え、UPDATE は元の値に戻す (UPDATE で作成日時だけを
-- 書き換えた場合もトリガーが走るよう、下の列の一覧に `created_at` を足した)。
-- データの取り込み (service role) は書き出した作成日時をそのまま戻せるよう
-- 対象外のまま。
--
-- 2026-12-23: **外部連携からの追加 (`add_schedule_memo_from_api`) にも、1 人あたりの
-- 総数・合計文字数の上限を掛ける。** 外部連携は service role で書くので、上の
-- 「ブラウザからの書き込み」に当たらず、総数の上限だけ効いていなかった。取り込みと
-- 見分けるため、下の関数が取引の間だけ印 (`app.memo_from_api`) を立てる。
CREATE OR REPLACE FUNCTION public.schedule_session_memos_enforce_limit()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
DECLARE
  n integer;
  total_count integer;
  total_chars bigint;
  -- ブラウザから直接書いたとき。関数 (DEFINER) の中と取り込み (service role) は別のロール。
  from_client boolean := current_user = 'authenticated';
  -- 外部連携の API から足したとき (`add_schedule_memo_from_api` が立てる印)。
  from_api boolean := coalesce(current_setting('app.memo_from_api', true), '') = 'on';
BEGIN
  -- RB-2: 作成日時はブラウザに決めさせない (取り込みは対象外)。
  IF from_client THEN
    IF TG_OP = 'INSERT' THEN
      NEW.created_at := now();
    ELSE
      NEW.created_at := OLD.created_at;
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NOT from_client THEN
      RETURN NEW;
    END IF;
    IF NEW.author_user_id IS DISTINCT FROM OLD.author_user_id THEN
      RAISE EXCEPTION 'memo_author_immutable'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.raw_date IS NOT DISTINCT FROM OLD.raw_date
       AND length(coalesce(NEW.body, '')) <= length(coalesce(OLD.body, '')) THEN
      RETURN NEW;
    END IF;
  END IF;
  IF NEW.author_user_id IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(
    hashtextextended('schedule_session_memos:' || NEW.author_user_id || ':' || NEW.raw_date, 0)
  );
  IF TG_OP = 'INSERT' OR NEW.raw_date IS DISTINCT FROM OLD.raw_date THEN
    SELECT count(*) INTO n
      FROM public.schedule_session_memos
     WHERE author_user_id = NEW.author_user_id
       AND raw_date = NEW.raw_date
       -- 2026-10-07: 上書きになる行自身は数えない (取り込みの上書き付き INSERT でも
       -- INSERT 前のトリガーが走るので、10 件ある日付の行を取り込み直すと弾いていた)。
       AND id <> NEW.id;
    IF n >= 10 THEN
      RAISE EXCEPTION 'memo_limit_per_date'
        USING ERRCODE = 'check_violation', DETAIL = 'limit=10';
    END IF;
  END IF;
  IF from_client OR from_api THEN
    PERFORM pg_advisory_xact_lock(
      hashtextextended('schedule_session_memos:' || NEW.author_user_id, 0)
    );
    SELECT count(*), coalesce(sum(length(body)), 0)
      INTO total_count, total_chars
      FROM public.schedule_session_memos
     WHERE author_user_id = NEW.author_user_id
       AND id <> NEW.id;
    IF (TG_OP = 'INSERT' AND total_count >= 300)
       OR total_chars + length(coalesce(NEW.body, '')) > 200000 THEN
      RAISE EXCEPTION 'memo_limit_total'
        USING ERRCODE = 'check_violation', DETAIL = 'limit=300,chars=200000';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS schedule_session_memos_limit
  ON public.schedule_session_memos;
CREATE TRIGGER schedule_session_memos_limit
  BEFORE INSERT OR UPDATE OF raw_date, author_user_id, body, created_at
  ON public.schedule_session_memos
  FOR EACH ROW EXECUTE FUNCTION public.schedule_session_memos_enforce_limit();

-- 2026-12-23: 外部連携 (`POST /api/v1/memos`) の書き込み口。メモを 1 件足すだけの
-- 関数で、上のトリガーに「外部連携から」と伝える印を、この取引の間だけ立てる
-- (直接 INSERT すると取り込みと見分けられず、総数の上限が掛からない)。
-- 呼べるのは service role (`src/app/api/v1/memos/route.ts`) だけ。
CREATE OR REPLACE FUNCTION public.add_schedule_memo_from_api(
  p_raw_date       text,
  p_body           text,
  p_author_name    text,
  p_author_user_id text
)
RETURNS public.schedule_session_memos
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
DECLARE
  created public.schedule_session_memos;
BEGIN
  -- 数える相手が決まらない追加は受けない (NULL だと誰の上限にも数えられない)。
  IF p_author_user_id IS NULL OR p_author_user_id = '' THEN
    RAISE EXCEPTION 'memo_author_required'
      USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.memo_from_api', 'on', true);
  INSERT INTO public.schedule_session_memos (raw_date, body, author_name, author_user_id)
  VALUES (p_raw_date, p_body, p_author_name, p_author_user_id)
  RETURNING * INTO created;
  PERFORM set_config('app.memo_from_api', '', true);
  RETURN created;
END
$fn$;

REVOKE EXECUTE ON FUNCTION
  public.add_schedule_memo_from_api(text, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.add_schedule_memo_from_api(text, text, text, text)
  TO service_role;

-- ---- 5d-pre. category_macros (in-game text macros per category) ------
-- FF14 chat-window macros (`/p ...` / `/say ...` style payloads) that
-- a group typically posts during a fight to coordinate calls. Modeled
-- per category so each content's macros stay scoped to its tab.

CREATE TABLE IF NOT EXISTS public.category_macros (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id uuid NOT NULL REFERENCES public.categories(id) ON DELETE CASCADE,
  label       text NOT NULL DEFAULT '',
  body        text NOT NULL,
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS category_macros_category_idx
  ON public.category_macros(category_id, sort_order);

DROP TRIGGER IF EXISTS set_updated_at_category_macros
  ON public.category_macros;
CREATE TRIGGER set_updated_at_category_macros
  BEFORE UPDATE ON public.category_macros
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 監査バッチC #14 (2026-06-24): body は UI に大きく表示される領域で、admin
-- 信頼モデル下でも巨大ペイロード / 異常長を防ぐため length CHECK を入れる
-- (native_schedule_attendances の symbol/comment と同方針)。⚠ body は FF14
-- チャットマクロ (/p ... の複数行) で改行を含むため、制御文字は弾かず長さのみ
-- 制限する。label は短い単一行のサブ名。既存行は満たすが安全のため NOT VALID
-- で追加し新規 write のみ検証する。
ALTER TABLE public.category_macros
  DROP CONSTRAINT IF EXISTS category_macros_text_sane;
ALTER TABLE public.category_macros
  ADD CONSTRAINT category_macros_text_sane
  CHECK (char_length(body) <= 8000 AND char_length(label) <= 200) NOT VALID;

-- UI-7 (2026-09-08): 「採用中」の印。複数のマクロ (層ごと / 攻略サイトごと)
-- が並ぶとき、**うちが使っているのはどれか**が画面から分からなかった
-- (調査ノート第 4 回 8-3 UI-7)。
--
-- ⚠ **1 コンテンツに 1 本だけ**を DB で保証する (部分 UNIQUE index)。
-- 「採用中が 2 本」は表示が壊れるだけでなく、差分表示の基準が決まらない。
-- 切り替えは Server Action が「同カテゴリの他を false → 対象を true」の
-- 順で更新する (逆順だと一瞬 2 本になって index に弾かれる)。
ALTER TABLE public.category_macros
  ADD COLUMN IF NOT EXISTS is_current boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS category_macros_current_uidx
  ON public.category_macros (category_id)
  WHERE is_current;

-- ---- 5d. recruitment_templates (PT募集文 templates, shared) -----------
-- Text templates that get copy-pasted into Discord / FF14 PT-募集 sites.
-- Each template is associated with a category (heavy / cruiser / ...)
-- so the dropdown groups sensibly. Multiple templates per category is
-- expected (e.g. one for each floor 1-4). The optional `label` is a
-- short sub-name within the category — empty when there's only one.

CREATE TABLE IF NOT EXISTS public.recruitment_templates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  label       text NOT NULL DEFAULT '',
  body        text NOT NULL,
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Phase 5b: per-category association.
ALTER TABLE public.recruitment_templates
  ADD COLUMN IF NOT EXISTS category_id uuid
    REFERENCES public.categories(id) ON DELETE SET NULL;

-- Allow empty labels (originally NOT NULL with no default — pre-migration
-- rows are fine since label was always entered, but we want future
-- inserts to be able to omit it).
ALTER TABLE public.recruitment_templates
  ALTER COLUMN label DROP NOT NULL,
  ALTER COLUMN label SET DEFAULT '';

CREATE INDEX IF NOT EXISTS recruitment_templates_sort_idx
  ON public.recruitment_templates(sort_order);
CREATE INDEX IF NOT EXISTS recruitment_templates_category_idx
  ON public.recruitment_templates(category_id);

-- 監査バッチC #14 (2026-06-24): category_macros と同様に body / label の
-- length CHECK。body は募集文で改行を含むため制御文字は弾かず長さのみ。NOT VALID。
ALTER TABLE public.recruitment_templates
  DROP CONSTRAINT IF EXISTS recruitment_templates_text_sane;
ALTER TABLE public.recruitment_templates
  ADD CONSTRAINT recruitment_templates_text_sane
  CHECK (char_length(body) <= 8000 AND char_length(label) <= 200) NOT VALID;

DROP TRIGGER IF EXISTS set_updated_at_recruitment_templates
  ON public.recruitment_templates;
CREATE TRIGGER set_updated_at_recruitment_templates
  BEFORE UPDATE ON public.recruitment_templates
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---- 5c. schedule_past_sessions (Discord-sourced history) -------------
-- Past raid session dates parsed from a Discord notification channel.
-- Useful when character-sheets has aged out old dates but the group
-- still wants a complete historical record. Idempotent: rawDate is the
-- primary key so a re-import won't double-insert.

CREATE TABLE IF NOT EXISTS public.schedule_past_sessions (
  raw_date    text PRIMARY KEY,
  parsed_date timestamptz NOT NULL,
  start_time  text NOT NULL,
  end_time    text NOT NULL,
  day_of_week text NOT NULL,
  source      text NOT NULL DEFAULT 'discord'
              CHECK (source IN ('discord','manual','snapshot')),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS schedule_past_sessions_date_idx
  ON public.schedule_past_sessions(parsed_date DESC);

-- Phase 5: attendance snapshot. Discord-only rows get NULL here; rows
-- created from a character-sheets snapshot store the attendance map +
-- user-name list so we can reconstruct the past detail table even
-- after character-sheets ages the date out.
ALTER TABLE public.schedule_past_sessions
  ADD COLUMN IF NOT EXISTS attendances jsonb,
  ADD COLUMN IF NOT EXISTS user_names jsonb;
-- attendances format: { "Alice": "◯", "Bob": "×", ... }
-- user_names format:  ["Alice","Bob","Charlie", ...] (order = column order)

-- Widen the source CHECK constraint to allow 'snapshot' on existing
-- deployments where the table was created with the old 2-value list.
ALTER TABLE public.schedule_past_sessions
  DROP CONSTRAINT IF EXISTS schedule_past_sessions_source_check;
ALTER TABLE public.schedule_past_sessions
  ADD CONSTRAINT schedule_past_sessions_source_check
  CHECK (source IN ('discord','manual','snapshot'));

-- 2.9 (2026-08-24): 「実施しなかったのに記録された過去日程」を過去ログから
-- 外すための除外マーカー (ユーザー要望: 取り消し忘れで記録された日を消す)。
--
-- なぜ DELETE ではなく列マーカーなのか:
--   (a) 行を消すと `schedule_past_session_logs` の FK ON DELETE CASCADE で
--       手動紐づけした FFLogs URL まで巻き添えになる (再入力でしか復旧不能)
--   (b) 消しても翌日の snapshot cron (21:50 JST) が char-sheets の DECISION 行
--       を再 UPSERT し、Discord 取り込みも同じ raw_date を再 insert しうるため
--       「消したのに翌朝復活する」(category_discord_blocklist を導入したのと
--       同型の問題)。excluded_at は snapshot / import の書き込み payload に
--       含まれないため上書きされず、除外が永続する
--   (c) 解除 (NULL 戻し) で出席スナップショットも FFLogs URL もそのまま復帰
--
-- 表示側は `fetchStoredPastSessions()` が `excluded_at IS NULL` で絞る。
-- 除外された raw_date は「実開催の証拠なし」扱いになるので、char-sheets 由来
-- の過去行も `mergeStoredPastSessions` の verified 判定から落ちて消える。
--
-- native mode (`native_schedule_sessions`) 側は status='CANCELLED' が同じ役割を
-- 果たすため、この列は sync mode 専用。
ALTER TABLE public.schedule_past_sessions
  ADD COLUMN IF NOT EXISTS excluded_at timestamptz;

-- 2026-12-23: どのシートから保存した行か (同期式)。
--
-- 設定では複数のシートを登録して切り替えられるが、主キーの raw_date は日時の文字列
-- だけなので、切り替えた先に同じ日時の行があると、前のシートで開催した日の出欠を
-- 消したり上書きしたりし得た。スナップショットはこの印を見て、自分のシートの行だけを
-- 片付ける (`src/lib/schedule/snapshot-plan.ts`)。
--
-- 値は URL の `key` のハッシュの先頭 16 文字 (`key` はシートを編集できる鍵なので、
-- そのままは入れない)。NULL は、この列ができる前の行と、Discord の取り込み・手で
-- 作った行。過ぎた日の NULL の行は片付けの対象にしない。
ALTER TABLE public.schedule_past_sessions
  ADD COLUMN IF NOT EXISTS sheet_key text;

-- ---- 5d. schedule_past_session_logs (multi-URL per date) ------------
-- TODO #64 (2.1, 2026-05-02 part5): replaces the legacy
-- `schedule_past_sessions.logs_url` (single text) + `logs_url_source`
-- pair with a child table that supports multiple FFLogs URLs per
-- session date. `source` distinguishes 'auto' (inserted by the FFLogs
-- sync action `linkReportsToSessions`) from 'manual' (added via the
-- memo popover editor).
CREATE TABLE IF NOT EXISTS public.schedule_past_session_logs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  raw_date    text NOT NULL
              REFERENCES public.schedule_past_sessions(raw_date)
              ON DELETE CASCADE,
  url         text NOT NULL,
  source      text NOT NULL DEFAULT 'manual'
              CHECK (source IN ('auto','manual')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (raw_date, url)
);
-- 2026-07-12 監査 B-4: 単独 (raw_date) index は UNIQUE(raw_date, url) の
-- 先頭列が包含するため冗長 — 削除 (過去デプロイ分の掃除、再適用は no-op)。
DROP INDEX IF EXISTS public.schedule_past_session_logs_raw_date_idx;

-- One-shot migration: fold legacy logs_url + logs_url_source columns
-- into rows. Idempotent guard via information_schema so re-runs after
-- the column DROP below are safe.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'schedule_past_sessions'
       AND column_name = 'logs_url'
  ) THEN
    INSERT INTO public.schedule_past_session_logs (raw_date, url, source)
    SELECT raw_date, logs_url,
           COALESCE(NULLIF(logs_url_source, ''), 'manual')
      FROM public.schedule_past_sessions
     WHERE logs_url IS NOT NULL
    ON CONFLICT (raw_date, url) DO NOTHING;
  END IF;
END $$;

-- Drop legacy columns + their CHECK constraint. Idempotent.
ALTER TABLE public.schedule_past_sessions
  DROP CONSTRAINT IF EXISTS schedule_past_sessions_logs_url_source_check;
ALTER TABLE public.schedule_past_sessions
  DROP COLUMN IF EXISTS logs_url,
  DROP COLUMN IF EXISTS logs_url_source;

-- ---- 5e. native schedule (TODO #2 phase 1, 2026-05-07) ---------------
-- 自前スケジュール用テーブル。`app_settings.schedule_source_mode='native'`
-- のときだけ参照される (sync='character-sheets', disabled='機能停止')。
-- 設計詳細:
-- - raw_date を sync 互換 format ("YYYY/MM/DD(曜) HH:MM~HH:MM") にして
--   `schedule_session_memos` / `schedule_past_session_logs` を共用可能に。
-- - mode 切替は `app_settings.schedule_source_mode` の 1 行 update のみ。
--   両方のデータは破壊せず残置 (sync↔native 往復で履歴を失わない)。
-- - メンバー識別子は Discord OAuth `app_metadata.discord_id` を採用。
--   portal 内発番は導入しない (= 二重管理の罠を避ける)。
-- - phase 1 では SELECT skeleton のみ実装、INSERT/UPDATE は phase 2 以降。

-- 2026-09-18 (段階 1): 自前スケジュールを **複数持てる**ようにする。
--
-- 段階 1 の切り分け:
--   - セッションと出欠だけスケジュール別 (出欠は session_id 経由で自動的に
--     分かれる)
--   - メンバー / 既定時刻 / 定期枠 / 凡例 / 日付メモ / FFLogs 紐づけ /
--     過去ログは **全スケジュール共通のまま** (日付に紐づくものは共有)
--   - 通知 / 自動確定 / 催促 / 出席サマリーは **表示中のスケジュールのみ**
--     を対象にする (`app_settings.native_schedule_active_id`)
--
-- ⚠ 段階 1 では日付メモが日付単位のままなので、同じ日を 2 つのスケジュール
--    が持つと両方に同じメモが出る。分離は段階 2 の課題。
CREATE TABLE IF NOT EXISTS public.native_schedules (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.native_schedules
  DROP CONSTRAINT IF EXISTS native_schedules_name_sane;
ALTER TABLE public.native_schedules
  ADD CONSTRAINT native_schedules_name_sane
  CHECK (char_length(name) BETWEEN 1 AND 60 AND name !~ '[[:cntrl:]]') NOT VALID;

DROP TRIGGER IF EXISTS set_updated_at_native_schedules
  ON public.native_schedules;
CREATE TRIGGER set_updated_at_native_schedules
  BEFORE UPDATE ON public.native_schedules
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 既存データの受け皿。**固定 UUID** にしてあるのは、この後の
-- 「既存セッションを寄せる」UPDATE と、app_settings の既定値
-- (`native_schedule_active_id`) が同じ値を指せるようにするため。
INSERT INTO public.native_schedules (id, name, sort_order)
VALUES ('00000000-0000-0000-0000-0000000005e1', 'メインスケジュール', 0)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.native_schedule_sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  raw_date      text NOT NULL UNIQUE,
  parsed_date   timestamptz NOT NULL,
  start_time    text,
  end_time      text,
  day_of_week   text NOT NULL,
  status        text NOT NULL DEFAULT 'CANDIDATE'
                CHECK (status IN ('CANDIDATE','DECISION','CANCELLED')),
  note          text,
  created_by_id text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
-- TODO #2 phase 4 (2026-05-08): Vercel cron at-least-once retry の二重投稿を
-- 避けるための dedup 列。POST 成功直後に now() で埋める、cron は IS NULL の
-- 行だけ拾う。手動 button は本列を見ない (admin が再送可能)。
ALTER TABLE public.native_schedule_sessions
  ADD COLUMN IF NOT EXISTS last_notified_at timestamptz;
-- 2.1 (2026-05-12): Default Raid Time 変更が既存 placeholder 行に追従するよう
-- start_time / end_time を NULL 許可に変更。NULL = app_settings の
-- native_schedule_default_{start,end}_time を fallback として使用、NOT NULL
-- = 日個別の override (session-time-edit-popover で UPDATE)。
-- 既存 DB に対しては idempotent (DROP NOT NULL は重複実行で no-op)。
ALTER TABLE public.native_schedule_sessions
  ALTER COLUMN start_time DROP NOT NULL,
  ALTER COLUMN end_time   DROP NOT NULL;
CREATE INDEX IF NOT EXISTS native_schedule_sessions_date_idx
  ON public.native_schedule_sessions(parsed_date DESC);

-- 2026-07-12 監査 B-5: note の app 層 200 字制限
-- (updateNativeScheduleSessionNoteAction) を DB 層でも担保。NOT VALID。
-- ⚠ 違反 legacy 行を後続 UPDATE (last_notified_at 書き込みの通知 cron /
-- status トグル / raw_date 同期 RPC) が abort しうるため、ADD 前に丸める
-- (通常は 0 行 = 冪等)。
UPDATE public.native_schedule_sessions
   SET note = left(note, 200)
 WHERE note IS NOT NULL AND char_length(note) > 200;
ALTER TABLE public.native_schedule_sessions
  DROP CONSTRAINT IF EXISTS native_schedule_sessions_note_sane;
ALTER TABLE public.native_schedule_sessions
  ADD CONSTRAINT native_schedule_sessions_note_sane
  CHECK (note IS NULL OR char_length(note) <= 200) NOT VALID;

-- 2026-09-08 (調査ノート第 4 回 W-18): 有志練習 (任意参加) フラグ。
-- 「参加できる人だけ」の日を公式化するための 1 列で、次の 3 つを外す:
--   1. 自動確定 (native_schedule_auto_confirm) — 全員回答を待つ意味がない
--   2. 未回答の催促 (attendance-reminder) — 任意参加なのにメンションは矛盾
--   3. 出席統計 (W-19) — 母数に入れると「休んだ人」に見えてしまう
-- 既存行は false (= 従来の本活動) なので、未使用のデプロイは挙動が変わらない。
ALTER TABLE public.native_schedule_sessions
  ADD COLUMN IF NOT EXISTS is_optional boolean NOT NULL DEFAULT false;

-- 2026-09-18 (段階 1): 所属スケジュール。
--
-- 手順を 3 つに割っているのは、**既存 DB を壊さずに NOT NULL へ寄せる**ため:
--   1. nullable で列を足す (既存行は NULL)
--   2. 既存行を既定スケジュールへ寄せる (新規デプロイでは 0 行)
--   3. NOT NULL + FK を付ける
-- 何度流しても同じ結果になる (IF NOT EXISTS / DROP ... IF EXISTS)。
ALTER TABLE public.native_schedule_sessions
  ADD COLUMN IF NOT EXISTS schedule_id uuid;
UPDATE public.native_schedule_sessions
   SET schedule_id = '00000000-0000-0000-0000-0000000005e1'
 WHERE schedule_id IS NULL;
ALTER TABLE public.native_schedule_sessions
  ALTER COLUMN schedule_id SET DEFAULT '00000000-0000-0000-0000-0000000005e1';
ALTER TABLE public.native_schedule_sessions
  ALTER COLUMN schedule_id SET NOT NULL;
ALTER TABLE public.native_schedule_sessions
  DROP CONSTRAINT IF EXISTS native_schedule_sessions_schedule_fk;
ALTER TABLE public.native_schedule_sessions
  ADD CONSTRAINT native_schedule_sessions_schedule_fk
  FOREIGN KEY (schedule_id) REFERENCES public.native_schedules(id)
  ON DELETE CASCADE;

-- raw_date の一意性は **スケジュール内**で持つ。別スケジュールが同じ日時を
-- 持つのは正常な状態なので、元の全体 UNIQUE のままだと候補日を追加できない。
-- ⚠ 制約名は CREATE TABLE の `raw_date text NOT NULL UNIQUE` が自動で付けた
--    もの。既に張り替え済みの DB では DROP は no-op。
ALTER TABLE public.native_schedule_sessions
  DROP CONSTRAINT IF EXISTS native_schedule_sessions_raw_date_key;
-- FK 側の索引 (Supabase lint `unindexed_foreign_keys`) もこの index が兼ねる
-- (先頭列が schedule_id)。
CREATE UNIQUE INDEX IF NOT EXISTS native_schedule_sessions_schedule_raw_date_key
  ON public.native_schedule_sessions(schedule_id, raw_date);

DROP TRIGGER IF EXISTS set_updated_at_native_schedule_sessions
  ON public.native_schedule_sessions;
CREATE TRIGGER set_updated_at_native_schedule_sessions
  BEFORE UPDATE ON public.native_schedule_sessions
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.native_schedule_members (
  discord_user_id text PRIMARY KEY,
  display_name    text NOT NULL,
  sort_order      integer NOT NULL DEFAULT 0,
  is_active       boolean NOT NULL DEFAULT true,
  comment         text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
-- W-33 ③ (2026-09-07): メンバー行に DC 表記。
-- 8.0 で Switch 2 版 (2026-08-04 開始) を含むクロスプレイ前提が固まり、
-- 別 DC のメンバーが混在する固定が増えている (調査ノート第 4 回 5-2)。
-- DC 名は運営の再編で増減するので enum にせず自由記述 (20 文字) にする。
ALTER TABLE public.native_schedule_members
  ADD COLUMN IF NOT EXISTS data_center text;
ALTER TABLE public.native_schedule_members
  DROP CONSTRAINT IF EXISTS native_schedule_members_dc_sane;
ALTER TABLE public.native_schedule_members
  ADD CONSTRAINT native_schedule_members_dc_sane
  CHECK (
    data_center IS NULL
    OR (char_length(data_center) <= 20 AND data_center !~ '[[:cntrl:]]')
  ) NOT VALID;

-- W-6 (2026-09-08): 出席の自動突合に使う FFLogs のキャラクター名。
-- ログの参加者名 ↔ メンバーの対応表で、**これだけが名前を持つ列**
-- (突合結果の表は名前を持たない。理由は 6b-9 節)。本人のキャラ名は
-- FFLogs 上で既に公開されている情報で、admin が入力する。
-- 表示名での一致も試すので、表示名 = キャラ名の固定では入力不要。
ALTER TABLE public.native_schedule_members
  ADD COLUMN IF NOT EXISTS fflogs_character_name text;
ALTER TABLE public.native_schedule_members
  DROP CONSTRAINT IF EXISTS native_schedule_members_charname_sane;
-- UI-4 (2026-09-08): メンバーのロール。軽減表のカードを「自分のロールだけ」
-- に絞るために使う (調査ノート第 4 回 8-3 UI-4 の前提だった「ロール」を
-- portal 側に置く最小の形)。
--
-- ⚠ **3 値に固定する。** DC 名 (自由記述) と違い、タンク / ヒーラー / DPS は
-- ゲームの構造で、運営の再編で増減しない。MT/ST/H1/H2/D1〜D4 の細かい
-- 位置は固定ごとの呼び方が違うので**持たない** (シートの列見出しが正)。
ALTER TABLE public.native_schedule_members
  ADD COLUMN IF NOT EXISTS role text;
ALTER TABLE public.native_schedule_members
  DROP CONSTRAINT IF EXISTS native_schedule_members_role_sane;
ALTER TABLE public.native_schedule_members
  ADD CONSTRAINT native_schedule_members_role_sane
  CHECK (role IS NULL OR role IN ('tank', 'healer', 'dps')) NOT VALID;

-- L-8 (2026-09-08): 本人のジョブ。値は **FFLogs 名** (`RedMage` 等) で、
-- 死亡イベントの `job` と同じ体系 (`lib/jobs.ts` / `JOB_ABBR`)。
--
-- なぜ role とは別に持つのか:
--   * 軽減表の担当は**シートのジョブ名の行**に入っているので、列と本人を
--     結ぶキーはジョブ名になる (表示名やロールでは当たらない)。
--   * ロールは**ジョブから導出できる** (`roleOfJob`)。本人に選ばせるのは
--     ジョブだけにして設定を 1 つ減らす。既存の `role` は残し、ジョブが
--     未設定のときの手動指定として使い続ける。
--
-- ⚠ **CHECK でジョブ名を列挙しない。** 拡張でジョブが増えるたびに
-- schema の変更が必要になるのを避ける。妥当性 (既知のジョブか) は
-- アプリ側 (`isJobKey`) で見て、ここは長さと制御文字だけを見る。
ALTER TABLE public.native_schedule_members
  ADD COLUMN IF NOT EXISTS job text;
ALTER TABLE public.native_schedule_members
  DROP CONSTRAINT IF EXISTS native_schedule_members_job_sane;
ALTER TABLE public.native_schedule_members
  ADD CONSTRAINT native_schedule_members_job_sane
  CHECK (
    job IS NULL
    OR (char_length(job) <= 32 AND job ~ '^[A-Za-z]+$')
  ) NOT VALID;

ALTER TABLE public.native_schedule_members
  ADD CONSTRAINT native_schedule_members_charname_sane
  CHECK (
    fflogs_character_name IS NULL
    OR (
      char_length(fflogs_character_name) <= 64
      AND fflogs_character_name !~ '[[:cntrl:]]'
    )
  ) NOT VALID;

-- 2026-10-06: 同期式のシートでの旧名 (最大 5 つ)。スナップショットは、その日に
-- シートにあった名前を鍵に回答を保存する (`schedule_past_sessions.attendances`)。
-- シートの切り替えや改名で名前が変わると、変わる前の日の回答が今のメンバーに
-- 結びつかず「未回答」になっていた (本番: 9/11 まで「Lym」「makiton」、9/18 から
-- 「Lym.sln」「.makiton」)。過去ログの表示と出席サマリーが旧名でも照合する。
-- 既存の行は空の配列で、データは書き換えない。
ALTER TABLE public.native_schedule_members
  ADD COLUMN IF NOT EXISTS schedule_aliases text[] NOT NULL DEFAULT '{}';
ALTER TABLE public.native_schedule_members
  DROP CONSTRAINT IF EXISTS native_schedule_members_aliases_sane;
ALTER TABLE public.native_schedule_members
  ADD CONSTRAINT native_schedule_members_aliases_sane
  CHECK (
    cardinality(schedule_aliases) <= 5
    AND char_length(array_to_string(schedule_aliases, '')) <= 200
    AND array_to_string(schedule_aliases, '') !~ '[[:cntrl:]]'
  ) NOT VALID;

-- 2.1 (2026-05-12) PR3-D: メンバー全体コメント (同期式準拠で 1 メンバー = 1 行)。
-- session ごとの comment (`native_schedule_attendances.comment`) は別概念で
-- 並存する (UI 上は本コメントを優先表示し、attendances.comment は当面 UI 露出なし)。
ALTER TABLE public.native_schedule_members
  ADD COLUMN IF NOT EXISTS comment text;

-- 2026-07-12 監査 B-5: comment は本人 (非 admin) が Server Action 経由で
-- 書ける列。app 層の 500 字制限 (updateNativeScheduleMemberCommentAction) を
-- DB 層でも担保する。attendances.symbol/comment の CHECK (#253) と同方針、
-- NOT VALID で既存行は検証しない。ADD 前の丸めは上記 note と同趣旨
-- (違反行の後続 UPDATE abort を防ぐ、通常 0 行)。
UPDATE public.native_schedule_members
   SET comment = left(comment, 500)
 WHERE comment IS NOT NULL AND char_length(comment) > 500;
ALTER TABLE public.native_schedule_members
  DROP CONSTRAINT IF EXISTS native_schedule_members_comment_sane;
ALTER TABLE public.native_schedule_members
  ADD CONSTRAINT native_schedule_members_comment_sane
  CHECK (comment IS NULL OR char_length(comment) <= 500) NOT VALID;

DROP TRIGGER IF EXISTS set_updated_at_native_schedule_members
  ON public.native_schedule_members;
CREATE TRIGGER set_updated_at_native_schedule_members
  BEFORE UPDATE ON public.native_schedule_members
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---- 5e-2. native_schedule_member_jobs (L-10: ジョブを複数 + コンテンツ別) --
-- 2026-09-09 実機報告「ロールは複数変わることもあるので、コンテンツごとに
-- 変更できたり複数指定できるようにしたい」への対応。
--
-- L-8 (2026-09-08) で入れた `native_schedule_members.job` は **1 人 1 ジョブ**
-- で、固定の実態 (層ごとにジョブを変える / サブジョブも触る) を表せなかった。
--
-- ## 形
--
-- 1 行 = 「この人が、このコンテンツで、このジョブ」。`category_id` が NULL の
-- 行が**既定** (どのコンテンツでも使う) で、あるコンテンツに行があれば
-- **そのコンテンツではそちらだけ**を使う (既定との合併はしない — 「4 層では
-- 暗黒騎士だけ」と言えないと上書きの意味が無い)。
--
-- ⚠ **CHECK でジョブ名を列挙しない。** `native_schedule_members.job` と同じ
-- 理由 (拡張でジョブが増えるたびに schema 変更が要るのを避ける)。妥当性は
-- アプリ側の `isJobKey` で見て、ここは長さと文字種だけを見る。
--
-- ⚠ **一意制約は COALESCE の式インデックスで張る。** 素の
-- `UNIQUE (discord_user_id, category_id, job)` では Postgres が NULL を
-- 互いに異なる値として扱うため、**既定の行だけ重複して入る**。
-- `UNIQUE NULLS NOT DISTINCT` は PG15 以降でしか使えないので、どのバージョン
-- でも同じ意味になる式インデックスにする (NULL を固定の zero UUID に畳む)。
CREATE TABLE IF NOT EXISTS public.native_schedule_member_jobs (
  discord_user_id text NOT NULL
                  REFERENCES public.native_schedule_members(discord_user_id) ON DELETE CASCADE,
  -- NULL = 既定 (どのコンテンツでも)。
  category_id     uuid REFERENCES public.categories(id) ON DELETE CASCADE,
  job             text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.native_schedule_member_jobs
  DROP CONSTRAINT IF EXISTS native_schedule_member_jobs_job_sane;
ALTER TABLE public.native_schedule_member_jobs
  ADD CONSTRAINT native_schedule_member_jobs_job_sane
  CHECK (char_length(job) <= 32 AND job ~ '^[A-Za-z]+$') NOT VALID;
-- ⚠ **主キーを持たせる** (2026-09-09、Supabase lint `no_primary_key`)。
-- 自然キー (本人 + コンテンツ + ジョブ) は `category_id` が NULL 可なので
-- 主キーにできない (NULL を含む列は PK 不可) — 下の式インデックスで一意性を
-- 守り、行の識別子は代理キーにする。
ALTER TABLE public.native_schedule_member_jobs
  ADD COLUMN IF NOT EXISTS id uuid NOT NULL DEFAULT gen_random_uuid();
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.native_schedule_member_jobs'::regclass
       AND contype = 'p'
  ) THEN
    ALTER TABLE public.native_schedule_member_jobs
      ADD CONSTRAINT native_schedule_member_jobs_pkey PRIMARY KEY (id);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS native_schedule_member_jobs_uniq
  ON public.native_schedule_member_jobs (
    discord_user_id,
    coalesce(category_id, '00000000-0000-0000-0000-000000000000'::uuid),
    job
  );
-- 読み取りは「この人の全行」(既定 + 上書きをまとめて 1 回で引く) なので、
-- discord_user_id の単独 index は上の一意インデックスの先頭列で足りる。
-- コンテンツ削除時の CASCADE のために category_id 側だけ張る。
CREATE INDEX IF NOT EXISTS native_schedule_member_jobs_category_idx
  ON public.native_schedule_member_jobs (category_id);

-- 移行 (idempotent): L-8 の単一 `job` 列に入っている値を既定の行として
-- 取り込む。⚠ **列は残す** — この節が適用されていないデプロイでも
-- `fetchMyJobs` が列の値に落ちて動くようにしてある (下の fallback)。
-- 二重に入らないよう ON CONFLICT DO NOTHING。
INSERT INTO public.native_schedule_member_jobs (discord_user_id, category_id, job)
  SELECT discord_user_id, NULL, job
    FROM public.native_schedule_members
   WHERE job IS NOT NULL AND job ~ '^[A-Za-z]+$'
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS public.native_schedule_attendances (
  session_id      uuid NOT NULL
                  REFERENCES public.native_schedule_sessions(id) ON DELETE CASCADE,
  discord_user_id text NOT NULL
                  REFERENCES public.native_schedule_members(discord_user_id) ON DELETE CASCADE,
  symbol          text NOT NULL,
  comment         text,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, discord_user_id)
);
-- 2026-07-12 監査 B-4: 単独 (session_id) index は PK(session_id,
-- discord_user_id) の先頭列が包含するため冗長 — 削除 (本テーブルは最も
-- write が多い出欠トグル先なので index 維持コスト減の実益もある)。
DROP INDEX IF EXISTS public.native_schedule_attendances_session_idx;
-- ⚠ **FK 側の列にインデックスを張る** (2026-09-09、Supabase lint
-- `unindexed_foreign_keys`)。PK は (session_id, discord_user_id) なので
-- `discord_user_id` 単独の索引が無く、**メンバー行を削除するとき**に
-- 参照側の全走査が起きる (FK の CASCADE チェック)。出席サマリーの
-- 「メンバー別」読み取りにも効く。
CREATE INDEX IF NOT EXISTS native_schedule_attendances_user_idx
  ON public.native_schedule_attendances(discord_user_id);

-- 2.9 follow-up (2026-06-12): symbol の内容制約を DB 層にも追加。
-- #177 (2.8) の Server Action 側サニタイズ (制御文字除去 + 32 字制限) は
-- app 層のみで、member 本人は anon key + 自分のセッション JWT で PostgREST
-- を直接叩けば self-row policy (§7a) を通って迂回できた (2026-06-12 の
-- RLS 監査で検出)。symbol は cron Discord 通知本文 (buildMessage) への
-- 流入経路のため、複数行/長文の注入を DB 層でも遮断する。
-- NOT VALID: 既存行は検証しない (新規 INSERT/UPDATE のみ適用)。万一
-- 制約違反の legacy 行があっても schema 自動 deploy (本番/demo 一括) が
-- 失敗しないことを優先。DROP → ADD は replay-safe のため。
ALTER TABLE public.native_schedule_attendances
  DROP CONSTRAINT IF EXISTS native_schedule_attendances_symbol_sane;
ALTER TABLE public.native_schedule_attendances
  ADD CONSTRAINT native_schedule_attendances_symbol_sane
  CHECK (char_length(symbol) <= 32 AND symbol !~ '[[:cntrl:]]') NOT VALID;

-- 監査 P3-g (2026-06-19): comment も symbol と同じ脅威モデル (本人=非 admin が
-- PostgREST 直叩きで self-row policy を通して書ける) のため、app 層サニタイズ
-- (制御文字除去 + 200 字制限) を DB 層でも担保する。comment は nullable なので
-- NULL は許可。NOT VALID で既存行は検証せず新規 INSERT/UPDATE のみ適用。
ALTER TABLE public.native_schedule_attendances
  DROP CONSTRAINT IF EXISTS native_schedule_attendances_comment_sane;
ALTER TABLE public.native_schedule_attendances
  ADD CONSTRAINT native_schedule_attendances_comment_sane
  CHECK (comment IS NULL OR (char_length(comment) <= 200 AND comment !~ '[[:cntrl:]]')) NOT VALID;

-- 2026-09-06 (調査ノート第 4 回 W-13): 遅刻 / 早退の予定時刻。○×△ の記号は
-- そのまま (凡例マスターは admin が自由編集) で、本人が「到着予定 21:30」
-- 「早退 23:00」を HH:MM で添える。symbol と同じ脅威モデル (本人が PostgREST
-- 直叩きで書ける) なので DB 層でも HH:MM 形式に限定する。NOT VALID で既存行は
-- 検証しない。Discord 通知本文 (buildMessage) にも流れるが形式が固定なので
-- 注入面にはならない。
ALTER TABLE public.native_schedule_attendances
  ADD COLUMN IF NOT EXISTS arrive_at text;
ALTER TABLE public.native_schedule_attendances
  ADD COLUMN IF NOT EXISTS leave_at text;
ALTER TABLE public.native_schedule_attendances
  DROP CONSTRAINT IF EXISTS native_schedule_attendances_times_sane;
ALTER TABLE public.native_schedule_attendances
  ADD CONSTRAINT native_schedule_attendances_times_sane
  CHECK (
    (arrive_at IS NULL OR arrive_at ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
    AND (leave_at IS NULL OR leave_at ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
  ) NOT VALID;

DROP TRIGGER IF EXISTS set_updated_at_native_schedule_attendances
  ON public.native_schedule_attendances;
CREATE TRIGGER set_updated_at_native_schedule_attendances
  BEFORE UPDATE ON public.native_schedule_attendances
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 2026-12-08 精査 RB-1: **過去の予定と中止の予定の出欠は、ブラウザからは
-- 書き換えられない。** 画面は過去の行を「記録閲覧のみ」にしているが、
-- Server Action (`upsertNativeScheduleAttendanceAction`) と 7a の RLS
-- (admin または本人) は日付を見ておらず、メンバーが自分の過去の回答を
-- 書き換えて、出席サマリーの「○ と答えたのに欠席」を消せた。Action 側でも
-- 同じ確かめをして分かりやすい文言を返すが、PostgREST を直接叩く経路は
-- ここでしか止まらないので DB でも弾く。
--
-- - 過去 = 予定の時刻 (`parsed_date`) が **JST の今日 0:00 より前**。画面の
--   過去 / 未来の境界 (`src/lib/schedule/jst-cutoff.ts` の `jstTodayStartMs`、
--   13d の `update_native_placeholder_raid_times`) と同じ
-- - INSERT / UPDATE / DELETE のすべて (DELETE = 「未回答に戻す」も書き換え)。
--   UPDATE で予定を付け替える場合は、元と先の両方を見る
-- - **admin も対象**。過去の出欠を代わりに直す画面は無く (出欠の入力は本人の
--   行だけで、過去の行は admin でも閲覧のみ)、直す必要があればデータの
--   取り込み (service role) か SQL Editor で行う
-- - 弾くのは **ブラウザからの書き込み (current_user = 'authenticated') だけ**。
--   Discord のボタン (service role、アプリ側で同じ確かめをする)・データの
--   取り込み・メンバーの削除 (service role)・予定やメンバーを消したときの
--   ON DELETE CASCADE (表の所有者の権限で走る) は従来どおり通す
--   (`schedule_session_memos_enforce_limit` と同じ見分け方)
-- - 予定が見えない (無い) ときは何もしない。INSERT / UPDATE は外部キーが
--   弾き、RLS で予定を読めない人 (メンバー外) は 7a の書き込みの規則で弾かれる
-- - 弾くときは `attendance_session_past` / `attendance_session_cancelled` を
--   返す。Action はこの語で見分けて説明に置き換える
CREATE OR REPLACE FUNCTION public.native_schedule_attendances_enforce_open()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
DECLARE
  -- ブラウザから直接書いたとき (PostgREST の authenticated)。
  from_client boolean := current_user = 'authenticated';
  today_start timestamptz;
  ids uuid[];
  sid uuid;
  s_status text;
  s_date timestamptz;
BEGIN
  IF NOT from_client THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;
  -- JST の今日 0:00 (13d と同じ式)。
  today_start :=
    ((now() AT TIME ZONE 'Asia/Tokyo')::date)::timestamp AT TIME ZONE 'Asia/Tokyo';
  IF TG_OP = 'INSERT' THEN
    ids := ARRAY[NEW.session_id];
  ELSIF TG_OP = 'DELETE' THEN
    ids := ARRAY[OLD.session_id];
  ELSE
    ids := ARRAY[OLD.session_id, NEW.session_id];
  END IF;
  FOREACH sid IN ARRAY ids LOOP
    SELECT status, parsed_date INTO s_status, s_date
      FROM public.native_schedule_sessions
     WHERE id = sid;
    IF NOT FOUND THEN
      CONTINUE;
    END IF;
    IF s_status = 'CANCELLED' THEN
      RAISE EXCEPTION 'attendance_session_cancelled'
        USING ERRCODE = 'check_violation';
    END IF;
    IF s_date < today_start THEN
      RAISE EXCEPTION 'attendance_session_past'
        USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS native_schedule_attendances_open_only
  ON public.native_schedule_attendances;
CREATE TRIGGER native_schedule_attendances_open_only
  BEFORE INSERT OR UPDATE OR DELETE
  ON public.native_schedule_attendances
  FOR EACH ROW EXECUTE FUNCTION public.native_schedule_attendances_enforce_open();

-- ---- 5f. native_schedule_session_logs (FFLogs link、TODO #73) ---------
-- 2.5 (2026-06-10): native スケジュールの確定済 session (status='DECISION')
-- に FFLogs report URL を紐づける子テーブル。sync 側の
-- `schedule_past_session_logs` (raw_date FK) と並列の構造で、native は
-- session の UUID PK (`native_schedule_sessions.id`) を FK ターゲットに採用。
-- 別テーブル新設方針 (TODO #73 設計判断 D1) で sync/native の RLS / FK / 行
-- スキーマを明確分離する。
CREATE TABLE IF NOT EXISTS public.native_schedule_session_logs (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  native_session_id uuid NOT NULL
                    REFERENCES public.native_schedule_sessions(id)
                    ON DELETE CASCADE,
  url               text NOT NULL,
  source            text NOT NULL DEFAULT 'manual'
                    CHECK (source IN ('auto','manual')),
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (native_session_id, url)
);
-- 2026-07-12 監査 B-4: 単独 (native_session_id) index は
-- UNIQUE(native_session_id, url) の先頭列が包含するため冗長 — 削除。
DROP INDEX IF EXISTS public.native_schedule_session_logs_session_idx;

-- ---- 6. tags (universal — D scheme) ----------------------------------

CREATE TABLE IF NOT EXISTS public.tags (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_type     text NOT NULL
                  CHECK (target_type IN
                    ('category','loot_item','loot_entry',
                     'mitigation_entry','strategy_doc')),
  target_id       uuid NOT NULL,
  label           text NOT NULL,
  color           text,
  created_by_name text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tags_target_idx
  ON public.tags(target_type, target_id);

-- 2026-09-07 (B-1): 攻略リンクにフェーズ / ギミックのタグを付けられるように
-- target_type へ 'category_link' を追加する。CREATE TABLE 時のインライン
-- CHECK は postgres が自動命名するため、名前を指定して張り替える冪等パターン
-- (category_links_kind_check と同じ)。既存行の値は 5 種のみなので violate は
-- 起きない。
DO $$
DECLARE
  c text;
BEGIN
  -- CREATE TABLE 由来の自動命名 CHECK (tags_target_type_check1 等) も含めて
  -- target_type を参照する CHECK を全部落とす。
  FOR c IN
    SELECT con.conname
      FROM pg_constraint con
      JOIN pg_class t ON t.oid = con.conrelid
     WHERE t.relname = 'tags'
       AND con.contype = 'c'
       AND pg_get_constraintdef(con.oid) LIKE '%target_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.tags DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE public.tags
  ADD CONSTRAINT tags_target_type_check
  CHECK (target_type IN
    ('category','category_link','loot_item','loot_entry',
     'mitigation_entry','strategy_doc'));

-- ラベルの長さ / 空文字を DB 層でも止める (app 層は 24 文字制限)。
ALTER TABLE public.tags
  DROP CONSTRAINT IF EXISTS tags_label_sane;
ALTER TABLE public.tags
  ADD CONSTRAINT tags_label_sane
  CHECK (char_length(btrim(label)) BETWEEN 1 AND 24) NOT VALID;

-- 同じ対象に同じラベルを二重登録しない (UI の付け外しが冪等になる)。
-- ⚠ UNIQUE は NOT VALID にできないため、既存重複があると作成に失敗する。
--   本テーブルはこれまでアプリから 1 行も書かれていない (2026-09-07 時点で
--   参照は admin の一括削除だけ) ので通常 0 行だが、手で入れた行がある
--   fork でも通るよう、category_links の UNIQUE と同じ形で先に圧縮する。
DELETE FROM public.tags a
  USING public.tags b
 WHERE a.target_type = b.target_type
   AND a.target_id   = b.target_id
   AND a.label       = b.label
   AND a.ctid        > b.ctid;
CREATE UNIQUE INDEX IF NOT EXISTS tags_target_label_uidx
  ON public.tags(target_type, target_id, label);

-- ---- 6b-9. fflogs_notify_state (W-35: 練習ログのイベント通知) ----------
-- 「新レポート到着 / ベスト到達更新 / 初討伐」を Discord に流すために、
-- **前回通知した時点の到達度**をカテゴリごとに 1 行だけ持つ
-- (調査ノート第 4 回 W-35)。
--
-- fflogs_fights から毎回 SQL で最深到達を出し直すこともできるが、それだと
-- 「前回どこまで通知したか」が分からず、同期のたびに同じベスト更新を
-- 送り続けてしまう。通知は取り消せないので、送った事実を残す方を採る。
--
-- 行が無い (= 初回同期) カテゴリでは **ベスト更新を通知しない**。初めて
-- 取り込んだ全ログが「更新」として一斉に飛ぶのを避けるため
-- (src/lib/logs-notify.ts の detectLogsEvents が prev=null で判定する)。
CREATE TABLE IF NOT EXISTS public.fflogs_notify_state (
  category_id     uuid PRIMARY KEY
                  REFERENCES public.categories(id) ON DELETE CASCADE,
  -- 到達した最深フェーズ (層モデルでは最深 encounter の層番号)。
  best_phase      integer,
  -- その最深フェーズでの、戦闘全体の残りの最小 (%。小さいほど深い)。
  best_percentage numeric(6,3),
  -- 初討伐を通知済みか。
  has_clear       boolean NOT NULL DEFAULT false,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS set_updated_at_fflogs_notify_state
  ON public.fflogs_notify_state;
CREATE TRIGGER set_updated_at_fflogs_notify_state
  BEFORE UPDATE ON public.fflogs_notify_state
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.fflogs_notify_state
  DROP CONSTRAINT IF EXISTS fflogs_notify_state_sane;
ALTER TABLE public.fflogs_notify_state
  ADD CONSTRAINT fflogs_notify_state_sane
  CHECK (
    (best_phase IS NULL OR best_phase BETWEEN 0 AND 99)
    AND (best_percentage IS NULL OR best_percentage BETWEEN 0 AND 100)
  ) NOT VALID;

-- ---- 6b-8. category_link_reads (W-27: 攻略リンクの既読) ----------------
-- 「共有した攻略情報が読まれない」(調査ノート第 4 回 5-3) への対応。
-- リンク × メンバーで「見た」を 1 行持つだけ。誰が読んだかの生データは
-- **クライアントへ出さない** — 監視感を避けるため、UI に出すのは
--   - 自分が既読かどうか
--   - 未読の人数 (「未読 3 人」)
--   - admin だけ: 未読メンバーの表示名
-- の 3 つに絞る (7 章 W-27 の「誰が未読かは幹部のみ」)。
--
-- メンバーの実体は native_schedule_members (discord_user_id が主キー) だが、
-- FK は張らない — メンバー行を消しても既読の履歴を壊さない方が安全で、
-- 未読人数の計算は is_active なメンバーとの突き合わせで行うため、孤児行は
-- 自然に無視される。
CREATE TABLE IF NOT EXISTS public.category_link_reads (
  link_id         uuid NOT NULL
                  REFERENCES public.category_links(id) ON DELETE CASCADE,
  discord_user_id text NOT NULL,
  read_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (link_id, discord_user_id)
);
-- 「このメンバーが読んだリンク」方向の引き (未読リンクの催促に使う)。
CREATE INDEX IF NOT EXISTS category_link_reads_user_idx
  ON public.category_link_reads(discord_user_id);

-- ============================================================================
-- 6b. 練習ログ / ウェイマーク / BiS / 週次消化 (TODO #94, 2026-08-28)
-- ============================================================================
-- FF14 外部ツール調査 (`docs/ff14-tools-research-2026-08.md`) の Tier A
-- 提案 A-1 〜 A-5 を実装するための追加テーブル群。既存の
-- 「表は Google Sheets に任せる」判断は覆さず、Sheets では解けない
--   - 配布物 (markercode) の置き場
--   - FFLogs に溜まった pull 単位のデータ
--   - 週制限のカウンタ
-- だけを portal 側に持つ。
--
-- ⚠ 追加テーブルは下記 3 箇所への登録が必要 (7 章 ENABLE RLS / 7 章
--   policy ループ / realtime 購読するなら 7b + 8 章)。本セクションは
--   7 章 (RLS) より前に置く必要がある — 7 章の ENABLE / policy ループが
--   ここで作るテーブルを名指しするため。登録は各章の配列に直接追記してある。

-- ---- 6b-1. category_waymarks (A-5: ウェイマーク markercode 配布) -------
-- category_macros と完全に同型。FF14 のフィールドマーカーはコンテンツ毎に
-- 5 枠しか保存できず、固定内では Discord のログを遡って markercode を
-- 探す運用になりがち。マクロと同じ「ラベル + 本文 + ワンタップコピー」で
-- 配れるようにする。body には EchoPlan / Waymark Preset 系ツールが
-- import/export する文字列 (JSON など) をそのまま入れる。
CREATE TABLE IF NOT EXISTS public.category_waymarks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id uuid NOT NULL REFERENCES public.categories(id) ON DELETE CASCADE,
  label       text NOT NULL DEFAULT '',
  body        text NOT NULL,
  note        text,
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS category_waymarks_category_idx
  ON public.category_waymarks(category_id, sort_order);

DROP TRIGGER IF EXISTS set_updated_at_category_waymarks
  ON public.category_waymarks;
CREATE TRIGGER set_updated_at_category_waymarks
  BEFORE UPDATE ON public.category_waymarks
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 2026-08-30 (調査 第3回 C-6): ストラテジーボード共有コード (`[stgy:...]`)
-- を同じテーブルの「種別」として持つ。7.4 で実装されたゲーム内機能で、
-- ウェイマーク JSON と違い **プラグイン不要 = コンソール勢も取り込める**
-- 唯一の図面共有手段。保管 + ワンタップコピーの要件がウェイマークと
-- 完全同一なので、専用テーブルは作らず kind 列で分ける (調査の
-- 「マクロタブ内の 1 種別として最小実装」判断)。既存行は 'waymark'。
ALTER TABLE public.category_waymarks
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'waymark';
ALTER TABLE public.category_waymarks
  DROP CONSTRAINT IF EXISTS category_waymarks_kind_check;
ALTER TABLE public.category_waymarks
  ADD CONSTRAINT category_waymarks_kind_check
  CHECK (kind IN ('waymark', 'board'));

-- markercode は 8 マーカー分の座標 JSON で実測 1KB 前後。macros と同じ
-- 8000 字上限で十分。制御文字は弾かない (整形済 JSON の改行を許容)。
ALTER TABLE public.category_waymarks
  DROP CONSTRAINT IF EXISTS category_waymarks_text_sane;
ALTER TABLE public.category_waymarks
  ADD CONSTRAINT category_waymarks_text_sane
  CHECK (
    char_length(body) <= 8000
    AND char_length(label) <= 200
    AND (note IS NULL OR char_length(note) <= 500)
  ) NOT VALID;

-- ---- 6b-2. category_bis_links (コンテンツごとの最適装備リンク) ---------
-- 装備シミュレータ (XivGear 等) は URL 1 本で構成を共有できるので、
-- portal 側はシミュレータを作らず **URL を預かるだけ** にする
-- (調査ノート §4「装備シミュレータの自作」= 非推奨)。
CREATE TABLE IF NOT EXISTS public.category_bis_links (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id uuid NOT NULL REFERENCES public.categories(id) ON DELETE CASCADE,
  label       text NOT NULL,
  url         text NOT NULL,
  job         text,
  owner_name  text,
  note        text,
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS category_bis_links_category_idx
  ON public.category_bis_links(category_id, sort_order);

-- ---- W-23 (2026-09-07): BiS の部位別「取得済」チェック ----------------
-- 「消化週の残り目標が一目で分かる」ようにするためのもの (調査ノート第 4 回
-- W-23)。持つのは **部位 × 取得済** だけ — 部位ごとのアイテム名やソースは
-- Google Sheets のロット表が正なので、二重管理にしない。
--
-- 誰が入力するか: **サインイン済みのメンバーなら誰でも**。
-- `category_bis_links.owner_name` は自由記述で Discord ID と紐づいていない
-- ため「本人だけ」を強制できない。加えて実運用では「今日ドロップした分を
-- その場で誰かが付ける」のが自然で、本人待ちにすると埋まらない
-- (ロット表 Sheets と同じ信頼モデル)。loot_weekly_checks の「本人だけ」
-- とは扱いが違う点に注意。
CREATE TABLE IF NOT EXISTS public.category_bis_slots (
  bis_link_id uuid NOT NULL
              REFERENCES public.category_bis_links(id) ON DELETE CASCADE,
  -- XIVGEAR_EQUIP_SLOTS (src/lib/xivgear-set.ts) の値。
  slot        text NOT NULL,
  obtained    boolean NOT NULL DEFAULT false,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bis_link_id, slot)
);

DROP TRIGGER IF EXISTS set_updated_at_category_bis_slots
  ON public.category_bis_slots;
CREATE TRIGGER set_updated_at_category_bis_slots
  BEFORE UPDATE ON public.category_bis_slots
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- slot 名は app 層の定数と一致させる (誤った値で「12 部位中 13 取得」に
-- ならないように)。値が増えたら CHECK を張り替える。
ALTER TABLE public.category_bis_slots
  DROP CONSTRAINT IF EXISTS category_bis_slots_slot_check;
ALTER TABLE public.category_bis_slots
  ADD CONSTRAINT category_bis_slots_slot_check
  CHECK (slot IN (
    'Weapon','OffHand','Head','Body','Hand','Legs','Feet',
    'Ears','Neck','Wrist','RingLeft','RingRight'
  )) NOT VALID;

DROP TRIGGER IF EXISTS set_updated_at_category_bis_links
  ON public.category_bis_links;
CREATE TRIGGER set_updated_at_category_bis_links
  BEFORE UPDATE ON public.category_bis_links
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- url は UI 側 `safeHref` / server action で http(s) 検証済みだが、
-- PostgREST 直叩き経路のために DB 層でも形を縛る (javascript: 等の遮断)。
ALTER TABLE public.category_bis_links
  DROP CONSTRAINT IF EXISTS category_bis_links_sane;
ALTER TABLE public.category_bis_links
  ADD CONSTRAINT category_bis_links_sane
  CHECK (
    char_length(label) <= 200
    AND char_length(url) <= 2000
    AND url ~* '^https?://'
    AND (job IS NULL OR char_length(job) <= 40)
    AND (owner_name IS NULL OR char_length(owner_name) <= 100)
    AND (note IS NULL OR char_length(note) <= 500)
  ) NOT VALID;

-- ---- 6b-3. loot_weekly_checks (A-4: 週制限の消化チェック) --------------
-- 零式のロット/断章は火曜 17:00 JST リセットの週制限。誰が今週分を消化
-- したかだけを持つ最小テーブルで、部位別のロット表そのものは従来どおり
-- Google Sheets が正 (調査ノート §2 の「過去判断を覆さない」方針)。
--
-- week_start は「その週のリセット時刻 (火 08:00 UTC) を含む JST 日付」=
-- 常に火曜日の date。アプリ側 `src/lib/week-jst.ts` が算出する。
--
-- RLS は 7 章ループの admin-only のまま。本人書き込みは Server Action
-- (`loot-weekly-actions.ts`) が service role で「自分の discord_id の行
-- だけ」を書く形で通す (native_schedule_members.comment と同じ設計)。
-- 新しい member-writable な RLS 面を増やさないための選択。
CREATE TABLE IF NOT EXISTS public.loot_weekly_checks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id     uuid NOT NULL REFERENCES public.categories(id) ON DELETE CASCADE,
  week_start      date NOT NULL,
  discord_user_id text NOT NULL,
  display_name    text NOT NULL DEFAULT '',
  status          text NOT NULL DEFAULT '未消化'
                  CHECK (status IN ('未消化','消化済','辞退')),
  note            text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (category_id, week_start, discord_user_id)
);
CREATE INDEX IF NOT EXISTS loot_weekly_checks_week_idx
  ON public.loot_weekly_checks(category_id, week_start);

DROP TRIGGER IF EXISTS set_updated_at_loot_weekly_checks
  ON public.loot_weekly_checks;
CREATE TRIGGER set_updated_at_loot_weekly_checks
  BEFORE UPDATE ON public.loot_weekly_checks
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.loot_weekly_checks
  DROP CONSTRAINT IF EXISTS loot_weekly_checks_text_sane;
ALTER TABLE public.loot_weekly_checks
  ADD CONSTRAINT loot_weekly_checks_text_sane
  CHECK (
    char_length(discord_user_id) <= 64
    AND char_length(display_name) <= 100
    AND (note IS NULL OR (char_length(note) <= 200 AND note !~ '[[:cntrl:]]'))
  ) NOT VALID;

-- ---- 6b-4. fflogs_fights (A-1 / A-2: pull 単位の練習ログ) --------------
-- FFLogs には pull 単位で全てが入っているのに、portal 側は report URL を
-- 動画に紐づけて終わっていた (調査ノート §2 空白 01)。v2 GraphQL の
-- `reportData.report.fights` を日次で materialize し、
--   - 到達フェーズ / 残 HP % / pull 数の推移 (A-1)
--   - 日付 → pull 一覧 → 該当 fight / 動画時刻へのジャンプ (A-2)
-- を portal 内で完結させる。
--
-- report_code ↔ カテゴリ / 日付の対応は **既存のリンク資産を再利用** する:
--   - category_links.logs_url (kind='video')      → category_id
--   - schedule_past_session_logs.url              → session_date (raw_date)
--   - native_schedule_session_logs.url + session  → session_date
-- 新しいマッチングロジックは足さない。
CREATE TABLE IF NOT EXISTS public.fflogs_fights (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_code      text NOT NULL,
  fight_id         integer NOT NULL,
  category_id      uuid REFERENCES public.categories(id) ON DELETE SET NULL,
  session_date     text,
  name             text,
  kill             boolean NOT NULL DEFAULT false,
  -- FFLogs の fightPercentage = 終了時点の「戦闘全体の残り (%)」。小さいほど
  -- 到達点が深い。kill=true の pull では 0。フェーズのある戦闘 (絶) では、その
  -- フェーズのボスの残り HP ではない (それは下の boss_percentage)。
  fight_percentage numeric,
  last_phase       integer,
  difficulty       integer,
  encounter_id     integer,
  start_ms         bigint NOT NULL,
  end_ms           bigint NOT NULL,
  report_start_ms  bigint,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (report_code, fight_id)
);
CREATE INDEX IF NOT EXISTS fflogs_fights_category_idx
  ON public.fflogs_fights(category_id, start_ms);
CREATE INDEX IF NOT EXISTS fflogs_fights_session_idx
  ON public.fflogs_fights(session_date);
-- 2026-10-01 監査 (cron / DB の Low): pull 取り込みの後処理が毎回 Trash Fight
-- (`encounter_id = 0` / `IS NULL`) を DELETE しており、全件走査になっていた。
-- 取り込み側で既に弾いているので普段は 0 行 = 索引も空に近い。
CREATE INDEX IF NOT EXISTS fflogs_fights_trash_idx
  ON public.fflogs_fights(report_code)
  WHERE encounter_id IS NULL OR encounter_id = 0;
-- 2026-09-03: pull ごとの PT 合計 DPS と死亡数 (セッション振り返りの
-- 残 HP% の横に出す)。FFLogs の Summary table から **PT の合計値だけ** を
-- 計算して保存する。個人ごとの値は保存も表示もしない (調査ノート §1-F:
-- 個人の火力を序列化して表示しない、という設計原則は維持する)。
-- 取得は fights 本体とは別クエリで best-effort — 取れなかった pull は
-- NULL のまま (UI は非表示)。
ALTER TABLE public.fflogs_fights
  ADD COLUMN IF NOT EXISTS party_dps integer;
ALTER TABLE public.fflogs_fights
  ADD COLUMN IF NOT EXISTS deaths integer;
-- 2026-09-06 (調査ノート第 4 回 W-1 / W-2): pull ごとの死亡イベントと
-- フェーズ遷移。
--   death_events      jsonb 配列 [{ "t": <pull開始からのms>, "job": "WhiteMage",
--                     "ability": "致命の一撃の技名" }, ...]。Summary table の
--                     deathEvents 由来。**プレイヤー名は保存しない** (誰が
--                     落ちたかではなく「どのジョブが何で落ちたか」だけ)。
--   phase_transitions jsonb 配列 [{ "id": <FFLogs フェーズ ID>, "t": <ms> }, ...]。
--                     fights.phaseTransitions 由来。フェーズ滞在時間の算出用。
--                     ⚠ id は幕間も数えた通し番号で、last_phase とは別の番号。
--                     読むときに下の phase_intermissions で直す。
-- どちらも best-effort で、取れなかった pull は NULL のまま (UI は非表示)。
ALTER TABLE public.fflogs_fights
  ADD COLUMN IF NOT EXISTS death_events jsonb;
ALTER TABLE public.fflogs_fights
  ADD COLUMN IF NOT EXISTS phase_transitions jsonb;
-- 2026-12-29: そのフェーズのボスの残り HP (%)。FFLogs の bossPercentage で、画面の
-- 「68% P5」の 68% (fight_percentage は戦闘全体の残りなので、同じ pull で 27.3%)。
-- 練習ログの画面で、絶のフェーズと並べて出す。NULL = 取れていない (この列を足す前に
-- 取り込んだ pull。同期が 1 回だけ取り直して埋める)。
ALTER TABLE public.fflogs_fights
  ADD COLUMN IF NOT EXISTS boss_percentage numeric;
-- 2026-12-29: フェーズの間の幕間 (絶竜詩の P4 と P5 の間など)。FFLogs の lastPhase は、
-- 幕間で終わった pull では幕間だけの通し番号 (1) になり、P1 と区別できなかった。
--   last_phase_intermission  true = last_phase のフェーズの後の幕間で終わった (last_phase
--                            には手前のフェーズの番号を入れる)。NULL = 取れていない
--   phase_intermissions      jsonb 配列。この戦闘の幕間の通し番号 (絶竜詩は [5]、絶
--                            アレキサンダーは [2, 4]、幕間が無ければ [])。
--                            phase_transitions の id を直すのに使う。NULL = 取れていない
-- 読む側は src/lib/fflogs-phase.ts (「P4 の後の幕間」= 4.5 として並べる)。
ALTER TABLE public.fflogs_fights
  ADD COLUMN IF NOT EXISTS last_phase_intermission boolean;
ALTER TABLE public.fflogs_fights
  ADD COLUMN IF NOT EXISTS phase_intermissions jsonb;
ALTER TABLE public.fflogs_fights
  DROP CONSTRAINT IF EXISTS fflogs_fights_detail_json_sane;
ALTER TABLE public.fflogs_fights
  ADD CONSTRAINT fflogs_fights_detail_json_sane
  CHECK (
    (death_events IS NULL OR jsonb_typeof(death_events) = 'array')
    AND (phase_transitions IS NULL OR jsonb_typeof(phase_transitions) = 'array')
    AND (phase_intermissions IS NULL OR jsonb_typeof(phase_intermissions) = 'array')
  ) NOT VALID;

-- ---- 6b-5. fflogs_report_syncs (fights 同期の台帳) ---------------------
-- 同期済み report を記録し、再取得を「新規 code + 直近 N 日」に絞る。
-- 失敗も理由付きで残し、UI 側で「取得できていない report」を可視化する。
CREATE TABLE IF NOT EXISTS public.fflogs_report_syncs (
  report_code     text PRIMARY KEY,
  category_id     uuid REFERENCES public.categories(id) ON DELETE SET NULL,
  session_date    text,
  title           text,
  zone_id         integer,
  report_start_ms bigint,
  fight_count     integer NOT NULL DEFAULT 0,
  ok              boolean NOT NULL DEFAULT true,
  reason          text,
  synced_at       timestamptz NOT NULL DEFAULT now()
);
-- ⚠ **FK 側の列にインデックスを張る** (2026-09-09、Supabase lint
-- `unindexed_foreign_keys`)。主キーは `report_code` なので `category_id` に
-- 索引が無く、**コンテンツを削除するとき** (ON DELETE SET NULL) にこの表の
-- 全走査が起きる。`fetchFailedReportSyncs(categoryId)` の読み取りにも効く。
CREATE INDEX IF NOT EXISTS fflogs_report_syncs_category_idx
  ON public.fflogs_report_syncs(category_id);
-- 2026-08-28: zone 名を保持する。カテゴリ紐づけを後から (FFLogs を叩かずに)
-- やり直せるようにするため — 動画リンクも zone ID も無い固定では初回同期時に
-- カテゴリが決まらず、ログが 1 件も表示されない状態になっていた。
ALTER TABLE public.fflogs_report_syncs
  ADD COLUMN IF NOT EXISTS zone_name text;

-- ---- 6b-5b. fflogs_report_blocklist (取り込み除外、2026-08-30) --------
-- 誤って取り込んだレポート (別コンテンツ / ノーマル等) を練習ログから
-- 消せるようにする。fights 行を消すだけだと、動画リンクや日付ログから
-- 参照されている限り次の同期で再取得されるため、除外リストで恒久的に
-- 弾く。解除したくなったら行を消せば次回同期で戻る。
CREATE TABLE IF NOT EXISTS public.fflogs_report_blocklist (
  report_code text PRIMARY KEY,
  reason      text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- ---- 6b-6. fflogs_report_videos (A-2: 動画オフセット) ------------------
-- 「レポート開始時刻が動画の何秒地点か」を入力すれば、各 pull の動画内時刻は
--   offset_seconds + (fight.start_ms - report_start_ms) / 1000
-- で計算できる。sync はこのテーブルに触らない (人が入れた値を壊さない)。
--
-- 2026-09-07: **1 レポートに複数動画**を許す (実機要望「同日に複数動画が
-- 上げられた場合、練習ログに複数紐づけ出来るか」)。同じ練習日を前半/後半に
-- 分けて投稿したり、視点違いを 2 本上げたりするケースで、動画ごとに別の
-- オフセットが要る (投稿ごとに録画開始位置が違う) ため、主キーを
-- report_code → id へ張り替えて 1 レポート N 行にした。
CREATE TABLE IF NOT EXISTS public.fflogs_report_videos (
  report_code    text PRIMARY KEY,
  video_url      text,
  offset_seconds integer NOT NULL DEFAULT 0,
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- 既存 DB (report_code が主キー) の移行。新規作成時は ADD COLUMN が
-- 空振りするだけなので、どちらの状態からでも同じ形に収束する。
ALTER TABLE public.fflogs_report_videos
  ADD COLUMN IF NOT EXISTS id uuid NOT NULL DEFAULT gen_random_uuid();
-- 同じレポート内の並び順 (UI のチップ順)。0 = 先頭。
ALTER TABLE public.fflogs_report_videos
  ADD COLUMN IF NOT EXISTS sort_order integer NOT NULL DEFAULT 0;
-- 「前半」「ヒラ視点」等の表示名 (任意)。空なら UI が「動画 1」と振る。
ALTER TABLE public.fflogs_report_videos
  ADD COLUMN IF NOT EXISTS label text;

-- 主キーを id へ。旧主キー (report_code) は複数行を持てないため落とす。
-- FK の参照元は無い (admin-actions.ts の一括削除も FK 無しとして扱う)。
DO $$
DECLARE
  pk_cols text;
BEGIN
  SELECT string_agg(a.attname, ',' ORDER BY a.attname)
    INTO pk_cols
    FROM pg_constraint c
    JOIN pg_class t       ON t.oid = c.conrelid
    JOIN pg_namespace n   ON n.oid = t.relnamespace
    JOIN pg_attribute a   ON a.attrelid = t.oid AND a.attnum = ANY (c.conkey)
   WHERE n.nspname = 'public'
     AND t.relname = 'fflogs_report_videos'
     AND c.contype = 'p';
  IF pk_cols IS NOT NULL AND pk_cols <> 'id' THEN
    ALTER TABLE public.fflogs_report_videos DROP CONSTRAINT fflogs_report_videos_pkey;
    ALTER TABLE public.fflogs_report_videos
      ADD CONSTRAINT fflogs_report_videos_pkey PRIMARY KEY (id);
  END IF;
END $$;

-- 同じレポートに同じ URL を二重登録しない (自動 seed の ON CONFLICT 推論に
-- 使うので部分 index にはしない — 述語付き index は upsert から推論できない)。
CREATE UNIQUE INDEX IF NOT EXISTS fflogs_report_videos_report_url_uidx
  ON public.fflogs_report_videos (report_code, video_url);
-- レポート単位の読み出し (fetchReportVideoLinks は .in("report_code", ...))。
CREATE INDEX IF NOT EXISTS fflogs_report_videos_report_idx
  ON public.fflogs_report_videos (report_code, sort_order);

DROP TRIGGER IF EXISTS set_updated_at_fflogs_report_videos
  ON public.fflogs_report_videos;
CREATE TRIGGER set_updated_at_fflogs_report_videos
  BEFORE UPDATE ON public.fflogs_report_videos
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.fflogs_report_videos
  DROP CONSTRAINT IF EXISTS fflogs_report_videos_sane;
ALTER TABLE public.fflogs_report_videos
  ADD CONSTRAINT fflogs_report_videos_sane
  CHECK (
    (video_url IS NULL OR (char_length(video_url) <= 2000 AND video_url ~* '^https?://'))
    -- ±24h。動画とレポートのずれがこれを超えるのは入力ミス。
    AND offset_seconds BETWEEN -86400 AND 86400
    AND (label IS NULL OR char_length(label) <= 40)
  ) NOT VALID;

-- ---- 6b-7. sort_order allocator RPCs (13c と同型) ----------------------
CREATE OR REPLACE FUNCTION public.next_category_waymark_sort_order(
  p_category_id uuid
)
RETURNS integer LANGUAGE sql SET search_path = public AS $$
  SELECT COALESCE(MAX(sort_order), -1) + 1
  FROM public.category_waymarks
  WHERE category_id = p_category_id
$$;

CREATE OR REPLACE FUNCTION public.next_category_bis_link_sort_order(
  p_category_id uuid
)
RETURNS integer LANGUAGE sql SET search_path = public AS $$
  SELECT COALESCE(MAX(sort_order), -1) + 1
  FROM public.category_bis_links
  WHERE category_id = p_category_id
$$;

REVOKE EXECUTE ON FUNCTION public.next_category_waymark_sort_order(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.next_category_bis_link_sort_order(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.next_category_waymark_sort_order(uuid)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.next_category_bis_link_sort_order(uuid)
  TO authenticated;

-- ---- 6b-11. 新規メンバーの学習パス (B-3、2026-09-08) ------------------
-- 「何から見ればいいか」の順番を示すチェックリストの進捗。1 行 = 
-- (コンテンツ, メンバー, 手順)。
--
-- ⚠ **自動判定はしない。** 「動画を見た」は portal から観測できず、
--   観測できないものを自動で済にすると**見ていないのに済**になる。
--   本人が手で付ける (`category_link_reads` の「見た」と同じ信頼モデル)。
--
-- 手順 id はアプリ側の固定リスト (`src/lib/onboarding-steps.ts`)。
-- ミス注釈のタグと同じ理由で DB では CHECK せず 32 文字の自由文字列に
-- する (語彙を増やすたびに schema を触るとデプロイ順で弾かれる)。
CREATE TABLE IF NOT EXISTS public.category_onboarding_steps (
  category_id     uuid NOT NULL
                  REFERENCES public.categories(id) ON DELETE CASCADE,
  -- native_schedule_members.discord_user_id。FK は張らない
  -- (category_link_reads と同じ方針)。
  discord_user_id text NOT NULL,
  step            text NOT NULL,
  done_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (category_id, discord_user_id, step)
);
-- 「このメンバーの進捗」方向の引き (B-5 の /me)。
CREATE INDEX IF NOT EXISTS category_onboarding_steps_user_idx
  ON public.category_onboarding_steps(discord_user_id);
ALTER TABLE public.category_onboarding_steps
  DROP CONSTRAINT IF EXISTS category_onboarding_steps_sane;
ALTER TABLE public.category_onboarding_steps
  ADD CONSTRAINT category_onboarding_steps_sane
  CHECK (
    char_length(discord_user_id) <= 64
    AND char_length(step) <= 32
    AND step !~ '[[:cntrl:]]'
  ) NOT VALID;

-- ---- 6b-10. ミス注釈 (W-7、2026-09-08) --------------------------------
-- pull ごとの「なぜ崩れたか」を人が付けるタグ。FFLogs は「何が起きたか」
-- (誰がいつ何で落ちたか) までしか持たないので、そこに人の判断を重ねる。
--
-- ⚠ **既定はチーム帰属** (`scope='team'`)。調査ノート第 4 回 7-A W-7 の
--   デメリット欄が「個人責任の可視化は雰囲気悪化の恐れ」で、そのための
--   運用設計がこの列。`scope='self'` は **本人が自分に付けるときだけ**
--   許す (Server Action が `discord_user_id = 本人` を強制する)。
--   他人に付ける個人タグは作れない。
--
-- タグの語彙はアプリ側の固定リスト (`src/lib/logs/pull-note-tags.ts`) で、
-- DB では CHECK せず 32 文字の自由文字列にしてある。理由は 2 つ:
--   - 語彙を増やすたびに schema を触ると、デプロイ順で新タグが弾かれる
--   - 集計はアプリ側の既知リストとの突き合わせで行い、知らないタグは
--     「その他」に落とす (attendance-summary の記号と同じ方針)
CREATE TABLE IF NOT EXISTS public.fflogs_pull_notes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_code     text NOT NULL,
  fight_id        integer NOT NULL,
  -- 傾向の集計をコンテンツ単位で引くための非正規化 (fflogs_fights と同じ値)。
  category_id     uuid REFERENCES public.categories(id) ON DELETE CASCADE,
  tag             text NOT NULL,
  scope           text NOT NULL DEFAULT 'team'
                  CHECK (scope IN ('team','self')),
  -- scope='self' のときだけ入る本人のメンバーキー。
  discord_user_id text,
  -- 任意の一言 (テンプレのタグで足りないときだけ)。
  note            text,
  created_by_id   text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
-- 同じ pull に同じタグを二重に付けない (チーム帰属は 1 本、個人タグは人ごと)。
-- NULL を含む複合 UNIQUE は Postgres では重複を許すため、`coalesce` の
-- 式インデックスにする。
CREATE UNIQUE INDEX IF NOT EXISTS fflogs_pull_notes_uniq
  ON public.fflogs_pull_notes (
    report_code, fight_id, tag, scope, coalesce(discord_user_id, '')
  );
-- 傾向の集計 (コンテンツ単位)。
CREATE INDEX IF NOT EXISTS fflogs_pull_notes_category_idx
  ON public.fflogs_pull_notes (category_id, created_at DESC);
-- pull 単位の読み出し (展開行)。
CREATE INDEX IF NOT EXISTS fflogs_pull_notes_pull_idx
  ON public.fflogs_pull_notes (report_code, fight_id);
ALTER TABLE public.fflogs_pull_notes
  DROP CONSTRAINT IF EXISTS fflogs_pull_notes_sane;
ALTER TABLE public.fflogs_pull_notes
  ADD CONSTRAINT fflogs_pull_notes_sane
  CHECK (
    char_length(report_code) <= 64
    AND char_length(tag) <= 32
    AND tag !~ '[[:cntrl:]]'
    AND (discord_user_id IS NULL OR char_length(discord_user_id) <= 64)
    AND (note IS NULL OR (char_length(note) <= 200 AND note !~ '[[:cntrl:]]'))
    -- 個人タグは本人のキーが必須 / チーム帰属はキーを持たない。
    AND (
      (scope = 'self' AND discord_user_id IS NOT NULL)
      OR (scope = 'team' AND discord_user_id IS NULL)
    )
  ) NOT VALID;

-- 2026-12-08 監査 RB-4: ミス注釈の追加は **数えてから入れるまでを 1 つの関数で**
-- 行う (1 人 24 時間 200 件。値は `src/lib/server/pull-notes-actions.ts` の
-- `NOTES_PER_DAY_LIMIT` と同じで、`scripts/check-audit-2026-12-08-db-rules.mjs` が
-- 突き合わせる)。
--
-- 以前は Server Action が「件数を数える → INSERT」を別々の往復で行っていたので、
-- `Next-Action` ヘッダー付きの POST を並列に投げると、全部が「199 件」を読んで
-- 全部が入り、上限を越えた (fight_id とタグを変えれば一意の索引にも当たらない)。
-- ここでは同じ人の追加をトランザクションの間だけ 1 件ずつにし (advisory lock。
-- 日付メモのトリガー `schedule_session_memos_enforce_limit` と同じ形)、ロックを
-- 取ってから数える。READ COMMITTED なので、待っていた側の count は先に入った行を見る。
--
-- トリガーにしなかった理由: 追加の Server Action も、データの取り込み
-- (`data-import-actions.ts` の upsert) も **同じ service role** で書くので、
-- トリガーではロールで見分けられない (日付メモは authenticated と service role で
-- 分けている)。取り込みは書き出した注釈を戻す経路で、上限に掛けるものではないので、
-- 上限は Server Action が呼ぶこの関数だけが持つ (seed も素の INSERT のまま)。
--
-- SECURITY DEFINER にしない (呼ぶのは RLS を通らない service role だけ)。EXECUTE は
-- service_role だけに配る (Supabase の既定で anon / authenticated に付くので名指しで外す)。
-- 弾くときは `pull_note_limit_per_day` を返す (Action が既存の文言に置き換える)。
-- 一意の索引の違反 (同じ pull に同じタグ) は 23505 のまま返る。
CREATE OR REPLACE FUNCTION public.add_pull_note(
  p_report_code     text,
  p_fight_id        integer,
  p_category_id     uuid,
  p_tag             text,
  p_scope           text,
  p_discord_user_id text,
  p_note            text,
  p_created_by_id   text
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
DECLARE
  n integer;
  new_id uuid;
BEGIN
  -- 数える相手が決まらない追加は受けない (NULL だと誰の上限にも数えられない)。
  IF p_created_by_id IS NULL OR p_created_by_id = '' THEN
    RAISE EXCEPTION 'pull_note_author_required'
      USING ERRCODE = 'check_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(
    hashtextextended('fflogs_pull_notes:' || p_created_by_id, 0)
  );
  SELECT count(*) INTO n
    FROM public.fflogs_pull_notes
   WHERE created_by_id = p_created_by_id
     AND created_at >= now() - interval '24 hours';
  IF n >= 200 THEN
    RAISE EXCEPTION 'pull_note_limit_per_day'
      USING ERRCODE = 'check_violation', DETAIL = 'limit=200';
  END IF;
  INSERT INTO public.fflogs_pull_notes
    (report_code, fight_id, category_id, tag, scope, discord_user_id, note, created_by_id)
  VALUES
    (p_report_code, p_fight_id, p_category_id, p_tag, p_scope, p_discord_user_id, p_note, p_created_by_id)
  RETURNING id INTO new_id;
  RETURN new_id;
END
$fn$;

REVOKE EXECUTE ON FUNCTION
  public.add_pull_note(text, integer, uuid, text, text, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.add_pull_note(text, integer, uuid, text, text, text, text, text)
  TO service_role;

-- ---- 6b-9. 出席の自動突合 (W-6、2026-09-08) ---------------------------
-- FFLogs のログに映っていた人と、○×△ の回答を突き合わせるための 2 表。
--
-- ⚠ **キャラクター名は保存しない** (ユーザー判断 2026-09-08「突合結果だけ
--   持たせる」)。ログから拾った名前は同期処理のメモリ内で対応表に解決し、
--   保存するのは `(レポートコード, メンバーキー, 映った pull 数)` だけ。
--   名前を pull 行の隣に置くと `fflogs_fights.death_events` (ジョブ名のみで
--   意図的に名前を持たない) と結合できてしまい、「誰が落ちたか」を復元
--   できる状態になる。突合結果だけならその経路が存在しない。
--
-- 対応表は `native_schedule_members.fflogs_character_name` (下記)。表示名
-- での一致も試すので、表示名がキャラ名と同じ固定では入力不要。
--
-- データ初期化 (`admin-actions.ts`) の対象には**入れない** — native
-- スケジュールの表 (sessions / members / attendances) がどれも対象外で、
-- 出席の突合結果はその一族だからである (メンバーが残るのに出席履歴だけ
-- 消えると、W-19 の履歴が黙って欠ける)。
CREATE TABLE IF NOT EXISTS public.fflogs_attendance_actuals (
  -- レポート単位で持つ (JST 暦日ではなく) 理由: 同期は時間予算で途中打ち切り
  -- になることがあり、日単位で「今回拾えた pull 数」を上書きすると、
  -- **一部のレポートしか取れなかった回に pull 数が減って「○ なのに不在」を
  -- 捏造する**。レポート単位なら 1 レポート = 1 回の書き込みで冪等になり、
  -- 日の値は読み出し時に合計すればよい。
  report_code     text NOT NULL,
  -- native_schedule_members.discord_user_id。FK は張らない
  -- (category_link_reads と同じ方針 — メンバー行を消しても履歴を壊さない。
  --  孤児行は is_active なメンバーとの突き合わせで自然に無視される)。
  discord_user_id text NOT NULL,
  -- JST 暦日 ("YYYY-MM-DD")。fflogs_fights.session_date と同じ値を非正規化
  -- して持つ (日単位の読み出しを 1 クエリで済ませるため)。
  session_date    text,
  -- そのレポートで「この人が映っていた」pull 数。0 の行は作らない。
  -- 「○ なのに 1 pull だけ」= 実質不参加を見分けるために持つ。個人の
  -- パフォーマンス値ではないので序列化にはならない。
  pulls           integer NOT NULL DEFAULT 0,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (report_code, discord_user_id)
);
-- 日単位の読み出し (W-19 の突合表)。
CREATE INDEX IF NOT EXISTS fflogs_attendance_actuals_date_idx
  ON public.fflogs_attendance_actuals(session_date);
-- 「このメンバーの出席履歴」方向の引き (W-19 の本人向け履歴)。
CREATE INDEX IF NOT EXISTS fflogs_attendance_actuals_user_idx
  ON public.fflogs_attendance_actuals(discord_user_id);
ALTER TABLE public.fflogs_attendance_actuals
  DROP CONSTRAINT IF EXISTS fflogs_attendance_actuals_sane;
ALTER TABLE public.fflogs_attendance_actuals
  ADD CONSTRAINT fflogs_attendance_actuals_sane
  CHECK (
    char_length(report_code) <= 64
    AND char_length(discord_user_id) <= 64
    AND (session_date IS NULL OR char_length(session_date) <= 20)
    AND pulls >= 0
  ) NOT VALID;

DROP TRIGGER IF EXISTS set_updated_at_fflogs_attendance_actuals
  ON public.fflogs_attendance_actuals;
CREATE TRIGGER set_updated_at_fflogs_attendance_actuals
  BEFORE UPDATE ON public.fflogs_attendance_actuals
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 対応表で解決できなかった名前の控え。**これは名前を持つ**が、
--   - メンバーに紐づいていない名前だけ (紐づいたら DELETE する)
--   - pull 単位の情報を持たない (日付は「最後に見た日」1 つだけ)
-- なので、死亡イベント (pull 単位・ジョブのみ) と結合しても個人を復元
-- できない。admin が「この名前は誰か」を対応表に入れるためだけの一覧。
CREATE TABLE IF NOT EXISTS public.fflogs_attendance_unresolved (
  character_name    text PRIMARY KEY,
  pulls             integer NOT NULL DEFAULT 0,
  last_session_date text,
  updated_at        timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.fflogs_attendance_unresolved
  DROP CONSTRAINT IF EXISTS fflogs_attendance_unresolved_sane;
ALTER TABLE public.fflogs_attendance_unresolved
  ADD CONSTRAINT fflogs_attendance_unresolved_sane
  CHECK (
    char_length(character_name) <= 64
    AND character_name !~ '[[:cntrl:]]'
    AND pulls >= 0
    AND (last_session_date IS NULL OR char_length(last_session_date) <= 20)
  ) NOT VALID;

DROP TRIGGER IF EXISTS set_updated_at_fflogs_attendance_unresolved
  ON public.fflogs_attendance_unresolved;
CREATE TRIGGER set_updated_at_fflogs_attendance_unresolved
  BEFORE UPDATE ON public.fflogs_attendance_unresolved
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---- 6b-12. 練習ログの「日」を YYYY-MM-DD にそろえる (2026-10-05) -------
-- 日程の Logs (schedule_past_session_logs / native_schedule_session_logs) から
-- 付いたレポートは、日程の rawDate (`2026/10/04(日) 21:30~0:00`) がそのまま
-- session_date に入っていた (それ以外は `2026-10-04`)。形が混ざると:
--   - 出席の自動突合の保存が上の CHECK (20 文字以内) に当たって丸ごと失敗する
--   - 取り直しの判定が日付を読めず、毎回取り直す
--   - 練習ログの日が割れ、並び順・トレンド・週のまとめの範囲がずれる
-- 書き込みはアプリ側 (`src/lib/session-date.ts`) でそろえたので、既存の行を
-- ここで一度だけ書き換える。rawDate の先頭の日付は開催日なので意味は変わらない。
--
-- 冪等: rawDate の形 (`YYYY/M/D…`) の行だけを対象にし、書き換えた後は対象外になる。
-- **日付として読めない行が 1 行あってもデプロイ全体を止めない**よう、行ごとに
-- 例外を受けて飛ばす (NOTICE に残す。その行は読み取り側 `fightDate` が開始時刻の
-- JST 暦日で補う)。
DO $$
DECLARE
  t record;
  r record;
BEGIN
  FOR t IN
    SELECT * FROM (VALUES
      ('fflogs_fights', 'session_date'),
      ('fflogs_report_syncs', 'session_date'),
      ('fflogs_attendance_actuals', 'session_date'),
      ('fflogs_attendance_unresolved', 'last_session_date')
    ) AS v(tbl, col)
  LOOP
    FOR r IN EXECUTE format(
      'SELECT ctid AS row_id, %I AS val FROM public.%I WHERE %I ~ %L',
      t.col, t.tbl, t.col, '^\d{4}/\d{1,2}/\d{1,2}'
    )
    LOOP
      BEGIN
        EXECUTE format('UPDATE public.%I SET %I = $1 WHERE ctid = $2', t.tbl, t.col)
          USING to_char(
                  make_date(
                    (regexp_match(r.val, '^(\d{4})/(\d{1,2})/(\d{1,2})'))[1]::int,
                    (regexp_match(r.val, '^(\d{4})/(\d{1,2})/(\d{1,2})'))[2]::int,
                    (regexp_match(r.val, '^(\d{4})/(\d{1,2})/(\d{1,2})'))[3]::int
                  ),
                  'YYYY-MM-DD'
                ),
                r.row_id;
      EXCEPTION WHEN others THEN
        RAISE NOTICE '[session_date] %.% の % を書き換えられませんでした: %',
          t.tbl, t.col, r.val, SQLERRM;
      END;
    END LOOP;
  END LOOP;
END $$;

-- ---- 6b-13. 練習ログの手動の記録 (2026-11-08) -----------------------------
-- ACT が使えなかった日は FFLogs にログを上げられず、練習ログの集計 (総 pull・
-- 層ごとの pull・練習日数・ログ合計・到達度・討伐数) からその日が抜ける。
-- その日の分を **日単位の要約** で足す (ユーザーの選択「日の要約」)。
--
-- 1 行 = (コンテンツ, 練習日)。区間 (零式の層 / 絶のフェーズ) ごとの値は
-- segments の jsonb 配列に持つ:
--   [{ "encounter": 101 | null, "phase": 3 | null,
--      "pulls": 12, "kills": 2, "best": 23.4 | null }, ...]
--   - encounter: 零式の層 (FFLogs の encounter ID。層の番号はログの encounter の
--     最小から数えるので、番号で持つと下の層のログが後から入ったときにずれる)
--   - phase: 絶のフェーズ
--   - best: 区間での最良の残 HP% (討伐があれば 0 とみなす)
-- 形の検査は書き込む Server Action (`src/lib/practice-log-manual.ts` の
-- `validateManualDayInput`) が持つ。DB は配列であることと件数だけ見る
-- (ミス注釈のタグと同じく、形を DB に焼くと変えるたびにデプロイ順で弾かれる)。
--
-- ⚠ **偽の pull を fflogs_fights に入れない。** 同期・重複の判定・動画・注釈が
-- すべて FFLogs のレポートを前提にしている。手動の記録は日単位で決まる集計
-- (数・到達・討伐・日数・ログ合計) にだけ足し、戦闘時間・最速・ノーデス・
-- ワイプ原因・フェーズ滞在時間には入れない。
--
-- 書き込みは admin (7 章の汎用ループ。「ログを同期」と同じ権限)。
CREATE TABLE IF NOT EXISTS public.practice_log_manual_days (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id   uuid NOT NULL REFERENCES public.categories(id) ON DELETE CASCADE,
  session_date  text NOT NULL,
  segments      jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- 練習時間 (分)。ログ合計に足す。分からなければ NULL。
  log_minutes   integer,
  note          text,
  created_by_id text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (category_id, session_date)
);
-- 日の範囲での読み出し (週のまとめ・欠けている日の判定は全コンテンツを日で引く)。
CREATE INDEX IF NOT EXISTS practice_log_manual_days_date_idx
  ON public.practice_log_manual_days(session_date);
ALTER TABLE public.practice_log_manual_days
  DROP CONSTRAINT IF EXISTS practice_log_manual_days_sane;
ALTER TABLE public.practice_log_manual_days
  ADD CONSTRAINT practice_log_manual_days_sane
  CHECK (
    session_date ~ '^\d{4}-\d{2}-\d{2}$'
    AND jsonb_typeof(segments) = 'array'
    AND jsonb_array_length(segments) BETWEEN 1 AND 12
    AND (log_minutes IS NULL OR log_minutes BETWEEN 0 AND 1440)
    AND (note IS NULL OR (char_length(note) <= 200 AND note !~ '[[:cntrl:]]'))
    AND (created_by_id IS NULL OR char_length(created_by_id) <= 64)
  );

DROP TRIGGER IF EXISTS set_updated_at_practice_log_manual_days
  ON public.practice_log_manual_days;
CREATE TRIGGER set_updated_at_practice_log_manual_days
  BEFORE UPDATE ON public.practice_log_manual_days
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 2026-10-30 から Supabase は新しい表を、明示の GRANT があるまで Data API に
-- 出さない (`scripts/check-rls-enabled.mjs` の節)。行の可否は 7 章の汎用ループの
-- ポリシー (読み取りはメンバー、書き込みは admin) が決め、ここはロールの権限だけ:
--   - authenticated: 読み書き (ポリシーで admin の書き込みだけ通る)
--   - service_role: 週のまとめ (cron) と欠けている日の判定 (公開デモ) が読む
--   - anon: 公開デモだけ読み取り (7-0 の SELECT と同じ分岐)。本番は何も持たない
REVOKE ALL ON public.practice_log_manual_days FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.practice_log_manual_days TO authenticated;
GRANT ALL ON public.practice_log_manual_days TO service_role;
DO $$
BEGIN
  IF coalesce(current_setting('app.public_demo', true), '') = 'true' THEN
    GRANT SELECT ON public.practice_log_manual_days TO anon;
  END IF;
END $$;

-- ---- 6b-14. 分析メモ (外部の AI が作った練習の分析、2026-12-23) ---------
-- 外部連携 (`POST /api/v1/analysis-memos`、範囲 `write:analysis`) が下書きを送り、
-- 管理者が練習ログの画面で承認したものだけをメンバーに見せる。
--
-- - 対象 = (コンテンツ, 種別, subject_key)。subject_key は日次なら練習日、週次なら
--   対象の週の始まりの火曜日。**1 つの対象に、下書き 1 件・承認済み 1 件まで**
--   (下の部分 unique 索引)。前の版は archived で残す
-- - kind の値は縛らない (種別の定義は `src/lib/analysis-memo.ts`。DB に焼くと、
--   種別を足すたびにデプロイ順で弾かれる。ミス注釈のタグと同じ方針)
-- - 字数・件数の上限もアプリ側が持つ。ここの CHECK は大きさの歯止めだけ
-- - content_hash は AI が送った原文のハッシュ。同じ内容の再送を見分けるのと、
--   承認する人が「見た内容」と今の内容が同じかを確かめるのに使う
-- - pulls_at_post は受けた時点の、対象の期間の pull 数 (サーバーが数える)。後から
--   ログが増えたことを画面で知らせる
-- - owner_discord_id / author_label は書いた連携先 (キーを作った人と、キーの名前)。
--   キーの行は指さない — キーは作り直すので、行を指すと作り直した後に自分の
--   下書きを更新できなくなる (データの書き出しにもキーは含めない)
CREATE TABLE IF NOT EXISTS public.analysis_memos (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id      uuid NOT NULL REFERENCES public.categories(id) ON DELETE CASCADE,
  kind             text NOT NULL,
  subject_key      text NOT NULL,
  status           text NOT NULL DEFAULT 'draft'
                   CHECK (status IN ('draft','approved','archived')),
  title            text NOT NULL,
  summary          text NOT NULL,
  findings         jsonb NOT NULL,
  body             text,
  generator        text NOT NULL,
  data_as_of       timestamptz NOT NULL,
  pulls_at_post    integer,
  content_hash     text NOT NULL,
  edited           boolean NOT NULL DEFAULT false,
  archived_reason  text
                   CHECK (archived_reason IN ('rejected','withdrawn','replaced')),
  review_note      text,
  owner_discord_id text,
  author_label     text NOT NULL DEFAULT '',
  reviewed_by_id   text,
  reviewed_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS analysis_memos_one_draft
  ON public.analysis_memos(category_id, kind, subject_key) WHERE status = 'draft';
CREATE UNIQUE INDEX IF NOT EXISTS analysis_memos_one_approved
  ON public.analysis_memos(category_id, kind, subject_key) WHERE status = 'approved';
CREATE INDEX IF NOT EXISTS analysis_memos_list_idx
  ON public.analysis_memos(category_id, status, subject_key DESC);
ALTER TABLE public.analysis_memos
  DROP CONSTRAINT IF EXISTS analysis_memos_sane;
ALTER TABLE public.analysis_memos
  ADD CONSTRAINT analysis_memos_sane
  CHECK (
    kind ~ '^[a-z][a-z-]{0,31}$'
    AND char_length(subject_key) BETWEEN 1 AND 64
    AND subject_key !~ '[[:cntrl:]]'
    AND char_length(title) BETWEEN 1 AND 400
    AND char_length(summary) BETWEEN 1 AND 8000
    AND jsonb_typeof(findings) = 'array'
    AND octet_length(findings::text) <= 400000
    AND (body IS NULL OR char_length(body) <= 100000)
    AND char_length(generator) BETWEEN 1 AND 200
    AND content_hash ~ '^[0-9a-f]{64}$'
    AND (pulls_at_post IS NULL OR pulls_at_post >= 0)
    AND ((status = 'archived') = (archived_reason IS NOT NULL))
    AND (review_note IS NULL OR char_length(review_note) <= 2000)
    AND (owner_discord_id IS NULL OR char_length(owner_discord_id) <= 64)
    AND char_length(author_label) <= 100
    AND (reviewed_by_id IS NULL OR char_length(reviewed_by_id) <= 64)
  );

DROP TRIGGER IF EXISTS set_updated_at_analysis_memos ON public.analysis_memos;
CREATE TRIGGER set_updated_at_analysis_memos
  BEFORE UPDATE ON public.analysis_memos
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 触るのは service role のサーバーコードだけ (7 章で RLS を有効にし、ポリシーは
-- 張らない)。下書きは承認の前の AI の文で、名前などが混ざっていることもあるので、
-- ブラウザから直接は読ませない。公開デモの anon にも配らない。
REVOKE ALL ON public.analysis_memos FROM anon, authenticated;
GRANT ALL ON public.analysis_memos TO service_role;

-- 下書きを 1 件受ける。「今の下書きを見る → 書く」を 1 回で行う (別々に行うと、
-- 定期タスクの再実行が重なったときに 2 件目を作ろうとして失敗する)。
-- 返すのは { id, status, result }。result は created / updated / unchanged。
--
-- - 同じ内容 (content_hash) を同じ連携先がもう送っていれば、書かずにそれを返す。
--   **却下したメモは、再送では下書きに戻らない**。承認待ちの別の版があっても、その版は
--   変えない (2026-12-29。前は先に上書きしていて、却下した内容が承認待ちに戻り、
--   待っていた版が消えた)
-- - 別の連携先の下書きは上書きしない (`analysis_memo_draft_taken`)
-- - 承認されないまま溜められる数は p_draft_limit まで (`analysis_memo_draft_limit`)
CREATE OR REPLACE FUNCTION public.save_analysis_memo_draft(
  p_category_id      uuid,
  p_kind             text,
  p_subject_key      text,
  p_title            text,
  p_summary          text,
  p_findings         jsonb,
  p_body             text,
  p_generator        text,
  p_data_as_of       timestamptz,
  p_pulls_at_post    integer,
  p_content_hash     text,
  p_owner_discord_id text,
  p_author_label     text,
  p_draft_limit      integer
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
DECLARE
  found_row public.analysis_memos;
  past_row public.analysis_memos;
  open_drafts integer;
BEGIN
  -- 書いた相手が決まらない下書きは受けない (誰の上限にも数えられない)。
  IF p_owner_discord_id IS NULL OR p_owner_discord_id = '' THEN
    RAISE EXCEPTION 'analysis_memo_owner_required'
      USING ERRCODE = 'check_violation';
  END IF;
  -- 下書きと承認を 1 件ずつにする (`approve_analysis_memo` と同じ鍵)。
  PERFORM pg_advisory_xact_lock(hashtextextended('analysis_memos', 0));

  SELECT * INTO found_row
    FROM public.analysis_memos m
   WHERE m.category_id = p_category_id
     AND m.kind = p_kind
     AND m.subject_key = p_subject_key
     AND m.status = 'draft'
     -- 却下 (この鍵を取らない UPDATE) と重なっても、却下した行を書き換えない。
     FOR UPDATE;
  IF FOUND THEN
    IF found_row.owner_discord_id IS DISTINCT FROM p_owner_discord_id
       OR found_row.author_label <> p_author_label THEN
      RAISE EXCEPTION 'analysis_memo_draft_taken'
        USING ERRCODE = 'check_violation';
    END IF;
    IF found_row.content_hash = p_content_hash THEN
      RETURN jsonb_build_object('id', found_row.id, 'status', 'draft', 'result', 'unchanged');
    END IF;
  END IF;

  -- もう受けて、却下・取り下げ・承認が済んだ内容か。⚠ 下の下書きの更新より先に見る。
  SELECT * INTO past_row
    FROM public.analysis_memos m
   WHERE m.category_id = p_category_id
     AND m.kind = p_kind
     AND m.subject_key = p_subject_key
     AND m.content_hash = p_content_hash
     -- 新しい版に置き換わった旧版は数えない (前の内容に戻した分析も送れる)。
     AND m.archived_reason IS DISTINCT FROM 'replaced'
     AND m.owner_discord_id = p_owner_discord_id
     AND m.author_label = p_author_label
   ORDER BY m.created_at DESC
   LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('id', past_row.id, 'status', past_row.status, 'result', 'unchanged');
  END IF;

  -- 新しい内容で、承認待ちがあれば、それを書き換える (無ければ id は NULL)。
  IF found_row.id IS NOT NULL THEN
    UPDATE public.analysis_memos m
       SET title = p_title,
           summary = p_summary,
           findings = p_findings,
           body = p_body,
           generator = p_generator,
           data_as_of = p_data_as_of,
           pulls_at_post = p_pulls_at_post,
           content_hash = p_content_hash
     WHERE m.id = found_row.id;
    RETURN jsonb_build_object('id', found_row.id, 'status', 'draft', 'result', 'updated');
  END IF;

  SELECT count(*) INTO open_drafts
    FROM public.analysis_memos m
   WHERE m.status = 'draft'
     AND m.owner_discord_id = p_owner_discord_id
     AND m.author_label = p_author_label;
  IF open_drafts >= p_draft_limit THEN
    RAISE EXCEPTION 'analysis_memo_draft_limit'
      USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO public.analysis_memos
    (category_id, kind, subject_key, title, summary, findings, body, generator,
     data_as_of, pulls_at_post, content_hash, owner_discord_id, author_label)
  VALUES
    (p_category_id, p_kind, p_subject_key, p_title, p_summary, p_findings, p_body, p_generator,
     p_data_as_of, p_pulls_at_post, p_content_hash, p_owner_discord_id, p_author_label)
  RETURNING * INTO found_row;
  RETURN jsonb_build_object('id', found_row.id, 'status', 'draft', 'result', 'created');
END
$fn$;

-- 下書きを承認する。前の承認済みを archived (replaced) にするのと同時に行う
-- (別々に行うと、間で失敗したときに承認済みが 1 件も無くなる)。
-- 返すのは ok / missing (行が無い) / not_draft (もう承認・却下された) /
-- changed (承認する人が見た後に、AI が下書きを送り直した)。
CREATE OR REPLACE FUNCTION public.approve_analysis_memo(
  p_id            uuid,
  p_expected_hash text,
  p_title         text,
  p_summary       text,
  p_findings      jsonb,
  p_body          text,
  p_edited        boolean,
  p_reviewer_id   text
)
RETURNS text
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
DECLARE
  memo public.analysis_memos;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('analysis_memos', 0));
  SELECT * INTO memo FROM public.analysis_memos m WHERE m.id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'missing';
  END IF;
  IF memo.status <> 'draft' THEN
    RETURN 'not_draft';
  END IF;
  IF memo.content_hash <> p_expected_hash THEN
    RETURN 'changed';
  END IF;
  UPDATE public.analysis_memos m
     SET status = 'archived',
         archived_reason = 'replaced'
   WHERE m.category_id = memo.category_id
     AND m.kind = memo.kind
     AND m.subject_key = memo.subject_key
     AND m.status = 'approved';
  UPDATE public.analysis_memos m
     SET status = 'approved',
         title = p_title,
         summary = p_summary,
         findings = p_findings,
         body = p_body,
         edited = p_edited,
         reviewed_by_id = p_reviewer_id,
         reviewed_at = now()
   WHERE m.id = p_id;
  RETURN 'ok';
END
$fn$;

REVOKE EXECUTE ON FUNCTION
  public.save_analysis_memo_draft(uuid, text, text, text, text, jsonb, text, text, timestamptz, integer, text, text, text, integer)
  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION
  public.approve_analysis_memo(uuid, text, text, text, jsonb, text, boolean, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.save_analysis_memo_draft(uuid, text, text, text, text, jsonb, text, text, timestamptz, integer, text, text, text, integer)
  TO service_role;
GRANT EXECUTE ON FUNCTION
  public.approve_analysis_memo(uuid, text, text, text, jsonb, text, boolean, text)
  TO service_role;

-- ---- 6b-15. 分析メモをどこまで見たか (新着の印、2026-12-24) -------------
-- 練習ログの「AI の分析」に、メンバーごとの新着の印を出す。1 行 = (コンテンツ,
-- メンバー)。
--
-- - seen_at は、カードを開いたときに画面に出ていた分析のうち、いちばん新しい公開の
--   時刻 (`analysis_memos.reviewed_at`)。開いた時刻ではない — 画面を出した後に公開
--   されたものを、見たことにしないため
-- - **1 件ごとの既読は持たない**。誰が何を読んだかを残さず、印は本人にだけ出す
--   (管理者にも、誰が見ていないかは出さない)
-- - メンバーの行への FK は張らない (category_link_reads と同じ方針)
CREATE TABLE IF NOT EXISTS public.analysis_memo_views (
  category_id     uuid NOT NULL
                  REFERENCES public.categories(id) ON DELETE CASCADE,
  discord_user_id text NOT NULL
                  CHECK (char_length(discord_user_id) BETWEEN 1 AND 64),
  seen_at         timestamptz NOT NULL,
  PRIMARY KEY (category_id, discord_user_id)
);
-- 触るのは service role のサーバーコードだけ (7 章で RLS を有効にし、ポリシーは張らない)。
REVOKE ALL ON public.analysis_memo_views FROM anon, authenticated;
GRANT ALL ON public.analysis_memo_views TO service_role;

-- ---- 7. RLS — SELECT 解放 / 書き込みは admin (is_admin claim) のみ ----
-- TODO #36 phase 1 (2.1, 2026-04-29): 書き込みを `TO authenticated` に。
-- TODO #36 phase 2 (2.1, 2026-04-29): さらに `auth.jwt()->>is_admin` を
--   WITH CHECK に組み込み、RLS 層でも admin role を要求する。
--
--   設計:
--   - SELECT: anon + authenticated 解放 (Realtime / 公開読み取り温存)
--   - INSERT/UPDATE/DELETE: authenticated かつ
--     `auth.jwt()->'app_metadata'->>'is_admin' = 'true'` のときのみ通す
--   - is_admin は OAuth callback で `DISCORD_ADMIN_ROLE_IDS` env と
--     `discord_roles` の交差で計算され、`auth.users.app_metadata.is_admin`
--     に書き込まれる。Supabase が JWT を発行する際 app_metadata 全体が
--     claim として同梱される。
--   - 環境変数未設定時は `userIsAdmin()` が `false` を返す (fail-closed、
--     2.x で fail-open から変更)。env 設定を忘れた fork で全 guild メンバーが
--     RLS write を通過するリスクを断つため、未設定 = 全員 非admin = write deny。
--
--   既存 user の JWT が古い (is_admin claim 無し) 場合、RLS は false 扱
--   いで write を deny する。1 時間以内の auto-refresh で claim が乗っ
--   てくる、もしくはサインアウト → 再ログインで即時解決。
--
-- アプリ層の admin role 制限 (`assertAdminResult`) は Server Action の
-- 入口で引き続きかかる (三重防御: proxy gate / app admin gate / RLS)。
--
-- dev bypass 環境 (`DEV_AUTH_BYPASS=true`) では Supabase auth session を
-- 持たないため、`createClient()` 側で `SUPABASE_SERVICE_ROLE_KEY` 経由
-- の service role client に切替えて RLS をバイパスする。production では
-- `NODE_ENV=production` でこの分岐は走らない。

ALTER TABLE public.categories                    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.category_links                ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.category_gphoto_albums        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_settings                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.schedule_past_sessions        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.schedule_past_session_logs    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.recruitment_templates         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.category_macros               ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.schedule_session_memos        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loot_items                    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loot_entries                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mitigation_phases             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mitigation_entries            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.strategy_docs                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tags                          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.native_schedules              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.native_schedule_sessions      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.native_schedule_members       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.native_schedule_attendances   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.native_schedule_session_logs  ENABLE ROW LEVEL SECURITY;
-- TODO #94 (2026-08-28): 6b 章の追加テーブル。
ALTER TABLE public.category_waymarks             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.category_bis_links            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.category_bis_slots            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loot_weekly_checks            ENABLE ROW LEVEL SECURITY;
-- 2026-09-07 (マージ前レビューで検出): この表は **30 テーブル中ただ 1 つ
-- RLS が有効になっていなかった**。schema.sql には (関数以外の) 明示 GRANT が
-- 無く Supabase の default privileges で anon / authenticated が DML 権限を
-- 持つため、RLS 無しでは
--   - INSERT … 任意のレポートを恒久的に取り込み不可にできる (機能の否認)
--   - DELETE … admin が除外した誤取り込みレポートを復活させられる
-- が誰にでもできる状態だった。W-5 (レポート自動発見) はこの表を「発見しても
-- 取り込まない」ゲートとして参照するので、ゲート自体を閉じておく。
--
-- ⚠ policy を張らない形 (category_link_reads と同じ) には **できない**。
-- 同期処理 (`collectReportRefs` / 発見ブロック) と admin の「ログ削除」は
-- どちらも service role ではなく **ユーザースコープのクライアント**で
-- この表を読み書きしているため、policy 0 本にすると除外リストが黙って
-- 空になり (SELECT が 0 行)、除外したレポートが毎回復活する。
-- 下の 7 章の汎用ループに載せて「SELECT 開放 / 書き込みは admin」にする。
ALTER TABLE public.fflogs_report_blocklist       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fflogs_fights                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fflogs_report_syncs           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fflogs_report_videos          ENABLE ROW LEVEL SECURITY;
-- 2026-11-08: 練習ログの手動の記録 (6b-13)。下の汎用ループに載せる。
ALTER TABLE public.practice_log_manual_days      ENABLE ROW LEVEL SECURITY;
-- W-27 (2026-09-07): category_link_reads は **policy を 1 つも張らない**。
-- RLS 有効 + policy なし = anon / authenticated からは読み書き不可で、
-- service role だけが通る。誰が何を読んだかの生データを公開 anon key で
-- 列挙されないようにするための意図的な設計 (7-0 の policy ループにも
-- 入れていない)。読み取りは src/lib/supabase/category-link-reads.ts が
-- 集計してから返し、書き込みは Server Action が本人 row だけを触る
-- (loot_weekly_checks / native_schedule_members.comment と同じ経路)。
ALTER TABLE public.category_link_reads           ENABLE ROW LEVEL SECURITY;
-- W-6 (2026-09-08): 出席の突合結果も **policy を張らない**。
-- 「誰がどの日に来ていたか」の生データを公開 anon key で列挙されないように
-- するための意図的な設計 (category_link_reads と同じ形)。読み取りは
-- src/lib/server/attendance-actuals.ts が可視範囲 (本人 or admin) を
-- 適用してから返し、書き込みは同期処理が service role で行う。
ALTER TABLE public.fflogs_attendance_actuals    ENABLE ROW LEVEL SECURITY;
-- W-7 (2026-09-08): ミス注釈も **policy を張らない**。誰がどの pull に何の
-- タグを付けたかは、公開 anon key で列挙されると「個人責任の可視化」その
-- ものになる。読み出しは Server Action / server モジュールが行い、
-- 書き込みは本人 or チーム帰属のみを Server Action が強制する。
ALTER TABLE public.fflogs_pull_notes            ENABLE ROW LEVEL SECURITY;
-- B-3 (2026-09-08): 学習パスの進捗も **policy を張らない**。誰がどこまで
-- 見たかを公開 anon key で列挙されると「進んでいない人」の可視化になる。
-- 読み書きは Server Action が本人 (と集計) だけを通す。
ALTER TABLE public.category_onboarding_steps    ENABLE ROW LEVEL SECURITY;
-- L-10 (2026-09-09): ジョブの割り当ても **policy を張らない**。
-- 読み書きは Server Action が本人 (と admin) だけを通す service role 経路
-- だけで、クライアントから直接引く用途が無い。7-0 の汎用ループにも
-- 入れていないので、SELECT を開けたい場合はここを変えること。
ALTER TABLE public.native_schedule_member_jobs  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fflogs_attendance_unresolved ENABLE ROW LEVEL SECURITY;
-- W-35 (2026-09-07): fflogs_notify_state も **policy を張らない**。
-- 同期 (cron / admin の手動同期) だけが service role で読み書きする内部
-- 状態で、クライアントから読む用途が無い。
ALTER TABLE public.fflogs_notify_state           ENABLE ROW LEVEL SECURITY;
-- 2026-12-23: 分析メモも **policy を張らない** (6b-14)。承認の前の下書きを
-- ブラウザから直接読ませないため。権限も同じ章で外してある。
ALTER TABLE public.analysis_memos                ENABLE ROW LEVEL SECURITY;
-- 2026-12-24: 分析メモをどこまで見たかも **policy を張らない** (6b-15)。本人の分だけを
-- サーバーが読み書きする。
ALTER TABLE public.analysis_memo_views           ENABLE ROW LEVEL SECURITY;

-- ---- 7-0. 公開デモ用トグル (2026-08-05 監査 H-2) --------------------------
--
-- 既定では SELECT を `TO authenticated` に閉じる。以前は全 19 テーブルに
-- `FOR SELECT TO anon, authenticated USING (true)` を張っていたが、
-- `/login` が未認証公開で、そこのログインボタンが `@/lib/supabase/client` を
-- dynamic import するため `NEXT_PUBLIC_SUPABASE_ANON_KEY` はビルド時
-- インラインされたチャンクとして誰でも取得できる。anon key の公開自体は
-- 設計どおり (NEXT_PUBLIC_ は公開前提) だが、RLS 側が anon に全開放して
-- いたことと噛み合い、guild 外の第三者が Supabase REST を直叩きして
--   - native_schedule_members  → 全メンバーの Discord snowflake / 表示名
--   - categories + category_links → required_role_ids で制限したカテゴリの中身
--   - app_settings             → schedule_url (URL-as-capability)、通知先 ID
--   - schedule_session_memos / native_schedule_attendances → 全メモ・全出欠
-- を読める状態だった。Supabase REST は Vercel proxy の外側にあるので、
-- proxy のメンバーゲートは読み取りに一切効かない。
--
-- ただし PUBLIC_DEMO_MODE=true のデプロイ (TODO #8 のモックサイト) は
-- 匿名ゲストが anon key で読む前提なので、そこだけ anon SELECT を残す。
--
-- このフラグは **この DO ブロックが適用時に 1 度読むだけ** で、アプリの
-- ランタイムは参照しない (生成された policy が永続する)。したがって永続設定は
-- 不要で、schema.sql と同一セッションで SET すれば足りる:
--
--     psql "$URL" --single-transaction \
--       -c "SET app.public_demo = 'true';" -f supabase/schema.sql
--
-- `deploy-database-demo.yml` がこの形で自動適用するので手動作業は不要。
--
-- ⚠ `ALTER DATABASE ... SET app.public_demo` は使えない。Supabase の postgres
-- ロールは superuser ではなく `permission denied to set parameter` で落ちる
-- (2026-08-05 の初回デプロイで実際に踏んだ)。
--
-- 本番プロジェクトでは SET せずに適用する (= authenticated 限定)。
-- `current_setting(..., true)` は missing_ok なので未設定でもエラーにならない。
--
-- なお `app_settings` はアプリ側の読み取りを service role に寄せた
-- (`src/lib/supabase/app-settings.ts`)。cron の route (`src/app/api/cron/` の
-- 全部) と demo の匿名描画はそちら経由なので、このトグルとは独立に動く。
DO $$
BEGIN
  IF coalesce(current_setting('app.public_demo', true), '') = 'true' THEN
    RAISE NOTICE '[RLS] app.public_demo=true — SELECT を anon にも開放します (公開デモ用)';
  ELSE
    RAISE NOTICE '[RLS] SELECT は authenticated 限定です (本番既定)';
  END IF;
END $$;

-- Replay-safe policy creation: drop then create per (table, action).
DO $$
DECLARE
  t text;
  ops text[] := ARRAY['select','insert','update','delete'];
  op text;
  policy_name text;
  -- SELECT を許可するロール。公開デモのみ anon を含める (7-0 参照)。
  select_roles text := CASE
    WHEN coalesce(current_setting('app.public_demo', true), '') = 'true'
      THEN 'anon, authenticated'
    ELSE 'authenticated'
  END;
  -- 2026-10-07 (セキュリティ精査 H-1): 本番の SELECT はメンバーの印を要求する
  -- (1 章の is_portal_member)。公開デモは anon を含めて従来どおり全行。
  select_using text := CASE
    WHEN coalesce(current_setting('app.public_demo', true), '') = 'true'
      THEN 'true'
    ELSE '(SELECT public.is_portal_member())'
  END;
BEGIN
  FOR t IN SELECT unnest(ARRAY[
    'categories','category_links','category_gphoto_albums',
    'app_settings','schedule_past_sessions',
    'schedule_past_session_logs',
    'recruitment_templates','category_macros',
    -- ⚠ schedule_session_memos は **このループに載せない** (2026-09-09、
    -- TODO #92)。所有者ベースの明示ポリシー (7a-2) に移した。ループの
    -- admin-only policy と OR 評価にすると 1 アクションに 2 本並び、
    -- Supabase lint `multiple_permissive_policies` にも当たる。
    'loot_items','loot_entries',
    'mitigation_phases','mitigation_entries',
    'strategy_docs','tags',
    -- 2026-09-18 (段階 1): スケジュール一覧。SELECT は開放 (全員が名前を
    -- 見る)、書き込みは admin。既定の「SELECT 開放 / 書き込み admin」で足りる。
    'native_schedules',
    'native_schedule_sessions','native_schedule_members',
    -- ⚠ native_schedule_attendances は **このループに載せない**
    -- (2026-09-09)。admin と本人の 2 本が OR 評価で並び、Supabase lint
    -- `multiple_permissive_policies` に当たっていた。7a で 1 アクション
    -- 1 ポリシー (admin OR 本人) にまとめた。
    'native_schedule_session_logs',
    -- TODO #94 (2026-08-28): 6b 章の追加テーブル。いずれも既定の
    -- 「SELECT 開放 / 書き込みは admin」で足りる。loot_weekly_checks の
    -- 本人書き込みは Server Action の service role 経路で通す (6b-3 参照)。
    'category_waymarks','category_bis_links','loot_weekly_checks',
    -- W-23 (2026-09-07): BiS の部位別チェック。SELECT は開放、書き込みは
    -- admin ポリシー + 非 admin は Server Action の service role 経路
    -- (loot_weekly_checks と同じ扱い)。
    'category_bis_slots',
    'fflogs_fights','fflogs_report_syncs','fflogs_report_videos',
    -- 2026-09-07: 取り込み除外リスト。SELECT は同期処理 (ユーザースコープの
    -- クライアント) が読むので開放し、書き込みは admin に限る。
    'fflogs_report_blocklist',
    -- 2026-11-08: 練習ログの手動の記録 (6b-13)。読み取りはメンバー、書き込みは
    -- admin (「ログを同期」と同じ権限)。
    'practice_log_manual_days'
  ]) LOOP
    FOREACH op IN ARRAY ops LOOP
      policy_name := t || '_anon_' || op;
      EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', policy_name, t);
      IF op = 'select' THEN
        -- SELECT は既定で authenticated 限定 (2026-08-05 監査 H-2)。
        -- 公開デモ (app.public_demo=true) のみ anon を含める。Realtime
        -- subscribe はブラウザがユーザーの JWT で張るので authenticated
        -- で足りる。server-side の設定読み取りは service role へ移行済み。
        EXECUTE format(
          'CREATE POLICY %I ON public.%I FOR SELECT TO %s USING (%s)',
          policy_name, t, select_roles, select_using
        );
      ELSIF op = 'insert' THEN
        -- 書き込みは authenticated + is_admin claim (TODO #36 phase 2)。
        -- `auth.jwt() -> 'app_metadata' ->> 'is_admin'` は text なので
        -- 文字列 'true' と比較。NULL の場合 (claim 無し) は deny。
        -- 2026-07-12 監査 B-3: `(SELECT auth.jwt() ...)` に包んで per-row →
        -- per-statement 評価 (initPlan キャッシュ)。単一行 write では差が
        -- 無いが、discord-import / snapshot のバルク upsert が行数分
        -- auth.jwt() を評価していた。意味は等価 (Supabase lint
        -- auth_rls_initplan と同型)。
        EXECUTE format(
          $sql$CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK ((SELECT public.is_portal_admin()))$sql$,
          policy_name, t
        );
      ELSIF op = 'update' THEN
        EXECUTE format(
          $sql$CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING ((SELECT public.is_portal_admin())) WITH CHECK ((SELECT public.is_portal_admin()))$sql$,
          policy_name, t
        );
      ELSIF op = 'delete' THEN
        EXECUTE format(
          $sql$CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING ((SELECT public.is_portal_admin()))$sql$,
          policy_name, t
        );
      END IF;
    END LOOP;
  END LOOP;
END $$;

-- ---- 7a. native_schedule_attendances は admin または本人 (TODO #2 phase 2-A) --
-- 出欠入力は**本人が自分の行を編集する**設計。以前は 7 章ループの admin-only
-- policy と self-row policy の 2 本を OR 評価させていたが、Supabase lint
-- `multiple_permissive_policies` に当たる (1 クエリで 2 本走る) ため、
-- **1 アクション 1 ポリシー (admin OR 本人)** にまとめてループから外した。
--
-- 2.9 follow-up (2026-06-12): 本人 delete が必要。
-- `upsertNativeScheduleAttendanceAction` は「未回答に戻す」を空 symbol →
-- 本人 row DELETE で表現しており、delete が admin-only のままだと非 admin の
-- 操作が 0 行 DELETE + ok:true + 成功 toast の silent fail になっていた
-- (#176 と同クラス、2026-06-12 の RLS 監査で検出)。
--
-- ⚠ SELECT の対象ロールは 7-0 と同じ分岐 (公開デモのみ anon を含める)。
-- 固定値にすると demo のゲストが予定表を読めなくなる。
DO $$
DECLARE
  select_roles text := CASE
    WHEN coalesce(current_setting('app.public_demo', true), '') = 'true'
      THEN 'anon, authenticated'
    ELSE 'authenticated'
  END;
  -- 2026-10-07 (セキュリティ精査 H-1): 本番の SELECT はメンバーの印を要求する
  -- (1 章の is_portal_member)。公開デモは anon を含めて従来どおり全行。
  select_using text := CASE
    WHEN coalesce(current_setting('app.public_demo', true), '') = 'true'
      THEN 'true'
    ELSE '(SELECT public.is_portal_member())'
  END;
  -- admin または本人。`(SELECT auth.jwt())` の形は lint auth_rls_initplan の
  -- 案内どおり (per-statement 1 回評価)。
  admin_or_self text :=
    $expr$(
      (SELECT public.is_portal_admin())
      OR (
        (SELECT public.is_portal_verified_member())
        AND ((SELECT auth.jwt()) -> 'app_metadata' ->> 'discord_id') = discord_user_id
      )
    )$expr$;
BEGIN
  DROP POLICY IF EXISTS native_schedule_attendances_anon_select ON public.native_schedule_attendances;
  DROP POLICY IF EXISTS native_schedule_attendances_anon_insert ON public.native_schedule_attendances;
  DROP POLICY IF EXISTS native_schedule_attendances_anon_update ON public.native_schedule_attendances;
  DROP POLICY IF EXISTS native_schedule_attendances_anon_delete ON public.native_schedule_attendances;
  DROP POLICY IF EXISTS native_schedule_attendances_self_insert ON public.native_schedule_attendances;
  DROP POLICY IF EXISTS native_schedule_attendances_self_update ON public.native_schedule_attendances;
  DROP POLICY IF EXISTS native_schedule_attendances_self_delete ON public.native_schedule_attendances;
  DROP POLICY IF EXISTS native_schedule_attendances_read ON public.native_schedule_attendances;
  DROP POLICY IF EXISTS native_schedule_attendances_write_insert ON public.native_schedule_attendances;
  DROP POLICY IF EXISTS native_schedule_attendances_write_update ON public.native_schedule_attendances;
  DROP POLICY IF EXISTS native_schedule_attendances_write_delete ON public.native_schedule_attendances;

  EXECUTE format(
    'CREATE POLICY native_schedule_attendances_read ON public.native_schedule_attendances FOR SELECT TO %s USING (%s)',
    select_roles, select_using
  );
  EXECUTE format(
    'CREATE POLICY native_schedule_attendances_write_insert ON public.native_schedule_attendances FOR INSERT TO authenticated WITH CHECK %s',
    admin_or_self
  );
  EXECUTE format(
    'CREATE POLICY native_schedule_attendances_write_update ON public.native_schedule_attendances FOR UPDATE TO authenticated USING %s WITH CHECK %s',
    admin_or_self, admin_or_self
  );
  EXECUTE format(
    'CREATE POLICY native_schedule_attendances_write_delete ON public.native_schedule_attendances FOR DELETE TO authenticated USING %s',
    admin_or_self
  );
END $$;

-- ---- 7a-2. schedule_session_memos は所有者ベース (TODO #92、2026-09-09) -----
-- 以前は「ログイン済みメンバーなら誰でも共有メモを編集可」で、書き込みは
-- `USING (true)` だった。2026-09-09 のユーザー決定で **所有者概念を入れる**
-- ことにしたので、insert / update / delete を **所有者 または admin** に限る。
--
-- ⚠ **1 アクション 1 ポリシーにする。** 汎用ループ (7 章) の admin-only policy と
-- 併存させると OR 評価で 2 本走り、Supabase lint
-- `multiple_permissive_policies` にも当たる。そのためこの表はループから外し、
-- SELECT も含めて 4 本ここで作る。
--
-- ⚠ SELECT の対象ロールは 7-0 と同じ分岐 (公開デモのみ anon を含める)。
-- ここを固定値にすると demo のゲストがメモを読めなくなる。
--
-- ⚠ **既存行は `author_user_id IS NULL`**。編集・削除とも admin だけ
-- (2026-10-02 のユーザー決定で L-18 の削除開放を閉じた。監査 S-10)。
-- UI 側の同じ規則は `src/lib/memo-permissions.ts` にある。
--
-- 2026-10-02 監査 S-11: **INSERT は本人の ID でだけ** 作れる (admin の代理
-- 作成をやめた。ユーザー決定「残さない」)。admin が任意の作成者 ID で
-- 作れると、別人のメモとして残り、その人の権限で編集・削除できてしまう。
-- 監査ログも無かった。UPDATE / DELETE は従来どおり所有者 または admin。
DO $$
DECLARE
  select_roles text := CASE
    WHEN coalesce(current_setting('app.public_demo', true), '') = 'true'
      THEN 'anon, authenticated'
    ELSE 'authenticated'
  END;
  -- 2026-10-07 (セキュリティ精査 H-1): 本番の SELECT はメンバーの印を要求する
  -- (1 章の is_portal_member)。公開デモは anon を含めて従来どおり全行。
  select_using text := CASE
    WHEN coalesce(current_setting('app.public_demo', true), '') = 'true'
      THEN 'true'
    ELSE '(SELECT public.is_portal_member())'
  END;
  -- 所有者 または admin。`(SELECT auth.jwt())` の形は lint
  -- auth_rls_initplan の案内どおり (per-statement 1 回評価)。
  owner_or_admin text :=
    $expr$(
      (SELECT public.is_portal_admin())
      OR (
        (SELECT public.is_portal_verified_member())
        AND author_user_id IS NOT NULL
        AND author_user_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'discord_id')
      )
    )$expr$;
  -- 2026-10-02 (S-11): 本人だけ。admin でも他人の ID / NULL では作れない。
  owner_only text :=
    $expr$(
      (SELECT public.is_portal_verified_member())
      AND author_user_id IS NOT NULL
      AND author_user_id = ((SELECT auth.jwt()) -> 'app_metadata' ->> 'discord_id')
    )$expr$;
BEGIN
  DROP POLICY IF EXISTS schedule_session_memos_anon_select ON public.schedule_session_memos;
  DROP POLICY IF EXISTS schedule_session_memos_anon_insert ON public.schedule_session_memos;
  DROP POLICY IF EXISTS schedule_session_memos_anon_update ON public.schedule_session_memos;
  DROP POLICY IF EXISTS schedule_session_memos_anon_delete ON public.schedule_session_memos;
  DROP POLICY IF EXISTS schedule_session_memos_member_insert ON public.schedule_session_memos;
  DROP POLICY IF EXISTS schedule_session_memos_member_update ON public.schedule_session_memos;
  DROP POLICY IF EXISTS schedule_session_memos_member_delete ON public.schedule_session_memos;
  DROP POLICY IF EXISTS schedule_session_memos_read ON public.schedule_session_memos;
  DROP POLICY IF EXISTS schedule_session_memos_owner_insert ON public.schedule_session_memos;
  DROP POLICY IF EXISTS schedule_session_memos_owner_update ON public.schedule_session_memos;
  DROP POLICY IF EXISTS schedule_session_memos_owner_delete ON public.schedule_session_memos;

  EXECUTE format(
    'CREATE POLICY schedule_session_memos_read ON public.schedule_session_memos FOR SELECT TO %s USING (%s)',
    select_roles, select_using
  );
  -- INSERT: 自分の ID でしか作れない (列を送らなければ DEFAULT で入る)。
  -- 2026-10-02 (S-11): admin の代理作成もやめた。
  EXECUTE format(
    'CREATE POLICY schedule_session_memos_owner_insert ON public.schedule_session_memos FOR INSERT TO authenticated WITH CHECK %s',
    owner_only
  );
  EXECUTE format(
    'CREATE POLICY schedule_session_memos_owner_update ON public.schedule_session_memos FOR UPDATE TO authenticated USING %s WITH CHECK %s',
    owner_or_admin, owner_or_admin
  );
  -- DELETE: 所有者 または admin。
  -- 2026-10-02 (S-10): L-18 (2026-09-09) で開けていた「所有者不明の行
  -- (author_user_id IS NULL) はログイン済みメンバーなら誰でも削除できる」
  -- を閉じた (ユーザー決定)。開けている間は、非 admin メンバー 1 人が
  -- PostgREST 直叩きで所有者不明のメモを一括削除できた。所有者不明の行の
  -- 片付けは admin が行う。
  EXECUTE format(
    'CREATE POLICY schedule_session_memos_owner_delete ON public.schedule_session_memos FOR DELETE TO authenticated USING %s',
    owner_or_admin
  );
END $$;

-- ---- 7b. Realtime: REPLICA IDENTITY FULL ------------------------------
-- Without this, Supabase Realtime DELETE events only carry the primary
-- key in the payload — which means the client-side filter
-- `category_id=eq.<id>` (and similar) can't match (the column it's
-- filtering on isn't present), so the subscription doesn't fire and
-- the deleted row stays visible until reload.
--
-- REPLICA IDENTITY FULL ships the entire OLD row in DELETE events, so
-- filters on any column work as expected. Slight WAL overhead, but
-- our row sizes are small.
--
-- 2026-07-12 監査 B-2: FULL は **client 購読があるテーブルのみ** に絞る。
-- 従来は全 19 テーブルに FULL を張っていたが、購読が存在するのは下の
-- 6 テーブルだけで、残り 13 (特に write が最多の native_schedule_attendances
-- と daily insert の schedule_past_sessions 系) は UPDATE/DELETE のたびに
-- 旧行全体を WAL に書く恒常コストだけを払っていた。非購読テーブルは
-- Postgres 既定の DEFAULT (PK のみ) に戻す (冪等)。
-- ⚠ 新しく Realtime 購読 (use-realtime-table / useRealtimeChannel) を追加
--   するときは、ここへの FULL 追加と下 8 章 publication への追加を忘れずに。

ALTER TABLE public.categories                    REPLICA IDENTITY FULL;
ALTER TABLE public.category_links                REPLICA IDENTITY FULL;
ALTER TABLE public.category_gphoto_albums        REPLICA IDENTITY FULL;
ALTER TABLE public.recruitment_templates         REPLICA IDENTITY FULL;
ALTER TABLE public.category_macros               REPLICA IDENTITY FULL;
ALTER TABLE public.category_waymarks             REPLICA IDENTITY FULL;
ALTER TABLE public.schedule_session_memos        REPLICA IDENTITY FULL;

-- 非購読 13 テーブル: DEFAULT (PK) に戻す。過去デプロイで FULL が付いた
-- 既存 DB の掃除を兼ねる (再適用は no-op)。
ALTER TABLE public.app_settings                  REPLICA IDENTITY DEFAULT;
ALTER TABLE public.schedule_past_sessions        REPLICA IDENTITY DEFAULT;
ALTER TABLE public.schedule_past_session_logs    REPLICA IDENTITY DEFAULT;
ALTER TABLE public.loot_items                    REPLICA IDENTITY DEFAULT;
ALTER TABLE public.loot_entries                  REPLICA IDENTITY DEFAULT;
ALTER TABLE public.mitigation_phases             REPLICA IDENTITY DEFAULT;
ALTER TABLE public.mitigation_entries            REPLICA IDENTITY DEFAULT;
ALTER TABLE public.strategy_docs                 REPLICA IDENTITY DEFAULT;
ALTER TABLE public.tags                          REPLICA IDENTITY DEFAULT;
ALTER TABLE public.native_schedules              REPLICA IDENTITY DEFAULT;
ALTER TABLE public.native_schedule_sessions      REPLICA IDENTITY DEFAULT;
ALTER TABLE public.native_schedule_members       REPLICA IDENTITY DEFAULT;
ALTER TABLE public.native_schedule_attendances   REPLICA IDENTITY DEFAULT;
ALTER TABLE public.native_schedule_session_logs  REPLICA IDENTITY DEFAULT;
ALTER TABLE public.category_bis_links            REPLICA IDENTITY DEFAULT;
ALTER TABLE public.loot_weekly_checks            REPLICA IDENTITY DEFAULT;
ALTER TABLE public.fflogs_fights                 REPLICA IDENTITY DEFAULT;
ALTER TABLE public.fflogs_report_syncs           REPLICA IDENTITY DEFAULT;
ALTER TABLE public.fflogs_report_videos          REPLICA IDENTITY DEFAULT;

-- ---- 8. Realtime publication ------------------------------------------
-- 2026-07-12 監査 B-2: publication も client 購読がある 6 テーブルに絞る。
-- 購読ゼロのテーブルが publication に載っていると、write のたびに Realtime
-- サーバーが WAL デコード + ブロードキャスト変換を行う無駄が恒常発生する。
-- 現在の購読 (grep -r useRealtimeTable / channel().on("postgres_changes")):
--   categories            (categories-client.ts / CategorySwitcher)
--   category_links        (category-links-client.ts / videos・strategy)
--   category_gphoto_albums (category-links-client.ts / strategy)
--   category_macros       (category-macros-client.ts / macros)
--   recruitment_templates (recruitment-templates-client.ts / TOP header)
--   schedule_session_memos (schedule-memos-client.ts / TOP schedule-list)
-- ⚠ 新しい購読を追加したら、この ADD 配列 + 上 7b の FULL に必ず追加すること。

DO $$
DECLARE
  t text;
BEGIN
  -- client 購読があるテーブルのみ publication へ。
  FOR t IN SELECT unnest(ARRAY[
    'categories','category_links','category_gphoto_albums',
    'recruitment_templates','category_macros','schedule_session_memos',
    -- TODO #94: ウェイマークはマクロタブ内で macros と同じ live 一覧。
    'category_waymarks'
  ]) LOOP
    BEGIN
      EXECUTE format(
        'ALTER PUBLICATION supabase_realtime ADD TABLE public.%I',
        t
      );
    EXCEPTION
      WHEN duplicate_object THEN
        -- already in publication, ignore
        NULL;
    END;
  END LOOP;

  -- 購読の無い 13 テーブルを publication から外す (過去デプロイで載った分の
  -- 掃除。未登録 / テーブル不存在は no-op 扱いで冪等)。
  FOR t IN SELECT unnest(ARRAY[
    'app_settings','schedule_past_sessions','schedule_past_session_logs',
    'loot_items','loot_entries',
    'mitigation_phases','mitigation_entries',
    'strategy_docs','tags',
    'native_schedules',
    'native_schedule_sessions','native_schedule_members',
    'native_schedule_attendances','native_schedule_session_logs',
    'category_bis_links','loot_weekly_checks',
    'fflogs_fights','fflogs_report_syncs','fflogs_report_videos'
  ]) LOOP
    BEGIN
      EXECUTE format(
        'ALTER PUBLICATION supabase_realtime DROP TABLE public.%I',
        t
      );
    EXCEPTION
      WHEN undefined_object THEN
        -- not in publication, ignore
        NULL;
      WHEN undefined_table THEN
        NULL;
    END;
  END LOOP;
END $$;

-- ---- 9. (欠番) 旧 seed の片付け — 2026-12-09 に撤去 -------------------
-- 2026-05-01 から、1.x 系の seed が入れた 3 件のコンテンツを、名前が初期値の
-- ままなら消す DELETE をここに置いていた。片付けは当時 1 度流れれば済むのに、
-- この schema は main に入るたびに流れるので、**後から同じ URL 識別子と同じ名前で
-- 作ったコンテンツ** (リンク・動画・ログごと) が次の適用で消える形になっていた。
-- 名前が初期値のままの旧 seed の行は、これまでの適用で消えているので、文ごと外した。

-- ---- 9.5. Secrets table (TODO #35, 2.1) -----------------------------
-- 機密値 (FFLogs session cookie / OAuth access+refresh token 等) を
-- AES-256-GCM で暗号化して保管する専用テーブル。アプリ側で encrypt
-- してから INSERT、SELECT 後に decrypt する仕組み。
--
-- 旧設計では `app_settings` に平文で保存していたが、当 repo は RLS
-- が `USING (true)` で全開なため anon key を持つ任意のユーザーが
-- `SELECT value FROM app_settings WHERE key='fflogs_session_cookie'`
-- で盗聴可能だった (HANDOFF security TODO #35)。
--
-- このテーブルは RLS で anon を完全 deny にし、書き込みは service
-- role 経由 (server-side) のみ。SELECT も service role 必須なので、
-- ブラウザ JS から ciphertext すら触れない設計。
--
-- 2026-10-01 監査 S-9: 表名に `public.` を付けた (他の表と揃える)。付いて
-- いないと `scripts/check-rls-enabled.mjs` (CREATE TABLE public.<name> を
-- 拾う) の対象から外れ、下の ENABLE ROW LEVEL SECURITY を消しても CI が
-- 通っていた。適用時の search_path は public なので、指す表は変わらない。
CREATE TABLE IF NOT EXISTS public.secrets (
  key text PRIMARY KEY,
  -- ciphertext は base64 + IV + auth tag を `iv:tag:ciphertext` 形式
  -- (各 base64) で連結したものを保存。アプリ側で解釈する。
  encrypted_value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.secrets ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "secrets deny all anon" ON public.secrets;
-- anon (含 authenticated 一般) を完全に拒否。service role はそもそも
-- RLS をバイパスする (Postgres superuser 相当) ので server からは
-- 読み書き可能。
CREATE POLICY "secrets deny all anon"
  ON public.secrets FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);

-- 2026-08-05 監査 L-4: テーブル権限そのものを落とす。
--
-- schema.sql には (関数以外の) 明示 GRANT/REVOKE が 1 つも無く、Supabase の
-- default privileges で anon / authenticated は `secrets` に対しても DML 権限を
-- 保持していた。上の `USING (false)` ポリシー **1 本だけ** が FFLogs OAuth
-- トークンの暗号文を守っている状態で、ポリシーの消し忘れ / 書き換えが即座に
-- 露出につながる。このテーブルに触るのは service role
-- (`src/lib/server/secret-store.ts`) だけなので、権限自体を剥がして
-- 「ポリシー + 権限」の二重で閉じる。service role は RLS も GRANT も
-- バイパスするため影響しない。
REVOKE ALL ON TABLE public.secrets FROM anon, authenticated;

-- 2026-10-07 セキュリティ精査: ポリシー 0 本 (service role 専用) の 7 表も
-- `secrets` と同じく権限を落とす。今は RLS がポリシー無しで全行を隠しているが、
-- 守っているのは「ポリシーが無いこと」だけで、ダッシュボードで
-- `TO authenticated USING (true)` のようなポリシーが 1 本足されても、CI
-- (deploy-database.yml) の表明は anon の SELECT しか数えないので気付けない。
-- どれも「誰がどの pull に何を付けたか」「誰がいつ出席したか」など、個人に
-- 結び付く表。触るのは service role の Server Action / route / cron だけ
-- (全データ初期化も 2026-10-07 からこの 2 表は service role で消す)。
-- 外部キーの CASCADE は表の所有者の権限で走るので、親の削除は影響しない。
REVOKE ALL ON TABLE
  public.category_link_reads,
  public.fflogs_attendance_actuals,
  public.fflogs_pull_notes,
  public.category_onboarding_steps,
  public.native_schedule_member_jobs,
  public.fflogs_attendance_unresolved,
  public.fflogs_notify_state,
  -- 2026-12-23: 分析メモ (承認の前の下書きを含む)。
  public.analysis_memos,
  -- 2026-12-24: 分析メモをどこまで見たか。
  public.analysis_memo_views
  FROM anon, authenticated;

-- ---- 10. Storage bucket for category background images ---------------
-- Phase 9 (TODO #17 follow-up, 1.9 (2026-04-28)): public bucket so the
-- category card edit dialog can upload local images and the resulting
-- public URL is stored in `categories.background_image_url`.
--
-- TODO #34 強化 (2.1, 2026-04-29):
-- - `file_size_limit = 5MB` を bucket レベルで強制 (anon insert で
--   多量データを送られるのを RLS では無く storage 層で弾く)
-- - `allowed_mime_types` に画像系のみ許可 (`image/svg+xml` は XSS
--   ベクタになり得るので除外)
-- - anon UPDATE / DELETE policy を撤去。ユーザー UI に消去操作は
--   無く、攻撃者が anon key で他人の画像を消すリスクを排除。
--   再アップロード = 別 path (`{Date.now()}-{rand}.{ext}`) なので
--   UPDATE 不要。古い画像のクリーンアップは admin Server Action で
--   別途実装する想定 (現状はオブジェクトストレージに残置でも害なし)。
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'category-backgrounds',
  'category-backgrounds',
  true,
  5242880,  -- 5 MB
  ARRAY['image/png', 'image/jpeg', 'image/webp', 'image/gif']
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "category-backgrounds public read"          ON storage.objects;
DROP POLICY IF EXISTS "category-backgrounds anon insert"          ON storage.objects;
DROP POLICY IF EXISTS "category-backgrounds anon update"          ON storage.objects;
DROP POLICY IF EXISTS "category-backgrounds anon delete"          ON storage.objects;
DROP POLICY IF EXISTS "category-backgrounds authenticated insert" ON storage.objects;
DROP POLICY IF EXISTS "category-backgrounds authenticated delete" ON storage.objects;

-- ⚠ **`category-backgrounds public read` (SELECT) は作らない** (2026-09-09、
-- Supabase lint `public_bucket_allows_listing`)。
--
-- 公開バケットの**表示**は `/storage/v1/object/public/<bucket>/<path>` で
-- 行われ、この経路は `storage.objects` の RLS を見ない (`getPublicUrl` が
-- 作る URL)。つまり SELECT ポリシーが効くのは **一覧列挙 (`list()`)** と
-- 署名 URL 発行だけで、アプリはどちらも使っていない
-- (`grep '\.storage\.from('` の全件が `upload` / `remove` のみ)。
-- 張ったままだと**アップロード済みファイルを誰でも列挙できる**ので外す。
--
-- ⚠ 戻すときは下の DROP の直後にこの SELECT ポリシーを再作成する:
--   CREATE POLICY "category-backgrounds public read" ON storage.objects
--     FOR SELECT USING (bucket_id = 'category-backgrounds');

-- TODO #36 phase 1 (2.1, 2026-04-29): INSERT は authenticated のみ。
-- TODO #36 phase 2 (2.1, 2026-04-29): さらに is_admin claim も要求。
-- Discord OAuth callback で `is_admin` が true で書かれたユーザー
-- (= DISCORD_ADMIN_ROLE_IDS のロール持ち) のみアップロード可能。
-- 2026-07-12 監査 B-3: is_admin 抽出を `(SELECT ...)` に (initPlan、10b と同型)。
CREATE POLICY "category-backgrounds authenticated insert"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'category-backgrounds'
    AND (SELECT public.is_portal_admin())
  );

-- 2026-07-12 監査 B-6: INSERT と対称の is_admin DELETE policy を追加
-- (strategy-images の P3-n と同型)。
-- 注意: deleteCategoryAction の Storage 掃除は service role client で行う
-- ため storage RLS はバイパスされ、本 policy には依存しない。本 policy が
-- 効くのは「ブラウザ (authenticated client) からの孤児掃除」経路で、現状
-- category-backgrounds には image-form-dialog 相当のブラウザ側掃除が未実装。
-- strategy-images との対称性維持 + 将来のブラウザ側掃除への備えとして張る
-- (張っても既存挙動は不変、anon/非 admin は 0 行)。
CREATE POLICY "category-backgrounds authenticated delete"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'category-backgrounds'
    AND (SELECT public.is_portal_admin())
  );

-- ---- 10b. Storage bucket for strategy images (Phase 15, 2026-05-13) ----
-- 攻略タブの画像エントリ (category_links kind=image) 用の public bucket。
-- 仕様は category-backgrounds と完全同型 (5MB / 画像 MIME ホワイトリスト /
-- public read / authenticated + is_admin claim のみ INSERT)。
-- path 規則: `<categoryId>/<timestamp>-<rand>.<ext>` (slug は将来変わる
-- ため UUID の categoryId を採用)。
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'category-strategy-images',
  'category-strategy-images',
  true,
  5242880,  -- 5 MB
  ARRAY['image/png', 'image/jpeg', 'image/webp', 'image/gif']
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "category-strategy-images public read"          ON storage.objects;
DROP POLICY IF EXISTS "category-strategy-images authenticated insert" ON storage.objects;
DROP POLICY IF EXISTS "category-strategy-images authenticated delete" ON storage.objects;

-- ⚠ **`category-strategy-images public read` (SELECT) は作らない** (2026-09-09、
-- Supabase lint `public_bucket_allows_listing`)。
--
-- 公開バケットの**表示**は `/storage/v1/object/public/<bucket>/<path>` で
-- 行われ、この経路は `storage.objects` の RLS を見ない (`getPublicUrl` が
-- 作る URL)。つまり SELECT ポリシーが効くのは **一覧列挙 (`list()`)** と
-- 署名 URL 発行だけで、アプリはどちらも使っていない
-- (`grep '\.storage\.from('` の全件が `upload` / `remove` のみ)。
-- 張ったままだと**アップロード済みファイルを誰でも列挙できる**ので外す。
--
-- ⚠ 戻すときは下の DROP の直後にこの SELECT ポリシーを再作成する:
--   CREATE POLICY "category-strategy-images public read" ON storage.objects
--     FOR SELECT USING (bucket_id = 'category-strategy-images');

CREATE POLICY "category-strategy-images authenticated insert"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'category-strategy-images'
    AND (SELECT public.is_portal_admin())
  );

-- 監査 P3-n (2026-06-19): admin が画像をアップロード→ダイアログをキャンセル /
-- 別 URL で保存 / 重複アップロードすると、参照されない Storage オブジェクトが
-- 孤児として残留する (DELETE policy が無いため client から消せなかった)。
-- INSERT と対称の is_admin DELETE policy を追加し、image-form-dialog が自分の
-- アップロード残骸を後始末できるようにする。
CREATE POLICY "category-strategy-images authenticated delete"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'category-strategy-images'
    AND (SELECT public.is_portal_admin())
  );

-- ============================================================================
-- Section 11-13a: Sample / demo seed data — MOVED to supabase/seed-demo.sql
--
-- 旧 Section 11 (sample 7 categories) は元々 demo 用途であり、本番 fork
-- では空 portal の方が望ましい (運営者が自分のカテゴリを追加するだけ) と
-- ユーザー判断で確定 (TODO #76 follow-up, 2026-05-08)。旧 Section 12
-- (demo bulk seed) と 13a (追加コンテンツ seed) と合わせて完全に
-- seed-demo.sql 側へ集約し、本 schema.sql は DDL / RLS / extensions /
-- 必須 cron のみの純粋なスキーマ定義にする。
--
-- 旧 Section 11 INSERT で本番 fork に既に入ってしまった 7 sample
-- categories の cleanup は **本ファイルでは自動実行しない** (削除挙動が
-- 暗黙的になり既存運用を壊しうるため)。本 PR 後にユーザー側で必要に
-- 応じて手動 SQL で削除する想定 (HANDOFF.md の TODO #76 完了エントリに
-- クリーンアップ用 SQL あり)。
--
-- For demo deploy:        apply schema.sql, then seed-demo.sql
-- For production / fork:  apply schema.sql ONLY
-- ============================================================================

-- ---- 13. Hourly cron for native schedule Discord notify ----------------
-- TODO #2 候補 B (2026-05-08 案 D): Vercel Hobby cron は sub-daily 限定
-- (日 1 回以下) で、毎時 cron を含む vercel.json は build 前 reject される
-- (PR #66/#67/#68 の連続 deploy 失敗で確定、PR #69 で daily に revert 済)。
-- この制約を回避するため、毎時発火を Supabase pg_cron に逃がす。
--
-- 役割分担:
--   * pg_cron: 毎時 0 分 UTC = JST 毎時 0 分発火 (DB 内 scheduler、秒単位精度)
--   * pg_net.http_get: Vercel route URL に Bearer auth で GET (async)
--   * vault: CRON_SECRET を暗号化保管 (Vercel env と同値、ユーザーが手動登録)
--   * route 側 HH gate: getJstHour() が target hour 以降 (上限 20 時) で、
--     その日の分をまだ送っていなければ実通知 (取りこぼした時刻は次の発火で拾う)
--     (`app_settings.native_schedule_discord_notify_hour`)
--
-- 運用前提:
--   1. Supabase Dashboard → SQL Editor で
--      `SELECT vault.create_secret('<CRON_SECRET 値>', 'cron_notify_native_schedule_bearer');`
--      を 1 回だけ実行 (本セクション反映の前後どちらでも OK)
--   2. 叩く先 (自分の本番 URL) を `app.cron_base_url` で渡して本 schema を流す
--      (下の 13-0。2 回目以降は既存ジョブの宛先を引き継ぐので不要)
--   3. 確認: `SELECT jobname, command FROM cron.job;`

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

-- ---- 13-0. HTTP を叩く pg_cron ジョブの登録 (2026-10-01 監査 C-3 / F-5) ----
-- 13 / 13a-2 / 13e の 3 ジョブ (通知・催促・warmup) はどれも「Vercel の route を
-- pg_net で GET する」同じ形なので、登録をこの一時関数 1 本に集める。
--
-- 直した問題:
--   * **公開デモ DB も本番を叩いていた。** この schema は本番と demo の両方に
--     自動適用され、宛先は本番 URL の直書きだった。本番の runtime logs で
--     /login が 24 回/時 (5 分毎 × 2)、毎時の 2 route が各 2 回/時と実測した。
--     毎時の 2 route が同じ分に 2 回届くので、出欠催促の dedup (送信後に印を
--     書く順) は二重メンションになり得た (催促側も 2026-10-01 に先取りへ変更)
--   * **fork が上流の本番を叩いていた。** 直書きの URL は fork でもそのまま
--     登録され、fork の通知・催促は 1 回も発火せず (上流で 401)、しかも fork の
--     CRON_SECRET を上流へ送り続けていた
--
-- 決め方:
--   1. 公開デモ (`app.public_demo` = 'true') では登録しない。既にあれば外す
--      (§7-0 / §15 と同じフラグ。deploy-database-demo.yml が同一セッションで立てる)
--   2. 宛先は `app.cron_base_url` (例 'https://<project>.vercel.app')。
--      未指定なら**既存ジョブの宛先を引き継ぐ** (本番の自動デプロイが毎回
--      URL を渡さなくても今の登録のまま動く)
--   3. どちらも無ければ登録しない (NOTICE で設定方法を出す)。fork が初めて
--      流したときに上流を叩くジョブができない
--
-- 渡し方 (同一セッションで schema より先に流す):
--   psql "$URL" --single-transaction -c "SET app.cron_base_url = 'https://<自分の本番>';" -f supabase/schema.sql
--   SQL Editor なら schema.sql の先頭に `SET app.cron_base_url = '…';` を 1 行足して流す。
--   GitHub Actions (deploy-database.yml) は repository variable `CRON_BASE_URL` を渡す。
--
-- ⚠ 一時関数 (pg_temp) にしているのは、PostgREST から RPC として呼べる
--   public の関数を増やさないため。schema の適用セッションが終われば消える。
--
-- 初回は cron.schedule、既存時は cron.alter_job で更新 (jobid 安定化、2.4 2026-06-10)。
-- 旧実装は毎回 cron.unschedule + cron.schedule で再登録していたが、GitHub Actions の
-- schema 自動再 deploy (PR #86) で main push 毎に新規 jobid が採番される副作用が判明
-- (TODO #2 24h 観察 follow-up、1 ヶ月で jobid=1→4→...→15 と 12 回切替を観測)。
-- alter_job は jobid を維持したまま schedule/command を上書きするため、観察 SQL を
-- 固定 jobid で書ける + 再 deploy 切替窓の発火欠落 (累計 6 hour 程度) も解消。
CREATE OR REPLACE FUNCTION pg_temp.raid_upsert_http_cron(
  p_jobname    text,
  p_schedule   text,
  p_path       text,
  p_bearer     boolean,
  p_timeout_ms integer
) RETURNS void
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_jobid   bigint;
  v_command text;
  v_base    text := nullif(btrim(coalesce(current_setting('app.cron_base_url', true), '')), '');
  v_source  text := 'app.cron_base_url';
  v_headers text := '';
BEGIN
  SELECT jobid, command INTO v_jobid, v_command
    FROM cron.job
   WHERE jobname = p_jobname;

  -- 1. 公開デモ DB には置かない (本番の route を叩かせない)。
  IF coalesce(current_setting('app.public_demo', true), '') = 'true' THEN
    IF v_jobid IS NOT NULL THEN
      PERFORM cron.unschedule(v_jobid);
      RAISE NOTICE '[cron] % を外しました (公開デモ DB では HTTP ジョブを持たない)', p_jobname;
    END IF;
    RETURN;
  END IF;

  -- 2. 宛先: 指定 → 既存ジョブの宛先。
  IF v_base IS NULL AND v_command IS NOT NULL THEN
    v_base := substring(v_command from 'url := ''(https://[^/'']+)');
    v_source := '既存ジョブの宛先';
  END IF;
  v_base := rtrim(v_base, '/');

  -- 3. 決まらなければ登録しない。
  IF v_base IS NULL THEN
    RAISE NOTICE '[cron] % は登録しません — 叩く先が未設定です。schema より先に SET app.cron_base_url = ''https://<自分の本番>''; を流してください', p_jobname;
    RETURN;
  END IF;
  IF v_base !~ '^https://[A-Za-z0-9.-]+(:[0-9]+)?$' THEN
    RAISE WARNING '[cron] % は更新しません — % (%) が https://<ホスト名> の形ではありません', p_jobname, v_base, v_source;
    RETURN;
  END IF;

  IF p_bearer THEN
    v_headers := $h$
      headers := jsonb_build_object(
        'Authorization',
        'Bearer ' || (
          SELECT decrypted_secret
          FROM vault.decrypted_secrets
          WHERE name = 'cron_notify_native_schedule_bearer'
          LIMIT 1
        )
      ),$h$;
  END IF;

  v_command := format(
    $c$
    SELECT net.http_get(
      url := %L,%s
      timeout_milliseconds := %s
    );
  $c$,
    v_base || p_path,
    v_headers,
    p_timeout_ms
  );

  IF v_jobid IS NULL THEN
    PERFORM cron.schedule(p_jobname, p_schedule, v_command);
    RAISE NOTICE '[cron] % を登録しました (宛先 %)', p_jobname, v_base;
  ELSE
    PERFORM cron.alter_job(
      job_id := v_jobid,
      schedule := p_schedule,
      command := v_command
    );
  END IF;
END
$fn$;

-- 毎時 0 分 UTC = JST 毎時 0 分 (JST/UTC は分単位ずれなし)。
SELECT pg_temp.raid_upsert_http_cron(
  'notify-native-schedule-hourly',
  '0 * * * *',
  '/api/cron/notify-native-schedule',
  true,
  60000
);

-- ---- 13a-2. Hourly cron for attendance reminder (2026-08-30) -----------
-- 出欠未入力者への催促メンション。13 と同じ pg_cron + pg_net + vault の
-- 構成で、叩く route と vault secret 名だけが違う。route 側で
--   * `attendance_reminder_enabled` が 'true' か (既定 OFF)
--   * `attendance_reminder_hour` (JST) 以降か
--   * その開催日に送信済みでないか (dedup)
-- を判定するため、毎時叩いても実送信は 1 開催日につき 1 回。
--
-- 運用前提: 13 と同じ CRON_SECRET を使うので vault secret は使い回す
-- (`cron_notify_native_schedule_bearer`)。登録と宛先の決め方は 13-0。
SELECT pg_temp.raid_upsert_http_cron(
  'attendance-reminder-hourly',
  '0 * * * *',
  '/api/cron/attendance-reminder',
  true,
  60000
);

-- ---- 13b. Atomic sort_order allocator RPCs (TODO #10, 2.x) ------------
-- 2.x (2026-06-09): SELECT max(sort_order)+1 → INSERT の TOCTOU で
-- 並行 insert 同士が同じ sort_order を取り得る問題があった。実害は
-- 並び順の不安定化だが、Discord cron が並列に同カテゴリの strategy /
-- video を書く場合に踏みやすい。SQL 関数化して atomic に確定する。
--
-- 戻り値はその関数呼び出し時点で割り当てるべき次の sort_order 整数。
-- 既存行が無い場合は 0 を返す (NOT NULL DEFAULT 0 と整合)。
--
-- ⚠ **SECURITY INVOKER** (2026-09-09 に DEFINER から変更、Supabase lint
-- `authenticated_security_definer_function_executable`)。呼ぶのは admin の
-- 書き込み経路 (ユーザースコープのクライアント) で、対象表の SELECT は
-- 7 章で `TO authenticated USING (true)` なので INVOKER でも同じ値が返る。
-- DEFINER は「RLS を bypass する権限」を signed-in 全員に配ることになるので、
-- 必要が無いなら持たせない。
CREATE OR REPLACE FUNCTION public.next_category_sort_order()
RETURNS integer LANGUAGE sql SET search_path = public AS $$
  SELECT COALESCE(MAX(sort_order), -1) + 1 FROM public.categories
$$;

CREATE OR REPLACE FUNCTION public.next_category_link_sort_order(
  p_category_id uuid,
  p_kind text
)
RETURNS integer LANGUAGE sql SET search_path = public AS $$
  SELECT COALESCE(MAX(sort_order), -1) + 1
  FROM public.category_links
  WHERE category_id = p_category_id AND kind = p_kind
$$;

-- 13d 節の mutating RPC と同じく PUBLIC から明示剥奪してから付与先を絞る。
-- read-only allocator なので実害は無いが、ACL 上で意図を明示し、security advisor の
-- PUBLIC EXECUTE 指摘も消す。最終的な配り先 (authenticated と service_role。公開デモ
-- だけ anon も) は 15 章でまとめて決める。
REVOKE EXECUTE ON FUNCTION public.next_category_sort_order() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.next_category_link_sort_order(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.next_category_sort_order() TO authenticated;
GRANT EXECUTE ON FUNCTION public.next_category_link_sort_order(uuid, text)
  TO authenticated;

-- ---- 13c. sort_order allocator RPCs (TODO #83, 2.4) -------------------
-- TODO #83 (2026-06-09): `recruitment_templates` / `category_macros` の
-- INSERT パス (`recruitment-templates-client.ts` / `category-macros-client.ts`)
-- では `SELECT sort_order ORDER BY ... LIMIT 1 → +1 → INSERT` の JS 側
-- TOCTOU が残っていた。実害は表示順の不安定化のみで cron 並列書き込みは
-- 無いが、admin が複数 tab で同時に「テンプレ追加」を押す経路で衝突
-- しうるため、PR #135 と同パターンの RPC を追加して 1 round-trip 化する。
-- ⚠ 2026-09-09: DEFINER から **INVOKER** に変更 (上の 13b と同じ理由)。
--
-- スコープ外: `loot_items` / `mitigation_phases` / `mitigation_entries` /
-- `strategy_docs` は現行 portal に対応する insert UI が存在しない
-- (schema.sql にテーブル定義のみ残る legacy) ため、JS 側 sort_order
-- race の経路自体が無い。将来これらに UI が戻る際は同パターンで
-- RPC を追加する想定。

CREATE OR REPLACE FUNCTION public.next_recruitment_template_sort_order()
RETURNS integer LANGUAGE sql SET search_path = public AS $$
  SELECT COALESCE(MAX(sort_order), -1) + 1 FROM public.recruitment_templates
$$;

CREATE OR REPLACE FUNCTION public.next_category_macro_sort_order(
  p_category_id uuid
)
RETURNS integer LANGUAGE sql SET search_path = public AS $$
  SELECT COALESCE(MAX(sort_order), -1) + 1
  FROM public.category_macros
  WHERE category_id = p_category_id
$$;

REVOKE EXECUTE ON FUNCTION public.next_recruitment_template_sort_order() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.next_category_macro_sort_order(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.next_recruitment_template_sort_order()
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.next_category_macro_sort_order(uuid)
  TO authenticated;

-- ---- 13c-2. practice seconds aggregate RPC (2026-07-12 監査 B-7) -------
-- /category 一覧の「累計練習時間」バッジ用の集計。従来は
-- `fetchPracticeSecondsByCategory` が全カテゴリ横断で video 行の
-- (category_id, duration_seconds) を **全件転送**して JS 側で合計しており、
-- 動画の累積 (日次 Discord 取込) に比例して /category 表示が線形劣化して
-- いた。DB 側 GROUP BY でカテゴリ数行に縮約する。
--
-- STABLE read-only。⚠ **SECURITY INVOKER** (2026-09-09 に DEFINER から変更)。
-- 旧コメントは「anon SELECT が全開なので DEFINER でも露出は増えない」と
-- 書いていたが、その前提は 2026-08-05 監査 H-2 で SELECT を
-- `TO authenticated` に締めた時点で偽になっていた (15 章の経緯も参照)。
-- INVOKER なら呼び出し元の RLS がそのまま効くので、露出の判断が
-- 1 箇所 (7 章のポリシー) に集まる。
-- `duration_seconds > 0` は JS 実装の `sec <= 0 continue` と同じ除外。
CREATE OR REPLACE FUNCTION public.practice_seconds_by_category()
RETURNS TABLE (category_id uuid, total_seconds bigint)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT category_id, SUM(duration_seconds)::bigint AS total_seconds
    FROM public.category_links
   WHERE kind = 'video'
     AND duration_seconds IS NOT NULL
     AND duration_seconds > 0
   GROUP BY category_id
$$;

REVOKE EXECUTE ON FUNCTION public.practice_seconds_by_category() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.practice_seconds_by_category()
  TO authenticated;

-- ---- 13c-2b. 別のログと同じ pull (2026-10-07、C-3 の続き) -----------------
-- 同じ夜を 2 人がそれぞれ FFLogs に上げると、同じ pull が 2 本のレポートに入る。
-- 練習ログの画面と週のまとめは TS の `duplicatePulls`
-- (src/lib/fflogs-duplicate-pulls.ts) で 1 回だけ数えている。DB 側で数えている
-- コンテンツ一覧のスパークライン (13c-3) と出席サマリーの pull 数 (13c-4 の
-- `fflogs_report_duplicate_pulls`) も、この関数で同じ pull を数えないようにする。
--
-- 条件は TS と同じ: 同じカテゴリ・別のレポート・同じ encounter・開始と終了の差が
-- どちらも 10 秒以内 (`DUPLICATE_PULL_TOLERANCE_MS`。一致は
-- scripts/check-fflogs-duplicate-pulls.mjs が確かめる)。数える側はレポートの
-- pull 数が多い方、同数ならコードの昇順 (`COLLATE "C"` のバイト順で JS の文字列
-- 比較とそろえる)。「順位が上のレポートに重なる pull があれば数えない」なので、
-- TS の「重ねた pull とも比べる」(3 本のログで時計のずれが連なる場合) と、ふつう
-- は同じ pull を数えない。
--
-- ⚠ TS とずれ得るところ (どちらも PR のレビューで実行して確認。起きるのは稀):
-- - 順位に使う pull 数はカテゴリの全 pull で数える (TS は練習ログの画面の層
--   クラスタの中)。2 本の pull 数が層クラスタの外の戦闘で逆転すると、どちらを
--   数えるかが変わる。3 本の連なりと重なると数えない本数も 1 本ずれ得る
-- - TS は「数える側の 1 本に、同じレポートからは 1 本まで」重ねる。ここは
--   重なる相手があれば数えない。同じレポートの 2 本が開始・終了とも 10 秒以内に
--   並ぶ (数秒で終わった pull が続く) ときだけ違う
-- - カテゴリの無い pull は、カテゴリの無い pull どうしで比べる (出席サマリーは
--   カテゴリを問わず数えるため。練習ログの画面・スパークラインには出ない)。
--   encounter の無い pull は比べない
--
-- 返す `counted_report_code` は、重なった相手のうち順位がいちばん上のレポート。
-- 出席サマリーは「相手が同じ日に数えられている重複」だけを割り引くのに使う
-- (13c-4 の `fflogs_report_duplicate_pulls`)。
--
-- STABLE read-only の INVOKER (呼び出し元の RLS がそのまま効く)。13c-3 の中から
-- 呼ぶので、EXECUTE は 13c-3 と同じく 15 章で配る (本番は authenticated と
-- service_role、公開デモは service_role だけ。2026-10-08)。
-- 出席サマリーは service role から呼ぶので service_role にも付ける。
CREATE OR REPLACE FUNCTION public.fflogs_duplicate_pulls(p_from_ms bigint)
RETURNS TABLE (report_code text, fight_id integer, counted_report_code text)
LANGUAGE sql STABLE SET search_path = public AS $$
  WITH recent AS (
    -- 期間内の pull と、比べる相手として期間の始まりの 10 秒前から。カテゴリは
    -- 無いもの同士を同じ組にする (`cat`、等号の結合に使えるよう文字列にする)。
    SELECT COALESCE(f.category_id::text, '') AS cat, f.report_code, f.fight_id,
           f.encounter_id, f.start_ms, f.end_ms
      FROM public.fflogs_fights f
     WHERE f.start_ms >= p_from_ms - 10000
  ),
  -- 順位はレポートの全 pull で数える (期間の境目をまたぐレポートも全部)。
  report_rank AS (
    SELECT COALESCE(f.category_id::text, '') AS cat, f.report_code, COUNT(*)::bigint AS n
      FROM public.fflogs_fights f
      JOIN (SELECT DISTINCT r.cat, r.report_code FROM recent r) r
        ON r.report_code = f.report_code AND r.cat = COALESCE(f.category_id::text, '')
     GROUP BY 1, 2
  ),
  -- 開始時刻を許容差の幅の桶に分ける。開始の差が許容差以内なら桶は隣までしか
  -- 離れないので、隣の桶との等号の結合で引ける (範囲の条件で結合すると、同じ
  -- カテゴリ・encounter の pull どうしを総当たりにして遅かった: 4 万行の合成
  -- データで 121ms → 1,001ms。PGlite で実測)。
  cand AS (
    SELECT r.cat, r.report_code, r.fight_id, r.encounter_id,
           r.start_ms, r.end_ms, rr.n, r.start_ms / 10000 AS bucket
      FROM recent r
      JOIN report_rank rr
        ON rr.cat = r.cat AND rr.report_code = r.report_code
     WHERE r.encounter_id IS NOT NULL
  ),
  -- 期間内の pull ごとに、引く桶 (自分と両隣) を列にしておく。式のまま結合に
  -- 書くと、桶が結合のキーに入らず総当たりのままだった (EXPLAIN で確認)。
  -- 1 回しか参照しない CTE は展開されて同じ計画に戻るので MATERIALIZED にする。
  probe AS MATERIALIZED (
    SELECT f.*, f.bucket + v.d AS probe_bucket
      FROM cand f
      CROSS JOIN (VALUES (-1), (0), (1)) AS v(d)
     WHERE f.start_ms >= p_from_ms
  )
  SELECT DISTINCT ON (f.report_code, f.fight_id)
         f.report_code, f.fight_id, g.report_code AS counted_report_code
    FROM probe f
    JOIN cand g
      ON g.cat = f.cat
     AND g.encounter_id = f.encounter_id
     AND g.bucket = f.probe_bucket
   WHERE g.report_code <> f.report_code
     AND abs(g.start_ms - f.start_ms) <= 10000
     AND abs(g.end_ms - f.end_ms) <= 10000
     AND (
       g.n > f.n
       OR (g.n = f.n AND g.report_code COLLATE "C" < f.report_code COLLATE "C")
     )
   ORDER BY f.report_code, f.fight_id, g.n DESC, g.report_code COLLATE "C"
$$;

REVOKE EXECUTE ON FUNCTION public.fflogs_duplicate_pulls(bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fflogs_duplicate_pulls(bigint) TO service_role;

-- ---- 13c-3. per-day progress aggregate RPC (UI-2、2026-09-08) ---------
-- /category 一覧のカードに「日別の到達度スパークライン」を出すための集計
-- (調査ノート第 4 回 8-3 UI-2「今どこまで来たか がタブを開かずカードで
-- 分かる」)。
--
-- ## なぜ DB 側でやるか
--
-- 零式の到達度の計算 (`progressValue` / `progressTimeline`) は「突破済みの層数 +
-- いまの層の削り」なので **ティア全体の層数**が要る。層数は全期間の
-- encounter を見ないと決まらないのに、カードに出したいのは直近数週間だけ。
-- JS 側で出そうとすると全 pull を /category に転送することになる
-- (13c-2 と同じ問題)。ここで「日 × カテゴリ」の数十行に縮約する。
--
-- ## 区間の決め方
--
-- 1. カテゴリの distinct encounter_id が 2 つ以上 → **層モデル**。
--    区間 index は encounter_id の dense_rank、区間数はその総数。
--    ⚠ 同じレポートに混ざった別コンテンツ (エキスパート等) を除くため、
--      **pull 数が最大の encounter から ±7 の範囲**だけをティアとみなす。
--      TS 側 `buildFloorMap` の「幅 8 の窓で pull 数最大のクラスタ」の
--      近似で、FFLogs のティア encounter が連番であることに依存している。
--      厳密な判定は従来どおり練習ログ画面が行う (カードは要約)。
-- 2. encounter が 1 つだけ (絶 / 討滅) → **フェーズモデル**。
--    区間 index は last_phase (幕間で終わった pull は 0.5 を足して、手前の
--    フェーズと次のフェーズの間に並べる)。segment_count は NULL を返し、呼び出し側は
--    「100 − 戦闘全体の残り」を到達度にする (`progressValue` と同じ分岐)。
--    2026-12-29: 前はフェーズの数を返し、いまのフェーズの中の削りとして
--    fight_percentage を足していた。fight_percentage は戦闘全体の残りなので、
--    到達度が大きく出ていた (P5 の全体の残 27.3% が 95%。正しくは 73%)。
--
-- 残 HP% は **その日の最深区間の中**で最小を採る。層を跨いで最小を採ると
-- 消化で下層を倒した日が必ず「残 0%」になる (2026-08-28 実機報告と同じ罠)。
--
-- STABLE read-only。2026-09-09 (#384) に DEFINER から INVOKER へ変えたので、
-- 呼び出し元の RLS がそのまま効く (fflogs_fights の SELECT は authenticated。
-- 公開デモのみ anon も)。EXECUTE の付与は 15 章 (監査 Info-1 でコメントを更新)。
--
-- 検証 (2026-09-08): ローカルの Postgres 16 に本関数だけを載せ、合成データで
-- 実行して TS 側と突き合わせた。
--   - 別コンテンツの混入 (錨から離れた encounter) が集計から外れること
--   - 残 HP% がその日の最深区間の中の最小になること (消化で下層を倒した日が
--     「残 0%」にならない)
--   - 最終 encounter の討伐だけが has_clear になること
--   - session_date が NULL の行が start_ms の JST 暦日にまとまること
--   - p_days が 1..365 に clamp されること (NULL は既定 56)
--   - **未挑戦の層があるティアで segment_count が幅と一致すること**
--     — 最初の実装は出現した encounter の個数で数えていて、1 層と 4 層しか
--     回していない期間に 2 区間となり、同じ 4 層の到達度がカードと練習ログ
--     画面で食い違っていた (encounter 100 / 103 / 104 のデータで TS の
--     `buildFloorMap` が 5、SQL が 3 を返していた)。
--
-- 2026-11-08: 練習ログの手動の記録 (6b-13) も日ごとに足す (ユーザーの選択
-- 「画面・週のまとめ・一覧」。足さないとカードとタブで pull 数が食い違う)。
-- 区間ごとの pull 数・討伐・最良の残 HP% を pull と同じ列に載せ、pull 数は
-- 行数ではなく n の和で数える。PGlite で TS の `summarize` と突き合わせた。
CREATE OR REPLACE FUNCTION public.category_progress_by_day(p_days integer DEFAULT 56)
RETURNS TABLE (
  category_id      uuid,
  day              text,
  pulls            integer,
  segment          integer,
  segment_count    integer,
  best_percentage  numeric,
  has_clear        boolean
)
LANGUAGE sql STABLE SET search_path = public AS $$
  WITH bounds AS (
    SELECT (EXTRACT(EPOCH FROM now()) * 1000)::bigint
             - (LEAST(GREATEST(COALESCE(p_days, 56), 1), 365)::bigint * 86400000)
           AS from_ms
  ),
  -- 2026-10-07 C-3: 別のログと同じ pull (13c-2b)。直近ぶんの集計から除く
  -- (pull 数・到達区間・残 HP% を練習ログの画面と同じく 1 回だけ数える。
  -- 数える pull が無い日は行ごと出ない = 画面の到達度の推移と同じ)。
  dups AS (
    SELECT d.report_code, d.fight_id
      FROM bounds b
      CROSS JOIN LATERAL public.fflogs_duplicate_pulls(b.from_ms) d
  ),
  -- カテゴリごとの encounter 別 pull 数 (全期間)。区間数の母数になる。
  enc AS (
    SELECT f.category_id, f.encounter_id, COUNT(*)::bigint AS pulls
      FROM public.fflogs_fights f
     WHERE f.category_id IS NOT NULL AND f.encounter_id IS NOT NULL
     GROUP BY f.category_id, f.encounter_id
  ),
  -- pull 数が最大の encounter (= ティアの錨)。
  anchor AS (
    SELECT DISTINCT ON (e.category_id) e.category_id, e.encounter_id
      FROM enc e
     ORDER BY e.category_id, e.pulls DESC, e.encounter_id
  ),
  -- 錨から ±7 に収まる encounter だけをティアとみなす (docstring 参照)。
  cluster AS (
    SELECT e.category_id, e.encounter_id
      FROM enc e
      JOIN anchor a ON a.category_id = e.category_id
     WHERE e.encounter_id BETWEEN a.encounter_id - 7 AND a.encounter_id + 7
  ),
  -- ⚠ 区間数は **encounter ID の幅** (max − min + 1) で数える。出現した
  -- encounter の個数ではない。TS 側 `buildFloorMap` が同じ式で、
  -- 「1 層と 4 層しか回していない期間」でも 4 区間のティアとして扱う
  -- ため — 個数で数えると同じティアが 2 区間になり、4 層の到達度が
  -- カードと練習ログ画面で食い違う。
  cluster_meta AS (
    SELECT c.category_id,
           MIN(c.encounter_id)::integer AS min_encounter_id,
           MAX(c.encounter_id)::integer AS final_encounter_id,
           (MAX(c.encounter_id) - MIN(c.encounter_id) + 1)::integer AS floor_count
      FROM cluster c
     GROUP BY c.category_id
  ),
  tier AS (
    SELECT c.category_id,
           c.encounter_id,
           (c.encounter_id - cm.min_encounter_id + 1)::integer AS segment_index
      FROM cluster c
      JOIN cluster_meta cm ON cm.category_id = c.category_id
  ),
  tier_meta AS (
    SELECT cm.category_id, cm.floor_count, cm.final_encounter_id
      FROM cluster_meta cm
  ),
  -- 2026-11-08: 手動の記録 (6b-13) の区間 (全期間)。1 区間 = 1 行で、pull 数は
  -- pulls に持つ。形の壊れた要素 (数でない値) は読まない (書き込みは Server Action が
  -- 検める。ここで cast に落ちるとスパークラインごと出なくなるため)。
  --
  -- 2026-12-08 監査 RA-3: integer への cast は **範囲と整数を確かめてから** だけ行う。
  -- 以前は `(s->>'encounter')::numeric::integer` を素で cast していたので、admin が
  -- Server Action を直接呼んで `encounter: 1e20` を保存すると (表の CHECK は配列と
  -- 件数しか見ない)、この関数ごと "integer out of range" で落ち、全コンテンツの
  -- スパークラインが消えた (公開デモでは失敗の結果が共有キャッシュに載る)。
  --   - encounter / phase: 1〜2147483647 の整数だけ読む。外れたら NULL
  --     (「不明」の区間として pull 数だけ入る。TS の `parseManualSegments` と同じ)
  --   - pulls: 1〜2147483647 の整数でない要素は読まない
  --   - kills: 「討伐があったか」にしか使わないので integer にしない (numeric のまま)
  -- 数でない値の cast も CASE の中だけで行う (WHERE の条件の評価順に頼らない)。
  manual_raw AS (
    SELECT m.category_id,
           m.session_date AS day,
           CASE WHEN jsonb_typeof(s->'encounter') = 'number'
                THEN (s->>'encounter')::numeric END AS encounter_n,
           CASE WHEN jsonb_typeof(s->'phase') = 'number'
                THEN (s->>'phase')::numeric END AS phase_n,
           CASE WHEN jsonb_typeof(s->'pulls') = 'number'
                THEN (s->>'pulls')::numeric END AS pulls_n,
           CASE WHEN jsonb_typeof(s->'kills') = 'number'
                THEN (s->>'kills')::numeric ELSE 0 END AS kills,
           CASE WHEN jsonb_typeof(s->'best') = 'number'
                THEN (s->>'best')::numeric END AS best
      FROM public.practice_log_manual_days m
      CROSS JOIN LATERAL jsonb_array_elements(m.segments) s
     WHERE jsonb_typeof(s) = 'object'
  ),
  manual_seg AS (
    SELECT mr.category_id,
           mr.day,
           CASE WHEN mr.encounter_n BETWEEN 1 AND 2147483647
                 AND mr.encounter_n = trunc(mr.encounter_n)
                THEN mr.encounter_n::integer END AS encounter_id,
           CASE WHEN mr.phase_n BETWEEN 1 AND 2147483647
                 AND mr.phase_n = trunc(mr.phase_n)
                THEN mr.phase_n::integer END AS phase,
           CASE WHEN mr.pulls_n BETWEEN 1 AND 2147483647
                 AND mr.pulls_n = trunc(mr.pulls_n)
                THEN mr.pulls_n::integer END AS pulls,
           mr.kills,
           mr.best
      FROM manual_raw mr
     WHERE mr.pulls_n BETWEEN 1 AND 2147483647
       AND mr.pulls_n = trunc(mr.pulls_n)
  ),
  -- 2026-12-29: 絶のフェーズが戦闘全体の残りのどこに当たるか。手動の記録の残% は
  -- **そのフェーズのボスの残り HP** なので、pull (戦闘全体の残り) と比べる前に直す。
  -- 両方の値がある pull から直線を当てる。TS の `phaseScale` / `wholeRemaining`
  -- (`src/lib/fflogs-progress.ts`) と同じ計算。片方だけ変えないこと。
  -- 後のフェーズで終わった pull より残りが少ないものは入れない (幕間の印がまだ取れて
  -- いない pull は、絶竜詩の P4 と P5 の間でも番号が 1 で入っている。理由は TS の説明)。
  phase_max AS (
    SELECT f.category_id,
           f.last_phase + CASE WHEN f.last_phase_intermission THEN 0.5 ELSE 0 END AS phase,
           MAX(f.fight_percentage)::float8 AS whole_max
      FROM public.fflogs_fights f
     WHERE f.category_id IS NOT NULL
       AND f.last_phase IS NOT NULL
       AND f.fight_percentage IS NOT NULL
       AND NOT f.kill
     GROUP BY 1, 2
  ),
  phase_scale AS (
    SELECT f.category_id,
           f.last_phase + CASE WHEN f.last_phase_intermission THEN 0.5 ELSE 0 END AS phase,
           regr_slope(f.fight_percentage::float8, f.boss_percentage::float8) AS slope,
           regr_intercept(f.fight_percentage::float8, f.boss_percentage::float8) AS intercept,
           MAX(f.fight_percentage)::float8 AS whole_max,
           MIN(f.fight_percentage)::float8 AS whole_min
      FROM public.fflogs_fights f
     WHERE f.category_id IS NOT NULL
       AND f.last_phase IS NOT NULL
       AND f.fight_percentage IS NOT NULL
       AND NOT f.kill
       AND NOT EXISTS (
             SELECT 1 FROM phase_max pm
              WHERE pm.category_id = f.category_id
                AND pm.phase > f.last_phase + CASE WHEN f.last_phase_intermission THEN 0.5 ELSE 0 END
                AND f.fight_percentage::float8 < pm.whole_max - 0.05
           )
     GROUP BY 1, 2
  ),
  -- 手動の記録の区間に、戦闘全体の残り (whole) を付ける。残% が無ければ、その
  -- フェーズに着いたところ (ボス 100%)。直線を当てられないフェーズは、そこで
  -- 終わった pull のいちばん手前、1 本も無いフェーズは、前のフェーズのいちばん奥。
  manual_whole AS (
    SELECT ms.*,
           COALESCE(
             ps.intercept + ps.slope * COALESCE(ms.best, 100)::float8,
             ps.whole_max,
             (SELECT MIN(pb.whole_min)
                FROM phase_scale pb
               WHERE pb.category_id = ms.category_id AND pb.phase < ms.phase)
           ) AS whole
      FROM manual_seg ms
      LEFT JOIN phase_scale ps
             ON ps.category_id = ms.category_id AND ps.phase = ms.phase
  ),
  -- フェーズで進むコンテンツ。フェーズの分からない手動の区間の残% は、どのフェーズの
  -- ボスか決まらないので使わない (画面と同じ。戦闘全体の残りとして読むと大きく出る)。
  phased AS (
    SELECT ps.category_id FROM phase_scale ps WHERE ps.phase >= 1
    UNION
    SELECT ms.category_id FROM manual_seg ms WHERE ms.phase IS NOT NULL
  ),
  -- 直近ぶんの pull に、区間 index と区間数を付ける。
  -- 2026-11-08: 手動の記録の区間も同じ形で足す (下の UNION ALL)。pull 1 本 = 1 行
  -- ではなくなったので、pull 数は n で数える。
  recent AS (
    SELECT f.category_id,
           COALESCE(
             f.session_date,
             to_char(
               to_timestamp(f.start_ms / 1000.0) AT TIME ZONE 'Asia/Tokyo',
               'YYYY-MM-DD'
             )
           ) AS day,
           1 AS n,
           f.kill,
           f.fight_percentage,
           f.encounter_id,
           CASE
             WHEN COALESCE(tm.floor_count, 0) > 1 THEN t.segment_index
             ELSE f.last_phase + CASE WHEN f.last_phase_intermission THEN 0.5 ELSE 0 END
           END AS segment_index,
           CASE WHEN COALESCE(tm.floor_count, 0) > 1 THEN tm.floor_count END AS segment_count,
           tm.final_encounter_id
      FROM public.fflogs_fights f
      CROSS JOIN bounds b
      LEFT JOIN tier_meta  tm ON tm.category_id = f.category_id
      LEFT JOIN tier t
             ON t.category_id = f.category_id
            AND t.encounter_id = f.encounter_id
      LEFT JOIN dups dp
             ON dp.report_code = f.report_code
            AND dp.fight_id = f.fight_id
     WHERE f.category_id IS NOT NULL
       AND f.start_ms >= b.from_ms
       -- 層モデルのカテゴリでは、ティア外 (別コンテンツの混入) を集計から
       -- 除く。TS 側 `filterToFloorCluster` と同じ扱い。
       AND (COALESCE(tm.floor_count, 0) <= 1 OR t.encounter_id IS NOT NULL)
       -- 別のログと同じ pull は数えない (上の dups)。
       AND dp.report_code IS NULL
    UNION ALL
    -- 2026-11-08: 手動の記録の区間。討伐があれば残 0% (kill)、無ければ区間の最良の
    -- 残り。層が分からない区間 (encounter NULL) やティア外の区間も pull 数には
    -- 入れる (練習ログの画面の `summarize` と同じ。区間 index は NULL)。
    -- 2026-12-29: 絶のフェーズの区間は、戦闘全体の残りに直した値 (manual_whole)。
    SELECT ms.category_id,
           ms.day,
           ms.pulls AS n,
           ms.kills > 0 AS kill,
           CASE
             WHEN COALESCE(tm.floor_count, 0) > 1 OR ph.category_id IS NULL THEN ms.best
             WHEN ms.whole IS NOT NULL THEN LEAST(100, GREATEST(0, ms.whole))::numeric
           END AS fight_percentage,
           ms.encounter_id,
           CASE
             WHEN COALESCE(tm.floor_count, 0) > 1 THEN t.segment_index
             ELSE ms.phase
           END AS segment_index,
           CASE WHEN COALESCE(tm.floor_count, 0) > 1 THEN tm.floor_count END AS segment_count,
           tm.final_encounter_id
      FROM manual_whole ms
      CROSS JOIN bounds b
      LEFT JOIN tier_meta  tm ON tm.category_id = ms.category_id
      LEFT JOIN phased     ph ON ph.category_id = ms.category_id
      LEFT JOIN tier t
             ON t.category_id = ms.category_id
            AND t.encounter_id = ms.encounter_id
     WHERE ms.day >= to_char(
             to_timestamp(b.from_ms / 1000.0) AT TIME ZONE 'Asia/Tokyo',
             'YYYY-MM-DD'
           )
  ),
  per_day AS (
    SELECT r.category_id,
           r.day,
           -- 2026-11-08: 手動の記録の行は 1 行で複数 pull なので、行数ではなく n の和。
           -- 2026-12-08 監査 RA-3: 和が integer を越えても落とさない (上限で止める)。
           LEAST(SUM(r.n), 2147483647)::integer AS pulls,
           MAX(r.segment_index) AS segment,
           MAX(r.segment_count)::integer AS segment_count,
           -- クリア = 最終区間の討伐。層モデルでは最終 encounter の kill、
           -- 単一 encounter では素の kill (TS の `isClearFight` と同じ)。
           BOOL_OR(
             r.kill AND (
               r.final_encounter_id IS NULL
               OR r.encounter_id = r.final_encounter_id
             )
           ) AS has_clear
      FROM recent r
     GROUP BY r.category_id, r.day
  )
  SELECT d.category_id,
         d.day,
         d.pulls,
         FLOOR(d.segment)::integer AS segment,
         d.segment_count,
         -- 残り (戦闘全体) はその日の最深区間の中でだけ最小を採る (docstring)。
         (SELECT MIN(CASE WHEN r2.kill THEN 0 ELSE r2.fight_percentage END)
            FROM recent r2
           WHERE r2.category_id = d.category_id
             AND r2.day = d.day
             AND (d.segment IS NULL OR r2.segment_index = d.segment)
         ) AS best_percentage,
         d.has_clear
    FROM per_day d
   ORDER BY d.category_id, d.day
$$;

REVOKE EXECUTE ON FUNCTION public.category_progress_by_day(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.category_progress_by_day(integer)
  TO authenticated;

-- ---- 13c-4. fflogs_report_days (出席サマリーの日付突合、2026-09-09) -------
-- W-19 の出席サマリーは「report_code -> JST 暦日」と「暦日ごとの pull 数」の
-- 2 つだけが欲しいのに、`fflogs_fights` の生行を期間で読んでいた。
--
-- ⚠ **PostgREST は既定で 1000 行が上限** (6b-4 の PAGE_SIZE コメントに実測が
-- ある)。90 日ぶんは週 3 日 × 40 pull で約 1,540 行に達するので、
-- **上限で黙って切れて出席の突合が静かに間違う**状態だった (`order` も
-- 付いていなかったのでどの 1000 行が返るかも不定)。#328 で直した
-- 「明細が 1000 件で頭打ち」と同じクラスの穴が別経路に残っていたもの。
--
-- レポート単位に畳めば返るのは 90 日で数十行なので、上限に当たらない。
--
-- ⚠ **SECURITY DEFINER にしない。** 呼ぶのは service role だけで、RLS を
-- bypass する必要が無い。DEFINER にすると 15 章で塞いだ「anon から
-- DEFINER 関数経由で RLS を迂回する」経路をまた作ることになる。
--
-- ⚠ **JST 暦日はここで計算しない。** 日付の正規化は `lib/jst-date.ts` に
-- 集約する方針なので、返すのはレポート内の最小 start_ms (epoch ミリ秒) で、
-- 暦日への変換は TS 側の `jstYmdString` が行う。
CREATE OR REPLACE FUNCTION public.fflogs_report_days(p_from_ms bigint)
RETURNS TABLE (report_code text, first_start_ms bigint, pulls integer)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT f.report_code,
         min(f.start_ms)::bigint AS first_start_ms,
         count(*)::integer       AS pulls
    FROM public.fflogs_fights f
   WHERE f.start_ms >= p_from_ms
     AND f.report_code IS NOT NULL
   GROUP BY f.report_code
$$;

-- 2026-10-07 セキュリティ精査: anon も名指しで外す。`FROM PUBLIC` だけでは、
-- Supabase の既定で anon に付いている EXECUTE が残っていた (INVOKER で
-- anon は fflogs_fights を読めないので 0 行しか返らないが、15 章の
-- 「anon の EXECUTE は公開デモだけ」の方針と揃える)。
-- 2026-10-08: アプリは service role (出席サマリー) からしか呼ばないので、
-- authenticated からも外す。公開デモでは部外者でも Supabase Auth に直接ログイン
-- すれば authenticated になれ、全行が読める表で集計を回数の制限なく回せた。
REVOKE EXECUTE ON FUNCTION public.fflogs_report_days(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fflogs_report_days(bigint) TO service_role;

-- 2026-10-07 C-3: レポートごとの「別のログと同じ pull」の数を、重なった相手の
-- レポート (`counted_report_code`) ごとに返す (13c-2b)。出席サマリーが、日の
-- pull 数とメンバーの pull 数を数える分だけに割り戻すのに使う
-- (`src/lib/schedule/attendance-counted-pulls.ts`。相手が同じ日に数えられている
-- 重複だけを割り引く)。重複の無いレポートは行が無い。返る行は重複のあるレポート
-- の組の数だけなので 1000 行の上限に当たらない。
--
-- ⚠ fflogs_report_days の戻り値に列を足さず、別の関数にした: 戻り値の型を
-- 変えるには DROP FUNCTION が要り、この schema を毎回流し直す運用では避けたい。
-- また、この関数が無い (schema 未適用の) 間も出席サマリーを出せるよう、呼ぶ側は
-- 失敗を「重複なし」として扱う。
CREATE OR REPLACE FUNCTION public.fflogs_report_duplicate_pulls(p_from_ms bigint)
RETURNS TABLE (report_code text, counted_report_code text, duplicate_pulls integer)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT d.report_code, d.counted_report_code, count(*)::integer AS duplicate_pulls
    FROM public.fflogs_duplicate_pulls(p_from_ms) d
   GROUP BY d.report_code, d.counted_report_code
$$;

-- 2026-10-08: アプリは service role からしか呼ばないので service_role だけに付ける
-- (fflogs_report_days と同じ理由)。
REVOKE EXECUTE ON FUNCTION public.fflogs_report_duplicate_pulls(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fflogs_report_duplicate_pulls(bigint) TO service_role;

-- ---- 13c-5. practice_log_days (ログが欠けている日の判定、2026-11-08) -------
-- 練習ログの「ログが欠けている日」は、スケジュールの開催日のうち **どの
-- コンテンツにも** ログも手動の記録も無い日 (ユーザーの選択。スケジュールは
-- コンテンツに紐づいていないため。判定は `src/lib/practice-log-manual.ts` の
-- `missingPracticeDays`)。そのために「ログのある日」をコンテンツごとに返す。
--
-- 日は練習ログの画面の `fightDate` と同じ: session_date (6b-12 で YYYY-MM-DD に
-- そろえてある) が無ければ開始の JST 暦日。カテゴリの無いログは category_id
-- NULL の行で返す (その日も「ログがある」に数える)。
--
-- 返すのは「コンテンツ × 日」なので 1 年でも数百行 (PostgREST の 1000 行の上限
-- に当たらないよう、呼び出し側は 1 年以内に抑える)。新しい日から返す。
--
-- STABLE read-only の INVOKER (呼び出し元の RLS がそのまま効く)。EXECUTE は
-- 15 章で配る (重い集計と同じ: 本番は authenticated と service_role、公開デモは
-- service_role だけ。デモは画面がサーバーの service role で読んで共有キャッシュに
-- 置く。`src/lib/server/practice-log-missing-days.ts`)。
CREATE OR REPLACE FUNCTION public.practice_log_days(p_from text)
RETURNS TABLE (category_id uuid, day text, pulls integer)
LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT d.category_id, d.day, count(*)::integer AS pulls
    FROM (
      SELECT f.category_id,
             COALESCE(
               f.session_date,
               to_char(
                 to_timestamp(f.start_ms / 1000.0) AT TIME ZONE 'Asia/Tokyo',
                 'YYYY-MM-DD'
               )
             ) AS day
        FROM public.fflogs_fights f
    ) d
   WHERE d.day >= p_from
   GROUP BY d.category_id, d.day
   ORDER BY d.day DESC, d.category_id
$$;

-- ---- 13d. native placeholder raid time retro-update RPC (TODO #85) ----
-- 2.6 (2026-06-10): TODO #81 follow-up。`ensureNativeMonthlyPlaceholders()`
-- が auto-insert する placeholder 行は raw_date (`YYYY/MM/DD(曜) HH:MM~HH:MM`)
-- に生成時の default 時刻を焼き込む設計のため、admin が設定 dialog で
-- default 時刻を変更しても既存 placeholder は旧 default のまま残る非対称が
-- あった。本 RPC で `setNativeScheduleDefaultRaidTimeAction` の延長として
-- JST 今日 0:00 以降の未来日付 placeholder を新 default で再構成する。
--
-- 設計判断 (ユーザー確認済):
--  - 対象範囲: parsed_date >= JST 今日 0:00 のみ (過去 placeholder は履歴として温存)
--  - placeholder 判定: created_by_id IS NULL AND start_time IS NULL AND end_time IS NULL
--    (admin が CandidateDateDialog から手動追加した行は created_by_id 明示 INSERT なので除外)
--  - 衝突処理: raw_date UPDATE が UNIQUE 違反 (23505) になった場合 (= admin が
--    新 default と同 raw_date を手動追加済) は placeholder 行を DELETE して
--    手動行を温存。admin の意図 (手動追加) を尊重して上書きしない
--  - memo 同期: schedule_session_memos.raw_date は FK 制約なしの loose join
--    (raw_date は string match で参照される) のため、UPDATE 分岐で同期 UPDATE
--    する。DELETE 分岐では memo を temper せず、衝突先の手動行に紐付くまま温存
--  - SECURITY DEFINER + search_path 固定 + GRANT は authenticated のみ
--    (anon は除外)。⚠ admin 限定は GRANT ではなく関数本体の is_admin claim
--    検査で担保する (2.9 follow-up, 2026-06-13)。authenticated GRANT だけでは
--    非 admin のログイン済みメンバーも実行できてしまい、app 層 assertAdminResult
--    を迂回した REST 直叩きが通る穴になっていたため、本体冒頭にゲートを追加。
--    ⚠ 2.9 follow-up (2026-06-12): Postgres は関数作成時にデフォルトで
--    PUBLIC へ EXECUTE を付与するため、GRANT 文だけでは anon を除外
--    できておらず、anon key だけで PostgREST RPC (/rest/v1/rpc/...) から
--    実行可能な状態だった (Supabase security advisor の実 ACL 検査で検出)。
--    下の明示 REVOKE で意図どおりに修正
--
-- per-row LOOP + EXCEPTION で衝突を捕まえる: CTE 一括 UPDATE は最初の衝突で
-- 全 ROLLBACK されるため、衝突した行だけ DELETE に分岐する PL/pgSQL LOOP を
-- 採用 (UPDATE 試行 → unique_violation catch → DELETE)。

CREATE OR REPLACE FUNCTION public.update_native_placeholder_raid_times(
  p_start_time text,
  p_end_time   text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $func$
DECLARE
  v_today_jst_start timestamptz;
  v_row             record;
  v_date_prefix     text;
  v_new_raw_date    text;
  v_updated         integer := 0;
  v_deleted         integer := 0;
  v_memo_updated    integer := 0;
  v_memo_delta      integer;
BEGIN
  -- ⚠ admin ゲート (2.9 follow-up, 2026-06-13): この関数は SECURITY DEFINER で
  -- RLS をバイパスするため、`GRANT TO authenticated` だけだと「ログイン済みなら
  -- 誰でも実行可能」になり、非 admin の guild メンバーが自身の JWT で PostgREST
  -- RPC (/rest/v1/rpc/...) を直叩きすると、app 層の assertAdminResult
  -- (categories-actions.ts) を迂回して未来 placeholder の raw_date 書き換え /
  -- 衝突行 DELETE / memo 追従書き換えができてしまう (表示改竄ベクタ)。RLS と同じ
  -- is_admin claim を関数本体でも検査し、authenticated かつ非 admin の呼び出しを
  -- 拒否する。service_role / SQL Editor 等 JWT を持たない経路は role claim が
  -- 'authenticated' にならないため従来どおり実行可 (運用 / メンテナンス用)。
  IF coalesce(auth.jwt() ->> 'role', '') = 'authenticated'
     AND NOT public.is_portal_admin() THEN
    RAISE EXCEPTION 'update_native_placeholder_raid_times: admin only'
      USING ERRCODE = '42501';
  END IF;

  -- 入力 validate (HH:MM regex、start != end)。サーバー側 server action でも
  -- 同等 validate するが二重化して RPC 単体実行 (Supabase SQL Editor 等) でも
  -- 不正値を弾けるようにする。
  IF p_start_time !~ '^([01]?[0-9]|2[0-3]):[0-5][0-9]$' THEN
    RAISE EXCEPTION 'invalid p_start_time: %', p_start_time USING ERRCODE = '22023';
  END IF;
  IF p_end_time !~ '^([01]?[0-9]|2[0-3]):[0-5][0-9]$' THEN
    RAISE EXCEPTION 'invalid p_end_time: %', p_end_time USING ERRCODE = '22023';
  END IF;
  IF p_start_time = p_end_time THEN
    RAISE EXCEPTION 'start equals end' USING ERRCODE = '22023';
  END IF;

  -- JST 今日 0:00 (timestamptz)。`AT TIME ZONE 'Asia/Tokyo'` で round-trip
  -- することで「JST のカレンダー上の今日 0:00」を正確に timestamptz 化する
  -- (DST 無しなので `now() - interval '9 hours'` でも数値上は同じだが、
  -- 意図が読み取りづらいので明示的なタイムゾーン演算を採用)。
  v_today_jst_start :=
    ((now() AT TIME ZONE 'Asia/Tokyo')::date)::timestamp
      AT TIME ZONE 'Asia/Tokyo';

  FOR v_row IN
    SELECT id, raw_date
      FROM public.native_schedule_sessions
     WHERE created_by_id IS NULL
       AND start_time    IS NULL
       AND end_time      IS NULL
       AND parsed_date  >= v_today_jst_start
     ORDER BY parsed_date
  LOOP
    -- 日付 prefix `YYYY/MM/DD(曜)` を抽出。time edit popover 等で override
    -- された行は raw_date format が崩れている可能性があるが、placeholder
    -- 判定 (start_time/end_time IS NULL) でほぼ弾かれるので safety net 程度。
    v_date_prefix := substring(
      v_row.raw_date FROM '^(\d{4}/\d{2}/\d{2}\([日月火水木金土]\))'
    );
    IF v_date_prefix IS NULL THEN
      CONTINUE;
    END IF;

    v_new_raw_date := v_date_prefix || ' ' || p_start_time || '~' || p_end_time;

    -- 既に新 default と同じ raw_date になっている場合 (例: 同じ default で
    -- 連打された) は noop で次へ。
    IF v_new_raw_date = v_row.raw_date THEN
      CONTINUE;
    END IF;

    BEGIN
      UPDATE public.native_schedule_sessions
         SET raw_date = v_new_raw_date
       WHERE id = v_row.id;
      v_updated := v_updated + 1;

      -- UPDATE 成功時のみ memo 同期。loose join (FK なし) なので明示的に
      -- raw_date を追従させないと orphan 化する。複数 memo が同 raw_date
      -- を持つ可能性も考慮して UPDATE ... RETURNING COUNT(*) で件数集計。
      WITH memo_upd AS (
        UPDATE public.schedule_session_memos
           SET raw_date = v_new_raw_date
         WHERE raw_date = v_row.raw_date
        RETURNING 1
      )
      SELECT COUNT(*) INTO v_memo_delta FROM memo_upd;
      v_memo_updated := v_memo_updated + v_memo_delta;

    EXCEPTION WHEN unique_violation THEN
      -- 衝突 (admin が新 default と同 raw_date を手動追加済の場合)。
      -- placeholder 側を DELETE して手動行を温存 (user intent 尊重)。
      -- memo は手動行に紐付くため touch しない。
      DELETE FROM public.native_schedule_sessions WHERE id = v_row.id;
      v_deleted := v_deleted + 1;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'updated_count',      v_updated,
    'deleted_count',      v_deleted,
    'memo_updated_count', v_memo_updated
  );
END;
$func$;

-- 2.9 follow-up (2026-06-12): デフォルト PUBLIC EXECUTE を明示剥奪してから
-- authenticated にだけ再付与する (REVOKE が無いと anon が default grant 経由で
-- 実行できてしまう — 未認証で未来 placeholder の時刻書き換え / 衝突 DELETE /
-- memo 追従書き換えが可能だった)。anon は PUBLIC 経由の継承のみだが、意図の
-- 明文化として両方から剥奪する。
REVOKE EXECUTE ON FUNCTION
  public.update_native_placeholder_raid_times(text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION
  public.update_native_placeholder_raid_times(text, text)
  TO authenticated;

-- ---- 13e. Warmup ping cron (2.9 follow-up, 2026-06-11) ------------------
-- ポータル全ページの Node runtime 化 (PR #181) 後、デプロイ後/アイドル後の
-- 初回アクセスに Node 関数の cold start ≒ 3.4s が残ることを実測で確認
-- (demo 実測: cold TTFB 3.84s / warm TTFB 0.40〜0.45s)。Fluid Compute の
-- インスタンスはアイドルで回収されるため、5 分毎に ping して常時 warm に保つ。
--
-- 設計判断:
--   * ping 先は `/login` — 公開パス (proxy の PUBLIC_PATHS) なので認証不要で
--     Node page 関数を実際に起動できる。`/` は未認証だと proxy (middleware) が
--     302 を返すだけで page 関数が起きないため warmup にならない。/login は
--     force-dynamic + DB アクセスなしの最軽量ページ
--   * Vercel Hobby の vercel.json cron は daily 限定 (§13 と同じ制約) なので
--     pg_cron + pg_net で組む。認証ヘッダー不要なので vault も不要
--   * 過去に撤廃した warmup (/api/health、58432aa) は全ページ Edge runtime
--     時代のもの — Node 関数を温めてもユーザーが踏むのは Edge だったため無意味
--     だった。現在はページ自体が Node なので温め先 = ユーザーが踏む関数
--   * 公開デモ DB には登録しない (2026-10-01 監査 C-3)。以前は demo 側の
--     pg_cron も本番 URL を ping しており、同じ分に 2 回届くだけで温まる間隔は
--     変わらなかった。登録と宛先の決め方は 13-0
--   * デプロイ直後の最初の 1 アクセス (ping 間隔の隙間) には効かない — そこは
--     デプロイ完了 (deployment_status success) をトリガーに数回 ping する
--     GitHub Actions (.github/workflows/warmup-after-deploy.yml, 2026-07-22)
--     が埋める。Cache Components (PPR) の静的シェル化は白画面そのものの
--     構造的対策として引き続き別途調査
SELECT pg_temp.raid_upsert_http_cron(
  'warmup-portal-function',
  '*/5 * * * *',
  '/login',
  false,
  30000
);

-- ---- 14. Migration: 旧 plaintext FFLogs token / OAuth state を一掃 -----
-- 2.x (2026-06-09): `fflogs-oauth.ts` の app_settings 平文 fallback と
-- `app_settings` 経由の OAuth state 保管を撤去した。anon SELECT が全テーブル
-- 全開のため、`SECRET_ENCRYPTION_KEY` 未設定 fork で書かれた過去の plaintext
-- token が browser から見える状態だったので一括削除する。idempotent。
--
-- 該当 key:
--   - fflogs_oauth_access_token   ← 旧 plaintext fallback
--   - fflogs_oauth_refresh_token  ← 旧 plaintext fallback
--   - fflogs_session_cookie       ← 旧 plaintext fallback
--   - fflogs_oauth_state_pending  ← cookie 化により app_settings には書かれない
DELETE FROM public.app_settings
  WHERE key IN (
    'fflogs_oauth_access_token',
    'fflogs_oauth_refresh_token',
    'fflogs_session_cookie',
    'fflogs_oauth_state_pending'
  );

-- ---- 15. RPC の anon EXECUTE を公開デモだけに限定する -------------------
-- 2026-09-09 監査: 13c 章の集計 RPC が `SECURITY DEFINER` かつ anon に
-- EXECUTE 付与されており、**7 章で閉じたはずの anon 読み取りを迂回できた**。
--
-- 経緯: これらの GRANT は「どうせ anon SELECT が全テーブル全開なので
-- DEFINER でも露出は増えない」という前提で書かれた (関数定義の直上コメント)。
-- その前提は 2026-08-05 監査 H-2 で **SELECT を `TO authenticated` に締めた
-- 時点で偽になった**が、GRANT 側は追随していなかった。`/login` は未認証で
-- 開けて anon key がバンドルから取れるため、guild 外の第三者が
-- `POST /rest/v1/rpc/category_progress_by_day` でカテゴリ別の日次 pull 数・
-- 到達区間・最良残 HP%・討伐フラグを最大 365 日ぶん読めた。
-- (`practice_seconds_by_category` は動画の累計秒数。`next_*_sort_order` は
-- 整数 1 個で実害はほぼ無いが、同じ理由で anon に配る必要が無いので揃える)
--
-- ⚠ 並び順の RPC は、`app.public_demo` が立っているときだけ anon に戻す (7 章の
-- SELECT ポリシーと同じ分岐)。2026-10-08 から、重い集計 (スパークライン等) は
-- デモでも anon に配らない (下の 2 つ目のループ)。
--
-- ⚠ **`REVOKE ... FROM PUBLIC` では消えない。** 既存の本番 DB には anon への
-- **直接の** GRANT が入っているので、anon を名指しで REVOKE してから配り直す
-- (この節は再実行しても同じ状態になる)。
DO $$
DECLARE
  fn text;
  heavy_roles text := CASE
    WHEN coalesce(current_setting('app.public_demo', true), '') = 'true'
      THEN 'service_role'
    ELSE 'authenticated, service_role'
  END;
  -- 2026-12-09: service_role も名指しで配る。Discord / YouTube 再生リストの取り込み
  -- (cron) は service role でこの RPC を呼ぶ。これまでは名指しの GRANT が無く、
  -- Supabase の既定の権限に頼っていた。既定が付かないプロジェクトでは呼び出しが
  -- 失敗し、取り込んだ行の並び順が 0 から振り直される (呼ぶ側は失敗を見ていなかった
  -- ので、同じ日にログへ出すようにした)。
  exec_roles text := CASE
    WHEN coalesce(current_setting('app.public_demo', true), '') = 'true'
      THEN 'anon, authenticated, service_role'
    ELSE 'authenticated, service_role'
  END;
BEGIN
  IF exec_roles = 'authenticated, service_role' THEN
    RAISE NOTICE '[GRANT] 並び順の RPC の EXECUTE を authenticated と service_role に限ります';
  ELSE
    RAISE NOTICE '[GRANT] app.public_demo=true — 並び順の RPC を anon にも開放します (公開デモ用。重い集計は service_role だけ)';
  END IF;
  FOREACH fn IN ARRAY ARRAY[
    'public.next_category_waymark_sort_order(uuid)',
    'public.next_category_bis_link_sort_order(uuid)',
    'public.next_category_sort_order()',
    'public.next_category_link_sort_order(uuid, text)',
    'public.next_recruitment_template_sort_order()',
    'public.next_category_macro_sort_order(uuid)'
  ] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %s', fn, exec_roles);
  END LOOP;

  -- 2026-10-08 (2026-10-07 セキュリティ精査の残り): 重い集計の RPC は、公開デモでは
  -- service_role だけに配る (本番は authenticated と service_role)。デモでは anon キーで
  -- PostgREST から直接、回数の制限なく (`fflogs_duplicate_pulls(0)` なら全期間を)
  -- 集計させられた。authenticated も、部外者が Supabase Auth に直接ログインすれば
  -- なれて、デモの表は全行が読めるので同じことができる。デモのスパークラインは
  -- 見る人に関係なくサーバーが service role で計算して共有キャッシュから返す
  -- (`src/lib/server/category-progress.ts`)。`practice_seconds_by_category` は
  -- アプリからはもう呼んでいない (残してある)。
  FOREACH fn IN ARRAY ARRAY[
    'public.practice_seconds_by_category()',
    'public.category_progress_by_day(integer)',
    -- 13c-3 の中から呼ぶので、スパークラインと同じ配り方にする。
    'public.fflogs_duplicate_pulls(bigint)',
    -- 2026-11-08: 欠けている日の判定 (13c-5)。デモは画面がサーバーの service role で
    -- 読む (スパークラインと同じ)。
    'public.practice_log_days(text)'
  ] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %s', fn, heavy_roles);
  END LOOP;
END $$;

-- ---- 16. pg_net の応答テーブルを溜めない ---------------------------------
-- 2026-09-09: Supabase の advisor が `net._http_response` の
-- `table_bloat` を上げてきた。13 章の毎時 cron が `net.http_get` で Vercel の
-- route を叩くたび、pg_net は**応答を `net._http_response` に積む**。
-- 誰も `net.http_collect_response()` で回収しないので、pg_net の TTL 掃除に
-- 任せきりになっていた。
--
-- ⚠ **放置すると容量を食い続ける**。毎時 1 行でも年 8,760 行、しかも
-- 応答本文つき。ここで**日次の掃除ジョブ**を登録して上限を切る。
--
-- ⚠ **VACUUM はここでは実行できない。** 既に膨らんだ物理サイズを縮めるには
-- `VACUUM FULL net._http_response` が要るが、VACUUM はトランザクション内で
-- 走らせられず (この schema は `--single-transaction` で適用する)、排他ロックも
-- 取る。**1 回だけ手動で**実行してもらう:
--   SQL Editor で `VACUUM (FULL, ANALYZE) net._http_response;`
-- 以後はこのジョブが行数を抑えるので再発しない。
--
-- ⚠ 消すのは**応答だけ**。`net.http_request_queue` は pg_net 自身が処理後に
-- 削除するので触らない。
DO $$
DECLARE
  existing_jobid bigint;
  c_schedule constant text := '17 4 * * *';  -- 毎日 04:17 UTC (JST 13:17)
  c_command constant text :=
    $cmd$DELETE FROM net._http_response WHERE created < now() - interval '2 days'$cmd$;
BEGIN
  SELECT jobid INTO existing_jobid
    FROM cron.job WHERE jobname = 'purge-pg-net-responses';
  IF existing_jobid IS NULL THEN
    PERFORM cron.schedule('purge-pg-net-responses', c_schedule, c_command);
    RAISE NOTICE '[cron] purge-pg-net-responses を登録しました';
  ELSE
    PERFORM cron.alter_job(
      job_id := existing_jobid,
      schedule := c_schedule,
      command := c_command
    );
    RAISE NOTICE '[cron] purge-pg-net-responses を更新しました (jobid=%)', existing_jobid;
  END IF;
END $$;

-- ---- 16b. pg_cron の実行履歴を溜めない (2026-10-01 監査 C-8) ----------
-- pg_cron は実行のたびに `cron.job_run_details` へ 1 行書き、自分では
-- 消さない (Supabase のドキュメントも定期削除を推奨している)。この DB では
-- warmup (5 分毎) と毎時のジョブ 2 本で 1 日 336 行前後増える。
-- 16 章と同じ形で日次の掃除ジョブを登録し、7 日より古い行を消す。
-- 観察 SQL (`cron.job_run_details` を jobname 単位で数える、HANDOFF 参照) が
-- 直近 1 週間を見られれば足りるので 7 日。
--
-- ⚠ 公開デモ DB でも登録する (13-0 の HTTP ジョブと違い、この DB 自身の
-- 掃除なので本番へは何も飛ばない)。
DO $$
DECLARE
  existing_jobid bigint;
  c_schedule constant text := '27 4 * * *';  -- 毎日 04:27 UTC (JST 13:27)。16 章の 10 分後
  c_command constant text :=
    $cmd$DELETE FROM cron.job_run_details WHERE end_time < now() - interval '7 days'$cmd$;
BEGIN
  SELECT jobid INTO existing_jobid
    FROM cron.job WHERE jobname = 'purge-cron-run-details';
  IF existing_jobid IS NULL THEN
    PERFORM cron.schedule('purge-cron-run-details', c_schedule, c_command);
    RAISE NOTICE '[cron] purge-cron-run-details を登録しました';
  ELSE
    PERFORM cron.alter_job(
      job_id := existing_jobid,
      schedule := c_schedule,
      command := c_command
    );
    RAISE NOTICE '[cron] purge-cron-run-details を更新しました (jobid=%)', existing_jobid;
  END IF;
END $$;

-- =====================================================================
-- Muse 連携 (読み取り専用 REST API + MCP) 用 API キー表。
-- キー平文は保存しない。SHA-256 ハッシュのみを保持し、発行時に一度だけ
-- 平文を返す。触るのは service role (src/lib/server/api-keys.ts) だけ。
-- 設計: docs/muse-integration.md
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.api_keys (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_discord_id text NOT NULL,
  label            text NOT NULL DEFAULT '',
  key_prefix       text NOT NULL,
  key_hash         text NOT NULL UNIQUE,
  scopes           text[] NOT NULL DEFAULT ARRAY['read:practice','read:schedule','read:mitigation','read:loot','read:videos','read:docs'],
  created_at       timestamptz NOT NULL DEFAULT now(),
  last_used_at     timestamptz,
  expires_at       timestamptz,
  revoked_at       timestamptz
);
CREATE INDEX IF NOT EXISTS api_keys_owner_idx
  ON public.api_keys(owner_discord_id, created_at DESC);

-- 2026-12-23: キーを作った人の確かめの結果 (`src/lib/server/api-key-owner.ts`)。
-- キーは、作った人が Discord サーバーのメンバーで管理者のロールを持つ間だけ使える。
-- 確かめるのはキーが使われたときで、結果をここに持つ:
-- - `owner_roles`: 最後に確かめたときのロール (サーバーを抜けていれば空の配列)。
--   ロール限定のコンテンツを外部連携に返すかの判定にも使う
-- - `owner_verified_at`: 最後に Discord から答えが返った時刻。NULL = まだ確かめて
--   いない (次に使われたときに確かめる)
-- - `owner_name`: 一覧に出す名前 (サーバーでの表示名)
ALTER TABLE public.api_keys
  ADD COLUMN IF NOT EXISTS owner_roles       text[],
  ADD COLUMN IF NOT EXISTS owner_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS owner_name        text;

ALTER TABLE public.api_keys ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "api_keys deny all anon" ON public.api_keys;
CREATE POLICY "api_keys deny all anon" ON public.api_keys FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);

-- secrets 表と同じ二重防御: ポリシー + 権限剥奪。
REVOKE ALL ON TABLE public.api_keys FROM anon, authenticated;
