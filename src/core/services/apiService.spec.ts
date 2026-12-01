import type { InternalAxiosRequestConfig } from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "vue";
import GlobalConfig from "../config/globalConfig";
import ApiService from "./apiService";

const simulationPath = "/api/app/simulation-proxy/run-simulation";
const configurationPath = "/api/abp/application-configuration";
const originalApiServer = GlobalConfig.APIServer;
const originalFetch = globalThis.fetch;
const fetchRequest = vi.fn<[RequestInfo | URL, RequestInit?], Promise<Response>>();
const oidc = { accessToken: "test-bearer" };

function setCookie(value: string) {
  document.cookie = `XSRF-TOKEN=${value}; Path=/`;
}

const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => ({
  data: {},
  status: 200,
  statusText: "OK",
  headers: {},
  config,
}));

async function install(baseURL = window.location.origin) {
  GlobalConfig.APIServer = baseURL;
  const app = createApp({});
  app.config.globalProperties.$oidc = oidc;
  await ApiService.install(app);
  app.axios.defaults.adapter = adapter;
  return app.axios;
}

function issueCookie(value = "test-csrf") {
  setCookie(value);
  return new Response("{}");
}

beforeEach(() => {
  document.cookie = "XSRF-TOKEN=; Max-Age=0; Path=/";
  oidc.accessToken = "test-bearer";
  adapter.mockClear();
  fetchRequest.mockReset();
  globalThis.fetch = fetchRequest;
});

afterEach(() => {
  GlobalConfig.APIServer = originalApiServer;
  globalThis.fetch = originalFetch;
});

describe("ABP antiforgery on the shared Axios client", () => {
  it("bootstraps the signed-in browser and sends the ABP header on Run Simulation", async () => {
    fetchRequest.mockImplementationOnce(async () => issueCookie("test%2Dcsrf"));
    fetchRequest.mockImplementationOnce(async () => new Response('{"status":2}'));
    const client = await install();

    const response = await client.post(simulationPath, { strategyType: 2 });

    expect(fetchRequest).toHaveBeenCalledTimes(2);
    const [bootstrapUrl, bootstrapOptions] = fetchRequest.mock.calls[0];
    expect(bootstrapUrl).toBe(window.location.origin + configurationPath);
    expect(new Headers(bootstrapOptions?.headers).get("Authorization")).toBe("Bearer test-bearer");
    expect(bootstrapOptions?.credentials).toBe("same-origin");
    const [post] = fetchRequest.mock.calls[1] as [Request];
    expect(post.url).toBe(window.location.origin + simulationPath);
    expect(post.method).toBe("POST");
    expect(post.headers.get("Authorization")).toBe("Bearer test-bearer");
    expect(post.headers.get("RequestVerificationToken")).toBe("test-csrf");
    expect(post.headers.has("X-XSRF-TOKEN")).toBe(false);
    expect(post.mode).toBe("same-origin");
    expect(post.redirect).toBe("error");
    expect(await post.json()).toEqual({ strategyType: 2 });
    expect(response.data).toEqual({ status: 2 });
  });

  it("keeps the dev cross-origin POST on the existing bearer flow", async () => {
    setCookie("test-csrf");
    const client = await install("https://localhost:44324");

    await client.post(simulationPath, {});

    expect(fetchRequest).not.toHaveBeenCalled();
    expect(adapter).toHaveBeenCalledTimes(1);
    const [config] = adapter.mock.calls[0];
    expect(config.baseURL).toBe("https://localhost:44324");
    expect(config.headers?.Authorization).toBe("Bearer test-bearer");
    expect(config.headers?.RequestVerificationToken).toBeUndefined();
  });

  it("rejects a missing cookie without posting and bootstraps on a later explicit attempt", async () => {
    fetchRequest.mockResolvedValueOnce(new Response("{}"));
    const client = await install();

    await expect(client.post(simulationPath, {})).rejects.toThrow("Antiforgery cookie");
    expect(fetchRequest).toHaveBeenCalledTimes(1);

    fetchRequest.mockImplementationOnce(async () => issueCookie());
    fetchRequest.mockResolvedValueOnce(new Response("{}"));
    await client.post(simulationPath, {});
    expect(fetchRequest).toHaveBeenCalledTimes(3);
    expect(fetchRequest.mock.calls[2][0]).toHaveProperty("method", "POST");
  });

  it("shares bootstrap for concurrent requests and refreshes after the bearer changes", async () => {
    setCookie("old-user-cookie");
    fetchRequest.mockImplementationOnce(async () => issueCookie());
    fetchRequest.mockImplementation(async () => new Response("{}"));
    const client = await install();

    await Promise.all([client.post(simulationPath, {}), client.post(simulationPath, {})]);
    expect(fetchRequest).toHaveBeenCalledTimes(3);
    for (const [request] of fetchRequest.mock.calls.slice(1)) {
      expect((request as Request).headers.get("RequestVerificationToken")).toBe("test-csrf");
    }

    oidc.accessToken = "next-bearer";
    fetchRequest.mockImplementationOnce(async () => issueCookie("next-csrf"));
    await client.post(simulationPath, {});
    expect(fetchRequest).toHaveBeenCalledTimes(5);
    expect(new Headers(fetchRequest.mock.calls[3][1]?.headers).get("Authorization")).toBe("Bearer next-bearer");
    expect((fetchRequest.mock.calls[4][0] as Request).headers.get("RequestVerificationToken")).toBe("next-csrf");
  });

  it("does not replay a mutation rejected by the server", async () => {
    fetchRequest.mockImplementationOnce(async () => issueCookie());
    fetchRequest.mockResolvedValueOnce(new Response("{}", { status: 400 }));
    const client = await install();

    await expect(client.post(simulationPath, {})).rejects.toThrow("400");
    expect(fetchRequest).toHaveBeenCalledTimes(2);
  });
});
