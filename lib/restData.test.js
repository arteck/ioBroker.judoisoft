'use strict';

const { expect } = require('chai');
const restData = require('./restData');

/*
    Some tests to see if data return from this "very good :)" API is parsed correctly,
    according to / with sample data from: https://judo.eu/app/uploads/2024/11/API-KOMMANDOZEILEN.pdf
        and own devices: SOFTwell KP, i-dos eco
 */
describe('Data is parsed correctly', () => {
    /*
        Betriebsstatus
     */
    it('can decode date and time correctly', () => {
        expect(restData.decodeDateTime('0507170a1b1b')).to.equal(1688552847000); // 05.07.23 10:27:27 UTC
    });

    /*
        Infodaten
     */

    // Gerätetyp lesen
    it('device type mapping works', () => {
        expect(restData.decodeWtuType('34').text).to.equal('52 (SOFTwell P)');
        expect(restData.decodeWtuType('59').text).to.equal('89 (SOFTwell P)');
        expect(restData.decodeWtuType('35').text).to.equal('53 (SOFTwell S)');
        expect(restData.decodeWtuType('63').text).to.equal('99 (SOFTwell S)');
        expect(restData.decodeWtuType('36').text).to.equal('54 (SOFTwell K)');
        expect(restData.decodeWtuType('5A').text).to.equal('90 (SOFTwell K)');
        expect(restData.decodeWtuType('47').text).to.equal('71 (SOFTwell KP)');
        expect(restData.decodeWtuType('62').text).to.equal('98 (SOFTwell KP)');
        expect(restData.decodeWtuType('48').text).to.equal('72 (SOFTwell KS)');
        expect(restData.decodeWtuType('64').text).to.equal('100 (SOFTwell KS)');

        // error cases
        expect(restData.decodeWtuType('').text).to.equal('-1 (undefined)');
    });

    // Gerätenummer lesen
    // here it's the serial number of the Connectivity Modul, not the (SOFTwell) device itself!
    it('serial number parsing works', () => {
        expect(restData.decodeSerialNumber('64d90100')).to.equal('121188');

        // error cases
        expect(restData.decodeSerialNumber('64d9010')).to.equal('-1'); // invalid hex string should return -1
    });

    // SW-Version Gerätesteuerung lesen
    // "Softwareversion" wie im online portal angezeigt, nicht SW Version des Connectivity Moduls ("Software-Version" die im auf der Webpage angezeigt wird wenn mann auf die IP des Connectivity Moduls geht)
    it('software version parsing works', () => {
        // from api-docs:
        expect(restData.decodeSoftwareVersion('6b1502')).to.equal('2.21k');
        expect(restData.decodeSoftwareVersion('0C0001')).to.equal('1.0.12');
        // expect(restData.decodeSoftwareVersion('670102')).to.equal('2.01d'); // mistake in docs and actually 2.01g?
        expect(restData.decodeSoftwareVersion('661301')).to.equal('1.19f');

        // own Softwell KP
        // expect(restData.decodeSoftwareVersion('6d0304')).to.equal('4.03'); // suffix in cloud portal not shown and actually 4.03m?

        // own i-dos eco
        // expect(restData.decodeSoftwareVersion('681101')).to.equal('1.17'); // suffix in cloud portal not shown and actually 1.17h?

        // error cases
        expect(restData.decodeSoftwareVersion(null)).to.equal('');
        expect(restData.decodeSoftwareVersion('')).to.equal('0.0.0');
    });

    // Inbetriebnahmedatum lesen
    it('commissioning date parsing works', () => {
        // from api-docs:
        expect(restData.decodeCommissioningDate('6414CB7B')).to.equal(1679084411000); // 17.3.2023 21:20 GMT+1

        // own Softwell KP
        expect(restData.decodeCommissioningDate('68d3ca8e')).to.equal(1758710414000); // Sep 24 2025 12:40:14
        // own i-dos eco
        expect(restData.decodeCommissioningDate('68D7FE5E')).to.equal(1758985822000); // Sat Sep 27 2025 17:10:22 GMT+0200
    });

    // Betriebsstundenzähler lesen
    it('runtime counter parsing works', () => {
        expect(restData.decodeRuntimeCounter('060c7500')).to.equal(2820.1); // 117 days, 12h, 6 min.

        // error cases
        expect(restData.decodeRuntimeCounter('')).to.equal(-1);
    });

    /*
        Betriebsdaten
     */

    // Weichwassermenge lesen
    it('soft water amount parsing works', () => {
        expect(restData.decodeSoftWaterAmount('2EDC0000')).to.equal(56.366);

        // error cases
        expect(restData.decodeSoftWaterAmount('')).to.equal(-1);
    });

    // Gesamtwassermenge lesen
    it('total water amount parsing works', () => {
        expect(restData.decodeTotalWaterAmount('825F0000')).to.equal(24.45);
        // 4-byte little-endian: F9 93 0E 00 -> 0x000E93F9 = 955385 liters = 955.385 m³
        expect(restData.decodeTotalWaterAmount('F9930E00')).to.equal(955.385);

        // error cases
        expect(restData.decodeTotalWaterAmount('')).to.equal(-1);
        expect(restData.decodeTotalWaterAmount('825F')).to.equal(-1);
    });

    // i-dos eco: Statusdaten lesen (command 4300)
    it('status data parsing works including tank fill percent', () => {
        // remaining amount at bytes 19-20 as little-endian deciliters: 0x002A = 42 dl = 4.2L = 70%
        const payload = '020001030000000001000000000000000000002A001C00000082000000';
        expect(restData.decodeStatusData(payload)).to.deep.equal({
            circuitType: 2,
            operatingMode: 0,
            concentration: 3,
            errorCode: 0,
            warnings: 256,
            dosingAmount: 0,
            currentWaterFlow: 28,
            remainingAmountInTank: 4.2,
            remainingAmountInTankPercent: 70,
            waterConsumption: 130,
        });
    });

    // i-dos eco: Statusdaten with low tank level (30%)
    it('status data parsing works with 30% tank level', () => {
        // remaining amount at bytes 19-20 as little-endian deciliters: 0x0012 = 18 dl = 1.8L = 30%
        const payload = '0200010300000000010000000000000000000012001C00000082000000';
        expect(restData.decodeStatusData(payload)).to.deep.equal({
            circuitType: 2,
            operatingMode: 0,
            concentration: 3,
            errorCode: 0,
            warnings: 256,
            dosingAmount: 0,
            currentWaterFlow: 28,
            remainingAmountInTank: 1.8,
            remainingAmountInTankPercent: 30,
            waterConsumption: 130,
        });
    });

    /*
        Wasserstatistik
     */
    // Jahresstatistik
    it('year formatting for statistics works', () => {
        expect(restData.formatYearToHex(2023)).to.equal('07E7');
    });

    // TODO: improve test. (No example data in docs and no full year of own data yet)
    it('yearly statistics parsing works', () => {
        expect(
            restData.decodeYearlyStatistics(
                '00002F510000237F00000000000000000000000000000000000000000000000000000000000000000000000000000000',
            ),
        ).to.deep.equal({
            1: 12113,
            2: 9087,
            3: 0,
            4: 0,
            5: 0,
            6: 0,
            7: 0,
            8: 0,
            9: 0,
            10: 0,
            11: 0,
            12: 0,
        });

        expect(restData.decodeYearlyStatistics(null)).to.equal(null);
        expect(restData.decodeYearlyStatistics('')).to.equal(null);
    });
});

describe('Advanced Read data', () => {
    const safeTypes = [0x33, 0x42, 0x51, 0x56, 0x57, 0x67];
    const extendedTypes = [...safeTypes, 0x62, 0x32, 0x53, 0x6c, 0x43, 0x50, 0x54, 0x37, 0x55, 0x4e, 0x4f];
    for (const [reading, supportedTypes] of /** @type {const} */ ([
        ['WaterStop', safeTypes],
        ['Battery', safeTypes],
        ['Regeneration', extendedTypes],
        ['Maintenance', [...extendedTypes, 0x41]],
    ])) {
        it(`allows only the listed device types for ${reading}`, () => {
            for (let type = 0; type <= 0xff; type++) {
                expect(restData.supportsAdvancedRead(type, reading), `type 0x${type.toString(16)}`).to.equal(
                    supportedTypes.includes(type),
                );
            }
            expect(restData.supportsAdvancedRead(null, reading)).to.equal(false);
            expect(restData.supportsAdvancedRead(-1, reading)).to.equal(false);
        });
    }

    it('decodes the valve status from bit 7 of the first byte', () => {
        const tail = '00'.repeat(31);
        expect(restData.decodeWaterStopClosed(`80${tail}`)).to.equal(true);
        expect(restData.decodeWaterStopClosed(`ff${tail}`)).to.equal(true);
        expect(restData.decodeWaterStopClosed(`7F${tail}`)).to.equal(false);
        expect(restData.decodeWaterStopClosed(`00${tail}`)).to.equal(false);
    });

    it('decodes the regeneration flag and the little-endian count', () => {
        const padding = 'FF'.repeat(29);
        expect(restData.decodeRegeneration(`0x01 ${padding} 34 12`)).to.deep.equal({ active: true, count: 0x1234 });
        expect(restData.decodeRegeneration(`FE${padding}0000`)).to.deep.equal({ active: false, count: 0 });
    });

    it('decodes only the first two maintenance bytes as hours', () => {
        expect(restData.decodeMaintenanceHours('000000000100')).to.equal(0);
        expect(restData.decodeMaintenanceHours('e80300000000')).to.equal(1000);
    });

    it('decodes the battery capacity from byte 3 of both response lengths', () => {
        expect(restData.decodeBatteryPercent('1122336444')).to.equal(100);
        expect(restData.decodeBatteryPercent('11 22 33 2A 44 55 66 77 88')).to.equal(42);
        expect(restData.decodeBatteryPercent('1122330044')).to.equal(0);
    });

    it('rejects empty payloads and inexact lengths', () => {
        for (const decode of [
            restData.decodeWaterStopClosed,
            restData.decodeRegeneration,
            restData.decodeMaintenanceHours,
            restData.decodeBatteryPercent,
        ]) {
            expect(decode(null)).to.equal(null);
            expect(decode('')).to.equal(null);
            expect(decode('00')).to.equal(null);
        }
        expect(restData.decodeWaterStopClosed('00'.repeat(33))).to.equal(null);
        expect(restData.decodeRegeneration('00'.repeat(31))).to.equal(null);
        expect(restData.decodeMaintenanceHours('00'.repeat(7))).to.equal(null);
        expect(restData.decodeBatteryPercent('00'.repeat(6))).to.equal(null);
        expect(restData.decodeBatteryPercent('00'.repeat(10))).to.equal(null);
        expect(restData.decodeBatteryPercent('0'.repeat(11))).to.equal(null);
    });
});
