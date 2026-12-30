import { useLiveQuery } from "dexie-react-hooks";
import { type DeviceRegistration, getMeta, localDb, type MetaKey } from "./local-db";

export type { DeviceRegistration };

// Cached data that belongs to one register; dropped when the device switches register.
const REGISTER_SCOPED_META: MetaKey[] = [
  "catalogCursor",
  "lastNumber",
  "bootstrap",
  "bootstrapAt",
  "logo",
  "lastSyncAt",
];

/**
 * Stores the register this browser is activated for. Re-activating the same
 * register only replaces the token. Switching register drops the cached
 * catalog and bootstrap data (the tenant may differ) but keeps issued notes
 * and the outbox, which still belong to the previous register.
 */
export async function saveDeviceRegistration(input: Omit<DeviceRegistration, "activatedAt">): Promise<void> {
  const registration: DeviceRegistration = { ...input, activatedAt: new Date().toISOString() };
  await localDb.transaction(
    "rw",
    [localDb.meta, localDb.products, localDb.sellers, localDb.paymentMethods],
    async () => {
      const previous = await getMeta("device");
      if (previous && previous.registerId !== registration.registerId) {
        await Promise.all([
          localDb.products.clear(),
          localDb.sellers.clear(),
          localDb.paymentMethods.clear(),
          localDb.meta.bulkDelete(REGISTER_SCOPED_META),
        ]);
      }
      await localDb.meta.delete("deactivated");
      await localDb.meta.put({ key: "device", value: registration });
    },
  );
}

export async function getDeviceRegistration(): Promise<DeviceRegistration | undefined> {
  return getMeta("device");
}

/** Forgets the device token. Cached data stays until another register is activated. */
export async function clearDeviceRegistration(): Promise<void> {
  await localDb.meta.delete("device");
}

/** Live registration: `undefined` while loading, `null` when the device is not activated. */
export function useDeviceRegistration(): DeviceRegistration | null | undefined {
  return useLiveQuery(async () => (await getDeviceRegistration()) ?? null);
}
