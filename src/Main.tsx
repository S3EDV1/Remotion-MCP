import React from 'react';
import {AbsoluteFill, Audio, Sequence, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig} from 'remotion';
import {loadFont} from '@remotion/google-fonts/Cairo';
import type {Props, Scene, Timeline} from './types';
import type {Template} from './templates';

// Cairo covers Arabic + Latin. Fallbacks are installed system fonts.
const {fontFamily} = loadFont('normal', {weights: ['500', '700', '900'], subsets: ['arabic', 'latin']});
const FONT = `${fontFamily}, 'Noto Sans Arabic', 'Noto Sans', sans-serif`;

// Arabic must never be split into letters or given letter-spacing (it breaks joining).
// Animate whole lines or whole words only.
const Reveal: React.FC<{delay: number; children: React.ReactNode}> = ({delay, children}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const s = spring({frame: frame - delay, fps, config: {damping: 200}});
  return (
    <div style={{opacity: s, transform: `translateY(${(1 - s) * 40}px)`}}>{children}</div>
  );
};

// The fade belongs to the scene, not to the whole video: the scene's own frame count
// is passed in, because useVideoConfig() inside a Sequence still reports the composition.
const SceneView: React.FC<{scene: Scene; tl: Timeline; t: Template; frames: number}> = ({scene, tl, t, frames}) => {
  const {theme} = tl;
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const fadeLen = Math.max(2, Math.min(8, Math.round(frames * 0.25)));
  const fadeOut = interpolate(frame, [frames - fadeLen, frames], [1, 0], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const base: React.CSSProperties = {
    direction: tl.meta.dir, textAlign: 'center', fontFamily: FONT, color: theme.text,
    lineHeight: 1.45, fontKerning: 'normal', letterSpacing: 0, wordSpacing: 0,
  };
  return (
    <AbsoluteFill style={{
      paddingTop: t.safe.top, paddingBottom: t.safe.bottom, paddingLeft: t.safe.side, paddingRight: t.safe.side,
      justifyContent: 'center', alignItems: 'center', opacity: fadeOut,
    }}>
      <div lang={tl.meta.lang} dir={tl.meta.dir} style={{...base, width: '100%', display: 'flex', flexDirection: 'column', gap: 36, alignItems: 'center'}}>
        {scene.kicker && (
          <Reveal delay={0}>
            <div style={{fontSize: t.small, color: theme.accent, fontWeight: 700}}>{scene.kicker}</div>
          </Reveal>
        )}
        {(scene.textByRatio?.[t.key] ?? scene.text) && (
          <Reveal delay={Math.round(0.15 * fps)}>
            <div style={{fontSize: scene.type === 'title' || scene.type === 'outro' ? t.title : t.body, fontWeight: scene.type === 'text' ? 700 : 900}}>
              {scene.textByRatio?.[t.key] ?? scene.text}
            </div>
          </Reveal>
        )}
        {scene.items?.map((it, i) => (
          <Reveal key={i} delay={Math.round((0.4 + i * 0.5) * fps)}>
            <div style={{
              fontSize: t.body, fontWeight: 700, background: 'rgba(255,255,255,0.08)',
              border: `2px solid ${theme.accent}`, borderRadius: 28, padding: '22px 36px',
            }}>{it}</div>
          </Reveal>
        ))}
      </div>
    </AbsoluteFill>
  );
};

export const Main: React.FC<Props & {template: Template}> = ({timeline, template}) => {
  const fps = timeline.meta.fps;
  const frame = useCurrentFrame();
  const drift = interpolate(frame, [0, 900], [0, 40]);
  let from = 0;
  return (
    <AbsoluteFill style={{background: `linear-gradient(${160 + drift}deg, ${timeline.theme.bg1}, ${timeline.theme.bg2})`}}>
      {timeline.scenes.map((sc) => {
        const dur = Math.round(sc.durationSec * fps);
        const el = (
          <Sequence key={sc.id} from={from} durationInFrames={dur}>
            {/* The voice starts where its scene starts. src is filled in by the renderer, which
                writes the WAV into the task's own public folder and sets the scene length from it. */}
            {sc.audio?.src ? <Audio src={staticFile(sc.audio.src)} /> : null}
            <SceneView scene={sc} tl={timeline} t={template} frames={dur} />
          </Sequence>
        );
        from += dur;
        return el;
      })}
    </AbsoluteFill>
  );
};

export const totalFrames = (tl: Timeline) =>
  tl.scenes.reduce((a, s) => a + Math.round(s.durationSec * tl.meta.fps), 0);
