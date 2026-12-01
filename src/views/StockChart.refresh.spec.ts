import type { InternalAxiosRequestConfig } from 'axios';
import { ElMessage } from 'element-plus';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from 'vue';
import GlobalConfig from '@/core/config/globalConfig';
import ApiService from '@/core/services/apiService';

const originalApiServer = GlobalConfig.APIServer;
const originalFetch = globalThis.fetch;
const refreshPath = '/api/app/stock-price/refresh-stock-price-from-yahoo';
const refreshResult = { success: true, recordsUpdated: 4 };

async function setup(baseURL = 'https://localhost:44324') {
    GlobalConfig.APIServer = baseURL;
    const app = createApp({});
    app.config.globalProperties.$oidc = { accessToken: 'test-bearer' };
    await ApiService.install(app);
    const client = app.axios;
    const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => ({
        data: refreshResult,
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
    }));
    client.defaults.adapter = adapter;
    client.defaults.timeout = 5000;
    const { default: StockChart } = await import('./StockChart.vue');
    const vm = {
        ...StockChart.data!.call({}),
        loadedStockCode: '005930.KS',
        supportsNaver: true,
        loadStockData: vi.fn(),
    };
    return {
        client,
        adapter,
        vm,
        refresh: () => Reflect.apply(StockChart.methods!.refreshStockPrice, vm, []),
    };
}

beforeEach(() => {
    vi.spyOn(ElMessage, 'success').mockImplementation(() => ({ close: vi.fn() }));
    vi.spyOn(ElMessage, 'info').mockImplementation(() => ({ close: vi.fn() }));
    vi.spyOn(ElMessage, 'error').mockImplementation(() => ({ close: vi.fn() }));
});

afterEach(() => {
    vi.restoreAllMocks();
    GlobalConfig.APIServer = originalApiServer;
    globalThis.fetch = originalFetch;
    document.cookie = 'XSRF-TOKEN=; Max-Age=0; Path=/';
});

describe('Stock Chart refresh requests', () => {
    it.each([
        { source: 'Yahoo', mode: 'recent', days: 30, timeout: 5000 },
        { source: 'Naver', mode: '365', days: 365, timeout: 5000 },
        { source: 'Yahoo', mode: '1826', days: 1826, timeout: 180000 },
        { source: 'Yahoo', mode: 'full', days: undefined, timeout: 180000 },
        { source: 'Naver', mode: 'full', days: undefined, timeout: 180000 },
        { source: 'KRX', mode: 'recent', days: 30, timeout: 180000 },
    ] as const)('uses shared Axios for $source $mode with a $timeout ms timeout',
        async ({ source, mode, days, timeout }) => {
            const { client, adapter, vm, refresh } = await setup();
            vm.refreshSource = source;
            vm.refreshMode = mode;

            await refresh();

            expect(adapter).toHaveBeenCalledTimes(1);
            const [request] = adapter.mock.calls[0];
            expect(request.url).toBe(refreshPath);
            expect(request.params).toEqual({ stockCode: vm.loadedStockCode, source, days, fullHistory: mode === 'full' });
            expect(request.timeout).toBe(timeout);
            expect(request.headers.get('Authorization')).toBe('Bearer test-bearer');
            expect(request.headers.has('RequestVerificationToken')).toBe(false);
            expect(client.defaults.timeout).toBe(5000);
            expect(vm.loadStockData).toHaveBeenCalledTimes(1);
        });

    it.each(['Yahoo', 'KRX'] as const)('sends same-origin antiforgery on %s full history', async (source) => {
        const { client, adapter, vm, refresh } = await setup(window.location.origin);
        vm.refreshSource = source;
        vm.refreshMode = 'full';
        const requests = vi.fn((config: InternalAxiosRequestConfig) => config);
        client.interceptors.request.use(requests);
        const fetchRequest = vi.fn<[RequestInfo | URL, RequestInit?], Promise<Response>>()
            .mockImplementationOnce(async () => {
                document.cookie = 'XSRF-TOKEN=test%2Dcsrf; Path=/';
                return new Response('{}');
            })
            .mockImplementation(async () => {
                if (fetchRequest.mock.calls.length === 3) vm.stopKrxRefresh = true;
                return new Response(JSON.stringify(refreshResult));
            });
        globalThis.fetch = fetchRequest;

        await refresh();

        const expectedPosts = source === 'KRX' ? 2 : 1;
        expect(adapter).not.toHaveBeenCalled();
        expect(fetchRequest).toHaveBeenCalledTimes(expectedPosts + 1);
        expect(fetchRequest.mock.calls[0][0]).toBe(window.location.origin + '/api/abp/application-configuration');
        expect(requests.mock.calls.map(([config]) => config.timeout)).toEqual(Array(expectedPosts).fill(180000));
        const postedUrls = fetchRequest.mock.calls.slice(1).map(([input]) => {
            const request = input as Request;
            expect(request.method).toBe('POST');
            expect(request.headers.get('RequestVerificationToken')).toBe('test-csrf');
            expect(request.headers.get('Authorization')).toBe('Bearer test-bearer');
            expect(request.mode).toBe('same-origin');
            expect(request.redirect).toBe('error');
            const url = new URL(request.url);
            expect(url.pathname).toBe(refreshPath);
            expect(url.searchParams.get('source')).toBe(source);
            return url;
        });
        if (source === 'KRX') {
            expect(postedUrls.map(({ searchParams }) => [searchParams.get('startDate'), searchParams.get('endDate')]))
                .toEqual([['2010-01-04', '2010-02-03'], ['2010-02-03', '2010-03-05']]);
            expect(ElMessage.info).toHaveBeenCalledWith(expect.stringContaining('8 records updated'));
        }
        expect(vm.loadStockData).toHaveBeenCalledTimes(1);
    });

    it.each(['ECONNABORTED', 'ETIMEDOUT'])('shows the timeout message for %s', async (code) => {
        const { adapter, vm, refresh } = await setup();
        vm.refreshMode = 'full';
        adapter.mockRejectedValueOnce({ code });
        vi.spyOn(console, 'error').mockImplementation(() => {});

        await refresh();

        expect(ElMessage.error).toHaveBeenCalledWith('Full history refresh timed out. Please try again.');
        expect(vm.refreshing).toBe(false);
    });
});
