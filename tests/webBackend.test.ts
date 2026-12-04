import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  CHUNKED_UPLOAD_THRESHOLD_BYTES,
  clearRegisteredAssetId,
  formatPasscodeInput,
  getRegisteredAssetId,
  parseSseJobPayload,
  probeOpusSupport,
  registerFileAssetId,
  selectUploadStrategy,
} from '../src/services/webBackend.ts';

describe('Web Backend Transport Helpers', () => {
  it('selects multipart upload at or below 40 MB and chunked upload above 40 MB', () => {
    assert.equal(selectUploadStrategy(1024), 'multipart');
    assert.equal(selectUploadStrategy(CHUNKED_UPLOAD_THRESHOLD_BYTES), 'multipart');
    assert.equal(selectUploadStrategy(CHUNKED_UPLOAD_THRESHOLD_BYTES + 1), 'chunked');
    assert.equal(selectUploadStrategy(150 * 1024 * 1024), 'chunked');
  });

  it('parses valid SSE job events and rejects malformed payloads', () => {
    const prog = parseSseJobPayload(
      JSON.stringify({
        eventType: 'progress',
        stage: 'separating',
        percent: 42,
        message: 'Extracting vocals...',
      })
    );
    assert.ok(prog);
    assert.equal(prog.eventType, 'progress');
    assert.equal(prog.percent, 42);
    assert.equal(prog.message, 'Extracting vocals...');

    const done = parseSseJobPayload(
      JSON.stringify({
        eventType: 'complete',
        stage: 'done',
        percent: 100,
        message: 'Done',
        result: { assetId: 'abc123' },
      })
    );
    assert.ok(done);
    assert.deepEqual(done.result, { assetId: 'abc123' });

    assert.equal(parseSseJobPayload('{bad json'), null);
    assert.equal(parseSseJobPayload(JSON.stringify({ stage: 'x' })), null);
  });

  it('registers, retrieves, and clears File -> assetId mappings cleanly', () => {
    const sample = new File(['hello'], 'song.flac', { type: 'audio/flac' });
    assert.equal(getRegisteredAssetId(sample), null);

    registerFileAssetId(sample, 'asset_999');
    assert.equal(getRegisteredAssetId(sample), 'asset_999');

    clearRegisteredAssetId(sample);
    assert.equal(getRegisteredAssetId(sample), null);
  });

  it('safely probes Opus support in non-DOM test environments', () => {
    assert.equal(probeOpusSupport(), 'opus');
  });

  it('auto-appends hyphen after 4th passcode char and removes hyphen + 4th char on backspace', () => {
    assert.equal(formatPasscodeInput('7xm', '7x', false), '7XM');
    assert.equal(formatPasscodeInput('7xmx', '7XM', false), '7XMX-');
    assert.equal(formatPasscodeInput('7XMX-m8fz', '7XMX-M8F', false), '7XMX-M8FZ');
    assert.equal(formatPasscodeInput('7xmxm8fz', '', false), '7XMX-M8FZ');

    // Backspacing on "7XMX-" when browser deletes only '-' removes the 4th char 'X' too
    assert.equal(formatPasscodeInput('7XMX', '7XMX-', true), '7XM');
    // Backspacing from "7XMX-M" leaves "7XMX" without trailing '-'
    assert.equal(formatPasscodeInput('7XMX-', '7XMX-M', true), '7XMX');
    // Next backspace from "7XMX" leaves "7XM"
    assert.equal(formatPasscodeInput('7XM', '7XMX', true), '7XM');
  });
});
