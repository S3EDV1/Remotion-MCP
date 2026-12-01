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
  },
  {
    id: 'scene.text',
    title: 'نص',
    kind: 'render',
    inputs: [{name: 'text', type: 'string', required: true}],
    outputs: [{name: 'scene', type: 'scene'}],
    config: {...TEXT_STYLE, durationSec: {type: 'number', default: 4, min: 0.5, max: 60}},
    run: {type: 'text', durationSec: 4},
  },
  {
    id: 'scene.outro',
    title: 'خاتمة',
    kind: 'render',
    inputs: [{name: 'text', type: 'string', required: true}],
    outputs: [{name: 'scene', type: 'scene'}],
    config: TEXT_STYLE,
    run: {type: 'outro', durationSec: 3},
  },
  {
    id: 'image.still',
    title: 'صورة ثابتة',
    kind: 'source',
    inputs: [{name: 'assetId', type: 'asset', required: true}],
    outputs: [{name: 'image', type: 'asset'}],
    config: {fit: {type: 'enum', values: ['cover', 'contain'], default: 'cover'}},
    run: {type: 'image', durationSec: 3},
  },
  {
    id: 'audio.track',
    title: 'مسار صوت',
    kind: 'source',
    inputs: [{name: 'assetId', type: 'asset', required: false}],
    outputs: [{name: 'audio', type: 'asset'}],
    config: {volume: {type: 'number', default: 1, min: 0, max: 2}},
    run: {type: 'audio'},
  },
];

export const registry = () => ({
  contract: NODE_CONTRACT,
  v1Target: 15,
  shipped: NODES.length,
  nodes: NODES,
});
