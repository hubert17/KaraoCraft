import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { extractCloudflareTunnelToken } from '../src/utils/tunnelToken.ts';

describe('Cloudflare Tunnel token extractor', () => {
  const tok = 'eyJhIjoiYWJjZGVmMTIzNDU2Nzg5MCIsInQiOiIxMjM0NTY3OCIsInMiOiJ4eXphYmMxMjMifQ==';

  it('extracts token from macOS brew + service install and manual commands', () => {
    assert.deepEqual(
      extractCloudflareTunnelToken(
        `brew install cloudflared && sudo cloudflared service install ${tok}`,
      ),
      { token: tok, extractedFromCommand: true },
    );

    assert.deepEqual(
      extractCloudflareTunnelToken(`sudo cloudflared service install ${tok}`),
      { token: tok, extractedFromCommand: true },
    );

    assert.deepEqual(
      extractCloudflareTunnelToken(`cloudflared tunnel run --token ${tok}`),
      { token: tok, extractedFromCommand: true },
    );
  });

  it('extracts token from Windows, multi-line Debian, Docker, and env syntax', () => {
    assert.deepEqual(
      extractCloudflareTunnelToken(`cloudflared.exe service install "${tok}"`),
      { token: tok, extractedFromCommand: true },
    );

    assert.deepEqual(
      extractCloudflareTunnelToken(
        `curl -L --output cloudflared.deb https://example.com/cf.deb &&\n sudo dpkg -i cloudflared.deb &&\n sudo cloudflared service install ${tok}`,
      ),
      { token: tok, extractedFromCommand: true },
    );

    assert.deepEqual(
      extractCloudflareTunnelToken(
        `docker run cloudflare/cloudflared:latest tunnel --no-autoupdate run --token ${tok}`,
      ),
      { token: tok, extractedFromCommand: true },
    );

    assert.deepEqual(
      extractCloudflareTunnelToken(`TUNNEL_TOKEN="${tok}"`),
      { token: tok, extractedFromCommand: true },
    );
  });

  it('accepts raw token without flagging command extraction and rejects invalid text', () => {
    assert.deepEqual(
      extractCloudflareTunnelToken(`  ${tok}  `),
      { token: tok, extractedFromCommand: false },
    );
    assert.equal(extractCloudflareTunnelToken('brew install cloudflared'), null);
    assert.equal(extractCloudflareTunnelToken('short'), null);
  });
});
