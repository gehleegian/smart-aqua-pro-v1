import type { Database } from 'firebase-admin/database';
import { ServerValue } from 'firebase-admin/database';
import type { Firestore } from 'firebase-admin/firestore';

// Demo telemetry for presentation accounts only. A tank is simulated only when
// device_registry/{id}.demo (server-only collection) AND its aquarium's `demo`
// flag are both true. Kill switch: system_config/demoSimulator.enabled.
// Readings go to devices/{aquariumId}/telemetry, so the normal ingest trigger
// and heartbeat check treat them like device writes.

const wave = (now: number, periodMs: number, amplitude: number) => amplitude * Math.sin((now / periodMs) * 2 * Math.PI);
const round = (value: number) => Math.round(value * 100) / 100;

/** `abnormal` tanks cycle every 40 min: 10 warning, 10 critical, 20 normal (longer than the alert cooldown) (pH only). */
export function demoReading(profile: unknown, now: number, startedAt: number) {
  let ph = 7.0 + wave(now, 17 * 60_000, 0.1);
  if (profile === 'abnormal') {
    const minute = Math.floor((now - startedAt) / 60_000) % 40;
    if (minute < 10) ph += 0.8;
    else if (minute < 20) ph += 1.5;
  }
  return {
    temperatureC: round(22 + wave(now, 41 * 60_000, 0.5)),
    temperatureReadingValid: true,
    ph: round(ph),
    phReadingValid: true,
    tdsPpm: round(220 + wave(now, 29 * 60_000, 12)),
    tdsReadingValid: true,
    turbidityState: 'Clear',
    waterLevelPercent: round(91 + wave(now, 53 * 60_000, 2)),
    waterPresent: true,
    waterLevelReadingValid: true,
    filterState: 'Active',
    lightState: 'On',
    equipmentStatus: 'Normal',
    powerStatus: 'Online',
    mainsPresent: true,
    online: true,
  };
}

export async function runDemoSimulator(dependencies: { firestore: Firestore; database: Database; now?: () => number }) {
  const { firestore, database } = dependencies;
  const config = (await firestore.doc('system_config/demoSimulator').get()).data();
  if (config?.enabled !== true) return { written: 0 };
  const startedAt = typeof config.startedAt === 'number' ? config.startedAt : 0;
  const devices = await firestore.collection('device_registry').where('demo', '==', true).get();
  let written = 0;
  for (const device of devices.docs) {
    const aquariumId = device.get('aquariumId');
    if (typeof aquariumId !== 'string' || !aquariumId) continue;
    const aquarium = (await firestore.doc(`aquariums/${aquariumId}`).get()).data();
    if (aquarium?.demo !== true || aquarium.deviceId !== device.id) continue;
    await database.ref(`devices/${aquariumId}/telemetry`).set({
      ...demoReading(aquarium.demoProfile, (dependencies.now ?? Date.now)(), startedAt),
      updatedAt: ServerValue.TIMESTAMP,
    });
    written += 1;
  }
  return { written };
}
