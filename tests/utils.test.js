const utils = require('../src/utils');

// Mock execWithSudo for testing
jest.mock('../src/utils', () => {
  const originalModule = jest.requireActual('../src/utils');
  return {
    ...originalModule,
    execWithSudo: jest.fn(),
    isProduction: jest.fn(() => false)
  };
});

describe('Bitcoin Software Switching', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('switchBitcoinSoftware', () => {
    it('should validate target software correctly', async () => {
      const result = await utils.auth.switchBitcoinSoftware('invalid-software');
      expect(result.success).toBe(false);
      expect(result.message).toContain('Invalid software');
    });

    it.each(['core-30.5', 'core-31.3', 'core-32.1'])('should handle %s software', async (software) => {
      const result = await utils.auth.switchBitcoinSoftware(software);
      expect(result.success).toBe(true);
      expect(result.message).toContain(software);
    });

    it.each(['core-28.1', 'core-31.0', 'knots-29.3'])('should refuse the retired %s', async (software) => {
      const result = await utils.auth.switchBitcoinSoftware(software);
      expect(result.success).toBe(false);
      expect(result.message).toContain('Invalid software');
    });

    it('should return dev mode message in development', async () => {
      const result = await utils.auth.switchBitcoinSoftware('core-31.3');
      expect(result.message).toContain('[DEV]');
    });
  });

  describe('manageBitcoinConf', () => {
    it('should handle settings without nodeSoftware', async () => {
      const settings = {
        nodeRpcPassword: 'test123',
        nodeEnableTor: false,
        nodeUserConf: '',
        nodeEnableSoloMining: false,
        nodeMaxConnections: 64,
        nodeAllowLan: false,
        btcsig: 'test'
      };

      await expect(utils.auth.manageBitcoinConf(settings)).resolves.not.toThrow();
    });

    it('should handle settings with nodeSoftware', async () => {
      const settings = {
        nodeSoftware: 'core-31.3',
        nodeRpcPassword: 'test123',
        nodeEnableTor: false,
        nodeUserConf: '',
        nodeEnableSoloMining: false,
        nodeMaxConnections: 64,
        nodeAllowLan: false,
        btcsig: 'test'
      };

      await expect(utils.auth.manageBitcoinConf(settings)).resolves.not.toThrow();
    });
  });
});
