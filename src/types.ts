export type SceneAudio = {
  kind: 'tts';
  /** The line the voice speaks. Required when the scene is submitted. */
  text?: string;
  voice?: string;
  speed?: number;
  /** Filled in by the renderer: the WAV inside the task's own public folder, e.g. "audio/s1.wav". */
  src?: string;
  /** Length read from the WAV header, in seconds. */
  durationSec?: number;
  licence?: string;
  licenceUrl?: string;
  attribution?: string;
};
export type Scene = {
  id: string;
  durationSec: number;
  type: 'title' | 'text' | 'bullets' | 'outro';
  kicker?: string;
  text?: string;
  /** Optional shorter text per ratio key, e.g. {"1:1": "..."} */
  textByRatio?: Partial<Record<'9:16' | '16:9' | '1:1' | '4:5', string>>;
  items?: string[];
  /** A voice for this scene. The renderer synthesises it and the audio length drives durationSec. */
  audio?: SceneAudio;
};
export type Timeline = {
  meta: {title: string; lang: string; dir: 'rtl' | 'ltr'; fps: number};
  theme: {bg1: string; bg2: string; accent: string; text: string; muted: string};
  scenes: Scene[];
};
export type Props = {timeline: Timeline};
