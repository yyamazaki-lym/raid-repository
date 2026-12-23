-- Muse 連携 (読み取り専用 REST API + MCP) 用 API キー表。
-- schema.sql と同じく idempotent に書く。適用は Supabase SQL Editor か
-- deploy-database ワークフローで本ファイルを流す。将来 schema.sql へ
-- 取り込む場合はこの内容をそのまま末尾へ移すこと。
-- キー平文は保存しない。SHA-256 ハッシュのみを保持し、発行時に一度だけ
-- 平文を返す。触るのは service role (src/lib/server/api-keys.ts) だけ。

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
