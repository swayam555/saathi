module.exports = {
  testDir: __dirname,
  timeout: 240000,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: { trace: 'off' },
};
