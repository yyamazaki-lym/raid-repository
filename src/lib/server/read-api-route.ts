import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { apiError, authorizeReadApi, type ReadScope } from "./api-keys";

/** /api/v1/* 共通の GET ハンドラ生成。認可・エラー形式を統一する。 */
export function readApiRoute<T>(
  scope: ReadScope,
  handler: (req: NextRequest) => Promise<T>,
) {
  return async function GET(req: NextRequest) {
    const auth = await authorizeReadApi(req, scope);
    if (!auth.ok) return auth.response;
    try {
      const data = await handler(req);
      return NextResponse.json(
        { data },
        { headers: { "Cache-Control": "no-store" } },
      );
    } catch (err) {
      return apiError(500, "internal", err instanceof Error ? err.message : "internal error");
    }
  };
}
