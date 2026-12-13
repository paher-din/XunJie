import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import { modelAddressAllowed, resolveModelTarget, validateModelTarget, modelTargetFetch, failedBeforeConnect } from '../../../packages/model-gateway/src/network-policy.ts';

const configuration = baseUrl => ({ baseUrl, path: '/chat/completions' });
const denied = action => assert.rejects(action, error => error.code === 'forbidden');

test('only a failed handshake carries proof the request was never sent', async () => {
  for (const secure of [true, false]) {
    let received = false;
    const server = secure ? createTcpServer(socket => socket.destroy()) : createServer(request => {
      received = true;
      request.socket.destroy();
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const config = configuration((secure ? 'https' : 'http') + '://127.0.0.1:' + server.address().port);
      const pinned = await modelTargetFetch(config, 'device');
      await assert.rejects(pinned(config.baseUrl + config.path, { method:'POST', body:'test' }), error => {
        assert.equal(failedBeforeConnect(error), secure);
        return true;
      });
      assert.equal(received, !secure);
    } finally { await new Promise(resolve => server.close(resolve)); }
  }
  assert.equal(failedBeforeConnect(Object.assign(new Error(), { code: 'ECONNRESET' })), false);
});

test('ordinary school connections exclude private, special and encoded IP targets', async () => {
  for (const address of ['127.0.0.1', '10.0.0.1', '172.16.1.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
    '224.0.0.1', '192.0.2.1', '198.18.0.1', '198.51.100.1', '::', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', 'fc00::1', 'fe80::1',
    '2002:7f00:1::', '2001:db8::1']) assert.equal(modelAddressAllowed(address, 'public'), false, address);
  for (const address of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '2001:4860:4860::8888'])
    assert.equal(modelAddressAllowed(address, 'public'), true, address);
  for (const baseUrl of ['http://localhost/v1', 'https://127.1/v1', 'https://2130706433/v1', 'https://0x7f000001/v1',
    'https://[::ffff:127.0.0.1]/v1', 'https://10.0.0.1/v1', 'https://metadata.internal/v1'])
    await denied(() => validateModelTarget(configuration(baseUrl), 'public'));
});

test('DNS validation rejects every private answer, including mixed records and rebinding', async () => {
  const config = configuration('https://models.example/v1');
  let addresses = [{ address: '8.8.8.8', family: 4 }];
  const resolve = async () => addresses;
  await validateModelTarget(config, 'public', resolve);
  addresses = [{ address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 }];
  await denied(() => resolveModelTarget(config, 'public', resolve));
  addresses = [{ address: '::ffff:7f00:1', family: 6 }];
  await denied(() => modelTargetFetch(config, 'public', resolve));
});

test('a transparent proxy fake-IP answer marks the local egress and is never a destination', async () => {
  const config = configuration('https://api.deepseek.com/v1'), fake = [{ address: '198.18.0.52', family: 4 }];
  for (const holder of ['public', 'device', 'school-approved'])
    assert.deepEqual((await resolveModelTarget(config, holder, async () => fake)).addresses, fake, holder);
  // A synthetic answer alongside a real public one (dual-stack proxy) leaves the real one checked.
  await resolveModelTarget(config, 'public', async () => [...fake, { address: '8.8.8.8', family: 4 }]);
  // A literal fake-IP endpoint stays rejected, and every real private or special answer still fails.
  for (const baseUrl of ['https://198.18.0.52/v1', 'https://[::ffff:198.18.0.52]/v1'])
    await denied(() => validateModelTarget(configuration(baseUrl), 'public'));
  await denied(() => resolveModelTarget(config, 'public', async () => [...fake, { address: '127.0.0.1', family: 4 }]));
  await denied(() => resolveModelTarget(config, 'public', async () => [...fake, { address: '198.51.100.1', family: 4 }]));
  await denied(() => resolveModelTarget(config, 'public', async () => []));
  for (const holder of ['public', 'device', 'school-approved']) assert.equal(modelAddressAllowed('198.18.0.52', holder), false, holder);
});

test('authorized holders pin DNS to the checked address and never follow redirects', async () => {
  let requests = 0, resolutions = 0;
  const server = createServer((request, response) => {
    requests++;
    assert.equal(request.url, '/v1/chat/completions');
    if (requests === 1) response.end('allowed');
    else { response.writeHead(302, { location: '/internal' }); response.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const config = configuration(`http://localhost:${server.address().port}/v1`);
    for (const holder of ['device', 'school-approved']) {
      const pinned = await modelTargetFetch(config, holder, async () => { resolutions++; return [{ address: '127.0.0.1', family: 4 }]; });
      if (holder === 'device') assert.equal(await (await pinned(config.baseUrl + config.path)).text(), 'allowed');
      else await assert.rejects(pinned(config.baseUrl + config.path));
      await denied(() => pinned(config.baseUrl + '/other'));
    }
    assert.equal(requests, 2);
    assert.equal(resolutions, 2);
    await denied(() => modelTargetFetch(config, 'public'));
    assert.equal(requests, 2);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});
