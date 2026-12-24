// Runs before any test module is loaded, so src/config.ts sees these values.
process.env.DATABASE_URL ??= 'postgres://postgres@127.0.0.1:5432/twiggy_test';
process.env.PORT = process.env.TEST_PORT ?? '3199';
process.env.MCP_INTERNAL_URL = `http://127.0.0.1:${process.env.PORT}/mcp`;
process.env.SIM_TIME_SCALE ??= '600'; // 1 simulated minute = 100 ms
process.env.SIM_ENABLED = 'false'; // tests drive the simulator explicitly
process.env.BCRYPT_ROUNDS = '4';
