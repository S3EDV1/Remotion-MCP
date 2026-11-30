// MCP server skeleton (stdio). Tools: list_templates, validate_timeline, render_video.
// Free/local first. Remote (HTTP) transport + auth come in a later stage.
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {z} from 'zod';
import {execFile} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import {RATIOS, validateTimeline} from '../scripts/lib.mjs';

const server = new McpServer({name: 'remotion-mcp', version: '0.1.0'});
const text = (o) => ({content: [{type: 'text', text: JSON.stringify(o, null, 2)}]});

server.tool('list_templates', 'List aspect-ratio templates', {}, async () =>
  text({ratios: RATIOS, ids: RATIOS.map((r) => `Main-${r}`)}));

server.tool('validate_timeline', 'Validate a timeline JSON object', {timeline: z.any()}, async ({timeline}) => {
  const problems = validateTimeline(timeline);
  return text({ok: problems.length === 0, problems});
});

server.tool('render_video', 'Render a timeline to mp4 (local render)',
  {timeline: z.any(), ratio: z.enum(['9x16', '16x9', '1x1', '4x5']).default('9x16'), name: z.string().regex(/^[\w-]+$/).default('video')},
  async ({timeline, ratio, name}) => {
    const problems = validateTimeline(timeline);
    if (problems.length) return text({ok: false, problems});
    mkdirSync('out', {recursive: true});
    const tlPath = `out/${name}.timeline.json`;
    writeFileSync(tlPath, JSON.stringify(timeline));
    const out = `out/${name}-${ratio}.mp4`;
    return new Promise((resolve) =>
      execFile('node', ['scripts/render.mjs', '--timeline', tlPath, '--ratio', ratio, '--out', out, '--json'],
        {maxBuffer: 1 << 24}, (err, stdout) => {
          try { resolve(text(JSON.parse(stdout.trim().split('\n').pop()))); }
          catch { resolve(text({ok: false, error: String(err)})); }
        }));
  });

await server.connect(new StdioServerTransport());
