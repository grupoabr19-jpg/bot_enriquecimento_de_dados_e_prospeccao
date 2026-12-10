import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchCnpjCompany } from "../cli/cnpj-api";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("CNPJ API provider selection", () => {
  it("uses Minha Receita first when requested", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ razao_social: "Empresa Exemplo" }), {
        status: 200,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchCnpjCompany("12345678000190", "Minha Receita");

    expect(result.source).toBe("Minha Receita");
    expect(fetchMock.mock.calls[0][0]).toBe("https://minhareceita.org/12345678000190");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to BrasilAPI if Minha Receita returns an error", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("blocked", { status: 403 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ razao_social: "Empresa Exemplo" }), {
          status: 200,
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchCnpjCompany("12345678000190", "Minha Receita");

    expect(result.source).toBe("BrasilAPI");
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://minhareceita.org/12345678000190",
      "https://brasilapi.com.br/api/cnpj/v1/12345678000190",
    ]);
  });
});
