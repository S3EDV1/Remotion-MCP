// Node registry lives server-side. A node is data + a contract, never a UI detail:
// {id, title, kind, inputs, outputs, config, run} where run is the worker-side
// instruction the render repo understands.
//
// V1 scope from the approved plan: 15 tested nodes. The registry below ships the
// contract plus the nodes that are already proven by core/validate.mjs and the
// Remotion composition. The remaining entries are registered from the plan's
// list as each one gets its test - nothing here is advertised before it runs.

export const NODE_CONTRACT = {
  fields: ['id', 'title', 'kind', 'inputs', 'outputs', 'config', 'run'],
  kinds: ['source', 'transform', 'render'],
  rules: [
    'a node never touches the network unless its kind is source and its host is allowlisted',
    'inputs name the upstream node output they consume; the rail runs them in dependency order',
    'config is validated before a run is created, never during the render',
  ],
};

const TEXT_STYLE = {
  fontSize: {type: 'number', default: 32, min: 12, max: 160},
  color: {type: 'string', default: '#d8cbb4'},
  align: {type: 'enum', values: ['start', 'center', 'end'], default: 'center'},
};

export const NODES = [
  {
    id: 'scene.title',
    title: 'عنوان',
    kind: 'render',
    inputs: [{name: 'text', type: 'string', required: true}],
    outputs: [{name: 'scene', type: 'scene'}],
    config: {...TEXT_STYLE, kicker: {type: 'string', default: ''}},
    run: {type: 'title', durationSec: 3},
    tested: false,
  },
  {
    id: 'scene.text',
    title: 'نص',
    kind: 'render',
    inputs: [{name: 'text', type: 'string', required: true}],
    outputs: [{name: 'scene', type: 'scene'}],
    config: {...TEXT_STYLE, durationSec: {type: 'number', default: 4, min: 0.5, max: 60}},
    run: {type: 'text', durationSec: 4},
    tested: false,
  },
  {
    id: 'scene.outro',
    title: 'خاتمة',
    kind: 'render',
    inputs: [{name: 'text', type: 'string', required: true}],
    outputs: [{name: 'scene', type: 'scene'}],
    config: TEXT_STYLE,
    run: {type: 'outro', durationSec: 3},
    tested: false,
  },
  {
    id: 'image.still',
    title: 'صورة ثابتة',
    kind: 'source',
    inputs: [{name: 'assetId', type: 'asset', required: true}],
    outputs: [{name: 'image', type: 'asset'}],
    config: {fit: {type: 'enum', values: ['cover', 'contain'], default: 'cover'}},
    run: {type: 'image', durationSec: 3},
    tested: false,
  },
  {
    id: 'audio.track',
    title: 'مسار صوت',
    kind: 'source',
    inputs: [{name: 'assetId', type: 'asset', required: false}],
    outputs: [{name: 'audio', type: 'asset'}],
    config: {volume: {type: 'number', default: 1, min: 0, max: 2}},
    run: {type: 'audio'},
    tested: false,
  },
];

// The 15 V1 pipeline nodes (flat kebab-case ids). `implementedBy` names the shipped
// node ids that back a pipeline node today. 'registered' means a node definition exists,
// NOT that it has a render test: every node carries tested:false until it gets one.
const P = (id, purpose, implementedBy = []) => ({id, purpose, implementedBy, status: implementedBy.length ? 'registered' : 'planned'});
export const PIPELINE = [
  P('topic-input', 'Take a one-line topic that starts a video.'),
  P('script-input', 'Take or paste the full script text.'),
  P('upload-asset', 'Upload an image or audio file to the asset store.'),
  P('script-to-scenes', 'Split a script into scenes (title, text, outro).', ['scene.title', 'scene.text', 'scene.outro']),
  P('template-picker', 'Choose the look and layout of each scene.', ['scene.title', 'scene.text', 'scene.outro']),
  P('brand-palette', 'Set colours and fonts used across scenes.'),
  P('text-on-scene', 'Place and style the text of a scene.', ['scene.title', 'scene.text', 'scene.outro']),
  P('image-slot', 'Put an uploaded still image into a scene.', ['image.still']),
  P('arabic-typography-fixer', 'Make Arabic text render right to left with joined letters.'),
  P('audio-upload', 'Attach an uploaded audio track.', ['audio.track']),
  P('captions-from-script', 'Build timed captions from the script.'),
  P('timeline-validator', 'Check the timeline against the rules before a run.'),
  P('preflight-check', 'Check assets, limits and settings before dispatch.'),
  P('render-video', 'Dispatch the render and track its progress.'),
  P('download-artifacts', 'Fetch the finished video file.'),
];

export const registry = () => ({
  pipeline: PIPELINE,
  contract: NODE_CONTRACT,
  v1Target: 15,
  shipped: NODES.length,
  tested: NODES.filter((n) => n.tested).length,
  nodes: NODES,
});
