export const addNetworkStateListener = jest.fn(() => ({ remove: jest.fn() }));
export const getNetworkStateAsync = jest.fn(async () => ({ isConnected: true }));
