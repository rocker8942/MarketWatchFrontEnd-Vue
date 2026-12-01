import type { App } from "vue";
import axios from "axios";
import type {AxiosResponse, AxiosRequestConfig} from "axios";
import VueAxios from "vue-axios";
import GlobalConfig from "../config/globalConfig";

function readAntiforgeryCookie() {
  return document.cookie.match(/(?:^|;\s*)XSRF-TOKEN=([^;]+)/)?.[1];
}

class ApiService {
  public static vueInstance: App;
  public static baseUrl: string;

  public static async install(app: App<Element>) {
    const client = axios.create({ baseURL: GlobalConfig.APIServer, withXSRFToken: false });
    ApiService.vueInstance = app;
    app.use(VueAxios, client);
    this.baseUrl = GlobalConfig.APIServer;

    const accessToken = (): string => app.config.globalProperties.$oidc.accessToken;
    let antiforgerySession: { bearer: string; cookie: string } | undefined;
    let bootstrap: Promise<void> | undefined;

    async function bootstrapAntiforgery(bearer: string) {
      const response = await fetch(window.location.origin + "/api/abp/application-configuration", {
        headers: bearer ? { Authorization: `Bearer ${bearer}` } : undefined,
        credentials: "same-origin",
        mode: "same-origin",
        redirect: "error",
        cache: "no-store",
      });
      if (!response.ok) {
        throw new Error(`Antiforgery setup failed (HTTP ${response.status}).`);
      }
      const cookie = readAntiforgeryCookie();
      if (!cookie) {
        throw new Error("Antiforgery cookie was not issued by the server.");
      }
      antiforgerySession = { bearer, cookie };
    }

    client.interceptors.request.use(async (config) => {
      const token = accessToken();
      if (token) {
        config.headers.set("Authorization", `Bearer ${token}`);
      }

      if (!/^(post|put|patch|delete)$/i.test(config.method ?? "")) return config;
      const uri = client.getUri({ url: config.url, baseURL: config.baseURL, params: null });
      const url = new URL(uri, document.baseURI);
      if (url.origin !== window.location.origin || !url.pathname.startsWith("/api/")) return config;

      // An existing cookie may belong to the sign-in page or a previous bearer.
      if (bootstrap) await bootstrap;
      if (token !== accessToken()) throw new Error("Sign-in changed. Please try again.");
      if (antiforgerySession?.bearer !== token || antiforgerySession.cookie !== readAntiforgeryCookie()) {
        bootstrap ??= bootstrapAntiforgery(token).finally(() => { bootstrap = undefined; });
        await bootstrap;
      }
      if (token !== accessToken() || antiforgerySession?.bearer !== token) {
        throw new Error("Sign-in changed. Please try again.");
      }

      config.headers.set("RequestVerificationToken", decodeURIComponent(antiforgerySession.cookie));
      // XHR follows redirects, which could send the custom header to another origin.
      config.adapter = "fetch";
      config.fetchOptions = { ...config.fetchOptions, mode: "same-origin", redirect: "error" };
      return config;
    });
  }

  // get function
  public static async get(resource: string, slug = "" as string) : Promise<AxiosResponse> {
    return ApiService.vueInstance.axios
    .get(`${resource}/${slug}`)
    .catch((error) => {
      throw new Error(`ApiService ${error}`);
    });
  }

    // post function
    public static async post(resource: string, params: AxiosRequestConfig) : Promise<AxiosResponse> {
      return ApiService.vueInstance.axios
      .post(`${resource}`, params)
      .catch((error) => {
        throw new Error(`ApiService ${error}`);
      });
    }

    // update function
    public static async update(resource: string, slug: string, params: AxiosRequestConfig) : Promise<AxiosResponse> {
      return ApiService.vueInstance.axios
      .put(`${resource}/${slug}`, params)
      .catch((error) => {
        throw new Error(`ApiService ${error}`);
      });
    }

    // delete function
    public static async delete(resource: string) : Promise<AxiosResponse> {
      return ApiService.vueInstance.axios
      .delete(`${resource}`)
      .catch((error) => {
        throw new Error(`ApiService ${error}`);
      });
    }


}

export default ApiService;
