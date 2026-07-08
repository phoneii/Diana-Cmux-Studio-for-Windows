/**
 * OscEventParser integration coverage (cmux-win, new for this package):
 * typed-event routing, chunk-boundary splits at every offset, hostile-input
 * bounds, ConEmu OSC 9 false positives.
 */
import { describe, it, expect } from 'vitest';
import { OscEventParser, type OscTerminalEvent } from '../src/event-parser.js';

/** Feed chunks to a fresh parser and return every event emitted. */
function feed(parser: OscEventParser, ...chunks: string[]): OscTerminalEvent[] {
  const all: OscTerminalEvent[] = [];
  for (const chunk of chunks) all.push(...parser.write(chunk));
  return all;
}

describe('OscEventParser — typed event routing', () => {
  it('emits an osc9 notification', () => {
    const p = new OscEventParser();
    expect(feed(p, '\x1b]9;Build finished\x07')).toEqual([
      { kind: 'notification', source: 'osc9', title: null, body: 'Build finished' },
    ]);
  });

  it('emits an osc777 notification with title and body', () => {
    const p = new OscEventParser();
    expect(feed(p, '\x1b]777;notify;Build;done in 3s\x07')).toEqual([
      { kind: 'notification', source: 'osc777', title: 'Build', body: 'done in 3s' },
    ]);
  });

  it('emits an osc99 notification (single shot)', () => {
    const p = new OscEventParser();
    expect(feed(p, '\x1b]99;i=x:d=1:p=body;All tests green\x07')).toEqual([
      { kind: 'notification', source: 'osc99', title: null, body: 'All tests green' },
    ]);
  });

  it('assembles a multi-chunk osc99 notification across writes', () => {
    const p = new OscEventParser();
    expect(feed(p, '\x1b]99;i=t1:d=0:p=title;My ti\x07')).toEqual([]);
    expect(feed(p, '\x1b]99;i=t1:d=0:p=title;tle\x07')).toEqual([]);
    expect(feed(p, '\x1b]99;i=t1:d=1:p=body;The body\x1b\\')).toEqual([
      { kind: 'notification', source: 'osc99', title: 'My title', body: 'The body' },
    ]);
  });

  it('decodes osc99 base64 payloads (e=1)', () => {
    const p = new OscEventParser();
    const b64 = Buffer.from('encoded message', 'utf8').toString('base64');
    expect(feed(p, `\x1b]99;e=1;${b64}\x07`)).toEqual([
      { kind: 'notification', source: 'osc99', title: null, body: 'encoded message' },
    ]);
  });

  it('emits prompt marks A, B, C, and D with exit code', () => {
    const p = new OscEventParser();
    const events = feed(
      p,
      '\x1b]133;A\x07$ ls\x1b]133;B\x07\x1b]133;C\x07file.txt\r\n\x1b]133;D;0\x07',
    );
    expect(events).toEqual([
      { kind: 'prompt-mark', mark: 'A' },
      { kind: 'prompt-mark', mark: 'B' },
      { kind: 'prompt-mark', mark: 'C' },
      { kind: 'prompt-mark', mark: 'D', exitCode: 0 },
    ]);
  });

  it('emits D without exitCode for bare D and non-numeric exits', () => {
    const p = new OscEventParser();
    const events = feed(p, '\x1b]133;D\x07\x1b]133;D;abc\x07\x1b]133;D;127\x07');
    expect(events).toHaveLength(3);
    expect(events[0]).toEqual({ kind: 'prompt-mark', mark: 'D' });
    expect('exitCode' in events[0]!).toBe(false);
    expect(events[1]).toEqual({ kind: 'prompt-mark', mark: 'D' });
    expect('exitCode' in events[1]!).toBe(false);
    expect(events[2]).toEqual({ kind: 'prompt-mark', mark: 'D', exitCode: 127 });
  });

  it('ignores unknown OSC 133 subcommands and D metadata tails', () => {
    const p = new OscEventParser();
    expect(feed(p, '\x1b]133;X\x07\x1b]133;\x07')).toEqual([]);
    expect(feed(p, '\x1b]133;D;0;cwd=/home/user\x07')).toEqual([
      { kind: 'prompt-mark', mark: 'D', exitCode: 0 },
    ]);
  });

  it('emits title events for OSC 0 and OSC 2, ignores OSC 1 (icon-only)', () => {
    const p = new OscEventParser();
    expect(feed(p, '\x1b]0;window one\x07')).toEqual([
      { kind: 'title', title: 'window one' },
    ]);
    expect(feed(p, '\x1b]2;window two\x1b\\')).toEqual([
      { kind: 'title', title: 'window two' },
    ]);
    expect(feed(p, '\x1b]1;icon name\x07')).toEqual([]);
  });

  it('ignores OSC codes it does not own (7 cwd, 52 clipboard, 7727 branch)', () => {
    const p = new OscEventParser();
    expect(
      feed(
        p,
        '\x1b]7;file:///home/user\x07\x1b]52;c;aGVsbG8=\x07\x1b]7727;main\x07',
      ),
    ).toEqual([]);
  });

  it('preserves stream order across mixed sequences in one write', () => {
    const p = new OscEventParser();
    const events = feed(
      p,
      'text\x1b]0;title A\x07more\x1b]9;ding\x07\x1b]133;D;1\x07tail',
    );
    expect(events).toEqual([
      { kind: 'title', title: 'title A' },
      { kind: 'notification', source: 'osc9', title: null, body: 'ding' },
      { kind: 'prompt-mark', mark: 'D', exitCode: 1 },
    ]);
  });

  it('invokes the constructor callback once per event, matching the return API', () => {
    const seen: OscTerminalEvent[] = [];
    const p = new OscEventParser((e) => seen.push(e));
    const returned = feed(p, '\x1b]9;one\x07\x1b]0;two\x07\x1b]133;A\x07');
    expect(seen).toEqual(returned);
    expect(seen).toHaveLength(3);
  });

  it('returns an empty array (not events) for plain output', () => {
    const p = new OscEventParser();
    const out = p.write('just some regular shell output\r\n');
    expect(out).toEqual([]);
    // Hot-path contract: the shared empty result is stable across writes.
    expect(p.write('more output')).toBe(out);
  });

  it('reset() drops mid-sequence and osc99 assembly state', () => {
    const p = new OscEventParser();
    p.write('\x1b]99;i=r:d=0:p=body;pending\x07\x1b]9;half-open notifica');
    p.reset();
    // The half-open OSC 9 is gone; the pending osc99 id is gone.
    expect(feed(p, 'tion\x07')).toEqual([]);
    expect(feed(p, '\x1b]99;i=r:d=1;\x07')).toEqual([]);
    // Parser still works after reset.
    expect(feed(p, '\x1b]9;fresh\x07')).toEqual([
      { kind: 'notification', source: 'osc9', title: null, body: 'fresh' },
    ]);
  });
});

describe('OscEventParser — chunk-boundary reassembly (every split point)', () => {
  const cases: Array<{ name: string; seq: string; expected: OscTerminalEvent }> = [
    {
      name: 'OSC 9 notification, BEL terminator',
      seq: '\x1b]9;Deploy finished\x07',
      expected: { kind: 'notification', source: 'osc9', title: null, body: 'Deploy finished' },
    },
    {
      name: 'OSC 9 notification, ESC \\ terminator',
      seq: '\x1b]9;Deploy finished\x1b\\',
      expected: { kind: 'notification', source: 'osc9', title: null, body: 'Deploy finished' },
    },
    {
      name: 'OSC 777 notify with title and body',
      seq: '\x1b]777;notify;Build;done in 3s\x07',
      expected: { kind: 'notification', source: 'osc777', title: 'Build', body: 'done in 3s' },
    },
    {
      name: 'OSC 99 kitty notification',
      seq: '\x1b]99;i=x:d=1:p=body;All green\x07',
      expected: { kind: 'notification', source: 'osc99', title: null, body: 'All green' },
    },
    {
      name: 'OSC 133 command-done with exit code',
      seq: '\x1b]133;D;0\x07',
      expected: { kind: 'prompt-mark', mark: 'D', exitCode: 0 },
    },
    {
      name: 'OSC 133 prompt-start',
      seq: '\x1b]133;A\x1b\\',
      expected: { kind: 'prompt-mark', mark: 'A' },
    },
    {
      name: 'OSC 0 title, BEL terminator',
      seq: '\x1b]0;my window title\x07',
      expected: { kind: 'title', title: 'my window title' },
    },
    {
      name: 'OSC 2 title, ESC \\ terminator',
      seq: '\x1b]2;another title\x1b\\',
      expected: { kind: 'title', title: 'another title' },
    },
  ];

  for (const { name, seq, expected } of cases) {
    it(`${name}: parses when split at every boundary`, () => {
      for (let split = 1; split < seq.length; split++) {
        const p = new OscEventParser();
        const events = feed(p, seq.slice(0, split), seq.slice(split));
        expect(events, `split at ${split}`).toEqual([expected]);
      }
    });

    it(`${name}: parses with surrounding text when split at every boundary`, () => {
      const stream = `before ${seq}after`;
      for (let split = 1; split < stream.length; split++) {
        const p = new OscEventParser();
        const events = feed(p, stream.slice(0, split), stream.slice(split));
        expect(events, `split at ${split}`).toEqual([expected]);
      }
    });
  }

  it('parses a mixed stream drip-fed one char at a time', () => {
    const stream =
      '\x1b]133;A\x07$ build\x1b]133;C\x07ok\r\n\x1b]9;done\x1b\\\x1b]133;D;0\x07\x1b]2;idle\x07';
    const p = new OscEventParser();
    const events: OscTerminalEvent[] = [];
    for (const ch of stream) events.push(...p.write(ch));
    expect(events).toEqual([
      { kind: 'prompt-mark', mark: 'A' },
      { kind: 'prompt-mark', mark: 'C' },
      { kind: 'notification', source: 'osc9', title: null, body: 'done' },
      { kind: 'prompt-mark', mark: 'D', exitCode: 0 },
      { kind: 'title', title: 'idle' },
    ]);
  });

  it('reassembles an osc99 multi-chunk notification when each OSC is itself split', () => {
    const first = '\x1b]99;i=m:d=0:p=title;Half \x07';
    const second = '\x1b]99;i=m:d=1:p=body;and done\x07';
    for (let s1 = 1; s1 < first.length; s1++) {
      for (const s2 of [1, 10, second.length - 1]) {
        const p = new OscEventParser();
        const events = feed(
          p,
          first.slice(0, s1),
          first.slice(s1),
          second.slice(0, s2),
          second.slice(s2),
        );
        expect(events, `splits ${s1}/${s2}`).toEqual([
          { kind: 'notification', source: 'osc99', title: 'Half', body: 'and done' },
        ]);
      }
    }
  });
});

describe('OscEventParser — ConEmu OSC 9 false positives', () => {
  it('drops every ConEmu numeric subcommand 1..12', () => {
    for (let sub = 1; sub <= 12; sub++) {
      const p = new OscEventParser();
      expect(feed(p, `\x1b]9;${sub}\x07`), `bare 9;${sub}`).toEqual([]);
      expect(feed(p, `\x1b]9;${sub};anything;else\x07`), `9;${sub};args`).toEqual([]);
    }
  });

  it('drops ConEmu progress updates (9;4;...)', () => {
    const p = new OscEventParser();
    expect(feed(p, '\x1b]9;4;1;50\x07\x1b]9;4;0\x07')).toEqual([]);
  });

  it('still emits genuine messages that merely start with 3+ digits', () => {
    const p = new OscEventParser();
    expect(feed(p, '\x1b]9;404 not found\x07')).toEqual([
      { kind: 'notification', source: 'osc9', title: null, body: '404 not found' },
    ]);
  });

  it('still emits genuine bare text messages', () => {
    const p = new OscEventParser();
    expect(feed(p, '\x1b]9;12 tests passed\x07')).toEqual([
      { kind: 'notification', source: 'osc9', title: null, body: '12 tests passed' },
    ]);
  });
});

describe('OscEventParser — hostile input bounds', () => {
  it('survives an unbounded osc99 id flood without leaking completed events', () => {
    const p = new OscEventParser();
    // 10k distinct never-finished ids: bounded assembly means old ids are
    // evicted, no events fire, and the parser stays functional.
    for (let i = 0; i < 10_000; i++) {
      expect(p.write(`\x1b]99;i=flood${i}:d=0:p=body;x\x07`)).toEqual([]);
    }
    // Only the newest MAX_PENDING_IDS survive: an early id finalizes with
    // only its final chunk's payload.
    expect(feed(p, '\x1b]99;i=flood0:d=1:p=body;tail\x07')).toEqual([
      { kind: 'notification', source: 'osc99', title: null, body: 'tail' },
    ]);
    // Parser is still healthy for ordinary traffic.
    expect(feed(p, '\x1b]9;ok\x07')).toEqual([
      { kind: 'notification', source: 'osc9', title: null, body: 'ok' },
    ]);
  });

  it('caps an osc99 payload flood on a single id at MAX_PENDING_CHARS', () => {
    const p = new OscEventParser();
    for (let i = 0; i < 20; i++) {
      expect(p.write(`\x1b]99;i=big:d=0:p=body;${'x'.repeat(1000)}\x07`)).toEqual([]);
    }
    const events = feed(p, '\x1b]99;i=big:d=1;\x07');
    expect(events).toHaveLength(1);
    const event = events[0]!;
    if (event.kind !== 'notification') throw new Error('expected notification');
    expect(event.body.length).toBe(4096); // MAX_BODY_CHARS
    expect(event.body).toBe('x'.repeat(4096));
  });

  it('discards an oversized OSC payload (>64KB) and keeps parsing', () => {
    const p = new OscEventParser();
    expect(p.write(`\x1b]9;${'x'.repeat(70 * 1024)}`)).toEqual([]);
    expect(p.write('\x07')).toEqual([]); // stale terminator ignored
    expect(feed(p, '\x1b]9;recovered\x07')).toEqual([
      { kind: 'notification', source: 'osc9', title: null, body: 'recovered' },
    ]);
  });

  it('caps a hostile multi-MB base64 osc99 chunk before decoding', () => {
    const p = new OscEventParser();
    // ~43 KB of base64 (decodes to 32 KB) — under the 64 KB OSC cap so it
    // reaches the notification parser, which must clamp before decoding.
    const bigB64 = Buffer.from('y'.repeat(32 * 1024), 'utf8').toString('base64');
    const events = feed(p, `\x1b]99;e=1:p=body;${bigB64}\x07`);
    expect(events).toHaveLength(1);
    const event = events[0]!;
    if (event.kind !== 'notification') throw new Error('expected notification');
    expect(event.body.length).toBe(4096);
    expect(event.body).toBe('y'.repeat(4096));
  });

  it('strips embedded control characters from notification bodies', () => {
    const p = new OscEventParser();
    expect(feed(p, '\x1b]9;a\x01b\x02c\x08d\x0e\x07')).toEqual([
      { kind: 'notification', source: 'osc9', title: null, body: 'abcd' },
    ]);
  });

  it('strips embedded control characters from titles and drops control-only titles', () => {
    const p = new OscEventParser();
    expect(feed(p, '\x1b]0;evil\x0d\x0atitle\x07')).toEqual([
      { kind: 'title', title: 'evil title' },
    ]);
    expect(feed(p, '\x1b]2;\x01\x02\x03\x07')).toEqual([]);
    expect(feed(p, '\x1b]0;\x07')).toEqual([]); // empty title dropped
  });

  it('caps title length at 64 chars', () => {
    const p = new OscEventParser();
    const events = feed(p, `\x1b]2;${'t'.repeat(500)}\x07`);
    expect(events).toHaveLength(1);
    const event = events[0]!;
    if (event.kind !== 'title') throw new Error('expected title');
    expect(event.title.length).toBe(64);
  });

  it('drops osc777 with a hostile subcommand and empty notifications', () => {
    const p = new OscEventParser();
    expect(
      feed(p, '\x1b]777;exec;rm -rf /\x07\x1b]777;notify;;\x07\x1b]777;notify\x07'),
    ).toEqual([]);
  });
});
