import React from 'react';
import {Composition} from 'remotion';
import {Main, totalFrames} from './Main';
import {TEMPLATES} from './templates';
import type {Props} from './types';
import instinct from '../timelines/instinct-ar.json';

const defaults: Props = {timeline: instinct as Props['timeline']};

export const Root: React.FC = () => (
  <>
    {Object.values(TEMPLATES).map((t) => (
      <Composition
        key={t.id}
        id={t.id}
        component={(p: Props) => <Main {...p} template={t} />}
        width={t.width}
        height={t.height}
        fps={defaults.timeline.meta.fps}
        durationInFrames={totalFrames(defaults.timeline)}
        defaultProps={defaults}
        calculateMetadata={({props}) => ({
          fps: props.timeline.meta.fps,
          durationInFrames: totalFrames(props.timeline),
        })}
      />
    ))}
  </>
);
