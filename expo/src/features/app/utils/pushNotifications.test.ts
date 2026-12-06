import {
  getOrCreatePushDeviceId,
  registerPushDevice,
  resolveForegroundNotificationBehavior,
} from "./pushNotifications";

const mockSecureStoreState = new Map<string, string>();

let mockSecureStoreReadError: Error | null = null;
let mockSecureStoreWriteError: Error | null = null;

jest.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK: 0,
  getItemAsync: jest.fn(async (key: string) => {
    if (mockSecureStoreReadError) throw mockSecureStoreReadError;
    return mockSecureStoreState.get(key) ?? null;
  }),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    if (mockSecureStoreWriteError) throw mockSecureStoreWriteError;
    mockSecureStoreState.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockSecureStoreState.delete(key);
  }),
}));

let mockRandomUUIDCounter = 0;

jest.mock("expo-crypto", () => ({
  randomUUID: jest.fn(() => {
    mockRandomUUIDCounter += 1;
    return `00000000-0000-4000-8000-${String(mockRandomUUIDCounter).padStart(12, "0")}`;
  }),
}));

describe("resolveForegroundNotificationBehavior", () => {
  it.each(["SCHEDULE_FAILED", "USER_INPUT_REQUEST"])("shows %s while the app is open", (category) => {
    expect(resolveForegroundNotificationBehavior(category)).toEqual({
      shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: true,
    });
  });
  it("suppresses foreground presentation but applies the server absolute badge", () => {
    expect(resolveForegroundNotificationBehavior()).toEqual({
      shouldShowBanner: false,
      shouldShowList: false,
      shouldPlaySound: false,
      shouldSetBadge: true,
    });
  });
  it("suppresses voice completion presentation while the app is open", () => {
    expect(resolveForegroundNotificationBehavior("VOICE_COMPLETED")).toEqual({
      shouldShowBanner: false, shouldShowList: false, shouldPlaySound: false, shouldSetBadge: true,
    });
  });
});

describe("getOrCreatePushDeviceId", () => {
  beforeEach(() => {
    mockSecureStoreState.clear();
    mockSecureStoreReadError = null;
    mockSecureStoreWriteError = null;
    jest.clearAllMocks();
  });

  it("creates and persists a new device id from the CSPRNG (expo-crypto randomUUID)", async () => {
    const deviceId = await getOrCreatePushDeviceId();
    expect(deviceId).toMatch(/^push_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(mockSecureStoreState.get("bitty.pushDeviceId.v2")).toBe(deviceId);
  });

  it("migrates a legacy id to the v2 key without changing the id", async () => {
    mockSecureStoreState.set("bitty.pushDeviceId", "push_legacy");

    const deviceId = await getOrCreatePushDeviceId();

    expect(deviceId).toBe("push_legacy");
    expect(mockSecureStoreState.get("bitty.pushDeviceId.v2")).toBe("push_legacy");
    expect(mockSecureStoreState.has("bitty.pushDeviceId")).toBe(false);
  });

  it("returns the same id on subsequent calls instead of generating a new one", async () => {
    const first = await getOrCreatePushDeviceId();
    const second = await getOrCreatePushDeviceId();
    expect(second).toBe(first);
  });

  it("does not return an ephemeral owner id when persisting it fails", async () => {
    mockSecureStoreWriteError = new Error("keychain write failed");

    await expect(getOrCreatePushDeviceId()).rejects.toThrow("push device id could not be persisted");
  });

  it("throws instead of minting a duplicate id when the secure store is unreadable", async () => {
    mockSecureStoreState.set("bitty.pushDeviceId.v2", "push_existing");
    mockSecureStoreReadError = new Error("keychain locked");

    await expect(getOrCreatePushDeviceId()).rejects.toThrow("push device id is temporarily unavailable");
    expect(mockSecureStoreState.get("bitty.pushDeviceId.v2")).toBe("push_existing");
  });
});

describe("registerPushDevice", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("returns false without calling fetch when runnerUrl/runnerToken/device fields are missing", async () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    const result = await registerPushDevice({
      runnerUrl: "",
      runnerToken: "token",
      deviceId: "device-1",
      apnsToken: "apns-1",
      directories: [],
    });
    expect(result).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("POSTs to /push/devices with a bearer token and the device payload", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, enabled: true, device: { deviceId: "device-1" } }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await registerPushDevice({
      runnerUrl: "https://runner.example.com/",
      runnerToken: "secret-token",
      deviceId: "device-1",
      apnsToken: "apns-token-1",
      directories: ["/one", "/two"],
    });

    expect(result).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://runner.example.com/push/devices",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          authorization: "Bearer secret-token",
          "content-type": "application/json",
        }),
        body: JSON.stringify({
          deviceId: "device-1",
          apnsToken: "apns-token-1",
          directories: ["/one", "/two"],
        }),
      })
    );
  });

  it("throws with the server-provided message when the request fails", async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ error: "unauthorized" }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(
      registerPushDevice({
        runnerUrl: "https://runner.example.com",
        runnerToken: "bad-token",
        deviceId: "device-1",
        apnsToken: "apns-token-1",
        directories: [],
      })
    ).rejects.toThrow("unauthorized");
  });
});


test("account quota Push is silent in the foreground where the shared indicator shows the limit", () => {
  expect(resolveForegroundNotificationBehavior("CODEX_USAGE_LIMIT")).toEqual({
    shouldShowBanner: false, shouldShowList: false, shouldPlaySound: false, shouldSetBadge: true,
  });
});
