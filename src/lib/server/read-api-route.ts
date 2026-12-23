import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { ReadApiInputError, ReadApiScopeError } from "@/lib/read-api-input";
import {
  apiError,
  authorizeReadApi,
  type ApiKeyPrincipal,
  type ReadScope,
} from "./api-keys";
import { hideInternalErrors } from "./api-error-text";

/** /api/v1/* 共通の GET ハンドラ生成。認可・エラー形式を統一する。 */
export function readApiRoute<T>(
  scope: ReadScope,
  handler: (req: NextRequest, principal: ApiKeyPrincipal) => Promise<T>,
) {
  return async function GET(req: NextRequest) {
    const auth = await authorizeReadApi(req, scope);
    if (!auth.ok) return auth.response;
    try {
      const data = await hideInternalErrors("api-v1", () => handler(req, auth.principal));
      return NextResponse.json(
        { data },
        { headers: { "Cache-Control": "no-store" } },
      );
    } catch (err) {
      if (err instanceof ReadApiInputError) return apiError(400, "bad_request", err.message);
      if (err instanceof ReadApiScopeError) return apiError(403, "forbidden", err.message);
      return apiError(500, "internal", err instanceof Error ? err.message : "internal error");
    }
  };
}
