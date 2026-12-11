const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { tests } = require('@iobroker/testing');

const instance = 'judoisoft.0';

/**
 * @param {string} date - Hex value returned by the device clock.
 * @param {string} password - Password expected by the test device.
 */
async function restDevice(date, password) {
    const device = { online: true, writes: /** @type {string[]} */ ([]) };
    const authorization = `Basic ${Buffer.from(`admin:${password}`).toString('base64')}`;
    const registers = { FF00: '47', '0600': 'C220', '0100': '661301', '0E00': '6414CB7B', 6100: date };
    const server = createServer((request, response) => {
        if (!device.online || request.headers.authorization !== authorization) {
            response.writeHead(device.online ? 401 : 503).end();
            return;
        }
        const register = request.url?.split('/').pop() ?? '';
        if (/^3000[0-9A-F]{2}$/.test(register)) {
            device.writes.push(register);
            response.writeHead(200).end();
            return;
        }
        if (registers[register]) {
            response
                .writeHead(200, { 'Content-Type': 'application/json' })
                .end(JSON.stringify({ data: registers[register] }));
        } else {
            response.writeHead(400).end();
        }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert(address && typeof address === 'object');
    return Object.assign(device, { server, address: `127.0.0.1:${address.port}` });
}

/**
 * @param {() => boolean | Promise<boolean>} condition - Condition to verify after the adapter has handled an update.
 * @param {string} message - Assertion to report if the update does not arrive.
 */
async function waitFor(condition, message) {
    for (let attempt = 0; attempt < 100; attempt++) {
        if (await condition()) {
            return;
        }
        await delay(50);
    }
    assert.fail(message);
}

/**
 * @param {import('@iobroker/testing').IntegrationTestHarness} harness - Running test controller.
 * @param {string} command - Adapter message command.
 * @param {Record<string, unknown>} [message] - Adapter message payload.
 */
function sendToAdapter(harness, command, message = {}) {
    return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`No response to ${command}`)), 5000);
        harness.sendTo(instance, command, message, response => {
            clearTimeout(timeout);
            resolve(response);
        });
    });
}

tests.integration(path.join(__dirname, '..'), {
    defineAdditionalTests({ suite, it }) {
        suite('Adapter help', getHarness => {
            it('advertises help and answers a callback without a device connection', async function () {
                this.timeout(30_000);
                const harness = getHarness();
                await harness.changeAdapterConfig('judoisoft', { native: { restApi: true, ip: '' } });
                const config = await harness.getAdapterConfig();
                assert.equal(config?.common.supportedMessages?.['help'], true);
                assert.equal(config?.common.supportedMessages?.deviceManager, true);

                await harness.startAdapterAndWait();

                const reply = await sendToAdapter(harness, 'help');
                assert.ok(reply && typeof reply === 'object' && 'commands' in reply && 'help' in reply);
                assert.deepEqual(reply.commands, [{ command: 'help', write: false }]);
                assert.ok(typeof reply.help === 'string');
                assert.match(reply.help, /judoisoft\.0\.info\.connection/);
                assert.match(reply.help, /local REST API/);
                assert.match(reply.help, /WaterStop \(boolean\) closes the shutoff valve with true/);
                assert.doesNotMatch(reply.help, /StandBy/);
                const devices = await sendToAdapter(harness, 'dm:loadDevices');
                assert.equal(devices.add[0].id, 'default');
                assert.equal(devices.add[0].status, 'disconnected');
            });
        });

        suite('Device Manager', getHarness => {
            it('migrates the default device and manages both devices under their own IDs', async function () {
                this.timeout(45_000);
                const harness = getHarness();
                const original = await restDevice('0507170a1b1b', 'legacy-password');
                const workshop = await restDevice('0607170a1b1b', 'workshop-password');

                const getState = async id => (await harness.states.getStateAsync(`${instance}.${id}`))?.val;
                const send = (command, message = {}) => sendToAdapter(harness, `dm:${command}`, message);
                const startAdapter = async () => {
                    await harness.startAdapter();
                    await waitFor(async () => (await getState('info.connection')) === true, 'Default device connected');
                };

                try {
                    await harness.changeAdapterConfig('judoisoft', {
                        native: {
                            restApi: true,
                            ip: '',
                            ipaddress: original.address,
                            deviceIndex: 2,
                            user: 'admin',
                            password: 'legacy-password',
                            interval: 1,
                        },
                    });
                    await startAdapter();

                    assert.equal(await getState('Date'), 1688552847000);
                    assert.equal(await harness.objects.getObjectAsync(`${instance}.default.Date`), null);
                    const migrated = (await harness.objects.getObjectAsync(`${instance}.info`)).native.defaultDevice;
                    assert.equal(migrated.name, 'Default device');
                    const { password, ...settings } = migrated.config;
                    assert.deepEqual(settings, {
                        cloud: false,
                        restApi: true,
                        advancedRead: false,
                        deviceIndex: 2,
                        interval: 1,
                        user: 'admin',
                        ip: original.address,
                    });
                    assert(password);
                    assert.notEqual(password, 'legacy-password');

                    const info = await send('instanceInfo');
                    assert.equal(info.apiVersion, 'v3');
                    assert.equal(info.actions[0].id, 'add');
                    const form = await send('instanceAction', { actionId: 'add' });
                    assert.equal(form.type, 'form');
                    const added = await send('actionProgress', {
                        origin: form.origin,
                        data: {
                            ...form.form.data,
                            id: 'workshop',
                            name: 'Workshop',
                            ip: workshop.address,
                            restApi: true,
                            user: 'admin',
                            password: 'workshop-password',
                            interval: 1,
                        },
                    });
                    assert.equal(added.result.refresh, true);
                    await waitFor(
                        async () => (await getState('workshop.info.connection')) === true,
                        'Workshop connected',
                    );
                    assert.equal(await getState('workshop.Date'), 1688639247000);
                    assert.equal(await getState('Date'), 1688552847000);

                    await harness.states.setStateAsync(`${instance}.ResidualHardness`, { val: 8, ack: false });
                    await harness.states.setStateAsync(`${instance}.workshop.ResidualHardness`, { val: 9, ack: false });
                    await waitFor(
                        () => original.writes.length === 1 && workshop.writes.length === 1,
                        'Both commands arrived',
                    );
                    assert.deepEqual(original.writes, ['300008']);
                    assert.deepEqual(workshop.writes, ['300009']);

                    const names = await send('loadDevices');
                    assert.deepEqual(
                        names.add.map(device => device.id),
                        ['default', 'workshop'],
                    );
                    const defaultEdit = await send('deviceAction', { deviceId: 'default', actionId: 'edit' });
                    assert.equal(defaultEdit.form.data.ip, original.address);
                    assert.equal(defaultEdit.form.data.password, '');
                    const defaultEdited = await send('actionProgress', {
                        origin: defaultEdit.origin,
                        data: { ...defaultEdit.form.data, name: 'Basement', interval: 2 },
                    });
                    assert.equal(defaultEdited.result.refresh, 'devices');
                    const updatedDefault = (await harness.objects.getObjectAsync(`${instance}.info`)).native
                        .defaultDevice;
                    assert.equal(updatedDefault.name, 'Basement');
                    assert.equal(updatedDefault.config.interval, 2);
                    await waitFor(async () => (await getState('info.connection')) === true, 'Edited default connected');

                    const edit = await send('deviceAction', { deviceId: 'workshop', actionId: 'edit' });
                    assert.equal(edit.form.data.password, '');
                    const edited = await send('actionProgress', {
                        origin: edit.origin,
                        data: { ...edit.form.data, name: 'Outbuilding', interval: 2 },
                    });
                    assert.equal(edited.result.refresh, 'devices');

                    const object = await harness.objects.getObjectAsync(`${instance}.workshop`);
                    assert.equal(object.common.name, 'Outbuilding');
                    assert.equal(object.native.judoisoft.interval, 2);
                    assert(object.native.judoisoft.password);
                    assert.notEqual(object.native.judoisoft.password, 'workshop-password');

                    await waitFor(
                        async () => (await getState('workshop.info.connection')) === true,
                        'Edited device reconnected',
                    );
                    assert.equal(await getState('Date'), 1688552847000);

                    workshop.online = false;
                    await waitFor(
                        async () => (await getState('workshop.info.connection')) === false,
                        'Workshop went offline',
                    );
                    assert.equal(await getState('info.connection'), true);
                    assert(!harness.hasLog('workshop-password'));

                    await send('instanceInfo');
                    await send('loadDevices');
                    const confirmation = await send('deviceAction', { deviceId: 'workshop', actionId: 'delete' });
                    assert.equal(confirmation.type, 'confirm');
                    const removed = await send('actionProgress', { origin: confirmation.origin, confirm: true });
                    assert.equal(removed.result.refresh, 'devices');
                    assert.equal(await harness.objects.getObjectAsync(`${instance}.workshop.Date`), null);
                    assert.equal(await getState('Date'), 1688552847000);
                    assert.equal(await getState('info.connection'), true);

                    await send('loadDevices');
                    const removeDefault = await send('deviceAction', { deviceId: 'default', actionId: 'delete' });
                    const defaultRemoved = await send('actionProgress', {
                        origin: removeDefault.origin,
                        confirm: true,
                    });
                    assert.equal(defaultRemoved.result.refresh, 'devices');
                    assert.equal((await harness.objects.getObjectAsync(`${instance}.info`)).native.defaultDevice, null);
                    assert.equal(await getState('Date'), 1688552847000);
                    assert.equal(await getState('info.connection'), false);
                    assert(!harness.hasLog('legacy-password'));
                } finally {
                    original.server.close();
                    workshop.server.close();
                }
            });
        });

        suite('Saved default device', getHarness => {
            it('uses the migrated settings on startup when the legacy settings still exist', async function () {
                this.timeout(15_000);
                const harness = getHarness();
                const device = await restDevice('0507170a1b1b', 'saved-password');
                try {
                    await harness.changeAdapterConfig('judoisoft', {
                        native: { restApi: true, ip: device.address, user: 'admin', password: 'legacy-password' },
                    });
                    const defaultDevice = {
                        name: 'Basement',
                        config: {
                            cloud: false,
                            restApi: true,
                            deviceIndex: 0,
                            interval: 2,
                            user: 'admin',
                            ip: device.address,
                            password: await harness.encryptValue('saved-password'),
                        },
                    };
                    const info = await harness.objects.getObjectAsync(`${instance}.info`);
                    info.native.defaultDevice = defaultDevice;
                    await harness.objects.setObjectAsync(info._id, info);

                    await harness.startAdapter();
                    const getState = async id => (await harness.states.getStateAsync(`${instance}.${id}`))?.val;
                    await waitFor(async () => (await getState('info.connection')) === true, 'Saved default connected');
                    assert.equal(await getState('Date'), 1688552847000);
                    assert.deepEqual(
                        (await harness.objects.getObjectAsync(`${instance}.info`)).native.defaultDevice,
                        defaultDevice,
                    );
                } finally {
                    device.server.close();
                }
            });
        });

        suite('Persisted devices', getHarness => {
            it('loads a saved device after the default device was removed', async function () {
                this.timeout(15_000);
                const harness = getHarness();
                const workshop = await restDevice('0607170a1b1b', 'workshop-password');
                try {
                    await harness.changeAdapterConfig('judoisoft', {
                        native: { restApi: true, ip: workshop.address, user: 'admin', password: 'workshop-password' },
                    });
                    const info = await harness.objects.getObjectAsync(`${instance}.info`);
                    info.native.defaultDevice = null;
                    await harness.objects.setObjectAsync(info._id, info);
                    await harness.objects.setObjectAsync(`${instance}.workshop`, {
                        type: 'device',
                        common: { name: 'Workshop' },
                        native: {
                            judoisoft: {
                                cloud: false,
                                restApi: true,
                                deviceIndex: 0,
                                ip: workshop.address,
                                user: 'admin',
                                password: await harness.encryptValue('workshop-password'),
                                interval: 1,
                            },
                        },
                    });
                    await harness.startAdapter();
                    const getState = async id => (await harness.states.getStateAsync(`${instance}.${id}`))?.val;
                    await waitFor(async () => (await getState('info.connection')) === true, 'Saved device connected');
                    assert.equal(await getState('workshop.Date'), 1688639247000);
                    assert.equal(await getState('workshop.info.connection'), true);
                    assert.equal(await harness.objects.getObjectAsync(`${instance}.Date`), null);
                    const reply = await sendToAdapter(harness, 'help');
                    assert.ok(reply && typeof reply === 'object' && 'help' in reply && typeof reply.help === 'string');
                    assert.match(reply.help, /Writable states under judoisoft\.0\.workshop/);
                    assert.match(reply.help, /States under judoisoft\.0\.workshop \(local REST API/);
                    assert.doesNotMatch(reply.help, /Writable states under judoisoft\.0 /);
                } finally {
                    workshop.server.close();
                }
            });
        });
    },
});
