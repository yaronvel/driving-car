/** Web Bluetooth client for the M5Stack car firmware. */

export const SERVICE_UUID = "c45a1000-65cc-46ed-a550-a30373a92e46";
export const COMMAND_UUID = "c45a1001-65cc-46ed-a550-a30373a92e46";
export const DEVICE_NAME = "Yaron-BLE";

const encoder = new TextEncoder();

export class CarBle {
  constructor() {
    this.device = null;
    this.server = null;
    this.characteristic = null;
    this.onConnectionChange = null;
  }

  get connected() {
    return Boolean(this.device?.gatt?.connected && this.characteristic);
  }

  async connect() {
    if (!navigator.bluetooth) {
      throw new Error(
        "Web Bluetooth is not available. Use Chrome on Android over HTTPS."
      );
    }

    this.device = await navigator.bluetooth.requestDevice({
      filters: [{ name: DEVICE_NAME }, { services: [SERVICE_UUID] }],
      optionalServices: [SERVICE_UUID],
    });

    this.device.addEventListener("gattserverdisconnected", () => {
      this.characteristic = null;
      this.server = null;
      this.onConnectionChange?.(false);
    });

    this.server = await this.device.gatt.connect();
    const service = await this.server.getPrimaryService(SERVICE_UUID);
    this.characteristic = await service.getCharacteristic(COMMAND_UUID);
    this.onConnectionChange?.(true);
  }

  async disconnect() {
    if (this.device?.gatt?.connected) {
      this.device.gatt.disconnect();
    }
    this.characteristic = null;
    this.server = null;
    this.onConnectionChange?.(false);
  }

  /**
   * Send a drive command.
   * @param {'F'|'B'|'L'|'R'|'S'} cmd
   * @param {number} [turn=0] -100..100 (used mainly with F/B)
   */
  async send(cmd, turn = 0) {
    if (!this.characteristic) {
      throw new Error("Not connected to car");
    }
    const turnClamped = Math.max(-100, Math.min(100, Math.round(turn)));
    const payload =
      cmd === "S" || cmd === "L" || cmd === "R"
        ? cmd
        : `${cmd}:${turnClamped}`;
    const bytes = encoder.encode(payload);
    const props = this.characteristic.properties || {};
    // Prefer write-with-response so iPhone/Bluefy works; Android supports both.
    if (props.write) {
      await this.characteristic.writeValue(bytes);
    } else if (props.writeWithoutResponse) {
      await this.characteristic.writeValueWithoutResponse(bytes);
    } else {
      try {
        await this.characteristic.writeValue(bytes);
      } catch {
        await this.characteristic.writeValueWithoutResponse(bytes);
      }
    }
    return payload;
  }

  async stop() {
    if (!this.connected) return;
    try {
      await this.send("S");
    } catch {
      /* ignore stop errors on disconnect */
    }
  }
}
