import { afterEach, describe, expect, it, vi } from "vitest";
import { rpcResponseParseError, saiosRpc } from "./saios-api";

afterEach(() => vi.unstubAllGlobals());

describe("rpcResponseParseError", () => {
  it.each([502, 503])("explains HTTP %i as an unavailable local backend", (status) => {
    const error = rpcResponseParseError(status);

    expect(error.code).toBe("BACKEND_UNAVAILABLE");
    expect(error.status).toBe(status);
    expect(error.message).toContain("后端暂不可用");
    expect(error.message).toContain("重试");
  });

  it("explains HTTP 504 as a backend timeout", () => {
    const error = rpcResponseParseError(504);

    expect(error.code).toBe("BACKEND_TIMEOUT");
    expect(error.status).toBe(504);
    expect(error.message).toContain("响应超时");
  });

  it("keeps a generic parse error for other non-JSON responses", () => {
    const error = rpcResponseParseError(500);

    expect(error.code).toBe("RESPONSE_PARSE_ERROR");
    expect(error.status).toBe(500);
    expect(error.message).toBe("后端响应解析失败 (HTTP 500)");
  });

  it("maps a plain-text Vite gateway response through the RPC client", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("Bad Gateway", { status: 502 })));

    await expect(saiosRpc("model_router_overview")).rejects.toMatchObject({
      code: "BACKEND_UNAVAILABLE",
      status: 502,
      message: expect.stringContaining("后端暂不可用"),
    });
  });
});
