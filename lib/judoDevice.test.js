'use strict';

const axios = require('axios');
const { expect } = require('chai');
const defaults = require('../io-package.json').native;
const { JudoDevice } = require('./judoDevice');

/**
 * @param {Partial<import('./judoDevice').DeviceConfig>} [config] - Overrides for the test device.
 * @param {import('./judoDevice').ServiceReadStatus} [serviceReadStatus] - Service access status for the test.
 * @param {string} [id] - Device identifier.
 */
function createDevice(config = {}, serviceReadStatus = { disabled: false }, id = 'default') {
    /** @type {Map<string, {value: ioBroker.StateValue, ack: boolean}>} */
    const states = new Map();
    /** @type {Map<string, ioBroker.PartialObject>} */
    const objects = new Map();
    /** @type {string[]} */
    const warnings = [];
    /** @type {string[]} */
    const debug = [];
    const adapter = {
        setStateAsync: async (id, value, ack) => states.set(id, { value, ack }),
        extendObjectAsync: async (id, object) => objects.set(id, object),
        log: { debug: message => debug.push(message), warn: message => warnings.push(message), error: () => {} },
    };
    const device = new JudoDevice(
        /** @type {import('./judoDevice').AdapterInstance} */ (/** @type {unknown} */ (adapter)),
        id,
        'Mock device',
        { ...defaults, restApi: true, ip: 'device.invalid', password: 'adapter-password', ...config },
        async () => {},
        serviceReadStatus,
    );
    return { device, states, objects, warnings, debug };
}

/**
 * Installs a transport mock. A number represents an HTTP error and a string represents a hex payload.
 *
 * @param {(path: string) => string | number | Promise<string | number>} reply - Response to each request.
 */
function mockHttp(reply) {
    /** @type {import('axios').InternalAxiosRequestConfig[]} */
    const requests = [];
    axios.defaults.adapter = async config => {
        requests.push(config);
        const path = new URL(config.url ?? '').pathname;
        const result = await reply(path);
        if (typeof result === 'number') {
            const response = { status: result, statusText: '', data: '', headers: {}, config };
            throw new axios.AxiosError('Mock request failed', undefined, config, undefined, response);
        }
        return { status: 200, statusText: 'OK', data: { data: result }, headers: {}, config };
    };
    return requests;
}

const servicePath = '/api/service/';
const servicePayloads = {
    430002: `80${'00'.repeat(31)}`,
    430001: `01${'00'.repeat(29)}3412`,
    2600: 'E80300000000',
    5500: '0000005A00',
};
const validResponse = path => (path.startsWith(servicePath) ? servicePayloads[path.slice(servicePath.length)] : '33');
/** @param {import('axios').InternalAxiosRequestConfig[]} requests - Captured requests. */
const serviceRequests = requests => requests.filter(request => request.url?.includes(servicePath));

describe('REST Advanced Read polling', () => {
    const originalAdapter = axios.defaults.adapter;
    afterEach(() => {
        axios.defaults.adapter = originalAdapter;
    });

    for (const [label, advancedRead, typeResponse] of [
        /** @type {const} */ (['the default opt-out', defaults.advancedRead, '33']),
        /** @type {const} */ (['a ZEWA i-SAFE', true, '44']),
        /** @type {const} */ (['an unknown type after FF00 fails', true, 400]),
    ]) {
        it(`skips service requests and objects for ${label}`, async () => {
            const requests = mockHttp(path => (path === '/api/rest/FF00' ? typeResponse : '00'));
            const { device, objects } = createDevice({ advancedRead });

            await device.initialize();
            await device.getInfoStaticLocalRest();
            await device.getInfosLocalRest();

            expect(serviceRequests(requests)).to.have.lengthOf(0);
            for (const id of [
                'Battery',
                'Maintenance',
                'MaintenanceHours',
                'RegenerationActive',
                'RegenerationCount',
            ]) {
                expect(objects.has(id), id).to.equal(false);
            }
            expect(objects.has('AdvancedRead')).to.equal(false);
        });
    }

    it('reads the four allowed registers with service auth and acknowledges device-specific states', async () => {
        const requests = mockHttp(validResponse);
        const { device, states, objects } = createDevice({ advancedRead: true }, { disabled: false }, 'test-device');
        await device.initialize();
        await device.getInfoStaticLocalRest();
        await device.getInfosLocalRest();

        const reads = serviceRequests(requests);
        expect(reads.map(request => request.url)).to.deep.equal(
            ['430002', '430001', '2600', '5500'].map(code => `http://device.invalid${servicePath}${code}`),
        );
        expect(
            reads.every(
                request =>
                    request.method === 'get' &&
                    request.maxRedirects === 0 &&
                    request.auth?.username === 'service' &&
                    !!request.auth.password &&
                    request.auth.password !== device.config.password,
            ),
        ).to.equal(true);
        expect(requests[0].auth?.username).to.equal(device.config.user);
        expect(requests[0].auth?.password === device.config.password).to.equal(true);
        for (const [id, value] of Object.entries({
            WaterStop: true,
            WaterStopStatus: 'closed',
            RegenerationActive: true,
            RegenerationCount: 0x1234,
            MaintenanceHours: 1000,
            Battery: 90,
            'AdvancedRead.WaterStopRaw': servicePayloads[430002],
            'AdvancedRead.RegenerationRaw': servicePayloads[430001],
            'AdvancedRead.MaintenanceRaw': servicePayloads[2600],
            'AdvancedRead.BatteryRaw': servicePayloads[5500],
        })) {
            expect(states.get(`test-device.${id}`), id).to.deep.equal({ value, ack: true });
        }
        expect(objects.get('test-device.MaintenanceHours')?.common).to.include({ unit: 'h' });
        expect(objects.has('test-device.Maintenance')).to.equal(false);
        expect(objects.get('test-device.AdvancedRead')?.common).to.include({ expert: true });
        expect(objects.get('test-device.AdvancedRead.BatteryRaw')?.common).to.include({ expert: true });
    });

    it('reads and creates only regeneration and maintenance telemetry for SOFTwell KP (0x62)', async () => {
        const requests = mockHttp(path => (path === '/api/rest/FF00' ? '62' : validResponse(path)));
        const { device, states, objects } = createDevice({ advancedRead: true });
        await device.initialize();
        await device.getInfoStaticLocalRest();
        await device.getInfosLocalRest();

        expect(serviceRequests(requests).map(request => request.url)).to.deep.equal([
            `http://device.invalid${servicePath}430001`,
            `http://device.invalid${servicePath}2600`,
        ]);
        for (const [id, value] of Object.entries({
            RegenerationActive: true,
            RegenerationCount: 0x1234,
            MaintenanceHours: 1000,
            'AdvancedRead.RegenerationRaw': servicePayloads[430001],
            'AdvancedRead.MaintenanceRaw': servicePayloads[2600],
        })) {
            expect(objects.get(id)?.type, id).to.equal('state');
            expect(states.get(id), id).to.deep.equal({ value, ack: true });
        }
        for (const id of ['Battery', 'AdvancedRead.WaterStopRaw', 'AdvancedRead.BatteryRaw']) {
            expect(objects.has(id), id).to.equal(false);
            expect(states.has(id), id).to.equal(false);
        }
        expect(states.has('WaterStop')).to.equal(false);
        expect(states.has('WaterStopStatus')).to.equal(false);
    });

    it('reads only maintenance from the service endpoint for i-dos eco (0x41) and keeps REST status polling', async () => {
        const statusPayload = '00'.repeat(29);
        const requests = mockHttp(path => {
            if (path === '/api/rest/FF00') {
                return '41';
            }
            if (path === '/api/rest/4300') {
                return statusPayload;
            }
            return validResponse(path);
        });
        const { device, states, objects } = createDevice({ advancedRead: true });
        await device.initialize();
        await device.getInfoStaticLocalRest();
        await device.getInfosLocalRest();

        expect(serviceRequests(requests).map(request => request.url)).to.deep.equal([
            `http://device.invalid${servicePath}2600`,
        ]);
        expect(requests.map(request => request.url)).to.include('http://device.invalid/api/rest/4300');
        expect(states.get('StatusData.Raw')).to.deep.equal({ value: statusPayload, ack: true });
        expect(objects.get('MaintenanceHours')?.common).to.include({ unit: 'h' });
        expect(states.get('MaintenanceHours')).to.deep.equal({ value: 1000, ack: true });
        expect(objects.get('AdvancedRead.MaintenanceRaw')?.common).to.include({ expert: true });
        expect(states.get('AdvancedRead.MaintenanceRaw')).to.deep.equal({ value: servicePayloads[2600], ack: true });
        expect([...objects.keys()].filter(id => id.startsWith('AdvancedRead.'))).to.deep.equal([
            'AdvancedRead.MaintenanceRaw',
        ]);
        for (const id of ['Battery', 'RegenerationActive', 'RegenerationCount']) {
            expect(objects.has(id), id).to.equal(false);
        }
    });

    it('skips the valve when paused and discards a read that overlaps a valve command', async () => {
        const { device, states } = createDevice({ advancedRead: true });
        const requests = mockHttp(async path => {
            if (path === `${servicePath}430002`) {
                await device.handleCommand('WaterStop', true);
                return '00'.repeat(32);
            }
            return validResponse(path);
        });
        await device.getInfoStaticLocalRest();

        device.pauseValveState = true;
        await device.getInfosLocalRest();
        expect(serviceRequests(requests)).to.have.lengthOf(3);
        device.pauseValveState = false;
        await device.getInfosLocalRest();
        expect(serviceRequests(requests)).to.have.lengthOf(7);
        expect(states.get('WaterStopStatus')).to.deep.equal({ value: 'closed', ack: true });
        expect(states.has('WaterStop')).to.equal(false);
    });

    it('retains existing readings on HTTP 400, timeout, empty data or unexpected length', async () => {
        const { device, states, warnings, debug } = createDevice({ advancedRead: true });
        mockHttp(validResponse);
        await device.getInfoStaticLocalRest();
        await device.getInfosLocalRest();
        const initialReadings = new Map(states);
        const requests = mockHttp(path => {
            switch (path) {
                case `${servicePath}430002`:
                    return 400;
                case `${servicePath}430001`:
                    return '';
                case `${servicePath}2600`:
                    return '0000';
                case `${servicePath}5500`:
                    throw new axios.AxiosError('sensitive error details', 'ECONNABORTED');
                default:
                    return '33';
            }
        });
        await device.getInfosLocalRest();
        expect(serviceRequests(requests)).to.have.lengthOf(4);
        expect(warnings).to.have.lengthOf(0);
        expect(debug.join(' ')).not.to.include('sensitive error details');
        expect(device.connected).to.equal(true);
        for (const [id, state] of initialReadings) {
            if (id !== 'lastInfoUpdate') {
                expect(states.get(id), id).to.deep.equal(state);
            }
        }
    });

    for (const status of [401, 403, 404]) {
        it(`disables all service polling for the instance after HTTP ${status}`, async () => {
            const requests = mockHttp(path => (path.startsWith(servicePath) ? status : '33'));
            const sharedStatus = { disabled: false };
            const first = createDevice({ advancedRead: true }, sharedStatus);
            const second = createDevice({ advancedRead: true }, sharedStatus, 'second');
            await first.device.getInfoStaticLocalRest();
            await second.device.getInfoStaticLocalRest();

            await first.device.getInfosLocalRest();
            await first.device.getInfosLocalRest();
            await second.device.getInfosLocalRest();

            expect(serviceRequests(requests)).to.have.lengthOf(1);
            expect(first.warnings).to.have.lengthOf(1);
            expect(first.warnings[0]).to.include(`HTTP ${status}`);
            expect(second.warnings).to.have.lengthOf(0);
            expect(first.device.connected).to.equal(true);
            expect(second.device.connected).to.equal(true);
        });
    }

    it('does not set connected when only advanced reads succeed', async () => {
        const { device, states } = createDevice({ advancedRead: true });
        mockHttp(validResponse);
        await device.getInfoStaticLocalRest();
        mockHttp(path => (path.startsWith(servicePath) ? validResponse(path) : 400));
        await device.getInfosLocalRest();
        expect(states.get('Battery')).to.deep.equal({ value: 90, ack: true });
        expect(device.connected).to.equal(false);
    });
});
