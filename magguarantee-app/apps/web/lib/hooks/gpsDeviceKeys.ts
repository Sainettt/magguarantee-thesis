// Root query key of the GPS device registry «Urządzenia GPS» (docs/31 §6,
// docs/14 §20.9). Kept in its own dependency-free module so `useVehicles` can
// invalidate it — a vehicle create / edit links, creates or releases a device
// from `gpsDeviceNumber`, a vehicle delete releases its device to `wolny` —
// without an import cycle with `useGpsDevices` (which invalidates the vehicle
// lists in turn).
export const GPS_DEVICES_KEY = ['gps-devices'] as const;
